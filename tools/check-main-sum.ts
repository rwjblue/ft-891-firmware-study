/**
 * Reproduce YFSW023's PC-side checksum, not a radio verification.
 *
 * Only inspect the fingerprinted December 2022 updater in memory. Never run it,
 * extract it, or infer a memory range from its arithmetic. See docs/main-sum.md.
 */

import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadStockProfile } from "./firmware-map.ts";
import { readZipMember } from "./stock-zip.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const UPDATER_SHA256 =
  "48cc935b530d6a4c586438fd85ee67e03b84857024e09600e8b47fcbe5079ef9";
export const VECTORS: Record<string, number> = {
  MAIN: 0x7c8,
  PANEL: 0x10f6,
};

function readUpTo(path: string, limit: number): Buffer {
  const buf = Buffer.alloc(limit);
  const fd = openSync(path, "r");
  let offset = 0;
  try {
    while (offset < limit) {
      const n = readSync(fd, buf, offset, limit - offset, null);
      if (n === 0) break;
      offset += n;
    }
  } finally {
    closeSync(fd);
  }
  return buf.subarray(0, offset);
}

export interface PcSumOptions {
  profile?: Record<string, unknown>;
  updaterSha256?: string;
}

export async function pcSumParameters(
  path: string,
  options: PcSumOptions = {},
): Promise<[number, number]> {
  const profile = options.profile ?? loadStockProfile(ROOT);
  const reference = profile.archive as { bytes: number; sha256: string };
  const archive = readUpTo(path, reference.bytes + 1);
  if (
    archive.length !== reference.bytes ||
    createHash("sha256").update(archive).digest("hex") !== reference.sha256
  ) {
    throw new Error("expected the original December 2022 factory ZIP");
  }
  const updater = await readZipMember(archive, "YFSW023.exe");
  const expectedUpdater = options.updaterSha256 ?? UPDATER_SHA256;
  if (createHash("sha256").update(updater).digest("hex") !== expectedUpdater) {
    throw new Error("unrecognized updater; refusing version-specific offsets");
  }
  if (updater.length < 0x8e709) {
    throw new Error("updater image too short for checksum parameter offsets");
  }
  // Little-endian immediates: loop count and post-loop addition. These are
  // file offsets in the updater, not addresses in the radio or MAIN image.
  const count = updater.readUInt32LE(0x8e6f0);
  const addend = updater.readUInt32LE(0x8e705);
  return [count, addend];
}

export function mcuSums(
  image: Uint8Array,
  count: number,
  addend: number,
  board: string,
): [number, number] {
  const vector = VECTORS[board];
  const buf = Buffer.from(image.buffer, image.byteOffset, image.byteLength);
  if (
    vector === undefined ||
    buf.length !== count ||
    buf.length < 4 ||
    buf.readUInt32BE(0) !== vector
  ) {
    throw new Error(`expected a decoded ${board} candidate (size and reset vector)`);
  }
  let raw = 0;
  for (let i = 0; i < buf.length; i++) {
    raw += buf[i];
  }
  return [raw, (raw + addend) >>> 0];
}

function hex8(n: number): string {
  return (n >>> 0).toString(16).toUpperCase().padStart(8, "0");
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let values: { board?: string; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        board: { type: "string", default: "MAIN" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (err) {
    process.stderr.write(`check-main-sum: ${(err as Error).message}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(
      "Usage: node tools/check-main-sum.ts [--board MAIN|PANEL] <factory_zip> [image]\n",
    );
    return 0;
  }
  const board = values.board ?? "MAIN";
  if (!(board in VECTORS)) {
    process.stderr.write(`check-main-sum: invalid --board '${board}' (expected MAIN or PANEL)\n`);
    return 2;
  }
  if (positionals.length < 1 || positionals.length > 2) {
    process.stderr.write(
      "check-main-sum: expected <factory_zip> and optional [image]\n",
    );
    return 2;
  }
  const [factoryZip, imagePath] = positionals;
  try {
    const [count, addend] = await pcSumParameters(factoryZip);
    process.stdout.write(`YFSW023: ${count} bytes, then add 0x${hex8(addend)}\n`);
    if (imagePath !== undefined) {
      const image = readUpTo(imagePath, count + 1);
      const [raw, pc] = mcuSums(image, count, addend, board);
      const sha = createHash("sha256").update(image).digest("hex");
      process.stdout.write(`${board} SHA-256: ${sha}\n`);
      process.stdout.write(`Raw image: 0x${hex8(raw)}; PC display: 0x${hex8(pc)}\n`);
    }
    process.stdout.write("Offline arithmetic only. No radio or flash contents verified.\n");
    return 0;
  } catch (err) {
    process.stderr.write(`check-main-sum: ${(err as Error).message}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main();
}
