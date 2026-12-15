import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRecordings, Recording, recordingTrials } from "../../tools/dsp/voice-recording.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const STORE = 0x80000000, FIRST = 0x60180000, STATE = 0x11833300;
const SAMPLES = 0x11825ea0, BUFFER = 0x11833328;

type Access = [address: number, width: number, data: number];

function accesses(record: Buffer): Access[] {
  const log: Access[] = [];
  for (let at = 0; at < record.length;) {
    const width = record.readUInt8(at + 4);
    assert.ok(width === 2 || width === 4);
    log.push([record.readUInt32LE(at), width, record.readUIntLE(at + 5, width)]);
    at += 5 + width;
  }
  return log;
}

test("Recording.append replaces the marker in every lane and writes only full groups", () => {
  const recording = new Recording(2);
  const group: number[] = [];
  const base = 0x60280000, flash = STORE + base, cs2Stores = 0xe0000000;
  let log: Access[] = [];
  for (let i = 0; i < 4; i++) {
    const block = [-32768, 0, 32767, i + 20];
    block[i] = -1;
    group.push(...block.map(sample => sample === -1 ? 0xfffe : sample & 0xffff));
    const [events, status] = recording.append(block);
    assert.equal(status, null);
    log = accesses(events);
    assert.deepEqual(log.filter(([a]) => a >= SAMPLES && a < SAMPLES + 8),
      block.map((sample, lane) => [SAMPLES + 2 * lane, 2, sample & 0xffff]));
    const pos = 4 * i + i;
    assert.deepEqual(log.slice(4 * i, 4 * i + 4), [
      [SAMPLES + 2 * i, 2, 0xffff], [STATE + 32, 4, pos],
      [STORE + BUFFER + 2 * pos, 2, 0xfffe], [STORE + STATE + 32, 4, pos + 1],
    ]);
    if (i < 3) {
      assert.equal(recording.address, base);
      assert.equal(recording.groups, 0);
      assert.ok(log.every(([a]) => a < cs2Stores));
    }
  }
  assert.equal(recording.address, base + 32);
  assert.equal(recording.groups, 1);
  assert.deepEqual(recording.samples, []);
  assert.deepEqual(log.filter(([a]) => a >= cs2Stores), [
    [0xe0000aaa, 2, 0xaa], [0xe0000555, 2, 0x55],
    [flash, 2, 0x25], [flash, 2, 15],
    ...group.map((sample, i) => [flash + 2 * i, 2, sample]), [flash, 2, 0x29],
  ]);
});

test("Recording.append accepts the caller's sample address without moving the staging buffer", () => {
  const recording = new Recording(15);
  const source = 0x11835b60;
  assert.equal(recording.address, FIRST);
  for (const block of [[1, 2, 3], [1, 2, 3, 4, 5]]) {
    assert.throws(() => recording.append(block, source), /expected four DVS samples/);
    assert.deepEqual(recording.samples, []);
  }
  const [events, status] = recording.append([0, 1, -1, -32768], source);
  assert.equal(status, null);
  const log = accesses(events);
  assert.deepEqual(log.filter(([a]) => a >= source && a < source + 8), [
    [source, 2, 0], [source + 2, 2, 1], [source + 4, 2, 0xffff], [source + 6, 2, 0x8000],
  ]);
  assert.deepEqual(log.filter(([a]) => a >= STORE + BUFFER && a < STORE + BUFFER + 8), [
    [STORE + BUFFER, 2, 0], [STORE + BUFFER + 2, 2, 1],
    [STORE + BUFFER + 4, 2, 0xfffe], [STORE + BUFFER + 6, 2, 0x8000],
  ]);
});

test("Recording.flush always transfers a padded group and leaves both counts unchanged", () => {
  for (let blocks = 0; blocks <= 4; blocks++) {
    const recording = new Recording(0);
    for (let i = 0; i < blocks; i++) recording.append([-1, -2, 0, 1]);
    const dest = FIRST + (blocks === 4 ? 32 : 0);
    assert.equal(recording.address, dest);
    const log = accesses(recording.flush());
    const pending = Array.from({ length: blocks % 4 }, () => [-2, -2, 0, 1]).flat();
    const used = pending.length;
    assert.deepEqual(recording.samples, pending);
    assert.equal(recording.groups, blocks === 4 ? 1 : 0);
    assert.equal(recording.address, dest + 32);
    assert.deepEqual(log[0], [STATE + 32, 2, used]);
    assert.deepEqual(log.slice(1, 17 - used),
      Array.from({ length: 16 - used }, (_, i) => [STORE + BUFFER + 2 * (used + i), 2, 0xffff]));
    assert.deepEqual(log.filter(([a]) => a >= STORE + dest).slice(2, -1).map(([, , v]) => v),
      [...pending.map(sample => sample & 0xffff), ...Array(16 - used).fill(0xffff)]);
    assert.deepEqual(log.slice(-2), [[STORE + STATE + 16, 2, 0], [STORE + STATE + 12, 4, dest + 32]]);
    assert.ok(log.every(([a]) => a !== STORE + STATE + 32 && a !== STORE + STATE + 36));
  }
});

