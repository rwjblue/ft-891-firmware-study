import { MENU_BUS_ITEMS } from "./menu_bus_data.js";

/**
 * @typedef {{ type: "enum", options: readonly string[], displayOptions?: readonly string[] } |
 *   { type: "integer", unit: string, min: number, max: number, step: number,
 *     allowed?: readonly number[], variantMaxima?: readonly number[],
 *     namedValues?: Readonly<Record<string, number>> }} MenuValue
 * @typedef {{ command: string, encoding: "ascii-decimal" | "ascii-signed-decimal", digits: number }} MenuRead
 * @typedef {{ read: MenuRead, value: MenuValue }} MenuDefinition
 */

/** @param {number} digits @param {MenuValue} value @param {number} firstCode */
const field = (digits, value, firstCode = 0) => Object.freeze({ digits, value: Object.freeze(value), firstCode });
/** @param {number} digits @param {readonly string[]} options @param {number} firstCode */
const choice = (digits, options, firstCode = 0) => field(digits, { type: "enum", options: Object.freeze(options) }, firstCode);
const integer = (digits, min, max, step = 1, unit = "") => field(digits, { type: "integer", min, max, step, unit });
/** @param {number} digits @param {string} unit @param {number} step @param {readonly number[]} values */
const indexed = (digits, unit, step, values) => field(digits, {
  type: "integer", min: values[0], max: values.at(-1), step, unit, allowed: Object.freeze(values),
});
const range = (min, max, step) => Array.from({ length: (max - min) / step + 1 }, (_, i) => min + i * step);
const frequency = (min, max, step) => indexed(2, "Hz", step, [0, ...range(min, max, step)]);
/** @param {readonly number[]} variantMaxima */
const power = variantMaxima => field(3, {
  type: "integer", min: 5, max: Math.max(...variantMaxima), step: 1, unit: "W",
  variantMaxima: Object.freeze(variantMaxima),
});

const agcDelay = integer(4, 20, 4000, 20, "ms");
const brightness = integer(2, 1, 15);
const level = integer(3, 0, 100);
const enable = choice(1, ["DISABLE", "ENABLE"]);
const normalReverse = choice(1, ["NOR", "REV"]);
const cwMemory = choice(1, ["TEXT", "MESSAGE"]);
const lowCut = frequency(100, 1000, 50);
const highCut = frequency(700, 4000, 50);
const cutSlope = choice(1, ["6 dB/oct", "18 dB/oct"]);
const micRear = choice(1, ["MIC", "REAR"]);
const ptt = choice(1, ["DAKY", "RTS", "DTR"]);
const sideband = choice(1, ["USB", "LSB"]);
const autoSideband = choice(1, ["USB", "LSB", "AUTO"]);
const delay = integer(4, 30, 3000, 10, "ms");
const dataOffset = integer(5, -3000, 3000, 10, "Hz");
const fineStep = choice(1, ["2 Hz", "5 Hz", "10 Hz"]);
const coarseStep = choice(1, ["10 Hz", "100 Hz"]);
const eqFreq1 = frequency(100, 700, 100);
const eqFreq2 = frequency(700, 1500, 100);
const eqFreq3 = frequency(1500, 3200, 100);
const eqGain = integer(3, -20, 10, 1, "dB");
const eqWidth = integer(2, 1, 10);
const hfPower = power([10, 50, 100]);
const vhfPower = power([20, 50, 100]);

