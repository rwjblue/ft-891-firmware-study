import assert from "node:assert/strict";
import { test } from "node:test";
import { checkArgsMain } from "../../tools/dsp/args-main.ts";
import { syntheticArgsMainReport } from "./args-main-fixtures.ts";

const report = syntheticArgsMainReport();
const FIRST = 12, SECOND = 1172, AFTER = 780;
const SETUP_LAST = 460, BRANCH = 508, LOAD = 576, ZERO_BASE = 636, VECTOR = 664, NOP = 692, LAND = 708;

function rejects(at: number, value: number, message: RegExp): void {
  const changed = Buffer.from(report);
  changed.writeUInt32LE(value, FIRST + at);
  assert.throws(() => checkArgsMain(changed), message);
}

function swapEvents(data: Buffer, a: number, b: number): void {
  const event = Buffer.from(data.subarray(FIRST + a, FIRST + a + 12));
  data.copy(data, FIRST + a, FIRST + b, FIRST + b + 12);
  event.copy(data, FIRST + b);
}

test("args-main accepts two distinct synthetic direct entries, not a stock count", () => {
  assert.equal(report.length, 2332);
  assert.deepEqual(checkArgsMain(report), { syntheticEntries: 2, stockEntries: 0 });
  const padded = Buffer.concat([Buffer.alloc(3), report, Buffer.of(1)]);
  assert.deepEqual(checkArgsMain(padded.subarray(3, -1)), { syntheticEntries: 2, stockEntries: 0 });
  for (const [trial, link] of [[FIRST, 0x802c], [SECOND, 0x76543210]]) {
    assert.equal(report.readUInt32LE(trial + 140), link);
    assert.equal(report.readUInt32LE(trial + AFTER + 140), link);
    for (const register of [4, 36]) {
      assert.notEqual(report.readUInt32LE(trial + register * 4), 0);
      assert.equal(report.readUInt32LE(trial + AFTER + register * 4), 0);
    }
  }
});

test("args-main rejects flattened, shifted, omitted and extra issue slots", () => {
  rejects(380, 10, /advance count/);
  rejects(BRANCH + 4, 0x8114, /advance 4 slots/);
  rejects(BRANCH + 24, 4, /advance 4 slots/);
  rejects(LOAD, 1, /advance 5 slots/);
  rejects(LOAD + 4, 0x811c, /advance 5 slots/); // Non-issuing header.
  rejects(NOP, 0, /advance 8 slots/); // Issued NOP is not an idle.
  rejects(LAND, 2, /advance 9 slots/);
  rejects(LAND + 4, 0x8134, /advance 9 slots/); // Sequential successor.
  rejects(LAND + 4, 0x15340, /advance 9 slots/); // Destination.
});

test("args-main rejects a coherent wrong target, a late sample and a substitute redirect", () => {
  const wrong = Buffer.from(report);
  // Change both formation writes, the sampled/consumed operand, the PC write,
  // redirect and final B5/PC to agree on the same independently wrong target.
  wrong.writeUInt32LE(0x5360, FIRST + 456);
  for (const offset of [SETUP_LAST + 32, BRANCH + 40, LAND + 36, LAND + 48, LAND + 60,
    AFTER + 148, AFTER + 376]) wrong.writeUInt32LE(0x15360, FIRST + offset);
  assert.throws(() => checkArgsMain(wrong), /advance 2 event 2/);
  const late = Buffer.from(report);
  swapEvents(late, BRANCH + 32, BRANCH + 56); // Right value but after a branch peer's commit.
  assert.throws(() => checkArgsMain(late), /advance 4 event 1/);
  rejects(BRANCH + 40, 0x12345010, /advance 4 event 1/); // Incoming B5 is not the sample.
  rejects(LAND + 36, 0x802c, /advance 9 event 2/); // The link is not the operand.
  rejects(LAND + 56, 0x8130, /advance 9 event 4/); // Right destination, wrong source.
  const early = Buffer.from(report);
  swapEvents(early, LAND + 16, LAND + 28);
  assert.throws(() => checkArgsMain(early), /advance 9 event 1/);
});

test("args-main rejects delayed or enabled work, missing writes and extra effects", () => {
  const delayedGuard = Buffer.from(report);
  swapEvents(delayedGuard, LOAD + 36, ZERO_BASE + 16);
  assert.throws(() => checkArgsMain(delayedGuard), /advance 5 event 2/);
  rejects(LOAD + 32, 0, /advance 5 event 1/); // Later A3, not the E1 sentinel.
  rejects(LOAD + 44, 1, /advance 5 event 2/);
  rejects(VECTOR + 24, 1, /advance 7 event 1/);
  rejects(NOP + 12, 1, /advance 8 event count/);
  rejects(LAND + 12, 3, /advance 9 event count/); // Missing final B4, even with final B4=0.
  rejects(LAND + 12, 5, /advance 9 event count/); // Extra delayed write.
  rejects(LAND + 20, 4, /advance 9 event 1/); // No E5 A4 write in place of B4.
  rejects(LAND + 20, 35, /advance 9 event 1/); // No relink.
  rejects(LAND + 44, 37, /advance 9 event 3/); // No substitute for the model PC write.
  rejects(772, 1, /data reads and writes/);
  rejects(776, 1, /data reads and writes/);
});

test("args-main pins seed state, unchanged guards and landing values independently", () => {
  for (const register of [3, 4, 5, 32, 35, 36, 37, 46, 47, 65, 82, 90, 93, 94, 63]) {
    for (const state of [0, AFTER]) {
      const at = state + register * 4;
      rejects(at, (report.readUInt32LE(FIRST + at) ^ 1) >>> 0,
        new RegExp(`${state ? "final" : "entry"} state word ${register}`));
    }
  }
  const unpinned = Buffer.from(report);
  for (const state of [0, AFTER]) unpinned.writeUInt32LE(0x2100ff00, SECOND + state + 184);
  assert.throws(() => checkArgsMain(unpinned), /trial 1 entry state word 46/);
});

test("args-main rejects malformed framing, duplicates, and synthetic relabeling", () => {
  for (const data of [report.subarray(0, 4), report.subarray(0, SECOND), report.subarray(0, -1),
    Buffer.concat([report, Buffer.of(0)])]) {
    assert.throws(() => checkArgsMain(data), /report length mismatch/);
  }
  for (const [offset, value, error] of [[0, 2, /version/], [4, 2, /profile/], [4, 0, /entry state/],
    [8, 1, /entry count/]] as const) {
    const changed = Buffer.from(report);
    changed.writeUInt32LE(value, offset);
    assert.throws(() => checkArgsMain(changed), error);
  }
  const first = report.subarray(FIRST, SECOND), second = report.subarray(SECOND), header = report.subarray(0, FIRST);
  assert.throws(() => checkArgsMain(Buffer.concat([header, first, first])), /trial 1 entry state/);
  assert.throws(() => checkArgsMain(Buffer.concat([header, second, first])), /trial 0 entry state/);
});
