import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkNcoMath, fastTrig, ncoSequence, ncoTrials, phaseStores } from "../../tools/dsp/nco-math.ts";

const word = new DataView(new ArrayBuffer(4));
function binary32(hex: string): number {
  assert.match(hex, /^0x[0-9a-f]{8}$/);
  word.setUint32(0, Number(hex));
  return word.getFloat32(0);
}

test("NCO fast sine and cosine fold each quarter turn and its binary32 neighbors", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./nco-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const missing = new Set<number>();
  for (const quarter of [1, 2, 3, 4]) {
    word.setFloat32(0, quarter * Math.PI / 2);
    for (const delta of [-1, 0, 1]) missing.add(word.getUint32(0) + delta);
  }
  const f = Math.fround;
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 5, "expected angle and two [fold, sample] pairs");
    const [angle, sinFold, sine, cosFold, cosine] = row;
    const x = binary32(angle);
    assert.ok(missing.delete(Number(angle)), `unexpected or duplicate input ${angle}`);
    for (const [arg, n, sample, reference] of [
      [x, sinFold, binary32(sine), Math.sin(x)],
      [f(x + f(Math.PI / 2)), cosFold, binary32(cosine), Math.cos(x)],
    ]) {
      const distance = Math.abs(f(arg * f(1 / Math.PI)) - n);
      assert.ok(Number.isInteger(n) && (distance < .5 || (distance === .5 && n % 2 === 0)),
        `wrong nearest-even fold for ${angle}`);
      // Near these axes the reduced sine rounds to the small residue or ±1.
      // Use host sine on a double difference, not the DSP polynomial.
      assert.equal(sample, f((-1) ** n * Math.sin(arg - n * splitPi)));
      assert.ok(Math.abs(sample - reference) < 2 ** -22);
      if (Math.abs(sample) < .5) assert.notEqual(sample, f(reference));
    }
  }
  assert.deepEqual([...missing], []);
});

function bits(x: number): number {
  word.setFloat32(0, x);
  return word.getUint32(0);
}

const turn = binary32("0x40c90fdb");

test("fastTrig agrees with the independent quarter-turn vectors for both signs", () => {
  const vectors = JSON.parse(readFileSync(new URL("./nco-math.json", import.meta.url), "utf8"));
  assert.equal(vectors.length, 12);
  const records = [...ncoTrials()];
  const angles = records.slice(0, 46).map(record => record.readFloatLE(13));
  for (const [angle, sinFold, sine, cosFold, cosine] of vectors) {
    const x = binary32(angle);
    for (const arg of [x, -x]) {
      assert.ok(angles.includes(arg));
      const [, sn, , s] = fastTrig(arg, "sine");
      const [, cn, , c] = fastTrig(arg, "cosine");
      assert.deepEqual([sn, s], [sinFold, arg < 0 ? -binary32(sine) : binary32(sine)]);
      assert.deepEqual([cn, c], [cosFold, binary32(cosine)]);
    }
  }
  for (const angle of angles) {
    assert.ok(Math.abs(fastTrig(angle, "sine")[3] - Math.sin(angle)) < 2 ** -22);
    assert.ok(Math.abs(fastTrig(angle, "cosine")[3] - Math.cos(angle)) < 2 ** -22);
  }
  assert.deepEqual(fastTrig(-0, "sine"), [-0, 0, 0, -0]);
  assert.deepEqual(fastTrig(-0, "cosine"), [turn / 4, 0, turn / 4, 1]);
  assert.equal(bits(fastTrig(1.25, "cosine")[3]), bits(Math.cos(1.25)) - 5);
});

test("fastTrig folds binary32 half ties to even and rejects out-of-domain angles", () => {
  for (const [angle, path, tie, fold] of [
    [turn / 4, "sine", 0.5, 0], [binary32("0x4096cbe4"), "sine", 1.5, 2], [turn, "cosine", 2.5, 2],
  ] as const) {
    const [arg, n] = fastTrig(angle, path);
    assert.equal(Math.fround(arg * Math.fround(1 / Math.PI)), tie);
    assert.equal(n, fold);
  }
  for (const path of ["sine", "cosine"] as const) {
    for (const angle of [NaN, Infinity, -Infinity, 0.1, 2 ** -149, -(2 ** -127), binary32("0x40c90fdd")]) {
      assert.throws(() => fastTrig(angle, path), /outside finite NCO angles/);
    }
    assert.doesNotThrow(() => fastTrig(-(2 ** -126), path));
    assert.doesNotThrow(() => fastTrig(-binary32("0x40c90fdc"), path));
  }
});

test("the small-residue flag excludes the cutoff even when the sample rounds to the residue", () => {
  const records = [...ncoTrials()];
  // Direct sine at 2^-12 and neighbors, then cosine near pi/2 - 2^-12.
  for (const [trial, angle, residue, small] of [
    [10, 0x397fffff, 0x397fffff, 1], [12, 0x39800000, 0x39800000, 0], [14, 0x39800001, 0x39800001, 0],
    [168, 0x3fc907da, 0xb9801444, 0], [170, 0x3fc907db, 0xb97fe888, 1], [172, 0x3fc907dc, 0xb97fa888, 1],
  ]) {
    const record = records[trial];
    assert.equal(record.readUInt32LE(13), angle);
    assert.equal(record.readUInt32LE(38), residue);
    assert.equal(record.readUInt32LE(42), small);
  }
});

