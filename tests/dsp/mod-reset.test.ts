import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkModResets, cwInit, modResetTrials, ssbInit } from "../../tools/dsp/mod-reset.ts";

const trials = [...modResetTrials()];
const records = trials.map(([, record]) => record);
const report = Buffer.concat([...records, ...records]);

type Access = [address: number, width: number, value: number];
function accesses(record: Buffer): Access[] {
  const events: Access[] = [];
  for (let at = 0; at < record.length;) {
    const width = record[at + 4];
    assert.ok(width === 2 || width === 4 || width === 8);
    const value = width === 8 ? Number(record.readBigUInt64LE(at + 5)) : record.readUIntLE(at + 5, width);
    events.push([record.readUInt32LE(at), width, value]);
    at += 5 + width;
  }
  return events;
}

test("modResetTrials matches the public Python record boundaries and both seeds combined", () => {
  // tools/dsp_mod_model.py at 9844d31a: mod_trials() per seed, then the unframed check_mod_resets report.
  assert.equal(records.length, 92);
  const framed = createHash("sha256");
  for (const record of records) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
  }
  assert.equal(framed.digest("hex"), "2b5adac06fb56bf7735432f97dbb8b7d71833128d623ee08352076bc6b039e92");
  assert.equal(report.length, 17506);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "c72983b1c85852a0eba2f525571c5580d08756489e86d91e10b1c99587fca23d");
});

test("baseband clears both 64-float buffers once in pipeline order and skips gaps in the tail", () => {
  const events = accesses(records[0]);
  assert.equal(events.length, 71);
  const pairs = events.slice(0, 64);
  const indices = pairs.map(([address]) => (address - 0x91832230) / 8);
  assert.deepEqual(indices, [
    2, 33, 34, 32, 35, 1, 3, 0,
    6, 37, 38, 36, 39, 5, 7, 10, 4,
    41, 42, 40, 43, 9, 11, 14, 8,
    45, 46, 44, 47, 13, 15, 18, 12,
    49, 50, 48, 51, 17, 19, 22, 16,
    53, 54, 52, 55, 21, 23, 26, 20,
    57, 58, 56, 59, 25, 27, 30, 24,
    61, 62, 60, 63, 29, 31, 28,
  ]);
  assert.deepEqual(pairs.toSorted(([a], [b]) => a - b),
    Array.from({ length: 64 }, (_, i) => [0x91832230 + i * 8, 8, 0]));
  assert.deepEqual(events.slice(64), [
    [0x91835d48, 4, 0], [0x91835d40, 4, 0], [0x91835d30, 4, 0], [0x91835d50, 4, 0],
    [0x91835d2c, 4, 0], [0x91835d2a, 2, 0], [0x91835d28, 2, 0],
  ]);
  assert.deepEqual(accesses(records[1]), [[0x91835eca, 2, 1]]);
});

test("ssbInit zero falls back to -150 with one read and an earlier carrier store", () => {
  const fallback = accesses(ssbInit(0, 0)), explicit = accesses(ssbInit(-150, 0));
  assert.deepEqual(fallback, [
    [0x118320be, 2, 0], [0x91835df0, 4, 0xbf800000], [0x91835ddc, 2, 0xff6a],
    [0x91835de0, 4, 0xc4bb8000], [0x918333d0, 8, 0], [0x91835dec, 4, 0],
    [0x918333d8, 8, 0], [0x91835de8, 4, 0], [0x91835de4, 4, 0x3fbc7edd],
  ]);
  assert.deepEqual(explicit, [
    [0x118320be, 2, 0xff6a], [0x118320be, 2, 0xff6a],
    fallback[1], fallback[2], fallback[4], fallback[3], ...fallback.slice(5),
  ]);
});

