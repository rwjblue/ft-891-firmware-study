/**
 * Client-side firmware fingerprint checker and 891flash .patch.json applier.
 * Runs 100% locally in browser memory or Node.js — never uploads firmware.
 * Clean-room MIT implementation.
 */

import { encodeFirmwareBuildCode, spliceBuildVersionSlots } from "./build_id.js";
import { sha256Hex } from "./sha256.js";
import { GRID_PROVIDERS, PatchIntegrityError, RETIRED_BUILD_MODS, sharedProvidersFor } from "./catalog.js";

export { sha256Hex };

export const FLASH_SIZE = 393216;

export const STOCK_FINGERPRINTS = Object.freeze({
  main: {
    version: "MAIN 01-10",
    size: FLASH_SIZE,
    sha256: "ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3",
  },
  panel: {
    version: "PANEL 01-01",
    size: FLASH_SIZE,
    sha256: "c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef",
  },
  dsp: {
    version: "DSP 02-05",
    size: 124260,
    sha256: "c5ca7361d8baa5891994c54baf94b1f879a7e504bc2a3f8f3e4181c7f7d53600",
  },
});

export async function inspectFirmwareImage(bytes, expectedBoard) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sha256 = await sha256Hex(arr);
  const fp = STOCK_FINGERPRINTS[expectedBoard];
  const isStock = Boolean(fp && arr.length === fp.size && sha256 === fp.sha256);
  const otherBoard = expectedBoard === "main" ? "panel" : "main";
  const otherFp = STOCK_FINGERPRINTS[otherBoard];
  const isWrongBoard = Boolean(otherFp && arr.length === otherFp.size && sha256 === otherFp.sha256);
  return {
    size: arr.length,
    sha256,
    isStock,
    isWrongBoard,
    label: isStock
      ? `Stock ${fp.version} (verified)`
      : isWrongBoard
        ? `Wrong board: looks like stock ${otherFp.version}`
        : arr.length === FLASH_SIZE
          ? `Custom / patched image (${sha256.slice(0, 12)}…)`
          : `Unexpected size (${arr.length} B; expected ${FLASH_SIZE} B)`,
  };
}

export function parseHexBytes(hexStr, fieldName) {
  if (typeof hexStr !== "string") {
    throw new Error(`${fieldName}: expected hex string`);
  }
  const clean = hexStr.replace(/[\s_]+/g, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`${fieldName}: invalid hex string`);
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function parseOffset(raw, fieldName) {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  if (typeof raw === "string") {
    const s = raw.trim();
    if (/^0[xX][0-9a-fA-F]+$/.test(s)) {
      return parseInt(s.slice(2), 16);
    }
    if (/^[0-9]+$/.test(s)) {
      return parseInt(s, 10);
    }
  }
  throw new Error(`${fieldName}: invalid offset ${JSON.stringify(raw)}`);
}

const ALLOCATION_BUCKETS = [
  "main_ram",
  "fram",
  "main_slots",
  "panel_slots",
  "dsp_l2_ram",
  "dsp_l2_cave",
];

export const DSP_L2_BASE = 0x11800000;
export const DSP_L2_WRITE_MIN = 0x11802000; // exclude l2_unloaded_low [0x11800000, 0x11802000)
export const DSP_L2_SIZE = 0x40000;
export const DSP_L2_END = DSP_L2_BASE + DSP_L2_SIZE;
export const DSP_DAT_MAX_SIZE = 0x30000; // 192 KiB (3 x 64 KiB NOR flash sectors)
const DSP_DAT_HEADER_SIZE = 12;

function parseAllocSpan(raw, where) {
  if (!raw || typeof raw !== "object") {
    throw new Error(`${where}: expected object with start/end or start/size`);
  }
  const start = parseOffset(raw.start !== undefined ? raw.start : raw.offset, `${where}.start`);
  let end;
  if (raw.end !== undefined) {
    end = parseOffset(raw.end, `${where}.end`);
  } else if (raw.size !== undefined) {
    const size = parseOffset(raw.size, `${where}.size`);
    end = start + size;
  } else {
    throw new Error(`${where}: expected "end" or "size"`);
  }
  if (!(end > start)) {
    throw new Error(`${where}: requires 0 <= start < end (got 0x${start.toString(16)}..0x${end.toString(16)})`);
  }
  return { start, end };
}

// The pinned upstream patches predate machine-readable IDs. Recognize
// unlabelled uploads by name or a pair of MAIN offsets, not the filename.
const UPSTREAM_PATCHES = [
  ["modekeys", "FT-891 Per-Mode Soft Keys", [[0x15ee, 0x2f600]]],
  ["ifshift_preserve", "FT-891 IF-SHIFT/WIDTH preserve across band change", [[0x3202, 0x323c]]],
  ["voltmeter", "FT-891 Live Supply-Voltage Mod", [[0x22282, 0x2f130]]],
  ["bandupdown", "FT-891 Band Up/Down (one-press [BAND]/[FAST]+[BAND])", [[0x2f7f0, 0x2f480], [0x2f7f0, 0x2f380]]],
  ["quickdial_fine", "FT-891 QUICK DIAL Fine Steps", [[0x1075e, 0x112e8]]],
  ["waitdefer", "FT-891 WAIT Defer (FC-50 scanning)", [[0x242de, 0x2f2e0]]],
  ["scope", "FT-891 DSP-FFT Scope (ZS CAT)", [[0x192db, 0x1ef57]]],
];

const idKey = (id) => id.trim().replaceAll("_", "-");

function identifyPatch(patch, idx) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new Error(`patch[${idx}]: expected JSON object`);
  }
  const offsets = new Set();
  for (const [board, target] of Object.entries(patch.targets ?? {})) {
    if (board.toLowerCase() !== "main") continue;
    for (const region of target.regions ?? []) offsets.add(parseOffset(region.offset, "MAIN offset"));
  }
  const declaredConflicts = Array.isArray(patch.conflicts)
    ? new Set(patch.conflicts.filter((c) => typeof c === "string").map(idKey))
    : null;
  const matches = UPSTREAM_PATCHES.filter(([id, name, offsetPairs]) => {
    if (name === patch.name?.trim()) return true;
    if (!offsetPairs.some(([a, b]) => offsets.has(a) && offsets.has(b))) return false;
    // A labelled successor hooking the same stock call sites (for example band-filters
    // replacing retired ifshift_preserve) explicitly declares conflicts with that upstream ID.
    if (patch.id && declaredConflicts?.has(idKey(id))) return false;
    return true;
  });
  if (!matches.length) return patch;
  const id = matches[0][0];
  if (matches.length > 1 || (patch.id && idKey(patch.id) !== idKey(id))) {
    throw new Error("Conflicting upstream patch identity");
  }
  return { ...patch, id };
}

/**
 * Validate cross-patch metadata (requires, conflicts, and optional allocations
 * for main_ram, fram, main_slots, panel_slots) before applying flash writes.
 */
