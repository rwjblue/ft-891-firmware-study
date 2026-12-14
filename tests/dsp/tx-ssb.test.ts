import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxSsb, syntheticTxSsbReport } from "../../tools/dsp/tx-ssb.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const f = Math.fround, quarter = f(Math.PI / 2), turn = 4 * quarter;
const report = syntheticTxSsbReport();
const prefix = report.subarray(0, 180);
// Independent Python tx_ssb_blocks lengths vary with the cache and phase wraps.
const lengths = [31211, 31179, 31193, 31211, 31179, 31193, 31053, 31211, 31161, 31211];
function block(index: number): Buffer {
  const start = lengths.slice(0, index).reduce((n, size) => n + size, prefix.length);
  return report.subarray(start, start + lengths[index]);
}

function word(address: number, value: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(bits(value))]);
}

function advance(phase: number, step: number): number {
  const sum = f(phase + step);
  return sum > turn ? f(sum - turn) : sum;
}

// Near the axes, use host sine of the double difference, not the DSP polynomial.
function axis(arg: number): number {
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  const n = Math.round(arg / Math.PI);
  return f((-1) ** n * Math.sin(arg - n * splitPi));
}

test("TX SSB advances both phases, signs the Y term and scales the rounded sum", () => {
  let phase = 0, prevX = 0, prevY = 0, dx = 0, dy = 0;
  let scaleFirstDiffers = false, unroundedSumDiffers = false;
  for (let i = 0; i < 8; i++) {
    const x = f(((17 * i + 3) % 67 - 33) / 83), y = f(((23 * i + 5) % 71 - 35) / 97);
    dx = f(f(x + f(f(.999) * dx)) - prevX);
    dy = f(f(y + f(f(.999) * dy)) - prevY);
    prevX = x;
    prevY = y;
    phase = advance(phase, quarter);
    const cos = axis(f(phase + quarter)), sin = axis(phase);
    for (const [index, sign] of [[0, 1], [3, -1]]) {
      const a = f(dx * cos), b = sign * f(dy * sin);
      const mixed = f(f(a + b) * f(.281));
      const trial = block(index), z = trial.subarray(-580 + 264, -580 + 392);
      assert.ok(trial.includes(word(0x91835bc8 + 4 * i, mixed)));
      assert.equal(z.readFloatLE(4 * (9 + i)), mixed); // All nine sections follow the mix.
      if (i === 0) {
        assert.deepEqual(z.subarray(0, 36), Buffer.alloc(36));
        assert.equal(Math.sign(mixed), -sign); // Y dominates, not the incoming cosine phase.
      }
      scaleFirstDiffers ||= mixed !== f(f(a * f(.281)) + f(b * f(.281)));
      unroundedSumDiffers ||= mixed !== f((a + b) * f(.281));
    }
  }
  assert.ok(scaleFirstDiffers && unroundedSumDiffers);
});

test("TX SSB replaces the setup fallback on zero but never restarts the two seeded oscillators", () => {
  const cold = block(0).subarray(-580);
  assert.equal(cold.readInt16LE(416), 0);
  assert.equal(cold.readFloatLE(420), 0);
  assert.equal(cold.readFloatLE(424), quarter);
  assert.equal(cold.readFloatLE(428), 2 ** -21);
  assert.equal(block(2).subarray(-580).readInt16LE(416), -150);
  const step = f(f(23300 * f(1 / 96000)) * f(2 * Math.PI));
  assert.notEqual(step, f(f(23300 / 96000) * f(2 * Math.PI)));
  let cosine = .625, sine = 1.125;
  for (const [index, command, offset, increment] of [
    [6, 186, -7.5, .25], [7, -70, -700, step], [8, -70, -700, step], [9, 0, 0, quarter],
  ]) {
    const trial = block(index), state = trial.subarray(-580);
    assert.equal(state.readInt16LE(416), command);
    assert.equal(state.readFloatLE(420), offset);
    assert.equal(state.readFloatLE(424), increment);
    assert.equal(trial.includes(word(0x91835de4, increment)), index === 7 || index === 9);
    for (let i = 0; i < 32; i++) {
      cosine = advance(cosine, increment);
      sine = advance(sine, increment);
    }
    assert.equal(state.readFloatLE(428), cosine);
    assert.equal(state.readFloatLE(432), sine);
  }
});

