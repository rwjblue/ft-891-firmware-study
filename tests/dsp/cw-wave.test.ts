import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  changeSamples, checkCwWaves, checkCwWavesReport, gainSamples, raisedCosineTable, waveBlocks,
} from "../../tools/dsp/cw-wave.ts";

const curve = raisedCosineTable();
const exact = Float32Array.from(curve.with(1, 1 / 4096)); // Same synthetic alteration as test_dsp_wave.py.
const shapes = [1, 2, 3, 4];
const blockBytes = 130;
const f = Math.fround;

function rampReport(table: ArrayLike<number>): Buffer {
  const blocks: Buffer[] = [];
  for (const varied of [false, true]) {
    for (const shape of shapes) {
      for (const nextShape of shapes) {
        for (const down of [true, false]) blocks.push(...waveBlocks(table, shape, down, { varied, nextShape }));
      }
    }
  }
  return Buffer.concat(blocks);
}

function curvePayload(table: ArrayLike<number>): Buffer {
  const bytes = Buffer.alloc(4 * table.length);
  for (let i = 0; i < table.length; i++) bytes.writeFloatLE(table[i], 4 * i);
  return bytes;
}

const report = rampReport(curve);
const payload = curvePayload(curve);

test("gainSamples uses the explicit curve, but shape 1 never reads it", () => {
  assert.equal(curve.length, 99);
  assert.equal(curve[0], 0);
  assert.deepEqual(curve.slice(96), [1, 1, 1]);
  for (let i = 0; i < 96; i++) {
    assert.ok(curve[i] < curve[i + 1], `curve not strictly increasing at ${i}`);
  }
  for (let i = 0; i <= 96; i++) {
    assert.equal(curve[i], f(Math.sin(Math.PI * i / 192) ** 2));
  }
  assert.equal(gainSamples(2, true, exact)[1], 1 / 8192);
  assert.notEqual(gainSamples(2, true)[1], 1 / 8192);
  assert.equal(changeSamples(1, 2, true, exact)[33], 1 / 8192);
  assert.deepEqual(gainSamples(1, true, []), gainSamples(1, true));
  assert.throws(() => gainSamples(2, true, exact.subarray(1)), /Expected 99 CW curve entries/);
  assert.throws(() => changeSamples(1, 2, false, exact.subarray(1)), /Expected 99 CW curve entries/);
});

test("gainSamples preserves arithmetic and interpolation rounding and stable endpoints", () => {
  for (const [shape, blocks, attack, release] of [[1, 14, 434, 433], [2, 6, 190, 188], [3, 12, 378, 374], [4, 18, 566, 560]]) {
    for (const [down, endpoint] of [[true, attack], [false, release]] as const) {
      const gains = gainSamples(shape, down);
      assert.equal(gains.length, 32 * blocks);
      assert.equal(gains.indexOf(Number(down)) + 1, endpoint);
      assert.ok(gains.slice(endpoint).every(gain => gain === Number(down)));
      assert.ok(gains.every(x => x === f(x)));
      const ramp = gains.slice(0, endpoint - 1);
      const sorted = [...ramp].sort((a, b) => (down ? a - b : b - a));
      assert.deepEqual(ramp, sorted);
      if (shape !== 1) {
        assert.equal(gains[0], down ? 0 : curve[95]);
        assert.ok(gains.every(x => x >= 0 && x <= 1));
      }
    }
  }
  // Rollover at block end reloads old substep.
  for (const [shape, offset, attackIdx, releaseIdx, fraction] of [
    [2, 32, 16, 78, 1 / 2],
    [3, 32, 8, 86, 3 / 4],
    [4, 96, 16, 78, 5 / 6],
    [4, 32, 5, 89, 2 / 6],
  ] as const) {
    for (const [down, i, t] of [[true, attackIdx, fraction], [false, releaseIdx, 1 - fraction]] as const) {
      const expected = (1 - t) * curve[i] + t * curve[i + 1];
      const actual = gainSamples(shape, down)[offset];
      assert.ok(Math.abs(actual - expected) < 1e-7);
    }
  }
  const attack = gainSamples(1, true), release = gainSamples(1, false);
  for (let i = 0; i < 433; i++) assert.equal(attack[i], f((attack[i - 1] ?? 0) + 1 / 432));
  for (let i = 0; i < 432; i++) assert.equal(release[i], f((release[i - 1] ?? 1) - 1 / 432));
  assert.ok(attack[431] < 1 && attack[432] > 1);
  assert.ok(release[431] > 0 && release[431] < 1 / 432);
  const sample = gainSamples(4, true)[5];
  assert.equal(sample, f(5 * f(curve[1] * f(1 / 6))));
  assert.notEqual(sample, f(5 * curve[1] / 6));
});

