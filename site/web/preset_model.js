import { MENU_BUS_ITEMS } from "./menu_bus_data.js";
import { registry, slots } from "./preset_data.js";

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
// Operator copy only. The manifest projection defines the recognized IDs.
const dynamic = {
  "page:MODS": "Open the grid without running a tool",
  "tool:QTUNE": "Quick Tune (can transmit when used)",
  "tool:SWEEP": "One SWR sweep (can transmit when used)",
  "tool:PROFL": "Operating profiles",
  "tool:PLOT": "Manual SWR plot",
  "tool:PWR": "Dynamic TX power (active TX band & mode)",
  "tool:ECO": "Eco backlight dark/wake toggle",
  "tool:CWDEC": "CW send decoder toggle",
  "tool:MODE": "Mode & sideband select",
  "tool:WSPR": "WSPR-2 beacon (can transmit when used)",
  "tool:SMAT": "SOTAmāt FT8 self-spotter (can transmit when used)",
  "tool:EQ": "RX parametric equalizer presets",
};

export const keyOf = action => `${action.type}:${action.id}`;
const two = number => String(number).padStart(2, "0");
const { stock } = registry;
export const actions = [
  ...stock.menu_counts.flatMap((count, section) => Array.from({ length: count }, (_, row) => ({
    type: "menu", id: `${two(section + 1)}-${two(row + 1)}`, label: menus[section][row],
  }))),
  ...MENU_BUS_ITEMS.map(item => ({
    type: "menu", id: item.menu, label: item.title, menuBus: true, modId: item.modId,
  })),
  ...Object.entries(stock.functions).map(([id, code]) => ({
    type: "function", id, label: functions[code], excluded: stock.fav_excluded.includes(code),
  })),
  ...registry.actions.map(action => ({
    type: action.type, id: action.id, buildSpecific: true,
    label: `${action.label} · ${dynamic[keyOf(action)] ?? action.id}`,
  })),
];

const byKey = new Map(actions.map(action => [keyOf(action), action]));
export function describe(action) {
  const match = byKey.get(keyOf(action));
  if (!match) throw new Error(`Unknown ${action.type} ID: ${action.id}.`);
  return match;
}

// Keep the schema's bit order separate from ASCII write order. A destination
// ID is also the exact resource,slot pair to match on the wire.
const groups = {
  favorites: "Menu Favorites", plain: "Global A/B/C", P1: "Page 1", P2: "Page 2",
  SSB: "SSB", CW: "CW", DATA: "DATA / RTTY", FM: "FM / AM", multi: "MULTI dial",
};
export const destinations = Object.entries(registry.resources).flatMap(([bank, resource]) =>
  slots[bank].map((slot, bit) => {
    const group = groups[bank] || groups[slot.slice(0, -1)];
    let label = `${group} · ${slot.at(-1)}`;
    if (bank === "favorites") label = `F+${slot}`;
    if (bank === "plain") label = `Global ${slot}`;
    if (bank === "multi") label = slot === "SHIFT" ? "F + turn MULTI" : "Turn MULTI";
    return { bank, resource, slot, bit, id: `${resource},${slot}`, group, label };
  }));

// Keep the v1 slot and bit order intact for files and backup validation.
// Plain MULTI rarely has no active function, so only offer F + turn.
export const editorKeys = destinations.filter(key => key.id !== "MULTI,NORMAL");

export function layoutConflict(keys) {
  const has = bank => keys.some(key => key.bank === bank);
  if (has("plain") && (has("pages") || has("modes"))) return "Global keys can’t share a layout with pages or per-mode keys.";
  if (has("modes") && keys.some(key => key.bank === "pages" && key.slot.startsWith("P1"))) {
    return "Per-mode keys replace page 1. Only page 2 can be shared.";
  }
}

// Panel choices, not file validity or permission to write. MAIN 01-10:
// ft-891-patches shift-multi 0.8 (all non-excluded F-LIST + menus 01-01..18-03 on SHIFT;
// adjustable/editable-only on NORMAL) and softkey-pages 2.0.
const adjustable = new Set([2, 3, 8, 9, 10, 11, 12, 14, 15, 17, 30, 32, 33, 36, 37, 38, 39]);
export function offered(bank, action, hybrid = false, slot = undefined) {
  if (action.buildSpecific) return false;
  switch (bank) {
    case "favorites": return !action.excluded;
    case "plain": return action.type === "function";
    case "modes": return hybrid ? (action.type === "function" || action.type === "menu") : action.type === "function";
    case "pages": return true;
    case "multi":
      if (slot === "SHIFT") return !action.excluded;
      return action.type === "menu" ? action.id <= "16-23" : adjustable.has(stock.functions[action.id]);
  }
}

export function inPicker(destination, action, radio, hybrid = false) {
  if (!action.buildSpecific) return offered(destination.bank, action, hybrid || Boolean(radio?.hybrid), destination.slot);
  return Boolean(radio?.choicesFor(destination)?.some(row => row.action === action && row.assignable));
}

export const assigned = configuration => destinations.filter(({ bank, slot }) => configuration[bank]?.[slot]);

export const buttonConfiguration = preset => preset.protocolVersion === 1 ? preset.configuration : preset.configuration.buttons ?? {};

export function withButtons(preset, buttons) {
  if (preset.protocolVersion === 1) return { ...preset, configuration: buttons };
  const configuration = { ...preset.configuration };
  if (Object.keys(buttons).length) configuration.buttons = buttons;
  else delete configuration.buttons;
  return { ...preset, configuration };
}

