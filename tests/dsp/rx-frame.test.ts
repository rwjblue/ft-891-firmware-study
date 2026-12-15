import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxFrames, frameTask, frameWindows } from "../../tools/dsp/rx-frame.ts";

const SEED = 0x5a5a5a5a, SP = 0x11835ce8, WORK = 0x118270a0;
const groups = [0, SEED].map(seed => [...frameWindows(seed)]);
const records = groups.flatMap(group => [...group, ...group].map(([, data]) => data));
const report = Buffer.concat(records);

// Decode the wire format independently. Only demod snapshots include A4 and B4;
// the scope return includes just A4 in addition to the link and stack pointer.
function events(data: Buffer): number[][] {
  const result = [];
  const noArgs = [0x11817380, 0x11817360, 0x1180e08c, 0x11804c88, 0x11804bf4, 0x1180af30, 0x11804b20];
  for (let at = 0; at < data.length;) {
    const address = data.readUInt32LE(at), width = data[at + 4];
    const event = [address, width];
    at += 5;
    if (width === 2) {
      event.push(data.readUInt16LE(at));
      at += 2;
    } else {
      assert.ok(width === 0 || width === 4 || width === 8);
      const size = width || (noArgs.includes(address) ? 8 : address === 0x11804ac4 ? 12 : 16);
      for (let i = 0; i < size; i += 4) event.push(data.readUInt32LE(at + i));
      at += size;
    }
    result.push(event);
  }
  return result;
}

test("frameWindows matches the former Python schedule's record boundaries and paired slot runs", () => {
  for (const group of groups) {
    assert.equal(group.length, 65);
    assert.equal(new Map(group).size, 65);
    assert.equal(group[0][0], "init");
    assert.deepEqual(events(group[0][1]), [[0x91835eca, 2, 1], [0x91835ec8, 2, 255]]);
    assert.equal(group[1][0], "cold");
    assert.deepEqual(events(group[1][1]).slice(-5, -1), [
      [0x11835ec8, 2, 255], [0x11835eca, 2, 1], [0x91835ec8, 2, 5], [0x91835eca, 2, 1],
    ]);
  }
  // Fingerprints from the standalone Python checker at c6631f04: LE32 length before each record, then the raw report.
  assert.equal(records.length, 260);
  const framed = createHash("sha256");
  for (const record of records) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
  }
  assert.equal(framed.digest("hex"), "c6860ea49e32c8343a87a0dfd8443f13782c16f40b6f6edef9dc73b86ad08851");
  assert.equal(report.length, 69304);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "34a5925b22641d698b30e134a7c5b4d890f3eafb007ff9b6279d9c032c997816");
});

test("no work restores the saved registers in reverse without acknowledging READY", () => {
  for (const seed of [0, SEED]) {
    const saved = [
      [0x11835d20, 4, 0x11835d28],
      [0x11835d18, 8, seed ? 0x5a5a5a62 : 0, seed ? 0x5a5a5a66 : 0],
      [0x11835d10, 8, seed ? 0x5a5a4a6a : 0, seed ? 0x5a5a4a6e : 0],
      [0x11835d08, 8, seed ? 0x5a5a5a6a : 0, seed ? 0x5a5a5a6e : 0],
      [0x11835d00, 8, seed ? 0x5a5a4a72 : 0, seed ? 0x5a5a4a76 : 0],
      [0x11835cf8, 8, seed ? 0x5a5a5a72 : 0, seed ? 0x5a5a5a76 : 0],
      [0x11835cf0, 8, seed ? 0x5a5a4a52 : 0, 0x11800000],
    ];
    assert.deepEqual(events(frameTask(seed, { ready: 0 })), [
      [0x11817380, 0, 0x11804a88, 0x11835d20],
      ...saved.map(([address, ...rest]) => [address + 0x80000000, ...rest]),
      [0x11825c9c, 2, 0], [0x11817360, 0, 0x11804cc4, SP], ...saved.toReversed(),
    ]);
    for (const ready of [1, 2, 0x8000]) {
      assert.deepEqual(events(frameTask(seed, { ready })).slice(8, 12), [
        [0x11825c9c, 2, ready], [0x81e26018, 4, 0x20000], [0x91825c9c, 2, 0], [0x1180e08c, 0, 0x11804ac4, SP],
      ]);
    }
  }
});

