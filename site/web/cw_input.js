/**
 * Pure DOM-free CW keyboard & USB MIDI keyer input helpers for the FT-891
 * browser simulator (HaliKey MIDI, HaliKey Pro, Vail Adapter, and Custom).
 *
 * Supports MoMIDI v0.1 Note On/Off semantics (any Note On velocity 1..127 is
 * pressed; Note Off or Note On velocity 0 is released; Polyphonic Aftertouch,
 * Control Change, Song Select, Realtime, and SysEx are safely ignored).
 *
 * Clean-room MIT implementation.
 */

export const CW_INPUT_STORAGE_KEY = "ft891_sim_cw_input_v1";

export const CW_MIDI_PRESETS = Object.freeze({
  "halikey-midi": Object.freeze({
    id: "halikey-midi",
    label: "HaliKey MIDI (MoMIDI)",
    notes: Object.freeze({ dit: 20, dah: 21, straight: 30, ptt: 31 }),
    channel: null,
    ignorePttInCw: true,
  }),
  "halikey-pro": Object.freeze({
    id: "halikey-pro",
    label: "HaliKey Pro (MoMIDI)",
    notes: Object.freeze({ dit: 20, dah: 21, straight: 30, ptt: 31 }),
    channel: null,
    ignorePttInCw: false,
  }),
  "vail-midi": Object.freeze({
    id: "vail-midi",
    label: "Vail Adapter (MIDI Ch 1)",
    notes: Object.freeze({ dit: 1, dah: 2, straight: 0, ptt: null }),
    channel: 1,
    ignorePttInCw: false,
  }),
  custom: Object.freeze({
    id: "custom",
    label: "Custom",
    notes: Object.freeze({ dit: 20, dah: 21, straight: 30, ptt: 31 }),
    channel: null,
    ignorePttInCw: false,
  }),
});

export const CW_MIDI_PRESET_IDS = Object.freeze(Object.keys(CW_MIDI_PRESETS));

export const DEFAULT_KEYER_SETTINGS = Object.freeze({
  preset: "halikey-midi",
  ctrlPaddles: false,
  swapPaddles: false,
  customNotes: Object.freeze({ dit: 20, dah: 21, straight: 30, ptt: 31 }),
  customChannel: null,
  customIgnorePttInCw: false,
  preferredPortName: "",
});

const VALID_SOURCES = new Set(["pointer", "keyboard", "midi"]);
const VALID_ROLES = new Set(["dit", "dah", "straight", "ptt"]);
const NOTE_ROLES = ["dit", "dah", "straight", "ptt"];

export function sanitizeMidiNote(value, fallback = null) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 0 && n <= 127 ? n : fallback;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 127) {
    return fallback;
  }
  return value;
}

export function sanitizeMidiChannel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === "any") return null;
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 1 && n <= 16 ? n : null;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 16) {
    return null;
  }
  return value;
}

export function assignCustomMidiNote(customNotes, role, rawNote) {
  const next = {};
  for (const r of NOTE_ROLES) {
    next[r] = sanitizeMidiNote(customNotes?.[r], null);
  }
  if (!VALID_ROLES.has(role)) {
    return { customNotes: next, displacedRoles: [] };
  }
  const parsed = sanitizeMidiNote(rawNote, next[role]);
  next[role] = parsed;
  const displacedRoles = [];
  if (parsed !== null) {
    for (const other of NOTE_ROLES) {
      if (other !== role && next[other] === parsed) {
        next[other] = null;
        displacedRoles.push(other);
      }
    }
  }
  return { customNotes: next, displacedRoles };
}

export function normalizeKeyerSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const preset = Object.prototype.hasOwnProperty.call(CW_MIDI_PRESETS, src.preset)
    ? src.preset
    : DEFAULT_KEYER_SETTINGS.preset;
  const rawNotes = src.customNotes && typeof src.customNotes === "object" ? src.customNotes : {};
  const customNotes = {};
  for (const role of NOTE_ROLES) {
    if (Object.prototype.hasOwnProperty.call(rawNotes, role)) {
      customNotes[role] = sanitizeMidiNote(rawNotes[role], DEFAULT_KEYER_SETTINGS.customNotes[role]);
    } else {
      customNotes[role] = DEFAULT_KEYER_SETTINGS.customNotes[role];
    }
  }
  return {
    preset,
    ctrlPaddles: Boolean(src.ctrlPaddles),
    swapPaddles: Boolean(src.swapPaddles),
    customNotes,
    customChannel: sanitizeMidiChannel(src.customChannel),
    customIgnorePttInCw: Boolean(src.customIgnorePttInCw),
    preferredPortName: typeof src.preferredPortName === "string" ? src.preferredPortName.slice(0, 128) : "",
  };
}