test("cwInit stores positive zero, preserves the signed shift and subtracts its carrier offset", () => {
  for (const zero of [0, -0]) {
    assert.deepEqual(accesses(cwInit(zero)), [
      [0x118320be, 2, 0], [0x91835e8c, 4, 0], [0x91835e80, 2, 0],
      [0x91835e84, 4, 0], [0x91835e88, 4, 0x3fc90fdb],
    ]);
  }
  assert.deepEqual(accesses(cwInit(-70)).slice(2, 4), [[0x91835e80, 2, 0xffba], [0x91835e84, 4, 0xc42f0000]]);
  // The rounded reciprocal gives 0x1.86652ep+0, one ULP below rounding 23300 / 96000 directly.
  const cw = cwInit(70);
  assert.deepEqual(accesses(cw).slice(2), [
    [0x91835e80, 2, 70], [0x91835e84, 4, 0x442f0000], [0x91835e88, 4, 0x3fc33297],
  ]);
  const f = Math.fround;
  assert.notEqual(cw.readFloatLE(cw.length - 4), f(f(23300 / 96000) * 2 * f(Math.PI)));
  assert.deepEqual(accesses(cwInit(2400)).at(-1), [0x91835e88, 4, 0]);
  for (const shift of [1, 70, 150, 2400, 32767]) {
    const phase = accesses(cwInit(shift)).at(-1)![2];
    assert.deepEqual(accesses(ssbInit(-shift, 1)).at(-1), [0x91835de4, 4, phase]);
  }
});

test("TX reset saves the stack, sets TX dirty and selects SSB side zero; any nonzero A4 reverses it", () => {
  const byName = new Map(trials);
  for (const shift of [0, 70, -150]) {
    const reset = accesses(byName.get(`TX reset ${shift}`)!);
    const sideZero = accesses(byName.get(`SSB ${shift}, A4=0`)!);
    assert.deepEqual(reset, [
      [0x91835d20, 4, 0x11800000], [0x91835ecc, 2, 1], ...sideZero, [0x11835d20, 4, 0x11800000],
    ]);
    const index = shift ? 2 : 1;
    assert.deepEqual(sideZero[index], [0x91835df0, 4, 0xbf800000]);
    for (const side of [1, -1, 0x10000]) {
      const nonzero = accesses(byName.get(`SSB ${shift}, A4=${side}`)!);
      assert.deepEqual(nonzero, sideZero.with(index, [0x91835df0, 4, 0x3f800000]));
    }
  }
});

test("checkModResets counts both seeds in a bounded view and rejects corrupt addresses, widths and values", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkModResets(padded.subarray(1, -1)), { records: 184 });
  for (const [start, seed] of [[0, "0x0"], [8753, "0x5a5a5a5a"]] as const) {
    for (const [offset, label] of [
      [0, "baseband"], [4, "baseband"], [12, "baseband"], [records[0].length + 5, "RX dirty"],
      [8752, "SSB 32767, A4=65536"],
    ] as const) {
      const bad = Buffer.from(report);
      bad[start + offset] ^= 1;
      assert.throws(() => checkModResets(bad), { message: `unexpected accesses at ${label} (seed ${seed})` });
    }
  }
});

test("checkModResets rejects swapped stores or trials, missing seeds, truncation and trailing bytes", () => {
  const swapped = Buffer.concat([report.subarray(13, 26), report.subarray(0, 13), report.subarray(26)]);
  assert.throws(() => checkModResets(swapped), /baseband \(seed 0x0\)/);
  const reordered = records.with(2, records[8]).with(8, records[2]);
  assert.throws(() => checkModResets(Buffer.concat([...records, ...reordered])), /CW -32768 \(seed 0x5a5a5a5a\)/);
  assert.throws(() => checkModResets(Buffer.concat(records)), /baseband \(seed 0x5a5a5a5a\)/);
  assert.throws(() => checkModResets(report.subarray(0, -1)), /SSB 32767, A4=65536 \(seed 0x5a5a5a5a\)/);
  for (const trailing of [0, 0x78]) {
    assert.throws(() => checkModResets(Buffer.concat([report, Buffer.of(trailing)])), /extra TX reset accesses/);
  }
});