export function validatePatchStackMetadata(patchObjects) {
  if (!Array.isArray(patchObjects)) {
    throw new Error("patchObjects must be an array");
  }
  const identified = patchObjects.map(identifyPatch);
  const entries = identified.map((patch, idx) => {
    const id = idKey(String(patch.id || patch.name || `patch-${idx + 1}`));
    return { id, patch };
  });

  const entryIds = new Set(entries.map(({ id }) => id));
  const retired = RETIRED_BUILD_MODS.filter(mod => entryIds.has(idKey(mod.id)));
  if (retired.length) throw new Error(`Retired patches are not supported: ${retired.map(mod => mod.id).join(", ")}`);
  const presentIds = new Set();
  for (const { id } of entries) {
    if (presentIds.has(id)) {
      throw new Error(`Duplicate patch ID "${id}" in stack`);
    }
    presentIds.add(id);
  }
  const claimed = new Map(ALLOCATION_BUCKETS.map((b) => [b, []]));
  const sharedDspL2 = [];
  const bucketKey = (b) => (b === "dsp_l2_ram" || b === "dsp_l2_cave" ? sharedDspL2 : claimed.get(b));

  for (const { id, patch } of entries) {
    if (patch?.targets !== undefined) {
      if (!patch.targets || typeof patch.targets !== "object" || Array.isArray(patch.targets)) {
        throw new Error(`${id}: "targets" must be an object`);
      }
      const targetEntries = Object.entries(patch.targets);
      if (targetEntries.length === 0) {
        throw new Error(`${id}: "targets" object is empty`);
      }
      for (const [boardKey, target] of targetEntries) {
        const board = boardKey.toLowerCase();
        if (board !== "main" && board !== "panel" && board !== "dsp") {
          throw new Error(
            `${id}: unsupported target board "${boardKey}" (expected main, panel, or dsp)`
          );
        }
        if (!target || typeof target !== "object" || Array.isArray(target)) {
          throw new Error(`${id} (${board}): target definition must be an object`);
        }
        if (board === "dsp") {
          if (target.format !== undefined && target.format !== "dat" && target.format !== "dat-l2") {
            throw new Error(
              `${id} (dsp): unsupported target format "${target.format}" (expected "dat" or "dat-l2")`
            );
          }
        } else if (target.format !== undefined && target.format !== "flat") {
          throw new Error(
            `${id} (${board}): unsupported target format "${target.format}" (expected "flat")`
          );
        }
        if (target.requires !== undefined) {
          if (!Array.isArray(target.requires)) {
            throw new Error(`${id} (${board}): "requires" must be an array of patch IDs`);
          }
          for (const req of target.requires) {
            if (typeof req !== "string" || !req.trim()) {
              throw new Error(`${id} (${board}): "requires" entries must be non-empty strings`);
            }
            if (idKey(req) === id) {
              throw new Error(`${id} (${board}): cannot require itself`);
            }
            if (!presentIds.has(idKey(req))) {
              throw new Error(`${id} (${board}): requires missing patch "${req.trim()}"`);
            }
          }
        }
      }
    }

    if (patch.requires !== undefined) {
      if (!Array.isArray(patch.requires)) {
        throw new Error(`${id}: "requires" must be an array of patch IDs`);
      }
      for (const req of patch.requires) {
        if (typeof req !== "string" || !req.trim()) {
          throw new Error(`${id}: "requires" entries must be non-empty strings`);
        }
        if (idKey(req) === id) {
          throw new Error(`${id}: cannot require itself`);
        }
        if (!presentIds.has(idKey(req))) {
          throw new Error(`${id}: requires missing patch "${req.trim()}"`);
        }
      }
    }

    if (patch.conflicts !== undefined) {
      if (!Array.isArray(patch.conflicts)) {
        throw new Error(`${id}: "conflicts" must be an array of patch IDs`);
      }
      for (const conf of patch.conflicts) {
        if (typeof conf !== "string" || !conf.trim()) {
          throw new Error(`${id}: "conflicts" entries must be non-empty strings`);
        }
        if (idKey(conf) === id) {
          throw new Error(`${id}: cannot conflict with itself`);
        }
        if (presentIds.has(idKey(conf))) {
          throw new Error(`${id}: conflicts with patch "${conf.trim()}"`);
        }
      }
    }

    if (patch.allocations !== undefined) {
      if (!patch.allocations || typeof patch.allocations !== "object" || Array.isArray(patch.allocations)) {
        throw new Error(`${id}: "allocations" must be an object`);
      }
      for (const bucket of ALLOCATION_BUCKETS) {
        const rawList = patch.allocations[bucket];
        if (rawList === undefined) continue;
        if (!Array.isArray(rawList)) {
          throw new Error(`${id}: allocations.${bucket} must be an array`);
        }
        const bucketList = bucketKey(bucket);
        for (let i = 0; i < rawList.length; i++) {
          const span = parseAllocSpan(rawList[i], `${id}:allocations.${bucket}[${i}]`);
          for (const prev of bucketList) {
            if (span.start < prev.end && prev.start < span.end) {
              throw new Error(
                `${id}: allocations.${bucket} [0x${span.start.toString(16)}, 0x${span.end.toString(16)}) overlaps ${prev.owner} (${prev.bucket}) [0x${prev.start.toString(16)}, 0x${prev.end.toString(16)})`
              );
            }
          }
          bucketList.push({ owner: id, bucket, start: span.start, end: span.end });
        }
      }
    }
  }
  return identified;
}

/**
 * Apply one or more 891flash `.patch.json` objects onto decoded stock MAIN + PANEL images.
 * Verifies requires/conflicts/allocations (when provided), base_size, base_sha256,
 * expect bytes, and rejects overlapping flash writes across patches in the stack.
 */
