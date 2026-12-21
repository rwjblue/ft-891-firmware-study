/**
 * Pure DVS voice-memory and CW-memory helpers for the FT-891 browser simulator.
 * Zero DOM dependencies so every helper is unit-tested in Node (test_wasm.mjs).
 *
 * Clean-room MIT implementation.
 */

export const DVS_MODULE_URL = import.meta.url;

export const DVS_MODE = Object.freeze({
  IDLE: 0,
  ERASING: 1,
  RECORDING: 2,
  PLAYING: 3,
  ERROR: 4,
});

export const DVS_MODE_NAMES = Object.freeze(["IDLE", "ERASE", "REC", "PLAY", "ERR"]);
export const DVS_CHANNELS = 5;
export const DVS_MAX_RECORD_MS = 20000;

export const DEFAULT_CW_MEMORY_1 = "CQ POTA DE N1RWJ N1RWJ K";

export const DEFAULT_DVS_SLOTS = Object.freeze([
  Object.freeze({
    ch: 0,
    label: "CH1",
    durationMs: 5476,
    audioUrl: "./dvs-ch1.mp3",
    displayText: "CQ CQ CQ POTA THIS IS N1RWJ CALLING CQ POTA",
  }),
  Object.freeze({
    ch: 1,
    label: "CH2",
    durationMs: 3881,
    audioUrl: "./dvs-ch2.mp3",
    displayText: "QRZ POTA THIS IS N1RWJ",
  }),
  Object.freeze({ ch: 2, label: "CH3", durationMs: 0, audioUrl: "", displayText: "" }),
  Object.freeze({ ch: 3, label: "CH4", durationMs: 0, audioUrl: "", displayText: "" }),
  Object.freeze({ ch: 4, label: "CH5", durationMs: 0, audioUrl: "", displayText: "" }),
]);

/**
 * Create a mutable 5-channel browser DVS audio slot bank matching DSP defaults.
 */
export function createDvsSlotBank(presetBuffers = null) {
  return DEFAULT_DVS_SLOTS.map((preset) => {
    const cached = presetBuffers?.[preset.ch] ?? null;
    const durMs = cached
      ? Math.max(100, Math.min(DVS_MAX_RECORD_MS, Math.round(cached.duration * 1000)))
      : preset.durationMs;
    return {
      ch: preset.ch,
      label: preset.label,
      source: preset.durationMs > 0 ? "preset" : "empty",
      durationMs: durMs,
      audioUrl: preset.audioUrl,
      displayText: preset.displayText,
      buffer: cached,
    };
  });
}

/**
 * Read a compact snapshot of the WASM DSP mock's DVS state (fields 27..37).
 */
export function readDvsSnapshot(wasm, slot) {
  const mode = wasm.wasm_get_dsp_field(slot, 27) >>> 0;
  const activeCh = wasm.wasm_get_dsp_field(slot, 28) >>> 0;
  const elapsedMs = wasm.wasm_get_dsp_field(slot, 29) >>> 0;
  const remainingMs = wasm.wasm_get_dsp_field(slot, 30) >>> 0;
  const emptyMask = wasm.wasm_get_dsp_field(slot, 31) & 0x1f;
  const eventSeq = wasm.wasm_get_dsp_field(slot, 32) >>> 0;
  const durations = [
    wasm.wasm_get_dsp_field(slot, 33) >>> 0,
    wasm.wasm_get_dsp_field(slot, 34) >>> 0,
    wasm.wasm_get_dsp_field(slot, 35) >>> 0,
    wasm.wasm_get_dsp_field(slot, 36) >>> 0,
    wasm.wasm_get_dsp_field(slot, 37) >>> 0,
  ];
  return {
    mode,
    modeName: DVS_MODE_NAMES[mode] || `0x${mode.toString(16)}`,
    activeCh,
    elapsedMs,
    remainingMs,
    emptyMask,
    eventSeq,
    durations,
  };
}

/**
 * Compare two consecutive DVS snapshots, update slot-bank metadata, and report
 * audio lifecycle transitions (erase / record start & stop / play start & stop).
 */
