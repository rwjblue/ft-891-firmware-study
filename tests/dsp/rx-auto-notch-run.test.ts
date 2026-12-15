import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { checkRxAutoNotchRun, rxAutoNotchRunTrials } from "../../tools/dsp/rx-auto-notch-run.ts";

const records = Array.from(rxAutoNotchRunTrials(), row => row.data);
const report = Buffer.concat(records);
const counts = { blocks: 8, bypassBlocks: 2, linkedResets: 2, linkedSections: 48 };

function u32(record: Buffer, ...offsets: number[]): number[] {
  return offsets.map(offset => record.readUInt32LE(offset));
}

function sha(bytes: Buffer): Buffer { return createHash("sha256").update(bytes).digest(); }

test("DNF runner records pin cache, switch, counter, step and leakage independently", () => {
  assert.deepEqual(records.map(bytes => bytes.length), [568, 568, 580, 568, 568, 568, 568, 580]);
  assert.deepEqual(checkRxAutoNotchRun(report), counts);
  // Cache/counter after the linked updater, then actual switch target.
  assert.deepEqual(records.map(row => u32(row, 48, 52, 68)), [
    [0, 4, 0x118074d0], [0, 2, 0x11807344], [1, 0, 0x118074d4], [0x100, 3, 0x118072f8],
    [0x100, 3, 0x118072f8], [1, 2, 0x11807344], [1, 2, 0x11807344], [1, 0, 0x118074d4],
  ]);
  assert.deepEqual(records.map(row => {
    const start = row.length - 496;
    return u32(row, start, start + 4, start + 12);
  }), [
    [0, 1, 0x3f7f_fff8], [2, 0, 0x3dcc_cccd], [1, 0, 0x3f7f_fff8], [3, 0, 0x3f7f_fff8],
    [1, 1, 0x3dcc_cccd], [3, 0, 0x3f7f_fff8], [3, 1, 0x3f7f_fff8], [1, 0, 0x3f7f_fff8],
  ]);
});

test("DNF runner records both filter argument triples and conditionally replaces the input", () => {
  const bypass = records[0], enabled = records[3];
  // A4 bank, B4 input, A6 output. Neither input aliases a result.
  assert.deepEqual(u32(bypass, 340, 344, 348), [0x11822000, 0x118356e8, 0x11835868]);
  assert.deepEqual(u32(bypass, 396, 400, 404), [0x11822e1c, 0x118359e8, 0x11835b68]);
  // The unclipped bypass writes nothing. The other bypass clamps lanes 3 and 6
  // in every set of eight. The extended command writes all 48 samples.
  assert.deepEqual(u32(bypass, 464, 468), [0, 0]);
  assert.deepEqual(u32(records[1], 464, 468), [0x48484848, 0x4848]);
  assert.deepEqual(u32(enabled, 464, 468), [0xffffffff, 0xffff]);
  const prefiltered = Buffer.alloc(384);
  // Trial 0 starts at zero and advances by 11/32 modulo 16/32.
  // Inserting zeros and applying twice the input times (1/8)^3 gives this ramp.
  for (let i = 0; i < 48; i++) prefiltered.writeFloatLE(((11 * i) % 16) / 8192, 8 * i);
  assert.deepEqual(bypass.subarray(352, 384), sha(prefiltered));
  assert.deepEqual(bypass.subarray(408, 440), sha(prefiltered));
  const limited = Buffer.alloc(208, 0x27);
  for (let i = 0; i < 48; i++) {
    const at = 8 + 4 * i;
    if (i % 8 === 3) limited.writeUInt32LE(0xbf666666, at);
    else if (i % 8 === 6) limited.writeUInt32LE(0x3f666666, at);
    else limited.writeFloatLE(((11 * i + 1) % 16) / 32, at);
  }
  assert.deepEqual(records[1].subarray(472, 504), sha(limited));
  const result = Buffer.alloc(208, 0x27);
  // The two prepared even lanes sum to a ramp from -31/256, increment 6/256.
  for (let i = 0; i < 48; i++) result.writeFloatLE((6 * i - 31) / 256, 8 + 4 * i);
  assert.deepEqual(enabled.subarray(472, 504), sha(result));
});

test("DNF runner checker rejects changed routing, arguments, state or data and incomplete reports", () => {
  for (const offset of [48, 68, 72, 84, 108, 340, 348, 352, 400, 464, 472, 504, 536]) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkRxAutoNotchRun(bad), new RegExp(`trial 0 mismatch at record byte ${offset}`));
  }
  const reordered = Buffer.concat([records[1], records[0], ...records.slice(2)]);
  assert.throws(() => checkRxAutoNotchRun(reordered), /trial 0 mismatch/);
  assert.throws(() => checkRxAutoNotchRun(report.subarray(0, -1)), /trial 7 mismatch/);
  assert.throws(() => checkRxAutoNotchRun(Buffer.concat([report, Buffer.of(0)])), /trailing/);
});
