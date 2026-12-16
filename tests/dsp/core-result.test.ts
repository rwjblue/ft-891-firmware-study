import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkCoreResult, checkCoreResultReport, coreResultTrials } from "../../tools/dsp/core-result.ts";

const ringsStart = 128, edgesStart = 290, modesStart = 386;
const receiveStart = 4706, repliesStart = 25826, end = 43234;
const alternating = Buffer.alloc(128).map((_, i) => i % 2);
const sparse = Buffer.alloc(128);
for (const slot of [0, 23, 63, 127]) sparse[slot] = 1;
// Captured from the public C model via tools.check_dsp_execution.model_mask at 503378e0.
const modelMask = Buffer.from(
  "0000000000000000000000000000000001000000000000000000000000000000" +
  "0001010000010000000000000000000000010101010101010100000101010100" +
  "0101010101010101000001010100000000010100000101010101010101010101" +
  "0101010101010101010100000000000001010100000000000000000000000000", "hex");

const trials = Array.from(coreResultTrials(), ([, record]) => record);
const report = Buffer.concat([alternating, ...trials]);

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function rejectFlip(offset: number, message: RegExp): void {
  const changed = Buffer.from(report);
  changed[offset] ^= 1;
  assert.throws(() => checkCoreResult(changed, alternating), message, `byte ${offset}`);
}

function swapAdjacent(bytes: Buffer, offset: number, size: number): Buffer {
  return Buffer.concat([
    bytes.subarray(0, offset), bytes.subarray(offset + size, offset + 2 * size),
    bytes.subarray(offset, offset + size), bytes.subarray(offset + 2 * size),
  ]);
}

test("core result matches the public Python fixtures at every section boundary", () => {
  // SHA-256 from public Python synthetic controls and reply_trial, not firmware.
  assert.equal(report.length, end);
  for (const [name, start, stop, digest] of [
    ["mask", 0, ringsStart, "7a0c83a70e1611abd0c5b17500659e853639c868b3a58af139d88e65fef5202e"],
    ["rings", ringsStart, edgesStart, "5d1956dc69ee82fa0bf8453d61b7b57a12ab685c7c41d5bf97b36c9112cafac9"],
    ["edges", edgesStart, modesStart, "3982ebe4c07a1dd8826839a6b26e860abbac35edd0091681754047ebfc8b104a"],
    ["modes", modesStart, receiveStart, "094756bcfa8d2a0e00e5e3f2953d3ea2690f91678b5ef1bf7b73def22a60c54e"],
    ["receive", receiveStart, repliesStart, "2c50492cb0f335d55f26f1501bdfb2ad2c127ff048883309c44f29a48aeae1ad"],
    ["replies", repliesStart, end, "98ae488cd3f073b4656dfe99b1f5d480d16417b694b374bd8c2d4d8e01cfdade"],
  ] as const) {
    assert.equal(sha256(report.subarray(start, stop)), digest, name);
  }
  assert.equal(sha256(report), "faad9969a5821942a58088ffbe800c41a4282a679b70eb43b942fe6bf9d7cbd3");
  assert.deepEqual(checkCoreResult(report, alternating), { enabled: 64 });

  const sparseReport = Buffer.concat([sparse, report.subarray(ringsStart)]);
  assert.equal(sha256(sparseReport), "078bb5554a248487622cf26455da7dd17199593b6c1d497758c71f74c26a2550");
  const padded = new Uint8Array(end + 2);
  padded.set(sparseReport, 1);
  const paddedMask = new Uint8Array(130);
  paddedMask.set(sparse, 1);
  assert.deepEqual(checkCoreResult(padded.subarray(1, -1), paddedMask.subarray(1, -1)), { enabled: 4 });
});

