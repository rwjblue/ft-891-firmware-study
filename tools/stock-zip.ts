import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { pipeline } from "node:stream/promises";
import { crc32, createInflateRaw } from "node:zlib";
import { decodeUtf8 } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";

const eocdSignature = 0x06054b50;
const centralSignature = 0x02014b50;
const localSignature = 0x04034b50;
const descriptorSignature = 0x08074b50;
const zip64 = 0xffffffff;
const utf8Name = 0x800;
const dataDescriptor = 0x08;
const chunkSize = 64 * 1024;

interface Member {
  originalName: string;
  flags: number;
  method: number;
  crc: number;
  compressedBytes: number;
  bytes: number;
  offset: number;
  end: number;
}

interface StockMember {
  board: string;
  version: string;
  name: string;
  bytes: number;
  sha256: string;
}

type InventoryRow = { matches: boolean; report: string };

function sha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function inventoryProfile(reference: Record<string, unknown>) {
  const { archive, component } = reference;
  if (!archive || typeof archive !== "object" || !("sha256" in archive) || !sha256(archive.sha256)) {
    throw new Error("invalid stock profile archive SHA-256");
  }
  if (!Array.isArray(component) || !component.length) throw new Error("missing stock profile components");
  const components: StockMember[] = component.map((entry: Partial<StockMember> | null) => {
    if (!entry || typeof entry.board !== "string" || !entry.board || typeof entry.version !== "string" || !entry.version
        || typeof entry.name !== "string" || !entry.name || /[/\0]/.test(entry.name) || entry.name === "."
        || typeof entry.bytes !== "number" || !Number.isInteger(entry.bytes) || entry.bytes < 0 || entry.bytes >= zip64
        || !sha256(entry.sha256)) {
      throw new Error("invalid stock profile component fingerprint");
    }
    return { board: entry.board, version: entry.version, name: entry.name, bytes: entry.bytes, sha256: entry.sha256 };
  });
  return { archiveSha256: archive.sha256, components };
}

interface ZipReader {
  size: number;
  readRange(offset: number, length: number, error: string): Buffer;
}

function fdReader(fd: number, size: number): ZipReader {
  return {
    size,
    readRange(offset: number, length: number, error: string): Buffer {
      const buffer = Buffer.allocUnsafe(length);
      for (let read = 0; read < length;) {
        const count = readSync(fd, buffer, read, length - read, offset + read);
        if (!count) throw new Error(error);
        read += count;
      }
      return buffer;
    },
  };
}

function bufferReader(data: Buffer): ZipReader {
  return {
    size: data.length,
    readRange(offset: number, length: number, error: string): Buffer {
      if (offset < 0 || length < 0 || offset + length > data.length) throw new Error(error);
      return data.subarray(offset, offset + length);
    },
  };
}

function* chunks(reader: ZipReader, start: number, end: number) {
  for (let offset = start; offset < end; offset += chunkSize) {
    yield reader.readRange(offset, Math.min(end - offset, chunkSize), "Unexpected end of ZIP file");
  }
}

function directory(reader: ZipReader) {
  const { size } = reader;
  const tailStart = Math.max(0, size - 20 - 22 - 0xffff);
  const tail = reader.readRange(tailStart, size - tailStart, "File is not a zip file");
  for (let i = tail.length - 22; i >= Math.max(0, tail.length - 22 - 0xffff); i--) {
    if (tail.readUInt32LE(i) !== eocdSignature || i + 22 + tail.readUInt16LE(i + 20) !== tail.length) continue;
    const count = tail.readUInt16LE(i + 10);
    const bytes = tail.readUInt32LE(i + 12);
    const offset = tail.readUInt32LE(i + 16);
    if (count === 0xffff || bytes === zip64 || offset === zip64 ||
        (i >= 20 && tail.readUInt32LE(i - 20) === 0x07064b50)) {
      throw new Error("ZIP64 archives are not supported");
    }
    if (tail.readUInt32LE(i + 4) || tail.readUInt16LE(i + 8) !== count) {
      throw new Error("Multi-disk ZIP archives are not supported");
    }
    const end = tailStart + i;
    const start = end - bytes;
    const prefix = start - offset;
    if (prefix < 0 || count * 46 > bytes) throw new Error("Bad offset for central directory");
    return { start, end, count, prefix };
  }
  throw new Error("File is not a zip file");
}

// ZIP names without the UTF-8 flag use IBM code page 437, not Latin-1.
const cp437High = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»"
  + "░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀"
  + "αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

function zipName(raw: Buffer, flags: number): string {
  return flags & utf8Name ? decodeUtf8(raw) : raw.toString("latin1").replace(/[\x80-\xff]/g, c => cp437High[c.charCodeAt(0) - 0x80]);
}

