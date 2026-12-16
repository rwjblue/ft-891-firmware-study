import { parsePreset } from "./preset_json.js";
import { registry, slots, validate } from "./preset_data.js";

// Display copy only, indexed by v1 menu section/row and frozen F-LIST code.
// Meanings: ft-891-patches 1e077cb1, patches/menu-favorites/shift-labels.toml.
const cuts = mode => ["low cut", "low-cut slope", "high cut", "high-cut slope"].map(item => `${mode} RX ${item}`);
const menus = [
  ["Fast AGC delay", "Medium AGC delay", "Slow AGC delay"],
  ["LCD contrast", "Key lighting", "LCD brightness", "TX/BUSY brightness", "Meter peak hold", "CW tuning LED", "Pop-ups"],
  ["Voice playback level (RX)", "Voice playback level (TX)"],
  ["CW keyer type", "Paddle polarity", "Dot/dash weighting", "Beacon interval", "Contest number format", "Contest counter",
    ...[1, 2, 3, 4, 5].map(n => `CW memory ${n} input`)],
  ["Blanker pulse width", "Blanker rejection", "Blanker level", "Beep volume", "RF gain / squelch knob", "CAT baud rate",
    "CAT timeout", "CAT RTS", "Memory groups", "FM quick settings", "Voice recording", "ATAS option", "Quick Split offset",
    "TX timeout", "Mic scanning", "Scan resume", "Reference trim", "Clarifier mode", "Auto power off", "Fan control"],
  [...cuts("AM"), "AM mic source", "AM data output", "AM PTT input"],
  [...cuts("CW"), "CW data output", "CW keying in SSB", "CW sideband", "Break-in mode", "Break-in delay", "CW rise time",
    "CW display offset", "USB keying", "QSK delay"],
  ["Data mode", "PSK tone", "Data display offset", "Data carrier shift", ...cuts("Data"), "Data audio input",
    "Data PTT input", "Data output level", "Data sideband"],
  ["FM mic source", "FM data output", "Packet PTT input", "28 MHz repeater offset", "50 MHz repeater offset", "DCS polarity"],
  [...cuts("RTTY"), "RTTY keying input", "RTTY RX polarity", "RTTY TX polarity", "RTTY output level", "RTTY shift",
    "RTTY mark tone", "RTTY sideband"],
  [...cuts("SSB"), "SSB mic source", "SSB data output", "SSB BFO", "SSB PTT input", "SSB transmit filter"],
  ["CW peak width", "Contour gain", "Contour width", "Notch width"],
  ["Scope interval", "Scope span"],
  ["Quick Dial step", "SSB/CW dial step", "AM dial step", "FM dial step", "Dial resolution", "AM channel step", "FM channel step"],
  ["Mic", "Processor"].flatMap(eq => [1, 2, 3].flatMap(band =>
    ["frequency", "gain", "width"].map(field => `${eq} EQ ${band} ${field}`))),
  ["HF SSB power", "HF AM power", "HF CW/FM/RTTY/data power", "50 MHz SSB power", "50 MHz AM power", "50 MHz CW/FM/RTTY/data power",
    ...["SSB", "AM", "FM", "Data"].map(mode => `${mode} mic gain`),
    ...["SSB", "AM", "FM", "Data"].map(mode => `${mode} rear input gain`),
    "Tuner / ATAS", "VOX source", "Voice VOX gain", "Voice VOX delay", "Voice anti-VOX", "Data VOX gain", "Data VOX delay",
    "Data anti-VOX", "Emergency channel"],
  ["Reset options"],
  ["MAIN version", "DSP version", "Panel version"],
];
const functions = [
  "TNR · Antenna tuner", "VOX · Voice transmit", "PRC · Speech processor", "MON · Audio monitor", "SPL · Split",
  "IPO · Preamp bypass", "ATT · Attenuator", "NAR · Narrow filter", "NB · Noise blanker", "SFT · IF shift",
  "WDH · IF width", "NCH · Notch filter", "MTR · TX meter", "SCP · Spectrum scope", "AGC · Gain control",
  "DNR · Noise reduction", "DNF · Auto notch", "CNT · Contour", "MOX · Transmit", "TXW · TX Watch", "MEQ · Mic EQ",
  "QMB · Quick memories", "DEC · Decrease serial number", "PB · Transmit on playback", "MEM · Record message",
  ...[1, 2, 3, 4, 5].map(n => `CH${n} · Message ${n}`), "SPD · Keyer speed", "ZIN · CW zero-in", "APF · Audio peak",
  "PTC · CW pitch", "KYR · CW keyer", "BKI · Break-in", "T/D · FM tone / DCS", "TNE · CTCSS tone", "DCS · DCS code",
  "RPT · Repeater shift", "REV · Reverse", "ATAS · Frequency up", "ATAS · Frequency down",
];
const dynamic = {
  MODS: "Open the grid without running a tool", QTUNE: "Quick Tune (can transmit)",
  SWEEP: "One sweep (can transmit)", PROFL: "Profiles",
};

