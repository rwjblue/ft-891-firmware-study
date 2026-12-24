import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  Apf, apfTrials, BLOCK, checkApf, COMMAND, CONTROL, FILTER, INIT, PROCESS, RUN, STACK, UPDATE,
} from "../../tools/dsp/apf.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const STORE = 0x80000000;

function halfword(address: number, val: number): Buffer {
  const b = Buffer.alloc(7);
  b.writeUInt32LE(address >>> 0, 0);
  b[4] = 2;
  b.writeUInt16LE(val & 0xffff, 5);
  return b;
}

function eventsBuf(state: Apf): Buffer {
  return Buffer.concat(state.events);
}

test("reset repeats the clear but preserves unwritten control fields", () => {
  const state = new Apf(0);
  const before = Buffer.from(state.control);
  const first = state.window(INIT, 0);
  assert.deepEqual(first, state.window(INIT, 0));
  assert.deepEqual(state.control.subarray(6, 112), before.subarray(6, 112));
  assert.deepEqual(state.control.subarray(114), before.subarray(114));
  assert.deepEqual(state.control.subarray(0, 6), Buffer.concat([before.subarray(0, 4), Buffer.alloc(2)]));
  assert.deepEqual(state.control.subarray(112, 114), Buffer.alloc(2));
  // Independent final image: three descriptors share each long line.
  const bank = Buffer.alloc(2848);
  const trace = eventsBuf(state);
  for (const [offset, delay, table, taps] of [
    [40, 0x1182c514, 0x1182b5a0, 291],
    [56, 0x1182c514, 0x1182bd28, 189],
    [72, 0x1182c514, 0x1182c1b8, 101],
    [1252, 0x1182c9d0, 0x1182b110, 291],
    [1268, 0x1182c9d0, 0x1182ba30, 189],
    [1284, 0x1182c9d0, 0x1182c020, 101],
    [2464, 0x1182ce6c, 0x1182c350, 91],
  ]) {
    words(delay, table, taps, 0).copy(bank, offset);
    assert.ok(!trace.includes(Buffer.concat([words(table), Buffer.of(4)])));
  }
  const guard = Buffer.alloc(4, 0x5a);
  assert.deepEqual(state.filter, Buffer.concat([guard, bank, guard]));
  const delayStore = Buffer.concat([words(STORE | 0x1182c514), Buffer.of(4), words(0)]);
  let count = 0, pos = 0;
  while ((pos = trace.indexOf(delayStore, pos)) >= 0) {
    count++;
    pos += delayStore.length;
  }
  assert.equal(count, 3);
  assert.ok(trace.includes(halfword(STORE | (FILTER + 2846), 0)));
});

function countOccurrences(haystack: Buffer, needle: Buffer): number {
  let count = 0, pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) >= 0) {
    count++;
    pos += needle.length;
  }
  return count;
}

test("cache miss and hit are not the same as enable and disable", () => {
  const state = new Apf(0x5a5a5a5a);
  state.window(INIT, 0xffff);
  assert.equal(countOccurrences(eventsBuf(state), halfword(COMMAND, 0xffff)), 1);
  assert.deepEqual(state.control.subarray(4, 6), Buffer.of(0xff, 0xff));
  state.window(UPDATE, 0xfff);
  assert.equal(state.control.readFloatLE(8), 40950);
  assert.deepEqual(state.control.subarray(48, 112), Buffer.alloc(64));
  assert.deepEqual(state.control.subarray(112, 116), Buffer.of(1, 0, 0, 0));
  const enabled = Buffer.from(state.control);
  state.window(UPDATE, 0xfff);
  assert.equal(countOccurrences(eventsBuf(state), halfword(COMMAND, 0xfff)), 1);
  assert.deepEqual(state.control, enabled);
  for (let i = 0; i < 2; i++) {
    state.window(UPDATE, 0x1000);
    assert.equal(countOccurrences(eventsBuf(state), halfword(COMMAND, 0x1000)), 2);
    assert.ok(eventsBuf(state).includes(Buffer.concat([
      halfword(STORE | CONTROL, 0x1000), halfword(STORE | CONTROL, 0),
    ])));
    assert.deepEqual(state.control.subarray(4, 6), Buffer.alloc(2));
    assert.deepEqual(state.control.subarray(6), enabled.subarray(6));
  }
  state.window(PROCESS, 0);
  assert.ok(!eventsBuf(state).includes(halfword(CONTROL + 108, 1)));
});

test("process gate and separate runner cache", () => {
  const state = new Apf(0);
  state.window(INIT, 0);
  const section = words(0x11806744, BLOCK);
  state.window(PROCESS, 1, 0);
  assert.ok(!eventsBuf(state).includes(section));
  state.window(PROCESS, 1, 2);
  assert.ok(eventsBuf(state).includes(section));
  state.window(RUN, 1);
  assert.ok(!eventsBuf(state).includes(section));
  assert.ok(eventsBuf(state).includes(halfword(FILTER, 0)));
  state.window(RUN, 2);
  assert.ok(eventsBuf(state).includes(section));
  assert.ok(!eventsBuf(state).includes(halfword(FILTER, 0)));
  assert.deepEqual(eventsBuf(state).subarray(-8), words(STACK - 56 - 248, 48));
  const before = Buffer.from(state.filter);
  state.window(RUN, 0x2fff);
  assert.ok(eventsBuf(state).includes(halfword(STORE | (FILTER + 2846), 2)));
  assert.deepEqual(eventsBuf(state).subarray(-12), words(0x11806a08, bits(-37950), bits(12000)));
  assert.deepEqual(state.filter, before); // no carry from a stop inside the caller
});

test("checkApf matches Python oracle SHA-256 and rejects wrong order, calls, results, guards and length", () => {
  const records = [...apfTrials()];
  assert.equal(records.length, 64);
  const data = Buffer.concat(records);
  assert.equal(data.length, 381210);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "5e52f0ffd08199e844d7ada5ae11e079b56b595d33ffaa5af4325ea2d58a2fc2");
  assert.deepEqual(checkApf(data), { records: 64 });
  assert.equal(countOccurrences(data, words(0x118061e2)), 10);
  assert.equal(countOccurrences(data, words(0x11806744)), 10);
  assert.equal(countOccurrences(data, words(0x11806a08)), 8);
  const div = data.indexOf(words(0x11805d30));
  const fir = data.indexOf(words(0x11806202));
  const gate = data.indexOf(halfword(STORE | (CONTROL + 108), 0));
  for (const offset of [
    gate, gate + 4, gate + 5, fir, fir + 8, fir + 12, fir + 16,
    div, div + 4, div + 8, div + 12,
    data.length - 2976, data.length - 2856, data.length - 1,
  ]) {
    const bad = Buffer.from(data);
    bad[offset] ^= 1;
    assert.throws(() => checkApf(bad), /APF record/);
  }
  const reordered = Buffer.concat([
    data.subarray(0, gate), data.subarray(gate + 7, gate + 14),
    data.subarray(gate, gate + 7), data.subarray(gate + 14),
  ]);
  assert.throws(() => checkApf(reordered), /APF record/);
  assert.throws(() => checkApf(data.subarray(0, -1)), /APF record/);
  assert.throws(() => checkApf(Buffer.concat([data, Buffer.of(0)])), /extra APF/);
});
