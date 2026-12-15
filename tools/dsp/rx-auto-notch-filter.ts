// DSP 02-05, 0x11806f20: one 96-sample call with disjoint source, bank and destination.
import { createHash } from "node:crypto";
import { bits, value, words } from "./words.ts";

const BANKS = [0x11822000, 0x11822e1c];
const SRC = 0x11826100, DST = 0x11826300, LEAK = 0x11835e70;
const N = 96, TAPS = 128, GUARD = 8;
const CURSOR = 4, AGE = 8, RING = 0xc, WEIGHTS = 0x40c;
const ESTIMATES = 0x60c, RESIDUALS = 0x78c, HISTORY = 0x90c, STAGED = 0xb0c;
const DESIRED = 0xc8c, RATE = 0xe0c, GAIN = 0xe14, GAIN_STEP = 0xe18;
const STORE = 0x80000000;
const f = Math.fround;

export function* rxAutoNotchFilterTrials() {
  for (const [trial, base] of BANKS.entries()) {
    const bank = Buffer.alloc(0xe1c + 2 * GUARD, 0x53);
    const io = Buffer.alloc(DST - SRC + 4 * N + 2 * GUARD, 0x53);
    const near = Buffer.alloc(28, 0x53);
    for (let i = 0; i < 0xe1c / 4; i++) {
      bank.writeFloatLE(((i * 29 + 5 + trial * 11 & 127) - 64) / 128, GUARD + 4 * i);
    }
    for (let i = 0; i < N; i++) {
      io.writeFloatLE(((i * 43 + 17 + trial * 7 & 63) - 32) / 32, GUARD + 4 * i);
    }
    bank.writeUInt16LE(trial ? 128 : 255, GUARD + CURSOR);
    bank.writeUInt16LE(19999 + trial, GUARD + AGE);
    if (trial) {
      bank.writeFloatLE(0.875, GUARD + GAIN);
      bank.writeFloatLE(0.0625, GUARD + GAIN_STEP);
    }
    near.writeUInt32LE(trial ? 0x3dcccccd : 0x3f7ffff8, GUARD);

    const trace = createHash("sha256");
    const access = Buffer.alloc(48);
    let traceBytes = 0;
    function event(address: number, width: 2 | 4, word: number) {
      access.writeUInt32LE(address >>> 0, 0);
      access[4] = width;
      access.writeUIntLE(word, 5, width);
      trace.update(access.subarray(0, 5 + width));
      traceBytes += 5 + width;
    }
    // LDNDW/STNDW are reported as eight ascending byte accesses, even at aligned addresses.
    function pairEvent(address: number, low: number, high: number) {
      for (let i = 0; i < 8; i++) {
        access.writeUInt32LE((address + i) >>> 0, 6 * i);
        access[6 * i + 4] = 1;
        access[6 * i + 5] = ((i < 4 ? low : high) >>> (8 * (i & 3))) & 0xff;
      }
      trace.update(access);
      traceBytes += access.length;
    }
    function load(at: number, width: 2 | 4 = 4) {
      const word = bank.readUIntLE(GUARD + at, width);
      event(base + at, width, word);
      return word;
    }
    function store(at: number, word: number, width: 2 | 4 = 4) {
      event((base + at) | STORE, width, word);
      bank.writeUIntLE(word, GUARD + at, width);
    }
    function loadPair(at: number): [number, number] {
      const low = bank.readUInt32LE(GUARD + at), high = bank.readUInt32LE(GUARD + at + 4);
      pairEvent(base + at, low, high);
      return [value(low), value(high)];
    }
    function storePair(at: number, low: number, high: number) {
      pairEvent((base + at) | STORE, low, high);
      bank.writeUInt32LE(low, GUARD + at);
      bank.writeUInt32LE(high, GUARD + at + 4);
    }

    // B7 gets the incoming B4 sample pointer, not the bank pointer written to B4
    // by the same execute packet. Each new cursor value also selects a desired sample.
    for (let i = 0; i < N; i++) {
      const input = io.readUInt32LE(GUARD + 4 * i);
      event(SRC + 4 * i, 4, input);
      store(STAGED + 4 * i, input);
      store(RING + 4 * load(CURSOR, 2), input);
      store(CURSOR, load(CURSOR, 2) + 1, 2);
      let next = load(CURSOR, 2);
      if (next === 256) {
        next = 0;
        store(CURSOR, 0, 2);
      }
      store(DESIRED + 4 * i, load(RING + 4 * next));
    }
    const warming = load(AGE, 2) < 20000;
    if (warming) store(AGE, load(AGE, 2) + 1, 2);
    store(RATE, bits(warming ? 0.03 : 0.003));
    let residual = value(load(0));
    const rate = value(load(RATE)), leakBits = near.readUInt32LE(GUARD), leak = value(leakBits);
    event(LEAK, 4, leakBits);

    for (let i = 0; i < N; i++) {
      const step = f(residual * rate);
      const history = (pair: number) => HISTORY + 4 * i + 8 * pair;
      const weight = (pair: number) => WEIGHTS + 8 * pair;
      const prior: [number, number][] = [];
      function preload(pair: number) {
        loadPair(history(pair));
        prior[pair] = loadPair(weight(pair));
      }
      for (let pair = 0; pair < 3; pair++) preload(pair);
      let estimate = 0;
      for (let pair = 0; pair < TAPS / 2; pair++) {
        const [x, y] = loadPair(history(pair)), [a, b] = prior[pair];
        const adjust = (w: number, h: number) => bits(f(f(leak * w) + f(step * f(f(0.3) * h))));
        storePair(weight(pair), adjust(a, x), adjust(b, y));
        const [newA, newB] = loadPair(weight(pair));
        // The prediction uses the newly stored weights and adds the low lane first.
        estimate = f(f(estimate + f(x * newA)) + f(y * newB));
        if (pair + 3 < TAPS / 2) preload(pair + 3);
      }
      residual = f(value(load(DESIRED + 4 * i)) - estimate);
      store(ESTIMATES + 4 * i, bits(estimate));
      store(RESIDUALS + 4 * i, bits(residual));
    }
    store(0, bits(residual));

    // The copy is pipelined: its reads lead the stores by six words.
    const copied = [];
    for (let i = 0; i < TAPS + 6; i++) {
      if (i < TAPS) copied.push(load(HISTORY + N * 4 + i * 4));
      if (i >= 6) store(HISTORY + (i - 6) * 4, copied[i - 6]);
    }
    let gain = value(load(GAIN));
    let increment = value(load(GAIN_STEP)), current = value(load(RESIDUALS));
    for (let i = 0; i < N; i++) {
      const out = bits(f(gain * current)), next = f(gain + increment);
      if (i + 1 < N) increment = value(load(GAIN_STEP));
      store(GAIN, bits(next));
      gain = next;
      if (gain >= 1) {
        gain = 1;
        store(GAIN, bits(gain));
      }
      if (gain < 0) {
        gain = 0;
        store(GAIN, bits(gain));
      }
      if (i + 1 < N) current = value(load(RESIDUALS + 4 * (i + 1)));
      event((DST + 4 * i) | STORE, 4, out);
      io.writeUInt32LE(out, GUARD + DST - SRC + 4 * i);
    }

    const snapshot = createHash("sha256").update(bank).update(io).update(near).digest();
    yield {
      report: Buffer.concat([words(traceBytes), trace.digest(), snapshot]),
      bank: bank.subarray(GUARD, -GUARD),
      output: io.subarray(GUARD + DST - SRC, -GUARD),
    };
  }
}

export function checkRxAutoNotchFilter(report: Buffer) {
  let blocks = 0, offset = 0;
  for (const { report: expected } of rxAutoNotchFilterTrials()) {
    if (!expected.subarray(0, 36).equals(report.subarray(offset, offset + 36))) {
      throw new Error(`RX automatic notch filter block ${blocks} ordered accesses mismatch`);
    }
    if (!expected.subarray(36).equals(report.subarray(offset + 36, offset + expected.length))) {
      throw new Error(`RX automatic notch filter block ${blocks} guarded state mismatch`);
    }
    blocks++;
    offset += expected.length;
  }
  if (offset !== report.length) throw new Error("trailing RX automatic notch filter data");
  return { blocks, samples: blocks * N, weightUpdates: blocks * N * TAPS };
}
