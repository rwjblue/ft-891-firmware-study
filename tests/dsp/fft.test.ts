import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bitrev, checkFft, checkFftReport, fftTrials, radix2, tableRoots, transform } from "../../tools/dsp/fft.ts";

type Pair = [number, number];
const vector: { samples: Pair[]; bins: Pair[]; rawOrder: number[] } = JSON.parse(
  readFileSync(new URL("./fft.json", import.meta.url), "utf8"),
);

test("the eight complex bins match a direct negative-exponent DFT without division by N", () => {
  const { samples, bins } = vector;
  assert.ok(Array.isArray(samples) && samples.length === 8);
  const expected = samples.map((_, k) => {
    let re = 0, im = 0;
    for (const [j, pair] of samples.entries()) {
      assert.ok(Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
      const [x, y] = pair;
      const angle = -2 * Math.PI * j * k / samples.length;
      re += x * Math.cos(angle) - y * Math.sin(angle);
      im += x * Math.sin(angle) + y * Math.cos(angle);
    }
    // This dyadic control agrees after one final rounding. Not a general FFT error bound.
    return [Math.fround(re), Math.fround(im)];
  });
  assert.deepEqual(bins, expected);
  assert.notDeepEqual(expected[1], expected[7], "opposite signs must be distinguishable");
  assert.equal(new Set(expected.map(pair => pair.join(","))).size, 8);
});

test("the raw FFT order separates even and odd bins at every level", () => {
  function split(indices: number[]): number[] {
    if (indices.length === 1) return indices;
    return [...split(indices.filter((_, i) => i % 2 === 0)), ...split(indices.filter((_, i) => i % 2 === 1))];
  }
  assert.deepEqual(vector.rawOrder, split([0, 1, 2, 3, 4, 5, 6, 7]));
});

const buffer = 0x118288a0, data = buffer + 0x100, table = buffer + 0x400;
const store = 0x80000000, stack = 0x11835d20;
const r = Math.fround(Math.sqrt(0.5));
const roots: Pair[] = [[1, 0], [0, 1], [r, r], [-r, r]];

function floats(...values: number[]): Buffer {
  const bytes = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => bytes.writeFloatLE(value, 4 * i));
  return bytes;
}

function syntheticTable(n: number): Buffer {
  // Subdivide the semicircle without reversing index bits.
  const angles = [0];
  for (let step = Math.PI / 2; angles.length < n / 2; step /= 2) {
    angles.push(...angles.map(x => x + step));
  }
  return floats(...angles.flatMap(x => [Math.cos(x), Math.sin(x)]));
}

const tables = { 512: syntheticTable(512), 1024: syntheticTable(1024) };
const trials = [...fftTrials(tables)];
const records = trials.map(([, record]) => record);

test("radix2 emits the DFT vector in raw order and bitrev restores natural order", () => {
  const raw = radix2([], data, vector.samples, table, roots);
  const natural = floats(...vector.bins.flat());
  assert.deepEqual(raw, floats(...vector.rawOrder.flatMap(i => vector.bins[i])));
  assert.deepEqual(bitrev([], data, raw), natural);
  const record = transform(0, 8, roots);
  // Two swaps (eight word accesses apiece) separate the guarded snapshots.
  const before = record.length - 80 - 2 * 8 * 9 - 80;
  assert.deepEqual(record.subarray(before + 8, before + 72), raw);
  assert.deepEqual(record.subarray(-72, -8), natural);
});

test("the butterfly weights the upper pair before both stores and reloads the lower pair bytewise", () => {
  function byteAccesses(address: number, x: number, y: number): Buffer {
    const bytes = Buffer.alloc(48);
    floats(x, y).forEach((value, i) => {
      bytes.writeUInt32LE(address + i, 6 * i);
      bytes[6 * i + 4] = 1;
      bytes[6 * i + 5] = value;
    });
    return bytes;
  }
  const events: Buffer[] = [];
  const raw = radix2(events, data, [[3, -7], [4, 6]], table, [[0.5, -1]]);
  // (4 + 6i) * (0.5 + i) = -4 + 7i.
  assert.deepEqual(raw, floats(-1, 0, 7, -14));
  assert.deepEqual(Buffer.concat(events), Buffer.concat([
    byteAccesses(table, 0.5, -1), byteAccesses(data + 8, 4, 6), byteAccesses(data, 3, -7),
    byteAccesses(store + data + 8, 7, -14), byteAccesses(data, 3, -7), byteAccesses(store + data, -1, 0),
  ]));
  const swaps: Buffer[] = [];
  assert.deepEqual(bitrev(swaps, data, raw), raw);
  assert.equal(Buffer.concat(swaps).length, 0);
});

