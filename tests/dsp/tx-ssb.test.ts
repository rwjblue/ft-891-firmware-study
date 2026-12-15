import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxSsb, syntheticTxSsbReport } from "../../tools/dsp/tx-ssb.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const f = Math.fround, quarter = f(Math.PI / 2), turn = 4 * quarter;
const report = syntheticTxSsbReport();
const prefix = report.subarray(0, 180);
// Lengths from the former Python model vary with the cache and phase wraps.
const lengths = [31211, 31179, 31193, 31211, 31179, 31193, 31053, 31211, 31161, 31211];
function block(index: number): Buffer {
  const start = lengths.slice(0, index).reduce((n, size) => n + size, prefix.length);
  return report.subarray(start, start + lengths[index]);
}

function word(address: number, value: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(bits(value))]);
}

function half(address: number, value: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(2), words(value).subarray(0, 2)]);
}

function expectEvent(data: Buffer, event: Buffer, start = 0): number {
  const at = data.indexOf(event, start);
  assert.ok(at >= start, `missing ${event.toString("hex")} at or after byte ${start}`);
  return at + event.length;
}

function flipEventByte(address: number, width: number, delta: number): Buffer {
  const at = block(0).indexOf(Buffer.concat([words(address), Buffer.of(width)]));
  assert.ok(at >= 0);
  const changed = Buffer.from(report);
  changed[prefix.length + at + delta] ^= 1;
  return changed;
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
        const entry = Buffer.concat([words(0x118123e0), Buffer.of(0),
          words(0x11815c7a, 0x11835d08, 0x11825f20, 0x11825fa0, 0x11826020)]);
        assert.deepEqual(trial.subarray(0, entry.length), entry);
        let pos = entry.length;
        for (const event of [word(0x11825f20, x), word(0x118333d4, x), word(0x11825fa0, y), word(0x118333dc, y),
          word(0x91835de8, quarter), word(0x91835dec, quarter), word(0x91835bc8, mixed)]) {
          pos = expectEvent(trial, event, pos);
        }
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
  const cache = 0x11835ddc, shift = 0x118320be, storeCache = 0x91835ddc;
  expectEvent(block(0), Buffer.concat([half(cache, -150), half(shift, 0)]));
  expectEvent(block(0), Buffer.concat([half(shift, 0), half(storeCache, 0), word(0x91835de0, 0), word(0x91835de4, quarter)]));
  expectEvent(block(1), Buffer.concat([half(cache, 0), half(shift, 0)]));
  assert.ok(!block(1).includes(half(storeCache, 0)));
  expectEvent(block(2), Buffer.concat([half(storeCache, -150), word(0x91835de0, -1500)]));
  expectEvent(block(6), word(0x11835de4, .25));
  expectEvent(block(6), word(0x91835de8, .875));
  expectEvent(block(6), word(0x91835dec, 1.375));
  expectEvent(block(7), Buffer.concat([half(cache, 186), half(shift, -70)]));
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
    const refresh = index === 7 || index === 9;
    assert.equal(trial.includes(word(0x91835de4, increment)), refresh);
    assert.equal(trial.includes(half(storeCache, command)), refresh);
    if (index > 6) {
      const prev = block(index - 1).subarray(-580);
      for (const [address, phase] of [[0x11835de8, cosine], [0x11835dec, sine]]) {
        const firstRead = expectEvent(trial, Buffer.concat([words(address), Buffer.of(4)]));
        assert.equal(trial.readFloatLE(firstRead), phase);
      }
      for (const [address, offset] of [[0x118333d0, 452], [0x118333d8, 460]]) {
        const dc = prev.subarray(offset, offset + 8);
        expectEvent(trial, Buffer.concat(Array.from(dc, (byte, i) =>
          Buffer.concat([words(address + i), Buffer.of(1, byte)]))));
      }
    }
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
  let pos = 0;
  for (let i = 0; i < 9; i++) {
    const [src, dst] = i % 2 ? [0x11835c48, 0x11835bc8] : [0x11835bc8, 0x11835c48];
    pos = expectEvent(trial, words(src, 0x11832a38 + 12 * i, 0x11832aa8 + 8 * i,
      0x11831068 + 8 * i, i === 8 ? 0x11825fa0 : dst, 32), pos);
  }
  // Section nine adds its second state to section eight's first output.
  const raw = [127 / 128, -1.25 + 15 / 1024];
  for (const address of [0x91825fa0, 0x11825fa0]) {
    pos = expectEvent(trial, Buffer.concat(raw.map((value, i) => word(address + 4 * i, value))), pos);
  }
  pos = expectEvent(trial, word(0x91825fa0, .99), pos);
  expectEvent(trial, word(0x91825fa4, -.99), pos);
  assert.deepEqual(state.subarray(136, 144), words(bits(.99), bits(-.99)));
  const changed = block(7).subarray(-580), silent = block(8).subarray(-580);
  const pending = Array.from({ length: 9 }, (_, i) => changed.readUInt32LE(484 + 8 * i));
  assert.equal(new Set(pending).size, 9);
  assert.deepEqual(silent.subarray(136, 172), words(...pending.reverse()));
});

