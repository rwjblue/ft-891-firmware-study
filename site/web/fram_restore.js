/**
 * Scoped, unit-verified, diff-based FT-891 FRAM user-data restore over
 * Enhanced USB CAT (normal operating mode, NOT programming mode).
 *
 * Protocol: docs/cat.md ("Full FRAM backup over Enhanced USB CAT")
 * Memory map: docs/main-vfo-memory.md ("32 KiB SPI FRAM address catalog")
 * Tracking issue: https://github.com/rwjblue/ft-891-firmware-study/issues/669
 *
 * SAFETY:
 * - Hard-excludes 0x0000..0x014f (boot/alignment signatures, jumper/region
 *   config, power-state latch, and 302-byte factory alignment table).
 * - Requires exact per-unit fingerprint match (0x0006..0x0007 + 0x000a..0x0137)
 *   against the connected radio's live FRAM before planning any SPW write.
 * - Emits SPW only for even-aligned 2-byte pairs that actually differ.
 * - Independently verifies every restored range via read-only SPR after writing.
 *
 * Clean-room MIT implementation.
 */

import {
  ALIGNMENT_END,
  ALIGNMENT_START,
  FRAM_SIZE,
  PATCH_ARENA_START,
  buildSprFrame,
  parseSprReply,
  verifyFramDump,
} from "./fram_backup.js";

export const PROTECTED_END = 0x0150;
export const JUMPER_START = 0x0006;
export const JUMPER_END = 0x0008;
export const CAT_TOT_RTS_ADDR = 0x01fe; // Menu 05-07 CAT TOT & 05-08 CAT RTS
export const CAT_RATE_ADDR = 0x021b; // Menu 05-06 CAT RATE (bits 1..0)

const ASCII_S = 0x53;
const ASCII_P = 0x50;
const ASCII_W = 0x57;
const ASCII_A = 0x41;
const ASCII_SEMI = 0x3b;

const VFO_MIN_HZ = 30_000;
const VFO_MAX_HZ = 56_000_000;
const VFO_SAFE_MID_HI = 0x006a; // ~7.0 MHz safe intermediate upper-16 bits

/**
 * Exact non-overlapping partition of the 32 KiB FT-891 SPI FRAM.
 * Protected bytes (0x0000..0x014f) are never restorable by this module.
 */
export const FRAM_REGIONS = Object.freeze([
  Object.freeze({
    id: "protected",
    label: "Protected header, jumpers & factory alignment",
    start: 0x0000,
    end: 0x0150,
    restorable: false,
  }),
  Object.freeze({
    id: "runtime",
    label: "Runtime flags & stock A/B/C soft keys",
    start: 0x0150,
    end: 0x01e6,
    restorable: true,
  }),
  Object.freeze({
    id: "menus",
    label: "Numbered menu settings (01-01..17-01)",
    start: 0x01e6,
    end: 0x02ae,
    restorable: true,
  }),
  Object.freeze({
    id: "cw_keyer",
    label: "CW keyer & text memories",
    start: 0x02ae,
    end: 0x089e,
    restorable: true,
  }),
  Object.freeze({
    id: "vfo",
    label: "VFO-A/B band stacks, HOME, QMB & Memory Tune",
    start: 0x089e,
    end: 0x273b,
    restorable: true,
  }),
  Object.freeze({
    id: "memories",
    label: "Memory channels (001-099, P1L-P9U, 501-513, EMG)",
    start: 0x273b,
    end: PATCH_ARENA_START,
    restorable: true,
  }),
  Object.freeze({
    id: "mods",
    label: "Open Firmware mod storage arena",
    start: PATCH_ARENA_START,
    end: FRAM_SIZE,
    restorable: true,
  }),
]);

export const RESTORABLE_REGION_IDS = Object.freeze(
  FRAM_REGIONS.filter((region) => region.restorable).map((region) => region.id)
);

const REGION_BY_ID = new Map(FRAM_REGIONS.map((region) => [region.id, region]));

