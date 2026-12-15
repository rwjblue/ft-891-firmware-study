// DSP 02-05 IF blanker: isolated updates and linked 32-sample runner calls.
import { createHash } from "node:crypto";
import { biquadEvents } from "./biquad.ts";
import { bits, words } from "./words.ts";

const STORE = 0x80000000, RETURN = 0x11800000, STACK = 0x11835d20, SP = STACK - 152;
const BLOCK = 0x118264a0, FILTERED = SP + 8, MODE = 0x1183206e, CONFIG = 0x118320ee, LEVEL = CONFIG + 2;
const BP = 0x11830f08, AP = 0x11830f18, SAVED = 0x11830f28;
const STATE = 0x118303d8, WIDTH = STATE + 8, FACTOR = STATE + 12, DEPTH = STATE + 16;
const RING = STATE + 20, WRITE = 0x11830b6c, REPLAY = WRITE + 2, COUNT = WRITE + 4;
const SUM = 0x11830b74, REFERENCE = SUM + 4, SQUARES = SUM + 8, SLOT = 0x11830d34;
const TOTAL = SLOT + 4, POWER = SLOT + 8, SCALE = SLOT + 12, DELAY = SLOT + 16;
const HEAD = 0x11830efc, LENGTH = HEAD + 2, HOLD = HEAD + 4;
const LEVEL_TABLE = 0x1181ead8, SCALE_TABLE = 0x1181eb28, DEPTH_TABLE = 0x1181eb38;
const LENGTH_TABLE = 0x1181eb48, WIDTH_TABLE = 0x1181eb50;
const WINDOWS = [[STATE - 8, 0xba0], [0x11831de0, 560], [CONFIG - 6, 16], [0x11835e04, 36]];
const SAMPLES = [[BLOCK - 8, 144], [STACK - 160, 168], [MODE - 6, 16]];
const IDLES = Buffer.of(0, 0), f = Math.fround;

// Two .cinit records, three selected levels, and the first three entries of
// each control table. No image bytes or alignment gaps in the offline fixture.
const TABLES = [[BP, 12], [AP, 8], [LEVEL_TABLE + 20, 4], [LEVEL_TABLE + 28, 4], [LEVEL_TABLE + 40, 4],
  [SCALE_TABLE, 12], [DEPTH_TABLE, 12], [LENGTH_TABLE, 6], [WIDTH_TABLE, 6]];
const STOCK_SHA256 = "d744162dc6f4246b1a5ccf233d6d79ba02d0271ab0e7e9f60dd6481980eabc50";
const SYNTHETIC = Buffer.concat([
  words(...[1, -0.5, 0, 0, 0, 4, 10 ** 0.3, 1, 1 / 6, 1 / 16, 1 / 48, 1, 1 / 4, 1 / 8].map(bits)),
  Buffer.of(10, 0, 24, 0, 110, 0, 6, 0, 16, 0, 48, 0),
]);

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

class NbSamples {
  private readonly seed: number;
  private readonly ram = Buffer.alloc(0x11835e28 - LEVEL_TABLE);
  private events: Buffer[] = [];

  constructor(tables: Buffer, seed: number) {
    this.seed = seed;
    this.guard(WINDOWS);
    let offset = 0;
    for (const [at, size] of TABLES) {
      this.ram.set(tables.subarray(offset, offset + size), at - LEVEL_TABLE);
      offset += size;
    }
    this.ram.writeFloatLE(0, POWER - LEVEL_TABLE);
  }

  private guard(windows: number[][]): void {
    for (const [at, size] of windows) {
      for (let i = at; i < at + size; i++) this.ram[i - LEVEL_TABLE] = 0x80 | ((this.seed ^ i) & 0x7f);
    }
  }

  private image(windows: number[][]): Buffer[] {
    return windows.map(([at, size]) => this.ram.subarray(at - LEVEL_TABLE, at - LEVEL_TABLE + size));
  }

  // Every access here is either a halfword index/command or a binary32 sample.
  private load(at: number, size: 2 | 4 = 2): number {
    const off = at - LEVEL_TABLE;
    this.events.push(words(at), Buffer.of(size), Buffer.from(this.ram.subarray(off, off + size)));
    return size === 2 ? this.ram.readUInt16LE(off) : this.ram.readFloatLE(off);
  }

