// @ts-check
import { recoverDistributionRecipe } from "./distribution_recipe.js";

export const EMBEDDED_BUILD_CODE_FORMAT = "v2";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ALPHABET_INDEX = new Int8Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) {
  ALPHABET_INDEX[ALPHABET.charCodeAt(i)] = i;
  ALPHABET_INDEX[ALPHABET.toLowerCase().charCodeAt(i)] = i;
}
ALPHABET_INDEX[73] = ALPHABET_INDEX[105] = 1; // I, i -> 1
ALPHABET_INDEX[76] = ALPHABET_INDEX[108] = 1; // L, l -> 1
ALPHABET_INDEX[79] = ALPHABET_INDEX[111] = 0; // O, o -> 0
const WORD_SHAPE = /^([0-9A-TV-Z]{10})(?:\+([0-9A-F]{4}))?$/i;
const DATA_WIDTHS = [5, 5, 5, 4, 4, 5, 5, 5, 5];
const DATA_RADICES = DATA_WIDTHS.map(w => 2 ** w);
const RANK_LIMIT = 2 ** 29;
const MAX_REVISION = 2 ** 11;
const BASE_PRESETS = /** @type {const} */ (["stock", "recommended", "recommended-modekeys"]);

/** @typedef {Parameters<typeof recoverDistributionRecipe>[0]} FirmwareInputs */
/** @typedef {{readonly revision: number, readonly firmware: FirmwareInputs}} Distribution */
/** @typedef {0 | 1 | 2} Base */
/** @typedef {typeof BASE_PRESETS[Base]} BasePreset */
/** @typedef {"invalid-word" | "unsupported-format" | "missing-history" | "selection-overflow"} BuildCodeV2ErrorCode */
/**
 * @typedef {{
 *   readonly base: Base,
 *   readonly preset: BasePreset,
 *   readonly distance: number,
 *   readonly added: number,
 *   readonly removed: number,
 * }} BaseDistance
 */
/**
 * @typedef {{
 *   readonly closestBase: Base,
 *   readonly closestPreset: BasePreset,
 *   readonly distance: number,
 *   readonly added: number,
 *   readonly removed: number,
 *   readonly maxGuaranteedDistance: number,
 *   readonly overBy: number,
 *   readonly choiceCount: number,
 *   readonly inPartialBoundaryClass: boolean,
 *   readonly bases: readonly BaseDistance[],
 * }} SelectionOverflowDetails
 */

export class BuildCodeV2Error extends Error {
  /**
   * @param {BuildCodeV2ErrorCode} code
   * @param {string} message
   * @param {ErrorOptions & { details?: SelectionOverflowDetails }} [options]
   */
  constructor(code, message, options) {
    super(message, options);
    this.name = "BuildCodeV2Error";
    this.code = code;
    /** @type {SelectionOverflowDetails | undefined} */
    this.details = options?.details;
  }
}

/** @typedef {{start: number, end: number, coefficients: number[]}} RankClass */

// Cache only the combinatorics, keyed by the snapshot's immutable choice list.
/** @type {WeakMap<readonly string[], RankClass[]>} */
const rankTables = new WeakMap();

/** @param {readonly string[]} choices */
function rankClasses(choices) {
  const cached = rankTables.get(choices);
  if (cached) return cached;
  // Pascal's recurrence, column by column. 2^29 is a sentinel for values that
  // cannot fit in a rank. Even before capping, every addition is exact (<= 2^30).
  /** @type {RankClass[]} */
  const classes = [];
  const n = choices.length;
  let start = 0;
  let coefficients = new Array(n + 1).fill(1); // C(p, 0)
  for (let size = 0; size <= n; size++) {
    const end = Math.min(RANK_LIMIT, start + coefficients[n]);
    classes.push({ start, end, coefficients });
    if (end === RANK_LIMIT || size === n) break;
    const previous = coefficients;
    coefficients = new Array(n + 1).fill(0);
    for (let p = size + 1; p <= n; p++) {
      coefficients[p] = Math.min(RANK_LIMIT, coefficients[p - 1] + previous[p - 1]);
    }
    start = end;
  }
  rankTables.set(choices, classes);
  return classes;
}

