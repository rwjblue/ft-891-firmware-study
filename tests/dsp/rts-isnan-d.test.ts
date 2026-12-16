import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRtsIsnanD } from "../../tools/dsp/rts-isnan-d.ts";
import { syntheticRtsIsnanDReport } from "./rts-isnan-d-fixtures.ts";

const report = syntheticRtsIsnanDReport();
const RECORD = 179, FRAME = 40 * RECORD, EVENTS = 108, EVENT = 13, STACK = 147;

function row(trial: number): Buffer {
  return report.subarray(trial * RECORD, (trial + 1) * RECORD);
}

function rejectsChanged(trial: number, fields: readonly number[]): void {
  for (const field of fields) {
    const altered = Buffer.from(report);
    altered[trial * RECORD + field] ^= 1;
    assert.throws(() => checkRtsIsnanD(altered),
      new RegExp(`trial ${trial} mismatch at record byte ${field}$`));
  }
}

test("rts-isnan-d accepts the signed binary64 matrix with both B controls in both frames", () => {
  assert.equal(report.length, 14320);
  assert.deepEqual(checkRtsIsnanD(report), { calls: 80 });
  for (const [testCase, lo, hi, a4, faucr] of [
    [1, 0, 0x80000000, 0, 0], // -zero
    [7, 1, 0x80000000, 0, 0x000c0000], // -min subnormal
    [12, 0, 0x7ff00000, 0, 0], // infinity
    [14, 0x11112222, 0x7ff80000, 1, 0x02030000], // quiet NaN
    [18, 1, 0x7ff00000, 1, 0x02030000], // signaling NaN differs from infinity only in lo
    [19, 0x89abcdef, 0xfff00000, 1, 0x02030000], // negative low-only signaling NaN
  ]) {
    for (const control of [0, 1]) {
      const trial = row(2 * testCase + control);
      assert.deepEqual([16, 20, 48, 72].map(offset => trial.readUInt32LE(offset)), [lo, hi, a4, faucr]);
    }
  }
});

test("rts-isnan-d rejects wrong-lane predicates and changed inputs, even with plausible results", () => {
  // A is a normal, B is a NaN. Coherently invert the two result registers and set NaN status.
  const wrongLane = Buffer.from(report), trial = 5;
  wrongLane.writeUInt32LE(1, trial * RECORD + 48);
  wrongLane.writeUInt32LE(0, trial * RECORD + 56);
  wrongLane.writeUInt32LE(0x02030000, trial * RECORD + 72);
  assert.throws(() => checkRtsIsnanD(wrongLane), /trial 5 mismatch/);
  // For A NaN and B normal, the result still has to be exactly 1, not just nonzero.
  const nonBoolean = Buffer.from(report);
  nonBoolean.writeUInt32LE(0xffffffff, 36 * RECORD + 48);
  assert.throws(() => checkRtsIsnanD(nonBoolean), /trial 36 mismatch/);
  rejectsChanged(36, [16, 20]);
  rejectsChanged(5, [12, 24, 28]);
});

test("rts-isnan-d rejects changed post-return words or side-2 sticky FAUCR", () => {
  rejectsChanged(39, [48, 52, 56, 60, 64, 68]); // A4/A5, B4/B5, B6/B7
  rejectsChanged(76, [32, 72, 73, 74, 75]); // initial status and both final halves
  const invalidOnSignaling = Buffer.from(report);
  invalidOnSignaling.writeUInt32LE(0x02130000, 36 * RECORD + 72);
  assert.throws(() => checkRtsIsnanD(invalidOnSignaling), /trial 36 mismatch/);
  const noDenormalFlags = Buffer.from(report);
  noDenormalFlags.writeUInt32LE(0, 12 * RECORD + 72);
  assert.throws(() => checkRtsIsnanD(noDenormalFlags), /trial 12 mismatch/);
});

test("rts-isnan-d rejects an early return, wrong sentinel, or altered B3/B15", () => {
  rejectsChanged(40, [0, 4, 8, 36, 40, 44, 76]); // entry, frame, case, PC/link/SP, cycle count
  rejectsChanged(40, [80, 84, 88, 92, 96, 100]); // branch issue and every delay advance
  const early = Buffer.concat([report.subarray(0, 100), report.subarray(104)]);
  early.writeUInt32LE(5, 76);
  assert.throws(() => checkRtsIsnanD(early), /trial 0 mismatch/);
});

test("rts-isnan-d rejects reordered, missing, additional, or altered scratch accesses", () => {
  rejectsChanged(38, [104]); // event byte count
  for (let i = 0; i < 3; i++) {
    const start = EVENTS + i * EVENT;
    rejectsChanged(38, [start, start + 3, start + 4, start + 5, start + 9]); // address, tag, width, data words
  }
  const swapped = Buffer.from(report);
  report.copy(swapped, EVENTS, EVENTS + EVENT, EVENTS + 2 * EVENT);
  report.copy(swapped, EVENTS + EVENT, EVENTS, EVENTS + EVENT);
  assert.throws(() => checkRtsIsnanD(swapped), /trial 0 mismatch/);
  const withoutRead = Buffer.concat([report.subarray(0, EVENTS + 2 * EVENT), report.subarray(STACK)]);
  withoutRead.writeUInt32LE(26, 104);
  assert.throws(() => checkRtsIsnanD(withoutRead), /trial 0 mismatch/);
  const extraRead = Buffer.concat([report.subarray(0, STACK), report.subarray(STACK - EVENT, STACK), report.subarray(STACK)]);
  extraRead.writeUInt32LE(52, 104);
  assert.throws(() => checkRtsIsnanD(extraRead), /trial 0 mismatch/);
});

test("rts-isnan-d rejects corrupted scratch readback and guards in either frame", () => {
  for (const trial of [18, 58]) {
    rejectsChanged(trial, [STACK, STACK + 4, STACK + 8, STACK + 12, STACK + 16, STACK + 20, STACK + 24, STACK + 28]);
  }
});

test("rts-isnan-d rejects missing, duplicate, reordered, truncated, and trailing records", () => {
  assert.throws(() => checkRtsIsnanD(report.subarray(RECORD)), /trial 0 mismatch/);
  assert.throws(() => checkRtsIsnanD(report.subarray(0, FRAME)), /trial 40 mismatch/);
  assert.throws(() => checkRtsIsnanD(Buffer.concat([row(0), row(0), report.subarray(2 * RECORD)])), /trial 1 mismatch/);
  assert.throws(() => checkRtsIsnanD(Buffer.concat([row(1), row(0), report.subarray(2 * RECORD)])), /trial 0 mismatch/);
  assert.throws(() => checkRtsIsnanD(report.subarray(0, -1)), /trial 79 mismatch/);
  assert.throws(() => checkRtsIsnanD(Buffer.concat([report, Buffer.of(0)])), /trailing rts-isnan-d data/);
});
