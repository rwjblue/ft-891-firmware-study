// DSP 02-05 TX speech processor setup and dispatch, stopping before compression.
import { bindCinitReport } from "./cinit-report.ts";
import { bits, words } from "./words.ts";

export const GAIN = 0x11832ba8;
export const INIT = 0x1180a044, UPDATE = 0x11809e00, MAIN = 0x1180a544, COPY = 0x1180a3ac;
const STATE = 0x11832b58, LEVEL = 0x118320b8;
const COMPRESS = 0x1180a0c4, RESTORE = 0x11817360;
const STACK = 0x11835d20, STORE = 0x80000000, MAIN_BLOCK = STACK - 384 + 264;
const MAX_LEVEL = 100, GAIN_BYTES = 2 * (MAX_LEVEL + 1);
const LINKS = {
  [UPDATE]: [0x11809ef4, 0x11809f0c, 0x11809f50],
  [MAIN]: [0x1180a638, 0x1180a654, 0x1180a696],
  [COPY]: [0x1180a4ac, 0x1180a4c8, 0x1180a50a],
};
const WORDS = [0, 1, 37, 99, 100, 101, 256, 999, 0x7fff, 0x8000, 0x8001, 0x8065, 0xffff, 0];
const f = Math.fround;
type Entry = typeof INIT | typeof UPDATE | typeof MAIN | typeof COPY;

// Public synthetic fixture: 101 little-endian u16 values, with no stock bytes.
export function syntheticTxProcessorGainTable(): Buffer {
  const gain = Buffer.alloc(GAIN_BYTES);
  for (let i = 0; i <= MAX_LEVEL; i++) gain.writeUInt16LE(17 + i, 2 * i);
  return gain;
}

function halfword(value: number): Buffer {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(value);
  return data;
}

function access(events: Buffer[], address: number, data: Buffer): void {
  events.push(words(address), Buffer.of(data.length), data);
}

export class Processor {
  private readonly seed: number;
  private readonly gain: Buffer;
  private readonly ram: Buffer;

  // The table is the exact .cinit payload for GAIN, supplied separately from the report.
  constructor(seed: number, gainTable: Uint8Array) {
    if (gainTable?.byteLength !== GAIN_BYTES) throw new Error("missing or malformed TX processor gain table");
    this.seed = seed;
    this.gain = Buffer.from(gainTable);
    const fill = seed || 0xa5a5a5a5;
    // Include the guard word on each side of the 76-byte state.
    this.ram = words(...Array.from({ length: (GAIN - (STATE - 4)) / 4 }, (_, i) => fill ^ (STATE - 4 + 4 * i)));
  }

  private reg(offset: number): number {
    return this.seed ? this.seed ^ offset : 0;
  }

  private load(events: Buffer[], offset: number): number {
    const value = this.ram.readUInt16LE(4 + offset);
    access(events, STATE + offset, halfword(value));
    return value;
  }

  private store(events: Buffer[], offset: number, data: Buffer): void {
    access(events, STORE | (STATE + offset), data);
    this.ram.set(data, 4 + offset);
  }

  private initialize(events: Buffer[]): void {
    access(events, STORE | STACK, words(0x11800000));
    this.store(events, 0, halfword(999));
    for (const [offset, value] of [[24, 1], [28, 1], [20, 0], [32, 0]]) {
      this.store(events, offset, words(bits(value)));
    }
    this.store(events, 2, halfword(0));
    this.store(events, 44, halfword(0));
    this.store(events, 36, words(bits(0.106)));
    this.store(events, 40, words(0));
    for (const offset of [48, 56, 64]) this.store(events, offset, words(0, 0));
    this.store(events, 72, words(0));
    this.store(events, 46, halfword(0));
  }

  private parameters(events: Buffer[], entry: Exclude<Entry, typeof INIT>, word: number): [changed: boolean, active: boolean] {
    const copy = entry === COPY;
    const command = halfword(word);
    if (copy) access(events, LEVEL, command);
    const cached = this.load(events, 0);
    if (copy) this.store(events, 24, words(0));
    else access(events, LEVEL, command);
    // Compare an unsigned cache to a signed command, before masking or clipping.
    if (cached === command.readInt16LE()) return [false, entry !== UPDATE && this.load(events, 44) !== 0];

    access(events, LEVEL, command);
    const level = Math.min(word & 0x7fff, MAX_LEVEL);
    if (copy) {
      this.store(events, 2, halfword(level));
      this.store(events, 0, command);
    } else {
      this.store(events, 0, command);
      this.store(events, 2, halfword(level));
    }
    if (level) {
      const [powerLink, reciprocal, scale] = LINKS[entry];
      const exponent = f(f(level * f(0.12)) * f(0.05));
      // The probe checks inputs but supplies distinct results; it does not execute the math helpers.
      const power = this.seed ? 8 : 2;
      events.push(words(powerLink, bits(exponent)));
      this.store(events, 4, words(bits(power)));
      events.push(words(reciprocal, bits(1), bits(power)));
      const index = this.load(events, 2);
      const gain = this.gain.readUInt16LE(2 * index);
      access(events, GAIN + 2 * index, halfword(gain));
      this.store(events, 8, words(bits(power + 1)));
      events.push(words(scale, bits(1), bits(2 * gain)));
      this.store(events, 12, words(bits(power + 2)));
      this.store(events, 16, words(bits(power + 2)));
      this.store(events, 36, words(bits(0.106)));
    }
    this.store(events, 44, halfword(Number(level !== 0)));
    return [true, level !== 0];
  }

