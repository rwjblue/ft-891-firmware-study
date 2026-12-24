import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  AF_TABLE, checkFirSteps, checkFirStepsReport, FIR_VECTORS, firSteps, firTrials, MOD_TABLE, signedRemainder,
} from "../../tools/dsp/fir-steps.ts";

type Run = { coefficients: number[]; outputs: number[] };
type Trial = {
  name: string; index: number; delay: number[]; samples: number[]; step: Run; mod: Run;
};
const vectors: { steps: Trial[]; remainders: number[][] } =
  JSON.parse(readFileSync(new URL("./fir-steps.json", import.meta.url), "utf8"));

for (const routine of ["step", "mod"] as const) {
  test(`FIR ${routine}: oldest to newest, carrying history across the split`, () => {
    const covered = new Set<string>();
    for (const trial of vectors.steps) {
      const { name, index, delay, samples } = trial;
      const { coefficients, outputs } = trial[routine];
      assert.equal(delay.length, 5);
      assert.ok(Number.isInteger(index) && index >= 0 && index < delay.length);
      for (const x of [...delay, ...samples, ...coefficients]) assert.equal(x, Math.fround(x));
      // Keep a chronological queue, not the stock oracle's physical ring indices.
      const history = [...delay.slice(index), ...delay.slice(0, index)];
      const actual = samples.map(sample => {
        history.shift();
        history.push(sample);
        const values = routine === "mod" ? history : [history[0], history[2], history[4]];
        assert.equal(coefficients.length, values.length);
        const products = values.map((v, i) => Math.fround(v * coefficients[i]));
        const add = (a: number, b: number) => Math.fround(a + b);
        const result = products.reduce(add, 0);
        if (name === "product") {
          const fused = values.reduce((a, v, i) => Math.fround(a + v * coefficients[i]), 0);
          assert.equal(fused, 2 ** -46);
          assert.notEqual(result, fused);
        }
        if (name === "sum") {
          assert.equal(products.reduceRight(add, 0), 2 ** -24);
          assert.notEqual(result, Math.fround(products.reduce((a, b) => a + b, 0)));
        }
        return result;
      });
      assert.deepEqual(actual, outputs, name);
      assert.ok(actual.length > 0 && !covered.has(name));
      covered.add(name);
    }
    assert.deepEqual(covered, new Set(["impulse", "mixed", "sum", "product"]));
  });
}

test("remainder uses the dividend sign and only defined signed 32-bit divisions", () => {
  const signs = new Set<string>();
  for (const [a, b, result] of vectors.remainders) {
    for (const x of [a, b, result]) assert.equal(x, x | 0);
    assert.ok(b !== 0 && !(a === -(2 ** 31) && b === -1));
    assert.equal(BigInt(a) % BigInt(b), BigInt(result));
    if (result !== 0 && Math.abs(a) > Math.abs(b)) signs.add(`${Math.sign(a)},${Math.sign(b)}`);
  }
  assert.equal(signs.size, 4);
});

const STACK = 0x11835d20, STORE = 0x80000000, RETURN = 0x11800000, LINK = 0x11814c32;
const DESC = 0x11830000, LINE = 0x11830200, SYNTHETIC = 0x11830400;

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeInt32LE(value | 0, i * 4));
  return data;
}

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeFloatLE(value, i * 4));
  return data;
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), data]);
}

// Same increasing synthetic taps as tests/test_dsp_fir.py, including nonzero byte offsets.
function tables(): Map<number, Uint8Array> {
  const ramp = (n: number) => floats(0, ...Array.from({ length: n }, (_, i) => i + 1)).subarray(4);
  return new Map([[AF_TABLE, ramp(36)], [MOD_TABLE, ramp(91)]]);
}

const trials = [...firTrials(tables(), vectors)];
const stream = Buffer.concat(trials);

test("signedRemainder handles both signed limits, exact multiples and undefined divisions", () => {
  const min = -(2 ** 31), max = 2 ** 31 - 1;
  for (const [a, b, result] of [...vectors.remainders, [min, min, 0], [min, 1, 0], [max, min, max], [-6, -3, 0]]) {
    assert.equal(signedRemainder(a, b), result);
  }
  for (const [a, b] of [
    [5, 0], [min, -1], [max + 1, 3], [min - 1, 1], [1, min - 1], [1, max + 1], [1.5, 2], [2, 1.5], [NaN, 1],
  ]) assert.throws(() => signedRemainder(a, b), /defined signed 32-bit division/);
});

