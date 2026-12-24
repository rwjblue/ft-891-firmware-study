import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  basebandAudio, basebandCalls, checkBaseband, dcBlock, syntheticBasebandReport, syntheticBasebandTables,
} from "../../tools/dsp/baseband.ts";
import { biquad32, biquadEvents } from "../../tools/dsp/biquad.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const f = Math.fround;

test("DC blocker order and retained history", () => {
  const [y1, saved1] = dcBlock([1, 0], [0, 0]);
  assert.deepEqual(y1, [1, f(f(0.999) - 1)]);
  assert.deepEqual(saved1, [0, y1[1]]);
  // Subtracting the old input before adding feedback would retain this term.
  const [y2, saved2] = dcBlock([1], [1, 2 ** -25]);
  assert.deepEqual([y2, saved2], [[0], [1, 0]]);
});

test("no four-sample boundaries inside a 32-sample biquad section", () => {
  // 1 + eps rounds to 1, but 1 - eps is exactly representable.
  const eps = 2 ** -24;
  const x = [0, 0, 0, 1, 1, ...Array(27).fill(0)];
  const b = [1, eps, 0], a = [1, 0];
  const [whole] = biquad32(x, b, a, [0, 0]);
  const call = { link: 0, sp: 0, src: 0, bp: 0, ap: 0, hp: 0, dst: 0 };
  const first = biquadEvents([], call, x.slice(0, 4), b, a, [0, 0]);
  const split = biquadEvents([], call, x.slice(4, 8), b, a, [first.next0, first.next1]);
  assert.deepEqual([whole[4], split.output[0]], [0, eps]);
  assert.throws(() => biquad32(x.slice(0, 8), b, a, [0, 0]), /32/);
});

test("four stages then two copies of every eighth output", () => {
  const bBytes = Buffer.concat(Array.from({ length: 4 }, () => words(bits(0.5), 0, 0)));
  const aBytes = Buffer.alloc(32);
  const raw = basebandAudio(bBytes, aBytes, false);
  assert.equal(raw.length, 178 * 4);
  const vals = Array.from({ length: 178 }, (_, i) => raw.readFloatLE(4 * i));
  assert.deepEqual([0, 32, 64, 96, 128].map(i => vals[i]), [1, 0.5, 0.25, 0.125, 0.0625]);
  assert.deepEqual(vals.slice(160, 162), [0, vals[31]]);
  assert.deepEqual(vals.slice(162, 170), Array(8).fill(0));
  const dec = [128, 136, 144, 152].map(i => vals[i]);
  assert.deepEqual(vals.slice(170), [...dec, ...dec]);
  assert.throws(() => basebandAudio(bBytes.subarray(0, -1), aBytes, false), /baseband coefficients/);
  assert.throws(() => basebandAudio(bBytes, aBytes.subarray(0, -1), false), /baseband coefficients/);
});

test("processor copy and optional pre-emphasis call boundaries", () => {
  for (let mode = 0; mode < 10; mode++) {
    const calls = basebandCalls(mode);
    assert.equal(calls.length, mode === 6 ? 5 : 4);
    assert.deepEqual(calls.slice(1, 4).map(c => c[0]), [0x118112c4, 0x118132cc, 0x1180ad50]);
    assert.equal(new Set(calls.slice(1).map(c => c[1])).size, 1);
    const [target, arg] = calls[0];
    if ([0, 1, 5].includes(mode)) {
      assert.deepEqual([target, arg], [0x1180a544, calls[1][1]]);
    } else {
      assert.deepEqual([target, arg], [0x1180a3ac, calls[1][1] + 16]);
    }
    if (mode === 6) assert.equal(calls.at(-1)![0], 0x11812058);
  }
});

test("checkBaseband authenticates tables and rejects changed stages, state, copies, calls and length", () => {
  const report = syntheticBasebandReport();
  assert.equal(report.length, 15304);
  // Synthetic Python baseband_audio + baseband_calls with 80-byte identity table prefix.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "2267df331c35b8d772b07f5e35791ad76b137f576828e4d3841e939947e2ea13");
  assert.deepEqual(checkBaseband(report), { syntheticRecords: 20, stockRecords: 0 });
  const altTables = Buffer.from(syntheticBasebandTables());
  altTables[0] ^= 1;
  assert.throws(() => checkBaseband(Buffer.concat([altTables, report.subarray(80)])), /baseband coefficients/);
  assert.throws(() => checkBaseband(report.subarray(0, 79)), /baseband coefficients/);
  for (const offset of [0, 128, 512, 640, 648, 680, 696, 712, 716, 720, 7612, 15223]) {
    const damaged = Buffer.from(report);
    damaged[80 + offset] ^= 1;
    assert.throws(() => checkBaseband(damaged), /unexpected TX baseband/);
  }
  assert.throws(() => checkBaseband(report.subarray(0, -1)), /unexpected TX baseband/);
  assert.throws(() => checkBaseband(Buffer.concat([report, Buffer.from("x")])), /extra TX baseband/);
});
