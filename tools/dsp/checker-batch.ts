import { readSync, writeSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

type Checker = (bytes: Buffer) => void | Record<string, number>;
export type CheckerRegistrations = readonly (readonly [name: string, check: Checker])[];

const maxPayloadBytes = 1024 * 1024;
const maxSinglePayloadBytes = 4 * 1024 * 1024;
const maxResponseBytes = 2048;
const responseStart = '{"version":3,"checked":[';
const responseEnd = "]}\n";
const responseOverhead = responseStart.length + responseEnd.length;
// Even the shortest successful row costs these bytes plus a comma between rows.
const minRowBytes = JSON.stringify({ source: "a", bytes: 1, counts: {} }).length;
const maxFrames = Math.floor((maxResponseBytes - responseOverhead + 1) / (minRowBytes + 1));
const maxNameBytes = 32;

function validName(name: string): boolean {
  return name.length <= maxNameBytes && /^[a-z][a-z0-9-]*$/.test(name);
}

function readExactly(length: number): Buffer {
  const data = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    const n = readSync(0, data, offset, length - offset, null);
    if (!n) throw new Error("short DSP frame");
    offset += n;
  }
  return data;
}

export function serveChecker(directory: string, registrations: CheckerRegistrations): void {
  try {
    // Require the pinned launch profile rather than sampling individual path permissions.
    if (process.version !== "v24.24.0" || process.cwd() !== directory ||
        process.argv.length !== 2 || process.env.NODE_OPTIONS !== undefined ||
        !isDeepStrictEqual(process.execArgv, [
          "--experimental-strip-types", "--permission", "--allow-fs-read=.", "--disable-sigusr1",
        ])) {
      throw new Error("unexpected DSP checker launch");
    }
    const checkers = new Map<string, Checker>();
    for (const [name, check] of registrations) {
      if (!validName(name) || checkers.has(name)) throw new Error("invalid DSP registry");
      checkers.set(name, check);
    }

    // uint32 LE report count, then (uint8 name length, ASCII name, uint32 LE byte count, report) per entry.
    const count = readExactly(4).readUInt32LE();
    if (!count || count > maxFrames) throw new Error("invalid DSP report count");
    let remaining = count === 1 ? maxSinglePayloadBytes : maxPayloadBytes;
    let responseBytes = responseOverhead;
    const selected = new Set<string>();
    const checked: string[] = [];
    for (let i = 0; i < count; i++) {
      const length = readExactly(1)[0];
      if (!length || length > maxNameBytes) throw new Error("invalid DSP name length");
      // Node's ASCII decoder masks high bits; latin1 preserves them for rejection.
      const source = readExactly(length).toString("latin1");
      const check = checkers.get(source);
      if (!check || selected.has(source)) throw new Error("unknown or duplicate DSP name");
      selected.add(source);
      const bytes = readExactly(4).readUInt32LE();
      if (!bytes || bytes > remaining) throw new Error("invalid DSP report size");
      remaining -= bytes;
      const counts = check(readExactly(bytes)) ?? {};
      const row = JSON.stringify({ source, bytes, counts });
      responseBytes += Buffer.byteLength(row) + (i > 0 ? 1 : 0);
      if (responseBytes > maxResponseBytes) throw new Error("oversized DSP response");
      checked.push(row);
    }
    if (readSync(0, Buffer.alloc(1), 0, 1, null)) throw new Error("trailing DSP data");

    const response = Buffer.from(responseStart + checked.join(",") + responseEnd);
    if (writeSync(1, response) !== response.length) throw new Error("short DSP response write");
  } catch {
    // Do not expose checker diagnostics or report a partial batch.
    process.exitCode = 1;
  }
}
