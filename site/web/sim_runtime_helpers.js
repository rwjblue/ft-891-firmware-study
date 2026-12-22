/**
 * Zero-import simulator runtime helpers shared between the dedicated Web Worker
 * (`sim_worker.js`) and main-thread UI (`sim_helpers.js`).
 *
 * Kept intentionally free of outgoing module imports so `sim_worker.js` can
 * dynamically import this file with its exact content-hashed `?v=` query string
 * without introducing any unversioned transitive relative imports.
 *
 * Clean-room MIT implementation.
 */

export const RUNTIME_HELPERS_URL = import.meta.url;

// Only on fresh virtual radios with SWR-dependent tools. Erased detector
// correction is invalid, not a 1:1 match. Give both radios the same Q7
// unity scales without changing their tuning or the reflected ADC input.
export function seedHoldBench(wasm, slot) {
  const fram = new Uint8Array(wasm.memory.buffer, wasm.wasm_fram_ptr(slot), wasm.wasm_fram_size());
  for (const offset of [0xdf, 0xe3, 0xe7]) fram[offset] = 128;
}

// Only for fresh virtual radios running the automatic Sweep stack. Model
// detector calibration, not readings. Never modify a saved FRAM or image.
export function seedSweepBench(wasm, slot) {
  const fram = new Uint8Array(wasm.memory.buffer, wasm.wasm_fram_ptr(slot), wasm.wasm_fram_size());
  // Match the ten synthetic power curves in SWR Sweep’s RadioSim fixture.
  for (let band = 0; band < 10; band++) {
    const start = 0x3c + 15 * band;
    for (const [i, value] of [192, 144, 96, 64, 32].entries()) {
      fram.fill(value, start + 3 * i, start + 3 * i + 3);
    }
  }
  seedHoldBench(wasm, slot);
}

// Start with a full 200 kHz example rather than the narrow 7.000 MHz edge window.
// Set up both virtual radios identically via their simulated CAT ports.
// Step briefly between the two writes so the second command's ';' cannot
// interrupt stock MAIN cat_command_poll while it copies the first slot.
export function tuneSweepBench(wasm, slot) {
  for (const ch of "FA014200000;") wasm.wasm_cat_write_byte(slot, ch.charCodeAt(0));
  if (typeof wasm.wasm_step_ms === "function") {
    const rc = wasm.wasm_step_ms(slot, 25);
    if (rc !== 0) throw new Error(`slot ${slot} faulted during Sweep setup (${rc})`);
  }
  for (const ch of "MD02;") wasm.wasm_cat_write_byte(slot, ch.charCodeAt(0));
}

// MAIN 01-10 synth_tx_effective_hz. The CAT work record at 0xff20ba
// can briefly hold the other VFO while the transmitter stays put.
export function sweepTxHz(wasm, slot) {
  let hz = 0;
  for (let i = 0; i < 4; i++) hz = hz * 256 + wasm.wasm_read_main_ram(slot, 0xff23a6 + i);
  return hz;
}

// One synthetic load dip per supported band. The firmware chooses
// the frequency, samples the ADC and computes SWR. No trace or scan state.
const sweepDipsHz = [1_900_000, 3_570_000, 7_140_000, 10_125_000, 14_170_000,
  18_118_000, 21_200_000, 24_940_000, 28_400_000, 50_125_000];
export function sweepReflectedAdc(hz, reflected) {
  let delta = Infinity;
  for (const dip of sweepDipsHz) delta = Math.min(delta, Math.abs(hz - dip));
  return Math.round(reflected * Math.min(1, 0.25 + delta / 160_000));
}

// The cursor indexes visible tools, not physical slots. On the six-cell
// layout the second row starts at wire slot 5. Ignore stale PANEL frames
// while MAIN closes the grid or the cursor is still catching up.
export function selectedModsTool(wasm, slot = 1) {
  const main = addr => wasm.wasm_read_main_ram(slot, addr);
  const panel = offset => wasm.wasm_read_panel_ram(slot, 0xff2a19 + offset);
  if (main(0xff9050) !== 1 || !(main(0xff2031) & 0x80)) return null;
  const cursor = panel(0);
  if (cursor !== main(0xff9051) || cursor >= 6) return null;
  const text = (offset, length) => String.fromCharCode(...Array.from({ length }, (_, i) => panel(offset + i)));
  if (text(3, 4) !== "MODS") return null;
  return text(20 + 6 * [0, 1, 2, 5, 6, 7][cursor], 5).trim();
}

