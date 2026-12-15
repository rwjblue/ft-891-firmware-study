import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkDma, dmaTrial } from "../../tools/dsp/dma.ts";

const seeds = [0, 0xa5a5a5a5];
const trials = seeds.map(seed => [...dmaTrial(seed)]);
const records = trials.flat();
const report = Buffer.concat(records);

function events(data: Buffer): number[][] {
  assert.equal(data.length % 8, 0);
  return Array.from({ length: data.length / 8 }, (_, i) => [data.readUInt32LE(8 * i), data.readUInt32LE(8 * i + 4)]);
}

function interrupt(record: Buffer): number[][] {
  assert.equal(record[0], record.length - 1);
  return events(record.subarray(1));
}

for (const [index, seed] of seeds.entries()) {
  const rows = trials[index];
  test(`EDMA seed ${seed}: channel requests preserve other bits before the PaRAM copies`, () => {
    const log = events(rows[0]);
    assert.equal(log.length, 72);
    const one = seed ? 0xa5a5a5a5 : 1, both = seed ? 0xa5a5a5a7 : 3;
    const rxQueue = seed ? 0xa5a5a5a0 : 0, txQueue = seed ? 0xa5a5a580 : 0;
    const cleared = seed ? 0xa5a405a5 : 0;
    assert.deepEqual(log.slice(0, 12), [
      [0x01c00348, seed], [0x81c00348, one],
      [0x01c00240, seed], [0x81c00240, rxQueue], [0x01c00240, rxQueue], [0x81c00240, rxQueue],
      [0x01c02260, seed], [0x81c02260, one],
      [0x01c04000, seed], [0x81c04000, cleared], [0x01c04000, cleared], [0x81c04000, cleared],
    ]);
    assert.deepEqual(log.slice(36, 48), [
      [0x01c00348, one], [0x81c00348, both],
      [0x01c00240, rxQueue], [0x81c00240, txQueue], [0x01c00240, txQueue], [0x81c00240, txQueue],
      [0x01c02260, one], [0x81c02260, both],
      [0x01c04020, seed], [0x81c04020, cleared], [0x01c04020, cleared], [0x81c04020, seed ? 0xa5a415a5 : 0x1000],
    ]);
  });

  test(`EDMA seed ${seed}: only linked RX slots signal completion; the peripheral never advances`, () => {
    const log = events(rows[0]);
    const copies = [...log.slice(12, 36), ...log.slice(48)];
    const port = 0x01d02000;
    // Slot, options, source, destination, B indexes, link offset in bytes.
    const slots = [
      [0,  0x000201, port, 0x118260a0, 0x40000, 0x500],
      [40, 0x100201, port, 0x118260a0, 0x40000, 0x520],
      [41, 0x100201, port, 0x118262a0, 0x40000, 0x500],
      [1,  0x000202, 0x11825ca0, port, 4, 0x540],
      [42, 0x000202, 0x11825ca0, port, 4, 0x560],
      [43, 0x000202, 0x11825da0, port, 4, 0x540],
    ];
    for (const [i, [slot, opt, src, dst, stride, link]] of slots.entries()) {
      const expected = [opt, src, 0x00400004, dst, stride, link, 0, 1]; // 64 four-byte transfers, one frame.
      assert.deepEqual(copies.slice(i * 8, i * 8 + 8),
        expected.map((word, j) => [0x81c04000 + slot * 32 + j * 4, word]), `slot ${slot}`);
    }
  });

  test(`INT5 seed ${seed}: initial buffer switch and pending bit zero gate`, () => {
    assert.equal(rows.length, 364);
    assert.deepEqual(interrupt(rows[1]), [
      [0x81e26018, 0x10000], [0x01c02268, 1], [0x81c02270, 1], [0x01c04024, 0x11825ca0],
      [0x11835d7c, 0], [0x91835d54, 0x11825da0], [0x11835e58, seed], [0x91835d7c, 1],
      [0x01c0400c, 0x118260a0], [0x91835d58, 0x118262a0],
    ]);
    assert.deepEqual(interrupt(rows[2]), [[0x81e26018, 0x10000], [0x01c02268, 0]]);
    assert.deepEqual(interrupt(rows[3]), [[0x81e26018, 0x10000], [0x01c02268, 0xfffffffe]]);
  });

  test(`INT5 seed ${seed}: unsigned buffer boundaries, count wrap and heartbeat polarity`, () => {
    const sources = [0, 0x11825ca0, 0x11825d9f, 0x11825da0, 0x11825da1, 0xffffffff];
    const destinations = [0, 0x118260a0, 0x1182629f, 0x118262a0, 0x118262a1, 0xffffffff];
    const heartbeat = [
      [0x91835e58, seed ? 0xa5a5a5a1 : 4], [0x91835d7c, 0], [seed ? 0x81e26094 : 0x81e26090, 0x4000000],
    ];
    const counts = [0, 99, 100, 0xfffffffe, 0xffffffff];
    const updates = [[[0x91835d7c, 1]], [[0x91835d7c, 100]], heartbeat, heartbeat, [[0x91835d7c, 0]]];
    for (let i = 0; i < 360; i++) {
      const tx = Math.floor(i / 30) % 6, rx = Math.floor(i / 5) % 6, tick = i % 5;
      assert.deepEqual(interrupt(rows[4 + i]), [
        [0x81e26018, 0x10000], [0x01c02268, i < 180 ? 1 : 0xffffffff], [0x81c02270, 1],
        [0x01c04024, sources[tx]], [0x11835d7c, counts[tick]], [0x91835d54, tx < 3 ? 0x11825da0 : 0x11825ca0],
        [0x11835e58, seed], ...updates[tick],
        [0x01c0400c, destinations[rx]], [0x91835d58, rx < 3 ? 0x118262a0 : 0x118260a0],
      ], `probe ${i}`);
    }
  });
}