// Even-aligned 90-byte records subject to vfo_validate_band_limits (0x003470):
// 39 VFO-A band slots (0x089e..0x1653), 39 VFO-B band slots (0x1654..0x2409),
// HOME + secondary record (0x240a..0x24bd), and 131 memory channels (0x275c..0x5569).
const CLAMPABLE_RECORD_SPANS = Object.freeze([
  Object.freeze({ start: 0x089e, count: 78, stride: 0x5a }),
  Object.freeze({ start: 0x240a, count: 2, stride: 0x5a }),
  Object.freeze({ start: 0x275c, count: 131, stride: 0x5a }),
]);

const FREQ_OFFSET_IN_RECORD = 0x4a;

/**
 * Build a 9-byte `SPW` FRAM write frame for a restorable even address (0x0150..0x7ffe):
 *   [ 'S', 'P', 'W', hi, lo, b0, b1, sum, ';' ]
 * Hard-rejects protected (< 0x0150), odd, or out-of-range (>= 0x8000) addresses.
 */
export function buildSpwFrame(addr, b0, b1) {
  if (!Number.isInteger(addr) || addr < PROTECTED_END || addr > 0x7ffe || (addr & 1) !== 0) {
    throw new Error(
      `SPW address must be an even restorable integer in 0x0150..0x7ffe, got ${addr}`
    );
  }
  if (!Number.isInteger(b0) || b0 < 0 || b0 > 0xff || !Number.isInteger(b1) || b1 < 0 || b1 > 0xff) {
    throw new Error(`SPW payload bytes must be integers in 0x00..0xff, got (${b0}, ${b1})`);
  }
  const hi = (addr >>> 8) & 0xff;
  const lo = addr & 0xff;
  const sum = (ASCII_S + ASCII_P + ASCII_W + hi + lo + b0 + b1) & 0xff;
  return new Uint8Array([ASCII_S, ASCII_P, ASCII_W, hi, lo, b0, b1, sum, ASCII_SEMI]);
}

function assertFramBuffer(bytes, label) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== FRAM_SIZE) {
    throw new Error(`Expected exactly ${FRAM_SIZE} bytes for ${label}`);
  }
}

function countDiffs(a, b, start, end) {
  let changedBytes = 0;
  for (let i = start; i < end; i++) {
    if (a[i] !== b[i]) changedBytes++;
  }
  const pairStart = start & ~1;
  const pairEnd = (end + 1) & ~1;
  let changedPairs = 0;
  for (let addr = pairStart; addr < pairEnd; addr += 2) {
    const loDiff = addr >= start && addr < end && a[addr] !== b[addr];
    const hiDiff = addr + 1 >= start && addr + 1 < end && a[addr + 1] !== b[addr + 1];
    if (loDiff || hiDiff) changedPairs++;
  }
  return { changedBytes, changedPairs };
}

/**
 * Compare a live 32 KiB FRAM capture against a target backup offline.
 * Validates both dumps with `verifyFramDump`, checks the per-unit fingerprint
 * (0x0006..0x0007 jumpers + 0x000a..0x0137 alignment), summarizes per-region
 * diffs, and reports CAT serial-config deltas (0x01fe, 0x021b).
 */
