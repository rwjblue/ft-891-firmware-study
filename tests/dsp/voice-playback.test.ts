import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { afPlayback, checkPlayback, playbackBlock, playbackTrials, rxHook } from "../../tools/dsp/voice-playback.ts";
import { Voice } from "../../tools/dsp/voice.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const trials = [...playbackTrials()];
const seed = Buffer.concat(trials);
const report = Buffer.concat([seed, seed]);

type Access = [address: number, width: number, data: number];
function accesses(bytes: Buffer): Access[] {
  const result: Access[] = [];
  for (let offset = 0; offset < bytes.length;) {
    const width = bytes[offset + 4];
    assert.ok(width === 2 || width === 4);
    result.push([bytes.readUInt32LE(offset), width, bytes.readUIntLE(offset + 5, width)]);
    offset += 5 + width;
  }
  return result;
}

function uartSnapshot(status: number | null, left = 0, right = 0): Buffer {
  const empty = Buffer.alloc(21);
  empty[2] = left;
  empty[12] = right;
  if (status === null) return empty;
  empty[20] = 12;
  return Buffer.concat([empty, Buffer.of(4, 3, 0, 0xc7, 4, 1, 4, 3, 0, status, 4, 1)]);
}

const afBlocks = [0, 1, 5, 11, 12];

test("playbackTrials matches the public Python records and both seeds' report", () => {
  // tools/dsp_voice_model.py at 8d1cd6d2; no private inputs or Python runtime needed.
  assert.equal(trials.length, 301);
  assert.equal(seed.length, 64033);
  assert.equal(report.length, 128066);
  assert.deepEqual(trials.slice(-5).map(row => row.length), [903, 1051, 1551, 2301, 2363]);
  assert.equal(framedRecordSha256(trials), "b0aee6055256e14f4f96dc1b656486b3d7c961a1956fb8d9016a864af5477363");
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "226fd32e8b12d0f0eee2110a3f7163bc54e07b2707da368db567daef0b75e629");
});

test("playbackBlock checks only the leading lane for the marker and preserves ordered accesses", () => {
  const voice = new Voice();
  assert.equal(voice.parse(0x2264, 0), null);
  voice.query(); // Isolate dispatch accesses from setup and parsing.
  let addr = 0x60280000;
  for (const lane of [1, 2, 3]) {
    const block = [1, 2, 3, 4];
    const floatWords = [0x38000100, 0x38800100, 0x38c00180, 0x39000100];
    block[lane] = -1;
    floatWords[lane] = 0xb8000100;
    const row = playbackBlock(voice, false, addr, block);
    assert.equal(row.at(-22), 1);
    assert.deepEqual(row.subarray(-21), uartSnapshot(null));
    assert.deepEqual(accesses(row.subarray(0, -22)), [
      [0x11833310, 2, 4], [0x1181ec30, 4, 0x1180adf6], [0x1183330c, 4, addr],
      [addr, 2, 1], [0x9183330c, 4, addr + 8],
      ...block.flatMap((sample, i) => [
        [addr + 2 * i, 2, sample & 0xffff],
        [0x11833304, 4, 0x3f800000],
        [0x91825ea0 + 4 * i, 4, floatWords[i]],
      ]),
    ]);
    addr += 8;
  }
  const done = playbackBlock(voice, false, addr, [-1]);
  assert.equal(done.at(-34), 0);
  assert.deepEqual(done.subarray(-33), uartSnapshot(0x22));
  assert.deepEqual([voice.cached, voice.stage], [0, 0]);
  assert.deepEqual(accesses(done.subarray(0, -34)), [
    [0x11833310, 2, 4], [0x1181ec30, 4, 0x1180adf6], [0x1183330c, 4, addr],
    [addr, 2, 0xffff], [0x11833308, 2, 2], [0x91833310, 2, 0],
    [0x9183220e, 2, 3], [0x9183209a, 2, 0], [0x91833300, 2, 0],
  ]);
});

test("playbackBlock preserves signed zero and rounds the normalized sample before gain", () => {
  for (const [level, expected] of [
    [0, [0x80000000, 0x80000000, 0, 0]],
    [37, [0xbebd721f, 0xb73d721f, 0x3ebd70a4, 0]],
    ...[100, 101, 255].map(level => [level, [0xbf800100, 0xb8000100, 0x3f800000, 0]] as const),
  ] as const) {
    const voice = new Voice();
    voice.parse(0x2000 | level, 0x8000);
    const row = playbackBlock(voice, false, 0x60180000, [-32768, -1, 32767, 0]);
    assert.equal(row.at(-22), 1);
    const output = accesses(row.subarray(0, -22))
      .filter(([addr]) => addr >= 0x91825ea0 && addr < 0x91825eb0).map(([, , data]) => data);
    assert.deepEqual(output, expected);
  }
});

