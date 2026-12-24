import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadMap, type FirmwareMap } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { decodeL2Image, L2_RAM_BASE, L2_RAM_END, readStockDspDat } from "./study-dsp-image.ts";

const root = resolve(import.meta.dirname, "..");
const mapPath = join(root, "data/map/DSP-02-05.tsv");
const cinitShards = ["ram-cinit.tsv", "ram-cinit-near.tsv"];
const expectedRecords = 152; // Includes initialized near data in other RAM shards.
const hex = (value: number | bigint) => `0x${value.toString(16)}`;
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

type MapRow = FirmwareMap["rows"][number];

export interface CinitRecord {
  address: number;
  end: number;
  data: Buffer;
}

export function parseCinit(data: Buffer): CinitRecord[] {
  const records: CinitRecord[] = [];
  let offset = 0;
  for (;;) {
    if (offset + 4 > data.length) throw new Error("DSP .cinit missing terminator");
    const size = data.readUInt32LE(offset);
    if (!size) {
      if (offset + 4 !== data.length) throw new Error("DSP .cinit trailing bytes after terminator");
      if (!records.length) throw new Error("DSP .cinit contains no records");
      break;
    }
    if (offset + 8 > data.length) throw new Error(`truncated .cinit header at offset ${hex(offset)}`);
    const address = data.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + size;
    if (end > data.length) throw new Error(`truncated .cinit payload at offset ${hex(offset)}`);
    if (address < L2_RAM_BASE || address + size > L2_RAM_END) {
      throw new Error(`.cinit destination ${hex(address)} outside C674x L2 RAM`);
    }
    offset = Math.ceil(end / 8) * 8;
    if (offset > data.length || data.subarray(end, offset).some(byte => byte !== 0)) {
      throw new Error(`invalid .cinit padding at offset ${hex(end)}`);
    }
    records.push({ address, end: address + size, data: data.subarray(start, end) });
  }

  let previousEnd = L2_RAM_BASE;
  for (const { address, end } of records.toSorted((a, b) => a.address - b.address)) {
    if (address < previousEnd) throw new Error(`overlapping .cinit destinations at ${hex(address)}`);
    previousEnd = end;
  }
  return records;
}

function matchRamRows(records: readonly CinitRecord[], rows: readonly MapRow[]): Set<MapRow> {
  const ram = new Map(rows.filter(row => row.kind === "ram").map(row => [`${row.address}:${row.size}`, row]));
  const initialized = new Set<MapRow>();
  for (const { address, end, data } of records) {
    const exact = ram.get(`${address}:${data.length}`);
    if (exact) {
      initialized.add(exact);
      continue;
    }
    for (const row of ram.values()) {
      if (row.address < BigInt(end) && BigInt(address) < row.address + (row.size || 1n)) {
        throw new Error(`partial .cinit match at ${hex(address)} (${data.length} B) ` +
          `with ${row.name} at ${hex(row.address)} (${row.size || "None"} B)`);
      }
    }
    throw new Error(`unmapped .cinit destination at ${hex(address)}`);
  }
  return initialized;
}

/** Verify both DSP pins and reconstruct initialized L2 in memory, before module initialization. */
export function readStockDspCinit(dat: string): { summary: string; table: (name: string) => Buffer | undefined } {
  const { table, image } = decodeL2Image(readStockDspDat(dat));
  const { map, decodedSha256, rowsByPath } = loadMap(root, mapPath);
  if (map.base !== BigInt(L2_RAM_BASE) || BigInt(image.length) !== map.end - map.base || sha256(image) !== decodedSha256) {
    throw new Error("expected decoded stock DSP 02-05 L2 size, base and SHA-256");
  }

  const source = map.rows.find(row => row.name === "dsp_boot_sec5");
  const section = table.sections[5];
  if (!source || !section || source.address !== BigInt(section.address) || source.size !== BigInt(section.size) || section.address % 8) {
    throw new Error("DSP .cinit section does not match aligned dsp_boot_sec5");
  }
  const records = parseCinit(section.data);
  if (records.length !== expectedRecords) throw new Error(`expected ${expectedRecords} DSP .cinit records, got ${records.length}`);
  for (const { address, end } of records) {
    const loaded = table.sections.find(section => address < section.end && section.address < end);
    if (loaded) throw new Error(`.cinit destination overlaps boot section ${loaded.index}`);
  }

  const initialized = matchRamRows(records, map.rows);
  let other = initialized.size;
  const shards = cinitShards.map(shard => {
    const path = join(mapPath.slice(0, -4), shard);
    const rows = rowsByPath.get(path);
    if (!rows) {
      if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`[Errno 21] Is a directory: ${quoted(path)}`);
      throw new Error(`[Errno 2] No such file or directory: ${quoted(path)}`);
    }
    for (const row of rows) {
      if (!initialized.has(row)) throw new Error(`${row.location}: missing .cinit record for ${row.name}`);
    }
    other -= rows.length;
    return `${shard}: ${rows.length}`;
  });

  let bytes = 0;
  for (const { address, data } of records) {
    data.copy(image, address - L2_RAM_BASE);
    bytes += data.length;
  }
  const summary = [
    `DSP 02-05 .cinit: ${initialized.size} exact RAM extents (${bytes.toLocaleString("en-US")} B)`,
    `Verified ${shards.join(", ")}, other RAM rows: ${other}`,
    `Decoded L2 RAM SHA-256: ${decodedSha256}`,
    `Post-.cinit L2 RAM SHA-256: ${sha256(image)}`,
  ].join("\n");
  const byName = new Map([...initialized].map(row => [row.name, row]));
  return {
    summary,
    table: name => {
      const row = byName.get(name);
      if (!row) return;
      const start = Number(row.address) - L2_RAM_BASE;
      return image.subarray(start, start + Number(row.size));
    },
  };
}

/** Offline audit reports counts and hashes, never image or table bytes. */
export function auditStockDspCinit(dat: string): string {
  return readStockDspCinit(dat).summary;
}