test("radix2 rounds each product and the weighted sum before cancellation", () => {
  const ulp = 2 ** -23;
  // (1 + ulp)(1 - ulp) rounds to 1, so adding -1 leaves no residue.
  const product = radix2([], data, [[0, 0], [1 - ulp, -1]], table, [[1 + ulp, 1]]);
  assert.deepEqual(product, floats(0, -2, 0, 2));
  // The tie at 1 + ulp/2 also rounds to 1 before the lower input is added.
  const sum = radix2([], data, [[-1, 0], [1, ulp / 2]], table, [[1, 1]]);
  assert.deepEqual(sum, floats(0, -1 + ulp / 2, -2, 1 - ulp / 2));
});

test("only DC and Nyquist survive changing twiddle one; the shifted impulse turns clockwise", () => {
  const changed = transform(0, 8, [roots[0], [0, -0.5], ...roots.slice(2)]).subarray(-72, -8);
  const same = vector.bins.flatMap((pair, i) => changed.subarray(8 * i, 8 * i + 8).equals(floats(...pair)) ? [i] : []);
  assert.deepEqual(same, [0, 4]);
  const impulse = transform(0, 8, roots, true).subarray(-72, -8);
  assert.deepEqual(impulse, floats(1, 0, r, -r, 0, -1, -r, -r, -1, 0, -r, r, 0, 1, r, r));
});

test("bitrev swaps raw words in order without touching fixed points or quieting signaling NaNs", () => {
  const pairs = Array.from({ length: 16 }, (_, i) => {
    const pair = Buffer.alloc(8);
    pair.writeUInt32LE(0x7f800001 + i);
    pair.writeUInt32LE(0x80000000 + i, 4);
    return pair;
  });
  const indices = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
  const events: Buffer[] = [];
  const raw = Buffer.concat(pairs);
  const ordered = bitrev(events, buffer, raw);
  assert.deepEqual(ordered, Buffer.concat(indices.map(i => pairs[i])));
  assert.deepEqual(raw, Buffer.concat(pairs));
  const accesses = Buffer.concat(events);
  assert.equal(accesses.length, 6 * 8 * 9);
  const addresses = Array.from({ length: 6 * 8 }, (_, i) => {
    assert.equal(accesses[9 * i + 4], 4);
    return accesses.readUInt32LE(9 * i);
  });
  assert.deepEqual(addresses.slice(0, 8), [
    buffer + 12, buffer + 8, buffer + 64, buffer + 68,
    store + buffer + 68, store + buffer + 64, store + buffer + 8, store + buffer + 12,
  ]);
  for (const [i, address] of addresses.entries()) {
    const offset = (address % store) - buffer;
    const source: Buffer = address >= store ? ordered : raw;
    assert.equal(accesses.readUInt32LE(9 * i + 5), source.readUInt32LE(offset));
  }
  const touched = addresses.map(addr => Math.floor(((addr % store) - buffer) / 8));
  assert.deepEqual(new Set(touched), new Set([1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14]));
  assert.deepEqual(touched.filter((_, i) => i % 8 === 0), [1, 2, 3, 5, 7, 11]);
});

test("FFT tables require complete, positive-sine roots in group order and power-of-two input", () => {
  for (const n of [512, 1024] as const) {
    const bytes = tables[n];
    const padded = Buffer.concat([Buffer.of(1), bytes]);
    assert.equal(tableRoots(padded.subarray(1), n).length, n / 2);
    for (const wrong of [bytes.subarray(0, -1), padded]) assert.throws(() => tableRoots(wrong, n), /bytes/);
    for (const bad of [[0, -1], [r, r], [NaN, 1], [0, NaN]]) {
      const wrong = Buffer.from(bytes);
      wrong.set(floats(...bad), 8);
      assert.throws(() => tableRoots(wrong, n), /twiddle at 1$/);
    }
    const last = Buffer.from(bytes);
    last.writeFloatLE(0, last.length - 8);
    assert.throws(() => tableRoots(last, n), { message: `unexpected ${n}-point FFT twiddle at ${n / 2 - 1}` });
  }
  for (const n of [0, 1, 6]) {
    assert.throws(() => radix2([], data, Array(n).fill([0, 1]), table, roots.slice(0, n / 2)), /power of two/);
    assert.throws(() => bitrev([], data, Buffer.alloc(8 * n)), /power of two/);
  }
  assert.throws(() => bitrev([], data, Buffer.alloc(17)), /complete FFT pairs/);
  for (const count of [1, 3]) {
    assert.throws(() => radix2([], data, vector.samples.slice(0, 4), table, roots.slice(0, count)), /half as many/);
  }
});

