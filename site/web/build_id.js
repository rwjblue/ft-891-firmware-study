/**
 * Operator-visible FT-891 firmware build version encoder, lossless decoder,
 * CAT VS; reply parser, and CHANGELOG-driven "What's new for me?" helper.
 *
 * Specification: docs/build-version-spec.md
 * Runs 100% locally in browser or Node.js — zero network or backend required.
 * Clean-room MIT implementation.
 */

import { FLASH_891_ENGINE_TREE_BASE, GRID_PROVIDERS, PATCH_BY_ID, PATCH_CATALOG, RETIRED_BUILD_MODS, canonicalModId, catalogChoiceIds, catalogSelectionQuery, isDiscoverable, retiredBuildMods } from "./catalog.js";
import { buildOperatorCheatSheet, formatCheatSheetText } from "./mod_previews.js";
import { buildOperatorManualPdf } from "./manual_pdf.js";
import { patchEvidence } from "./patch_evidence.js";
import { BuildCodeV2Error, EMBEDDED_BUILD_CODE_FORMAT, decodeBuildCodeV2, encodeBuildCodeV2 } from "./build_code_v2.js";
export { BuildCodeV2Error };
import { recoverDistributionRecipe, sharedProviderConsumers } from "./distribution_recipe.js";

export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const BUILD_DATE_EPOCH_YEAR = 2026;
export const BUILD_DATE_MAX_YEAR = 2089;
export const V1_MAX_BIT_INDEX = 27; // 28 flat catalog mod slots (0..27)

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
  for (const item of [...catalog, ...RETIRED_BUILD_MODS]) {
    if (byId.has(item.id)) throw new Error(`Duplicate catalog mod ID "${item.id}"`);
    if (!Number.isSafeInteger(item.bitIndex) || item.bitIndex < 0) {
      throw new Error(`Catalog entry "${item.id}" has invalid bitIndex ${item.bitIndex}`);
    }
    if (byBit.has(item.bitIndex)) {
      throw new Error(
        `Duplicate catalog bitIndex ${item.bitIndex}: "${byBit.get(item.bitIndex).id}" vs "${item.id}"`
      );
    }
    byId.set(item.id, item);
    for (const alias of item.aliases ?? []) {
      if (byId.has(alias)) throw new Error(`Duplicate catalog mod ID "${alias}"`);
      byId.set(alias, item);
    }
    byBit.set(item.bitIndex, item);
  }
  return { byId, byBit };
}

/**
 * Encode the v1 Menu 18-01 MAIN code (DDD-MMMMMM) and optional 0x71
 * Version Info code (DDD-MMMMMM+SSSS). Do not omit unrepresentable mods.
 */
export function encodeBuildCode({
  date,
  modIds = [],
  custom = false,
  commit = "",
  catalog = PATCH_CATALOG,
}) {
  const dateCode = encodeBuildDate(date);
  const { byId } = catalogIndexMaps(catalog);

  const uniqueIds = [];
  const seen = new Set();
  for (const rawId of modIds) {
    const name = String(rawId || "").trim();
    const id = byId.get(name)?.id ?? name;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (retiredBuildMods([id]).length) throw new Error(`Catalog mod ID "${id}" is retired`);
    if (!byId.has(id)) {
      throw new Error(`Unknown catalog mod ID "${id}"`);
    }
    uniqueIds.push(id);
  }
  uniqueIds.sort((a, b) => byId.get(a).bitIndex - byId.get(b).bitIndex);

  const unsupported = uniqueIds.map(id => byId.get(id)).filter(mod => mod.bitIndex > V1_MAX_BIT_INDEX);
  if (unsupported.length) {
    const features = unsupported.map(mod => mod.shortName || mod.name || mod.id);
    throw new Error(
      `The short build code can’t represent these features: ${features.join(", ")}. ` +
      "Open “Customize what’s included” and turn them off to prepare firmware."
    );
  }

  // Bit 29 must stay zero; bit 28 records the presence of custom patches.
  let payload = custom ? 1 << 28 : 0;
  for (const id of uniqueIds) payload |= 1 << byId.get(id).bitIndex;
  const modCode = encodeCrockford(payload, 6);
  const code = `${dateCode}-${modCode}`;

  const commitSuffix = formatCommitSuffix(commit);
  const extendedCode = commitSuffix ? `${code}+${commitSuffix}` : code;

  return {
    code,
    extendedCode,
    version: 1,
    date,
    modIds: uniqueIds,
    custom: Boolean(custom),
    commitSuffix,
  };
}

function formatCommitSuffix(commit) {
  if (!commit) return "";
  const cleanCommit = String(commit).trim();
  if (!COMMIT_SUFFIX_RE.test(cleanCommit)) throw new Error(`Invalid commit SHA "${commit}"`);
  return cleanCommit.slice(0, 4).toUpperCase();
}

