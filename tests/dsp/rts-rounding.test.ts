import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRtsRounding, roundingTrials, roundingWords } from "../../tools/dsp/rts-rounding.ts";

const view = new DataView(new ArrayBuffer(4));
function value(word: number): number {
  view.setUint32(0, word);
  const x = view.getFloat32(0);
  assert.ok(Number.isFinite(x));
  return x;
}

const rows: unknown = JSON.parse(readFileSync(new URL("./rts-rounding.json", import.meta.url), "utf8"));
assert.ok(Array.isArray(rows));
const vectors = new Map<number, number[]>();
for (const row of rows) {
  assert.ok(Array.isArray(row) && row.length === 4, "expected [input, fraction, whole, nearest]");
  for (const word of row) assert.match(word, /^0x[0-9a-f]{8}$/);
  assert.ok(!vectors.has(Number(row[0])), `duplicate input ${row[0]}`);
  vectors.set(Number(row[0]), row.slice(1).map(Number));
}

test("RTS split and rounding satisfy the signed binary32 intervals", () => {
  for (const [word, expected] of vectors) {
    const input = `0x${word.toString(16)}`;
    const x = value(word);
    const [fraction, whole, nearest] = expected.map(value);

    // Whole and nearest are integral floats, never negative zero. Subtracting
    // +0 from -0 must still give -0 for the returned fraction.
    assert.equal(whole, Math.trunc(x) || 0, input);
    assert.equal(fraction, x - whole, input);
    assert.ok(Number.isInteger(nearest) && !Object.is(nearest, -0));
    const distance = Math.abs(nearest - x);
    assert.ok(distance < 0.5 || (distance === 0.5 && Math.abs(nearest) > Math.abs(x)), input);
  }
  for (const sign of [0, 0x80000000]) {
    for (const half of [0x3f000000, 0x3fc00000, 0x40200000, 0x4affffff]) {
      for (const delta of [-1, 0, 1]) assert.ok(vectors.has(sign + half + delta));
    }
    for (const magnitude of [0, 1, 0x007fffff, 0x00800000, 0x3f800000, 0x4b000001, 0x7f7fffff]) {
      assert.ok(vectors.has(sign + magnitude));
    }
  }
});

test("roundingWords returns all three binary32 results and rejects nonfinite inputs", () => {
  for (const [word, expected] of vectors) {
    assert.deepEqual(roundingWords(word), expected, `0x${word.toString(16)}`);
  }
  for (const word of [0x7f800000, 0xff800000, 0x7fc00001, -1, 2 ** 32, 1.5]) {
    assert.throws(() => roundingWords(word), /finite binary32 word/);
  }
});

test("adding half in binary32 first changes both small and large controls", () => {
  for (const word of [0x3effffff, 0xbeffffff, 0x4b000001, 0xcb000001]) {
    const x = value(word), nearest = value(vectors.get(word)![2]);
    const biased = Math.fround(x + Math.sign(x) * 0.5);
    assert.notEqual(Math.trunc(biased), nearest);
  }
});

const trials = [...roundingTrials()];

test("each input runs directly and through both wrappers, with reversed signs on the second seed", () => {
  const inputs = [...vectors.keys()];
  assert.equal(inputs.length, 60);
  assert.equal(trials.length, 360);
  for (const [index, record] of trials.entries()) {
    const path = Math.floor(index / 2) % 3;
    const seeded = index >= 180;
    const first = Math.floor((index % 180) / 6) * 2;
    assert.equal(record.length, [111, 198, 172][path]);
    assert.equal(record.readUInt32LE(0), [0x11816f80, 0x11816e80, 0x118173c0][path]);
    assert.equal(record.readUInt32LE(9), seeded ? 0x11835c20 : 0x11835d20);
    const negative = seeded ? index % 2 === 0 : index % 2 === 1;
    assert.equal(record.readUInt32LE(13), inputs[first + Number(negative)]);
  }
});

