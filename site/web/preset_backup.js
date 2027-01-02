import { verifyFramDump } from "./fram_backup.js";
import { registry } from "./preset_data.js";
import { serializePreset } from "./preset_file.js";
import { actions, destinations, keyOf, offered } from "./preset_model.js";

// MAIN 01-10: ft-891-patches ea7e5314 (menu-favorites, idle-multi,
// softkey-pages/fk-pages.s) and 891flash 977e5398 (patch-src/modekeys).
// Menu indices follow stock numbered rows (0..158). F-LIST IDs are NOT menu indices.
const menus = actions.filter(action => action.type === "menu" && !action.menuBus);
const functions = new Map(actions.filter(action => action.type === "function")
  .map(action => [registry.stock.functions[action.id], action]));
const mods = new Map([
  [0xa0, "page:MODS"], [0xa1, "tool:QTUNE"], [0xa2, "tool:SWEEP"], [0xa3, "tool:PROFL"], [0xa4, "tool:PLOT"], [0xa5, "tool:PWR"], [0xa6, "tool:ECO"], [0xa7, "tool:CWDEC"], [0xa8, "tool:MODE"], [0xa9, "tool:WSPR"], [0xaa, "tool:SMAT"], [0xab, "tool:EQ"],
]);
const modAction = code => actions.find(item => keyOf(item) === mods.get(code));
const tagged = code => code >= 0xc0 ? functions.get(code - 0xc0) : mods.has(code) ? modAction(code) : menus[code];
const backupAllowed = (bank, slot, action) =>
  offered(bank, action, false, slot) ||
  ((bank === "favorites" || bank === "multi") && (action.type === "page" || action.type === "tool"));
const blank = record => record.every(byte => byte === 0) || record.every(byte => byte === 0xff);
const keys = bank => destinations.filter(key => key.bank === bank);

