import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkFilters, checkRuns, filterTrial, Passband, runTrial } from "../../tools/dsp/passband.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const seeds = [0, 0x5a5a5a5a];
const filterTrials = seeds.map(seed => [...filterTrial(seed)]);
const filterRecords = filterTrials.flatMap(trial => trial.map(([, record]) => record));
const runTrials = seeds.map(seed => [...runTrial(seed)]);
const runRecords = runTrials.flat();
const filters = Buffer.concat(filterRecords), runs = Buffer.concat(runRecords);
const applyTag = Buffer.from("0032811100", "hex");

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Access = [address: number, width: number, low: number, high?: number];
function events(record: Buffer): Access[] {
  const result: Access[] = [];
  for (let at = 0; at < record.length;) {
    const address = record.readUInt32LE(at), width = record[at + 4];
    assert.ok(width === 1 || width === 2 || width === 4 || width === 8);
    const low = record.readUIntLE(at + 5, Math.min(width, 4));
    result.push(width === 8 ? [address, width, low, record.readUInt32LE(at + 9)] : [address, width, low]);
    at += 5 + width;
  }
  return result;
}

function corrupt(report: Buffer, offset: number): Buffer {
  const bad = Buffer.from(report);
  bad[offset < 0 ? bad.length + offset : offset] ^= 1;
  return bad;
}

function boundedView(report: Buffer): Uint8Array {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  return padded.subarray(1, -1);
}

test("filterTrial matches both public Python setup/reset trials, including the reset record boundary", () => {
  // tools/dsp_filter_model.py at 8d1cd6d2, no firmware inputs; u32le lengths are for hashing only.
  const framed = [
    "20cab9c455e0d0cb1bacda18096ecfa059dcdf8ab25e86a9041042e3deb80722",
    "defafb93e960d5c80b0278416b075e812c65a22e5edf23623111c82d1dbe62a8",
  ];
  const selectors = [0, 1, 2, 3, 4, 5, 6, 7, 8, 255, 256, 32767, 32768, 65535];
  const setups = Array.from({ length: 10 }, (_, mode) => selectors.map(selector => [mode, selector])).flat();
  for (const [i, trial] of filterTrials.entries()) {
    const records = trial.map(([, record]) => record);
    assert.equal(trial.length, 141);
    assert.deepEqual(trial.map(([label]) => label), [...setups.slice(0, 133), "AF resets", ...setups.slice(133)]);
    assert.deepEqual(records.map(record => record.length), Array<number>(141).fill(966).with(133, 7583));
    assert.equal(Buffer.concat(records).length, 142823);
    assert.equal(framedRecordSha256(records), framed[i]);
  }
  assert.equal(filters.length, 285646);
  assert.equal(sha256(filters), "a72cd673fc608fddc8a99194ecd4146c40b13ab54bff260e220ef16b0694a466");
});

test("runTrial matches both public Python linked trials, including every setup and apply boundary", () => {
  const framed = [
    "bd5ce066efec45452de6c2ce9537f1704d9bf5e57d9d3c1fed0e5b43a89671cc",
    "9eca0f51f229148da42125b5612e51b8c8e23b002eb9df347417a544dca97686",
  ];
  for (const [i, records] of runTrials.entries()) {
    assert.equal(records.length, 420);
    assert.equal(records.filter(record => record.includes(applyTag)).length, 369);
    const sizes = new Map<number, number>();
    for (const [call, record] of records.entries()) {
      assert.equal(record.length === 966, call % 42 === 0);
      sizes.set(record.length, (sizes.get(record.length) ?? 0) + 1);
    }
    assert.deepEqual([...sizes].sort(([a], [b]) => a - b), [
      [39, 21], [100, 15], [134, 126], [178, 48], [821, 20], [882, 6], [916, 120], [960, 54], [966, 10],
    ]);
    assert.equal(Buffer.concat(records).length, 220879);
    assert.equal(framedRecordSha256(records), framed[i]);
  }
  assert.equal(runs.length, 441758);
  assert.equal(sha256(runs), "9b02ff91e2327403806da66aeeaf56ca1f8034452957b21bf042e9eab11d8cd1");
});

