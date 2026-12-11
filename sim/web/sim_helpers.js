/**
 * Pure ham-unit signal formatters and interactive "Try It Yourself" mini-mission
 * definitions for the FT-891 browser simulator (Phase 2).
 * Zero DOM dependencies so every helper is unit-tested in Node (test_wasm.mjs).
 *
 * Clean-room MIT implementation.
 */

export const SIGNAL_PRESETS = Object.freeze([
  {
    id: "shack",
    label: "13.8V Shack",
    description: "Normal desktop power supply, S5 band noise, 1.2:1 match",
    values: { smeter: 53, vdd: 138, fwd: 128, rev: 20 },
  },
  {
    id: "lifepo4",
    label: "12.6V LiFePO4",
    description: "Portable POTA battery nominal voltage",
    values: { vdd: 126 },
  },
  {
    id: "low-batt",
    label: "11.2V Low Batt",
    description: "Battery sag warning test on the live voltmeter",
    values: { vdd: 112 },
  },
  {
    id: "high-swr",
    label: "2.5:1 High SWR",
    description: "Elevated reflected power to test Dual TX SWR bar",
    values: { fwd: 150, rev: 76 },
  },
  {
    id: "strong-rx",
    label: "S9+20 Signal",
    description: "Strong incoming station on the S-meter",
    values: { smeter: 205 },
  },
]);

/**
 * Format raw 0..255 S-meter ADC value into ham S-units + percentage.
 */
export function formatSMeter(adc) {
  const v = Math.max(0, Math.min(255, Math.round(Number(adc) || 0)));
  const pct = Math.round((v / 255) * 100);
  let unit;
  if (v <= 4) {
    unit = "S0";
  } else if (v <= 156) {
    const s = Math.max(1, Math.min(9, Math.round((v / 156) * 9)));
    unit = `S${s}`;
  } else {
    const overDb = Math.min(60, Math.round(((v - 156) / (255 - 156)) * 40 / 5) * 5);
    unit = overDb > 0 ? `S9+${overDb}` : "S9";
  }
  return `${unit} (${pct}%)`;
}

/**
 * Format raw 0..255 TX forward ADC value into approximate 0..100W + percentage.
 */
export function formatTxPower(adc) {
  const v = Math.max(0, Math.min(255, Math.round(Number(adc) || 0)));
  const watts = Math.round((v / 255) * 100);
  return `${watts}W (${watts}%)`;
}

/**
 * Format raw 0..255 forward & reflected ADC values into approximate SWR ratio + percentage.
 */
export function formatSwr(fwdAdc, revAdc) {
  const fwd = Math.max(0, Math.min(255, Math.round(Number(fwdAdc) || 0)));
  const rev = Math.max(0, Math.min(255, Math.round(Number(revAdc) || 0)));
  const pct = Math.round((rev / 255) * 100);
  if (rev === 0) {
    return `1.0:1 (${pct}%)`;
  }
  if (fwd === 0 || rev >= fwd) {
    return `>5.0:1 (${pct}%)`;
  }
  const rho = Math.min(0.92, (rev / fwd) * 0.85);
  const swr = (1 + rho) / (1 - rho);
  if (swr >= 5.0) {
    return `>5.0:1 (${pct}%)`;
  }
  return `${swr.toFixed(1)}:1 (${pct}%)`;
}

/**
 * Format battery voltage in tenths of a volt (90..155 -> "13.8 V").
 */
export function formatVoltage(vddDv) {
  const dv = Math.max(0, Number(vddDv) || 0);
  return `${(dv / 10).toFixed(1)} V`;
}

