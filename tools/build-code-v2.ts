import { recoverDistributionRecipe } from "./firmware-distribution.ts";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const WORD_SHAPE = /^([0-9A-TV-Z]{10})(?:\+([0-9A-F]{4}))?$/i;
const DATA_WIDTHS = [5, 5, 5, 4, 4, 5, 5, 5, 5];
const RANK_LIMIT = 2 ** 29;
const MAX_REVISION = 2 ** 11;
const BASE_PRESETS = ["stock", "recommended", "recommended-modekeys"] as const;

type FirmwareInputs = Parameters<typeof recoverDistributionRecipe>[0];
type Distribution = { readonly revision: number; readonly firmware: FirmwareInputs };
type Base = 0 | 1 | 2;

type DecodeErrorCode = "invalid-word" | "unsupported-format" | "missing-history";

export class BuildCodeV2Error extends Error {
  readonly code: DecodeErrorCode;

  constructor(code: DecodeErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BuildCodeV2Error";
    this.code = code;
  }
}

interface RankClass {
  start: number;
  end: number;
  coefficients: number[];
}

// Cache only the combinatorics, keyed by the snapshot's immutable choice list.
const rankTables = new WeakMap<readonly string[], RankClass[]>();

function rankClasses(choices: readonly string[]): RankClass[] {
  const cached = rankTables.get(choices);
  if (cached) return cached;
  // Pascal's recurrence, column by column. 2^29 is a sentinel for values that
  // cannot fit in a rank. Even before capping, every addition is exact (<= 2^30).
  const classes: RankClass[] = [];
  const n = choices.length;
  let start = 0;
  let coefficients = new Array<number>(n + 1).fill(1); // C(p, 0)
  for (let size = 0; size <= n; size++) {
    const end = Math.min(RANK_LIMIT, start + coefficients[n]);
    classes.push({ start, end, coefficients });
    if (end === RANK_LIMIT || size === n) break;
    const previous = coefficients;
    coefficients = new Array<number>(n + 1).fill(0);
    for (let p = size + 1; p <= n; p++) {
      coefficients[p] = Math.min(RANK_LIMIT, coefficients[p - 1] + previous[p - 1]);
    }
    start = end;
  }
  rankTables.set(choices, classes);
  return classes;
}

function baseChoices(firmware: FirmwareInputs, base: Base): readonly string[] | undefined {
  return base === 0 ? [] : firmware.presets[BASE_PRESETS[base]];
}

function canonicalRank(firmware: FirmwareInputs, choiceIds: readonly string[]) {
  const classes = rankClasses(firmware.choices);
  const selection = new Set(choiceIds);
  let best: { base: Base; rank: number; distance: number } | undefined;
  for (const base of [0, 1, 2] as const) {
    const preset = baseChoices(firmware, base);
    if (preset === undefined) continue;
    const members = new Set(preset);
    const delta: number[] = [];
    firmware.choices.forEach((id, p) => {
      if (selection.has(id) !== members.has(id)) delta.push(p);
    });
    if (delta.length >= classes.length || (best && delta.length >= best.distance)) continue;
    let rank = classes[delta.length].start;
    for (let j = 1; j <= delta.length && rank < RANK_LIMIT; j++) {
      rank += classes[j].coefficients[delta[j - 1]];
    }
    if (rank < RANK_LIMIT) best = { base, rank, distance: delta.length };
  }
  if (!best) throw new Error("Selection cannot fit in a v2 build code from any available base");
  return best;
}

function unrank(firmware: FirmwareInputs, preset: readonly string[], rank: number) {
  const classes = rankClasses(firmware.choices);
  const size = classes.findIndex(({ end }) => rank < end);
  if (size === -1) throw new BuildCodeV2Error("invalid-word", "Impossible v2 rank for this distribution");
  const selection = new Set(preset);
  let remainder = rank - classes[size].start;
  let p = firmware.choices.length - 1;
  for (let j = size; j > 0; j--, p--) {
    const { coefficients } = classes[j];
    while (coefficients[p] > remainder) p--;
    remainder -= coefficients[p];
    const id = firmware.choices[p];
    if (!selection.delete(id)) selection.add(id);
  }
  return selection;
}

