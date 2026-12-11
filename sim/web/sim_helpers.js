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
