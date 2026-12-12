/**
 * Client-side Yaesu FT-891 .ZIP and .SFL decoder.
 * Runs 100% locally in browser memory or Node.js — zero uploads, zero external deps.
 *
 * SFL container format & 43-byte additive stream cipher documented in:
 * - fventuri/ft891-internals (MIT)
 * - fventuri/891flash (MIT)
 */

import { FLASH_SIZE, STOCK_FINGERPRINTS, sha256Hex } from "./patcher.js";

const SFL_CIPHER_TABLE = new Uint8Array([
  0x1e, 0x27, 0x1b, 0x12, 0x11, 0x16, 0x19, 0x17,
  0x24, 0x25, 0x29, 0x1c, 0x0d, 0x0b, 0x06, 0x04,
  0x03, 0x01, 0x02, 0x05, 0x07, 0x0c, 0x0e, 0x0f,
  0x18, 0x1d, 0x20, 0x22, 0x2a, 0x2b, 0x08, 0x09,
  0x0a, 0x10, 0x13, 0x14, 0x15, 0x1a, 0x1f, 0x21,
  0x28, 0x23, 0x26,
]);

function parseHexByte(str, pos) {
  const hi = parseHexNibble(str.charCodeAt(pos));
  const lo = parseHexNibble(str.charCodeAt(pos + 1));
  if (hi < 0 || lo < 0) return -1;
  return (hi << 4) | lo;
}

function parseHexNibble(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

function parseSrec(rec) {
  if (rec.length < 4 || rec.charCodeAt(0) !== 83) {
    throw new Error("Invalid S-record header");
  }
  const rtype = rec.charAt(1);
  const count = parseHexByte(rec, 2);
  if (count < 2 || rec.length < 4 + count * 2) {
    throw new Error(`Truncated S${rtype} record`);
  }

  let sum = count;
  for (let i = 0; i < count; i++) {
    const b = parseHexByte(rec, 4 + i * 2);
    if (b < 0) throw new Error(`Invalid hex in S${rtype} record`);
    sum = (sum + b) & 0xff;
  }
  if (sum !== 0xff) {
    throw new Error(`Bad checksum in S${rtype} record`);
  }

  if (rtype === "0") return { kind: "skip" };
  if (rtype === "7" || rtype === "8" || rtype === "9") return { kind: "end" };

  let addrBytes = 0;
  if (rtype === "1") addrBytes = 2;
  else if (rtype === "2") addrBytes = 3;
  else if (rtype === "3") addrBytes = 4;
  else return { kind: "skip" };

  const dataLen = count - addrBytes - 1;
  if (dataLen < 0) throw new Error(`Invalid S${rtype} byte count`);

  let addr = 0;
  for (let i = 0; i < addrBytes; i++) {
    addr = (addr * 256) + parseHexByte(rec, 4 + i * 2);
  }
  const data = new Uint8Array(dataLen);
  const dataStart = 4 + addrBytes * 2;
  for (let i = 0; i < dataLen; i++) {
    data[i] = parseHexByte(rec, dataStart + i * 2);
  }
  return { kind: "data", addr, data };
}

/**
 * Decode a Yaesu FT-891 `.SFL` file into a raw 393,216-byte (0x60000) flash image.
 */
export function decodeSfl(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const image = new Uint8Array(FLASH_SIZE);
  image.fill(0xff);

  let pos = 0;
  let ctr = 0;
  let vsSeen = false;
  let dataRecords = 0;

  while (pos < bytes.length) {
    let end = pos;
    while (end < bytes.length && bytes[end] !== 0x0a) end++;
    let lineEnd = end;
    if (lineEnd > pos && bytes[lineEnd - 1] === 0x0d) lineEnd--;
    const lineLen = lineEnd - pos;
    pos = end < bytes.length ? end + 1 : bytes.length;

    if (lineLen === 0 || bytes[lineEnd - lineLen] === 0x3b) continue; // empty or ';' comment

    const start = lineEnd - lineLen;
    let prefix = "";
    let encStart = start;
    if (lineLen >= 2 && bytes[start] === 0x56 && bytes[start + 1] === 0x53) {
      // "VS" record opens the S-record stream as S0
      vsSeen = true;
      prefix = "S0";
      encStart = start + 2;
    } else if (!vsSeen) {
      continue;
    }

    const encLen = lineEnd - encStart;
    let decoded = prefix;
    for (let i = 0; i < encLen; i++) {
      const plain = (bytes[encStart + i] - SFL_CIPHER_TABLE[ctr]) & 0xff;
      ctr = (ctr + 1) % SFL_CIPHER_TABLE.length;
      decoded += String.fromCharCode(plain);
    }

    const parsed = parseSrec(decoded);
    if (parsed.kind === "end") {
      if (dataRecords === 0) {
        throw new Error("SFL ended before any firmware data records");
      }
      return image;
    }
    if (parsed.kind === "data") {
      dataRecords++;
      const { addr, data } = parsed;
      if (addr >= FLASH_SIZE || data.length > FLASH_SIZE - addr) {
        throw new Error(`S-record outside flash at 0x${addr.toString(16)}`);
      }
      image.set(data, addr);
    }
  }

  if (!vsSeen) {
    throw new Error("No VS record found — not a valid Yaesu .SFL file");
  }
  if (dataRecords === 0) {
    throw new Error("SFL contained no firmware data records");
  }
  return image;
}

/**
 * Detect whether a file buffer is a raw 393,216-byte `.bin` or a Yaesu `.SFL` wrapper,
 * returning the decoded 393,216-byte flash image.
 */
export function decodeFirmwareFile(rawBytes, filename = "") {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  const lower = String(filename).toLowerCase();
  if (bytes.length === FLASH_SIZE && !lower.endsWith(".sfl")) {
    return { bytes: new Uint8Array(bytes), format: "bin" };
  }
  // Check for ZIP magic before trying SFL so users get a clear hint
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    throw new Error("This looks like a .ZIP archive — drop it into the Yaesu .ZIP dropzone instead.");
  }
  return { bytes: decodeSfl(bytes), format: "sfl" };
}

