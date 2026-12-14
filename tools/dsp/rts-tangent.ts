// DSP 02-05: finite tangent controls, including both paths through the return tail.
import { createHash } from "node:crypto";
import { roundingWords } from "./rts-rounding.ts";
import { bits, value, words } from "./words.ts";

const TAN = 0x11813fe0, RESUME = 0x1181404c, REDUCED = 0x118140f0, CLAMPED = 0x11814108;
const TRUNCF = 0x118173c0, MODFF = 0x11816f80, TRUNC_LINK = 0x118173cc;
const DIVF = 0x11810660, ODD = 0x11814184, EVEN = 0x118141cc, TAIL = 0x118141e0;
const RETURN = 0x11800000, STACK = 0x11835d20, ERRNO = 0x1182cfdc, STORE = 0x80000000;
const f = Math.fround, quarter = f(Math.PI / 4);
const magnitudes = [0, 2 ** -16, 0.25, 0.5, 1.25, 1.5, 2.84375, 8.8828125, 4096.5, value(bits(quarter) - 2)];
for (const k of [1, 2, 3, 4, 5, 6, 35, 65, 127, 233]) {
  for (const delta of [-1, 0, 1]) magnitudes.push(value(bits(k * Math.PI / 4) + delta));
}

// Additional positive arguments reached from APF update, not a range.
export const apfAngles: ReadonlyMap<number, number> = new Map(
  [1, 2, 11, 12, 299, 300, 301, 899, 900, 901, 1199, 1200, 1201, 0xfff].map(word =>
    [word, f(f(10 * word * f(Math.PI)) * f(1 / 12000))]),
);
const apfInputs = new Set(apfAngles.values());

type Coefficients = readonly [a: number, b: number, c: number];

export function tangentTerms(residue: number, [a, b, c]: Coefficients) {
  const z = f(residue * residue);
  const p = f(residue + f(residue * f(z * a)));
  const correction = f(z * f(f(z * b) + c));
  const q = f(f(correction + 0.5) + 0.5);
  return { p, q };
}

export function rtsTangent(x: number, coefficients: Coefficients) {
  if (!magnitudes.includes(Math.abs(x)) && !apfInputs.has(x)) throw new Error("outside finite RTS tangent controls");
  const turns = f(x * f(2 / Math.PI));
  // Round the signed bias addition before truncation, even just below a half tie.
  const fold = Math.trunc(f(turns + (turns < 0 ? -0.5 : 0.5))) || 0;
  const [fraction, whole] = roundingWords(bits(x));
  const high = 1.5703125, low = f(Math.PI / 2 - high);
  const head = f(value(whole) - f(fold * high));
  const raw = f(f(head + value(fraction)) - f(fold * low));
  const residue = Math.min(quarter, Math.max(-quarter, raw));
  const { p, q } = tangentTerms(residue, coefficients);
  const [dividend, divisor] = fold & 1 ? [q, p] : [p, q];
  const ratio = f(dividend / divisor);
  return { turns, fold, raw, residue, dividend, divisor, ratio, result: fold & 1 ? -ratio : ratio };
}

function boundary(pc: number, link: number, sp: number, ...data: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp, ...data)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

type Slot = [address: number, ...data: number[]];

// Only the divider's memory effects depend on the private reciprocal seeds.
// Predict the return above independently of the five refinement steps.
function division(events: Buffer[], frame: number, saved: Slot[], a: number, b: number, seeds: Buffer) {
  for (const [at, ...data] of saved) events.push(access(STORE | at, ...data));
  const temp = frame - 68;
  for (const word of [a, b]) {
    events.push(access(STORE | temp, word), access(temp, word), access(temp, word));
  }
  const ma = (((a & 0x7fffff) | 0x800000) << 8) >>> 0;
  const mb = (((b & 0x7fffff) | 0x800000) << 8) >>> 0;
  events.push(access(STORE | (frame - 56), ma), access(STORE | (frame - 60), b >>> 31));
  if (value(a) !== 0) {
    const index = (b >>> 20) & 7;
    events.push(Buffer.concat([words(0x11833440 + index), Buffer.of(1, seeds[index])]));
    function high(x: number, y: number) {
      const carry = Math.floor((x & 0xffff) * y / 65536);
      const middle = carry + (x >>> 16) * (y & 0xffff);
      const product = Number((BigInt(x) * BigInt(y)) >> 32n);
      events.push(access(STORE | temp, middle), access(temp, middle), access(STORE | (temp - 4), carry),
        access(STORE | temp, product));
      return product;
    }
    let estimate = (seeds[index] || 256) * 2 ** 23;
    for (let i = 0; i < 5; i++) {
      const correction = (-2 * high(mb, estimate)) >>> 0;
      estimate = 2 * high(estimate, correction);
    }
    events.push(access(frame - 56, ma));
    const candidate = high(ma, estimate) * (ma < mb ? 4 : 2);
    if ((candidate & 255) >= 64 && (candidate & 255) < 192) {
      high(mb, ((candidate & ~255) | 128) >>> 0);
      events.push(access(frame - 56, ma));
    }
    events.push(access(frame - 60, b >>> 31));
  }
  for (const slot of saved.toReversed()) events.push(access(...slot));
}

