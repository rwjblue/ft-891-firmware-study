import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkEpwmOutput, epwmOutputRecord, epwmOutputTrials } from "../../tools/dsp/epwm-output.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const rows = [...epwmOutputTrials()], report = Buffer.concat(rows);
// Per control: 30 action calls, seven dead-band modes, chopper, six trip selectors and startup.
const allSet = 3 * 45, startup = 44;

function accesses(data: Buffer): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < data.length; i += 7) {
    events.push([data.readUInt32LE(i), data[i + 4], data.readUInt16LE(i + 5)]);
  }
  return events;
}

function image(row: Buffer): number[] {
  const tail = row.subarray(-44);
  return Array.from({ length: 22 }, (_, i) => tail.readUInt16LE(2 * i));
}

test("six actions replace A without a read; force changes only the low two bits", () => {
  const row = epwmOutputRecord(0xffff, "actionA", 1, 2, 3, 4, 5, 6, 0x10002);
  assert.deepEqual(accesses(row.subarray(0, -44)), [
    [0x81f02016, 2, 0x939], [0x01f0201a, 2, 0xffff], [0x81f0201a, 2, 0xfffe],
  ]);
  assert.deepEqual(image(row).slice(0, 4), [0xa514, 0x939, 0xa518, 0xfffe]);
  for (const [field, unit] of [1, 4, 16, 64, 256, 1024, 0].entries()) {
    for (const [i, masked] of [1, 2, 3, 0].entries()) {
      const result = image(rows[allSet + 1 + 4 * field + i]);
      assert.equal(result[1], unit * masked);
      assert.equal(result[3], field === 6 ? 0xfffc + masked : 0xfffc);
    }
  }
  assert.deepEqual(image(rows[allSet + 29]).slice(0, 4), [0xa514, 0xe63, 0xa518, 0xfffd]);
});

test("dead-band masks the mode, chopper clears bit zero and only exact trip selectors access TZSEL", () => {
  for (const [index, address, value] of [
    [34, 0x01f0201e, 0xfffc], // Mode 4
    [35, 0x01f0201e, 0xfffd], // Mode 0x10001
    [37, 0x01f0203c, 0xfffe],
    [38, 0x01f02024, 0xfeff],
    [39, 0x01f02024, 0xfffe],
  ]) {
    const row = rows[allSet + index];
    assert.deepEqual(accesses(row.subarray(0, -44)), [
      [address, 2, 0xffff], [address + 0x80000000, 2, value],
    ]);
    assert.equal(image(row)[(address - 0x01f02014) / 2], value);
  }
  // With bit two initially clear, mode 4 must still write zero, not leak that bit.
  assert.deepEqual(accesses(rows[34].subarray(0, -44)), [[0x01f0201e, 2, 0], [0x81f0201e, 2, 0]]);
  for (const selector of [2, 0x10000, 0x10001, -1]) {
    const row = epwmOutputRecord(0xffff, "trip", selector);
    assert.equal(row.length, 44);
    assert.equal(image(row)[8], 0xffff);
  }
});

