import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRxScopeGain, rxScopeGainRecords } from "../../tools/dsp/rx-scope-gain.ts";

const rows = [...rxScopeGainRecords()].map(row => row.data);
const report = Buffer.concat(rows);
const cached = 0x118329d0, sample = 0x11832a26;
const args = new Map([[0x118171c0, 12], [0x11811aa8, 28], [0x11814cc0, 8], [0x1180e428, 4], [0x118154a0, 8]]);

function events(row: Buffer) {
  const result: { at: number; size: number; value: Buffer; offset: number }[] = [];
  const end = row.readUInt32LE() + 4;
  for (let p = 4; p < end;) {
    const at = row.readUInt32LE(p), size = row[p + 4], offset = p + 5;
    p = offset + (size || args.get(at)!);
    assert.ok(p <= end);
    result.push({ at, size, value: row.subarray(offset, p), offset });
  }
  return result;
}

function snapshot(row: Buffer) { return row.subarray(row.readUInt32LE() + 8); }
function stateHalf(row: Buffer, address: number) { return snapshot(row).readUInt16LE(address - cached + 4); }
function writes(row: Buffer, address: number) { return events(row).filter(event => event.at === address + 0x80000000); }

function oneBoundary(row: Buffer, at: number): Buffer {
  const calls = events(row).filter(event => event.at === at);
  assert.equal(calls.length, 1);
  return calls[0].value;
}

test("scope gain uses the full cache key and separates the command masks and signed low byte", () => {
  assert.equal(report.length, 14991);
  assert.deepEqual(checkRxScopeGain(report), { calls: 24, updates: 12, activeCalls: 14, sections: 65 });
  for (const [seed, on, signedOn, sections] of [[0, 0x1000, 0x8080, 4], [1, 0x107f, 0x8f81, 5]]) {
    const sequence = rows.slice(seed * 12, seed * 12 + 12);
    assert.deepEqual(sequence.map(row => stateHalf(row, cached)),
      [0, 0xff, 0xff, on, on, 0x1100, 0x1100, signedOn, 0, 0, 0x1100, 0x1100]);
    assert.deepEqual(sequence.map(row => row.readUInt32LE(row.readUInt32LE() + 4)), [0, 0, 0, 1, 1, 1, 1, 1, 0, 0, 1, 1]);
    assert.equal(stateHalf(sequence[7], cached + 2), 0x8000);
    assert.equal(stateHalf(sequence[7], cached + 4), seed ? 0xf00 : 0);
    assert.equal(events(sequence[7]).filter(e => e.at === 0x11811aa8).length, sections);
    assert.equal(oneBoundary(sequence[3], 0x118171c0).readDoubleLE(4), seed ? 6.349999904632568 : 0);
    assert.equal(oneBoundary(sequence[7], 0x118171c0).readDoubleLE(4), seed ? -6.349999904632568 : -6.400000095367432);
    assert.equal(snapshot(sequence[3]).readUInt32LE(96), seed ? 0xbfa00000 : 0x3f400001);
    // 0x1000/0x107f -> 0x1100 both leave the active flag at 0x1000, but rebuild and switch banks.
    assert.equal(stateHalf(sequence[5], cached + 2), 0x1000);
    assert.equal(events(sequence[5]).filter(e => e.at === 0x11811aa8).length, 5);
    assert.deepEqual(writes(sequence[5], 0x11832a34).map(e => e.value.readUInt16LE()), [23]);
    const clear = events(sequence[3]).filter(e => e.at >= 0x918329e0 && e.at < 0x91832a10);
    assert.deepEqual(clear.map(({ at, size, value }) => [at - 0x918329e0, size, value[0]]),
      Array.from({ length: 48 }, (_, i) => [i, 1, 0]));
    assert.deepEqual(events(sequence[2]).map(e => e.at), [0x118320ec, cached, cached + 2]);
    assert.equal(writes(sequence[4], 0x11832a34).length, 0);
    assert.equal(writes(sequence[4], 0x11832a2c).length, 0);
    assert.equal(stateHalf(sequence[8], sample), stateHalf(sequence[7], sample));
    assert.equal(writes(sequence[8], sample).length, 0);
  }
});

test("scope gain reduces supplied blocks, clips before correction, and encodes a signed truncated level", () => {
  // Active trials: interior, upper clip, lower clip, interior, negative
  // correction, a 261-level wrap and a 317-level wrap.
  const active = [3, 4, 5, 6, 7, 10, 11];
  const outputs = [
    [0x7efd, 0x20fd, 0x7ffd, 0xe9fd, 0x81fd, 0x7afd, 0x42fd],
    [0x81fd, 0x1dfd, 0x7ffd, 0xe9fd, 0x81fd, 0x7afd, 0x42fd],
  ];
  for (let seed = 0; seed < 2; seed++) {
    const sequence = rows.slice(seed * 12, seed * 12 + 12);
    assert.deepEqual(active.map(i => stateHalf(sequence[i], sample)), outputs[seed]);
    assert.deepEqual(active.map(i => oneBoundary(sequence[i], 0x11814cc0).readFloatLE(4)), [6.25, .0625, 0, 6.25, .0625, 1, .0625]);
    assert.deepEqual(active.map(i => oneBoundary(sequence[i], 0x1180e428).readFloatLE()), [2.5, .25, 0, 2.5, .25, 1, .25]);
    assert.deepEqual(writes(sequence[4], 0x11832a20).map(e => e.value.readFloatLE()), [150.5, 127]);
    assert.deepEqual(writes(sequence[5], 0x11832a20).map(e => e.value.readFloatLE()), [-24.5, 0]);
    assert.equal(oneBoundary(sequence[5], 0x118154a0).readFloatLE(4), 0);
    const blockReads = events(sequence[10]).filter(e => e.size === 8);
    assert.deepEqual(blockReads.map(e => e.at - 0x11835b68), Array.from({ length: 8 }, (_, i) => [16 * i + 8, 16 * i]).flat());
    assert.deepEqual(blockReads.slice(0, 2).map(e => [e.value.readFloatLE(), e.value.readFloatLE(4)]),
      [[2 ** -11, 2 ** -11], [2, 2 ** -11]]);
  }
});

test("scope gain rejects corrupted boundaries, reordered accesses and records, and incomplete or extra data", () => {
  const firstActive = rows[0].length + rows[1].length + rows[2].length;
  const third = events(rows[3]);
  const locations = [
    0, // event-length prefix
    third.find(e => e.at === 0x118171c0)!.offset + 4,
    third.find(e => e.at === 0x11811aa8)!.offset + 24,
    third.find(e => e.size === 8)!.offset,
    third.find(e => e.at === 0x91832a26)!.offset,
    rows[3].length - 1, // trailing state guard
  ];
  for (const i of locations) {
    const altered = Buffer.from(report);
    altered[firstActive + i] ^= 1;
    assert.throws(() => checkRxScopeGain(altered), /call 3 mismatch/);
  }
  const reorderedAccesses = Buffer.concat([report.subarray(0, 4), report.subarray(11, 18), report.subarray(4, 11), report.subarray(18)]);
  assert.throws(() => checkRxScopeGain(reorderedAccesses), /call 0 mismatch/);
  assert.throws(() => checkRxScopeGain(Buffer.concat([rows[1], rows[0], ...rows.slice(2)])), /call 0 mismatch/);
  assert.throws(() => checkRxScopeGain(report.subarray(0, -1)), /call 23 mismatch/);
  assert.throws(() => checkRxScopeGain(Buffer.concat([report, Buffer.of(0)])), /trailing RX scope gain/);
});
