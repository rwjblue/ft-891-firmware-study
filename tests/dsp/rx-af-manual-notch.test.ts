import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { afNotchBlocks, afNotchRoutes, checkRxAfManualNotch } from "../../tools/dsp/rx-af-manual-notch.ts";
import { parseToml } from "../../tools/toml.ts";

const routes = [...afNotchRoutes()], blocks = Array.from(afNotchBlocks(), row => row.data);
const report = Buffer.concat([...routes, ...blocks]);
const counts = { routes: 10, blocks: 10, sections: 54, bypassed: 4, held: 1, blended: 2 };
const sections = [0, 0, 6, 6, 6, 0, 0, 12, 12, 12];
const sectionAt = (i: number) => 12 + 224 * i;
const maskAt = (i: number) => sectionAt(sections[i]);
const sampleAt = (i: number) => maskAt(i) + 12;
const bankAt = (i: number, bank: number) => maskAt(i) + 220 + bank * 116;
const nearAt = (i: number) => maskAt(i) + 460;
const u32 = (data: Buffer, offset: number, size: number) =>
  Array.from({ length: size }, (_, i) => data.readUInt32LE(offset + 4 * i));

test("AF manual notch pins the RX catalog, report length and caller routing", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-af-manual-notch"], { group: "rx", route: "check", bytes: 17556, counts });
  assert.equal(report.length, 17556);
  assert.deepEqual(blocks.map(row => row.length), [518, 518, 1862, 1862, 1862, 518, 518, 3206, 3206, 3206]);
  assert.deepEqual(checkRxAfManualNotch(report), counts);
  for (const mode of [0, 1, 2, 3, 4, 7, 8, 9]) {
    assert.deepEqual(u32(routes[mode], 0, 7), [mode, 0, 0, 0x1180928c, 0x11800000, 0x11834d20, 0]);
  }
  assert.deepEqual(u32(routes[5], 0, 7), [5, 0, 0, 0x1180ca8c, 0x1180928c, 0x11834d20, 0x11835928]);
  assert.deepEqual(u32(routes[6], 0, 7), [6, 0x11809274, 0x11835928, 0x1180ca8c, 0x1180928c, 0x11834d20, 0x11835928]);
});

test("AF manual notch links six 48-word sections per bank and carries history into a silent block", () => {
  const cold = blocks[2], silent = blocks[3], previousOnly = blocks[4];
  const currentLinks = [0x1180ccd8, 0x1180ccf8, 0x1180cd18, 0x1180cd38, 0x1180cd58, 0x1180cd78];
  const previousLinks = [0x1180cdac, 0x1180cdd0, 0x1180cdf0, 0x1180ce10, 0x1180ce30, 0x1180ce50];
  for (let i = 0; i < 6; i++) {
    const frame = 0x118349e0, input = 0x11835928, base = 0x11832c78;
    const [work0, work1, current, previous] = [0x118349e8, 0x11834aa8, 0x11834b68, 0x11834c28];
    const srcs = [input, work0, work1, current, work0, work1];
    const dsts = [work0, work1, current, work0, work1, current];
    assert.deepEqual(u32(cold, sectionAt(i), 8), [currentLinks[i], frame, srcs[i], base + 32, base + 52,
      base + 64 + 8 * i, dsts[i], 48]);
    assert.deepEqual(u32(previousOnly, sectionAt(i), 8), [previousLinks[i], frame, i === 3 ? previous : srcs[i], base + 32,
      base + 52, base + 64 + 8 * i, i % 3 === 2 ? previous : dsts[i], 48]);
  }
  // For each cold stage y[0] is multiplied by 5/8 and y[1] picks up 13/64 of its input's x[0].
  assert.equal(cold.readFloatLE(sampleAt(2)), 15625 / 262144);
  assert.equal(cold.readFloatLE(sampleAt(2) + 4), 121875 / 1048576);
  // The late -1/2,+1/4 inputs give y[46]=-5/16, y[47]=7/128 at section 0.
  assert.deepEqual([cold.readFloatLE(bankAt(2, 0) + 64), cold.readFloatLE(bankAt(2, 0) + 68)], [91 / 1024, -39 / 2048]);
  // The next block supplies zero. The first stage then begins with s0 and s1 - a1*s0.
  assert.deepEqual([silent.readFloatLE(sectionAt(1) + 32), silent.readFloatLE(sectionAt(1) + 36)], [91 / 1024, -65 / 8192]);
});