export async function applyPatchJsonStack(stockMain, stockPanel, patchObjects) {
  patchObjects = validatePatchStackMetadata(patchObjects);

  const mainOut = new Uint8Array(stockMain);
  const panelOut = new Uint8Array(stockPanel);
  const baseHashes = {
    main: await sha256Hex(stockMain),
    panel: await sha256Hex(stockPanel),
  };
  const baseImages = { main: stockMain, panel: stockPanel };
  const outImages = { main: mainOut, panel: panelOut };
  const touched = { main: new Map(), panel: new Map() };
  const applied = [];

  for (let pIdx = 0; pIdx < patchObjects.length; pIdx++) {
    const patch = patchObjects[pIdx];
    if (!patch || typeof patch !== "object" || !patch.targets || typeof patch.targets !== "object") {
      throw new Error(`patch[${pIdx}]: missing "targets" object`);
    }
    const patchId = String(patch.id || patch.name || `patch-${pIdx + 1}`);

    for (const [boardKey, target] of Object.entries(patch.targets)) {
      const board = boardKey.toLowerCase();
      if (board !== "main" && board !== "panel") {
        // Ignore DSP .dat targets when simulating H8SX MAIN + PANEL
        continue;
      }
      if (target.format && target.format !== "flat") {
        continue;
      }
      const base = baseImages[board];
      const out = outImages[board];
      if (typeof target.base_size === "number" && target.base_size !== base.length) {
        throw new Error(
          `${patchId} (${board}): base_size mismatch (patch expects ${target.base_size}, got ${base.length})`
        );
      }
      if (typeof target.base_sha256 === "string" && target.base_sha256.length > 0) {
        if (target.base_sha256.toLowerCase() !== baseHashes[board]) {
          throw new Error(
            `${patchId} (${board}): base_sha256 mismatch (expected ${target.base_sha256.slice(0, 12)}…, got ${baseHashes[board].slice(0, 12)}…)`
          );
        }
      }
      if (!Array.isArray(target.regions)) {
        throw new Error(`${patchId} (${board}): missing "regions" array`);
      }

      for (let rIdx = 0; rIdx < target.regions.length; rIdx++) {
        const reg = target.regions[rIdx];
        const where = `${patchId}:${board}.regions[${rIdx}]`;
        const off = parseOffset(reg.offset, `${where}.offset`);
        const rawHex = reg.hex !== undefined ? reg.hex : reg.data;
        const data = parseHexBytes(rawHex, `${where}.hex`);
        if (off + data.length > out.length) {
          throw new Error(`${where}: write [0x${off.toString(16)}, +${data.length}) exceeds image size ${out.length}`);
        }
        if (typeof reg.expect === "string" && reg.expect.trim().length > 0) {
          const exp = parseHexBytes(reg.expect, `${where}.expect`);
          if (exp.length !== data.length) {
            throw new Error(`${where}: expect length (${exp.length}) != data length (${data.length})`);
          }
          for (let i = 0; i < exp.length; i++) {
            if (base[off + i] !== exp[i]) {
              throw new Error(
                `${where}: expect mismatch at 0x${(off + i).toString(16)} (expected 0x${exp[i].toString(16).padStart(2, "0")}, got 0x${base[off + i].toString(16).padStart(2, "0")})`
              );
            }
          }
        }
        for (let i = 0; i < data.length; i++) {
          const addr = off + i;
          const prevOwner = touched[board].get(addr);
          if (prevOwner !== undefined) {
            throw new Error(
              `${where}: byte collision at 0x${addr.toString(16)} with earlier patch ${prevOwner}`
            );
          }
          touched[board].set(addr, patchId);
          out[addr] = data[i];
        }
      }
    }

    applied.push({
      id: patchId,
      name: String(patch.name || patchId),
      version: String(patch.version || ""),
    });
  }

  return {
    mainBytes: mainOut,
    panelBytes: panelOut,
    appliedPatches: applied,
  };
}

