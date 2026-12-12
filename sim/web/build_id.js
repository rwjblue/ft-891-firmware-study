/**
 * Operator-visible FT-891 firmware build version encoder, lossless decoder,
 * CAT VS; reply parser, and CHANGELOG-driven "What's new for me?" helper.
 *
 * Specification: docs/build-version-spec.md
 * Runs 100% locally in browser or Node.js — zero network or backend required.
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID, PATCH_CATALOG } from "./catalog.js";

/**
 * Immutable append-only registry of historical v2 preset snapshots (codes 1..15).
 * NEVER mutate an assigned presetCode's patchIds — previously flashed v2 build
 * codes decode against these exact historical snapshots. When a UI preset
 * changes in catalog.js, append a new presetCode (5..15) here instead.
 */
export const FROZEN_V2_PRESETS = Object.freeze([
  Object.freeze({
    id: "recommended",
    presetCode: 1,
    patchIds: Object.freeze([
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ]),
  }),
  Object.freeze({
    id: "recommended-modekeys",
    presetCode: 2,
    patchIds: Object.freeze([
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "modekeys",
      "key-bus",
      "menu-favorites",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ]),
  }),
  Object.freeze({
    id: "franco-proven",
    presetCode: 3,
    patchIds: Object.freeze([
      "voltmeter",
      "bandupdown",
      "modekeys",
      "ifshift_preserve",
    ]),
  }),
  Object.freeze({
    id: "rwjblue-suite",
    presetCode: 4,
    patchIds: Object.freeze([
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ]),
  }),
]);

export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const BUILD_DATE_EPOCH_YEAR = 2026;
export const BUILD_DATE_MAX_YEAR = 2089;
export const V1_MAX_BIT_INDEX = 27; // 28 flat catalog mod slots (0..27)
export const V2_MAX_BIT_INDEX = 62; // 63 catalog mod slots (0..62; encoded 1..63)
export const V2_MAX_DELTAS = 4;

const CROCKFORD_DECODE = (() => {
  const map = new Map();
  for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
    map.set(CROCKFORD_ALPHABET[i], i);
  }
  map.set("I", 1);
  map.set("L", 1);
  map.set("O", 0);
  return map;
})();

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMMIT_SUFFIX_RE = /^[0-9a-fA-F]{4,40}$/;

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Encode a non-negative integer into fixed-width Crockford Base32 (up to 30 bits).
 */
export function encodeCrockford(value, width) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`encodeCrockford: expected non-negative integer, got ${value}`);
  }
  if (!Number.isInteger(width) || width < 1 || width > 6) {
    throw new Error(`encodeCrockford: width must be 1..6, got ${width}`);
  }
  const maxVal = 2 ** (width * 5) - 1;
  if (value > maxVal) {
    throw new Error(`encodeCrockford: value ${value} overflows width ${width}`);
  }
  let v = value;
  const chars = new Array(width);
  for (let i = width - 1; i >= 0; i--) {
    chars[i] = CROCKFORD_ALPHABET[v & 0x1f];
    v = Math.floor(v / 32);
  }
  return chars.join("");
}

/**
 * Decode a Crockford Base32 string (normalizing case and i/l->1, o->0).
 */
export function decodeCrockford(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 6) {
    throw new Error(`decodeCrockford: invalid input ${JSON.stringify(raw)}`);
  }
  const upper = raw.trim().toUpperCase();
  let value = 0;
  for (let i = 0; i < upper.length; i++) {
    const digit = CROCKFORD_DECODE.get(upper[i]);
    if (digit === undefined) {
      throw new Error(`decodeCrockford: invalid character "${upper[i]}" in "${raw}"`);
    }
    value = value * 32 + digit;
  }
  return value;
}

/**
 * Pack a YYYY-MM-DD build date into 15 bits (3 Crockford Base32 chars):
 *   bits 14..9: year - 2026 (0..63 => 2026..2089)
 *   bits  8..5: month       (1..12)
 *   bits  4..0: day         (1..31)
 */
