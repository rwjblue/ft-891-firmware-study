import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseToml } from "./toml.ts";

export const sections = ["Added", "Changed", "Fixed"];
export const dateHeading = /^##[\p{White_Space}\x1c-\x1f]+(\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2})[\p{White_Space}\x1c-\x1f]*$/u;
export const sectionHeading = /^###[\p{White_Space}\x1c-\x1f]+([A-Za-z ]+?)[\p{White_Space}\x1c-\x1f]*$/u;

export interface Fragment {
  date: string;
  section: string;
  summary: string;
  mods: string[];
  links?: string[];
}

export function readText(path: string): string {
  const bytes = readFileSync(path);
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.replace(/\r\n?/g, "\n");
  } catch {
    throw new Error(`${path}: invalid UTF-8`);
  }
}

// Historical whitespace includes the ASCII separators but not the BOM (unlike JS trim).
export function strip(text: string): string {
  return text.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, "");
}

// Match splitlines(): a single final line ending does not add a blank line.
export function lines(text: string): string[] {
  const result = text.split(/\r\n|[\n-\r\x1c-\x1e\x85\u2028\u2029]/);
  if (result.at(-1) === "") result.pop();
  return result;
}

export function loadCatalogModIds(catalogJs: string): Set<string> {
  const text = readText(catalogJs);
  const start = text.indexOf("export const PATCH_CATALOG");
  const end = text.indexOf("export const PATCH_BY_ID");
  if (start < 0 || end <= start) throw new Error(`could not locate PATCH_CATALOG in ${catalogJs}`);
  // Do not execute the catalog or include preset IDs.
  const ids = text.slice(start, end).matchAll(/^\s*id:\s*"([a-z0-9_-]+)"\s*,/gm);
  return new Set(Array.from(ids, match => match[1]));
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function httpsLink(url: string): boolean {
  return /^https:\/\/[^/<>]+\/[^<>]+$/.test(url) && !/[\p{White_Space}\x1c-\x1f]/u.test(url);
}

function readNote(path: string, date: string, modIds: ReadonlySet<string>): Fragment {
  if (!lstatSync(path).isFile() || !/^[a-z0-9]+(?:-[a-z0-9]+)*\.toml$/.test(basename(path))) {
    throw new Error(`${path}: expected a lowercase descriptive-slug.toml file`);
  }
  const text = readText(path);
  try {
    const note = parseToml(text);
    validateNote(note, modIds);
    // Preserve TOML field order in the Decoder's serialized index.
    return { date, ...note };
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}

function validateNote(
  note: Record<string, unknown>, modIds: ReadonlySet<string>,
): asserts note is Omit<Fragment, "date"> {
  const extra = Object.keys(note).filter(key => !["section", "summary", "mods", "links"].includes(key));
  if (extra.length) throw new Error(`unknown fields: ['${extra.sort().join("', '")}']`);
  const { section, summary, mods, links = [] } = note;
  if (typeof section !== "string" || !sections.includes(section)) {
    throw new Error(`section must be one of ('${sections.join("', '")}')`);
  }
  if (typeof summary !== "string" || !strip(summary) || lines(summary).length !== 1) {
    throw new Error("summary must be a nonempty line");
  }
  if (!strings(mods)) throw new Error('mods must be an array of IDs, ["*"] or []');
  if (new Set(mods).size !== mods.length || (mods.includes("*") && mods.length !== 1)) {
    throw new Error('mods must be distinct and "*" must stand alone');
  }
  const unknown = mods.filter(id => id !== "*" && !modIds.has(id));
  if (unknown.length) throw new Error(`unknown mod IDs: ['${unknown.sort().join("', '")}']`);
  if (!strings(links) || !links.every(httpsLink)) {
    throw new Error("links must be an array of HTTPS links");
  }
}

export function readFragments(root: string, modIds: ReadonlySet<string>): Fragment[] {
  const directory = join(root, "changelog");
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return []; // Legacy-only checkout.
  if (!stat.isDirectory()) throw new Error(`${directory}: expected a real directory`);
  const notes: Fragment[] = [];
  for (const date of readdirSync(directory).sort().reverse()) {
    const day = join(directory, date);
    if (!lstatSync(day).isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error(`${day}: expected a YYYY-MM-DD directory`);
    }
    const parsed = new Date(`${date}T00:00:00Z`);
    if (date.startsWith("0000") || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new Error(`${day}: invalid calendar date`);
    }
    for (const filename of readdirSync(day).sort()) {
      notes.push(readNote(join(day, filename), date, modIds));
    }
  }
  return notes;
}

/** Preserve complete historical Markdown, not the Decoder's abridged summaries. */
export function render(archive: string, modIds: ReadonlySet<string>): string {
  const groups = new Map<string, Map<string, string[]>>();
  function append(date: string, section: string, line: string) {
    const day = groups.get(date) ?? new Map<string, string[]>();
    groups.set(date, day);
    const body = day.get(section) ?? [];
    body.push(line);
    day.set(section, body);
  }

  let date = "";
  let section = "Changed";
  for (const line of lines(readText(archive))) {
    const day = dateHeading.exec(line);
    const heading = sectionHeading.exec(line);
    if (day) {
      date = day[1];
      section = "Changed";
    } else if (heading) {
      section = heading[1];
    } else if (date) {
      append(date, section, line);
    }
  }
  for (const note of readFragments(dirname(archive), modIds)) {
    const links = (note.links ?? []).map(url => ` <${url}>`).join("");
    append(note.date, note.section, `- ${note.summary}${links}`);
  }

  const blocks = ["# Changelog"];
  for (const day of [...groups.keys()].sort().reverse()) {
    const group = groups.get(day)!;
    blocks.push(`## ${day}`);
    for (const name of new Set([...sections, ...group.keys()])) {
      const body = group.get(name)?.join("\n").replace(/^\n+|\n+$/g, "");
      if (body) blocks.push(`### ${name}`, body);
    }
  }
  return blocks.join("\n\n") + "\n";
}
