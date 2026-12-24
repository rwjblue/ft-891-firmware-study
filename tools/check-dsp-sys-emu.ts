import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { loadStockProfile } from "./firmware-map.ts";
import { privateOutputPath } from "./private-output.ts";
import { parseToml } from "./toml.ts";

export const ROOT = resolve(import.meta.dirname, "..");

export const L2_BASE = 0x11800000;
export const L2_SIZE = 256 * 1024;

export const DEFAULT_ENTRY = "0x11816f00";
export const DEFAULT_MIN_INT5 = 40;
export const DEFAULT_MAX_CYCLES = 12_000_000;
export const DEFAULT_TIMER2_PRESCALE = 100;
export const DEFAULT_TX_TOGGLE = "32:36";
export const DEFAULT_BACKEND = "native";

export interface Uart0Reply {
  label?: string;
  cmd?: string;
  reply?: string;
  latency_cycles?: number;
  [key: string]: unknown;
}

export interface SysEmuProfileMetrics {
  int5_budget_cycles?: number;
  frame4ms_budget_cycles?: number;
  int5_overruns?: number;
  frame4ms_overruns?: number;
  gp1_1_pulse_count?: number;
  gp1_1_cycles_max?: number;
  [key: string]: unknown;
}

export interface SysEmuMetrics {
  status?: string;
  target_reached?: boolean;
  reached_dsp_main?: boolean;
  simulated_ms?: number;
  total_cycles?: number;
  active_cycles?: number;
  idle_cycles?: number;
  megpd_sleep_cycles?: number;
  megpd_idle_entries?: number;
  int5_frames?: number;
  audio_frames_published?: number;
  audio_frames_consumed?: number;
  audio_frame_overruns?: number;
  spi1_transfers?: number;
  spi1_rate_hz?: number;
  int7_wakeups?: number;
  wakeups?: Record<string, number>;
  uart0_replies?: Uart0Reply[];
  uart0_rx_count?: number;
  timed_cmds_injected?: number;
  tx_toggle_tested?: boolean;
  tx_active_observed?: boolean;
  rx_return_observed?: boolean;
  emifa_writes?: number;
  emifa_sbl_faults?: number;
  dvs_flash_guard?: boolean;
  dvs_state_unexpected_writes?: number;
  patches_applied?: string[];
  profile?: SysEmuProfileMetrics;
  [key: string]: unknown;
}

export interface RunSysEmuOptions {
  backend?: string;
  entry?: string;
  minInt5?: number;
  maxCycles?: number;
  timer2Prescale?: number;
  txToggle?: string | null;
  patchJsons?: readonly string[];
  stockDat?: string | null;
  verifyStock?: boolean;
  aot?: boolean;
  wavIn?: string | null;
  wavOut?: string | null;
  wavBits?: number;
  cmds?: readonly string[];
  failOnOverrun?: boolean;
  allowDvsFlash?: boolean;
  noUartScript?: boolean;
}

interface TiBootSection {
  addr: number;
  fileOff: number;
  data: Uint8Array;
}

class CliUsageError extends Error {}

function hex32(addr: number): string {
  return (addr >>> 0).toString(16).padStart(8, "0");
}

function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/")) return join(homedir(), raw.slice(2));
  return raw;
}

function parseIntAuto(text: string): number {
  const cleaned = text.trim().replaceAll("_", "");
  if (!cleaned) {
    throw new Error(`cannot parse JSON integer: ${JSON.stringify(text)}`);
  }
  let sign = 1;
  let body = cleaned;
  if (body.startsWith("+")) {
    body = body.slice(1);
  } else if (body.startsWith("-")) {
    sign = -1;
    body = body.slice(1);
  }
  let radix = 10;
  let digits = body;
  if (/^0[xX][0-9a-fA-F]+$/.test(body)) {
    radix = 16;
    digits = body.slice(2);
  } else if (/^0[oO][0-7]+$/.test(body)) {
    radix = 8;
    digits = body.slice(2);
  } else if (/^0[bB][01]+$/.test(body)) {
    radix = 2;
    digits = body.slice(2);
  } else if (/^(?:0+|[1-9][0-9]*)$/.test(body)) {
    radix = 10;
  } else {
    throw new Error(`cannot parse JSON integer: ${JSON.stringify(text)}`);
  }
  const value = sign * Number.parseInt(digits, radix);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`integer out of safe range: ${JSON.stringify(text)}`);
  }
  return value;
}

