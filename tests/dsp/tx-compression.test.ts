import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { root } from "../../tools/dsp/gain-math.ts";
import { checkTxCompression, Compression, compressionTrials, divide } from "../../tools/dsp/tx-compression.ts";

const f = Math.fround;
const quiet = [0, 0, 0, 0];
const main = 0x11835ca8;
const state = 0x11832b58;
const store = 0x80000000;

function word(n: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(n);
  return bytes;
}

function bits(x: number): number {
  const bytes = Buffer.alloc(4);
  bytes.writeFloatLE(x);
  return bytes.readUInt32LE();
}

function tag(address: number, size = 4): Buffer {
  return Buffer.concat([word(address), Buffer.of(size)]);
}

function positions(data: Buffer, needle: Buffer): number[] {
  const offsets = [];
  for (let i = data.indexOf(needle); i !== -1; i = data.indexOf(needle, i + needle.length)) offsets.push(i);
  return offsets;
}

function floats(data: Buffer, offset: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => data.readFloatLE(offset + 4 * i));
}

// A window ends with 88 bytes of guarded state and two guarded four-sample blocks.
function ram(record: Buffer): Buffer {
  return record.subarray(-124, -48);
}

function outputs(record: Buffer, copy = false): number[] {
  return floats(record, record.length - (copy ? 20 : 36), 4);
}

test("divide keeps the sign and rounds finite TX quotients differently from host division", () => {
  for (const [x, y] of [[1, 0.125], [-7, -0.5], [0.5, 1], [3, -0.5], [7, -0.125]]) {
    assert.equal(divide(x, y), x / y);
  }
  // At 6.375, skipping the inner product's rounding changes +1 ULP to -1.
  for (const [x, y, delta] of [[1, 1.1, 1], [1, 2.4, -1], [0.106, 0.75, 1], [1, 6.375, 1]]) {
    assert.equal(bits(divide(x, y)), bits(f(x) / f(y)) + delta);
  }
  assert.equal(divide(0.1, 1), f(0.1));
  for (const [x, y] of [
    [1, 0], [1, Infinity], [NaN, 1], [1, NaN], [0, 1], [0.099, 1], [1, -0.124], [-7.01, 1], [1, 7.01],
  ]) {
    assert.throws(() => divide(x, y), /outside TX division trials/);
  }
});

test("only the lower threshold divides; copy resets gain but carries the held minimum", () => {
  const constant = [0.125, 0.125, 0.125, 0.125];
  for (const edge of [-1, 0, 1] as const) {
    for (const copy of [false, true]) {
      const compressor = new Compression(0, copy, edge);
      const first = compressor.window(constant);
      assert.equal(ram(first).readFloatLE(20), f(0.6));
      assert.equal(ram(first).readUInt32LE(36), bits(0.6) + edge);
      assert.equal(positions(first, word(0x1180a284)).length, edge < 0 ? 4 : 0);
      if (edge === 0) {
        const expected = copy ? [1 / 32, 2 / 32, 3 / 32, 4 / 32] : [0.25, 0.25, 0.25, 0.25];
        const second = compressor.window(constant);
        assert.deepEqual(outputs(first, copy), expected);
        assert.deepEqual(outputs(second, copy), expected);
        assert.equal(ram(second).readFloatLE(28), copy ? 0.125 : 1);
        // Reinitializing the minimum could give the same final value, but would store it again.
        assert.equal(second.includes(tag(store + state + 28)), false);
      }
    }
  }
});

test("an impulse returns exactly six samples later and equal gain takes the release path", () => {
  const compressor = new Compression(0, false);
  const first = compressor.window([1, 0, 0, 0]);
  assert.deepEqual(outputs(first), quiet);
  assert.equal(ram(first).readUInt16LE(46), 4);
  assert.deepEqual(floats(ram(first), 48, 7), [2, 0, 0, 0, 0, 0, 0]);
  const level = f(f(2.4) * f(Math.sqrt(f(4 / 7))));
  // For this ratio the quotient agrees with once-rounded host division.
  const target = f(f(0.106) / level);
  const step = f(0.125 * f(1 - target));
  assert.deepEqual(floats(ram(first), 16, 5), [step, level, f(target + step), target, target]);
  // Fetch the following input before updating the held minimum.
  assert.ok(first.includes(Buffer.concat([
    tag(store + main), word(0), tag(main + 4), word(0), tag(store + state + 28), word(bits(target)),
  ])));
  const second = compressor.window(quiet);
  assert.deepEqual(outputs(second), [0, 0, 2 * target, 0]);
  // On wrap, read slot zero and the scale factor before writing the new index.
  assert.ok(second.includes(Buffer.concat([
    tag(state + 48), word(bits(2)), tag(0x11835b2c), word(bits(1 / 7)), tag(store + state + 46, 2), Buffer.of(0, 0),
  ])));
  assert.equal(ram(second).readUInt16LE(46), 1);
  assert.deepEqual(floats(ram(second), 48, 7), Array(7).fill(0));
  assert.deepEqual(outputs(new Compression(0, false).window(quiet)), quiet);
  for (const count of [3, 5]) assert.throws(() => compressor.window(Array(count).fill(0)), /four TX samples/);
});

