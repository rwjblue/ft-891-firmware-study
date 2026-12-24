/** TypeScript bindings and runtime helpers for the Rust FT-891 simulator (`ft891-sim-napi`). */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, join, resolve } from "node:path";
import { composeStack, type StockProfileLike } from "./patchsim.ts";
import { buildNapiAddon, REPO_ROOT, resolveRustSimDir, simBackend } from "./simbuild.ts";

export { buildNapiAddon, REPO_ROOT, resolveRustSimDir, simBackend };

export const LCD_WIDTH = 160;
export const LCD_HEIGHT = 48;
export const LCD_FB_SIZE = 960;
export const FRAM_SIZE = 32768;
export const FLASH_SIZE = 393216;
export const RAM_BASE = 0x00ff2000;
export const RAM_SIZE = 40960;
export const DSP_L2_BASE = 0x11800000;
export const DSP_L2_SIZE = 256 * 1024;
export const DSP_AUDIO_SAMPLE_RATE = 96000;

export const STEP_OK = 0;
export const STEP_FAULT = -1;
export const STEP_OBS_ERROR = -2;

export const OBS_ABI_VERSION = 1;
export const OBS_MAX_RULES = 256;
export const OBS_HARD_MAX_EVENTS = 1_048_576;

export const OBS_BOARD_MAIN = 1;
export const OBS_BOARD_PANEL = 2;
export const OBS_BOARD_FRAM = 3;

export const OBS_WATCH_READ = 0x01;
export const OBS_WATCH_WRITE = 0x02;
export const OBS_WATCH_VECTOR = 0x04;
export const OBS_WATCH_EXC = 0x08;
export const OBS_WATCH_CONTROL = 0x10;
export const OBS_WATCH_ORIGIN = 0x20;
export const OBS_WATCH_DEST = 0x40;
export const OBS_WATCH_CONTROL_ALL = 0x80;

export const OBS_FLAG_HAS_REGS = 0x01;
export const OBS_FLAG_DELAY_SLOT = 0x02;

export const OBS_FRAM_WREN = 101;
export const OBS_FRAM_WRDI = 102;
export const OBS_FRAM_RDSR = 103;
export const OBS_FRAM_WRSR = 104;
export const OBS_FRAM_READ = 105;
export const OBS_FRAM_WRITE = 106;
export const OBS_FRAM_UNKNOWN_CMD = 107;
export const OBS_FRAM_INCOMPLETE = 108;

export const OBS_FRAM_FLAG_COMMITTED = 0x01;
export const OBS_FRAM_FLAG_WP_HIGH = 0x02;
export const OBS_FRAM_FLAG_WEL_SET = 0x04;
export const OBS_FRAM_FLAG_BP_BLOCKED = 0x08;
export const OBS_FRAM_FLAG_PARTIAL = 0x10;
export const OBS_FRAM_FLAG_AMBIGUOUS = 0x20;
export const OBS_FRAM_FLAG_IN_IRQ = 0x40;

export const DVS_GUARD_TRIP_NAMES: Readonly<Record<number, string>> = {
  0: "none",
  1: "emifa_sbl_write",
  2: "emifa_nor_write",
  3: "dvs_writer_entry",
  4: "dvs_state_unexpected_write",
};

export const DSP_MODE_NAMES: Readonly<Record<number, string>> = {
  0: "USB",
  1: "LSB",
  2: "CW-L",
  3: "RTTY-L",
  4: "DATA-L",
  5: "AM",
  6: "FM",
  7: "CW-U",
  8: "RTTY-U",
  9: "DATA-U",
};

export const DVS_MODE_NAMES: Readonly<Record<number, string>> = {
  0: "IDLE",
  1: "ERASING",
  2: "RECORDING",
  3: "PLAYING",
  4: "ERROR",
};

export const OBS_KIND_NAMES: Readonly<Record<number, string>> = {
  1: "data_read",
  2: "data_write",
  3: "vector_read",
  4: "exc_read",
  5: "exc_write",
  6: "call",
  7: "return",
  8: "jump",
  9: "bra_s",
  10: "trap",
  11: "irq",
  12: "rte",
  13: "syscall",
  101: "fram_wren",
  102: "fram_wrdi",
  103: "fram_rdsr",
  104: "fram_wrsr",
  105: "fram_read",
  106: "fram_write",
  107: "fram_unknown_cmd",
  108: "fram_incomplete",
};

export const OBS_BOARD_NAMES: Readonly<Record<number, string>> = {
  [OBS_BOARD_MAIN]: "main",
  [OBS_BOARD_PANEL]: "panel",
  [OBS_BOARD_FRAM]: "fram",
};

/** Front-panel key IDs matching `ft891-sim-core` board definitions. */
export const Key = {
  MULTI: 0,
  F: 1,
  A: 2,
  B: 3,
  CLAR: 4,
  C: 5,
  QMB: 6,
  M_TO_A: 7,
  A_TO_M: 8,
  VM: 9,
  AB: 10,
  BAND: 11,
  FAST: 12,
  POWER: 13,
} as const;

export type KeyId = (typeof Key)[keyof typeof Key];

export const KEY_BY_NAME: Readonly<Record<string, KeyId>> = {
  multi: Key.MULTI,
  f: Key.F,
  a: Key.A,
  b: Key.B,
  clar: Key.CLAR,
  c: Key.C,
  qmb: Key.QMB,
  m_to_a: Key.M_TO_A,
  a_to_m: Key.A_TO_M,
  vm: Key.VM,
  ab: Key.AB,
  band: Key.BAND,
  fast: Key.FAST,
  power: Key.POWER,
  "m->a": Key.M_TO_A,
  "a->m": Key.A_TO_M,
  "v/m": Key.VM,
  "a/b": Key.AB,
  "band/mode": Key.BAND,
  mode: Key.BAND,
  pwr: Key.POWER,
  lock: Key.POWER,
};

export function resolveKey(key: KeyId | number | string): KeyId {
  if (typeof key === "number") {
    if (Number.isInteger(key) && key >= Key.MULTI && key <= Key.POWER) {
      return key as KeyId;
    }
    throw new RangeError(`unknown FT-891 key ${key}`);
  }
  const name = key.trim().toLowerCase();
  if (!Object.hasOwn(KEY_BY_NAME, name)) {
    throw new Error(`unknown FT-891 key ${JSON.stringify(key)}`);
  }
  return KEY_BY_NAME[name];
}

export function iterKeyNames(): string[] {
  return Object.keys(Key);
}

// --- Native N-API addon interface matching crates/ft891-sim-napi/index.d.ts ---

interface NativeJsDspOptions {
  enableAot?: boolean;
  allowDvsFlash?: boolean;
  failOnOverrun?: boolean;
}

