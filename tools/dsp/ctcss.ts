// DSP 02-05 isolated resets and detector windows. Inputs are synthetic tables, not an image.
import { bitrev, radix2, tableRoots } from "./fft.ts";
import { bits, words } from "./words.ts";

const FFT = 0x118288a0, ROOTS = 0x1181d090, BINS = 0x1181e960, PEAK = 0x1180fe68;
const STACK = 0x11835d20, SP = STACK - 16, STORE = 0x80000000, RETURN = 0x11800000;
const STATE = 0x1182e540, RING = 0x1182e578, STATUS = 0x11832052, TONE = 0x11832094;
const CACHE = STATE + 38, GATE = STATE + 40, NONE = 50, SEED = 0x5a5a5a5a;
const f = Math.fround;
type Tables = { bins: readonly number[]; twiddles: Uint8Array };
type Bin = [bin: number, real: number, imaginary: number];
type Supplied = [label: string, cache: number, gate: number, tone: number, pairs: Bin[]];

const ratio: Bin[] = [[1, 9, 0], [31, 0, 2], [32, 1, -2], [33, 2, 0], [119, 1, 0], [120, 0, 9]];
const supplied: Supplied[] = [
  ["tone zero", 3, 1, 0, ratio], ["tone four", 3, 1, 4, ratio],
  ["cache mismatch", 259, 1, 4, ratio], ["gate clear", 3, 0, 4, ratio], ["gate high byte", 3, 256, 4, ratio],
  ["ratio below", 3, 1, 4, ratio.with(4, [119, 1 + 2 ** -23, 0])],
  ["first rival", 3, 1, 4, [...ratio, [2, 0, -2]]],
  ["at floor", 49, 1, 50, [[108, 0.01, 0]]], ["below floor", 49, 1, 50, [[108, f(0.01) - 2 ** -30, 2 ** -18]]],
  ["tie", 0, 1, 1, [[29, -3, 4], [30, 5, 0]]], ["rounded products", 3, 1, 4, [[32, 0.1, 0.2], [2, 0.1, 0]]],
];

