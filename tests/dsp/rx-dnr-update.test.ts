import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxDnrUpdate, dnrLevelUpdate } from "../../tools/dsp/rx-dnr-update.ts";
import { parseToml } from "../../tools/toml.ts";
import { syntheticDnrUpdateRecords } from "./rx-dnr-update-fixtures.ts";

const records = syntheticDnrUpdateRecords();
const report = Buffer.concat(records);
const counts = { entries: 60, cacheStores: 46, clampedLevels: 16 };

test("DNR control compares signed slot 0x45 to the unsigned cache but bounds a separate index", () => {
  for (const [cached, command, storeCache, index] of [
    [999, 0, true, 0], [0, 0, false, 0], [7, 8, true, 8], [8, 7, true, 7],
    [15, 15, false, 15], [15, 16, true, 15], [16, 16, false, 15],
    [0x7fff, 0x7fff, false, 15], [0x8000, 0x8000, true, 15], [0xffff, 0xffff, true, 15],
    [0xffff, 0, true, 0],
  ] as const) {
    assert.deepEqual(dnrLevelUpdate(cached, command), { storeCache, nextCache: command, index });
  }
});

test("DNR update report checks both raw cache behavior and the first 48-sample biquad boundary", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-dnr-update"], { group: "rx", route: "check", bytes: 107984, counts });
  assert.equal(report.length, 107984);
  assert.deepEqual(checkRxDnrUpdate(report), counts);
  const hit = records[1], repeat16 = records[21], repeatHighBit = records[25];
  assert.equal(hit.readUInt32LE(824 + 101), 0x11811aa8); // Level zero still dispatches.
  assert.equal(repeat16.length, 1789);
  assert.equal(repeatHighBit.length, 1803); // Includes reread and same-value cache store.
  assert.equal(repeatHighBit.readUInt32LE(824 + 108), 0x9182f5c4);
  assert.equal(repeatHighBit.readUInt32LE(824 + 115 + 20), 15);
  assert.equal(repeatHighBit.readUInt16LE(824 + 115 + 48 + 84), 0x8000);
});

test("DNR update rejects altered preparation, access order, boundary, and final memory", () => {
  const firstBoundary = 824 + 115, firstFinal = firstBoundary + 48;
  for (const [offset, field] of [
    [4 + 84, /prepared RAM/], [4 + 118, /prepared RAM/], [4 + 136, /prepared RAM/],
    [820, /trace length/], [824, /ordered accesses/], [824 + 4, /ordered accesses/],
    [824 + 101, /ordered accesses/], [824 + 108, /ordered accesses/],
    [firstBoundary, /first biquad boundary/], [firstBoundary + 8, /first biquad boundary/],
    [firstBoundary + 20, /first biquad boundary/], [firstBoundary + 40, /first biquad boundary/],
    [firstFinal + 84, /final RAM/], [firstFinal + 128, /final RAM/], [firstFinal + 340, /final RAM/],
    [firstFinal + 815, /final RAM/],
  ] as const) {
    const corrupt = Buffer.from(report);
    corrupt[offset] ^= 1;
    assert.throws(() => checkRxDnrUpdate(corrupt), field);
  }
  const swapped = Buffer.from(report);
  // Exchange the initial cache and command loads, keeping both valid halfword records.
  swapped.set(report.subarray(824 + 94, 824 + 101), 824 + 87);
  swapped.set(report.subarray(824 + 87, 824 + 94), 824 + 94);
  assert.throws(() => checkRxDnrUpdate(swapped), /ordered accesses/);
});

test("DNR update rejects reordered, missing, truncated, and extra records", () => {
  const [first, second, ...rest] = records;
  assert.throws(() => checkRxDnrUpdate(Buffer.concat([second, first, ...rest])), /trial 0/);
  assert.throws(() => checkRxDnrUpdate(Buffer.concat([first, ...rest])), /trial 1/);
  assert.throws(() => checkRxDnrUpdate(report.subarray(0, -1)), /trial 59: final RAM/);
  assert.throws(() => checkRxDnrUpdate(Buffer.concat([report, first])), /trailing DNR update/);
});
