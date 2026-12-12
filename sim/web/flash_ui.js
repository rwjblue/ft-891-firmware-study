/**
 * FT-891 Web Flasher UI controller (sim/web/flash.html).
 *
 * Wraps Franco Venturi's (K4VZ) 891flash WebSerial engine (fetched at Pages
 * build time into ./vendor/891flash/) with the ft891.n1rwj.com local IndexedDB
 * firmware cache, mod catalog, read-only SPR FRAM backup, and build-version
 * decoder.
 *
 * Stays completely decoupled from the WebAssembly simulator runtime.
 * Clean-room MIT implementation.
 */

import {
  DISTRIBUTION_PRESETS,
  FLASH_891_REF,
  PATCH_BY_ID,
  PATCH_CATALOG,
  canonicalOrderPatchIds,
  fetchCatalogPatchEntry,
  groupCatalogByCategory,
  resolveSelectionFromQuery,
  togglePatchSelection,
} from "./catalog.js";
import {
  STOCK_FINGERPRINTS,
  prepareFlashingImages,
  sha256Hex,
} from "./patcher.js";
import { createZipArchive, decodeFirmwareFile, extractYaesuFirmwareZip } from "./sfl_zip.js";
import {
  clearCachedFirmware,
  deleteFramBackup,
  listFramBackups,
  loadCachedFirmware,
  markFramBackupDownloaded,
  saveCachedFirmware,
  saveFramBackup,
} from "./fw_cache.js";
import {
  WebSerialCatTransport,
  captureVerifiedFramBackup,
  queryRadioVersionsOverCat,
} from "./fram_backup.js";
import {
  buildArtifactManifest,
  buildFirmwareBundleFiles,
  buildShareUrl,
  computeWhatsNew,
  decodeBuildCode,
  encodeBuildCode,
  parseVsReply,
} from "./build_id.js";

const BOARD_ENTRY = Object.freeze({
  main: "MAIN entry (19200 → 57600 baud, 8-N-2): power OFF, slide the rear PGM switch LEFT, then turn supply ON. Display stays blank — do NOT press POWER.",
  panel:
    "PANEL entry (19200 baud, 8-N-2): rear PGM switch RIGHT (normal); hold [PWR/LOCK] + [BAND] + [FAST] while turning supply ON (TX/BUSY LED glows orange).",
  dsp: 'DSP entry (38400 baud, 8-N-2): rear PGM switch RIGHT (normal); hold [PWR/LOCK] + [F] + [C] while turning supply ON (display reads "DSP WRITE MODE").',
});

export const STOCK_BOARD_VERSIONS = Object.freeze({
  main: "01-10",
  panel: "01-01",
  dsp: "02-05",
});

const BOARD_ORDER = Object.freeze(["main", "panel", "dsp"]);

function modTouchesBoard(modEntry, board) {
  if (!modEntry || !Array.isArray(modEntry.boards)) return false;
  return modEntry.boards.some((b) => String(b).toLowerCase() === board);
}

function extractBoardRadioState(radioVersions, byId) {
  let parsedVs = null;
  if (radioVersions?.vsReply) {
    try {
      const p = parseVsReply(radioVersions.vsReply);
      if (p?.supported) parsedVs = p;
    } catch {
      /* ignore malformed VS reply */
    }
  }
  const perBoard = radioVersions?.boardStates || null;
  const result = {};
  for (const board of BOARD_ORDER) {
    if (perBoard && perBoard[board]) {
      result[board] = { ...perBoard[board] };
      continue;
    }
    const installedBoardMods = parsedVs
      ? (parsedVs.modIds || []).filter((id) => modTouchesBoard(byId.get(id), board))
      : [];
    const installedVersion = radioVersions?.ver?.[board] || null;
    result[board] = {
      installedVersion,
      inspected: Boolean(installedVersion || parsedVs),
      hadKnownPatch: installedBoardMods.length > 0 || Boolean(board === "main" && parsedVs),
      hadUnknownCustomPatch: Boolean(parsedVs?.custom && board !== "main"),
      writtenThisSession: false,
    };
  }
  return { boards: result };
}

/**
 * Invalidate only the board being written while preserving pending update or
 * revert requirements on untouched boards. Marks the written board as modified
 * in this session so subsequent plans never treat it as unmodified stock.
 */
export function invalidateRadioVersionsForBoard(
  radioVersions,
  writtenBoard,
  catalog = PATCH_CATALOG
) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const { boards } = extractBoardRadioState(radioVersions, byId);
  if (boards[writtenBoard]) {
    boards[writtenBoard] = {
      installedVersion: null,
      inspected: false,
      hadKnownPatch: false,
      hadUnknownCustomPatch: false,
      writtenThisSession: true,
    };
  }
  return {
    ...(radioVersions || {}),
    ver: {
      main: boards.main.installedVersion,
      panel: boards.panel.installedVersion,
      dsp: boards.dsp.installedVersion,
    },
    vsReply: writtenBoard === "main" ? "" : radioVersions?.vsReply || "",
    boardStates: boards,
  };
}

/**
 * Update per-board state after a live flash completes cleanly. Flashing an
 * unmodified stock image clears pending revert requirements for that board;
 * flashing a patched image records that the board now carries a patch.
 */
export function recordBoardWriteSuccess(
  radioVersions,
  writtenBoard,
  { modified = true } = {},
  catalog = PATCH_CATALOG
) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const { boards } = extractBoardRadioState(radioVersions, byId);
  if (boards[writtenBoard]) {
    boards[writtenBoard] = modified
      ? {
          installedVersion: STOCK_BOARD_VERSIONS[writtenBoard],
          inspected: true,
          hadKnownPatch: true,
          hadUnknownCustomPatch: false,
          writtenThisSession: true,
        }
      : {
          installedVersion: STOCK_BOARD_VERSIONS[writtenBoard],
          inspected: true,
          hadKnownPatch: false,
          hadUnknownCustomPatch: false,
          writtenThisSession: false,
        };
  }
  return {
    ...(radioVersions || {}),
    ver: {
      main: boards.main.installedVersion,
      panel: boards.panel.installedVersion,
      dsp: boards.dsp.installedVersion,
    },
    boardStates: boards,
  };
}

/**
 * Merge a fresh normal-mode CAT inspection snapshot with prior session state.
 * MAIN is refreshed authoritatively from the new `VS;` / `VER` reply, while
 * PANEL and DSP preserve any un-reverted patch/write state from earlier in the
 * session (since MAIN's `VS;` cannot prove an untouched PANEL/DSP is stock).
 */
export function mergeRadioVersionsSnapshot(
  prevRadioVersions,
  nextSnap,
  catalog = PATCH_CATALOG
) {
  if (!nextSnap) return prevRadioVersions || null;
  if (!prevRadioVersions) return nextSnap;
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const prev = extractBoardRadioState(prevRadioVersions, byId).boards;
  const next = extractBoardRadioState(nextSnap, byId).boards;
  const merged = {
    main: { ...next.main },
    panel: {
      ...next.panel,
      hadKnownPatch: Boolean(next.panel.hadKnownPatch || prev.panel.hadKnownPatch),
      hadUnknownCustomPatch: Boolean(
        next.panel.hadUnknownCustomPatch || prev.panel.hadUnknownCustomPatch
      ),
      writtenThisSession: Boolean(prev.panel.writtenThisSession),
    },
    dsp: {
      ...next.dsp,
      hadKnownPatch: Boolean(next.dsp.hadKnownPatch || prev.dsp.hadKnownPatch),
      hadUnknownCustomPatch: Boolean(
        next.dsp.hadUnknownCustomPatch || prev.dsp.hadUnknownCustomPatch
      ),
      writtenThisSession: Boolean(prev.dsp.writtenThisSession),
    },
  };
  return {
    ...nextSnap,
    boardStates: merged,
  };
}

/**
 * Compute an ordered board-by-board flashing plan from the selected stack,
 * prepared images (if firmware is loaded), and detected radio versions (if
 * inspected over CAT during Backup or Version Decoder).
 */
export function computeFlashingPlan({
  mode = "patched",
  selectedIds = [],
  customPatches = [],
  embedBuildVersion = true,
  prepared = null,
  radioVersions = null,
  catalog = PATCH_CATALOG,
} = {}) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const activeIds =
    mode === "patched"
      ? Array.from(selectedIds || []).filter((id) => byId.has(id))
      : [];
  const activeCustoms = mode === "patched" ? Array.from(customPatches || []) : [];
  const hasModsOrCustom = activeIds.length > 0 || activeCustoms.length > 0;
  const { boards: boardStates } = extractBoardRadioState(radioVersions, byId);

  const steps = [];
  for (const board of BOARD_ORDER) {
    const targetVersion = STOCK_BOARD_VERSIONS[board];
    const bState = boardStates[board];
    const currentVersion = bState.installedVersion;
    const stockNeedsUpgrade = Boolean(currentVersion && currentVersion !== targetVersion);
    const hadKnownBoardPatch = Boolean(bState.hadKnownPatch);
    const hadUnknownCustomBoardPatch = Boolean(bState.hadUnknownCustomPatch);
    const writtenThisSession = Boolean(bState.writtenThisSession);

    let modifiedByStack = false;
    let patchLabels = [];
    const preparedBoard = prepared?.boards?.[board] || null;
    if (preparedBoard) {
      modifiedByStack = Boolean(preparedBoard.modified);
      patchLabels = (preparedBoard.appliedPatches || []).map(
        (id) => byId.get(id)?.shortName || id
      );
    } else if (mode === "patched") {
      const matchingCatalog = activeIds.filter((id) => modTouchesBoard(byId.get(id), board));
      const matchingCustom = activeCustoms.filter((cp) => Boolean(cp?.doc?.targets?.[board]));
      patchLabels = [
        ...matchingCatalog.map((id) => byId.get(id)?.shortName || id),
        ...matchingCustom.map((cp) => cp.name || "custom patch"),
      ];
      if (board === "main" && embedBuildVersion && hasModsOrCustom) {
        patchLabels.push("build-version");
      }
      modifiedByStack = patchLabels.length > 0;
    }

    let required = false;
    let action = "skip";
    let reason = "";

    if (modifiedByStack) {
      required = true;
      action = "patch";
      const preview =
        patchLabels.length <= 2
          ? patchLabels.join(", ")
          : `${patchLabels.slice(0, 2).join(", ")} +${patchLabels.length - 2} more`;
      reason = stockNeedsUpgrade
        ? `Update V${currentVersion} → V${targetVersion} + patch (${preview})`
        : `Patched (${preview})`;
    } else if (stockNeedsUpgrade) {
      required = true;
      action = "update-stock";
      reason = `Update stock V${currentVersion} → V${targetVersion}`;
    } else if (hadKnownBoardPatch) {
      required = true;
      action = "revert-stock";
      reason = `Revert to stock V${targetVersion} (removing previous patch)`;
    } else if (writtenThisSession) {
      required = true;
      action = "revert-stock";
      reason = `Modified earlier in this session — reflash stock V${targetVersion} to revert`;
    } else if (hadUnknownCustomBoardPatch) {
      if (mode === "stock") {
        required = true;
        action = "revert-stock";
        reason = `Previous build had custom patch(es) — restore stock V${targetVersion} if it touched ${board.toUpperCase()}`;
      } else {
        required = false;
        action = "optional";
        reason = `Previous build had custom patch(es) — reflash stock V${targetVersion} if it touched ${board.toUpperCase()}`;
      }
    } else if (mode === "stock" && !bState.inspected) {
      if (board === "main" || board === "panel") {
        required = true;
        action = "restore-stock";
        reason = `Restore stock V${targetVersion} (run Backup tab first to auto-detect)`;
      } else {
        required = false;
        action = "optional";
        reason = `Optional — only needed if DSP was modified or older than V${targetVersion}`;
      }
    } else {
      required = false;
      action = "skip";
      reason = currentVersion
        ? `Up to date (V${currentVersion} stock) — skip`
        : "Unchanged by your mods — skip";
    }

    steps.push({
      board,
      required,
      action,
      reason,
      installedVersion: currentVersion,
      targetVersion,
      patchCount: patchLabels.length,
    });
  }

  let stepNum = 0;
  for (const s of steps) {
    s.stepIndex = s.required ? ++stepNum : null;
  }
  const requiredBoards = steps.filter((s) => s.required).map((s) => s.board);
  return { steps, requiredBoards };
}

