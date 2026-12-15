import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkAudioOut, firstSlot, notify, outputs, secondSlot } from "../../tools/dsp/audio-output.ts";

const live = [...outputs(false)], dropped = [...outputs(true)];
const records = [...live, ...dropped, ...outputs(false), ...outputs(true)];
const report = Buffer.concat(records);

type Event = [address: number, width: number, ...data: number[]];
function events(record: Buffer): Event[] {
  const log: Event[] = [];
  for (let at = 0; at < record.length;) {
    const width = record[at + 4];
    assert.ok([1, 2, 4, 8].includes(width));
    const data = width === 8 ? [record.readUInt32LE(at + 5), record.readUInt32LE(at + 9)] :
      [record.readUIntLE(at + 5, width)];
    log.push([record.readUInt32LE(at), width, ...data]);
    at += width + 5;
  }
  return log;
}

test("outputs matches public Python record boundaries and the complete two-seed report", () => {
  // tools/dsp_output_model.py at 3c2981bb. Frame lengths are u32le, not part of the report.
  assert.equal(records.length, 432);
  for (const start of [0, 216]) {
    for (const [run, size, digest] of [
      [0, 155692, "22b3c6457b696db360fedbc82ab961c5cc8243983d5718d986c5e0ef68c3d403"],
      [108, 155626, "0f48a7940458179e95b5c62815c9a3b9cf9fa59a7cc157c31115788007b481f2"],
    ] as const) {
      const framed = createHash("sha256");
      let bytes = 0;
      for (const record of records.slice(start + run, start + run + 108)) {
        const length = Buffer.alloc(4);
        length.writeUInt32LE(record.length);
        framed.update(length).update(record);
        bytes += record.length;
      }
      assert.equal(bytes, size);
      assert.equal(framed.digest("hex"), digest);
    }
  }
  assert.equal(report.length, 622636);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "ac53f17606dce8d7803453c91e5ac9f7fd9b7f421a89a5a36369e32e49b8bc33");
});

test("secondSlot loads paired samples nine pairs ahead and truncates odd then even second words", () => {
  const trace: Buffer[] = [];
  secondSlot(trace, 0x11825ca0, Array(8).fill([-0.5, 0.5, -1, 1]).flat(), 0.5);
  const log = events(Buffer.concat(trace));
  assert.deepEqual(log.splice(0, 2), [[0x11835d54, 4, 0x11825ca0], [0x11835d74, 4, 0x3f000000]]);
  assert.equal(log.length, 48);
  for (let pair = 0; pair < 16; pair++) {
    const magnitude = pair % 2 ? 4194303 : 2097151;
    const positive = pair % 2 ? 0x3f800000 : 0x3f000000;
    const read = pair + 2 * Math.max(0, pair - 9);
    assert.deepEqual(log[read], [0x11826020 + pair * 8, 8, positive + 0x80000000, positive]);
    const store = 2 * pair + Math.min(16, pair + 10);
    assert.deepEqual(log.slice(store, store + 2), [
      [0x91825cac + 16 * pair, 4, magnitude], [0x91825ca4 + 16 * pair, 4, -magnitude >>> 0],
    ]);
  }
  // Frame 31: rounding only once after multiplying by both gain and scale gives 22338614.
  assert.deepEqual(events(live[1]).slice(48, 50), [[0x91825d9c, 4, 22338616], [0x91825d94, 4, 20942452]]);
});

test("firstSlot reads each staged pair bytewise and drains the staggered first-word stores", () => {
  const trace: Buffer[] = [];
  firstSlot(trace, 0x11825da0, 0x11827ca0, Array(16).fill([-0.5, 1]).flat(), 0, 1, -2);
  const log = events(Buffer.concat(trace)).slice(4);
  const expected: Event[] = [];
  const groups = [[], [], [], [], [], [], [1], [0, 3], [5, 2], [7, 4], [9, 6], [11, 8],
    [13, 10], [15, 12], [17, 14], [19, 16], [21, 18, 23, 20, 25, 22, 27, 24, 29, 26, 31, 28, 30]];
  for (const [pair, stores] of groups.entries()) {
    if (pair < 16) {
      for (const [i, byte] of [0, 0, 0, 0xbf, 0, 0, 0x80, 0x3f].entries()) {
        expected.push([0x11827ca0 + pair * 8 + i, 1, byte]);
      }
    }
    for (const i of stores) expected.push([0x91825da0 + 8 * i, 4, i % 2 ? 8388607 : -4194303 >>> 0]);
  }
  assert.deepEqual(log, expected);
});