/** @param {FirmwareInputs} firmware @param {Base} base @returns {readonly string[] | undefined} */
function baseChoices(firmware, base) {
  return base === 0 ? [] : firmware.presets[BASE_PRESETS[base]];
}

/** @type {WeakMap<FirmwareInputs, Array<ReadonlySet<string> | undefined>>} */
const baseSetCache = new WeakMap();

/** @param {FirmwareInputs} firmware */
function baseChoiceSets(firmware) {
  const cached = baseSetCache.get(firmware);
  if (cached) return cached;
  const sets = /** @type {const} */ ([0, 1, 2]).map(base => {
    const preset = baseChoices(firmware, base);
    return preset === undefined ? undefined : new Set(preset);
  });
  baseSetCache.set(firmware, sets);
  return sets;
}

/**
 * @param {readonly string[]} choices
 * @param {readonly RankClass[]} classes
 * @param {ReadonlySet<string>} selection
 * @param {readonly (ReadonlySet<string> | undefined)[]} baseSets
 * @returns {SelectionOverflowDetails}
 */
function buildOverflowDetails(choices, classes, selection, baseSets) {
  /** @type {BaseDistance[]} */
  const bases = [];
  /** @type {BaseDistance | undefined} */
  let closest;
  for (const base of /** @type {const} */ ([0, 1, 2])) {
    const members = baseSets[base];
    if (members === undefined) continue;
    let added = 0;
    let removed = 0;
    for (let p = 0; p < choices.length; p++) {
      const id = choices[p];
      const inSel = selection.has(id);
      const inBase = members.has(id);
      if (inSel && !inBase) added++;
      else if (!inSel && inBase) removed++;
    }
    const entry = {
      base,
      preset: BASE_PRESETS[base],
      distance: added + removed,
      added,
      removed,
    };
    bases.push(entry);
    if (!closest || entry.distance < closest.distance) closest = entry;
  }
  const winner = /** @type {BaseDistance} */ (closest);
  const lastIndex = classes.length - 1;
  const lastClass = classes[lastIndex];
  const lastClassIsFull = lastClass.start + lastClass.coefficients[choices.length] <= RANK_LIMIT;
  const maxGuaranteedDistance = lastClassIsFull ? lastIndex : lastIndex - 1;
  const inPartialBoundaryClass = !lastClassIsFull && winner.distance === lastIndex;
  return {
    closestBase: winner.base,
    closestPreset: winner.preset,
    distance: winner.distance,
    added: winner.added,
    removed: winner.removed,
    maxGuaranteedDistance,
    overBy: winner.distance - maxGuaranteedDistance,
    choiceCount: choices.length,
    inPartialBoundaryClass,
    bases,
  };
}

/** @param {FirmwareInputs} firmware @param {readonly string[]} choiceIds */
function canonicalRank(firmware, choiceIds) {
  const classes = rankClasses(firmware.choices);
  const selection = new Set(choiceIds);
  const baseSets = baseChoiceSets(firmware);
  const choices = firmware.choices;
  /** @type {{base: Base, rank: number, distance: number} | undefined} */
  let best;
  for (const base of /** @type {const} */ ([0, 1, 2])) {
    const members = baseSets[base];
    if (members === undefined) continue;
    /** @type {number[]} */
    const delta = [];
    for (let p = 0; p < choices.length; p++) {
      const id = choices[p];
      if (selection.has(id) !== members.has(id)) delta.push(p);
    }
    if (delta.length >= classes.length || (best && delta.length >= best.distance)) continue;
    let rank = classes[delta.length].start;
    for (let j = 1; j <= delta.length && rank < RANK_LIMIT; j++) {
      rank += classes[j].coefficients[delta[j - 1]];
    }
    if (rank < RANK_LIMIT) best = { base, rank, distance: delta.length };
  }
  if (!best) {
    const details = buildOverflowDetails(choices, classes, selection, baseSets);
    const diffWord = details.distance === 1 ? "difference" : "differences";
    throw new BuildCodeV2Error(
      "selection-overflow",
      `Selection cannot fit in a v2 build code (${details.distance} ${diffWord} from ${details.closestPreset}; up to ${details.maxGuaranteedDistance} guaranteed for ${details.choiceCount} choices)`,
      { details }
    );
  }
  return best;
}

