/**
 * Interactive FT-891 Open Firmware showcase + Dual-MCU WebAssembly simulator.
 * Runs real FT-891 MAIN + PANEL firmware 100% locally in browser memory,
 * defaulting to Patched Radio solo mode with an instant Compare vs. Stock switch.
 * Clean-room MIT implementation.
 */

import { appendSupersession } from "./supersession.js";
import {
  FLASH_SIZE,
  STOCK_FINGERPRINTS,
  inspectFirmwareImage,
  applyPatchJsonStack,
  applyDspPatchStack,
  parseDspBootTable,
  patchTargetsBoard,
  sha256Hex,
} from "./patcher.js";
import { decodeFirmwareFile, extractYaesuFirmwareZip } from "./sfl_zip.js";
import {
  saveCachedFirmware,
  loadCachedFirmware,
  clearCachedFirmware,
  computeBootSnapshotKey,
  saveBootSnapshot,
  loadBootSnapshot,
  clearBootSnapshots,
} from "./fw_cache.js";
import { JIT_MODULE_URL } from "./c674x_wasm_jit.js";
import { SIM_WORKER_URL } from "./sim_worker.js";
import { createKiwiSdrClient } from "./kiwisdr_client.js";
import {
  ACTIVE_PRESETS,
  catalogChoices,
  catalogChoiceIds,
  isPlumbingPatch,
  togglePatchSelection,
  canonicalOrderPatchIds,
  resolveSelectionFromQuery,
  loadSimulatorStack,
  PatchIntegrityError,
} from "./catalog.js";
import { selectionLinks, setRecipeHref } from "./selection_links.js";
import { encodeMenuSet } from "./preset_menu_values.js";
import { evidenceDefinition } from "./patch_evidence.js";
import {
  KEY_IDS,
  ONE_SHOT_F_TARGETS,
  ONE_SHOT_FAST_TARGETS,
  getControlInfo,
  modeHelperStrategy,
  shiftHint,
  shiftPreview,
  mapKeyboardEvent,
} from "./controls_meta.js";
import {
  CW_MIDI_PRESETS,
  assignCustomMidiNote,
  createKeyerInputState,
  loadKeyerSettings,
  saveKeyerSettings,
  resolveEffectiveMidiConfig,
  shouldAutoSuggestPreset,
  suggestPresetForPortName,
  parseMidiNoteEvent,
  parseMidiKeyMessage,
  sanitizeMidiChannel,
} from "./cw_input.js";
import {
  RUNTIME_HELPERS_URL,
  SIGNAL_PRESETS,
  formatSMeter,
  formatTxPower,
  formatSwr,
  formatVoltage,
  getActiveMissions,
  captureBootRecipe,
  demoAvailable,
  bootedMainPatchIds,
  matchMissionsForInteraction,
  computeRxAudioParams,
  selectDspTargetSlot,
  shouldRebootForDspViewChange,
  formatDspRtTelemetry,
  simulatorFlasherHref,
  getAutoApplyProfileCommands,
  buildSimPresetSettingsModel,
  buildResetFirmwareDefaultsCommands,
  parsePatchedCatMenuReplies,
  enqueuePatchedCatCommand,
  dequeueDuePatchedCatCommand,
} from "./sim_helpers.js";
import {
  DVS_MODULE_URL,
  DVS_MODE,
  DVS_CHANNELS,
  DVS_MAX_RECORD_MS,
  DEFAULT_CW_MEMORY_1,
  createDvsSlotBank,
  reconcileDvsTransition,
  concatPcmChunks,
  shouldResumeDvsPlayback,
  formatDvsTelemetry,
} from "./dvs_audio.js";
import { mountWalkthroughPlayer } from "./walkthrough.js";

const LCD_W = 160;
const LCD_H = 48;
const LCD_SCALE = 3;

const LCD_THEMES = {
  cyan: { bg: [7, 22, 31], fg: [94, 234, 212], diff: [251, 113, 133] },
  amber: { bg: [24, 15, 5], fg: [251, 191, 36], diff: [56, 189, 248] },
  ice: { bg: [9, 17, 36], fg: [147, 197, 253], diff: [244, 114, 182] },
  classic: { bg: [210, 220, 198], fg: [24, 30, 22], diff: [220, 38, 38] },
};

const DSP_MODE_NAMES = {
  0: "USB",
  1: "LSB",
  2: "CW-L",
  3: "RTTY-L",
  4: "DATA-L",
  5: "AM",
  6: "FM",
  7: "CW-U",
  8: "RTTY-U",
  9: "DATA-U",
};

const state = {
  worker: null,
  workerReady: false,
  stockWorker: null,
  stockWorkerReady: false,
  stockWorkerLoading: null,
  stockWorkerReqs: new Map(),
  wasmBytes: null,
  workerVersions: null,
  dualDspCompare: false,
  dualDspActive: false,
  dualDspAudioSlot: 1,
  stockDspJitStatus: null,
  snapshotSchemaVersion: 0,
  workerNextReqId: 1,
  workerReqs: new Map(),
  stockMain: null,
  stockPanel: null,
  stockDsp: null,
  stockMainIsVerified: false,
  stockPanelIsVerified: false,
  stockDspIsVerified: false,
  stockMainName: "MAIN 01-10",
  stockPanelName: "PANEL 01-01",
  stockDspName: "",
  userTouchedFirmware: false,
  hasCachedFirmware: false,
  firmwareSeq: { main: 0, panel: 0, dsp: 0 },
  cacheSeq: 0,
  selectedPresetId: "recommended",
  selectedPatchIds: new Set(ACTIVE_PRESETS[0].patchIds),
  selectionError: "",
  extraPatchJsonFiles: [],
  prebuiltMain: null,
  prebuiltPanel: null,
  prebuiltDsp: null,
  dspSlot: -1,
  dspJitStatus: null,
  slotSnaps: [null, null],
  benchSnaps: [null, null],
  benchDirty: [true, true],
  lcdFbs: [new Uint8Array((LCD_W * LCD_H) / 8), new Uint8Array((LCD_W * LCD_H) / 8)],
  lcdImgCache: [null, null],
  lcdRenderKey: ["", ""],
  metaTextCache: [
    { time: "", vdd: "", rxOn: null, txOn: null },
    { time: "", vdd: "", rxOn: null, txOn: null },
  ],
  hasPatched: false,
  bootedPatchIds: new Set(),
  bootedPresetId: null,
  viewMode: "patched", // "patched" | "both" | "stock"
  pendingAutoReboot: false,
  pendingDemo: null,
  pendingDemoTimer: null,
  walkthroughPlayer: null,
  guidedTab: "demos", // "demos" | "missions" | "settings"
  liveMenuValues: new Map(),
  patchedCatRxBuf: "",
  patchedCatQueue: [],
  patchedCatNextAtMs: 0,
  autoAppliedPreset: null,
  completedMissions: new Set(),
  lastAtasTargetIdx: null,
  spotlightTimer: null,
  fHoldMissionTimer: null,
  pageDragDepth: 0,
  inspectedControlId: null,
  dialAngles: {
    shared: { vfo: 0, multi: 0 },
    0: { vfo: 0, multi: 0 },
    1: { vfo: 0, multi: 0 },
  },
  booting: false,
  running: false,
  paused: false,
  bfcachePaused: false,
  rafId: null,
  renderPending: false,
  cwDot: false,
  cwDash: false,
  cwInput: createKeyerInputState(),
  cwSettings: loadKeyerSettings(),
  keyboardPaddleRoles: new Map(),
  midiAccess: null,
  midiPortId: "",
  midiPort: null,
  midiLearnRole: null,
  cwKyrMismatchDismissed: false,
  audioEnabled: false,
  audioCtx: null,
  audioOsc: null,
  audioGain: null,
  audioLastHz: 0,
  rxNoiseSource: null,
  rxNoiseFilter: null,
  rxNoiseGain: null,
  rxToneOsc: null,
  rxToneGain: null,
  rxToneLastHz: 0,
  dvsFilter: null,
  dvsGain: null,
  dvsPlaySource: null,
  dvsActivePlayKey: null,
  dspAudioNode: null,
  dspAudioGain: null,
  dspAudioLoading: null,
  dspAudioLive: false,
  dspAudioStats: null,
  dspAudioScene: 1,
  dspAudioNoisePct: 21,
  dspAudioQrn: false,
  dspAudioTxMon: true,
  dspClipPcm: null,
  dspClipName: "",
  dspClipCursor: 0,
  dspClipLastFeedMs: 0,
  dspIqInterleaved: null,
  dspIqSampleRateHz: 48000,
  dspIqCenterHz: 14030000,
  dspIqSwap: false,
  dspIqMode: false,
  dspIqCursorFrames: 0,
  dspIqLastFeedMs: 0,
  kiwiClient: null,
  kiwiStatus: null,
  kiwiActive: false,
  dvsPresetBuffers: [null, null, null, null, null],
  dvsPresetLoads: [null, null, null, null, null],
  micEnabled: false,
  micBusy: false,
  micStream: null,
  micSource: null,
  micCaptureNode: null,
  micZeroGain: null,
  dvsRec: [
    { active: false, ch: -1, chunks: [], samples: 0 },
    { active: false, ch: -1, chunks: [], samples: 0 },
  ],
  dvsBanks: [createDvsSlotBank(), createDvsSlotBank()],
  dvsLastSnap: [null, null],
  lastRxFlickerMs: 0,
  lastLiveRxSignal: null,
  fc50Booted: false,
  slots: [
    {
      active: false,
      ptt: false,
      pttLatched: false,
      keyboardPtt: false,
      midiPtt: false,
      oneShotKeyId: null,
      latchGen: new Map(),
      latched: new Set(),
      keyboardHeld: new Set(),
      pointerCounts: new Map(),
      scheduledReleases: [],
      scheduledActions: [],
    },
    {
      active: false,
      ptt: false,
      pttLatched: false,
      keyboardPtt: false,
      midiPtt: false,
      oneShotKeyId: null,
      latchGen: new Map(),
      latched: new Set(),
      keyboardHeld: new Set(),
      pointerCounts: new Map(),
      scheduledReleases: [],
      scheduledActions: [],
    },
  ],
};

const $ = (id) => document.getElementById(id);

function setGlobalStatus(msg, cls = "") {
  const el = $("status-global");
  if (el) {
    el.textContent = msg;
    el.className = "status-line" + (cls ? ` ${cls}` : "");
  }
  const onb = $("onboarding-status");
  if (onb) {
    onb.textContent = msg;
    onb.className = "status-line" + (cls ? ` ${cls}` : "");
  }
}

function stopOnboardingPreview() {
  state.walkthroughPlayer?.pause();
}

function startOnboardingPreview() {
  state.walkthroughPlayer?.play();
}

function setStageMode(live) {
  const onb = $("onboarding-stage");
  const wb = $("live-workbench");
  if (onb) onb.classList.toggle("hidden", live);
  if (wb) wb.classList.toggle("hidden", !live);
  if (live) {
    stopOnboardingPreview();
  } else {
    startOnboardingPreview();
  }
}

function cancelPendingAutoDemo() {
  if (state.pendingDemoTimer !== null) {
    clearTimeout(state.pendingDemoTimer);
    state.pendingDemoTimer = null;
  }
}

function cancelFHoldMissionTimer() {
  if (state.fHoldMissionTimer !== null) {
    clearTimeout(state.fHoldMissionTimer);
    state.fHoldMissionTimer = null;
  }
}

function setSetupOpen(open) {
  const panel = $("setup-workbench");
  const btn = $("btn-toggle-setup");
  if (!panel || !btn) return;
  panel.classList.toggle("hidden", !open);
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.textContent = open ? "Hide Setup & Mods" : "Configure Setup & Mods ▾";
}

function setCheatOpen(open) {
  const drawer = $("sim-cheat-drawer");
  const btn = $("btn-toggle-cheat");
  if (!drawer || !btn) return;
  drawer.classList.toggle("hidden", !open);
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.textContent = open ? "Hide Cheat Sheet" : "Button Cheat Sheet";
}

function updateSetupSummary() {
  const el = $("setup-summary");
  if (!el) return;
  const triTag = state.stockDsp || state.prebuiltDsp ? " (Tri-MCU)" : "";
  const fwText =
    state.stockMain && state.stockPanel
      ? state.hasCachedFirmware && state.stockMainIsVerified && state.stockPanelIsVerified
        ? `Firmware: cached${triTag}`
        : `Firmware: ready${triTag}`
      : "Firmware: waiting";
  let packText;
  if (state.selectionError) {
    packText = "Invalid selection";
  } else if (state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp) {
    packText = "Custom .bin/.SFL";
  } else {
    const activePreset = ACTIVE_PRESETS.find((p) => p.id === state.selectedPresetId);
    if (activePreset && state.extraPatchJsonFiles.length === 0) {
      packText = activePreset.shortLabel.replace(/^★\s*/, "");
    } else if (state.selectedPatchIds.size + state.extraPatchJsonFiles.length === 0) {
      packText = "Stock Only";
    } else {
      packText = `Custom (${catalogChoiceIds(state.selectedPatchIds).length + state.extraPatchJsonFiles.length} mods)`;
    }
  }
  el.textContent = `${fwText} · Pack: ${packText}`;
  const onbPack = $("onboarding-pack-summary");
  if (onbPack) {
    onbPack.textContent = `Selected pack: ${packText}`;
  }
  const flasherLink = $("link-sim-to-flasher");
  if (flasherLink) {
    const hasCustom = state.extraPatchJsonFiles.length > 0;
    const blocked = Boolean(state.selectionError || state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp);
    const links = selectionLinks(state.selectedPatchIds, { blocked, hasCustom });
    const href = simulatorFlasherHref(state, links.flash.href);
    setRecipeHref(flasherLink, href);
    flasherLink.textContent = hasCustom ? "Review catalog mods only →" : "Install Firmware →";
  }
}

function setGuidedNote(msg, cls = "") {
  const el = $("guided-note");
  el.textContent = msg;
  el.className = "status-line" + (cls ? ` ${cls}` : "");
}

function appendCatLog(line) {
  const el = $("cat-log");
  el.textContent = (el.textContent ? el.textContent + "\n" : "") + line;
  el.scrollTop = el.scrollHeight;
}

function targetSlots(originSlot) {
  if (originSlot === "shared") {
    if (state.viewMode === "stock") {
      return state.slots[0].active ? [0] : [];
    }
    if (state.viewMode === "patched") {
      return state.slots[1].active ? [1] : [];
    }
    return [0, 1].filter((s) => state.slots[s].active);
  }
  if (state.viewMode === "both" && $("chk-sync").checked && state.slots[0].active && state.slots[1].active) {
    return [0, 1];
  }
  return state.slots[originSlot]?.active ? [originSlot] : [];
}

function isKeyPressedOnSlot(slot, keyId) {
  const st = state.slots[slot];
  if (!st || !st.active) return false;
  return (
    st.latched.has(keyId) ||
    st.keyboardHeld.has(keyId) ||
    (st.pointerCounts.get(keyId) || 0) > 0 ||
    st.scheduledReleases.some((r) => r.keyId === keyId)
  );
}

function hasDspOnSlot(slot) {
  if (state.dualDspActive) return slot === 0 || slot === 1;
  return state.dspSlot === slot;
}

function anyDspAttached() {
  return state.dualDspActive || state.dspSlot >= 0;
}

function postWorker(msg, transfer = []) {
  if (!state.worker) return;
  if (state.dualDspActive && state.stockWorker && state.stockWorkerReady) {
    if (typeof msg.slot === "number") {
      if (msg.slot === 0) {
        state.stockWorker.postMessage(msg, transfer);
      } else {
        state.worker.postMessage(msg, transfer);
      }
      return;
    }
    if (msg.type === "push-dsp-rx-iq" && msg.iq instanceof Float32Array) {
      const copy = msg.iq.slice();
      state.stockWorker.postMessage({ ...msg, iq: copy }, [copy.buffer]);
      state.worker.postMessage(msg, transfer);
      return;
    }
    if ((msg.type === "push-dsp-rx-voice" || msg.type === "push-dsp-mic") && msg.pcm instanceof Float32Array) {
      const copy = msg.pcm.slice();
      state.stockWorker.postMessage({ ...msg, pcm: copy }, [copy.buffer]);
      state.worker.postMessage(msg, transfer);
      return;
    }
    state.stockWorker.postMessage(msg);
  }
  state.worker.postMessage(msg, transfer);
}

function callWorkerOn(worker, reqsMap, type, payload = {}, transfer = []) {
  if (!worker) {
    return Promise.reject(new Error("WebAssembly simulator worker is not running"));
  }
  const reqId = state.workerNextReqId++;
  return new Promise((resolve, reject) => {
    reqsMap.set(reqId, { resolve, reject });
    worker.postMessage({ ...payload, type, reqId }, transfer);
  });
}

function callWorker(type, payload = {}, transfer = []) {
  return callWorkerOn(state.worker, state.workerReqs, type, payload, transfer);
}

function callSlotWorker(slot, type, payload = {}, transfer = []) {
  if (slot === 0 && state.dualDspActive && state.stockWorker && state.stockWorkerReady) {
    return callWorkerOn(state.stockWorker, state.stockWorkerReqs, type, payload, transfer);
  }
  return callWorker(type, payload, transfer);
}

async function ensureStockWorker() {
  if (state.stockWorker && state.stockWorkerReady) return true;
  if (state.stockWorkerLoading) return state.stockWorkerLoading;
  if (!state.wasmBytes) return false;
  state.stockWorkerLoading = (async () => {
    const worker = new Worker(SIM_WORKER_URL, { type: "module" });
    state.stockWorker = worker;
    worker.addEventListener("message", (ev) => handleWorkerMessage(ev.data, "stock"));
    worker.addEventListener("error", (ev) => {
      const msg = ev.message || "Stock simulator worker error";
      for (const [, pending] of state.stockWorkerReqs) {
        pending.reject(new Error(msg));
      }
      state.stockWorkerReqs.clear();
      setGlobalStatus(`Stock DSP worker error: ${msg}`, "err");
    });
    const copy = state.wasmBytes.slice();
    await callWorkerOn(
      worker,
      state.stockWorkerReqs,
      "init",
      {
        wasmBytes: copy.buffer,
        versions: state.workerVersions || {},
      },
      [copy.buffer]
    );
    state.stockWorkerReady = true;
    return true;
  })().finally(() => {
    state.stockWorkerLoading = null;
  });
  return state.stockWorkerLoading;
}

function currentMetersConfig() {
  const baseSmeter = Number($("sl-smeter")?.value ?? 53) & 0xff;
  const vddDv = Number($("sl-vdd")?.value ?? 138);
  const vddAdc = Math.max(0, Math.min(255, vddDv));
  const fwd = Number($("sl-fwd")?.value ?? 128) & 0xff;
  const rev = Number($("sl-rev")?.value ?? 32) & 0xff;
  const afPot = Number($("sl-af")?.value ?? 128) & 0xff;
  const fc50Attached = Boolean($("chk-fc50")?.checked);
  const atasAttached = Boolean($("chk-atas")?.checked);
  const rawSwr10 =
    fwd > rev
      ? Math.max(10, Math.min(99, Math.round((10 * (fwd + rev)) / (fwd - rev))))
      : 99;
  return { baseSmeter, vddDv, vddAdc, fwd, rev, afPot, fc50Attached, rawSwr10, atasAttached };
}

function currentCwKeyState() {
  const snap = state.cwInput.snapshot();
  const targets = targetSlots("shared");
  return [0, 1].map((s) => ({
    slot: s,
    dot: Boolean(targets.includes(s) && snap.cwDot),
    dash: Boolean(targets.includes(s) && snap.cwDash),
    txReq: false,
  }));
}

function getSlotSimMs(slot) {
  return state.slotSnaps[slot]?.simMs ?? 0;
}

function syncKeyState(slot, keyId) {
  if (!state.workerReady || !state.slots[slot].active) return;
  postWorker({ type: "set-key", slot, keyId, pressed: isKeyPressedOnSlot(slot, keyId) });
}

function syncPttState(slot) {
  const st = state.slots[slot];
  if (!st || !st.active) return false;
  const active = Boolean(st.pttLatched || st.keyboardPtt || st.midiPtt);
  if (st.ptt !== active) {
    st.ptt = active;
    if (state.workerReady) {
      postWorker({ type: "set-ptt", slot, micPtt: active, dataPtt: false });
    }
    return true;
  }
  return false;
}

function bumpLatchGen(st, keyId) {
  const next = (st.latchGen.get(keyId) || 0) + 1;
  st.latchGen.set(keyId, next);
  return next;
}

function clearSlotInputs(slot) {
  const st = state.slots[slot];
  const keysToRelease = new Set([
    ...st.latched,
    ...st.keyboardHeld,
    ...st.pointerCounts.keys(),
    ...st.scheduledReleases.map((r) => r.keyId),
  ]);
  st.oneShotKeyId = null;
  for (const k of keysToRelease) {
    bumpLatchGen(st, k);
  }
  st.latched.clear();
  st.keyboardHeld.clear();
  st.pointerCounts.clear();
  st.scheduledReleases = [];
  st.scheduledActions = [];
  st.ptt = false;
  st.pttLatched = false;
  st.keyboardPtt = false;
  st.midiPtt = false;
  if (state.workerReady) {
    postWorker({ type: "clear-slot-inputs", slot, keys: [...keysToRelease] });
  }
}

function isSlotInCwMode(slot) {
  if (!state.workerReady || !state.slots[slot]?.active) return false;
  const rxMode = state.slotSnaps[slot]?.rxMode;
  return rxMode === 2 || rxMode === 7;
}

function isSlotKyrEnabled(slot) {
  if (!state.workerReady || !state.slots[slot]?.active) return false;
  return Boolean(state.slotSnaps[slot]?.kyrOn);
}

function syncCwKeyToActiveSlots() {
  const snap = state.cwInput.snapshot();
  state.cwDot = snap.cwDot;
  state.cwDash = snap.cwDash;
  const dotBtn = $("btn-cw-dot");
  const dashBtn = $("btn-cw-dash");
  if (dotBtn) dotBtn.classList.toggle("ptt-on", snap.cwDot);
  if (dashBtn) dashBtn.classList.toggle("ptt-on", snap.cwDash);
  if (!state.workerReady) return;
  const targets = targetSlots("shared");
  let pttChanged = false;
  let patchedPttTurnedOn = false;
  for (let s = 0; s < 2; s++) {
    if (!state.slots[s].active) continue;
    const activeTarget = targets.includes(s);
    postWorker({
      type: "set-cw-key",
      slot: s,
      dot: Boolean(activeTarget && snap.cwDot),
      dash: Boolean(activeTarget && snap.cwDash),
      txReq: false,
    });
    const nextMidiPtt = Boolean(activeTarget && snap.midiPtt);
    const wasPtt = state.slots[s].ptt;
    state.slots[s].midiPtt = nextMidiPtt;
    if (syncPttState(s)) {
      pttChanged = true;
      if (s === 1 && !wasPtt && state.slots[s].ptt) {
        patchedPttTurnedOn = true;
      }
    }
  }
  if (patchedPttTurnedOn) {
    recordUserInteraction({ type: "ptt-on" });
  }
  if (pttChanged) {
    refreshButtonHighlights();
  }
}

function clearKeyboardCwPaddles() {
  state.keyboardPaddleRoles.clear();
  const prev = state.cwInput.snapshot().sources.keyboard;
  if (prev.dit || prev.dah || prev.straight || prev.ptt) {
    state.cwInput.clearSource("keyboard");
    syncCwKeyToActiveSlots();
  }
}

function releaseAllChordsAndLatches({ clearPtt = false } = {}) {
  state.keyboardPaddleRoles.clear();
  for (let s = 0; s < 2; s++) {
    if (!state.slots[s].active) continue;
    const st = state.slots[s];
    const keys = new Set([...st.latched, ...st.keyboardHeld]);
    st.oneShotKeyId = null;
    for (const k of keys) {
      bumpLatchGen(st, k);
    }
    st.latched.clear();
    st.keyboardHeld.clear();
    for (const k of keys) {
      syncKeyState(s, k);
    }
    if (clearPtt) {
      st.pttLatched = false;
      st.midiPtt = false;
    }
    st.keyboardPtt = false;
    syncPttState(s);
  }
  if (clearPtt) {
    state.cwInput.clearAll();
    if (state.midiLearnRole) {
      state.midiLearnRole = null;
      renderCwKeyerSettingsUi();
    }
  } else {
    state.cwInput.clearSource("keyboard");
  }
  syncCwKeyToActiveSlots();
  refreshButtonHighlights();
}

function armOneShotShift(scope, keyId) {
  if (!state.running || state.booting) return;
  const slots = targetSlots(scope);
  if (slots.length === 0) return;

  // Clicking an already-armed one-shot button on the target scope releases it
  if (slots.every((s) => state.slots[s].oneShotKeyId === keyId)) {
    for (const s of slots) {
      const st = state.slots[s];
      st.oneShotKeyId = null;
      bumpLatchGen(st, keyId);
      if (st.latched.delete(keyId)) {
        syncKeyState(s, keyId);
      }
    }
    refreshButtonHighlights();
    return;
  }

  for (const s of slots) {
    const st = state.slots[s];
    if (st.oneShotKeyId !== null && st.oneShotKeyId !== keyId) {
      const prevKey = st.oneShotKeyId;
      st.oneShotKeyId = null;
      bumpLatchGen(st, prevKey);
      if (st.latched.delete(prevKey)) {
        syncKeyState(s, prevKey);
      }
    }
    st.oneShotKeyId = keyId;
    bumpLatchGen(st, keyId);
    st.latched.add(keyId);
    syncKeyState(s, keyId);
  }
  if (keyId === KEY_IDS.F && slots.includes(1)) {
    recordUserInteraction({ type: "f-shift" });
  }
  refreshButtonHighlights();
}

function maybeReleaseOneShotAfterKey(targetKeyId, releasedSlots) {
  for (const s of releasedSlots) {
    if (!state.slots[s]?.active) continue;
    const st = state.slots[s];
    const shiftKeyId = st.oneShotKeyId;
    if (shiftKeyId === null) continue;
    const shouldRelease =
      (shiftKeyId === KEY_IDS.F && ONE_SHOT_F_TARGETS.has(targetKeyId)) ||
      (shiftKeyId === KEY_IDS.FAST && ONE_SHOT_FAST_TARGETS.has(targetKeyId));
    if (!shouldRelease) continue;

    st.oneShotKeyId = null;
    const releaseGen = bumpLatchGen(st, shiftKeyId);
    const nowMs = getSlotSimMs(s);
    // Keep shift held ~80ms past chord target release so firmware registers cleanly
    st.scheduledActions.push({
      atMs: nowMs + 80,
      run: (slot) => {
        if (state.slots[slot].latchGen.get(shiftKeyId) !== releaseGen) return;
        state.slots[slot].latched.delete(shiftKeyId);
        syncKeyState(slot, shiftKeyId);
        refreshButtonHighlights();
      },
    });
  }
}

function applyMetersToActiveSlots() {
  const m = currentMetersConfig();

  $("val-smeter").textContent = formatSMeter(m.baseSmeter);
  $("val-vdd").textContent = formatVoltage(m.vddDv);
  $("val-fwd").textContent = formatTxPower(m.fwd);
  $("val-rev").textContent = formatSwr(m.fwd, m.rev);
  if ($("val-af")) {
    $("val-af").textContent = `${Math.round((m.afPot / 255) * 100)}%`;
  }
  const afPct = `${Math.round((m.afPot / 255) * 100)}%`;
  for (const el of document.querySelectorAll(".fp-af-range")) {
    if (Number(el.value) !== m.afPot) el.value = String(m.afPot);
  }
  for (const el of document.querySelectorAll(".fp-af-val")) {
    el.textContent = afPct;
  }

  if (!state.workerReady) return;
  state.dspAudioNoisePct = Math.round((m.baseSmeter / 255) * 100);
  syncDspAudioWorkerConfig();
  postWorker({
    type: "set-meters-config",
    config: {
      baseSmeter: m.baseSmeter,
      vddAdc: m.vddAdc,
      fwd: m.fwd,
      rev: m.rev,
      afPot: m.afPot,
      fc50Attached: m.fc50Attached,
      rawSwr10: m.rawSwr10,
      atasAttached: m.atasAttached,
    },
    force: Boolean(state.running && !state.booting),
  });
}

function renderSignalPresets() {
  const host = $("signal-presets");
  if (!host) return;
  host.innerHTML = "";
  for (const preset of SIGNAL_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-tiny signal-preset-btn";
    btn.textContent = preset.label;
    btn.title = preset.description;
    btn.addEventListener("click", () => {
      if (preset.values.smeter !== undefined) $("sl-smeter").value = String(preset.values.smeter);
      if (preset.values.vdd !== undefined) $("sl-vdd").value = String(preset.values.vdd);
      if (preset.values.fwd !== undefined) $("sl-fwd").value = String(preset.values.fwd);
      if (preset.values.rev !== undefined) $("sl-rev").value = String(preset.values.rev);
      applyMetersToActiveSlots();
    });
    host.appendChild(btn);
  }
}

/* ── Interactive "Try It Yourself" Hands-On Mini-Missions ──────────────── */

const GUIDED_TAB_SUBTITLES = {
  demos: "One-click animated demos — watch the buttons and knobs move as each mod runs:",
  missions: "Operate the virtual radio directly — missions check off automatically:",
  settings: "Live Menu 19-xx & preset toggles — changes run real EX CAT commands on the Patched radio:",
};

function setGuidedTab(tabName) {
  const prevTab = state.guidedTab;
  state.guidedTab = tabName === "missions" ? "missions" : tabName === "settings" ? "settings" : "demos";
  const panelDemos = $("panel-demos");
  const panelMissions = $("panel-missions");
  const panelSettings = $("panel-preset-settings");
  if (panelDemos) panelDemos.classList.toggle("hidden", state.guidedTab !== "demos");
  if (panelMissions) panelMissions.classList.toggle("hidden", state.guidedTab !== "missions");
  if (panelSettings) panelSettings.classList.toggle("hidden", state.guidedTab !== "settings");
  const subtitleEl = $("guided-subtitle");
  if (subtitleEl) {
    subtitleEl.textContent = GUIDED_TAB_SUBTITLES[state.guidedTab];
  }
  for (const btn of document.querySelectorAll(".guided-tab")) {
    const active = btn.dataset.guidedTab === state.guidedTab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }
  if (state.guidedTab === "settings") {
    renderPresetSettingsPanel();
    if (state.running && !state.booting && state.slots[1]?.active && (prevTab !== "settings" || state.patchedCatQueue.length === 0)) {
      queryActivePresetSettingsOverCat();
    }
  }
}

function activePresetIdForSettingsUi() {
  if (state.running) return state.bootedPresetId;
  if (state.extraPatchJsonFiles.length > 0 || state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp) {
    return null;
  }
  return state.selectedPresetId;
}

function setPresetSettingsStatus(msg, cls = "") {
  const el = $("preset-settings-status");
  if (!el) return;
  el.textContent = msg;
  el.className = "status-line" + (cls ? ` ${cls}` : "");
}

function updatePresetSettingsBadge(model) {
  const badge = $("preset-settings-badge");
  if (!badge) return;
  if (state.running && state.autoAppliedPreset && state.autoAppliedPreset.count > 0) {
    badge.textContent = `${state.autoAppliedPreset.presetLabel} · ${state.autoAppliedPreset.count} applied`;
    badge.classList.remove("hidden");
    badge.classList.add("all-done");
    return;
  }
  if (model.allItems.length > 0) {
    badge.textContent = String(model.allItems.length);
    badge.classList.remove("hidden", "all-done");
  } else {
    badge.textContent = "";
    badge.classList.add("hidden");
    badge.classList.remove("all-done");
  }
}

