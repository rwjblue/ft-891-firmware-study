// DSP 02-05 complex FFT, separate pair permutation and work-buffer clear.
import { bits, words } from "./words.ts";

const BUFFER = 0x118288a0, STACK = 0x11835d20, STORE = 0x80000000;
const TABLES = { 512: 0x1181e090, 1024: 0x1181d090 };
const SEED = 0x5a5a5a5a;
const f = Math.fround;
type Pair = readonly [number, number];
// Only the two little-endian synthetic tables, not an image.
export type FftTables = Readonly<Record<keyof typeof TABLES, Uint8Array>>;

function reversedIndex(i: number, n: number): number {
  let index = 0;
  for (; n > 1; n /= 2) {
    index = 2 * index + (i & 1);
    i >>>= 1;
  }
  return index;
}

export function tableRoots(table: Uint8Array, n: keyof FftTables): Pair[] {
  if (table.length !== 4 * n) throw new Error(`expected ${4 * n} bytes for ${n}-point FFT table`);
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  return Array.from({ length: n / 2 }, (_, i) => {
    const c = view.getFloat32(8 * i, true), s = view.getFloat32(8 * i + 4, true);
    const angle = 2 * Math.PI * reversedIndex(i, n / 2) / n;
    if (!(Math.abs(c - Math.cos(angle)) <= 1e-6 && Math.abs(s - Math.sin(angle)) <= 1e-6)) {
      throw new Error(`unexpected ${n}-point FFT twiddle at ${i}`);
    }
    return [c, s];
  });
}

export function radix2(
  events: Buffer[], data: number, samples: readonly Pair[], table: number, roots: readonly Pair[],
): Buffer {
  const n = samples.length;
  if (n < 2 || (n & (n - 1)) || roots.length !== n / 2) {
    throw new Error("expected a power of two and half as many FFT roots");
  }
  // Each group reads one root. Each butterfly moves five pairs as individual
  // byte accesses. Reserve one buffer instead of allocating per byte.
  const butterflies = n / 2 * Math.log2(n);
  const accesses = Buffer.alloc((n - 1 + 5 * butterflies) * 8 * 6);
  let offset = 0;
  function pair(address: number, [x, y]: Pair): void {
    address >>>= 0;
    for (const word of [bits(x), bits(y)]) {
      for (let shift = 0; shift < 32; shift += 8) {
        offset = accesses.writeUInt32LE(address++, offset);
        accesses[offset++] = 1;
        accesses[offset++] = word >>> shift;
      }
    }
  }

  const bins = samples.slice();
  for (let half = n / 2; half >= 1; half /= 2) {
    for (let start = 0, group = 0; start < n; start += 2 * half, group++) {
      const [c, s] = roots[group];
      pair(table + 8 * group, roots[group]);
      for (let i = start; i < start + half; i++) {
        const j = i + half;
        const [a, b] = bins[i], [x, y] = bins[j];
        const re = f(f(c * x) + f(s * y));
        const im = f(f(c * y) - f(s * x));
        const lo = data + 8 * i, hi = data + 8 * j;
        pair(hi, bins[j]);
        pair(lo, bins[i]);
        // Store the difference, then reload the lower pair before storing the sum.
        bins[j] = [f(a - re), f(b - im)];
        pair(STORE | hi, bins[j]);
        pair(lo, bins[i]);
        bins[i] = [f(a + re), f(b + im)];
        pair(STORE | lo, bins[i]);
      }
    }
  }
  events.push(accesses);
  return words(...bins.flatMap(([x, y]) => [bits(x), bits(y)]));
}

function access(address: number, ...values: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * values.length), words(...values)]);
}