export async function diffFramImages(liveBytes, targetBytes) {
  assertFramBuffer(liveBytes, "live FRAM dump");
  assertFramBuffer(targetBytes, "target FRAM backup");

  const [liveInfo, targetInfo] = await Promise.all([
    verifyFramDump(liveBytes),
    verifyFramDump(targetBytes),
  ]);

  const jumperDiff = countDiffs(liveBytes, targetBytes, JUMPER_START, JUMPER_END);
  const alignmentDiff = countDiffs(liveBytes, targetBytes, ALIGNMENT_START, ALIGNMENT_END);
  const protectedDiff = countDiffs(liveBytes, targetBytes, 0x0000, PROTECTED_END);

  const unitFingerprint = {
    matches: jumperDiff.changedBytes === 0 && alignmentDiff.changedBytes === 0,
    jumperMatches: jumperDiff.changedBytes === 0,
    alignmentMatches: alignmentDiff.changedBytes === 0,
    jumperDiffBytes: jumperDiff.changedBytes,
    alignmentDiffBytes: alignmentDiff.changedBytes,
  };

  const regions = FRAM_REGIONS.map((region) => {
    const { changedBytes, changedPairs } = countDiffs(
      liveBytes,
      targetBytes,
      region.start,
      region.end
    );
    return {
      id: region.id,
      label: region.label,
      start: region.start,
      end: region.end,
      size: region.end - region.start,
      restorable: region.restorable,
      changedBytes,
      changedPairs,
    };
  });

  const catSettings = {
    totRtsChanged: liveBytes[CAT_TOT_RTS_ADDR] !== targetBytes[CAT_TOT_RTS_ADDR],
    rateChanged: liveBytes[CAT_RATE_ADDR] !== targetBytes[CAT_RATE_ADDR],
    anyChanged:
      liveBytes[CAT_TOT_RTS_ADDR] !== targetBytes[CAT_TOT_RTS_ADDR] ||
      liveBytes[CAT_RATE_ADDR] !== targetBytes[CAT_RATE_ADDR],
  };

  let totalRestorableDiffBytes = 0;
  let totalRestorableDiffPairs = 0;
  for (let addr = PROTECTED_END; addr < FRAM_SIZE; addr += 2) {
    const d0 = liveBytes[addr] !== targetBytes[addr];
    const d1 = liveBytes[addr + 1] !== targetBytes[addr + 1];
    if (d0) totalRestorableDiffBytes++;
    if (d1) totalRestorableDiffBytes++;
    if (d0 || d1) totalRestorableDiffPairs++;
  }

  return {
    liveSha256: liveInfo.sha256,
    targetSha256: targetInfo.sha256,
    identical: liveInfo.sha256 === targetInfo.sha256,
    unitFingerprint,
    protectedDiffBytes: protectedDiff.changedBytes,
    catSettings,
    regions,
    totalRestorableDiffBytes,
    totalRestorableDiffPairs,
  };
}

function readU16BE(bytes, addr) {
  return (bytes[addr] << 8) | bytes[addr + 1];
}

function inVfoRange(hi16, lo16) {
  const hz = ((hi16 << 16) | lo16) >>> 0;
  return hz >= VFO_MIN_HZ && hz <= VFO_MAX_HZ;
}

/**
 * Emit 2-byte SPW steps for a 4-byte even-aligned VFO/memory frequency field so
 * neither intermediate 32-bit value violates vfo_validate_band_limits (30 kHz..56 MHz).
 */
function emitSafeFrequencySteps(steps, addrHi, liveBytes, effectiveTarget) {
  const addrLo = addrHi + 2;
  const oldHi = readU16BE(liveBytes, addrHi);
  const oldLo = readU16BE(liveBytes, addrLo);
  const newHi = readU16BE(effectiveTarget, addrHi);
  const newLo = readU16BE(effectiveTarget, addrLo);
  const hiDiff = oldHi !== newHi;
  const loDiff = oldLo !== newLo;

  if (!hiDiff && !loDiff) return;
  if (hiDiff && !loDiff) {
    steps.push({ addr: addrHi, b0: effectiveTarget[addrHi], b1: effectiveTarget[addrHi + 1] });
    return;
  }
  if (!hiDiff && loDiff) {
    steps.push({ addr: addrLo, b0: effectiveTarget[addrLo], b1: effectiveTarget[addrLo + 1] });
    return;
  }

  if (inVfoRange(oldHi, newLo)) {
    steps.push({ addr: addrLo, b0: effectiveTarget[addrLo], b1: effectiveTarget[addrLo + 1] });
    steps.push({ addr: addrHi, b0: effectiveTarget[addrHi], b1: effectiveTarget[addrHi + 1] });
  } else if (inVfoRange(newHi, oldLo)) {
    steps.push({ addr: addrHi, b0: effectiveTarget[addrHi], b1: effectiveTarget[addrHi + 1] });
    steps.push({ addr: addrLo, b0: effectiveTarget[addrLo], b1: effectiveTarget[addrLo + 1] });
  } else {
    // Both single-step transitions fall outside [30 kHz, 56 MHz]: step through ~7 MHz first.
    steps.push({
      addr: addrHi,
      b0: (VFO_SAFE_MID_HI >>> 8) & 0xff,
      b1: VFO_SAFE_MID_HI & 0xff,
    });
    steps.push({ addr: addrLo, b0: effectiveTarget[addrLo], b1: effectiveTarget[addrLo + 1] });
    steps.push({ addr: addrHi, b0: effectiveTarget[addrHi], b1: effectiveTarget[addrHi + 1] });
  }
}

