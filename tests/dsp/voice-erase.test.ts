import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkErase, eraseStep, eraseTrials } from "../../tools/dsp/voice-erase.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const FIRST = 0x60180000, STATE = 0x11833300, COMMAND = 0x1183209a, STORE = 0x80000000;
const records = [...eraseTrials()];
const oneSeed = Buffer.concat(records), report = Buffer.concat([oneSeed, oneSeed]);

type Event = [address: number, width: number, value: number];
function events(record: Buffer): Event[] {
  const log: Event[] = [];
  for (let offset = 0; offset < record.length;) {
    const width = record[offset + 4];
    assert.ok(width === 2 || width === 4);
    log.push([record.readUInt32LE(offset), width, record.readUIntLE(offset + 5, width)]);
    offset += 5 + width;
  }
  return log;
}

test("eraseStep issues the request in order, then waits without stores on nonready polls", () => {
  const address = FIRST + 0x10000;
  assert.deepEqual(events(eraseStep(FIRST, 1, 7, 0, null)), [
    [STATE + 24, 4, 0], [STATE + 12, 4, address],
    [0xe0000aaa, 2, 0xaa], [0xe0000555, 2, 0x55], [0xe0000aaa, 2, 0x80],
    [0xe0000aaa, 2, 0xaa], [0xe0000555, 2, 0x55], [STORE + address, 2, 0x30],
    [STORE + STATE + 24, 4, 1],
  ]);
  for (const sample of [0, 0xfffe]) {
    assert.deepEqual(events(eraseStep(FIRST, 1, 7, 0, sample)), [
      [STATE + 24, 4, 1], [STATE + 12, 4, address], [address, 2, sample],
    ]);
  }
});

test("eraseStep advances on ready before the inclusive limit and posts completion at it", () => {
  for (const [channel, limit, last] of [[0, 7, 0x601f0000], [15, 39, 0x603f0000]]) {
    const previous = last - 0x10000;
    assert.deepEqual(events(eraseStep(FIRST, limit - 1, limit, channel, 0xffff)), [
      [STATE + 24, 4, 1], [STATE + 12, 4, previous], [previous, 2, 0xffff],
      [STATE + 28, 4, limit], [STATE + 20, 4, limit - 1], [STATE + 12, 4, previous],
      [STORE + STATE + 20, 4, limit], [STORE + STATE + 12, 4, last], [STORE + STATE + 24, 4, 0],
    ]);
    assert.deepEqual(events(eraseStep(FIRST, limit, limit, channel, 0xffff)), [
      [STATE + 24, 4, 1], [STATE + 12, 4, last], [last, 2, 0xffff],
      [STATE + 28, 4, limit], [STATE + 20, 4, limit], [STATE + 10, 2, channel],
      [STORE + STATE + 16, 2, 0], [STORE + STATE, 2, 0], [0x9183221e, 2, channel + 1], [STORE + COMMAND, 2, 0],
    ]);
  }
});

test("eraseTrials keeps selector groups and emits one ordered notification in either TX state", () => {
  assert.equal(records.length, 1344);
  assert.deepEqual(records.slice(0, 672), records.slice(672));
  const silent = Buffer.alloc(21);
  let offset = 0;
  for (let raw = 0; raw < 16; raw++) {
    const channel = raw === 15 ? 15 : Math.min(raw, 4);
    const limit = raw === 15 ? 39 : 7, steps = (limit + 1) * 4;
    const base = raw === 15 ? FIRST : FIRST + 0x80000 * channel;
    const start = records[offset];
    assert.equal(start.at(-22), 0); // Operation 3 is not the active recording stage.
    assert.deepEqual(events(start.subarray(0, -22)).slice(-10), [
      [STATE + 8, 2, channel], [0x1181ea58 + 4 * channel, 4, base],
      [raw === 15 ? 0x1181ea90 : 0x1181ea78, 4, limit],
      [STORE + STATE + 10, 2, channel], [STORE + STATE + 20, 4, 0], [STORE + STATE + 24, 4, 0],
      [STORE + STATE + 12, 4, base], [STORE + STATE + 16, 2, 1], [STORE + STATE + 28, 4, limit],
      [STATE + 16, 2, 1],
    ]);
    for (const record of records.slice(offset, offset + steps)) {
      assert.deepEqual(record.subarray(-21), silent);
    }
    const done = records[offset + steps];
    assert.deepEqual(done.subarray(-33, -13), Buffer.alloc(20));
    assert.deepEqual([...done.subarray(-13)], [12, 4, 3, 0, 0xc7, 4, 1, 4, 3, 0, 0x30 | channel, 4, 1]);
    assert.deepEqual(records[offset + steps + 1], silent);
    offset += steps + 2;
  }
  assert.equal(offset, 672);
});

test("eraseTrials matches the Python record boundaries and complete two-seed report", () => {
  // tools/dsp_voice_model.py at af50d58c. The framed hash includes each u32le record length.
  assert.equal(oneSeed.length, 100524);
  assert.equal(framedRecordSha256(records), "e8c3aafc6a8f0e086ea34a2e49a8a80bce16573f2c9b6b65b2a2810f015ebe08");
  assert.equal(report.length, 201048);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "9c5ef4257f48c80807e94deebb9aef7245dce879826a23a4f6b47333f17e4726");
});

test("checkErase accepts a bounded view and rejects corruption, reordering and wrong lengths", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkErase(padded.subarray(1, -1)), { records: 2688 });
  for (const [offset, record, seed] of [[records[0].length + 4, 1, "0"], [report.length - 24, 1342, "5a5a5a5a"]] as const) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkErase(bad), { message: `unexpected DVS erase record ${record} (seed=0x${seed})` });
  }
  const swapped = Buffer.concat([records[0], records[2], records[1], ...records.slice(3), oneSeed]);
  assert.throws(() => checkErase(swapped), { message: "unexpected DVS erase record 1 (seed=0x0)" });
  assert.throws(() => checkErase(oneSeed), { message: "unexpected DVS erase record 0 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkErase(report.subarray(0, -1)), { message: "unexpected DVS erase record 1343 (seed=0x5a5a5a5a)" });
  assert.throws(() => checkErase(Buffer.concat([report, Buffer.of(0x78)])), { message: "extra DVS erase records" });
});