export function bitrev(events: Buffer[], data: number, raw: Buffer): Buffer {
  const n = raw.length / 8;
  if (raw.length % 8 || n < 2 || (n & (n - 1))) throw new Error("expected a power of two complete FFT pairs");
  const bins = Buffer.from(raw);
  for (let i = 0; i < n; i++) {
    const j = reversedIndex(i, n);
    if (i >= j) continue;
    const lo = data + 8 * i, hi = data + 8 * j;
    const a = raw.readUInt32LE(8 * i), b = raw.readUInt32LE(8 * i + 4);
    const x = raw.readUInt32LE(8 * j), y = raw.readUInt32LE(8 * j + 4);
    events.push(
      access(lo + 4, b), access(lo, a), access(hi, x), access(hi + 4, y),
      access(STORE | (hi + 4), b), access(STORE | hi, a), access(STORE | lo, x), access(STORE | (lo + 4), y),
    );
    raw.copy(bins, 8 * i, 8 * j, 8 * j + 8);
    raw.copy(bins, 8 * j, 8 * i, 8 * i + 8);
  }
  return bins;
}

function snapshot(seed: number, data: number, bins: Buffer): Buffer {
  const guard = (address: number) => Buffer.from(
    Array.from({ length: 8 }, (_, i) => 0x80 | ((seed ^ (address + i)) & 0x7f)),
  );
  return Buffer.concat([guard(data - 8), bins, guard(data + bins.length)]);
}

export function transform(seed: number, n: number, roots: readonly Pair[], impulse = false): Buffer {
  const large = n === 512 || n === 1024;
  const data = large ? BUFFER : BUFFER + 0x100;
  const table = large ? TABLES[n] : BUFFER + 0x400;
  const sample = (i: number) => impulse ? Number(i === 2) : ((37 * i + 11) % 211 - 105) / 128;
  const samples = Array.from({ length: n }, (_, i): Pair => [sample(2 * i), sample(2 * i + 1)]);
  const saved = seed ? seed ^ 0x28 : 0; // Incoming A10.
  const events = [access(STORE | STACK, saved)];
  const raw = radix2(events, data, samples, table, roots);
  events.push(access(STACK, saved), snapshot(seed, data, raw));
  const ordered = bitrev(events, data, raw);
  events.push(snapshot(seed, data, ordered));
  return Buffer.concat(events);
}

export function* fftTrials(tables: FftTables): Generator<[label: string, record: Buffer]> {
  const r = f(Math.SQRT1_2);
  const roots: Pair[] = [[1, 0], [0, 1], [r, r], [-r, r]];
  for (const seed of [0, SEED]) {
    const clear: Buffer[] = [];
    for (let offset = 0; offset < 8192; offset += 8) clear.push(access(STORE | (BUFFER + offset), 0, 0));
    clear.push(snapshot(seed, BUFFER, Buffer.alloc(8192)));
    yield ["clear", Buffer.concat(clear)];
    for (const n of [2, 4, 8]) yield [`${n}-point`, transform(seed, n, roots.slice(0, n / 2))];
    yield ["shifted impulse", transform(seed, 8, roots, true)];
    yield ["changed twiddle", transform(seed, 8, [roots[0], [0, -0.5], ...roots.slice(2)])];
  }
  const tags = Buffer.concat(Array.from({ length: 16 }, (_, i) => words(0x7fc00000 + i, 0x80000000 + i)));
  const events: Buffer[] = [];
  const ordered = bitrev(events, BUFFER, tags);
  events.push(snapshot(0, BUFFER, ordered));
  yield ["tag permutation", Buffer.concat(events)];
  for (const [seed, n] of [[0, 512], [SEED, 1024]] as const) {
    yield [`${n}-point`, transform(seed, n, tableRoots(tables[n], n))];
  }
}

export function checkFft(bytes: Uint8Array, tables: FftTables): void {
  let offset = 0;
  for (const [label, expected] of fftTrials(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected FFT ${label} accesses, result or guards`);
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("extra FFT probe data");
}

export const FFT_PREFIX_BYTES = 2048 + 4096;

export function checkFftReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < FFT_PREFIX_BYTES) throw new Error("incomplete FFT tables");
  const tables: FftTables = { 512: bytes.subarray(0, 2048), 1024: bytes.subarray(2048, FFT_PREFIX_BYTES) };
  checkFft(bytes.subarray(FFT_PREFIX_BYTES), tables);
  return { records: 15 };
}