test("startup selects both up events, rereads trip after the first clear and ends with a no-op entry", () => {
  const row = rows[allSet + startup];
  function entry(offset: number, count: number): number[] {
    return Array.from({ length: count }, (_, i) => row.readUInt32LE(offset + 4 * i));
  }
  assert.equal(row.length, 233);
  assert.deepEqual(entry(0, 10), [0x118138f0, 0x11814f90, 0x01f02000, 0, 0, 2, 0, 1, 0, 0]);
  assert.deepEqual(accesses(row.subarray(40, 61)), [
    [0x81f02016, 2, 0x120], [0x01f0201a, 2, 0xffff], [0x81f0201a, 2, 0xfffc],
  ]);
  assert.deepEqual(entry(61, 4), [0x118138cc, 0x11814fa0, 0x01f02000, 0]);
  assert.deepEqual(accesses(row.subarray(77, 91)), [[0x01f0201e, 2, 0xffff], [0x81f0201e, 2, 0xfffc]]);
  assert.deepEqual(entry(91, 3), [0x11813950, 0x11814fac, 0x01f02000]);
  assert.deepEqual(accesses(row.subarray(103, 117)), [[0x01f0203c, 2, 0xffff], [0x81f0203c, 2, 0xfffe]]);
  assert.deepEqual(entry(117, 4), [0x11813774, 0x11814fbc, 0x01f02000, 0]);
  assert.deepEqual(accesses(row.subarray(133, 147)), [[0x01f02024, 2, 0xffff], [0x81f02024, 2, 0xfeff]]);
  assert.deepEqual(entry(147, 4), [0x11813774, 0x11814fcc, 0x01f02000, 1]);
  assert.deepEqual(accesses(row.subarray(163, 177)), [[0x01f02024, 2, 0xfeff], [0x81f02024, 2, 0xfefe]]);
  assert.deepEqual(entry(177, 3), [0x118138c8, 0x11814fd8, 0x01f02000]);
  assert.deepEqual(image(row), [
    0xa514, 0x120, 0xa518, 0xfffc, 0xa51c, 0xfffc, 0xa520, 0xa522, 0xfefe, 0xa526, 0xa528,
    0xa52a, 0xa52c, 0xa52e, 0xa530, 0xa532, 0xa534, 0xa536, 0xa538, 0xa53a, 0xfffe, 0xa53e,
  ]);
});

test("checkEpwmOutput accepts both seed schedules and respects an offset Uint8Array view", () => {
  assert.equal(rows.length, 360);
  assert.deepEqual(rows.slice(180), rows.slice(0, 180));
  assert.equal(report.length, 23512);
  // Synthetic epwm_output_trials() at 0214fce5, not a hardware trace.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "136ec783c4e361d0049cca132fc75dc5a9660609aa6b556b85a15b0d43716307");
  assert.equal(framedRecordSha256(rows), "475b2db8dbec90eac9d5cb209373d44c5b0e26ce358c862faaf39be5e1293944");
  checkEpwmOutput(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkEpwmOutput(padded.subarray(1, -1));
});

test("checkEpwmOutput rejects changed accesses, helper links, arguments and guards in either seed", () => {
  for (const [index, offset] of [
    [0, 4], [0, 7], [30, 7], [37, 12], // Width, force read, dead-band store and chopper value.
    [startup, 4], [startup, 28], [startup, 159], // Action return link, B up argument and second trip selector.
    [359, 168], [359, 177], [359, 181], // Second trip read and no-op target and link.
    [359, -44], [359, -40], [359, -1], // Leading guard, untouched AQCTLB and far guard.
  ]) {
    const bad = Buffer.from(rows[index]);
    bad[offset < 0 ? bad.length + offset : offset] ^= 1;
    assert.throws(() => checkEpwmOutput(Buffer.concat(rows.with(index, bad))), {
      message: `unexpected ePWM1 output record ${index}`,
    });
  }
});

test("checkEpwmOutput rejects reordered calls or records, truncation and trailing data", () => {
  const swapped = Buffer.from(rows[startup]);
  swapped.set(rows[startup].subarray(147, 177), 117);
  swapped.set(rows[startup].subarray(117, 147), 147);
  assert.throws(() => checkEpwmOutput(Buffer.concat(rows.with(startup, swapped))), /ePWM1 output record 44$/);
  const reordered = rows.with(1, rows[2]).with(2, rows[1]);
  assert.throws(() => checkEpwmOutput(Buffer.concat(reordered)), /ePWM1 output record 1$/);
  assert.throws(() => checkEpwmOutput(report.subarray(0, report.length / 2)), /ePWM1 output record 180$/);
  assert.throws(() => checkEpwmOutput(report.subarray(0, -1)), /ePWM1 output record 359$/);
  assert.throws(() => checkEpwmOutput(Buffer.concat([report, Buffer.of(0)])), /extra ePWM1 output records/);
});
