// Project only public Menu Bus (Group 19 MODS) metadata from ft-891-patches
// and emit the browser data module site/web/menu_bus_data.js from the committed JSON.
import assert from "node:assert/strict";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseToml } from "./toml.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
export const MENU_BUS_ITEMS_JSON_PATH = join(REPO_ROOT, "data/configuration/menu-bus-items.json");
export const MENU_BUS_MODULE_PATH = join(REPO_ROOT, "site/web/menu_bus_data.js");

const VALID_KINDS = new Set(["bool", "enum", "int", "callback"]);
const MENU_RE = /^19-(0[1-9]|[1-8][0-9]|9[0-6])$/;
const PATH_RE = /^patches\/([a-z0-9-]+)\/patch\.toml$/;
const PRINTABLE_ASCII_RE = /^[ -~]+$/;

export interface MenuBusOption {
  value: number;
  label: string;
  description?: string;
}

export interface MenuBusItem {
  menu: string;
  slot: number;
  cat: string;
  catWidth: number;
  modId: string;
  path: string;
  title: string;
  kind: "bool" | "enum" | "int" | "callback";
  default: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  readOnly: boolean;
  vfoRefresh: boolean;
  summary: string;
  options?: MenuBusOption[];
}

export interface MenuBusItemsDocument {
  revision: string;
  items: MenuBusItem[];
}

export interface RawMenuBusDeclaration {
  path: string;
  menu: unknown;
  title: unknown;
  kind: unknown;
  default: unknown;
  min?: unknown;
  max?: unknown;
  step?: unknown;
  unit?: unknown;
  read_only?: unknown;
  readOnly?: unknown;
  vfo_refresh?: unknown;
  vfoRefresh?: unknown;
  summary: unknown;
  options?: unknown;
}

function assertByte(val: unknown, label: string): number {
  assert(typeof val === "number" && Number.isInteger(val) && val >= 0 && val <= 255, `${label} must be an integer 0..255`);
  return val;
}

function catDigitWidth(maxVal: number): number {
  if (maxVal <= 9) return 1;
  if (maxVal <= 99) return 2;
  return 3;
}

