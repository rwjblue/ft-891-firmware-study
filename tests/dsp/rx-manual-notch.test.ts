import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxManualNotch, rxManualNotchBlocks } from "../../tools/dsp/rx-manual-notch.ts";
import { parseToml } from "../../tools/toml.ts";

const rows = Array.from(rxManualNotchBlocks(), row => row.data);
const report = Buffer.concat(rows);
const counts = { blocks: 11, sections: 60, bypassBlocks: 4, holdBlocks: 1, blendBlocks: 2 };
const sectionCounts = [0, 0, 0, 0, 6, 6, 6, 12, 12, 12, 6];
const sectionAt = (j: number) => 17 + j * 165;
const end = (i: number) => sectionAt(sectionCounts[i]);
const mask = (i: number) => rows[i].readUInt32LE(end(i) + 61);
const output = (i: number) => rows[i].subarray(end(i) + 73, end(i) + 201);
const bankAt = (i: number, bank: number) => end(i) + 217 + 232 * bank;
const near = (i: number) => end(i) + 689;
const bankResult = (i: number, nth: number) => rows[i].subarray(end(i) + 769 + 128 * nth, end(i) + 897 + 128 * nth);
const args = (i: number, j: number) => Array.from({ length: 8 }, (_, k) => rows[i].readUInt32LE(sectionAt(j) + 5 + 4 * k));

test("RX IF manual notch pins the complete RX report schedule", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-manual-notch"], { group: "rx", route: "check", bytes: 19826, counts });
  assert.deepEqual(rows.map(row => row.length), [786, 786, 786, 786, 1904, 1904, 1904, 3022, 3022, 3022, 1904]);
  assert.equal(report.length, 19826);
  assert.deepEqual(checkRxManualNotch(report), counts);
});

test("RX IF manual notch distinguishes AM bypass, zero low bits, and unready banks", () => {
  const raw = Buffer.from("000000804523c17f010000000100803f".repeat(8), "hex");
  for (let i = 0; i < 4; i++) assert.deepEqual(output(i), raw);
  assert.deepEqual([0, 1, 2, 3].map(mask), [0, 2, 4, 0]);
  assert.equal(rows[0].readUInt16LE(bankAt(0, 1) + 2), 0x123); // AM doesn't clear the cache.
  assert.equal(rows[1].readUInt16LE(bankAt(1, 0) + 2), 0);
  assert.equal(rows[2].readUInt16LE(bankAt(2, 1) + 2), 0); // 0x8000 has zero low bits.
  assert.equal(rows[3].readUInt16LE(bankAt(3, 0) + 2), 5); // Enabled word is not a ready bank.
});

test("RX IF manual notch shares each bank's coefficients across six live histories", () => {
  const currentLinks = [0x1180b3b4, 0x1180b3d2, 0x1180b3ee, 0x1180b40e, 0x1180b42e, 0x1180b44c];
  const previousLinks = [0x1180b4a4, 0x1180b4c8, 0x1180b4ea, 0x1180b50e, 0x1180b532, 0x1180b558];
  for (const [block, first, links, base, sample, result] of [
    [4, 0, currentLinks, 0x11832430, 0x118264a0, 0x11835be8],
    [6, 0, previousLinks, 0x11832430, 0x11826aa0, 0x11835c68],
    [7, 0, currentLinks, 0x11832518, 0x11826aa0, 0x11835be8],
    [7, 6, previousLinks, 0x11832430, 0x11826aa0, 0x11835c68],
  ] as const) {
    const destinations = [0x11835ae8, 0x11835b68, result];
    for (const [j, history] of [0x64, 0x6c, 0x74, 0xa4, 0xac, 0xb4].entries()) {
      const actual = args(block, first + j);
      assert.equal(actual[0], links[j]);
      assert.deepEqual(actual.slice(1), [0x11835ae0, j ? destinations[(j - 1) % 3] : sample,
        base + 0x24, base + 0x48, base + history, destinations[j % 3], 32]);
    }
  }
  // An impulse through b=[1/2, 1/8, -1/16], a=[-1/8, 1/16], zero history.
  assert.deepEqual([0, 1, 2].map(j => rows[4].readFloatLE(sectionAt(1) + 37 + 4 * j)), [.5, 3 / 16, -9 / 128]);
  assert.deepEqual([0, 1].map(j => output(4).readFloatLE(4 * j)), [1 / 64, 9 / 256]);
  // With zero new samples, the next first-section output starts with the previous s0.
  const s0 = rows[4].readUInt32LE(bankAt(4, 0) + 0x64);
  assert.notEqual(s0, 0);
  assert.equal(rows[5].readUInt32LE(sectionAt(1) + 37), s0);
  assert.equal(mask(6), 0x1f9); // Previous bank 0 only; its cached command is zero.
  assert.equal(rows[6].readUInt16LE(bankAt(6, 0) + 2), 0);
});

