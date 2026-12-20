// Public version fields are the only state shared by decoder links. In
// particular, a recipe is not a verified radio or a set of exact patch files.
import { computeWhatsNew, decodeBuildCode, parseVsReply, validateBuildDate } from "./build_id.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "./firmware_distribution.js";
import { canonicalModId, parseCatalogSelection, selectionRebuildError } from "./catalog.js";
import { selectionLinks } from "./selection_links.js";

const BOARDS = ["main", "panel", "dsp"];

export function codeFromQuery(params) {
  // Accept a literal + from a hand-typed URL as well as the canonical %2B.
  return (params.get("code") || "").trim().replace(/ ([a-f\d]{4})$/i, "+$1");
}

export function versionCode(decoded) {
  if (!decoded?.canonicalCode) return "";
  return decoded.canonicalCode + (decoded.commitSuffix ? `+${decoded.commitSuffix}` : "");
}

export function decodeVersionCode(code, { lookupDistribution = lookupFirmwareDistribution } = {}) {
  return decodeBuildCode(code, { lookupDistribution });
}

export function parseVersionVsReply(reply, { lookupDistribution = lookupFirmwareDistribution } = {}) {
  return parseVsReply(reply, { lookupDistribution });
}

export function compareRecipeChangelog({ decoded, changelogIndex }) {
  const latestDistribution = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
  return computeWhatsNew({
    decoded,
    changelogIndex,
    legacyFirmware: latestDistribution?.firmware,
    latestDistribution,
  });
}

export function decoderHref({ decoded, versions, manifestMods, code = versionCode(decoded) } = {}, options) {
  if (manifestMods) return "./decoder.html";
  const params = new URLSearchParams();
  if (code) params.set("code", versionCode(decodeVersionCode(code, options)));
  for (const board of BOARDS) {
    const label = versions?.[board];
    if (typeof label === "string" && /^\d{2}-\d{2}$/.test(label)) params.set(board, label);
  }
  return `./decoder.html${params.size ? `?${params}` : ""}`;
}

export function parseVersionQuery(search, options) {
  const params = new URLSearchParams(search);
  const versions = {};
  for (const key of ["code", ...BOARDS]) {
    if (params.getAll(key).length > 1) throw new Error(`Multiple ${key} values in this link.`);
    if (key === "code" || !params.has(key)) continue;
    const label = params.get(key);
    if (!/^\d{2}-\d{2}$/.test(label)) throw new Error(`Invalid ${key.toUpperCase()} version. Expected NN-NN.`);
    versions[key] = label;
  }
  const decoded = params.has("code") ? decodeVersionCode(codeFromQuery(params), options) : null;
  if (!decoded && !Object.keys(versions).length) return null;
  return { decoded, versions };
}

export function catReport({ vsReply, ver }, options) {
  let decoded = null;
  let date = "";
  let vsError = "";
  if (vsReply && vsReply !== "?;") {
    try {
      const vs = parseVersionVsReply(vsReply, options);
      // Only the validated code defines the recipe; never forward free text or ID.
      decoded = vs.decoded;
      if (vs.custom && !decoded.custom) throw new Error("Custom patch flag missing from build code.");
      if (!decoded.commitSuffix && /^[a-f\d]{4,7}$/i.test(vs.commit) && !/^0+$/.test(vs.commit)) {
        decoded.commitSuffix = vs.commit.slice(0, 4).toUpperCase();
      }
      if (decoded.version === 2) date = vs.date;
    } catch (error) {
      if (!ver) throw error;
      // A usable VER reply can still report base labels, but never a fallback recipe.
      if (error.code === "missing-history" || error.code === "invalid-word" || error.code === "unsupported-format") {
        vsError = error.message;
      }
      decoded = null;
    }
  }
  if (!decoded && !ver) throw new Error("No usable VS or VER reply. Check normal mode and CAT rate, or enter Menu 18-01 manually.");
  const versions = {};
  for (const board of BOARDS) {
    if (ver?.[board]) versions[board] = ver[board];
  }
  return { decoded, versions, ...(date ? { date } : {}), ...(vsError ? { vsError } : {}) };
}

export function parseVersionInput(input, options) {
  const raw = input.trim();
  if (!raw) throw new Error("Enter a build code, link or VS reply.");
  if ((raw.startsWith("VS") && raw.endsWith(";")) || raw === "?;") return catReport({ vsReply: raw }, options);
  const verMatch = /^VER\s+MV(\d{2}-\d{2})\s+DSP(\d{2}-\d{2})\s+LCD(\d{2}-\d{2});?$/i.exec(raw);
  if (verMatch) {
    return { versions: { main: verMatch[1], dsp: verMatch[2], panel: verMatch[3] } };
  }
  if (/^V\d{2}-\d{2}$/i.test(raw)) return { versions: { main: raw.slice(1) } };
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith("?")) return { decoded: decodeVersionCode(raw, options) };

  const params = new URLSearchParams(raw.startsWith("?") ? raw : new URL(raw).search);
  const requested = (params.get("target") || "").trim().toLowerCase();
  const target = BOARDS.includes(requested) ? requested : "";
  const hasSelection = params.has("mods") || params.has("preset");
  if (hasSelection && params.has("code")) throw new Error("This link has an ambiguous selection.");
  const report = parseVersionQuery(params, options);
  // A pasted flasher link can carry a target for the explicit return trip,
  // but neither it nor a selection-only link belongs in the address bar.
  if (report && !hasSelection) return { ...report, target };
  const selection = parseCatalogSelection(params);
  if (!selection?.hasExplicitSelection) throw new Error(selection?.error || "No version or selection in this link.");
  return { selection: [...selection.patchIds], target };
}

