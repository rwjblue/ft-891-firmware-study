import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readDistributionHistory } from "./firmware-distribution.ts";
import { parseToml } from "./toml.ts";

export const sections = ["Added", "Changed", "Fixed"];
export const severities = ["critical"] as const;
export type Severity = typeof severities[number];
export const distributionNotesPath = "data/distribution-notes.json";
export interface Fragment {
  date: string;
  audience: "operator" | "developer";
  section: string;
  summary: string;
  mods?: string[];
  links?: string[];
  distributionRevision?: number;
  severity?: Severity;
  affectsDistributions?: number[];
}

export interface DistributionNotesManifest {
  schemaVersion: 1;
  patchNotes: Record<string, number>;
}

export function readText(path: string): string {
  return decodeChangelogText(path, readFileSync(path));
}

export function decodeChangelogText(path: string, bytes: Uint8Array): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return text.replace(/\r\n?/g, "\n");
  } catch {
    throw new Error(`${path}: invalid UTF-8`);
  }
}

// Historical whitespace includes the ASCII separators but not the BOM (unlike JS trim).
function strip(text: string): string {
  return text.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, "");
}

// Match splitlines(): a single final line ending does not add a blank line.
function lines(text: string): string[] {
  const result = text.split(/\r\n|[\n-\r\x1c-\x1e\x85\u2028\u2029]/);
  if (result.at(-1) === "") result.pop();
  return result;
}

function catalogIds(text: string) {
  return Array.from(text.matchAll(/^\s*id:\s*"([a-z0-9_-]+)"\s*,/gm), match => match[1]);
}

function catalogSource(text: string, catalogJs: string) {
  const start = text.indexOf("export const PATCH_CATALOG");
  const end = text.indexOf("export const PATCH_BY_ID");
  if (start < 0 || end <= start) throw new Error(`could not locate PATCH_CATALOG in ${catalogJs}`);
  return text.slice(start, end);
}

export function loadCatalogModIds(catalogJs: string): Set<string> {
  return new Set(catalogIds(catalogSource(readText(catalogJs), catalogJs)));
}

export function loadChangelogTagIds(catalogJs: string): Set<string> {
  const text = readText(catalogJs);
  const catalog = catalogSource(text, catalogJs);
  const retired = text.match(/^export const RETIRED_BUILD_MODS = Object\.freeze\(\[([\s\S]*?)^\]\);/m)?.[1] ?? "";
  const providers = text.match(/^export const GRID_PROVIDERS = \[([\s\S]*?)^\];/m)?.[1] ?? "";
  const result = new Set([...catalogIds(catalog), ...catalogIds(retired), ...catalogIds(providers)]);
  // sync-web-patches.ts writes a single JSON array, never evaluate catalog JS.
  for (const [, raw] of catalog.matchAll(/^\s*aliases:\s*(.*),$/gm)) {
    const aliases: unknown = JSON.parse(raw!);
    if (!strings(aliases)) throw new Error(`Expected an array of mod aliases in ${catalogJs}`);
    for (const alias of aliases) {
      if (!/^[a-z][a-z0-9_-]{1,39}$/.test(alias) || result.has(alias)) {
        throw new Error(`Invalid or duplicate mod alias ${alias} in ${catalogJs}`);
      }
      result.add(alias);
    }
  }
  return result;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function positiveIntegers(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => typeof item === "number" && Number.isSafeInteger(item) && item >= 1);
}

function httpsLink(url: string): boolean {
  return /^https:\/\/[^/<>]+\/[^<>]+$/.test(url) && !/[\p{White_Space}\x1c-\x1f]/u.test(url);
}

function validateDate(day: string) {
  const date = basename(day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${day}: expected a YYYY-MM-DD directory`);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (date.startsWith("0000") || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${day}: invalid calendar date`);
  }
  return date;
}

