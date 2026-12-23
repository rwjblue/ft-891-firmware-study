import { words } from "../../tools/dsp/words.ts";

// Hand-authored wire data: one image ID per issue (none for the two idles), a delay-1 B4 clobber,
// and a negative link displacement that does not yield the cut.
const NONE = 0xffffffff;
const advances = [
  [0x8400, 0, 0, NONE, 1, 1, 1, 47, 4, 0x35fc, 0, 1],
  [0x8404, 0, 0, 47, 1, 1, 1, 47, 4, 0x2135fc, 0, 2],
  [0x8408, 0, 0, 47, 1, 1, 1, 47, 4, 0x2135f8, 0, 3],
  [0x840c, 0, 0, 47, 1, 1, 1, 46, 4, 0x4570, 0, 4],
  [0x8410, 0, 0, 46, 1, 1, 1, 46, 4, 0x214570, 0, 5],
  [0x8414, 0, 0, 46, 1, 1, 1, 36, 4, 0, 0, 6],
  [0x8418, 0, 0, 36, 1, 2, 2, 36, 4, 0, 7, 1, 18, 0, 1, 64, 4, 0, 1, 7],
  [0x841c, 0, 0, NONE, 1, 2, 2, 36, 4, 0, 8, 2, 20, 0, 1, 65, 4, 0, 2, 8],
  [0x8420, 0, 0, NONE, 1, 1, 1, 36, 4, 0x6a70, 0, 9],
  [0x8424, 0, 0, 36, 1, 1, 1, 36, 4, 0x16a70, 0, 10],
  [0x8428, 0, 0, 36, 1, 1, 3, 36, 4, 0x16a70, 11, 3],
  [0x842c, 0, 1, NONE, 1, 1, 1, 36, 4, 0xa5b6c7d8, 0, 12],
  [0x8430, 0, 2, 36, 1, 4,
    4, 0x8430, 4, 0x8420, 4, 5, 0x6f, 2, 4, 0xffffffbc, 5, 2, 6, 4, 5, 4, 0x83dc, 6, 1, 35, 4, 0x83dc, 6, 13],
  [0x8434, 2, 3, 35, 0, 0],
  [0x8434, 1, 4, NONE, 0, 0],
  [0x8434, 0, 5, NONE, 1, 6,
    1, 4, 4, 0x51ab2468, 0, 14, 7, 0x8428, 3, 4, 0x16a70,
    8, 4, 0x16a70, 9, 1, 0x16a70, 10, 0x8428, 11, 4, 0x16a70],
];

export function syntheticStartupFirstRedirectReport(): Buffer {
  return Buffer.concat([
    words(2, 1, 0, 0), Buffer.alloc(64),
    words(0x3a5c2468, 0x31415926, 0x27182819, 0x53a1b2c3, 0x62d4e5f6, 0, 0, 0, 0, 3, 2, 0x8380, 0x8300,
      16, ...advances.flat(),
      0x51ab2468, 0x83dc, 0xa5b6c7d8, 0x214570, 0x2135f8, 0, 0, 0, 0, 3, 2, 0x8380),
  ]);
}

export const startupFirstRedirectAdvanceOffset = (advance: number, word = 0) =>
  136 + 4 * (word + advances.slice(0, advance - 1).reduce((size, row) => size + row.length, 0));
