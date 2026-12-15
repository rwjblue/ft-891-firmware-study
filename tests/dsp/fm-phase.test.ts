import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxFm, fmTrials, phase } from "../../tools/dsp/fm-phase.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { parseToml } from "../../tools/toml.ts";

test("FM phase straddles the negative x cut and keeps both positive x controls", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./fm-phase.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const t = 1 / 256;
  const missing = new Set([`${t},-1`, `${-t},-1`, `${t},1`, `${-t},1`]);
  const word = new DataView(new ArrayBuffer(4));
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 3, "expected [y, x, binary32 radians]");
    const [y, x, expected] = row;
    assert.ok(typeof y === "number" && typeof x === "number" && missing.delete(`${y},${x}`),
      `unexpected or duplicate pair (${y}, ${x})`);
    assert.match(expected, /^0x[0-9a-f]{8}$/);
    word.setUint32(0, Number(expected));
    const angle = word.getFloat32(0);
    assert.equal(Math.sign(angle), Math.sign(y));

    // Alternating series bounds on atan(t); reflect about pi/2 for x < 0.
    // Both endpoints must round to the same word, not just the same quadrant.
    const lo = t - t ** 3 / 3;
    const hi = lo + t ** 5 / 5;
    const bounds = x > 0 ? [lo, hi] : [3.14159265 - hi, 3.14159266 - lo];
    for (const bound of bounds) assert.equal(Math.abs(angle), Math.fround(bound));
  }
  assert.deepEqual([...missing], []);
});

const trials = [...fmTrials()];
const f = Math.fround;
const linked = Buffer.from("204681110090048111805c8311", "hex");
const reduced = Buffer.from("084781110090048111805c8311", "hex");
const returned = Buffer.from("900481110090048111805c8311", "hex");
const stop = Buffer.from("0005811100805c8311285d8311", "hex");

function call(y: number, x: number): Buffer {
  return Buffer.concat([linked, words(bits(y), bits(x))]);
}

function store(address: number, sample: number): Buffer {
  return Buffer.concat([words(0x80000000 + address), Buffer.of(4), words(bits(sample))]);
}

function positions(data: Buffer, needle: Buffer): number[] {
  const offsets = [];
  for (let i = data.indexOf(needle); i !== -1; i = data.indexOf(needle, i + needle.length)) offsets.push(i);
  return offsets;
}

test("phase and the linked caller preserve both operands, signed ratio and result across the cut", () => {
  const vectors: [number, number, string][] = JSON.parse(
    readFileSync(new URL("./fm-phase.json", import.meta.url), "utf8"),
  );
  for (const [y, x, expected] of vectors) {
    const [angle, error, ratio] = phase(y, x);
    assert.deepEqual([bits(angle), error, ratio], [Number(expected), null, y / x]);
    assert.notEqual(bits(phase(x, y)[0]), bits(angle));
    const sequence = Buffer.concat([call(y, x), reduced, words(bits(y / x), 0), returned, words(Number(expected))]);
    for (const start of [60, 66, 132, 138]) {
      const window = trials[start + Number(y < 0)];
      assert.ok(window.includes(sequence));
      assert.ok(!window.includes(call(x, y)));
    }
  }
});

