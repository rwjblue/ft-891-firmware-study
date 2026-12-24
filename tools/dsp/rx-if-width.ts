// DSP 02-05 RX IF width selectors: standalone RAM effects and full ordered probe trace.
import { bits, value, words } from "./words.ts";

const L2 = 0x11800000, STATE = 0x1182db8c, STAGES = 0x1182e370;
const STACK = 0x11835d20, STORE = 0x80000000;
const COMMANDS = 0x1183200c, SELECTOR = 0x11835e04, OFFSET = 0x11835df8, READY = 0x11835e06;
const SSB_BUILD = 0x118024d0, STAGE_LOAD = 0x11802320;
const USB = 0x33, LSB = 0x32, FM = 0x38, AM = 0x37;
const SSB_INFO: Readonly<Record<number, readonly [center: number, offsets: number, link: number]>> = {
  [USB]: [0x1182d038, 0x1182d270, 0x11802710],
  [LSB]: [0x1182cfe0, 0x1182d218, 0x11802790],
};
const AM_COUNTS = 0x1182da08, AM_B = 0x1182da10, AM_A = 0x1182da20;
const FM_COUNTS = 0x1182db68, FM_B = 0x1182db70, FM_A = 0x1182db80;
const AM_POINTERS = [0x1182d6a0, 0x1182d7c8, 0x1182d888, 0x1182d948] as const;
const START = 0x1182cfe0, END = 0x11835e0c;
const IDLES = Buffer.of(0, 0);
const COMMAND = { usb: 0x11832072, lsb: 0x11832070, fm: 0x1183207c, am: 0x1183207a };
const f = Math.fround;

export type RxIfSelector = keyof typeof COMMAND;
type HelperEntry = { target: number; link: number; a4: number; b4: number; a6?: number };

export function selectRxIfWidth(ram: Buffer, selector: RxIfSelector, base = STATE): HelperEntry | null {
  const half = (address: number) => ram.readUInt16LE(address - L2);
  const word = (address: number) => ram.readUInt32LE(address - L2);
  const setHalf = (address: number, x: number) => ram.writeUInt16LE(x, address - L2);
  const setWord = (address: number, x: number) => ram.writeUInt32LE(x, address - L2);
  if (base !== STATE && base !== STATE + 4096) throw new Error("unexpected RX IF state address");
  const slot = half(base);
  if (slot >= 10) throw new Error("outside the ten RX IF width slots");
  const raw = half(COMMAND[selector]);
  const index = Math.min(raw, selector === "fm" ? 1 : selector === "am" ? 3 : 20);
  let call: HelperEntry | null = null;
  if (selector === "usb" || selector === "lsb") {
    const usb = selector === "usb";
    const center = ram.readFloatLE((usb ? 0x1182d038 : 0x1182cfe0) + 4 * index - L2);
    ram.writeFloatLE(center, base + 24 - L2);
    ram.writeFloatLE(f(center * f(1 / 96000)) * f(2 * Math.PI), base + 28 - L2);
    setWord(0x11835df8, usb ? 0x1182d270 : 0x1182d218);
    call = { target: SSB_BUILD, link: usb ? 0x11802710 : 0x11802790, a4: base, b4: index };
  } else {
    const fm = selector === "fm";
    const count = half((fm ? FM_COUNTS : AM_COUNTS) + 2 * index);
    const b = word((fm ? FM_B : AM_B) + 4 * index);
    const a = word((fm ? FM_A : AM_A) + 4 * index);
    if (count !== (fm ? 7 : index === 0 ? 24 : 15)) throw new Error("unexpected RX IF stage count");
    for (const bank of [base + 36, base + 1024]) {
      setHalf(bank, count);
      setWord(bank + 4, b);
      setWord(bank + 12, a);
      if (!fm && word(bank + 8) !== b) {
        setWord(bank + 8, b);
        for (const offset of [0, 4, 8]) setWord(bank + 16 + offset, word(b + offset));
        for (let i = 1; i < count; i++) {
          const dst = bank + 16 + 12 * i;
          setWord(dst, 0x3f800000);
          setWord(dst + 4, word(b + 4 * (i + 2)));
          setWord(dst + 8, 0x3f800000);
        }
      }
    }
    if (fm) call = { target: STAGE_LOAD, link: 0x1180281a, a4: base, b4: base + 1024, a6: FM_B };
    for (const offset of [32, 1020, 2012]) setWord(base + offset, 0);
    for (const address of [base + 628, base + 1616, STAGES]) ram.fill(0, address - L2, address + 384 - L2);
  }
  setHalf(base + 2 + 2 * slot, index);
  setHalf(SELECTOR, index);
  setHalf(READY, 1);
  return call;
}

