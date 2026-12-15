import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { autoNotchUpdate, checkRxAutoNotchUpdate, rxAutoNotchUpdateTrials } from "../../tools/dsp/rx-auto-notch-update.ts";

test("DNF update distinguishes an exact comparison hit, zero miss and signed nonzero miss", () => {
  const reads = [
    { store: false, address: 0x11832098, width: 2, word: 0 },
    { store: false, address: 0x11822006, width: 2, word: 0 },
  ];
  assert.deepEqual(autoNotchUpdate(0, 0), { path: "hit", accesses: reads });
  assert.deepEqual(autoNotchUpdate(0, 0x240c), { path: "zeroMiss", accesses: [
    reads[0], { ...reads[1], word: 0x240c }, reads[0],
    { store: true, address: 0x11822006, width: 2, word: 0 },
  ] });
  assert.equal(autoNotchUpdate(0x1234, 0x1234).path, "hit");
  assert.equal(autoNotchUpdate(1, 1).path, "hit");
  assert.equal(autoNotchUpdate(0x240c, 0x240c).path, "hit");
  for (const [command, compare] of [[1, 0], [0x0101, 1], [0x8000, 0x8000], [0xffff, 0xffff]]) {
    const { path, accesses } = autoNotchUpdate(command, compare);
    assert.equal(path, "nonzeroMiss");
    assert.deepEqual(accesses.slice(0, 4), [
      { ...reads[0], word: command }, { ...reads[1], word: compare }, { ...reads[0], word: command },
      { store: true, address: 0x11822006, width: 2, word: command },
    ]);
  }
});

test("DNF nonzero miss fills selected spans and does not write the step word or delay ring", () => {
  const stores = autoNotchUpdate(1, 0).accesses.filter(access => access.store);
  const doublewords = stores.filter(access => access.width === 8);
  assert.equal(doublewords.length, 616);
  assert.ok(doublewords.every(({ word }) => word === 0));
  assert.equal(doublewords.filter(({ byteStores }) => byteStores).length, 608);
  assert.deepEqual(doublewords.filter(({ byteStores }) => !byteStores).map(({ address }) => address),
    [0x11823c38, 0x11823c40, 0x11823c48, 0x11823c50, 0x11823c58, 0x11823c60, 0x11823c68, 0x11823c70]);
  assert.deepEqual(doublewords.filter(({ byteStores }) => byteStores)
    .filter((_, i) => [0, 63, 64, 175, 176, 303, 304, 367, 368, 479, 480, 607].includes(i))
    .map(({ address }) => address), [
      0x1182240c, 0x11822604, 0x1182290c, 0x11822c84, 0x1182200c, 0x11822404,
      0x11823228, 0x11823420, 0x11823728, 0x11823aa0, 0x11822e28, 0x11823220,
    ]);
  assert.deepEqual(stores.filter(({ width }) => width !== 8).map(({ address, width, word }) => [address, width, word]), [
    [0x11822006, 2, 1], [0x11822008, 2, 0], [0x11822000, 4, 0],
    [0x11835e76, 2, 0], [0x11835e70, 4, 0x3f7ffff8], [0x11822e1c, 4, 0], [0x11822e14, 4, 0],
    [0x11835e74, 2, 0], [0x11823c30, 4, 0x3f800000], [0x11822e24, 2, 0],
  ]);
  assert.ok(stores.every(({ address }) => address >= 0x11822000 && address < 0x11823c78 ||
    address >= 0x11835e70 && address < 0x11835e78));
});

test("DNF report pins the final state of a seeded zero-to-one transition", () => {
  const syntheticRam = (start: number, bytes: number) => {
    const data = Buffer.alloc(bytes);
    for (let offset = 0; offset < bytes; offset += 4) data.writeUInt32LE((start + offset) ^ 0x53535353, offset);
    return data;
  };
  const workBanksAndDelay = syntheticRam(0x1181fff8, 0x5c88);
  for (const bank of [0x2008, 0x2e24]) {
    workBanksAndDelay.fill(0, bank, bank + 4);
    workBanksAndDelay.fill(0, bank + 8, bank + 10);
    workBanksAndDelay.fill(0, bank + 12, bank + 0x60c);
    workBanksAndDelay.fill(0, bank + 0x90c, bank + 0xc8c);
  }
  workBanksAndDelay.writeUInt16LE(1, 0x200e);
  workBanksAndDelay.writeUInt32LE(0, 0x2e1c);
  workBanksAndDelay.writeFloatLE(1, 0x3c38);
  workBanksAndDelay.fill(0, 0x3c40, 0x3c80);
  const commands = syntheticRam(0x11832090, 24);
  commands.writeUInt16LE(1, 8);
  const near = syntheticRam(0x11835e68, 28);
  near.writeUInt32LE(0x3f7ffff8, 8);
  near.writeUInt32LE(0, 12);
  const expected = createHash("sha256").update(workBanksAndDelay).update(commands).update(near).digest();
  const firstEnable = Array.from(rxAutoNotchUpdateTrials())[1];
  assert.deepEqual(firstEnable.data.subarray(-32), expected);
});

test("DNF checker rejects altered accesses and state, reorder, truncation and trailing data", () => {
  const records = Array.from(rxAutoNotchUpdateTrials(), trial => trial.data);
  const report = Buffer.concat(records);
  assert.equal(report.length, 412714);
  assert.deepEqual(records.slice(0, 8).map(record => record.length), [46, 29421, 46, 29421, 29421, 29421, 60, 46]);
  // The first nonaligned bank store is eight individual little-endian trace events.
  assert.deepEqual(records[1].subarray(28, 40), Buffer.of(0x0c, 0x24, 0x82, 0x91, 1, 0, 0x0d, 0x24, 0x82, 0x91, 1, 0));
  assert.deepEqual(checkRxAutoNotchUpdate(report), { calls: 30, hits: 10, zeroMisses: 6, nonzeroMisses: 14 });
  for (const offset of [0, 4, 12, 14, 46 + 21 + 1, 46 + 28 + 5, 46 + 29421 - 1]) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkRxAutoNotchUpdate(bad), /DNF update call [01] mismatch/);
  }
  assert.throws(() => checkRxAutoNotchUpdate(Buffer.concat([records[1], records[0], ...records.slice(2)])), /call 0 mismatch/);
  assert.throws(() => checkRxAutoNotchUpdate(report.subarray(0, -1)), /call 29 mismatch/);
  assert.throws(() => checkRxAutoNotchUpdate(Buffer.concat([report, Buffer.of(0)])), /trailing/);
});
