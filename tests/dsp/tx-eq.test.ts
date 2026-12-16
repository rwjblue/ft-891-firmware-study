import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxEq, checkTxEqReport, syntheticTxEqGainTable, TX_EQ_GAIN_ADDRESS, TxEq, txEqTrials } from "../../tools/dsp/tx-eq.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const STATE = 0x11832d60, COMMAND = 0x118320c4, BLOCK = 0x11835ca8;
const RUN_LINKS = [0x118112e0, 0x118112f0, 0x11811302];
const SECTION_LINKS = [0x11811338, 0x11811368, 0x11811394];
const DIV1 = 0x11810ff0, DIV2 = 0x11811004;
const ACTIVE = [1, -32, 0, 5, 0, 2, 17, 32, 3];
const SENTINEL = Array<number>(9).fill(9999);
const TABLE = syntheticTxEqGainTable();
const RECORDS = [...txEqTrials(TABLE)];
const REPORT = Buffer.concat(RECORDS);

function tag(address: number, size: number, data?: number): Buffer {
  const width = Buffer.of(size);
  return Buffer.concat(data === undefined ? [words(address), width] : [words(address), width, words(data).subarray(0, size)]);
}

function occurrences(data: Buffer, needle: Buffer): number {
  let count = 0;
  for (let i = data.indexOf(needle); i !== -1; i = data.indexOf(needle, i + needle.length)) count++;
  return count;
}