  private store(at: number, x = 0, size: 2 | 4 = 2): void {
    const data = size === 2 ? words(x).subarray(0, 2) : words(bits(x));
    this.events.push(words(STORE | at), Buffer.of(size), data);
    this.ram.set(data, at - LEVEL_TABLE);
  }

  private clear(start: number, end: number, size = 1): void {
    const events = Buffer.alloc((end - start) / size * (5 + size));
    for (let i = start, pos = 0; i < end; i += size, pos += 5 + size) {
      events.writeUInt32LE((STORE | i) >>> 0, pos);
      events[pos + 4] = size;
    }
    this.events.push(events);
    this.ram.fill(0, start - LEVEL_TABLE, end - LEVEL_TABLE);
  }

  private configure(): void {
    this.clear(SAVED, SAVED + 64, 8);
    this.clear(RING, WRITE);
    this.store(REFERENCE, 0, 4);
    this.store(SUM, 0, 4);
    this.store(WRITE);
    this.store(COUNT);
    this.clear(SQUARES, SLOT);
    this.store(TOTAL, 0, 4);
    this.store(SLOT);
    this.clear(DELAY, HEAD - 8);
    const wi = (this.load(STATE) >> 4) & 3, di = this.load(STATE) & 3;
    this.store(STATE + 2, wi);
    const length = this.load(LENGTH_TABLE + 2 * wi), width = this.load(WIDTH_TABLE + 2 * wi);
    this.store(HEAD);
    this.store(STATE + 4, di);
    const scale = this.load(SCALE_TABLE + 4 * wi, 4), depth = this.load(DEPTH_TABLE + 4 * di, 4);
    this.store(HOLD);
    this.clear(HEAD - 8, HEAD);
    this.store(WIDTH, width);
    this.store(LENGTH, length);
    this.store(FACTOR, 1.1, 4);
    this.store(DEPTH, depth, 4);
    this.store(SCALE, scale, 4);
  }

  private update(config: number, level: number): void {
    this.ram.writeUInt16LE(config, CONFIG - LEVEL_TABLE);
    this.ram.writeUInt16LE(level, LEVEL - LEVEL_TABLE);
    const raw = this.load(CONFIG);
    if (this.load(STATE) !== raw) {
      this.store(STATE, this.load(CONFIG));
      if (raw) this.configure();
    }
    if (this.load(STATE + 6) !== this.load(LEVEL)) {
      const index = this.load(LEVEL) & 15;
      this.store(STATE + 6, index);
      this.store(FACTOR, this.load(LEVEL_TABLE + 4 * index, 4), 4);
    }
  }

  prepare(config: number, level: number): Buffer {
    this.events = [];
    this.update(config, level);
    const record = Buffer.concat([...this.events, IDLES, ...this.image(WINDOWS)]);
    return createHash("sha256").update(record).digest();
  }

  private remember(x: number, square: number): void {
    this.store(RING + 4 * this.load(WRITE), x, 4);
    this.store(WRITE, this.load(WRITE) + 1);
    if (this.load(WRITE) === 480) this.store(WRITE);
    // Leave the product in binary64; this is still the previous short power.
    if (square >= 2.5 * this.load(POWER, 4)) return;
    if (this.load(COUNT) < 480) {
      const count = this.load(COUNT);
      this.store(SUM, this.load(SUM, 4) + square, 4);
      this.store(COUNT, count + 1);
    } else {
      this.store(REFERENCE, this.load(SUM, 4) / 480, 4);
      this.store(SUM, 0, 4);
      this.store(COUNT);
    }
  }

