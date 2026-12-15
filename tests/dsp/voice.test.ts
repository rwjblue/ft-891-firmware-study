import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkVoiceReport } from "../../tools/dsp/voice-reports.ts";
import { checkVoice, Voice, voiceTrials } from "../../tools/dsp/voice.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const STATE = 0x11833300, COMMAND = 0x1183209a, TABLE = 0x1181ea58, FIRST = 0x60180000;
const STORE = 0x80000000;
const rows = [...voiceTrials()];
const report = Buffer.concat([...rows, ...rows]);

type Access = [address: number, width: number, ...data: number[]];
function accesses(record: Buffer): Access[] {
  const events: Access[] = [];
  for (let offset = 0; offset < record.length;) {
    const width = record[offset + 4];
    assert.ok(width === 1 || width === 2 || width === 4 || width === 8);
    const data = width === 8 ? [record.readUInt32LE(offset + 5), record.readUInt32LE(offset + 9)] :
      [record.readUIntLE(offset + 5, width)];
    events.push([record.readUInt32LE(offset), width, ...data]);
    offset += 5 + width;
  }
  return events;
}

function pending(voice: Voice): Access[] {
  return accesses(Buffer.concat(voice.events));
}

function store(offset: number): number {
  return STORE + STATE + offset;
}

function replies(record: Buffer): Buffer {
  const bytes: number[] = [];
  for (let i = 24; i < record.length; i += 6) bytes.push(record[i]);
  return Buffer.from(bytes);
}

function notificationState(record: Buffer): number[] {
  return Array.from({ length: 10 }, (_, i) => record.readUInt16LE(2 * i));
}

test("Voice initializes individual fields without clearing untouched halfwords", () => {
  const voice = new Voice();
  assert.deepEqual(pending(voice), [
    [TABLE, 4, FIRST], [TABLE + 32, 4, 7],
    [store(4), 4, 0], [store(10), 2, 0], [store(20), 4, 0], [store(8), 2, 0],
    [store(0), 2, 0], [store(12), 4, FIRST], [store(28), 4, 7], [store(16), 2, 0],
    [store(36), 4, 0], [store(24), 4, 0], [store(32), 4, 0],
  ]);
  const init = voice.query();
  const idle = voice.query();
  assert.deepEqual(init.subarray(-8), idle);
  assert.deepEqual(accesses(idle.subarray(0, -1)), [[STATE + 16, 2, 0]]);
  assert.equal(idle.at(-1), 0);
  assert.deepEqual(voice.events, []);
});

test("Voice clamps channels 5–14 but uses the special channel 15 table and limit", () => {
  for (const [raw, channel, limit] of [[4, 4, 7], [5, 4, 7], [14, 4, 7], [15, 15, 39]]) {
    const voice = new Voice();
    voice.query();
    assert.equal(voice.parse(0x3000 | (raw << 8), null), null);
    const events = pending(voice);
    assert.deepEqual(events.filter(([address]) => address === store(8)),
      raw === channel ? [[store(8), 2, raw]] : [[store(8), 2, raw], [store(8), 2, channel]]);
    assert.deepEqual(events.slice(-8), [
      [TABLE + 4 * channel, 4, raw === 15 ? FIRST : 0x60380000],
      [TABLE + (raw === 15 ? 56 : 32), 4, limit],
      [store(10), 2, channel], [store(20), 4, 0], [store(24), 4, 0],
      [store(12), 4, raw === 15 ? FIRST : 0x60380000], [store(16), 2, 1], [store(28), 4, limit],
    ]);
    assert.equal(voice.channel, channel);
    assert.equal(voice.stage, 1);
    assert.equal(events.some(([address]) => address === FIRST), false);
  }
});

