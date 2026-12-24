// DSP 02-05 software division, NaN classification and unsigned high products.
import { bits, words } from "./words.ts";

const STACK = 0x11835d20, STORE = 0x80000000, RETURN = 0x11800000, TABLE = 0x11833440;
const SIGN = 0x80000000, INF = 0x7f800000, MASK = 0xffffffff;
const ONE = bits(1), MIN_NORMAL = 0x00800000, MAX_FINITE = INF - 1;

export function isNan(word: number): number {
  return Number((word & ~SIGN) > INF);
}

function significand(word: number): number {
  return MIN_NORMAL | (word & (MIN_NORMAL - 1));
}

// Expected A4 word for these trials, not IEEE division or the TX compression divider.
export function quotient(a: number, b: number): number {
  if (isNan(a) || isNan(b)) return a >>> 0;
  const ea = (a >>> 23) & 255, eb = (b >>> 23) & 255;
  if (ea === eb && (ea === 0 || ea === 255)) return 0x7fc00000;
  if (ea === 255 || eb === 0) return ((a & SIGN) | INF) >>> 0;
  if (eb === 255) return (a & SIGN) >>> 0;
  const sign = ((a ^ b) & SIGN) >>> 0;
  if (ea === 0) return sign;

  // Round the exact ratio to nearest, ties to even, independently of the reciprocal calls.
  const ma = significand(a), mb = significand(b);
  const exponent = 127 + ea - eb - Number(ma < mb);
  if (exponent <= 0) return sign;
  if (exponent > 255) return sign + INF;
  const numerator = BigInt(ma) << (ma < mb ? 24n : 23n), denominator = BigInt(mb);
  let mantissa = numerator / denominator;
  const twice = 2n * (numerator % denominator);
  if (twice > denominator || (twice === denominator && (mantissa & 1n))) mantissa++;
  // Exponent 255 still retains the fraction (maximum finite divided by 1/2).
  return sign + (exponent - 1) * MIN_NORMAL + Number(mantissa);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function classify(events: Buffer[], sp: number, link: number, a: number): Buffer {
  events.push(access(STORE | (sp - 4), words(a)), access(sp - 4, words(a)), access(sp - 4, words(a)));
  return words(link, a, isNan(a));
}

export function multiply(calls: Buffer[], events: Buffer[], sp: number, link: number, a: number, b: number): number {
  // The 16-by-32 partial products fit exactly in Number; the full product does not.
  const carry = Math.floor((a & 0xffff) * b / 0x10000);
  const middle = carry + (a >>> 16) * (b & 0xffff);
  const product = Number((BigInt(a) * BigInt(b)) >> 32n);
  events.push(access(STORE | (sp - 4), words(middle)), access(sp - 4, words(middle)),
    access(STORE | (sp - 8), words(carry)), access(STORE | (sp - 4), words(product)));
  calls.push(words(link, a, b, product));
  return product;
}

function refinements(calls: Buffer[], events: Buffer[], sp: number, a: number, b: number, table: Uint8Array): void {
  const ma = significand(a) * 256, mb = significand(b) * 256;
  const bucket = (b >>> 20) & 7, seed = table[bucket];
  events.push(access(TABLE + bucket, Buffer.of(seed)));
  let estimate = (seed || 256) * MIN_NORMAL;
  const high = (link: number, x: number, y: number) => multiply(calls, events, sp - 64, link, x, y);
  for (let i = 0; i < 5; i++) {
    const correction = (-2 * high(0x11810970, mb, estimate)) >>> 0;
    estimate = 2 * high(0x11810984, estimate, correction);
  }
  events.push(access(sp - 56, words(ma)));
  const candidate = high(0x118109c0, ma, estimate) * (ma < mb ? 4 : 2);
  if ((candidate & 255) >= 64 && (candidate & 255) < 192) {
    high(0x11810a18, mb, ((candidate & ~255) | 128) >>> 0);
    events.push(access(sp - 56, words(ma)));
  }
  events.push(access(sp - 60, words(b >>> 31)));
}

type Slot = readonly [address: number, ...data: number[]];

// A linked division uses the caller's live stack and save slots.
export function divisionAccesses(sp: number, saved: readonly Slot[], a: number, b: number, table: Uint8Array) {
  if (table.length !== 8) throw new Error("malformed software division table");
  const events = saved.map(([at, ...data]) => access(STORE | at, words(...data)));
  const calls = [words(a, b), classify(events, sp - 64, 0x11810678, a)];
  if (!isNan(a)) calls.push(classify(events, sp - 64, 0x11810690, b));
  const x = a & ~SIGN, y = b & ~SIGN;
  if (x < INF && MIN_NORMAL <= y && y <= INF) {
    events.push(access(STORE | (sp - 56), words(significand(a) * 256)),
      access(STORE | (sp - 60), words(b >>> 31)));
    if (x >= MIN_NORMAL && y < INF) refinements(calls, events, sp, a, b, table);
  }
  for (const [at, ...data] of saved.toReversed()) events.push(access(at, words(...data)));
  return { calls, events };
}

export function divisionTrial(seed: number, a: number, b: number, table: Uint8Array): Buffer {
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const saved: Slot[] = [[STACK, reg(44)], [STACK - 8, reg(40)]];
  for (const low of [0x1030, 0x1028, 0x38, 0x30]) {
    saved.push([STACK - 8 * saved.length, reg(low), reg(low + 4)]);
  }
  saved.push([STACK - 48, RETURN]);
  const { calls, events } = divisionAccesses(STACK, saved, a, b, table);
  return Buffer.concat([...calls, words(quotient(a, b)), ...events]);
}

export function* divisionPairs(): Generator<[number, number]> {
  for (const low of [0, 1, 4095, 299, 300, 301]) yield [bits(3000 - 10 * low), bits(12000)];
  for (const [a, b] of [[1, 1], [1, 3], [-1, -7], [-7, 2], [3, -5], [7, 10], [3, 7], [1, 2.4], [0.125, 3]]) {
    yield [bits(a), bits(b)];
  }
  yield* [
    [MIN_NORMAL, ONE], [MIN_NORMAL, bits(2)], [MAX_FINITE, bits(0.5)], [MAX_FINITE, MIN_NORMAL],
    [MAX_FINITE, MAX_FINITE], [ONE - 1, ONE + 1], [ONE + 1, ONE - 1], [0, SIGN], [SIGN, ONE],
    [1, ONE], [MIN_NORMAL - 1, SIGN + ONE], [ONE, SIGN], [ONE, SIGN + MIN_NORMAL - 1],
    [ONE, SIGN + INF], [INF, SIGN + ONE], [INF, INF], [0x7fc01234, ONE], [ONE, 0xffa01234],
    [0xffa01234, 0x7fc01234], [ONE, bits(1.625) - 1], [ONE, bits(1.625)], [bits(-3), bits(1.6875)],
    [ONE, bits(1.75) - 1], [ONE, bits(1.75)],
  ] satisfies [number, number][];
}

export function* softDivisionTrials(table: Uint8Array): Generator<Buffer> {
  if (table.length !== 8) throw new Error("malformed software division table");
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const magnitude of [0, 1, MIN_NORMAL - 1, MIN_NORMAL, ONE, MAX_FINITE, INF, 0x7fc01234, 0x7fa01234]) {
      for (const sign of [0, SIGN]) {
        const events: Buffer[] = [];
        yield Buffer.concat([classify(events, STACK, RETURN, magnitude + sign), ...events]);
      }
    }
    for (const [a, b] of [
      [0, MASK], [1, MASK], [0xffff, 0x10001], [0x10001, 0x10001], [SIGN - 1, 2], [SIGN, 2],
      [SIGN, SIGN], [0xaaaaaaaa, 0x55555555], [0xffff0001, 0x1ffff], [MASK, MASK],
    ]) {
      const calls: Buffer[] = [], events: Buffer[] = [];
      multiply(calls, events, STACK, RETURN, a, b);
      yield Buffer.concat([...calls, ...events]);
    }
    for (const [a, b] of divisionPairs()) yield divisionTrial(seed, a, b, table);
  }
}

export const SOFT_DIVISION_PREFIX_BYTES = 8;

export function checkSoftDivision(bytes: Uint8Array, tables: ReadonlyMap<number, Uint8Array>): void {
  const table = tables.get(TABLE);
  if (table?.length !== 8) throw new Error("missing or malformed software division table");
  // The lower-edge prediction is a check, never a substitute for the loaded byte.
  for (const [i, seed] of table.entries()) {
    const exception = (seed || 256) !== Math.floor(2048 / (8 + i));
    if (exception !== (i === 5)) throw new Error("unexpected software division seed pattern");
  }
  let index = 0, offset = 0;
  for (const record of softDivisionTrials(table)) {
    const end = offset + record.length;
    if (!record.equals(bytes.subarray(offset, end))) throw new Error(`unexpected software division record ${index}`);
    offset = end;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra software division records");
}

export function checkSoftDivisionReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < SOFT_DIVISION_PREFIX_BYTES) throw new Error("missing or malformed software division table");
  checkSoftDivision(bytes.subarray(SOFT_DIVISION_PREFIX_BYTES), new Map([[TABLE, bytes.subarray(0, SOFT_DIVISION_PREFIX_BYTES)]]));
  return { records: 134 };
}
