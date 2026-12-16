import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const root = join(import.meta.dirname, "..");
const web = join(root, "site/web");
const historyPath = "data/firmware-distributions";
const history = join(root, historyPath);
const boards = ["main", "panel", "dsp"] as const;
type Board = typeof boards[number];

interface PatchSource {
  type: "local" | "remote";
  url: string;
  sha256: string;
}

interface PinnedPatch {
  id: string;
  source: PatchSource;
}

interface DistributionInputs {
  catalog: readonly (PinnedPatch & CatalogMember)[];
  presets: readonly { id: string; patchIds: readonly string[] }[];
  providers: readonly PinnedPatch[];
  automaticMain: readonly PinnedPatch[];
  stock: Record<Board, { version: string; size: number; sha256: string }>;
  buildVersionSlots: Record<string, { offset: number; maxLen: number; padByte: number; maxTextLen?: number }>;
}

interface CatalogMember {
  id: string;
  bitIndex: number;
  internal?: boolean;
  requires: string[];
  conflicts: string[];
}

interface PatchIdentity {
  sha256: string;
  targets: Board[];
  requires: string[];
  conflicts: string[];
}

type PatchProvenance = { url: string; sha256: string; version: string };

// Schema 1 freezes these interpretation rules as well as the data they operate on.
const rules = {
  exactConflicts: "reject",
  namedLinkConflicts: "last-choice-wins",
  internal: "expand-after-conflicts; explicit-in-links-only-if-required",
  stackOrder: "shared-dependencies-first-depth-first, catalog-order, automatic-main-if-main-targeted",
  patchApplication: "891flash-json-stack-v1",
  embeddedBuildCode: "v1",
} as const;

interface FirmwareInputs {
  choices: string[];
  catalog: CatalogMember[];
  presets: Record<string, string[]>;
  providers: string[];
  automaticMain: string[];
  stock: DistributionInputs["stock"];
  buildVersionSlots: DistributionInputs["buildVersionSlots"];
  rules: typeof rules;
  patches: Record<string, PatchIdentity>;
}

interface DistributionSnapshot {
  schemaVersion: 1;
  revision: number;
  firmware: FirmwareInputs;
  firmwareSha256: string;
  provenance: Record<string, PatchProvenance>;
  snapshotSha256: string;
}

export function serializeDistribution(value: unknown, indent?: number): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    return item;
  }, indent) + "\n";
}

function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function digest(value: unknown) {
  return sha256(serializeDistribution(value));
}

function isDigest(value: string) {
  return /^[0-9a-f]{64}$/.test(value) && value !== "0".repeat(64);
}

export function readDistribution(path: string | URL): DistributionSnapshot {
  const { snapshotSha256, ...body } = JSON.parse(readFileSync(path, "utf8")) as DistributionSnapshot;
  if (body.schemaVersion !== 1 || !Number.isSafeInteger(body.revision) || body.revision < 1 ||
      body.firmwareSha256 !== digest(body.firmware) || snapshotSha256 !== digest(body)) {
    throw new Error(`${path}: invalid distribution snapshot`);
  }
  return { ...body, snapshotSha256 };
}

interface PatchDocument {
  id?: string;
  version: string;
  requires?: string[];
  conflicts?: string[];
  allocations?: Record<string, { start?: Offset; offset?: Offset; end?: Offset; size?: Offset }[]>;
  targets: Record<string, {
    format?: string;
    base_size?: number;
    base_sha256?: string;
    result_size?: number;
    result_sha256?: string;
    regions: { offset: Offset; hex?: string; data?: string; expect?: string }[];
  }>;
}

type Offset = number | string;

function offset(value: Offset | undefined): number {
  const n = typeof value === "string" && /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value.trim()) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new Error(`Invalid patch offset: ${value}`);
  return n;
}

function hex(value: string | undefined): string {
  const bytes = value?.replace(/[\s_]+/g, "").toLowerCase();
  if (bytes === undefined || !/^(?:[a-f0-9]{2})*$/.test(bytes)) throw new Error("Invalid patch hex bytes");
  return bytes;
}

