import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeMenuReply, encodeMenuSet, menuValues, validMenuPresetValue } from "../site/web/preset_menu_values.js";

const excluded = ["05-06", "05-07", "05-08", "05-17", "17-01", "18-01", "18-02", "18-03"];

// This module must load from source without the browser build or generated preset data.
test("menuValues is a plain, immutable catalog for all 151 non-excluded rows", () => {
  const lengths = [3, 7, 2, 11, 20, 7, 13, 12, 6, 11, 9, 4, 2, 7, 18, 23, 1, 3];
  const all = lengths.flatMap((count, group) => Array.from({ length: count }, (_, n) =>
    `${String(group + 1).padStart(2, "0")}-${String(n + 1).padStart(2, "0")}`));
  assert.equal(all.length, 159);
  assert.equal(Object.keys(menuValues).length, 151);
  assert.deepEqual(Object.keys(menuValues), all.filter(id => !excluded.includes(id)));
  assert.equal(Object.getPrototypeOf(menuValues), Object.prototype);
  assert(Object.isFrozen(menuValues));
  for (const [id, row] of Object.entries(menuValues)) {
    assert(row);
    assert.equal(row.read.command, `EX${id.replace("-", "")};`);
    for (const field of [row, row.read, row.value,
      ...(row.value.type === "enum" ? [row.value.options] : [row.value.allowed, row.value.variantMaxima].filter(Boolean))]) {
      assert(Object.isFrozen(field), id);
    }
  }
});

test("encodeMenuSet and decodeMenuReply preserve semantic values and match representative exact stock EX wires", () => {
  const cases = [
    ["01-01", 20, "EX01010020;"], ["01-02", 4000, "EX01024000;"], ["02-01", 1, "EX020101;"],
    ["02-05", "0.5 s", "EX02051;"], ["03-01", 100, "EX0301100;"],
    ["04-01", "ELEKEY-B", "EX04013;"], ["04-03", "2.5", "EX040325;"], ["04-03", "4.5", "EX040345;"],
    ["04-04", 0, "EX0404000;"], ["04-04", 240, "EX0404240;"], ["04-04", 270, "EX0404241;"],
    ["04-04", 690, "EX0404255;"], ["04-05", "1290", "EX04050;"], ["04-06", 9999, "EX04069999;"],
    ["05-13", -20, "EX0513-20;"], ["05-13", 0, "EX0513+00;"], ["05-13", 5, "EX0513+05;"],
    ["05-14", 0, "EX051400;"], ["05-19", "10 h", "EX05196;"],
    ["06-01", 0, "EX060100;"], ["06-01", 100, "EX060101;"], ["06-01", 1000, "EX060119;"],
    ["06-03", 4000, "EX060367;"], ["06-04", "18 dB/oct", "EX06041;"],
    ["07-07", "AUTO", "EX07072;"], ["07-09", 30, "EX07090030;"], ["07-09", 3000, "EX07093000;"],
    ["07-10", "2 ms", "EX07101;"], ["07-10", "4 ms", "EX07102;"],
    ["08-03", -3000, "EX0803-3000;"], ["08-04", 10, "EX0804+0010;"], ["08-12", "LSB", "EX08121;"],
    ["09-04", 1000, "EX09041000;"], ["09-05", 4000, "EX09054000;"], ["10-11", "USB", "EX10110;"],
    ["11-07", "AUTO", "EX11072;"], ["12-02", -40, "EX1202-40;"], ["12-03", 11, "EX120311;"],
    ["13-02", "375 kHz", "EX130203;"], ["14-07", "6.25 kHz", "EX14071;"],
    ["15-01", 700, "EX150107;"], ["15-04", 700, "EX150401;"], ["15-07", 3200, "EX150718;"],
    ["15-17", 10, "EX1517+10;"], ["15-18", 9, "EX151809;"],
    ["16-01", 100, "EX1601100;"], ["16-02", 40, "EX1602040;"], ["16-03", 5, "EX1603005;"],
    ["16-04", 100, "EX1604100;"], ["16-05", 40, "EX1605040;"], ["16-06", 20, "EX1606020;"],
    ["16-15", "LAMP", "EX16153;"], ["16-23", "ENABLE", "EX16231;"],
  ] as const;
  for (const [id, value, wire] of cases) {
    assert.equal(encodeMenuSet(id, value), wire, id);
    assert.equal(decodeMenuReply(id, wire), value, id);
  }
  for (const [id, wire] of [["05-13", "EX0513-00;"], ["08-03", "EX0803-0000;"], ["15-02", "EX1502-00;"]]) {
    assert.equal(decodeMenuReply(id, wire), 0, id);
    assert.equal(encodeMenuSet(id, -0), wire.replace("-", "+"), id);
  }
});