function emitRangePairs(steps, start, end, liveBytes, effectiveTarget, skipAddrs = null) {
  const pairStart = start & ~1;
  const pairEnd = (end + 1) & ~1;
  for (let addr = pairStart; addr < pairEnd; addr += 2) {
    if (skipAddrs?.has(addr)) continue;
    if (
      liveBytes[addr] !== effectiveTarget[addr] ||
      liveBytes[addr + 1] !== effectiveTarget[addr + 1]
    ) {
      steps.push({ addr, b0: effectiveTarget[addr], b1: effectiveTarget[addr + 1] });
    }
  }
}

/**
 * Determine which 90-byte FRAM record(s) stock `vfo_flush_to_fram` (0x002c2c)
 * can flush on the first SPW if `dial_motion_flags` still holds a pending dial edit.
 * Matches `c/vfo_swap.c::flush_to_fram` / `save_mode_and_freq_to_fram`: the active
 * side always satisfies `is_vfo_b == is_split`, so memory/HOME/MT routing applies
 * regardless of `0x0153 & 0x80` whenever `0x0151 & 0x20` is clear.
 */
function activeFlushTargets(liveBytes) {
  const memMode = liveBytes[0x0150];
  const homeMt = liveBytes[0x0151];
  const procSplit = liveBytes[0x0153];
  const bandIndices = liveBytes[0x015a];
  const activeVfoB = (procSplit & 0x80) !== 0;

  const band = (activeVfoB ? bandIndices >> 4 : bandIndices) & 0x0f;
  const bandTarget =
    band < 13
      ? {
          region: "vfo",
          start: (activeVfoB ? 0x1654 : 0x089e) + band * 0x5a,
          end: (activeVfoB ? 0x1654 : 0x089e) + (band + 1) * 0x5a,
          clampable: true,
          touchesMtFlags: false,
          touchesMemHeader: false,
        }
      : null;

  if ((homeMt & 0x20) === 0) {
    if ((memMode & 0x02) !== 0) {
      return [{ region: "vfo", start: 0x2687, end: 0x26e1, clampable: false, touchesMtFlags: false, touchesMemHeader: false }];
    }
    if ((memMode & 0x04) !== 0) {
      // QMB recall does not flush in vfo_flush_to_fram.
      return [];
    }
    if ((memMode & 0x08) !== 0) {
      return [{ region: "vfo", start: 0x26e1, end: 0x273b, clampable: false, touchesMtFlags: true, touchesMemHeader: true }];
    }
    if ((memMode & 0x10) !== 0) {
      // Full dirty flush writes HOME (0x240a); mode+freq dirty flush writes the active band record.
      const homeTarget = { region: "vfo", start: 0x240a, end: 0x2464, clampable: true, touchesMtFlags: false, touchesMemHeader: false };
      return bandTarget ? [homeTarget, bandTarget] : [homeTarget];
    }
    if ((memMode & 0x20) !== 0) {
      return [{ region: "vfo", start: 0x26e1, end: 0x273b, clampable: false, touchesMtFlags: true, touchesMemHeader: true }];
    }
    if ((memMode & 0x40) !== 0) {
      const ch = liveBytes[0x273b];
      if (ch < 131) {
        const start = 0x275c + ch * 0x5a;
        return [{ region: "memories", start, end: start + 0x5a, clampable: true, touchesMtFlags: false, touchesMemHeader: true }];
      }
    }
  }

  return bandTarget ? [bandTarget] : [];
}

/**
 * Emit all pairs of a 90-byte active record unconditionally from `effectiveTarget`
 * using unknown-current-RAM-safe 4-byte frequency ordering so a prior dirty-VFO
 * flush cannot leave stale frequency/header bytes or trigger vfo_validate_band_limits.
 */
