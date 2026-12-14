import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  checkGainMath, gainTrial, gainTrials, root, rootEvents, scale, split, value,
} from "../../tools/dsp/gain-math.ts";

// DSP 02-05 model assumptions: only these inputs differ from nearest by one ULP.
const corrections = new Map([
  [0x3fd183ef, 1], [0x40671c00, -1], [0x3f1db6dc, -1], [0x3b3b3ee7, -1],
]);

// Exact positive normal binary32 value in units of 2^-149.
function units(word: number): bigint {
  assert.ok(word >= 0x00800000 && word < 0x7f800000, `not positive normal: ${word.toString(16)}`);
  return BigInt(0x800000 | (word & 0x7fffff)) << BigInt((word >>> 23) - 1);
}

test("gain root corrections stay local to their binary32 inputs", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./gain-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors) && vectors.length > 0, "expected gain root vectors");
  const seen = new Set<number>();
  for (const pair of vectors) {
    assert.ok(Array.isArray(pair) && pair.length === 2, "expected [input, result]");
    for (const word of pair) assert.match(word, /^0x[0-9a-f]{8}$/);
    const [input, expected] = pair.map(Number);
    assert.ok(!seen.has(input), `duplicate input ${pair[0]}`);
    seen.add(input);

    // Undo the correction, then bracket sqrt(x) between adjacent midpoints.
    // Compare 4x with the squared sums in units of 2^-298, without taking a root.
    const nearest = expected - (corrections.get(input) ?? 0);
    const y = units(nearest);
    const lower = units(nearest - 1) + y;
    const upper = y + units(nearest + 1);
    const fourX = 4n * units(input) * (1n << 149n);
    assert.ok(lower ** 2n < fourX && fourX < upper ** 2n, `wrong root for ${pair[0]}: ${pair[1]}`);
  }
  for (const center of corrections.keys()) {
    for (const input of [center - 1, center, center + 1]) {
      assert.ok(seen.has(input), `missing input 0x${input.toString(16)}`);
    }
  }
});

test("split normalizes each signed trial magnitude and scale inverts it exactly", () => {
  // Input, binary32 fraction in [0.5, 1), power of two.
  for (const [input, fraction, power] of [
    [0x00800000, 0x3f000000, -125], [0x00800001, 0x3f000001, -125],
    [0x3dcccccd, 0x3f4ccccd, -3], [0x3e800000, 0x3f000000, -1],
    [0x3f000000, 0x3f000000, 0], [0x3f7fffff, 0x3f7fffff, 0],
    [0x3f800000, 0x3f000000, 1], [0x3f800001, 0x3f000001, 1],
    [0x3fd183ef, 0x3f5183ef, 1], [0x40000000, 0x3f000000, 2],
    [0x40400000, 0x3f400000, 2], [0x40671c00, 0x3f671c00, 2],
    [0x40800000, 0x3f000000, 3], [0x41100000, 0x3f100000, 4],
    [0x41800000, 0x3f000000, 5], [0x42c80000, 0x3f480000, 7],
    [0x7effffff, 0x3f7fffff, 127], [0x7f000000, 0x3f000000, 128],
    [0x7f7fffff, 0x3f7fffff, 128],
  ]) {
    for (const sign of [0, 0x80000000]) {
      assert.deepEqual(split(input + sign), [fraction + sign, power]);
      assert.deepEqual(scale(fraction + sign, power), [input + sign, null]);
    }
  }
});

test("gain helpers preserve exponent-zero inputs except that root returns positive zero", () => {
  assert.equal(value(0x80000000), -0);
  for (const word of [0, 1, 0x007fffff, 0x80000000, 0x80000001, 0x807fffff]) {
    assert.deepEqual(split(word), [word, 0]);
    assert.deepEqual(scale(word, 128), [word, null]);
    assert.deepEqual(root(word), [0, null]);
  }
  for (const word of [0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000]) {
    for (const operation of ["split", "scale", "root"] as const) {
      assert.throws(() => gainTrial(0, word, operation), /nonfinite/);
    }
  }
});

