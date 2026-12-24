import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkCwZeroBeat, checkCwZeroBeatReport, cwZeroBeatTrials } from "../../tools/dsp/cw-zerobeat.ts";
import { bits, words } from "../../tools/dsp/words.ts";

// Same artificial sections and roots as test_dsp_cw_zerobeat.py, not firmware data.
const angles = [0];
for (let step = Math.PI / 2; angles.length < 256; step /= 2) angles.push(...angles.map(x => x + step));
const tables = {
  numerators: words(...[1, 0.25, 0, -0.5, -0.5, 0, 0.125, 0, 0.125, 2, 0, 0, -0.5, 0, 0, 0.25, 0, 0].map(bits)),
  denominators: words(bits(0.25), ...Array(11).fill(0)),
  twiddles: words(...angles.flatMap(x => [bits(Math.cos(x)), bits(Math.sin(x))])),
};
const trials = [...cwZeroBeatTrials(tables)], records = new Map(trials);
const slots = 104 + 18 + 24 + 8, fft = slots + 80 + 208, input = fft + 4096, power = fft + 6144;
const snapshot = fft + 8192 + 8 + 16;
const data = (name: string) => records.get(name)!.subarray(-snapshot);

test("reset preserves the gap, pointers, status, sample buffers and guards under both seeds", () => {
  for (const [name, seed] of [["reset 0x0", 0], ["reset 0x5a5a5a5a", 0x5a]] as const) {
    const ram = data(name);
    assert.deepEqual(ram.subarray(8, 44), Buffer.alloc(36));
    assert.deepEqual(ram.subarray(44, 48), Buffer.from([0xd4, 0xd5, 0xd6, 0xd7].map(x => x ^ seed)));
    assert.deepEqual(ram.subarray(48, 96), Buffer.alloc(48));
    assert.equal(ram.readUInt16LE(112), 0);
    assert.equal(ram.filter(x => x === 0).length, 36 + 48 + 2);
  }
});

test("six synthetic sections give two decimated nonzero impulse samples; a cache hit keeps a stale target", () => {
  const cold = data("cursor 0"), hit = data("cursor 480");
  // After cancellation the impulse polynomial is (1 + z^-1)(1 + z^-2) / 64.
  assert.equal(cold.readFloatLE(input), 1 / 64);
  assert.equal(cold.readFloatLE(input + 4), 1 / 64);
  assert.ok(cold.subarray(input + 8, input + 64).every(x => x === 0));
  assert.ok(cold.subarray(input + 64, power).every(x => x !== 0));
  assert.equal(cold.readFloatLE(12), 500);
  assert.equal(hit.readFloatLE(12), 600);
  assert.equal(cold.readUInt16LE(24), 16);
  assert.equal(hit.readUInt16LE(24), 496);
  for (const ram of [cold, hit]) {
    assert.equal(ram.readUInt16LE(8), 50);
    assert.equal(ram.readUInt16LE(112), 0);
    assert.deepEqual(ram.subarray(130, 138), words(0x118298a0, 0x1182a0a0));
    assert.ok(ram.subarray(slots, slots + 2).every(x => x !== 0));
    assert.ok(ram.subarray(fft, input).every(x => x !== 0));
    assert.ok(ram.subarray(power, power + 2048).every(x => x !== 0));
  }
});

test("linked 512-point square-prefix spectrum agrees with a direct DFT of the supplied history and two taps", () => {
  const wave = data("square prefix"), silent = data("silence");
  assert.ok(silent.subarray(fft, fft + 8192).every(x => x === 0));
  assert.deepEqual(silent.subarray(130, 138), words(0x1182a0a0, 0x118298a0));
  assert.equal(wave.readUInt16LE(24), 0);
  assert.equal(wave.readUInt16LE(8), 50);
  assert.equal(wave.readFloatLE(12), 600);
  const samples = Array.from({ length: 512 }, (_, i) => i < 496 ? (i % 8 < 4 ? 1 : -1) / 128 : i < 498 ? 1 / 64 : 0);
  for (let k = 0; k < 512; k++) {
    let real = 0, imag = 0;
    for (let i = 0; i < 512; i++) {
      const angle = 2 * Math.PI * i * k / 512;
      real += samples[i] * Math.cos(angle);
      imag -= samples[i] * Math.sin(angle);
    }
    assert.ok(Math.abs(real - wave.readFloatLE(fft + 8 * k)) < 1e-6);
    assert.ok(Math.abs(imag - wave.readFloatLE(fft + 8 * k + 4)) < 1e-6);
    assert.ok(Math.abs(real ** 2 + imag ** 2 - wave.readFloatLE(power + 4 * k)) < 2e-6);
  }
});

