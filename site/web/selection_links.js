import {
  canonicalOrderPatchIds,
  catalogSelectionQuery,
  isRecommendedSelection,
  retiredBuildMods,
  selectionRebuildError,
  simulatorSelection,
} from "./catalog.js";

/**
 * Compute ordered catalog selections, simulator omissions, and explicit
 * destination links from validated catalog IDs.
 *
 * DOM-free: composes catalog.js helpers without query parsing, history
 * mutation, code encoding, default presets, or global state. Empty selections
 * resolve to stock only when `emptyMeansStock` is true and no custom patches
 * or block prevent a stock handoff.
 */
export function selectionLinks(
  selectedIds = [],
  {
    blocked = false,
    code = "",
    hasCustom = false,
    emptyMeansStock = true,
    cleanRecommended = false,
    target = "",
  } = {}
) {
  const raw = Array.from(selectedIds);
  const complete = canonicalOrderPatchIds(raw, { includeNonSimulatable: true });
  const simSet = simulatorSelection(complete);
  const simulatable = canonicalOrderPatchIds(simSet);
  const omitted = complete.filter((id) => !simSet.has(id));
  const custom = Boolean(hasCustom);
  const partial = omitted.length > 0 || custom;
  const isRecommended = !blocked && !custom && isRecommendedSelection(complete);

  const unavailable = {
    complete,
    simulatable,
    omitted,
    hasCustom: custom,
    partial,
    isRecommended,
    recipeQuery: "",
    simulatorQuery: "",
    flash: { status: "unavailable", href: "", query: "" },
    mods: { status: "unavailable", href: "", query: "" },
    manual: { status: "unavailable", href: "", query: "" },
    simulator: { status: "unavailable", href: "", query: "", omitted },
    nav: { "./flash.html": "", "./features.html": "", "./manual.html": "", "./simulator.html": "" },
  };
  if (blocked) return unavailable;
  if (retiredBuildMods(raw).length) throw new Error(selectionRebuildError(raw));

  const buildCode = String(code || "").trim();
  const usingCode = Boolean(buildCode);
  const isStock = complete.length === 0 && !custom && Boolean(emptyMeansStock);
  const recipeAvailable = usingCode || complete.length > 0 || isStock;
  if (!recipeAvailable) return unavailable;

  const recipeQuery = usingCode
    ? new URLSearchParams({ code: buildCode }).toString()
    : catalogSelectionQuery(raw);
  const recipeStatus = isStock ? "stock" : custom && !usingCode ? "partial" : "complete";

  const targetBoard = String(target || "").trim();
  const flashQuery = targetBoard
    ? (() => {
        const params = new URLSearchParams(recipeQuery);
        params.set("target", targetBoard);
        return params.toString();
      })()
    : recipeQuery;
  const useCleanRecommended = Boolean(cleanRecommended) && isRecommended && !usingCode;
  const flashHref = useCleanRecommended && !targetBoard ? "./flash.html" : `./flash.html?${flashQuery}`;
  const modsHref = `./features.html?${recipeQuery}`;
  const manualHref = useCleanRecommended ? "./manual.html" : `./manual.html?${recipeQuery}`;

  const simAvailable = simulatable.length > 0 || isStock;
  const simulatorQuery = simAvailable ? catalogSelectionQuery(simulatable) : "";
  const simulatorStatus = !simAvailable ? "unavailable" : isStock ? "stock" : partial ? "partial" : "complete";
  const simulatorHref = !simAvailable
    ? ""
    : useCleanRecommended
      ? "./simulator.html"
      : `./simulator.html?${simulatorQuery}`;

  // Navigation carries the complete recipe; only a labeled preview action may
  // omit unsupported catalog mods or custom patches.
  const cleanNav = isRecommended && !usingCode;
  const navFlash = cleanNav ? "./flash.html" : `./flash.html?${recipeQuery}`;
  const navMods = modsHref;
  const navManual = cleanNav ? "./manual.html" : `./manual.html?${recipeQuery}`;
  const navSimulator = partial || !simAvailable
    ? `./simulator.html?${recipeQuery}`
    : cleanNav
      ? "./simulator.html"
      : `./simulator.html?${simulatorQuery}`;

  return {
    complete,
    simulatable,
    omitted,
    hasCustom: custom,
    partial,
    isRecommended,
    recipeQuery,
    simulatorQuery,
    flash: { status: recipeStatus, href: flashHref, query: flashQuery },
    mods: { status: recipeStatus, href: modsHref, query: recipeQuery },
    manual: { status: recipeStatus, href: manualHref, query: recipeQuery },
    simulator: { status: simulatorStatus, href: simulatorHref, query: simulatorQuery, omitted },
    nav: {
      "./flash.html": navFlash,
      "./features.html": navMods,
      "./manual.html": navManual,
      "./simulator.html": navSimulator,
    },
  };
}

export function setRecipeHref(link, href) {
  if (!link) return;
  if (href) {
    link.setAttribute("href", href);
    link.removeAttribute("aria-disabled");
  } else {
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
  }
}

export function createNavRecipeUpdater(root, pages, prefixFn = null) {
  const allowed = new Set(pages);
  const canonicalKey = (rawHref) => {
    if (!rawHref) return "";
    if (allowed.has(rawHref)) return rawHref;
    const stripped = rawHref.replace(/^(?:\.\.\/)+/, "./");
    return allowed.has(stripped) ? stripped : "";
  };
  const entries = [...root.querySelectorAll(".site-nav a, .site-footer a")]
    .map((link) => [link, canonicalKey(link.getAttribute("href"))])
    .filter(([, page]) => Boolean(page));
  return (hrefs) => {
    const prefix = typeof prefixFn === "function" ? prefixFn() : "./";
    for (const [link, page] of entries) {
      const raw = hrefs?.[page] || "";
      const next = raw && prefix !== "./" && raw.startsWith("./")
        ? `${prefix}${raw.slice(2)}`
        : raw;
      setRecipeHref(link, next);
    }
  };
}