export function projectMenuBusItems({
  revision,
  items,
}: {
  revision: string;
  items: RawMenuBusDeclaration[];
}): MenuBusItemsDocument {
  assert.match(revision, /^[0-9a-f]{40}$/, "revision must be a 40-char lowercase git SHA");
  assert(Array.isArray(items), "items must be an array");

  const seenMenus = new Set<string>();
  const projected: MenuBusItem[] = [];

  for (const raw of items) {
    assert(typeof raw?.path === "string", "item missing path");
    const pathMatch = PATH_RE.exec(raw.path);
    assert(pathMatch, `invalid patch manifest path: ${raw.path}`);
    const modId = pathMatch[1];

    assert(typeof raw.menu === "string", `${raw.path}: menu must be a string`);
    const menuMatch = MENU_RE.exec(raw.menu);
    assert(menuMatch, `${raw.path}: menu must be "19-01".."19-96", got ${JSON.stringify(raw.menu)}`);
    const menuNum = Number(menuMatch[1]);
    const slot = menuNum - 1;
    assert(!seenMenus.has(raw.menu), `duplicate menu_items entry for ${raw.menu}`);
    seenMenus.add(raw.menu);

    assert(typeof raw.title === "string" && raw.title.length >= 1 && raw.title.length <= 15 && PRINTABLE_ASCII_RE.test(raw.title),
      `${raw.path} (${raw.menu}): title must be 1..15 printable ASCII chars`);
    assert(typeof raw.kind === "string" && VALID_KINDS.has(raw.kind),
      `${raw.path} (${raw.menu}): invalid kind ${JSON.stringify(raw.kind)}`);
    const kind = raw.kind as MenuBusItem["kind"];

    assert(typeof raw.summary === "string" && raw.summary.trim().length > 0,
      `${raw.path} (${raw.menu}): summary must be a non-empty string`);
    const summary = raw.summary.trim();

    const readOnly = Boolean(raw.read_only ?? raw.readOnly ?? false);
    const vfoRefresh = Boolean(raw.vfo_refresh ?? raw.vfoRefresh ?? false);

    let unit: string | undefined;
    if (raw.unit !== undefined) {
      assert(typeof raw.unit === "string" && raw.unit.trim().length > 0 && PRINTABLE_ASCII_RE.test(raw.unit),
        `${raw.path} (${raw.menu}): unit must be printable ASCII`);
      unit = raw.unit.trim();
    }

    let options: MenuBusOption[] | undefined;
    if (raw.options !== undefined) {
      assert(kind !== "int", `${raw.path} (${raw.menu}): int items cannot declare options`);
      assert(Array.isArray(raw.options) && raw.options.length > 0,
        `${raw.path} (${raw.menu}): options must be a non-empty array`);
      options = raw.options.map((opt, idx) => {
        assert(opt && typeof opt === "object", `${raw.path} (${raw.menu}): option[${idx}] must be an object`);
        const rec = opt as Record<string, unknown>;
        const value = assertByte(rec.value, `${raw.path} (${raw.menu}): option[${idx}].value`);
        assert(typeof rec.label === "string" && rec.label.length >= 1 && rec.label.length <= 10 && PRINTABLE_ASCII_RE.test(rec.label),
          `${raw.path} (${raw.menu}): option[${idx}].label must be 1..10 printable ASCII chars`);
        const entry: MenuBusOption = { value, label: rec.label };
        if (rec.description !== undefined) {
          assert(typeof rec.description === "string" && rec.description.trim().length > 0,
            `${raw.path} (${raw.menu}): option[${idx}].description must be non-empty`);
          entry.description = rec.description.trim();
        }
        return entry;
      });
    }

    let min: number;
    let max: number;
    let step: number;
    if (kind === "bool") {
      min = raw.min === undefined ? 0 : assertByte(raw.min, `${raw.path} (${raw.menu}): min`);
      max = raw.max === undefined ? 1 : assertByte(raw.max, `${raw.path} (${raw.menu}): max`);
      step = raw.step === undefined ? 1 : assertByte(raw.step, `${raw.path} (${raw.menu}): step`);
      assert(min === 0 && max === 1 && step === 1, `${raw.path} (${raw.menu}): bool must have min=0, max=1, step=1`);
      if (options) {
        assert(options.length === 2 && options[0].value === 0 && options[0].label === "OFF" && options[1].value === 1 && options[1].label === "ON",
          `${raw.path} (${raw.menu}): bool options must be 0=OFF, 1=ON`);
      } else {
        options = [
          { value: 0, label: "OFF" },
          { value: 1, label: "ON" },
        ];
      }
    } else if (kind === "enum") {
      assert(options && options.length >= 2, `${raw.path} (${raw.menu}): enum requires at least 2 options`);
      for (let i = 0; i < options.length; i++) {
        assert.equal(options[i].value, i, `${raw.path} (${raw.menu}): enum option values must be contiguous 0..N-1`);
      }
      min = raw.min === undefined ? 0 : assertByte(raw.min, `${raw.path} (${raw.menu}): min`);
      max = raw.max === undefined ? options.length - 1 : assertByte(raw.max, `${raw.path} (${raw.menu}): max`);
      step = raw.step === undefined ? 1 : assertByte(raw.step, `${raw.path} (${raw.menu}): step`);
      assert(min === 0 && max === options.length - 1 && step === 1,
        `${raw.path} (${raw.menu}): enum range must match 0..${options.length - 1} step 1`);
    } else {
      assert(raw.min !== undefined && raw.max !== undefined, `${raw.path} (${raw.menu}): ${kind} requires min and max`);
      min = assertByte(raw.min, `${raw.path} (${raw.menu}): min`);
      max = assertByte(raw.max, `${raw.path} (${raw.menu}): max`);
      step = raw.step === undefined ? 1 : assertByte(raw.step, `${raw.path} (${raw.menu}): step`);
      assert(min <= max && step >= 1, `${raw.path} (${raw.menu}): require min <= max and step >= 1`);
    }

    const defVal = assertByte(raw.default, `${raw.path} (${raw.menu}): default`);
    assert(defVal >= min && defVal <= max, `${raw.path} (${raw.menu}): default ${defVal} outside ${min}..${max}`);

    const entry: MenuBusItem = {
      menu: raw.menu,
      slot,
      cat: `EX19${menuMatch[1]}`,
      catWidth: catDigitWidth(max),
      modId,
      path: raw.path,
      title: raw.title,
      kind,
      default: defVal,
      min,
      max,
      step,
      ...(unit ? { unit } : {}),
      readOnly,
      vfoRefresh,
      summary,
      ...(options ? { options } : {}),
    };
    projected.push(entry);
  }

  projected.sort((a, b) => a.slot - b.slot);
  return { revision, items: projected };
}

export function extractMenuBusItemsFromPatches(root: string, revision: string): MenuBusItemsDocument {
  const items: RawMenuBusDeclaration[] = [];
  for (const path of globSync("patches/*/patch.toml", { cwd: root }).sort()) {
    const parsed = parseToml(readFileSync(join(root, path), "utf8")) as Record<string, unknown>;
    const rawItems = parsed.menu_items;
    if (rawItems === undefined) continue;
    assert(Array.isArray(rawItems), `Expected [[menu_items]] array in ${path}`);
    for (const entry of rawItems) {
      assert(entry && typeof entry === "object", `Invalid [[menu_items]] entry in ${path}`);
      items.push({ ...(entry as Record<string, unknown>), path } as RawMenuBusDeclaration);
    }
  }
  return projectMenuBusItems({ revision, items });
}

