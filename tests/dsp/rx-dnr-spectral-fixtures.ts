import { words } from "../../tools/dsp/words.ts";

const ONE = 0x3f800000, HALF = 0x3f000000, TINY = 0x33800000;
type Row = { history: number[]; estimate: number; residual: number };

function record(variant: number, rows: number, taps: number, feedback: number, previous: number,
  alpha: number, multiplier: number, sourceWords: number[], historyWords: number[], referenceWords: number[],
  expected: Row[]): Buffer {
  const source = variant ? 0x118274a0 : 0x118264a0, hist = source + 1024;
  const ref = source + 2048, residual = source + 2560, estimate = source + 3072;
  const stack = variant ? 0x11835c20 : 0x11835d20, link = variant ? 0x11800020 : 0x11800000;
  const params = 0x11835eb8;
  const poison = (address: number) => (variant ? 0xff006699 : 0x00ff9966) ^ address;
  const saved = [poison(stack - 8), poison(stack - 4), poison(stack), poison(stack + 4)];
  const guard = (base: number, values: number[]) =>
    words(poison(base - 4), ...values, poison(base + 4 * values.length));
  const unused = (base: number) => referenceWords.map((_, i) => poison(base + i * 4));
  const state = words(...Array.from({ length: 28 }, (_, i) => poison(0x1182f570 + i * 4)));
  const snapshot = (history: number[], residuals: number[], estimates: number[], stackWord: number) =>
    Buffer.concat([guard(source, sourceWords), guard(hist, history), guard(ref, referenceWords),
      guard(residual, residuals), guard(estimate, estimates), guard(params, [alpha, multiplier]),
      words(saved[0], saved[1], stackWord, saved[3]), state]);
  const before = snapshot(historyWords, unused(residual), unused(estimate), saved[2]);
  const events: Buffer[] = [];
  const access = (address: number, value: number, write = false) =>
    events.push(Buffer.concat([words(write ? address + 0x80000000 : address), Buffer.of(4), words(value)]));
  access(stack, taps, true);
  let history = historyWords, last = previous;
  for (const [i, row] of expected.entries()) {
    access(params + 4, multiplier);
    access(params, alpha);
    for (const [j, next] of row.history.entries()) {
      const at = source + 4 * (i + j), sample = sourceWords[i + j];
      access(at, sample);
      access(hist + 4 * j, history[j]);
      access(hist + 4 * j, next, true);
      access(at, sample);
    }
    access(ref + 4 * i, referenceWords[i]);
    access(estimate + 4 * i, row.estimate, true);
    access(residual + 4 * i, row.residual, true);
    history = row.history;
    last = row.residual;
  }
  access(stack, taps);
  const after = snapshot(history, expected.length ? expected.map(row => row.residual) : unused(residual),
    expected.length ? expected.map(row => row.estimate) : unused(estimate), taps);
  return Buffer.concat([words(source, hist, ref, residual, estimate, feedback, previous, rows, taps,
    0x11835d28, stack, link, 0, 0, 0), before, words(events.length * 9), ...events,
    words(link, link, last, last, previous, rows, taps, 0x11835d28, stack), after]);
}

export function syntheticRxDnrSpectralReport(): Buffer {
  return Buffer.concat([words(0),
    // First estimate: 1 + 2^-24 ties to 1. That leaves residual 2, which feeds the next row.
    // Second history: 1 + 2 * 0.5 * 1 = 2; 2^-24 - 2 ties to -2. Dot: 2 + (-2)*(-2) = 6.
    record(1, 2, 2, ONE, 0, ONE, HALF, [ONE, ONE, 0xc0000000], [ONE, TINY], [0x40400000, 0xc1400000], [
      { history: [ONE, TINY], estimate: ONE, residual: 0x40000000 },
      { history: [0x40000000, 0xc0000000], estimate: 0x40c00000, residual: 0xc1200000 },
    ]),
    record(0, -1, 2, HALF, 0x3f400000, 0x3f400000, HALF, [ONE, 0xc0000000], [0x3e800000, 0xbf000000],
      [0x40400000], []),
    // (1 + 2^-23) * (1 - 2^-23) rounds to 1 before adding -1, giving +0 rather than -2^-46.
    record(0, 1, 1, 0x3f800001, ONE, ONE, ONE, [0x3f7ffffe], [0xbf800000], [ONE], [
      { history: [0], estimate: 0, residual: ONE },
    ]),
  ]);
}