function renderPresetSettingsPanel() {
  const groupsHost = $("preset-settings-groups");
  const summaryEl = $("preset-settings-summary");
  const applyBtn = $("btn-sim-apply-recommended");
  const resetBtn = $("btn-sim-reset-defaults");
  if (!groupsHost) return;

  const installed = displayedPatchIds();
  const presetId = activePresetIdForSettingsUi();
  const model = buildSimPresetSettingsModel(installed, presetId, state.liveMenuValues);
  const interactive = Boolean(state.running && !state.booting && state.slots[1]?.active);
  const autoCmds = interactive ? getAutoApplyProfileCommands(presetId, state.bootedPatchIds) : [];

  updatePresetSettingsBadge(model);

  if (applyBtn) {
    applyBtn.classList.toggle("hidden", !model.isNamedProfile || model.autoApplyCount === 0);
    applyBtn.disabled = !interactive || autoCmds.length === 0;
  }
  if (resetBtn) {
    resetBtn.disabled = !interactive || model.allItems.length === 0;
  }

  if (summaryEl) {
    if (model.allItems.length === 0) {
      summaryEl.textContent =
        "No Menu 19-xx or preset settings apply to the current pack — pick Recommended or enable Menu 19 mods above.";
      summaryEl.className = "status-line";
    } else if (state.running && state.viewMode === "stock") {
      summaryEl.textContent =
        "Switch to Patched Radio or Compare vs. Stock above to test these live settings on the Patched faceplate.";
      summaryEl.className = "status-line";
    } else if (state.running && state.autoAppliedPreset && state.autoAppliedPreset.count > 0) {
      summaryEl.textContent = `${state.autoAppliedPreset.presetLabel} preset defaults (${state.autoAppliedPreset.count}) applied on boot. Change any setting below to test live over virtual CAT.`;
      summaryEl.className = "status-line ok";
    } else {
      summaryEl.textContent =
        "Every change sends a real EX CAT command directly to the Patched radio so you can test the front panel immediately.";
      summaryEl.className = "status-line";
    }
  }

  groupsHost.innerHTML = "";
  for (const group of model.groups) {
    const section = document.createElement("div");
    section.className = "sim-settings-group";
    section.dataset.settingsGroup = group.id;

    const head = document.createElement("div");
    head.className = "sim-settings-group-head";
    const h = document.createElement("strong");
    h.textContent = group.title;
    const sub = document.createElement("span");
    sub.className = "muted small";
    sub.textContent = group.subtitle;
    head.append(h, sub);

    const grid = document.createElement("div");
    grid.className = "sim-settings-grid";

    for (const item of group.items) {
      const card = document.createElement("div");
      card.className = "sim-setting-card" + (item.isModified ? " is-modified" : "");
      card.dataset.menuId = item.menu;
      if (item.summary) card.title = `Menu ${item.menu} ${item.title}: ${item.summary}`;

      const top = document.createElement("div");
      top.className = "sim-setting-top";
      const labelWrap = document.createElement("div");
      labelWrap.className = "sim-setting-label-wrap";
      const code = document.createElement("span");
      code.className = "sim-setting-menu mono";
      code.textContent = item.menu;
      const title = document.createElement("strong");
      title.className = "sim-setting-title";
      title.textContent = item.title;
      labelWrap.append(code, title);
      top.appendChild(labelWrap);

      if (item.hintText) {
        const hint = document.createElement("span");
        hint.className = "sim-setting-hint";
        hint.textContent = item.hintText;
        top.appendChild(hint);
      }

      const desc = document.createElement("p");
      desc.className = "sim-setting-desc muted";
      desc.textContent = item.summary;

      const ctrlWrap = document.createElement("div");
      ctrlWrap.className = "sim-setting-control";

      if (item.controlKind === "segmented") {
        const pills = document.createElement("div");
        pills.className = "sim-setting-pills";
        pills.setAttribute("role", "group");
        pills.setAttribute("aria-label", `Menu ${item.menu} ${item.title}`);
        for (const opt of item.options) {
          const btn = document.createElement("button");
          btn.type = "button";
          const active = item.currentValue === opt.value;
          btn.className = "sim-setting-pill" + (active ? " active" : "");
          btn.textContent = opt.label;
          btn.dataset.menuId = item.menu;
          btn.dataset.value = String(opt.value);
          btn.setAttribute("aria-pressed", active ? "true" : "false");
          if (opt.description) btn.title = opt.description;
          btn.disabled = !interactive;
          btn.addEventListener("click", () => {
            applyLiveMenuSetting(item, opt.value);
          });
          pills.appendChild(btn);
        }
        ctrlWrap.appendChild(pills);
      } else {
        const sel = document.createElement("select");
        sel.className = "sim-setting-select";
        sel.dataset.menuId = item.menu;
        sel.setAttribute("aria-label", `Menu ${item.menu} ${item.title}`);
        sel.disabled = !interactive;
        for (const opt of item.options) {
          const optEl = document.createElement("option");
          optEl.value = String(opt.value);
          optEl.textContent = opt.label;
          if (opt.description) optEl.title = opt.description;
          if (item.currentValue === opt.value) optEl.selected = true;
          sel.appendChild(optEl);
        }
        sel.addEventListener("change", () => {
          const raw = sel.value;
          const match = item.options.find((o) => String(o.value) === raw);
          if (match) applyLiveMenuSetting(item, match.value);
        });
        ctrlWrap.appendChild(sel);
      }

      card.append(top, desc, ctrlWrap);
      grid.appendChild(card);
    }

    section.append(head, grid);
    groupsHost.appendChild(section);
  }
}

function syncPresetSettingsControlValue(menuId, value) {
  const card = $("preset-settings-groups")?.querySelector(`.sim-setting-card[data-menu-id="${menuId}"]`);
  if (!card) return;
  const installed = displayedPatchIds();
  const model = buildSimPresetSettingsModel(installed, activePresetIdForSettingsUi(), state.liveMenuValues);
  const item = model.allItems.find((entry) => entry.menu === menuId);
  if (item) {
    card.classList.toggle("is-modified", value !== item.defaultValue);
  }
  const pills = card.querySelectorAll(".sim-setting-pill");
  if (pills.length > 0) {
    for (const btn of pills) {
      const active = btn.dataset.value === String(value);
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
    return;
  }
  const sel = card.querySelector("select.sim-setting-select");
  if (sel) {
    sel.value = String(value);
  }
}

function spotlightControls(controlIds, inspectControl) {
  if (state.spotlightTimer !== null) {
    clearTimeout(state.spotlightTimer);
    state.spotlightTimer = null;
  }
  for (const el of document.querySelectorAll(".mission-spotlight")) {
    el.classList.remove("mission-spotlight");
  }
  const deckSelector = state.viewMode === "stock" ? "#controls-0" : "#controls-1";
  const deck = document.querySelector(deckSelector);
  if (deck) {
    for (const cid of controlIds) {
      const target = deck.querySelector(`[data-control-id="${cid}"]`);
      if (target) target.classList.add("mission-spotlight");
    }
  }
  if (inspectControl) {
    showInspector(inspectControl);
  }
  state.spotlightTimer = setTimeout(() => {
    state.spotlightTimer = null;
    for (const el of document.querySelectorAll(".mission-spotlight")) {
      el.classList.remove("mission-spotlight");
    }
  }, 3200);
}

function renderMissions(justCompletedTitle = "") {
  const grid = $("missions-grid");
  const badge = $("mission-count-badge");
  const statusEl = $("missions-status");
  if (!grid || !badge || !statusEl) return;

  const active = getActiveMissions(displayedPatchIds());
  const doneCount = active.filter((m) => state.completedMissions.has(m.id)).length;
  badge.textContent = `${doneCount}/${active.length}`;
  badge.classList.toggle("all-done", active.length > 0 && doneCount === active.length);

  grid.innerHTML = "";
  if (active.length === 0) {
    statusEl.textContent =
      "No patched-mod missions apply to the current pack — pick a simulator preset above to try them!";
    statusEl.className = "status-line";
    return;
  }

  for (const m of active) {
    const done = state.completedMissions.has(m.id);
    const card = document.createElement("div");
    card.className = "mission-card" + (done ? " done" : "");

    const top = document.createElement("div");
    top.className = "mission-top";
    const check = document.createElement("span");
    check.className = "mission-check";
    check.textContent = done ? "✓" : "○";
    check.setAttribute("aria-hidden", "true");
    const title = document.createElement("strong");
    title.textContent = m.title;
    top.append(check, title);

    const desc = document.createElement("p");
    desc.className = "mission-desc muted small";
    desc.textContent = m.instruction;

    const actions = document.createElement("div");
    actions.className = "mission-actions";
    const showBtn = document.createElement("button");
    showBtn.type = "button";
    showBtn.className = "btn btn-tiny";
    showBtn.textContent = "Show me where";
    showBtn.addEventListener("click", () => {
      spotlightControls(m.spotlightControls, m.inspectControl);
    });
    const watchBtn = document.createElement("button");
    watchBtn.type = "button";
    watchBtn.className = "btn btn-tiny";
    watchBtn.textContent = "Watch demo";
    watchBtn.disabled = !state.running || state.booting;
    watchBtn.addEventListener("click", () => {
      runGuidedDemo(m.demoId);
    });
    actions.append(showBtn, watchBtn);

    card.append(top, desc, actions);
    grid.appendChild(card);
  }

  if (doneCount === active.length) {
    statusEl.textContent =
      "All hands-on missions complete! Try Compare vs. Stock, or click Menu to explore all 159 FT-891 settings.";
    statusEl.className = "status-line ok";
  } else if (justCompletedTitle) {
    statusEl.textContent = `Nice! Completed: ${justCompletedTitle} (${doneCount}/${active.length})`;
    statusEl.className = "status-line ok";
  } else {
    statusEl.textContent =
      "Operate the radio directly (click controls or use your keyboard) — missions check off automatically.";
    statusEl.className = "status-line";
  }
}

function recordUserInteraction(event) {
  if (!state.running || state.booting || state.viewMode === "stock") return;
  // Count a user push only after the requested tool actually opens.
  if (event.type === "key-press" && event.keyId === KEY_IDS.MULTI_PUSH && !event.fHeld) {
    const tool = state.slotSnaps[1]?.modsTool ?? null;
    if (tool) state.slots[1].scheduledActions.push({
      atMs: getSlotSimMs(1) + 180,
      run: () => {
        if (modIsOpen(tool)) recordUserInteraction({ type: "mods-open", tool });
      },
    });
  }
  const newly = matchMissionsForInteraction(event, state.bootedPatchIds ?? new Set(), state.completedMissions);
  if (newly.length === 0) return;
  for (const id of newly) {
    state.completedMissions.add(id);
  }
  const active = getActiveMissions(displayedPatchIds());
  const lastTitle = active.find((m) => m.id === newly[newly.length - 1])?.title || "";
  renderMissions(lastTitle);
}

/* ── Control Inspector Strip & Dynamic Silkscreen Labels ───────────────── */

function displayedPatchIds() {
  if (state.running) return state.bootedPatchIds ?? new Set();
  return state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp ? new Set() : state.selectedPatchIds;
}

function showInspector(controlId) {
  state.inspectedControlId = controlId;
  const info = getControlInfo(controlId, displayedPatchIds());
  const nameEl = $("inspector-name");
  const keycapEl = $("inspector-keycap");
  const gestureEl = $("inspector-gesture");
  const stockEl = $("inspector-stock");
  const patchedEl = $("inspector-patched");
  if (!nameEl) return;

  nameEl.textContent = info.label;
  if (info.keycap) {
    keycapEl.textContent = info.keycap;
    keycapEl.classList.remove("hidden");
  } else {
    keycapEl.classList.add("hidden");
  }
  gestureEl.textContent = info.gesture || "";
  stockEl.textContent = info.stock;
  patchedEl.textContent = info.patched;
}

function updateFaceplateLegends() {
  const patchSet = state.viewMode === "stock" ? new Set() : displayedPatchIds();
  for (const deck of document.querySelectorAll(".front-panel")) {
    const scope = deck.dataset.scope;
    const activePatches = scope === "0" ? new Set() : patchSet;
    for (const el of deck.querySelectorAll("[data-control-id]")) {
      const cid = el.dataset.controlId;
      const info = getControlInfo(cid, activePatches);
      const subEl = el.querySelector(".fp-sub");
      if (subEl) {
        subEl.dataset.baseSub = info.sublabel || "";
        subEl.dataset.shiftSub = info.shiftSublabel || "";
        subEl.dataset.fastSub = info.fastSublabel || "";
        subEl.textContent = info.sublabel || "";
        subEl.classList.toggle("empty", !info.sublabel);
      }
      el.classList.toggle("mod-enhanced", Boolean(info.modEnhanced));
      if (el.tagName === "BUTTON" && cid === "mode") {
        // In side-by-side Compare mode the shared Mode button still drives Stock (slot 0),
        // so only disable the button when Patched alone has no front-panel mode path.
        const disabled = Boolean(info.disabled) && !(scope === "shared" && state.viewMode === "both");
        el.disabled = disabled;
        el.setAttribute("aria-disabled", String(disabled));
        el.title = info.disabled ? (info.gesture || "") : "";
      }
    }
  }
  if (state.inspectedControlId) {
    showInspector(state.inspectedControlId);
  }
  refreshButtonHighlights();
}

/* ── Distribution Presets, Quick Pack Selector & Checklist ─────────────── */

function matchActivePresetId() {
  if (state.selectionError) return "invalid";
  const ordered = canonicalOrderPatchIds(state.selectedPatchIds).join(",");
  for (const preset of ACTIVE_PRESETS) {
    const pOrd = canonicalOrderPatchIds(preset.patchIds).join(",");
    if (pOrd === ordered) return preset.id;
  }
  return state.selectedPatchIds.size === 0 ? "stock" : "custom";
}

function syncQuickPackSelect() {
  const sel = $("select-quick-pack");
  if (!sel) return;
  sel.innerHTML = "";
  for (const preset of ACTIVE_PRESETS) {
    const opt = document.createElement("option");
    opt.value = preset.id;
    opt.textContent = preset.shortLabel;
    sel.appendChild(opt);
  }
  const stockOpt = document.createElement("option");
  stockOpt.value = "stock";
  stockOpt.textContent = "Stock Only (0 mods)";
  sel.appendChild(stockOpt);

  if (state.selectionError) {
    const invalid = document.createElement("option");
    invalid.value = "invalid";
    invalid.textContent = "Invalid selection";
    invalid.disabled = true;
    sel.appendChild(invalid);
    sel.value = invalid.value;
  } else if (state.selectedPresetId === "custom" || state.extraPatchJsonFiles.length > 0 || state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp) {
    const custOpt = document.createElement("option");
    custOpt.value = "custom";
    custOpt.textContent = `Custom (${catalogChoiceIds(state.selectedPatchIds).length + state.extraPatchJsonFiles.length} mods)`;
    sel.appendChild(custOpt);
    sel.value = "custom";
  } else {
    sel.value = state.selectedPresetId;
  }
}

function renderPresetAndChecklist(noteMsg = "") {
  state.selectedPresetId = matchActivePresetId();

  const bar = $("preset-bar");
  bar.innerHTML = "";
  for (const preset of ACTIVE_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-btn" + (state.selectedPresetId === preset.id ? " active" : "");
    btn.textContent = preset.shortLabel;
    btn.title = preset.description;
    btn.addEventListener("click", () => selectPreset(preset.id));
    bar.appendChild(btn);
  }
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "preset-btn" + (state.selectedPresetId === "stock" ? " active" : "");
  clearBtn.textContent = "Stock Only";
  clearBtn.addEventListener("click", () => {
    selectPreset("stock");
  });
  bar.appendChild(clearBtn);

  const activePreset = ACTIVE_PRESETS.find((p) => p.id === state.selectedPresetId);
  $("preset-desc").textContent = state.selectionError || (activePreset
    ? activePreset.description
    : state.selectedPatchIds.size > 0
      ? `Custom stack: ${catalogChoiceIds(state.selectedPatchIds).length} mod(s) selected.`
      : "No preset mods selected — drop custom .patch.json files or pick a preset above.");

  const list = $("patch-checklist");
  list.innerHTML = "";
  const notices = $("sim-supersessions");
  notices.replaceChildren();
  for (const p of catalogChoices(state.selectedPatchIds)) {
    if (!p.simulatable || isPlumbingPatch(p)) continue;
    appendSupersession(notices, p, state.selectedPatchIds);
    const checked = state.selectedPatchIds.has(p.id);
    const lbl = document.createElement("label");
    lbl.className = "patch-check" + (checked ? " checked" : "");
    lbl.title = `${p.name} (${p.repo}) — ${p.solution}`;

    const left = document.createElement("span");
    left.className = "patch-check-left";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = checked;
    cb.dataset.modId = p.id;
    cb.addEventListener("change", () => {
      const res = togglePatchSelection(state.selectedPatchIds, p.id, cb.checked);
      state.selectedPatchIds = res.nextIds;
      clearSelectionError();
      renderPresetAndChecklist(res.notes.join(" · "));
      const next = list.querySelector(`input[data-mod-id="${p.id}"]`);
      (next || $("preset-bar").querySelector("button")).focus();
    });
    const txt = document.createElement("span");
    txt.textContent = p.supersededBy ? `${p.shortName} · Superseded` : p.shortName;
    if (p.supersededBy || p.hardwareWarning || p.radioNote) txt.className = "patch-warning";
    if (p.hardwareWarning || p.radioNote) {
      txt.append(document.createElement("br"), p.hardwareWarning || p.radioNote);
    }
    left.append(cb, txt);

    const tag = document.createElement("span");
    tag.className = "patch-check-tag " + (p.status === "bench" ? "tag-franco" : "tag-rwj");
    tag.textContent = p.statusLabel;
    tag.title = evidenceDefinition(p.status).summary;

    lbl.append(left, tag);
    list.appendChild(lbl);
  }

  notices.classList.toggle("hidden", !notices.childElementCount);
  $("patch-selection-note").textContent =
    state.selectionError || noteMsg || (state.running ? "Restart the simulator to apply changes. This resets virtual settings." : "");
  $("patch-selection-note").className = "status-line" + (state.selectionError ? " err" : noteMsg || state.running ? " ok" : "");
  syncQuickPackSelect();
  updateSetupSummary();
  updateFaceplateLegends();
  syncControlButtons();
  renderMissions();
  renderPresetSettingsPanel();
}

function clearSelectionError() {
  if (!state.selectionError) return;
  state.selectionError = "";
  $("onboarding-cue")?.classList.add("hidden");
}

function selectPreset(presetId, { autoReboot = false } = {}) {
  if (presetId === "stock") {
    clearSelectionError();
    state.selectedPatchIds.clear();
    renderPresetAndChecklist("Selected Stock Only.");
  } else {
    const preset = ACTIVE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    clearSelectionError();
    state.selectedPatchIds = new Set(preset.patchIds);
    renderPresetAndChecklist(`Selected ${preset.name}.`);
  }
  if (autoReboot && state.stockMain && state.stockPanel && state.workerReady) {
    if (state.booting) {
      state.pendingAutoReboot = true;
    } else {
      bootRadios();
    }
  }
}

/* ── Front-Panel Ergonomic Faceplate & Rotary Knobs ────────────────────── */

function rotateKnobVisual(scope, which, detents) {
  const synced = state.viewMode === "both" && Boolean($("chk-sync")?.checked);
  const scopes = scope === "shared" || synced ? [0, 1] : [scope];
  for (const sc of scopes) {
    if (!state.dialAngles[sc]) continue;
    const angle = (state.dialAngles[sc][which] + detents * 18) % 360;
    state.dialAngles[sc][which] = (angle + 360) % 360;
    const dialEl = document.querySelector(`.rotary-dial[data-scope="${sc}"][data-knob="${which}"]`);
    if (dialEl) {
      dialEl.setAttribute("aria-valuenow", String(state.dialAngles[sc][which] / 18));
      dialEl.style.setProperty("--dial-angle", `${state.dialAngles[sc][which]}deg`);
      dialEl.classList.add("knob-spinning");
      clearTimeout(dialEl._spinTimer);
      dialEl._spinTimer = setTimeout(() => dialEl.classList.remove("knob-spinning"), 220);
    }
  }
}

function stepVfoForScope(scope, delta) {
  if (!state.running || state.booting) return;
  const slots = targetSlots(scope);
  for (const s of slots) {
    postWorker({ type: "turn-dial", slot: s, delta });
  }
  rotateKnobVisual(scope, "vfo", delta > 0 ? 1 : -1);
}

function stepMultiForScope(scope, detent) {
  if (!state.running || state.booting) return;
  const slots = targetSlots(scope);
  for (const s of slots) {
    postWorker({ type: "turn-multi", slot: s, delta: detent });
  }
  rotateKnobVisual(scope, "multi", detent);
  if (slots.includes(1)) {
    recordUserInteraction({
      type: "multi-turn",
      fHeld: isKeyPressedOnSlot(1, KEY_IDS.F),
    });
  }
  // If user is turning MULTI while one-shot [F] is active, update banner to confirm live power adjustment
  if (slots.some((s) => state.slots[s].oneShotKeyId === KEY_IDS.F)) {
    refreshChordBanner(true);
  }
}

function stepRfSqlForScope(scope, delta) {
  if (!state.running || state.booting) return;
  for (const s of targetSlots(scope)) {
    postWorker({ type: "turn-enc3", slot: s, delta });
  }
}

function attachAutoRepeat(buttonEl, actionFn) {
  let delayTimer = null;
  let repeatTimer = null;
  let activePointerId = null;

  const stop = () => {
    clearTimeout(delayTimer);
    clearInterval(repeatTimer);
    delayTimer = null;
    repeatTimer = null;
    activePointerId = null;
    buttonEl.classList.remove("pressed");
  };

  buttonEl.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    if (!state.running || state.booting) return;
    if (activePointerId !== null) return;
    activePointerId = ev.pointerId;
    buttonEl.classList.add("pressed");
    actionFn();
    delayTimer = setTimeout(() => {
      repeatTimer = setInterval(actionFn, 85);
    }, 320);
  });
  buttonEl.addEventListener("pointerup", stop);
  buttonEl.addEventListener("pointerleave", stop);
  buttonEl.addEventListener("pointercancel", stop);
}

function bindHoldableKeyButton(btn, scope, keyId, controlId) {
  let activePointerId = null;
  let pressedSlots = null;

  const inspect = () => showInspector(controlId);
  btn.addEventListener("pointerenter", inspect);
  btn.addEventListener("focus", inspect);

  const setDown = (ev) => {
    ev.preventDefault();
    inspect();
    if (!state.running || state.booting) return;
    const targets = targetSlots(scope);
    if (targets.length === 0) return;

    if (ev.shiftKey) {
      for (const s of targets) {
        const st = state.slots[s];
        bumpLatchGen(st, keyId);
        if (st.latched.has(keyId)) {
          st.latched.delete(keyId);
          if (st.oneShotKeyId === keyId) st.oneShotKeyId = null;
        } else {
          st.latched.add(keyId);
        }
        syncKeyState(s, keyId);
      }
      refreshButtonHighlights();
      return;
    }

    if (activePointerId !== null) return;
    activePointerId = ev.pointerId;
    pressedSlots = targets;
    const fHeldOnPatched = targets.includes(1) && isKeyPressedOnSlot(1, KEY_IDS.F);
    for (const s of targets) {
      const st = state.slots[s];
      st.pointerCounts.set(keyId, (st.pointerCounts.get(keyId) || 0) + 1);
      syncKeyState(s, keyId);
    }
    if (targets.includes(1)) {
      if (keyId === KEY_IDS.F) {
        cancelFHoldMissionTimer();
        state.fHoldMissionTimer = setTimeout(() => {
          state.fHoldMissionTimer = null;
          if (isKeyPressedOnSlot(1, KEY_IDS.F)) {
            recordUserInteraction({ type: "f-shift" });
          }
        }, 300);
      } else {
        recordUserInteraction({ type: "key-press", keyId, fHeld: fHeldOnPatched });
      }
    }
    refreshButtonHighlights();
  };

  const setUp = (ev) => {
    if (pressedSlots === null || ev.pointerId !== activePointerId) return;
    ev.preventDefault();
    const released = pressedSlots;
    activePointerId = null;
    pressedSlots = null;
    if (keyId === KEY_IDS.F) cancelFHoldMissionTimer();
    for (const s of released) {
      const st = state.slots[s];
      const prev = st.pointerCounts.get(keyId) || 0;
      if (prev <= 1) st.pointerCounts.delete(keyId);
      else st.pointerCounts.set(keyId, prev - 1);
      if (state.running && !state.booting) {
        syncKeyState(s, keyId);
      }
    }
    maybeReleaseOneShotAfterKey(keyId, released);
    refreshButtonHighlights();
  };

  btn.addEventListener("pointerdown", setDown);
  btn.addEventListener("pointerup", setUp);
  btn.addEventListener("pointerleave", setUp);
  btn.addEventListener("pointercancel", setUp);
}

function createKeyButton(scope, { id, keyId, label, extraClass = "" }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `fp-btn ${extraClass}`.trim();
  btn.dataset.scope = String(scope);
  btn.dataset.controlId = id;
  if (keyId !== null && keyId !== undefined) {
    btn.dataset.keyId = String(keyId);
  }
  const mainSpan = document.createElement("span");
  mainSpan.className = "fp-main";
  mainSpan.textContent = label;
  const subSpan = document.createElement("span");
  subSpan.className = "fp-sub empty";
  btn.append(mainSpan, subSpan);
  if (keyId !== null && keyId !== undefined) {
    bindHoldableKeyButton(btn, scope, keyId, id);
  }
  return btn;
}

function createRotaryKnobWidget(scope, { which, label, controlId, hasPush = false }) {
  const wrap = document.createElement("div");
  wrap.className = `rotary-widget rotary-${which}`;
  wrap.dataset.controlId = controlId;
  wrap.dataset.scope = String(scope);

  const inspect = () => showInspector(controlId);
  wrap.addEventListener("pointerenter", inspect);
  wrap.addEventListener("focusin", inspect);

  const titleRow = document.createElement("div");
  titleRow.className = "rotary-header";
  const lbl = document.createElement("span");
  lbl.className = "rotary-label";
  lbl.textContent = label;
  const sub = document.createElement("span");
  sub.className = "fp-sub empty";
  titleRow.append(lbl, sub);

  const dialRow = document.createElement("div");
  dialRow.className = "rotary-body";

  const stepDown = document.createElement("button");
  stepDown.type = "button";
  stepDown.className = "fp-btn rotary-step";
  stepDown.textContent = which === "vfo" ? "◄" : "−";
  stepDown.setAttribute("aria-label", which === "vfo" ? "Tune VFO down" : "Turn MULTI counter-clockwise");
  attachAutoRepeat(stepDown, () => {
    inspect();
    if (which === "vfo") stepVfoForScope(scope, -4);
    else stepMultiForScope(scope, -1);
  });

  const dial = document.createElement("div");
  dial.className = "rotary-dial";
  dial.dataset.scope = String(scope);
  dial.dataset.knob = which;
  dial.tabIndex = 0;
  dial.setAttribute("role", "slider");
  dial.setAttribute("aria-label", `${label} rotary dial (drag or scroll)`);
  // The relative encoder has 20 visual detents, not an absolute frequency.
  dial.setAttribute("aria-valuemin", "0");
  dial.setAttribute("aria-valuemax", "19");
  dial.setAttribute("aria-valuenow", String(state.dialAngles[scope][which] / 18));
  dial.style.setProperty("--dial-angle", `${state.dialAngles[scope][which]}deg`);
  dial.addEventListener("keydown", (ev) => {
    if (ev.target !== dial || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (which === "vfo") stepVfoForScope(scope, step * 4);
    else stepMultiForScope(scope, step);
  });

  const ring = document.createElement("div");
  ring.className = "rotary-ring";
  const marker = document.createElement("div");
  marker.className = "rotary-marker";
  ring.appendChild(marker);
  if (which === "vfo") {
    const dimple = document.createElement("div");
    dimple.className = "rotary-dimple";
    ring.appendChild(dimple);
  }
  dial.appendChild(ring);

  if (hasPush) {
    const pushBtn = document.createElement("button");
    pushBtn.type = "button";
    pushBtn.className = "rotary-push-btn";
    pushBtn.dataset.scope = String(scope);
    pushBtn.dataset.keyId = String(KEY_IDS.MULTI_PUSH);
    pushBtn.dataset.controlId = "multi";
    pushBtn.textContent = "PUSH";
    pushBtn.setAttribute("aria-label", "Push MULTI knob (tap or hold to save)");
    bindHoldableKeyButton(pushBtn, scope, KEY_IDS.MULTI_PUSH, "multi");
    dial.appendChild(pushBtn);
  } else {
    const cap = document.createElement("div");
    cap.className = "rotary-cap";
    cap.textContent = "VFO";
    dial.appendChild(cap);
  }

  // Pointer drag on dial outer ring (ignore direct press on center push button)
  let dragPointerId = null;
  let lastX = 0;
  let lastY = 0;
  let accumPx = 0;
  const pxPerDetent = which === "vfo" ? 12 : 16;

  dial.addEventListener("pointerdown", (ev) => {
    if (ev.target && ev.target.closest(".rotary-push-btn")) return;
    ev.preventDefault();
    inspect();
    if (!state.running || state.booting) return;
    dragPointerId = ev.pointerId;
    lastX = ev.clientX;
    lastY = ev.clientY;
    accumPx = 0;
    dial.setPointerCapture?.(ev.pointerId);
    dial.classList.add("dragging");
  });

  dial.addEventListener("pointermove", (ev) => {
    if (dragPointerId !== ev.pointerId) return;
    const dx = ev.clientX - lastX;
    const dy = ev.clientY - lastY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    // Dragging right or up increases value
    accumPx += dx - dy;
    while (Math.abs(accumPx) >= pxPerDetent) {
      const dir = accumPx > 0 ? 1 : -1;
      accumPx -= dir * pxPerDetent;
      if (which === "vfo") stepVfoForScope(scope, dir * 4);
      else stepMultiForScope(scope, dir);
    }
  });

  const endDrag = (ev) => {
    if (dragPointerId !== ev.pointerId) return;
    dragPointerId = null;
    dial.classList.remove("dragging");
  };
  dial.addEventListener("pointerup", endDrag);
  dial.addEventListener("pointercancel", endDrag);

  wrap.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      inspect();
      const dir = ev.deltaY < 0 ? 1 : -1;
      if (which === "vfo") stepVfoForScope(scope, dir * 4);
      else stepMultiForScope(scope, dir);
    },
    { passive: false }
  );

  const stepUp = document.createElement("button");
  stepUp.type = "button";
  stepUp.className = "fp-btn rotary-step";
  stepUp.textContent = which === "vfo" ? "►" : "+";
  stepUp.setAttribute("aria-label", which === "vfo" ? "Tune VFO up" : "Turn MULTI clockwise");
  attachAutoRepeat(stepUp, () => {
    inspect();
    if (which === "vfo") stepVfoForScope(scope, 4);
    else stepMultiForScope(scope, 1);
  });

  dialRow.append(stepDown, dial, stepUp);

  const cue = document.createElement("div");
  cue.className = "rotary-cue";
  cue.textContent = hasPush ? "drag · scroll · click center" : "drag · scroll · hold ◄/►";

  wrap.append(titleRow, dialRow, cue);
  return wrap;
}

