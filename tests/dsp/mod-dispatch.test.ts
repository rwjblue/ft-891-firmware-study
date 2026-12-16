import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkDispatch, dispatchTrials, modDispatch } from "../../tools/dsp/mod-dispatch.ts";

const SEED = 0x5a5a5a5a;
const records = [...dispatchTrials()].map(trial => modDispatch(...trial));
const report = Buffer.concat(records);

// Decode paired saves as two little-endian words and calls as five register snapshots.
function events(seed: number, previous: number, mode: number, dirty: number): number[][] {
  const bytes = modDispatch(seed, previous, mode, dirty);
  const result = [];
  for (let at = 0; at < bytes.length;) {
    const width = bytes[at + 4];
    const event = [bytes.readUInt32LE(at), width];
    at += 5;
    if (width === 2) event.push(bytes.readUInt16LE(at));
    else {
      assert.ok(width === 0 || width === 4 || width === 8);
      for (let i = 0; i < (width || 20); i += 4) event.push(bytes.readUInt32LE(at + i));
    }
    at += width || 20;
    result.push(event);
  }
  return result;
}

test("dispatchTrials matches the public Python record boundaries and combined report", () => {
  // tools/dsp_mod_model.py at 7e95ff7e: length-prefixed mod_dispatch records, then raw check_dispatch input.
  assert.equal(records.length, 1568);
  const framed = createHash("sha256");
  for (const record of records) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
  }
  assert.equal(framed.digest("hex"), "0e1d8a04b7848ce6608a2456d1ce3c90f0121b45f5221ffae7142f3902b5d905");
  assert.equal(report.length, 347252);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "d1c9312ad221423e60d6b3aaa2783dc887dcf87e6f0cbe74f9bc433d5cb8d216");
});

test("modDispatch saves seeded registers, ORs mode changes into dirty and clears before reverse restore", () => {
  for (const seed of [0, SEED]) {
    for (const [previous, mode, dirty, refresh] of [
      [6, 6, 0, 0], [6, 6, 2, 2], [5, 6, 0x8000, 0x8001], [5, 0x105, 2, 3],
      [0x105, 5, 0, 1], [0x8000, 0, 1, 1], [0xffff, 0xffff, 0x8000, 0x8000],
    ]) {
      const trace = events(seed, previous, mode, dirty);
      assert.deepEqual(trace.slice(0, 8), [
        [0x91835d20, 4, seed ? 0x5a5a5a76 : 0],
        [0x91835d18, 8, seed ? 0x5a5a4a72 : 0, seed ? 0x5a5a4a76 : 0],
        [0x91835d10, 4, seed ? 0x5a5a5a72 : 0],
        [0x11835ece, 2, previous], [0x118320ae, 2, mode], [0x11835ecc, 2, dirty],
        [0x91835ece, 2, mode], [0x91835ecc, 2, refresh],
      ]);
      assert.equal(trace.filter(([, width]) => width === 0).length, refresh ? 2 : 1);
      assert.deepEqual(trace.slice(-4), [
        [0x91835ecc, 2, 0], [0x11835d10, 4, seed ? 0x5a5a5a72 : 0],
        [0x11835d18, 8, seed ? 0x5a5a4a72 : 0, seed ? 0x5a5a4a76 : 0],
        [0x11835d20, 4, seed ? 0x5a5a5a76 : 0],
      ]);
    }
  }
});

test("CW routes the output through A4 and leaves the setup frequency in B4 only on refresh", () => {
  for (const [seed, shift, scratch] of [[0, 0, 0x46bb8000], [SEED, 70, 0x46b60800]]) {
    for (const mode of [2, 3, 7, 8]) {
      assert.deepEqual(events(seed, 10, mode, 0).slice(8, -4), [
        [0x11816400, 0, 0x1000, 0x2000, 0x3000, 0x11815c2c, 0x11835d08],
        [0x118320be, 2, shift], [0x91835e8c, 4, 0], [0x91835e80, 2, shift],
        [0x91835e84, 4, seed ? 0x442f0000 : 0], [0x91835e88, 4, seed ? 0x3fc33297 : 0x3fc90fdb],
        [0x11816470, 0, 0x3000, scratch, 0x3000, 0x11815c32, 0x11835d08],
      ]);
      assert.deepEqual(events(seed, mode, mode, 0).slice(8, -4), [
        [0x11816470, 0, 0x3000, 0x2000, 0x3000, 0x11815c32, 0x11835d08],
      ]);
    }
  }
});