export interface SimStatus {
  simMs: number;
  mainPc: number;
  panelPc: number;
  mainFaultPc: number;
  panelFaultPc: number;
  mainFaultWord: number;
  panelFaultWord: number;
  mainStatus: number;
  panelStatus: number;
  panelLeds: number;
  txLed: boolean;
  rxLed: boolean;
  vddDecivolts: number;
  lcdWriteCount: number;
  framReadCount: number;
  framWriteCount: number;
  sci5TxTotal: number;
  sci4PanelTxTotal: number;
  mainInsns: number;
  panelInsns: number;
  mainWdtKicks: number;
  panelWdtKicks: number;
  mainWdtMaxGapMs: number;
  panelWdtMaxGapMs: number;
  mainWdtOverflows: number;
  panelWdtOverflows: number;
  fc50CmdCount: number;
  mainWdtEnabled: boolean;
  panelWdtEnabled: boolean;
  fc50Attached: boolean;
  fc50WaitActive: boolean;
  sidetoneHz: number;
  rfScopeEnabled: boolean;
  fc50Matched: boolean;
  fc50Bypassed: boolean;
  fc50Swr10: number;
  fc50MemCount: number;
  fc50TuneCount: number;
  atasAttached: boolean;
  atasMotorDir: number;
  atasPosUm: number;
  atasTargetUm: number;
  atasSwr10: number;
  atasOvercurrent: boolean;
  atasMoveMs: number;
}

interface NativeJsDspSummary {
  versionMajor: number;
  versionMinor: number;
  linkReady: boolean;
  txActive: boolean;
  rxMode: number;
  txMode: number;
  agcEnable: boolean;
  agcMode: number;
  widthCode: number[];
  rxIfShift: number;
  txIfShift: number;
  cwPitch10hz: number;
  dnrLevel: number;
  autoNotch: number;
  manualNotch: number;
  contourFreq: number;
  contourLevel: number;
  contourWidth: number;
  apf: number;
  nbCfg: number;
  nbLevel: number;
  txProcLevel: number;
  cmdCount: number;
  pollCount: number;
}

export interface DspSummary extends NativeJsDspSummary {
  readonly rxWidthOp: number | null;
  readonly rxWidthCode: number | null;
  readonly rxRebuildCount: number;
  readonly rxModeName: string;
  readonly txModeName: string;
  readonly rxIfShiftHz: number;
}

interface NativeJsRxFilter {
  rebuilds: number;
  widthOp: number;
  widthCode: number;
}

interface NativeJsDvsState {
  mode: number;
  activeCh: number;
  emptyMask: number;
  elapsedMs: number;
  remainingMs: number;
  eventSeq: number;
  durationMs: number[];
}

export interface DvsState extends NativeJsDvsState {
  readonly modeName: string;
}

export interface DspCmd {
  op: number;
  lo: number;
  hi: number;
  arg: number;
}

interface NativeJsDspRtStatus {
  attached: boolean;
  inReset: boolean;
  cpuStatus: number;
  reachedMain: boolean;
  aotActive: boolean;
  aotCacheHit: boolean;
  dvsFlashGuard: boolean;
  dvsGuardTrip: number;
  pc: number;
  faultPc: number;
  faultAddr: number;
  dvsGuardPc: number;
  dvsGuardAddr: number;
  totalCycles: number;
  activeCycles: number;
  idleCycles: number;
  megpdSleepCycles: number;
  packetsExecuted: number;
  int5Frames: number;
  audioFramesPublished: number;
  audioFramesConsumed: number;
  audioFrameOverruns: number;
  emifaWrites: number;
  emifaSblFaults: number;
  uartRxCount: number;
  uartTxCount: number;
  spi1Transfers: number;
  int5Count: number;
  int5CyclesMin: number;
  int5CyclesMax: number;
  int5CyclesSum: number;
  int5Overruns: number;
  frame4msCount: number;
  frame4msActiveMin: number;
  frame4msActiveMax: number;
  frame4msActiveSum: number;
  frame4msOverruns: number;
  gp10HighCycles: number;
  gp11HighCycles: number;
  txAudioBlocks: number;
  txAudioChecksum: bigint;
}

export interface DspRtStatus extends NativeJsDspRtStatus {
  readonly dvsGuardTripName: string;
  toDict(): Record<string, unknown>;
}

export interface ObsRule {
  board: number;
  flags: number;
  lo?: number;
  hi?: number;
}

interface NativeJsObsEvent {
  seq: number;
  simMs: number;
  insn: number;
  fgInsn: number;
  epoch: number;
  pc: number;
  addr: number;
  value: number;
  oldValue: number;
  initiatorPc: number;
  txId: number;
  er: number[];
  sp: number;
  irqDepth: number;
  aux: number;
  board: number;
  kind: number;
  width: number;
  ccr: number;
  exr: number;
  flags: number;
}

export interface ObsEvent {
  readonly seq: number;
  readonly simMs: number;
  readonly epoch: number;
  readonly board: string;
  readonly kind: string;
  readonly insn: number;
  readonly fgInsn: number;
  readonly pc: number;
  readonly addr: number;
  readonly value: number;
  readonly oldValue: number;
  readonly initiatorPc: number;
  readonly txId: number;
  readonly er: readonly number[];
  readonly sp: number;
  readonly ccr: number;
  readonly exr: number;
  readonly width: number;
  readonly irqDepth: number;
  readonly aux: number;
  readonly flags: number;
}

export interface ObsStatus {
  version: number;
  epoch: number;
  capacity: number;
  buffered: number;
  emitted: number;
  totalMatched: number;
  dropped: number;
  enabled: boolean;
  overflow: boolean;
  framEnabled: boolean;
}