test("the seven-slot history wraps without touching state guards or the unselected block", () => {
  const seed = 0x5a5a5a5a;
  const blocks = [quiet, [1, 0, 0, 0], [0.125, -0.25, 0.375, -0.5], [0.13, -0.2, 0.07, 0.01], quiet, quiet, quiet];
  for (const copy of [false, true]) {
    const compressor = new Compression(seed, copy);
    const other = copy ? main : main + 16;
    const history = Array<number>(7).fill(0);
    for (const [i, samples] of blocks.entries()) {
      const record = compressor.window(samples);
      const events = record.subarray(0, -128);
      const guards = record.subarray(-128);
      samples.forEach((x, j) => { history[(4 * i + j) % 7] = f(2 * x); });
      assert.equal(ram(record).readUInt16LE(46), (4 * (i + 1)) % 7);
      assert.deepEqual(floats(ram(record), 48, 7), history);
      assert.equal(guards.readUInt32LE(0), seed ^ (state - 4));
      assert.equal(ram(record).readUInt32LE(0), 0x00250025);
      assert.deepEqual(floats(ram(record), 4, 3), [2, 0.5, 0.125]);
      assert.equal(guards.readUInt32LE(80), seed ^ (state + 76));
      assert.equal(guards.readUInt32LE(84), seed ^ (state + 80));
      assert.equal(guards.readUInt32LE(88), seed ^ (main - 4));
      assert.equal(guards.readUInt32LE(124), seed ^ (main + 32));
      for (let address = other; address < other + 16; address += 4) {
        assert.equal(guards.readUInt32LE(92 + address - main), seed ^ address);
        for (const flag of [0, store]) assert.equal(events.includes(tag(flag + address)), false);
      }
    }
  }
});

test("TX root calls preserve the two one-ULP corrections and save the unclamped gain", () => {
  const records = [...compressionTrials()];
  const data = Buffer.concat(records);
  for (const input of [0x3f1db6dc, 0x3b3b3ee7]) {
    const expected = bits(Math.sqrt(word(input).readFloatLE())) - 1;
    assert.deepEqual(root(input), [expected, null]);
    const call = data.indexOf(Buffer.concat([word(0x1180a234), word(input)]));
    assert.ok(call >= 0);
    // Link and argument, three saves, split/scale, three restores, then the result.
    assert.equal(data.readUInt32LE(call + 8 + 31 + 51 + 31), expected);
  }
  const first = records[48];
  const saves = positions(first, tag(store + 0x11835b20, 8));
  assert.deepEqual(saves.map(i => floats(first, i + 5, 2)), [[0, 1], [1, 1.125], [1, 1.125], [1, 1.125]]);
  assert.equal(ram(first).readFloatLE(24), 1);
});

test("checkTxCompression rejects changes to calls, accesses, carry, guards, record order and length", () => {
  const records = [...compressionTrials()];
  assert.equal(records.length, 136);
  const data = Buffer.concat(records);
  // Synthetic compression_trials() at 1061caf7, not probe output.
  assert.equal(data.length, 66_628);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "60b29012409c1be43b0442a3694fc08bc68724f173547cabd844729f82c5ad82");
  checkTxCompression(Uint8Array.from(data));
  const roots = positions(data, word(0x1180a234));
  const divisions = positions(data, word(0x1180a284));
  assert.equal(roots.length, 160);
  assert.equal(divisions.length, 84);
  const history = data.indexOf(tag(store + state + 48));
  const index = data.indexOf(tag(store + state + 46, 2));
  assert.ok(history >= 0 && index >= 0);
  for (const [trial, start, offsets] of [
    [0, 0, [0]], [48, roots[0], [0, 4, 70]], [48, history, [0, 4, 5]], [48, index, [5]],
    [49, divisions[0], [0, 4, 8, 12]], [135, data.length, [-128, -100, -50, -40, -20, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Uint8Array.from(data);
      bad[start + offset] ^= 1;
      assert.throws(() => checkTxCompression(bad), { message: `unexpected TX compression record ${trial}` });
    }
  }
  [records[48], records[49]] = [records[49], records[48]];
  assert.throws(() => checkTxCompression(Buffer.concat(records)), /TX compression record 48$/);
  assert.throws(() => checkTxCompression(data.subarray(0, -1)), /TX compression record 135$/);
  assert.throws(() => checkTxCompression(Buffer.concat([data, Buffer.of(0)])), /extra TX compression records/);
});