/* ── Live RX S-Meter Flicker & Synthetic HF Signal Helpers ─────────────── */

const MORSE_CODE = Object.freeze({
  A: ".-", B: "-...", C: "-.-.", D: "-..", E: ".", F: "..-.", G: "--.",
  H: "....", I: "..", J: ".---", K: "-.-", L: ".-..", M: "--", N: "-.",
  O: "---", P: ".--.", Q: "--.-", R: ".-.", S: "...", T: "-", U: "..-",
  V: "...-", W: ".--", X: "-..-", Y: "-.--", Z: "--..",
  0: "-----", 1: ".----", 2: "..---", 3: "...--", 4: "....-",
  5: ".....", 6: "-....", 7: "--...", 8: "---..", 9: "----.",
});

const morseTimelineCache = new Map();

function buildMorseTimeline(text) {
  const cached = morseTimelineCache.get(text);
  if (cached) return cached;
  const units = [];
  const words = String(text || "").toUpperCase().trim().split(/\s+/).filter(Boolean);
  for (let w = 0; w < words.length; w++) {
    const word = words[w];
    for (let c = 0; c < word.length; c++) {
      const pattern = MORSE_CODE[word[c]];
      if (!pattern) continue;
      for (let s = 0; s < pattern.length; s++) {
        const dur = pattern[s] === "-" ? 3 : 1;
        for (let k = 0; k < dur; k++) units.push(1);
        if (s + 1 < pattern.length) units.push(0);
      }
      if (c + 1 < word.length) units.push(0, 0, 0);
    }
    units.push(0, 0, 0, 0, 0, 0, 0);
  }
  // Extra breathing pause between transmissions
  for (let p = 0; p < 10; p++) units.push(0);
  morseTimelineCache.set(text, units);
  return units;
}

/**
 * Deterministic Morse code key-down state at `simMs` for a looping CW beacon.
 */
export function morseKeyDownAtMs(text, simMs, wpm = 18) {
  const timeline = buildMorseTimeline(text);
  if (timeline.length === 0) return false;
  const dotMs = Math.max(25, Math.round(1200 / Math.max(5, wpm)));
  const idx = Math.floor(Math.max(0, Number(simMs) || 0) / dotMs) % timeline.length;
  return timeline[idx] === 1;
}

