import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAbortHalt } from "../../tools/dsp/abort-halt.ts";
import { syntheticAbortHaltReport } from "./abort-halt-fixtures.ts";

const report = syntheticAbortHaltReport();
const ABORT0 = 20, ABORT1 = 860, HALT0 = 1700, HALT1 = 2672;
const ENTRY_STATE = 24, ADVANCES = 416, ABORT_FINAL = 448, HALT_FINAL = 580;

function rejects(offset: number, value: number, message: RegExp): void {
  const changed = Buffer.from(report);
  changed.writeUInt32LE(value, offset);
  assert.throws(() => checkAbortHalt(changed), message);
}

function alterAdvance(data: Buffer, trial: number, advance: number, state: number, pc: number, issue: number): void {
  const at = trial + ADVANCES + advance * 12;
  data.writeUInt32LE(state, at);
  data.writeUInt32LE(pc, at + 4);
  data.writeUInt32LE(issue, at + 8);
}

test("abort-halt scores NOP fallthrough and direct BNOP recurrence separately", () => {
  assert.equal(report.length, 3644);
  assert.deepEqual(checkAbortHalt(report), { abortEntries: 2, haltEntries: 2, haltRecurrences: 4 });
  assert.equal(report.readUInt32LE(ABORT0 + ADVANCES + 8), 0x118173e0);
  assert.equal(report.readUInt32LE(ABORT0 + ADVANCES + 20), 0x118173e4);
  for (const trial of [HALT0, HALT1]) {
    const issues = Array.from({ length: 13 }, (_, i) => report.readUInt32LE(trial + ADVANCES + i * 12 + 8));
    assert.deepEqual(issues, [0x118173e4, 0, 0, 0, 0, 0, 0x118173e4, 0, 0, 0, 0, 0, 0x118173e4]);
  }
});

test("abort-halt rejects a wrong entry, widened coverage or missing abort issue", () => {
  rejects(ABORT0 + 4, 0x118173e4, /trial 0 scope/);
  rejects(HALT0 + 4, 0x118173e0, /trial 2 scope/);
  rejects(HALT1 + 8, 0x118173ec, /trial 3 scope/);
  rejects(HALT0 + 16, 2, /trial 2 scope/);
  rejects(ABORT1 + ADVANCES + 8, 0, /trial 1 advance 0/);
  rejects(ABORT1 + ADVANCES + 12 + 8, 0x118173e0, /trial 1 advance 1/);
  const wrongEntry = Buffer.from(report);
  alterAdvance(wrongEntry, HALT0, 0, 0, 0x118173e0, 0x118173e0);
  assert.throws(() => checkAbortHalt(wrongEntry), /trial 2 advance 0/);
});

test("abort-halt rejects a jump in place of the NOP or a wrong direct halt target", () => {
  rejects(4, 2, /decode word 1/);
  rejects(8, 0x11816684, /decode word 2/); // Not a different self-loop.
  rejects(8, 0x11800010, /decode word 2/); // Nor the incoming halt trial's B3.
  rejects(12, 4, /decode word 3/);
  rejects(16, 1, /decode word 4/); // A transfer op in the abort packet is not a NOP.
  const wrongLanding = Buffer.from(report);
  for (const advance of [6, 12]) alterAdvance(wrongLanding, HALT0, advance, 0, 0x118173e0, 0x118173e0);
  assert.throws(() => checkAbortHalt(wrongLanding), /trial 2 advance 6/);
});

test("abort-halt rejects early or late recurrences, idle issues and same-PC state drift", () => {
  for (const [from, to] of [[6, 5], [6, 7], [12, 11]]) {
    const timing = Buffer.from(report);
    alterAdvance(timing, HALT0, to, 0, 0x118173e4, 0x118173e4);
    alterAdvance(timing, HALT0, from, to % 6, 0x118173e8, 0);
    assert.throws(() => checkAbortHalt(timing), new RegExp(`trial 2 advance ${Math.min(from, to)}`));
  }
  rejects(HALT0 + ADVANCES + 5 * 12 + 8, 0x118173e8, /trial 2 advance 5/);
  rejects(HALT1 + ADVANCES + 12 * 12, 6, /trial 3 advance 12/);
  rejects(HALT1 + 20, 12, /trial 3 scope/); // One complete period and another partial one are not enough.
  rejects(ABORT0 + ADVANCES + 12 + 4, 0x118173e8, /trial 0 advance 1/);
  rejects(HALT1 + HALT_FINAL - 4, 0x11800018, /trial 3 endpoint/);
});

test("abort-halt rejects altered data, link, control and guard state in either entry", () => {
  const coherentWrongSeed = Buffer.from(report);
  report.copy(coherentWrongSeed, HALT1 + ENTRY_STATE, HALT0 + ENTRY_STATE, HALT0 + ADVANCES);
  report.copy(coherentWrongSeed, HALT1 + HALT_FINAL, HALT0 + HALT_FINAL, HALT1);
  assert.throws(() => checkAbortHalt(coherentWrongSeed), /trial 3 entry state/);
  for (const [trial, end, id] of [[ABORT0, ABORT_FINAL, 0], [HALT1, HALT_FINAL, 3]]) {
    // Link and status A3/A4, B3 and B15, CSR and TSR, both sides of the stack guard.
    for (const word of [3, 4, 35, 47, 65, 90, 94, 97]) {
      const at = trial + end + word * 4;
      rejects(at, (report.readUInt32LE(at) ^ 1) >>> 0, new RegExp(`trial ${id} final state word ${word}`));
    }
  }
});

test("abort-halt rejects malformed, missing, swapped, duplicate and trailing records", () => {
  rejects(0, 2, /decode word 0/);
  assert.throws(() => checkAbortHalt(report.subarray(0, 15)), /truncated abort-halt decode/);
  assert.throws(() => checkAbortHalt(report.subarray(0, HALT1)), /truncated abort-halt trial 3 scope/);
  assert.throws(() => checkAbortHalt(report.subarray(0, -1)), /truncated abort-halt trial 3 final state/);
  for (const first of [report.subarray(ABORT1, HALT0), report.subarray(ABORT0, ABORT1)]) {
    const malformed = Buffer.concat([report.subarray(0, ABORT0), first, report.subarray(ABORT0, ABORT1),
      report.subarray(HALT0)]);
    assert.throws(() => checkAbortHalt(malformed), /trial [01] scope/);
  }
  assert.throws(() => checkAbortHalt(Buffer.concat([report, Buffer.of(0)])), /trailing abort-halt data/);
});
