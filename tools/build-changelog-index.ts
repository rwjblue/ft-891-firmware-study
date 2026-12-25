import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  loadChangelogTagIds,
  readDistributionNotes,
  readFragments,
  readText,
  render,
  sections,
  type Severity,
} from "./changelog.ts";
import { readDistributionHistory } from "./firmware-distribution.ts";
import { parseToml } from "./toml.ts";
import { catalogUpstreamPatchesSha256 } from "./upstream-flash-pin.ts";

export {
  catalogUpstreamPatchesSha256,
  computeUpstreamPatchesSha256,
  parseCatalogUpstreamPins,
  parseUpstreamFlashPin,
  verifyUpstreamFlashPinMatchesCatalog,
} from "./upstream-flash-pin.ts";

const repoRoot = join(import.meta.dirname, "..");
const web = join(repoRoot, "site/web");
const defaultCatalog = join(web, "catalog.js");
const patchesPin = join(repoRoot, "data/patches-web.toml");

interface Entry {
  date: string;
  section: string;
  source: string;
  mods: string[];
  summary: string;
  distributionRevision?: number;
  severity?: Severity;
  affectsDistributions?: number[];
}

function gitHeadCommit(root: string): string | undefined {
  // Never attribute a fixture to a parent repository. A worktree has a .git file.
  if (!existsSync(join(root, ".git"))) return;
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) return;
  const commit = result.stdout.trim().toLowerCase();
  return /^[0-9a-f]{40}$/.test(commit) ? commit : undefined;
}

function patchFiles(webDir: string): string[] {
  const dir = join(webDir, "patches");
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(dir).filter(name => name.endsWith(".patch.json")).sort();
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Hash the sorted shasum listing relative to the site root. */
export function webBundleSha256(webDir = web): string {
  const digest = createHash("sha256");
  for (const name of patchFiles(webDir)) {
    const hash = sha256(readFileSync(join(webDir, "patches", name)));
    digest.update(`${hash}  patches/${name}\n`);
  }
  return digest.digest("hex");
}

export function publishedRevision(pin = patchesPin, webDir = web): string {
  const text = readText(pin);
  let config: Record<string, unknown>;
  try {
    config = parseToml(text);
  } catch (error) {
    throw new Error(`${pin}: ${error instanceof Error ? error.message : error}`);
  }
  const revision = config.revision;
  if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision)) {
    throw new Error(`${pin}: expected an immutable patches commit`);
  }
  if (config.bundle_sha256 !== webBundleSha256(webDir)) {
    throw new Error(`${pin}: web bundle changed; verify with mise run sync-web-patches --check ` +
      "and refresh the patches pin (see docs/build-version-spec.md)");
  }
  const catalogPath = join(webDir, "catalog.js");
  if (existsSync(catalogPath)) {
    const expectedUpstream = catalogUpstreamPatchesSha256(catalogPath);
    if (expectedUpstream !== null) {
      if (config.upstream_patches_sha256 !== expectedUpstream) {
        throw new Error(`${pin}: upstream 891flash patch pins changed; verify with mise run sync-web-patches --check ` +
          "and refresh upstream_patches_sha256 (see docs/publishing-mods.md)");
      }
    } else if (config.upstream_patches_sha256 !== undefined) {
      throw new Error(`${pin}: unexpected upstream_patches_sha256 without remote catalog entries`);
    }
  } else if (config.upstream_patches_sha256 !== undefined) {
    throw new Error(`${pin}: missing catalog.js to verify upstream_patches_sha256`);
  }
  return revision;
}

export function publishedNotes(root: string, revision: string): string {
  if (gitHeadCommit(root) !== revision) throw new Error(`${root}: expected patches checkout at ${revision}`);
  if (!lstatSync(join(root, "changelog"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`${root}: expected changelog/`);
  }
  const status = spawnSync("git", [
    "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", "changelog", "data/891flash.toml",
  ], { cwd: root });
  if (status.status !== 0 || status.stdout.length) throw new Error(`${root}: expected clean patches notes`);
  return root;
}

function bundledPatches(webDir: string) {
  const patches = new Map<string, { version: string; sha256: string }>();
  for (const name of patchFiles(webDir)) {
    let raw: Buffer;
    let doc: unknown;
    try {
      raw = readFileSync(join(webDir, "patches", name));
      doc = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw));
    } catch {
      // Local previews skip unreadable and malformed files. The pin hashes every raw file.
      continue;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error(`${name}: expected a patch object`);
    const id = String(("id" in doc && doc.id) || name.replace(/\.patch\.json$/, ""));
    const version = String(("version" in doc && doc.version) || "");
    patches.set(id, { version, sha256: sha256(raw) });
  }
  return Object.fromEntries(patches);
}