// Each record ends with 224 bytes of guarded EQ state and 40 bytes of guarded samples.
function ram(record: Buffer): Buffer {
  return record.subarray(-264, -40);
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

test("txEqTrials matches the Python TX EQ records and boundaries for both seeds", () => {
  // tools/dsp_tx_eq_model.py and tests/test_dsp_tx_eq.py at af50d58c, using only the public table.
  assert.equal(TABLE.length, 324);
  assert.equal(sha256(TABLE), "f5d319c85171ebac52b5c5e97bdc237d956b58c669d101e732293ac31cdcfe95");
  assert.equal(RECORDS.length, 32);
  assert.equal(REPORT.length, 53_758);
  assert.equal(sha256(REPORT), "befb36b2e087683c1079494b62c9f6bd32dc012941ff9c3d13376a5354f09e08");
  assert.equal(framedRecordSha256(RECORDS), "3f9680c7bdb5331bc1b0f9f114559687e9cc1b44bba1277a478092fdb56044ee");
  for (const start of [0, 16]) {
    const records = RECORDS.slice(start, start + 16);
    assert.deepEqual(records.map(r => r.length),
      [879, 447, 1971, 1818, 1818, 2716, 1818, 1389, 1361, 1361, 1911, 904, 2910, 2753, 879, 1944]);
    assert.deepEqual(records.map(r => occurrences(r, words(DIV1))), [0, 0, 3, 0, 0, 3, 0, 0, 0, 0, 3, 0, 3, 3, 0, 3]);
    assert.deepEqual(records.map(r => SECTION_LINKS.map(link => occurrences(r, words(link))).reduce((n, m) => n + m)),
      [0, 0, 0, 3, 3, 3, 3, 2, 2, 2, 1, 1, 3, 3, 0, 0]);
  }
});

test("TxEq sentinel reset preserves coefficients, padding and guards on clean and dirty RAM", () => {
  const eq = new TxEq(0, TABLE);
  let before = words(...Array.from({ length: 56 }, (_, i) => 0xa5a5a5a5 ^ (STATE - 4 + 4 * i)));
  for (const dirty of [false, true]) {
    if (dirty) {
      eq.block(ACTIVE, { init: true });
      before = ram(eq.block(ACTIVE));
      assert.notDeepEqual(before.subarray(28, 36), Buffer.alloc(8));
    }
    const expected = Buffer.from(before);
    for (const base of [4, 76, 148]) {
      for (const at of [0, 2, 4]) expected.writeUInt16LE(9999, base + at);
      for (const at of [8, 12, 16]) expected.writeFloatLE(9999, base + at);
      expected.writeUInt16LE(0, base + 20);
      expected.fill(0, base + 24, base + 40);
    }
    assert.deepEqual(ram(eq.block(SENTINEL, { init: true })), expected);
  }
});

test("TxEq logs gain and math operands and carries each in-place section's history", () => {
  const eq = new TxEq(0, TABLE);
  const init = eq.block(ACTIVE, { init: true });
  assert.ok(init.includes(tag(TX_EQ_GAIN_ADDRESS + 8 * 4, 4, bits(0.5))));
  assert.ok(init.includes(words(DIV1, bits(0.052359879), bits(0.5))));
  assert.ok(init.includes(words(DIV2, bits(0.625), bits(1.375))));
  assert.deepEqual(ram(init).subarray(12, 26), Buffer.concat([words(bits(100), bits(0.5), bits(0.5)), Buffer.of(1, 0)]));
  // Exact binary32 outputs and saved pairs from Python's two repeats of ACTIVE.
  for (const [output, history] of [
    [[0xbf394000, 0xbee62000, 0xbe822e00, 0xbd9e3400], [[0xbe0b4700, 0x3d185800], [0, 0], [0x3dbbc380, 0x3c241000]]],
    [[0xbf4b20a4, 0xbee8e466, 0xbe5b0918, 0xbd1faed4], [[0xbe0308aa, 0x3d09778e], [0, 0], [0x3dc60254, 0x3ab1ba30]]],
  ] as const) {
    const record = eq.block(ACTIVE);
    assert.ok(!record.includes(words(DIV1)));
    assert.deepEqual(record.subarray(-36, -20), words(...output));
    assert.deepEqual(record.subarray(-20, -4), words(...[0.25, 0.5, 0.75, 1].map(bits)));
    for (const [band, pair] of history.entries()) {
      const at = 28 + 72 * band;
      assert.deepEqual(ram(record).subarray(at, at + 8), words(...pair));
    }
  }
});

test("TxEq closing frequency alone preserves history; cached nonzero gates control sections", () => {
  const eq = new TxEq(0x5a5a5a5a, TABLE);
  eq.block(ACTIVE, { init: true });
  const before = ram(eq.block(ACTIVE));
  const skip = [...ACTIVE.slice(0, 3), 0, ...ACTIVE.slice(4)];
  const disabled = eq.block(skip);
  const state = ram(disabled);
  assert.deepEqual(state.subarray(84, 96), before.subarray(84, 96));
  assert.equal(state.readUInt16LE(96), 0);
  assert.deepEqual(state.subarray(100, 148), before.subarray(100, 148));
  assert.ok(!disabled.includes(words(DIV1)));
  assert.ok(!disabled.includes(words(SECTION_LINKS[1])));

  const forced = eq.block(skip, { gates: [0, 2, 0x8000] });
  assert.ok(!forced.includes(words(SECTION_LINKS[0])));
  const positions = [...RUN_LINKS, ...SECTION_LINKS.slice(1)].map(link => forced.indexOf(words(link)));
  assert.ok(positions.every((position, i) => position >= 0 && (i === 0 || position > positions[i - 1])));
  const changed = eq.block(skip.with(4, -1), { gates: [1, 0, 1] });
  assert.ok(changed.includes(words(DIV1)));
  assert.ok(!changed.includes(words(SECTION_LINKS[1])));
});

test("TxEq high frequency and width miss again but negative level hits", () => {
  const eq = new TxEq(0, TABLE);
  const controls = [0x8000, -40, 1, 2, -1, 0x8000, 0xffff, 40, 0xffff];
  eq.block(controls, { init: true });
  const repeat = eq.block(controls);
  for (const [i, word] of controls.entries()) {
    assert.equal(occurrences(repeat, tag(COMMAND + 2 * i, 2, word)), [0, 5, 6, 8].includes(i) ? 2 : 1);
  }
  assert.deepEqual(ram(repeat).subarray(156, 168), words(...[6553500, 1.625, 65535].map(bits)));
  for (const level of [-41, 41]) {
    assert.throws(() => eq.block([1, level, 1, 1, level, 1, 1, level, 1], { init: true }), /TX EQ gain outside/);
    assert.throws(() => eq.block(controls.with(1, level), { init: true }), /TX EQ gain outside/);
  }
  assert.throws(() => eq.block(controls.slice(0, -1)), /nine TX EQ controls/);
  assert.throws(() => eq.block(controls, { gates: [0, 0, 0, 0] }), /three TX EQ gates/);
});

test("checkTxEq uses the explicit little-endian gain table, including a nonzero-offset view", () => {
  const padded = new Uint8Array(326);
  const gainTable = padded.subarray(1, -1);
  gainTable.set(TABLE);
  const view = new DataView(gainTable.buffer, gainTable.byteOffset, gainTable.byteLength);
  view.setFloat32(4 * (40 - 6), 0.7, true);
  const records = [...txEqTrials(gainTable)];
  const report = Buffer.concat(records);
  checkTxEq(report, gainTable);
  assert.ok(records[2].includes(tag(TX_EQ_GAIN_ADDRESS + 4 * (40 - 6), 4, bits(0.7))));
  // The Python model with the same single changed gain, not stock data.
  assert.equal(report.length, REPORT.length);
  assert.equal(sha256(report), "5803b1ef1c8fa6e9da60f94ac4b41440236894e47cd58a9fb3cb8a2b28fe9eb3");
  assert.equal(framedRecordSha256(records), "cf94258b3bd09b044b8c5d770f73a9d6437c25d2d9118bcb47c3939d196f42a6");
  assert.throws(() => checkTxEq(report, TABLE), /TX EQ record 2$/);
  assert.throws(() => checkTxEq(REPORT, gainTable), /TX EQ record 2$/);
  assert.throws(() => Reflect.construct(TxEq, [0]), /malformed TX EQ gain table/);
  for (const length of [0, 320, 328]) {
    const bad = new Uint8Array(length);
    assert.throws(() => new TxEq(0, bad), /malformed TX EQ gain table/);
    assert.throws(() => checkTxEq(REPORT, bad), /malformed TX EQ gain table/);
  }
});

test("checkTxEq rejects damaged links, address and width, operands, samples, history, guards and length", () => {
  checkTxEq(Uint8Array.from(REPORT), TABLE);
  const firstRun = RECORDS[1];
  const [first, second] = RUN_LINKS.map(link => firstRun.indexOf(words(link)));
  assert.ok(first >= 0 && second >= first + 12);
  const swapped = Buffer.from(firstRun);
  firstRun.copy(swapped, first, second, second + 12);
  firstRun.copy(swapped, second, first, first + 12);
  assert.throws(() => checkTxEq(Buffer.concat(RECORDS.with(1, swapped)), TABLE), /TX EQ record 1$/);
  for (const [trial, needle, delta] of [
    [0, tag(COMMAND, 2), 4],
    [1, words(RUN_LINKS[1], STATE + 72, 0x5f), 4],
    [1, tag(COMMAND, 2), 4],
    [2, words(DIV1), 8],
    [3, words(SECTION_LINKS[1]), 0],
    [3, tag(BLOCK, 4), 5],
    [3, tag(0x80000000 | (STATE + 28), 4), 5],
    [0, words((STATE - 4) ^ 0xa5a5a5a5), 0],
    [31, words((BLOCK + 32) ^ 0x5a5a5a5a), 0],
  ] as const) {
    const bad = Buffer.from(RECORDS[trial]);
    const at = bad.indexOf(needle);
    assert.ok(at >= 0 && at + delta < bad.length);
    bad[at + delta] ^= 1;
    assert.throws(() => checkTxEq(Buffer.concat(RECORDS.with(trial, bad)), TABLE),
      { message: `unexpected TX EQ record ${trial}` });
  }
  assert.throws(() => checkTxEq(REPORT.subarray(0, -1), TABLE), /TX EQ record 31$/);
  for (const trailing of [0, 0x78]) {
    assert.throws(() => checkTxEq(Buffer.concat([REPORT, Buffer.of(trailing)]), TABLE), /extra TX EQ records/);
  }
});

test("checkTxEqReport accepts the offset binary32le payload and reports only synthetic records", () => {
  const bytes = Buffer.concat([TABLE, REPORT]);
  assert.equal(bytes.length, 54_082);
  const padded = new Uint8Array(bytes.length + 2).fill(0xff);
  padded.set(bytes, 1);
  assert.deepEqual(Object.entries(checkTxEqReport(padded.subarray(1, -1))),
    [["syntheticRecords", 32], ["stockRecords", 0]]);
});

test("checkTxEqReport binds all gain bytes even when the explicit report agrees", () => {
  const unused = Buffer.from(TABLE);
  unused.writeFloatLE(0.5, 4); // The trials never select level -39.
  checkTxEq(REPORT, unused);
  for (const table of [Buffer.alloc(324), unused]) {
    assert.throws(() => checkTxEqReport(Buffer.concat([table, REPORT])), /unexpected TX EQ \.cinit table/);
  }
  const changed = Buffer.from(TABLE);
  changed.writeFloatLE(0.7, 4 * (40 - 6));
  const changedReport = Buffer.concat([...txEqTrials(changed)]);
  assert.throws(() => checkTxEqReport(Buffer.concat([changed, changedReport])), /unexpected TX EQ \.cinit table/);
  assert.throws(() => checkTxEqReport(Buffer.concat([TABLE, changedReport])), /TX EQ record 2$/);
});

test("checkTxEqReport requires exact lengths and checks through the final record", () => {
  const bytes = Buffer.concat([TABLE, REPORT]);
  const truncatedTable = TABLE.subarray(0, 323);
  for (const malformed of [REPORT, truncatedTable, Buffer.concat([truncatedTable, REPORT]),
    bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.of(0)])]) {
    assert.throws(() => checkTxEqReport(malformed), /report size \(expected 54082 bytes\)/);
  }
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => checkTxEqReport(bytes), /TX EQ record 31$/);
});
