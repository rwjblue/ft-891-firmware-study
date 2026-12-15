import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { rxSsbFrameRegistrations } from "../../tools/dsp/rx-ssb-frames.ts";
import { rxSsbSchedule, syntheticRxSsbCoefficients, syntheticRxSsbFrame } from "./rx-ssb-fixtures.ts";

const ordinalBytes = 4, prefixBytes = ordinalBytes + 112;
// Goldens from the public Python model and tables() in tests/test_dsp_rx_ssb.py
// at 503378e0, not from rxSsbWindow or any stock input.
const coefficientSha256 = "9ed66bcd0c035114ea5e9b2df90c11ce73357a651b206702260c9b8a391a5e24";
const rawSha256 = "73c9697f9e85117d9f562aee20bd298ef3e49e7564dd19bc653d090968eb3c50";
const packetSequenceSha256 = "853e0a2f904ad0196070f8c329c53450cf030ae0c132e4bf720b461e9f33cf15";

type Frame = { source: string; data: Buffer };

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function packet({ source, data }: Frame): Buffer {
  return Buffer.concat([uint32(1), Buffer.of(source.length), Buffer.from(source, "ascii"), uint32(data.length), data]);
}

const frames = rxSsbSchedule.map((_, ordinal) => syntheticRxSsbFrame(ordinal));
const checkers = new Map(rxSsbFrameRegistrations);
function checkFrame(source: string, data: Buffer) {
  const check = checkers.get(source);
  assert.ok(check, `missing registration for ${source}`);
  return check(data);
}

test("RX SSB frame registrations and wire extents preserve all 52 public synthetic windows", () => {
  assert.deepEqual(rxSsbFrameRegistrations.map(([source]) => source), rxSsbSchedule.map(([source]) => source));
  assert.equal(syntheticRxSsbCoefficients.length, 112);
  assert.equal(sha256(syntheticRxSsbCoefficients), coefficientSha256);
  const wire = createHash("sha256");
  let framedTotal = 0;
  for (const [ordinal, frame] of frames.entries()) {
    assert.equal(frame.data.length, frame.bytes);
    assert.ok(frame.bytes <= 1024 * 1024);
    if (ordinal > 0) assert.ok(frames[ordinal - 1].bytes + frame.bytes > 1024 * 1024);
    assert.equal(frame.data.readUInt32LE(), ordinal);
    framedTotal += frame.data.length;
    wire.update(packet(frame));
  }
  const rawReport = Buffer.concat(frames.map(({ data }) => data.subarray(prefixBytes)));
  assert.equal(rawReport.length, 4592236);
  assert.equal(framedTotal, 4593164);
  assert.equal(sha256(rawReport), rawSha256);
  // Includes the exact names and order, not just the payloads.
  assert.equal(wire.digest("hex"), packetSequenceSha256);
});

test("RX SSB ordinal detects an intact same-seed slot swap but does not prove producer identity", () => {
  for (const [a, b] of [[0, 2], [1, 3], [4, 6], [5, 7]]) {
    assert.ok(frames[a].data.subarray(ordinalBytes).equals(frames[b].data.subarray(ordinalBytes)));
  }
  const { source } = frames[7];
  assert.throws(() => checkFrame(source, frames[5].data), /ab57-08-13 ordinal/);
  const relabeled = Buffer.from(frames[5].data);
  relabeled.writeUInt32BE(7);
  assert.throws(() => checkFrame(source, relabeled), /ab57-08-13 ordinal/);
  relabeled.writeUInt32LE(7);
  assert.deepEqual(checkFrame(source, relabeled), { syntheticWindows: 5, stockWindows: 0 });
});

test("RX SSB frames reject unpinned coefficient tuples even when replay agrees with them", () => {
  const swappedTables = Buffer.concat([
    syntheticRxSsbCoefficients.subarray(16, 32), syntheticRxSsbCoefficients.subarray(0, 16), syntheticRxSsbCoefficients.subarray(32),
  ]);
  const alteredTables = [0, 16, 32, 80].map(offset => {
    const coefficients = Buffer.from(syntheticRxSsbCoefficients);
    coefficients[offset] ^= 1;
    return coefficients;
  });
  for (const coefficients of [swappedTables, ...alteredTables]) {
    const { source, data } = syntheticRxSsbFrame(7, coefficients);
    assert.equal(data.length, frames[7].data.length);
    assert.throws(() => checkFrame(source, data), /ab57-08-13 coefficients/);
  }
});

test("RX SSB frames reject the wrong range or seed, truncation, and corrupt or reordered windows", () => {
  const { source, data: last } = frames[7];
  const wrongRange = Buffer.from(frames[6].data);
  wrongRange.writeUInt32LE(7);
  for (const data of [wrongRange, last.subarray(0, -1), Buffer.concat([last, Buffer.of(0)])]) {
    assert.throws(() => checkFrame(source, data), /ab57-08-13 length/);
  }
  const wrongSeed = Buffer.from(frames[3].data);
  wrongSeed.writeUInt32LE(7);
  assert.throws(() => checkFrame(source, wrongSeed), /ab57-08-13 block 8/);
  const cut = prefixBytes + 88347, next = cut + 88347;
  const reordered = Buffer.concat([last.subarray(0, prefixBytes), last.subarray(cut, next),
    last.subarray(prefixBytes, cut), last.subarray(next)]);
  assert.throws(() => checkFrame(source, reordered), /ab57-08-13 block 8/);
  const firstCorrupt = Buffer.from(frames[0].data), lastCorrupt = Buffer.from(last);
  firstCorrupt[prefixBytes] ^= 1;
  lastCorrupt[lastCorrupt.length - 1] ^= 1;
  assert.throws(() => checkFrame(frames[0].source, firstCorrupt), /0032-00-08 block 0/);
  assert.throws(() => checkFrame(source, lastCorrupt), /ab57-08-13 block 12/);
});
