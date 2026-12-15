import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxHighCut } from "../../tools/dsp/rx-high-cut.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { parseToml } from "../../tools/toml.ts";
import { syntheticRxHighCutReport, syntheticTangentTable } from "./rx-high-cut-fixtures.ts";

const report = syntheticRxHighCutReport();
const f = Math.fround;
// Independently pinned record sizes and whole-report digest for the synthetic Padé terms.
const sizes = [6136, 8303, 7517, 8303, 8303, 4632, 3832, 6173, 6136, 9872, 8303, 4618, 4618, 4618, 3832,
  9821, 4632, 3832, 4618, 4618, 4618, 8317, 7517, 9858, 6187, 4618, 4618, 4618, 4618, 4632, 3832];
const blocks = sizes.map((size, i) => {
  const start = sizes.slice(0, i).reduce((a, b) => a + b, 12);
  return report.subarray(start, start + size);
});
const state = (i: number) => blocks[i].subarray(-536, -440);
const output = (i: number) => i < 15 ? blocks[i].subarray(-216, -24) : blocks[i].subarray(-424, -232);
const tag = (addr: number, width = 0) => Buffer.concat([words(addr), Buffer.of(width)]);

function find(index: number, address: number, width = 0) {
  const at = blocks[index].indexOf(tag(address, width));
  assert.ok(at >= 0, `missing event in block ${index}`);
  return at;
}

function count(block: Buffer, address: number, width = 0) {
  const event = tag(address, width);
  let total = 0;
  for (let at = block.indexOf(event); at !== -1; at = block.indexOf(event, at + event.length)) total++;
  return total;
}

test("RX High-Cut catalog requires the stock table, not the otherwise complete synthetic report", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  const counts = { syntheticBlocks: 0, stockBlocks: 31 };
  assert.deepEqual(catalog["rx-high-cut"], { group: "rx", route: "check", bytes: 186162, counts });
  assert.equal(report.length, 186162);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "82ed0f0b294ba3a476ffda7321fb0c246383c5f8bdd7f4ba55378e5cfed97910");
  const actual = checkRxHighCut(report);
  assert.deepEqual(actual, { syntheticBlocks: 31, stockBlocks: 0 });
  assert.notDeepEqual(actual, counts);
  assert.throws(() => checkRxHighCut(report.subarray(12)), /coefficients/);
  assert.throws(() => checkRxHighCut(report.subarray(0, 11)), /coefficients/);
  assert.throws(() => syntheticRxHighCutReport(Buffer.alloc(8)), /coefficients/);
  // Regenerate every record with a different, well-formed table. Agreement with
  // those records must not compensate for an unauthenticated table.
  const altered = Buffer.from(syntheticTangentTable);
  altered.writeFloatLE(-1 / 10);
  const consistent = syntheticRxHighCutReport(altered);
  assert.notDeepEqual(consistent.subarray(12), report.subarray(12));
  assert.throws(() => checkRxHighCut(consistent), /coefficients/);
});

test("raw keys distinguish adjacent limits and signed extremes even when coefficients match", () => {
  for (const [i, code, scale] of [[1,13,700], [3,14,700], [4,15,750], [18,79,3950], [19,80,4000], [20,81,4000],
    [25,256,4000], [26,32767,4000], [27,32768,700], [28,65535,700]]) {
    assert.equal(state(i).readUInt16LE(), code);
    assert.equal(state(i).readFloatLE(4), scale);
  }
  for (const [i, block] of blocks.entries()) {
    const hit = [0, 2, 6, 8, 14, 15, 17, 22, 30].includes(i);
    const rebuild = !hit && ![7, 9, 23, 24].includes(i);
    assert.equal(count(block, 0x91833108, 2), Number(!hit));
    assert.equal(count(block, 0x91833110, 2), Number(!hit));
    assert.equal(count(block, 0x91833130, 1), Number(rebuild));
    assert.equal(count(block, 0x11810660), rebuild ? 8 : 0);
    assert.equal(count(block, 0x11813fe0), Number(rebuild));
  }
  // Frequency miss skips slope comparison. Slope-only miss reloads both words.
  for (const [i, freq, slope] of [[4,2,1], [5,2,2], [6,1,1], [9,2,2]]) {
    assert.equal(count(blocks[i], 0x118320d6, 2), freq);
    assert.equal(count(blocks[i], 0x118320d8, 2), slope);
  }
  for (const [a, b] of [[1,3], [19,20], [25,26], [27,28], [28,29]]) {
    assert.deepEqual(state(a).subarray(12, 24), state(b).subarray(12, 24));
    assert.deepEqual(state(a).subarray(48, 88), state(b).subarray(48, 88));
  }
  assert.equal(state(28).readUInt16LE(8), 256);
  assert.equal(state(29).readUInt16LE(8), 1);
  assert.ok(find(28, 0x11811aa8) < find(28, 0x11811764));
});

test("the direct impulse has two equal positive taps and decays through the silent hit", () => {
  const a = f(700 * f(Math.PI)), reciprocal = f(1 / f(24000 + 2 * a));
  const gain = f(2 * a * reciprocal), feedback = f(f(24000 - 2 * a) * reciprocal);
  const y = Buffer.concat([output(1), output(2)]);
  assert.equal(y.readFloatLE(), gain);
  let tail = f(gain + f(feedback * gain));
  for (let i = 1; i < 96; i++) {
    assert.equal(y.readFloatLE(i * 4), tail);
    if (i < 95) tail = f(tail * feedback);
  }
  assert.notEqual(tail, 0);
  assert.deepEqual(state(2).subarray(24, 32), words(0, bits(tail)));
  assert.ok(state(21).readFloatLE(20) < 0);
});

