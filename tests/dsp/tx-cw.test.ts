import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkTxCw, txCwTrials } from "../../tools/dsp/tx-cw.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";
import { parseToml } from "../../tools/toml.ts";

const vectors: Record<string, unknown> = JSON.parse(readFileSync(new URL("./tx-cw.json", import.meta.url), "utf8"));
const trials = [...txCwTrials()];
const data = Buffer.concat(trials);
const IMAGE = 512; // Command, state, stack and three guarded buffers.
const SHIFT = 0x118320be, CACHE = 0x11835e80, INCREMENT = 0x11835e88, PHASE = 0x11835e8c;
const SP = 0x11835ce8, SETUP_LINK = 0x11816492, STEP_LINK = 0x118164b4, STORE = 0x80000000;
const buffers = [0x118270a0, 0x118276a0, 0x11827ca0];
const f = Math.fround;
const turn = f(2 * Math.PI);

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, width: number, word: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(width), words(word).subarray(0, width)]);
}

function positions(bytes: Buffer, event: Buffer): number[] {
  const offsets = [];
  for (let i = bytes.indexOf(event); i !== -1; i = bytes.indexOf(event, i + event.length)) offsets.push(i);
  return offsets;
}

const setup = boundary(0x11816400, SETUP_LINK, SP);
const stepEntry = boundary(0x118148b0, STEP_LINK, SP, PHASE);
const cosine = boundary(0x11815dc0, 0x11814976, SP - 8);
const restore = boundary(0x11817360, 0x118164cc, SP, STEP_LINK);
const incrementLoad = Buffer.concat([words(INCREMENT), Buffer.of(4)]);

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
      assert.equal(after.readFloatLE(16), 10 * shift);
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

test("CW cache hits use supplied state; a high-byte miss stores the increment after returning", () => {
  const rows = vectors.blocks;
  assert.ok(Array.isArray(rows));
  const [, stepHex, phaseHex] = rows[0];
  const step = Number(stepHex), phase = Number(phaseHex);
  const missPrefix = Buffer.concat([
    access(SHIFT, 2, -70), access(CACHE, 2, 186), setup, access(SHIFT, 2, -70),
    access(STORE | PHASE, 4, 0), access(STORE | CACHE, 2, -70), access(STORE | (CACHE + 4), 4, bits(-700)),
    boundary(SETUP_LINK, SETUP_LINK, SP), access(STORE | INCREMENT, 4, step), access(INCREMENT, 4, step),
  ]);
  for (const [start, suppliedStep, angle] of [[0, 0.25, 1.25], [12, 0.5, f(6.5 - turn)]]) {
    const first = trials[start], miss = trials[start + 1], continued = trials[start + 2];
    for (const hit of [first, continued]) {
      const events = hit.subarray(IMAGE, -IMAGE);
      assert.ok(!events.includes(setup));
      assert.ok(!events.includes(Buffer.concat([words(CACHE + 4), Buffer.of(4)])));
      assert.deepEqual(hit.subarray(12, 24), hit.subarray(-IMAGE + 12, -IMAGE + 24));
    }
    const firstEvents = first.subarray(IMAGE, -IMAGE);
    assert.ok(firstEvents.includes(Buffer.concat([access(INCREMENT, 4, bits(suppliedStep)), stepEntry, words(bits(suppliedStep))])));
    const firstCosine = firstEvents.indexOf(cosine);
    assert.ok(firstCosine >= 0);
    assert.equal(firstEvents.readUInt32LE(firstCosine + cosine.length), bits(angle));
    assert.ok(miss.subarray(IMAGE, -IMAGE).includes(missPrefix));
    assert.ok(continued.subarray(IMAGE, -IMAGE).includes(Buffer.concat([
      access(PHASE, 4, phase), access(STORE | PHASE, 4, bits(value(phase) + value(step))),
    ])));
  }
});

test("the CW entry rotates destinations, orders all 32 stores and preserves other buffers", () => {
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
      } else {
        for (const guard of [offset, offset + 132]) assert.equal(after.readUInt32LE(guard), before.readUInt32LE(guard));
      }
    }
    const events = trial.subarray(IMAGE, -IMAGE);
    const loads = positions(events, incrementLoad);
    const restoreOffset = events.indexOf(restore);
    assert.equal(loads.length, 32);
    const output = 108 + 136 * dest;
    for (const [n, load] of loads.entries()) {
      const sample = after.readUInt32LE(output + 4 * n);
      const stores = positions(events, access(STORE | (buffers[dest] + 4 * n), 4, sample));
      assert.equal(stores.length, 1);
      assert.ok(load < stores[0] && stores[0] < (loads[n + 1] ?? restoreOffset));
      if ([6, 9].includes(block)) assert.equal(sample, bits(0.03)); // Inclusive endpoints: zero and one turn.
    }
  }
});

test("CW records 18 setups, 768 steps and 576 cosine calls; rejected steps only write zeros", () => {
  const events = trials.map(trial => trial.subarray(IMAGE, -IMAGE));
  const count = (event: Buffer) => events.reduce((total, block) => total + positions(block, event).length, 0);
  assert.deepEqual([count(setup), count(stepEntry), count(cosine)], [18, 768, 576]);
  for (const seed of [0, 1]) {
    for (const block of [7, 10, 11]) {
      const index = seed * 12 + block;
      const trial = trials[index], trace = events[index];
      const after = trial.subarray(-IMAGE);
      const dest = (seed + block) % 3, output = 108 + 136 * dest;
      const step = after.readUInt32LE(20);
      const start = trace.indexOf(incrementLoad), end = trace.indexOf(restore);
      assert.ok(start >= 0 && end > start);
      // A rejected step saves/restores the link but has no phase access or math call.
      const iteration = Buffer.concat([
        access(INCREMENT, 4, step), stepEntry, words(step), access(STORE | SP, 4, STEP_LINK),
        access(SP, 4, STEP_LINK), boundary(STEP_LINK, STEP_LINK, SP, 0),
      ]);
      assert.deepEqual(trace.subarray(start, end), Buffer.concat(Array.from({ length: 32 }, (_, n) =>
        Buffer.concat([iteration, access(STORE | (buffers[dest] + 4 * n), 4, 0)]))));
      assert.deepEqual(after.subarray(output, output + 128), Buffer.alloc(128));
      if (block === 11) {
        assert.equal(after.readFloatLE(24), seed ? 6 : 1);
        assert.deepEqual(after.subarray(8, 32), trial.subarray(8, 32));
      }
    }
  }
});

test("the tx-cw catalog routes the full TX report to TypeScript without shadowing", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["tx-cw"], { group: "tx", route: "check", bytes: data.length, counts: {} });
});

test("checkTxCw rejects changed links, step arguments, phase, output, guards, order and length", () => {
  // Legacy synthetic Python blocks at 117eb44c, not a stock trace.
  assert.equal(data.length, 138276);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "7c71d119f0815910df5418ad0d1ce196423c9a335082999a2abeff056b8c1e80");
  checkTxCw(data);
  const step = data.indexOf(words(0x118148b0), IMAGE);
  const math = data.indexOf(cosine, step);
  const store = data.indexOf(words(0x918270a0), math);
  const miss = data.indexOf(setup, trials[0].length + IMAGE);
  assert.deepEqual([step, math, store, miss - trials[0].length], [664, 712, 801, 655]);
  for (const [block, start, offsets] of [
    [0, step, [0, 5, 13, 17]], [0, math, [-1, 0, 13, 34]], [0, store, [0, 4, 5]],
    [1, miss, [-2, 0, 5]], // Cache read and setup call.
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