test("RX IF manual notch holds the previous result, then blends at the counter boundary", () => {
  assert.equal(mask(7), 0xfff9);
  assert.equal(rows[7].readUInt32LE(near(7) + 8), 2880);
  assert.equal(rows[7].readUInt32LE(near(7) + 12), 0x3e800000);
  assert.deepEqual(output(7), bankResult(7, 0));
  assert.notDeepEqual(output(7), bankResult(7, 1));
  assert.equal(mask(8), 0x17ff9);
  assert.equal(rows[8].readUInt32LE(near(8) + 8), 2880);
  // At .25 the increment rounds to 11651 ulps (2^-25). The first sample
  // uses .25 and the second uses .25 plus one increment; the final gain includes all 32.
  const f = Math.fround;
  assert.equal(rows[8].readUInt32LE(near(8) + 12), 0x3e85b060);
  for (const i of [0, 1]) {
    const gain = .25 + i * 11651 * 2 ** -25;
    const previous = bankResult(8, 0).readFloatLE(i * 4), current = bankResult(8, 1).readFloatLE(i * 4);
    assert.equal(output(8).readFloatLE(i * 4), f(f(current * gain) + f(previous * f(1 - gain))));
  }
  // An increment can overshoot unity. The next block then skips the previous bank.
  assert.equal(rows[9].readUInt32LE(near(9) + 12), 0x3f800361);
  assert.equal(rows[10].readUInt32LE(near(10) + 12), 0x3f800361);
  assert.equal(mask(10), 0x1f9);
  assert.deepEqual(output(10), bankResult(10, 0));
});

test("RX IF manual notch rejects altered links, banks, state, samples, order and framing", () => {
  const offset = rows.slice(0, 7).reduce((total, row) => total + row.length, 0);
  for (const change of [13, sectionAt(0) + 5, sectionAt(1) + 17, sectionAt(2) + 21, sectionAt(3) + 25,
    sectionAt(6) + 37, end(7) + 57, end(7) + 61, end(7) + 65, end(7) + 73, bankAt(7, 1) + 0x24,
    bankAt(7, 0) + 0x4c, bankAt(7, 1) + 0xb8, near(7) + 8, near(7) + 12, near(7) + 24, end(7) + 768,
    rows[7].length - 1]) {
    const corrupted = Buffer.from(report);
    corrupted[offset + change] ^= 1;
    assert.throws(() => checkRxManualNotch(corrupted), /block 7 mismatch/);
  }
  const reordered = Buffer.from(report);
  const at = offset + sectionAt(0);
  report.subarray(at + 165, at + 330).copy(reordered, at);
  report.subarray(at, at + 165).copy(reordered, at + 165);
  assert.throws(() => checkRxManualNotch(reordered), /block 7 mismatch/);
  assert.throws(() => checkRxManualNotch(Buffer.concat([rows[1], rows[0], ...rows.slice(2)])), /block 0 mismatch/);
  assert.throws(() => checkRxManualNotch(report.subarray(0, -1)), /block 10 mismatch/);
  assert.throws(() => checkRxManualNotch(Buffer.concat([report, Buffer.of(0)])), /extra RX IF manual notch data/);
});
