import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadStockProfile } from "./firmware-map.ts";
import { parseToml } from "./toml.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const L2_BASE = 0x11800000;
export const L2_SIZE = 256 * 1024;
export const DEFAULT_RET_SENTINEL = 0x1183ff80;
export const DEFAULT_DP = 0x11835d28;
export const DEFAULT_SP = 0x11835d20;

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

export interface C674xRead16Result {
  addr: string;
  val: string;
}

export interface C674xBoardRunResult {
  status: number;
  total_cycles: number;
  int5_frames: number;
  audio_frame_overruns: number;
  tx_audio_blocks: number;
  emifa_writes: number;
  emifa_sbl_faults: number;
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

export interface MathRtsCheckSummary {
  divdCases: number;
  expCases: number;
  pow10Cases: number;
  log10fCases: number;
}

export interface TablesAndUartCheckSummary {
  rtsPerturbChecks: number;
  dnrScratchActiveWords: number;
  uartRegChecks: number;
}

export interface NearStateAndDnrSummary {
  txBasebandSlots: number;
  agcChecks: number;
  notchQChecks: number;
  dnrAlphaEntries: number;
}

export interface FilterTablesCheckSummary {
  apfTables: number;
  rxIfTables: number;
  biquadTables: number;
}

export function f64ToWords(val: number): [number, number] {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setFloat64(0, val, true);
  return [view.getUint32(0, true), view.getUint32(4, true)];
}

export function wordsToF64(lo: number, hi: number): number {
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(0, lo >>> 0, true);
  view.setUint32(4, hi >>> 0, true);
  return view.getFloat64(0, true);
}

export function wordsToU64(lo: number, hi: number): bigint {
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

export function f64ToU64(val: number): bigint {
  const [lo, hi] = f64ToWords(val);
  return wordsToU64(lo, hi);
}

export function f32ToU32(val: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, val, true);
  return view.getUint32(0, true);
}

export function u32ToF32(bits: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, bits >>> 0, true);
  return view.getFloat32(0, true);
}

function ulpDiff64(got: bigint, expected: bigint): bigint {
  // Ordered integer distance between two finite same-sign IEEE-754 binary64 bit patterns.
  const gotSign = got >> 63n;
  const expSign = expected >> 63n;
  if (gotSign !== expSign) {
    const gotMag = got & 0x7fffffffffffffffn;
    const expMag = expected & 0x7fffffffffffffffn;
    return gotMag + expMag;
  }
  return got >= expected ? got - expected : expected - got;
}

function resolveRustSimDir(): string {
  const explicit = (process.env.FT891_SIM_DIR ?? "").trim();
  if (explicit) {
    const dir = resolve(explicit);
    if (!existsSync(join(dir, "Cargo.toml"))) {
      throw new Error(
        `FT891_SIM_BACKEND=rust requires an ft891-sim checkout at ${dir} (set FT891_SIM_DIR=/path/to/ft891-sim)`,
      );
    }
    return dir;
  }

  const sibling = resolve(ROOT, "..", "ft891-sim");
  if (existsSync(join(sibling, "Cargo.toml"))) {
    return sibling;
  }

  const pinDoc = parseToml(readFileSync(join(ROOT, "data/ft891-sim.toml"), "utf8"));
  const rev = String(pinDoc.rev ?? "").trim();
  if (!/^[0-9a-f]{40}$/.test(rev)) {
    throw new Error(`invalid data/ft891-sim.toml pin: rev=${rev}`);
  }
  const cacheBase = (process.env.XDG_CACHE_HOME ?? "").trim() || join(homedir(), ".cache");
  const dest = join(cacheBase, "ft891-sim", rev);
  if (existsSync(join(dest, "Cargo.toml"))) {
    return dest;
  }
  throw new Error(
    `pinned ft891-sim checkout (${rev.slice(0, 12)}) not found at ${dest}; run \`mise run setup\` (or set FT891_SIM_DIR=/path/to/ft891-sim)`,
  );
}

