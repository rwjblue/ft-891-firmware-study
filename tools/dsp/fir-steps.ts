// DSP 02-05 single-sample FIR steps and their signed remainder call.
import { bits, words } from "./words.ts";

const STEP = 0x11814b50, MOD = 0x11814c10, REMI = 0x11816a00;
const LINK = 0x11814c32, RETURN = 0x11800000, STACK = 0x11835d20, STORE = 0x80000000;
const DESC = 0x11830000, LINE = 0x11830200, SYNTHETIC = 0x11830400;
export const AF_TABLE = 0x11831150, MOD_TABLE = 0x1182c350;
const f = Math.fround;

type Tables = ReadonlyMap<number, Uint8Array>;
type Run = { coefficients: readonly number[] };
type FirVectors = {
  steps: readonly {
    index: number; delay: readonly number[]; samples: readonly number[]; step: Run; mod: Run;
  }[];
  remainders: readonly (readonly number[])[];
};

export function signedRemainder(a: number, b: number): number {
  if (a !== (a | 0) || b !== (b | 0) || b === 0 || (a === -0x80000000 && b === -1)) {
    throw new Error("expected defined signed 32-bit division");
  }
  return a % b || 0; // An exact negative multiple has no signed zero in the integer result.
}

function boundary(pc: number, link: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, STACK, ...args)]);
}

function access(address: number, word: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(word)]);
}

function remainderCall(events: Buffer[], seed: number, link: number, a: number, b: number): number {
  const result = signedRemainder(a, b);
  events.push(
    boundary(REMI, link, a, b),
    access(STORE | STACK, seed ^ 2), access(STORE | (STACK - 4), seed ^ 1),
    access(STACK - 4, seed ^ 1), access(STACK, seed ^ 2),
    boundary(link, link, result),
  );
  return result;
}

function guarded(seed: number, address: number, data: Buffer): Buffer {
  return Buffer.concat([words(seed ^ (address - 4)), data, words(seed ^ (address + data.length))]);
}

function stackImage(seed: number, called: boolean): Buffer {
  const stack = called ? words(seed ^ 1, seed ^ 2) : words(seed ^ (STACK - 4), seed ^ STACK);
  return guarded(seed, STACK - 4, stack);
}

export function* firSteps(
  seed: number, mod: boolean, index: number, delay: readonly number[],
  coefficients: readonly number[], samples: readonly number[], table = SYNTHETIC,
): Generator<Buffer> {
  const n = delay.length, stride = mod ? 1 : 2;
  if (!Number.isInteger(index) || index < 0 || index >= n || n % 2 === 0 ||
      coefficients.length !== Math.ceil(n / stride)) {
    throw new Error("expected matched odd-length FIR controls");
  }
  if (![...delay, ...coefficients, ...samples].every(x => Number.isFinite(f(x)))) {
    throw new Error("expected finite FIR inputs");
  }
  const line = [...delay];
  const taps = words(...coefficients.map(bits));
  for (const sample of samples) {
    const raw = index + 1;
    const events = [
      boundary(mod ? MOD : STEP, RETURN, DESC, bits(sample)),
      access(DESC + 12, index), access(DESC, LINE),
      access(STORE | (DESC + 12), raw), access(STORE | (LINE + 4 * index), bits(sample)),
      access(DESC + 8, n), access(DESC + 12, raw),
    ];
    line[index] = sample;
    index = mod ? remainderCall(events, seed, LINK, raw, n) : (raw < n ? raw : 0);
    // The linked path stores the remainder even when it equals the incremented index.
    if (mod || index === 0) events.push(access(STORE | (DESC + 12), index));
    events.push(access(DESC, LINE), access(DESC + 4, table));
    let total = 0;
    for (const [k, coefficient] of coefficients.entries()) {
      const offset = index + k * stride;
      const slot = offset % n;
      // On crossing the end, reload the pointers but keep the sum and tap position.
      if (offset >= n && slot < stride) events.push(access(DESC + 4, table), access(DESC, LINE));
      const tap = access(table + 4 * k, bits(coefficient));
      const sampleRead = access(LINE + 4 * slot, bits(line[slot]));
      if (mod) events.push(sampleRead, tap);
      else events.push(tap, sampleRead);
      total = f(total + f(coefficient * line[slot]));
    }
    if (!Number.isFinite(total)) throw new Error("expected finite FIR result");
    events.push(
      boundary(RETURN, mod ? LINK : RETURN, bits(total)), stackImage(seed, mod),
      guarded(seed, DESC, words(LINE, table, n, index)),
      guarded(seed, LINE, words(...line.map(bits))), guarded(seed, table, taps),
    );
    yield Buffer.concat(events);
  }
}

export function* firTrials(tables: Tables, vectors: FirVectors): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [a, b] of vectors.remainders) {
      const events: Buffer[] = [];
      remainderCall(events, seed, RETURN, a, b);
      yield Buffer.concat([...events, stackImage(seed, true)]);
    }
    for (const [routine, n, table, count] of [["step", 71, AF_TABLE, 36], ["mod", 91, MOD_TABLE, 91]] as const) {
      const mod = routine === "mod";
      for (const trial of vectors.steps) {
        yield* firSteps(seed, mod, trial.index, trial.delay, trial[routine].coefficients, trial.samples);
      }
      const data = tables.get(table);
      if (data?.length !== 4 * count) throw new Error("missing or malformed FIR coefficients");
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const taps = Array.from({ length: count }, (_, i) => view.getFloat32(4 * i, true));
      const delay = Array.from({ length: n }, (_, i) => (i - 33) / 64);
      yield* firSteps(seed, mod, n - 2, delay, taps, [-0.75, 0.125, 1, -1.5], table);
    }
  }
}

export function checkFirSteps(bytes: Uint8Array, tables: Tables, vectors: FirVectors): void {
  let offset = 0, trial = 0;
  for (const expected of firTrials(tables, vectors)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`DSP FIR trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final DSP FIR trial");
}