test("firSteps requires a valid index, odd line, matching tap count and finite arithmetic", () => {
  for (const [mod, index, length, count] of [
    [false, -1, 5, 3], [true, 5, 5, 5], [false, 1.5, 5, 3], [true, 0, 0, 0],
    [false, 0, 4, 2], [true, 0, 4, 4], [false, 0, 5, 5], [true, 0, 5, 3],
  ] as const) {
    assert.throws(() => firSteps(0, mod, index, Array(length).fill(0), Array(count).fill(1), [1]).next(),
      /matched odd-length FIR controls/);
  }
  assert.throws(() => firSteps(0, true, 0, [0], [1], [Infinity]).next(), /finite FIR inputs/);
  assert.throws(() => firSteps(0, false, 0, [0], [2 ** 100], [2 ** 100]).next(), /finite FIR result/);
});

test("firTrials rejects missing, short and oversized coefficient tables", () => {
  for (const key of [AF_TABLE, MOD_TABLE]) {
    const input = tables();
    const size = input.get(key)!.length;
    input.delete(key);
    assert.throws(() => [...firTrials(input, vectors)], /FIR coefficients/);
    for (const length of [0, size - 4, size - 1, size + 4]) {
      input.set(key, new Uint8Array(length));
      assert.throws(() => [...firTrials(input, vectors)], /FIR coefficients/);
    }
  }
});

test("firSteps splits stride two at slots 4, 1, 3; only the linked path repeats the unchanged index store", () => {
  const { delay, samples, step, mod } = vectors.steps[0];
  const [plain, wrapped] = firSteps(0, false, 3, delay, step.coefficients, samples);
  const [linked] = firSteps(0, true, 3, delay, mod.coefficients, samples);
  const update = access(STORE + DESC + 12, words(4));
  assert.ok(plain.includes(Buffer.concat([
    update, access(STORE + LINE + 12, floats(1)), access(DESC + 8, words(5)), access(DESC + 12, words(4)),
    access(DESC, words(LINE)), access(DESC + 4, words(SYNTHETIC)),
    access(SYNTHETIC, floats(2)), access(LINE + 16, floats(0)),
    access(DESC + 4, words(SYNTHETIC)), access(DESC, words(LINE)),
    access(SYNTHETIC + 4, floats(-3)), access(LINE + 4, floats(0)),
    access(SYNTHETIC + 8, floats(5)), access(LINE + 12, floats(1)),
  ])));
  const updates = (record: Buffer) => {
    let count = 0;
    for (let i = record.indexOf(update); i !== -1; i = record.indexOf(update, i + update.length)) count++;
    return count;
  };
  assert.equal(updates(plain), 1);
  assert.ok(wrapped.includes(Buffer.concat([access(DESC + 12, words(5)), access(STORE + DESC + 12, words(0))])));
  assert.equal(updates(linked), 2);
  assert.ok(linked.includes(Buffer.concat([
    words(LINK), Buffer.of(0), words(LINK, STACK, 4), update,
    access(DESC, words(LINE)), access(DESC + 4, words(SYNTHETIC)),
    access(LINE + 16, floats(0)), access(SYNTHETIC, floats(2)),
  ])));
});

function checkStep(
  record: Buffer, seed: number, mod: boolean, result: number, index: number,
  line: number[], table: number, taps: Uint8Array,
): void {
  const stack = mod ? [seed ^ 1, seed ^ 2] : [seed ^ (STACK - 4), seed ^ STACK];
  const suffix = Buffer.concat([
    words(RETURN), Buffer.of(0), words(mod ? LINK : RETURN, STACK), floats(result),
    words(seed ^ (STACK - 8), ...stack, seed ^ (STACK + 4)),
    words(seed ^ (DESC - 4), LINE, table, line.length, index, seed ^ (DESC + 16)),
    words(seed ^ (LINE - 4)), floats(...line), words(seed ^ (LINE + line.length * 4)),
    words(seed ^ (table - 4)), taps, words(seed ^ (table + taps.length)),
  ]);
  assert.deepEqual(record.subarray(-suffix.length), suffix);
}

