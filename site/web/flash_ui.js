/**
 * FT-891 Web Flasher UI controller (flash.html).
 *
 * Wraps Franco Venturi's (K4VZ) 891flash WebSerial engine (fetched at Pages
 * build time into ./vendor/891flash/) with the ft891.n1rwj.com local IndexedDB
 * firmware cache, mod catalog and read-only SPR FRAM backup.
 *
 * Stays completely decoupled from the WebAssembly simulator runtime.
 * Clean-room MIT implementation.
 */

import {
  ACTIVE_PRESETS,
  DISTRIBUTION_PRESETS,
  DSP_DAT_MAX_SIZE,
  FT891_SCOPE_DAT_SIZE,
  GRID_PROVIDERS,
  MODS_PAGE_PROVIDERS,
  RECOMMENDED_PATCH_IDS,
  STOCK_DSP_DAT_SIZE,
  catalogChoices,
  computeDspDatBudget,
  dspPatchDatOverhead,
  isPlumbingPatch,
  isRecommendedSelection,
  visibleConflicts,
  selectionRebuildError,
  FLASH_891_ENGINE_REF,
  FLASH_891_PATCHES_REF,
  PATCH_BY_ID,
  PATCH_CATALOG,
  canonicalOrderPatchIds,
  fetchCatalogPatchEntry,
  parseCatalogSelection,
  retiredBuildMods,
  sharedProvidersFor,
  togglePatchSelection,
} from "./catalog.js";
import { createNavRecipeUpdater, selectionLinks, setRecipeHref } from "./selection_links.js";
import { EVIDENCE_FAQ_HREF, evidenceDefinition } from "./patch_evidence.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "./firmware_distribution.js";
import { appendSupersession } from "./supersession.js";
import { renderFrontPanelSvg } from "./mod_previews.js";
import { buildOperatorManualPdf, manualPdfFilename } from "./manual_pdf.js";
import {
  catReport,
  codeFromQuery,
  decoderHref,
  decodeVersionCode,
  parseVersionVsReply,
  recipeTransferError,
  versionCode,
} from "./version_report.js";
import { PresetCat } from "./preset_cat.js";
import { RECOMMENDED_SETTINGS_PROFILE, SETTINGS_PROFILES } from "./preset_profiles.js";
import {
  assertMenuBaselineUnchanged,
  extraCustomizedMenuBusReads,
  planSettingsUpgrade,
  readFkLayoutSnapshot,
  requiredLiveReads,
} from "./upgrade_rules.js";
import {
  applyFkBundle,
  describeQuickSetupHeading,
  renderPresetSettingsPeek,
  renderSettingsSetupPlan,
  summarizePresetSettingsPeek,
} from "./settings_setup_ui.js";
import {
  UNCERTAIN_WRITE_STORAGE_KEY,
  acquireRadioLock,
  withRadioLock as withWriteLock,
} from "./radio_lock.js";
import {
  STOCK_FINGERPRINTS,
  automaticMainPatchUrl,
  isAutomaticMainPatch,
  patchTargetsBoard,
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
  FRAM_SIZE,
  NEWER_RADIO_STORAGE_KEY,
  STOCK_BOARD_VERSIONS,
  WebSerialCatTransport,
  captureFramPass,
  captureVerifiedFramBackup,
  clearNewerRadioNotice,
  compareBoardVersion,
  formatSerialOpenError,
  isRetryableSerialOpenError,
  isSerialOpenError,
  openSerialPortWithRetry,
  readNewerRadioNotice,
  rememberNewerRadioVersions,
  verifyCatAndInspect,
  verifyFramDump,
} from "./fram_backup.js";
import {
  FRAM_REGIONS,
  PROTECTED_END,
  diffFramImages,
  executeFramRestore,
  planFramRestore,
  verifyFramRangeOverSpr,
} from "./fram_restore.js";
import {
  BuildCodeV2Error,
  buildArtifactManifest,
  boardManifestEntry,
  buildFirmwareBundleFiles,
  buildShareUrl,
  encodeFirmwareBuildCode,
} from "./build_id.js";

export {
  UNCERTAIN_WRITE_STORAGE_KEY,
  NEWER_RADIO_STORAGE_KEY,
  STOCK_BOARD_VERSIONS,
  STOCK_DSP_DAT_SIZE,
  FT891_SCOPE_DAT_SIZE,
  DSP_DAT_MAX_SIZE,
  computeDspDatBudget,
  dspPatchDatOverhead,
  formatSerialOpenError,
  isRetryableSerialOpenError,
  isSerialOpenError,
  openSerialPortWithRetry,
};
export const LAST_FLASHED_STORAGE_KEY = "ft891-last-flashed";

/**
 * Build the persisted "last flashed" record for My Firmware after a live write.
 * Only a MAIN write defines the installed Menu 18-01 MAIN build code or base
 * version; flashing PANEL or DSP alone leaves any previously installed MAIN
 * record untouched instead of falsely attributing the currently selected recipe.
 */
export function buildLastFlashedRecord({
  target,
  modified = false,
  embeddedBuildCode = "",
  buildInfo = null,
  buildDate = "",
  boards = [],
} = {}) {
  if (target !== "main") return null;
  if (!modified) {
    const versions = { main: STOCK_BOARD_VERSIONS.main };
    return {
      versions,
      href: decoderHref({ versions }),
      date: buildDate || "",
      boards: Array.from(boards || []),
    };
  }
  const code = String(embeddedBuildCode || buildInfo?.extendedCode || buildInfo?.code || "").trim();
  if (!code) return null;
  return {
    code,
    href: decoderHref({ code }),
    date: buildDate || "",
    boards: Array.from(boards || []),
  };
}

// Rear view and entry sequences: Yaesu FT-891 Operating Manual pp. 17, 24–26;
// Firmware Upgrade Manual 2212-C pp. 4, 6, 7 and 10. These are visual checks,
// not evidence that the programming connection or target has been verified.
export function boardSetup(target, { activeOp, uncertain, returnFromMain } = {}) {
  if (activeOp || uncertain) return null;
  const main = target === "main";
  const panel = target === "panel";
  const pgm = main && !returnFromMain ? "left" : "right";
  const keys = main ? [] : panel ? ["BAND", "FAST", "PWR/LOCK"] : ["F", "C", "PWR/LOCK"];
  const steps = [
    "Turn the radio off. Switch off the external power supply and unplug DC from the radio. Disconnect other cables except the Enhanced USB connection.",
    `If not connected, connect USB-B${main ? " for a dry run" : ""}. Facing the rear with DC still disconnected, set PGM ${pgm === "left" ? "LEFT" : "RIGHT (normal)"}.`,
    "Reconnect DC with the supply off. Then turn on the supply, not the radio.",
  ];
  if (returnFromMain) {
    return {
      pgm, keys, title: "MAIN complete · return PGM to normal",
      steps: [
        "Turn off the external supply and unplug DC from the radio.",
        "Move the rear PGM switch back RIGHT (normal).",
        "For another board, select it above and follow its steps. For normal operation, restore normal cabling (including antenna or load) with power off. Reconnect DC, turn the supply on and hold PWR/LOCK.",
      ],
      check: "After normal startup, check Menu 18-01 MAIN for your 10-character Open Firmware build code (or stock V01-10) — 18-02 DSP and 18-03 LCD (PANEL) intentionally continue to show stock base versions (e.g. V02-05 / V01-01) even after flashing.",
    };
  }
  steps.push(main
    ? "Do not press the radio’s PWR/LOCK button. Expect a blank display."
    : panel
      ? "Start fresh for each attempt. Hold BAND and FAST on the top edge. While holding both, press and hold PWR/LOCK. Expect a blank display and an orange TX/BUSY light left of the screen."
      : "Hold F and C below the display. While holding both, press and hold PWR/LOCK. Look for DSP WRITE MODE on the display.");
  return {
    pgm, keys, steps,
    title: `${target.toUpperCase()} programming setup`,
    check: target === "dsp"
      ? "Stop if the display doesn’t match or if this radio shipped with factory DSP firmware newer than V02-05 (such as V02-08). Standard MAIN + PANEL mods never require touching DSP. Keep the Enhanced USB port connected — if USB disconnects, reconnect and re-select the Enhanced port (your verified versions and board progress stay saved)."
      : "Stop if the display doesn’t match. Keep the Enhanced USB port connected — if USB disconnects, reconnect and re-select the Enhanced port (your verified versions and board progress stay saved).",
  };
}

export function boardEntryPanelSpec(target) {
  if (target === "panel") {
    return {
      ledAccent: true,
      lcdZone: "blank",
      controls: [
        { id: "band", action: "hold" },
        { id: "fast", action: "hold" },
        { id: "pwr", action: "hold" },
      ],
    };
  }
  if (target === "dsp") {
    return {
      lcdZone: "screen",
      lcdLabel: "DSP WRITE MODE",
      controls: [
        { id: "f", action: "hold" },
        { id: "c", action: "hold" },
        { id: "pwr", action: "hold" },
      ],
    };
  }
  return null;
}

export function supportsDryRun(target) {
  return target === "main";
}

export const MAIN_SESSION_IDLE_MS = 5 * 60 * 1000;

export function canReuseHeldSession(held, current, now = Date.now()) {
  if (!held || !current) return false;
  return held.target === "main" &&
    current.target === "main" &&
    Boolean(held.session?.active) &&
    Boolean(current.port && current.port.connected !== false && held.port === current.port) &&
    held.sha256 === (current.sha256 || "") &&
    held.verifiedPort === Boolean(current.verifiedPort) &&
    held.baud === current.baud &&
    now < held.expiresAt;
}

export function setupCatState({
  verified,
  sessionVerified = false,
  hasPort = true,
  skipCat = false,
  dryRun,
  target = "main",
  labMode = false,
  stickyNewerDspVersion = "",
  blocked,
  returning,
}) {
  const allowDry = supportsDryRun(target);
  const effectiveDry = allowDry && Boolean(dryRun);
  const effectiveVerified = Boolean(verified || sessionVerified);
  const needsCat = !effectiveDry && !effectiveVerified && !returning;
  const dspBlockedByStickyNewer = target === "dsp" && Boolean(stickyNewerDspVersion) && !labMode;
  const allowSkipCat = !dspBlockedByStickyNewer;
  const effectiveSkip = allowSkipCat && Boolean(skipCat);
  return {
    showGuide: !blocked && (!needsCat || effectiveSkip),
    showStatus: !blocked && !returning,
    showPrerequisite: !blocked && needsCat,
    showVerifyButton: !effectiveVerified,
    showResetSession: effectiveVerified,
    allowSkipCat,
    message: verified
      ? "CAT verified on this port. Keep this tab open and USB connected."
      : sessionVerified
        ? hasPort
          ? "Using verified radio info from this session — no need to return to normal mode. Confirm you selected the Enhanced USB port."
          : "Using verified radio info from this session. Reconnect USB and select the Enhanced port to continue."
        : effectiveSkip
          ? "CAT not verified — skipping the CAT check for this attempt."
          : dspBlockedByStickyNewer
            ? `CAT verification required — this browser previously saw factory DSP V${stickyNewerDspVersion}. Connect & Verify in normal mode (or dismiss the newer-radio reminder above if connecting a different radio).`
            : target === "dsp"
              ? "CAT not verified yet — Connect & Verify in normal mode first (strongly recommended for DSP), or skip CAT below if already in DSP WRITE MODE and Menu 18-02 is confirmed V02-05 or older."
              : allowDry
                ? "CAT not verified yet — Connect & Verify in normal mode first (optional for MAIN Dry Run)."
                : "CAT not verified yet — Connect & Verify in normal mode before flashing.",
  };
}

const BOARD_ORDER = Object.freeze(["main", "panel", "dsp"]);
const userPatch = id => !isAutomaticMainPatch(id);

function modTouchesBoard(modEntry, board) {
  if (!modEntry || !Array.isArray(modEntry.boards)) return false;
  return modEntry.boards.some((b) => String(b).toLowerCase() === board);
}
// Count the PANEL renderer under its selecting mod, without changing the
// provider IDs recorded in the receipt.
function preparedUserPatches(prepared, board) {
  const applied = prepared.boards[board].appliedPatches || [];
  const ids = applied.filter(userPatch);
  if (board === "panel" && applied.includes("swr-replay") &&
      prepared.boards.main?.appliedPatches?.includes("swr-sweep")) ids.push("swr-sweep");
  return ids.length ? ids : applied.filter(id => GRID_PROVIDERS.some(p => p.id === id));
}

function extractBoardRadioState(radioVersions, byId) {
  let parsedVs = null;
  if (radioVersions?.vsReply) {
    try {
      const p = parseVersionVsReply(radioVersions.vsReply);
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
    const historicalTargets = parsedVs?.decoded.version === 2 ? parsedVs.decoded.targets : null;
    const installedBoardMods = parsedVs && !historicalTargets ? [
      ...parsedVs.modIds.map(id => byId.get(id)),
      ...retiredBuildMods(parsedVs.modIds),
    ].filter(mod => modTouchesBoard(mod, board)) : [];
    const installedVersion = radioVersions?.ver?.[board] || null;
    result[board] = {
      installedVersion,
      inspected: Boolean(installedVersion || parsedVs),
      hadKnownPatch: Boolean(historicalTargets?.includes(board) || installedBoardMods.length || (board === "main" && parsedVs)),
      hadUnknownCustomPatch: Boolean(parsedVs?.custom && board !== "main"),
      writtenThisSession: false,
    };
  }
  return { boards: result };
}

/**
 * Build tailored intro copy for `#result-upgrade-intro` on flash.html so
 * operators immediately see why running Step 4 is worthwhile for their build.
 */
export function describePostFlashUpgradeIntro(selectedIds) {
  const mods = new Set(selectedIds || []);
  const highlights = [];
  if (mods.has("smart-quick-dial")) highlights.push("enable Smart Quick Dial AUTO (Menu 14-01)");
  if (mods.has("mode-select")) highlights.push("check SSB auto-sideband (Menu 11-07)");
  if (mods.has("softkey-pages")) highlights.push("review per-mode soft-key layout tips");
  if (!highlights.length) {
    return "After flipping PGM back to RIGHT and powering on in normal mode, connect over Enhanced USB CAT to verify your new build code and check for recommended setting upgrades.";
  }
  if (highlights.length === 1) {
    return `After flipping PGM back to RIGHT and powering on in normal mode, connect over Enhanced USB CAT to verify your new build code and ${highlights[0]}.`;
  }
  return `After flipping PGM back to RIGHT and powering on in normal mode, connect over Enhanced USB CAT to verify your new build code, ${highlights.slice(0, -1).join(", ")}, and ${highlights.at(-1)}.`;
}

/**
 * Snapshot pre-flash CAT build identity and optional Step 2 FRAM backup bytes
 * before `invalidateRadioVersionsForBoard()` clears `vsReply` on a live MAIN
 * write, so the post-flash Settings Upgrade planner knows what the radio ran.
 */
export function capturePreFlashUpgradeContext(radioVersions, selectedBackup, previous = null) {
  const vsReply = typeof radioVersions?.vsReply === "string" ? radioVersions.vsReply.trim() : "";
  const ver = radioVersions?.ver ? { ...radioVersions.ver } : null;
  const framBytes = selectedBackup?.bytes instanceof Uint8Array ? selectedBackup.bytes : null;
  if (!vsReply && !ver && !framBytes) return previous || null;
  return {
    vsReply: vsReply || previous?.vsReply || "",
    ver: ver || previous?.ver || null,
    framBytes: framBytes || previous?.framBytes || null,
  };
}

/**
 * Resolve a pre-flash context snapshot into the `beforeBuild` argument for
 * `planSettingsUpgrade()`. Returns `null` when no pre-flash inspection occurred.
 */
export function resolveBeforeBuildFromContext(context) {
  if (!context) return null;
  if (context.vsReply) {
    try {
      const parsed = parseVersionVsReply(context.vsReply);
      if (parsed?.decoded) return parsed;
    } catch {
      return null;
    }
  }
  if (context.ver?.main) return { stock: true };
  return null;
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
 * MAIN is refreshed authoritatively when a new `VS;` / `VER` reply arrives,
 * while PANEL and DSP preserve any un-reverted patch/write state from earlier
 * in the session (since MAIN's `VS;` cannot prove an untouched PANEL/DSP is
 * stock). If reinspection on the same port fails to read `VERAH065H;`, keep
 * prior known board versions so a transient read failure never clears a
 * downgrade block.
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
  const mainHasFreshReply = Boolean(nextSnap.ver?.main || nextSnap.vsReply);
  const merged = {
    main: {
      ...next.main,
      installedVersion: next.main.installedVersion || prev.main.installedVersion,
      inspected: Boolean(next.main.inspected || prev.main.installedVersion),
      hadKnownPatch: mainHasFreshReply ? Boolean(next.main.hadKnownPatch) : Boolean(prev.main.hadKnownPatch),
      hadUnknownCustomPatch: mainHasFreshReply
        ? Boolean(next.main.hadUnknownCustomPatch)
        : Boolean(prev.main.hadUnknownCustomPatch),
      writtenThisSession: mainHasFreshReply ? false : Boolean(prev.main.writtenThisSession),
    },
    panel: {
      ...next.panel,
      installedVersion: next.panel.installedVersion || prev.panel.installedVersion,
      inspected: Boolean(next.panel.inspected || prev.panel.installedVersion),
      hadKnownPatch: Boolean(next.panel.hadKnownPatch || prev.panel.hadKnownPatch),
      hadUnknownCustomPatch: Boolean(
        next.panel.hadUnknownCustomPatch || prev.panel.hadUnknownCustomPatch
      ),
      writtenThisSession: Boolean(prev.panel.writtenThisSession),
    },
    dsp: {
      ...next.dsp,
      installedVersion: next.dsp.installedVersion || prev.dsp.installedVersion,
      inspected: Boolean(next.dsp.inspected || prev.dsp.installedVersion),
      hadKnownPatch: Boolean(next.dsp.hadKnownPatch || prev.dsp.hadKnownPatch),
      hadUnknownCustomPatch: Boolean(
        next.dsp.hadUnknownCustomPatch || prev.dsp.hadUnknownCustomPatch
      ),
      writtenThisSession: Boolean(prev.dsp.writtenThisSession),
    },
  };
  const mergedVer =
    merged.main.installedVersion || merged.panel.installedVersion || merged.dsp.installedVersion
      ? {
          main: merged.main.installedVersion,
          panel: merged.panel.installedVersion,
          dsp: merged.dsp.installedVersion,
          raw: nextSnap.ver?.raw || prevRadioVersions.ver?.raw || "",
        }
      : null;
  return {
    ...nextSnap,
    ver: mergedVer,
    vsReply: nextSnap.vsReply || (!mainHasFreshReply ? prevRadioVersions.vsReply || "" : ""),
    boardStates: merged,
  };
}

function formatByteCount(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatDspBudgetContributors(budget) {
  const list = Array.isArray(budget?.contributors) ? [...budget.contributors] : [];
  list.sort((a, b) => b.overheadBytes - a.overheadBytes);
  return list
    .map((c) => `${c.name} (+${formatByteCount(c.overheadBytes)} B)`)
    .join(", ");
}

export function describeSelectionBehaviorNotice(selectedIds, { mode = "patched" } = {}) {
  if (mode !== "patched") return null;
  const ids = new Set(selectedIds || []);
  const hasEq = ids.has("eq");
  const hasBandUpDown = ids.has("bandupdown");
  if (!hasEq && !hasBandUpDown) return null;
  const hasModeSelect = ids.has("mode-select");
  const hasModsPage = MODS_PAGE_PROVIDERS.some((id) => ids.has(id));
  const bindTargets = [];
  if (ids.has("softkey-pages")) bindTargets.push("[A]/[B]/[C]");
  if (ids.has("menu-favorites")) bindTargets.push("[F]+[A/B/C]");
  if (ids.has("shift-multi")) bindTargets.push("[F]+MULTI");
  let modeGuidance;
  if (hasModeSelect && hasModsPage) {
    modeGuidance = bindTargets.length
      ? `Switch modes via [F] → MODS → MODE, bind MODE to a soft key (${bindTargets.join(", ")}), or use CAT MD0<mode>;.`
      : "Switch modes via [F] → MODS → MODE or CAT MD0<mode>; (add Hybrid Soft Keys, Menu Favorites, or Shift MULTI to bind MODE to a soft key).";
  } else if (hasModeSelect) {
    modeGuidance =
      "Mode & Sideband Select only adds [F] → MODS → MODE when a MODS page tool is also selected (such as Profiles, Quick Tune, or Dynamic TX Power). " +
      "Without one, switch modes over CAT (MD0<mode>;) or add a MODS tool to unlock [F] → MODS → MODE and MODE soft-key bindings.";
  } else if (hasModsPage) {
    modeGuidance =
      "Include Mode & Sideband Select to switch modes via [F] → MODS → MODE (or bind MODE to a soft key), or switch modes over CAT (MD0<mode>;).";
  } else {
    modeGuidance =
      "Include Mode & Sideband Select plus a MODS tool (such as Profiles, Quick Tune, or Dynamic TX Power) to switch modes via [F] → MODS → MODE (or bind MODE to a soft key), or switch modes over CAT (MD0<mode>;).";
  }
  if (hasEq) {
    return {
      title: "Before flashing RX Audio EQ (DSP 02-05): [BAND]/MODE hold changes.",
      body:
        "RX Audio EQ v2.0 currently requires Band Up/Down 3.0 (which swaps out Band Key Mode) and conflicts with DSP-FFT Panadapter. " +
        "Because Band Up/Down 3.0 uses a silent-band hold for [BAND]+ EQ chords, holding [BAND]/MODE no longer opens Mode Select (releasing [BAND] steps bands instead). " +
        `${modeGuidance} Verify Menu 18-02 shows DSP 02-05 (CS4270) before flashing.`,
    };
  }
  return {
    title: "Before flashing Band Up/Down 3.0: [BAND]/MODE hold changes.",
    body:
      "Band Up/Down 3.0 swaps out Band Key Mode and uses a silent-band hold for [BAND]+ EQ chords, so holding [BAND]/MODE no longer opens Mode Select (releasing [BAND] steps bands instead). " +
      `${modeGuidance} Prefer Band Key Mode (Menu 19-05) if you want one-press band stepping while keeping long-press [BAND] Mode Select.`,
  };
}

export function describeDspBudgetOverflow(budget) {
  if (!budget?.exceeded) return "";
  const over = formatByteCount(budget.overflowBytes);
  const unit = budget.overflowBytes === 1 ? "byte" : "bytes";
  const contributors = formatDspBudgetContributors(budget);
  return (
    `Selected DSP mods total ${formatByteCount(budget.usedBytes)} B ` +
    `(by ${over} ${unit} over the ${formatByteCount(budget.maxBytes)} B 3-sector NOR limit). ` +
    `Stock DSP 02-05 is ${formatByteCount(budget.stockBytes)} B` +
    (contributors ? `; contributing mods: ${contributors}. ` : ". ") +
    "Drop a DSP mod under Customize to fit."
  );
}

/**
 * Compute an ordered board-by-board flashing plan from the selected stack,
 * prepared images (if firmware is loaded), and detected radio versions (if
 * inspected over CAT during Backup).
 */
export function computeFlashingPlan({
  mode = "patched",
  selectedIds = [],
  customPatches = [],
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
  const { boards: boardStates } = extractBoardRadioState(radioVersions, byId);
  const dspBudget =
    mode === "patched"
      ? computeDspDatBudget(activeIds, activeCustoms, catalog)
      : computeDspDatBudget([], [], catalog);

  const steps = [];
  const boardInfo = {};
  for (const board of BOARD_ORDER) {
    const targetVersion = STOCK_BOARD_VERSIONS[board];
    const bState = boardStates[board];
    const currentVersion = bState.installedVersion;
    const versionCmp = currentVersion ? compareBoardVersion(currentVersion, targetVersion) : 0;
    const stockNeedsUpgrade = Boolean(currentVersion && versionCmp < 0);
    const radioHasNewerVersion = Boolean(currentVersion && versionCmp > 0);

    let modifiedByStack = false;
    let patchLabels = [];
    const preparedBoard = prepared?.boards?.[board] || null;
    if (preparedBoard) {
      modifiedByStack = Boolean(preparedBoard.modified);
      patchLabels = preparedUserPatches(prepared, board)
        .map(id => byId.get(id)?.shortName || id);
    } else if (mode === "patched") {
      const matchingCatalog = activeIds.filter((id) => modTouchesBoard(byId.get(id), board));
      const matchingCustom = activeCustoms.filter(cp => patchTargetsBoard(cp.doc, board));
      patchLabels = [
        ...matchingCatalog.map((id) => byId.get(id)?.shortName || id),
        ...matchingCustom.map((cp) => cp.name || "custom patch"),
      ];
      modifiedByStack = patchLabels.length > 0;
    }

    boardInfo[board] = {
      targetVersion,
      bState,
      currentVersion,
      stockNeedsUpgrade,
      radioHasNewerVersion,
      modifiedByStack,
      patchLabels,
    };
  }

  // If the current patched selection modifies a downgrade-blocked board (e.g. a
  // multi-board MAIN+DSP mod like scope or a DSP-only mod like dsp-idle on a
  // factory DSP V02-06+ / V02-08 radio), block partial installation of companion
  // boards until the incompatible mod is removed.
  const downgradeBlockedBoards = BOARD_ORDER.filter((b) => boardInfo[b].radioHasNewerVersion);
  const incompatibleLabels = [];
  const incompatibleBlockedBoards = [];
  const incompatibleCatalogIds = [];
  const incompatibleCustomNames = [];
  for (const b of downgradeBlockedBoards) {
    if (!boardInfo[b].modifiedByStack) continue;
    incompatibleBlockedBoards.push(b);
    for (const label of boardInfo[b].patchLabels) {
      if (!incompatibleLabels.includes(label)) incompatibleLabels.push(label);
    }
    if (mode === "patched") {
      for (const id of activeIds) {
        const mod = byId.get(id);
        if (mod && !isPlumbingPatch(mod) && modTouchesBoard(mod, b) && !incompatibleCatalogIds.includes(id)) {
          incompatibleCatalogIds.push(id);
        }
      }
      for (const cp of activeCustoms) {
        if (patchTargetsBoard(cp.doc, b)) {
          const name = cp.name || "custom patch";
          if (!incompatibleCustomNames.includes(name)) incompatibleCustomNames.push(name);
        }
      }
    }
  }
  const hasIncompatibleSelection = incompatibleBlockedBoards.length > 0;
  const incompatibleModText = incompatibleLabels.length
    ? incompatibleLabels.length <= 2
      ? incompatibleLabels.join(", ")
      : `${incompatibleLabels.slice(0, 2).join(", ")} +${incompatibleLabels.length - 2} more`
    : "the selected patch(es)";
  const incompatibleBoardText = incompatibleBlockedBoards.map((b) => b.toUpperCase()).join(", ");

  // Proactive DSP 196,608 B (192 KiB / 3-sector NOR) budget guard (applies when
  // DSP is not already version-downgrade-blocked). Block modified companion
  // boards consistently alongside DSP because prepareFlashingImages() cannot
  // prepare an over-budget build recipe until a DSP mod is dropped.
  const dspBudgetExceeded = Boolean(
    mode === "patched" && dspBudget.exceeded && !boardInfo.dsp.radioHasNewerVersion
  );
  const dspBudgetCompanionMods = new Map([
    ["main", []],
    ["panel", []],
  ]);
  if (dspBudgetExceeded) {
    for (const contributor of dspBudget.contributors) {
      for (const b of contributor.boards || []) {
        if (b !== "dsp" && dspBudgetCompanionMods.has(b)) {
          const list = dspBudgetCompanionMods.get(b);
          if (!list.includes(contributor.name)) list.push(contributor.name);
        }
      }
    }
  }

  for (const board of BOARD_ORDER) {
    const {
      targetVersion,
      bState,
      currentVersion,
      stockNeedsUpgrade,
      radioHasNewerVersion,
      modifiedByStack,
      patchLabels,
    } = boardInfo[board];
    const hadKnownBoardPatch = Boolean(bState.hadKnownPatch);
    const hadUnknownCustomBoardPatch = Boolean(bState.hadUnknownCustomPatch);
    const writtenThisSession = Boolean(bState.writtenThisSession);

    let required = false;
    let action = "skip";
    let reason = "";
    const downgradeBlocked = radioHasNewerVersion;
    const boardDspBudgetExceeded = board === "dsp" && dspBudgetExceeded;
    const downgradeSelectionBlocked = !downgradeBlocked && hasIncompatibleSelection && modifiedByStack;
    const companionMixedMods = board !== "dsp" ? dspBudgetCompanionMods.get(board) || [] : [];
    const dspBudgetSelectionBlocked =
      !downgradeBlocked &&
      !downgradeSelectionBlocked &&
      dspBudgetExceeded &&
      board !== "dsp" &&
      (modifiedByStack || companionMixedMods.length > 0);
    const selectionBlocked = downgradeSelectionBlocked || dspBudgetSelectionBlocked;
    const preview =
      patchLabels.length <= 2
        ? patchLabels.join(", ")
        : `${patchLabels.slice(0, 2).join(", ")} +${patchLabels.length - 2} more`;

    if (radioHasNewerVersion) {
      required = false;
      action = "downgrade-blocked";
      if (board === "dsp") {
        reason = modifiedByStack
          ? `Downgrade blocked — radio reports factory DSP V${currentVersion}, which is newer than the V${targetVersion} image (needed by ${preview}). Downgrading DSP can lock up the radio until Yaesu restores V${currentVersion}.`
          : `Newer factory DSP V${currentVersion} — left untouched (standard MAIN + PANEL mods never touch DSP).`;
      } else {
        reason = modifiedByStack
          ? `Downgrade blocked — radio reports ${board.toUpperCase()} V${currentVersion}, which is newer than bundled V${targetVersion} (needed by ${preview}). Live flashing is blocked to prevent a firmware downgrade.`
          : `Newer factory ${board.toUpperCase()} V${currentVersion} — left untouched (newer than Dec 2022 V${targetVersion}).`;
      }
    } else if (boardDspBudgetExceeded) {
      required = false;
      action = "dsp-budget-exceeded";
      reason = describeDspBudgetOverflow(dspBudget);
    } else if (downgradeSelectionBlocked) {
      required = false;
      action = "incompatible-selection";
      reason = `Blocked — your selection includes ${incompatibleModText}, which requires ${incompatibleBoardText} (downgrade-blocked on this radio). Remove ${incompatibleModText} above to flash compatible boards.`;
    } else if (dspBudgetSelectionBlocked) {
      required = false;
      action = "dsp-budget-exceeded";
      const over = formatByteCount(dspBudget.overflowBytes);
      const unit = dspBudget.overflowBytes === 1 ? "byte" : "bytes";
      if (companionMixedMods.length > 0) {
        const mixedText =
          companionMixedMods.length <= 2
            ? companionMixedMods.join(", ")
            : `${companionMixedMods.slice(0, 2).join(", ")} +${companionMixedMods.length - 2} more`;
        reason =
          `Blocked — your selection includes ${mixedText}, which also modify DSP, and the combined DSP image is ` +
          `${formatByteCount(dspBudget.usedBytes)} B (by ${over} ${unit} over the ${formatByteCount(dspBudget.maxBytes)} B 3-sector NOR limit). ` +
          "Drop a DSP mod under Customize to flash compatible boards.";
      } else {
        reason =
          `Blocked — your selected DSP mods total ${formatByteCount(dspBudget.usedBytes)} B ` +
          `(by ${over} ${unit} over the ${formatByteCount(dspBudget.maxBytes)} B 3-sector NOR limit), ` +
          "so firmware images cannot be prepared until a DSP mod is dropped under Customize.";
      }
    } else if (modifiedByStack) {
      required = true;
      action = "patch";
      const budgetSuffix =
        board === "dsp" && dspBudget.hasDspMods
          ? ` · ${formatByteCount(dspBudget.usedBytes)} / ${formatByteCount(dspBudget.maxBytes)} B`
          : "";
      reason =
        (stockNeedsUpgrade
          ? `Update V${currentVersion} → V${targetVersion} + patch (${preview})`
          : `Patched (${preview})`) + budgetSuffix;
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
        reason = `Previous build had custom patch(es) — switch to Restore Stock to reflash V${targetVersion} if it touched ${board.toUpperCase()}`;
      }
    } else if (mode === "stock" && !bState.inspected) {
      if (board === "main" || board === "panel") {
        required = true;
        action = "restore-stock";
        reason = `Restore stock V${targetVersion}. Step 2 reads reported versions but can’t confirm stock firmware.`;
      } else {
        required = false;
        action = "optional";
        reason = `Skip unless DSP was modified on confirmed V${targetVersion} hardware — never flash V${targetVersion} onto factory V02-06+ radios (e.g. V02-08)`;
      }
    } else {
      required = false;
      action = "skip";
      reason = currentVersion
        ? `Reports base V${currentVersion} (no known update needed — skip)`
        : board === "dsp"
          ? "Unchanged by standard MAIN/PANEL mods — leave untouched (late-production radios ship with newer factory DSP such as V02-08)"
          : "Unchanged by your mods — skip";
    }

    const unneededBlocked = !required && !downgradeBlocked && !selectionBlocked && !boardDspBudgetExceeded;
    const canForceStockReinstall = mode === "stock" && unneededBlocked;
    steps.push({
      board,
      required,
      action,
      reason,
      downgradeBlocked,
      dspBudgetExceeded: boardDspBudgetExceeded,
      dspBudgetSelectionBlocked,
      selectionBlocked,
      unneededBlocked,
      modifiedByStack,
      canForceStockReinstall,
      versionInspected: Boolean(currentVersion),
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
  const blockedBoards = steps.filter((s) => s.downgradeBlocked).map((s) => s.board);
  const selectionBlockedBoards = steps.filter((s) => s.selectionBlocked).map((s) => s.board);
  const unneededBlockedBoards = steps.filter((s) => s.unneededBlocked).map((s) => s.board);
  return {
    steps,
    requiredBoards,
    blockedBoards,
    selectionBlockedBoards,
    unneededBlockedBoards,
    incompatibleBoards: incompatibleBlockedBoards,
    incompatibleCatalogIds,
    incompatibleCustomNames,
    incompatibleMods: incompatibleLabels,
    dspBudget,
    dspBudgetExceeded,
  };
}

/**
 * Remove selected catalog mods (plus transitive dependents and orphaned
 * internal plumbing) and custom `.patch.json` files that target any board in
 * `blockedBoards` (such as `["dsp"]` on factory DSP V02-06+ / V02-08 radios).
 */
export function removeIncompatibleMods({
  selectedIds = [],
  customPatches = [],
  blockedBoards = [],
  catalog = PATCH_CATALOG,
} = {}) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const blocked = new Set(
    Array.from(blockedBoards || [], (b) => String(b || "").trim().toLowerCase()).filter(Boolean)
  );
  const originalIds = new Set(Array.from(selectedIds || []));
  const originalCustoms = Array.from(customPatches || []);
  if (blocked.size === 0) {
    const visibleCount = Array.from(originalIds).filter((id) => {
      const m = byId.get(id);
      return m && !isPlumbingPatch(m);
    }).length + originalCustoms.length;
    return {
      nextIds: originalIds,
      nextCustomPatches: originalCustoms,
      removedCatalogIds: [],
      removedDependentIds: [],
      removedCustomNames: [],
      removedLabels: [],
      remainingVisibleCount: visibleCount,
      changed: false,
      note: "",
    };
  }

  const modTouchesBlocked = (id, seen = new Set()) => {
    if (seen.has(id)) return false;
    seen.add(id);
    const mod = byId.get(id);
    if (!mod) return false;
    if (Array.from(blocked).some((b) => modTouchesBoard(mod, b))) return true;
    for (const req of mod.requires || []) {
      const reqMod = byId.get(req);
      if (reqMod && isPlumbingPatch(reqMod) && modTouchesBlocked(req, seen)) return true;
    }
    return false;
  };

  const remainingChoices = new Set();
  const removedCatalogIds = [];
  const removedSet = new Set();
  for (const mod of catalog || []) {
    if (!originalIds.has(mod.id) || isPlumbingPatch(mod)) continue;
    if (modTouchesBlocked(mod.id)) {
      removedCatalogIds.push(mod.id);
      removedSet.add(mod.id);
    } else {
      remainingChoices.add(mod.id);
    }
  }

  // Cascade removal to any remaining choice that depends on a removed mod.
  const removedDependentIds = [];
  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const id of [...remainingChoices]) {
      const mod = byId.get(id);
      if ((mod?.requires || []).some((req) => removedSet.has(req))) {
        remainingChoices.delete(id);
        removedSet.add(id);
        removedDependentIds.push(id);
        pruned = true;
      }
    }
  }

  // Re-expand internal plumbing dependencies strictly from surviving choices.
  const nextIds = new Set();
  const visited = new Set();
  const expand = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const mod = byId.get(id);
    if (!mod) return;
    for (const req of mod.requires || []) {
      if (isPlumbingPatch(byId.get(req))) expand(req);
    }
    nextIds.add(id);
  };
  for (const id of remainingChoices) expand(id);

  const nextCustomPatches = [];
  const removedCustomNames = [];
  for (const cp of originalCustoms) {
    if (Array.from(blocked).some((b) => patchTargetsBoard(cp?.doc, b))) {
      removedCustomNames.push(cp?.name || "custom patch");
    } else {
      nextCustomPatches.push(cp);
    }
  }

  const changed =
    removedCatalogIds.length > 0 ||
    removedDependentIds.length > 0 ||
    removedCustomNames.length > 0;
  const remainingVisibleCount = remainingChoices.size + nextCustomPatches.length;
  const removedLabels = [
    ...removedCatalogIds.map((id) => byId.get(id)?.shortName || id),
    ...removedDependentIds.map((id) => byId.get(id)?.shortName || id),
    ...removedCustomNames,
  ];
  const boardText = BOARD_ORDER.filter((b) => blocked.has(b)).map((b) => b.toUpperCase()).join(", ");
  let note = "";
  if (changed) {
    const directLabels = [
      ...removedCatalogIds.map((id) => byId.get(id)?.shortName || id),
      ...removedCustomNames,
    ];
    const depLabels = removedDependentIds.map((id) => byId.get(id)?.shortName || id);
    const removedSummary = depLabels.length
      ? `${directLabels.join(", ")} (and dependent ${depLabels.join(", ")})`
      : directLabels.join(", ");
    note =
      `Removed incompatible ${boardText} ${removedLabels.length === 1 ? "mod" : "mods"}: ${removedSummary}. ` +
      (remainingVisibleCount > 0
        ? `Keeping ${remainingVisibleCount} compatible ${remainingVisibleCount === 1 ? "feature" : "features"} (${boardText} left untouched).`
        : "No features remain selected — choose Recommended or pick compatible mods.");
  }

  return {
    nextIds,
    nextCustomPatches,
    removedCatalogIds,
    removedDependentIds,
    removedCustomNames,
    removedLabels,
    remainingVisibleCount,
    changed,
    note,
  };
}

/**
 * Compute in-place conflict-resolution copy and button state for Step 2 and
 * Step 3 whenever the current selection targets a downgrade-blocked board.
 */
export function describeIncompatibleSelectionAction(
  plan,
  { selectedIds = [], customPatches = [], catalog = PATCH_CATALOG } = {}
) {
  const incompatibleBoards = Array.isArray(plan?.incompatibleBoards) ? plan.incompatibleBoards : [];
  if (!incompatibleBoards.length) return null;
  const preview = removeIncompatibleMods({
    selectedIds,
    customPatches,
    blockedBoards: incompatibleBoards,
    catalog,
  });
  if (!preview.changed) return null;

  const boardText = incompatibleBoards.map((b) => b.toUpperCase()).join(", ");
  const versionSummary = incompatibleBoards
    .map((b) => {
      const step = plan?.steps?.find((s) => s.board === b);
      const ver = step?.installedVersion ? ` V${step.installedVersion}` : "";
      return b === "dsp" ? `factory DSP${ver}` : `${b.toUpperCase()}${ver}`;
    })
    .join(", ");
  const modList =
    preview.removedLabels.length <= 2
      ? preview.removedLabels.join(", ")
      : `${preview.removedLabels.slice(0, 2).join(", ")} +${preview.removedLabels.length - 2} more`;
  const blockedBoards = Array.isArray(plan?.blockedBoards) ? plan.blockedBoards : incompatibleBoards;
  const canSwitchToRecommended =
    preview.remainingVisibleCount === 0 &&
    !blockedBoards.includes("main") &&
    !blockedBoards.includes("panel");
  const removeLabel =
    preview.remainingVisibleCount > 0
      ? preview.removedLabels.length === 1
        ? `Remove ${preview.removedLabels[0]} & continue`
        : `Remove ${preview.removedLabels.length} incompatible ${boardText} mods & continue`
      : preview.removedLabels.length === 1
        ? `Remove ${preview.removedLabels[0]}`
        : `Remove ${preview.removedLabels.length} incompatible ${boardText} mods`;
  const message =
    preview.remainingVisibleCount > 0
      ? `Your selection includes ${modList}, which cannot be flashed onto ${versionSummary} (downgrade-blocked). Remove ${preview.removedLabels.length === 1 ? "it" : "them"} here to keep your ${preview.remainingVisibleCount} compatible ${preview.remainingVisibleCount === 1 ? "mod" : "mods"} and leave ${boardText} untouched.`
      : `Your selection only includes ${modList}, which cannot be flashed onto ${versionSummary} (downgrade-blocked). ` +
        (canSwitchToRecommended
          ? "Switch to Recommended (MAIN + PANEL) or remove the incompatible selection below."
          : "Remove the incompatible selection to choose compatible mods or restore stock.");
  return {
    boardText,
    versionSummary,
    removeLabel,
    recommendedLabel: "Switch to Recommended (MAIN + PANEL)",
    canSwitchToRecommended,
    message,
    preview,
  };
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
  const next = allDone
    ? "With power off, restore cables and antenna or load. Reconnect DC, turn on the supply and hold PWR/LOCK. Check Menu 18-01 MAIN for your Open Firmware build code (18-02 DSP and 18-03 LCD intentionally continue to show stock base versions such as V02-05 / V01-01 even after flashing)."
    : prevBoard === "panel" && nextBoard === "main"
      ? "MAIN wasn’t verified in this tab. If its recorded digest matches your build, leave MAIN installed."
      : nextBoard ? `Select ${nextBoard.toUpperCase()} and follow its setup steps.` : "";
  if (!next) return "";
  const reset = prevBoard === "main"
    ? "Turn off the external supply and unplug DC. Move the rear PGM switch back RIGHT (normal). "
    : "Turn off the radio and external supply and unplug DC. ";
  return reset + next;
}

// A successful stock restore drops out of the recomputed plan. Count it
// only if it was required when written and its image still matches.
export function flashResult(state, requiredBoards, uncertain) {
  const board = state.lastCompletedBoard;
  if (uncertain || state.activeOp || state.lastCompletedKind !== "flashed" || !board) return null;
  const matched = b => resolveBoardRunStatus(state.boardWriteStatus[b], state.prepared?.boards?.[b]?.sha256) === "flashed";
  if (!matched(board)) return null;
  const required = BOARD_ORDER.filter(b => requiredBoards.includes(b) ||
    (state.boardWriteStatus[b]?.required && matched(b)));
  const done = required.filter(matched).length;
  const next = required.find(b => !matched(b));
  const count = required.length ? ` · ${done} of ${required.length} required ${required.length === 1 ? "board" : "boards"} complete` : "";
  const verified = state.boardWriteStatus[board].readback;
  // A reload loses per-tab progress. Don't prompt a MAIN reflash or
  // count a previous MAIN install on the strength of a version string.
  const backToMain = board === "panel" && next === "main";
  const transition = describeBoardTransition(board, next, !next);
  return {
    board, transition, next: backToMain ? undefined : next,
    allDone: !next,
    title: board === "panel" && !verified ? `PANEL programmed · checksum matched${count}`
      : `✓ ${board.toUpperCase()} flashed${verified ? " and verified" : ""}${count}`,
    checks: board === "panel" ? (verified ? "Map and checksum matched. All 393,216 bytes matched on readback."
      : "No byte readback performed.")
      : verified ? "Checksum matched. All 384 KiB matched on readback."
      : "Transfer acknowledged. No readback performed.",
    action: backToMain ? transition
      : next ? `${next.toUpperCase()} still needs to be flashed. It uses a different programming mode.`
      : required.length ? "All required boards flashed." : "No other boards required.",
    exit: next ? "" : transition,
  };
}

export function describeTransitionSteps(prevBoard, nextBoard, allDone = false, buildCode = "") {
  if (allDone) {
    return [
      prevBoard === "main"
        ? "Remove DC power from the radio (switch off your power supply or unplug DC) and move the rear PGM switch back RIGHT (normal)."
        : "Turn the radio off and remove DC power (switch off your power supply or unplug DC).",
      "With power off, confirm rear PGM is RIGHT and reconnect your antenna or dummy load.",
      "Reconnect DC, turn on the supply, and hold PWR/LOCK to boot into normal RX.",
      buildCode
        ? `Hold [F] to open Menu 18-01 MAIN and confirm build code ${buildCode} — only 18-01 shows the custom build code; 18-02 DSP and 18-03 LCD (PANEL) intentionally continue to show stock base versions (e.g. V02-05 / V01-01) even after flashing.`
        : "Hold [F] to check Menu 18-01 MAIN (shows your Open Firmware build code if MAIN is patched, or stock V01-10) — 18-02 DSP and 18-03 LCD (PANEL) intentionally continue to show stock base versions (e.g. V02-05 / V01-01) even after flashing.",
    ];
  }
  if (!nextBoard || (prevBoard === "panel" && nextBoard === "main")) return [];
  const steps = [
    prevBoard === "main"
      ? "Remove DC power from the radio (switch off your power supply or unplug DC)."
      : "Turn the radio off and remove DC power (switch off your power supply or unplug DC).",
  ];
  if (prevBoard === "main") {
    steps.push("Move the rear PGM switch back RIGHT (normal position).");
  }
  if (nextBoard === "panel") {
    steps.push("Click Continue to PANEL below — PANEL uses BAND + FAST + PWR instead of PGM LEFT.");
  } else if (nextBoard === "dsp") {
    steps.push("Click Continue to DSP below — DSP enters write mode via F + C + PWR.");
  } else {
    steps.push(`Click Continue to ${nextBoard.toUpperCase()} below to view its entry steps.`);
  }
  return steps;
}

const BOARD_STAGE_HINTS = Object.freeze({
  main: "Rear PGM LEFT",
  panel: "BAND + FAST + PWR",
  dsp: "F + C + PWR",
});

/**
 * Pure end-to-end journey roadmap model for the Web Flasher top stepper.
 * Dynamically adapts to the exact required boards in the current flashing plan.
 */
export function computeJourneyStages({
  plan = { requiredBoards: [], steps: [] },
  stockLoaded = {},
  catVerified = false,
  hasBackup = false,
  boardWriteStatus = {},
  boardDryRunStatus = {},
  prepared = null,
  activeTarget = "main",
  postFlashVerified = false,
  postFlashSetupApplied = false,
} = {}) {
  const planBoards = Array.isArray(plan?.requiredBoards) ? plan.requiredBoards : [];
  const writeDone = (b) =>
    resolveBoardRunStatus(boardWriteStatus[b], prepared?.boards?.[b]?.sha256 || "") === "flashed";
  const dryDone = (b) =>
    resolveBoardRunStatus(boardDryRunStatus[b], prepared?.boards?.[b]?.sha256 || "") === "dry-run";
  // Preserve boards that were required when written (e.g. Stock Only restores
  // drop out of the recomputed plan once restored, just like flashResult()).
  const requiredBoards = BOARD_ORDER.filter(
    (b) => planBoards.includes(b) || (boardWriteStatus[b]?.required && writeDone(b))
  );
  const neededStock = requiredBoards.length ? requiredBoards : ["main", "panel"];
  const allStockLoaded = neededStock.every((b) => Boolean(stockLoaded[b]));
  const allBoardsFlashed = requiredBoards.length > 0 && requiredBoards.every(writeDone);
  const firstPendingBoard = requiredBoards.find((b) => !writeDone(b)) || "";

  const stages = [];
  stages.push({
    id: "firmware",
    num: "1",
    title: "Stock Firmware",
    hint: "Dec 2022 ZIP",
    status: allStockLoaded ? "done" : "current",
    badge: allStockLoaded ? "Loaded ✓" : "Step 1",
    scrollTarget: "fw-card",
  });
  stages.push({
    id: "backup",
    num: "2",
    title: "Backup & CAT",
    hint: "PGM RIGHT · normal",
    status: hasBackup ? "done" : catVerified ? "done" : allStockLoaded && !allBoardsFlashed ? "current" : "pending",
    badge: hasBackup ? "2-Pass ✓" : catVerified ? "CAT ✓" : "Step 2",
    scrollTarget: "fram-backup-card",
  });

  const downgradeConflictBoards = Array.isArray(plan?.steps)
    ? plan.steps
        .filter((s) => (s.selectionBlocked && !s.dspBudgetSelectionBlocked) || (s.downgradeBlocked && s.modifiedByStack))
        .map((s) => s.board)
    : Array.isArray(plan?.blockedBoards)
      ? plan.blockedBoards
      : [];
  const budgetConflictBoards = Array.isArray(plan?.steps)
    ? plan.steps
        .filter((s) => s.dspBudgetExceeded || s.dspBudgetSelectionBlocked)
        .map((s) => s.board)
    : [];
  const conflictBoards = downgradeConflictBoards.length ? downgradeConflictBoards : budgetConflictBoards;

  if (requiredBoards.length === 0) {
    stages.push({
      id: "boards-none",
      num: "3",
      title: "Flash Boards",
      hint: downgradeConflictBoards.length
        ? "Downgrade blocked"
        : budgetConflictBoards.length
          ? `DSP > ${formatByteCount(DSP_DAT_MAX_SIZE)} B`
          : "Up to date",
      status: conflictBoards.length ? "current" : "done",
      badge: conflictBoards.length ? "Blocked" : "0 needed",
      scrollTarget: "connect-card",
    });
  } else {
    const multiBoard = requiredBoards.length > 1;
    requiredBoards.forEach((board, idx) => {
      const done = writeDone(board);
      const dry = dryDone(board);
      const isNext = allStockLoaded && !done && (board === firstPendingBoard || board === activeTarget);
      stages.push({
        id: `board-${board}`,
        board,
        num: multiBoard ? `3${String.fromCharCode(97 + idx)}` : "3",
        title: `Flash ${board.toUpperCase()}`,
        hint: BOARD_STAGE_HINTS[board] || "",
        status: done ? "done" : isNext ? "current" : "pending",
        dryRun: !done && dry,
        badge: done ? "Flashed ✓" : dry ? "Dry Run ✓" : board === activeTarget ? "Selected" : "Next",
        scrollTarget: "connect-card",
      });
    });
  }

  stages.push({
    id: "verify",
    num: "4",
    title: "Verify & Setup",
    hint: "PGM RIGHT · USB CAT",
    status: postFlashVerified ? "done" : allBoardsFlashed ? "current" : "pending",
    badge: postFlashSetupApplied
      ? "Setup ✓"
      : postFlashVerified
        ? "Verified ✓"
        : allBoardsFlashed
          ? "Ready"
          : "Step 4",
    scrollTarget: "verify-setup-card",
  });

  let summary = "";
  if (postFlashSetupApplied) {
    summary = allBoardsFlashed
      ? "All required boards flashed, build code verified, and quick setup settings applied over USB CAT."
      : "Build code verified and quick setup settings applied over USB CAT.";
  } else if (postFlashVerified) {
    summary = allBoardsFlashed
      ? "All required boards flashed and build code verified over USB CAT — review optional settings below or disconnect."
      : "Firmware verified over USB CAT — review optional settings in Step 4 below or disconnect.";
  } else if (!allStockLoaded) {
    summary = "Step 1: Load Yaesu’s December 2022 ZIP below (or jump to Step 4 if already flashed).";
  } else if (requiredBoards.length === 0) {
    summary = downgradeConflictBoards.length
      ? `Downgrade blocked for ${downgradeConflictBoards.map((b) => b.toUpperCase()).join(", ")} — remove incompatible mods targeting newer factory firmware.`
      : budgetConflictBoards.length
        ? `DSP image exceeds the ${formatByteCount(DSP_DAT_MAX_SIZE)} B 3-sector NOR limit — drop a DSP mod above to fit.`
        : "Your selection requires no board writes — pick mods above or switch to Stock Only to restore.";
  } else if (allBoardsFlashed) {
    summary = "All required boards flashed — turn power off, confirm rear PGM is RIGHT, boot normally, and verify in Step 4 below or check Menu 18-01.";
  } else if (!catVerified && !hasBackup) {
    const seq = requiredBoards.map((b) => b.toUpperCase()).join(" → ");
    summary = `Next: Back up radio settings (FRAM) & check CAT in normal mode (or jump straight to Step 3 to flash ${seq}).`;
  } else {
    const idx = requiredBoards.indexOf(firstPendingBoard) + 1;
    summary =
      `Ready to flash ${firstPendingBoard.toUpperCase()} (board ${idx} of ${requiredBoards.length})` +
      (firstPendingBoard === "main"
        ? " — turn radio OFF and remove DC power, flip rear PGM LEFT, reconnect DC, and run Dry Run or Live Flash."
        : firstPendingBoard === "panel"
          ? " — confirm rear PGM is RIGHT, hold BAND + FAST + PWR until the orange LED lights, then flash."
          : " — follow the DSP entry steps below.");
  }

  return { stages, summary, allStockLoaded, allBoardsFlashed, firstPendingBoard };
}

export function dryRunContinuation(target, { sessionActive = false, sessionReason = "" } = {}) {
  if (!supportsDryRun(target)) return "";
  if (sessionActive) {
    return "MAIN is connected and ready in programming mode. Uncheck Dry Run and confirm below to flash directly without power-cycling, or click Disconnect if you’re finished.";
  }
  const reasonNote = sessionReason === "expired"
    ? "The open MAIN connection timed out. "
    : sessionReason === "disconnect"
      ? "USB disconnected and closed the MAIN connection. "
      : sessionReason === "unexpected-input"
        ? "Unexpected serial input closed the MAIN connection. "
        : sessionReason === "user-disconnected"
          ? "Disconnected from MAIN. "
          : "";
  return reasonNote + "To flash MAIN next: keep USB connected with PGM still LEFT, cycle your external power supply off and on again (don’t press PWR/LOCK), then uncheck Dry Run.";
}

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

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 2) return "";
  const rounded = Math.max(1, Math.round(seconds));
  if (rounded < 60) return `~${rounded}s left`;
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return secs >= 5 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
}