function emitFullActiveRecordRewrite(steps, target, effectiveTarget) {
  if (target.clampable) {
    const freqHi = target.start + FREQ_OFFSET_IN_RECORD;
    const freqLo = freqHi + 2;
    const newHi = readU16BE(effectiveTarget, freqHi);
    const newLo = readU16BE(effectiveTarget, freqLo);
    // Any newHi in 0x0001..0x0355 keeps (newHi << 16 | unknownLo) inside [65 kHz, 55.97 MHz].
    // Near 30 kHz (0x0000) or 56 MHz (0x0356), step through ~7 MHz first.
    if (newHi >= 0x0001 && newHi <= 0x0355) {
      steps.push({ addr: freqHi, b0: effectiveTarget[freqHi], b1: effectiveTarget[freqHi + 1] });
      steps.push({ addr: freqLo, b0: effectiveTarget[freqLo], b1: effectiveTarget[freqLo + 1] });
    } else {
      steps.push({ addr: freqHi, b0: (VFO_SAFE_MID_HI >>> 8) & 0xff, b1: VFO_SAFE_MID_HI & 0xff });
      steps.push({ addr: freqLo, b0: (newLo >>> 8) & 0xff, b1: newLo & 0xff });
      steps.push({ addr: freqHi, b0: (newHi >>> 8) & 0xff, b1: newHi & 0xff });
    }
    for (let addr = freqLo + 2; addr < target.end; addr += 2) {
      steps.push({ addr, b0: effectiveTarget[addr], b1: effectiveTarget[addr + 1] });
    }
    for (let addr = target.start; addr < freqHi; addr += 2) {
      steps.push({ addr, b0: effectiveTarget[addr], b1: effectiveTarget[addr + 1] });
    }
  } else {
    const pairStart = target.start & ~1;
    const pairEnd = (target.end + 1) & ~1;
    for (let addr = pairStart; addr < pairEnd; addr += 2) {
      steps.push({ addr, b0: effectiveTarget[addr], b1: effectiveTarget[addr + 1] });
    }
  }
}

function emitRecordSpan(steps, span, liveBytes, effectiveTarget) {
  for (let i = 0; i < span.count; i++) {
    const base = span.start + i * span.stride;
    const freqHi = base + FREQ_OFFSET_IN_RECORD;
    const freqEnd = freqHi + 4;
    const skip = new Set([freqHi, freqHi + 2]);
    // Write frequency safely first, then remaining fields, so header bytes (+0x00..+0x0d)
    // land after the valid frequency is already in FRAM.
    emitSafeFrequencySteps(steps, freqHi, liveBytes, effectiveTarget);
    emitRangePairs(steps, freqEnd, base + span.stride, liveBytes, effectiveTarget, skip);
    emitRangePairs(steps, base, freqHi, liveBytes, effectiveTarget, skip);
  }
}

/**
 * Build a deterministic, diff-only SPW restore plan for selected user-data regions.
 *
 * @param {Uint8Array} liveBytes
 * @param {Uint8Array} targetBytes
 * @param {{ regions?: readonly string[], preserveCatSettings?: boolean }} [options]
 */