export function loadMenuBusItems(jsonPath = MENU_BUS_ITEMS_JSON_PATH): MenuBusItemsDocument {
  const raw = JSON.parse(readFileSync(jsonPath, "utf8")) as { revision: string; items: RawMenuBusDeclaration[] };
  return projectMenuBusItems({ revision: raw.revision, items: raw.items });
}

export function renderMenuBusDataModule(doc: MenuBusItemsDocument = loadMenuBusItems()): string {
  const validated = projectMenuBusItems({ revision: doc.revision, items: doc.items });
  return `// Generated from data/configuration/menu-bus-items.json by tools/menu-bus-items.ts. Do not edit.
export const MENU_BUS_REVISION = ${JSON.stringify(validated.revision)};

export const MENU_BUS_ITEMS = Object.freeze(${JSON.stringify(validated.items, null, 2)});

export function formatMenuBusDefault(item) {
  if (!item) return "";
  if (Array.isArray(item.options)) {
    const match = item.options.find((opt) => opt.value === item.default);
    if (match) return match.label;
  }
  return item.unit ? \`\${item.default} \${item.unit}\` : String(item.default);
}

export function formatMenuBusValue(item) {
  if (!item) return "—";
  const defLabel = formatMenuBusDefault(item);
  const ro = item.readOnly ? " · read-only" : "";
  if (Array.isArray(item.options) && item.options.length > 0) {
    const labels = item.options.map((opt) => opt.label).join(" / ");
    return \`\${labels} (default \${defLabel}\${ro})\`;
  }
  const unit = item.unit ? \` \${item.unit}\` : "";
  const step = item.step && item.step !== 1 ? \`, step \${item.step}\${unit}\` : "";
  return \`\${item.min}–\${item.max}\${unit}\${step} (default \${defLabel}\${ro})\`;
}

export function formatMenuBusCatSyntax(item) {
  if (!item) return "";
  const pad = (v) => String(v).padStart(item.catWidth, "0");
  if (item.readOnly) {
    return \`\${item.cat}; (read-only)\`;
  }
  return \`\${item.cat}; / \${item.cat}\${pad(item.min)};–\${item.cat}\${pad(item.max)};\`;
}

export function activeMenuBusItems(modIds, { items = MENU_BUS_ITEMS, menuBusEnabled = false } = {}) {
  if (!menuBusEnabled || !Array.isArray(items) || items.length === 0) return [];
  const active = new Set(Array.isArray(modIds) ? modIds : []);
  return items.filter((item) => active.has(item.modId));
}
`;
}

export function writeMenuBusDataModule(outPath = MENU_BUS_MODULE_PATH, doc?: MenuBusItemsDocument): string {
  const rendered = renderMenuBusDataModule(doc);
  writeFileSync(outPath, rendered, "utf8");
  return rendered;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      "from-patches": { type: "string" },
      rev: { type: "string" },
      "emit-module": { type: "boolean" },
      write: { type: "boolean" },
      check: { type: "boolean" },
    },
  });

  if (values["emit-module"]) {
    const rendered = renderMenuBusDataModule();
    if (values.check) {
      const current = readFileSync(MENU_BUS_MODULE_PATH, "utf8");
      assert.equal(current, rendered, "site/web/menu_bus_data.js is out of date; run node tools/menu-bus-items.ts --emit-module");
    } else {
      writeFileSync(MENU_BUS_MODULE_PATH, rendered, "utf8");
    }
  } else if (values["from-patches"]) {
    assert(values.rev, "--rev <40-char-sha> is required with --from-patches");
    const doc = extractMenuBusItemsFromPatches(resolve(values["from-patches"]), values.rev);
    const jsonText = JSON.stringify(doc, null, 2) + "\n";
    if (values.check) {
      const current = readFileSync(MENU_BUS_ITEMS_JSON_PATH, "utf8");
      assert.equal(current, jsonText, "data/configuration/menu-bus-items.json is out of date");
    } else if (values.write) {
      writeFileSync(MENU_BUS_ITEMS_JSON_PATH, jsonText, "utf8");
    } else {
      process.stdout.write(jsonText);
    }
  } else {
    throw new Error(
      "Usage: node tools/menu-bus-items.ts --from-patches <dir> --rev <sha> [--write|--check] | --emit-module [--check]"
    );
  }
}