export const RX_IF_WIDTH_TABLE_LAYOUT: readonly (readonly [address: number, size: number])[] = [
  [0x1182d038, 84], [0x1182cfe0, 84], [AM_COUNTS, 8], [AM_B, 16], [AM_A, 16],
  [FM_COUNTS, 6], [FM_B, 12], [FM_A, 12],
  [AM_POINTERS[0], 104], [AM_POINTERS[1], 68], [AM_POINTERS[2], 68], [AM_POINTERS[3], 68],
];
export const RX_IF_WIDTH_PREFIX_BYTES = RX_IF_WIDTH_TABLE_LAYOUT.reduce((sum, [, size]) => sum + size, 0);

type Tables = ReadonlyMap<number, Uint8Array>;

export function widthTables(tables: Tables): Buffer {
  const image = Buffer.alloc(END - START);
  for (const [address, size] of RX_IF_WIDTH_TABLE_LAYOUT.slice(0, 8)) {
    const data = tables.get(address);
    if (data?.byteLength !== size) throw new Error("missing or malformed RX IF width table");
    image.set(data, address - START);
  }
  const fmCounts = tables.get(FM_COUNTS)!;
  const fmView = new DataView(fmCounts.buffer, fmCounts.byteOffset, fmCounts.byteLength);
  if (fmView.getUint16(0, true) !== 7 || fmView.getUint16(2, true) !== 7) {
    throw new Error("unexpected FM width bank layout");
  }
  const amCounts = tables.get(AM_COUNTS)!;
  const amB = tables.get(AM_B)!;
  const amCountView = new DataView(amCounts.buffer, amCounts.byteOffset, amCounts.byteLength);
  const amBView = new DataView(amB.buffer, amB.byteOffset, amB.byteLength);
  const counts = [0, 1, 2, 3].map(i => amCountView.getUint16(2 * i, true));
  const pointers = [0, 1, 2, 3].map(i => amBView.getUint32(4 * i, true));
  if (counts[0] !== 24 || counts[1] !== 15 || counts[2] !== 15 || counts[3] !== 15 ||
      pointers.some((p, i) => p !== AM_POINTERS[i])) {
    throw new Error("unexpected AM width bank layout");
  }
  for (let i = 0; i < 4; i++) {
    const address = pointers[i], size = 4 * (counts[i] + 2);
    const data = tables.get(address);
    if (data?.byteLength !== size) throw new Error("missing or malformed AM numerator table");
    image.set(data, address - START);
  }
  return image;
}

export class WidthTrial {
  readonly base: number;
  readonly ram: Buffer;
  readonly events: Buffer[] = [];
  readonly windows: readonly (readonly [start: number, end: number])[];

  constructor(image: Buffer, seed: number, base = STATE) {
    this.base = base;
    this.ram = Buffer.from(image);
    this.windows = [
      [base - 4, base + (base === STATE ? 2016 : 2020)],
      [STAGES - 4, STAGES + 388],
      [COMMANDS + 96, COMMANDS + 116],
      [OFFSET - 8, END],
    ];
    for (const [rawStart, end] of this.windows) {
      const start = Math.max(rawStart, STATE);
      for (let address = start; address < end; address++) {
        this.ram[address - START] = 0x80 | ((address ^ seed) & 0x7f);
      }
    }
  }

