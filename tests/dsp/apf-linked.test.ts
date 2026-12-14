import assert from "node:assert/strict";
import { test } from "node:test";
import { apfLinkedTrials, checkApfLinked } from "../../tools/dsp/apf-linked.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

// Synthetic [3/4] Padé approximant and reciprocal seeds at bucket midpoints.
const table = Buffer.alloc(20);
[-10 / 105, 1 / 105, -45 / 105].forEach((c, i) => table.writeFloatLE(c, 4 * i));
for (let i = 0; i < 8; i++) table[12 + i] = Math.trunc(256 / (1 + (i + 0.5) / 8));
const rows = [...apfLinkedTrials(table)];
const report = Buffer.concat([table, ...rows]);
const state = (row: Buffer) => row.subarray(-124, -12);
const f = Math.fround, control = 0x1182b0a0, store = 0x80000000;
const tag = (at: number, size = 0) => Buffer.concat([words(at), Buffer.of(size)]);
const entry = tag(0x11813fe0), link = 0x11805ce8;

function readCall(row: Buffer, pc: number) {
  const start = row.indexOf(words(pc));
  assert.ok(start >= 0);
  return [4, 8, 12].map(delta => row.readFloatLE(start + delta));
}

test("cache hits and invalid misses skip the helper without erasing a live gate", () => {
  assert.equal(rows.length, 48);
  for (const start of [0, 24]) {
    const run = rows.slice(start, start + 24);
    const fill = start ? 0x5a : 0xa5;
    assert.equal(run.filter(r => r.includes(entry)).length, 15);
    assert.deepEqual(state(run[0]).subarray(2), Buffer.alloc(110, fill));
    for (const i of [2, 16, 23]) {
      assert.deepEqual(state(run[i]), state(run[i - 1]));
      assert.ok(!run[i].includes(tag(store + control, 2)));
    }
    for (const i of [17, 19, 20, 21, 22]) {
      assert.equal(state(run[i]).readUInt16LE(), 0);
      assert.equal(state(run[i]).readUInt16LE(108), 1);
      assert.deepEqual(state(run[i]).subarray(2), state(run[i - 1]).subarray(2));
      assert.ok(!run[i].includes(entry));
    }
    // The first 0x1000 reads a cached 1, the second reads zero. Both write twice.
    const miss = Buffer.concat([tag(store + control, 2), Buffer.of(0, 16), tag(store + control, 2), Buffer.of(0, 0)]);
    for (const [i, cached] of [[19, 1], [20, 0]]) {
      assert.equal(run[i].readUInt16LE(run[i].indexOf(tag(control, 2)) + 5), cached);
      assert.ok(run[i].includes(miss));
    }
    assert.deepEqual(state(run[18]), state(run[1]));
  }
});

test("the argument rounds twice and the fold selects a signed reciprocal or direct ratio", () => {
  for (const [i, word, fold, delta] of [
    [5, 12, 0, -1], [6, 299, 0, 0], [7, 300, 1, 0], [8, 301, 1, 1],
    [9, 899, 1, 0], [10, 900, 2, 0], [13, 1200, 2, 0], [15, 4095, 7, 0],
  ]) {
    const row = rows[i], ram = state(row);
    const angle = value(bits(word * Math.PI / 1200) + delta);
    assert.equal(row.readUInt32LE(row.indexOf(entry) + 5), link);
    assert.equal(row.readFloatLE(row.indexOf(entry) + 13), angle);
    assert.equal(row.readUInt32LE(row.indexOf(tag(0x118140f0)) + 17), fold);
    const helper = row.indexOf(tag(0x11810660));
    assert.equal(row.readUInt32LE(helper + 5), fold & 1 ? 0x11814184 : 0x118141cc);
    const ratio = f(row.readFloatLE(helper + 13) / row.readFloatLE(helper + 17));
    const t = ram.readFloatLE(8);
    assert.equal(t, fold & 1 ? -ratio : ratio);
    assert.ok(Math.abs(Math.atan(t) - Math.atan(Math.tan(angle))) < 2 ** -19);
    assert.equal(ram.readFloatLE(4), 10 * word);
    assert.equal(row.readFloatLE(row.indexOf(tag(link)) + 13), t);
  }
});

test("rounding and grouping affect all four coefficient calls and the stored pairs", () => {
  const row = rows[9], ram = state(row), t = ram.readFloatLE(8);
  const square = f(t * t), gain = f(f(100 / 3) * t), loss = f(f(1 / 30) * t);
  const [a, b, c, d] = [0x11805d30, 0x11805d4c, 0x11805d68, 0x11805d84].map(pc => readCall(row, pc));
  assert.equal(a[0], f(f(gain + 1) + square));
  assert.notEqual(a[0], f(f(square + 1) + gain));
  assert.equal(b[0], f(2 * (square - 1)));
  assert.notEqual(b[0], f(2 * (t * t - 1)));
  assert.equal(c[0], f(1 - f(gain + square)));
  assert.equal(d[0], f(f(1 - loss) + square));
  for (const [i, [num, den, q]] of [a, b, c, d].entries()) {
    assert.equal(den, f(f(1 + loss) + square));
    assert.notEqual(den, f(f(1 + square) + loss));
    assert.equal(bits(q) - bits(num / den), [-2, -1, -2, -1][i]);
  }
  for (const [i, q] of [a[2], b[2], c[2]].entries()) assert.equal(ram.readFloatLE(12 + i * 4), f(q * f(0.001)));
  assert.deepEqual([28, 32, 36].map(i => ram.readFloatLE(i)), [1, b[2], d[2]]);
  assert.deepEqual(ram.subarray(44, 108), Buffer.alloc(64));
});

test("checkApfLinked rejects changed tables, nested math, coefficient writes, cache, guards or framing", () => {
  assert.deepEqual(checkApfLinked(report), { syntheticUpdates: 48, stockUpdates: 0 });
  const at = (field: Buffer, offset: number) => {
    const index = report.indexOf(field);
    assert.ok(index >= 0);
    return index + offset;
  };
  for (const pos of [0, 19, at(entry, 5), at(entry, 13), at(tag(0x118173c0), 17),
    at(tag(0x11810660), 13), at(tag(0x118141e0), 13), at(tag(link), 13),
    at(words(0x11805d30), 4), at(words(0x11805d4c), 8), at(words(0x11805d84), 12),
    at(tag(store + control + 12, 1), 5), at(tag(store + control + 108, 2), 5),
    report.length - 128, report.length - 124, report.length - 1]) {
    const bad = Buffer.from(report);
    bad[pos] ^= 1;
    assert.throws(() => checkApfLinked(bad), /tangent tables|linked APF/);
  }
  const swapped = Buffer.concat([table, rows[1], rows[0], ...rows.slice(2)]);
  for (const bad of [swapped, report.subarray(0, -1), Buffer.concat([report, Buffer.of(0)])]) {
    assert.throws(() => checkApfLinked(bad), /linked APF/);
  }
});
