import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkUartInterrupts, uartInterruptTrial } from "../../tools/dsp/uart-interrupts.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const initial = [...uartInterruptTrial(false)], changed = [...uartInterruptTrial(true)];
const records = [...initial, ...changed], report = Buffer.concat(records);

function halfwords(record: Buffer, offset: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => record.readUInt16LE(offset + 2 * i));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const clear = [0x40, 0x40, 0, 0, 0];

test("UART0 INT6 sweeps the IIR byte and overwrites a full RX ring without moving the head", () => {
  // Odd IIR stops; modem and line status use distinct ports. Upper IIR bits do not change the RX cause.
  assert.deepEqual(changed[1].subarray(84), Buffer.of(...clear, 0x88, 1));
  assert.deepEqual(changed[0].subarray(84), Buffer.of(...clear, 0x88, 0, 0x98, 0x5b, 0x88, 1));
  assert.deepEqual(changed[6].subarray(84), Buffer.of(...clear, 0x88, 6, 0x94, 0x5d, 0x88, 1));
  assert.deepEqual(changed[0xc4].subarray(84), Buffer.of(...clear, 0x88, 0xc4, 0x80, 0x9f, 0x88, 1));
  assert.deepEqual(changed[0xcc].subarray(84), Buffer.of(...clear, 0x88, 0xcc, 0x80, 0x97, 0x88, 1));
  assert.deepEqual(changed[2].subarray(84), Buffer.of(...clear, 0x88, 2, 0x88, 1)); // Empty TX: no LSR.
  assert.deepEqual(halfwords(changed[255], 42, 3), [0, 0, 32]);
  assert.deepEqual(halfwords(changed[256], 42, 3), [0, 1, 33]);
  assert.equal(changed[256][48], 0x22);
  assert.deepEqual(changed[256].subarray(49, 80), changed[255].subarray(49, 80));
});

test("UART0 INT6 wraps both rings, records the slot store in both trials and drains in order", () => {
  assert.deepEqual(halfwords(changed[257], 42, 3), [31, 4, 5]);
  assert.equal(changed[257][79], 0xf0);
  assert.deepEqual(changed[257].subarray(48, 52), Buffer.of(0x52, 0x32, 0, 0xd2));
  for (let step = 257; step <= 260; step++) {
    assert.deepEqual(initial[step].subarray(80, 83), Buffer.of(0x32, 0, 0xff));
    assert.deepEqual(changed[step].subarray(80, 83), Buffer.of(0x0d, 0xd0, 0xff));
  }
  for (const trial of [initial, changed]) {
    assert.deepEqual(trial[261].subarray(80, 83), Buffer.of(0x32, 0, 0x52));
    assert.deepEqual(trial[262].subarray(80, 83), Buffer.of(0x32, 0, 0xff));
  }
  assert.deepEqual(changed[258].subarray(84), Buffer.of(4, 3)); // Arm TX when the first reply queues.
  assert.deepEqual(halfwords(changed[262], 0, 5), [3, 31, 4, 5, 1]);
  assert.equal(changed[262][41], 5);
  assert.deepEqual(changed[262].subarray(10, 14), Buffer.of(2, 6, 0x32, 0));
  assert.deepEqual(changed[263].subarray(0, 80), changed[262].subarray(0, 80));
  assert.deepEqual(changed[263].subarray(84), Buffer.of(...clear, 0x88, 2, 0x94, 0, 0x88, 1));
  assert.deepEqual(halfwords(changed[264], 0, 5), [3, 1, 4, 3, 1]);
  assert.deepEqual(changed[264].subarray(84), Buffer.of(...clear,
    0x88, 0xc2, 0x94, 0x20, 0, 5, 0x88, 2, 0x94, 0x20, 0, 2, 0x88, 1));
  assert.deepEqual(halfwords(changed[265], 0, 5), [1, 4, 4, 0, 0]);
  assert.deepEqual(changed[265].subarray(84), Buffer.of(...clear,
    0x88, 2, 0x94, 0x20, 0, 6, 0x88, 2, 0x94, 0x20, 0, 0x32, 0x88, 2, 0x94, 0x20, 0, 0,
    4, 1, 0x88, 2, 0x88, 1)); // IER off; the extra TX cause neither reads LSR nor sends a byte.
});

test("checkUartInterrupts accepts the complete report with the Python synthetic fingerprints", () => {
  // From tools.check_dsp_execution.interrupt_trial at 8d1cd6d2; no firmware input.
  for (const [trial, digest] of [
    [initial, "7d1bfeea732cd6abe0b035de80177195f1af197e8acd11c66ea5037df3fa8bc9"],
    [changed, "8f9b40823ca355b85a0518558bc6d8d0da82fbca2a97311f7bf4c18ae1dc803d"],
  ] as const) {
    assert.equal(trial.length, 266);
    const bytes = Buffer.concat(trial);
    assert.equal(bytes.length, 24_619);
    assert.equal(sha256(bytes), digest);
  }
  assert.equal(report.length, 49_238);
  assert.equal(sha256(report), "7e844ee2bbe8edd23c237b95498b280ea85d95bb93e740b91cb9e3089b45e4be");
  assert.equal(framedRecordSha256(records), "3fd7a270367dbbf013779110abc0236fca55d6e7909fbd5856cb9731d227dcc4");
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkUartInterrupts(padded.subarray(1, -1)), { records: 532 });
});

test("checkUartInterrupts rejects changed ring state, slot stores and I/O bytes", () => {
  for (const [changedDefault, step, field] of [
    [false, 0, 80], // Initializer default.
    [false, 1, 85], // Event clear mask.
    [false, 6, 91], // Wrong status port.
    [false, 256, 46], // Count after full ring.
    [false, 257, 79], // First received byte at slot 31.
    [false, 261, 82], // Wrong store marker even though the word matches.
    [false, 264, 94], // First THR byte.
    [true, 260, 81], // Changed default must survive until the high byte.
    [true, 265, 84], // First access of final drain.
    [true, 257, 83], // Encoded event length.
  ] as const) {
    const index = changedDefault ? initial.length + step : step;
    const bad = Buffer.from(records[index]);
    bad[field] ^= 1;
    assert.throws(() => checkUartInterrupts(Buffer.concat(records.with(index, bad))), {
      message: `unexpected UART0 INT6 result at step ${step} (changed default: ${changedDefault})`,
    });
  }
});

test("checkUartInterrupts rejects reordered accesses and records, truncation and trailing data", () => {
  const final = changed[265], reordered = Buffer.from(final);
  reordered.set(final.subarray(-4, -2), final.length - 6); // Swap the IER write and extra IIR read.
  reordered.set(final.subarray(-6, -4), final.length - 4);
  assert.throws(() => checkUartInterrupts(Buffer.concat(records.with(-1, reordered))), /UART0 INT6 result at step 265/);

  const reorderedRecords = records.with(0, records[4]).with(4, records[0]); // Same record lengths.
  assert.throws(() => checkUartInterrupts(Buffer.concat(reorderedRecords)), /UART0 INT6 result at step 0/);
  assert.throws(() => checkUartInterrupts(Buffer.concat([...changed, ...initial])), /UART0 INT6 result at step 257/);
  assert.throws(() => checkUartInterrupts(report.subarray(0, 24_619)), /UART0 INT6 result at step 0 \(changed default: true\)/);
  assert.throws(() => checkUartInterrupts(report.subarray(0, -1)), /UART0 INT6 result at step 265/);
  assert.throws(() => checkUartInterrupts(Buffer.concat([report, Buffer.of(0)])), /unexpected trailing UART0 INT6 data/);
});