export async function planFramRestore(
  liveBytes,
  targetBytes,
  { regions = RESTORABLE_REGION_IDS, preserveCatSettings = true } = {}
) {
  const diff = await diffFramImages(liveBytes, targetBytes);

  if (!diff.unitFingerprint.matches) {
    throw new Error(
      "FRAM backup unit fingerprint mismatch (jumpers 0x0006..0x0007 or factory alignment 0x000a..0x0137 differ from the connected radio); restore blocked"
    );
  }

  if (!Array.isArray(regions)) {
    throw new Error("regions must be an array of restorable region IDs");
  }
  const selectedIds = [];
  const seen = new Set();
  for (const id of regions) {
    const region = REGION_BY_ID.get(id);
    if (!region || !region.restorable) {
      throw new Error(`Region '${id}' is not restorable`);
    }
    if (!seen.has(id)) {
      seen.add(id);
      selectedIds.push(id);
    }
  }

  // Construct effective target byte-by-byte from liveBytes so unselected regions
  // and protected bytes (0x0000..0x014f) can never be altered across pair boundaries.
  const effectiveTarget = new Uint8Array(liveBytes);
  for (const id of selectedIds) {
    const { start, end } = REGION_BY_ID.get(id);
    effectiveTarget.set(targetBytes.subarray(start, end), start);
  }
  if (preserveCatSettings) {
    effectiveTarget[CAT_TOT_RTS_ADDR] = liveBytes[CAT_TOT_RTS_ADDR];
    effectiveTarget[CAT_RATE_ADDR] = liveBytes[CAT_RATE_ADDR];
  }
  // Defense-in-depth: protected header & alignment bytes are unconditionally preserved.
  effectiveTarget.set(liveBytes.subarray(0, PROTECTED_END), 0);

  const steps = [];
  const deferredCatPairs = new Set([CAT_TOT_RTS_ADDR & ~1, CAT_RATE_ADDR & ~1]);

  // 1. Mod storage arena (0x556a..0x7fff)
  if (seen.has("mods")) {
    emitRangePairs(steps, PATCH_ARENA_START, FRAM_SIZE, liveBytes, effectiveTarget);
  }

  // 2. CW keyer & text memories (0x02ae..0x089d)
  if (seen.has("cw_keyer")) {
    emitRangePairs(steps, 0x02ae, 0x089e, liveBytes, effectiveTarget);
  }

  // 3. Memory channels (0x275c..0x5569) before memory directory header (0x273b..0x275b)
  if (seen.has("memories")) {
    emitRecordSpan(steps, CLAMPABLE_RECORD_SPANS[2], liveBytes, effectiveTarget);
    // Emit directory pairs 0x273c..0x275a; pair 0x273a..0x273b is emitted once below.
    emitRangePairs(steps, 0x273c, 0x275c, liveBytes, effectiveTarget);
  }

  // 4. VFO-A/B band stacks, HOME, QMB & Memory Tune (0x089e..0x273a)
  if (seen.has("vfo")) {
    emitRecordSpan(steps, CLAMPABLE_RECORD_SPANS[0], liveBytes, effectiveTarget);
    emitRecordSpan(steps, CLAMPABLE_RECORD_SPANS[1], liveBytes, effectiveTarget);
    emitRangePairs(steps, 0x24be, 0x273a, liveBytes, effectiveTarget);
  }

  // Shared boundary pair 0x273a (end of MT) / 0x273b (active memory channel)
  if (seen.has("vfo") || seen.has("memories")) {
    emitRangePairs(steps, 0x273a, 0x273c, liveBytes, effectiveTarget);
  }

  // 5. Numbered menus (0x01e6..0x02ad), deferring CAT serial config pairs to the end
  if (seen.has("menus")) {
    emitRangePairs(steps, 0x01e6, 0x02ae, liveBytes, effectiveTarget, deferredCatPairs);
  }

  // 6. Runtime flags & stock A/B/C soft keys (0x0150..0x01e5)
  if (seen.has("runtime")) {
    emitRangePairs(steps, 0x0150, 0x01e6, liveBytes, effectiveTarget);
  }

  // 7. Deferred CAT serial config pairs (0x01fe..0x01ff, 0x021a..0x021b) last
  if (seen.has("menus")) {
    emitRangePairs(steps, CAT_TOT_RTS_ADDR & ~1, (CAT_TOT_RTS_ADDR & ~1) + 2, liveBytes, effectiveTarget);
    emitRangePairs(steps, CAT_RATE_ADDR & ~1, (CAT_RATE_ADDR & ~1) + 2, liveBytes, effectiveTarget);
  }

  // On stock MAIN 01-10, the first SPW triggers vfo_flush_to_fram(), which can
  // flush an unseen pending dial edit into the active 90-byte record (even for
  // fields that appeared unchanged in the pre-restore SPR snapshot). Whenever
  // any SPW write runs and the active flush target falls in a selected region,
  // rewrite that active record cleanly right after the first SPW settles dirty
  // flags and before menus/runtime/deferred CAT steps finish.
  if (steps.length > 0) {
    const postSettle = [];
    for (const active of activeFlushTargets(liveBytes)) {
      if (seen.has(active.region)) {
        emitFullActiveRecordRewrite(postSettle, active, effectiveTarget);
      }
      if (active.touchesMemHeader && seen.has("memories")) {
        for (let addr = 0x273a; addr < 0x275c; addr += 2) {
          postSettle.push({ addr, b0: effectiveTarget[addr], b1: effectiveTarget[addr + 1] });
        }
      }
      if (active.touchesMtFlags && seen.has("runtime")) {
        postSettle.push({ addr: 0x0150, b0: effectiveTarget[0x0150], b1: effectiveTarget[0x0151] });
      }
    }
    if (postSettle.length > 0) {
      steps.splice(1, 0, ...postSettle);
    }
  }

  // Final safety assertion: every step must produce a valid SPW frame >= 0x0150.
  for (const step of steps) {
    buildSpwFrame(step.addr, step.b0, step.b1);
  }

  // Unique even addresses to read back and verify via SPR after writing
  // (always includes protected 0x0000..0x014f plus every selected region).
  const verifyRanges = [{ id: "protected", start: 0x0000, end: PROTECTED_END }];
  for (const id of selectedIds) {
    const { start, end } = REGION_BY_ID.get(id);
    verifyRanges.push({ id, start, end });
  }

  return {
    diff,
    selectedRegions: selectedIds,
    preserveCatSettings: Boolean(preserveCatSettings),
    catSettingsWillChange: !preserveCatSettings && diff.catSettings.anyChanged,
    effectiveTarget,
    steps,
    verifyRanges,
  };
}

