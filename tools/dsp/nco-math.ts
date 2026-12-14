// DSP 02-05 oscillator steps and fast sine/cosine, not the RTS pair.
import { bits, value, words } from "./words.ts";

const STACK = 0x11835d20;
const WORK = 0x118270a0;
const STORE = 0x80000000;
const RETURN = 0x11800000;
const paths = {
  sine: { step: 0x118147e0, link: 0x118148aa, math: 0x11815ef4, reduced: 0x11815fcc },
  cosine: { step: 0x118148b0, link: 0x11814976, math: 0x11815dc0, reduced: 0x11815eac },
};
type Path = keyof typeof paths;

// Fast NCO trig and APF sine share these weights but group the products differently.
export const sineWeights = {
  third: value(0xbe2aaaa4), seventh: value(0xb94fb222),
  fifth: value(0x3c08873e), ninth: value(0x362e9c5b),
} as const;
const f = Math.fround;
const TURN = f(2 * Math.PI);
const QUARTER = f(Math.PI / 2);
const CUTOFF = 2 ** -12;
const MIN_NORMAL = 2 ** -126;
const MAX_ANGLE = value(bits(TURN) + 1);
const MAGNITUDES = [0, 0.375, 0.75, 1.25, 2.25];
for (const center of [CUTOFF, QUARTER - CUTOFF, QUARTER, Math.PI, 3 * Math.PI / 2, TURN]) {
  for (const delta of [-1, 0, 1]) MAGNITUDES.push(value(bits(center) + delta));
}

// Initial phase, then successive steps. Only the sum needs to wrap into one turn.
const SEQUENCES = [
  [0.25, 0.5, -0.5, 0.25], [0.5, 0.25], [0.25, 0.25], [6, 0.5, 0.5],
  [0, QUARTER, QUARTER, QUARTER, QUARTER],
  [0, value(bits(TURN) - 1)], [0, TURN, TURN], [0.25, TURN], [0.25, MAX_ANGLE],
  [TURN, 2 ** -23], [TURN, 2 ** -22], [TURN, 2 ** -21],
  [-0.5, value(bits(0.5) - 1)], [-0.5, 0.5], [-0.5, value(bits(0.5) + 1)],
  [-20, 1], [20, 1], [-0, -0],
  [0.5, -(2 ** -126), -(2 ** -149), 0, 2 ** -149, 2 ** -126],
] as const;

export function phaseStores(phase: number, step: number): number[] {
  if (Math.abs(phase) > 4 * TURN || Math.abs(step) > 2 * TURN || f(phase) !== phase || f(step) !== step) {
    throw new Error("outside bounded NCO trials");
  }
  if (Math.abs(step) < MIN_NORMAL) step = Math.sign(step) * 0;
  if (step < 0 || step > TURN) return [];
  const total = f(phase + step);
  let wrapped = total;
  while (wrapped > TURN) wrapped = f(wrapped - TURN);
  while (wrapped < 0) wrapped = f(wrapped + TURN);
  return total === wrapped ? [total] : [total, wrapped];
}

export function fastTrig(angle: number, path: Path): [arg: number, fold: number, residue: number, sample: number] {
  const magnitude = Math.abs(angle);
  if ((magnitude !== 0 && magnitude < MIN_NORMAL) || magnitude > MAX_ANGLE || f(angle) !== angle) {
    throw new Error("outside finite NCO angles");
  }
  const arg = path === "cosine" ? f(magnitude + QUARTER) : angle;
  const halfTurns = f(Math.abs(arg) * f(1 / Math.PI));
  // Halfway folds go to even, not always up as in Math.round.
  const lower = Math.floor(halfTurns);
  const n = halfTurns - lower === 0.5 ? lower + (lower & 1) : Math.round(halfTurns);
  // Split pi retains the small residue after cancellation near each axis.
  const high = 3.140625;
  const low = f(Math.PI - high);
  const r = f(f(Math.abs(arg) - f(n * high)) - f(n * low));
  let sample = r;
  if (Math.abs(r) >= CUTOFF) {
    const square = f(r * r);
    const fourth = f(square * square);
    const { third, seventh, fifth, ninth } = sineWeights;
    const a = f(third + f(fourth * seventh));
    const b = f(fifth + f(fourth * ninth));
    const correction = f(f(square * a) + f(fourth * b));
    sample = f(r + f(r * correction));
  }
  if ((n & 1) ^ (bits(arg) >>> 31)) sample = -sample;
  return [arg, n, r, sample];
}

function boundary(pc: number, link: number, sp: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp, ...args)]);
}

function access(address: number, word: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(word)]);
}

function mathCall(events: Buffer[], path: Path, angle: number, link: number, sp: number): number {
  const [arg, n, r, sample] = fastTrig(angle, path);
  events.push(
    boundary(paths[path].math, link, sp, bits(angle)),
    boundary(paths[path].reduced, link, sp, bits(arg), n, bits(r), Number(Math.abs(r) < CUTOFF)),
    boundary(link, link, sp, bits(sample)),
  );
  return sample;
}

export function ncoStepEvents(
  events: Buffer[], path: Path, addr: number, phase: number, step: number, link: number, sp: number,
): [phase: number, sample: number] {
  events.push(boundary(paths[path].step, link, sp, addr, bits(step)), access(STORE | sp, link));
  const stores = phaseStores(phase, step);
  let sample = 0;
  if (stores.length) {
    events.push(access(addr, bits(phase)));
    for (const write of stores) {
      phase = write;
      events.push(access(STORE | addr, bits(phase)));
    }
    sample = mathCall(events, path, phase, paths[path].link, sp - 8);
  }
  events.push(access(sp, link), boundary(link, link, sp, bits(sample)));
  return [phase, sample];
}

export function* ncoSequence(
  seed: number, path: Path, sequence: readonly [number, ...number[]],
): Generator<Buffer> {
  const addr = seed ? WORK + 0x600 : WORK;
  let [phase, ...steps] = sequence;
  for (const step of steps) {
    const events: Buffer[] = [];
    [phase] = ncoStepEvents(events, path, addr, phase, step, RETURN, STACK);
    events.push(
      words(seed ^ (addr - 4), bits(phase), seed ^ (addr + 4)),
      words(seed ^ (STACK - 8), seed ^ (STACK - 4), RETURN, seed ^ (STACK + 4)),
    );
    yield Buffer.concat(events);
  }
}

export function* ncoTrials(): Generator<Buffer> {
  for (const path of ["sine", "cosine"] as const) {
    for (const seed of [0, 0x5a5a5a5a]) {
      for (const magnitude of MAGNITUDES) {
        for (const angle of [magnitude, -magnitude]) {
          const events: Buffer[] = [];
          mathCall(events, path, angle, RETURN, STACK);
          yield Buffer.concat(events);
        }
      }
      for (const sequence of SEQUENCES) yield* ncoSequence(seed, path, sequence);
    }
  }
}

export function checkNcoMath(bytes: Uint8Array): void {
  let offset = 0;
  let trial = 0;
  for (const expected of ncoTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`NCO math trial ${trial} mismatch`);
    }
    offset += expected.length;
    trial++;
  }
  if (bytes.length !== offset) throw new Error("unexpected data after final NCO math trial");
}