test("the linked +2.5 then -2.5 calls carry the stored +2, overwrite it, and reload -2", () => {
  for (const [index, call, link, slot, answer] of [
    [99, 39, 0x11816e92, 0x11835d0c, -3], [101, 26, 0x118173cc, 0x11835d1c, -2],
  ]) {
    const first = trials[index - 1].subarray(call);
    assert.equal(first.readFloatLE(13), 2.5);
    assert.equal(first.readUInt32LE(25), slot + 0x80000000);
    assert.equal(first.readUInt8(29), 4);
    assert.equal(first.readFloatLE(30), 2);

    const record = trials[index];
    const at = record.subarray(call);
    assert.equal(at.readUInt32LE(), 0x11816f80);
    assert.equal(at.readUInt8(4), 0);
    assert.equal(at.readUInt32LE(5), link);
    assert.equal(at.readUInt32LE(9), slot - 4);
    assert.equal(at.readFloatLE(13), -2.5);
    assert.equal(at.readUInt32LE(17), slot);
    assert.equal(at.readFloatLE(21), 2);
    assert.equal(at.readUInt32LE(25), slot + 0x80000000);
    assert.equal(at.readUInt8(29), 4);
    assert.equal(at.readFloatLE(30), -2);
    assert.equal(at.readUInt32LE(34), link);
    assert.equal(at.readUInt8(38), 0);
    assert.equal(at.readUInt32LE(39), link);
    assert.equal(at.readUInt32LE(43), slot - 4);
    assert.equal(at.readFloatLE(47), -0.5);
    assert.equal(at.readUInt32LE(51), slot);
    assert.equal(at.readUInt8(55), 4);
    assert.equal(at.readFloatLE(56), -2);
    const returned = record.subarray(-77, -60);
    assert.equal(returned.readUInt32LE(), 0x11800000);
    assert.equal(returned.readUInt8(4), 0);
    assert.equal(returned.readUInt32LE(5), 0x11800000);
    assert.equal(returned.readUInt32LE(9), 0x11835d20);
    assert.equal(returned.readFloatLE(13), answer);
  }
});

test("roundingTrials preserves the former Python schedule's bytes and record boundaries", () => {
  const data = Buffer.concat(trials);
  assert.equal(data.length, 57720);
  // Former synthetic Python rounding_trials(), not stock output.
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "e4ac54fc717f5ab901590b920d61249aa8f762b1734556c732c616af5da33d23");
  const framed = createHash("sha256");
  const size = Buffer.alloc(4);
  for (const record of trials) {
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
  }
  assert.equal(framed.digest("hex"), "0845a17409dbf91d45686504e6adf944fc65c38b59a9993c0f9d2a388630e635");
});

test("checkRtsRounding rejects the missing repeated +0 store in trial 1", () => {
  const [positiveZero, negativeZero] = trials;
  const storeStart = 25, storeEnd = storeStart + 9;
  assert.equal(positiveZero.readUInt32LE(13), 0);
  assert.equal(negativeZero.readUInt32LE(13), 0x80000000);
  assert.equal(negativeZero.readUInt32LE(storeStart), 0x91835d00);
  assert.equal(negativeZero.readUInt8(storeStart + 4), 4);
  assert.equal(negativeZero.readUInt32LE(storeStart + 5), 0);
  assert.deepEqual(negativeZero.subarray(storeStart, storeEnd), positiveZero.subarray(storeStart, storeEnd));
  const missingStore = Buffer.concat([negativeZero.subarray(0, storeStart), negativeZero.subarray(storeEnd)]);
  assert.throws(() => checkRtsRounding(Buffer.concat(trials.with(1, missingStore))), /trial 1 mismatch/);
});

test("checkRtsRounding rejects changed words, guards, access order, missing or extra data", () => {
  const data = Buffer.concat(trials);
  checkRtsRounding(data);
  for (const [index, fields] of [
    [1, [29, 50]], // Same-value +0 store width and the sign of the returned -0.
    [99, [0, 44, 48, 52, 56, 60, 67, 69, 86, 95, 134, 138]],
    [359, [156, 164, 171]], // Stack and errno window on the second seed.
  ] as const) {
    const start = data.indexOf(trials[index]);
    assert.ok(start >= 0);
    for (const field of fields) {
      const bad = Uint8Array.from(data);
      bad[start + field] ^= 0x80;
      assert.throws(() => checkRtsRounding(bad), { message: `RTS rounding trial ${index} mismatch` });
    }
  }
  const swapped = Buffer.from(trials[99]);
  const store = trials[99].subarray(64, 73), load = trials[99].subarray(90, 99);
  swapped.set(load, 64);
  swapped.set(store, 90);
  assert.throws(() => checkRtsRounding(Buffer.concat(trials.with(99, swapped))), /trial 99 mismatch/);
  assert.throws(() => checkRtsRounding(Buffer.concat(trials.toSpliced(0, 2, trials[1], trials[0]))), /trial 0 mismatch/);
  assert.throws(() => checkRtsRounding(data.subarray(0, -1)), /trial 359 mismatch/);
  assert.throws(() => checkRtsRounding(Buffer.concat([data, Buffer.of(0)])), /trailing RTS rounding data/);
});
