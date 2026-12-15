import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { dmaSetup } from "../../tools/dsp/dma.ts";
import { checkStream, streamTrial, streamTrials } from "../../tools/dsp/stream.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const records = [...streamTrials()].map(([, record]) => record);
const report = Buffer.concat(records);

function events(record: Buffer): number[][] {
  assert.equal(record.length % 8, 0);
  return Array.from({ length: record.length / 8 }, (_, i) => [record.readUInt32LE(8 * i), record.readUInt32LE(8 * i + 4)]);
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

test("EDMA setup overrides only the initial access grant, not the queue, requests or descriptors", () => {
  const seed = 0xa5a5a5a5;
  const normal = events(dmaSetup(seed));
  const access = (log: number[][]) => log.filter(([a]) => (a & 0x7fffffff) === 0x01c00348);
  const rest = (log: number[][]) => log.filter(([a]) => (a & 0x7fffffff) !== 0x01c00348);
  assert.deepEqual(access(normal), [
    [0x01c00348, seed], [0x81c00348, seed], [0x01c00348, seed], [0x81c00348, 0xa5a5a5a7],
  ]);
  for (const initial of [0, 0x80000010]) {
    const changed = events(dmaSetup(seed, initial));
    assert.deepEqual(access(changed), [
      [0x01c00348, initial], [0x81c00348, initial + 1], [0x01c00348, initial + 1], [0x81c00348, initial + 3],
    ]);
    assert.deepEqual(rest(changed), rest(normal));
  }
  // Synthetic setup(0, access=MAX) at 7d7f1590.
  const digest = "7c17db500878f1478209372461d1757e36a53e12418b0eb375be06fea969488b";
  assert.equal(sha256(dmaSetup(0, 0xffffffff)), digest);
  for (const record of records) assert.equal(sha256(record.subarray(175 * 8, 247 * 8)), digest);
});

test("stream startup repeats zero queue updates and keeps both channels' access grants set", () => {
  const log = events(records[0]);
  assert.deepEqual(log.slice(0, 12), [
    [0x81e26090, 0x1000000], [0x81e26090, 0x2000000], [0x81e26090, 0x4000000], [0x81e26094, 0x8000000],
    [0x81d00060, 0], [0x81d000a0, 0], [0x81c00308, 0xffffffff], [0x81c0030c, 0xffffffff],
    [0x81c00314, 0xffffffff], [0x81c0031c, 0xffffffff], [0x81c00348, 0xffffffff], [0x81c0034c, 0xffffffff],
  ]);
  for (const [start, address] of [
    [12, 0x01c00240], [44, 0x01c00244], [76, 0x01c00248], [108, 0x01c0024c], [141, 0x01c00260],
  ]) {
    for (let i = start; i < start + 32; i += 2) {
      assert.deepEqual(log.slice(i, i + 2), [[address, 0], [address + 0x80000000, 0]]);
    }
  }
  assert.deepEqual(log[140], [0x81c00384, 0xffffffff]);
  for (const i of [175, 211]) {
    assert.deepEqual(log.slice(i, i + 6), [
      [0x01c00348, 0xffffffff], [0x81c00348, 0xffffffff],
      [0x01c00240, 0], [0x81c00240, 0], [0x01c00240, 0], [0x81c00240, 0],
    ]);
  }
});

test("McASP0 routes preserve unrelated seed bits, with zero-seeded EDMA setup between them", () => {
  for (const [seed, int5, int8] of [
    [0, 0x800, 61], [0x5a5a5a5a, 0x5a5a085a, 0x5a5a5a3d], [0xffffffff, 0xffff88ff, 0xffffffbd],
  ]) {
    const log = events(streamTrial(seed, false));
    assert.deepEqual(log.slice(173, 175), [[0x01800104, seed], [0x81800104, int5]]);
    assert.deepEqual(log.slice(247, 249), [[0x01800108, seed], [0x81800108, int8]]);
  }
});

test("McASP0 resets both directions, enables FIFOs, sets 24-bit formats and selects RX/TX serializers", () => {
  for (const record of records) {
    const log = events(record);
    assert.deepEqual(log.slice(249, 263), [
      [0x81d00060, 0], [0x81d000a0, 0],
      [0x81d01018, 0x101], [0x01d01018, 0x101], [0x81d01018, 0x10101],
      [0x81d01010, 0x101], [0x01d01010, 0x101], [0x81d01010, 0x10101],
      [0x81d00064, 0xffffff], [0x81d00068, 0xd7f2], [0x81d000a4, 0xffffff], [0x81d000a8, 0x80f6],
      [0x81d0006c, 0x111], [0x81d000ac, 0x111],
    ]);
    assert.deepEqual(log.slice(263, 285), [
      [0x01d00070, 0], [0x81d00070, 0], [0x01d00074, 0], [0x81d00074, 0],
      [0x01d00070, 0], [0x81d00070, 0], [0x01d00074, 0], [0x81d00074, 0],
      [0x01d00070, 0], [0x81d00070, 0], [0x01d00070, 0], [0x81d00070, 0x80],
      [0x81d00088, 0xff0005], [0x81d000b0, 0x80], [0x81d000b4, 0x8000],
      [0x01d000b0, 0x80], [0x81d000b0, 0], [0x01d000b0, 0], [0x81d000b0, 0x80],
      [0x81d000c8, 0xff0005], [0x81d00078, 0xffffffff], [0x81d000b8, 0xffffffff],
    ]);
    assert.deepEqual(log.slice(285, 303), [
      [0x01d00180, 0], [0x81d00180, 0], [0x01d00180, 0], [0x81d00180, 2],
      [0x01d00184, 0], [0x81d00184, 0], [0x01d00184, 0], [0x81d00184, 1],
      [0x01d00010, 0], [0x81d00010, 0], [0x01d00014, 0], [0x81d00014, 0x8000002],
      [0x01d00014, 0x8000002], [0x81d00014, 0x8000002],
      [0x01d000bc, 0], [0x81d000bc, 0], [0x01d0007c, 0], [0x81d0007c, 0],
    ]);
  }
});

function release(before: number, after: number): number[][] {
  return [[0x01d00044, before], [0x81d00044, after], [0x01d00044, after]];
}

for (const busy of [false, true]) {
  test(`McASP0 waits bracket event enables, status clears and serializer releases (busy=${busy})`, () => {
    const first = busy ? [32, 0xffffffff, 0xffffffdf] : [0];
    const second = busy ? [0xffffffff, 32, 32, 0] : [0];
    for (const i of busy ? [1, 3] : [0, 2]) {
      const log = events(records[i]);
      assert.equal(log.length, busy ? 348 : 343);
      assert.deepEqual(log.filter(([a]) => [0x81c02260, 0x81c02240, 0x81c02230].includes(a)), [
        [0x81c02260, 1], [0x81c02260, 3], [0x81c02240, 1], [0x81c02240, 2], [0x81c02230, 1], [0x81c02230, 3],
      ]);
      assert.deepEqual(log.slice(303), [
        ...release(0, 0x200), ...release(0x200, 0x202), ...first.map(v => [0x01d000c0, v]),
        [0x81c02240, 1], [0x01c00308, 0xffffffff], [0x81c00308, 0xffffffff],
        [0x81c02240, 2], [0x01c00308, 0xffffffff], [0x81c00308, 0xffffffff],
        [0x01c02230, 0], [0x81c02230, 1], [0x01c02230, 1], [0x81c02230, 3],
        [0x81d000c0, 0xffff], [0x81d00080, 0xffff], [0x81d000c0, 0xffff],
        ...release(0x202, 0x602), [0x81d00080, 0xffff], ...release(0x602, 0x606),
        ...second.map(v => [0x01d000c0, v]),
        ...release(0x606, 0xe06), ...release(0xe06, 0x1e06), ...release(0x1e06, 0x1e0e), ...release(0x1e0e, 0x1e1e),
      ]);
    }
  });
}

test("checkStream accepts exactly four synthetic startup records, including a nonzero-offset Uint8Array view", () => {
  // Synthetic stream_trial() at 7d7f1590, not probe output.
  assert.deepEqual(records.map(row => row.length), [2744, 2784, 2744, 2784]);
  assert.deepEqual(records.map(sha256), [
    "2b0a3f0b72cbc98341d5cba87aebeda638fa7b13a8f3896b68a297b667e3dd6c",
    "3c81b46a6522864e58761de11811fa2e3a6d8bbd468da4a4e8d9bf3fa4c5271f",
    "6f1953ee29c29ea0ae55a5b8ffa7ca738f25f5246224ca96cece659f9365909c",
    "a1bdd167555825a4917428ed2eb66aaf40b55232d545677fb22b75dfe057dd5f",
  ]);
  assert.equal(report.length, 11_056);
  assert.equal(sha256(report), "b0efad620741f08c359e7a3593d0c6128a9007197371f908b6b9d9e1951feb3d");
  assert.equal(framedRecordSha256(records), "b0721160c184669aabf05014b98a748d24d381cbbe31adb7259d40a88181cfd7");
  checkStream(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkStream(padded.subarray(1, -1));
});

test("checkStream rejects changed tags, same-value stores, routes, descriptors, formats, enables and polls", () => {
  for (const [trial, index, byte = 4, mask = 1] of [
    [0, 0], [0, 13, 3, 0x80], [0, 174], [0, 176], [0, 184], [0, 253], [0, 258], [0, 260], [0, 298],
    [0, 310], [0, 319], [1, 311], [1, 334], [2, 248], [3, 347], [3, 347, 7, 0x80],
  ]) {
    const bad = Uint8Array.from(report);
    bad[8 * ([0, 343, 691, 1034][trial] + index) + byte] ^= mask;
    assert.throws(() => checkStream(bad), {
      message: `unexpected McASP0 startup (seed ${trial < 2 ? 0 : 0x5a5a5a5a}, busy=${trial % 2 === 1})`,
    });
  }
});

test("checkStream rejects missing polls, reordered events or trials, truncation and trailing bytes", () => {
  const busy = records[1];
  for (const i of [310, 334]) {
    const missing = Buffer.concat([busy.subarray(0, i * 8), busy.subarray((i + 1) * 8)]);
    assert.throws(() => checkStream(Buffer.concat(records.with(1, missing))), /startup \(seed 0, busy=true\)/);
  }
  const swapped = Buffer.from(busy);
  swapped.set(busy.subarray(315 * 8, 316 * 8), 312 * 8);
  swapped.set(busy.subarray(312 * 8, 313 * 8), 315 * 8);
  assert.throws(() => checkStream(Buffer.concat(records.with(1, swapped))), /startup \(seed 0, busy=true\)/);
  for (const order of [[1, 0, 2, 3], [2, 3, 0, 1]]) {
    assert.throws(() => checkStream(Buffer.concat(order.map(i => records[i]))), /startup \(seed 0, busy=false\)/);
  }
  assert.throws(() => checkStream(report.subarray(0, -1)), /startup \(seed 1515870810, busy=true\)/);
  assert.throws(() => checkStream(Buffer.concat([report, Buffer.of(0)])), /unexpected trailing McASP0 startup data/);
});
