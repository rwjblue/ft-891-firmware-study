import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRtsCosine, cosineTrials, rtsCosine } from "../../tools/dsp/rts-cosine.ts";

// Start with the degree-11 sine series in units of 1/11!. For the correction
// after r³, replace -z^4 by -6z³ + 13z² - 12z + 4 (same value and slope at 1, 2).
const f = Math.fround;
const coefficients = [f(104 / 39916800), f(-7907 / 39916800), f(332628 / 39916800), f(-6652796 / 39916800)] as const;
const table = Buffer.alloc(16);
coefficients.forEach((c, i) => table.writeFloatLE(c, 4 * i));
const trials = [...cosineTrials(table)];
const report = Buffer.concat([table, ...trials]);
const pi = f(Math.PI);

function neighbor(x: number, delta: number): number {
  const view = new DataView(new ArrayBuffer(4));
  view.setFloat32(0, x);
  view.setUint32(0, view.getUint32(0) + delta);
  return view.getFloat32(0);
}

test("RTS cosine is even, separates both sine signs and covers all four quadrants on two stacks", () => {
  assert.equal(trials.length, 128);
  for (const start of [0, 64]) {
    const angles = new Set<number>();
    const quadrants = new Set<number>();
    let linkedPairs = 0;
    for (let i = start; i < start + 64; i += 2) {
      const positive = trials[i], negative = trials[i + 1];
      const x = positive.readFloatLE(13);
      assert.ok(x >= 0 && !Object.is(x, -0));
      assert.equal(negative.readFloatLE(13), -x);
      assert.equal(positive.readUInt32LE(), 0x11813960);
      assert.equal(positive.readUInt32LE(9), start ? 0x11835c20 : 0x11835d20);
      assert.deepEqual(positive.subarray(17), negative.subarray(17));
      assert.equal(positive.length, x === 0 ? 284 : x < pi ? 379 : 499);
      if (x >= pi) linkedPairs++;
      angles.add(x);
      if (x > 0 && x < 2 * Math.PI) quadrants.add(Math.floor(x * 2 / Math.PI));
      const y = positive.readFloatLE(positive.length - 96);
      assert.ok(Math.abs(y - Math.cos(x)) < 2 ** -23, `cosine at ${x}`);
      assert.ok(Math.abs(Math.abs(y) - Math.abs(Math.sin(x))) > 0.003, `sine at ${x}`);
      assert.deepEqual(rtsCosine(x, coefficients), rtsCosine(-x, coefficients));
    }
    assert.equal(linkedPairs, 21);
    assert.equal(angles.size, 32);
    assert.deepEqual(quadrants, new Set([0, 1, 2, 3]));
    for (const k of [1, 2, 3, 4, 5, 8]) {
      for (const delta of [-1, 0, 1]) assert.ok(angles.has(neighbor(k * Math.PI / 2, delta)));
    }
  }
});

test("the quarter-turn zero and the π cutoff use the unshifted magnitude", () => {
  for (const sign of [1, -1]) {
    assert.equal(rtsCosine(sign * 0, coefficients)[3], 1);
    for (const delta of [-1, 0, 1]) {
      const [, n, r, sample] = rtsCosine(sign * neighbor(pi / 2, delta), coefficients);
      const expected = delta ? -delta * 2 ** -23 : 0;
      assert.deepEqual([n, r, sample], [1, expected, expected]);
    }
    assert.notEqual(f(Math.cos(sign * pi / 2)), 0);
    assert.deepEqual(rtsCosine(sign * neighbor(pi, -1), coefficients).slice(0, 2), [1.5, 1]);
    assert.deepEqual(rtsCosine(sign * pi, coefficients).slice(0, 2), [1.5, 2]);
    assert.deepEqual(rtsCosine(sign * 2 * pi, coefficients).slice(0, 2), [2.5, 3]);
    assert.deepEqual(rtsCosine(sign * 4 * pi, coefficients).slice(0, 2), [4.5, 5]);
  }
  for (const x of [NaN, Infinity, -Infinity, 0.1, 2 ** -149, -8192]) {
    assert.throws(() => rtsCosine(x, coefficients), /finite RTS cosine/);
  }
});