export function parseFragment(path: string, text: string, {
  tagIds, hasDistribution,
}: { tagIds?: ReadonlySet<string>; hasDistribution?: (revision: number) => boolean } = {}): Fragment {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.toml$/.test(basename(path))) {
    throw new Error(`${path}: expected a lowercase descriptive-slug.toml file`);
  }
  const date = validateDate(dirname(path));
  try {
    const note = parseToml(text);
    validateNote(note, tagIds);
    if (note.distributionRevision !== undefined && !hasDistribution?.(note.distributionRevision)) {
      throw new Error(`unknown firmware distribution revision ${note.distributionRevision}`);
    }
    if (note.affectsDistributions !== undefined && hasDistribution) {
      for (const rev of note.affectsDistributions) {
        if (!hasDistribution(rev)) {
          throw new Error(`unknown affected firmware distribution revision ${rev}`);
        }
      }
    }
    // Preserve TOML field order in the Decoder's serialized index.
    return { date, ...note };
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }
}

function validateNote(
  note: Record<string, unknown>, tagIds?: ReadonlySet<string>,
): asserts note is Omit<Fragment, "date"> {
  const extra = Object.keys(note).filter(key =>
    !["section", "audience", "summary", "mods", "links", "distributionRevision", "severity", "affectsDistributions"].includes(key));
  if (extra.length) throw new Error(`unknown fields: ['${extra.sort().join("', '")}']`);
  const {
    audience, section, summary, mods = audience === "developer" ? [] : undefined, links = [],
    distributionRevision, severity, affectsDistributions,
  } = note;
  if (audience !== "operator" && audience !== "developer") {
    throw new Error('audience must be "operator" or "developer"');
  }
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
  const unknown = mods.filter(id => id !== "*" && !(tagIds ? tagIds.has(id) : /^[a-z0-9_-]+$/.test(id)));
  if (unknown.length) throw new Error(`unknown mod IDs: ['${unknown.sort().join("', '")}']`);
  if (distributionRevision !== undefined) {
    if (audience !== "operator" || mods.length === 0) {
      throw new Error("distributionRevision is only for operator notes with affected mods");
    }
    if (typeof distributionRevision !== "number" || !Number.isSafeInteger(distributionRevision) || distributionRevision < 1) {
      throw new Error("distributionRevision must be a positive integer");
    }
  }
  if (severity !== undefined) {
    if (typeof severity !== "string" || !(severities as readonly string[]).includes(severity)) {
      throw new Error(`severity must be one of ('${severities.join("', '")}')`);
    }
    if (audience !== "operator" || mods.length === 0) {
      throw new Error("severity is only for operator notes with affected mods");
    }
  }
  if (affectsDistributions !== undefined) {
    if (audience !== "operator" || mods.length === 0) {
      throw new Error("affectsDistributions is only for operator notes with affected mods");
    }
    if (severity !== "critical" && section !== "Fixed") {
      throw new Error('affectsDistributions is only allowed when severity = "critical" or section = "Fixed"');
    }
    if (!positiveIntegers(affectsDistributions) || new Set(affectsDistributions).size !== affectsDistributions.length) {
      throw new Error("affectsDistributions must be a non-empty array of distinct positive integers");
    }
    if (distributionRevision !== undefined && affectsDistributions.some(rev => rev >= distributionRevision)) {
      throw new Error(`affectsDistributions must only list revisions earlier than distributionRevision ${distributionRevision}`);
    }
  }
  if (!strings(links) || !links.every(httpsLink)) {
    throw new Error("links must be an array of HTTPS links");
  }
}

const relativeNotePath = /^(\d{4}-\d{2}-\d{2})\/([a-z0-9]+(?:-[a-z0-9]+)*\.toml)$/;

function validateRelativeNotePath(relPath: string, source: string) {
  const match = relativeNotePath.exec(relPath);
  if (!match) throw new Error(`${source}: invalid patch note path ${JSON.stringify(relPath)}`);
  validateDate(match[1]);
}

export function readDistributionNotes(
  root: string,
  hasDistribution?: (revision: number) => boolean,
): Record<string, number> | undefined {
  const fullPath = join(root, distributionNotesPath);
  if (!existsSync(fullPath)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readText(fullPath));
  } catch (error) {
    throw new Error(`${fullPath}: ${error instanceof Error ? error.message : error}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${fullPath}: expected a JSON object`);
  }
  const { schemaVersion, patchNotes, ...extra } = parsed as Record<string, unknown>;
  if (Object.keys(extra).length || schemaVersion !== 1 || !patchNotes || typeof patchNotes !== "object" || Array.isArray(patchNotes)) {
    throw new Error(`${fullPath}: expected schemaVersion 1 and patchNotes map`);
  }
  const result: Record<string, number> = {};
  for (const [relPath, revision] of Object.entries(patchNotes as Record<string, unknown>)) {
    validateRelativeNotePath(relPath, fullPath);
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
      throw new Error(`${fullPath}: ${relPath}: distributionRevision must be a positive integer`);
    }
    if (hasDistribution && !hasDistribution(revision)) {
      throw new Error(`${fullPath}: ${relPath}: unknown firmware distribution revision ${revision}`);
    }
    result[relPath] = revision;
  }
  return result;
}