interface NativeRadioSim {
  [Symbol.dispose](): void;
  close(): void;
  readonly isClosed: boolean;
  loadMain(bytes: Uint8Array): void;
  loadPanel(bytes: Uint8Array): void;
  loadDspBin(bytes: Uint8Array, entryPc?: number | null): void;
  loadDspDat(bytes: Uint8Array): void;
  loadDsp(bytes: Uint8Array, entryPc?: number | null): void;
  detachDsp(): void;
  setDspOptions(options: NativeJsDspOptions): void;
  setDspAudioRxPcm(samples?: Int32Array | null): void;
  setDspAudioTxCapture(enabled: boolean): void;
  drainDspAudioTxPcm(maxFrames?: number | null): Int32Array;
  reset(): void;
  stepMs(ms: number): number;
  setKey(key: number, pressed: boolean): void;
  turnMainDial(steps: number): void;
  turnMulti(steps: number): void;
  turnEnc3(steps: number): void;
  setAfPot(value: number): void;
  setPtt(micPtt: boolean, dataPtt?: boolean | null): void;
  setCwKey(dot: boolean, dash: boolean, txReq?: boolean | null): void;
  setFc50(attached: boolean, waitMs?: number | null): void;
  setFc50Load(antennaSwr10: number, matchedSwr10: number, tuneMs: number): void;
  setAtas(
    attached: boolean,
    posUm?: number | null,
    minSwr10?: number | null,
    coastMs?: number | null,
    overcurrent?: boolean | null,
  ): void;
  setRfScope(enabled: boolean): void;
  setWdtTimeout(mainTimeoutMs: number, panelTimeoutMs?: number | null): void;
  setMeters(
    smeterRaw: number,
    vddAdc: number,
    fwdPowerAdc: number,
    revPowerAdc: number,
    alcAdc: number,
    idAdc: number,
    txCompRaw: number,
  ): void;
  setDvsPlayback(durationMs: number, emptyMask?: number | null): void;
  setDvsChannel(ch: number, durationMs: number, empty?: boolean | null): void;
  catWrite(bytes: Uint8Array | string): number;
  catRead(maxLen?: number | null): Uint8Array;
  getLcd(): Uint8Array;
  getFram(): Uint8Array;
  setFram(bytes: Uint8Array): void;
  seedFramPowerOn(): void;
  readMainRam(addr: number): number;
  readMainRamBytes(addr: number, len: number): Uint8Array;
  readPanelRam(addr: number): number;
  readPanelRamBytes(addr: number, len: number): Uint8Array;
  readDspL2(addr: number, len: number): Uint8Array;
  readDspL2Byte(addr: number): number;
  readDspDvsNor(addr: number, len: number): Uint8Array;
  mainIoShadow(addr: number): number;
  getStatus(): SimStatus;
  getDspSummary(): NativeJsDspSummary;
  getDspRtStatus(): NativeJsDspRtStatus;
  getRxFilter(): NativeJsRxFilter;
  getDvsState(): NativeJsDvsState;
  getDspLog(maxEntries?: number | null): DspCmd[];
  stateSize(): number;
  snapshot(): Uint8Array;
  restore(bytes: Uint8Array): void;
  observerEnable(
    rules: ObsRule[],
    maxEvents?: number | null,
    observeFram?: boolean | null,
  ): void;
  observerDisable(): void;
  observerStatus(): ObsStatus;
  observerDrain(maxEvents?: number | null): NativeJsObsEvent[];
  observerSnapshotCheckpoint(): Uint8Array;
  observerRestoreCheckpoint(checkpoint: Uint8Array): void;
}

interface NapiAddonModule {
  RadioSim: new () => NativeRadioSim;
  abiVersion(): number;
  stateSize(): number;
  OBS_ABI_VERSION: number;
  MAIN_FLASH_OFFSET: number;
  PANEL_FLASH_OFFSET: number;
  MAIN_RAM_OFFSET: number;
  MAIN_IO_EXT_OFFSET: number;
  MAIN_IO_OFFSET: number;
}

const require = createRequire(import.meta.url);
const addonCache = new Map<string, NapiAddonModule>();

export function loadNapiAddon(addonPath?: string): NapiAddonModule {
  const path = addonPath ? resolve(addonPath) : buildNapiAddon();
  const cached = addonCache.get(path);
  if (cached) return cached;
  const loaded = require(path) as NapiAddonModule;
  addonCache.set(path, loaded);
  return loaded;
}

export class SimFaultError extends Error {
  readonly status: SimStatus;
  readonly dspRt: DspRtStatus | null;

  constructor(status: SimStatus, dspRt: DspRtStatus | null = null) {
    let msg =
      `FT-891 sim CPU fault at ${status.simMs} ms: ` +
      `MAIN(status=${status.mainStatus}, fault_pc=0x${status.mainFaultPc.toString(16).padStart(6, "0")}, ` +
      `word=0x${status.mainFaultWord.toString(16).padStart(4, "0")}) ` +
      `PANEL(status=${status.panelStatus}, fault_pc=0x${status.panelFaultPc.toString(16).padStart(6, "0")}, ` +
      `word=0x${status.panelFaultWord.toString(16).padStart(4, "0")})`;
    if (dspRt !== null && dspRt.attached) {
      msg +=
        ` DSP(status=${dspRt.cpuStatus}, pc=0x${dspRt.pc.toString(16).padStart(8, "0")}, ` +
        `fault_pc=0x${dspRt.faultPc.toString(16).padStart(8, "0")}, ` +
        `fault_addr=0x${dspRt.faultAddr.toString(16).padStart(8, "0")}, ` +
        `guard=${dspRt.dvsGuardTripName}, ` +
        `overruns=${dspRt.audioFrameOverruns}/${dspRt.int5Overruns}/${dspRt.frame4msOverruns})`;
    }
    super(msg);
    this.name = "SimFaultError";
    this.status = status;
    this.dspRt = dspRt;
  }
}

export class SimObserverError extends Error {
  readonly status: ObsStatus | null;

  constructor(message: string, status: ObsStatus | null = null) {
    super(message);
    this.name = "SimObserverError";
    this.status = status;
  }
}

function clampS24(v: number): number {
  if (v > 8388607) return 8388607;
  if (v < -8388608) return -8388608;
  return v;
}