/** Encode a new firmware build using the site's validated current snapshot. */
export function encodeFirmwareBuildCode({ date, modIds, custom = false, commit = "", distributionSnapshot }) {
  if (!distributionSnapshot) throw new Error("Missing current firmware distribution. Reload the site before preparing firmware.");
  const { revision, snapshotSha256, firmware } = distributionSnapshot;
  if (firmware?.rules?.embeddedBuildCode !== EMBEDDED_BUILD_CODE_FORMAT ||
      typeof snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/.test(snapshotSha256)) {
    throw new Error("Stale or invalid firmware distribution for the v2 writer. Reload the site before preparing firmware.");
  }
  validateBuildDate(date);
  const choices = catalogChoiceIds(modIds);
  const { catalogIds } = recoverDistributionRecipe(firmware, choices);
  if (catalogIds.length !== modIds.length || catalogIds.some(id => !modIds.includes(id)) ||
      new Set(modIds).size !== modIds.length) {
    throw new Error("The selection does not exactly match the published firmware distribution.");
  }
  const code = encodeBuildCodeV2(distributionSnapshot, choices, custom);
  const commitSuffix = formatCommitSuffix(commit);
  return {
    code, extendedCode: commitSuffix ? `${code}+${commitSuffix}` : code,
    version: 2, date, modIds: catalogIds, custom, commitSuffix,
    distribution: { revision, snapshotSha256 },
  };
}

/** Decode a v1 or v2 Menu 18-01 MAIN code, with an optional 0x71 commit suffix. */
export function decodeBuildCode(rawCode, { catalog = PATCH_CATALOG, lookupDistribution = () => undefined } = {}) {
  if (typeof rawCode !== "string" || !rawCode.trim()) {
    throw new Error("Enter a 10-character build code (e.g. 0CB-0K7M2P)");
  }
  const trimmed = rawCode.trim();
  let mainPart = trimmed;
  let commitSuffix = "";
  const plusIdx = trimmed.indexOf("+");
  if (plusIdx >= 0) {
    mainPart = trimmed.slice(0, plusIdx);
    commitSuffix = trimmed.slice(plusIdx + 1);
    if (!/^[0-9A-F]{4}$/i.test(commitSuffix) || commitSuffix.length !== 4) {
      throw new Error(`Invalid +SSSS commit suffix in "${rawCode}" (expected 4 hex chars)`);
    }
    commitSuffix = commitSuffix.toUpperCase();
  }

  if (mainPart.length === 10 && !mainPart.includes("-")) {
    let snapshot;
    const recipe = decodeBuildCodeV2(mainPart, revision => (snapshot = lookupDistribution(revision)));
    return {
      version: 2, revision: recipe.revision, choiceIds: recipe.choiceIds, modIds: recipe.catalogIds,
      patchIds: recipe.patchIds, targets: recipe.targets, distributionChoices: snapshot.firmware.choices,
      distributionProviders: snapshot.firmware.providers || [],
      patchVersions: snapshot.versions || {},
      patchIdentities: snapshot.firmware.patches || {},
      providerConsumers: sharedProviderConsumers(recipe.catalogIds, snapshot.firmware),
      unknownBits: [], custom: recipe.custom, commitSuffix, canonicalCode: recipe.word,
    };
  }

  const m = /^([0-9A-Z]{3})-?([0-9A-Z]{6})$/i.exec(mainPart);
  if (!m || m[0] !== mainPart) {
    throw new Error(`Invalid build code "${rawCode}" (expected a v1 or v2 code)`);
  }

  const date = decodeBuildDate(m[1]);
  const payload = decodeCrockford(m[2]);
  const canonicalCode = `${encodeCrockford(decodeCrockford(m[1]), 3)}-${encodeCrockford(payload, 6)}`;
  if (payload >= 2 ** 29) {
    throw new Error(`Unsupported build-code format in "${canonicalCode}"`);
  }

  const { byBit } = catalogIndexMaps(catalog);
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
  return { version: 1, date, modIds, unknownBits, custom, commitSuffix, canonicalCode };
}

/**
 * Format the CAT VS; reply payload spliced into patched MAIN firmware:
 *   VS<YYYY-MM-DD>,<commit7>,<code>,<mod1,mod2,...>;
 *
 * When `maxLen` is provided (e.g. 127 bytes for the 128-byte NUL-terminated
 * ROM slot in patches/build-version), long mod lists truncate cleanly with
 * `,...` (preserving `,custom` if `custom` is true and always keeping the
 * lossless menu code intact so `parseVsReply()` recovers the full set).
 */
