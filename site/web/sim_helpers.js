/**
 * Pure ham-unit signal formatters and interactive "Try It Yourself" mini-mission
 * definitions for the FT-891 browser simulator (Phase 2).
 * Zero DOM dependencies so every helper is unit-tested in Node (test_wasm.mjs).
 *
 * Clean-room MIT implementation.
 */

import { ACTIVE_PRESETS, PATCH_BY_ID, PATCH_CATALOG } from "./catalog.js";
import { shiftPreview } from "./controls_meta.js";
import { DSP_INT5_BUDGET_CYCLES } from "./c674x_wasm_jit.js";
import { MENU_BUS_ITEMS } from "./menu_bus_data.js";
import {
  decodeMenuReply,
  encodeMenuSet,
  menuBusDefaultValue,
  menuBusItem,
  menuDefinition,
  menuDisplayOptions,
} from "./preset_menu_values.js";
import { RECOMMENDED_SETTINGS_PROFILE, resolveSettingsProfile } from "./preset_profiles.js";

export {
  RUNTIME_HELPERS_URL,
  seedHoldBench,
  seedSweepBench,
  tuneSweepBench,
  sweepTxHz,
  sweepReflectedAdc,
  selectedModsTool,
  morseKeyDownAtMs,
  SYNTHETIC_HF_SIGNALS,
  computeLiveRxSignal,
} from "./sim_runtime_helpers.js";

export {
  DSP_INT5_BUDGET_CYCLES,
  DSP_FRAME4MS_BUDGET_CYCLES,
  DSP_JIT_WARMUP_INT5_FRAMES,
  readDspJitPollState,
  readDspRtSnapshot,
  formatSimFaultMessage,
  createDspJitController,
  computeAdaptiveStepBudget,
} from "./c674x_wasm_jit.js";

// Snapshot Setup before awaiting the selected patch downloads.
export function captureBootRecipe(setup) {
  return {
    stockMain: new Uint8Array(setup.stockMain),
    stockPanel: new Uint8Array(setup.stockPanel),
    stockDsp: setup.stockDsp ? new Uint8Array(setup.stockDsp) : null,
    prebuiltMain: setup.prebuiltMain && new Uint8Array(setup.prebuiltMain),
    prebuiltPanel: setup.prebuiltPanel && new Uint8Array(setup.prebuiltPanel),
    prebuiltDsp: setup.prebuiltDsp ? new Uint8Array(setup.prebuiltDsp) : null,
    selectedPatchIds: new Set(setup.selectedPatchIds),
    selectedPresetId: setup.selectedPresetId,
    extraPatchJsonFiles: setup.extraPatchJsonFiles.slice(),
    viewMode: setup.viewMode || "patched",
  };
}

export function demoAvailable(demoId, ids) {
  if (!demoId || !ids) return false;
  if (demoId === "shift-preview") return ids.has("key-bus") && Boolean(shiftPreview(ids));
  return PATCH_CATALOG.some(mod => mod.demoId === demoId && ids.has(mod.id));
}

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
    instruction: "Hold [F] briefly to preview",
    spotlightControls: ["hold-f", "f"],
    inspectControl: "hold-f",
    demoId: "shift-preview",
  },
  {
    id: "dial-power",
    title: "Dial RF power live on MULTI",
    instruction: "Hold [F] and check MLT:HF SSB PWR. Turn MULTI one click (F + ↑/↓). The new watt setting appears below the name and saves immediately.",
    spotlightControls: ["hold-f", "multi"],
    inspectControl: "multi",
    demoId: "multi-power",
  },
  {
    id: "dual-tx",
    title: "Key TX for Dual TX Meters",
    instruction: "Click PTT TX (or hold Spacebar) to watch live PO + SWR meters appear together.",
    spotlightControls: ["ptt"],
    inspectControl: "ptt",
    demoId: "dual-tx",
  },
  {
    id: "band-hop",
    title: "Try the BAND key",
    instruction: "Tap BAND (keyboard D) to open Band Select in PICKER or step up in UP-DN.",
    spotlightControls: ["band"],
    inspectControl: "band",
    demoId: "band-up",
  },
  {
    id: "flip-softkeys",
    title: "Switch soft-key pages",
    instruction: "Click Hold [F] to see the destination over CLAR, then click CLAR. Or press F + R. Look for the new P1/P2 badge on the left.",
    spotlightControls: ["hold-f", "clar"],
    inspectControl: "clar",
    demoId: "softkey-flip",
  },
  {
    id: "open-profiles",
    title: "Open Operating Profiles",
    instruction: "Tap F through to MODS. Turn MULTI to PROFL and push to see the four slots.",
    spotlightControls: ["f", "multi"],
    inspectControl: "multi",
    demoId: "profiles",
  },
  {
    id: "quick-tune",
    title: "Trigger Quick Tune",
    instruction: "Tap F to MODS. Turn to QTUNE and push MULTI once to start a simulated carrier immediately. Push again to stop.",
    spotlightControls: ["f", "multi"],
    inspectControl: "multi",
    demoId: "quick-tune",
  },
  {
    id: "atas-tune",
    title: "Set ATAS SWR Target (Menu 19-01)",
    instruction: "Click Menu (hold [F] ~2 s) and scroll to 19-01 ATAS TARGET (or send EX19012; in the CAT console) to change your persisted SWR stop threshold (<=1.3 / <=1.5 / <=1.8 / <=2.0 / MIN DIP).",
    spotlightControls: ["menu", "multi"],
    inspectControl: "atas",
    demoId: "atas-tune",
  },
]);

