import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRtsTangent, rtsTangent, tangentTrials } from "../../tools/dsp/rts-tangent.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

// Match (105 - 45z + z²) tan(r) = r(105 - 10z) + O(r^9), z = r².
const f = Math.fround, quarter = f(Math.PI / 4);
const coefficients = [f(-10 / 105), f(1 / 105), f(-45 / 105)] as const;
const table = Buffer.alloc(20);
coefficients.forEach((c, i) => table.writeFloatLE(c, 4 * i));
for (let i = 0; i < 8; i++) table[12 + i] = Math.trunc(256 / (1 + (i + 0.5) / 8));
const trials = [...tangentTrials(table)];
const report = Buffer.concat([table, ...trials]);

test("tangent is odd off zero and changes sign across each tested pole", () => {
  assert.equal(trials.length, 160);
  for (const start of [0, 80]) {
    const magnitudes = new Set<number>();
    let reciprocals = 0;
    for (let i = start; i < start + 80; i += 2) {
      const pos = trials[i], neg = trials[i + 1];
      const x = pos.readFloatLE(13);
      magnitudes.add(x);
      assert.equal(pos.readUInt32LE(), 0x11813fe0);
      assert.equal(pos.readUInt32LE(9), start ? 0x11835c20 : 0x11835d20);
      assert.equal(neg.readFloatLE(13), -x);
      const y = pos.readFloatLE(pos.length - 24);
      assert.equal(neg.readFloatLE(neg.length - 24), x ? -y : 0);
      assert.ok(Math.abs(Math.atan(y) - Math.atan(Math.tan(x))) < 2 ** -19);
      if (pos.includes(words(0x11814184))) reciprocals++;
    }
    assert.equal(magnitudes.size, 40);
    assert.equal(reciprocals, 19);
    for (const k of [1, 2, 3, 4, 5, 6, 35, 65, 127, 233]) {
      for (const d of [-1, 0, 1]) assert.ok(magnitudes.has(value(bits(k * Math.PI / 4) + d)));
    }
  }
  for (const sign of [1, -1]) {
    assert.equal(rtsTangent(sign * 0, coefficients).result, 0);
    for (const k of [1, 3]) {
      const axis = bits(k * Math.PI / 2);
      const sides = [-1, 0, 1].map(d => rtsTangent(sign * value(axis + d), coefficients));
      assert.deepEqual(sides.map(t => t.fold), Array(3).fill(sign * k));
      assert.deepEqual(sides.map(t => Math.sign(t.result)), [sign, -sign, -sign]);
      for (const t of sides) {
        assert.equal(t.result, -t.ratio);
        assert.equal(t.dividend, 1);
        assert.equal(t.divisor, t.residue);
        assert.ok(Number.isFinite(t.result));
      }
    }
  }
  for (const x of [NaN, Infinity, -Infinity, 2 ** -149, 0.1, 10, -(2 ** 24)]) {
    assert.throws(() => rtsTangent(x, coefficients), /outside finite/);
  }
});

test("half addition can round up before truncation; clipping does not refold the angle", () => {
  for (const sign of [1, -1]) {
    const below = rtsTangent(sign * (quarter - 2 ** -24), coefficients);
    assert.equal(below.turns, sign * (0.5 - 2 ** -25));
    assert.equal(below.fold, sign);
    assert.equal(below.raw, -sign * quarter);
    assert.equal(rtsTangent(sign * (quarter - 2 ** -23), coefficients).fold, 0);
    const far = rtsTangent(sign * 4096.5, coefficients);
    assert.equal(far.fold, sign * 2608);
    assert.ok(Math.abs(far.raw - sign * (4096.5 - 1304 * Math.PI)) < 2 ** -23);
    assert.ok(Math.abs(far.raw - sign * (4096.5 - f(1304 * f(Math.PI)))) > 0.0001);
    for (const [k, fold] of [[35, 18], [65, 33], [127, 63], [233, 116]]) {
      const x = sign * f(k * Math.PI / 4);
      const t = rtsTangent(x, coefficients);
      assert.equal(t.fold, sign * fold);
      assert.equal(t.raw, f(x - sign * fold * Math.PI / 2));
      assert.ok(Math.abs(t.raw) > quarter);
      assert.equal(t.residue, Math.sign(t.raw) * quarter);
      for (const d of [-1, 1]) {
        const neighbor = rtsTangent(sign * value(bits(Math.abs(x)) + d), coefficients);
        assert.equal(neighbor.raw, neighbor.residue);
      }
    }
  }
});