test("firTrials returns the shared results in order and snapshots each guarded buffer", () => {
  let i = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [a, b, result] of vectors.remainders) {
      assert.deepEqual(trials[i++], Buffer.concat([
        words(0x11816a00), Buffer.of(0), words(RETURN, STACK, a, b),
        access(STORE + STACK, words(seed ^ 2)), access(STORE + STACK - 4, words(seed ^ 1)),
        access(STACK - 4, words(seed ^ 1)), access(STACK, words(seed ^ 2)),
        words(RETURN), Buffer.of(0), words(RETURN, STACK, result),
        words(seed ^ (STACK - 8), seed ^ 1, seed ^ 2, seed ^ (STACK + 4)),
      ]));
    }
    for (const routine of ["step", "mod"] as const) {
      const mod = routine === "mod";
      for (const trial of vectors.steps) {
        const { coefficients, outputs } = trial[routine];
        const line = [...trial.delay], taps = floats(...coefficients);
        for (const [j, sample] of trial.samples.entries()) {
          line[(trial.index + j) % 5] = sample;
          checkStep(trials[i++], seed, mod, outputs[j], (trial.index + j + 1) % 5, line, SYNTHETIC, taps);
        }
      }
      const n = mod ? 91 : 71, table = mod ? 0x1182c350 : 0x11831150;
      const taps = tables().get(table)!;
      const line = Array.from({ length: n }, (_, k) => (k - 33) / 64);
      const queue = [...line.slice(-2), ...line.slice(0, -2)];
      for (const [j, sample] of [-0.75, 0.125, 1, -1.5].entries()) {
        queue.shift();
        queue.push(sample);
        // The ramp and all partial sums are exact multiples of 1/64.
        const values = mod ? queue : queue.filter((_, k) => k % 2 === 0);
        const sum = values.reduce((total, x, k) => total + x * (k + 1), 0);
        line[(n - 2 + j) % n] = sample;
        checkStep(trials[i++], seed, mod, sum, (n - 1 + j) % n, line, table, taps);
      }
    }
  }
  assert.equal(i, 86);
  assert.equal(trials.length, i);
});

test("checkFirSteps uses the supplied controls and both coefficient tables", () => {
  for (const [table, trial] of [[AF_TABLE, 22], [MOD_TABLE, 39]]) {
    const changed = tables();
    changed.get(table)!.fill(0);
    assert.throws(() => checkFirSteps(stream, changed, vectors), { message: `DSP FIR trial ${trial} mismatch` });
  }
  const changed = structuredClone(vectors);
  changed.steps[0].samples[0] = -1;
  assert.throws(() => checkFirSteps(stream, tables(), changed), /FIR trial 9 mismatch/);
});

test("checkFirSteps rejects changed calls, accesses, results, state, guards, order and length", () => {
  // Synthetic fir_trials(tables()) at d71a7578, not probe output.
  assert.equal(stream.length, 49_944);
  assert.equal(createHash("sha256").update(stream).digest("hex"),
    "0d8c0f1b47ff5ef31f94f4dfdf857e17e378c0e3173429bab4129e7481cefb63");
  checkFirSteps(Uint8Array.from(stream), tables(), vectors);
  const called = stream.indexOf(Buffer.concat([words(0x11816a00), Buffer.of(0), words(LINK, STACK, 5, 5)]));
  const resumed = stream.indexOf(Buffer.concat([words(LINK), Buffer.of(0), words(LINK, STACK, 0)]), called);
  const result = stream.indexOf(Buffer.concat([words(RETURN), Buffer.of(0), words(LINK, STACK)]), resumed);
  const store = stream.indexOf(access(STORE + LINE + 12, floats(1)));
  const first = access(LINE, floats(0)), second = access(SYNTHETIC, floats(2));
  const pair = stream.indexOf(Buffer.concat([first, second]), resumed);
  assert.ok(store >= 0 && called > store && resumed > called && pair > resumed && result > pair);
  const reordered = Buffer.from(stream);
  reordered.set(Buffer.concat([second, first]), pair);
  assert.throws(() => checkFirSteps(reordered, tables(), vectors), /FIR trial 27 mismatch/);
  for (const [trial, start, offsets] of [
    [0, 0, [5, 13, 17, 70]], [9, store, [0, 4, 5]], [27, called, [5, 13, 17]],
    [27, resumed, [13, 17]], [27, result, [9, 13, 17, 37, 61]], [85, stream.length, [-16, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Buffer.from(stream);
      bad[start + offset] ^= 1;
      assert.throws(() => checkFirSteps(bad, tables(), vectors), { message: `DSP FIR trial ${trial} mismatch` });
    }
  }
  const swapped = Buffer.concat(trials.toSpliced(9, 2, trials[10], trials[9]));
  assert.throws(() => checkFirSteps(swapped, tables(), vectors), /FIR trial 9 mismatch/);
  assert.throws(() => checkFirSteps(stream.subarray(0, -1), tables(), vectors), /FIR trial 85 mismatch/);
  const extra = Buffer.concat([stream, Buffer.of(0)]);
  assert.throws(() => checkFirSteps(extra, tables(), vectors), /unexpected data after final/);
  assert.deepEqual(FIR_VECTORS.remainders, vectors.remainders);
  assert.deepEqual(
    FIR_VECTORS.steps,
    vectors.steps.map(({ index, delay, samples, step, mod }) => ({
      index, delay, samples,
      step: { coefficients: step.coefficients },
      mod: { coefficients: mod.coefficients },
    })),
  );
  const map = tables();
  assert.deepEqual(checkFirStepsReport(Buffer.concat([map.get(AF_TABLE)!, map.get(MOD_TABLE)!, stream])), { records: 86 });
});
