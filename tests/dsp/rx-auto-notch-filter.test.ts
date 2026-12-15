import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRxAutoNotchFilter, rxAutoNotchFilterTrials } from "../../tools/dsp/rx-auto-notch-filter.ts";
import { syntheticRxAutoNotchFilterReport } from "./rx-auto-notch-filter-fixtures.ts";

const recordBytes = 68;

test("automatic notch filter matches both independent complete synthetic block fixtures", () => {
  const report = syntheticRxAutoNotchFilterReport();
  assert.equal(report.length, 136);
  // The wrapped block includes an extra cursor reset and the warm counter reread/store.
  // The other block includes one fewer clamp store.
  assert.deepEqual([report.readUInt32LE(), report.readUInt32LE(recordBytes)], [1490866, 1490836]);
  assert.deepEqual(checkRxAutoNotchFilter(report), { blocks: 2, samples: 192, weightUpdates: 24576 });
});

test("automatic notch uses the next cursor sample and retains the new weights, residual, and history", () => {
  const [warm, steady] = [...rxAutoNotchFilterTrials()];
  const bankWords = (bank: Buffer, offsets: number[]) => offsets.map(at => bank.readUInt32LE(at));
  const offsets = [0xc, 0x408, 0xb0c, 0xc8c, 0xe0c, 0x40c, 0x410, 0x60c, 0x78c, 0, 0x90c, 0xb08, 0xe14];
  assert.deepEqual([warm.bank.readUInt16LE(4), steady.bank.readUInt16LE(4)], [95, 224]);
  assert.deepEqual([warm.bank.readUInt16LE(8), steady.bank.readUInt16LE(8)], [20000, 20000]);
  assert.deepEqual(bankWords(warm.bank, offsets), [
    0x3f600000, 0xbef00000, 0xbef00000, 0x3e600000, 0x3cf5c28f, 0xbe88dbf8, 0x3f25d8c7,
    0xc0ac0a89, 0x40b30a89, 0xc02a8dc2, 0x3ef00000, 0xbf500000, 0,
  ]);
  assert.deepEqual(bankWords(steady.bank, offsets), [
    0x3e9c0000, 0x3da00000, 0xbe800000, 0xbef00000, 0x3b449ba6, 0xb856a570, 0x3859fcc3,
    0xbf096bf5, 0x3d8b5fa8, 0x3d7256a7, 0xbee40000, 0xbf180000, 0x3f800000,
  ]);
  // Sample zero uses the incoming gain. The lower clamp preserves the output
  // multiply's negative zero; the upper ramp uses 0.875, 0.9375, then 1.0.
  const outputOffsets = [0, 4, 8, 380];
  assert.deepEqual(bankWords(warm.output, outputOffsets), [0xbfeafdd4, 0, 0x80000000, 0x80000000]);
  assert.deepEqual(bankWords(steady.output, outputOffsets), [0x3d73e766, 0xbe557463, 0xbcacae14, 0x3d7256a7]);
});

test("automatic notch filter rejects changed, reordered, truncated, or trailing records", () => {
  const report = syntheticRxAutoNotchFilterReport();
  for (const [at, error] of [
    [0, /block 0 ordered accesses/],
    [4, /block 0 ordered accesses/],
    [36, /block 0 guarded state/],
    [recordBytes + 4, /block 1 ordered accesses/],
    [report.length - 1, /block 1 guarded state/],
  ] as const) {
    const corrupted = Buffer.from(report);
    corrupted[at] ^= 1;
    assert.throws(() => checkRxAutoNotchFilter(corrupted), error);
  }
  assert.throws(() => checkRxAutoNotchFilter(Buffer.concat([report.subarray(recordBytes), report.subarray(0, recordBytes)])),
    /block 0 ordered accesses/);
  assert.throws(() => checkRxAutoNotchFilter(report.subarray(0, recordBytes)), /block 1 ordered accesses/);
  assert.throws(() => checkRxAutoNotchFilter(report.subarray(0, -1)), /block 1 guarded state/);
  assert.throws(() => checkRxAutoNotchFilter(Buffer.concat([report, Buffer.of(0)])), /trailing/);
});