export const SYNTHETIC_HF_SIGNALS = Object.freeze([
  // 80m
  { id: "80m-cw", freqHz: 3530000, halfWidthHz: 900, strength: 155, kind: "cw", text: "CQ DE K4VZ N1RWJ K", wpm: 18 },
  { id: "80m-ft8", freqHz: 3573000, halfWidthHz: 2200, strength: 195, kind: "ft8" },
  { id: "80m-ssb", freqHz: 3850000, halfWidthHz: 2600, strength: 145, kind: "ssb" },
  // 40m
  { id: "40m-cw-1", freqHz: 7028000, halfWidthHz: 900, strength: 185, kind: "cw", text: "CQ DE K4VZ N1RWJ K", wpm: 18 },
  { id: "40m-cw-2", freqHz: 7040000, halfWidthHz: 850, strength: 145, kind: "cw", text: "VVV DE FT891 TEST", wpm: 16 },
  { id: "40m-ft8", freqHz: 7074000, halfWidthHz: 2400, strength: 215, kind: "ft8" },
  { id: "40m-ssb-1", freqHz: 7185000, halfWidthHz: 2800, strength: 175, kind: "ssb" },
  { id: "40m-ssb-2", freqHz: 7200000, halfWidthHz: 2600, strength: 160, kind: "ssb" },
  // 30m
  { id: "30m-cw", freqHz: 10106000, halfWidthHz: 900, strength: 160, kind: "cw", text: "CQ POTA DE N1RWJ K", wpm: 18 },
  { id: "30m-ft8", freqHz: 10136000, halfWidthHz: 2200, strength: 200, kind: "ft8" },
  // 20m
  { id: "20m-cw-1", freqHz: 14028000, halfWidthHz: 900, strength: 180, kind: "cw", text: "CQ DE K4VZ N1RWJ K", wpm: 19 },
  { id: "20m-cw-2", freqHz: 14060000, halfWidthHz: 900, strength: 190, kind: "cw", text: "CQ QRP DE FT891 K", wpm: 17 },
  { id: "20m-ft8", freqHz: 14074000, halfWidthHz: 2500, strength: 225, kind: "ft8" },
  { id: "20m-ssb-1", freqHz: 14200000, halfWidthHz: 2800, strength: 175, kind: "ssb" },
  { id: "20m-ssb-2", freqHz: 14285000, halfWidthHz: 2800, strength: 195, kind: "ssb" },
  // 17m / 15m / 10m / 6m
  { id: "17m-cw", freqHz: 18080000, halfWidthHz: 900, strength: 150, kind: "cw", text: "CQ DE K4VZ K", wpm: 18 },
  { id: "15m-cw", freqHz: 21028000, halfWidthHz: 900, strength: 165, kind: "cw", text: "CQ DE N1RWJ K", wpm: 18 },
  { id: "15m-ft8", freqHz: 21074000, halfWidthHz: 2400, strength: 205, kind: "ft8" },
  { id: "10m-cw", freqHz: 28028000, halfWidthHz: 900, strength: 155, kind: "cw", text: "VVV DE FT891 10M", wpm: 18 },
  { id: "10m-ft8", freqHz: 28074000, halfWidthHz: 2400, strength: 195, kind: "ft8" },
  { id: "6m-ft8", freqHz: 50313000, halfWidthHz: 2400, strength: 200, kind: "ft8" },
]);

function deterministicNoiseUnit(seed) {
  let x = (seed >>> 0) ^ 0x9e3779b9;
  x ^= x >>> 16;
  x = Math.imul(x, 0x45d9f3b);
  x ^= x >>> 16;
  return (x >>> 0) / 4294967295; // 0..1
}

/**
 * Compute organic RX S-meter flicker + synthetic HF beacon signal at the
 * radio's tuned VFO frequency and simulation clock.
 */