function ensureRustC674xCallBinary(): string {
  const simDir = resolveRustSimDir();
  const cargo = (process.env.CARGO ?? "").trim() || "cargo";
  const args = ["build", "--quiet", "--message-format=json"];
  const targetDir = (process.env.CARGO_TARGET_DIR ?? "").trim();
  if (targetDir) {
    args.push("--target-dir", resolve(targetDir));
  }
  args.push("--release", "-p", "ft891-sim-cli", "--bin", "c674x-call");
  const proc = spawnSync(cargo, args, {
    cwd: simDir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error) {
    throw new Error(`FT891_SIM_BACKEND=rust failed to launch cargo (${cargo}): ${proc.error.message}`);
  }
  if (proc.status !== 0) {
    throw new Error(`failed to build Rust c674x-call:\n${proc.stderr}`);
  }
  let resolved: string | null = null;
  for (const line of proc.stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const msg = JSON.parse(line) as {
      reason?: string;
      target?: { name?: string; kind?: string[] };
      executable?: string | null;
    };
    if (
      msg.reason === "compiler-artifact" &&
      msg.target?.name === "c674x-call" &&
      Array.isArray(msg.target.kind) &&
      msg.target.kind.includes("bin") &&
      typeof msg.executable === "string" &&
      msg.executable.length > 0
    ) {
      resolved = msg.executable;
    }
  }
  if (!resolved || !existsSync(resolved)) {
    throw new Error("cargo build succeeded but did not emit expected Rust c674x-call binary");
  }
  return resolved;
}

export function ensureC674xCallBinary(): string {
  const backend = (process.env.FT891_SIM_BACKEND ?? "rust").trim().toLowerCase();
  if (backend !== "rust") {
    throw new Error(
      `unsupported FT891_SIM_BACKEND=${backend} (only 'rust' is supported; the simulator lives in rwjblue/ft891-sim)`,
    );
  }
  return ensureRustC674xCallBinary();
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

/** Verify the four remaining TI C6000 math RTS routines (c6xabi_divd, c6xabi_math_log_d [exp],
 *  c6xabi_log10_d [10^x], and c6xabi_log10f) on stock DSP 02-05 in the C99 C674x core. */
export function checkStockDspMathRts(imagePath: string, binPath = ensureC674xCallBinary()): MathRtsCheckSummary {
  verifyStockDspBin(imagePath);

  const AUTO_INIT = 0x118164e0;
  const CINIT_TABLE = 0x11817400;
  const DIVD = 0x1180cfe0;
  const EXP_D = 0x11813ba0; // map label: c6xabi_math_log_d (actual exp(x))
  const POW10_D = 0x118171c0; // map label: c6xabi_log10_d (actual 10^x)
  const LOG10F = 0x118154a0;

  const divdCases: readonly [number, number][] = [
    [1.0, 2.0],
    [355.0, 113.0],
    [-1234.5, 67.89],
    [1e-200, 1e100],
    [1e200, 1e-100],
    [0.0, 5.0],
    [-0.0, 5.0],
    [1.0, 0.0],
    [-1.0, 0.0],
    [0.0, 0.0],
    [Number.POSITIVE_INFINITY, 2.0],
    [2.0, Number.POSITIVE_INFINITY],
    [Number.NaN, 1.0],
  ];
  // Stock TI RTS c6xabi_divd quirk: when A is ordered and B is NaN, the early-exit path
  // returns A unchanged instead of propagating B's NaN.
  const divdDivisorNanCases: readonly [number, number][] = [
    [1.0, Number.NaN],
    [2.5, Number.NaN],
  ];

  const expNormalCases: readonly number[] = [0.0, 1.0, -1.0, 0.5, -0.5, -2.5, 10.0, -10.0, 100.0, -100.0, 709.0];
  const expBoundCases: readonly [number, bigint][] = [
    [1000.0, 0x7fefffffffffffffn], // TI RTS saturates positive overflow to DBL_MAX
    [-709.0, 0x0000000000000000n], // TI RTS flushes deep underflow to +0.0
    [-1000.0, 0x0000000000000000n],
  ];

  const pow10Cases: readonly number[] = [0.0, 1.0, -1.0, 0.5, 2.0, -2.0, -3.0, 0.05 * 20.0, -0.05 * 40.0, 3.5, -10.0];

  const log10fCases: readonly number[] = [
    1.0, 10.0, 100.0, 0.1, 0.001, 2.0, 0.5, Math.PI, 1e-10, 1e10, 32768.0, 0.000125,
  ];
  const log10fPoisons: readonly number[] = [0x00000000, 0xdeadbeef, 0xffffffff];

  const cmds: string[] = [
    // Unpack .cinit constants once into base_l2 so math tables are live.
    "reset",
    `reg A4 ${hex32(CINIT_TABLE)}`,
    `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 200000`,
    "base_from_work",
  ];

  for (const [a, b] of divdCases) {
    const [aLo, aHi] = f64ToWords(a);
    const [bLo, bHi] = f64ToWords(b);
    cmds.push(
      "reset",
      `reg A4 ${hex32(aLo)}`,
      `reg A5 ${hex32(aHi)}`,
      `reg B4 ${hex32(bLo)}`,
      `reg B5 ${hex32(bHi)}`,
      `run ${hex32(DIVD)} ${hex32(DEFAULT_RET_SENTINEL)} 10000`,
    );
  }
  for (const [a, b] of divdDivisorNanCases) {
    const [aLo, aHi] = f64ToWords(a);
    const [bLo, bHi] = f64ToWords(b);
    cmds.push(
      "reset",
      `reg A4 ${hex32(aLo)}`,
      `reg A5 ${hex32(aHi)}`,
      `reg B4 ${hex32(bLo)}`,
      `reg B5 ${hex32(bHi)}`,
      `run ${hex32(DIVD)} ${hex32(DEFAULT_RET_SENTINEL)} 10000`,
    );
  }

  for (const x of expNormalCases) {
    const [xLo, xHi] = f64ToWords(x);
    cmds.push(
      "reset",
      `reg A4 ${hex32(xLo)}`,
      `reg A5 ${hex32(xHi)}`,
      `run ${hex32(EXP_D)} ${hex32(DEFAULT_RET_SENTINEL)} 20000`,
    );
  }
  for (const [x] of expBoundCases) {
    const [xLo, xHi] = f64ToWords(x);
    cmds.push(
      "reset",
      `reg A4 ${hex32(xLo)}`,
      `reg A5 ${hex32(xHi)}`,
      `run ${hex32(EXP_D)} ${hex32(DEFAULT_RET_SENTINEL)} 20000`,
    );
  }

  for (const x of pow10Cases) {
    const [xLo, xHi] = f64ToWords(x);
    cmds.push(
      "reset",
      `reg A4 ${hex32(xLo)}`,
      `reg A5 ${hex32(xHi)}`,
      `run ${hex32(POW10_D)} ${hex32(DEFAULT_RET_SENTINEL)} 20000`,
    );
  }

  for (const x of log10fCases) {
    const xBits = f32ToU32(x);
    for (const poison of log10fPoisons) {
      cmds.push(
        "reset",
        `reg A4 ${hex32(xBits)}`,
        `reg A8 ${hex32(poison)}`,
        `reg A9 ${hex32(poison)}`,
        `run ${hex32(LOG10F)} ${hex32(DEFAULT_RET_SENTINEL)} 5000`,
      );
    }
  }

  const out = runC674xBatch(binPath, imagePath, cmds);
  let idx = 0;

  expectRun(out[idx++], "dsp_auto_init(math setup)");

  // 1. c6xabi_divd: 0-ULP IEEE-754 double division
  for (const [a, b] of divdCases) {
    const r = expectRun(out[idx++], `c6xabi_divd(${a}, ${b})`);
    if (r.b15 !== hex32(DEFAULT_SP)) {
      throw new Error(`c6xabi_divd(${a}, ${b}): SP drift ${r.b15}`);
    }
    const gotBits = wordsToU64(Number(r.a4), Number(r.a5));
    const gotVal = wordsToF64(Number(r.a4), Number(r.a5));
    const expected = a / b;
    if (Number.isNaN(expected)) {
      if (!Number.isNaN(gotVal)) {
        throw new Error(`c6xabi_divd(${a}, ${b}): expected NaN, got ${gotVal}`);
      }
    } else {
      const expBits = f64ToU64(expected);
      if (gotBits !== expBits) {
        throw new Error(
          `c6xabi_divd(${a}, ${b}): got 0x${gotBits.toString(16)} (${gotVal}), expected 0x${expBits.toString(16)} (${expected})`,
        );
      }
    }
  }

  for (const [a, b] of divdDivisorNanCases) {
    const r = expectRun(out[idx++], `c6xabi_divd(${a}, ${b})`);
    if (r.b15 !== hex32(DEFAULT_SP)) {
      throw new Error(`c6xabi_divd(${a}, ${b}): SP drift ${r.b15}`);
    }
    const gotBits = wordsToU64(Number(r.a4), Number(r.a5));
    const wantBits = f64ToU64(a);
    if (gotBits !== wantBits) {
      throw new Error(
        `c6xabi_divd(${a}, ${b}): expected stock A pass-through 0x${wantBits.toString(16)}, got 0x${gotBits.toString(16)}`,
      );
    }
  }

  // 2. c6xabi_math_log_d (actual exp(x))
  for (const x of expNormalCases) {
    const r = expectRun(out[idx++], `c6xabi_math_log_d(${x})`);
    if (r.b15 !== hex32(DEFAULT_SP)) {
      throw new Error(`c6xabi_math_log_d(${x}): SP drift ${r.b15}`);
    }
    const gotBits = wordsToU64(Number(r.a4), Number(r.a5));
    const expBits = f64ToU64(Math.exp(x));
    const ulp = ulpDiff64(gotBits, expBits);
    if (ulp > 1n) {
      throw new Error(
        `c6xabi_math_log_d(${x}): ULP=${ulp} (got 0x${gotBits.toString(16)}, exp 0x${expBits.toString(16)})`,
      );
    }
  }
  for (const [x, wantBits] of expBoundCases) {
    const r = expectRun(out[idx++], `c6xabi_math_log_d(${x})`);
    const gotBits = wordsToU64(Number(r.a4), Number(r.a5));
    if (gotBits !== wantBits) {
      throw new Error(
        `c6xabi_math_log_d(${x}): got 0x${gotBits.toString(16)}, expected 0x${wantBits.toString(16)}`,
      );
    }
  }

  // 3. c6xabi_log10_d (actual exp(x * ln(10)) = 10^x)
  for (const x of pow10Cases) {
    const r = expectRun(out[idx++], `c6xabi_log10_d(${x})`);
    if (r.b15 !== hex32(DEFAULT_SP)) {
      throw new Error(`c6xabi_log10_d(${x}): SP drift ${r.b15}`);
    }
    const gotBits = wordsToU64(Number(r.a4), Number(r.a5));
    const expBits = f64ToU64(Math.exp(x * Math.LN10));
    const ulp = ulpDiff64(gotBits, expBits);
    if (ulp > 1n) {
      throw new Error(
        `c6xabi_log10_d(${x}): ULP=${ulp} vs exp(x*ln(10)) (got 0x${gotBits.toString(16)}, exp 0x${expBits.toString(16)})`,
      );
    }
  }

  // 4. c6xabi_log10f: 0-ULP float32 + A8/A9 scratch invariance + FMCR invariance
  for (const x of log10fCases) {
    const expectedBits = f32ToU32(Math.fround(Math.log10(Math.fround(x))));
    const results: C674xRunResult[] = [];
    for (const poison of log10fPoisons) {
      const r = expectRun(out[idx++], `c6xabi_log10f(${x}, A8=${hex32(poison)})`);
      if (r.b15 !== hex32(DEFAULT_SP)) {
        throw new Error(`c6xabi_log10f(${x}): SP drift ${r.b15}`);
      }
      results.push(r);
    }
    for (const r of results) {
      const gotBits = Number(r.a4) >>> 0;
      if (gotBits !== expectedBits) {
        throw new Error(
          `c6xabi_log10f(${x}): got ${hex32(gotBits)} (${u32ToF32(gotBits)}), expected ${hex32(expectedBits)}`,
        );
      }
      if (r.fmcr !== results[0].fmcr) {
        throw new Error(`c6xabi_log10f(${x}): FMCR drifted across A8 poisons (${r.fmcr} vs ${results[0].fmcr})`);
      }
    }
  }

  return {
    divdCases: divdCases.length + divdDivisorNanCases.length,
    expCases: expNormalCases.length + expBoundCases.length,
    pow10Cases: pow10Cases.length,
    log10fCases: log10fCases.length * log10fPoisons.length,
  };
}

/** Verify stock DSP 02-05 C6x ABI RTS tables, DNR scratch buffer, and UART opcode
 *  register/consumer links in the Rust ft891-sim C674x core. */
export function checkStockDspTablesAndUart(
  imagePath: string,
  binPath = ensureC674xCallBinary(),
): TablesAndUartCheckSummary {
  verifyStockDspBin(imagePath);

  const AUTO_INIT = 0x118164e0;
  const CINIT_TABLE = 0x11817400;
  const DSP_EXIT = 0x118165c0;
  const C6XABI_ABORT = 0x118173e0;
  const C6XABI_HALT = 0x118173e4;
  const DIVD = 0x1180cfe0;
  const EXP_D = 0x11813ba0;
  const POW10F = 0x118151ac;
  const EXPF = 0x11815360;
  const DNR_INIT = 0x1180d800;
  const DNR_UPDATE = 0x1180da0c;
  const AGC_UPDATE = 0x11807a48;
  const AF_CHAIN_INIT = 0x118119a0;
  const TX_BASEBAND_INIT = 0x1180b840;
  const TX_PROC_INIT = 0x1180a044;
  const TX_EQ_INIT = 0x118111c4;
  const TX_PASSBAND_UPDATE = 0x11813164;
  const DVS_INIT = 0x1180af44;
  const TX_BASEBAND_RUN = 0x1180b8b0;

  const POW10F_COEFF_ADDRS = [0x1181ebb0, 0x1181ebb4, 0x1181ebb8] as const;
  const EXPF_COEFF_ADDRS = [0x1181ebc0, 0x1181ebc4, 0x1181ebc8] as const;
  const LOG_D_POLY_NUM_ADDRS = [0x1183338c, 0x11833394, 0x1183339c] as const;
  const LOG_D_POLY_DEN_ADDRS = [0x118333a4, 0x118333ac, 0x118333b4] as const;
  const ATEXIT_HEAD = 0x11833424;
  const DIVD_SEEDS_LO = 0x11833438;
  const DIVD_SEEDS_HI = 0x1183343c;

  const REG_TX_RX_STATE = 0x1183202c;
  const REG_AGC_DELAY = 0x1183208c;
  const REG_DNR_LEVEL = 0x11832096;
  const REG_TX_MODE = 0x118320ae;
  const REG_TX_PASSBAND = 0x118320b6;
  const REG_TX_TONE = 0x118320c2;
  const REG_VALID_MASK_10 = 0x1183212c;
  const AGC_ENABLE = 0x11832084;
  const AGC_DELAY_CACHE = 0x11833006;
  const AF_DELAY_RING_MODE = 0x11835e98;
  const DNR_SCRATCH_BASE = 0x118301d8;
  const RX_STAGE_BUF = 0x118264a0;
  const TX_SCRATCH_BUF = 0x11825ea0;

  const cmds: string[] = [
    "reset",
    `reg A4 ${hex32(CINIT_TABLE)}`,
    `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 200000`,
    "base_from_work",
  ];

  // 1. c6xabi_pow10f_poly_coeffs (+24/+28/+32) perturbation check
  const pow10In = f32ToU32(1.234);
  cmds.push("reset", `reg A4 ${hex32(pow10In)}`, `run ${hex32(POW10F)} ${hex32(DEFAULT_RET_SENTINEL)} 5000`);
  for (const addr of POW10F_COEFF_ADDRS) {
    cmds.push(
      "reset",
      `write32 ${hex32(addr)} ${hex32(f32ToU32(10.0))}`,
      `reg A4 ${hex32(pow10In)}`,
      `run ${hex32(POW10F)} ${hex32(DEFAULT_RET_SENTINEL)} 5000`,
    );
  }

  // 2. c6xabi_expf_poly_coeffs (+4/+8/+12) perturbation check
  const expfIn = f32ToU32(2.75);
  cmds.push("reset", `reg A4 ${hex32(expfIn)}`, `run ${hex32(EXPF)} ${hex32(DEFAULT_RET_SENTINEL)} 5000`);
  for (const addr of EXPF_COEFF_ADDRS) {
    cmds.push(
      "reset",
      `write32 ${hex32(addr)} ${hex32(f32ToU32(10.0))}`,
      `reg A4 ${hex32(expfIn)}`,
      `run ${hex32(EXPF)} ${hex32(DEFAULT_RET_SENTINEL)} 5000`,
    );
  }

  // 3. c6xabi_log_d_poly_num (3 doubles) & c6xabi_log_d_poly_den (3 doubles) perturbation checks
  const [oneLo, oneHi] = f64ToWords(1.0);
  cmds.push(
    "reset",
    `reg A4 ${hex32(oneLo)}`,
    `reg A5 ${hex32(oneHi)}`,
    `run ${hex32(EXP_D)} ${hex32(DEFAULT_RET_SENTINEL)} 20000`,
  );
  for (const addr of [...LOG_D_POLY_NUM_ADDRS, ...LOG_D_POLY_DEN_ADDRS]) {
    cmds.push(
      "reset",
      `write32 ${hex32(addr)} 0x00000000`,
      `reg A4 ${hex32(oneLo)}`,
      `reg A5 ${hex32(oneHi)}`,
      `run ${hex32(EXP_D)} ${hex32(DEFAULT_RET_SENTINEL)} 20000`,
    );
  }

  // 4. c6xabi_atexit_head: unpacked non-zero sentinel + zeroed sentinel both reach abort -> halt
  cmds.push(
    "reset",
    `read32 ${hex32(ATEXIT_HEAD)}`,
    `write32 ${hex32(ATEXIT_HEAD)} 0x00000000`,
    `reg A4 0x00000000`,
    `watch ${hex32(C6XABI_ABORT)}`,
    `run ${hex32(DSP_EXIT)} ${hex32(C6XABI_HALT)} 1000`,
  );

  // 5. c6xabi_rts_const_3438 (8-byte c6xabi_divd reciprocal seed table): verify all 8 byte indices
  //    (top 3 divisor fraction bits 0..7) by perturbing the owning 32-bit half to 0x01010101.
  const [nLo, nHi] = f64ToWords(355.0);
  for (let seedIdx = 0; seedIdx < 8; seedIdx++) {
    const divisor = 1.0 + (seedIdx + 0.5) / 8.0;
    const [dLo, dHi] = f64ToWords(divisor);
    const seedAddr = seedIdx < 4 ? DIVD_SEEDS_LO : DIVD_SEEDS_HI;
    cmds.push(
      "reset",
      `reg A4 ${hex32(nLo)}`,
      `reg A5 ${hex32(nHi)}`,
      `reg B4 ${hex32(dLo)}`,
      `reg B5 ${hex32(dHi)}`,
      `run ${hex32(DIVD)} ${hex32(DEFAULT_RET_SENTINEL)} 10000`,
      "reset",
      `write32 ${hex32(seedAddr)} 0x01010101`,
      `reg A4 ${hex32(nLo)}`,
      `reg A5 ${hex32(nHi)}`,
      `reg B4 ${hex32(dLo)}`,
      `reg B5 ${hex32(dHi)}`,
      `run ${hex32(DIVD)} ${hex32(DEFAULT_RET_SENTINEL)} 10000`,
    );
  }

  // 6. dsp_dnr_scratch_buf: populated with finite non-zero floats after dsp_dnr_init + 3 active dsp_dnr_update calls
  cmds.push("reset", `run ${hex32(DNR_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 50000`, `write16 ${hex32(REG_DNR_LEVEL)} 0x0005`);
  for (let k = 0; k < 48; k++) {
    cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(Math.sin(k * 0.35) * 0.4 + 0.1))}`);
  }
  for (let pass = 0; pass < 3; pass++) {
    cmds.push(`reg A4 ${hex32(RX_STAGE_BUF)}`, `run ${hex32(DNR_UPDATE)} ${hex32(DEFAULT_RET_SENTINEL)} 250000`);
  }
  const dnrScratchProbeAddrs = [DNR_SCRATCH_BASE, DNR_SCRATCH_BASE + 4, DNR_SCRATCH_BASE + 40] as const;
  for (const addr of dnrScratchProbeAddrs) {
    cmds.push(`read32 ${hex32(addr)}`);
  }

  // 7. dsp_reg_agc_delay (0x40): read and cached into 0x11833006 by dsp_agc_update
  for (const delayVal of [10, 200]) {
    cmds.push(
      "reset",
      `write16 ${hex32(AGC_ENABLE)} 0x0001`,
      `write16 ${hex32(REG_AGC_DELAY)} ${hex32(delayVal)}`,
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      `run ${hex32(AGC_UPDATE)} ${hex32(DEFAULT_RET_SENTINEL)} 50000`,
      `read16 ${hex32(AGC_DELAY_CACHE)}`,
    );
  }

  // 8. dsp_reg_tx_tone (0x5b): read and latched into dsp_af_delay_ring_mode (0x11835e98) by dsp_tx_baseband_run
  for (const toneVal of [7, 19]) {
    cmds.push(
      "reset",
      `write16 ${hex32(REG_TX_MODE)} 0x0001`,
      `write16 ${hex32(REG_TX_PASSBAND)} 0x0000`,
      `write16 ${hex32(REG_TX_TONE)} ${hex32(toneVal)}`,
      `run ${hex32(AF_CHAIN_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `run ${hex32(TX_BASEBAND_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `run ${hex32(TX_PROC_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `run ${hex32(TX_EQ_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `run ${hex32(TX_PASSBAND_UPDATE)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `run ${hex32(DVS_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 100000`,
      `reg A4 ${hex32(TX_SCRATCH_BUF)}`,
      `reg B4 ${hex32(TX_SCRATCH_BUF + 0x80)}`,
      `reg A6 ${hex32(TX_SCRATCH_BUF + 0x100)}`,
      `run ${hex32(TX_BASEBAND_RUN)} ${hex32(DEFAULT_RET_SENTINEL)} 200000`,
      `read16 ${hex32(AF_DELAY_RING_MODE)}`,
    );
  }

  // 9. Full DspBoard UART0 write check for opcode 0x10 (dsp_reg_tx_rx_state), 0x40 (agc_delay), 0x5b (tx_tone)
  cmds.push(
    "board_reset",
    "board_rx_unmuted 1",
    "board_default_uart",
    "board_uart_cmd txrx1 100100 1",
    "board_uart_cmd agcdel 400a00 1",
    "board_uart_cmd txtone 5b0700 1",
    "board_run 12 4000000 100",
    `board_read16 ${hex32(REG_VALID_MASK_10)}`,
    `board_read16 ${hex32(REG_TX_RX_STATE)}`,
    `board_read16 ${hex32(REG_AGC_DELAY)}`,
    `board_read16 ${hex32(REG_TX_TONE)}`,
  );

  const out = runC674xBatch(binPath, imagePath, cmds);
  let idx = 0;

  expectRun(out[idx++], "dsp_auto_init(tables setup)");

  let rtsPerturbChecks = 0;

  // 1. pow10f_poly_coeffs
  const powBase = expectRun(out[idx++], "c6xabi_pow10f(1.234)");
  const powBaseVal = u32ToF32(Number(powBase.a4));
  if (Math.abs(powBaseVal - 10 ** 1.234) > 1e-4) {
    throw new Error(`c6xabi_pow10f(1.234) out of tolerance: got ${powBaseVal}`);
  }
  for (const addr of POW10F_COEFF_ADDRS) {
    const r = expectRun(out[idx++], `c6xabi_pow10f perturb ${hex32(addr)}`);
    if (r.a4 === powBase.a4) {
      throw new Error(`c6xabi_pow10f_poly_coeffs perturb at ${hex32(addr)} did not affect output`);
    }
    rtsPerturbChecks++;
  }

  // 2. expf_poly_coeffs
  const expfBase = expectRun(out[idx++], "c6xabi_expf(2.75)");
  const expfBaseVal = u32ToF32(Number(expfBase.a4));
  if (Math.abs(expfBaseVal - Math.exp(2.75)) > 1e-4) {
    throw new Error(`c6xabi_expf(2.75) out of tolerance: got ${expfBaseVal}`);
  }
  for (const addr of EXPF_COEFF_ADDRS) {
    const r = expectRun(out[idx++], `c6xabi_expf perturb ${hex32(addr)}`);
    if (r.a4 === expfBase.a4) {
      throw new Error(`c6xabi_expf_poly_coeffs perturb at ${hex32(addr)} did not affect output`);
    }
    rtsPerturbChecks++;
  }

  // 3. c6xabi_log_d_poly_num & den
  const expDBase = expectRun(out[idx++], "c6xabi_math_log_d(1.0)");
  const expDBaseBits = wordsToU64(Number(expDBase.a4), Number(expDBase.a5));
  for (const addr of [...LOG_D_POLY_NUM_ADDRS, ...LOG_D_POLY_DEN_ADDRS]) {
    const r = expectRun(out[idx++], `c6xabi_math_log_d perturb ${hex32(addr)}`);
    const bits = wordsToU64(Number(r.a4), Number(r.a5));
    if (bits === expDBaseBits) {
      throw new Error(`c6xabi_log_d_poly perturb at ${hex32(addr)} did not affect output`);
    }
    rtsPerturbChecks++;
  }

  // 4. c6xabi_atexit_head
  const atexitDefault = (out[idx++] as C674xRead32Result).val;
  if (atexitDefault !== "0x00000001") {
    throw new Error(`c6xabi_atexit_head .cinit default mismatch: got ${atexitDefault}`);
  }
  const rExitZeroAtexit = expectRun(out[idx++], "dsp_exit(atexit_head=0)");
  if (!rExitZeroAtexit.watch_hit) {
    throw new Error("dsp_exit(atexit_head=0): did not pass through c6xabi_abort before c6xabi_halt");
  }
  rtsPerturbChecks++;

  // 5. c6xabi_rts_const_3438 (divd reciprocal seed table)
  for (let seedIdx = 0; seedIdx < 8; seedIdx++) {
    const base = expectRun(out[idx++], `c6xabi_divd(seed ${seedIdx} base)`);
    const pert = expectRun(out[idx++], `c6xabi_divd(seed ${seedIdx} perturb)`);
    const baseBits = wordsToU64(Number(base.a4), Number(base.a5));
    const pertBits = wordsToU64(Number(pert.a4), Number(pert.a5));
    if (baseBits === pertBits) {
      throw new Error(`c6xabi_rts_const_3438 seed index ${seedIdx} perturb did not affect c6xabi_divd output`);
    }
    rtsPerturbChecks++;
  }

  // 6. dsp_dnr_scratch_buf
  expectRun(out[idx++], "dsp_dnr_init");
  for (let pass = 0; pass < 3; pass++) {
    expectRun(out[idx++], `dsp_dnr_update pass ${pass + 1}`);
  }
  let dnrScratchActiveWords = 0;
  for (const addr of dnrScratchProbeAddrs) {
    const val = Number((out[idx++] as C674xRead32Result).val);
    const f = u32ToF32(val);
    if (!Number.isFinite(f) || val === 0) {
      throw new Error(`dsp_dnr_scratch_buf at ${hex32(addr)} was not populated with a finite non-zero float (${hex32(val)})`);
    }
    dnrScratchActiveWords++;
  }

  // 7. dsp_reg_agc_delay
  let uartRegChecks = 0;
  for (const expectedDelay of [10, 200]) {
    expectRun(out[idx++], `dsp_agc_update(delay=${expectedDelay})`);
    const cached = Number((out[idx++] as C674xRead16Result).val);
    if (cached !== expectedDelay) {
      throw new Error(`dsp_reg_agc_delay cache mismatch: got ${cached}, expected ${expectedDelay}`);
    }
    uartRegChecks++;
  }

  // 8. dsp_reg_tx_tone
  for (const expectedTone of [7, 19]) {
    for (const initName of ["af_chain", "tx_baseband", "tx_proc", "tx_eq", "tx_passband", "dvs"]) {
      expectRun(out[idx++], `tx init ${initName} (tone=${expectedTone})`);
    }
    expectRun(out[idx++], `dsp_tx_baseband_run(tone=${expectedTone})`);
    const latched = Number((out[idx++] as C674xRead16Result).val);
    if (latched !== expectedTone) {
      throw new Error(`dsp_reg_tx_tone latch mismatch: got ${latched}, expected ${expectedTone}`);
    }
    uartRegChecks++;
  }

  // 9. DspBoard UART0 writes
  const boardRun = out[idx++] as C674xBoardRunResult;
  if (boardRun.status !== 0 || boardRun.int5_frames < 12) {
    throw new Error(`board_run UART register check failed: ${JSON.stringify(boardRun)}`);
  }
  const mask10 = Number((out[idx++] as C674xRead16Result).val);
  const regTxRx = Number((out[idx++] as C674xRead16Result).val);
  const regAgcDelay = Number((out[idx++] as C674xRead16Result).val);
  const regTxTone = Number((out[idx++] as C674xRead16Result).val);
  if (mask10 !== 1 || regTxRx !== 1 || regAgcDelay !== 10 || regTxTone !== 7) {
    throw new Error(
      `DspBoard UART register check mismatch: mask10=${mask10} txRx=${regTxRx} agcDelay=${regAgcDelay} txTone=${regTxTone}`,
    );
  }
  uartRegChecks += 3;

  return { rtsPerturbChecks, dnrScratchActiveWords, uartRegChecks };
}

/** Verify stock DSP 02-05 near-data runtime state (TX baseband, RX AGC, RX IF mode latch,
 *  IF manual notch Q parameters) and all 16 entries of dsp_dnr_alpha_table in ft891-sim. */
export function checkStockDspNearStateAndDnr(
  imagePath: string,
  binPath = ensureC674xCallBinary(),
): NearStateAndDnrSummary {
  verifyStockDspBin(imagePath);

  const AUTO_INIT = 0x118164e0;
  const CINIT_TABLE = 0x11817400;
  const AF_CHAIN_INIT = 0x118119a0;
  const TX_BASEBAND_INIT = 0x1180b840;
  const TX_PROC_INIT = 0x1180a044;
  const TX_EQ_INIT = 0x118111c4;
  const TX_PASSBAND_UPDATE = 0x11813164;
  const DVS_INIT = 0x1180af44;
  const TX_BASEBAND_RUN = 0x1180b8b0;
  const AGC_INIT = 0x11808194;
  const AGC_UPDATE = 0x11807a48;
  const AGC_PWM_OUTPUT = 0x118077a0;
  const EPWM1_SET_DUTY = 0x11814e60;
  const RX_IF_FILTER_INIT = 0x11803a0c;
  const RX_IF_FILTER_RUN = 0x118037ec;
  const MANUAL_NOTCH_INIT = 0x1180b694;
  const MANUAL_NOTCH_UPDATE = 0x1180afc0;
  const DNR_INIT = 0x1180d800;
  const DNR_UPDATE = 0x1180da0c;

  const TX_SCRATCH_BUF = 0x11825ea0;
  const RX_STAGE_BUF = 0x118264a0;
  const REG_RX_MODE = 0x1183206e;
  const REG_MANUAL_NOTCH = 0x11832082;
  const REG_AGC_ENABLE = 0x11832084;
  const REG_AGC_ATTEN = 0x11832086;
  const REG_BAND_GAIN = 0x11832088;
  const REG_AGC_DELAY = 0x1183208c;
  const REG_DNR_LEVEL = 0x11832096;
  const REG_TX_MODE = 0x118320ae;
  const REG_TX_PASSBAND = 0x118320b6;
  const REG_TX_TONE = 0x118320c2;
  const MANUAL_NOTCH_BANK1_COEFF = 0x1183253c;
  const DNR_ALPHA_TABLE = 0x1181e9c8;

  const TX_BB_LEVEL_PREV = 0x11835d34;
  const TX_BB_GAIN_CUR = 0x11835d38;
  const TX_BB_GAIN_RATIO = 0x11835d3c;
  const TX_BB_RMS_FAST = 0x11835d44;
  const TX_BB_RMS_SLOW = 0x11835d4c;
  const AGC_GAIN_SCALE = 0x11835d80;
  const AGC_PWM_SCALE = 0x11835d84;
  const AGC_THRESH_LEVEL = 0x11835d88;
  const AGC_PWM_FILTERED = 0x11835d94;
  const AGC_ATTACK_COEFF = 0x11835d98;
  const AGC_DECAY_COEFF = 0x11835d9c;
  const RX_IF_LAST_CMD_MODE = 0x11835e08;
  const MANUAL_NOTCH_Q_WIDE = 0x11835e40;
  const MANUAL_NOTCH_Q_NARROW = 0x11835e44;
  const SPI1_AGC_LEVEL_FLOAT = 0x11835e68;
  const DNR_ALPHA_COEFF = 0x11835eb8;

  const call = (pc: number, maxCycles = 200000): string[] => [
    `reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`,
    `run ${hex32(pc)} ${hex32(DEFAULT_RET_SENTINEL)} ${maxCycles}`,
  ];

  const cmds: string[] = [
    "reset",
    `reg A4 ${hex32(CINIT_TABLE)}`,
    ...call(AUTO_INIT, 200000),
    "base_from_work",
  ];

  // 1. TX baseband near-data slots: AM (mode 5) populates rms_fast; FM (mode 6) populates rms_slow;
  //    both populate level_prev, gain_cur, and gain_ratio across 20 blocks (>64-sample ring).
  for (const mode of [5, 6] as const) {
    cmds.push(
      "reset",
      `write16 ${hex32(REG_TX_MODE)} ${hex32(mode)}`,
      `write16 ${hex32(REG_TX_PASSBAND)} 0x0000`,
      `write16 ${hex32(REG_TX_TONE)} 0x0000`,
      ...call(AF_CHAIN_INIT, 100000),
      ...call(TX_BASEBAND_INIT, 100000),
      ...call(TX_PROC_INIT, 100000),
      ...call(TX_EQ_INIT, 100000),
      ...call(TX_PASSBAND_UPDATE, 100000),
      ...call(DVS_INIT, 100000),
    );
    for (let k = 0; k < 32; k++) {
      cmds.push(`write32 ${hex32(TX_SCRATCH_BUF + 4 * k)} ${hex32(f32ToU32(4.0 * Math.sin(k * 0.45) + 0.5))}`);
    }
    for (let blk = 0; blk < 20; blk++) {
      cmds.push(
        `reg A4 ${hex32(TX_SCRATCH_BUF)}`,
        `reg B4 ${hex32(TX_SCRATCH_BUF + 0x80)}`,
        `reg A6 ${hex32(TX_SCRATCH_BUF + 0x100)}`,
        ...call(TX_BASEBAND_RUN, 200000),
      );
    }
    cmds.push(
      `read32 ${hex32(TX_BB_LEVEL_PREV)}`,
      `read32 ${hex32(TX_BB_GAIN_CUR)}`,
      `read32 ${hex32(TX_BB_GAIN_RATIO)}`,
      `read32 ${hex32(TX_BB_RMS_FAST)}`,
      `read32 ${hex32(TX_BB_RMS_SLOW)}`,
    );
  }

  // 2. RX AGC near-data slots: baseline + perturbations of gain_scale, thresh_level, pwm_scale,
  //    plus non-zero SPI1 ADC float driving decay_coeff.
  const agcCases: readonly { label: string; perturbAddr: number; perturbVal: number; spi1Level: number }[] = [
    { label: "base", perturbAddr: 0, perturbVal: 0, spi1Level: 0.0 },
    { label: "gain_scale", perturbAddr: AGC_GAIN_SCALE, perturbVal: f32ToU32(2.5), spi1Level: 0.0 },
    { label: "thresh_level", perturbAddr: AGC_THRESH_LEVEL, perturbVal: f32ToU32(0.2), spi1Level: 0.0 },
    { label: "pwm_scale", perturbAddr: AGC_PWM_SCALE, perturbVal: f32ToU32(200.0), spi1Level: 0.0 },
    { label: "spi1_decay", perturbAddr: 0, perturbVal: 0, spi1Level: 512.0 },
  ];
  for (const c of agcCases) {
    cmds.push("reset", ...call(AGC_INIT, 50000));
    if (c.perturbAddr !== 0) {
      cmds.push(`write32 ${hex32(c.perturbAddr)} ${hex32(c.perturbVal)}`);
    }
    if (c.spi1Level !== 0.0) {
      cmds.push(`write32 ${hex32(SPI1_AGC_LEVEL_FLOAT)} ${hex32(f32ToU32(c.spi1Level))}`);
    }
    cmds.push(
      `write16 ${hex32(REG_AGC_ENABLE)} 0x0001`,
      `write16 ${hex32(REG_AGC_ATTEN)} 0x00c8`,
      `write16 ${hex32(REG_BAND_GAIN)} 0x00c8`,
      `write16 ${hex32(REG_AGC_DELAY)} 0x0032`,
    );
    for (let k = 0; k < 48; k++) {
      cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(0.8 * Math.sin(k * 0.3)))}`);
    }
    cmds.push(
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      ...call(AGC_UPDATE, 100000),
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      ...call(AGC_UPDATE, 100000),
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      `reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`,
      `run ${hex32(AGC_PWM_OUTPUT)} ${hex32(EPWM1_SET_DUTY)} 100000`,
      `read32 ${hex32(AGC_PWM_FILTERED)}`,
      `read32 ${hex32(AGC_ATTACK_COEFF)}`,
      `read32 ${hex32(AGC_DECAY_COEFF)}`,
    );
  }

  // 3. dsp_rx_if_filter_last_cmd_mode (0x11835e08): latched to 2 by dsp_rx_if_filter_run on FM mode 6.
  cmds.push(
    "reset",
    ...call(RX_IF_FILTER_INIT, 100000),
    `write16 ${hex32(REG_RX_MODE)} 0x0006`,
    `write16 ${hex32(RX_IF_LAST_CMD_MODE)} 0x0099`,
    `reg A4 ${hex32(RX_STAGE_BUF)}`,
    ...call(RX_IF_FILTER_RUN, 200000),
    `read16 ${hex32(RX_IF_LAST_CMD_MODE)}`,
  );

  // 4. dsp_manual_notch_q_wide & dsp_manual_notch_q_narrow orthogonal sensitivity checks.
  for (const cmdWord of [0x0064, 0x1064] as const) {
    for (const pAddr of [0, MANUAL_NOTCH_Q_WIDE, MANUAL_NOTCH_Q_NARROW] as const) {
      cmds.push("reset");
      if (pAddr !== 0) {
        cmds.push(`write32 ${hex32(pAddr)} ${hex32(f32ToU32(0.9))}`);
      }
      cmds.push(
        ...call(MANUAL_NOTCH_INIT, 50000),
        `write16 ${hex32(REG_MANUAL_NOTCH)} ${hex32(cmdWord)}`,
        ...call(MANUAL_NOTCH_UPDATE, 100000),
        `read32 ${hex32(MANUAL_NOTCH_BANK1_COEFF)}`,
      );
    }
  }

  // 5. dsp_dnr_alpha_table (16 float entries): verify every level 0..15 loads exact table word into dsp_dnr_alpha_coeff.
  for (let lvl = 0; lvl < 16; lvl++) {
    cmds.push(
      "reset",
      ...call(DNR_INIT, 50000),
      `write16 ${hex32(REG_DNR_LEVEL)} ${hex32(lvl)}`,
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      ...call(DNR_UPDATE, 250000),
      `read32 ${hex32(DNR_ALPHA_COEFF)}`,
      `read32 ${hex32(DNR_ALPHA_TABLE + 4 * lvl)}`,
    );
  }

  const out = runC674xBatch(binPath, imagePath, cmds);
  let idx = 0;

  expectRun(out[idx++], "dsp_auto_init(near state setup)");

  // 1. Verify TX baseband 5 near-data slots
  const expectPosFinite = (raw: unknown, label: string): number => {
    const val = Number((raw as C674xRead32Result).val);
    const f = u32ToF32(val);
    if (!Number.isFinite(f) || f <= 0) {
      throw new Error(`${label}: expected positive finite float, got ${hex32(val)} (${f})`);
    }
    return f;
  };
  for (const mode of [5, 6] as const) {
    for (let k = 0; k < 6; k++) expectRun(out[idx++], `tx_bb mode ${mode} init ${k}`);
    for (let blk = 0; blk < 20; blk++) expectRun(out[idx++], `tx_bb mode ${mode} block ${blk}`);
    expectPosFinite(out[idx++], `mode ${mode} dsp_tx_baseband_level_prev`);
    expectPosFinite(out[idx++], `mode ${mode} dsp_tx_baseband_gain_cur`);
    expectPosFinite(out[idx++], `mode ${mode} dsp_tx_baseband_gain_ratio`);
    const rmsFast = Number((out[idx++] as C674xRead32Result).val);
    const rmsSlow = Number((out[idx++] as C674xRead32Result).val);
    if (mode === 5) {
      if (!Number.isFinite(u32ToF32(rmsFast)) || u32ToF32(rmsFast) <= 0) {
        throw new Error(`mode 5 dsp_tx_baseband_rms_fast expected > 0, got ${hex32(rmsFast)}`);
      }
      if (rmsSlow !== 0) {
        throw new Error(`mode 5 dsp_tx_baseband_rms_slow expected 0, got ${hex32(rmsSlow)}`);
      }
    } else {
      if (rmsFast !== 0) {
        throw new Error(`mode 6 dsp_tx_baseband_rms_fast expected 0, got ${hex32(rmsFast)}`);
      }
      if (!Number.isFinite(u32ToF32(rmsSlow)) || u32ToF32(rmsSlow) <= 0) {
        throw new Error(`mode 6 dsp_tx_baseband_rms_slow expected > 0, got ${hex32(rmsSlow)}`);
      }
    }
  }

  // 2. Verify RX AGC 6 near-data slots
  const agcRes: Record<string, { duty: number; pwmFilt: string; attack: string; decay: string }> = {};
  for (const c of agcCases) {
    expectRun(out[idx++], `agc(${c.label}) init`);
    expectRun(out[idx++], `agc(${c.label}) update 1`);
    expectRun(out[idx++], `agc(${c.label}) update 2`);
    const pwmRun = expectRun(out[idx++], `agc(${c.label}) pwm_output -> epwm1_set_duty`);
    const pwmFilt = (out[idx++] as C674xRead32Result).val;
    const attack = (out[idx++] as C674xRead32Result).val;
    const decay = (out[idx++] as C674xRead32Result).val;
    agcRes[c.label] = { duty: Number(pwmRun.a4), pwmFilt, attack, decay };
  }
  const agcBase = agcRes.base;
  if (u32ToF32(Number(agcBase.pwmFilt)) <= 0 || u32ToF32(Number(agcBase.attack)) <= 0) {
    throw new Error(`AGC base outputs unexpected: ${JSON.stringify(agcBase)}`);
  }
  if (agcRes.gain_scale.pwmFilt === agcBase.pwmFilt || agcRes.gain_scale.attack === agcBase.attack) {
    throw new Error("dsp_agc_gain_scale perturb did not alter AGC outputs");
  }
  if (agcRes.thresh_level.pwmFilt === agcBase.pwmFilt || agcRes.thresh_level.attack === agcBase.attack) {
    throw new Error("dsp_agc_thresh_level perturb did not alter AGC outputs");
  }
  if (agcRes.pwm_scale.duty === agcBase.duty) {
    throw new Error(`dsp_agc_pwm_scale perturb did not alter epwm1_set_duty A4 (${agcBase.duty})`);
  }
  if (agcRes.spi1_decay.decay === agcBase.decay || u32ToF32(Number(agcRes.spi1_decay.decay)) <= 1.0) {
    throw new Error(`dsp_agc_decay_coeff did not respond to SPI1 ADC level (${agcRes.spi1_decay.decay})`);
  }

  // 3. Verify dsp_rx_if_filter_last_cmd_mode
  expectRun(out[idx++], "dsp_rx_if_filter_init");
  expectRun(out[idx++], "dsp_rx_if_filter_run(mode=6)");
  const lastMode = Number((out[idx++] as C674xRead16Result).val);
  if (lastMode !== 2) {
    throw new Error(`dsp_rx_if_filter_last_cmd_mode expected 2 on FM mode 6, got ${lastMode}`);
  }

  // 4. Verify manual notch Q wide vs narrow orthogonal selection
  for (const cmdWord of [0x0064, 0x1064] as const) {
    const vals: string[] = [];
    for (let k = 0; k < 3; k++) {
      expectRun(out[idx++], `manual_notch_init(${hex32(cmdWord)})`);
      expectRun(out[idx++], `manual_notch_update(${hex32(cmdWord)})`);
      vals.push((out[idx++] as C674xRead32Result).val);
    }
    const [baseCoeff, widePert, narrowPert] = vals;
    if (cmdWord === 0x0064) {
      if (widePert !== baseCoeff || narrowPert === baseCoeff) {
        throw new Error(`manual notch 0x0064 expected narrow Q sensitivity only: ${vals.join(", ")}`);
      }
    } else if (widePert === baseCoeff || narrowPert !== baseCoeff) {
      throw new Error(`manual notch 0x1064 expected wide Q sensitivity only: ${vals.join(", ")}`);
    }
  }

  // 5. Verify all 16 dsp_dnr_alpha_table entries
  let dnrAlphaEntries = 0;
  for (let lvl = 0; lvl < 16; lvl++) {
    expectRun(out[idx++], `dnr_init(lvl=${lvl})`);
    expectRun(out[idx++], `dnr_update(lvl=${lvl})`);
    const loaded = (out[idx++] as C674xRead32Result).val;
    const tableVal = (out[idx++] as C674xRead32Result).val;
    if (loaded !== tableVal) {
      throw new Error(`dsp_dnr_alpha_table[${lvl}] mismatch: loaded=${loaded} table=${tableVal}`);
    }
    dnrAlphaEntries++;
  }

  return {
    txBasebandSlots: 5,
    agcChecks: agcCases.length,
    notchQChecks: 2,
    dnrAlphaEntries,
  };
}

/** Verify all 28 remaining live DSP 02-05 .cinit filter & biquad coefficient tables
 *  (APF tables 0..5, RX IF prototypes/AM/FM/post biquads, AF chain, FM demod,
 *  scope, and DNR biquads) via stock C674x perturbation checks in ft891-sim. */
export function checkStockDspFilterTables(
  imagePath: string,
  binPath = ensureC674xCallBinary(),
): FilterTablesCheckSummary {
  verifyStockDspBin(imagePath);

  const AUTO_INIT = 0x118164e0;
  const CINIT_TABLE = 0x11817400;
  const APF_INIT = 0x118061a4;
  const APF_STEP = 0x118062d4;
  const RX_IF_INIT = 0x11803a0c;
  const RX_IF_RUN = 0x118037ec;
  const RX_IF_FM_WIDTH = 0x11802798;
  const RX_IF_APPLY = 0x118032d8;
  const AF_CHAIN_INIT = 0x118119a0;
  const NB_INIT = 0x11808a34;
  const NB_HIST_INIT = 0x11808ba0;
  const AF_MNOTCH_INIT = 0x1180ca2c;
  const RX_LCUT_INIT = 0x11810cf8;
  const RX_HCUT_INIT = 0x11811588;
  const CONTOUR_INIT = 0x11811e6c;
  const DNR_INIT = 0x1180d800;
  const DNR_UPDATE = 0x1180da0c;
  const AUTO_NOTCH_INIT = 0x11807240;
  const MNOTCH_INIT = 0x1180b694;
  const DVS_INIT = 0x1180af44;
  const RX_DEMOD_INIT = 0x11813440;
  const AF_CHAIN_RUN = 0x11808c20;
  const RX_DEMOD_FM_RUN = 0x11810270;
  const SCOPE_GAIN_UPDATE = 0x1180e0d0;

  const RX_STAGE_BUF = 0x118264a0;
  const RX_ALT_BUF = 0x11826aa0;
  const TX_STAGE_BUF = 0x11827ca0;
  const RX_IF_STATE = 0x1182db8c;
  const APF_PHASE_BASE = 0x1182c4cc;
  const APF_SELECTOR_ADDR = 0x1182cfda;
  const REG_RX_MODE = 0x1183206e;
  const REG_USB_WIDTH = 0x11832072;
  const REG_CW_WIDTH = 0x11832074;
  const REG_AM_WIDTH = 0x1183207a;
  const REG_FM_WIDTH = 0x1183207c;
  const REG_DNR_LEVEL = 0x11832096;
  const REG_SCOPE_GAIN = 0x118320ec;
  const SCOPE_RMS_ADDR = 0x11832a10;
  const DNR_FRAME_BUF = 0x1182f5d8;
  const RX_DEMOD_FM_SCALE = 0x11835e2c;

  const call = (pc: number, maxCycles = 200000): string[] => [
    `reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`,
    `run ${hex32(pc)} ${hex32(DEFAULT_RET_SENTINEL)} ${maxCycles}`,
  ];

  const cmds: string[] = [
    "reset",
    `reg A4 ${hex32(CINIT_TABLE)}`,
    ...call(AUTO_INIT, 200000),
    "base_from_work",
  ];

  // 1. APF FIR tables 0..5 (perturb final tap so step 1 exercises it immediately against newest sample)
  const apfCases: readonly [selector: number, lastTapAddr: number, label: string][] = [
    [1, 0x1182b110 + 1164 - 4, "dsp_apf_table_0"],
    [1, 0x1182b5a0 + 1164 - 4, "dsp_apf_table_1"],
    [2, 0x1182ba30 + 756 - 4, "dsp_apf_table_2"],
    [2, 0x1182bd28 + 756 - 4, "dsp_apf_table_3"],
    [3, 0x1182c020 + 404 - 4, "dsp_apf_table_4"],
    [3, 0x1182c1b8 + 404 - 4, "dsp_apf_table_5"],
  ];
  const apfPhases = [0.25, 0.25, 1.0, 1.25, -0.5, -0.25] as const;
  for (const [sel, lastTapAddr] of apfCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(`write32 ${hex32(lastTapAddr)} ${hex32(f32ToU32(5.0))}`);
      }
      cmds.push(...call(APF_INIT, 100000), `write16 ${hex32(APF_SELECTOR_ADDR)} ${hex32(sel)}`);
      apfPhases.forEach((v, k) => cmds.push(`write32 ${hex32(APF_PHASE_BASE + 4 * k)} ${hex32(f32ToU32(v))}`));
      cmds.push(`reg A4 ${hex32(f32ToU32(0.75))}`, ...call(APF_STEP, 200000));
    }
  }

  // 2. RX IF filter prototype, AM, FM-1, and post-biquad tables (11 via rx_if_run + rx_if_apply)
  const rxIfRunCases: readonly [mode: number, wReg: number, wVal: number, tblAddr: number, label: string][] = [
    [1, REG_USB_WIDTH, 10, 0x11830f68, "dsp_rx_if_post_biquad_b"],
    [1, REG_USB_WIDTH, 10, 0x11830fd8, "dsp_rx_if_post_biquad_a"],
    [2, REG_CW_WIDTH, 0, 0x1182d388, "dsp_rx_if_cw_proto0_a"],
    [2, REG_CW_WIDTH, 8, 0x1182d548, "dsp_rx_if_cw_proto1_a"],
    [1, REG_USB_WIDTH, 0, 0x1182d480, "dsp_rx_if_ssb_proto0_a"],
    [1, REG_USB_WIDTH, 10, 0x1182d640, "dsp_rx_if_ssb_proto1_a"],
    [5, REG_AM_WIDTH, 0, 0x1182d708, "dsp_rx_if_am_filt0_a"],
    [5, REG_AM_WIDTH, 1, 0x1182d810, "dsp_rx_if_am_filt1_a"],
    [5, REG_AM_WIDTH, 2, 0x1182d8d0, "dsp_rx_if_am_filt2_a"],
    [5, REG_AM_WIDTH, 3, 0x1182d990, "dsp_rx_if_am_filt3_a"],
    [6, REG_FM_WIDTH, 1, 0x1182dab8, "dsp_rx_if_fm_filt1_a"],
  ];
  for (const [mode, wReg, wVal, tblAddr] of rxIfRunCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(
          `write32 ${hex32(tblAddr)} ${hex32(f32ToU32(0.99))}`,
          `write32 ${hex32(tblAddr + 4)} ${hex32(f32ToU32(0.99))}`,
        );
      }
      cmds.push(
        ...call(RX_IF_INIT, 100000),
        `write16 ${hex32(REG_RX_MODE)} ${hex32(mode)}`,
        `write16 ${hex32(wReg)} ${hex32(wVal)}`,
        `reg A4 ${hex32(RX_STAGE_BUF)}`,
        ...call(RX_IF_RUN, 200000),
      );
      for (let k = 0; k < 96; k++) {
        cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(0.5 * Math.sin(k * 0.4 + 0.2)))}`);
      }
      cmds.push(
        `reg A4 ${hex32(RX_STAGE_BUF)}`,
        `reg B4 ${hex32(RX_ALT_BUF)}`,
        ...call(RX_IF_APPLY, 500000),
        `read32 ${hex32(RX_STAGE_BUF + 4)}`,
        `read32 ${hex32(RX_STAGE_BUF + 32)}`,
      );
    }
  }

  // 2b. dsp_rx_if_fm_filt0_a via direct dsp_rx_if_filter_fm_width(state) with fm_width=0 + rx_if_apply
  for (const pert of [false, true]) {
    cmds.push("reset");
    if (pert) {
      cmds.push(
        `write32 0x1182da58 ${hex32(f32ToU32(0.99))}`,
        `write32 0x1182da5c ${hex32(f32ToU32(0.99))}`,
      );
    }
    cmds.push(
      ...call(RX_IF_INIT, 100000),
      `write16 ${hex32(REG_RX_MODE)} 0x0006`,
      `write16 ${hex32(REG_FM_WIDTH)} 0x0000`,
      `write16 ${hex32(RX_IF_STATE)} 0x0006`,
      `reg A4 ${hex32(RX_IF_STATE)}`,
      ...call(RX_IF_FM_WIDTH, 200000),
    );
    for (let k = 0; k < 96; k++) {
      cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(0.5 * Math.sin(k * 0.4 + 0.2)))}`);
    }
    cmds.push(
      `reg A4 ${hex32(RX_STAGE_BUF)}`,
      `reg B4 ${hex32(RX_ALT_BUF)}`,
      ...call(RX_IF_APPLY, 500000),
      `read32 ${hex32(RX_STAGE_BUF + 4)}`,
      `read32 ${hex32(RX_STAGE_BUF + 32)}`,
    );
  }

  // 3. Scope biquads 0_b/0_a (cmd 0x1000) & 1_b/1_a (cmd 0x1100)
  const scopeCases: readonly [cmdWord: number, tblAddr: number, label: string][] = [
    [0x1000, 0x11832918, "dsp_scope_biquad0_b"],
    [0x1000, 0x11832948, "dsp_scope_biquad0_a"],
    [0x1100, 0x11832968, "dsp_scope_biquad1_b"],
    [0x1100, 0x118329a8, "dsp_scope_biquad1_a"],
  ];
  for (const [cmdWord, tblAddr] of scopeCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(`write32 ${hex32(tblAddr)} ${hex32(f32ToU32(2.5))}`);
      }
      cmds.push(`write16 ${hex32(REG_SCOPE_GAIN)} ${hex32(cmdWord)}`);
      for (let k = 0; k < 32; k++) {
        cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(Math.sin(k * 0.4) * 0.5))}`);
      }
      cmds.push(`reg A4 ${hex32(RX_STAGE_BUF)}`, ...call(SCOPE_GAIN_UPDATE, 200000), `read32 ${hex32(SCOPE_RMS_ADDR)}`);
    }
  }

  // 4. DNR biquads b/a (0x11833030, 0x11833078)
  const dnrCases: readonly [tblAddr: number, label: string][] = [
    [0x11833030, "dsp_dnr_biquad_b"],
    [0x11833078, "dsp_dnr_biquad_a"],
  ];
  for (const [tblAddr] of dnrCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(`write32 ${hex32(tblAddr)} ${hex32(f32ToU32(3.0))}`);
      }
      cmds.push(...call(DNR_INIT, 50000), `write16 ${hex32(REG_DNR_LEVEL)} 0x0005`);
      for (let k = 0; k < 48; k++) {
        cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(Math.sin(k * 0.35) * 0.4 + 0.1))}`);
      }
      cmds.push(
        `reg A4 ${hex32(RX_STAGE_BUF)}`,
        ...call(DNR_UPDATE, 250000),
        `read32 ${hex32(DNR_FRAME_BUF)}`,
        `read32 ${hex32(DNR_FRAME_BUF + 4)}`,
      );
    }
  }

  // 5. RX FM discriminator biquads b/a (0x118326d0, 0x118326f8)
  const fmDemodCases: readonly [tblAddr: number, label: string][] = [
    [0x118326d0, "dsp_rx_demod_fm_biquad_b"],
    [0x118326f8, "dsp_rx_demod_fm_biquad_a"],
  ];
  for (const [tblAddr] of fmDemodCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(
          `write32 ${hex32(tblAddr)} ${hex32(f32ToU32(2.5))}`,
          `write32 ${hex32(tblAddr + 4)} ${hex32(f32ToU32(2.5))}`,
        );
      }
      cmds.push(`write32 ${hex32(RX_DEMOD_FM_SCALE)} ${hex32(f32ToU32(2.4))}`);
      for (let k = 0; k < 384; k++) {
        cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(0.5 * Math.sin(k * 0.25 + 0.1)))}`);
      }
      cmds.push(
        `reg A4 ${hex32(RX_STAGE_BUF)}`,
        `reg B4 ${hex32(RX_ALT_BUF)}`,
        ...call(RX_DEMOD_FM_RUN, 500000),
        `read32 ${hex32(RX_ALT_BUF + 4)}`,
        `read32 ${hex32(RX_ALT_BUF + 16)}`,
      );
    }
  }

  // 6. AF chain biquads b/a (0x11831dc0, 0x11831dd8) via dsp_af_filter_chain_run(0, in, out)
  const afChainCases: readonly [tblAddr: number, label: string][] = [
    [0x11831dc0, "dsp_af_chain_biquad_b"],
    [0x11831dd8, "dsp_af_chain_biquad_a"],
  ];
  const afInitAddrs = [
    RX_IF_INIT,
    AF_CHAIN_INIT,
    NB_INIT,
    NB_HIST_INIT,
    AF_MNOTCH_INIT,
    RX_LCUT_INIT,
    RX_HCUT_INIT,
    CONTOUR_INIT,
    DNR_INIT,
    AUTO_NOTCH_INIT,
    MNOTCH_INIT,
    APF_INIT,
    DVS_INIT,
    RX_DEMOD_INIT,
  ] as const;
  for (const [tblAddr] of afChainCases) {
    for (const pert of [false, true]) {
      cmds.push("reset");
      if (pert) {
        cmds.push(
          `write32 ${hex32(tblAddr)} ${hex32(f32ToU32(2.5))}`,
          `write32 ${hex32(tblAddr + 4)} ${hex32(f32ToU32(2.5))}`,
        );
      }
      for (const initPc of afInitAddrs) {
        cmds.push(...call(initPc, 100000));
      }
      cmds.push(`write16 ${hex32(REG_RX_MODE)} 0x0001`, `write16 ${hex32(REG_USB_WIDTH)} 0x000a`);
      for (let k = 0; k < 384; k++) {
        cmds.push(`write32 ${hex32(RX_STAGE_BUF + 4 * k)} ${hex32(f32ToU32(0.5 * Math.sin(k * 0.25 + 0.1)))}`);
      }
      cmds.push(
        `reg A4 ${hex32(RX_STAGE_BUF)}`,
        ...call(RX_IF_RUN, 200000),
        `reg A4 0x00000000`,
        `reg B4 ${hex32(RX_STAGE_BUF)}`,
        `reg A6 ${hex32(TX_STAGE_BUF)}`,
        ...call(AF_CHAIN_RUN, 2000000),
        `reg A4 0x00000000`,
        `reg B4 ${hex32(RX_STAGE_BUF)}`,
        `reg A6 ${hex32(TX_STAGE_BUF)}`,
        ...call(AF_CHAIN_RUN, 2000000),
        `read32 ${hex32(TX_STAGE_BUF + 4)}`,
        `read32 ${hex32(TX_STAGE_BUF + 80)}`,
      );
    }
  }

  const out = runC674xBatch(binPath, imagePath, cmds);
  let idx = 0;

  expectRun(out[idx++], "dsp_auto_init(filter tables setup)");

  // 1. APF tables 0..5
  for (const [, , label] of apfCases) {
    expectRun(out[idx++], `${label} base init`);
    const baseStep = expectRun(out[idx++], `${label} base step`);
    expectRun(out[idx++], `${label} pert init`);
    const pertStep = expectRun(out[idx++], `${label} pert step`);
    if (baseStep.a4 === pertStep.a4) {
      throw new Error(`${label} perturbation did not alter dsp_apf_step output (${baseStep.a4})`);
    }
  }

  // 2. RX IF 11 tables via rx_if_run + rx_if_apply
  for (const [, , , , label] of rxIfRunCases) {
    expectRun(out[idx++], `${label} base init`);
    expectRun(out[idx++], `${label} base run`);
    expectRun(out[idx++], `${label} base apply`);
    const b0 = (out[idx++] as C674xRead32Result).val;
    const b1 = (out[idx++] as C674xRead32Result).val;
    expectRun(out[idx++], `${label} pert init`);
    expectRun(out[idx++], `${label} pert run`);
    expectRun(out[idx++], `${label} pert apply`);
    const p0 = (out[idx++] as C674xRead32Result).val;
    const p1 = (out[idx++] as C674xRead32Result).val;
    if (b0 === p0 && b1 === p1) {
      throw new Error(`${label} perturbation did not alter dsp_rx_if_filter_apply output (${b0}, ${b1})`);
    }
  }

  // 2b. dsp_rx_if_fm_filt0_a
  {
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a base init");
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a base fm_width");
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a base apply");
    const b0 = (out[idx++] as C674xRead32Result).val;
    const b1 = (out[idx++] as C674xRead32Result).val;
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a pert init");
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a pert fm_width");
    expectRun(out[idx++], "dsp_rx_if_fm_filt0_a pert apply");
    const p0 = (out[idx++] as C674xRead32Result).val;
    const p1 = (out[idx++] as C674xRead32Result).val;
    if (b0 === p0 && b1 === p1) {
      throw new Error(`dsp_rx_if_fm_filt0_a perturbation did not alter output (${b0}, ${b1})`);
    }
  }

  // 3. Scope biquads
  for (const [, , label] of scopeCases) {
    expectRun(out[idx++], `${label} base`);
    const bRms = (out[idx++] as C674xRead32Result).val;
    expectRun(out[idx++], `${label} pert`);
    const pRms = (out[idx++] as C674xRead32Result).val;
    if (bRms === pRms) {
      throw new Error(`${label} perturbation did not alter scope RMS (${bRms})`);
    }
  }

  // 4. DNR biquads
  for (const [, label] of dnrCases) {
    expectRun(out[idx++], `${label} base init`);
    expectRun(out[idx++], `${label} base update`);
    const b0 = (out[idx++] as C674xRead32Result).val;
    const b1 = (out[idx++] as C674xRead32Result).val;
    expectRun(out[idx++], `${label} pert init`);
    expectRun(out[idx++], `${label} pert update`);
    const p0 = (out[idx++] as C674xRead32Result).val;
    const p1 = (out[idx++] as C674xRead32Result).val;
    if (b0 === p0 && b1 === p1) {
      throw new Error(`${label} perturbation did not alter dsp_dnr_update output (${b0}, ${b1})`);
    }
  }

  // 5. FM demod biquads
  for (const [, label] of fmDemodCases) {
    expectRun(out[idx++], `${label} base`);
    const b0 = (out[idx++] as C674xRead32Result).val;
    const b1 = (out[idx++] as C674xRead32Result).val;
    expectRun(out[idx++], `${label} pert`);
    const p0 = (out[idx++] as C674xRead32Result).val;
    const p1 = (out[idx++] as C674xRead32Result).val;
    if (b0 === p0 && b1 === p1) {
      throw new Error(`${label} perturbation did not alter dsp_rx_demod_fm_run output (${b0}, ${b1})`);
    }
  }

  // 6. AF chain biquads
  for (const [, label] of afChainCases) {
    for (let k = 0; k < afInitAddrs.length; k++) expectRun(out[idx++], `${label} base init ${k}`);
    expectRun(out[idx++], `${label} base rx_if_run`);
    expectRun(out[idx++], `${label} base af_chain 1`);
    expectRun(out[idx++], `${label} base af_chain 2`);
    const b0 = (out[idx++] as C674xRead32Result).val;
    const b1 = (out[idx++] as C674xRead32Result).val;
    for (let k = 0; k < afInitAddrs.length; k++) expectRun(out[idx++], `${label} pert init ${k}`);
    expectRun(out[idx++], `${label} pert rx_if_run`);
    expectRun(out[idx++], `${label} pert af_chain 1`);
    expectRun(out[idx++], `${label} pert af_chain 2`);
    const p0 = (out[idx++] as C674xRead32Result).val;
    const p1 = (out[idx++] as C674xRead32Result).val;
    if (b0 === p0 && b1 === p1) {
      throw new Error(`${label} perturbation did not alter dsp_af_filter_chain_run output (${b0}, ${b1})`);
    }
  }

  return {
    apfTables: apfCases.length,
    rxIfTables: rxIfRunCases.length + 1,
    biquadTables: scopeCases.length + dnrCases.length + fmDemodCases.length + afChainCases.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const imagePath = process.argv[2];
  if (!imagePath || process.argv.length !== 3) {
    console.error("Usage: node tools/check-dsp-routines.ts <decoded_AH065_V0205.bin>");
    process.exit(2);
  }
  const binPath = ensureC674xCallBinary();
  const runtime = checkStockDspRuntime(imagePath, binPath);
  const math = checkStockDspMathRts(imagePath, binPath);
  const tablesAndUart = checkStockDspTablesAndUart(imagePath, binPath);
  const nearAndDnr = checkStockDspNearStateAndDnr(imagePath, binPath);
  const filterTables = checkStockDspFilterTables(imagePath, binPath);
  console.log(
    `DSP 02-05 runtime, math RTS & tables OK (ft891-sim c674x): ` +
      `dsp_auto_init (${runtime.cinitRecords} records, ${runtime.cinitBytes} B, ${runtime.autoInitCycles} cycles), ` +
      `dsp_exit (default ${runtime.defaultExitCycles} / 4-hook ${runtime.hookedExitCycles} cycles), ` +
      `divd (${math.divdCases} cases), exp/math_log_d (${math.expCases} cases), ` +
      `10^x/log10_d (${math.pow10Cases} cases), log10f (${math.log10fCases} poisoned trials), ` +
      `RTS table perturbations (${tablesAndUart.rtsPerturbChecks}), ` +
      `DNR scratch (${tablesAndUart.dnrScratchActiveWords} active words), ` +
      `UART regs (${tablesAndUart.uartRegChecks} checks), ` +
      `TX baseband (${nearAndDnr.txBasebandSlots} slots), AGC (${nearAndDnr.agcChecks} checks), ` +
      `notch Q (${nearAndDnr.notchQChecks} modes), DNR alpha (${nearAndDnr.dnrAlphaEntries}/16), ` +
      `filter tables (${filterTables.apfTables} APF, ${filterTables.rxIfTables} RX IF, ${filterTables.biquadTables} biquads)`,
  );
}