/** Load PCM16/24/32 or IEEE float32 mono/stereo WAV and resample cleanly to 96 kHz s24 pairs. */
export function loadWav96kPairs(path: string): number[] {
  const raw = readFileSync(path);
  if (
    raw.length < 44 ||
    raw.subarray(0, 4).toString("ascii") !== "RIFF" ||
    raw.subarray(8, 12).toString("ascii") !== "WAVE"
  ) {
    throw new Error(`invalid RIFF/WAVE header in ${path}`);
  }
  let pos = 12;
  let fmtTag = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let dataBytes: Buffer | null = null;

  while (pos + 8 <= raw.length) {
    const cid = raw.subarray(pos, pos + 4).toString("ascii");
    const csz = raw.readUInt32LE(pos + 4);
    const payload = pos + 8;
    if (payload + csz > raw.length) {
      throw new Error(`truncated WAV chunk ${JSON.stringify(cid)} in ${path}`);
    }
    if (cid === "fmt ") {
      if (csz < 16) throw new Error(`WAV fmt chunk too small in ${path}`);
      fmtTag = raw.readUInt16LE(payload);
      channels = raw.readUInt16LE(payload + 2);
      sampleRate = raw.readUInt32LE(payload + 4);
      bits = raw.readUInt16LE(payload + 14);
      if (fmtTag === 0xfffe && csz >= 40) {
        fmtTag = raw.readUInt16LE(payload + 24);
      }
    } else if (cid === "data") {
      dataBytes = raw.subarray(payload, payload + csz);
    }
    pos = payload + csz + (csz & 1);
  }
  if (dataBytes === null || sampleRate <= 0 || (channels !== 1 && channels !== 2)) {
    throw new Error(`unsupported or incomplete WAV file ${path}`);
  }
  const bps = Math.trunc(bits / 8);
  const frameBytes = bps * channels;
  const nIn = Math.trunc(dataBytes.length / frameBytes);

  const dec = (off: number): number => {
    if (fmtTag === 1 && bits === 16) {
      return dataBytes.readInt16LE(off) * 256;
    }
    if (fmtTag === 1 && bits === 24) {
      const u = dataBytes[off] | (dataBytes[off + 1] << 8) | (dataBytes[off + 2] << 16);
      return u & 0x800000 ? u - 0x1000000 : u;
    }
    if (fmtTag === 1 && bits === 32) {
      const v = dataBytes.readInt32LE(off);
      return clampS24(v >= 0 ? Math.trunc(v / 256) : -Math.trunc(-v / 256));
    }
    if (fmtTag === 3 && bits === 32) {
      let f = dataBytes.readFloatLE(off);
      if (Number.isNaN(f)) return 0;
      f = Math.max(-1.0, Math.min(1.0, f));
      return clampS24(Math.round(f * 8388607.0));
    }
    throw new Error(`unsupported WAV format=${fmtTag} bits=${bits}`);
  };

  const inS0: number[] = [];
  const inS1: number[] = [];
  for (let i = 0; i < nIn; i++) {
    const base = i * frameBytes;
    inS0.push(dec(base));
    inS1.push(channels === 2 ? dec(base + bps) : 0);
  }
  if (sampleRate === DSP_AUDIO_SAMPLE_RATE || nIn === 0) {
    const out: number[] = [];
    for (let i = 0; i < nIn; i++) {
      out.push(inS0[i], inS1[i]);
    }
    return out;
  }

  const nOut = Math.max(
    1,
    Math.trunc((nIn * DSP_AUDIO_SAMPLE_RATE + Math.trunc(sampleRate / 2)) / sampleRate),
  );
  const out: number[] = [];
  for (let j = 0; j < nOut; j++) {
    const srcPos = (j * sampleRate) / DSP_AUDIO_SAMPLE_RATE;
    const i0 = Math.trunc(srcPos);
    if (i0 >= nIn - 1) {
      out.push(inS0[nIn - 1], inS1[nIn - 1]);
    } else {
      const frac = srcPos - i0;
      out.push(
        clampS24(Math.round(inS0[i0] + (inS0[i0 + 1] - inS0[i0]) * frac)),
        clampS24(Math.round(inS1[i0] + (inS1[i0 + 1] - inS1[i0]) * frac)),
      );
    }
  }
  return out;
}

/** Write 96 kHz captured s24 pairs to a RIFF PCM WAV file. */
export function writeWav96kPairs(
  path: string,
  pairs: readonly number[] | Int32Array,
  options: { bits?: number; stereo?: boolean } = {},
): void {
  const bits = options.bits ?? 16;
  const stereo = options.stereo ?? false;
  if (bits !== 16 && bits !== 24) {
    throw new Error(`dspWavBits must be 16 or 24, got ${bits}`);
  }
  const ch = stereo ? 2 : 1;
  const bps = bits / 8;
  const nFrames = Math.trunc(pairs.length / 2);
  const payload = Buffer.alloc(nFrames * ch * bps);
  let off = 0;
  for (let i = 0; i < nFrames; i++) {
    const samples = stereo ? [pairs[i * 2], pairs[i * 2 + 1]] : [pairs[i * 2]];
    for (const s of samples) {
      const s24 = clampS24(Math.trunc(s));
      if (bits === 16) {
        let q =
          s24 >= 0
            ? Math.trunc((s24 + 128) / 256)
            : -Math.trunc((-s24 + 128) / 256);
        q = Math.max(-32768, Math.min(32767, q));
        payload.writeInt16LE(q, off);
        off += 2;
      } else {
        const u = s24 & 0xffffff;
        payload[off] = u & 0xff;
        payload[off + 1] = (u >> 8) & 0xff;
        payload[off + 2] = (u >> 16) & 0xff;
        off += 3;
      }
    }
  }

  const byteRate = DSP_AUDIO_SAMPLE_RATE * ch * bps;
  const blockAlign = ch * bps;
  const hdr = Buffer.alloc(44);
  hdr.write("RIFF", 0, 4, "ascii");
  hdr.writeUInt32LE(36 + payload.length, 4);
  hdr.write("WAVE", 8, 4, "ascii");
  hdr.write("fmt ", 12, 4, "ascii");
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(1, 20);
  hdr.writeUInt16LE(ch, 22);
  hdr.writeUInt32LE(DSP_AUDIO_SAMPLE_RATE, 24);
  hdr.writeUInt32LE(byteRate, 28);
  hdr.writeUInt16LE(blockAlign, 32);
  hdr.writeUInt16LE(bits, 34);
  hdr.write("data", 36, 4, "ascii");
  hdr.writeUInt32LE(payload.length, 40);
  writeFileSync(path, Buffer.concat([hdr, payload]));
}

export interface RadioSimOptions {
  dspImage?: Uint8Array | null;
  dspEntryPc?: number;
  dspAot?: boolean;
  dspAllowDvsFlash?: boolean;
  dspFailOnOverrun?: boolean;
  dspWavIn?: string | null;
  dspWavOut?: string | null;
  dspWavBits?: number;
  dspWavOutStereo?: boolean;
  framData?: Uint8Array | null;
  addonPath?: string;
}

export interface MetersOptions {
  smeter?: number;
  vddAdc?: number;
  fwdPower?: number;
  revPower?: number;
  alc?: number;
  idCurrent?: number;
  txComp?: number;
}

