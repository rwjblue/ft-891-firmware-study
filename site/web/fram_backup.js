/**
 * Strictly read-only full 32 KiB FT-891 FRAM backup & integrity verifier over
 * Enhanced USB CAT (normal operating mode, NOT programming mode).
 *
 * Protocol: docs/cat.md ("Full FRAM backup over Enhanced USB CAT")
 * Integrity checks: tools/study-fram-verify.ts
 *
 * SAFETY: This module ONLY issues read-only `SPR` frames. It never constructs
 * or sends any FRAM write command.
 *
 * Clean-room MIT implementation.
 */

import { sha256Hex } from "./sha256.js";

export const FRAM_SIZE = 0x8000; // 32,768 bytes
export const FRAM_PAIRS = FRAM_SIZE / 2; // 16,384 two-byte reads
export const FRAM_SIGNATURE_HI = 0xa5;
export const FRAM_SIGNATURE_LO = 0x5a;
export const ALIGNMENT_START = 0x000a;
export const ALIGNMENT_END = 0x0138; // 302-byte factory alignment table
export const PATCH_ARENA_START = 0x556a;

const ASCII_S = 0x53;
const ASCII_P = 0x50;
const ASCII_R = 0x52;
const ASCII_SEMI = 0x3b;

/**
 * Build a 7-byte read-only `SPR` request frame for an even FRAM address (0x0000..0x7ffe):
 *   [ 'S', 'P', 'R', hi, lo, sum, ';' ]
 */
export function buildSprFrame(addr) {
  if (!Number.isInteger(addr) || addr < 0 || addr > 0x7ffe || (addr & 1) !== 0) {
    throw new Error(`SPR address must be an even integer in 0x0000..0x7ffe, got ${addr}`);
  }
  const hi = (addr >>> 8) & 0xff;
  const lo = addr & 0xff;
  const sum = (ASCII_S + ASCII_P + ASCII_R + hi + lo) & 0xff;
  return new Uint8Array([ASCII_S, ASCII_P, ASCII_R, hi, lo, sum, ASCII_SEMI]);
}

/**
 * Validate and unpack a fixed 9-byte `SPR` reply frame:
 *   [ 'S', 'P', 'R', hi, lo, b0, b1, sum, ';' ]
 * Never split on 0x3b: address, data, or checksum bytes can legally equal 0x3b.
 */
export function parseSprReply(reply, expectedAddr) {
  if (!(reply instanceof Uint8Array) || reply.length !== 9) {
    throw new Error(`SPR reply at 0x${expectedAddr.toString(16)}: expected 9 bytes, got ${reply ? reply.length : 0}`);
  }
  if (reply[0] !== ASCII_S || reply[1] !== ASCII_P || reply[2] !== ASCII_R) {
    throw new Error(`SPR reply at 0x${expectedAddr.toString(16)}: bad prefix`);
  }
  const echoedAddr = (reply[3] << 8) | reply[4];
  if (echoedAddr !== expectedAddr) {
    throw new Error(
      `SPR reply address mismatch: expected 0x${expectedAddr.toString(16)}, got 0x${echoedAddr.toString(16)}`
    );
  }
  if (reply[8] !== ASCII_SEMI) {
    throw new Error(
      `SPR reply at 0x${expectedAddr.toString(16)}: missing ';' terminator (got 0x${reply[8].toString(16)})`
    );
  }
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum = (sum + reply[i]) & 0xff;
  }
  if (sum !== reply[7]) {
    throw new Error(
      `SPR reply at 0x${expectedAddr.toString(16)}: bad checksum (expected 0x${sum.toString(16)}, got 0x${reply[7].toString(16)})`
    );
  }
  return [reply[5], reply[6]];
}

/**
 * Verify a single 32 KiB FRAM capture.
 */