export function encodeBuildDate(isoDate) {
  const m = ISO_DATE_RE.exec(String(isoDate || "").trim());
  if (!m) {
    throw new Error(`Invalid build date "${isoDate}" (expected YYYY-MM-DD)`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < BUILD_DATE_EPOCH_YEAR || year > BUILD_DATE_MAX_YEAR) {
    throw new Error(
      `Build year ${year} out of range (${BUILD_DATE_EPOCH_YEAR}..${BUILD_DATE_MAX_YEAR})`
    );
  }
  if (month < 1 || month > 12) {
    throw new Error(`Invalid build month ${month} in "${isoDate}"`);
  }
  const maxDay = daysInMonth(year, month);
  if (day < 1 || day > maxDay) {
    throw new Error(`Invalid build day ${day} for ${year}-${String(month).padStart(2, "0")}`);
  }
  const packed = ((year - BUILD_DATE_EPOCH_YEAR) << 9) | (month << 5) | day;
  return encodeCrockford(packed, 3);
}

/**
 * Decode a 3-char Crockford Base32 date code back into YYYY-MM-DD.
 */
export function decodeBuildDate(code3) {
  const clean = String(code3 || "").trim();
  if (clean.length !== 3) {
    throw new Error(`Date code must be 3 characters, got "${code3}"`);
  }
  const packed = decodeCrockford(clean);
  const year = BUILD_DATE_EPOCH_YEAR + ((packed >>> 9) & 0x3f);
  const month = (packed >>> 5) & 0x0f;
  const day = packed & 0x1f;
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    throw new Error(`Invalid calendar date encoded in "${code3}" (${year}-${month}-${day})`);
  }
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function catalogIndexMaps(catalog = PATCH_CATALOG) {
  const byId = new Map();
  const byBit = new Map();
  for (const item of catalog) {
    if (!Number.isInteger(item.bitIndex) || item.bitIndex < 0 || item.bitIndex > V2_MAX_BIT_INDEX) {
      throw new Error(`Catalog entry "${item.id}" has invalid bitIndex ${item.bitIndex}`);
    }
    if (byBit.has(item.bitIndex)) {
      throw new Error(
        `Duplicate catalog bitIndex ${item.bitIndex}: "${byBit.get(item.bitIndex).id}" vs "${item.id}"`
      );
    }
    byId.set(item.id, item);
    byBit.set(item.bitIndex, item);
  }
  return { byId, byBit };
}

function presetCodeMaps(presets = FROZEN_V2_PRESETS) {
  const byCode = new Map([[0, { id: "stock", presetCode: 0, patchIds: [] }]]);
  for (const preset of presets) {
    if (Number.isInteger(preset.presetCode) && preset.presetCode >= 1 && preset.presetCode <= 15) {
      byCode.set(preset.presetCode, preset);
    }
  }
  return byCode;
}

/**
 * Encode a build into the 10-character Menu 18-01 MAIN code (DDD-MMMMMM)
 * and optional 15-character 0x71 Version Info code (DDD-MMMMMM+SSSS).
 *
 * Automatically selects v1 (flat 28-mod bitmask) when all selected catalog
 * mods fit bitIndex 0..27, or v2 (Preset + up to 4 XOR deltas across 63 mods)
 * when any mod uses bitIndex 28..62 (or when forceVersion === 2).
 */
export function encodeBuildCode({
  date,
  modIds = [],
  custom = false,
  commit = "",
  forceVersion = null,
  catalog = PATCH_CATALOG,
  presets = FROZEN_V2_PRESETS,
}) {
  const dateCode = encodeBuildDate(date);
  const { byId } = catalogIndexMaps(catalog);

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of modIds) {
    const id = String(rawId || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!byId.has(id)) {
      throw new Error(`Unknown catalog mod ID "${id}"`);
    }
    uniqueIds.push(id);
  }
  uniqueIds.sort((a, b) => byId.get(a).bitIndex - byId.get(b).bitIndex);

  const maxBit = uniqueIds.reduce((mx, id) => Math.max(mx, byId.get(id).bitIndex), -1);
  const useV2 =
    forceVersion === 2 || (forceVersion === null && maxBit > V1_MAX_BIT_INDEX);

  let payload = 0;
  let version = 1;
  let presetId = null;

  if (!useV2) {
    if (maxBit > V1_MAX_BIT_INDEX) {
      throw new Error(
        `Mod bitIndex ${maxBit} exceeds v1 capacity (0..${V1_MAX_BIT_INDEX}); use v2`
      );
    }
    for (const id of uniqueIds) {
      payload |= 1 << byId.get(id).bitIndex;
    }
    if (custom) {
      payload |= 1 << 28;
    }
    // Bit 29 stays 0 for v1.
  } else {
    if (custom) {
      throw new Error("v2 Preset+Delta build codes do not carry custom non-catalog patches");
    }
    const presetMap = presetCodeMaps(presets);
    const wantedSet = new Set(uniqueIds);
    let best = null;
    for (const [pCode, preset] of presetMap.entries()) {
      const baseSet = new Set((preset.patchIds || []).filter((id) => byId.has(id)));
      const deltaBits = [];
      for (const id of wantedSet) {
        if (!baseSet.has(id)) deltaBits.push(byId.get(id).bitIndex + 1);
      }
      for (const id of baseSet) {
        if (!wantedSet.has(id)) deltaBits.push(byId.get(id).bitIndex + 1);
      }
      if (deltaBits.length <= V2_MAX_DELTAS) {
        deltaBits.sort((a, b) => a - b);
        if (!best || deltaBits.length < best.deltaBits.length) {
          best = { pCode, presetId: preset.id, deltaBits };
        }
      }
    }
    if (!best) {
      throw new Error(
        `Mod stack cannot be represented within v2 Preset ± ${V2_MAX_DELTAS} deltas; use CAT VS; or manifest JSON`
      );
    }
    version = 2;
    presetId = best.presetId;
    // Bit 29 = 1 (v2+), bit 28 = 0 (Preset+Delta), bits 27..24 = presetCode, bits 23..0 = 4 x 6-bit slots.
    const slots = [0, 0, 0, 0];
    for (let i = 0; i < best.deltaBits.length; i++) {
      slots[i] = best.deltaBits[i];
    }
    payload =
      (1 << 29) |
      ((best.pCode & 0x0f) << 24) |
      ((slots[0] & 0x3f) << 18) |
      ((slots[1] & 0x3f) << 12) |
      ((slots[2] & 0x3f) << 6) |
      (slots[3] & 0x3f);
  }

  // Convert signed 32-bit JS bitwise result to unsigned integer before encoding.
  const unsignedPayload = payload >>> 0;
  const modCode = encodeCrockford(unsignedPayload, 6);
  const code = `${dateCode}-${modCode}`;

  let commitSuffix = "";
  if (commit) {
    const cleanCommit = String(commit).trim();
    if (!COMMIT_SUFFIX_RE.test(cleanCommit)) {
      throw new Error(`Invalid commit SHA "${commit}"`);
    }
    commitSuffix = cleanCommit.slice(0, 4).toUpperCase();
  }
  const extendedCode = commitSuffix ? `${code}+${commitSuffix}` : code;

  return {
    code,
    extendedCode,
    version,
    date,
    modIds: uniqueIds,
    custom: Boolean(custom),
    presetId,
    commitSuffix,
  };
}