function wrapDspRtStatus(raw: NativeJsDspRtStatus): DspRtStatus {
  const dvsGuardTripName =
    DVS_GUARD_TRIP_NAMES[raw.dvsGuardTrip] ?? `unknown(${raw.dvsGuardTrip})`;
  return {
    ...raw,
    dvsGuardTripName,
    toDict(): Record<string, unknown> {
      const avg =
        raw.int5Count > 0 ? Math.round((raw.int5CyclesSum / raw.int5Count) * 10) / 10 : 0.0;
      return {
        attached: raw.attached,
        in_reset: raw.inReset,
        cpu_status: raw.cpuStatus,
        reached_main: raw.reachedMain,
        aot_active: raw.aotActive,
        aot_cache_hit: raw.aotCacheHit,
        dvs_flash_guard: raw.dvsFlashGuard,
        dvs_guard_trip: dvsGuardTripName,
        pc: `0x${(raw.pc >>> 0).toString(16).padStart(8, "0")}`,
        total_cycles: raw.totalCycles,
        active_cycles: raw.activeCycles,
        idle_cycles: raw.idleCycles,
        megpd_sleep_cycles: raw.megpdSleepCycles,
        packets_executed: raw.packetsExecuted,
        int5_frames: raw.int5Frames,
        audio_frames_published: raw.audioFramesPublished,
        audio_frames_consumed: raw.audioFramesConsumed,
        audio_frame_overruns: raw.audioFrameOverruns,
        emifa_writes: raw.emifaWrites,
        emifa_sbl_faults: raw.emifaSblFaults,
        uart_rx_count: raw.uartRxCount,
        uart_tx_count: raw.uartTxCount,
        spi1_transfers: raw.spi1Transfers,
        int5_count: raw.int5Count,
        int5_cycles_min: raw.int5CyclesMin,
        int5_cycles_max: raw.int5CyclesMax,
        int5_cycles_avg: avg,
        int5_overruns: raw.int5Overruns,
        frame4ms_count: raw.frame4msCount,
        frame4ms_active_min: raw.frame4msActiveMin,
        frame4ms_active_max: raw.frame4msActiveMax,
        frame4ms_overruns: raw.frame4msOverruns,
        gp1_0_high_cycles: raw.gp10HighCycles,
        gp1_1_high_cycles: raw.gp11HighCycles,
        tx_audio_blocks: raw.txAudioBlocks,
        tx_audio_checksum: `0x${raw.txAudioChecksum.toString(16).padStart(16, "0")}`,
      };
    },
  };
}

/** High-level controller over the dual/tri-MCU Rust FT-891 simulator (`ft891-sim-napi`). */
export class RadioSim implements Disposable {
  readonly #native: NativeRadioSim;
  readonly #dspWavOutPath: string | null;
  readonly #dspWavBits: number;
  readonly #dspWavOutStereo: boolean;
  readonly #dspWavOutAccum = new Map<string, number[]>();

  constructor(
    mainImage?: Uint8Array | null,
    panelImage?: Uint8Array | null,
    options: RadioSimOptions = {},
  ) {
    const addon = loadNapiAddon(options.addonPath);
    this.#native = new addon.RadioSim();
    this.#dspWavOutPath = options.dspWavOut ?? null;
    this.#dspWavBits = options.dspWavBits ?? 16;
    this.#dspWavOutStereo = options.dspWavOutStereo ?? false;

    this.setDspOptions({
      enableAot: options.dspAot ?? true,
      allowDvsFlash: options.dspAllowDvsFlash ?? false,
      failOnOverrun: options.dspFailOnOverrun ?? false,
    });
    if (options.framData) {
      this.loadFram(options.framData);
    }
    if (mainImage) {
      this.loadMain(mainImage);
    }
    if (panelImage) {
      this.loadPanel(panelImage);
    }
    if (options.dspImage) {
      this.loadDsp(options.dspImage, { entryPc: options.dspEntryPc ?? 0 });
    }
    if (options.dspWavIn) {
      this.setDspWavIn(options.dspWavIn);
    }
    if (this.#dspWavOutPath !== null) {
      this.#native.setDspAudioTxCapture(true);
    }
    if (mainImage || panelImage || options.dspImage) {
      this.reset();
    }
  }

  static fromImages(
    mainPath: string,
    panelPath: string,
    patchPaths: readonly string[] = [],
    options: RadioSimOptions & {
      profile?: StockProfileLike | string | null;
      bindir?: string | null;
    } = {},
  ): { sim: RadioSim; applied: string[] } {
    const { mainBytes, panelBytes, applied } = loadRadioImages(mainPath, panelPath, patchPaths, {
      profile: options.profile,
      bindir: options.bindir,
    });
    return { sim: new RadioSim(mainBytes, panelBytes, options), applied };
  }

  get isClosed(): boolean {
    return this.#native.isClosed;
  }

  close(): void {
    if (!this.#native.isClosed) {
      try {
        if (this.#dspWavOutPath !== null) {
          this.flushDspWavOut();
        }
      } finally {
        this.#native.close();
      }
    }
  }

  [Symbol.dispose](): void {
    this.close();
  }

  loadMain(data: Uint8Array): void {
    this.#native.loadMain(data);
  }

  loadPanel(data: Uint8Array): void {
    this.#native.loadPanel(data);
  }

  loadDspBin(data: Uint8Array, options: { entryPc?: number } = {}): void {
    this.#native.loadDspBin(data, options.entryPc ?? 0);
  }

  loadDspDat(data: Uint8Array): void {
    this.#native.loadDspDat(data);
  }

  loadDsp(data: Uint8Array, options: { entryPc?: number } = {}): void {
    this.#native.loadDsp(data, options.entryPc ?? 0);
  }

  detachDsp(): void {
    this.#native.detachDsp();
  }

  setDspOptions(options: {
    enableAot?: boolean;
    allowDvsFlash?: boolean;
    failOnOverrun?: boolean;
  }): void {
    this.#native.setDspOptions(options);
  }

  setDspAudioRxPcm(samples?: Int32Array | null): void {
    this.#native.setDspAudioRxPcm(samples);
  }

  setDspAudioTxCapture(enabled: boolean): void {
    this.#native.setDspAudioTxCapture(enabled);
  }

  drainDspAudioTxPcm(maxFrames?: number | null): Int32Array {
    return this.#native.drainDspAudioTxPcm(maxFrames);
  }

  setDspWavIn(wavPath: string): number {
    const pairs = loadWav96kPairs(wavPath);
    const samples = pairs.length > 0 ? Int32Array.from(pairs) : null;
    this.setDspAudioRxPcm(samples);
    return Math.trunc(pairs.length / 2);
  }

