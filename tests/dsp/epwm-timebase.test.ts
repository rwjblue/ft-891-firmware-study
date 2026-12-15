import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkEpwmTimebase, epwmTimebaseRecord, epwmTimebaseTrials } from "../../tools/dsp/epwm-timebase.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const rows = [...epwmTimebaseTrials()], report = Buffer.concat(rows);
// Per control: 37 clock calls, 57 periods, sync disable, 14 sync-out/emulation pairs and startup.
const allSet = 3 * 124, startup = 123;

function entry(row: Buffer, offset: number, count = 4): number[] {
  return Array.from({ length: count }, (_, i) => row.readUInt32LE(offset + i * 4));
}

function accesses(data: Buffer): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < data.length;) {
    const width = data[i + 4];
    events.push([data.readUInt32LE(i), width, data.readUIntLE(i + 5, width)]);
    i += 5 + width;
  }
  return events;
}

function image(row: Buffer): number[] {
  const tail = row.subarray(-18);
  return Array.from({ length: 9 }, (_, i) => tail.readUInt16LE(2 * i));
}

test("clock divides unsigned, adds a second division only above 14 and wraps the slow prescaler", () => {
  // Ratio, final prescaler bits and (when present) second quotient.
  for (const [ratio, bits, scaled] of [
    [0, 0], [1, 0], [2, 0x80], [13, 0x300], [14, 0x380], [15, 0x380, 1],
    [27, 0x380, 1], [28, 0x780, 2], [41, 0x780, 2], [42, 0x780, 3],
    [55, 0x780, 3], [56, 0xb80, 4], [111, 0xb80, 7], [112, 0xf80, 8],
    [223, 0xf80, 15], [224, 0x1380, 16], [447, 0x1380, 31], [448, 0x1780, 32],
    [895, 0x1780, 63], [896, 0x1b80, 64], [1791, 0x1b80, 127], [1792, 0x1f80, 128],
    [3583, 0x1f80, 255], [3584, 0x380, 256],
  ]) {
    const source = ratio * 1000 + 999;
    const row = epwmTimebaseRecord(0xffff, "clock", 1000, source);
    assert.deepEqual(entry(row, 0), [0x118136f4, source, 1000, ratio]);
    assert.equal(row.length, scaled === undefined ? 62 : 78);
    if (scaled !== undefined) assert.deepEqual(entry(row, 16), [0x1181370c, ratio, 14, scaled]);
    assert.equal(image(row)[1], 0xe07f | bits, `ratio ${ratio}`);
  }
  // With bit 13 initially clear, exponent 8 must wrap without spilling out of the field.
  assert.equal(image(rows[34])[1], 0x380);
  assert.throws(() => epwmTimebaseRecord(0, "clock", 0, 1000), /zero ePWM1 time-base divisor/);
  assert.deepEqual(entry(rows[36], 0), [0x118136f4, 0xffffffff, 0x80000000, 1]);
  const clock = rows[allSet + 35];
  assert.deepEqual(entry(clock, 0), [0x118136f4, 184_320_000, 18_432_000, 10]);
  assert.deepEqual(accesses(clock.subarray(16, -18)), [
    [0x01f02000, 2, 0xffff], [0x81f02000, 2, 0xe3ff],
    [0x01f02000, 2, 0xe3ff], [0x81f02000, 2, 0xe2ff],
  ]);
  assert.deepEqual(image(clock), [0xa4fe, 0xe2ff, 0xa502, 0xa504, 0xa506, 0xa508, 0xa50a, 0xa50c, 0xa50e]);
});

test("period truncates before halving only for exact mode 2, after writing load then mode", () => {
  for (const [mode, load, bits, period] of [
    [0, 1, 8, 3], [1, 8, 1, 3], [2, 2, 2, 1], [3, 0, 3, 3], [0x10002, 0x10001, 10, 3],
  ]) {
    const row = epwmTimebaseRecord(0xfff4, "period", 0x10003, 1, mode, load);
    assert.deepEqual(entry(row, 0), [0x118137e4, 0x10003, 1, 0x10003]);
    assert.deepEqual(accesses(row.subarray(16, -18)), [
      [0x01f02000, 2, 0xfff4], [0x81f02000, 2, 0xfff4 | (bits & 8)],
      [0x01f02000, 2, 0xfff4 | (bits & 8)], [0x81f02000, 2, 0xfff4 | bits], [0x81f0200a, 2, period],
    ]);
    assert.deepEqual(image(row), [0xa4fe, 0xfff4 | bits, 0xa502, 0xa504, 0xa506, 0xa508, period, 0xa50c, 0xa50e]);
  }
  assert.deepEqual(entry(rows[93], 0), [0x118137e4, 0xffffffff, 1, 0xffffffff]);
  assert.equal(image(rows[93])[6], 0x7fff);
});

test("sync-out can set bits outside its cleared field, but emulation masks the argument", () => {
  for (const [call, expected] of [
    [["sync"], 0x8080], [["out", 3], 0x8087], [["out", 0x10040], 0x80c4],
    [["emulation", 3], 0x84], [["emulation", 0x4001], 0x4084],
  ] as const) {
    const row = epwmTimebaseRecord(0x8084, ...call);
    assert.deepEqual(accesses(row.subarray(0, -18)), [[0x01f02000, 2, 0x8084], [0x81f02000, 2, expected]]);
    assert.equal(image(row)[1], expected);
  }
  assert.equal(image(epwmTimebaseRecord(0xffff, "out", 0x10))[1], 0xffdf);
});