/**
 * Decode a Menu 18-01 MAIN code (DDD-MMMMMM) or 0x71 code (DDD-MMMMMM+SSSS).
 */
export function decodeBuildCode(
  rawCode,
  { catalog = PATCH_CATALOG, presets = FROZEN_V2_PRESETS } = {}
) {
  if (typeof rawCode !== "string" || !rawCode.trim()) {
    throw new Error("Enter a 10-character build code (e.g. 0CB-0K7M2P)");
  }
  const trimmed = rawCode.trim().toUpperCase();
  let mainPart = trimmed;
  let commitSuffix = "";
  const plusIdx = trimmed.indexOf("+");
  if (plusIdx >= 0) {
    mainPart = trimmed.slice(0, plusIdx);
    commitSuffix = trimmed.slice(plusIdx + 1);
    if (!/^[0-9A-F]{4}$/.test(commitSuffix)) {
      throw new Error(`Invalid +SSSS commit suffix in "${rawCode}" (expected 4 hex chars)`);
    }
  }

  const m = /^([0-9A-Z]{3})-?([0-9A-Z]{6})$/.exec(mainPart);
  if (!m) {
    throw new Error(`Invalid build code "${rawCode}" (expected DDD-MMMMMM)`);
  }

  const date = decodeBuildDate(m[1]);
  const payload = decodeCrockford(m[2]) >>> 0;
  const canonicalCode = `${encodeCrockford(decodeCrockford(m[1]), 3)}-${encodeCrockford(payload, 6)}`;

  const { byId, byBit } = catalogIndexMaps(catalog);
  const fmtBit = (payload >>> 29) & 1;

  if (fmtBit === 0) {
    const custom = ((payload >>> 28) & 1) === 1;
    const modIds = [];
    const unknownBits = [];
    for (let bit = 0; bit <= V1_MAX_BIT_INDEX; bit++) {
      if (((payload >>> bit) & 1) === 1) {
        const entry = byBit.get(bit);
        if (entry) modIds.push(entry.id);
        else unknownBits.push(bit);
      }
    }
    return {
      version: 1,
      date,
      modIds,
      unknownBits,
      custom,
      presetId: null,
      commitSuffix,
      canonicalCode,
    };
  }

  const subfmtBit = (payload >>> 28) & 1;
  if (subfmtBit === 1) {
    throw new Error(
      `Newer build-code format (v3+) in "${canonicalCode}" — refresh the site to decode`
    );
  }

  // v2 Preset + Delta
  const pCode = (payload >>> 24) & 0x0f;
  const presetMap = presetCodeMaps(presets);
  const preset = presetMap.get(pCode);
  if (!preset) {
    throw new Error(
      `Unknown v2 preset code ${pCode} in "${canonicalCode}" — refresh the site to decode`
    );
  }

  const activeBits = new Set();
  for (const id of preset.patchIds || []) {
    if (byId.has(id)) activeBits.add(byId.get(id).bitIndex);
  }

  const slots = [
    (payload >>> 18) & 0x3f,
    (payload >>> 12) & 0x3f,
    (payload >>> 6) & 0x3f,
    payload & 0x3f,
  ];
  for (const slot of slots) {
    if (slot === 0) continue;
    const bit = slot - 1;
    if (activeBits.has(bit)) activeBits.delete(bit);
    else activeBits.add(bit);
  }

  const sortedBits = Array.from(activeBits).sort((a, b) => a - b);
  const modIds = [];
  const unknownBits = [];
  for (const bit of sortedBits) {
    const entry = byBit.get(bit);
    if (entry) modIds.push(entry.id);
    else unknownBits.push(bit);
  }

  return {
    version: 2,
    date,
    modIds,
    unknownBits,
    custom: false,
    presetId: preset.id,
    commitSuffix,
    canonicalCode,
  };
}

