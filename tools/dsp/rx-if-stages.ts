// DSP 02-05 RX IF stage loader and SSB builder: standalone RAM effects and full probe trace.
import { bits, value, words } from "./words.ts";

const L2 = 0x11800000;
const HIGH = 0x1182d090, REFERENCE = 0x1182d0e8;
const OFFSETS = [0x1182d270, 0x1182d218] as const;
const SSB_B = [0x1182d448, 0x1182d608] as const;
const SSB_A = [0x1182d480, 0x1182d640] as const;
const FM_B = [0x1182da30, 0x1182da90] as const;
const FM_A = [0x1182da58, 0x1182dab8] as const;
const FILTER = 0x1182db8c, HISTORY = 0x1182e370, COMMAND = 0x1183208e;
const DESCRIPTOR = 0x11835df4, COEFFICIENTS = 0x11835df8, SHIFT = 0x11835dfc, HZ = 0x11835e00;
const STACK = 0x11835d20, STORE = 0x80000000;
const LOADER = 0x11802320, LINK = 0x11802620;
const IDLES = Buffer.of(0, 0);
const f = Math.fround;

export function loadIfStages(ram: Buffer, state: number): void {
  const base = state - L2;
  for (const bank of [base + 36, base + 1024]) {
    const source = ram.readUInt32LE(bank + 4);
    if (source === ram.readUInt32LE(bank + 8)) continue;
    const count = ram.readUInt16LE(bank);
    if (![1, 7, 12].includes(count)) throw new RangeError("outside tested RX IF section counts");
    ram.writeUInt32LE(source, bank + 8);
    const start = source - L2;
    for (let j = 0; j < 12; j += 4) ram.writeUInt32LE(ram.readUInt32LE(start + j), bank + 16 + j);
    for (let i = 1; i < count; i++) {
      const at = bank + 16 + 12 * i;
      ram.writeFloatLE(1, at);
      ram.writeUInt32LE(ram.readUInt32LE(start + 8 + 4 * i), at + 4);
      ram.writeFloatLE(1, at + 8);
    }
  }
}