test("both large transforms agree with an independent direct DFT", () => {
  for (const [record, n] of [[records[13], 512], [records[14], 1024]] as const) {
    const ordered = record.subarray(-8 * n - 8, -8);
    const samples = Array.from({ length: 2 * n }, (_, i) => ((37 * i + 11) % 211 - 105) / 128);
    const cosine = Array.from({ length: n }, (_, i) => Math.cos(-2 * Math.PI * i / n));
    const sine = Array.from({ length: n }, (_, i) => Math.sin(-2 * Math.PI * i / n));
    for (let k = 0; k < n; k++) {
      let re = 0, im = 0;
      for (let j = 0; j < n; j++) {
        const c = cosine[j * k % n], s = sine[j * k % n];
        re += samples[2 * j] * c - samples[2 * j + 1] * s;
        im += samples[2 * j] * s + samples[2 * j + 1] * c;
      }
      // These two controls accumulate binary32 rounding at every butterfly.
      assert.ok(Math.abs(ordered.readFloatLE(8 * k) - re) < 3e-5, `${n} bin ${k} real`);
      assert.ok(Math.abs(ordered.readFloatLE(8 * k + 4) - im) < 3e-5, `${n} bin ${k} imaginary`);
    }
  }
});

test("each seed clears exactly 8 KiB in doublewords and saves A10 as a word", () => {
  for (const [index, seed] of [[0, 0], [6, 0x5a5a5a5a]]) {
    const clear = records[index];
    assert.equal(clear.length, 1024 * 13 + 8208);
    for (let i = 0; i < 1024; i++) {
      assert.equal(clear.readUInt32LE(i * 13), store + buffer + i * 8);
      assert.equal(clear[i * 13 + 4], 8);
      assert.equal(clear.readBigUInt64LE(i * 13 + 5), 0n);
    }
    assert.deepEqual(clear.subarray(-8200, -8), Buffer.alloc(8192));
    for (let i = 0; i < 8; i++) {
      assert.equal(clear.at(-8208 + i), (0x98 + i) ^ (seed & 0x7f));
      assert.equal(clear.at(-8 + i), (0xa0 + i) ^ (seed & 0x7f));
    }
    const two = records[index + 1];
    assert.equal(two.readUInt32LE(), store + stack);
    assert.equal(two[4], 4);
    assert.equal(two.readUInt32LE(5), seed ? 0x5a5a5a72 : 0);
    assert.equal(two.readUInt32LE(9 + 6 * 48), stack);
    assert.deepEqual(two.subarray(9 + 6 * 48 + 4, 9 + 6 * 48 + 9), two.subarray(4, 9));
  }
});

test("checkFft verifies the complete synthetic report including access order, widths, guards and extent", () => {
  const labels = ["clear", "2-point", "4-point", "8-point", "shifted impulse", "changed twiddle"];
  assert.deepEqual(trials.map(([label]) => label), [...labels, ...labels, "tag permutation", "512-point", "1024-point"]);
  const lengths = [21520, 370, 1290, 3538, 3538, 3538];
  assert.deepEqual(records.map(record => record.length), [...lengths, ...lengths, 576, 603010, 1330050]);
  const report = Buffer.concat(records);
  // Python fft_trials(synthetic_tables()) at d71a7578, not a stock trace.
  assert.equal(report.length, 2_001_224);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "c8ccb79d7ff91f45fbf0fe4fb3f3b9a9ed5ce95d0876e5877af927f0b615bade");
  checkFft(Uint8Array.from(report), tables);
  const two = records[0].length;
  const tags = records.slice(0, 12).reduce((start, record) => start + record.length, 0);
  for (const [label, start, offsets] of [
    ["clear", 0, [4, two - 8208, two - 1]],
    ["2-point", two, [4, 9, 9 + 4, 9 + 48, 9 + 48 * 3 + 5, records[1].length - 64]],
    ["tag permutation", tags, [4, 9 * 4 + 5]],
    ["1024-point", report.length, [-9, -1]],
  ] as const) {
    for (const offset of offsets) {
      report[start + offset] ^= 1;
      assert.throws(() => checkFft(report, tables), { message: `unexpected FFT ${label} accesses, result or guards` });
      report[start + offset] ^= 1;
    }
  }
  // Swap just the upper and lower reads, leaving the stores and bins intact.
  const reordered = Buffer.from(report);
  const upper = two + 9 + 48, lower = upper + 48;
  reordered.set(report.subarray(lower, lower + 48), upper);
  reordered.set(report.subarray(upper, upper + 48), lower);
  assert.throws(() => checkFft(reordered, tables), /FFT 2-point/);
  const swapped = records.toSpliced(4, 2, records[5], records[4]);
  assert.throws(() => checkFft(Buffer.concat(swapped), tables), /FFT shifted impulse/);
  assert.throws(() => checkFft(report.subarray(0, -1), tables), /FFT 1024-point/);
  assert.throws(() => checkFft(Buffer.concat([report, Buffer.of(0)]), tables), /extra FFT/);

  // A legal one-ULP change must reach the actual trial, not just the validator.
  const changed = Buffer.from(tables[512]);
  changed.writeFloatLE(1 + 2 ** -23);
  assert.throws(() => checkFft(report, { ...tables, 512: changed }), /unexpected FFT 512-point/);
  changed.writeFloatLE(-1, 12);
  assert.throws(() => checkFft(report, { ...tables, 512: changed }), /twiddle at 1$/);
  assert.deepEqual(checkFftReport(Buffer.concat([tables[512], tables[1024], report])), { records: 15 });
});
