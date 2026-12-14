import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkTxCw, txCwTrials } from "../../tools/dsp/tx-cw.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

const vectors: Record<string, unknown> = JSON.parse(readFileSync(new URL("./tx-cw.json", import.meta.url), "utf8"));
const trials = [...txCwTrials()];
const IMAGE = 512; // Command, state, stack and three guarded buffers.
const f = Math.fround;
const turn = f(2 * Math.PI);

function hex(x: number): string {
  return `0x${bits(x).toString(16).padStart(8, "0")}`;
}

test("CW step limits and phase after 32 samples, including the second unchanged block", () => {
  const shifts = [-70, -70, 70, 0, 2399, 2400, 2401, -7199, -7200, -7201];
  const rows = vectors.blocks;
  assert.ok(Array.isArray(rows) && rows.length === shifts.length);
  let phase = 0;
  for (const [i, shift] of shifts.entries()) {
    if (shift !== shifts[i - 1]) phase = 0;
    const step = f(turn * f((2400 - shift) * 10 * f(1 / 96000)));
    // Decide admission in the command domain, independently of the float gate.
    if (shift >= -7200 && shift <= 2400) {
      for (let n = 0; n < 32; n++) {
        phase = f(phase + step);
        if (phase > turn) phase = f(phase - turn);
      }
    }
    assert.deepEqual(rows[i], [shift, hex(step), hex(phase)]);
    for (const start of [0, 12]) {
      const after = trials[start + i + 1].subarray(-IMAGE);
      assert.deepEqual([after.readInt16LE(12), hex(after.readFloatLE(20)), hex(after.readFloatLE(24))], rows[i]);
    }
    if (i === 1) assert.notDeepEqual(rows[0], rows[1]);
    if (shift === 0) assert.equal(phase, 2 ** -21);
    if (shift === -7200) assert.equal(phase, turn);
  }
});

test("zero shift starts on the first quarter turn and rounds the scale before multiplying", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./nco-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows));
  const samples = [1, 2, 3, 4].map(quarter => {
    const axis = rows.find(row => row[0] === hex(quarter * Math.PI / 2));
    assert.ok(Array.isArray(axis));
    const cosine = value(Number(axis[4]));
    const scaled = hex(cosine * f(0.03));
    if (quarter % 2) assert.notEqual(scaled, hex(cosine * 0.03));
    return scaled;
  });
  assert.deepEqual(vectors.axes, samples);
  for (const [block, bank] of [[4, 1], [16, 2]]) {
    const output = trials[block].subarray(-IMAGE + 108 + 136 * bank);
    assert.deepEqual([0, 4, 8, 12].map(i => hex(output.readFloatLE(i))), samples);
  }
});

test("the CW entry rotates destinations, carries state and leaves rejected steps at the supplied phase", () => {
  const buffers = [0x118270a0, 0x118276a0, 0x11827ca0];
  assert.equal(trials.length, 24);
  for (const [i, trial] of trials.entries()) {
    const block = i % 12;
    const before = trial.subarray(0, IMAGE), after = trial.subarray(-IMAGE);
    const dest = (block + Number(i >= 12)) % 3;
    assert.equal(trial.readUInt32LE(IMAGE + 13), buffers[dest]);
    if (block > 0 && block < 11) assert.deepEqual(before.subarray(8), trials[i - 1].subarray(-IMAGE + 8));
    for (const bank of [0, 1, 2]) {
      const offset = 104 + 136 * bank;
      if (bank !== dest) {
        assert.deepEqual(after.subarray(offset, offset + 136), before.subarray(offset, offset + 136));
      } else if ([7, 10, 11].includes(block)) {
        assert.deepEqual(after.subarray(offset + 4, offset + 132), Buffer.alloc(128));
      }
    }
    if (block === 11) {
      assert.equal(after.readFloatLE(24), i === 11 ? 1 : 6);
      assert.deepEqual(after.subarray(8, 32), before.subarray(8, 32));
      assert.ok(!trial.includes(words(0x11815dc0)));
    }
  }
});

test("checkTxCw rejects changed links, step arguments, phase, output, guards, order and length", () => {
  const data = Buffer.concat(trials);
  // Synthetic Python cw_blocks() for both seeds, not a stock trace.
  assert.equal(data.length, 138276);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "7c71d119f0815910df5418ad0d1ce196423c9a335082999a2abeff056b8c1e80");
  checkTxCw(data);
  const step = data.indexOf(words(0x118148b0), IMAGE);
  const cosine = data.indexOf(words(0x11815dc0), step);
  const store = data.indexOf(words(0x918270a0), cosine);
  assert.deepEqual([step, cosine, store], [664, 712, 801]);
  for (const [block, start, offsets] of [
    [0, step, [0, 5, 13, 17]], [0, cosine, [-1, 0, 13, 34]], [0, store, [0, 4, 5]],
    [1, trials[0].length + 655, [-2, 0, 5]], // Cache read and setup call.
    [23, data.length - IMAGE, [14, 24, 32, IMAGE - 1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Uint8Array.from(data);
      bad[start + offset] ^= 1;
      assert.throws(() => checkTxCw(bad), { message: `CW carrier block ${block} mismatch` });
    }
  }
  const reordered = Buffer.from(data);
  reordered.set(data.subarray(store + 9, store + 18), store);
  reordered.set(data.subarray(store, store + 9), store + 9);
  assert.throws(() => checkTxCw(reordered), /block 0 mismatch/);
  assert.throws(() => checkTxCw(Buffer.concat(trials.toSpliced(1, 2, trials[2], trials[1]))), /block 1 mismatch/);
  assert.throws(() => checkTxCw(data.subarray(0, -1)), /block 23 mismatch/);
  assert.throws(() => checkTxCw(Buffer.concat([data, Buffer.of(0)])), /unexpected data after final CW carrier block/);
});
