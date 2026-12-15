import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxResets, rxResetTrials } from "../../tools/dsp/rx-reset.ts";

const records = [...rxResetTrials()];
const report = Buffer.concat(records);
const SCOPE = 0x118329d0, FILTER = 0x1182db8c, STACK = 0x11835d20, STORE = 0x80000000;
const poisons = [0xa5, 0x5a, 0xff, 0xa5, 0x5a, 0xff];

function trace(record: Buffer) {
  let at = 0;
  function access(address: number, width: number, value: number): void {
    assert.equal(record.readUInt32LE(at), address, `address at ${at}`);
    assert.equal(record[at + 4], width, `width at ${at}`);
    if (width === 8) assert.equal(record.readBigUInt64LE(at + 5), BigInt(value));
    else assert.equal(record.readUIntLE(at + 5, width), value);
    at += 5 + width;
  }
  function clear(start: number, count: number, width: number): void {
    for (let i = 0; i < count; i++) access(STORE + start + i * width, width, 0);
  }
  return { access, clear, image: () => record.subarray(at) };
}

test("rxResetTrials repeats each reset without reseeding and matches the synthetic Python report", () => {
  assert.equal(records.length, 24);
  for (let i = 0; i < records.length; i += 2) {
    assert.equal(records[i].length, i % 4 === 0 ? 494 : 5953);
    assert.deepEqual(records[i + 1], records[i]);
  }
  assert.equal(report.length, 77364);
  // SHA-256 of concatenated reset_trials() from tools/dsp_rx_reset_model.py.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "88de674d8479a09f9e591a216e514ff81174190ff78503539ac3ca4f2289218d");
});

test("scope clears exactly 104 bytes including the output sample, not the coefficients or cache", () => {
  for (const [i, poison] of poisons.entries()) {
    const { access, clear, image } = trace(records[4 * i]);
    access(STORE + STACK, 4, 0x11800000);
    clear(SCOPE, 12, 8);
    clear(SCOPE + 96, 8, 1);
    access(STACK, 4, 0x11800000);

    const ram = image();
    assert.equal(ram.length, 40 + 104 + 108 + 20);
    assert.deepEqual(ram.subarray(0, 40), Buffer.alloc(40, poison));
    assert.deepEqual(ram.subarray(40, 144), Buffer.alloc(104));
    assert.equal(ram.readUInt16LE(40 + (0x11832a26 - SCOPE)), 0);
    assert.deepEqual(ram.subarray(144, -20), Buffer.alloc(108, poison));
    for (let pos = 252; pos < ram.length; pos += 4) assert.equal(ram.readUInt32LE(pos), 0x4c314d23);
  }
});

test("RX IF clears 2016 bytes before invalidating mode, ten widths and the shift cache", () => {
  for (const [i, poison] of poisons.entries()) {
    const { access, clear, image } = trace(records[4 * i + 2]);
    const [top, next] = i < 3 ? [0, 0] : [0x5a5a5a76, 0x5a5a5a72];
    access(STORE + STACK, 4, top);
    access(STORE + STACK - 4, 4, next);
    clear(FILTER, 1, 4);
    clear(FILTER + 4, 250, 8);
    clear(FILTER + 2004, 12, 1);
    access(STORE + FILTER, 2, 999);
    for (let width = 1; width <= 10; width++) {
      access(STORE + FILTER + 2 * width, 1, 0xe7);
      access(STORE + FILTER + 2 * width + 1, 1, 0x03);
    }
    access(STACK - 4, 4, next);
    access(STORE + 0x11835dfc, 2, 999);
    access(STORE + 0x11835e00, 4, 0);
    access(STORE + 0x11835e06, 2, 0);
    access(STACK, 4, top);

    const ram = image();
    assert.equal(ram.length, 12 + 2016 + 388 + 20);
    assert.deepEqual(ram.subarray(0, 12), Buffer.alloc(12, poison));
    assert.deepEqual(ram.subarray(12, 34), Buffer.alloc(22, Buffer.of(0xe7, 0x03)));
    assert.deepEqual(ram.subarray(34, 2028), Buffer.alloc(1994));
    assert.deepEqual(ram.subarray(2028, -20), Buffer.alloc(388, poison));
    const cache = ram.subarray(-20);
    assert.deepEqual(Array.from({ length: 10 }, (_, j) => cache.readUInt16LE(2 * j)),
      [0x4d23, 0x4c31, 999, 0x4c31, 0, 0, 0x4d23, 0, 0x4d23, 0x4c31]);
  }
});

test("checkRxResets catches a redirected zero store on the second scope clear despite an unchanged image", () => {
  const bad = Buffer.from(records[1]);
  const last = 9 + 12 * 13 + 7 * 6;
  assert.equal(bad.readUInt32LE(last), STORE + SCOPE + 103);
  bad.writeUInt32LE(STORE + SCOPE + 104, last);
  assert.throws(() => checkRxResets(Buffer.concat(records.with(1, bad))), /unexpected RX reset record 1$/);
});

test("checkRxResets checks every trial, clear boundaries, sentinel bytes, cache and guards", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkRxResets(padded.subarray(1, -1)), { records: 24 });
  function corrupt(index: number, offset: number): void {
    const bad = Buffer.from(records[index]);
    bad[offset] ^= 1;
    assert.throws(() => checkRxResets(Buffer.concat(records.with(index, bad))),
      { message: `unexpected RX reset record ${index}` }, `byte ${offset}`);
  }
  for (const [i, record] of records.entries()) {
    corrupt(i, 0);
    corrupt(i, record.length - 1);
  }
  const scope = 494 - 272 + 40, filter = 5953 - 2436 + 12;
  for (const offset of [-1, 0, 2, 86, 103, 104]) corrupt(0, scope + offset);
  for (let i = -1; i <= 22; i++) corrupt(2, filter + i);
  for (const offset of [2015, 2016]) corrupt(2, filter + offset);
  for (let i = 0; i < 20; i++) corrupt(2, 5953 - 20 + i);
});

test("checkRxResets rejects reordered stores or trials, missing records, truncation and trailing bytes", () => {
  // Swap adjacent equal-width clear stores, preserving the image and all written values.
  const swapped = Buffer.from(records[2]);
  const first = 3 * 9;
  swapped.set(records[2].subarray(first + 13, first + 26), first);
  swapped.set(records[2].subarray(first, first + 13), first + 13);
  assert.throws(() => checkRxResets(Buffer.concat(records.with(2, swapped))), /record 2$/);
  const reordered = records.with(2, records[14]).with(14, records[2]);
  assert.throws(() => checkRxResets(Buffer.concat(reordered)), /record 2$/);
  assert.throws(() => checkRxResets(report.subarray(494)), /record 1$/);
  assert.throws(() => checkRxResets(report.subarray(0, -1)), /record 23$/);
  assert.throws(() => checkRxResets(Buffer.concat([report, Buffer.of(0)])), /extra RX reset records/);
  assert.throws(() => checkRxResets(Buffer.concat([report, records[0]])), /extra RX reset records/);
});
