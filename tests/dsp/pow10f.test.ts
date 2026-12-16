import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPow10f as check } from "../../tools/dsp/pow10f.ts";
import { syntheticPow10fReport as fixture } from "./exponential-fixtures.ts";

const report = fixture();
const PREFIX = 84, RECORD = 168, READS = 53, FIRST_REDUCED = PREFIX + 4 * RECORD;
const SECOND_SEED = PREFIX + 8 * RECORD + 4 * READS;
const FIRST_LOOKUP = FIRST_REDUCED + RECORD + 27, SECOND_LOOKUP = FIRST_LOOKUP + 13;

function changed(offset: number, word: number) {
  const copy = Buffer.from(report);
  copy.writeUInt32LE(word, offset);
  return copy;
}

function flipped(offset: number, mask = 1) {
  const copy = Buffer.from(report);
  copy[offset] ^= mask;
  return copy;
}

test("pow10f accepts the independent synthetic calls only as synthetic", () => {
  assert.equal(report.length, 3196);
  const view = Buffer.concat([Buffer.of(0), report, Buffer.of(0)]).subarray(1, -1);
  assert.deepEqual(check(view), { syntheticCalls: 16, stockCalls: 0 });
});

test("pow10f checks the independent signed anchors and rejects the other exponential", () => {
  for (const zero of [PREFIX, PREFIX + RECORD]) {
    for (const result of [0x3f7fffff, 0x3f800001, 0xbf800000]) {
      assert.throws(() => check(changed(zero + 28, result)), /numeric result mismatch/);
    }
  }
  for (const result of [0x402df854, 0x3dcccccd]) {
    assert.throws(() => check(changed(FIRST_REDUCED + 28, result)), /numeric result mismatch/);
  }
  assert.throws(() => check(changed(FIRST_REDUCED + RECORD + READS + 28, 0x41200000)), /numeric result mismatch/);
});

test("pow10f accepts two binary32 steps but rejects the third in either direction", () => {
  for (const [record, expected] of [
    [FIRST_REDUCED, 0x41200000], [FIRST_REDUCED + RECORD + READS, 0x3dcccccd],
  ]) {
    for (const direction of [-1, 1]) {
      assert.deepEqual(check(changed(record + 28, expected + direction * 2)), { syntheticCalls: 16, stockCalls: 0 });
      assert.throws(() => check(changed(record + 28, expected + direction * 3)), /numeric result mismatch/);
    }
  }
});

test("pow10f authenticates each window before records, including its helper-specific address", () => {
  assert.throws(() => check(report.subarray(0, 19)), /coefficients window location or length/);
  assert.throws(() => check(report.subarray(0, 83)), /lookup window location or length/);
  assert.throws(() => check(Buffer.concat([report.subarray(0, 20), report.subarray(84)])), /lookup window location/);
  assert.throws(() => check(fixture({ window: "coefficients", address: 0x1181ebc0 })), /coefficients window location/);
  // Keep all the lookup bytes and event values identical, but move descriptor and reads together.
  assert.throws(() => check(fixture({ window: "lookup", address: 0x118172c0 })), /lookup window location/);
  for (const window of ["coefficients", "lookup"] as const) {
    assert.throws(() => check(fixture({ window, payload: true })), new RegExp(window + " window fingerprint"));
  }
});

test("pow10f rejects wrong, reordered, missing and write-tagged accesses", () => {
  const first = report.subarray(FIRST_LOOKUP, SECOND_LOOKUP);
  const second = report.subarray(SECOND_LOOKUP, SECOND_LOOKUP + 13);
  const swapped = Buffer.concat([report.subarray(0, FIRST_LOOKUP), second, first, report.subarray(SECOND_LOOKUP + 13)]);
  assert.throws(() => check(swapped), /read address, order or direction/);
  const wrongRow = changed(FIRST_LOOKUP, 0x1181eb60);
  assert.throws(() => check(wrongRow), /read address, order or direction/);
  assert.throws(() => check(flipped(SECOND_LOOKUP + 3, 0x80)), /read address, order or direction/);
  assert.throws(() => check(flipped(FIRST_REDUCED + RECORD + 9)), /read address, order or direction/);
  assert.throws(() => check(flipped(FIRST_LOOKUP + 4)), /read width/);
  assert.throws(() => check(flipped(FIRST_LOOKUP + 12)), /read value/);
  assert.throws(() => check(changed(FIRST_REDUCED + 48, 40)), /event length/);
  assert.throws(() => check(Buffer.concat([
    changed(PREFIX + 48, 13).subarray(0, PREFIX + RECORD), first, report.subarray(PREFIX + RECORD),
  ])), /event length/);
  assert.throws(() => check(changed(PREFIX + 44, 4)), /memory writes/);
});

test("pow10f requires completed delays, returned ABI state and intact guards", () => {
  for (const offset of [0, 4, 8, 12, 16, 20, 24, 72, 108, 112, 116, 152, 156, 160, 164]) {
    assert.throws(() => check(flipped(SECOND_SEED + offset)), /trial 8 .* mismatch/, `offset ${offset}`);
  }
  for (const [record, offset] of [[PREFIX, 32], [PREFIX, 36], [FIRST_REDUCED, 32],
    [FIRST_REDUCED, 36], [FIRST_REDUCED, 40]]) {
    assert.throws(() => check(flipped(record + offset)), /return delay or final-cycle A4 retirement/);
  }
});

test("pow10f separates FP controls from sticky status", () => {
  for (const offset of [53, 57, 61]) assert.throws(() => check(flipped(PREFIX + offset, 2)), /FP controls/);
  for (const offset of [64, 68]) assert.throws(() => check(flipped(PREFIX + offset)), /CSR or AMR/);
  assert.throws(() => check(changed(PREFIX + 52, 0)), /zero-input truncation status/);
  assert.throws(() => check(changed(SECOND_SEED + 52, 0x80)), /pre-existing FP sticky status/);
  assert.deepEqual(check(changed(FIRST_REDUCED + 60, 0x00800080)), { syntheticCalls: 16, stockCalls: 0 });
});

test("pow10f rejects missing, duplicate, reordered, truncated and trailing records", () => {
  const prefix = report.subarray(0, PREFIX);
  const first = report.subarray(PREFIX, PREFIX + RECORD);
  const second = report.subarray(PREFIX + RECORD, PREFIX + 2 * RECORD);
  const rest = report.subarray(PREFIX + 2 * RECORD);
  for (const records of [[second, rest], [first, first, rest], [second, first, rest]]) {
    assert.throws(() => check(Buffer.concat([prefix, ...records])), /entry, seed, case index or input/);
  }
  assert.throws(() => check(report.subarray(0, -1)), /truncated access/);
  assert.throws(() => check(report.subarray(0, SECOND_SEED)), /truncated record/);
  assert.throws(() => check(Buffer.concat([report, Buffer.of(0)])), /trailing report data/);
});