function parseJsonInt(value: unknown): number {
  if (typeof value === "boolean") {
    throw new Error(`expected integer, got bool ${value}`);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`cannot parse JSON integer: ${value}`);
    }
    return value;
  }
  if (typeof value === "string") {
    return parseIntAuto(value);
  }
  throw new Error(`cannot parse JSON integer: ${JSON.stringify(value)}`);
}

function parseHexBytes(text: string): Buffer {
  const cleaned = text.replace(/[_\s]+/g, "");
  if (cleaned.length % 2 !== 0) {
    throw new Error(`odd hex length: ${cleaned.length}`);
  }
  if (!/^[0-9a-fA-F]*$/.test(cleaned)) {
    throw new Error(`invalid hex string: ${JSON.stringify(text)}`);
  }
  return Buffer.from(cleaned, "hex");
}

function overlayL2(
  l2: Buffer,
  touched: Map<number, string>,
  patchId: string,
  addr: number,
  data: Uint8Array,
  expect: Uint8Array | null,
): void {
  const off = addr - L2_BASE;
  if (off < 0 || off + data.length > L2_SIZE) {
    throw new Error(`${patchId}: L2 write out of range 0x${hex32(addr)}`);
  }
  if (expect !== null) {
    if (expect.length !== data.length) {
      throw new Error(`${patchId}: expect length mismatch`);
    }
    if (l2.subarray(off, off + expect.length).compare(expect) !== 0) {
      throw new Error(`${patchId}: L2 expect mismatch at 0x${hex32(addr)}`);
    }
  }
  for (let i = 0; i < data.length; i++) {
    const va = addr + i;
    const prev = touched.get(va);
    if (prev !== undefined) {
      throw new Error(`${patchId}: L2 byte collision at 0x${hex32(va)} (already written by ${prev})`);
    }
  }
  for (let i = 0; i < data.length; i++) {
    touched.set(addr + i, patchId);
    l2[off + i] = data[i];
  }
}

function parseTiBootSections(blob: Uint8Array): TiBootSection[] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const sections: TiBootSection[] = [];
  let pos = 12;
  while (pos + 4 <= blob.length) {
    const secSize = view.getUint32(pos, true);
    if (secSize === 0) break;
    if (pos + 8 + secSize > blob.length) {
      throw new Error(`truncated TI boot-table section at 0x${pos.toString(16)}`);
    }
    const addr = view.getUint32(pos + 4, true);
    sections.push({
      addr,
      fileOff: pos + 8,
      data: blob.subarray(pos + 8, pos + 8 + secSize),
    });
    pos += 8 + secSize;
  }
  return sections;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Apply DSP patch JSON overlays (`format='dat-l2'` and legacy `format='dat'`) to L2 RAM. */
