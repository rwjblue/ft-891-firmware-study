import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { checkSource, quoted } from "./map-source.ts";
import { parseToml } from "./toml.ts";

export const columns = ["address", "size", "kind", "name", "evidence", "source", "note"];
export const evidence = ["manual", "stock-binary", "cpu", "bench", "upstream"];
const imageKinds = ["code", "data", "free", "label"];

interface Image {
  board: string;
  version: string;
  base: bigint;
  end: bigint;
  writable: boolean;
}

export interface Row {
  address: bigint;
  size: bigint; // 0 means a point, never an inferred range.
  kind: string;
  name: string;
  evidence: string;
  source: string;
  note: string;
  location: string;
}

export interface FirmwareMap extends Image {
  mapSha256: string;
  rows: Row[];
}

function decodedImage(path: string, components: unknown): Image & { decodedSha256: string } {
  if (Array.isArray(components)) {
    for (const entry of components as unknown[]) {
      if (!entry || typeof entry !== "object" || !("board" in entry) || !("version" in entry)
          || !("decoded_sha256" in entry) || !("decoded_bytes" in entry)) continue;
      const { board, version, decoded_sha256: digest, decoded_bytes: bytes } = entry;
      const base = "image_base" in entry ? entry.image_base : 0;
      const writable = "image_writable" in entry ? entry.image_writable : false;
      if (typeof board === "string" && typeof version === "string" && basename(path) === `${board}-${version}.tsv`
          && typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest)
          && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0
          && typeof base === "number" && Number.isSafeInteger(base) && base >= 0 && typeof writable === "boolean") {
        return { board, version, base: BigInt(base), end: BigInt(base) + BigInt(bytes), writable, decodedSha256: digest };
      }
    }
  }
  throw new Error(`${path}: no decoded stock component for this filename`);
}

function rowOrder(a: Row, b: Row): number {
  return Number(a.address - b.address || b.size - a.size);
}

function parseRow(line: string, location: string, root: string): Row {
  const fields = line.split("\t");
  if (fields.length !== columns.length) throw new Error(`expected ${columns.length} tab-separated columns`);
  const [address, size, kind, name, tag, source, note] = fields;
  if (!/^0x[0-9a-f]+$/.test(address)) throw new Error("address must be lower-case hex starting with 0x");
  if (size && !/^[0-9]+$/.test(size)) throw new Error("size must be a positive decimal byte count or blank");
  // Preserve the pinned Python reader's decimal conversion limit before parsing a bigint.
  if (size.length > 4300) {
    throw new Error(`Exceeds the limit (4300 digits) for integer string conversion: value has ${size.length} digits; `
      + "use sys.set_int_max_str_digits() to increase the limit");
  }
  const bytes = BigInt(size || "0");
  if (size && !bytes) throw new Error("size must be a positive decimal byte count or blank");
  if (!imageKinds.includes(kind) && kind !== "ram" && kind !== "io") throw new Error(`invalid kind ${quoted(kind)}`);
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`invalid name ${quoted(name)}`);
  if (!evidence.includes(tag)) throw new Error(`invalid evidence ${quoted(tag)}`);
  checkSource(root, source);
  return { address: BigInt(address), size: bytes, kind, name, evidence: tag, source, note, location };
}

function checkBounds({ address, size, kind }: Row, image: Image): void {
  const end = address + size;
  const inside = address >= image.base && address < image.end && end <= image.end;
  const overlaps = address < image.end && (address >= image.base || end > image.base);
  if (imageKinds.includes(kind)) {
    if (!inside) throw new Error(`${kind} must lie inside the decoded image`);
  } else if (kind === "ram" && image.writable) {
    if (overlaps && !inside) throw new Error("ram must lie completely inside a free span or outside the decoded image");
  } else if (overlaps) {
    throw new Error(`${kind} must lie outside the decoded image`);
  }
}

export function decodeUtf8(data: Buffer): string {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return decoder.decode(data);
  } catch {
    // Only on malformed input, recover the undecodable span for the CLI.
    let start = 0, end = 0;
    let reason = "unexpected end of data";
    try {
      for (; end < data.length; end++) {
        if (decoder.decode(data.subarray(end, end + 1), { stream: true })) start = end + 1;
      }
    } catch {
      reason = end === start ? "invalid start byte" : "invalid continuation byte";
    }
    const span = end > start + 1 ? `bytes in position ${start}-${end - 1}` : `byte 0x${data[start].toString(16)} in position ${start}`;
    throw new Error(`'utf-8' codec can't decode ${span}: ${reason}`);
  }
}

