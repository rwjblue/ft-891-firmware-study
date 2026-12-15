import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRtsDivu } from "../../tools/dsp/rts-divu.ts";
import { words } from "../../tools/dsp/words.ts";
import { syntheticDivuRecords as records, syntheticDivuReport } from "./rts-divu-fixtures.ts";

const report = syntheticDivuReport();
const recordBytes = 36;

function changed(trial: number, firstWord: number, ...values: number[]): Buffer {
  const copy = Buffer.from(report);
  words(...values).copy(copy, trial * recordBytes + firstWord * 4);
  return copy;
}

test("RTS divu accepts all 60 independently pinned unsigned quotients in a report view", () => {
  assert.equal(report.length, 2160);
  const padded = Buffer.concat([Buffer.of(0xff), report, Buffer.of(0xff)]);
  assert.deepEqual(checkRtsDivu(padded.subarray(1, -1)), { calls: 60 });
});

test("RTS divu rejects wrong seeds, zero divisors and changed operands with plausible quotients", () => {
  assert.throws(() => checkRtsDivu(changed(30, 0, 0)), /trial 30: seed or operands mismatch/);
  assert.throws(() => checkRtsDivu(changed(2, 2, 0)), /trial 2: zero divisor/);
  assert.throws(() => checkRtsDivu(changed(2, 1, 5, 37, 0)), /trial 2: seed or operands mismatch/);
  assert.throws(() => checkRtsDivu(changed(2, 1, 38, 5, 7)), /trial 2: seed or operands mismatch/);
});

test("RTS divu rejects signed or truncated quotients and wrong results at exact boundaries", () => {
  assert.throws(() => checkRtsDivu(changed(5, 3, 0)), /trial 5: quotient mismatch/); // Signed -1 / 3.
  assert.throws(() => checkRtsDivu(changed(4, 3, 0xffff)), /trial 4: quotient mismatch/);
  assert.throws(() => checkRtsDivu(changed(27, 3, 32_768)), /trial 27: quotient mismatch/);
  assert.throws(() => checkRtsDivu(changed(58, 3, 32_767)), /trial 58: quotient mismatch/);
});

test("RTS divu rejects bad return PC, link, SP, access trace size or write footprint", () => {
  for (const [field, value] of [[4, 0x11800004], [5, 0x11800004], [6, 0x11835d18]]) {
    assert.throws(() => checkRtsDivu(changed(59, field, value)), /trial 59: return PC, link or stack mismatch/);
  }
  assert.throws(() => checkRtsDivu(changed(59, 7, 9)), /trial 59: unexpected data access/);
  assert.throws(() => checkRtsDivu(changed(59, 8, 4)), /trial 59: unexpected data access/);
});

test("RTS divu rejects reordered, duplicated, missing, truncated and trailing records", () => {
  const reordered = Buffer.concat([records[1], records[0], ...records.slice(2)]);
  const duplicated = Buffer.concat([records[0], records[0], ...records.slice(2)]);
  assert.throws(() => checkRtsDivu(reordered), /trial 0: seed or operands mismatch/);
  assert.throws(() => checkRtsDivu(duplicated), /trial 1: seed or operands mismatch/);
  for (const bad of [report.subarray(recordBytes), report.subarray(0, -1),
    Buffer.concat([report, Buffer.of(0)]), Buffer.concat([report, records[0]])]) {
    assert.throws(() => checkRtsDivu(bad), /RTS divu report length mismatch/);
  }
});