// A custom MAIN image has no manifest. PANEL-only overrides leave MAIN
// stock and bypass JSON patches, so an empty set still means known stock.
export function bootedMainPatchIds(prebuiltMain, appliedPatches) {
  if (prebuiltMain) return null;
  return new Set(appliedPatches.map(({ id }) => {
    const name = id.trim();
    return PATCH_BY_ID[name]?.id ?? name.replaceAll("_", "-");
  }));
}

/**
 * Return the subset of hands-on missions applicable to the currently selected mod pack.
 */
export function getActiveMissions(selectedPatchIds) {
  const ids = selectedPatchIds instanceof Set ? selectedPatchIds : new Set(selectedPatchIds);
  return HANDS_ON_MISSIONS.filter(m => demoAvailable(m.demoId, ids)).map(m =>
    m.id === "band-hop" && ids.has("bandupdown")
      ? { ...m, instruction: "Tap BAND (keyboard D) to step up one band." }
      : m.id === "peek-shift" ? { ...m, instruction: m.instruction + " " + shiftPreview(ids) + "." } : m);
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
    } else if (m.id === "open-profiles" && event.type === "mods-open" && event.tool === "PROFL") {
      matched = true;
    } else if (m.id === "quick-tune" && event.type === "mods-open" && event.tool === "QTUNE") {
      matched = true;
    } else if (m.id === "atas-tune" && event.type === "atas-target-change") {
      matched = true;
    }
    if (matched) newlyCompleted.push(m.id);
  }
  return newlyCompleted;
}

/* ── Live RX Synthetic HF Audio Shaping ────────────────────────────────── */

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

/* ── Tri-MCU C6746 DSP Slot Assignment & Telemetry Formatting ──────────── */

/**
 * Choose which simulator slot owns the single lazy C6746 DSP instance (`g_wasm_dsp`).
 * - Returns -1 when no DSP `.dat` image is available (both slots stay on `dsp_mock`).
 * - Returns 0 in Stock Only mode so the user's visible Stock radio gets the real DSP.
 * - Returns 1 in Patched and Compare vs. Stock modes so the Patched radio runs real
 *   C6746 DSP (with any DSP patches applied) while Stock slot 0 stays cleanly on `dsp_mock`.
 */
export function selectDspTargetSlot(viewMode, hasDsp) {
  if (!hasDsp) return -1;
  return viewMode === "stock" ? 0 : 1;
}

/**
 * Determine whether switching the live simulator view mode requires rebooting
 * to move the single lazy `g_wasm_dsp` instance to the newly visible radio.
 * Switching between `patched` and `both` keeps slot 1 and never reboots.
 */
export function shouldRebootForDspViewChange(nextViewMode, currentDspSlot, hasDsp) {
  const desired = selectDspTargetSlot(nextViewMode, hasDsp);
  return desired >= 0 && currentDspSlot !== desired;
}

/**
 * Format structured DSP engine telemetry tiles for the simulator's DSP telemetry strip.
 */