/**
 * Format the CAT VS; reply payload spliced into patched MAIN firmware:
 *   VS<YYYY-MM-DD>,<commit7>,<DDD-MMMMMM>,<mod1,mod2,...>;
 *
 * When `maxLen` is provided (e.g. 127 bytes for the 128-byte NUL-terminated
 * ROM slot in patches/build-version), long mod lists truncate cleanly with
 * `,...` (preserving `,custom` if `custom` is true and always keeping the
 * lossless `DDD-MMMMMM` code intact so `parseVsReply()` recovers the full set).
 */
export function formatVsReply({
  date,
  commit = "",
  code,
  modIds = [],
  custom = false,
  maxLen = null,
}) {
  encodeBuildDate(date); // validate date
  const cleanCommit = String(commit || "0000000").trim().slice(0, 7).toLowerCase();
  const cleanCode = String(code || "").trim().toUpperCase();
  const list = [...(modIds || []).map((id) => String(id).trim()).filter(Boolean)];
  if (custom) list.push("custom");
  const full = `VS${date},${cleanCommit},${cleanCode},${list.join(",")};`;
  if (maxLen == null || full.length <= maxLen) {
    return full;
  }

  const prefix = `VS${date},${cleanCommit},${cleanCode}`;
  const tailSuffix = custom ? ",...,custom;" : ",...;";
  if (prefix.length + tailSuffix.length > maxLen) {
    // Extremely tight budget: emit prefix + minimal suffix
    const minReply = custom ? `${prefix},custom;` : `${prefix},;`;
    if (minReply.length <= maxLen) return minReply;
    throw new Error(`formatVsReply: prefix "${prefix}" exceeds maxLen ${maxLen}`);
  }

  let body = prefix;
  const catalogList = (modIds || []).map((id) => String(id).trim()).filter(Boolean);
  for (let i = 0; i < catalogList.length; i++) {
    const candidate = `${body},${catalogList[i]}`;
    if (candidate.length + tailSuffix.length <= maxLen) {
      body = candidate;
    } else {
      break;
    }
  }
  return `${body}${tailSuffix}`;
}

