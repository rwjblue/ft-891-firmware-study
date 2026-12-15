import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRtsLdexpD } from "../../tools/dsp/rts-ldexp-d.ts";
import { syntheticRtsLdexpDReport } from "./rts-ldexp-d-fixtures.ts";

const report = syntheticRtsLdexpDReport();
const RECORD = 100, ERRNO = 0x1182cfdc, STORE = 0x80000000;

function changed(offset: number): Buffer {
  const copy = Buffer.from(report);
  copy[offset] ^= 1;
  return copy;
}

test("rts-ldexp-d accepts both synthetic frames and exact normal-domain scales", () => {
  assert.equal(report.length, 2800);
  assert.deepEqual(checkRtsLdexpD(report), { calls: 28 });
  assert.equal(report.readBigUInt64LE(4 * RECORD + 36), 0x40a123456789abcdn);
  assert.equal(report.readBigUInt64LE(5 * RECORD + 36), 0xbf4123456789abcdn);
  assert.equal(report.readBigUInt64LE(8 * RECORD + 36), 0x0010000000000000n);
  assert.equal(report.readBigUInt64LE(9 * RECORD + 36), 0x7fe0000000000000n);
  assert.equal(report.readInt32LE(25 * RECORD + 20), -1023);
  assert.equal(report.readBigUInt64LE(25 * RECORD + 36), 0x3fffffffffffffffn);
});

test("rts-ldexp-d rejects changed operands or signed scales even with matching results", () => {
  const wrongInput = Buffer.from(report);
  wrongInput.writeBigUInt64LE(0xbff0000000000000n, 12);
  wrongInput.writeBigUInt64LE(0xbff0000000000000n, 36);
  assert.throws(() => checkRtsLdexpD(wrongInput), /trial 0 mismatch/);
  const wrongScale = Buffer.from(report);
  wrongScale.writeInt32LE(-11, 4 * RECORD + 20);
  wrongScale.writeBigUInt64LE(0x3f4123456789abcdn, 4 * RECORD + 36);
  assert.throws(() => checkRtsLdexpD(wrongScale), /trial 4 mismatch/);
});

test("rts-ldexp-d rejects unscaled and corrupt or swapped result words", () => {
  const unscaled = Buffer.from(report), output = 4 * RECORD + 36;
  unscaled.writeBigUInt64LE(0x3ff123456789abcdn, output);
  assert.throws(() => checkRtsLdexpD(unscaled), /trial 4 mismatch/);
  for (const field of [output, output + 4]) {
    assert.throws(() => checkRtsLdexpD(changed(field)), /trial 4 mismatch/);
  }
  const swapped = Buffer.from(report);
  swapped.writeUInt32LE(0x40a12345, output);
  swapped.writeUInt32LE(0x6789abcd, output + 4);
  assert.throws(() => checkRtsLdexpD(swapped), /trial 4 mismatch/);
});

test("rts-ldexp-d rejects reads, same-value errno writes and changed guards", () => {
  for (const address of [0x11835d20, ERRNO, ERRNO + STORE]) {
    const value = address === 0x11835d20 ? address : ERRNO;
    const event = Buffer.alloc(9);
    event.writeUInt32LE(address);
    event[4] = 4;
    event.writeUInt32LE(value, 5);
    const header = Buffer.from(report.subarray(0, 48));
    header.writeUInt32LE(event.length, 44);
    const altered = Buffer.concat([header, event, report.subarray(48)]);
    assert.throws(() => checkRtsLdexpD(altered), /trial 0 mismatch/);
  }
  for (const field of [48, 88, 92, 96]) {
    assert.throws(() => checkRtsLdexpD(changed(field)), /trial 0 mismatch/, `field ${field}`);
  }
});

test("rts-ldexp-d rejects a wrong entry, seed, case, return or report length", () => {
  for (const field of [0, 4, 8, 24, 28, 32]) {
    assert.throws(() => checkRtsLdexpD(changed(field)), /trial 0 mismatch/, `field ${field}`);
  }
  assert.throws(() => checkRtsLdexpD(Buffer.concat([
    report.subarray(RECORD, 2 * RECORD), report.subarray(0, RECORD), report.subarray(2 * RECORD),
  ])), /trial 0 mismatch/);
  assert.throws(() => checkRtsLdexpD(report.subarray(RECORD)), /trial 0 mismatch/);
  assert.throws(() => checkRtsLdexpD(report.subarray(0, -1)), /trial 27 mismatch/);
  assert.throws(() => checkRtsLdexpD(Buffer.concat([report, Buffer.of(0)])), /trailing rts-ldexp-d/);
});