function createAfSqlWidget(scope) {
  const wrap = document.createElement("div");
  wrap.className = "fp-af-sql";
  wrap.dataset.scope = String(scope);

  // Outer concentric ring: RF/SQL encoder (PANEL ENC3)
  const sqlRow = document.createElement("div");
  sqlRow.className = "fp-af-sql-row";
  sqlRow.dataset.controlId = "rfsql";
  const inspectSql = () => showInspector("rfsql");
  sqlRow.addEventListener("pointerenter", inspectSql);
  sqlRow.addEventListener("focusin", inspectSql);

  const sqlLabel = document.createElement("span");
  sqlLabel.className = "fp-mini-label";
  sqlLabel.textContent = "RF/SQL";

  const sqlBtns = document.createElement("div");
  sqlBtns.className = "fp-mini-steppers";

  const sqlDown = document.createElement("button");
  sqlDown.type = "button";
  sqlDown.className = "fp-btn fp-mini-step fp-rfsql-step";
  sqlDown.textContent = "−";
  sqlDown.setAttribute("aria-label", "Decrease RF/SQL");
  attachAutoRepeat(sqlDown, () => {
    inspectSql();
    stepRfSqlForScope(scope, -1);
  });

  const sqlUp = document.createElement("button");
  sqlUp.type = "button";
  sqlUp.className = "fp-btn fp-mini-step fp-rfsql-step";
  sqlUp.textContent = "+";
  sqlUp.setAttribute("aria-label", "Increase RF/SQL");
  attachAutoRepeat(sqlUp, () => {
    inspectSql();
    stepRfSqlForScope(scope, 1);
  });

  sqlBtns.append(sqlDown, sqlUp);
  sqlRow.append(sqlLabel, sqlBtns);

  // Inner concentric knob: AF Gain potentiometer (PANEL AN0)
  const afRow = document.createElement("label");
  afRow.className = "fp-af-row";
  afRow.dataset.controlId = "af";
  const inspectAf = () => showInspector("af");
  afRow.addEventListener("pointerenter", inspectAf);
  afRow.addEventListener("focusin", inspectAf);

  const afTop = document.createElement("span");
  afTop.className = "fp-af-head";
  const afLbl = document.createElement("span");
  afLbl.className = "fp-mini-label";
  afLbl.textContent = "AF";
  const afVal = document.createElement("span");
  afVal.className = "fp-af-val mono";
  const initialAf = Number($("sl-af")?.value ?? 128) & 0xff;
  afVal.textContent = `${Math.round((initialAf / 255) * 100)}%`;
  afTop.append(afLbl, afVal);

  const afSlider = document.createElement("input");
  afSlider.type = "range";
  afSlider.className = "fp-af-range";
  afSlider.min = "0";
  afSlider.max = "255";
  afSlider.value = String(initialAf);
  afSlider.setAttribute("aria-label", "AF Gain potentiometer");
  afSlider.addEventListener("input", () => {
    inspectAf();
    const masterAf = $("sl-af");
    if (masterAf) masterAf.value = afSlider.value;
    applyMetersToActiveSlots();
  });

  afRow.append(afTop, afSlider);
  wrap.append(sqlRow, afRow);
  return wrap;
}

function clearSyncPeerHover() {
  for (const el of document.querySelectorAll(".sync-peer-hover")) {
    el.classList.remove("sync-peer-hover");
  }
}

function bindSyncPeerHover(rootEl, scope) {
  if (scope !== 0 && scope !== 1) return;
  const peerId = scope === 0 ? "controls-1" : "controls-0";
  rootEl.addEventListener("pointerover", (ev) => {
    clearSyncPeerHover();
    if (state.viewMode !== "both" || !$("chk-sync")?.checked) return;
    const ctrl = ev.target?.closest?.("[data-control-id]");
    if (!ctrl || !rootEl.contains(ctrl)) return;
    const cid = ctrl.dataset.controlId;
    const peer = $(peerId)?.querySelector(`[data-control-id="${cid}"]`);
    if (peer) peer.classList.add("sync-peer-hover");
  });
  rootEl.addEventListener("pointerleave", clearSyncPeerHover);
}

// IF-CHANGED: Front-panel layout or control changes affect site/web/demo-walkthrough.{mp4,webm}.
// Re-record via `node tools/record-walkthrough.mjs --zip ...` (see CONTRIBUTING.md#recording-the-walkthrough-video).
function buildControlsForScope(scope, rootEl) {
  rootEl.replaceChildren();
  rootEl.dataset.scope = String(scope);

  // ── Physical Yaesu FT-891 Front Panel Chassis ─────────────────────────────
  // Matches the real FT-891 control head geometry:
  //   Top edge (L→R): FT-891 | [QMB M→A A→M V/M A/B BAND FAST] (over LCD) | [PWR/LOCK] (over MAIN DIAL)
  //   Left wing:      AF/SQL (upper) + MULTI push-knob (lower)
  //   Center bay:     TX/BUSY vertical LED + LCD + [F] [A] [B] [C] [CLAR]
  //   Right wing:     Large MAIN DIAL (VFO) with rotating finger dimple
  const chassis = document.createElement("div");
  chassis.className = "fp-chassis";

  // Top-edge recessed key strip aligned with the 3 faceplate zones
  const topEdge = document.createElement("div");
  topEdge.className = "fp-top-edge";
  topEdge.setAttribute("aria-label", "FT-891 top-edge buttons");

  const modelMark = document.createElement("div");
  modelMark.className = "fp-model-mark";
  modelMark.setAttribute("aria-hidden", "true");
  const modelName = document.createElement("span");
  modelName.className = "fp-model-name";
  modelName.textContent = "FT-891";
  const modelSub = document.createElement("span");
  modelSub.className = "fp-model-sub";
  modelSub.textContent = "HF / 50MHz";
  modelMark.append(modelName, modelSub);

  const topKeys = document.createElement("div");
  topKeys.className = "fp-top-keys";
  topKeys.append(
    createKeyButton(scope, { id: "qmb", keyId: KEY_IDS.QMB, label: "QMB", extraClass: "fp-top-key" }),
    createKeyButton(scope, { id: "ma", keyId: KEY_IDS.MA, label: "M→A", extraClass: "fp-top-key" }),
    createKeyButton(scope, { id: "am", keyId: KEY_IDS.AM, label: "A→M", extraClass: "fp-top-key" }),
    createKeyButton(scope, { id: "vm", keyId: KEY_IDS.VM, label: "V/M", extraClass: "fp-top-key" }),
    createKeyButton(scope, { id: "ab", keyId: KEY_IDS.AB, label: "A/B", extraClass: "fp-top-key" }),
    createKeyButton(scope, { id: "band", keyId: KEY_IDS.BAND, label: "BAND", extraClass: "fp-top-key fp-top-key-band" }),
    createKeyButton(scope, { id: "fast", keyId: KEY_IDS.FAST, label: "FAST", extraClass: "fp-top-key" })
  );

  const topPower = document.createElement("div");
  topPower.className = "fp-top-power";
  topPower.appendChild(
    createKeyButton(scope, {
      id: "power",
      keyId: KEY_IDS.POWER,
      label: "PWR",
      extraClass: "fp-top-key fp-key-power",
    })
  );

  topEdge.append(modelMark, topKeys, topPower);
  chassis.appendChild(topEdge);

  // Main front face: Left Wing (AF/SQL + MULTI) | Center Bay (LED + LCD + F/A/B/C/CLAR) | Right Wing (MAIN DIAL)
  const chassisBody = document.createElement("div");
  chassisBody.className = "fp-chassis-body";

  const leftWing = document.createElement("div");
  leftWing.className = "fp-wing-left";
  const afSqlWidget = createAfSqlWidget(scope);
  const multiKnob = createRotaryKnobWidget(scope, {
    which: "multi",
    label: "MULTI",
    controlId: "multi",
    hasPush: true,
  });
  leftWing.append(afSqlWidget, multiKnob);

  const centerBay = document.createElement("div");
  centerBay.className = "fp-center-bay";

  const centerTop = document.createElement("div");
  centerTop.className = "fp-center-top";

  const ledCol = document.createElement("div");
  ledCol.className = "fp-led-col";
  const ledBar = document.createElement("span");
  ledBar.className = "fp-led-bar";
  ledBar.title = "TX (red) / RX Busy (green) front-panel LED";
  const ledLbl = document.createElement("span");
  ledLbl.className = "fp-led-label";
  ledLbl.textContent = "TX/BUSY";
  ledCol.append(ledBar, ledLbl);

  const lcdSlot = document.createElement("div");
  lcdSlot.className = "fp-lcd-slot";

  const lcdMount = document.createElement("div");
  lcdMount.className = "fp-lcd-mount";
  const unitBezel = $(`lcd-bezel-${scope}`);
  if (unitBezel) {
    lcdMount.appendChild(unitBezel);
  }
  lcdSlot.appendChild(lcdMount);
  centerTop.append(ledCol, lcdSlot);
  centerBay.appendChild(centerTop);

  // Under-LCD key row: aligned directly beneath the LCD canvas ([F] under left P1/B zone, [A] [B] [C] [CLAR] directly under the 4 LCD soft-key boxes)
  const underLcdRow = document.createElement("div");
  underLcdRow.className = "fp-under-lcd-row";

  const lcdSoftGroup = document.createElement("div");
  lcdSoftGroup.className = "fp-lcd-aligned-keys";
  lcdSoftGroup.append(
    createKeyButton(scope, { id: "f", keyId: KEY_IDS.F, label: "F", extraClass: "fp-key-f" }),
    createKeyButton(scope, { id: "a", keyId: KEY_IDS.A, label: "A", extraClass: "fp-softkey" }),
    createKeyButton(scope, { id: "b", keyId: KEY_IDS.B, label: "B", extraClass: "fp-softkey" }),
    createKeyButton(scope, { id: "c", keyId: KEY_IDS.C, label: "C", extraClass: "fp-softkey" }),
    createKeyButton(scope, { id: "clar", keyId: KEY_IDS.CLAR, label: "CLAR", extraClass: "fp-softkey" })
  );

  underLcdRow.append(lcdSoftGroup);
  centerBay.appendChild(underLcdRow);

  const rightWing = document.createElement("div");
  rightWing.className = "fp-wing-right";
  const vfoKnob = createRotaryKnobWidget(scope, {
    which: "vfo",
    label: "MAIN DIAL",
    controlId: "vfo",
    hasPush: false,
  });
  rightWing.appendChild(vfoKnob);

  chassisBody.append(leftWing, centerBay, rightWing);
  chassis.appendChild(chassisBody);
  rootEl.appendChild(chassis);

  // ── Separated Simulator Helpers & Hand-Mic Rail ───────────────────────────
  // Non-front-panel conveniences: one-shot chord latches, timed hold macros, and mic PTT.
  const helperRail = document.createElement("div");
  helperRail.className = "fp-helper-rail";
  helperRail.setAttribute("role", "group");
  helperRail.setAttribute("aria-label", "Simulator helpers and microphone controls");

  const railTag = document.createElement("div");
  railTag.className = "fp-helper-tag";
  railTag.textContent = "Simulator & Mic";

  const makeQuickHold = (id, label, keyId, holdMs, extraClass = "") => {
    const b = createKeyButton(scope, { id, keyId: null, label, extraClass: `fp-btn-quick ${extraClass}` });
    b.addEventListener("pointerenter", () => showInspector(id));
    b.addEventListener("focus", () => showInspector(id));
    b.addEventListener("click", () => {
      showInspector(id);
      if (!state.running || state.booting) return;
      for (const s of targetSlots(scope)) {
        const nowMs = getSlotSimMs(s);
        state.slots[s].scheduledReleases.push({ keyId, releaseAtMs: nowMs + holdMs });
        syncKeyState(s, keyId);
      }
      refreshButtonHighlights();
    });
    return b;
  };

  const holdFBtn = createKeyButton(scope, {
    id: "hold-f",
    keyId: null,
    label: "Hold [F]",
    extraClass: "fp-btn-oneshot",
  });
  holdFBtn.dataset.oneshotKeyId = String(KEY_IDS.F);
  holdFBtn.addEventListener("pointerenter", () => showInspector("hold-f"));
  holdFBtn.addEventListener("focus", () => showInspector("hold-f"));
  holdFBtn.addEventListener("click", () => {
    showInspector("hold-f");
    armOneShotShift(scope, KEY_IDS.F);
  });

  const holdFastBtn = createKeyButton(scope, {
    id: "hold-fast",
    keyId: null,
    label: "Hold [FAST]",
    extraClass: "fp-btn-oneshot",
  });
  holdFastBtn.dataset.oneshotKeyId = String(KEY_IDS.FAST);
  holdFastBtn.addEventListener("pointerenter", () => showInspector("hold-fast"));
  holdFastBtn.addEventListener("focus", () => showInspector("hold-fast"));
  holdFastBtn.addEventListener("click", () => {
    showInspector("hold-fast");
    armOneShotShift(scope, KEY_IDS.FAST);
  });

  const pttBtn = createKeyButton(scope, {
    id: "ptt",
    keyId: null,
    label: "PTT TX",
    extraClass: "fp-btn-ptt",
  });
  pttBtn.dataset.pttScope = String(scope);
  pttBtn.addEventListener("pointerenter", () => showInspector("ptt"));
  pttBtn.addEventListener("focus", () => showInspector("ptt"));
  pttBtn.addEventListener("click", () => {
    showInspector("ptt");
    if (!state.running || state.booting) return;
    const targets = targetSlots(scope);
    if (targets.length === 0) return;
    const next = !targets.every((s) => state.slots[s].pttLatched);
    for (const s of targets) {
      state.slots[s].pttLatched = next;
      syncPttState(s);
    }
    if (next && targets.includes(1)) {
      recordUserInteraction({ type: "ptt-on" });
    }
    refreshButtonHighlights();
  });

  const makeHelperGroup = (title, buttons) => {
    const grp = document.createElement("div");
    grp.className = "fp-helper-group";
    const lbl = document.createElement("span");
    lbl.className = "fp-helper-group-label";
    lbl.textContent = title;
    const row = document.createElement("div");
    row.className = "fp-helper-buttons";
    row.append(...buttons);
    grp.append(lbl, row);
    return grp;
  };

  const modeBtn = createKeyButton(scope, {
    id: "mode",
    keyId: null,
    label: "Mode",
    extraClass: "fp-btn-quick",
  });
  modeBtn.addEventListener("pointerenter", () => showInspector("mode"));
  modeBtn.addEventListener("focus", () => showInspector("mode"));
  modeBtn.addEventListener("click", () => {
    showInspector("mode");
    if (!state.running || state.booting) return;
    let unavailableNoted = false;
    for (const s of targetSlots(scope)) {
      const slotPatches = s === 0 ? new Set() : (state.bootedPatchIds || displayedPatchIds());
      const strategy = modeHelperStrategy(slotPatches);
      if (strategy === "hold-band") {
        const nowMs = getSlotSimMs(s);
        state.slots[s].scheduledReleases.push({ keyId: KEY_IDS.BAND, releaseAtMs: nowMs + 1200 });
        syncKeyState(s, KEY_IDS.BAND);
      } else if (strategy === "mods-mode") {
        openModsModeHelper();
      } else if (!unavailableNoted) {
        unavailableNoted = true;
        setGuidedNote(
          "Band Up/Down v3.0 suppresses long-press [BAND] without MODS → MODE. Use CAT Console MD0<mode>; (e.g. MD02; for USB) or add Mode & Sideband Select + a MODS tool.",
          "err"
        );
      }
    }
    refreshButtonHighlights();
  });

  helperRail.append(
    railTag,
    makeHelperGroup("Chords", [holdFBtn, holdFastBtn]),
    makeHelperGroup("Macros", [
      makeQuickHold("menu", "Menu", KEY_IDS.F, 2100),
      modeBtn,
    ]),
    makeHelperGroup("Mic", [pttBtn])
  );

  rootEl.appendChild(helperRail);
  bindSyncPeerHover(rootEl, scope);
}

function wireLcdHotspots() {
  for (const group of document.querySelectorAll(".lcd-softkey-hotspots")) {
    const slot = Number(group.dataset.slot);
    for (const btn of group.querySelectorAll(".lcd-hotspot")) {
      const keyId = Number(btn.dataset.keyId);
      const controlId = btn.dataset.controlId;
      bindHoldableKeyButton(btn, slot, keyId, controlId);
    }
  }
}

function refreshChordBanner(multiTurned = false) {
  const banner = $("chord-banner");
  const text = $("chord-banner-text");
  if (!banner || !text) return;

  const activeSlots = targetSlots("shared");
  const fHeld = activeSlots.some((s) => isKeyPressedOnSlot(s, KEY_IDS.F));
  const fastHeld = activeSlots.some((s) => isKeyPressedOnSlot(s, KEY_IDS.FAST));

  if (activeSlots.some((s) => state.slots[s].oneShotKeyId === KEY_IDS.F || state.slots[s].latched.has(KEY_IDS.F))) {
    banner.classList.remove("hidden");
    const ids = state.viewMode === "stock" ? new Set() : displayedPatchIds();
    text.textContent = multiTurned && ids.has("shift-multi")
      ? "[F] held — turn MULTI to adjust the displayed setting. Press Esc to release."
      : "[F] held — " + shiftHint(ids) + " Press Esc to release.";
  } else if (activeSlots.some((s) => state.slots[s].oneShotKeyId === KEY_IDS.FAST || state.slots[s].latched.has(KEY_IDS.FAST))) {
    banner.classList.remove("hidden");
    const ids = displayedPatchIds();
    text.textContent = state.viewMode !== "stock" && ids.has("band-key")
      ? "[FAST] held — in UP-DN (Menu 19-05), tap [BAND] to step down. Press Esc to release."
      : state.viewMode !== "stock" && ids.has("bandupdown")
      ? "[FAST] held — tap [BAND] to step one band down (auto-releases), or press Esc to cancel."
      : "[FAST] held — press Esc to release.";
  } else if (fHeld || fastHeld) {
    banner.classList.add("hidden");
  } else {
    banner.classList.add("hidden");
  }
}

function refreshButtonHighlights() {
  const sharedSlots = targetSlots("shared");

  // Update each front-panel deck (shared + per-unit)
  for (const deck of document.querySelectorAll(".front-panel")) {
    const scope = deck.dataset.scope;
    const slots = scope === "shared" ? sharedSlots : [Number(scope)];

    const fActive = slots.some((s) => isKeyPressedOnSlot(s, KEY_IDS.F));
    const fastActive = slots.some((s) => isKeyPressedOnSlot(s, KEY_IDS.FAST));
    deck.classList.toggle("shift-f-active", fActive);
    deck.classList.toggle("shift-fast-active", fastActive);

    // Swap micro-labels dynamically when [F] or [FAST] is active
    for (const el of deck.querySelectorAll("[data-control-id]")) {
      const subEl = el.querySelector(".fp-sub");
      if (!subEl) continue;
      if (fActive && subEl.dataset.shiftSub) {
        subEl.textContent = subEl.dataset.shiftSub;
        subEl.classList.remove("empty");
      } else if (fastActive && subEl.dataset.fastSub) {
        subEl.textContent = subEl.dataset.fastSub;
        subEl.classList.remove("empty");
      } else {
        subEl.textContent = subEl.dataset.baseSub || "";
        subEl.classList.toggle("empty", !subEl.dataset.baseSub);
      }
    }

    for (const b of deck.querySelectorAll("button[data-key-id]")) {
      const kid = Number(b.dataset.keyId);
      const isLatched = slots.some((s) => state.slots[s]?.latched.has(kid));
      const isPressed = slots.some(
        (s) =>
          (state.slots[s]?.pointerCounts.get(kid) || 0) > 0 ||
          state.slots[s]?.keyboardHeld.has(kid) ||
          state.slots[s]?.scheduledReleases.some((r) => r.keyId === kid)
      );
      b.classList.toggle("latched", isLatched);
      b.classList.toggle("pressed", isPressed);
    }

    for (const b of deck.querySelectorAll("button[data-oneshot-key-id]")) {
      const kid = Number(b.dataset.oneshotKeyId);
      const armed = slots.some(
        (s) => state.slots[s]?.oneShotKeyId === kid || state.slots[s]?.latched.has(kid)
      );
      b.classList.toggle("latched", armed);
      b.setAttribute("aria-pressed", armed ? "true" : "false");
    }

    for (const b of deck.querySelectorAll("button[data-ptt-scope]")) {
      const pttOn = slots.some((s) => state.slots[s]?.ptt);
      b.classList.toggle("ptt-on", pttOn);
      b.setAttribute("aria-pressed", pttOn ? "true" : "false");
    }
  }

  // Also mirror pressed/latched feedback on clickable LCD hotspots
  for (const group of document.querySelectorAll(".lcd-softkey-hotspots")) {
    const slot = Number(group.dataset.slot);
    for (const b of group.querySelectorAll(".lcd-hotspot")) {
      const kid = Number(b.dataset.keyId);
      b.classList.toggle("active", isKeyPressedOnSlot(slot, kid));
    }
  }

  refreshChordBanner();
}

/* ── LCD & Telemetry Rendering ─────────────────────────────────────────── */

