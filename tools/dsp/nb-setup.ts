// DSP 02-05 IF noise blanker: isolated setup calls share RAM, not pending stores.
import { bits, words } from "./words.ts";

const STORE = 0x80000000, TABLE_BASE = 0x11800000;
const LEVEL_TABLE = 0x1181ead8, SCALE_TABLE = 0x1181eb28, DEPTH_TABLE = 0x1181eb38;
const LENGTH_TABLE = 0x1181eb48, WIDTH_TABLE = 0x1181eb50;
const STATE = 0x118303d8, WIDTH = STATE + 8, FACTOR = STATE + 12, DEPTH = STATE + 16;
const RING = STATE + 20, WRITE = 0x11830b6c, COUNT = WRITE + 4;
const SUM = 0x11830b74, REFERENCE = SUM + 4, SQUARES = SUM + 8, SLOT = 0x11830d34;
const TOTAL = SLOT + 4, SCALE = SLOT + 12, DELAY = SLOT + 16;
const HEAD = 0x11830efc, LENGTH = HEAD + 2, HOLD = HEAD + 4, SAVED = 0x11830f28;
const HISTORY = 0x11831de8, CONFIG = 0x118320ee, LEVEL = CONFIG + 2, NEAR = 0x11835e0c;
const START = STATE - 8;
const WINDOWS = [[START, SAVED + 64 + 8], [HISTORY - 8, HISTORY + 544 + 8],
  [CONFIG - 6, LEVEL + 8], [NEAR - 8, NEAR + 20 + 8]];
const IDLE = Buffer.of(0); // Start of one post-return advance.

export class NbSetup {
  private readonly tables: Buffer;
  private readonly ram = Buffer.alloc(NEAR + 28 - START);
  private events: Buffer[] = [];

  // The caller supplies synthetic bytes indexed from TABLE_BASE, not float values.
  constructor(seed: number, tables: Uint8Array, cache?: [config: number, level: number]) {
    this.tables = Buffer.from(tables.buffer, tables.byteOffset, tables.byteLength);
    for (const [start, end] of WINDOWS) {
      for (let at = start; at < end; at++) this.ram[at - START] = 0x80 | ((seed ^ at) & 0x7f);
    }
    if (cache) {
      this.ram.writeUInt16LE(cache[0], STATE - START);
      this.ram.writeUInt16LE(cache[1], STATE + 6 - START);
    }
  }

  private finish(): Buffer {
    const image = WINDOWS.map(([start, end]) => this.ram.subarray(start - START, end - START));
    const record = Buffer.concat([...this.events, ...image]);
    this.events = [];
    return record;
  }

  private load(at: number, size: 2 | 4 = 2): number {
    const data = at < START ? this.tables : this.ram;
    const offset = at - (at < START ? TABLE_BASE : START);
    const value = data.readUIntLE(offset, size);
    this.events.push(words(at), Buffer.of(size), words(value).subarray(0, size));
    return value;
  }

  private store(at: number, value = 0, size: 2 | 4 = 2): void {
    const data = words(value).subarray(0, size);
    this.events.push(words(STORE | at), Buffer.of(size), data);
    this.ram.set(data, at - START);
  }

  private clear(start: number, end: number, size: 1 | 8 = 1): void {
    const events = Buffer.alloc((end - start) / size * (5 + size));
    for (let at = start, pos = 0; at < end; at += size, pos += 5 + size) {
      events.writeUInt32LE((STORE | at) >>> 0, pos);
      events[pos + 4] = size;
    }
    this.events.push(events);
    this.ram.fill(0, start - START, end - START);
  }

  history(): Buffer {
    const pair = (offset: number) => this.clear(HISTORY + offset, HISTORY + offset + 8, 8);
    for (const offset of [4, 12, 16]) this.store(NEAR + offset, 0, 4);
    // Two interleaved spans. The third pair of the next group retires early.
    pair(16);
    for (let base = 0; base < 256; base += 32) {
      for (const offset of [264, 272, 256, 280, 8, 24]) pair(base + offset);
      if (base > 0 && base < 224) pair(base + 48);
      pair(base);
      if (base === 0) pair(48);
    }
    this.store(NEAR, 0, 4);
    pair(528);
    pair(520);
    this.events.push(IDLE);
    pair(512);
    this.events.push(IDLE);
    pair(536);
    this.store(NEAR + 8, 0, 4);
    return this.finish();
  }

  private clearWork(initializing: boolean): void {
    this.clear(SAVED, SAVED + 64, 8);
    this.clear(RING, WRITE);
    if (initializing) {
      this.store(WRITE);
      this.store(SUM, 0, 4);
      this.store(COUNT);
      this.store(REFERENCE, 0, 4);
    } else {
      this.store(REFERENCE, 0, 4);
      this.store(SUM, 0, 4);
      this.store(WRITE);
      this.store(COUNT);
    }
    // Initialization defers the last eight bytes until the total and slot clear.
    this.clear(SQUARES, initializing ? SLOT - 8 : SLOT);
    this.store(TOTAL, 0, 4);
    this.store(SLOT);
    if (initializing) this.clear(SLOT - 8, SLOT);
    this.clear(DELAY, HEAD - 8);
  }

