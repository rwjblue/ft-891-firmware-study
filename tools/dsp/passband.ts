// DSP 02-05 TX passband setup, linked per-block selection, and the switch AF resets.
import { words } from "./words.ts";

const STACK = 0x11835d20, RETURN = 0x11800000, STORE = 0x80000000;
const MODE = 0x118320ae, WIDTH = 0x118320b6;
const CACHE = 0x11831560, STAGES = 0x11831576, HISTORY = 0x11831580;
const FILTER_B = 0x11831a30, FILTER_A = 0x11831a50, FILTER_SECTIONS = 0x11831a70;
const UNCACHED = 999;
const seeds = [0, 0x5a5a5a5a];
const selectors = [0, 1, 2, 3, 4, 5, 6, 7, 8, 255, 256, 32767, 32768, 65535];
// Coefficient addresses and section counts from the sized filter rows in ram-cinit.tsv.
export const FILTERS = [
  [0x11831600, 0x11831660, 8],
  [0x118316a0, 0x11831700, 8],
  [0x11831740, 0x118317b0, 9],
  [0x118317f8, 0x11831868, 9],
  [0x118318b0, 0x11831938, 11],
  [0x11831990, 0x118319c0, 4],
  [0x118319e0, 0x11831a10, 4],
] as const;

type AccessWidth = 1 | 2 | 4 | 8;

function access(events: Buffer[], address: number, low: number, width: AccessWidth = 4, high = 0): void {
  events.push(words(address), Buffer.of(width), words(low, high).subarray(0, width));
}

function clearHistory(events: Buffer[]): void {
  // Passband clears the upper half of each group first, unlike the AF resampler.
  for (let i = 0; i < 128; i++) access(events, STORE | (HISTORY + (i ^ 8)), 0, 1);
}

function filterIndex(selector: number): number {
  return selector < FILTERS.length ? selector : 3;
}

function passbandSetup(mode: number, selector: number): Buffer {
  const events: Buffer[] = [];
  clearHistory(events);
  for (let i = 0; i < 10; i++) {
    access(events, STORE | (CACHE + 2 + 2 * i), UNCACHED & 0xff, 1);
    access(events, STORE | (CACHE + 3 + 2 * i), UNCACHED >>> 8, 1);
  }
  access(events, MODE, mode, 2);
  access(events, WIDTH, selector, 2);
  access(events, STORE | CACHE, mode, 2);
  const index = filterIndex(selector);
  const [b, a, sections] = FILTERS[index];
  access(events, FILTER_B + 4 * index, b);
  access(events, FILTER_SECTIONS + 2 * index, sections, 2);
  access(events, FILTER_A + 4 * index, a);
  access(events, STORE | (STAGES + 2), b);
  access(events, STORE | (CACHE + 2 + 2 * mode), index, 2);
  access(events, STORE | STAGES, sections, 2);
  access(events, STORE | (STAGES + 6), a);
  return Buffer.concat(events);
}

function afResets(seed: number): Buffer {
  const events: Buffer[] = [];
  const store = (address: number, width: AccessWidth = 8, low = 0, high = 0) => {
    access(events, STORE | address, low, width, high);
  };

  // Switch clears the delay ring first. Boot clears it after the resampler, with a different index order.
  for (let i = 0; i < 2048; i += 8) store(0x1182a8a0 + i);
  for (const address of [0x11835e9e, 0x11835e9c, 0x11835e98, 0x11835e9a]) store(address, 2);
  for (let i = 0; i < 32; i += 8) {
    for (const section of [2, 0, 3, 1, 4]) store(0x118310b0 + 32 * section + i);
  }

  // B14 (data page), A15:A14, B13:B12, A13:A12, B11:B10, A11:A10, then B3:B2.
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const stack: [address: number, width: 4 | 8, low: number, high?: number][] = [[STACK, 4, 0x11835d28]];
  for (const [i, low] of [0x38, 0x1030, 0x30, 0x1028, 0x28].entries()) {
    stack.push([STACK - 8 * (i + 1), 8, reg(low), reg(low + 4)]);
  }
  // B3 is the return sentinel and the preceding calls leave scratch B2 at 2.
  stack.push([STACK - 48, 8, 2, RETURN]);
  for (const slot of stack) store(...slot);
  for (let i = 0; i < 72; i += 8) {
    store(0x11831020 + i);
    store(0x11831068 + i);
  }
  const tx = 0x118311e0, rx = 0x11831300;
  for (const [line, desc, handle] of [[tx, 0x1183141c, 0x11835eac], [rx, 0x1183142c, 0x11835eb0]]) {
    for (let i = 0; i < 71; i++) store(line + 4 * i, 4);
    [line, 0x11831150, 71, 0].forEach((word, i) => store(desc + 4 * i, 4, word));
    store(handle, 4, desc);
  }
  // Clear both 71-word lines again, leaving the padding alone.
  for (let i = 0; i < 280; i += 8) {
    store(tx + i);
    store(rx + i);
  }
  store(rx + 280, 4);
  store(tx + 280, 4);
  for (let i = 0; i < 144; i += 8) {
    store(0x11831440 + i);
    store(0x118314d0 + i);
  }
  store(0x11835eb4, 2);
  store(0x11832228);
  store(0x11835eb6, 2);
  for (let i = 0; i < 128; i++) store(HISTORY + i, 1);
  for (const [address, width, low, high] of stack.reverse()) access(events, address, low, width, high);
  return Buffer.concat(events);
}