export function manifestReport(manifest, { lookupDistribution = lookupFirmwareDistribution } = {}) {
  if (manifest?.schemaVersion == null) throw new Error("Missing manifest schemaVersion.");
  if (manifest.bundleKind === "backup-only") throw new Error("A backup-only ZIP has no firmware build.");
  if (!Array.isArray(manifest.mods)) throw new Error("Missing manifest mods.");
  const mods = manifest.mods.map(mod => typeof mod === "string" ? { id: mod } : mod);
  if (mods.some(mod => typeof mod?.id !== "string" || !mod.id)) throw new Error("Invalid manifest mod.");
  const code = manifest.buildCode;
  const decoded = code && code !== "V01-10" ? decodeVersionCode(code, { lookupDistribution }) : null;
  if (decoded && manifest.extendedBuildCode !== undefined) {
    const extended = decodeVersionCode(manifest.extendedBuildCode, { lookupDistribution });
    if (decoded.canonicalCode !== extended.canonicalCode ||
        (decoded.commitSuffix && decoded.commitSuffix !== extended.commitSuffix)) {
      throw new Error("The manifest’s menu and extended build codes don’t match.");
    }
    decoded.commitSuffix = extended.commitSuffix;
  }
  const distribution = manifest.distribution;
  if (decoded?.version === 2) {
    if (manifest.schemaVersion !== 1 || typeof manifest.customPatchesIncluded !== "boolean") {
      throw new Error("Invalid v2 manifest schema or custom patch flag.");
    }
    if (!distribution) throw new Error("Missing v2 manifest distribution.");
    validateBuildDate(manifest.buildDate);
  }
  if (distribution !== undefined) {
    if (!decoded || !Number.isSafeInteger(distribution?.revision) || distribution.revision < 1 ||
        typeof distribution.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/.test(distribution.snapshotSha256) ||
        (decoded.version === 2 && decoded.revision !== distribution.revision)) {
      throw new Error("Invalid manifest distribution for this build code.");
    }
    const snapshot = lookupDistribution(distribution.revision);
    if (!snapshot) throw new Error(`Missing firmware distribution ${distribution.revision}`);
    if (distribution.snapshotSha256 !== snapshot.snapshotSha256) {
      throw new Error("The manifest distribution digest doesn’t match published history.");
    }
  }
  // V1 bits follow a rename; v2 receipts must match the snapshot verbatim.
  const selection = mods.map(mod => decoded?.version === 2 ? mod.id : canonicalModId(mod.id));
  const custom = Boolean(manifest.customPatchesIncluded);
  if (decoded && !decoded.unknownBits.length && (decoded.custom !== custom ||
      decoded.modIds.length !== selection.length || decoded.modIds.some(id => !selection.includes(id)))) {
    throw new Error("The manifest selection doesn’t match its build code.");
  }
  const versions = code === "V01-10" ? { main: "01-10" } : {};
  return { decoded, selection, custom, versions, manifestMods: mods, date: manifest.buildDate };
}

export function recipeTransferError(decoded, { currentRevision = FIRMWARE_DISTRIBUTION.revision } = {}) {
  if (decoded.version === 2 && decoded.revision !== currentRevision) {
    return `Firmware distribution ${decoded.revision} is readable, but automatic transfer is unavailable. This site prepares distribution ${currentRevision}.`;
  }
  return selectionRebuildError(decoded.modIds);
}

export function recipeLinks({ decoded, selection, custom, target }, options) {
  const ids = selection ?? decoded?.modIds;
  if (!ids || decoded?.unknownBits.length || (custom && !decoded) || new Set(ids).size !== ids.length ||
      (decoded ? recipeTransferError(decoded, options) : selectionRebuildError(ids))) return {};
  const links = selectionLinks(ids, {
    code: decoded ? versionCode(decoded) : "",
    hasCustom: Boolean(decoded?.custom),
    target,
  });
  const manualQuery = new URLSearchParams(links.mods.query);
  manualQuery.set("view", "manual");
  const pdfQuery = new URLSearchParams(links.mods.query);
  pdfQuery.set("view", "pdf");
  return {
    flash: links.flash.href,
    manual: `./mods.html?${manualQuery}`,
    manualPdf: `./mods.html?${pdfQuery}`,
    simulator: links.simulator.href,
    partial: links.partial,
    omitted: links.omitted,
  };
}