test("firstSlot checks the key only in scope mode and sign-extends the keyed sample", () => {
  for (const scope of [0, 0x8000]) {
    for (const key of [0, 1]) {
      const trace: Buffer[] = [];
      firstSlot(trace, 0x11825da0, 0x11827ca0, Array(32).fill(-0.5), scope, key, -2);
      const log = events(Buffer.concat(trace));
      const keyed = scope && key;
      const header = [
        [0x91835ca4, 2, 0], [0x118329d2, 2, scope],
        ...(scope ? [[0x11832a26, 2, 0xfffe], [0x91835ca4, 2, 0xfffe], [0x11825c88, 2, key]] : []),
        [0x11835d54, 4, 0x11825da0], keyed ? [0x11835ca4, 2, 0xfffe] : [0x11835d6c, 4, 0x11827ca0],
      ];
      assert.deepEqual(log.splice(0, header.length), header);
      if (keyed) {
        assert.deepEqual(log, Array.from({ length: 8 }, (_, group) =>
          [0, 16, 8, 24].map(offset => [0x91825da0 + 32 * group + offset, 4, 0xfffffe00])).flat());
      } else {
        assert.deepEqual(log.filter(([a]) => a >= 0x80000000).sort(([a], [b]) => a - b),
          Array.from({ length: 32 }, (_, i) => [0x91825da0 + i * 8, 4, -4194303 >>> 0]));
      }
    }
  }
});

test("outputs hands off both banks and signals ready only on every twelfth block", () => {
  const blocks = live.filter((_, i) => ![0, 101, 103, 105].includes(i));
  assert.equal(blocks.length, 104);
  for (const [n, block] of blocks.entries()) {
    const log = events(block), index = n % 12, next = Math.floor(n / 12) % 2;
    const rx = [0x118264a0, 0x11826aa0], tx = [0x11827ca0, 0x118282a0];
    assert.deepEqual(log[0], [0x11835d54, 4, 0x11825ca0 + 256 * (n % 2)]);
    assert.deepEqual(log.filter(([a]) => a === 0x11835d6c),
      n % 8 >= 6 ? [] : [[0x11835d6c, 4, tx[next] + 128 * index]]);
    const handoff = log.slice(log.findIndex(([a]) => a === 0x11825c98), log.findIndex(([a]) => a === 0x11832210));
    assert.deepEqual(handoff, index < 11 ? [[0x11825c98, 2, index], [0x91825c98, 2, index + 1]] : [
      [0x11825c98, 2, 11], [0x11825c9a, 2, 1 - next], [0x91825c98, 2, 0], [0x91825c9a, 2, next],
      [0x91835d64, 4, rx[next]], [0x91835d70, 4, tx[next]],
      [0x91835d60, 4, rx[1 - next]], [0x91835d5c, 4, rx[1 - next]],
      [0x91835d68, 4, tx[1 - next]], [0x91835d6c, 4, tx[1 - next]], [0x91825c9c, 2, 1],
    ]);
  }
});

