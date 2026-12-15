// DSP 02-05 DNR spectral leaf, with disjoint buffers and zero rounding controls.
import { bits, words } from "./words.ts";

const ALPHA = 0x11835eb8, DP = 0x11835d28, STORE = 0x80000000;
const f = Math.fround;

type Trial = ReturnType<typeof trial>;
function trial(variant: number, rows: number, taps: number, alpha: number, multiplier: number,
  feedback: number, previous: number, source: number[], history: number[], reference: number[]) {
  return { variant, rows, taps, alpha, multiplier, feedback, previous, source, history, reference };
}

const stockTrials = [
  trial(0, 0, 2, .75, .5, .5, .75, [1, -2], [.25, -.5], [3]),
  trial(1, -1, 2, .75, .5, .5, -.75, [1, -2], [.25, -.5], [3]),
  trial(0, 2, 0, .75, .5, .5, .75, [1], [.25], [12, -12]),
  trial(1, 3, -1, .75, .5, .5, -.75, [-1], [-.25], [-10, 0, 10]),
  trial(0, 1, 1, .75, .5, .375, -.5, [-.5], [.125], [.75]),
  trial(1, 2, 2, 1, .5, 1, 0, [1, 1, -2], [1, 2 ** -24], [3, -12]),
  trial(0, 3, 1, 1, 0, .5, 3, [1, 1, 1], [10], [20, -20, 1]),
  trial(1, 3, 1, 1, 0, .5, 3, [-2, -2, -2], [6], [-20, 20, -9]),
  // The product rounds to one before adding -1. Fusing the add would not cancel to zero.
  trial(0, 1, 1, 1, 1, 1 + 2 ** -23, 1, [1 - 2 ** -23], [-1], [1]),
  trial(1, 48, 128, .91, .125, .35, -.4,
    Array.from({ length: 175 }, (_, i) => (i * 17 % 31 - 15) / 13),
    Array.from({ length: 128 }, (_, i) => (i * 11 % 29 - 14) / 17),
    Array.from({ length: 48 }, (_, i) => (i * 7 % 43 - 21) / 3)),
];
const syntheticTrials = [
  trial(1, 2, 2, 1, .5, 1, 0, [1, 1, -2], [1, 2 ** -24], [3, -12]),
  trial(0, -1, 2, .75, .5, .5, .75, [1, -2], [.25, -.5], [3]),
  trial(0, 1, 1, 1, 1, 1 + 2 ** -23, 1, [1 - 2 ** -23], [-1], [1]),
];

function clamp(x: number): number {
  return Math.max(-10, Math.min(10, x));
}

function* spectralRows(input: Trial) {
  const history = input.history.map(f);
  const alpha = f(input.alpha), multiplier = f(input.multiplier), feedback = f(input.feedback);
  let previous = f(input.previous);
  for (let row = 0; row < input.rows; row++) {
    const scale = f(feedback * previous);
    let sum = 0;
    for (let tap = 0; tap < input.taps; tap++) {
      const sample = f(input.source[row + tap]);
      const correction = f(scale * f(multiplier * sample));
      const next = f(alpha * f(history[tap] + correction));
      history[tap] = next;
      sum = f(sum + f(next * sample));
    }
    const estimate = clamp(sum);
    previous = clamp(f(f(input.reference[row]) - estimate));
    yield { history, estimate, residual: previous };
  }
}

type Access = { tag: number; value: number };
type Window = { name: string; start: number; bytes: Buffer; accesses: Access[]; seen: number };

