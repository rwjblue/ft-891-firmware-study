import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkSwitch, switchBlock, switchTrial } from "../../tools/dsp/audio-switch.ts";

const seeds = [0, 0x5a5a5a5a];
const trials = seeds.map(seed => [...switchTrial(seed)]);
const report = Buffer.concat(trials.flat());

type Access = [address: number, width: number, value: number];
function events(record: Buffer): Access[] {
  const log: Access[] = [];
  for (let at = 0; at < record.length;) {
    const width = record[at + 4];
    assert.ok(width === 0 || width === 2 || width === 4);
    log.push([record.readUInt32LE(at), width, width ? record.readUIntLE(at + 5, width) : 0]);
    at += 5 + width;
  }
  return log;
}

test("switchTrial matches the public Python records for each seed and the combined report", () => {
  // tools/dsp_audio_model.py at b907fed4. Prefix each record with its u32le length only for hashing.
  const digests = [
    "d130da9e1092ffd767821b67c06222f77d8af6c3489d854723dfb0300a3a96f5",
    "14acb54b986a66d0b18b04fd1d33ebc699a843f46eaa95e5ba4fc924adf15720",
  ];
  for (const [index, records] of trials.entries()) {
    assert.equal(records.length, 126);
    assert.equal(Buffer.concat(records).length, 27461);
    const framed = createHash("sha256");
    for (const record of records) {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(record.length);
      framed.update(length).update(record);
    }
    assert.equal(framed.digest("hex"), digests[index]);
  }
  assert.equal(report.length, 54922);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "967d1f8d3b73eadb30faf447eda84b1d03192008a159298aad04baf2666c2d8f");
});

test("switchBlock takes active-low TX from GPIO bit 28 and preserves both stack words", () => {
  for (const [seed, complement] of [[0, 0xffffffff], [0x5a5a5a5a, 0xa5a5a5a5]]) {
    for (const [gpio, tx] of [[0, 1], [0x10000000, 0], [0xefffffff, 1], [0xffffffff, 0]]) {
      // Held levels skip even a stale saved mode. TX still reloads the mute timer.
      const result = switchBlock(seed, gpio, tx, 1 - tx, 0);
      assert.equal(result.tx, tx);
      assert.equal(result.saved, 1 - tx);
      assert.deepEqual(events(result.bytes), [
        [0x91835d20, 4, complement], [0x01e26020, 4, gpio], [0x11825c7e, 2, 0], [0x11825c80, 2, tx],
        [0x91835d1c, 4, seed], [0x91825c7a, 2, 0], [0x91825c7e, 2, 0], [0x91825c86, 2, tx],
        [0x91825c7c, 2, tx], [0x91825c80, 2, tx], [0x11835d1c, 4, seed],
        ...(tx ? [[0x91825c9e, 2, 480]] : []), [0x11835d20, 4, complement],
      ]);
    }
  }
});

test("switchBlock compares previous numerically but preserves a truthy saved TX mode on recheck", () => {
  for (const [previous, recheck] of [[2, 0], [1, 1], [1, 65535]]) {
    const result = switchBlock(0, 0, previous, 2, recheck);
    assert.equal(result.saved, 2);
    const log = events(result.bytes);
    assert.deepEqual(log.slice(2, 4), [[0x11825c7e, 2, recheck], [0x11825c80, 2, previous]]);
    assert.deepEqual(log.slice(10), [
      [0x11825c78, 2, 2], [0x11835d1c, 4, 0], [0x91825c9e, 2, 480], [0x11835d20, 4, 0xffffffff],
    ]);
  }
});

const txResets = [0x11813164, 0x11811958, 0x1181190c, 0x1181180c, 0x118111c4,
  0x1180a044, 0x1180c100, 0x11815b80, 0x1180b840];
const rxResets = [0x11811958, 0x1181190c, 0x1181180c, 0x118061a4, 0x11813450, 0x1180b840];

test("switchBlock dispatches ordered zero-width resets only when the saved mode changes", () => {
  const tx = switchBlock(0, 0, 1, 0, 65535);
  assert.equal(tx.saved, 1);
  assert.deepEqual(events(tx.bytes).slice(6), [
    [0x91825c7e, 2, 0], [0x91825c86, 2, 1], [0x91825c7c, 2, 1], [0x91825c80, 2, 1],
    [0x11825c78, 2, 0], [0x91825c78, 2, 1], [0x91825c8c, 4, 0], [0x91825c92, 2, 0], [0x91825c90, 2, 1],
    ...txResets.map(target => [target, 0, 0]), [0x11825c86, 2, 1],
    [0x11835d1c, 4, 0], [0x91825c9e, 2, 480], [0x11835d20, 4, 0xffffffff],
  ]);
  const rx = switchBlock(0, 0x10000000, 1, 2, 0);
  assert.equal(rx.saved, 0);
  assert.deepEqual(events(rx.bytes).slice(10), [
    [0x11825c78, 2, 2], [0x91825c78, 2, 0], [0x91825c94, 4, 0],
    ...rxResets.map(target => [target, 0, 0]), [0x11825c86, 2, 0],
    [0x11835d1c, 4, 0], [0x11835d20, 4, 0xffffffff],
  ]);
});

