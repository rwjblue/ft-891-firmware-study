import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkMcasp, mcaspTrial } from "../../tools/dsp/mcasp.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const seeds = [0, 0x5a5a5a5a];
const trials = seeds.map(seed => [...mcaspTrial(seed)]);
const rows = trials.flat(), report = Buffer.concat(rows);

function events(row: Buffer): number[][] {
  return Array.from({ length: row[0] / 8 }, (_, i) => [row.readUInt32LE(1 + 8 * i), row.readUInt32LE(5 + 8 * i)]);
}

test("McASP0 enables three modules, updates the GPIO mux settings, then resets RX and TX", () => {
  for (const [i, trial] of trials.entries()) {
    const reset = trial[0];
    assert.equal(reset[0], 144);
    assert.equal(reset.length, 145);
    assert.deepEqual(events(reset), [
      [0x81e27a1c, 3], [0x81e27120, 1], [0x01e27128, 0], [0x01e2781c, 3],
      [0x81c10a00, 3], [0x81c10120, 1], [0x01c10128, 0], [0x01c10800, 3],
      [0x81c10a04, 3], [0x81c10120, 1], [0x01c10128, 0], [0x01c10804, 3],
      [0x01c14120, i ? 0x5858588a : 0x08080880], [0x81c14120, i ? 0x5818181a : 0x08181810],
      [0x01c14128, i ? 0x5a5a4a5a : 0x4000], [0x81c14128, i ? 0x115a4a5a : 0x11004000],
      [0x81d00060, 0], [0x81d000a0, 0],
    ]);
  }
});

test("McASP0 preserves the top bit of PINMUX0 but replaces the top byte of PINMUX2", () => {
  const [reset] = mcaspTrial(0xffffffff);
  assert.deepEqual(events(reset).slice(12, 16), [
    [0x01c14120, 0xf8f8f88f], [0x81c14120, 0xf818181f],
    [0x01c14128, 0xffff4fff], [0x81c14128, 0x11ff4fff],
  ]);
});

// Each 64-row block starts with bare DATA flags, then all other bits set,
// then one unrelated bit at a time on alternating RX and TX sides.
function expectedStatus(index: number): number[] {
  const [rx, tx] = [[0, 0], [0, 32], [32, 0], [32, 32]][Math.floor(index / 64)];
  const slot = index % 64;
  if (slot === 0) return [rx, tx];
  if (slot === 1) return [rx + 0xffffffdf, tx + 0xffffffdf];
  const bit = Math.floor(slot / 2) - 1;
  const mask = 2 ** (bit < 5 ? bit : bit + 1);
  return slot % 2 ? [rx, tx + mask] : [rx + mask, tx];
}

test("INT8 logs all 256 status pairs in order, wrapping, rewriting or skipping the counter", () => {
  for (const trial of trials) {
    assert.equal(trial.length, 257);
    const seen = new Set<string>();
    for (const [index, row] of trial.slice(1).entries()) {
      const [rx, tx] = expectedStatus(index);
      const count = Math.min(index, 63);
      const log = [
        [0x01d00080, rx], [0x91835db4, rx], [0x01d000c0, tx], [0x11835db4, rx], [0x91835db8, tx],
      ];
      if (index < 128) {
        const before = index === 0 ? 0xffffffff : Math.min(index - 1, 63);
        log.push([0x11835db0, before], [0x91835db0, count]);
      }
      log.push([0x81800044, 0x20000000]);
      assert.equal(row[0], 8 * log.length);
      assert.equal(row.length, 1 + row[0] + 12);
      assert.deepEqual(events(row), log, `status pair ${index}`);
      const state = row.subarray(1 + row[0]);
      const pair = [state.readUInt32LE(4), state.readUInt32LE(8)];
      assert.equal(state.readUInt32LE(), count);
      assert.deepEqual(pair, [rx, tx]);
      seen.add(pair.join(","));
    }
    assert.equal(seen.size, 256);
  }
});

test("checkMcasp accepts the complete two-seed report, including an offset Uint8Array view", () => {
  // Synthetic mcasp_trial() at a5b368e3, not probe output.
  assert.equal(rows.length, 514);
  assert.equal(report.length, 35_618);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "18c0440c2919f4fd9306cf62182d5b94d5452658db3f7803bebdd71f63c66c84");
  assert.equal(framedRecordSha256(rows), "6ad8158b7042f2b6439ce92346bd8884aa4d92f9afdcecd7e96f8ebbf4cf52ac");
  checkMcasp(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkMcasp(padded.subarray(1, -1));
});

test("checkMcasp rejects corrupt lengths, access tags, mux, counter, status, acknowledgement and state", () => {
  const offsets = [0];
  for (const row of rows) offsets.push(offsets.at(-1)! + row.length);
  for (const [index, pos, mask = 1] of [
    [0, 0], [0, 5], [0, 109], [0, 132, 0x80], // Prefix, PSC, mux, reset store tag.
    [1, 45], [1, 53], [65, 49], [65, 53], // Counter wrap and unchanged store.
    [129, 13], [129, 29], [257, 117], [513, 45], // RX save, reload, second mux read, final ACK.
    [1, 65], [128, 76, 0x80], [255, 56, 0x80], [513, 60, 0x80], // Snapshot count and status bit 31.
  ]) {
    const bad = Buffer.from(report);
    bad[offsets[index] + pos] ^= mask;
    assert.throws(() => checkMcasp(bad), {
      message: `unexpected McASP0 INT8 result at step ${index % 257} (seed ${seeds[Math.floor(index / 257)]})`,
    });
  }
});

test("checkMcasp rejects reordered events, records and seeds, truncation and trailing bytes", () => {
  const swapped = Buffer.from(rows[1]);
  swapped.set(rows[1].subarray(25, 33), 17);
  swapped.set(rows[1].subarray(17, 25), 25);
  assert.throws(() => checkMcasp(Buffer.concat(rows.with(1, swapped))), /INT8 result at step 1 /);
  assert.throws(() => checkMcasp(Buffer.concat([rows[1], rows[0], ...rows.slice(2)])), /INT8 result at step 0 /);
  assert.throws(() => checkMcasp(Buffer.concat([...trials[1], ...trials[0]])), /INT8 result at step 0 /);
  assert.throws(() => checkMcasp(Buffer.concat(trials[0])), /INT8 result at step 0 \(seed 1515870810\)/);
  assert.throws(() => checkMcasp(report.subarray(0, -1)), /INT8 result at step 256 \(seed 1515870810\)/);
  assert.throws(() => checkMcasp(Buffer.concat([report, Buffer.of(0)])), /unexpected trailing INT8 data/);
});