/** @param {FirmwareInputs} firmware @param {readonly string[]} preset @param {number} rank */
function unrank(firmware, preset, rank) {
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

/** @param {number} value */
function timesX(value) {
  const doubled = value * 2;
  return doubled >= 32 ? doubled ^ 37 : doubled;
}

/** @param {readonly number[]} digits */
function checksum(digits) {
  let remainder = 0;
  for (let i = 0; i < digits.length; i++) remainder = timesX(remainder) ^ digits[i];
  return remainder;
}

/** @param {number} revision @param {boolean} custom @param {Base} base @param {number} rank */
function pack(revision, custom, base, rank) {
  // The packed integer has only 43 bits. Division by powers of two avoids
  // JavaScript's 32-bit coercion and preserves the packed value exactly.
  let data = (((revision - 1) * 2 + Number(custom)) * 4 + base) * RANK_LIMIT + rank;
  const digits = new Array(DATA_RADICES.length + 1);
  for (let i = DATA_RADICES.length - 1; i >= 0; i--) {
    const radix = DATA_RADICES[i];
    digits[i] = data % radix + (radix === 16 ? 16 : 0);
    data = Math.floor(data / radix);
  }
  let remainder = 0;
  for (let i = 0; i < DATA_RADICES.length; i++) remainder = timesX(remainder) ^ digits[i];
  digits[DATA_RADICES.length] = timesX(remainder);
  let out = "";
  for (let i = 0; i < digits.length; i++) out += ALPHABET[digits[i]];
  return out;
}

/**
 * Encode an exact independent selection as a bare v2 word. Does not prepare firmware.
 * @param {Distribution} distribution
 * @param {Iterable<string>} selection
 */
export function encodeBuildCodeV2(distribution, selection, custom = false) {
  const { revision, firmware } = distribution;
  if (!Number.isInteger(revision) || revision < 1 || revision > MAX_REVISION) {
    throw new Error(`Expected a v2 distribution revision in 1..${MAX_REVISION}`);
  }
  const { choiceIds } = recoverDistributionRecipe(firmware, selection);
  const { base, rank } = canonicalRank(firmware, choiceIds);
  return pack(revision, custom, base, rank);
}

/**
 * Decode only v2. The caller supplies validated historical snapshots keyed by revision.
 * @param {string} input
 * @param {(revision: number) => Distribution | undefined} lookupDistribution
 */
export function decodeBuildCodeV2(input, lookupDistribution) {
  const match = WORD_SHAPE.exec(input);
  if (!match || match[0] !== input) throw new BuildCodeV2Error("invalid-word", "Expected a ten-character v2 word with an optional +SSSS suffix");
  const raw = match[1];
  const digits = new Array(10);
  let word = "";
  for (let i = 0; i < 10; i++) {
    const digit = ALPHABET_INDEX[raw.charCodeAt(i)];
    digits[i] = digit;
    word += ALPHABET[digit];
  }
  if (digits[3] < 16 || digits[4] < 16) throw new BuildCodeV2Error("invalid-word", "Missing v2 marker");
  if (checksum(digits) !== 0) throw new BuildCodeV2Error("invalid-word", "Invalid v2 checksum");

  let data = 0;
  for (let i = 0; i < DATA_RADICES.length; i++) {
    const radix = DATA_RADICES[i];
    data = data * radix + digits[i] % radix;
  }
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
  let recipe;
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
