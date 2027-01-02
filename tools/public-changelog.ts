import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  GRID_PROVIDERS,
  PATCH_BY_ID,
  PATCH_CATALOG,
  RETIRED_BUILD_MODS,
} from "../site/web/catalog.js";
import { EVIDENCE_DEFINITIONS, EVIDENCE_FAQ_HREF } from "../site/web/patch_evidence.js";
import { publishedNotes, publishedRevision } from "./build-changelog-index.ts";
import {
  distributionNotesPath,
  loadChangelogTagIds,
  parseFragment,
  readDistributionNotes,
  readText,
  sections,
  severities,
  type Fragment,
  type Severity,
} from "./changelog.ts";
import { readDistributionHistory } from "./firmware-distribution.ts";
import { parseToml } from "./toml.ts";

const repoRoot = resolve(import.meta.dirname, "..");
const defaultCatalog = join(repoRoot, "site/web/catalog.js");
export const publicChangelogDir = "data/public-changelog";
export const siteOrigin = "https://ft891.n1rwj.com";
export const publicSurfaces = ["firmware", "site", "manual", "presets", "simulator", "install"] as const;
export type PublicSurface = typeof publicSurfaces[number];

const validSourceNames = new Set(["ft-891-firmware-study", "ft-891-patches"]);
const entryFilenameRe = /^[a-z0-9]+(?:-[a-z0-9]+)*\.toml$/;
const coverKeyRe = /^(ft-891-firmware-study|ft-891-patches):(\d{4}-\d{2}-\d{2})\/([a-z0-9]+(?:-[a-z0-9]+)*\.toml)$/;
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

// Mods that initiate or control RF transmission (kept explicit so receive-only
// tx-bus observers such as swr-tone are not mislabeled as Transmits RF).
const TX_CAPABLE_MOD_IDS = new Set([
  "atas-tune",
  "cat-atas-tune",
  "quick-tune",
  "sotamat",
  "swr-sweep",
  "tx-bus",
  "us-60m-vfo",
  "voice-memory-repeat",
  "wspr-beacon",
]);

const PROVIDER_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  "function-pages": "MODS Pages",
};

export interface PublishedOperatorFragment extends Fragment {
  key: string;
  source: "ft-891-firmware-study" | "ft-891-patches";
  relPath: string;
  mods: string[];
  links: string[];
}

export interface CuratedChangelogItem {
  section: string;
  text: string;
  mods: string[];
  technical?: string;
  links: string[];
  severity?: Severity;
  affectsDistributions?: number[];
}

export interface CuratedChangelogEntry {
  id: string;
  date: string;
  title: string;
  surface: PublicSurface;
  summary: string;
  distributionRevision?: number;
  maintenance: boolean;
  historical: boolean;
  covers: string[];
  links: string[];
  items: CuratedChangelogItem[];
}

export interface EnrichedModRef {
  id: string;
  label: string;
  href?: string;
  status?: string;
  statusLabel?: string;
  inRecommended?: boolean;
  transmits?: boolean;
  optional?: boolean;
  hardwareWarning?: string;
}

export interface PublicChangelogBadge {
  kind: "critical" | "simulator" | "transmits" | "optional" | "issue";
  label: string;
  title?: string;
  href?: string;
}

export interface PublicChangelogItem {
  section: string;
  text: string;
  mods: EnrichedModRef[];
  modIds: string[];
  technical?: string;
  links: { label: string; href: string; external: boolean }[];
  badges: PublicChangelogBadge[];
  severity?: Severity;
  affectsDistributions?: number[];
}

export interface PublicChangelogEntry {
  id: string;
  date: string;
  title: string;
  surface: PublicSurface;
  summary: string;
  distributionRevision?: number;
  maintenance: boolean;
  historical: boolean;
  uncurated: boolean;
  hasCriticalFix: boolean;
  covers: string[];
  links: { label: string; href: string; external: boolean }[];
  items: PublicChangelogItem[];
}

export interface PublicChangelogDataset {
  schemaVersion: 1;
  generatedSources: string[];
  latestDate: string;
  latestDistribution: {
    revision: number;
    date: string;
    id: string;
    title: string;
    maintenance: boolean;
  } | null;
  curatedCount: number;
  uncoveredCount: number;
  uncoveredKeys: string[];
  entries: PublicChangelogEntry[];
}

export interface PublicChangelogAudit {
  sources: string[];
  curatedCount: number;
  coveredCount: number;
  uncoveredCount: number;
  latestDistributionRevision: number;
  uncovered: PublishedOperatorFragment[];
}

interface CatalogModInfo {
  id: string;
  name: string;
  shortName: string;
  inRecommended?: boolean;
  internal?: boolean;
  status?: string;
  statusLabel?: string;
  hardwareWarning?: string;
  requires?: string[];
  aliases?: string[];
}

export interface CatalogModule {
  PATCH_CATALOG: readonly CatalogModInfo[];
  PATCH_BY_ID: Readonly<Record<string, CatalogModInfo>>;
  GRID_PROVIDERS?: readonly { id: string; name?: string; shortName?: string }[];
  RETIRED_BUILD_MODS?: readonly { id: string; name?: string; shortName?: string }[];
}

const defaultCatalogModule: CatalogModule = {
  PATCH_CATALOG: PATCH_CATALOG as readonly CatalogModInfo[],
  PATCH_BY_ID: PATCH_BY_ID as Readonly<Record<string, CatalogModInfo>>,
  GRID_PROVIDERS: GRID_PROVIDERS as readonly { id: string; name?: string; shortName?: string }[],
  RETIRED_BUILD_MODS: RETIRED_BUILD_MODS as readonly { id: string; name?: string; shortName?: string }[],
};

function strip(text: string): string {
  return text.replace(/^[\p{White_Space}\x1c-\x1f]+|[\p{White_Space}\x1c-\x1f]+$/gu, "");
}

function lines(text: string): string[] {
  const result = text.split(/\r\n|[\n-\r\x1c-\x1e\x85\u2028\u2029]/);
  if (result.at(-1) === "") result.pop();
  return result;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function positiveIntegers(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => typeof item === "number" && Number.isSafeInteger(item) && item >= 1);
}

