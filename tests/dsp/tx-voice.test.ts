import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxVoice, txHook, txSamples, txVoiceTrials } from "../../tools/dsp/tx-voice.ts";
import { Recording } from "../../tools/dsp/voice-recording.ts";
import { Voice } from "../../tools/dsp/voice.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const STORE = 0x80000000;
const STATE = 0x11833300, BUFFER = 0x11833328, COMMAND = 0x1183209a;
const TX_ROUTES = 0x1181ec0c, TX_FLOATS = 0x11835ca8, TX_SHORTS = 0x11835b60;
const BASE = 0x60280000;
const BLOCK = [-1, 0, 1, -1.5 / 32767];
const rows = [...txVoiceTrials()];
const records = [...rows, ...rows];
const report = Buffer.concat(records);

type Access = [address: number, width: number, value: number | bigint];

function store(address: number): number {
  return (STORE | address) >>> 0;
}

function accesses(row: Buffer): Access[] {
  const events: Access[] = [];
  let at = 0;
  while (at < row.length) {
    const address = row.readUInt32LE(at), width = row.readUInt8(at + 4);
    assert.ok(width === 1 || width === 2 || width === 4 || width === 8);
    const value = width === 8 ? row.readBigUInt64LE(at + 5) : row.readUIntLE(at + 5, width);
    events.push([address, width, value]);
    at += 5 + width;
  }
  return events;
}

function eventIndex(events: Access[], [address, width, value]: Access): number {
  const at = events.findIndex(([a, w, v]) => address === a && width === w && value === v);
  assert.ok(at >= 0, `missing ${width}-byte access to 0x${address.toString(16)} with value 0x${value.toString(16)}`);
  return at;
}

const frame: Access[] = [
  [0x11835ba0, 4, 0x11835d28],
  [0x11835b98, 8, 0x000000af000000aen],
  [0x11835b90, 8, 0x000000bd000000bcn],
  [0x11835b88, 8, 0x000000ad000000acn],
  [0x11835b80, 8, 0x000000bb000000ban],
  [0x11835b78, 8, 0x000000ab000000aan],
  [0x11835b70, 8, 0x1180ba50000000b2n],
];

function tailBeforeRestore(index: number, length: number): Access[] {
  const end = -frame.length;
  return accesses(rows[index]).slice(end - length, end);
}

test("txSamples rounds both inputs and products, then truncates and narrows without saturation", () => {
  assert.deepEqual(txSamples(BLOCK), [-32767, 0, 32767, -1]);
  assert.deepEqual(txSamples([-0.5, 0.5, -0.5 / 32767, 1.5 / 32767]), [-16383, 16383, 0, 1]);
  assert.deepEqual(txSamples([1.25, -1.25, 2, -2]), [-24578, 24578, -2, 2]);
  const below = (32768 - 0.01) / 32767, roundsUp = (32768 - 0.001) / 32767;
  // Dropping either binary32 rounding step makes roundsUp truncate to 32767 instead.
  assert.deepEqual(txSamples([below, -below, roundsUp, -roundsUp]), [32767, -32767, -32768, -32768]);
  assert.throws(() => txSamples([1, 2, 3]), /four DVS samples/);
  for (const bad of [NaN, Infinity, 1e35]) {
    assert.throws(() => txSamples([1, bad, 3, 4]), RangeError);
  }
});

test("txHook reads the float bytes in order and escapes the -1 marker only at append, regardless of level", () => {
  const floatReads = [0, 0, 0x80, 0xbf, 0, 0, 0, 0, 0, 0, 0x80, 0x3f, 0x80, 1, 0x40, 0xb8]
    .map((value, i): Access => [TX_FLOATS + i, 1, value]);
  for (const level of [0, 37, 100, 255]) {
    const voice = new Voice(), rec = new Recording(2);
    const events = accesses(txHook(voice, rec, 0x1200 | level, BLOCK));
    assert.deepEqual(rec.samples, [-32767, 0, 32767, -2]);
    assert.deepEqual(voice.events, []);
    assert.ok(!events.some(([address]) => address === STATE + 4));
    const stack = events.filter(([address]) => (address >= TX_FLOATS && address < TX_FLOATS + 16) ||
      (address >= store(TX_SHORTS) && address < store(TX_SHORTS + 8)));
    assert.deepEqual(stack, [
      ...floatReads.slice(0, 8), [store(TX_SHORTS), 2, 0x8001],
      ...floatReads.slice(8), [store(TX_SHORTS + 2), 2, 0], [store(TX_SHORTS + 4), 2, 0x7fff],
      [store(TX_SHORTS + 6), 2, 0xffff],
    ]);
    const marker = eventIndex(events, [store(TX_SHORTS + 6), 2, 0xffff]);
    const dispatch = eventIndex(events, [TX_ROUTES + 8, 4, 0x1180ad40]);
    const source = eventIndex(events, [TX_SHORTS + 6, 2, 0xffff]);
    const append = eventIndex(events, [store(BUFFER + 6), 2, 0xfffe]);
    assert.ok(marker < dispatch && dispatch < source && source < append);
  }
});

