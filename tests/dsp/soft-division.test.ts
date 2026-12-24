import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  checkSoftDivision, checkSoftDivisionReport, divisionAccesses, divisionPairs, divisionTrial, isNan, multiply,
  quotient, softDivisionTrials,
} from "../../tools/dsp/soft-division.ts";
import { divide } from "../../tools/dsp/tx-compression.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

const TABLE = 0x11833440, RETURN = 0x11800000, SEED = 0x5a5a5a5a;
const SIGN = 0x80000000, ONE = 0x3f800000, INF = 0x7f800000, MIN = 0x00800000, MAX = 0x7f7fffff;
// tests/test_dsp_soft_division.py: a synthetic exception above the prediction at index 5.
const SEEDS = Uint8Array.from({ length: 8 }, (_, i) => Math.floor(2048 / (8 + i)) + Number(i === 5));
const tables = new Map([[TABLE, SEEDS]]);
const records = [...softDivisionTrials(SEEDS)];
const report = Buffer.concat(records);

test("softDivisionTrials matches the public Python record boundaries and combined report", () => {
  // tools/dsp_soft_division_model.py at 66c2f884, with the test's SEEDS and no other input.
  assert.equal(records.length, 2 * (18 + 10 + 39));
  const framed = createHash("sha256");
  for (const record of records) framed.update(words(record.length)).update(record);
  assert.equal(framed.digest("hex"), "492ef760d2e40c580b20dfa7aa326e94efe8b98869fdda5d71c27d544c4e3f15");
  assert.equal(report.length, 55082);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "e301a93811c612f90f7c3e642b39f1689a65de4b4dbb71744fade0e0bd5a8cb2");
});

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

test("isNan recognizes both signs of quiet and signaling NaNs, not infinity or signed zero", () => {
  let i = 0;
  for (const magnitude of [0, 1, MIN - 1, MIN, ONE, MAX, INF, 0x7fc01234, 0x7fa01234]) {
    for (const sign of [0, SIGN]) {
      const word = magnitude + sign, expected = Number(Number.isNaN(value(word)));
      assert.equal(isNan(word), expected);
      assert.deepEqual(records[i], Buffer.concat([
        words(RETURN, word, expected), access(0x91835d1c, word), access(0x11835d1c, word), access(0x11835d1c, word),
      ]));
      assert.deepEqual(records[i + 67], records[i]);
      i++;
    }
  }
});

test("unsigned high products include halfword carries and preserve wrapped stack temporaries", () => {
  const pairs = [
    [0, 0xffffffff], [1, 0xffffffff], [0xffff, 0x10001], [0x10001, 0x10001], [SIGN - 1, 2],
    [SIGN, 2], [SIGN, SIGN], [0xaaaaaaaa, 0x55555555], [0xffff0001, 0x1ffff], [0xffffffff, 0xffffffff],
  ];
  for (const [i, [a, b]] of pairs.entries()) {
    const x = BigInt(a), y = BigInt(b), product = x * y;
    const high = Number(product >> 32n);
    // Remove the high-half terms from the exact product to recover each spill.
    const middle = Number((product >> 16n) - ((x >> 16n) * (y >> 16n) << 16n));
    const carry = Number((product >> 16n) - (x >> 16n) * y);
    const expected = Buffer.concat([
      words(RETURN, a, b, high), access(0x91835d1c, middle), access(0x11835d1c, middle),
      access(0x91835d18, carry), access(0x91835d1c, high),
    ]);
    for (const start of [18, 85]) assert.deepEqual(records[start + i], expected);
  }
  // This product ends in 0xffffffff. A binary64 product rounds up into the next high word.
  const calls: Buffer[] = [], events: Buffer[] = [];
  assert.equal(multiply(calls, events, 0x1000, RETURN, 0xfffffffd, 0xaaaaaaab), 0xaaaaaaa8);
  assert.deepEqual(calls, [words(RETURN, 0xfffffffd, 0xaaaaaaab, 0xaaaaaaa8)]);
  assert.deepEqual(events.at(-1), access(0x80000ffc, 0xaaaaaaa8));
});

