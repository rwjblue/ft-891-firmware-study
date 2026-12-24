// DSP 02-05 CW APF reset and command windows, before sample processing.
import { refinedDivision } from "./tx-compression.ts";
import { bits, words } from "./words.ts";

export const CONTROL = 0x1182b0a0;
export const FILTER = 0x1182c4bc;
export const COMMAND = 0x118320de;
export const INIT = 0x118061a4;
export const UPDATE = 0x11805c60;
export const PROCESS = 0x11806570;
export const RUN = 0x1180692c;
export const STACK = 0x11835d20;
export const BLOCK = STACK - 512;
const RETURN = 0x11800000;
const STORE = 0x80000000;
const f = Math.fround;

// Return link, descriptor and delay offsets, coefficient pointer, length.
const FIRS: readonly [link: number, desc: number, line: number, table: number, count: number][] = [
  [0x11806202, 40, 88, 0x1182b5a0, 291],
  [0x11806228, 1252, 1300, 0x1182b110, 291],
  [0x11806240, 56, 88, 0x1182bd28, 189],
  [0x11806258, 1268, 1300, 0x1182ba30, 189],
  [0x11806270, 72, 88, 0x1182c1b8, 101],
  [0x1180628e, 1284, 1300, 0x1182c020, 101],
  [0x118062b0, 2464, 2480, 0x1182c350, 91],
];

function access(events: Buffer[], address: number, data: Buffer): void {
  events.push(words(address), Buffer.of(data.length), data);
}

export class Apf {
  readonly seed: number;
  control: Buffer;
  filter: Buffer;
  events: Buffer[] = [];
  private word = 0;

  constructor(seed: number) {
    this.seed = seed;
    this.control = Buffer.alloc(120, seed ? 0x5a : 0xa5);
    this.filter = Buffer.alloc(2856, seed ? 0xa5 : 0x5a);
  }

  private reg(offset: number): number {
    return this.seed ? (this.seed ^ offset) >>> 0 : 0;
  }

  private call(...args: number[]): void {
    this.events.push(words(...args));
  }

  private load(address: number): number {
    let val: number;
    if (address === COMMAND) {
      val = this.word;
    } else {
      const [ram, base] = address >= FILTER ? [this.filter, FILTER] : [this.control, CONTROL];
      val = ram.readUInt16LE(address - base + 4);
    }
    const data = Buffer.alloc(2);
    data.writeUInt16LE(val & 0xffff);
    access(this.events, address, data);
    return val;
  }

  private store(address: number, val = 0, size: 1 | 2 | 4 | 8 = 2): void {
    const data = size === 8 ? Buffer.alloc(8) : words(val).subarray(0, size);
    access(this.events, STORE | address, data);
    const [ram, base] = address >= FILTER ? [this.filter, FILTER] : [this.control, CONTROL];
    ram.set(data, address - base + 4);
  }

  private save(sp: number, link: number): [number, Buffer][] {
    const saved: [number, Buffer][] = [[sp, words(0x11835d28)]];
    const lows = [0x38, 0x1030, 0x30, 0x1028, 0x28];
    for (let i = 0; i < lows.length; i++) {
      const low = lows[i];
      let lo = this.reg(low), hi = this.reg(low + 4);
      // The two callers preserve their incoming link in different A registers.
      if (link === 0x118061c8 && low === 0x30) hi = RETURN;
      if (link === 0x11806938) {
        if (low === 0x38) lo = RETURN;
        if (low === 0x30) hi = BLOCK;
      }
      saved.push([sp - 8 * (i + 1), words(lo, hi)]);
    }
    saved.push([sp - 48, words(this.reg(0x1008), link)]);
    for (const [address, data] of saved) access(this.events, STORE | address, data);
    return saved;
  }

  private restore(saved: [number, Buffer][]): void {
    for (const [address, data] of saved.toReversed()) access(this.events, address, data);
  }

  private reset(): void {
    const saved: [number, Buffer][] = [
      [STACK, words(this.reg(44))],
      [STACK - 8, words(this.reg(48), this.reg(52))],
      [STACK - 16, words(this.reg(40))],
    ];
    for (const [address, data] of saved) access(this.events, STORE | address, data);
    this.store(CONTROL + 108);
    this.store(CONTROL, 0xffff);
    this.call(0x118061c8);
    this.parameters(false, STACK - 24, 0x118061c8);
    this.call(0x118061e2, FILTER, 0, 2848);
    this.store(FILTER, 0, 4);
    for (let offset = 4; offset < 2836; offset += 8) this.store(FILTER + offset, 0, 8);
    for (let offset = 2836; offset < 2848; offset++) this.store(FILTER + offset, 0, 1);
    for (const [link, desc, line, table, count] of FIRS) {
      this.call(link, FILTER + desc, FILTER + line, table, count);
      for (let i = 0; i < count; i++) this.store(FILTER + line + 4 * i, 0, 4);
      [FILTER + line, table, count, 0].forEach((val, i) => this.store(FILTER + desc + 4 * i, val, 4));
    }
    this.store(FILTER + 2844);
    this.store(FILTER + 2846);
    this.restore(saved);
  }

  private storePair(offset: number, first: number, second: number): void {
    // These unaligned pairs appear as eight single-byte stores.
    const raw = words(bits(first), bits(second));
    for (let i = 0; i < 8; i++) this.store(CONTROL + offset + i, raw[i], 1);
  }

