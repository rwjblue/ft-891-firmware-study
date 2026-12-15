import { words } from "../../tools/dsp/words.ts";

// Synthetic ABI records: literal inputs and expected quotients, independent of the checker.
const anchors: readonly [dividend: number, divisor: number, quotient: number][] = [
  [0, 1, 0], [0, 0xffffffff, 0], [37, 5, 7], [5, 37, 0],
  [0xffffffff, 1, 0xffffffff], [0xffffffff, 3, 1_431_655_765],
  [0xffffffff, 0xffffffff, 1], [0xffffffff, 0x80000000, 1],
  [0x80000000, 0x80000001, 0], [0x80000001, 3, 715_827_883],
  [0x80000000, 1, 0x80000000], [0xfffffffe, 0xffffffff, 0],
  [3, 4, 0], [4, 4, 1], [5, 4, 1],
  [127, 128, 0], [128, 128, 1], [129, 128, 1],
  [0x7fff, 0x8000, 0], [0x8000, 0x8000, 1], [0x8001, 0x8000, 1],
  [0xffff, 0x10000, 0], [0x10000, 0x10000, 1], [0x10001, 0x10000, 1],
  [0x3fffffff, 0x40000000, 0], [0x40000000, 0x40000000, 1], [0x40000001, 0x40000000, 1],
  [0x80007fff, 0x10001, 32_767], [0x80008000, 0x10001, 32_768], [0x80008001, 0x10001, 32_768],
];
export const syntheticDivuRecords = [0, 0x5a5a5a5a].flatMap(seed => anchors.map(([dividend, divisor, quotient]) =>
  words(seed, dividend, divisor, quotient, 0x11800000, 0x11800000, 0x11835d20, 0, 0)));

export function syntheticDivuReport(): Buffer {
  return Buffer.concat(syntheticDivuRecords);
}