function formatAffectedDistributions(revisions: readonly number[]): string {
  const sorted = [...revisions].sort((a, b) => a - b);
  if (sorted.length === 1) return `Distribution ${sorted[0]}`;
  if (sorted.at(-1)! - sorted[0]! + 1 === sorted.length) {
    return `Distributions ${sorted[0]}–${sorted.at(-1)}`;
  }
  return `Distributions ${sorted.join(", ")}`;
}

function validateCalendarDate(date: string, context: string): string {
  if (!dateRe.test(date)) throw new Error(`${context}: expected a YYYY-MM-DD date`);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (date.startsWith("0000") || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error(`${context}: invalid calendar date ${JSON.stringify(date)}`);
  }
  return date;
}

function isSafeLink(url: string): boolean {
  if (/[\p{White_Space}\x1c-\x1f]/u.test(url)) return false;
  if (/^https:\/\/[^/<>]+\/[^<>]+$/.test(url)) return true;
  if (/^\.\/[a-z0-9._/-]+(?:\?[a-zA-Z0-9_=&.,%-]+)?(?:#[a-zA-Z0-9_.-]+)?$/.test(url)) {
    return !url.includes("..") && !url.includes("\\");
  }
  return false;
}

function formatLink(href: string): { label: string; href: string; external: boolean } {
  if (href.startsWith("./")) {
    const clean = href.slice(2).split(/[?#]/, 1)[0];
    const map: Record<string, string> = {
      "index.html": "Overview",
      "features.html": "Features",
      "mods.html": "Features",
      "manual.html": "Operating Manual",
      "flash.html": "Install",
      "decoder.html": "My Firmware",
      "presets.html": "Presets",
      "simulator.html": "Live Simulator",
      "faq.html": "FAQ",
      "recovery.html": "Recovery Guide",
      "how-the-radio-works.html": "How the radio works",
      "how-we-studied-it.html": "How we studied it",
      "changelog.html": "Changelog",
    };
    return { label: map[clean] ?? clean, href, external: false };
  }
  const ghIssue = href.match(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/(issues|pull)\/(\d+)$/);
  if (ghIssue) {
    const repo = ghIssue[1] === "ft-891-firmware-study" ? "" : ghIssue[1];
    return { label: `${repo}#${ghIssue[3]}`, href, external: true };
  }
  const ghCommit = href.match(/^https:\/\/github\.com\/[^/]+\/([^/]+)\/commit\/([0-9a-f]{7,40})$/);
  if (ghCommit) {
    return { label: `${ghCommit[1]}@${ghCommit[2].slice(0, 8)}`, href, external: true };
  }
  try {
    const u = new URL(href);
    if (u.hostname === "ft891.n1rwj.com") {
      const rel = u.pathname === "/" ? "./index.html" : `.${u.pathname}${u.search}${u.hash}`;
      return formatLink(rel);
    }
    return { label: u.hostname + (u.pathname !== "/" ? u.pathname : ""), href, external: true };
  } catch {
    return { label: href, href, external: true };
  }
}

export function readOperatorFragmentsWithPaths(
  sources: readonly (readonly [string, string])[],
  catalogJs = defaultCatalog,
  options: { requirePublishedPatchNotes?: boolean; distributionNotesRoot?: string } = {},
): PublishedOperatorFragment[] {
  const tagIds = loadChangelogTagIds(catalogJs);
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

  const result: PublishedOperatorFragment[] = [];
  for (const [source, root] of sources) {
    if (!validSourceNames.has(source)) {
      throw new Error(`Unsupported changelog source: ${source}`);
    }
    const directory = join(root, "changelog");
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`${directory}: expected a real directory`);
    }
    for (const date of readdirSync(directory).sort().reverse()) {
      const day = join(directory, date);
      if (!lstatSync(day).isDirectory()) throw new Error(`${day}: expected a YYYY-MM-DD directory`);
      validateCalendarDate(date, day);
      for (const filename of readdirSync(day).sort()) {
        const path = join(day, filename);
        if (!lstatSync(path).isFile()) throw new Error(`${path}: expected a lowercase descriptive-slug.toml file`);
        const fragment = parseFragment(path, readText(path), { tagIds, hasDistribution });
        const relPath = `${date}/${filename}`;
        if (source === "ft-891-patches" && patchNoteRevisions && fragment.audience === "operator" &&
            fragment.mods?.length && fragment.distributionRevision === undefined) {
          const mapped = patchNoteRevisions[relPath];
          if (mapped !== undefined) {
            if (hasDistribution && !hasDistribution(mapped)) {
              throw new Error(`${path}: unknown firmware distribution revision ${mapped}`);
            }
            if (fragment.affectsDistributions?.some(rev => rev >= mapped)) {
              throw new Error(`${path}: affectsDistributions must only list revisions earlier than distributionRevision ${mapped}`);
            }
            fragment.distributionRevision = mapped;
          } else if (options.requirePublishedPatchNotes) {
            throw new Error(`${path}: missing distributionRevision mapping in ${distributionNotesPath}`);
          }
        }
        if (fragment.audience !== "operator") continue;
        result.push({
          ...fragment,
          key: `${source}:${relPath}`,
          source: source as "ft-891-firmware-study" | "ft-891-patches",
          relPath,
          mods: fragment.mods ?? [],
          links: fragment.links ?? [],
        });
      }
    }
  }
  return result;
}

export function parseCuratedEntry(
  path: string,
  text: string,
  options: { tagIds?: ReadonlySet<string>; hasDistribution?: (revision: number) => boolean } = {},
): CuratedChangelogEntry {
  const filename = basename(path);
  if (!entryFilenameRe.test(filename)) {
    throw new Error(`${path}: expected a lowercase descriptive-slug.toml filename`);
  }
  const id = filename.slice(0, -5);
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(text);
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : error}`);
  }

  const allowedKeys = new Set([
    "date", "title", "surface", "summary", "distributionRevision",
    "maintenance", "historical", "covers", "links", "items",
  ]);
  const extra = Object.keys(doc).filter(key => !allowedKeys.has(key));
  if (extra.length) throw new Error(`${path}: unknown fields: ['${extra.sort().join("', '")}']`);

  if (typeof doc.date !== "string") throw new Error(`${path}: date must be a YYYY-MM-DD string`);
  const date = validateCalendarDate(doc.date, path);

  if (typeof doc.title !== "string" || !strip(doc.title) || lines(doc.title).length !== 1) {
    throw new Error(`${path}: title must be a nonempty single line`);
  }
  if (typeof doc.surface !== "string" || !(publicSurfaces as readonly string[]).includes(doc.surface)) {
    throw new Error(`${path}: surface must be one of ('${publicSurfaces.join("', '")}')`);
  }
  if (typeof doc.summary !== "string" || !strip(doc.summary) || lines(doc.summary).length !== 1) {
    throw new Error(`${path}: summary must be a nonempty single line`);
  }

  let distributionRevision: number | undefined;
  if (doc.distributionRevision !== undefined) {
    if (typeof doc.distributionRevision !== "number" || !Number.isSafeInteger(doc.distributionRevision) || doc.distributionRevision < 1) {
      throw new Error(`${path}: distributionRevision must be a positive integer`);
    }
    if (options.hasDistribution && !options.hasDistribution(doc.distributionRevision)) {
      throw new Error(`${path}: unknown firmware distribution revision ${doc.distributionRevision}`);
    }
    if (doc.surface !== "firmware") {
      throw new Error(`${path}: entries with distributionRevision must set surface = "firmware"`);
    }
    const expectedId = `dist-${doc.distributionRevision}`;
    if (id !== expectedId) {
      throw new Error(`${path}: distributionRevision ${doc.distributionRevision} must be named ${expectedId}.toml`);
    }
    distributionRevision = doc.distributionRevision;
  }

  const maintenance = doc.maintenance ?? false;
  if (typeof maintenance !== "boolean") throw new Error(`${path}: maintenance must be a boolean`);

  const historical = doc.historical ?? false;
  if (typeof historical !== "boolean") throw new Error(`${path}: historical must be a boolean`);

  const covers = doc.covers ?? [];
  if (!strings(covers)) throw new Error(`${path}: covers must be an array of fragment keys`);
  if (new Set(covers).size !== covers.length) throw new Error(`${path}: covers must not contain duplicates`);
  for (const key of covers) {
    const match = coverKeyRe.exec(key);
    if (!match) {
      throw new Error(`${path}: invalid covers key ${JSON.stringify(key)} (expected "<source>:YYYY-MM-DD/<slug>.toml")`);
    }
    validateCalendarDate(match[2], `${path}: covers[${key}]`);
  }

  const entryLinks = doc.links ?? [];
  if (!strings(entryLinks) || !entryLinks.every(isSafeLink)) {
    throw new Error(`${path}: links must be an array of HTTPS or relative site links`);
  }

  if (!Array.isArray(doc.items) || doc.items.length === 0) {
    throw new Error(`${path}: items must be a non-empty array of [[items]] tables`);
  }
  const items: CuratedChangelogItem[] = doc.items.map((raw, idx) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error(`${path}: items[${idx}] must be a table`);
    }
    const item = raw as Record<string, unknown>;
    const itemExtra = Object.keys(item).filter(k =>
      !["section", "text", "mods", "technical", "links", "severity", "affectsDistributions"].includes(k));
    if (itemExtra.length) {
      throw new Error(`${path}: items[${idx}] unknown fields: ['${itemExtra.sort().join("', '")}']`);
    }
    if (typeof item.section !== "string" || !sections.includes(item.section)) {
      throw new Error(`${path}: items[${idx}].section must be one of ('${sections.join("', '")}')`);
    }
    if (typeof item.text !== "string" || !strip(item.text) || lines(item.text).length !== 1) {
      throw new Error(`${path}: items[${idx}].text must be a nonempty single line`);
    }
    const mods = item.mods ?? [];
    if (!strings(mods)) throw new Error(`${path}: items[${idx}].mods must be an array of strings`);
    if (new Set(mods).size !== mods.length || (mods.includes("*") && mods.length !== 1)) {
      throw new Error(`${path}: items[${idx}].mods must be distinct and "*" must stand alone`);
    }
    const unknown = mods.filter(mid => mid !== "*" && !(options.tagIds ? options.tagIds.has(mid) : /^[a-z0-9_-]+$/.test(mid)));
    if (unknown.length) {
      throw new Error(`${path}: items[${idx}] unknown mod IDs: ['${unknown.sort().join("', '")}']`);
    }
    let technical: string | undefined;
    if (item.technical !== undefined) {
      if (typeof item.technical !== "string" || !strip(item.technical) || lines(item.technical).length !== 1) {
        throw new Error(`${path}: items[${idx}].technical must be a nonempty single line`);
      }
      technical = item.technical;
    }
    let severity: Severity | undefined;
    if (item.severity !== undefined) {
      if (typeof item.severity !== "string" || !(severities as readonly string[]).includes(item.severity)) {
        throw new Error(`${path}: items[${idx}].severity must be one of ('${severities.join("', '")}')`);
      }
      severity = item.severity as Severity;
    }
    let affectsDistributions: number[] | undefined;
    if (item.affectsDistributions !== undefined) {
      if (severity !== "critical" && item.section !== "Fixed") {
        throw new Error(`${path}: items[${idx}].affectsDistributions is only allowed when severity = "critical" or section = "Fixed"`);
      }
      if (!positiveIntegers(item.affectsDistributions) || new Set(item.affectsDistributions).size !== item.affectsDistributions.length) {
        throw new Error(`${path}: items[${idx}].affectsDistributions must be a non-empty array of distinct positive integers`);
      }
      for (const rev of item.affectsDistributions) {
        if (options.hasDistribution && !options.hasDistribution(rev)) {
          throw new Error(`${path}: items[${idx}].affectsDistributions references unknown firmware distribution revision ${rev}`);
        }
        if (distributionRevision !== undefined && rev >= distributionRevision) {
          throw new Error(`${path}: items[${idx}].affectsDistributions must only list revisions earlier than distributionRevision ${distributionRevision}`);
        }
      }
      affectsDistributions = [...item.affectsDistributions];
    }
    const itemLinks = item.links ?? [];
    if (!strings(itemLinks) || !itemLinks.every(isSafeLink)) {
      throw new Error(`${path}: items[${idx}].links must be an array of HTTPS or relative site links`);
    }
    return {
      section: item.section,
      text: item.text,
      mods,
      ...(technical !== undefined ? { technical } : {}),
      links: itemLinks,
      ...(severity !== undefined ? { severity } : {}),
      ...(affectsDistributions !== undefined ? { affectsDistributions } : {}),
    };
  });

  return {
    id,
    date,
    title: doc.title,
    surface: doc.surface as PublicSurface,
    summary: doc.summary,
    ...(distributionRevision !== undefined ? { distributionRevision } : {}),
    maintenance,
    historical,
    covers,
    links: entryLinks,
    items,
  };
}

export function readCuratedEntries(
  studyRoot = repoRoot,
  options: {
    tagIds?: ReadonlySet<string>;
    hasDistribution?: (revision: number) => boolean;
    availableFragments?: ReadonlyMap<string, PublishedOperatorFragment>;
    hasPatchesSource?: boolean;
  } = {},
): CuratedChangelogEntry[] {
  const dir = join(studyRoot, publicChangelogDir);
  if (!existsSync(dir)) return [];
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir}: expected a real directory`);
  const entries: CuratedChangelogEntry[] = [];
  const seenCovers = new Map<string, string>();
  const seenDistributions = new Map<number, string>();

  for (const filename of readdirSync(dir).sort()) {
    const fullPath = join(dir, filename);
    if (!lstatSync(fullPath).isFile()) throw new Error(`${fullPath}: expected a lowercase .toml file`);
    const entry = parseCuratedEntry(fullPath, readText(fullPath), options);
    if (entry.distributionRevision !== undefined) {
      const prev = seenDistributions.get(entry.distributionRevision);
      if (prev) {
        throw new Error(`${fullPath}: duplicate distributionRevision ${entry.distributionRevision} (already in ${prev})`);
      }
      seenDistributions.set(entry.distributionRevision, filename);
    }
    for (const key of entry.covers) {
      const prev = seenCovers.get(key);
      if (prev) {
        throw new Error(`${fullPath}: fragment ${key} is already covered by ${prev}`);
      }
      seenCovers.set(key, filename);
      if (options.availableFragments) {
        const isPatchKey = key.startsWith("ft-891-patches:");
        if ((!isPatchKey || options.hasPatchesSource) && !options.availableFragments.has(key)) {
          throw new Error(`${fullPath}: covers references missing or non-operator fragment ${key}`);
        }
      }
    }
    entries.push(entry);
  }
  return entries;
}

