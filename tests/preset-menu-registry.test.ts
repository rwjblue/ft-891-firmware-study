import assert from "node:assert/strict";
import { test } from "node:test";

const { menuRegistry, decodeMenuReply } = await import(new URL("../site/.check/preset_menu_registry.js", import.meta.url).href);
const { actions } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);
const { actionInfo, actionSearchTags } = await import(new URL("../site/.check/preset_search.js", import.meta.url).href);

test("preset menu registry covers the 159 numbered actions with their existing search metadata", () => {
  const menus = actions.filter(({ type }: { type: string }) => type === "menu");
  const ids = Object.keys(menuRegistry);
  assert.equal(ids.length, 159);
  assert.equal(ids[0], "01-01");
  assert.equal(ids.at(-1), "18-03");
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
  assert.equal(menuRegistry.constructor, undefined);
});

test("preset menu registry exposes read frames only for the four vetted stock candidates", () => {
  const expected = new Map([
    ["04-01", "EX0401;"], ["07-07", "EX0707;"], ["11-07", "EX1107;"], ["16-03", "EX1603;"],
  ]);
  for (const id of Object.keys(menuRegistry)) {
    const entry = menuRegistry[id];
    const command = expected.get(id);
    if (command) {
      assert.equal(entry.status, "read-candidate", id);
      assert.equal(entry.read.command, command);
      assert.equal(entry.read.encoding, "ascii-decimal");
      assert.ok(entry.evidence.some(({ level }: { level: string }) => level === "stock-binary"));
      assert.ok(entry.evidence.some(({ level, source }: { level: string; source: string }) =>
        level === "cpu" && source.endsWith("stock_preset_menu_reads.sim.toml")));
    } else {
      assert.equal(entry.read, null, id);
      assert.equal(entry.value, null, id);
      assert.notEqual(entry.status, "read-candidate", id);
      assert.equal(decodeMenuReply(id, `EX${id.replace("-", "")}1;`), null, id);
    }
  }
  for (const id of ["05-06", "05-07", "05-08", "05-17"]) assert.equal(menuRegistry[id].status, "protected", id);
  for (const id of ["18-01", "18-02", "18-03"]) assert.equal(menuRegistry[id].status, "unsupported", id);
  assert.equal(menuRegistry["17-01"].status, "destructive");
  assert.equal(menuRegistry["03-01"].status, "unknown");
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
