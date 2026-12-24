import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkCtcss, checkCtcssReport, ctcssTrials } from "../../tools/dsp/ctcss.ts";

// Same synthetic inputs as test_dsp_ctcss.py. No stock bin list or twiddle bytes.
const bins = [...Array.from({ length: 49 }, (_, i) => i + 29), 108];
const angles = [0];
for (let step = Math.PI / 2; angles.length < 512; step /= 2) angles.push(...angles.map(x => x + step));
const twiddles = Buffer.alloc(4096);
angles.forEach((x, i) => {
  twiddles.writeFloatLE(Math.cos(x), 8 * i);
  twiddles.writeFloatLE(Math.sin(x), 8 * i + 4);
});
const tables = { bins, twiddles };
const trials = [...ctcssTrials(tables)];
const records = new Map(trials);
const snapshot = 4168 + 72 + 8216;
const state = (record: Buffer) => record.subarray(-snapshot);
const result = (record: Buffer) => [state(record).readUInt16LE(40), state(record).readUInt16LE(4168 + 2)];

test("reset clears history and ring, but not the result, powers or status", () => {
  for (const [name, seed] of [["reset 0x0", 0], ["reset 0x5a5a5a5a", 0x5a]] as const) {
    const data = state(records.get(name)!);
    assert.deepEqual(data.subarray(8, 40), Buffer.alloc(32));
    assert.deepEqual(data.subarray(42, 50), Buffer.of(0, 0, 0, 0, 8, 0, 0, 0));
    assert.deepEqual(data.subarray(64, 4160), Buffer.alloc(4096));
    for (const offset of [40, 41, 52, 53, 54, 55, 56, 57, 58, 59]) assert.equal(data[offset], (0xb8 + offset) ^ seed);
    assert.deepEqual(data.subarray(4170, 4172), Buffer.of(0xd2 ^ seed, 0xd3 ^ seed));
  }
});

test("the first positive maximum wins; only a matching table index and nonzero gate set status", () => {
  assert.deepEqual(result(records.get("tie")!), [0, 1]);
  for (const name of ["tone zero", "tone four", "gate high byte"]) assert.deepEqual(result(records.get(name)!), [3, 1]);
  for (const name of ["cache mismatch", "gate clear"]) assert.deepEqual(result(records.get(name)!), [3, 0]);
  const four = records.get("tone four")!;
  assert.deepEqual(records.get("tone zero")!.subarray(0, -snapshot), four.subarray(0, -snapshot));
  const fft = four.subarray(-8200, -8);
  assert.deepEqual(fft.subarray(31 * 8, 34 * 8), Buffer.alloc(24));
  assert.equal(fft.readFloatLE(8), 9);
  assert.equal(fft.readFloatLE(8 * 120 + 4), 9);
  // Skip bin 30 and insert 78. The same bin 32 now wins at position 2, not 3.
  const moved = new Map(ctcssTrials({ ...tables, bins: bins.toSpliced(1, 1).toSpliced(48, 0, 78) }));
  assert.deepEqual(result(moved.get("tone four")!), [2, 0]);
});

const f = Math.fround;
function power(pair: unknown): number {
  assert.ok(Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
  const [real, imag] = pair.map(f);
  return f(f(real ** 2) + f(imag ** 2));
}

test("CTCSS power comparisons include equality at the floor and at five times the rival", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./ctcss.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const cases = new Set(["tone four", "ratio below", "first rival", "at floor", "below floor", "rounded products"]);
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 6);
    const [label, candidate, rival, peakWord, rivalWord, accepted] = row;
    assert.ok(cases.delete(label));
    const record = records.get(label)!;
    const data = state(record);
    assert.equal(data.readUInt32LE(52), Number(peakWord), label);
    assert.equal(data.readUInt32LE(56), Number(rivalWord), label);
    assert.equal(data.readFloatLE(52), power(candidate), label);
    assert.equal(data.readFloatLE(56), power(rival), label);
    assert.deepEqual(result(record), accepted ? [label === "at floor" ? 49 : 3, 1] : [50, 0]);
  }
  assert.equal(cases.size, 0);
  // Rounding only after summing the squares would turn a match into a miss.
  assert.ok(f(f(0.1) ** 2 + f(0.2) ** 2) < f(5 * power([0.1, 0])));
});

test("silence clears the preceding pair; the linked square wave agrees with a direct DFT", () => {
  const silence = records.get("silence")!, wave = records.get("square wave")!;
  assert.deepEqual(result(silence), [50, 0]);
  assert.deepEqual(silence.subarray(-8216, -8208), Buffer.from("9091929394959697", "hex"));
  assert.deepEqual(silence.subarray(-8208, -8), Buffer.alloc(8200));
  assert.ok(wave.subarray(-8216, -8200).every(x => x !== 0));
  assert.deepEqual(result(wave), [3, 1]);
  const peaks = [];
  for (let k = 2; k <= 119; k++) {
    let real = 0, imag = 0;
    for (let n = 0; n < 1024; n++) {
      const x = n % 32 < 16 ? 1 / 1024 : -1 / 1024;
      const phase = 2 * Math.PI * n * k / 1024;
      real += x * Math.cos(phase);
      imag -= x * Math.sin(phase);
    }
    if (real ** 2 + imag ** 2 > 1e-12) peaks.push({ k, power: real ** 2 + imag ** 2 });
  }
  assert.deepEqual(peaks.map(peak => peak.k), [32, 96]);
  assert.ok(peaks[0].power > 5 * peaks[1].power);
  for (const [i, peak] of peaks.entries()) assert.ok(Math.abs(state(wave).readFloatLE(52 + 4 * i) - peak.power) < 1e-7);
});

test("checkCtcss checks synthetic tables, ordered accesses, guards and complete records", () => {
  const report = Buffer.concat(trials.map(([, record]) => record));
  assert.equal(records.size, 15);
  // Digest of ctcss_trials() with the offline Python tables, not a stock trace.
  assert.equal(report.length, 2_863_019);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "3713b49831d45682e969761401fbd00f307acafec2656432c1bb71d241524d1e");
  checkCtcss(Uint8Array.from(report), tables);
  for (const bad of [bins.slice(1), bins.with(1, 29), bins.with(2, 31.5), bins.with(-1, 120)]) {
    assert.throws(() => checkCtcss(report, { ...tables, bins: bad }), /50 increasing CTCSS bins/);
  }
  assert.throws(() => checkCtcss(report, { ...tables, twiddles: twiddles.subarray(0, -1) }), /4096 bytes/);
  // Swap the first two table reads of the first supplied spectrum, leaving all final RAM unchanged.
  const start = trials.slice(0, 4).reduce((sum, [, record]) => sum + record.length, 0);
  const bad = Buffer.from(report);
  bad.set(report.subarray(start + 7, start + 14), start);
  bad.set(report.subarray(start, start + 7), start + 7);
  assert.throws(() => checkCtcss(bad, tables), /tone zero/);
  bad[records.get("reset 0x0")!.length - 1] ^= 1;
  assert.throws(() => checkCtcss(bad, tables), /reset 0x0/);
  assert.throws(() => checkCtcss(report.subarray(0, -1), tables), /rounded products/);
  assert.throws(() => checkCtcss(Buffer.concat([report, Buffer.of(0)]), tables), /extra CTCSS/);
  const binBytes = Buffer.alloc(100);
  bins.forEach((b, i) => binBytes.writeUInt16LE(b, 2 * i));
  assert.deepEqual(checkCtcssReport(Buffer.concat([binBytes, twiddles, report])), { records: 15 });
});