function isTxCapable(mod: CatalogModInfo): boolean {
  return TX_CAPABLE_MOD_IDS.has(mod.id);
}

const STATUS_SEVERITY: Readonly<Record<string, { rank: number; kind: "issue" | "simulator"; label: string; title: string; href: string }>> = {
  issue: {
    rank: 3,
    kind: "issue",
    label: EVIDENCE_DEFINITIONS.issue.label,
    title: EVIDENCE_DEFINITIONS.issue.summary,
    href: EVIDENCE_FAQ_HREF,
  },
  untested: {
    rank: 2,
    kind: "simulator",
    label: EVIDENCE_DEFINITIONS.untested.label,
    title: EVIDENCE_DEFINITIONS.untested.summary,
    href: EVIDENCE_FAQ_HREF,
  },
  cpu: {
    rank: 1,
    kind: "simulator",
    label: EVIDENCE_DEFINITIONS.cpu.label,
    title: EVIDENCE_DEFINITIONS.cpu.summary,
    href: EVIDENCE_FAQ_HREF,
  },
};

function enrichItem(
  item: CuratedChangelogItem,
  catalog: CatalogModule,
  options: { historical?: boolean } = {},
): PublicChangelogItem {
  const byId = catalog.PATCH_BY_ID;
  const aliasToCanonical = new Map<string, CatalogModInfo>();
  for (const mod of catalog.PATCH_CATALOG) {
    for (const alias of mod.aliases ?? []) aliasToCanonical.set(alias, mod);
  }
  const providersById = new Map((catalog.GRID_PROVIDERS ?? []).map(p => [p.id, p]));
  const retiredById = new Map((catalog.RETIRED_BUILD_MODS ?? []).map(r => [r.id, r]));

  const enrichedMods: EnrichedModRef[] = [];
  const badgeMap = new Map<"critical" | "simulator" | "transmits" | "optional" | "issue", PublicChangelogBadge>();
  let worstStatusRank = 0;

  if (item.severity === "critical") {
    badgeMap.set("critical", {
      kind: "critical",
      label: "Critical fix",
      title: item.affectsDistributions?.length
        ? `Critical fix for ${formatAffectedDistributions(item.affectsDistributions)} — upgrading is strongly recommended.`
        : "Critical fix — upgrading is strongly recommended if you use this mod.",
    });
  }

  for (const rawId of item.mods) {
    if (rawId === "*") continue;
    const mod = byId[rawId] ?? aliasToCanonical.get(rawId);
    if (mod) {
      const isSelectable = !mod.internal;
      const transmits = isTxCapable(mod);
      const optional = isSelectable && !mod.inRecommended;
      enrichedMods.push({
        id: mod.id,
        label: mod.shortName || mod.name || mod.id,
        ...(isSelectable ? { href: `./features/${encodeURIComponent(mod.id)}/` } : {}),
        ...(mod.status ? { status: mod.status } : {}),
        ...(mod.statusLabel ? { statusLabel: mod.statusLabel } : {}),
        inRecommended: Boolean(mod.inRecommended),
        transmits,
        optional,
        ...(mod.hardwareWarning ? { hardwareWarning: mod.hardwareWarning } : {}),
      });
      // Historical (pre-v2) records should not be stamped with current-version
      // verification or optionality badges that did not apply to those builds.
      if (!options.historical) {
        if (mod.status && mod.status !== "bench" && mod.status !== "reported") {
          const sev = STATUS_SEVERITY[mod.status] ?? STATUS_SEVERITY.cpu;
          if (sev.rank > worstStatusRank) {
            worstStatusRank = sev.rank;
            badgeMap.delete("simulator");
            badgeMap.delete("issue");
            badgeMap.set(sev.kind, {
              kind: sev.kind,
              label: sev.label,
              title: sev.title,
              href: sev.href,
            });
          }
        }
        if (transmits) {
          badgeMap.set("transmits", {
            kind: "transmits",
            label: "Transmits RF",
            title: "This feature can key the transmitter; follow its dummy-load and RF-isolation guidance before on-air use.",
            href: EVIDENCE_FAQ_HREF,
          });
        }
        if (optional) {
          badgeMap.set("optional", {
            kind: "optional",
            label: "Optional",
            title: "Not selected in the Recommended build by default, but selectable and flashable in Customize or Install.",
            href: EVIDENCE_FAQ_HREF,
          });
        }
      }
      continue;
    }
    const provider = providersById.get(rawId);
    if (provider) {
      const label = PROVIDER_DISPLAY_LABELS[provider.id] ?? (provider.shortName || provider.name || provider.id);
      enrichedMods.push({
        id: provider.id,
        label,
      });
      continue;
    }
    const retired = retiredById.get(rawId);
    if (retired) {
      const rawLabel = retired.shortName || retired.name || retired.id;
      const label = /\(retired\)\s*$/i.test(rawLabel) ? rawLabel : `${rawLabel} (retired)`;
      enrichedMods.push({
        id: retired.id,
        label,
      });
      continue;
    }
    enrichedMods.push({ id: rawId, label: PROVIDER_DISPLAY_LABELS[rawId] ?? rawId });
  }

  const badges: PublicChangelogBadge[] = [];
  for (const kind of ["critical", "transmits", "issue", "simulator", "optional"] as const) {
    const badge = badgeMap.get(kind);
    if (badge) badges.push(badge);
  }

  return {
    section: item.section,
    text: item.text,
    mods: enrichedMods,
    modIds: item.mods.filter(id => id !== "*"),
    ...(item.technical ? { technical: item.technical } : {}),
    links: item.links.map(formatLink),
    badges,
    ...(item.severity ? { severity: item.severity } : {}),
    ...(item.affectsDistributions ? { affectsDistributions: item.affectsDistributions } : {}),
  };
}

