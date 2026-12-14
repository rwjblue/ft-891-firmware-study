import { readSync, writeSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { registrations } from "./registry.ts";

function readExactly(length: number): Buffer {
  const data = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    const n = readSync(0, data, offset, length - offset, null);
    if (!n) throw new Error("short DSP frame");
    offset += n;
  }
  return data;
}

try {
  // Require the pinned launch profile rather than sampling individual path permissions.
  if (process.version !== "v24.24.0" || process.cwd() !== import.meta.dirname ||
      process.argv.length !== 2 || process.env.NODE_OPTIONS !== undefined ||
      !isDeepStrictEqual(process.execArgv, [
        "--experimental-strip-types", "--permission", "--allow-fs-read=.", "--disable-sigusr1",
      ])) {
    throw new Error("unexpected DSP checker launch");
  }
  const registry = Object.keys(registrations);
  if (!registry.length || registry.length > 8 || new Set(Object.values(registrations)).size !== registry.length) {
    throw new Error("invalid DSP registry");
  }

  // Each slot has a uint32 LE length. Zero skips the slot, not the rest of the batch.
  let remaining = 1024 * 1024;
  const checked = [];
  for (const [source, check] of Object.entries(registrations)) {
    const bytes = readExactly(4).readUInt32LE();
    if (!bytes) continue;
    if (bytes > remaining) throw new Error("oversized DSP batch");
    remaining -= bytes;
    const counts = check(readExactly(bytes)) ?? {};
    checked.push({ source, bytes, counts });
  }
  if (!checked.length || readSync(0, Buffer.alloc(1), 0, 1, null)) throw new Error("invalid DSP batch");

  const response = Buffer.from(JSON.stringify({ version: 1, registry, checked }) + "\n");
  if (response.length > 2048) throw new Error("oversized DSP response");
  if (writeSync(1, response) !== response.length) throw new Error("short DSP response write");
} catch {
  // Do not expose checker diagnostics or report a partial batch.
  process.exitCode = 1;
}