/**
 * Parse a CAT VS; reply (or detect stock ?; rejection).
 * If the human-readable mod suffix was truncated with `...` to fit the 127-byte
 * ROM slot, losslessly recovers the complete mod list from the `DDD-MMMMMM` code.
 */
export function parseVsReply(rawLine) {
  const line = String(rawLine || "").trim();
  if (line === "?;") {
    return { supported: false, isStockOrUnpatched: true };
  }
  if (!line.startsWith("VS") || !line.endsWith(";")) {
    throw new Error(`Unexpected VS; reply: ${JSON.stringify(line)}`);
  }
  const body = line.slice(2, -1);
  const parts = body.split(",");
  if (parts.length < 3) {
    throw new Error(`Malformed VS; reply: ${JSON.stringify(line)}`);
  }
  const [date, commit, code, ...rest] = parts;
  encodeBuildDate(date);
  const rawMods = rest.map((s) => s.trim()).filter(Boolean);
  const truncated = rawMods.includes("...");
  let custom = rawMods.includes("custom");
  let modIds = rawMods.filter((s) => s !== "custom" && s !== "...");
  if (truncated) {
    const decoded = decodeBuildCode(code);
    modIds = decoded.modIds;
    custom = custom || Boolean(decoded.custom);
  }
  return {
    supported: true,
    isStockOrUnpatched: false,
    date,
    commit,
    code,
    modIds,
    custom,
  };
}

/**
 * Compare a decoded radio build against changelog_index.json and PATCH_CATALOG
 * to produce a "What's new for me?" summary.
 */
export function computeWhatsNew({
  decoded,
  changelogIndex,
  catalog = PATCH_CATALOG,
}) {
  const installedSet = new Set(decoded.modIds || []);
  const buildDate = decoded.date || "";
  const entries = Array.isArray(changelogIndex?.entries) ? changelogIndex.entries : [];

  const installedMods = (decoded.modIds || [])
    .map((id) => PATCH_BY_ID[id] || catalog.find((c) => c.id === id) || { id, shortName: id })
    .filter(Boolean);

  const updatesAfterDate = [];
  const sameDayUpdates = [];
  for (const entry of entries) {
    const entryMods = Array.isArray(entry.mods) ? entry.mods : [];
    const relevant =
      entryMods.includes("*") || entryMods.some((m) => installedSet.has(m));
    if (!relevant) continue;
    if (buildDate && entry.date > buildDate) {
      updatesAfterDate.push(entry);
    } else if (buildDate && entry.date === buildDate) {
      sameDayUpdates.push(entry);
    }
  }

  const newMods = [];
  for (const item of catalog) {
    if (installedSet.has(item.id)) continue;
    if (!buildDate || (item.addedDate && item.addedDate >= buildDate)) {
      const conflictsWith = (item.conflicts || []).filter((c) => installedSet.has(c));
      newMods.push({
        ...item,
        conflictsWith,
      });
    }
  }

  return {
    buildDate,
    installedMods,
    updatesAfterDate,
    sameDayUpdates,
    newMods,
  };
}

/**
 * Build a shareable URL for flash.html capturing the exact mod stack / code.
 */
export function buildShareUrl(
  baseHref,
  { code = "", modIds = [], target = "", experimental = false, embedBuildVersion = null } = {}
) {
  const url = new URL(baseHref);
  url.search = "";
  url.hash = "";
  if (experimental) {
    url.searchParams.set("enable-experimental-flashing", "");
  }
  const isPatched = Boolean(code) || modIds.length > 0;
  if (code) {
    url.searchParams.set("code", code);
  } else if (modIds.length > 0) {
    url.searchParams.set("mods", modIds.join(","));
  } else {
    url.searchParams.set("preset", "stock");
  }
  if (isPatched && typeof embedBuildVersion === "boolean") {
    url.searchParams.set("embed", embedBuildVersion ? "1" : "0");
  }
  if (target) {
    url.searchParams.set("target", target);
  }
  // Clean empty value syntax for flag param (?enable-experimental-flashing).
  return url.toString().replace("enable-experimental-flashing=&", "enable-experimental-flashing&").replace(/enable-experimental-flashing=$/, "enable-experimental-flashing");
}

/**
 * Build a downloadable JSON receipt / manifest for a prepared firmware artifact.
 */