test("txVoiceTrials saves and restores the caller frame without touching the probe guards", () => {
  const guards = [TX_FLOATS - 4, TX_FLOATS + 16, TX_SHORTS - 4, TX_SHORTS + 8, STATE - 4, STATE + 72];
  const saves = frame.map(([address, width, value]) => [store(address), width, value]);
  for (const row of rows) {
    const events = accesses(row);
    const parse = events.findIndex(([address]) => address === COMMAND);
    assert.deepEqual(events.slice(parse - frame.length, parse), saves);
    assert.deepEqual(events.slice(-frame.length), frame.toReversed());
    for (const [tag, width] of events) {
      const address = tag & ~STORE;
      assert.ok(!guards.some(guard => address < guard + 4 && guard < address + width),
        `access overlaps a guard at 0x${address.toString(16)}`);
    }
  }
});

test("txVoiceTrials dispatches recording, erase, playback idle, rejection and the stage-5 clear", () => {
  const group = [2, 2, 2, 2, 2, 3, 0];
  const stages = [...group, ...group, ...group, ...group, 1, 1, 4, 0, 5];
  const targets = [0x1180ad4c, 0x1180ad48, 0x1180ad40, 0x1180ad36, 0x1180ad4c];
  for (const [i, stage] of stages.entries()) {
    const events = accesses(rows[i]);
    const routes = events.filter(([a]) => TX_ROUTES <= a && a < TX_ROUTES + 20);
    assert.deepEqual(routes, stage === 5 ? [] : [[TX_ROUTES + 4 * stage, 4, targets[stage]]]);
    const reads = events.filter(([a]) => TX_SHORTS <= a && a < TX_SHORTS + 8);
    assert.deepEqual(reads.map(([address, width]) => [address, width]),
      stage === 2 ? [0, 2, 4, 6].map(offset => [TX_SHORTS + offset, 2]) : []);
  }
  assert.deepEqual(tailBeforeRestore(3, 2), [[store(STATE + 36), 4, 1], [store(STATE + 12), 4, BASE + 32]]);
  assert.deepEqual(tailBeforeRestore(5, 5), [
    [STATE + 12, 4, BASE + 32], [store(BASE + 32), 2, 0x29], [STATE + 12, 4, BASE + 32],
    [store(STATE + 16), 2, 0], [store(STATE + 12), 4, BASE + 64],
  ]);
  assert.deepEqual(tailBeforeRestore(6, 2), [[STATE + 16, 2, 0], [TX_ROUTES, 4, 0x1180ad4c]]);
  assert.deepEqual(tailBeforeRestore(28, 9), [
    [STATE + 24, 4, 0], [STATE + 12, 4, BASE],
    [store(0x60000aaa), 2, 0xaa], [store(0x60000555), 2, 0x55], [store(0x60000aaa), 2, 0x80],
    [store(0x60000aaa), 2, 0xaa], [store(0x60000555), 2, 0x55], [store(BASE), 2, 0x30], [store(STATE + 24), 4, 1],
  ]);
  assert.deepEqual(tailBeforeRestore(29, 3), [[STATE + 24, 4, 1], [STATE + 12, 4, BASE], [BASE, 2, 0xfffe]]);
  assert.deepEqual(tailBeforeRestore(32, 2), [[STATE + 16, 2, 5], [store(STATE + 16), 2, 0]]);
});

test("checkTxVoice matches Python's public synthetic record lengths and raw and framed fingerprints", () => {
  // Derived from tools.dsp_voice_model.tx_voice_trials, not from the TypeScript model.
  const standard = [696, 465, 465, 949, 465, 960, 328];
  const lengths = [...standard, ...standard, ...standard, 705, ...standard.slice(1), 639, 353, 541, 569, 435];
  assert.equal(rows.length, 33);
  assert.equal(records.length, 66);
  assert.deepEqual(rows.map(row => row.length), lengths);
  assert.equal(report.length, 39716);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "77c601fa3ad99511c3faae8380ef8cfaefc7df122d27ae5e9dfd0de5a9fd9582");
  assert.equal(framedRecordSha256(records), "82580db5247ad77015a1559bbab71f813bdb55f647832983a8c8b2ad406c3787");
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkTxVoice(padded.subarray(1, -1)), { records: 66 });
});

test("checkTxVoice rejects historical route, stack and recording damage plus reordered, short and extra data", () => {
  for (const [tag, offset] of [[TX_ROUTES + 8, 468], [store(TX_SHORTS), 385], [store(BUFFER), 493]]) {
    assert.equal(report.readUInt32LE(offset - 5), tag);
    for (const [start, seed] of [[0, "0x0"], [19858, "0x5a5a5a5a"]] as const) {
      const damaged = Buffer.from(report);
      damaged[start + offset] ^= 1;
      assert.throws(() => checkTxVoice(damaged), { message: `unexpected DVS TX hook record 0 (seed=${seed})` });
    }
  }
  const reverse = rows.toReversed();
  assert.throws(() => checkTxVoice(Buffer.concat([...reverse, ...reverse])),
    { message: "unexpected DVS TX hook record 0 (seed=0x0)" });
  assert.throws(() => checkTxVoice(report.subarray(0, 19858)),
    { message: "unexpected DVS TX hook record 0 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkTxVoice(report.subarray(0, -1)),
    { message: "unexpected DVS TX hook record 32 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkTxVoice(Buffer.concat([report, Buffer.of(0x78)])), { message: "extra DVS TX hook records" });
});