export function applyPatchJsons(
  decodedL2: Uint8Array,
  patchJsons: readonly string[],
  stockDat: string | null = null,
): { l2: Buffer; appliedIds: string[] } {
  if (decodedL2.length > L2_SIZE) {
    throw new Error(`decoded L2 image too large: ${decodedL2.length} bytes (max ${L2_SIZE})`);
  }
  const l2 = Buffer.alloc(L2_SIZE);
  l2.set(decodedL2, 0);
  const touched = new Map<number, string>();
  const appliedIds: string[] = [];

  for (const patchPath of patchJsons) {
    const doc = JSON.parse(readFileSync(patchPath, "utf8")) as unknown;
    if (!isPlainRecord(doc)) {
      throw new Error(`${basename(patchPath)}: patch JSON root must be an object`);
    }
    const patchId = doc.id !== undefined && doc.id !== null ? String(doc.id) : basename(patchPath);
    appliedIds.push(patchId);
    if (!isPlainRecord(doc.targets)) continue;

    let dsp: Record<string, unknown> | null = null;
    for (const [key, value] of Object.entries(doc.targets)) {
      if (key.toLowerCase() === "dsp" && isPlainRecord(value)) {
        dsp = value;
        break;
      }
    }
    if (dsp === null) continue;

    const fmt = dsp.format !== undefined && dsp.format !== null ? String(dsp.format) : "dat";
    if (fmt === "dat-l2") {
      const sections = Array.isArray(dsp.sections) ? dsp.sections : [];
      for (const sec of sections) {
        if (!isPlainRecord(sec)) continue;
        const addr = parseJsonInt("address" in sec ? sec.address : sec.offset);
        const data = parseHexBytes(String("hex" in sec ? sec.hex : sec.data));
        overlayL2(l2, touched, patchId, addr, data, null);
      }
      const regions = Array.isArray(dsp.regions) ? dsp.regions : [];
      for (const reg of regions) {
        if (!isPlainRecord(reg)) continue;
        const addr = parseJsonInt("address" in reg ? reg.address : reg.offset);
        const data = parseHexBytes(String("hex" in reg ? reg.hex : reg.data));
        const expect =
          reg.expect !== undefined && reg.expect !== null ? parseHexBytes(String(reg.expect)) : null;
        overlayL2(l2, touched, patchId, addr, data, expect);
      }
    } else if (fmt === "dat") {
      if (stockDat === null) {
        throw new Error(`${patchId}: legacy format='dat' patch requires --stock-dat <path>`);
      }
      const raw = readFileSync(stockDat);
      const targetSize = "result_size" in dsp ? parseJsonInt(dsp.result_size) : raw.length;
      if (targetSize < 0) {
        throw new Error(`${patchId}: invalid result_size ${targetSize}`);
      }
      const patched = Buffer.alloc(targetSize);
      const rawTouched = new Uint8Array(targetSize);
      const copyLen = Math.min(raw.length, targetSize);
      raw.subarray(0, copyLen).copy(patched, 0);

      const regions = Array.isArray(dsp.regions) ? dsp.regions : [];
      for (const reg of regions) {
        if (!isPlainRecord(reg)) continue;
        const off = parseJsonInt(reg.offset);
        const data = parseHexBytes(String("hex" in reg ? reg.hex : reg.data));
        if (off < 0 || off + data.length > targetSize) {
          throw new Error(`${patchId}: legacy write out of range at 0x${off.toString(16)}`);
        }
        if (reg.expect !== undefined && reg.expect !== null) {
          const exp = parseHexBytes(String(reg.expect));
          if (
            exp.length !== data.length ||
            off + exp.length > raw.length ||
            raw.subarray(off, off + exp.length).compare(exp) !== 0
          ) {
            throw new Error(`${patchId}: legacy expect mismatch at 0x${off.toString(16)}`);
          }
        }
        for (let i = 0; i < data.length; i++) {
          if (rawTouched[off + i] !== 0) {
            throw new Error(`${patchId}: overlapping legacy region byte at 0x${(off + i).toString(16)}`);
          }
          rawTouched[off + i] = 1;
        }
        data.copy(patched, off);
      }

      const pristineL2 = Buffer.alloc(L2_SIZE);
      const pristineMask = new Uint8Array(L2_SIZE);
      for (const { addr, data: secData } of parseTiBootSections(raw)) {
        const secOff = addr - L2_BASE;
        if (secOff < 0 || secOff + secData.length > L2_SIZE) {
          throw new Error(`${patchId}: stock .dat section out of range 0x${hex32(addr)}`);
        }
        pristineL2.set(secData, secOff);
        pristineMask.fill(1, secOff, secOff + secData.length);
      }

      // Only overlay bytes that were explicitly touched, differ from pristine stock_dat,
      // or belong to newly added sections, so stacking a legacy format='dat' patch after
      // a format='dat-l2' patch preserves earlier overlays and detects L2 collisions symmetrically.
      for (const { addr, fileOff, data: secData } of parseTiBootSections(patched)) {
        const secOff = addr - L2_BASE;
        if (secOff < 0 || secOff + secData.length > L2_SIZE) {
          throw new Error(`${patchId}: L2 write out of range 0x${hex32(addr)}`);
        }
        let i = 0;
        const n = secData.length;
        while (i < n) {
          if (
            pristineMask[secOff + i] !== 0 &&
            secData[i] === pristineL2[secOff + i] &&
            rawTouched[fileOff + i] === 0
          ) {
            i += 1;
            continue;
          }
          let j = i + 1;
          while (
            j < n &&
            (pristineMask[secOff + j] === 0 ||
              secData[j] !== pristineL2[secOff + j] ||
              rawTouched[fileOff + j] !== 0)
          ) {
            j += 1;
          }
          overlayL2(l2, touched, patchId, addr + i, secData.subarray(i, j), null);
          i = j;
        }
      }
    } else {
      throw new Error(`${patchId}: unsupported DSP patch format ${JSON.stringify(fmt)}`);
    }
  }

  return { l2, appliedIds };
}

