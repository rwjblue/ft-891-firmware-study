// DSP 02-05 CW/RTTY/DATA RX IF switch arms: standalone RAM effects and full ordered probe trace.
import { bits, value, words } from "./words.ts";

const L2 = 0x11800000;
const arms = {
  cw: { modes: [2, 7], command: 0x32074 },
  rtty: { modes: [3, 8], command: 0x32076 },
  data: { modes: [4, 9], command: 0x32078 },
};
const CENTER = 0x1182d140, HIGH = 0x1182d188, REFERENCE = 0x1182d1d0, OFFSET = 0x1182d2c8;
const LONG = [24, 0x1182d320, 0x1182d388, 0x1182d4e0, 0x1182d548] as const;
const SHORT = [12, 0x1182d448, 0x1182d480, 0x1182d608, 0x1182d640] as const;
const FILTER = 0x1182db8c, HISTORY = 0x1182e370, MODE = 0x1183206e, SHIFT_WORD = 0x1183208e;
const CW = 0x11832074, RTTY = 0x11832076, DATA = 0x11832078;
const COMMAND: Readonly<Record<number, number>> = { 2: CW, 7: CW, 3: RTTY, 8: RTTY, 4: DATA, 9: DATA };
const DESCRIPTOR = 0x11835df4, COEFFICIENTS = 0x11835df8, SHIFT = 0x11835dfc, HZ = 0x11835e00;
const SELECTOR = 0x11835e04, READY = 0x11835e06;
const STACK = 0x11835d20, STORE = 0x80000000;
const f = Math.fround;

