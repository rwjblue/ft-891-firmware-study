import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkUartCommands, checkUartCommandsReport, commandTrial } from "../../tools/dsp/uart-commands.ts";
import { framedRecordSha256 } from "./record-hash.ts";

function fixture(mask: Uint8Array) {
  const low = [...commandTrial(mask, false)], high = [...commandTrial(mask, true)];
  const rows = [...low, ...high];
  return { mask, low, high, rows, report: Buffer.concat(rows) };
}

// The two public controls in tests/test_dsp_uart.py, not the stock mask.
const sparse = fixture(Uint8Array.from({ length: 128 }, (_, op) => Number(op === 0x52 || op === 0x70)));
const alternating = fixture(Uint8Array.from({ length: 128 }, (_, op) => op & 1));
// Captured from the public C model via tools.check_dsp_execution.model_mask at 503378e0.
const modelMask = Buffer.from(
  "0000000000000000000000000000000001000000000000000000000000000000" +
  "0001010000010000000000000000000000010101010101010100000101010100" +
  "0101010101010101000001010100000000010100000101010101010101010101" +
  "0101010101010101010100000000000001010100000000000000000000000000", "hex");

function frame(steps: Buffer[], op: number): Buffer[] {
  const start = 256 + 4 * op;
  return steps.slice(start, start + 4);
}

function slot(row: Buffer, op: number): number {
  return row.readUInt16LE(4 + 2 * op);
}

function assertReply(row: Buffer, ...bytes: number[]): void {
  const ports = Buffer.from(bytes.flatMap(byte => [4, 3, 0, byte, 4, 1]));
  assert.equal(row[284], ports.length);
  assert.deepEqual(row.subarray(285), ports);
}

test("commandTrial matches independent Python UART0 report bytes and record boundaries", () => {
  // SHA-256 of the Python command_trial output, raw and with uint32 LE record lengths.
  for (const [{ mask, low, high, rows, report }, raw, framed] of [
    [sparse, "48c5f4ae320c356faf38a2cb67b2d4fec371996739955c72dc00085d59200969",
      "4d0c55ec75c2342d6e1ad20495ab88ff52b2579ae7f9cb93429f0a97a3cc3544"],
    [alternating, "8dcfd7666ec48950066112639e249aa53294c698abf30410246aee8fdfaf8212",
      "48235e3bed8467e3ab34e97f6bc5482dead236d78d105b2c646c5b16a9f60ea7"],
  ] as const) {
    for (const trial of [low, high]) {
      assert.equal(trial.length, 790);
      assert.equal(Buffer.concat(trial).length, 227634);
    }
    assert.equal(report.length, 455268);
    assert.equal(createHash("sha256").update(report).digest("hex"), raw);
    assert.equal(framedRecordSha256(rows), framed);
    checkUartCommands(report, mask);
  }
});

test("the link gate ignores all non-version bytes without touching the bank", () => {
  for (const steps of [sparse.low, sparse.high]) {
    const initialBank = steps[0].subarray(4, 260);
    assert.equal(slot(steps[0], 0), 0x4100);
    assert.equal(slot(steps[0], 127), 0xc07f);
    for (let i = 0; i < 255; i++) {
      const row = steps[i];
      assert.deepEqual(row.subarray(0, 4), Buffer.of(0, i < 0xf0 ? i : i + 1, 0, 0));
      assert.deepEqual(row.subarray(4, 260), initialBank);
      assert.equal(row.readUInt16LE(260), 0);
      assert.equal(row[282], 0xff);
      assertReply(row);
    }
    const linked = steps[255];
    assert.deepEqual(linked.subarray(0, 4), Buffer.of(0, 0xf0, 0, 0));
    assert.deepEqual(linked.subarray(4, 260), initialBank);
    assert.equal(linked.readUInt16LE(260), 1);
    assert.equal(linked[282], 0xff);
    assertReply(linked, 5, 2);
  }
});