// Return only independent candidates and operator notes, never the verifier's
// metadata or a view of the input. No marker identifies the installed layout.
export async function inspectBackup(bytes) {
  await verifyFramDump(bytes);
  const rows = [], notes = [];
  function add(key, action, source) {
    rows.push({ key, binding: { type: action.type, id: action.id }, source });
  }
  function marked(label, record, magic) {
    if (record[0] === magic) return true;
    notes.push(`${label} omitted: ${blank(record) ? "no saved record" : "damaged or unsupported record"}.`);
    return false;
  }

  // The owner validates each entire record, not just the requested slot.
  // Shift MULTI 0.5 writes magic 'S' (0x53); legacy 'M' (0x4d) + 0x84 migrates to tool:PWR.
  for (const [bank, offset, magics] of [["favorites", 0x5800, [0x46]], ["multi", 0x5804, [0x53, 0x4d]]]) {
    const group = keys(bank);
    const label = group[0].group;
    const record = bytes.subarray(offset, offset + 1 + group.length);
    if (!magics.includes(record[0])) {
      notes.push(`${label} omitted: ${blank(record) ? "no saved record" : "damaged or unsupported record"}.`);
      continue;
    }
    const legacyMulti = bank === "multi" && record[0] === 0x4d;
    const values = group.map(key => {
      const code = bytes[offset + 1 + key.bit];
      if (legacyMulti && key.slot === "SHIFT" && code === 0x84) return modAction(0xa5);
      return tagged(code);
    });
    if (values.every((action, i) => action && backupAllowed(bank, group[i].slot, action))) {
      group.forEach((key, i) => add(key, values[i], label));
    } else notes.push(`${label} omitted: invalid or prohibited shortcut in the set.`);
  }

  // C shares a word with the F-LIST cursor. Only the first three bytes
  // are assignments; they may also be a copy from another layout.
  if (bytes.subarray(0x16e, 0x171).every(code => code === 0)) {
    notes.push("Three TUNER keys are indistinguishable from empty stock bytes. Check before selecting them.");
  }
  for (const key of keys("plain")) {
    const action = functions.get(bytes[0x16e + key.bit]);
    if (action) add(key, action, "Shared stock keys");
    else notes.push(`${key.label} omitted: invalid F-LIST ID.`);
  }

  const pages = bytes.subarray(0x5807, 0x580f);
  const saved = marked("Page snapshots", pages, 0x50);
  const valid = saved && pages[1] <= 1 && pages.subarray(2).every(code => functions.has(code));
  if (saved && !valid) notes.push("Page snapshots omitted: invalid selector or F-LIST ID. Overrides are separate.");
  if (valid && keys("plain").some(key => pages[2 + 3 * pages[1] + key.bit] !== bytes[0x16e + key.bit])) {
    notes.push("The last selected page snapshot differs from the shared stock keys. Neither proves the live layout.");
  }
  for (const key of keys("pages")) {
    const offset = 0x5b80 + 4 * key.bit;
    const record = bytes.subarray(offset, offset + 4);
    if (blank(record)) {
      if (valid) add(key, functions.get(pages[2 + key.bit]), "Page snapshot");
      continue;
    }
    // Never expose the hidden function under a suspect override. K and M
    // records can be saved even before the first page switch.
    const [tag, slot, code, complement] = record;
    let action;
    if (slot === key.bit && (code ^ complement) === 0xff) {
      if (tag === 0x4b) action = menus[code];
      if (tag === 0x4d) action = actions.find(item => keyOf(item) === mods.get(code));
    }
    if (action) add(key, action, "Page override");
    else notes.push(`${key.label} omitted: damaged or unknown override.`);
  }

  if (marked("Per-mode keys", bytes.subarray(0x5600, 0x560e), 0x4d)) {
    for (const [label, group] of Map.groupBy(keys("modes"), key => key.group)) {
      const values = group.map(key => functions.get(bytes[0x5602 + key.bit]));
      if (values.every(Boolean)) group.forEach((key, i) => add(key, values[i], "Mode snapshot"));
      else notes.push(`${label} snapshot omitted: invalid F-LIST ID in the set.`);
    }
  }

  // Hybrid softkey-pages 2.0: 0x5ba0..0x5bef (20 B header+banks + 60 B overrides).
  const hybrid = bytes.subarray(0x5ba0, 0x5bb4);
  const hybridSaved = marked("Hybrid soft keys", hybrid, 0x48);
  const hybridValid = hybridSaved && hybrid[1] <= 1 && hybrid.subarray(2, 17).every(code => functions.has(code));
  if (hybridSaved && !hybridValid) notes.push("Hybrid soft keys omitted: invalid selector or F-LIST ID.");
  const hybridSlots = [...keys("modes"), ...keys("pages").slice(3)];
  for (let slot = 0; slot < hybridSlots.length; slot++) {
    const key = hybridSlots[slot];
    const record = bytes.subarray(0x5bb4 + 4 * slot, 0x5bb4 + 4 * slot + 4);
    if (blank(record)) {
      if (hybridValid) add(key, functions.get(hybrid[2 + slot]), "Hybrid soft keys");
      continue;
    }
    const [tag, recSlot, code, complement] = record;
    let action;
    if (recSlot === slot && (code ^ complement) === 0xff) {
      if (tag === 0x4b) action = menus[code];
      if (tag === 0x4d) action = actions.find(item => keyOf(item) === mods.get(code));
    }
    if (action) add(key, action, "Hybrid override");
    else notes.push(`${key.label} omitted: damaged or unknown hybrid override.`);
  }
  return { rows, notes };
}

export function sourceOwner(row) {
  if (row.source === "Hybrid soft keys" || row.source === "Hybrid override") return "hybrid";
  if (row.source === "Page snapshot" || row.source === "Page override") return "pages";
  if (row.source === "Mode snapshot") return "modes";
  if (row.source === "Shared stock keys") return "plain";
  return row.key.bank;
}

export function backupDraft(rows) {
  // Never mix records from two different A/B/C snapshot owners (e.g. 1.x pages + modekeys 1.0).
  // Hybrid 2.0 (0x5ba0..0x5bef) is one owner covering both modes (P1) and pages (P2).
  const owners = new Set(rows.filter(row => ["plain", "pages", "modes"].includes(row.key.bank)).map(sourceOwner));
  if (owners.size > 1) throw new Error("Choose only one A/B/C source: Hybrid soft keys, Two pages (1.x), Per-mode keys, or Shared stock keys.");
  const selected = new Map(rows.map(row => [row.key, row.binding]));
  const configuration = {};
  for (const key of destinations) {
    const binding = selected.get(key);
    if (binding) (configuration[key.bank] ??= {})[key.slot] = binding;
  }
  const draft = { protocolVersion: 1, radio: "FT-891", name: "My button layout", configuration };
  serializePreset(draft); // Same whole-document validation as Save and Export.
  return draft;
}