function readU32LE(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeU32LE(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function computeDspDatChecksum(bytes) {
  let sum = 0;
  for (let i = 8; i < bytes.length; i++) {
    sum = (sum + bytes[i]) >>> 0;
  }
  return sum;
}

/**
 * Parse and strictly validate a TI C674x DSP `.dat` boot table.
 */
export function parseDspBootTable(raw) {
  if (!(raw instanceof Uint8Array) || raw.length < DSP_DAT_HEADER_SIZE + 4) {
    throw new Error("DSP boot table is truncated");
  }
  const fileLength = readU32LE(raw, 0);
  const checksum = readU32LE(raw, 4);
  const entryPoint = readU32LE(raw, 8);
  if (fileLength !== raw.length) {
    throw new Error(`DSP header length ${fileLength} does not match file size ${raw.length}`);
  }
  const actualChecksum = computeDspDatChecksum(raw);
  if (actualChecksum !== checksum) {
    throw new Error(
      `DSP checksum mismatch: header 0x${checksum.toString(16).padStart(8, "0")}, computed 0x${actualChecksum.toString(16).padStart(8, "0")}`
    );
  }

  const sections = [];
  let offset = DSP_DAT_HEADER_SIZE;
  let terminated = false;
  while (offset + 4 <= raw.length) {
    const size = readU32LE(raw, offset);
    if (size === 0) {
      const trailing = raw.length - offset - 4;
      if (trailing !== 0) {
        throw new Error(`DSP boot table has ${trailing} trailing bytes after terminator`);
      }
      terminated = true;
      break;
    }
    if (offset + 8 > raw.length) {
      throw new Error(`DSP boot table truncated section header at offset 0x${offset.toString(16)}`);
    }
    const index = sections.length;
    const address = readU32LE(raw, offset + 4);
    const end = address + size;
    const fileOffset = offset + 8;
    const payloadEnd = fileOffset + size;
    if (payloadEnd > raw.length) {
      throw new Error(`DSP boot table section ${index} extends past end of file`);
    }
    if (address < DSP_L2_BASE || end > DSP_L2_END) {
      throw new Error(
        `DSP boot table section ${index} at 0x${address.toString(16)}..0x${end.toString(16)} lies outside C674x L2 RAM`
      );
    }
    if ((address & 3) !== 0 || (size & 3) !== 0) {
      throw new Error(
        `DSP boot table section ${index} at 0x${address.toString(16)} (size ${size}) is not 4-byte aligned`
      );
    }
    for (const prev of sections) {
      if (address < prev.end && prev.address < end) {
        throw new Error(
          `DSP boot table section ${index} overlaps 0x${prev.address.toString(16)}..0x${prev.end.toString(16)}`
        );
      }
    }
    sections.push({
      index,
      fileOffset,
      address,
      size,
      end,
      data: raw.slice(fileOffset, payloadEnd),
    });
    offset = payloadEnd;
  }
  if (!terminated) {
    throw new Error("DSP boot table missing 0x00000000 terminator");
  }
  if (sections.length === 0) {
    throw new Error("DSP boot table contains no sections");
  }
  if (!sections.some((sec) => sec.address <= entryPoint && entryPoint < sec.end)) {
    throw new Error(
      `DSP boot table entry point 0x${entryPoint.toString(16)} does not fall inside any loaded section`
    );
  }
  return { fileLength, checksum, entryPoint, sections };
}

/**
 * Serialize L2 sections into a TI C674x `.dat` boot table with a fresh 12-byte
 * `[length, byte_sum_checksum, entry]` header, enforce the 192 KiB (3-sector)
 * ceiling, and round-trip validate the emitted image.
 */
export function serializeDspBootTable(entryPoint, sections) {
  if (!Array.isArray(sections) || sections.length === 0) {
    throw new Error("serializeDspBootTable: expected non-empty sections array");
  }
  let totalLength = DSP_DAT_HEADER_SIZE + 4; // 12-byte header + 4-byte terminator
  for (const sec of sections) {
    if (!(sec.data instanceof Uint8Array) || sec.data.length === 0 || (sec.data.length & 3) !== 0) {
      throw new Error(
        `serializeDspBootTable: invalid section size ${sec.data?.length} at 0x${(sec.address >>> 0).toString(16)}`
      );
    }
    if ((sec.address & 3) !== 0 || sec.address < DSP_L2_BASE || sec.address + sec.data.length > DSP_L2_END) {
      throw new Error(
        `serializeDspBootTable: section 0x${(sec.address >>> 0).toString(16)}..0x${((sec.address + sec.data.length) >>> 0).toString(16)} outside L2 RAM or unaligned`
      );
    }
    totalLength += 8 + sec.data.length;
  }
  if (totalLength > DSP_DAT_MAX_SIZE) {
    throw new Error(
      `DSP image size ${totalLength} B exceeds 192 KiB (0x${DSP_DAT_MAX_SIZE.toString(16)}) 3-sector flash ceiling`
    );
  }

  const out = new Uint8Array(totalLength);
  writeU32LE(out, 0, totalLength);
  writeU32LE(out, 8, entryPoint >>> 0);
  let pos = DSP_DAT_HEADER_SIZE;
  for (const sec of sections) {
    writeU32LE(out, pos, sec.data.length);
    writeU32LE(out, pos + 4, sec.address >>> 0);
    out.set(sec.data, pos + 8);
    pos += 8 + sec.data.length;
  }
  writeU32LE(out, pos, 0);
  writeU32LE(out, 4, computeDspDatChecksum(out));

  // Round-trip validation guarantees structural integrity before flashing
  const reparsed = parseDspBootTable(out);
  if (reparsed.entryPoint !== (entryPoint >>> 0) || reparsed.sections.length !== sections.length) {
    throw new Error("DSP boot table round-trip validation failed");
  }
  for (let i = 0; i < sections.length; i++) {
    const want = sections[i];
    const got = reparsed.sections[i];
    if (got.address !== (want.address >>> 0) || got.size !== want.data.length) {
      throw new Error(`DSP boot table round-trip mismatch on section ${i}`);
    }
    for (let j = 0; j < want.data.length; j++) {
      if (got.data[j] !== want.data[j]) {
        throw new Error(`DSP boot table round-trip payload mismatch in section ${i} at +0x${j.toString(16)}`);
      }
    }
  }
  return out;
}

function applySingleLegacyDatToRaw(stockDsp, patchId, target) {
  let out = new Uint8Array(stockDsp);
  if (Number.isInteger(target.result_size) && target.result_size > 0) {
    if (target.result_size !== out.length) {
      const resized = new Uint8Array(target.result_size);
      resized.set(out.subarray(0, Math.min(out.length, target.result_size)));
      out = resized;
    }
  }
  const touchedRaw = new Uint8Array(out.length);
  if (!Array.isArray(target.regions)) {
    throw new Error(`${patchId} (dsp): missing "regions" array`);
  }
  for (let rIdx = 0; rIdx < target.regions.length; rIdx++) {
    const reg = target.regions[rIdx];
    const where = `${patchId}:dsp.regions[${rIdx}]`;
    const off = parseOffset(reg.offset, `${where}.offset`);
    const rawHex = reg.hex !== undefined ? reg.hex : reg.data;
    const data = parseHexBytes(rawHex, `${where}.hex`);
    if (off + data.length > out.length) {
      throw new Error(
        `${where}: write [0x${off.toString(16)}, +${data.length}) exceeds DSP image size ${out.length}`
      );
    }
    if (typeof reg.expect === "string" && reg.expect.trim().length > 0) {
      const exp = parseHexBytes(reg.expect, `${where}.expect`);
      if (exp.length !== data.length) {
        throw new Error(`${where}: expect length (${exp.length}) != data length (${data.length})`);
      }
      if (off + exp.length > stockDsp.length) {
        throw new Error(`${where}: expect extends past stock DSP length ${stockDsp.length}`);
      }
      for (let i = 0; i < exp.length; i++) {
        if (stockDsp[off + i] !== exp[i]) {
          throw new Error(
            `${where}: expect mismatch at 0x${(off + i).toString(16)} (expected 0x${exp[i].toString(16).padStart(2, "0")}, got 0x${stockDsp[off + i].toString(16).padStart(2, "0")})`
          );
        }
      }
    }
    for (let i = 0; i < data.length; i++) {
      if (touchedRaw[off + i] !== 0) {
        throw new Error(
          `${where}: byte collision at 0x${(off + i).toString(16)} with earlier region in ${patchId}`
        );
      }
      touchedRaw[off + i] = 1;
    }
    out.set(data, off);
  }
  return { bytes: out, touchedRaw };
}

async function applyLegacyRawDspPatchStack(stockDsp, baseSha256, dspEntries) {
  let out = new Uint8Array(stockDsp);
  const touched = new Map();
  let maxTouchedAddr = -1;
  let declaredResultSize = null;
  let declaredResultOwner = "";
  const applied = [];

  for (const { patchId, patch, target } of dspEntries) {
    if (target.format === "dat" && Number.isInteger(target.result_size) && target.result_size > 0) {
      if (declaredResultSize !== null && target.result_size !== declaredResultSize) {
        throw new Error(
          `${patchId} (dsp): conflicting result_size ${target.result_size} (earlier patch ${declaredResultOwner} resized DSP to ${declaredResultSize})`
        );
      }
      if (target.result_size <= maxTouchedAddr) {
        throw new Error(
          `${patchId} (dsp): result_size ${target.result_size} would discard earlier write at 0x${maxTouchedAddr.toString(16)}`
        );
      }
      declaredResultSize = target.result_size;
      declaredResultOwner = patchId;
      if (target.result_size !== out.length) {
        const resized = new Uint8Array(target.result_size);
        resized.set(out.subarray(0, Math.min(out.length, target.result_size)));
        out = resized;
      }
    }
    if (!Array.isArray(target.regions)) {
      throw new Error(`${patchId} (dsp): missing "regions" array`);
    }
    for (let rIdx = 0; rIdx < target.regions.length; rIdx++) {
      const reg = target.regions[rIdx];
      const where = `${patchId}:dsp.regions[${rIdx}]`;
      const off = parseOffset(reg.offset, `${where}.offset`);
      const rawHex = reg.hex !== undefined ? reg.hex : reg.data;
      const data = parseHexBytes(rawHex, `${where}.hex`);
      if (off + data.length > out.length) {
        throw new Error(
          `${where}: write [0x${off.toString(16)}, +${data.length}) exceeds DSP image size ${out.length}`
        );
      }
      if (typeof reg.expect === "string" && reg.expect.trim().length > 0) {
        const exp = parseHexBytes(reg.expect, `${where}.expect`);
        if (exp.length !== data.length) {
          throw new Error(`${where}: expect length (${exp.length}) != data length (${data.length})`);
        }
        if (off + exp.length > stockDsp.length) {
          throw new Error(`${where}: expect extends past stock DSP length ${stockDsp.length}`);
        }
        for (let i = 0; i < exp.length; i++) {
          if (stockDsp[off + i] !== exp[i]) {
            throw new Error(
              `${where}: expect mismatch at 0x${(off + i).toString(16)} (expected 0x${exp[i].toString(16).padStart(2, "0")}, got 0x${stockDsp[off + i].toString(16).padStart(2, "0")})`
            );
          }
        }
      }
      for (let i = 0; i < data.length; i++) {
        const addr = off + i;
        const prevOwner = touched.get(addr);
        if (prevOwner !== undefined) {
          throw new Error(
            `${where}: byte collision at 0x${addr.toString(16)} with earlier patch ${prevOwner}`
          );
        }
        touched.set(addr, patchId);
        if (addr > maxTouchedAddr) maxTouchedAddr = addr;
        out[addr] = data[i];
      }
    }
    applied.push({
      id: patchId,
      name: String(patch.name || patchId),
      version: String(patch.version || ""),
      resultSha256Expected:
        typeof target.result_sha256 === "string" ? target.result_sha256.toLowerCase() : "",
    });
  }

  const resultSha256 = await sha256Hex(out);
  if (applied.length === 1 && applied[0].resultSha256Expected) {
    if (applied[0].resultSha256Expected !== resultSha256) {
      throw new Error(
        `${applied[0].id} (dsp): post-patch SHA-256 mismatch (expected ${applied[0].resultSha256Expected.slice(0, 12)}…, got ${resultSha256.slice(0, 12)}…)`
      );
    }
  }
  return {
    dspBytes: out,
    baseSha256,
    sha256: resultSha256,
    modified: applied.length > 0 && resultSha256 !== baseSha256,
    appliedPatches: applied.map(({ id, name, version }) => ({ id, name, version })),
  };
}

/**
 * Apply DSP `format: "dat-l2"` and/or legacy `format: "dat"` targets from one
 * or more 891flash `.patch.json` objects onto a pristine stock DSP `.dat`
 * image. For valid TI boot tables, lifts legacy `"dat"` patches into C674x L2
 * space alongside `"dat-l2"` patches, detects L2 hook and section overlaps,
 * enforces the 192 KiB (3-sector) flash ceiling, and re-serializes with a fresh
 * 12-byte `[length, checksum, entry]` header and round-trip validation.
 */
export async function applyDspPatchStack(stockDsp, patchObjects) {
  if (!(stockDsp instanceof Uint8Array) || stockDsp.length === 0) {
    throw new Error("applyDspPatchStack: stockDsp must be a non-empty Uint8Array");
  }
  patchObjects = validatePatchStackMetadata(patchObjects);

  const baseSha256 = await sha256Hex(stockDsp);
  const dspEntries = [];
  for (let pIdx = 0; pIdx < patchObjects.length; pIdx++) {
    const patch = patchObjects[pIdx];
    if (!patch || typeof patch !== "object" || !patch.targets || typeof patch.targets !== "object") {
      throw new Error(`patch[${pIdx}]: missing "targets" object`);
    }
    const patchId = String(patch.id || patch.name || `patch-${pIdx + 1}`);
    const target = Object.entries(patch.targets).find(([key]) => key.toLowerCase() === "dsp")?.[1];
    if (!target) continue;
    if (typeof target.base_size === "number" && target.base_size !== stockDsp.length) {
      throw new Error(
        `${patchId} (dsp): base_size mismatch (patch expects ${target.base_size}, got ${stockDsp.length})`
      );
    }
    if (typeof target.base_sha256 === "string" && target.base_sha256.length > 0) {
      if (target.base_sha256.toLowerCase() !== baseSha256) {
        throw new Error(
          `${patchId} (dsp): base_sha256 mismatch (expected ${target.base_sha256.slice(0, 12)}…, got ${baseSha256.slice(0, 12)}…)`
        );
      }
    }
    dspEntries.push({ patchId, patch, target });
  }

  if (dspEntries.length === 0) {
    return {
      dspBytes: new Uint8Array(stockDsp),
      baseSha256,
      sha256: baseSha256,
      modified: false,
      appliedPatches: [],
    };
  }

  const hasDatL2 = dspEntries.some(({ target }) => target.format === "dat-l2");
  if (!hasDatL2) {
    return applyLegacyRawDspPatchStack(stockDsp, baseSha256, dspEntries);
  }
  const stockTable = parseDspBootTable(stockDsp);

  // Mutable copy of stock sections + pristine L2 reference map
  const stockSections = stockTable.sections.map((sec) => ({
    address: sec.address,
    end: sec.end,
    data: new Uint8Array(sec.data),
  }));
  const stockL2 = new Uint8Array(DSP_L2_SIZE);
  const stockLoaded = new Uint8Array(DSP_L2_SIZE);
  const stockSectionIdx = new Int32Array(DSP_L2_SIZE).fill(-1);
  for (let sIdx = 0; sIdx < stockSections.length; sIdx++) {
    const sec = stockSections[sIdx];
    const baseOff = sec.address - DSP_L2_BASE;
    stockL2.set(sec.data, baseOff);
    stockLoaded.fill(1, baseOff, baseOff + sec.data.length);
    stockSectionIdx.fill(sIdx, baseOff, baseOff + sec.data.length);
  }

  const l2Touched = new Map(); // L2 VA -> owner patchId
  const newSections = [];
  const trimmedSpans = [];
  let entryPoint = stockTable.entryPoint;
  let entryOwner = null;
  const applied = [];

  const claimL2Byte = (va, patchId, where) => {
    const prevOwner = l2Touched.get(va);
    if (prevOwner !== undefined) {
      throw new Error(
        `${where}: L2 byte collision at 0x${va.toString(16)} with earlier patch ${prevOwner}`
      );
    }
    l2Touched.set(va, patchId);
  };

  const writeStockL2Byte = (va, byteVal, patchId, where) => {
    if (va < DSP_L2_WRITE_MIN || va >= DSP_L2_END) {
      throw new Error(
        `${where}: L2 address 0x${va.toString(16)} lies outside writable C674x L2 RAM (0x${DSP_L2_WRITE_MIN.toString(16)}..0x${DSP_L2_END.toString(16)}; l2_unloaded_low is reserved)`
      );
    }
    const off = va - DSP_L2_BASE;
    if (off < 0 || off >= DSP_L2_SIZE || stockLoaded[off] === 0) {
      throw new Error(
        `${where}: L2 address 0x${va.toString(16)} does not fall inside any loaded stock section`
      );
    }
    claimL2Byte(va, patchId, where);
    const sec = stockSections[stockSectionIdx[off]];
    sec.data[va - sec.address] = byteVal;
  };

  const addNewL2Section = (address, data, patchId, where) => {
    if (data.length === 0 || (address & 3) !== 0 || (data.length & 3) !== 0) {
      throw new Error(
        `${where}: section at 0x${address.toString(16)} (size ${data.length}) must be non-empty and 4-byte aligned`
      );
    }
    if (address < DSP_L2_WRITE_MIN || address + data.length > DSP_L2_END) {
      throw new Error(
        `${where}: section [0x${address.toString(16)}, 0x${(address + data.length).toString(16)}) lies outside writable C674x L2 RAM (0x${DSP_L2_WRITE_MIN.toString(16)}..0x${DSP_L2_END.toString(16)}; l2_unloaded_low is reserved)`
      );
    }
    for (let i = 0; i < data.length; i++) {
      const va = address + i;
      const off = va - DSP_L2_BASE;
      if (stockLoaded[off] !== 0) {
        throw new Error(
          `${where}: new section overlaps loaded stock L2 section at 0x${va.toString(16)}`
        );
      }
      claimL2Byte(va, patchId, where);
    }
    newSections.push({ address, end: address + data.length, data: new Uint8Array(data) });
  };

  for (const { patchId, patch, target } of dspEntries) {
    const fmt = target.format ?? "dat";
    if (fmt === "dat-l2") {
      if (target.entry_point !== undefined) {
        const nextEntry = parseOffset(target.entry_point, `${patchId}:dsp.entry_point`);
        if (nextEntry !== stockTable.entryPoint) {
          throw new Error(
            `${patchId} (dsp): dat-l2 patches may not mutate entry_point (got 0x${nextEntry.toString(16)}, stock is 0x${stockTable.entryPoint.toString(16)})`
          );
        }
      }
      const hasSections = Array.isArray(target.sections);
      const hasRegions = Array.isArray(target.regions);
      const hasTrims = Array.isArray(target.trim_sections);
      if (!hasSections && !hasRegions && !hasTrims) {
        throw new Error(`${patchId} (dsp): dat-l2 target requires "sections", "regions", or "trim_sections" array`);
      }
      if (target.sections !== undefined && !hasSections) {
        throw new Error(`${patchId} (dsp): "sections" must be an array`);
      }
      if (target.regions !== undefined && !hasRegions) {
        throw new Error(`${patchId} (dsp): "regions" must be an array`);
      }
      if (target.trim_sections !== undefined && !hasTrims) {
        throw new Error(`${patchId} (dsp): "trim_sections" must be an array`);
      }

      for (let tIdx = 0; tIdx < (target.trim_sections ?? []).length; tIdx++) {
        const trim = target.trim_sections[tIdx];
        const where = `${patchId}:dsp.trim_sections[${tIdx}]`;
        if (!trim || typeof trim !== "object" || Array.isArray(trim)) {
          throw new Error(`${where}: expected object with "address" and "size"`);
        }
        const addr = parseOffset(trim.address, `${where}.address`);
        const size = trim.size;
        if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || (addr & 3) !== 0 || (size & 3) !== 0) {
          throw new Error(`${where}: address and size must be positive 4-byte aligned integers`);
        }
        const end = addr + size;
        if (addr < DSP_L2_WRITE_MIN || end > DSP_L2_END) {
          throw new Error(`${where}: span [0x${addr.toString(16)}, 0x${end.toString(16)}) lies outside writable C674x L2 RAM`);
        }
        if (addr <= stockTable.entryPoint && stockTable.entryPoint < end) {
          throw new Error(`${where}: trimmed span covers entry_point 0x${stockTable.entryPoint.toString(16)}`);
        }
        const owning = stockSections.find((sec) => sec.address <= addr && end <= sec.end);
        if (!owning) {
          throw new Error(`${where}: span [0x${addr.toString(16)}, 0x${end.toString(16)}) does not lie inside a single stock DSP section`);
        }
        for (const prev of trimmedSpans) {
          if (addr < prev.end && prev.address < end) {
            throw new Error(
              `${where}: trimmed span overlaps [0x${prev.address.toString(16)}, 0x${prev.end.toString(16)}) (${prev.owner})`
            );
          }
        }
        trimmedSpans.push({ address: addr, size, end, owner: patchId });
      }

      for (let sIdx = 0; sIdx < (target.sections ?? []).length; sIdx++) {
        const sec = target.sections[sIdx];
        const where = `${patchId}:dsp.sections[${sIdx}]`;
        if (!sec || typeof sec !== "object" || Array.isArray(sec)) {
          throw new Error(`${where}: expected object with "address" and "hex"`);
        }
        const addr = parseOffset(sec.address, `${where}.address`);
        const data = parseHexBytes(sec.hex, `${where}.hex`);
        addNewL2Section(addr, data, patchId, where);
      }

      for (let rIdx = 0; rIdx < (target.regions ?? []).length; rIdx++) {
        const reg = target.regions[rIdx];
        const where = `${patchId}:dsp.regions[${rIdx}]`;
        if (!reg || typeof reg !== "object" || Array.isArray(reg)) {
          throw new Error(`${where}: expected object with "offset" and "hex"`);
        }
        const addr = parseOffset(reg.offset, `${where}.offset`);
        const data = parseHexBytes(reg.hex, `${where}.hex`);
        if (addr < DSP_L2_WRITE_MIN || addr + data.length > DSP_L2_END) {
          throw new Error(
            `${where}: L2 write [0x${addr.toString(16)}, +${data.length}) lies outside writable C674x L2 RAM (0x${DSP_L2_WRITE_MIN.toString(16)}..0x${DSP_L2_END.toString(16)}; l2_unloaded_low is reserved)`
          );
        }
        if (typeof reg.expect === "string" && reg.expect.trim().length > 0) {
          const exp = parseHexBytes(reg.expect, `${where}.expect`);
          if (exp.length !== data.length) {
            throw new Error(`${where}: expect length (${exp.length}) != data length (${data.length})`);
          }
          for (let i = 0; i < exp.length; i++) {
            const va = addr + i;
            const off = va - DSP_L2_BASE;
            if (stockLoaded[off] === 0) {
              throw new Error(`${where}: expect at unloaded L2 address 0x${va.toString(16)}`);
            }
            if (stockL2[off] !== exp[i]) {
              throw new Error(
                `${where}: expect mismatch at 0x${va.toString(16)} (expected 0x${exp[i].toString(16).padStart(2, "0")}, got 0x${stockL2[off].toString(16).padStart(2, "0")})`
              );
            }
          }
        }
        for (let i = 0; i < data.length; i++) {
          writeStockL2Byte(addr + i, data[i], patchId, where);
        }
      }
    } else {
      // Transparently lift unmodified legacy format:"dat" patch into L2 space
      const { bytes: liftedRaw, touchedRaw } = applySingleLegacyDatToRaw(stockDsp, patchId, target);
      const liftedTable = parseDspBootTable(liftedRaw);
      if (liftedTable.entryPoint !== stockTable.entryPoint) {
        if (entryOwner !== null && entryPoint !== liftedTable.entryPoint) {
          throw new Error(
            `${patchId} (dsp): conflicting entry_point 0x${liftedTable.entryPoint.toString(16)} (earlier patch ${entryOwner} set 0x${entryPoint.toString(16)})`
          );
        }
        entryPoint = liftedTable.entryPoint;
        entryOwner = patchId;
      }

      const liftedL2 = new Uint8Array(DSP_L2_SIZE);
      const liftedLoaded = new Uint8Array(DSP_L2_SIZE);
      const liftedTouched = new Uint8Array(DSP_L2_SIZE);
      for (const sec of liftedTable.sections) {
        const off = sec.address - DSP_L2_BASE;
        liftedL2.set(sec.data, off);
        liftedLoaded.fill(1, off, off + sec.data.length);
        // Map explicit legacy payload write spans into L2 (excluding boot-table metadata)
        for (let i = 0; i < sec.size; i++) {
          if (touchedRaw[sec.fileOffset + i] !== 0) {
            liftedTouched[off + i] = 1;
          }
        }
      }

      // 1. Lift in-place modifications and explicitly written spans inside stock-loaded sections
      for (const sec of stockTable.sections) {
        for (let i = 0; i < sec.size; i++) {
          const va = sec.address + i;
          const off = va - DSP_L2_BASE;
          if (liftedLoaded[off] === 0) {
            throw new Error(
              `${patchId} (dsp): legacy patch unloaded stock L2 address 0x${va.toString(16)}`
            );
          }
          if (liftedL2[off] !== stockL2[off] || liftedTouched[off] !== 0) {
            writeStockL2Byte(va, liftedL2[off], patchId, `${patchId}:dsp(lifted)`);
          }
        }
      }

      // 2. Lift newly added L2 sections (bytes loaded in liftedTable outside stockLoaded)
      for (let sIdx = 0; sIdx < liftedTable.sections.length; sIdx++) {
        const sec = liftedTable.sections[sIdx];
        let cursor = 0;
        while (cursor < sec.size) {
          while (cursor < sec.size && stockLoaded[sec.address - DSP_L2_BASE + cursor] !== 0) {
            cursor++;
          }
          if (cursor >= sec.size) break;
          const start = cursor;
          while (cursor < sec.size && stockLoaded[sec.address - DSP_L2_BASE + cursor] === 0) {
            cursor++;
          }
          addNewL2Section(
            sec.address + start,
            sec.data.subarray(start, cursor),
            patchId,
            `${patchId}:dsp(lifted-section[${sIdx}])`
          );
        }
      }
    }

    applied.push({
      id: patchId,
      name: String(patch.name || patchId),
      version: String(patch.version || ""),
      resultSha256Expected:
        typeof target.result_sha256 === "string" ? target.result_sha256.toLowerCase() : "",
    });
  }

  // Reject any overlap between trimmed stock spans and in-place edits from any patch.
  for (const trim of trimmedSpans) {
    for (let va = trim.address; va < trim.end; va++) {
      const editOwner = l2Touched.get(va);
      if (editOwner !== undefined) {
        throw new Error(
          `${trim.owner} (dsp): trim_sections [0x${trim.address.toString(16)}, 0x${trim.end.toString(16)}) overlaps edit at 0x${va.toString(16)} (${editOwner})`
        );
      }
    }
  }

  // Subtract trimmed sub-spans from their owning stock sections before serializing.
  const finalStockSections = [];
  for (const sec of stockSections) {
    const secTrims = trimmedSpans
      .filter((t) => t.address >= sec.address && t.end <= sec.end)
      .sort((a, b) => a.address - b.address);
    if (secTrims.length === 0) {
      finalStockSections.push(sec);
      continue;
    }
    let cursor = sec.address;
    for (const t of secTrims) {
      if (t.address > cursor) {
        finalStockSections.push({
          address: cursor,
          end: t.address,
          data: sec.data.subarray(cursor - sec.address, t.address - sec.address),
        });
      }
      cursor = t.end;
    }
    if (cursor < sec.end) {
      finalStockSections.push({
        address: cursor,
        end: sec.end,
        data: sec.data.subarray(cursor - sec.address),
      });
    }
  }

  const out = serializeDspBootTable(entryPoint, [...finalStockSections, ...newSections]);
  const resultSha256 = await sha256Hex(out);
  if (applied.length === 1 && applied[0].resultSha256Expected) {
    if (applied[0].resultSha256Expected !== resultSha256) {
      throw new Error(
        `${applied[0].id} (dsp): post-patch SHA-256 mismatch (expected ${applied[0].resultSha256Expected.slice(0, 12)}…, got ${resultSha256.slice(0, 12)}…)`
      );
    }
  }

  return {
    dspBytes: out,
    baseSha256,
    sha256: resultSha256,
    modified: applied.length > 0 && resultSha256 !== baseSha256,
    appliedPatches: applied.map(({ id, name, version }) => ({ id, name, version })),
  };
}

// Match the applier's case-insensitive board names, including uploaded JSON.
export function patchTargetsBoard(patch, board) {
  return Object.entries(patch?.targets ?? {}).some(([key, target]) =>
    key.toLowerCase() === board && (board !== "main" || target?.regions?.length !== 0)
  );
}

// Pin the entire bundled document, not just the slot offsets. A plausible slot
// table without the three working hooks is not a build-version template.
const BUILD_VERSION_SHA256 = "0d14c9f806d46c51b5d40edf3fdb2d8364d41dbca2da983a8c9cfda589f4b912";

const PANEL_RELAY_SHA256 = "b9612d3b629cb39d1bbbfa50f563351b2be7550e0ea6e61774e485d2a3885ea8";
const PANEL_RELAY_SOURCE = "https://github.com/rwjblue/ft-891-patches/tree/6181e39bb35fe8e1921e1c1263e499fb6c731498/patches/panel-relay";

const automaticPins = new Map([["build-version", BUILD_VERSION_SHA256], ["panel-relay", PANEL_RELAY_SHA256]]);

export function automaticMainPatchUrl(id) {
  const pin = automaticPins.get(id);
  if (!pin) throw new Error(`Unknown automatic MAIN patch: ${id}`);
  return `./patches/${id}.patch.json?sha256=${pin}`;
}

export function isAutomaticMainPatch(id) {
  const key = idKey(String(id)).toLowerCase();
  return automaticPins.has(key) || GRID_PROVIDERS.some(p => p.id === key);
}

function verifiedFirmwareBuildCode(build, patches, distributionSnapshot) {
  if (!build?.code || !build.date) throw new Error("Patched firmware requires a build code and date");
  const { date, modIds, commit } = build;
  // The caller supplies pinned catalog files first, then the actual uploads.
  // Shared providers and automatic patches never contribute to the custom flag.
  const custom = patches.length > modIds.length;
  const expected = encodeFirmwareBuildCode({ date, modIds, custom, commit, distributionSnapshot });
  if (build.code !== expected.code || build.extendedCode !== expected.extendedCode || build.custom !== custom ||
      build.distribution?.revision !== expected.distribution.revision ||
      build.distribution?.snapshotSha256 !== expected.distribution.snapshotSha256 ||
      expected.modIds.some((id, i) => id !== modIds[i] || id !== patches[i]?.id)) {
    throw new Error("Firmware build code does not match the selected patches or current distribution");
  }
  return { ...expected, commit };
}

async function verifiedBuildTemplate(templateBytes) {
  if (!(templateBytes instanceof Uint8Array) || await sha256Hex(templateBytes) !== BUILD_VERSION_SHA256) {
    throw new PatchIntegrityError("Missing or invalid build-version template: SHA-256 mismatch");
  }
  return JSON.parse(new TextDecoder().decode(templateBytes));
}

/**
 * Prepare verified per-board flashing images (MAIN, PANEL, and/or DSP)
 * with exact base and final SHA-256 digests ready for 891flash's prepareImage().
 * Boards not targeted by the patch stack may be omitted (e.g. single-board stock
 * reinstall or single-board patch), while missing a board targeted by a patch throws.
 * A coded build requires buildVersion and the current distributionSnapshot.
 * MAIN patches also require the original templateBytes and pinned relayBytes;
 * neither automatic patch is a user selection.
 */
export async function prepareFlashingImages(
  { stockMain = null, stockPanel = null, stockDsp = null },
  patchObjects = [],
  { buildVersion = null, distributionSnapshot = null, relayBytes = null } = {}
) {
  // Keep target detection, validation and slot filling on the same snapshot
  // across async hashing, even if the caller has moved on to another stack.
  const selected = structuredClone(patchObjects);
  buildVersion = structuredClone(buildVersion);
  relayBytes = relayBytes instanceof Uint8Array ? new Uint8Array(relayBytes) : null;
  for (const [i, patch] of selected.entries()) {
    if (!patch.targets) {
      throw new Error(`${patch.id || `patch-${i + 1}`}: missing or empty "targets" object`);
    }
    for (const id of [patch.id, patch.name]) {
      if (isAutomaticMainPatch(id)) throw new Error(`${id} is reserved for automatic MAIN preparation`);
    }
  }

  const checkedBuild = selected.length && (buildVersion || distributionSnapshot)
    ? verifiedFirmwareBuildCode(buildVersion, selected, distributionSnapshot) : null;

  // Resolve pinned internal shared providers (GRID_PROVIDERS) for catalog
  // selections and uploaded custom patches alike. Custom files still cannot
  // impersonate providers, bypass SHA-256 pinning, or turn an unselected
  // catalog mod into a hidden selection or build-code change.
  const shared = await sharedProvidersFor(selected);
  const validatedPatches = validatePatchStackMetadata([...shared, ...selected]);
  const patchIdsFor = board => validatedPatches
    .filter(p => patchTargetsBoard(p, board))
    .map(p => String(p.id || p.name || `${board}-patch`));
  const mainPatches = patchIdsFor("main");
  const panelPatches = patchIdsFor("panel");
  const dspPatches = patchIdsFor("dsp");

  if (mainPatches.length > 0 && !stockMain) {
    throw new Error(
      `MAIN stock image (AH065_M_V0110) is required for patches targeting MAIN: ${mainPatches.join(", ")}`
    );
  }
  if (panelPatches.length > 0 && !stockPanel) {
    throw new Error(
      `PANEL stock image (AH065_P_V0101) is required for patches targeting PANEL: ${panelPatches.join(", ")}`
    );
  }
  if (dspPatches.length > 0 && !stockDsp) {
    throw new Error(
      `DSP stock image (AH065_V0205.dat) is required for patches targeting DSP: ${dspPatches.join(", ")}`
    );
  }

  // Validate the recipe first, then stack both automatic components normally
  // so base fingerprints, allocations, conflicts and byte collisions all apply.
  let template = null;
  let panelRelay = null;
  if (mainPatches.length) {
    if (!checkedBuild) throw new Error("Patched MAIN requires a build code and date");
    template = await verifiedBuildTemplate(buildVersion?.templateBytes);
    if (!relayBytes || await sha256Hex(relayBytes) !== PANEL_RELAY_SHA256) {
      throw new PatchIntegrityError("Patched MAIN requires the verified panel-relay patch (missing or SHA-256 mismatch)");
    }
    const relay = JSON.parse(new TextDecoder().decode(relayBytes));
    validatedPatches.push(template, relay);
    mainPatches.push(template.id, relay.id);
    panelRelay = { version: relay.version, patchSha256: PANEL_RELAY_SHA256, source: PANEL_RELAY_SOURCE, status: "cpu" };
  }

  const boards = { main: null, panel: null, dsp: null };
  let appliedPatches = [];

  if (stockMain || stockPanel) {
    const dummyMain = stockMain || new Uint8Array(FLASH_SIZE).fill(0xff);
    const dummyPanel = stockPanel || new Uint8Array(FLASH_SIZE).fill(0xff);
    const stacked = await applyPatchJsonStack(dummyMain, dummyPanel, validatedPatches);
    appliedPatches = stacked.appliedPatches;

    if (stockMain) {
      let embeddedBuildVersion = null;
      if (template) {
        embeddedBuildVersion = {
          ...spliceBuildVersionSlots(stacked.mainBytes, checkedBuild),
          templateVersion: template.version,
          templateSha256: BUILD_VERSION_SHA256,
        };
      }
      const [baseSha256, sha256] = await Promise.all([
        sha256Hex(stockMain),
        sha256Hex(stacked.mainBytes),
      ]);
      boards.main = {
        bytes: stacked.mainBytes,
        baseSha256,
        sha256,
        modified: sha256 !== baseSha256,
        appliedPatches: mainPatches,
        embeddedBuildVersion,
        panelRelay,
      };
    }
    if (stockPanel) {
      const [baseSha256, sha256] = await Promise.all([
        sha256Hex(stockPanel),
        sha256Hex(stacked.panelBytes),
      ]);
      boards.panel = {
        bytes: stacked.panelBytes,
        baseSha256,
        sha256,
        modified: sha256 !== baseSha256,
        appliedPatches: panelPatches,
      };
    }
  }

  if (stockDsp) {
    const dspRes = await applyDspPatchStack(stockDsp, validatedPatches);
    boards.dsp = {
      bytes: dspRes.dspBytes,
      baseSha256: dspRes.baseSha256,
      sha256: dspRes.sha256,
      modified: dspRes.modified,
      appliedPatches: dspRes.appliedPatches.map((p) => p.id),
    };
    if (appliedPatches.length === 0) {
      appliedPatches = dspRes.appliedPatches;
    }
  }

  return {
    boards,
    appliedPatches,
  };
}
