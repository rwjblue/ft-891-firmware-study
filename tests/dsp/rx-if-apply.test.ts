import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxIfApply, rxIfApplyBlocks } from "../../tools/dsp/rx-if-apply.ts";
import { parseToml } from "../../tools/toml.ts";

const rows = [...rxIfApplyBlocks()].map(row => row.data);
const report = Buffer.concat(rows);
const expected = { blocks: 10, refreshes: 4, cascades: 6, bankSections: 81 };
const sectionBytes = 165, entryBytes = 17, snapshotBytes = 3042, returnBytes = 57;
const afterFirstPass = entryBytes + 9 * sectionBytes;
const snapshot = (b: Buffer) => b.subarray(b.length - snapshotBytes);
const state = (b: Buffer) => snapshot(b).subarray(148, 2164);
const controls = (b: Buffer) => b.subarray(b.length - 44, b.length - 16);
const argsAt = (b: Buffer, at: number, n: number) =>
  Array.from({ length: n }, (_, i) => b.readUInt32LE(at + 5 + 4 * i));

function addresses(b: Buffer, end: number): number[] {
  const ats = [];
  let i = afterFirstPass;
  for (; i < end; i += 5 + b[i + 4]) ats.push(b.readUInt32LE(i));
  assert.equal(i, end);
  return ats;
}

test("RX IF application pins the RX stock report size and complete block schedule", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-if-apply"], { group: "rx", route: "check", bytes: 154193, counts: expected });
  assert.deepEqual(rows.map(b => b.length), [6116, 6230, 6116, 19306, 6230, 19819, 19924, 19819, 25369, 25264]);
  assert.equal(report.length, 154193);
  assert.deepEqual(checkRxIfApply(report), expected);
});

test("RX IF application feeds nine fixed sections, an optional in-place cascade, then nine more sections", () => {
  for (const [i, b] of rows.entries()) {
    const input = i < 4 ? 0x11830000 : 0x11830100;
    assert.deepEqual(argsAt(b, 0, 3), [0x11800000, 0x11835d20, input]);
    assert.deepEqual(argsAt(b, entryBytes, 8),
      [0x11803320, 0x11835bb0, input, 0x11830f68, 0x11830fd8, 0x11831020, 0x11835bb8, 32]);
    assert.deepEqual(argsAt(b, entryBytes + 8 * sectionBytes, 8),
      [0x11803458, 0x11835bb0, 0x11835c38, 0x11830fc8, 0x11831018, 0x11831060, input, 32]);
    const secondPass = b.length - snapshotBytes - returnBytes - 9 * sectionBytes;
    assert.deepEqual(argsAt(b, secondPass, 8),
      [0x118035c8, 0x11835bb0, input, 0x11830f68, 0x11830fd8, 0x11831068, 0x11835bb8, 32]);
    assert.deepEqual(argsAt(b, secondPass + 8 * sectionBytes, 8),
      [0x118036d8, 0x11835bb0, 0x11835c38, 0x11830fc8, 0x11831018, 0x118310a8, input, 32]);
    if ([0, 1, 2, 4].includes(i)) {
      assert.ok(secondPass - afterFirstPass < 150);
    } else {
      const cascade = afterFirstPass + ([6, 8].includes(i) ? 144 : 30);
      assert.equal(b.readUInt32LE(cascade), 0x11802fa8);
      assert.deepEqual(argsAt(b, cascade, 5), [0x118035a8, 0x11835bb0, 0x1182db8c, input, input]);
      assert.deepEqual(argsAt(b, secondPass - 13, 2), [0x118035a8, 0x11835bb0]);
    }
  }
  // On the two cold blocks the first sample cannot depend on past samples or histories.
  // All nine first coefficients are powers-of-two fractions. Compare against a direct
  // product, allowing for the small binary32 roundoff over the 18 linked sections.
  const firstPassGain = 1 * (63 / 64) * (62 / 64) * (61 / 64) * (60 / 64) * (59 / 64) * (58 / 64) * (57 / 64) * (56 / 64);
  const bypass = (-30 / 83) * firstPassGain ** 2;
  assert.ok(Math.abs(snapshot(rows[0]).readFloatLE(8) - bypass) < 2 ** -24);
  assert.ok(Math.abs(snapshot(rows[3]).readFloatLE(8) - bypass * 10 ** .85) < 2 ** -20);
  assert.ok(snapshot(rows[2]).subarray(8, 136).some(Boolean)); // A silent input still has history.
  assert.ok(snapshot(rows[9]).subarray(8, 136).some(Boolean));
});

test("RX IF application refreshes on full shift mismatch, not on ready or repeated signed commands", () => {
  const hit = [0x91831064, 0x1183208e, 0x11835dfc, 0x11835e06];
  assert.deepEqual(addresses(rows[0], afterFirstPass + 30), hit);
  assert.deepEqual(addresses(rows[6], afterFirstPass + 144), [
    0x91831064, 0x1183208e, 0x11835dfc, 0x11835df4, 0x1183208e, 0x1182db8c, 0x1182db92, 0x1182db8c,
    0x91835e00, 0x1182d04c, 0x11835df8, 0x9182e360, 0x9182e35c, 0x1182db92, 0x1182d06c, 0x91835dfc,
    0x9182e364, 0x11835e06,
  ]);
  assert.deepEqual(addresses(rows[7], afterFirstPass + 30), hit);
  assert.deepEqual(addresses(rows[9], afterFirstPass + 30), hit);
  // Width row 3: 1639.625 - 8.5 + 50. Width row 6: 1679 - 4.375 - 70.
  const steps = [0, 0xc1aab611, 0xc1aab611, 0, 0x41ac71c7, 0x3e400000, 0x3de15714, 0x3de15714, 0x3dd71604, 0x3dd71604];
  assert.deepEqual(rows.map(b => state(b).readUInt32LE(2008)), steps);
  assert.deepEqual(rows.map(b => controls(b).readFloatLE(16)), [42.125, -327680, -327680, 42.125, 327670, 42.125, 50, 50, -70, -70]);
  assert.deepEqual(rows.map(b => controls(b).readUInt16LE(22)), [0, 0, 0, 1, 0, 0x100, 0x100, 0x100, 0xffff, 0xffff]);
  assert.deepEqual([0, 4].map(i => state(rows[i]).readFloatLE(2012)), [0, 1.125]);
  assert.notEqual(state(rows[6]).readUInt32LE(2012), state(rows[7]).readUInt32LE(2012));
});

test("RX IF application rejects changed arguments, controls, samples, histories, guards and order", () => {
  const first = rows.slice(0, 6).reduce((sum, row) => sum + row.length, 0), b = rows[6];
  for (const field of [1, entryBytes + 17, entryBytes + 37, afterFirstPass + 32, afterFirstPass + 149,
    afterFirstPass + 144 + 25 + 17, b.length - snapshotBytes + 8, b.length - snapshotBytes + 136,
    b.length - snapshotBytes + 148 + 628, b.length - snapshotBytes + 2168 + 332 - 8, b.length - 1]) {
    const corrupted = Buffer.from(report);
    corrupted[first + field] ^= 1;
    assert.throws(() => checkRxIfApply(corrupted), /block 6 mismatch/);
  }
  const reordered = Buffer.concat([rows[2], rows[1], rows[0], ...rows.slice(3)]);
  assert.throws(() => checkRxIfApply(reordered), /block 0 mismatch/);
  assert.throws(() => checkRxIfApply(report.subarray(0, -1)), /block 9 mismatch/);
  assert.throws(() => checkRxIfApply(Buffer.concat([report, Buffer.of(0)])), /extra RX IF application/);
});