test("Recording.append posts a stop at or above 15000 only after transferring a full group", () => {
  for (const [prior, blocks] of [[14_998, 8], [14_999, 4], [15_000, 4]]) {
    const recording = new Recording(4, prior);
    let log: Access[] = [];
    for (let i = 0; i < blocks; i++) {
      const [events, status] = recording.append([0, 1, 2, 3]);
      assert.equal(status, i === blocks - 1 ? 0x14 : null);
      log = accesses(events);
      if (i < blocks - 1) assert.ok(log.every(([a]) => a !== 0x9183221c));
    }
    assert.equal(recording.groups, prior + blocks / 4);
    assert.deepEqual(log.slice(-3), [[STATE + 8, 2, 4], [STORE + STATE + 16, 2, 3], [0x9183221c, 2, 5]]);
  }
});

const records = [...recordingTrials()];
const report = Buffer.concat([...records, ...records]);

test("recordingTrials matches the public Python report sizes, bytes and record boundaries", () => {
  // tools/dsp_voice_model.py at 8d1cd6d2, not stock probe output.
  assert.equal(records.length, 680);
  assert.equal(report.length, 392_256);
  const sizes = new Map<number, number>();
  for (const { length } of records) sizes.set(length, (sizes.get(length) ?? 0) + 1);
  assert.deepEqual([...sizes].sort(([a], [b]) => a - b), [
    [141, 72], [158, 336], [274, 96], [511, 16], [539, 16], [567, 16], [595, 48], [642, 56], [675, 24],
  ]);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "e058936ccb0efe90da79176885a0db6ff34edf2f0a06741945e72d2101b86dfd");
  assert.equal(framedRecordSha256([...records, ...records]),
    "b13b1b3226756f082f7b34ded5a58770e0f3e02263c4b91fb74210f0511350de");
});

test("recordingTrials replies use the explicit or automatic stop channel before a silent flush", () => {
  assert.deepEqual(records.slice(0, 340), records.slice(340));
  for (const [i, channel] of [0, 2, 4, 15].entries()) {
    const rows = records.slice(i * 85, (i + 1) * 85);
    const explicit = [1, 5, 10, 16, 23, 31, 40, 50, 61];
    const automatic = [71, 77, 83];
    for (const [index, row] of rows.entries()) {
      if (!explicit.includes(index) && !automatic.includes(index)) {
        assert.deepEqual(row.subarray(-21), Buffer.alloc(21));
      } else {
        const status = explicit.includes(index) ? 0x13 : 0x10 | channel;
        assert.deepEqual(row.subarray(-33), Buffer.concat([
          Buffer.alloc(20), Buffer.of(12, 4, 3, 0, 0xc7, 4, 1, 4, 3, 0, status, 4, 1),
        ]));
        assert.deepEqual(rows[index + 1].subarray(-21), Buffer.alloc(21));
      }
    }
  }
});

test("checkRecordings rejects historical corruptions, reordered records, truncation and trailing bytes", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkRecordings(padded.subarray(1, -1)), { records: 1360 });

  for (const [position, record, seed] of [[419, 2, "0"], [report.length - 27, 679, "5a5a5a5a"]] as const) {
    const corrupted = Buffer.from(report);
    corrupted[position] ^= 1;
    assert.throws(() => checkRecordings(corrupted), {
      message: `unexpected DVS recording record ${record} (seed=0x${seed})`,
    });
  }
  const swapped = [...records];
  [swapped[8], swapped[9]] = [swapped[9], swapped[8]];
  assert.throws(() => checkRecordings(Buffer.concat([...swapped, ...records])),
    { message: "unexpected DVS recording record 8 (seed=0x0)" });
  assert.throws(() => checkRecordings(report.subarray(0, 196_128)),
    { message: "unexpected DVS recording record 0 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkRecordings(report.subarray(0, -1)),
    { message: "unexpected DVS recording record 679 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkRecordings(Buffer.concat([report, Buffer.of(0)])), { message: "extra DVS recording records" });
});
