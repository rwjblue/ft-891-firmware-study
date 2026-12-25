/** Check in-memory DSP reports offline using bounded restricted Node invocations. */

import { spawn, type ChildProcess } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export const CODE_DIR = resolve(import.meta.dirname, "dsp");
export const MAX_PAYLOAD_BYTES = 1024 * 1024;
export const MAX_SINGLE_REPORT_BYTES = 4 * 1024 * 1024;
export const MAX_RESPONSE_BYTES = 2048;
export const RESPONSE_START = Buffer.from('{"version":3,"checked":[', "ascii");
export const RESPONSE_END = Buffer.from("]}\n", "ascii");
export const DEFAULT_TIMEOUT_MS = 5000;
export const PINNED_NODE_VERSION = "v24.24.0";
export const RESTRICTED_NODE_ARGS = [
  "--experimental-strip-types",
  "--permission",
  "--allow-fs-read=.",
  "--disable-sigusr1",
  "main.ts",
] as const;

const SOURCE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const COUNT_KEY_RE = /^[a-z][a-zA-Z0-9]*$/;
const COMMA = Buffer.from(",", "ascii");

export interface ExpectedReport {
  readonly source: string;
  readonly size: number;
  readonly counts: Readonly<Record<string, number>>;
}

export interface Batch {
  readonly frames: readonly (readonly [name: Buffer, data: Buffer])[];
  readonly response: Buffer;
}

export type ReportMap = ReadonlyMap<string, Buffer> | Readonly<Record<string, Buffer>>;

export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: ["pipe", "pipe", "pipe"] },
) => ChildProcess;

export interface CheckBatchOptions {
  codeDir?: string;
  timeoutMs?: number;
  nodePath?: string;
  spawn?: SpawnFn;
  exchange?: (child: ChildProcess, data: Buffer, expected: Buffer, deadlineMs: number) => Promise<void>;
}

export interface CheckReportsOptions extends CheckBatchOptions {
  checkBatch?: (batch: Batch, options: CheckBatchOptions) => Promise<void>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function joinBuffers(parts: readonly Buffer[], separator: Buffer): Buffer {
  if (parts.length === 0) return Buffer.alloc(0);
  if (parts.length === 1) return parts[0];
  const joined: Buffer[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) joined.push(separator);
    joined.push(parts[i]);
  }
  return Buffer.concat(joined);
}

export function prepareBatches(
  expected: readonly ExpectedReport[],
  reports: ReportMap,
): Batch[] {
  // Validate the entire selection before launching any child. Keep references
  // to reports here and only encode one packet at a time.
  const isMap = reports instanceof Map;
  const reportKeyCount = isMap ? reports.size : Object.keys(reports).length;
  const names = new Set<string>();
  const batches: Batch[] = [];
  let frames: [Buffer, Buffer][] = [];
  let rows: Buffer[] = [];
  let payloadBytes = 0;
  const overhead = RESPONSE_START.length + RESPONSE_END.length;
  let responseBytes = overhead;

  for (const item of expected) {
    if (!item || typeof item !== "object") throw new Error("invalid expected report");
    const { source, size, counts } = item;
    if (typeof source !== "string" || names.has(source) || !SOURCE_RE.test(source)) {
      throw new Error("invalid report source");
    }
    names.add(source);
    if (
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > MAX_SINGLE_REPORT_BYTES
    ) {
      throw new Error("invalid report size");
    }
    const data = isMap
      ? reports.get(source)
      : Object.hasOwn(reports, source)
        ? (reports as Record<string, unknown>)[source]
        : undefined;
    if (!Buffer.isBuffer(data) || data.length !== size) {
      throw new Error("invalid report data");
    }
    if (!isPlainRecord(counts)) {
      throw new Error("invalid report counts");
    }
    for (const [key, value] of Object.entries(counts)) {
      if (
        !COUNT_KEY_RE.test(key) ||
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0
      ) {
        throw new Error("invalid report count entry");
      }
    }
    // Match the child's serialization byte for byte, including count-key order.
    const row = Buffer.from(JSON.stringify({ source, bytes: size, counts }), "ascii");
    if (overhead + row.length > MAX_RESPONSE_BYTES) {
      throw new Error("oversized response row");
    }
    if (
      frames.length > 0 &&
      (payloadBytes + size > MAX_PAYLOAD_BYTES ||
        responseBytes + 1 + row.length > MAX_RESPONSE_BYTES)
    ) {
      batches.push({
        frames,
        response: Buffer.concat([RESPONSE_START, joinBuffers(rows, COMMA), RESPONSE_END]),
      });
      frames = [];
      rows = [];
      payloadBytes = 0;
      responseBytes = overhead;
    }
    payloadBytes += size;
    responseBytes += row.length + (rows.length > 0 ? 1 : 0);
    frames.push([Buffer.from(source, "ascii"), data]);
    rows.push(row);
  }

  if (frames.length === 0 || names.size !== reportKeyCount) {
    throw new Error("mismatched report selection");
  }
  batches.push({
    frames,
    response: Buffer.concat([RESPONSE_START, joinBuffers(rows, COMMA), RESPONSE_END]),
  });
  return batches;
}