// A draft can be empty. Never substitute a default or rebuild other banks
// from what the picker happens to display.
export function setBinding(preset, destination, key, radio, hybrid = false) {
  if (!destinations.includes(destination)) throw new Error("Unknown destination.");
  const { bank, slot } = destination;
  const buttons = { ...buttonConfiguration(preset) };
  const bindings = { ...buttons[bank] };
  const isHybrid = hybrid || Boolean(radio?.hybrid) || Boolean(buttons.modes && buttons.pages);
  if (key) {
    const conflict = layoutConflict([...assigned(buttons), destination]);
    if (conflict) throw new Error(conflict);
    const action = byKey.get(key);
    if (!action || !inPicker(destination, action, radio, isHybrid)) throw new Error(`Unavailable for ${destination.label}.`);
    bindings[slot] = { type: action.type, id: action.id };
  } else {
    delete bindings[slot];
  }
  if (Object.keys(bindings).length) buttons[bank] = bindings;
  else delete buttons[bank];
  return withButtons(preset, buttons);
}

export function panelStep({ bank, slot, group }, binding, hybrid = false) {
  const action = describe(binding);
  const { type, id, label } = action;
  if (!offered(bank, action, hybrid, slot)) {
    const title = type === "menu" ? `${id} · ${label}` : label;
    const modsBindable = type === "page" || (type === "tool" && (id === "QTUNE" || id === "SWEEP" || id === "PWR" || id === "ECO" || id === "PROFL" || id === "PLOT" || id === "CWDEC" || id === "MODE" || id === "WSPR" || id === "SMAT" || id === "EQ"));
    if ((bank === "pages" || (hybrid && bank === "modes")) && modsBindable) {
      const letter = slot.at(-1);
      const select = bank === "pages" ? `Check for ${slot.slice(0, 2)} on receive (F + CLAR to switch).`
        : `Switch to ${group} on Page 1 (F + CLAR if on P2).`;
      const bind = type === "page"
        ? `Tap F to open MODS, tap CLAR to target the grid, then hold ${letter} alone.`
        : `Tap F to open MODS, highlight ${id}, then hold ${letter} alone.`;
      return `${title}. Outside the stock picker for this key; check support on your build. ${select} ${bind}`;
    }
    if (bank === "favorites" && modsBindable) {
      const bind = type === "page"
        ? `Tap F to open MODS, tap CLAR to target the grid, then hold F and tap ${slot} within 1 second until the beep.`
        : `Tap F to open MODS, highlight ${id}, then hold F and tap ${slot} within 1 second until the beep.`;
      return `${title}. Outside the stock picker for this key; check support on your build. ${bind}`;
    }
    if (bank === "multi" && slot === "SHIFT" && modsBindable) {
      const bind = type === "page"
        ? `Tap F to open MODS, tap CLAR to target the grid, then hold F and promptly push MULTI until the beep.`
        : `Tap F to open MODS, highlight ${id}, then hold F and promptly push MULTI until the beep.`;
      return `${title}. Outside the stock picker for this key; check support on your build. ${bind}`;
    }
    return `${title}. Outside the stock picker for this key. Check support on your build.`;
  }
  const highlight = type === "function" ? `Tap F and highlight ${label} in F-LIST.`
    : `Hold F for 2 seconds. Highlight Menu ${id} (${label}) without entering edit mode.`;
  if (bank === "multi") {
    const mod = slot === "SHIFT" ? "Shift MULTI" : "Idle MULTI";
    const gesture = slot === "SHIFT" ? "Hold F and promptly push MULTI" : "Hold MULTI for about 1 second";
    return `With ${mod}: ${highlight} ${gesture} until the beep. Don’t turn the dial to test it: a turn can save a change immediately.`;
  }
  if (bank !== "favorites") {
    const letter = slot.at(-1);
    const select = bank === "pages" ? `With Soft-key pages, check for ${slot.slice(0, 2)} on receive. Hold F and tap CLAR to switch if needed. `
      : bank === "modes" ? (hybrid ? `With Soft-key pages 2.0, switch to ${group} on Page 1 (press F + CLAR if on P2). ` : `With per-mode keys, select ${group} first. `)
        : "With global keys: ";
    const gesture = type === "function" ? `Hold ${letter} alone on the highlighted function.`
      : `Tap ${letter} briefly, check the bank and letter in the prompt, then tap ${letter} again while prompted. Check DONE (or SAVED on 1.x). Holding the letter could change a Favorite instead.`;
    return `${select}${highlight} ${gesture}`;
  }
  if (type === "function") {
    return `Tap F to open F-LIST. Highlight ${label} with MULTI. Then hold F and tap ${slot} within 1 second. ` +
      `Listen for the beep. Holding ${slot} alone would assign the plain key. Recall runs the function immediately.`;
  }
  const live = id === "04-01" || id === "11-07" || /^16-0[1-6]$/.test(id) || Boolean(action.menuBus);
  const recall = live
    ? "Recall opens the live control. Don’t turn MULTI: each click saves a change. Wait about 3 seconds to dismiss."
    : "Recall highlights the row without editing it.";
  return `Hold F for about 2 seconds to open Menu. Release F and turn MULTI to ${id} (${label}). ` +
    `Stay in browse, not edit. Hold ${slot} alone for about 1 second until the beep. Tap F to exit Menu. ${recall}`;
}