export function tangentEvents(
  events: Buffer[], x: number, table: Buffer, seed: number, sp: number, caller: number, registers: readonly number[],
): number {
  const [a10, a11, a12, a13, a14, a15, b10, b11, b12, b13] = registers;
  const coefficients: Coefficients = [table.readFloatLE(), table.readFloatLE(4), table.readFloatLE(8)];
  const frame = sp - 48, slot = sp - 52;
  const saved: Slot[] = [
    [sp, a11], [sp - 8, b12, b13], [sp - 16, b10, b11], [sp - 24, a12, a13], [sp - 32, a10],
  ];
  const t = rtsTangent(x, coefficients);
  const word = bits(x), [fraction, whole] = roundingWords(word);
  const link = t.fold & 1 ? ODD : EVEN;
  events.push(boundary(TAN, caller, sp, word));
  for (const [at, ...data] of saved) events.push(access(STORE | at, ...data));
  events.push(
    boundary(TRUNCF, RESUME, frame, word, bits(t.turns)), access(STORE | frame, RESUME),
    boundary(MODFF, TRUNC_LINK, frame - 8, word, slot, seed ^ slot), access(STORE | slot, whole),
    boundary(TRUNC_LINK, TRUNC_LINK, frame - 8, fraction), access(slot, whole), access(frame, RESUME),
    boundary(RESUME, RESUME, frame, whole), access(0x11833408, table.readUInt32LE(4), table.readUInt32LE(8)),
    boundary(REDUCED, RESUME, frame, whole, t.fold, bits(t.raw)), access(0x11833400, table.readUInt32LE()),
    boundary(CLAMPED, RESUME, frame, table.readUInt32LE(), bits(t.residue)),
    boundary(DIVF, link, frame, bits(t.dividend), bits(t.divisor)),
  );
  division(events, frame, [
    [frame, word], [frame - 8, t.fold & 1 ? 0x80000000 : bits(0.5)], [frame - 16, 0, caller],
    [frame - 24, 0, bits(0.5)], [frame - 32, a14, a15],
    [frame - 40, bits(t.fold), Number(x < 0)], [frame - 48, link],
  ], bits(t.dividend), bits(t.divisor), table.subarray(12));
  events.push(
    boundary(link, link, frame, bits(t.ratio)), access(...saved[4]), access(...saved[3]), access(...saved[2]),
    boundary(TAIL, caller, sp - 8, bits(t.result), a10, word), access(...saved[1]), access(...saved[0]),
    boundary(caller, caller, sp, bits(t.result)),
  );
  return t.result;
}

export function* tangentTrials(table: Buffer): Generator<Buffer> {
  if (table.length !== 20) throw new Error("expected three RTS tangent coefficients and eight division seeds");
  for (const seed of [0, 0x5a5a5a5a]) {
    const sp = seed ? STACK - 256 : STACK;
    const registers = Array.from({ length: 10 }, (_, i) => seed ^ (i + 1));
    const guards = words(...[sp - 124, sp + 4, ERRNO - 4, ERRNO, ERRNO + 4].map(a => seed ^ a));
    for (const magnitude of magnitudes) {
      for (const x of [magnitude, -magnitude]) {
        const events: Buffer[] = [];
        tangentEvents(events, x, table, seed, sp, RETURN, registers);
        events.push(guards);
        yield Buffer.concat(events);
      }
    }
  }
}

// Synthetic Padé approximant through r^7 and reciprocal seeds at bucket midpoints.
const synthetic = Buffer.concat([
  words(bits(-2 / 21), bits(1 / 105), bits(-3 / 7)),
  Buffer.from(Array.from({ length: 8 }, (_, i) => Math.floor(4096 / (17 + 2 * i)))),
]);
const STOCK_SHA256 = "05eefe17734d9a07be20b709a63e02099f1c82d3a1f9a416bede7c777b84a05a";

export function tangentTable(bytes: Uint8Array) {
  const table = Buffer.from(bytes.subarray(0, 20));
  const offline = table.equals(synthetic);
  if (!offline && createHash("sha256").update(table).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected RTS tangent tables");
  }
  return { table, offline };
}

export function checkRtsTangent(bytes: Uint8Array) {
  const { table, offline } = tangentTable(bytes);
  let offset = table.length, trial = 0;
  for (const expected of tangentTrials(table)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`RTS tangent trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing RTS tangent data");
  return offline ? { syntheticCalls: trial, stockCalls: 0 } : { syntheticCalls: 0, stockCalls: trial };
}