function resolveRustSimDir(): string {
  const explicit = (process.env.FT891_SIM_DIR ?? "").trim();
  if (explicit) {
    const dir = resolve(expandHome(explicit));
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
  const xdg = (process.env.XDG_CACHE_HOME ?? "").trim();
  const cacheBase = xdg ? resolve(expandHome(xdg)) : join(homedir(), ".cache");
  const dest = join(cacheBase, "ft891-sim", rev);
  if (existsSync(join(dest, "Cargo.toml"))) {
    return dest;
  }
  throw new Error(
    `pinned ft891-sim checkout (${rev.slice(0, 12)}) not found at ${dest}; run \`mise run setup\` (or set FT891_SIM_DIR=/path/to/ft891-sim)`,
  );
}

/** Build (or reuse a cached build of) the Rust `c674x-run` CLI from `rwjblue/ft891-sim`. */
export function ensureNativeRunner(): string {
  const backend = (process.env.FT891_SIM_BACKEND ?? "rust").trim().toLowerCase();
  if (backend !== "rust") {
    throw new Error(
      `unsupported FT891_SIM_BACKEND=${backend} (only 'rust' is supported; the simulator lives in rwjblue/ft891-sim)`,
    );
  }
  const simDir = resolveRustSimDir();
  const cargo = (process.env.CARGO ?? "").trim() || "cargo";
  const args = ["build", "--quiet", "--message-format=json"];
  const targetDir = (process.env.CARGO_TARGET_DIR ?? "").trim();
  if (targetDir) {
    args.push("--target-dir", resolve(expandHome(targetDir)));
  }
  args.push("--release", "-p", "ft891-sim-cli", "--bin", "c674x-run");

  const proc = spawnSync(cargo, args, {
    cwd: simDir,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (proc.error) {
    throw new Error(`FT891_SIM_BACKEND=rust failed to launch cargo (${cargo}): ${proc.error.message}`);
  }
  if (proc.status !== 0) {
    throw new Error(`failed to build Rust c674x-run:\n${proc.stderr}`);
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
      msg.target?.name === "c674x-run" &&
      Array.isArray(msg.target.kind) &&
      msg.target.kind.includes("bin") &&
      typeof msg.executable === "string" &&
      msg.executable.length > 0
    ) {
      resolved = msg.executable;
    }
  }
  if (!resolved || !existsSync(resolved)) {
    throw new Error("cargo build succeeded but did not emit expected Rust c674x-run binary");
  }
  return resolved;
}

/** Read at most one byte past the pinned DSP size; only return the verified stock image. */
export function readStockDsp(path: string): Buffer {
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
    size <= 0 ||
    typeof digest !== "string" ||
    !/^[0-9a-f]{64}$/.test(digest)
  ) {
    throw new Error("invalid decoded stock DSP fingerprint");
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
    throw new Error("expected decoded stock DSP (size and SHA-256 must match)");
  }
  return image;
}

/** Assert end-to-end stock DSP-02-05 system health invariants. */
export function validateStockMetrics(
  metrics: SysEmuMetrics,
  options: { txToggle?: boolean } = {},
): void {
  const txToggle = options.txToggle ?? true;
  if (metrics.status !== "ok") {
    throw new Error(`unexpected emulator status: ${JSON.stringify(metrics.status)}`);
  }
  if (!metrics.reached_dsp_main) {
    throw new Error("DSP did not reach dsp_main (0x11815000)");
  }
  const simMs = Number(metrics.simulated_ms ?? 0.0);
  if (simMs < 10.0) {
    throw new Error(`simulated_ms too short (${simMs.toFixed(3)} ms; expected >= 10.0 ms)`);
  }
  const int5Frames = Math.trunc(Number(metrics.int5_frames ?? 0));
  if (int5Frames < 30) {
    throw new Error(`too few INT5 audio frames (${int5Frames}; expected >= 30)`);
  }
  if (Math.trunc(Number(metrics.audio_frames_published ?? 0)) < 2) {
    throw new Error("expected >= 2 published audio frames");
  }
  if (Math.trunc(Number(metrics.audio_frames_consumed ?? 0)) < 2) {
    throw new Error("expected >= 2 consumed audio frames");
  }
  const overruns = Math.trunc(Number(metrics.audio_frame_overruns ?? -1));
  if (overruns !== 0) {
    throw new Error(`audio frame overruns detected: ${overruns}`);
  }

  const spiTransfers = Math.trunc(Number(metrics.spi1_transfers ?? 0));
  const int7Wakeups = Math.trunc(Number(metrics.int7_wakeups ?? 0));
  const spiRateHz = Number(metrics.spi1_rate_hz ?? 0.0);
  if (spiTransfers < 300 || int7Wakeups < 300) {
    throw new Error(
      `unexpectedly low SPI1/INT7 activity (transfers=${spiTransfers}, int7=${int7Wakeups})`,
    );
  }
  if (!(spiRateHz >= 25_000.0 && spiRateHz <= 52_000.0)) {
    throw new Error(`SPI1 steady-state rate out of expected ~48 kHz band: ${spiRateHz.toFixed(1)} Hz`);
  }

  const wakeups = metrics.wakeups ?? {};
  if (Math.trunc(Number(wakeups["4"] ?? 0)) < 1) {
    throw new Error("expected >= 1 Timer64P2 INT4 wakeup");
  }
  if (Math.trunc(Number(wakeups["6"] ?? 0)) < 4) {
    throw new Error("expected >= 4 UART0 INT6 wakeups");
  }

  const replies = new Map<string, Uart0Reply>();
  for (const row of metrics.uart0_replies ?? []) {
    if (isPlainRecord(row) && typeof row.label === "string") {
      replies.set(row.label, row as Uart0Reply);
    }
  }
  const ver = replies.get("version");
  if (!ver || ver.reply !== "0502") {
    throw new Error(`UART0 0xf0 version reply mismatch: ${JSON.stringify(ver)}`);
  }
  const modeAck = replies.get("rx_mode_usb");
  if (!modeAck || modeAck.reply !== "06") {
    throw new Error(`UART0 0x31 mode ACK mismatch: ${JSON.stringify(modeAck)}`);
  }
  const smeter = replies.get("smeter");
  if (!smeter || String(smeter.reply ?? "").length !== 4) {
    throw new Error(`UART0 0xa1 S-meter reply malformed: ${JSON.stringify(smeter)}`);
  }

  if (txToggle) {
    if (!metrics.tx_active_observed) {
      throw new Error("GPIO TX toggle did not assert dsp_tx_active_flag");
    }
    if (!metrics.rx_return_observed) {
      throw new Error("GPIO RX return did not clear dsp_tx_active_flag");
    }
  }

  const emifaWrites = Math.trunc(Number(metrics.emifa_writes ?? -1));
  const emifaSblFaults = Math.trunc(Number(metrics.emifa_sbl_faults ?? -1));
  if (emifaWrites !== 0 || emifaSblFaults !== 0) {
    throw new Error(
      `unexpected EMIFA CS2 writes during stock RX/TX run (writes=${emifaWrites}, sbl_faults=${emifaSblFaults})`,
    );
  }
}

/** Verify the emulator reached its requested completion target rather than exhausting cycles. */
export function validateCompletionMetrics(
  metrics: SysEmuMetrics,
  options: { minInt5?: number } = {},
): void {
  const minInt5 = options.minInt5 ?? 0;
  const status = metrics.status;
  if (status !== "ok") {
    throw new Error(
      `DSP system emulator did not complete cleanly (status=${JSON.stringify(status)}, ` +
        `int5_frames=${metrics.int5_frames}, total_cycles=${metrics.total_cycles})`,
    );
  }
  if (metrics.target_reached === false) {
    throw new Error(
      `DSP system emulator exhausted cycle budget before reaching completion target ` +
        `(int5_frames=${metrics.int5_frames}, min_int5=${minInt5})`,
    );
  }
  if (minInt5 > 0 && Math.trunc(Number(metrics.int5_frames ?? 0)) < minInt5) {
    throw new Error(
      `expected >= ${minInt5} McASP/EDMA INT5 frames, got ${metrics.int5_frames}`,
    );
  }
}

function runSysEmuNative(
  decoded: Uint8Array,
  options: {
    entry: string;
    minInt5: number;
    maxCycles: number;
    timer2Prescale: number;
    txToggle: string | null;
    resolvedPatches: readonly string[];
    resolvedDat: string | null;
    aot: boolean;
    wavIn: string | null;
    wavOut: string | null;
    wavBits: number;
    cmds: readonly string[];
    failOnOverrun: boolean;
    allowDvsFlash: boolean;
    noUartScript: boolean;
  },
): SysEmuMetrics {
  const runner = ensureNativeRunner();
  const { l2: patchedL2, appliedIds: patchIds } = applyPatchJsons(
    decoded,
    options.resolvedPatches,
    options.resolvedDat,
  );

  const probe = join(
    tmpdir(),
    `ft891-dsp-native-probe-${process.pid}-${randomBytes(6).toString("hex")}`,
  );
  const tempParent = dirname(privateOutputPath(probe));
  const workspace = mkdtempSync(join(tempParent, "ft891-dsp-native-"));
  try {
    const l2Path = join(workspace, "l2_image.bin");
    const outJson = join(workspace, "metrics.json");
    writeFileSync(l2Path, patchedL2);

    const args: string[] = [
      "--image",
      l2Path,
      "--entry",
      options.entry,
      "--min-int5",
      String(options.minInt5),
      "--max-cycles",
      String(options.maxCycles),
      "--timer2-prescale",
      String(options.timer2Prescale),
      "--tx-toggle",
      options.txToggle ?? "",
      options.aot ? "--aot" : "--no-aot",
      "--out-json",
      outJson,
    ];
    if (options.noUartScript) {
      args.push("--no-uart-script");
    }
    if (options.wavIn !== null) {
      args.push("--wav-in", options.wavIn);
    }
    if (options.wavOut !== null) {
      args.push("--wav-out", options.wavOut, "--wav-bits", String(options.wavBits));
    }
    for (const spec of options.cmds) {
      args.push("--cmd", spec);
    }
    if (options.failOnOverrun) {
      args.push("--fail-on-overrun");
    }
    if (options.allowDvsFlash) {
      args.push("--allow-dvs-flash");
    }
    for (const pid of patchIds) {
      args.push("--patch-name", pid);
    }

    const proc = spawnSync(runner, args, {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (proc.error) {
      throw new Error(`c674x_run failed to execute: ${proc.error.message}`);
    }
    if (proc.status !== 0) {
      const detail = (proc.stderr || proc.stdout || "").trim();
      throw new Error(`c674x_run failed (rc=${proc.status ?? proc.signal}): ${detail}`);
    }
    if (!existsSync(outJson)) {
      throw new Error("c674x_run did not produce metrics.json");
    }
    return JSON.parse(readFileSync(outJson, "utf8")) as SysEmuMetrics;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

/** Run continuous C674x DSP system emulation via the Rust `ft891-sim` core. */
export function runSysEmu(image: string, options: RunSysEmuOptions = {}): SysEmuMetrics {
  const backend = options.backend ?? DEFAULT_BACKEND;
  if (backend !== "native") {
    throw new Error(`unknown backend: ${JSON.stringify(backend)} (expected 'native')`);
  }
  const verifyStock = options.verifyStock ?? true;
  const resolvedImage = realpathSync(image);
  const decoded = verifyStock ? readStockDsp(resolvedImage) : readFileSync(resolvedImage);
  const resolvedPatches = (options.patchJsons ?? []).map((p) => realpathSync(p));
  const resolvedDat =
    options.stockDat !== undefined && options.stockDat !== null
      ? realpathSync(options.stockDat)
      : null;
  const resolvedWavIn =
    options.wavIn !== undefined && options.wavIn !== null ? realpathSync(options.wavIn) : null;

  return runSysEmuNative(decoded, {
    entry: options.entry ?? DEFAULT_ENTRY,
    minInt5: options.minInt5 ?? DEFAULT_MIN_INT5,
    maxCycles: options.maxCycles ?? DEFAULT_MAX_CYCLES,
    timer2Prescale: options.timer2Prescale ?? DEFAULT_TIMER2_PRESCALE,
    txToggle: options.txToggle !== undefined ? options.txToggle : DEFAULT_TX_TOGGLE,
    resolvedPatches,
    resolvedDat,
    aot: options.aot ?? true,
    wavIn: resolvedWavIn,
    wavOut: options.wavOut ?? null,
    wavBits: options.wavBits ?? 16,
    cmds: options.cmds ?? [],
    failOnOverrun: options.failOnOverrun ?? false,
    allowDvsFlash: options.allowDvsFlash ?? false,
    noUartScript: options.noUartScript ?? false,
  });
}

interface ParsedCliArgs {
  help: boolean;
  decodedImage: string;
  backend: string;
  entry: string;
  minInt5: number;
  maxCycles: number;
  timer2Prescale: number;
  txToggle: string;
  patchJsons: string[];
  stockDat: string | null;
  aot: boolean;
  wavIn: string | null;
  wavOut: string | null;
  wavBits: number;
  cmds: string[];
  failOnOverrun: boolean;
  allowDvsFlash: boolean;
  outJson: string | null;
  json: boolean;
  skipStockAssertions: boolean;
}

const USAGE_TEXT = `Usage: node tools/check-dsp-sys-emu.ts [options] <decoded_image>

Run continuous C674x DSP system emulation via the Rust \`ft891-sim\` core.

Options:
  --backend native           execution backend: native (default)
  --entry ADDR               entry point address (default: ${DEFAULT_ENTRY})
  --min-int5 N               minimum McASP/EDMA INT5 frames (default: ${DEFAULT_MIN_INT5})
  --max-cycles N             maximum DSP cycles (default: ${DEFAULT_MAX_CYCLES})
  --timer2-prescale N        Timer64P2 prescale factor (default: ${DEFAULT_TIMER2_PRESCALE})
  --tx-toggle START:END      INT5 window to drive GPIO bit 28 low for TX (empty disables; default: ${DEFAULT_TX_TOGGLE})
  --patch-json PATH          optional DSP patch JSON (dat-l2 or dat) to overlay (repeatable)
  --stock-dat PATH           raw stock AH065_V0205.dat (required for legacy format='dat' patches)
  --aot / --no-aot           enable/disable static AOT/JIT accelerator (default: --aot)
  --wav-in PATH              inject PCM16/24/32 or float32 RIFF WAV into McASP0 RX
  --wav-out PATH             capture McASP0 TX AF samples to RIFF WAV
  --wav-bits 16|24           bit depth for --wav-out PCM WAV (default: 16)
  --cmd MS:HEX               inject UART0 DSP command packet as <ms>:<hex> (repeatable)
  --fail-on-overrun          fail if audio_frame, INT5, or 4 ms AF-frame budget overruns occur
  --budget-fail              alias for --fail-on-overrun
  --allow-dvs-flash          disable DVS NOR/writer/state fail-loudly guards for explicit DVS tests
  --out-json PATH            write raw JSON metrics to PATH
  --json                     emit raw JSON metrics to stdout
  --skip-stock-assertions    skip stock-only invariants (for patched experiments)
  -h, --help                 show this help message and exit
`;

function parseStrictIntArg(flag: string, raw: string): number {
  if (!/^[+-]?\d+$/.test(raw.trim())) {
    throw new CliUsageError(`argument ${flag}: invalid int value: ${JSON.stringify(raw)}`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value)) {
    throw new CliUsageError(`argument ${flag}: integer out of safe range: ${JSON.stringify(raw)}`);
  }
  return value;
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const parsed: ParsedCliArgs = {
    help: false,
    decodedImage: "",
    backend: DEFAULT_BACKEND,
    entry: DEFAULT_ENTRY,
    minInt5: DEFAULT_MIN_INT5,
    maxCycles: DEFAULT_MAX_CYCLES,
    timer2Prescale: DEFAULT_TIMER2_PRESCALE,
    txToggle: DEFAULT_TX_TOGGLE,
    patchJsons: [],
    stockDat: null,
    aot: true,
    wavIn: null,
    wavOut: null,
    wavBits: 16,
    cmds: [],
    failOnOverrun: false,
    allowDvsFlash: false,
    outJson: null,
    json: false,
    skipStockAssertions: false,
  };

  const positionals: string[] = [];
  let endOfOptions = false;

  const takeValue = (flag: string, inlineVal: string | undefined, idx: number): [string, number] => {
    if (inlineVal !== undefined) {
      return [inlineVal, idx];
    }
    if (idx + 1 >= argv.length) {
      throw new CliUsageError(`argument ${flag}: expected one argument`);
    }
    return [argv[idx + 1], idx + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (endOfOptions) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      endOfOptions = true;
      continue;
    }
    if (token === "-h" || token === "--help") {
      parsed.help = true;
      return parsed;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const eqIdx = token.indexOf("=");
    const flag = eqIdx === -1 ? token : token.slice(0, eqIdx);
    const inlineVal = eqIdx === -1 ? undefined : token.slice(eqIdx + 1);

    const rejectInline = () => {
      if (inlineVal !== undefined) {
        throw new CliUsageError(`ignored explicit argument ${JSON.stringify(inlineVal)} for ${flag}`);
      }
    };

    switch (flag) {
      case "--backend": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        if (val !== "native") {
          throw new CliUsageError(`argument --backend: invalid choice: ${JSON.stringify(val)} (choose from 'native')`);
        }
        parsed.backend = val;
        break;
      }
      case "--entry": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.entry = val;
        break;
      }
      case "--min-int5": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.minInt5 = parseStrictIntArg(flag, val);
        break;
      }
      case "--max-cycles": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.maxCycles = parseStrictIntArg(flag, val);
        break;
      }
      case "--timer2-prescale": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.timer2Prescale = parseStrictIntArg(flag, val);
        break;
      }
      case "--tx-toggle": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.txToggle = val;
        break;
      }
      case "--patch-json": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.patchJsons.push(val);
        break;
      }
      case "--stock-dat": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.stockDat = val;
        break;
      }
      case "--aot": {
        rejectInline();
        parsed.aot = true;
        break;
      }
      case "--no-aot": {
        rejectInline();
        parsed.aot = false;
        break;
      }
      case "--wav-in": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.wavIn = val;
        break;
      }
      case "--wav-out": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.wavOut = val;
        break;
      }
      case "--wav-bits": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        const bits = parseStrictIntArg(flag, val);
        if (bits !== 16 && bits !== 24) {
          throw new CliUsageError(`argument --wav-bits: invalid choice: ${bits} (choose from 16, 24)`);
        }
        parsed.wavBits = bits;
        break;
      }
      case "--cmd": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.cmds.push(val);
        break;
      }
      case "--fail-on-overrun":
      case "--budget-fail": {
        rejectInline();
        parsed.failOnOverrun = true;
        break;
      }
      case "--allow-dvs-flash": {
        rejectInline();
        parsed.allowDvsFlash = true;
        break;
      }
      case "--out-json": {
        const [val, next] = takeValue(flag, inlineVal, i);
        i = next;
        parsed.outJson = val;
        break;
      }
      case "--json": {
        rejectInline();
        parsed.json = true;
        break;
      }
      case "--skip-stock-assertions": {
        rejectInline();
        parsed.skipStockAssertions = true;
        break;
      }
      default:
        throw new CliUsageError(`unrecognized argument: ${token}`);
    }
  }

  if (positionals.length !== 1) {
    throw new CliUsageError(
      positionals.length === 0
        ? "the following arguments are required: decoded_image"
        : `unrecognized arguments: ${positionals.slice(1).join(" ")}`,
    );
  }
  parsed.decodedImage = positionals[0];
  return parsed;
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(argv);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    process.stderr.write(`check-dsp-sys-emu: error: ${msg}\n`);
    return 2;
  }

  if (args.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  const txToggle = args.txToggle.trim() || null;
  let metrics: SysEmuMetrics;
  try {
    metrics = runSysEmu(args.decodedImage, {
      backend: args.backend,
      entry: args.entry,
      minInt5: args.minInt5,
      maxCycles: args.maxCycles,
      timer2Prescale: args.timer2Prescale,
      txToggle,
      patchJsons: args.patchJsons,
      stockDat: args.stockDat,
      verifyStock: true,
      aot: args.aot,
      wavIn: args.wavIn,
      wavOut: args.wavOut,
      wavBits: args.wavBits,
      cmds: args.cmds,
      failOnOverrun: args.failOnOverrun,
      allowDvsFlash: args.allowDvsFlash,
    });
    validateCompletionMetrics(metrics, { minInt5: args.minInt5 });
    if (!args.skipStockAssertions && args.patchJsons.length === 0) {
      validateStockMetrics(metrics, { txToggle: txToggle !== null });
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    process.stderr.write(`check-dsp-sys-emu: error: ${msg}\n`);
    return 2;
  }

  if (args.outJson !== null) {
    writeFileSync(args.outJson, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  }

  if (args.json) {
    console.log(JSON.stringify(metrics, null, 2));
  } else {
    console.log(
      `DSP 02-05 sys-emu OK (${args.backend}): ${Number(metrics.simulated_ms).toFixed(3)} ms ` +
        `(${metrics.total_cycles} cycles, active=${metrics.active_cycles}, ` +
        `idle=${metrics.idle_cycles}, megpd=${metrics.megpd_sleep_cycles}), ` +
        `INT5=${metrics.int5_frames}, SPI1=${metrics.spi1_transfers} ` +
        `(${Number(metrics.spi1_rate_hz).toFixed(1)} Hz), overruns=${metrics.audio_frame_overruns}, ` +
        `emifa_writes=${metrics.emifa_writes}`,
    );
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