export async function verifyFramDump(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length !== FRAM_SIZE) {
    throw new Error(`Expected exactly ${FRAM_SIZE} bytes per FRAM dump`);
  }
  for (const [offset, label] of [
    [2, "alignment"],
    [4, "user settings"],
  ]) {
    if (bytes[offset] !== FRAM_SIGNATURE_HI || bytes[offset + 1] !== FRAM_SIGNATURE_LO) {
      throw new Error(`Bad ${label} signature at 0x${offset.toString(16).padStart(4, "0")}`);
    }
  }
  let allZero = true;
  let allFF = true;
  for (let i = ALIGNMENT_START; i < ALIGNMENT_END; i++) {
    if (bytes[i] !== 0x00) allZero = false;
    if (bytes[i] !== 0xff) allFF = false;
  }
  if (allZero || allFF) {
    throw new Error("Blank factory alignment table (0x000a..0x0137)");
  }

  let arenaUsedBytes = 0;
  for (let i = PATCH_ARENA_START; i < FRAM_SIZE; i++) {
    if (bytes[i] !== 0x00 && bytes[i] !== 0xff) arenaUsedBytes++;
  }
  const sha256 = await sha256Hex(bytes);
  return {
    size: FRAM_SIZE,
    sha256,
    arenaUsedBytes,
    arenaSize: FRAM_SIZE - PATCH_ARENA_START,
  };
}

/**
 * Verify two independent full FRAM captures match byte-for-byte and pass
 * signature & alignment checks (matching `mise run study fram-verify`).
 */
export async function verifyFramBackupPair(pass1, pass2) {
  if (pass1 === pass2) {
    throw new Error("Supply two independent captures, not the same buffer");
  }
  const first = await verifyFramDump(pass1);
  if (!(pass2 instanceof Uint8Array) || pass2.length !== FRAM_SIZE) {
    throw new Error(`Expected exactly ${FRAM_SIZE} bytes for second FRAM pass`);
  }
  const secondSha = await sha256Hex(pass2);
  if (secondSha !== first.sha256) {
    throw new Error("FRAM passes differ; keep the radio idle and repeat both captures");
  }
  for (let i = 0; i < FRAM_SIZE; i++) {
    if (pass1[i] !== pass2[i]) {
      throw new Error(`FRAM passes differ at 0x${i.toString(16)}; repeat both captures`);
    }
  }
  return {
    ...first,
    pairVerified: true,
  };
}

/**
 * Capture one complete 32 KiB FRAM pass using 16,384 read-only `SPR` frames.
 */
export async function captureFramPass(
  transport,
  { onProgress = null, signal = null, timeoutMs = 1500, passIndex = 1, totalPasses = 2 } = {}
) {
  const out = new Uint8Array(FRAM_SIZE);
  if (typeof transport.clearInput === "function") {
    transport.clearInput();
  }
  for (let idx = 0; idx < FRAM_PAIRS; idx++) {
    if (signal?.aborted) {
      throw new Error("FRAM capture cancelled");
    }
    const addr = idx * 2;
    await transport.send(buildSprFrame(addr));
    const reply = await transport.readExactly(9, timeoutMs);
    if (!reply) {
      throw new Error(
        `Pass ${passIndex}: timeout reading FRAM 0x${addr.toString(16).padStart(4, "0")} — ` +
          `confirm radio is powered ON in normal mode (not PGM), Enhanced CAT port is selected, and CAT baud matches Menu 05-06`
      );
    }
    const [b0, b1] = parseSprReply(reply, addr);
    out[addr] = b0;
    out[addr + 1] = b1;
    if (onProgress && ((idx + 1) % 128 === 0 || idx === FRAM_PAIRS - 1)) {
      const passFrac = (idx + 1) / FRAM_PAIRS;
      const overallFrac = ((passIndex - 1) + passFrac) / totalPasses;
      onProgress(overallFrac, {
        passIndex,
        totalPasses,
        pairsDone: idx + 1,
        totalPairs: FRAM_PAIRS,
        addr: addr + 2,
      });
    }
  }
  return out;
}

/**
 * Parse a stock FT-891 `VERAH065H;` reply:
 *   `VER MV01-10 DSP02-05 LCD01-01;`
 * Returns `{ main, dsp, panel, raw }` or `null` if not a valid VER reply.
 */