export function encodePacket(
  frames: readonly (readonly [name: Buffer, data: Buffer])[],
): Buffer {
  let total = 4;
  for (const [name, data] of frames) {
    if (name.length > 0xff) throw new Error("oversized frame name");
    total += 1 + name.length + 4 + data.length;
  }
  const packet = Buffer.allocUnsafe(total);
  packet.writeUInt32LE(frames.length, 0);
  let offset = 4;
  for (const [name, data] of frames) {
    packet[offset++] = name.length;
    name.copy(packet, offset);
    offset += name.length;
    packet.writeUInt32LE(data.length, offset);
    offset += 4;
    data.copy(packet, offset);
    offset += data.length;
  }
  return packet;
}

export function exchange(
  child: ChildProcess,
  data: Buffer,
  expected: Buffer,
  deadlineMs: number,
): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const stdin = child.stdin;
    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdin || !stdout || !stderr) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill races.
      }
      rejectPromise(new Error("missing child stdio"));
      return;
    }

    let settled = false;
    let failed: Error | null = null;
    let matched = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const remainingMs = () => deadlineMs - performance.now();

    const fail = (err: Error) => {
      if (failed) return;
      failed = err;
      if (timer !== undefined) clearTimeout(timer);
      stdin.destroy();
      stdout.destroy();
      stderr.destroy();
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore kill races.
        }
      }
    };

    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      if (err) {
        rejectPromise(err);
      } else {
        resolvePromise();
      }
    };

    const initialLeft = remainingMs();
    if (initialLeft <= 0) {
      fail(new Error("DSP checker timeout"));
    } else {
      timer = setTimeout(() => {
        fail(new Error("DSP checker timeout"));
      }, initialLeft);
    }

    // Ignore EPIPE/ERR_STREAM_DESTROYED on stdin when the child exits or we abort.
    stdin.on("error", () => {});
    stdout.on("error", () => {});
    stderr.on("error", () => {});

    stderr.on("data", (chunk: Buffer) => {
      if (chunk.length > 0) {
        fail(new Error("unexpected DSP checker stderr"));
      }
    });

    stdout.on("data", (chunk: Buffer) => {
      if (failed || chunk.length === 0) return;
      if (
        matched + chunk.length > expected.length ||
        !expected.subarray(matched, matched + chunk.length).equals(chunk)
      ) {
        fail(new Error("unexpected DSP checker stdout"));
        return;
      }
      matched += chunk.length;
    });

    child.on("error", (err: Error) => {
      fail(err);
      // If spawn itself failed, close may not fire.
      if (child.pid === undefined) {
        finish(failed ?? err);
      }
    });

    child.on("close", (code: number | null, sig: NodeJS.Signals | null) => {
      if (failed) {
        finish(failed);
        return;
      }
      if (code !== 0 || sig !== null || matched !== expected.length || performance.now() >= deadlineMs) {
        finish(new Error("unexpected DSP checker exit"));
        return;
      }
      finish(null);
    });

    if (!failed) {
      stdin.end(data);
    }
  });
}

function validateCodeDir(codeDir: string): void {
  // Node grants reads of the entire cwd. Keep it a flat, link-free code tree.
  if (realpathSync.native(codeDir) !== codeDir) {
    throw new Error("non-canonical DSP code directory");
  }
  for (const name of readdirSync(codeDir)) {
    const full = join(codeDir, name);
    const info = lstatSync(full);
    if (!name.endsWith(".ts") || !info.isFile() || info.nlink !== 1) {
      throw new Error("invalid entry in DSP code directory");
    }
  }
}

export async function checkBatch(
  batch: Batch,
  options: CheckBatchOptions = {},
): Promise<void> {
  const codeDir = options.codeDir ?? CODE_DIR;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spawnFn = options.spawn ?? ((cmd, args, opts) => spawn(cmd, args, opts));
  const exchangeFn = options.exchange ?? exchange;

  if (options.nodePath === undefined && process.version !== PINNED_NODE_VERSION) {
    throw new Error("unexpected Node version");
  }
  const node = options.nodePath ?? realpathSync.native(process.execPath);
  validateCodeDir(codeDir);

  const packet = encodePacket(batch.frames);
  const deadlineMs = performance.now() + timeoutMs;
  const child = spawnFn(node, RESTRICTED_NODE_ARGS, {
    cwd: codeDir,
    env: {},
    stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    await exchangeFn(child, packet, batch.response, deadlineMs);
  } finally {
    child.stdin?.destroy();
    child.stdout?.destroy();
    child.stderr?.destroy();
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill races.
      }
    }
  }
}

/**
 * Require exact success for every selected report, or throw a sanitized Error.
 *
 * Supply trusted names, sizes and counts for the selection, in request order
 * and with count keys in response order. Reports must contain exactly those
 * names. The host splits the selection by payload and response bytes, not by
 * registry order or size.
 */
export async function checkReports(
  expected: readonly ExpectedReport[],
  reports: ReportMap,
  options: CheckReportsOptions = {},
): Promise<void> {
  const runBatch = options.checkBatch ?? checkBatch;
  try {
    for (const batch of prepareBatches(expected, reports)) {
      await runBatch(batch, options);
    }
  } catch {
    throw new Error("DSP report check failed");
  }
}