  private delayed(x: number, square: number): number {
    this.store(SQUARES + 4 * this.load(SLOT), square, 4);
    this.store(SLOT, this.load(SLOT) + 1);
    const slot = this.load(SLOT), width = this.load(WIDTH);
    if (slot >= width) this.store(SLOT);
    let total = 0;
    this.store(TOTAL, 0, 4);
    for (let i = 0; i < width; i++) {
      total = f(total + this.load(SQUARES + 4 * i, 4));
      this.store(TOTAL, total, 4);
    }
    const power = this.load(SCALE, 4) * this.load(TOTAL, 4);
    const at = DELAY + 4 * this.load(HEAD);
    this.store(POWER, power, 4);
    const delayed = this.load(at, 4);
    this.store(at, x, 4);
    const head = this.load(HEAD), length = this.load(LENGTH);
    this.store(HEAD, head + 1);
    if (this.load(HEAD) >= length) this.store(HEAD);
    return delayed;
  }

  private output(delayed: number): number {
    const factor = this.load(FACTOR, 4), threshold = f(f(factor * this.load(REFERENCE, 4)) * factor);
    if (this.load(POWER, 4) > threshold) {
      const width = this.load(WIDTH), index = this.load(WRITE) - 1 - 4 * width;
      this.store(REPLAY, index);
      const negative = this.load(REPLAY) & 0x8000;
      this.store(HOLD, this.load(WIDTH));
      if (negative) this.store(REPLAY, index + 480);
    }
    const hold = this.load(HOLD);
    if (!hold) return delayed;
    const replay = !this.load(STATE + 4) || this.load(MODE) === 5;
    this.store(HOLD, hold - 1);
    if (!replay) return f(delayed * this.load(DEPTH, 4));
    const index = this.load(REPLAY), replacement = this.load(RING + 4 * index, 4);
    this.store(REPLAY, index + 1);
    if (this.load(REPLAY) === 480) this.store(REPLAY);
    return replacement;
  }

  private process(input: number[]): void {
    const floats = (at: number, n: number) => Array.from({ length: n }, (_, i) =>
      this.ram.readFloatLE(at - LEVEL_TABLE + 4 * i));
    const { output, next0, next1 } = biquadEvents(this.events,
      { link: 0x118088aa, sp: SP, src: BLOCK, bp: BP, ap: AP, hp: SAVED, dst: FILTERED },
      input, floats(BP, 3), floats(AP, 2), floats(SAVED, 2));
    this.ram.set(words(bits(next0), bits(next1)), SAVED - LEVEL_TABLE);
    this.ram.set(words(...output.map(bits)), FILTERED - LEVEL_TABLE);
    this.events.push(boundary(0x11808500, 0x118088b4, SP, FILTERED, BLOCK, STATE));
    for (let i = 0; i < 32; i++) {
      const x = this.load(FILTERED + 4 * i, 4), square = f(x * x);
      this.remember(x, square);
      this.store(BLOCK + 4 * i, this.output(this.delayed(x, square)), 4);
    }
  }

  block(config: number, level: number, mode: number, impulse: number): Buffer {
    this.guard(SAMPLES);
    const input = Array.from({ length: 32 }, (_, i) => Number(i === impulse));
    this.ram.set(words(...input.map(bits)), BLOCK - LEVEL_TABLE);
    this.ram.writeUInt16LE(mode, MODE - LEVEL_TABLE);
    const [a10, a11, b13] = [0x28, 0x2c, 0x1034].map(r => this.seed ? this.seed ^ r : 0);
    this.ram.set(words(a10, a11, b13), STACK - 8 - LEVEL_TABLE);
    this.events = [words(STORE | STACK), Buffer.of(4), words(b13),
      words(STORE | (STACK - 8)), Buffer.of(8), words(a10, a11), boundary(0x11808308, 0x11808870, SP)];
    this.update(config, level);
    this.events.push(boundary(0x11808870, SP));
    if (this.load(STATE)) this.process(input);
    return Buffer.concat([...this.events, boundary(0x118088b4, SP),
      words(STACK - 8), Buffer.of(8), words(a10, a11), words(STACK), Buffer.of(4), words(b13),
      IDLES, boundary(RETURN, RETURN, STACK, a10, a11, b13), ...this.image(WINDOWS), ...this.image(SAMPLES)]);
  }