test("AF manual notch bypass and hold-to-blend update only the expected state", () => {
  const raw = Buffer.from("000000804523c17f010000000100803f".repeat(12), "hex");
  for (const i of [0, 1, 5, 6]) assert.deepEqual(blocks[i].subarray(sampleAt(i), sampleAt(i) + 192), raw);
  assert.deepEqual(blocks.map((row, i) => row.readUInt32LE(maskAt(i))),
    [0, 0, 0x1f9, 0x1f9, 0x1f9, 4, 2, 0xfff9, 0x17ff9, 0x7ff9]);
  // A changed disabled command clears the cache halfword, not the ready flag or bank selector.
  for (const [i, bank] of [[5, 1], [6, 0]]) {
    assert.equal(blocks[i].readUInt16LE(bankAt(i, bank)), 0);
    assert.equal(blocks[i].readUInt16LE(bankAt(i, bank) + 112), bank + 1);
    assert.equal(blocks[i].readUInt16LE(nearAt(i) + 4), bank);
  }
  assert.deepEqual(u32(blocks[7], nearAt(7) + 8, 2), [407, 0x3e800000]);
  // 1/360 rounds to 93,207 ULPs per addition in this exponent range, over 48 samples.
  assert.deepEqual(u32(blocks[8], nearAt(8) + 8, 2), [407, 0x3e800000 + 48 * 93207]);
  assert.deepEqual(u32(blocks[9], nearAt(9) + 8, 2), [360, 0x3f800000]);
});

test("AF manual notch rejects altered routing, section order, ABI, state, guards or report framing", () => {
  const routeBytes = 280, block = 8;
  const start = routeBytes + blocks.slice(0, block).reduce((n, row) => n + row.length, 0);
  for (const local of [0, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, maskAt(block), sampleAt(block) - 1,
    sampleAt(block), bankAt(block, 0), bankAt(block, 1) + 52, bankAt(block, 1) + 108, bankAt(block, 1) + 112,
    nearAt(block) + 6, nearAt(block) + 8, nearAt(block) + 12, blocks[block].length - 1]) {
    const changed = Buffer.from(report);
    changed[start + local] ^= 1;
    assert.throws(() => checkRxAfManualNotch(changed), /block 8 mismatch/);
  }
  const wrongCaller = Buffer.from(report);
  wrongCaller[6 * 28 + 8] ^= 1;
  assert.throws(() => checkRxAfManualNotch(wrongCaller), /route 6 mismatch/);
  const reversed = Buffer.from(report);
  report.copy(reversed, start + sectionAt(0), start + sectionAt(1), start + sectionAt(2));
  report.copy(reversed, start + sectionAt(1), start + sectionAt(0), start + sectionAt(1));
  assert.throws(() => checkRxAfManualNotch(reversed), /block 8 mismatch/);
  assert.throws(() => checkRxAfManualNotch(Buffer.concat([...routes, blocks[1], blocks[0], ...blocks.slice(2)])), /block 0 mismatch/);
  assert.throws(() => checkRxAfManualNotch(report.subarray(28)), /route 0 mismatch/);
  assert.throws(() => checkRxAfManualNotch(report.subarray(0, -1)), /block 9 mismatch/);
  assert.throws(() => checkRxAfManualNotch(Buffer.concat([report, Buffer.of(0)])), /extra AF manual notch data/);
});
