import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { apfSampleTrials, apfSine, checkApfSample } from "../../tools/dsp/apf-sample.ts";
import { fastTrig } from "../../tools/dsp/nco-math.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

const f = Math.fround;
const turn = f(2 * Math.PI);
const records = [...apfSampleTrials()];
const samples = records.slice(16, 33);
const guardedFilter = 2856, guardedTaps = 92;
const guards = 124 + 24 + guardedFilter + guardedTaps;
const result = (record: Buffer) => record.readFloatLE(record.length - guards - 4);

function call(pc: number, link: number, ...args: number[]) {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, 0x11835ce8, ...args)]);
}

test("0x11813dc0 follows sine, not cosine, and differs from fast NCO sine", () => {
  for (const x of [0, 0.5, 1.5, f(Math.PI / 2), 2.25, f(Math.PI), f(1.5 * Math.PI), turn]) {
    for (const angle of [x, -x]) {
      const [residue, y] = apfSine(angle);
      assert.ok(Math.abs(residue) <= f(Math.PI / 2));
      assert.ok(Math.abs(y - Math.sin(angle)) < 2 ** -23);
      assert.notEqual(y, fastTrig(angle, "cosine")[3]);
    }
  }
  assert.equal(apfSine(-0)[1], 0);
  assert.equal(apfSine(1.5)[1], f(Math.sin(1.5)));
  assert.equal(bits(apfSine(1.5)[1]) + 1, bits(fastTrig(1.5, "sine")[3]));
  assert.equal(apfSine(f(Math.PI))[1], -(f(Math.PI) - 3.140625 - f(Math.PI - 3.140625)));
  for (const x of [NaN, Infinity, 0.1, 2 ** -149, value(bits(turn) + 1)]) {
    assert.throws(() => apfSine(x), /APF angle/);
  }
});

test("the new phases feed three products; each selected FIR doubles its output", () => {
  // On the first call each queue loses its oldest sample. The third FIR
  // still runs for the unmatched selectors, but neither of the others does.
  const [a, b, c] = [0.5, 2.25, -0.75].map(x => f(Math.sin(x)));
  for (const [i, selector] of [1, 2, 3, 0, 4, 0x101].entries()) {
    const record = samples[i < 3 ? 3 * i : i + 6];
    let x = f(0.75 * a);
    if (i < 3) {
      const first = call(0x11814c10, i === 2 ? 0x11806474 : 0x118064a0, 0x1182c9a0 + 16 * i, bits(x));
      const y = f(-0.5 * selector / 8 - 0.25 / 4 + f(x * 0.75));
      const second = call(0x11814c10, 0x11806500, 0x1182c4e4 + 16 * i, bits(f(2 * y * b)));
      assert.ok(record.indexOf(first) > 0 && record.indexOf(first) < record.indexOf(second));
      x = 2 * f(0.125 * (2 * selector - 1) / 16 - 0.375 / 4 + f(f(2 * y * b) * 0.75));
    } else {
      x = f(x * b);
    }
    const z = f(x * c);
    assert.ok(record.includes(call(0x11814c10, 0x11806520, 0x1182ce5c, bits(z))));
    const final = 2 * f(-0.375 * 7 / 16 - 0.5 / 4 + f(z * 0.75));
    const gain = [1.7782794, 1.5848932, 1.4125376, 1, 1, 1][i];
    assert.equal(result(record), f(final * f(gain)));
  }
});

test("the three delay lines carry independently, and each step changes only its own sine argument", () => {
  const state = (record: Buffer) => record.subarray(-guardedTaps - guardedFilter + 4, -guardedTaps - 4);
  const indices = samples.slice(0, 3).map(row => [1252, 40, 2464].map(d => state(row).readUInt32LE(d + 12)));
  assert.deepEqual(indices, [[0, 2, 1], [1, 0, 2], [2, 1, 0]]);
  assert.equal(state(samples[2]).readFloatLE(1300 + 8), f(0.75 * f(Math.sin(0.5))));
  assert.notEqual(result(samples[0]), result(samples[12]));
  for (const [index, phases] of [
    [0.5, 2.25, -0.75], [0.75, 2.25, -0.75], [0.5, 0.75, -0.75], [0.5, 2.25, 0.5],
    [0.5, turn, f(f(f(21 - turn) - turn) - turn)],
  ].entries()) {
    const record = samples[index ? index + 12 : 0];
    for (const [j, x] of phases.entries()) {
      assert.equal(state(record).readFloatLE(16 + 8 * j), x);
      assert.ok(record.includes(call(0x11813dc0, [0x11806354, 0x118063c8, 0x11806430][j], bits(x))));
    }
  }
});

test("checkApfSample rejects changed order, link, argument, remainder, output, guard or length", () => {
  assert.equal(records.length, 66);
  const data = Buffer.concat(records);
  // Synthetic Python apf_sample_trials() with the existing NCO model weights, not probe output.
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "ed40d55ae7ba9370765a2842395452d9e969a0a48460a8d0496496c618f4e41c");
  assert.deepEqual(checkApfSample(data), { records: 66 });
  const rem = data.indexOf(call(0x11816a00, 0x11814c32, 3, 3));
  assert.ok(rem > 0);
  const wrapped = data.indexOf(call(0x11814c32, 0x11814c32, 0), rem);
  assert.ok(wrapped > rem);
  for (const at of [0, 5, 13, rem, rem + 5, rem + 13, rem + 17, wrapped + 13,
    data.length - guards - 1, data.length - guardedTaps, data.length - 1]) {
    const bad = Buffer.from(data);
    bad[at] ^= 1;
    assert.throws(() => checkApfSample(bad), /APF sample trial/);
  }
  assert.throws(() => checkApfSample(Buffer.concat([records[1], records[0], ...records.slice(2)])), /trial 0/);
  assert.throws(() => checkApfSample(data.subarray(0, -1)), /trial 65/);
  assert.throws(() => checkApfSample(Buffer.concat([data, Buffer.of(0)])), /trailing/);
});