export function computeLiveRxSignal({
  baseSmeter = 53,
  freqHz = 7000000,
  mode = 1, // DSP rx_mode: 0=USB, 1=LSB, 2=CW-L, 7=CW-U, 5=AM, 6=FM
  simMs = 0,
  txActive = false,
  cwPitchHz = 700,
} = {}) {
  const base = Math.max(0, Math.min(255, Math.round(Number(baseSmeter) || 0)));
  if (txActive) {
    return { smeter: base, noiseLevel: 0, toneHz: 0, toneGain: 0, beaconId: null };
  }

  const tSec = Math.max(0, Number(simMs) || 0) / 1000;
  // Slow HF QSB undulation + fast band-noise flutter (~14 Hz)
  const qsb = Math.sin(tSec * 1.15) * 0.55 + Math.sin(tSec * 2.7 + 1.3) * 0.45;
  const tick = Math.floor(tSec * 14);
  const jitter = (deterministicNoiseUnit(tick ^ ((freqHz >>> 6) & 0xffff)) - 0.5) * 2;
  const flutterAmp = base > 0 ? Math.min(18, Math.max(5, Math.round(base * 0.22))) : 0;
  let liveSmeter = base > 0 ? base + Math.round(qsb * flutterAmp * 0.6 + jitter * flutterAmp * 0.5) : 0;
  let noiseLevel = base > 0 ? Math.max(0.18, Math.min(1.0, (liveSmeter / 180) * 0.85 + 0.15)) : 0;
  let toneHz = 0;
  let toneGain = 0;
  let beaconId = null;

  const isCw = mode === 2 || mode === 7;
  const isLsb = mode === 1 || mode === 2 || mode === 3 || mode === 4;
  const pitch = Math.max(300, Math.min(1050, Number(cwPitchHz) || 700));

  for (const b of SYNTHETIC_HF_SIGNALS) {
    const delta = b.freqHz - freqHz;
    const dist = Math.abs(delta);
    if (dist >= b.halfWidthHz) continue;

    const prox = 1 - dist / b.halfWidthHz;
    const beaconQsb = 0.82 + 0.18 * Math.sin(tSec * 0.85 + b.freqHz * 0.0001);
    const sigStrength = Math.round(b.strength * prox * beaconQsb);

    if (b.kind === "cw") {
      const keyed = morseKeyDownAtMs(b.text, simMs, b.wpm || 18);
      if (keyed) {
        if (sigStrength > liveSmeter) liveSmeter = sigStrength;
        // Signed beat pitch tracks VFO tuning cleanly across passband
        const signedDelta = isLsb ? -delta : delta;
        const beat = isCw ? pitch + signedDelta : 900 + signedDelta;
        if (beat >= 180 && beat <= 2800) {
          toneHz = Math.round(beat);
          toneGain = Math.min(1.0, 0.35 + prox * 0.65);
          beaconId = b.id;
        }
      }
      break;
    }

    if (b.kind === "ft8") {
      // FT8 cycles 12.6s TX / 2.4s RX in 15s windows, 8-FSK 6.25 Hz hops
      const cyclePos = tSec % 15;
      if (cyclePos < 12.6) {
        const symIdx = Math.floor(cyclePos / 0.16);
        const fskTone = Math.floor(deterministicNoiseUnit(symIdx * 31 + b.freqHz) * 8);
        if (sigStrength > liveSmeter) liveSmeter = sigStrength;
        const signedDelta = isLsb ? -delta : delta;
        const baseFreq = 1200 + signedDelta * 0.5 + fskTone * 18;
        if (baseFreq >= 250 && baseFreq <= 2600) {
          toneHz = Math.round(baseFreq);
          toneGain = Math.min(0.65, 0.2 + prox * 0.45);
          beaconId = b.id;
        }
      }
      break;
    }

    if (b.kind === "ssb") {
      // Syllabic speech-envelope shimmer on the S-meter & audio noise texture
      const env = 0.45 + 0.55 * Math.max(0, Math.sin(tSec * 7.5) * Math.cos(tSec * 3.1));
      const modulated = Math.round(sigStrength * env);
      if (modulated > liveSmeter) liveSmeter = modulated;
      noiseLevel = Math.min(1.0, Math.max(noiseLevel, 0.3 + prox * 0.55 * env));
      beaconId = b.id;
      break;
    }
  }

  return {
    smeter: Math.max(0, Math.min(255, liveSmeter)),
    noiseLevel,
    toneHz,
    toneGain,
    beaconId,
  };
}

/* ── Tri-MCU C6746 DSP Telemetry, JIT Controller & Pacing Helpers ──────── */

export const DSP_INT5_BUDGET_CYCLES = 122880;
export const DSP_FRAME4MS_BUDGET_CYCLES = 1474560;
export const DSP_JIT_WARMUP_INT5_FRAMES = 40;

const DSP_GUARD_TRIP_NAMES = Object.freeze({
  1: "EMIFA SBL",
  2: "EMIFA NOR",
  3: "DVS WRITER PC",
  4: "DVS STATE WRITE",
});

/**
 * Lightweight 6-field C6746 DSP poll used by the JIT controller so periodic
 * steady-state checks avoid reading all 38 telemetry/profiler fields.
 */
export function readDspJitPollState(wasm, slot) {
  if (!wasm || typeof wasm.wasm_get_dsp_rt_field !== "function") {
    return { attached: false };
  }
  const f = (id) => wasm.wasm_get_dsp_rt_field(slot, id) >>> 0;
  if (f(0) === 0) {
    return { attached: false };
  }
  return {
    attached: true,
    inReset: f(1) !== 0,
    cpuStatus: f(2),
    aotActive: f(4) !== 0,
    int5Frames: f(20),
    pktCacheCount: f(34),
  };
}