test("both payload ranges latch low then high, ACK disabled writes and poll the bank or version", () => {
  for (const [steps, low, high, slot70] of [
    [sparse.low, 0x32, 0, 0x7f70], [sparse.high, 0xd2, 0xf0, 0xf0f0],
  ] as const) {
    const [op, latch, commit, poll] = frame(steps, 0x52);
    assert.deepEqual([op[0], latch[0], commit[0], poll[0]], [1, 2, 0, 0]);
    assert.deepEqual(latch.subarray(0, 3), Buffer.of(2, 0x52, low));
    assert.deepEqual(commit.subarray(0, 4), Buffer.of(0, 0x52, low, high));
    assert.deepEqual([op[282], latch[282], commit[282], poll[282]], [0xff, 0xff, 0x52, 0xff]);
    const word = high * 256 + low;
    assert.deepEqual([op, latch, commit, poll].map(row => slot(row, 0x52)), [0x9352, 0x9352, word, word]);
    assertReply(op);
    assertReply(latch);
    assertReply(commit, 6);
    assertReply(poll, low, high);

    const [, , disabled, readback] = frame(steps, 0x49);
    assert.equal(disabled[282], 0xff);
    assert.equal(slot(disabled, 0x49), 0x8a49);
    assertReply(disabled, 6);
    assertReply(readback, 0x49, 0x8a);
    const versionPoll = frame(steps, 0x70)[3];
    assert.equal(slot(versionPoll, 0x70), slot70);
    assertReply(versionPoll, 5, 2);

    assert.equal(steps[770][282], 0xff); // Forced off even though the mask enabled 0x52.
    assertReply(steps[770], 6);
    assertReply(steps[771], low, high);
    assert.equal(steps[774][282], 0x49); // Forced on even though the mask disabled 0x49.
    assertReply(steps[774], 6);
    assertReply(steps[775], 0x34, 0x12);
  }
});

test("only meter readback calls the S-meter and COMP paths", () => {
  for (const steps of [alternating.low, alternating.high]) {
    const calls = steps.flatMap((row, step) => row[283] ? [[step, row[1], row[283]]] : []);
    assert.deepEqual(calls, [[391, 0xa1, 0x21], [407, 0xa5, 0x25]]);
  }
});

test("DVS notifications respect RX/TX and preserve partial commands; bad state drops 0xf0", () => {
  for (const steps of [sparse.low, sparse.high]) {
    for (const [start, tx] of [[776, false], [783, true]] as const) {
      const rows = steps.slice(start, start + 7);
      const [op, notify, repeat, latch, detail, commit, invalid] = rows;
      const dvs = (row: Buffer) => Array.from({ length: 10 }, (_, i) => row.readUInt16LE(262 + 2 * i));
      const held = [0, tx ? 0x12 : 0, 0, 0, 0, 0, tx ? 0x13 : 0, 0, 0, 0];
      assert.deepEqual(rows.map(row => [...row.subarray(0, 2)]),
        [[1, 0x52], [1, 0x52], [1, 0x52], [2, 0x52], [2, 0x52], [0, 0x52], [0, 0x52]]);
      assert.deepEqual(dvs(op), [0x12, 0, 0, 0, 0, 0, 0, 1, 16, 0x13]);
      assert.deepEqual(dvs(latch), held.with(3, 3).with(5, 4));
      for (const row of [notify, repeat, detail, commit, invalid]) assert.deepEqual(dvs(row), held);
      assertReply(op);
      assertReply(notify, 0xc7, 0x10, 0xc7, 0x3f, 0xc7, 0x21, 0xc7, 0x42);
      assertReply(repeat);
      assert.equal(latch[2], 0x81);
      assertReply(latch);
      assert.deepEqual(detail.subarray(0, 4), latch.subarray(0, 4));
      assertReply(detail, ...(tx ? [0xc7, 0x22, 0xc7, 0x43] : []));
      assert.deepEqual(commit.subarray(0, 4), Buffer.of(0, 0x52, 0x81, 0xf0));
      assert.equal(commit[282], 0x52);
      assert.equal(slot(commit, 0x52), 0xf081);
      assertReply(commit, 6);
      assert.equal(invalid[282], 0xff);
      assertReply(invalid);
    }
  }
});

test("checkUartCommands rejects the historical parser, store, meter and notification corruptions", () => {
  const { rows, report, mask } = alternating;
  for (const [step, field, label] of [
    [0, 0, "premature transition"],
    [255, 260, "link flag"],
    [258, 4, "disabled slot value"],
    [258, 282, "spurious store despite unchanged bank"],
    [258, 288, "ACK"],
    [391, 283, "meter call"],
    [777, 288, "async notification"],
    [1570, 262, "second seed DVS words"],
  ] as const) {
    const bad = Buffer.from(report);
    const offset = rows.slice(0, step).reduce((sum, row) => sum + row.length, 0);
    bad[offset + field] ^= 1;
    const high = step >= 790;
    assert.throws(() => checkUartCommands(bad, mask), {
      message: `unexpected UART0 task result at call ${step % 790 + 1} (high payloads: ${high})`,
    }, label);
  }
});

