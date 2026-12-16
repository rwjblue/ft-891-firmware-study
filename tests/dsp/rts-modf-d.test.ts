import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRtsModfD, rtsModfDWords } from "../../tools/dsp/rts-modf-d.ts";
import { syntheticRtsModfDReport } from "./rts-modf-d-fixtures.ts";

const report = syntheticRtsModfDReport();
const RECORD = 113, CASES = 25, EVENT = 48, PAYLOAD = 53, CELL = 69, SECOND_CELL = 77;
const POINTER = 0x11835d08, STORE = 0x80000000;

function changed(trial: number, field: number, xor = 1): Buffer {
  const copy = Buffer.from(report);
  copy[trial * RECORD + field] ^= xor;
  return copy;
}

function replaceFirstEvents(...events: Buffer[]): Buffer {
  const header = Buffer.from(report.subarray(0, EVENT));
  header.writeUInt32LE(events.reduce((size, event) => size + event.length, 0), 44);
  return Buffer.concat([header, ...events, report.subarray(PAYLOAD + 8)]);
}

function wordStore(address: number, value: number): Buffer {
  const event = Buffer.alloc(9);
  event.writeUInt32LE(address + STORE);
  event[4] = 4;
  event.writeUInt32LE(value, 5);
  return event;
}

test("rts-modf-d accepts both independent normal split matrices", () => {
  assert.equal(report.length, 5650);
  const view = Buffer.concat([Buffer.of(0), report, Buffer.of(0)]).subarray(1, -1);
  assert.deepEqual(checkRtsModfD(view), { calls: 50 });
});

test("rts-modf-d model is limited to normal binary64 encodings", () => {
  for (const input of [0n, 0x8000_0000_0000_0000n, 1n, 0x800f_ffff_ffff_ffffn,
    0x7ff0_0000_0000_0000n, 0xfff8_0000_0000_0000n, -1n, 1n << 64n]) {
    assert.throws(() => rtsModfDWords(input), /normal binary64/);
  }
});

test("rts-modf-d rejects the wrong sign of zero on each dataflow path", () => {
  for (const trial of [1, 11, 19]) {
    assert.throws(() => checkRtsModfD(changed(trial, 43, 0x80)), /fraction return mismatch/);
  }
  const negativeZeroStore = changed(3, PAYLOAD + 7, 0x80);
  negativeZeroStore[3 * RECORD + CELL + 7] ^= 0x80;
  assert.throws(() => checkRtsModfD(negativeZeroStore), /trial 3 integral store payload mismatch/);
});

test("rts-modf-d rejects incorrect return, store and readback words, even when store and cell agree", () => {
  for (const field of [36, 40]) {
    assert.throws(() => checkRtsModfD(changed(6, field)), /trial 6 fraction return mismatch/);
  }
  const oldReturn = Buffer.from(report);
  oldReturn.writeBigUInt64LE(0x3fe0_0000_0000_0000n, 36);
  assert.throws(() => checkRtsModfD(oldReturn), /trial 0 fraction return mismatch/);
  const trial = CASES + 24;
  for (const word of [0, 4]) {
    const badStore = changed(trial, PAYLOAD + word);
    assert.throws(() => checkRtsModfD(badStore), /trial 49 integral store payload mismatch/);
    badStore[trial * RECORD + SECOND_CELL + word] ^= 1;
    assert.throws(() => checkRtsModfD(badStore), /trial 49 integral store payload mismatch/);
    assert.throws(() => checkRtsModfD(changed(trial, SECOND_CELL + word)), /trial 49 integral cell readback mismatch/);
  }
});

test("rts-modf-d requires one ordered eight-byte store to the exact B4 cell, without any read", () => {
  const store = report.subarray(EVENT, PAYLOAD + 8);
  const read = Buffer.from(store);
  read.writeUInt32LE(POINTER);
  assert.throws(() => checkRtsModfD(replaceFirstEvents(read)), /store address or direction mismatch/);
  assert.throws(() => checkRtsModfD(changed(0, EVENT, 8)), /store address or direction mismatch/);
  assert.throws(() => checkRtsModfD(changed(0, EVENT + 4, 12)), /store width mismatch/);
  const low = wordStore(POINTER, 0), high = wordStore(POINTER + 4, 0x3ff00000);
  for (const [label, ...events] of [
    ["no store"], ["narrow store", low], ["split store", low, high], ["reverse split store", high, low],
    ["duplicate store", store, store], ["read before store", read, store], ["read after store", store, read],
  ] as const) {
    assert.throws(() => checkRtsModfD(replaceFirstEvents(...events)), /trial 0 event length mismatch/, label);
  }
  for (const pointer of [POINTER + 4, POINTER + 8]) {
    const wrongCell = Buffer.from(report);
    wrongCell.writeUInt32LE(pointer, 20);
    wrongCell.writeUInt32LE(pointer + STORE, EVENT);
    assert.throws(() => checkRtsModfD(wrongCell), /trial 0 entry operands mismatch/);
  }
});

test("rts-modf-d rejects corrupted entry and caller frames and guards in both layouts", () => {
  for (const field of [0, 4, 8, 12, 16, 20, 24, 28, 32]) {
    assert.throws(() => checkRtsModfD(changed(0, field)), /trial 0 .* mismatch/, `field ${field}`);
  }
  for (const [trial, cell] of [[0, CELL], [CASES, SECOND_CELL]]) {
    for (const field of [cell - 1, cell + 8]) {
      assert.throws(() => checkRtsModfD(changed(trial, field)), /stack guard mismatch/);
    }
    for (const field of [101, 105, 109]) {
      assert.throws(() => checkRtsModfD(changed(trial, field)), /errno guard mismatch/);
    }
  }
});

test("rts-modf-d rejects missing, reordered, truncated and trailing records", () => {
  assert.throws(() => checkRtsModfD(Buffer.concat([
    report.subarray(RECORD, 2 * RECORD), report.subarray(0, RECORD), report.subarray(2 * RECORD),
  ])), /trial 0 entry, seed or case index mismatch/);
  assert.throws(() => checkRtsModfD(report.subarray(RECORD)), /trial 0 entry, seed or case index mismatch/);
  assert.throws(() => checkRtsModfD(report.subarray(0, CASES * RECORD)), /trial 25 truncated record/);
  assert.throws(() => checkRtsModfD(report.subarray(0, -1)), /trial 49 truncated record/);
  assert.throws(() => checkRtsModfD(Buffer.concat([report, Buffer.of(0)])), /trailing rts-modf-d data/);
});
