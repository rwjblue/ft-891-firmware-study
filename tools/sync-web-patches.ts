// Sync public (zero-expect) 891flash patch JSONs from ft-891-patches into site/web/patches/.
//
// Builds each bundled patch via ft-891-patches' `build-patch` (public mode, no stock
// firmware required), validates zero `expect` bytes and zero flash collisions across the
// entire bundle, and writes deterministic formatted JSON to `site/web/patches/`.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { parseToml } from "./toml.ts";

export const REPO_ROOT = resolve(import.meta.dirname, "..");
export const WEB_PATCHES_DIR = join(REPO_ROOT, "site", "web", "patches");
export const PATCH_EVIDENCE_PATH = join(REPO_ROOT, "site", "web", "patch_evidence.js");
export const CATALOG_PATH = join(REPO_ROOT, "site", "web", "catalog.js");
export const PATCHER_PATH = join(REPO_ROOT, "site", "web", "patcher.js");

const MAJOR_MINOR_RE = /^(\d+\.\d+)(?:\.\d+)?$/;
const FLASH_PIN_REPO = "rwjblue/891flash";
const FLASH_PIN_TOP_KEYS = new Set(["repo", "revision", "recommended", "patches"]);
const FLASH_PIN_PATCH_KEYS = new Set(["file", "version", "sha256"]);
const FLASH_PIN_REV_RE = /^[0-9a-f]{40}$/;
const FLASH_PIN_ID_RE = /^[a-z0-9_-]+$/;
const FLASH_PIN_FILE_RE = /^ft891_[a-z0-9_-]+\.patch\.json$/;
const FLASH_PIN_VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const FLASH_PIN_SHA256_RE = /^[0-9a-f]{64}$/;
const FLASH_PATCHES_REF_RE = /^(export const FLASH_891_PATCHES_REF = ")([0-9a-f]{40})(";)$/gm;
const REMOTE_CATALOG_ENTRY_RE = new RegExp(
  '(id:\\s*"([a-z0-9_-]+)",\\n' +
    '(?:(?!\\bid:\\s*")[\\s\\S])*?' +
    '\\bversion:\\s*")([^"]*)("' +
    '(?:(?!\\bid:\\s*")[\\s\\S])*?' +
    'source:\\s*\\{\\s*type:\\s*"remote",\\s*url:\\s*`\\$\\{FLASH_891_RAW_BASE\\}/([^`/\\s]+)`' +
    ',\\s*sha256:\\s*")([0-9a-f]{64})(")',
  "g",
);
const ALIAS_RE = /^[a-z][a-z0-9_-]{1,39}$/;

export const BUNDLED_PATCH_IDS: readonly string[] = [
  "atas-tune",
  "badge-bus",
  "band-badge",
  "band-filters",
  "band-key",
  "build-version",
  "cat-atas-tune",
  "cat-dvs-upload",
  "cat-queue-sync",
  "cessb",
  "clar-xit",
  "ctcss-lpf-sync",
  "cw-decode",
  "cw-wpm-badge",
  "data-wide-default",
  "display-bus",
  "dsp-idle",
  "dual-tx-meter",
  "dynamic-power",
  "eco-dim",
  "fm-smeter",
  "function-pages",
  "idle-sleep",
  "key-bus",
  "lifecycle-bus",
  "menu-bus",
  "menu-favorites",
  "meter-avg",
  "mode-select",
  "panel-relay",
  "profiles",
  "quick-tune",
  "rx-eq",
  "s-meter-hold",
  "scope-auto-level",
  "scope-band-switch",
  "scratch-bus",
  "shift-multi",
  "smart-cw-bkin",
  "smart-quick-dial",
  "softkey-pages",
  "sotamat",
  "spectral-dnr",
  "swr-hold",
  "swr-meter",
  "swr-replay",
  "swr-sweep",
  "swr-tone",
  "true-ipo",
  "tx-bus",
  "us-60m-vfo",
  "vfo-accel",
  "vfo-dial-steps",
  "voice-memory-repeat",
  "wspr-beacon",
];

export const DSP_L2_BASE = 0x11800000;
export const DSP_L2_WRITE_MIN = 0x11802000; // exclude l2_unloaded_low [0x11800000, 0x11802000)
export const DSP_L2_END = 0x11840000;

export type PatchDoc = Record<string, unknown>;

export interface UpstreamFlashPinPatch {
  file: string;
  version: string;
  sha256: string;
}