test("quotient follows the six APF controls and differs from the TX compression divider", () => {
  for (const [i, [low, expected]] of [
    [0, 0x3e800000], [1, 0x3e7f258c], [4095, 0xc04a6666], [299, 0x3a5a740e], [300, 0], [301, 0xba5a740e],
  ].entries()) {
    const a = bits(3000 - 10 * low), b = bits(12000);
    assert.deepEqual(records[28 + i].subarray(0, 8), words(a, b));
    assert.equal(quotient(a, b), expected);
  }
  assert.equal(quotient(bits(3), bits(7)), 0x3edb6db7);
  assert.equal(bits(divide(3, 7)), 0x3edb6db8);
  assert.equal(quotient(ONE, bits(2.4)), 0x3ed55555);
  assert.equal(bits(divide(1, 2.4)), 0x3ed55554);
});

test("quotient preserves special words, signed zeros, NaN payloads and the exponent-255 fraction", () => {
  for (const [a, b, expected] of [
    [ONE - 1, ONE + 1, 0x3f7ffffd], [ONE + 1, ONE - 1, 0x3f800002],
    [MIN, ONE, MIN], [MIN, bits(2), 0], [MIN, bits(-2), SIGN], [MAX, bits(0.5), 0x7fffffff],
    [MAX, MIN, INF], [SIGN + MAX, MIN, SIGN + INF], [MAX, MAX, ONE],
    [0, SIGN, 0x7fc00000], [INF, INF, 0x7fc00000], [ONE, SIGN, INF], [ONE, 0x807fffff, INF],
    [ONE, SIGN + INF, 0], [SIGN + ONE, SIGN + INF, SIGN], [INF, SIGN + ONE, INF],
    [MIN - 1, bits(-1), SIGN], [SIGN, ONE, SIGN], [1, ONE, 0], [0x7fc01234, ONE, 0x7fc01234],
    [ONE, 0xffa01234, ONE], [0xffa01234, 0x7fc01234, 0xffa01234],
  ]) assert.equal(quotient(a, b), expected);
});

test("divisionTrial uses exactly one supplied byte at the bucket boundaries and an independent quotient", () => {
  for (const [i, [a, b, index]] of [
    [ONE, 0x3fcfffff, 4], [ONE, 0x3fd00000, 5], [bits(-3), 0x3fd80000, 5],
    [ONE, 0x3fdfffff, 5], [ONE, 0x3fe00000, 6],
  ].entries()) {
    const expected = bits(value(a) / value(b));
    assert.equal(quotient(a, b), expected);
    for (const start of [62, 129]) {
      const record = records[start + i];
      assert.deepEqual(record.subarray(0, 8), words(a, b));
      const read = Buffer.concat([words(TABLE + index), Buffer.of(1, SEEDS[index])]);
      assert.ok(record.includes(read));
      assert.equal(record.indexOf(read), record.lastIndexOf(read));
      assert.equal(record.readUInt32LE(40), SEEDS[index] * 2 ** 23);
      assert.equal(record.readUInt32LE([0, 1, 4].includes(i) ? 224 : 208), expected);
    }
  }
  assert.equal(records[34].readUInt32LE(40), 0x80000000); // zero byte denotes 256, not zero
});

test("divisionAccesses uses the caller's frame, saves pairs low first and restores in reverse", () => {
  const sp = 0x1000;
  const { calls, events } = divisionAccesses(sp, [[sp, 7], [sp - 8, 1, SIGN]], 0xffa01234, ONE, SEEDS);
  assert.deepEqual(Buffer.concat(calls), words(0xffa01234, ONE, 0x11810678, 0xffa01234, 1));
  assert.deepEqual(events, [
    access(0x80001000, 7), access(0x80000ff8, 1, SIGN), access(0x80000fbc, 0xffa01234),
    access(0xfbc, 0xffa01234), access(0xfbc, 0xffa01234), access(0xff8, 1, SIGN), access(0x1000, 7),
  ]);
});