async function inflateRaw(compressed) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("This browser does not support DecompressionStream('deflate-raw'). Please use a modern browser or load individual .SFL/.bin files.");
  }
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/**
 * Parse a standard ZIP archive and extract all non-directory entries into a Map<name, Uint8Array>.
 * Supports Stored (method 0) and Deflate (method 8).
 */
export async function extractZipEntries(zipBytes) {
  const bytes = zipBytes instanceof Uint8Array ? zipBytes : new Uint8Array(zipBytes);
  if (bytes.length < 22) {
    throw new Error("File is too small to be a valid ZIP archive");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Locate End of Central Directory (0x06054b50) from EOF
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let p = bytes.length - 22; p >= minPos; p--) {
    if (view.getUint32(p, true) === 0x06054b50) {
      const commentLen = view.getUint16(p + 20, true);
      if (p + 22 + commentLen === bytes.length) {
        eocdPos = p;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new Error("Not a valid ZIP archive (End of Central Directory not found)");
  }

  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (cdOffset + cdSize > eocdPos) {
    throw new Error("Corrupt ZIP central directory bounds");
  }

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries = new Map();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > cdOffset + cdSize || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error("Corrupt ZIP central directory entry");
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOff = view.getUint32(pos + 42, true);

    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if ((flags & 1) !== 0) {
      throw new Error(`ZIP entry ${name} is encrypted`);
    }
    if (localOff + 30 > bytes.length || view.getUint32(localOff, true) !== 0x04034b50) {
      throw new Error(`Corrupt local header for ZIP entry ${name}`);
    }
    const localNameLen = view.getUint16(localOff + 26, true);
    const localExtraLen = view.getUint16(localOff + 28, true);
    const dataStart = localOff + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.length) {
      throw new Error(`ZIP entry ${name} exceeds archive bounds`);
    }
    const compSlice = bytes.subarray(dataStart, dataStart + compSize);

    // Only inflate firmware members we care about (or small entries); skip large unrelated PDFs/EXEs
    const baseName = name.split("/").pop().toLowerCase();
    const isFirmwareCandidate =
      baseName.endsWith(".sfl") || baseName.endsWith(".bin") || baseName.endsWith(".dat");
    if (!isFirmwareCandidate) continue;

    let out;
    if (method === 0) {
      out = new Uint8Array(compSlice);
    } else if (method === 8) {
      out = await inflateRaw(compSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    if (out.length !== uncompSize) {
      throw new Error(`ZIP size mismatch for ${name}: expected ${uncompSize}, got ${out.length}`);
    }
    entries.set(name, out);
  }

  return entries;
}

/**
 * Extract and decode MAIN (01-10) and PANEL (01-01) from Yaesu's official
 * `FT-891_Firmware_Update_2022_12.zip` (or any ZIP containing the two `.SFL`/`.bin` images).
 */
export async function extractYaesuFirmwareZip(zipBytes) {
  const entries = await extractZipEntries(zipBytes);
  let mainBytes = null;
  let mainName = null;
  let panelBytes = null;
  let panelName = null;
  let dspBytes = null;
  let dspName = null;
  let dspVerified = false;

  for (const [entryPath, raw] of entries.entries()) {
    const base = entryPath.split("/").pop();
    const lower = base.toLowerCase();
    if (lower.endsWith(".dat")) {
      const hash = await sha256Hex(raw);
      const isStockDsp =
        raw.length === STOCK_FINGERPRINTS.dsp.size && hash === STOCK_FINGERPRINTS.dsp.sha256;
      if (isStockDsp) {
        dspBytes = raw;
        dspName = base;
        dspVerified = true;
      } else if (!dspVerified && (lower.includes("v0205") || !dspName)) {
        dspBytes = raw;
        dspName = base;
      }
      continue;
    }
    if (!lower.endsWith(".sfl") && !lower.endsWith(".bin")) continue;

    let decoded;
    try {
      decoded = decodeFirmwareFile(raw, base).bytes;
    } catch {
      continue;
    }
    const hash = await sha256Hex(decoded);
    if (hash === STOCK_FINGERPRINTS.main.sha256) {
      mainBytes = decoded;
      mainName = base;
    } else if (hash === STOCK_FINGERPRINTS.panel.sha256) {
      panelBytes = decoded;
      panelName = base;
    }
  }

  if (!mainBytes || !panelBytes) {
    const missing = [];
    if (!mainBytes) missing.push("MAIN 01-10 (AH065_M_V0110.SFL)");
    if (!panelBytes) missing.push("PANEL 01-01 (AH065_P_V0101.SFL)");
    throw new Error(
      `Could not find verified ${missing.join(" and ")} inside this ZIP. ` +
        `Expected Yaesu's official December 2022 FT-891 firmware update archive.`
    );
  }

  return {
    mainBytes,
    panelBytes,
    mainName,
    panelName,
    hasDspDat: Boolean(dspName),
    dspBytes,
    dspName,
    dspVerified,
  };
}

// ── Zero-Dependency Client-Side ZIP Writer (PKZIP Store, UTF-8, CRC-32) ──────

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32Bytes(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeDosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = Math.floor(d.getUTCSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function sanitizeZipEntryName(rawName) {
  const normalized = String(rawName || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");
  if (!normalized || normalized.endsWith("/")) {
    throw new Error(`Invalid ZIP entry name "${rawName}"`);
  }
  const parts = normalized.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      throw new Error(`Unsafe ZIP entry path "${rawName}"`);
    }
  }
  return normalized;
}

/**
 * Create a standards-compliant PKZIP (Store / method 0, CRC-32, UTF-8) archive
 * completely locally with zero external dependencies.
 *
 * @param {Array<{ name: string, data: Uint8Array | string }>} entries
 * @param {{ date?: Date }} [options]
 * @returns {Uint8Array}
 */
export function createZipArchive(entries, { date = new Date() } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("createZipArchive: at least one entry is required");
  }
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = encodeDosDateTime(date);
  const seenNames = new Set();

  const prepared = entries.map((entry) => {
    const name = sanitizeZipEntryName(entry?.name);
    if (seenNames.has(name)) {
      throw new Error(`createZipArchive: duplicate entry "${name}"`);
    }
    seenNames.add(name);
    const nameBytes = encoder.encode(name);
    const dataBytes =
      entry.data instanceof Uint8Array
        ? entry.data
        : typeof entry.data === "string"
          ? encoder.encode(entry.data)
          : new Uint8Array(entry.data || 0);
    const crc = crc32Bytes(dataBytes);
    return { name, nameBytes, dataBytes, crc };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of prepared) {
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length;
    centralTotal += 46 + item.nameBytes.length;
  }
  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  let offset = 0;
  const offsets = [];
  for (const item of prepared) {
    offsets.push(offset);
    // Local file header
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true); // version needed (2.0)
    view.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
    view.setUint16(offset + 8, 0, true); // method 0 (store)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc, true);
    view.setUint32(offset + 18, item.dataBytes.length, true);
    view.setUint32(offset + 22, item.dataBytes.length, true);
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra len
    out.set(item.nameBytes, offset + 30);
    out.set(item.dataBytes, offset + 30 + item.nameBytes.length);
    offset += 30 + item.nameBytes.length + item.dataBytes.length;
  }

  const centralStart = offset;
  for (let i = 0; i < prepared.length; i++) {
    const item = prepared[i];
    // Central directory header
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 10, 0, true); // store
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc, true);
    view.setUint32(offset + 20, item.dataBytes.length, true);
    view.setUint32(offset + 24, item.dataBytes.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra len
    view.setUint16(offset + 32, 0, true); // comment len
    view.setUint16(offset + 34, 0, true); // disk start
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, offsets[i], true); // local header offset
    out.set(item.nameBytes, offset + 46);
    offset += 46 + item.nameBytes.length;
  }

  // End of central directory record
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true);
  view.setUint16(offset + 6, 0, true);
  view.setUint16(offset + 8, prepared.length, true);
  view.setUint16(offset + 10, prepared.length, true);
  view.setUint32(offset + 12, centralTotal, true);
  view.setUint32(offset + 16, centralStart, true);
  view.setUint16(offset + 20, 0, true);
  return out;
}
