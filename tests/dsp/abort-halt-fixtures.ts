import { words } from "../../tools/dsp/words.ts";

const NOP = 0x118173e0, LOOP = 0x118173e4, DELAY = 0x118173e8;
const ABORT_ADVANCES = [0, NOP, NOP, 1, LOOP, LOOP, 2, DELAY];
const PERIOD = [0, LOOP, LOOP, 1, DELAY, 0, 2, DELAY, 0, 3, DELAY, 0, 4, DELAY, 0, 5, DELAY, 0];
const HALT_ADVANCES = [...PERIOD, ...PERIOD, 0, LOOP, LOOP, 1, DELAY];

function state(seed: number, a3: number, b3: number, sp: number): number[] {
  const data = words(...Array<number>(98).fill(seed));
  // Seed all four lanes of word n by XOR with n + 1, then plant distinct links and SP.
  for (let byte = 0; byte < data.length; byte++) data[byte] ^= 1 + (byte >> 2);
  data.writeUInt32LE(a3, 12);
  data.writeUInt32LE(b3, 140);
  data.writeUInt32LE(sp, 188);
  data[260] &= 0xfe;
  data[361] &= 0xbf;
  return Array.from({ length: 98 }, (_, i) => data.readUInt32LE(4 * i));
}

export function syntheticAbortHaltReport(): Buffer {
  const abort0 = state(0x13579bdf, 0x11800200, 0x11800000, 0x11835d20);
  const abort1 = state(0x2468ace0, 0x11800208, 0x11800008, 0x11835c20);
  const halt0 = state(0x5a5a5a5a, 0x11800210, 0x11800010, 0x11835b20);
  const halt1 = state(0xa5a5a5a5, 0x11800218, 0x11800018, 0x11835a20);
  return words(1, 1, LOOP, 5, 0,
    0x13579bdf, NOP, DELAY, 7, 2, 2, ...abort0, ...ABORT_ADVANCES, ...abort0,
    0x2468ace0, NOP, DELAY, 7, 2, 2, ...abort1, ...ABORT_ADVANCES, ...abort1,
    0x5a5a5a5a, LOOP, DELAY, 6, 1, 13, ...halt0, ...HALT_ADVANCES, ...halt0,
    0xa5a5a5a5, LOOP, DELAY, 6, 1, 13, ...halt1, ...HALT_ADVANCES, ...halt1);
}