/**
 * Read the real C6746 DSP runtime/profiler/guard telemetry fields for `slot`.
 */
export function readDspRtSnapshot(wasm, slot) {
  if (!wasm || typeof wasm.wasm_get_dsp_rt_field !== "function") {
    return { attached: false };
  }
  const f = (id) => wasm.wasm_get_dsp_rt_field(slot, id) >>> 0;
  const attached = f(0) !== 0;
  if (!attached) {
    return { attached: false };
  }
  const u64 = (loId, hiId) => f(hiId) * 4294967296 + f(loId);
  const totalCycles = u64(12, 13);
  const activeCycles = u64(14, 15);
  const idleCycles = u64(16, 17);
  const megpdSleepCycles = u64(18, 19);
  const gp1_1HighCycles = u64(35, 36);
  const gp1_0HighCycles = u64(39, 40);
  const int5Frames = f(20);
  const audioFramesPublished = f(21);
  const audioFramesConsumed = f(22);
  const audioFrameOverruns = f(23);
  const emifaWrites = f(24);
  const emifaSblFaults = f(25);
  const uartRxCount = f(26);
  const uartTxCount = f(27);
  const spi1Transfers = f(28);
  const int5Overruns = f(29);
  const frame4msOverruns = f(30);
  const txAudioBlocks = f(31);
  const pktCacheCount = f(34);
  const int5CyclesMax = f(37);
  const frame4msActiveMax = f(38);
  const clampPct = (v) => Math.max(0, Math.min(100, v));
  const megpdPct = totalCycles > 0 ? clampPct((megpdSleepCycles / totalCycles) * 100) : 0;
  const activePct = totalCycles > 0 ? clampPct((activeCycles / totalCycles) * 100) : 0;
  const gp1LoadPct = totalCycles > 0 ? clampPct((gp1_1HighCycles / totalCycles) * 100) : 0;
  const int5PeakPct = (int5CyclesMax / DSP_INT5_BUDGET_CYCLES) * 100;
  const frame4msPeakPct = (frame4msActiveMax / DSP_FRAME4MS_BUDGET_CYCLES) * 100;
  const totalOverruns = audioFrameOverruns + int5Overruns + frame4msOverruns;

  return {
    attached: true,
    inReset: f(1) !== 0,
    cpuStatus: f(2),
    reachedMain: f(3) !== 0,
    aotActive: f(4) !== 0,
    dvsFlashGuard: f(5) !== 0,
    dvsGuardTrip: f(6),
    dvsGuardTripName: DSP_GUARD_TRIP_NAMES[f(6)] || "",
    pc: f(7),
    faultPc: f(8),
    faultAddr: f(9),
    dvsGuardPc: f(10),
    dvsGuardAddr: f(11),
    totalCycles,
    activeCycles,
    idleCycles,
    megpdSleepCycles,
    int5Frames,
    audioFramesPublished,
    audioFramesConsumed,
    audioFrameOverruns,
    emifaWrites,
    emifaSblFaults,
    uartRxCount,
    uartTxCount,
    spi1Transfers,
    int5Overruns,
    frame4msOverruns,
    txAudioBlocks,
    pktCacheCount,
    gp1_1HighCycles,
    gp1_0HighCycles,
    int5CyclesMax,
    frame4msActiveMax,
    megpdPct,
    activePct,
    gp1LoadPct,
    int5PeakPct,
    frame4msPeakPct,
    totalOverruns,
  };
}

/**
 * Format a clear fault diagnostic when `wasm_step_ms` returns non-zero, surfacing
 * real C6746 DSP faults or DVS/EMIFA guard trips when the DSP faulted.
 */