test("checkTxSsb pins the synthetic report and counts its ten unit-delay blocks separately", () => {
  assert.equal(report.length, 311982);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "237db1667518e9c753fad44d1dd95c5ccb86e215dda34395abd2861cd197c5f2");
  assert.equal(framedRecordSha256([prefix, ...lengths.map((_, index) => block(index))]),
    "c0f15b94a85efb73c2b42f4a4cdbc9d1a019c747df7d7ab01d5d659eb558b742");
  assert.deepEqual(checkTxSsb(report), { syntheticBlocks: 10, stockBlocks: 0 });
});

test("checkTxSsb rejects changed, rearranged or non-stock coefficients", () => {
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

test("checkTxSsb rejects all 18 damaged reports from the former Python controls", () => {
  const alternate = syntheticTxSsbReport({ firstSectionFeedback: true });
  const mismatched = Buffer.concat([prefix, alternate.subarray(prefix.length)]);
  for (const [bytes, hash] of [
    [alternate, "0c9473bf83ff82c72eb1cb5416afdb32ccd8da05ce6d673cf82e42798a27bd82"],
    [mismatched, "313875512d28cdebc1cb4c72bee21f87f627eae83173a2172315f168b8268957"],
  ] as const) {
    assert.equal(bytes.length, 311982);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
  }
  const cases: [Buffer, RegExp][] = [[alternate, /TX SSB coefficients/], [mismatched, /TX SSB block 0/]];
  for (const [address, width, delta] of [
    [0x118123e0, 0, 17], [0x118320be, 2, 6], [0x11811a70, 0, 17], [0x118148b0, 0, 5],
    [0x118147e0, 0, 13], [0x118124e0, 0, 13], [0x91835bc8, 4, 5], [0x11811aa8, 0, 25],
    [0x11832aa8, 1, 5], [0x918310ac, 4, 5], [0x91826020, 4, 5], [0x11815c7a, 0, 9],
  ]) cases.push([flipEventByte(address, width, delta), /TX SSB block 0/]);
  const damaged = Buffer.from(report);
  damaged[damaged.length - 1] ^= 1;
  const reversed = Buffer.concat([prefix, ...lengths.map((_, i) => block(lengths.length - 1 - i))]);
  cases.push([damaged, /TX SSB block 9/], [report.subarray(0, -1), /TX SSB block 9/],
    [Buffer.concat([report, Buffer.of(0)]), /after final TX SSB block/], [reversed, /TX SSB block 0/]);
  assert.equal(cases.length, 18);
  // Fingerprint the exact legacy payloads with a little-endian length before each report.
  assert.equal(framedRecordSha256(cases.map(([bytes]) => bytes)),
    "1c4de685e7ab2698d97804a30816dc819bb30e8b0faec1aae17896d543bc1ad6");
  for (const [index, [bytes, error]] of cases.entries()) {
    assert.throws(() => checkTxSsb(bytes), error, `legacy damaged report ${index}`);
  }
});

test("checkTxSsb rejects other damaged routing, links, state, clamp and block order", () => {
  for (const [address, width, delta] of [
    [0x118123e0, 0, 21], [0x118148b0, 0, 13], [0x118147e0, 0, 5],
    [0x11815ef4, 0, 13], [0x11835df0, 4, 5], [0x11832a38, 1, 5],
  ]) assert.throws(() => checkTxSsb(flipEventByte(address, width, delta)), /TX SSB block 0/);
  const clamp = report.indexOf(word(0x91825fa0, .99));
  assert.ok(clamp > 0);
  const unclipped = Buffer.from(report);
  unclipped.writeFloatLE(127 / 128, clamp + 5);
  assert.throws(() => checkTxSsb(unclipped), /TX SSB block 6/);
  const order = [0, 1, 2, 3, 4, 5, 7, 6, 8, 9];
  assert.throws(() => checkTxSsb(Buffer.concat([prefix, ...order.map(block)])), /TX SSB block 6/);
});