  snapshot(): Buffer {
    return Buffer.concat(this.windows.map(([a, b]) => this.ram.subarray(a - START, b - START)));
  }

  private put(address: number, val: number, size: 1 | 2 | 4 | 8 = 2): void {
    const i = address - START;
    if (size === 8) this.ram.fill(0, i, i + 8);
    else this.ram.writeUIntLE(val >>> 0, i, size);
  }

  private access(address: number, val: number, size: 1 | 2 | 4 | 8 = 4): void {
    const data = size === 8 ? Buffer.alloc(8) : words(val).subarray(0, size);
    this.events.push(words(address), Buffer.of(size), data);
  }

  private store(address: number, val: number, size: 1 | 2 | 4 | 8 = 4): void {
    this.access(STORE | address, val, size);
    this.put(address, val, size);
  }

  private load(address: number, size: 2 | 4 = 4): number {
    const val = size === 4 ? this.ram.readUInt32LE(address - START) : this.ram.readUInt16LE(address - START);
    this.access(address, val, size);
    return val;
  }

  private cache(mode: number, index: number): void {
    this.store(this.base + 2 + 2 * mode, index, 2);
  }

  private sideband(command: number, index: number): void {
    const [table, offsets, link] = SSB_INFO[command];
    const center = this.load(table + 4 * index);
    const hz = value(this.load(table + 4 * index));
    this.cache(this.load(this.base, 2), index);
    this.store(SELECTOR, index, 2);
    const step = f(hz * f(1 / 96000)) * f(2 * Math.PI);
    this.store(this.base + 28, bits(step));
    this.store(this.base + 24, center);
    this.store(OFFSET, offsets);
    this.events.push(words(SSB_BUILD, link, STACK, this.base, index), IDLES);
    this.store(READY, 1, 2);
  }

  private fm(index: number, first: number, second: number): void {
    const mode = this.load(this.base, 2);
    const count = this.load(FM_COUNTS + 2 * index, 2);
    const b = this.load(FM_B + 4 * index);
    const a = this.load(FM_A + 4 * index);
    this.cache(mode, index);
    this.store(first, count, 2);
    this.store(first + 4, b);
    this.store(SELECTOR, index, 2);
    this.store(first + 12, a);
    this.store(second + 4, b);
    this.store(second, count, 2);
    this.store(second + 12, a);
    this.events.push(words(STAGE_LOAD, 0x1180281a, STACK, this.base, second, FM_B));
  }

  private am(index: number, first: number, second: number): void {
    const mode = this.load(this.base, 2);
    const b = this.load(AM_B + 4 * index);
    const count = this.load(AM_COUNTS + 2 * index, 2);
    const a = this.load(AM_A + 4 * index);
    this.cache(mode, index);
    this.store(first + 4, b);
    const changed = this.load(first + 4) !== this.load(first + 8);
    this.store(second, count, 2);
    this.store(second + 4, b);
    this.store(first + 12, a);
    this.store(second + 12, a);
    this.store(first, count, 2);
    if (changed) {
      this.store(first + 8, b);
      const lead = this.load(b);
      this.store(SELECTOR, index, 2);
      this.expand(first, lead, count, true);
      this.load(first + 4);
    } else {
      this.store(SELECTOR, index, 2);
    }
    if (this.load(second + 8) !== this.load(second + 4)) {
      this.store(second + 8, b);
      this.expand(second, this.load(b), count, false);
    }
  }

  private expand(bank: number, lead: number, count: number, firstBank: boolean): void {
    let src = this.load(bank + 4);
    this.store(bank + 16, lead);
    let tail = 0;
    if (firstBank) {
      tail = this.load(bank + 4);
      this.load(bank, 2);
    }
    const middle = this.load(src + 4);
    if (!firstBank) tail = this.load(bank + 4);
    this.store(bank + 20, middle);
    if (!firstBank) this.load(bank, 2);
    this.store(bank + 24, this.load(tail + 8));
    for (let stage = 1; stage < count; stage++) {
      const dst = bank + 16 + 12 * stage;
      this.store(dst, bits(1.0));
      src = this.load(bank + 4);
      this.store(dst + 4, this.load(src + 4 * (stage + 2)));
      this.store(dst + 8, bits(1.0));
      this.load(bank, 2);
    }
  }