export function formatDspRtTelemetry(rt, jitStatus = null) {
  if (!rt || !rt.attached) {
    return [
      {
        label: "ENGINE",
        value: "Mock",
        tone: "",
        title: "DSP mock active (no DSP .dat loaded or secondary Compare slot)",
      },
    ];
  }
  const engineValue = rt.inReset
    ? "C6746 RESET"
    : rt.aotActive
      ? "C6746 JIT"
      : jitStatus?.compiling
        ? "C6746 C99 (JIT…)"
        : "C6746 C99";
  const engineTone = rt.aotActive ? "ok" : rt.cpuStatus >= 2 ? "warn" : "";
  const engineTitle = rt.aotActive
    ? `TMS320C6746 real DSP via WebAssembly bytecode JIT (${jitStatus?.lastResult?.pkt_count ?? rt.pktCacheCount} pkts, ${rt.uartRxCount}/${rt.uartTxCount} UART B)`
    : `TMS320C6746 real DSP via C99 WebAssembly interpreter (${rt.pktCacheCount} cached pkts, ${rt.uartRxCount}/${rt.uartTxCount} UART B)`;

  const tiles = [
    { label: "ENGINE", value: engineValue, tone: engineTone, title: engineTitle },
    {
      label: "SLEEP",
      value: `MEGPD ${rt.megpdPct.toFixed(1)}%`,
      tone: rt.megpdPct >= 1 ? "ok" : "",
      title: `MEGPD deep sleep ${Math.round(rt.megpdSleepCycles).toLocaleString()} / ${Math.round(rt.totalCycles).toLocaleString()} cycles (active ${rt.activePct.toFixed(1)}%)`,
    },
    {
      label: "LOAD",
      value: `INT5 ${rt.int5PeakPct.toFixed(0)}% · GP1[1] ${rt.gp1LoadPct.toFixed(1)}%`,
      tone: rt.totalOverruns > 0 ? "warn" : "",
      title: `INT5 frames: ${rt.int5Frames} (peak ${rt.int5CyclesMax}/${DSP_INT5_BUDGET_CYCLES} cyc) · 4ms peak ${rt.frame4msPeakPct.toFixed(1)}%`,
    },
  ];

  if (rt.totalOverruns > 0) {
    tiles.push({
      label: "OVERRUNS",
      value: `AF:${rt.audioFrameOverruns} I5:${rt.int5Overruns} 4M:${rt.frame4msOverruns}`,
      tone: "warn",
      title: "Real-time C6746 DSP audio/ISR deadline overruns",
    });
  }
  if (rt.emifaWrites > 0 || rt.emifaSblFaults > 0 || rt.dvsGuardTrip > 0) {
    const parts = [];
    if (rt.emifaWrites > 0) parts.push(`WR:${rt.emifaWrites}`);
    if (rt.emifaSblFaults > 0) parts.push(`SBL:${rt.emifaSblFaults}`);
    if (rt.dvsGuardTrip > 0) parts.push(rt.dvsGuardTripName || `GUARD:${rt.dvsGuardTrip}`);
    tiles.push({
      label: "EMIFA",
      value: parts.join(" "),
      tone: "warn",
      title: `DVS NOR/EMIFA guard activity (guard PC 0x${rt.dvsGuardPc.toString(16)}, addr 0x${rt.dvsGuardAddr.toString(16)})`,
    });
  }
  return tiles;
}

/* ── Live Simulator Preset Settings (Menu 19-xx & Settings Profile) ────── */