function renderSlotLcd(slot, compareFb = null, compareWrites = -1) {
  const snap = state.slotSnaps[slot];
  if (!snap) return;
  const themeName = $("select-theme").value || "cyan";
  const renderKey = `${snap.lcdWrites}:${compareFb ? compareWrites : -1}:${themeName}`;
  if (state.lcdRenderKey[slot] === renderKey) return;
  state.lcdRenderKey[slot] = renderKey;

  const canvas = $(`lcd-${slot}`);
  const ctx = canvas.getContext("2d");
  const fb = state.lcdFbs[slot];
  const theme = LCD_THEMES[themeName] || LCD_THEMES.cyan;
  let img = state.lcdImgCache[slot];
  if (!img) {
    img = ctx.createImageData(LCD_W * LCD_SCALE, LCD_H * LCD_SCALE);
    state.lcdImgCache[slot] = img;
  }
  const data = img.data;
  const W = LCD_W * LCD_SCALE;

  for (let y = 0; y < LCD_H; y++) {
    const page = y >> 3;
    const bit = 1 << (y & 7);
    const rowOff = page * LCD_W;
    for (let x = 0; x < LCD_W; x++) {
      const lit = (fb[rowOff + x] & bit) !== 0;
      const otherLit = compareFb ? (compareFb[rowOff + x] & bit) !== 0 : lit;
      const isAdded = compareFb !== null && lit && !otherLit;
      const rgb = isAdded ? theme.diff : lit ? theme.fg : theme.bg;
      for (let dy = 0; dy < LCD_SCALE; dy++) {
        const py = (y * LCD_SCALE + dy) * W;
        for (let dx = 0; dx < LCD_SCALE; dx++) {
          const idx = (py + x * LCD_SCALE + dx) * 4;
          data[idx] = rgb[0];
          data[idx + 1] = rgb[1];
          data[idx + 2] = rgb[2];
          data[idx + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

function renderSlotTelemetry(slot) {
  const snap = state.slotSnaps[slot];
  if (!snap) return;

  const timeText = `${(snap.simMs / 1000).toFixed(2)}s`;
  const vddText = `${(snap.vddDv / 10).toFixed(1)}V`;
  const rxOn = (snap.leds & 0x80) !== 0 && !snap.txActive;
  const txOn = (snap.leds & 0x40) !== 0 || snap.txActive;
  const mc = state.metaTextCache[slot];

  if (mc.time !== timeText) {
    mc.time = timeText;
    $(`meta-time-${slot}`).textContent = timeText;
  }
  if (mc.vdd !== vddText) {
    mc.vdd = vddText;
    $(`meta-vdd-${slot}`).textContent = vddText;
  }
  if (mc.rxOn !== rxOn) {
    mc.rxOn = rxOn;
    $(`led-rx-${slot}`).classList.toggle("rx-on", rxOn);
    $(`controls-${slot}`)?.querySelector(".fp-led-bar")?.classList.toggle("rx-on", rxOn);
  }
  if (mc.txOn !== txOn) {
    mc.txOn = txOn;
    $(`led-tx-${slot}`).classList.toggle("tx-on", txOn);
    $(`controls-${slot}`)?.querySelector(".fp-led-bar")?.classList.toggle("tx-on", txOn);
  }

  // Only repaint the DSP debug tiles if the Bench Tools drawer is open and a throttled bench snapshot arrived
  const benchDrawer = $("bench-tools-drawer");
  if (benchDrawer && !benchDrawer.open) return;
  const bench = state.benchSnaps[slot];
  if (!bench || !state.benchDirty[slot]) return;
  state.benchDirty[slot] = false;

  const rxModeName = DSP_MODE_NAMES[snap.rxMode] || `0x${snap.rxMode.toString(16)}`;
  const txModeName = DSP_MODE_NAMES[bench.txMode] || `0x${bench.txMode.toString(16)}`;
  const fcLabel = !bench.fcAttached
    ? "OFF"
    : bench.fcWait
      ? `WAIT (${bench.fcSwr10 >= 10 ? `${(bench.fcSwr10 / 10).toFixed(1)}:1` : bench.fcCmds})`
      : bench.fcMatched
        ? `MATCH ${(bench.fcSwr10 / 10).toFixed(1)}:1 (${bench.fcMem}m)`
        : bench.fcBypassed && bench.fcSwr10 >= 10
          ? `BYP ${(bench.fcSwr10 / 10).toFixed(1)}:1`
          : `ON (${bench.fcCmds})`;
  const atasDirTag = bench.atasDir === 1 ? "UP" : bench.atasDir === 2 ? "DN" : "IDLE";
  const atasLabel = !bench.atasAttached
    ? "OFF"
    : `${(bench.atasPosUm / 1000).toFixed(1)}mm ${atasDirTag} ${(bench.atasSwr10 / 10).toFixed(1)}:1`;
  const dvsLabel = formatDvsTelemetry(snap.dvs);
  const dspRtTiles = formatDspRtTelemetry(
    bench.dspRt,
    state.dualDspActive
      ? slot === 0
        ? state.stockDspJitStatus
        : state.dspJitStatus
      : state.dspSlot === slot
        ? state.dspJitStatus
        : null
  );
  const esc = (t) =>
    String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rtHtml = dspRtTiles
    .map((tile) => {
      const cls = tile.tone ? `dsp-kv dsp-kv-${tile.tone}` : "dsp-kv";
      const titleAttr = tile.title ? ` title="${esc(tile.title)}"` : "";
      return `<div class="${cls}"${titleAttr}><strong>${esc(tile.label)}</strong> ${esc(tile.value)}</div>`;
    })
    .join("");

  const dspEl = $(`dsp-${slot}`);
  dspEl.innerHTML =
    rtHtml +
    `<div class="dsp-kv"><strong>STATE</strong> ${snap.txActive ? "TX" : "RX"}</div>` +
    `<div class="dsp-kv"><strong>MODE</strong> ${rxModeName}/${txModeName}</div>` +
    `<div class="dsp-kv"><strong>WIDTH</strong> L:${bench.wLsb} U:${bench.wUsb} C:${bench.wCw}</div>` +
    `<div class="dsp-kv"><strong>SHIFT</strong> ${snap.ifShift * 10 >= 0 ? "+" : ""}${snap.ifShift * 10}Hz</div>` +
    `<div class="dsp-kv"><strong>PITCH</strong> ${snap.cwPitch}Hz</div>` +
    `<div class="dsp-kv"><strong>DNR/NB</strong> ${snap.dnr}/${bench.nb}</div>` +
    `<div class="dsp-kv"><strong>NOTCH</strong> DNF:${bench.dnf} M:${bench.notch}</div>` +
    `<div class="dsp-kv"><strong>DSP CMDS</strong> ${bench.cmds}</div>` +
    `<div class="dsp-kv" title="Watchdog kicks (MAIN / PANEL) · peak gap ${bench.wdtMainGap}/${bench.wdtPanelGap} ms"><strong>WDT</strong> ${bench.wdtMain}/${bench.wdtPanel}</div>` +
    `<div class="dsp-kv" title="Virtual FC-50 external tuner on MAIN SCI6"><strong>FC-50</strong> ${fcLabel}</div>` +
    `<div class="dsp-kv" title="Virtual ATAS-120A motorized antenna (0–500 mm whip extension & live SWR)"><strong>ATAS</strong> ${atasLabel}</div>` +
    `<div class="dsp-kv" title="Virtual DVS voice memories (CH1–CH5)"><strong>DVS</strong> ${dvsLabel}</div>`;
  renderDvsMemoriesPanel();
}

function hasDspForViewMode(mode = state.viewMode) {
  return Boolean(mode === "stock" ? state.stockDsp : state.prebuiltDsp || state.stockDsp);
}

function wantsDualDspCompare(mode = state.viewMode) {
  return Boolean(
    state.dualDspCompare &&
      mode === "both" &&
      state.stockDsp &&
      (state.prebuiltDsp || state.stockDsp)
  );
}

function shouldRebootForCurrentDspView(mode = state.viewMode) {
  const wantDual = wantsDualDspCompare(mode);
  if (wantDual !== state.dualDspActive) return true;
  if (wantDual) return false;
  return shouldRebootForDspViewChange(mode, state.dspSlot, hasDspForViewMode(mode));
}

function reconcilePendingBootOrDspView() {
  if (
    state.pendingAutoReboot ||
    shouldRebootForCurrentDspView(state.viewMode)
  ) {
    state.pendingAutoReboot = false;
    bootRadios();
    return true;
  }
  return false;
}

function setViewMode(mode) {
  if (mode !== "patched" && mode !== "both" && mode !== "stock") return;
  const prevAudioSlot = activeAudioSlot();
  if (state.viewMode !== mode) {
    releaseAllChordsAndLatches({ clearPtt: false });
  }
  state.viewMode = mode;
  if (activeAudioSlot() !== prevAudioSlot) {
    stopDvsAudioPlayback();
  }
  updateViewLayout();
  updateFaceplateLegends();
  syncCwKeyToActiveSlots();
  postWorker({
    type: "set-ui-state",
    viewMode: state.viewMode,
    benchOpen: Boolean($("bench-tools-drawer")?.open),
  });
  if (state.running && !state.booting) {
    if (shouldRebootForCurrentDspView(mode)) {
      bootRadios();
      return;
    }
    syncDspAudioWorkerConfig();
    renderVisibleNow();
  }
}

function scheduleRender() {
  if (state.renderPending) return;
  state.renderPending = true;
  state.rafId = requestAnimationFrame(() => {
    state.renderPending = false;
    state.rafId = null;
    renderVisibleNow();
  });
}

function renderVisibleNow() {
  const mode = state.viewMode;
  const visibleSlots = mode === "stock" ? [0] : mode === "patched" ? [1] : [0, 1];
  const benchOpen = Boolean($("bench-tools-drawer")?.open);
  const showDiff =
    $("chk-diff").checked && visibleSlots.includes(0) && visibleSlots.includes(1);
  const stockFb = showDiff && state.slots[0].active && state.slotSnaps[0] ? state.lcdFbs[0] : null;
  const stockWrites = showDiff && state.slotSnaps[0] ? state.slotSnaps[0].lcdWrites : -1;
  if (visibleSlots.includes(0) && state.slots[0].active) {
    renderSlotLcd(0, null, -1);
  }
  if (visibleSlots.includes(1) && state.slots[1].active) {
    renderSlotLcd(1, stockFb, stockWrites);
  }
  const telemetrySlots = benchOpen ? [0, 1] : visibleSlots;
  for (const s of telemetrySlots) {
    if (state.slots[s].active) {
      renderSlotTelemetry(s);
    }
  }
}

function updateViewLayout() {
  const mode = state.viewMode;
  const grid = $("radios-grid");
  const u0 = $("unit-0");
  const u1 = $("unit-1");
  const compareOpts = $("compare-options");
  const nudgeBtn = $("btn-nudge-compare");
  const guidedSub = $("guided-subtitle");
  const synced = mode === "both" && Boolean($("chk-sync")?.checked);

  for (const btn of document.querySelectorAll("#mode-segmented .mode-seg")) {
    const active = btn.dataset.view === mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }

  compareOpts.classList.toggle("hidden", mode !== "both");
  if (nudgeBtn) {
    nudgeBtn.classList.toggle("hidden", mode === "both");
  }
  if (guidedSub) {
    guidedSub.textContent =
      mode === "both"
        ? "One-click animated demos comparing Stock (top) vs. Patched (bottom):"
        : "One-click animated demos — watch the buttons and knobs move as each mod runs:";
  }

  grid.classList.remove("hidden");
  grid.classList.toggle("single", mode !== "both");
  grid.classList.toggle("synced", synced);
  u0.classList.toggle("hidden", mode === "patched");
  u1.classList.toggle("hidden", mode === "stock");
  $("sync-badge-0")?.classList.toggle("hidden", !synced);
  $("sync-badge-1")?.classList.toggle("hidden", !synced);
  clearSyncPeerHover();
  syncControlButtons();
}

function syncControlButtons() {
  const readyToBoot = Boolean(!state.selectionError && !state.booting && state.workerReady && state.stockMain && state.stockPanel);
  const interactive = Boolean(state.running && !state.booting);
  const bootBtn = $("btn-boot");
  bootBtn.disabled = !readyToBoot;
  bootBtn.textContent = state.running ? "Restart simulator (reset settings)" : "Start simulator";
  bootBtn.title = state.running
    ? "Restart with fresh settings (uses instant post-boot snapshot when cached; Shift+click for full cold boot from reset)"
    : "Start the simulator (uses instant post-boot snapshot on repeat boots; Shift+click for full cold boot from reset)";
  const onbBoot = $("btn-onboarding-boot");
  if (onbBoot) {
    onbBoot.disabled = !readyToBoot;
    onbBoot.classList.toggle("hidden", !(state.stockMain && state.stockPanel));
  }
  const setupBoot = $("btn-setup-boot");
  if (setupBoot) {
    setupBoot.disabled = !readyToBoot;
    setupBoot.textContent = state.running ? "Restart with selected mods (reset virtual settings)" : "Start with selected mods";
  }
  $("btn-pause").disabled = !interactive;
  $("btn-power-cycle").disabled = !interactive;
  if ($("btn-audio")) $("btn-audio").disabled = !interactive;
  if ($("btn-mic")) $("btn-mic").disabled = !interactive || state.micBusy;
  if ($("btn-dsp-wav")) $("btn-dsp-wav").disabled = !interactive || !anyDspAttached();
  if ($("btn-kiwi-connect")) {
    $("btn-kiwi-connect").disabled = !state.kiwiActive && (!interactive || !anyDspAttached());
    $("btn-kiwi-connect").textContent = state.kiwiActive ? "Disconnect KiwiSDR" : "Connect KiwiSDR";
  }
  if ($("dual-dsp-audio-wrap")) {
    $("dual-dsp-audio-wrap").classList.toggle("hidden", !(state.dualDspActive && state.viewMode === "both"));
  }
  updateDspAudioBadge();
  $("btn-cat-send").disabled = !interactive;
  $("btn-fram-save").disabled = !interactive;
  $("btn-fram-copy").disabled = !interactive;
  if ($("btn-state-save")) $("btn-state-save").disabled = !interactive || state.snapshotSchemaVersion <= 0;
  if ($("btn-state-load")) $("btn-state-load").disabled = !interactive || state.snapshotSchemaVersion <= 0;
  $("btn-fw-forget").disabled = Boolean(state.booting);
  $("select-quick-pack").disabled = Boolean(state.booting);
  for (const id of ["btn-cw-dot", "btn-cw-dash", "btn-rfsql-down", "btn-rfsql-up", "btn-cw-kyr-off"]) {
    if ($(id)) $(id).disabled = !interactive;
  }
  for (const b of document.querySelectorAll(".fp-rfsql-step")) b.disabled = !interactive;
  for (const b of document.querySelectorAll(".cat-preset")) b.disabled = !interactive;
  const applyProfileBtn = $("btn-apply-settings-profile");
  if (applyProfileBtn) {
    const profileCmds = interactive && state.slots[1]?.active ? activeSettingsProfileCommands() : [];
    applyProfileBtn.disabled = profileCmds.length === 0;
  }
  const installed = displayedPatchIds();
  if (state.pendingDemo && !demoAvailable(state.pendingDemo, installed)) {
    state.pendingDemo = null;
    $("onboarding-cue")?.classList.add("hidden");
  }
  for (const row of document.querySelectorAll("[data-requires-mod]")) {
    const required = row.dataset.requiresMod.split(",").map((id) => id.trim()).filter(Boolean);
    row.classList.toggle("hidden", !required.some((id) => installed.has(id)));
  }
  let hasDemos = false;
  for (const b of document.querySelectorAll(".btn-demo")) {
    const available = demoAvailable(b.dataset.demo, installed);
    b.disabled = !interactive || !available;
    b.classList.toggle("hidden", !available);
    hasDemos ||= available;
  }
  const settingsModel = buildSimPresetSettingsModel(installed, activePresetIdForSettingsUi(), state.liveMenuValues);
  const hasSettings = settingsModel.allItems.length > 0;
  $("tab-guided-demos")?.classList.toggle("hidden", !hasDemos);
  $("tab-guided-missions")?.classList.toggle("hidden", !hasDemos);
  $("tab-guided-settings")?.classList.toggle("hidden", !hasSettings);
  $("guided-bar").classList.toggle("hidden", !hasDemos && !hasSettings);
  if (!hasDemos && hasSettings && state.guidedTab !== "settings") {
    setGuidedTab("settings");
  } else if (hasDemos && !hasSettings && state.guidedTab === "settings") {
    setGuidedTab("demos");
  }
  renderPresetSettingsPanel();
}

/* ── Boot & Execution Loop (Dedicated Web Worker) ──────────────────────── */

function refreshSetupControls() {
  updateFaceplateLegends();
  syncQuickPackSelect();
  updateSetupSummary();
}

function applyWorkerSlots(slots, dspSlot, jitStatus, source = "primary") {
  if (source === "stock") {
    if (jitStatus !== undefined) state.stockDspJitStatus = jitStatus;
  } else {
    if (typeof dspSlot === "number") state.dspSlot = dspSlot;
    if (jitStatus !== undefined) state.dspJitStatus = jitStatus;
  }
  if (!slots) return;
  for (let s = 0; s < 2; s++) {
    if (source === "stock" && s !== 0) continue;
    if (source === "primary" && state.dualDspActive && s !== 1) continue;
    const snap = slots[s];
    if (!snap) continue;
    state.slotSnaps[s] = snap;
    if (snap.lcd) {
      state.lcdFbs[s] = snap.lcd;
    }
    if (snap.bench) {
      state.benchSnaps[s] = snap.bench;
      state.benchDirty[s] = true;
    }
    if (snap.catReplies) {
      const tag = s === 0 ? "STOCK" : "PATCHED";
      appendCatLog(`[${tag}] ${snap.catReplies}`);
      if (s === 1 && state.bootedPatchIds?.size) {
        const parsed = parsePatchedCatMenuReplies(state.patchedCatRxBuf, snap.catReplies, state.bootedPatchIds);
        state.patchedCatRxBuf = parsed.remainder;
        for (const { menu, value } of parsed.updates) {
          state.liveMenuValues.set(menu, value);
          syncPresetSettingsControlValue(menu, value);
        }
      }
    }
  }
  const audioSlot = activeAudioSlot();
  if (slots[audioSlot]?.rxSignal) {
    state.lastLiveRxSignal = slots[audioSlot].rxSignal;
  }
  if (state.kiwiActive && state.kiwiClient) {
    const vfoHz = state.slotSnaps[audioSlot]?.vfoHz;
    if (typeof vfoHz === "number" && vfoHz >= 30_000) {
      state.kiwiClient.setVfoHz(vfoHz);
    }
  }
}

function bootRadios(opts = {}) {
  const coldBoot = Boolean(opts && typeof opts === "object" && ("coldBoot" in opts ? opts.coldBoot : opts.shiftKey));
  if (state.selectionError) {
    setGlobalStatus(state.selectionError, "err");
    return;
  }
  if (state.booting || !state.workerReady || !state.stockMain || !state.stockPanel) return;
  return bootRecipe(captureBootRecipe(state), { coldBoot });
}

async function bootRecipe(recipe, { coldBoot = false } = {}) {
  if (state.booting) return;

  cancelPendingAutoDemo();
  cancelFHoldMissionTimer();
  state.booting = true;
  state.pendingAutoReboot = false;
  syncControlButtons();

  const {
    stockMain,
    stockPanel,
    stockDsp,
    prebuiltMain,
    prebuiltPanel,
    prebuiltDsp,
    selectedPatchIds,
    selectedPresetId: snapshotPresetId,
    extraPatchJsonFiles: extraPatches,
    viewMode: snapshotViewMode,
  } = recipe;
  const orderedIds = canonicalOrderPatchIds(selectedPatchIds);

  let patchedMain = new Uint8Array(stockMain);
  let patchedPanel = new Uint8Array(stockPanel);
  let patchedDsp = stockDsp ? new Uint8Array(stockDsp) : null;
  let patchedBadge = "SAME AS STOCK";
  let hasPatched = false;
  let appliedPatches = [];

  try {
    if (prebuiltMain || prebuiltPanel || prebuiltDsp) {
      if (prebuiltMain) {
        if (prebuiltMain.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched MAIN must decode to ${FLASH_SIZE} bytes`);
        }
        patchedMain = prebuiltMain;
      }
      if (prebuiltPanel) {
        if (prebuiltPanel.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched PANEL must decode to ${FLASH_SIZE} bytes`);
        }
        patchedPanel = prebuiltPanel;
      }
      if (prebuiltDsp) {
        parseDspBootTable(prebuiltDsp);
        patchedDsp = new Uint8Array(prebuiltDsp);
      }
      patchedBadge = "CUSTOM .BIN/.SFL";
      hasPatched = true;
    } else {
      if (orderedIds.length) setGlobalStatus("Loading selected mods…");
      const stack = await loadSimulatorStack(orderedIds);
      stack.push(...extraPatches);

      if (stack.length > 0) {
        setGlobalStatus("Applying & verifying selected mods in memory…");
        const res = await applyPatchJsonStack(stockMain, stockPanel, stack);
        patchedMain = res.mainBytes;
        patchedPanel = res.panelBytes;
        appliedPatches = res.appliedPatches;
        hasPatched = true;

        const hasDspPatch = stack.some((p) => patchTargetsBoard(p, "dsp"));
        if (hasDspPatch && !stockDsp) {
          throw new Error(
            "Selected DSP mod requires stock DSP firmware (AH065_V0205.dat). Drop Yaesu’s .ZIP or load a Stock DSP .dat file."
          );
        }
        if (stockDsp) {
          const dspRes = await applyDspPatchStack(stockDsp, stack);
          patchedDsp = dspRes.dspBytes;
        }

        const activePreset = ACTIVE_PRESETS.find((p) => p.id === snapshotPresetId);
        patchedBadge = activePreset && extraPatches.length === 0
            ? `${activePreset.shortLabel.replace(/^★\s*/, "").toUpperCase()}`
            : `PATCHED (${orderedIds.length + extraPatches.length} MODS)`;
      }
    }
  } catch (err) {
    state.booting = false;
    if (!state.running) {
      setSetupOpen(true);
    }
    syncControlButtons();
    syncQuickPackSelect();
    setGlobalStatus(
      err instanceof PatchIntegrityError ? err.message :
        `Patch load/apply error: ${err.message} (Tip: if offline, select "Simulator: bundled mods" below and start with the selected mods.)`,
      "err"
    );
    return;
  }

  state.running = false;
  silenceSidetoneAudio();
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
    state.renderPending = false;
  }

  setStageMode(true);
  const installed = bootedMainPatchIds(prebuiltMain, appliedPatches);
  // Keep dedicated 14.200 MHz USB bench auto-tune + status banner scoped to
  // single-mod SWR Sweep sessions (?mods=swr-sweep) so Recommended boots
  // cleanly on stock 7.000 MHz LSB while still seeding all 10 SWR curves.
  const sweepBench = Boolean(installed?.has("swr-sweep") && catalogChoiceIds(installed).length === 1);

  // Dual-DSP Compare uses a 2nd independent Web Worker for Stock (slot 0) + Stock DSP in parallel with Patched (slot 1) + Patched DSP.
  const effectiveViewMode = state.viewMode || snapshotViewMode;
  const useDualDsp = Boolean(
    state.dualDspCompare && effectiveViewMode === "both" && stockDsp && patchedDsp
  );
  const candidateDsp = effectiveViewMode === "stock" ? stockDsp : patchedDsp;
  const dspSlot = useDualDsp ? 1 : selectDspTargetSlot(effectiveViewMode, Boolean(candidateDsp));
  state.dspSlot = dspSlot;
  state.dualDspActive = useDualDsp;
  state.dspJitStatus = null;
  state.stockDspJitStatus = null;
  state.slots[0].active = true;
  state.slots[1].active = true;
  state.slotSnaps = [null, null];
  state.benchSnaps = [null, null];
  state.benchDirty = [true, true];
  state.lcdRenderKey = ["", ""];
  clearSlotInputs(0);
  clearSlotInputs(1);
  resetDvsAudioBanks();
  state.keyboardPaddleRoles.clear();
  state.cwInput.clearAll();
  state.cwKyrMismatchDismissed = false;
  hideKyrMismatchHint();
  state.hasPatched = hasPatched;
  state.fc50Booted = Boolean($("chk-fc50")?.checked);
  $("badge-1").textContent = patchedBadge;

  const meters = currentMetersConfig();
  const cwKeyState = currentCwKeyState();
  const cwKeyHeld = cwKeyState.some((e) => e.dot || e.dash || e.txReq);
  const benchSeedKind = installed.has("swr-sweep")
    ? "sweep"
    : installed.has("swr-hold") || installed.has("quick-tune")
      ? "hold"
      : "default";
  const snapDspSlotKey = useDualDsp ? 2 : dspSlot;
  let bootSnapshotKey = null;
  let cachedSnapshot = null;
  if (state.snapshotSchemaVersion > 0 && !cwKeyHeld) {
    try {
      bootSnapshotKey = await computeBootSnapshotKey({
        schemaVersion: state.snapshotSchemaVersion,
        stockMain,
        stockPanel,
        stockDsp: useDualDsp || dspSlot === 0 ? stockDsp : null,
        patchedMain,
        patchedPanel,
        patchedDsp: useDualDsp || dspSlot === 1 ? patchedDsp : null,
        dspSlot: snapDspSlotKey,
        benchSeedKind,
        sweepBench: Boolean(sweepBench),
        fc50Attached: Boolean(meters.fc50Attached),
        atasAttached: Boolean(meters.atasAttached),
      });
      if (!coldBoot) {
        cachedSnapshot = await loadBootSnapshot(bootSnapshotKey, state.snapshotSchemaVersion);
      }
    } catch {
      bootSnapshotKey = null;
      cachedSnapshot = null;
    }
  }

  let bootRes;
  try {
    if (useDualDsp) {
      await ensureStockWorker();
      const stockTransfer = [stockMain.buffer, stockPanel.buffer, stockDsp.buffer];
      if (cachedSnapshot?.slot0Bytes) stockTransfer.push(cachedSnapshot.slot0Bytes.buffer);
      const patchedTransfer = [patchedMain.buffer, patchedPanel.buffer, patchedDsp.buffer];
      if (cachedSnapshot?.slot1Bytes) patchedTransfer.push(cachedSnapshot.slot1Bytes.buffer);

      const commonBoot = {
        viewMode: effectiveViewMode,
        benchOpen: Boolean($("bench-tools-drawer")?.open),
        installedPatchIds: [...installed],
        sweepBench: Boolean(sweepBench),
        metersConfig: meters,
        cwKeyState,
        captureSnapshot: Boolean(bootSnapshotKey),
      };

      const [stockRes, patchedRes] = await Promise.all([
        callWorkerOn(
          state.stockWorker,
          state.stockWorkerReqs,
          "boot",
          {
            ...commonBoot,
            activeSlots: [0],
            stockMain,
            stockPanel,
            stockDsp,
            dspSlot: 0,
            snapshot: cachedSnapshot ? { slot0Bytes: cachedSnapshot.slot0Bytes } : null,
          },
          stockTransfer
        ),
        callWorker(
          "boot",
          {
            ...commonBoot,
            activeSlots: [1],
            patchedMain,
            patchedPanel,
            patchedDsp,
            dspSlot: 1,
            snapshot: cachedSnapshot ? { slot1Bytes: cachedSnapshot.slot1Bytes } : null,
          },
          patchedTransfer
        ),
      ]);

      const mergedSnap =
        stockRes.snapshot?.slot0Bytes && patchedRes.snapshot?.slot1Bytes
          ? { slot0Bytes: stockRes.snapshot.slot0Bytes, slot1Bytes: patchedRes.snapshot.slot1Bytes }
          : null;
      bootRes = {
        dspSlot: 1,
        jitAttached: Boolean(stockRes.jitAttached && patchedRes.jitAttached),
        jitStatus: patchedRes.jitStatus,
        stockJitStatus: stockRes.jitStatus,
        restoredFromSnapshot: Boolean(stockRes.restoredFromSnapshot && patchedRes.restoredFromSnapshot),
        snapshot: mergedSnap,
        slots: [stockRes.slots?.[0] || null, patchedRes.slots?.[1] || null],
      };
    } else {
      if (state.stockWorker && state.stockWorkerReady) {
        state.stockWorker.postMessage({ type: "forget" });
      }
      const transfer = [stockMain.buffer, stockPanel.buffer, patchedMain.buffer, patchedPanel.buffer];
      if (dspSlot === 0 && stockDsp) transfer.push(stockDsp.buffer);
      if (dspSlot === 1 && patchedDsp) transfer.push(patchedDsp.buffer);
      if (cachedSnapshot) {
        transfer.push(cachedSnapshot.slot0Bytes.buffer, cachedSnapshot.slot1Bytes.buffer);
      }
      bootRes = await callWorker(
        "boot",
        {
          stockMain,
          stockPanel,
          stockDsp: dspSlot === 0 ? stockDsp : null,
          patchedMain,
          patchedPanel,
          patchedDsp: dspSlot === 1 ? patchedDsp : null,
          dspSlot,
          viewMode: effectiveViewMode,
          benchOpen: Boolean($("bench-tools-drawer")?.open),
          installedPatchIds: [...installed],
          sweepBench: Boolean(sweepBench),
          metersConfig: meters,
          cwKeyState,
          snapshot: cachedSnapshot
            ? { slot0Bytes: cachedSnapshot.slot0Bytes, slot1Bytes: cachedSnapshot.slot1Bytes }
            : null,
          captureSnapshot: Boolean(bootSnapshotKey),
        },
        transfer
      );
    }
  } catch (err) {
    state.dspSlot = -1;
    state.dualDspActive = false;
    state.booting = false;
    syncControlButtons();
    setGlobalStatus(err.message, "err");
    return;
  }

  if (bootRes.snapshot && bootSnapshotKey && state.snapshotSchemaVersion > 0) {
    saveBootSnapshot({
      id: bootSnapshotKey,
      schemaVersion: state.snapshotSchemaVersion,
      dspSlot: snapDspSlotKey,
      slot0Bytes: bootRes.snapshot.slot0Bytes,
      slot1Bytes: bootRes.snapshot.slot1Bytes,
    }).catch(() => {});
  }

  if (state.dualDspActive) {
    applyWorkerSlots(bootRes.slots, 0, bootRes.stockJitStatus, "stock");
    applyWorkerSlots(bootRes.slots, 1, bootRes.jitStatus, "primary");
  } else {
    applyWorkerSlots(bootRes.slots, bootRes.dspSlot, bootRes.jitStatus, "primary");
  }
  state.booting = false;
  state.bootedPatchIds = installed;
  state.bootedPresetId =
    extraPatches.length === 0 && !prebuiltMain && !prebuiltPanel && !prebuiltDsp
      ? snapshotPresetId
      : null;
  state.liveMenuValues = new Map();
  state.patchedCatRxBuf = "";
  state.patchedCatQueue = [];
  state.patchedCatNextAtMs = 0;
  state.autoAppliedPreset = null;
  state.lastAtasTargetIdx =
    installed.has("atas-tune") && state.slotSnaps[1]
      ? state.slotSnaps[1].atasTargetIdx
      : null;
  state.running = true;
  refreshSetupControls();
  state.paused = false;
  $("btn-pause").textContent = "Pause";
  syncControlButtons();
  syncDspAudioWorkerConfig();
  updateSetupSummary();
  setSetupOpen(false);
  renderVisibleNow();

  const snapTag = bootRes.restoredFromSnapshot ? " · instant snapshot" : "";
  const dspReadyTag = state.dualDspActive
    ? bootRes.jitAttached
      ? ` (Dual-DSP 2× C6746 JIT${snapTag})`
      : ` (Dual-DSP 2× C6746${snapTag})`
    : state.dspSlot >= 0
      ? bootRes.jitAttached
        ? ` (Tri-MCU + C6746 JIT${snapTag})`
        : ` (Tri-MCU + C6746 C99${snapTag})`
      : snapTag
        ? " (instant snapshot)"
        : "";
  setGlobalStatus(
    sweepBench ? "Virtual load at 14.200 MHz USB. Tap F to MODS, select SWEEP and press MULTI." : state.hasPatched
      ? `Running in WebAssembly${dspReadyTag}. Try the controls or compare with Stock.`
      : `Running Stock firmware live${dspReadyTag} — pick a Pack above to try community mods.`,
    "ok"
  );
  setGuidedNote(
    state.viewMode === "both"
      ? "Ready! Click any numbered demo button above to watch Stock vs. Patched respond together."
      : "Ready! Click any numbered demo button above to watch the controls animate live, or flip to Compare vs. Stock.",
    "ok"
  );
  refreshButtonHighlights();
  renderMissions();
  if (reconcilePendingBootOrDspView()) {
    return;
  }
  scheduleAutoApplyPresetDefaults();
  if (state.guidedTab === "settings") {
    queryActivePresetSettingsOverCat();
  }
  if (state.pendingDemo) {
    const demoToRun = state.pendingDemo;
    state.pendingDemo = null;
    state.pendingDemoTimer = setTimeout(() => {
      state.pendingDemoTimer = null;
      if (state.running && !state.booting && !state.paused) {
        runGuidedDemo(demoToRun);
      }
    }, 350);
  }
}

function ensureAudioEngine() {
  if (state.audioCtx) return true;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return false;
  const ctx = new AudioCtx();

  // Key beep / CW sidetone oscillator
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = 700;
  gain.gain.value = 0;
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start();

  // Procedural pink-ish HF band noise buffer routed through a live DSP bandpass filter
  const bufLen = Math.max(4096, Math.floor(ctx.sampleRate * 2));
  const noiseBuf = ctx.createBuffer(1, bufLen, ctx.sampleRate);
  const data = noiseBuf.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < bufLen; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + white * 0.029;
    b1 = 0.985 * b1 + white * 0.032;
    b2 = 0.950 * b2 + white * 0.048;
    data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.14) * 1.4));
  }
  const rxNoiseSource = ctx.createBufferSource();
  rxNoiseSource.buffer = noiseBuf;
  rxNoiseSource.loop = true;
  const rxNoiseFilter = ctx.createBiquadFilter();
  rxNoiseFilter.type = "bandpass";
  rxNoiseFilter.frequency.value = 1150;
  rxNoiseFilter.Q.value = 1.1;
  const rxNoiseGain = ctx.createGain();
  rxNoiseGain.gain.value = 0;
  rxNoiseSource.connect(rxNoiseGain);
  rxNoiseGain.connect(rxNoiseFilter);
  rxNoiseFilter.connect(ctx.destination);
  rxNoiseSource.start();

  // Synthetic tunable RX CW / FT8 beacon tone oscillator routed through the RX passband filter
  const rxToneOsc = ctx.createOscillator();
  const rxToneGain = ctx.createGain();
  rxToneOsc.type = "sine";
  rxToneOsc.frequency.value = 700;
  rxToneGain.gain.value = 0;
  rxToneOsc.connect(rxToneGain);
  rxToneGain.connect(rxNoiseFilter);
  rxToneOsc.start();

  // SSB-bandlimited DVS voice memory playback chain (300–2700 Hz)
  const dvsFilter = ctx.createBiquadFilter();
  dvsFilter.type = "bandpass";
  dvsFilter.frequency.value = 1350;
  dvsFilter.Q.value = 0.75;
  const dvsGain = ctx.createGain();
  dvsGain.gain.value = 0.45;
  dvsFilter.connect(dvsGain);
  dvsGain.connect(ctx.destination);

  // Live 48 kHz C6746 DSP audio output gain (fed by inline AudioWorkletNode)
  const dspAudioGain = ctx.createGain();
  dspAudioGain.gain.value = 0;
  dspAudioGain.connect(ctx.destination);

  state.audioCtx = ctx;
  state.audioOsc = osc;
  state.audioGain = gain;
  state.rxNoiseSource = rxNoiseSource;
  state.rxNoiseFilter = rxNoiseFilter;
  state.rxNoiseGain = rxNoiseGain;
  state.rxToneOsc = rxToneOsc;
  state.rxToneGain = rxToneGain;
  state.dvsFilter = dvsFilter;
  state.dvsGain = dvsGain;
  state.dspAudioGain = dspAudioGain;
  ensureDspAudioPlayer();
  preloadDvsPresetAudio();
  return true;
}