test("the nested divider swaps operands at code 60; both sections use positive feed terms", () => {
  assert.equal(blocks.reduce((n, b) => n + count(b, 0x118141cc), 0), 10);
  assert.equal(blocks.reduce((n, b) => n + count(b, 0x11814184), 0), 8);
  for (const [i, code] of [[11,59], [12,60], [13,61], [19,80]]) {
    const b = blocks[i], odd = code >= 60;
    const nested = find(i, 0x11813fe0) + 17;
    assert.equal(b.readUInt32LE(nested), 0x11810660);
    const link = odd ? 0x11814184 : 0x118141cc;
    assert.equal(b.readUInt32LE(nested + 5), link);
    assert.equal(b.readUInt32LE(nested + 9), 0x11835d20 - 312 - 48);
    const ratio = f(b.readFloatLE(nested + 13) / b.readFloatLE(nested + 17));
    assert.equal(b.readFloatLE(find(i, link) + 13), ratio);
    const t = b.readFloatLE(find(i, 0x118114bc) + 13);
    assert.equal(t, odd ? -ratio : ratio);
    assert.ok(Math.abs(t - Math.tan(code * Math.PI / 240)) < 2e-5);
    const first = state(i).readFloatLE(48), second = state(i).readFloatLE(60);
    assert.ok(Math.abs(first - t / (1 + t)) < 1e-7);
    assert.ok(Math.abs(second - t * t / (1 + t + t * t)) < 1e-7);
    assert.deepEqual(state(i).subarray(48, 72), words(...[first, first, 0, second, 2 * second, second].map(bits)));
  }
  const a = state(16).readFloatLE(48), b = state(16).readFloatLE(60);
  assert.equal(blocks[16].readFloatLE(find(16, 0x91835c28, 4) + 5), a);
  assert.equal(output(16).readFloatLE(), f(a * b));
  const first = state(16).readFloatLE(24), second = state(16).readFloatLE(32);
  assert.notEqual(first * second, 0);
  assert.equal(output(17).readFloatLE(), f(f(first * b) + second));
});

test("bypass copies last; a seeded hit reveals which unequal tap multiplies the current input", () => {
  assert.equal(blocks.reduce((n, b) => n + count(b, 0x11811aa8), 0), 42);
  const boot = Buffer.alloc(96);
  boot.writeUInt16LE(999);
  boot.writeUInt16LE(999, 8);
  assert.deepEqual(state(0), boot);
  assert.equal(state(15).readUInt16LE(), 19);
  assert.equal(state(15).readFloatLE(4), -7.5);
  assert.equal(state(15).readUInt32LE(8), 0); // Slope and gate.
  const x = f(-44 / 47), old = -3 / 32, feedback = (-4 / 32) * (-2 / 32);
  const first = (current: number, previous: number) => f(f(f(x * current) + old * previous) + feedback);
  const filtered = blocks[15].readFloatLE(find(15, 0x918270a0, 4) + 5);
  assert.equal(filtered, first(-6 / 32, -5 / 32));
  assert.notEqual(filtered, first(-5 / 32, -6 / 32));
  assert.equal(output(15).readFloatLE(), x);
  assert.deepEqual(state(15).subarray(32, 48), words(...[-1/32, 0, 1/32, 2/32].map(bits)));
  assert.deepEqual(state(16).subarray(40, 48), Buffer.alloc(8));
  assert.deepEqual(state(16).subarray(88), state(15).subarray(88));
  for (const i of [0, 7, 8, 9, 15, 23, 24]) {
    const dst = i < 15 ? 0x918271a0 : 0x918270a0;
    const gate = find(i, 0x11833112, 2);
    assert.ok(find(i, dst + 188, 4) < gate && gate < find(i, dst, 1));
    assert.deepEqual(blocks[i].subarray(-424, -232), blocks[i].subarray(-216, -24));
  }
  assert.notDeepEqual(state(6).subarray(24, 40), state(7).subarray(24, 40));
  assert.notDeepEqual(state(7).subarray(24, 40), state(8).subarray(24, 40));
  assert.deepEqual(state(8).subarray(32, 40), state(9).subarray(32, 40));
  assert.deepEqual(state(6).subarray(48, 88), state(9).subarray(48, 88));
});

test("checkRxHighCut rejects damaged table, calls, writes, guards, order and extent", () => {
  for (const [i, addr, width, delta] of [[0,0x118320d8,2,5], [1,0x11810660,0,17], [5,0x11811aa8,0,25],
    [7,0x918271a0,4,5], [7,0x918271a0,1,5], [11,0x118141cc,0,13], [12,0x11814184,0,5],
    [15,0x918270a0,4,5], [16,0x91835c28,4,5], [17,0x9183312c,4,5], [28,0x118320d6,2,6]]) {
    const damaged = Buffer.from(report);
    damaged[blocks[i].byteOffset - report.byteOffset + find(i, addr, width) + delta] ^= 1;
    assert.throws(() => checkRxHighCut(damaged), new RegExp(`block ${i} mismatch`));
  }
  for (const i of [0, 11, report.length - 1]) {
    const damaged = Uint8Array.from(report);
    damaged[i] ^= 1;
    assert.throws(() => checkRxHighCut(damaged), i < 12 ? /coefficients/ : /block 30/);
  }
  assert.throws(() => checkRxHighCut(Buffer.concat([Buffer.alloc(12), report.subarray(12)])), /coefficients/);
  const swapped = Buffer.concat([report.subarray(0, 12), blocks[1], blocks[0], ...blocks.slice(2)]);
  assert.throws(() => checkRxHighCut(swapped), /block 0/);
  assert.throws(() => checkRxHighCut(report.subarray(0, -1)), /block 30/);
  assert.throws(() => checkRxHighCut(Buffer.concat([report, Buffer.of(0)])), /extra RX High-Cut/);
});
