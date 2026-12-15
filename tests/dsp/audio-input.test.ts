import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkInput, inputBlock, inputTrial } from "../../tools/dsp/audio-input.ts";

const blocks = [...inputTrial()];
const report = Buffer.concat([...blocks, ...inputTrial()]);

type Access = [address: number, width: number, value: number];
function events(record: Buffer): Access[] {
  const result: Access[] = [];
  for (let at = 0; at < record.length;) {
    const width = record[at + 4];
    assert.ok(width === 2 || width === 4);
    result.push([record.readUInt32LE(at), width, record.readUIntLE(at + 5, width)]);
    at += 5 + width;
  }
  return result;
}

test("inputTrial matches the public Python first-slot report for each seed and both together", () => {
  assert.equal(blocks.length, 162);
  assert.equal(report.length, 216772);
  // Concatenated input_trial() records from tools/dsp_audio_model.py at 669111d4.
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  for (const start of [0, 108386]) {
    assert.equal(hash(report.subarray(start, start + 108386)),
      "aa4bf757362fce6e8e85913411c2be071689aacb5bcf5ec449c142394403daec");
  }
  assert.equal(hash(report), "33ef450ab20525f997d8f8211f210043f4f550ed3ceb94aaa54219d6dd7cb8d0");
});

test("inputTrial attacks once, reloads mute while held low and releases only on the rising edge", () => {
  const attack = [
    [0x91825c90, 2, 0], [0x91831a9a, 2, 1], [0x91831a80, 2, 0], [0x91831a9c, 2, 1],
    [0x91831a92, 2, 0], [0x91831a94, 4, 0], [0x11825c88, 2, 0],
  ];
  const release = [
    [0x11831a90, 2, 4], [0x91831a9c, 2, 0], [0x91831a80, 2, 94], [0x91831a9a, 2, 1],
    [0x91831a92, 2, 4], [0x91831a94, 4, 0x3f800000], [0x11825c88, 2, 1],
  ];
  for (const [i, block] of blocks.slice(0, 18).entries()) {
    const log = events(block), high = i < 2 ? 0 : 1;
    const mute = i < 2 ? 480 : Math.max(0, 16 - i) * 32;
    const gpio = [0, 0xfffffdff][i] ?? 0x200;
    assert.deepEqual(log.slice(0, log.findIndex(([a]) => a === 0x11835d58)), [
      [0x01e26020, 4, gpio], [0x11825c8a, 2, i === 1 || i === 2 ? 0 : 1],
      [0x91825c88, 2, high], [0x91825c8a, 2, high],
      ...(i === 0 ? attack : i === 2 ? release : []),
      [high ? 0x11825c9e : 0x91825c9e, 2, mute],
    ]);
    const countdown = Array.from({ length: Math.min(32, mute) }, (_, n) => mute - 1 - n);
    if (!high) countdown.unshift(480);
    assert.deepEqual(log.filter(([a]) => a === 0x91825c9e).map(([, , value]) => value), countdown);
    const reads = log.filter(([a]) => a >= 0x118260a0 && a < 0x118264a0);
    assert.equal(reads.length, i < 16 ? 0 : 32);
    assert.deepEqual(log.slice(-3), [
      [0x11835d78, 4, [99, 100][i] ?? i - 2], [0x91835d78, 4, i ? i - 1 : 100], [0x11825c86, 2, i % 2],
    ]);
  }
});

test("inputBlock carries the key, residual mute and wrapped count independently of bank and TX", () => {
  const controls = { gpio: 0x200, release: 6, block: 11, bank: 0, tx: 1 };
  const initial = { previous: 0, mute: 33, count: 100 };
  const first = inputBlock(initial, controls);
  assert.deepEqual(initial, { previous: 0, mute: 33, count: 100 });
  assert.deepEqual(first.state, { previous: 1, mute: 1, count: 0 });
  assert.deepEqual(events(first.bytes).at(-1), [0x11825c86, 2, 1]);
  const next = inputBlock(first.state, { ...controls, block: 0, bank: 1, tx: 0 });
  assert.deepEqual(next.state, { previous: 1, mute: 0, count: 1 });
  const log = events(next.bytes);
  assert.deepEqual(log.slice(4, 6), [[0x11825c9e, 2, 1], [0x11835d58, 4, 0x118262a0]]);
  assert.deepEqual(log.slice(11, 14), [[0x91826aa0, 4, 0], [0x91825c9e, 2, 0], [0x118262a8, 4, -7950014 >>> 0]]);
  assert.deepEqual(log.at(-1), [0x11825c86, 2, 0]);
  const low = inputBlock(next.state, { ...controls, gpio: 0 });
  assert.deepEqual(low.state, { previous: 0, mute: 448, count: 2 });
});