/**
 * Send one `SPW` write frame and require the exact 2-byte `A;` acknowledgment.
 */
export async function sendSpwPair(transport, addr, b0, b1, { timeoutMs = 1500 } = {}) {
  const frame = buildSpwFrame(addr, b0, b1);
  transport.clearInput?.();
  await transport.send(frame);
  const reply = await transport.readExactly(2, timeoutMs);
  if (!reply) {
    throw new Error(
      `Timeout waiting for SPW acknowledgment at 0x${addr.toString(16).padStart(4, "0")}`
    );
  }
  if (reply[0] !== ASCII_A || reply[1] !== ASCII_SEMI) {
    const hex = Array.from(reply, (b) => b.toString(16).padStart(2, "0")).join(" ");
    throw new Error(
      `Unexpected SPW reply at 0x${addr.toString(16).padStart(4, "0")}: expected 'A;', got [${hex}]`
    );
  }
}

/**
 * Read back a range of FRAM addresses using read-only `SPR` pairs and compare
 * every byte against `expectedBytes`.
 *
 * @param {any} transport
 * @param {number} start
 * @param {number} end
 * @param {Uint8Array} expectedBytes
 * @param {{ timeoutMs?: number, signal?: AbortSignal | null, onPair?: ((addr: number) => void) | null }} [options]
 */
export async function verifyFramRangeOverSpr(
  transport,
  start,
  end,
  expectedBytes,
  { timeoutMs = 1500, signal = null, onPair = null } = {}
) {
  assertFramBuffer(expectedBytes, "expected FRAM image");
  const pairStart = start & ~1;
  const pairEnd = (end + 1) & ~1;
  const mismatches = [];
  for (let addr = pairStart; addr < pairEnd; addr += 2) {
    if (signal?.aborted) {
      throw new Error("FRAM readback verification cancelled");
    }
    transport.clearInput?.();
    await transport.send(buildSprFrame(addr));
    const reply = await transport.readExactly(9, timeoutMs);
    if (!reply) {
      throw new Error(
        `Timeout reading back FRAM 0x${addr.toString(16).padStart(4, "0")} via SPR`
      );
    }
    const [b0, b1] = parseSprReply(reply, addr);
    if (addr >= start && addr < end && b0 !== expectedBytes[addr]) {
      mismatches.push({ addr, expected: expectedBytes[addr], actual: b0 });
    }
    if (addr + 1 >= start && addr + 1 < end && b1 !== expectedBytes[addr + 1]) {
      mismatches.push({ addr: addr + 1, expected: expectedBytes[addr + 1], actual: b1 });
    }
    onPair?.(addr);
  }
  return mismatches;
}

