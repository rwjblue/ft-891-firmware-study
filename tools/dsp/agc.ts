// DSP 02-05 RX AGC initialization, reset and command caches, before gain processing.
import { bits, words } from "./words.ts";

const AGC = 0x11832fa8, ATTEN = 0x11835d8c, ADC = 0x11835e68;
const COMMAND = 0x11832084, STACK = 0x11835d20, STORE = 0x80000000;
const BASE = AGC - 4;
const WINDOWS = [[BASE, 144], [ATTEN - 4, 16], [ADC - 4, 12]];
type Controls = readonly [enable: number, attenuation: number, bandGain: number];
const CONTROLS: Controls[] = [
  [999, 999, 999], [0, 0, 0], [1, 0, 0], [1, 254, 0], [1, 254, 256], [1, 255, 255],
  [0x7fff, 256, 254], [0x8000, 0x8001, 0xffff], [0xffff, 0xffff, 0x8000],
];

function half(word: number): Buffer {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(word);
  return data;
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

export class AgcState {
  private readonly seed: number;
  private readonly ram = Buffer.alloc(ADC + 8 - BASE);

  constructor(seed: number) {
    this.seed = seed;
    const fill = seed ? 0x5a5a5a5a : 0xa5a5a5a5;
    for (const [start, length] of WINDOWS) {
      for (let addr = start; addr < start + length; addr += 4) {
        this.ram.writeUInt32LE((fill ^ addr) >>> 0, addr - BASE);
      }
    }
  }

  image(): Buffer {
    return Buffer.concat(WINDOWS.map(([start, length]) => this.ram.subarray(start - BASE, start - BASE + length)));
  }

  private store(events: Buffer[], address: number, data: Buffer): void {
    events.push(access(STORE | address, data));
    this.ram.set(data, address - BASE);
  }

  private reg(offset: number): number {
    return this.seed ? this.seed ^ offset : 0;
  }

  initialize(): Buffer {
    const events = [access(STORE | STACK, words(this.reg(44))), access(STORE | (STACK - 4), words(this.reg(40)))];
    for (let offset = 0; offset < 128; offset += 8) this.store(events, AGC + offset, words(0, 0));
    for (let offset = 128; offset < 136; offset++) this.store(events, AGC + offset, Buffer.of(0));
    this.store(events, AGC + 4, half(999));
    this.store(events, AGC, half(999));
    events.push(access(STACK - 4, words(this.reg(40))));
    this.store(events, AGC + 0x50, half(999));
    this.store(events, AGC + 0x54, words(bits(1 / 60)));
    this.store(events, AGC + 0x48, words(bits(127)));
    this.store(events, AGC + 0x5e, half(999));
    this.store(events, AGC + 0x38, words(bits(1)));
    this.store(events, AGC + 0x64, words(bits(1)));
    this.store(events, AGC + 12, half(999));
    events.push(access(STACK, words(this.reg(44))));
    return Buffer.concat([...events, this.image()]);
  }

  reset(): Buffer {
    const events: Buffer[] = [];
    for (const address of [ADC, AGC + 0x1c, AGC + 0x28]) this.store(events, address, words(0));
    this.store(events, AGC + 2, half(20));
    return Buffer.concat([...events, this.image()]);
  }

  update(controls: Controls): Buffer {
    const events = [access(STORE | STACK, words(0x11835d28))];
    for (const [i, low] of [0x38, 0x1030, 0x30, 0x1028, 0x28].entries()) {
      events.push(access(STORE | (STACK - 8 * (i + 1)), words(this.reg(low), this.reg(low + 4))));
    }
    events.push(access(STORE | (STACK - 48), words(this.reg(0x1008), 0x11800000)));

    const comparisons: Buffer[] = [];
    for (const [i, offset] of [0, 4, 12].entries()) {
      const cache = AGC + offset;
      const old = this.ram.readUInt16LE(cache - BASE);
      const word = controls[i], raw = half(word);
      // The command is signed only for comparison. Even a repeated high-bit word misses.
      const signed = raw.readInt16LE();
      comparisons.push(words(old, signed));
      const command = access(COMMAND + 2 * i, raw);
      events.push(access(cache, half(old)), command);
      if (old !== signed) events.push(command);
      if (i === 0) events.push(access(STORE | (STACK - 68), words(this.reg(16))));
      if (old === signed) continue;

      if (i === 1) this.store(events, ATTEN, raw);
      this.store(events, cache, raw);
      if (i === 0) continue;
      // Record the unsigned reread's power argument and link, then use the supplied result.
      const delta = i === 1 ? word - 255 : 255 - word;
      const link = i === 1 ? 0x11807ad4 : 0x11807b2c;
      events.push(words(link, bits(delta * Math.fround(0.025))));
      const result = i === 1 ? 2 : 4 * Math.fround(0.01);
      this.store(events, cache + 4, words(bits(result)));
    }
    return Buffer.concat([...events, ...comparisons, this.image()]);
  }
}

export function* agcTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const dirty = new AgcState(seed);
    yield dirty.reset();
    yield dirty.reset();
    const state = new AgcState(seed);
    yield state.initialize();
    yield state.initialize();
    for (const controls of CONTROLS) {
      yield state.update(controls);
      yield state.update(controls);
    }
    yield state.reset();
    yield state.reset();
  }
}

export function checkAgc(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const expected of agcTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected AGC state record ${records}`);
    offset = end;
    records++;
  }
  if (bytes.length !== offset) throw new Error("extra AGC state records");
  return { records };
}