// Yaesu CAT 1909-C pp. 7–9 and stock MAIN 01-10 EX handlers. See docs/studies/preset-menu-reads.md.
const fields = {
  "01-01": agcDelay, "01-02": agcDelay, "01-03": agcDelay,
  "02-01": brightness, "02-02": brightness, "02-03": brightness, "02-04": brightness,
  "02-05": choice(1, ["OFF", "0.5 s", "1.0 s", "2.0 s"]),
  "02-06": enable,
  "02-07": choice(1, ["UPPER", "LOWER"]),
  "03-01": level, "03-02": level,
  "04-01": choice(1, ["OFF", "BUG", "ELEKEY-A", "ELEKEY-B", "ELEKEY-Y", "ACS"]),
  "04-02": normalReverse,
  "04-03": choice(2, range(25, 45, 1).map(tenths => (tenths / 10).toFixed(1)), 25),
  // The CAT field carries an index, not the displayed seconds above 240.
  "04-04": indexed(3, "s", 1, [...range(0, 240, 1), ...range(270, 690, 30)]),
  "04-05": choice(1, ["1290", "AUNO", "AUNT", "A2NO", "A2NT", "12NO", "12NT"]),
  "04-06": integer(4, 0, 9999),
  "04-07": cwMemory, "04-08": cwMemory, "04-09": cwMemory, "04-10": cwMemory, "04-11": cwMemory,
  "05-01": choice(1, ["1 ms", "3 ms", "10 ms"]),
  "05-02": choice(1, ["10 dB", "30 dB", "50 dB"]),
  "05-03": integer(2, 0, 10),
  "05-04": level,
  "05-05": choice(1, ["RF", "SQL"]),
  "05-09": enable, "05-10": enable, "05-11": enable, "05-12": enable,
  "05-13": integer(3, -20, 20, 1, "kHz"),
  "05-14": integer(2, 0, 30, 1, "min"),
  "05-15": enable,
  "05-16": choice(1, ["PAUSE", "TIME"]),
  "05-18": choice(1, ["RX", "TX", "TRX"]),
  "05-19": choice(1, ["OFF", "1 h", "2 h", "4 h", "6 h", "8 h", "10 h", "12 h"]),
  "05-20": choice(1, ["NORMAL", "CONTEST"]),
  "06-01": lowCut, "06-02": cutSlope, "06-03": highCut, "06-04": cutSlope,
  "06-05": micRear, "06-06": level, "06-07": ptt,
  "07-01": lowCut, "07-02": cutSlope, "07-03": highCut, "07-04": cutSlope,
  "07-05": level,
  "07-06": choice(1, ["OFF", "50M", "ON"]),
  "07-07": autoSideband,
  "07-08": choice(1, ["SEMI", "FULL"]),
  "07-09": delay,
  "07-10": choice(1, ["2 ms", "4 ms"], 1),
  "07-11": choice(1, ["FREQ", "PITCH"]),
  "07-12": choice(1, ["OFF", "DAKY", "RTS", "DTR"]),
  "07-13": choice(1, ["15 ms", "20 ms", "25 ms", "30 ms"]),
  "08-01": choice(1, ["PSK", "OTHERS"]),
  "08-02": choice(1, ["1000 Hz", "1500 Hz", "2000 Hz"]),
  "08-03": dataOffset, "08-04": dataOffset,
  "08-05": lowCut, "08-06": cutSlope, "08-07": highCut, "08-08": cutSlope,
  "08-09": micRear, "08-10": ptt, "08-11": level, "08-12": sideband,
  "09-01": micRear, "09-02": level, "09-03": ptt,
  "09-04": integer(4, 0, 1000, 10, "kHz"),
  "09-05": integer(4, 0, 4000, 10, "kHz"),
  "09-06": choice(1, ["Tn-Rn", "Tn-Riv", "Tiv-Rn", "Tiv-Riv"]),
  "10-01": lowCut, "10-02": cutSlope, "10-03": highCut, "10-04": cutSlope,
  "10-05": choice(1, ["SHIFT", "DTR", "RTS"]),
  "10-06": normalReverse, "10-07": normalReverse, "10-08": level,
  "10-09": choice(1, ["170 Hz", "200 Hz", "425 Hz", "850 Hz"]),
  "10-10": choice(1, ["1275 Hz", "2125 Hz"]),
  "10-11": sideband,
  "11-01": lowCut, "11-02": cutSlope, "11-03": highCut, "11-04": cutSlope,
  "11-05": micRear, "11-06": level, "11-07": autoSideband, "11-08": ptt,
  "11-09": choice(1, ["100–3000 Hz", "100–2900 Hz", "200–2800 Hz", "300–2700 Hz", "400–2600 Hz"]),
  "12-01": choice(1, ["NARROW", "MEDIUM", "WIDE"]),
  "12-02": integer(3, -40, 20, 1, "dB"),
  "12-03": integer(2, 1, 11),
  "12-04": choice(1, ["NARROW", "WIDE"]),
  "13-01": choice(1, ["OFF", "3 s", "5 s", "10 s"]),
  "13-02": choice(2, ["37.5 kHz", "75 kHz", "150 kHz", "375 kHz", "750 kHz"]),
  "14-01": choice(1, ["50 kHz", "100 kHz", "500 kHz"]),
  "14-02": fineStep, "14-03": coarseStep, "14-04": coarseStep, "14-05": fineStep,
  "14-06": choice(1, ["2.5 kHz", "5 kHz", "9 kHz", "10 kHz", "12.5 kHz", "25 kHz"]),
  "14-07": choice(1, ["5 kHz", "6.25 kHz", "10 kHz", "12.5 kHz", "15 kHz", "20 kHz", "25 kHz"]),
  "15-01": eqFreq1, "15-02": eqGain, "15-03": eqWidth,
  "15-04": eqFreq2, "15-05": eqGain, "15-06": eqWidth,
  "15-07": eqFreq3, "15-08": eqGain, "15-09": eqWidth,
  "15-10": eqFreq1, "15-11": eqGain, "15-12": eqWidth,
  "15-13": eqFreq2, "15-14": eqGain, "15-15": eqWidth,
  "15-16": eqFreq3, "15-17": eqGain, "15-18": eqWidth,
  "16-01": hfPower, "16-02": power([10, 40, 40]), "16-03": hfPower,
  "16-04": vhfPower, "16-05": power([20, 40, 40]), "16-06": vhfPower,
  "16-07": level, "16-08": level, "16-09": level, "16-10": level,
  "16-11": level, "16-12": level, "16-13": level, "16-14": level,
  "16-15": choice(1, ["OFF", "EXTERNAL", "ATAS", "LAMP"]),
  "16-16": choice(1, ["MIC", "DATA"]),
  "16-17": level, "16-18": delay, "16-19": level,
  "16-20": level, "16-21": delay, "16-22": level,
  "16-23": enable,
};

