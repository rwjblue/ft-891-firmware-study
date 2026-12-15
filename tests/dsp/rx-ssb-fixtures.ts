import { rxSsbWindow } from "../../tools/dsp/rx-ssb.ts";

// Independent wire fixture: names and ordinals follow the producer loop order.
export const rxSsbSchedule = [
  ["rx-ssb-00000000-0032-00-08", 0, 0, 8],
  ["rx-ssb-00000000-0032-08-13", 0, 8, 13],
  ["rx-ssb-00000000-ab57-00-08", 0, 0, 8],
  ["rx-ssb-00000000-ab57-08-13", 0, 8, 13],
  ["rx-ssb-5a5a5a5a-0032-00-08", 0x5a5a5a5a, 0, 8],
  ["rx-ssb-5a5a5a5a-0032-08-13", 0x5a5a5a5a, 8, 13],
  ["rx-ssb-5a5a5a5a-ab57-00-08", 0x5a5a5a5a, 0, 8],
  ["rx-ssb-5a5a5a5a-ab57-08-13", 0x5a5a5a5a, 8, 13],
] as const;

export const syntheticRxSsbCoefficients = Buffer.from(
  "0000803f000000c00000000000004040" + // [1, -2, 0, 3]
  "000080c0000000000000a0400000c040" + // [-4, 0, 5, 6]
  "000000400000000000000000000040400000000000000000000080bf00000000000000000000803e0000000000000000" +
  "00".repeat(32),
  "hex",
);

export function syntheticRxSsbFrame(ordinal: number, coefficients = syntheticRxSsbCoefficients) {
  const [source, seed, firstBlock, endBlock] = rxSsbSchedule[ordinal];
  const tables = new Map([
    [0x118331a8, coefficients.subarray(0, 16)], [0x118331b8, coefficients.subarray(16, 32)],
    [0x11833268, coefficients.subarray(32, 80)], [0x11833298, coefficients.subarray(80, 112)],
  ]);
  const windows = Array.from({ length: endBlock - firstBlock }, (_, i) => rxSsbWindow(seed, firstBlock + i, tables));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(ordinal);
  return {
    source,
    bytes: firstBlock === 0 ? 706440 : 441851,
    counts: { syntheticWindows: endBlock - firstBlock, stockWindows: 0 },
    data: Buffer.concat([header, coefficients, ...windows]),
  };
}
