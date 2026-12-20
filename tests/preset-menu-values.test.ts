import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decodeMenuReply,
  encodeMenuSet,
  menuDefinition,
  menuDisplayOptions,
  menuValueRequiredMod,
  menuValues,
  storedMenuDefinition,
  validMenuPresetValue,
  validStoredMenuPresetValue,
} from "../site/web/preset_menu_values.js";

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

test("mod-aware menu codecs support smart-quick-dial, quickdial_fine, and vfo-dial-steps while keeping stock strict", () => {
  // Stock remains strict without modIds
  assert.equal(validMenuPresetValue("14-01", "AUTO"), false);
  assert.equal(encodeMenuSet("14-01", "AUTO"), null);
  assert.equal(decodeMenuReply("14-01", "EX14016;"), null);
  assert.equal(decodeMenuReply("14-01", "EX14011;"), "100 kHz");

  // quickdial_fine: 0..5 = 1..500 kHz, rejects 6 (AUTO)
  const fineMods = ["quickdial_fine"];
  assert.equal(decodeMenuReply("14-01", "EX14012;", fineMods), "10 kHz");
  assert.equal(encodeMenuSet("14-01", "1 kHz", fineMods), "EX14010;");
  assert.equal(encodeMenuSet("14-01", "AUTO", fineMods), null);
  assert.equal(decodeMenuReply("14-01", "EX14016;", fineMods), null);

  // smart-quick-dial: 0..6 with 6 = AUTO, display order puts AUTO first
  const smartMods = ["smart-quick-dial"];
  assert.equal(validMenuPresetValue("14-01", "AUTO", smartMods), true);
  assert.equal(encodeMenuSet("14-01", "AUTO", smartMods), "EX14016;");
  assert.equal(decodeMenuReply("14-01", "EX14016;", smartMods), "AUTO");
  assert.equal(decodeMenuReply("14-01", "EX14011;", smartMods), "5 kHz");
  assert.equal(decodeMenuReply("14-01", "EX14017;", smartMods), null);
  assert.deepEqual(menuDisplayOptions(menuDefinition("14-01", smartMods)?.value), [
    "AUTO", "1 kHz", "5 kHz", "10 kHz", "50 kHz", "100 kHz", "500 kHz",
  ]);

  // vfo-dial-steps: 14-02/14-05 monotonic 0..5, 14-03 non-monotonic (1=100 Hz, 2=50 Hz)
  const vfoMods = ["vfo-dial-steps"];
  assert.equal(encodeMenuSet("14-02", "10 Hz / 1 kHz", vfoMods), "EX14025;");
  assert.equal(decodeMenuReply("14-02", "EX14025;", vfoMods), "10 Hz / 1 kHz");
  assert.equal(encodeMenuSet("14-05", "50 Hz", vfoMods), "EX14053;");
  assert.equal(decodeMenuReply("14-05", "EX14053;", vfoMods), "50 Hz");
  assert.equal(encodeMenuSet("14-03", "10 Hz", vfoMods), "EX14030;");
  assert.equal(encodeMenuSet("14-03", "100 Hz", vfoMods), "EX14031;");
  assert.equal(encodeMenuSet("14-03", "50 Hz", vfoMods), "EX14032;");
  assert.equal(encodeMenuSet("14-03", "10 Hz / 1 kHz", vfoMods), "EX14033;");
  assert.equal(decodeMenuReply("14-03", "EX14031;", vfoMods), "100 Hz");
  assert.equal(decodeMenuReply("14-03", "EX14032;", vfoMods), "50 Hz");
  assert.deepEqual(menuDisplayOptions(menuDefinition("14-03", vfoMods)?.value), [
    "10 Hz", "50 Hz", "100 Hz", "10 Hz / 1 kHz",
  ]);
  // Stock 14-03 rejects 50 Hz
  assert.equal(validMenuPresetValue("14-03", "50 Hz"), false);
  assert.equal(encodeMenuSet("11-07", "AUTO"), "EX11072;");

  // eco-dim: 02-02/02-03/02-04 allow 00..15 while 02-01 LCD Contrast stays strictly 01..15
  const ecoMods = ["eco-dim"];
  for (const id of ["02-02", "02-03", "02-04"]) {
    const wire0 = `EX${id.replace("-", "")}00;`;
    const wire15 = `EX${id.replace("-", "")}15;`;
    assert.equal(validMenuPresetValue(id, 0), false, `stock rejects 0 for ${id}`);
    assert.equal(decodeMenuReply(id, wire0), null, `stock rejects ${wire0}`);
    assert.equal(validMenuPresetValue(id, 0, ecoMods), true, `eco-dim allows 0 for ${id}`);
    assert.equal(encodeMenuSet(id, 0, ecoMods), wire0, id);
    assert.equal(decodeMenuReply(id, wire0, ecoMods), 0, id);
    assert.equal(encodeMenuSet(id, 15, ecoMods), wire15, id);
    assert.equal(decodeMenuReply(id, wire15, ecoMods), 15, id);
    assert.equal(encodeMenuSet(id, -1, ecoMods), null, id);
    assert.equal(encodeMenuSet(id, 16, ecoMods), null, id);
    assert.equal(menuDefinition(id, ecoMods)?.value, menuDefinition(id, ecoMods)?.value);
  }
  assert.equal(validMenuPresetValue("02-01", 0, ecoMods), false);
  assert.equal(encodeMenuSet("02-01", 0, ecoMods), null);
  assert.equal(decodeMenuReply("02-01", "EX020100;", ecoMods), null);
  assert.equal(decodeMenuReply("02-01", "EX020101;", ecoMods), 1);

  // Portable stored helpers accept known Open Firmware mod values while identifying required mods
  assert.equal(validStoredMenuPresetValue("14-01", "AUTO"), true);
  assert.equal(validStoredMenuPresetValue("14-01", "1 kHz"), true);
  assert.equal(validStoredMenuPresetValue("14-02", "10 Hz / 1 kHz"), true);
  assert.equal(validStoredMenuPresetValue("14-03", "50 Hz"), true);
  assert.equal(validStoredMenuPresetValue("14-05", "100 Hz"), true);
  assert.equal(validStoredMenuPresetValue("02-03", 0), true);
  assert.equal(validStoredMenuPresetValue("02-01", 0), false);
  assert.equal(validStoredMenuPresetValue("14-01", "BOGUS"), false);
  assert.deepEqual(menuDisplayOptions(storedMenuDefinition("14-01")?.value), [
    "AUTO", "1 kHz", "5 kHz", "10 kHz", "50 kHz", "100 kHz", "500 kHz",
  ]);
  assert.equal(menuValueRequiredMod("14-01", "AUTO", []), "Smart Quick Dial");
  assert.equal(menuValueRequiredMod("14-01", "AUTO", ["quickdial_fine"]), "Smart Quick Dial");
  assert.equal(menuValueRequiredMod("14-01", "AUTO", ["smart-quick-dial"]), null);
  assert.equal(menuValueRequiredMod("14-01", "1 kHz", []), "Smart Quick Dial (or Fine Quick Dial)");
  assert.equal(menuValueRequiredMod("14-01", "1 kHz", ["quickdial_fine"]), null);
  assert.equal(menuValueRequiredMod("14-03", "50 Hz", []), "VFO Dial Steps");
  assert.equal(menuValueRequiredMod("14-03", "50 Hz", ["vfo-dial-steps"]), null);
  assert.equal(menuValueRequiredMod("02-03", 0, []), "Eco Backlight Dimming");
  assert.equal(menuValueRequiredMod("02-03", 0, ["eco-dim"]), null);
  assert.equal(menuValueRequiredMod("14-01", "BOGUS", []), null);
});
