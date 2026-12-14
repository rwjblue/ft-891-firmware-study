import { unicode16Boundaries } from "../tools/unicode16.ts";

export { unicode16Boundaries };

// U+0295 lost Cased in Unicode 17. Apply Unicode's Final_Sigma rule with
// the old property before delegating the context-free mappings to Node.
const cased = String.raw`[[\p{Cased}\u0295]--\p{Case_Ignorable}]`;
const finalSigma = new RegExp(String.raw`(?<=${cased}\p{Case_Ignorable}*)Σ(?!\p{Case_Ignorable}*${cased})`, "gv");

export function lowerHeading(title: string) {
  return unicode16Boundaries(title).replace(finalSigma, "ς").replaceAll("Σ", "σ").toLowerCase();
}