/** @type {Readonly<Record<string, MenuDefinition | undefined>>} */
export const menuValues = Object.freeze(Object.fromEntries(Object.entries(fields).map(([id, { digits, value }]) => [id,
  Object.freeze({
    read: Object.freeze({
      command: `EX${id.replace("-", "")};`,
      encoding: value.type === "integer" && value.min < 0 ? "ascii-signed-decimal" : "ascii-decimal",
      digits,
    }),
    value,
  }),
])));

/**
 * @param {string} id
 * @param {number} digits
 * @param {readonly string[]} options
 * @param {readonly string[]} [displayOptions]
 */
function modChoice(id, digits, options, displayOptions) {
  const value = displayOptions
    ? Object.freeze({ type: "enum", options: Object.freeze(options), displayOptions: Object.freeze(displayOptions) })
    : Object.freeze({ type: "enum", options: Object.freeze(options) });
  return Object.freeze({
    firstCode: 0,
    definition: Object.freeze({
      read: Object.freeze({
        command: `EX${id.replace("-", "")};`,
        encoding: "ascii-decimal",
        digits,
      }),
      value,
    }),
  });
}

/**
 * @param {string} id
 * @param {number} digits
 * @param {number} min
 * @param {number} max
 * @param {number} [step]
 * @param {string} [unit]
 * @param {Readonly<Record<string, number>>} [namedValues]
 */
function modInteger(id, digits, min, max, step = 1, unit = "", namedValues) {
  const value = namedValues
    ? Object.freeze({ type: "integer", min, max, step, unit, namedValues: Object.freeze(namedValues) })
    : Object.freeze({ type: "integer", min, max, step, unit });
  return Object.freeze({
    firstCode: 0,
    definition: Object.freeze({
      read: Object.freeze({
        command: `EX${id.replace("-", "")};`,
        encoding: min < 0 ? "ascii-signed-decimal" : "ascii-decimal",
        digits,
      }),
      value,
    }),
  });
}