test("core result requires a separate 128-byte binary mask and compares slots, not counts", () => {
  const swapped = Buffer.from(sparse);
  swapped[127] = 0;
  swapped[126] = 1;
  assert.throws(() => checkCoreResult(Buffer.concat([swapped, ...trials]), sparse), /2\/128 write enables differ/);

  const nonbinary = Buffer.from(alternating);
  nonbinary[127] = 2;
  const malformedReport = Buffer.concat([nonbinary, ...trials]);
  assert.throws(() => checkCoreResult(malformedReport, alternating), /128 binary write enables/);
  assert.throws(() => checkCoreResult(malformedReport, nonbinary), /128 binary write enables/);
  for (const bad of [Buffer.alloc(127), Buffer.alloc(129), nonbinary]) {
    assert.throws(() => checkCoreResult(report, bad), /128 binary write enables/);
  }
  assert.throws(() => Reflect.apply(checkCoreResult, undefined, [report]), /128 binary write enables/);
});

test("UART0 ring and CW edge checks cover every byte in both trials", () => {
  for (let offset = ringsStart; offset < edgesStart; offset++) rejectFlip(offset, /UART0 ring state/);
  for (let offset = edgesStart; offset < modesStart; offset++) rejectFlip(offset, /CW edge state/);
  assert.throws(() => checkCoreResult(swapAdjacent(report, edgesStart, 12), alternating), /CW edge state/);
});

test("RX mode trials invalidate only the incoming cache entry and preserve the CW command", () => {
  const last = receiveStart - 24; // The second trial ends with mode 9 -> 8.
  assert.deepEqual(Array.from({ length: 12 }, (_, i) => report.readUInt16LE(last + 2 * i)),
    [8, 0, 1, 4, 0, 1, 2, 0, 4, 999, 0, 4]);
  for (const field of [0, 9, 10, 11]) rejectFlip(last + 2 * field, /9 -> 8/);
  assert.throws(() => checkCoreResult(swapAdjacent(report, modesStart, 24), alternating), /RX cache/);
});

test("UART0 receive checks unsigned bytes, wrapped cursors and the empty sentinel", () => {
  function pop(offset: number): number[] {
    return [report.readInt32LE(offset), report.readUInt16LE(offset + 4),
      report.readUInt16LE(offset + 6), report.readUInt16LE(offset + 8)];
  }
  const first = receiveStart + 7 * 33 * 10;
  const lastSlot = first + 24 * 10; // Start 7, slot 31 holds 255, not -1.
  assert.deepEqual(pop(first), [231, 8, 7, 31]);
  assert.deepEqual(pop(lastSlot), [255, 0, 7, 7]);
  assert.deepEqual(pop(first + 32 * 10), [-1, 7, 7, 0]);
  for (const offset of [lastSlot + 1, lastSlot + 4, lastSlot + 6, lastSlot + 8, repliesStart - 10]) {
    rejectFlip(offset, /UART0 pop/);
  }
  const signExtended = Buffer.from(report);
  signExtended.writeInt32LE(-1, lastSlot);
  assert.throws(() => checkCoreResult(signExtended, alternating), /UART0 pop at start 7, slot 31/);
});

test("UART0 replies preserve queued RAM across wrap, blocked drain and ordered stores", () => {
  const start = repliesStart + 30 * 272;
  const trial = report.subarray(start, start + 272);
  assert.deepEqual(trial.subarray(42, 49), Buffer.of(6, 4, 3, 0, 0x96, 4, 1));
  const busy = 49 + 45;
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => trial.readUInt16LE(busy + 2 * i)), [3, 31, 1, 2, 1]);
  assert.equal(trial[busy + 10], 0xe2);
  assert.equal(trial[busy + 41], 0x31);
  assert.deepEqual(trial.subarray(busy, busy + 43), trial.subarray(busy + 43, busy + 86));
  assert.deepEqual(trial.subarray(-5), Buffer.of(4, 0, 0xe2, 4, 1));

  for (const offset of [repliesStart + 44, start + busy + 10, end - 6]) rejectFlip(offset, /UART0 reply/);
  // Same port pairs, same final TX state, but the IER enable must precede THR.
  assert.throws(() => checkCoreResult(swapAdjacent(report, start + 43, 2), alternating), /UART0 reply/);
});