export function checkRxDnrSpectral(data: Uint8Array): { calls: number; rows: number; tapUpdates: number } {
  const report = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const suite = report.length >= 4 ? report.readUInt32LE(0) : -1;
  if (suite !== 0 && suite !== 1) throw new Error("invalid DNR spectral suite");
  const trials = suite === 1 ? stockTrials : syntheticTrials;
  let offset = 4, rows = 0, tapUpdates = 0;

  for (const [index, input] of trials.entries()) {
    const fail = (field: string): never => { throw new Error(`DNR spectral call ${index}: ${field}`); };
    function expect(expected: Buffer, field: string) {
      if (!expected.equals(report.subarray(offset, offset + expected.length))) fail(field);
      offset += expected.length;
    }
    const seed = input.variant ? 0xa5a5a5a5 : 0x5a5a5a5a;
    const source = 0x118264a0 + 0x1000 * input.variant, history = source + 0x400;
    const reference = source + 0x800, residual = source + 0xa00, estimate = source + 0xc00;
    const sp = 0x11835d20 - 0x100 * input.variant, link = 0x11800000 + 32 * input.variant;
    const previous = bits(input.previous);
    expect(words(source, history, reference, residual, estimate, bits(input.feedback), previous,
      input.rows, input.taps, DP, sp, link, 0, 0, 0), "entry registers");

    function window(name: string, start: number, size: number, values: number[] = [], skip = 1): Window {
      const bytes = words(...Array.from({ length: size }, (_, i) => 0x5aa5c33c ^ seed ^ (start + 4 * i)));
      words(...values).copy(bytes, 4 * skip);
      expect(bytes, `entry ${name} or guard`);
      return { name, start, bytes, accesses: [], seen: 0 };
    }
    const src = window("source", source - 4, input.source.length + 2, input.source.map(bits));
    const hist = window("history", history - 4, input.history.length + 2, input.history.map(bits));
    const ref = window("reference", reference - 4, input.reference.length + 2, input.reference.map(bits));
    const res = window("residual", residual - 4, input.reference.length + 2);
    const est = window("estimate", estimate - 4, input.reference.length + 2);
    const params = window("parameters", ALPHA - 4, 4, [bits(input.alpha), bits(input.multiplier)]);
    const stack = window("stack", sp - 8, 4);
    const dnrState = window("DNR state", 0x1182f570, 28);
    const windows = [src, hist, ref, res, est, params, stack, dnrState];

    function access(area: Window, address: number, store?: number) {
      const at = address - area.start;
      if (store !== undefined) area.bytes.writeUInt32LE(store >>> 0, at);
      area.accesses.push({ tag: (address | (store === undefined ? 0 : STORE)) >>> 0, value: area.bytes.readUInt32LE(at) });
    }
    access(stack, sp, input.taps);
    let row = 0, last = previous;
    for (const result of spectralRows(input)) {
      if (input.taps > 0) {
        access(params, ALPHA + 4);
        access(params, ALPHA);
      }
      for (let tap = 0; tap < input.taps; tap++) {
        const at = source + 4 * (row + tap);
        access(src, at);
        access(src, at);
        access(hist, history + 4 * tap);
        access(hist, history + 4 * tap, bits(result.history[tap]));
        tapUpdates++;
      }
      access(est, estimate + 4 * row, bits(result.estimate));
      access(ref, reference + 4 * row);
      last = bits(result.residual);
      access(res, residual + 4 * row, last);
      row++;
    }
    rows += row;
    access(stack, sp);

    // Match the ordered accesses to each buffer, not the scheduling order across distinct buffers.
    const eventBytes = 9 * windows.reduce((sum, area) => sum + area.accesses.length, 0);
    expect(words(eventBytes), "access byte count");
    if (offset + eventBytes > report.length) fail("truncated accesses");
    for (let end = offset + eventBytes; offset < end; offset += 9) {
      const tag = report.readUInt32LE(offset), address = tag & ~STORE;
      const area = windows.find(w => w.start <= address && address < w.start + w.bytes.length);
      const expected = area && area.accesses[area.seen++];
      if (!expected || report[offset + 4] !== 4 || expected.tag !== tag ||
          expected.value !== report.readUInt32LE(offset + 5)) fail(`${area?.name ?? "out-of-window"} access`);
    }
    if (windows.some(area => area.seen !== area.accesses.length)) fail("missing accesses");
    expect(words(link, link, last, last, previous, input.rows, input.taps, DP, sp), "return registers");
    for (const area of windows) expect(area.bytes, `exit ${area.name} or guard`);
  }
  if (offset !== report.length) throw new Error("trailing DNR spectral data");
  return { calls: trials.length, rows, tapUpdates };
}