export function reconcileDvsTransition(prevSnap, nextSnap, bank) {
  const actions = {
    erasedCh: null,
    recordStartedCh: null,
    recordStopped: null,
    playStartedCh: null,
    playStopped: false,
    errorCh: null,
  };

  if (bank) {
    for (let ch = 0; ch < DVS_CHANNELS; ch++) {
      const isEmpty = ((nextSnap.emptyMask >> ch) & 1) !== 0 || nextSnap.durations[ch] === 0;
      if (isEmpty) {
        bank[ch].source = "empty";
        bank[ch].durationMs = 0;
        bank[ch].audioUrl = "";
        bank[ch].displayText = "";
        bank[ch].buffer = null;
      } else {
        bank[ch].durationMs = nextSnap.durations[ch];
        if (bank[ch].source === "empty") {
          bank[ch].source = "silent";
          bank[ch].displayText = "Recorded slot";
        }
      }
    }
  }

  const seqChanged = !prevSnap || prevSnap.eventSeq !== nextSnap.eventSeq;
  const modeChanged = !prevSnap || prevSnap.mode !== nextSnap.mode;
  const chChanged = !prevSnap || prevSnap.activeCh !== nextSnap.activeCh;
  if (!seqChanged && !modeChanged && !chChanged) {
    return actions;
  }

  if (prevSnap?.mode === DVS_MODE.RECORDING && prevSnap.activeCh < DVS_CHANNELS) {
    const ch = prevSnap.activeCh;
    actions.recordStopped = {
      ch,
      durationMs: nextSnap.durations[ch] || Math.max(1, prevSnap.elapsedMs),
      completed: ((nextSnap.emptyMask >> ch) & 1) === 0 && nextSnap.durations[ch] > 0,
    };
  }

  if (prevSnap?.mode === DVS_MODE.PLAYING) {
    actions.playStopped = true;
  }

  if (nextSnap.mode === DVS_MODE.ERASING) {
    actions.erasedCh = nextSnap.activeCh;
    if (bank) {
      if (nextSnap.activeCh === 0x0f) {
        for (let ch = 0; ch < DVS_CHANNELS; ch++) {
          bank[ch].source = "empty";
          bank[ch].durationMs = 0;
          bank[ch].audioUrl = "";
          bank[ch].displayText = "";
          bank[ch].buffer = null;
        }
      } else if (nextSnap.activeCh < DVS_CHANNELS) {
        const s = bank[nextSnap.activeCh];
        s.source = "empty";
        s.durationMs = 0;
        s.audioUrl = "";
        s.displayText = "";
        s.buffer = null;
      }
    }
  } else if (nextSnap.mode === DVS_MODE.RECORDING && nextSnap.activeCh < DVS_CHANNELS) {
    actions.recordStartedCh = nextSnap.activeCh;
  } else if (nextSnap.mode === DVS_MODE.PLAYING && nextSnap.activeCh < DVS_CHANNELS) {
    actions.playStartedCh = nextSnap.activeCh;
  } else if (nextSnap.mode === DVS_MODE.ERROR && nextSnap.activeCh < DVS_CHANNELS) {
    actions.errorCh = nextSnap.activeCh;
  }

  return actions;
}

/**
 * Concatenate captured Float32Array PCM chunks up to maxSamples.
 */
export function concatPcmChunks(chunks, maxSamples) {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.length;
    if (maxSamples > 0 && total >= maxSamples) {
      total = maxSamples;
      break;
    }
  }
  const out = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    const remaining = total - offset;
    if (remaining <= 0) break;
    if (chunk.length <= remaining) {
      out.set(chunk, offset);
      offset += chunk.length;
    } else {
      out.set(chunk.subarray(0, remaining), offset);
      offset += remaining;
      break;
    }
  }
  return out;
}

/**
 * Return true when an active DSP PLAYING operation needs browser audio playback
 * started or resumed (e.g., after pause/resume, tab hide/show, or audio unmute).
 */
export function shouldResumeDvsPlayback(snap, slotIdx, audioEnabled, activePlayKey, hidden = false) {
  if (!snap || !audioEnabled || hidden) return false;
  if (snap.mode !== DVS_MODE.PLAYING || snap.activeCh >= DVS_CHANNELS) return false;
  return activePlayKey !== `${slotIdx}:${snap.eventSeq}`;
}

/**
 * Format a compact DVS summary string for Bench DSP telemetry.
 */
export function formatDvsTelemetry(snap) {
  if (snap.mode === DVS_MODE.PLAYING && snap.activeCh < DVS_CHANNELS) {
    return `PLAY CH${snap.activeCh + 1} (${(snap.remainingMs / 1000).toFixed(1)}s)`;
  }
  if (snap.mode === DVS_MODE.RECORDING && snap.activeCh < DVS_CHANNELS) {
    return `REC CH${snap.activeCh + 1} (${(snap.elapsedMs / 1000).toFixed(1)}s)`;
  }
  if (snap.mode === DVS_MODE.ERASING) {
    return snap.activeCh === 0x0f ? "ERASE ALL" : `ERASE CH${snap.activeCh + 1}`;
  }
  if (snap.mode === DVS_MODE.ERROR && snap.activeCh < DVS_CHANNELS) {
    return `ERR CH${snap.activeCh + 1}`;
  }
  const filled = [];
  for (let ch = 0; ch < DVS_CHANNELS; ch++) {
    if (((snap.emptyMask >> ch) & 1) === 0 && snap.durations[ch] > 0) {
      filled.push(`${ch + 1}:${(snap.durations[ch] / 1000).toFixed(1)}s`);
    }
  }
  return filled.length ? filled.join(" ") : "ALL EMPTY";
}

/**
 * Seed CW keyer memory 1 (CH1) on a freshly booted virtual radio via stock CAT.
 * Ensures Menu 04-07 is TEXT (0) and stores "CQ POTA DE N1RWJ N1RWJ K}".
 */
export function seedCwKeyerMemory1(wasm, slot, text = DEFAULT_CW_MEMORY_1) {
  const sendCmd = (cmd, stepMs) => {
    for (const ch of cmd) wasm.wasm_cat_write_byte(slot, ch.charCodeAt(0));
    if (typeof wasm.wasm_step_ms === "function" && stepMs > 0) {
      const rc = wasm.wasm_step_ms(slot, stepMs);
      if (rc !== 0) throw new Error(`slot ${slot} faulted during CW memory seed (${rc})`);
    }
  };
  sendCmd("EX04070;", 30);
  sendCmd(`KM1${text}};`, 45);
  if (typeof wasm.wasm_cat_read_byte === "function") {
    for (let i = 0; i < 128; i++) {
      if (wasm.wasm_cat_read_byte(slot) < 0) break;
    }
  }
}
