// Test-only reader for the two published histories. Do not import the indexer,
// renderer or their helpers: the CLI and the emitted file must not agree by accident.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@ltd/j-toml";

const repo = join(import.meta.dirname, "..");
const web = join(repo, "site/web");
const study = "ft-891-firmware-study";
const patches = "ft-891-patches";
const text = (path: string) => readFileSync(path, "utf8").replace(/\r\n?/g, "\n");

export function history(studyRoot = repo, notes?: string) {
  const sources = [[study, studyRoot]];
  if (notes !== undefined) sources.push([patches, notes]);
  const groups: { date: string; section: string; source: string; markdown: string; entries: object[] }[] = [];
  for (const [source, root] of sources) {
    for (const file of globSync("changelog/*/*.toml", { cwd: root }).sort()) {
      const date = file.split("/")[1];
      const { links = [], audience, ...note } = parse[1.0](text(join(root, file)), { joiner: "\n", bigint: false });
      if (audience === "developer") continue;
      assert.equal(audience, "operator");
      assert(Array.isArray(links) && Array.isArray(note.mods) && typeof note.section === "string");
      const severityLabel = note.severity === "critical" ? "**Critical fix:** " : "";
      const markdown = [`- ${severityLabel}${note.summary}`, ...links.map(link => {
        const match = String(link).match(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/(issues|pull)\/(\d+)$/);
        if (!match) return `<${link}>`;
        return `[${match[1] === source ? "" : match[1]}#${match[3]}](${link})`;
      })].join(" ");
      groups.push({ date, section: note.section, source, markdown, entries: note.mods.length ? [{ source, date, ...note }] : [] });
    }
  }
  const blocks = ["# Changelog", "Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog)."];
  const entries: object[] = [];
  let latestDate = "";
  for (const date of [...new Set(groups.map(g => g.date))].sort().reverse()) {
    const day = groups.filter(g => g.date === date);
    if (day.some(g => g.source === study)) blocks.push(`## ${date}`);
    for (const name of ["Added", "Changed", "Fixed"]) {
      const section = day.filter(g => g.section === name);
      entries.push(...section.flatMap(g => g.entries));
      const body = section.filter(g => g.source === study).map(g => g.markdown).join("\n");
      if (body) blocks.push(`### ${name}`, body);
    }
    if (entries.length && !latestDate) latestDate = date;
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
