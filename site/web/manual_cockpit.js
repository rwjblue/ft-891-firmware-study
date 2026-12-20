/**
 * Pure, DOM-free Preset-Aware Cockpit Personalization ("My Cockpit") model for
 * the FT-891 Holistic Operating Manual (/manual.html).
 *
 * Parses portable FT-891 v1/v2 preset JSONs via `preset_file.js` and builds
 * structured button-bank summaries, per-control personal overrides, and
 * formatted Menu value tables for both the web book and 1-page Go-Bag Card.
 *
 * Clean-room MIT implementation.
 */

import { menuSettings, readPreset } from "./preset_file.js";
import { menuRegistry } from "./preset_menu_registry.js";
import { buttonConfiguration, describe } from "./preset_model.js";

export const SAVED_PRESET_PREFIXES = Object.freeze({
  1: "ft891-button-preset-v1:",
  2: "ft891-portable-preset-v2:",
});

function formatAction(binding) {
  if (!binding) return null;
  const info = describe(binding);
  const [shortCode, ...rest] = info.label.split(" · ");
  if (binding.type === "menu") {
    return {
      type: "menu",
      id: binding.id,
      short: `Menu ${binding.id}`,
      label: info.label,
      full: `${binding.id} · ${info.label}`,
    };
  }
  return {
    type: binding.type,
    id: binding.id,
    short: shortCode.trim(),
    label: rest.join(" · ").trim() || info.label,
    full: info.label,
  };
}

function formatMenuValueDisplay(id, rawValue) {
  const entry = menuRegistry[id];
  if (entry?.value?.type === "integer" && entry.value.unit) {
    if (rawValue === 0 && entry.value.allowed?.[0] === 0) return "OFF";
    return `${rawValue} ${entry.value.unit}`;
  }
  return String(rawValue);
}

/**
 * Convert an already-validated v1/v2 preset object into the Operating Manual's
 * normalized Cockpit personalization model.
 */
export function buildCockpitModel(preset) {
  const buttons = buttonConfiguration(preset);
  const menusRaw = menuSettings(preset);

  const pickSlots = (bankObj, slotList) => {
    if (!bankObj) return null;
    const rows = slotList
      .filter((slot) => bankObj[slot])
      .map((slot) => ({ slot, action: formatAction(bankObj[slot]) }));
    return rows.length ? rows : null;
  };

  const modeGroups = [
    { id: "SSB", title: "SSB (Page 1)", slots: ["SSBA", "SSBB", "SSBC"] },
    { id: "CW", title: "CW (Page 1)", slots: ["CWA", "CWB", "CWC"] },
    { id: "DATA", title: "DATA / RTTY (Page 1)", slots: ["DATAA", "DATAB", "DATAC"] },
    { id: "FM", title: "FM / AM (Page 1)", slots: ["FMA", "FMB", "FMC"] },
  ]
    .map((g) => {
      const items = pickSlots(buttons.modes, g.slots);
      if (!items) return null;
      return {
        id: g.id,
        title: g.title,
        keys: items.map((it) => ({ key: it.slot.at(-1), action: it.action })),
      };
    })
    .filter(Boolean);

  const page1 = pickSlots(buttons.pages, ["P1A", "P1B", "P1C"]);
  const page2 = pickSlots(buttons.pages, ["P2A", "P2B", "P2C"]);
  const plain = pickSlots(buttons.plain, ["A", "B", "C"]);
  const favorites = pickSlots(buttons.favorites, ["A", "B", "C"]);
  const multi = pickSlots(buttons.multi, ["SHIFT", "NORMAL"]);

  const menus = Object.keys(menusRaw)
    .sort()
    .map((id) => {
      const entry = menuRegistry[id];
      const rawValue = menusRaw[id];
      return {
        id,
        label: entry?.label || id,
        category: entry?.category || "Menu",
        rawValue,
        displayValue: formatMenuValueDisplay(id, rawValue),
      };
    });

  // Per-control summary lines for Chapter 2 Control Reference cards
  const controlOverrides = { a: [], b: [], c: [], multi: [] };
  const addSoftOverride = (letter, context, action) => {
    controlOverrides[letter.toLowerCase()].push(`${context}: ${action.short} (${action.label})`);
  };
  for (const mg of modeGroups) {
    for (const k of mg.keys) addSoftOverride(k.key, mg.id, k.action);
  }
  if (page1) {
    for (const it of page1) addSoftOverride(it.slot.at(-1), "Page 1", it.action);
  }
  if (page2) {
    for (const it of page2) addSoftOverride(it.slot.at(-1), "Page 2", it.action);
  }
  if (plain) {
    for (const it of plain) addSoftOverride(it.slot, "Global", it.action);
  }
  if (favorites) {
    for (const it of favorites) addSoftOverride(it.slot, `[F]+${it.slot} Favorite`, it.action);
  }
  if (multi) {
    for (const it of multi) {
      const label = it.slot === "SHIFT" ? "[F] + turn MULTI" : "Plain MULTI";
      controlOverrides.multi.push(`${label}: ${it.action.short} (${it.action.label})`);
    }
  }

  const menuValueById = new Map(menus.map((m) => [m.id, m.displayValue]));
  const buttonCount = Object.values(buttons).reduce((sum, b) => sum + Object.keys(b || {}).length, 0);

  return {
    name: preset.name,
    protocolVersion: preset.protocolVersion,
    modeGroups,
    page1: page1 ? page1.map((it) => ({ key: it.slot.at(-1), action: it.action })) : null,
    page2: page2 ? page2.map((it) => ({ key: it.slot.at(-1), action: it.action })) : null,
    plain: plain ? plain.map((it) => ({ key: it.slot, action: it.action })) : null,
    favorites: favorites ? favorites.map((it) => ({ key: it.slot, action: it.action })) : null,
    multi: multi ? multi.map((it) => ({ key: it.slot, action: it.action })) : null,
    menus,
    menuValueById,
    controlOverrides,
    buttonCount,
    menuCount: menus.length,
  };
}

/**
 * Parse and validate a portable v1 or v2 FT-891 preset JSON from bytes or text.
 */
export function parseCockpitPreset(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const preset = readPreset(bytes, [1, 2]);
  return buildCockpitModel(preset);
}

/**
 * Safely discover valid saved FT-891 presets from browser localStorage (written
 * by /presets.html). Never throws if storage is blocked or contains corrupt data.
 */
export function listSavedBrowserPresets(storage) {
  if (!storage || typeof storage.getItem !== "function") return [];
  const results = [];
  let keys = [];
  try {
    keys = Object.keys(storage).sort();
  } catch {
    return [];
  }
  const prefixes = Object.values(SAVED_PRESET_PREFIXES);
  for (const key of keys) {
    if (!prefixes.some((p) => key.startsWith(p))) continue;
    try {
      const text = storage.getItem(key);
      if (!text || !text.isWellFormed()) continue;
      const cockpit = parseCockpitPreset(text);
      results.push({ key, name: cockpit.name, protocolVersion: cockpit.protocolVersion, cockpit });
    } catch {
      // Skip malformed/legacy browser entries cleanly.
    }
  }
  return results;
}
