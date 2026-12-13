// Test-only reader for the two published histories. Do not import the indexer,
// renderer or their helpers: the CLI and the emitted file must not agree by accident.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@ltd/j-toml";

const repo = join(import.meta.dirname, "../..");
const web = join(repo, "sim/web");
const study = "ft-891-firmware-study";
const patches = "ft-891-patches";
const text = (path: string) => readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
const catalog = text(join(web, "catalog.js")).split("export const PATCH_BY_ID")[0];
const ids = Array.from(catalog.matchAll(/^ +id: "([\w-]+)",/gm), m => m[1]).sort();

// Only those historical bullets infer audiences; new notes are explicit.
function legacy(line: string, date: string, section: string, source: string) {
  const mods = ids.filter(id => new RegExp(`(?<![\\w-])(?:ft891_)?${id}(?![\\w-])`, "i").test(line));
  if (!mods.length && /891flash|flasher|fram-verify|fram backup|recovery|reinstall|readback|erase/i.test(line)) mods.push("*");
  if (!mods.length) return [];
  const plain = line.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim().replace(/\s+/g, " ");
  const chars = [...plain];
  const cut = chars.slice(0, 240).join("").match(/^(.{60,}\. )/u);
  const summary = chars.length <= 240 ? plain : cut ? cut[1].trimEnd() : chars.slice(0, 239).join("").trimEnd() + "…";
  return [{ date, section, source, mods, summary }];
}

// Split at whole headings, keeping every other line for the human log. A
// sectionless preamble belongs to Changed even on a day with named sections.
function archiveGroups(root: string, source: string) {
  const days = text(join(root, "CHANGELOG.md")).split(/^##[ \t]+(\d{4}-\d\d-\d\d)[ \t]*(?:\n|$)/m);
  const groups = [];
  for (let i = 1; i < days.length; i += 2) {
    const date = days[i];
    const parts = ["Changed", ...days[i + 1].split(/^###[ \t]+([A-Za-z ]+?)[ \t]*(?:\n|$)/m)];
    for (let j = 0; j < parts.length; j += 2) {
      if (!parts[j + 1]) continue;
      const section = parts[j];
      const markdown = parts[j + 1].replace(/\n$/, "");
      const entries = Array.from(markdown.matchAll(/^- (.*(?:\n(?:  |\t).*)*)/gm)).flatMap(([, bullet]) => {
        const [first, ...rest] = bullet.split("\n");
        const continuation = rest.map(line => line.trim()).filter(line => line && !line.startsWith("- "));
        return legacy([first, ...continuation].join(" "), date, section, source);
      });
      groups.push({ date, section, source, markdown, entries });
    }
  }
  return groups;
}

export function history(studyRoot = repo, notes?: string) {
  const sources = [[study, studyRoot]];
  if (notes !== undefined) sources.push([patches, notes]);
  const groups: { date: string; section: string; source: string; markdown: string; entries: object[] }[] = [];
  for (const [source, root] of sources) {
    groups.push(...archiveGroups(root, source));
    for (const file of globSync("changelog/*/*.toml", { cwd: root }).sort()) {
      const date = file.split("/")[1];
      const { links = [], ...note } = parse[1.0](text(join(root, file)), { joiner: "\n" });
      assert(Array.isArray(links) && Array.isArray(note.mods) && typeof note.section === "string");
      const markdown = [`- ${note.summary}`, ...links.map(link => `<${link}>`)].join(" ");
      groups.push({ date, section: note.section, source, markdown, entries: note.mods.length ? [{ source, date, ...note }] : [] });
    }
  }
  const blocks = ["# Changelog"];
  const entries: object[] = [];
  const standard = ["Added", "Changed", "Fixed"];
  let latestDate = "";
  for (const date of [...new Set(groups.map(g => g.date))].sort().reverse()) {
    const day = groups.filter(g => g.date === date);
    // The index keeps ties across all nonstandard sections in source order.
    for (const name of standard) entries.push(...day.filter(g => g.section === name).flatMap(g => g.entries));
    entries.push(...day.filter(g => !standard.includes(g.section)).flatMap(g => g.entries));
    if (entries.length && !latestDate) latestDate = date;

    // --render is study-only and groups even nonstandard sections by name.
    const local = day.filter(g => g.source === study);
    if (!local.length) continue;
    blocks.push(`## ${date}`);
    for (const name of new Set([...standard, ...local.map(g => g.section)])) {
      const body = local.filter(g => g.section === name).map(g => g.markdown).join("\n").replace(/^\n+|\n+$/g, "");
      if (body) blocks.push(`### ${name}`, body);
    }
  }
  const repoVersions = Object.fromEntries(sources.filter(([, cwd]) => existsSync(join(cwd, ".git"))).map(([name, cwd]) => {
    const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
    return [name, { commit, short: commit.slice(0, 8) }];
  }));
  return { render: Buffer.from(blocks.join("\n\n") + "\n"), entries, latestDate, repoVersions };
}

export function indexBytes(entries: object[], latestDate: string, repoVersions: object, mixed: boolean) {
  const sources = mixed ? [study, patches] : [study];
  const bundledPatches = Object.fromEntries(globSync("patches/*.patch.json", { cwd: web }).sort().map(file => {
    const bytes = readFileSync(join(web, file));
    const { id, version } = JSON.parse(bytes.toString());
    return [id, { version, sha256: hash("sha256", bytes) }];
  }));
  const index = { schemaVersion: 1, latestDate, sources, repoVersions, bundledPatches, entries };
  return Buffer.from(JSON.stringify(index, null, 2) + "\n");
}