test("SSB selects positive side only for 0 and 4, including full-width fallback modes", () => {
  const run = [0x118123e0, 0, 0x1000, 0x2000, 0x3000, 0x11815c7a, 0x11835d08];
  for (const seed of [0, SEED]) {
    for (const [mode, side] of [[0, 1], [1, 0], [4, 1], [9, 0], [10, 0], [0x105, 0], [0x8000, 0], [0xffff, 0]]) {
      const body = events(seed, mode, mode, 2).slice(8, -4);
      assert.deepEqual(body[0], [0x118126c8, 0, side, 0x2000, 0x3000, 0x11815c70, 0x11835d08]);
      assert.deepEqual(body.filter(([address]) => address === 0x118320be),
        seed ? [[0x118320be, 2, 70], [0x118320be, 2, 70]] : [[0x118320be, 2, 0]]);
      assert.deepEqual(body.find(([address]) => address === 0x91835df0),
        [0x91835df0, 4, side ? 0x3f800000 : 0xbf800000]);
      assert.deepEqual(body.at(-1), run);
      assert.deepEqual(events(seed, 6, mode, 0).slice(8, -4), body);
      assert.deepEqual(events(seed, mode, mode, 0).slice(8, -4), [run]);
    }
  }
});

test("AM and FM clear different state on refresh and always pass the output through B4", () => {
  const am = [0x11814980, 0, 0x1000, 0x3000, 0x3000, 0x11815c60, 0x11835d08];
  const fm = [0x118120cc, 0, 0x1000, 0x3000, 0x3000, 0x11815c48, 0x11835d08];
  for (const seed of [0, SEED]) {
    assert.deepEqual(events(seed, 0x105, 5, 0).slice(8, -4), [
      [0x11814ae8, 0, 0x1000, 0x2000, 0x3000, 0x11815c54, 0x11835d08],
      [0x91835ed0, 4, 0], [0x91833428, 4, 0], [0x9183342c, 4, 0], am,
    ]);
    assert.deepEqual(events(seed, 5, 5, 0).slice(8, -4), [am]);
    for (const [previous, dirty] of [[6, 2], [5, 0x8000]]) {
      assert.deepEqual(events(seed, previous, 6, dirty).slice(8, -4), [
        [0x1181226c, 0, 0x1000, 0x2000, 0x3000, 0x11815c40, 0x11835d08],
        [0x91835dc4, 4, 0], [0x91835dcc, 2, 0], [0x91835dd0, 4, 0], [0x91835dd4, 4, 0],
        [0x91833208, 8, 0, 0], [0x91833210, 8, 0, 0], [0x91835dd8, 4, 0], fm,
      ]);
    }
    assert.deepEqual(events(seed, 6, 6, 0).slice(8, -4), [fm]);
  }
});

test("checkDispatch counts all trials in a bounded view and rejects changed calls, dirty state and saved registers", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkDispatch(padded.subarray(1, -1)), { records: 1568 });
  const call = report.indexOf(Buffer.of(0xe0, 0x23, 0x81, 0x11, 0));
  assert.equal(call, 66);
  for (const offset of [call, call + 4, call + 5, call + 17, call + 21, call + 30]) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkDispatch(bad), /unexpected TX dispatch.*\(0, 0, 0, 0\)/);
  }
  const bad = Buffer.from(report);
  const sign = bad.indexOf(Buffer.of(0xf0, 0x5d, 0x83, 0x91, 4, 0, 0, 0x80, 0x3f));
  assert.ok(sign > call);
  bad[sign + 8] ^= 0x80;
  assert.throws(() => checkDispatch(bad), /unexpected TX dispatch.*\(0, 0, 0, 1\)/);
  bad[sign + 8] ^= 0x80;
  bad[bad.length - 1] ^= 1;
  assert.throws(() => checkDispatch(bad), /unexpected TX dispatch.*\(1515870810, 65535, 65535, 32768\)/);
});

test("checkDispatch rejects reordered accesses and trials, a missing seed, truncation and extra data", () => {
  const swapped = Buffer.concat([report.subarray(9, 22), report.subarray(0, 9), report.subarray(22)]);
  assert.throws(() => checkDispatch(swapped), /unexpected TX dispatch.*\(0, 0, 0, 0\)/);
  const reordered = records.with(1, records[2]).with(2, records[1]);
  assert.throws(() => checkDispatch(Buffer.concat(reordered)), /unexpected TX dispatch.*\(0, 0, 0, 1\)/);
  const oneSeed = Buffer.concat(records.slice(0, records.length / 2));
  assert.throws(() => checkDispatch(oneSeed), {
    message: "unexpected TX dispatch at seed, previous, mode, dirty = (1515870810, 0, 0, 0)",
  });
  assert.throws(() => checkDispatch(report.subarray(0, -1)), /unexpected TX dispatch.*\(1515870810, 65535, 65535, 32768\)/);
  for (const trailing of [0, 0x78]) {
    assert.throws(() => checkDispatch(Buffer.concat([report, Buffer.of(trailing)])), /extra TX dispatch accesses/);
  }
});