  initialize(): Buffer {
    const scale = this.load(SCALE_TABLE + 4, 4);
    const length = this.load(LENGTH_TABLE + 2), width = this.load(WIDTH_TABLE + 2);
    const depth = this.load(DEPTH_TABLE + 4, 4), factor = this.load(LEVEL_TABLE + 5 * 4, 4);
    this.store(STATE + 6, 5);
    this.store(SCALE, scale, 4);
    this.store(LENGTH, length);
    this.store(STATE + 4, 1);
    this.store(WIDTH, width);
    this.store(DEPTH, depth, 4);
    this.store(FACTOR, factor, 4);
    this.clearWork(true);
    this.store(STATE);
    this.store(HEAD);
    this.store(FACTOR, bits(1.1), 4);
    this.events.push(IDLE);
    this.clear(HEAD - 8, HEAD);
    this.events.push(IDLE);
    this.store(HOLD);
    return this.finish();
  }

  private configure(): void {
    this.clearWork(false);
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
    this.store(FACTOR, bits(1.1), 4);
    this.store(DEPTH, depth, 4);
    this.store(SCALE, scale, 4);
  }

  update(config: number, level: number): Buffer {
    this.ram.writeUInt16LE(config, CONFIG - START);
    this.ram.writeUInt16LE(level, LEVEL - START);
    const raw = this.load(CONFIG);
    if (this.load(STATE) !== raw || (raw & 0x8000)) {
      this.store(STATE, this.load(CONFIG));
      if (raw) this.configure();
    }
    const cached = this.load(STATE + 6), command = this.load(LEVEL);
    if (cached !== command || (command & 0x8000)) {
      let index = this.load(LEVEL) & 15;
      this.store(STATE + 6, index);
      if (index > 10) {
        index = 10;
        this.store(STATE + 6, index);
      }
      this.store(FACTOR, this.load(LEVEL_TABLE + 4 * index, 4), 4);
    }
    this.events.push(IDLE, IDLE);
    return this.finish();
  }
}

export function* nbSetupTrials(tables: Uint8Array): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const state = new NbSetup(seed, tables);
    yield state.initialize();
    yield state.initialize();
    for (const [config, level] of [
      [0, 5], [0, 0x1005], [0, 0x1005], [0x1021, 5], [0x1021, 5], [0x1021, 0x1005], [0, 5], [0, 5],
    ]) yield state.update(config, level);
    for (let level = 0; level < 16; level++) yield state.update(0, level);
    for (let width = 0; width < 4; width++) {
      for (let depth = 0; depth < 4; depth++) yield state.update(0x1000 + 16 * width + depth, 10);
    }
    for (const [config, level] of [[0x7fff, 10], [0x8000, 10], [0xffff, 0xffff]]) {
      yield state.update(config, level);
      yield state.update(config, level);
    }

    const dirty = new NbSetup(seed, tables, [0x1012, 0x8005]);
    for (const [config, level] of [
      [0x1012, 0x8005], [0x1012, 5], [0, 5], [0x12, 0x1005], [0x1012, 5], [0x10de, 5],
    ]) yield dirty.update(config, level);
    yield dirty.history();
    yield dirty.history();
    yield dirty.initialize();
  }
}

export const NB_SETUP_TABLE_LAYOUT: readonly (readonly [address: number, size: number])[] = [
  [LEVEL_TABLE, 44], [SCALE_TABLE, 16], [DEPTH_TABLE, 16], [LENGTH_TABLE, 8], [WIDTH_TABLE, 8],
];
export const NB_SETUP_PREFIX_BYTES = NB_SETUP_TABLE_LAYOUT.reduce((sum, [, size]) => sum + size, 0);

export function checkNbSetup(bytes: Uint8Array, tables: Uint8Array): void {
  let offset = 0, index = 0;
  for (const expected of nbSetupTrials(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected NB setup record ${index}`);
    offset = end;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra NB setup records");
}

export function checkNbSetupReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < NB_SETUP_PREFIX_BYTES) throw new Error("missing or malformed NB setup tables");
  const tables = Buffer.alloc(WIDTH_TABLE + 8 - TABLE_BASE);
  let offset = 0;
  for (const [address, size] of NB_SETUP_TABLE_LAYOUT) {
    tables.set(bytes.subarray(offset, offset + size), address - TABLE_BASE);
    offset += size;
  }
  checkNbSetup(bytes.subarray(offset), tables);
  return { records: 114 };
}
