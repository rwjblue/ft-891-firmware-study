import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  catalogUpstreamPatchesSha256,
  parseCatalogUpstreamPins,
  parseUpstreamFlashPin,
  publishedRevision,
  webBundleSha256,
} from "./build-changelog-index.ts";
import {
  distributionNotesPath,
  readDistributionNotes,
  serializeDistributionNotes,
} from "./changelog.ts";
import { readDistributionHistory, serializeDistribution } from "./firmware-distribution.ts";
import { reconcileDistributionPatchNotes } from "./publication-copy.ts";
import { parseToml } from "./toml.ts";

const studyRepo = "rwjblue/ft-891-firmware-study";
const patchesRepo = "rwjblue/ft-891-patches";
const studyRoot = join(import.meta.dirname, "..");
const mainRef = "refs/heads/main";
const historyPath = "data/firmware-distributions/";
const pinPath = "data/patches-web.toml";
const webPath = "site/web";
const catalogPath = `${webPath}/catalog.js`;
const patchesPath = `${webPath}/patches`;
const bundleMetadata = [pinPath, distributionNotesPath, catalogPath, `${webPath}/patch_evidence.js`, `${webPath}/patcher.js`];
const localEdits = "Study checkout has local edits other than the exact prepared batch; use a clean checkout";
const commitSha = /^[0-9a-f]{40}$/;

function run(cwd: string, command: string, args: string[], options: {
  env?: NodeJS.ProcessEnv; input?: string; status?: number;
} = {}) {
  const result = spawnSync(command, args, {
    cwd, encoding: "utf8", env: options.env, input: options.input, maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== (options.status ?? 0)) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.signal ?? result.status}):\n` +
      [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n"));
  }
  return result.stdout;
}

const git = (cwd: string, ...args: string[]) => run(cwd, "git", args);
const text = (cwd: string, path: string) => readFileSync(join(cwd, path), "utf8");
const node = (cwd: string, ...args: string[]) => run(cwd, process.execPath, args);
const paths = (nul: string) => nul.split("\0").filter(Boolean);
const commit = (cwd: string, ref: string) => git(cwd, "rev-parse", "--verify", `${ref}^{commit}`).trim();

function requireAncestor(cwd: string, ancestor: string, descendant: string, error: string) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 1) throw new Error(error);
  if (result.status !== 0) throw new Error(`git merge-base failed: ${result.stderr.trim()}`);
}

function selectRevision(source: string, main: string, revision?: string) {
  if (revision === undefined) return main;
  const [resolved, ...others] = git(source, "rev-parse", `--disambiguate=${revision.toLowerCase()}`).trim().split("\n");
  if (!resolved || others.length || git(source, "cat-file", "-t", resolved).trim() !== "commit") {
    throw new Error(`--rev ${revision} is not an unambiguous commit SHA on ${patchesRepo} main`);
  }
  requireAncestor(source, resolved, main, `--rev ${revision} is not merged on ${patchesRepo} main`);
  return resolved;
}

function replacePin(input: string, pattern: RegExp, before: string, after: string, label: string) {
  const matches = [...input.matchAll(pattern)];
  if (matches.length !== 1 || matches[0][2] !== before) throw new Error(`${label}: expected pin ${before}`);
  return input.replace(pattern, (_line, prefix: string, _pin: string, suffix: string) => prefix + after + suffix);
}

function patchVersions(repository: string) {
  return new Map(readdirSync(join(repository, patchesPath)).filter(file => file.endsWith(".patch.json")).map(file => {
    const raw = text(repository, `${patchesPath}/${file}`);
    const { name, version } = JSON.parse(raw) as { name?: string; version: string };
    const id = file.slice(0, -".patch.json".length);
    return [id, { raw, name: name ?? id, version }] as const;
  }));
}

function remotePatchVersions(repository: string) {
  const { remotePatches } = parseCatalogUpstreamPins(text(repository, catalogPath), catalogPath);
  return new Map(remotePatches.map(entry => [entry.id, {
    name: entry.name ?? entry.id,
    version: entry.version,
    sha256: entry.sha256,
  }] as const));
}

function workingChanges(repository: string) {
  return paths(git(repository, "--no-optional-locks", "status", "--porcelain=v1", "-z",
    "--no-renames", "--untracked-files=all"));
}

function sameFile(a: string, b: string) {
  const first = lstatSync(a, { throwIfNoEntry: false });
  const second = lstatSync(b, { throwIfNoEntry: false });
  return first?.isFile() && second?.isFile() && (first.mode & 0o111) === (second.mode & 0o111) &&
    readFileSync(a).equals(readFileSync(b));
}

/** Populate a real `node_modules/` directory in a disposable patches checkout using symlinks to
 * study's locked packages so `node_modules/` matches `.gitignore` and stays offline. */
export function syncSourceNodeModules(sourceDir: string, studyNodeModules: string): void {
  const dest = join(sourceDir, "node_modules");
  if (!existsSync(join(sourceDir, "package.json"))) {
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      rmSync(dest, { recursive: true, force: true });
    }
    return;
  }
  if (lstatSync(dest, { throwIfNoEntry: false }) || !existsSync(studyNodeModules)) {
    return;
  }
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(studyNodeModules)) {
    symlinkSync(join(studyNodeModules, entry), join(dest, entry));
  }
}

export function checkCompetingPublications(cwd: string, api = (endpoint: string) =>
  JSON.parse(run(cwd, "gh", ["api", "--hostname", "github.com", "--paginate", "--slurp", endpoint])) as object[][], verified = new Map<number, string>()) {
  const competitors: string[] = [];
  try {
    const pulls = api(`repos/${studyRepo}/pulls?state=open&per_page=100`).flat() as { number: number; html_url: string; head?: { sha: string } }[];
    for (const { number, html_url, head } of pulls) {
      if (verified.has(number) && verified.get(number) === head?.sha) continue;
      const files = api(`repos/${studyRepo}/pulls/${number}/files?per_page=100`).flat() as
        { filename: string; previous_filename?: string }[];
      if (files.some(f => f.filename.startsWith(historyPath) || f.previous_filename?.startsWith(historyPath))) {
        competitors.push(html_url);
      } else if (files.length >= 3000) {
        throw new Error(`GitHub's file limit prevents checking ${html_url} completely`);
      }
    }
  } catch (error) {
    throw new Error(`Could not check open study PRs for distribution changes: ${error instanceof Error ? error.message : error}`);
  }
  if (competitors.length) {
    throw new Error(`Coordinate distribution publication order before allocating a revision: ${competitors.join(", ")}`);
  }
}