const two = number => String(number).padStart(2, "0");
const { stock } = registry;
export const actions = [
  ...stock.menu_counts.flatMap((count, section) => Array.from({ length: count }, (_, row) => ({
    type: "menu", id: `${two(section + 1)}-${two(row + 1)}`, label: menus[section][row],
  }))),
  ...Object.entries(stock.functions).map(([id, code]) => ({
    type: "function", id, label: functions[code], excluded: stock.fav_excluded.includes(code),
  })),
  ...registry.actions.map(({ type, id, label, assignable }) => ({
    type, id, label: `${label} · ${dynamic[id]} · ${assignable ? "assignable in example only" : "grid only in example"}`, buildSpecific: true,
  })),
];

export const keyOf = action => `${action.type}:${action.id}`;
const byKey = new Map(actions.map(action => [keyOf(action), action]));
export function describe(action) {
  const match = byKey.get(keyOf(action));
  if (!match) throw new Error(`Unknown ${action.type} ID: ${action.id}.`);
  return match;
}

export function readPreset(bytes) {
  const preset = parsePreset(bytes);
  if (!validate(preset)) {
    const { instancePath, message } = validate.errors[0];
    throw new Error(`Invalid FT-891 v1 preset: ${instancePath || "document"} ${message}.`);
  }
  for (const [bank, bindings] of Object.entries(preset.configuration)) {
    for (const binding of Object.values(bindings)) {
      const action = describe(binding);
      if (bank === "favorites" && action.excluded) throw new Error(`${action.id} needs a key release and cannot be a Favorite.`);
    }
  }
  return preset;
}

export function serializePreset(preset) {
  const text = JSON.stringify(preset, null, 2) + "\n";
  readPreset(new TextEncoder().encode(text));
  return text;
}

// A draft can be empty. Never write an empty bank, substitute a default or
// rebuild other banks from what the editor happens to display.
export function setFavorite(preset, slot, key) {
  if (!slots.includes(slot)) throw new Error("Unknown Favorite slot.");
  const configuration = { ...preset.configuration };
  const favorites = { ...configuration.favorites };
  if (key) {
    const action = byKey.get(key);
    if (!action || action.excluded || action.buildSpecific) throw new Error("Unavailable for Menu Favorites.");
    favorites[slot] = { type: action.type, id: action.id };
  } else {
    delete favorites[slot];
  }
  if (Object.keys(favorites).length) configuration.favorites = favorites;
  else delete configuration.favorites;
  return { ...preset, configuration };
}

export function panelStep(slot, binding) {
  const { type, id, label, buildSpecific } = describe(binding);
  if (buildSpecific) return `${label}. Build-specific; no Favorite setup steps available.`;
  if (type === "function") {
    return `Tap F to open F-LIST. Highlight ${label} with MULTI. Then hold F and tap ${slot} within 1 second. ` +
      `Listen for the beep. Holding ${slot} alone would assign the plain key. Recall runs the function immediately.`;
  }
  const live = id === "04-01" || id === "11-07" || /^16-0[1-6]$/.test(id);
  const recall = live
    ? "Recall opens the live control. Don’t turn MULTI: each click saves a change. Wait about 3 seconds to dismiss."
    : "Recall highlights the row without editing it.";
  return `Hold F for about 2 seconds to open Menu. Release F and turn MULTI to ${id} (${label}). ` +
    `Stay in browse, not edit. Hold ${slot} alone for about 1 second until the beep. Tap F to exit Menu. ${recall}`;
}
