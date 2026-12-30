// Compile data/mods/<id>.toml files into site/web/mod_guides_data.js.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadCatalogModIds } from "./changelog.ts";
import { parseToml } from "./toml.ts";

const repo = resolve(import.meta.dirname, "..");
const defaultModsDir = join(repo, "data/mods");
const defaultCatalogJs = join(repo, "site/web/catalog.js");
const defaultOut = join(repo, "site/web/mod_guides_data.js");

const VALID_ACCENTS = new Set(["cyan", "amber", "emerald"]);
const VALID_MODES = new Set(["always-on", "controls", "setup-and-use", "pc-only"]);
const VALID_GROUPS = new Set([
  "Display & Metering",
  "Controls & Shortcuts",
  "Tuning & Filters",
  "Power & Battery",
  "CAT & PC",
  "Filters & Menus",
]);
const VALID_ZONES = new Set(["top-right", "meters", "banner", "filter", "softkeys", "usb"]);
const VALID_ACTIONS = new Set(["hold", "tap", "turn", "push-hold", "push-turn"]);
const VALID_CONTROLS = new Set([
  "qmb", "mv", "vm_write", "vm", "ab", "band", "fast", "pwr",
  "f", "a", "b", "c", "clar", "af", "multi", "vfo",
]);

const SCENE_STRING_KEYS = new Set([
  "topLeft", "topCenter", "topCenterAccent", "topRight", "topRightAccent", "freq", "freqAccent",
  "meterLabel", "meterAccent", "secondMeterLabel", "secondMeterAccent",
  "subLine", "subAccent", "banner", "bannerAccent", "softKeyAccent",
  "pageBadge", "clarTag",
]);
const SCENE_KEYS = new Set([
  ...SCENE_STRING_KEYS, "meterPercent", "meterAvgPercent", "meterPeakPercent", "secondMeterPercent", "softKeys", "selectedSoftKey", "spectrum", "eqBars", "swrSweep", "menuRows",
  "grid", "selectedCell", "sideBadge",
]);
const MENU_ROW_KEYS = new Set(["num", "label", "val", "selected", "accent"]);
const PREVIEW_KEYS = new Set(["caption", "patchedLabel", "stock", "patched"]);
const GUIDE_KEYS = new Set(["mode", "modeBadge", "group", "panel", "use", "setup", "tips"]);
const PANEL_KEYS = new Set(["lcdZone", "lcdLabel", "caption", "controls", "chord"]);
const CONTROL_KEYS = new Set(["id", "action", "label"]);
const STEP_KEYS = new Set(["keys", "text"]);
const TOP_KEYS = new Set(["preview", "guide"]);

type RecordObj = Record<string, unknown>;