test("each power slot models the full portable envelope and its own variant maxima", () => {
  for (const [id, maxima] of Object.entries({
    "16-01": [10, 50, 100], "16-02": [10, 40, 40], "16-03": [10, 50, 100],
    "16-04": [20, 50, 100], "16-05": [20, 40, 40], "16-06": [20, 50, 100],
  })) {
    assert.deepEqual(menuValues[id]?.value, { type: "integer", unit: "W", min: 5, max: maxima[2], step: 1, variantMaxima: maxima });
    assert.equal(encodeMenuSet(id, 4), null);
    assert.equal(encodeMenuSet(id, maxima[2] + 1), null);
  }
});

test("every accepted menu value round-trips uniquely within its group and payload width", () => {
  for (const [id, row] of Object.entries(menuValues)) {
    assert(row);
    const { value, read } = row;
    const values = value.type === "enum" ? value.options : value.allowed ?? Array.from({
      length: (value.max - value.min) / value.step + 1,
    }, (_, n) => value.min + n * value.step);
    const seen = new Set<string>();
    for (const semanticValue of values) {
      const wire = encodeMenuSet(id, semanticValue);
      assert(wire, id);
      assert.equal(wire.length, read.command.length + read.digits, id);
      assert(!seen.has(wire), `${id} duplicate ${wire}`);
      seen.add(wire);
      assert.equal(decodeMenuReply(id, wire), semanticValue, id);
    }
    for (const invalid of [null, undefined, NaN, Infinity, {}, [], true,
      ...(value.type === "enum" ? [0, "", `${value.options[0]} `] : [String(value.min), value.min + 0.5, value.min - 1, value.max + 1])]) {
      assert.equal(validMenuPresetValue(id, invalid), false, `${id}: ${String(invalid)}`);
      assert.equal(encodeMenuSet(id, invalid), null, `${id}: ${String(invalid)}`);
    }
  }
});

test("EX codecs reject exclusions, unvalidated values, and malformed or out-of-envelope frames", () => {
  for (const id of [...excluded, "99-99", "1603", "16-03;TX1", "__proto__", "constructor"]) {
    for (const value of [0, 1, "ENABLE"]) assert.equal(encodeMenuSet(id, value), null, id);
    assert.equal(decodeMenuReply(id, `EX${id.replace("-", "")}1;`), null, id);
  }
  for (const [id, value] of [["01-01", 21], ["04-03", "3;"], ["04-04", 241], ["04-04", 675], ["06-01", 50],
    ["06-03", 725], ["07-09", 301], ["07-10", "1 ms"], ["08-03", 1], ["08-12", "AUTO"], ["09-05", 3999],
    ["10-11", "AUTO"], ["11-07", "auto"], ["15-04", 600], ["15-07", 3300]]) {
    assert.equal(encodeMenuSet(String(id), value), null, `${id}: ${value}`);
  }
  for (const reply of [
    "?;", "", "EX0803;", "EX0803+0100", "EX0803+0100;;", "EX0803+0100;\n", " EX0803+0100;", "ex0803+0100;",
    "EX0804+0100;", "EX0803+100;", "EX0803+00100;", "EX080300100;", "EX0803+3001;", "EX0803-3010;",
    "EX0803+001\n;", "EX0803+１０００;", "EX0803−0100;", "EX0803+0100;EX0803+0100;",
  ]) assert.equal(decodeMenuReply("08-03", reply), null, reply);
  for (const [id, reply] of [["01-01", "EX01010021;"], ["04-01", "EX04016;"], ["04-04", "EX0404256;"],
    ["07-10", "EX07100;"], ["07-10", "EX07103;"], ["09-05", "EX09054;"], ["13-02", "EX13023;"],
    ["15-18", "EX1518009;"], ["16-03", "EX1603004;"], ["16-03", "EX1603+50;"]]) {
    assert.equal(decodeMenuReply(id, reply), null, reply);
  }
});