// The binary32 scale has significand 0xfffcf0 and exponent -24. Multiplication
// by a 24-bit integer is exact here; round once when packing the result.
function scaledWord(raw: number): number {
  if (raw === -8388608) return 0xbf7d70a4;
  if (raw === 8388607) return 0x3f7d70a4;
  const data = Buffer.alloc(4);
  data.writeFloatLE(raw * 0xfffcf0 / 2 ** 47);
  return data.readUInt32LE();
}

test("inputTrial stages only the first 24-bit slot at all 12 offsets in both banks", () => {
  const controls = blocks.slice(18);
  assert.equal(controls.length, 144);
  for (const [index, record] of controls.entries()) {
    const bank = index < 72 ? 0 : 1, block = Math.floor(index / 6) % 12;
    const mute = [0, 1, 31, 32, 33, 65535][index % 6];
    const rx = [0x118260a0, 0x118262a0][bank], base = [0x118264a0, 0x11826aa0][bank];
    const out = base + block * 128;
    const log = events(record);
    const start = log.findIndex(([a]) => a === 0x11825c9e);
    assert.deepEqual(log.slice(start, start + 7), [
      [0x11825c9e, 2, mute], [0x11835d58, 4, rx], [0x11825c98, 2, block],
      [0x11835d5c, 4, base], [0x11835d68, 4, base + 0x1800],
      [0x91835d6c, 4, out + 0x1800], [0x91835d60, 4, out],
    ]);
    const samples = log.slice(start + 7, -3);
    assert.equal(samples.length, 64);
    for (let i = 0; i < 32; i++) {
      const pair = samples.slice(2 * i, 2 * i + 2), dst = 0x80000000 + out + 4 * i;
      if (i < mute) {
        assert.deepEqual(pair, [[dst, 4, 0], [0x91825c9e, 2, mute - i - 1]]);
      } else {
        const raw = i === 0 ? -8388608 : i === 31 ? 8388607 : -8480016 + i * 530001 + block * 37 + bank;
        assert.deepEqual(pair, [[rx + 8 * i, 4, raw >>> 0], [dst, 4, scaledWord(raw)]]);
      }
    }
  }
});

test("checkInput counts both seed runs and verifies widths, edges, gate, data and the final TX read", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkInput(padded.subarray(1, -1)), { records: 324 });
  for (const [block, position] of [
    [0, 4], [1, 11], [2, 34], [2, 35], // GPIO width, previous key address, release width and value
    [15, -29], [16, 109], [16, 103], // last mute store, slot address, clipped sample
    [162, 5], [323, -1], // second seed's first GPIO and final TX flag
  ]) {
    const index = block % 162, seed = block < 162 ? 0 : 0x5a5a5a5a;
    const start = (seed ? 108386 : 0) + blocks.slice(0, index).reduce((sum, b) => sum + b.length, 0);
    const bad = Buffer.from(report);
    bad[start + (position < 0 ? blocks[index].length + position : position)] ^= 1;
    assert.throws(() => checkInput(bad), { message: `unexpected INT5 input at block ${index} (seed ${seed})` });
  }
});

test("checkInput rejects reordered blocks, missing seeds, truncation and trailing bytes", () => {
  const swapped = Buffer.concat([blocks[1], blocks[0], report.subarray(blocks[0].length + blocks[1].length)]);
  assert.throws(() => checkInput(swapped), { message: "unexpected INT5 input at block 0 (seed 0)" });
  assert.throws(() => checkInput(report.subarray(0, 108386)), { message: "unexpected INT5 input at block 0 (seed 1515870810)" });
  assert.throws(() => checkInput(report.subarray(0, -1)), { message: "unexpected INT5 input at block 161 (seed 1515870810)" });
  assert.throws(() => checkInput(Buffer.concat([report, Buffer.of(0)])), { message: "unexpected trailing INT5 input data" });
});
