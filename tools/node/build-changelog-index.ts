import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import {
  dateHeading, lines, loadCatalogModIds, readFragments, readText, render, sectionHeading, sections, strip,
} from "./changelog.ts";
import { parseToml } from "./toml.ts";

const repoRoot = join(import.meta.dirname, "../..");
const web = join(repoRoot, "sim/web");
const defaultCatalog = join(web, "catalog.js");
const patchesPin = join(repoRoot, "data/patches-web.toml");
const generalKeywords = [
  "891flash", "flasher", "fram-verify", "fram backup", "recovery", "reinstall", "readback", "erase",
];

interface Entry {
  date: string;
  section: string;
  source: string;
  mods: string[];
  summary: string;
}

function detectMods(raw: string, modIds: ReadonlySet<string>): string[] {
  const found = new Set<string>();
  const lower = raw.toLowerCase();
  for (const [, token] of lower.matchAll(/`([^`]+)`/g)) {
    const id = strip(token);
    if (modIds.has(id)) {
      found.add(id);
    } else if (id.startsWith("ft891_")) {
      const tail = id.slice("ft891_".length).replace(/\.patch\.json$/, "");
      if (modIds.has(tail)) found.add(tail);
    }
  }
  // Standalone IDs in prose also cover `patches/<id>/...` paths.
  for (const [id] of lower.matchAll(/[a-z0-9_-]+/g)) {
    if (modIds.has(id)) found.add(id);
  }
  if (found.size) return [...found].sort();
  return generalKeywords.some(keyword => lower.includes(keyword)) ? ["*"] : [];
}

function summarize(raw: string): string {
  const labels = raw.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  const text = strip(labels.replace(/[\p{White_Space}\x1c-\x1f]+/gu, " "));
  // The historical 240-character limit counts code points, not UTF-16 units.
  const chars = Array.from(text);
  if (chars.length <= 240) return text;
  const head = chars.slice(0, 240);
  const cut = head.findLastIndex((c, i) => c === "." && head[i + 1] === " ");
  if (cut >= 60) return head.slice(0, cut + 1).join("");
  return head.slice(0, -1).join("").replace(/ $/, "") + "…";
}

/** Only archived Markdown uses heuristics. Fragments always supply their own audience. */
export function parseChangelogMarkdown(text: string, modIds: ReadonlySet<string>, source: string): Entry[] {
  const entries: Entry[] = [];
  let date = "";
  let section = "Changed";
  let bullet: string[] = [];
  function flush() {
    if (!bullet.length) return;
    const raw = bullet.map(strip).filter(Boolean).join(" ");
    bullet = [];
    const mods = detectMods(raw, modIds);
    if (mods.length) entries.push({ date, section, source, mods, summary: summarize(raw) });
  }

  for (const line of lines(text)) {
    const day = dateHeading.exec(line);
    const heading = sectionHeading.exec(line);
    if (day) {
      flush();
      date = day[1];
      section = "Changed";
    } else if (heading) {
      flush();
      section = heading[1];
    } else if (date && line.startsWith("- ")) {
      flush();
      bullet.push(line.slice(2));
    } else if (bullet.length && (line.startsWith("  ") || line.startsWith("\t"))) {
      if (!/^[\p{White_Space}\x1c-\x1f]*- /u.test(line)) bullet.push(line);
    } else if (!strip(line)) {
      flush();
    }
  }
  flush();
  return entries;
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

/** Bind the reviewed notes revision to the complete, sorted shasum listing. */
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
  const digest = createHash("sha256");
  for (const name of patchFiles(webDir)) {
    const hash = sha256(readFileSync(join(webDir, "patches", name)));
    digest.update(`${hash}  sim/web/patches/${name}\n`);
  }
  if (config.bundle_sha256 !== digest.digest("hex")) {
    throw new Error(`${pin}: web bundle changed; verify with mise run sync-web-patches --check ` +
      "and refresh the patches pin (see docs/build-version-spec.md)");
  }
  return revision;
}

export function publishedArchive(root: string, revision: string): string {
  if (gitHeadCommit(root) !== revision) throw new Error(`${root}: expected patches checkout at ${revision}`);
  const archive = join(root, "CHANGELOG.md");
  if (!lstatSync(archive, { throwIfNoEntry: false })?.isFile() ||
      !lstatSync(join(root, "changelog"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`${root}: expected both CHANGELOG.md and changelog/`);
  }
  const status = spawnSync("git", [
    "--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--", "CHANGELOG.md", "changelog",
  ], { cwd: root });
  if (status.status !== 0 || status.stdout.length) throw new Error(`${root}: expected clean patches notes`);
  return archive;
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

export function buildChangelogIndex(sources: readonly (readonly [string, string])[], catalogJs = defaultCatalog) {
  const modIds = loadCatalogModIds(catalogJs);
  const entries: Entry[] = [];
  const repoVersions = new Map<string, { commit: string; short: string }>();
  for (const [source, path] of sources) {
    const commit = gitHeadCommit(dirname(path));
    if (commit) repoVersions.set(source, { commit, short: commit.slice(0, 8) });
    entries.push(...parseChangelogMarkdown(readText(path), modIds, source));
    for (const { links, ...note } of readFragments(dirname(path), modIds)) {
      if (note.mods.length) entries.push({ source, ...note });
    }
  }
  // Stable ties retain source, then history and filename order.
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
       [--render | --study-only | --patches-changelog PATH | --published-patches DIR | --published-revision]`;

function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    "study-changelog": { type: "string" },
    "catalog-js": { type: "string" },
    out: { type: "string" },
    render: { type: "boolean" },
    "study-only": { type: "boolean" },
    "patches-changelog": { type: "string" },
    "published-patches": { type: "string" },
    "published-revision": { type: "boolean" },
  } });
  if (values.help) {
    console.log(`${usage}

Index operator updates from Markdown history and dated notes.
  --study-changelog PATH    Path to ft-891-firmware-study CHANGELOG.md
  --catalog-js PATH         Path to sim/web/catalog.js
  --out PATH                Output JSON (default: sim/web/changelog_index.json)
  --render                  Print the full study log instead of JSON
  --study-only              Ignore the optional sibling
  --patches-changelog PATH  Require this patches CHANGELOG.md (default: include sibling if present)
  --published-patches DIR   Require a clean patches checkout matching the reviewed web bundle pin
  --published-revision      Verify the bundle and print only its pinned patches revision`);
    return;
  }
  const modes = ["render", "study-only", "patches-changelog", "published-patches", "published-revision"] as const;
  const selected = modes.filter(mode => values[mode] !== undefined);
  if (selected.length > 1) throw new Error(`argument --${selected[1]}: not allowed with argument --${selected[0]}`);
  const study = values["study-changelog"] ?? join(repoRoot, "CHANGELOG.md");
  const catalog = values["catalog-js"] ?? defaultCatalog;
  if (values.render) {
    process.stdout.write(render(study, loadCatalogModIds(catalog)));
    return;
  }
  if (values["published-revision"]) {
    console.log(publishedRevision(patchesPin, dirname(catalog)));
    return;
  }

  const sources: [string, string][] = [["ft-891-firmware-study", study]];
  const sibling = join(repoRoot, "../ft-891-patches/CHANGELOG.md");
  const published = values["published-patches"];
  if (published !== undefined) {
    const revision = publishedRevision(patchesPin, dirname(catalog));
    sources.push(["ft-891-patches", publishedArchive(published, revision)]);
  } else if (values["patches-changelog"] !== undefined) {
    sources.push(["ft-891-patches", values["patches-changelog"]]);
  } else if (!values["study-only"] && statSync(sibling, { throwIfNoEntry: false })?.isFile()) {
    sources.push(["ft-891-patches", sibling]);
  }
  const index = buildChangelogIndex(sources, catalog);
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