test("TX SSB rotates all three buffers, clamps after the ninth section and retains all nine histories", () => {
  const trial = block(6), state = trial.subarray(-580);
  assert.deepEqual(trial.subarray(13, 25), words(0x11826020, 0x11825f20, 0x11825fa0));
  assert.equal(state.readFloatLE(264), f(-30 / 83));
  assert.equal(state.readFloatLE(8), f(-30 / 97));
  // The second synthetic output combines section nine's second state and section eight's first.
  const pre = trial.indexOf(word(0x91825fa0, 127 / 128));
  const read = trial.indexOf(word(0x11825fa4, -1.25 + 15 / 1024));
  const post = trial.indexOf(word(0x91825fa0, .99));
  assert.ok(pre > 0 && read > pre && post > read);
  assert.deepEqual(state.subarray(136, 144), words(bits(.99), bits(-.99)));
  const changed = block(7).subarray(-580), silent = block(8).subarray(-580);
  const pending = Array.from({ length: 9 }, (_, i) => changed.readUInt32LE(484 + 8 * i));
  assert.equal(new Set(pending).size, 9);
  assert.deepEqual(silent.subarray(136, 172), words(...pending.reverse()));
});

test("checkTxSsb counts unit delays separately and rejects changed or rearranged coefficients", () => {
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "237db1667518e9c753fad44d1dd95c5ccb86e215dda34395abd2861cd197c5f2");
  assert.deepEqual(checkTxSsb(report), { syntheticBlocks: 10, stockBlocks: 0 });
  for (const at of [0, 107, 108, 179]) {
    const changed = Buffer.from(report);
    changed[at] ^= 1;
    assert.throws(() => checkTxSsb(changed), /TX SSB coefficients/);
  }
  for (const bad of [prefix.subarray(0, -1), report.subarray(180),
    Buffer.concat([prefix.subarray(108), prefix.subarray(0, 108), report.subarray(180)])]) {
    assert.throws(() => checkTxSsb(bad), /TX SSB coefficients/);
  }
});

test("checkTxSsb rejects damaged routing, links, state, order, guards and extent", () => {
  for (const [address, width, delta] of [
    [0x118123e0, 0, 21], [0x118320be, 2, 6], [0x11811a70, 0, 17], [0x118148b0, 0, 13],
    [0x118147e0, 0, 5], [0x11815ef4, 0, 13], [0x11835df0, 4, 5], [0x91835bc8, 4, 5],
    [0x11811aa8, 0, 25], [0x11832a38, 1, 5], [0x918310ac, 4, 5], [0x91826020, 4, 5],
  ]) {
    const at = block(0).indexOf(Buffer.concat([words(address), Buffer.of(width)]));
    assert.ok(at >= 0);
    const changed = Uint8Array.from(report);
    changed[prefix.length + at + delta] ^= 1;
    assert.throws(() => checkTxSsb(changed), /TX SSB block 0/);
  }
  const clamp = report.indexOf(word(0x91825fa0, .99));
  assert.ok(clamp > 0);
  const unclipped = Buffer.from(report);
  unclipped.writeFloatLE(127 / 128, clamp + 5);
  assert.throws(() => checkTxSsb(unclipped), /TX SSB block 6/);
  const changed = Buffer.from(report);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => checkTxSsb(changed), /TX SSB block 9/);
  const order = [0, 1, 2, 3, 4, 5, 7, 6, 8, 9];
  assert.throws(() => checkTxSsb(Buffer.concat([prefix, ...order.map(block)])), /TX SSB block 6/);
  assert.throws(() => checkTxSsb(report.subarray(0, -1)), /TX SSB block 9/);
  assert.throws(() => checkTxSsb(Buffer.concat([report, Buffer.of(0)])), /after final TX SSB block/);
});