  flushDspWavOut(wavPath?: string | null): number {
    const target = wavPath ?? this.#dspWavOutPath;
    if (!target || this.#native.isClosed) return 0;
    const key = resolve(target);
    const drained = this.drainDspAudioTxPcm();
    const gotFrames = Math.trunc(drained.length / 2);
    if (gotFrames <= 0) {
      if (this.#dspWavOutAccum.has(key)) return 0;
      this.#dspWavOutAccum.set(key, []);
      writeWav96kPairs(target, [], {
        bits: this.#dspWavBits,
        stereo: this.#dspWavOutStereo,
      });
      return 0;
    }
    let accum = this.#dspWavOutAccum.get(key);
    if (!accum) {
      accum = [];
      this.#dspWavOutAccum.set(key, accum);
    }
    for (let i = 0; i < drained.length; i++) {
      accum.push(drained[i]);
    }
    writeWav96kPairs(target, accum, {
      bits: this.#dspWavBits,
      stereo: this.#dspWavOutStereo,
    });
    return gotFrames;
  }

  reset(): void {
    this.#native.reset();
  }

  powerCycle(options: { seedPowerOn?: boolean } = {}): void {
    const seedPowerOn = options.seedPowerOn ?? true;
    if (seedPowerOn) {
      this.#native.seedFramPowerOn();
    }
    this.#native.reset();
  }

  stepMs(ms: number): void {
    if (ms <= 0) return;
    const rc = this.#native.stepMs(Math.trunc(ms));
    if (rc === STEP_OBS_ERROR) {
      const obsSt = this.observerStatus();
      throw new SimObserverError(
        `observer incomplete/overflow during stepMs(${ms}): dropped=${obsSt.dropped} capacity=${obsSt.capacity}`,
        obsSt,
      );
    }
    if (rc !== STEP_OK) {
      const dspRt = this.dspRtStatus();
      throw new SimFaultError(this.status(), dspRt.attached ? dspRt : null);
    }
  }

  enableObserver(
    rules: readonly ObsRule[],
    options: { maxEvents?: number; observeFram?: boolean } = {},
  ): void {
    const maxEvents = options.maxEvents ?? 65536;
    const observeFram = options.observeFram ?? false;
    if (maxEvents < 0) {
      throw new RangeError(`maxEvents ${maxEvents} must be >= 0`);
    }
    try {
      this.#native.observerEnable([...rules], maxEvents, observeFram);
    } catch (err) {
      throw new SimObserverError(
        err instanceof Error ? err.message : String(err),
        this.#native.isClosed ? null : this.observerStatus(),
      );
    }
  }

  disableObserver(): void {
    this.#native.observerDisable();
  }

  observerStatus(): ObsStatus {
    return this.#native.observerStatus();
  }

  drainObserverEvents(maxEntries?: number | null): ObsEvent[] {
    const raw =
      maxEntries === undefined || maxEntries === null
        ? this.#native.observerDrain()
        : this.#native.observerDrain(maxEntries);
    return raw.map((e) => ({
      seq: e.seq,
      simMs: e.simMs,
      epoch: e.epoch,
      board: OBS_BOARD_NAMES[e.board] ?? `board_${e.board}`,
      kind: OBS_KIND_NAMES[e.kind] ?? `kind_${e.kind}`,
      insn: e.insn,
      fgInsn: e.fgInsn,
      pc: e.pc,
      addr: e.addr,
      value: e.value,
      oldValue: e.oldValue,
      initiatorPc: e.initiatorPc,
      txId: e.txId,
      er: e.er,
      sp: e.sp,
      ccr: e.ccr,
      exr: e.exr,
      width: e.width,
      irqDepth: e.irqDepth,
      aux: e.aux,
      flags: e.flags,
    }));
  }

  bootToOperating(options: { timeoutMs?: number; pollMs?: number } = {}): number {
    const timeoutMs = options.timeoutMs ?? 4500;
    const pollMs = options.pollMs ?? 100;
    if (pollMs <= 0) throw new RangeError("pollMs must be > 0");
    if (timeoutMs < 0) throw new RangeError("timeoutMs must be >= 0");
    let elapsed = 0;
    while (elapsed < timeoutMs) {
      const chunk = Math.min(pollMs, timeoutMs - elapsed);
      this.stepMs(chunk);
      elapsed += chunk;
      const dsp = this.dspSummary();
      const st = this.status();
      const txSeq = this.readMainRam(0xff23fc);
      if (dsp.linkReady && st.lcdWriteCount > 0 && txSeq === 0) {
        return elapsed;
      }
    }
    return elapsed;
  }

  keyDown(key: KeyId | number | string): void {
    this.#native.setKey(resolveKey(key), true);
  }

  keyUp(key: KeyId | number | string): void {
    this.#native.setKey(resolveKey(key), false);
  }

  keyTap(
    key: KeyId | number | string,
    options: { holdMs?: number; settleMs?: number } = {},
  ): void {
    const holdMs = options.holdMs ?? 80;
    const settleMs = options.settleMs ?? 100;
    this.keyDown(key);
    this.stepMs(holdMs);
    this.keyUp(key);
    this.stepMs(settleMs);
  }

  keyHold(
    key: KeyId | number | string,
    options: { holdMs?: number; settleMs?: number } = {},
  ): void {
    const holdMs = options.holdMs ?? 1200;
    const settleMs = options.settleMs ?? 120;
    this.keyDown(key);
    this.stepMs(holdMs);
    this.keyUp(key);
    this.stepMs(settleMs);
  }

  keyChord(
    heldKey: KeyId | number | string,
    secondKey: KeyId | number | string,
    options: { preHoldMs?: number; chordMs?: number; settleMs?: number } = {},
  ): void {
    const preHoldMs = options.preHoldMs ?? 300;
    const chordMs = options.chordMs ?? 100;
    const settleMs = options.settleMs ?? 120;
    this.keyDown(heldKey);
    this.stepMs(preHoldMs);
    this.keyDown(secondKey);
    this.stepMs(chordMs);
    this.keyUp(secondKey);
    this.stepMs(40);
    this.keyUp(heldKey);
    this.stepMs(settleMs);
  }

  turnMainDial(steps: number, options: { stepMs?: number } = {}): void {
    const stepMs = options.stepMs ?? 15;
    if (steps === 0) return;
    const sign = steps > 0 ? 1 : -1;
    let remaining = Math.abs(Math.trunc(steps));
    while (remaining > 0) {
      const chunk = Math.min(remaining, 4);
      this.#native.turnMainDial(sign * chunk);
      this.stepMs(stepMs);
      remaining -= chunk;
    }
  }

  turnMulti(detents: number, options: { stepMs?: number } = {}): void {
    const stepMs = options.stepMs ?? 35;
    if (detents === 0) return;
    const sign = detents > 0 ? 1 : -1;
    const count = Math.abs(Math.trunc(detents));
    for (let i = 0; i < count; i++) {
      this.#native.turnMulti(sign);
      this.stepMs(stepMs);
    }
  }

  turnEnc3(steps: number, options: { stepMs?: number } = {}): void {
    const stepMs = options.stepMs ?? 35;
    if (steps === 0) return;
    const sign = steps > 0 ? 1 : -1;
    const count = Math.abs(Math.trunc(steps));
    for (let i = 0; i < count; i++) {
      this.#native.turnEnc3(sign);
      this.stepMs(stepMs);
    }
  }

  setAfPot(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new RangeError(`AF pot value ${value} out of range 0..255`);
    }
    this.#native.setAfPot(value);
  }

  setPtt(options: { mic?: boolean; data?: boolean } = {}): void {
    this.#native.setPtt(Boolean(options.mic), Boolean(options.data));
  }

  setCwKey(options: { dot?: boolean; dash?: boolean; txReq?: boolean } = {}): void {
    this.#native.setCwKey(Boolean(options.dot), Boolean(options.dash), Boolean(options.txReq));
  }

  setFc50(options: { attached?: boolean; waitMs?: number } = {}): void {
    const attached = options.attached ?? true;
    const waitMs = options.waitMs ?? 250;
    if (waitMs < 0) throw new RangeError(`FC-50 waitMs ${waitMs} must be >= 0`);
    this.#native.setFc50(attached, Math.trunc(waitMs));
  }

  setFc50Load(
    options: { antennaSwr10?: number; matchedSwr10?: number; tuneMs?: number } = {},
  ): void {
    const antennaSwr10 = options.antennaSwr10 ?? 32;
    const matchedSwr10 = options.matchedSwr10 ?? 11;
    const tuneMs = options.tuneMs ?? 800;
    if (antennaSwr10 < 0 || antennaSwr10 > 99) {
      throw new RangeError(`antennaSwr10 ${antennaSwr10} out of range 0..99`);
    }
    if (matchedSwr10 < 0 || matchedSwr10 > 99) {
      throw new RangeError(`matchedSwr10 ${matchedSwr10} out of range 0..99`);
    }
    if (tuneMs < 0) {
      throw new RangeError(`FC-50 tuneMs ${tuneMs} must be >= 0`);
    }
    this.#native.setFc50Load(antennaSwr10, matchedSwr10, Math.trunc(tuneMs));
  }

  setAtas(
    options: {
      attached?: boolean;
      posUm?: number;
      minSwr10?: number;
      coastMs?: number;
      overcurrent?: boolean;
    } = {},
  ): void {
    const attached = options.attached ?? true;
    const posUm = options.posUm ?? -1;
    const minSwr10 = options.minSwr10 ?? 12;
    const coastMs = options.coastMs ?? 45;
    const overcurrent = options.overcurrent ?? false;
    if (posUm < -1 || posUm > 500000) {
      throw new RangeError(`ATAS posUm ${posUm} out of range -1..500000`);
    }
    if (minSwr10 < 10 || minSwr10 > 99) {
      throw new RangeError(`ATAS minSwr10 ${minSwr10} out of range 10..99`);
    }
    if (coastMs < 0) {
      throw new RangeError(`ATAS coastMs ${coastMs} must be >= 0`);
    }
    this.#native.setAtas(attached, posUm, minSwr10, Math.trunc(coastMs), overcurrent);
  }

  setRfScope(enabled: boolean): void {
    this.#native.setRfScope(Boolean(enabled));
  }

  setWdtTimeout(options: { mainMs?: number; panelMs?: number } = {}): void {
    const mainMs = options.mainMs ?? 0;
    const panelMs = options.panelMs ?? 0;
    if (mainMs < 0 || panelMs < 0) {
      throw new RangeError("WDT timeoutMs must be >= 0");
    }
    this.#native.setWdtTimeout(Math.trunc(mainMs), Math.trunc(panelMs));
  }

  setMeters(options: MetersOptions = {}): void {
    this.#native.setMeters(
      (options.smeter ?? 0x20) & 0xff,
      (options.vddAdc ?? 0x8a) & 0xff,
      (options.fwdPower ?? 0x80) & 0xff,
      (options.revPower ?? 0x08) & 0xff,
      (options.alc ?? 0x40) & 0xff,
      (options.idCurrent ?? 0x50) & 0xff,
      (options.txComp ?? 0x00) & 0xff,
    );
  }

