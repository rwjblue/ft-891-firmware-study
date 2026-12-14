// DSP 02-05: isolated RTS cosine, distinct from the NCO's fast cosine.
import { createHash } from "node:crypto";
import { roundingWords } from "./rts-rounding.ts";
import { bits, value, words } from "./words.ts";

const COSINE = 0x11813960, RESUME = 0x11813a04, REDUCED = 0x11813ae8, TABLE = 0x118333e0;
const TRUNCF = 0x118173c0, MODFF = 0x11816f80, TRUNC_LINK = 0x118173cc;
const RETURN = 0x11800000, STACK = 0x11835d20, ERRNO = 0x1182cfdc, STORE = 0x80000000;
const f = Math.fround, PI = f(Math.PI);
function axisNeighbors(quarterTurns: readonly number[]): number[] {
  return quarterTurns.flatMap(k => [-1, 0, 1].map(delta => value(bits(k * Math.PI / 2) + delta)));
}

const magnitudes = [0, 0.25, 0.28125, 0.75, 1.25, 2, 2.5, 3.75, 4, 5.5, 5.953125, 32.25, 127.5, 4096.5,
  ...axisNeighbors([1, 2, 3, 4, 5, 8])];
// Two zeros with opposite slopes, and two half-turn folds: at the nearest
// binary32 value to 6π and one step above the nearest value to 1303π.
const foldMagnitudes = axisNeighbors([9, 12, 2606, 2607]);

// Only the private .cinit fingerprint and one synthetic table are accepted.
// For the latter, reduce the degree-11 sine series modulo (z-1)^2 (z-2)^2
// in the correction term, where z = residue squared.
const STOCK_SHA256 = "4f96027c590140050ce6be97c8f860904a154e25661281c51b9a06bc6b1408cc";
const d = 39916800; // 11!
const synthetic = words(...[1 / 362880 - 6 / d, -1 / 5040 + 13 / d, 1 / 120 - 12 / d, -1 / 6 + 4 / d].map(bits));
type Coefficients = readonly [number, number, number, number];

export function rtsCosine(angle: number, coefficients: Coefficients):
  [halfTurns: number, fold: number, residue: number, sample: number] {
  const x = Math.abs(angle);
  if (x === 0) return [0, 0, 0, 1];
  if (x < 0.25 || x > 4096.5 || f(x) !== x) throw new Error("outside finite RTS cosine controls");
  const halfTurns = f(f(x + PI / 2) * f(1 / Math.PI));
  let n = 1, r = f(PI / 2 - x);
  if (x >= PI) {
    n = Math.round(halfTurns); // Positive half ties go up, unlike the NCO's nearest-even fold.
    const [fraction, whole] = roundingWords(bits(x));
    const high = 3.140625, low = f(Math.PI - high);
    const head = f(value(whole) - f((n - 0.5) * high));
    r = f(f(head + value(fraction)) - f((n - 0.5) * low));
    if (n & 1) r = -r;
  }
  const z = f(r * r);
  let p = coefficients[0];
  for (const c of coefficients.slice(1)) p = f(f(p * z) + c);
  return [halfTurns, n, r, f(r + f(r * f(z * p)))];
}

function boundary(pc: number, link: number, sp: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp, ...args)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

function* cosineTrialsForMagnitudes(table: Buffer, inputs: readonly number[]): Generator<Buffer> {
  if (table.length !== 16) throw new Error("expected four RTS cosine coefficients");
  const coefficients: Coefficients = [table.readFloatLE(), table.readFloatLE(4), table.readFloatLE(8), table.readFloatLE(12)];
  // Only the middle pair is reported as eight separate byte accesses.
  const reads = [access(TABLE, table.readUInt32LE())];
  for (let i = 4; i < 12; i++) reads.push(Buffer.concat([words(TABLE + i), Buffer.of(1, table[i])]));
  reads.push(access(TABLE + 12, table.readUInt32LE(12)));
  for (const seed of [0, 0x5a5a5a5a]) {
    const sp = seed ? STACK - 256 : STACK;
    const saves: [number, ...number[]][] = [
      [sp, seed ^ 2], [sp - 8, seed ^ 1], [sp - 16, seed ^ 9, seed ^ 10],
      [sp - 24, seed ^ 7, seed ^ 8], [sp - 32, seed ^ 5, seed ^ 6], [sp - 40, seed ^ 3, seed ^ 4],
      [sp - 48, RETURN],
    ];
    for (const x of inputs) {
      for (const angle of [x, -x]) {
        const [halfTurns, n, r, sample] = rtsCosine(angle, coefficients);
        const events = [boundary(COSINE, RETURN, sp, bits(angle))];
        const ram = new Map<number, number>();
        for (let a = sp - 72; a <= sp + 4; a += 4) ram.set(a, seed ^ a);
        for (let a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.set(a, seed ^ a);
        for (const [address, ...saved] of saves) {
          events.push(access(STORE | address, ...saved));
          saved.forEach((word, i) => ram.set(address + 4 * i, word));
        }
        const linked = x >= PI;
        if (linked) {
          const [fraction, whole] = roundingWords(bits(x));
          const slot = sp - 68;
          events.push(
            boundary(TRUNCF, RESUME, sp - 64, bits(x), bits(halfTurns), n), access(STORE | (sp - 64), RESUME),
            boundary(MODFF, TRUNC_LINK, sp - 72, bits(x), slot, ram.get(slot)!), access(STORE | slot, whole),
            boundary(TRUNC_LINK, TRUNC_LINK, sp - 72, fraction), access(slot, whole), access(sp - 64, RESUME),
            boundary(RESUME, RESUME, sp - 64, whole),
          );
          ram.set(slot, whole);
          ram.set(sp - 64, RESUME);
        }
        if (x !== 0) {
          events.push(boundary(REDUCED, linked ? RESUME : RETURN, sp - 64,
            bits(linked ? Math.abs(r) : x), bits(linked ? n : halfTurns), n & 1, bits(r)), ...reads);
        }
        for (const save of saves.toReversed()) events.push(access(...save));
        events.push(boundary(RETURN, RETURN, sp, bits(sample)), words(...ram.values()));
        yield Buffer.concat(events);
      }
    }
  }
}

export function cosineTrials(table: Buffer): Generator<Buffer> {
  return cosineTrialsForMagnitudes(table, magnitudes);
}

export function cosineFoldTrials(table: Buffer): Generator<Buffer> {
  return cosineTrialsForMagnitudes(table, foldMagnitudes);
}

function checkCosineReport(bytes: Uint8Array, inputs: readonly number[]): Record<string, number> {
  const table = Buffer.from(bytes.subarray(0, 16));
  const offline = table.equals(synthetic);
  if (!offline && createHash("sha256").update(table).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected RTS cosine coefficients");
  }
  let offset = table.length, trial = 0;
  for (const expected of cosineTrialsForMagnitudes(table, inputs)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`RTS cosine trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing RTS cosine data");
  return offline ? { syntheticCalls: trial, stockCalls: 0 } : { syntheticCalls: 0, stockCalls: trial };
}

export function checkRtsCosine(bytes: Uint8Array): Record<string, number> {
  return checkCosineReport(bytes, magnitudes);
}

export function checkRtsCosineFolds(bytes: Uint8Array): Record<string, number> {
  return checkCosineReport(bytes, foldMagnitudes);
}