test("phaseStores validates binary32 inputs and flushes only subnormal steps to signed zero", () => {
  for (const x of [NaN, Infinity, -Infinity, 0.1, 2 ** 30]) {
    assert.throws(() => phaseStores(x, 1), /outside bounded NCO trials/);
    assert.throws(() => phaseStores(1, x), /outside bounded NCO trials/);
  }
  assert.deepEqual(phaseStores(4 * turn, 2 * turn), []);
  assert.throws(() => phaseStores(0, 16), /outside bounded NCO trials/);
  assert.deepEqual(phaseStores(0.25, binary32("0x40c90fdc")), []);
  assert.deepEqual(phaseStores(0.5, -(2 ** -126)), []);
  assert.deepEqual(phaseStores(0.5, -(2 ** -149)), [0.5]);
  assert.deepEqual(phaseStores(-0, -(2 ** -149)), [-0]);
  assert.deepEqual(phaseStores(-0, -0), [-0]);
  assert.deepEqual(phaseStores(0, 2 ** -149), [0]);
  assert.deepEqual(phaseStores(2 ** -149, 0), [2 ** -149]);
  assert.deepEqual(phaseStores(0, 2 ** -126), [2 ** -126]);
});

test("phaseStores rounds before wrapping and writes only the sum and final phase", () => {
  assert.deepEqual(phaseStores(turn, turn), [2 * turn, turn]);
  assert.deepEqual(phaseStores(turn, 2 ** -23), [turn]);
  assert.deepEqual(phaseStores(turn, 2 ** -22), [turn + 2 ** -21, 2 ** -21]);
  assert.deepEqual(phaseStores(-0.5, 0.5), [0]);
  assert.deepEqual(phaseStores(-0.5, binary32("0x3effffff")), [-(2 ** -25), turn]);
  for (const [old, turns] of [[20, 3], [-20, -4]]) {
    const total = old + 1;
    let expected = total;
    for (let i = 0; i < Math.abs(turns); i++) expected = Math.fround(expected - Math.sign(turns) * turn);
    assert.notEqual(expected, Math.fround(((total % turn) + turn) % turn));
    assert.deepEqual(phaseStores(old, 1), [total, expected]);
  }
});

test("ncoSequence calls math on the updated phase and skips phase access on a rejected step", () => {
  for (const [path, step, math, link] of [
    ["sine", "e0478111", "f45e8111", "aa488111"], ["cosine", "b0488111", "c05d8111", "76498111"],
  ] as const) {
    const [first, rejected, last] = ncoSequence(0, path, [0.25, 0.5, -0.5, 0.25]);
    for (const [record, old, next] of [[first, "0000803e", "0000403f"], [last, "0000403f", "0000803f"]] as const) {
      const call = `${math}00${link}185d8311`;
      assert.equal(record.subarray(30, 65).toString("hex"), `a070821104${old}a070829104${next}${call}${next}`);
      assert.ok(!record.includes(Buffer.from(call + old, "hex")));
    }
    // Entry, return-address save/restore, then return +0 without calling math.
    assert.equal(rejected.subarray(0, -28).toString("hex"),
      `${step}0000008011205d8311a0708211000000bf` + "205d83910400008011205d83110400008011" +
      "000080110000008011205d831100000000");
    assert.deepEqual(rejected.subarray(-28), first.subarray(-28));
  }
  const [seeded] = ncoSequence(0x5a5a5a5a, "sine", [0.25, 0.5]);
  assert.equal(seeded.readUInt32LE(13), 0x118276a0);
  assert.equal(seeded.subarray(-28).toString("hex"), "c62cd84b0000403ffe2cd84b4207d94b4607d94b000080117e07d94b");
});

test("ncoTrials preserves the Python schedule's bytes and record boundaries", () => {
  const records = [...ncoTrials()];
  assert.equal(records.length, 304);
  const data = Buffer.concat(records);
  // From the former Python synthetic schedule, not stock probe output.
  assert.equal(data.length, 30708);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "ad12ccfd96629183698a66ca4652aee4e0a6f3f42021e1fa05c09ece68ffd2b3");

  const framed = createHash("sha256");
  const size = Buffer.alloc(4);
  const offsets = [0];
  let offset = 0;
  for (const record of records) {
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
    offset += record.length;
    offsets.push(offset);
  }
  assert.equal(framed.digest("hex"), "3fbac41d8e19307749310bf581e50cad394ed97c94e5a31315ed01d4fda01ff9");
  // Each path and seed starts with isolated math, then sequential phase steps.
  assert.deepEqual([0, 46, 76, 122, 152, 198, 228, 274, 304].map(i => offsets[i]),
    [0, 2898, 7677, 10575, 15354, 18252, 23031, 25929, 30708]);
});

test("checkNcoMath rejects changed accesses, calls, folds, links, samples, guards and lengths", () => {
  const [first, second, ...rest] = ncoTrials();
  const data = Buffer.concat([first, second, ...rest]);
  checkNcoMath(data);
  assert.throws(() => checkNcoMath(Buffer.concat([second, first, ...rest])), /NCO math trial 0 mismatch/);
  const call = data.indexOf(Buffer.from("f45e811100aa488111185d83110000403f", "hex"));
  assert.equal(call, 2946);
  for (const [trial, start, offsets] of [
    [0, 0, [0, 13]],
    [46, call, [-9, -5, -1, 0, 5, 13]],
    [46, call + 17, [17, 21, 25]],
    [46, call + 46, [0, 13]],
    [303, data.length, [-28, -24, -20, -16, -12, -8, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Uint8Array.from(data);
      bad[start + offset] ^= 1;
      assert.throws(() => checkNcoMath(bad), { message: `NCO math trial ${trial} mismatch` });
    }
  }
  assert.throws(() => checkNcoMath(data.subarray(0, -1)), /NCO math trial 303 mismatch/);
  assert.throws(() => checkNcoMath(Buffer.concat([data, Buffer.of(0)])), /unexpected data after final NCO math trial/);
});