test("Voice writes binary32 level before clamping and repeats commands with bit 15 set", () => {
  for (const [level, stores] of [
    [99, [0x3f7d70a3]], [100, [0x3f800000]], [101, [0x3f8147ae, 0x3f800000]],
  ] as const) {
    const voice = new Voice();
    voice.query();
    voice.parse(0x2100 | level, 0x5252);
    assert.deepEqual(pending(voice).filter(([address]) => address === store(4)).map(([, , data]) => data), stores);
  }
  for (const word of [0x7f64, 0x8064]) {
    const voice = new Voice();
    voice.parse(word, null);
    voice.query();
    voice.parse(word, null);
    const events = pending(voice);
    assert.deepEqual(events.slice(0, 2), [[COMMAND, 2, word], [STATE, 2, word]]);
    assert.deepEqual(events.slice(2, 4), word === 0x7f64 ? [] : [[COMMAND, 2, word], [store(0), 2, word]]);
  }
});

test("Voice header rejection resets the cache, stage and command register", () => {
  for (const [word, header] of [[0x1100, 0x5252], [0x2164, 0xffff]]) {
    const voice = new Voice();
    assert.equal(voice.parse(word, header), 0x41);
    assert.deepEqual([voice.stage, voice.cached], [0, 0]);
    assert.deepEqual(pending(voice).slice(-3), [
      [STORE + 0x11832220, 2, 2], [store(0), 2, 0], [STORE + COMMAND, 2, 0],
    ]);
    voice.query();
    assert.equal(voice.parse(voice.cached, null), null);
    assert.deepEqual(pending(voice), [[COMMAND, 2, 0], [STATE, 2, 0]]);
  }
  for (const word of [0x1100, 0x2164]) {
    assert.throws(() => new Voice().parse(word, null), TypeError);
  }
});

test("Voice stop replies use the new channel and only stage 2 is active on query", () => {
  for (const [start, header, stage, active, end, status] of [
    [0x1000, 0xffff, 2, 1, 3, 0x13], [0x2164, 0x5252, 4, 0, 0, 0x23],
  ]) {
    const voice = new Voice();
    assert.equal(voice.parse(start, header), null);
    assert.deepEqual([voice.stage, voice.query().at(-1)], [stage, active]);
    assert.equal(voice.parse(0x0300, null), status);
    assert.deepEqual([voice.channel, voice.stage, voice.query().at(-1)], [3, end, 0]);
  }
});

test("Voice service sends immediate replies in RX and TX, but only arms repeats for TX 0x20 and 0x40", () => {
  const voice = new Voice();
  for (const [status, tx, left, right] of [
    [null, true, 0, 0], [0x23, false, 0, 0], [0x44, false, 0, 0],
    [0x13, true, 0, 0], [0x34, true, 0, 0], [0x23, true, 4, 0], [0x4f, true, 4, 16], [null, true, 4, 16],
  ] as const) {
    const snapshot = voice.service(status, tx);
    assert.deepEqual(notificationState(snapshot), [0, left, 0, 0, 0, 0, right, 0, 0, 0]);
    const ports = status === null ? [] : [4, 3, 0, 0xc7, 4, 1, 4, 3, 0, status, 4, 1];
    assert.equal(snapshot[20], ports.length);
    assert.deepEqual(snapshot.subarray(21), Buffer.from(ports));
  }
});

test("voiceTrials matches Python's record boundaries and complete two-seed DVS report", () => {
  // tools/dsp_voice_model.py at 8d1cd6d2. Frame lengths are LE32 and not part of the raw report.
  assert.equal(rows.length, 1794);
  for (const [start, end, size, digest] of [
    [0, 1536, 200691, "62b4649cdfa2d49684c70008fcd8eff3a6d7dd4d4c73c9395871a8a9d3600fbe"],
    [1536, 1665, 149853, "a8c82afaf5b47ef6c9fdeb8471d7778d2b186711799fae1276411945a10a3931"],
    [1665, 1794, 154161, "fcf1495400d24ca42300147496808f84d95d3ee9ce96bcc9aa5eb6a886a5669e"],
  ] as const) {
    const group = rows.slice(start, end);
    assert.equal(group.reduce((total, row) => total + row.length, 0), size);
    assert.equal(framedRecordSha256(group), digest);
  }
  assert.equal(report.length, 1009410);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "d8358ed0d7d977eae74c5bcf542a247ab86f9c341bf56bb12593d466031980c7");
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkVoice(padded.subarray(1, -1)), { records: 3588 });
});