const SIM_STOCK_MENU_META = Object.freeze({
  "07-09": Object.freeze({
    title: "CW BK-IN DELAY",
    defaultValue: "AUTO 8d",
    summary: "CW semi-break-in hang delay (AUTO 4d–21d track paddle WPM; 30–3000 ms are fixed stock delays).",
  }),
  "11-07": Object.freeze({
    title: "SSB BFO",
    defaultValue: "AUTO",
    summary: "SSB sideband mode (AUTO lets Mode & Sideband Select remember USB/LSB per band and VFO).",
  }),
  "14-01": Object.freeze({
    title: "QUICK DIAL",
    defaultValue: "5 kHz",
    summary: "Quick Dial tuning step size (AUTO uses 1 kHz in SSB and 500 Hz in CW/RTTY/DATA).",
  }),
  "14-02": Object.freeze({
    title: "SSB DIAL STEP",
    defaultValue: "10 Hz",
    summary: "Main VFO tuning step on SSB (10 Hz / 1 kHz snaps [FAST] to clean 1 kHz steps).",
  }),
  "14-03": Object.freeze({
    title: "RTTY/PSK STEP",
    defaultValue: "10 Hz",
    summary: "Main VFO tuning step on RTTY/PSK (10 Hz / 1 kHz snaps [FAST] to clean 1 kHz steps).",
  }),
  "14-05": Object.freeze({
    title: "CW/DATA STEP",
    defaultValue: "5 Hz",
    summary: "Main VFO tuning step on CW/RTTY/DATA (10 Hz / 1 kHz snaps [FAST] to clean 1 kHz steps).",
  }),
});

const SIM_MOD_STOCK_MENUS = Object.freeze([
  Object.freeze({ menu: "07-09", modId: "smart-cw-bkin" }),
]);

function toModIdSet(modIds) {
  if (modIds instanceof Set) return modIds;
  return new Set(Array.isArray(modIds) ? modIds : modIds || []);
}

export function getSimPresetById(presetId) {
  if (typeof presetId !== "string" || !presetId) return null;
  return ACTIVE_PRESETS.find((p) => p.id === presetId) ?? null;
}

/**
 * Compute the Flasher handoff href from Simulator: carries `?preset=<id>`
 * whenever on an unmodified named preset so `flash.html` preserves both the
 * mod stack and its declarative `settingsProfile`.
 */
export function simulatorFlasherHref(
  {
    selectedPresetId = "",
    extraPatchJsonFiles = [],
    selectionError = "",
    prebuiltMain = null,
    prebuiltPanel = null,
    prebuiltDsp = null,
  } = {},
  baseFlashHref = ""
) {
  const blocked = Boolean(selectionError || prebuiltMain || prebuiltPanel || prebuiltDsp);
  if (blocked) return "";
  if (extraPatchJsonFiles.length === 0) {
    const preset = getSimPresetById(selectedPresetId);
    if (preset) {
      return `./flash.html?preset=${encodeURIComponent(preset.id)}`;
    }
  }
  return baseFlashHref;
}

/**
 * Resolve fresh-boot auto-apply CAT commands (`defaultSelected === true` and
 * non-migration-only) for a named preset's `settingsProfile` filtered to
 * `installedPatchIds`. Returns `[]` for stock, custom, or profile-less packs.
 */
export function getAutoApplyProfileCommands(presetId, installedPatchIds) {
  const preset = getSimPresetById(presetId);
  const profile = preset?.settingsProfile ? resolveSettingsProfile(preset.settingsProfile) : null;
  const installed = toModIdSet(installedPatchIds);
  if (!profile || !installed.size) return [];

  const seen = new Set();
  const commands = [];
  for (const rule of profile.menuRules) {
    if (!rule.defaultSelected || rule.whenMigratingFromMod) continue;
    if (!installed.has(rule.modId) || seen.has(rule.menu)) continue;
    const cmd = encodeMenuSet(rule.menu, rule.targetValue, installed);
    if (!cmd) continue;
    seen.add(rule.menu);
    const bus = menuBusItem(rule.menu);
    const meta = SIM_STOCK_MENU_META[rule.menu];
    commands.push({
      menu: rule.menu,
      modId: rule.modId,
      title: bus?.title ?? meta?.title ?? rule.title,
      value: rule.targetValue,
      cmd,
      readCmd: `EX${rule.menu.replace("-", "")};`,
    });
  }
  return commands;
}

function buildSettingOptions(menuId, def, busItem) {
  if (!def?.value) return [];
  if (def.value.type === "enum") {
    const labels = menuDisplayOptions(def.value);
    const descByLabel = new Map((busItem?.options ?? []).map((opt) => [opt.label, opt.description || ""]));
    return labels.map((label) => ({
      value: label,
      label,
      description: descByLabel.get(label) || "",
    }));
  }
  if (def.value.type === "integer") {
    const { min, max, step = 1, unit = "", allowed, namedValues } = def.value;
    const namedOptions = namedValues
      ? Object.keys(namedValues).map((label) => ({ value: label, label, description: "" }))
      : [];
    const values = Array.isArray(allowed)
      ? [...allowed]
      : Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step);
    return [
      ...namedOptions,
      ...values.map((num) => ({
        value: num,
        label: unit ? `${num} ${unit}` : String(num),
        description: "",
      })),
    ];
  }
  return [];
}