// Progress is presentation only. Never infer write safety or success from it.
// The pinned engine reports fractions separately for transfer and readback.
export function flashProgress(target, phase, fraction = 0, etaSeconds = null) {
  const board = target.toUpperCase();
  const waits = {
    connect: `Connecting to ${board}…`,
    erase: `Erasing ${board}…`,
    prepare: `Preparing ${board} transfer…`,
    checksum: target === "panel" ? "Checking PANEL checksum…" : `Checking ${board} checksum · readback pending`,
    finish: `Finishing ${board} checks…`,
  };
  if (waits[phase]) return { value: null, label: waits[phase] };
  if (fraction >= 1) {
    return flashProgress(target, phase === "write" && target !== "dsp" ? "checksum" : "finish");
  }
  const value = Math.max(0, Math.min(1, fraction));
  const action = phase === "readback" ? "Verifying" : "Writing";
  const amount = target === "dsp" ? "" : ` · ${Math.round(value * 384)} / 384 KiB`;
  const eta = formatEta(etaSeconds);
  const label = `${action} ${board} · ${Math.floor(value * 100)}%${amount}${eta ? ` · ${eta}` : ""}`;
  return { value, label };
}

// Only the transport knows when a wait begins, before the first progress
// callback. Keep this observer separate from the no-write classification.
export function trackFlashProgress(target, render, { now = () => Date.now() } = {}) {
  let phase = "connect";
  let phaseStartedAt = 0;
  function update(next, fraction) {
    const phaseChanged = next !== phase;
    if (!phaseChanged && fraction === undefined) return;
    if (phaseChanged) {
      phase = next;
      phaseStartedAt = next === "write" || next === "readback" ? now() : 0;
    }
    let etaSeconds = null;
    if (
      (phase === "write" || phase === "readback") &&
      typeof fraction === "number" &&
      fraction >= 0.04 &&
      fraction < 0.99 &&
      phaseStartedAt > 0
    ) {
      const elapsedSec = (now() - phaseStartedAt) / 1000;
      if (elapsedSec >= 2) {
        const est = (elapsedSec * (1 - fraction)) / fraction;
        if (Number.isFinite(est) && est >= 2 && est <= 1200) etaSeconds = est;
      }
    }
    try {
      const { value, label } = flashProgress(target, phase, fraction, etaSeconds);
      render(value, label);
    } catch { /* a broken display must not interrupt the writer */ }
  }
  return {
    sent(bytes) {
      if (target === "dsp") {
        if (bytes.length > 1) update("write");
      } else if (bytes[0] === 0x40) update("erase");
      else if (phase === "erase" && bytes[0] === 0x4f) update("prepare");
      else if (bytes[0] === 0x50) update(bytes.length === 6 ? "checksum" : "write");
      else if (bytes[0] === 0x4b) update("checksum");
      else if (bytes[0] === 0x52) update("readback");
    },
    progress(fraction) { update(phase, fraction); },
  };
}

/**
 * Isolate UI callbacks passed to 891flash so a display/DOM exception can never
 * interrupt an in-flight serial write.
 */
export function buildSafeFlashUi(logFn, progressFn, diagnosticsFn) {
  return {
    diagnostics: report => {
      try { diagnosticsFn?.(report); } catch { /* independent of the operation */ }
    },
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

// Observe actual outgoing bytes, not error text or a report. The only safe
// MCU prefix after sync is the inquiry sequence. Any other send permanently
// retires the no-write classification, even if the send itself throws.
function observeInitialSync(port, target, progress, { resumedSession = false } = {}) {
  const resumedMain = Boolean(resumedSession && target === "main");
  let phase = resumedMain
    ? "inquiries"
    : target === "dsp" ? "dsp" : target === "main" || target === "panel" ? "probe" : "unknown";
  let attempts = 0;
  let failure = "";
  const expected = { probe: 0x00, confirm: 0x55, dsp: 0x07 };
  const inquiries = [0x20, 0x27, 0x25, 0x26];
  let inquiry = 0;
  let sent = false;
  let openFailed = false;
  const transport = {
    async open(baud) {
      try {
        return await port.open(baud);
      } catch (err) {
        if (!sent && isSerialOpenError(err)) {
          openFailed = true;
        }
        throw err;
      }
    },
    clearInput: () => port.clearInput(),
    assertNoInput: () => port.assertNoInput(),
    reopen: baud => port.reopen(baud),
    drainTail: (...args) => port.drainTail(...args),
    send(bytes) {
      sent = true;
      try { progress?.sent(bytes); } catch { /* presentation must not interrupt serial I/O */ }
      failure = "";
      if (phase === "inquiries" && bytes.length === 1 && inquiry < inquiries.length && bytes[0] === inquiries[inquiry]) {
        inquiry++;
        return port.send(bytes);
      }
      phase = expected[phase] !== undefined && bytes.length === 1 && bytes[0] === expected[phase]
        ? phase + "-reply" : "unknown";
      return port.send(bytes);
    },
    async readExactly(n, timeout) {
      if (phase === "inquiries") return port.readExactly(n, timeout);
      const waiting = phase;
      phase = "unknown";
      failure = "";
      const reply = await port.readExactly(n, timeout);
      if (n !== 1) return reply;
      if (waiting === "probe-reply") {
        if (reply && reply[0] !== 0) failure = "Unexpected sync response at 19200 baud.";
        else if (reply) phase = "confirm";
        else if (++attempts === 20) failure = "No response at 19200 baud.";
        else phase = "probe";
      } else if (waiting === "confirm-reply") {
        if (reply?.[0] === 0xe6) phase = "inquiries";
        else failure = "No valid sync reply at 19200 baud.";
      } else if (waiting === "dsp-reply" && reply?.[0] !== 0x06) {
        if (++attempts === 3) failure = "No valid DSP sync reply.";
        else phase = "dsp";
      }
      return reply;
    },
  };
  return { transport, failure: err => !sent && openFailed && isSerialOpenError(err)
    ? formatSerialOpenError(err, { target }).summary
    : !sent
    ? (resumedMain ? "Open MAIN session stopped before selection. " : `${String(target || "board").toUpperCase()} preflight stopped. `) + (err?.message || "Check setup.")
    : phase === "inquiries" && inquiry > 0
    ? "Bootloader inspection stopped before selection. " + (err?.message || "Check the reply and setup.")
    : failure };
}

/**
 * Wrap a serial transport's initial `open()` call with a single guarded
 * close-and-retry on pre-write `InvalidStateError` / `NetworkError`.
 * Never wraps `reopen()` and never retries once any byte has been sent.
 */
export function wrapTransportOpenWithRetry(
  transport,
  port,
  {
    settleMs = 300,
    signal = null,
    shouldAbort = null,
    onRetry = null,
    onOpenError = null,
    sleep,
  } = {}
) {
  if (!transport || typeof transport.open !== "function") return transport;
  const origOpen = transport.open.bind(transport);
  const origSend = typeof transport.send === "function" ? transport.send.bind(transport) : null;
  let bytesSent = false;
  if (origSend) {
    transport.send = (...args) => {
      bytesSent = true;
      return origSend(...args);
    };
  }
  transport.open = async (...args) => {
    try {
      return await openSerialPortWithRetry(port, () => origOpen(...args), {
        settleMs,
        signal,
        shouldAbort,
        hasStartedWrite: () => bytesSent,
        onCloseBeforeRetry: () => transport.close?.(),
        onRetry,
        ...(sleep ? { sleep } : {}),
      });
    } catch (err) {
      if (!bytesSent && isSerialOpenError(err)) {
        try {
          onOpenError?.(err);
        } catch {
          /* ignore */
        }
      }
      throw err;
    }
  };
  return transport;
}

export async function runGuardedFlash(port, record, writer, storage = null, progress = null) {
  const sync = observeInitialSync(port, record.target, progress, { resumedSession: Boolean(record?.resumedSession) });
  if (readUncertainWrite(storage)) throw new Error("Unresolved write in another session.");
  if (!record.dryRun) {
    // A denied or malformed storage read is not evidence that the slot is empty.
    try {
      const store = storage ?? globalThis.localStorage;
      if (store.getItem(UNCERTAIN_WRITE_STORAGE_KEY) === null) writeUncertainWrite(record, store);
    } catch { /* fail closed below */ }
    if (!record.id || readUncertainWrite(storage)?.id !== record.id) {
      throw new Error("Cannot save the recovery warning. Live write not started.");
    }
  }
  let failure = "";
  try {
    await writer(sync.transport);
  } catch (err) {
    failure = sync.failure(err);
    if (!failure) {
      // Retain the stop even if site data was cleared during this transfer.
      if (!record.dryRun && !readUncertainWrite(storage)) writeUncertainWrite(record, storage);
      throw err;
    }
  }
  if (!record.dryRun && readUncertainWrite(storage)?.id === record.id) {
    clearUncertainWrite(storage);
  }
  return failure;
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

// Only the retired tabs redirect. Never forward flasher options or raw input.
export function legacyDecoderHref(hash, search = "") {
  if (!/^#decode(r)?$/i.test(hash)) return null;
  const params = new URLSearchParams(search);
  if (params.getAll("code").length === 1) {
    try {
      return decoderHref({ code: codeFromQuery(params) });
    } catch {
      // Invalid input is not a shareable version.
    }
  }
  return decoderHref();
}

export function panelMapSummary(report, passed) {
  const m = report?.mapReply;
  const result = passed ? "Product, unit, User MAT, map checksum and all 14 ranges matched."
    : `Stopped at ${report?.phase || "setup"}.`;
  const times = m?.receivedBytes ? ` First/last host read: ${m.firstMs}/${m.lastMs} ms.` : "";
  const counts = m ? ` Map: ${m.receivedBytes}/117 bytes in ${m.elapsedMs} ms.${times}` : "";
  return `${result}${counts} No selection, write or firmware read. This does not test programming-state readback. ` +
    "Stop here. Save diagnostics before leaving. Any later attempt requires a new page and fresh physical entry.";
}

export const PANEL_ENGINE_SHA256 = "495dd62bd23684957f19806e1102ba1ceea5ba16feb1de02277108a49e30ff9a";
export const PANEL_TRANSPORT_SHA256 = "bae0d6208e89d52342cd09937b29c32d2fb4b624905d8d87f7c21449fcae44d2";

// All ordinary PANEL jobs have the same contract, including after a MAIN
// update. Only the engine can recognize a qualified relay on this connection.
export function panelWriteOptions({ firmware, expected, ui }) {
  return { target: "panel", dryRun: false, firmware, expected, ui, verification: "compatibility-or-full" };
}

export function checkPanelSession(state, op, record, owner) {
  if (state.activeOp !== op || op.target !== "panel" || state.target !== op.target ||
      state.port !== op.port || !owner || owner.id !== record.id || owner.target !== op.target ||
      owner.sha256 !== op.sha256 || owner.dryRun !== false) {
    throw new Error("PANEL session or write owner changed. Stop.");
  }
}

// Do not infer the method from options or the planned image. Require the
// pinned writer's completed report before retiring the uncertain-write stop.
export function panelWriteResult(report, intent, board) {
  const full = report?.verification === "checksum+readback";
  const sum = board.bytes.reduce((a, b) => a + b, 0x01fe0000);
  if (report?.target !== "panel" || report.intent !== intent || report.outcome !== "complete" ||
      report.dryRun !== false || report.imageSha256 !== board.sha256 || !report.digestPinned ||
      report.imageBytes !== 393216 || !report.eraseAck || report.blockAcks !== 3072 || !report.endAck ||
      report.status?.length !== 3 || report.status.some(s => s.error !== 0) ||
      report.reportedSum !== sum || report.expectedSum !== sum || report.readback !== full ||
      report.eraseMapRequested !== full || report.matchedBytes !== (full ? 393216 : 0) ||
      (full ? !report.mapValidated || report.mapReply?.receivedBytes !== 117 || report.eraseBlocks?.length !== 14
        : report.verification !== "checksum" || intent !== "compatibility-or-full")) {
    throw new Error("PANEL verification incomplete or inconsistent. Stop; do not retry.");
  }
  return full;
}

function requirePanelEngine(engine, { pageRef, moduleRef, meta }) {
  if (pageRef !== FLASH_891_ENGINE_REF || moduleRef !== FLASH_891_ENGINE_REF || meta?.ref !== FLASH_891_ENGINE_REF ||
      meta.repo !== "rwjblue/891flash" || meta.unpinned !== false || meta.files_sha256?.["flash.js"] !== PANEL_ENGINE_SHA256 ||
      meta.files_sha256["transport.js"] !== PANEL_TRANSPORT_SHA256 ||
      typeof engine.flashPanelChecksum !== "function" || typeof engine.inspectPanelMap !== "function" ||
      typeof engine.flashPanelVerified !== "function" || typeof engine.WebSerialTransport?.prototype?.closeChecked !== "function" ||
      typeof engine.WebSerialTransport?.prototype?.assertNoInput !== "function") {
    throw new Error("PANEL flasher files are missing or out of date. Reload before continuing. No commands sent.");
  }
}

// A stale generic writer must never interpret a PANEL request. Also check
// capability before starting another board in a plan that needs PANEL.
export function selectFlashWriter(engine, { target, dryRun, requiredBoards }, assets) {
  if (dryRun && !supportsDryRun(target)) throw new Error("Dry Run is supported for MAIN only.");
  if (target === "panel" || (!dryRun && requiredBoards.includes("panel"))) requirePanelEngine(engine, assets);
  if (target === "panel") return engine.flashPanelVerified;
  if (target === "main") return engine.flashFirmware;
  if (target === "dsp") return engine.flashDsp;
  throw new Error("Unknown target");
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
  verifiedPort = false,
  sessionVerified = false,
  skipCat = false,
  labMode = false,
  stickyNewerDspVersion = "",
  downgradeBlocked = false,
  dspBudgetExceeded = false,
  dspBudgetSelectionBlocked = false,
  selectionBlocked = false,
  unneededBlocked = false,
  downgradeReason = "",
  unneededReason = "",
  boardVersionInspected,
  boardVersionConfirmed = false,
  dspVersionInspected,
  dspVersionConfirmed = false,
  busy = false,
  activeOp = null,
  serialBusy = false,
  hasUncertainWrite = false,
  returningToNormal = false,
  heldSessionActive = false,
}) {
  if (activeOp) {
    const activeLabel = String(activeOp.target || target || "main").toUpperCase();
    return {
      disabled: true,
      isLiveWrite: !activeOp.dryRun,
      label: activeOp.dryRun ? `Running Dry Run (${activeLabel})…` : `Flashing ${activeLabel}…`,
      reason: "Operation in progress",
    };
  }
  const boardLabel = String(target || "main").toUpperCase();
  if (busy || serialBusy) {
    return {
      disabled: true,
      isLiveWrite: !dryRun,
      label: serialBusy ? "Serial Port Busy…" : dryRun ? `Running Dry Run (${boardLabel})…` : `Flashing ${boardLabel}…`,
      reason: "Serial operation in progress",
    };
  }
  if (hasUncertainWrite) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: "Blocked — Unresolved Write Warning",
      reason:
        "Resolve the uncertain write warning above (after reading the recovery guide) before starting another flash or dry run.",
    };
  }
  if (downgradeBlocked) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: `Blocked — Downgrade Prevented (${boardLabel})`,
      reason:
        downgradeReason ||
        `Radio reports a newer ${boardLabel} version than this image; downgrading is blocked.`,
    };
  }
  if (dspBudgetExceeded) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: `Blocked — DSP Exceeds ${formatByteCount(DSP_DAT_MAX_SIZE)} B (${boardLabel})`,
      reason:
        downgradeReason ||
        `Combined DSP image exceeds the ${formatByteCount(DSP_DAT_MAX_SIZE)} B 3-sector NOR limit; drop a DSP mod above to fit.`,
    };
  }
  if (selectionBlocked) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: dspBudgetSelectionBlocked
        ? `Blocked — DSP Exceeds ${formatByteCount(DSP_DAT_MAX_SIZE)} B (${boardLabel})`
        : `Blocked — Incompatible Mod Selection (${boardLabel})`,
      reason:
        downgradeReason ||
        (dspBudgetSelectionBlocked
          ? `Drop a DSP mod so the combined DSP image fits within the ${formatByteCount(DSP_DAT_MAX_SIZE)} B 3-sector NOR limit before flashing companion boards.`
          : "Remove mods that target a downgrade-blocked board before flashing."),
    };
  }
  if (returningToNormal) {
    return { disabled: true, isLiveWrite: false, label: "Board complete · select a board above", reason: "Select a board to see its entry steps first." };
  }
  if (unneededBlocked) {
    return {
      disabled: true,
      isLiveWrite: false,
      label: `No Flash Needed (${boardLabel})`,
      reason:
        unneededReason ||
        `No firmware change is needed for ${boardLabel} with your current selection; flashing is disabled.`,
    };
  }
  if (dryRun) {
    if (!supportsDryRun(target)) {
      return {
        disabled: true,
        isLiveWrite: false,
        label: `Dry Run unavailable (${boardLabel})`,
        reason: "Dry Run is supported for MAIN only",
      };
    }
    return {
      disabled: !hasPort,
      isLiveWrite: false,
      label: heldSessionActive ? `Recheck Connection (${boardLabel})` : `Connect & Dry Run (${boardLabel})`,
      reason: hasPort ? "" : "Select a CAT serial port first",
    };
  }
  const effectiveVerified = Boolean(verifiedPort || sessionVerified);
  const dspBlockedByStickyNewer = target === "dsp" && Boolean(stickyNewerDspVersion) && !labMode;
  if (dspBlockedByStickyNewer && !effectiveVerified) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: "CAT Verification Required (DSP)",
      reason:
        `This browser previously saw factory DSP V${stickyNewerDspVersion}. Run Step 2 Connect & Verify in normal mode, or dismiss the newer-radio reminder above if connecting a different radio.`,
    };
  }
  if (!effectiveVerified && !skipCat) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: "CAT not verified",
      reason:
        target === "dsp"
          ? "Use Connect & Verify in normal mode (strongly recommended for DSP), or skip CAT and confirm Menu 18-02 DSP VERSION is V02-05 or older."
          : "Use Connect & Verify in normal mode or explicitly skip CAT for this attempt.",
    };
  }
  const versionInspected =
    boardVersionInspected !== undefined
      ? Boolean(boardVersionInspected)
      : target === "dsp"
        ? Boolean(dspVersionInspected)
        : false;
  const versionConfirmed = Boolean(boardVersionConfirmed || (target === "dsp" && dspVersionConfirmed));
  if (dspBlockedByStickyNewer && !versionInspected) {
    return {
      disabled: true,
      isLiveWrite: true,
      label: "DSP Version Not Verified Over CAT",
      reason:
        `This browser previously saw factory DSP V${stickyNewerDspVersion} and CAT did not report a DSP version. Retry Step 2 Connect & Verify in normal mode, or dismiss the newer-radio reminder above if connecting a different radio.`,
    };
  }
  if (!versionInspected && !versionConfirmed) {
    const menuHint =
      target === "main"
        ? `Menu 18-01 MAIN VERSION is V${STOCK_BOARD_VERSIONS.main} or older`
        : target === "panel"
          ? `Menu 18-03 LCD VERSION is V${STOCK_BOARD_VERSIONS.panel} or older`
          : `Menu 18-02 DSP VERSION is V${STOCK_BOARD_VERSIONS.dsp} or older`;
    return {
      disabled: true,
      isLiveWrite: true,
      label: `Confirm ${boardLabel} Version First`,
      reason: `Verify ${menuHint} (via Step 2 Connect & Verify or the confirmation checkbox above) before flashing ${boardLabel}.`,
    };
  }
  const canLive = Boolean(hasPort && hasPreparedBoard && liveConfirm);
  return {
    disabled: !canLive,
    isLiveWrite: true,
    label: heldSessionActive && target === "main" ? `Erase & Flash ${boardLabel} (Open Session)` : `Erase & Flash ${boardLabel}`,
    reason: !hasPort
      ? "Select a CAT serial port first"
      : !hasPreparedBoard
        ? `Load stock ${boardLabel} firmware first`
        : !liveConfirm
          ? "Check the confirmation box above before erasing flash"
          : "",
  };
}

const BUILD_CODE_NOTE = "Loaded from build code. Compare SHA-256 hashes when matching a specific build.";

const EVIDENCE_GROUPS = [
  ["bench", "Radio tested", "radioTested"],
  ["issue", "Known issues", "issues"],
  ["cpu", "Simulator tested", "simTested"],
  ["untested", "Untested", "untested"],
];