// Project only inputs read by the patch stack. Do not persist this projection:
// upstream `expect` values can contain stock bytes and must stay in memory.
export function identifyDistributionPatch({ id, source }: PinnedPatch, raw: Uint8Array) {
  const rawSha256 = sha256(raw);
  if (!isDigest(source.sha256) || rawSha256 !== source.sha256) throw new Error(`${id}: raw patch SHA-256 mismatch`);
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as PatchDocument;
  if ((doc.id !== undefined && doc.id !== id) || (!doc.id && source.type === "local")) {
    throw new Error(`${id}: unexpected patch ID ${doc.id}`);
  }
  if (typeof doc.version !== "string" || !doc.version) throw new Error(`${id}: missing patch version`);
  const requires = doc.requires ?? [];
  const conflicts = [...new Set(doc.conflicts ?? [])].sort();
  const compareSpans = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    a.start - b.start || a.end - b.end;
  const allocations = Object.fromEntries(["main_ram", "fram", "main_slots", "panel_slots"].flatMap(bucket => {
    const spans = doc.allocations?.[bucket]?.map(span => {
      const start = offset(span.start ?? span.offset);
      const end = span.end === undefined ? start + offset(span.size) : offset(span.end);
      if (end <= start) throw new Error(`${id}: invalid allocation in ${bucket}`);
      return { start, end };
    }).sort(compareSpans);
    return spans?.length ? [[bucket, spans]] : [];
  }));

  const targets = new Map<Board, unknown>();
  for (const [key, target] of Object.entries(doc.targets)) {
    const board = boards.find(b => b === key.toLowerCase());
    if (!board || targets.has(board)) throw new Error(`${id}: invalid or duplicate target ${key}`);
    const format = board === "dsp" ? "dat" : "flat";
    if (target.format !== undefined && target.format !== format) throw new Error(`${id}: invalid ${board} format`);
    const regions = target.regions.map(region => ({
      offset: offset(region.offset),
      hex: hex(region.hex ?? region.data),
      expect: hex(region.expect ?? ""),
    })).sort((a, b) => a.offset - b.offset);
    if (board === "main" && !regions.length) throw new Error(`${id}: empty MAIN target`);
    targets.set(board, {
      format,
      baseSize: target.base_size,
      baseSha256: target.base_sha256?.toLowerCase() || undefined,
      // Only the DSP applier uses the result fields; resizing requires an explicit dat format.
      resultSize: board === "dsp" && target.format === "dat" ? target.result_size : undefined,
      resultSha256: board === "dsp" ? target.result_sha256?.toLowerCase() || undefined : undefined,
      regions,
    });
  }
  if (!targets.size) throw new Error(`${id}: missing patch targets`);
  return {
    identity: {
      requires, conflicts,
      targets: boards.filter(board => targets.has(board)),
      sha256: digest({ requires, conflicts, allocations, targets: Object.fromEntries(targets) }),
    },
    provenance: { url: source.url, sha256: rawSha256, version: doc.version },
  };
}

export async function loadDistributionInputs(): Promise<DistributionInputs> {
  // Load the actual browser exports, not a separate catalog or simulator projection.
  const { PATCH_CATALOG, DISTRIBUTION_PRESETS, GRID_PROVIDERS } = await import(new URL("../site/web/catalog.js", import.meta.url).href);
  const { automaticMainPatchUrl, STOCK_FINGERPRINTS } = await import(new URL("../site/web/patcher.js", import.meta.url).href);
  const { BUILD_VERSION_SLOTS } = await import(new URL("../site/web/build_id.js", import.meta.url).href);
  return {
    catalog: PATCH_CATALOG,
    presets: DISTRIBUTION_PRESETS,
    providers: GRID_PROVIDERS,
    automaticMain: ["build-version", "panel-relay"].map(id => {
      const [url, sha256] = automaticMainPatchUrl(id).split("?sha256=");
      return { id, source: { type: "local", url, sha256 } };
    }),
    stock: STOCK_FINGERPRINTS,
    buildVersionSlots: BUILD_VERSION_SLOTS,
  };
}