test("split π preserves the multi-turn residual and rounding the correction first matters", () => {
  const [, n, r] = rtsCosine(-4096.5, coefficients);
  // Use the double-precision reference difference for this particular input.
  assert.equal(n, 1304);
  assert.equal(r, f(4096.5 - 1303.5 * Math.PI));
  assert.ok(Math.abs(r - (4096.5 - f(1303.5 * pi))) > 0.0001);
  for (const x of [0.28125, 5.953125]) {
    const [, , arg, y] = rtsCosine(x, coefficients);
    const z = f(arg * arg);
    const p = coefficients.reduce((a, b) => f(f(z * a) + b));
    assert.notEqual(y, f(arg + f(f(arg * z) * p)));
    assert.notEqual(y, f(arg * (1 + z * p)));
  }
});

test("the -5.5 call sends +5.5 to truncation, stores +5 and returns +0.5 from the nested split", () => {
  const row = trials[19];
  assert.equal(row.readFloatLE(13), -5.5);
  const call = row.subarray(96);
  assert.equal(call.readUInt32LE(), 0x118173c0);
  assert.equal(call.readUInt32LE(5), 0x11813a04);
  assert.equal(call.readFloatLE(13), 5.5);
  assert.equal(call.readUInt32LE(21), 2);
  assert.equal(call.readUInt32LE(34), 0x11816f80);
  assert.equal(call.readUInt32LE(39), 0x118173cc);
  assert.equal(call.readFloatLE(47), 5.5);
  assert.equal(call.readUInt32LE(51), 0x11835cdc);
  assert.equal(call.readUInt32LE(59), 0x91835cdc);
  assert.equal(call.readFloatLE(64), 5);
  assert.equal(call.readFloatLE(81), 0.5);
  assert.equal(call.readUInt32LE(85), 0x11835cdc);
  assert.equal(call.readUInt32LE(103), 0x11813a04);
  assert.equal(call.readFloatLE(116), 5);
  assert.equal(call.readUInt32LE(120), 0x11813ae8);
  assert.equal(call.readFloatLE(145), f(5.5 - 1.5 * Math.PI));
});

test("checkRtsCosine authenticates coefficients and rejects changed boundaries, reads, results and guards", () => {
  assert.equal(report.length, 58228);
  // Synthetic Python cosine_trials(), including the independently constructed table prefix.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "45fc6d45d8f1f85e2054935112496b0fc0fd78fa0c40281eb9762bc893e3703d");
  assert.deepEqual(checkRtsCosine(report), { syntheticCalls: 128, stockCalls: 0 });
  const changed = Buffer.from(table);
  changed[1] ^= 1;
  assert.throws(() => checkRtsCosine(Buffer.concat([changed, ...cosineTrials(changed)])), /coefficients/);
  assert.throws(() => checkRtsCosine(report.subarray(0, 15)), /coefficients/);
  for (const [index, fields] of [
    [1, [16, 21]], // -0 sign and saved register width
    [19, [101, 105, 109, 113, 117, 147, 160, 177, 199, 237, 241, 250, 258, 259]],
    [30, [286]], // +0 return sign at π/2
    [127, [403, 407, 483, 491]], // result, both guards and errno on second stack
  ] as const) {
    const start = report.indexOf(trials[index]);
    assert.ok(start >= 16);
    for (const field of fields) {
      const bad = Uint8Array.from(report);
      bad[start + field] ^= 0x80;
      assert.throws(() => checkRtsCosine(bad), { message: `RTS cosine trial ${index} mismatch` });
    }
  }
  const swapped = trials.toSpliced(0, 2, trials[1], trials[0]);
  assert.throws(() => checkRtsCosine(Buffer.concat([table, ...swapped])), /trial 0 mismatch/);
  assert.throws(() => checkRtsCosine(report.subarray(0, -1)), /trial 127 mismatch/);
  assert.throws(() => checkRtsCosine(Buffer.concat([report, Buffer.of(0)])), /trailing RTS cosine/);
});