test("voiceTrials interleaves live service and repeats only after 101 blocks with TX enabled", () => {
  for (const [tx, first] of [1536, 1665].entries()) {
    const immediate = rows.slice(first + 1, first + 26).filter((r, i) => i % 2 === 0 && r[20] > 0);
    assert.deepEqual(immediate.map(replies), [0x10, 0x21, 0x41, 0x40, 0x13, 0x22].map(s => Buffer.of(0xc7, s)));
    const left = tx ? 3 : 0, right = tx ? 1 : 0, count = tx ? 100 : 0;
    const before = rows[first + 126], after = rows[first + 128];
    assert.deepEqual(notificationState(before), [0, left, count, 0, count, 0, right, 0, 0, 0]);
    assert.deepEqual(before.subarray(20), Buffer.of(0));
    assert.deepEqual(notificationState(after), [0, left, 0, 0, 0, 0, right, 0, 0, 0]);
    assert.equal(after[20], tx ? 24 : 0);
    assert.equal(after.length, tx ? 45 : 21);
    assert.deepEqual(replies(after), tx ? Buffer.of(0xc7, 0x22, 0xc7, 0x40) : Buffer.alloc(0));
    const repeat = accesses(rows[first + 127]);
    assert.deepEqual(repeat.filter(([address]) => address === 0x91832214 || address === 0x91832218),
      tx ? [[0x91832214, 2, 3], [0x91832218, 2, 1]] : []);
  }
});

test("checkVoiceReport restarts the trials for each seed and stops at the first mismatch", () => {
  let seeds = 0, yielded = 0;
  function* trials(): Generator<Buffer> {
    seeds++;
    for (const value of [1, 2]) {
      yielded++;
      yield Buffer.of(value);
    }
  }
  assert.throws(() => checkVoiceReport(Buffer.of(1, 2, 0, 2), "DVS", trials), {
    message: "unexpected DVS record 0 (seed=0x5a5a5a5a)",
  });
  assert.equal(seeds, 2);
  assert.equal(yielded, 3);
});

test("checkVoice identifies corrupted command, query, UART and repeat data in either seed", () => {
  for (const [seed, base] of [["0x0", 0], ["0x5a5a5a5a", 504705]] as const) {
    for (const [record, byte] of [[0, 0], [0, -1], [66, -9], [1674, -3], [1791, -1], [1792, -1], [1793, -4]]) {
      const start = rows.slice(0, record).reduce<number>((total, row) => total + row.length, base);
      const bad = Buffer.from(report);
      bad[start + byte + (byte < 0 ? rows[record].length : 0)] ^= 1;
      assert.throws(() => checkVoice(bad), { message: `unexpected DVS record ${record} (seed=${seed})` });
    }
  }
});

test("checkVoice rejects reordered records, missing seeds, truncation and trailing data", () => {
  for (const [bad, message] of [
    [Buffer.concat([rows[1], rows[0], ...rows.slice(2), ...rows]), "unexpected DVS record 0 (seed=0x0)"],
    [report.subarray(0, 504705), "unexpected DVS record 0 (seed=0x5a5a5a5a)"],
    [report.subarray(0, -1), "unexpected DVS record 1793 (seed=0x5a5a5a5a)"],
    [Buffer.concat([report, Buffer.of(0x78)]), "extra DVS records"],
  ] as const) {
    assert.throws(() => checkVoice(bad), { message });
  }
});