export function formatSimFaultMessage(wasm, slot) {
  const rt = readDspRtSnapshot(wasm, slot);
  if (rt.attached && (rt.cpuStatus >= 2 || rt.dvsGuardTrip > 0)) {
    if (rt.dvsGuardTrip > 0) {
      const guard = rt.dvsGuardTripName || `guard #${rt.dvsGuardTrip}`;
      return `DSP ${guard} trip on slot ${slot} (PC 0x${rt.dvsGuardPc.toString(16)}, addr 0x${rt.dvsGuardAddr.toString(16)})`;
    }
    return `DSP CPU fault #${rt.cpuStatus} on slot ${slot} (PC 0x${rt.faultPc.toString(16)}, addr 0x${rt.faultAddr.toString(16)})`;
  }
  const mStatus = wasm.wasm_get_main_status(slot);
  const pStatus = wasm.wasm_get_panel_status(slot);
  const mPc = wasm.wasm_get_main_fault_pc(slot).toString(16);
  const pPc = wasm.wasm_get_panel_fault_pc(slot).toString(16);
  const kind = mStatus === 5 || pStatus === 5 ? "Watchdog timeout" : "CPU fault";
  return `${kind} on slot ${slot} (MAIN 0x${mPc}, PANEL 0x${pPc})`;
}

/**
 * Non-blocking tiered browser C674x -> WebAssembly bytecode JIT lifecycle controller.
 * - Probes tail-call support once; gracefully stays on C99 WASM interpreter if unsupported.
 * - Waits for steady-state warmup (`warmupInt5Frames` INT5 ticks) before first harvest.
 * - Handles SMC invalidation (`aotActive` dropping 1 -> 0) and cold-path packet-cache growth
 *   with cooldowns and a per-boot recompile cap so pathological workloads never thrash.
 * - Guards async `WebAssembly.compile()` against reboots/resets via monotonic generation IDs.
 */