export function formatVsReply({
  date,
  commit = "",
  code,
  modIds = [],
  custom = false,
  maxLen = null,
}) {
  validateBuildDate(date);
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

// A v2 code carries no date and imposes no v1 epoch on separately recorded dates.
export function validateBuildDate(date) {
  if (typeof date !== "string" || date.length !== 10 || !ISO_DATE_RE.test(date) ||
      date.startsWith("0000") || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error("Invalid build date (expected a calendar date in YYYY-MM-DD format)");
  }
}

/**
 * Parse one framed CAT VS; reply (or an unsupported command on stock/older builds).
 * A truncated `...` list is recovered from the code, not today's catalog.
 */
export function parseVsReply(rawLine, options) {
  const line = String(rawLine || "").trim();
  if (line === "?;") {
    return { supported: false, isStockOrUnpatched: true };
  }
  const frame = /^VS([^;\r\n]+);$/.exec(line);
  if (!frame) throw new Error("Unexpected VS; reply framing");
  const [date, commit, code, ...rest] = frame[1].split(",");
  if (code === undefined) throw new Error("Malformed VS; reply");
  const decoded = decodeBuildCode(code, options);
  const rawMods = rest.map(s => s.trim()).filter(Boolean);
  const truncated = rawMods.includes("...");
  let custom = rawMods.includes("custom");
  let modIds = rawMods.filter(s => s !== "custom" && s !== "...");
  if (decoded.version === 2) {
    try {
      validateBuildDate(date);
    } catch (cause) {
      throw new BuildCodeV2Error("invalid-word", "Invalid build date in v2 VS; reply", { cause });
    }
    if (decoded.commitSuffix || code.length !== 10 || !/^[0-9a-f]{1,7}$/i.test(commit) || !rest.length) {
      throw new BuildCodeV2Error("invalid-word", "Malformed v2 VS; reply fields");
    }
    const expectedSuffix = [...(truncated ? ["..."] : []), ...(decoded.custom ? ["custom"] : [])];
    const expectedList = [...modIds, ...expectedSuffix];
    const empty = !expectedList.length && rest.length === 1 && rest[0] === "";
    if ((!empty && (rest.length !== expectedList.length || rest.some((field, i) => field !== expectedList[i]))) ||
        new Set(modIds).size !== modIds.length || modIds.some(id => !decoded.modIds.includes(id)) ||
        (truncated ? modIds.length >= decoded.modIds.length : modIds.length !== decoded.modIds.length)) {
      throw new BuildCodeV2Error("invalid-word", "The VS; mod list doesn’t match its build code.");
    }
    custom = decoded.custom;
    modIds = decoded.modIds;
  } else {
    encodeBuildDate(date);
    modIds = modIds.map(canonicalModId);
    if (truncated) {
      modIds = decoded.modIds;
      custom ||= decoded.custom;
    }
  }
  return { supported: true, isStockOrUnpatched: false, date, commit, code: decoded.canonicalCode, modIds, custom, decoded };
}

/**
 * Compare a decoded radio build against changelog_index.json and PATCH_CATALOG
 * to produce a "What's new for me?" summary.
 */
export function computeWhatsNew({
  decoded,
  changelogIndex,
  catalog = PATCH_CATALOG,
  legacyFirmware = null,
  latestDistribution = null,
}) {
  const installedSet = new Set((decoded.modIds || []).map(canonicalModId));
  const buildDate = decoded.date || "";
  const historicalChoices = decoded.version === 2 ? new Set((decoded.distributionChoices || []).map(canonicalModId)) : null;
  const entries = Array.isArray(changelogIndex?.entries) ? changelogIndex.entries : [];
  // A v1 code has mod bits but no frozen manifest, so infer from the latest
  // published dependencies plus the last bundled metadata for retired mods.
  const providerConsumers = historicalChoices ? decoded.providerConsumers : (entries.length && legacyFirmware
    ? sharedProviderConsumers(installedSet, legacyFirmware, RETIRED_BUILD_MODS)
    : undefined);

  const installedMods = (decoded.modIds || [])
    .map((id) => PATCH_BY_ID[id] || catalog.find((c) => c.id === id) || retiredBuildMods([id])[0] || { id, shortName: id })
    .filter(Boolean);

  const latestRevision = latestDistribution?.revision ?? null;
  const modVersionChanges = {};
  const providerVersionChanges = [];
  if (historicalChoices && latestDistribution && decoded.revision < latestDistribution.revision) {
    const latestVersions = latestDistribution.versions || {};
    const latestPatches = latestDistribution.firmware?.patches || {};
    const beforeVersions = decoded.patchVersions || {};
    const beforePatches = decoded.patchIdentities || {};
    const didPatchChange = (beforeId, afterId = beforeId) => {
      const before = beforeVersions[beforeId];
      const after = latestVersions[afterId];
      if (!before || !after) return false;
      if (before !== after) return true;
      const beforeSha = beforePatches[beforeId]?.sha256;
      const afterSha = latestPatches[afterId]?.sha256;
      return Boolean(beforeSha && afterSha && beforeSha !== afterSha);
    };
    const modNameById = new Map(installedMods.map((m) => [m.id, m.shortName || m.id]));
    for (const mod of installedMods) {
      const canonical = canonicalModId(mod.id);
      const afterId = latestVersions[mod.id] ? mod.id : canonical;
      if (!didPatchChange(mod.id, afterId)) continue;
      if (mod.internal) {
        const consumers = installedMods
          .filter((other) => !other.internal && (other.requires || []).includes(mod.id))
          .map((other) => other.shortName || other.id);
        providerVersionChanges.push({
          id: mod.id,
          shortName: mod.shortName || mod.id,
          before: beforeVersions[mod.id],
          after: latestVersions[afterId],
          consumers,
        });
      } else {
        modVersionChanges[mod.id] = { before: beforeVersions[mod.id], after: latestVersions[afterId] };
      }
    }
    const providerSet = new Set(decoded.distributionProviders || []);
    const installedProviders = (decoded.patchIds || []).filter((id) => providerSet.has(id));
    const providerById = new Map(GRID_PROVIDERS.map((p) => [p.id, p]));
    for (const id of installedProviders) {
      if (!didPatchChange(id)) continue;
      const meta = providerById.get(id);
      const consumers = [...(providerConsumers?.get(id) || [])].map((cid) => modNameById.get(cid) || cid);
      providerVersionChanges.push({
        id,
        shortName: meta?.shortName || id,
        before: beforeVersions[id],
        after: latestVersions[id],
        consumers,
      });
    }
  }

  const updatesAfterDate = [];
  const sameDayUpdates = [];
  const updatesAfterRevision = [];
  for (const entry of entries) {
    const entryMods = Array.isArray(entry.mods) ? entry.mods : [];
    const relevant = entryMods.some(tag =>
      tag === "*" || installedSet.has(canonicalModId(tag)) || providerConsumers?.has(tag));
    if (!relevant) continue;
    if (historicalChoices) {
      if (Number.isSafeInteger(entry.distributionRevision) && entry.distributionRevision > decoded.revision) {
        updatesAfterRevision.push(entry);
      }
    } else if (buildDate && entry.date > buildDate) {
      updatesAfterDate.push(entry);
    } else if (buildDate && entry.date === buildDate) {
      sameDayUpdates.push(entry);
    }
  }

  updatesAfterRevision.sort((a, b) => b.distributionRevision - a.distributionRevision);

  const criticalAdvisories = [];
  const criticalCandidates = historicalChoices ? updatesAfterRevision : updatesAfterDate;
  for (const entry of criticalCandidates) {
    if (entry.severity !== "critical") continue;
    const affected = Array.isArray(entry.affectsDistributions) && entry.affectsDistributions.length > 0
      ? entry.affectsDistributions
      : null;
    if (historicalChoices) {
      if (affected && !affected.includes(decoded.revision)) continue;
    } else if (affected) {
      // v1 codes carry no distribution revision; only match critical advisories without a revision scope.
      continue;
    }
    const entryMods = Array.isArray(entry.mods) ? entry.mods : [];
    const isGeneral = entryMods.includes("*");
    if (isGeneral) {
      if (!installedMods.length) continue;
      criticalAdvisories.push({
        entry,
        matchedMods: [],
        isGeneral: true,
        distributionRevision: Number.isSafeInteger(entry.distributionRevision) ? entry.distributionRevision : null,
        affectsDistributions: affected ? [...affected] : null,
      });
      continue;
    }
    const audience = entryMods.map(canonicalModId);
    const matchedMods = installedMods.filter((mod) =>
      audience.includes(canonicalModId(mod.id)) ||
      entryMods.some((tag) => providerConsumers?.get(tag)?.has(mod.id))
    );
    if (!matchedMods.length) continue;
    criticalAdvisories.push({
      entry,
      matchedMods,
      isGeneral: false,
      distributionRevision: Number.isSafeInteger(entry.distributionRevision) ? entry.distributionRevision : null,
      affectsDistributions: affected ? [...affected] : null,
    });
  }

  const newMods = [];
  for (const item of catalog) {
    if (!isDiscoverable(item) || installedSet.has(item.id)) continue;
    if (historicalChoices ? !historicalChoices.has(item.id) : !buildDate || (item.addedDate && item.addedDate >= buildDate)) {
      const retiredReplaced = RETIRED_BUILD_MODS
        .filter((m) => m.replacedBy === item.id && installedSet.has(m.id))
        .map((m) => m.id);
      const conflictsWith = [...new Set([
        ...(item.conflicts || []).filter((c) => installedSet.has(c)),
        ...retiredReplaced,
      ])];
      newMods.push({
        ...item,
        conflictsWith,
      });
    }
  }

  return {
    buildDate,
    installedMods,
    providerConsumers,
    latestRevision,
    modVersionChanges,
    providerVersionChanges,
    updatesAfterDate,
    sameDayUpdates,
    updatesAfterRevision,
    criticalAdvisories,
    newMods,
  };
}

/**
 * Build a shareable URL for flash.html capturing the exact mod stack / code.
 */
export function buildShareUrl(
  baseHref,
  { code = "", modIds = [], target = "" } = {}
) {
  const url = new URL(baseHref);
  // Share only the build options, not arbitrary query parameters or the current tab.
  url.search = "";
  url.hash = "";
  if (code) {
    url.searchParams.set("code", code);
  } else {
    url.search = catalogSelectionQuery(modIds);
  }
  if (target) {
    url.searchParams.set("target", target);
  }
  return url.toString();
}

// Keep the standalone receipt and the one inside the ZIP identical per board.
export function boardManifestEntry(b) {
  return {
    size: b.bytes.length,
    baseSha256: b.baseSha256,
    resultSha256: b.sha256,
    modified: Boolean(b.modified),
    appliedPatches: b.appliedPatches || [],
    ...(b.embeddedBuildVersion ? { embeddedBuildVersion: b.embeddedBuildVersion } : {}),
    ...(b.panelRelay ? { panelRelay: b.panelRelay } : {}),
  };
}

/**
 * Build a downloadable JSON receipt / manifest for a prepared firmware artifact.
 */
export function buildArtifactManifest({
  code,
  extendedCode = code,
  date,
  distribution = null,
  commits = {},
  modIds = [],
  patchMetas = {},
  custom = false,
  customPatchNames = [],
  boards = {},
  radioBackup = null,
  detectedRadio = null,
  backupRadioSnapshot = null,
  bundleKind = null,
  plannedStack = null,
  flashingPlan = null,
  bundleFiles = null,
  shareUrl = "",
}) {
  return {
    schemaVersion: 1,
    ...(bundleKind ? { bundleKind } : {}),
    buildCode: code,
    extendedBuildCode: extendedCode,
    buildDate: date,
    ...(distribution && code && code !== "V01-10" && Object.values(boards).some(board => board?.modified)
      ? { distribution } : {}),
    commits,
    customPatchesIncluded: Boolean(custom),
    ...(customPatchNames.length > 0 ? { customPatches: [...customPatchNames] } : {}),
    mods: (modIds || []).map((id) => {
      const entry = PATCH_BY_ID[id];
      const meta = patchMetas[id] || null;
      const hasPatchMetas = Object.keys(patchMetas || {}).length > 0;
      return entry
        ? {
            id,
            name: entry.name,
            repo: entry.repo,
            status: hasPatchMetas ? patchEvidence(id, meta?.version).status : entry.status,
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
    ...(plannedStack ? { plannedStack } : {}),
    boards,
    ...(flashingPlan ? { flashingPlan } : {}),
    ...(detectedRadio ? { detectedRadio } : {}),
    ...(backupRadioSnapshot ? { backupRadioSnapshot } : {}),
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

function formatRadioSnapshot(snap) {
  if (!snap || (!snap.ver && !snap.vsReply && !snap.idReply)) return null;
  return {
    ...(snap.idReply ? { idReply: snap.idReply } : {}),
    ...(snap.ver ? { ver: snap.ver } : {}),
    ...(snap.vsReply ? { vsReply: snap.vsReply } : {}),
  };
}

/**
 * Assemble all entries (`manifest.json`, `README.txt`, `CHEAT_SHEET.txt`,
 * `firmware/*`, optional `backup/*` FRAM passes, and optional `custom-patches/*`)
 * for a self-contained FT-891 offline firmware & backup ZIP bundle.
 */
export function buildFirmwareBundleFiles({
  code = "V01-10",
  extendedCode = code,
  date,
  distribution = null,
  commits = {},
  modIds = [],
  patchMetas = {},
  customPatches = [],
  boards = {},
  latestBackup = null,
  radioVersions = null,
  flashingPlan = null,
  preparationError = "",
  shareUrl = "",
  flashLogText = "",
  diagnostics = null,
}) {
  const files = [];
  const boardsSummary = {};
  const planStepByBoard = Array.isArray(flashingPlan?.steps)
    ? new Map(flashingPlan.steps.map((s) => [s.board, s]))
    : null;
  const omittedBoards = [];
  const boardKeysPresent = ["main", "panel", "dsp"].filter((k) => {
    if (!boards[k]?.bytes) return false;
    if (!planStepByBoard) return true;
    const step = planStepByBoard.get(k);
    if (step && (!step.required || step.downgradeBlocked || step.selectionBlocked || step.dspBudgetExceeded)) {
      omittedBoards.push({
        board: k,
        action:
          step.action ||
          (step.downgradeBlocked
            ? "downgrade-blocked"
            : step.dspBudgetExceeded
              ? "dsp-budget-exceeded"
              : "skip"),
        reason: step.reason || "Not required by flashing plan",
      });
      return false;
    }
    return true;
  });
  const hasPreparedBoards = boardKeysPresent.length > 0;
  const tag = code && code !== "V01-10" ? code : "stock";

  for (const boardKey of boardKeysPresent) {
    const b = boards[boardKey];
    const ext = boardKey === "dsp" ? "dat" : "bin";
    const relPath = `firmware/ft891-${boardKey}-${tag}.${ext}`;
    files.push({ name: relPath, data: b.bytes });
    boardsSummary[boardKey] = { file: relPath, ...boardManifestEntry(b) };
  }

  let radioBackupSummary = null;
  let backupVerification = "none";
  if (latestBackup && latestBackup.bytes) {
    const ymd = new Date(latestBackup.capturedAt || Date.now())
      .toISOString()
      .slice(0, 10)
      .replace(/-/g, "");
    const sha8 = String(latestBackup.sha256 || "unknown").slice(0, 8);
    const pass1Path = `backup/ft891-fram-pass1-${ymd}-${sha8}.bin`;
    const backupFiles = [pass1Path];
    files.push({ name: pass1Path, data: latestBackup.bytes });
    const hasPass2 = Boolean(latestBackup.pass2Bytes);
    if (hasPass2) {
      const pass2Path = `backup/ft891-fram-pass2-${ymd}-${sha8}.bin`;
      files.push({ name: pass2Path, data: latestBackup.pass2Bytes });
      backupFiles.push(pass2Path);
    }
    backupVerification = hasPass2 ? "complete-2pass" : "single-pass-incomplete";
    radioBackupSummary = {
      capturedAt: new Date(latestBackup.capturedAt || Date.now()).toISOString(),
      sha256: latestBackup.sha256,
      size: latestBackup.bytes.length,
      arenaUsedBytes: latestBackup.arenaUsedBytes ?? 0,
      baud: latestBackup.baud ?? null,
      radioIdentity: latestBackup.radioIdentity || "",
      passCount: backupFiles.length,
      verification: backupVerification,
      files: backupFiles,
    };
  }

  const customPatchNames = [];
  const usedCustomPaths = new Set();
  if (hasPreparedBoards) {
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
  }

  const trimmedLog = typeof flashLogText === "string" ? flashLogText.trim() : "";
  if (trimmedLog) {
    files.push({
      name: "logs/FLASH_LOG.txt",
      data: trimmedLog + "\n",
    });
  }
  if (diagnostics && typeof diagnostics === "object") {
    files.push({
      name: "logs/MCU_DIAGNOSTICS.json",
      data: JSON.stringify(diagnostics, null, 2) + "\n",
    });
  }

  const detectedRadioSummary = formatRadioSnapshot(radioVersions);
  const backupRadioSummary = formatRadioSnapshot(latestBackup?.radioVersions);

  const requiredBoards = Array.isArray(flashingPlan?.requiredBoards)
    ? flashingPlan.requiredBoards
    : null;
  const missingRequiredBoards = requiredBoards
    ? requiredBoards.filter((b) => !boardsSummary[b])
    : [];

  let bundleKind = "firmware-only";
  if (!hasPreparedBoards) {
    bundleKind = "backup-only";
  } else if (backupVerification === "complete-2pass" && missingRequiredBoards.length === 0) {
    bundleKind = "complete";
  } else if (backupVerification !== "none" || missingRequiredBoards.length > 0) {
    bundleKind = "partial";
  }

  const mainEmbedded = hasPreparedBoards ? boardsSummary.main?.embeddedBuildVersion || false : null;

  const sheet = buildOperatorCheatSheet(modIds, hasPreparedBoards ? patchMetas : null);
  const cheatSheetText = formatCheatSheetText(modIds, {
    sheet,
    buildCode: hasPreparedBoards ? code || "V01-10" : "",
    buildDate: date || "",
    shareUrl,
    bundleKind: hasPreparedBoards ? "prepared" : "backup-only",
    customPatchNames,
    embeddedBuildVersion: mainEmbedded,
  });

  const manualPdfBytes = buildOperatorManualPdf(modIds, {
    buildCode: hasPreparedBoards ? code || "V01-10" : "",
    buildDate: date || "",
    shareUrl,
    bundleKind: hasPreparedBoards ? "prepared" : "backup-only",
    customPatchNames,
    embeddedBuildVersion: mainEmbedded,
    patchMetas: hasPreparedBoards ? patchMetas : null,
  });

  const manifestPaths = [
    "manifest.json",
    "README.txt",
    "CHEAT_SHEET.txt",
    "OPERATOR_MANUAL.pdf",
    ...files.map((f) => f.name),
  ];

  const planSummary = flashingPlan?.steps
    ? {
        requiredBoards: flashingPlan.requiredBoards || [],
        // Scope this restriction to the bundle's pinned CLI, not hosted progress.
        blockedWriteScope: "ft891flash-cli",
        blockedWriteBoards: flashingPlan.requiredBoards?.includes("panel")
          ? ["main", "panel", "dsp"]
          : ["panel"],
        missingRequiredBoards,
        ...(omittedBoards.length > 0 ? { omittedBoards } : {}),
        steps: flashingPlan.steps.map((s) => ({
          board: s.board,
          required: Boolean(s.required),
          action: s.action,
          reason: s.reason,
        })),
      }
    : null;

  const manifest = buildArtifactManifest({
    bundleKind,
    code: hasPreparedBoards ? code : null,
    extendedCode: hasPreparedBoards ? extendedCode : null,
    date,
    distribution,
    commits,
    modIds: hasPreparedBoards ? modIds : [],
    patchMetas: hasPreparedBoards ? patchMetas : {},
    custom: hasPreparedBoards && customPatchNames.length > 0,
    customPatchNames,
    plannedStack: !hasPreparedBoards
      ? {
          modIds: Array.from(modIds || []),
          ...(preparationError ? { preparationError } : {}),
        }
      : null,
    boards: boardsSummary,
    flashingPlan: planSummary,
    detectedRadio: detectedRadioSummary,
    backupRadioSnapshot: backupRadioSummary,
    radioBackup: radioBackupSummary,
    bundleFiles: manifestPaths,
    shareUrl,
  });

  const boardEntries = Object.entries(boardsSummary);
  const hwWarnings = hasPreparedBoards ? sheet.warnings : [];

  const formatCommitLines = () => {
    const out = [];
    for (const [k, v] of Object.entries(commits || {})) {
      if (typeof v === "string") {
        out.push(`- ${k}: ${v}`);
      } else if (v && typeof v === "object") {
        const repoPart = v.repo ? `${v.repo}` : k;
        const refPart = v.ref ? ` @ ${v.ref}` : "";
        out.push(`- ${k}: ${repoPart}${refPart}`);
      }
    }
    return out.length > 0 ? out : ["- (offline export; see manifest.json)"];
  };

  // Determine planned write targets from flashingPlan if supplied; otherwise fall back to modified boards.
  const plannedWriteKeys = requiredBoards
    ? requiredBoards.filter((k) => Boolean(boardsSummary[k]))
    : boardEntries.filter(([, info]) => info.modified).map(([k]) => k);

  const readmeLines = [
    "FT-891 Open Firmware Archive (ft891.n1rwj.com)",
    "==============================================",
    "",
    `Archive Kind : ${bundleKind}`,
    ...(hasPreparedBoards
      ? [`Build Code   : ${manifest.buildCode}`, `Build Date   : ${manifest.buildDate}`]
      : [`Export Date  : ${manifest.buildDate}`, "Prepared FW  : NONE (backup-only export)"]),
    ...(shareUrl ? [`Stack Link   : ${shareUrl}`] : []),
    "",
    "PRIVACY & ARCHIVE LIMITS",
    "------------------------",
    "- Store this ZIP privately; do NOT redistribute vendor firmware, local patches,",
    "  or unit-specific calibration/settings backups.",
    "- Patched board files replace the original bytes in firmware/ — keep your",
    "  official unmodified Yaesu Dec 2022 archive (AH065_M_V0110.SFL,",
    "  AH065_P_V0101.SFL, AH065_V0205.dat) stored separately for recovery.",
    "- See CHEAT_SHEET.txt for the printable operator quick-reference card.",
    "",
    "STOP CONDITIONS & RECOVERY CARD (READ BEFORE ANY WRITE)",
    "-------------------------------------------------------",
    "- If an erase or write stalls, or an ACK is lost: MAINTAIN power and USB.",
    "  Do NOT reset, unplug USB, move the rear PGM switch, or retry blindly.",
    "- Preserve the terminal/console log and identify which board was active.",
    "- Only after the radio is definitely idle, follow that board's Yaesu recovery",
    "  procedure. If uncertain, verification fails, or calibration may be damaged,",
    "  STOP and seek qualified service. Do not use 17-01 ALL reset as rescue.",
    "- Online reference: https://ft891.n1rwj.com/recovery.html#if-programming-fails",
    "",
    "RADIO BACKUP (FRAM)",
    "-------------------",
    ...(backupVerification === "complete-2pass"
      ? [
          `- Status   : Complete 2-pass FRAM capture included (${radioBackupSummary.size} B each)`,
          `- Pass 1   : ${radioBackupSummary.files[0]}`,
          `- Pass 2   : ${radioBackupSummary.files[1]}`,
          `- Captured : ${radioBackupSummary.capturedAt}`,
          `- SHA-256  : ${radioBackupSummary.sha256}`,
          ...(radioBackupSummary.radioIdentity ? [`- CAT ID   : ${radioBackupSummary.radioIdentity}`] : []),
          "- Verify offline: mise run study fram-verify <pass1> <pass2>",
        ]
      : backupVerification === "single-pass-incomplete"
        ? [
            "- WARNING  : Only a SINGLE pass is included (incomplete — NOT a verified 2-pass pair).",
            `- Pass 1   : ${radioBackupSummary.files[0]}`,
            `- SHA-256  : ${radioBackupSummary.sha256}`,
            "- Capture two independent matching passes before any firmware write.",
          ]
        : [
            "- WARNING  : NO radio backup is included in this ZIP.",
            "- Capture and verify a 2-pass read-only FRAM backup in Step 2 (normal mode,",
            "  rear PGM RIGHT, Enhanced USB CAT) before your first firmware write.",
          ]),
    "- NEVER flash backup/*.bin as firmware. Neither firmware reinstall nor a",
    "  17-01 ALL reset can recreate unit-specific factory alignment.",
    ...(hwWarnings.length > 0
      ? [
          "",
          "HARDWARE RESTRICTIONS IN THIS STACK",
          "-----------------------------------",
          ...hwWarnings.map((m) => `- ${m.modName}: ${m.text}`),
        ]
      : []),
    "",
    "PREPARED FIRMWARE INVENTORY",
    "---------------------------",
    ...(!hasPreparedBoards
      ? [
          preparationError
            ? `- No firmware images included (preparation error: ${preparationError}).`
            : omittedBoards.length > 0
              ? "- No firmware images included (all prepared boards were omitted because they are unneeded or downgrade-blocked)."
              : "- No firmware images included (stock firmware was not loaded at export time).",
          ...omittedBoards.map(
            (o) => `- ${o.board.toUpperCase()} omitted from archive (${o.action}): ${o.reason}`
          ),
        ]
      : [
          ...(manifest.mods.length === 0 && customPatchNames.length === 0
            ? ["- Stack: Stock unmodified Yaesu firmware (0 catalog mods)"]
            : [
                ...(manifest.mods.length === 0
                  ? ["- Catalog Mods (0) — local custom patch(es) only (NOT stock firmware)"]
                  : [
                      `- Catalog Mods (${manifest.mods.length}):`,
                      ...manifest.mods.map(
                        (m) =>
                          `  * ${m.name || m.id} (${m.id}${m.version ? ` v${m.version}` : ""} · ${patchEvidence(m.id, m.version || PATCH_BY_ID[m.id]?.version).statusLabel})`
                      ),
                    ]),
                ...(customPatchNames.length > 0
                  ? [
                      `- Custom Local Patches (${customPatchNames.length}):`,
                      ...customPatchNames.map((n) => `  * ${n}`),
                    ]
                  : []),
              ]),
          "",
          ...boardEntries.flatMap(([k, info]) => [
            `- ${k.toUpperCase()} (${info.modified ? "patched" : "stock"}): ${info.file}`,
            `  SHA-256: ${info.resultSha256}`,
          ]),
          ...omittedBoards.map(
            (o) => `- ${o.board.toUpperCase()} omitted from archive (${o.action}): ${o.reason}`
          ),
          ...(missingRequiredBoards.length > 0
            ? [
                `- WARNING: Missing required board image(s) for your plan: ${missingRequiredBoards
                  .map((b) => b.toUpperCase())
                  .join(", ")}.`,
              ]
            : []),
        ]),
    ...(hasPreparedBoards
      ? [
          "",
          "CONNECTION CHECK (FRANCO VENTURI'S ft891flash CLI)",
          "--------------------------------------------------",
          `Build the pinned CLI from source: ${FLASH_891_ENGINE_TREE_BASE}`,
          "Extract this ZIP first and run from the extracted folder. Replace PORT with",
          "your FT-891 Enhanced USB CAT port (e.g. /dev/ttyUSB0, /dev/cu.SLAB_USBtoUART, COM3).",
          "Always confirm a verified 2-pass backup for THIS radio before erasing flash.",
          "",
          "Physical board entry (power OFF & disconnect DC before moving rear PGM switch):",
          "  MAIN  (.bin): PGM LEFT; supply ON (do NOT press POWER; blank screen)  [19200->57600 8N2]",
          "  PANEL (.bin): PGM RIGHT; supply ON, hold BAND+FAST, press PWR/LOCK   [19200 8N2, orange LED]",
          "  DSP   (.dat): PGM RIGHT; hold F+C+PWR/LOCK at power-on (DSP WRITE)   [38400 8N2]",
          "",
          "PANEL writes are blocked in this CLI. Its dry run asks for the full erase map.",
          "The hosted experimental PANEL checksum path is separate. Use fresh entry for each attempt.",
          "Read-only dry-run handshake (writes nothing):",
          ...(plannedWriteKeys.length > 0
            ? plannedWriteKeys.map(
                (k) => `  ft891flash --${k} --dry-run PORT ${boardsSummary[k].file}`
              )
            : boardEntries.map(
                ([k, info]) => `  ft891flash --${k} --dry-run PORT ${info.file}`
              )),
          "",
          "STOP after the dry run. It does not verify long readback through MAIN.",
          "https://github.com/rwjblue/ft-891-firmware-study/issues/215",
        ]
      : []),
    "",
    "REPOSITORY VERSIONS",
    "-------------------",
    ...formatCommitLines(),
    "",
  ];

  return {
    manifest,
    entries: [
      { name: "manifest.json", data: JSON.stringify(manifest, null, 2) + "\n" },
      { name: "README.txt", data: readmeLines.join("\n") },
      { name: "CHEAT_SHEET.txt", data: cheatSheetText },
      { name: "OPERATOR_MANUAL.pdf", data: manualPdfBytes },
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