  setDvsPlayback(
    durationMs: number,
    emptyMask = 0,
    options: { channelDurationsMs?: Readonly<Record<number, number>> | ReadonlyMap<number, number> } = {},
  ): void {
    if (durationMs < 0) throw new RangeError(`DVS durationMs ${durationMs} must be >= 0`);
    if (emptyMask < 0 || emptyMask > 0x1f) {
      throw new RangeError(`DVS emptyMask 0x${emptyMask.toString(16)} out of range 0..0x1f`);
    }
    const chEntries: Array<[number, number]> =
      options.channelDurationsMs instanceof Map
        ? [...options.channelDurationsMs.entries()]
        : options.channelDurationsMs
          ? Object.entries(options.channelDurationsMs).map(([k, v]) => [Number(k), v])
          : [];
    for (const [ch, chMs] of chEntries) {
      if (!Number.isInteger(ch) || ch < 0 || ch >= 5) {
        throw new RangeError(`DVS channel ${ch} out of range 0..4`);
      }
      if (chMs < 0) {
        throw new RangeError(`DVS channel ${ch} durationMs ${chMs} must be >= 0`);
      }
    }
    this.#native.setDvsPlayback(Math.trunc(durationMs), emptyMask);
    for (const [ch, chMs] of chEntries) {
      this.#native.setDvsChannel(ch, Math.trunc(chMs), Boolean(emptyMask & (1 << ch)));
    }
  }

  catWrite(data: Uint8Array | string): number {
    if (typeof data === "string") {
      if (data.length === 0) return 0;
      return this.#native.catWrite(data);
    }
    if (data.length === 0) return 0;
    return this.#native.catWrite(data);
  }

  catRead(maxLen = 256): Uint8Array {
    return this.#native.catRead(maxLen);
  }