  private clearHistories(): void {
    for (let offset = 0; offset < 384; offset += 8) {
      for (const start of [this.base + 628, this.base + 1616]) {
        for (let i = 0; i < 8; i++) this.store(start + offset + i, 0, 1);
      }
      this.store(STAGES + offset, 0, 8);
    }
    this.store(this.base + 32, 0);
    this.store(READY, 1, 2);
    this.store(this.base + 2012, 0);
    this.events.push(IDLES);
    this.store(this.base + 1020, 0);
  }

  select(command: number, mode: number, width: number, old = 999, matches?: number): Buffer {
    const address = COMMANDS + 2 * command;
    this.put(address, width, 2);
    this.put(this.base, mode, 2);
    this.put(this.base + 2 + 2 * mode, old, 2);
    this.events.push(words(old).subarray(0, 2));
    if (matches !== undefined) {
      for (const bank of [0, 1]) {
        const previous = matches & (1 << bank) ? width : 1;
        const ptr = this.ram.readUInt32LE(AM_B - START + 4 * previous);
        const descriptor = this.base + 36 + 988 * bank;
        this.put(descriptor, 15, 2);
        this.put(descriptor + 8, ptr, 4);
      }
    }
    const raw = this.load(address, 2);
    if (command in SSB_INFO) {
      this.sideband(command, Math.min(raw, 20));
    } else {
      const first = this.base + 36, second = this.base + 1024;
      if (command === FM) this.fm(Math.min(raw, 1), first, second);
      else this.am(Math.min(raw, 3), first, second);
      this.clearHistories();
    }
    return Buffer.concat([...this.events, this.snapshot()]);
  }
}

export function* widthTrials(tables: Tables): Generator<Buffer> {
  const image = widthTables(tables);
  for (const [command, mode, limit] of [[USB, 0, 20], [LSB, 1, 20], [FM, 6, 1], [AM, 5, 3]] as const) {
    for (const seed of [0, 0x5a5a5a5a]) {
      for (let width = 0; width < limit + 2; width++) yield new WidthTrial(image, seed).select(command, mode, width);
      for (const width of [256, 999, 32767, 32768, 65535]) yield new WidthTrial(image, seed).select(command, mode, width);
      const base = STATE + (seed ? 4096 : 0);
      for (let slot = 0; slot < 10; slot++) {
        for (const old of [1, 999]) yield new WidthTrial(image, seed, base).select(command, slot, 1, old);
      }
      if (command === AM) {
        for (const width of [0, 2]) {
          for (let mask = 0; mask < 4; mask++) yield new WidthTrial(image, seed, base).select(AM, mode, width, 999, mask);
        }
      }
    }
  }
}

export function checkRxIfWidth(actual: Uint8Array, tables: Tables): number {
  let pos = 0, index = 0;
  for (const expected of widthTrials(tables)) {
    const end = pos + expected.length;
    if (!expected.equals(actual.subarray(pos, end))) throw new Error(`unexpected RX IF width trial ${index}`);
    pos = end;
    index++;
  }
  if (pos !== actual.byteLength) throw new Error("extra RX IF width data");
  return index;
}

export function checkRxIfWidthReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < RX_IF_WIDTH_PREFIX_BYTES) throw new Error("missing or malformed RX IF width table");
  const tables = new Map<number, Uint8Array>();
  let offset = 0;
  for (const [address, size] of RX_IF_WIDTH_TABLE_LAYOUT) {
    tables.set(address, bytes.subarray(offset, offset + size));
    offset += size;
  }
  return { records: checkRxIfWidth(bytes.subarray(offset), tables) };
}
