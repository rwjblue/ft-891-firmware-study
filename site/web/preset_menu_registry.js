import { formatMenuBusDefault } from "./menu_bus_data.js";
import { menuBusItem, menuBusValues, menuDefinition, menuValues } from "./preset_menu_values.js";
import { actions } from "./preset_model.js";
import { actionInfo, actionSearchTags } from "./preset_search.js";

export {
  KNOWN_MENU_MOD_IDS,
  MENU_BUS_DEFAULT_MASK_BYTES,
  MENU_BUS_MOD_IDS,
  decodeMenuReply,
  decodeMenuValue,
  encodeMenuBusResetDefault,
  encodeMenuSet,
  formatMenuValue,
  isMenuBusAcceptingDefault,
  menuBusDefaultValue,
  menuBusItem,
  menuBusSlotIndex,
  menuBusValues,
  menuDefinition,
  menuDisplayOptions,
  menuValueRequiredMod,
  parseMenuBusDefaultMask,
  storedMenuDefinition,
  validMenuPresetValue,
  validStoredMenuPresetValue,
} from "./preset_menu_values.js";

/**
 * @typedef {import("./preset_menu_values.js").MenuDefinition} MenuDefinition
 * @typedef {{ level: "stock-binary" | "cpu" | "manual", source: string }} MenuEvidence
 * @typedef {{ id: string, label: string, category: string, description: string, tags: readonly string[],
 *   note: string | null, evidence: readonly MenuEvidence[] } & (
 *   ({ status: "read-candidate" } & MenuDefinition) |
 *   { status: "unknown" | "unsupported" | "protected" | "destructive", read: null, value: null })} MenuEntry
 */

const fixture = "sim/script/examples/stock_preset_menu_reads.sim.toml";
const itemStudy = "docs/studies/menu-items.md";
const modeCoverage = "sim/tests/verify-mode-selection.ts";
/** @param {MenuEvidence["level"]} level @param {string} source */
const evidence = (level, source) => Object.freeze({ level, source });
const catalogEvidence = [
  evidence("manual", "docs/sources.md"),
  evidence("stock-binary", "docs/studies/preset-menu-reads.md"),
];
const existingCpuEvidence = {
  "04-01": itemStudy, "07-07": modeCoverage, "11-07": modeCoverage, "16-03": itemStudy,
};

const powerNote = "This is a stored setting, not active, tuner-limited or measured power. The maximum depends on the radio variant.";
const notes = {
  "02-05": "Controls the peak-hold tick on the live RX/TX meter bar (separate from Menu 19-09 TX SMETER HOLD, which shows a pre-TX peak S-meter reminder badge while transmitting).",
  "04-01": "Changing the keyer type clears its iambic state; the value does not tell you whether the keyer is enabled.",
  "04-04": "0 turns the beacon timer off. After 240 s, settings advance in 30 s steps.",
  "05-14": "0 turns the transmit timeout off.",
  "07-07": "AUTO selects CW-U at 10 MHz and above, otherwise CW-L.",
  "08-02": "Applies when Data mode is set to PSK.",
  "08-03": "Applies when Data mode is set to OTHERS.",
  "08-04": "Applies when Data mode is set to OTHERS.",
  "11-07": "AUTO selects USB from 5 MHz up to (not including) 5.5 MHz and at 10 MHz and above, otherwise LSB.",
  "13-01": "Changing this setting restarts the scope's automatic sweep timer.",
  "16-01": powerNote, "16-02": powerNote, "16-03": powerNote,
  "16-04": powerNote, "16-05": powerNote, "16-06": powerNote,
  "16-15": "Select the setting for the connected accessory. Changing it can clear the previous external tuner state.",
  "16-23": "Enables or disables access to the emergency channel.",
};

