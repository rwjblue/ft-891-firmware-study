import { words } from "../../tools/dsp/words.ts";

// Hand-authored wire data at fabricated addresses, not a compiled or executed window.
const TARGET = 0x15340;
const ONES = 0xffffffff;

function syntheticEntry(trial: number): number[] {
  const seed = trial ? 0xb0c1d2e3 : 0x1c2d3e4f;
  const guard = words(...Array<number>(95).fill(seed));
  for (let byte = 0; byte < guard.length; byte++) guard[byte] ^= 1 + (byte >> 2);
  guard.writeUInt32LE(trial ? 7 : 0, 128);
  guard.writeUInt32LE(trial ? 0x76543210 : 0x802c, 140);
  guard.writeUInt32LE(trial ? 0x56782030 : 0x12345010, 148);
  guard.writeUInt32LE(trial ? 0x21001900 : 0x21001800, 184);
  guard.writeUInt32LE(trial ? 0x22003d00 : 0x22003e00, 188);
  guard[260] &= 0xfe;
  guard.writeUInt32LE(0, 328);
  guard.writeUInt32LE(0, 344);
  guard[361] &= 0xbf;
  guard.writeUInt32LE(trial ? 0x7fe0 : 0x8000, 376);
  return Array.from({ length: 95 }, (_, i) => guard.readUInt32LE(i * 4));
}

const PACKETS = [
  1, 0x8100, 4, 1, 1, 5, ONES,
  2, 0x8104, 4, 0x8108, 4, 2, 1, 5, ONES, 1, 37, 0x5340,
  2, 0x810c, 4, 0x8110, 2, 2, 1, 37, TARGET, 1, 36, ONES,
  3, 0x8112, 2, 0x8114, 2, 0x8116, 2, 3, 2, 0x8116, TARGET, 1, 32, 1, 1, 3, ONES,
  2, 0x8118, 4, 0x8120, 4, 3, 3, 0x8118, ONES, 4, 0x8118, 0, 1, 4, 0,
  1, 0x8124, 4, 1, 1, 3, 0,
  1, 0x8128, 4, 1, 4, 0x8128, 0,
  1, 0x812c, 4, 0,
  1, 0x8130, 4, 4, 1, 36, 0, 5, 0x8116, TARGET, 1, 94, TARGET, 6, 0x8116, TARGET,
];

export function syntheticArgsMainReport(): Buffer {
  const trials = [0, 1].flatMap(trial => {
    const before = syntheticEntry(trial);
    const after = before.slice();
    after.splice(3, 3, 0, 0, ONES);
    after[32] = 1;
    after.splice(36, 2, 0, TARGET);
    after[94] = TARGET;
    return [...before, 9, ...PACKETS, 0, 0, ...after];
  });
  return words(1, 1, 2, ...trials);
}