function timesX(value: number) {
  const doubled = value * 2;
  return doubled >= 32 ? doubled ^ 37 : doubled;
}

function checksum(digits: readonly number[]) {
  return digits.reduce((remainder, digit) => timesX(remainder) ^ digit, 0);
}

function pack(revision: number, custom: boolean, base: Base, rank: number) {
  // The packed integer has only 43 bits. Division by powers of two avoids
  // JavaScript's 32-bit coercion and preserves the packed value exactly.
  let data = (((revision - 1) * 2 + Number(custom)) * 4 + base) * RANK_LIMIT + rank;
  const digits = new Array<number>(DATA_WIDTHS.length);
  for (let i = digits.length - 1; i >= 0; i--) {
    const radix = 2 ** DATA_WIDTHS[i];
    digits[i] = data % radix + (radix === 16 ? 16 : 0);
    data = Math.floor(data / radix);
  }
  digits.push(timesX(checksum(digits)));
  return digits.map(digit => ALPHABET[digit]).join("");
}

/** Encode an exact independent selection as a bare v2 word. Does not prepare firmware. */
export function encodeBuildCodeV2(distribution: Distribution, selection: Iterable<string>, custom = false): string {
  const { revision, firmware } = distribution;
  if (!Number.isInteger(revision) || revision < 1 || revision > MAX_REVISION) {
    throw new Error(`Expected a v2 distribution revision in 1..${MAX_REVISION}`);
  }
  const { choiceIds } = recoverDistributionRecipe(firmware, selection);
  const { base, rank } = canonicalRank(firmware, choiceIds);
  return pack(revision, custom, base, rank);
}

/** Decode only v2. The caller supplies validated historical snapshots keyed by revision. */
export function decodeBuildCodeV2(input: string, lookupDistribution: (revision: number) => Distribution | undefined) {
  const match = WORD_SHAPE.exec(input);
  if (!match || match[0] !== input) throw new BuildCodeV2Error("invalid-word", "Expected a ten-character v2 word with an optional +SSSS suffix");
  const word = match[1].toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0");
  const digits = Array.from(word, symbol => ALPHABET.indexOf(symbol));
  if (digits[3] < 16 || digits[4] < 16) throw new BuildCodeV2Error("invalid-word", "Missing v2 marker");
  if (checksum(digits) !== 0) throw new BuildCodeV2Error("invalid-word", "Invalid v2 checksum");

  const data = DATA_WIDTHS.reduce((value, width, i) => {
    const radix = 2 ** width;
    return value * radix + digits[i] % radix;
  }, 0);
  const rank = data % RANK_LIMIT;
  const header = Math.floor(data / RANK_LIMIT);
  const base = header % 4;
  if (base !== 0 && base !== 1 && base !== 2) throw new BuildCodeV2Error("unsupported-format", "Reserved v2 base");
  const custom = Math.floor(header / 4) % 2 === 1;
  const revision = Math.floor(header / 8) + 1;
  const distribution = lookupDistribution(revision);
  if (!distribution) throw new BuildCodeV2Error("missing-history", `Missing firmware distribution ${revision}`);
  if (distribution.revision !== revision) throw new Error(`History lookup returned the wrong distribution for revision ${revision}`);

  const { firmware } = distribution;
  const preset = baseChoices(firmware, base);
  if (preset === undefined) throw new BuildCodeV2Error("invalid-word", "Unavailable v2 base in this distribution");
  const selection = unrank(firmware, preset, rank);
  let recipe: ReturnType<typeof recoverDistributionRecipe>;
  try {
    recipe = recoverDistributionRecipe(firmware, selection);
  } catch (cause) {
    throw new BuildCodeV2Error("invalid-word", `Illegal v2 selection: ${cause instanceof Error ? cause.message : cause}`, { cause });
  }
  const canonical = canonicalRank(firmware, recipe.choiceIds);
  if (pack(revision, custom, canonical.base, canonical.rank) !== word) {
    throw new BuildCodeV2Error("invalid-word", "Noncanonical v2 selection");
  }
  return { word, suffix: match[2]?.toUpperCase(), revision, custom, base, rank, ...recipe };
}
