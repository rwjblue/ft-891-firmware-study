import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRxIfDispatch, rxIfDispatchTrials } from "../../tools/dsp/rx-if-dispatch.ts";

const records = Array.from(rxIfDispatchTrials(), trial => trial.data);
const report = Buffer.concat(records);
const boundaryBytes = 1226;
const changedCalls = new Set([1, 3, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 23, 24, 25]);

test("RX IF dispatch distinguishes the default, every valid route, and full-width command changes", () => {
  const targets = [
    0x118039d8, 0x118038ac, 0x118038ac, 0x118039ac, 0x118039ac, 0x118038ac,
    0x11803984, 0x11803984, 0x118038ac, 0x118038ac, 0x11803880, 0x11803880,
    0x1180384c, 0x1180384c, 0x11803932, 0x11803932, 0x118038d6, 0x118038d6,
    0x11803880, 0x11803880, 0x1180384c, 0x1180384c, 0x1180384c, 0x1180384c,
    0x1180384c, 0x1180384c, 0x1180384c,
  ];
  assert.equal(records.length, 54);
  for (let seed = 0; seed < 2; seed++) {
    for (const [i, target] of targets.entries()) {
      const record = records[27 * seed + i];
      const changed = changedCalls.has(i);
      const boundary = i === 0 ? 21 : changed ? 57 : 30;
      assert.equal(record.length, boundary + boundaryBytes);
      assert.equal(record.readUInt32LE(boundary), target);
      if (changed) {
        assert.equal(record.readUInt32LE(14), 0x11802f04);
        assert.equal(record[18], 0);
        assert.equal(record.readUInt32LE(19), 0x11803820);
      }
      if (i !== 0) {
        assert.equal(record.readUInt32LE(boundary - 11), target);
        const mode = record.readUInt32LE(boundary + 20);
        assert.equal(record.readUInt32LE(boundary - 16), 0x1181ebe4 + 4 * mode);
      }
      assert.equal(record.readUInt32LE(boundary - 7), 0x11835e0a);
      assert.equal(record.readUInt16LE(boundary - 2), seed ? 0x0100 : 0);
    }
  }
  for (const [i, command] of [[22, 10], [23, 0x0105], [24, 0x8000], [25, 0xffff]]) {
    assert.equal(records[i].readUInt16LE(12), command);
    assert.equal(records[i].readUInt16LE(32), command);
    assert.equal(records[i].readUInt16LE(39), 9); // Reload the clamped latch, not the command.
  }
});

test("RX IF dispatch retains cache across CW → USB → CW and checks entry state and history", () => {
  const snapshots = [
    [999, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    [7, 10, 11, 12, 13, 14, 15, 16, 999, 18, 19],
    [7, 10, 11, 12, 13, 14, 15, 16, 999, 18, 19],
    [0, 999, 11, 12, 13, 14, 15, 16, 999, 18, 19],
    [0, 999, 11, 12, 13, 14, 15, 16, 999, 18, 19],
    [7, 999, 11, 12, 13, 14, 15, 16, 999, 18, 19],
  ];
  for (const [i, expected] of snapshots.entries()) {
    const data = records[i].subarray(-boundaryBytes);
    assert.deepEqual(Array.from({ length: 11 }, (_, j) => data.readUInt16LE(40 + 2 * j)), expected);
    assert.deepEqual(data.subarray(62), Buffer.alloc(1164, [1, 3, 5].includes(i) ? 0 : 0x5a));
    assert.deepEqual(records[i + 27].subarray(-1164), Buffer.alloc(1164, [1, 3, 5].includes(i) ? 0 : 0xa5));
  }
  const seeded = records[28].subarray(-boundaryBytes);
  assert.deepEqual(Array.from({ length: 10 }, (_, i) => seeded.readUInt32LE(i * 4)), [
    0x118038ac, 0x11835d08, 0x11830100, 0x1182db8c, 0x11800000, 7,
    0x5a5a5a72, 0x5a5a4a72, 0x5a5a4a76, 0x5a5a5a76,
  ]);
});

test("RX IF dispatch checker accepts the complete bounded report and rejects corrupt observations", () => {
  const padded = Buffer.concat([Buffer.of(0xff), report, Buffer.of(0xff)]);
  assert.equal(report.length, 68616);
  assert.deepEqual(checkRxIfDispatch(padded.subarray(1, -1)), { dispatches: 54, modeChanges: 30, tableReads: 52 });
  // Trial 1: command high byte, call link, latch reread, table address and value,
  // gate, target, stack save, cache and history. Each is independently required.
  for (const at of [13, 19, 39, 41, 46, 56, 57, 81, 97, 119]) {
    const bad = Buffer.from(report);
    bad[1247 + at] ^= 1;
    assert.throws(() => checkRxIfDispatch(bad), /trial 1 mismatch/);
  }
});

test("RX IF dispatch checker rejects reordered accesses and trials, truncation and extra data", () => {
  const reversedReads = Buffer.concat([report.subarray(7, 14), report.subarray(0, 7), report.subarray(14)]);
  assert.throws(() => checkRxIfDispatch(reversedReads), /trial 0 mismatch/);
  assert.throws(() => checkRxIfDispatch(Buffer.concat([records[1], records[0], ...records.slice(2)])), /trial 0 mismatch/);
  assert.throws(() => checkRxIfDispatch(report.subarray(0, -1)), /trial 53 mismatch/);
  assert.throws(() => checkRxIfDispatch(Buffer.concat([report, Buffer.of(0)])), /trailing RX IF dispatch/);
});