function readRows(root: string, path: string, image: Image, data: Buffer): Row[] {
  const text = decodeUtf8(data);
  const lines = text.split(/\r\n?|\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== columns.join("\t")) throw new Error(`${path}:1: expected header: ${columns.join(" ")}`);
  const rows: Row[] = [];
  for (let i = 1; i < lines.length; i++) {
    const location = `${path}:${i + 1}`;
    try {
      const row = parseRow(lines[i], location, root);
      const previous = rows.at(-1);
      if (previous && rowOrder(row, previous) < 0) throw new Error("sort by address, then largest size first");
      checkBounds(row, image);
      rows.push(row);
    } catch (error) {
      throw new Error(`${location}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return rows;
}

function checkMerged(rows: Row[], image: Image): void {
  const names = new Map<string, string>();
  const spans = new Map<string, string>();
  const enclosing: Row[] = [];
  for (const row of rows) {
    const { location, address, size, name } = row;
    const span = `${address}:${size}`;
    if (names.has(name)) throw new Error(`${location}: duplicate name ${quoted(name)} (also at ${names.get(name)})`);
    if (spans.has(span)) throw new Error(`${location}: duplicate address and size (also at ${spans.get(span)})`);
    names.set(name, location);
    spans.set(span, location);

    // Half-open spans: the innermost range still open must contain this row.
    let outer = enclosing.at(-1);
    while (outer && address >= outer.address + outer.size) {
      enclosing.pop();
      outer = enclosing.at(-1);
    }
    if (row.kind === "ram" && image.writable && image.base <= address && address < image.end
        && !enclosing.some(parent => parent.kind === "free")) {
      throw new Error(`${location}: ram inside a writable image must nest inside a free span`);
    }
    if (!size) continue;
    if (outer && address + size > outer.address + outer.size) {
      throw new Error(`${location}: ${name} overlaps ${outer.name} without nesting (${outer.location})`);
    }
    enclosing.push(row);
  }
}

function tables(directory: string): string[] {
  return readdirSync(directory).filter(name => name.endsWith(".tsv"))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map(name => join(directory, name));
}

export function loadStockProfile(root: string) {
  return parseToml(decodeUtf8(readFileSync(join(root, "data/stock-2022-12.toml"))));
}

function mapTablePaths(path: string): string[] {
  const paths = [path];
  const shards = path.slice(0, -4);
  if (statSync(shards, { throwIfNoEntry: false })?.isDirectory()) {
    paths.push(...tables(shards).filter(file => statSync(file, { throwIfNoEntry: false })?.isFile()));
  }
  return paths;
}

/** Fingerprint table paths and raw bytes, independently of the checkout path. */
export function mapTableDigest(path: string): string {
  const directory = dirname(path);
  const digest = createHash("sha256");
  const length = Buffer.alloc(8);
  for (const file of mapTablePaths(path)) {
    const name = Buffer.from(relative(directory, file).split(sep).join("/"));
    const data = readFileSync(file);
    for (const field of [name, data]) {
      length.writeBigUInt64BE(BigInt(field.length));
      digest.update(length).update(field);
    }
  }
  return digest.digest("hex");
}

/** Write a flat tab-separated map for Ghidra scripts, demoting patch caves. */
export function stageMap(rows: readonly Pick<Row, "address" | "size" | "kind" | "name" | "note">[], path: string): void {
  const free = rows.filter(row => row.kind === "free" && row.size > 0n)
    .map(row => [row.address, row.address + row.size] as const);
  const lines: string[] = [];
  for (const row of rows) {
    // Keep free spans as "free" for byte accounting and preserve ram
    // globals inside writable free spans (such as DSP L2 BSS), while
    // demoting patch allocations (code/data) inside free space to labels.
    let kind = row.kind;
    if (kind !== "free" && kind !== "ram" && free.some(([start, end]) => start <= row.address && row.address < end)) {
      kind = "label";
    }
    const note = row.note.trim().split(/\s+/).filter(Boolean).join(" ");
    const size = row.size > 0n ? row.size.toString() : "";
    lines.push(`0x${row.address.toString(16)}\t${size}\t${kind}\t${row.name}\t${note}\n`);
  }
  writeFileSync(path, lines.join(""), "utf8");
}

export function loadMap(root: string, path: string, profile = loadStockProfile(root)) {
  const directory = join(root, "data/map");
  const { decodedSha256, ...image } = decodedImage(path, profile.component);
  const paths = mapTablePaths(path);
  // The base '.tsv' sorts before the '/' of its UTF-8-sorted shards.
  // Hash the same bytes we validate, before decoding or normalizing lines.
  const digest = createHash("sha256");
  const length = Buffer.alloc(8);
  const rowsByPath = new Map<string, Row[]>();
  const rows = paths.flatMap(file => {
    const name = Buffer.from(relative(directory, file).split(sep).join("/"));
    const data = readFileSync(file);
    for (const field of [name, data]) {
      length.writeBigUInt64BE(BigInt(field.length));
      digest.update(length).update(field);
    }
    const rows = readRows(root, file, image, data);
    rowsByPath.set(file, rows);
    return rows;
  }).sort(rowOrder);
  checkMerged(rows, image);
  const map: FirmwareMap = { ...image, mapSha256: digest.digest("hex"), rows };
  return { map, decodedSha256, rowsByPath };
}

export function loadMaps(root: string, profile = loadStockProfile(root)): FirmwareMap[] {
  return tables(join(root, "data/map")).map(path => loadMap(root, path, profile).map);
}

export function coverage(table: FirmwareMap) {
  const counts = Object.fromEntries(evidence.map(tag => [tag, 0]));
  let mapped = 0n, erased = 0n, topEnd = 0n, freeEnd = 0n;
  for (const { address, size, kind, evidence: tag } of table.rows) {
    counts[tag]++;
    if (!size || !["code", "data", "free"].includes(kind)) continue;
    if (kind === "free" && address >= freeEnd) {
      erased += size;
      freeEnd = address + size;
      // Erased bytes nested in counted code/data leave both totals.
      if (address < topEnd) mapped -= size;
    }
    if (address >= topEnd) {
      if (kind !== "free") mapped += size;
      topEnd = address + size;
    }
  }
  return { counts, mapped, available: table.end - table.base - erased };
}