function makeSimSettingItem({
  menu,
  modId,
  group,
  installed,
  rule = null,
  busItem = null,
  liveValues = null,
  isNamedProfile = false,
}) {
  const def = menuDefinition(menu, installed);
  if (!def) return null;
  const options = buildSettingOptions(menu, def, busItem);
  if (!options.length) return null;

  const stockMeta = SIM_STOCK_MENU_META[menu];
  const defaultValue = busItem
    ? menuBusDefaultValue(menu)
    : (stockMeta?.defaultValue ?? options[0].value);
  const recommendedValue = rule ? rule.targetValue : null;
  const fallbackValue =
    group === "recommended" && isNamedProfile && recommendedValue !== null
      ? recommendedValue
      : defaultValue;
  const currentValue = liveValues?.has(menu) ? liveValues.get(menu) : fallbackValue;
  const modName = PATCH_BY_ID[modId]?.shortName ?? modId;

  return {
    menu,
    modId,
    modName,
    group,
    title: busItem?.title ?? stockMeta?.title ?? rule?.title ?? `Menu ${menu}`,
    summary: busItem?.summary ?? stockMeta?.summary ?? rule?.detail ?? "",
    readCmd: def.read.command,
    options,
    controlKind: options.length <= 3 ? "segmented" : "select",
    defaultValue,
    recommendedValue,
    currentValue,
    isModified: currentValue !== defaultValue,
    hintText:
      group === "recommended" && recommendedValue !== null
        ? `Preset: ${recommendedValue}`
        : group === "optional" && recommendedValue !== null
          ? `Optional: ${recommendedValue}`
          : "",
  };
}

/**
 * Build the grouped live settings model for the simulator's `Preset Settings (19-xx)` tab.
 * Includes only controls whose owning mod is in `installedPatchIds`.
 */
export function buildSimPresetSettingsModel(installedPatchIds, presetId = null, liveValues = null) {
  const installed = toModIdSet(installedPatchIds);
  const preset = getSimPresetById(presetId);
  const isNamedProfile = Boolean(preset?.settingsProfile);
  const profile = isNamedProfile
    ? resolveSettingsProfile(preset.settingsProfile)
    : RECOMMENDED_SETTINGS_PROFILE;

  const seen = new Set();
  const recommended = [];
  const optional = [];
  const menuBus = [];

  if (profile && installed.size) {
    for (const rule of profile.menuRules) {
      if (!installed.has(rule.modId) || seen.has(rule.menu)) continue;
      if (rule.whenMigratingFromMod && !installed.has(rule.whenMigratingFromMod)) continue;
      const busItem = menuBusItem(rule.menu) ?? null;
      const group = rule.defaultSelected && !rule.whenMigratingFromMod ? "recommended" : "optional";
      const item = makeSimSettingItem({
        menu: rule.menu,
        modId: rule.modId,
        group,
        installed,
        rule,
        busItem,
        liveValues,
        isNamedProfile,
      });
      if (!item) continue;
      seen.add(rule.menu);
      if (group === "recommended") recommended.push(item);
      else optional.push(item);
    }
  }

  for (const entry of SIM_MOD_STOCK_MENUS) {
    if (!installed.has(entry.modId) || seen.has(entry.menu)) continue;
    const item = makeSimSettingItem({
      menu: entry.menu,
      modId: entry.modId,
      group: "menu-bus",
      installed,
      liveValues,
      isNamedProfile,
    });
    if (!item) continue;
    seen.add(entry.menu);
    menuBus.push(item);
  }

  for (const busItem of MENU_BUS_ITEMS) {
    if (busItem.readOnly || busItem.kind === "callback") continue;
    if (!installed.has(busItem.modId) || seen.has(busItem.menu)) continue;
    const item = makeSimSettingItem({
      menu: busItem.menu,
      modId: busItem.modId,
      group: "menu-bus",
      installed,
      busItem,
      liveValues,
      isNamedProfile,
    });
    if (!item) continue;
    seen.add(busItem.menu);
    menuBus.push(item);
  }

  const groups = [
    {
      id: "recommended",
      title: isNamedProfile ? "Preset defaults" : "Recommended defaults",
      subtitle: isNamedProfile
        ? "Applied automatically on fresh preset boot"
        : "Recommended settings for your selected mods",
      items: recommended,
    },
    {
      id: "optional",
      title: "Optional toggles",
      subtitle: "Off or stock by default — toggle live to compare behavior",
      items: optional,
    },
    {
      id: "menu-bus",
      title: "Active Menu 19-xx (MODS)",
      subtitle: "Live firmware settings for your installed mods",
      items: menuBus,
    },
  ].filter((g) => g.items.length > 0);

  return {
    presetId: preset?.id ?? null,
    presetLabel: preset ? preset.shortLabel.replace(/^★\s*/, "") : null,
    isNamedProfile,
    autoApplyCount: isNamedProfile ? recommended.length : 0,
    groups,
    allItems: [...recommended, ...optional, ...menuBus],
  };
}