// One classification for both the picker and selection warning. An unknown
// status must never put an item into a tested group or hide its warning.
export function classifySelectedMods(modIds, catalog = PATCH_CATALOG) {
  const byId = new Map(catalog.map((m) => [m.id, m]));
  const groups = Object.fromEntries(EVIDENCE_GROUPS.map(([, , key]) => [key, []]));
  const labMods = [];
  for (const id of modIds || []) {
    const item = byId.get(id);
    if (!item) continue;
    const key = EVIDENCE_GROUPS.find(([status]) => status === item.status)?.[2] || "untested";
    groups[key].push(item);
    if (item.status !== "bench") labMods.push(item);
  }
  return { ...groups, labMods };
}

export function groupFlashModsByEvidence(catalog = PATCH_CATALOG) {
  const list = Array.isArray(catalog) ? catalog : [];
  const groups = classifySelectedMods(list.map((m) => m.id), list);
  return EVIDENCE_GROUPS.map(([id, title, key]) => ({ id, title, items: groups[key] }))
    .filter((g) => g.items.length > 0);
}

/**
 * Parse the build selection and target. Links never select a write mode.
 */
export function parseFlashPageQuery(search = "", options) {
  const params = new URLSearchParams(String(search || ""));
  const targetRaw = (params.get("target") || "").trim().toLowerCase();
  const target = targetRaw === "main" || targetRaw === "panel" || targetRaw === "dsp" ? targetRaw : "main";
  if (params.has("code") && (params.getAll("code").length !== 1 || params.has("mods") || params.has("preset"))) {
    return {
      target, mode: "patched", selectedIds: new Set(), decodedFromUrl: null, missingCustomPatch: false,
      queryError: "This link has an unknown or ambiguous selection. Choose mods or a preset to continue.",
    };
  }
  if (params.has("code")) {
    let decoded;
    try {
      decoded = decodeVersionCode(codeFromQuery(params), options);
    } catch (err) {
      return {
        target, mode: "patched", selectedIds: new Set(), decodedFromUrl: null, missingCustomPatch: false,
        queryError: `Invalid URL build code: ${err.message}. Select a preset or mods explicitly below.`,
      };
    }
    const retired = retiredBuildMods(decoded.modIds);
    if (decoded.version === 1 && retired.length) {
      const guidance = retired.map(mod => mod.retirementReason).filter(Boolean).join(" ");
      return {
        target, mode: "patched", selectedIds: new Set(), decodedFromUrl: decoded,
        missingCustomPatch: false,
        queryError: `Build code ${decoded.canonicalCode} includes ${retired.map(mod => mod.shortName).join(", ")} and cannot be rebuilt.${guidance ? ` ${guidance}` : ""} Select mods or a preset explicitly.`,
      };
    }
    const unknownBits = Array.isArray(decoded.unknownBits) ? decoded.unknownBits : [];
    if (unknownBits.length > 0) {
      return {
        target,
        mode: "patched",
        selectedIds: new Set(decoded.modIds), // retain known choices for an explicit edit, not for handoff
        missingCustomPatch: false,
        decodedFromUrl: decoded,
        queryError: `Build code ${decoded.canonicalCode} sets unrecognized mod bit(s) [${unknownBits.join(", ")}] from a newer catalog. Do not treat as stock; update the site or choose mods explicitly.`,
      };
    }
    const rebuildError = recipeTransferError(decoded, options);
    if (rebuildError) {
      return {
        target, mode: "patched", selectedIds: new Set(), decodedFromUrl: decoded,
        missingCustomPatch: false,
        queryError: decoded.version === 2 ? rebuildError
          : `Build code ${decoded.canonicalCode} cannot be rebuilt: ${rebuildError} Select a valid combination below.`,
      };
    }
    const hasModsOrCustom = decoded.modIds.length > 0 || Boolean(decoded.custom);
    const mode = hasModsOrCustom ? "patched" : "stock";
    return {
      target,
      mode,
      selectedIds: new Set(decoded.modIds),
      missingCustomPatch: Boolean(decoded.custom),
      decodedFromUrl: decoded,
      selectionNote: BUILD_CODE_NOTE,
      queryError: "",
    };
  }

  const resolved = parseCatalogSelection(search);
  if (resolved?.hasExplicitSelection) {
    const mode = resolved.patchIds.size > 0 ? "patched" : "stock";
    const explicitPreset = (params.get("preset") || "").trim().toLowerCase();
    const matchedPreset = explicitPreset && DISTRIBUTION_PRESETS.some(p => p.id === explicitPreset)
      ? explicitPreset
      : mode === "stock"
        ? ""
        : matchFlashPresetId(resolved.patchIds);
    return {
      target,
      mode,
      presetId: matchedPreset,
      selectedIds: resolved.patchIds,
      selectionNote: resolved.note,
      missingCustomPatch: false,
      decodedFromUrl: null,
      queryError: "",
    };
  }

  if (resolved?.error) {
    return {
      target,
      mode: "patched",
      presetId: "custom",
      selectedIds: new Set(),
      missingCustomPatch: false,
      decodedFromUrl: null,
      queryError: resolved.error,
    };
  }

  // Canonical Recommended firmware shared across Overview, Features, Simulator, and Install.
  return {
    target,
    mode: "patched",
    presetId: "recommended",
    selectedIds: new Set(RECOMMENDED_PATCH_IDS),
    selectionNote: "",
    missingCustomPatch: false,
    decodedFromUrl: null,
    queryError: "",
  };
}

function matchFlashPresetId(selectedIds) {
  const ordered = canonicalOrderPatchIds(Array.from(selectedIds || []), { includeNonSimulatable: true });
  for (const preset of ACTIVE_PRESETS) {
    if (preset.id !== "recommended" && preset.id !== "recommended-modekeys") continue;
    const presetOrdered = canonicalOrderPatchIds(preset.patchIds, { includeNonSimulatable: true });
    if (
      ordered.length === presetOrdered.length &&
      ordered.every((id, i) => id === presetOrdered[i])
    ) {
      return preset.id;
    }
  }
  return "custom";
}

function todayIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

const BUILD_CODE_PRESET_LABELS = Object.freeze({
  stock: "Stock",
  recommended: "Recommended",
  "recommended-modekeys": "Recommended (Mode Keys)",
});

function formatModCount(count) {
  return `${count} ${count === 1 ? "mod" : "mods"}`;
}

/**
 * Format a v2 build-code capacity overflow into plain, operator-friendly
 * guidance so operators know this is a Menu 18-01 code limit rather than a
 * radio flash or RAM memory limit.
 */
export function describeBuildCodeOverflow(details) {
  if (!details) return "";
  const {
    closestPreset,
    distance,
    added = 0,
    removed = 0,
    maxGuaranteedDistance,
    overBy,
    bases = [],
  } = details;
  const presetLabel = BUILD_CODE_PRESET_LABELS[closestPreset] || closestPreset;
  const diffWord = distance === 1 ? "difference" : "differences";
  let breakdown = "";
  if (closestPreset === "stock") {
    breakdown = ` (${formatModCount(added)} selected)`;
  } else if (removed > 0 && added > 0) {
    breakdown = ` (${removed} unchecked, ${added} added)`;
  } else if (removed > 0) {
    breakdown = ` (${removed} unchecked)`;
  } else if (added > 0) {
    breakdown = ` (${added} added)`;
  }

  let guidance;
  if (closestPreset === "stock") {
    const hasRecommended = Array.isArray(bases) && bases.some((b) => b.preset === "recommended");
    guidance = hasRecommended
      ? `To get back within the limit, uncheck ${formatModCount(overBy)} — or start from the Recommended preset.`
      : `To get back within the limit, uncheck ${formatModCount(overBy)}.`;
  } else if (removed > 0 && added > 0) {
    if (removed >= overBy && added >= overBy) {
      guidance =
        `To get back within the limit, keep ${overBy} more ${presetLabel} ${overBy === 1 ? "mod" : "mods"} checked ` +
        `or uncheck ${overBy} extra opt-in ${overBy === 1 ? "mod" : "mods"}.`;
    } else if (removed >= overBy) {
      guidance =
        `To get back within the limit, keep ${overBy} more ${presetLabel} ${overBy === 1 ? "mod" : "mods"} checked ` +
        `(or reduce differences by ${overBy} across checked and unchecked mods).`;
    } else if (added >= overBy) {
      guidance =
        `To get back within the limit, uncheck ${overBy} extra opt-in ${overBy === 1 ? "mod" : "mods"} ` +
        `(or reduce differences by ${overBy} across checked and unchecked mods).`;
    } else {
      guidance =
        `To get back within the limit, reduce differences from ${presetLabel} by ${overBy} ` +
        `(keep more ${presetLabel} mods checked and uncheck extra opt-in mods).`;
    }
  } else if (removed > 0) {
    guidance = `To get back within the limit, keep ${overBy} more ${presetLabel} ${overBy === 1 ? "mod" : "mods"} checked.`;
  } else {
    guidance = `To get back within the limit, uncheck ${overBy} extra opt-in ${overBy === 1 ? "mod" : "mods"}.`;
  }

  return (
    "Your radio is not out of flash or RAM memory — this combination just can’t fit in the " +
    `10-character Menu 18-01 firmware build code. Your selection has ${distance} ${diffWord} ` +
    `from ${presetLabel}${breakdown}, which is ${overBy} over the guaranteed limit of ` +
    `${maxGuaranteedDistance}. ${guidance}`
  );
}

function isBuildCodeOverflowError(err) {
  return err instanceof BuildCodeV2Error && err.code === "selection-overflow" && Boolean(err.details);
}

// An unencodable selection is neither a stock build nor a custom build code.
export function flashBuildPreview({ modIds, custom, patchesMain, prepared, queryError, date = todayIsoLocal(),
  lookupDistribution = lookupFirmwareDistribution }) {
  if (queryError || (!modIds.length && !custom)) {
    return {
      buildInfo: null,
      display: queryError ? "Invalid selection" : "V01-10 (Stock)",
      code: queryError ? "" : "V01-10",
      label: queryError ? "Review the selection below." : "Stock firmware · no build code added",
      error: queryError || "",
    };
  }
  try {
    const { revision, snapshotSha256 } = FIRMWARE_DISTRIBUTION;
    const distributionSnapshot = lookupDistribution(revision);
    if (!distributionSnapshot) throw new Error("Missing current firmware distribution. Reload the site before preparing firmware.");
    if (distributionSnapshot.revision !== revision || distributionSnapshot.snapshotSha256 !== snapshotSha256) {
      throw new Error("Stale firmware distribution. Reload the site before preparing firmware.");
    }
    const buildInfo = encodeFirmwareBuildCode({ date: prepared?.buildInfo?.date ?? date, modIds, custom, distributionSnapshot });
    return {
      buildInfo,
      display: `${buildInfo.code} (v${buildInfo.version})`,
      code: buildInfo.extendedCode || buildInfo.code,
      label: patchesMain
        ? "Shown in Menu 18-01 MAIN and CAT VS; after flashing (18-02 DSP and 18-03 LCD keep stock base versions)."
        : "Selection code only (no patched MAIN selected).",
      error: "",
    };
  } catch (err) {
    const isOverflow = isBuildCodeOverflowError(err);
    return {
      buildInfo: null,
      display: "Can’t prepare firmware",
      code: "",
      label: isOverflow
        ? "Your selection is unchanged — too many differences for the 10-character Menu 18-01 build code."
        : "Your selection is unchanged. Review the options below.",
      error: isOverflow ? describeBuildCodeOverflow(err.details) : (err.message || String(err)),
    };
  }
}

// A prior capture remains in history, not in the new export. On cancellation
// or failure the operator must explicitly reselect it.
export function beginBackupCapture(state) {
  state.framBusy = true;
  state.selectedBackupId = "";
  state.selectedBackup = null;
}

export function resolveBackupExports(state) {
  const planSteps = Array.isArray(state.lastPlan?.steps)
    ? new Map(state.lastPlan.steps.map(s => [s.board, s]))
    : null;
  const boardsReady = ["main", "panel", "dsp"].filter(k => {
    if (!state.prepared?.boards?.[k]) return false;
    if (!planSteps) return true;
    const step = planSteps.get(k);
    return !step || (Boolean(step.required) && !step.downgradeBlocked && !step.selectionBlocked && !step.dspBudgetExceeded);
  });
  const targetStep = planSteps?.get(state.target);
  const manifestReady = Boolean(state.prepared?.boards?.[state.target]) &&
    !targetStep?.downgradeBlocked &&
    !targetStep?.selectionBlocked &&
    !targetStep?.dspBudgetExceeded;
  const missingReq = (state.lastPlan?.requiredBoards || []).filter(b => !boardsReady.includes(b));
  const hasBackup = Boolean(!state.framBusy && state.selectedBackup?.bytes);
  const hasComplete2Pass = Boolean(hasBackup && state.selectedBackup.pass2Bytes);
  const hasAnyBoard = boardsReady.length > 0;
  let label = "Download ZIP";
  if (state.framBusy) label = "Backup in progress…";
  else if (!hasAnyBoard && hasBackup) label = "Download Backup ZIP (no firmware)";
  else if (hasAnyBoard && !hasBackup) label = "Download Firmware ZIP (no backup)";
  else if (hasComplete2Pass && !missingReq.length) label = "Download Complete Bundle (.zip)";
  else if (hasBackup) label = "Download ZIP (incomplete)";
  return {
    boardsReady, missingReq, hasBackup, hasComplete2Pass, hasAnyBoard, label,
    zipDisabled: state.framBusy || !(hasAnyBoard || hasBackup),
    copyDisabled: state.framBusy || Boolean(state.buildCodeError),
    manifestDisabled: state.framBusy || !manifestReady,
  };
}

// This only binds an earlier normal-mode model check to the selected handle.
// The two MCU loaders do not identify a physical unit or distinguish boards.
export function verifiedCatPort(verified, port, baud) {
  return Boolean(port && port.connected !== false && verified?.port === port && verified.baud === baud);
}

// Neither USB metadata nor a restored checkbox identifies a connection. Bind
// both write choices to the actual handle and prepared image, not just a name.
export function matchesWriteIntent(intent, { port, baud, target, image, verifiedPort, sessionVerified = false }) {
  const effectiveVerified = Boolean(verifiedPort || sessionVerified);
  return Boolean(intent && port && port.connected !== false && image?.sha256 &&
    intent.port === port && intent.baud === baud && intent.target === target &&
    intent.image === image && intent.sha256 === image.sha256 &&
    (intent.skipCat ? !effectiveVerified : effectiveVerified));
}

export function extractPortFingerprint(port) {
  if (!port || typeof port.getInfo !== "function") return null;
  try {
    const info = port.getInfo() || {};
    const usbVendorId = Number.isFinite(info.usbVendorId) ? info.usbVendorId : null;
    const usbProductId = Number.isFinite(info.usbProductId) ? info.usbProductId : null;
    if (usbVendorId === null && usbProductId === null) return null;
    return { usbVendorId, usbProductId };
  } catch {
    return null;
  }
}

export function portFingerprintsConflict(prevFp, nextFp) {
  if (!prevFp || !nextFp) return false;
  if (
    !Number.isFinite(prevFp.usbVendorId) ||
    !Number.isFinite(prevFp.usbProductId) ||
    !Number.isFinite(nextFp.usbVendorId) ||
    !Number.isFinite(nextFp.usbProductId)
  ) {
    return false;
  }
  return prevFp.usbVendorId !== nextFp.usbVendorId || prevFp.usbProductId !== nextFp.usbProductId;
}

export function hasSessionRadioVerification(radioVersions) {
  if (!radioVersions || typeof radioVersions !== "object") return false;
  return Boolean(
    radioVersions.idReply === "ID0650;" ||
      Number.isFinite(radioVersions.inspectedAt)
  );
}

export function hasSessionRadioData(session) {
  if (!session || typeof session !== "object") return false;
  if (session.radioVersions) return true;
  if (session.selectedBackup) return true;
  for (const b of BOARD_ORDER) {
    if (session.boardWriteStatus?.[b] || session.boardDryRunStatus?.[b]) return true;
  }
  return false;
}

export function resetRadioSessionState(session) {
  session.verifiedCat = null;
  session.writeIntent = null;
  session.forceStockReinstallBoard = "";
  session.radioVersions = null;
  session.boardWriteStatus = { main: null, panel: null, dsp: null };
  session.boardDryRunStatus = { main: null, panel: null, dsp: null };
  session.lastCompletedBoard = "";
  session.lastCompletedKind = "";
  session.selectedBackup = null;
  session.selectedBackupId = "";
  session.preFlashUpgradeContext = null;
  session.lastVerifiedDevice = null;
  session.sessionDisconnected = false;
  return session;
}

/**
 * Apply a USB disconnect (`nextPort === null`, `reason === "disconnect"`) or
 * serial port selection (`reason === "select"`) to the in-memory radio session.
 *
 * Transient USB disconnects and same-VID/PID re-selections preserve verified
 * `radioVersions`, `boardWriteStatus`, `boardDryRunStatus`, `selectedBackup`,
 * and `preFlashUpgradeContext` (keeping downgrade blocks intact!) while always
 * clearing handle-bound `verifiedCat` and `writeIntent`. Selecting a different
 * USB VID/PID resets the radio session as a different device.
 */