type Snapshot = ReturnType<typeof readDistributionHistory>[number];

/** Sync and validate in disposable, already pinned checkouts. Never use a live worktree here. */
export async function prepareWebPatchCandidate({
  candidate, source, base, selected, existingBatch, checkOpenPullRequests, addDistributionNote, log = console.log,
}: {
  candidate: string; source: string; base: string; selected: string; existingBatch?: string;
  checkOpenPullRequests: () => void; addDistributionNote?: (previous: Snapshot, next: Snapshot) => string;
  log?: (message: string) => void;
}) {
  const head = commit(candidate, "HEAD");
  if (commit(source, "HEAD") !== selected) throw new Error("Patch checkout does not match selected SHA");
  const web = join(candidate, webPath);
  const pin = text(candidate, pinPath);
  const current = publishedRevision(join(candidate, pinPath), web);
  const {
    bundle_revision: bundleRevision,
    bundle_sha256: oldBundleDigest,
    upstream_patches_sha256: oldUpstreamDigest,
  } = parseToml(pin);
  if (bundleRevision !== current) throw new Error(`${pinPath}: source and notes revisions must agree`);
  requireAncestor(source, current, selected, `Selected patch commit ${selected} does not descend from the current pin ${current}`);

  log(`Patch source and notes: ${current} -> ${selected}`);
  const range = `${current}..${selected}`;
  log(git(source, "log", "--no-color", "--format=%h %s", range).trim() || "No merged commits since the current pin.");
  const sync = (...args: string[]) => run(candidate, process.execPath, ["tools/sync-web-patches.ts", ...args], {
    // Only the exact commit already verified on canonical main may run its mise tasks.
    env: { ...process.env, MISE_TRUSTED_CONFIG_PATHS: source },
  });
  const configured = sync("--list").trim().split("\n");
  const changedSource = paths(git(source, "diff", "--no-renames", "--name-only", "-z", range, "--", "patches/", "changelog/", "data/891flash.toml"));
  const outsideBundle = new Set(changedSource.flatMap(path => {
    const id = path.match(/^patches\/([^/]+)\//)?.[1];
    return id && !configured.includes(id) ? [id] : [];
  }));
  if (outsideBundle.size) log(`Not in the configured bundle; review integration: ${[...outsideBundle].join(", ")}`);
  if (changedSource.includes("data/891flash.toml")) {
    log("Upstream 891flash patch pin changed: data/891flash.toml");
  }
  const notes = changedSource.filter(path => path.startsWith("changelog/"));
  if (notes.length) log(`Upstream changelog files changed:\n  ${notes.join("\n  ")}`);
  log("Follow-ups: review operator notes and distributionRevision, curate data/public-changelog/ via " +
    ".agents/skills/ft891-public-changelog/SKILL.md, check guides and simulator behavior, " +
    "Recommended and historical presets, and the preset action registry if [[actions]] changed.");

  const missing = configured.filter(id => !lstatSync(join(source, "patches", id, "patch.toml"), { throwIfNoEntry: false })?.isFile());
  if (missing.length) {
    throw new Error(`Missing configured patch manifests: ${missing.join(", ")}; review bundle integration or choose an earlier merged --rev`);
  }
  const before = patchVersions(candidate);
  const beforeRemote = remotePatchVersions(candidate);
  for (const args of [[], ["--check"]]) {
    log(sync("--patches-dir", source, ...args).trimEnd());
    if (workingChanges(source).length) throw new Error("Patch build modified its source checkout");
  }
  const after = patchVersions(candidate);
  const afterRemote = remotePatchVersions(candidate);
  if (after.size !== configured.length || configured.some(id => !after.has(id))) {
    throw new Error("Web patch inventory does not match the configured sync list; review bundle integration");
  }
  const changes = [...after].flatMap(([id, next]) => {
    const previous = before.get(id);
    return next.raw === previous?.raw ? [] : [`${id}: ${previous?.version ?? "(new)"} -> ${next.version}`];
  });
  log(changes.length ? `Changed bundled patches:\n  ${changes.join("\n  ")}` : "No bundled patch JSON changes.");
  const remoteChanges = [...afterRemote].flatMap(([id, next]) => {
    const previous = beforeRemote.get(id);
    return previous && next.version === previous.version && next.sha256 === previous.sha256
      ? [] : [`${id}: ${previous?.version ?? "(new)"} -> ${next.version}`];
  });
  if (remoteChanges.length) {
    log(`Changed upstream 891flash patches:\n  ${remoteChanges.join("\n  ")}`);
  }
  const upstreamPinPath = join(source, "data/891flash.toml");
  if (afterRemote.size && lstatSync(upstreamPinPath, { throwIfNoEntry: false })?.isFile()) {
    const upstreamPin = parseUpstreamFlashPin(readFileSync(upstreamPinPath, "utf8"), upstreamPinPath);
    if (upstreamPin.schema === "v2") {
      const unenrolledRemote = Object.keys(upstreamPin.patches).filter(id => !afterRemote.has(id)).sort();
      if (unenrolledRemote.length) {
        log(`Upstream 891flash patches not enrolled in catalog.js; review integration: ${unenrolledRemote.join(", ")}`);
      }
    }
  }

  const bundleDigest = webBundleSha256(web);
  const upstreamDigest = catalogUpstreamPatchesSha256(join(candidate, catalogPath));
  let updatedPin = [["bundle_revision", current, selected], ["revision", current, selected],
    ["bundle_sha256", String(oldBundleDigest), bundleDigest]].reduce((content, [key, oldValue, newValue]) =>
    replacePin(content, new RegExp(`^(${key} = ")([0-9a-f]+)(")$`, "gm"), oldValue, newValue, pinPath), pin);
  if (upstreamDigest !== null) {
    if (typeof oldUpstreamDigest === "string") {
      updatedPin = replacePin(updatedPin, /^(upstream_patches_sha256 = ")([0-9a-f]{64})(")$/gm,
        oldUpstreamDigest, upstreamDigest, pinPath);
    } else {
      updatedPin = updatedPin.trimEnd() +
        "\n# Canonical SHA-256 of upstream 891flash patch pins synced from ft-891-patches data/891flash.toml.\n" +
        `upstream_patches_sha256 = "${upstreamDigest}"\n`;
    }
  }
  writeFileSync(join(candidate, pinPath), updatedPin);
  const catalog = text(candidate, catalogPath);
  writeFileSync(join(candidate, catalogPath), replacePin(catalog,
    /^(export const PATCHES_REPO_BASE = "https:\/\/github\.com\/rwjblue\/ft-891-patches\/blob\/)([0-9a-f]{40})(";)$/gm,
    current, selected, catalogPath));
  log(`Bundle SHA-256: ${bundleDigest}${bundleDigest === oldBundleDigest ? " (unchanged)" : ""}`);
  if (upstreamDigest !== null) {
    log(`Upstream patches SHA-256: ${upstreamDigest}${upstreamDigest === oldUpstreamDigest ? " (unchanged)" : ""}`);
  }

  node(candidate, "tools/build-mod-guides.ts");
  if (existsSync(join(candidate, "tools/menu-bus-items.ts"))) {
    node(candidate, "tools/menu-bus-items.ts", "--emit-module");
  }
  const distribution: typeof import("./firmware-distribution.ts") = await import(
    pathToFileURL(join(candidate, "tools/firmware-distribution.ts")).href);
  const previous = distribution.readDistributionHistory(candidate).at(-1)!;
  const inputs = await distribution.loadDistributionInputs();
  const next = await distribution.generateDistribution(previous.revision + 1, inputs, previous);
  const unintegrated = configured.filter(id => !Object.hasOwn(next.firmware.patches, id));
  if (unintegrated.length) throw new Error(`Missing catalog, provider or automatic patch integration: ${unintegrated.join(", ")}`);
  const needsRevision = next.firmwareSha256 !== previous.firmwareSha256;
  let snapshotPath: string | undefined;
  if (needsRevision) {
    if (paths(git(candidate, "diff", "--name-only", "-z", base, head, "--", historyPath)).length) {
      throw new Error("Study HEAD already changes distribution history; discard or finish the unpublished distribution first");
    }
    snapshotPath = `${historyPath}${next.revision}.json`;
    const pending = existingBatch && join(existingBatch, snapshotPath);
    const existing = pending && lstatSync(pending, { throwIfNoEntry: false });
    if (pending && existing) {
      const expected = serializeDistribution(next, 2);
      if (!existing.isFile() || readFileSync(pending, "utf8") !== expected) {
        throw new Error(`Local ${snapshotPath} differs from the generated snapshot; refusing to overwrite it`);
      }
      writeFileSync(join(candidate, snapshotPath), expected, { flag: "wx" });
    } else {
      checkOpenPullRequests();
      log(node(candidate, "tools/firmware-distribution.ts", "--write").trimEnd());
    }
  }
  log(node(candidate, "tools/firmware-distribution.ts", "--check-base", base, "--published-patches", source).trimEnd());
  log(`Distribution ${needsRevision ? next.revision : previous.revision} ` +
    `${needsRevision ? "proposed" : "unchanged"}: ${needsRevision ? next.snapshotSha256 : previous.snapshotSha256}`);
  const outputs = [
    ...bundleMetadata.filter(path => path !== distributionNotesPath || existsSync(join(candidate, path))),
    ...configured.map(id => `${patchesPath}/${id}.patch.json`),
  ];
  if (existsSync(join(candidate, distributionNotesPath))) {
    const targetRevision = needsRevision ? next.revision : previous.revision;
    const existingNotes = readDistributionNotes(candidate) ?? {};
    const updatedNotes = reconcileDistributionPatchNotes(
      source,
      { predecessor: current, selected },
      existingNotes,
      targetRevision,
    );
    writeFileSync(join(candidate, distributionNotesPath), serializeDistributionNotes(updatedNotes));
  }
  if (snapshotPath) {
    outputs.push(snapshotPath);
    const note = addDistributionNote?.(previous, next);
    if (note) outputs.push(note);
  }
  log(node(candidate, "tools/build-changelog-index.ts", "--published-patches", source).trimEnd());
  if (existsSync(join(candidate, "tools/public-changelog.ts"))) {
    const auditOut = node(candidate, "tools/public-changelog.ts", "--published-patches", source).trimEnd();
    log(auditOut);
    if (!auditOut.includes("0 uncovered notes")) {
      log("Queue public changelog curation: follow .agents/skills/ft891-public-changelog/SKILL.md to bundle curated notes in this distribution PR.");
    }
  }

  const localVersions = [...new Set([...before.keys(), ...after.keys()])].map(id => ({
    id, name: after.get(id)?.name ?? before.get(id)!.name,
    before: before.get(id)?.version, after: after.get(id)?.version,
  }));
  const remoteVersions = [...new Set([...beforeRemote.keys(), ...afterRemote.keys()])].map(id => ({
    id, name: afterRemote.get(id)?.name ?? beforeRemote.get(id)!.name,
    before: beforeRemote.get(id)?.version, after: afterRemote.get(id)?.version,
  }));
  return { outputs, snapshot: needsRevision ? next : null, bundleDigest, versions: [...localVersions, ...remoteVersions] };
}

export async function updateWebPatches({
  repository = studyRoot, dryRun = false, revision,
  studyRemote = `https://github.com/${studyRepo}.git`, patchesRemote = `https://github.com/${patchesRepo}.git`,
  checkOpenPullRequests = checkCompetingPublications,
}: { repository?: string; dryRun?: boolean; revision?: string; studyRemote?: string; patchesRemote?: string;
  checkOpenPullRequests?: (cwd: string) => void } = {}) {
  if (revision !== undefined && !/^[0-9a-f]{4,40}$/i.test(revision)) throw new Error("--rev requires a full or short commit SHA");
  if (workingChanges(repository).some(entry => {
    const path = entry.slice(3);
    return !(entry.startsWith(" M ") || entry.startsWith("?? ")) ||
      !(bundleMetadata.includes(path) || path.startsWith(`${patchesPath}/`) || path.startsWith(historyPath));
  })) throw new Error(localEdits);
  const head = commit(repository, "HEAD");
  const temp = mkdtempSync(join(tmpdir(), "ft891-web-patch-batch-"));
  const candidate = join(temp, "study");
  const source = join(temp, "patches");
  try {
    // Validate in disposable checkouts. The real index, refs, ignored output and
    // working files are untouched until a single, checked patch can be applied.
    git(temp, "clone", "--quiet", "--shared", "--no-checkout", "--", repository, candidate);
    git(candidate, "fetch", "--quiet", "--no-tags", studyRemote, `+${mainRef}:refs/remotes/origin/main`);
    const base = commit(candidate, "origin/main");
    requireAncestor(candidate, base, head, "Study checkout is behind origin/main; update from main before preparing a batch");
    git(candidate, "checkout", "--quiet", "--detach", head);
    symlinkSync(join(repository, "node_modules"), join(candidate, "node_modules"), "dir");

    const current = publishedRevision(join(candidate, pinPath), join(candidate, webPath));
    const { revision: published } = parseToml(git(candidate, "show", `${base}:${pinPath}`));
    if (typeof published !== "string" || !commitSha.test(published)) throw new Error(`${pinPath}: invalid origin/main pin`);

    git(temp, "clone", "--quiet", "--single-branch", "--branch", "main", "--no-tags", "--no-checkout", "--", patchesRemote, source);
    const selected = selectRevision(source, commit(source, "origin/main"), revision);
    requireAncestor(source, published, current, "The study patch pin does not descend from the published origin/main pin");
    git(source, "checkout", "--quiet", "--detach", selected);
    syncSourceNodeModules(source, join(repository, "node_modules"));
    const { outputs } = await prepareWebPatchCandidate({ candidate, source, base, selected, existingBatch: repository,
      checkOpenPullRequests: () => checkOpenPullRequests(repository) });

    const diffOptions = ["--binary", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];
    let patch = git(candidate, "diff", ...diffOptions, head, "--", ...outputs);
    const expected = paths(git(candidate, "diff", "--name-only", "-z", head, "--", ...outputs)).map(path => ` M ${path}`);
    for (const path of paths(git(candidate, "ls-files", "--others", "-z", "--", ...outputs))) {
      patch += run(candidate, "git", ["diff", ...diffOptions, "--no-index", "--", "/dev/null", path], { status: 1 });
      expected.push(`?? ${path}`);
    }
    const live = git(candidate, "ls-remote", "--exit-code", studyRemote, mainRef).trim().split("\t")[0];
    if (live !== base) throw new Error("Study origin/main advanced during preparation; update from main and retry");
    if (commit(repository, "HEAD") !== head) throw new Error("Study HEAD changed during preparation; retry from a stable checkout");
    const local = workingChanges(repository);
    if (local.length) {
      if (local.length !== expected.length || local.some(entry => !expected.includes(entry) ||
          !sameFile(join(repository, entry.slice(3)), join(candidate, entry.slice(3))))) {
        throw new Error(localEdits);
      }
      console.log("The exact batch is already prepared; no files changed.");
    } else if (!patch) {
      console.log("Already up to date; no files changed.");
    } else {
      run(repository, "git", ["apply", "--check", "--whitespace=nowarn"], { input: patch });
      if (!dryRun) run(repository, "git", ["apply", "--whitespace=nowarn"], { input: patch });
      console.log(`${dryRun ? "Dry run; would change" : "Prepared unstaged changes to"}:\n  ${expected.map(entry => entry.slice(3)).join("\n  ")}`);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: {
      "dry-run": { type: "boolean" }, rev: { type: "string" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) console.log("Usage: mise run update-web-patches [--dry-run] [--rev SHA]");
    else await updateWebPatches({ dryRun: values["dry-run"], revision: values.rev });
  } catch (error) {
    console.error(`update-web-patches: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