export function createDspJitController({
  compileFn,
  detachFn,
  supportsTailCallFn,
  warmupInt5Frames = DSP_JIT_WARMUP_INT5_FRAMES,
  smcWarmupInt5Frames = 12,
  recompileCacheDelta = 160,
  recompileCooldownMs = 4000,
  maxCompiles = 8,
  onStateChange = null,
} = {}) {
  let generation = 0;
  let slot = -1;
  let supported = null;
  let compiling = false;
  let attached = false;
  let compileCount = 0;
  let compiledPktCount = 0;
  let lastCompileMs = -Infinity;
  let smcInvalidatedAtInt5 = null;
  let lastResult = null;
  let lastError = null;
  let inFlightPromise = null;

  const ensureSupported = () => {
    if (supported === null) {
      try {
        supported = Boolean(supportsTailCallFn?.());
      } catch {
        supported = false;
      }
    }
    return supported;
  };

  const status = () => ({
    slot,
    supported: ensureSupported(),
    compiling,
    attached,
    compileCount,
    compiledPktCount,
    lastResult,
    lastError,
  });

  const reset = (wasm = null, nextSlot = -1) => {
    generation += 1;
    slot = nextSlot;
    compiling = false;
    attached = false;
    compileCount = 0;
    compiledPktCount = 0;
    lastCompileMs = -Infinity;
    smcInvalidatedAtInt5 = null;
    lastResult = null;
    lastError = null;
    inFlightPromise = null;
    if (wasm && typeof detachFn === "function") {
      detachFn(wasm);
    }
    onStateChange?.(status());
  };

  const maybeTrigger = (wasm, rt, nowMs = 0) => {
    if (slot < 0 || !wasm || !rt || !rt.attached || rt.inReset || rt.cpuStatus >= 2) {
      return null;
    }
    if (!ensureSupported() || compiling || compileCount >= maxCompiles) {
      return null;
    }

    let shouldCompile = false;
    if (compileCount === 0) {
      if (rt.int5Frames >= warmupInt5Frames) {
        shouldCompile = true;
      }
    } else if (attached && !rt.aotActive) {
      // SMC invalidated the live JIT module; wait a few INT5 frames to warm modified code.
      attached = false;
      smcInvalidatedAtInt5 = rt.int5Frames;
      onStateChange?.(status());
      return null;
    } else if (!attached) {
      const waitedInt5 = smcInvalidatedAtInt5 === null || rt.int5Frames >= smcInvalidatedAtInt5 + smcWarmupInt5Frames;
      if (waitedInt5 && nowMs - lastCompileMs >= recompileCooldownMs && rt.pktCacheCount > 0) {
        shouldCompile = true;
      }
    } else if (
      rt.pktCacheCount >= compiledPktCount + recompileCacheDelta &&
      nowMs - lastCompileMs >= recompileCooldownMs
    ) {
      shouldCompile = true;
    }

    if (!shouldCompile) return null;

    const myGen = generation;
    const cacheAtStart = rt.pktCacheCount;
    const keepActive = attached && typeof wasm?.wasm_cancel_staged_aot === "function";
    compiling = true;
    compileCount += 1;
    lastCompileMs = nowMs;
    smcInvalidatedAtInt5 = null;

    // On single-bank legacy bridges, detach before discovery mutates shared tables.
    // On double-buffered bridges, keep the live JIT active while staging the new build.
    if (!keepActive) {
      if (typeof detachFn === "function") {
        detachFn(wasm);
      }
      attached = false;
    }
    onStateChange?.(status());

    const p = Promise.resolve()
      .then(() =>
        compileFn(wasm, {
          fromCache: true,
          shouldAbort: () => generation !== myGen,
        })
      )
      .then((res) => {
        if (generation !== myGen) {
          return res;
        }
        compiling = false;
        inFlightPromise = null;
        lastResult = res || null;
        if (res && res.supported === false) {
          supported = false;
          attached = false;
        } else if (res && res.attached && !res.aborted) {
          attached = true;
          compiledPktCount = Math.max(cacheAtStart, Number(res.pkt_count) || 0);
          lastError = null;
        } else if (res && res.attached) {
          // Staged compile aborted/SMC'd while prior active bank remained valid.
          attached = true;
          if (res.reason === "smc-during-compile") {
            smcInvalidatedAtInt5 = rt.int5Frames;
          }
        } else {
          attached = false;
          if (res && res.reason === "smc-during-compile") {
            smcInvalidatedAtInt5 = rt.int5Frames;
          }
        }
        onStateChange?.(status());
        return res;
      })
      .catch((err) => {
        if (generation !== myGen) return null;
        compiling = false;
        inFlightPromise = null;
        lastError = err instanceof Error ? err.message : String(err);
        const stillLive =
          keepActive &&
          typeof wasm?.wasm_get_aot_active === "function" &&
          wasm.wasm_get_aot_active() !== 0;
        if (stillLive) {
          wasm.wasm_cancel_staged_aot();
          attached = true;
        } else {
          attached = false;
          if (typeof detachFn === "function") {
            detachFn(wasm);
          }
        }
        onStateChange?.(status());
        return null;
      });

    inFlightPromise = p;
    return p;
  };

  return {
    reset,
    maybeTrigger,
    status,
    get slot() { return slot; },
    get inFlight() { return inFlightPromise; },
    isAttached: () => attached,
    isCompiling: () => compiling,
    isSupported: () => ensureSupported(),
  };
}

/**
 * Compute how many simulated milliseconds to step in a single tick without
 * locking up on slower CPUs or C99 fallback.
 * Keeps strict 368.64 MHz C6746 cycle accounting inside WASM while capping host work.
 */
export function computeAdaptiveStepBudget({
  pendingSimMs,
  msPerSimMs = 0.25,
  maxFrameWallMs = 14,
  maxSimMsPerFrame = 34,
} = {}) {
  const pending = Math.max(0, Number(pendingSimMs) || 0);
  const cost = Math.max(0.05, Number(msPerSimMs) || 0.25);
  const wallCap = Math.max(4, Number(maxFrameWallMs) || 14);
  const simCap = Math.max(1, Math.min(maxSimMsPerFrame, Math.floor(wallCap / cost)));
  const dt = Math.min(Math.floor(pending), simCap);
  // Drop excess backlog when falling behind real time so the tab never spirals.
  const nextPending = pending - dt > simCap ? simCap * 0.5 : pending - dt;
  return { dt, simCap, nextPending };
}