test("checkUartCommands checks trial order, truncation, trailing data and exact view boundaries", () => {
  const { low, high, report, mask } = alternating;
  const bytes = new Uint8Array(report.length + 2), maskBytes = new Uint8Array(130).fill(2);
  bytes.set(report, 1);
  maskBytes.set(mask, 1);
  checkUartCommands(bytes.subarray(1, -1), maskBytes.subarray(1, -1));

  assert.throws(() => checkUartCommands(Buffer.concat([...high, ...low]), mask), /UART0 task result/);
  const reordered = Buffer.concat([low[1], low[0], ...low.slice(2), ...high]);
  assert.throws(() => checkUartCommands(reordered, mask), /call 1 \(high payloads: false\)/);
  assert.throws(() => checkUartCommands(report.subarray(0, 227634), mask), /call 1 \(high payloads: true\)/);
  assert.throws(() => checkUartCommands(report.subarray(0, -1), mask), /call 790 \(high payloads: true\)/);
  assert.throws(() => checkUartCommands(Buffer.concat([report, Buffer.of(0)]), mask), /trailing UART0 task data/);
});

test("an explicit 128-byte binary mask is required and an incorrect mask cannot pass", () => {
  const { report, mask } = alternating;
  const swapped = mask.with(0, 1).with(1, 0); // Same enable count, different slots.
  assert.throws(() => checkUartCommands(report, swapped), /call 259 \(high payloads: false\)/);
  for (const bad of [undefined, Array(128).fill(0), new Uint16Array(128),
    mask.subarray(1), new Uint8Array(129), mask.with(127, 2), mask.with(127, 0xff)]) {
    const invalid = bad as Uint8Array;
    assert.throws(() => checkUartCommands(report, invalid), /128 binary write enables/);
    assert.throws(() => commandTrial(invalid, false).next(), /128 binary write enables/);
  }
});

test("checkUartCommandsReport checks both prefixed trials and separates model and synthetic counts", () => {
  // Independent SHA-256 pins from the Python command_trial with each mask prepended.
  for (const [{ mask, report }, digest, counts] of [
    [fixture(modelMask), "69145decac6cb5a155eef90e5bbe38110490eff01c20bbc669008453226d766f",
      [["syntheticEnabled", 0], ["stockEnabled", 53]]],
    [alternating, "2d45d70276dced4a1f6f8917c2cfa157a39e1af04e46f981958202f723282bfc",
      [["syntheticEnabled", 64], ["stockEnabled", 0]]],
  ] as const) {
    const bytes = Buffer.concat([mask, report]);
    assert.equal(report.length, 455268);
    assert.equal(bytes.length, 455396);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
    const padded = new Uint8Array(bytes.length + 3).fill(2);
    padded.set(bytes, 2);
    assert.deepEqual(Object.entries(checkUartCommandsReport(padded.subarray(2, -1))), counts);
    assert.throws(() => checkUartCommandsReport(bytes.subarray(0, -1)), /call 790 \(high payloads: true\)/);
    assert.throws(() => checkUartCommandsReport(Buffer.concat([bytes, Buffer.of(0)])), /trailing UART0 task data/);
    const damaged = Buffer.from(bytes);
    damaged[damaged.length - 1] ^= 1;
    assert.throws(() => checkUartCommandsReport(damaged), /call 790 \(high payloads: true\)/);
  }
});

test("checkUartCommandsReport rejects malformed, unrecognized and mismatched write-enable prefixes", () => {
  const { mask, report } = alternating;
  assert.throws(() => checkUartCommandsReport(report), /128 binary write enables/);
  assert.throws(() => checkUartCommandsReport(mask.subarray(1)), /128 binary write enables/);
  const nonbinary = mask.with(127, 2);
  assert.throws(() => checkUartCommandsReport(Buffer.concat([nonbinary, report])), /128 binary write enables/);
  assert.throws(() => checkUartCommandsReport(Buffer.concat([sparse.mask, sparse.report])), /unexpected UART0 write-enable mask/);
  assert.throws(() => checkUartCommandsReport(Buffer.concat([modelMask, report])), /UART0 task result/);

  for (const [mask, enabled] of [[modelMask, 16], [alternating.mask, 1]] as const) {
    const swapped = Buffer.from(mask);
    swapped[enabled] = 0;
    swapped[0] = 1;
    // Even internally consistent snapshots cannot make an unpinned mask acceptable.
    const bytes = Buffer.concat([swapped, fixture(swapped).report]);
    assert.throws(() => checkUartCommandsReport(bytes), /unexpected UART0 write-enable mask/);
  }
});