test("scope exits before TX, and only TX = key = 1 takes the keyed continuation", () => {
  assert.deepEqual(events(frameTask(0, { scope: 0x8000, tx: 1 })).slice(12), [
    [0x118329d2, 2, 0x8000], [0x11804ac4, 0, 0x11804ac4, SP, 0x8000], [0x11804c88, 0, 0x11804ac4, SP],
  ]);
  for (const [tx, key, pc, link] of [
    [1, 0, 0x1180af30, 0x11804b58], [1, 1, 0x11804bf4, 0x11804ac4],
    [0x8000, 1, 0x1180af30, 0x11804b58], [1, 2, 0x1180af30, 0x11804b58],
  ]) {
    assert.deepEqual(events(frameTask(0, { tx, key, filterTail: 1 })).slice(12), [
      [0x118329d2, 2, 0], [0x11804ac4, 0, 0x11804ac4, SP, 0],
      [0x11825c86, 2, tx], [0x11825c88, 2, key], [pc, 0, link, SP],
    ]);
  }
});

test("filter tail brackets the bank pointer and bypasses the demod entry and stack stores", () => {
  for (const [bank, source] of [[0, 0x118264a0], [1, 0x11826aa0]] as const) {
    for (const filterTail of [1, 0x8000]) {
      assert.deepEqual(events(frameTask(0, { bank, filterTail })).slice(14), [
        [0x11825c86, 2, 0], [0x11832a34, 2, filterTail], [0x11835d64, 4, source],
        [0x11832a34, 2, filterTail], [0x11804b20, 0, 0x11804ac4, SP],
      ]);
    }
    assert.deepEqual(events(frameTask(SEED, { bank })).slice(14, 20), [
      [0x11825c86, 2, 0], [0x11832a34, 2, 0], [0x11835d64, 4, source],
      [0x11813460, 0, 0x11804b16, SP, source, WORK], [0x91835ce8, 4, 0x20000],
      [0x91835ce0, 8, 0x01e26018, 0x11825c9c],
    ]);
  }
});

test("full-width mode changes OR into numeric dirty flags before the AM, FM or SSB decision", () => {
  for (const [mode, clean, init] of [
    [5, 0x1181562c, 0x11815600], [6, 0x11810270, 0x118101a0],
    [0, 0x11813636, 0x11815760], [1, 0x1181352e, 0x11815760], [2, 0x11813676, 0x11815760],
    [7, 0x1181356e, 0x11815760], [0x105, 0x118134ee, 0x11815760], [0xffff, 0x118134ee, 0x11815760],
  ]) {
    for (const [last, dirty, expected] of [
      [mode, 0, 0], [mode ^ 0x100, 0, 1], [mode, 2, 2], [mode ^ 1, 0x8000, 0x8001], [mode ^ 1, 2, 3],
    ]) {
      const trace = events(frameTask(0, { mode, last, dirty }));
      assert.deepEqual(trace.slice(20, -1), [
        [0x1183206e, 2, mode], [0x11835ec8, 2, last], [0x11835eca, 2, dirty],
        [0x91835ec8, 2, mode], [0x91835eca, 2, expected],
      ]);
      assert.equal(trace.at(-1)![0], expected ? init : clean);
      if (mode === 5 || mode === 6) {
        const link = mode === 5 ? (expected ? 0x118135f0 : 0x118135f8) : (expected ? 0x118135ac : 0x118135b4);
        assert.deepEqual(trace.at(-1), [expected ? init : clean, 0, link, 0x11835cd8, 0x118264a0, WORK]);
      }
    }
  }
});

