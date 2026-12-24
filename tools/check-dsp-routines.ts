import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadStockProfile } from "./firmware-map.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const L2_BASE = 0x11800000;
export const L2_SIZE = 256 * 1024;
export const DEFAULT_RET_SENTINEL = 0x1183ff80;
export const DEFAULT_DP = 0x11835d28;
export const DEFAULT_SP = 0x11835d20;

const C674X_CALL_SOURCES = [
  join(ROOT, "sim/core/c674x.h"),
  join(ROOT, "sim/core/c674x.c"),
  join(ROOT, "sim/tools/c674x_call.c"),
] as const;

export interface C674xRunResult {
  status: number;
  stopped: boolean;
  pc: string;
  cycles: number;
  watch_hit: boolean;
  watch_cycle: number;
  a4: string;
  a5: string;
  b3: string;
  b4: string;
  b5: string;
  b14: string;
  b15: string;
  fmcr: string;
  fadcr: string;
  faucr: string;
  fault_pc: string;
  fault_opcode: string;
}

export interface C674xRead32Result {
  addr: string;
  val: string;
}

export interface C674xCinitResult {
  ok: boolean;
  records?: number;
  bytes?: number;
  mismatches?: number;
  unexpected_writes?: number;
  error?: string;
}

export interface RuntimeCheckSummary {
  cinitRecords: number;
  cinitBytes: number;
  autoInitCycles: number;
  defaultExitCycles: number;
  hookedExitCycles: number;
}

function findCompiler(): string {
  const candidates = [process.env.CC, "cc", "clang", "gcc"].filter((v): v is string => Boolean(v));
  for (const cc of candidates) {
    const probe = spawnSync(cc, ["--version"], { stdio: "ignore" });
    if (probe.status === 0) return cc;
  }
  throw new Error("no C compiler found for sim/tools/c674x_call.c (set CC)");
}

export function ensureC674xCallBinary(): string {
  const cc = findCompiler();
  const hasher = createHash("sha256");
  hasher.update(cc);
  for (const file of C674X_CALL_SOURCES) {
    hasher.update(file);
    hasher.update(readFileSync(file));
  }
  const tag = hasher.digest("hex").slice(0, 16);
  const cacheDir = join(tmpdir(), "ft891-c674x-call");
  mkdirSync(cacheDir, { recursive: true });
  const suffix = process.platform === "win32" ? ".exe" : "";
  const binPath = join(cacheDir, `c674x_call-${tag}${suffix}`);
  if (existsSync(binPath)) return binPath;

  const tmpPath = join(cacheDir, `c674x_call-${tag}-${process.pid}${suffix}`);
  execFileSync(
    cc,
    [
      "-std=c99",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-pedantic",
      "-O2",
      `-I${join(ROOT, "sim/core")}`,
      join(ROOT, "sim/core/c674x.c"),
      join(ROOT, "sim/tools/c674x_call.c"),
      "-o",
      tmpPath,
    ],
    { stdio: "inherit" },
  );
  renameSync(tmpPath, binPath);
  return binPath;
}

