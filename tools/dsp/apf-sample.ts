// DSP 02-05 isolated APF sample and its signed sine helper.
import { signedRemainder } from "./fir-steps.ts";
import { sineWeights } from "./nco-math.ts";
import { bits, value, words } from "./words.ts";

const STEP = 0x118062d4, SINE = 0x11813dc0, REDUCE = 0x11813e40, POLY = 0x11813f1c;
const FIR = 0x11814c10, REMI = 0x11816a00, LINK = 0x11814c32;
const RETURN = 0x11800000, STACK = 0x11835d20, SP = STACK - 56, STORE = 0x80000000;
const FILTER = 0x1182c4bc, TABLE = 0x118333f0, TAPS = 0x11830400;
const BASE = FILTER - 4;
const f = Math.fround, TURN = f(2 * Math.PI), QUARTER = f(Math.PI / 2);
const sinePolynomial = [sineWeights.ninth, sineWeights.seventh, sineWeights.fifth, sineWeights.third];
const descriptors = [40, 1252, 56, 1268, 72, 1284, 2464];
const initial = [0.25, 0.25, 1, 1.25, -0.5, -0.25];

export function apfSine(angle: number): [residue: number, sample: number] {
  const x = Math.abs(angle);
  if (f(angle) !== angle || x > TURN || (x && x < 2 ** -126)) throw new Error("outside bounded APF angles");
  let r = angle;
  if (x > QUARTER) {
    const n = Math.trunc(f(f(x * f(1 / Math.PI)) + 0.5));
    const high = 3.140625, low = f(Math.PI - high);
    r = f(f(x - n * high) - f(n * low));
    r = Math.max(-QUARTER, Math.min(QUARTER, r));
    if ((n & 1) !== Number(angle < 0)) r = -r;
  }
  const square = f(r * r);
  const p = sinePolynomial.reduce((acc, weight) => f(f(acc * square) + weight));
  return [r, f(r + f(r * f(square * p)))];
}

class Trial {
  private readonly ram = Buffer.alloc(STACK + 8 - BASE);
  private readonly events: Buffer[] = [];
  private readonly seed: number;
  private readonly guarded: [number, number][] = [[STACK - 116, 124], [TABLE - 4, 24]];

  constructor(seed: number, selector?: number, pairs = initial) {
    this.seed = seed;
    if (selector !== undefined) this.guarded.push([FILTER - 4, 2856], [TAPS - 4, 92]);
    for (const [start, length] of this.guarded) {
      for (let a = start; a < start + length; a += 4) this.ram.writeUInt32LE(seed ^ a, a - BASE);
    }
    this.ram.set(words(...sinePolynomial.map(bits)), TABLE - BASE);
    if (selector === undefined) return;
    this.ram.writeUInt16LE(selector, FILTER + 2846 - BASE);
    this.ram.set(words(...pairs.map(bits)), FILTER + 16 - BASE);
    for (const [i, offset] of descriptors.entries()) {
      const line = i === 6 ? 2480 : i % 2 ? 1300 : 88;
      const tap = TAPS + 12 * i;
      this.ram.set(words(FILTER + line, tap, 3, i === 6 ? 0 : 1 + i % 2), FILTER + offset - BASE);
      this.ram.set(words(bits((i + 1) / 16), bits(-0.25), bits(0.75)), tap - BASE);
    }
    this.ram.set(words(...[0.375, -0.25, 0.125].map(bits)), FILTER + 88 - BASE);
    this.ram.set(words(...[-0.5, 0.25, -0.125].map(bits)), FILTER + 1300 - BASE);
    this.ram.set(words(...[0.125, -0.375, 0.5].map(bits)), FILTER + 2480 - BASE);
  }

  private reg(offset: number) { return this.seed ? this.seed ^ offset : 0; }

  private boundary(pc: number, link: number, sp: number, ...args: number[]) {
    this.events.push(words(pc), Buffer.of(0), words(link, sp, ...args));
  }

  private load(a: number, size = 4): number {
    const data = Buffer.from(this.ram.subarray(a - BASE, a - BASE + size));
    this.events.push(words(a), Buffer.of(size), data);
    return data.readUIntLE(0, Math.min(4, size));
  }

  private store(a: number, ...data: number[]) {
    const bytes = words(...data);
    this.ram.set(bytes, a - BASE);
    this.events.push(words(STORE | a), Buffer.of(bytes.length), bytes);
  }

