import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkCodec, codecTrial } from "../../tools/dsp/codec.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const seeds = [0, 0x5a5a5a5a, 0xffffffff];
const trials = seeds.map(codecTrial);
const report = Buffer.concat(trials);
// Tags as serialized, including the write bit.
const dir01 = 0x81e26010, set = 0x81e26018, clear = 0x81e2601c;
const clock = 0x20, data = 0x40, select = 0x80, reset = 0x2000;
const spins = 0x11835ed8, table = 0x1181eb04;

test("codec trial lengths, order and hashes match the former Python model", () => {
  assert.deepEqual(trials.map(record => record.length), [320_840, 320_840, 320_840]);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "fe0240f9044d51f659e7f43f131da915a957691e35cc917fa36dab7da77a4f39");
  assert.equal(framedRecordSha256(trials), "5f166d99f0b34a13f26203d892361fd245338b04006f415809d2ac3c3abf1df5");
});

function timedAccesses(raw: Buffer, seed: number) {
  const events: [ticks: number, tag: number, value: number][] = [];
  let ticks = 0;
  for (let offset = 0; offset < raw.length; offset += 8) {
    const tag = raw.readUInt32LE(offset), value = raw.readUInt32LE(offset + 4);
    if (tag !== spins) {
      events.push([ticks, tag, value]);
      continue;
    }
    assert.equal(value, (seed + ticks) >>> 0);
    offset += 8;
    ticks++;
    assert.equal(raw.readUInt32LE(offset), 0x91835ed8);
    assert.equal(raw.readUInt32LE(offset + 4), (seed + ticks) >>> 0);
  }
  assert.equal(ticks, 19_780);
  return events;
}

test("CS4270 pin mux and direction preserve unrelated bits before reset", () => {
  const mux = [0x01c14120, 0x01c14124, 0x01c14128, 0x01c1413c, 0x01c14160, 0x01c14164, 0x01c14130];
  const settings = [
    [0x08080880, 0x00000888, 0x00004000, 0x10000000, 0x88888800, 0x00000088, 0x88888844],
    [0x5858588a, 0x5a5a5888, 0x5a5a4a5a, 0x1a5a5a5a, 0x8888885a, 0x5a5a5a88, 0x88888844],
    [0xf8f8f88f, 0xfffff888, 0xffff4fff, 0x1fffffff, 0x888888ff, 0xffffff88, 0x88888844],
  ];
  for (const [i, raw] of trials.entries()) {
    const events = timedAccesses(raw, seeds[i]);
    for (const [j, address] of mux.entries()) {
      assert.deepEqual(events[2 * j], [0, address, seeds[i]]);
      assert.deepEqual(events[2 * j + 1], [0, address + 0x80000000, settings[i][j]]);
    }
    const outputs = [0, 0x505a5a5a, 0xf0ffffff][i];
    const inputs = [0xf0000000, 0xf05a5a5a, 0xf0ffffff][i];
    assert.deepEqual(events.slice(14, 20), [
      [0, dir01, 0x10004a00], [0, 0x01e26088, seeds[i]], [0, 0x81e26088, outputs],
      [0, 0x01e26088, outputs], [0, 0x81e26088, inputs], [0, set, reset],
    ]);
    assert.equal(events[14][2] & (clock | data | select | reset), 0);
  }
});

test("CS4270 samples 24 bits at clock rises inside each timed select interval", () => {
  const controls = [0x9e0200, 0x9e0312, 0x9e0400, 0x9e0500, 0x9e0600, 0x9e0700, 0x9e0800];
  const highBytes = [0xa5010203, 0x4a020406, 0xef030609, 0x9404080c, 0x39050a0f, 0xde060c12, 0x83070e15];
  for (const [i, raw] of trials.entries()) {
    const events = timedAccesses(raw, seeds[i]).slice(19);
    assert.equal(events.filter(([, tag]) => tag === set || tag === clear).length, 519);
    assert.deepEqual(events[0], [0, set, reset]);
    let next = 1;
    for (const [frame, word] of (i === 2 ? highBytes : controls).entries()) {
      const start = 460 + 2760 * frame;
      assert.deepEqual(events[next++], [start, clear, select]);
      assert.deepEqual(events[next++], [start + 46, table + 4 * (frame + 1), word]);
      let sampled = 0;
      for (let bit = 0; bit < 24; bit++) {
        const rise = start + 92 * (bit + 1);
        const [ticks, tag, pin] = events[next++];
        assert.equal(ticks, rise - 46);
        assert.equal(pin, data);
        assert.ok(tag === set || tag === clear);
        assert.deepEqual(events[next++], [rise, set, clock]);
        sampled = 2 * sampled + Number(tag === set);
        assert.deepEqual(events[next++], [rise + 46, clear, clock]);
      }
      assert.equal(sampled, word & 0xffffff);
      assert.deepEqual(events[next++], [start + 2300, set, select]);
    }
    assert.equal(next, events.length);
  }
});

function findAccess(tag: number, value?: number): number {
  for (let offset = 0; offset < report.length; offset += 8) {
    if (report.readUInt32LE(offset) === tag && (value === undefined || report.readUInt32LE(offset + 4) === value)) {
      return offset;
    }
  }
  assert.fail(`missing access ${tag.toString(16)}`);
}

test("checkCodec rejects corrupted direction, counter, table, GPIO and access tags", () => {
  assert.equal(report.length, 962_520);
  checkCodec(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkCodec(padded.subarray(1, -1));
  for (const offset of [
    findAccess(dir01), findAccess(0x91835ed8, 46), findAccess(spins, 46), findAccess(table + 8),
    findAccess(set, clock), findAccess(clear, data), findAccess(set, select),
  ]) {
    for (const byte of [3, 4]) {
      const bad = Uint8Array.from(report);
      bad[offset + byte] ^= byte === 3 ? 0x80 : 1;
      assert.throws(() => checkCodec(bad), /CS4270.*seed 0\)/);
    }
  }
  const last = report.length - trials[2].length;
  for (const byte of [last + findAccess(0x91835ed8) + 4, last + findAccess(table + 4) + 7, report.length - 1]) {
    const bad = Buffer.from(report);
    bad[byte] ^= 0x80;
    assert.throws(() => checkCodec(bad), /CS4270.*seed 4294967295/);
  }
});

test("checkCodec rejects reordered edges and trials, truncation and extra data", () => {
  const rise = findAccess(set, clock), fall = findAccess(clear, clock);
  const swapped = Buffer.from(report);
  swapped.set(report.subarray(rise, rise + 8), fall);
  swapped.set(report.subarray(fall, fall + 8), rise);
  assert.throws(() => checkCodec(swapped), /CS4270/);
  assert.throws(() => checkCodec(Buffer.concat([trials[0], trials[2], trials[1]])), /CS4270.*seed 1515870810/);
  assert.throws(() => checkCodec(report.subarray(0, -1)), /CS4270.*seed 4294967295/);
  assert.throws(() => checkCodec(Buffer.concat([report, Buffer.of(0)])), /trailing CS4270/);
});

test("checkCodec rejects a fully byte-reversed report", () => {
  assert.throws(() => checkCodec(Buffer.from(report).reverse()), /CS4270.*seed 0\)/);
});