export function serializeDistributionNotes(patchNotes: Readonly<Record<string, number>>): string {
  const sorted = Object.fromEntries(Object.entries(patchNotes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const manifest: DistributionNotesManifest = { schemaVersion: 1, patchNotes: sorted };
  return JSON.stringify(manifest, null, 2) + "\n";
}

export interface ReadFragmentsOptions {
  patchNoteRevisions?: Readonly<Record<string, number>>;
  requirePatchNoteRevision?: boolean;
  hasDistribution?: (revision: number) => boolean;
}

export function readFragments(root: string, tagIds: ReadonlySet<string>, options: ReadFragmentsOptions = {}): Fragment[] {
  const directory = join(root, "changelog");
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error(`${directory}: expected a real directory`);
  // Only revision-tagged notes require this repository's publication history.
  let revisions: Set<number> | undefined;
  const hasDistribution = options.hasDistribution ?? ((revision: number) => {
    revisions ??= new Set(readDistributionHistory(root).map(snapshot => snapshot.revision));
    return revisions.has(revision);
  });
  const notes: Fragment[] = [];
  for (const date of readdirSync(directory).sort().reverse()) {
    const day = join(directory, date);
    if (!lstatSync(day).isDirectory()) throw new Error(`${day}: expected a YYYY-MM-DD directory`);
    validateDate(day);
    for (const filename of readdirSync(day).sort()) {
      const path = join(day, filename);
      if (!lstatSync(path).isFile()) throw new Error(`${path}: expected a lowercase descriptive-slug.toml file`);
      const fragment = parseFragment(path, readText(path), { tagIds, hasDistribution });
      if (options.patchNoteRevisions && fragment.audience === "operator" && fragment.mods?.length &&
          fragment.distributionRevision === undefined) {
        const relPath = `${date}/${filename}`;
        const mapped = options.patchNoteRevisions[relPath];
        if (mapped !== undefined) {
          if (!hasDistribution(mapped)) {
            throw new Error(`${path}: unknown firmware distribution revision ${mapped}`);
          }
          if (fragment.affectsDistributions?.some(rev => rev >= mapped)) {
            throw new Error(`${path}: affectsDistributions must only list revisions earlier than distributionRevision ${mapped}`);
          }
          fragment.distributionRevision = mapped;
        } else if (options.requirePatchNoteRevision) {
          throw new Error(`${path}: missing distributionRevision mapping in ${distributionNotesPath}`);
        }
      }
      notes.push(fragment);
    }
  }
  return notes;
}

export type View = "operator" | "developer" | "all";

function reference(url: string): string {
  const match = url.match(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/(?:issues|pull)\/(\d+)$/);
  if (!match) return `<${url}>`;
  const repo = match[1] === "ft-891-firmware-study" ? "" : match[1];
  return `[${repo}#${match[2]}](${url})`;
}

export function render(notes: Fragment[], view: View = "operator"): string {
  const title = view === "developer" ? "Development changelog" : "Changelog";
  const blocks = [`# ${title}`, "Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog)."];
  const visible = notes.filter(note => view === "all" || note.audience === view);
  for (const date of new Set(visible.map(note => note.date))) {
    blocks.push(`## ${date}`);
    for (const section of sections) {
      const group = visible.filter(note => note.date === date && note.section === section);
      if (!group.length) continue;
      const bullets = group.map(({ audience, severity, summary, links = [] }) => {
        const label = view === "all" ? `**${audience}:** ` : "";
        const severityLabel = severity === "critical" ? "**Critical fix:** " : "";
        return [`- ${label}${severityLabel}${summary}`, ...links.map(reference)].join(" ");
      });
      blocks.push(`### ${section}`, bullets.join("\n"));
    }
  }
  return blocks.join("\n\n") + "\n";
}