type FilterCase = [mode: number, selector: number] | "AF resets";

export function* filterTrial(seed: number): Generator<[label: FilterCase, record: Buffer]> {
  for (let mode = 0; mode < 10; mode++) {
    for (const selector of selectors) {
      yield [[mode, selector], passbandSetup(mode, selector)];
      if (mode === 9 && selector === 6) yield ["AF resets", afResets(seed)];
    }
  }
}

export function checkFilters(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of seeds) {
    for (const [label, expected] of filterTrial(seed)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        const name = typeof label === "string" ? label : `(${label.join(", ")})`;
        throw new Error(`unexpected filter accesses at ${name} (seed ${seed})`);
      }
      offset = end;
      records++;
    }
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing filter data");
  return { records };
}

// State left by stock setup. The apply boundary in this report does not alter history.
export class Passband {
  mode: number;
  readonly widths = Array<number>(10).fill(UNCACHED);
  active = 4;
  private readonly buffer: number;

  constructor(mode: number, buffer: number) {
    this.mode = mode;
    this.widths[mode] = this.active;
    this.buffer = buffer;
  }

  call(mode: number, selector: number): Buffer {
    const events: Buffer[] = [];
    access(events, STORE | STACK, RETURN);
    access(events, CACHE, this.mode, 2);
    access(events, MODE, mode, 2);
    let previous = this.widths[this.mode];
    access(events, CACHE + 2 + 2 * this.mode, previous, 2);
    if (mode !== this.mode) {
      this.mode = mode;
      access(events, MODE, mode, 2);
      access(events, STORE | CACHE, mode, 2);
      clearHistory(events);
      previous = UNCACHED; // Local comparison, not written to the incoming slot.
    }

    if (mode === 0 || mode === 1 || mode === 5) {
      access(events, WIDTH, selector, 2);
      // The cache slot is zero-extended but the command is sign-extended.
      const signed = selector < 0x8000 ? selector : selector - 0x10000;
      if (previous !== signed) {
        access(events, MODE, mode, 2);
        access(events, WIDTH, selector, 2);
        access(events, STORE | CACHE, mode, 2);
        this.widths[mode] = selector;
        access(events, STORE | (CACHE + 2 + 2 * mode), selector, 2);
        this.active = filterIndex(selector);
        const [b, a, count] = FILTERS[this.active];
        access(events, FILTER_SECTIONS + 2 * this.active, count, 2);
        access(events, FILTER_A + 4 * this.active, a);
        access(events, FILTER_B + 4 * this.active, b);
        access(events, STORE | STAGES, count, 2);
        access(events, STORE | (STAGES + 6), a);
        access(events, STORE | (STAGES + 2), b);
      }
      access(events, STAGES + 6, FILTERS[this.active][1]);
    } else if (mode !== 6) {
      this.active = 6;
      const [b, a, count] = FILTERS[this.active];
      access(events, FILTER_A + 4 * this.active, a);
      access(events, FILTER_SECTIONS + 2 * this.active, count, 2);
      access(events, FILTER_B + 4 * this.active, b);
      access(events, STORE | (STAGES + 6), a);
      access(events, STORE | STAGES, count, 2);
      access(events, STORE | (STAGES + 2), b);
    }
    if (mode !== 6) {
      const [b, a, count] = FILTERS[this.active];
      access(events, STAGES + 2, b);
      access(events, STAGES, count, 2);
      events.push(words(0x11813200), Buffer.of(0), words(count, b, a, HISTORY, this.buffer, this.buffer));
    }
    access(events, STACK, RETURN);
    return Buffer.concat(events);
  }
}

export function* runTrial(seed: number): Generator<Buffer> {
  const buffer = seed ? 0x118282a0 : 0x11827ca0;
  for (let start = 0; start < 10; start++) {
    const state = new Passband(start, buffer);
    yield passbandSetup(start, 4);
    for (let other = 0; other < 10; other++) {
      yield state.call(other, 4);
      yield state.call(start, 4);
    }
    for (const selector of [0, 1, 2, 3, 4, 5, 6, 7, 7, 32767, 32767, 32768, 32768, 65535, 65535, 999, 999, 4]) {
      yield state.call(start, selector);
    }
    yield state.call((start + 1) % 10, 999);
    yield state.call(start, 999);
    yield state.call(start, 999);
  }
}

export function checkRuns(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of seeds) {
    let call = 0;
    for (const expected of runTrial(seed)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected passband run at ${call} (seed ${seed})`);
      }
      offset = end;
      call++;
    }
    records += call;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing passband run data");
  return { records };
}