function readText(path: string): string {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

function asTable(value: unknown, label: string): RecordObj {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: expected a TOML table`);
  }
  return value as RecordObj;
}

function checkKeys(obj: RecordObj, allowed: ReadonlySet<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new Error(`${label}: unexpected key '${key}'`);
  }
}

function asString(value: unknown, label: string, { allowEmpty = false } = {}): string {
  if (typeof value !== "string") throw new Error(`${label}: expected a string`);
  if (!allowEmpty && !value.trim()) throw new Error(`${label}: must be non-empty`);
  return value;
}

function asPercent(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error(`${label}: expected integer 0..100`);
  }
  return value / 100;
}

function compileScene(raw: unknown, label: string): RecordObj {
  const src = asTable(raw, label);
  checkKeys(src, SCENE_KEYS, label);
  const out: RecordObj = {};
  for (const key of Object.keys(src)) {
    const val = src[key];
    if (SCENE_STRING_KEYS.has(key)) {
      const s = asString(val, `${label}.${key}`, { allowEmpty: key === "topRight" });
      if (key.endsWith("Accent") && !VALID_ACCENTS.has(s)) {
        throw new Error(`${label}.${key}: unsupported accent '${s}'`);
      }
      out[key] = s;
    } else if (key === "meterPercent") {
      out.meterFrac = asPercent(val, `${label}.meterPercent`);
    } else if (key === "meterAvgPercent") {
      out.meterAvgFrac = asPercent(val, `${label}.meterAvgPercent`);
    } else if (key === "meterPeakPercent") {
      out.meterPeakFrac = asPercent(val, `${label}.meterPeakPercent`);
    } else if (key === "secondMeterPercent") {
      out.secondMeterFrac = asPercent(val, `${label}.secondMeterPercent`);
    } else if (key === "spectrum" || key === "eqBars" || key === "swrSweep") {
      if (typeof val !== "boolean") throw new Error(`${label}.${key}: expected boolean`);
      out[key] = val;
    } else if (key === "selectedSoftKey") {
      if (typeof val !== "number" || !Number.isInteger(val) || val < 0 || val > 2) {
        throw new Error(`${label}.selectedSoftKey: expected integer 0..2`);
      }
      if (!Array.isArray(src.softKeys) || typeof src.softKeys[val] !== "string" || !src.softKeys[val].trim()) {
        throw new Error(`${label}.selectedSoftKey: requires non-empty softKeys[${val}]`);
      }
      out.selectedSoftKey = val;
    } else if (key === "sideBadge") {
      if (!Array.isArray(val) || val.length < 1 || val.length > 2 ||
          !val.every(row => typeof row === "string" && /^[A-Z0-9+.]{2,3}$/.test(row))) {
        throw new Error(`${label}.sideBadge: expected one or two short status labels`);
      }
      out.sideBadge = val;
    } else if (key === "softKeys") {
      if (!Array.isArray(val) || val.length !== 3 || !val.every(item => typeof item === "string")) {
        throw new Error(`${label}.softKeys: expected array of 3 strings`);
      }
      out.softKeys = val;
    } else if (key === "grid" || key === "selectedCell") {
      const cells = src.grid;
      if (!Array.isArray(cells) || cells.length < 1 || cells.length > 4 ||
          !cells.every(cell => typeof cell === "string" && /^[A-Z0-9]{1,5}$/.test(cell)) ||
          new Set(cells).size !== cells.length || !cells.includes(src.selectedCell)) {
        throw new Error(`${label}.grid: expected 1–4 distinct labels and a matching selectedCell`);
      }
      out[key] = val;
    } else if (key === "menuRows") {
      if (!Array.isArray(val) || !val.length) {
        throw new Error(`${label}.menuRows: expected non-empty array of tables`);
      }
      out.menuRows = val.map((item, idx) => {
        const rowLabel = `${label}.menuRows[${idx}]`;
        const row = asTable(item, rowLabel);
        checkKeys(row, MENU_ROW_KEYS, rowLabel);
        const compiled: RecordObj = {
          num: asString(row.num, `${rowLabel}.num`),
          label: asString(row.label, `${rowLabel}.label`),
          val: asString(row.val, `${rowLabel}.val`),
        };
        if (row.selected !== undefined) {
          if (typeof row.selected !== "boolean") throw new Error(`${rowLabel}.selected: expected boolean`);
          compiled.selected = row.selected;
        }
        if (row.accent !== undefined) {
          const accent = asString(row.accent, `${rowLabel}.accent`);
          if (!VALID_ACCENTS.has(accent)) throw new Error(`${rowLabel}.accent: unsupported accent '${accent}'`);
          compiled.accent = accent;
        }
        return compiled;
      });
    }
  }
  if (out.spectrum && out.eqBars) {
    throw new Error(`${label}: cannot combine spectrum and eqBars`);
  }
  if ((out.spectrum || out.eqBars) && (out.meterLabel || out.secondMeterLabel || out.freq || out.banner)) {
    throw new Error(`${label}: cannot combine spectrum or eqBars with freq, banner, or meter bars`);
  }
  if (out.banner && out.freq && (out.meterLabel || out.secondMeterLabel)) {
    throw new Error(`${label}: cannot combine banner and freq with meter bars`);
  }
  return out;
}

function compilePreview(raw: unknown, label: string): RecordObj {
  const src = asTable(raw, label);
  checkKeys(src, PREVIEW_KEYS, label);
  const out: RecordObj = {
    caption: asString(src.caption, `${label}.caption`),
  };
  if (src.patchedLabel !== undefined) {
    out.patchedLabel = asString(src.patchedLabel, `${label}.patchedLabel`);
  }
  out.stock = compileScene(src.stock, `${label}.stock`);
  out.patched = compileScene(src.patched, `${label}.patched`);
  return out;
}

function compileSteps(raw: unknown, label: string): RecordObj[] {
  if (!Array.isArray(raw)) throw new Error(`${label}: expected an array of tables`);
  return raw.map((item, idx) => {
    const stepLabel = `${label}[${idx}]`;
    const step = asTable(item, stepLabel);
    checkKeys(step, STEP_KEYS, stepLabel);
    const out: RecordObj = {};
    if (step.keys !== undefined) out.keys = asString(step.keys, `${stepLabel}.keys`);
    out.text = asString(step.text, `${stepLabel}.text`);
    return out;
  });
}

function compilePanel(raw: unknown, label: string): RecordObj {
  const src = asTable(raw, label);
  checkKeys(src, PANEL_KEYS, label);
  const out: RecordObj = {};
  if (src.lcdZone !== undefined) {
    const zone = asString(src.lcdZone, `${label}.lcdZone`);
    if (!VALID_ZONES.has(zone)) throw new Error(`${label}.lcdZone: unsupported zone '${zone}'`);
    out.lcdZone = zone;
  }
  if (src.lcdLabel !== undefined) out.lcdLabel = asString(src.lcdLabel, `${label}.lcdLabel`);
  if (src.caption !== undefined) out.caption = asString(src.caption, `${label}.caption`);
  if (src.chord !== undefined) {
    if (
      !Array.isArray(src.chord) ||
      src.chord.length !== 2 ||
      !src.chord.every(p => typeof p === "string" && VALID_CONTROLS.has(p))
    ) {
      throw new Error(`${label}.chord: expected 2-element array of valid FP_CONTROLS IDs`);
    }
    out.chord = src.chord;
  }
  if (src.controls !== undefined) {
    if (!Array.isArray(src.controls)) throw new Error(`${label}.controls: expected array of tables`);
    out.controls = src.controls.map((item, idx) => {
      const cLabel = `${label}.controls[${idx}]`;
      const ctrl = asTable(item, cLabel);
      checkKeys(ctrl, CONTROL_KEYS, cLabel);
      const id = asString(ctrl.id, `${cLabel}.id`);
      if (!VALID_CONTROLS.has(id)) throw new Error(`${cLabel}.id: unknown control '${id}'`);
      const action = asString(ctrl.action, `${cLabel}.action`);
      if (!VALID_ACTIONS.has(action)) throw new Error(`${cLabel}.action: unsupported action '${action}'`);
      const compiled: RecordObj = { id, action };
      if (ctrl.label !== undefined) compiled.label = asString(ctrl.label, `${cLabel}.label`);
      return compiled;
    });
  } else {
    out.controls = [];
  }
  return out;
}

function compileGuide(raw: unknown, label: string): RecordObj {
  const src = asTable(raw, label);
  checkKeys(src, GUIDE_KEYS, label);
  const mode = asString(src.mode, `${label}.mode`);
  if (!VALID_MODES.has(mode)) throw new Error(`${label}.mode: unsupported mode '${mode}'`);
  const group = asString(src.group, `${label}.group`);
  if (!VALID_GROUPS.has(group)) throw new Error(`${label}.group: unsupported group '${group}'`);
  const out: RecordObj = {
    mode,
    modeBadge: asString(src.modeBadge, `${label}.modeBadge`),
    group,
  };
  if (src.panel !== undefined) out.panel = compilePanel(src.panel, `${label}.panel`);
  out.use = src.use !== undefined ? compileSteps(src.use, `${label}.use`) : [];
  if (src.setup !== undefined) out.setup = compileSteps(src.setup, `${label}.setup`);
  if (src.tips !== undefined) {
    if (!Array.isArray(src.tips) || !src.tips.every(t => typeof t === "string" && t.trim())) {
      throw new Error(`${label}.tips: expected array of non-empty strings`);
    }
    out.tips = src.tips;
  }
  return out;
}

export interface CompiledModGuides {
  previews: Record<string, RecordObj>;
  guides: Record<string, RecordObj>;
}

export function loadModGuides(modsDir = defaultModsDir, catalogJs = defaultCatalogJs): CompiledModGuides {
  if (!lstatSync(modsDir).isDirectory()) {
    throw new Error(`${modsDir}: expected a directory`);
  }
  const catalogIds = loadCatalogModIds(catalogJs);
  const found = new Map<string, string>();
  for (const entry of readdirSync(modsDir, { withFileTypes: true })) {
    const filePath = join(modsDir, entry.name);
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".toml")) {
      throw new Error(`${filePath}: expected regular <patch-id>.toml files only`);
    }
    const id = basename(entry.name, ".toml");
    if (!catalogIds.has(id)) {
      throw new Error(`${filePath}: unknown catalog mod id '${id}'`);
    }
    found.set(id, filePath);
  }
  const missing = [...catalogIds].filter(id => !found.has(id));
  if (missing.length) {
    throw new Error(`${modsDir}: missing mod guide TOML(s) for [${missing.join(", ")}]`);
  }

  const previews: Record<string, RecordObj> = {};
  const guides: Record<string, RecordObj> = {};
  for (const id of catalogIds) {
    const filePath = found.get(id)!;
    let parsed: RecordObj;
    try {
      parsed = parseToml(readText(filePath));
    } catch (error) {
      throw new Error(`${filePath}: ${error instanceof Error ? error.message : error}`);
    }
    checkKeys(parsed, TOP_KEYS, filePath);
    previews[id] = compilePreview(parsed.preview, `${filePath} [preview]`);
    guides[id] = compileGuide(parsed.guide, `${filePath} [guide]`);
  }
  return { previews, guides };
}

export function renderModGuidesModule(compiled: CompiledModGuides): string {
  return (
    "// Generated from data/mods/*.toml by tools/build-mod-guides.ts. Do not edit by hand.\n\n" +
    `export const MOD_PREVIEW_SPECS = Object.freeze(${JSON.stringify(compiled.previews, null, 2)});\n\n` +
    `export const MOD_GUIDES = Object.freeze(${JSON.stringify(compiled.guides, null, 2)});\n`
  );
}

const usage = `usage: build-mod-guides.ts [--mods-dir PATH] [--catalog-js PATH] [--out PATH] [--check]`;

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: false,
      options: {
        "mods-dir": { type: "string" },
        "catalog-js": { type: "string" },
        out: { type: "string" },
        check: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    if (positionals.length) throw new Error("unexpected positional arguments");
    if (values.help) {
      console.log(usage);
      process.exit(0);
    }
    const modsDir = values["mods-dir"] ? resolve(values["mods-dir"]) : defaultModsDir;
    const catalogJs = values["catalog-js"] ? resolve(values["catalog-js"]) : defaultCatalogJs;
    const outPath = values.out ? resolve(values.out) : defaultOut;
    const compiled = loadModGuides(modsDir, catalogJs);
    const rendered = renderModGuidesModule(compiled);
    if (values.check) {
      const current = readText(outPath);
      if (current !== rendered) {
        throw new Error(`${outPath} is out of date; run mise run build-mod-guides`);
      }
      console.log(`Verified ${Object.keys(compiled.guides).length} mod guides in ${outPath}`);
    } else {
      writeFileSync(outPath, rendered, "utf8");
      console.log(`Wrote ${Object.keys(compiled.guides).length} mod guides -> ${outPath}`);
    }
  } catch (error) {
    console.error(`${usage}\nbuild-mod-guides.ts: error: ${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
}
