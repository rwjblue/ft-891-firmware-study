// DSP 02-05 finite phase controls and four supplied RX FM pairs, not the filter.
import { bits, value, words } from "./words.ts";

const ATAN2 = 0x11814620, REDUCED = 0x11814708, RETURN = 0x11800000;
const LINK = 0x11810490, STOP = 0x11810500;
const STACK = 0x11835d20, SP = STACK - 160, OUTPUT = 0x118270b0;
const PREV_I = 0x11835e24, PREV_Q = 0x11835e28, SCALE = 0x11835e2c, HELD = 0x11835e30;
const ERRNO = 0x1182cfdc, STORE = 0x80000000;
const f = Math.fround;
const CUT = 1 / 256;
const MAGNITUDES = [
  [0, 0], [0, 1], [1, 0], [CUT, 1], [1, CUT], [0.5, 1], [1, 0.5], [0.75, 1], [1, 1],
  [1 - 2 ** -24, 1], [1, 1 - 2 ** -24], [f(0.731), f(0.821)], [f(0.821), f(0.731)],
  [0.5, 0.75], [CUT, 9 / 16],
];
type FmWindow = [history: [number, number, number], pairs: [number, number][]];
const WINDOWS: FmWindow[] = [
  [[1, 0, 0.5], [[CUT, -1], [1, 0], [0, 0], [1, 0]]],
  [[1, 0, 0.5], [[-CUT, 1], [1, 0], [0, 0], [1, 0]]],
  [[1, 0, 0.5], [[1, 0], [0, 1], [0, -1], [-1, 0]]],
  [[1, 0, 0.5], [[0, 0], [0, 0], [1, 0], [1, 0]]],
  [[1, 0, 0.5], [[-0.5, -1], [0, 1], [-1, 0], [0.5, 1]]],
  [[0.5, -0.5, -0.25], [[0.5, 0.5], [1, 0.5], [0.5, 0], [-0.5, 1]]],
];

function polynomial(r: number): number {
  // The rounded partial sums matter: Horner evaluation can change the last bit.
  const z2 = f(r * r), z4 = f(z2 * z2);
  const z6 = f(z4 * z2), z8 = f(z4 * z4);
  const z10 = f(z6 * z4), z12 = f(z8 * z4);
  const low = f(f(value(0xbeaaaa23) * z2) + f(value(0x3e4cb0c1) * z4));
  const mid = f(f(value(0xbe11271d) * z6) + f(value(0x3dd77af5) * z8));
  const tail = f(f(value(0xbc647bb5) * z2) + f(value(0x3b16d624) * z4));
  const high = f(f(value(0xbd942fbf) * z10) + f(f(value(0x3d21435c) + tail) * z12));
  return f(r + f(r * f(f(low + mid) + high)));
}

type Errno = 0 | 1 | null;

export function phase(y: number, x: number): [angle: number, errno: Errno, ratio: number | null] {
  for (const operand of [y, x]) {
    if (operand !== 0 && (Math.abs(operand) < CUT || Math.abs(operand) > 1 || f(operand) !== operand)) {
      throw new Error("outside finite FM phase controls");
    }
  }
  if (y === 0) return [0, x === 0 ? 1 : null, null];
  const signedHalfPi = Math.sign(y) * value(0x3fc90fdb);
  if (x === 0) return [signedHalfPi, 0, null];
  const steep = Math.abs(x) < Math.abs(y);
  const [num, den] = steep ? [x, y] : [y, x];
  // Keep eight fraction bits, then multiply by num before the second correction.
  const seed = value(bits(1 / den) & ~0x7fff);
  const inv = f(seed * f(2 - f(den * seed)));
  const ratio = f(f(num * inv) * f(2 - f(den * inv)));
  let angle = polynomial(ratio);
  if (steep) angle = f(signedHalfPi - angle);
  else if (x < 0) angle = f(Math.sign(y) * value(0x40490fdb) + angle);
  return [angle, null, ratio];
}

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, word: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(word)]);
}

