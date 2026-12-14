// DSP 02-05 four-sample speech compression and finite divf trials.
import { rootEvents } from "./gain-math.ts";
import { bits, value, words } from "./words.ts";

const STACK = 0x11835d20;
const SP = STACK - 384 - 56;
const MAIN_BLOCK = STACK - 384 + 264;
const STATE = 0x11832b58;
const STORE = 0x80000000;
const ROOT_LINK = 0x1180a234;
const DIV_LINK = 0x1180a284;
const QUIET = [0, 0, 0, 0];
const BLOCKS = [
  QUIET, [1, 0, 0, 0], [0.125, -0.25, 0.375, -0.5], [0.13, -0.2, 0.07, 0.01],
  QUIET, QUIET, QUIET,
];
const f = Math.fround;

export function divide(numerator: number, divisor: number): number {
  numerator = f(numerator);
  divisor = f(divisor);
  const x = Math.abs(numerator), y = Math.abs(divisor);
  if (!(0.1 <= x && x <= 7 && 0.125 <= y && y <= 7)) {
    throw new Error("outside TX division trials");
  }
  return refinedDivision(numerator, divisor);
}

// 0x11816fe0 on the finite binary32 pairs reached by TX and APF.
export function refinedDivision(numerator: number, divisor: number): number {
  // Keep eight fraction bits, then round each product and subtraction independently.
  let reciprocal = value(bits(1 / divisor) & ~0x7fff);
  for (let i = 0; i < 2; i++) {
    reciprocal = f(reciprocal * f(2 - f(divisor * reciprocal)));
  }
  return f(numerator * reciprocal);
}

export class Compression {
  private readonly seed: number;
  private readonly copy: boolean;
  private readonly ram: Buffer;
  private events: Buffer[] = [];

  constructor(seed: number, copy: boolean, edge?: -1 | 0 | 1) {
    this.seed = seed;
    this.copy = copy;
    const limit = edge === undefined ? bits(0.106) : bits(0.6) + edge;
    const slot = edge === undefined ? 0 : 6;
    const history = Array<number>(7).fill(bits(edge === undefined ? 0 : 0.25));
    // One guard word before STATE and two after. Level/cache and enable/slot are halfword pairs.
    this.ram = words(
      seed ^ (STATE - 4), 37 | (37 << 16), bits(2), bits(0.5), bits(0.125), bits(0.125),
      0, bits(1), bits(1), 0, limit, 0, 1 | (slot << 16), ...history,
      seed ^ (STATE + 76), seed ^ (STATE + 80),
    );
  }

  private access(address: number, data: Buffer): void {
    this.events.push(words(address), Buffer.of(data.length), data);
  }

  private load(offset: number, size: 2 | 4 = 4): number {
    // Snapshot the read before a later sample overwrites this state.
    const data = Buffer.from(this.ram.subarray(4 + offset, 4 + offset + size));
    this.access(STATE + offset, data);
    return size === 2 ? data.readUInt16LE() : data.readFloatLE();
  }

  private store(offset: number, n: number, size: 2 | 4 = 4): void {
    const data = size === 2 ? words(n).subarray(0, 2) : words(bits(n));
    this.access(STORE | (STATE + offset), data);
    this.ram.set(data, 4 + offset);
  }

  private envelope(sample: number, b10: number, b11: number): [delayed: number, target: number] {
    const slot = this.load(46, 2);
    const amplified = f(sample * this.load(4));
    const next = (this.load(46, 2) + 1) % 7;
    this.store(48 + 4 * slot, amplified);
    let energy = 0;
    for (let i = 0; i < 7; i++) {
      const x = this.load(48 + 4 * ((next + i) % 7));
      energy = f(energy + f(x * x));
    }
    // Only the wrap path reads the six-sample delay before committing the index.
    if (next) this.store(46, next, 2);
    const delayed = this.load(48 + 4 * next);
    this.access(SP - 60, words(bits(1 / 7)));
    if (!next) this.store(46, next, 2);

    const mean = bits(energy * f(1 / 7));
    this.events.push(words(ROOT_LINK, mean));
    const root = rootEvents(this.events, (address, ...data) => this.access(STORE | address, words(...data)),
      mean, SP - 64, [STATE + 48, bits(1), b10, b11]);
    this.events.push(words(root));
    this.access(SP - 56, words(bits(2.4)));
    const level = f(value(root) * f(2.4));
    const limit = this.load(36);
    this.store(20, level);
    let target = 1;
    if (level > limit) {
      target = divide(limit, level);
      this.events.push(words(DIV_LINK, bits(limit), bits(level), bits(target)));
    }
    return [delayed, target];
  }

