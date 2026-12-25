import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { recoverDistributionRecipe } from "../site/web/distribution_recipe.js";
import { EMBEDDED_BUILD_CODE_FORMAT } from "../site/web/build_code_v2.js";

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
  version?: string;
  source: PatchSource;
}

interface DistributionInputs {
  catalog: readonly (PinnedPatch & CatalogMember & { version: string })[];
  presets: readonly { id: string; patchIds: readonly string[] }[];
  providers: readonly PinnedPatch[];
  automaticMain: readonly PinnedPatch[];
  stock: Record<Board, { version: string; size: number; sha256: string }>;
  buildVersionSlots: Record<string, { offset: number; maxLen: number; padByte: number; maxTextLen?: number }>;
  dspDatMaxSize: number;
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
  stackOrder: "shared-dependencies-first-depth-first-for-catalog-and-custom, catalog-order, custom-order, automatic-main-if-main-targeted",
  patchApplication: "891flash-json-stack-v1",
  embeddedBuildCode: EMBEDDED_BUILD_CODE_FORMAT,
} as const;

interface FirmwareInputs {
  choices: string[];
  catalog: CatalogMember[];
  presets: Record<string, string[]>;
  providers: string[];
  automaticMain: string[];
  stock: DistributionInputs["stock"];
  buildVersionSlots: DistributionInputs["buildVersionSlots"];
  rules: Omit<typeof rules, "embeddedBuildCode"> & {
    embeddedBuildCode: "v1" | "v2";
    dspDatMaxSize?: number;
  };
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

export function parseDistributionSnapshot(text: string, source: string | URL): DistributionSnapshot {
  const { snapshotSha256, ...body } = JSON.parse(text) as DistributionSnapshot;
  if (body.schemaVersion !== 1 || !Number.isSafeInteger(body.revision) || body.revision < 1 ||
      body.firmwareSha256 !== digest(body.firmware) || snapshotSha256 !== digest(body)) {
    throw new Error(`${source}: invalid distribution snapshot`);
  }
  return { ...body, snapshotSha256 };
}

export function readDistribution(path: string | URL): DistributionSnapshot {
  return parseDistributionSnapshot(readFileSync(path, "utf8"), path);
}

interface HardwareGuard {
  codec: string;
  compatible_versions: string[];
}

interface PatchDocument {
  id?: string;
  version: string;
  requires?: string[];
  conflicts?: string[];
  hardware_guard?: HardwareGuard;
  allocations?: Record<string, { start?: Offset; offset?: Offset; end?: Offset; size?: Offset }[]>;
  targets: Record<string, {
    format?: string;
    requires?: string[];
    hardware_guard?: HardwareGuard;
    entry_point?: Offset;
    base_size?: number;
    base_sha256?: string;
    result_size?: number;
    result_sha256?: string;
    sections?: { address: Offset; hex?: string; data?: string; expect?: string }[];
    regions?: { offset?: Offset; address?: Offset; hex?: string; data?: string; expect?: string }[];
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
export function identifyDistributionPatch({ id, version, source }: PinnedPatch, raw: Uint8Array) {
  const rawSha256 = sha256(raw);
  if (!isDigest(source.sha256) || rawSha256 !== source.sha256) throw new Error(`${id}: raw patch SHA-256 mismatch`);
  const doc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as PatchDocument;
  if ((doc.id !== undefined && doc.id !== id) || (!doc.id && source.type === "local")) {
    throw new Error(`${id}: unexpected patch ID ${doc.id}`);
  }
  if (typeof doc.version !== "string" || !doc.version) throw new Error(`${id}: missing patch version`);
  if (version !== undefined && doc.version !== version) {
    throw new Error(`${id}: patch version mismatch (catalog has ${version}, patch JSON has ${doc.version})`);
  }
  const requires = doc.requires ?? [];
  const conflicts = [...new Set(doc.conflicts ?? [])].sort();
  const compareSpans = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    a.start - b.start || a.end - b.end;
  const allocations = Object.fromEntries(["main_ram", "fram", "main_slots", "panel_slots", "dsp_l2_ram", "dsp_l2_cave"].flatMap(bucket => {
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
    const format = board === "dsp"
      ? (target.format === "dat-l2" ? "dat-l2" : "dat")
      : "flat";
    if (target.format !== undefined && target.format !== format) throw new Error(`${id}: invalid ${board} format`);
    const targetRequires = target.requires !== undefined ? { requires: target.requires } : {};
    if (format === "dat-l2") {
      if (target.hardware_guard !== undefined && doc.hardware_guard !== undefined &&
          serializeDistribution(target.hardware_guard) !== serializeDistribution(doc.hardware_guard)) {
        throw new Error(`${id} (dsp): conflicting hardware_guard on patch and dsp target`);
      }
      const guard = target.hardware_guard ?? doc.hardware_guard;
      if (!guard || typeof guard !== "object" || typeof guard.codec !== "string" || !guard.codec ||
          !Array.isArray(guard.compatible_versions) || !guard.compatible_versions.length ||
          guard.compatible_versions.some(v => typeof v !== "string" || !v)) {
        throw new Error(`${id} (dsp): dat-l2 patch requires a valid hardware_guard`);
      }
      const sections = (target.sections ?? []).map(section => ({
        address: offset(section.address),
        hex: hex(section.hex ?? section.data),
        expect: hex(section.expect ?? ""),
      })).sort((a, b) => a.address - b.address);
      const regions = (target.regions ?? []).map(region => ({
        offset: offset(region.offset ?? region.address),
        hex: hex(region.hex ?? region.data),
        expect: hex(region.expect ?? ""),
      })).sort((a, b) => a.offset - b.offset);
      if (!sections.length && !regions.length) throw new Error(`${id} (dsp): empty dat-l2 target`);
      targets.set(board, {
        format,
        baseSize: target.base_size,
        baseSha256: target.base_sha256?.toLowerCase() || undefined,
        entryPoint: target.entry_point !== undefined ? offset(target.entry_point) : undefined,
        hardwareGuard: {
          codec: guard.codec,
          compatibleVersions: [...guard.compatible_versions],
        },
        sections,
        regions,
        ...targetRequires,
      });
    } else {
      const regions = (target.regions ?? []).map(region => ({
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
        ...targetRequires,
      });
    }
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
  const { automaticMainPatchUrl, DSP_DAT_MAX_SIZE: dspDatMaxSize, STOCK_FINGERPRINTS } = await import(new URL("../site/web/patcher.js", import.meta.url).href);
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
    dspDatMaxSize,
  };
}

async function loadPatchSource(source: PatchSource): Promise<Uint8Array> {
  if (source.type === "local") return readFileSync(join(web, source.url));
  const response = await fetch(source.url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!response.ok) throw new Error(`${source.url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

export async function fetchUpstreamFlashPin(bundleRevision: string): Promise<string> {
  if (!/^[0-9a-f]{40}$/.test(bundleRevision)) {
    throw new Error(`invalid bundle_revision for upstream 891flash pin fetch: ${bundleRevision}`);
  }
  const url = `https://raw.githubusercontent.com/rwjblue/ft-891-patches/${bundleRevision}/data/891flash.toml`;
  const response = await fetch(url, {
    headers: { "User-Agent": "ft-891-firmware-study/firmware-distribution" },
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return await response.text();
}

export async function verifyUpstreamFlashPinForRepo(
  repository: string,
  {
    publishedPatches,
    fetchPin = fetchUpstreamFlashPin,
  }: {
    publishedPatches?: string;
    fetchPin?: (bundleRevision: string) => Promise<string>;
  } = {},
): Promise<void> {
  const catalogPath = join(repository, "site/web/catalog.js");
  if (!existsSync(catalogPath)) return;
  const {
    catalogUpstreamPatchesSha256,
    parseCatalogUpstreamPins,
    verifyUpstreamFlashPinMatchesCatalog,
  } = await import("./upstream-flash-pin.ts");
  const { parseToml } = await import("./toml.ts");
  const catalog = parseCatalogUpstreamPins(readFileSync(catalogPath, "utf8"), catalogPath);
  if (!catalog.remotePatches.length) return;

  const pinPath = join(repository, "data/patches-web.toml");
  if (!existsSync(pinPath)) throw new Error(`${pinPath}: missing patches-web.toml for remote catalog entries`);
  const pin = parseToml(readFileSync(pinPath, "utf8"));
  const bundleRevision = pin.bundle_revision;
  const expectedDigest = pin.upstream_patches_sha256;
  if (typeof bundleRevision !== "string" || !/^[0-9a-f]{40}$/.test(bundleRevision)) {
    throw new Error(`${pinPath}: invalid bundle_revision`);
  }
  if (typeof expectedDigest !== "string" || expectedDigest !== catalogUpstreamPatchesSha256(catalogPath)) {
    throw new Error(`${pinPath}: upstream_patches_sha256 does not match site/web/catalog.js`);
  }

  let tomlText: string;
  let sourceLabel: string;
  if (publishedPatches !== undefined) {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: publishedPatches, encoding: "utf8" }).trim();
    if (head !== bundleRevision) {
      throw new Error(`${publishedPatches}: expected patches checkout at ${bundleRevision}, got ${head}`);
    }
    const localPin = join(publishedPatches, "data/891flash.toml");
    if (!existsSync(localPin)) throw new Error(`${localPin}: missing data/891flash.toml`);
    tomlText = readFileSync(localPin, "utf8");
    sourceLabel = localPin;
  } else {
    tomlText = await fetchPin(bundleRevision);
    sourceLabel = `rwjblue/ft-891-patches@${bundleRevision}:data/891flash.toml`;
  }
  verifyUpstreamFlashPinMatchesCatalog(tomlText, sourceLabel, catalogPath, {
    bundleRevision,
    expectedDigest,
  });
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
      prior.sha256 === entry.source.sha256 && isDigest(prior.sha256) && isDigest(priorIdentity.sha256) &&
      (entry.version === undefined || prior.version === entry.version)
      ? { identity: priorIdentity, provenance: { ...prior, url: entry.source.url } }
      : identifyDistributionPatch(entry, await loadSource(entry.source));
    patches.set(entry.id, identity);
    provenance.set(entry.id, receipt);
  }
  const catalog = inputs.catalog.map(({ id, internal, bitIndex, requires, conflicts }) => ({
    id, internal: Boolean(internal), bitIndex, requires: [...requires].sort(), conflicts: [...conflicts].sort(),
  }));
  const choices = catalog.filter(p => !p.internal).map(p => p.id);
  const { dspDatMaxSize } = inputs;
  if (!Number.isSafeInteger(dspDatMaxSize) || dspDatMaxSize <= 0) {
    throw new Error(`Invalid DSP .dat size ceiling: ${dspDatMaxSize}`);
  }
  const firmware: FirmwareInputs = {
    choices, catalog,
    presets: Object.fromEntries([["stock", []], ...inputs.presets.map(({ id, patchIds }) =>
      [id, choices.filter(choice => patchIds.includes(choice))] as const)]),
    providers: inputs.providers.map(({ id }) => id).sort(),
    automaticMain: inputs.automaticMain.map(({ id }) => id),
    stock: inputs.stock,
    buildVersionSlots: inputs.buildVersionSlots,
    rules: { ...rules, dspDatMaxSize },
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

export function latestDistributionRevision(names: string[]): number {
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
  const latest = latestDistributionRevision(distributionFiles(directory));
  if (!latest) throw new Error(`${directory}: missing published firmware distribution history`);
  return Array.from({ length: latest }, (_, i) => readNumberedDistribution(directory, i + 1));
}

export function renderFirmwareDistributionModule(repository = root) {
  const history = readDistributionHistory(repository);
  const { revision, snapshotSha256 } = history.at(-1)!;
  const recipes = history.map(({ revision, snapshotSha256, firmware, provenance }) => {
    const { choices, catalog, presets, providers, automaticMain, patches, rules: { embeddedBuildCode } } = firmware;
    const versions = Object.fromEntries(
      Object.entries(provenance).map(([id, entry]) => [id, entry.version]),
    );
    return { revision, snapshotSha256, versions, firmware: { choices, catalog, presets, providers, automaticMain, patches,
      rules: { embeddedBuildCode } } };
  });
  return `export const FIRMWARE_DISTRIBUTION = Object.freeze(${JSON.stringify({ revision, snapshotSha256 })});\n` +
    `const history = ${JSON.stringify(recipes)};\n` +
    `export function lookupFirmwareDistribution(revision) { return history[revision - 1]; }\n`;
}

export async function verifyCurrentFirmwareDistribution() {
  const current = readDistributionHistory().at(-1)!;
  checkV2DistributionCapacity(current.revision);
  const actual = await generateDistribution(current.revision, await loadDistributionInputs(), current, source => {
    if (source.type === "remote") throw new Error(`Unpublished remote firmware patch: ${source.url}. Check firmware distribution history.`);
    return loadPatchSource(source);
  });
  if (actual.firmwareSha256 !== current.firmwareSha256) {
    throw new Error("Published firmware distribution is stale. Check firmware distribution history before building the site.");
  }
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

const STALE_PR_MERGE_ERROR = "The PR test merge is stale. Update the PR from its target branch and run Check again.";

function commitParents(repository: string, ref: string): string[] {
  const line = execFileSync("git", ["rev-list", "--parents", "-n", "1", "--end-of-options", `${ref}^{commit}`], {
    cwd: repository,
    encoding: "utf8",
  }).trim();
  return line ? line.split(/\s+/).slice(1) : [];
}

export function resolveRemoteBranchSha(repository: string, branch: string, remote = "origin"): string | undefined {
  if (!branch) throw new Error("Missing target branch name");
  const fullRef = `refs/heads/${branch}`;
  let output: string;
  try {
    output = execFileSync("git", ["ls-remote", "--exit-code", remote, "--", fullRef], {
      cwd: repository,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "status" in error && error.status === 2) {
      return undefined;
    }
    throw error;
  }
  const matches = output
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => line.split("\t"))
    .filter(([, ref]) => ref === fullRef)
    .map(([sha]) => sha);
  if (matches.length === 0) return undefined;
  if (matches.length !== 1 || !/^[0-9a-f]{40}$/.test(matches[0])) {
    throw new Error(`Could not resolve remote branch ${remote}/${branch}`);
  }
  return matches[0];
}

export function resolvePullRequestTestMerge(
  { repository, baseRef, prBaseRef, head = "HEAD", remote = "origin" }: {
    repository: string;
    baseRef: string;
    prBaseRef?: string;
    head?: string;
    remote?: string;
  },
  resolveRemoteBranch: (repository: string, branch: string, remote: string) => string | undefined = resolveRemoteBranchSha,
): { base: string; prHead: string; target: string } {
  if (!baseRef) throw new Error("Missing PR target branch");
  const parents = commitParents(repository, head);
  if (parents.length !== 2) {
    throw new Error(`Expected ${head} to be a 2-parent PR test merge commit (found ${parents.length} parents)`);
  }
  const [base, prHead] = parents;
  const target = resolveRemoteBranch(repository, baseRef, remote);
  if (!target) throw new Error(`Could not resolve remote branch ${remote}/${baseRef}`);
  const immediateBaseRef = prBaseRef || baseRef;

  if (immediateBaseRef === baseRef) {
    if (base !== target) throw new Error(STALE_PR_MERGE_ERROR);
    return { base, prHead, target };
  }

  // Upper layer of a native GitHub stack: github.base_ref is the stack trunk
  // while github.event.pull_request.base.ref is the immediate predecessor PR
  // branch. GitHub builds refs/pull/<N>/merge as nested 2-parent merges:
  //   HEAD   = Merge(prHead, S_{k-1})
  //   HEAD^1 = S_{k-1} = Merge(P_{k-1}, ... Merge(P_1, trunk) ...)
  const immediateBaseTarget = resolveRemoteBranch(repository, immediateBaseRef, remote);
  if (!immediateBaseTarget) throw new Error(STALE_PR_MERGE_ERROR);
  const baseParents = commitParents(repository, base);
  if (baseParents.length !== 2 || baseParents[1] !== immediateBaseTarget) {
    throw new Error(STALE_PR_MERGE_ERROR);
  }

  let cursor = baseParents[0];
  while (cursor !== target) {
    const cursorParents = commitParents(repository, cursor);
    if (cursorParents.length !== 2) {
      throw new Error(STALE_PR_MERGE_ERROR);
    }
    cursor = cursorParents[0];
  }

  return { base, prHead, target };
}

export async function checkDistributionPublication(
  { repository, base, prHead, publishedPatches }: {
    repository: string; base: string; prHead?: string; publishedPatches?: string;
  },
  inputs: DistributionInputs,
  loadSource = loadPatchSource,
  fetchPin = fetchUpstreamFlashPin,
) {
  await verifyUpstreamFlashPinForRepo(repository, { publishedPatches, fetchPin });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repository, encoding: "utf8" });
  const commit = (ref: string) => git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
  const paths = (output: string) => output.split("\0").filter(Boolean);
  const prefix = `${historyPath}/`;
  const target = commit(base);
  const published = new Set(paths(git("ls-tree", "-r", "--name-only", "-z", target, "--", historyPath)));
  const latest = latestDistributionRevision([...published].map(path => path.slice(prefix.length)));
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
  const current = latestDistributionRevision(distributionFiles(directory));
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
    "check-pr": { type: "boolean" }, "base-ref": { type: "string" }, "pr-base-ref": { type: "string" },
    "published-patches": { type: "string" }, "emit-module": { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log("Usage: mise run firmware-distribution [--write | --check-base REF [--pr-head REF] [--published-patches DIR] | --check-pr --base-ref REF [--pr-base-ref REF] [--published-patches DIR] | --emit-module]\n" +
      "Compare current firmware inputs with the latest snapshot; --write appends a revision only for changed inputs.\n" +
      "--check-base verifies the current tree against a target commit. Provide --pr-head for a PR test merge.\n" +
      "--check-pr verifies HEAD is a fresh PR test merge (including native GitHub stacks) before checking publication.\n" +
      "--emit-module writes site/web/firmware_distribution.js from validated published history without checking live inputs.");
    return;
  }
  const base = values["check-base"];
  const prHead = values["pr-head"];
  const checkPr = values["check-pr"];
  const baseRef = values["base-ref"];
  const prBaseRef = values["pr-base-ref"];
  const publishedPatches = values["published-patches"];
  if (values["emit-module"]) {
    if (values.write || checkPr || base !== undefined || prHead !== undefined ||
        baseRef !== undefined || prBaseRef !== undefined || publishedPatches !== undefined) {
      throw new Error("--emit-module cannot be combined with --write, --check-base, --check-pr, --base-ref, --pr-base-ref, --pr-head or --published-patches");
    }
    writeFirmwareDistributionModule();
    return;
  }
  if (checkPr) {
    if (values.write || base !== undefined || prHead !== undefined) {
      throw new Error("--check-pr cannot be combined with --write, --check-base or --pr-head");
    }
    if (!baseRef) throw new Error("--check-pr requires --base-ref");
    const resolved = resolvePullRequestTestMerge({ repository: root, baseRef, prBaseRef });
    const verified = await checkDistributionPublication(
      { repository: root, base: resolved.base, prHead: resolved.prHead, publishedPatches },
      await loadDistributionInputs(),
    );
    reportCapacity(verified.revision);
    console.log(`Verified firmware distribution ${verified.revision} (${verified.snapshotSha256}) against ${resolved.base}`);
    return;
  }
  if (baseRef !== undefined || prBaseRef !== undefined) {
    throw new Error("--base-ref and --pr-base-ref require --check-pr");
  }
  if (base !== undefined) {
    if (values.write) throw new Error("--check-base cannot be combined with --write");
    const verified = await checkDistributionPublication(
      { repository: root, base, prHead, publishedPatches },
      await loadDistributionInputs(),
    );
    reportCapacity(verified.revision);
    console.log(`Verified firmware distribution ${verified.revision} (${verified.snapshotSha256}) against ${base}`);
    return;
  }
  if (prHead !== undefined || publishedPatches !== undefined) throw new Error("--pr-head and --published-patches require --check-base");
  const latest = latestDistributionRevision(distributionFiles(history));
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
    const message = error instanceof Error ? error.message : String(error);
    console.error(process.env.GITHUB_ACTIONS === "true"
      ? `::error::firmware-distribution: ${message.replace(/[\r\n]+/g, " ")}`
      : `firmware-distribution: ${message}`);
    process.exitCode = 1;
  }
}
