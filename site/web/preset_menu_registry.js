import { actions } from "./preset_model.js";
import { actionInfo, actionSearchTags } from "./preset_search.js";

/**
 * @typedef {{ type: "enum", options: readonly string[] } |
 *   { type: "integer", unit: "W", min: number, max: number, step: number, variantMaxima: readonly number[] }} MenuValue
 * @typedef {{ command: string, encoding: "ascii-decimal", digits: number }} MenuRead
 * @typedef {{ level: "stock-binary" | "cpu" | "manual", source: string }} MenuEvidence
 * @typedef {{ id: string, label: string, category: string, description: string, tags: readonly string[],
 *   note: string | null, evidence: readonly MenuEvidence[] } & (
 *   { status: "read-candidate", read: MenuRead, value: MenuValue } |
 *   { status: "unknown" | "unsupported" | "protected" | "destructive", read: null, value: null })} MenuEntry
 */

const fixture = "sim/script/examples/stock_preset_menu_reads.sim.toml";
const itemStudy = "docs/studies/menu-items.md";
const modeCoverage = "sim/tests/verify_mode_selection.py";
const evidence = (level, source) => Object.freeze({ level, source });
const sideband = Object.freeze({ type: "enum", options: Object.freeze(["USB", "LSB", "AUTO"]) });

// Only rows whose exact EX Read frame was observed on stock MAIN 01-10.
const verifiedReads = {
  "04-01": {
    digits: 1,
    value: Object.freeze({
      type: "enum", options: Object.freeze(["OFF", "BUG", "ELEKEY-A", "ELEKEY-B", "ELEKEY-Y", "ACS"]),
    }),
    evidence: [evidence("stock-binary", "data/map/MAIN-01-10/rom-core-ui.tsv"), evidence("cpu", itemStudy)],
  },
  "07-07": {
    digits: 1, value: sideband,
    note: "AUTO selects CW-U at 10 MHz and above, otherwise CW-L.",
    evidence: [evidence("stock-binary", "data/map/MAIN-01-10/synth-math.tsv"), evidence("cpu", modeCoverage)],
  },
  "11-07": {
    digits: 1, value: sideband,
    note: "AUTO selects USB from 5 MHz up to (not including) 5.5 MHz and at 10 MHz and above, otherwise LSB.",
    evidence: [evidence("stock-binary", "data/map/MAIN-01-10/synth-math.tsv"), evidence("cpu", modeCoverage)],
  },
  "16-03": {
    digits: 3,
    value: Object.freeze({
      type: "integer", unit: "W", min: 5, max: 100, step: 1, variantMaxima: Object.freeze([10, 50, 100]),
    }),
    note: "Stored HF CW/FM/RTTY/data setting, not active, tuner-limited or measured power. The maximum depends on the radio variant.",
    evidence: [evidence("stock-binary", "data/map/MAIN-01-10/ram-high.tsv"), evidence("cpu", itemStudy)],
  },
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

/** @type {Record<string, MenuEntry | undefined>} */
const rows = Object.create(null);
for (const action of actions) {
  if (action.type !== "menu") continue;
  const { id, label } = action;
  const verified = verifiedReads[id];
  const blocked = excluded[id];
  rows[id] = Object.freeze({
    id, label, ...actionInfo(action), tags: Object.freeze(actionSearchTags(action)),
    status: verified ? "read-candidate" : blocked?.status ?? "unknown",
    read: verified ? Object.freeze({ command: `EX${id.replace("-", "")};`, encoding: "ascii-decimal", digits: verified.digits }) : null,
    value: verified?.value ?? null,
    note: verified?.note ?? blocked?.note ?? null,
    evidence: Object.freeze(verified ? [...verified.evidence, evidence("cpu", fixture)] : [...(blocked?.evidence ?? [])]),
  });
}

export const menuRegistry = Object.freeze(rows);

/** @param {string} id @param {unknown} value */
export function validMenuPresetValue(id, value) {
  const row = menuRegistry[id];
  if (row?.status !== "read-candidate") return false;
  const spec = row.value;
  if (spec?.type === "enum") return typeof value === "string" && spec.options.includes(value);
  return spec?.type === "integer" && typeof value === "number" && Number.isInteger(value)
    && value >= spec.min && value <= spec.max && (value - spec.min) % spec.step === 0;
}

/**
 * Decode one complete CAT reply; null means no vetted value, never a default.
 * @param {string} id
 * @param {string} reply
 * @returns {string | number | null}
 */
export function decodeMenuReply(id, reply) {
  if (typeof id !== "string" || typeof reply !== "string") return null;
  const entry = menuRegistry[id];
  if (!entry?.read) return null;
  const { read, value } = entry;
  const prefix = read.command.slice(0, -1);
  if (reply.length !== prefix.length + read.digits + 1 || !reply.startsWith(prefix) || !reply.endsWith(";")) return null;
  const payload = reply.slice(prefix.length, -1);
  if (/[^0-9]/.test(payload)) return null;
  const raw = Number(payload);
  if (value.type === "enum") return value.options[raw] ?? null;
  return raw >= value.min && raw <= value.max && (raw - value.min) % value.step === 0 ? raw : null;
}