function ensureDspAudioPlayer() {
  const ctx = state.audioCtx;
  if (!ctx || !state.dspAudioGain) return Promise.resolve(false);
  if (state.dspAudioNode) return Promise.resolve(true);
  if (state.dspAudioLoading) return state.dspAudioLoading;
  if (!ctx.audioWorklet || typeof AudioWorkletNode === "undefined") {
    return Promise.resolve(false);
  }
  const workletCode =
    "class DspAudioPlayer extends AudioWorkletProcessor {" +
    "  constructor() {" +
    "    super();" +
    "    this.cap = 16384;" +
    "    this.mask = 16383;" +
    "    this.ring = new Float32Array(this.cap);" +
    "    this.head = 0;" +
    "    this.tail = 0;" +
    "    this.count = 0;" +
    "    this.frac = 0;" +
    "    this.lastSample = 0;" +
    "    this.started = false;" +
    "    this.prebuf = 1600;" +
    "    this.maxLag = 8192;" +
    "    this.targetLag = 2400;" +
    "    this.step = 48000 / sampleRate;" +
    "    this.port.onmessage = (ev) => {" +
    "      const d = ev.data;" +
    "      if (d && d.type === 'clear') {" +
    "        this.head = 0; this.tail = 0; this.count = 0; this.frac = 0;" +
    "        this.lastSample = 0; this.started = false;" +
    "        return;" +
    "      }" +
    "      if (d instanceof Float32Array) {" +
    "        const n = d.length;" +
    "        for (let i = 0; i < n; i++) {" +
    "          if (this.count === this.cap) {" +
    "            this.tail = (this.tail + 1) & this.mask;" +
    "            this.count--;" +
    "          }" +
    "          this.ring[this.head] = d[i];" +
    "          this.head = (this.head + 1) & this.mask;" +
    "          this.count++;" +
    "        }" +
    "        if (this.count > this.maxLag) {" +
    "          const drop = this.count - this.targetLag;" +
    "          this.tail = (this.tail + drop) & this.mask;" +
    "          this.count -= drop;" +
    "        }" +
    "      }" +
    "    };" +
    "  }" +
    "  process(_inputs, outputs) {" +
    "    const out = outputs[0] && outputs[0][0];" +
    "    if (!out) return true;" +
    "    if (!this.started) {" +
    "      if (this.count >= this.prebuf) {" +
    "        this.started = true;" +
    "      } else {" +
    "        out.fill(0);" +
    "        return true;" +
    "      }" +
    "    }" +
    "    for (let i = 0; i < out.length; i++) {" +
    "      if (this.count < 2) {" +
    "        this.lastSample *= 0.94;" +
    "        out[i] = this.lastSample;" +
    "        this.started = false;" +
    "        continue;" +
    "      }" +
    "      const s0 = this.ring[this.tail];" +
    "      const s1 = this.ring[(this.tail + 1) & this.mask];" +
    "      const v = s0 + (s1 - s0) * this.frac;" +
    "      out[i] = v;" +
    "      this.lastSample = v;" +
    "      this.frac += this.step;" +
    "      const adv = this.frac | 0;" +
    "      if (adv > 0) {" +
    "        const take = adv < this.count ? adv : this.count;" +
    "        this.tail = (this.tail + take) & this.mask;" +
    "        this.count -= take;" +
    "        this.frac -= adv;" +
    "      }" +
    "    }" +
    "    return true;" +
    "  }" +
    "}" +
    "registerProcessor('dsp-audio-player', DspAudioPlayer);";
  const blob = new Blob([workletCode], { type: "application/javascript" });
  const url = URL.createObjectURL(blob);
  state.dspAudioLoading = ctx.audioWorklet
    .addModule(url)
    .then(() => {
      if (state.audioCtx !== ctx || !state.dspAudioGain) return false;
      const node = new AudioWorkletNode(ctx, "dsp-audio-player", {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      node.connect(state.dspAudioGain);
      state.dspAudioNode = node;
      syncDspAudioWorkerConfig();
      return true;
    })
    .catch(() => false)
    .finally(() => {
      URL.revokeObjectURL(url);
      state.dspAudioLoading = null;
    });
  return state.dspAudioLoading;
}

function resampleTo48k(samples, srcRate) {
  if (!samples || samples.length === 0) return new Float32Array(0);
  if (!srcRate || Math.abs(srcRate - 48000) < 1) {
    return new Float32Array(samples);
  }
  const ratio = srcRate / 48000;
  const outLen = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = pos | 0;
    const frac = pos - idx;
    const a = samples[idx] || 0;
    const b = samples[Math.min(idx + 1, samples.length - 1)] || a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function isLiveDspAudioActive() {
  const audioSlot = activeAudioSlot();
  return Boolean(
    state.audioEnabled &&
      state.running &&
      !state.paused &&
      !state.booting &&
      !document.hidden &&
      hasDspOnSlot(audioSlot) &&
      state.dspAudioNode &&
      state.dspAudioLive
  );
}

function updateDspAudioBadge() {
  const badge = $("dsp-audio-badge");
  if (!badge) return;
  const hasClip = Boolean(state.dspClipPcm || state.dspIqInterleaved);
  const clearBtn = $("btn-dsp-wav-clear");
  if (clearBtn) {
    clearBtn.classList.toggle("hidden", !hasClip);
  }
  const iqControls = $("dsp-iq-controls");
  if (iqControls) {
    iqControls.classList.toggle("hidden", !state.dspIqInterleaved);
  }
  if (!anyDspAttached()) {
    badge.textContent = "Mock synth (load DSP .dat for live 48 kHz)";
    badge.className = "fw-pill";
    return;
  }
  const audioSlot = activeAudioSlot();
  const dualTag = state.dualDspActive ? (audioSlot === 0 ? " [STOCK]" : " [PATCHED]") : "";
  const kiwiTag =
    state.kiwiActive && state.kiwiStatus
      ? ` · KiwiSDR ${(state.kiwiStatus.sampleRateHz / 1000).toFixed(1)} kHz @ ${(state.kiwiStatus.centerHz / 1000).toFixed(1)} kHz`
      : "";
  const iqTag =
    kiwiTag ||
    (state.dspIqMode && state.dspIqInterleaved
      ? ` · I/Q ${(state.dspIqSampleRateHz / 1000).toFixed(state.dspIqSampleRateHz % 1000 ? 2 : 0)} kHz @ ${(state.dspIqCenterHz / 1000).toFixed(1)} kHz`
      : "");
  const clipTag = iqTag || (state.dspClipName ? ` · Clip: ${state.dspClipName}` : "");
  if (!state.audioEnabled || !state.running || state.paused || state.booting) {
    badge.textContent = `C6746 DSP${dualTag} ready · Audio Off${clipTag}`;
    badge.className = "fw-pill";
    return;
  }
  const snap = state.slotSnaps[audioSlot];
  const st = state.dspAudioStats;
  if (snap?.txActive) {
    if (st && st.txIfRms > 120 && st.txIfPeak > st.txIfRms) {
      const paprDb = (20 * Math.log10(st.txIfPeak / st.txIfRms)).toFixed(1);
      badge.textContent = `LIVE C6746${dualTag} TX MON · PAPR ${paprDb} dB${clipTag}`;
    } else {
      badge.textContent = `LIVE C6746${dualTag} TX MON${clipTag}`;
    }
    badge.className = "fw-pill ok";
    return;
  }
  if (st?.scopeActive) {
    badge.textContent = `LIVE C6746${dualTag} · Scope mute${clipTag}`;
    badge.className = "fw-pill";
    return;
  }
  badge.textContent = `LIVE C6746${dualTag} 48 kHz · RX${clipTag}`;
  badge.className = "fw-pill ok";
}

function syncDspAudioWorkerConfig() {
  if (!state.workerReady) {
    updateDspAudioBadge();
    return;
  }
  const audioSlot = activeAudioSlot();
  const baseLive = Boolean(
    state.audioEnabled &&
      state.running &&
      !state.paused &&
      !state.booting &&
      !document.hidden &&
      state.dspAudioNode
  );
  const shouldEnablePrimary = Boolean(baseLive && hasDspOnSlot(audioSlot) && (!state.dualDspActive || audioSlot === 1));
  const shouldEnableStock = Boolean(baseLive && state.dualDspActive && audioSlot === 0);
  if (!shouldEnablePrimary && !shouldEnableStock) {
    state.dspAudioLive = false;
    state.dspAudioNode?.port.postMessage({ type: "clear" });
  }
  const commonCfg = {
    type: "set-dsp-audio",
    scene: state.dspAudioScene,
    noisePct: state.dspAudioNoisePct,
    qrn: state.dspAudioQrn,
    txMonitor: state.dspAudioTxMon,
  };
  state.worker?.postMessage({ ...commonCfg, enabled: shouldEnablePrimary });
  if (state.dualDspActive && state.stockWorker && state.stockWorkerReady) {
    state.stockWorker.postMessage({ ...commonCfg, enabled: shouldEnableStock });
  }
  if ((shouldEnablePrimary || shouldEnableStock) && ((state.dspIqMode && state.dspIqInterleaved) || state.kiwiActive)) {
    syncDspIqWorkerConfig();
  }
  updateDspAudioBadge();
}

function syncDspIqWorkerConfig() {
  if (!state.workerReady) return;
  if (state.kiwiActive && state.kiwiStatus) {
    postWorker({
      type: "set-dsp-rx-iq",
      centerHz: state.kiwiStatus.centerHz,
      sampleRateHz: state.kiwiStatus.sampleRateHz,
      swapIq: false,
    });
  } else if (state.dspIqMode && state.dspIqInterleaved) {
    postWorker({
      type: "set-dsp-rx-iq",
      centerHz: state.dspIqCenterHz,
      sampleRateHz: state.dspIqSampleRateHz,
      swapIq: state.dspIqSwap,
    });
  } else {
    postWorker({ type: "clear-dsp-rx-iq" });
  }
}

function updateKiwiStatusUi(status) {
  state.kiwiStatus = status || null;
  const pill = $("kiwi-status");
  if (pill) {
    if (!status || status.state === "closed") {
      pill.textContent = "Disconnected";
      pill.className = "fw-pill";
    } else if (status.state === "error") {
      pill.textContent = status.detail ? `Error: ${status.detail}` : "Connection error";
      pill.className = "fw-pill err";
    } else if (status.state === "streaming") {
      const dbm = Number.isFinite(status.smeterDbm) ? ` · ${status.smeterDbm.toFixed(0)} dBm` : "";
      pill.textContent = `Streaming ${status.endpoint} · ${(status.sampleRateHz / 1000).toFixed(1)} kHz @ ${(status.centerHz / 1000).toFixed(1)} kHz${dbm}`;
      pill.className = "fw-pill ok";
    } else {
      pill.textContent = `${status.state} ${status.endpoint || ""}…`;
      pill.className = "fw-pill";
    }
  }
  syncControlButtons();
}

function disconnectKiwiSdr(silent = false) {
  const client = state.kiwiClient;
  state.kiwiClient = null;
  state.kiwiActive = false;
  if (client) {
    try {
      client.close();
    } catch {
      // ignore
    }
  }
  updateKiwiStatusUi(null);
  if (state.workerReady) {
    syncDspIqWorkerConfig();
  }
  if (!silent) {
    setGlobalStatus("Disconnected KiwiSDR live I/Q stream.", "ok");
  }
}

function connectKiwiSdr() {
  if (!state.running || state.booting || !anyDspAttached()) return;
  const rawUrl = $("inp-kiwi-url")?.value?.trim() || "";
  const password = $("inp-kiwi-pass")?.value || "";
  disconnectKiwiSdr(true);
  if (state.dspClipPcm || state.dspIqInterleaved) {
    clearDspAudioClip();
  }
  const audioSlot = activeAudioSlot();
  const initialVfoHz = state.slotSnaps[audioSlot]?.vfoHz || 14_030_000;
  let client = null;
  try {
    client = createKiwiSdrClient({
      endpoint: rawUrl,
      password,
      initialVfoHz,
      onConfig: ({ centerHz, sampleRateHz }) => {
        if (state.kiwiStatus) {
          state.kiwiStatus = { ...state.kiwiStatus, centerHz, sampleRateHz };
        }
        if (state.workerReady) {
          postWorker({ type: "set-dsp-rx-iq", centerHz, sampleRateHz, swapIq: false });
        }
        updateDspAudioBadge();
      },
      onIqFrames: (iq) => {
        if (!state.kiwiActive || !state.workerReady || !state.running || state.paused) return;
        postWorker({ type: "push-dsp-rx-iq", iq }, [iq.buffer]);
      },
      onStatus: (status) => {
        if (client && state.kiwiClient !== client) return;
        if (status.state === "error") {
          state.kiwiActive = false;
          state.kiwiClient = null;
          updateKiwiStatusUi(status);
          setGlobalStatus(status.detail || "KiwiSDR connection error.", "err");
          syncDspIqWorkerConfig();
          return;
        }
        if (status.state === "closed") {
          state.kiwiActive = false;
          state.kiwiClient = null;
          updateKiwiStatusUi(null);
          syncDspIqWorkerConfig();
          return;
        }
        updateKiwiStatusUi(status);
      },
    });
    state.kiwiClient = client;
    state.kiwiActive = true;
    state.dspAudioScene = 0;
    if ($("sel-dsp-scene")) $("sel-dsp-scene").value = "0";
    if (!state.audioEnabled) {
      setAudioEnabled(true);
    } else {
      syncDspAudioWorkerConfig();
    }
    setGlobalStatus(
      `Connecting to KiwiSDR ${client.endpoint} (auto-following FT-891 VFO)…`,
      "ok"
    );
  } catch (err) {
    state.kiwiActive = false;
    state.kiwiClient = null;
    updateKiwiStatusUi({ state: "error", detail: err?.message || "Invalid KiwiSDR URL" });
    setGlobalStatus(err?.message || "Invalid KiwiSDR URL", "err");
  }
}

function feedDspClipIfNeeded(snap, stats) {
  if (!state.workerReady || !anyDspAttached() || !stats) return;
  const now = performance.now();
  const isTx = Boolean(snap?.txActive);

  // Stereo SDR I/Q streaming (paced by actual WASM 16,384-frame complex ring occupancy,
  // sized for the active capture sample rate up to 192 kHz so high-rate streams never underrun)
  if (!state.kiwiActive && state.dspIqMode && state.dspIqInterleaved && state.dspIqInterleaved.length >= 2) {
    const iqAvail = typeof stats.iqRingAvail === "number" ? stats.iqRingAvail : 0;
    const totalFrames = state.dspIqInterleaved.length >>> 1;
    const targetFill = Math.min(14336, Math.max(6144, Math.ceil(state.dspIqSampleRateHz * 0.08)));
    const lowWater = Math.min(targetFill - 1024, Math.max(3072, Math.floor(targetFill * 0.65)));
    if (iqAvail < lowWater) {
      const wantFrames = Math.min(8192, targetFill - iqAvail);
      if (wantFrames > 0) {
        state.dspIqLastFeedMs = now;
        const out = new Float32Array(wantFrames * 2);
        let cur = state.dspIqCursorFrames % totalFrames;
        for (let i = 0; i < wantFrames; i++) {
          const src = cur * 2;
          out[i * 2] = state.dspIqInterleaved[src];
          out[i * 2 + 1] = state.dspIqInterleaved[src + 1];
          cur = cur + 1 < totalFrames ? cur + 1 : 0;
        }
        state.dspIqCursorFrames = cur;
        postWorker({ type: "push-dsp-rx-iq", iq: out }, [out.buffer]);
      }
    }
    return;
  }

  const clip = state.dspClipPcm;
  if (!clip || clip.length === 0) return;
  if (isTx) {
    // Replenish TX mic ring strictly from consumed samples (cap 8192) to avoid drops or drift
    if (stats.micRingAvail < 3072 && now - state.dspClipLastFeedMs >= 20) {
      state.dspClipLastFeedMs = now;
      const chunkLen = Math.min(2048, 6144 - stats.micRingAvail);
      if (chunkLen <= 0) return;
      const out = new Float32Array(chunkLen);
      for (let i = 0; i < chunkLen; i++) {
        out[i] = clip[state.dspClipCursor];
        state.dspClipCursor = (state.dspClipCursor + 1) % clip.length;
      }
      postWorker({ type: "push-dsp-mic", pcm: out }, [out.buffer]);
    }
  } else if (!state.kiwiActive && stats.rxVoiceAvail < 3072 && now - state.dspClipLastFeedMs >= 20) {
    // Keep RX voice ring topped up (~42 ms chunks) paced by actual DSP consumption
    state.dspClipLastFeedMs = now;
    const chunkLen = Math.min(2048, 6144 - stats.rxVoiceAvail);
    if (chunkLen <= 0) return;
    const out = new Float32Array(chunkLen);
    for (let i = 0; i < chunkLen; i++) {
      out[i] = clip[state.dspClipCursor];
      state.dspClipCursor = (state.dspClipCursor + 1) % clip.length;
    }
    postWorker({ type: "push-dsp-rx-voice", pcm: out }, [out.buffer]);
  }
}

function handleDspAudioMessage(msg) {
  if (!msg || !(msg.pcm instanceof Float32Array)) return;
  const audioSlot = activeAudioSlot();
  if (
    !state.audioEnabled ||
    !state.running ||
    state.paused ||
    state.booting ||
    document.hidden ||
    msg.slot !== audioSlot ||
    !state.dspAudioNode
  ) {
    return;
  }
  if (msg.stats) state.dspAudioStats = msg.stats;
  state.dspAudioLive = true;
  state.dspAudioNode.port.postMessage(msg.pcm, [msg.pcm.buffer]);
  const snap = state.slotSnaps[msg.slot];
  feedDspClipIfNeeded(snap, msg.stats);
  updateDspAudioBadge();
}

function parseCenterHzFromFilename(name) {
  const stem = String(name || "")
    .replace(/\.(wav|wave|flac|mp3|ogg|m4a|aiff?)$/i, "")
    .toLowerCase();
  const tokens = stem.split(/[^a-z0-9.]+/).filter(Boolean);
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^\.+|\.+$/g, "");
    if (!tok) continue;
    if (tok.endsWith("mhz")) {
      const val = Number.parseFloat(tok.slice(0, -3));
      const hz = Math.round(val * 1_000_000);
      if (Number.isFinite(hz) && hz >= 30_000 && hz <= 56_000_000) return hz;
    }
    if (tok.endsWith("khz")) {
      const val = Number.parseFloat(tok.slice(0, -3));
      const hz = Math.round(val * 1_000);
      if (Number.isFinite(hz) && hz >= 30_000 && hz <= 56_000_000) return hz;
    }
    if (tok.endsWith("hz")) {
      const hz = Number.parseInt(tok.slice(0, -2), 10);
      if (Number.isFinite(hz) && hz >= 30_000 && hz <= 56_000_000) return hz;
    }
    if (/^\d{6,8}$/.test(tok)) {
      const hz = Number.parseInt(tok, 10);
      const year = Math.floor(hz / 10_000);
      const month = Math.floor((hz % 10_000) / 100);
      const day = hz % 100;
      const isDateStamp =
        tok.length === 8 &&
        year >= 1900 &&
        year <= 2199 &&
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= 31;
      if (hz >= 300_000 && hz <= 56_000_000 && !isDateStamp) {
        return hz;
      }
    }
  }
  return null;
}

function parseStereoIqWav(arrayBuffer, filename) {
  const bytes = new Uint8Array(arrayBuffer);
  if (bytes.length < 44) return null;
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 || // "RIFF"
    bytes[8] !== 0x57 || bytes[9] !== 0x41 || bytes[10] !== 0x56 || bytes[11] !== 0x45 // "WAVE"
  ) {
    return null;
  }
  const view = new DataView(arrayBuffer);
  let fmtTag = 0;
  let channels = 0;
  let sampleRateHz = 0;
  let bitsPerSample = 0;
  let auxiCenterHz = null;
  let dataStart = -1;
  let dataLen = 0;

  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const tag = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
    const chunkLen = view.getUint32(pos + 4, true);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(bytes.length, bodyStart + chunkLen);
    const bodyLen = Math.max(0, bodyEnd - bodyStart);

    if (tag === "fmt " && bodyLen >= 16) {
      fmtTag = view.getUint16(bodyStart, true);
      channels = view.getUint16(bodyStart + 2, true);
      sampleRateHz = view.getUint32(bodyStart + 4, true);
      bitsPerSample = view.getUint16(bodyStart + 14, true);
      if (fmtTag === 0xfffe && bodyLen >= 26) {
        fmtTag = view.getUint16(bodyStart + 24, true);
      }
    } else if (tag === "auxi" && bodyLen >= 36) {
      const hz = view.getUint32(bodyStart + 32, true);
      if (hz >= 30_000 && hz <= 56_000_000) auxiCenterHz = hz;
    } else if (tag === "data") {
      dataStart = bodyStart;
      dataLen = bodyLen;
    }
    pos = bodyStart + chunkLen + (chunkLen & 1);
  }

  if (channels !== 2 || dataStart < 0 || sampleRateHz < 4_000 || sampleRateHz > 192_000) {
    return null;
  }
  const bytesPerSample = bitsPerSample >> 3;
  const supported =
    (fmtTag === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32)) ||
    (fmtTag === 3 && bitsPerSample === 32);
  if (!supported || bytesPerSample === 0) return null;

  const frameBytes = bytesPerSample * 2;
  const maxFrames = Math.min(Math.floor(dataLen / frameBytes), Math.floor(sampleRateHz * 60));
  if (maxFrames <= 0) return null;

  const interleaved = new Float32Array(maxFrames * 2);
  const decodeAt = (off) => {
    if (fmtTag === 3 && bytesPerSample === 4) {
      const f = view.getFloat32(off, true);
      return Number.isFinite(f) ? Math.max(-1, Math.min(1, f)) : 0;
    }
    if (bytesPerSample === 2) return view.getInt16(off, true) / 32768;
    if (bytesPerSample === 3) {
      let u = bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16);
      if (u & 0x800000) u |= 0xff000000;
      return u / 8388608;
    }
    if (bytesPerSample === 4) return view.getInt32(off, true) / 2147483648;
    return 0;
  };
  for (let f = 0; f < maxFrames; f++) {
    const base = dataStart + f * frameBytes;
    interleaved[f * 2] = decodeAt(base);
    interleaved[f * 2 + 1] = decodeAt(base + bytesPerSample);
  }

  const fileCenterHz = parseCenterHzFromFilename(filename);
  const looksLikeSdr =
    auxiCenterHz !== null ||
    fileCenterHz !== null ||
    /(iq|sdr|hdsdr|kiwi|rf|baseband)/i.test(String(filename || ""));

  return {
    interleaved,
    sampleRateHz,
    detectedCenterHz: auxiCenterHz ?? fileCenterHz,
    looksLikeSdr,
  };
}

async function loadDspAudioClipFile(file) {
  if (!file) return;
  if (!ensureAudioEngine() || !state.audioCtx) {
    setGlobalStatus("WebAudio is not supported in this browser.", "err");
    return;
  }
  try {
    const ab = await file.arrayBuffer();
    const stereoWav = parseStereoIqWav(ab, file.name);

    // Prepare mono 48 kHz clip as well so users can freely toggle Stereo I/Q vs Mono Voice
    let mono48 = null;
    if (stereoWav) {
      const frames = stereoWav.interleaved.length >>> 1;
      const monoRaw = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        monoRaw[i] = 0.5 * (stereoWav.interleaved[i * 2] + stereoWav.interleaved[i * 2 + 1]);
      }
      mono48 = resampleTo48k(monoRaw, stereoWav.sampleRateHz);
    } else {
      const audioBuf = await state.audioCtx.decodeAudioData(ab.slice(0));
      const ch0 = audioBuf.getChannelData(0);
      let mono = ch0;
      if (audioBuf.numberOfChannels > 1) {
        const ch1 = audioBuf.getChannelData(1);
        mono = new Float32Array(ch0.length);
        for (let i = 0; i < ch0.length; i++) mono[i] = 0.5 * (ch0[i] + ch1[i]);
      }
      const maxIn = Math.min(mono.length, Math.floor(audioBuf.sampleRate * 60));
      mono48 = resampleTo48k(mono.subarray(0, maxIn), audioBuf.sampleRate);
    }

    let peak = 0;
    for (let i = 0; i < mono48.length; i++) {
      const a = Math.abs(mono48[i]);
      if (a > peak) peak = a;
    }
    if (peak > 1e-4) {
      const scale = 0.75 / peak;
      for (let i = 0; i < mono48.length; i++) mono48[i] *= scale;
    }

    state.dspClipPcm = mono48;
    state.dspClipName = file.name.slice(0, 24);
    state.dspClipCursor = 0;
    state.dspClipLastFeedMs = 0;

    if (stereoWav) {
      const audioSlot = activeAudioSlot();
      const slotSnap = hasDspOnSlot(audioSlot) ? state.slotSnaps[audioSlot] : state.slotSnaps[0];
      const fallbackCenter = slotSnap?.vfoHz || 14_030_000;
      state.dspIqInterleaved = stereoWav.interleaved;
      state.dspIqSampleRateHz = stereoWav.sampleRateHz;
      state.dspIqCenterHz = stereoWav.detectedCenterHz ?? fallbackCenter;
      state.dspIqSwap = false;
      state.dspIqMode = stereoWav.looksLikeSdr;
      state.dspIqCursorFrames = 0;
      state.dspIqLastFeedMs = 0;
      if ($("chk-dsp-iq-mode")) $("chk-dsp-iq-mode").checked = state.dspIqMode;
      if ($("inp-dsp-iq-khz")) $("inp-dsp-iq-khz").value = (state.dspIqCenterHz / 1000).toFixed(1);
      if ($("chk-dsp-iq-swap")) $("chk-dsp-iq-swap").checked = false;
      if (state.dspIqMode) {
        state.dspAudioScene = 0;
        if ($("sel-dsp-scene")) $("sel-dsp-scene").value = "0";
      }
    } else {
      state.dspIqInterleaved = null;
      state.dspIqMode = false;
      state.dspIqCursorFrames = 0;
    }

    if (state.dspIqMode && state.kiwiActive) {
      disconnectKiwiSdr(true);
    }

    if (state.workerReady) {
      postWorker({ type: "clear-dsp-rx-voice" });
      syncDspIqWorkerConfig();
    }
    if (!state.audioEnabled) {
      setAudioEnabled(true);
    } else {
      syncDspAudioWorkerConfig();
    }

    if (stereoWav && state.dspIqMode) {
      const dur = (stereoWav.interleaved.length / 2 / stereoWav.sampleRateHz).toFixed(1);
      setGlobalStatus(
        `Loaded stereo SDR I/Q "${file.name}" (${dur}s @ ${(stereoWav.sampleRateHz / 1000).toFixed(1)} kHz, center ${(state.dspIqCenterHz / 1000).toFixed(1)} kHz) — tune across the passband or open LCD Band Scope (F → SCOPE).`,
        "ok"
      );
    } else if (state.kiwiActive) {
      setGlobalStatus(
        `Loaded "${file.name}" (${(mono48.length / 48000).toFixed(1)}s @ 48 kHz) — feeds TX mic during PTT while KiwiSDR remains active on RX.`,
        "ok"
      );
    } else {
      setGlobalStatus(
        `Loaded "${file.name}" (${(mono48.length / 48000).toFixed(1)}s @ 48 kHz) — plays on RX 24 kHz SSB IF during receive, or feeds TX mic during PTT.`,
        "ok"
      );
    }
  } catch (err) {
    setGlobalStatus(`Could not decode audio clip: ${err?.message || "unsupported format"}`, "err");
  }
}

function clearDspAudioClip() {
  state.dspClipPcm = null;
  state.dspClipName = "";
  state.dspClipCursor = 0;
  state.dspIqInterleaved = null;
  state.dspIqMode = false;
  state.dspIqCursorFrames = 0;
  if (state.workerReady) {
    postWorker({ type: "clear-dsp-rx-voice" });
    postWorker({ type: "clear-dsp-rx-iq" });
  }
  updateDspAudioBadge();
}

function activeAudioSlot() {
  if (state.viewMode === "stock") return 0;
  if (state.viewMode === "both" && state.dualDspActive) {
    return state.dualDspAudioSlot === 0 ? 0 : 1;
  }
  return state.slots[1].active ? 1 : 0;
}

function preloadDvsPresetAudio() {
  if (!state.audioCtx) return;
  const ctx = state.audioCtx;
  for (let ch = 0; ch < DVS_CHANNELS; ch++) {
    const url = state.dvsBanks[0]?.[ch]?.audioUrl || state.dvsBanks[1]?.[ch]?.audioUrl;
    if (!url || state.dvsPresetBuffers[ch] || state.dvsPresetLoads[ch]) continue;
    state.dvsPresetLoads[ch] = fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((ab) => (ab && state.audioCtx === ctx ? ctx.decodeAudioData(ab) : null))
      .then((audioBuf) => {
        if (!audioBuf || state.audioCtx !== ctx) return;
        state.dvsPresetBuffers[ch] = audioBuf;
        const durMs = Math.max(100, Math.min(DVS_MAX_RECORD_MS, Math.round(audioBuf.duration * 1000)));
        for (let s = 0; s < 2; s++) {
          const entry = state.dvsBanks[s]?.[ch];
          if (entry && entry.source === "preset" && !entry.buffer) {
            entry.buffer = audioBuf;
            entry.durationMs = durMs;
            if (state.workerReady && state.slots[s]?.active) {
              const snap = state.slotSnaps[s]?.dvs;
              if (!snap || snap.mode !== DVS_MODE.PLAYING || snap.activeCh !== ch) {
                postWorker({ type: "set-dvs-channel", slot: s, ch, durMs, flags: 0 });
              }
            }
          }
        }
        // If playback is already underway on this preset channel, start immediately at elapsedMs.
        const primary = activeAudioSlot();
        if (state.workerReady && state.slots[primary]?.active && state.audioEnabled && !state.paused && !document.hidden) {
          const snap = state.slotSnaps[primary]?.dvs;
          if (
            snap &&
            snap.mode === DVS_MODE.PLAYING &&
            snap.activeCh === ch &&
            shouldResumeDvsPlayback(snap, primary, state.audioEnabled, state.dvsActivePlayKey, document.hidden)
          ) {
            startDvsAudioPlayback(primary, ch, snap.elapsedMs, snap.eventSeq);
          }
        }
      })
      .catch(() => {
        state.dvsPresetLoads[ch] = null;
      });
  }
}

function stopDvsAudioPlayback() {
  if (state.dvsPlaySource) {
    try {
      state.dvsPlaySource.onended = null;
      state.dvsPlaySource.stop();
      state.dvsPlaySource.disconnect();
    } catch {
      // Ignore already-stopped AudioBufferSourceNode.
    }
    state.dvsPlaySource = null;
  }
  state.dvsActivePlayKey = null;
}

function resetDvsRecSlot(slotIdx) {
  state.dvsRec[slotIdx] = { active: false, ch: -1, chunks: [], samples: 0 };
}

function resetDvsAudioBanks() {
  stopDvsAudioPlayback();
  resetDvsRecSlot(0);
  resetDvsRecSlot(1);
  state.dvsBanks = [
    createDvsSlotBank(state.dvsPresetBuffers),
    createDvsSlotBank(state.dvsPresetBuffers),
  ];
  state.dvsLastSnap = [null, null];
  updateMicButtonUi();
}

function startDvsAudioPlayback(slotIdx, ch, offsetMs = 0, eventSeq = null) {
  stopDvsAudioPlayback();
  if (!state.audioEnabled || document.hidden) return;
  const entry = state.dvsBanks[slotIdx]?.[ch];
  if (!entry || entry.source === "empty") return;
  const afRaw = Number($("sl-af")?.value ?? 128);

  if (!entry.buffer && entry.source === "preset" && entry.audioUrl) {
    if (ensureAudioEngine()) {
      preloadDvsPresetAudio();
    }
    return;
  }

  if (entry.buffer && ensureAudioEngine() && state.audioCtx && state.dvsFilter && state.dvsGain) {
    if (state.audioCtx.state === "suspended") {
      state.audioCtx.resume().catch(() => {});
    }
    const offsetSec = Math.max(0, offsetMs / 1000);
    const playKey = eventSeq !== null ? `${slotIdx}:${eventSeq}` : null;
    state.dvsActivePlayKey = playKey;
    if (offsetSec >= Math.max(0, entry.buffer.duration - 0.04)) {
      return;
    }
    const level = afRaw > 0 ? Math.max(0.08, (afRaw / 255) * 0.85) : 0;
    state.dvsGain.gain.setTargetAtTime(level, state.audioCtx.currentTime, 0.008);
    const src = state.audioCtx.createBufferSource();
    src.buffer = entry.buffer;
    src.connect(state.dvsFilter);
    src.onended = () => {
      if (state.dvsPlaySource === src) {
        state.dvsPlaySource = null;
      }
    };
    state.dvsPlaySource = src;
    try {
      src.start(0, offsetSec);
    } catch {
      state.dvsPlaySource = null;
      state.dvsActivePlayKey = null;
    }
  }
}

function activeDvsRecIndicator() {
  const primary = activeAudioSlot();
  if (state.dvsRec[primary]?.active) return state.dvsRec[primary];
  for (const rec of state.dvsRec) {
    if (rec.active) return rec;
  }
  return null;
}

function updateMicButtonUi() {
  const btn = $("btn-mic");
  if (!btn) return;
  const activeRec = activeDvsRecIndicator();
  const recording = Boolean(activeRec);
  if (state.micBusy) {
    btn.textContent = "Mic: …";
  } else if (recording && state.micEnabled) {
    btn.textContent = `Mic: REC CH${activeRec.ch + 1}`;
  } else if (state.micEnabled) {
    btn.textContent = "Mic: Ready";
  } else {
    btn.textContent = "Mic: Off";
  }
  btn.setAttribute("aria-pressed", state.micEnabled ? "true" : "false");
  btn.classList.toggle("active", state.micEnabled && !recording);
  btn.classList.toggle("recording", recording && state.micEnabled);
  btn.disabled = !(state.running && !state.booting) || state.micBusy;

  const statusEl = $("dvs-mic-status");
  if (statusEl) {
    const micPart = state.micEnabled
      ? (recording ? `Recording CH${activeRec.ch + 1} from mic` : "Mic ready")
      : (recording ? `Recording CH${activeRec.ch + 1} (silent — enable Mic)` : "Mic off");
    statusEl.textContent = `${micPart} · CW CH1: ${DEFAULT_CW_MEMORY_1}`;
  }
}

function handleMicPcmChunk(samples) {
  if (
    !state.micEnabled ||
    !state.audioCtx ||
    !state.running ||
    state.paused ||
    state.booting ||
    document.hidden
  ) {
    return;
  }
  const maxSamples = Math.ceil(state.audioCtx.sampleRate * (DVS_MAX_RECORD_MS / 1000));
  let recordedDvs = false;
  for (let s = 0; s < 2; s++) {
    const rec = state.dvsRec[s];
    if (!rec.active || rec.samples >= maxSamples) continue;
    recordedDvs = true;
    const copy = new Float32Array(samples.length);
    copy.set(samples);
    rec.chunks.push(copy);
    rec.samples += copy.length;
  }
  // Route live microphone PCM into real C6746 DSP McASP0 slot1 during TX (when not recording DVS or feeding a loaded audio clip)
  const audioSlot = activeAudioSlot();
  if (
    !recordedDvs &&
    (!state.dspClipPcm || state.dspIqMode) &&
    state.workerReady &&
    hasDspOnSlot(audioSlot) &&
    state.slotSnaps[audioSlot]?.txActive
  ) {
    const pcm48 = resampleTo48k(samples, state.audioCtx.sampleRate);
    if (pcm48.length > 0) {
      postWorker({ type: "push-dsp-mic", pcm: pcm48 }, [pcm48.buffer]);
    }
  }
}

async function setMicEnabled(enabled) {
  if (state.micBusy) return;
  if (!enabled) {
    state.micEnabled = false;
    if (state.micCaptureNode) {
      try {
        state.micCaptureNode.disconnect();
      } catch {
        // ignore
      }
      state.micCaptureNode = null;
    }
    if (state.micSource) {
      try {
        state.micSource.disconnect();
      } catch {
        // ignore
      }
      state.micSource = null;
    }
    if (state.micZeroGain) {
      try {
        state.micZeroGain.disconnect();
      } catch {
        // ignore
      }
      state.micZeroGain = null;
    }
    if (state.micStream) {
      for (const track of state.micStream.getTracks()) track.stop();
      state.micStream = null;
    }
    updateMicButtonUi();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia) {
    setGlobalStatus("Microphone capture is not supported in this browser.", "err");
    return;
  }
  if (!ensureAudioEngine() || !state.audioCtx) {
    setGlobalStatus("WebAudio is not supported in this browser.", "err");
    return;
  }

  state.micBusy = true;
  updateMicButtonUi();
  try {
    if (state.audioCtx.state === "suspended") {
      await state.audioCtx.resume();
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const ctx = state.audioCtx;
    const source = ctx.createMediaStreamSource(stream);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;

    let captureNode = null;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        const workletCode =
          "class DvsMicCapture extends AudioWorkletProcessor {" +
          "  process(inputs) {" +
          "    const ch = inputs[0] && inputs[0][0];" +
          "    if (ch && ch.length) this.port.postMessage(ch.slice());" +
          "    return true;" +
          "  }" +
          "}" +
          "registerProcessor('dvs-mic-capture', DvsMicCapture);";
        const blob = new Blob([workletCode], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        try {
          await ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        captureNode = new AudioWorkletNode(ctx, "dvs-mic-capture");
        captureNode.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) handleMicPcmChunk(ev.data);
        };
      } catch {
        captureNode = null;
      }
    }
    if (!captureNode && typeof ctx.createScriptProcessor === "function") {
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        handleMicPcmChunk(ev.inputBuffer.getChannelData(0));
      };
      captureNode = proc;
    }

    if (!captureNode) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("Audio capture node unavailable");
    }

    source.connect(captureNode);
    captureNode.connect(zeroGain);
    zeroGain.connect(ctx.destination);

    state.micStream = stream;
    state.micSource = source;
    state.micCaptureNode = captureNode;
    state.micZeroGain = zeroGain;
    state.micEnabled = true;
    setGlobalStatus(
      "Microphone ready for DVS voice recording (F-LIST → MEM → CH1–CH5 → PTT, then tap MEM or CH to stop).",
      "ok"
    );
  } catch (err) {
    state.micEnabled = false;
    setGlobalStatus(`Microphone unavailable: ${err?.message || "permission denied"}`, "err");
  } finally {
    state.micBusy = false;
    updateMicButtonUi();
  }
}

function commitRecordedDvsBuffer(slotIdx, ch) {
  const rec = state.dvsRec[slotIdx];
  if (!state.audioCtx || !rec || rec.chunks.length === 0) return;
  const sampleRate = state.audioCtx.sampleRate;
  const maxSamples = Math.ceil(sampleRate * (DVS_MAX_RECORD_MS / 1000));
  const pcm = concatPcmChunks(rec.chunks, maxSamples);
  if (pcm.length === 0) return;
  const audioBuf = state.audioCtx.createBuffer(1, pcm.length, sampleRate);
  audioBuf.copyToChannel(pcm, 0);
  const durMs = Math.max(100, Math.min(DVS_MAX_RECORD_MS, Math.round((pcm.length / sampleRate) * 1000)));
  const entry = state.dvsBanks[slotIdx]?.[ch];
  if (entry) {
    entry.source = "mic";
    entry.buffer = audioBuf;
    entry.audioUrl = "";
    entry.displayText = `Mic (${(durMs / 1000).toFixed(1)}s)`;
    entry.durationMs = durMs;
  }
  if (state.workerReady && state.slots[slotIdx]?.active) {
    postWorker({ type: "set-dvs-channel", slot: slotIdx, ch, durMs, flags: 0 });
  }
}

