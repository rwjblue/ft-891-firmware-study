import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { biquadEvents } from "../../tools/dsp/biquad.ts";
import { checkTxFmSubtone, syntheticTxFmSubtoneReport } from "../../tools/dsp/tx-fm-subtone.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const f = Math.fround, quarter = f(Math.PI / 2);
const report = syntheticTxFmSubtoneReport();
const prefix = report.subarray(0, 240);
const entry = Buffer.concat([words(0x11812058), Buffer.of(0), words(0x1180ba60, 0x11835ba0)]);
const blocks: Buffer[] = [];
for (let at = report.indexOf(entry); at !== -1;) {
  const next = report.indexOf(entry, at + 1);
  blocks.push(report.subarray(at, next === -1 ? report.length : next));
  at = next;
}
const image = (i: number) => blocks[i].subarray(-132);
const output = (i: number) => image(i).subarray(8, 24);
const oscillator = (i: number) => image(i).subarray(64, 76);
const history = (i: number) => image(i).subarray(92, 108);

function event(address: number, width: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(width), words(...data)]);
}

function hex(x: number): string {
  return `0x${bits(x).toString(16).padStart(8, "0")}`;
}

test("TX FM: add after the first section, write the sum, then scale it before the second section", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./tx-fm-subtone.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows) && rows.length === 4);
  const block = blocks[5];
  let phase = quarter, offset = block.indexOf(event(0x11816014, 0, 0x11812094, 0x11835b98, 0x11835ca8));
  assert.ok(offset > 0);
  // Transposed recurrence with exact dyadics, independent of the shared biquad loop.
  let u = 1 / 64, v = -2 / 64, delay = 3 / 64, pending = -4 / 64;
  for (const [i, x] of [.5, -.25, .125, -.0625].entries()) {
    const first = .5 * x + u;
    [u, v] = [v + .25 * x + .5 * first, -.125 * x - .25 * first];
    phase = f(phase + quarter);
    if (phase > 4 * quarter) phase = f(phase - 4 * quarter);
    // Near the axes the small residuals disappear on addition to these four samples.
    const tone = [-1, 0, 1, 0][i] * f(.005);
    const sum = f(first + tone), attenuated = f(f(.9) * sum);
    assert.deepEqual(rows[i], [phase, first, sum, attenuated, delay].map(hex));
    if (i === 0) assert.notEqual(attenuated, f(f(f(.9) * first) + tone));
    if (i === 3) assert.notEqual(attenuated, f(.9 * sum));
    const at = 0x11835ca8 + 4 * i;
    for (const expected of [event(0x118148b0, 0, 0x118160cc, 0x11835b60, 0x11833414, bits(quarter)),
      event(0x91833414, 4, bits(phase)), event(at, 4, bits(first)),
      event(at | 0x80000000, 4, bits(sum)), event(at | 0x80000000, 4, bits(attenuated))]) {
      const pos = block.indexOf(expected, offset);
      assert.ok(pos >= offset);
      offset = pos + expected.length;
    }
    assert.equal(output(5).readFloatLE(4 * i), delay);
    [delay, pending] = [f(attenuated + pending), 0];
  }
  assert.deepEqual(history(5), words(...[u, v, delay, pending].map(bits)));
  assert.equal(output(6).readFloatLE(0), delay);
  assert.equal(output(7).readFloatLE(0), history(6).readFloatLE(8));
});

test("TX FM: changing selector rebuilds the step and resets phase; zero freezes both, not the filters", () => {
  const scale = f(f(2 * Math.PI) * f(1 / 12000));
  assert.notEqual(scale, f(2 * Math.PI / 12000));
  for (let selector = 1; selector <= 50; selector++) {
    const value = 7 * selector + .125, step = f(value * scale);
    const block = blocks[8 + selector];
    const read = event(0x1181e894 + 4 * (selector - 1), 4, bits(value));
    const setup = Buffer.concat([read, event(0x91833414, 4, 0), event(0x91833418, 4, bits(step))]);
    assert.ok(block.includes(setup));
    assert.deepEqual(oscillator(8 + selector), words((selector << 16) | 1, bits(4 * step), bits(step)));
  }
  const step = f(21.125 * scale);
  let phase = 0;
  assert.deepEqual(output(0), Buffer.alloc(16));
  for (let i = 1; i <= 8; i++) {
    phase = f(phase + step);
    if (i % 4 === 0) assert.deepEqual(oscillator(i / 4), words(0x30001, bits(phase), bits(step)));
  }
  assert.ok(output(1).readFloatLE(4) > 0);
  for (const i of [3, 4]) assert.deepEqual(oscillator(i), words(0, bits(phase), bits(step)));
  const tail = history(2).readUInt32LE(8);
  assert.notEqual(tail, 0);
  assert.deepEqual(output(3), words(tail, 0, 0, 0));
  assert.deepEqual(output(4), Buffer.alloc(16));
});