test("the cubic correction order and the two half additions each change an operand", () => {
  // Independent truncated sine and cosine series, not the report's Padé table.
  const series = [f(-1 / 6), f(1 / 24), -0.5] as const;
  const x = quarter - 2 ** -23;
  // Round exact integer products at the scale of each term: 2^-24 for x and
  // its square, 2^-26 for 1/6 and 2^-27 for both following products.
  const units = x * 2 ** 24;
  const square = Math.round(units ** 2 / 2 ** 24);
  const scaled = Math.round(square * Math.round(2 ** 26 / 6) / 2 ** 23);
  const cubic = Math.round(units * scaled / 2 ** 24);
  const p = rtsTangent(x, series).dividend;
  assert.equal(p, f(x - cubic * 2 ** -27));
  assert.notEqual(p, f(x + f(f(f(x * x) * x) * series[0])));
  // At 1/4, adding the second half lands on a tie that rounds down to even.
  const half = Math.round((0.5 - 1 / 32 + 1 / 6144) * 2 ** 25);
  assert.equal(half % 4, 1);
  const q = rtsTangent(0.25, series).divisor;
  assert.equal(q, 0.5 + (half - 1) * 2 ** -25);
  assert.equal(bits(f(1 - 1 / 32 + 1 / 6144)), bits(q) + 1);
});

test("checkRtsTangent rejects changed tables, nested calls, operands, returns, guards and framing", () => {
  // The Python oracle uses an integer quotient and independently predicts all stack spills.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "5278c9e28b9aeca49240539d2a675220860666b2e6861dac44eb2136a6ef5401");
  assert.deepEqual(checkRtsTangent(report), { syntheticCalls: 160, stockCalls: 0 });
  const changed = Buffer.from(table);
  changed[3] ^= 1;
  assert.throws(() => checkRtsTangent(Buffer.concat([changed, ...tangentTrials(changed)])), /tables/);
  assert.throws(() => checkRtsTangent(report.subarray(0, 19)), /tables/);
  for (const [index, pc, fields] of [
    [1, 0x11813fe0, [16]], [9, 0x118173c0, [5, 9, 13, 17]], [9, 0x11816f80, [17, 21]],
    [58, 0x118140f0, [17, 21]], [58, 0x11814108, [17]], [59, 0x11810660, [5, 13, 17]],
    [9, 0x11814184, [13]], [58, 0x118141cc, [13]], [159, 0x118141e0, [5, 9, 16, 17, 21, 25]],
  ] as const) {
    const start = report.indexOf(trials[index]);
    const event = trials[index].indexOf(Buffer.concat([words(pc), Buffer.of(0)]));
    assert.ok(start >= 20 && event >= 0);
    for (const field of fields) {
      const bad = Uint8Array.from(report);
      bad[start + event + field] ^= 0x80;
      assert.throws(() => checkRtsTangent(bad), { message: `RTS tangent trial ${index} mismatch` });
    }
  }
  for (const offset of [24, 20, 16, 8]) {
    const bad = Uint8Array.from(report);
    bad[bad.length - offset] ^= 1;
    assert.throws(() => checkRtsTangent(bad), /trial 159 mismatch/);
  }
  const swapped = trials.toSpliced(0, 2, trials[1], trials[0]);
  assert.throws(() => checkRtsTangent(Buffer.concat([table, ...swapped])), /trial 0 mismatch/);
  assert.throws(() => checkRtsTangent(report.subarray(0, -1)), /trial 159 mismatch/);
  assert.throws(() => checkRtsTangent(Buffer.concat([report, Buffer.of(0)])), /trailing RTS tangent/);
});