const catSetup = {
  status: "protected", note: "CAT transport setup is not part of a menu preset.",
  evidence: [evidence("stock-binary", "docs/cat.md"), evidence("stock-binary", "data/map/MAIN-01-10/ram-high.tsv")],
};
const versionInfo = {
  status: "unsupported", note: "Firmware identification is not a menu setting to capture.",
  evidence: [evidence("manual", "docs/sources.md")],
};
const excluded = {
  "05-06": catSetup, "05-07": catSetup, "05-08": catSetup,
  "05-17": {
    status: "protected", note: "Frequency reference calibration is not part of a menu preset.",
    evidence: [evidence("stock-binary", "data/map/MAIN-01-10/ram-high.tsv")],
  },
  "17-01": {
    status: "destructive", note: "Reset is an action that can erase saved settings or memories, not a setting.",
    evidence: [evidence("manual", "docs/recovery.md")],
  },
  "18-01": versionInfo, "18-02": versionInfo, "18-03": versionInfo,
};

/** @param {MenuDefinition["value"] | undefined} value */
function indexedFrequencyNote(value) {
  if (value?.type !== "integer" || value.unit !== "Hz" || !value.allowed) return null;
  return `0 turns this setting off. Otherwise use ${value.allowed[1]}–${value.max} Hz in ${value.step} Hz steps.`;
}

/** @type {Record<string, MenuEntry | undefined>} */
const rows = Object.create(null);
for (const action of actions) {
  if (action.type !== "menu") continue;
  const { id, label } = action;
  const busItem = menuBusItem(id);
  if (busItem) {
    const definition = menuBusValues[id];
    const defaultText = formatMenuBusDefault(busItem);
    const baseBusNote = busItem.readOnly
      ? `Read-only Group 19 MODS item (${busItem.modId}).`
      : `Requires ${busItem.modId} with Menu Bus (Group 19 MODS). Default: ${defaultText}.`;
    const busNote = id === "19-09"
      ? `${baseBusNote} TX-only reminder badge shown while transmitting; separate from stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar.`
      : baseBusNote;
    rows[id] = Object.freeze({
      id, label, ...actionInfo(action), tags: Object.freeze(actionSearchTags(action)),
      menuBus: true,
      modId: busItem.modId,
      ...(definition ? { status: "read-candidate", ...definition }
        : { status: "unsupported", read: null, value: null }),
      note: busNote,
      evidence: Object.freeze([evidence("stock-binary", "data/configuration/menu-bus-items.json")]),
    });
    continue;
  }
  const definition = menuValues[id];
  const blocked = excluded[id];
  const cpu = existingCpuEvidence[id];
  const sources = definition ? [...catalogEvidence] : [...(blocked?.evidence ?? [])];
  if (cpu) sources.push(evidence("cpu", cpu), evidence("cpu", fixture));
  rows[id] = Object.freeze({
    id, label, ...actionInfo(action), tags: Object.freeze(actionSearchTags(action)),
    ...(definition ? { status: "read-candidate", ...definition }
      : { status: blocked?.status ?? "unknown", read: null, value: null }),
    note: notes[id] ?? blocked?.note ?? indexedFrequencyNote(definition?.value),
    evidence: Object.freeze(sources),
  });
}

export const menuRegistry = Object.freeze(rows);

/** @param {string} id @param {Iterable<string> | null | undefined} [modIds] @returns {MenuEntry | undefined} */
export function menuEntryFor(id, modIds) {
  const base = menuRegistry[id];
  if (!base || base.status !== "read-candidate") return base;
  if (base.menuBus) {
    if (modIds == null) return base;
    const active = modIds instanceof Set ? modIds : new Set(modIds);
    return active.has(base.modId) ? base : undefined;
  }
  const def = menuDefinition(id, modIds);
  if (!def || def === menuValues[id]) return base;
  return Object.freeze({ ...base, ...def });
}

/** Return menuRegistry entries available for a given installed mod set (or all entries offline when `modIds == null`).
 * @param {Iterable<string> | null | undefined} [modIds]
 * @returns {readonly MenuEntry[]}
 */
export function menuEntriesForMods(modIds) {
  const entries = Object.values(menuRegistry);
  if (modIds == null) return entries;
  const active = modIds instanceof Set ? modIds : new Set(modIds);
  return entries.filter(row => !row.menuBus || active.has(row.modId));
}