test("changeSamples keeps the old substep and the independent arithmetic position", () => {
  for (const down of [true, false]) {
    for (const shape of shapes) assert.deepEqual(changeSamples(shape, shape, down), gainSamples(shape, down).slice(0, 64));
    assert.deepEqual(changeSamples(4, 1, down).slice(32), gainSamples(1, down).slice(0, 32));
  }
  // The attack ends block one at index 8, substep 3. At N=2 the first gain
  // overshoots entry 9, then rolls over.
  const attack = changeSamples(3, 2, true);
  assert.deepEqual(attack.slice(0, 32), gainSamples(3, true).slice(0, 32));
  assert.ok(Math.abs(attack[32] - (curve[8] + 1.5 * (curve[9] - curve[8]))) < 1e-8);
  assert.ok(attack[32] > curve[9]);
  assert.equal(attack[33], curve[9]);
  // Release 4 → 2 counts down from the saved substep 4, rather than clamping to N=2.
  const release = changeSamples(4, 2, false);
  assert.ok(Math.abs(release[32] - (2 * curve[90] - curve[89])) < 1e-7);
  assert.equal(release[34], curve[90]);
  // Shape 1 seeds release substep 2, not shape 4's 6.
  const fromArithmetic = changeSamples(1, 4, false);
  assert.ok(Math.abs(fromArithmetic[32] - (curve[94] + (curve[95] - curve[94]) / 3)) < 1e-7);
});

test("waveBlocks clears the flag on the final stable ramp block, then passes or zeros", () => {
  for (const [shape, count] of [[1, 14], [2, 6], [3, 12], [4, 18]]) {
    for (const down of [true, false]) {
      for (const varied of [false, true]) {
        const blocks = [...waveBlocks(curve, shape, down, { varied })];
        assert.ok(blocks.every(block => block.length === blockBytes));
        assert.deepEqual(blocks.map(block => block.readUInt16LE(128)), [...Array(count - 1).fill(1), 0, 0]);
        const hold = blocks[count];
        for (let i = 0; i < 32; i++) {
          assert.equal(hold.readFloatLE(4 * i), !down ? 0 : varied ? (1 + (11 * count + i) % 31) / 32 : 1);
        }
        const changed = [...waveBlocks(curve, shape, down, { varied, nextShape: shape % 4 + 1 })];
        assert.deepEqual(changed.map(block => block.readUInt16LE(128)), [1, 1]);
      }
    }
  }
});