function centralName(original: string, raw: Buffer, extra: Buffer): string {
  let name = original;
  for (let pos = 0; pos + 4 <= extra.length;) {
    const tag = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + size > extra.length) throw new Error(`Corrupt extra field ${tag.toString(16).padStart(4, "0")} (size=${size})`);
    if (tag === 0x7075) {
      if (size < 5) throw new Error("Corrupt unicode path extra field (0x7075)");
      if (extra[pos] === 1 && extra.readUInt32LE(pos + 1) === crc32(raw)) {
        name = decodeUtf8(extra.subarray(pos + 5, pos + size)) || name;
      }
    }
    pos += size;
  }
  return name.split("\0", 1)[0];
}

function findMembers(reader: ZipReader, wanted: Map<string, Member[]>) {
  const { start, end, count, prefix } = directory(reader);
  const offsets = new Map<number, Member[]>();
  let cursor = start;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end) throw new Error("Truncated central directory");
    const header = reader.readRange(cursor, 46, "Truncated central directory");
    if (header.readUInt32LE(0) !== centralSignature) throw new Error("Bad magic number for central directory");
    const flags = header.readUInt16LE(8);
    const compressedBytes = header.readUInt32LE(20);
    const bytes = header.readUInt32LE(24);
    const nameBytes = header.readUInt16LE(28);
    const extraBytes = header.readUInt16LE(30);
    const offset = header.readUInt32LE(42) + prefix;
    if (bytes === zip64 || compressedBytes === zip64 || offset - prefix === zip64) throw new Error("ZIP64 archives are not supported");
    if (header.readUInt16LE(34)) throw new Error("Multi-disk ZIP archives are not supported");
    const fields = cursor + 46;
    cursor = fields + nameBytes + extraBytes + header.readUInt16LE(32);
    if (cursor > end) throw new Error("Truncated central directory");
    const nameAndExtra = reader.readRange(fields, nameBytes + extraBytes, "Truncated central directory");
    const raw = nameAndExtra.subarray(0, nameBytes);
    const originalName = zipName(raw, flags);
    const name = centralName(originalName, raw, nameAndExtra.subarray(nameBytes));
    // PurePosixPath drops empty and '.' components but not '..' or backslashes.
    const basename = name.split("/").findLast(part => part && part !== ".");
    const hits = basename !== undefined && !name.endsWith("/") ? wanted.get(basename) : undefined;
    const atOffset = offsets.get(offset) ?? [];
    if (hits) {
      const member = { originalName, flags, method: header.readUInt16LE(10), crc: header.readUInt32LE(16),
        compressedBytes, bytes, offset, end: start };
      hits.push(member);
      atOffset.push(member);
    }
    if (offset < start) offsets.set(offset, atOffset);
  }
  if (cursor !== end) throw new Error("Unexpected data in central directory");
  // Bound selected reads by the next distinct local offset, not just EOF.
  let limit = start;
  for (const offset of [...offsets.keys()].sort((a, b) => b - a)) {
    for (const member of offsets.get(offset)!) member.end = limit;
    limit = offset;
  }
}

function verifyDescriptor(reader: ZipReader, start: number, member: Member) {
  const invalid = `Invalid ZIP data descriptor for ${quoted(member.originalName)}`;
  const length = Math.min(16, member.end - start);
  if (length < 12) throw new Error(invalid);
  const descriptor = reader.readRange(start, length, invalid);
  function matches(offset: number) {
    return descriptor.readUInt32LE(offset) === member.crc
      && descriptor.readUInt32LE(offset + 4) === member.compressedBytes
      && descriptor.readUInt32LE(offset + 8) === member.bytes;
  }
  if (matches(0) || (length === 16 && descriptor.readUInt32LE(0) === descriptorSignature && matches(4))) return;
  throw new Error(invalid);
}