  private tangent(process: boolean, width: number): number {
    // Preserve the supplied controls for the reset/process/runner experiment.
    this.call(process ? 0x11806604 : 0x11805ce8, bits(width * Math.PI / 12000));
    return this.word === 1 ? 0.125 : 0.0625;
  }

  private refresh(process: boolean): void {
    const width = 10 * this.word;
    this.store(CONTROL + 4, bits(width), 4);
    this.store(CONTROL + 110);
    const t = this.tangent(process, width);
    this.store(CONTROL + 8, bits(t), 4);
    const square = f(t * t), gain = f(t * f(1000 / 30)), loss = f(t * f(1 / 30));
    const denominator = f(f(1 + loss) + square);
    const numerators = [
      f(f(1 + gain) + square),
      f(2 * (square - 1)),
      f(1 - f(square + gain)),
      f(f(1 - loss) + square),
    ];
    const links = process
      ? [0x1180664c, 0x11806668, 0x11806684, 0x118066a0]
      : [0x11805d30, 0x11805d4c, 0x11805d68, 0x11805d84];
    const [a, b, c, d] = numerators.map((num, i) => {
      const result = refinedDivision(num, denominator);
      this.call(links[i], bits(num), bits(denominator), bits(result));
      return result;
    });
    this.store(CONTROL + 36, bits(d), 4);
    this.storePair(28, 1, b);
    const scale = f(0.001);
    this.store(CONTROL + 20, bits(c * scale), 4);
    this.storePair(12, a * scale, b * scale);
    for (let offset = 44; offset < 108; offset++) this.store(CONTROL + offset, 0, 1);
    if (process) this.load(CONTROL);
    this.store(CONTROL + 108, 1);
  }

  private parameters(process: boolean, sp: number, link: number): boolean {
    const saved = this.save(sp, link);
    let cached: number, word: number;
    if (process) {
      cached = this.load(CONTROL);
      word = this.load(COMMAND);
    } else {
      word = this.load(COMMAND);
      cached = this.load(CONTROL);
    }
    if (word !== cached) {
      this.store(CONTROL, this.load(COMMAND));
      if (word > 0 && word < 4096) {
        this.refresh(process);
      } else {
        this.store(CONTROL);
        word = 0;
      }
    }
    if (process && word && this.load(CONTROL + 108)) {
      this.call(0x11806744, BLOCK, CONTROL + 12, CONTROL + 32, CONTROL + 44, sp - 248, 48);
      return false;
    }
    this.restore(saved);
    return true;
  }

  private runner(): boolean {
    const saved = this.save(STACK, RETURN);
    this.call(0x11806938, BLOCK);
    if (!this.parameters(true, STACK - 56, 0x11806938)) return false;
    const cached = this.load(FILTER);
    const word = this.load(COMMAND);
    if (word !== cached) {
      this.store(FILTER, this.load(COMMAND));
      const mode = word >>> 12;
      if (mode === 1 || mode === 2 || mode === 3) {
        this.store(FILTER + 2846, mode);
        const width = 10 * (this.load(FILTER) & 0xfff);
        this.store(FILTER + 4, bits(width), 4);
        this.call(0x11806a08, bits(3000 - width), bits(12000));
        return false;
      }
      this.store(FILTER + 2844);
      this.store(FILTER);
    }
    this.store(FILTER + 2844);
    this.restore(saved);
    return true;
  }

  window(entry: number, word: number, gate?: number): Buffer {
    this.word = word;
    this.events = [];
    const beforeControl = Buffer.from(this.control);
    const beforeFilter = Buffer.from(this.filter);
    if (gate !== undefined) {
      this.control.writeUInt16LE(word, 4);
      this.control.writeUInt16LE(gate, 112);
    }
    let returned: boolean;
    if (entry === INIT) {
      this.reset();
      returned = true;
    } else if (entry === RUN) {
      returned = this.runner();
    } else {
      returned = this.parameters(entry === PROCESS, STACK, RETURN);
    }
    const record = Buffer.concat([...this.events, this.control, this.filter]);
    if (!returned) {
      this.control = beforeControl;
      this.filter = beforeFilter;
    }
    return record;
  }
}

export function* apfTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const state = new Apf(seed);
    for (const word of [0, 0, 1, 1, 0xffff]) yield state.window(INIT, word);
    for (const word of [0, 1, 1, 2, 0xfff, 0x1000, 0x1000, 0x8001, 0xffff, 0]) {
      yield state.window(UPDATE, word);
    }
    for (const [word, gate] of [
      [0, undefined], [1, undefined], [1, 0], [1, 2], [2, undefined],
      [0xfff, undefined], [0x1000, undefined], [0x8001, undefined], [0xffff, undefined],
    ] as const) {
      yield state.window(PROCESS, word, gate);
    }
    for (const word of [0, 1, 0x1000, 0x1001, 0x2fff, 0x3001, 0x4001, 0xffff]) {
      yield state.window(RUN, word);
    }
  }
}

export function checkApf(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const record of apfTrials()) {
    const end = offset + record.length;
    if (!record.equals(bytes.subarray(offset, end))) throw new Error(`unexpected APF record ${records}`);
    offset = end;
    records++;
  }
  if (offset !== bytes.byteLength) throw new Error("extra APF records");
  return { records };
}