function renderDvsMemoriesPanel() {
  const strip = $("dvs-slots-strip");
  if (!strip || !state.workerReady) return;
  const slotIdx = activeAudioSlot();
  if (!state.slots[slotIdx]?.active) return;
  const snap = state.slotSnaps[slotIdx]?.dvs;
  if (!snap) return;
  const bank = state.dvsBanks[slotIdx];
  const parts = [];
  for (let ch = 0; ch < DVS_CHANNELS; ch++) {
    const entry = bank[ch];
    const isEmpty = ((snap.emptyMask >> ch) & 1) !== 0 || snap.durations[ch] === 0;
    const isPlaying = snap.mode === DVS_MODE.PLAYING && snap.activeCh === ch;
    const isRecording = snap.mode === DVS_MODE.RECORDING && snap.activeCh === ch;
    const cls = [
      "dvs-slot-pill",
      isPlaying ? "is-playing" : "",
      isRecording ? "is-recording" : "",
    ].filter(Boolean).join(" ");
    const badge = isRecording
      ? `REC ${(snap.elapsedMs / 1000).toFixed(1)}s`
      : isPlaying
        ? `PLAY ${(snap.remainingMs / 1000).toFixed(1)}s`
        : isEmpty
          ? "Empty"
          : `${(snap.durations[ch] / 1000).toFixed(1)}s`;
    const sub = isEmpty
      ? "—"
      : entry.source === "mic"
        ? "Mic recording"
        : entry.displayText || "Recorded";
    const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    parts.push(
      `<div class="${cls}" title="${esc(sub)}"><strong>CH${ch + 1}</strong> <span>${esc(badge)}</span><span class="dvs-slot-sub">${esc(sub)}</span></div>`
    );
  }
  strip.innerHTML = parts.join("");
}

function syncDvsAudio() {
  if (!state.workerReady || !state.running || state.paused || state.booting) return;
  const primarySlot = activeAudioSlot();
  let uiDirty = false;

  if (state.dvsActivePlayKey !== null && !state.dvsActivePlayKey.startsWith(`${primarySlot}:`)) {
    stopDvsAudioPlayback();
    uiDirty = true;
  }

  for (let s = 0; s < 2; s++) {
    if (!state.slots[s].active) continue;
    const nextSnap = state.slotSnaps[s]?.dvs;
    if (!nextSnap) continue;
    const prevSnap = state.dvsLastSnap[s];
    const actions = reconcileDvsTransition(prevSnap, nextSnap, state.dvsBanks[s]);
    state.dvsLastSnap[s] = nextSnap;

    if (actions.recordStopped) {
      const rec = state.dvsRec[s];
      if (actions.recordStopped.completed && rec.active && rec.ch === actions.recordStopped.ch) {
        commitRecordedDvsBuffer(s, actions.recordStopped.ch);
      }
      if (rec.active) {
        resetDvsRecSlot(s);
      }
      uiDirty = true;
    }

    if (actions.recordStartedCh !== null) {
      state.dvsRec[s] = { active: true, ch: actions.recordStartedCh, chunks: [], samples: 0 };
      uiDirty = true;
      if (s === primarySlot && !state.micEnabled) {
        setGlobalStatus(
          `Recording DVS CH${actions.recordStartedCh + 1} (silent — click Mic: Off to record your voice).`,
          "ok"
        );
      }
    } else if (state.dvsRec[s].active && nextSnap.mode !== DVS_MODE.RECORDING) {
      resetDvsRecSlot(s);
      uiDirty = true;
    }

    if (s === primarySlot) {
      if (actions.playStopped || (nextSnap.mode !== DVS_MODE.PLAYING && state.dvsActivePlayKey !== null)) {
        stopDvsAudioPlayback();
        uiDirty = true;
      }
      if (actions.playStartedCh !== null) {
        startDvsAudioPlayback(s, actions.playStartedCh, nextSnap.elapsedMs, nextSnap.eventSeq);
        uiDirty = true;
      } else if (shouldResumeDvsPlayback(nextSnap, s, state.audioEnabled, state.dvsActivePlayKey, document.hidden)) {
        startDvsAudioPlayback(s, nextSnap.activeCh, nextSnap.elapsedMs, nextSnap.eventSeq);
      }
      if (actions.erasedCh !== null || actions.errorCh !== null) {
        uiDirty = true;
      }
    }
  }

  if (state.dvsPlaySource && state.audioCtx && state.dvsGain && state.audioEnabled) {
    const afRaw = Number($("sl-af")?.value ?? 128);
    const level = afRaw > 0 ? Math.max(0.08, (afRaw / 255) * 0.85) : 0;
    state.dvsGain.gain.setTargetAtTime(level, state.audioCtx.currentTime, 0.012);
  }

  if (uiDirty) {
    updateMicButtonUi();
    if ($("bench-tools-drawer")?.open) renderDvsMemoriesPanel();
  }
}

function silenceSidetoneAudio() {
  stopDvsAudioPlayback();
  if (!state.audioCtx) return;
  const now = state.audioCtx.currentTime;
  if (state.audioGain) {
    state.audioGain.gain.cancelScheduledValues(now);
    state.audioGain.gain.setTargetAtTime(0, now, 0.004);
  }
  if (state.rxNoiseGain) {
    state.rxNoiseGain.gain.cancelScheduledValues(now);
    state.rxNoiseGain.gain.setTargetAtTime(0, now, 0.01);
  }
  if (state.rxToneGain) {
    state.rxToneGain.gain.cancelScheduledValues(now);
    state.rxToneGain.gain.setTargetAtTime(0, now, 0.006);
  }
  if (state.dspAudioGain) {
    state.dspAudioGain.gain.cancelScheduledValues(now);
    state.dspAudioGain.gain.setTargetAtTime(0, now, 0.006);
  }
  state.dspAudioNode?.port.postMessage({ type: "clear" });
  state.dspAudioLive = false;
  state.audioLastHz = 0;
  state.rxToneLastHz = 0;
  updateDspAudioBadge();
}

function updateSidetoneAudio() {
  if (!state.audioEnabled || !state.audioCtx || !state.audioGain || !state.audioOsc) return;
  if (!state.running || state.paused || state.booting || document.hidden || !state.workerReady) {
    silenceSidetoneAudio();
    return;
  }
  const audioSlot = activeAudioSlot();
  const snap = state.slotSnaps[audioSlot];
  if (!state.slots[audioSlot].active || !snap) {
    silenceSidetoneAudio();
    return;
  }
  const hz = snap.sidetoneHz;
  const afRaw = Number($("sl-af")?.value ?? 128);
  const now = state.audioCtx.currentTime;
  if (hz >= 100 && hz <= 4000) {
    if (hz !== state.audioLastHz) {
      state.audioOsc.frequency.setTargetAtTime(hz, now, 0.002);
      state.audioLastHz = hz;
    }
    const level = afRaw > 0 ? Math.max(0.02, (afRaw / 255) * 0.14) : 0;
    state.audioGain.gain.setTargetAtTime(level, now, 0.004);
  } else {
    state.audioGain.gain.setTargetAtTime(0, now, 0.004);
    state.audioLastHz = 0;
  }

  // Route real C6746 McASP0 48 kHz audio when active, else fall back to procedural RX synth
  if (isLiveDspAudioActive() && state.dspAudioGain) {
    if (state.rxNoiseGain) state.rxNoiseGain.gain.setTargetAtTime(0, now, 0.01);
    if (state.rxToneGain) state.rxToneGain.gain.setTargetAtTime(0, now, 0.008);
    state.rxToneLastHz = 0;
    const st = state.dspAudioStats;
    let targetGain = 0;
    if (afRaw > 0) {
      if (snap.txActive) {
        targetGain = state.dspAudioTxMon ? Math.max(0.12, (afRaw / 255) * 0.85) : 0;
      } else if (!st?.hwMuted && !st?.scopeActive) {
        targetGain = Math.max(0.04, (afRaw / 255) * 0.95);
      }
    }
    state.dspAudioGain.gain.setTargetAtTime(targetGain, now, 0.01);
    return;
  }

  if (state.dspAudioGain) {
    state.dspAudioGain.gain.setTargetAtTime(0, now, 0.01);
  }

  // Synthesize live RX band noise + tunable beacon audio shaped by DSP Width/Shift/DNR
  if (state.rxNoiseFilter && state.rxNoiseGain && state.rxToneOsc && state.rxToneGain) {
    const rxAudio = computeRxAudioParams({
      rxSignal: state.lastLiveRxSignal,
      mode: snap.rxMode,
      widthCode: snap.widthCode,
      ifShift: snap.ifShift * 10,
      dnrLevel: snap.dnr & 0x0f,
      afRaw,
      cwPitchHz: snap.cwPitch || 700,
      txActive: snap.txActive,
      sidetoneHz: hz >= 100 && hz <= 4000 ? hz : 0,
    });
    state.rxNoiseFilter.frequency.setTargetAtTime(rxAudio.filterFreqHz, now, 0.015);
    state.rxNoiseFilter.Q.setTargetAtTime(rxAudio.filterQ, now, 0.015);
    state.rxNoiseGain.gain.setTargetAtTime(rxAudio.noiseGain, now, 0.015);
    if (rxAudio.toneHz > 0 && rxAudio.toneGain > 0) {
      if (rxAudio.toneHz !== state.rxToneLastHz) {
        state.rxToneOsc.frequency.setTargetAtTime(rxAudio.toneHz, now, 0.005);
        state.rxToneLastHz = rxAudio.toneHz;
      }
      state.rxToneGain.gain.setTargetAtTime(rxAudio.toneGain, now, 0.006);
    } else {
      state.rxToneGain.gain.setTargetAtTime(0, now, 0.008);
      state.rxToneLastHz = 0;
    }
  }
}

function setAudioEnabled(enabled) {
  const btn = $("btn-audio");
  if (enabled) {
    if (!ensureAudioEngine()) {
      setGlobalStatus("WebAudio is not supported in this browser.", "err");
      return;
    }
    if (state.audioCtx.state === "suspended") {
      state.audioCtx.resume().catch(() => {});
    }
    state.audioEnabled = true;
    ensureDspAudioPlayer().then(() => syncDspAudioWorkerConfig());
    applyMetersToActiveSlots();
  } else {
    state.audioEnabled = false;
    silenceSidetoneAudio();
    syncDspAudioWorkerConfig();
  }
  if (btn) {
    btn.textContent = state.audioEnabled ? "Audio: On" : "Audio: Off";
    btn.setAttribute("aria-pressed", state.audioEnabled ? "true" : "false");
    btn.classList.toggle("active", state.audioEnabled);
  }
}

function handleWorkerMessage(msg, source = "primary") {
  if (!msg || typeof msg !== "object") return;
  const reqMap = source === "stock" ? state.stockWorkerReqs : state.workerReqs;

  if (msg.reqId !== undefined && reqMap.has(msg.reqId)) {
    const pending = reqMap.get(msg.reqId);
    reqMap.delete(msg.reqId);
    if (msg.type === "init-error" || msg.type === "boot-error" || msg.type === "req-error") {
      pending.reject(new Error(msg.message || "Simulator worker error"));
    } else {
      pending.resolve(msg);
    }
    return;
  }

  if (msg.type === "boot-progress") {
    if (msg.slots) {
      applyWorkerSlots(msg.slots, msg.dspSlot, msg.jitStatus, source);
      scheduleRender();
    }
    if (msg.statusText && source === "primary") {
      setGlobalStatus(msg.statusText);
    }
    return;
  }

  if (msg.type === "fault") {
    applyWorkerSlots(msg.slots, msg.dspSlot, msg.jitStatus, source);
    state.paused = true;
    silenceSidetoneAudio();
    postWorker({ type: "set-paused", paused: true });
    $("btn-pause").textContent = "Resume";
    setGlobalStatus(msg.message || "CPU fault", "err");
    scheduleRender();
    return;
  }

  if (msg.type === "dsp-audio") {
    handleDspAudioMessage(msg);
    return;
  }

  if (msg.type === "frame") {
    applyWorkerSlots(msg.slots, msg.dspSlot, msg.jitStatus, source);
    if (!state.running || state.booting) return;

    if (!state.paused) {
      let controlsDirty = false;
      for (const s of [0, 1]) {
        if (!state.slots[s].active || !state.slotSnaps[s]) continue;
        const curMs = state.slotSnaps[s].simMs;

        const actions = state.slots[s].scheduledActions;
        for (let i = actions.length - 1; i >= 0; i--) {
          if (curMs >= actions[i].atMs) {
            const act = actions[i];
            actions.splice(i, 1);
            act.run(s);
            controlsDirty = true;
          }
        }

        const pending = state.slots[s].scheduledReleases;
        for (let i = pending.length - 1; i >= 0; i--) {
          if (curMs >= pending[i].releaseAtMs) {
            const releasedKey = pending[i].keyId;
            pending.splice(i, 1);
            syncKeyState(s, releasedKey);
            controlsDirty = true;
          }
        }
      }

      if (controlsDirty) {
        refreshButtonHighlights();
      }

      if (state.slots[1]?.active && state.slotSnaps[1]) {
        drainPatchedCatQueue(state.slotSnaps[1].simMs);
      }

      if (
        state.slots[1]?.active &&
        state.slotSnaps[1] &&
        state.bootedPatchIds?.has("atas-tune") &&
        !state.completedMissions.has("atas-tune")
      ) {
        const curTarget = state.slotSnaps[1].atasTargetIdx;
        if (state.lastAtasTargetIdx === null) {
          state.lastAtasTargetIdx = curTarget;
        } else if (curTarget !== state.lastAtasTargetIdx && curTarget <= 4) {
          state.lastAtasTargetIdx = curTarget;
          recordUserInteraction({ type: "atas-target-change", targetIdx: curTarget });
        }
      }

      syncDvsAudio();
      updateSidetoneAudio();
    }

    scheduleRender();
  }
}

function dispatchPatchedCatEntry(entry) {
  if (!entry || !state.running || state.booting || !state.slots[1]?.active) return;
  if (entry.log) appendCatLog(`> ${entry.cmd}`);
  postWorker({ type: "cat-write", slot: 1, cmd: entry.cmd });
  if (/^EX1901[0-4];$/i.test(entry.cmd) && state.bootedPatchIds?.has("atas-tune")) {
    recordUserInteraction({ type: "atas-target-change", targetIdx: Number(entry.cmd[6]) });
  }
}

function drainPatchedCatQueue(nowMs = getSlotSimMs(1)) {
  if (!state.running || state.booting || state.paused || !state.slots[1]?.active) return;
  const { entry, nextAllowedAtMs } = dequeueDuePatchedCatCommand(
    state.patchedCatQueue,
    nowMs,
    state.patchedCatNextAtMs
  );
  if (!entry) return;
  state.patchedCatNextAtMs = nextAllowedAtMs;
  dispatchPatchedCatEntry(entry);
}

function schedulePatchedCatWrite(rawCmd, { log = true, spacingMs = 55, delayMs = 0, dedupe = false } = {}) {
  if (!state.running || state.booting || !state.slots[1]?.active) return;
  const nowMs = getSlotSimMs(1);
  const notBeforeMs = delayMs > 0 ? nowMs + delayMs : 0;
  const added = enqueuePatchedCatCommand(state.patchedCatQueue, rawCmd, {
    log,
    spacingMs,
    notBeforeMs,
    dedupe,
  });
  if (added && !state.paused) {
    drainPatchedCatQueue(nowMs);
  }
}

function sendCatCommand(rawCmd) {
  if (!state.running || state.booting) return;
  let cmd = rawCmd.trim();
  if (!cmd) return;
  if (!cmd.endsWith(";")) cmd += ";";
  const slots = targetSlots("shared");
  appendCatLog(`> ${cmd}`);
  for (const s of slots) {
    postWorker({ type: "cat-write", slot: s, cmd });
  }
  if (/^EX1901[0-4];$/i.test(cmd) && state.bootedPatchIds?.has("atas-tune")) {
    recordUserInteraction({ type: "atas-target-change", targetIdx: Number(cmd[6]) });
  }
}

function activeSettingsProfileCommands() {
  const installed = state.bootedPatchIds;
  if (!installed?.size) return [];
  const presetId = state.bootedPresetId ?? state.selectedPresetId;
  return getAutoApplyProfileCommands(presetId, installed);
}

function applyActiveSettingsProfile({ auto = false } = {}) {
  if (!state.running || state.booting || !state.slots[1]?.active) return [];
  const entries = activeSettingsProfileCommands();
  if (!entries.length) return [];
  const preset = ACTIVE_PRESETS.find((p) => p.id === (state.bootedPresetId ?? state.selectedPresetId));
  const presetLabel = preset ? preset.shortLabel.replace(/^★\s*/, "") : "Preset";
  const summary = entries.map(({ menu, value }) => `${menu}=${value}`).join(", ");
  appendCatLog(`# ${auto ? "Auto-applying" : "Applying"} ${presetLabel} defaults (${summary})`);
  for (const { menu, value, cmd, readCmd } of entries) {
    state.liveMenuValues.set(menu, value);
    schedulePatchedCatWrite(cmd, { log: true, spacingMs: 55, delayMs: auto ? 120 : 0 });
    schedulePatchedCatWrite(readCmd, { log: false, spacingMs: 55 });
  }
  state.autoAppliedPreset = { presetId: preset?.id ?? null, presetLabel, count: entries.length };
  renderPresetSettingsPanel();
  const msg = auto
    ? `Auto-applied ${presetLabel} defaults (${summary}) over virtual CAT.`
    : `Applied ${entries.length} ${presetLabel} Menu ${entries.length === 1 ? "default" : "defaults"} (${summary}) over virtual CAT.`;
  setPresetSettingsStatus(msg, "ok");
  if (!auto) {
    setGlobalStatus(msg, "ok");
  }
  return entries;
}

function scheduleAutoApplyPresetDefaults() {
  if (!state.running || state.booting || !state.slots[1]?.active || !state.bootedPresetId) return;
  const entries = getAutoApplyProfileCommands(state.bootedPresetId, state.bootedPatchIds);
  if (!entries.length) return;
  applyActiveSettingsProfile({ auto: true });
}

function queryActivePresetSettingsOverCat() {
  if (!state.running || state.booting || !state.slots[1]?.active || !state.bootedPatchIds?.size) return;
  const model = buildSimPresetSettingsModel(state.bootedPatchIds, state.bootedPresetId, state.liveMenuValues);
  if (!model.allItems.length) return;
  for (const item of model.allItems) {
    schedulePatchedCatWrite(item.readCmd, { log: false, spacingMs: 55, dedupe: true });
  }
}

function applyLiveMenuSetting(item, nextValue) {
  if (!state.running || state.booting || !state.slots[1]?.active) return;
  const cmd = encodeMenuSet(item.menu, nextValue, state.bootedPatchIds);
  if (!cmd) return;
  state.liveMenuValues.set(item.menu, nextValue);
  syncPresetSettingsControlValue(item.menu, nextValue);
  schedulePatchedCatWrite(cmd, { log: true, spacingMs: 55 });
  schedulePatchedCatWrite(item.readCmd, { log: false, spacingMs: 55 });
  setPresetSettingsStatus(
    `Sent ${cmd} → Menu ${item.menu} ${item.title} = ${nextValue} (Patched radio).`,
    "ok"
  );
}

function resetPresetSettingsToFirmwareDefaults() {
  if (!state.running || state.booting || !state.slots[1]?.active) return [];
  const commands = buildResetFirmwareDefaultsCommands(state.bootedPatchIds, state.bootedPresetId);
  if (!commands.length) return [];
  appendCatLog(`# Resetting ${commands.length} active Menu settings to firmware defaults`);
  for (const { menu, value, cmd, readCmd } of commands) {
    state.liveMenuValues.set(menu, value);
    schedulePatchedCatWrite(cmd, { log: true, spacingMs: 55 });
    schedulePatchedCatWrite(readCmd, { log: false, spacingMs: 55 });
  }
  state.autoAppliedPreset = null;
  renderPresetSettingsPanel();
  const msg = `Reset ${commands.length} active ${commands.length === 1 ? "setting" : "settings"} to firmware defaults over virtual CAT.`;
  setPresetSettingsStatus(msg, "ok");
  setGlobalStatus(msg, "ok");
  return commands;
}

/* ── Guided Interactive Demo Macros (With Live Faceplate Animation) ────── */

async function powerCycleRadios(
  doneMessage = "Power-cycled radio (saved FRAM settings preserved)."
) {
  if (!state.running || state.booting) return false;
  cancelPendingAutoDemo();
  cancelFHoldMissionTimer();
  state.booting = true;
  const prevPaused = state.paused;
  state.paused = true;
  silenceSidetoneAudio();
  syncControlButtons();
  const active = [0, 1].filter((s) => state.slots[s].active);
  state.keyboardPaddleRoles.clear();
  state.cwInput.clearAll();
  state.cwKyrMismatchDismissed = false;
  hideKyrMismatchHint();
  for (const s of active) {
    clearSlotInputs(s);
    state.dvsLastSnap[s] = null;
    resetDvsRecSlot(s);
    state.lcdRenderKey[s] = "";
    state.benchDirty[s] = true;
  }
  updateMicButtonUi();
  state.fc50Booted = Boolean($("chk-fc50")?.checked);
  let ok = true;
  try {
    if (state.dualDspActive && state.stockWorker && state.stockWorkerReady) {
      const meters = currentMetersConfig();
      const cw = currentCwKeyState();
      const [stockRes, patchedRes] = await Promise.all([
        callWorkerOn(state.stockWorker, state.stockWorkerReqs, "power-cycle", {
          activeSlots: [0],
          prevPaused,
          metersConfig: meters,
          cwKeyState: cw,
        }),
        callWorker("power-cycle", {
          activeSlots: [1],
          prevPaused,
          metersConfig: meters,
          cwKeyState: cw,
        }),
      ]);
      applyWorkerSlots(stockRes.slots, 0, stockRes.jitStatus, "stock");
      applyWorkerSlots(patchedRes.slots, 1, patchedRes.jitStatus, "primary");
    } else {
      const res = await callWorker("power-cycle", {
        activeSlots: active,
        prevPaused,
        metersConfig: currentMetersConfig(),
        cwKeyState: currentCwKeyState(),
      });
      applyWorkerSlots(res.slots, res.dspSlot, res.jitStatus);
    }
    setGlobalStatus(doneMessage, "ok");
  } catch (err) {
    ok = false;
    setGlobalStatus(err.message, "err");
  }
  state.booting = false;
  state.paused = prevPaused;
  state.patchedCatRxBuf = "";
  state.patchedCatQueue = [];
  state.patchedCatNextAtMs = 0;
  syncControlButtons();
  syncDspAudioWorkerConfig();
  refreshButtonHighlights();
  renderVisibleNow();
  if (ok && reconcilePendingBootOrDspView()) {
    return false;
  }
  if (ok && state.guidedTab === "settings") {
    queryActivePresetSettingsOverCat();
  }
  return ok;
}

function modIsOpen(tool) {
  const snap = state.slotSnaps[1];
  if (!snap) return false;
  if (tool === "QTUNE") return Boolean(snap.qtuneOpen);
  return tool === "PROFL" && snap.proflState === 2;
}

function openModsModeHelper() {
  const slot = state.slots[1];
  if (!slot) return;
  const later = (ms, run) => slot.scheduledActions.push({ atMs: getSlotSimMs(1) + ms, run });
  const press = (keyId, durationMs) => {
    slot.scheduledReleases.push({ keyId, releaseAtMs: getSlotSimMs(1) + durationMs });
    syncKeyState(1, keyId);
    refreshButtonHighlights();
  };
  let pages = 0;
  let turns = 0;
  const seek = () => {
    if (!state.running || state.booting) return;
    const current = state.slotSnaps[1]?.modsTool ?? null;
    if (current === "MODE") {
      press(KEY_IDS.MULTI_PUSH, 110);
      setGuidedNote("Opened MODE SELECT via MODS → MODE (Band Up/Down v3.0). Turn VFO/MULTI and click MULTI to choose.", "ok");
    } else if (current && turns++ < 8) {
      postWorker({ type: "turn-multi", slot: 1, delta: 1 });
      rotateKnobVisual("shared", "multi", 1);
      later(330, seek);
    } else if (!current && !turns && pages++ < 8 && !(state.slotSnaps[1]?.proflState)) {
      press(KEY_IDS.F, 100);
      later(370, seek);
    } else {
      setGuidedNote("Return to idle receive and click Mode again to open MODS → MODE.", "err");
    }
  };
  setGuidedNote("Band Up/Down v3.0 suppresses long-press [BAND]; opening MODS → MODE…", "ok");
  seek();
}

// Drive only the simulated patched radio. Never assume the starting
// F-LIST page, the installed tools, or the remembered highlight.
function demoGridTool(tool, press) {
  const slot = state.slots[1];
  const later = (ms, run) => slot.scheduledActions.push({ atMs: getSlotSimMs(1) + ms, run });
  let pages = 0;
  let turns = 0;
  const stop = () => setGuidedNote("Return to receive and try again. The demo stopped without selecting another tool.", "err");
  const seek = () => {
    if (modIsOpen(tool)) return describe();
    const current = state.slotSnaps[1]?.modsTool ?? null;
    if (current === tool) {
      press(1, KEY_IDS.MULTI_PUSH, 0, 110);
      later(340, describe);
    } else if (current && turns++ < 6) {
      postWorker({ type: "turn-multi", slot: 1, delta: 1 });
      rotateKnobVisual("shared", "multi", 1);
      later(330, seek);
    } else if (!current && !turns && pages++ < 8 && !(state.slotSnaps[1]?.proflState)) {
      press(1, KEY_IDS.F, 0, 100);
      later(370, seek);
    } else stop();
  };
  const describe = () => {
    if (!modIsOpen(tool)) return stop();
    setGuidedNote(tool === "PROFL"
      ? "PROFL is open. Turn MULTI to choose a slot. Tap to load, hold about a second to save or tap F to go back."
      : "QTUNE started on one press. Watch SWR and the countdown. Press MULTI again to stop. AUTO ends on steady low indicated SWR or at 30 s; fixed times ignore dips.", "ok");
  };
  setGuidedNote("Tapping F to MODS and selecting " + tool + " with MULTI…", "ok");
  seek();
}

async function runGuidedDemo(demoId) {
  if (!state.running || state.booting) return;
  cancelPendingAutoDemo();
  if (!demoAvailable(demoId, state.bootedPatchIds)) {
    setGuidedTab("demos");
    setGuidedNote("Select the required mods and restart with the catalog patches to use this demo.", "err");
    return;
  }
  const gridDemo = demoId === "quick-tune" || demoId === "profiles";
  if (state.paused) {
    state.paused = false;
    postWorker({ type: "set-paused", paused: false });
    $("btn-pause").textContent = "Pause";
  }

  const activeSlots = targetSlots("shared");
  if (activeSlots.length === 0) return;
  const comparing = state.viewMode === "both";

  const scheduleHold = (slot, keyId, delayMs, durationMs) => {
    const baseMs = getSlotSimMs(slot);
    if (delayMs <= 0) {
      state.slots[slot].scheduledReleases.push({ keyId, releaseAtMs: baseMs + durationMs });
      syncKeyState(slot, keyId);
      refreshButtonHighlights();
    } else {
      state.slots[slot].scheduledActions.push({
        atMs: baseMs + delayMs,
        run: (s) => {
          const cur = getSlotSimMs(s);
          state.slots[s].scheduledReleases.push({ keyId, releaseAtMs: cur + durationMs });
          syncKeyState(s, keyId);
        },
      });
    }
  };

  if (demoId === "shift-preview") {
    showInspector("f");
    for (const s of activeSlots) {
      scheduleHold(s, KEY_IDS.F, 0, 1050);
    }
    setGuidedNote("Holding [F] for one second. Look for " + shiftPreview(state.bootedPatchIds) + " on the patched radio.", "ok");
  } else if (demoId === "dual-tx") {
    showInspector("ptt");
    const nextPtt = !activeSlots.every((s) => state.slots[s].pttLatched);
    for (const s of activeSlots) {
      state.slots[s].pttLatched = nextPtt;
      syncPttState(s);
    }
    refreshButtonHighlights();
    setGuidedNote(
      nextPtt
        ? "PTT TX keyed: watch the live SWR bar appear right below PO! Try dragging the TX Forward / Reflected sliders below."
        : "Returned to RX: Patched automatically restores VFO-B on the lower line.",
      "ok"
    );
  } else if (demoId === "band-up") {
    showInspector("band");
    for (const s of activeSlots) {
      scheduleHold(s, KEY_IDS.BAND, 0, 140);
    }
    const bandHint = state.bootedPatchIds.has("band-key")
      ? "PICKER (default) opens Band Select. Choose UP-DN in Menu 19-05 to step up with BAND and down with FAST + BAND."
      : "Patched steps up one band. Hold FAST and tap BAND to step down.";
    setGuidedNote((comparing ? "Stock opens the band selector. " : "") + bandHint, "ok");
  } else if (demoId === "multi-power") {
    showInspector("multi");
    for (const s of activeSlots) {
      scheduleHold(s, KEY_IDS.F, 0, 850);
      const baseMs = getSlotSimMs(s);
      state.slots[s].scheduledActions.push({
        atMs: baseMs + 360,
        run: (slot) => {
          postWorker({ type: "turn-multi", slot, delta: 1 });
          if (slot === activeSlots[0]) rotateKnobVisual("shared", "multi", 1);
        },
      });
      state.slots[s].scheduledActions.push({
        atMs: baseMs + 560,
        run: (slot) => {
          postWorker({ type: "turn-multi", slot, delta: 1 });
          if (slot === activeSlots[0]) rotateKnobVisual("shared", "multi", 1);
        },
      });
    }
    setGuidedNote(
      "Held [F] and turned MULTI twice. With the default binding, the preview gives way to HF SSB PWR above the new watt setting. Each click saves automatically.",
      "ok"
    );
  } else if (demoId === "softkey-flip") {
    showInspector("clar");
    for (const s of activeSlots) {
      scheduleHold(s, KEY_IDS.F, 0, 750);
      scheduleHold(s, KEY_IDS.CLAR, 320, 150);
    }
    setGuidedNote(
      "Pressed [F] + [CLAR]. Look for P1 or P2 on the left, even if the keys match. Hold [F] again to preview the other page above CLAR.",
      "ok"
    );
  } else if (demoId === "volt-sag") {
    const cur = Number($("sl-vdd").value);
    const next = cur <= 115 ? 138 : 112;
    $("sl-vdd").value = String(next);
    applyMetersToActiveSlots();
    sendCatCommand("RM8;");
    setGuidedNote(
      `Set battery voltage to ${(next / 10).toFixed(1)} V and sent RM8; over CAT — watch the top-right voltmeter update (check Bench Tools for the CAT reply RM8${next};).`,
      "ok"
    );
  } else if (gridDemo) {
    if (state.viewMode !== "patched") {
      setViewMode("patched");
      if (state.booting) {
        state.pendingDemo = demoId;
        return;
      }
    }
    showInspector("multi");
    demoGridTool(demoId === "profiles" ? "PROFL" : "QTUNE", scheduleHold);
  } else if (demoId === "atas-tune") {
    showInspector("atas");
    if (state.hasPatched && state.viewMode !== "both") {
      setViewMode("both");
      if (state.booting) {
        state.pendingDemo = demoId;
        return;
      }
    }
    const atasChk = $("chk-atas");
    const fc50Chk = $("chk-fc50");
    if (fc50Chk && fc50Chk.checked) {
      fc50Chk.checked = false;
      state.fc50Booted = false;
    }
    if (atasChk && !atasChk.checked) {
      atasChk.checked = true;
      applyMetersToActiveSlots();
    }
    sendCatCommand("EX19012;");
    sendCatCommand("EX1901;");
    setGuidedNote(
      "Attached Virtual ATAS-120A and sent EX19012; / EX1901; (Menu 19-01 ATAS TARGET): Patched updates the persisted SWR stop threshold to <=1.8 (check Bench Tools CAT log), while Stock replies ?;!",
      "ok"
    );
  } else if (demoId === "fc50-waitdefer") {
    showInspector("fc50");
    if (state.hasPatched && state.viewMode !== "both") {
      setViewMode("both");
      if (state.booting) {
        state.pendingDemo = demoId;
        return;
      }
    }
    const fc50Chk = $("chk-fc50");
    const atasChk = $("chk-atas");
    if (atasChk && atasChk.checked) {
      atasChk.checked = false;
    }
    if (fc50Chk && !fc50Chk.checked) {
      fc50Chk.checked = true;
      applyMetersToActiveSlots();
    }
    if (!state.fc50Booted) {
      setGuidedNote(
        "Power-cycling with Virtual FC-50 attached so the radio detects the external tuner at boot…",
        ""
      );
      const ok = await powerCycleRadios(
        "Power-cycled with Virtual FC-50 attached — running WAIT Defer demo…"
      );
      if (!ok || !state.running) return;
      if (state.paused) {
        state.paused = false;
        postWorker({ type: "set-paused", paused: false });
        $("btn-pause").textContent = "Pause";
      }
    }
    const demoSlots = targetSlots("shared");
    if (demoSlots.length === 0) return;
    const writeCat = (slot, cmd) => {
      postWorker({ type: "cat-write", slot, cmd });
    };
    for (const s of demoSlots) {
      writeCat(s, "EX16151;AC001;");
      const baseMs = getSlotSimMs(s);
      state.slots[s].scheduledActions.push({
        atMs: baseMs + 550,
        run: (slot) => writeCat(slot, "FA007009900;"),
      });
      for (let step = 0; step < 20; step++) {
        state.slots[s].scheduledActions.push({
          atMs: baseMs + 700 + step * 50,
          run: (slot) => {
            postWorker({ type: "turn-dial", slot, delta: 4 });
            if (slot === demoSlots[0]) rotateKnobVisual("shared", "vfo", 4);
          },
        });
      }
    }
    setGuidedNote(
      "Virtual FC-50 engaged. WAIT Defer is opt-in only. The simulator fork uses encoder motion instead of the upstream timer.",
      "ok"
    );
  }
}