test("startup records both config words, five calls and same-value writes, stopping before compares", () => {
  const row = rows[startup];
  assert.equal(row.length, 291);
  assert.deepEqual(accesses(row.subarray(0, 36)), [
    [0x01c14134, 4, 0], [0x81c14134, 4, 2], [0x01c14180, 4, 0xffffffff], [0x81c14180, 4, 0xffffffff],
  ]);
  assert.deepEqual(entry(row, 36, 5), [0x118136e8, 0x11814ee8, 0x01f02000, 18_432_000, 184_320_000]);
  assert.deepEqual(entry(row, 56), [0x118136f4, 184_320_000, 18_432_000, 10]);
  assert.deepEqual(accesses(row.subarray(72, 100)), [
    [0x01f02000, 2, 0], [0x81f02000, 2, 0], [0x01f02000, 2, 0], [0x81f02000, 2, 0x280],
  ]);
  assert.deepEqual(entry(row, 100, 7), [0x118137d4, 0x11814f0c, 0x01f02000, 18_432_000, 72_282, 0, 1]);
  assert.deepEqual(entry(row, 128), [0x118137e4, 18_432_000, 72_282, 255]);
  assert.deepEqual(accesses(row.subarray(144, 179)), [
    [0x01f02000, 2, 0x280], [0x81f02000, 2, 0x288], [0x01f02000, 2, 0x288], [0x81f02000, 2, 0x288],
    [0x81f0200a, 2, 255],
  ]);
  assert.deepEqual(entry(row, 179, 3), [0x118136e0, 0x11814f18, 0x01f02000]);
  assert.deepEqual(accesses(row.subarray(191, 205)), [[0x01f02000, 2, 0x288], [0x81f02000, 2, 0x288]]);
  assert.deepEqual(entry(row, 205), [0x118137c0, 0x11814f28, 0x01f02000, 0x30]);
  assert.deepEqual(accesses(row.subarray(221, 235)), [[0x01f02000, 2, 0x288], [0x81f02000, 2, 0x2b8]]);
  assert.deepEqual(entry(row, 235), [0x118137a8, 0x11814f36, 0x01f02000, 0]);
  assert.deepEqual(accesses(row.subarray(251, 265)), [[0x01f02000, 2, 0x2b8], [0x81f02000, 2, 0x2b8]]);
  assert.deepEqual(entry(row, 265, 2), [2, 0xffffffff]);
  assert.deepEqual(image(row), [0xa4fe, 0x2b8, 0xa502, 0xa504, 0xa506, 0xa508, 255, 0xa50c, 0xa50e]);
  assert.deepEqual(entry(rows[2 * 124 + startup], 265, 2), [0x5b5a5b52, 0xa4a5b4a5]);
  assert.deepEqual(entry(rows[allSet + startup], 265, 2), [0xfffffff2, 0x1000]);
  assert.equal(image(rows[allSet + startup])[1], 0x22f8);
});

test("checkEpwmTimebase accepts both seed schedules and respects an offset Uint8Array view", () => {
  assert.equal(rows.length, 992);
  assert.deepEqual(rows.slice(496), rows.slice(0, 496));
  assert.equal(report.length, 62128);
  // Synthetic epwm_timebase_trials() at 00394681, not a hardware trace.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "d780e38e9adda4db7a0b8de220b8979558be1c64673ec6dffd18d863e7249f4e");
  assert.equal(framedRecordSha256(rows), "622792c76a58857055b6344b319460bbd55efa58f4ed65e13ccf63f361442083");
  checkEpwmTimebase(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkEpwmTimebase(padded.subarray(1, -1));
});

test("checkEpwmTimebase rejects changes to divisions, accesses, caller boundaries and guards in either seed", () => {
  for (const [index, offset, mask = 1] of [
    [0, 8], [15, 16], [15, 28], [36, 7], [36, 7, 0x80], // Divisor, second link and result, source high byte.
    [37, 20], [94, 7], [startup, 23], // TBCTL width, sync-disable write, config read.
    [startup, 40], [startup, 44], [startup, 120], [startup, 165], [startup, 177], // Link, base, mode, same-value write, period.
    [991, 235], [991, 239], [991, 265], [991, 269], // Last helper and return link, both config guards.
    [991, -18], [991, -16], [991, -6], [991, -1], // Leading guard, TBCTL, TBPRD, untouched CMPCTL.
  ]) {
    const bad = Buffer.from(rows[index]);
    bad[offset < 0 ? bad.length + offset : offset] ^= mask;
    assert.throws(() => checkEpwmTimebase(Buffer.concat(rows.with(index, bad))), {
      message: `unexpected ePWM1 time-base record ${index}`,
    });
  }
});

test("checkEpwmTimebase rejects reordered calls or records, truncation and trailing bytes", () => {
  const swapped = Buffer.from(rows[startup]);
  swapped.set(rows[startup].subarray(235, 265), 205);
  swapped.set(rows[startup].subarray(205, 235), 235);
  assert.throws(() => checkEpwmTimebase(Buffer.concat(rows.with(startup, swapped))), /ePWM1 time-base record 123$/);
  const reordered = rows.with(0, rows[1]).with(1, rows[0]);
  assert.throws(() => checkEpwmTimebase(Buffer.concat(reordered)), /ePWM1 time-base record 0$/);
  assert.throws(() => checkEpwmTimebase(report.subarray(0, report.length / 2)), /ePWM1 time-base record 496$/);
  assert.throws(() => checkEpwmTimebase(report.subarray(0, -1)), /ePWM1 time-base record 991$/);
  assert.throws(() => checkEpwmTimebase(Buffer.concat([report, Buffer.of(0)])), /extra ePWM1 time-base records/);
});