async function streamMember(reader: ZipReader, member: Member, onChunk: (chunk: Buffer) => void): Promise<void> {
  const label = quoted(member.originalName);
  if (member.offset + 30 > member.end) throw new Error("Truncated file header");
  const header = reader.readRange(member.offset, 30, "Truncated file header");
  if (header.readUInt32LE(0) !== localSignature) throw new Error("Bad magic number for file header");
  const flags = header.readUInt16LE(6);
  const nameBytes = header.readUInt16LE(26);
  const start = member.offset + 30 + nameBytes + header.readUInt16LE(28);
  const end = start + member.compressedBytes;
  if (end > member.end) throw new Error(`Overlapped entries: ${label} (possible zip bomb)`);
  const name = zipName(reader.readRange(member.offset + 30, nameBytes, "Truncated file header"), flags);
  if (name !== member.originalName) throw new Error(`File name in directory ${label} and header ${quoted(name)} differ`);
  if (flags !== member.flags || header.readUInt16LE(8) !== member.method) throw new Error(`Inconsistent ZIP file header for ${label}`);
  if (flags & 0x2041) throw new Error(`Encrypted ZIP member ${label} is not supported`);
  if (flags & 0x20) throw new Error("compressed patched data (flag bit 5)");
  if (member.method !== 0 && member.method !== 8) throw new Error("That compression method is not supported");
  for (const [observed, expected] of [[header.readUInt32LE(14), member.crc], [header.readUInt32LE(18), member.compressedBytes],
    [header.readUInt32LE(22), member.bytes]]) {
    if (observed !== expected && !(flags & dataDescriptor && observed === 0)) {
      throw new Error(`Inconsistent ZIP file header for ${label}`);
    }
  }
  if (flags & dataDescriptor) verifyDescriptor(reader, end, member);

  let bytes = 0;
  let crc = 0;
  const badSize = `Bad uncompressed size for file ${label}`;
  function consume(chunk: Buffer) {
    bytes += chunk.length;
    if (bytes > member.bytes) throw new Error(badSize);
    crc = crc32(chunk, crc);
    onChunk(chunk);
  }
  if (member.method === 0) {
    if (member.compressedBytes !== member.bytes) throw new Error(badSize);
    for (const chunk of chunks(reader, start, end)) consume(chunk);
  } else {
    const inflate = createInflateRaw();
    await pipeline(chunks(reader, start, end), inflate, async source => {
      for await (const chunk of source) consume(chunk);
    });
    if (inflate.bytesWritten !== member.compressedBytes) throw new Error(`Trailing data in deflated ZIP member ${label}`);
  }
  if (bytes !== member.bytes) throw new Error(badSize);
  if (crc !== member.crc) throw new Error(`Bad CRC-32 for file ${label}`);
}

async function memberDigest(reader: ZipReader, member: Member): Promise<string> {
  const digest = createHash("sha256");
  await streamMember(reader, member, chunk => { digest.update(chunk); });
  return digest.digest("hex");
}

async function readMemberBytes(reader: ZipReader, member: Member): Promise<Buffer> {
  const parts: Buffer[] = [];
  await streamMember(reader, member, chunk => { parts.push(Buffer.from(chunk)); });
  return Buffer.concat(parts);
}

/** Read and validate a single ZIP member by its POSIX basename from a file path or Buffer. */
export async function readZipMember(source: string | Buffer, memberBasename: string): Promise<Buffer> {
  const wanted = new Map<string, Member[]>([[memberBasename, []]]);
  if (Buffer.isBuffer(source)) {
    const reader = bufferReader(source);
    findMembers(reader, wanted);
    const found = wanted.get(memberBasename)!;
    if (found.length !== 1) {
      throw new Error(`expected one ZIP member named ${quoted(memberBasename)}, found ${found.length}`);
    }
    return readMemberBytes(reader, found[0]);
  }
  const fd = openSync(source, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (stat.isDirectory()) throw new Error(`[Errno ${osConstants.errno.EISDIR}] Is a directory: ${quoted(source)}`);
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) throw new Error("expected a regular ZIP file of known size");
    const reader = fdReader(fd, stat.size);
    findMembers(reader, wanted);
    const found = wanted.get(memberBasename)!;
    if (found.length !== 1) {
      throw new Error(`expected one ZIP member named ${quoted(memberBasename)}, found ${found.length}`);
    }
    return await readMemberBytes(reader, found[0]);
  } finally {
    closeSync(fd);
  }
}

export async function readStockInventory(path: string, reference: Record<string, unknown>): Promise<InventoryRow[]> {
  const { archiveSha256, components } = inventoryProfile(reference);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (stat.isDirectory()) throw new Error(`[Errno ${osConstants.errno.EISDIR}] Is a directory: ${quoted(path)}`);
    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) throw new Error("expected a regular ZIP file of known size");

    const reader = fdReader(fd, stat.size);
    const hash = createHash("sha256");
    for (const chunk of chunks(reader, 0, stat.size)) hash.update(chunk);
    const digest = hash.digest("hex");
    const exact = digest === archiveSha256;
    const rows = [{ matches: exact, report: `ZIP    ${exact ? "match" : "different"}  ${digest}` }];
    const wanted = new Map<string, Member[]>(components.map(({ name }) => [name, []]));
    findMembers(reader, wanted);
    for (const { board, version, name, bytes, sha256 } of components) {
      const found = wanted.get(name)!;
      const prefix = `${board.padEnd(5)}  ${version}  ${name}: `;
      if (found.length !== 1) {
        rows.push({ matches: false, report: `${prefix}expected one member, found ${found.length}` });
      } else if (found[0].bytes !== bytes) {
        rows.push({ matches: false, report: `${prefix}different size (${found[0].bytes})` });
      } else {
        const got = await memberDigest(reader, found[0]);
        const matches = got === sha256;
        rows.push({ matches, report: `${prefix}${matches ? "match" : "different"}  ${got}` });
      }
    }
    return rows;
  } finally {
    closeSync(fd);
  }
}
