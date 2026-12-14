import { rxHighCutBlocks } from "../../tools/dsp/rx-high-cut.ts";
import { bits, words } from "../../tools/dsp/words.ts";

// Degree-seven Padé approximation, not the image's tangent terms.
export const syntheticTangentTable = words(bits(-2 / 21), bits(1 / 105), bits(-3 / 7));

export function syntheticRxHighCutReport(table = syntheticTangentTable): Buffer {
  return Buffer.concat([table, ...rxHighCutBlocks(table)]);
}