async function loadPatchSource(source: PatchSource): Promise<Uint8Array> {
  if (source.type === "local") return readFileSync(join(web, source.url));
  const response = await fetch(source.url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${source.url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function generateDistribution(
  revision: number,
  inputs: DistributionInputs,
  previous?: DistributionSnapshot,
  loadSource = loadPatchSource,
): Promise<DistributionSnapshot> {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Expected a positive distribution revision");
  const patches = new Map<string, PatchIdentity>();
  const provenance = new Map<string, PatchProvenance>();
  for (const entry of [...inputs.catalog, ...inputs.providers, ...inputs.automaticMain]) {
    if (patches.has(entry.id)) throw new Error(`Duplicate patch in distribution: ${entry.id}`);
    const prior = previous?.provenance[entry.id];
    const priorIdentity = previous?.firmware.patches[entry.id];
    // A published receipt binds the normalized identity to exact remote bytes.
    // Checking an unchanged pin offline needs no upstream checkout or download.
    const { identity, provenance: receipt } = entry.source.type === "remote" && prior && priorIdentity &&
      prior.sha256 === entry.source.sha256 && isDigest(prior.sha256) && isDigest(priorIdentity.sha256)
      ? { identity: priorIdentity, provenance: { ...prior, url: entry.source.url } }
      : identifyDistributionPatch(entry, await loadSource(entry.source));
    patches.set(entry.id, identity);
    provenance.set(entry.id, receipt);
  }
  const catalog = inputs.catalog.map(({ id, internal, bitIndex, requires, conflicts }) => ({
    id, internal: Boolean(internal), bitIndex, requires: [...requires].sort(), conflicts: [...conflicts].sort(),
  }));
  const choices = catalog.filter(p => !p.internal).map(p => p.id);
  const firmware: FirmwareInputs = {
    choices, catalog,
    presets: Object.fromEntries([["stock", []], ...inputs.presets.map(({ id, patchIds }) =>
      [id, choices.filter(choice => patchIds.includes(choice))] as const)]),
    providers: inputs.providers.map(({ id }) => id).sort(),
    automaticMain: inputs.automaticMain.map(({ id }) => id),
    stock: inputs.stock,
    buildVersionSlots: inputs.buildVersionSlots,
    rules,
    patches: Object.fromEntries(patches),
  };
  for (const { id, patchIds } of inputs.presets) {
    const expanded = recoverDistributionRecipe(firmware, firmware.presets[id]).catalogIds;
    if (!sameMembers(patchIds, expanded)) throw new Error(`${id}: preset does not match its expanded catalog choices`);
  }
  const body = { schemaVersion: 1 as const, revision, firmware, firmwareSha256: digest(firmware), provenance: Object.fromEntries(provenance) };
  return { ...body, snapshotSha256: digest(body) };
}

function sameMembers(a: readonly string[], b: readonly string[]) {
  const sorted = [...b].sort();
  return a.length === b.length && [...a].sort().every((item, i) => item === sorted[i]);
}

/** Recover the exact catalog recipe, from the frozen schema only, without loading patch files. */
export function recoverDistributionRecipe(firmware: FirmwareInputs, selection: Iterable<string>) {
  const requested = new Set(selection);
  const choiceIds = firmware.choices.filter(id => requested.has(id));
  if (choiceIds.length !== requested.size) throw new Error("Not an independent choice in this distribution");
  const byId = new Map(firmware.catalog.map(mod => [mod.id, mod]));
  function checkCatalogConflicts(selected: Set<string>) {
    for (const id of selected) {
      const conflict = byId.get(id)!.conflicts.find(other => selected.has(other));
      if (conflict) throw new Error(`${id} conflicts with ${conflict}`);
    }
  }
  checkCatalogConflicts(requested);
  const installed = new Set(requested);
  function expand(id: string) {
    for (const req of byId.get(id)!.requires) {
      if (installed.has(req)) continue;
      if (!byId.get(req)?.internal) throw new Error(`${id} requires the independent choice ${req}`);
      installed.add(req);
      expand(req);
    }
  }
  choiceIds.forEach(expand);
  checkCatalogConflicts(installed);
  const catalogIds = firmware.catalog.filter(mod => installed.has(mod.id)).map(mod => mod.id);
  const providers = new Set<string>();
  const visiting = new Set<string>();
  function visitProviders(id: string) {
    for (const req of firmware.patches[id].requires) {
      if (!firmware.providers.includes(req) || providers.has(req)) continue;
      if (visiting.has(req)) throw new Error(`Cyclic shared provider: ${req}`);
      visiting.add(req);
      visitProviders(req);
      visiting.delete(req);
      providers.add(req);
    }
  }
  catalogIds.forEach(visitProviders);
  const patchIds = [...providers, ...catalogIds];
  if (patchIds.some(id => firmware.patches[id].targets.includes("main"))) patchIds.push(...firmware.automaticMain);
  const patchKey = (id: string) => id.trim().replaceAll("_", "-");
  const stack = new Set(patchIds.map(patchKey));
  for (const id of patchIds) {
    const { requires, conflicts } = firmware.patches[id];
    const missing = requires.find(req => !stack.has(patchKey(req)));
    if (missing) throw new Error(`${id} requires missing patch ${missing}`);
    const conflict = conflicts.find(other => stack.has(patchKey(other)));
    if (conflict) throw new Error(`${id} conflicts with ${conflict}`);
  }
  return { choiceIds, catalogIds, patchIds, targets: boards.filter(board =>
    patchIds.some(id => firmware.patches[id].targets.includes(board))) };
}

function latestRevision(names: string[]): number {
  const revisions = names.map(name => {
    const revision = Number(name.slice(0, -5));
    if (!/^[1-9][0-9]*\.json$/.test(name) || !Number.isSafeInteger(revision)) {
      throw new Error(`Invalid distribution filename: ${name}`);
    }
    return revision;
  }).sort((a, b) => a - b);
  for (const [index, revision] of revisions.entries()) {
    if (revision !== index + 1) throw new Error(`Expected distribution ${index + 1}, found ${revision}`);
  }
  return revisions.length;
}

function readNumberedDistribution(directory: string, revision: number) {
  const snapshot = readDistribution(join(directory, `${revision}.json`));
  if (snapshot.revision !== revision) throw new Error(`Distribution ${revision}: revision does not match filename`);
  return snapshot;
}

export function readDistributionHistory(repository = root) {
  const directory = join(repository, historyPath);
  const latest = latestRevision(distributionFiles(directory));
  if (!latest) throw new Error(`${directory}: missing published firmware distribution history`);
  return Array.from({ length: latest }, (_, i) => readNumberedDistribution(directory, i + 1));
}

export function renderFirmwareDistributionModule(repository = root) {
  const { revision, snapshotSha256 } = readDistributionHistory(repository).at(-1)!;
  return `export const FIRMWARE_DISTRIBUTION = Object.freeze(${JSON.stringify({ revision, snapshotSha256 })});\n`;
}

export function writeFirmwareDistributionModule() {
  writeFileSync(join(web, "firmware_distribution.js"), renderFirmwareDistributionModule());
}

// This is a publication limit for v2 words, not a limit on registry records.
export function checkV2DistributionCapacity(revision: number): string | undefined {
  const capacity = 2 ** 11;
  if (revision > capacity) throw new Error(`Distribution ${revision} exceeds the v2 wire capacity of ${capacity}`);
  if (revision >= capacity * 0.75) return `Firmware distribution ${revision} uses at least 75% of the v2 wire capacity (${capacity})`;
}

export async function checkDistributionPublication(
  { repository, base, prHead }: { repository: string; base: string; prHead?: string },
  inputs: DistributionInputs,
  loadSource = loadPatchSource,
) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" });
  const commit = (ref: string) => git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const paths = (output: string) => output.split("\0").filter(Boolean);
  const prefix = `${historyPath}/`;
  const target = commit(base);
  const published = new Set(paths(git("ls-tree", "-r", "--name-only", "-z", target, "--", historyPath)));
  const latest = latestRevision([...published].map(path => path.slice(prefix.length)));
  if (!latest) throw new Error("Target branch is missing published firmware distribution history");

  if (prHead !== undefined) {
    const head = commit(prHead);
    const fork = git("merge-base", target, head).trim();
    const added = paths(git("diff", "--no-renames", "--diff-filter=A", "--name-only", "-z", fork, head, "--", historyPath));
    // The test merge can hide concurrent reuse when both branches added identical bytes.
    const reused = added.find(path => published.has(path));
    if (reused) throw new Error(`Distribution revision already published: ${reused}; update from the target branch and regenerate`);
  }

  const edited = paths(git("diff", "--no-renames", "--name-only", "-z", target, "--", historyPath))
    .find(path => published.has(path));
  if (edited) throw new Error(`Published distribution is immutable: ${edited}`);

  const directory = join(repository, historyPath);
  const current = latestRevision(distributionFiles(directory));
  if (current > latest + 1) throw new Error(`Append at most one distribution per firmware publication (expected ${latest + 1})`);
  checkV2DistributionCapacity(current);
  const previous = readNumberedDistribution(directory, latest);
  const next = await generateDistribution(latest + 1, inputs, previous, loadSource);
  if (next.firmwareSha256 === previous.firmwareSha256) {
    if (current !== latest) throw new Error(`Unnecessary distribution ${current}: firmware inputs are unchanged`);
    return previous;
  }
  checkV2DistributionCapacity(next.revision);
  if (current !== next.revision) throw new Error(`Firmware inputs differ; record distribution ${next.revision} with --write`);
  const proposed = readNumberedDistribution(directory, current);
  if (proposed.snapshotSha256 !== next.snapshotSha256) {
    throw new Error(`Distribution ${current} does not match the current firmware inputs and provenance; regenerate it`);
  }
  return next;
}

function distributionFiles(directory: string) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).map(entry => {
    if (!entry.isFile()) throw new Error(`Not a distribution file: ${entry.name}`);
    return entry.name;
  });
}

