import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxIfCascade, rxIfCascadeBlocks } from "../../tools/dsp/rx-if-cascade.ts";
import { words } from "../../tools/dsp/words.ts";
import { parseToml } from "../../tools/toml.ts";

const blocks = Array.from(rxIfCascadeBlocks(), row => row.data);
const report = Buffer.concat(blocks);
const tag = (addr: number, width = 0) => Buffer.concat([words(addr), Buffer.of(width)]);
const state = (i: number) => blocks[i].subarray(-2740, -724);
const output = (i: number) => blocks[i].subarray(-152, -24);
const f = Math.fround;

test("RX IF cascade report pins the RX group, complete schedule and exact extent", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  const counts = { blocks: 22, sections: 350, cosineSteps: 2112 };
  assert.deepEqual(catalog["rx-if-cascade"], { group: "rx", route: "check", bytes: 771028, counts });
  assert.equal(report.length, 771028);
  // Complete synthetic prediction derived independently of the TypeScript model.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "45e202d9611ba89672edd429676b46e24d6f0586e09425c2a2c755a02947450d");
  assert.deepEqual(checkRxIfCascade(report), counts);
});

test("zero steps leave unit cosines: the two single-section controls select different coefficients", () => {
  const scale = f(7.07945776);
  const input = blocks[0].subarray(-296, -168);
  assert.equal(input.readFloatLE(), 1);
  for (let j = 0; j < 32; j++) assert.equal(output(0).readFloatLE(j * 4), f(input.readFloatLE(j * 4) * scale));
  for (const [i, y0, y1] of [[1, 255 / 256, 1 / 512 + 255 / 32768], [2, 231 / 256, 25 / 512 + 26 * 231 / 65536]]) {
    assert.equal(output(i).readFloatLE(), f(y0 * scale));
    assert.equal(output(i).readFloatLE(4), f(y1 * scale));
  }
});

function occurrences(row: Buffer, pattern: Buffer): number {
  let count = 0;
  for (let at = row.indexOf(pattern); at >= 0; at = row.indexOf(pattern, at + pattern.length)) count++;
  return count;
}

test("both banks alternate the same buffers and advance their own triples, pairs and histories", () => {
  const sp = 0x11835d20 - 320, low = sp + 8, high = sp + 136;
  const counts = [[0, 0], [1, 0], [0, 1], [1, 2], [1, 2], [2, 1], [7, 7], [12, 12], [15, 15], [24, 24], [24, 24]];
  assert.equal(blocks.length, 22);
  assert.equal(occurrences(report, tag(0x11811aa8)), 350);
  for (const [index, [n, m]] of counts.entries()) {
    for (const relocated of [false, true]) {
      const i = index + (relocated ? 11 : 0), base = 0x1182db8c + (relocated ? 4096 : 0);
      const row = blocks[i];
      assert.equal(occurrences(row, tag(0x118148b0)), 96);
      assert.equal(occurrences(row, tag(0x11815dc0)), 96);
      for (const [start, count] of [[628, n], [1616, m]]) {
        for (let j = 0; j < 48; j++) {
          const store = tag((base + start + 4 * j) | 0x80000000, 4);
          assert.equal(occurrences(row, store), j < 2 * count ? 1 : 0);
        }
      }
      let pos = 0;
      for (let section = 0; section < n + m; section++) {
        const second = section >= n, j = second ? section - n : section;
        const bank = base + (second ? 1024 : 36), den = second !== relocated ? 0x11830500 : 0x11830400;
        const call = words(second ? 0x11803178 : 0x1180304e, sp, section % 2 ? high : low,
          bank + 16 + 12 * j, den + 8 * j, bank + 592 + 8 * j, section % 2 ? low : high, 32);
        pos = row.indexOf(tag(0x11811aa8), pos);
        assert.ok(pos > 0);
        assert.deepEqual(row.subarray(pos + 5, pos + 37), call);
        pos += 37;
      }
      assert.equal(row.indexOf(tag(0x11811aa8), pos), -1);
    }
  }
});