function phaseCall(events: Buffer[], y: number, x: number, link: number, sp: number): [number, Errno] {
  events.push(boundary(ATAN2, link, sp, bits(y), bits(x)));
  const [angle, error, ratio] = phase(y, x);
  if (ratio !== null) events.push(boundary(REDUCED, link, sp, bits(ratio), Number(Math.abs(x) < Math.abs(y))));
  if (error !== null) events.push(access(STORE | ERRNO, error));
  events.push(boundary(link, link, sp, bits(angle)));
  return [angle, error];
}

function guardedErrno(seed: number, error: Errno): Buffer {
  return words(seed ^ (ERRNO - 4), error ?? (seed ^ ERRNO), seed ^ (ERRNO + 4));
}

function fmWindow(seed: number, scale: number, [history, pairs]: FmWindow): Buffer {
  let [prevI, prevQ, held] = history;
  scale = f(scale);
  const counter = SP + 116;
  const stack = words(...Array.from({ length: 32 }, (_, i) => seed ^ (SP + 4 * i)));
  const events = [
    access(HELD, bits(held)), access(PREV_Q, bits(prevQ)), access(PREV_I, bits(prevI)), access(STORE | counter, 4),
  ];
  const output: number[] = [];
  let error: Errno = null;
  for (const [index, [i, q]] of pairs.entries()) {
    const left = 4 - index;
    stack.writeFloatLE(i, 8 + 4 * index);
    stack.writeFloatLE(q, 24 + 4 * index);
    events.push(access(SP + 8 + 4 * index, bits(i)), access(SP + 24 + 4 * index, bits(q)));
    const y = f(f(prevI * i) + f(prevQ * q));
    const x = f(f(prevQ * i) - f(prevI * q));
    prevI = i;
    prevQ = q;
    events.push(access(STORE | PREV_Q, bits(q)), access(STORE | PREV_I, bits(i)), access(SCALE, bits(scale)));
    if (y || x) {
      events.push(access(counter, left));
      const [angle, store] = phaseCall(events, y, x, LINK, SP);
      error = store ?? error;
      // Subtract in binary64 so +pi/2 leaves a small positive residual.
      held = f(angle - 1.57079632675);
      events.push(access(counter, left), access(SCALE, bits(scale)), access(STORE | HELD, bits(held)));
    } else {
      events.push(access(STORE | HELD, bits(held)), access(counter, left));
    }
    if (left > 1) events.push(access(PREV_Q, bits(q)), access(PREV_I, bits(i)));
    output.push(bits(held * scale));
    events.push(access(STORE | (OUTPUT + 4 * index), output[index]), access(STORE | counter, left - 1));
  }
  stack.writeUInt32LE(8, 80);
  stack.writeUInt32LE(0, 116);
  events.push(
    access(SP + 80, 8), boundary(STOP, SP, 0x11835d28, SP + 40, SP + 24, 8, OUTPUT + 16, 7, 7), stack,
    words(seed ^ (PREV_I - 4), bits(prevI), bits(prevQ), bits(scale), bits(held), seed ^ (HELD + 4)),
    words(seed ^ (OUTPUT - 4), ...output, seed ^ (OUTPUT + 16)), guardedErrno(seed, error),
  );
  return Buffer.concat(events);
}

export function* fmTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [y, x] of MAGNITUDES) {
      for (const a of [y, -y]) {
        for (const b of [x, -x]) {
          const events: Buffer[] = [];
          const [, error] = phaseCall(events, a, b, RETURN, STACK);
          yield Buffer.concat([...events, guardedErrno(seed, error)]);
        }
      }
    }
    for (const scale of [2.4, 4.8]) {
      for (const window of WINDOWS) yield fmWindow(seed, scale, window);
    }
  }
}

export function checkRxFm(bytes: Uint8Array): void {
  let trial = 0, offset = 0;
  for (const expected of fmTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`RX FM phase trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final RX FM phase trial");
}