// Mod-extended EX encodings verified against ft-891-patches and 891flash.
// Wire indices follow exact firmware EX handlers (note 14-03 keeps 0=10Hz, 1=100Hz for stock compat).
const modFieldSpecs = Object.freeze({
  "eco-dim": Object.freeze({
    "02-02": modInteger("02-02", 2, 0, 15),
    "02-03": modInteger("02-03", 2, 0, 15),
    "02-04": modInteger("02-04", 2, 0, 15),
  }),
  "smart-cw-bkin": Object.freeze({
    "07-09": modInteger("07-09", 4, 30, 3000, 10, "ms", {
      "AUTO 4d": 4,
      "AUTO 7d": 7,
      "AUTO 8d": 8,
      "AUTO 10d": 10,
      "AUTO 14d": 14,
      "AUTO 21d": 21,
    }),
  }),
  "smart-quick-dial": Object.freeze({
    "14-01": modChoice(
      "14-01",
      1,
      ["1 kHz", "5 kHz", "10 kHz", "50 kHz", "100 kHz", "500 kHz", "AUTO"],
      ["AUTO", "1 kHz", "5 kHz", "10 kHz", "50 kHz", "100 kHz", "500 kHz"],
    ),
  }),
  quickdial_fine: Object.freeze({
    "14-01": modChoice("14-01", 1, ["1 kHz", "5 kHz", "10 kHz", "50 kHz", "100 kHz", "500 kHz"]),
  }),
  "vfo-dial-steps": Object.freeze({
    "14-02": modChoice("14-02", 1, ["2 Hz", "5 Hz", "10 Hz", "50 Hz", "100 Hz", "10 Hz / 1 kHz"]),
    "14-03": modChoice(
      "14-03",
      1,
      ["10 Hz", "100 Hz", "50 Hz", "10 Hz / 1 kHz"],
      ["10 Hz", "50 Hz", "100 Hz", "10 Hz / 1 kHz"],
    ),
    "14-05": modChoice("14-05", 1, ["2 Hz", "5 Hz", "10 Hz", "50 Hz", "100 Hz", "10 Hz / 1 kHz"]),
  }),
});

// Dynamic Group 19 (Menu Bus) codecs projected from data/configuration/menu-bus-items.json.
const menuBusEntries = Object.create(null);
const menuBusItemMap = Object.create(null);
const menuBusDefMap = {};
const menuBusModSet = new Set();

for (const item of MENU_BUS_ITEMS) {
  menuBusItemMap[item.menu] = item;
  menuBusModSet.add(item.modId);
  if (item.readOnly || item.kind === "callback") continue;
  let entry = null;
  if ((item.kind === "enum" || item.kind === "bool") && Array.isArray(item.options) && item.options.length > 0) {
    entry = modChoice(item.menu, item.catWidth, item.options.map(opt => opt.label));
  } else if (item.kind === "int") {
    entry = modInteger(item.menu, item.catWidth, item.min, item.max, item.step ?? 1, item.unit ?? "");
  }
  if (entry) {
    menuBusEntries[item.menu] = Object.freeze({ ...entry, item });
    menuBusDefMap[item.menu] = entry.definition;
  }
}

export const MENU_BUS_MOD_IDS = Object.freeze([...menuBusModSet]);
export const menuBusValues = Object.freeze(menuBusDefMap);

/** @param {unknown} id */
export function menuBusItem(id) {
  return typeof id === "string" && Object.hasOwn(menuBusItemMap, id) ? menuBusItemMap[id] : undefined;
}

/** @param {unknown} id @returns {string | number | undefined} */
export function menuBusDefaultValue(id) {
  const item = menuBusItem(id);
  if (!item) return undefined;
  if (Array.isArray(item.options)) {
    const match = item.options.find(opt => opt.value === item.default);
    if (match) return match.label;
  }
  return item.default;
}

/** @param {Iterable<string> | null | undefined} modIds */
function modSet(modIds) {
  if (!modIds) return null;
  if (modIds instanceof Set) return modIds.size ? modIds : null;
  const set = new Set();
  for (const id of modIds) if (typeof id === "string" && id) set.add(id);
  return set.size ? set : null;
}

/** @param {unknown} id @param {Iterable<string> | null | undefined} [modIds] */
function resolvedEntry(id, modIds) {
  if (typeof id !== "string") return undefined;
  const mods = modSet(modIds);
  if (Object.hasOwn(menuBusEntries, id)) {
    const entry = menuBusEntries[id];
    return mods?.has(entry.item.modId) ? entry : undefined;
  }
  if (!Object.hasOwn(menuValues, id)) return undefined;
  if (mods) {
    if (id === "14-01") {
      if (mods.has("smart-quick-dial")) return modFieldSpecs["smart-quick-dial"]["14-01"];
      if (mods.has("quickdial_fine")) return modFieldSpecs.quickdial_fine["14-01"];
    }
    if (mods.has("eco-dim") && Object.hasOwn(modFieldSpecs["eco-dim"], id)) {
      return modFieldSpecs["eco-dim"][id];
    }
    if (mods.has("smart-cw-bkin") && Object.hasOwn(modFieldSpecs["smart-cw-bkin"], id)) {
      return modFieldSpecs["smart-cw-bkin"][id];
    }
    if (mods.has("vfo-dial-steps") && Object.hasOwn(modFieldSpecs["vfo-dial-steps"], id)) {
      return modFieldSpecs["vfo-dial-steps"][id];
    }
  }
  return { firstCode: fields[id].firstCode, definition: menuValues[id] };
}