test("TX FM: a cache hit obeys the saved gate, and both stages follow the supplied A4", () => {
  const call = event(0x118148b0, 0, 0x118160cc);
  assert.ok(!blocks[59].includes(call)); // selector 3 with gate clear
  assert.deepEqual(output(59), words(...[3 / 64, 13 / 64, 13 / 128, -5 / 64].map(bits)));
  assert.notDeepEqual(output(5), output(59));
  assert.ok(blocks[60].includes(call)); // selector 0 with gate set
  assert.deepEqual(output(60), output(5));
  assert.deepEqual(image(61).subarray(24, 40), output(5));
  assert.deepEqual(history(61), history(5));
  assert.notDeepEqual(output(61), output(5));
  for (const i of [5, 61]) {
    const address = i === 5 ? 0x11835ca8 : 0x11835cb8;
    const section = (link: number, b: number, hp: number) =>
      event(0x11811aa8, 0, link, 0x11835b98, address, b, b + 16, hp, address, 4);
    const first = blocks[i].indexOf(section(0x1181208e, 0x118331c8, 0x11833208));
    const mix = blocks[i].indexOf(event(0x11816014, 0, 0x11812094, 0x11835b98, address));
    const second = blocks[i].indexOf(section(0x118120c0, 0x118331e8, 0x11833210));
    assert.ok(first > 0 && mix > first && second > mix);
  }
});

test("biquadEvents rejects a partial block before recording a call", () => {
  const call = { link: 0x1181208e, sp: 0x11835b98, src: 16, bp: 32, ap: 48, hp: 56, dst: 16 };
  const events: Buffer[] = [];
  for (const n of [3, 5, 31, 33]) {
    assert.throws(() => biquadEvents(events, call, Array(n).fill(0), [1, 0, 0], [0, 0], [0, 0]), /biquad samples/);
  }
  assert.equal(events.length, 0);
});

test("checkTxFmSubtone validates all tables, ordered accesses, saved state, guards and framing", () => {
  assert.equal(blocks.length, 62);
  // Python tx_fm_blocks with the same synthetic coefficients and ramp.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "fda5f23662442b47d360ba0471a21302136e00f5d7005f1d9696211522c9eccc");
  assert.deepEqual(checkTxFmSubtone(report), { syntheticBlocks: 62, stockBlocks: 0 });
  for (const at of [0, 12, 20, 32, 40, 239]) {
    const bad = Uint8Array.from(report);
    bad[at] ^= 1;
    assert.throws(() => checkTxFmSubtone(bad), /subtone tables/);
  }
  for (const [i, address, width, delta] of [
    [0, 0x11811aa8, 0, 29], [1, 0x118320ba, 2, 5], [1, 0x91833412, 2, 5],
    [2, 0x11833410, 2, 5], [3, 0x91833410, 2, 5], [5, 0x118148b0, 0, 17],
    [5, 0x91833414, 4, 5], [5, 0x11815dc0, 0, 13], [5, 0x9183320c, 4, 5],
    [5, 0x91833214, 4, 5], [58, 0x1181e958, 4, 0], [61, 0x91835cb8, 4, 5],
  ]) {
    const at = blocks[i].indexOf(event(address, width));
    assert.ok(at >= 0);
    const bad = Buffer.from(report);
    bad[blocks[i].byteOffset - report.byteOffset + at + delta] ^= 1;
    assert.throws(() => checkTxFmSubtone(bad), new RegExp(`subtone block ${i} mismatch`));
  }
  const swapped = Buffer.concat([prefix, blocks[1], blocks[0], ...blocks.slice(2)]);
  assert.throws(() => checkTxFmSubtone(swapped), /subtone block 0 mismatch/);
  const changed = Buffer.from(report);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => checkTxFmSubtone(changed), /subtone block 61 mismatch/);
  assert.throws(() => checkTxFmSubtone(report.subarray(0, -1)), /subtone block 61 mismatch/);
  assert.throws(() => checkTxFmSubtone(Buffer.concat([report, Buffer.of(0)])), /after final TX FM subtone/);
});