/**
 * Build real `EX` CAT commands to restore all active controls in the simulator's
 * `Preset Settings (19-xx)` tab to their firmware defaults.
 */
export function buildResetFirmwareDefaultsCommands(installedPatchIds, presetId = null) {
  const installed = toModIdSet(installedPatchIds);
  if (!installed.size) return [];
  const model = buildSimPresetSettingsModel(installed, presetId);
  const commands = [];
  for (const item of model.allItems) {
    const cmd = encodeMenuSet(item.menu, item.defaultValue, installed);
    if (!cmd) continue;
    commands.push({
      menu: item.menu,
      title: item.title,
      value: item.defaultValue,
      cmd,
      readCmd: item.readCmd,
    });
  }
  return commands;
}

/**
 * Incrementally parse `;`-delimited CAT replies from Patched slot 1 and decode
 * any `EX` menu responses matching the installed mod set.
 */
export function parsePatchedCatMenuReplies(buffer, chunk, installedPatchIds) {
  const combined = String(buffer || "") + String(chunk || "");
  const parts = combined.split(";");
  const remainder = (parts.pop() ?? "").slice(-128);
  const installed = toModIdSet(installedPatchIds);
  const updates = [];

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const frame = `${trimmed};`;
    const match = /^EX(\d{2})(\d{2})[^;]+;$/.exec(frame);
    if (!match) continue;
    const menu = `${match[1]}-${match[2]}`;
    const value = decodeMenuReply(menu, frame, installed);
    if (value !== null) {
      updates.push({ menu, value, raw: frame });
    }
  }
  return { remainder, updates };
}

/**
 * Append a normalized CAT command onto an ordered FIFO queue for Patched slot 1.
 * When `dedupe` is true (used for read-only sync probes), skips queueing if an
 * identical read probe is already pending.
 */
export function enqueuePatchedCatCommand(
  queue,
  rawCmd,
  { log = true, spacingMs = 55, notBeforeMs = 0, dedupe = false } = {}
) {
  let cmd = String(rawCmd || "").trim();
  if (!cmd) return false;
  if (!cmd.endsWith(";")) cmd += ";";
  if (dedupe && queue.some((item) => item.cmd === cmd && item.log === log)) {
    return false;
  }
  queue.push({ cmd, log: Boolean(log), spacingMs, notBeforeMs });
  return true;
}

/**
 * Pop at most one due command from the front of the Patched slot 1 CAT queue,
 * preserving strict FIFO order and inter-command spacing even when browser
 * frames are delayed and multiple queued commands become overdue at once.
 */
export function dequeueDuePatchedCatCommand(queue, nowMs, nextAllowedAtMs = 0) {
  if (!Array.isArray(queue) || queue.length === 0) {
    return { entry: null, nextAllowedAtMs };
  }
  if (nowMs < nextAllowedAtMs) {
    return { entry: null, nextAllowedAtMs };
  }
  const head = queue[0];
  if (nowMs < (head.notBeforeMs || 0)) {
    return { entry: null, nextAllowedAtMs };
  }
  queue.shift();
  const spacing = Number.isFinite(head.spacingMs) && head.spacingMs >= 0 ? head.spacingMs : 55;
  return { entry: head, nextAllowedAtMs: nowMs + spacing };
}