/**
 * Check whether a recorded per-board run entry (`{ status, sha256 }`) applies
 * to the currently prepared image digest and current Dry Run / Live mode.
 */
export function resolveBoardRunStatus(runEntry, currentSha256 = "") {
  if (!runEntry || typeof runEntry !== "object" || !runEntry.status) return "";
  if (runEntry.status === "flashed" && !currentSha256) return "";
  if (runEntry.sha256 !== String(currentSha256 || "")) return "";
  return runEntry.status;
}

/**
 * Plain-English transition guidance when moving between boards during a
 * multi-board flash (highlighting the rear PGM switch safety transition).
 */
export function describeBoardTransition(prevBoard, nextBoard, allDone = false) {
  if (allDone) {
    if (prevBoard === "main") {
      return "All required boards complete! Power OFF, slide the rear PGM switch back RIGHT (normal), then power ON normally to verify Menu 18-01.";
    }
    return "All required boards complete! Confirm rear PGM switch is RIGHT (normal), then power cycle the radio to verify Menu 18-01.";
  }
  if (!nextBoard) return "";
  const nextLabel = nextBoard.toUpperCase();
  if (prevBoard === "main" && nextBoard !== "main") {
    return `Step complete! Before flashing ${nextLabel}: power OFF and slide the rear PGM switch back RIGHT (normal), then enter ${nextLabel} mode.`;
  }
  if (prevBoard && prevBoard !== "main" && nextBoard === "main") {
    return `Step complete! Before flashing MAIN: power OFF and slide the rear PGM switch LEFT, then turn supply ON.`;
  }
  return `Step complete! Power OFF and put the radio into ${nextLabel} entry mode for the next step.`;
}

export const UNCERTAIN_WRITE_STORAGE_KEY = "ft891-flash-uncertain-write";

/**
 * Format the trusted digest string required by 891flash's prepareImage():
 * `<board>:<lowercase-sha256>` (e.g. `main:ce63d753...`).
 */
export function formatExpectedDigest(target, sha256) {
  const cleanHash = String(sha256 || "").trim().toLowerCase();
  if (!cleanHash) return "";
  const cleanTarget = String(target || "").trim().toLowerCase();
  if (cleanTarget !== "main" && cleanTarget !== "panel" && cleanTarget !== "dsp") {
    throw new Error(`Unsupported flash target "${target}"`);
  }
  return `${cleanTarget}:${cleanHash}`;
}

/**
 * Isolate UI callbacks passed to 891flash so a display/DOM exception can never
 * interrupt an in-flight serial write.
 */
export function buildSafeFlashUi(logFn, progressFn) {
  return {
    log: (msg, level) => {
      try {
        if (typeof logFn === "function") logFn(msg, level);
      } catch {
        /* never let UI logging abort a flash transfer */
      }
    },
    progress: (frac, detail) => {
      try {
        if (typeof progressFn === "function") progressFn(frac, detail);
      } catch {
        /* never let progress bar updates abort a flash transfer */
      }
    },
  };
}

