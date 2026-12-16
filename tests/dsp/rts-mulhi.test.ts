import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRtsMulhi, rtsMulhi } from "../../tools/dsp/rts-mulhi.ts";
import { words } from "../../tools/dsp/words.ts";
import { mulhiAnchors, syntheticMulhiRecords as records, syntheticMulhiReport } from "./rts-mulhi-fixtures.ts";

const report = syntheticMulhiReport();
const recordBytes = 286, late = 11;
const counts = { calls: 28, earlyCalls: 22, lateCalls: 6 };

function pair(value: bigint): Buffer {
  const data = Buffer.alloc(8);
  data.writeBigUInt64LE(value);
  return data;
}

function changed(trial: number, offset: number, value: Buffer): Buffer {
  const data = Buffer.from(report);
  value.copy(data, trial * recordBytes + offset);
  return data;
}

function reject(trial: number, offset: number, value: Buffer, field: string) {
  assert.throws(() => checkRtsMulhi(changed(trial, offset, value)),
    new RegExp(`trial ${trial}: ${field} mismatch`));
}

function event(trial: number, offset: number): Buffer {
  return records[trial].subarray(offset, offset + 15);
}

const domain = /outside the unsigned direct-entry domain/;

test("RTS mulhi gives independently pinned unsigned high halves, including sign, truncation and carry boundaries", () => {
  for (const [x, y, q] of mulhiAnchors) assert.equal(rtsMulhi(x, y), q, `${x.toString(16)} * ${y.toString(16)}`);
  for (const [trial, wrong] of [
    [0, 0xe000_0002n], // Drop a returned high word.
    [2, 0n], // Low rather than high product.
    [3, 0xffff_ffff_ffff_ffffn], // Signed upper half.
    [5, 2n], // Lose the carry from low×low.
    [8, 1n], [9, 2n], // Round instead of truncate, including the odd tie.
    [late, 0x1_ffff_fffen], // Lose the route-specific carry.
  ] as const) {
    const data = Buffer.from(report);
    for (const i of [148, 195, 216, 238, 270]) pair(wrong).copy(data, trial * recordBytes + i);
    assert.throws(() => checkRtsMulhi(data), new RegExp(`trial ${trial}: transfer A5:A4 mismatch`));
  }
});

test("RTS mulhi rejects out-of-domain pairs regardless of the reported route", () => {
  for (const invalid of [-1n, 1n << 64n]) {
    assert.throws(() => rtsMulhi(invalid, 0n), domain);
    assert.throws(() => rtsMulhi(0n, invalid), domain);
  }
  const high = 1n << 63n, max = (1n << 64n) - 1n;
  for (const [x, y] of [[high, high], [high, max], [max, high], [max, max]]) {
    assert.throws(() => rtsMulhi(x, y), domain);
    assert.throws(() => checkRtsMulhi(changed(late, 8, Buffer.concat([pair(x), pair(y)]))), domain);
  }
  // The all-ones pair can reach the late branch after both reloads, not the direct-late history.
  const twoReloads = changed(late, 8, Buffer.concat([pair(max), pair(max)]));
  twoReloads[late * recordBytes + 87] = 5;
  assert.throws(() => checkRtsMulhi(twoReloads), domain);
});

test("RTS mulhi checks both complete ordered histories under two poison layouts in a byte view", () => {
  assert.equal(report.length, 8008);
  const padded = Buffer.concat([Buffer.of(0xff), report, Buffer.of(0xff)]);
  assert.deepEqual(checkRtsMulhi(padded.subarray(1, -1)), counts);
});

test("RTS mulhi rejects malformed framing and reordered, omitted or repeated trials", () => {
  for (const bad of [report.subarray(0, -1), report.subarray(recordBytes),
    Buffer.concat([report, Buffer.of(0)]), Buffer.concat([report, records[0]])]) {
    assert.throws(() => checkRtsMulhi(bad), /report length mismatch/);
  }
  for (const bad of [Buffer.concat([records[1], records[0], ...records.slice(2)]),
    Buffer.concat([records[0], records[0], ...records.slice(2)])]) {
    assert.throws(() => checkRtsMulhi(bad), /entry operands mismatch/);
  }
});