test("passband setup clears history upper-half first and caches the chosen index, not the raw selector", () => {
  for (const [label, record] of filterTrials[0]) {
    if (typeof label === "string") continue;
    const [mode, selector] = label;
    const log = events(record);
    assert.deepEqual(log.slice(0, 128), Array.from({ length: 128 }, (_, i) => [0x91831580 + (i ^ 8), 1, 0]));
    const reads = log.filter(([address]) => address < 0x80000000);
    assert.deepEqual(reads.slice(0, 2), [[0x118320ae, 2, mode], [0x118320b6, 2, selector]]);
    assert.equal(reads.length, 5);
    const index = selector <= 6 ? selector : 3;
    const sections = [8, 8, 9, 9, 11, 4, 4][index];
    assert.deepEqual(reads[3], [0x11831a70 + 2 * index, 2, sections]);
    // B has three words per section; an odd section count needs an alignment word before A.
    assert.equal(reads[4][2] - reads[2][2], (12 * sections + 7) & ~7);
    const cache = Buffer.alloc(32);
    for (const [address, width, value] of log) {
      if (address >= 0x91831560 && address < 0x91831580) cache.writeUIntLE(value, address - 0x91831560, width);
    }
    const halfwords = Array.from({ length: 12 }, (_, i) => cache.readUInt16LE(2 * i));
    assert.deepEqual(halfwords, [mode, ...Array<number>(10).fill(999).with(mode, index), sections]);
    assert.deepEqual([cache.readUInt32LE(24), cache.readUInt32LE(28)], [reads[2][2], reads[4][2]]);
  }
});

test("switch AF resets preserve the cache and pads, clear both FIR lines twice, and restore the saved frame", () => {
  for (const trial of filterTrials) {
    const log = events(trial[133][1]);
    assert.deepEqual(log.slice(0, 260), [
      ...Array.from({ length: 256 }, (_, i) => [0x9182a8a0 + 8 * i, 8, 0, 0]),
      ...[0x91835e9e, 0x91835e9c, 0x91835e98, 0x91835e9a].map(address => [address, 2, 0]),
    ]);
    const written = new Set<number>();
    for (const [address, width] of log) {
      if (address >= 0x80000000) for (let i = 0; i < width; i++) written.add(address + i);
    }
    for (const [first, end] of [[0x91831020, 0x91831150], [0x91831440, 0x91831560]]) {
      for (let address = first; address < end; address++) assert.ok(written.has(address));
    }
    for (let address = 0x91831560; address < 0x91831580; address++) assert.ok(!written.has(address));
    assert.deepEqual(log.filter(([address]) => address >= 0x91831580 && address < 0x91831600),
      Array.from({ length: 128 }, (_, i) => [0x91831580 + i, 1, 0]));
    for (const line of [0x918311e0, 0x91831300]) {
      assert.deepEqual(log.filter(([address]) => address === line + 280), Array(2).fill([line + 280, 4, 0]));
    }
    for (const desc of [0x9183141c, 0x9183142c]) {
      assert.deepEqual(log.filter(([address]) => address === desc + 8), [[desc + 8, 4, 71]]);
    }
    for (const pad of [0x918312fc, 0x9183143c]) {
      for (let i = 0; i < 4; i++) assert.ok(!written.has(pad + i));
    }
    const frame = log.slice(280, 287);
    assert.deepEqual(frame[6], [0x91835cf0, 8, 2, 0x11800000]);
    assert.deepEqual(log.slice(-7), frame.reverse().map(([address, ...data]) => [address - 0x80000000, ...data]));
  }
});

test("Passband.call reads the old cache slot across all mode pairs and emits the correct apply arguments", () => {
  for (const buffer of [0x11827ca0, 0x118282a0]) {
    for (let old = 0; old < 10; old++) {
      for (let mode = 0; mode < 10; mode++) {
        const state = new Passband(old, buffer);
        const record = state.call(mode, 1);
        const boundary = record.indexOf(applyTag);
        const log = events(boundary < 0 ? record : record.subarray(0, boundary));
        assert.deepEqual(log[3], [0x11831562 + 2 * old, 2, 4]);
        const cleared = log.filter(([address]) => address >= 0x91831580 && address < 0x91831600);
        assert.deepEqual(cleared, mode === old ? [] : Array.from({ length: 128 }, (_, i) => [0x91831580 + (i ^ 8), 1, 0]));
        assert.equal(state.mode, mode);
        assert.equal(boundary >= 0, mode !== 6);
        const configurable = mode === 0 || mode === 1 || mode === 5;
        assert.equal(log.some(([address]) => address === 0x118320b6), configurable);
        if (mode === 6) {
          assert.equal(state.active, 4);
          continue;
        }
        const args = boundary + 5;
        const filter = configurable ? [8, 0x118316a0, 0x11831700] : [4, 0x118319e0, 0x11831a10];
        assert.deepEqual(Array.from({ length: 6 }, (_, i) => record.readUInt32LE(args + 4 * i)),
          [...filter, 0x11831580, buffer, buffer]);
        assert.deepEqual(events(record.subarray(args + 24)), [[0x11835d20, 4, 0x11800000]]);
      }
    }
  }
});