test("phase preserves signed axis inputs and distinguishes errno stores from no store", () => {
  for (const [start, a, b, error] of [[0, 0, 0, 1], [4, 0, 1, null], [8, 1, 0, 0]] as const) {
    for (const [index, [y, x]] of [[a, b], [a, -b], [-a, b], [-a, -b]].entries()) {
      const angle = y === 0 ? 0 : f(y * Math.PI / 2);
      assert.deepEqual(phase(y, x), [angle, error, null]);
      const events = [Buffer.from("204681110000008011205d8311", "hex"), words(bits(y), bits(x))];
      if (error !== null) events.push(Buffer.from("dccf829104", "hex"), words(error));
      events.push(Buffer.from("000080110000008011205d8311", "hex"), words(bits(angle)));
      for (const [offset, seed] of [[0, 0], [72, 0x5a5a5a5a]]) {
        const guards = words(seed ^ 0x1182cfd8, error ?? (seed ^ 0x1182cfdc), seed ^ 0x1182cfe0);
        assert.deepEqual(trials[offset + start + index], Buffer.concat([...events, guards]));
      }
    }
  }
  for (const bad of [NaN, Infinity, -Infinity, -2, 1 / 512, 1 / 3]) {
    assert.throws(() => phase(bad, 1), /finite FM/);
    assert.throws(() => phase(1, bad), /finite FM/);
  }
});

test("phase rounds the numerator before the last correction and only folds above the diagonal", () => {
  assert.equal(bits(1 / 144), 0x3be38e39);
  assert.equal(bits(phase(1 / 256, 9 / 16)[2]!), 0x3be38e38);
  // For 7/17 the corrected reciprocal and remaining factor are exact dyadics.
  // Finishing both corrections before multiplying by the numerator rounds up.
  const inv = 3947567 / 2 ** 21, correction = 2097159 / 2 ** 21;
  assert.equal(bits(f((7 / 32) * inv) * correction), 0x3ed2d2d2);
  assert.equal(bits((7 / 32) * f(inv * correction)), 0x3ed2d2d3);
  assert.equal(bits(phase(7 / 32, 17 / 32)[2]!), 0x3ed2d2d2);
  assert.deepEqual(phase(1, 1), [f(Math.PI / 4), null, 1]);
  for (const [index, ratio, steep] of [[32, 1, 0], [36, 1 - 2 ** -24, 0], [40, 1 - 2 ** -24, 1]]) {
    assert.equal(trials[index].readFloatLE(34), ratio);
    assert.equal(trials[index].readUInt32LE(38), steep);
  }
});

test("phase uses rounded binary32 partial sums rather than true atan or a Horner expansion", () => {
  // Exact alternating sums through terms 14 and 15 enclose atan(1/2).
  let numerator = 0n, denominator = 1n;
  for (let k = 1n; k <= 29n; k += 2n) {
    const divisor = k << k;
    numerator = numerator * divisor + (k % 4n === 1n ? denominator : -denominator);
    denominator *= divisor;
    if (k >= 27n) assert.equal(bits(Number(numerator) / Number(denominator)), 0x3eed6338);
  }
  assert.equal(bits(phase(0.5, 1)[0]), 0x3eed6339);
  assert.equal(bits(phase(1, 0.5)[0]), 0x3f8db70d);
  // At 3/4, rounding exact dyadic partial sums gives one word above Horner (0x3f24bc7d).
  assert.equal(bits(phase(0.75, 1)[0]), 0x3f24bc7e);
});

test("FM uses both previous channels, holds three times and scales the nonzero pi/2 residual", () => {
  const residual = f(f(Math.PI / 2) - 1.57079632675);
  assert.ok(residual > 0);
  for (const [start, seed] of [[60, 0], [132, 0x5a5a5a5a]]) {
    for (const [offset, scale] of [[0, 2.4], [6, 4.8]]) {
      const mixed = trials[start + offset + 5];
      const calls = positions(mixed, linked).map(i => [mixed.readFloatLE(i + 13), mixed.readFloatLE(i + 17)]);
      assert.deepEqual(calls, [[0, -0.5], [0.75, 0.25], [0.5, 0.25], [-0.25, -0.5]]);
      const window = trials[start + offset + 3];
      assert.equal(positions(window, linked).length, 1);
      assert.ok(window.includes(call(1, 0)));
      assert.equal(positions(window, store(0x11835e30, 0.5)).length, 3);
      const output = [0.5, 0.5, 0.5, residual].map(x => f(x * f(scale)));
      for (const [i, sample] of output.entries()) assert.ok(window.includes(store(0x118270b0 + 4 * i, sample)));
      assert.deepEqual(window.subarray(-60), words(
        seed ^ 0x11835e20, bits(1), 0, bits(scale), bits(residual), seed ^ 0x11835e34,
        seed ^ 0x118270ac, ...output.map(bits), seed ^ 0x118270c0,
        seed ^ 0x1182cfd8, 0, seed ^ 0x1182cfe0,
      ));
    }
  }
});

