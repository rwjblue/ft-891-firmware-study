// DSP 02-05, 4-, 32- and 48-sample calls to dsp_biquad_iir_section.
import { bits, words } from "./words.ts";

const f = Math.fround, STORE = 0x80000000;

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

// The executor exposes unaligned-capable doubleword transfers as eight bytes.
function pairAccesses(address: number, a: number, b: number): Buffer[] {
  return [...words(bits(a), bits(b))].map((byte, i) => Buffer.concat([words(address + i), Buffer.of(1, byte)]));
}

export function pair(address: number, a: number, b: number): Buffer {
  return Buffer.concat(pairAccesses(address, a, b));
}

type Addresses = { src: number; bp: number; ap: number; hp: number; dst: number };
type Call = Addresses & { link: number; sp: number };
type Accesses = Addresses & { events: Buffer[] };
type Pair = [number, number];

function section(x: readonly number[], [b0, b1, b2]: number[], [a1, a2]: number[], [s0, s1]: number[],
  io?: Accesses): [output: number[], saved: Pair] {
  const n = x.length;
  const y = [f(s0 + f(b0 * x[0]))];
  y.push(f(f(f(s1 + f(b0 * x[1])) + f(b1 * x[0])) - f(a1 * y[0])));
  for (let i = 2; i < n; i++) {
    const feed = f(f(f(b2 * x[i - 2]) + f(b1 * x[i - 1])) + f(b0 * x[i]));
    y.push(f(f(feed - f(a2 * y[i - 2])) - f(a1 * y[i - 1])));
  }
  // The saved state subtracts the newer feedback term first, unlike the loop.
  const tail = f(f(b2 * x[n - 2]) + f(b1 * x[n - 1]));
  const next0 = f(f(tail - f(a1 * y[n - 1])) - f(a2 * y[n - 2]));
  const next1 = f(f(b2 * x[n - 1]) - f(a2 * y[n - 1]));
  const saved: Pair = [next0, next1];
  if (n === 48 && (!y.every(Number.isFinite) || !saved.every(Number.isFinite))) {
    throw new Error("expected finite FM AF results");
  }
  if (!io) return [y, saved];

  const { events, src, bp, ap, hp, dst } = io;
  // The 48-sample callers keep each byte access separate; biquadEvents groups each pair.
  const reads = n === 48 ? pairAccesses : (addr: number, a: number, b: number) => [pair(addr, a, b)];
  events.push(
    ...reads(src, x[0], x[1]), ...reads(bp, b0, b1), access(bp, bits(b0)), access(src, bits(x[0])),
    ...reads(hp, s0, s1), access(ap, bits(a1)), ...reads(src, x[0], x[1]), ...reads(ap, a1, a2),
    access(STORE | dst, bits(y[0])), access(STORE | (dst + 4), bits(y[1])),
    ...reads(dst, y[0], y[1]), ...reads(bp + 4, b1, b2),
  );
  // Reads lead stores by two samples until the last two outputs drain.
  for (let i = 2; i < n + 2; i++) {
    if (i < n) events.push(access(src + 4 * i, bits(x[i])));
    if (i >= 4) events.push(access(STORE | (dst + 4 * (i - 2)), bits(y[i - 2])));
  }
  events.push(access(STORE | hp, bits(next0)), access(bp + 8, bits(b2)), access(ap + 4, bits(a2)));
  return [y, saved];
}

export function biquadEvents(events: Buffer[], call: Call, x: number[], b: number[], a: number[], state: number[]) {
  const n = x.length;
  if (n !== 4 && n !== 32) throw new Error("expected four or 32 biquad samples");
  const { link, sp, src, bp, ap, hp, dst } = call;
  events.push(boundary(0x11811aa8, link, sp, src, bp, ap, hp, dst, n));
  const [output, [next0, next1]] = section(x, b, a, state, { events, src, bp, ap, hp, dst });
  events.push(boundary(link, sp), access(STORE | (hp + 4), bits(next1)));
  return { output, next0, next1 };
}

// Four-sample TX passband cascades snapshot output and history without access traces.
export function biquad4(x: readonly number[], b: readonly number[], a: readonly number[], state: readonly number[]) {
  if (x.length !== 4) throw new Error("expected four biquad samples");
  return section(x, [...b], [...a], [...state]);
}

// RX IF application snapshots linked arguments and samples instead of recording each access.
export function biquad32(x: readonly number[], b: number[], a: number[], state: number[]) {
  if (x.length !== 32) throw new Error("expected 32 RX IF samples");
  return section(x, b, a, state);
}

// FM AF and CW emit their own boundaries and the second history store after return.
export function biquad48(x: readonly number[], b: [number, number, number], a: Pair, state: Pair, io?: Accesses) {
  if (x.length !== 48) throw new Error("expected 48 FM AF samples");
  return section(x, b, a, state, io);
}