/** @param {unknown} id @param {Iterable<string> | null | undefined} [modIds] @returns {MenuDefinition | undefined} */
export function menuDefinition(id, modIds) {
  return resolvedEntry(id, modIds)?.definition;
}

export const KNOWN_MENU_MOD_IDS = Object.freeze([
  ...new Set(["eco-dim", "smart-cw-bkin", "smart-quick-dial", "vfo-dial-steps", ...MENU_BUS_MOD_IDS]),
]);

/** @param {unknown} id @returns {MenuDefinition | undefined} */
export function storedMenuDefinition(id) {
  return menuDefinition(id, KNOWN_MENU_MOD_IDS);
}

/** @param {MenuValue | null | undefined} value @returns {readonly string[]} */
export function menuDisplayOptions(value) {
  if (value?.type !== "enum") return [];
  return value.displayOptions ?? value.options;
}

/** @param {unknown} id @param {unknown} value @param {Iterable<string> | null | undefined} [modIds] */
export function validMenuPresetValue(id, value, modIds) {
  const spec = menuDefinition(id, modIds)?.value;
  if (spec?.type === "enum") return typeof value === "string" && spec.options.includes(value);
  if (spec?.type !== "integer") return false;
  if (typeof value === "string") return Boolean(spec.namedValues && Object.hasOwn(spec.namedValues, value));
  return typeof value === "number" && Number.isInteger(value)
    && value >= spec.min && value <= spec.max
    && (spec.allowed ? spec.allowed.includes(value) : (value - spec.min) % spec.step === 0);
}

/** @param {unknown} id @param {unknown} value */
export function validStoredMenuPresetValue(id, value) {
  return validMenuPresetValue(id, value, KNOWN_MENU_MOD_IDS);
}

/**
 * Returns the friendly mod name required when `value` is valid in portable
 * presets (under known Open Firmware mods) but not supported by `modIds`.
 * Returns `null` when `value` is already supported by `modIds` or invalid.
 * @param {unknown} id @param {unknown} value @param {Iterable<string> | null | undefined} [modIds]
 * @returns {string | null}
 */
export function menuValueRequiredMod(id, value, modIds) {
  if (validMenuPresetValue(id, value, modIds)) return null;
  if (!validStoredMenuPresetValue(id, value)) return null;
  if (typeof id === "string" && Object.hasOwn(menuBusEntries, id)) {
    const item = menuBusEntries[id].item;
    return `${item.modId} (Menu ${item.menu} ${item.title})`;
  }
  if (id === "07-09") return "Smart CW Break-In Delay";
  if (id === "14-01") return value === "AUTO" ? "Smart Quick Dial" : "Smart Quick Dial (or Fine Quick Dial)";
  if (id === "14-02" || id === "14-03" || id === "14-05") return "VFO Dial Steps";
  if (id === "02-02" || id === "02-03" || id === "02-04") return "Eco Backlight Dimming";
  return "compatible Open Firmware";
}

/** @param {string} id @param {unknown} value @param {Iterable<string> | null | undefined} [modIds] */
export function formatMenuValue(id, value, modIds = KNOWN_MENU_MOD_IDS) {
  const spec = (menuDefinition(id, modIds) ?? storedMenuDefinition(id))?.value;
  const unit = spec?.type === "integer" && typeof value === "number" ? spec.unit : "";
  return unit ? `${value} ${unit}` : String(value);
}

/** @param {string} id @param {unknown} semanticValue @param {Iterable<string> | null | undefined} [modIds] @returns {string | null} */
export function encodeMenuSet(id, semanticValue, modIds) {
  const resolved = resolvedEntry(id, modIds);
  if (!resolved || !validMenuPresetValue(id, semanticValue, modIds)) return null;
  const { firstCode, definition: { read, value } } = resolved;
  const raw = typeof semanticValue === "string" && value.type === "enum" ? value.options.indexOf(semanticValue) + firstCode
    : typeof semanticValue === "string" && value.type === "integer" && value.namedValues && Object.hasOwn(value.namedValues, semanticValue)
      ? value.namedValues[semanticValue]
      : typeof semanticValue === "number" && value.type === "integer" ? (value.allowed?.indexOf(semanticValue) ?? semanticValue)
        : null;
  if (raw === null) return null;
  const signed = read.encoding === "ascii-signed-decimal";
  const sign = signed ? (raw < 0 ? "-" : "+") : "";
  const payload = sign + String(Math.abs(raw)).padStart(read.digits - sign.length, "0");
  return `${read.command.slice(0, -1)}${payload};`;
}