test("notify publishes only above 100, skips disabled sources and wraps before comparing", () => {
  for (const [request, count, result, trace] of [
    [0, 100, 100, [[2, 2, 0]]],
    [7, 99, 100, [[2, 2, 7], [4, 2, 99], [0x80000004, 2, 100], [4, 2, 100]]],
    [7, 100, 0, [[2, 2, 7], [4, 2, 100], [0x80000004, 2, 101], [4, 2, 101],
      [0x80000004, 2, 0], [2, 2, 7], [0x80000006, 2, 7]]],
    [7, 65535, 0, [[2, 2, 7], [4, 2, 65535], [0x80000004, 2, 0], [4, 2, 0]]],
  ] as const) {
    const data: Buffer[] = [];
    assert.equal(notify(data, 2, 4, 6, request, count), result);
    assert.deepEqual(events(Buffer.concat(data)), trace);
  }
  assert.deepEqual(events(live[106]).slice(-5), [
    [0x11832210, 2, 1], [0x11832212, 2, 65535], [0x91832212, 2, 0], [0x11832212, 2, 0], [0x1183221a, 2, 0],
  ]);
  assert.deepEqual(events(live[107]).slice(-5), [
    [0x11832210, 2, 0], [0x1183221a, 2, 1], [0x11832216, 2, 65535], [0x91832216, 2, 0], [0x11832216, 2, 0],
  ]);
});

test("outputs repeats the initial DVS replies unless TX drops and clears both sources", () => {
  assert.equal(live.length, 108);
  assert.equal(dropped.length, 108);
  assert.deepEqual(live.flatMap((record, i) => record.equals(dropped[i]) ? [] : [i]), [103, 104, 105]);
  for (const [i, count, length] of [[0, 0, 24], [101, 100, 0], [103, 0, 24], [105, 1, 0]]) {
    const state = Array.from({ length: 10 }, (_, field) => live[i].readUInt16LE(2 * field));
    assert.deepEqual(state, [0, 0x12, count, 0, count, 0, 0x13, 0, 0, 0]);
    assert.equal(live[i][20], length);
    assert.equal(live[i].length, 21 + length);
  }
  assert.deepEqual([...live[0].subarray(21)], [
    4, 3, 0, 0xc7, 4, 1, 4, 3, 0, 0x21, 4, 1, 4, 3, 0, 0xc7, 4, 1, 4, 3, 0, 0x42, 4, 1,
  ]);
  assert.deepEqual(live[103], live[0]);
  assert.deepEqual(events(live[102]).filter(([a]) => a === 0x91832214 || a === 0x91832218),
    [[0x91832214, 2, 0x12], [0x91832218, 2, 0x13]]);
  for (const i of [103, 105]) assert.deepEqual(dropped[i], Buffer.alloc(21));
  assert.deepEqual(events(dropped[104]).slice(-2), [[0x11832210, 2, 0], [0x1183221a, 2, 0]]);
});

test("checkAudioOut counts checked records in a bounded view and detects corruption in either seed", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkAudioOut(padded.subarray(1, -1)), { records: 432 });
  for (const [seed, start] of [[0, 0], [0x5a5a5a5a, 311318]]) {
    for (const [dropTx, run, offset] of [[false, live, start], [true, dropped, start + 155692]] as const) {
      for (const [i, position] of [[0, 0], [1, 44], [12, -64], [103, -3], [104, -1], [107, -1]]) {
        const at = run.slice(0, i).reduce((n, record) => n + record.length, offset);
        const bad = Buffer.from(report);
        bad[at + (position < 0 ? run[i].length + position : position)] ^= 1;
        assert.throws(() => checkAudioOut(bad), {
          message: `unexpected INT5 output record ${i} (seed=0x${seed.toString(16)}, drop_tx=${dropTx})`,
        });
      }
    }
  }
});

test("checkAudioOut rejects swapped blocks and runs, missing seeds, short records and trailing data", () => {
  const swapped = Buffer.concat([live[0], live[2], live[1], ...records.slice(3)]);
  assert.throws(() => checkAudioOut(swapped), /record 1 .*seed=0x0/);
  const reversed = Buffer.concat([...dropped, ...live, ...records.slice(216)]);
  assert.throws(() => checkAudioOut(reversed), /record 103 .*drop_tx=false/);
  assert.throws(() => checkAudioOut(report.subarray(0, 311318)), /record 0 .*seed=0x5a5a5a5a/);
  assert.throws(() => checkAudioOut(report.subarray(0, -1)), /record 107 .*drop_tx=true/);
  assert.throws(() => checkAudioOut(Buffer.concat([report, Buffer.of(0)])), /extra INT5 output records/);
});