/* ── Physical Keyboard Shortcuts & Web MIDI Keyer ──────────────────────── */

const MIDI_ROLE_LABELS = {
  dit: "Left / Dit",
  dah: "Right / Dah",
  straight: "Straight Key",
  ptt: "PTT",
};

const MIDI_PRESET_NOTES = {
  "halikey-midi":
    "MoMIDI defaults: Note 20 (Left/Dit), Note 21 (Right/Dah), Note 30 (Straight), Note 31 (PTT — ignored in CW mode so shared Tip/PTT does not fight break-in).",
  "halikey-pro":
    "MoMIDI defaults: Note 30 (hardware keyer / 4 top msg buttons — turn FT-891 KYR off via KR0;), Notes 20/21 (Software keyer mode), Note 31 (dedicated PTT in all modes). Tip: leave Audio: Off if listening via HaliKey Pro’s ~2 ms hardware sidetone.",
  "vail-midi":
    "MIDI Channel 1: Notes 1/2 (Dit/Dah paddle passthrough), Note 0 (Vail internal keyer / straight key — turn FT-891 KYR off via KR0;).",
  custom:
    "Custom note mapping (0–127, blank = disabled). Click Learn and press a paddle or PTT switch on your connected MIDI adapter to capture its note.",
};

function persistCwSettings() {
  saveKeyerSettings(undefined, state.cwSettings);
}

function setMidiStatus(msg, cls = "") {
  const el = $("midi-status");
  if (!el) return;
  el.textContent = msg;
  el.className = "status-line cw-midi-status" + (cls ? ` ${cls}` : "");
}

function hideKyrMismatchHint({ dismiss = false } = {}) {
  if (dismiss) state.cwKyrMismatchDismissed = true;
  $("cw-kyr-mismatch")?.classList.add("hidden");
}

function maybeShowKyrMismatchHint(noteLabel) {
  if (!state.running || state.booting) return;
  const targets = targetSlots("shared");
  const conflict = targets.some((s) => isSlotInCwMode(s) && isSlotKyrEnabled(s));
  if (!conflict) {
    hideKyrMismatchHint();
    return;
  }
  if (state.cwKyrMismatchDismissed) return;
  const banner = $("cw-kyr-mismatch");
  const text = $("cw-kyr-mismatch-text");
  if (!banner || !text) return;
  const extra =
    state.cwSettings.preset === "halikey-pro"
      ? " Or switch HaliKey Pro to Software keyer mode (Notes 20/21)."
      : "";
  text.textContent =
    `Straight-key input (${noteLabel}) received while FT-891 internal keyer (KYR) is ON — turn KYR off (KR0;) so the radio doesn’t re-key elements as dits.${extra}`;
  banner.classList.remove("hidden");
}

function renderCwKeyerSettingsUi() {
  const s = state.cwSettings;
  const ctrlChk = $("chk-cw-ctrl-paddles");
  const swapChk = $("chk-cw-swap-paddles");
  const presetSel = $("select-midi-preset");
  const customBox = $("cw-midi-custom");
  const noteEl = $("cw-midi-preset-note");
  const chSel = $("select-midi-channel");
  const ignChk = $("chk-midi-ignore-ptt-cw");

  if (ctrlChk) ctrlChk.checked = Boolean(s.ctrlPaddles);
  if (swapChk) swapChk.checked = Boolean(s.swapPaddles);
  if (presetSel) presetSel.value = s.preset;
  if (customBox) customBox.classList.toggle("hidden", s.preset !== "custom");
  if (noteEl) noteEl.textContent = MIDI_PRESET_NOTES[s.preset] || "";
  if (chSel) chSel.value = s.customChannel === null ? "" : String(s.customChannel);
  if (ignChk) ignChk.checked = Boolean(s.customIgnorePttInCw);

  for (const role of ["dit", "dah", "straight", "ptt"]) {
    const inp = $(`input-midi-note-${role}`);
    if (inp) {
      const val = s.customNotes[role];
      inp.value = val === null || val === undefined ? "" : String(val);
    }
    const learnBtn = document.querySelector(`[data-midi-learn="${role}"]`);
    if (learnBtn) {
      const learning = state.midiLearnRole === role;
      learnBtn.classList.toggle("learning", learning);
      learnBtn.setAttribute("aria-pressed", learning ? "true" : "false");
      learnBtn.textContent = learning ? "Press key…" : "Learn";
    }
  }
}

function unbindActiveMidiPort({ clearInput = true } = {}) {
  const hadLearn = state.midiLearnRole !== null;
  state.midiLearnRole = null;
  if (state.midiPort) {
    state.midiPort.onmidimessage = null;
    state.midiPort = null;
  }
  if (clearInput) {
    state.cwInput.clearSource("midi");
    syncCwKeyToActiveSlots();
  }
  if (hadLearn) {
    renderCwKeyerSettingsUi();
  }
}

function handleMidiMessage(ev) {
  if (!ev || !ev.data) return;
  const portName = state.midiPort?.name || "MIDI";

  if (state.midiLearnRole) {
    const noteEv = parseMidiNoteEvent(ev.data);
    if (noteEv && noteEv.pressed) {
      const role = state.midiLearnRole;
      state.midiLearnRole = null;
      state.cwSettings.preset = "custom";
      const { customNotes, displacedRoles } = assignCustomMidiNote(
        state.cwSettings.customNotes,
        role,
        noteEv.note
      );
      state.cwSettings.customNotes = customNotes;
      state.cwInput.clearSource("midi");
      syncCwKeyToActiveSlots();
      persistCwSettings();
      renderCwKeyerSettingsUi();
      const clearedSuffix =
        displacedRoles.length > 0
          ? ` (cleared ${displacedRoles.map((r) => MIDI_ROLE_LABELS[r]).join(", ")})`
          : "";
      setMidiStatus(
        `Learned Note ${noteEv.note} (Ch ${noteEv.channel}) for ${MIDI_ROLE_LABELS[role]}${clearedSuffix}.`,
        "ok"
      );
    }
    return;
  }

  if (!state.running || state.booting) return;

  const cfg = resolveEffectiveMidiConfig(state.cwSettings);
  const targets = targetSlots("shared");
  const isCwMode = targets.some((s) => isSlotInCwMode(s));
  const parsed = parseMidiKeyMessage(ev.data, cfg, { isCwMode });
  if (!parsed) return;

  if (parsed.ignored) {
    setMidiStatus(`${portName} · Note ${parsed.note} (PTT ignored in CW mode)`);
    return;
  }

  const wasMidiPtt = state.cwInput.snapshot().sources.midi.ptt;
  state.cwInput.setSource("midi", parsed.role, parsed.pressed);
  syncCwKeyToActiveSlots();
  if (!(parsed.role === "ptt" && !parsed.pressed && !wasMidiPtt)) {
    setMidiStatus(
      `${portName} · Note ${parsed.note} (${MIDI_ROLE_LABELS[parsed.role]} ${parsed.pressed ? "DOWN" : "UP"})`,
      "ok"
    );
  }

  if (parsed.role === "straight" && parsed.pressed) {
    maybeShowKyrMismatchHint(`Note ${parsed.note}`);
  }
}

function attachMidiPortById(portId, { persistPreferred = false } = {}) {
  unbindActiveMidiPort({ clearInput: true });
  state.midiPortId = "";
  if (!state.midiAccess || !portId) return false;
  const port = state.midiAccess.inputs.get(portId);
  if (!port || port.state !== "connected") return false;
  state.midiPort = port;
  state.midiPortId = port.id;
  port.onmidimessage = handleMidiMessage;

  if (port.name) {
    const suggested = suggestPresetForPortName(port.name);
    let settingsChanged = false;
    const isNewPortName = port.name !== state.cwSettings.preferredPortName;
    if (
      shouldAutoSuggestPreset({
        portName: port.name,
        preferredPortName: state.cwSettings.preferredPortName,
        currentPreset: state.cwSettings.preset,
      })
    ) {
      if (suggested && suggested !== state.cwSettings.preset) {
        state.cwSettings.preset = suggested;
        renderCwKeyerSettingsUi();
        settingsChanged = true;
      }
    }
    if ((persistPreferred || suggested !== null) && isNewPortName) {
      state.cwSettings.preferredPortName = port.name;
      settingsChanged = true;
    }
    if (settingsChanged) {
      persistCwSettings();
    }
  }
  const presetLabel = CW_MIDI_PRESETS[state.cwSettings.preset]?.label || state.cwSettings.preset;
  setMidiStatus(`Connected: ${port.name || "MIDI Input"} (${presetLabel})`, "ok");
  return true;
}

function refreshMidiPorts() {
  const sel = $("select-midi-port");
  if (!sel) return;
  if (!state.midiAccess) {
    sel.innerHTML = '<option value="">Not connected</option>';
    sel.disabled = true;
    return;
  }

  const inputs = Array.from(state.midiAccess.inputs.values()).filter((p) => p.state === "connected");
  sel.innerHTML = "";
  if (inputs.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No MIDI inputs found";
    sel.appendChild(opt);
    sel.disabled = true;
    unbindActiveMidiPort({ clearInput: true });
    state.midiPortId = "";
    setMidiStatus("MIDI connected — plug in a HaliKey MIDI, HaliKey Pro, or Vail adapter.", "");
    return;
  }

  sel.disabled = false;
  for (const p of inputs) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name || p.manufacturer || `MIDI Input (${p.id})`;
    sel.appendChild(opt);
  }

  // Keep current port if still connected
  if (state.midiPortId && inputs.some((p) => p.id === state.midiPortId)) {
    sel.value = state.midiPortId;
    return;
  }

  // Try to reconnect preferred port by name, then auto-detect HaliKey/Vail, else first port
  let chosen = null;
  if (state.cwSettings.preferredPortName) {
    chosen = inputs.find((p) => p.name === state.cwSettings.preferredPortName) || null;
  }
  if (!chosen) {
    chosen = inputs.find((p) => suggestPresetForPortName(p.name) !== null) || inputs[0];
  }
  if (chosen) {
    sel.value = chosen.id;
    attachMidiPortById(chosen.id, { persistPreferred: false });
  }
}

function disconnectMidi() {
  state.midiLearnRole = null;
  unbindActiveMidiPort({ clearInput: true });
  state.midiPortId = "";
  if (state.midiAccess) {
    state.midiAccess.onstatechange = null;
    state.midiAccess = null;
  }
  const btn = $("btn-midi-connect");
  if (btn) btn.textContent = "Connect MIDI";
  refreshMidiPorts();
  renderCwKeyerSettingsUi();
  setMidiStatus("MIDI disconnected.");
}

async function connectMidi() {
  if (typeof navigator === "undefined" || typeof navigator.requestMIDIAccess !== "function") {
    setMidiStatus("Web MIDI is unavailable in this browser. Keyboard [ / ] paddles remain available.", "err");
    return;
  }
  if (state.midiAccess) {
    disconnectMidi();
    return;
  }
  const btn = $("btn-midi-connect");
  if (btn) btn.disabled = true;
  setMidiStatus("Requesting Web MIDI access…");
  try {
    const access = await navigator.requestMIDIAccess({ sysex: false });
    state.midiAccess = access;
    access.onstatechange = () => {
      refreshMidiPorts();
    };
    if (btn) btn.textContent = "Disconnect MIDI";
    refreshMidiPorts();
  } catch (err) {
    setMidiStatus(`Web MIDI access denied or unavailable (${err?.message || "blocked"}). Keyboard [ / ] paddles remain available.`, "err");
  } finally {
    if (btn) btn.disabled = false;
  }
}

function setupCwMidiControls() {
  renderCwKeyerSettingsUi();

  const midiAvailable = typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
  const connectBtn = $("btn-midi-connect");
  if (!midiAvailable) {
    if (connectBtn) connectBtn.disabled = true;
    setMidiStatus("Web MIDI is unavailable in this browser (use Chrome/Edge/Brave desktop). Keyboard [ / ] paddles remain available.");
  }

  connectBtn?.addEventListener("click", () => {
    connectMidi();
  });

  $("select-midi-port")?.addEventListener("change", (ev) => {
    const portId = ev.target.value;
    attachMidiPortById(portId, { persistPreferred: true });
  });

  $("select-midi-preset")?.addEventListener("change", (ev) => {
    const nextPreset = ev.target.value;
    state.midiLearnRole = null;
    state.cwSettings.preset = nextPreset;
    state.cwInput.clearSource("midi");
    syncCwKeyToActiveSlots();
    persistCwSettings();
    renderCwKeyerSettingsUi();
    if (state.midiPort) {
      const label = CW_MIDI_PRESETS[nextPreset]?.label || nextPreset;
      setMidiStatus(`Connected: ${state.midiPort.name || "MIDI Input"} (${label})`, "ok");
    }
  });

  $("chk-cw-ctrl-paddles")?.addEventListener("change", (ev) => {
    state.cwSettings.ctrlPaddles = Boolean(ev.target.checked);
    clearKeyboardCwPaddles();
    persistCwSettings();
  });

  $("chk-cw-swap-paddles")?.addEventListener("change", (ev) => {
    state.cwSettings.swapPaddles = Boolean(ev.target.checked);
    clearKeyboardCwPaddles();
    state.cwInput.clearSource("midi");
    syncCwKeyToActiveSlots();
    persistCwSettings();
  });

  for (const role of ["dit", "dah", "straight", "ptt"]) {
    $(`input-midi-note-${role}`)?.addEventListener("change", (ev) => {
      const raw = ev.target.value.trim();
      const { customNotes, displacedRoles } = assignCustomMidiNote(
        state.cwSettings.customNotes,
        role,
        raw === "" ? null : raw
      );
      state.cwSettings.customNotes = customNotes;
      state.cwInput.clearSource("midi");
      syncCwKeyToActiveSlots();
      persistCwSettings();
      renderCwKeyerSettingsUi();
      if (displacedRoles.length > 0) {
        setMidiStatus(
          `Assigned Note ${customNotes[role]} to ${MIDI_ROLE_LABELS[role]} (cleared ${displacedRoles.map((r) => MIDI_ROLE_LABELS[r]).join(", ")}).`
        );
      }
    });
    document.querySelector(`[data-midi-learn="${role}"]`)?.addEventListener("click", () => {
      if (!state.midiPort) {
        setMidiStatus("Connect a MIDI input first to use Learn.", "err");
        return;
      }
      state.midiLearnRole = state.midiLearnRole === role ? null : role;
      state.cwInput.clearSource("midi");
      syncCwKeyToActiveSlots();
      renderCwKeyerSettingsUi();
      if (state.midiLearnRole) {
        setMidiStatus(`Listening for ${MIDI_ROLE_LABELS[role]} — press a paddle or switch on ${state.midiPort.name || "MIDI"}…`);
      } else {
        setMidiStatus(`Connected: ${state.midiPort.name || "MIDI Input"} (Custom)`, "ok");
      }
    });
  }

  $("select-midi-channel")?.addEventListener("change", (ev) => {
    state.cwSettings.customChannel = sanitizeMidiChannel(ev.target.value);
    state.cwInput.clearSource("midi");
    syncCwKeyToActiveSlots();
    persistCwSettings();
  });

  $("chk-midi-ignore-ptt-cw")?.addEventListener("change", (ev) => {
    state.cwSettings.customIgnorePttInCw = Boolean(ev.target.checked);
    state.cwInput.clearSource("midi");
    syncCwKeyToActiveSlots();
    persistCwSettings();
  });

  $("btn-cw-kyr-off")?.addEventListener("click", () => {
    sendCatCommand("KR0;");
    hideKyrMismatchHint();
  });
  $("btn-cw-kyr-dismiss")?.addEventListener("click", () => {
    hideKyrMismatchHint({ dismiss: true });
  });
}

function setupKeyboardShortcuts() {
  window.addEventListener("keydown", (ev) => {
    // If a non-Ctrl key is pressed while Ctrl is held (e.g. Ctrl+C/Ctrl+R),
    // release any Ctrl-paddle state and never block the browser shortcut.
    if (ev.ctrlKey && ev.code !== "ControlLeft" && ev.code !== "ControlRight") {
      clearKeyboardCwPaddles();
    }

    const action = mapKeyboardEvent(ev, { ctrlPaddles: state.cwSettings.ctrlPaddles });
    if (!action) return;

    if (action.type === "release-all") {
      ev.preventDefault();
      releaseAllChordsAndLatches({ clearPtt: true });
      return;
    }

    if (!state.running || state.booting) return;
    ev.preventDefault();

    if (action.type === "cw-paddle") {
      if (ev.repeat) return;
      const role = state.cwSettings.swapPaddles
        ? (action.paddle === "dit" ? "dah" : "dit")
        : action.paddle;
      const keyCode = ev.code || (action.paddle === "dit" ? "BracketLeft" : "BracketRight");
      state.keyboardPaddleRoles.set(keyCode, role);
      showInspector(role === "dit" ? "cw-dot" : "cw-dash");
      state.cwInput.setSource("keyboard", role, true);
      syncCwKeyToActiveSlots();
      return;
    }

    if (action.type === "vfo") {
      showInspector("vfo");
      stepVfoForScope("shared", action.delta);
      return;
    }

    if (action.type === "multi") {
      showInspector("multi");
      stepMultiForScope("shared", action.detent);
      return;
    }

    if (action.type === "ptt") {
      if (ev.repeat) return;
      showInspector("ptt");
      const targets = targetSlots("shared");
      for (const s of targets) {
        state.slots[s].keyboardPtt = true;
        syncPttState(s);
      }
      if (targets.includes(1)) {
        recordUserInteraction({ type: "ptt-on" });
      }
      refreshButtonHighlights();
      return;
    }

    if (action.type === "key") {
      if (ev.repeat) return;
      showInspector(action.controlId);
      const targets = targetSlots("shared");
      const fHeldOnPatched = targets.includes(1) && isKeyPressedOnSlot(1, KEY_IDS.F);
      for (const s of targets) {
        state.slots[s].keyboardHeld.add(action.keyId);
        syncKeyState(s, action.keyId);
      }
      if (targets.includes(1)) {
        if (action.keyId === KEY_IDS.F) {
          cancelFHoldMissionTimer();
          state.fHoldMissionTimer = setTimeout(() => {
            state.fHoldMissionTimer = null;
            if (isKeyPressedOnSlot(1, KEY_IDS.F)) {
              recordUserInteraction({ type: "f-shift" });
            }
          }, 300);
        } else {
          recordUserInteraction({ type: "key-press", keyId: action.keyId, fHeld: fHeldOnPatched });
        }
      }
      refreshButtonHighlights();
    }
  });

  window.addEventListener("keyup", (ev) => {
    const action = mapKeyboardEvent(ev, { ignoreContext: true, ctrlPaddles: state.cwSettings.ctrlPaddles });
    if (!action) return;

    if (action.type === "cw-paddle") {
      const keyCode = ev.code || (action.paddle === "dit" ? "BracketLeft" : "BracketRight");
      const heldRole = state.keyboardPaddleRoles.get(keyCode);
      if (heldRole) {
        state.keyboardPaddleRoles.delete(keyCode);
        const stillHeld = Array.from(state.keyboardPaddleRoles.values()).includes(heldRole);
        if (!stillHeld) {
          state.cwInput.setSource("keyboard", heldRole, false);
          syncCwKeyToActiveSlots();
        }
      }
      return;
    }

    if (action.type === "ptt") {
      let changed = false;
      for (let s = 0; s < 2; s++) {
        if (!state.slots[s].active || !state.slots[s].keyboardPtt) continue;
        state.slots[s].keyboardPtt = false;
        syncPttState(s);
        changed = true;
      }
      if (changed) refreshButtonHighlights();
      return;
    }

    if (action.type === "key") {
      if (action.keyId === KEY_IDS.F) cancelFHoldMissionTimer();
      const releasedSlots = [];
      for (let s = 0; s < 2; s++) {
        if (state.slots[s].keyboardHeld.delete(action.keyId)) {
          syncKeyState(s, action.keyId);
          releasedSlots.push(s);
        }
      }
      if (releasedSlots.length > 0) {
        maybeReleaseOneShotAfterKey(action.keyId, releasedSlots);
        refreshButtonHighlights();
      }
    }
  });

  window.addEventListener("blur", () => {
    // Prevent stuck keys, paddles, or PTT if user switches tabs/windows
    cancelFHoldMissionTimer();
    state.keyboardPaddleRoles.clear();
    state.cwInput.clearAll();
    syncCwKeyToActiveSlots();
    let changed = false;
    for (let s = 0; s < 2; s++) {
      if (state.slots[s].active && state.slots[s].keyboardPtt) {
        state.slots[s].keyboardPtt = false;
        syncPttState(s);
        changed = true;
      }
      if (state.slots[s].keyboardHeld.size > 0) {
        const held = Array.from(state.slots[s].keyboardHeld);
        state.slots[s].keyboardHeld.clear();
        for (const k of held) syncKeyState(s, k);
        changed = true;
      }
    }
    if (changed) refreshButtonHighlights();
  });
}

/* ── Firmware File Loading (.ZIP, .SFL, .bin) ──────────────────────────── */

function updateCacheBar(visible, text = "", cached = visible) {
  state.hasCachedFirmware = cached;
  $("fw-cache-bar").classList.toggle("hidden", !visible);
  $("fw-cache-text").textContent = text;
  updateSetupSummary();
}

function persistVerifiedFirmwareInBackground(payload, cacheSeq, successMsg) {
  updateCacheBar(true, "Saving verified stock files in this browser…", false);
  saveCachedFirmware(payload).then((cached) => {
    if (state.cacheSeq !== cacheSeq) return;
    updateCacheBar(true, cached ? successMsg : "Could not save these files. Keep the original ZIP for your next visit.", cached);
  });
}

async function loadFirmwareZipFile(file) {
  state.userTouchedFirmware = true;
  const mainSeq = ++state.firmwareSeq.main;
  const panelSeq = ++state.firmwareSeq.panel;
  const dspSeq = ++state.firmwareSeq.dsp;
  const isCurrent = () =>
    state.firmwareSeq.main === mainSeq &&
    state.firmwareSeq.panel === panelSeq &&
    state.firmwareSeq.dsp === dspSeq;
  const dz = $("zip-dropzone");
  try {
    setGlobalStatus(`Extracting & decoding ${file.name} locally in browser memory…`);
    const buf = new Uint8Array(await file.arrayBuffer());
    const extracted = await extractYaesuFirmwareZip(buf);
    if (!isCurrent()) return;
    state.stockMain = extracted.mainBytes;
    state.stockPanel = extracted.panelBytes;
    state.stockDsp = extracted.dspBytes || null;
    state.stockMainIsVerified = true;
    state.stockPanelIsVerified = true;
    state.stockDspIsVerified = Boolean(extracted.dspVerified);
    state.stockMainName = extracted.mainName;
    state.stockPanelName = extracted.panelName;
    state.stockDspName = extracted.dspName || "";

    $("status-main").textContent = `Main 01-10: verified (${extracted.mainName})`;
    $("status-main").className = "fw-pill ok";
    $("status-panel").textContent = `Panel 01-01: verified (${extracted.panelName})`;
    $("status-panel").className = "fw-pill ok";
    const dspPill = $("status-dsp");
    if (dspPill) {
      if (extracted.dspVerified) {
        dspPill.textContent = `DSP 02-05: verified (${extracted.dspName})`;
        dspPill.className = "fw-pill ok";
      } else if (extracted.dspBytes) {
        dspPill.textContent = `DSP: custom (${extracted.dspName})`;
        dspPill.className = "fw-pill";
      } else {
        dspPill.textContent = "DSP firmware: optional (mock)";
        dspPill.className = "fw-pill";
      }
    }
    dz.classList.add("loaded");

    syncControlButtons();
    updateSetupSummary();

    persistVerifiedFirmwareInBackground(
      {
        mainBytes: extracted.mainBytes,
        panelBytes: extracted.panelBytes,
        mainName: extracted.mainName,
        panelName: extracted.panelName,
        dspBytes: extracted.dspVerified ? extracted.dspBytes : null,
        dspName: extracted.dspVerified ? extracted.dspName : null,
      },
      ++state.cacheSeq,
      "Stock files saved for both tools. Forgetting them leaves radio backups alone."
    );

    // Auto-boot immediately after dropping a valid Yaesu .ZIP
    if (state.workerReady) {
      if (state.booting) {
        state.pendingAutoReboot = true;
      } else {
        await bootRadios();
      }
    } else {
      setGlobalStatus(`Verified Main + Panel${extracted.dspBytes ? " + DSP" : ""} firmware from ${file.name}. Choose Start simulator.`, "ok");
    }
  } catch (err) {
    if (!isCurrent()) return;
    state.stockMain = null;
    state.stockPanel = null;
    state.stockDsp = null;
    state.stockMainIsVerified = false;
    state.stockPanelIsVerified = false;
    state.stockDspIsVerified = false;
    state.stockDspName = "";
    $("status-main").textContent = "Main firmware: waiting";
    $("status-main").className = "fw-pill err";
    $("status-panel").textContent = "Panel firmware: waiting";
    $("status-panel").className = "fw-pill err";
    const dspPill = $("status-dsp");
    if (dspPill) {
      dspPill.textContent = "DSP firmware: optional (mock)";
      dspPill.className = "fw-pill";
    }
    dz.classList.remove("loaded");
    if (state.hasCachedFirmware) {
      updateCacheBar(true, "Previously saved stock files are still in this browser. Reload to restore or choose Forget stock files.");
    } else {
      updateCacheBar(false);
    }
    syncControlButtons();
    updateSetupSummary();
    setGlobalStatus(`ZIP load failed: ${err.message}`, "err");
  }
}

async function handleStockImageFile(file, board) {
  state.userTouchedFirmware = true;
  const boardSeq = ++state.firmwareSeq[board];
  const statusEl = $(board === "main" ? "status-main" : "status-panel");
  if (!file) return;
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    const { bytes, format } = decodeFirmwareFile(raw, file.name);
    const info = await inspectFirmwareImage(bytes, board);
    if (state.firmwareSeq[board] !== boardSeq) return;
    statusEl.textContent = `${board.toUpperCase()}: ${info.label} (${format.toUpperCase()})`;
    statusEl.className = "fw-pill " + (info.isStock ? "ok" : info.isWrongBoard || info.size !== FLASH_SIZE ? "err" : "");
    if (info.size === FLASH_SIZE && !info.isWrongBoard) {
      if (board === "main") {
        state.stockMain = bytes;
        state.stockMainIsVerified = info.isStock;
        state.stockMainName = file.name;
      } else {
        state.stockPanel = bytes;
        state.stockPanelIsVerified = info.isStock;
        state.stockPanelName = file.name;
      }
      if (state.stockMain && state.stockPanel) {
        $("zip-dropzone").classList.add("loaded");
        syncControlButtons();
        updateSetupSummary();
        if (state.stockMainIsVerified && state.stockPanelIsVerified) {
          const cacheSeq = ++state.cacheSeq;
          persistVerifiedFirmwareInBackground(
            {
              mainBytes: state.stockMain,
              panelBytes: state.stockPanel,
              mainName: state.stockMainName,
              panelName: state.stockPanelName,
              dspBytes: state.stockDspIsVerified ? state.stockDsp : null,
              dspName: state.stockDspIsVerified ? state.stockDspName : null,
            },
            cacheSeq,
            "Saved locally in this browser — ready on future visits."
          );
        }
        if (state.workerReady && !state.booting) {
          await bootRadios();
        } else {
          setGlobalStatus('Firmware verified. Choose "Start simulator".', "ok");
        }
        return;
      }
    } else {
      if (board === "main") {
        state.stockMain = null;
        state.stockMainIsVerified = false;
      } else {
        state.stockPanel = null;
        state.stockPanelIsVerified = false;
      }
    }
    syncControlButtons();
    updateSetupSummary();
  } catch (err) {
    if (state.firmwareSeq[board] !== boardSeq) return;
    statusEl.textContent = `${board.toUpperCase()}: ${err.message}`;
    statusEl.className = "fw-pill err";
    if (board === "main") {
      state.stockMain = null;
      state.stockMainIsVerified = false;
    } else {
      state.stockPanel = null;
      state.stockPanelIsVerified = false;
    }
    syncControlButtons();
    updateSetupSummary();
  }
}

async function handleStockDspFile(file) {
  state.userTouchedFirmware = true;
  const dspSeq = ++state.firmwareSeq.dsp;
  const statusEl = $("status-dsp");
  if (!file) {
    state.stockDsp = null;
    state.stockDspIsVerified = false;
    state.stockDspName = "";
    if (statusEl) {
      statusEl.textContent = "DSP firmware: optional (mock)";
      statusEl.className = "fw-pill";
    }
    updateSetupSummary();
    return;
  }
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    parseDspBootTable(raw);
    const hash = await sha256Hex(raw);
    if (state.firmwareSeq.dsp !== dspSeq) return;
    const isStock =
      raw.length === STOCK_FINGERPRINTS.dsp.size && hash === STOCK_FINGERPRINTS.dsp.sha256;
    state.stockDsp = raw;
    state.stockDspIsVerified = isStock;
    state.stockDspName = file.name;
    if (statusEl) {
      statusEl.textContent = isStock
        ? `DSP 02-05: verified (${file.name})`
        : `DSP: custom (${file.name})`;
      statusEl.className = isStock ? "fw-pill ok" : "fw-pill";
    }
    updateSetupSummary();
    if (state.stockMainIsVerified && state.stockPanelIsVerified && state.stockDspIsVerified) {
      const cacheSeq = ++state.cacheSeq;
      persistVerifiedFirmwareInBackground(
        {
          mainBytes: state.stockMain,
          panelBytes: state.stockPanel,
          mainName: state.stockMainName,
          panelName: state.stockPanelName,
          dspBytes: state.stockDsp,
          dspName: state.stockDspName,
        },
        cacheSeq,
        "Saved locally in this browser — ready on future visits."
      );
    }
    if (state.stockMain && state.stockPanel && state.workerReady) {
      if (state.booting) {
        state.pendingAutoReboot = true;
      } else {
        await bootRadios();
      }
    }
  } catch (err) {
    if (state.firmwareSeq.dsp !== dspSeq) return;
    state.stockDsp = null;
    state.stockDspIsVerified = false;
    state.stockDspName = "";
    if (statusEl) {
      statusEl.textContent = `DSP: ${err.message}`;
      statusEl.className = "fw-pill err";
    }
    updateSetupSummary();
  }
}

function updatePrebuiltStatusLine() {
  const hasAny = Boolean(state.prebuiltMain || state.prebuiltPanel || state.prebuiltDsp);
  const parts = [
    `Override MAIN: ${state.prebuiltMain ? state.prebuiltMain.length + " B" : "stock"}`,
    `PANEL: ${state.prebuiltPanel ? state.prebuiltPanel.length + " B" : "stock"}`,
  ];
  if (state.prebuiltDsp) {
    parts.push(`DSP: ${state.prebuiltDsp.length} B`);
  }
  $("status-prebuilt").textContent = hasAny ? parts.join(" | ") : "None (using selected patches)";
  $("status-prebuilt").className = "status-line" + (hasAny ? " ok" : "");
}

