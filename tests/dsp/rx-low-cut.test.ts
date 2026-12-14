import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxLowCut, syntheticRxLowCutReport } from "../../tools/dsp/rx-low-cut.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const report = syntheticRxLowCutReport();
const f = Math.fround;
// Independent Python oracle with the same synthetic tangent polynomial.
const sizes = [9858, 8265, 7517, 8265, 4594, 3832, 6173, 6136, 9872, 8265, 4594,
  9821, 4594, 4580, 4580, 8279, 7517, 9858, 6187, 4580, 4594, 3832];
const blocks = sizes.map((size, i) => {
  const start = sizes.slice(0, i).reduce((a, b) => a + b, 12);
  return report.subarray(start, start + size);
});
const state = (i: number) => blocks[i].subarray(-632, -536);
const output = (i: number) => i < 11 ? blocks[i].subarray(-216, -24) : blocks[i].subarray(-424, -232);
const tag = (addr: number, width = 0) => Buffer.concat([words(addr), Buffer.of(width)]);

test("Low-Cut caches raw words even when two frequency codes yield the same coefficients", () => {
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "167f66fc318184cd9f12b915f48fde3594235b3314a2d51d238d99e413e2c492");
  assert.deepEqual(checkRxLowCut(report), { syntheticBlocks: 22, stockBlocks: 0 });
  for (const [i, code, scale] of [[1,1,100], [3,2,100], [12,19,950], [13,20,1000], [14,21,1000]]) {
    assert.equal(state(i).readUInt16LE(), code);
    assert.equal(state(i).readFloatLE(4), scale);
    assert.ok(blocks[i].includes(tag(0x11813fe0)));
  }
  for (const [a, b] of [[1,3], [13,14]]) {
    assert.deepEqual(state(a).subarray(12, 24), state(b).subarray(12, 24));
    assert.deepEqual(state(a).subarray(48, 88), state(b).subarray(48, 88));
  }
  for (const [i, block] of blocks.entries()) {
    const hit = [2, 5, 7, 11, 16, 21].includes(i);
    assert.equal(block.includes(tag(0x918330a8, 2)), !hit);
    assert.equal(block.includes(tag(0x11810660)), !hit && state(i).readUInt16LE() !== 0);
  }
});

test("direct impulse decays into a silent cache hit; a slope-only miss clears both histories", () => {
  const a = f(200 * f(Math.PI)), inverse = f(1 / f(24000 + a));
  const gain = f(24000 * inverse), feedback = f(f(24000 - a) * inverse);
  const y = Buffer.concat([output(1), output(2)]);
  assert.equal(y.readFloatLE(), gain);
  let tail = f(f(feedback * gain) - gain);
  for (let i = 1; i < 96; i++) {
    assert.equal(y.readFloatLE(i * 4), tail);
    if (i < 95) tail = f(tail * feedback);
  }
  assert.deepEqual(state(2).subarray(24, 32), words(0, bits(tail)));
  assert.notEqual(tail, 0);
  const change = blocks[4];
  for (let i = 0; i < 24; i++) {
    const at = change.indexOf(tag(0x918330c0 + i, 1));
    assert.ok(at > 0 && at < change.indexOf(tag(0x11810660)));
    assert.equal(change[at + 5], 0);
  }
  assert.equal(state(19).readUInt16LE(8), 256);
  assert.ok(blocks[19].includes(tag(0x11811aa8)));
});

test("the second section sees the first section's intermediate output", () => {
  const r = f(f(950 * f(Math.PI)) / 12000);
  const expected = Math.tan(r);
  const a = state(12).readFloatLE(48), b = state(12).readFloatLE(60);
  assert.ok(Math.abs(a - 1 / (1 + expected)) < 1e-7);
  assert.ok(Math.abs(b - 1 / (1 + expected + expected ** 2)) < 1e-7);
  const temp = 0x11835d20 - 248;
  const store = blocks[12].indexOf(Buffer.concat([tag(temp | 0x80000000, 4), words(bits(a))]));
  assert.ok(store > 0 && store < blocks[12].indexOf(Buffer.concat([tag(0x11811aa8), words(0x11810ed4, temp - 8, temp)])));
  assert.equal(output(12).readFloatLE(), f(a * b));
});

test("bypass overwrites filtered samples last, even for an inconsistent nonzero hit", () => {
  assert.equal(state(11).readUInt16LE(), 19);
  assert.equal(state(11).readFloatLE(4), -7.5);
  assert.equal(state(11).readUInt16LE(10), 0);
  for (const i of [0, 6, 7, 8, 11, 17, 18]) {
    const block = blocks[i], dst = i < 11 ? 0x918271a0 : 0x918270a0;
    const filtered = block.indexOf(tag(dst + 188, 4)), gate = block.indexOf(tag(0x118330b2, 2));
    assert.ok(filtered > 0 && filtered < gate && gate < block.indexOf(tag(dst, 1)));
    assert.deepEqual(block.subarray(-424, -232), block.subarray(-216, -24));
  }
  assert.notDeepEqual(state(6).subarray(24, 40), state(7).subarray(24, 40));
  assert.deepEqual(state(5).subarray(48, 88), state(8).subarray(48, 88));
});

test("checkRxLowCut rejects changed tables, calls, writes, guards, order and length", () => {
  for (const [i, addr, width, delta] of [[1, 0x11810660, 0, 13], [1, 0x11810c28, 0, 13], [2, 0x118320dc, 2, 5],
    [4, 0x11811aa8, 0, 5], [6, 0x918330cc, 4, 5], [7, 0x918271a0, 4, 5], [7, 0x918271a0, 1, 5]]) {
    const offset = blocks[i].indexOf(tag(addr, width));
    assert.ok(offset >= 0);
    const changed = Buffer.from(report);
    changed[blocks[i].byteOffset - report.byteOffset + offset + delta] ^= 1;
    assert.throws(() => checkRxLowCut(changed), new RegExp(`block ${i} mismatch`));
  }
  const swap = [report.subarray(0, 12), blocks[1], blocks[0], ...blocks.slice(2)];
  assert.throws(() => checkRxLowCut(Buffer.concat(swap)), /block 0/);
  for (const i of [0, 11, report.length - 1]) {
    const changed = Uint8Array.from(report);
    changed[i] ^= 1;
    assert.throws(() => checkRxLowCut(changed), i < 12 ? /coefficients/ : /block 21/);
  }
  assert.throws(() => checkRxLowCut(report.subarray(0, -1)), /block 21/);
  assert.throws(() => checkRxLowCut(Buffer.concat([report, Buffer.of(0)])), /extra RX Low-Cut/);
});