/** Decode one complete CAT answer without trimming, clamping or substituting defaults.
 * @param {string} id @param {string} reply @param {Iterable<string> | null | undefined} [modIds] @returns {string | number | null}
 */
export function decodeMenuReply(id, reply, modIds) {
  const resolved = resolvedEntry(id, modIds);
  if (!resolved || typeof reply !== "string") return null;
  const { firstCode, definition: { read, value } } = resolved;
  const prefix = read.command.slice(0, -1);
  if (reply.length !== prefix.length + read.digits + 1 || !reply.startsWith(prefix) || !reply.endsWith(";")) return null;
  const signed = read.encoding === "ascii-signed-decimal";
  const sign = signed ? reply[prefix.length] : "+";
  if (sign !== "+" && sign !== "-") return null;
  const digits = reply.slice(prefix.length + Number(signed), -1);
  if (/[^0-9]/.test(digits)) return null;
  const magnitude = Number(digits);
  const raw = sign === "-" && magnitude !== 0 ? -magnitude : magnitude;
  const namedMatch = value.type === "integer" && value.namedValues
    ? Object.entries(value.namedValues).find(([, code]) => code === raw)?.[0]
    : undefined;
  const semanticValue = value.type === "enum" ? value.options[raw - firstCode]
    : namedMatch !== undefined ? namedMatch
      : value.allowed ? value.allowed[raw] : raw;
  return validMenuPresetValue(id, semanticValue, modIds) ? semanticValue : null;
}

export const decodeMenuValue = decodeMenuReply;

// ── Menu Bus 1.1.0+ EX1900 accept-defaults bitmap (12 bytes = 96 bits for 19-01..19-96) ──
// Bit (slot = menuNum - 1): 1 = accept defaults (untouched or [CLAR]-reset), 0 = user-pinned.
export const MENU_BUS_DEFAULT_MASK_BYTES = 12;

/** Return 0-based slot index (0..95) for Menu "19-01".."19-96", or -1 otherwise.
 * @param {unknown} menu
 */
export function menuBusSlotIndex(menu) {
  if (typeof menu !== "string") return -1;
  const match = /^19-(0[1-9]|[1-8][0-9]|9[0-6])$/.exec(menu);
  return match ? Number(match[1]) - 1 : -1;
}

/** Parse one complete `EX1900<24 uppercase hex>;` reply into a 12-byte Uint8Array.
 * Returns `null` for `?;` or any malformed reply.
 * @param {unknown} reply
 * @returns {Uint8Array | null}
 */
export function parseMenuBusDefaultMask(reply) {
  if (typeof reply !== "string") return null;
  const match = /^EX1900([0-9A-F]{24});$/.exec(reply);
  if (!match) return null;
  const hex = match[1];
  const bytes = new Uint8Array(MENU_BUS_DEFAULT_MASK_BYTES);
  for (let i = 0; i < MENU_BUS_DEFAULT_MASK_BYTES; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** Check whether Menu 19-01..19-96 is still accepting defaults (bit = 1) or user-pinned (bit = 0).
 * Returns `null` if `mask` is invalid or `menu` is not in 19-01..19-96.
 * @param {Uint8Array | null | undefined} mask
 * @param {unknown} menu
 * @returns {boolean | null}
 */
export function isMenuBusAcceptingDefault(mask, menu) {
  if (!(mask instanceof Uint8Array) || mask.length !== MENU_BUS_DEFAULT_MASK_BYTES) return null;
  const slot = menuBusSlotIndex(menu);
  if (slot < 0) return null;
  return Boolean(mask[slot >> 3] & (1 << (slot & 7)));
}

/** Encode `EX1900R<NN>;` to reset slot `NN - 1`'s accept-defaults bit back to 1 without changing its value.
 * @param {unknown} menu
 * @returns {string | null}
 */
export function encodeMenuBusResetDefault(menu) {
  const slot = menuBusSlotIndex(menu);
  if (slot < 0) return null;
  return `EX1900R${String(slot + 1).padStart(2, "0")};`;
}