export function readUncertainWrite(storage = null) {
  try {
    const store = storage ?? globalThis.localStorage;
    const raw = store?.getItem?.(UNCERTAIN_WRITE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeUncertainWrite(record, storage = null) {
  try {
    const store = storage ?? globalThis.localStorage;
    store?.setItem?.(UNCERTAIN_WRITE_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* private mode / blocked storage / quota error */
  }
}

export function clearUncertainWrite(storage = null) {
  try {
    const store = storage ?? globalThis.localStorage;
    store?.removeItem?.(UNCERTAIN_WRITE_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Resolve the initial active workbench tab from URL hash and query params.
 * Direct visits default to the first tab ("backup"); deep-links with stack
 * selection query params (?mods=, ?preset=, ?code=, ?target=, or experimental)
 * jump straight to "flash" unless an explicit hash overrides them.
 */
export function resolveInitialFlashTab(hash = "", search = "") {
  const clean = String(hash || "").trim().toLowerCase();
  if (clean === "#backup" || clean === "#fram") return "backup";
  if (clean === "#flash") return "flash";
  if (clean === "#decode" || clean === "#decoder") return "decode";
  const params = new URLSearchParams(String(search || ""));
  if (
    params.has("mods") ||
    params.has("preset") ||
    params.has("code") ||
    params.has("target") ||
    params.has("enable-experimental-flashing")
  ) {
    return "flash";
  }
  return "backup";
}

/**
 * Temporary gate enabling the final live Erase & Flash button only when
 * `?enable-experimental-flashing` is present in the query string.
 */
export function isExperimentalFlashingEnabled(search = "") {
  const params = new URLSearchParams(String(search || ""));
  return params.has("enable-experimental-flashing");
}

/**
 * Pure button-state helper (unit-tested offline in test_wasm.mjs).
 */
export function resolveFlashButtonState({
  target = "main",
  hasPort = false,
  hasPreparedBoard = false,
  dryRun = true,
  liveConfirm = false,
  experimentalEnabled = false,
  busy = false,
}) {
  const boardLabel = String(target || "main").toUpperCase();
  if (busy) {
    return {
      disabled: true,
      isLiveWrite: !dryRun,
      label: dryRun ? `Running Dry Run (${boardLabel})…` : `Flashing ${boardLabel}…`,
      reason: "Operation in progress",
    };
  }
  if (dryRun) {
    return {
      disabled: !hasPort,
      isLiveWrite: false,
      label: `Connect & Dry Run (${boardLabel})`,
      reason: hasPort ? "" : "Select a CAT serial port first",
    };
  }
  if (!experimentalEnabled) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: `Erase & Flash ${boardLabel} (Disabled)`,
      reason:
        "Live browser flashing is temporarily disabled while bench verification is in progress.",
    };
  }
  const canLive = Boolean(hasPort && hasPreparedBoard && liveConfirm);
  return {
    disabled: !canLive,
    isLiveWrite: true,
    label: `Erase & Flash ${boardLabel}`,
    reason: !hasPort
      ? "Select a CAT serial port first"
      : !hasPreparedBoard
        ? `Load stock ${boardLabel} firmware first`
        : !liveConfirm
          ? "Check the confirmation box above before erasing flash"
          : "",
  };
}

/**
 * Separate selected catalog mod IDs into radio-tested vs. lab/simulator-only.
 */
export function classifySelectedMods(modIds, catalog = PATCH_CATALOG) {
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const radioTested = [];
  const labMods = [];
  for (const id of modIds || []) {
    const item = byId.get(id);
    if (!item) continue;
    if (item.status === "bench") radioTested.push(item);
    else labMods.push(item);
  }
  return { radioTested, labMods };
}

/**
 * Default on-radio `build-version` embedding: ON by default for any patched
 * build (any catalog mod or custom patch) so radios identify their exact
 * installed build in Menu 18-01, Version Info, and CAT `VS;`. Remains OFF for
 * Stock Only builds (empty mods and no custom patches).
 */
export function shouldDefaultEmbedBuildVersion(modIds, customCount = 0) {
  if (customCount > 0) return true;
  return Array.isArray(modIds) && modIds.length > 0;
}

/**
 * Parse flash.html query parameters (?code=, ?mods=, ?preset=, ?target=,
 * ?enable-experimental-flashing).
 */
export function parseFlashPageQuery(search = "") {
  const params = new URLSearchParams(String(search || ""));
  const experimentalEnabled = isExperimentalFlashingEnabled(search);
  const targetRaw = (params.get("target") || "").trim().toLowerCase();
  const target = targetRaw === "main" || targetRaw === "panel" || targetRaw === "dsp" ? targetRaw : "main";
  const embedRaw = (params.get("embed") || "").trim().toLowerCase();
  const explicitEmbed =
    embedRaw === "1" || embedRaw === "true"
      ? true
      : embedRaw === "0" || embedRaw === "false"
        ? false
        : null;
  const resolveEmbed = (mode, modIds, hasCustom = false) => {
    if (mode !== "patched") return false;
    if (explicitEmbed !== null) return explicitEmbed;
    return shouldDefaultEmbedBuildVersion(modIds, hasCustom ? 1 : 0);
  };
  const codeParam = (params.get("code") || "").trim();

  if (codeParam) {
    const decoded = decodeBuildCode(codeParam);
    const hasModsOrCustom = decoded.modIds.length > 0 || Boolean(decoded.custom);
    const mode = hasModsOrCustom ? "patched" : "stock";
    return {
      experimentalEnabled,
      target,
      mode,
      selectedIds: new Set(decoded.modIds),
      missingCustomPatch: Boolean(decoded.custom),
      embedBuildVersion: resolveEmbed(mode, decoded.modIds, Boolean(decoded.custom)),
      embedExplicitlySet: explicitEmbed !== null,
      decodedFromUrl: decoded,
    };
  }

  const resolved = resolveSelectionFromQuery(search, {
    includeNonSimulatable: true,
  });
  if (resolved.hasExplicitSelection) {
    const mode = resolved.patchIds.size > 0 ? "patched" : "stock";
    return {
      experimentalEnabled,
      target,
      mode,
      selectedIds: new Set(resolved.patchIds),
      missingCustomPatch: false,
      embedBuildVersion: resolveEmbed(mode, Array.from(resolved.patchIds), false),
      embedExplicitlySet: explicitEmbed !== null,
      decodedFromUrl: null,
      queryError: "",
    };
  }

  if (params.has("mods") || params.has("preset")) {
    const badVal = params.has("mods") ? `mods=${params.get("mods")}` : `preset=${params.get("preset")}`;
    return {
      experimentalEnabled,
      target,
      mode: "patched",
      selectedIds: new Set(),
      missingCustomPatch: false,
      embedBuildVersion: false,
      embedExplicitlySet: explicitEmbed !== null,
      decodedFromUrl: null,
      queryError: `Unrecognized URL selection (${badVal}). Choose a preset or mods explicitly below before preparing an image.`,
    };
  }

  // Default to Franco's radio-tested pack when landing directly on flash.html.
  const proven = DISTRIBUTION_PRESETS.find((p) => p.id === "franco-proven");
  const defaultIds = proven ? proven.patchIds : ["voltmeter", "bandupdown"];
  return {
    experimentalEnabled,
    target,
    mode: "patched",
    selectedIds: new Set(defaultIds),
    missingCustomPatch: false,
    embedBuildVersion: resolveEmbed("patched", defaultIds, false),
    embedExplicitlySet: explicitEmbed !== null,
    decodedFromUrl: null,
    queryError: "",
  };
}

function todayIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function downloadBlob(bytes, filename, mime = "application/octet-stream") {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ── Browser UI bootstrap (skipped cleanly when imported in Node tests) ───────

function initFlashUi() {
  const $ = (id) => document.getElementById(id);
  const hasWebSerial = typeof navigator !== "undefined" && "serial" in navigator;

  let initial;
  try {
    initial = parseFlashPageQuery(globalThis.location?.search || "");
  } catch (err) {
    initial = {
      ...parseFlashPageQuery(""),
      selectedIds: new Set(),
      embedBuildVersion: false,
      queryError: `Invalid URL build code: ${err.message || err}. Select a preset or mods explicitly below.`,
    };
  }

  const state = {
    experimentalEnabled: initial.experimentalEnabled,
    mode: initial.mode, // "stock" | "patched"
    selectedIds: initial.selectedIds,
    customPatches: [], // Array<{ name: string, doc: object }>
    missingCustomPatch: Boolean(initial.missingCustomPatch),
    queryError: String(initial.queryError || ""),
    lastConfirmedDigest: "",
    embedBuildVersion: Boolean(initial.embedBuildVersion),
    embedExplicitlySet: initial.embedExplicitlySet ?? false,
    target: initial.target, // "main" | "panel" | "dsp"
    manualTargetOverride: Boolean(
      new URLSearchParams(globalThis.location?.search || "").has("target")
    ),
    boardRunStatus: { main: null, panel: null, dsp: null },
    lastCompletedBoard: "",
    lastPlan: null,
    radioVersions: null,
    stockMain: null,
    stockPanel: null,
    stockDsp: null,
    stockMainName: "",
    stockPanelName: "",
    stockDspName: "",
    prepared: null, // result of prepareFlashingImages()
    preparedError: "",
    buildInfo: null, // result of encodeBuildCode()
    port: null,
    busy: false,
    framBusy: false,
    framAbort: null,
    memoryFramBackups: [], // session-only fallback if IndexedDB persistence fails
    latestBackup: null,
    changelogIndex: null,
    vendorMeta: null,
    lastDecoded: null,
    activeTab: resolveInitialFlashTab(
      globalThis.location?.hash || "",
      globalThis.location?.search || ""
    ),
  };

  const TAB_NAMES = ["backup", "flash", "decode"];

  function setActiveTab(name, { syncHash = true } = {}) {
    const next = TAB_NAMES.includes(name) ? name : "backup";
    state.activeTab = next;
    for (const tabName of TAB_NAMES) {
      const isSelected = tabName === next;
      const tabBtn = $(`tab-${tabName}`);
      const panelEl = $(`panel-${tabName}`);
      tabBtn.classList.toggle("active", isSelected);
      tabBtn.setAttribute("aria-selected", String(isSelected));
      panelEl.classList.toggle("hidden", !isSelected);
    }
    if (syncHash && globalThis.history?.replaceState && globalThis.location) {
      const base = `${globalThis.location.pathname}${globalThis.location.search}`;
      const defaultTab = resolveInitialFlashTab("", globalThis.location.search || "");
      const nextHash = next === defaultTab ? "" : `#${next}`;
      if (globalThis.location.hash !== nextHash) {
        globalThis.history.replaceState(null, "", `${base}${nextHash}`);
      }
    }
  }

  // Lazy-loaded 891flash WebSerial modules (gitignored, fetched at Pages build time)
  let flasherEnginePromise = null;
  async function loadFlasherEngine() {
    if (!flasherEnginePromise) {
      flasherEnginePromise = Promise.all([
        import("./vendor/891flash/transport.js"),
        import("./vendor/891flash/flash.js"),
      ])
        .then(([transportMod, flashMod]) => ({
          WebSerialTransport: transportMod.WebSerialTransport,
          flashFirmware: flashMod.flashFirmware,
          flashDsp: flashMod.flashDsp,
        }))
        .catch((err) => {
          flasherEnginePromise = null;
          throw new Error(
            `891flash WebSerial engine not loaded (${err.message}). ` +
              `If running locally, run "mise run fetch-web-flasher" first.`
          );
        });
    }
    return flasherEnginePromise;
  }

  function appendLog(msg, level = "") {
    const logEl = $("flash-log");
    const row = document.createElement("div");
    row.className = level ? `flash-log-line flash-log-${level}` : "flash-log-line";
    const ts = new Date().toLocaleTimeString();
    row.textContent = `${ts}  ${msg}`;
    logEl.appendChild(row);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function setProgress(fraction, detail = "") {
    $("flash-progress").value = Math.max(0, Math.min(1, Number(fraction) || 0));
    $("flash-progress-label").textContent = detail || `${Math.round((Number(fraction) || 0) * 100)}%`;
  }

  function updateSimulatorHandoffLink() {
    const ids = state.mode === "stock" ? [] : canonicalOrderPatchIds(Array.from(state.selectedIds));
    $("link-open-sim").href =
      ids.length > 0 ? `./simulator.html?mods=${encodeURIComponent(ids.join(","))}` : "./simulator.html?preset=stock";
  }

  function renderFirmwarePills() {
    const setPill = (id, label, ok) => {
      const el = $(id);
      el.textContent = label;
      el.className = ok ? "fw-pill ok" : "fw-pill";
    };
    setPill(
      "fw-pill-main",
      state.stockMain ? `MAIN 01-10: verified (${state.stockMainName || "loaded"})` : "MAIN 01-10: not loaded",
      Boolean(state.stockMain)
    );
    setPill(
      "fw-pill-panel",
      state.stockPanel ? `PANEL 01-01: verified (${state.stockPanelName || "loaded"})` : "PANEL 01-01: not loaded",
      Boolean(state.stockPanel)
    );
    setPill(
      "fw-pill-dsp",
      state.stockDsp ? `DSP 02-05: verified (${state.stockDspName || "loaded"})` : "DSP 02-05: not loaded",
      Boolean(state.stockDsp)
    );
    const anyLoaded = Boolean(state.stockMain || state.stockPanel || state.stockDsp);
    const coreLoaded = Boolean(state.stockMain && state.stockPanel);
    $("btn-fw-clear").classList.toggle("hidden", !anyLoaded);
    $("fw-dropzone").classList.toggle("hidden", coreLoaded);
    $("btn-fw-upload").textContent = anyLoaded ? "Upload / Replace…" : "Upload Firmware…";
  }

  function renderModeAndPresets() {
    const isStock = state.mode === "stock";
    $("flash-mode-stock").classList.toggle("active", isStock);
    $("flash-mode-stock").setAttribute("aria-pressed", String(isStock));
    $("flash-mode-patched").classList.toggle("active", !isStock);
    $("flash-mode-patched").setAttribute("aria-pressed", String(!isStock));

    const presetRow = $("flash-preset-row");
    presetRow.replaceChildren();
    presetRow.classList.toggle("hidden", isStock);
    if (!isStock) {
      for (const preset of DISTRIBUTION_PRESETS) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-ghost btn-sm";
        btn.textContent = preset.shortLabel;
        btn.title = preset.description;
        btn.addEventListener("click", () => {
          state.selectedIds = new Set(preset.patchIds);
          state.missingCustomPatch = false;
          state.queryError = "";
          state.manualTargetOverride = false;
          if (!state.embedExplicitlySet) {
            state.embedBuildVersion = shouldDefaultEmbedBuildVersion(
              preset.patchIds,
              state.customPatches.length
            );
          }
          renderAllPreparation();
        });
        presetRow.appendChild(btn);
      }
    }
  }

  function renderModList() {
    const container = $("flash-mod-list");
    const labBanner = $("lab-mod-warning");
    const countPill = $("flash-selected-count");
    container.replaceChildren();
    if (state.mode === "stock") {
      countPill.textContent = "Stock Only";
      countPill.className = "fw-pill";
      const msg = document.createElement("div");
      msg.className = "small muted";
      msg.textContent = "Stock Only selected — unmodified official Yaesu firmware will be prepared.";
      container.appendChild(msg);
      labBanner.classList.add("hidden");
      return;
    }

    const selectedCount = state.selectedIds.size + state.customPatches.length;
    countPill.textContent = `${selectedCount} ${selectedCount === 1 ? "mod" : "mods"} selected`;
    countPill.className = selectedCount > 0 ? "fw-pill ok" : "fw-pill";

    for (const grp of groupCatalogByCategory(PATCH_CATALOG)) {
      const section = document.createElement("div");
      section.className = "flash-mod-category";

      const head = document.createElement("div");
      head.className = "catalog-group-head flash-mod-cat-head";
      const title = document.createElement("span");
      title.className = "catalog-group-title";
      title.textContent = grp.category;
      const grpSelected = grp.items.filter((m) => state.selectedIds.has(m.id)).length;
      const count = document.createElement("span");
      count.className = "catalog-group-count";
      count.textContent =
        grpSelected > 0
          ? `${grpSelected}/${grp.items.length} selected`
          : `${grp.items.length} ${grp.items.length === 1 ? "mod" : "mods"}`;
      const rule = document.createElement("span");
      rule.className = "catalog-group-rule";
      rule.setAttribute("aria-hidden", "true");
      head.append(title, count, rule);
      section.appendChild(head);

      const grid = document.createElement("div");
      grid.className = "flash-mod-group-grid";
      for (const item of grp.items) {
        const checked = state.selectedIds.has(item.id);
        const card = document.createElement("article");
        card.className = "flash-mod-card" + (checked ? " is-selected" : "");

        const body = document.createElement("label");
        body.className = "flash-mod-card-body";

        const top = document.createElement("div");
        top.className = "flash-mod-card-top";
        const inp = document.createElement("input");
        inp.type = "checkbox";
        inp.className = "flash-mod-checkbox";
        inp.checked = checked;
        inp.dataset.modId = item.id;
        inp.addEventListener("change", (ev) => {
          const res = togglePatchSelection(
            state.selectedIds,
            item.id,
            ev.target.checked,
            { includeNonSimulatable: true }
          );
          state.selectedIds = res.nextIds;
          state.queryError = "";
          state.manualTargetOverride = false;
          if (!state.embedExplicitlySet) {
            state.embedBuildVersion = shouldDefaultEmbedBuildVersion(
              Array.from(state.selectedIds),
              state.customPatches.length
            );
          }
          renderAllPreparation();
        });

        const badges = document.createElement("div");
        badges.className = "flash-mod-badges";
        const stBadge = document.createElement("span");
        stBadge.className = `status-badge ${item.status === "bench" ? "badge-bench" : "badge-cpu"}`;
        stBadge.textContent = item.statusLabel;
        badges.appendChild(stBadge);
        for (const b of item.boards || []) {
          const bb = document.createElement("span");
          bb.className = "status-badge badge-board";
          bb.textContent = b;
          badges.appendChild(bb);
        }
        if (item.inRecommended) {
          const rb = document.createElement("span");
          rb.className = "pill pill-cyan flash-rec-pill";
          rb.textContent = "★ Rec";
          rb.title = "Included in Recommended Mod Pack";
          badges.appendChild(rb);
        }

        const isK4VZ = String(item.author || "").includes("(K4VZ)");
        const csTag = document.createElement("span");
        csTag.className = `callsign-tag ${isK4VZ ? "callsign-k4vz" : "callsign-n1rwj"} flash-mod-callsign`;
        csTag.textContent = isK4VZ ? "K4VZ" : "N1RWJ";
        csTag.title = item.author || "";

        top.append(inp, badges, csTag);

        const nameEl = document.createElement("div");
        nameEl.className = "flash-mod-card-title";
        nameEl.textContent = item.name;

        const descEl = document.createElement("div");
        descEl.className = "flash-mod-card-desc";
        descEl.textContent = item.solution || item.painPoint || "";

        body.append(top, nameEl, descEl);

        const notes = [];
        if (item.requires?.length) {
          notes.push(
            `Requires ${item.requires.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
          );
        }
        if (item.conflicts?.length) {
          notes.push(
            `Replaces ${item.conflicts.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
          );
        }
        if (item.recommendedNote) {
          notes.push(item.recommendedNote);
        }
        if (notes.length > 0) {
          const noteEl = document.createElement("div");
          noteEl.className = "flash-mod-card-note muted";
          noteEl.textContent = notes.join(" · ");
          body.appendChild(noteEl);
        }

        const foot = document.createElement("div");
        foot.className = "flash-mod-card-foot";
        const fpEl = document.createElement("span");
        fpEl.className = "mono muted flash-mod-footprint";
        fpEl.textContent = item.footprint || "";

        const links = document.createElement("div");
        links.className = "flash-mod-card-links";
        if (item.simulatable) {
          const simLink = document.createElement("a");
          simLink.className = "flash-mod-link";
          const demoQ = item.demoId ? `&demo=${encodeURIComponent(item.demoId)}` : "";
          simLink.href = `./simulator.html?mods=${encodeURIComponent(item.id)}${demoQ}`;
          simLink.target = "_blank";
          simLink.rel = "noopener";
          simLink.textContent = "Try in Sim →";
          links.appendChild(simLink);
        }
        const detailsLink = document.createElement("a");
        detailsLink.className = "flash-mod-link";
        detailsLink.href = `./mods.html#mod-${encodeURIComponent(item.id)}`;
        detailsLink.target = "_blank";
        detailsLink.rel = "noopener";
        detailsLink.title = `Read ${item.name} details on the Mods page`;
        detailsLink.textContent = "Details";
        links.appendChild(detailsLink);
        if (item.docUrl) {
          const srcLink = document.createElement("a");
          srcLink.className = "flash-mod-link";
          srcLink.href = item.docUrl;
          srcLink.target = "_blank";
          srcLink.rel = "noopener";
          srcLink.title = `View ${item.name} source & documentation`;
          srcLink.textContent = "Source ↗";
          links.appendChild(srcLink);
        }

        foot.append(fpEl, links);
        card.append(body, foot);
        grid.appendChild(card);
      }
      section.appendChild(grid);
      container.appendChild(section);
    }

    const { labMods } = classifySelectedMods(Array.from(state.selectedIds));
    const willEmbedBuildVersion =
      state.embedBuildVersion && (state.selectedIds.size > 0 || state.customPatches.length > 0);
    if (labMods.length > 0 || state.customPatches.length > 0 || willEmbedBuildVersion) {
      const names = labMods.map((m) => m.shortName);
      if (willEmbedBuildVersion) {
        names.push("Build Version Identity (Menu 18-01 / 0x71 / CAT VS; — simulator-tested)");
      }
      if (state.customPatches.length > 0) {
        names.push(`${state.customPatches.length} custom patch(es)`);
      }
      labBanner.textContent =
        `Lab / unbenchtested mods included (${names.join(", ")}). ` +
        `Flashing is allowed for bench testing — keep a verified radio backup and review bench cards before TX tests.`;
      labBanner.classList.remove("hidden");
    } else {
      labBanner.classList.add("hidden");
    }
  }

  function renderCustomPatchList() {
    const list = $("custom-patch-list");
    list.replaceChildren();
    if (state.queryError) {
      state.preparedError = state.queryError;
      renderPreparedArtifact();
      return;
    }

    if (state.mode === "patched" && state.missingCustomPatch && state.customPatches.length === 0) {
      const chip = document.createElement("span");
      chip.className = "flash-custom-chip";
      chip.textContent = "Missing custom patch from link — upload .patch.json or dismiss ";
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.className = "flash-chip-remove";
      dismiss.setAttribute("aria-label", "Proceed without missing custom patch");
      dismiss.title = "Proceed without missing custom patch";
      dismiss.textContent = "×";
      dismiss.addEventListener("click", () => {
        state.missingCustomPatch = false;
        renderAllPreparation();
      });
      chip.appendChild(dismiss);
      list.appendChild(chip);
    }
    state.customPatches.forEach((entry, idx) => {
      const chip = document.createElement("span");
      chip.className = "flash-custom-chip";
      chip.textContent = entry.name + " ";
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "flash-chip-remove";
      rm.setAttribute("aria-label", `Remove ${entry.name}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.customPatches.splice(idx, 1);
        renderAllPreparation();
      });
      chip.appendChild(rm);
      list.appendChild(chip);
    });
  }

  function renderRadioSnapshotBar() {
    const bar = $("radio-snapshot-bar");
    bar.replaceChildren();
    const rv = state.radioVersions;
    if (!rv || (!rv.ver && !rv.vsReply && !rv.idReply)) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const title = document.createElement("div");
    title.className = "small muted flash-eyebrow";
    title.textContent = "Detected Radio Versions (used to plan which boards need flashing)";
    const pills = document.createElement("div");
    pills.className = "flash-fw-pills";
    let mainText = rv.boardStates?.main?.writtenThisSession
      ? "MAIN: modified in this session (re-inspect to refresh)"
      : rv.ver?.main
        ? `MAIN: V${rv.ver.main} (Stock)`
        : "MAIN: detected";
    if (rv.vsReply) {
      try {
        const vs = parseVsReply(rv.vsReply);
        if (vs.supported) {
          mainText = `MAIN: ${vs.code} (${vs.modIds.length} ${vs.modIds.length === 1 ? "mod" : "mods"})`;
        }
      } catch {
        /* fallback */
      }
    }
    const items = [
      { text: mainText, ok: !rv.boardStates?.main?.writtenThisSession },
      ...(rv.ver?.panel
        ? [{ text: `PANEL: V${rv.ver.panel}`, ok: rv.ver.panel === STOCK_BOARD_VERSIONS.panel }]
        : rv.boardStates?.panel?.writtenThisSession
          ? [{ text: "PANEL: modified in this session", ok: false }]
          : []),
      ...(rv.ver?.dsp
        ? [{ text: `DSP: V${rv.ver.dsp}`, ok: rv.ver.dsp === STOCK_BOARD_VERSIONS.dsp }]
        : rv.boardStates?.dsp?.writtenThisSession
          ? [{ text: "DSP: modified in this session", ok: false }]
          : []),
    ];
    for (const it of items) {
      const sp = document.createElement("span");
      sp.className = it.ok ? "fw-pill ok" : "fw-pill";
      sp.textContent = it.text;
      pills.appendChild(sp);
    }
    bar.append(title, pills);
  }

  function syncSelectedBoardArtifactUi() {
    const board = state.prepared?.boards?.[state.target] || null;
    const ext = state.target === "dsp" ? "dat" : "bin";
    $("btn-download-bin").textContent = `Download ${state.target.toUpperCase()} (.${ext})`;
    // Always bind live-write confirmation to the exact current prepared bytes.
    const digestKey = board ? formatExpectedDigest(state.target, board.sha256) : "";
    if (digestKey !== state.lastConfirmedDigest) {
      $("chk-confirm-erase").checked = false;
      state.lastConfirmedDigest = digestKey;
    }
    $("live-write-confirm-digest").textContent = digestKey || "No prepared image for selected board";
    if (board) {
      $("prepared-sha256").textContent = `${board.sha256} (${board.modified ? "patched" : "stock"})`;
      $("btn-download-bin").disabled = false;
      $("btn-download-manifest").disabled = false;
    } else {
      $("prepared-sha256").textContent = state.preparedError
        ? "Fix stack error above"
        : `Load stock ${state.target.toUpperCase()} firmware to prepare`;
      $("btn-download-bin").disabled = true;
      $("btn-download-manifest").disabled = true;
    }
  }

  function renderFlashingPlan() {
    const plan = computeFlashingPlan({
      mode: state.mode,
      selectedIds: state.selectedIds,
      customPatches: state.customPatches,
      embedBuildVersion: state.embedBuildVersion,
      prepared: state.prepared,
      radioVersions: state.radioVersions,
    });
    state.lastPlan = plan;

    const prevTarget = state.target;
    if (
      !state.manualTargetOverride &&
      plan.requiredBoards.length > 0 &&
      !plan.requiredBoards.includes(state.target)
    ) {
      state.target = plan.requiredBoards[0];
    }
    if (state.target !== prevTarget) {
      syncSelectedBoardArtifactUi();
    }

    const totalReq = plan.requiredBoards.length;
    const isDryRunMode = Boolean($("chk-dry-run")?.checked);
    const runStatusFor = (b) =>
      resolveBoardRunStatus(state.boardRunStatus[b], state.prepared?.boards?.[b]?.sha256 || "");
    const isBoardComplete = (b) => {
      const st = runStatusFor(b);
      return isDryRunMode ? Boolean(st) : st === "flashed";
    };
    const doneReq = plan.requiredBoards.filter(isBoardComplete).length;
    const summaryEl = $("flash-plan-summary");
    if (totalReq === 0) {
      summaryEl.textContent = "All boards up to date";
      summaryEl.className = "fw-pill ok";
    } else {
      const seq = plan.requiredBoards.map((b) => b.toUpperCase()).join(" → ");
      summaryEl.textContent =
        doneReq > 0
          ? `${doneReq}/${totalReq} complete (${seq})`
          : `${totalReq} ${totalReq === 1 ? "board" : "boards"} to flash: ${seq}`;
      summaryEl.className = doneReq === totalReq ? "fw-pill ok" : "fw-pill";
    }

    for (const step of plan.steps) {
      const t = step.board;
      const btn = $(`target-${t}`);
      const active = state.target === t;
      const runState = runStatusFor(t);
      btn.classList.toggle("active", active);
      btn.classList.toggle("is-optional", !step.required);
      btn.classList.toggle("is-done", Boolean(runState));
      btn.setAttribute("aria-pressed", String(active));

      const numEl = $(`plan-step-num-${t}`);
      numEl.textContent = step.required ? `Step ${step.stepIndex} of ${totalReq}` : "Optional";

      const badge = $(`target-badge-${t}`);
      if (runState === "flashed") {
        badge.textContent = "Flashed ✓";
        badge.className = "flash-plan-status is-ok";
      } else if (runState === "dry-run") {
        badge.textContent = "Dry Run ✓";
        badge.className = "flash-plan-status is-dry";
      } else if (step.required) {
        badge.textContent = active ? "Selected" : "Required";
        badge.className = "flash-plan-status is-req";
      } else {
        badge.textContent = "Skip";
        badge.className = "flash-plan-status";
      }

      $(`plan-reason-${t}`).textContent = step.reason;
      const svgNode = $(`svg-node-${t}`);
      if (svgNode) {
        svgNode.classList.toggle("is-active", active);
      }
    }

    const banner = $("flash-transition-banner");
    const msgEl = $("flash-transition-msg");
    const nextBtn = $("btn-next-board");
    const nextPending = plan.requiredBoards.find((b) => !isBoardComplete(b)) || null;
    if (state.lastCompletedBoard && isBoardComplete(state.lastCompletedBoard)) {
      if (!nextPending) {
        msgEl.textContent = describeBoardTransition(state.lastCompletedBoard, null, true);
        nextBtn.classList.add("hidden");
        banner.classList.remove("hidden");
      } else if (nextPending !== state.target) {
        msgEl.textContent = describeBoardTransition(state.lastCompletedBoard, nextPending, false);
        nextBtn.textContent = `Next Step: ${nextPending.toUpperCase()} →`;
        nextBtn.dataset.nextBoard = nextPending;
        nextBtn.classList.remove("hidden");
        banner.classList.remove("hidden");
      } else {
        banner.classList.add("hidden");
      }
    } else {
      banner.classList.add("hidden");
    }

    $("entry-instructions").textContent = BOARD_ENTRY[state.target];
    $("chk-readback").disabled = state.target === "dsp" || $("chk-dry-run").checked;
    updateActionControls();
  }

  function renderTargetControls() {
    renderFlashingPlan();
  }

  function syncBuildInfo() {
    const isPatched = state.mode === "patched";
    const activeIds = isPatched
      ? canonicalOrderPatchIds(Array.from(state.selectedIds), {
          includeNonSimulatable: true,
        })
      : [];
    const hasCustom = isPatched && (state.customPatches.length > 0 || state.missingCustomPatch);
    const hasModsOrCustom = activeIds.length > 0 || hasCustom;
    $("embed-build-version-row").classList.toggle("hidden", !isPatched || !hasModsOrCustom);
    $("chk-embed-build-version").checked = Boolean(state.embedBuildVersion);
    $("build-code-label").textContent = !hasModsOrCustom
      ? "Build Code (Stock Firmware)"
      : state.embedBuildVersion
        ? "Build Code (embedded in Menu 18-01 MAIN · 0x71 Version Info · CAT VS;)"
        : "Build Code (manifest & shareable link only — on-radio embedding off)";
    try {
      if (activeIds.length === 0 && !hasCustom) {
        state.buildInfo = null;
        $("build-code-display").textContent = "V01-10 (Stock)";
      } else {
        state.buildInfo = encodeBuildCode({
          date: todayIsoLocal(),
          modIds: activeIds,
          custom: hasCustom,
        });
        $("build-code-display").textContent = `${state.buildInfo.code} (v${state.buildInfo.version})`;
      }
    } catch (e) {
      state.buildInfo = null;
      $("build-code-display").textContent = `Custom (${e.message})`;
    }
    return { activeIds, hasCustom };
  }

  function renderBundleSummaryHint() {
    const hintEl = $("bundle-summary-hint");
    const boardsReady = ["main", "panel", "dsp"].filter((k) => Boolean(state.prepared?.boards?.[k]));
    const hasAnyBoard = boardsReady.length > 0;
    $("btn-download-bundle").disabled = !hasAnyBoard;
    $("btn-go-backup").classList.toggle("hidden", Boolean(state.latestBackup));
    $("btn-backup-download-bundle").classList.toggle(
      "hidden",
      !(hasAnyBoard && Boolean(state.latestBackup))
    );
    if (!hasAnyBoard) {
      hintEl.textContent =
        "Load stock firmware above to export a self-contained ZIP bundle (prepared firmware + manifest + README" +
        (state.latestBackup ? " + your latest verified radio backup)." : ").");
      return;
    }
    const parts = [
      `${boardsReady.map((b) => b.toUpperCase()).join(" + ")} firmware`,
      "manifest.json (repo versions & SHA-256s)",
      "README.txt",
    ];
    if (state.customPatches.length > 0) {
      parts.push(`${state.customPatches.length} custom patch(es)`);
    }
    if (state.latestBackup) {
      parts.push("latest verified radio backup");
      hintEl.textContent = `Bundle ZIP includes: ${parts.join(" · ")}.`;
    } else {
      hintEl.textContent = `Bundle ZIP includes: ${parts.join(" · ")}. Capture a Backup first to include your radio’s calibration & settings.`;
    }
  }

  function renderPreparedArtifact() {
    const errEl = $("stack-error-banner");
    if (state.preparedError) {
      errEl.textContent = state.preparedError;
      errEl.classList.remove("hidden");
    } else {
      errEl.classList.add("hidden");
    }

    syncBuildInfo();

    const boardSummaryEl = $("build-board-summary");
    boardSummaryEl.replaceChildren();
    for (const k of ["main", "panel", "dsp"]) {
      const b = state.prepared?.boards?.[k] || null;
      const pill = document.createElement("span");
      if (!b) {
        pill.className = "fw-pill";
        pill.textContent = `${k.toUpperCase()}: load stock firmware`;
      } else if (b.modified) {
        pill.className = "fw-pill ok";
        pill.textContent = `${k.toUpperCase()}: Patched (${b.appliedPatches.length} ${b.appliedPatches.length === 1 ? "patch" : "patches"})`;
      } else {
        pill.className = "fw-pill";
        pill.textContent = `${k.toUpperCase()}: Stock (unchanged)`;
      }
      boardSummaryEl.appendChild(pill);
    }

    // Re-evaluate plan first so auto-selected target reflects the new stack
    renderFlashingPlan();
    syncSelectedBoardArtifactUi();
    renderBundleSummaryHint();
    updateActionControls();
  }

  // Lazy-loaded bundled build-version template patch (Menu 18-01 / 0x71 / CAT VS;)
  let buildVersionPatchPromise = null;
  function fetchBuildVersionPatchJson() {
    if (!buildVersionPatchPromise) {
      buildVersionPatchPromise = fetch("./patches/build-version.patch.json", { cache: "no-cache" })
        .then((resp) => {
          if (!resp.ok) {
            throw new Error(`Failed to fetch build-version.patch.json: HTTP ${resp.status}`);
          }
          return resp.json();
        })
        .catch((err) => {
          buildVersionPatchPromise = null;
          throw err;
        });
    }
    return buildVersionPatchPromise;
  }

  let prepareSeq = 0;
  async function recomputePreparedImages() {
    const seq = ++prepareSeq;
    state.prepared = null;
    state.preparedError = "";

    if (state.queryError) {
      state.preparedError = state.queryError;
      renderPreparedArtifact();
      return;
    }

    if (state.mode === "patched" && state.missingCustomPatch && state.customPatches.length === 0) {
      state.preparedError =
        "This link or build code included custom local patch(es) that cannot be reconstructed from a URL. " +
        "Upload the original custom .patch.json file(s) above, dismiss the missing-custom-patch chip to prepare only the selected catalog mods, or switch to Stock Only.";
      renderPreparedArtifact();
      return;
    }

    if (!state.stockMain && !state.stockPanel && !state.stockDsp) {
      renderPreparedArtifact();
      return;
    }

    try {
      const { activeIds, hasCustom } = syncBuildInfo();
      const buildDate = todayIsoLocal();
      const buildInfoSnapshot = state.buildInfo ? { ...state.buildInfo } : null;
      const embedSnapshot = state.mode === "patched" && Boolean(state.embedBuildVersion);
      const patchDocs = [];
      const patchMetas = {};
      if (state.mode === "patched") {
        for (const id of activeIds) {
          const { doc, rawBytes } = await fetchCatalogPatchEntry(id);
          if (seq !== prepareSeq) return;
          const normalized = { ...doc, id: doc.id || id };
          patchDocs.push(normalized);
          patchMetas[id] = {
            version: typeof doc.version === "string" ? doc.version : "",
            sha256: await sha256Hex(rawBytes),
          };
        }
        for (const cp of state.customPatches) {
          patchDocs.push(cp.doc);
        }
      }
      let buildVersion = null;
      if (
        state.mode === "patched" &&
        state.embedBuildVersion &&
        state.stockMain &&
        patchDocs.length > 0 &&
        buildInfoSnapshot
      ) {
        const bvDoc = await fetchBuildVersionPatchJson();
        if (seq !== prepareSeq) return;
        buildVersion = {
          patchDoc: bvDoc,
          date: buildDate,
          code: buildInfoSnapshot.code,
          extendedCode: buildInfoSnapshot.extendedCode,
          commit: buildInfoSnapshot.commitSuffix || "",
          modIds: activeIds,
          custom: hasCustom,
        };
      }
      const res = await prepareFlashingImages(
        {
          stockMain: state.stockMain,
          stockPanel: state.stockPanel,
          stockDsp: state.stockDsp,
        },
        patchDocs,
        { buildVersion }
      );
      if (seq !== prepareSeq) return;
      state.prepared = {
        ...res,
        buildDate,
        buildInfo: buildInfoSnapshot,
        embedBuildVersion: embedSnapshot,
        patchMetas,
      };
    } catch (err) {
      if (seq !== prepareSeq) return;
      state.preparedError = err.message || String(err);
    }
    renderPreparedArtifact();
  }

  function renderAllPreparation() {
    renderModeAndPresets();
    renderModList();
    renderCustomPatchList();
    updateSimulatorHandoffLink();
    syncBuildInfo();
    recomputePreparedImages();
  }

  function updateActionControls() {
    const dryRun = $("chk-dry-run").checked;
    const liveConfirm = $("chk-confirm-erase").checked;
    const hasPreparedBoard = Boolean(state.prepared?.boards?.[state.target]);

    $("experimental-mode-pill").classList.toggle("hidden", !state.experimentalEnabled);
    $("live-write-gate-notice").classList.toggle("hidden", state.experimentalEnabled);
    $("live-write-danger").classList.toggle("hidden", dryRun || !state.experimentalEnabled);
    $("chk-readback").disabled = state.target === "dsp" || dryRun;

    const btnState = resolveFlashButtonState({
      target: state.target,
      hasPort: Boolean(state.port),
      hasPreparedBoard,
      dryRun,
      liveConfirm,
      experimentalEnabled: state.experimentalEnabled,
      busy: state.busy,
    });
    const btn = $("btn-run-flash");
    btn.disabled = btnState.disabled;
    btn.textContent = btnState.label;
    btn.title = btnState.reason || "";
    btn.classList.toggle("btn-danger", btnState.isLiveWrite && !btnState.disabled);
    btn.classList.toggle("btn-primary", !btnState.isLiveWrite || btnState.disabled);
  }

  // ── Firmware File Loading ──────────────────────────────────────────────────

  async function handleFirmwareFiles(fileList) {
    const errEl = $("fw-error");
    errEl.classList.add("hidden");
    try {
      for (const file of Array.from(fileList || [])) {
        const lower = file.name.toLowerCase();
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (lower.endsWith(".zip")) {
          const ext = await extractYaesuFirmwareZip(bytes);
          state.stockMain = ext.mainBytes;
          state.stockPanel = ext.panelBytes;
          state.stockMainName = ext.mainName;
          state.stockPanelName = ext.panelName;
          if (ext.dspVerified && ext.dspBytes) {
            state.stockDsp = ext.dspBytes;
            state.stockDspName = ext.dspName;
          }
          await saveCachedFirmware({
            mainBytes: state.stockMain,
            panelBytes: state.stockPanel,
            mainName: state.stockMainName,
            panelName: state.stockPanelName,
            dspBytes: state.stockDsp,
            dspName: state.stockDspName,
          });
          appendLog(
            `Loaded Yaesu ZIP: ${ext.mainName}, ${ext.panelName}` +
              (ext.dspVerified ? `, ${ext.dspName}` : ""),
            "ok"
          );
        } else if (lower.endsWith(".dat")) {
          const hash = await sha256Hex(bytes);
          if (bytes.length !== STOCK_FINGERPRINTS.dsp.size || hash !== STOCK_FINGERPRINTS.dsp.sha256) {
            throw new Error(`${file.name}: does not match stock DSP 02-05 SHA-256`);
          }
          state.stockDsp = bytes;
          state.stockDspName = file.name;
          if (state.stockMain && state.stockPanel) {
            await saveCachedFirmware({
              mainBytes: state.stockMain,
              panelBytes: state.stockPanel,
              mainName: state.stockMainName,
              panelName: state.stockPanelName,
              dspBytes: state.stockDsp,
              dspName: state.stockDspName,
            });
          }
          appendLog(`Loaded verified DSP 02-05 (${file.name})`, "ok");
        } else if (lower.endsWith(".sfl") || lower.endsWith(".bin")) {
          const decoded = decodeFirmwareFile(bytes, file.name).bytes;
          const hash = await sha256Hex(decoded);
          if (hash === STOCK_FINGERPRINTS.main.sha256) {
            state.stockMain = decoded;
            state.stockMainName = file.name;
          } else if (hash === STOCK_FINGERPRINTS.panel.sha256) {
            state.stockPanel = decoded;
            state.stockPanelName = file.name;
          } else {
            throw new Error(`${file.name}: SHA-256 does not match stock MAIN 01-10 or PANEL 01-01`);
          }
          if (state.stockMain && state.stockPanel) {
            await saveCachedFirmware({
              mainBytes: state.stockMain,
              panelBytes: state.stockPanel,
              mainName: state.stockMainName,
              panelName: state.stockPanelName,
              dspBytes: state.stockDsp,
              dspName: state.stockDspName,
            });
          }
          appendLog(`Loaded verified ${file.name}`, "ok");
        }
      }
      renderFirmwarePills();
      recomputePreparedImages();
    } catch (err) {
      errEl.textContent = err.message || String(err);
      errEl.classList.remove("hidden");
    }
  }

  // ── Step 0 FRAM Backup UI ──────────────────────────────────────────────────

  async function renderFramBackups() {
    const persisted = await listFramBackups();
    const persistedIds = new Set(persisted.map((r) => r.id));
    const backups = [
      ...state.memoryFramBackups.filter((r) => !persistedIds.has(r.id)),
      ...persisted,
    ].sort((a, b) => b.capturedAt - a.capturedAt);

    const badge = $("fram-backup-badge");
    const listEl = $("fram-backup-list");
    listEl.replaceChildren();
    if (backups.length === 0) {
      state.latestBackup = null;
      badge.textContent = "Recommended";
      badge.title = "Capture a read-only radio backup before your first flash";
      badge.className = "fw-pill";
      renderBundleSummaryHint();
      return;
    }
    const latest = backups[0];
    state.latestBackup = latest;
    // Keep historical backup radioVersions as backup metadata only; never treat
    // a past session's pre-flash snapshot as live radio state for skipping boards.
    renderBundleSummaryHint();
    if (latest.sessionOnly) {
      badge.textContent = latest.downloaded ? "Downloaded" : "Download .bin!";
      badge.title = latest.downloaded
        ? `Session-only backup downloaded (${latest.sha256.slice(0, 12)}…)`
        : `NOT persisted in browser storage — download .bin now (${latest.sha256.slice(0, 12)}…)`;
      badge.className = latest.downloaded ? "fw-pill ok" : "fw-pill";
    } else {
      badge.textContent = "Saved ✓";
      badge.title = `Verified radio backup saved (${latest.sha256.slice(0, 12)}…)`;
      badge.className = "fw-pill ok";
    }

    for (const rec of backups) {
      const row = document.createElement("div");
      row.className = "flash-backup-row";
      const dateStr = new Date(rec.capturedAt).toISOString().slice(0, 19).replace("T", " ") + " UTC";
      const storageNote = rec.sessionOnly
        ? rec.downloaded
          ? "session-only (IndexedDB unavailable) · downloaded"
          : "NOT saved in browser storage — download now!"
        : rec.downloaded
          ? "saved in browser · downloaded"
          : "saved in browser only";
      const info = document.createElement("div");
      info.className = "small";
      const dateStrong = document.createElement("strong");
      dateStrong.textContent = dateStr;
      const hashCode = document.createElement("code");
      hashCode.textContent = `${String(rec.sha256 || "").slice(0, 12)}…`;
      const metaSpan = document.createElement("span");
      metaSpan.className = rec.sessionOnly && !rec.downloaded ? "flash-warn-text" : "muted";
      const idPart = rec.radioIdentity ? ` · ${rec.radioIdentity}` : "";
      metaSpan.textContent = `32,768 B · arena ${rec.arenaUsedBytes} B${idPart} · ${storageNote}`;
      info.append(
        dateStrong,
        document.createTextNode(" · "),
        hashCode,
        document.createTextNode(" · "),
        metaSpan,
      );

      const btns = document.createElement("div");
      btns.className = "flash-backup-btns";
      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = rec.downloaded ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm";
      dlBtn.textContent = rec.pass2Bytes ? "Download Pass 1" : "Download .bin";
      dlBtn.addEventListener("click", async () => {
        const ymd = new Date(rec.capturedAt).toISOString().slice(0, 10).replace(/-/g, "");
        downloadBlob(rec.bytes, `ft891-fram-pass1-${ymd}-${rec.sha256.slice(0, 8)}.bin`);
        if (rec.sessionOnly) {
          rec.downloaded = true;
        } else {
          await markFramBackupDownloaded(rec.id);
        }
        renderFramBackups();
      });
      btns.appendChild(dlBtn);
      if (rec.pass2Bytes) {
        const dl2Btn = document.createElement("button");
        dl2Btn.type = "button";
        dl2Btn.className = "btn btn-ghost btn-sm";
        dl2Btn.textContent = "Download Pass 2";
        dl2Btn.addEventListener("click", () => {
          const ymd = new Date(rec.capturedAt).toISOString().slice(0, 10).replace(/-/g, "");
          downloadBlob(rec.pass2Bytes, `ft891-fram-pass2-${ymd}-${rec.sha256.slice(0, 8)}.bin`);
        });
        btns.appendChild(dl2Btn);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-ghost btn-sm";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (rec.sessionOnly) {
          state.memoryFramBackups = state.memoryFramBackups.filter((r) => r.id !== rec.id);
        } else {
          await deleteFramBackup(rec.id);
        }
        renderFramBackups();
      });
      btns.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(btns);
      listEl.appendChild(row);
    }
  }

  async function runFramBackup() {
    if (!hasWebSerial) {
      $("fram-status-msg").textContent = "WebSerial is required to back up the radio over USB.";
      return;
    }
    state.framBusy = true;
    state.framAbort = new AbortController();
    $("btn-fram-capture").disabled = true;
    $("btn-fram-cancel").classList.remove("hidden");
    $("fram-progress-wrap").classList.remove("hidden");
    $("fram-progress").value = 0;
    $("fram-status-msg").textContent = "Select the Enhanced USB CAT port…";

    try {
      const port = state.port || (await navigator.serial.requestPort());
      state.port = port;
      renderPortStatus();
      const baud = Number($("fram-baud").value) || 38400;
      const transport = new WebSerialCatTransport(port, { stopBits: 2 });
      const result = await captureVerifiedFramBackup(transport, {
        baud,
        signal: state.framAbort.signal,
        onLog: appendLog,
        onProgress: (frac, info) => {
          $("fram-progress").value = frac;
          $("fram-progress-label").textContent =
            `Pass ${info.passIndex}/${info.totalPasses} · ${Math.round(frac * 100)}% (0x${info.addr.toString(16).padStart(4, "0")})`;
        },
      });
      const saved = await saveFramBackup(result);
      if (result.radioVersions) {
        state.radioVersions = mergeRadioVersionsSnapshot(state.radioVersions, result.radioVersions);
        renderRadioSnapshotBar();
        renderPreparedArtifact();
      }
      if (saved) {
        $("fram-status-msg").textContent =
          `Verified 2-pass radio backup saved locally in browser (SHA-256 ${result.sha256.slice(0, 16)}…). Download Pass 1 & Pass 2 below to keep offline copies.`;
        const ymd = new Date(result.capturedAt).toISOString().slice(0, 10).replace(/-/g, "");
        downloadBlob(result.bytes, `ft891-fram-pass1-${ymd}-${result.sha256.slice(0, 8)}.bin`);
        await markFramBackupDownloaded(saved.id);
      } else {
        const memRecord = {
          id: `fram-mem-${result.capturedAt}-${result.sha256.slice(0, 8)}`,
          bytes: result.bytes,
          pass2Bytes: result.pass2Bytes,
          sha256: result.sha256,
          arenaUsedBytes: result.arenaUsedBytes,
          baud: result.baud,
          radioIdentity: result.radioIdentity,
          radioVersions: result.radioVersions || null,
          capturedAt: result.capturedAt,
          downloaded: false,
          sessionOnly: true,
        };
        state.memoryFramBackups.unshift(memRecord);
        $("fram-status-msg").textContent =
          `WARNING: Browser storage could not persist this backup (SHA-256 ${result.sha256.slice(0, 16)}…). ` +
          `The capture is kept in this tab — click Download below and verify the downloaded file before closing or flashing.`;
        appendLog("WARNING: IndexedDB unavailable; FRAM backup retained in memory only — download .bin manually.", "err");
      }
      await renderFramBackups();
    } catch (err) {
      $("fram-status-msg").textContent = `Backup stopped: ${err.message || err}`;
      appendLog(`FRAM backup error: ${err.message || err}`, "err");
    } finally {
      state.framBusy = false;
      state.framAbort = null;
      $("btn-fram-capture").disabled = false;
      $("btn-fram-cancel").classList.add("hidden");
      updateActionControls();
    }
  }

  // ── Version Decoder & "What's New For Me?" ─────────────────────────────────

  function renderDecodedResult(decoded) {
    state.lastDecoded = decoded;
    $("decode-error").classList.add("hidden");
    $("decode-result").classList.remove("hidden");
    const lcdCodeEl = $("decode-lcd-code");
    if (lcdCodeEl) {
      const lcdText =
        decoded.canonicalCode ||
        (decoded.modIds && decoded.modIds.length > 0 ? "CUSTOM" : "V01-10");
      lcdCodeEl.textContent = String(lcdText).slice(0, 14);
    }

    const whatsNew = computeWhatsNew({
      decoded,
      changelogIndex: state.changelogIndex,
    });

    const summaryEl = $("decode-summary");
    summaryEl.replaceChildren();
    const header = document.createElement("div");
    const appendLabeledCode = (labelText, codeText, leadingSep) => {
      if (leadingSep) header.append(document.createTextNode(" · "));
      const strong = document.createElement("strong");
      strong.textContent = labelText;
      const code = document.createElement("code");
      code.textContent = String(codeText);
      header.append(strong, document.createTextNode(" "), code);
    };
    appendLabeledCode("Build Date:", decoded.date || "unknown", false);
    if (decoded.canonicalCode) {
      appendLabeledCode("Code:", decoded.canonicalCode, true);
    }
    if (decoded.commitSuffix) {
      appendLabeledCode("Commit:", decoded.commitSuffix, true);
    }
    if (decoded.custom) {
      header.append(document.createTextNode(" · "));
      const badge = document.createElement("span");
      badge.className = "flash-badge flash-badge-lab";
      badge.textContent = "Includes custom patch";
      header.appendChild(badge);
    }
    summaryEl.appendChild(header);

    const chips = document.createElement("div");
    chips.className = "flash-decode-chips";
    if (whatsNew.installedMods.length === 0) {
      const sp = document.createElement("span");
      sp.className = "fw-pill ok";
      sp.textContent = "Stock Firmware (no mods)";
      chips.appendChild(sp);
    } else {
      for (const mod of whatsNew.installedMods) {
        const sp = document.createElement("span");
        sp.className = "fw-pill ok";
        sp.textContent = mod.shortName || mod.id;
        chips.appendChild(sp);
      }
    }
    summaryEl.appendChild(chips);

    $("link-decode-sim").href =
      decoded.modIds.length > 0
        ? `./simulator.html?mods=${encodeURIComponent(decoded.modIds.join(","))}`
        : "./simulator.html?preset=stock";

    const wnEl = $("decode-whats-new");
    wnEl.replaceChildren();

    const renderGroup = (title, items, emptyMsg) => {
      const box = document.createElement("div");
      box.className = "flash-wn-group";
      const h = document.createElement("h4");
      h.textContent = title;
      box.appendChild(h);
      if (items.length === 0) {
        const p = document.createElement("div");
        p.className = "small muted";
        p.textContent = emptyMsg;
        box.appendChild(p);
      } else {
        const ul = document.createElement("ul");
        ul.className = "flash-wn-list";
        for (const text of items) {
          const li = document.createElement("li");
          li.textContent = text;
          ul.appendChild(li);
        }
        box.appendChild(ul);
      }
      wnEl.appendChild(box);
    };

    renderGroup(
      "Updates to your installed mods",
      whatsNew.updatesAfterDate.map((e) => `[${e.date} · ${e.section}] ${e.summary}`),
      "No newer changelog entries for your installed mods after this build date."
    );
    if (whatsNew.sameDayUpdates.length > 0) {
      renderGroup(
        `Also landed on ${decoded.date} (same day as your build)`,
        whatsNew.sameDayUpdates.map((e) => `[${e.section}] ${e.summary}`),
        ""
      );
    }
    renderGroup(
      "New mods available since your build",
      whatsNew.newMods.map(
        (m) =>
          `${m.shortName} (${m.addedDate})` +
          (m.conflictsWith.length > 0 ? ` — conflicts with ${m.conflictsWith.join(", ")}` : "")
      ),
      "You already have all recently added catalog mods."
    );
  }

  function decodeUserInput(rawInput) {
    const raw = String(rawInput || "").trim();
    $("decode-error").classList.add("hidden");
    try {
      if (!raw) throw new Error("Enter a Menu 18-01 code, flash.html URL, or VS; reply");
      if (raw.startsWith("VS") || raw === "?;") {
        const vs = parseVsReply(raw);
        if (!vs.supported) {
          throw new Error("Radio returned ?; — appears to be stock or an older build without VS; support.");
        }
        renderDecodedResult({
          date: vs.date,
          modIds: vs.modIds,
          custom: vs.custom,
          canonicalCode: vs.code,
          commitSuffix: vs.commit,
        });
        return;
      }
      if (/^https?:\/\//i.test(raw) || raw.startsWith("?")) {
        const search = raw.startsWith("?") ? raw : new URL(raw).search;
        const parsed = parseFlashPageQuery(search);
        renderDecodedResult({
          date: parsed.decodedFromUrl?.date || todayIsoLocal(),
          modIds: Array.from(parsed.selectedIds),
          custom: Boolean(parsed.decodedFromUrl?.custom),
          canonicalCode: parsed.decodedFromUrl?.canonicalCode || "",
          commitSuffix: parsed.decodedFromUrl?.commitSuffix || "",
        });
        return;
      }
      const decoded = decodeBuildCode(raw);
      renderDecodedResult(decoded);
    } catch (err) {
      $("decode-result").classList.add("hidden");
      $("decode-error").textContent = err.message || String(err);
      $("decode-error").classList.remove("hidden");
    }
  }

  async function readVersionFromRadioCat() {
    if (!hasWebSerial) {
      $("decode-error").textContent = "WebSerial is required to query the radio over CAT.";
      $("decode-error").classList.remove("hidden");
      return;
    }
    $("decode-error").classList.add("hidden");
    try {
      const port = state.port || (await navigator.serial.requestPort());
      state.port = port;
      renderPortStatus();
      const baud = Number($("decode-baud").value) || Number($("fram-baud").value) || 38400;
      const transport = new WebSerialCatTransport(port, { stopBits: 2 });
      await transport.open(baud);
      try {
        const snap = await queryRadioVersionsOverCat(transport, { timeoutMs: 1200 });
        if (!snap.vsReply && !snap.ver && !snap.idReply) {
          throw new Error("No CAT reply (confirm normal mode, PGM RIGHT, and CAT baud matching Menu 05-06)");
        }
        state.radioVersions = mergeRadioVersionsSnapshot(state.radioVersions, snap);
        renderRadioSnapshotBar();
        renderPreparedArtifact();
        if (snap.ver) {
          $("decode-lcd-dsp").textContent = `V${snap.ver.dsp}`;
          $("decode-lcd-panel").textContent = `V${snap.ver.panel}`;
        }
        if (snap.vsReply) {
          const parsed = parseVsReply(snap.vsReply);
          if (parsed.supported) {
            $("decode-input").value = snap.vsReply;
            decodeUserInput(snap.vsReply);
            return;
          }
        }
        if (snap.ver) {
          $("decode-input").value = snap.ver.raw;
          renderDecodedResult({
            date: "2022-12-01",
            modIds: [],
            custom: false,
            canonicalCode: `V${snap.ver.main}`,
            commitSuffix: `DSP V${snap.ver.dsp} · PANEL V${snap.ver.panel}`,
          });
          return;
        }
        $("decode-error").textContent =
          `Radio replied (${snap.idReply || "CAT active"}) without VS; or VER version info. Check Menu 18-01 MAIN manually and enter the code below.`;
        $("decode-error").classList.remove("hidden");
      } finally {
        await transport.close();
      }
    } catch (err) {
      $("decode-error").textContent = err.message || String(err);
      $("decode-error").classList.remove("hidden");
    }
  }

  // ── Serial Port & Flashing Execution ───────────────────────────────────────

  function renderPortStatus() {
    const el = $("port-status");
    if (!state.port) {
      el.textContent = "Connect the radio’s Enhanced USB CAT port (CP210x), then select it.";
      el.className = "small muted";
      updateActionControls();
      return;
    }
    const info = (state.port.getInfo && state.port.getInfo()) || {};
    const vid = info.usbVendorId;
    const pid = info.usbProductId;
    if (vid != null) {
      const hexVid = `0x${vid.toString(16).padStart(4, "0")}`;
      const hexPid = `0x${(pid || 0).toString(16).padStart(4, "0")}`;
      const isCp210x = vid === 0x10c4;
      el.textContent = `Port selected — VID ${hexVid} PID ${hexPid} ${isCp210x ? "(CP210x)" : "(non-CP210x — verify CAT port)"}`;
      el.className = isCp210x ? "small flash-ok-text" : "small flash-warn-text";
    } else {
      el.textContent = "Serial port selected.";
      el.className = "small flash-ok-text";
    }
    updateActionControls();
  }

  function renderUncertainWriteBanner() {
    const rec = readUncertainWrite();
    const banner = $("uncertain-write-banner");
    if (!rec) {
      banner.classList.add("hidden");
      return;
    }
    const when = rec.startedAt ? new Date(rec.startedAt).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "an earlier session";
    $("uncertain-write-msg").textContent =
      `UNCERTAIN WRITE WARNING: A live write to ${String(rec.target || "board").toUpperCase()} ` +
      `(${String(rec.sha256 || "").slice(0, 16)}…) started at ${when} did not report clean completion` +
      `${rec.error ? ` (${rec.error})` : ""}. STOP — do not retry blindly while an erase/write may still be active; follow docs/recovery.md.`;
    banner.classList.remove("hidden");
  }

  async function executeFlash() {
    const dryRun = $("chk-dry-run").checked;
    const target = state.target;
    const readback = !dryRun && $("chk-readback").checked && target !== "dsp";
    const board = state.prepared?.boards?.[target] || null;
    const btnState = resolveFlashButtonState({
      target,
      hasPort: Boolean(state.port),
      hasPreparedBoard: Boolean(board),
      dryRun,
      liveConfirm: $("chk-confirm-erase").checked,
      experimentalEnabled: state.experimentalEnabled,
      busy: state.busy,
    });
    if (btnState.disabled) return;

    // Snapshot immutable transfer payload before any async work begins.
    const boardSnapshot = board
      ? { bytes: new Uint8Array(board.bytes), sha256: board.sha256, modified: Boolean(board.modified) }
      : null;
    const expected = boardSnapshot ? formatExpectedDigest(target, boardSnapshot.sha256) : "";

    state.busy = true;
    updateActionControls();
    setProgress(0, "Starting…");

    let transport = null;
    let liveWriteArmed = false;
    try {
      const { WebSerialTransport, flashFirmware, flashDsp } = await loadFlasherEngine();
      transport = new WebSerialTransport(state.port);
      appendLog(
        `=== ${target.toUpperCase()} ${dryRun ? "DRY RUN" : "ERASE & FLASH"}${readback ? " + READBACK" : ""} ===`
      );
      if (expected) {
        appendLog(`Verified digest: ${expected}`, "dim");
      }
      const ui = buildSafeFlashUi(appendLog, setProgress);
      if (!dryRun) {
        liveWriteArmed = true;
        // Clear any prior completion for this board and invalidate only this
        // board in radioVersions before erasing/writing so a failed retry never
        // retains "Flashed ✓" and untouched boards keep pending work.
        state.boardRunStatus[target] = null;
        if (state.lastCompletedBoard === target) state.lastCompletedBoard = "";
        state.radioVersions = invalidateRadioVersionsForBoard(state.radioVersions, target);
        renderRadioSnapshotBar();
        renderFlashingPlan();
        writeUncertainWrite({
          target,
          sha256: boardSnapshot?.sha256 || "",
          startedAt: Date.now(),
        });
        renderUncertainWriteBanner();
      }
      if (target === "dsp") {
        await flashDsp(transport, {
          firmware: boardSnapshot?.bytes,
          expected,
          dryRun,
          ui,
        });
      } else {
        await flashFirmware(transport, {
          target,
          firmware: boardSnapshot?.bytes,
          expected,
          dryRun,
          readback,
          ui,
        });
      }
      if (liveWriteArmed) {
        clearUncertainWrite();
        renderUncertainWriteBanner();
        state.radioVersions = recordBoardWriteSuccess(state.radioVersions, target, {
          modified: Boolean(boardSnapshot?.modified),
        });
        renderRadioSnapshotBar();
      }
      state.boardRunStatus[target] = {
        status: dryRun ? "dry-run" : "flashed",
        sha256: boardSnapshot?.sha256 || "",
      };
      state.lastCompletedBoard = target;
      renderPreparedArtifact();
      setProgress(1, "Complete");
      appendLog("DONE.", "ok");
    } catch (err) {
      if (liveWriteArmed) {
        writeUncertainWrite({
          target,
          sha256: boardSnapshot?.sha256 || "",
          startedAt: Date.now(),
          error: err.message || String(err),
        });
        renderUncertainWriteBanner();
      }
      appendLog(`ERROR — ${err.message || err}`, "err");
    } finally {
      if (transport) {
        try {
          await transport.close();
        } catch {
          /* ignore */
        }
      }
      state.busy = false;
      updateActionControls();
    }
  }

  // ── Event Wiring ───────────────────────────────────────────────────────────

  if (!hasWebSerial) {
    $("webserial-notice").classList.remove("hidden");
    $("btn-select-port").disabled = true;
    $("btn-fram-capture").disabled = true;
    $("btn-decode-cat").disabled = true;
  }

  for (const tabName of TAB_NAMES) {
    $(`tab-${tabName}`).addEventListener("click", () => setActiveTab(tabName));
  }
  $("btn-backup-next").addEventListener("click", () => setActiveTab("flash"));
  $("btn-go-backup").addEventListener("click", () => setActiveTab("backup"));
  $("fram-baud").addEventListener("change", () => {
    $("decode-baud").value = $("fram-baud").value;
  });
  $("decode-baud").addEventListener("change", () => {
    $("fram-baud").value = $("decode-baud").value;
  });
  globalThis.addEventListener?.("hashchange", () => {
    setActiveTab(
      resolveInitialFlashTab(
        globalThis.location?.hash || "",
        globalThis.location?.search || ""
      ),
      { syncHash: false }
    );
  });

  $("btn-fw-upload").addEventListener("click", () => $("fw-file-input").click());
  const dz = $("fw-dropzone");
  dz.addEventListener("click", (ev) => {
    if (ev.target?.closest?.("a")) return;
    $("fw-file-input").click();
  });
  dz.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      $("fw-file-input").click();
    }
  });
  $("fw-file-input").addEventListener("change", async (ev) => {
    await handleFirmwareFiles(ev.target.files);
    ev.target.value = "";
  });

  // Whole-page drag and drop
  let dragDepth = 0;
  document.addEventListener("dragenter", (ev) => {
    ev.preventDefault();
    dragDepth++;
    $("flash-drop-overlay").classList.remove("hidden");
  });
  document.addEventListener("dragover", (ev) => ev.preventDefault());
  document.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $("flash-drop-overlay").classList.add("hidden");
  });
  document.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dragDepth = 0;
    $("flash-drop-overlay").classList.add("hidden");
    if (ev.dataTransfer?.files?.length) handleFirmwareFiles(ev.dataTransfer.files);
  });

  $("btn-fw-clear").addEventListener("click", async () => {
    await clearCachedFirmware();
    state.stockMain = null;
    state.stockPanel = null;
    state.stockDsp = null;
    state.stockMainName = "";
    state.stockPanelName = "";
    state.stockDspName = "";
    renderFirmwarePills();
    recomputePreparedImages();
  });

  $("flash-mode-stock").addEventListener("click", () => {
    state.mode = "stock";
    state.missingCustomPatch = false;
    state.queryError = "";
    state.manualTargetOverride = false;
    renderAllPreparation();
  });
  $("flash-mode-patched").addEventListener("click", () => {
    state.mode = "patched";
    state.queryError = "";
    state.manualTargetOverride = false;
    if (!state.embedExplicitlySet) {
      state.embedBuildVersion = shouldDefaultEmbedBuildVersion(
        Array.from(state.selectedIds),
        state.customPatches.length
      );
    }
    renderAllPreparation();
  });
  $("chk-embed-build-version").addEventListener("change", (ev) => {
    state.embedExplicitlySet = true;
    state.embedBuildVersion = Boolean(ev.target.checked);
    renderAllPreparation();
  });

  $("btn-add-custom-patch").addEventListener("click", () => $("custom-patch-input").click());
  $("custom-patch-input").addEventListener("change", async (ev) => {
    for (const file of Array.from(ev.target.files || [])) {
      try {
        const doc = JSON.parse(await file.text());
        if (!doc || typeof doc !== "object" || !doc.targets) {
          throw new Error(`${file.name}: missing "targets" object`);
        }
        state.customPatches.push({ name: file.name, doc });
        state.missingCustomPatch = false;
      } catch (err) {
        state.preparedError = err.message || String(err);
      }
    }
    ev.target.value = "";
    if (!state.embedExplicitlySet) {
      state.embedBuildVersion = shouldDefaultEmbedBuildVersion(
        Array.from(state.selectedIds),
        state.customPatches.length
      );
    }
    renderAllPreparation();
  });

  for (const t of ["main", "panel", "dsp"]) {
    const selectTarget = () => {
      state.target = t;
      state.manualTargetOverride = true;
      renderPreparedArtifact();
    };
    $(`target-${t}`).addEventListener("click", selectTarget);
    const svgNode = $(`svg-node-${t}`);
    if (svgNode) {
      svgNode.addEventListener("click", selectTarget);
      svgNode.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          selectTarget();
        }
      });
    }
  }
  $("btn-next-board").addEventListener("click", () => {
    const next = $("btn-next-board").dataset.nextBoard;
    if (next === "main" || next === "panel" || next === "dsp") {
      state.target = next;
      state.manualTargetOverride = true;
      renderPreparedArtifact();
    }
  });

  function buildCommitsMetadata() {
    const repoVersions = state.changelogIndex?.repoVersions || {};
    const commits = {
      "891flash": state.vendorMeta
        ? {
            repo: state.vendorMeta.repo,
            ref: state.vendorMeta.ref,
            filesSha256: state.vendorMeta.files_sha256 || {},
          }
        : {
            repo: "rwjblue/891flash",
            ref: FLASH_891_REF,
          },
    };
    if (repoVersions["ft-891-firmware-study"]?.commit) {
      commits["ft-891-firmware-study"] = repoVersions["ft-891-firmware-study"].commit;
    }
    if (repoVersions["ft-891-patches"]?.commit) {
      commits["ft-891-patches"] = repoVersions["ft-891-patches"].commit;
    }
    return commits;
  }

  async function downloadBundleZip() {
    if (!state.prepared) return;
    const { activeIds } = syncBuildInfo();
    const bi = state.prepared.buildInfo || state.buildInfo;
    const buildDate = state.prepared.buildDate || todayIsoLocal();
    const shareUrl = buildShareUrl(globalThis.location.href, {
      code: bi?.code || "",
      modIds: activeIds,
      target: state.target,
      experimental: false,
      embedBuildVersion:
        state.mode === "patched"
          ? Boolean(state.prepared.embedBuildVersion ?? state.embedBuildVersion)
          : null,
    });
    const includedBackup = state.latestBackup;
    const { entries } = buildFirmwareBundleFiles({
      code: bi?.code || "V01-10",
      extendedCode: bi?.extendedCode || "V01-10",
      date: buildDate,
      commits: buildCommitsMetadata(),
      modIds: activeIds,
      patchMetas: state.prepared.patchMetas || {},
      customPatches: state.mode === "patched" ? state.customPatches : [],
      boards: state.prepared.boards || {},
      latestBackup: includedBackup,
      radioVersions: state.radioVersions,
      shareUrl,
    });
    const zipBytes = createZipArchive(entries);
    const tag = bi ? bi.code : "stock";
    const ymd = buildDate.replace(/-/g, "");
    downloadBlob(zipBytes, `ft891-bundle-${tag}-${ymd}.zip`, "application/zip");
    if (includedBackup) {
      if (includedBackup.sessionOnly) {
        includedBackup.downloaded = true;
      } else {
        await markFramBackupDownloaded(includedBackup.id);
      }
      renderFramBackups();
    }
  }

  $("btn-download-bundle").addEventListener("click", downloadBundleZip);
  $("btn-backup-download-bundle").addEventListener("click", downloadBundleZip);

  $("btn-download-bin").addEventListener("click", () => {
    const board = state.prepared?.boards?.[state.target];
    if (!board) return;
    const ext = state.target === "dsp" ? "dat" : "bin";
    const bi = state.prepared?.buildInfo || state.buildInfo;
    const tag = bi ? bi.code : "stock";
    downloadBlob(board.bytes, `ft891-${state.target}-${tag}.${ext}`);
  });

  $("btn-download-manifest").addEventListener("click", () => {
    if (!state.prepared) return;
    const { activeIds, hasCustom } = syncBuildInfo();
    const bi = state.prepared.buildInfo || state.buildInfo;
    const buildDate = state.prepared.buildDate || todayIsoLocal();
    const shareUrl = buildShareUrl(globalThis.location.href, {
      code: bi?.code || "",
      modIds: activeIds,
      target: state.target,
      experimental: false,
      embedBuildVersion:
        state.mode === "patched"
          ? Boolean(state.prepared.embedBuildVersion ?? state.embedBuildVersion)
          : null,
    });
    const boardsSummary = {};
    for (const [k, b] of Object.entries(state.prepared.boards)) {
      if (!b) continue;
      boardsSummary[k] = {
        size: b.bytes.length,
        baseSha256: b.baseSha256,
        resultSha256: b.sha256,
        modified: b.modified,
        appliedPatches: b.appliedPatches,
        ...(b.embeddedBuildVersion ? { embeddedBuildVersion: b.embeddedBuildVersion } : {}),
      };
    }
    const manifest = buildArtifactManifest({
      code: bi?.code || "V01-10",
      extendedCode: bi?.extendedCode || "V01-10",
      date: buildDate,
      commits: buildCommitsMetadata(),
      modIds: activeIds,
      patchMetas: state.prepared.patchMetas || {},
      custom: hasCustom,
      customPatchNames: state.mode === "patched" ? state.customPatches.map((cp) => cp.name) : [],
      boards: boardsSummary,
      shareUrl,
    });
    const tag = bi ? bi.code : "stock";
    downloadBlob(
      new TextEncoder().encode(JSON.stringify(manifest, null, 2) + "\n"),
      `ft891-build-${tag}.manifest.json`,
      "application/json"
    );
  });

  $("btn-copy-link").addEventListener("click", async () => {
    const { activeIds } = syncBuildInfo();
    const url = buildShareUrl(globalThis.location.href, {
      code: state.buildInfo?.code || "",
      modIds: activeIds,
      target: state.target,
      experimental: state.experimentalEnabled,
      embedBuildVersion: state.mode === "patched" ? Boolean(state.embedBuildVersion) : null,
    });
    try {
      await navigator.clipboard.writeText(url);
      $("copy-link-status").textContent = `Copied: ${url}`;
    } catch {
      $("copy-link-status").textContent = url;
    }
  });

  $("btn-select-port").addEventListener("click", async () => {
    try {
      state.port = await navigator.serial.requestPort();
      renderPortStatus();
    } catch {
      /* user cancelled picker */
    }
  });

  $("chk-dry-run").addEventListener("change", () => {
    if ($("chk-dry-run").checked) $("chk-confirm-erase").checked = false;
    renderFlashingPlan();
  });
  $("chk-confirm-erase").addEventListener("change", updateActionControls);
  $("btn-run-flash").addEventListener("click", executeFlash);
  $("btn-dismiss-uncertain").addEventListener("click", () => {
    clearUncertainWrite();
    renderUncertainWriteBanner();
  });
  $("btn-clear-log").addEventListener("click", () => {
    $("flash-log").textContent = "";
    setProgress(0, "Idle");
  });

  $("btn-fram-capture").addEventListener("click", runFramBackup);
  $("btn-fram-cancel").addEventListener("click", () => state.framAbort?.abort());

  $("btn-decode-code").addEventListener("click", () => decodeUserInput($("decode-input").value));
  $("decode-input").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") decodeUserInput($("decode-input").value);
  });
  $("btn-decode-cat").addEventListener("click", readVersionFromRadioCat);
  $("btn-decode-manifest").addEventListener("click", () => $("decode-manifest-input").click());
  $("decode-manifest-input").addEventListener("change", async (ev) => {
    const f = ev.target.files?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      const modIds = Array.isArray(parsed.mods) ? parsed.mods.map((m) => (typeof m === "string" ? m : m.id)) : [];
      renderDecodedResult({
        date: parsed.buildDate || todayIsoLocal(),
        modIds,
        custom: Boolean(parsed.customPatchesIncluded),
        canonicalCode: parsed.buildCode || "",
        commitSuffix: "",
      });
    } catch (err) {
      $("decode-error").textContent = `Invalid manifest JSON: ${err.message}`;
      $("decode-error").classList.remove("hidden");
    }
    ev.target.value = "";
  });
  $("btn-decode-apply").addEventListener("click", () => {
    if (!state.lastDecoded) return;
    state.queryError = "";
    state.manualTargetOverride = false;
    const hasCustom = Boolean(state.lastDecoded.custom);
    if (state.lastDecoded.modIds.length === 0 && !hasCustom) {
      state.mode = "stock";
      state.selectedIds = new Set();
      state.missingCustomPatch = false;
    } else {
      state.mode = "patched";
      state.selectedIds = new Set(state.lastDecoded.modIds.filter((id) => Boolean(PATCH_BY_ID[id])));
      state.missingCustomPatch = hasCustom && state.customPatches.length === 0;
      if (!state.embedExplicitlySet) {
        state.embedBuildVersion = shouldDefaultEmbedBuildVersion(
          Array.from(state.selectedIds),
          state.customPatches.length + (state.missingCustomPatch ? 1 : 0)
        );
      }
    }
    renderAllPreparation();
    setActiveTab("flash");
  });

  // ── Initial Hydration ──────────────────────────────────────────────────────

  (async () => {
    setActiveTab(state.activeTab, { syncHash: false });
    renderUncertainWriteBanner();
    renderFirmwarePills();
    renderAllPreparation();
    renderPortStatus();
    renderFramBackups();

    // Load cached stock firmware (shared with simulator.html)
    const cached = await loadCachedFirmware();
    if (cached) {
      state.stockMain = cached.mainBytes;
      state.stockPanel = cached.panelBytes;
      state.stockDsp = cached.dspBytes || null;
      state.stockMainName = cached.mainName;
      state.stockPanelName = cached.panelName;
      state.stockDspName = cached.dspName || "";
      renderFirmwarePills();
      recomputePreparedImages();
    }

    // Load generated changelog index + vendor/891flash metadata (for manifest provenance)
    try {
      const r = await fetch("./changelog_index.json", { cache: "no-cache" });
      if (r.ok) state.changelogIndex = await r.json();
    } catch {
      /* offline or not generated yet */
    }
    try {
      const r = await fetch("./vendor/891flash/meta.json", { cache: "no-cache" });
      if (r.ok) state.vendorMeta = await r.json();
    } catch {
      /* fallback to FLASH_891_REF in manifest export */
    }

    if (initial.decodedFromUrl) {
      $("decode-input").value = initial.decodedFromUrl.canonicalCode;
      renderDecodedResult(initial.decodedFromUrl);
    }
  })();
}

if (typeof document !== "undefined") {
  initFlashUi();
}