export function buildChangelogIndex(
  sources: readonly (readonly [string, string])[],
  catalogJs = defaultCatalog,
  options: { requirePublishedPatchNotes?: boolean; distributionNotesRoot?: string } = {},
) {
  const tagIds = loadChangelogTagIds(catalogJs);
  const entries: Entry[] = [];
  const repoVersions = new Map<string, { commit: string; short: string }>();
  const studyRoot = options.distributionNotesRoot ??
    sources.find(([source]) => source === "ft-891-firmware-study")?.[1];
  let revisions: Set<number> | undefined;
  const hasDistribution = studyRoot
    ? (revision: number) => {
        revisions ??= new Set(readDistributionHistory(studyRoot).map(snapshot => snapshot.revision));
        return revisions.has(revision);
      }
    : undefined;
  const patchNoteRevisions = studyRoot ? readDistributionNotes(studyRoot, hasDistribution) : undefined;
  for (const [source, root] of sources) {
    const commit = gitHeadCommit(root);
    if (commit) repoVersions.set(source, { commit, short: commit.slice(0, 8) });
    const fragmentOptions = source === "ft-891-patches" && patchNoteRevisions
      ? {
          patchNoteRevisions,
          requirePatchNoteRevision: Boolean(options.requirePublishedPatchNotes),
          hasDistribution,
        }
      : undefined;
    for (const { links, audience, ...note } of readFragments(root, tagIds, fragmentOptions)) {
      if (audience === "operator" && note.mods?.length) entries.push({ source, ...note, mods: note.mods });
    }
  }
  // Stable ties retain source, then filename order.
  const order = new Map(sections.map((name, i) => [name, i]));
  entries.sort((a, b) => {
    if (a.date !== b.date) return a.date > b.date ? -1 : 1;
    return (order.get(a.section) ?? order.size) - (order.get(b.section) ?? order.size);
  });
  return {
    schemaVersion: 1 as const,
    latestDate: entries[0]?.date ?? "",
    sources: sources.map(([source]) => source),
    repoVersions: Object.fromEntries(repoVersions),
    bundledPatches: bundledPatches(dirname(catalogJs)),
    entries,
  };
}

const usage = `usage: build-changelog-index.ts [--study-changelog PATH] [--catalog-js PATH] [--out PATH]
       [--render [--developer | --all | --write] | --study-only | --patches-changelog PATH | --published-patches DIR | --published-revision]`;

// Continue accepting the former CHANGELOG.md argument without reading it.
function notesRoot(path: string): string {
  if (!["changelog", "CHANGELOG.md"].includes(basename(path))) throw new Error(`${path}: expected a changelog/ path`);
  return dirname(path);
}

function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    "study-changelog": { type: "string" },
    "catalog-js": { type: "string" },
    out: { type: "string" },
    render: { type: "boolean" },
    developer: { type: "boolean" },
    all: { type: "boolean" },
    write: { type: "boolean" },
    "study-only": { type: "boolean" },
    "patches-changelog": { type: "string" },
    "published-patches": { type: "string" },
    "published-revision": { type: "boolean" },
  } });
  if (values.help) {
    console.log(`${usage}

Index operator updates from dated TOML notes.
  --study-changelog PATH    Path to ft-891-firmware-study/changelog/
  --catalog-js PATH         Path to site/web/catalog.js
  --out PATH                Output JSON (default: site/web/changelog_index.json)
  --render                  Render study operator notes (or --developer, --all, --write for both files)
  --study-only              Ignore the optional sibling
  --patches-changelog PATH  Require this patches changelog/ directory (default: include sibling if present)
  --published-patches DIR   Require a clean patches checkout matching the reviewed web bundle pin
  --published-revision      Verify the bundle and print only its pinned patches revision`);
    return;
  }
  const modes = ["render", "study-only", "patches-changelog", "published-patches", "published-revision"] as const;
  const selected = modes.filter(mode => values[mode] !== undefined);
  if (selected.length > 1) throw new Error(`argument --${selected[1]}: not allowed with argument --${selected[0]}`);
  const views = [values.write, values.all, values.developer].filter(Boolean);
  if (views.length > 1 || (views.length && !values.render)) {
    throw new Error("use --render with at most one of --write, --all or --developer");
  }
  const study = values["study-changelog"] === undefined ? repoRoot : notesRoot(values["study-changelog"]);
  const catalog = values["catalog-js"] ?? defaultCatalog;
  if (values.render) {
    const notes = readFragments(study, loadChangelogTagIds(catalog));
    if (values.write) {
      writeFileSync(join(study, "CHANGELOG.md"), render(notes));
      writeFileSync(join(study, "CHANGELOG.development.md"), render(notes, "developer"));
    } else {
      process.stdout.write(render(notes, values.all ? "all" : values.developer ? "developer" : "operator"));
    }
    return;
  }
  if (values["published-revision"]) {
    console.log(publishedRevision(patchesPin, dirname(catalog)));
    return;
  }

  const sources: [string, string][] = [["ft-891-firmware-study", study]];
  const sibling = join(repoRoot, "../ft-891-patches/changelog");
  const published = values["published-patches"];
  if (published !== undefined) {
    const revision = publishedRevision(patchesPin, dirname(catalog));
    sources.push(["ft-891-patches", publishedNotes(published, revision)]);
  } else if (values["patches-changelog"] !== undefined) {
    sources.push(["ft-891-patches", notesRoot(values["patches-changelog"])]);
  } else if (!values["study-only"] && existsSync(sibling)) {
    sources.push(["ft-891-patches", dirname(sibling)]);
  }
  const index = buildChangelogIndex(sources, catalog, {
    requirePublishedPatchNotes: published !== undefined,
    distributionNotesRoot: study,
  });
  if (published !== undefined && index.sources.some(label => !index.repoVersions[label])) {
    throw new Error("publication requires both repository revisions");
  }
  const out = values.out ?? join(web, "changelog_index.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(index, null, 2) + "\n");
  console.log(`Wrote ${index.entries.length} changelog entries (latest ${index.latestDate}) ` +
    `from ${index.sources.join(", ")} -> ${out}`);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`${usage}\nbuild-changelog-index.ts: error: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
