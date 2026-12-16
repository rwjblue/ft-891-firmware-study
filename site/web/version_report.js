// Public version fields are the only state shared by decoder links. In
// particular, a recipe is not a verified radio or a set of exact patch files.
import { decodeBuildCode, parseVsReply } from "./build_id.js";
import { catalogSelectionQuery, parseCatalogSelection, selectionRebuildError, simulatorSelection } from "./catalog.js";

const BOARDS = ["main", "panel", "dsp"];

export function codeFromQuery(params) {
  // Accept a literal + from a hand-typed URL as well as the canonical %2B.
  return (params.get("code") || "").trim().replace(/ ([a-f\d]{4})$/i, "+$1");
}

export function versionCode(decoded) {
  if (!decoded?.canonicalCode) return "";
  return decoded.canonicalCode + (decoded.commitSuffix ? `+${decoded.commitSuffix}` : "");
}

export function decoderHref({ decoded, versions, manifestMods, code = versionCode(decoded) } = {}) {
  if (manifestMods) return "./decoder.html";
  const params = new URLSearchParams();
  if (code) params.set("code", versionCode(decodeBuildCode(code)));
  for (const board of BOARDS) {
    const label = versions?.[board];
    if (typeof label === "string" && /^\d{2}-\d{2}$/.test(label)) params.set(board, label);
  }
  return `./decoder.html${params.size ? `?${params}` : ""}`;
}

export function parseVersionQuery(search) {
  const params = new URLSearchParams(search);
  const versions = {};
  for (const key of ["code", ...BOARDS]) {
    if (params.getAll(key).length > 1) throw new Error(`Multiple ${key} values in this link.`);
    if (key === "code" || !params.has(key)) continue;
    const label = params.get(key);
    if (!/^\d{2}-\d{2}$/.test(label)) throw new Error(`Invalid ${key.toUpperCase()} version. Expected NN-NN.`);
    versions[key] = label;
  }
  const decoded = params.has("code") ? decodeBuildCode(codeFromQuery(params)) : null;
  if (!decoded && !Object.keys(versions).length) return null;
  return { decoded, versions };
}

export function catReport({ vsReply, ver }) {
  let decoded = null;
  if (vsReply && vsReply !== "?;") {
    try {
      const vs = parseVsReply(vsReply);
      // Even an untruncated VS reply contains free text. Only the validated
      // code defines the recipe; never forward the transcript or ID.
      decoded = decodeBuildCode(vs.code);
      if (vs.custom && !decoded.custom) throw new Error("Custom patch flag missing from build code.");
      if (!decoded.commitSuffix && /^[a-f\d]{4,7}$/i.test(vs.commit) && !/^0+$/.test(vs.commit)) {
        decoded.commitSuffix = vs.commit.slice(0, 4).toUpperCase();
      }
    } catch (error) {
      if (!ver) throw error;
      decoded = null; // A usable VER reply can still report base labels.
    }
  }
  if (!decoded && !ver) throw new Error("No usable VS or VER reply. Check normal mode and CAT rate, or enter Menu 18-01 manually.");
  const versions = {};
  for (const board of BOARDS) {
    if (ver?.[board]) versions[board] = ver[board];
  }
  return { decoded, versions };
}

export function parseVersionInput(input) {
  const raw = input.trim();
  if (!raw) throw new Error("Enter a build code, link or VS reply.");
  if ((raw.startsWith("VS") && raw.endsWith(";")) || raw === "?;") return catReport({ vsReply: raw });
  if (/^V\d{2}-\d{2}$/i.test(raw)) return { versions: { main: raw.slice(1) } };
  if (!/^https?:\/\//i.test(raw) && !raw.startsWith("?")) return { decoded: decodeBuildCode(raw) };

  const params = new URLSearchParams(raw.startsWith("?") ? raw : new URL(raw).search);
  const requested = (params.get("target") || "").trim().toLowerCase();
  const target = BOARDS.includes(requested) ? requested : "";
  const hasSelection = params.has("mods") || params.has("preset");
  if (hasSelection && params.has("code")) throw new Error("This link has an ambiguous selection.");
  const report = parseVersionQuery(params);
  // A pasted flasher link can carry a target for the explicit return trip,
  // but neither it nor a selection-only link belongs in the address bar.
  if (report && !hasSelection) return { ...report, target };
  const selection = parseCatalogSelection(params);
  if (!selection?.hasExplicitSelection) throw new Error(selection?.error || "No version or selection in this link.");
  return { selection: [...selection.patchIds], target };
}

export function manifestReport(manifest) {
  if (manifest?.schemaVersion == null) throw new Error("Missing manifest schemaVersion.");
  if (manifest.bundleKind === "backup-only") throw new Error("A backup-only ZIP has no firmware build.");
  if (!Array.isArray(manifest.mods)) throw new Error("Missing manifest mods.");
  const mods = manifest.mods.map(mod => typeof mod === "string" ? { id: mod } : mod);
  if (mods.some(mod => typeof mod?.id !== "string" || !mod.id)) throw new Error("Invalid manifest mod.");
  const code = manifest.buildCode;
  const decoded = code && code !== "V01-10" ? decodeBuildCode(code) : null;
  const selection = mods.map(mod => mod.id);
  const custom = Boolean(manifest.customPatchesIncluded);
  if (decoded && !decoded.unknownBits.length && (decoded.custom !== custom ||
      decoded.modIds.length !== selection.length || decoded.modIds.some(id => !selection.includes(id)))) {
    throw new Error("The manifest selection doesn’t match its build code.");
  }
  const versions = code === "V01-10" ? { main: "01-10" } : {};
  return { decoded, selection, custom, versions, manifestMods: mods, date: manifest.buildDate };
}

export function recipeLinks({ decoded, selection, custom, target }) {
  const ids = selection ?? decoded?.modIds;
  if (!ids || decoded?.unknownBits.length || (custom && !decoded) ||
      new Set(ids).size !== ids.length || selectionRebuildError(ids)) return {};
  const query = decoded ? new URLSearchParams({ code: versionCode(decoded) }) : new URLSearchParams(catalogSelectionQuery(ids));
  const manualQuery = new URLSearchParams(query);
  manualQuery.set("view", "manual");
  const pdfQuery = new URLSearchParams(query);
  pdfQuery.set("view", "pdf");
  if (target) query.set("target", target);
  const sim = simulatorSelection(ids);
  return {
    flash: `./flash.html?${query}`,
    manual: `./mods.html?${manualQuery}`,
    manualPdf: `./mods.html?${pdfQuery}`,
    simulator: sim.size || (!ids.length && !decoded?.custom) ? `./simulator.html?${catalogSelectionQuery(sim)}` : "",
    partial: Boolean(decoded?.custom || sim.size < ids.length),
  };
}