export function buildArtifactManifest({
  code,
  extendedCode = code,
  date,
  commits = {},
  modIds = [],
  patchMetas = {},
  custom = false,
  customPatchNames = [],
  boards = {},
  radioBackup = null,
  detectedRadio = null,
  bundleFiles = null,
  shareUrl = "",
}) {
  return {
    schemaVersion: 1,
    buildCode: code,
    extendedBuildCode: extendedCode,
    buildDate: date,
    commits,
    customPatchesIncluded: Boolean(custom),
    ...(customPatchNames.length > 0 ? { customPatches: [...customPatchNames] } : {}),
    mods: modIds.map((id) => {
      const entry = PATCH_BY_ID[id];
      const meta = patchMetas[id] || null;
      return entry
        ? {
            id,
            name: entry.name,
            repo: entry.repo,
            status: entry.status,
            docUrl: entry.docUrl,
            ...(meta?.version ? { version: meta.version } : {}),
            ...(meta?.sha256 ? { patchSha256: meta.sha256 } : {}),
          }
        : {
            id,
            ...(meta?.version ? { version: meta.version } : {}),
            ...(meta?.sha256 ? { patchSha256: meta.sha256 } : {}),
          };
    }),
    boards,
    ...(detectedRadio ? { detectedRadio } : {}),
    ...(radioBackup ? { radioBackup } : {}),
    ...(Array.isArray(bundleFiles) ? { bundleFiles } : {}),
    shareUrl,
  };
}