test("the first maximum sets the bin, but more than ten powers strictly above 0.707 of peak suppress the offset", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./cw-zerobeat.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const remaining = new Set(trials.map(([name]) => name).filter(name => !/^(reset|cursor)/.test(name)));
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 7 && row.slice(1).every(Number.isFinite));
    const [name, ...values] = row;
    assert.ok(remaining.delete(name));
    const ram = data(name);
    assert.deepEqual([ram.readUInt16LE(26), ram.readFloatLE(12), ram.readFloatLE(32), ram.readFloatLE(36),
      ram.readUInt16LE(40), ram.readInt16LE(slots)], values, name);
    assert.equal(ram.readInt16LE(16), ram.readInt16LE(slots));
  }
  assert.equal(remaining.size, 0);
  assert.deepEqual(data("changed target").subarray(fft), data("bin 78").subarray(fft));
  assert.equal(data("changed target").readUInt32LE(power + 78 * 4), 0x3d4cccce);
  assert.equal(data("10 equal").readFloatLE(power + 511 * 4), Math.fround(0.707));
  for (const [name, count] of [["10 equal", 1], ["9 above", 10], ["10 above", 11], ["scaled above", 11]] as const) {
    const ram = data(name);
    const powers = Array.from({ length: 512 }, (_, i) => ram.readFloatLE(power + i * 4));
    const threshold = Math.fround(0.707) * Math.max(...powers);
    assert.equal(powers.filter(x => x > threshold).length, count);
  }
});

test("checkCwZeroBeat matches Python on synthetic inputs and rejects reordered accesses, damaged guards and framing", () => {
  const report = Buffer.concat(trials.map(([, bytes]) => bytes));
  assert.equal(records.size, 17);
  assert.equal(report.length, 1_707_178);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "1aaec5bbb2dd98b65d4e0a21c7206730b2dd4c7e5f3ad837d889238872f8205a");
  checkCwZeroBeat(Uint8Array.from(report), tables);
  assert.throws(() => checkCwZeroBeat(report, { ...tables, numerators: tables.numerators.subarray(1) }), /six CW/);
  assert.throws(() => checkCwZeroBeat(report, { ...tables, denominators: Buffer.alloc(49) }), /six CW/);
  assert.throws(() => checkCwZeroBeat(report, { ...tables, twiddles: Buffer.alloc(2048) }), /twiddle/);
  // Swap the first two pair reads after the power pointer, without changing the final RAM.
  const start = trials.slice(0, 6).reduce((n, [, block]) => n + block.length, 0) + 9;
  const bad = Buffer.from(report);
  bad.set(report.subarray(start + 13, start + 26), start);
  bad.set(report.subarray(start, start + 13), start + 13);
  assert.throws(() => checkCwZeroBeat(bad, tables), /bin 76/);
  bad[trials[0][1].length - snapshot + 44] ^= 1;
  assert.throws(() => checkCwZeroBeat(bad, tables), /reset 0x0/);
  assert.throws(() => checkCwZeroBeat(report.subarray(0, -1), tables), /scaled above/);
  assert.throws(() => checkCwZeroBeat(Buffer.concat([report, Buffer.of(0)]), tables), /extra CW/);
  assert.deepEqual(checkCwZeroBeatReport(Buffer.concat([tables.numerators, tables.denominators, tables.twiddles, report])), { records: 17 });
});