export function runC674xBatch(binPath: string, imagePath: string, commands: readonly string[]): unknown[] {
  const input = `${commands.join("\n")}\nquit\n`;
  const proc = spawnSync(binPath, [imagePath], {
    input,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    throw new Error(`c674x_call failed (exit ${proc.status}): ${proc.stderr.trim()}`);
  }
  const lines = proc.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.map((line) => JSON.parse(line) as unknown);
}

/** Verify the decoded stock DSP 02-05 L2 binary against data/stock-2022-12.toml. */
export function verifyStockDspBin(path: string): { size: number; sha256: string } {
  const { component } = loadStockProfile(ROOT);
  const dsp = Array.isArray(component)
    ? (component as unknown[]).find(
        (entry) => entry && typeof entry === "object" && "board" in entry && entry.board === "DSP",
      )
    : undefined;
  if (!dsp || typeof dsp !== "object" || !("decoded_bytes" in dsp) || !("decoded_sha256" in dsp)) {
    throw new Error("missing decoded stock DSP fingerprint in data/stock-2022-12.toml");
  }
  const { decoded_bytes: size, decoded_sha256: digest } = dsp;
  if (
    typeof size !== "number" ||
    !Number.isSafeInteger(size) ||
    size !== L2_SIZE ||
    typeof digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(digest)
  ) {
    throw new Error("invalid decoded stock DSP fingerprint");
  }

  const buf = Buffer.alloc(size + 1);
  const fd = openSync(path, "r");
  let count = 0;
  try {
    while (count < buf.length) {
      const n = readSync(fd, buf, count, buf.length - count, null);
      if (!n) break;
      count += n;
    }
  } finally {
    closeSync(fd);
  }
  const sha256 = createHash("sha256").update(buf.subarray(0, size)).digest("hex");
  if (count !== size || sha256 !== digest) {
    throw new Error(`expected decoded stock DSP 02-05 (${size} B, sha256=${digest.slice(0, 12)}...)`);
  }
  return { size, sha256 };
}

function hex32(v: number): string {
  return `0x${(v >>> 0).toString(16).padStart(8, "0")}`;
}

/* ---- Minimal C674x 32-bit Instruction Encoders for Synthetic Callback Stubs ---- */

export function encNop(count: number): number {
  return (((count - 1) & 0xf) << 13) >>> 0;
}

export function encMvkS1(imm16: number, dst: number): number {
  return (((dst & 31) << 23) | ((imm16 & 0xffff) << 7) | 0x28) >>> 0;
}

export function encMvkhS1(hi16: number, dst: number): number {
  return (((dst & 31) << 23) | ((hi16 & 0xffff) << 7) | 0x68) >>> 0;
}

export function encLdwD1(base: number, ucst5: number, dst: number): number {
  return (((dst & 31) << 23) | ((base & 31) << 18) | ((ucst5 & 31) << 13) | (1 << 9) | 0x64) >>> 0;
}

export function encStwD1(src: number, base: number, ucst5: number): number {
  return (((src & 31) << 23) | ((base & 31) << 18) | ((ucst5 & 31) << 13) | (1 << 9) | 0x74) >>> 0;
}

export function encAddImmL1(scst5: number, src2: number, dst: number): number {
  return (((dst & 31) << 23) | ((src2 & 31) << 18) | ((scst5 & 31) << 13) | 0x0058) >>> 0;
}

export function encBRegS2(src2: number): number {
  return (((src2 & 31) << 18) | 0x00000362) >>> 0;
}

/** Build a caller-saved-only C674x hook stub that increments *(u32*)logBase,
 *  stores the 1-based call ordinal at logBase + 4*orderSlot, optionally saves A4
 *  at logBase + 4*argSlot, and returns via B.S2 B3. */
export function buildOrderStub(logBase: number, orderSlot: number, argSlot?: number): number[] {
  const words: number[] = [
    encMvkS1(logBase & 0xffff, 0),
    encMvkhS1((logBase >>> 16) & 0xffff, 0),
    encLdwD1(0, 0, 1),
    encNop(4),
    encAddImmL1(1, 1, 1),
    encStwD1(1, 0, 0),
    encStwD1(1, 0, orderSlot),
  ];
  if (argSlot !== undefined) {
    words.push(encStwD1(4, 0, argSlot));
  }
  words.push(encBRegS2(3), encNop(5));
  return words;
}

function expectRun(raw: unknown, label: string): C674xRunResult {
  const r = raw as C674xRunResult;
  if (r.status !== 0 || !r.stopped) {
    throw new Error(
      `${label}: expected clean stop, got status=${r.status} stopped=${r.stopped} pc=${r.pc} fault=${r.fault_pc}`,
    );
  }
  return r;
}

/** Verify stock DSP 02-05 runtime routines (dsp_auto_init and dsp_exit) in the C99 C674x core. */
export function checkStockDspRuntime(imagePath: string, binPath = ensureC674xCallBinary()): RuntimeCheckSummary {
  verifyStockDspBin(imagePath);

  const AUTO_INIT = 0x118164e0;
  const DSP_EXIT = 0x118165c0;
  const CINIT_TABLE = 0x11817400;
  const LOCK_DEFAULT_STUB = 0x11817340;
  const C6XABI_ABORT = 0x118173e0;
  const C6XABI_HALT = 0x118173e4;

  const CLEANUP_PTR = 0x1183341c;
  const DTORS_PTR = 0x11833420;
  const LOCK_PTR = 0x11833430;
  const UNLOCK_PTR = 0x11833434;

  const SCRATCH_EMPTY_CINIT = 0x1183f000;
  const LOG_BASE = 0x1183fa00;
  const STUB_LOCK = 0x1183f800;
  const STUB_DTORS = 0x1183f840;
  const STUB_CLEANUP = 0x1183f880;
  const STUB_UNLOCK = 0x1183f8c0;
  const EXIT_STATUS_ARG = 0x13572468;

  const cmds: string[] = [];

  // 1. dsp_auto_init with TI no-cinit sentinel (-1): returns immediately without writes.
  cmds.push(
    "reset",
    `reg A4 0xffffffff`,
    `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 500`,
  );

  // 2. dsp_auto_init with empty .cinit terminator (0): returns immediately without writes.
  cmds.push(
    "reset",
    `write32 ${hex32(SCRATCH_EMPTY_CINIT)} 0x00000000`,
    `reg A4 ${hex32(SCRATCH_EMPTY_CINIT)}`,
    `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 500`,
  );

  // 3. dsp_auto_init on stock dsp_boot_sec5 (0x11817400): full .cinit unpack + byte-for-byte check.
  cmds.push(
    "reset",
    `reg A4 ${hex32(CINIT_TABLE)}`,
    `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 200000`,
    `verify_cinit ${hex32(CINIT_TABLE)} ${hex32(DEFAULT_SP - 0x80)} ${hex32(DEFAULT_SP + 0x10)}`,
    "base_from_work",
  );

  // 4. dsp_exit with .cinit defaults: verify default pointer cells, reach abort -> halt.
  cmds.push(
    "reset",
    `read32 ${hex32(CLEANUP_PTR)}`,
    `read32 ${hex32(DTORS_PTR)}`,
    `read32 ${hex32(LOCK_PTR)}`,
    `read32 ${hex32(UNLOCK_PTR)}`,
    `reg A4 0x00000000`,
    `watch ${hex32(C6XABI_ABORT)}`,
    `run ${hex32(DSP_EXIT)} ${hex32(C6XABI_HALT)} 1000`,
  );

  // 5. dsp_exit with custom lock, dtors, cleanup, and unlock hooks: verify order, arg, and abort -> halt.
  cmds.push("reset");
  const stubs: readonly [number, number[]][] = [
    [STUB_LOCK, buildOrderStub(LOG_BASE, 1)],
    [STUB_DTORS, buildOrderStub(LOG_BASE, 2, 5)],
    [STUB_CLEANUP, buildOrderStub(LOG_BASE, 3)],
    [STUB_UNLOCK, buildOrderStub(LOG_BASE, 4)],
  ];
  for (const [base, words] of stubs) {
    words.forEach((w, idx) => cmds.push(`write32 ${hex32(base + idx * 4)} ${hex32(w)}`));
  }
  for (let i = 0; i < 6; i++) {
    cmds.push(`write32 ${hex32(LOG_BASE + i * 4)} 0x00000000`);
  }
  cmds.push(
    `write32 ${hex32(LOCK_PTR)} ${hex32(STUB_LOCK)}`,
    `write32 ${hex32(DTORS_PTR)} ${hex32(STUB_DTORS)}`,
    `write32 ${hex32(CLEANUP_PTR)} ${hex32(STUB_CLEANUP)}`,
    `write32 ${hex32(UNLOCK_PTR)} ${hex32(STUB_UNLOCK)}`,
    `reg A4 ${hex32(EXIT_STATUS_ARG)}`,
    `watch ${hex32(C6XABI_ABORT)}`,
    `run ${hex32(DSP_EXIT)} ${hex32(C6XABI_HALT)} 2000`,
    `read32 ${hex32(LOG_BASE)}`,
    `read32 ${hex32(LOG_BASE + 4)}`,
    `read32 ${hex32(LOG_BASE + 8)}`,
    `read32 ${hex32(LOG_BASE + 12)}`,
    `read32 ${hex32(LOG_BASE + 16)}`,
    `read32 ${hex32(LOG_BASE + 20)}`,
  );

  const out = runC674xBatch(binPath, imagePath, cmds);
  let idx = 0;

  // 1. Sentinel -1
  const rSentinel = expectRun(out[idx++], "dsp_auto_init(-1)");
  if (rSentinel.b15 !== hex32(DEFAULT_SP)) {
    throw new Error(`dsp_auto_init(-1): SP drift ${rSentinel.b15}`);
  }

  // 2. Empty table
  const rEmpty = expectRun(out[idx++], "dsp_auto_init(empty)");
  if (rEmpty.b15 !== hex32(DEFAULT_SP)) {
    throw new Error(`dsp_auto_init(empty): SP drift ${rEmpty.b15}`);
  }

  // 3. Full .cinit unpack
  const rFull = expectRun(out[idx++], "dsp_auto_init(stock)");
  if (rFull.b15 !== hex32(DEFAULT_SP)) {
    throw new Error(`dsp_auto_init(stock): SP drift ${rFull.b15}`);
  }
  const cinit = out[idx++] as C674xCinitResult;
  if (!cinit.ok || cinit.records !== 152 || cinit.bytes !== 12266 || cinit.mismatches !== 0 || cinit.unexpected_writes !== 0) {
    throw new Error(`dsp_auto_init(stock) .cinit verification failed: ${JSON.stringify(cinit)}`);
  }

  // 4. Default dsp_exit
  const cleanupDefault = (out[idx++] as C674xRead32Result).val;
  const dtorsDefault = (out[idx++] as C674xRead32Result).val;
  const lockDefault = (out[idx++] as C674xRead32Result).val;
  const unlockDefault = (out[idx++] as C674xRead32Result).val;
  if (
    cleanupDefault !== hex32(0) ||
    dtorsDefault !== hex32(0) ||
    lockDefault !== hex32(LOCK_DEFAULT_STUB) ||
    unlockDefault !== hex32(LOCK_DEFAULT_STUB)
  ) {
    throw new Error(
      `dsp_exit .cinit defaults mismatch: cleanup=${cleanupDefault} dtors=${dtorsDefault} lock=${lockDefault} unlock=${unlockDefault}`,
    );
  }
  const rExitDefault = expectRun(out[idx++], "dsp_exit(default)");
  if (!rExitDefault.watch_hit) {
    throw new Error("dsp_exit(default): did not pass through c6xabi_abort before c6xabi_halt");
  }

  // 5. Hooked dsp_exit
  const rExitHooked = expectRun(out[idx++], "dsp_exit(hooks)");
  if (!rExitHooked.watch_hit) {
    throw new Error("dsp_exit(hooks): did not pass through c6xabi_abort before c6xabi_halt");
  }
  const logCount = (out[idx++] as C674xRead32Result).val;
  const ordLock = (out[idx++] as C674xRead32Result).val;
  const ordDtors = (out[idx++] as C674xRead32Result).val;
  const ordCleanup = (out[idx++] as C674xRead32Result).val;
  const ordUnlock = (out[idx++] as C674xRead32Result).val;
  const dtorsArg = (out[idx++] as C674xRead32Result).val;
  if (
    logCount !== hex32(4) ||
    ordLock !== hex32(1) ||
    ordDtors !== hex32(2) ||
    ordCleanup !== hex32(3) ||
    ordUnlock !== hex32(4) ||
    dtorsArg !== hex32(EXIT_STATUS_ARG)
  ) {
    throw new Error(
      `dsp_exit(hooks) trace mismatch: count=${logCount} order=[${ordLock},${ordDtors},${ordCleanup},${ordUnlock}] arg=${dtorsArg}`,
    );
  }

  return {
    cinitRecords: cinit.records,
    cinitBytes: cinit.bytes,
    autoInitCycles: rFull.cycles,
    defaultExitCycles: rExitDefault.cycles,
    hookedExitCycles: rExitHooked.cycles,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const imagePath = process.argv[2];
  if (!imagePath || process.argv.length !== 3) {
    console.error("Usage: node tools/check-dsp-routines.ts <decoded_AH065_V0205.bin>");
    process.exit(2);
  }
  const summary = checkStockDspRuntime(imagePath);
  console.log(
    `DSP 02-05 runtime routines OK (C99 c674x): ` +
      `dsp_auto_init unpacked ${summary.cinitRecords} records (${summary.cinitBytes} B, ${summary.autoInitCycles} cycles); ` +
      `dsp_exit default (${summary.defaultExitCycles} cycles) and 4-hook sequence (${summary.hookedExitCycles} cycles) reached c6xabi_abort -> c6xabi_halt`,
  );
}