test("SSB setup takes the side in A4; skipping it keeps the source and caller link", () => {
  for (const [modes, resume, side] of [
    [[0, 3, 4], 0x11813636, 1], [[1, 8, 9], 0x1181352e, 0], [[2], 0x11813676, 0],
    [[7], 0x1181356e, 1], [[10, 0x105, 0xffff], 0x118134ee, 0],
  ] as const) {
    for (const mode of modes) {
      assert.deepEqual(events(frameTask(0, { mode, last: mode })).at(-1),
        [resume, 0, 0x11804b16, 0x11835cd8, 0x118264a0, WORK]);
      assert.deepEqual(events(frameTask(0, { mode, last: mode, dirty: 2 })).at(-1),
        [0x11815760, 0, resume, 0x11835cd8, side, WORK]);
    }
  }
});

test("checkRxFrames accepts a bounded view and rejects changed widths, links, dirty flags and slot accesses", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkRxFrames(padded.subarray(1, -1));
  const ack = Buffer.of(0x9c, 0x5c, 0x82, 0x91, 2, 0, 0);
  const badCold = /unexpected RX frame: seed=0x0 slot 0x52=0x32 cold/;
  const at = report.indexOf(ack);
  assert.ok(at > 0);
  for (const replacement of [
    Buffer.of(0x9c, 0x5c, 0x82, 0x91, 1, 0, 0), Buffer.alloc(0),
    Buffer.concat([ack, Buffer.of(0xb0, 0x20, 0x83, 0x11, 1, 0x32)]),
    Buffer.concat([ack, Buffer.of(0xb1, 0x20, 0x83, 0x11, 1, 0)]),
    Buffer.concat([ack, Buffer.of(0xaf, 0x20, 0x83, 0x91, 2, 0, 0)]),
  ]) {
    const bad = Buffer.concat([report.subarray(0, at), replacement, report.subarray(at + ack.length)]);
    assert.throws(() => checkRxFrames(bad), badCold);
  }
  const link = report.indexOf(Buffer.of(0x16, 0x4b, 0x80, 0x11));
  assert.ok(link > at);
  const bad = Buffer.from(report);
  bad.writeUInt32LE(0x11804b10, link);
  assert.throws(() => checkRxFrames(bad), badCold);
  const dirty = report.indexOf(Buffer.of(0xca, 0x5e, 0x83, 0x91, 2, 1, 0x80));
  assert.ok(dirty > link);
  const cleared = Buffer.from(report);
  cleared.writeUInt16LE(1, dirty + 5);
  assert.throws(() => checkRxFrames(cleared), /mode=0 last=1 dirty=32768/);
});

test("checkRxFrames rejects reordered accesses and records, missing slot runs, truncation and extra bytes", () => {
  const reversed = Buffer.concat([report.subarray(7, 14), report.subarray(0, 7), report.subarray(14)]);
  assert.throws(() => checkRxFrames(reversed), /unexpected RX frame: .* init/);
  const swapped = records.with(68, records[69]).with(69, records[68]);
  assert.throws(() => checkRxFrames(Buffer.concat(swapped)), /seed=0x0 slot 0x52=0xab57 ready=1/);
  assert.throws(() => checkRxFrames(report.subarray(17326)), /seed=0x0 slot 0x52=0xab57 cold/);
  const last = /seed=0x5a5a5a5a slot 0x52=0xab57 mode=65535 last=65534 dirty=32768/;
  const bad = Buffer.from(report);
  bad[bad.length - 1] ^= 1;
  assert.throws(() => checkRxFrames(bad), last);
  assert.throws(() => checkRxFrames(report.subarray(0, -1)), last);
  assert.throws(() => checkRxFrames(Buffer.concat([report, Buffer.of(0)])), /extra RX frame accesses/);
});