function step(hz: number): number {
  return f(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

export function buildSsbIf(ram: Buffer, state: number, width: number): void {
  const base = state - L2;
  const mode = ram.readUInt16LE(base);
  if (mode > 1) throw new RangeError("outside tested SSB modes");
  const cached = ram.readUInt16LE(base + 2 + 2 * mode);
  if (!Number.isInteger(width) || width < 0 || width > 20 || cached > 20) {
    throw new RangeError("outside tested SSB width rows");
  }
  const offsets = ram.readUInt32LE(0x35df8);
  if (offsets !== 0x1182d218 && offsets !== 0x1182d270) throw new RangeError("unknown SSB offset table");
  const high = ram.readFloatLE(0x2d090 + 4 * width);
  const ref = ram.readFloatLE(0x2d0e8 + 4 * cached);
  const offset = ram.readFloatLE(offsets - L2 + 4 * cached);
  const shift = ram.readInt16LE(0x3208e);
  ram.writeInt16LE(shift, 0x35dfc);
  ram.writeFloatLE(shift * 10, 0x35e00);
  ram.writeUInt32LE(0x1182d0e8, 0x35df4);
  ram.writeFloatLE(high, base + 1012);
  ram.writeFloatLE(step(high), base + 1016);
  ram.writeFloatLE(ref, base + 2000);
  ram.writeFloatLE(ref, base + 2004);
  ram.writeFloatLE(step(f(ref - offset + shift * 10)), base + 2008);
  for (const [bank, source, denominator] of [
    [base + 36, 0x1182d448, 0x1182d480], [base + 1024, 0x1182d608, 0x1182d640],
  ]) {
    ram.writeUInt16LE(12, bank);
    ram.writeUInt32LE(source, bank + 4);
    ram.writeUInt32LE(denominator, bank + 12);
  }
  loadIfStages(ram, state);
  for (const at of [base + 628, base + 1616, 0x2e370]) ram.fill(0, at, at + 384);
  for (const offset of [32, 1020, 2012]) ram.writeUInt32LE(0, base + offset);
}

export const RX_IF_STAGES_TABLE_LAYOUT: readonly (readonly [address: number, size: number])[] = [
  [HIGH, 84], [REFERENCE, 84], [OFFSETS[0], 84], [OFFSETS[1], 84],
  [SSB_B[0], 56], [SSB_B[1], 56], [FM_B[0], 36], [FM_B[1], 36],
];
export const RX_IF_STAGES_PREFIX_BYTES = RX_IF_STAGES_TABLE_LAYOUT.reduce((sum, [, size]) => sum + size, 0);

type Tables = ReadonlyMap<number, Uint8Array>;

export function stageImage(tables: Tables): Buffer {
  const image = Buffer.alloc(0x11835e0c - HIGH);
  for (const [address, size] of RX_IF_STAGES_TABLE_LAYOUT) {
    const data = tables.get(address);
    if (data?.byteLength !== size) throw new Error("missing or malformed RX IF stage table");
    image.set(data, address - HIGH);
  }
  return image;
}

function stepBits(hz: number): number {
  return bits(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

export class StageTrial {
  readonly base: number;
  readonly ram: Buffer;
  readonly events: Buffer[] = [];
  readonly windows: readonly (readonly [address: number, size: number])[];

  constructor(image: Buffer, seed: number) {
    this.base = FILTER + (seed ? 4096 : 0);
    this.ram = Buffer.from(image);
    this.windows = [
      [this.base - 4, 2024],
      [HISTORY - 4, 392],
      [COMMAND - 2, 8],
      [DESCRIPTOR - 4, 28],
    ];
    for (const [address, size] of this.windows) {
      for (let i = 0; i < size; i++) this.ram[address - HIGH + i] = 0x80 | (((address + i) ^ seed) & 0x7f);
    }
  }

  snapshot(): Buffer {
    return Buffer.concat(this.windows.map(([a, n]) => this.ram.subarray(a - HIGH, a - HIGH + n)));
  }

  private put(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    const i = address - HIGH;
    if (size === 8) this.ram.fill(0, i, i + 8);
    else this.ram.writeUIntLE(word >>> 0, i, size);
  }

  private access(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    const data = size === 8 ? Buffer.alloc(8) : words(word).subarray(0, size);
    this.events.push(words(address), Buffer.of(size), data);
  }

  private load(address: number, size: 2 | 4 = 4): number {
    const word = size === 4 ? this.ram.readUInt32LE(address - HIGH) : this.ram.readUInt16LE(address - HIGH);
    this.access(address, word, size);
    return word;
  }

  private store(address: number, word: number, size: 1 | 2 | 4 | 8 = 4): void {
    this.access(STORE | address, word, size);
    this.put(address, word, size);
  }

  private expand(bank: number, src: number, first: boolean): void {
    this.store(bank + 8, src);
    const lead = this.load(src);
    let ptr = this.load(bank + 4);
    this.store(bank + 16, lead);
    let tail = 0, count = 0;
    if (first) {
      tail = this.load(bank + 4);
      count = this.load(bank, 2);
    }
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
    if (first && count > 1) this.load(bank + 4);
  }

  private loader(link: number, b4: number, a6: number): void {
    this.events.push(words(LOADER), Buffer.of(0), words(link, STACK, this.base, b4, a6));
    const first = this.base + 36, second = this.base + 1024;
    for (const bank of [first, second]) {
      const old = this.load(bank + 8);
      const src = this.load(bank + 4);
      if (src !== old) this.expand(bank, src, bank === first);
    }
  }

  direct(layout: number, mask: number): Buffer {
    const fm = layout < 2;
    for (const [i, offset] of [36, 1024].entries()) {
      const bank = this.base + offset;
      const src = fm ? FM_B[layout] : SSB_B[i];
      const count = fm ? 7 : i === layout - 2 ? 1 : 12;
      this.put(bank, count, 2);
      this.put(bank + 4, src);
      if (mask & (1 << i)) this.put(bank + 8, src);
      if (fm) this.put(bank + 12, FM_A[layout]);
    }
    this.loader(0x11800000, fm ? this.base + 1024 : 0, fm ? 0x1182db70 : 0xffffffff);
    return Buffer.concat([...this.events, IDLES, this.snapshot()]);
  }

  private activeSlot(): number {
    return this.base + 2 + 2 * this.load(this.base, 2);
  }

  build(mode: number, width: number, cached: number, offsets: number, shift: number, mask: number): Buffer {
    const base = this.base;
    this.put(base, mode, 2);
    this.put(base + 2 + 2 * mode, cached, 2);
    this.put(COEFFICIENTS, OFFSETS[offsets]);
    this.put(COMMAND, shift & 0xffff, 2);
    for (const [i, offset] of [44, 1032].entries()) {
      if (mask & (1 << i)) this.put(base + offset, SSB_B[i]);
    }
    const high = this.load(HIGH + 4 * width);
    this.store(base + 36, 12, 2);
    this.store(base + 48, SSB_A[0]);
    let slot = this.activeSlot();
    const firstStep = stepBits(value(this.load(HIGH + 4 * width)));
    this.store(base + 1024, 12, 2);
    this.store(base + 40, SSB_B[0]);
    this.store(base + 1028, SSB_B[1]);
    this.store(base + 1036, SSB_A[1]);
    this.store(base + 1012, high);
    this.store(base + 1016, firstStep);
    let index = this.load(slot, 2);
    const raw = this.load(COMMAND, 2);
    const hz = 10 * (this.load(COMMAND, 2) - (raw & 0x8000 ? 65536 : 0));
    const ref = this.load(REFERENCE + 4 * index);
    slot = this.activeSlot();
    const table = this.load(COEFFICIENTS);
    this.store(base + 2000, ref);
    this.store(base + 2004, ref);
    index = this.load(slot, 2);
    this.store(SHIFT, raw, 2);
    this.store(DESCRIPTOR, REFERENCE);
    this.store(HZ, bits(hz));
    const offset = this.load(table + 4 * index);
    const second = f(value(ref) - value(offset) + hz);
    this.store(base + 2008, stepBits(second));
    this.loader(LINK, bits(second), COMMAND);
    for (let i = 0; i < 384; i += 8) {
      for (const start of [base + 628, base + 1616]) {
        for (let j = 0; j < 8; j++) this.store(start + i + j, 0, 1);
      }
      this.store(HISTORY + i, 0, 8);
    }
    this.store(base + 32, 0);
    this.store(base + 2012, 0);
    this.events.push(IDLES);
    this.store(base + 1020, 0);
    return Buffer.concat([...this.events, this.snapshot()]);
  }
}

export function* stageTrials(tables: Tables): Generator<Buffer> {
  const image = stageImage(tables);
  for (const seed of [0, 0x5a5a5a5a]) {
    for (let layout = 0; layout < 4; layout++) {
      for (let mask = 0; mask < 4; mask++) yield new StageTrial(image, seed).direct(layout, mask);
    }
    for (const mode of [0, 1]) {
      for (let width = 0; width < 21; width++) yield new StageTrial(image, seed).build(mode, width, width, mode, 0, 0);
      for (const shift of [1, -1, 32767, -32768]) yield new StageTrial(image, seed).build(mode, 20, 0, 1 - mode, shift, 0);
      for (let mask = 0; mask < 4; mask++) yield new StageTrial(image, seed).build(mode, 3, 19, 1 - mode, -7, mask);
    }
  }
}

export function checkRxIfStages(actual: Uint8Array, tables: Tables): number {
  let pos = 0, index = 0;
  for (const row of stageTrials(tables)) {
    const end = pos + row.length;
    if (!row.equals(actual.subarray(pos, end))) throw new Error(`unexpected RX IF stage trial ${index}`);
    pos = end;
    index++;
  }
  if (pos !== actual.byteLength) throw new Error("extra RX IF stage data");
  return index;
}

export function checkRxIfStagesReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < RX_IF_STAGES_PREFIX_BYTES) throw new Error("missing or malformed RX IF stage table");
  const tables = new Map<number, Uint8Array>();
  let offset = 0;
  for (const [address, size] of RX_IF_STAGES_TABLE_LAYOUT) {
    tables.set(address, bytes.subarray(offset, offset + size));
    offset += size;
  }
  return { records: checkRxIfStages(bytes.subarray(offset), tables) };
}