export interface UpstreamFlashPin {
  repo: string;
  revision: string;
  recommended: string[];
  patches: Record<string, UpstreamFlashPinPatch>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFile(filePath: string): boolean {
  return lstatSync(filePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isDirectory(dirPath: string): boolean {
  return lstatSync(dirPath, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function canonicalPath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return resolve(targetPath);
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeNonAscii(json: string): string {
  return json.replace(/[^\x00-\x7e]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function jsonStringAscii(value: string): string {
  return escapeNonAscii(JSON.stringify(value));
}

function isTruthyAllocation(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

function parseIntBase0(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) ? raw : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  let parsed: number;
  if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 16);
  } else if (/^[+-]?0[bB][01]+$/.test(trimmed)) {
    const sign = trimmed.startsWith("-") ? -1 : 1;
    const digits = trimmed.replace(/^[+-]?0[bB]/, "");
    parsed = sign * Number.parseInt(digits, 2);
  } else if (/^[+-]?0[oO][0-7]+$/.test(trimmed)) {
    const sign = trimmed.startsWith("-") ? -1 : 1;
    const digits = trimmed.replace(/^[+-]?0[oO]/, "");
    parsed = sign * Number.parseInt(digits, 8);
  } else if (/^[+-]?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    parsed = Number.parseInt(trimmed, 10);
  } else {
    return null;
  }
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function validateAliases(patchDocs: Record<string, PatchDoc>, catalog = ""): void {
  // The bundle includes providers, but not remote or retired v1 bits.
  const claimed = new Set<string>(Object.keys(patchDocs));
  for (const match of catalog.matchAll(/id: "([a-z0-9_-]+)",\s*bitIndex:/g)) {
    claimed.add(match[1]);
  }
  for (const [patchId, doc] of Object.entries(patchDocs)) {
    const aliases = Object.hasOwn(doc, "aliases") ? doc.aliases : [];
    if (!Array.isArray(aliases)) {
      throw new Error(`${patchId}: aliases must be an array`);
    }
    for (const alias of aliases) {
      if (typeof alias !== "string" || !ALIAS_RE.test(alias)) {
        throw new Error(`${patchId}: invalid patch alias ${JSON.stringify(alias)}`);
      }
      if (claimed.has(alias)) {
        throw new Error(`${patchId}: duplicate patch ID or alias ${JSON.stringify(alias)}`);
      }
      claimed.add(alias);
    }
  }
}

export function validateDspHardwareGuard(
  patchId: string,
  doc: PatchDoc,
  target: Record<string, unknown>,
): void {
  // Require CS4270 + 02-05 hardware_guard on bundled dat-l2 DSP patches.
  const hasTargetGuard = Object.hasOwn(target, "hardware_guard");
  const hasDocGuard = Object.hasOwn(doc, "hardware_guard");
  if (hasTargetGuard && hasDocGuard && !isDeepStrictEqual(target.hardware_guard, doc.hardware_guard)) {
    throw new Error(`${patchId} (dsp): conflicting hardware_guard on patch and dsp target`);
  }
  const guard = hasTargetGuard ? target.hardware_guard : doc.hardware_guard;
  if (!isPlainObject(guard)) {
    throw new Error(`${patchId} (dsp): dat-l2 patch requires a 'hardware_guard' object`);
  }
  const codec = guard.codec;
  if (codec !== "CS4270") {
    throw new Error(`${patchId} (dsp): hardware_guard.codec must be 'CS4270', got ${JSON.stringify(codec)}`);
  }
  const compat = guard.compatible_versions;
  if (!Array.isArray(compat) || compat.length !== 1 || compat[0] !== "02-05") {
    throw new Error(
      `${patchId} (dsp): hardware_guard.compatible_versions must be ['02-05'], got ${JSON.stringify(compat)}`,
    );
  }
}

export function validatePublicBundle(patchDocs: Record<string, PatchDoc>): void {
  // Reject missing dependencies, stock `expect` bytes, invalid DSP guards, and overlaps.
  validateAliases(patchDocs);
  const touched: Record<"main" | "panel" | "dsp", Map<number, string>> = {
    main: new Map(),
    panel: new Map(),
    dsp: new Map(),
  };

  for (const [patchId, doc] of Object.entries(patchDocs)) {
    const requires = Array.isArray(doc.requires) ? doc.requires : [];
    for (const dependency of requires) {
      const depId = String(dependency);
      if (!Object.hasOwn(patchDocs, depId)) {
        throw new Error(`${patchId}: missing bundled dependency ${depId}`);
      }
    }
    const targets = doc.targets;
    if (!isPlainObject(targets) || Object.keys(targets).length === 0) {
      throw new Error(`${patchId}: missing or empty 'targets' object`);
    }
    for (const [boardRaw, target] of Object.entries(targets)) {
      const board = boardRaw.toLowerCase();
      if (board !== "main" && board !== "panel" && board !== "dsp") {
        continue;
      }
      if (!isPlainObject(target)) {
        throw new Error(`${patchId} (${board}): target must be an object`);
      }
      if (board === "dsp") {
        const fmt = Object.hasOwn(target, "format") ? target.format : "dat";
        if (fmt === "dat-l2") {
          validateDspHardwareGuard(patchId, doc, target);
          const sections = Object.hasOwn(target, "sections") ? target.sections : [];
          const regions = Object.hasOwn(target, "regions") ? target.regions : [];
          if (!Array.isArray(sections) || !Array.isArray(regions)) {
            throw new Error(`${patchId} (dsp): dat-l2 'sections' and 'regions' must be lists`);
          }
          if (sections.length === 0 && regions.length === 0) {
            throw new Error(`${patchId} (dsp): dat-l2 target must declare sections or regions`);
          }
          for (let idx = 0; idx < sections.length; idx++) {
            const sec = sections[idx];
            if (!isPlainObject(sec)) {
              throw new Error(`${patchId} (dsp.sections[${idx}]): section must be an object`);
            }
            if (!Object.hasOwn(sec, "address")) {
              throw new Error(`${patchId} (dsp.sections[${idx}]): missing required 'address' field`);
            }
            const addr = parseIntBase0(sec.address);
            if (addr === null) {
              throw new Error(
                `${patchId} (dsp.sections[${idx}]): invalid 'address' ${JSON.stringify(sec.address)}`,
              );
            }
            const rawHex = sec.hex;
            if (typeof rawHex !== "string") {
              throw new Error(`${patchId} (dsp.sections[${idx}]): missing required string 'hex' field`);
            }
            const dataHex = rawHex.replace(/[\s_]+/g, "");
            if (dataHex.length % 2 !== 0 || dataHex.length === 0 || !/^[0-9a-fA-F]+$/.test(dataHex)) {
              throw new Error(`${patchId} (dsp.sections[${idx}]): invalid hex string`);
            }
            const length = dataHex.length / 2;
            if (
              addr % 4 !== 0 ||
              length % 4 !== 0 ||
              addr < DSP_L2_WRITE_MIN ||
              addr + length > DSP_L2_END
            ) {
              throw new Error(
                `${patchId} (dsp.sections[${idx}]): section out of aligned writable L2 bounds ` +
                  `(0x${DSP_L2_WRITE_MIN.toString(16)}..0x${DSP_L2_END.toString(16)})`,
              );
            }
            for (let va = addr; va < addr + length; va++) {
              const prev = touched.dsp.get(va);
              if (prev !== undefined) {
                throw new Error(`DSP L2 byte collision at 0x${va.toString(16)}: ${prev} vs ${patchId}`);
              }
              touched.dsp.set(va, patchId);
            }
          }
          for (let idx = 0; idx < regions.length; idx++) {
            const reg = regions[idx];
            if (!isPlainObject(reg)) {
              throw new Error(`${patchId} (dsp.regions[${idx}]): region must be an object`);
            }
            if (Object.hasOwn(reg, "expect")) {
              throw new Error(
                `${patchId} (dsp.regions[${idx}]): public bundle must not embed stock 'expect' bytes`,
              );
            }
            if (!Object.hasOwn(reg, "offset")) {
              throw new Error(`${patchId} (dsp.regions[${idx}]): missing required 'offset' field`);
            }
            const addr = parseIntBase0(reg.offset);
            if (addr === null) {
              throw new Error(
                `${patchId} (dsp.regions[${idx}]): invalid 'offset' ${JSON.stringify(reg.offset)}`,
              );
            }
            const rawHex = reg.hex;
            if (typeof rawHex !== "string") {
              throw new Error(`${patchId} (dsp.regions[${idx}]): missing required string 'hex' field`);
            }
            const dataHex = rawHex.replace(/[\s_]+/g, "");
            if (dataHex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(dataHex)) {
              throw new Error(`${patchId} (dsp.regions[${idx}]): invalid hex string`);
            }
            const length = dataHex.length / 2;
            if (addr < DSP_L2_WRITE_MIN || addr + length > DSP_L2_END) {
              throw new Error(
                `${patchId} (dsp.regions[${idx}]): region outside writable L2 RAM ` +
                  `(0x${DSP_L2_WRITE_MIN.toString(16)}..0x${DSP_L2_END.toString(16)})`,
              );
            }
            for (let va = addr; va < addr + length; va++) {
              const prev = touched.dsp.get(va);
              if (prev !== undefined) {
                throw new Error(`DSP L2 byte collision at 0x${va.toString(16)}: ${prev} vs ${patchId}`);
              }
              touched.dsp.set(va, patchId);
            }
          }
        }
        continue;
      }

      const regions = target.regions;
      if (!Array.isArray(regions)) {
        throw new Error(`${patchId} (${board}): missing 'regions' list`);
      }
      for (let idx = 0; idx < regions.length; idx++) {
        const reg = regions[idx];
        if (!isPlainObject(reg)) {
          throw new Error(`${patchId} (${board}.regions[${idx}]): region must be an object`);
        }
        if (Object.hasOwn(reg, "expect")) {
          throw new Error(
            `${patchId} (${board}.regions[${idx}]): public bundle must not embed stock 'expect' bytes`,
          );
        }
        const off = parseIntBase0(reg.offset);
        if (off === null) {
          throw new Error(
            `${patchId} (${board}.regions[${idx}]): invalid 'offset' ${JSON.stringify(reg.offset)}`,
          );
        }
        const dataHex = String(reg.hex ?? "").replaceAll(" ", "");
        if (dataHex.length % 2 !== 0) {
          throw new Error(`${patchId} (${board}.regions[${idx}]): odd hex length`);
        }
        const length = dataHex.length / 2;
        for (let addr = off; addr < off + length; addr++) {
          const prev = touched[board].get(addr);
          if (prev !== undefined) {
            throw new Error(
              `flash byte collision on ${board} at 0x${addr.toString(16)}: ${prev} vs ${patchId}`,
            );
          }
          touched[board].set(addr, patchId);
        }
      }
    }
  }
}

export function buildPublicPatchJson(patchesDir: string, patchId: string): PatchDoc {
  const specPath = join(patchesDir, "patches", patchId, "patch.toml");
  if (!isFile(specPath)) {
    const err = new Error(`missing patch spec: ${specPath}`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  const tmp = mkdtempSync(join(tmpdir(), "ft891-sync-web-"));
  try {
    const outPath = join(tmp, `${patchId}.patch.json`);
    const args = ["-E", "h8", "run", "build-patch", relative(patchesDir, specPath), "--out", outPath];
    const proc = spawnSync("mise", args, {
      cwd: patchesDir,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    if (proc.error) {
      throw new Error(`build-patch failed for ${patchId}: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      throw new Error(
        `build-patch failed for ${patchId} (rc=${proc.status ?? proc.signal}):\n` +
          `stdout:\n${proc.stdout ?? ""}\nstderr:\n${proc.stderr ?? ""}`,
      );
    }
    const parsed: unknown = JSON.parse(readFileSync(outPath, "utf8"));
    if (!isPlainObject(parsed)) {
      throw new Error(`build-patch produced non-object JSON for ${patchId}`);
    }
    // Older builders validate allocation claims but omit them from JSON.
    // Preserve the public ranges from the very spec used for this build.
    if (!Object.hasOwn(parsed, "allocations")) {
      const spec = parseToml(readFileSync(specPath, "utf8"));
      if (isPlainObject(spec.allocations)) {
        const claims: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(spec.allocations)) {
          if (isTruthyAllocation(v)) {
            claims[k] = v;
          }
        }
        if (Object.keys(claims).length > 0) {
          parsed.allocations = claims;
        }
      }
    }
    return parsed;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function formatPatchJson(doc: unknown): string {
  return `${escapeNonAscii(JSON.stringify(doc, null, 2))}\n`;
}

function majorMinor(version: unknown): string {
  const match = MAJOR_MINOR_RE.exec(String(version).trim());
  if (!match) {
    throw new Error(`invalid patch version ${JSON.stringify(version)}`);
  }
  return match[1];
}

export function renderLocalEvidenceBlock(patchDocs: Record<string, PatchDoc>): string {
  const lines = ["const LOCAL_TESTED = ["];
  const sortedIds = Object.keys(patchDocs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const patchId of sortedIds) {
    const doc = patchDocs[patchId];
    const mm = majorMinor(doc.version);
    const testing = isPlainObject(doc.testing) ? doc.testing : {};
    let status = typeof testing.status === "string" ? testing.status : "untested";
    let note: string | null = typeof testing.note === "string" && testing.note ? testing.note : null;
    // The 0.2.0 and 0.3.0 manifests carried forward the 0.1 bench note verbatim.
    // Keep #70 on 0.1 only, as documented in idle-multi/README.md and #532.
    if (
      patchId === "idle-multi" &&
      (doc.version === "0.2.0" || doc.version === "0.3.0") &&
      status === "issue" &&
      note === "F + turn beeped and dismissed preview; plain MULTI had no visible WDH response (#70)."
    ) {
      status = "cpu";
      note = null;
    }
    if (note) {
      lines.push("  {");
      lines.push(`    id: ${jsonStringAscii(patchId)},`);
      lines.push(`    version: ${jsonStringAscii(mm)},`);
      lines.push(`    status: ${jsonStringAscii(status)},`);
      lines.push(`    note: ${jsonStringAscii(note)},`);
      lines.push("  },");
    } else {
      lines.push(
        `  { id: ${jsonStringAscii(patchId)}, version: ${jsonStringAscii(mm)}, status: ${jsonStringAscii(status)} },`,
      );
    }
  }
  lines.push("];");
  return lines.join("\n");
}

export function syncPatchEvidence(
  patchDocs: Record<string, PatchDoc>,
  evidencePath: string = PATCH_EVIDENCE_PATH,
  { checkOnly = false }: { checkOnly?: boolean } = {},
): boolean {
  if (!isFile(evidencePath)) {
    return false;
  }
  const text = readFileSync(evidencePath, "utf8");
  const startMarker = "// local-evidence:start";
  const endMarker = "// local-evidence:end";
  const startIdx = text.indexOf(startMarker);
  const endIdx = startIdx >= 0 ? text.indexOf(endMarker, startIdx + startMarker.length) : -1;
  if (startIdx < 0 || endIdx < 0) {
    throw new Error(`${evidencePath}: missing local-evidence markers`);
  }
  const before = text.slice(0, startIdx);
  const after = text.slice(endIdx + endMarker.length);
  const rendered = `${before}${startMarker}\n${renderLocalEvidenceBlock(patchDocs)}\n${endMarker}${after}`;
  if (rendered === text) {
    return false;
  }
  if (!checkOnly) {
    writeFileSync(evidencePath, rendered, "utf8");
  }
  return true;
}

const STOCK_DSP_0205_SECTIONS: readonly (readonly [number, number])[] = [
  [0x11802000, 0x11802200],
  [0x11802200, 0x11817400],
  [0x1181d090, 0x1181eb58],
  [0x1181eb60, 0x1181ebe4],
  [0x1181ebe4, 0x1181ec44],
  [0x11817400, 0x1181aa0c],
  [0x1181aa10, 0x1181d090],
  [0x11833448, 0x11834d24],
];

function parseTrimAddr(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    const n = /^0x[0-9a-fA-F]+$/.test(t)
      ? Number.parseInt(t.slice(2), 16)
      : /^\d+$/.test(t)
        ? Number.parseInt(t, 10)
        : NaN;
    if (Number.isSafeInteger(n) && n >= 0) return n;
  }
  return null;
}

function estimateDspTrimSavings(trims: unknown): number {
  if (!Array.isArray(trims) || trims.length === 0) return 0;
  const parsed: Array<{ start: number; end: number; size: number }> = [];
  for (const row of trims) {
    if (!isPlainObject(row)) continue;
    const addr = parseTrimAddr(row.address);
    const size = row.size;
    if (
      addr === null ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      (addr & 3) !== 0 ||
      (size & 3) !== 0
    ) {
      continue;
    }
    parsed.push({ start: addr, end: addr + size, size });
  }
  if (parsed.length === 0) return 0;
  let saved = 0;
  const bySec = new Map<number, Array<{ start: number; end: number; size: number }>>();
  for (const t of parsed) {
    const secIdx = STOCK_DSP_0205_SECTIONS.findIndex(([lo, hi]) => lo <= t.start && t.end <= hi);
    if (secIdx < 0) {
      saved += Math.max(0, t.size - 8);
      continue;
    }
    const list = bySec.get(secIdx) ?? [];
    list.push(t);
    bySec.set(secIdx, list);
  }
  for (const [secIdx, spans] of bySec.entries()) {
    const [secLo, secHi] = STOCK_DSP_0205_SECTIONS[secIdx];
    spans.sort((a, b) => a.start - b.start);
    let remainingPieces = 0;
    let cursor = secLo;
    let trimmedBytes = 0;
    for (const s of spans) {
      if (s.start > cursor) remainingPieces += 1;
      trimmedBytes += s.size;
      cursor = s.end;
    }
    if (cursor < secHi) remainingPieces += 1;
    saved += trimmedBytes + (1 - remainingPieces) * 8;
  }
  return saved;
}

export function computeDspDatOverhead(doc: PatchDoc): number | null {
  // Compute exact `.dat` byte overhead (or net negative savings with trim_sections) for a patch targeting DSP, or null if not a DSP patch.
  const targets = doc.targets;
  if (!isPlainObject(targets)) {
    return null;
  }
  let dsp: unknown = null;
  for (const [boardRaw, target] of Object.entries(targets)) {
    if (boardRaw.toLowerCase() === "dsp") {
      dsp = target;
      break;
    }
  }
  if (!isPlainObject(dsp)) {
    return null;
  }
  const fmt = Object.hasOwn(dsp, "format") ? dsp.format : "dat";
  if (fmt === "dat-l2") {
    let overhead = 0;
    const sections = Array.isArray(dsp.sections) ? dsp.sections : [];
    for (const sec of sections) {
      if (!isPlainObject(sec) || typeof sec.hex !== "string") {
        continue;
      }
      const dataHex = sec.hex.replace(/[\s_]+/g, "");
      if (dataHex.length % 2 !== 0 || dataHex.length === 0) {
        continue;
      }
      overhead += 8 + dataHex.length / 2;
    }
    overhead -= estimateDspTrimSavings(dsp.trim_sections);
    return overhead;
  }
  if (fmt === "dat") {
    const baseSize = dsp.base_size;
    const resultSize = dsp.result_size;
    if (
      typeof baseSize === "number" &&
      Number.isSafeInteger(baseSize) &&
      typeof resultSize === "number" &&
      Number.isSafeInteger(resultSize) &&
      resultSize > baseSize
    ) {
      return resultSize - baseSize;
    }
    return 0;
  }
  return 0;
}

export function syncCatalogMetadata(
  patchDocs: Record<string, PatchDoc>,
  renderedJsons: Record<string, string>,
  catalogPath: string = CATALOG_PATH,
  { checkOnly = false }: { checkOnly?: boolean } = {},
): boolean {
  if (!isFile(catalogPath)) {
    return false;
  }
  const text = readFileSync(catalogPath, "utf8");
  validateAliases(patchDocs, text);
  let updated = text;
  for (const [patchId, doc] of Object.entries(patchDocs)) {
    const version = String(doc.version);
    const sha256 = createHash("sha256").update(renderedJsons[patchId], "utf8").digest("hex");
    // Keep the canonical ID and permanent bit explicit in the curated catalog.
    const rawAliases = Array.isArray(doc.aliases) && doc.aliases.length > 0 ? doc.aliases : null;
    const aliases = rawAliases
      ? `    aliases: [${rawAliases.map((alias) => jsonStringAscii(String(alias))).join(", ")}],\n`
      : "";
    const dspOverhead = computeDspDatOverhead(doc);
    const dspOverheadLine = dspOverhead !== null ? `    dspDatOverhead: ${dspOverhead},\n` : "";
    const escapedId = escapeRegExp(patchId);
    const pattern = new RegExp(
      `(id:\\s*"${escapedId}",\\n(?:\\s*bitIndex: \\d+,\\n)?)` +
        `(?:\\s*aliases: \\[[^\\n]*\\],\\n)?(\\s*version:\\s*")[^"]*(",\\n)` +
        `(?:\\s*dspDatOverhead:\\s*-?\\d+,\\n)?` +
        `(.*?url:\\s*"\\./patches/${escapedId}\\.patch\\.json",\\n\\s*sha256:\\s*")[0-9a-f]{64}`,
      "s",
    );
    let count = 0;
    updated = updated.replace(
      pattern,
      (_match, g1: string, g2: string, g3: string, g4: string) => {
        count += 1;
        return `${g1}${aliases}${g2}${version}${g3}${dspOverheadLine}${g4}${sha256}`;
      },
    );
    if (count === 0 && (aliases || updated.includes(`./patches/${patchId}.patch.json`))) {
      throw new Error(`${catalogPath}: could not update catalog metadata for ${patchId}`);
    }
  }
  if (updated === text) {
    return false;
  }
  if (!checkOnly) {
    writeFileSync(catalogPath, updated, "utf8");
  }
  return true;
}

export function loadUpstreamFlashPin(patchesDir: string): UpstreamFlashPin {
  // Load and strictly validate <patchesDir>/data/891flash.toml (new schema only).
  const pinPath = join(patchesDir, "data", "891flash.toml");
  if (!isFile(pinPath)) {
    const err = new Error(`missing upstream 891flash pin manifest: ${pinPath}`) as NodeJS.ErrnoException;
    err.code = "ENOENT";
    throw err;
  }
  const raw = parseToml(readFileSync(pinPath, "utf8"));
  if (!isPlainObject(raw)) {
    throw new Error(`${pinPath}: expected TOML table`);
  }
  const rawKeys = new Set(Object.keys(raw));
  const missingTop = [...FLASH_PIN_TOP_KEYS].filter((k) => !rawKeys.has(k)).sort();
  const extraTop = [...rawKeys].filter((k) => !FLASH_PIN_TOP_KEYS.has(k)).sort();
  if (missingTop.length > 0) {
    throw new Error(
      `${pinPath}: missing required keys (legacy schema is not supported): ${missingTop.join(", ")}`,
    );
  }
  if (extraTop.length > 0) {
    throw new Error(`${pinPath}: unexpected keys: ${extraTop.join(", ")}`);
  }
  const repo = raw.repo;
  if (repo !== FLASH_PIN_REPO) {
    throw new Error(`${pinPath}: repo must be ${JSON.stringify(FLASH_PIN_REPO)}, got ${JSON.stringify(repo)}`);
  }
  const revision = raw.revision;
  if (typeof revision !== "string" || !FLASH_PIN_REV_RE.test(revision)) {
    throw new Error(`${pinPath}: revision must be 40 lowercase hex chars, got ${JSON.stringify(revision)}`);
  }
  const patchesRaw = raw.patches;
  if (!isPlainObject(patchesRaw) || Object.keys(patchesRaw).length === 0) {
    throw new Error(`${pinPath}: [patches] must be a non-empty table`);
  }

  const patches: Record<string, UpstreamFlashPinPatch> = {};
  const seenFiles = new Set<string>();
  for (const [patchId, entry] of Object.entries(patchesRaw)) {
    if (!FLASH_PIN_ID_RE.test(patchId) || patchId.startsWith("ft891_")) {
      throw new Error(
        `${pinPath}: invalid patch ID ${JSON.stringify(patchId)} (expected catalog ID without 'ft891_' prefix)`,
      );
    }
    if (!isPlainObject(entry)) {
      throw new Error(`${pinPath}: [patches.${patchId}] must be a table`);
    }
    const entryKeys = new Set(Object.keys(entry));
    const missingKeys = [...FLASH_PIN_PATCH_KEYS].filter((k) => !entryKeys.has(k)).sort();
    const extraKeys = [...entryKeys].filter((k) => !FLASH_PIN_PATCH_KEYS.has(k)).sort();
    if (missingKeys.length > 0) {
      throw new Error(`${pinPath}: [patches.${patchId}] missing keys: ${missingKeys.join(", ")}`);
    }
    if (extraKeys.length > 0) {
      throw new Error(`${pinPath}: [patches.${patchId}] unexpected keys: ${extraKeys.join(", ")}`);
    }
    const filename = entry.file;
    if (typeof filename !== "string" || !FLASH_PIN_FILE_RE.test(filename)) {
      throw new Error(`${pinPath}: [patches.${patchId}].file invalid: ${JSON.stringify(filename)}`);
    }
    if (seenFiles.has(filename)) {
      throw new Error(`${pinPath}: duplicate patch file ${JSON.stringify(filename)} in [patches.${patchId}]`);
    }
    seenFiles.add(filename);
    const version = entry.version;
    if (typeof version !== "string" || !FLASH_PIN_VERSION_RE.test(version)) {
      throw new Error(`${pinPath}: [patches.${patchId}].version invalid: ${JSON.stringify(version)}`);
    }
    const sha256 = entry.sha256;
    if (typeof sha256 !== "string" || !FLASH_PIN_SHA256_RE.test(sha256)) {
      throw new Error(`${pinPath}: [patches.${patchId}].sha256 must be 64 lowercase hex chars`);
    }
    patches[patchId] = { file: filename, version, sha256 };
  }

  const recommendedRaw = raw.recommended;
  if (!Array.isArray(recommendedRaw) || recommendedRaw.length === 0) {
    throw new Error(`${pinPath}: recommended must be a non-empty array of patch IDs`);
  }
  const seenRecommended = new Set<string>();
  const recommended: string[] = [];
  for (const item of recommendedRaw) {
    if (typeof item !== "string" || !Object.hasOwn(patches, item)) {
      throw new Error(
        `${pinPath}: recommended entry ${JSON.stringify(item)} must reference a key in [patches]`,
      );
    }
    if (seenRecommended.has(item)) {
      throw new Error(`${pinPath}: duplicate recommended entry ${JSON.stringify(item)}`);
    }
    seenRecommended.add(item);
    recommended.push(item);
  }

  return { repo, revision, recommended, patches };
}

export function upstreamPatchesSha256(pin: UpstreamFlashPin, remoteIds: Iterable<string>): string {
  // Compute canonical SHA-256 of upstream 891flash patch pins for the given remote IDs.
  const ids = [...remoteIds];
  if (ids.length === 0) {
    throw new Error("remoteIds must be non-empty");
  }
  if (ids.length !== new Set(ids).size) {
    throw new Error("duplicate patch ID in remoteIds");
  }
  const lines = [`repo ${pin.repo}\n`, `revision ${pin.revision}\n`];
  for (const patchId of [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!Object.hasOwn(pin.patches, patchId)) {
      throw new Error(`remote patch ID ${JSON.stringify(patchId)} missing from upstream 891flash pin`);
    }
    const entry = pin.patches[patchId];
    lines.push(`${patchId} ${entry.file} ${entry.version} ${entry.sha256}\n`);
  }
  return createHash("sha256").update(lines.join(""), "utf8").digest("hex");
}

export function syncUpstreamCatalogMetadata(
  patchesDir: string,
  catalogPath: string = CATALOG_PATH,
  { checkOnly = false }: { checkOnly?: boolean } = {},
): boolean {
  // Sync FLASH_891_PATCHES_REF and remote patch version/sha256 one-way from data/891flash.toml.
  if (!isFile(catalogPath)) {
    return false;
  }
  const text = readFileSync(catalogPath, "utf8");
  const refMatches = [...text.matchAll(FLASH_PATCHES_REF_RE)];
  const remoteMarkers = [...text.matchAll(/type:\s*"remote"/g)];
  if (refMatches.length === 0 && remoteMarkers.length === 0) {
    return false;
  }
  if (refMatches.length !== 1 || remoteMarkers.length === 0) {
    throw new Error(`${catalogPath}: expected one FLASH_891_PATCHES_REF alongside remote catalog entries`);
  }

  const pin = loadUpstreamFlashPin(patchesDir);
  let refReplaced = false;
  let updated = text.replace(FLASH_PATCHES_REF_RE, (_m, g1: string, _g2: string, g3: string) => {
    if (refReplaced) return _m;
    refReplaced = true;
    return `${g1}${pin.revision}${g3}`;
  });

  const seenIds = new Set<string>();
  let matchedCount = 0;
  updated = updated.replace(
    REMOTE_CATALOG_ENTRY_RE,
    (
      _match,
      g1: string,
      patchId: string,
      _g3: string,
      g4: string,
      catalogFile: string,
      _g6: string,
      g7: string,
    ) => {
      matchedCount += 1;
      if (seenIds.has(patchId)) {
        throw new Error(`${catalogPath}: duplicate remote catalog entry ${JSON.stringify(patchId)}`);
      }
      seenIds.add(patchId);
      const entry = Object.hasOwn(pin.patches, patchId) ? pin.patches[patchId] : undefined;
      if (!entry) {
        throw new Error(
          `${catalogPath}: remote catalog entry ${JSON.stringify(patchId)} is missing from ` +
            `${join(patchesDir, "data", "891flash.toml")}`,
        );
      }
      if (catalogFile !== entry.file) {
        throw new Error(
          `${catalogPath}: remote catalog entry ${JSON.stringify(patchId)} filename mismatch ` +
            `(catalog has ${JSON.stringify(catalogFile)}, pin has ${JSON.stringify(entry.file)})`,
        );
      }
      return `${g1}${entry.version}${g4}${entry.sha256}${g7}`;
    },
  );

  if (matchedCount !== remoteMarkers.length) {
    throw new Error(
      `${catalogPath}: parsed ${matchedCount} of ${remoteMarkers.length} remote catalog entries`,
    );
  }
  if (updated === text) {
    return false;
  }
  if (!checkOnly) {
    writeFileSync(catalogPath, updated, "utf8");
  }
  return true;
}

export function syncPatcherPins(
  renderedJsons: Record<string, string>,
  patcherPath: string = PATCHER_PATH,
  { checkOnly = false }: { checkOnly?: boolean } = {},
): boolean {
  if (!isFile(patcherPath)) {
    return false;
  }
  const text = readFileSync(patcherPath, "utf8");
  let updated = text;
  const pinned: readonly [string, string][] = [
    ["build-version", "BUILD_VERSION_SHA256"],
    ["panel-relay", "PANEL_RELAY_SHA256"],
  ];
  for (const [patchId, constName] of pinned) {
    if (!Object.hasOwn(renderedJsons, patchId)) {
      continue;
    }
    const sha256 = createHash("sha256").update(renderedJsons[patchId], "utf8").digest("hex");
    const pattern = new RegExp(`(const ${constName} = ")[0-9a-f]{64}(";)`);
    let count = 0;
    updated = updated.replace(pattern, (_m, g1: string, g2: string) => {
      count += 1;
      return `${g1}${sha256}${g2}`;
    });
    if (count === 0) {
      throw new Error(`${patcherPath}: missing ${constName} pin`);
    }
  }
  if (updated === text) {
    return false;
  }
  if (!checkOnly) {
    writeFileSync(patcherPath, updated, "utf8");
  }
  return true;
}

export function syncWebPatches(
  patchesDir: string,
  destDir: string = WEB_PATCHES_DIR,
  patchIds: readonly string[] = BUNDLED_PATCH_IDS,
  { checkOnly = false }: { checkOnly?: boolean } = {},
): string[] {
  // Build and validate all bundled public patches; return list of changed/stale IDs.
  const built: Record<string, PatchDoc> = {};
  for (const patchId of patchIds) {
    built[patchId] = buildPublicPatchJson(patchesDir, patchId);
  }

  validatePublicBundle(built);

  const changed: string[] = [];
  const renderedJsons: Record<string, string> = {};
  mkdirSync(destDir, { recursive: true });
  for (const patchId of patchIds) {
    const rendered = formatPatchJson(built[patchId]);
    renderedJsons[patchId] = rendered;
    const target = join(destDir, `${patchId}.patch.json`);
    const current = isFile(target) ? readFileSync(target, "utf8") : null;
    if (current !== rendered) {
      changed.push(patchId);
      if (!checkOnly) {
        writeFileSync(target, rendered, "utf8");
      }
    }
  }

  if (canonicalPath(destDir) === canonicalPath(WEB_PATCHES_DIR)) {
    if (syncPatchEvidence(built, PATCH_EVIDENCE_PATH, { checkOnly })) {
      changed.push("patch_evidence.js");
    }
    const localCatalogChanged = syncCatalogMetadata(built, renderedJsons, CATALOG_PATH, { checkOnly });
    const upstreamCatalogChanged = syncUpstreamCatalogMetadata(patchesDir, CATALOG_PATH, { checkOnly });
    if (localCatalogChanged || upstreamCatalogChanged) {
      changed.push("catalog.js");
    }
    if (syncPatcherPins(renderedJsons, PATCHER_PATH, { checkOnly })) {
      changed.push("patcher.js");
    }
  }
  return changed;
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let values: {
    "patches-dir"?: string;
    "dest-dir"?: string;
    check?: boolean;
    list?: boolean;
    help?: boolean;
  };
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        "patches-dir": { type: "string" },
        "dest-dir": { type: "string" },
        check: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
    });
    values = parsed.values;
  } catch (error) {
    console.error(`sync-web-patches: ${error instanceof Error ? error.message : error}`);
    return 2;
  }

  if (values.help) {
    console.log(
      "Usage: node tools/sync-web-patches.ts [--patches-dir DIR] [--dest-dir DIR] [--check | --list]\n\n" +
        "Sync public (zero-expect) patch JSONs from ft-891-patches into site/web/patches/.\n" +
        "  --patches-dir DIR  Path to local rwjblue/ft-891-patches checkout (default: ../ft-891-patches)\n" +
        "  --dest-dir DIR     Destination directory for bundled public JSONs (default: site/web/patches)\n" +
        "  --check            Fail with nonzero exit code if any bundled patch JSON differs\n" +
        "  --list             Print the configured patch IDs",
    );
    return 0;
  }

  if (values.check && values.list) {
    console.error("sync-web-patches: --check and --list are mutually exclusive");
    return 2;
  }

  if (values.list) {
    console.log(BUNDLED_PATCH_IDS.join("\n"));
    return 0;
  }

  const patchesDir = canonicalPath(values["patches-dir"] ?? join(REPO_ROOT, "..", "ft-891-patches"));
  if (!isDirectory(patchesDir)) {
    console.error(`error: patches directory not found: ${patchesDir}`);
    return 2;
  }

  const destDir = values["dest-dir"] ? resolve(values["dest-dir"]) : WEB_PATCHES_DIR;
  const changed = syncWebPatches(patchesDir, destDir, BUNDLED_PATCH_IDS, { checkOnly: Boolean(values.check) });
  if (values.check) {
    if (changed.length > 0) {
      console.error(
        `STALE bundled web patches (run mise run sync-web-patches): ${changed.join(", ")}`,
      );
      return 1;
    }
    console.log(`All ${BUNDLED_PATCH_IDS.length} bundled web patches match ${basename(patchesDir)}.`);
    return 0;
  }

  if (changed.length > 0) {
    console.log(`Updated ${changed.length} bundled web patch(es): ${changed.join(", ")}`);
  } else {
    console.log(`All ${BUNDLED_PATCH_IDS.length} bundled web patches already up to date.`);
  }
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(`sync-web-patches: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
