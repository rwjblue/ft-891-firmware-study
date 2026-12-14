// Python 3.14 uses Unicode 16; Node 24.24 uses Unicode 17. To refresh, take
// Node's L, N, Cased or Case_Ignorable characters with Python category Cn
// and coalesce consecutive code points. This includes all 28 new lowercase mappings.
const newlyAssigned = new RegExp(
  "[\u088f\u0c5c\u0cdc\u1acf-\u1add\u1ae0-\u1aeb\ua7ce-\ua7cf\ua7d2\ua7d4\ua7f1" +
  "\u{10940}-\u{10959}\u{10ec5}-\u{10ec7}\u{10efa}-\u{10efb}\u{11b60}\u{11b62}-\u{11b64}\u{11b66}" +
  "\u{11db0}-\u{11ddb}\u{11de0}-\u{11de9}\u{16ea0}-\u{16eb8}\u{16ebb}-\u{16ed3}\u{16ff2}-\u{16ff6}" +
  "\u{187f8}-\u{187ff}\u{18d09}-\u{18d1e}\u{18d80}-\u{18df2}\u{1e6c0}-\u{1e6de}\u{1e6e0}-\u{1e6f5}" +
  "\u{1e6fe}-\u{1e6ff}\u{2b73a}-\u{2b73f}\u{2cea2}-\u{2cead}\u{323b0}-\u{33479}]", "gu",
);

// An unassigned character ends a word and interrupts casing context. Don't
// delete it before lowercasing, turn it into a command space, or alter URLs.
export function unicode16Boundaries(text: string) {
  return text.replace(newlyAssigned, "!");
}

// U+0295 lost Cased in Unicode 17. Apply Unicode's Final_Sigma rule with
// the old property before delegating the context-free mappings to Node.
const cased = String.raw`[[\p{Cased}\u0295]--\p{Case_Ignorable}]`;
const finalSigma = new RegExp(String.raw`(?<=${cased}\p{Case_Ignorable}*)Σ(?!\p{Case_Ignorable}*${cased})`, "gv");

export function lowerHeading(title: string) {
  return unicode16Boundaries(title).replace(finalSigma, "ς").replaceAll("Σ", "σ").toLowerCase();
}