async function handlePrebuiltImageFile(file, board) {
  if (!file) {
    if (board === "main") state.prebuiltMain = null;
    else if (board === "panel") state.prebuiltPanel = null;
    else state.prebuiltDsp = null;
  } else {
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      if (board === "dsp") {
        parseDspBootTable(raw);
        state.prebuiltDsp = raw;
      } else {
        const { bytes } = decodeFirmwareFile(raw, file.name);
        if (bytes.length !== FLASH_SIZE) {
          throw new Error(`Expected ${FLASH_SIZE} bytes, got ${bytes.length}`);
        }
        if (board === "main") state.prebuiltMain = bytes;
        else state.prebuiltPanel = bytes;
      }
    } catch (err) {
      if (board === "main") state.prebuiltMain = null;
      else if (board === "panel") state.prebuiltPanel = null;
      else state.prebuiltDsp = null;
      $("status-prebuilt").textContent = `Pre-patched ${board.toUpperCase()} error: ${err.message}`;
      $("status-prebuilt").className = "status-line err";
      syncQuickPackSelect();
      updateSetupSummary();
      return;
    }
  }
  updatePrebuiltStatusLine();
  syncQuickPackSelect();
  updateSetupSummary();
}

function setupOnboardingPreview() {
  const videoEl = $("onboarding-video");
  const tabsEl = $("onboarding-preview-tabs");
  if (!videoEl || !tabsEl) return;
  state.walkthroughPlayer = mountWalkthroughPlayer({
    videoEl,
    tabsEl,
    actionEl: $("onboarding-wt-action"),
    captionEl: $("onboarding-lcd-caption"),
    progressEl: $("onboarding-wt-progress"),
    toggleBtnEl: $("btn-onboarding-play"),
  });
}

function setupWholePageDrop() {
  const overlay = $("page-drop-overlay");
  const isFileDrag = (ev) => {
    const types = ev.dataTransfer?.types;
    return Boolean(types && Array.from(types).includes("Files"));
  };
  const hideOverlay = () => {
    state.pageDragDepth = 0;
    if (overlay) {
      overlay.classList.add("hidden");
      overlay.setAttribute("aria-hidden", "true");
    }
  };

  window.addEventListener("dragenter", (ev) => {
    if (!isFileDrag(ev)) return;
    ev.preventDefault();
    state.pageDragDepth += 1;
    if (overlay) {
      overlay.classList.remove("hidden");
      overlay.setAttribute("aria-hidden", "false");
    }
  });
  window.addEventListener("dragover", (ev) => {
    if (!isFileDrag(ev)) return;
    ev.preventDefault();
  });
  window.addEventListener("dragleave", (ev) => {
    if (!isFileDrag(ev)) return;
    state.pageDragDepth = Math.max(0, state.pageDragDepth - 1);
    if (state.pageDragDepth === 0) {
      hideOverlay();
    }
  });
  window.addEventListener("drop", (ev) => {
    if (!isFileDrag(ev)) return;
    hideOverlay();
    // Allow native file drops directly onto advanced .SFL/.bin/.json file inputs
    if (
      ev.target instanceof HTMLInputElement &&
      ev.target.type === "file" &&
      ev.target.id !== "file-yaesu-zip"
    ) {
      return;
    }
    ev.preventDefault();
    const file = ev.dataTransfer?.files?.[0];
    if (file) {
      loadFirmwareZipFile(file);
    }
  });
  window.addEventListener("dragend", hideOverlay);
  window.addEventListener("blur", hideOverlay);
}

/* ── Initialization ────────────────────────────────────────────────────── */

async function init() {
  const initialQuery = resolveSelectionFromQuery(window.location.search);
  state.selectedPatchIds = initialQuery.patchIds;
  state.selectionError = initialQuery.error || "";
  state.viewMode = initialQuery.view || "patched";
  state.pendingDemo = demoAvailable(initialQuery.demo, initialQuery.patchIds) ? initialQuery.demo : null;
  if (initialQuery.theme) {
    $("select-theme").value = initialQuery.theme;
  }

  // Show a deep-link cue on the onboarding launchpad if user clicked a specific mod/demo
  const cueEl = $("onboarding-cue");
  if (cueEl && (initialQuery.error || initialQuery.demo || initialQuery.hasExplicitSelection)) {
    const demoNames = {
      "shift-preview": "Hold [F] Shift Preview",
      "dual-tx": "Dual TX Meters (PO + SWR)",
      "band-up": "Try the BAND Key",
      "multi-power": "Live RF Power ([F] + MULTI)",
      "softkey-flip": "Flip Soft-Key Page",
      "volt-sag": "Battery Sag + RM8;",
      profiles: "Operating Profiles (MODS → PROFL)",
      "fc50-waitdefer": "FC-50 WAIT Defer",
      "quick-tune": "Quick Tune (MODS → QTUNE)",
      "atas-tune": "ATAS SWR Target (Menu 19-01)",
    };
    const parts = [];
    if (initialQuery.error || initialQuery.note) parts.push(initialQuery.error || initialQuery.note);
    if (state.pendingDemo) {
      parts.push(`Auto-demo queued: ${demoNames[state.pendingDemo]}`);
    }
    if (parts.length > 0) {
      cueEl.textContent = parts.join(" · ");
      cueEl.classList.remove("hidden");
    }
  }

  buildControlsForScope(0, $("controls-0"));
  buildControlsForScope(1, $("controls-1"));
  wireLcdHotspots();
  setupKeyboardShortcuts();
  setupOnboardingPreview();
  setupWholePageDrop();
  renderSignalPresets();
  applyMetersToActiveSlots();

  renderPresetAndChecklist(initialQuery.note);
  updateViewLayout();
  setGuidedTab("demos");
  showInspector("default");
  setStageMode(false);

  $("btn-toggle-setup").addEventListener("click", () => {
    const isHidden = $("setup-workbench").classList.contains("hidden");
    setSetupOpen(isHidden);
  });
  $("btn-onboarding-customize").addEventListener("click", () => {
    const isHidden = $("setup-workbench").classList.contains("hidden");
    setSetupOpen(isHidden);
    if (isHidden) {
      $("setup-workbench").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
  $("onboarding-dropzone").addEventListener("click", () => {
    $("file-yaesu-zip").click();
  });
  for (const tabBtn of document.querySelectorAll(".guided-tab")) {
    tabBtn.addEventListener("click", () => setGuidedTab(tabBtn.dataset.guidedTab));
  }
  $("btn-toggle-cheat").addEventListener("click", () => {
    const isHidden = $("sim-cheat-drawer").classList.contains("hidden");
    setCheatOpen(isHidden);
  });
  $("btn-release-chord").addEventListener("click", () => {
    releaseAllChordsAndLatches({ clearPtt: false });
  });
  $("btn-nudge-compare").addEventListener("click", () => {
    setViewMode("both");
  });

  // Segmented View Mode switch
  for (const btn of document.querySelectorAll("#mode-segmented .mode-seg")) {
    btn.addEventListener("click", () => setViewMode(btn.dataset.view));
  }
  $("chk-sync").addEventListener("change", () => {
    updateViewLayout();
    refreshButtonHighlights();
  });
  $("chk-diff").addEventListener("change", () => {
    if (state.running && !state.booting) renderVisibleNow();
  });
  $("select-theme").addEventListener("change", () => {
    if (state.running && !state.booting) renderVisibleNow();
  });
  $("select-quick-pack").addEventListener("change", (ev) => {
    const val = ev.target.value;
    if (val === "custom") {
      setSetupOpen(true);
      return;
    }
    selectPreset(val, { autoReboot: true });
  });

  // Repaint DSP telemetry immediately when Bench Tools drawer is opened
  $("bench-tools-drawer").addEventListener("toggle", () => {
    const isOpen = Boolean($("bench-tools-drawer").open);
    postWorker({ type: "set-ui-state", viewMode: state.viewMode, benchOpen: isOpen });
    if (isOpen && state.running && !state.booting) {
      state.benchDirty = [true, true];
      for (const s of [0, 1]) {
        if (state.slots[s].active) renderSlotTelemetry(s);
      }
    }
  });

  // Register firmware input & cache handlers before any await so user drops are never missed
  $("btn-fw-forget").addEventListener("click", async () => {
    if (state.booting) return;
    const forgetBtn = $("btn-fw-forget");
    forgetBtn.disabled = true;
    state.userTouchedFirmware = true;
    const mainSeq = ++state.firmwareSeq.main;
    const panelSeq = ++state.firmwareSeq.panel;
    const dspSeq = ++state.firmwareSeq.dsp;
    const cacheSeq = ++state.cacheSeq;
    const [cleared] = await Promise.all([clearCachedFirmware(), clearBootSnapshots()]);
    if (
      state.firmwareSeq.main !== mainSeq ||
      state.firmwareSeq.panel !== panelSeq ||
      state.firmwareSeq.dsp !== dspSeq ||
      state.cacheSeq !== cacheSeq
    ) {
      syncControlButtons();
      return;
    }
    if (!cleared) {
      updateCacheBar(true, "Could not forget stock files. Retry or check this site’s storage permissions.", state.hasCachedFirmware);
      syncControlButtons();
      setGlobalStatus("Failed to delete locally cached firmware from this browser.", "err");
      return;
    }
    cancelPendingAutoDemo();
    cancelFHoldMissionTimer();
    state.pendingDemo = null;
    state.pendingAutoReboot = false;
    state.running = false;
    state.paused = false;
    silenceSidetoneAudio();
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
      state.renderPending = false;
    }
    disconnectKiwiSdr(true);
    postWorker({ type: "forget" });
    state.dualDspActive = false;
    state.dspSlot = -1;
    state.dspJitStatus = null;
    state.stockDspJitStatus = null;
    state.slotSnaps = [null, null];
    state.benchSnaps = [null, null];
    state.benchDirty = [true, true];
    state.lcdRenderKey = ["", ""];
    for (let s = 0; s < 2; s++) {
      clearSlotInputs(s);
      state.slots[s].active = false;
    }
    state.completedMissions.clear();
    state.lastAtasTargetIdx = null;
    refreshSetupControls();
    state.stockMain = null;
    state.stockPanel = null;
    state.stockDsp = null;
    state.stockMainIsVerified = false;
    state.stockPanelIsVerified = false;
    state.stockDspIsVerified = false;
    state.stockDspName = "";
    state.prebuiltDsp = null;
    $("file-yaesu-zip").value = "";
    $("file-main").value = "";
    $("file-panel").value = "";
    if ($("file-dsp")) $("file-dsp").value = "";
    if ($("file-patched-dsp")) $("file-patched-dsp").value = "";
    $("status-main").textContent = "Main firmware: waiting";
    $("status-main").className = "fw-pill";
    $("status-panel").textContent = "Panel firmware: waiting";
    $("status-panel").className = "fw-pill";
    if ($("status-dsp")) {
      $("status-dsp").textContent = "DSP firmware: optional (mock)";
      $("status-dsp").className = "fw-pill";
    }
    updatePrebuiltStatusLine();
    $("zip-dropzone").classList.remove("loaded");
    updateCacheBar(false);
    setSetupOpen(false);
    setStageMode(false);
    renderMissions();
    syncControlButtons();
    setGlobalStatus("Cleared locally cached firmware from this browser. Drop Yaesu’s .ZIP anytime to boot again.", "ok");
  });

  // Primary .ZIP dropzone (click + drag-and-drop)
  const dz = $("zip-dropzone");
  $("file-yaesu-zip").addEventListener("change", (ev) => {
    const f = ev.target.files?.[0];
    if (f) loadFirmwareZipFile(f);
  });
  dz.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dz.classList.add("drag-over");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
  dz.addEventListener("drop", () => {
    dz.classList.remove("drag-over");
  });

  // Power-user individual .SFL / .bin / .dat + extra .patch.json inputs
  $("file-main").addEventListener("change", (ev) => handleStockImageFile(ev.target.files?.[0], "main"));
  $("file-panel").addEventListener("change", (ev) => handleStockImageFile(ev.target.files?.[0], "panel"));
  $("file-dsp")?.addEventListener("change", (ev) => handleStockDspFile(ev.target.files?.[0]));
  $("file-patched-main").addEventListener("change", (ev) => handlePrebuiltImageFile(ev.target.files?.[0], "main"));
  $("file-patched-panel").addEventListener("change", (ev) => handlePrebuiltImageFile(ev.target.files?.[0], "panel"));
  $("file-patched-dsp")?.addEventListener("change", (ev) => handlePrebuiltImageFile(ev.target.files?.[0], "dsp"));

  $("file-patches").addEventListener("change", async (ev) => {
    const files = Array.from(ev.target.files || []);
    const parsed = [];
    try {
      for (const f of files) {
        parsed.push(JSON.parse(await f.text()));
      }
      state.extraPatchJsonFiles = parsed;
      $("status-patches").textContent =
        parsed.length > 0
          ? `${parsed.length} extra file(s): ${parsed.map((p) => p.id || p.name || "?").join(", ")}`
          : "None selected";
      $("status-patches").className = "status-line" + (parsed.length > 0 ? " ok" : "");
      syncQuickPackSelect();
      updateSetupSummary();
    } catch (err) {
      state.extraPatchJsonFiles = [];
      $("status-patches").textContent = `Invalid JSON: ${err.message}`;
      $("status-patches").className = "status-line err";
      syncQuickPackSelect();
      updateSetupSummary();
    }
  });

  // Runtime toolbar & onboarding/setup boot recovery buttons
  $("btn-boot").addEventListener("click", (ev) => bootRadios({ coldBoot: Boolean(ev?.shiftKey) }));
  $("btn-onboarding-boot")?.addEventListener("click", (ev) => bootRadios({ coldBoot: Boolean(ev?.shiftKey) }));
  $("btn-setup-boot")?.addEventListener("click", (ev) => bootRadios({ coldBoot: Boolean(ev?.shiftKey) }));
  $("btn-pause").addEventListener("click", () => {
    if (!state.running || state.booting) return;
    cancelPendingAutoDemo();
    state.paused = !state.paused;
    if (state.paused) {
      silenceSidetoneAudio();
    }
    postWorker({ type: "set-paused", paused: state.paused });
    syncDspAudioWorkerConfig();
    $("btn-pause").textContent = state.paused ? "Resume" : "Pause";
  });

  $("btn-audio")?.addEventListener("click", () => {
    setAudioEnabled(!state.audioEnabled);
  });
  $("btn-mic")?.addEventListener("click", () => {
    setMicEnabled(!state.micEnabled);
  });
  $("sel-dsp-scene")?.addEventListener("change", (ev) => {
    state.dspAudioScene = Number(ev.target.value) || 0;
    syncDspAudioWorkerConfig();
  });
  $("chk-dsp-qrn")?.addEventListener("change", (ev) => {
    state.dspAudioQrn = Boolean(ev.target.checked);
    syncDspAudioWorkerConfig();
  });
  $("chk-dsp-txmon")?.addEventListener("change", (ev) => {
    state.dspAudioTxMon = Boolean(ev.target.checked);
    syncDspAudioWorkerConfig();
  });
  $("btn-dsp-wav")?.addEventListener("click", () => {
    $("file-dsp-wav")?.click();
  });
  $("file-dsp-wav")?.addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (file) await loadDspAudioClipFile(file);
  });
  $("btn-dsp-wav-clear")?.addEventListener("click", () => {
    clearDspAudioClip();
  });
  $("chk-dsp-iq-mode")?.addEventListener("change", (ev) => {
    state.dspIqMode = Boolean(ev.target.checked && state.dspIqInterleaved);
    state.dspIqCursorFrames = 0;
    state.dspIqLastFeedMs = 0;
    if (state.dspIqMode && state.kiwiActive) {
      disconnectKiwiSdr(true);
    }
    if (state.workerReady) {
      postWorker({ type: "clear-dsp-rx-voice" });
      syncDspIqWorkerConfig();
    }
    updateDspAudioBadge();
  });
  $("inp-dsp-iq-khz")?.addEventListener("change", (ev) => {
    const khz = Number.parseFloat(ev.target.value);
    if (Number.isFinite(khz) && khz >= 30 && khz <= 56000) {
      state.dspIqCenterHz = Math.round(khz * 1000);
      syncDspIqWorkerConfig();
      updateDspAudioBadge();
    }
  });
  $("chk-dsp-iq-swap")?.addEventListener("change", (ev) => {
    state.dspIqSwap = Boolean(ev.target.checked);
    syncDspIqWorkerConfig();
    updateDspAudioBadge();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      silenceSidetoneAudio();
      syncDspAudioWorkerConfig();
      state.keyboardPaddleRoles.clear();
      state.cwInput.clearAll();
      syncCwKeyToActiveSlots();
    } else {
      syncDspAudioWorkerConfig();
    }
  });

  $("btn-power-cycle").addEventListener("click", () => {
    powerCycleRadios();
  });

  for (const id of ["sl-smeter", "sl-vdd", "sl-fwd", "sl-rev", "sl-af"]) {
    $(id).addEventListener("input", applyMetersToActiveSlots);
  }
  $("chk-fc50").addEventListener("change", () => {
    if ($("chk-fc50").checked && $("chk-atas")?.checked) {
      $("chk-atas").checked = false;
    }
    applyMetersToActiveSlots();
    if (state.running && !state.booting) {
      if ($("chk-fc50").checked && !state.fc50Booted) {
        setGlobalStatus(
          "Virtual FC-50 attached — click Power Cycle (or Demo 8) so the FT-891 detects it at power-on.",
          "ok"
        );
      } else if (!$("chk-fc50").checked && state.fc50Booted) {
        state.fc50Booted = false;
        setGlobalStatus("Virtual FC-50 detached.", "ok");
      }
    }
  });
  $("chk-atas").addEventListener("change", () => {
    if ($("chk-atas").checked && $("chk-fc50")?.checked) {
      $("chk-fc50").checked = false;
      state.fc50Booted = false;
    }
    applyMetersToActiveSlots();
    if (state.running && !state.booting) {
      if ($("chk-atas").checked) {
        setGlobalStatus(
          "Virtual ATAS-120A attached — select Menu 16-15 ATAS (EX16152;) and press [F] → TNR to tune.",
          "ok"
        );
      } else {
        setGlobalStatus("Virtual ATAS-120A detached.", "ok");
      }
    }
  });

  const bindPeripheralInspector = (elId, controlId) => {
    const el = $(elId);
    if (!el) return;
    el.addEventListener("pointerenter", () => showInspector(controlId));
    el.addEventListener("focus", () => showInspector(controlId));
  };
  bindPeripheralInspector("btn-cw-dot", "cw-dot");
  bindPeripheralInspector("btn-cw-dash", "cw-dash");
  bindPeripheralInspector("btn-rfsql-down", "rfsql");
  bindPeripheralInspector("btn-rfsql-up", "rfsql");
  bindPeripheralInspector("sl-af", "af");
  bindPeripheralInspector("chk-fc50", "fc50");
  bindPeripheralInspector("chk-atas", "atas");
  bindPeripheralInspector("btn-audio", "audio");
  bindPeripheralInspector("btn-mic", "mic");

  $("btn-rfsql-down").addEventListener("click", () => stepRfSqlForScope("shared", -1));
  $("btn-rfsql-up").addEventListener("click", () => stepRfSqlForScope("shared", 1));

  const bindCwPaddle = (btnId, role) => {
    const btn = $(btnId);
    let activePointerId = null;
    const setDown = (ev) => {
      ev.preventDefault();
      if (!state.running || state.booting) return;
      if (ev.shiftKey) {
        activePointerId = null;
        const cur = state.cwInput.snapshot().sources.pointer[role];
        state.cwInput.setSource("pointer", role, !cur);
        syncCwKeyToActiveSlots();
        return;
      }
      if (activePointerId !== null && state.cwInput.snapshot().sources.pointer[role]) return;
      activePointerId = ev.pointerId;
      state.cwInput.setSource("pointer", role, true);
      syncCwKeyToActiveSlots();
    };
    const setUp = (ev) => {
      if (activePointerId === null || ev.pointerId !== activePointerId) return;
      ev.preventDefault();
      activePointerId = null;
      state.cwInput.setSource("pointer", role, false);
      syncCwKeyToActiveSlots();
    };
    btn.addEventListener("pointerdown", setDown);
    btn.addEventListener("pointerup", setUp);
    btn.addEventListener("pointerleave", setUp);
    btn.addEventListener("pointercancel", setUp);
  };
  bindCwPaddle("btn-cw-dot", "dit");
  bindCwPaddle("btn-cw-dash", "dah");
  setupCwMidiControls();

  for (const btn of document.querySelectorAll(".btn-demo")) {
    btn.addEventListener("click", () => runGuidedDemo(btn.dataset.demo));
  }

  $("btn-cat-send").addEventListener("click", () => {
    sendCatCommand($("cat-input").value);
    $("cat-input").value = "";
  });
  $("cat-input").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      sendCatCommand($("cat-input").value);
      $("cat-input").value = "";
    }
  });
  for (const b of document.querySelectorAll(".cat-preset")) {
    b.addEventListener("click", () => sendCatCommand(b.dataset.cmd));
  }
  $("btn-apply-settings-profile")?.addEventListener("click", () => applyActiveSettingsProfile());
  $("btn-sim-apply-recommended")?.addEventListener("click", () => applyActiveSettingsProfile());
  $("btn-sim-reset-defaults")?.addEventListener("click", () => resetPresetSettingsToFirmwareDefaults());

  $("btn-fram-save").addEventListener("click", async () => {
    if (!state.running || state.booting) return;
    const slot = state.viewMode === "stock" ? 0 : 1;
    try {
      const { bytes } = await callSlotWorker(slot, "read-fram", { slot });
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ft891-sim-${slot === 0 ? "stock" : "patched"}-settings.bin`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setGlobalStatus(`FRAM export failed: ${err.message}`, "err");
    }
  });

  $("btn-state-save")?.addEventListener("click", async () => {
    if (!state.running || state.booting) return;
    const slot = state.viewMode === "stock" ? 0 : 1;
    try {
      const { bytes, dspAttached } = await callSlotWorker(slot, "export-snapshot", { slot });
      const blob = new Blob([bytes], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `ft891-sim-${slot === 0 ? "stock" : "patched"}-${dspAttached ? "trimcu" : "dualmcu"}.f891snap`;
      a.click();
      URL.revokeObjectURL(url);
      setGlobalStatus(
        `Saved ${slot === 0 ? "Stock" : "Patched"} radio state (${(bytes.length / 1024).toFixed(1)} KiB F891SNAP).`,
        "ok"
      );
    } catch (err) {
      setGlobalStatus(`State snapshot export failed: ${err.message}`, "err");
    }
  });

  $("btn-state-load")?.addEventListener("click", () => {
    if (!state.running || state.booting) return;
    $("file-state-load")?.click();
  });

  $("file-state-load")?.addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file || !state.running || state.booting) return;
    const slot = state.viewMode === "stock" ? 0 : 1;
    const prevPaused = state.paused;
    let enteredImport = false;
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      const magic = new TextDecoder("ascii").decode(raw.subarray(0, 8));
      if (magic !== "F891SNAP") {
        setGlobalStatus(`"${file.name}" is not an F891SNAP radio state file.`, "err");
        return;
      }
      enteredImport = true;
      state.booting = true;
      state.paused = true;
      silenceSidetoneAudio();
      syncControlButtons();
      clearSlotInputs(slot);
      state.lcdRenderKey[slot] = "";
      state.benchDirty[slot] = true;
      const res = await callSlotWorker(
        slot,
        "import-snapshot",
        {
          slot,
          bytes: raw,
          prevPaused,
          metersConfig: currentMetersConfig(),
          cwKeyState: currentCwKeyState(),
        },
        [raw.buffer]
      );
      applyWorkerSlots(res.slots, res.dspSlot, res.jitStatus, slot === 0 && state.dualDspActive ? "stock" : "primary");
      state.booting = false;
      state.paused = prevPaused;
      if (slot === 1) {
        state.liveMenuValues = new Map();
        state.patchedCatRxBuf = "";
        state.patchedCatQueue = [];
        state.patchedCatNextAtMs = 0;
        state.autoAppliedPreset = null;
      }
      syncControlButtons();
      syncDspAudioWorkerConfig();
      refreshButtonHighlights();
      renderVisibleNow();
      setGlobalStatus(
        `Restored ${slot === 0 ? "Stock" : "Patched"} radio state from "${file.name}"${res.jitAttached ? " (C6746 JIT attached)" : ""}.`,
        "ok"
      );
      if (!reconcilePendingBootOrDspView() && slot === 1 && state.guidedTab === "settings") {
        queryActivePresetSettingsOverCat();
      }
    } catch (err) {
      state.booting = false;
      if (enteredImport) {
        state.paused = prevPaused;
        syncDspAudioWorkerConfig();
      }
      syncControlButtons();
      setGlobalStatus(`State snapshot load failed: ${err.message}`, "err");
      if (enteredImport) {
        reconcilePendingBootOrDspView();
      }
    }
  });

  $("btn-kiwi-connect")?.addEventListener("click", () => {
    if (state.kiwiActive) {
      disconnectKiwiSdr(false);
    } else {
      connectKiwiSdr();
    }
  });

  $("chk-dual-dsp")?.addEventListener("change", (ev) => {
    state.dualDspCompare = Boolean(ev.target.checked);
    if (state.running && !state.booting && shouldRebootForCurrentDspView(state.viewMode)) {
      bootRadios();
    } else {
      syncControlButtons();
    }
  });

  $("sel-dual-dsp-audio")?.addEventListener("change", (ev) => {
    const prevAudioSlot = activeAudioSlot();
    state.dualDspAudioSlot = Number(ev.target.value) === 0 ? 0 : 1;
    if (activeAudioSlot() !== prevAudioSlot) {
      stopDvsAudioPlayback();
      state.dspAudioStats = null;
      state.dspAudioNode?.port.postMessage({ type: "clear" });
    }
    syncDspAudioWorkerConfig();
    updateSidetoneAudio();
  });

  $("btn-fram-copy").addEventListener("click", async () => {
    if (!state.running || state.booting) return;
    state.booting = true;
    const prevPaused = state.paused;
    state.paused = true;
    silenceSidetoneAudio();
    syncControlButtons();
    clearSlotInputs(1);
    state.keyboardPaddleRoles.clear();
    state.cwInput.clearAll();
    state.cwKyrMismatchDismissed = false;
    hideKyrMismatchHint();
    state.lcdRenderKey[1] = "";
    state.benchDirty[1] = true;
    let ok = true;
    try {
      let copyPayload = {
        prevPaused,
        metersConfig: currentMetersConfig(),
        cwKeyState: currentCwKeyState(),
      };
      let transfer = [];
      if (state.dualDspActive && state.stockWorker && state.stockWorkerReady) {
        const { bytes } = await callSlotWorker(0, "read-fram", { slot: 0 });
        copyPayload = { ...copyPayload, srcFramBytes: bytes };
        transfer = [bytes.buffer];
      }
      const res = await callWorker("copy-fram", copyPayload, transfer);
      applyWorkerSlots(res.slots, res.dspSlot, res.jitStatus);
      setGlobalStatus("Copied Stock settings → Patched and rebooted Patched radio.", "ok");
    } catch (err) {
      ok = false;
      setGlobalStatus(err.message, "err");
    }
    state.booting = false;
    state.paused = prevPaused;
    if (ok) {
      state.liveMenuValues = new Map();
      state.patchedCatRxBuf = "";
      state.patchedCatQueue = [];
      state.patchedCatNextAtMs = 0;
      state.autoAppliedPreset = null;
    }
    syncControlButtons();
    refreshButtonHighlights();
    renderVisibleNow();
    if (ok) {
      if (!reconcilePendingBootOrDspView() && state.guidedTab === "settings") {
        queryActivePresetSettingsOverCat();
      }
    }
  });

  window.addEventListener("pagehide", (ev) => {
    if (ev.persisted) {
      silenceSidetoneAudio();
      if (state.workerReady && state.running && !state.booting && !state.paused) {
        state.bfcachePaused = true;
        postWorker({ type: "set-paused", paused: true });
      }
      return;
    }
    state.bfcachePaused = false;
    disconnectKiwiSdr(true);
    if (state.stockWorker) {
      state.stockWorker.terminate();
      state.stockWorker = null;
      state.stockWorkerReady = false;
      state.dualDspActive = false;
    }
    if (state.worker) {
      state.worker.terminate();
      state.worker = null;
      state.workerReady = false;
    }
  });

  window.addEventListener("pageshow", (ev) => {
    if (!ev.persisted || !state.bfcachePaused) return;
    state.bfcachePaused = false;
    if (state.workerReady && state.running && !state.booting && !state.paused) {
      postWorker({ type: "set-paused", paused: false });
    }
  });

  const moduleVersionParam = (moduleUrl) => {
    try {
      return new URL(moduleUrl).searchParams.get("v") || "";
    } catch {
      return "";
    }
  };

  // Load WebAssembly engine into a dedicated Web Worker (keeps UI & 120 Hz scrolling off the CPU/JIT hot path).
  // Unlike a Service Worker, a dedicated Web Worker is never persistently installed and reloads fresh via SIM_WORKER_URL.
  try {
    const resp = await fetch("./ft891sim.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ft891sim.wasm`);
    const bytes = await resp.arrayBuffer();
    state.wasmBytes = new Uint8Array(bytes).slice();
    state.workerVersions = {
      jit: moduleVersionParam(JIT_MODULE_URL),
      helpers: moduleVersionParam(RUNTIME_HELPERS_URL),
      dvs: moduleVersionParam(DVS_MODULE_URL),
    };
    const worker = new Worker(SIM_WORKER_URL, { type: "module" });
    state.worker = worker;
    worker.addEventListener("message", (ev) => handleWorkerMessage(ev.data, "primary"));
    worker.addEventListener("error", (ev) => {
      const msg = ev.message || "Simulator worker error";
      for (const [, pending] of state.workerReqs) {
        pending.reject(new Error(msg));
      }
      state.workerReqs.clear();
      setGlobalStatus(`Simulator worker error: ${msg}`, "err");
    });
    const initRes = await callWorker(
      "init",
      {
        wasmBytes: bytes,
        versions: state.workerVersions,
      },
      [bytes]
    );
    state.snapshotSchemaVersion = Number(initRes?.snapshotSchemaVersion) || 0;
    state.workerReady = true;
    if (!state.userTouchedFirmware) {
      setGlobalStatus(
        state.selectionError || "WebAssembly simulator ready. Drop Yaesu’s official FT-891 .ZIP above to auto-boot!",
        state.selectionError ? "err" : "ok"
      );
    }
    syncControlButtons();
    if (state.stockMain && state.stockPanel && !state.booting && !state.running) {
      await bootRadios();
    }
  } catch (err) {
    setGlobalStatus(`Failed to load ft891sim.wasm: ${err.message}`, "err");
  }

  const cached = await loadCachedFirmware();
  if (cached && !state.userTouchedFirmware) {
    state.stockMain = cached.mainBytes;
    state.stockPanel = cached.panelBytes;
    state.stockDsp = cached.dspBytes || null;
    state.stockMainIsVerified = true;
    state.stockPanelIsVerified = true;
    state.stockDspIsVerified = Boolean(cached.dspBytes);
    state.stockMainName = cached.mainName;
    state.stockPanelName = cached.panelName;
    state.stockDspName = cached.dspName || "";
    $("status-main").textContent = `Main 01-10: cached (${cached.mainName})`;
    $("status-main").className = "fw-pill ok";
    $("status-panel").textContent = `Panel 01-01: cached (${cached.panelName})`;
    $("status-panel").className = "fw-pill ok";
    const dspPill = $("status-dsp");
    if (dspPill) {
      if (cached.dspBytes) {
        dspPill.textContent = `DSP 02-05: cached (${cached.dspName || "AH065_V0205.dat"})`;
        dspPill.className = "fw-pill ok";
      } else {
        dspPill.textContent = "DSP firmware: optional (mock)";
        dspPill.className = "fw-pill";
      }
    }
    $("zip-dropzone").classList.add("loaded");
    updateCacheBar(true, "Stock files loaded from this browser. Forgetting them leaves radio backups alone.");
    syncControlButtons();
    if (state.workerReady && !state.booting) {
      await bootRadios();
    }
  }
}

init();
