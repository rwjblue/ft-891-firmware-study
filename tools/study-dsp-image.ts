import { createHash } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadStockProfile } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { privateOutputPath } from "./private-output.ts";

export const L2_RAM_BASE = 0x11800000;
export const L2_RAM_SIZE = 0x40000;
export const L2_RAM_END = L2_RAM_BASE + L2_RAM_SIZE;
const headerSize = 12;

export interface BootSection {
  readonly index: number;
  readonly fileOffset: number;
  readonly address: number;
  readonly size: number;
  readonly end: number;
  readonly data: Buffer;
}

export interface DspBootTable {
  readonly fileLength: number;
  readonly checksum: number;
  readonly entryPoint: number;
  readonly sections: readonly BootSection[];
  readonly loadedBytes: number;
}

const hex = (value: number, width = 0) => `0x${value.toString(16).padStart(width, "0")}`;
const decimal = (value: number) => value.toLocaleString("en-US");
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

export function parseBootTable(raw: Buffer): DspBootTable {
  if (raw.length < headerSize + 4) throw new Error("DSP boot table is truncated");
  const fileLength = raw.readUInt32LE(0);
  const checksum = raw.readUInt32LE(4);
  const entryPoint = raw.readUInt32LE(8);
  if (fileLength !== raw.length) throw new Error(`DSP header length ${fileLength} does not match file size ${raw.length}`);
  const actualChecksum = raw.subarray(8).reduce((sum, byte) => sum + byte, 0) >>> 0;
  if (actualChecksum !== checksum) {
    throw new Error(`DSP checksum mismatch: header ${hex(checksum, 8)}, computed ${hex(actualChecksum, 8)}`);
  }

  const sections: BootSection[] = [];
  let offset = headerSize;
  let terminated = false;
  while (offset + 4 <= raw.length) {
    const size = raw.readUInt32LE(offset);
    if (!size) {
      const trailing = raw.length - offset - 4;
      if (trailing) throw new Error(`unexpected ${trailing} trailing bytes after terminator`);
      terminated = true;
      break;
    }
    if (offset + 8 > raw.length) throw new Error(`truncated section header at offset ${hex(offset)}`);
    const index = sections.length;
    const address = raw.readUInt32LE(offset + 4);
    const end = address + size;
    const fileOffset = offset + 8;
    const payloadEnd = fileOffset + size;
    if (payloadEnd > raw.length) throw new Error(`section ${index} payload extends past end of file`);
    if (address < L2_RAM_BASE || end > L2_RAM_END) {
      throw new Error(`section ${index} at ${hex(address, 8)}..${hex(end, 8)} lies outside C674x L2 RAM`);
    }
    if (address % 4 || size % 4) {
      throw new Error(`section ${index} at ${hex(address, 8)} (size ${size}) is not 4-byte aligned`);
    }
    const overlap = sections.find(previous => address < previous.end && previous.address < end);
    if (overlap) throw new Error(`section ${index} overlaps ${hex(overlap.address, 8)}..${hex(overlap.end, 8)}`);
    sections.push({ index, fileOffset, address, size, end, data: Buffer.from(raw.subarray(fileOffset, payloadEnd)) });
    offset = payloadEnd;
  }
  if (!terminated) throw new Error("DSP boot table missing 0x00000000 terminator");
  if (!sections.length) throw new Error("DSP boot table contains no sections");
  if (!sections.some(({ address, end }) => address <= entryPoint && entryPoint < end)) {
    throw new Error(`entry point ${hex(entryPoint, 8)} does not fall inside any loaded section`);
  }
  return { fileLength, checksum, entryPoint, sections, loadedBytes: sections.reduce((sum, section) => sum + section.size, 0) };
}

export function decodeL2Image(raw: Buffer): { table: DspBootTable; image: Buffer } {
  const table = parseBootTable(raw);
  const image = Buffer.alloc(L2_RAM_SIZE);
  for (const section of table.sections) section.data.copy(image, section.address - L2_RAM_BASE);
  return { table, image };
}

/** Read at most one byte past the raw DSP pin, from the profile beside the code. */
export function readStockDspDat(path: string): Buffer {
  const { component } = loadStockProfile(resolve(import.meta.dirname, ".."));
  const dsp = Array.isArray(component) ? (component as unknown[]).find(entry =>
    entry && typeof entry === "object" && "board" in entry && entry.board === "DSP") : undefined;
  if (!dsp || typeof dsp !== "object" || !("bytes" in dsp) || !("sha256" in dsp)) {
    throw new Error("missing raw stock DSP fingerprint");
  }
  const { bytes: size, sha256: digest } = dsp;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 ||
      typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error("invalid raw stock DSP fingerprint");
  }

  const data = Buffer.alloc(size + 1);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let count = 0;
  try {
    const info = fstatSync(fd);
    if (info.isDirectory()) throw new Error(`[Errno 21] Is a directory: ${quoted(path)}`);
    if (!info.isFile()) throw new Error("expected a regular DSP .dat file");
    while (count < data.length) {
      const bytesRead = readSync(fd, data, count, data.length - count, null);
      if (!bytesRead) break;
      count += bytesRead;
    }
  } finally {
    closeSync(fd);
  }
  const raw = data.subarray(0, size);
  if (count !== size || sha256(raw) !== digest) {
    throw new Error("expected stock DSP .dat (size and SHA-256 must match data/stock-2022-12.toml)");
  }
  return raw;
}

export function formatSummary(table: DspBootTable, image: Buffer): string {
  const lines = [
    `DSP boot table: ${decimal(table.fileLength)} B, checksum=${hex(table.checksum, 8)}, entry=${hex(table.entryPoint, 8)}`,
    `Loaded sections: ${table.sections.length} (${decimal(table.loadedBytes)}/${decimal(L2_RAM_SIZE)} B of L2 RAM)`,
    `Decoded L2 RAM SHA-256: ${sha256(image)}`,
    "Idx  File Off   L2 Address  End         Size",
  ];
  for (const { index, fileOffset, address, end, size } of table.sections) {
    lines.push(`${String(index).padStart(3)}  ${hex(fileOffset, 6)}   ${hex(address, 8)}  ` +
      `${hex(end - 1, 8)}  ${String(size).padStart(6)} (${hex(size, 5)})`);
  }
  return lines.join("\n");
}

function writeDecodedImage(target: string, image: Buffer): void {
  const fd = openSync(target, "wx", 0o600);
  try {
    try {
      fchmodSync(fd, 0o600); // Enforce exactly 0600 even under a restrictive umask.
      writeFileSync(fd, image);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(target); // Only remove an output for which exclusive creation succeeded.
    throw error;
  }
}

/** Summary/decode action for the future dispatcher; no output before validation and delivery. */
export function summarizeStockDsp(dat: string, output?: string): string {
  const raw = readStockDspDat(dat);
  const target = output === undefined ? undefined : privateOutputPath(output);
  const { table, image } = decodeL2Image(raw);
  const summary = formatSummary(table, image);
  if (target === undefined) return summary;
  writeDecodedImage(target, image);
  return `${summary}\nWrote ${decimal(image.length)} B decoded L2 RAM image to ${target}`;
}