test("RTS mulhi distinguishes actual entry, issue packet, return encoding and transfer phase", () => {
  reject(14, 0, words(0), "seed or entry packet");
  reject(0, 4, words(0x11814430), "seed or entry packet");
  reject(0, 8, pair(0x0000_0002_8000_0002n), "entry operands"); // Same product high half as the sentinel.
  reject(14, 24, words(0x11800000, 0x11835d20), "entry link or stack");
  reject(14, 48, words(0x11835c10), "entry RAM poison");
  reject(late, 72, words(0x118145d4), "reload issue packet"); // Memory slot, not packet.
  reject(late, 76, words(0x118145e4), "return issue packet"); // Compact branch slot, not packet.
  reject(late, 80, words(0x118145e0), "reached return branch slot");
  reject(late, 84, Buffer.of(35), "reload issue advance");
  reject(late, 85, Buffer.of(41), "return issue advance");
  reject(late, 86, Buffer.of(46), "transfer advance");
  const otherRoute = records[0].subarray(72, 87);
  reject(late, 72, otherRoute, "reload issue packet");
});

test("RTS mulhi rejects swapped, extra, missing, split, misbased or stale pre-transfer events", () => {
  reject(0, 88, Buffer.concat([event(0, 103), event(0, 88)]), "saveTV E3 advance");
  reject(late, 87, Buffer.of(5), "pre-transfer event count");
  reject(1, 87, Buffer.of(3), "pre-transfer event count"); // Even zero-valued accesses are required.
  reject(0, 89, Buffer.of(0), "saveTV RAM operation");
  reject(0, 119, Buffer.of(2), "readTV RAM operation"); // Not a RAM read or write.
  reject(0, 90, Buffer.of(4), "saveTV width");
  reject(0, 91, words(0x11835d14), "saveTV address");
  reject(0, 95, pair(0x0000_0002_6000_0001n), "saveTV value");
  reject(0, 125, pair(0x6000_0002_0000_0008n), "readTV value");
  reject(late, 133, event(0, 133), "readWU E3 advance");
  reject(late, 133, Buffer.of(38), "readWU E3 advance"); // E5 writeback is not the RAM read.
});

test("RTS mulhi checks transfer state and the single enabled, not-yet-committed store capture", () => {
  reject(0, 156, words(0x11800004), "transfer link or restored stack");
  reject(0, 160, words(0x11835d08), "transfer link or restored stack");
  reject(0, 164, pair(0n), "transfer RAM before tail commit");
  reject(0, 172, pair(0x1_e000_0002n), "transfer RAM before tail commit"); // Committed too soon.
  for (const offset of [180, 181]) reject(0, offset, Buffer.of(2), "pending instruction or write count");
  reject(0, 182, Buffer.of(3), "pending store age or advances remaining");
  reject(0, 183, Buffer.of(2), "pending store age or advances remaining");
  for (const offset of [184, 185]) reject(0, offset, Buffer.of(0), "pending predicate or enable");
  reject(0, 186, Buffer.of(4), "pending store width");
  reject(0, 187, words(0x11814600), "pending store slot"); // SP restore is the parallel peer.
  reject(0, 191, words(0x11835d30), "pending store captured address"); // Based on restored SP.
  reject(0, 195, pair(0x6000_0002_0000_0008n), "pending store captured value");
});

test("RTS mulhi requires the target latch on idle 1, the E3 commit on idle 1 and a reached empty idle 2", () => {
  reject(late, 203, Buffer.of(0), "idle 1 advance");
  reject(14, 204, words(0x11800000), "idle 1 target latch");
  reject(late, 208, Buffer.of(0), "idle 1 event count");
  reject(late, 209, Buffer.of(45), "saveQ on idle 1 E3 advance"); // Before transfer/idle split.
  reject(late, 209, Buffer.of(47), "saveQ on idle 1 E3 advance"); // One advance late.
  reject(0, 212, words(0x11835d20), "saveQ on idle 1 address");
  reject(0, 216, pair(0x6000_0002_0000_0008n), "saveQ on idle 1 value");
  reject(late, 224, Buffer.of(0), "idle 2 advance");
  reject(late, 225, Buffer.of(1), "idle 2 event count");
});

test("RTS mulhi checks post-idle ABI and final scratch and surrounding guards", () => {
  for (const offset of [226, 230, 234]) reject(27, offset, words(0x11800000), "final PC, link or restored stack");
  reject(27, 238, pair(0n), "final A5:A4");
  for (const offset of [246, 254]) reject(27, offset, words(0), "final lower RAM guard");
  reject(0, 262, pair(0n), "final S-16 cell");
  reject(0, 270, pair(0x6000_0002_0000_0008n), "final S-8 cell");
  reject(27, 282, words(0), "final upper RAM guard");
});