  prime(head = 0): void {
    this.ram.writeUInt16LE(479, WRITE - LEVEL_TABLE);
    this.ram.writeUInt16LE(479, COUNT - LEVEL_TABLE);
    this.ram.set(words(bits(15), bits(0.125)), SUM - LEVEL_TABLE);
    this.ram.writeFloatLE(0.25, POWER - LEVEL_TABLE);
    this.ram.writeFloatLE(1 / 16, SQUARES + 20 - LEVEL_TABLE);
    for (let i = 0; i < 480; i++) this.ram.writeFloatLE((i + 1) / 512, RING + 4 * i - LEVEL_TABLE);
    for (let i = 0; i < 110; i++) this.ram.writeFloatLE(-(i + 1) / 128, DELAY + 4 * i - LEVEL_TABLE);
    this.ram.writeUInt16LE(head, HEAD - LEVEL_TABLE);
  }

  edge(reference: boolean, delta: number): void {
    this.ram.writeFloatLE(reference ? 1 : 1.25, SAVED - LEVEL_TABLE);
    this.ram.writeFloatLE(-0.5, DELAY - LEVEL_TABLE);
    if (reference) {
      this.ram.writeUInt32LE(0x3d2b7a66 + delta, REFERENCE - LEVEL_TABLE);
      this.ram.writeFloatLE(0.4, POWER - LEVEL_TABLE);
    } else {
      this.ram.writeUInt16LE(480, COUNT - LEVEL_TABLE);
      this.ram.set(words(bits(15), bits(0.125)), SUM - LEVEL_TABLE);
      this.ram.writeUInt32LE(bits(0.625) + delta, POWER - LEVEL_TABLE);
    }
  }
}

function* nbSampleTrials(tables: Buffer): Generator<Buffer> {
  const cold = new NbSamples(tables, 0);
  for (const [config, level, pulse] of [[0, 0x1005, 26], [1, 5, -1], [1, 0x1005, 26],
    [1, 5, -1], [0, 5, 26], [0x1001, 5, -1]]) yield cold.block(config, level, 0, pulse);

  for (const [config, level, mode] of [[0x1001, 0x1005, 0], [0x1001, 0x100a, 0], [0x1000, 0x100a, 0],
    [0x1001, 0x100a, 5], [0x1001, 0x100a, 0x105], [0x1002, 0x100a, 0], [0x1011, 0x100a, 0], [0x1021, 0x100a, 0]]) {
    const trial = new NbSamples(tables, 0x5a5a5a5a);
    yield trial.prepare(config, level);
    trial.prime(config === 0x1021 ? 109 : 0);
    yield trial.block(config, level, mode, 6);
  }
  const carry = new NbSamples(tables, 0x5a5a5a5a);
  yield carry.prepare(0x1001, 0x100a);
  carry.prime();
  yield carry.block(0x1001, 0x100a, 5, 24);
  yield carry.block(0x1001, 0x100a, 0, -1);

  for (const reference of [true, false]) {
    for (const delta of [-1, 0, 1]) {
      const edge = new NbSamples(tables, 0x5a5a5a5a);
      yield edge.prepare(0x1001, 0x1007);
      edge.edge(reference, delta);
      yield edge.block(0x1001, 0x1007, 0, -1);
    }
  }
}

export function syntheticNbSamplesTrial(): Pick<NbSamples, "block"> {
  return new NbSamples(SYNTHETIC, 0);
}

export function syntheticNbSamplesReport(): Buffer {
  return Buffer.concat([SYNTHETIC, ...nbSampleTrials(SYNTHETIC)]);
}

export function checkNbSamples(bytes: Uint8Array): Record<string, number> {
  const tables = Buffer.from(bytes.subarray(0, SYNTHETIC.length));
  const synthetic = tables.equals(SYNTHETIC);
  if (!synthetic && createHash("sha256").update(tables).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected NB sample tables");
  }
  let offset = tables.length, record = 0;
  for (const expected of nbSampleTrials(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`NB sample record ${record} mismatch`);
    offset = end;
    record++;
  }
  if (offset !== bytes.length) throw new Error("extra NB sample records");
  return synthetic ? { syntheticRecords: record, stockRecords: 0 } : { syntheticRecords: 0, stockRecords: record };
}