test("checkDma accepts the complete synthetic report including a nonzero-offset Uint8Array view", () => {
  assert.equal(records.length, 728);
  assert.equal(report.length, 64_310);
  // Synthetic dma_trial() at 604bf092, not probe output.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "6cae873646e5b0cb1fd8ef86f3ffe510198c8133294ca55b59ebfae0f6fdb931");
  assert.deepEqual(checkDma(report), { records: 728 });
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkDma(padded.subarray(1, -1)), { records: 728 });
});

test("checkDma rejects bad setup, links, pointers, pending, timing and prefix lengths at the affected step", () => {
  const offsets = [0];
  for (const row of records) offsets.push(offsets.at(-1)! + row.length);
  for (const [step, byte] of [
    [0, 5], [0, 25 * 8 + 4], [0, 69 * 8 + 4], [1, 45], [3, 9], [6, 77], [727, -1],
    [1, 0], [2, 0], [6, 0], [727, 0], // Length bytes for all three prefix sizes and the last record.
    [3, 13], [364, 11], [368, 61], [370, 61], [370, 69], // Pending, store tag, count, flags and reset.
  ]) {
    const bad = Uint8Array.from(report);
    bad[offsets[byte < 0 ? step + 1 : step] + byte] ^= 1;
    assert.throws(() => checkDma(bad), {
      message: `unexpected EDMA/INT5 result at step ${step % 364} (seed ${seeds[Math.floor(step / 364)]})`,
    });
  }
});

test("checkDma rejects reordered records and trials, truncation and trailing bytes", () => {
  for (const step of [0, 4]) {
    const swapped = records.slice();
    [swapped[step], swapped[step + 1]] = [swapped[step + 1], swapped[step]];
    assert.throws(() => checkDma(Buffer.concat(swapped)), {
      message: `unexpected EDMA/INT5 result at step ${step} (seed 0)`,
    });
  }
  assert.throws(() => checkDma(Buffer.concat([...trials[1], ...trials[0]])), /EDMA\/INT5 result at step 0/);
  assert.throws(() => checkDma(report.subarray(0, -1)), /EDMA\/INT5 result at step 363 \(seed 2779096485\)/);
  assert.throws(() => checkDma(Buffer.concat([report, Buffer.of(0)])), /unexpected trailing EDMA\/INT5 data/);
});
