import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxFm, txFmTrials } from "../../tools/dsp/tx-fm.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const blocks = [...txFmTrials()];
const IMAGE = 460; // Guarded X/Y/Z, command, state and stack guards.
const f = Math.fround, quarter = f(Math.PI / 2), turn = 4 * quarter;
const stepCall = Buffer.concat([words(0x118148b0), Buffer.of(0), words(0x1181224c, 0x11835cd0, 0x11835dd8)]);
const stepReturn = Buffer.concat([words(0x1181224c), Buffer.of(0), words(0x1181224c, 0x11835cd0)]);

function advance(phase: number, step: number): number {
  if (step < 0) return phase;
  const sum = f(phase + step);
  return sum > turn ? f(sum - turn) : sum;
}

test("zero deviation produces a quarter-turn carrier even on changing signed inputs", () => {
  const image = blocks[0].subarray(-IMAGE);
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  let phase = 0;
  for (let i = 0; i < 32; i++) {
    phase = advance(phase, quarter);
    assert.equal(image.readFloatLE(8 + 4 * i), f(((17 * i + 3) % 67 - 33) / 37));
    // At these axes host sine of the reduced argument suffices, independently of the fast polynomial.
    const arg = f(phase + quarter), n = Math.round(arg / Math.PI);
    const sample = f((-1) ** n * Math.sin(arg - n * splitPi));
    assert.equal(image.readFloatLE(264 + 4 * i), f(sample * f(0.07315)));
  }
  assert.equal(image.readFloatLE(436), 2 ** -21);
});

test("TX FM carries phase through command changes, silence and rejected negative steps", () => {
  // Exact dyadic controls for the separately rounded gain, turns and radians conversions.
  const commands = [0, 220, 220, 0, 220, 476, 476, -1024];
  const gain220 = 3312941 / 2 ** 9, inc220 = 14210267 / 2 ** 25, inc476 = 15372927 / 2 ** 24;
  const gains = [0, gain220, gain220, 0, -7.5, 14000, 14000, -15420235 / 2 ** 9];
  const increments = [0, inc220, inc220, 0, 0.25, inc476, inc476, -16535585 / 2 ** 23];
  assert.notEqual(gain220, f(220 * 500 / 17));
  assert.notEqual(inc220, f(f(gain220 / 96000) * turn));
  let phase = 0, scaleDifferences = 0;
  const rejected = [];
  for (const [i, block] of blocks.entries()) {
    const image = block.subarray(-IMAGE), inc = increments[i];
    if (i === 4) phase = 5 / 8;
    const oldPhase = phase;
    assert.equal(image.readInt16LE(404), commands[i]);
    assert.equal(image.readInt16LE(424), commands[i]);
    assert.equal(image.readFloatLE(428), gains[i]);
    assert.equal(image.readFloatLE(432), inc);
    let offset = 0;
    for (let j = 0; j < 32; j++) {
      const x = i % 4 === 2 ? 0 : f(((17 * j + 3) % 67 - 33) / 37);
      const step = f(quarter + f(f(x * f(1.4)) * inc));
      if (i === 1 && j === 3) assert.notEqual(step, f(quarter + f(f(x * inc) * f(1.4))));
      const call = block.indexOf(stepCall, offset), ret = block.indexOf(stepReturn, call);
      assert.ok(call >= offset && ret > call);
      assert.equal(block.readFloatLE(call + stepCall.length), step);
      const carrier = block.readFloatLE(ret + stepReturn.length);
      phase = advance(phase, step);
      if (step < 0) {
        rejected.push([i, j]);
        assert.equal(carrier, 0);
        assert.equal(ret - call, stepCall.length + 4 + 2 * 9); // Only the stack save and reload.
      } else {
        assert.ok(Math.abs(carrier - Math.cos(phase)) < 1e-6);
      }
      const output = image.readFloatLE((i < 4 ? 264 : 8) + 4 * j);
      assert.equal(output, f(carrier * f(0.07315)));
      if (output !== f(carrier * 0.07315)) scaleDifferences++;
      offset = ret + stepReturn.length + 4;
    }
    assert.equal(image.readFloatLE(436), phase);
    if (i % 4 === 2) assert.equal(phase - oldPhase, 2 ** -18);
  }
  assert.deepEqual(rejected, [7, 11, 15, 19, 23, 27, 31].map(j => [7, j]));
  assert.ok(scaleDifferences > 0);
});

test("checkTxFm rejects changed routing, deviation, links, carry, guards, block order and length", () => {
  const report = Buffer.concat(blocks);
  // Independent Python tx_fm_blocks predictions for both synthetic sequences.
  assert.equal(blocks.length, 8);
  assert.equal(report.length, 48296);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "45bbc5c2f73c3c1618a15bdd1d06f2a2c17e654956ba118223ae4ac24aa192b8");
  checkTxFm(report);
  for (const [address, width, offset] of [
    [0x118120cc, 0, 13], [0x118120cc, 0, 17], [0x118320bc, 2, 6], [0x91835dcc, 2, 5],
    [0x91835dd4, 4, 5], [0x118148b0, 0, 5], [0x118148b0, 0, 17], [0x11835dd8, 4, 5],
    [0x11815dc0, 0, 13], [0x1181224c, 0, 13], [0x91826020, 4, 5],
  ]) {
    const at = report.indexOf(Buffer.concat([words(address), Buffer.of(width)]));
    assert.ok(at >= 0);
    const bad = Uint8Array.from(report);
    bad[at + offset] ^= 1;
    assert.throws(() => checkTxFm(bad), /TX FM block/);
  }
  for (const offset of [136, 426, 436, IMAGE - 1]) {
    const bad = Buffer.from(report);
    bad[bad.length - IMAGE + offset] ^= 1;
    assert.throws(() => checkTxFm(bad), /TX FM block 7/);
  }
  assert.throws(() => checkTxFm(Buffer.concat(blocks.toSpliced(1, 2, blocks[2], blocks[1]))), /TX FM block 1/);
  assert.throws(() => checkTxFm(report.subarray(0, -1)), /TX FM block 7/);
  assert.throws(() => checkTxFm(Buffer.concat([report, Buffer.of(0)])), /after final TX FM block/);
});