test("rxHook rejects unmodeled erase and stop-recording stages", () => {
  const voice = new Voice();
  voice.parse(0x3000, null);
  assert.throws(() => rxHook(voice, null, [], 0x11825ea0), /unmodeled DVS route/);
  voice.parse(0x1000, 0xffff);
  voice.parse(0, null);
  assert.throws(() => rxHook(voice, null, [], 0x11825ea0), /unmodeled DVS route/);
});

test("afPlayback leaves unplayed floats and guards untouched and services UART after the window", () => {
  for (const blocks of afBlocks) {
    const record = afPlayback(blocks);
    const uart = blocks === 0 ? uartSnapshot(0x42, 0, 3) : blocks === 12 ? uartSnapshot(null) : uartSnapshot(0x22, 3);
    assert.deepEqual(record.subarray(-uart.length), uart);
    const imageStart = record.length - uart.length - 200;
    assert.deepEqual(accesses(record.subarray(imageStart - 9, imageStart)), [[0x11835c28, 4, 0x13579bdf]]);
    assert.equal(record.readUInt32LE(imageStart), 0x4f21ffff);
    for (let i = 0; i <= 48; i++) {
      assert.equal(record.readUInt32LE(imageStart + 4 * (i + 1)) === 0x4f220000 + i, i >= 4 * blocks);
    }
    let previous = -1;
    for (let block = 0; block < 12; block++) {
      const dest = 0x11835928 + 16 * block;
      const pattern = Buffer.alloc(5);
      pattern.writeUInt32LE(dest);
      const argument = pattern.subarray(0, 4);
      const at = record.indexOf(argument);
      assert.ok(at > previous);
      assert.equal(record.lastIndexOf(argument), at);
      previous = at;
      pattern.writeUInt32LE(dest + 0x80000000);
      pattern[4] = 4;
      const store = record.indexOf(pattern);
      assert.equal(store !== -1, block < blocks);
      assert.equal(record.lastIndexOf(pattern), store);
    }
  }
});

test("playbackTrials takes idle routes for stages 0 and 2 and arms repeat sources only in TX", () => {
  for (const [group, channel] of [0, 2, 4, 15, 0, 2, 4, 15].entries()) {
    const first = 37 * group;
    const source = group >= 4 ? channel + 1 : 0;
    assert.deepEqual(trials[first + 3].subarray(-33), uartSnapshot(0x20 | channel, source));
    for (const [index, stage, uart] of [
      [4, 0, uartSnapshot(null, source)],
      [35, 0, uartSnapshot(0x40 | channel, 0, source)],
      [36, 2, uartSnapshot(null)],
    ] as const) {
      const row = trials[first + index];
      assert.deepEqual(row.subarray(-uart.length), uart);
      assert.equal(row.at(-uart.length - 1), 0);
      assert.deepEqual(accesses(row.subarray(0, -uart.length - 1)).slice(-2), [
        [0x11833310, 2, stage], [0x1181ec20 + 4 * stage, 4, 0x1180ae60],
      ]);
    }
  }
});

test("checkPlayback accepts a bounded view and rejects the historical corruptions", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkPlayback(padded.subarray(1, -1)), { records: 602 });
  for (const [offset, mismatch] of [
    [367, "record 0 (seed=0x0)"], // First block's last float byte, before the return flag.
    [128043, "record 300 (seed=0x5a5a5a5a)"], // Final AF window's trailing guard word.
    [127845, "record 300 (seed=0x5a5a5a5a)"], // Final AF window's leading guard word.
  ] as const) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkPlayback(bad), { message: `unexpected DVS playback ${mismatch}` });
  }
});

test("checkPlayback rejects reordered records, a missing seed, truncation and trailing bytes", () => {
  const reordered = Buffer.concat([trials[1], trials[0], ...trials.slice(2), seed]);
  assert.throws(() => checkPlayback(reordered), { message: "unexpected DVS playback record 0 (seed=0x0)" });
  assert.throws(() => checkPlayback(seed), { message: "unexpected DVS playback record 0 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkPlayback(report.subarray(0, -1)),
    { message: "unexpected DVS playback record 300 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkPlayback(Buffer.concat([report, Buffer.of(0x78)])), { message: "extra DVS playback records" });
});