test("Passband.call caches raw selectors but compares the incoming command as signed", () => {
  const state = new Passband(1, 0x118282a0);
  for (const selector of [7, 32767, 32768, 65535]) {
    state.call(1, selector);
    assert.equal(state.widths[1], selector);
    assert.equal(state.active, 3);
    const again = state.call(1, selector);
    const log = events(again.subarray(0, again.indexOf(applyTag)));
    assert.deepEqual(log.filter(([address]) => address === 0x91831564), selector >= 32768 ? [[0x91831564, 2, selector]] : []);
    assert.ok(!log.some(([address]) => address >= 0x91831580 && address < 0x91831600));
  }
});

test("Passband.call compares a mode change against 999 locally, leaving the incoming slot alone on a hit", () => {
  const state = new Passband(0, 0x11827ca0);
  state.call(2, 4);
  assert.equal(state.active, 6);
  state.call(0, 999);
  assert.deepEqual([state.widths[0], state.active], [4, 6]);
  state.call(0, 999);
  assert.deepEqual([state.widths[0], state.active], [999, 3]);
});

test("checkFilters rejects damaged setup/reset fields, swapped records, truncation and trailing bytes", () => {
  assert.deepEqual(checkFilters(boundedView(filters)), { records: 282 });
  for (const [index, pos, label, seed] of [
    [0, 4, "(0, 0)", 0], [6, -1, "(0, 6)", 0], [133, 5, "AF resets", 0],
    [274, -1, "AF resets", seeds[1]], [281, -4, "(9, 65535)", seeds[1]],
  ] as const) {
    const offset = filterRecords.slice(0, index).reduce((sum, record) => sum + record.length, 0);
    const at = pos < 0 ? filterRecords[index].length + pos : pos;
    assert.throws(() => checkFilters(corrupt(filters, offset + at)), {
      message: `unexpected filter accesses at ${label} (seed ${seed})`,
    });
  }
  assert.throws(() => checkFilters(Buffer.concat(filterRecords.with(0, filterRecords[1]).with(1, filterRecords[0]))),
    /at \(0, 0\) \(seed 0\)/);
  assert.throws(() => checkFilters(filters.subarray(0, 142823)), /at \(0, 0\) \(seed 1515870810\)/);
  assert.throws(() => checkFilters(filters.subarray(0, -1)), /at \(9, 65535\) \(seed 1515870810\)/);
  assert.throws(() => checkFilters(Buffer.concat([filters, Buffer.of(0)])), /unexpected trailing filter data/);
});

test("checkRuns rejects damaged or missing apply calls, swapped records, truncation and trailing bytes", () => {
  assert.deepEqual(checkRuns(boundedView(runs)), { records: 840 });
  const first = runs.indexOf(applyTag), last = runs.lastIndexOf(applyTag);
  assert.equal(first, 1028);
  assert.equal(last, 441720);
  for (const [pos, call, seed] of [
    [first + 4, 1, 0], [first + 5, 1, 0], [first + 25, 1, 0], [last + 21, 419, seeds[1]], [-1, 419, seeds[1]],
  ]) {
    assert.throws(() => checkRuns(corrupt(runs, pos)), { message: `unexpected passband run at ${call} (seed ${seed})` });
  }
  assert.throws(() => checkRuns(Buffer.concat([runs.subarray(0, first), runs.subarray(first + 29)])), /at 1 \(seed 0\)/);
  assert.throws(() => checkRuns(Buffer.concat(runRecords.with(1, runRecords[3]).with(3, runRecords[1]))), /at 1 \(seed 0\)/);
  assert.throws(() => checkRuns(runs.subarray(0, 220879)), /at 0 \(seed 1515870810\)/);
  assert.throws(() => checkRuns(runs.subarray(0, -1)), /at 419 \(seed 1515870810\)/);
  assert.throws(() => checkRuns(Buffer.concat([runs, Buffer.of(0)])), /unexpected trailing passband run data/);
});