  sine(angle: number, stage = 0, sample = 0, previous: number[] = []): number {
    const sp = stage ? SP : STACK;
    const link = [RETURN, 0x11806354, 0x118063c8, 0x11806430][stage];
    this.boundary(SINE, link, sp, bits(angle));
    this.store(sp, stage ? bits(TURN) : this.reg(44));
    this.store(sp - 8, stage === 3 ? bits(previous[1]) : this.reg(0x1030), stage ? bits(sample) : this.reg(0x1034));
    this.store(sp - 16, stage >= 2 ? bits(previous[0]) : this.reg(0x1028), this.reg(0x102c));
    this.store(sp - 24, this.reg(48), this.reg(52));
    this.store(sp - 32, stage ? FILTER + (stage === 1 ? 20 : 28) : this.reg(40));
    const x = Math.abs(angle);
    if (x > QUARTER) {
      this.boundary(0x118173c0, REDUCE, sp - 48, bits(x));
      this.store(sp - 48, REDUCE);
      this.boundary(0x11816f80, 0x118173cc, sp - 56, bits(x), sp - 52);
      this.store(sp - 52, bits(Math.trunc(x)));
      this.load(sp - 52);
      this.load(sp - 48);
      this.boundary(REDUCE, REDUCE, sp - 48, bits(Math.trunc(x)));
    }
    const [r, y] = apfSine(angle);
    this.boundary(POLY, x > QUARTER ? REDUCE : link, sp - 48, bits(r));
    this.load(TABLE);
    for (let j = 4; j < 12; j++) this.load(TABLE + j, 1);
    this.load(TABLE + 12);
    this.load(sp - 32);
    for (const off of [24, 16, 8]) this.load(sp - off, 8);
    this.load(sp);
    this.boundary(link, link, sp, bits(y));
    return y;
  }

  private fir(slot: number, link: number, sample: number): number {
    const desc = FILTER + descriptors[slot];
    this.boundary(FIR, link, SP, desc, bits(sample));
    const i = this.load(desc + 12), line = this.load(desc);
    this.store(desc + 12, i + 1);
    this.store(line + 4 * i, bits(sample));
    const n = this.load(desc + 8), raw = this.load(desc + 12);
    this.boundary(REMI, LINK, SP, raw, n);
    this.store(SP, FILTER);
    this.store(SP - 4, slot % 2 ? FILTER + 28 : bits(2));
    this.load(SP - 4);
    this.load(SP);
    const next = signedRemainder(raw, n);
    this.boundary(LINK, LINK, SP, next);
    this.store(desc + 12, next);
    this.load(desc);
    const taps = this.load(desc + 4);
    let total = 0;
    for (let k = 0; k < n; k++) {
      if (next + k === n) { this.load(desc + 4); this.load(desc); }
      const x = value(this.load(line + 4 * ((next + k) % n)));
      total = f(total + f(x * value(this.load(taps + 4 * k))));
    }
    this.boundary(link, LINK, SP, bits(total));
    return total;
  }

  sample(x: number) {
    this.boundary(STEP, RETURN, STACK, bits(x));
    this.store(STACK, 0x11835d28);
    for (const [i, low] of [56, 0x1030, 48, 0x1028, 40].entries()) {
      this.store(STACK - 8 * (i + 1), this.reg(low), this.reg(low + 4));
    }
    this.store(STACK - 48, this.reg(0x1008), RETURN);
    const sine: number[] = [];
    for (const j of [0, 1, 2]) {
      const addr = FILTER + 16 + 8 * j;
      const a = this.load(addr + (j === 2 ? 4 : 0)), b = this.load(addr + (j === 2 ? 0 : 4));
      let phase = f(value(a) + value(b));
      this.store(addr, bits(phase));
      if (phase > TURN) {
        while (phase > TURN) phase = f(phase - TURN);
        this.store(addr, bits(phase));
      }
      sine.push(this.sine(phase, j + 1, x, sine));
    }
    const selector = this.load(FILTER + 2846, 2);
    let y = f(x * sine[0]);
    if (selector >= 1 && selector <= 3) {
      const even = 2 * (selector - 1);
      y = 2 * this.fir(even + 1, selector === 3 ? 0x11806474 : 0x118064a0, y);
      this.load(FILTER + 2846, 2);
      y = 2 * this.fir(even, 0x11806500, f(y * sine[1]));
    } else y = f(y * sine[1]);
    y = 2 * this.fir(6, 0x11806520, f(y * sine[2]));
    const last = this.load(FILTER + 2846, 2);
    if (last >= 1 && last <= 3) y = f(y * f(10 ** ((6 - last) / 20)));
    for (let j = 48; j >= 0; j -= 8) this.load(STACK - j, j ? 8 : 4);
    this.boundary(RETURN, RETURN, STACK, bits(y));
  }

  report(): Buffer {
    for (const [a, n] of this.guarded) this.events.push(this.ram.subarray(a - BASE, a - BASE + n));
    return Buffer.concat(this.events.splice(0));
  }
}

export function* apfSampleTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const x of [0, 0.5, 1.5, QUARTER, 2.25, f(Math.PI), f(1.5 * Math.PI), TURN]) {
      for (const angle of [x, -x]) {
        const trial = new Trial(seed);
        trial.sine(angle);
        yield trial.report();
      }
    }
    for (const selector of [1, 2, 3, 0, 4, 0x101]) {
      const trial = new Trial(seed, selector);
      for (const x of [1, 2, 3].includes(selector) ? [0.75, -0.5, 0] : [0.75]) {
        trial.sample(x);
        yield trial.report();
      }
    }
    for (const [i, pairs] of [initial, initial.with(1, 0.5), initial.with(3, TURN - 0.25), initial.with(5, 1),
      [TURN, 0.5, TURN, 0, 20, 1]].entries()) {
      const trial = new Trial(seed, 1, pairs);
      trial.sample(i === 0 ? -0.75 : 0.75);
      yield trial.report();
    }
  }
}

export function checkApfSample(bytes: Uint8Array): { records: number } {
  let offset = 0, trial = 0;
  for (const expected of apfSampleTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`APF sample trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing APF sample data");
  return { records: trial };
}
