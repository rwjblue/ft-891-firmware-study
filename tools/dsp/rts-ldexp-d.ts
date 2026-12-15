import { words } from "./words.ts";

const ENTRY = 0x118158c0, STACK = 0x11835d20, ERRNO = 0x1182cfdc, RETURN = 0x11800000;
const SEEDS = [0, 0x5a5a5a5a] as const;

function ldexpDStack(seed: number): number {
  return seed === 0 ? STACK : STACK - 256;
}

function normalExponent(input: bigint): number {
  const exponent = Number((input >> 52n) & 0x7ffn);
  if (exponent === 0 || exponent === 0x7ff) throw new Error("expected a normal binary64 operand");
  return exponent;
}

function withBinary64Exponent(input: bigint, exponent: number): bigint {
  return (input & 0x800f_ffff_ffff_ffffn) | (BigInt(exponent) << 52n);
}

function binary64Words(input: bigint): Buffer {
  return words(Number(input & 0xffff_ffffn), Number(input >> 32n));
}

function ldexpDRecord(seed: number, index: number, input: bigint, scale: number, output: bigint): Buffer {
  const sp = ldexpDStack(seed), base = sp - 32;
  const stack = words(...Array.from({ length: 10 }, (_, i) => seed ^ (base + 4 * i)));
  return Buffer.concat([
    words(ENTRY, seed, index), binary64Words(input), words(scale, RETURN, RETURN, sp), binary64Words(output),
    words(0), // No data-access events.
    stack, words(seed ^ (ERRNO - 4), seed ^ ERRNO, seed ^ (ERRNO + 4)),
  ]);
}

const CASES = [
  [0x3ff0000000000000n, 0], [0xbff0000000000000n, 1], [0x3fe0000000000000n, 1],
  [0xc000000000000000n, -1], [0x3ff123456789abcdn, 11], [0xbff123456789abcdn, -11],
  [0x3ff0000000000001n, -1], [0x3fefffffffffffffn, 1], [0x3ff0000000000000n, -1022],
  [0x3ff0000000000000n, 1023], [0x0010000000000000n, 1022], [0x7fefffffffffffffn, -1023],
  [0x0010000000000000n, 0], [0x7fefffffffffffffn, 0],
] as const;

function* ldexpDRecords(): Generator<Buffer> {
  for (const seed of SEEDS) {
    for (const [index, [input, scale]] of CASES.entries()) {
      const exponent = normalExponent(input) + scale;
      if (exponent < 1 || exponent > 2046) throw new Error("expected a normal binary64 result");
      const output = withBinary64Exponent(input, exponent);
      yield ldexpDRecord(seed, index, input, scale, output);
    }
  }
}

export function checkRtsLdexpD(data: Uint8Array): { calls: number } {
  let offset = 0, calls = 0;
  for (const expected of ldexpDRecords()) {
    const actual = data.subarray(offset, offset + expected.length);
    if (!expected.equals(actual)) {
      const first = expected.findIndex((byte, i) => byte !== actual[i]);
      throw new Error(`rts-ldexp-d trial ${calls} mismatch at record byte ${first}`);
    }
    offset += expected.length;
    calls++;
  }
  if (offset !== data.length) throw new Error("trailing rts-ldexp-d data");
  return { calls };
}