test("core result rejects truncation across sections and trailing bytes or records", () => {
  assert.throws(() => checkCoreResult(report.subarray(0, ringsStart - 1), alternating), /128 binary/);
  for (const cut of [ringsStart, edgesStart - 81, edgesStart, modesStart - 1, modesStart,
    receiveStart - 24, receiveStart, repliesStart - 10, repliesStart, end - 1]) {
    assert.throws(() => checkCoreResult(report.subarray(0, cut), alternating), /incomplete core result/, `cut at ${cut}`);
  }
  for (const extra of [Buffer.of(0), report.subarray(ringsStart, ringsStart + 81)]) {
    assert.throws(() => checkCoreResult(Buffer.concat([report, extra]), alternating), /trailing core result/);
  }
});

test("core result rejects missing or extra bytes within each section, with later sections intact", () => {
  for (const [boundary, extra, missingError, extraError] of [
    [edgesStart, report.subarray(ringsStart, ringsStart + 81), /UART0 ring state/, /CW edge state/],
    [modesStart, Buffer.alloc(1), /CW edge state/, /RX cache/],
    [receiveStart, Buffer.alloc(24), /RX cache/, /UART0 pop/],
    [repliesStart, Buffer.alloc(10), /empty UART0 pop/, /UART0 reply/],
  ] as const) {
    const suffix = report.subarray(boundary);
    const missing = Buffer.concat([report.subarray(0, boundary - extra.length), suffix]);
    const inserted = Buffer.concat([report.subarray(0, boundary), extra, suffix]);
    assert.throws(() => checkCoreResultReport(missing), missingError, `-${extra.length} at ${boundary}`);
    assert.throws(() => checkCoreResultReport(inserted), extraError, `+${extra.length} at ${boundary}`);
  }
});

test("checkCoreResultReport checks the complete report and separates model and synthetic counts", () => {
  const modelReport = Buffer.concat([modelMask, ...trials]);
  // Full-report SHA-256 checked against the public Python controls with the C mask.
  assert.equal(sha256(modelReport), "64d7f61691d574d900ce12fff6ed5ad5e39a0567cda810fb330b0897d50d5d33");
  for (const [bytes, counts] of [
    [modelReport, [["syntheticEnabled", 0], ["stockEnabled", 53]]],
    [report, [["syntheticEnabled", 64], ["stockEnabled", 0]]],
  ] as const) {
    assert.equal(bytes.length, 43234);
    const padded = new Uint8Array(bytes.length + 3).fill(2);
    padded.set(bytes, 2);
    assert.deepEqual(Object.entries(checkCoreResultReport(padded.subarray(2, -1))), counts);
    assert.throws(() => checkCoreResultReport(bytes.subarray(0, -1)), /incomplete core result/);
    assert.throws(() => checkCoreResultReport(Buffer.concat([bytes, Buffer.of(0)])), /trailing core result/);
    const damaged = Buffer.from(bytes);
    damaged[end - 6] ^= 1;
    assert.throws(() => checkCoreResultReport(damaged), /UART0 reply/);
  }
});

test("checkCoreResultReport rejects malformed and unrecognized write-enable prefixes", () => {
  assert.throws(() => checkCoreResultReport(report.subarray(0, ringsStart - 1)), /128 binary write enables/);
  const nonbinary = Buffer.from(report);
  nonbinary[ringsStart - 1] = 2;
  assert.throws(() => checkCoreResultReport(nonbinary), /128 binary write enables/);
  assert.throws(() => checkCoreResultReport(Buffer.concat([sparse, ...trials])), /unexpected UART0 write-enable mask/);

  for (const [mask, enabled] of [[modelMask, 16], [alternating, 1]] as const) {
    const swapped = Buffer.from(mask);
    swapped[enabled] = 0;
    swapped[0] = 1;
    assert.throws(() => checkCoreResultReport(Buffer.concat([swapped, ...trials])), /unexpected UART0 write-enable mask/);
  }
});