function sanitizeBundleFilename(name, fallback = "custom.patch.json") {
  const base = String(name || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .replace(/[^A-Za-z0-9._-]/g, "_");
  return base && base !== "." && base !== ".." ? base : fallback;
}

/**
 * Assemble all entries (`manifest.json`, `README.txt`, `firmware/*`, optional
 * `backup/*` FRAM passes, and optional `custom-patches/*`) for a self-contained
 * FT-891 offline firmware & backup ZIP bundle.
 */
export function buildFirmwareBundleFiles({
  code = "V01-10",
  extendedCode = code,
  date,
  commits = {},
  modIds = [],
  patchMetas = {},
  customPatches = [],
  boards = {},
  latestBackup = null,
  radioVersions = null,
  shareUrl = "",
}) {
  const tag = code && code !== "V01-10" ? code : "stock";
  const files = [];
  const boardsSummary = {};

  for (const boardKey of ["main", "panel", "dsp"]) {
    const b = boards[boardKey];
    if (!b || !b.bytes) continue;
    const ext = boardKey === "dsp" ? "dat" : "bin";
    const relPath = `firmware/ft891-${boardKey}-${tag}.${ext}`;
    files.push({ name: relPath, data: b.bytes });
    boardsSummary[boardKey] = {
      file: relPath,
      size: b.bytes.length,
      baseSha256: b.baseSha256,
      resultSha256: b.sha256,
      modified: Boolean(b.modified),
      appliedPatches: b.appliedPatches || [],
      ...(b.embeddedBuildVersion ? { embeddedBuildVersion: b.embeddedBuildVersion } : {}),
    };
  }

  let radioBackupSummary = null;
  if (latestBackup && latestBackup.bytes) {
    const ymd = new Date(latestBackup.capturedAt || Date.now())
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, "");
    const sha8 = String(latestBackup.sha256 || "unknown").slice(0, 8);
    const pass1Path = `backup/ft891-fram-pass1-${ymd}-${sha8}.bin`;
    const backupFiles = [pass1Path];
    files.push({ name: pass1Path, data: latestBackup.bytes });
    if (latestBackup.pass2Bytes) {
      const pass2Path = `backup/ft891-fram-pass2-${ymd}-${sha8}.bin`;
      files.push({ name: pass2Path, data: latestBackup.pass2Bytes });
      backupFiles.push(pass2Path);
    }
    radioBackupSummary = {
      capturedAt: new Date(latestBackup.capturedAt || Date.now()).toISOString(),
      sha256: latestBackup.sha256,
      size: latestBackup.bytes.length,
      arenaUsedBytes: latestBackup.arenaUsedBytes ?? 0,
      baud: latestBackup.baud ?? null,
      radioIdentity: latestBackup.radioIdentity || "",
      files: backupFiles,
    };
  }

  const customPatchNames = [];
  const usedCustomPaths = new Set();
  for (let i = 0; i < (customPatches || []).length; i++) {
    const cp = customPatches[i];
    const baseName = sanitizeBundleFilename(cp?.name, `custom-${i + 1}.patch.json`);
    let relPath = `custom-patches/${baseName}`;
    let suffix = 2;
    while (usedCustomPaths.has(relPath)) {
      relPath = `custom-patches/${suffix}-${baseName}`;
      suffix++;
    }
    usedCustomPaths.add(relPath);
    customPatchNames.push(relPath);
    files.push({
      name: relPath,
      data: JSON.stringify(cp.doc, null, 2) + "\n",
    });
  }

  const effectiveRadio = radioVersions || latestBackup?.radioVersions || null;
  const detectedRadioSummary =
    effectiveRadio && (effectiveRadio.ver || effectiveRadio.vsReply || effectiveRadio.idReply)
      ? {
          ...(effectiveRadio.idReply ? { idReply: effectiveRadio.idReply } : {}),
          ...(effectiveRadio.ver ? { ver: effectiveRadio.ver } : {}),
          ...(effectiveRadio.vsReply ? { vsReply: effectiveRadio.vsReply } : {}),
        }
      : null;

  const manifestPaths = ["manifest.json", "README.txt", ...files.map((f) => f.name)];
  const manifest = buildArtifactManifest({
    code,
    extendedCode,
    date,
    commits,
    modIds,
    patchMetas,
    custom: customPatches.length > 0,
    customPatchNames,
    boards: boardsSummary,
    detectedRadio: detectedRadioSummary,
    radioBackup: radioBackupSummary,
    bundleFiles: manifestPaths,
    shareUrl,
  });

  const readmeLines = [
    "FT-891 Open Firmware Bundle (ft891.n1rwj.com)",
    "=============================================",
    "",
    `Build Code : ${manifest.buildCode}`,
    `Build Date : ${manifest.buildDate}`,
    ...(shareUrl ? [`Stack Link : ${shareUrl}`] : []),
    "",
    "Repository Versions",
    "-------------------",
    ...Object.entries(commits || {}).map(([k, v]) =>
      `- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`
    ),
    "",
    `Enabled Mods (${manifest.mods.length})`,
    "-------------------",
    ...(manifest.mods.length === 0
      ? ["- Stock Firmware (no mods)"]
      : manifest.mods.map(
          (m) =>
            `- ${m.name || m.id} (${m.id}${m.version ? ` v${m.version}` : ""})${m.docUrl ? ` — ${m.docUrl}` : ""}`
        )),
    ...(customPatchNames.length > 0
      ? ["", "Custom Local Patches", "--------------------", ...customPatchNames.map((n) => `- ${n}`)]
      : []),
    "",
    "Prepared Firmware Images",
    "------------------------",
    ...Object.entries(boardsSummary).map(
      ([k, info]) =>
        `- ${k.toUpperCase()}: ${info.file} (${info.modified ? "patched" : "stock"}, SHA-256 ${info.resultSha256})`
    ),
    "",
    "Offline Flashing Example (Franco Venturi's ft891flash CLI)",
    "----------------------------------------------------------",
    "Install from https://github.com/fventuri/891flash/releases",
    "Replace <PORT> with your FT-891 Enhanced USB CAT port (e.g. /dev/ttyUSB0, /dev/cu.SLAB_USBtoUART, or COM3):",
    ...Object.entries(boardsSummary)
      .filter(([, info]) => info.modified || Object.keys(boardsSummary).length === 1)
      .map(([k, info]) => `  ft891flash --${k} <PORT> ${info.file}`),
    "",
    "Radio Calibration & Settings Backup (FRAM)",
    "------------------------------------------",
    ...(radioBackupSummary
      ? [
          `- Included: ${radioBackupSummary.files.join(", ")}`,
          `- Captured: ${radioBackupSummary.capturedAt}`,
          `- SHA-256 : ${radioBackupSummary.sha256}`,
          ...(radioBackupSummary.radioIdentity ? [`- Radio   : ${radioBackupSummary.radioIdentity}`] : []),
        ]
      : [
          "- Not included in this ZIP (no verified backup was saved in this browser yet).",
          "- Capture a read-only backup on the Backup tab before your first flash!",
        ]),
    "",
    "Recovery Guide",
    "--------------",
    "https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md",
    "",
  ];

  return {
    manifest,
    entries: [
      { name: "manifest.json", data: JSON.stringify(manifest, null, 2) + "\n" },
      { name: "README.txt", data: readmeLines.join("\n") },
      ...files,
    ],
  };
}