test("fmTrials emits the direct controls then the two scales of linked windows for each seed", () => {
  const sizes = [802, 802, 890, 713, 935, 935];
  const perSeed = [
    ...Array(4).fill(59), ...Array(4).fill(50), ...Array(4).fill(59), ...Array(48).fill(71), ...sizes, ...sizes,
  ];
  assert.equal(trials.length, 144);
  assert.deepEqual(trials.map(t => t.length), [...perSeed, ...perSeed]);
  const data = Buffer.concat(trials);
  assert.equal(positions(data, Buffer.from("204681110000008011", "hex")).length, 120);
  assert.equal(positions(data, linked).length, 68);
  assert.equal(positions(data, stop).length, 24);
  // Synthetic Python fm_trials() at dda86777, not probe output.
  assert.equal(data.length, 28468);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "ed9b189532f95803a2ca24b608c53fd81e76ee972ced0a6de1e064e8385112da");
});

test("the rx-fm-phase catalog routes the full RX report to TypeScript without shadowing", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-fm-phase"], { group: "rx", route: "check", bytes: Buffer.concat(trials).length, counts: {} });
});

test("checkRxFm rejects changed operands, links, ratio, result, errno, accesses, guards, order and length", () => {
  const data = Buffer.concat(trials);
  checkRxFm(Uint8Array.from(data));
  const window = trials[60];
  const cut = 1 / 256;
  const entry = window.indexOf(call(cut, -1));
  const reduction = window.indexOf(reduced, entry);
  const result = window.indexOf(returned, reduction);
  const prev = window.indexOf(store(0x11835e24, cut));
  const output = window.indexOf(Buffer.from("b070829104", "hex"));
  const end = window.indexOf(stop);
  assert.deepEqual([entry, reduction, result, prev, output, end], [266, 287, 308, 63, 194, 577]);
  for (const [trial, start, offsets] of [
    [0, 0, [5, 26]], [60, entry, [5, 13, 20]], [60, reduction, [5, 13, 17]], [60, result, [5, 13]],
    [60, prev, [0, 4, 5]], [60, output, [5]], [60, end, [13, 37]],
    [143, trials[143].length, [-60, -32, -16, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Buffer.from(trials[trial]);
      bad[start + offset] ^= 1;
      const changed = Buffer.concat(trials.with(trial, bad));
      assert.throws(() => checkRxFm(changed), { message: `RX FM phase trial ${trial} mismatch` });
    }
  }
  for (const wrong of [call(-1, cut), call(-cut, -1), call(cut, 1)]) {
    const bad = Buffer.from(window);
    bad.set(wrong, entry);
    assert.throws(() => checkRxFm(Buffer.concat(trials.with(60, bad))), /trial 60 mismatch/);
  }
  const reordered = Buffer.from(window);
  reordered.set(window.subarray(9, 18), 0);
  reordered.set(window.subarray(0, 9), 9);
  assert.throws(() => checkRxFm(Buffer.concat(trials.with(60, reordered))), /trial 60 mismatch/);
  assert.throws(() => checkRxFm(Buffer.concat(trials.toSpliced(60, 2, trials[61], trials[60]))), /trial 60 mismatch/);
  assert.throws(() => checkRxFm(data.subarray(0, -1)), /trial 143 mismatch/);
  assert.throws(() => checkRxFm(Buffer.concat([data, Buffer.of(0)])), /unexpected data after final RX FM phase trial/);
});