function inferFallbackSurface(fragment: PublishedOperatorFragment): PublicSurface {
  if (fragment.distributionRevision !== undefined || fragment.source === "ft-891-patches") return "firmware";
  const text = `${fragment.relPath} ${fragment.summary}`.toLowerCase();
  if (text.includes("manual")) return "manual";
  if (text.includes("preset")) return "presets";
  if (text.includes("simulator") || text.includes("wasm")) return "simulator";
  if (text.includes("flash") || text.includes("install") || text.includes("fram")) return "install";
  return "site";
}

function synthesizeFallbackEntries(
  uncovered: readonly PublishedOperatorFragment[],
  existingCurated: CuratedChangelogEntry[],
): { fallback: CuratedChangelogEntry[]; mutatedIds: Set<string> } {
  const byDist = new Map<number, PublishedOperatorFragment[]>();
  const byDate = new Map<string, PublishedOperatorFragment[]>();
  const curatedByDist = new Map<number, CuratedChangelogEntry>();
  const pendingCuratedMerges = new Map<number, PublishedOperatorFragment[]>();
  const mutatedIds = new Set<string>();
  const usedIds = new Set(existingCurated.map(e => e.id));
  for (const entry of existingCurated) {
    if (entry.distributionRevision !== undefined) {
      curatedByDist.set(entry.distributionRevision, entry);
    }
  }

  const uniqueId = (base: string): string => {
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let candidate = `${base}-latest`;
    let n = 2;
    while (usedIds.has(candidate)) {
      candidate = `${base}-latest-${n}`;
      n += 1;
    }
    usedIds.add(candidate);
    return candidate;
  };

  for (const fragment of uncovered) {
    if (fragment.distributionRevision !== undefined) {
      if (curatedByDist.has(fragment.distributionRevision)) {
        const list = pendingCuratedMerges.get(fragment.distributionRevision) ?? [];
        list.push(fragment);
        pendingCuratedMerges.set(fragment.distributionRevision, list);
        continue;
      }
      const list = byDist.get(fragment.distributionRevision) ?? [];
      list.push(fragment);
      byDist.set(fragment.distributionRevision, list);
    } else {
      const list = byDate.get(fragment.date) ?? [];
      list.push(fragment);
      byDate.set(fragment.date, list);
    }
  }

  for (const [revision, group] of pendingCuratedMerges.entries()) {
    const existing = curatedByDist.get(revision)!;
    existing.covers = [...existing.covers, ...group.map(f => f.key)];
    // Skip appending a study rollup note as a bullet when patch notes for the same
    // revision are present (or already covered on the curated card).
    const hasPatchNotes = group.some(f => f.source === "ft-891-patches") ||
      existing.covers.some(k => k.startsWith("ft-891-patches:"));
    const itemsToAppend = hasPatchNotes
      ? group.filter(f => f.source !== "ft-891-firmware-study")
      : group;
    if (itemsToAppend.length > 0) {
      mutatedIds.add(existing.id);
      existing.items = [
        ...existing.items,
        ...itemsToAppend.map(f => ({
          section: f.section,
          text: f.summary,
          mods: f.mods,
          links: f.links,
          ...(f.severity ? { severity: f.severity } : {}),
          ...(f.affectsDistributions ? { affectsDistributions: [...f.affectsDistributions] } : {}),
        })),
      ];
    }
  }

  const fallback: CuratedChangelogEntry[] = [];
  for (const [revision, group] of [...byDist.entries()].sort((a, b) => b[0] - a[0])) {
    // Prefer the study publication date over upstream patch merge dates.
    const studyDates = group.filter(f => f.source === "ft-891-firmware-study").map(f => f.date).sort();
    const allDates = group.map(f => f.date).sort();
    const date = studyDates.at(-1) ?? allDates.at(-1)!;
    const studyNotes = group.filter(f => f.source === "ft-891-firmware-study");
    const patchNotes = group.filter(f => f.source === "ft-891-patches");
    const summary = studyNotes[0]?.summary ?? `Published firmware updates in Distribution ${revision}.`;
    const itemsSource = patchNotes.length > 0 ? patchNotes : group;
    fallback.push({
      id: uniqueId(`dist-${revision}`),
      date,
      title: `Distribution ${revision}`,
      surface: "firmware",
      summary,
      distributionRevision: revision,
      maintenance: false,
      historical: false,
      covers: group.map(f => f.key),
      links: [],
      items: itemsSource.map(f => ({
        section: f.section,
        text: f.summary,
        mods: f.mods,
        links: f.links,
        ...(f.severity ? { severity: f.severity } : {}),
        ...(f.affectsDistributions ? { affectsDistributions: [...f.affectsDistributions] } : {}),
      })),
    });
  }

  for (const [date, group] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
    const surfaces = new Set(group.map(inferFallbackSurface));
    const surface: PublicSurface = surfaces.size === 1 ? [...surfaces][0]! : "site";
    fallback.push({
      id: uniqueId(`updates-${date}`),
      date,
      title: `Site & Tool Updates (${date})`,
      surface,
      summary: group.length === 1 ? group[0]!.summary : `${group.length} operator updates published on ${date}.`,
      maintenance: false,
      historical: false,
      covers: group.map(f => f.key),
      links: [],
      items: group.map(f => ({
        section: f.section,
        text: f.summary,
        mods: f.mods,
        links: f.links,
        ...(f.severity ? { severity: f.severity } : {}),
        ...(f.affectsDistributions ? { affectsDistributions: [...f.affectsDistributions] } : {}),
      })),
    });
  }

  return { fallback, mutatedIds };
}

