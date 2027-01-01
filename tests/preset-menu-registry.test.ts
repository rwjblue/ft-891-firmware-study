import assert from "node:assert/strict";
import { test } from "node:test";

import { menuValues } from "../site/web/preset_menu_values.js";

const { menuRegistry, menuEntryFor, menuEntriesForMods, decodeMenuReply, encodeMenuSet, validMenuPresetValue } =
  await import(new URL("../site/.check/preset_menu_registry.js", import.meta.url).href);
const stagedCodecs: typeof import("../site/web/preset_menu_values.js") =
  await import(new URL("../site/.check/preset_menu_values.js", import.meta.url).href);
const { MENU_BUS_ITEMS } = await import(new URL("../site/.check/menu_bus_data.js", import.meta.url).href);
const { actions } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);
const { actionInfo, actionSearchTags } = await import(new URL("../site/.check/preset_search.js", import.meta.url).href);

test("preset menu registry covers the 159 stock and Group 19 MODS actions with search metadata", () => {
  const menus = actions.filter(({ type }: { type: string }) => type === "menu");
  const ids = Object.keys(menuRegistry);
  assert.equal(ids.length, 159 + MENU_BUS_ITEMS.length);
  assert.equal(ids[0], "01-01");
  assert.equal(ids[158], "18-03");
  assert.equal(ids.at(-1), MENU_BUS_ITEMS.at(-1).menu);
  assert.deepEqual(ids, menus.map(({ id }: { id: string }) => id));
  for (const action of menus) {
    const { id, label, category, description, tags } = menuRegistry[action.id];
    assert.match(id, /^\d{2}-\d{2}$/);
    assert.equal(id, action.id);
    assert.equal(label, action.label);
    assert.deepEqual({ category, description }, actionInfo(action));
    assert.deepEqual(tags, actionSearchTags(action));
  }
  assert.ok(menuRegistry["16-03"].tags.includes("watts"));
  assert.equal(menuRegistry["19-05"].modId, "band-key");
  assert.equal(menuRegistry["19-05"].menuBus, true);
  assert.match(menuRegistry["19-09"].label, /TX SMETER HOLD/);
  assert.match(menuRegistry["19-09"].note, /TX-only.*02-05 PEAK HOLD/);
  assert.match(menuRegistry["02-05"].note, /live RX\/TX meter bar.*19-09 TX SMETER HOLD/);
  assert.match(menuRegistry["19-16"].label, /DNR TYPE/);
  assert.equal(menuRegistry["19-16"].modId, "spectral-dnr");
  assert.equal(menuEntryFor("19-05", []), undefined);
  assert.equal(menuEntryFor("19-05", ["band-key"])?.id, "19-05");
  assert.equal(menuEntriesForMods([]).length, 159);
  assert.equal(menuEntriesForMods(["band-key"]).length, 160);
  assert.equal(menuEntriesForMods(null).length, 159 + MENU_BUS_ITEMS.length);
  assert.equal(menuRegistry.constructor, undefined);
});

test("preset menu registry reuses the 151 codec definitions and preserves the eight exclusions", () => {
  const existingCpuReads = ["04-01", "07-07", "11-07", "16-03"];
  const exclusions = {
    "05-06": "protected", "05-07": "protected", "05-08": "protected", "05-17": "protected",
    "17-01": "destructive", "18-01": "unsupported", "18-02": "unsupported", "18-03": "unsupported",
  };
  assert.deepEqual(stagedCodecs.menuValues, menuValues);
  assert.equal(encodeMenuSet, stagedCodecs.encodeMenuSet);
  assert.equal(decodeMenuReply, stagedCodecs.decodeMenuReply);
  assert.equal(validMenuPresetValue, stagedCodecs.validMenuPresetValue);
  assert.deepEqual(Object.keys(menuRegistry).filter(id => menuRegistry[id].status !== "read-candidate"), Object.keys(exclusions));
  for (const [id, status] of Object.entries(exclusions)) {
    assert.equal(menuRegistry[id].status, status, id);
    assert.equal(menuRegistry[id].read, null, id);
    assert.equal(menuRegistry[id].value, null, id);
    assert.equal(encodeMenuSet(id, 1), null, id);
  }
  for (const [id, definition] of Object.entries(stagedCodecs.menuValues)) {
    assert(definition);
    const { read, value } = definition;
    const entry = menuRegistry[id];
    assert.equal(entry.status, "read-candidate", id);
    assert.equal(entry.read, read, id);
    assert.equal(entry.value, value, id);
    assert.ok(entry.evidence.some(({ level }: { level: string }) => level === "stock-binary"));
    assert.equal(entry.evidence.some(({ level, source }: { level: string; source: string }) =>
      level === "cpu" && source.endsWith("stock_preset_menu_reads.sim.toml")), existingCpuReads.includes(id), id);
  }
});

test("decodeMenuReply returns semantic keyer/sideband tokens and stored integer watts", () => {
  const keyer = ["OFF", "BUG", "ELEKEY-A", "ELEKEY-B", "ELEKEY-Y", "ACS"];
  for (const [digit, option] of keyer.entries()) assert.equal(decodeMenuReply("04-01", `EX0401${digit};`), option);
  for (const [digit, option] of ["USB", "LSB", "AUTO"].entries()) {
    assert.equal(decodeMenuReply("07-07", `EX0707${digit};`), option);
    assert.equal(decodeMenuReply("11-07", `EX1107${digit};`), option);
  }
  for (const watts of [5, 10, 50, 51, 100]) {
    assert.equal(decodeMenuReply("16-03", `EX1603${String(watts).padStart(3, "0")};`), watts);
  }
  assert.deepEqual(menuRegistry["16-03"].value, {
    type: "integer", unit: "W", min: 5, max: 100, step: 1, variantMaxima: [10, 50, 100],
  });
});

test("decodeMenuReply rejects wrong rows, malformed frames and out-of-envelope values", () => {
  for (const reply of [
    "?;", "", "EX1603;", "EX1603050", "EX1603050;;", "EX1603050;\n", " EX1603050;", "ex1603050;",
    "EX1603+50;", "EX1603 50;", "EX160350;", "EX16030050;", "EX160350\n;", "EX1603５00;", "EX1603004;",
    "EX1603101;", "EX1603255;", "EX1601050;", "EX1603050;EX1603050;", null, 50,
  ]) assert.equal(decodeMenuReply("16-03", reply), null, String(reply));
  for (const digit of [6, 7, 8, 9]) assert.equal(decodeMenuReply("04-01", `EX0401${digit};`), null);
  assert.equal(decodeMenuReply("07-07", "EX07073;"), null);
  assert.equal(decodeMenuReply("11-07", "EX11073;"), null);
  assert.equal(decodeMenuReply("11-07", "EX07071;"), null);
  for (const id of ["1603", "16-07", "00-00", "constructor", "__proto__", null]) {
    assert.equal(decodeMenuReply(id, "EX1603050;"), null, String(id));
  }
});
