import { createHash } from "node:crypto";
import { closeSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { loadStockProfile } from "./firmware-map.ts";

export const DECODED_BOARDS = ["MAIN", "PANEL", "DSP"] as const;
export type StockBoard = (typeof DECODED_BOARDS)[number];

export interface ReadDecodedOptions {
  root?: string;
  profile?: Record<string, unknown>;
}

/** Read at most one byte past the pinned size; only return the verified image. */
export function readStockDecoded(path: string, board: string, options: ReadDecodedOptions = {}): Buffer {
  if (!(DECODED_BOARDS as readonly string[]).includes(board)) {
    throw new Error(`no decoded stock image fingerprint for '${board}'`);
  }
  const profile = options.profile ?? loadStockProfile(options.root ?? resolve(import.meta.dirname, ".."));
  const { component } = profile;
  const entry = Array.isArray(component) ? (component as unknown[]).find(item =>
    item && typeof item === "object" && "board" in item && item.board === board) : undefined;
  if (!entry || typeof entry !== "object" || !("decoded_bytes" in entry) || !("decoded_sha256" in entry)) {
    throw new Error(`missing decoded stock ${board} fingerprint`);
  }
  const { decoded_bytes: size, decoded_sha256: digest } = entry;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 ||
      typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`invalid decoded stock ${board} fingerprint`);
  }

  const data = Buffer.alloc(size + 1);
  const fd = openSync(path, "r");
  let count = 0;
  try {
    while (count < data.length) {
      const read = readSync(fd, data, count, data.length - count, null);
      if (!read) break;
      count += read;
    }
  } finally {
    closeSync(fd);
  }
  const image = data.subarray(0, size);
  if (count !== size || createHash("sha256").update(image).digest("hex") !== digest) {
    throw new Error(`expected decoded stock ${board} (size and SHA-256 must match)`);
  }
  return image;
}

/** Read at most one byte past the pinned size; only return the verified MAIN image. */
export function readStockMain(path: string): Buffer {
  return readStockDecoded(path, "MAIN");
}
