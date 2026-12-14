import { cosineFoldTrials } from "../../tools/dsp/rts-cosine.ts";

// Start with the degree-11 sine series in units of 1/11!. For the correction
// after r³, replace -z^4 by -6z³ + 13z² - 12z + 4 (same value and slope at 1, 2).
const f = Math.fround;
export const syntheticCosineCoefficients =
  [f(104 / 39916800), f(-7907 / 39916800), f(332628 / 39916800), f(-6652796 / 39916800)] as const;
export const syntheticCosineTable = Buffer.alloc(16);
syntheticCosineCoefficients.forEach((c, i) => syntheticCosineTable.writeFloatLE(c, 4 * i));

export function syntheticCosineFoldsReport(): Buffer {
  return Buffer.concat([syntheticCosineTable, ...cosineFoldTrials(syntheticCosineTable)]);
}