/**
 * Permanent MAIN 01-10 ROM ASCII slot addresses for patches/build-version
 * (see rwjblue/ft-891-patches/patches/build-version/slots.s and
 * docs/build-version-spec.md).
 */
export const BUILD_VERSION_SLOTS = Object.freeze({
  menu: Object.freeze({ offset: 0x43000, maxLen: 10, padByte: 0x20 }),
  verCode: Object.freeze({ offset: 0x43011, maxLen: 15, padByte: 0x20 }),
  catVs: Object.freeze({ offset: 0x43020, maxLen: 128, maxTextLen: 127, padByte: 0x00 }),
});

/**
 * Splice a fixed-width ASCII string into an image buffer at `offset` (used by
 * the dynamic Menu 18-01 / 0x71 / VS; build-version patch template).
 */
export function spliceAsciiSlot(image, offset, maxLen, text, padByte = 0x20) {
  if (!(image instanceof Uint8Array)) {
    throw new Error("spliceAsciiSlot: image must be a Uint8Array");
  }
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(maxLen) || maxLen < 1) {
    throw new Error(`spliceAsciiSlot: invalid offset/maxLen (${offset}, ${maxLen})`);
  }
  if (offset + maxLen > image.length) {
    throw new Error(
      `spliceAsciiSlot: range [0x${offset.toString(16)}, +${maxLen}) exceeds image length ${image.length}`
    );
  }
  const str = String(text);
  if (str.length > maxLen) {
    throw new Error(`spliceAsciiSlot: text length ${str.length} exceeds slot maxLen ${maxLen}`);
  }
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    if (ch < 0x20 || ch > 0x7e) {
      throw new Error(`spliceAsciiSlot: non-printable ASCII 0x${ch.toString(16)} at index ${i}`);
    }
    image[offset + i] = ch;
  }
  for (let i = str.length; i < maxLen; i++) {
    image[offset + i] = padByte & 0xff;
  }
}

/**
 * Splice Menu 18-01 MAIN, 0x71 Version Info, and CAT VS; ASCII strings into a
 * patched MAIN 01-10 image containing `patches/build-version`.
 */
export function spliceBuildVersionSlots(
  mainImage,
  { date, code, extendedCode = "", commit = "", modIds = [], custom = false }
) {
  const menuText = String(code || "").trim().toUpperCase();
  const commitSuffix = commit ? String(commit).trim().slice(0, 4).toUpperCase() : "";
  const verCodeText = String(
    extendedCode || (commitSuffix ? `${menuText}+${commitSuffix}` : menuText)
  )
    .trim()
    .toUpperCase();
  const vsReply = formatVsReply({
    date,
    commit,
    code: menuText,
    modIds,
    custom,
    maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
  });

  spliceAsciiSlot(
    mainImage,
    BUILD_VERSION_SLOTS.menu.offset,
    BUILD_VERSION_SLOTS.menu.maxLen,
    menuText,
    BUILD_VERSION_SLOTS.menu.padByte
  );
  spliceAsciiSlot(
    mainImage,
    BUILD_VERSION_SLOTS.verCode.offset,
    BUILD_VERSION_SLOTS.verCode.maxLen,
    verCodeText,
    BUILD_VERSION_SLOTS.verCode.padByte
  );
  // Enforce <= 127 ASCII bytes so the final byte at 0x4309F is guaranteed NUL.
  if (vsReply.length > BUILD_VERSION_SLOTS.catVs.maxTextLen) {
    throw new Error(
      `spliceBuildVersionSlots: VS; reply length ${vsReply.length} exceeds ${BUILD_VERSION_SLOTS.catVs.maxTextLen}`
    );
  }
  spliceAsciiSlot(
    mainImage,
    BUILD_VERSION_SLOTS.catVs.offset,
    BUILD_VERSION_SLOTS.catVs.maxLen,
    vsReply,
    BUILD_VERSION_SLOTS.catVs.padByte
  );
  return { menuText, verCodeText, vsReply };
}