export function parseVerReply(rawLine) {
  const s = String(rawLine || "").trim();
  const m = /^VER\s+MV(\d{2}-\d{2})\s+DSP(\d{2}-\d{2})\s+LCD(\d{2}-\d{2});?$/i.exec(s);
  if (!m) return null;
  return {
    main: m[1],
    dsp: m[2],
    panel: m[3],
    raw: s.endsWith(";") ? s : `${s};`,
  };
}

const BOARD_KEYS = ["main", "panel", "dsp"];

export const STOCK_BOARD_VERSIONS = Object.freeze({
  main: "01-10",
  panel: "01-01",
  dsp: "02-05",
});

export const NEWER_RADIO_STORAGE_KEY = "ft891-newer-factory-radio";

export function compareBoardVersion(a, b) {
  const pa = String(a || "")
    .split("-")
    .map((n) => Number.parseInt(n, 10));
  const pb = String(b || "")
    .split("-")
    .map((n) => Number.parseInt(n, 10));
  if (pa.length !== 2 || pb.length !== 2 || pa.some(Number.isNaN) || pb.some(Number.isNaN)) {
    return String(a || "").localeCompare(String(b || ""));
  }
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  return pa[1] - pb[1];
}

export function findNewerFactoryBoards(versions) {
  if (!versions || typeof versions !== "object") return [];
  const newer = [];
  for (const board of BOARD_KEYS) {
    const installedVersion = typeof versions[board] === "string" ? versions[board].trim() : "";
    if (!/^\d{2}-\d{2}$/.test(installedVersion)) continue;
    const targetVersion = STOCK_BOARD_VERSIONS[board];
    if (compareBoardVersion(installedVersion, targetVersion) > 0) {
      newer.push({ board, installedVersion, targetVersion });
    }
  }
  return newer;
}

export function formatNewerFactoryWarning(newerBoards) {
  if (!Array.isArray(newerBoards) || newerBoards.length === 0) return "";
  const labels = newerBoards
    .map((b) => `${b.board.toUpperCase()} V${b.installedVersion} (public Dec 2022 is V${b.targetVersion})`)
    .join(", ");
  const hasDsp = newerBoards.some((b) => b.board === "dsp");
  if (hasDsp) {
    return (
      `Newer factory firmware detected: ${labels}. Standard MAIN + PANEL Open Firmware works normally and never touches DSP. ` +
      `Leave DSP untouched — do not downgrade it to V${STOCK_BOARD_VERSIONS.dsp} ` +
      "(via Yaesu’s December 2022 updater or any flasher), which can lock front-panel controls and RX/TX " +
      "until Yaesu Technical Support restores the factory DSP version."
    );
  }
  return (
    `Newer factory firmware detected: ${labels}. Web Flasher automatically leaves newer boards untouched ` +
    "so they are not downgraded to Yaesu’s older December 2022 public release."
  );
}

