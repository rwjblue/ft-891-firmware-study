import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxDnrInit } from "../../tools/dsp/rx-dnr-init.ts";
import { parseToml } from "../../tools/toml.ts";
import { syntheticRxDnrInitReport } from "./rx-dnr-init-fixtures.ts";

const report = syntheticRxDnrInitReport();
const trialBytes = 10522, snapshotBytes = 3752, accessBytes = 2994;
const eventLengthAt = 4 + snapshotBytes, eventsAt = eventLengthAt + 4;
const returnAt = eventsAt + accessBytes, finalAt = returnAt + 16;
const work = 0x1182f570, nearAt = 3696, commandAt = nearAt + 24, stackAt = commandAt + 16;

function snapshot(trial: number, after: boolean) {
  const start = trial * trialBytes + (after ? finalAt : 4);
  return report.subarray(start, start + snapshotBytes);
}

function workRange(data: Buffer, start: number, end: number) {
  return data.subarray(start - work, end - work);
}

test("DNR init clears only the bounded DSP 02-05 spans and checks two distinct returns", () => {
  const counts = { calls: 2, alignedDoublewordStores: 448 };
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-dnr-init"], { group: "rx", route: "check", bytes: 21044, counts });
  assert.equal(report.length, 21044);
  assert.deepEqual(checkRxDnrInit(report), counts);
  assert.notDeepEqual(snapshot(0, false), snapshot(1, false));
  for (const trial of [0, 1]) {
    const before = snapshot(trial, false), after = snapshot(trial, true);
    assert.ok(before.every(value => value !== 0));
    for (const [start, end] of [
      [0x1182f578, 0x1182f5c4], [0x1182f5c6, 0x1182f5d4],
      [0x1182f5d8, 0x1182f658], [0x1182f7d8, 0x1182f9d8], [0x1182f9d8, 0x1182fa98],
      [0x1182fbd8, 0x1182fc98], [0x1182fdd8, 0x1182ffd8], [0x1182ffd8, 0x11830098],
    ]) assert.deepEqual(workRange(after, start, end), Buffer.alloc(end - start));
    for (const [start, end] of [
      [work, 0x1182f578], [0x1182f5d4, 0x1182f5d8], [0x1182f658, 0x1182f7d8],
      [0x1182fa98, 0x1182fbd8], [0x1182fc98, 0x1182fdd8], [0x11830098, 0x118303e0],
    ]) assert.deepEqual(workRange(after, start, end), workRange(before, start, end));
    assert.equal(after.readUInt16LE(0x1182f5c4 - work), 999);
    assert.equal(after.readUInt32LE(nearAt + 8), 0x3f7fbe77);
    assert.deepEqual(after.subarray(nearAt, nearAt + 8), before.subarray(nearAt, nearAt + 8));
    assert.deepEqual(after.subarray(nearAt + 12), before.subarray(nearAt + 12));
    assert.deepEqual([0, 4, 8, 12].map(delta => report.readUInt32LE(trial * trialBytes + returnAt + delta)),
      trial === 0 ? [0x11800000, 0x11800000, 0x11835d20, 0x11835d28] : [0x11800020, 0x11800020, 0x11835c20, 0x11835d28]);
  }
});

test("DNR init checks ordered aligned doublewords, not equivalent byte writes", () => {
  const event = report.subarray(eventsAt, eventsAt + 13);
  const tag = event.readUInt32LE(0);
  assert.equal(tag, 0x9182f7d8);
  assert.equal(event[4], 8);
  const swapped = Buffer.from(report);
  report.copy(swapped, eventsAt, eventsAt + 13, eventsAt + 26);
  event.copy(swapped, eventsAt + 13);
  assert.throws(() => checkRxDnrInit(swapped), /ordered accesses/);

  // The executor's unaligned-capable doubleword form is represented by eight
  // byte events. An equivalent RAM result does not make that the same access.
  const bytes = Buffer.alloc(8 * 6);
  for (let i = 0; i < 8; i++) {
    bytes.writeUInt32LE(tag + i, 6 * i);
    bytes[6 * i + 4] = 1;
    bytes[6 * i + 5] = event[5 + i];
  }
  const split = Buffer.concat([report.subarray(0, eventsAt), bytes, report.subarray(eventsAt + 13)]);
  split.writeUInt32LE(accessBytes + bytes.length - 13, eventLengthAt);
  assert.throws(() => checkRxDnrInit(split), /access length/);
});

test("DNR init rejects corrupted fields, guards, reordered calls and incomplete reports", () => {
  for (const [field, offsets] of [
    [/seed/, [0]], [/initial state/, [4, 4 + commandAt]], [/access length/, [eventLengthAt]],
    [/ordered accesses/, [eventsAt, eventsAt + 3, eventsAt + 4, eventsAt + 5, returnAt - 1]],
    [/return registers/, [returnAt, returnAt + 4, returnAt + 8, returnAt + 12]],
    [/final state/, [finalAt, finalAt + 8, finalAt + 0x54, finalAt + 0xe8, finalAt + nearAt + 8,
      finalAt + nearAt + 12, finalAt + commandAt + 6, finalAt + stackAt, trialBytes - 1]],
  ] as const) {
    for (const offset of offsets) {
      const altered = Buffer.from(report);
      altered[offset] ^= 1;
      assert.throws(() => checkRxDnrInit(altered), field);
    }
  }
  const swapped = Buffer.concat([report.subarray(trialBytes), report.subarray(0, trialBytes)]);
  assert.throws(() => checkRxDnrInit(swapped), /trial 0: seed/);
  assert.throws(() => checkRxDnrInit(report.subarray(0, trialBytes)), /trial 1: seed/);
  assert.throws(() => checkRxDnrInit(report.subarray(0, -1)), /trial 1: final state/);
  assert.throws(() => checkRxDnrInit(Buffer.concat([report, Buffer.of(0)])), /trailing DNR init data/);
});
