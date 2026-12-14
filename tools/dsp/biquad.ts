// DSP 02-05, one linked 4- or 32-sample call to dsp_biquad_iir_section.
import { bits, words } from "./words.ts";

const f = Math.fround, STORE = 0x80000000;

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

// The executor exposes unaligned-capable doubleword transfers as eight bytes.
export function pair(address: number, a: number, b: number): Buffer {
  const data = words(bits(a), bits(b));
  return Buffer.concat([...data].flatMap((byte, i) => [words(address + i), Buffer.of(1, byte)]));
}

type Call = { link: number; sp: number; src: number; bp: number; ap: number; hp: number; dst: number };

export function biquadEvents(events: Buffer[], { link, sp, src, bp, ap, hp, dst }: Call, x: number[],
  [b0, b1, b2]: number[], [a1, a2]: number[], [s0, s1]: number[]) {
  const n = x.length;
  if (n !== 4 && n !== 32) throw new Error("expected four or 32 biquad samples");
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
  events.push(
    boundary(0x11811aa8, link, sp, src, bp, ap, hp, dst, n),
    pair(src, x[0], x[1]), pair(bp, b0, b1), access(bp, bits(b0)), access(src, bits(x[0])),
    pair(hp, s0, s1), access(ap, bits(a1)), pair(src, x[0], x[1]), pair(ap, a1, a2),
    access(STORE | dst, bits(y[0])), access(STORE | (dst + 4), bits(y[1])),
    pair(dst, y[0], y[1]), pair(bp + 4, b1, b2),
  );
  for (let i = 2; i < n + 2; i++) {
    if (i < n) events.push(access(src + 4 * i, bits(x[i])));
    if (i >= 4) events.push(access(STORE | (dst + 4 * (i - 2)), bits(y[i - 2])));
  }
  events.push(access(STORE | hp, bits(next0)), access(bp + 8, bits(b2)), access(ap + 4, bits(a2)),
    boundary(link, sp), access(STORE | (hp + 4), bits(next1)));
  return { output: y, next0, next1 };
}