test("divisionPairs exercises five refinement rounds and eleven extra products per register seed", () => {
  const pairs = [...divisionPairs()];
  assert.equal(pairs.length, 39);
  for (const seed of [0, SEED]) {
    const start = seed ? 95 : 28;
    const divisions = pairs.map(([a, b]) => divisionTrial(seed, a, b, SEEDS));
    assert.deepEqual(records.slice(start, start + 39), divisions);
    const extra = [];
    for (const [i, record] of divisions.entries()) {
      const [a, b] = pairs[i];
      assert.deepEqual(record.subarray(8, 20), words(0x11810678, a, Number(Number.isNaN(value(a)))));
      if (Number.isNaN(value(a))) {
        assert.equal(record.length, 209);
        assert.equal(record.readUInt32LE(20), a);
        continue;
      }
      assert.deepEqual(record.subarray(20, 32), words(0x11810690, b, Number(Number.isNaN(value(b)))));
      const x = Math.abs(value(a)), y = Math.abs(value(b));
      const normal = (v: number) => Number.isFinite(v) && v >= 2 ** -126;
      if (!normal(x) || !normal(y)) {
        const spills = Number.isFinite(x) && y >= 2 ** -126;
        assert.equal(record.length, spills ? 266 : 248);
        continue;
      }
      const links = Array.from({ length: 5 }, () => [0x11810970, 0x11810984]).flat();
      links.push(0x118109c0);
      if (record.readUInt32LE(208) === 0x11810a18) {
        links.push(0x11810a18);
        extra.push(i);
      }
      assert.equal(record.length, links.length === 12 ? 923 : 862);
      for (const [j, link] of links.entries()) {
        const offset = 32 + 16 * j;
        assert.equal(record.readUInt32LE(offset), link);
        const x = record.readUInt32LE(offset + 4), y = record.readUInt32LE(offset + 8);
        assert.equal(record.readUInt32LE(offset + 12), Number(BigInt(x) * BigInt(y) >> 32n));
      }
    }
    assert.deepEqual(extra, [2, 3, 5, 7, 8, 10, 14, 21, 34, 35, 38]);
  }
  assert.notDeepEqual(records[28], records[95]);
});

test("checkSoftDivision selects the destination and requires the lone seed exception at index 5", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkSoftDivision(padded.subarray(1, -1), new Map([[TABLE + 1, new Uint8Array()], [TABLE, SEEDS]]));
  assert.throws(() => checkSoftDivision(report, new Map([[TABLE + 1, SEEDS]])), /table/);
  for (const bad of [new Uint8Array(), SEEDS.slice(0, 7), Buffer.concat([SEEDS, Buffer.of(0)])]) {
    assert.throws(() => checkSoftDivision(report, new Map([[TABLE, bad]])), /table/);
  }
  for (const bad of [SEEDS.with(5, Math.floor(2048 / 13)), SEEDS.with(0, 1)]) {
    assert.throws(() => checkSoftDivision(report, new Map([[TABLE, bad]])), /seed pattern/);
  }
  const changed = SEEDS.with(5, SEEDS[5] + 1);
  assert.throws(() => checkSoftDivision(report, new Map([[TABLE, changed]])), /software division record 63$/);
});

function rejectChanges(index: number, ...positions: number[]): void {
  const start = records.slice(0, index).reduce((sum, record) => sum + record.length, 0);
  for (const position of positions) {
    assert.ok(position >= 0 && position < records[index].length);
    const bad = Buffer.from(report);
    bad[start + position] ^= 1;
    assert.throws(() => checkSoftDivision(bad, tables), new RegExp(`software division record ${index}$`));
  }
}

test("checkSoftDivision rejects corrupt lookups, calls, spills, A4 and restores for both seeds", () => {
  for (const base of [0, 67]) {
    rejectChanges(base, 8);
    rejectChanges(base + 14, 8);
    rejectChanges(base + 18, 12);
    const first = records[base + 28];
    rejectChanges(base + 28, 8, 36, 204, 208, first.indexOf(words(TABLE + 3)), first.indexOf(words(0x91835cd8)));
    const lookup = records[base + 64].indexOf(words(TABLE + 5));
    rejectChanges(base + 64, lookup, lookup + 5, 40, 208);
    rejectChanges(base + 66, records[base + 66].length - 1);
  }
});

test("checkSoftDivision rejects reordered, truncated and trailing data", () => {
  const swapped = records.with(0, records[1]).with(1, records[0]);
  assert.throws(() => checkSoftDivision(Buffer.concat(swapped), tables), /software division record 0$/);
  assert.throws(() => checkSoftDivision(report.subarray(0, -1), tables), /software division record 133$/);
  assert.throws(() => checkSoftDivision(Buffer.concat([report, Buffer.of(0)]), tables), /extra software division records/);
  assert.deepEqual(checkSoftDivisionReport(Buffer.concat([SEEDS, report])), { records: 134 });
});