function compareEntries(a: PublicChangelogEntry, b: PublicChangelogEntry): number {
  if (a.historical !== b.historical) return a.historical ? 1 : -1;
  if (a.date !== b.date) return a.date > b.date ? -1 : 1;
  const revA = a.distributionRevision ?? -1;
  const revB = b.distributionRevision ?? -1;
  if (revA !== revB) return revB - revA;
  if (a.id !== b.id) return a.id > b.id ? -1 : 1;
  return 0;
}

export function auditPublicChangelog(
  sources: readonly (readonly [string, string])[],
  options: {
    studyRoot?: string;
    catalogJs?: string;
    requirePublishedPatchNotes?: boolean;
  } = {},
): PublicChangelogAudit {
  const studyRoot = options.studyRoot ?? sources.find(([s]) => s === "ft-891-firmware-study")?.[1] ?? repoRoot;
  const catalogJs = options.catalogJs ?? join(studyRoot, "site/web/catalog.js");
  const tagIds = loadChangelogTagIds(catalogJs);
  const distributions = readDistributionHistory(studyRoot);
  const revSet = new Set(distributions.map(d => d.revision));
  const hasDistribution = (rev: number) => revSet.has(rev);
  const hasPatchesSource = sources.some(([s]) => s === "ft-891-patches");

  const fragments = readOperatorFragmentsWithPaths(sources, catalogJs, {
    distributionNotesRoot: studyRoot,
    requirePublishedPatchNotes: options.requirePublishedPatchNotes,
  });
  const byKey = new Map(fragments.map(f => [f.key, f]));
  const curated = readCuratedEntries(studyRoot, {
    tagIds,
    hasDistribution,
    availableFragments: byKey,
    hasPatchesSource,
  });

  const covered = new Set(curated.flatMap(entry => entry.covers));
  const uncovered = fragments.filter(f => !covered.has(f.key));

  return {
    sources: sources.map(([s]) => s),
    curatedCount: curated.length,
    coveredCount: covered.size,
    uncoveredCount: uncovered.length,
    latestDistributionRevision: distributions.at(-1)?.revision ?? 0,
    uncovered,
  };
}

