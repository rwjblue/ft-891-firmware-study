import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkMemoryHelpers, memoryTrials } from "../../tools/dsp/memory-helpers.ts";

const fill = 0x11816780, copy = 0x11816c20, block = 0x11817180;
const records = [...memoryTrials()];
const good = Buffer.concat(records);

function unpack(data: Buffer) {
  const entry = data.readUInt32LE(), dst = data.readUInt32LE(4), b4 = data.readUInt32LE(8), n = data.readUInt32LE(12);
  const end = data.length - (entry === fill ? 1 : 2) * (n + 16) - 16;
  return {
    entry, dst, b4, n, events: data.subarray(16, end),
    result: [0, 4, 8, 12].map(i => data.readUInt32LE(end + i)),
    target: data.subarray(end + 16, end + 32 + n), source: data.subarray(end + 32 + n),
  };
}

const calls = records.map(unpack);

test("memory helpers use byte counts, guarded disjoint buffers and return with A4 at the destination", () => {
  assert.equal(calls.length, 202);
  assert.deepEqual([fill, copy, block].map(entry => calls.filter(c => c.entry === entry).length), [96, 86, 20]);
  for (const [index, call] of calls.entries()) {
    const { entry, dst, b4, n, result, target, source, events } = call;
    assert.deepEqual(result, [0x11800000, 0x11800000, 0x11835d20, dst]);
    const seed = index < 101 ? 0 : 0x5a;
    const expected = Buffer.from(Array.from({ length: n + 16 }, (_, i) => 64 + ((i ^ seed) % 64)));
    const count = entry === block ? 4 * Math.floor(n / 4) : n;
    if (entry === fill) {
      assert.equal(source.length, 0);
      expected.fill(b4 % 256, 8, 8 + n);
    } else {
      assert.ok(b4 + n + 8 <= dst - 8);
      const input = Buffer.from(Array.from({ length: n + 16 }, (_, i) => 128 + (37 * i + seed) % 128));
      if (entry === block) {
        assert.ok(n >= 16 && dst % 4 === 0 && b4 % 4 === 0);
        // Negative zero, one plus one ULP, a NaN payload and the smallest subnormal.
        input.set(Buffer.from("000000800100803f4523c17f01000000", "hex"), 8);
      }
      assert.deepEqual(source, input);
      expected.set(input.subarray(8, 8 + count), 8);
    }
    assert.deepEqual(target, expected);

    // Each stream must cover its span exactly once, in ascending address order.
    let reads = 0, writes = 0, idles = 0;
    for (let at = 0; at < events.length;) {
      if (events[at] === 0xff) {
        idles++;
        at++;
        continue;
      }
      const tag = events.readUInt32LE(at), width = events[at + 4];
      const store = tag >= 0x80000000;
      const offset = store ? writes : reads;
      assert.equal(tag, (store ? dst + 0x80000000 : b4) + offset);
      if (entry === fill) assert.ok(store && [1, 2, 4, 8].includes(width) && tag % width === 0);
      else assert.equal(width, entry === block ? 4 : 1);
      assert.deepEqual(events.subarray(at + 5, at + 5 + width), expected.subarray(8 + offset, 8 + offset + width));
      if (store) writes += width;
      else reads += width;
      at += 5 + width;
    }
    assert.deepEqual([reads, writes, idles], [entry === fill ? 0 : count, count, 2]);
  }
});

// One character per event: read, write, wider fill (width), or idle advance.
function order(entry: number, length: number, alignment = 0): string {
  const call = calls.find(c => c.entry === entry && c.n === length && c.dst % 8 === alignment);
  assert.ok(call);
  let order = "";
  for (let i = 0; i < call.events.length;) {
    if (call.events[i] === 0xff) {
      order += "|";
      i++;
    } else {
      const width = call.events[i + 4];
      if (entry === fill && width !== 1) order += width;
      else order += call.events[i + 3] & 128 ? "W" : "R";
      i += 5 + width;
    }
  }
  return order;
}

test("dsp_memset only aligns when bytes remain past the boundary and pairs doublewords", () => {
  assert.equal(order(fill, 0), "||");
  assert.equal(order(fill, 7, 1), "WWWWW|W|W");
  assert.equal(order(fill, 8, 1), "W24||W");
  assert.equal(order(fill, 38, 1), "W2488" + "W".repeat(13) + "|W|W");
  assert.equal(order(fill, 16), "88||");
  assert.equal(order(fill, 33), "8888||W");
});

test("dsp_memcpy separates short-copy return stores from the longer loop's read-ahead", () => {
  const r = (n: number) => "R".repeat(n), w = (n: number) => "W".repeat(n);
  assert.equal(order(copy, 0), "||");
  assert.equal(order(copy, 8), r(8) + "|" + w(8) + "|");
  assert.equal(order(copy, 23, 7), r(23) + w(7) + "|" + w(8) + "|" + w(8));
  assert.equal(order(copy, 24), r(16) + w(16) + r(8) + w(8) + "||");
  assert.equal(order(copy, 49, 1), r(17) + w(17) + r(24) + w(8) + r(8) + w(24) + "||");
});

test("dsp_copy_float_block with a delayed return skips residual bytes and stores before read eight", () => {
  for (const n of [16, 17, 18, 19]) assert.equal(order(block, n), "RRRRWWWW||");
  for (const n of [32, 35]) assert.equal(order(block, n), "RRRRRRRWRWWWWWWW||");
});

test("checkMemoryHelpers rejects changed arguments, events, returns, buffers, guards and record order", () => {
  // Synthetic memory_trials() in tools/dsp_memory_helpers_model.py, not stock output.
  assert.equal(createHash("sha256").update(good).digest("hex"),
    "0ab9df877d15e0e7164189288078bc3b2c973c8708fca53559d02df2ef5061b3");
  checkMemoryHelpers(good);
  const index = calls.findIndex(c => c.entry === copy && c.n === 8);
  const start = records.slice(0, index).reduce((sum, data) => sum + data.length, 0);
  const ret = 16 + 8 * 12 + 2;
  for (const field of [0, 4, 8, 12, 16, 20, 21, 64, 68, ret, ret + 4, ret + 8, ret + 12,
    ret + 16, ret + 24, ret + 39, ret + 40, ret + 48, ret + 63]) {
    const bad = Buffer.from(good);
    bad[start + field] ^= 1;
    assert.throws(() => checkMemoryHelpers(bad), { message: `unexpected DSP memory trial ${index}` });
  }
  const bad = Buffer.from(good);
  // Swap the first two reads without changing any final byte.
  bad.set(good.subarray(start + 22, start + 28), start + 16);
  bad.set(good.subarray(start + 16, start + 22), start + 22);
  assert.throws(() => checkMemoryHelpers(bad), /memory trial/);
  const swapped = records.toSpliced(1, 2, records[2], records[1]);
  assert.throws(() => checkMemoryHelpers(Buffer.concat(swapped)), /memory trial 1$/);
  assert.throws(() => checkMemoryHelpers(good.subarray(0, -1)), /memory trial 201$/);
  assert.throws(() => checkMemoryHelpers(Buffer.concat([good, Buffer.of(0)])), /extra DSP memory data/);
});
