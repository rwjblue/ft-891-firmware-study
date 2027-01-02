/**
 * Mod Explorer, Pack Builder, Shareable Detail Modal (?mod=<id>), and
 * Dynamic Personalized Operator Cheat Sheet for FT-891 Open Firmware (features.html).
 *
 * Completely decoupled from the WebAssembly simulator runtime; zero innerHTML.
 * Clean-room MIT implementation.
 */

import {
  MODS_PAGE_PROVIDERS,
  PATCH_BY_ID,
  PATCH_CATALOG,
  FEATURE_BY_ID,
  FEATURE_CATALOG,
  FEATURE_TASK_ORDER,
  RECOMMENDED_PATCH_IDS,
  canonicalModId,
  canonicalOrderPatchIds,
  catalogChoices,
  groupCatalogByCategory,
  isPlumbingPatch,
  isRecommendedSelection,
  resolveFeatureId,
  retiredBuildMods,
  searchFeatures,
  visibleConflicts,
  catalogSelectionQuery,
  parseCatalogSelection,
  togglePatchSelection,
} from "./catalog.js";
import { createNavRecipeUpdater, selectionLinks, setRecipeHref } from "./selection_links.js";
import { EVIDENCE_FAQ_HREF, evidenceDefinition } from "./patch_evidence.js";
import { appendSupersession } from "./supersession.js";
import {
  MOD_GUIDES,
  buildMasterPanelSpec,
  buildOperatorCheatSheet,
  getAllCatalogModIds,
  renderFrontPanelSvg,
  renderModLcdPreviewDom,
  renderModOperatingGuideDom,
} from "./mod_previews.js";
import { encodeBuildCode } from "./build_id.js";
import { codeFromQuery, compareRecipeChangelog, decodeVersionCode, recipeTransferError, versionCode } from "./version_report.js";
import { groupUpdates, noteText } from "./decoder_changes.js";
import { buildOperatorManualPdf, manualPdfFilename } from "./manual_pdf.js";
import { createModAudioDemo, hasModAudioDemo } from "./mod_audio_demo.js";

const explorer = { includeNonSimulatable: true };

const SITE_ROOT = (() => {
  try {
    return new URL("./", import.meta.url);
  } catch {
    return null;
  }
})();