export function buildPublicChangelogDataset(
  sources: readonly (readonly [string, string])[],
  options: {
    studyRoot?: string;
    catalogJs?: string;
    catalog?: CatalogModule;
    requirePublishedPatchNotes?: boolean;
  } = {},
): PublicChangelogDataset {
  const studyRoot = options.studyRoot ?? sources.find(([s]) => s === "ft-891-firmware-study")?.[1] ?? repoRoot;
  const catalogJs = options.catalogJs ?? join(studyRoot, "site/web/catalog.js");
  const tagIds = loadChangelogTagIds(catalogJs);
  const distributions = readDistributionHistory(studyRoot);
  const revSet = new Set(distributions.map(d => d.revision));
  const hasDistribution = (rev: number) => revSet.has(rev);
  const hasPatchesSource = sources.some(([s]) => s === "ft-891-patches");

  const fragments = readOperatorFragmentsWithPaths(sources, catalogJs, {
    distributionNotesRoot: studyRoot,
    requirePublishedPatchNotes: options.requirePublishedPatchNotes,
  });
  const byKey = new Map(fragments.map(f => [f.key, f]));
  const curated = readCuratedEntries(studyRoot, {
    tagIds,
    hasDistribution,
    availableFragments: byKey,
    hasPatchesSource,
  });

  const covered = new Set(curated.flatMap(entry => entry.covers));
  const uncovered = fragments.filter(f => !covered.has(f.key));
  const curatedCopy = curated.map(entry => ({
    ...entry,
    covers: [...entry.covers],
    items: [...entry.items],
  }));
  const { fallback: fallbackRaw, mutatedIds } = synthesizeFallbackEntries(uncovered, curatedCopy);

  const catalog = options.catalog ?? defaultCatalogModule;
  const aliasToCanonicalId = new Map<string, string>();
  for (const mod of catalog.PATCH_CATALOG) {
    for (const alias of mod.aliases ?? []) aliasToCanonicalId.set(alias, mod.id);
  }
  const canonicalId = (id: string) => aliasToCanonicalId.get(id) ?? id;
  const sectionOrder = new Map(sections.map((s, i) => [s, i]));

  const inheritCriticalSeverity = (entry: CuratedChangelogEntry): { items: CuratedChangelogItem[]; hasCoveredCritical: boolean } => {
    const criticalFragments = entry.covers
      .map(key => byKey.get(key))
      .filter((f): f is PublishedOperatorFragment => Boolean(f && f.severity === "critical"));
    if (!criticalFragments.length) return { items: entry.items, hasCoveredCritical: false };
    const items = entry.items.map(item => {
      if (item.section !== "Fixed" && item.severity !== "critical") return item;
      const itemMods = new Set(item.mods.map(canonicalId));
      const matched = criticalFragments.filter(f =>
        f.mods.includes("*") ||
        item.mods.includes("*") ||
        f.mods.some(m => itemMods.has(canonicalId(m))),
      );
      if (!matched.length) return item;
      const severity: Severity = item.severity ?? "critical";
      let affectsDistributions = item.affectsDistributions;
      if (affectsDistributions === undefined && matched.every(f => f.affectsDistributions?.length)) {
        affectsDistributions = [...new Set(matched.flatMap(f => f.affectsDistributions!))].sort((a, b) => a - b);
      }
      return {
        ...item,
        severity,
        ...(affectsDistributions ? { affectsDistributions } : {}),
      };
    });
    return { items, hasCoveredCritical: true };
  };

  const toPublic = (entry: CuratedChangelogEntry, uncurated: boolean): PublicChangelogEntry => {
    const { items: resolvedItems, hasCoveredCritical } = inheritCriticalSeverity(entry);
    const enrichedItems = [...resolvedItems]
      .sort((a, b) => (sectionOrder.get(a.section) ?? 99) - (sectionOrder.get(b.section) ?? 99))
      .map(item => enrichItem(item, catalog, { historical: entry.historical }));
    const hasCriticalFix = hasCoveredCritical || enrichedItems.some(i => i.severity === "critical");
    return {
      id: entry.id,
      date: entry.date,
      title: entry.title,
      surface: entry.surface,
      summary: entry.summary,
      ...(entry.distributionRevision !== undefined ? { distributionRevision: entry.distributionRevision } : {}),
      maintenance: entry.maintenance,
      historical: entry.historical,
      uncurated,
      hasCriticalFix,
      covers: entry.covers,
      links: entry.links.map(formatLink),
      items: enrichedItems,
    };
  };

  const entries = [
    ...curatedCopy.map(e => toPublic(e, mutatedIds.has(e.id))),
    ...fallbackRaw.map(e => toPublic(e, true)),
  ].sort(compareEntries);

  const firmwareEntries = entries
    .filter(e => e.distributionRevision !== undefined)
    .sort((a, b) => (b.distributionRevision ?? 0) - (a.distributionRevision ?? 0));
  const latestDistEntry = firmwareEntries[0];

  const latestDate = entries.reduce((max, e) => (e.date > max ? e.date : max), "");

  return {
    schemaVersion: 1,
    generatedSources: sources.map(([s]) => s),
    latestDate,
    latestDistribution: latestDistEntry
      ? {
          revision: latestDistEntry.distributionRevision!,
          date: latestDistEntry.date,
          id: latestDistEntry.id,
          title: latestDistEntry.title,
          maintenance: latestDistEntry.maintenance,
        }
      : distributions.length
        ? {
            revision: distributions.at(-1)!.revision,
            date: latestDate,
            id: `dist-${distributions.at(-1)!.revision}`,
            title: `Distribution ${distributions.at(-1)!.revision}`,
            maintenance: false,
          }
        : null,
    curatedCount: curated.length,
    uncoveredCount: uncovered.length,
    uncoveredKeys: uncovered.map(f => f.key),
    entries,
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function toAbsoluteUrl(href: string): string {
  if (href.startsWith("https://") || href.startsWith("http://")) return href;
  return new URL(href, `${siteOrigin}/`).href;
}

function buildEntryTimestamps(entries: readonly PublicChangelogEntry[]): Map<string, string> {
  // Assign deterministic strictly descending sub-day timestamps for entries
  // sharing a date so feed readers preserve timeline order and <feed><updated>
  // advances whenever another release ships on the same day.
  const byDate = new Map<string, PublicChangelogEntry[]>();
  for (const entry of entries) {
    const list = byDate.get(entry.date) ?? [];
    list.push(entry);
    byDate.set(entry.date, list);
  }
  const result = new Map<string, string>();
  for (const [date, group] of byDate.entries()) {
    const count = group.length;
    for (let i = 0; i < count; i += 1) {
      const offsetMinutes = count - 1 - i;
      const hours = 12 + Math.floor(offsetMinutes / 60);
      const minutes = offsetMinutes % 60;
      const hh = String(hours).padStart(2, "0");
      const mm = String(minutes).padStart(2, "0");
      result.set(group[i]!.id, `${date}T${hh}:${mm}:00Z`);
    }
  }
  return result;
}

function renderEntryContentHtml(entry: PublicChangelogEntry, latestRevision?: number): string {
  const parts: string[] = [`<p>${escapeXml(entry.summary)}</p>`];
  if (entry.items.length) {
    parts.push("<ul>");
    for (const item of entry.items) {
      const badgeSuffix = item.badges.length
        ? ` [${item.badges.map(b => escapeXml(b.label)).join(", ")}]`
        : "";
      const refParts: string[] = [];
      for (const mod of item.mods) {
        if (mod.href) {
          refParts.push(`<a href="${escapeXml(toAbsoluteUrl(mod.href))}">${escapeXml(mod.label)}</a>`);
        }
      }
      for (const link of item.links) {
        refParts.push(`<a href="${escapeXml(toAbsoluteUrl(link.href))}">${escapeXml(link.label)}</a>`);
      }
      const refSuffix = refParts.length ? ` — ${refParts.join(" · ")}` : "";
      const tech = item.technical ? ` <small>(${escapeXml(item.technical)})</small>` : "";
      parts.push(`<li><strong>${escapeXml(item.section)}:</strong> ${escapeXml(item.text)}${badgeSuffix}${refSuffix}${tech}</li>`);
    }
    parts.push("</ul>");
  }
  const footerLinks: { label: string; href: string }[] = [];
  const seenHrefs = new Set<string>();
  const addFooterLink = (label: string, href: string) => {
    const abs = toAbsoluteUrl(href);
    if (seenHrefs.has(abs)) return;
    seenHrefs.add(abs);
    footerLinks.push({ label, href: abs });
  };
  if (entry.distributionRevision !== undefined && !entry.maintenance) {
    addFooterLink(
      entry.distributionRevision === latestRevision ? "Install this release" : "Install latest release",
      "./flash.html",
    );
    addFooterLink("Compare with my firmware", "./decoder.html");
  }
  for (const link of entry.links) {
    addFooterLink(link.label, link.href);
  }
  addFooterLink("View on changelog", `./changelog/${entry.id}/`);
  parts.push(`<p>${footerLinks.map(l => `<a href="${escapeXml(l.href)}">${escapeXml(l.label)}</a>`).join(" · ")}</p>`);
  return parts.join("\n");
}

export function renderAtomFeed(dataset: PublicChangelogDataset, kind: "all" | "firmware"): string {
  const isFirmware = kind === "firmware";
  const feedPath = isFirmware ? "/firmware.xml" : "/changelog.xml";
  const feedTitle = isFirmware
    ? "FT-891 Open Firmware — Firmware Distributions"
    : "FT-891 Open Firmware — Changelog";
  const feedSubtitle = isFirmware
    ? "Published FT-891 Open Firmware distributions and radio mod updates."
    : "Published FT-891 Open Firmware distributions, web flasher, manual, presets, and simulator updates.";
  const timestamps = buildEntryTimestamps(dataset.entries);
  const items = (isFirmware
    ? dataset.entries.filter(e => e.surface === "firmware")
    : dataset.entries).slice(0, 50);
  const updated = (items[0] ? timestamps.get(items[0].id) : undefined) ?? "2026-12-10T12:00:00Z";

  const linesOut = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${siteOrigin}${feedPath}</id>`,
    `  <title>${escapeXml(feedTitle)}</title>`,
    `  <subtitle>${escapeXml(feedSubtitle)}</subtitle>`,
    `  <link href="${siteOrigin}${feedPath}" rel="self" type="application/atom+xml"/>`,
    `  <link href="${siteOrigin}/changelog.html" rel="alternate" type="text/html"/>`,
    `  <updated>${updated}</updated>`,
    "  <author>",
    "    <name>Robert Jackson (N1RWJ)</name>",
    "    <uri>https://n1rwj.com</uri>",
    "  </author>",
  ];

  for (const entry of items) {
    const entryId = `${siteOrigin}/changelog.html#${entry.id}`;
    const entryUrl = `${siteOrigin}/changelog/${entry.id}/`;
    const entryUpdated = timestamps.get(entry.id) ?? `${entry.date}T12:00:00Z`;
    const html = renderEntryContentHtml(entry, dataset.latestDistribution?.revision);
    const entryTitle = entry.hasCriticalFix && !entry.title.startsWith("[Critical fix]")
      ? `[Critical fix] ${entry.title}`
      : entry.title;
    linesOut.push(
      "  <entry>",
      `    <id>${escapeXml(entryId)}</id>`,
      `    <title>${escapeXml(entryTitle)}</title>`,
      `    <link href="${escapeXml(entryUrl)}" rel="alternate" type="text/html"/>`,
      `    <updated>${entryUpdated}</updated>`,
      `    <published>${entryUpdated}</published>`,
      `    <category term="${escapeXml(entry.surface)}"/>`,
      ...(entry.hasCriticalFix ? ['    <category term="critical"/>'] : []),
      `    <summary>${escapeXml(entry.summary)}</summary>`,
      `    <content type="html">${escapeXml(html)}</content>`,
      "  </entry>",
    );
  }
  linesOut.push("</feed>");
  return linesOut.join("\n") + "\n";
}

function resolvePublishedPatchesDir(explicit?: string, studyOnly?: boolean): string | undefined {
  if (studyOnly) return undefined;
  if (explicit) return publishedNotes(resolve(explicit), publishedRevision());
  const rev = publishedRevision();
  const cached = join(repoRoot, "site/.patch-notes", rev);
  if (existsSync(cached)) return publishedNotes(cached, rev);
  return undefined;
}

const usage = `usage: public-changelog.ts [audit] [--study-only | --published-patches DIR] [--check] [--json]`;

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        "study-only": { type: "boolean" },
        "published-patches": { type: "string" },
        check: { type: "boolean" },
        json: { type: "boolean" },
      },
    });
    const command = positionals[0] ?? "audit";
    if (values.help) {
      console.log(`${usage}

Audit curated public changelog entries in ${publicChangelogDir}/ against published operator notes.
  --study-only             Audit only ft-891-firmware-study operator notes (offline)
  --published-patches DIR  Include pinned ft-891-patches checkout at data/patches-web.toml revision
  --check                  Exit nonzero if any published operator note is uncovered
  --json                   Print machine-readable JSON audit output`);
    } else if (command !== "audit" || positionals.length > 1) {
      throw new Error(`unexpected command: ${positionals.join(" ")}`);
    } else if (values["study-only"] && values["published-patches"]) {
      throw new Error("--study-only cannot be combined with --published-patches");
    } else {
      const patchesDir = resolvePublishedPatchesDir(values["published-patches"], values["study-only"]);
      const sources: [string, string][] = [["ft-891-firmware-study", repoRoot]];
      if (patchesDir) sources.push(["ft-891-patches", patchesDir]);
      const report = auditPublicChangelog(sources, {
        requirePublishedPatchNotes: Boolean(patchesDir),
      });
      if (values.json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(
          `Public changelog audit (${report.sources.join(" + ")}): ` +
          `${report.curatedCount} curated entries, ${report.coveredCount} covered notes, ` +
          `${report.uncoveredCount} uncovered notes (latest distribution: ${report.latestDistributionRevision})`,
        );
        for (const note of report.uncovered) {
          const dist = note.distributionRevision !== undefined ? ` [Dist ${note.distributionRevision}]` : "";
          console.log(`  - ${note.key}${dist} (${note.section}): ${note.summary}`);
        }
      }
      if (values.check && report.uncoveredCount > 0) {
        process.exitCode = 1;
      }
    }
  } catch (error) {
    console.error(`public-changelog.ts: error: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