  // The command and optional gate are raw halfwords. Only RAM carries between calls.
  run(entry: Entry, word: number, gate?: number): Buffer {
    const events: Buffer[] = [];
    if (gate !== undefined) this.ram.writeUInt16LE(gate, 4 + 44);
    if (entry === INIT || entry === UPDATE) {
      if (entry === INIT) this.initialize(events);
      const sp = entry === INIT ? STACK - 8 : STACK;
      const saves: [number, Buffer][] = [
        [sp, words(this.reg(0x2c))],
        [sp - 8, words(this.reg(0x1028), this.reg(0x102c))],
        [sp - 16, words(this.reg(0x28))],
      ];
      for (const [address, data] of saves) access(events, STORE | address, data);
      this.parameters(events, UPDATE, word);
      for (const [address, data] of saves.reverse()) access(events, address, data);
      if (entry === INIT) access(events, STACK, words(0x11800000));
      return Buffer.concat([...events, this.ram]);
    }

    const copy = entry === COPY;
    const sp = STACK - 384, link = copy ? 0x1180ba2c : 0x1180ba38;
    access(events, STORE | sp, words(0x11835d28));
    for (const [i, low] of [0x38, 0x1030, 0x30, 0x1028, 0x28].entries()) {
      access(events, STORE | (sp - 8 * (i + 1)), words(this.reg(low), this.reg(low + 4)));
    }
    access(events, STORE | (sp - 48), words(this.reg(0x1008), link));
    const [changed, active] = this.parameters(events, entry, word);
    if (active) {
      // B4 and B6 are register observations, not assumed formal arguments.
      const a4 = MAIN_BLOCK + (copy ? 16 : 0);
      const b4 = STATE + (changed ? 36 : copy ? 0 : 44);
      const b6 = changed ? STATE + 16 : this.reg(0x1018);
      events.push(words(COMPRESS, copy ? 0x1180a540 : 0x1180a6d4, a4, b4, b6));
    } else {
      events.push(words(RESTORE, copy ? 0x1180a544 : 0x1180a6d8));
    }
    const step = this.seed ? -0.125 : 0.25;
    const blocks = words(...Array.from({ length: 8 }, (_, i) => bits((i - 3) * step)));
    return Buffer.concat([...events, this.ram, blocks]);
  }
}

export function* processorTrials(gainTable: Uint8Array): Generator<Buffer> {
  const states = [0, 0x5a5a5a5a].map(seed => new Processor(seed, gainTable));
  for (const state of states) {
    for (const word of [999, 37, 0]) yield state.run(INIT, word);
  }
  for (const entry of [UPDATE, MAIN, COPY] as const) {
    for (const state of states) {
      for (const word of WORDS) {
        yield state.run(entry, word);
        yield state.run(entry, word, entry !== UPDATE && word === 37 ? 0 : undefined);
      }
      if (entry !== UPDATE) {
        for (const gate of [2, 0x8000, 0]) yield state.run(entry, 0, gate);
      }
    }
  }
}

function checkProcessorRecords(bytes: Uint8Array, gainTable: Uint8Array): number {
  let offset = 0, trial = 0;
  for (const expected of processorTrials(gainTable)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected TX processor record ${trial}`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("extra TX processor records");
  return trial;
}

export function checkTxProcessor(bytes: Uint8Array, gainTable: Uint8Array): void {
  checkProcessorRecords(bytes, gainTable);
}

// DSP 02-05 (data/stock-2022-12.toml), .cinit at GAIN: #521 head 96af38f7,
// Sim Acceptance DSP run 49577945767, tx job 152661204641.
const processorReport = {
  name: "TX processor",
  tableBytes: 202,
  reportBytes: 51_556,
  stockSha256: "e91969083e95c9612588790bd92142d70ffca775ff74307610af2a7a382ffebc",
  syntheticTable: syntheticTxProcessorGainTable(),
};

/** Check the raw u16le gain table followed by the unchanged TX processor report. */
export function checkTxProcessorReport(bytes: Uint8Array): { syntheticRecords: number; stockRecords: number } {
  const { table, report, synthetic } = bindCinitReport(bytes, processorReport);
  const records = checkProcessorRecords(report, table);
  return { syntheticRecords: synthetic ? records : 0, stockRecords: synthetic ? 0 : records };
}