test("switchTrial carries switch state and counts down the held TX mute through input without a key edge", () => {
  for (const records of trials) {
    for (const [i, record] of records.slice(108).entries()) {
      const log = events(record), tx = i < 2 ? 1 : 0;
      const gpio = tx ? 512 : 0x10000200;
      assert.deepEqual(log.filter(([a]) => a === 0x01e26020), [[0x01e26020, 4, gpio], [0x01e26020, 4, gpio]]);
      assert.deepEqual(log[3], [0x11825c80, 2, i === 1 || i === 2 ? 1 : 0]);
      assert.deepEqual(log.filter(([a]) => a === 0x11825c78),
        i === 0 ? [[0x11825c78, 2, 0]] : i === 2 ? [[0x11825c78, 2, 1]] : []);
      assert.deepEqual(log.filter(([, width]) => !width).map(([a]) => a), i === 0 ? txResets : i === 2 ? rxResets : []);
      assert.deepEqual(log.filter(([a]) => a === 0x11825c8a), [[0x11825c8a, 2, 1]]);
      assert.ok(!log.some(([a]) => a === 0x91831a9c));
      const mute = tx ? 480 : Math.max(0, 16 - i) * 32;
      assert.deepEqual(log.filter(([a]) => a === 0x11825c9e), [[0x11825c9e, 2, mute]]);
      const countdown = Array.from({ length: mute ? 32 : 0 }, (_, n) => mute - n - 1);
      if (tx) countdown.unshift(480);
      assert.deepEqual(log.filter(([a]) => a === 0x91825c9e).map(([, , v]) => v), countdown);
      assert.equal(log.filter(([a]) => a >= 0x118260a0 && a < 0x118264a0).length, i < 16 ? 0 : 32);
      assert.deepEqual(log.slice(-3), [
        [0x11835d78, 4, (99 + i) % 101], [0x91835d78, 4, (100 + i) % 101], [0x11825c86, 2, tx],
      ]);
    }
  }
});

test("checkSwitch counts both seed runs and rejects corrupted targets, widths, mute and input in either seed", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkSwitch(padded.subarray(1, -1)), { records: 252 });
  for (const [index, records] of trials.entries()) {
    const mutations = [
      [0, "6431811100", 0], [0, "6431811100", 4], // TX reset target and dispatch width
      [110, "945c829104", 4], [109, "9e5c829102e001", 6], // RX sync width and held TX mute reload
      [125, "865c8211020000", 6], // final input TX flag
    ] satisfies [number, string, number][];
    if (seeds[index] === 0x5a5a5a5a) {
      mutations.push([108, "6431811100", 4]); // last TX reset, in the chained switch/input run
    }
    for (const [call, pattern, byte] of mutations) {
      const position = records[call].lastIndexOf(Buffer.from(pattern, "hex"));
      assert.notEqual(position, -1);
      const start = records.slice(0, call).reduce((sum, record) => sum + record.length, index * 27461);
      const bad = Buffer.from(report);
      bad[start + position + byte] ^= 1;
      assert.throws(() => checkSwitch(bad), { message: `unexpected INT5 switch at call ${call} (seed ${seeds[index]})` });
    }
  }
});

test("checkSwitch rejects swapped calls or seeds, missing records, truncation and trailing data", () => {
  const [first, second] = trials;
  const swapped = Buffer.concat([first[1], first[0], ...first.slice(2), ...second]);
  assert.throws(() => checkSwitch(swapped), { message: "unexpected INT5 switch at call 0 (seed 0)" });
  assert.throws(() => checkSwitch(Buffer.concat([...second, ...first])), { message: "unexpected INT5 switch at call 0 (seed 0)" });
  assert.throws(() => checkSwitch(Buffer.concat(first)), { message: "unexpected INT5 switch at call 0 (seed 1515870810)" });
  assert.throws(() => checkSwitch(report.subarray(0, -1)), { message: "unexpected INT5 switch at call 125 (seed 1515870810)" });
  assert.throws(() => checkSwitch(Buffer.concat([report, Buffer.of(0)])), { message: "unexpected trailing INT5 switch data" });
});