export function resolveEffectiveMidiConfig(settings) {
  const norm = normalizeKeyerSettings(settings);
  if (norm.preset === "custom") {
    return {
      preset: "custom",
      notes: { ...norm.customNotes },
      channel: norm.customChannel,
      ignorePttInCw: norm.customIgnorePttInCw,
      swapPaddles: norm.swapPaddles,
    };
  }
  const preset = CW_MIDI_PRESETS[norm.preset] || CW_MIDI_PRESETS["halikey-midi"];
  return {
    preset: preset.id,
    notes: { ...preset.notes },
    channel: preset.channel,
    ignorePttInCw: preset.ignorePttInCw,
    swapPaddles: norm.swapPaddles,
  };
}

export function suggestPresetForPortName(portName) {
  const name = String(portName || "");
  if (!name) return null;
  if (/halikey[\s_-]*pro/i.test(name)) return "halikey-pro";
  if (/halikey|ctr2/i.test(name)) return "halikey-midi";
  if (/vail/i.test(name)) return "vail-midi";
  return null;
}

export function shouldAutoSuggestPreset({ portName, preferredPortName, currentPreset }) {
  if (currentPreset === "custom") return false;
  const nextName = String(portName || "");
  if (!nextName) return false;
  const prevName = String(preferredPortName || "");
  if (prevName && nextName === prevName) return false;
  return suggestPresetForPortName(nextName) !== null;
}

export function parseMidiNoteEvent(data) {
  if (!data || typeof data.length !== "number" || data.length < 2) return null;
  const status = data[0] & 0xff;
  const msgType = status & 0xf0;
  if (msgType !== 0x80 && msgType !== 0x90) return null;
  const channel = (status & 0x0f) + 1;
  const note = data[1] & 0x7f;
  const velocity = data.length >= 3 ? data[2] & 0x7f : 0;
  const pressed = msgType === 0x90 && velocity > 0;
  return { channel, note, velocity, pressed };
}

export function parseMidiKeyMessage(data, config, context = {}) {
  const ev = parseMidiNoteEvent(data);
  if (!ev || !config || !config.notes) return null;

  const filterCh = sanitizeMidiChannel(config.channel);
  if (filterCh !== null && ev.channel !== filterCh) return null;

  let matchedRole = null;
  for (const role of NOTE_ROLES) {
    const mapped = sanitizeMidiNote(config.notes[role], null);
    if (mapped !== null && mapped === ev.note) {
      matchedRole = role;
      break;
    }
  }
  if (!matchedRole) return null;

  let role = matchedRole;
  if (config.swapPaddles && (role === "dit" || role === "dah")) {
    role = role === "dit" ? "dah" : "dit";
  }

  if (role === "ptt" && ev.pressed && config.ignorePttInCw && context.isCwMode) {
    return {
      role: "ptt",
      pressed: false,
      ignored: true,
      ignoredReason: "cw-mode-ptt",
      note: ev.note,
      channel: ev.channel,
      velocity: ev.velocity,
    };
  }

  return {
    role,
    pressed: ev.pressed,
    ignored: false,
    note: ev.note,
    channel: ev.channel,
    velocity: ev.velocity,
  };
}

export function createKeyerInputState() {
  const blank = () => ({ dit: false, dah: false, straight: false, ptt: false });
  const sources = {
    pointer: blank(),
    keyboard: blank(),
    midi: blank(),
  };

  function snapshot() {
    const ditActive = sources.pointer.dit || sources.keyboard.dit || sources.midi.dit;
    const dahActive = sources.pointer.dah || sources.keyboard.dah || sources.midi.dah;
    const straightActive = sources.pointer.straight || sources.keyboard.straight || sources.midi.straight;
    return {
      cwDot: ditActive || straightActive,
      cwDash: dahActive,
      midiPtt: sources.midi.ptt,
      ditActive,
      dahActive,
      straightActive,
      sources: {
        pointer: { ...sources.pointer },
        keyboard: { ...sources.keyboard },
        midi: { ...sources.midi },
      },
    };
  }

  function setSource(source, role, pressed) {
    if (!VALID_SOURCES.has(source) || !VALID_ROLES.has(role)) return snapshot();
    sources[source][role] = Boolean(pressed);
    return snapshot();
  }

  function clearSource(source) {
    if (!VALID_SOURCES.has(source)) return snapshot();
    sources[source] = blank();
    return snapshot();
  }

  function clearAll() {
    sources.pointer = blank();
    sources.keyboard = blank();
    sources.midi = blank();
    return snapshot();
  }

  return { setSource, clearSource, clearAll, snapshot };
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return typeof globalThis !== "undefined" ? globalThis.localStorage ?? null : null;
  } catch {
    return null;
  }
}

export function loadKeyerSettings(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function") {
    return normalizeKeyerSettings(null);
  }
  try {
    const raw = store.getItem(CW_INPUT_STORAGE_KEY);
    if (!raw) return normalizeKeyerSettings(null);
    return normalizeKeyerSettings(JSON.parse(raw));
  } catch {
    return normalizeKeyerSettings(null);
  }
}

export function saveKeyerSettings(storage, settings) {
  const normalized = normalizeKeyerSettings(settings);
  const store = resolveStorage(storage);
  if (!store || typeof store.setItem !== "function") return false;
  try {
    store.setItem(CW_INPUT_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}