function reportCapacity(revision: number) {
  const warning = checkV2DistributionCapacity(revision);
  if (warning) console.warn(`${process.env.GITHUB_ACTIONS === "true" ? "::warning::" : "Warning: "}${warning}`);
}

async function main() {
  const { values } = parseArgs({ options: {
    write: { type: "boolean" }, "check-base": { type: "string" }, "pr-head": { type: "string" },
    "emit-module": { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log("Usage: mise run firmware-distribution [--write | --check-base REF [--pr-head REF] | --emit-module]\n" +
      "Compare current firmware inputs with the latest snapshot; --write appends a revision only for changed inputs.\n" +
      "--check-base verifies the current tree against a target commit. Provide --pr-head for a PR test merge.\n" +
      "--emit-module writes site/web/firmware_distribution.js from validated published history without checking live inputs.");
    return;
  }
  const base = values["check-base"];
  const prHead = values["pr-head"];
  if (values["emit-module"]) {
    if (values.write || base !== undefined || prHead !== undefined) {
      throw new Error("--emit-module cannot be combined with --write, --check-base or --pr-head");
    }
    writeFirmwareDistributionModule();
    return;
  }
  if (base !== undefined) {
    if (values.write) throw new Error("--check-base cannot be combined with --write");
    const verified = await checkDistributionPublication({ repository: root, base, prHead }, await loadDistributionInputs());
    reportCapacity(verified.revision);
    console.log(`Verified firmware distribution ${verified.revision} (${verified.snapshotSha256}) against ${base}`);
    return;
  }
  if (prHead !== undefined) throw new Error("--pr-head requires --check-base");
  const latest = latestRevision(distributionFiles(history));
  const previous = latest ? readNumberedDistribution(history, latest) : undefined;
  const next = await generateDistribution(latest + 1, await loadDistributionInputs(), previous);
  if (previous?.firmwareSha256 === next.firmwareSha256) {
    reportCapacity(latest);
    console.log(`Firmware distribution ${latest} unchanged (${next.firmwareSha256})`);
    return;
  }
  reportCapacity(next.revision);
  if (!values.write) throw new Error(`Firmware inputs differ; record distribution ${next.revision} with --write`);
  mkdirSync(history, { recursive: true });
  writeFileSync(join(history, `${next.revision}.json`), serializeDistribution(next, 2), { flag: "wx" });
  console.log(`Recorded firmware distribution ${next.revision} (${next.snapshotSha256})`);
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(`firmware-distribution: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