function trial(
  seed: number, bins: readonly number[], roots: ReturnType<typeof tableRoots>, input: "reset" | "linked" | Supplied,
): Buffer {
  const events: Buffer[] = [];
  const [a10, a11, b10] = [40, 44, 0x1028].map(offset => seed ? seed ^ offset : 0);
  // Replay stores into guarded RAM rather than constructing final snapshots by extent.
  const windows = [[STATE - 8, 4168], [STATUS - 2, 72], [FFT - 16, 8216]].map(([base, size]) => {
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; i++) data[i] = 0x80 | (seed ^ (base + i));
    return { base, data };
  });
  function ram(address: number, width: number): Buffer {
    for (const { base, data } of windows) {
      const offset = address - base;
      if (offset >= 0 && offset + width <= data.length) return data.subarray(offset, offset + width);
    }
    throw new Error("outside CTCSS windows");
  }
  function access(address: number, data: Buffer): void {
    events.push(words(address), Buffer.of(data.length), Buffer.from(data));
  }
  function store(address: number, width: number, value = 0): void {
    const data = words(value, 0).subarray(0, width);
    ram(address, width).set(data);
    access(STORE | address, data);
  }
  function boundary(pc: number, ...registers: number[]): void {
    events.push(words(pc), Buffer.of(0), words(...registers));
  }
  function power(bin: number): number {
    const pair = ram(FFT + bin * 8, 8);
    access(FFT + bin * 8, pair);
    return f(f(pair.readFloatLE() ** 2) + f(pair.readFloatLE(4) ** 2));
  }

  if (input === "reset") {
    for (let i = 0; i < 4096; i += 8) store(RING + i, 8);
    for (let i = 0; i < 32; i += 8) store(STATE + i, 8);
    store(STATE + 36, 2);
    store(STATE + 34, 2);
    events.push(Buffer.of(0)); // Cache and gate stores retire during the first post-return idle.
    store(CACHE, 2, 8);
    store(GATE, 2);
  } else {
    const spectrum = ram(FFT, 8192);
    let cache = 3, gate = 1, tone = 0;
    if (input === "linked") {
      access(STORE | STACK, words(b10));
      access(STORE | (STACK - 8), words(a10, a11));
      boundary(0x11816200, 0x1180fcca, SP, FFT, ROOTS, 1024);
      access(STORE | SP, words(FFT));
      const samples = Array.from({ length: 1024 }, (_, i): [number, number] =>
        [seed ? (i % 32 < 16 ? 1 : -1) / 1024 : 0, 0]);
      const raw = radix2(events, FFT, samples, ROOTS, roots);
      access(SP, words(FFT));
      boundary(0x11816ac0, 0x1180fcd4, SP, FFT, 1024);
      spectrum.set(bitrev(events, FFT, raw));
    } else {
      let pairs: Bin[];
      [, cache, gate, tone, pairs] = input;
      spectrum.fill(0);
      for (const [bin, x, y] of pairs) spectrum.set(words(bits(x), bits(y)), 8 * bin);
    }
    ram(CACHE, 2).writeUInt16LE(cache);
    ram(GATE, 2).writeUInt16LE(gate);
    ram(TONE, 2).writeUInt16LE(tone);

    let center = 0, index = NONE, peak = 0, lookup = 0;
    for (const [i, bin] of bins.entries()) {
      // The first three pairs follow four lookups. Later groups start with three lookups and one pair.
      const lead = i < 5 ? [4, 3, 2, 2, 1] : [3, 3, 2, 2, 1];
      while (lookup < i + lead[i % 5]) {
        access(BINS + lookup * 2, words(bins[lookup]).subarray(0, 2));
        lookup++;
      }
      const p = power(bin);
      if (p > peak) {
        peak = p;
        index = i;
        center = bin;
      }
    }
    boundary(PEAK, NONE, SP, center, index, bits(peak), index);
    const at = FFT + center * 8;
    store(at - 8, 4); // Silence reaches the last pair before the work buffer.
    store(STATE + 44, 4, bits(peak));
    for (const offset of [-4, 0, 8, 4, 12]) store(at + offset, 4);
    let rival = 0;
    for (let i = 2; i < 120; i++) rival = Math.max(rival, power(i));
    store(STATE + 48, 4, bits(rival));
    if (peak < Math.max(f(0.0001), f(5 * rival))) index = NONE;
    store(STATE + 32, 2, index);
    if (index !== NONE) {
      access(CACHE, ram(CACHE, 2));
      access(GATE, ram(GATE, 2));
    }
    store(STATUS, 2);
    if (index !== NONE && index === cache && gate !== 0) store(STATUS, 2, 1);
    access(STACK - 8, words(a10, a11));
    access(STACK, words(b10));
    events.push(Buffer.of(0));
  }
  events.push(Buffer.of(0));
  boundary(RETURN, RETURN, STACK, a10, a11, b10);
  return Buffer.concat([...events, ...windows.map(window => window.data)]);
}

export function* ctcssTrials({ bins, twiddles }: Tables): Generator<[label: string, record: Buffer]> {
  if (bins.length !== 50 || bins[0] !== 29 || bins[49] !== 108 ||
      Array.from(bins).some((bin, i) => !Number.isInteger(bin) || (i > 0 && bins[i - 1] >= bin))) {
    throw new Error("expected 50 increasing CTCSS bins from 29 to 108");
  }
  const roots = tableRoots(twiddles, 1024);
  for (const seed of [0, SEED]) {
    yield [`reset 0x${seed.toString(16)}`, trial(seed, bins, roots, "reset")];
    yield [seed ? "square wave" : "silence", trial(seed, bins, roots, "linked")];
  }
  for (const input of supplied) yield [input[0], trial(SEED, bins, roots, input)];
}

export const CTCSS_PREFIX_BYTES = 100 + 4096;

export function checkCtcss(bytes: Uint8Array, tables: Tables): void {
  let offset = 0;
  for (const [label, expected] of ctcssTrials(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected CTCSS ${label} record`);
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("extra CTCSS data");
}

export function checkCtcssReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < CTCSS_PREFIX_BYTES) throw new Error("incomplete CTCSS tables");
  const view = new DataView(bytes.buffer, bytes.byteOffset, 100);
  const bins = Array.from({ length: 50 }, (_, i) => view.getUint16(2 * i, true));
  checkCtcss(bytes.subarray(CTCSS_PREFIX_BYTES), { bins, twiddles: bytes.subarray(100, CTCSS_PREFIX_BYTES) });
  return { records: 4 + supplied.length };
}