test("CW ramps reports match Python wave_blocks byte digests for both synthetic curves", () => {
  // Independent tools/dsp_wave_model.py at af50d58c, in test_dsp_wave.py order, not a stock trace.
  for (const [bytes, table, digest] of [
    [report, curve, "94631de735a360aea20899228ff54409c66641defd0fe7c756574898169b899a"],
    [rampReport(exact), exact, "65ce5b11c525671965da814360181ff17c450941bf92c235966b93df7c4bc487"],
  ] as const) {
    assert.equal(bytes.length, 312 * blockBytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
    checkCwWaves(Uint8Array.from(bytes), table);
  }
});

test("checkCwWaves rejects damaged samples, both flag bytes, reordered blocks, wrong curves and lengths", () => {
  const start = "CW ramp mismatch: shape=1 next_shape=1 down=True varied=False block 0";
  const change = "CW ramp mismatch: shape=1 next_shape=2 down=True varied=False block 1";
  const end = "CW ramp mismatch: shape=4 next_shape=4 down=False varied=True block 18";
  for (const [offset, message] of [
    [0, start], [128, start], [129, start],
    [14 * blockBytes, "CW ramp mismatch: shape=1 next_shape=1 down=True varied=False block 14"],
    [31 * blockBytes, change],
    [156 * blockBytes, "CW ramp mismatch: shape=1 next_shape=1 down=True varied=True block 0"],
    [report.length - 1, end],
  ] as const) {
    const damaged = Buffer.from(report);
    damaged[offset] ^= 1;
    assert.throws(() => checkCwWaves(damaged, curve), { message });
  }
  const swapped = Buffer.concat([report.subarray(blockBytes, 2 * blockBytes), report.subarray(0, blockBytes), report.subarray(2 * blockBytes)]);
  assert.throws(() => checkCwWaves(swapped, curve), { message: start });
  assert.throws(() => checkCwWaves(report.subarray(0, -1), curve), { message: end });
  assert.throws(() => checkCwWaves(Buffer.concat([report, Buffer.of(0)]), curve), { message: "Unexpected trailing CW ramp data" });
  assert.throws(() => checkCwWaves(report, curve.with(1, 0)), { message: change });
  for (const invalid of [undefined, curve.slice(1), [...curve, 1]]) {
    assert.throws(() => Reflect.apply(checkCwWaves, undefined, [report, invalid]), /Expected 99 CW curve entries/);
  }
});

test("checkCwWavesReport accepts the offset binary32le curve and reports only synthetic blocks", () => {
  const bytes = Buffer.concat([payload, report]);
  assert.equal(payload.length, 396);
  assert.equal(report.length, 40_560);
  assert.equal(bytes.length, 40_956);
  const padded = new Uint8Array(bytes.length + 2).fill(0xff);
  padded.set(bytes, 1);
  assert.deepEqual(Object.entries(checkCwWavesReport(padded.subarray(1, -1))),
    [["syntheticBlocks", 312], ["stockBlocks", 0]]);
});

test("checkCwWavesReport binds all curve bytes even when the explicit report agrees", () => {
  const unused = curve.with(98, 0); // The last unity guard is never read by these ramps.
  checkCwWaves(report, unused);
  for (const table of [Buffer.alloc(396), curvePayload(unused)]) {
    assert.throws(() => checkCwWavesReport(Buffer.concat([table, report])), /unexpected CW ramps \.cinit table/);
  }
  const changedReport = rampReport(exact);
  assert.throws(() => checkCwWavesReport(Buffer.concat([curvePayload(exact), changedReport])), /unexpected CW ramps \.cinit table/);
  assert.throws(() => checkCwWavesReport(Buffer.concat([payload, changedReport])),
    /CW ramp mismatch: shape=1 next_shape=2 down=True varied=False block 1$/);
});

test("checkCwWavesReport requires exact lengths and checks through the final block", () => {
  const bytes = Buffer.concat([payload, report]);
  const truncatedTable = payload.subarray(0, 395);
  for (const malformed of [report, truncatedTable, Buffer.concat([truncatedTable, report]),
    bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.of(0)])]) {
    assert.throws(() => checkCwWavesReport(malformed), /report size \(expected 40956 bytes\)/);
  }
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => checkCwWavesReport(bytes), /CW ramp mismatch: shape=4 next_shape=4 down=False varied=True block 18$/);
});

test("CW predictions reject non-wire shapes and non-boolean direction", () => {
  for (const shape of [0, 5, 999, 2.5, NaN, true, "1"]) {
    assert.throws(() => gainSamples(shape as number, true), /CW shape must be an integer from 1 to 4/);
  }
  assert.throws(() => changeSamples(2, 999, true), /CW shape must be an integer from 1 to 4/);
  assert.throws(() => gainSamples(1, 1 as unknown as boolean), /key_down must be a boolean/);
});
