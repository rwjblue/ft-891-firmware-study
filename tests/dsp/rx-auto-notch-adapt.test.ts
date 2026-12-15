import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxAutoNotchAdapt, rxAutoNotchAdaptTrials } from "../../tools/dsp/rx-auto-notch-adapt.ts";

const calls = [...rxAutoNotchAdaptTrials()];
const report = Buffer.concat(calls.flatMap(({ events, digest }) => [...events, digest]));
const recordBytes = 29393;

// Independently specified half-open ranges and memory-issue order. The loop
// trace is byte-wide; the last tier of eight stores is doubleword-wide.
const bank0 = [[0x1182240c, 0x1182260c], [0x1182290c, 0x11822c8c], [0x1182200c, 0x1182240c]];
const bank1 = [[0x11823228, 0x11823428], [0x11823728, 0x11823aa8], [0x11822e28, 0x11823228]];
const tail = [
  [0x11835e76, 2, 0], [0x11835e70, 4, 0x3f7ffff8], [0x11822e1c, 4, 0], [0x11822e14, 4, 0],
  [0x11835e74, 2, 0], [0x11823c30, 4, 0x3f800000], [0x11822e24, 2, 0],
];

test("automatic notch adaptation resets both banks in order without reading RAM or rounding floats", () => {
  assert.equal(report.length, 117572);
  assert.deepEqual(checkRxAutoNotchAdapt(report), { calls: 4, stores: 19524 });
  for (let call = 0; call < 4; call++) {
    let cursor = call * recordBytes;
    function store(address: number, bytes: number, word = 0) {
      assert.equal(report.readUInt32LE(cursor), address + 0x80000000);
      assert.equal(report[cursor + 4], bytes);
      assert.equal(report.readUIntLE(cursor + 5, Math.min(bytes, 4)), word);
      if (bytes === 8) assert.equal(report.readUInt32LE(cursor + 9), 0);
      cursor += 5 + bytes;
    }
    for (const [lo, hi] of bank0) for (let at = lo; at < hi; at++) store(at, 1);
    store(0x11822008, 2);
    store(0x11822000, 4);
    for (const [lo, hi] of bank1) for (let at = lo; at < hi; at++) store(at, 1);
    for (const [at, bytes, val] of tail) store(at, bytes, val);
    for (let at = 0x11823c38; at < 0x11823c78; at += 8) store(at, 8);
    assert.equal(cursor, (call + 1) * recordBytes - 32);
  }
  const scale = Buffer.from([0xf8, 0xff, 0x7f, 0x3f, 0, 0, 0x80, 0x3f]);
  assert.equal(scale.readFloatLE(0), 1 - 2 ** -21);
  assert.equal(scale.readFloatLE(4), 1);
});

// This snapshot oracle uses the union of cleared ranges, not the ordered trace.
// In particular it preserves both work and delay buffers, bank gaps, command/cache,
// near step word and ring index, including the work word wrongly attributed to the reset.
function expectedDigest(seeded: boolean) {
  const ramBase = 0x1181fff8, nearBase = 0x11835e68;
  const poison = (base: number, size: number) => {
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; i += 4) data.writeInt32LE((base + i) ^ (seeded ? 0x09090909 : 0x53535353), i);
    return data;
  };
  const ram = poison(ramBase, 0x5c88), command = poison(0x11832090, 24), near = poison(nearBase, 28);
  for (const [lo, hi] of [...bank0, ...bank1, [0x11822000, 0x11822004], [0x11822008, 0x1182200a],
    [0x11822e1c, 0x11822e20], [0x11822e24, 0x11822e26], [0x11822e14, 0x11822e18], [0x11823c38, 0x11823c78]]) {
    ram.fill(0, lo - ramBase, hi - ramBase);
  }
  ram.writeUInt16LE(seeded ? 0x1234 : 0xabcd, 0x11822006 - ramBase);
  ram.writeFloatLE(1, 0x11823c30 - ramBase);
  command.writeUInt16LE(seeded ? 0x8001 : 0, 8);
  near.writeFloatLE(1 - 2 ** -21, 8);
  near.writeUInt32LE(0, 12);
  near.writeUInt32LE(seeded ? 0x80000000 : 0x7f800001, 16);
  return createHash("sha256").update(ram).update(command).update(near).digest();
}

test("the reset is unconditional on isolated entry, including a repeat and contrasting command and frame inputs", () => {
  assert.deepEqual(calls.map(call => call.digest), [false, false, true, true].map(expectedDigest));
  assert.notDeepEqual(calls[0].digest, calls[2].digest);
});

test("automatic notch adaptation rejects corrupt or reordered stores and missing, reordered or extra data", () => {
  for (const pos of [0, 4, 5, 29360]) {
    const bad = Buffer.from(report);
    bad[pos] ^= 1;
    assert.throws(() => checkRxAutoNotchAdapt(bad), /call 0, store .* mismatch/);
  }
  const storesSwapped = Buffer.concat([report.subarray(6, 12), report.subarray(0, 6), report.subarray(12)]);
  assert.throws(() => checkRxAutoNotchAdapt(storesSwapped), /call 0, store 0 mismatch/);
  const callsSwapped = Buffer.concat([report.subarray(2 * recordBytes), report.subarray(0, 2 * recordBytes)]);
  assert.throws(() => checkRxAutoNotchAdapt(callsSwapped), /call 0 guarded state mismatch/);
  const badDigest = Buffer.from(report);
  badDigest[recordBytes - 1] ^= 1;
  assert.throws(() => checkRxAutoNotchAdapt(badDigest), /call 0 guarded state mismatch/);
  assert.throws(() => checkRxAutoNotchAdapt(report.subarray(0, -1)), /call 3 guarded state mismatch/);
  assert.throws(() => checkRxAutoNotchAdapt(Buffer.concat([report, report.subarray(0, recordBytes)])), /trailing/);
});