/**
 * Execute a prepared FRAM restore plan over an already-open CAT transport,
 * stopping on the first write error and independently verifying every restored
 * range (plus protected 0x0000..0x014f) via read-only `SPR` readback.
 *
 * @param {any} transport
 * @param {Awaited<ReturnType<typeof planFramRestore>>} plan
 * @param {{
 *   onProgress?: ((frac: number, info: { phase: "write" | "verify", done: number, total: number, addr: number }) => void) | null,
 *   onLog?: ((message: string, level?: string) => void) | null,
 *   signal?: AbortSignal | null,
 *   timeoutMs?: number
 * }} [options]
 */
export async function executeFramRestore(
  transport,
  plan,
  { onProgress = null, onLog = null, signal = null, timeoutMs = 1500 } = {}
) {
  const log = onLog || (() => {});
  const totalWrites = plan.steps.length;

  let writesCompleted = 0;
  for (let i = 0; i < totalWrites; i++) {
    if (signal?.aborted) {
      throw new Error(
        `FRAM restore cancelled after ${writesCompleted}/${totalWrites} SPW writes`
      );
    }
    const { addr, b0, b1 } = plan.steps[i];
    await sendSpwPair(transport, addr, b0, b1, { timeoutMs });
    writesCompleted++;
    if (onProgress && (writesCompleted % 32 === 0 || writesCompleted === totalWrites)) {
      onProgress(writesCompleted / Math.max(totalWrites, 1), {
        phase: "write",
        done: writesCompleted,
        total: totalWrites,
        addr,
      });
    }
  }

  log(
    `Completed ${writesCompleted} SPW write pair(s); starting independent SPR readback verification…`,
    "dim"
  );

  // Deduplicate even-aligned verification pairs across all verifyRanges while
  // reporting per-region verification status.
  const pairSet = new Set();
  for (const range of plan.verifyRanges) {
    const pairStart = range.start & ~1;
    const pairEnd = (range.end + 1) & ~1;
    for (let addr = pairStart; addr < pairEnd; addr += 2) {
      pairSet.add(addr);
    }
  }
  const verifyPairs = Array.from(pairSet).sort((a, b) => a - b);
  const readback = new Map();

  for (let i = 0; i < verifyPairs.length; i++) {
    if (signal?.aborted) {
      throw new Error("FRAM readback verification cancelled");
    }
    const addr = verifyPairs[i];
    transport.clearInput?.();
    await transport.send(buildSprFrame(addr));
    const reply = await transport.readExactly(9, timeoutMs);
    if (!reply) {
      throw new Error(
        `Timeout reading back FRAM 0x${addr.toString(16).padStart(4, "0")} via SPR`
      );
    }
    const [b0, b1] = parseSprReply(reply, addr);
    readback.set(addr, b0);
    readback.set(addr + 1, b1);
    if (onProgress && ((i + 1) % 128 === 0 || i + 1 === verifyPairs.length)) {
      onProgress((i + 1) / Math.max(verifyPairs.length, 1), {
        phase: "verify",
        done: i + 1,
        total: verifyPairs.length,
        addr,
      });
    }
  }

  const regionResults = [];
  const allMismatches = [];
  for (const range of plan.verifyRanges) {
    const mismatches = [];
    for (let addr = range.start; addr < range.end; addr++) {
      const actual = readback.get(addr);
      const expected = plan.effectiveTarget[addr];
      if (actual !== expected) {
        mismatches.push({ addr, expected, actual });
      }
    }
    regionResults.push({
      id: range.id,
      status: mismatches.length === 0 ? "Verified" : "Mismatch",
      mismatchCount: mismatches.length,
    });
    allMismatches.push(...mismatches);
  }

  if (allMismatches.length > 0) {
    const first = allMismatches[0];
    throw new Error(
      `SPR readback mismatch (${allMismatches.length} byte(s); first at 0x${first.addr
        .toString(16)
        .padStart(4, "0")}: expected 0x${first.expected.toString(16).padStart(2, "0")}, got 0x${first.actual
        .toString(16)
        .padStart(2, "0")})`
    );
  }

  log(
    `SPR readback verified across ${verifyPairs.length} pair(s); protected 0x0000..0x014f unchanged.`,
    "ok"
  );

  return {
    writesCompleted,
    verifiedPairs: verifyPairs.length,
    regionResults,
    verified: true,
    rebootRequired: true,
  };
}