// Sticky reminder only — NEVER used to authorize writes or skip CAT verification.
export function readNewerRadioNotice(storage = null) {
  try {
    const store = storage ?? globalThis.localStorage;
    const raw = store?.getItem?.(NEWER_RADIO_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const newer = findNewerFactoryBoards(parsed?.boards);
    if (!newer.length) return null;
    const boards = Object.fromEntries(newer.map((b) => [b.board, b.installedVersion]));
    return {
      boards,
      newerBoards: newer,
      seenAt: Number.isFinite(parsed?.seenAt) ? parsed.seenAt : 0,
    };
  } catch {
    return null;
  }
}

export function rememberNewerRadioVersions(versions, storage = null) {
  const incoming = findNewerFactoryBoards(versions);
  if (!incoming.length) return null;
  const existing = readNewerRadioNotice(storage)?.boards || {};
  const merged = { ...existing };
  for (const { board, installedVersion } of incoming) {
    if (!merged[board] || compareBoardVersion(installedVersion, merged[board]) > 0) {
      merged[board] = installedVersion;
    }
  }
  const record = { boards: merged, seenAt: Date.now() };
  try {
    const store = storage ?? globalThis.localStorage;
    store?.setItem?.(NEWER_RADIO_STORAGE_KEY, JSON.stringify(record));
  } catch {
    /* private mode / blocked storage */
  }
  return { ...record, newerBoards: findNewerFactoryBoards(merged) };
}

export function clearNewerRadioNotice(storage = null) {
  try {
    const store = storage ?? globalThis.localStorage;
    store?.removeItem?.(NEWER_RADIO_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

async function readCatId(transport, timeoutMs) {
  transport.clearInput?.();
  await transport.send(new TextEncoder().encode("ID;"));
  return (await transport.readAsciiReply(timeoutMs)) || "";
}

/** Check normal-mode CAT only. Release the port before the separate backup. */
export async function verifyCatConnection(transport, baud) {
  await transport.open(baud);
  try {
    return (await readCatId(transport, 1200)) === "ID0650;";
  } finally {
    await transport.close();
  }
}

async function queryRemainingVersionsOverCat(transport, idReply, { timeoutMs = 600 } = {}) {
  const enc = new TextEncoder();
  let verReply = "";
  let ver = null;
  let vsReply = "";
  if (typeof transport?.readAsciiReply === "function") {
    try {
      transport.clearInput?.();
      await transport.send(enc.encode("VERAH065H;"));
      verReply = (await transport.readAsciiReply(timeoutMs)) || "";
      ver = parseVerReply(verReply);
    } catch {
      /* non-fatal */
    }
    try {
      transport.clearInput?.();
      await transport.send(enc.encode("VS;"));
      const rawVs = (await transport.readAsciiReply(timeoutMs)) || "";
      if (rawVs && rawVs !== "?;") {
        vsReply = rawVs;
      }
    } catch {
      /* non-fatal */
    }
    transport.clearInput?.();
  }
  const radioIdentity = [idReply, ver?.raw || "", vsReply].filter(Boolean).join(" ");
  return {
    idReply,
    verReply,
    ver,
    vsReply,
    radioIdentity,
    inspectedAt: Date.now(),
  };
}

/**
 * Verify normal-mode FT-891 CAT (`ID0650;`) and, once confirmed, read board
 * versions (`VERAH065H;`, `VS;`) on the same read-only connection so downgrade
 * protection is active immediately after Step 2 Connect & Verify.
 */
export async function verifyCatAndInspect(transport, baud, { timeoutMs = 600 } = {}) {
  await transport.open(baud);
  try {
    const idReply = await readCatId(transport, 1200);
    if (idReply !== "ID0650;") {
      return { verified: false, radioVersions: null };
    }
    const radioVersions = await queryRemainingVersionsOverCat(transport, idReply, { timeoutMs });
    return { verified: true, radioVersions };
  } finally {
    await transport.close();
  }
}

/**
 * Query read-only radio identity & board versions over an already-open normal
 * CAT transport (`ID;`, `VERAH065H;`, `VS;`). Never mutates radio state.
 */
export async function queryRadioVersionsOverCat(transport, { timeoutMs = 600 } = {}) {
  let idReply = "";
  if (typeof transport?.readAsciiReply === "function") {
    try {
      idReply = await readCatId(transport, timeoutMs);
    } catch {
      /* non-fatal */
    }
  }
  return queryRemainingVersionsOverCat(transport, idReply, { timeoutMs });
}

/**
 * Perform a complete dual-pass read-only FRAM backup over normal Enhanced USB CAT
 * and verify both passes match byte-for-byte with valid signatures & alignment.
 */
export async function captureVerifiedFramBackup(
  transport,
  { baud = 38400, onProgress = null, onLog = null, signal = null, timeoutMs = 1500 } = {}
) {
  const log = onLog || (() => {});
  const stopBits = Number(transport?.stopBits) || 2;
  log(`Opening Enhanced CAT port at ${baud} baud (8-N-${stopBits}, read-only SPR)…`, "dim");
  await transport.open(baud);
  try {
    // Best-effort read-only radio identity & board-version snapshot (ID; VERAH065H; VS;)
    const radioVersions = await queryRadioVersionsOverCat(transport, { timeoutMs: 500 });
    const radioIdentity = radioVersions.radioIdentity;
    if (radioIdentity) log(`Radio CAT snapshot: ${radioIdentity}`, "dim");

    log("Pass 1/2: reading 32,768 bytes (16,384 SPR pairs) — keep radio idle…", "dim");
    const pass1 = await captureFramPass(transport, {
      onProgress,
      signal,
      timeoutMs,
      passIndex: 1,
      totalPasses: 2,
    });
    const pass1CapturedAt = Date.now();
    log("Pass 1/2 complete. Starting independent Pass 2/2…", "ok");
    const pass2 = await captureFramPass(transport, {
      onProgress,
      signal,
      timeoutMs,
      passIndex: 2,
      totalPasses: 2,
    });
    const pass2CapturedAt = Date.now();
    log("Pass 2/2 complete. Verifying byte-for-byte match & alignment signatures…", "dim");
    const verified = await verifyFramBackupPair(pass1, pass2);
    log(
      `FRAM backup verified: ${verified.size} bytes, SHA-256 ${verified.sha256.slice(0, 16)}…, ` +
        `alignment table populated, patch arena ${verified.arenaUsedBytes}/${verified.arenaSize} B used.`,
      "ok"
    );
    return {
      bytes: pass1,
      pass1Bytes: pass1,
      pass2Bytes: pass2,
      sha256: verified.sha256,
      arenaUsedBytes: verified.arenaUsedBytes,
      arenaSize: verified.arenaSize,
      baud,
      stopBits,
      radioIdentity,
      radioVersions,
      pass1CapturedAt,
      pass2CapturedAt,
      capturedAt: pass2CapturedAt,
    };
  } finally {
    await transport.close();
  }
}

const DEFAULT_SERIAL_OPEN_SETTLE_MS = 300;

function detectSerialPlatform(platform) {
  if (typeof platform === "string" && platform.trim()) {
    const p = platform.trim().toLowerCase();
    if (p.includes("mac") || p.includes("darwin")) return "macos";
    if (p.includes("win")) return "windows";
    if (p.includes("linux")) return "linux";
    return p;
  }
  const raw =
    globalThis.navigator?.userAgentData?.platform ||
    globalThis.navigator?.platform ||
    globalThis.navigator?.userAgent ||
    "";
  if (/mac|darwin/i.test(raw)) return "macos";
  if (/win/i.test(raw)) return "windows";
  if (/linux/i.test(raw)) return "linux";
  return "generic";
}

function rawErrorDetail(err) {
  if (!err) return "Failed to open serial port.";
  const name = typeof err?.name === "string" ? err.name.trim() : "";
  const msg = typeof err?.message === "string" ? err.message.trim() : String(err).trim();
  if (name && msg && !msg.startsWith(`${name}:`)) return `${name}: ${msg}`;
  return msg || name || "Failed to open serial port.";
}

/**
 * Returns true when an error came from a transient/stale `SerialPort.open()`
 * failure that is safe to close-and-retry once BEFORE any command is sent.
 */
export function isRetryableSerialOpenError(err) {
  if (!err) return false;
  const name = String(err?.name || "");
  if (name === "NotFoundError" || name === "SecurityError" || name === "AbortError") {
    return false;
  }
  if (name === "InvalidStateError" || name === "NetworkError") return true;
  const msg = String(err?.message || err || "");
  return /failed to execute ['"]open['"] on ['"]serialport['"]|failed to open serial port|port is already open/i.test(
    msg
  );
}

/**
 * Returns true when an error represents a `SerialPort.open()` failure.
 */
export function isSerialOpenError(err) {
  if (!err) return false;
  if (isRetryableSerialOpenError(err)) return true;
  const name = String(err?.name || "");
  const msg = String(err?.message || err || "");
  return (
    name === "OpenError" ||
    /failed to execute ['"]open['"] on ['"]serialport['"]|failed to open serial port/i.test(msg)
  );
}

/**
 * Attempt `openFn()` and, on a pre-write `InvalidStateError` or `NetworkError`,
 * safely close any stale handle, wait briefly, and retry once.
 * Never retries after a write has started or if aborted/disconnected.
 */
export async function openSerialPortWithRetry(
  port,
  openFn,
  {
    settleMs = DEFAULT_SERIAL_OPEN_SETTLE_MS,
    signal = null,
    shouldAbort = null,
    hasStartedWrite = null,
    onCloseBeforeRetry = null,
    onRetry = null,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {}
) {
  const aborted = () => Boolean(signal?.aborted || shouldAbort?.() || port?.connected === false);
  try {
    return await openFn();
  } catch (firstErr) {
    if (!isRetryableSerialOpenError(firstErr) || aborted() || Boolean(hasStartedWrite?.())) {
      throw firstErr;
    }
    try {
      onRetry?.(firstErr);
    } catch {
      /* logging must never block recovery */
    }
    try {
      await onCloseBeforeRetry?.();
    } catch {
      /* ignore transport cleanup errors before retry */
    }
    try {
      if (typeof port?.close === "function") {
        await port.close();
      }
    } catch {
      /* ignore stale-handle close errors before retry */
    }
    if (aborted() || Boolean(hasStartedWrite?.())) {
      throw firstErr;
    }
    if (settleMs > 0) {
      await sleep(settleMs);
    }
    if (aborted() || Boolean(hasStartedWrite?.())) {
      throw firstErr;
    }
    return await openFn();
  }
}

/**
 * Format a `SerialPort.open()` error into actionable recovery guidance for
 * operators (preserving the raw browser error detail for diagnostics).
 */
export function formatSerialOpenError(err, { platform, target = "" } = {}) {
  const resolvedPlatform = detectSerialPlatform(platform);
  const detail = rawErrorDetail(err);
  const isAlreadyOpen =
    err?.name === "InvalidStateError" || /already open/i.test(detail);
  const cleanTarget = String(target || "").trim().toLowerCase();
  const boardLabel =
    cleanTarget === "main" || cleanTarget === "panel" || cleanTarget === "dsp"
      ? cleanTarget.toUpperCase()
      : "";
  const headline = boardLabel
    ? `Could not open the serial port for ${boardLabel} — no erase or write was sent.`
    : cleanTarget === "cat" || cleanTarget === "upgrade"
      ? "Could not open the serial port for CAT verification."
      : "Could not open the serial port — no commands were sent.";

  const tips = [];
  if (isAlreadyOpen) {
    tips.push(
      "This serial handle was already open in Chrome and a single close-and-retry did not clear it — unplug/replug USB or click Re-select serial port."
    );
  }
  tips.push(
    "Close any other CAT or logging program that may hold the port (WSJT-X, FLRig, Hamlib/rigctld, JS8Call, or another browser tab)."
  );
  tips.push(
    "Confirm you picked the FT-891’s Enhanced USB port (not the Standard port). Chrome’s picker can truncate long CP2105 names — click Re-select serial port to try the other Enhanced entry."
  );
  if (resolvedPlatform === "macos") {
    tips.push(
      "macOS tip: if Chrome lists duplicate CP2105 entries (Silicon Labs cu.SLAB_USBtoUART* alongside Apple’s built-in cu.usbserial-*), re-select the other entry or unplug/replug USB. If the conflict persists, uninstall the legacy Silicon Labs VCP driver so only Apple’s built-in CP210x driver remains."
    );
  } else if (resolvedPlatform === "windows") {
    tips.push(
      "Windows tip: confirm the Enhanced COM port number in Device Manager → Ports (COM & LPT), then unplug/replug USB if the COM handle stayed busy."
    );
  } else {
    tips.push(
      "Unplug and replug the USB-B cable, then click Re-select serial port to bind a fresh handle."
    );
  }

  const summary = `${headline} ${tips.join(" ")} (${detail})`;
  const logLines = [
    `ERROR — ${headline}`,
    ...tips.map((tip) => `  • ${tip}`),
    `  Browser detail: ${detail}`,
  ];
  return {
    isSerialOpenError: isSerialOpenError(err),
    platform: resolvedPlatform,
    headline,
    tips,
    detail,
    summary,
    logLines,
  };
}

/**
 * Minimal 8-N-2 WebSerial transport for stock FT-891 CAT mode (cat_sci4_init
 * configures SCI4 8-N-2, io_smr_4 = 0x08; used by read-only FRAM backup and
 * CAT version queries like VS; / VERAH065H;).
 */
export class WebSerialCatTransport {
  constructor(port, { stopBits = 2, onOpenRetry = null, signal = null } = {}) {
    this.port = port;
    this.stopBits = stopBits;
    this.onOpenRetry = onOpenRetry;
    this.signal = signal;
    this._reader = null;
    this._writer = null;
    this._pumping = false;
    this.buf = new Uint8Array(0);
    this._waiter = null;
  }

  async open(baud = 38400) {
    await openSerialPortWithRetry(
      this.port,
      () =>
        this.port.open({
          baudRate: baud,
          dataBits: 8,
          stopBits: this.stopBits,
          parity: "none",
          flowControl: "none",
        }),
      {
        signal: this.signal,
        onCloseBeforeRetry: () => this.close(),
        onRetry: this.onOpenRetry,
      }
    );
    this.buf = new Uint8Array(0);
    this._waiter = null;
    this._writer = this.port.writable.getWriter();
    this._reader = this.port.readable.getReader();
    this._pumping = true;
    this._pump();
  }

  async _pump() {
    try {
      while (this._pumping) {
        const { value, done } = await this._reader.read();
        if (done) break;
        if (value && value.length) {
          const merged = new Uint8Array(this.buf.length + value.length);
          merged.set(this.buf);
          merged.set(value, this.buf.length);
          this.buf = merged;
          if (this._waiter) {
            const w = this._waiter;
            this._waiter = null;
            w();
          }
        }
      }
    } catch {
      /* cancelled on close */
    }
  }

  clearInput() {
    this.buf = new Uint8Array(0);
  }

  async send(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
    await this._writer.write(arr);
  }

  async readExactly(n, timeoutMs = 1500) {
    const deadline = performance.now() + timeoutMs;
    while (this.buf.length < n) {
      const rem = deadline - performance.now();
      if (rem <= 0) break;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this._waiter = null;
          resolve();
        }, rem);
        this._waiter = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
    if (this.buf.length < n) return null;
    const out = this.buf.slice(0, n);
    this.buf = this.buf.slice(n);
    return out;
  }

  /** Read an ASCII CAT reply terminated by ';' (for text verbs like VS;/VERAH065H;). */
  async readAsciiReply(timeoutMs = 1000, maxBytes = 512) {
    const deadline = performance.now() + timeoutMs;
    while (true) {
      const semiIdx = this.buf.indexOf(ASCII_SEMI);
      if (semiIdx >= 0) {
        const out = this.buf.slice(0, semiIdx + 1);
        this.buf = this.buf.slice(semiIdx + 1);
        return new TextDecoder("ascii").decode(out);
      }
      if (this.buf.length >= maxBytes) {
        throw new Error("CAT reply exceeded maximum length without terminator");
      }
      const rem = deadline - performance.now();
      if (rem <= 0) return null;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this._waiter = null;
          resolve();
        }, rem);
        this._waiter = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }

  async close() {
    this._pumping = false;
    try {
      if (this._writer) this._writer.releaseLock();
    } catch {
      /* ignore */
    }
    try {
      if (this._reader) await this._reader.cancel();
    } catch {
      /* ignore */
    }
    try {
      if (this._reader) this._reader.releaseLock();
    } catch {
      /* ignore */
    }
    this._writer = null;
    this._reader = null;
    try {
      await this.port.close();
    } catch {
      /* ignore */
    }
  }
}