test("scale distinguishes signed underflow from saturation with errno 2", () => {
  assert.deepEqual(scale(0xbf800000, -126), [0x80800000, null]);
  assert.deepEqual(scale(0xbf800000, -127), [0x80000000, null]);
  assert.deepEqual(scale(0x80800000, -23), [0x80000000, null]);
  assert.deepEqual(scale(0x80800000, -24), [0, null]);
  assert.deepEqual(scale(0x3fffffff, 127), [0x7f7fffff, null]);
  assert.deepEqual(scale(0x3f800000, 128), [0x7f7fffff, 2]);
  assert.deepEqual(scale(0xbf800000, 128), [0xff7fffff, 2]);
  const record = gainTrial(0, 0xbf800000, "scale", 128);
  assert.equal(record.subarray(0, 9).toString("hex"), "dccf82910402000000");
});

test("root handles both exponent parities and stores errno 1 for negative normals", () => {
  for (const [input, expected] of [
    [0x3e800000, 0x3f000000], [0x40000000, 0x3fb504f3],
    [0x41100000, 0x40400000], [0x42c80000, 0x41200000],
  ]) {
    assert.deepEqual(root(input), [expected, null]);
    assert.deepEqual(root(input + 0x80000000), [0, 1]);
  }
  // After the three saves: split(4), exponent store/load, then scale(1.955566..., -2).
  const record = gainTrial(0, 0x40800000, "root");
  assert.equal(record.subarray(31, 82).toString("hex"),
    "00008040045d8311" + "045d83910403000000" + "0000003f" + "045d83110403000000" +
    "045d83910402000000" + "fd4ffa3ffefffffffd4ffa3e");
  // For 0.125 the exponent is -2. Floor division, not truncation, gives a shift of +1.
  const small = gainTrial(0, 0x3e000000, "root");
  assert.equal(small.subarray(61, 82).toString("hex"), "045d839104fcffffff65ffb03f0100000065ff3040");
  const negative = gainTrial(0, 0xc0800000, "root");
  assert.equal(negative.subarray(31, 40).toString("hex"), "dccf82910401000000");
});

test("root agrees with the independently bracketed correction vectors", () => {
  const vectors = JSON.parse(readFileSync(new URL("./gain-math.json", import.meta.url), "utf8"));
  assert.ok(vectors.length > 0);
  for (const [input, expected] of vectors) {
    assert.deepEqual(root(Number(input)), [Number(expected), null], input);
  }
});

test("root events use the caller's stack, write callback and saved register pair", () => {
  const events: Buffer[] = [];
  const stores: number[][] = [];
  const result = rootEvents(events, (...args) => { stores.push(args); }, 0x3f800000, 0x1000,
    [0x12345678, 0xabcdef01, 0x80000001, 0xffffffff]);
  assert.equal(result, 0x3f800000);
  assert.deepEqual(stores, [
    [0x1000, 0xabcdef01], [0xff8, 0x80000001, 0xffffffff], [0xff0, 0x12345678],
    [0xfe4, 1], [0xfe4, 0],
  ]);
  assert.equal(Buffer.concat(events).subarray(-31).toString("hex"),
    "f00f00000478563412" + "f80f00000801000080ffffffff" + "001000000401efcdab");
});

test("checkGainMath rejects changes to accesses, arguments, results, guards and length", () => {
  const records = [...gainTrials()];
  assert.equal(records.length, 1232);
  const data = Buffer.concat(records);
  // Synthetic gain_trials() from the Python model at 5c68a86e, not probe output.
  assert.equal(data.length, 83456);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "3be8f49a42c68872baeb594ef8e858d6741cc23725b3243151ccd7f81fbc1677");
  checkGainMath(data);
  assert.throws(() => checkGainMath(data.subarray(0, -1)), /gain math trial 1231$/);
  assert.throws(() => checkGainMath(Buffer.concat([data, Buffer.of(0)])), /extra DSP gain math data/);

  const args = data.indexOf(Buffer.from("00008040045d8311", "hex"));
  assert.equal(args, 29050);
  for (const [trial, start, offsets] of [
    [0, 0, [0, 4, 5]],
    [433, args, [0, 4, 17, 39, 43, 47]],
    [1231, data.length, [-60, -56, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Uint8Array.from(data);
      bad[start + offset] ^= 1;
      assert.throws(() => checkGainMath(bad), { message: `unexpected DSP gain math trial ${trial}` });
    }
  }
});