export const HANDS_ON_MISSIONS = Object.freeze([
  {
    id: "peek-shift",
    title: "Peek the [F]-Shift layer",
    instruction: "Click Hold [F] (or hold keyboard F) to illuminate KEY / PWR / BFO, PG2, and MLT:HF SSB PWR.",
    requiresPatch: "key-bus",
    spotlightControls: ["hold-f", "f"],
    inspectControl: "hold-f",
    demoId: "shift-preview",
  },
  {
    id: "dial-power",
    title: "Dial RF power live on MULTI",
    instruction: "With [F] held, drag/scroll the MULTI knob (or press F + ↑/↓) to change TX power on screen.",
    requiresPatch: "idle-multi",
    spotlightControls: ["hold-f", "multi"],
    inspectControl: "multi",
    demoId: "multi-power",
  },
  {
    id: "dual-tx",
    title: "Key TX for Dual TX Meters",
    instruction: "Click PTT TX (or hold Spacebar) to watch live PO + SWR meters appear together.",
    requiresPatch: "dual-tx-meter",
    spotlightControls: ["ptt"],
    inspectControl: "ptt",
    demoId: "dual-tx",
  },
  {
    id: "band-hop",
    title: "Step up a band in one press",
    instruction: "Tap BAND (or press keyboard D) to jump directly up one band with filters preserved.",
    requiresPatch: "bandupdown",
    spotlightControls: ["band"],
    inspectControl: "band",
    demoId: "band-up",
  },
  {
    id: "flip-softkeys",
    title: "Flip to Page 2 soft keys",
    instruction: "Click Hold [F] then CLAR (or press F + R) to flip [A]/[B]/[C] between Page 1 and Page 2.",
    requiresPatch: "softkey-pages",
    spotlightControls: ["hold-f", "clar"],
    inspectControl: "clar",
    demoId: "softkey-flip",
  },
  {
    id: "open-profiles",
    title: "Open Operating Profiles",
    instruction: "Click Hold [F] then QMB (or press F + Q) to open P1:SSB – P4:USR, then spin MULTI.",
    requiresPatch: "profiles",
    spotlightControls: ["hold-f", "qmb"],
    inspectControl: "qmb",
    demoId: "profiles",
  },
  {
    id: "quick-tune",
    title: "Trigger 5 W Quick Tune",
    instruction: "Click Hold [F] then A/B (or press F + X) to key a 5 W CW tune carrier with live SWR + PO, then tap any key to stop.",
    requiresPatch: "quick-tune",
    spotlightControls: ["hold-f", "ab"],
    inspectControl: "ab",
    demoId: "quick-tune",
  },
  {
    id: "atas-tune",
    title: "Cycle ATAS SWR Target",
    instruction: "Click Hold [F] then V/M (or press F + V) to cycle ATAS SWR stop targets (1.5 / 1.8 / 2.0 / MIN DIP / 1.3:1).",
    requiresPatch: "atas-tune",
    spotlightControls: ["hold-f", "vm"],
    inspectControl: "vm",
    demoId: "atas-tune",
  },
]);

/**
 * Return the subset of hands-on missions applicable to the currently selected mod pack.
 */
export function getActiveMissions(selectedPatchIds) {
  const has = (id) =>
    selectedPatchIds &&
    (typeof selectedPatchIds.has === "function"
      ? selectedPatchIds.has(id)
      : Array.isArray(selectedPatchIds) && selectedPatchIds.includes(id));
  return HANDS_ON_MISSIONS.filter((m) => !m.requiresPatch || has(m.requiresPatch));
}

/**
 * Evaluate a user-initiated radio interaction event against active missions and
 * return any newly completed mission IDs.
 *
 * Event shapes:
 *   { type: "f-shift" }
 *   { type: "multi-turn", fHeld: boolean }
 *   { type: "ptt-on" }
 *   { type: "key-press", keyId: number, fHeld: boolean }
 */
export function matchMissionsForInteraction(event, selectedPatchIds, completedIds = new Set()) {
  if (!event) return [];
  const active = getActiveMissions(selectedPatchIds);
  const newlyCompleted = [];

  for (const m of active) {
    if (completedIds.has(m.id)) continue;
    let matched = false;
    if (m.id === "peek-shift" && event.type === "f-shift") {
      matched = true;
    } else if (m.id === "dial-power" && event.type === "multi-turn" && event.fHeld) {
      matched = true;
    } else if (m.id === "dual-tx" && event.type === "ptt-on") {
      matched = true;
    } else if (m.id === "band-hop" && event.type === "key-press" && event.keyId === 11 && !event.fHeld) {
      matched = true;
    } else if (m.id === "flip-softkeys" && event.type === "key-press" && event.keyId === 4 && event.fHeld) {
      matched = true;
    } else if (m.id === "open-profiles" && event.type === "key-press" && event.keyId === 6 && event.fHeld) {
      matched = true;
    } else if (m.id === "quick-tune" && event.type === "key-press" && event.keyId === 10 && event.fHeld) {
      matched = true;
    } else if (m.id === "atas-tune" && event.type === "key-press" && event.keyId === 9 && event.fHeld) {
      matched = true;
    }
    if (matched) newlyCompleted.push(m.id);
  }
  return newlyCompleted;
}