export function applyPortTransition(session, nextPort, { reason = "select" } = {}) {
  if (nextPort === session.port) {
    return {
      changed: false,
      preservedSession: hasSessionRadioData(session),
      resetDevice: false,
    };
  }
  const prevFp = session.lastVerifiedDevice || extractPortFingerprint(session.port);
  const nextFp = extractPortFingerprint(nextPort);
  const hadSession = hasSessionRadioData(session);

  if (reason === "disconnect" || !nextPort) {
    session.port = null;
    session.verifiedCat = null;
    session.writeIntent = null;
    session.forceStockReinstallBoard = "";
    session.sessionDisconnected = hadSession;
    return {
      changed: true,
      preservedSession: hadSession,
      resetDevice: false,
    };
  }

  if (portFingerprintsConflict(prevFp, nextFp)) {
    resetRadioSessionState(session);
    session.port = nextPort;
    return {
      changed: true,
      preservedSession: false,
      resetDevice: true,
    };
  }

  session.port = nextPort;
  session.verifiedCat = null;
  session.writeIntent = null;
  session.forceStockReinstallBoard = "";
  session.sessionDisconnected = false;
  return {
    changed: true,
    preservedSession: hadSession,
    resetDevice: false,
  };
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
  const redirect = legacyDecoderHref(location.hash, location.search);
  if (redirect) {
    location.replace(redirect);
    return;
  }
  const $ = (id) => document.getElementById(id);
  const hasWebSerial = typeof navigator !== "undefined" && "serial" in navigator;
  const updateNavRecipes = createNavRecipeUpdater(document, ["./features.html", "./simulator.html", "./flash.html", "./manual.html"]);

  const initial = parseFlashPageQuery(globalThis.location?.search || "");

  // Don't inherit browser-restored form state on navigation.
  $("chk-dry-run").checked = true;
  $("chk-force-stock-reinstall").checked = false;
  $("chk-skip-cat").checked = false;
  $("chk-confirm-board-version").checked = false;
  $("chk-confirm-erase").checked = false;

  const state = {
    mode: initial.mode, // "stock" | "patched"
    activePresetId: initial.presetId ?? (initial.mode === "stock" ? "" : matchFlashPresetId(initial.selectedIds)),
    selectedIds: initial.selectedIds,
    selectionNote: initial.selectionNote || "",
    customPatches: [], // Array<{ name: string, doc: object }>
    missingCustomPatch: Boolean(initial.missingCustomPatch),
    queryError: String(initial.queryError || ""), // belongs to the patched selection, even in Stock mode
    writeIntent: null, // in-memory only; never part of verification or a bundle
    forceStockReinstallBoard: "", // explicit same-version Restore Stock opt-in for one board in memory
    target: initial.target, // "main" | "panel" | "dsp"
    manualTargetOverride: Boolean(
      new URLSearchParams(globalThis.location?.search || "").has("target")
    ),
    boardWriteStatus: { main: null, panel: null, dsp: null },
    boardDryRunStatus: { main: null, panel: null, dsp: null },
    lastCompletedBoard: "",
    lastCompletedKind: "", // "flashed" | "dry-run" | ""
    returningToNormal: false,
    failedSyncTarget: "",
    lastPlan: null,
    radioVersions: null,
    lastVerifiedDevice: null,
    sessionDisconnected: false,
    serialOpenError: null,
    preFlashUpgradeContext: null,
    upgradeRadio: null,
    upgradeBusy: false,
    upgradePlan: null,
    upgradeLiveButtons: null,
    upgradeMenuBusDefaultMask: null,
    upgradeSelectedMenus: new Set(),
    upgradeSelectedBundles: new Set(),
    upgradeSelectedOverrides: new Set(),
    upgradeMenuStatuses: {},
    upgradeBundleStatuses: {},
    upgradeAppliedCount: 0,
    upgradeVerifiedCode: "",
    upgradeStatusText: "",
    upgradeErrorText: "",
    stockMain: null,
    stockPanel: null,
    stockDsp: null,
    stockMainName: "",
    stockPanelName: "",
    stockDspName: "",
    prepared: null, // result of prepareFlashingImages()
    preparedError: "",
    customUploadError: "",
    buildInfo: null, // validated v2 recipe and its distribution receipt
    buildCodeError: "",
    port: null,
    busy: false,
    activeOp: null, // immutable snapshot of an in-flight flash/dry-run
    bootAttempted: false, // map inquiry must be the first and only boot operation
    mapStopped: false,
    serialBusy: false, // shared lock across Backup and Flash
    verifiedCat: null,
    framBusy: false,
    framAbort: null,
    restoreBusy: false,
    restoreWriting: false,
    restoreAbort: null,
    restoreBackups: [],
    restoreUploadedFile: null,
    restoreSourceBytes: null,
    restoreSourceLabel: "",
    restoreSourceSha: "",
    restoreLiveBytes: null,
    restoreLiveSha: "",
    restoreLiveCapturedAt: 0,
    restoreDiff: null,
    restorePlan: null,
    restoreSelectedRegions: [],
    restorePreserveCat: true,
    memoryFramBackups: [], // session-only fallback if IndexedDB persistence fails
    selectedBackup: null, // explicit same-session or user-confirmed backup for Bundle ZIP
    selectedBackupId: "",
    changelogIndex: null,
    vendorMeta: null,
    lastDiagnostics: null,
    heldSession: null, // bounded live MAIN dry-run session + held radio lock
    lastSessionClosedReason: "",
    wakeLock: null,
  };

  async function acquireWakeLock() {
    if (state.wakeLock || !globalThis.navigator?.wakeLock?.request) return;
    try {
      const sentinel = await globalThis.navigator.wakeLock.request("screen");
      state.wakeLock = sentinel;
      sentinel.addEventListener?.("release", () => {
        if (state.wakeLock === sentinel) state.wakeLock = null;
      });
    } catch {
      /* ignore when unsupported, hidden tab, or denied */
    }
  }

  async function releaseWakeLock() {
    const sentinel = state.wakeLock;
    state.wakeLock = null;
    if (!sentinel) return;
    try {
      await sentinel.release();
    } catch {
      /* ignore */
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && (state.activeOp || state.framBusy || state.restoreBusy)) {
      void acquireWakeLock();
    }
  });

  globalThis.addEventListener?.("beforeunload", (event) => {
    if (!state.activeOp && !state.restoreWriting) return;
    event.preventDefault();
    event.returnValue = "";
  });

  function playCompletionChime() {
    if ($("chk-flash-chime")?.checked === false) return;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const start = ctx.currentTime + 0.02;
      const playTone = (freq, offset, dur) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start + offset);
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.linearRampToValueAtTime(0.06, start + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start + offset);
        osc.stop(start + offset + dur + 0.02);
      };
      playTone(523.25, 0, 0.18);
      playTone(659.25, 0.14, 0.28);
      setTimeout(() => {
        try { void ctx.close(); } catch { /* ignore */ }
      }, 750);
    } catch {
      /* ignore audio-policy or headless errors */
    }
  }

  function collectFlashLogText() {
    const logEl = $("flash-log");
    if (!logEl) return "";
    return Array.from(logEl.children, (el) => el.textContent || "")
      .filter(Boolean)
      .join("\n");
  }

  function summarizeDiagnostics(diag) {
    if (!diag || typeof diag !== "object") return "";
    const parts = [];
    if (diag.target) parts.push(`target=${diag.target}`);
    if (diag.outcome) parts.push(`outcome=${diag.outcome}`);
    if (diag.phase) parts.push(`phase=${diag.phase}`);
    if (typeof diag.blockAcks === "number") parts.push(`blocks=${diag.blockAcks}`);
    if (typeof diag.checksumMatched === "boolean") parts.push(`checksum=${diag.checksumMatched ? "ok" : "mismatch"}`);
    if (typeof diag.readbackMatched === "boolean") parts.push(`readback=${diag.readbackMatched ? "ok" : "mismatch"}`);
    if (diag.normalModeCatVerified) parts.push("cat=verified");
    else if (diag.normalModeCatSkipped) parts.push("cat=skipped");
    return parts.join(" · ");
  }

  function syncBuildReportContext() {
    const display = $("build-code-display");
    if (!display) return;
    const isPatched = state.mode === "patched";
    const activeIds = isPatched
      ? canonicalOrderPatchIds(Array.from(state.selectedIds), { includeNonSimulatable: true })
      : [];
    const visibleIds = activeIds.filter((id) => !isPlumbingPatch(PATCH_BY_ID[id]));
    const customNames = isPatched ? state.customPatches.map((cp) => cp.name).filter(Boolean) : [];
    let featuresSummary = "Stock Yaesu firmware";
    if (isPatched && (visibleIds.length > 0 || customNames.length > 0)) {
      if (isRecommendedSelection(activeIds) && customNames.length === 0) {
        featuresSummary = `Recommended (${visibleIds.length} features)`;
      } else {
        const names = visibleIds.map((id) => PATCH_BY_ID[id]?.shortName || id);
        if (customNames.length > 0) names.push(...customNames.map((n) => `custom:${n}`));
        featuresSummary = names.join(", ");
      }
    }
    const flashed = [];
    for (const b of BOARD_ORDER) {
      const entry = state.boardWriteStatus[b];
      if (resolveBoardRunStatus(entry, state.prepared?.boards?.[b]?.sha256 || "") === "flashed") {
        const verifyTag = b === "panel"
          ? (entry.readback ? "readback verified" : "checksum verified")
          : entry.readback ? "readback verified" : "transferred";
        flashed.push(`${b.toUpperCase()} (${verifyTag})`);
      }
    }
    const planned = (state.lastPlan?.requiredBoards || []).map((b) => b.toUpperCase());
    display.dataset.featuresSummary = featuresSummary;
    display.dataset.boardsFlashed = flashed.length
      ? flashed.join(", ")
      : planned.length
        ? `Planned: ${planned.join(", ")} (not yet flashed in this tab)`
        : "";
    display.dataset.diagnosticsSummary = summarizeDiagnostics(state.lastDiagnostics);
  }

  function saveLastFlashedState(target, boardSnapshot) {
    const boards = BOARD_ORDER.filter(
      (b) => resolveBoardRunStatus(state.boardWriteStatus[b], state.prepared?.boards?.[b]?.sha256 || "") === "flashed"
    );
    const record = buildLastFlashedRecord({
      target,
      modified: Boolean(boardSnapshot?.modified),
      embeddedBuildCode: boardSnapshot?.buildVersionCode,
      buildDate: boardSnapshot?.buildDate,
      boards,
    });
    if (!record) return;
    try {
      const payload = {
        ...(record.code ? { code: record.code } : { versions: record.versions }),
        date: record.date,
        boards: record.boards,
        savedAt: new Date().toISOString(),
      };
      globalThis.localStorage?.setItem(LAST_FLASHED_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      /* ignore blocked storage */
    }
    for (const link of document.querySelectorAll(".site-nav a, .site-footer a")) {
      if (link.pathname.endsWith("/decoder.html")) link.href = record.href;
    }
  }

  function decoderBlocked() {
    return Boolean(state.activeOp || state.busy || state.serialBusy || state.framBusy || state.restoreBusy || state.mapStopped);
  }
  document.addEventListener("click", event => {
    if (decoderBlocked() && event.target.closest('a[href^="./decoder.html"]')) event.preventDefault();
  });
  globalThis.addEventListener?.("ft891:site-reload-guard", event => {
    if (decoderBlocked()) event.preventDefault();
  });

  function maybeScrollToBackupAnchor(hash = "") {
    const clean = String(hash || "").trim().toLowerCase();
    if (clean === "#backup" || clean === "#fram") {
      $("fram-backup-card")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
  }

  // Lazy-loaded 891flash WebSerial modules (gitignored, fetched at Pages build time)
  let flasherEnginePromise = null;
  async function loadFlasherEngine() {
    if (!flasherEnginePromise) {
      flasherEnginePromise = Promise.all([
        // Do not reuse a cached writer after a safety pin change.
        import(`./vendor/891flash/transport.js?ref=${FLASH_891_ENGINE_REF}`),
        import(`./vendor/891flash/flash.js?ref=${FLASH_891_ENGINE_REF}`),
      ])
        .then(([transportMod, flashMod]) => ({
          WebSerialTransport: transportMod.WebSerialTransport,
          flashFirmware: flashMod.flashFirmware,
          openMainSession: flashMod.openMainSession,
          flashPanelChecksum: flashMod.flashPanelChecksum,
          flashPanelVerified: flashMod.flashPanelVerified,
          inspectPanelMap: flashMod.inspectPanelMap,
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

  function setProgress(value, label) {
    const bar = $("flash-progress");
    if (value === null) bar.removeAttribute("value");
    else bar.value = value;
    bar.setAttribute("aria-valuetext", label);
    $("flash-progress-label").textContent = label;
  }

  function matchingSourceCode() {
    const source = initial.decodedFromUrl;
    const ids = state.selectedIds;
    return source && ids.size === source.modIds.length && source.modIds.every(id => ids.has(id))
      ? versionCode(source) : "";
  }

  function recipeCode() {
    if (state.mode === "stock") return "";
    if (state.missingCustomPatch) return matchingSourceCode();
    const source = initial.decodedFromUrl;
    if (source?.version === 2 && !source.custom && !state.buildInfo?.custom && matchingSourceCode()) {
      return versionCode(source);
    }
    return state.buildInfo?.custom ? state.buildInfo.extendedCode : "";
  }

  function currentSelectionLinks({ activeIds, hasCustom } = {}) {
    const ids = activeIds ?? (state.mode === "patched" ? Array.from(state.selectedIds) : []);
    const custom = hasCustom ?? (state.mode === "patched" && (state.customPatches.length > 0 || state.missingCustomPatch));
    const code = recipeCode();
    const blocked = Boolean(state.buildCodeError) || (state.mode !== "stock" && state.missingCustomPatch && !code);
    return selectionLinks(ids, { blocked, code, hasCustom: custom });
  }

  function buildContextualModsHref(recipe, modId = "") {
    if (!recipe) return "";
    const params = new URLSearchParams(recipe);
    if (modId) params.set("mod", modId);
    return `./features.html?${params}`;
  }

  function updatePreparationHandoffLinks({ activeIds, hasCustom }) {
    const links = currentSelectionLinks({ activeIds, hasCustom });
    const recipe = links.mods.query;
    const omittedIds = links.omitted;
    const omitted = omittedIds.length > 0;
    const omittedOnlyScope = omittedIds.length === 1 && omittedIds[0] === "scope";
    const omittedSingleName = omittedIds.length === 1 ? (PATCH_BY_ID[omittedIds[0]]?.shortName || omittedIds[0]) : "";
    const simEl = $("link-open-sim");
    const simHref = links.simulator.href;
    setRecipeHref(simEl, simHref);
    simEl.classList.toggle("is-disabled", !simHref);
    simEl.textContent = !recipe ? "Simulator selection unavailable" : hasCustom
      ? simHref ? "Simulate supported catalog mods only" : "No simulatable catalog mods"
      : !simHref
        ? omittedOnlyScope ? "Panadapter unavailable in simulator"
          : omittedSingleName ? `${omittedSingleName} unavailable in simulator`
          : "Selected mods unavailable in simulator"
        : omitted
          ? omittedOnlyScope ? "Try without panadapter"
            : omittedSingleName ? `Try without ${omittedSingleName}`
            : "Try simulatable mods only"
          : "Try in simulator";

    // Navigation carries the complete recipe. Only the labeled simulator
    // action may hand off a supported subset.
    updateNavRecipes(links.nav);
    const modsLink = $("link-browse-mods");
    setRecipeHref(modsLink, links.mods.href);
    for (const link of $("mods-card").querySelectorAll("a[data-preview-mod-id]")) {
      setRecipeHref(link, buildContextualModsHref(recipe, link.dataset.previewModId));
    }
    modsLink.textContent = !recipe ? "Selection unavailable" : hasCustom
      ? "Customize catalog features →" : links.isRecommended ? "Features & Manual →" : "Customize in Features →";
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
    $("btn-fw-upload").textContent = anyLoaded ? "Add / Replace Local Files…" : "Choose Local Firmware…";
  }

  function activePresetMeta() {
    if (state.mode === "stock") return null;
    return DISTRIBUTION_PRESETS.find((p) => p.id === state.activePresetId) || null;
  }

  function activeSettingsProfile() {
    if (state.mode === "stock") return null;
    const preset = activePresetMeta();
    return preset?.settingsProfile ?? RECOMMENDED_SETTINGS_PROFILE;
  }

  function presetsReturnHref() {
    const preset = activePresetMeta();
    const profileId = preset?.settingsProfile?.id || (Object.hasOwn(SETTINGS_PROFILES, state.activePresetId) ? state.activePresetId : "");
    return profileId ? `./presets.html?preset=${encodeURIComponent(profileId)}` : "./presets.html";
  }

  function renderModeAndPresets() {
    const isStock = state.mode === "stock";
    $("flash-mode-stock").classList.toggle("active", isStock);
    $("flash-mode-stock").setAttribute("aria-pressed", String(isStock));
    $("flash-mode-patched").classList.toggle("active", !isStock);
    $("flash-mode-patched").setAttribute("aria-pressed", String(!isStock));

    state.activePresetId = isStock
      ? ""
      : state.customPatches.length > 0 || state.missingCustomPatch
        ? "custom"
        : matchFlashPresetId(state.selectedIds);

    const presetBar = $("flash-preset-bar");
    const presetRow = $("flash-preset-row");
    presetRow.replaceChildren();
    const flashPresets = isStock
      ? []
      : ACTIVE_PRESETS.filter(
          (p) => p.id === "recommended" || p.id === "recommended-modekeys"
        );
    presetBar.classList.toggle("hidden", isStock || flashPresets.length <= 1);
    for (const preset of flashPresets) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isActive = state.activePresetId === preset.id;
      btn.className = isActive ? "flash-preset-pill active" : "flash-preset-pill";
      btn.setAttribute("aria-pressed", String(isActive));
      btn.dataset.presetId = preset.id;
      btn.textContent = preset.shortLabel;
      btn.title = preset.description;
      btn.addEventListener("click", () => {
        if (state.activeOp) return;
        state.activePresetId = preset.id;
        state.selectedIds = new Set(preset.patchIds);
        state.selectionNote = preset.id === "recommended" ? "" : preset.name;
        state.customPatches = [];
        state.missingCustomPatch = false;
        state.queryError = "";
        state.customUploadError = "";
        state.manualTargetOverride = false;
        renderAllPreparation();
      });
      presetRow.appendChild(btn);
    }

    const cueEl = $("preset-settings-cue");
    const peekEl = $("preset-settings-peek");
    const presetsLink = $("result-upgrade-presets-link");
    if (presetsLink) presetsLink.href = presetsReturnHref();

    const peekSummary = !isStock && !state.queryError
      ? summarizePresetSettingsPeek(state.selectedIds, activeSettingsProfile())
      : null;
    const showPeek = Boolean(
      peekSummary && (peekSummary.totalSetupCount > 0 || peekSummary.firmwareDefaults.length > 0)
    );
    cueEl.classList.toggle("hidden", !showPeek);
    peekEl.classList.toggle("hidden", !showPeek);
    if (showPeek) {
      const preset = activePresetMeta();
      cueEl.textContent = preset
        ? `Includes optional 1-click ${preset.shortLabel} settings after flashing (your customized radio settings are never overwritten).`
        : "Includes optional 1-click setup after flashing for compatible mods (your customized radio settings are never overwritten).";
      renderPresetSettingsPeek(
        $("preset-settings-peek-summary"),
        $("preset-settings-peek-body"),
        peekSummary,
      );
    }
  }

  function isDspDowngradeBlocked() {
    const dspVer = state.radioVersions?.ver?.dsp;
    return Boolean(dspVer && compareBoardVersion(dspVer, STOCK_BOARD_VERSIONS.dsp) > 0);
  }

  function renderDspBudgetUi() {
    const banner = $("dsp-budget-banner");
    const msgEl = $("dsp-budget-msg");
    const readout = $("dsp-budget-readout");
    const dspBudget =
      state.mode === "patched"
        ? computeDspDatBudget(state.selectedIds, state.customPatches)
        : computeDspDatBudget([], []);
    const dspDowngradeBlocked = isDspDowngradeBlocked();
    const showReadout = state.mode === "patched" && dspBudget.hasDspMods && !dspDowngradeBlocked;
    const showExceededBanner = showReadout && dspBudget.exceeded;
    if (banner) {
      banner.classList.toggle("hidden", !showExceededBanner);
      if (showExceededBanner && msgEl) {
        msgEl.textContent = describeDspBudgetOverflow(dspBudget);
      }
    }
    if (readout) {
      readout.classList.toggle("hidden", !showReadout);
      if (showReadout) {
        readout.classList.toggle("flash-alert-danger", dspBudget.exceeded);
        readout.classList.toggle("flash-alert-info", !dspBudget.exceeded);
        readout.setAttribute("role", dspBudget.exceeded ? "alert" : "status");
        const count = dspBudget.contributors.length;
        const modWord = count === 1 ? "DSP mod" : "DSP mods";
        if (dspBudget.exceeded) {
          readout.textContent =
            `DSP 02-05 flash budget: ${formatByteCount(dspBudget.usedBytes)} / ${formatByteCount(dspBudget.maxBytes)} B ` +
            `(+${formatByteCount(dspBudget.overflowBytes)} B over across ${count} ${modWord} — uncheck a DSP mod below to fit).`;
        } else {
          readout.textContent =
            `DSP 02-05 flash budget: ${formatByteCount(dspBudget.usedBytes)} / ${formatByteCount(dspBudget.maxBytes)} B ` +
            `(${formatByteCount(dspBudget.remainingBytes)} B free across ${count} ${modWord}).`;
        }
      }
    }
    return { dspBudget, dspDowngradeBlocked };
  }

  function renderModList() {
    const container = $("flash-mod-list");
    const labBanner = $("lab-mod-warning");
    const behaviorBanner = $("selection-behavior-warning");
    const countPill = $("flash-selected-count");
    const focusedModId =
      document.activeElement && container.contains(document.activeElement)
        ? document.activeElement.dataset?.modId || ""
        : "";
    container.replaceChildren();
    const summary = $("selection-summary");
    const changes = $("selection-changes");
    const stock = state.mode === "stock";
    $("quick-edit").classList.toggle("hidden", stock);
    changes.textContent = stock || state.queryError ? "" : state.selectionNote;
    changes.classList.toggle("hidden", !changes.textContent);
    const behaviorNotice = state.queryError
      ? null
      : describeSelectionBehaviorNotice(state.selectedIds, { mode: state.mode });
    if (behaviorBanner) {
      behaviorBanner.replaceChildren();
      if (behaviorNotice) {
        const strong = document.createElement("strong");
        strong.textContent = behaviorNotice.title;
        behaviorBanner.append(strong, " ", behaviorNotice.body);
        behaviorBanner.classList.remove("hidden");
      } else {
        behaviorBanner.classList.add("hidden");
      }
    }
    const { dspBudget, dspDowngradeBlocked } = renderDspBudgetUi();
    if (stock) {
      countPill.textContent = "Stock Only";
      countPill.className = "fw-pill";
      summary.textContent = "Original Yaesu firmware, without mods.";
      labBanner.classList.add("hidden");
      return;
    }

    const selected = PATCH_CATALOG.filter(item => state.selectedIds.has(item.id));
    const visibleSelected = selected.filter(item => !isPlumbingPatch(item));
    const isRec = isRecommendedSelection(state.selectedIds) && state.customPatches.length === 0;
    const names = visibleSelected.map(item => item.name);
    for (const patch of state.customPatches) names.push(patch.name);
    if (isRec) {
      summary.textContent =
        "FT-891 Open Firmware (Recommended) — live supply voltage, dual TX meters, per-band USB/LSB, dynamic TX power, per-mode + Page 2 soft keys, Smart Quick Dial, extended VFO dial steps, long-press XIT toggle, voice CQ repeat, per-band filter memory, operating profiles, 3 kHz DATA width, and adjustable Quick Tune.";
      countPill.textContent = "Recommended";
      countPill.className = "fw-pill ok";
    } else {
      summary.textContent = names.join(" · ") || "No features selected.";
      const selectedCount = names.length;
      countPill.textContent = selectedCount > 0
        ? `Custom · ${selectedCount} ${selectedCount === 1 ? "feature" : "features"}`
        : "0 features selected";
      countPill.className = selectedCount > 0 ? "fw-pill ok" : "fw-pill";
    }
    if (state.selectedIds.has("swr-sweep")) {
      const warning = document.createElement("strong");
      warning.textContent = " When started, SWR Sweep transmits automatically on 41 frequencies per pass. Repeat continues until stopped. Simulator tested only. Not for on-air or unattended use.";
      summary.appendChild(warning);
    }
    for (const mod of selected) {
      const link = appendSupersession(summary, mod, null);
      if (link) link.dataset.previewModId = mod.supersededBy;
    }

    const visibleChoices = catalogChoices(state.selectedIds).filter(item => !isPlumbingPatch(item));
    const groups = groupFlashModsByEvidence(visibleChoices);

    if (groups.length > 0) {
      const legend = document.createElement("p");
      legend.className = "small muted";
      legend.style.margin = "0 0 8px";
      legend.append("Grouped by hardware verification — all listed mods can be flashed. ");
      const helpLink = document.createElement("a");
      helpLink.href = EVIDENCE_FAQ_HREF;
      helpLink.target = "_blank";
      helpLink.rel = "noopener";
      helpLink.textContent = "What do test status badges mean? ↗";
      legend.appendChild(helpLink);
      container.appendChild(legend);
    }

    for (const grp of groups) {
      if (grp.items.length === 0) continue;
      const section = document.createElement("div");
      section.className = "flash-mod-group";

      const head = document.createElement("div");
      head.className = "flash-mod-group-head";
      const title = document.createElement("span");
      title.className = "flash-mod-group-title";
      title.textContent = grp.title;
      title.title = evidenceDefinition(grp.id).summary;
      const grpSelected = grp.items.filter((m) => state.selectedIds.has(m.id)).length;
      const count = document.createElement("span");
      count.className = "small muted";
      count.textContent =
        grpSelected > 0 ? `${grpSelected}/${grp.items.length} selected` : `${grp.items.length} available`;
      head.append(title, count);
      section.appendChild(head);

      const grid = document.createElement("div");
      grid.className = "flash-mod-compact-grid";
      const newerDetectedBoards = new Map();
      for (const board of BOARD_ORDER) {
        const ver = state.radioVersions?.ver?.[board];
        if (ver && compareBoardVersion(ver, STOCK_BOARD_VERSIONS[board]) > 0) {
          newerDetectedBoards.set(board, ver);
        }
      }
      for (const item of grp.items) {
        const checked = state.selectedIds.has(item.id);
        const blockedItemBoards = BOARD_ORDER.filter(
          (b) => newerDetectedBoards.has(b) && modTouchesBoard(item, b)
        );
        const itemOverDspBudget = Boolean(
          checked && !dspDowngradeBlocked && dspBudget.exceeded && modTouchesBoard(item, "dsp")
        );
        const row = document.createElement("div");
        row.className =
          "flash-mod-item" +
          (checked ? " is-selected" : "") +
          (blockedItemBoards.length || itemOverDspBudget ? " is-incompatible" : "");

        const label = document.createElement("label");
        label.className = "flash-mod-toggle";

        const inp = document.createElement("input");
        inp.type = "checkbox";
        inp.className = "flash-mod-checkbox";
        inp.checked = checked;
        inp.dataset.modId = item.id;
        inp.addEventListener("change", (ev) => {
          if (state.activeOp) {
            ev.target.checked = checked;
            return;
          }
          const res = togglePatchSelection(
            state.selectedIds,
            item.id,
            ev.target.checked,
            { includeNonSimulatable: true }
          );
          state.selectedIds = res.nextIds;
          state.selectionNote = res.notes.join(" · ");
          state.queryError = "";
          state.manualTargetOverride = false;
          renderAllPreparation();
        });

        const copy = document.createElement("span");
        copy.className = "flash-mod-copy";

        const nameEl = document.createElement("span");
        nameEl.className = "flash-mod-name";
        nameEl.textContent = item.shortName || item.name;
        if (item.supersededBy) nameEl.append(" · Superseded");
        if (item.inRecommended) {
          const star = document.createElement("span");
          star.className = "flash-mod-dot";
          star.textContent = "Recommended";
          star.title = "Included in Recommended firmware";
          nameEl.appendChild(star);
        }

        const metaParts = [(item.boards || []).join("+")];
        if (modTouchesBoard(item, "dsp") && Number.isInteger(item.dspDatOverhead) && item.dspDatOverhead !== 0) {
          const sign = item.dspDatOverhead > 0 ? "+" : "−";
          metaParts.push(`${sign}${formatByteCount(Math.abs(item.dspDatOverhead))} B DSP`);
        }
        if (blockedItemBoards.length) {
          metaParts.push(
            `incompatible with detected ${blockedItemBoards
              .map((b) => `${b.toUpperCase()} V${newerDetectedBoards.get(b)}`)
              .join(", ")}`
          );
        }
        const visibleReqs = (item.requires || []).filter(id => !isPlumbingPatch(PATCH_BY_ID[id]));
        if (visibleReqs.length) {
          metaParts.push(
            `needs ${visibleReqs.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
          );
        }
        const conflicts = visibleConflicts(item, state.selectedIds);
        if (conflicts.length) {
          metaParts.push(
            `replaces ${conflicts.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
          );
        }
        const metaEl = document.createElement("span");
        metaEl.className = "flash-mod-meta muted";
        metaEl.textContent = metaParts.filter(Boolean).join(" · ");

        copy.append(nameEl, metaEl);
        label.append(inp, copy);

        const links = document.createElement("span");
        links.className = "flash-mod-links";

        const previewLink = document.createElement("a");
        previewLink.className = "flash-mod-link";
        previewLink.dataset.previewModId = item.id;
        previewLink.target = "_blank";
        previewLink.rel = "noopener";
        previewLink.title = `Open LCD preview & details for ${item.name}`;
        previewLink.textContent = "Preview";
        links.appendChild(previewLink);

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

        row.append(label, links);
        grid.appendChild(row);
      }
      section.appendChild(grid);
      container.appendChild(section);
    }

    if (focusedModId) {
      const replacement = container.querySelector(`input[data-mod-id="${focusedModId}"]`);
      if (replacement) replacement.focus({ preventScroll: true });
      else $("quick-edit").querySelector("summary").focus();
    }

    labBanner.textContent = "";
    labBanner.classList.add("hidden");
  }

  function renderCustomPatchList() {
    const list = $("custom-patch-list");
    list.replaceChildren();
    if (state.mode === "patched" && state.missingCustomPatch && !state.queryError &&
        !state.customUploadError && state.customPatches.length === 0) {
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
        if (state.activeOp) return;
        state.missingCustomPatch = false;
        renderAllPreparation();
      });
      chip.appendChild(dismiss);
      list.appendChild(chip);
    }
    state.customPatches.forEach((entry, idx) => {
      const chip = document.createElement("span");
      chip.className = "flash-custom-chip";
      const dspOverhead = dspPatchDatOverhead(entry?.doc);
      const overheadLabel =
        dspOverhead !== null && dspOverhead !== 0
          ? ` (${dspOverhead > 0 ? "+" : "−"}${formatByteCount(Math.abs(dspOverhead))} B DSP) `
          : " ";
      chip.textContent = entry.name + overheadLabel;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "flash-chip-remove";
      rm.setAttribute("aria-label", `Remove ${entry.name}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        if (state.activeOp) return;
        state.customPatches.splice(idx, 1);
        renderAllPreparation();
      });
      chip.appendChild(rm);
      list.appendChild(chip);
    });
  }

  function applyRemoveIncompatibleMods() {
    if (state.activeOp || state.mode !== "patched") return;
    const plan = state.lastPlan || currentFlashingPlan();
    const res = removeIncompatibleMods({
      selectedIds: state.selectedIds,
      customPatches: state.customPatches,
      blockedBoards: plan.incompatibleBoards,
    });
    if (!res.changed) return;
    state.selectedIds = res.nextIds;
    state.customPatches = res.nextCustomPatches;
    state.selectionNote = res.note;
    state.queryError = "";
    state.customUploadError = "";
    state.manualTargetOverride = false;
    appendLog(res.note, "ok");
    renderAllPreparation();
  }

  function applyCompatibleRecommendedPreset() {
    if (state.activeOp) return;
    const plan = state.lastPlan || currentFlashingPlan();
    if (plan.blockedBoards.includes("main") || plan.blockedBoards.includes("panel")) return;
    state.mode = "patched";
    state.selectedIds = new Set(RECOMMENDED_PATCH_IDS);
    state.customPatches = [];
    state.missingCustomPatch = false;
    state.selectionNote = "Switched to Recommended (MAIN + PANEL) — DSP left untouched.";
    state.queryError = "";
    state.customUploadError = "";
    state.manualTargetOverride = false;
    appendLog(state.selectionNote, "ok");
    renderAllPreparation();
  }

  function renderRadioSnapshotBar(plan = currentFlashingPlan()) {
    const bar = $("radio-snapshot-bar");
    bar.replaceChildren();
    const rv = state.radioVersions;
    if (!rv || (!rv.ver && !rv.vsReply && !rv.idReply)) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");
    const head = document.createElement("div");
    head.className = "flash-radio-snapshot-head";
    const title = document.createElement("div");
    title.className = "small muted flash-eyebrow";
    title.textContent = state.sessionDisconnected
      ? "Detected Radio Versions (preserved across USB disconnect)"
      : "Detected Radio Versions (used to plan which boards need flashing)";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.id = "btn-snapshot-reset-session";
    resetBtn.className = "btn btn-ghost btn-sm";
    resetBtn.textContent = "Different radio / Reset session";
    resetBtn.disabled = Boolean(state.activeOp || state.serialBusy);
    resetBtn.addEventListener("click", resetRadioSession);
    head.append(title, resetBtn);
    const pills = document.createElement("div");
    pills.className = "flash-fw-pills";
    let mainText = rv.boardStates?.main?.writtenThisSession
      ? "MAIN: modified in this session (re-inspect to refresh)"
      : rv.ver?.main
        ? `MAIN: V${rv.ver.main} (no VS; code — stock or non-embedded)`
        : "MAIN: detected";
    if (rv.vsReply) {
      try {
        const vs = parseVersionVsReply(rv.vsReply);
        if (vs.supported) {
          mainText = `MAIN: ${vs.code} (${vs.modIds.length} ${vs.modIds.length === 1 ? "mod" : "mods"})`;
        }
      } catch {
        /* fallback */
      }
    }
    const mainNewer = Boolean(rv.ver?.main && compareBoardVersion(rv.ver.main, STOCK_BOARD_VERSIONS.main) > 0);
    const panelNewer = Boolean(rv.ver?.panel && compareBoardVersion(rv.ver.panel, STOCK_BOARD_VERSIONS.panel) > 0);
    const dspNewer = Boolean(rv.ver?.dsp && compareBoardVersion(rv.ver.dsp, STOCK_BOARD_VERSIONS.dsp) > 0);
    const planSteps = plan?.steps || [];
    const boardConflict = (b) => Boolean(planSteps.find((s) => s.board === b && s.downgradeBlocked && s.modifiedByStack));
    const mainConflict = mainNewer && boardConflict("main");
    const panelConflict = panelNewer && boardConflict("panel");
    const dspConflict = dspNewer && boardConflict("dsp");
    if (mainNewer && !rv.boardStates?.main?.writtenThisSession) {
      mainText = mainConflict
        ? `MAIN: V${rv.ver.main} (newer than V${STOCK_BOARD_VERSIONS.main} — incompatible with selection)`
        : `MAIN: V${rv.ver.main} (newer factory — untouched)`;
    }
    const items = [
      { text: mainText, tone: mainConflict ? "err" : mainNewer ? "" : !rv.boardStates?.main?.writtenThisSession ? "ok" : "" },
      ...(rv.ver?.panel
        ? [{
            text: panelNewer
              ? panelConflict
                ? `PANEL: V${rv.ver.panel} (newer than V${STOCK_BOARD_VERSIONS.panel} — incompatible with selection)`
                : `PANEL: V${rv.ver.panel} (newer factory — untouched)`
              : `PANEL: V${rv.ver.panel}`,
            tone: panelConflict ? "err" : panelNewer ? "" : rv.ver.panel === STOCK_BOARD_VERSIONS.panel ? "ok" : "",
          }]
        : rv.boardStates?.panel?.writtenThisSession
          ? [{ text: "PANEL: modified in this session", tone: "" }]
          : []),
      ...(rv.ver?.dsp
        ? [{
            text: dspNewer
              ? dspConflict
                ? `DSP: V${rv.ver.dsp} (factory newer than V${STOCK_BOARD_VERSIONS.dsp} — incompatible with selection)`
                : `DSP: V${rv.ver.dsp} (newer factory — untouched)`
              : `DSP: V${rv.ver.dsp}`,
            tone: dspConflict ? "err" : dspNewer ? "" : rv.ver.dsp === STOCK_BOARD_VERSIONS.dsp ? "ok" : "",
          }]
        : rv.boardStates?.dsp?.writtenThisSession
          ? [{ text: "DSP: modified in this session", tone: "" }]
          : []),
    ];
    for (const it of items) {
      const sp = document.createElement("span");
      sp.className = it.tone ? `fw-pill ${it.tone}` : "fw-pill";
      sp.textContent = it.text;
      pills.appendChild(sp);
    }
    bar.append(head, pills);

    const incompatAction =
      state.mode === "patched"
        ? describeIncompatibleSelectionAction(plan, {
            selectedIds: state.selectedIds,
            customPatches: state.customPatches,
          })
        : null;
    if (incompatAction) {
      const conflictBox = document.createElement("div");
      conflictBox.id = "radio-snapshot-conflict";
      conflictBox.className = "flash-snapshot-conflict";
      conflictBox.setAttribute("role", "alert");

      const msg = document.createElement("p");
      msg.className = "small";
      msg.textContent = incompatAction.message;

      const actions = document.createElement("div");
      actions.className = "flash-inline-controls";
      if (incompatAction.canSwitchToRecommended) {
        const recBtn = document.createElement("button");
        recBtn.type = "button";
        recBtn.id = "btn-snapshot-use-recommended";
        recBtn.className = "btn btn-primary btn-sm";
        recBtn.textContent = incompatAction.recommendedLabel;
        recBtn.disabled = Boolean(state.activeOp);
        recBtn.addEventListener("click", applyCompatibleRecommendedPreset);
        actions.appendChild(recBtn);
      }
      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.id = "btn-snapshot-remove-incompatible";
      rmBtn.className = incompatAction.canSwitchToRecommended
        ? "btn btn-secondary btn-sm"
        : "btn btn-primary btn-sm";
      rmBtn.textContent = incompatAction.removeLabel;
      rmBtn.disabled = Boolean(state.activeOp);
      rmBtn.addEventListener("click", applyRemoveIncompatibleMods);
      actions.appendChild(rmBtn);

      conflictBox.append(msg, actions);
      bar.append(conflictBox);
    }

    try {
      const href = decoderHref(catReport(rv));
      if (href === decoderHref()) return;
      const link = document.createElement("a");
      link.href = href;
      link.textContent = "Decode reported versions →";
      bar.append(link);
    } catch {
      // ID alone isn't a version report.
    }
  }

  function syncSelectedBoardArtifactUi() {
    const board = state.prepared?.boards?.[state.target] || null;
    const planStep = (state.lastPlan || currentFlashingPlan()).steps.find((s) => s.board === state.target) || null;
    const ext = state.target === "dsp" ? "dat" : "bin";
    const downloadBlocked = Boolean(
      planStep?.downgradeBlocked || planStep?.selectionBlocked || planStep?.dspBudgetExceeded
    );
    $("btn-download-bin").textContent = planStep?.downgradeBlocked
      ? `Download blocked (${state.target.toUpperCase()} downgrade)`
      : planStep?.dspBudgetExceeded
        ? `Download blocked (${state.target.toUpperCase()} > ${formatByteCount(DSP_DAT_MAX_SIZE)} B)`
        : planStep?.selectionBlocked
          ? `Download blocked (${state.target.toUpperCase()} ${planStep.dspBudgetSelectionBlocked ? "DSP size limit" : "incompatible mod"})`
          : `Download ${state.target.toUpperCase()} (.${ext})`;
    $("btn-download-bin").title = downloadBlocked ? planStep.reason : "";
    const digestKey = board ? formatExpectedDigest(state.target, board.sha256) : "";
    $("live-write-confirm-digest").textContent = digestKey || "No prepared image for selected board";
    if (board) {
      $("prepared-sha256").textContent = `${board.sha256} (${board.modified ? "patched" : "stock"})`;
      $("btn-download-bin").disabled = downloadBlocked;
    } else {
      $("prepared-sha256").textContent = planStep?.dspBudgetExceeded || planStep?.dspBudgetSelectionBlocked
        ? `Blocked — combined DSP image exceeds ${formatByteCount(DSP_DAT_MAX_SIZE)} B`
        : state.preparedError
          ? "Review the selection and preparation message above"
          : `Load stock ${state.target.toUpperCase()} firmware to prepare`;
      $("btn-download-bin").disabled = true;
    }
  }

  function currentFlashingPlan() {
    return computeFlashingPlan({
      mode: state.mode,
      selectedIds: state.selectedIds,
      customPatches: state.customPatches,
      prepared: state.prepared,
      radioVersions: state.radioVersions,
    });
  }

  function renderJourneyRoadmap(plan = state.lastPlan || currentFlashingPlan()) {
    const journey = computeJourneyStages({
      plan,
      stockLoaded: {
        main: Boolean(state.stockMain),
        panel: Boolean(state.stockPanel),
        dsp: Boolean(state.stockDsp),
      },
      catVerified: catVerified() || hasSessionRadioVerification(state.radioVersions),
      hasBackup: Boolean(state.selectedBackup?.bytes && state.selectedBackup?.pass2Bytes),
      boardWriteStatus: state.boardWriteStatus,
      boardDryRunStatus: state.boardDryRunStatus,
      prepared: state.prepared,
      activeTarget: state.target,
      postFlashVerified: Boolean(state.upgradeVerifiedCode),
      postFlashSetupApplied: state.upgradeAppliedCount > 0,
    });

    $("flash-journey-summary").textContent = journey.summary;
    const rail = $("flash-journey-rail");
    rail.replaceChildren();
    for (const stage of journey.stages) {
      const li = document.createElement("li");
      li.className = `flash-journey-item is-${stage.status}` + (stage.dryRun ? " is-dry" : "");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "flash-journey-node";
      btn.dataset.stageId = stage.id;
      btn.disabled = Boolean(state.activeOp);
      if (stage.status === "current") btn.setAttribute("aria-current", "step");

      const top = document.createElement("span");
      top.className = "flash-journey-node-top";
      const numEl = document.createElement("span");
      numEl.className = "flash-journey-num mono";
      numEl.textContent = stage.status === "done" ? "✓" : String(stage.num);
      const badgeEl = document.createElement("span");
      badgeEl.className = "flash-journey-badge";
      badgeEl.textContent = stage.badge;
      top.append(numEl, badgeEl);

      const titleEl = document.createElement("strong");
      titleEl.className = "flash-journey-title";
      titleEl.textContent = stage.title;

      const hintEl = document.createElement("span");
      hintEl.className = "flash-journey-hint mono";
      hintEl.textContent = stage.hint;

      btn.append(top, titleEl, hintEl);
      btn.addEventListener("click", () => {
        if (state.activeOp) return;
        if (stage.board && stage.board !== state.target) {
          state.writeIntent = null;
          state.target = stage.board;
          state.manualTargetOverride = true;
          renderPreparedArtifact();
        }
        if (stage.id === "verify") {
          scrollToVerifySetup();
        } else {
          const el = $(stage.scrollTarget);
          el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }
      });
      li.appendChild(btn);
      rail.appendChild(li);
    }

    // Step 1 continuation cue
    $("step1-next-bar").classList.toggle("hidden", !journey.allStockLoaded);

    // Step 2 continuation cue
    const showStep2Next =
      journey.allStockLoaded &&
      !journey.allBoardsFlashed &&
      plan.requiredBoards.length > 0 &&
      (catVerified() || hasSessionRadioVerification(state.radioVersions) || Boolean(state.selectedBackup?.bytes));
    $("step2-next-bar").classList.toggle("hidden", !showStep2Next);
    if (showStep2Next) {
      const nextBoard = journey.firstPendingBoard || plan.requiredBoards[0];
      const seq = plan.requiredBoards.map((b) => b.toUpperCase()).join(" → ");
      $("step2-next-msg").textContent =
        plan.requiredBoards.length > 1
          ? `Ready for Step 3: flash ${seq} one board at a time.`
          : `Ready for Step 3: flash ${nextBoard.toUpperCase()}.`;
      $("btn-step2-next").textContent = `Continue to Step 3 — Flash ${nextBoard.toUpperCase()} ↓`;
      $("btn-step2-next").dataset.nextBoard = nextBoard;
    }
  }

  function renderFlashingPlan() {
    const plan = currentFlashingPlan();
    state.lastPlan = plan;
    if (state.radioVersions) renderRadioSnapshotBar(plan);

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

    const paired = plan.requiredBoards.includes("main") && plan.requiredBoards.includes("panel");
    $("panel-continuation")?.classList.toggle("hidden", !paired);
    const totalReq = plan.requiredBoards.length;
    const writeStatusFor = (b) =>
      resolveBoardRunStatus(state.boardWriteStatus[b], state.prepared?.boards?.[b]?.sha256 || "");
    const dryRunStatusFor = (b) =>
      resolveBoardRunStatus(state.boardDryRunStatus[b], state.prepared?.boards?.[b]?.sha256 || "");
    const isBoardFlashed = (b) => writeStatusFor(b) === "flashed";
    const doneFlashed = plan.requiredBoards.filter(isBoardFlashed).length;
    const doneDryRun = plan.requiredBoards.filter((b) => Boolean(dryRunStatusFor(b))).length;
    const summaryEl = $("flash-plan-summary");
    const conflictingBoards = plan.steps
      .filter((s) => s.downgradeBlocked && s.modifiedByStack)
      .map((s) => s.board);
    const conflictSuffix = conflictingBoards.length
      ? ` · Downgrade blocked: ${conflictingBoards.map((b) => b.toUpperCase()).join(", ")}`
      : plan.dspBudgetExceeded
        ? ` · DSP over ${formatByteCount(plan.dspBudget.maxBytes)} B`
        : "";
    if (totalReq === 0) {
      summaryEl.textContent = conflictingBoards.length
        ? `Downgrade blocked: ${conflictingBoards.map((b) => b.toUpperCase()).join(", ")}`
        : plan.dspBudgetExceeded
          ? `DSP size limit exceeded (${formatByteCount(plan.dspBudget.usedBytes)} / ${formatByteCount(plan.dspBudget.maxBytes)} B)`
          : "No board writes planned";
      summaryEl.className = conflictingBoards.length || plan.dspBudgetExceeded ? "fw-pill err" : "fw-pill ok";
    } else {
      const seq = plan.requiredBoards.map((b) => b.toUpperCase()).join(paired ? " + " : " → ");
      summaryEl.textContent =
        (doneFlashed > 0
          ? `${doneFlashed}/${totalReq} flashed (${seq})`
          : doneDryRun > 0
            ? `${doneDryRun}/${totalReq} dry-run handshake(s) passed · 0 flashed (${seq})`
            : paired ? `Boards in this build: ${seq}`
            : `${totalReq} ${totalReq === 1 ? "board" : "boards"} to flash: ${seq}`) + conflictSuffix;
      summaryEl.className = plan.dspBudgetExceeded ? "fw-pill err" : doneFlashed === totalReq ? "fw-pill ok" : "fw-pill";
    }

    for (const step of plan.steps) {
      const t = step.board;
      const btn = $(`target-${t}`);
      const active = state.target === t;
      const writeState = writeStatusFor(t);
      const dryState = dryRunStatusFor(t);
      const stepConflict = Boolean(
        step.selectionBlocked || step.dspBudgetExceeded || (step.downgradeBlocked && step.modifiedByStack)
      );
      const stepUntouchedNewer = Boolean(step.downgradeBlocked && !step.modifiedByStack);
      btn.classList.toggle("active", active);
      btn.classList.toggle("is-optional", (!step.required && !stepConflict) || stepUntouchedNewer);
      btn.classList.toggle("is-blocked", stepConflict);
      btn.classList.toggle("is-done", writeState === "flashed");
      btn.setAttribute("aria-pressed", String(active));

      const numEl = $(`plan-step-num-${t}`);
      numEl.textContent = stepConflict
        ? "Blocked"
        : step.required
          ? `Step ${step.stepIndex} of ${totalReq}`
          : "Not needed";

      const badge = $(`target-badge-${t}`);
      if (step.downgradeBlocked && step.modifiedByStack) {
        badge.textContent = "Downgrade blocked";
        badge.className = "flash-plan-status is-blocked";
      } else if (stepUntouchedNewer) {
        badge.textContent = step.installedVersion ? `Kept at V${step.installedVersion}` : "Kept as-is";
        badge.className = "flash-plan-status";
      } else if (step.dspBudgetExceeded) {
        badge.textContent = `Over ${formatByteCount(DSP_DAT_MAX_SIZE)} B`;
        badge.className = "flash-plan-status is-blocked";
      } else if (step.selectionBlocked) {
        badge.textContent = step.dspBudgetSelectionBlocked ? "DSP size limit" : "Incompatible mod";
        badge.className = "flash-plan-status is-blocked";
      } else if (writeState === "flashed") {
        badge.textContent = t === "panel" ? (state.boardWriteStatus.panel.readback ? "Readback matched" : "Checksum matched") : "Flashed ✓";
        badge.className = "flash-plan-status is-ok";
      } else if (dryState === "dry-run") {
        badge.textContent = "Dry Run ✓";
        badge.className = "flash-plan-status is-dry";
      } else if (step.required) {
        badge.textContent = active ? "Selected" : paired && t === "main" && state.target === "panel" ? "In plan" : "Required";
        badge.className = "flash-plan-status is-req";
      } else {
        badge.textContent = "Skip";
        badge.className = "flash-plan-status";
      }

      $(`plan-reason-${t}`).textContent = step.reason;
    }

    // Active board orientation strip inside Step 3 (hidden while a block or no-flash-needed banner is shown)
    const activePlanStep = plan.steps.find((s) => s.board === state.target);
    const activeBlocked = Boolean(
      activePlanStep?.downgradeBlocked || activePlanStep?.selectionBlocked || activePlanStep?.dspBudgetExceeded
    );
    const activeUnneeded = Boolean(activePlanStep?.unneededBlocked);
    const stageBanner = $("flash-stage-banner");
    stageBanner?.classList.toggle("hidden", activeBlocked || activeUnneeded);
    stageBanner?.classList.toggle("is-blocked", activeBlocked);
    const stageKicker = $("flash-stage-kicker");
    const stageDesc = $("flash-stage-desc");
    if (activeBlocked) {
      stageKicker.textContent = `${
        activePlanStep?.downgradeBlocked
          ? "Downgrade blocked"
          : activePlanStep?.dspBudgetExceeded
            ? "DSP size limit"
            : "Selection blocked"
      } · ${state.target.toUpperCase()}`;
      stageDesc.textContent = activePlanStep.reason;
    } else if (activePlanStep?.required) {
      stageKicker.textContent = `Board ${activePlanStep.stepIndex} of ${totalReq} · ${state.target.toUpperCase()}`;
      stageDesc.textContent =
        state.target === "main"
          ? "Turn radio OFF and remove DC power → flip rear PGM switch LEFT → reconnect DC power (do not press PWR/LOCK). Typical flash: ~1–2 min."
          : state.target === "panel"
            ? "Turn radio OFF and confirm rear PGM is RIGHT → reconnect DC → hold BAND + FAST + PWR/LOCK until the orange LED lights. Typical flash: ~3–4 min."
            : "Turn radio OFF and confirm rear PGM is RIGHT → reconnect DC → hold F + C + PWR/LOCK until LCD shows DSP WRITE MODE.";
    } else {
      stageKicker.textContent = `Optional · ${state.target.toUpperCase()}`;
      stageDesc.textContent = activePlanStep
        ? state.target === "dsp"
          ? `${activePlanStep.reason}. Standard MAIN + PANEL mods never touch DSP — select a required board above unless installing a DSP mod on confirmed V02-05 hardware.`
          : `${activePlanStep.reason}. Select a required board above unless you specifically want to flash ${state.target.toUpperCase()}.`
        : "";
    }

    const banner = $("flash-transition-banner");
    const msgEl = $("flash-transition-msg");
    const result = flashResult(state, plan.requiredBoards, readUncertainWrite());
    if (!result && !state.activeOp && !$("flash-result").classList.contains("hidden")) {
      setProgress(0, "Idle");
    }
    const resultEl = $("flash-result");
    resultEl.classList.toggle("hidden", !result);
    resultEl.classList.toggle("flash-result-handoff", Boolean(result?.next));
    resultEl.classList.toggle("flash-result-complete", Boolean(result?.allDone));
    const nextBtn = $("btn-next-board");
    const continueVerifyBtn = $("btn-continue-verify");
    const stepsEl = $("result-transition-steps");
    nextBtn.classList.add("hidden");
    delete nextBtn.dataset.nextBoard;
    continueVerifyBtn?.classList.add("hidden");
    stepsEl.classList.add("hidden");
    stepsEl.replaceChildren();
    if (result) {
      $("result-title").textContent = result.title;
      $("result-checks").textContent = result.checks;
      $("result-action").textContent = result.action;
      $("result-exit").textContent = result.exit;
      const embeddedMainCode =
        state.prepared?.boards?.main?.embeddedBuildVersion?.code || "";
      const tSteps = describeTransitionSteps(
        result.board,
        result.next || null,
        Boolean(result.allDone),
        embeddedMainCode
      );
      if (tSteps.length > 0) {
        for (const stepText of tSteps) {
          const li = document.createElement("li");
          li.textContent = stepText;
          stepsEl.appendChild(li);
        }
        stepsEl.classList.remove("hidden");
      }
      if (result.next) {
        const nextIdx = plan.requiredBoards.indexOf(result.next) + 1;
        nextBtn.textContent =
          nextIdx > 0
            ? `Continue to ${result.next.toUpperCase()} (${nextIdx} of ${totalReq}) →`
            : `Continue to ${result.next.toUpperCase()} →`;
        nextBtn.dataset.nextBoard = result.next;
        nextBtn.classList.remove("hidden");
      } else if (result.allDone) {
        continueVerifyBtn?.classList.remove("hidden");
      }
      msgEl.textContent = result.transition;
      banner.classList.remove("hidden");
    } else if (
      !state.activeOp && !readUncertainWrite() &&
      state.lastCompletedBoard &&
      state.lastCompletedKind === "dry-run" &&
      dryRunStatusFor(state.lastCompletedBoard) === "dry-run"
    ) {
      msgEl.textContent =
        `Dry Run handshake passed for ${state.lastCompletedBoard.toUpperCase()}. No firmware was written or verified.` +
        (state.lastCompletedBoard === "main"
          ? " If finished testing, turn the supply off, unplug DC, then return PGM to RIGHT (normal) as seen from the back. Restore cabling with power off."
          : "");
      nextBtn.classList.add("hidden");
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }

    renderUpgradePanel();
    renderJourneyRoadmap(plan);

    const activeStep = plan.steps.find((s) => s.board === state.target);
    const skipNote =
      activeStep && !activeStep.required
        ? `Your plan skips ${state.target.toUpperCase()}: ${activeStep.reason}. `
        : "";
    state.returningToNormal = result?.board === state.target;
    const setup = boardSetup(state.target, {
      activeOp: state.activeOp,
      uncertain: readUncertainWrite(),
      returnFromMain: state.returningToNormal && state.target === "main",
    });
    if (state.target !== state.failedSyncTarget || !setup) state.failedSyncTarget = "";
    if (!setup || (state.serialOpenError?.target && state.serialOpenError.target !== state.target)) {
      state.serialOpenError = null;
    }
    $("sync-failure").classList.toggle("hidden", !state.failedSyncTarget);
    $("sync-target").textContent = state.failedSyncTarget.toUpperCase();
    $("main-sync-note").classList.toggle("hidden", state.failedSyncTarget !== "main");
    const showDspSyncNote = state.failedSyncTarget === "dsp";
    $("dsp-sync-note").classList.toggle("hidden", !showDspSyncNote);
    if (showDspSyncNote) {
      const dspVerifiedNote = state.radioVersions?.ver?.dsp
        ? ` Your verified DSP V${state.radioVersions.ver.dsp} check stayed saved — no need to exit DSP WRITE MODE to re-verify CAT.`
        : "";
      $("dsp-sync-note").textContent =
        "Confirm the LCD shows steady (not blinking) DSP WRITE MODE with rear PGM RIGHT. If DSP WRITE MODE is blinking or timed out, power-cycle completely and re-enter F + C + PWR/LOCK." +
        dspVerifiedNote +
        " ";
    }
    renderSerialOpenError();
    const guide = $("board-setup");
    if (setup) {
      guide.dataset.pgm = setup.pgm;
      $("setup-title").textContent = setup.title;
      $("entry-instructions").replaceChildren(...setup.steps.map(text => {
        const li = document.createElement("li");
        li.textContent = text;
        return li;
      }));
      const chord = $("entry-keys");
      chord.replaceChildren();
      if (setup.keys.length) {
        const pills = document.createElement("div");
        pills.className = "entry-key-pills";
        for (const key of setup.keys) {
          const cap = document.createElement("kbd");
          cap.textContent = key;
          pills.append(pills.childElementCount ? "+" : "Hold", cap);
        }
        const entrySpec = boardEntryPanelSpec(state.target);
        chord.appendChild(pills);
        if (entrySpec) {
          const fpWrap = document.createElement("div");
          fpWrap.className = "entry-fp-diagram";
          fpWrap.appendChild(
            renderFrontPanelSvg(document, entrySpec, {
              ariaLabel: `${state.target.toUpperCase()} front-panel key hold diagram`,
            })
          );
          chord.appendChild(fpWrap);
        }
      }
      $("entry-check").textContent = (state.returningToNormal ? "" : skipNote) + setup.check;
    } else {
      banner.classList.add("hidden");
    }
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
    const custom = isPatched && state.customPatches.length > 0;
    const awaitingCustom = isPatched && state.missingCustomPatch;
    const queryError = isPatched ? state.queryError || selectionRebuildError(state.selectedIds) || state.customUploadError : "";
    // A report can identify a recipe with uploads, but it is not a new build
    // until the files are supplied. Keep an unchanged source link readable.
    const sourceCode = awaitingCustom && !queryError ? matchingSourceCode() : "";
    const preview = awaitingCustom && !queryError ? {
      buildInfo: null,
      display: sourceCode || "Custom patches required",
      code: sourceCode,
      label: "Source recipe only · upload the original custom patches before preparing firmware.",
      error: "",
    } : flashBuildPreview({
      modIds: activeIds,
      custom,
      prepared: state.prepared,
      queryError,
      patchesMain: activeIds.some(id => modTouchesBoard(PATCH_BY_ID[id], "main")) ||
        (isPatched && state.customPatches.some(cp => patchTargetsBoard(cp.doc, "main"))) ||
        Boolean(state.prepared?.boards?.main?.modified),
    });
    state.buildInfo = preview.buildInfo;
    state.buildCodeError = preview.error;
    if (preview.error) state.prepared = null;
    $("build-code-display").textContent = preview.display;
    $("build-code-display").dataset.buildCode = preview.code;
    $("build-code-label").textContent = preview.label;
    if (preview.error) {
      $("flash-selected-count").textContent = "Review selection";
      $("flash-selected-count").className = "fw-pill";
    }
    const decoder = $("link-decode-build");
    decoder.classList.toggle("hidden", !preview.code);
    if (!preview.code) {
      decoder.removeAttribute("href");
      $("copy-link-status").textContent = "";
    } else {
      decoder.href = decoderHref({ code: preview.code === "V01-10" ? "" : preview.code });
    }
    syncBuildReportContext();
    return { activeIds, hasCustom: custom || awaitingCustom };
  }

  function renderBundleSummaryHint() {
    const hintEl = $("bundle-summary-hint");
    const dlBtn = $("btn-download-bundle");
    const controls = resolveBackupExports(state);
    const { boardsReady, missingReq, hasBackup, hasComplete2Pass, hasAnyBoard } = controls;
    dlBtn.disabled = controls.zipDisabled;
    dlBtn.textContent = controls.label;
    const resultBundleBtn = $("result-btn-download-bundle");
    if (resultBundleBtn) resultBundleBtn.disabled = controls.zipDisabled;
    const awaitingCustom = state.mode === "patched" && state.missingCustomPatch;
    $("btn-copy-link").disabled = controls.copyDisabled || (awaitingCustom && !matchingSourceCode());
    $("btn-download-manifest").disabled = controls.manifestDisabled;
    for (const id of ["btn-download-manual-pdf", "result-btn-manual-pdf"]) {
      $(id).disabled = Boolean(state.buildCodeError || awaitingCustom);
    }
    if (state.framBusy) {
      hintEl.textContent = "Both reads must match before the backup can be included in the ZIP.";
      return;
    }
    if (!hasAnyBoard && !hasBackup) {
      hintEl.textContent =
        "Load stock firmware in Step 1 or capture (or select) a radio backup above to export a private ZIP archive.";
      return;
    }

    const parts = [];
    if (hasComplete2Pass) {
      parts.push("verified 2-pass radio backup");
    } else if (hasBackup) {
      parts.push("single-pass backup (INCOMPLETE — capture 2nd pass before flashing)");
    }
    if (hasAnyBoard) {
      parts.push(`${boardsReady.map((b) => b.toUpperCase()).join(" + ")} firmware`);
    }
    parts.push("OPERATOR_MANUAL.pdf", "CHEAT_SHEET.txt", "manifest.json", "README.txt");
    if (hasAnyBoard && state.mode === "patched" && state.customPatches.length > 0) {
      parts.push(`${state.customPatches.length} custom patch(es)`);
    }

    if (!hasAnyBoard) {
      hintEl.textContent =
        `Backup-only ZIP includes: ${parts.join(" · ")}. No firmware images included` +
        (state.preparedError ? ` (stack error: ${state.preparedError}).` : " — load stock firmware in Step 1 to add them.");
    } else if (hasComplete2Pass && missingReq.length === 0) {
      hintEl.textContent = `Private ZIP: ${parts.join(" · ")}.`;
    } else if (!hasBackup) {
      hintEl.textContent =
        `Firmware-only ZIP includes: ${parts.join(" · ")}. Capture (or select) a verified 2-pass backup for this radio before flashing.`;
    } else {
      const gap =
        missingReq.length > 0
          ? ` Missing required board(s): ${missingReq.map((b) => b.toUpperCase()).join(", ")}.`
          : !hasComplete2Pass
            ? " Backup is single-pass only."
            : "";
      hintEl.textContent = `Partial ZIP: ${parts.join(" · ")}.${gap}`;
    }
  }

  function renderPreparedArtifact() {
    const selection = syncBuildInfo();
    if (state.buildCodeError) {
      state.preparedError = [...new Set([state.buildCodeError, state.customUploadError].filter(Boolean))].join(" ");
    }
    updatePreparationHandoffLinks(selection);
    const errEl = $("stack-error-banner");
    errEl.textContent = state.preparedError;
    errEl.classList.toggle("hidden", !state.preparedError);

    const boardSummaryEl = $("build-board-summary");
    boardSummaryEl.replaceChildren();
    const { dspBudget, dspDowngradeBlocked } = renderDspBudgetUi();
    for (const k of ["main", "panel", "dsp"]) {
      const b = state.prepared?.boards?.[k] || null;
      const pill = document.createElement("span");
      if (!b) {
        pill.className = "fw-pill";
        pill.textContent = `${k.toUpperCase()}: ${state.preparedError || dspBudget.exceeded ? "not prepared" : "load stock firmware"}`;
      } else if (b.modified) {
        pill.className = "fw-pill ok";
        const count = preparedUserPatches(state.prepared, k).length;
        pill.textContent = `${k.toUpperCase()}: Patched (${count} ${count === 1 ? "patch" : "patches"})`;
      } else {
        pill.className = "fw-pill";
        pill.textContent = `${k.toUpperCase()}: Stock (unchanged)`;
      }
      boardSummaryEl.appendChild(pill);
    }
    if (state.mode === "patched" && dspBudget.hasDspMods && !dspDowngradeBlocked) {
      const budgetPill = document.createElement("span");
      budgetPill.id = "dsp-budget-pill";
      budgetPill.className = dspBudget.exceeded ? "fw-pill err" : "fw-pill ok";
      budgetPill.textContent = dspBudget.exceeded
        ? `DSP flash: ${formatByteCount(dspBudget.usedBytes)} / ${formatByteCount(dspBudget.maxBytes)} B (+${formatByteCount(dspBudget.overflowBytes)} B over)`
        : `DSP flash: ${formatByteCount(dspBudget.usedBytes)} / ${formatByteCount(dspBudget.maxBytes)} B`;
      budgetPill.title = dspBudget.exceeded
        ? describeDspBudgetOverflow(dspBudget)
        : `DSP 02-05 .dat image fits within the ${formatByteCount(dspBudget.maxBytes)} B (192 KiB) 3-sector NOR limit (${formatByteCount(dspBudget.remainingBytes)} B free).`;
      boardSummaryEl.appendChild(budgetPill);
    }
    const relay = state.prepared?.boards.main?.panelRelay;
    if (relay) {
      const note = document.createElement("a");
      note.className = "small muted";
      note.href = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay-build.md";
      note.target = "_blank";
      note.rel = "noopener";
      note.textContent = `MAIN includes buffered PANEL relay ${relay.version} (simulator tested) ↗`;
      boardSummaryEl.appendChild(note);
    }

    // Re-evaluate plan first so auto-selected target reflects the new stack
    renderFlashingPlan();
    syncSelectedBoardArtifactUi();
    renderBundleSummaryHint();
    updateActionControls();
    return selection;
  }

  // Only a MAIN modification needs either automatic component.
  async function fetchMainPatch(id) {
    const resp = await fetch(automaticMainPatchUrl(id), { cache: "no-cache" });
    if (!resp.ok) throw new Error(`Failed to fetch ${id}.patch.json: HTTP ${resp.status}`);
    return new Uint8Array(await resp.arrayBuffer());
  }

  let prepareSeq = 0;
  async function recomputePreparedImages() {
    const seq = ++prepareSeq;
    state.writeIntent = null;
    state.forceStockReinstallBoard = "";
    state.prepared = null;
    state.preparedError = "";
    if (state.heldSession) void releaseHeldSession("image-changed");
    updateActionControls();
    if (state.lastCompletedKind === "flashed") {
      state.lastCompletedKind = "";
      state.lastCompletedBoard = "";
      renderFlashingPlan();
    }

    if (state.customUploadError) {
      state.preparedError = state.customUploadError;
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

    try {
      // Preview and preparation share the same build-code check, even before files are loaded.
      const { activeIds } = renderPreparedArtifact();
      if (state.preparedError || (!state.stockMain && !state.stockPanel && !state.stockDsp)) return;
      if (state.mode === "patched" && computeDspDatBudget(activeIds, state.customPatches).exceeded) {
        // Proactive DSP 3-sector NOR budget guard: skip invoking applyDspPatchStack
        // so the dedicated budget UI explains the overflow without an opaque build error.
        return;
      }
      const buildInfoSnapshot = state.buildInfo;
      const buildDate = buildInfoSnapshot?.date ?? todayIsoLocal();
      const patchDocs = [];
      const customDocs = state.mode === "patched" ? state.customPatches.map(cp => cp.doc) : [];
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
        patchDocs.push(...customDocs);
      }
      if (seq !== prepareSeq) return;
      const buildOptions = buildInfoSnapshot ? {
        buildVersion: buildInfoSnapshot,
        distributionSnapshot: lookupFirmwareDistribution(buildInfoSnapshot.distribution.revision),
      } : {};
      const needsMainAuto = state.stockMain && (
        patchDocs.some(doc => patchTargetsBoard(doc, "main")) ||
        (state.mode === "patched" && (await sharedProvidersFor(patchDocs)).some(doc => patchTargetsBoard(doc, "main")))
      );
      if (seq !== prepareSeq) return;
      if (needsMainAuto) {
        const [templateBytes, relayBytes] = await Promise.all([
          fetchMainPatch("build-version"), fetchMainPatch("panel-relay"),
        ]);
        if (seq !== prepareSeq) return;
        buildOptions.buildVersion = { ...buildInfoSnapshot, templateBytes };
        buildOptions.relayBytes = relayBytes;
      }
      const res = await prepareFlashingImages(
        {
          stockMain: state.stockMain,
          stockPanel: state.stockPanel,
          stockDsp: state.stockDsp,
        },
        patchDocs,
        buildOptions
      );
      if (seq !== prepareSeq) return;
      if (buildInfoSnapshot && !Object.values(res.boards).some(board => board?.modified)) {
        throw new Error("The selected patches did not modify any prepared board. Choose Stock Only to export stock firmware.");
      }
      state.prepared = {
        ...res,
        buildDate,
        buildInfo: buildInfoSnapshot,
        patchMetas,
      };
    } catch (err) {
      if (seq !== prepareSeq) return;
      state.preparedError = isBuildCodeOverflowError(err)
        ? describeBuildCodeOverflow(err.details)
        : (err.message || String(err));
    }
    renderPreparedArtifact();
  }

  function renderAllPreparation() {
    renderModeAndPresets();
    renderModList();
    renderCustomPatchList();
    recomputePreparedImages();
  }

  function heldSessionStatusLabel(reason) {
    return reason === "expired" ? "timed out after 5 minutes"
      : reason === "disconnect" ? "USB disconnected"
      : reason === "unexpected-input" ? "unexpected serial input"
      : reason === "user-disconnected" ? "disconnected"
      : reason === "image-changed" ? "target image changed"
      : reason === "target-changed" ? "board changed"
      : reason === "port-changed" ? "serial port changed"
      : reason === "cat-reset" || reason === "cat-verify" || reason === "fram-backup" ? "CAT / backup activity"
      : reason || "closed";
  }

  async function releaseHeldSession(reason = "closed", { silent = false } = {}) {
    const held = state.heldSession;
    if (!held) return;
    state.heldSession = null;
    if (held.timerId) clearTimeout(held.timerId);
    try { held.unsub?.(); } catch { /* ignore */ }
    if (reason !== "completed" && reason !== "replaced") {
      state.lastSessionClosedReason = reason;
    }
    try {
      await held.session.close(reason);
    } catch {
      /* ignore */
    } finally {
      try { held.releaseLock?.(); } catch { /* ignore */ }
    }
    if (!silent) {
      appendLog(`Closed open MAIN session (${heldSessionStatusLabel(reason)}).`, "dim");
    }
    updateActionControls();
  }

  function installHeldSession({ session, transport, port, sha256, verifiedPort, baud, releaseLock }) {
    const openedAt = Date.now();
    const expiresAt = openedAt + MAIN_SESSION_IDLE_MS;
    const timerId = setTimeout(() => {
      if (!state.activeOp && state.heldSession?.session === session) void releaseHeldSession("expired");
    }, MAIN_SESSION_IDLE_MS);
    const unsub = session.onInvalidate((reason) => {
      if (state.heldSession?.session === session) void releaseHeldSession(reason || "closed");
    });
    state.lastSessionClosedReason = "";
    state.heldSession = {
      session,
      transport,
      target: "main",
      port,
      sha256: sha256 || "",
      verifiedPort: Boolean(verifiedPort),
      baud,
      openedAt,
      expiresAt,
      timerId,
      unsub,
      releaseLock,
    };
  }

  function refreshHeldSessionTimer(held) {
    if (!held || state.heldSession !== held) return;
    if (held.timerId) clearTimeout(held.timerId);
    held.expiresAt = Date.now() + MAIN_SESSION_IDLE_MS;
    held.timerId = setTimeout(() => {
      if (!state.activeOp && state.heldSession === held) void releaseHeldSession("expired");
    }, MAIN_SESSION_IDLE_MS);
  }

  function writeTarget() {
    const image = state.prepared?.boards?.[state.target];
    return {
      port: state.port,
      baud: Number($("fram-baud").value),
      verifiedPort: catVerified(),
      sessionVerified: hasSessionRadioVerification(state.radioVersions),
      target: state.target,
      image,
      sha256: image?.sha256,
    };
  }

  // The controls and the click handler must apply exactly the same policy.
  function flashInputs() {
    const current = writeTarget();
    const labMode = isLabModeEnabled();
    const planStep = (state.lastPlan || currentFlashingPlan()).steps.find((s) => s.board === current.target) || null;
    const downgradeBlocked = Boolean(planStep?.downgradeBlocked);
    const dspBudgetExceeded = Boolean(planStep?.dspBudgetExceeded);
    const dspBudgetSelectionBlocked = Boolean(planStep?.dspBudgetSelectionBlocked);
    const selectionBlocked = Boolean(planStep?.selectionBlocked);
    const planUnneeded = Boolean(planStep?.unneededBlocked);
    const canForceStockReinstall = state.mode === "stock" && Boolean(planStep?.canForceStockReinstall);
    if (state.forceStockReinstallBoard && (!canForceStockReinstall || state.forceStockReinstallBoard !== current.target)) {
      state.forceStockReinstallBoard = "";
    }
    const forceStockReinstall = canForceStockReinstall && state.forceStockReinstallBoard === current.target;
    const unneededBlocked = planUnneeded && !forceStockReinstall;
    const hardBlocked = downgradeBlocked || selectionBlocked || dspBudgetExceeded;
    const boardBlocked = hardBlocked || unneededBlocked;
    const downgradeReason = hardBlocked ? planStep.reason : "";
    const unneededReason = unneededBlocked ? planStep.reason : "";
    const boardVersionInspected = Boolean(planStep?.versionInspected);
    const dspVersionInspected = current.target !== "dsp" || boardVersionInspected;
    const stickyNewerDspVersion =
      current.target === "dsp" && !boardVersionInspected
        ? String(readNewerRadioNotice()?.boards?.dsp || "")
        : "";
    const dspBlockedByStickyNewer = Boolean(stickyNewerDspVersion) && !labMode;
    const allowSkipCat = !dspBlockedByStickyNewer;
    const allowManualBoardConfirm = !dspBlockedByStickyNewer;
    const dryRun = supportsDryRun(current.target) && $("chk-dry-run").checked;
    const heldSessionActive = canReuseHeldSession(state.heldSession, current);
    const hasUncertainWrite = Boolean(readUncertainWrite());
    if (
      boardBlocked ||
      dryRun ||
      hasUncertainWrite ||
      state.returningToNormal ||
      (!allowSkipCat && state.writeIntent?.skipCat) ||
      (!allowManualBoardConfirm && state.writeIntent?.boardVersionConfirmed) ||
      !matchesWriteIntent(state.writeIntent, current)
    ) {
      state.writeIntent = null;
    }
    const intent = state.activeOp ? null : state.writeIntent;
    return {
      target: current.target, dryRun, verifiedPort: current.verifiedPort,
      sessionVerified: current.sessionVerified,
      hasPort: Boolean(current.port && current.port.connected !== false),
      hasPreparedBoard: Boolean(current.sha256),
      labMode,
      stickyNewerDspVersion,
      allowSkipCat,
      allowManualBoardConfirm,
      skipCat: allowSkipCat && Boolean(intent?.skipCat),
      boardVersionInspected,
      boardVersionConfirmed: allowManualBoardConfirm && Boolean(intent?.boardVersionConfirmed),
      dspVersionInspected,
      dspVersionConfirmed: current.target === "dsp" && allowManualBoardConfirm && Boolean(intent?.boardVersionConfirmed),
      liveConfirm: Boolean(intent?.confirmed),
      downgradeBlocked,
      dspBudgetExceeded,
      dspBudgetSelectionBlocked,
      selectionBlocked,
      planUnneeded,
      unneededBlocked,
      canForceStockReinstall,
      forceStockReinstall,
      downgradeReason,
      unneededReason,
      planAction: planStep?.action || "",
      planModifiedByStack: Boolean(planStep?.modifiedByStack),
      installedVersion: planStep?.installedVersion || "",
      busy: state.busy, activeOp: state.activeOp, serialBusy: state.serialBusy,
      hasUncertainWrite, returningToNormal: state.returningToNormal,
      heldSessionActive,
    };
  }

  function updateActionControls() {
    const panelRelevant = state.target === "panel" || state.lastPlan?.requiredBoards.includes("panel");
    $("panel-verification")?.classList.toggle("hidden", !panelRelevant);
    const inputs = flashInputs();
    const {
      dryRun, verifiedPort: verified, sessionVerified, skipCat, labMode, stickyNewerDspVersion, allowSkipCat, allowManualBoardConfirm, hasPort, hasPreparedBoard,
      hasUncertainWrite, heldSessionActive, downgradeBlocked, dspBudgetExceeded, dspBudgetSelectionBlocked, selectionBlocked,
      planUnneeded, unneededBlocked, canForceStockReinstall, forceStockReinstall,
      downgradeReason, planAction, planModifiedByStack, boardVersionInspected, boardVersionConfirmed, dspVersionInspected, installedVersion,
    } = inputs;
    const effectiveVerified = Boolean(verified || sessionVerified);
    syncSelectedBoardArtifactUi();
    renderBundleSummaryHint();
    const hardBlocked = downgradeBlocked || selectionBlocked || dspBudgetExceeded;
    const boardBlocked = hardBlocked || unneededBlocked;
    const allowDry = supportsDryRun(state.target);
    const locked = Boolean(state.activeOp || state.mapStopped);
    const canInspect = state.target === "panel" && !state.bootAttempted && !state.returningToNormal && !boardBlocked;
    $("panel-map")?.classList.toggle("hidden", !canInspect);
    if ($("btn-panel-map")) $("btn-panel-map").disabled = !canInspect || locked || !hasPort ||
      state.busy || state.serialBusy || hasUncertainWrite || !navigator.locks;

    const showDspBudgetBanner =
      !downgradeBlocked &&
      (dspBudgetExceeded || dspBudgetSelectionBlocked) &&
      !locked &&
      !hasUncertainWrite &&
      !state.returningToNormal;
    const boardDspBudgetBanner = $("board-dsp-budget-banner");
    if (boardDspBudgetBanner) {
      boardDspBudgetBanner.classList.toggle("hidden", !showDspBudgetBanner);
      if (showDspBudgetBanner) {
        const boardLabel = state.target.toUpperCase();
        $("board-dsp-budget-heading").textContent = dspBudgetExceeded
          ? `DSP image exceeds the ${formatByteCount(DSP_DAT_MAX_SIZE)} B (192 KiB) 3-sector NOR limit.`
          : `Flashing blocked for ${boardLabel} — selected DSP mods exceed ${formatByteCount(DSP_DAT_MAX_SIZE)} B.`;
        $("board-dsp-budget-msg").textContent = downgradeReason;
      }
    }

    const showDowngradeBanner =
      (downgradeBlocked || (selectionBlocked && !dspBudgetSelectionBlocked)) &&
      !locked &&
      !hasUncertainWrite &&
      !state.returningToNormal;
    const downgradeBanner = $("board-downgrade-banner");
    downgradeBanner.classList.toggle("hidden", !showDowngradeBanner);
    if (showDowngradeBanner) {
      const untouchedNewer = downgradeBlocked && !planModifiedByStack;
      downgradeBanner.classList.toggle("flash-alert-warn", untouchedNewer);
      downgradeBanner.classList.toggle("flash-alert-danger", !untouchedNewer);
      downgradeBanner.setAttribute("role", untouchedNewer ? "status" : "alert");
      const boardLabel = state.target.toUpperCase();
      const verLabel = installedVersion ? `V${installedVersion}` : "newer factory firmware";
      const targetVer = STOCK_BOARD_VERSIONS[state.target];
      $("board-downgrade-heading").textContent = untouchedNewer
        ? `${boardLabel} left untouched — newer factory firmware${installedVersion ? ` (${verLabel})` : ""} is installed.`
        : downgradeBlocked
          ? `Downgrade blocked — remove incompatible mod(s) targeting ${boardLabel}.`
          : "Selection blocked — remove incompatible mod(s) before flashing.";
      $("board-downgrade-msg").textContent = untouchedNewer && state.target === "dsp"
        ? `Your radio reports factory DSP ${verLabel}, which is newer than the public December 2022 V${targetVer} image, so DSP flashing and downloads are disabled to protect your radio. Standard MAIN + PANEL mods work normally and never touch DSP — just avoid running Yaesu’s December 2022 DSP updater.`
        : untouchedNewer
          ? `Your radio reports ${boardLabel} ${verLabel}, which is newer than the public December 2022 V${targetVer} image, so flashing and downloading this board are disabled to prevent a downgrade.`
          : downgradeBlocked && state.target === "dsp"
            ? `${downgradeReason} Do not flash DSP V${targetVer} with this installer or Yaesu’s December 2022 updater. Standard MAIN + PANEL mods never touch DSP.`
            : downgradeBlocked
              ? `${downgradeReason} Live flashing is disabled for this board to prevent a downgrade.`
              : downgradeReason;
      const incompatAction =
        !untouchedNewer && state.mode === "patched"
          ? describeIncompatibleSelectionAction(state.lastPlan || currentFlashingPlan(), {
              selectedIds: state.selectedIds,
              customPatches: state.customPatches,
            })
          : null;
      const downgradeActions = $("board-downgrade-actions");
      const downgradeRemoveBtn = $("btn-downgrade-remove-incompatible");
      const downgradeRecBtn = $("btn-downgrade-use-recommended");
      if (downgradeActions && downgradeRemoveBtn && downgradeRecBtn) {
        downgradeActions.classList.toggle("hidden", !incompatAction);
        if (incompatAction) {
          downgradeRemoveBtn.textContent = incompatAction.removeLabel;
          downgradeRemoveBtn.className = incompatAction.canSwitchToRecommended
            ? "btn btn-secondary btn-sm"
            : "btn btn-primary btn-sm";
          downgradeRemoveBtn.disabled = locked;
          downgradeRecBtn.classList.toggle("hidden", !incompatAction.canSwitchToRecommended);
          downgradeRecBtn.textContent = incompatAction.recommendedLabel;
          downgradeRecBtn.className = "btn btn-primary btn-sm" + (incompatAction.canSwitchToRecommended ? "" : " hidden");
          downgradeRecBtn.disabled = locked;
        } else {
          downgradeRemoveBtn.disabled = true;
          downgradeRecBtn.disabled = true;
        }
      }
    } else if ($("board-downgrade-actions")) {
      $("board-downgrade-actions").classList.add("hidden");
    }

    const showUnneededBanner = planUnneeded && !locked && !hasUncertainWrite && !state.returningToNormal;
    $("board-unneeded-banner").classList.toggle("hidden", !showUnneededBanner);
    if (showUnneededBanner) {
      const boardLabel = state.target.toUpperCase();
      const targetVer = STOCK_BOARD_VERSIONS[state.target];
      $("board-unneeded-heading").textContent = forceStockReinstall
        ? `Explicit stock reinstall enabled for ${boardLabel}.`
        : `Flashing disabled — no flash needed for ${boardLabel}.`;
      if (state.target === "dsp") {
        $("board-unneeded-msg").textContent =
          planAction === "optional" && state.mode === "stock"
            ? "No DSP mod or update was detected. Standard MAIN + PANEL mods never touch DSP, and leaving DSP untouched protects late-production radios with factory DSP newer than V02-05 (such as V02-08). Run Step 2 Connect & Verify in normal mode if your radio has an older DSP (< V02-05) or a DSP mod to revert."
            : planAction === "optional"
              ? "Your selected build has no DSP mods. Your radio’s previous build included custom patch(es) — switch to Restore Stock if a custom patch modified DSP (only on confirmed V02-05 or older hardware)."
              : dspVersionInspected
                ? `Your radio already reports stock DSP V${installedVersion} and your selected build has no DSP mods. Standard MAIN + PANEL mods never touch DSP.`
                : "Your selected build has no DSP mods. Standard MAIN + PANEL mods never touch DSP, and leaving DSP untouched protects late-production radios with factory DSP newer than V02-05 (such as V02-08). Select a DSP mod (such as DSP-FFT Panadapter) or verify an older DSP version in Step 2 to enable DSP flashing.";
      } else {
        $("board-unneeded-msg").textContent =
          planAction === "optional"
            ? `Your selected build does not modify ${boardLabel}. Your radio’s previous build included custom patch(es) — switch to Restore Stock above if you want to reflash stock ${boardLabel} V${targetVer}.`
            : installedVersion
              ? `Your radio already reports stock ${boardLabel} V${installedVersion} with no mods, updates, or reverts needed.`
              : `Your selected build does not modify ${boardLabel}, and no stock update or revert is needed. Select a required board above (or switch to Restore Stock to reflash stock firmware).`;
      }
      const showForceStock = canForceStockReinstall;
      $("force-stock-reinstall-wrap").classList.toggle("hidden", !showForceStock);
      if (showForceStock) {
        $("force-stock-reinstall-label").textContent = state.target === "dsp"
          ? dspVersionInspected
            ? `Reinstall stock DSP V${targetVer} anyway — only if DSP was previously patched (reported version alone cannot confirm unmodified stock bytes).`
            : `Reinstall stock DSP V${targetVer} anyway — only if DSP was previously patched on confirmed V${targetVer} hardware (never on factory V02-06+ radios such as V02-08).`
          : `Reinstall stock ${boardLabel} V${targetVer} anyway — reported version alone cannot confirm unmodified stock bytes (e.g., if ${boardLabel} was previously patched and MAIN was already restored to stock).`;
      }
    } else {
      $("force-stock-reinstall-wrap").classList.add("hidden");
    }
    $("chk-force-stock-reinstall").checked = forceStockReinstall;
    $("chk-force-stock-reinstall").disabled = !showUnneededBanner || !canForceStockReinstall || locked || state.serialBusy;

    const showDspSafetyBanner = state.target === "dsp" && !boardBlocked && !locked && !hasUncertainWrite && !state.returningToNormal;
    $("dsp-safety-banner").classList.toggle("hidden", !showDspSafetyBanner);
    if (showDspSafetyBanner) {
      $("dsp-safety-msg").textContent = dspVersionInspected
        ? `Radio reported DSP V${installedVersion} over CAT (compatible with V${STOCK_BOARD_VERSIONS.dsp}). Standard MAIN + PANEL mods never touch DSP — only flash DSP if required by a DSP mod or updating an older DSP image.`
        : "Late-production FT-891 radios ship with factory DSP firmware newer than V02-05 (such as DSP V02-08, not publicly downloadable from Yaesu). Flashing V02-05 onto a factory V02-06+ radio locks up the front panel and RX/TX until Yaesu Technical Support restores the factory DSP version. Standard MAIN + PANEL mods never touch DSP — run Step 2 Connect & Verify in normal mode first so this installer can read Menu 18-02 DSP VERSION.";
    }

    const cat = setupCatState({ verified, sessionVerified, hasPort, skipCat, dryRun, target: state.target, labMode,
      stickyNewerDspVersion, blocked: locked || hasUncertainWrite || boardBlocked, returning: state.returningToNormal });
    $("setup-cat").classList.toggle("hidden", !cat.showStatus);
    $("setup-cat-state").textContent = cat.message;
    $("setup-verify").classList.toggle("hidden", !cat.showVerifyButton);
    const hasSessionToReset = Boolean(cat.showResetSession || hasSessionRadioData(state));
    $("btn-reset-session").classList.toggle("hidden", !hasSessionToReset);
    $("btn-reset-session").disabled = locked || state.serialBusy;
    $("setup-cat-alternative").classList.toggle("hidden", effectiveVerified || !dryRun);
    $("cat-required").classList.toggle("hidden", !cat.showPrerequisite);
    $("cat-required-heading").textContent = state.target === "dsp"
      ? !cat.allowSkipCat
        ? `Required: verify CAT in normal mode (this browser previously saw factory DSP V${stickyNewerDspVersion})`
        : "Strongly recommended: verify CAT in normal mode before flashing DSP"
      : "Recommended: verify CAT in normal mode first";
    $("skip-cat-wrap").classList.toggle("hidden", !cat.allowSkipCat);
    $("chk-skip-cat").checked = skipCat;
    $("chk-skip-cat").disabled = !cat.showPrerequisite || !cat.allowSkipCat || boardBlocked || state.serialBusy || !hasPort || !hasPreparedBoard;
    $("skip-cat-help").textContent = !cat.allowSkipCat
      ? `This browser previously detected factory DSP V${stickyNewerDspVersion}. Run Step 2 Connect & Verify in normal mode so this installer can read Menu 18-02 DSP VERSION — or click “I’m connecting a different radio — dismiss reminder” in the banner above if this is a different V02-05 radio.`
      : !hasPort
        ? "Select the Enhanced USB port first (or use Connect & Verify above while in normal mode)."
        : !hasPreparedBoard
          ? "Load stock firmware in Step 1 first."
          : state.target === "dsp"
            ? "Only use if your radio is already in DSP WRITE MODE and you checked Menu 18-02 DSP VERSION on this radio (confirmed V02-05 or older, not V02-06 or V02-08+). Skipping CAT skips the Enhanced port check and automatic factory V02-06+ downgrade blocking."
            : "Only use if your radio is already in programming mode. Skipping CAT skips the Enhanced port check and automatic version/downgrade checks.";
    $("board-setup").classList.toggle("hidden", !cat.showGuide || (state.returningToNormal && state.target !== "main"));
    $("btn-run-flash").classList.toggle("hidden", state.returningToNormal);
    $("flash-safety").classList.toggle("hidden", state.returningToNormal || boardBlocked);
    $("dry-run-control")?.classList.toggle("hidden", !allowDry);
    $("dry-run-unavailable-note")?.classList.toggle("hidden", allowDry);
    const dryResult = allowDry && !locked && !hasUncertainWrite && !boardBlocked && !state.returningToNormal && (
      heldSessionActive || (
        cat.showGuide && state.lastCompletedKind === "dry-run" &&
        state.lastCompletedBoard === state.target && resolveBoardRunStatus(
          state.boardDryRunStatus[state.target], state.prepared?.boards?.[state.target]?.sha256
        ) === "dry-run"
      )
    );
    $("dry-next").classList.toggle("hidden", !dryResult);
    if ($("dry-next-title")) {
      $("dry-next-title").textContent = heldSessionActive
        ? "✓ Dry run passed — ready to flash MAIN (no firmware written yet)."
        : "✓ Dry run passed (no firmware written).";
    }
    $("dry-next-message").textContent = dryResult
      ? dryRunContinuation(state.target, {
          sessionActive: heldSessionActive,
          sessionReason: state.lastSessionClosedReason,
        })
      : "";
    $("dry-focus-toggle")?.classList.toggle("hidden", !dryRun);
    $("dry-disconnect")?.classList.toggle("hidden", !heldSessionActive);
    $("dry-show-setup")?.classList.toggle("hidden", heldSessionActive);
    const showBoardVersionGate =
      hasPort && !boardBlocked && !dryRun && !boardVersionInspected && cat.showStatus && (effectiveVerified || (allowSkipCat && skipCat));
    $("board-version-gate").classList.toggle("hidden", !showBoardVersionGate);
    $("board-version-guide-link").classList.toggle("hidden", !showBoardVersionGate || state.target !== "dsp");
    if (showBoardVersionGate) {
      const targetVer = STOCK_BOARD_VERSIONS[state.target];
      if (state.target === "dsp" && !allowManualBoardConfirm) {
        $("board-version-gate-heading").textContent = "DSP version could not be read over CAT — live DSP flashing blocked.";
        $("board-version-gate-desc").textContent =
          `This browser previously detected factory DSP V${stickyNewerDspVersion}, and CAT did not return a DSP version. Retry Step 2 Connect & Verify in normal mode, or dismiss the newer-radio reminder above if you are connecting a different V${targetVer} radio.`;
      } else if (state.target === "dsp") {
        $("board-version-gate-heading").textContent = `DSP version not verified over CAT — confirm Menu 18-02 before flashing V${targetVer}.`;
        $("board-version-gate-desc").textContent =
          `Late-production FT-891 radios ship with a revised DSP board (EDSP-UNIT rev 5) and factory DSP firmware newer than V${targetVer} (such as V02-06 or V02-08). Flashing V${targetVer} onto a newer factory DSP board locks up the front panel and RX/TX until Yaesu Technical Support restores the factory DSP image.`;
        $("board-version-confirm-label").textContent =
          `I checked Menu 18-02 DSP VERSION on this radio and confirmed it shows V${targetVer} or older (not V02-06 or V02-08+ — flashing V${targetVer} onto a newer factory DSP board locks the radio).`;
      } else if (state.target === "panel") {
        $("board-version-gate-heading").textContent = `PANEL version not verified over CAT — confirm before flashing V${targetVer}.`;
        $("board-version-gate-desc").textContent =
          `Because VERAH065H; was not read over CAT, this installer cannot automatically check whether your radio shipped with a newer factory PANEL version than V${targetVer}.`;
        $("board-version-confirm-label").textContent =
          `I verified Menu 18-03 LCD VERSION on this radio was V${targetVer} or older (not a newer factory release).`;
      } else {
        $("board-version-gate-heading").textContent = `MAIN version not verified over CAT — confirm before flashing V${targetVer}.`;
        $("board-version-gate-desc").textContent =
          `Because VERAH065H; was not read over CAT, this installer cannot automatically check whether your radio shipped with a newer factory MAIN version than V${targetVer}.`;
        $("board-version-confirm-label").textContent =
          `I verified Menu 18-01 MAIN VERSION on this radio was V${targetVer} or older (or a custom Open Firmware build code), not a newer factory release.`;
      }
      $("board-version-confirm-wrap").classList.toggle("hidden", !allowManualBoardConfirm);
    }
    $("chk-confirm-board-version").checked = allowManualBoardConfirm && boardVersionConfirmed;
    $("chk-confirm-board-version").disabled =
      state.serialBusy || !showBoardVersionGate || !allowManualBoardConfirm || !hasPreparedBoard;
    const versionOk = boardVersionInspected || (allowManualBoardConfirm && boardVersionConfirmed);
    const showConfirmation = hasPort && !boardBlocked && !dryRun && cat.showStatus && (effectiveVerified || (allowSkipCat && skipCat)) && versionOk;
    $("live-write-danger").classList.toggle("hidden", !showConfirmation);
    if ($("live-write-heading")) {
      $("live-write-heading").textContent = heldSessionActive && state.target === "main"
        ? "Open MAIN session ready — ready to erase and flash MAIN without power-cycling."
        : allowDry
          ? "Dry Run is OFF — ready to erase and flash the selected board."
          : `Ready to erase and flash ${state.target.toUpperCase()}.`;
    }
    $("chk-dry-run").disabled = locked || boardBlocked || !allowDry;
    $("chk-confirm-erase").checked = inputs.liveConfirm;
    $("chk-confirm-erase").disabled = state.serialBusy || boardBlocked || !showConfirmation || !hasPreparedBoard;
    $("btn-diagnostics").disabled = Boolean(state.activeOp) || !state.lastDiagnostics;
    $("btn-select-port").disabled = !hasWebSerial || locked || state.serialBusy;
    $("fram-baud").disabled = locked || state.serialBusy;
    $("cat-baud-label").classList.toggle("hidden", verified);
    $("cat-verified").classList.toggle("hidden", !verified);
    $("btn-fram-verify").classList.toggle("hidden", verified);
    $("btn-fram-verify").disabled = !hasWebSerial || locked || state.serialBusy || verified;
    $("btn-fram-capture").disabled = !hasWebSerial || locked || state.serialBusy || !verified;
    $("btn-fram-change-port").classList.toggle("hidden", !hasPort);
    $("btn-fram-change-port").disabled = !hasWebSerial || locked || state.serialBusy;
    updateFramRestoreControls({ locked, verified });
    $("btn-clear-log").disabled = locked;
    $("btn-dismiss-uncertain").disabled = locked;
    $("btn-reselect-port-error").disabled = !hasWebSerial || locked || state.serialBusy;
    if (state.radioVersions) renderRadioSnapshotBar(state.lastPlan || currentFlashingPlan());
    renderSerialOpenError();
    for (const t of BOARD_ORDER) {
      $(`target-${t}`).disabled = locked;
    }
    for (const link of document.querySelectorAll('a[href^="./decoder.html"]')) link.inert = decoderBlocked();

    const btnState = resolveFlashButtonState(inputs);
    const btn = $("btn-run-flash");
    btn.disabled = btnState.disabled || state.mapStopped;
    btn.textContent = state.mapStopped ? "PANEL inquiry ended" : state.activeOp?.mapOnly ? "Checking PANEL map…" : btnState.label;
    btn.title = btnState.reason || "";
    btn.classList.toggle("btn-danger", btnState.isLiveWrite && !btnState.disabled);
    btn.classList.toggle("btn-primary", !btnState.isLiveWrite || btnState.disabled);
    renderUpgradePanel();
  }

  // ── Firmware File Loading ──────────────────────────────────────────────────

  let firmwareSeq = 0;
  async function handleFirmwareFiles(fileList) {
    const seq = ++firmwareSeq;
    // Apply a batch only after every recognized file has passed verification.
    const pending = {};
    const errEl = $("fw-error");
    $("fw-storage").textContent = "";
    errEl.classList.add("hidden");
    try {
      for (const file of Array.from(fileList || [])) {
        const lower = file.name.toLowerCase();
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (lower.endsWith(".zip")) {
          const ext = await extractYaesuFirmwareZip(bytes);
          pending.stockMain = ext.mainBytes;
          pending.stockPanel = ext.panelBytes;
          pending.stockMainName = ext.mainName;
          pending.stockPanelName = ext.panelName;
          if (ext.dspVerified && ext.dspBytes) {
            pending.stockDsp = ext.dspBytes;
            pending.stockDspName = ext.dspName;
          }
          appendLog(
            `Verified Yaesu ZIP: ${ext.mainName}, ${ext.panelName}` +
              (ext.dspVerified ? `, ${ext.dspName}` : ""),
            "ok"
          );
        } else if (lower.endsWith(".dat")) {
          const hash = await sha256Hex(bytes);
          if (bytes.length !== STOCK_FINGERPRINTS.dsp.size || hash !== STOCK_FINGERPRINTS.dsp.sha256) {
            throw new Error(`${file.name}: does not match stock DSP 02-05 SHA-256`);
          }
          pending.stockDsp = bytes;
          pending.stockDspName = file.name;
          appendLog(`Verified DSP 02-05 (${file.name})`, "ok");
        } else if (lower.endsWith(".sfl") || lower.endsWith(".bin")) {
          const decoded = decodeFirmwareFile(bytes, file.name).bytes;
          const hash = await sha256Hex(decoded);
          if (hash === STOCK_FINGERPRINTS.main.sha256) {
            pending.stockMain = decoded;
            pending.stockMainName = file.name;
          } else if (hash === STOCK_FINGERPRINTS.panel.sha256) {
            pending.stockPanel = decoded;
            pending.stockPanelName = file.name;
          } else {
            throw new Error(`${file.name}: SHA-256 does not match stock MAIN 01-10 or PANEL 01-01`);
          }
          appendLog(`Verified ${file.name}`, "ok");
        }
      }
      if (seq !== firmwareSeq || state.activeOp || !Object.keys(pending).length) return;
      Object.assign(state, pending);
      renderFirmwarePills();
      recomputePreparedImages();
      const status = $("fw-storage");
      if (!state.stockMain || !state.stockPanel) {
        status.textContent = "In this tab only. Load both MAIN and PANEL to save stock files.";
        return;
      }
      status.textContent = "Saving stock files in this browser…";
      const saved = await saveCachedFirmware({
        mainBytes: state.stockMain,
        panelBytes: state.stockPanel,
        mainName: state.stockMainName,
        panelName: state.stockPanelName,
        dspBytes: state.stockDsp,
        dspName: state.stockDspName,
      });
      if (seq === firmwareSeq) {
        status.textContent = saved
          ? "Stock files saved for both tools in this browser."
          : "Could not save stock files. Keep the originals for your next visit.";
      }
    } catch (err) {
      if (seq !== firmwareSeq) return;
      errEl.textContent = err.message || String(err);
      errEl.classList.remove("hidden");
    }
  }

  // ── Step 0 FRAM Backup UI ──────────────────────────────────────────────────

  let historySeq = 0;
  async function renderFramBackups() {
    const seq = ++historySeq;
    const persisted = await listFramBackups();
    if (seq !== historySeq) return;
    const persistedIds = new Set(persisted.map((r) => r.id));
    const backups = [
      ...state.memoryFramBackups.filter((r) => !persistedIds.has(r.id)),
      ...persisted,
    ].sort((a, b) => b.capturedAt - a.capturedAt);

    const badge = $("fram-backup-badge");
    const listEl = $("fram-backup-list");
    listEl.replaceChildren();
    syncFramRestoreSourceOptions(backups);
    // Re-resolve explicit backup selection without silently switching to an unrelated older capture.
    if (state.selectedBackupId) {
      state.selectedBackup = backups.find((r) => r.id === state.selectedBackupId) || null;
      if (!state.selectedBackup) state.selectedBackupId = "";
    }
    if (backups.length === 0) {
      state.selectedBackup = null;
      state.selectedBackupId = "";
      badge.textContent = "Back up before installing";
      badge.title = "Capture a verified 2-pass read-only radio backup before your first flash";
      badge.className = "fw-pill";
      renderBundleSummaryHint();
      renderJourneyRoadmap();
      return;
    }
    const sel = state.selectedBackup;
    renderBundleSummaryHint();
    renderJourneyRoadmap();
    if (sel && sel.pass2Bytes) {
      badge.textContent = sel.sessionOnly ? "Captured (Download Now!)" : "2-Pass Ready ✓";
      badge.title = `Selected 2-pass backup (${sel.sha256.slice(0, 12)}…)`;
      badge.className = sel.sessionOnly && !sel.downloaded ? "fw-pill" : "fw-pill ok";
    } else if (sel) {
      badge.textContent = "Single Pass Only (Incomplete)";
      badge.title = "Only one pass available — capture a full 2-pass backup before flashing";
      badge.className = "fw-pill";
    } else {
      badge.textContent = `${backups.length} in history · none selected`;
      badge.title = "Capture a fresh backup for this radio, or explicitly select a matching saved backup below";
      badge.className = "fw-pill";
    }

    for (const rec of backups) {
      const isSelected = state.selectedBackupId === rec.id;
      const row = document.createElement("div");
      row.className = "flash-backup-row" + (isSelected ? " is-selected" : "");
      const dateStr = new Date(rec.capturedAt).toISOString().slice(0, 19).replace("T", " ") + " UTC";
      const passNote = rec.pass2Bytes ? "2-pass verified" : "SINGLE PASS ONLY (incomplete)";
      const storageNote = rec.sessionOnly
        ? rec.downloaded
          ? "session-only · download requested"
          : "NOT saved in browser — download now!"
        : rec.downloaded
          ? "saved in browser · download requested"
          : "saved in browser";
      const info = document.createElement("div");
      info.className = "small";
      const dateStrong = document.createElement("strong");
      dateStrong.textContent = dateStr;
      const hashCode = document.createElement("code");
      hashCode.textContent = `${String(rec.sha256 || "").slice(0, 12)}…`;
      const metaSpan = document.createElement("span");
      metaSpan.className =
        !rec.pass2Bytes || (rec.sessionOnly && !rec.downloaded) ? "flash-warn-text" : "muted";
      const idPart = rec.radioIdentity ? ` · ${rec.radioIdentity}` : "";
      metaSpan.textContent = `${passNote} · 32,768 B · arena ${rec.arenaUsedBytes} B${idPart} · ${storageNote}`;
      info.append(
        dateStrong,
        document.createTextNode(" · "),
        hashCode,
        document.createTextNode(" · "),
        metaSpan,
      );

      const btns = document.createElement("div");
      btns.className = "flash-backup-btns";
      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = isSelected ? "btn btn-secondary btn-sm" : "btn btn-ghost btn-sm";
      useBtn.textContent = isSelected ? "In ZIP ✓" : "Include in ZIP";
      useBtn.title = isSelected
        ? "Click to exclude this backup from the Bundle ZIP"
        : "Include this radio's backup in the Bundle ZIP (confirm it matches this radio)";
      useBtn.addEventListener("click", () => {
        if (state.selectedBackupId === rec.id) {
          state.selectedBackupId = "";
          state.selectedBackup = null;
        } else {
          state.selectedBackupId = rec.id;
          state.selectedBackup = rec;
        }
        renderFramBackups();
      });
      btns.appendChild(useBtn);

      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "btn btn-ghost btn-sm";
      dlBtn.textContent = rec.pass2Bytes ? "Pass 1 (.bin)" : "Download (.bin)";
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
        dl2Btn.textContent = "Pass 2 (.bin)";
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
        if (!confirm(`Delete the ${dateStr} backup from this browser? Make sure you have both reads offline.`)) return;
        if (rec.sessionOnly) {
          state.memoryFramBackups = state.memoryFramBackups.filter((r) => r.id !== rec.id);
        } else if (!(await deleteFramBackup(rec.id))) {
          $("fram-status-msg").textContent = "Could not delete this backup. Check browser storage and try again.";
          return;
        }
        if (state.selectedBackupId === rec.id) {
          state.selectedBackupId = "";
          state.selectedBackup = null;
        }
        renderFramBackups();
      });
      btns.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(btns);
      listEl.appendChild(row);
    }
  }

  function catVerified() {
    return verifiedCatPort(state.verifiedCat, state.port, Number($("fram-baud").value));
  }

  function resetCat(message = "Check the selected port and CAT rate before starting a backup.") {
    state.verifiedCat = null;
    state.writeIntent = null;
    state.forceStockReinstallBoard = "";
    resetFramRestoreReview();
    if (state.heldSession) void releaseHeldSession("cat-reset");
    $("btn-fram-verify").textContent = "Connect & Verify";
    $("cat-verification").textContent = message;
    updateActionControls();
    renderJourneyRoadmap();
  }

  async function verifyBackupPort() {
    if (!hasWebSerial || state.activeOp || state.serialBusy || catVerified()) return;
    const port = state.port || await pickNewPort();
    if (!port || port !== state.port) return;
    state.serialBusy = true;
    const baud = Number($("fram-baud").value);
    try {
      await releaseHeldSession("cat-verify");
      if (port !== state.port) return;
      resetCat(`Checking normal-mode CAT at ${baud} bps…`);
      $("btn-fram-verify").textContent = "Verifying…";
      const transport = new WebSerialCatTransport(port, {
        onOpenRetry: () =>
          appendLog("CAT serial port busy or already open — closing stale handle and retrying once…", "dim"),
      });
      const { verified, radioVersions } = await verifyCatAndInspect(transport, baud);
      if (state.port !== port || port.connected === false || Number($("fram-baud").value) !== baud) return;
      if (!verified) {
        $("cat-verification").textContent = "No FT-891 reply. Check Menu 05-06 CAT RATE. Retry checks the same port. Use Change Port to select Enhanced instead of Standard.";
        $("btn-fram-verify").textContent = "Retry";
        return;
      }
      state.verifiedCat = { port, baud };
      state.sessionDisconnected = false;
      state.serialOpenError = null;
      const fp = extractPortFingerprint(port);
      if (fp) {
        state.lastVerifiedDevice = { ...fp, verifiedAt: Date.now() };
      }
      if (radioVersions) {
        state.radioVersions = mergeRadioVersionsSnapshot(state.radioVersions, radioVersions);
        rememberNewerRadioVersions(state.radioVersions?.ver);
        renderNewerRadioStickyBanner();
        renderModList();
        renderPreparedArtifact();
      }
      $("cat-verification").textContent = "Ready to back up. Keep the radio idle during capture.";
      renderJourneyRoadmap();
    } catch (err) {
      if (port !== state.port) return;
      if (isSerialOpenError(err)) {
        const formatted = formatSerialOpenError(err, { target: "cat" });
        $("cat-verification").textContent = formatted.summary;
        for (const line of formatted.logLines) appendLog(line, "err");
      } else {
        $("cat-verification").textContent = "Couldn’t check CAT. Close other CAT programs, check Menu 05-06 CAT RATE and select Enhanced instead of Standard.";
      }
      $("btn-fram-verify").textContent = "Retry";
    } finally {
      state.serialBusy = false;
      updateActionControls();
    }
  }

  function resetRadioSession() {
    if (state.activeOp || state.serialBusy) return;
    if (state.heldSession) void releaseHeldSession("session-reset");
    void closeUpgradeRadio();
    resetUpgradeState();
    resetRadioSessionState(state);
    state.serialOpenError = null;
    state.failedSyncTarget = "";
    resetCat("Session reset for a different radio. Connect & Verify in normal mode to read the new radio’s versions.");
    appendLog("Radio session reset — detected versions and board progress cleared.", "dim");
    renderFramBackups();
    renderNewerRadioStickyBanner();
    renderModList();
    renderRadioSnapshotBar();
    renderPreparedArtifact();
    renderPortStatus();
  }

  function setSelectedPort(nextPort, { reason = "select" } = {}) {
    state.serialOpenError = null;
    const transition = applyPortTransition(state, nextPort, { reason });
    if (transition.changed) {
      if (state.heldSession) void releaseHeldSession(reason === "disconnect" ? "disconnect" : "port-changed");
      const message = reason === "disconnect"
        ? transition.preservedSession
          ? "USB disconnected — your detected radio versions and completed board progress are preserved. Reconnect USB and select the Enhanced port to continue."
          : "USB disconnected. Reconnect USB and select the Enhanced port to continue."
        : transition.resetDevice
          ? "Different USB device detected — previous radio versions and board progress cleared. Verify CAT in normal mode for this radio."
          : transition.preservedSession
            ? "Port selected — using verified radio info from this session. Confirm you picked the Enhanced port (or verify CAT in normal mode for a backup)."
            : undefined;
      resetCat(message);
      renderFramBackups();
      renderNewerRadioStickyBanner();
      renderModList();
      renderRadioSnapshotBar();
      renderPreparedArtifact();
    }
    renderPortStatus();
  }

  async function pickNewPort() {
    if (!hasWebSerial || state.activeOp || state.serialBusy) return null;
    state.serialBusy = true;
    updateActionControls();
    try {
      const nextPort = await navigator.serial.requestPort();
      setSelectedPort(nextPort);
      return nextPort;
    } catch (err) {
      if (err.name !== "NotFoundError") {
        $("cat-verification").textContent = "Couldn’t open the port picker. Check this site’s serial port permissions.";
      }
      return null;
    } finally {
      state.serialBusy = false;
      updateActionControls();
    }
  }

  async function runFramBackup() {
    if (!hasWebSerial) {
      $("fram-status-msg").textContent = "WebSerial is required to back up the radio over USB.";
      return;
    }
    if (state.activeOp || state.serialBusy || !catVerified()) return;
    await releaseHeldSession("fram-backup");
    const { port, baud } = state.verifiedCat;
    beginBackupCapture(state);
    $("fram-backup-list").classList.add("hidden");
    $("copy-link-status").textContent = "";
    renderBundleSummaryHint();
    renderFramBackups();
    state.serialBusy = true;
    state.framAbort = new AbortController();
    updateActionControls();
    $("btn-fram-cancel").classList.remove("hidden");
    $("fram-progress-wrap").classList.remove("hidden");
    $("fram-progress").value = 0;
    $("fram-progress-label").textContent = "Checking radio identity…";
    $("fram-status-msg").textContent = "Reading the radio on the verified port…";
    void acquireWakeLock();

    try {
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
      if (state.framAbort.signal.aborted) throw new Error("FRAM capture cancelled");
      $("btn-fram-cancel").classList.add("hidden");
      $("fram-progress-label").textContent = "Both reads verified";
      const saved = await saveFramBackup(result);
      if (result.radioVersions) {
        state.radioVersions = mergeRadioVersionsSnapshot(state.radioVersions, result.radioVersions);
        rememberNewerRadioVersions(state.radioVersions?.ver);
        renderNewerRadioStickyBanner();
        renderModList();
        renderPreparedArtifact();
      }
      if (saved) {
        state.selectedBackupId = saved.id;
        state.selectedBackup = saved;
        $("fram-status-msg").textContent =
          `Two reads matched (SHA-256 ${result.sha256.slice(0, 16)}…). Download Pass 1 and Pass 2 separately or save the ZIP. Keep both copies with this radio’s records.`;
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
        state.selectedBackupId = memRecord.id;
        state.selectedBackup = memRecord;
        $("fram-status-msg").textContent =
          `WARNING: Browser storage could not persist this backup (SHA-256 ${result.sha256.slice(0, 16)}…). ` +
          `Download both passes or the ZIP before leaving this page.`;
        appendLog("WARNING: IndexedDB unavailable; FRAM backup retained in memory only — download ZIP manually.", "err");
      }
      await renderFramBackups();
    } catch (err) {
      const cancelled = state.framAbort.signal.aborted;
      $("fram-progress-label").textContent = cancelled ? "Capture cancelled" : "Capture failed";
      $("fram-status-msg").textContent = cancelled
        ? "Backup cancelled. No new backup was included."
        : `Backup stopped: ${err.message || err}`;
      appendLog(`FRAM backup error: ${err.message || err}`, "err");
    } finally {
      void releaseWakeLock();
      state.framBusy = false;
      $("fram-backup-list").classList.remove("hidden");
      renderBundleSummaryHint();
      state.serialBusy = false;
      state.framAbort = null;
      $("btn-fram-cancel").classList.add("hidden");
      updateActionControls();
    }
  }

  // ── Lab-Gated FRAM User-Data Restore UI ────────────────────────────────────

  function isLabModeEnabled() {
    return document.documentElement?.getAttribute?.("data-ft891-lab") === "1";
  }

  function hex4(addr) {
    return `0x${addr.toString(16).toUpperCase().padStart(4, "0")}`;
  }

  function updateFramRestoreControls({ locked, verified }) {
    const sourceSel = $("fram-restore-source");
    if (!sourceSel) return;
    const labOn = isLabModeEnabled();
    const busy = Boolean(locked || state.serialBusy || state.framBusy || state.restoreBusy);
    const labTurnOffBtn = document.querySelector("#site-lab-banner button");
    if (labTurnOffBtn) labTurnOffBtn.disabled = Boolean(state.restoreBusy);
    sourceSel.disabled = busy;
    $("btn-fram-restore-file").disabled = busy;
    $("btn-fram-restore-inspect").disabled =
      !labOn || !hasWebSerial || busy || !verified || !state.restoreSourceBytes;
    $("btn-fram-restore-download-live").disabled = !state.restoreLiveBytes;
    const fingerprintOk = Boolean(state.restoreDiff?.unitFingerprint?.matches);
    const hasSteps = Boolean(state.restorePlan && state.restorePlan.steps.length > 0);
    const preserveCat = $("chk-fram-restore-preserve-cat");
    preserveCat.disabled = busy || !fingerprintOk;
    for (const input of $("fram-restore-regions").querySelectorAll('input[type="checkbox"]')) {
      const changed = Number(input.dataset.changedBytes || 0);
      input.disabled = busy || !fingerprintOk || changed === 0;
    }
    const confirmBox = $("chk-fram-restore-confirm");
    confirmBox.disabled = !labOn || busy || !fingerprintOk || !hasSteps;
    if (confirmBox.disabled && confirmBox.checked) {
      confirmBox.checked = false;
    }
    $("btn-fram-restore-write").disabled =
      !labOn || !hasWebSerial || busy || !verified || !fingerprintOk || !hasSteps || !confirmBox.checked;
  }

  function resetFramRestoreReview(statusMessage = "") {
    if (!$("fram-restore-review")) return;
    restorePlanSeq++;
    state.restoreLiveBytes = null;
    state.restoreLiveSha = "";
    state.restoreLiveCapturedAt = 0;
    state.restoreDiff = null;
    state.restorePlan = null;
    state.restoreSelectedRegions = [];
    $("fram-restore-review").classList.add("hidden");
    $("fram-restore-confirm-box").classList.add("hidden");
    $("fram-restore-regions").replaceChildren();
    $("fram-restore-fingerprint").textContent = "";
    $("fram-restore-plan-summary").textContent = "";
    $("fram-restore-cat-note").classList.add("hidden");
    $("fram-restore-cat-note").textContent = "";
    $("chk-fram-restore-confirm").checked = false;
    if (statusMessage) {
      $("fram-restore-status").textContent = statusMessage;
      $("fram-restore-status").className = "small muted";
    }
  }

  function syncFramRestoreSourceOptions(backups) {
    state.restoreBackups = backups;
    const select = $("fram-restore-source");
    if (!select) return;
    const prevValue = select.value;
    select.replaceChildren();
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.textContent = "Select a saved backup or load a .bin file…";
    select.appendChild(emptyOpt);

    if (state.restoreUploadedFile) {
      const opt = document.createElement("option");
      opt.value = "uploaded";
      opt.textContent = `Local file: ${state.restoreUploadedFile.name} (${state.restoreUploadedFile.sha256.slice(0, 8)}…)`;
      select.appendChild(opt);
    }
    for (const rec of backups) {
      const opt = document.createElement("option");
      const dateStr = new Date(rec.capturedAt).toISOString().slice(0, 19).replace("T", " ") + " UTC";
      const passLabel = rec.pass2Bytes ? "2-pass" : "1-pass";
      opt.value = `backup:${rec.id}`;
      opt.textContent = `${dateStr} · ${String(rec.sha256 || "").slice(0, 8)}… (${passLabel})`;
      select.appendChild(opt);
    }

    const stillExists = Array.from(select.options).some((opt) => opt.value === prevValue);
    if (stillExists) {
      select.value = prevValue;
    } else {
      select.value = "";
      if (prevValue) {
        state.restoreSourceBytes = null;
        state.restoreSourceLabel = "";
        state.restoreSourceSha = "";
        resetFramRestoreReview("Selected backup was removed. Choose another backup to compare.");
      }
    }
    updateActionControls();
  }

  function applyFramRestoreSourceSelection(value) {
    $("fram-restore-status").textContent = "";
    $("fram-restore-status").className = "small muted";
    if (!value) {
      state.restoreSourceBytes = null;
      state.restoreSourceLabel = "";
      state.restoreSourceSha = "";
      resetFramRestoreReview();
      updateActionControls();
      return;
    }
    if (value === "uploaded" && state.restoreUploadedFile) {
      state.restoreSourceBytes = state.restoreUploadedFile.bytes;
      state.restoreSourceLabel = state.restoreUploadedFile.name;
      state.restoreSourceSha = state.restoreUploadedFile.sha256;
      resetFramRestoreReview("Target backup loaded. Click Read Radio & Compare (Read-Only) to inspect differences.");
      updateActionControls();
      return;
    }
    if (value.startsWith("backup:")) {
      const id = value.slice("backup:".length);
      const rec = state.restoreBackups.find((r) => r.id === id);
      if (rec?.bytes) {
        state.restoreSourceBytes = rec.bytes;
        state.restoreSourceLabel = `saved backup ${String(rec.sha256 || "").slice(0, 8)}`;
        state.restoreSourceSha = rec.sha256 || "";
        $("fram-restore-file-status").textContent = "";
        $("fram-restore-file-status").className = "small muted";
        resetFramRestoreReview("Target backup selected. Click Read Radio & Compare (Read-Only) to inspect differences.");
        updateActionControls();
        return;
      }
    }
    state.restoreSourceBytes = null;
    state.restoreSourceLabel = "";
    state.restoreSourceSha = "";
    resetFramRestoreReview();
    updateActionControls();
  }

  async function handleFramRestoreFile(file) {
    if (!file) return;
    const statusEl = $("fram-restore-file-status");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await verifyFramDump(bytes);
      state.restoreUploadedFile = {
        name: file.name,
        bytes,
        sha256: info.sha256,
      };
      syncFramRestoreSourceOptions(state.restoreBackups);
      $("fram-restore-source").value = "uploaded";
      applyFramRestoreSourceSelection("uploaded");
      statusEl.textContent = `Verified ${file.name} (${FRAM_SIZE.toLocaleString()} B · SHA-256 ${info.sha256.slice(0, 16)}…).`;
      statusEl.className = "small flash-ok-text";
    } catch (err) {
      statusEl.textContent = `Invalid FRAM backup file: ${err.message || err}`;
      statusEl.className = "small flash-err-text";
    }
  }

  let restorePlanSeq = 0;
  async function recomputeFramRestorePlan() {
    const seq = ++restorePlanSeq;
    const confirmBox = $("fram-restore-confirm-box");
    const summaryEl = $("fram-restore-plan-summary");
    $("chk-fram-restore-confirm").checked = false;

    if (!state.restoreLiveBytes || !state.restoreSourceBytes || !state.restoreDiff?.unitFingerprint?.matches) {
      state.restorePlan = null;
      confirmBox.classList.add("hidden");
      summaryEl.textContent = "";
      updateActionControls();
      return;
    }

    try {
      const plan = await planFramRestore(state.restoreLiveBytes, state.restoreSourceBytes, {
        regions: state.restoreSelectedRegions,
        preserveCatSettings: state.restorePreserveCat,
      });
      if (seq !== restorePlanSeq) return;
      state.restorePlan = plan;
      confirmBox.classList.remove("hidden");
      if (plan.steps.length === 0) {
        summaryEl.textContent = "0 SPW write pairs planned — selected regions already match the connected radio.";
        summaryEl.className = "small muted";
      } else {
        const catNote = plan.catSettingsWillChange
          ? " CAT settings (05-06/05-07/05-08) will change after reboot — reconnect at the restored baud rate if 05-06 differs."
          : " Current CAT settings (05-06/05-07/05-08) will stay unchanged.";
        summaryEl.textContent =
          `Plan ready: ${plan.steps.length.toLocaleString()} SPW write pair(s) across ` +
          `${plan.selectedRegions.length} region(s), followed by independent SPR readback verification. ` +
          `Protected bytes 0x0000..0x014F will not be written.${catNote}`;
        summaryEl.className = plan.catSettingsWillChange ? "small flash-warn-text" : "small";
      }
    } catch (err) {
      if (seq !== restorePlanSeq) return;
      state.restorePlan = null;
      confirmBox.classList.add("hidden");
      $("fram-restore-status").textContent = `Could not build restore plan: ${err.message || err}`;
      $("fram-restore-status").className = "small flash-err-text";
    }
    updateActionControls();
  }

  function renderFramRestoreReview() {
    const diff = state.restoreDiff;
    if (!diff) return;
    $("fram-restore-review").classList.remove("hidden");

    const fpEl = $("fram-restore-fingerprint");
    const liveShort = state.restoreLiveSha.slice(0, 12);
    const targetShort = state.restoreSourceSha.slice(0, 12);
    if (diff.unitFingerprint.matches) {
      fpEl.textContent =
        `✓ Unit fingerprint matches connected radio (jumpers 0x0006..0x0007 and factory alignment 0x000A..0x0137 identical). ` +
        `Live ${liveShort}… vs backup ${targetShort}…. Protected 0x0000..0x014F is hard-excluded.`;
      fpEl.className = "flash-restore-summary small flash-ok-text";
    } else {
      const reasons = [];
      if (!diff.unitFingerprint.jumperMatches) reasons.push("jumpers 0x0006..0x0007");
      if (!diff.unitFingerprint.alignmentMatches) reasons.push("factory alignment 0x000A..0x0137");
      fpEl.textContent =
        `✕ Unit fingerprint mismatch (${reasons.join(" and ")} differ from the connected radio). ` +
        `Restore is blocked so another radio’s backup cannot be applied here.`;
      fpEl.className = "flash-restore-summary small flash-err-text";
    }

    const regionsEl = $("fram-restore-regions");
    regionsEl.replaceChildren();
    for (const region of FRAM_REGIONS) {
      if (!region.restorable) continue;
      const stats = diff.regions.find((r) => r.id === region.id);
      const changedBytes = stats?.changedBytes || 0;
      const changedPairs = stats?.changedPairs || 0;

      const label = document.createElement("label");
      label.className = "flash-restore-region-item small";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.regionId = region.id;
      checkbox.dataset.changedBytes = String(changedBytes);
      checkbox.checked = state.restoreSelectedRegions.includes(region.id);
      checkbox.disabled = !diff.unitFingerprint.matches || changedBytes === 0;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          if (!state.restoreSelectedRegions.includes(region.id)) {
            state.restoreSelectedRegions.push(region.id);
          }
        } else {
          state.restoreSelectedRegions = state.restoreSelectedRegions.filter((id) => id !== region.id);
        }
        void recomputeFramRestorePlan();
      });

      const textWrap = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = region.label;
      const rangeCode = document.createElement("code");
      rangeCode.textContent = `${hex4(region.start)}..${hex4(region.end - 1)}`;
      const countSpan = document.createElement("span");
      countSpan.className = changedBytes > 0 ? "flash-warn-text" : "muted";
      countSpan.textContent =
        changedBytes > 0
          ? `${changedBytes.toLocaleString()} B (${changedPairs.toLocaleString()} pair${changedPairs === 1 ? "" : "s"}) differ`
          : "No differences";
      textWrap.append(
        title,
        document.createTextNode(" "),
        rangeCode,
        document.createTextNode(" · "),
        countSpan,
      );
      label.append(checkbox, textWrap);
      regionsEl.appendChild(label);
    }

    const catNoteEl = $("fram-restore-cat-note");
    if (diff.catSettings.anyChanged) {
      const changedFields = [];
      if (diff.catSettings.rateChanged) changedFields.push("05-06 CAT RATE");
      if (diff.catSettings.totRtsChanged) changedFields.push("05-07/05-08 CAT TOT/RTS");
      catNoteEl.textContent =
        `Backup differs on ${changedFields.join(" and ")}. Keep the box above checked unless you intentionally want to restore those settings.`;
      catNoteEl.classList.remove("hidden");
    } else {
      catNoteEl.textContent = "";
      catNoteEl.classList.add("hidden");
    }
    $("chk-fram-restore-preserve-cat").checked = state.restorePreserveCat;
  }

  async function queryCatAscii(transport, cmd, timeoutMs = 1200) {
    transport.clearInput?.();
    await transport.send(new TextEncoder().encode(cmd));
    return (await transport.readAsciiReply(timeoutMs)) || "";
  }

  async function checkCatIdleForFramRestore(transport) {
    const idReply = await queryCatAscii(transport, "ID;");
    if (idReply !== "ID0650;") {
      throw new Error(`Expected FT-891 ID0650; over CAT, got '${idReply || "(no reply)"}'`);
    }
    const txReply = await queryCatAscii(transport, "TX;");
    if (txReply !== "TX0;") {
      throw new Error(
        `Radio is not idle in RX (TX; returned '${txReply || "(no reply)"}'). Release PTT before restoring FRAM.`
      );
    }
    const aiReply = await queryCatAscii(transport, "AI;");
    if (aiReply !== "AI0;") {
      throw new Error(
        `CAT Auto Information is active (AI; returned '${aiReply || "(no reply)"}'). Close other CAT apps or power-cycle the radio so AI is off.`
      );
    }
  }

  async function runFramRestoreInspect() {
    if (!isLabModeEnabled() || !hasWebSerial) return;
    if (state.activeOp || state.serialBusy || state.framBusy || state.restoreBusy) return;
    if (!catVerified() || !state.restoreSourceBytes) return;

    const statusEl = $("fram-restore-status");
    let transport = null;

    state.serialBusy = true;
    state.restoreBusy = true;
    state.restoreAbort = new AbortController();
    resetFramRestoreReview();
    updateActionControls();

    try {
      await releaseHeldSession("fram-restore-inspect");
      if (!catVerified() || !state.restoreSourceBytes) return;
      const { port, baud } = state.verifiedCat;

      $("btn-fram-restore-cancel").classList.remove("hidden");
      $("fram-restore-progress-wrap").classList.remove("hidden");
      $("fram-restore-progress").value = 0;
      $("fram-restore-progress-label").textContent = "Checking CAT state (ID / TX / AI)…";
      statusEl.textContent = "Reading live FRAM from the connected radio (read-only SPR)…";
      statusEl.className = "small muted";
      void acquireWakeLock();

      transport = new WebSerialCatTransport(port, { stopBits: 2 });
      await transport.open(baud);
      await checkCatIdleForFramRestore(transport);
      const liveBytes = await captureFramPass(transport, {
        passIndex: 1,
        totalPasses: 1,
        signal: state.restoreAbort.signal,
        onProgress: (frac, info) => {
          $("fram-restore-progress").value = frac;
          $("fram-restore-progress-label").textContent =
            `Reading live FRAM · ${Math.round(frac * 100)}% (${hex4(info.addr)})`;
        },
      });
      if (state.restoreAbort.signal.aborted) throw new Error("FRAM comparison cancelled");
      const verified = await verifyFramDump(liveBytes);
      const diff = await diffFramImages(liveBytes, state.restoreSourceBytes);

      state.restoreLiveBytes = liveBytes;
      state.restoreLiveSha = verified.sha256;
      state.restoreLiveCapturedAt = Date.now();
      state.restoreDiff = diff;
      state.restoreSelectedRegions = diff.unitFingerprint.matches
        ? diff.regions.filter((r) => r.restorable && r.changedBytes > 0).map((r) => r.id)
        : [];
      state.restorePreserveCat = $("chk-fram-restore-preserve-cat").checked;

      $("fram-restore-progress-label").textContent = "Comparison complete";
      renderFramRestoreReview();
      await recomputeFramRestorePlan();
      if (!diff.unitFingerprint.matches) {
        statusEl.textContent = "Restore blocked: unit fingerprint does not match the connected radio.";
        statusEl.className = "small flash-err-text";
      } else if (diff.totalRestorableDiffBytes === 0) {
        statusEl.textContent = "Connected radio already matches this backup across all restorable regions (0x0150..0x7FFF).";
        statusEl.className = "small flash-ok-text";
      } else {
        statusEl.textContent =
          `Found ${diff.totalRestorableDiffBytes.toLocaleString()} differing byte(s) in user data. ` +
          `Download the pre-restore snapshot if you don’t already have one, review regions above, then confirm to write.`;
        statusEl.className = "small";
      }
      appendLog(
        `FRAM restore compare: live ${verified.sha256.slice(0, 12)}… vs target ${state.restoreSourceSha.slice(0, 12)}… ` +
          `(${diff.unitFingerprint.matches ? `${diff.totalRestorableDiffBytes} B differ` : "UNIT MISMATCH"})`,
        diff.unitFingerprint.matches ? "ok" : "err",
      );
    } catch (err) {
      const cancelled = state.restoreAbort?.signal.aborted;
      $("fram-restore-progress-label").textContent = cancelled ? "Comparison cancelled" : "Comparison failed";
      statusEl.textContent = cancelled
        ? "Comparison cancelled. No bytes were written."
        : `Comparison stopped: ${err.message || err}`;
      statusEl.className = cancelled ? "small muted" : "small flash-err-text";
      appendLog(`FRAM restore compare error: ${err.message || err}`, "err");
    } finally {
      if (transport) {
        try {
          await transport.close();
        } catch {
          /* ignore close errors */
        }
      }
      void releaseWakeLock();
      state.restoreBusy = false;
      state.serialBusy = false;
      state.restoreAbort = null;
      $("btn-fram-restore-cancel").classList.add("hidden");
      updateActionControls();
    }
  }

  async function runFramRestoreWrite() {
    if (!isLabModeEnabled() || !hasWebSerial) return;
    if (state.activeOp || state.serialBusy || state.framBusy || state.restoreBusy) return;
    if (!catVerified() || !state.restorePlan || state.restorePlan.steps.length === 0) return;
    if (!state.restorePlan.diff.unitFingerprint.matches) return;
    if (!$("chk-fram-restore-confirm").checked) return;

    const plan = state.restorePlan;
    const statusEl = $("fram-restore-status");
    let releaseLock = () => {};
    let transport = null;
    let mayHaveWritten = false;

    state.serialBusy = true;
    state.restoreBusy = true;
    state.restoreWriting = true;
    state.restoreAbort = new AbortController();
    updateActionControls();

    try {
      await releaseHeldSession("fram-restore-write");
      if (!catVerified() || state.restorePlan !== plan) return;
      const { port, baud } = state.verifiedCat;
      if (navigator.locks) {
        releaseLock = await acquireRadioLock();
      }
      if (!catVerified() || state.restorePlan !== plan) return;

      $("btn-fram-restore-cancel").classList.remove("hidden");
      $("fram-restore-progress-wrap").classList.remove("hidden");
      $("fram-restore-progress").value = 0;
      $("fram-restore-progress-label").textContent = "Verifying CAT idle state & unit fingerprint…";
      statusEl.textContent = "Restoring selected user-data pairs over CAT — do not touch front-panel keys or unplug USB…";
      statusEl.className = "small flash-warn-text";
      void acquireWakeLock();

      transport = new WebSerialCatTransport(port, { stopBits: 2 });
      await transport.open(baud);
      await checkCatIdleForFramRestore(transport);

      // Re-verify protected 0x0000..0x014f right before emitting any SPW write.
      const protectedMismatches = await verifyFramRangeOverSpr(
        transport,
        0x0000,
        PROTECTED_END,
        plan.effectiveTarget,
        { signal: state.restoreAbort.signal },
      );
      if (protectedMismatches.length > 0) {
        resetFramRestoreReview();
        throw new Error(
          "Connected radio protected header/alignment (0x0000..0x014F) changed since inspection; aborted before writing any bytes."
        );
      }

      mayHaveWritten = true;
      const result = await executeFramRestore(transport, plan, {
        signal: state.restoreAbort.signal,
        onLog: appendLog,
        onProgress: (frac, info) => {
          $("fram-restore-progress").value = frac;
          const phaseLabel = info.phase === "write" ? "Writing SPW" : "Verifying SPR";
          $("fram-restore-progress-label").textContent =
            `${phaseLabel} ${info.done}/${info.total} · ${Math.round(frac * 100)}% (${hex4(info.addr)})`;
        },
      });

      resetFramRestoreReview();
      $("fram-restore-progress").value = 1;
      $("fram-restore-progress-label").textContent = "Verified — power-cycle radio now";
      statusEl.textContent =
        `Restore verified (${result.writesCompleted.toLocaleString()} SPW pair(s) written, ` +
        `${result.verifiedPairs.toLocaleString()} SPR pair(s) read back; protected 0x0000..0x014F unchanged). ` +
        `Do not touch front-panel keys — power the radio OFF and back ON now so RAM caches reload cleanly.`;
      statusEl.className = "small flash-ok-text";
      playCompletionChime();
    } catch (err) {
      const cancelled = state.restoreAbort?.signal.aborted;
      if (mayHaveWritten) {
        resetFramRestoreReview();
      }
      $("fram-restore-progress-label").textContent = cancelled ? "Restore cancelled" : "Restore stopped";
      statusEl.textContent = mayHaveWritten
        ? `Restore stopped: ${err.message || err}. ` +
          `Do not transmit until settings are verified or reset via Menu 17-01 ALL. Re-read the radio before attempting another restore.`
        : `Restore stopped: ${err.message || err}.`;
      statusEl.className = "small flash-err-text";
      appendLog(`FRAM restore write error: ${err.message || err}`, "err");
    } finally {
      if (transport) {
        try {
          await transport.close();
        } catch {
          /* ignore close errors */
        }
      }
      releaseLock();
      void releaseWakeLock();
      state.restoreWriting = false;
      state.restoreBusy = false;
      state.serialBusy = false;
      state.restoreAbort = null;
      $("btn-fram-restore-cancel").classList.add("hidden");
      updateActionControls();
    }
  }

  // ── Serial Port & Flashing Execution ───────────────────────────────────────

  function renderSerialOpenError() {
    const box = $("serial-open-error");
    const info = state.serialOpenError;
    const show = Boolean(info && !state.activeOp);
    box.classList.toggle("hidden", !show);
    if (!show) return;
    $("serial-open-error-heading").textContent = info.headline;
    const tipsEl = $("serial-open-error-tips");
    tipsEl.replaceChildren(
      ...(info.tips || []).map((tip) => {
        const li = document.createElement("li");
        li.textContent = tip;
        return li;
      })
    );
    $("serial-open-error-detail").textContent = info.detail ? `Browser detail: ${info.detail}` : "";
  }

  function renderPortStatus() {
    const el = $("port-status");
    if (!state.port) {
      if (state.sessionDisconnected && hasSessionRadioData(state)) {
        el.textContent =
          "USB disconnected — your detected radio versions and completed board progress are preserved. Reconnect USB and select the Enhanced port to continue.";
        el.className = "small flash-warn-text";
      } else {
        el.textContent = "Connect the radio’s Enhanced USB CAT port (CP210x), then select it.";
        el.className = "small muted";
      }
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

  function renderNewerRadioStickyBanner() {
    const banner = $("newer-radio-sticky-banner");
    const notice = readNewerRadioNotice();
    const hasCurrentSessionVersions = Boolean(
      state.radioVersions?.ver?.main || state.radioVersions?.ver?.panel || state.radioVersions?.ver?.dsp
    );
    const show = Boolean(notice && !hasCurrentSessionVersions);
    banner.classList.toggle("hidden", !show);
    if (show) {
      const list = notice.newerBoards
        .map((b) => `${b.board.toUpperCase()} V${b.installedVersion}`)
        .join(", ");
      $("newer-radio-sticky-msg").textContent =
        `Note: this browser previously connected to an FT-891 with newer factory firmware (${list}). ` +
        "Standard MAIN + PANEL Open Firmware works normally and leaves newer factory boards untouched — " +
        "run Step 2 Connect & Verify in normal mode so the installer detects your board versions and skips them automatically.";
    }
    $("btn-dismiss-newer-radio").disabled = Boolean(state.activeOp);
  }

  function renderUncertainWriteBanner() {
    const rec = readUncertainWrite();
    const banner = $("uncertain-write-banner");
    const inlineStop = $("uncertain-write-inline-stop");
    $("btn-dismiss-uncertain").dataset.record = JSON.stringify(rec);
    if (state.activeOp && !state.activeOp.dryRun) {
      const msg =
        `LIVE WRITE IN PROGRESS to ${state.activeOp.target.toUpperCase()} ` +
        `(${String(state.activeOp.sha256 || "").slice(0, 16)}…) — DO NOT unplug USB, move rear PGM switch, or turn off power.`;
      $("uncertain-write-msg").textContent = msg;
      banner.classList.remove("hidden");
      $("btn-dismiss-uncertain").classList.add("hidden");
      $("inline-stop-message").textContent = msg;
      inlineStop.classList.remove("hidden");
      return;
    }
    if (!rec) {
      banner.classList.add("hidden");
      inlineStop.classList.add("hidden");
      return;
    }
    const when = rec.startedAt ? new Date(rec.startedAt).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "an earlier session";
    const msg =
      `UNCERTAIN WRITE WARNING: A live write to ${String(rec.target || "board").toUpperCase()} ` +
      `(${String(rec.sha256 || "").slice(0, 16)}…) started at ${when} did not report clean completion` +
      ". STOP. Leave power and USB connected. Do not reset, move PGM or retry while a write may be active.";
    $("uncertain-write-msg").textContent = msg;
    $("btn-dismiss-uncertain").classList.remove("hidden");
    banner.classList.remove("hidden");
    $("inline-stop-message").textContent = msg;
    inlineStop.classList.remove("hidden");
  }

  function engineAssets() {
    return { pageRef: $("panel-verification")?.dataset.ref,
      moduleRef: new URL(import.meta.url).searchParams.get("ref"), meta: state.vendorMeta };
  }

  // Separate from executeFlash: no image, confirmation, completion badge or next board.
  async function executePanelMap() {
    const port = state.port;
    if (!port || state.target !== "panel" || state.bootAttempted ||
        state.activeOp || state.busy || state.serialBusy || state.returningToNormal || readUncertainWrite()) return;
    await releaseHeldSession("panel-map");
    state.bootAttempted = true;
    state.activeOp = Object.freeze({ target: "panel", dryRun: true, mapOnly: true });
    state.serialBusy = true;
    state.lastDiagnostics = null;
    state.serialOpenError = null;
    state.writeIntent = null;
    renderFlashingPlan();
    setProgress(null, "Checking PANEL map…");
    let passed = false;
    let serialOpenErr = null;
    try {
      const engine = await loadFlasherEngine();
      requirePanelEngine(engine, engineAssets());
      await withWriteLock(async () => {
        if (state.port !== port || state.target !== "panel" || localStorage.getItem(UNCERTAIN_WRITE_STORAGE_KEY) !== null)
          throw new Error("Port changed or recovery pending. No commands sent.");
        const transport = wrapTransportOpenWithRetry(new engine.WebSerialTransport(port), port, {
          shouldAbort: () => state.port !== port,
          onRetry: () =>
            appendLog("Serial port open failed before any commands were sent — closing stale handle and retrying once…", "dim"),
          onOpenError: (err) => { serialOpenErr = err; },
        });
        try {
          const report = await engine.inspectPanelMap(transport, { ui: buildSafeFlashUi(appendLog, null, data => {
            state.lastDiagnostics = { ...data, engineRef: FLASH_891_ENGINE_REF, catalogRef: FLASH_891_PATCHES_REF,
              engineSha256: state.vendorMeta.files_sha256?.["flash.js"] };
          }) });
          if (state.port !== port || report?.outcome !== "inquiries-complete" || !report.mapValidated)
            throw new Error("PANEL map not confirmed.");
        } finally {
          await transport.close();
        }
      });
      passed = state.port === port;
    } catch (err) {
      const openErr = serialOpenErr || (isSerialOpenError(err) ? err : null);
      if (openErr) {
        const formatted = formatSerialOpenError(openErr, { target: "panel" });
        state.serialOpenError = { ...formatted, target: "panel" };
        for (const line of formatted.logLines) appendLog(line, "err");
      } else {
        appendLog(`Map check stopped: ${err.message}`, "err");
      }
    } finally {
      state.mapStopped = true;
      state.activeOp = null;
      state.serialBusy = false;
      renderUncertainWriteBanner();
      renderFlashingPlan();
      setProgress(0, passed ? "PANEL map checked · no write" : "PANEL inquiry stopped");
      const stop = $("panel-map-stop");
      stop.textContent = panelMapSummary(state.lastDiagnostics, passed);
      stop.classList.remove("hidden");
      stop.focus();
    }
  }

  async function executeFlash() {
    if (state.mapStopped) return;
    const inputs = flashInputs();
    if (inputs.downgradeBlocked || inputs.dspBudgetExceeded || inputs.selectionBlocked || inputs.unneededBlocked) return;
    if (resolveFlashButtonState(inputs).disabled) return;
    const { target, dryRun, verifiedPort, sessionVerified, skipCat, labMode, stickyNewerDspVersion, boardVersionInspected, boardVersionConfirmed, forceStockReinstall } = inputs;
    const effectiveVerified = Boolean(verifiedPort || sessionVerified);
    if (dryRun && !supportsDryRun(target)) return;
    if (!dryRun && target === "dsp" && Boolean(stickyNewerDspVersion) && !labMode && (!effectiveVerified || !boardVersionInspected)) return;
    if (!dryRun && !boardVersionInspected && !boardVersionConfirmed) return;
    const currentTarget = writeTarget();
    const intent = state.writeIntent;
    let readback = !dryRun && target === "main";
    const livePanel = target === "panel" && !dryRun;
    const board = state.prepared?.boards?.[target] || null;
    const requiredBoards = currentFlashingPlan().requiredBoards;

    const reusableHeld = canReuseHeldSession(state.heldSession, currentTarget) ? state.heldSession : null;
    if (!reusableHeld && state.heldSession) {
      await releaseHeldSession("replaced", { silent: true });
    }

    state.bootAttempted = true;
    // Snapshot immutable transfer payload, port, and detected board version
    // before any async work or board invalidation begins.
    const portSnapshot = state.port;
    const rawInstalledVersion = String(state.radioVersions?.ver?.[target] || "").trim();
    const installedVersionSnapshot = /^\d{2}-\d{2}$/.test(rawInstalledVersion) ? rawInstalledVersion : "";
    const boardSnapshot = board
      ? { bytes: new Uint8Array(board.bytes), sha256: board.sha256, modified: Boolean(board.modified),
        buildVersionCode: board.embeddedBuildVersion?.verCodeText, buildDate: state.prepared?.buildDate }
      : null;
    const expected = boardSnapshot ? formatExpectedDigest(target, boardSnapshot.sha256) : "";
    const activeOp = Object.freeze({
      target,
      dryRun,
      port: portSnapshot,
      sha256: boardSnapshot?.sha256 || "",
      modified: Boolean(boardSnapshot?.modified),
      startedAt: Date.now(),
    });

    // Hide and disarm both choices immediately. Retain the intent only for
    // the final check under the lock, never for another attempt.
    state.busy = true;
    state.serialBusy = true;
    state.activeOp = activeOp;
    state.serialOpenError = null;
    state.lastCompletedBoard = "";
    state.lastCompletedKind = "";
    const required = requiredBoards.includes(target);
    state.lastDiagnostics = null;
    void acquireWakeLock();
    renderFlashingPlan();
    renderUncertainWriteBanner();
    const progress = trackFlashProgress(target, setProgress);
    setProgress(null, flashProgress(target, "connect").label);
    if (dryRun) $("flash-run-bar").scrollIntoView({ block: "center", behavior: "instant" });
    else $("uncertain-write-inline-stop").scrollIntoView({ block: "start", behavior: "instant" });

    if (!dryRun) {
      appendLog(
        verifiedPort
          ? "Normal-mode CAT verified."
          : sessionVerified
            ? "Using radio versions verified over CAT earlier in this session."
            : "Normal-mode CAT explicitly skipped for this attempt."
      );
      if (!boardVersionInspected && boardVersionConfirmed) {
        appendLog(`${target.toUpperCase()} installed version explicitly confirmed by operator (CAT version not read).`, "dim");
      }
    }
    let transport = null;
    let heldLockRelease = null;
    let claimedSession = null;
    let serialOpenErr = null;
    const openRetryOpts = {
      shouldAbort: () => state.port !== portSnapshot || state.activeOp !== activeOp,
      onRetry: () =>
        appendLog("Serial port open failed before any commands were sent — closing stale handle and retrying once…", "dim"),
      onOpenError: (err) => { serialOpenErr = err; },
    };
    try {
      const engine = await loadFlasherEngine();
      const writeBoard = selectFlashWriter(engine, { target, dryRun, requiredBoards }, engineAssets());
      const useHeldRecheck = Boolean(reusableHeld && target === "main" && dryRun);
      const useHeldContinue = Boolean(reusableHeld && target === "main" && !dryRun);
      const useOpenMainSession = Boolean(!reusableHeld && target === "main" && dryRun && typeof engine.openMainSession === "function");

      appendLog(
        `=== ${target.toUpperCase()} ${dryRun ? (useHeldRecheck ? "DRY RUN (RECHECK)" : "DRY RUN") : (useHeldContinue ? "ERASE & FLASH (OPEN SESSION)" : "ERASE & FLASH")}${readback ? " + READBACK" : ""} ===`
      );
      if (expected) {
        appendLog(`Expected digest: ${expected}`, "dim");
      }
      // The engine's last log line describes power-off before transport.close().
      // Show our board transition only after cleanup and confirmed success.
      const ui = buildSafeFlashUi((message, level) => {
        if (livePanel && /^(PANEL programmed|Firmware written successfully)/.test(message)) return;
        if (!message.startsWith("Power OFF")) appendLog(message, level);
      }, progress.progress, report => {
        // The pinned engine builds this from explicit protocol fields only.
        // No console text, port identity, backup data or raw responses.
        const digest = state.vendorMeta?.files_sha256?.["flash.js"];
        state.lastDiagnostics = { ...report, normalModeCatVerified: verifiedPort, normalModeCatSkipped: skipCat,
          engineRef: FLASH_891_ENGINE_REF, catalogRef: FLASH_891_PATCHES_REF,
          engineSha256: /^[a-f0-9]{64}$/.test(digest) ? digest : undefined };
      });
      const record = {
        target,
        dryRun,
        resumedSession: useHeldRecheck || useHeldContinue,
        sha256: activeOp.sha256,
        startedAt: activeOp.startedAt,
        id: crypto.randomUUID(),
      };
      const assertAuthorized = () => {
        // Recheck after both module loading and lock acquisition. An event
        // can invalidate the choice even if the same inputs are restored.
        const liveStep = currentFlashingPlan().steps.find((s) => s.board === target);
        const forcedStockAllowed = Boolean(
          forceStockReinstall &&
          state.mode === "stock" &&
          liveStep?.canForceStockReinstall &&
          state.forceStockReinstallBoard === target
        );
        if (liveStep?.downgradeBlocked || liveStep?.dspBudgetExceeded || liveStep?.selectionBlocked || (liveStep?.unneededBlocked && !forcedStockAllowed)) {
          throw new Error(liveStep.reason || `Flashing blocked for ${target.toUpperCase()}. No commands sent.`);
        }
        const labNow = isLabModeEnabled();
        const versionInspectedNow = Boolean(liveStep?.versionInspected);
        const stickyNewerDspNow =
          target === "dsp" && !versionInspectedNow ? String(readNewerRadioNotice()?.boards?.dsp || "") : "";
        const dspStickyOk = target !== "dsp" || !stickyNewerDspNow || labNow || (effectiveVerified && versionInspectedNow);
        const versionOk = versionInspectedNow || Boolean(intent?.boardVersionConfirmed);
        const authorized = dryRun || (intent?.confirmed && dspStickyOk && versionOk && intent === state.writeIntent &&
          matchesWriteIntent(intent, writeTarget()));
        const currentDry = supportsDryRun(target) && $("chk-dry-run").checked;
        if (!authorized || state.port !== portSnapshot || portSnapshot.connected === false ||
            currentDry !== dryRun || state.target !== target) {
          throw new Error("Port, CAT check or image changed. No commands sent.");
        }
        state.writeIntent = null;
      };

      // Snapshot verified radio versions & board progress before any live write
      // invalidates them so a safe pre-write syncFailure can restore them cleanly.
      const prevRadioVersions = state.radioVersions;
      const prevBoardWriteStatus = state.boardWriteStatus[target];
      const prevPreFlashUpgradeContext = state.preFlashUpgradeContext;
      let syncFailure = "";
      if (useHeldRecheck) {
        // Suspend the idle timeout while the recheck is in flight; refresh it on success.
        if (reusableHeld.timerId) {
          clearTimeout(reusableHeld.timerId);
          reusableHeld.timerId = null;
        }
        assertAuthorized();
        syncFailure = await runGuardedFlash(reusableHeld.transport, record, async connection => {
          state.boardDryRunStatus[target] = null;
          renderFlashingPlan();
          await reusableHeld.session.recheck({
            target: "main",
            firmware: boardSnapshot?.bytes,
            expected,
            ui,
            wrapTransport: () => connection,
          });
        }, null, progress);
        if (syncFailure || !reusableHeld.session.active) {
          await releaseHeldSession("recheck-failed", { silent: true });
        } else {
          refreshHeldSessionTimer(reusableHeld);
        }
      } else if (useHeldContinue) {
        // Claim ownership of the held session and its radio lock before starting.
        state.heldSession = null;
        if (reusableHeld.timerId) clearTimeout(reusableHeld.timerId);
        try { reusableHeld.unsub?.(); } catch { /* ignore */ }
        claimedSession = reusableHeld.session;
        heldLockRelease = reusableHeld.releaseLock;
        assertAuthorized();
        syncFailure = await runGuardedFlash(reusableHeld.transport, record, async connection => {
          state.boardWriteStatus[target] = null;
          if (target === "main") {
            state.preFlashUpgradeContext = capturePreFlashUpgradeContext(
              state.radioVersions,
              state.selectedBackup,
              state.preFlashUpgradeContext
            );
            void closeUpgradeRadio();
            resetUpgradeState();
          }
          state.radioVersions = invalidateRadioVersionsForBoard(state.radioVersions, target);
          renderRadioSnapshotBar();
          state.boardDryRunStatus[target] = null;
          renderFlashingPlan();
          await claimedSession.continueWrite({
            target: "main",
            firmware: boardSnapshot?.bytes,
            expected,
            readback: true,
            ui,
            wrapTransport: () => connection,
          });
        }, null, progress);
      } else if (useOpenMainSession) {
        heldLockRelease = navigator.locks ? await acquireRadioLock() : () => {};
        assertAuthorized();
        transport = wrapTransportOpenWithRetry(new engine.WebSerialTransport(activeOp.port), portSnapshot, openRetryOpts);
        let openedSession = null;
        syncFailure = await runGuardedFlash(transport, record, async connection => {
          state.boardDryRunStatus[target] = null;
          renderFlashingPlan();
          openedSession = await engine.openMainSession(transport, {
            target: "main",
            firmware: boardSnapshot?.bytes,
            expected,
            dryRun: true,
            ui,
            wrapTransport: () => connection,
          });
        }, null, progress);
        if (!syncFailure && openedSession?.active) {
          installHeldSession({
            session: openedSession,
            transport,
            port: portSnapshot,
            sha256: activeOp.sha256,
            verifiedPort,
            baud: currentTarget.baud,
            releaseLock: heldLockRelease,
          });
          transport = null;
          heldLockRelease = null;
        }
      } else {
        transport = wrapTransportOpenWithRetry(new engine.WebSerialTransport(activeOp.port), portSnapshot, openRetryOpts);
        const writer = async connection => {
          if (!dryRun) {
            state.boardWriteStatus[target] = null;
            if (target === "main") {
              state.preFlashUpgradeContext = capturePreFlashUpgradeContext(
                state.radioVersions,
                state.selectedBackup,
                state.preFlashUpgradeContext
              );
              void closeUpgradeRadio();
              resetUpgradeState();
            }
            state.radioVersions = invalidateRadioVersionsForBoard(state.radioVersions, target);
            renderRadioSnapshotBar();
          }
          state.boardDryRunStatus[target] = null;
          renderFlashingPlan();
          const options = {
            target,
            firmware: boardSnapshot?.bytes,
            expected,
            dryRun,
            ui,
            ...(installedVersionSnapshot ? { installedVersion: installedVersionSnapshot } : {}),
          };
          if (!livePanel) return writeBoard(connection, { ...options, readback });
          const current = () => checkPanelSession(state, activeOp, record, readUncertainWrite());
          const guarded = {
            ...connection,
            open(baud) { current(); return connection.open(baud); },
            reopen(baud) { current(); return connection.reopen(baud); },
            send(bytes) { current(); return connection.send(bytes); },
          };
          const panelOptions = panelWriteOptions(options);
          const report = await writeBoard(guarded, panelOptions);
          try {
            readback = panelWriteResult(report, panelOptions.verification, boardSnapshot);
            await transport.closeChecked();
            transport = null;
            current();
          } catch (err) {
            if (state.lastDiagnostics) Object.assign(state.lastDiagnostics, { outcome: "stopped", phase: "settlement" });
            throw err;
          }
        };
        const run = () => {
          assertAuthorized();
          return runGuardedFlash(transport, record, writer, null, progress);
        };
        syncFailure = await (dryRun && !navigator.locks ? run() : withWriteLock(run));
      }

      if (syncFailure) {
        if (!dryRun) {
          state.radioVersions = prevRadioVersions;
          state.boardWriteStatus[target] = prevBoardWriteStatus;
          state.preFlashUpgradeContext = prevPreFlashUpgradeContext;
          renderRadioSnapshotBar();
          renderFlashingPlan();
        }
        $("chk-dry-run").checked = true;
        if (serialOpenErr) {
          const formatted = formatSerialOpenError(serialOpenErr, { target });
          state.serialOpenError = { ...formatted, target };
          state.failedSyncTarget = "";
          setProgress(0, "Could not open serial port · no write");
          for (const line of formatted.logLines) appendLog(line, "err");
        } else {
          state.failedSyncTarget = state.lastDiagnostics?.phase === "relay-policy" ? "" : target;
          setProgress(0, "Connection failed · no write");
          appendLog(`ERROR — ${syncFailure} No erase or write command was sent.`, "err");
        }
        return;
      }
      if (!dryRun) {
        state.radioVersions = recordBoardWriteSuccess(state.radioVersions, target, {
          modified: Boolean(boardSnapshot?.modified),
        });
        state.forceStockReinstallBoard = "";
        renderRadioSnapshotBar();
        $("chk-dry-run").checked = true;
        state.manualTargetOverride = true;
        state.boardWriteStatus[target] = {
          status: "flashed", required, readback,
          sha256: boardSnapshot?.sha256 || "",
        };
      } else {
        state.boardDryRunStatus[target] = {
          status: "dry-run",
          sha256: boardSnapshot?.sha256 || "",
        };
      }
      state.lastCompletedBoard = target;
      state.lastCompletedKind = dryRun ? "dry-run" : "flashed";
      setProgress(dryRun ? 0 : 1, dryRun
        ? (state.heldSession ? "Dry run passed · ready to flash MAIN" : "Dry run passed · no write")
        : target === "panel" ? (readback ? "PANEL checksum and readback matched" : "PANEL programmed · checksum matched") : "Complete");
      if (livePanel) appendLog(readback ? "PANEL map, checksum and all 393,216 bytes matched."
        : "PANEL checksum matched. No erase map or byte readback.", "ok");
      appendLog(dryRun
        ? (state.heldSession ? "DRY RUN HANDSHAKE PASSED — MAIN ready for live flash (no firmware written)." : "DRY RUN HANDSHAKE PASSED (no firmware written).")
        : "DONE.", "ok");
      if (!dryRun) {
        try {
          saveLastFlashedState(target, boardSnapshot);
          syncBuildReportContext();
          playCompletionChime();
        } catch {
          /* post-write UI helpers must never override a completed flash */
        }
      }
    } catch (err) {
      if (state.heldSession && target === "main" && dryRun) {
        await releaseHeldSession("recheck-failed", { silent: true });
      }
      $("chk-dry-run").checked = true;
      const uncertain = Boolean(readUncertainWrite());
      const openErr = serialOpenErr || (!uncertain && isSerialOpenError(err) ? err : null);
      if (openErr) {
        const formatted = formatSerialOpenError(openErr, { target });
        state.serialOpenError = { ...formatted, target };
        setProgress(0, "Could not open serial port · no write");
        for (const line of formatted.logLines) appendLog(line, "err");
      } else {
        setProgress(0, uncertain ? "Stopped · write uncertain" : "Connection failed");
        appendLog(`ERROR — ${err.message || err}`, "err");
      }
    } finally {
      if (claimedSession) {
        try { await claimedSession.close("completed"); } catch { /* ignore */ }
      }
      if (transport) {
        try {
          await transport.close();
        } catch {
          /* ignore */
        }
      }
      if (heldLockRelease) {
        try { heldLockRelease(); } catch { /* ignore */ }
      }
      state.writeIntent = null;
      state.activeOp = null;
      state.busy = false;
      state.serialBusy = false;
      void releaseWakeLock();
      syncBuildReportContext();
      renderUncertainWriteBanner();
      renderPreparedArtifact();
      if (!$("flash-result").classList.contains("hidden")) {
        $("flash-result").focus({ preventScroll: true });
        $("flash-result").scrollIntoView({ block: "start", behavior: "instant" });
      } else if (state.serialOpenError) {
        $("serial-open-error").focus({ preventScroll: true });
        $("serial-open-error").scrollIntoView({ block: "start" });
      } else if (state.failedSyncTarget) {
        $("sync-failure").focus({ preventScroll: true });
        $("sync-failure").scrollIntoView({ block: "start" });
      } else if (!$("dry-next").classList.contains("hidden") && dryRun) {
        $("dry-next").focus({ preventScroll: true });
        $("dry-next").scrollIntoView({ block: "center", behavior: "smooth" });
      }
    }
  }

  // ── Event Wiring ───────────────────────────────────────────────────────────

  if (!hasWebSerial) {
    $("webserial-notice").classList.remove("hidden");
    $("cat-verification").textContent = "Use a browser with Web Serial to verify the radio and back up settings.";
    $("btn-select-port").disabled = true;
    $("btn-fram-capture").disabled = true;
    $("btn-fram-change-port").disabled = true;
  }

  for (const id of ["setup-verify", "live-verify"]) {
    $(id).addEventListener("click", () => {
      const verify = $("btn-fram-verify");
      verify.focus({ preventScroll: true });
      verify.scrollIntoView({ block: "center" });
    });
  }
  $("btn-fram-verify").addEventListener("click", verifyBackupPort);
  $("btn-reset-session").addEventListener("click", resetRadioSession);
  $("btn-reselect-port-error").addEventListener("click", pickNewPort);
  if (hasWebSerial) {
    navigator.serial.addEventListener("disconnect", (event) => {
      if (event.target !== state.port) return;
      setSelectedPort(null, { reason: "disconnect" });
    });
  }
  $("fram-baud").addEventListener("change", () => resetCat());
  function resetUpgradeState() {
    state.upgradePlan = null;
    state.upgradeLiveButtons = null;
    state.upgradeMenuBusDefaultMask = null;
    state.upgradeSelectedMenus = new Set();
    state.upgradeSelectedBundles = new Set();
    state.upgradeSelectedOverrides = new Set();
    state.upgradeMenuStatuses = {};
    state.upgradeBundleStatuses = {};
    state.upgradeAppliedCount = 0;
    state.upgradeVerifiedCode = "";
    state.upgradeStatusText = "";
    state.upgradeErrorText = "";
  }

  async function closeUpgradeRadio() {
    const active = state.upgradeRadio;
    state.upgradeRadio = null;
    if (!active) return;
    try {
      await active.close();
    } catch {
      /* ignore close errors */
    }
  }

  function scrollToVerifySetup({ pulse = true } = {}) {
    const card = $("verify-setup-card");
    if (!card) return;
    card.scrollIntoView?.({ behavior: "smooth", block: "start" });
    card.focus?.({ preventScroll: true });
    if (pulse) {
      card.classList.remove("flash-section-pulse");
      void card.offsetWidth;
      card.classList.add("flash-section-pulse");
    }
  }

  function renderUpgradePanel() {
    const card = $("verify-setup-card");
    const panel = $("result-upgrade-panel");
    if (!panel) return;
    panel.classList.remove("hidden");

    const planForState = state.lastPlan || currentFlashingPlan();
    const completedResult = flashResult(state, planForState.requiredBoards, readUncertainWrite());
    const allBoardsFlashed = Boolean(completedResult?.allDone);
    const isStock = state.mode === "stock";
    const isVerified = Boolean(state.upgradeVerifiedCode);

    if (card) {
      card.classList.toggle("is-active-next", allBoardsFlashed && !isVerified);
      card.classList.toggle("is-verified", isVerified);
    }

    const statusBadge = $("verify-setup-status-badge");
    const leadEl = $("verify-setup-lead");
    const titleEl = $("result-upgrade-title");
    const badgeEl = $("result-upgrade-verified-badge");
    const introEl = $("result-upgrade-intro");
    const presetsLink = $("result-upgrade-presets-link");
    const completeLinksEl = $("result-complete-links");
    const preset = activePresetMeta();
    const presetLabel = preset?.shortLabel || "Recommended";

    if (presetsLink) presetsLink.href = presetsReturnHref();
    if (statusBadge) {
      statusBadge.classList.toggle("hidden", isVerified);
      if (allBoardsFlashed) {
        statusBadge.textContent = "Next step";
        statusBadge.className = "fw-pill ok";
      } else if (isStock) {
        statusBadge.textContent = "Stock restore";
        statusBadge.className = "fw-pill";
      } else {
        statusBadge.textContent = "After flashing";
        statusBadge.className = "fw-pill";
      }
    }
    if (leadEl) {
      if (isVerified) {
        leadEl.textContent = state.upgradeAppliedCount > 0
          ? "Firmware verified and quick setup settings applied over Enhanced USB CAT."
          : "Firmware verified over Enhanced USB CAT.";
      } else if (allBoardsFlashed) {
        leadEl.textContent =
          "All required boards are flashed — follow the return-to-normal checklist below, then verify your firmware over Enhanced USB CAT or Menu 18-01.";
      } else if (isStock) {
        leadEl.textContent =
          "Already restored stock firmware, or coming back after a restart? Flip PGM back RIGHT, power on in normal mode, and verify stock versions below — or finish Step 3 above first.";
      } else {
        leadEl.textContent =
          "Already flashed your radio, or coming back after a restart? Flip PGM back RIGHT, power on in normal mode, and click Verify & Check Settings below to confirm your build code (VS;) and run optional Quick Setup — or finish Step 3 above first.";
      }
    }

    if (titleEl) {
      if (isStock) {
        titleEl.textContent = "Verify Stock Firmware over USB CAT";
      } else {
        titleEl.textContent = state.upgradePlan
          ? describeQuickSetupHeading(state.upgradePlan.mode, presetLabel, "flash")
          : "Verify & Quick Setup over USB CAT";
      }
    }
    if (badgeEl) {
      badgeEl.textContent = state.upgradeVerifiedCode ? `Verified: ${state.upgradeVerifiedCode}` : "";
      badgeEl.classList.toggle("hidden", !state.upgradeVerifiedCode);
    }
    if (introEl) {
      if (isStock) {
        introEl.textContent =
          "After flipping PGM back to RIGHT and powering on in normal mode, connect over Enhanced USB CAT to confirm your radio reports stock Yaesu firmware versions (and no custom VS; build code).";
      } else if (state.upgradePlan?.mode === "fresh") {
        introEl.textContent = `Your radio is running FT-891 Open Firmware. Review and apply the ${presetLabel} quick setup below in one click — or skip to keep firmware defaults as-is.`;
      } else if (state.upgradePlan?.mode === "upgrade") {
        introEl.textContent = "Upgraded cleanly. Your existing customizations were kept intact — review only what is migrating or newly available in this build.";
      } else {
        const flashedMods = state.prepared?.boards?.main?.appliedPatches?.length
          ? state.prepared.boards.main.appliedPatches
          : state.selectedIds;
        introEl.textContent = describePostFlashUpgradeIntro(flashedMods);
      }
    }

    const canUsb = Boolean(globalThis.navigator?.serial && globalThis.navigator?.locks);
    const checkBtn = $("btn-upgrade-check");
    const applyBtn = $("btn-upgrade-apply");
    const disconnectBtn = $("btn-upgrade-disconnect");
    const statusEl = $("result-upgrade-status");
    const errorEl = $("result-upgrade-error");
    const planWrap = $("result-upgrade-plan");

    const radioOpen = Boolean(state.upgradeRadio && !state.upgradeRadio.stopped);
    const busyAny = Boolean(state.upgradeBusy || state.busy || state.serialBusy || state.framBusy || state.restoreBusy);
    const selectionBlockedForCheck = !isStock && Boolean(state.buildCodeError);
    checkBtn.disabled = !canUsb || busyAny || selectionBlockedForCheck;
    checkBtn.textContent = state.upgradeBusy
      ? "Checking radio…"
      : isStock
        ? isVerified
          ? "Re-verify"
          : "Verify Stock Firmware"
        : state.upgradePlan
          ? "Re-check"
          : "Verify & Check Settings";
    disconnectBtn.classList.toggle("hidden", !radioOpen);
    disconnectBtn.disabled = state.upgradeBusy;

    if (!canUsb) {
      statusEl.textContent = "USB CAT verification requires Chrome, Edge, or Firefox 151+ with WebSerial and Web Locks.";
    } else if (selectionBlockedForCheck) {
      statusEl.textContent = "Fix the mod selection error above before verifying a build code over CAT.";
    } else {
      statusEl.textContent = state.upgradeStatusText || "";
    }
    errorEl.textContent = state.upgradeErrorText || "";
    errorEl.classList.toggle("hidden", !state.upgradeErrorText);

    if (completeLinksEl) {
      const showCompleteLinks = Boolean((allBoardsFlashed || isVerified) && !state.buildCodeError);
      if (showCompleteLinks) {
        const manualQuery = currentSelectionLinks().mods.query;
        $("result-link-manual").href = manualQuery ? `./manual.html?${manualQuery}` : "./manual.html";
        $("result-link-decoder").href = decoderHref({
          code: isStock
            ? ""
            : state.upgradeVerifiedCode || state.buildInfo?.extendedCode || state.buildInfo?.code,
        });
      }
      completeLinksEl.classList.toggle("hidden", !showCompleteLinks);
    }

    const plan = state.upgradePlan;
    if (!plan || isStock) {
      planWrap.classList.add("hidden");
      applyBtn.classList.add("hidden");
      applyBtn.disabled = true;
      return;
    }

    planWrap.classList.remove("hidden");
    renderSettingsSetupPlan(planWrap, {
      plan,
      selectedMenus: state.upgradeSelectedMenus,
      selectedBundles: state.upgradeSelectedBundles,
      selectedOverrides: state.upgradeSelectedOverrides,
      menuStatuses: state.upgradeMenuStatuses,
      bundleStatuses: state.upgradeBundleStatuses,
      disabled: state.upgradeBusy || !radioOpen,
      context: "flash",
      presetId: state.activePresetId || "recommended",
      onToggleMenu(menuId, checked) {
        if (checked) state.upgradeSelectedMenus.add(menuId);
        else state.upgradeSelectedMenus.delete(menuId);
        renderUpgradePanel();
      },
      onToggleBundle(bundleKey, checked) {
        if (checked) state.upgradeSelectedBundles.add(bundleKey);
        else state.upgradeSelectedBundles.delete(bundleKey);
        renderUpgradePanel();
      },
      onToggleOverride(menuId, checked) {
        if (checked) state.upgradeSelectedOverrides.add(menuId);
        else state.upgradeSelectedOverrides.delete(menuId);
        renderUpgradePanel();
      },
      onNavigatePresets() {
        void closeUpgradeRadio();
      },
    });

    const pendingMenus = plan.menuUpdates.filter(u => state.upgradeMenuStatuses[u.menu] !== "Verified");
    const pendingBundles = (plan.buttonBundles || []).filter(b => state.upgradeBundleStatuses[b.id] !== "Verified");
    const pendingOverrides = (plan.keptAsIs || []).filter(
      k => k.kind === "menu" &&
        (k.canResetAcceptDefault || (k.overrideTarget !== undefined && k.overrideTarget !== k.currentValue)) &&
        state.upgradeMenuStatuses[k.menu] !== "Verified"
    );
    const hasPendingActions = pendingMenus.length > 0 || pendingBundles.length > 0 || pendingOverrides.length > 0;
    const selectedCount =
      pendingMenus.filter(u => state.upgradeSelectedMenus.has(u.menu)).length +
      pendingBundles.filter(b => state.upgradeSelectedBundles.has(b.id)).length +
      pendingOverrides.filter(k => state.upgradeSelectedOverrides.has(k.menu)).length;

    applyBtn.classList.toggle("hidden", !hasPendingActions || !radioOpen);
    applyBtn.disabled = state.upgradeBusy || !radioOpen || selectedCount === 0;
    applyBtn.textContent = state.upgradeBusy
      ? "Applying…"
      : selectedCount > 0
        ? `Apply ${selectedCount} Selected ${selectedCount === 1 ? "Setting" : "Settings"}`
        : "Apply Selected Settings";
  }

  async function runPostFlashUpgradeCheck() {
    if (state.upgradeBusy || state.busy || state.serialBusy || state.framBusy || state.restoreBusy) return;
    if (state.mode === "patched" && state.buildCodeError) return;
    await closeUpgradeRadio();
    resetUpgradeState();
    state.upgradeBusy = true;
    state.serialBusy = true;
    state.upgradeStatusText = "Select the Enhanced USB CAT port to verify your flashed radio…";
    renderUpgradePanel();

    const baud = Number($("fram-baud")?.value) || 38400;
    const cat = new PresetCat((err) => {
      if (state.upgradeRadio === cat) {
        state.upgradeRadio = null;
        if (err?.message && !state.upgradeErrorText) {
          state.upgradeErrorText = err.message;
        }
        renderUpgradePanel();
      }
    });
    state.upgradeRadio = cat;

    try {
      await cat.connect(baud);
      const liveCode = (cat.buildInfo?.decoded?.canonicalCode || "").toUpperCase();
      const rawVsReply = typeof cat.vsReply === "string" ? cat.vsReply.trim() : "";

      if (state.mode === "stock") {
        await closeUpgradeRadio();
        if (liveCode) {
          state.upgradeErrorText =
            `Radio still reports Open Firmware build code ${liveCode} instead of stock Yaesu firmware. ` +
            "Confirm the stock MAIN image finished flashing.";
          state.upgradeStatusText = "";
          return;
        }
        if (rawVsReply) {
          state.upgradeErrorText =
            `Radio returned an unrecognized VS; reply (${rawVsReply}) instead of stock Yaesu firmware. ` +
            "Confirm the stock MAIN image finished flashing.";
          state.upgradeStatusText = "";
          return;
        }
        const ver = cat.versions || {};
        const verParts = [
          ver.main ? `MAIN ${ver.main}` : "",
          ver.panel ? `PANEL ${ver.panel}` : "",
          ver.dsp ? `DSP ${ver.dsp}` : "",
        ].filter(Boolean);
        state.upgradeVerifiedCode = ver.main ? `Stock V${ver.main}` : "Stock";
        state.upgradeStatusText = verParts.length
          ? `Verified stock firmware over CAT (${verParts.join(", ")}).`
          : "Verified stock firmware over CAT (no custom VS; build code reported).";
        renderJourneyRoadmap();
        return;
      }

      const expectedCode = (
        state.prepared?.boards?.main?.embeddedBuildVersion?.code ||
        state.buildInfo?.code ||
        ""
      ).toUpperCase();

      if (expectedCode && !liveCode) {
        await closeUpgradeRadio();
        state.upgradeErrorText =
          `Expected build code ${expectedCode}, but the radio did not return an Open Firmware VS; build code. ` +
          "Confirm PGM is RIGHT and the radio rebooted in normal mode after flashing MAIN.";
        state.upgradeStatusText = "";
        return;
      }
      if (expectedCode && liveCode && liveCode !== expectedCode) {
        await closeUpgradeRadio();
        state.upgradeErrorText =
          `Build code mismatch: expected ${expectedCode}, radio reported ${liveCode}. ` +
          "No settings were changed. Confirm the new MAIN image finished flashing, or open Shortcuts & Settings (Presets) to configure the installed build.";
        state.upgradeStatusText = "";
        return;
      }

      const settingsProfile = activeSettingsProfile();
      const reads = requiredLiveReads(cat.buildInfo, settingsProfile);
      const { liveButtons, availableBanks } = reads.needsButtons
        ? await readFkLayoutSnapshot(cat)
        : { liveButtons: null, availableBanks: new Set() };
      const menuBusDefaultMask = reads.needsMenuBusDefaultMask
        ? await cat.readMenuBusDefaultMask()
        : null;
      const liveMenus = {};
      for (const menuId of reads.menus) {
        liveMenus[menuId] = await cat.readMenu(menuId);
      }
      const extraCustomized = extraCustomizedMenuBusReads(cat.buildInfo, menuBusDefaultMask, reads.menus);
      for (const menuId of extraCustomized) {
        liveMenus[menuId] = await cat.readMenu(menuId);
      }

      const beforeBuild = resolveBeforeBuildFromContext(state.preFlashUpgradeContext);
      const plan = planSettingsUpgrade({
        beforeBuild,
        afterBuild: cat.buildInfo,
        presetId: state.activePresetId,
        preFlashFramBytes: state.preFlashUpgradeContext?.framBytes ?? null,
        liveMenus,
        liveButtons,
        availableBanks,
        menuBusDefaultMask,
        settingsProfile,
      });

      state.upgradePlan = plan;
      state.upgradeLiveButtons = liveButtons;
      state.upgradeMenuBusDefaultMask = menuBusDefaultMask;
      state.upgradeVerifiedCode = liveCode;
      state.upgradeSelectedMenus = new Set(
        plan.recommended.map(item => item.menu)
      );
      state.upgradeSelectedBundles = new Set();
      state.upgradeSelectedOverrides = new Set();
      state.upgradeMenuStatuses = {};
      state.upgradeBundleStatuses = {};

      const hasActionable =
        plan.menuUpdates.length > 0 ||
        plan.buttonBundles.length > 0 ||
        plan.keptAsIs.some(k => k.kind === "menu" && (k.canResetAcceptDefault || (k.overrideTarget !== undefined && k.overrideTarget !== k.currentValue)));

      if (!hasActionable) {
        await closeUpgradeRadio();
        state.upgradeStatusText = liveCode
          ? `Verified build code ${liveCode}. All settings are already up to date.`
          : "Radio checked. All settings are already up to date.";
      } else if (plan.recommended.length > 0) {
        state.upgradeStatusText = liveCode
          ? `Verified build code ${liveCode}. Review the settings below, then click Apply Selected Settings.`
          : "Radio checked. Review the settings below, then click Apply Selected Settings.";
      } else {
        state.upgradeStatusText = liveCode
          ? `Verified build code ${liveCode}. Recommended defaults are already set — pick any optional preferences or layouts below, or click Disconnect CAT.`
          : "Radio checked. Pick any optional preferences or layouts below, or click Disconnect CAT.";
      }
      renderJourneyRoadmap();
    } catch (err) {
      await closeUpgradeRadio();
      if (err?.name === "NotFoundError") {
        state.upgradeErrorText = "Port selection cancelled.";
      } else if (isSerialOpenError(err)) {
        const formatted = formatSerialOpenError(err, { target: "upgrade" });
        state.upgradeErrorText = formatted.summary;
        for (const line of formatted.logLines) appendLog(line, "err");
      } else {
        state.upgradeErrorText = err?.message || String(err);
      }
      state.upgradeStatusText = "";
    } finally {
      state.upgradeBusy = false;
      state.serialBusy = false;
      renderUpgradePanel();
    }
  }

  async function runPostFlashUpgradeApply() {
    const cat = state.upgradeRadio;
    const plan = state.upgradePlan;
    if (!cat || cat.stopped || !plan || state.upgradeBusy) return;
    const chosenMenus = plan.menuUpdates.filter(
      item => state.upgradeSelectedMenus.has(item.menu) && state.upgradeMenuStatuses[item.menu] !== "Verified"
    );
    const chosenOverrides = (plan.keptAsIs || []).filter(
      item => item.kind === "menu" &&
        state.upgradeSelectedOverrides.has(item.menu) &&
        state.upgradeMenuStatuses[item.menu] !== "Verified"
    );
    const chosenBundles = (plan.buttonBundles || []).filter(
      bundle => state.upgradeSelectedBundles.has(bundle.id) && state.upgradeBundleStatuses[bundle.id] !== "Verified"
    );
    const totalCount = chosenMenus.length + chosenOverrides.length + chosenBundles.length;
    if (!totalCount) return;

    const menuWrites = [
      ...chosenMenus.map(item => ({
        menu: item.menu,
        currentValue: item.currentValue,
        targetValue: item.targetValue,
        keepAcceptDefaults: Boolean(item.keepAcceptDefaults),
      })),
      ...chosenOverrides
        .filter(item => item.overrideTarget !== undefined && item.overrideTarget !== item.currentValue)
        .map(item => ({
          menu: item.menu,
          currentValue: item.currentValue,
          targetValue: item.overrideTarget,
          keepAcceptDefaults: Boolean(item.canResetAcceptDefault),
        })),
    ];
    const maskResetsOnly = chosenOverrides.filter(
      item => item.canResetAcceptDefault && (item.overrideTarget === undefined || item.overrideTarget === item.currentValue)
    );

    state.upgradeBusy = true;
    state.serialBusy = true;
    state.upgradeErrorText = "";
    state.upgradeStatusText = `Applying and verifying ${totalCount} ${totalCount === 1 ? "setting" : "settings"} over CAT…`;
    renderUpgradePanel();

    let writeAttempted = false;
    try {
      const checkConnected = () => {
        if (state.upgradeRadio !== cat || cat.stopped) throw new Error("CAT disconnected.");
      };

      const preflightBaseline = {
        ...Object.fromEntries(menuWrites.map(item => [item.menu, item.currentValue])),
        ...Object.fromEntries(maskResetsOnly.map(item => [item.menu, item.currentValue])),
      };
      const preflightDesired = {
        ...Object.fromEntries(menuWrites.map(item => [item.menu, item.targetValue])),
        ...Object.fromEntries(maskResetsOnly.map(item => [item.menu, item.overrideTarget ?? item.defaultValue ?? item.currentValue])),
      };

      if (Object.keys(preflightDesired).length) {
        const fresh = await cat.reviewMenus(preflightDesired);
        assertMenuBaselineUnchanged(preflightBaseline, fresh);
      }

      if (menuWrites.length) {
        const reviewedBaseline = Object.fromEntries(menuWrites.map(item => [item.menu, item.currentValue]));
        const desired = Object.fromEntries(menuWrites.map(item => [item.menu, item.targetValue]));
        const keepAcceptDefaults = state.upgradeMenuBusDefaultMask
          ? menuWrites.filter(item => item.keepAcceptDefaults).map(item => item.menu)
          : [];
        await cat.applyMenus(
          reviewedBaseline,
          desired,
          checkConnected,
          (id, status) => {
            writeAttempted = true;
            state.upgradeMenuStatuses[id] = status;
          },
          keepAcceptDefaults.length ? { keepAcceptDefaults } : undefined,
        );
        for (const item of menuWrites) {
          if (!state.upgradeMenuStatuses[item.menu]) state.upgradeMenuStatuses[item.menu] = "Verified";
        }
      }

      for (const item of maskResetsOnly) {
        checkConnected();
        const expectedValue = item.overrideTarget ?? item.defaultValue ?? item.currentValue;
        state.upgradeMenuBusDefaultMask = await cat.resetMenuBusAcceptDefault(item.menu, (status) => {
          writeAttempted = true;
          state.upgradeMenuStatuses[item.menu] = status;
        });
        const readback = await cat.readMenu(item.menu);
        if (readback !== expectedValue) {
          throw new Error(`Menu ${item.menu} read-back did not match expected default (${expectedValue}, got ${readback}).`);
        }
        state.upgradeMenuStatuses[item.menu] = "Verified";
      }

      for (const bundle of chosenBundles) {
        checkConnected();
        let bundleWriteAttempted = false;
        state.upgradeBundleStatuses[bundle.id] = "Applying…";
        try {
          const result = await applyFkBundle(cat, bundle, state.upgradeLiveButtons, {
            checkConnected,
            onSlotState: () => {
              bundleWriteAttempted = true;
              writeAttempted = true;
            },
          });
          state.upgradeLiveButtons = result.current;
          state.upgradeBundleStatuses[bundle.id] = "Verified";
        } catch (bundleErr) {
          if (bundleWriteAttempted) {
            state.upgradeBundleStatuses[bundle.id] = "Uncertain";
          } else {
            delete state.upgradeBundleStatuses[bundle.id];
          }
          throw bundleErr;
        }
      }

      state.upgradeAppliedCount += totalCount;
      await closeUpgradeRadio();
      state.upgradeStatusText =
        `Applied and verified ${totalCount} ${totalCount === 1 ? "setting" : "settings"} over CAT (port closed).`;
      renderJourneyRoadmap();
    } catch (err) {
      await closeUpgradeRadio();
      const rawMsg = err?.message || String(err);
      if (writeAttempted) {
        state.upgradeErrorText =
          `${rawMsg} No automatic retry or rollback. Re-check settings before trying again.`;
      } else {
        const parts = [rawMsg];
        if (!/no settings were changed/i.test(rawMsg)) parts.push("No settings were changed.");
        if (!/\bre-?check\b/i.test(rawMsg)) parts.push("Click Re-check to try again.");
        state.upgradeErrorText = parts.join(" ");
      }
      state.upgradeStatusText = "";
    } finally {
      state.upgradeBusy = false;
      state.serialBusy = false;
      renderUpgradePanel();
    }
  }

  globalThis.addEventListener?.("pagehide", () => {
    // Cancel a pending dispatch and close any idle MAIN dry-run session,
    // never interrupting an already running writer.
    state.writeIntent = null;
    if (!state.activeOp && state.heldSession) void releaseHeldSession("pagehide", { silent: true });
    if (state.upgradeRadio) void closeUpgradeRadio();
  });
  globalThis.addEventListener?.("pageshow", (event) => {
    // Back/forward cache can revive the entire document, including JS state.
    if (!event.persisted || state.activeOp) return;
    if (state.heldSession) void releaseHeldSession("pageshow", { silent: true });
    $("chk-dry-run").checked = true;
    $("chk-skip-cat").checked = false;
    $("chk-confirm-board-version").checked = false;
    $("chk-confirm-erase").checked = false;
    resetRadioSessionState(state);
    resetUpgradeState();
    state.port = null;
    state.serialOpenError = null;
    resetCat();
    renderFramBackups();
    renderModList();
    renderRadioSnapshotBar();
    renderPortStatus();
    renderUncertainWriteBanner();
    renderNewerRadioStickyBanner();
    renderFlashingPlan();
  });
  globalThis.addEventListener?.("storage", (event) => {
    if (event.key === NEWER_RADIO_STORAGE_KEY || event.key === null) {
      renderNewerRadioStickyBanner();
      updateActionControls();
    }
    if (event.key !== UNCERTAIN_WRITE_STORAGE_KEY && event.key !== null) return;
    state.writeIntent = null;
    if (!state.activeOp && state.heldSession) void releaseHeldSession("storage-lock", { silent: true });
    renderUncertainWriteBanner();
    renderFlashingPlan();
  });
  globalThis.addEventListener?.("hashchange", () => {
    const h = globalThis.location?.hash || "";
    const href = legacyDecoderHref(h, location.search);
    if (href && !decoderBlocked()) location.replace(href);
    maybeScrollToBackupAnchor(h);
  });

  $("btn-fw-upload").addEventListener("click", () => {
    if (state.activeOp) return;
    $("fw-file-input").click();
  });
  const dz = $("fw-dropzone");
  dz.addEventListener("click", (ev) => {
    if (state.activeOp || ev.target?.closest?.("a")) return;
    $("fw-file-input").click();
  });
  dz.addEventListener("keydown", (ev) => {
    if (state.activeOp || ev.target?.closest?.("a")) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      $("fw-file-input").click();
    }
  });
  $("fw-file-input").addEventListener("change", async (ev) => {
    if (state.activeOp) {
      ev.target.value = "";
      return;
    }
    await handleFirmwareFiles(ev.target.files);
    ev.target.value = "";
  });

  // Whole-page drag and drop
  let dragDepth = 0;
  document.addEventListener("dragenter", (ev) => {
    ev.preventDefault();
    if (state.activeOp) return;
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
    if (state.activeOp) return;
    if (ev.dataTransfer?.files?.length) handleFirmwareFiles(ev.dataTransfer.files);
  });

  $("btn-fw-clear").addEventListener("click", async () => {
    if (state.activeOp) return;
    const seq = ++firmwareSeq;
    $("fw-error").classList.add("hidden");
    $("fw-storage").textContent = "Forgetting stock files…";
    state.stockMain = null;
    state.stockPanel = null;
    state.stockDsp = null;
    state.stockMainName = "";
    state.stockPanelName = "";
    state.stockDspName = "";
    renderFirmwarePills();
    recomputePreparedImages();
    const cleared = await clearCachedFirmware();
    if (seq !== firmwareSeq) return;
    $("fw-storage").textContent = cleared
      ? "Stock files forgotten. Radio backups are unchanged."
      : "Cleared from this tab only. Could not delete saved stock files. Check browser permissions and retry.";
    $("btn-fw-clear").classList.toggle("hidden", cleared);
  });

  $("flash-mode-stock").addEventListener("click", () => {
    if (state.activeOp) return;
    void closeUpgradeRadio();
    resetUpgradeState();
    state.mode = "stock";
    state.forceStockReinstallBoard = "";
    state.customUploadError = "";
    state.manualTargetOverride = false;
    renderAllPreparation();
  });
  $("flash-mode-patched").addEventListener("click", () => {
    if (state.activeOp) return;
    void closeUpgradeRadio();
    resetUpgradeState();
    state.mode = "patched";
    state.forceStockReinstallBoard = "";
    state.selectionNote = "";
    state.customUploadError = "";
    state.manualTargetOverride = false;
    renderAllPreparation();
  });

  $("btn-add-custom-patch").addEventListener("click", () => {
    if (state.activeOp) return;
    $("custom-patch-input").click();
  });
  $("custom-patch-input").addEventListener("change", async (ev) => {
    if (state.activeOp) return;
    const errors = [];
    const uploads = [];
    for (const file of Array.from(ev.target.files || [])) {
      try {
        const doc = JSON.parse(await file.text());
        if (!doc || typeof doc !== "object" || !doc.targets) {
          throw new Error(`${file.name}: missing "targets" object`);
        }
        uploads.push({ name: file.name, doc });
      } catch (err) {
        errors.push(err.message || String(err));
      }
    }
    ev.target.value = "";
    // Publish files and invalidate the prior prepared image together. Never
    // export part of a batch alongside the previous selection's MAIN bytes.
    if (state.activeOp) return;
    state.customPatches.push(...uploads);
    if (uploads.length) state.missingCustomPatch = false;
    state.customUploadError = errors.join("; ");
    renderAllPreparation();
  });

  for (const t of ["main", "panel", "dsp"]) {
    const selectTarget = () => {
      if (state.activeOp) return;
      if (state.target !== t && state.heldSession) void releaseHeldSession("target-changed");
      state.writeIntent = null;
      state.forceStockReinstallBoard = "";
      if (state.lastCompletedBoard === t && state.lastCompletedKind === "flashed") {
        // Explicitly reselecting a completed board restores its entry steps.
        state.lastCompletedBoard = "";
        state.lastCompletedKind = "";
      }
      state.target = t;
      state.manualTargetOverride = true;
      renderPreparedArtifact();
    };
    $(`target-${t}`).addEventListener("click", selectTarget);
  }
  $("btn-next-board").addEventListener("click", () => {
    if (state.activeOp || readUncertainWrite()) return;
    const next = $("btn-next-board").dataset.nextBoard;
    const result = flashResult(state, currentFlashingPlan().requiredBoards, readUncertainWrite());
    if (!result || result.next !== next) return;
    if (BOARD_ORDER.includes(next)) {
      if (state.heldSession) void releaseHeldSession("target-changed");
      state.writeIntent = null;
      $("chk-dry-run").checked = true;
      state.target = next;
      setProgress(0, "Idle");
      state.manualTargetOverride = true;
      renderPreparedArtifact();
      showSetup();
    }
  });

  function buildCommitsMetadata() {
    const repoVersions = state.changelogIndex?.repoVersions || {};
    const commits = {
      "891flash": state.vendorMeta
        ? {
            repo: state.vendorMeta.repo,
            ref: state.vendorMeta.ref,
            engineRef: FLASH_891_ENGINE_REF,
            catalogRef: FLASH_891_PATCHES_REF,
            filesSha256: state.vendorMeta.files_sha256 || {},
          }
        : {
            repo: "rwjblue/891flash",
            engineRef: FLASH_891_ENGINE_REF,
            catalogRef: FLASH_891_PATCHES_REF,
          },
    };
    if (repoVersions["ft-891-firmware-study"]?.commit) {
      commits["ft-891-firmware-study"] = repoVersions["ft-891-firmware-study"].commit;
    }
    // A local sibling supplies notes, not necessarily the bundled patch bytes.
    // Keep the actual patch versions and hashes in the manifest's mod records.
    return commits;
  }

  async function downloadBundleZip() {
    if (state.framBusy) return;
    const { activeIds } = syncBuildInfo();
    const exportsState = resolveBackupExports(state);
    const hasBoards = exportsState.hasAnyBoard;
    const includedBackup = state.selectedBackup;
    if (!hasBoards && !includedBackup) return;
    const bi = state.prepared?.buildInfo;
    const buildDate = state.prepared?.buildDate || todayIsoLocal();
    const awaitingCustom = state.mode === "patched" && state.missingCustomPatch;
    const sourceCode = awaitingCustom ? matchingSourceCode() : "";
    const shareUrl = state.buildCodeError || (awaitingCustom && !sourceCode) ? "" : buildShareUrl(globalThis.location.href, {
      code: bi?.extendedCode || (state.buildInfo?.custom ? state.buildInfo.extendedCode : sourceCode),
      modIds: activeIds,
      target: state.manualTargetOverride ? state.target : "",
    });
    const { entries, manifest } = buildFirmwareBundleFiles({
      code: hasBoards ? bi?.code || "V01-10" : null,
      extendedCode: hasBoards ? bi?.extendedCode || "V01-10" : null,
      date: buildDate,
      distribution: bi?.distribution,
      commits: buildCommitsMetadata(),
      modIds: state.buildCodeError ? [] : activeIds,
      patchMetas: state.prepared?.patchMetas || {},
      customPatches: hasBoards && state.mode === "patched" ? state.customPatches : [],
      boards: hasBoards ? state.prepared.boards : {},
      latestBackup: includedBackup,
      radioVersions: state.radioVersions,
      flashingPlan: state.buildCodeError ? null : state.lastPlan,
      preparationError: state.preparedError || "",
      shareUrl,
      flashLogText: collectFlashLogText(),
      diagnostics: state.lastDiagnostics,
    });
    const zipBytes = createZipArchive(entries);
    const tag = hasBoards ? (bi ? bi.code : "stock") : "fram";
    const ymd = buildDate.replace(/-/g, "");
    const prefix =
      manifest.bundleKind === "backup-only"
        ? "ft891-backup"
        : manifest.bundleKind === "firmware-only"
          ? "ft891-firmware"
          : "ft891-bundle";
    const filename = `${prefix}-${tag}-${ymd}.zip`;
    downloadBlob(zipBytes, filename, "application/zip");
    if (includedBackup) {
      if (includedBackup.sessionOnly) {
        includedBackup.downloaded = true;
      } else {
        await markFramBackupDownloaded(includedBackup.id);
      }
      renderFramBackups();
    }
  }

  function downloadOperatorManualPdf() {
    const { activeIds } = syncBuildInfo();
    if (state.buildCodeError || (state.mode === "patched" && state.missingCustomPatch)) return;
    const bi = state.prepared?.buildInfo || state.buildInfo;
    const buildDate = state.prepared?.buildDate || todayIsoLocal();
    const hasBoards = Boolean(
      state.prepared &&
        ["main", "panel", "dsp"].some((k) => Boolean(state.prepared.boards?.[k]))
    );
    const shareUrl = buildShareUrl(globalThis.location.href, {
      code: hasBoards || bi?.custom ? bi?.extendedCode || "" : "",
      modIds: activeIds,
      target: state.manualTargetOverride ? state.target : "",
    });
    const customNames =
      state.mode === "patched" ? state.customPatches.map((cp) => cp.name).filter(Boolean) : [];
    const buildCode = state.mode === "stock" ? "" : bi?.code || "";
    const embeddedMain = hasBoards
      ? Boolean(state.prepared?.boards?.main?.embeddedBuildVersion)
      : null;
    const pdfBytes = buildOperatorManualPdf(activeIds, {
      buildCode,
      buildDate,
      shareUrl,
      bundleKind: hasBoards ? "prepared" : "selection",
      customPatchNames: customNames,
      embeddedBuildVersion: embeddedMain,
      patchMetas: hasBoards ? state.prepared?.patchMetas || null : null,
    });
    const filename = manualPdfFilename({
      buildCode,
      buildDate,
      isStock: !bi,
    });
    downloadBlob(pdfBytes, filename, "application/pdf");
  }

  $("btn-download-bundle").addEventListener("click", downloadBundleZip);
  $("result-btn-download-bundle").addEventListener("click", downloadBundleZip);
  $("btn-download-manual-pdf").addEventListener("click", downloadOperatorManualPdf);
  $("result-btn-manual-pdf").addEventListener("click", downloadOperatorManualPdf);
  $("btn-continue-verify")?.addEventListener("click", () => {
    scrollToVerifySetup();
  });
  $("btn-upgrade-check")?.addEventListener("click", runPostFlashUpgradeCheck);
  $("btn-upgrade-apply")?.addEventListener("click", runPostFlashUpgradeApply);
  $("btn-upgrade-disconnect")?.addEventListener("click", async () => {
    await closeUpgradeRadio();
    state.upgradeStatusText = "CAT disconnected.";
    renderUpgradePanel();
  });

  $("btn-download-bin").addEventListener("click", () => {
    const board = state.prepared?.boards?.[state.target];
    const planStep = (state.lastPlan || currentFlashingPlan()).steps.find((s) => s.board === state.target);
    if (!board || planStep?.downgradeBlocked || planStep?.dspBudgetExceeded || planStep?.selectionBlocked) return;
    const ext = state.target === "dsp" ? "dat" : "bin";
    const bi = state.prepared.buildInfo;
    const tag = bi ? bi.code : "stock";
    downloadBlob(board.bytes, `ft891-${state.target}-${tag}.${ext}`);
  });

  $("btn-download-manifest").addEventListener("click", () => {
    if (state.framBusy || !state.prepared) return;
    const { activeIds } = syncBuildInfo();
    if (state.buildCodeError) return;
    const bi = state.prepared.buildInfo;
    const buildDate = state.prepared.buildDate;
    const shareUrl = buildShareUrl(globalThis.location.href, {
      code: bi?.extendedCode || "",
      modIds: activeIds,
      target: state.target,
    });
    const boardsSummary = {};
    for (const [k, b] of Object.entries(state.prepared.boards)) {
      if (!b) continue;
      boardsSummary[k] = boardManifestEntry(b);
    }
    const manifest = buildArtifactManifest({
      code: bi?.code || "V01-10",
      extendedCode: bi?.extendedCode || "V01-10",
      date: buildDate,
      distribution: bi?.distribution,
      commits: buildCommitsMetadata(),
      modIds: activeIds,
      patchMetas: state.prepared.patchMetas || {},
      custom: Boolean(bi?.custom),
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
    if (state.framBusy) return;
    const { activeIds } = syncBuildInfo();
    if (state.buildCodeError) return;
    const awaitingCustom = state.mode === "patched" && state.missingCustomPatch;
    const code = awaitingCustom ? matchingSourceCode() : state.buildInfo?.extendedCode || "";
    if (awaitingCustom && !code) return;
    const url = buildShareUrl(globalThis.location.href, {
      code,
      modIds: activeIds,
      target: state.manualTargetOverride ? state.target : "",
    });
    try {
      await navigator.clipboard.writeText(url);
      $("copy-link-status").textContent = `Copied: ${url}`;
    } catch {
      $("copy-link-status").textContent = url;
    }
  });

  $("btn-select-port").addEventListener("click", pickNewPort);
  $("btn-fram-change-port").addEventListener("click", async () => {
    if (await pickNewPort()) await verifyBackupPort();
  });

  $("chk-dry-run").addEventListener("change", () => {
    if (state.activeOp) return;
    state.writeIntent = null;
    state.failedSyncTarget = "";
    state.serialOpenError = null;
    $("sync-failure").classList.add("hidden");
    $("serial-open-error").classList.add("hidden");
    renderFlashingPlan();
  });
  function showSetup() {
    if (state.activeOp || readUncertainWrite()) return;
    const guide = (catVerified() || hasSessionRadioVerification(state.radioVersions)) ? $("board-setup") : $("setup-cat");
    guide.focus({ preventScroll: true });
    guide.scrollIntoView({ block: "start", behavior: "instant" });
  }
  $("dry-show-setup").addEventListener("click", showSetup);
  $("dry-disconnect")?.addEventListener("click", () => {
    if (state.activeOp || !state.heldSession) return;
    void releaseHeldSession("user-disconnected");
  });
  $("dry-focus-toggle").addEventListener("click", () => {
    if (state.activeOp || readUncertainWrite()) return;
    const toggle = $("chk-dry-run");
    if (toggle.checked && !toggle.disabled) {
      toggle.checked = false;
      state.writeIntent = null;
      state.failedSyncTarget = "";
      $("sync-failure").classList.add("hidden");
      renderFlashingPlan();
    }
    const danger = $("live-write-danger");
    if (danger && !danger.classList.contains("hidden")) {
      $("chk-confirm-erase")?.focus?.({ preventScroll: true });
      danger.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      toggle.focus({ preventScroll: true });
      $("flash-safety").scrollIntoView({ behavior: "smooth", block: "center" });
    }
  });
  $("btn-step1-next").addEventListener("click", () => {
    $("fram-backup-card")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  });
  $("btn-step2-next").addEventListener("click", () => {
    if (state.activeOp) return;
    const next = $("btn-step2-next").dataset.nextBoard;
    if (next && BOARD_ORDER.includes(next) && state.target !== next) {
      state.writeIntent = null;
      state.target = next;
      state.manualTargetOverride = true;
      renderPreparedArtifact();
    }
    $("connect-card")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  });
  $("chk-force-stock-reinstall").addEventListener("change", ({ target }) => {
    if (target.disabled || state.activeOp) return;
    const { canForceStockReinstall } = flashInputs();
    if (target.checked && canForceStockReinstall) {
      state.forceStockReinstallBoard = state.target;
    } else {
      state.forceStockReinstallBoard = "";
      if (state.heldSession) void releaseHeldSession("stock-reinstall-unchecked");
    }
    state.writeIntent = null;
    updateActionControls();
  });
  $("chk-skip-cat").addEventListener("change", ({ target }) => {
    if (target.disabled || state.activeOp) return;
    const { allowSkipCat } = flashInputs();
    if (!allowSkipCat) {
      target.checked = false;
      state.writeIntent = null;
      updateActionControls();
      return;
    }
    // Changing the CAT choice never supplies or retains board-version or erase confirmation.
    state.writeIntent = target.checked
      ? { ...writeTarget(), skipCat: true, boardVersionConfirmed: false, confirmed: false }
      : null;
    updateActionControls();
  });
  $("chk-confirm-board-version").addEventListener("change", ({ target }) => {
    if (target.disabled || state.activeOp) return;
    const { verifiedPort, sessionVerified, skipCat, allowManualBoardConfirm, downgradeBlocked, dspBudgetExceeded, selectionBlocked, unneededBlocked } = flashInputs();
    const effectiveVerified = Boolean(verifiedPort || sessionVerified);
    if (allowManualBoardConfirm && !downgradeBlocked && !dspBudgetExceeded && !selectionBlocked && !unneededBlocked && (effectiveVerified || skipCat)) {
      // Unchecking board version confirmation also clears erase confirmation.
      state.writeIntent = {
        ...writeTarget(),
        skipCat,
        boardVersionConfirmed: target.checked,
        confirmed: target.checked ? Boolean(state.writeIntent?.confirmed) : false,
      };
    }
    updateActionControls();
  });
  $("chk-confirm-erase").addEventListener("change", ({ target }) => {
    if (target.disabled || state.activeOp) return;
    const {
      verifiedPort, sessionVerified, skipCat, allowManualBoardConfirm, downgradeBlocked, dspBudgetExceeded, selectionBlocked, unneededBlocked,
      boardVersionInspected, boardVersionConfirmed,
    } = flashInputs();
    const effectiveVerified = Boolean(verifiedPort || sessionVerified);
    const versionOk = boardVersionInspected || (boardVersionConfirmed && allowManualBoardConfirm);
    if (!downgradeBlocked && !dspBudgetExceeded && !selectionBlocked && !unneededBlocked && (effectiveVerified || skipCat) && versionOk) {
      state.writeIntent = { ...writeTarget(), skipCat, boardVersionConfirmed, confirmed: target.checked };
    }
    updateActionControls();
  });
  $("btn-dismiss-newer-radio").addEventListener("click", () => {
    if (state.activeOp) return;
    clearNewerRadioNotice();
    renderNewerRadioStickyBanner();
    updateActionControls();
  });
  $("btn-downgrade-remove-incompatible")?.addEventListener("click", applyRemoveIncompatibleMods);
  $("btn-downgrade-use-recommended")?.addEventListener("click", applyCompatibleRecommendedPreset);
  $("btn-run-flash").addEventListener("click", executeFlash);
  $("btn-panel-map")?.addEventListener("click", executePanelMap);
  $("btn-dismiss-uncertain").addEventListener("click", async event => {
    if (state.activeOp) return;
    const shown = event.currentTarget.dataset.record;
    try {
      await withWriteLock(() => {
        if (JSON.stringify(readUncertainWrite()) === shown) clearUncertainWrite();
      });
    } catch (err) {
      appendLog(err.message, "err");
    }
    renderUncertainWriteBanner();
    renderFlashingPlan();
  });
  $("btn-diagnostics").addEventListener("click", () => {
    const report = state.lastDiagnostics;
    if (state.activeOp || !report) return;
    downloadBlob(JSON.stringify(report, null, 2), `ft891-${report.target}-diagnostics.json`, "application/json");
  });
  $("btn-clear-log").addEventListener("click", () => {
    if (state.activeOp) return;
    state.lastDiagnostics = null;
    state.serialOpenError = null;
    updateActionControls();
    state.failedSyncTarget = "";
    $("sync-failure").classList.add("hidden");
    $("serial-open-error").classList.add("hidden");
    $("flash-log").textContent = "";
    setProgress(0, "Idle");
  });

  $("btn-fram-capture").addEventListener("click", runFramBackup);
  $("btn-fram-cancel").addEventListener("click", () => state.framAbort?.abort());
  $("fram-restore-source")?.addEventListener("change", (event) => {
    applyFramRestoreSourceSelection(event.target.value);
  });
  $("btn-fram-restore-file")?.addEventListener("click", () => {
    $("fram-restore-file-input")?.click();
  });
  $("fram-restore-file-input")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0] || null;
    event.target.value = "";
    await handleFramRestoreFile(file);
  });
  $("btn-fram-restore-inspect")?.addEventListener("click", runFramRestoreInspect);
  $("btn-fram-restore-cancel")?.addEventListener("click", () => state.restoreAbort?.abort());
  $("btn-fram-restore-download-live")?.addEventListener("click", () => {
    if (!state.restoreLiveBytes) return;
    const ymd = new Date(state.restoreLiveCapturedAt || Date.now()).toISOString().slice(0, 10).replace(/-/g, "");
    downloadBlob(
      state.restoreLiveBytes,
      `ft891-fram-pre-restore-${ymd}-${state.restoreLiveSha.slice(0, 8)}.bin`,
    );
  });
  $("chk-fram-restore-preserve-cat")?.addEventListener("change", (event) => {
    state.restorePreserveCat = Boolean(event.target.checked);
    void recomputeFramRestorePlan();
  });
  $("chk-fram-restore-confirm")?.addEventListener("change", () => {
    updateActionControls();
  });
  $("btn-fram-restore-write")?.addEventListener("click", runFramRestoreWrite);
  globalThis.addEventListener?.("ft891:lab-mode-change", (event) => {
    const enabled = Boolean(event?.detail?.enabled);
    if (!enabled) {
      state.writeIntent = null;
      if (!state.restoreBusy) {
        const drawer = $("fram-restore-drawer");
        if (drawer) drawer.open = false;
        resetFramRestoreReview();
      }
    }
    updateActionControls();
  });

  // ── Initial Hydration ──────────────────────────────────────────────────────

  (async () => {
    maybeScrollToBackupAnchor(globalThis.location?.hash || "");
    renderUncertainWriteBanner();
    renderNewerRadioStickyBanner();
    renderFirmwarePills();
    renderAllPreparation();
    renderPortStatus();
    renderFramBackups();

    // Load cached stock firmware (shared with simulator.html)
    const cached = await loadCachedFirmware();
    if (cached && firmwareSeq === 0 && !state.activeOp) {
      $("fw-storage").textContent = "Verified stock files loaded from this browser.";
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
      if (r.ok) {
        state.changelogIndex = await r.json();
        if (typeof CustomEvent === "function") {
          globalThis.dispatchEvent?.(new CustomEvent("ft891:changelog-index", { detail: state.changelogIndex }));
        }
      }
    } catch {
      /* offline or not generated yet */
    }
    try {
      const r = await fetch("./vendor/891flash/meta.json", { cache: "no-cache" });
      if (r.ok) {
        const meta = await r.json();
        if (meta.repo === "rwjblue/891flash" && meta.ref === FLASH_891_ENGINE_REF) state.vendorMeta = meta;
      }
    } catch {
      /* Record only the catalog ref, not an unverified engine revision. */
    }
  })();
}

if (typeof document !== "undefined") {
  initFlashUi();
}
