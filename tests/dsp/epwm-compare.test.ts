import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkEpwmCompare, epwmCompareHelper, epwmCompareTrials } from "../../tools/dsp/epwm-compare.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const rows = [...epwmCompareTrials()], report = Buffer.concat(rows);
// Per control: 96 calls per channel, startup, seven duty calls and sixteen AGC calls.
const startup = 192, duty = 193, agc = 200, allSet = 3 * 216;

function result(row: Buffer): number[] {
  const tail = row.subarray(-16);
  return [tail.readUInt32LE(), ...Array.from({ length: 6 }, (_, i) => tail.readUInt16LE(4 + 2 * i))];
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

function entry(row: Buffer, offset: number): number[] {
  return Array.from({ length: 6 }, (_, i) => row.readUInt32LE(offset + i * 4));
}

test("only the channel's own full bit blocks an unforced compare", () => {
  for (const [channel, full, other] of [["A", 0x100, 0x200], ["B", 0x200, 0x100]] as const) {
    const blocked = epwmCompareHelper(full, channel, 1, 3, 0);
    assert.deepEqual(accesses(blocked.subarray(0, -16)), [[0x01f0200e, 2, full]]);
    assert.deepEqual(result(blocked), [0, 0xa500, full, 0xa502, 0xa503, 0xa504, 0xa505]);
    const allowed = epwmCompareHelper(other, channel, 1, 3, 0);
    assert.equal(result(allowed)[0], 1);
    const events = accesses(allowed.subarray(0, -16));
    assert.equal(events.length, 6);
    assert.deepEqual(events.slice(0, 2), [[0x01f0200e, 2, other], [0x01f0200e, 2, other]]);
  }
});

test("every nonzero force skips just the gate; mode and load each get a masked read/write pair", () => {
  const b = epwmCompareHelper(0xffff, "B", 2, 12, 2);
  assert.deepEqual(b, epwmCompareHelper(0xffff, "B", 0, 0, 0x10000));
  assert.deepEqual(accesses(b.subarray(0, -16)), [
    [0x01f0200e, 2, 0xffff], [0x81f0200e, 2, 0xffbf],
    [0x01f0200e, 2, 0xffbf], [0x81f0200e, 2, 0xffb3], [0x81f02014, 2, 0x9abc],
  ]);
  assert.deepEqual(result(b), [1, 0xa500, 0xffb3, 0xa502, 0xa503, 0x9abc, 0xa505]);
  const a = epwmCompareHelper(0, "A", 3, 0xfffe, 1);
  assert.deepEqual(accesses(a.subarray(0, -16)), [
    [0x01f0200e, 2, 0], [0x81f0200e, 2, 0x10],
    [0x01f0200e, 2, 0x10], [0x81f0200e, 2, 0x12], [0x81f02012, 2, 0x9abc],
  ]);
  assert.deepEqual(result(a), [1, 0xa500, 0x12, 0xa502, 0x9abc, 0xa504, 0xa505]);
});

test("startup passes A's updated control to B and records both helper links", () => {
  const row = rows[startup];
  assert.deepEqual(entry(row, 0), [0x01f02000, 0, 1, 3, 1, 0x11814f4e]);
  assert.deepEqual(accesses(row.subarray(24, 59)), [
    [0x01f0200e, 2, 0], [0x81f0200e, 2, 0x10],
    [0x01f0200e, 2, 0x10], [0x81f0200e, 2, 0x13], [0x81f02012, 2, 0],
  ]);
  assert.deepEqual(entry(row, 59), [0x01f02000, 200, 1, 12, 1, 0x11814f68]);
  assert.deepEqual(accesses(row.subarray(83, -16)), [
    [0x01f0200e, 2, 0x13], [0x81f0200e, 2, 0x53],
    [0x01f0200e, 2, 0x53], [0x81f0200e, 2, 0x53], [0x81f02014, 2, 200],
  ]);
  assert.deepEqual(result(row), [1, 0xa500, 0x53, 0xa502, 0, 200, 0xa505]);
  assert.deepEqual(result(rows[allSet + startup]), [1, 0xa500, 0xfff3, 0xa502, 0, 200, 0xa505]);
});

test("standalone duty passes the full argument, writes only B's low halfword and restores the caller", () => {
  const row = rows[allSet + duty + 5];
  assert.deepEqual(accesses(row.subarray(0, 9)), [[0x91835d20, 4, 0x11800000]]);
  assert.deepEqual(entry(row, 9), [0x01f02000, 0x10000, 1, 12, 1, 0x11814e7a]);
  assert.deepEqual(accesses(row.subarray(33, -16)), [
    [0x01f0200e, 2, 0xffff], [0x81f0200e, 2, 0xffff],
    [0x01f0200e, 2, 0xffff], [0x81f0200e, 2, 0xfff3], [0x81f02014, 2, 0],
    [0x11835d20, 4, 0x11800000],
  ]);
  assert.deepEqual(result(row), [1, 0xa500, 0xfff3, 0xa502, 0xa503, 0, 0xa505]);
  for (const [i, value] of [0, 1, 255, 0x8000, 0xffff, 0x10000, 0xffffffff].entries()) {
    assert.equal(rows[duty + i].readUInt32LE(13), value);
    assert.deepEqual(result(rows[duty + i]), [1, 0xa500, 0x40, 0xa502, 0xa503, value % 65536, 0xa505]);
  }
});

test("AGC limits unsigned values before mirroring overlapping slices and passing the upper byte to duty", () => {
  const cases = [
    [0, 0, 0], [1, 0, 0], [63, 0, 0], [64, 1, 0], [255, 3, 0], [256, 4, 1],
    [0x3fff, 0xff, 0x3f], [0x4000, 0, 0x40], [0x9abc, 0x6a, 0x9a], [0xfffe, 255, 255],
    [0xffff, 255, 255], [0x10000, 255, 255], [0x10001, 255, 255],
    [0x7fffffff, 255, 255], [0x80000000, 255, 255], [0xffffffff, 255, 255],
  ];
  for (const [i, [supplied, middle, upper]] of cases.entries()) {
    const row = rows[agc + i];
    assert.deepEqual(accesses(row.subarray(0, 28)), [
      [0x91835d90, 2, upper], [0x91835d8e, 2, middle], [0x91832fd4, 2, middle], [0x91832fd8, 2, upper],
    ], `conversion result ${supplied}`);
    assert.equal(row.readUInt32LE(28), upper);
    assert.deepEqual(accesses(row.subarray(32, -16)), [
      [0x91835d18, 4, 0x1180787a], [0x01f0200e, 2, 0], [0x81f0200e, 2, 0x40],
      [0x01f0200e, 2, 0x40], [0x81f0200e, 2, 0x40], [0x81f02014, 2, upper],
      [0x11835d18, 4, 0x1180787a], [0x11835d20, 4, 0x11800000],
    ]);
    assert.deepEqual(result(row), [1, 0xa500, 0x40, 0xa502, 0xa503, upper, 0xa505]);
  }
});

test("checkEpwmCompare accepts both identical seed schedules in an offset Uint8Array", () => {
  assert.equal(rows.length, 1728);
  assert.deepEqual(rows.slice(864), rows.slice(0, 864));
  assert.equal(report.length, 94664);
  // Synthetic epwm_trials() at 1c0643ae, not a hardware trace.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "a94fc30be04249ce710b5657fe215bd6cb7f851d6654622cc72e90449dedb323");
  assert.equal(framedRecordSha256(rows), "2665015250722adb700de322ea72537b37b6e4d2c2453998c86c7683175e8934");
  checkEpwmCompare(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkEpwmCompare(padded.subarray(1, -1));
});

test("checkEpwmCompare rejects altered accesses, status, guards and caller state in either seed", () => {
  for (const [index, offset] of [
    [0, 4], [0, 7], [0, -16], [0, -12], [0, -8], [0, -4], // Width, fresh read, status, guards, opposite channel.
    [216, -16], [startup, 20], [startup, 79], [duty, 21], [duty, 73], // Blocked status, links, load, stack.
    [agc + 8, 28], [1727, 21], [1727, -20], [1727, -1], // A4, mirror, caller, trailing guard.
  ]) {
    const bad = Buffer.from(rows[index]);
    bad[offset < 0 ? bad.length + offset : offset] ^= 1;
    assert.throws(() => checkEpwmCompare(Buffer.concat(rows.with(index, bad))), {
      message: `unexpected ePWM1 compare record ${index}`,
    });
  }
});

test("checkEpwmCompare rejects reordered events or records, truncation and trailing bytes", () => {
  const swapped = Buffer.from(rows[0]);
  swapped.set(rows[0].subarray(21, 28), 14);
  swapped.set(rows[0].subarray(14, 21), 21);
  assert.throws(() => checkEpwmCompare(Buffer.concat(rows.with(0, swapped))), /ePWM1 compare record 0$/);
  const reordered = rows.with(duty, rows[duty + 1]).with(duty + 1, rows[duty]);
  assert.throws(() => checkEpwmCompare(Buffer.concat(reordered)), /ePWM1 compare record 193$/);
  assert.throws(() => checkEpwmCompare(report.subarray(0, report.length / 2)), /ePWM1 compare record 864$/);
  assert.throws(() => checkEpwmCompare(report.subarray(0, -1)), /ePWM1 compare record 1727$/);
  assert.throws(() => checkEpwmCompare(Buffer.concat([report, Buffer.of(0)])), /extra ePWM1 compare records/);
});