  window(samples: readonly number[]): Buffer {
    if (samples.length !== 4) throw new Error("expected four TX samples");
    this.events = [];
    if (this.copy) this.ram.writeFloatLE(0, 4 + 24);
    const block = MAIN_BLOCK + (this.copy ? 16 : 0);
    const blocks = words(...Array.from({ length: 10 }, (_, i) => this.seed ^ (MAIN_BLOCK - 4 + 4 * i)));
    const start = block - MAIN_BLOCK + 4;
    const inputs = samples.map(bits);

    const reg = (offset: number) => this.seed ? this.seed ^ offset : 0;
    const link = this.copy ? 0x1180a540 : 0x1180a6d4;
    const saves: [number, Buffer][] = [[SP, words(0x11835d28)]];
    for (const low of [0x38, 0x1030, 0x30, 0x1028, 0x28]) {
      saves.push([SP - 8 * saves.length, words(reg(low), reg(low + 4))]);
    }
    saves.push([SP - 48, words(reg(0x1008), link)]);
    for (const [address, data] of saves) this.access(STORE | address, data);
    this.access(STORE | (SP - 56), words(bits(2.4)));
    this.access(STORE | (SP - 60), words(bits(1 / 7)));

    let b10 = reg(0x1028), b11 = bits(1);
    this.access(block, words(inputs[0]));
    for (let i = 0; i < 4; i++) {
      const [delayed, target] = this.envelope(value(inputs[i]), b10, b11);
      const previous = this.load(24);
      let candidate: number;
      if (target < previous) {
        this.store(32, target);
        this.store(16, f(1 - target) * this.load(12));
        candidate = target;
      } else {
        candidate = f(previous + this.load(16));
        this.store(32, target);
      }
      const gain = Math.min(1, candidate);
      const held = this.load(28);
      this.store(24, gain);
      // The next root saves the target and the *unclamped* gain candidate.
      b10 = bits(target);
      b11 = bits(candidate);
      const output = words(bits(delayed * gain));
      this.access(STORE | (block + 4 * i), output);
      blocks.set(output, start + 4 * i);
      if (i < 3) this.access(block + 4 * (i + 1), words(inputs[i + 1]));
      if (gain < held) this.store(28, gain);
    }
    for (const [address, data] of saves.reverse()) this.access(address, data);
    return Buffer.concat([...this.events, this.ram, blocks]);
  }
}

export function* compressionTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const numerator of [1, -1, 0.106, 0.5, 3, -7]) {
      for (const divisor of [0.125, -0.5, 0.75, 1, 1.1, 2.4, 3, 7]) {
        yield words(bits(divide(numerator, divisor)));
      }
    }
    for (const copy of [false, true]) {
      const state = new Compression(seed, copy);
      for (const samples of BLOCKS) yield state.window(samples);
      for (const edge of [-1, 0, 1] as const) {
        yield new Compression(seed, copy, edge).window([0.125, 0.125, 0.125, 0.125]);
      }
    }
  }
}

export function checkTxCompression(bytes: Uint8Array): void {
  let offset = 0;
  let trial = 0;
  for (const expected of compressionTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected TX compression record ${trial}`);
    }
    offset += expected.length;
    trial++;
  }
  if (bytes.length !== offset) throw new Error("extra TX compression records");
}