function currentDepthPrefix() {
  try {
    if (!globalThis.location?.pathname || !SITE_ROOT || !/^https?:$/i.test(SITE_ROOT.protocol)) {
      return "./";
    }
    const rootPath = SITE_ROOT.pathname.endsWith("/") ? SITE_ROOT.pathname : `${SITE_ROOT.pathname}/`;
    const pathname = globalThis.location.pathname;
    if (!pathname.startsWith(rootPath)) return "./";
    const rel = pathname.slice(rootPath.length);
    const slashes = (rel.match(/\//g) || []).length;
    return slashes > 0 ? "../".repeat(slashes) : "./";
  } catch {
    return "./";
  }
}

function rebaseLocalHref(href, prefix = currentDepthPrefix()) {
  if (!href) return "";
  if (href.startsWith("./")) return `${prefix}${href.slice(2)}`;
  if (/^(?:\.\.\/)+/.test(href)) return `${prefix}${href.replace(/^(?:\.\.\/)+/, "")}`;
  return href;
}

export function modIdFromPathname(pathname = "") {
  const match = String(pathname || "").match(/(?:^|\/)features\/([a-z0-9_-]+)\/?$/i);
  if (!match) return "";
  const id = canonicalModId(match[1]);
  return Object.hasOwn(PATCH_BY_ID, id) ? id : "";
}

function needsEvidenceBadge(mod) {
  return Boolean(mod && mod.status !== "bench");
}

function todayIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// Canonical Recommended firmware shared across Overview, Features, Simulator, and Install.
export const MODS_RECOMMENDED_IDS = RECOMMENDED_PATCH_IDS;

function isValidChangelogIndex(index) {
  return (
    Array.isArray(index?.entries) &&
    index.entries.every(
      (entry) =>
        Array.isArray(entry?.mods) &&
        typeof entry.date === "string" &&
        typeof entry.summary === "string" &&
        typeof entry.source === "string"
    )
  );
}

/**
 * Summarize mod-specific changelog updates by build date (v1) or distribution (v2).
 * Ignores "*" general site entries so unrelated web/tooling tweaks never
 * trigger a false manual-drift warning.
 */
export function summarizeManualBuildChanges({ decoded, changelogIndex } = {}) {
  if ((!decoded?.date && decoded?.version !== 2) || !isValidChangelogIndex(changelogIndex)) return null;
  const { installedMods, providerConsumers, updatesAfterDate, sameDayUpdates, updatesAfterRevision } =
    compareRecipeChangelog({ decoded, changelogIndex });
  const flatten = (entries) => {
    const { groups } = groupUpdates(installedMods, entries, providerConsumers);
    const items = [];
    for (const group of groups) {
      for (const entry of group.entries) {
        const { summary, source } = noteText(entry);
        items.push({
          date: entry.date,
          modTitle: group.title,
          summary,
          source,
        });
      }
    }
    return items;
  };
  const later = flatten(decoded.version === 2 ? updatesAfterRevision : updatesAfterDate);
  const sameDay = flatten(sameDayUpdates);
  if (later.length === 0 && sameDay.length === 0) return null;
  const buildCode = versionCode(decoded);
  return {
    buildCode,
    buildDate: decoded.date,
    ...(decoded.version === 2 ? { revision: decoded.revision } : {}),
    later,
    sameDay,
    decoderHref: `./decoder.html?code=${encodeURIComponent(buildCode)}`,
  };
}

/**
 * Parse features.html URL parameters (`?feature=<id>`, `?mod=<id>`, `#mod-<id>`,
 * `?mods=...`, `?preset=...`, `?code=<BUILD_CODE>`,
 * `?view=features|customize|catalog|manual|pdf`, `#controls-guide`,
 * `?scope=all`, `?download=1`).
 */
export function parseModsPageQuery(search = "", hash = "", options) {
  const params = new URLSearchParams(String(search || ""));
  const rawFeature = (params.get("feature") || "").trim();
  const hashClean = String(hash || "").trim();
  const hashFeature = hashClean.startsWith("#feature-") ? hashClean.slice(9) : "";
  const featureId = resolveFeatureId(rawFeature) || resolveFeatureId(hashFeature);

  const rawMod = canonicalModId((params.get("mod") || "").trim());
  const hashMod = hashClean.startsWith("#mod-") ? canonicalModId(hashClean.slice(5)) : "";
  const modalModId = Object.hasOwn(PATCH_BY_ID, rawMod) ? rawMod
    : Object.hasOwn(PATCH_BY_ID, hashMod) ? hashMod : "";
  const retiredModal = !modalModId ? retiredBuildMods([rawMod, hashMod].filter(Boolean))[0] : null;

  const codes = params.getAll("code");
  const modsParams = params.getAll("mods");
  const presetParams = params.getAll("preset");
  const hasExplicitSelection = codes.length > 0 || modsParams.length > 0 || presetParams.length > 0;

  const rawView = (params.get("view") || "").trim().toLowerCase();
  const requestedView = rawView === "pdf"
    ? "pdf"
    : rawView === "manual" || (!rawView && hashClean === "#controls-guide")
      ? "manual"
      : rawView === "customize" || rawView === "catalog"
        ? "customize"
        : rawView === "features" || featureId
          ? "features"
          : hasExplicitSelection
            ? "customize"
            : "features";
  const rawScope = (params.get("scope") || "").trim().toLowerCase();
  const scope = rawScope === "all" ? "all" : "selected";
  const rawDownload = (params.get("download") || "").trim().toLowerCase();
  const autoDownload =
    requestedView === "pdf" && (rawDownload === "1" || rawDownload === "true" || rawDownload === "pdf");

  if (codes.length > 0) {
    if (codes.length > 1 || modsParams.length > 0 || presetParams.length > 0) {
      const error = "This link has an unknown or ambiguous selection. Choose features or a preset to continue.";
      return {
        featureId,
        modalModId,
        view: "customize",
        scope,
        autoDownload: false,
        selectedIds: new Set(),
        fromCode: null,
        error,
        note: error,
      };
    }
    try {
      const decoded = decodeVersionCode(codeFromQuery(params), options);
      const retired = retiredBuildMods(decoded.modIds);
      if (decoded.version === 1 && retired.length) {
        const guidance = retired.map(mod => mod.retirementReason).filter(Boolean).join(" ");
        throw new Error(`Build code ${decoded.canonicalCode} includes ${retired.map(mod => mod.shortName).join(", ")}.${guidance ? ` ${guidance}` : ""} View the original recipe in My Firmware or choose available features.`);
      }
      const unknownBits = Array.isArray(decoded.unknownBits) ? decoded.unknownBits : [];
      if (unknownBits.length > 0) {
        const error = `Build code ${decoded.canonicalCode} sets unrecognized catalog bit(s) [${unknownBits.join(", ")}] from a newer catalog. Showing recognized features only.`;
        return {
          featureId,
          modalModId,
          view: requestedView,
          scope,
          autoDownload,
          selectedIds: new Set(decoded.modIds),
          fromCode: decoded,
          error,
          note: error,
        };
      }
      const rebuildError = recipeTransferError(decoded, options);
      if (rebuildError) {
        const error = decoded.version === 2 ? rebuildError
          : `Build code ${decoded.canonicalCode} cannot be rebuilt: ${rebuildError} View the original recipe in My Firmware or choose available features.`;
        return {
          featureId,
          modalModId,
          view: "customize",
          scope,
          autoDownload: false,
          selectedIds: new Set(),
          fromCode: null,
          error,
          note: error,
        };
      }
      const note = decoded.custom
        ? `Loaded catalog features from build code ${decoded.canonicalCode} (custom patches aren’t included in links).`
        : "";
      return {
        featureId,
        modalModId,
        view: requestedView,
        scope,
        autoDownload,
        selectedIds: new Set(decoded.modIds),
        fromCode: decoded,
        error: "",
        note,
      };
    } catch (err) {
      const error = err?.message || "Invalid build code in link.";
      return {
        featureId,
        modalModId,
        view: "customize",
        scope,
        autoDownload: false,
        selectedIds: new Set(),
        fromCode: null,
        error,
        note: error,
      };
    }
  }

  const resolved = parseCatalogSelection(search);
  if (resolved?.error) {
    return {
      featureId,
      modalModId,
      view: "customize",
      scope,
      autoDownload: false,
      selectedIds: new Set(),
      fromCode: null,
      error: resolved.error,
      note: resolved.error,
    };
  }
  const retiredModalNote = retiredModal
    ? `${retiredModal.shortName} is no longer offered.${retiredModal.retirementReason ? ` ${retiredModal.retirementReason}` : ""}`
    : "";
  return {
    featureId,
    modalModId,
    view: requestedView,
    scope,
    autoDownload,
    selectedIds: resolved ? resolved.patchIds : new Set(MODS_RECOMMENDED_IDS),
    fromCode: null,
    error: "",
    note: [retiredModalNote, resolved?.note || ""].filter(Boolean).join(" · "),
  };
}

/**
 * Build a shareable features.html URL for a feature, firmware combo, detail modal, Operator Manual tab, or PDF view.
 */
export function buildModsUrl(
  baseHref,
  { featureId = "", modId = "", selectedIds = null, code = "", view = "features", scope = "selected" } = {}
) {
  const url = new URL(baseHref);
  url.search = "";
  url.hash = "";
  const basePath = url.pathname.replace(/\/features\/[^/]+\/?$/, "/features.html");
  if (modId && view !== "pdf") {
    const dir = basePath.endsWith("/features.html")
      ? basePath.slice(0, -"/features.html".length)
      : basePath.replace(/\/[^/]*$/, "");
    url.pathname = `${dir}/features/${encodeURIComponent(modId)}/`;
  } else {
    url.pathname = basePath.endsWith("/features.html") ? basePath : `${basePath.replace(/\/[^/]*$/, "")}/features.html`;
  }
  if (code) {
    url.searchParams.set("code", code);
  } else if (selectedIds !== null) {
    const isRec = isRecommendedSelection(selectedIds);
    if (!isRec || view === "customize" || view === "catalog") {
      url.search = catalogSelectionQuery(selectedIds);
    }
  }
  if (featureId) {
    url.searchParams.set("feature", featureId);
  }
  if (view === "manual" || view === "pdf") {
    url.searchParams.set("view", view);
    if (scope === "all") {
      url.searchParams.set("scope", "all");
    }
  } else if (view === "customize") {
    url.searchParams.set("view", "customize");
  } else if (
    view === "features" &&
    !featureId &&
    (code || url.searchParams.has("mods") || url.searchParams.has("preset"))
  ) {
    url.searchParams.set("view", "features");
  }
  return url.toString();
}

/**
 * Summarize which FT-891 boards a set of mod IDs modifies (ordered MAIN, PANEL, DSP).
 */
export function summarizeSelectedBoards(modIds, catalog = PATCH_CATALOG) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const touched = new Set();
  for (const id of modIds || []) {
    const item = byId.get(id);
    if (!item || !Array.isArray(item.boards)) continue;
    for (const b of item.boards) {
      touched.add(String(b).toUpperCase());
    }
  }
  return ["MAIN", "PANEL", "DSP"].filter((b) => touched.has(b));
}

function buildModShareUrl(baseHref, modId, selectedIds = null, opts = {}) {
  return buildModsUrl(baseHref, { modId, selectedIds, ...opts });
}

function initModsPage() {
  const $ = (id) => document.getElementById(id);
  const initial = parseModsPageQuery(
    globalThis.location?.search || "",
    globalThis.location?.hash || ""
  );
  const attrModId = canonicalModId(document.body?.dataset?.initialMod || "");
  const pathModId = modIdFromPathname(globalThis.location?.pathname || "");
  const initialModalModId =
    initial.modalModId ||
    (Object.hasOwn(PATCH_BY_ID, attrModId) ? attrModId : "") ||
    pathModId;
  const cameFromLegacyModUrl = Boolean(initial.modalModId && !pathModId);

  const state = {
    selectedIds: initial.selectedIds,
    fromCode: initial.fromCode,
    selectionError: initial.error,
    buildChanges: null,
    activeFilter: "all",
    activeTaskFilter: "all",
    featureQuery: "",
    highlightedFeatureId: initial.featureId,
    activeView:
      initial.view === "manual"
        ? "manual"
        : initial.view === "customize"
          ? "customize"
          : "features",
    cheatScope: initial.scope,
    openModId: "",
    lastFocusEl: null,
    lastFocusTarget: null,
  };

  const updateNavRecipes = createNavRecipeUpdater(
    document,
    ["./flash.html", "./simulator.html", "./manual.html"],
    currentDepthPrefix
  );

  function syncDocumentLinkDepth() {
    const prefix = currentDepthPrefix();
    for (const el of document.querySelectorAll(".site-nav a[href], .site-footer a[href], .page-header a[href]")) {
      const raw = el.getAttribute("href");
      if (!raw || (!raw.startsWith("./") && !/^(?:\.\.\/)+/.test(raw))) continue;
      const next = rebaseLocalHref(raw, prefix);
      if (next !== raw) el.setAttribute("href", next);
    }
    for (const img of document.querySelectorAll("img.feature-sweep-img[src]")) {
      const raw = img.getAttribute("src");
      if (!raw || (!raw.startsWith("./") && !/^(?:\.\.\/)+/.test(raw))) continue;
      const next = rebaseLocalHref(raw, prefix);
      if (next !== raw) img.setAttribute("src", next);
    }
  }

  let changelogPromise = null;
  let buildChangesSeq = 0;

  function loadChangelogIndexOnce() {
    if (changelogPromise) return changelogPromise;
    const indexUrl = SITE_ROOT && /^https?:$/i.test(SITE_ROOT.protocol)
      ? new URL("changelog_index.json", SITE_ROOT).href
      : "./changelog_index.json";
    changelogPromise = fetch(indexUrl, { cache: "no-cache" })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((index) => (isValidChangelogIndex(index) ? index : null))
      .catch(() => null);
    return changelogPromise;
  }

  function refreshBuildChanges() {
    const seq = ++buildChangesSeq;
    const decoded = state.fromCode;
    if (!decoded?.date && decoded?.version !== 2) {
      state.buildChanges = null;
      return Promise.resolve(null);
    }
    return loadChangelogIndexOnce().then((index) => {
      if (seq !== buildChangesSeq) return null;
      state.buildChanges = summarizeManualBuildChanges({ decoded, changelogIndex: index });
      renderCheatSheet();
      return state.buildChanges;
    });
  }

  function currentCodeString() {
    return versionCode(state.fromCode);
  }

  function currentPdfHref() {
    const code = state.cheatScope !== "all" ? currentCodeString() : "";
    const url = new URL(
      buildModsUrl(globalThis.location.href, {
        selectedIds: code || state.selectionError ? null : state.selectedIds,
        code,
        view: "pdf",
        scope: state.cheatScope,
      })
    );
    return rebaseLocalHref(`./features.html${url.search}`);
  }

  function currentFullManualHref() {
    const code = currentCodeString();
    if (code) return rebaseLocalHref(`./manual.html?code=${encodeURIComponent(code)}`);
    if (state.selectionError) return "";
    const ordered = canonicalOrderPatchIds([...state.selectedIds], explorer);
    if (isRecommendedSelection(ordered)) return rebaseLocalHref("./manual.html");
    const query = catalogSelectionQuery(ordered);
    return rebaseLocalHref(query ? `./manual.html?${query}` : "./manual.html");
  }

  function updatePdfLinks() {
    const pdfHref = currentPdfHref();
    const blocked = state.selectionError && !state.fromCode && state.cheatScope !== "all";
    for (const id of ["link-top-view-pdf", "link-open-pdf"]) setRecipeHref($(id), blocked ? "" : pdfHref);
    const fullManualHref = currentFullManualHref();
    for (const id of ["link-mods-header-manual", "features-cta-manual", "btn-dock-manual", "link-full-manual"]) {
      setRecipeHref($(id), fullManualHref);
    }
    for (const id of ["btn-copy-manual-link", "btn-download-pdf", "btn-print-cheat"]) $(id).disabled = Boolean(blocked);
  }

  function showSelectionNote(text) {
    $("modal-selection-note").textContent = state.openModId ? text : "";
    for (const id of ["mods-selection-note", "manual-share-status"]) {
      const el = $(id);
      if (!el) continue;
      if (!text) {
        el.textContent = "";
        el.classList.add("hidden");
      } else {
        el.textContent = text;
        el.classList.remove("hidden");
      }
    }
  }

  function showFeatureShareNote(text) {
    const el = $("feature-share-status");
    if (!el) return;
    if (!text) {
      el.textContent = "";
      el.classList.add("hidden");
    } else {
      el.textContent = text;
      el.classList.remove("hidden");
    }
  }

  function syncUrl({ replace = true } = {}) {
    if (state.selectionError || !globalThis.history?.replaceState || !globalThis.location) return;
    const code = currentCodeString();
    const nextUrl = new URL(
      buildModsUrl(globalThis.location.href, {
        featureId: state.activeView === "features" ? state.highlightedFeatureId : "",
        modId: state.openModId,
        selectedIds: code || state.selectionError ? null : state.selectedIds,
        code,
        view: state.activeView,
        scope: state.cheatScope,
      })
    );
    if (nextUrl.href === globalThis.location.href) return;
    const prevPrefix = currentDepthPrefix();
    const nextHref = `${nextUrl.pathname}${nextUrl.search}`;
    if (replace) {
      globalThis.history.replaceState(null, "", nextHref);
    } else {
      globalThis.history.pushState(null, "", nextHref);
    }
    if (currentDepthPrefix() !== prevPrefix) {
      syncDocumentLinkDepth();
      updateSelectionLinksAndDock();
    }
  }

  function updateSelectionLinksAndDock() {
    const blocked = Boolean(state.selectionError);
    const hasCustom = Boolean(state.fromCode?.custom);
    const usingCode = hasCustom || state.fromCode?.version === 2;
    const links = selectionLinks(state.selectedIds, {
      blocked,
      hasCustom,
      code: usingCode ? currentCodeString() : "",
      cleanRecommended: true,
    });
    const ordered = links.complete;
    const isRec = links.isRecommended;
    const flashHref = rebaseLocalHref(links.flash.href);
    const simHref = rebaseLocalHref(links.simulator.href);
    const omitted = links.omitted.length > 0;
    const hasSimulatable = links.simulatable.length > 0;
    const notices = $("mods-supersessions");
    notices.replaceChildren();
    for (const id of ordered) appendSupersession(notices, PATCH_BY_ID[id], blocked || hasCustom ? null : ordered, openModModal);
    const count = ordered.filter(id => !isPlumbingPatch(PATCH_BY_ID[id])).length;
    const label = `${count} ${count === 1 ? "feature" : "features"}`;
    // Navigation carries the complete recipe. Only the labeled action opts
    // in to simulating less than the complete selection.
    updateNavRecipes(links.nav);
    const featInstall = $("features-cta-install");
    const featSim = $("features-cta-sim");
    const flash = $("pack-dock-flash");
    const sim = $("pack-dock-sim");
    setRecipeHref(featInstall, flashHref);
    setRecipeHref(flash, flashHref);
    featInstall.textContent = isRec ? "Install Recommended →" : "Install Custom Build →";
    flash.textContent = isRec ? "Install Recommended →" : blocked ? "Install unavailable" :
      hasCustom ? "Review custom build →" : count ? `Install Custom (${count}) →` : "Restore Stock Firmware →";
    const omittedIds = links.omitted;
    const omittedOnlyScope = omittedIds.length === 1 && omittedIds[0] === "scope";
    const omittedSingleName = omittedIds.length === 1 ? (PATCH_BY_ID[omittedIds[0]]?.shortName || omittedIds[0]) : "";
    const simLabel = blocked ? "Simulator selection unavailable" : hasCustom
      ? hasSimulatable ? "Simulate supported catalog mods only" : "No simulatable catalog mods"
      : omitted
      ? hasSimulatable
        ? omittedOnlyScope ? "Try without Panadapter"
          : omittedSingleName ? `Try without ${omittedSingleName}`
          : "Try simulatable mods only"
        : omittedOnlyScope ? "Panadapter unavailable in simulator"
          : omittedSingleName ? `${omittedSingleName} unavailable in simulator`
          : "Selected mods unavailable in simulator"
      : count ? "Try in Simulator" : "Try Stock in Simulator";
    for (const link of [featSim, sim]) {
      setRecipeHref(link, simHref);
      link.textContent = simLabel;
    }
    $("btn-mods-clear").hidden = !ordered.length && !hasCustom;
    $("btn-pack-copy").hidden = blocked || (!ordered.length && !hasCustom);
    $("filter-selected").textContent = `Selected (${count})`;
    $("cheat-scope-selected").textContent = isRec ? "Recommended Firmware" : `Current Build (${count})`;
    $("btn-view-manual").textContent = "Per-Mod Reference";
    const fullManualHref = currentFullManualHref();
    for (const id of ["link-mods-header-manual", "features-cta-manual", "btn-dock-manual", "link-full-manual"]) {
      setRecipeHref($(id), fullManualHref);
    }
    $("pack-dock-count").textContent = blocked ? "Invalid selection" : isRec
      ? "Recommended firmware"
      : hasCustom ? `Custom build · ${label} + custom patches` : count
        ? `Custom build · ${label}`
        : "Stock Yaesu firmware";
    const boards = summarizeSelectedBoards(ordered).join(" + ");
    $("pack-dock-boards").textContent = blocked ? state.selectionError : hasCustom
      ? "Original custom patch files required for a rebuild."
      : state.selectedIds.has("swr-sweep")
      ? `${boards} · SWR Sweep transmits automatically when started. Bench only.`
      : ordered.length ? `Updates ${boards}` : "Original unmodified firmware";
    updatePdfLinks();
  }

  function toggleMod(modId, enable) {
    const res = togglePatchSelection(state.selectedIds, modId, enable, explorer);
    state.selectedIds = res.nextIds;
    state.selectionError = "";
    state.fromCode = null;
    state.buildChanges = null;
    buildChangesSeq++;
    showSelectionNote(res.notes.join(" · "));
    syncUrl({ replace: true });
    renderAll();
  }

  function syncPreferencesUi() {
    const addonMap = [
      ["pref-addon-waitdefer", "waitdefer"],
      ["pref-addon-atas", "atas-tune"],
      ["pref-addon-scope", "scope"],
      ["pref-addon-sweep", "swr-sweep"],
    ];
    for (const [elId, patchId] of addonMap) {
      const box = $(elId);
      if (box) box.checked = state.selectedIds.has(patchId);
    }
  }

  function buildFeatureCard(feat) {
    const mod = PATCH_BY_ID[feat.modId];
    const card = document.createElement("article");
    card.id = `feature-${feat.id}`;
    const isHighlighted = state.highlightedFeatureId === feat.id;
    card.className = "feature-card" +
      (feat.tier === "lab" ? " is-lab" : feat.tier === "optional" ? " is-optional" : "") +
      (isHighlighted ? " is-highlighted" : "");

    const head = document.createElement("div");
    head.className = "feature-card-head";
    const taskPill = document.createElement("span");
    taskPill.className = "feature-task-pill";
    taskPill.textContent = feat.taskGroup;
    head.appendChild(taskPill);

    const statusPill = document.createElement("span");
    if (feat.tier === "recommended") {
      statusPill.className = "pill pill-cyan";
      statusPill.textContent = "Included";
    } else if (feat.tier === "optional") {
      const enabled = state.selectedIds.has(feat.modId);
      statusPill.className = enabled ? "pill pill-cyan" : "status-badge badge-board";
      statusPill.textContent = enabled ? "Enabled" : "Optional";
    } else {
      statusPill.className = "status-badge badge-cpu";
      statusPill.textContent = "Experimental";
    }
    head.appendChild(statusPill);

    const title = document.createElement("h3");
    title.className = "feature-card-title";
    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.className = "feature-card-title-btn";
    titleBtn.dataset.featureId = feat.id;
    titleBtn.dataset.featureControl = "title-btn";
    titleBtn.textContent = feat.title;
    titleBtn.setAttribute("aria-haspopup", "dialog");
    titleBtn.addEventListener("click", () => openModModal(feat.modId, titleBtn));
    title.appendChild(titleBtn);

    const gesture = document.createElement("code");
    gesture.className = "feature-gesture";
    gesture.textContent = feat.gesture;

    const summary = document.createElement("p");
    summary.className = "feature-summary";
    summary.textContent = feat.summary;

    const howTo = document.createElement("p");
    howTo.className = "feature-howto small muted";
    howTo.textContent = feat.howTo;

    card.append(head, title, gesture, summary, howTo);

    if (feat.modId === "swr-sweep") {
      const img = document.createElement("img");
      img.className = "feature-sweep-img";
      img.src = rebaseLocalHref("./swr-sweep.svg");
      img.width = 320;
      img.height = 112;
      img.alt = "Example SWR trace: minimum 1.2 at 14.130 MHz, cursor 1.9 at 14.200 MHz";
      card.appendChild(img);
    }

    const actions = document.createElement("div");
    actions.className = "feature-card-actions";

    const detailsBtn = document.createElement("button");
    detailsBtn.type = "button";
    detailsBtn.className = "btn btn-secondary btn-sm";
    detailsBtn.dataset.featureId = feat.id;
    detailsBtn.dataset.featureControl = "details-btn";
    detailsBtn.textContent = hasModAudioDemo(feat.modId) ? "Listen & Details →" : "Details & LCD →";
    detailsBtn.setAttribute("aria-haspopup", "dialog");
    detailsBtn.addEventListener("click", () => openModModal(feat.modId, detailsBtn));
    actions.appendChild(detailsBtn);

    if (feat.tier === "optional") {
      const enabled = state.selectedIds.has(feat.modId);
      const optBtn = document.createElement("button");
      optBtn.type = "button";
      optBtn.className = enabled ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm";
      optBtn.textContent = enabled ? "Remove from build" : "Add to build";
      optBtn.addEventListener("click", () => toggleMod(feat.modId, !enabled));
      actions.appendChild(optBtn);
    } else if (mod?.simulatable) {
      const demoQ = mod.demoId ? `&demo=${encodeURIComponent(mod.demoId)}` : "";
      const simLink = document.createElement("a");
      simLink.className = "btn btn-ghost btn-sm";
      simLink.href = rebaseLocalHref(`./simulator.html?${catalogSelectionQuery([feat.modId])}${demoQ}`);
      simLink.textContent = "Try in Simulator →";
      actions.appendChild(simLink);
    }

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "btn btn-ghost btn-sm";
    shareBtn.textContent = "Copy link";
    shareBtn.addEventListener("click", async () => {
      state.highlightedFeatureId = feat.id;
      const shareUrl = buildModsUrl(globalThis.location.href, {
        featureId: feat.id,
        view: "features",
      });
      syncUrl({ replace: true });
      renderFeatures();
      try {
        await navigator.clipboard.writeText(shareUrl);
        showFeatureShareNote(`Copied link for “${feat.title}”: ${shareUrl}`);
      } catch {
        showFeatureShareNote(shareUrl);
      }
    });
    actions.appendChild(shareBtn);

    card.appendChild(actions);
    return card;
  }

  function renderFeatures() {
    const host = $("features-grid");
    if (!host) return;
    host.replaceChildren();

    const matches = searchFeatures(state.featureQuery, { taskGroup: state.activeTaskFilter });
    if (matches.length === 0) {
      const empty = document.createElement("div");
      empty.className = "panel small muted";
      empty.textContent = `No capabilities matched “${state.featureQuery}”. Try searching for USB, power, CW, FT8, filters, voltage, or SWR.`;
      host.appendChild(empty);
      return;
    }

    const tiers = [
      {
        id: "recommended",
        title: "Included in Recommended Firmware",
        sub: "Installed out of the box — no configuration required before flashing.",
      },
      {
        id: "optional",
        title: "Optional Customizations",
        sub: "Click “Add to build” on any card below, or open Customize to adjust all preferences.",
      },
      {
        id: "lab",
        title: "Coming Soon & Labs",
        sub: "Experimental features are separate from the recommended build.",
      },
    ];

    const isFiltered = Boolean(state.featureQuery.trim()) || state.activeTaskFilter !== "all";

    for (const tier of tiers) {
      const tierItems = matches.filter((f) => f.tier === tier.id);
      if (tierItems.length === 0) continue;

      const section = document.createElement("section");
      section.className = `feature-tier feature-tier-${tier.id}`;
      section.setAttribute("aria-label", tier.title);

      const head = document.createElement("div");
      head.className = "feature-tier-head";
      const h2 = document.createElement("h2");
      h2.className = "feature-tier-title";
      h2.textContent = tier.title;
      const sub = document.createElement("p");
      sub.className = "small muted";
      sub.textContent = tier.sub;
      head.append(h2, sub);
      section.appendChild(head);

      if (tier.id === "recommended" && !isFiltered) {
        const groupOrder = [
          ...FEATURE_TASK_ORDER,
          ...new Set(tierItems.map((f) => f.taskGroup).filter((g) => !FEATURE_TASK_ORDER.includes(g))),
        ];
        for (const group of groupOrder) {
          const groupItems = tierItems.filter((f) => f.taskGroup === group);
          if (!groupItems.length) continue;

          const subGroup = document.createElement("div");
          subGroup.className = "catalog-group";
          const gHead = document.createElement("div");
          gHead.className = "catalog-group-head";
          const gTitle = document.createElement("h3");
          gTitle.className = "catalog-group-title";
          gTitle.textContent = group;
          const gRule = document.createElement("span");
          gRule.className = "catalog-group-rule";
          gRule.setAttribute("aria-hidden", "true");
          gHead.append(gTitle, gRule);

          const grid = document.createElement("div");
          grid.className = "feature-card-grid";
          for (const feat of groupItems) grid.appendChild(buildFeatureCard(feat));

          subGroup.append(gHead, grid);
          section.appendChild(subGroup);
        }
      } else {
        const grid = document.createElement("div");
        grid.className = "feature-card-grid";
        for (const feat of tierItems) grid.appendChild(buildFeatureCard(feat));
        section.appendChild(grid);
      }

      host.appendChild(section);
    }
  }

  function buildModCard(p) {
    const inPack = state.selectedIds.has(p.id);
    const card = document.createElement("article");
    card.id = `mod-${p.id}`;
    card.className = inPack ? "mod-card is-in-pack" : "mod-card";
    const title = document.createElement("h3");
    title.textContent = p.name;
    const summary = document.createElement("p");
    summary.textContent = p.summary;
    const badgeParts = [];
    if (needsEvidenceBadge(p)) badgeParts.push(p.statusLabel);
    if (p.supersededBy) badgeParts.push("Superseded");
    if (badgeParts.length) {
      const status = document.createElement("span");
      status.className = "mod-evidence";
      status.textContent = badgeParts.join(" · ");
      if (needsEvidenceBadge(p)) status.title = evidenceDefinition(p.status).summary;
      card.append(status, title, summary);
    } else {
      card.append(title, summary);
    }

    const notes = [];
    for (const id of p.requires) {
      if (!state.selectedIds.has(id) && !isPlumbingPatch(PATCH_BY_ID[id])) {
        notes.push(`Also selects ${PATCH_BY_ID[id].shortName}`);
      }
    }
    for (const id of visibleConflicts(p, state.selectedIds)) {
      notes.push(`${state.selectedIds.has(id) ? "Replaces" : "Incompatible with"} ${PATCH_BY_ID[id].shortName}`);
    }
    if (inPack) {
      const dependents = PATCH_CATALOG.filter(other => state.selectedIds.has(other.id) && other.requires.includes(p.id));
      if (dependents.length) notes.push(`Removing also clears ${dependents.map(other => other.shortName).join(", ")}`);
    }
    if (notes.length) {
      const note = document.createElement("span");
      note.className = "small muted";
      note.textContent = notes.join(" · ");
      card.appendChild(note);
    }
    if (p.hardwareWarning) {
      const warning = document.createElement("div");
      warning.className = "mod-hw-warn small";
      warning.textContent = p.hardwareWarning;
      card.appendChild(warning);
    }

    const packLabel = document.createElement("label");
    packLabel.className = "mod-pack-toggle" + (inPack ? " is-checked" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = inPack;
    cb.dataset.modId = p.id;
    cb.dataset.modControl = "pack-checkbox";
    cb.setAttribute("aria-label", `Select ${p.name}`);
    cb.addEventListener("change", (ev) => {
      toggleMod(p.id, Boolean(ev.target.checked));
    });
    const packText = document.createElement("span");
    packText.textContent = inPack ? "Selected" : "Select";
    packLabel.append(cb, packText);

    const footer = document.createElement("div");
    footer.className = "mod-footer";
    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "mod-preview-btn";
    previewBtn.dataset.modId = p.id;
    previewBtn.dataset.modControl = "preview-btn";
    previewBtn.textContent = hasModAudioDemo(p.id) ? "Listen & Details →" : "Details →";
    previewBtn.setAttribute("aria-label", `Details for ${p.name}`);
    previewBtn.setAttribute("aria-haspopup", "dialog");
    previewBtn.addEventListener("click", () => openModModal(p.id, previewBtn));
    footer.append(previewBtn, packLabel);
    card.appendChild(footer);
    return card;
  }

  function describeFocusTarget(el) {
    if (!el || !el.dataset) return null;
    if (el.dataset.featureId && el.dataset.featureControl) {
      return { scope: "features", featureId: el.dataset.featureId, control: el.dataset.featureControl };
    }
    if (el.dataset.modId && el.dataset.modControl) {
      return { scope: "catalog", modId: el.dataset.modId, control: el.dataset.modControl };
    }
    if (el.dataset.cheatTitleModId) {
      return {
        scope: "cheat-title",
        modId: el.dataset.cheatTitleModId,
      };
    }
    if (el.dataset.cheatModId) {
      return {
        scope: "cheat",
        modId: el.dataset.cheatModId,
        key: el.dataset.cheatEntryKey || "",
      };
    }
    return null;
  }

  function resolveFocusTarget(desc) {
    if (!desc) return null;
    if (desc.scope === "features") {
      const host = $("features-grid");
      if (!host) return null;
      const controls = Array.from(host.querySelectorAll("[data-feature-id][data-feature-control]"));
      const exact = controls.find(
        (el) => el.dataset.featureId === desc.featureId && el.dataset.featureControl === desc.control
      );
      if (exact) return exact;
      const sameFeature = controls.find((el) => el.dataset.featureId === desc.featureId);
      if (sameFeature) return sameFeature;
      return controls[0] || document.querySelector("#feature-task-filters .filter-pill.active");
    }
    if (desc.scope === "catalog") {
      const host = $("catalog-grid");
      if (!host) return null;
      const controls = Array.from(host.querySelectorAll("[data-mod-id][data-mod-control]"));
      const exact = controls.find(
        (el) => el.dataset.modId === desc.modId && el.dataset.modControl === desc.control
      );
      if (exact) return exact;
      const sameMod = controls.find((el) => el.dataset.modId === desc.modId);
      if (sameMod) return sameMod;
      return controls[0] || document.querySelector("#catalog-filters .filter-pill.active");
    }
    if (desc.scope === "cheat-title") {
      const host = $("cheat-sheet-host");
      if (host) {
        const titles = Array.from(host.querySelectorAll("[data-cheat-title-mod-id]"));
        const match = titles.find((el) => el.dataset.cheatTitleModId === desc.modId);
        if (match) return match;
      }
      return resolveFocusTarget({ scope: "cheat", modId: desc.modId, key: "" });
    }
    if (desc.scope === "cheat") {
      const host = $("cheat-sheet-host");
      if (host) {
        const tags = Array.from(host.querySelectorAll("[data-cheat-mod-id]"));
        const exact = tags.find(
          (el) =>
            el.dataset.cheatModId === desc.modId &&
            (!desc.key || el.dataset.cheatEntryKey === desc.key)
        );
        if (exact) return exact;
        const sameMod = tags.find((el) => el.dataset.cheatModId === desc.modId);
        if (sameMod) return sameMod;
      }
      return (
        resolveFocusTarget({ scope: "catalog", modId: desc.modId, control: "preview-btn" }) ||
        $("cheat-scope-selected")
      );
    }
    return null;
  }

  function renderCatalog() {
    const host = $("catalog-grid");
    if (!host) return;
    const activeEl = document.activeElement;
    const savedCatalogFocus =
      !state.openModId && activeEl && host.contains(activeEl)
        ? describeFocusTarget(activeEl)
        : null;
    host.replaceChildren();

    const filter = state.activeFilter;
    const items = catalogChoices(state.selectedIds, explorer).filter((p) => {
      if (isPlumbingPatch(p)) return false;
      if (filter === "all") return true;
      if (filter === "selected") return state.selectedIds.has(p.id);
      return p.category === filter;
    });

    if (items.length === 0) {
      host.className = "catalog-grid";
      const empty = document.createElement("div");
      empty.className = "panel small muted";
      empty.textContent =
        "Reset to Recommended or enable individual features under All Features.";
      host.appendChild(empty);
      if (savedCatalogFocus) {
        const fallback = document.querySelector("#catalog-filters .filter-pill.active");
        fallback?.focus?.({ preventScroll: true });
      }
      return;
    }

    const grouped = filter === "all" || filter === "selected";
    if (grouped) {
      host.className = "catalog-groups";
      for (const group of groupCatalogByCategory(items)) {
        const section = document.createElement("section");
        section.className = "catalog-group";
        section.setAttribute("aria-label", group.category);

        const head = document.createElement("div");
        head.className = "catalog-group-head";

        const heading = document.createElement("h2");
        heading.className = "catalog-group-title";
        heading.textContent = group.category;

        const count = document.createElement("span");
        count.className = "catalog-group-count";
        const inPackCount = group.items.filter((m) => state.selectedIds.has(m.id)).length;
        count.textContent =
          inPackCount > 0
            ? `${inPackCount}/${group.items.length} selected`
            : `${group.items.length} ${group.items.length === 1 ? "mod" : "mods"}`;

        const rule = document.createElement("span");
        rule.className = "catalog-group-rule";
        rule.setAttribute("aria-hidden", "true");

        head.append(heading, count, rule);

        const grid = document.createElement("div");
        grid.className = "catalog-grid";
        for (const p of group.items) {
          grid.appendChild(buildModCard(p));
        }

        section.append(head, grid);
        host.appendChild(section);
      }
    } else {
      host.className = "catalog-grid";
      for (const p of items) {
        host.appendChild(buildModCard(p));
      }
    }

    if (savedCatalogFocus) {
      const replacement = resolveFocusTarget(savedCatalogFocus);
      replacement?.focus?.({ preventScroll: true });
    }
  }

  function currentManualMeta(scopeIds) {
    const ordered = canonicalOrderPatchIds(scopeIds || [], { includeNonSimulatable: true });
    const usingCode = Boolean(state.fromCode && state.cheatScope !== "all");
    const hasCustom = Boolean(usingCode && state.fromCode?.custom);
    const unknownBits =
      usingCode && Array.isArray(state.fromCode?.unknownBits) ? state.fromCode.unknownBits : [];
    const hasUnknown = unknownBits.length > 0;
    const isPartial = hasCustom || hasUnknown;
    const date = usingCode ? state.fromCode.date || "" : todayIsoLocal();
    const boards = summarizeSelectedBoards(ordered);
    let buildCode = "";
    if (usingCode && state.fromCode.canonicalCode) {
      buildCode = state.fromCode.canonicalCode;
    } else if (ordered.length > 0 && state.cheatScope !== "all") {
      try {
        buildCode = encodeBuildCode({ date, modIds: ordered, custom: false }).code;
      } catch {
        buildCode = "";
      }
    }
    const shareUrl = buildModsUrl(globalThis.location.href, {
      selectedIds: usingCode || state.selectionError ? null : state.selectedIds,
      code: usingCode ? currentCodeString() : "",
      view: "manual",
      scope: state.cheatScope,
    });
    return {
      ordered,
      date,
      buildCode,
      boards,
      shareUrl,
      hasCustom,
      unknownBits,
      hasUnknown,
      isPartial,
      isStock: ordered.length === 0 && !isPartial,
    };
  }

  function generateCurrentManualPdf(buildChangesOverride = undefined) {
    const scopeIds = state.cheatScope === "all"
      ? getAllCatalogModIds(state.selectedIds)
      : Array.from(state.selectedIds);
    const meta = currentManualMeta(scopeIds);
    const activeBuildChanges =
      state.cheatScope === "all"
        ? null
        : buildChangesOverride !== undefined
          ? buildChangesOverride
          : state.buildChanges;
    const pdfBytes = buildOperatorManualPdf(meta.ordered, {
      buildCode: meta.buildCode,
      buildDate: meta.date,
      shareUrl: meta.shareUrl,
      bundleKind: "selection",
      customPatchesIncluded: meta.hasCustom,
      unknownBits: meta.unknownBits,
      buildChanges: activeBuildChanges,
    });
    const filename = manualPdfFilename({
      buildCode: meta.buildCode,
      buildDate: meta.date,
      isStock: meta.isStock,
    });
    return { pdfBytes, filename, meta };
  }

  async function downloadCurrentManualPdf() {
    let changes = state.cheatScope === "all" ? null : state.buildChanges;
    if (state.cheatScope !== "all" && state.fromCode && !changes) {
      const index = await loadChangelogIndexOnce();
      changes = summarizeManualBuildChanges({ decoded: state.fromCode, changelogIndex: index });
    }
    const { pdfBytes, filename } = generateCurrentManualPdf(changes);
    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function renderCheatSheet() {
    const host = $("cheat-sheet-host");
    host.replaceChildren();

    const scopeIds = state.cheatScope === "all"
      ? getAllCatalogModIds(state.selectedIds) : Array.from(state.selectedIds);

    for (const sc of ["selected", "all"]) {
      const btn = $(`cheat-scope-${sc}`);
      const active = state.cheatScope === sc;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    if (state.selectionError && !state.fromCode && state.cheatScope !== "all") {
      $("cheat-sheet-heading").textContent = "Per-Mod Reference unavailable";
      $("cheat-sheet-sub").textContent = state.selectionError;
      return;
    }

    const sheet = buildOperatorCheatSheet(scopeIds);
    const meta = currentManualMeta(sheet.modIds);
    const boards = meta.boards;
    const partialTag =
      meta.hasUnknown && meta.hasCustom
        ? " + Custom + Unknown"
        : meta.hasUnknown
          ? " + Unknown Bits"
          : meta.hasCustom
            ? " + Custom"
            : "";
    const isRecBuild = state.cheatScope !== "all" && isRecommendedSelection(sheet.modIds) && !meta.isPartial;
    const visibleSheetMods = sheet.modIds.filter((id) => !isPlumbingPatch(PATCH_BY_ID[id]));
    $("cheat-sheet-heading").textContent =
      state.cheatScope === "all"
        ? `Complete Per-Mod Reference (${visibleSheetMods.length} Features)`
        : isRecBuild
          ? "FT-891 Open Firmware — Per-Mod Reference"
          : sheet.modIds.length > 0
            ? `Custom Per-Mod Reference (${visibleSheetMods.length} ${visibleSheetMods.length === 1 ? "Feature" : "Features"}${partialTag})`
            : meta.isPartial
              ? `FT-891 Per-Mod Reference (${meta.hasUnknown ? "Unrecognized Bits" : "Custom Patches"} · ${meta.buildCode})`
              : "FT-891 Per-Mod Reference (Stock Firmware)";

    const partialReasons = [];
    if (meta.hasCustom) partialReasons.push("custom patches");
    if (meta.hasUnknown) partialReasons.push(`unrecognized catalog bit(s) [${meta.unknownBits.join(", ")}]`);
    $("cheat-sheet-sub").textContent =
      state.cheatScope === "all"
        ? "Reference guide for every feature in the catalog (includes mutually exclusive alternatives)."
        : isRecBuild
          ? `Recommended firmware reference · Expected Menu 18-01 code: ${meta.buildCode || "—"} · Boards: ${boards.join(" + ")}.`
          : sheet.modIds.length > 0
            ? `Tailored reference for ${visibleSheetMods.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}` +
              (partialReasons.length ? ` (+ ${partialReasons.join(" and ")} not documented here)` : "") +
              (boards.length > 0 ? ` · Boards: ${boards.join(" + ")}.` : ".")
            : meta.isPartial
              ? `This build code includes ${partialReasons.join(" and ")} with no recognized catalog features. Controls or menus may differ from stock firmware.`
              : "Stock Yaesu FT-891 controls, menus, and displays.";

    if (sheet.modIds.length === 0) {
      const empty = document.createElement("div");
      empty.className = "panel small muted";
      empty.textContent = meta.isPartial
        ? `This build code includes ${partialReasons.join(" and ")} not documented in this catalog manual. Check your local files, manifest, or a newer version of the site.`
        : "Select mods above (or click Recommended) to generate your custom FT-891 operator manual.";
      host.appendChild(empty);
      return;
    }

    // Print-only Cover Page (replaces blank Page 1 when printing directly from browser)
    const printCover = document.createElement("section");
    printCover.className = "manual-print-cover";
    printCover.setAttribute("aria-label", "Printed operator manual cover page");
    const coverBrand = document.createElement("div");
    coverBrand.className = "manual-cover-brand mono";
    coverBrand.textContent = "FT-891 OPEN FIRMWARE · ft891.n1rwj.com";
    const coverTitle = document.createElement("h2");
    coverTitle.className = "manual-cover-title";
    coverTitle.textContent = "FT-891 Custom Operator Manual";
    const coverLead = document.createElement("p");
    coverLead.className = "manual-cover-lead";
    coverLead.textContent =
      "Personalized front-panel controls, setup steps, and quick reference tailored to your firmware pack.";
    const coverMeta = document.createElement("dl");
    coverMeta.className = "manual-cover-meta";
    for (const [k, v] of [
      ["Date", meta.date || "Unspecified"],
      ["Expected Menu 18-01 Code", meta.buildCode || (state.cheatScope === "all" ? "Catalog reference" : "Stock V01-10")],
      ["Included Mods", `${sheet.modIds.length} ${sheet.modIds.length === 1 ? "mod" : "mods"}`],
      ["Boards Touched", boards.length ? boards.join(" + ") : "Stock"],
    ]) {
      const pair = document.createElement("div");
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.className = k.includes("Code") ? "mono" : "";
      dd.textContent = v;
      pair.append(dt, dd);
      coverMeta.appendChild(pair);
    }
    const coverTocTitle = document.createElement("h3");
    coverTocTitle.className = "manual-cover-toc-title";
    coverTocTitle.textContent = "Included Mods";
    const coverToc = document.createElement("ol");
    coverToc.className = "manual-cover-toc";
    for (const id of sheet.modIds) {
      const m = PATCH_BY_ID[id];
      if (!m) continue;
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = m.name;
      const desc = document.createElement("span");
      desc.textContent = ` — ${m.summary}`;
      li.append(strong, desc);
      coverToc.appendChild(li);
    }
    const coverLegend = document.createElement("div");
    coverLegend.className = "manual-cover-legend small";
    const holdTimeCover = sheet.modIds.includes("key-bus") ? "~2 s" : "~1 s";
    coverLegend.textContent =
      `Quick-Start Legend: Tap [F] for F-LIST · Hold [F] (${holdTimeCover}) for numbered Menu · ` +
      "Diagram colors: Amber = hold modifier, Blue = tap, push or turn · Check Menu 18-01 MAIN or CAT VS; to verify installed code.";
    printCover.append(coverBrand, coverTitle, coverLead, coverMeta, coverTocTitle, coverToc, coverLegend);
    host.appendChild(printCover);

    // Current instructions may differ from the build identified by the code.
    if (state.cheatScope !== "all" && state.buildChanges) {
      const bc = state.buildChanges;
      const notice = document.createElement("section");
      notice.className = "manual-version-notice";
      notice.setAttribute("aria-label", bc.revision ? "Build distribution notice" : "Build-date notice");
      const buildPoint = bc.revision ? `distribution ${bc.revision}` : bc.buildDate;

      const heading = document.createElement("strong");
      heading.className = "manual-version-notice-title";
      heading.textContent =
        bc.later.length > 0
          ? `Current manual · ${bc.later.length} ${bc.later.length === 1 ? "update" : "updates"} to these mods since ${buildPoint}` +
            (bc.sameDay.length > 0 ? ` (+ ${bc.sameDay.length} on ${bc.buildDate})` : "")
          : `Current manual · ${bc.sameDay.length} ${bc.sameDay.length === 1 ? "update" : "updates"} to these mods on ${bc.buildDate}`;

      const lead = document.createElement("p");
      lead.className = "small";
      lead.append(
        document.createTextNode(
          bc.later.length > 0
            ? `This manual reflects current firmware. Your build (${bc.buildCode}, ${buildPoint}) may differ — check OPERATOR_MANUAL.pdf in your backup ZIP for exact build-time instructions, or `
            : `This manual reflects current firmware. Build code ${bc.buildCode} (${bc.buildDate}) doesn’t indicate whether same-day changes were included — check OPERATOR_MANUAL.pdf in your backup ZIP or `
        )
      );
      const decLink = document.createElement("a");
      decLink.href = rebaseLocalHref(bc.decoderHref);
      decLink.textContent = "review changes in Version Decoder →";
      lead.append(decLink, document.createTextNode("."));

      notice.append(heading, lead);

      const items = bc.later.length > 0 ? bc.later : bc.sameDay;
      const details = document.createElement("details");
      details.className = "manual-version-details";
      if (bc.later.length > 0 && bc.later.length <= 5) details.open = true;
      const summary = document.createElement("summary");
      summary.className = "small";
      summary.textContent =
        bc.later.length > 0
          ? `Changes after ${buildPoint} (${bc.later.length})`
          : `Changes on ${bc.buildDate} (${bc.sameDay.length})`;
      const list = document.createElement("ul");
      list.className = "manual-version-list small";
      for (const item of items) {
        const li = document.createElement("li");
        const modStrong = document.createElement("strong");
        modStrong.textContent = `${item.modTitle}: `;
        const metaSpan = document.createElement("span");
        metaSpan.className = "muted";
        metaSpan.textContent = ` (${item.date} · ${item.source})`;
        li.append(modStrong, document.createTextNode(item.summary), metaSpan);
        list.appendChild(li);
      }
      details.append(summary, list);
      notice.appendChild(details);
      host.appendChild(notice);
    }

    if (sheet.warnings.length > 0) {
      const warnBox = document.createElement("div");
      warnBox.className = "cheat-warnings";
      const warnTitle = document.createElement("strong");
      warnTitle.textContent = "Safety & Hardware Notices";
      warnBox.appendChild(warnTitle);
      const ul = document.createElement("ul");
      for (const w of sheet.warnings) {
        const li = document.createElement("li");
        const b = document.createElement("strong");
        b.textContent = `${w.modName}: `;
        li.append(b, document.createTextNode(w.text));
        ul.appendChild(li);
      }
      warnBox.appendChild(ul);
      host.appendChild(warnBox);
    }

    // First 5 Minutes Quick-Start Card (adapts to the active firmware selection)
    const quickSteps = [];
    if (sheet.modIds.includes("voltmeter") || meta.buildCode) {
      quickSteps.push([
        "Check your install & supply voltage",
        `Look at the upper right for live DC voltage (e.g. 13.8 V), or hold [F] (${sheet.modIds.includes("key-bus") ? "~2 s" : "~1 s"}) → Menu 18-01 MAIN to confirm your build code.`,
      ]);
    }
    const hasBandUpDown = sheet.modIds.includes("bandupdown");
    const hasModsModeTool =
      sheet.modIds.includes("mode-select") &&
      MODS_PAGE_PROVIDERS.some((id) => sheet.modIds.includes(id));
    if (sheet.modIds.includes("mode-select")) {
      quickSteps.push([
        hasBandUpDown ? "Choose USB or LSB in MODE SELECT" : "Faster BAND / MODE SELECT & per-band USB/LSB",
        hasBandUpDown
          ? hasModsModeTool
            ? "Band Up/Down v3.0 suppresses long-press [BAND]; open MODS → MODE (or a bound MODE hotkey) and choose SSB. Turn the VFO dial (4× faster: 16 counts/cell vs. stock 64) or MULTI. From AUTO turn left for LSB or right for USB, then click MULTI (F or PTT cancels). Lists stay open (no 0.5 s auto-select); saves per band and VFO and restores Menu 11-07 to AUTO."
            : "Band Up/Down v3.0 suppresses long-press [BAND] without a MODS page; switch modes over CAT with MD0<mode>; (e.g. MD01; LSB, MD02; USB), or add a MODS tool (e.g. Profiles or Quick Tune) to launch Mode & Sideband Select from MODS → MODE."
          : "Both BAND SELECT (tap BAND) and MODE SELECT (hold BAND) scroll 4× faster on the VFO dial (16 counts/cell vs. stock 64) and no longer auto-select after 0.5 s — turn VFO or MULTI, then click MULTI or press BAND to confirm (F or PTT cancels). In MODE SELECT → SSB, turn left for LSB or right for USB (saved per band and VFO with Menu 11-07 restored to AUTO).",
      ]);
    }
    if (sheet.modIds.includes("menu-favorites")) {
      quickSteps.push([
        "Use Hold [F] favorites for shared RX controls",
        "Hold [F] + tap [A] for DNR, [F] + [B] for IPO, or [F] + [C] for filter WDH (rebind to Menu 04-01, 11-07, 16-01–16-06, or MODS → PWR for live MULTI editing).",
      ]);
    }
    if (sheet.modIds.includes("softkey-pages")) {
      const clarNote = sheet.modIds.includes("clar-xit")
        ? "Tap [CLAR] for saved RIT/XIT, or hold [CLAR] (~1 s) for temporary XIT / RX ↔ TX toggle without changing Menu 05-18."
        : "Plain [CLAR] stays RIT/XIT.";
      quickSteps.push([
        "Use per-mode Page 1 and universal Page 2 soft keys",
        `Change modes (SSB, CW, DATA, FM/AM) for per-mode [A]/[B]/[C] keys on P1, or hold [F] + tap [CLAR] to flip to universal P2 (15 plain shortcuts total). ${clarNote}`,
      ]);
    } else if (sheet.modIds.includes("modekeys")) {
      quickSteps.push([
        "Set your per-mode soft keys",
        "Switch between SSB, CW, DATA, and FM — each mode remembers its own [A]/[B]/[C] assignments automatically.",
      ]);
    }
    if (sheet.modIds.includes("clar-xit") && !sheet.modIds.includes("softkey-pages")) {
      quickSteps.push([
        "One-button XIT with [CLAR]",
        "Tap [CLAR] (on release) for your saved Menu 05-18 mode or OFF; hold [CLAR] (~1 s) from OFF for temporary TX (XIT) or while ON to toggle RX ↔ TX without modifying Menu 05-18.",
      ]);
    }
    if (sheet.modIds.includes("band-key") || sheet.modIds.includes("bandupdown") || sheet.modIds.includes("shift-multi")) {
      const bandNote = sheet.modIds.includes("band-key")
        ? "Tap [BAND] for Band Select (PICKER, default). Choose UP-DN in Menu 19-05 for [BAND] up and [FAST]+[BAND] down. Hold [BAND] for MODE SELECT in either mode."
        : hasBandUpDown
          ? hasModsModeTool
            ? "Tap [BAND] up or [FAST]+[BAND] down on release ([BAND]+[A/B] or [V/M] skips stepping for EQ chords; open MODS → MODE or use CAT MD0<mode>; to switch modes)."
            : "Tap [BAND] up or [FAST]+[BAND] down on release ([BAND]+[A/B] or [V/M] skips stepping for EQ chords; use CAT MD0<mode>; such as MD02; for USB, or add Mode & Sideband Select + a MODS tool for MODS → MODE)."
          : "Tap [BAND] for Band Select or hold it for MODE SELECT.";
      quickSteps.push([
        "Band selection & Shift MULTI",
        `${bandNote} Hold [F] + turn MULTI on RX for Dynamic TX Power (AUTO: label + W suffix) or your assigned setting; releasing [F] dismisses the popup immediately.`,
      ]);
    }
    if (sheet.modIds.includes("smart-quick-dial") || sheet.modIds.includes("vfo-dial-steps")) {
      const tuningParts = [];
      if (sheet.modIds.includes("smart-quick-dial")) {
        tuningParts.push("Push MULTI once on VFO for sticky Smart Quick Dial (pick AUTO in Menu 14-01 for 500 Hz CW/DATA and 1 kHz SSB) while fine-tuning with Main VFO.");
      }
      if (sheet.modIds.includes("vfo-dial-steps")) {
        tuningParts.push("Menu 14-02, 14-03, and 14-05 add 50Hz, 100Hz, and 10Hz/1kHz options (500 Hz or 1 kHz grid-snapped with [FAST]) while capping Clarifier at ≤ 10 Hz.");
      }
      quickSteps.push(["Two-knob tuning & extended VFO dial steps", tuningParts.join(" ")]);
    }
    if (sheet.modIds.includes("profiles") || sheet.modIds.includes("quick-tune") || sheet.modIds.includes("dynamic-power")) {
      quickSteps.push([
        "Open MODS for Power, Profiles & Quick Tune",
        "Tap [F] to the MODS page, then turn MULTI to PWR (active TX band/mode power), PROFL (4 saved setups), or QTUNE (requests a CW carrier immediately; check 19-11 and 19-12 first, defaults 5 W and AUTO).",
      ]);
    }
    if (sheet.modIds.includes("voice-memory-repeat")) {
      quickSteps.push([
        "Repeat SSB voice CQ with CH1–CH5 or FH-2 1–5",
        "With F-LIST PB on (USB/LSB simplex), tap CH1–CH5 on [A]/[B]/[C] or FH-2 keypad 1–5 for stock one-shot, or long-hold (~1 s) to repeat using Menu 19-18 delay (default 5s) and Menu 19-19 repeats (default INF, or 1–10) with a live top-right PLAY countdown; any front-panel/FH-2 key or knob cancels cleanly.",
      ]);
    }
    if (sheet.modIds.includes("scope-auto-level")) {
      quickSteps.push([
        "Auto-level LCD band scope ([C] → AUT)",
        "Open the built-in Band Scope: AUT defaults ON (inverted [C]) to track each sweep’s noise floor automatically; tap [C] to compare LV1, LV2, LV3, and AUT instantly on a frozen trace.",
      ]);
    }
    if (sheet.modIds.includes("swr-tone")) {
      quickSteps.push([
        "Optional SWR Audio Tone (Menu 19-02 / CAT EX1902)",
        "Toggle ON/OFF in Menu 19-02 SWR TONE (default OFF; Menu 05-04 volume) for the falling-pitch SWR audio cue during Quick Tune and SWR Sweep. Verify zero TX modulation leakage on a dummy load before on-air use.",
      ]);
    }
    if (sheet.modIds.includes("band-badge")) {
      quickSteps.push([
        "Momentary Band Badge on band changes",
        "Change bands via stock BAND SELECT, [BAND] / [FAST]+[BAND], VFO boundary tuning, or CAT to see the active meter band (160M, 80M–10M, 6M, MW, GEN) in a centered top-center toast for ~2 seconds.",
      ]);
    }
    if (sheet.modIds.includes("eco-dim")) {
      quickSteps.push([
        "Eco Backlight Dimming (Menu 19-04 / CAT EX1904)",
        "Set an inactivity timeout (OFF, 15 SEC, 30 SEC, 60 SEC, 3 MIN; defaults OFF) in Menu 19-04 ECO DIM, or lower Menus 02-02–02-04 manually to 00.",
      ]);
    }
    if (sheet.menuBusItems && sheet.menuBusItems.length > 0) {
      const first = sheet.menuBusItems[0].menu;
      const last = sheet.menuBusItems[sheet.menuBusItems.length - 1].menu;
      const range = first === last ? first : `${first}–${last}`;
      quickSteps.push([
        `Tune mod settings in Menu Group 19 (MODS · ${range})`,
        `Hold [F] (~2 s) and scroll past 18-03 into Group 19 MODS (${sheet.menuBusItems.length} setting${sheet.menuBusItems.length === 1 ? "" : "s"} in this build) to customize installed mod behavior directly on the radio or via CAT EX19XX.`,
      ]);
    }
    if (quickSteps.length >= 2) {
      const f5m = document.createElement("section");
      f5m.className = "panel manual-first-five";
      f5m.setAttribute("aria-label", "First five minutes quick start");
      const f5h = document.createElement("h3");
      f5h.textContent = "First 5 minutes after installing";
      const f5p = document.createElement("p");
      f5p.className = "small muted";
      f5p.textContent = "Try these right at the front panel — no setup menus required.";
      const f5ol = document.createElement("ol");
      f5ol.className = "manual-first-five-list";
      for (const [headingText, bodyText] of quickSteps) {
        const li = document.createElement("li");
        const st = document.createElement("strong");
        st.textContent = headingText;
        const desc = document.createElement("span");
        desc.className = "small muted";
        desc.textContent = ` — ${bodyText}`;
        li.append(st, desc);
        f5ol.appendChild(li);
      }
      f5m.append(f5h, f5p, f5ol);
      host.appendChild(f5m);
    }

    // At-a-glance Master Front-Panel Control Map + Quick-Reference Shortcut Strip
    const overview = document.createElement("section");
    overview.className = "manual-overview";
    overview.setAttribute("aria-label", "Front-panel control overview");

    const mapCol = document.createElement("div");
    mapCol.className = "manual-overview-map";
    const mapTitle = document.createElement("h3");
    mapTitle.className = "manual-overview-title";
    mapTitle.textContent = "Front-Panel Control Map";
    const mapSub = document.createElement("p");
    mapSub.className = "small muted";
    mapSub.textContent =
      "Every button and knob touched by your selected mods. Amber = hold modifier, blue = tap or turn.";
    const masterSpec = buildMasterPanelSpec(sheet.modIds);
    const mapFig = document.createElement("figure");
    mapFig.className = "fp-card fp-card-master";
    mapFig.appendChild(
      renderFrontPanelSvg(document, masterSpec, {
        ariaLabel: "Combined FT-891 front-panel map for your selected mods",
      })
    );
    mapCol.append(mapTitle, mapSub, mapFig);

    const quickCol = document.createElement("div");
    quickCol.className = "manual-overview-quick";
    const quickTitle = document.createElement("h3");
    quickTitle.className = "manual-overview-title";
    quickTitle.textContent = "Quick-Reference Summary";
    const quickList = document.createElement("div");
    quickList.className = "manual-quick-list";
    for (const id of sheet.modIds) {
      const mod = PATCH_BY_ID[id];
      const guide = MOD_GUIDES[id];
      if (!mod || !guide) continue;
      const primary = guide.use?.[0];
      if (!primary) continue;
      const row = document.createElement("div");
      row.className = "manual-quick-row";
      const k = document.createElement("code");
      k.className = "mod-guide-keys";
      k.textContent = primary.keys;
      const label = document.createElement("span");
      label.className = "small";
      label.textContent = mod.shortName;
      row.append(k, label);
      quickList.appendChild(row);
    }
    quickCol.append(quickTitle, quickList);
    overview.append(mapCol, quickCol);
    host.appendChild(overview);

    if (Array.isArray(sheet.menuBusItems) && sheet.menuBusItems.length > 0) {
      const menuSection = document.createElement("section");
      menuSection.className = "manual-chapter";
      menuSection.setAttribute("aria-label", "Group 19 (MODS) Menus & CAT EX19XX");

      const mh = document.createElement("h3");
      mh.className = "cheat-group-title";
      mh.textContent = "Group 19 (MODS) Menus & CAT EX19XX";
      menuSection.appendChild(mh);

      const mTable = document.createElement("table");
      mTable.className = "cheat-quick-table";
      const mHead = document.createElement("thead");
      const mHr = document.createElement("tr");
      for (const col of ["Menu / CAT", "Setting", "Values & Summary"]) {
        const th = document.createElement("th");
        th.textContent = col;
        mHr.appendChild(th);
      }
      mHead.appendChild(mHr);
      mTable.appendChild(mHead);

      const mBody = document.createElement("tbody");
      for (const item of sheet.menuBusItems) {
        const tr = document.createElement("tr");
        const tdMenu = document.createElement("td");
        tdMenu.className = "mono";
        tdMenu.textContent = `${item.menu} (${item.cat})`;
        const tdTitle = document.createElement("td");
        tdTitle.textContent = `${item.title} · ${item.modName}`;
        const tdDesc = document.createElement("td");
        tdDesc.textContent = `${item.valueText} — ${item.summary} [CAT: ${item.catSyntax}]`;
        tr.append(tdMenu, tdTitle, tdDesc);
        mBody.appendChild(tr);
      }
      mTable.appendChild(mBody);
      menuSection.appendChild(mTable);
      host.appendChild(menuSection);
    }

    // Full Per-Mod Manual Chapters composed from the exact same operating guide component
    const selectedMods = sheet.modIds
      .map((id) => PATCH_BY_ID[id])
      .filter((mod) => Boolean(mod) && !isPlumbingPatch(mod));
    for (const group of groupCatalogByCategory(selectedMods)) {
      const chapter = document.createElement("section");
      chapter.className = "manual-chapter";
      chapter.setAttribute("aria-label", group.category);

      const h3 = document.createElement("h3");
      h3.className = "cheat-group-title";
      h3.textContent = group.category;
      chapter.appendChild(h3);

      const entriesWrap = document.createElement("div");
      entriesWrap.className = "manual-entries";
      for (const mod of group.items) {
        const entry = document.createElement("article");
        entry.className = "manual-entry";

        const head = document.createElement("div");
        head.className = "manual-entry-head";
        const titleWrap = document.createElement("div");
        titleWrap.className = "manual-entry-titles";
        const h4 = document.createElement("h4");
        h4.className = "manual-entry-title";
        const titleBtn = document.createElement("button");
        titleBtn.type = "button";
        titleBtn.className = "manual-entry-title-btn";
        titleBtn.dataset.cheatTitleModId = mod.id;
        titleBtn.textContent = mod.name;
        titleBtn.setAttribute("aria-haspopup", "dialog");
        titleBtn.addEventListener("click", () => openModModal(mod.id, titleBtn));
        h4.appendChild(titleBtn);
        const sub = document.createElement("p");
        sub.className = "small muted manual-entry-summary";
        sub.textContent = mod.supersededBy
          ? `${mod.summary} Superseded by ${PATCH_BY_ID[mod.supersededBy].shortName}.`
          : mod.summary;
        titleWrap.append(h4, sub);

        const actions = document.createElement("div");
        actions.className = "manual-entry-actions";
        const modBtn = document.createElement("button");
        modBtn.type = "button";
        modBtn.className = "cheat-mod-tag";
        modBtn.dataset.cheatModId = mod.id;
        modBtn.dataset.cheatEntryKey = MOD_GUIDES[mod.id]?.use?.[0]?.keys || mod.shortName;
        modBtn.textContent = "Details";
        if (needsEvidenceBadge(mod)) {
          const evidence = document.createElement("a");
          evidence.className = "small";
          evidence.href = rebaseLocalHref(EVIDENCE_FAQ_HREF);
          evidence.title = evidenceDefinition(mod.status).summary;
          evidence.textContent = mod.statusLabel;
          titleWrap.appendChild(evidence);
        }
        modBtn.addEventListener("click", () => openModModal(mod.id, modBtn));
        actions.appendChild(modBtn);

        head.append(titleWrap, actions);
        entry.appendChild(head);
        entry.appendChild(
          renderModOperatingGuideDom(mod.id, document, { showPanel: true, compact: true })
        );
        entriesWrap.appendChild(entry);
      }
      chapter.appendChild(entriesWrap);
      host.appendChild(chapter);
    }

    const footerBox = document.createElement("div");
    footerBox.className = "cheat-footer-box small muted";
    const holdTime = sheet.modIds.includes("key-bus") ? "~2 s" : "~1 s";
    const fStrong = document.createElement("strong");
    fStrong.textContent = "Check Your Installed Build: ";
    footerBox.append(
      fStrong,
      document.createTextNode(
        `Hold [F] (${holdTime}) for Menu 18-01 MAIN to view your build code (18-02 DSP and 18-03 LCD show base versions), or send CAT VS; over Enhanced USB and paste into Version Decoder. Installed code: __________.`
      )
    );
    host.appendChild(footerBox);
  }

  function renderModalContent(modId) {
    const p = PATCH_BY_ID[modId];
    if (!p) return;

    const badges = $("modal-mod-badges");
    badges.replaceChildren();
    if (needsEvidenceBadge(p)) {
      const stBadge = document.createElement("a");
      stBadge.href = rebaseLocalHref(EVIDENCE_FAQ_HREF);
      stBadge.className = `status-badge ${
        ["cpu", "partial"].includes(p.status) ? "badge-cpu" : "badge-untested"
      }`;
      stBadge.title = evidenceDefinition(p.status).summary;
      stBadge.textContent = p.statusLabel;
      badges.appendChild(stBadge);
    }
    for (const b of p.boards || []) {
      const bb = document.createElement("span");
      bb.className = "status-badge badge-board";
      bb.textContent = b;
      badges.appendChild(bb);
    }
    if (MODS_RECOMMENDED_IDS.includes(p.id)) {
      const rb = document.createElement("span");
      rb.className = "pill pill-cyan";
      rb.textContent = "In Recommended";
      badges.appendChild(rb);
    }

    $("modal-mod-title").textContent = p.name;
    const authorEl = $("modal-mod-author");
    authorEl.replaceChildren();
    const isK4VZ = p.author.includes("(K4VZ)");
    const csTag = document.createElement("span");
    csTag.className = `callsign-tag ${isK4VZ ? "callsign-k4vz" : "callsign-n1rwj"}`;
    csTag.textContent = isK4VZ ? "K4VZ" : "N1RWJ";
    authorEl.append(
      csTag,
      document.createTextNode(` ${p.author} · ${p.repo} · ${p.category}`)
    );

    const demoHost = $("modal-mod-demo");
    if (demoHost) {
      if (activeAudioDemo && activeAudioDemo.modId !== p.id) {
        activeAudioDemo.destroy();
        activeAudioDemo = null;
      }
      if (hasModAudioDemo(p.id)) {
        demoHost.classList.remove("hidden");
        if (!activeAudioDemo) {
          activeAudioDemo = createModAudioDemo(p.id, demoHost, document);
        }
      } else {
        demoHost.classList.add("hidden");
        demoHost.replaceChildren();
      }
    }

    const previewHost = $("modal-mod-preview");
    previewHost.replaceChildren();
    appendSupersession(previewHost, p, state.selectionError || state.fromCode?.custom ? null : state.selectedIds, openModModal);
    if (p.hardwareWarning) {
      const warn = document.createElement("div");
      warn.className = "mod-hw-warn small";
      warn.textContent = p.hardwareWarning;
      previewHost.appendChild(warn);
    }
    previewHost.appendChild(renderModLcdPreviewDom(p.id, document));
    $("modal-mod-guide").replaceChildren(
      renderModOperatingGuideDom(p.id, document, { showPanel: true, compact: false })
    );

    const compatParts = [p.footprint];
    if (p.requires?.length) {
      compatParts.push(
        `Requires: ${p.requires.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
      );
    }
    const conflicts = visibleConflicts(p, state.selectedIds);
    if (conflicts.length) {
      compatParts.push(
        `Conflicts with: ${conflicts.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
      );
    } else if (p.recommendedNote) {
      compatParts.push(p.recommendedNote);
    }
    $("modal-mod-compat").textContent = compatParts.join(" · ");

    const inPack = state.selectedIds.has(p.id);
    const toggleBtn = $("btn-modal-toggle-pack");
    const replaced = conflicts.find(id => state.selectedIds.has(id) && PATCH_BY_ID[id].supersededBy === p.id);
    if (inPack) toggleBtn.textContent = "Remove from selection";
    else if (replaced) toggleBtn.textContent = `Replace ${PATCH_BY_ID[replaced].shortName}`;
    else toggleBtn.textContent = p.supersededBy ? "Select legacy mod" : "Select mod";
    toggleBtn.className = inPack ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";

    toggleBtn.hidden = isPlumbingPatch(p);
    const simLink = $("link-modal-sim");
    if (p.simulatable && !isPlumbingPatch(p)) {
      const demoQ = p.demoId ? `&demo=${encodeURIComponent(p.demoId)}` : "";
      simLink.href = rebaseLocalHref(`./simulator.html?${catalogSelectionQuery([p.id])}${demoQ}`);
      simLink.classList.remove("hidden");
    } else {
      simLink.classList.add("hidden");
    }
    $("link-modal-source").href = p.docUrl || "#";
    $("modal-copy-status").textContent = "";
  }

  const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  let savedBackgroundState = [];
  let activeAudioDemo = null;

  function setBackgroundInert(isInert) {
    const modal = $("mod-detail-modal");
    if (isInert) {
      if (savedBackgroundState.length > 0) return;
      savedBackgroundState = [];
      for (const child of Array.from(document.body.children)) {
        if (child === modal) continue;
        savedBackgroundState.push({
          el: child,
          inert: Boolean(child.inert),
          ariaHidden: child.getAttribute("aria-hidden"),
        });
        child.inert = true;
        child.setAttribute("aria-hidden", "true");
      }
    } else {
      for (const entry of savedBackgroundState) {
        entry.el.inert = entry.inert;
        if (entry.ariaHidden === null) {
          entry.el.removeAttribute("aria-hidden");
        } else {
          entry.el.setAttribute("aria-hidden", entry.ariaHidden);
        }
      }
      savedBackgroundState = [];
    }
  }

  function getModalFocusables() {
    const dialog = $("mod-detail-modal")?.querySelector(".mod-modal-dialog");
    if (!dialog) return [];
    return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => !el.classList.contains("hidden") && el.offsetParent !== null
    );
  }

  function openModModal(modId, triggerEl = null, { sync = true } = {}) {
    if (!PATCH_BY_ID[modId]) return;
    const wasOpen = Boolean(state.openModId);
    $("modal-selection-note").textContent = "";
    state.openModId = modId;
    if (!wasOpen) {
      const opener = triggerEl || document.activeElement;
      state.lastFocusEl = opener;
      state.lastFocusTarget = describeFocusTarget(opener);
    }
    if (sync) syncUrl({ replace: false });
    else syncDocumentLinkDepth();
    renderModalContent(modId);
    $("mod-detail-modal").classList.remove("hidden");
    $("mod-detail-modal").querySelector(".mod-modal-dialog").scrollTop = 0;
    document.body.classList.add("modal-open");
    setBackgroundInert(true);
    $("btn-modal-close").focus();
  }

  function closeModModal({ sync = true } = {}) {
    if (!state.openModId) return;
    if (activeAudioDemo) {
      activeAudioDemo.destroy();
      activeAudioDemo = null;
    }
    const demoHost = $("modal-mod-demo");
    if (demoHost) {
      demoHost.classList.add("hidden");
      demoHost.replaceChildren();
    }
    const closedModId = state.openModId;
    state.openModId = "";
    $("mod-detail-modal").classList.add("hidden");
    document.body.classList.remove("modal-open");
    setBackgroundInert(false);
    if (sync) syncUrl({ replace: true });
    syncDocumentLinkDepth();
    updateSelectionLinksAndDock();
    const restoreEl =
      state.lastFocusEl && state.lastFocusEl.isConnected && state.lastFocusEl !== document.body
        ? state.lastFocusEl
        : resolveFocusTarget(state.lastFocusTarget) ||
          resolveFocusTarget({ scope: "catalog", modId: closedModId, control: "preview-btn" }) ||
          document.querySelector("#catalog-filters .filter-pill.active");
    if (restoreEl && typeof restoreEl.focus === "function") {
      restoreEl.focus({ preventScroll: true });
    }
    state.lastFocusEl = null;
    state.lastFocusTarget = null;
  }

  function renderAll() {
    updateSelectionLinksAndDock();
    syncPreferencesUi();
    renderFeatures();
    renderCatalog();
    renderCheatSheet();
    if (state.openModId) {
      renderModalContent(state.openModId);
    }
  }

  // Wire controls
  const recommended = $("btn-mods-recommended");
  const visibleRecCount = MODS_RECOMMENDED_IDS.filter((id) => !isPlumbingPatch(PATCH_BY_ID[id])).length;
  recommended.textContent = `Reset to Recommended (${visibleRecCount} features)`;
  recommended.addEventListener("click", () => {
    state.selectedIds = new Set(MODS_RECOMMENDED_IDS);
    state.selectionError = "";
    state.fromCode = null;
    state.buildChanges = null;
    buildChangesSeq++;
    state.cheatScope = "selected";
    showSelectionNote("");
    syncUrl({ replace: false });
    renderAll();
  });

  $("btn-mods-clear").addEventListener("click", () => {
    state.selectedIds = new Set();
    state.selectionError = "";
    state.fromCode = null;
    state.buildChanges = null;
    buildChangesSeq++;
    showSelectionNote("Switched to unmodified stock Yaesu firmware.");
    syncUrl({ replace: true });
    renderAll();
  });

  // Optional Hardware & Bench Tool controls in Customize
  for (const [elId, patchId] of [
    ["pref-addon-waitdefer", "waitdefer"],
    ["pref-addon-atas", "atas-tune"],
    ["pref-addon-scope", "scope"],
    ["pref-addon-sweep", "swr-sweep"],
  ]) {
    $(elId).addEventListener("change", (ev) => {
      toggleMod(patchId, Boolean(ev.target.checked));
    });
  }

  // Features search & task filters
  const searchInput = $("feature-search");
  searchInput.addEventListener("input", () => {
    state.featureQuery = searchInput.value || "";
    renderFeatures();
  });

  const taskFilters = [...document.querySelectorAll("#feature-task-filters .filter-pill")];
  taskFilters.forEach((pill, index) => {
    pill.addEventListener("click", () => {
      for (const other of taskFilters) {
        other.classList.toggle("active", other === pill);
        other.setAttribute("aria-selected", String(other === pill));
        other.tabIndex = other === pill ? 0 : -1;
      }
      $("features-grid").setAttribute("aria-labelledby", pill.id);
      state.activeTaskFilter = pill.dataset.task || "all";
      renderFeatures();
    });
    pill.addEventListener("keydown", (ev) => {
      const next = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        Home: 0,
        End: taskFilters.length - 1,
      }[ev.key];
      if (next === undefined) return;
      ev.preventDefault();
      const target = taskFilters[(next + taskFilters.length) % taskFilters.length];
      target.focus();
      target.click();
    });
  });

  const filters = [...document.querySelectorAll("#catalog-filters .filter-pill")];
  filters.forEach((pill, index) => {
    pill.addEventListener("click", () => {
      for (const other of filters) {
        other.classList.toggle("active", other === pill);
        other.setAttribute("aria-selected", String(other === pill));
        other.tabIndex = other === pill ? 0 : -1;
      }
      $("catalog-grid").setAttribute("aria-labelledby", pill.id);
      state.activeFilter = pill.dataset.filter || "all";
      renderCatalog();
    });
    pill.addEventListener("keydown", (ev) => {
      const next = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        Home: 0,
        End: filters.length - 1,
      }[ev.key];
      if (next === undefined) return;
      ev.preventDefault();
      const target = filters[(next + filters.length) % filters.length];
      target.focus();
      target.click();
    });
  });

  for (const sc of ["selected", "all"]) {
    $(`cheat-scope-${sc}`).addEventListener("click", () => {
      state.cheatScope = sc;
      if (state.activeView === "manual") syncUrl({ replace: true });
      updatePdfLinks();
      renderCheatSheet();
    });
  }

  function setModsView(view, { scroll = false, sync = true, replace = false } = {}) {
    const normalized = view === "manual"
      ? "manual"
      : view === "customize" || view === "catalog"
        ? "customize"
        : "features";
    state.activeView = normalized;
    const main = $("mods-main");
    main.classList.toggle("is-features-view", normalized === "features");
    main.classList.toggle("is-customize-view", normalized === "customize");
    main.classList.toggle("is-manual-view", normalized === "manual");

    const viewBtns = [
      ["btn-view-features", normalized === "features"],
      ["btn-view-manual", normalized === "manual"],
      ["btn-view-catalog", normalized === "customize"],
    ];
    for (const [id, active] of viewBtns) {
      const btn = $(id);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    $("btn-manual-back").classList.toggle("hidden", normalized !== "manual");
    if (sync) {
      syncUrl({ replace });
    }
    if (scroll) {
      const target =
        normalized === "manual"
          ? $("controls-guide")
          : normalized === "customize"
            ? $("mods")
            : $("features-view");
      target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }

  $("btn-view-features").addEventListener("click", () => setModsView("features", { scroll: true }));
  $("btn-view-catalog").addEventListener("click", () => setModsView("customize", { scroll: true }));
  $("btn-view-manual").addEventListener("click", () => setModsView("manual", { scroll: true }));
  $("btn-manual-back").addEventListener("click", () => setModsView("features", { scroll: true }));
  $("features-cta-customize").addEventListener("click", () => setModsView("customize", { scroll: true }));

  $("btn-download-pdf").addEventListener("click", downloadCurrentManualPdf);

  $("btn-copy-manual-link").addEventListener("click", async () => {
    const code = state.cheatScope !== "all" ? currentCodeString() : "";
    const shareUrl = buildModsUrl(globalThis.location.href, {
      selectedIds: code || state.selectionError ? null : state.selectedIds,
      code,
      view: "manual",
      scope: state.cheatScope,
    });
    try {
      await navigator.clipboard.writeText(shareUrl);
      showSelectionNote(`Copied manual link: ${shareUrl}`);
    } catch {
      showSelectionNote(shareUrl);
    }
  });

  $("btn-print-cheat").addEventListener("click", () => {
    const scopeIds = state.cheatScope === "all"
      ? getAllCatalogModIds(state.selectedIds)
      : Array.from(state.selectedIds);
    const meta = currentManualMeta(scopeIds);
    const prevTitle = document.title;
    const printName = manualPdfFilename({
      buildCode: meta.buildCode,
      buildDate: meta.date,
      isStock: meta.isStock,
    }).replace(/\.pdf$/i, "");
    document.title = printName;
    const restore = () => {
      document.title = prevTitle;
      globalThis.removeEventListener?.("afterprint", restore);
    };
    globalThis.addEventListener?.("afterprint", restore);
    globalThis.print?.();
    setTimeout(restore, 1500);
  });

  $("btn-pack-copy").addEventListener("click", async () => {
    const code = currentCodeString();
    const shareUrl = buildModsUrl(globalThis.location.href, {
      selectedIds: code || state.selectionError ? null : state.selectedIds,
      code,
      view: state.activeView,
      scope: state.cheatScope,
    });
    try {
      await navigator.clipboard.writeText(shareUrl);
      showSelectionNote(
        state.activeView === "manual"
          ? `Copied manual link: ${shareUrl}`
          : `Copied pack link: ${shareUrl}`
      );
    } catch {
      showSelectionNote(shareUrl);
    }
  });

  $("btn-modal-close").addEventListener("click", () => closeModModal());
  $("mod-modal-backdrop").addEventListener("click", () => closeModModal());
  $("btn-modal-toggle-pack").addEventListener("click", () => {
    if (!state.openModId) return;
    toggleMod(state.openModId, !state.selectedIds.has(state.openModId));
  });
  $("btn-modal-copy-link").addEventListener("click", async () => {
    if (!state.openModId) return;
    const shareUrl = buildModShareUrl(globalThis.location.href, state.openModId);
    try {
      await navigator.clipboard.writeText(shareUrl);
      $("modal-copy-status").textContent = "Link copied!";
    } catch {
      $("modal-copy-status").textContent = shareUrl;
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (!state.openModId) return;
    if (ev.key === "Escape") {
      closeModModal();
      return;
    }
    if (ev.key === "Tab") {
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        ev.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey) {
        if (active === first || !focusables.includes(active)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (active === last || !focusables.includes(active)) {
        ev.preventDefault();
        first.focus();
      }
    }
  });

  globalThis.addEventListener?.("popstate", () => {
    const parsed = parseModsPageQuery(
      globalThis.location?.search || "",
      globalThis.location?.hash || ""
    );
    const poppedModId = parsed.modalModId || modIdFromPathname(globalThis.location?.pathname || "");
    if (state.openModId && !poppedModId) {
      // Back closes the illustration without undoing edits made inside it.
      closeModModal();
      return;
    }
    state.selectedIds = parsed.selectedIds;
    state.selectionError = parsed.error;
    state.fromCode = parsed.fromCode;
    state.highlightedFeatureId = parsed.featureId;
    state.buildChanges = null;
    state.cheatScope = parsed.scope;
    showSelectionNote(parsed.note);
    showFeatureShareNote(parsed.view === "features" ? parsed.note : "");
    syncDocumentLinkDepth();
    renderAll();
    setModsView(parsed.view, { sync: false });
    refreshBuildChanges();
    if (poppedModId && poppedModId !== state.openModId && parsed.view !== "pdf") {
      openModModal(poppedModId, null, { sync: false });
    }
  });

  if (initial.view === "pdf" && !initial.autoDownload) {
    const emitRawPdf = (changes) => {
      const { pdfBytes } = generateCurrentManualPdf(changes);
      const blob = new Blob([pdfBytes], { type: "application/pdf" });
      globalThis.location.replace(URL.createObjectURL(blob));
    };
    if (state.fromCode && state.cheatScope !== "all") {
      loadChangelogIndexOnce().then((index) => {
        emitRawPdf(summarizeManualBuildChanges({ decoded: state.fromCode, changelogIndex: index }));
      });
    } else {
      emitRawPdf(null);
    }
    return;
  }

  if (initial.note) {
    showSelectionNote(initial.note);
    if (initial.view === "features") showFeatureShareNote(initial.note);
  }
  renderAll();
  setModsView(initial.view === "pdf" ? "manual" : initial.view, { sync: false });
  if (state.fromCode) {
    refreshBuildChanges();
  }
  if (initial.autoDownload) {
    downloadCurrentManualPdf();
  }
  if (initialModalModId) {
    openModModal(initialModalModId, null, { sync: false });
    if (cameFromLegacyModUrl) {
      syncUrl({ replace: true });
      renderModalContent(initialModalModId);
    }
  } else if (initial.featureId && state.activeView === "features") {
    const targetCard = $(`feature-${initial.featureId}`);
    targetCard?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }
}

if (typeof document !== "undefined") {
  initModsPage();
}