export const ONBOARDING_SCENES = Object.freeze([
  {
    key: "rx",
    tabLabel: "Voltmeter + RX",
    tx: false,
    caption:
      "Always-on battery voltage (13.8V) top-right, plus per-band filter, DNR, and Clarifier memory that survives band hops.",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · CW-U · WDH 500Hz · DNR 4</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">7.032.00</div>
      <div class="hlcd-bar-row">
        <span>S</span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:52%"></div></div>
        <span>S7</span>
      </div>
      <div class="hlcd-sub">VFO-B 14.062.00 · Per-band filters &amp; DNR preserved</div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">NAR</div>
        <div class="hlcd-sk">ZIN</div>
        <div class="hlcd-sk">SPD</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
  {
    key: "shift",
    tabLabel: "[F]-Shift Layer",
    tx: false,
    caption:
      "Hold [F] to preview KEY / PWR / BFO favorites, PG2 soft keys, and live RF power on MULTI — release to cancel cleanly.",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · USB · [F]-SHIFT LAYER</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-row">
        <span class="hlcd-mod-highlight">MLT: HF SSB PWR</span>
        <span class="hlcd-sub">Release [F] to cancel</span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk inv">KEY</div>
        <div class="hlcd-sk inv">PWR</div>
        <div class="hlcd-sk inv">BFO</div>
        <div class="hlcd-sk inv">PG2</div>
      </div>
    `,
  },
  {
    key: "tx",
    tabLabel: "Dual TX Meters",
    tx: true,
    caption:
      "Key PTT to see live PO + SWR meters simultaneously alongside supply voltage — automatically restoring VFO-B on RX.",
    html: `
      <div class="hlcd-row">
        <span>TX · USB · DUAL TX METER</span>
        <span class="hlcd-volt">13.2V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-bar-row">
        <span>PO </span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:76%"></div></div>
        <span>75W</span>
      </div>
      <div class="hlcd-bar-row" style="color:#fda4af">
        <span>SWR</span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:24%"></div></div>
        <span>1.3:1</span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">MTR</div>
        <div class="hlcd-sk">TNR</div>
        <div class="hlcd-sk">MON</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
  {
    key: "power",
    tabLabel: "Live Power Dial",
    tx: false,
    caption:
      "Hold [F] + turn MULTI anywhere on the operating screen to dial HF SSB TX power live with automatic FRAM save.",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · USB · SHIFTED MULTI</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-row">
        <span class="hlcd-mod-highlight" style="width:100%;display:flex;justify-content:space-between">
          <span>HF SSB PWR</span>
          <span>50W</span>
        </span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">WDH</div>
        <div class="hlcd-sk">DNR</div>
        <div class="hlcd-sk">MON</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
]);

/* ── Live RX S-Meter Flicker & Synthetic HF Audio Helpers ──────────────── */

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

/**
 * Translate live RX signal + DSP filter state into WebAudio bandpass and gain
 * parameters so IF Width, IF Shift, DNR, and AF Gain audibly shape RX sound.
 */
export function computeRxAudioParams({
  rxSignal,
  mode = 1,
  widthCode = null,
  ifShift = 0,
  dnrLevel = 0,
  afRaw = 128,
  cwPitchHz = 700,
  txActive = false,
  sidetoneHz = 0,
} = {}) {
  const afNorm = Math.max(0, Math.min(1, (Number(afRaw) || 0) / 255));
  if (txActive || sidetoneHz > 0 || afNorm <= 0 || !rxSignal) {
    return { noiseGain: 0, toneHz: 0, toneGain: 0, filterFreqHz: 1100, filterQ: 1.0 };
  }

  const isCw = mode === 2 || mode === 7;
  const shiftHz = Math.max(-900, Math.min(900, Number(ifShift) || 0));
  const hasWidth = widthCode !== null && widthCode !== undefined && Number.isFinite(Number(widthCode));
  const wCode = hasWidth ? Math.max(0, Math.min(20, Number(widthCode))) : 0;

  let filterFreqHz;
  let filterQ;
  if (isCw) {
    filterFreqHz = Math.max(300, Math.min(2200, (Number(cwPitchHz) || 700) + shiftHz * 0.5));
    // CW width codes start at 0 (50 Hz, narrowest -> highest Q)
    filterQ = hasWidth ? Math.max(1.4, Math.min(7.2, 7.2 - wCode * 0.35)) : 3.2;
  } else if (mode === 6) {
    // FM: wider audio passband
    filterFreqHz = 1400;
    filterQ = 0.65;
  } else {
    // SSB / DATA / AM: width_code starts at 0 (narrowest -> highest Q)
    filterFreqHz = Math.max(450, Math.min(2400, 1150 + shiftHz * 0.7));
    filterQ = hasWidth ? Math.max(0.7, Math.min(4.2, 4.0 - wCode * 0.18)) : 1.1;
  }

  const dnr = Math.max(0, Math.min(15, Number(dnrLevel) || 0));
  const dnrScale = 1 - (dnr / 15) * 0.58;
  const noiseGain = Math.max(0, Math.min(0.065, rxSignal.noiseLevel * afNorm * 0.055 * dnrScale));
  let toneGain = 0;
  if (rxSignal.toneHz > 0) {
    // Attenuate synthetic beacon tones outside the active IF Width / IF Shift passband
    const halfBw = Math.max(80, filterFreqHz / (2 * filterQ));
    const normOffset = (rxSignal.toneHz - filterFreqHz) / halfBw;
    const passbandAtten = 1 / Math.sqrt(1 + normOffset ** 4);
    toneGain = Math.max(0, Math.min(0.09, rxSignal.toneGain * afNorm * 0.08 * passbandAtten));
  }

  return {
    noiseGain,
    toneHz: rxSignal.toneHz || 0,
    toneGain,
    filterFreqHz: Math.round(filterFreqHz),
    filterQ: Number(filterQ.toFixed(2)),
  };
}
