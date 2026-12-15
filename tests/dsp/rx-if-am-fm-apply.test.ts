import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxIfAmFmApply, rxIfAmFmApplyBlocks } from "../../tools/dsp/rx-if-am-fm-apply.ts";
import { parseToml } from "../../tools/toml.ts";

const rows = Array.from(rxIfAmFmApplyBlocks(), row => row.data);
const report = Buffer.concat(rows);
const counts = { blocks: 10, sections: 85, copyOnlyBlocks: 1, inPlaceBlocks: 5 };
const schedule = [0, 1, 1, 2, 2, 7, 9, 15, 24, 24];
const sectionStart = 62, sectionBytes = 165, snapshotBytes = 1024;
const outputCopy = (i: number) => sectionStart + sectionBytes * schedule[i];
const snapshot = (row: Buffer) => row.subarray(row.length - snapshotBytes);
const args = (row: Buffer, at: number, count: number) =>
  Array.from({ length: count }, (_, i) => row.readUInt32LE(at + 5 + 4 * i));

test("RX IF AM/FM application pins the complete RX report schedule", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-if-am-fm-apply"], { group: "rx", route: "check", bytes: 27025, counts });
  assert.deepEqual(rows.map(row => row.length), [1300, 1465, 1465, 1630, 1630, 2455, 2785, 3775, 5260, 5260]);
  assert.equal(report.length, 27025);
  assert.deepEqual(checkRxIfAmFmApply(report), counts);
});

test("RX IF AM/FM application alternates work blocks and advances the three prepared pointers", () => {
  const cold = new Set([0, 1, 2, 7]);
  const inPlace = new Set([1, 2, 5, 8, 9]);
  for (const [i, row] of rows.entries()) {
    const input = cold.has(i) ? 0x11830000 : 0x11830100;
    const output = inPlace.has(i) ? input : cold.has(i) ? 0x11830100 : 0x11830000;
    assert.equal(row.readUInt32LE(0), 0x118036e4);
    assert.deepEqual(args(row, 0, 8), [0x11800000, 0x11835d20, schedule[i], 0x11830400, 0x11830600, 0x11830800, input, output]);
    assert.equal(row.readUInt32LE(37), 0x11817180);
    assert.deepEqual(args(row, 37, 5), [0x11803704, 0x11835be0, 0x11835be8, input, 128]);
    for (let j = 0; j < schedule[i]; j++) {
      const at = sectionStart + j * sectionBytes;
      assert.equal(row.readUInt32LE(at), 0x11811aa8);
      assert.deepEqual(args(row, at, 8), [0x11803750, 0x11835be0, j % 2 ? 0x11835c68 : 0x11835be8,
        0x11830400 + 12 * j, 0x11830600 + 8 * j, 0x11830800 + 8 * j, j % 2 ? 0x11835be8 : 0x11835c68, 32]);
    }
    const copy = outputCopy(i);
    assert.equal(row.readUInt32LE(copy), 0x11816c20);
    assert.deepEqual(args(row, copy, 5), [0x118037ac, 0x11835be0, output, schedule[i] % 2 ? 0x11835c68 : 0x11835be8, 128]);
    const final = snapshot(row), outAt = output === 0x11830000 ? 8 : 152;
    assert.deepEqual(final.subarray(outAt, outAt + 128), row.subarray(copy + 25, copy + 153));
  }
});

test("RX IF AM/FM application preserves copy-only words and carries live history into silence", () => {
  // The zero-section path is two raw copies, not floating-point arithmetic.
  const raw = Buffer.from("000000804523c17f010000000100803f".repeat(8), "hex");
  assert.deepEqual(snapshot(rows[0]).subarray(8, 136), raw);
  assert.deepEqual(snapshot(rows[0]).subarray(152, 280), raw);
  const floats = (data: Buffer, at: number, n: number) => Array.from({ length: n }, (_, i) => data.readFloatLE(at + 4 * i));
  const cold = snapshot(rows[1]), silent = snapshot(rows[2]);
  // For the cold one-section block: b=[1/2, 1/128, -3/256], a=[-1/64, 3/32].
  assert.deepEqual(floats(cold, 8, 4), [1 / 2, 1 / 64, -239 / 4096, -623 / 262144]);
  assert.deepEqual(floats(cold, 128, 2), [-1 / 4, 15 / 128]);
  assert.deepEqual(floats(cold, 808, 2), [271 / 8192, -57 / 4096]);
  assert.deepEqual(floats(silent, 8, 2), [271 / 8192, -7025 / 524288]);
  assert.deepEqual(silent.subarray(800, 808), Buffer.from("f8f9fafbfcfdfeff", "hex"));
  assert.deepEqual(silent.subarray(816, 824), Buffer.from("88898a8b8c8d8e8f", "hex"));
  // In the seeded two-section block each first sample uses its own history offset.
  const f = Math.fround, x = f(-30 / 83);
  const seeded = snapshot(rows[3]);
  assert.deepEqual(floats(seeded, 600, 4), [-1 / 64, 3 / 32, -3 / 128, 23 / 256]);
  assert.equal(seeded.readFloatLE(8), f(f(f(f(x / 2) + 1 / 512) * 9 / 16) + 2 / 512));
  assert.equal(seeded.readFloatLE(152), x); // Disjoint source is unchanged.
});

test("RX IF AM/FM application rejects changed stage/order, samples, histories, coefficients, guards and framing", () => {
  const offset = rows.slice(0, 3).reduce((total, row) => total + row.length, 0);
  const final = rows[3].length - snapshotBytes;
  for (const change of [13, 37 + 21, sectionStart + 17, sectionStart + sectionBytes + 33, sectionStart + 37,
    outputCopy(3) + 17, outputCopy(3) + 25, final - 4, final, final + 8, final + 296,
    final + 600, final + 808, final + 812, final + 1023]) {
    const corrupted = Buffer.from(report);
    corrupted[offset + change] ^= 1;
    assert.throws(() => checkRxIfAmFmApply(corrupted), /block 3 mismatch/);
  }
  const reversedStages = Buffer.from(report);
  const start = offset + sectionStart;
  const swap = report.subarray(start, start + 2 * sectionBytes);
  Buffer.concat([swap.subarray(sectionBytes), swap.subarray(0, sectionBytes)]).copy(reversedStages, start);
  assert.throws(() => checkRxIfAmFmApply(reversedStages), /block 3 mismatch/);
  assert.throws(() => checkRxIfAmFmApply(Buffer.concat([rows[0], rows[2], rows[1], ...rows.slice(3)])), /block 1 mismatch/);
  assert.throws(() => checkRxIfAmFmApply(report.subarray(0, -1)), /block 9 mismatch/);
  assert.throws(() => checkRxIfAmFmApply(Buffer.concat([report, Buffer.of(0)])), /extra RX IF AM\/FM application/);
});