function step(hz: number): number {
  return f(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

function setBank(ram: Buffer, bank: number, count: number, source: number, denominator: number) {
  ram.writeUInt16LE(count, bank);
  ram.writeUInt32LE(source, bank + 4);
  ram.writeUInt32LE(denominator, bank + 12);
  if (ram.readUInt32LE(bank + 8) === source) return;
  ram.writeUInt32LE(source, bank + 8);
  const start = source - L2;
  ram.copy(ram, bank + 16, start, start + 12);
  for (let i = 1; i < count; i++) {
    const at = bank + 16 + 12 * i;
    ram.writeFloatLE(1, at);
    ram.writeUInt32LE(ram.readUInt32LE(start + 8 + 4 * i), at + 4);
    ram.writeFloatLE(1, at + 8);
  }
}

// Caller supplies the arm and comparison slot. Only a build writes the active slot.
export function selectCwDataIf(ram: Buffer, state: number, arm: keyof typeof arms, slot: number, gate: number): boolean {
  if (state !== FILTER && state !== FILTER + 4096) throw new RangeError("unexpected RX IF state address");
  const base = state - L2;
  const active = ram.readUInt16LE(base);
  const { modes, command } = arms[arm];
  if (!modes.includes(slot) || !modes.includes(active) || (gate !== 0 && gate !== 1)) {
    throw new RangeError("outside tested CW/RTTY/DATA RX IF controls");
  }
  if (gate) return false;
  const raw = ram.readUInt16LE(command);
  if (raw === ram.readUInt16LE(base + 2 + 2 * slot)) return false;

  const index = Math.min(raw, 16);
  ram.writeUInt16LE(index, base + 2 + 2 * active);
  ram.writeUInt16LE(index, 0x35e04);
  if (index < 10) {
    setBank(ram, base + 36, 24, 0x1182d320, 0x1182d388);
    setBank(ram, base + 1024, 24, 0x1182d4e0, 0x1182d548);
  } else {
    setBank(ram, base + 36, 12, 0x1182d448, 0x1182d480);
    setBank(ram, base + 1024, 12, 0x1182d608, 0x1182d640);
  }
  const center = ram.readFloatLE(0x2d140 + 4 * index);
  const high = ram.readFloatLE(0x2d188 + 4 * index);
  const ref = ram.readFloatLE(0x2d1d0 + 4 * index);
  const offset = ram.readFloatLE(0x2d2c8 + 4 * index);
  const shift = ram.readInt16LE(0x3208e);
  ram.writeFloatLE(center, base + 24);
  ram.writeFloatLE(step(center), base + 28);
  ram.writeFloatLE(high, base + 1012);
  ram.writeFloatLE(step(high), base + 1016);
  ram.writeFloatLE(ref, base + 2000);
  ram.writeFloatLE(ref, base + 2004);
  ram.writeFloatLE(step(f(ref - offset + 10 * shift)), base + 2008);
  ram.writeUInt32LE(0x1182d1d0, 0x35df4);
  ram.writeUInt32LE(0x1182d2c8, 0x35df8);
  ram.writeInt16LE(shift, 0x35dfc);
  ram.writeFloatLE(10 * shift, 0x35e00);
  for (const start of [base + 628, base + 1616, 0x2e370]) ram.fill(0, start, start + 384);
  for (const at of [32, 1020, 2012]) ram.writeUInt32LE(0, base + at);
  ram.writeUInt16LE(1, 0x35e06);
  return true;
}

export const RX_IF_CW_DATA_TABLE_LAYOUT: readonly (readonly [address: number, size: number])[] = [
  [CENTER, 68], [HIGH, 68], [REFERENCE, 68], [OFFSET, 84],
  [LONG[1], 104], [LONG[3], 104], [SHORT[1], 56], [SHORT[3], 56],
];
export const RX_IF_CW_DATA_PREFIX_BYTES = RX_IF_CW_DATA_TABLE_LAYOUT.reduce((sum, [, size]) => sum + size, 0);

type Tables = ReadonlyMap<number, Uint8Array>;

export function cwDataImage(tables: Tables): Buffer {
  const ram = Buffer.alloc(0x11835e0c - CENTER);
  for (const [address, size] of RX_IF_CW_DATA_TABLE_LAYOUT) {
    const data = tables.get(address);
    if (data?.byteLength !== size) throw new Error("missing or malformed RX IF CW table");
    ram.set(data, address - CENTER);
  }
  return ram;
}

function stepBits(hz: number): number {
  return bits(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

export class CwDataTrial {
  readonly base: number;
  readonly ram: Buffer;
  readonly events: Buffer[] = [];
  readonly windows: readonly (readonly [start: number, size: number])[];

  constructor(image: Buffer, seed: number) {
    this.base = FILTER + (seed ? 4096 : 0);
    this.ram = Buffer.from(image);
    this.windows = [
      [this.base - 4, 2024],
      [HISTORY - 4, 392],
      [MODE - 2, 40],
      [DESCRIPTOR - 4, 28],
    ];
    for (const [start, size] of this.windows) {
      for (let i = 0; i < size; i++) this.ram[start - CENTER + i] = 0x80 | (((start + i) ^ seed) & 0x7f);
    }
  }

  snapshot(): Buffer {
    return Buffer.concat(this.windows.map(([a, n]) => this.ram.subarray(a - CENTER, a - CENTER + n)));
  }

  private put(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    const start = address - CENTER;
    if (size === 8) this.ram.fill(0, start, start + 8);
    else this.ram.writeUIntLE(word >>> 0, start, size);
  }

  private access(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    const data = size === 8 ? Buffer.alloc(8) : words(word).subarray(0, size);
    this.events.push(words(address), Buffer.of(size), data);
  }

  private store(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    this.access(STORE | address, word, size);
    this.put(address, word, size);
  }

  private load(address: number, size: 2 | 4 = 4): number {
    const word = size === 4 ? this.ram.readUInt32LE(address - CENTER) : this.ram.readUInt16LE(address - CENTER);
    this.access(address, word, size);
    return word;
  }

  private expand(bank: number, source: number, first: boolean): void {
    const lead = this.load(source);
    let ptr = this.load(bank + 4);
    let tail = 0, count = 0;
    if (first) {
      tail = this.load(bank + 4);
      count = this.load(bank, 2);
    }
    this.store(bank + 16, lead);
    const middle = this.load(ptr + 4);
    if (!first) tail = this.load(bank + 4);
    this.store(bank + 20, middle);
    if (!first) count = this.load(bank, 2);
    this.store(bank + 24, this.load(tail + 8));
    for (let i = 1; i < count; i++) {
      const dst = bank + 16 + 12 * i;
      this.store(dst, bits(1));
      ptr = this.load(bank + 4);
      this.store(dst + 4, this.load(ptr + 4 * (i + 2)));
      this.store(dst + 8, bits(1));
      this.load(bank, 2);
    }
    if (first) this.load(bank + 4);
  }

  private activeSlot(): number {
    return this.base + 2 + 2 * this.load(this.base, 2);
  }

  private build(width: number): void {
    const base = this.base;
    this.events.push(boundary(0x118028a0, 0x118038d4, STACK, base, width));
    const index = Math.min(width, 16);
    let slot = this.activeSlot();
    this.store(SELECTOR, index, 2);
    this.store(slot, index, 2);
    const [count, b0, a0, b1, a1] = index < 10 ? LONG : SHORT;
    const first = base + 36, second = base + 1024;
    this.store(first, count, 2);
    this.store(first + 12, a0);
    this.store(second, count, 2);
    this.store(first + 4, b0);
    this.store(second + 4, b1);
    this.store(second + 12, a1);

    slot = this.activeSlot();
    const high = this.load(HIGH + 4 * index);
    const center = this.load(CENTER + 4 * index);
    const highStep = stepBits(value(this.load(HIGH + 4 * index)));
    const centerStep = stepBits(value(this.load(CENTER + 4 * index)));
    this.store(base + 1012, high);
    this.store(base + 24, center);
    const offsetSlot = this.activeSlot();
    this.store(base + 28, centerStep);
    this.store(base + 1016, highStep);
    const refIndex = this.load(slot, 2);
    const raw = this.load(SHIFT_WORD, 2);
    const hz = 10 * (this.load(SHIFT_WORD, 2) - (raw & 0x8000 ? 65536 : 0));
    const ref = this.load(REFERENCE + 4 * refIndex);
    this.store(base + 2000, ref);
    this.store(base + 2004, ref);
    const offset = this.load(OFFSET + 4 * this.load(offsetSlot, 2));
    this.store(DESCRIPTOR, REFERENCE);
    this.store(SHIFT, raw, 2);
    const changed = this.load(first + 4) !== this.load(first + 8);
    this.store(HZ, bits(hz));
    this.store(COEFFICIENTS, OFFSET);
    if (changed) this.store(first + 8, b0);
    this.store(base + 2008, stepBits(f(value(ref) - value(offset) + hz)));
    if (changed) this.expand(first, b0, true);
    if (this.load(second + 8) !== this.load(second + 4)) {
      this.store(second + 8, b1);
      this.expand(second, b1, false);
    }

    for (let i = 0; i < 384; i += 8) {
      for (const start of [base + 628, base + 1616]) {
        for (let j = 0; j < 8; j++) this.store(start + i + j, 0, 1);
      }
      this.store(HISTORY + i, 0, 8);
    }
    this.store(base + 32, 0);
    this.store(READY, 1, 2);
    this.store(base + 2012, 0);
    this.store(base + 1020, 0);
  }

  select(mode: number, slot: number, width: number, old: number, shift: number, gate = 0, mask = -1): Buffer {
    this.put(this.base, mode, 2);
    const cache = this.base + 2 + 2 * slot;
    this.put(cache, old, 2);
    this.put(MODE, mode, 2);
    this.put(SHIFT_WORD, shift & 0xffff, 2);
    const command = COMMAND[mode];
    for (const [i, address] of [CW, RTTY, DATA].entries()) {
      const word = address === command ? width : width + 1 + i;
      this.put(address, word & 0xffff, 2);
    }
    if (mask >= 0) {
      for (const [table, number] of [[CENTER, 200.5], [HIGH, 800.75], [REFERENCE, 105.25], [OFFSET, -31]]) {
        this.put(table + 4 * width, bits(number));
      }
      const [, b0, , b1] = width < 10 ? LONG : SHORT;
      if (mask & 1) this.put(this.base + 44, b0);
      if (mask & 2) this.put(this.base + 1032, b1);
    }
    if (!gate) {
      const pair = command === CW ? [command, cache] : [cache, command];
      if (this.load(pair[0], 2) !== this.load(pair[1], 2)) this.build(this.load(command, 2));
    }
    this.events.push(boundary(0x118032d8, 0x118039d8, STACK, 0x11830000));
    return Buffer.concat([...this.events, this.snapshot()]);
  }
}

export function* cwDataTrials(tables: Tables): Generator<Buffer> {
  const image = cwDataImage(tables);
  for (const [low, high] of [[2, 7], [3, 8], [4, 9]] as const) {
    for (const seed of [0, 0x5a5a5a5a]) {
      for (const [mode, other] of [[low, high], [high, low]] as const) {
        for (let width = 0; width < 18; width++) yield new CwDataTrial(image, seed).select(mode, mode, width, 999, width - 8);
        yield new CwDataTrial(image, seed).select(mode, mode, 256, 0, 0);
        for (const width of [999, 32767, 32768, 65535]) yield new CwDataTrial(image, seed).select(mode, mode, width, 16, 0);
        for (const width of [10, 999, 65535]) yield new CwDataTrial(image, seed).select(mode, mode, width, width, 12);
        yield new CwDataTrial(image, seed).select(mode, mode, 10, 999, 12, 1);
        for (const old of [16, 17]) yield new CwDataTrial(image, seed).select(mode, other, 17, old, -7);
      }
      if (low === 2) {
        for (const width of [9, 10]) {
          for (const [mask, shift] of [-32768, -7, 1, 32767].entries()) {
            yield new CwDataTrial(image, seed).select(7, 7, width, 999, shift, 0, mask);
          }
        }
      }
    }
  }
}

export function checkRxIfCwData(actual: Uint8Array, tables: Tables): number {
  let pos = 0, trial = 0;
  for (const expected of cwDataTrials(tables)) {
    const end = pos + expected.length;
    if (!expected.equals(actual.subarray(pos, end))) throw new Error(`unexpected RX IF CW/RTTY/DATA trial ${trial}`);
    pos = end;
    trial++;
  }
  if (pos !== actual.byteLength) throw new Error("extra RX IF CW/RTTY/DATA data");
  return trial;
}

export function checkRxIfCwDataReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < RX_IF_CW_DATA_PREFIX_BYTES) throw new Error("missing or malformed RX IF CW table");
  const tables = new Map<number, Uint8Array>();
  let offset = 0;
  for (const [address, size] of RX_IF_CW_DATA_TABLE_LAYOUT) {
    tables.set(address, bytes.subarray(offset, offset + size));
    offset += size;
  }
  return { records: checkRxIfCwData(bytes.subarray(offset), tables) };
}