  cat(command: string, options: { waitMs?: number } = {}): string {
    const waitMs = options.waitMs ?? 80;
    this.catWrite(command);
    this.stepMs(waitMs);
    const bytes = this.catRead(512);
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      out += b < 0x80 ? String.fromCharCode(b) : "\ufffd";
    }
    return out;
  }

  lcdBytes(): Uint8Array {
    return this.#native.getLcd();
  }

  framBytes(): Uint8Array {
    return this.#native.getFram();
  }

  loadFram(data: Uint8Array): void {
    this.#native.setFram(data);
  }

  readMainRam(addr: number): number {
    return this.#native.readMainRam(addr);
  }

  readMainRamBytes(addr: number, length: number): Uint8Array {
    if (length < 0) throw new RangeError("length must be non-negative");
    if (length === 0) return new Uint8Array(0);
    return this.#native.readMainRamBytes(addr, length);
  }

  mainIoShadow(addr: number): number {
    if (!Number.isInteger(addr) || addr < 0 || addr > 0xffffff) {
      throw new RangeError("expected a 24-bit MAIN address");
    }
    return this.#native.mainIoShadow(addr);
  }

  readPanelRam(addr: number): number {
    return this.#native.readPanelRam(addr);
  }

  readPanelRamBytes(addr: number, length: number): Uint8Array {
    if (length < 0) throw new RangeError("length must be non-negative");
    if (length === 0) return new Uint8Array(0);
    return this.#native.readPanelRamBytes(addr, length);
  }

  readDspL2(addr: number): number {
    return this.#native.readDspL2Byte(addr);
  }

  readDspL2Bytes(addr: number, length: number): Uint8Array {
    if (length < 0) throw new RangeError("length must be non-negative");
    if (length === 0) return new Uint8Array(0);
    return this.#native.readDspL2(addr, length);
  }

  readDspDvsNor(addr: number, length: number): Uint8Array {
    if (length < 0) throw new RangeError("length must be non-negative");
    if (length === 0) return new Uint8Array(0);
    return this.#native.readDspDvsNor(addr, length);
  }

  stateSize(): number {
    return this.#native.stateSize();
  }

  snapshot(): Uint8Array {
    if (this.observerStatus().enabled) {
      return this.#native.observerSnapshotCheckpoint();
    }
    return this.#native.snapshot();
  }

  restore(state: Uint8Array): void {
    const expected = this.#native.stateSize();
    if (state.length !== expected) {
      throw new RangeError(`invalid snapshot size ${state.length} (expected ${expected})`);
    }
    try {
      this.#native.restore(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/observer error/i.test(msg)) {
        throw new SimObserverError(msg, this.observerStatus());
      }
      throw err;
    }
  }

  restoreObservedCheckpoint(state: Uint8Array): void {
    const expected = this.#native.stateSize();
    if (state.length !== expected) {
      throw new RangeError(`invalid snapshot size ${state.length} (expected ${expected})`);
    }
    try {
      this.#native.observerRestoreCheckpoint(state);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/observer|provenance|mismatch|checkpoint/i.test(msg)) {
        throw new SimObserverError(msg, this.observerStatus());
      }
      throw err;
    }
  }

  status(): SimStatus {
    return this.#native.getStatus();
  }

  dspSummary(): DspSummary {
    const raw = this.#native.getDspSummary();
    const rx = this.#native.getRxFilter();
    const shiftSigned = raw.rxIfShift & 0x8000 ? raw.rxIfShift - 0x10000 : raw.rxIfShift;
    return {
      ...raw,
      rxWidthOp: rx.widthOp || null,
      rxWidthCode: rx.widthOp ? rx.widthCode : null,
      rxRebuildCount: rx.rebuilds,
      rxModeName: DSP_MODE_NAMES[raw.rxMode] ?? `0x${raw.rxMode.toString(16).padStart(2, "0")}`,
      txModeName: DSP_MODE_NAMES[raw.txMode] ?? `0x${raw.txMode.toString(16).padStart(2, "0")}`,
      rxIfShiftHz: shiftSigned * 10,
    };
  }

  dspRtStatus(): DspRtStatus {
    return wrapDspRtStatus(this.#native.getDspRtStatus());
  }

  dvsState(): DvsState {
    const raw = this.#native.getDvsState();
    return {
      ...raw,
      modeName: DVS_MODE_NAMES[raw.mode] ?? `0x${raw.mode.toString(16).padStart(2, "0")}`,
    };
  }

  dspLog(maxEntries = 64): DspCmd[] {
    return this.#native.getDspLog(maxEntries);
  }
}

/** Return true if LCD pixel (x, y) is lit in PANEL's 6x160 page framebuffer. */
export function lcdPixel(fb: Uint8Array, x: number, y: number): boolean {
  if (x < 0 || x >= LCD_WIDTH || y < 0 || y >= LCD_HEIGHT) return false;
  const page = y >> 3;
  const bit = y & 7;
  return Boolean((fb[page * LCD_WIDTH + x] >> bit) & 1);
}

/** Count lit pixels inside [x0, x1) x [y0, y1). */
export function lcdRegionPopcount(
  fb: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): number {
  let count = 0;
  const yStart = Math.max(0, y0);
  const yEnd = Math.min(LCD_HEIGHT, y1);
  const xStart = Math.max(0, x0);
  const xEnd = Math.min(LCD_WIDTH, x1);
  for (let y = yStart; y < yEnd; y++) {
    for (let x = xStart; x < xEnd; x++) {
      if (lcdPixel(fb, x, y)) count++;
    }
  }
  return count;
}

/** Render 160x48 LCD framebuffer to 24 rows x 160 Unicode half-block chars. */
export function renderLcdHalfblocks(fb: Uint8Array): string[] {
  const glyphs = [" ", "▀", "▄", "█"] as const;
  const rows: string[] = [];
  for (let y = 0; y < LCD_HEIGHT; y += 2) {
    let row = "";
    for (let x = 0; x < LCD_WIDTH; x++) {
      const top = lcdPixel(fb, x, y) ? 1 : 0;
      const bot = lcdPixel(fb, x, y + 1) ? 2 : 0;
      row += glyphs[top | bot];
    }
    rows.push(row);
  }
  return rows;
}

/** Render 160x48 LCD framebuffer to 12 rows x 80 Unicode Braille chars (compact). */
export function renderLcdBraille(fb: Uint8Array): string[] {
  const dotBits: readonly [number, number, number][] = [
    [0, 0, 0x01],
    [0, 1, 0x02],
    [0, 2, 0x04],
    [0, 3, 0x40],
    [1, 0, 0x08],
    [1, 1, 0x10],
    [1, 2, 0x20],
    [1, 3, 0x80],
  ];
  const rows: string[] = [];
  for (let y = 0; y < LCD_HEIGHT; y += 4) {
    let row = "";
    for (let x = 0; x < LCD_WIDTH; x += 2) {
      let bits = 0;
      for (const [dx, dy, mask] of dotBits) {
        if (lcdPixel(fb, x + dx, y + dy)) bits |= mask;
      }
      row += String.fromCharCode(0x2800 | bits);
    }
    rows.push(row);
  }
  return rows;
}

function findH8AsDir(): string | null {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "h8300-elf-as");
    if (existsSync(candidate)) {
      try {
        if (statSync(candidate).isFile()) return dir;
      } catch {
        // Skip unreadable entries.
      }
    }
  }
  return null;
}

/** Load decoded MAIN + PANEL .bin images and optionally compose a patch stack. */
export function loadRadioImages(
  mainPath: string,
  panelPath: string,
  patchPaths: readonly string[] = [],
  options: {
    profile?: StockProfileLike | string | null;
    bindir?: string | null;
  } = {},
): { mainBytes: Uint8Array; panelBytes: Uint8Array; applied: string[] } {
  let mainBytes: Uint8Array = readFileSync(mainPath);
  let panelBytes: Uint8Array = readFileSync(panelPath);
  let applied: string[] = [];

  if (patchPaths.length > 0) {
    const resolvedBindir = options.bindir ?? findH8AsDir();
    const result = composeStack(
      patchPaths,
      { main: mainBytes, panel: panelBytes },
      { profile: options.profile, bindir: resolvedBindir },
    );
    mainBytes = result.images.main;
    panelBytes = result.images.panel;
    applied = result.specs.map((s) => s.id);
  }

  return { mainBytes, panelBytes, applied };
}