test("the last mix rounds the product before applying a separate scale", () => {
  // Check multiplication order from the cosine return and the following source read.
  const third = blocks[11], stepReturn = Buffer.concat([tag(0x118032a0), words(0x118032a0, 0x11835d20 - 320)]);
  let at = 0, differs = false;
  for (let i = 0; i < 32; i++) {
    at = third.indexOf(stepReturn, at);
    assert.ok(at > 0);
    const cosine = third.readFloatLE(at + 13), x = third.readFloatLE(at + 22), scale = f(7.07945776);
    const sample = output(11).readFloatLE(i * 4);
    assert.equal(sample, f(f(x * cosine) * scale));
    differs ||= sample !== f(f(x * scale) * cosine);
    at += 26;
  }
  assert.ok(differs);
  assert.equal(output(11).readUInt32LE(124), 0x3f9792f7);
});

test("silent blocks advance all three phases and reuse the previous block's two sets of histories", () => {
  const turn = f(2 * Math.PI);
  for (const [i, first, last] of [[4, 0x3d0cb110, 0x24220b37], [10, 0xbf5105f6, 0x36315992],
    [15, 0x3e2f5409, 0x23c58f7d], [21, 0xbed17dd6, 0x36bfb0e2]]) {
    assert.notDeepEqual(output(i), Buffer.alloc(128));
    assert.equal(output(i).readUInt32LE(), first);
    assert.equal(output(i).readUInt32LE(124), last);
    const previous = state(i - 1);
    for (const [offset, step] of [[32, .125], [1020, .25], [2012, .375]]) {
      let phase = previous.readFloatLE(offset);
      for (let j = 0; j < 32; j++) {
        phase = f(phase + step);
        if (phase > turn) phase = f(phase - turn);
      }
      assert.equal(state(i).readFloatLE(offset), phase);
    }
    // With a silent input the first sample needs just b0 and the previous first history word per section.
    let sample = 0;
    for (const [bank, link] of [[36, 0x118030d8], [1024, 0x118032a0]]) {
      for (let j = 0; j < previous.readUInt16LE(bank); j++) {
        const b0 = previous.readFloatLE(bank + 16 + 12 * j);
        sample = f(f(sample * b0) + previous.readFloatLE(bank + 592 + 8 * j));
      }
      const at = blocks[i].indexOf(tag(link));
      assert.ok(at > 0);
      sample = f(sample * blocks[i].readFloatLE(at + 13));
    }
    assert.equal(output(i).readFloatLE(), f(sample * f(7.07945776)));
  }
});

test("RX IF cascade rejects altered links, accesses, arguments, histories, outputs, guards, order and length", () => {
  const row = blocks[3], base = 0x1182db8c, start = blocks[0].length + blocks[1].length + blocks[2].length;
  for (const [address, width, delta] of [[0x118148b0, 0, 5], [0x11815dc0, 0, 13], [0x11811aa8, 0, 33],
    [0x11811aa8, 0, 25], [(base + 632) | 0x80000000, 4, 5],
    [base + 36, 2, 5], [base + 1036, 4, 5], [base + 52, 1, 5], [0x91830100, 4, 5],
    [(base + 1620) | 0x80000000, 4, 5], [0x11817360, 0, 5]]) {
    const at = row.indexOf(tag(address, width));
    assert.ok(at >= 0);
    const altered = Buffer.from(report);
    altered[start + at + delta] ^= 1;
    assert.throws(() => checkRxIfCascade(altered), /block 3 mismatch/);
  }
  for (const offset of [-2744, -2740 + 628, -2740 + 1616, -152, -1]) {
    const altered = Uint8Array.from(report);
    altered[start + row.length + offset] ^= 1;
    assert.throws(() => checkRxIfCascade(altered), /block 3 mismatch/);
  }
  assert.throws(() => checkRxIfCascade(Buffer.concat([blocks[1], blocks[0], ...blocks.slice(2)])), /block 0/);
  assert.throws(() => checkRxIfCascade(Buffer.alloc(0)), /block 0/);
  assert.throws(() => checkRxIfCascade(report.subarray(0, -1)), /block 21/);
  assert.throws(() => checkRxIfCascade(Buffer.concat([report, Buffer.of(0)])), /extra RX IF cascade/);
});
