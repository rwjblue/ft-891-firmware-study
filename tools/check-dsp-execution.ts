/**
 * Check isolated C674x ISTP vectors, startup interrupts, UART, SPI, audio DMA,
 * codec, ePWM1 and timer routines, command mask, CW ramps, APF control and
 * samples, RX Contour reset and control, IF noise blanker setup and samples,
 * RX cache, IF width selection, stage loading and CW/RTTY/DATA builds, frame
 * dispatch, demodulator setup, AM envelopes, FM phase and AF, CTCSS reset and
 * detection, CW zero-beat, SSB quadrature, TX processor and compression, EQ,
 * CW carrier, TX AM, TX FM pre-emphasis, CTCSS and modulation, FFT and memory
 * helpers, AF and RX cut initialization, RX Low-Cut control and samples, FIR
 * steps, NCO math, gain math, RTS cosine, tangent, rounding and software
 * division.
 *
 * Optional private check: mise exec -- node tools/check-dsp-execution.ts /path/to/AH065_V0205.bin
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { checkReports, type ExpectedReport } from "./dsp-transport.ts";
import { headless as ghidraHeadless, settingsFor as ghidraSettingsFor, type BoardSettings } from "./ghidra-project.ts";
import { privateParent } from "./private-output.ts";
import { compileRustProbe } from "./simbuild.ts";
import { readStockDecoded } from "./stock-main.ts";
import { parseCinit } from "./study-dsp-cinit.ts";
import { parseToml } from "./toml.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const SCRIPTS = join(ROOT, "tests", "ghidra");
export const REPORT_CATALOG = join(ROOT, "data", "dsp-reports.toml");
export const UART_WRITE_MASK_BYTES = 128;
export const MAX_CATALOG_REPORT_BYTES = 4 * 1024 * 1024;

export const PROBE_GROUPS = ["core", "rx", "io", "tx"] as const;
export type ProbeGroup = (typeof PROBE_GROUPS)[number];

export const GROUP_OUTPUTS: Readonly<Record<ProbeGroup, readonly string[]>> = {
  core: [],
  rx: [],
  io: [],
  tx: [],
};

export interface CinitReportTable {
  readonly group: ProbeGroup;
  readonly address: number;
  readonly size: number;
}

// These probe files contain only records. Prefix their decoded table in memory.
export const CINIT_REPORT_TABLES: Readonly<Record<string, CinitReportTable>> = {
  ramps: { group: "core", address: 0x11831aa0, size: 396 },
  "tx-processor": { group: "tx", address: 0x11832ba8, size: 202 },
  "tx-eq": { group: "tx", address: 0x118327d0, size: 324 },
  "tx-input": { group: "tx", address: 0x11831aa0, size: 396 },
};

export type PrefixPart = readonly [kind: "cinit" | "rom", address: number, size: number];
export type PrefixReportSpec = readonly [group: ProbeGroup, parts: readonly PrefixPart[]];

export const PASSBAND_CINIT_SPECS: readonly PrefixPart[] = [
  ["cinit", 0x11831600, 96],
  ["cinit", 0x11831660, 64],
  ["cinit", 0x118316a0, 96],
  ["cinit", 0x11831700, 64],
  ["cinit", 0x11831740, 108],
  ["cinit", 0x118317b0, 72],
  ["cinit", 0x118317f8, 108],
  ["cinit", 0x11831868, 72],
  ["cinit", 0x118318b0, 132],
  ["cinit", 0x11831938, 88],
  ["cinit", 0x11831990, 48],
  ["cinit", 0x118319c0, 32],
  ["cinit", 0x118319e0, 48],
  ["cinit", 0x11831a10, 32],
];

// Multi-table and ROM-backed reports whose decoded tables are prefixed in memory.
export const PREFIX_REPORT_SPECS: Readonly<Record<string, PrefixReportSpec>> = {
  baseband: [
    "tx",
    [
      ["cinit", 0x11833268, 48],
      ["cinit", 0x11833298, 32],
    ],
  ],
  fft: [
    "core",
    [
      ["rom", 0x1181e090, 2048],
      ["rom", 0x1181d090, 4096],
    ],
  ],
  "rx-fm-af": [
    "rx",
    [
      ["cinit", 0x1182e4f0, 48],
      ["cinit", 0x1182e520, 32],
      ["cinit", 0x11832720, 12],
      ["cinit", 0x11832730, 8],
      ["cinit", 0x11832740, 12],
      ["cinit", 0x11832750, 8],
      ["cinit", 0x11832760, 12],
      ["cinit", 0x11832770, 8],
      ["cinit", 0x11832780, 36],
      ["cinit", 0x118327a8, 24],
    ],
  ],
  ctcss: [
    "rx",
    [
      ["rom", 0x1181e960, 100],
      ["rom", 0x1181d090, 4096],
    ],
  ],
  "cw-zerobeat": [
    "rx",
    [
      ["cinit", 0x11832e38, 72],
      ["cinit", 0x11832e80, 48],
      ["rom", 0x1181e090, 2048],
    ],
  ],
  "rx-if-width": [
    "rx",
    [
      ["cinit", 0x1182d038, 84],
      ["cinit", 0x1182cfe0, 84],
      ["cinit", 0x1182da08, 8],
      ["cinit", 0x1182da10, 16],
      ["cinit", 0x1182da20, 16],
      ["cinit", 0x1182db68, 6],
      ["cinit", 0x1182db70, 12],
      ["cinit", 0x1182db80, 12],
      ["cinit", 0x1182d6a0, 104],
      ["cinit", 0x1182d7c8, 68],
      ["cinit", 0x1182d888, 68],
      ["cinit", 0x1182d948, 68],
    ],
  ],
  "rx-if-stages": [
    "rx",
    [
      ["cinit", 0x1182d090, 84],
      ["cinit", 0x1182d0e8, 84],
      ["cinit", 0x1182d270, 84],
      ["cinit", 0x1182d218, 84],
      ["cinit", 0x1182d448, 56],
      ["cinit", 0x1182d608, 56],
      ["cinit", 0x1182da30, 36],
      ["cinit", 0x1182da90, 36],
    ],
  ],
  "rx-if-cw-data": [
    "rx",
    [
      ["cinit", 0x1182d140, 68],
      ["cinit", 0x1182d188, 68],
      ["cinit", 0x1182d1d0, 68],
      ["cinit", 0x1182d2c8, 84],
      ["cinit", 0x1182d320, 104],
      ["cinit", 0x1182d4e0, 104],
      ["cinit", 0x1182d448, 56],
      ["cinit", 0x1182d608, 56],
    ],
  ],
  "nb-setup": [
    "rx",
    [
      ["rom", 0x1181ead8, 44],
      ["rom", 0x1181eb28, 16],
      ["rom", 0x1181eb38, 16],
      ["rom", 0x1181eb48, 8],
      ["rom", 0x1181eb50, 8],
    ],
  ],
  "soft-division": ["rx", [["cinit", 0x11833440, 8]]],
  "fir-steps": [
    "io",
    [
      ["cinit", 0x11831150, 144],
      ["cinit", 0x1182c350, 364],
    ],
  ],
  cascades: ["io", PASSBAND_CINIT_SPECS],
  live: ["io", PASSBAND_CINIT_SPECS],
};

export const TANGENT_CINIT_TABLES: readonly (readonly [address: number, size: number])[] = [
  [0x11833400, 4],
  [0x11833408, 8],
  [0x11833440, 8],
];

export interface CatalogReport {
  readonly group: ProbeGroup;
  readonly route: "check" | "shadow";
  readonly expected: ExpectedReport;
}

export const RX_SSB_FRAME_PREFIX = "rx-ssb-";
export const RX_SSB_TABLE_LABEL = "rx-ssb-quadrature";
export const RX_SSB_CINIT_TABLES: readonly (readonly [address: number, size: number])[] = [
  [0x118331a8, 16],
  [0x118331b8, 16],
  [0x11833268, 48],
  [0x11833298, 32],
];

// Require all 52 windows in producer order, including the byte-identical slot
// pairs, independently of the loaded catalog and file inventory.
export const RX_SSB_REPORTS: readonly CatalogReport[] = (() => {
  const rows: CatalogReport[] = [];
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const slot of [0x0032, 0xab57]) {
      for (const [start, end, size] of [
        [0, 8, 706440],
        [8, 13, 441851],
      ] as const) {
        const source =
          `${RX_SSB_FRAME_PREFIX}${seed.toString(16).padStart(8, "0")}-` +
          `${slot.toString(16).padStart(4, "0")}-` +
          `${String(start).padStart(2, "0")}-${String(end).padStart(2, "0")}`;
        rows.push({
          group: "rx",
          route: "check",
          expected: {
            source,
            size,
            counts: { syntheticWindows: 0, stockWindows: end - start },
          },
        });
      }
    }
  }
  return rows;
})();

const SOURCE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const COUNT_KEY_RE = /^[a-z][a-zA-Z0-9]*$/;
const PROBE_GROUP_SET: ReadonlySet<string> = new Set(PROBE_GROUPS);

export class DspProbeSubprocessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DspProbeSubprocessError";
  }
}

export interface HeadlessExecOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}

export type HeadlessRunner = (
  argv: readonly string[],
  options: HeadlessExecOptions,
) => Promise<void> | void;

export interface CheckDeps {
  reportCatalogPath?: string;
  loadReportCatalog?: () => CatalogReport[];
  readDecoded?: (path: string, board: string) => Buffer;
  privateParent?: (dir: string) => string;
  headless?: () => string;
  settingsFor?: (board: string, version?: string) => BoardSettings;
  runHeadless?: HeadlessRunner;
  coefficientTables?: (decoded: Buffer) => Map<number, Buffer>;
  modelMask?: (work: string) => Buffer;
  compareMasks?: (actual: Buffer, model: Buffer) => number;
  readCatalogReport?: (path: string, size: number) => Buffer;
  checkTxSsbCoefficients?: (report: Buffer, tables: ReadonlyMap<number, Buffer>) => void;
  checkTxFmSubtoneTables?: (
    report: Buffer,
    decoded: Buffer,
    tables: ReadonlyMap<number, Buffer>,
  ) => void;
  checkReports?: (
    expected: readonly ExpectedReport[],
    reports: Readonly<Record<string, Buffer>>,
  ) => Promise<void>;
  checkFullSpiReport?: (path: string) => Promise<void> | void;
  printQualificationTableFingerprints?: (
    tables: ReadonlyMap<number, Buffer>,
    selected: ReadonlySet<ProbeGroup>,
  ) => void;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

export interface CheckOptions {
  fullSpi?: boolean;
  jobs?: number | string | null;
  groups?: string | readonly string[] | ReadonlySet<string> | null;
  checkTsShadow?: boolean;
  deps?: CheckDeps;
}

/** Select the private .cinit payloads by destination, not file offset. */
export function coefficientTables(decoded: Buffer): Map<number, Buffer> {
  const records = parseCinit(decoded.subarray(0x17400, 0x1aa0c));
  return new Map(records.map(record => [record.address, record.data]));
}

/** Resolve the original CW curve by .cinit destination, not file offset. */
export function cwCosineTableBytes(decoded: Buffer): Buffer {
  for (const record of parseCinit(decoded.subarray(0x17400, 0x1aa0c))) {
    if (record.address === 0x11831aa0 && record.data.length === 396) {
      return record.data;
    }
  }
  throw new Error("Missing CW cosine table");
}

export function modelMask(work: string): Buffer {
  const exe = join(work, "dsp-write-model");
  compileRustProbe(join(SCRIPTS, "dsp_write_model.rs"), exe);
  const proc = spawnSync(exe, { stdio: ["ignore", "pipe", "ignore"] });
  if (proc.error || proc.status !== 0) {
    throw new DspProbeSubprocessError("DSP write model probe failed");
  }
  return proc.stdout;
}

export function compareMasks(actual: Buffer, model: Buffer): number {
  for (const mask of [actual, model]) {
    if (mask.length !== UART_WRITE_MASK_BYTES || mask.some(byte => byte !== 0 && byte !== 1)) {
      throw new Error("expected 128 binary write enables");
    }
  }
  let differences = 0;
  let enabled = 0;
  for (let i = 0; i < UART_WRITE_MASK_BYTES; i++) {
    if (actual[i] !== model[i]) differences++;
    enabled += actual[i];
  }
  if (differences > 0) {
    throw new Error(`${differences}/128 write enables differ`);
  }
  return enabled;
}

function sameExpectedReport(a: CatalogReport, b: CatalogReport): boolean {
  if (
    a.group !== b.group ||
    a.route !== b.route ||
    a.expected.source !== b.expected.source ||
    a.expected.size !== b.expected.size
  ) {
    return false;
  }
  const aEntries = Object.entries(a.expected.counts);
  const bEntries = Object.entries(b.expected.counts);
  if (aEntries.length !== bEntries.length) return false;
  for (let i = 0; i < aEntries.length; i++) {
    if (aEntries[i][0] !== bEntries[i][0] || aEntries[i][1] !== bEntries[i][1]) {
      return false;
    }
  }
  return true;
}

export function requireRxSsbCatalog(
  catalog: readonly CatalogReport[],
  selectedGroups: readonly ProbeGroup[],
): void {
  const frames = catalog.filter(row => row.expected.source.startsWith(RX_SSB_FRAME_PREFIX));
  if (!selectedGroups.includes("rx") && frames.length === 0) {
    return;
  }
  if (
    frames.length !== RX_SSB_REPORTS.length ||
    frames.some((row, i) => !sameExpectedReport(row, RX_SSB_REPORTS[i]))
  ) {
    throw new Error("Invalid RX SSB report catalog");
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function loadReportCatalog(catalogPath: string = REPORT_CATALOG): CatalogReport[] {
  const legacy = new Map<string, ProbeGroup>();
  for (const group of PROBE_GROUPS) {
    for (const name of GROUP_OUTPUTS[group]) {
      legacy.set(name, group);
    }
  }
  try {
    const rows = parseToml(readFileSync(catalogPath, "utf8"));
    const reports: CatalogReport[] = [];
    for (const [source, row] of Object.entries(rows)) {
      if (!SOURCE_RE.test(source) || !isPlainRecord(row)) {
        throw new Error("invalid row");
      }
      const keys = Object.keys(row);
      if (
        keys.length !== 4 ||
        !Object.hasOwn(row, "group") ||
        !Object.hasOwn(row, "route") ||
        !Object.hasOwn(row, "bytes") ||
        !Object.hasOwn(row, "counts")
      ) {
        throw new Error("invalid keys");
      }
      const group = row.group;
      const route = row.route;
      const size = row.bytes;
      const counts = row.counts;
      const reference = Object.hasOwn(CINIT_REPORT_TABLES, source)
        ? CINIT_REPORT_TABLES[source]
        : undefined;
      const prefixSpec = Object.hasOwn(PREFIX_REPORT_SPECS, source)
        ? PREFIX_REPORT_SPECS[source]
        : undefined;
      let prefixSize = reference ? reference.size : 0;
      if (source === "commands") {
        prefixSize = UART_WRITE_MASK_BYTES;
      } else if (prefixSpec !== undefined) {
        prefixSize = prefixSpec[1].reduce((sum, part) => sum + part[2], 0);
      }
      if (
        typeof group !== "string" ||
        !PROBE_GROUP_SET.has(group) ||
        (route !== "check" && route !== "shadow") ||
        (route === "check" && legacy.has(source)) ||
        (route === "shadow" && legacy.get(source) !== group) ||
        (reference !== undefined && group !== reference.group) ||
        (prefixSpec !== undefined && group !== prefixSpec[0]) ||
        typeof size !== "number" ||
        !Number.isSafeInteger(size) ||
        !(size > prefixSize && size <= MAX_CATALOG_REPORT_BYTES) ||
        !isPlainRecord(counts)
      ) {
        throw new Error("invalid values");
      }
      const typedCounts: Record<string, number> = {};
      for (const [key, value] of Object.entries(counts)) {
        if (
          !COUNT_KEY_RE.test(key) ||
          typeof value !== "number" ||
          !Number.isSafeInteger(value) ||
          value < 0
        ) {
          throw new Error("invalid count");
        }
        typedCounts[key] = value;
      }
      reports.push({
        group: group as ProbeGroup,
        route,
        expected: { source, size, counts: typedCounts },
      });
    }
    return reports;
  } catch {
    throw new Error("Invalid DSP report catalog");
  }
}

export function requireReportInventory(work: string, expected: ReadonlySet<string>): void {
  // Keep project and log files outside the report directory.
  const outputs = new Map<string, Stats>();
  try {
    if (!lstatSync(work).isDirectory()) {
      throw new Error("Invalid DSP report directory");
    }
    for (const name of readdirSync(work)) {
      outputs.set(name, lstatSync(join(work, name)));
    }
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid DSP report directory") {
      throw error;
    }
    throw new Error("Could not inspect DSP report inventory");
  }
  for (const name of expected) {
    if (!outputs.has(name)) {
      throw new Error("Ghidra did not complete the isolated DSP schedule (missing report)");
    }
  }
  for (const name of outputs.keys()) {
    if (!expected.has(name)) {
      throw new Error("Unexpected DSP report output");
    }
  }
  for (const info of outputs.values()) {
    if (!info.isFile() || info.nlink !== 1) {
      throw new Error("Invalid DSP report file");
    }
  }
}

export function readCatalogReport(path: string, size: number): Buffer {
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
  if (count !== size) {
    throw new Error("Unexpected DSP report size");
  }
  return buf.subarray(0, size);
}

/** Compare the report prefix with the independently decoded .cinit payloads. */
export function checkTxSsbCoefficients(
  report: Buffer,
  tables: ReadonlyMap<number, Buffer>,
): void {
  const first = tables.get(0x11832a38);
  const second = tables.get(0x11832aa8);
  if (
    !first ||
    !second ||
    !report.subarray(0, 108).equals(first) ||
    !report.subarray(108, 180).equals(second)
  ) {
    throw new Error("TX SSB coefficients do not match decoded tables");
  }
}

/** Check the prefix against the decoded .cinit records and verified image. */
export function checkTxFmSubtoneTables(
  report: Buffer,
  decoded: Buffer,
  tables: ReadonlyMap<number, Buffer>,
): void {
  const parts: Buffer[] = [];
  for (const [address, size] of [
    [0x118331c8, 12],
    [0x118331d8, 8],
    [0x118331e8, 12],
    [0x118331f8, 8],
  ] as const) {
    const payload = tables.get(address);
    if (!payload || payload.length !== size) {
      throw new Error("missing or malformed TX FM pre-emphasis coefficients");
    }
    parts.push(payload);
  }
  const coefficients = Buffer.concat(parts);
  const start = 0x1181e894 - 0x11800000;
  const lookup = decoded.subarray(start, start + 200);
  if (lookup.length !== 200) {
    throw new Error("short TX FM subtone table");
  }
  if (!report.subarray(0, 40).equals(coefficients) || !report.subarray(40, 240).equals(lookup)) {
    throw new Error("TX FM subtone tables do not match the decoded image");
  }
}

export function requireCinitTable(
  tables: ReadonlyMap<number, Buffer>,
  source: string,
  address: number,
  size: number,
): Buffer {
  const payload = tables.get(address);
  if (!payload || payload.length !== size) {
    throw new Error(`missing or malformed ${source} .cinit table`);
  }
  return payload;
}

export function requireRomSlice(
  decoded: Buffer,
  source: string,
  address: number,
  size: number,
): Buffer {
  const start = address - 0x11800000;
  const payload = start >= 0 ? decoded.subarray(start, start + size) : Buffer.alloc(0);
  if (payload.length !== size) {
    throw new Error(`missing or malformed ${source} ROM table`);
  }
  return payload;
}

/** Compare the 20-byte tangent/division prefix with decoded .cinit tables. */
export function checkTangentTables(
  report: Buffer,
  tables: ReadonlyMap<number, Buffer>,
  source: string,
): void {
  const expected = Buffer.concat(
    TANGENT_CINIT_TABLES.map(([address, size]) =>
      requireCinitTable(tables, source, address, size),
    ),
  );
  if (!report.subarray(0, expected.length).equals(expected)) {
    throw new Error(`${source} inputs do not match decoded tables`);
  }
}

/** Check frame order and compare every coefficient prefix with decoded .cinit. */
export function requireRxSsbPrefixes(
  reports: Readonly<Record<string, Buffer>>,
  tables: ReadonlyMap<number, Buffer>,
): void {
  const coefficients = Buffer.concat(
    RX_SSB_CINIT_TABLES.map(([address, size]) =>
      requireCinitTable(tables, RX_SSB_TABLE_LABEL, address, size),
    ),
  );
  const offset = 4;
  const prefixSize = offset + coefficients.length;
  const expectedOrdinal = Buffer.alloc(4);
  for (let ordinal = 0; ordinal < RX_SSB_REPORTS.length; ordinal++) {
    const source = RX_SSB_REPORTS[ordinal].expected.source;
    const frame = reports[source];
    expectedOrdinal.writeUInt32LE(ordinal, 0);
    if (!frame || !frame.subarray(0, offset).equals(expectedOrdinal)) {
      throw new Error(`${source} has an unexpected RX SSB frame ordinal`);
    }
    if (!frame.subarray(offset, prefixSize).equals(coefficients)) {
      throw new Error(`${source} RX SSB coefficients do not match decoded tables`);
    }
  }
}

/** Emit only the .cinit digests used as TypeScript qualification evidence. */
export function printQualificationTableFingerprints(
  tables: ReadonlyMap<number, Buffer>,
  selected: ReadonlySet<ProbeGroup>,
  writeOut: (text: string) => void = text => process.stdout.write(text),
): void {
  const evidence: string[] = [];
  const seen = new Set<string>();
  const entries: readonly (readonly [ProbeGroup, string, number, number])[] = [
    ...Object.entries(CINIT_REPORT_TABLES).map(
      ([source, ref]) => [ref.group, source, ref.address, ref.size] as const,
    ),
    ...RX_SSB_CINIT_TABLES.map(
      ([address, size]) => ["rx" as const, RX_SSB_TABLE_LABEL, address, size] as const,
    ),
  ];
  for (const [group, source, address, size] of entries) {
    const key = `${address}:${size}`;
    if (!selected.has(group) || seen.has(key)) continue;
    const payload = requireCinitTable(tables, source, address, size);
    seen.add(key);
    const hexAddr = `0x${address.toString(16).padStart(8, "0")}`;
    const digest = createHash("sha256").update(payload).digest("hex");
    evidence.push(`DSP 02-05 .cinit ${source} ${hexAddr} (${size} bytes) SHA-256: ${digest}`);
  }
  for (const line of evidence) {
    writeOut(`${line}\n`);
  }
}

/** Parse `--jobs` (positive integer or `auto`; default 1). */
export function parseJobs(raw: unknown): number {
  if (raw === null || raw === undefined) return 1;
  if (typeof raw === "boolean") {
    throw new Error(`--jobs must be a positive integer or 'auto', got ${String(raw)}`);
  }
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < 1) {
      throw new Error(`--jobs must be a positive integer or 'auto', got ${String(raw)}`);
    }
    return raw;
  }
  const text = String(raw).trim().toLowerCase();
  if (!text) return 1;
  if (text === "auto") return Math.max(1, availableParallelism());
  if (!/^[+-]?\d+$/.test(text)) {
    throw new Error(`--jobs must be a positive integer or 'auto', got ${JSON.stringify(raw)}`);
  }
  const value = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`--jobs must be >= 1, got ${JSON.stringify(raw)}`);
  }
  return value;
}

/** Parse `--groups` (`all` or comma-separated subset of PROBE_GROUPS). */
export function parseGroups(raw: unknown): ProbeGroup[] {
  if (raw === null || raw === undefined) return [...PROBE_GROUPS];
  let tokens: string[];
  if (Array.isArray(raw) || raw instanceof Set) {
    tokens = [...raw].map(item => String(item).trim().toLowerCase());
  } else {
    const text = String(raw).trim().toLowerCase();
    if (!text || text === "all") return [...PROBE_GROUPS];
    tokens = text.split(",").map(part => part.trim());
  }
  if (tokens.length === 0 || tokens.some(tok => !tok)) {
    throw new Error(
      `--groups must be 'all' or a comma-separated list from ${PROBE_GROUPS.join(",")}, got ${JSON.stringify(raw)}`,
    );
  }
  const unknown = tokens.filter(tok => !PROBE_GROUP_SET.has(tok));
  if (unknown.length > 0) {
    throw new Error(
      `unknown --groups value(s) ${JSON.stringify(unknown)}; expected subset of ${PROBE_GROUPS.join(",")}`,
    );
  }
  const wanted = new Set(tokens);
  return PROBE_GROUPS.filter(group => wanted.has(group));
}

/** Validate the optional ~8 MiB continuous SPI1 report via tools/dsp/spi.ts. */
export async function checkFullSpiReport(path: string): Promise<void> {
  const { checkSpi } = await import("./dsp/spi.ts");
  checkSpi(readFileSync(path), true);
}

function defaultRunHeadless(
  argv: readonly string[],
  options: HeadlessExecOptions,
): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(argv[0], argv.slice(1), {
      env: options.env,
      stdio: "ignore",
    });
    let settled = false;
    let timedOut = false;

    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        rejectPromise(err);
      } else {
        resolvePromise();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore kill races.
      }
    }, options.timeoutMs);

    child.on("error", () => {
      finish(new DspProbeSubprocessError("DSP probe subprocess failed"));
    });

    child.on("close", (code, sig) => {
      if (timedOut || code !== 0 || sig !== null) {
        finish(new DspProbeSubprocessError("DSP probe subprocess failed"));
        return;
      }
      finish(null);
    });
  });
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  workers: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let firstError: unknown;
  let failed = false;

  async function worker(): Promise<void> {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await fn(items[index]);
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
        return;
      }
    }
  }

  // Wait for every active worker to settle before returning or throwing,
  // so no surviving probe process can access the workspace after cleanup.
  await Promise.all(Array.from({ length: Math.min(workers, items.length) }, () => worker()));
  if (failed) {
    throw firstError;
  }
  return results;
}

export async function check(
  image: string,
  options: CheckOptions = {},
): Promise<number | null> {
  const fullSpi = options.fullSpi ?? false;
  const jobs = parseJobs(options.jobs ?? 1);
  const selectedGroups = parseGroups(options.groups ?? "all");
  const checkTsShadow = options.checkTsShadow ?? false;
  const deps = options.deps ?? {};
  const writeOut = deps.stdout ?? (text => process.stdout.write(text));
  const writeErr = deps.stderr ?? (text => process.stderr.write(text));

  const catalogLoader =
    deps.loadReportCatalog ?? (() => loadReportCatalog(deps.reportCatalogPath ?? REPORT_CATALOG));
  const fullCatalog = catalogLoader();
  requireRxSsbCatalog(fullCatalog, selectedGroups);
  const catalog = fullCatalog.filter(
    report =>
      selectedGroups.includes(report.group) &&
      (report.route === "check" || checkTsShadow) &&
      !(fullSpi && report.expected.source === "spi"),
  );

  const resolvedImage = realpathSync.native(image);
  // The script also verifies the BinaryLoader digest against these checked bytes.
  const readDecodedFn = deps.readDecoded ?? ((path, board) => readStockDecoded(path, board));
  const decoded = readDecodedFn(resolvedImage, "DSP");
  const digest = createHash("sha256").update(decoded).digest("hex");

  const resolvePrivateParent = deps.privateParent ?? privateParent;
  const temp = resolvePrivateParent(tmpdir());
  const workspace = mkdtempSync(join(temp, "ft891-dsp-"));
  try {
    chmodSync(workspace, 0o700);
    const snapshotDir = join(workspace, "import");
    mkdirSync(snapshotDir, { mode: 0o700 });
    // Keep the BinaryLoader name, but import only the authenticated bytes.
    const snapshot = join(snapshotDir, basename(resolvedImage));
    writeFileSync(snapshot, decoded);
    chmodSync(snapshot, 0o400);

    const work = join(workspace, "reports");
    mkdirSync(work, { mode: 0o700 });

    const positionalNames = [
      "result",
      "commands",
      "interrupts",
      "timers",
      "meters",
      "spi",
      "codec",
      "mcasp",
      "dma",
      "startup",
      "blocks",
      "ramps",
      "switches",
      "filters",
      "runs",
      "cascades",
      "live",
      "mod-resets",
      "mod-dispatch",
      "baseband",
      "tx-input",
      "audio-out",
      "voice",
      "rx-resets",
      "erases",
      "recordings",
      "playback",
      "notches",
      "epwm",
      "epwm-output",
      "epwm-timebase",
      "agc",
      "tx-voice",
      "tx-processor",
      "tx-eq",
      "gain-math",
      "tx-compression",
      "apf",
      "soft-division",
    ] as const;
    const positionalPaths = positionalNames.map(name => join(work, name));
    const spiPath = positionalPaths[5];

    const settingsFn = deps.settingsFor ?? ((board, version) => ghidraSettingsFor(board, version));
    const headlessFn = deps.headless ?? (() => ghidraHeadless(ROOT));
    const runHeadlessFn = deps.runHeadless ?? defaultRunHeadless;

    const settings = settingsFn("DSP", "02-05");
    const headlessBin = headlessFn();
    const scriptArgs: string[] = [
      digest,
      ...positionalPaths.slice(0, 6),
      String(fullSpi),
      ...positionalPaths.slice(6),
    ];

    const runGroup = async (groupArg: string): Promise<readonly [string, number]> => {
      let projDir: string;
      let xdgDir: string;
      let projName: string;
      if (groupArg === "all") {
        projDir = workspace;
        xdgDir = workspace;
        projName = "DspProbe";
      } else {
        const safe = groupArg.replaceAll(",", "-");
        projDir = join(workspace, `ghidra-${safe}`);
        xdgDir = join(workspace, `xdg-${safe}`);
        mkdirSync(projDir, { mode: 0o700 });
        mkdirSync(xdgDir, { mode: 0o700 });
        projName = `DspProbe-${safe}`;
      }
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        XDG_CONFIG_HOME: xdgDir,
        XDG_CACHE_HOME: xdgDir,
      };
      const t0 = performance.now();
      // Headless -readOnly discards the import after scripts run; the
      // probe can still modify its Program in memory.
      await runHeadlessFn(
        [
          headlessBin,
          projDir,
          projName,
          "-import",
          snapshot,
          "-loader",
          "BinaryLoader",
          "-loader-baseAddr",
          `0x${settings.imageBase.toString(16)}`,
          "-processor",
          settings.language,
          "-noanalysis",
          "-readOnly",
          "-log",
          join(projDir, "headless.log"),
          "-scriptlog",
          join(projDir, "script.log"),
          "-scriptPath",
          SCRIPTS,
          "-postScript",
          "C674xProbe.java",
          ...scriptArgs,
          groupArg,
          "-deleteProject",
        ],
        {
          env,
          timeoutMs: (fullSpi ? 3600 : 1200) * 1000,
        },
      );
      return [groupArg, (performance.now() - t0) / 1000];
    };

    if (jobs > 1 && selectedGroups.length > 1) {
      const workers = Math.min(jobs, selectedGroups.length);
      const tAll = performance.now();
      const results = await runWithConcurrency(selectedGroups, workers, runGroup);
      for (const [grp, elapsed] of results) {
        writeErr(`[dsp-probe] group=${grp} elapsed=${elapsed.toFixed(1)}s\n`);
      }
      const totalElapsed = (performance.now() - tAll) / 1000;
      writeErr(
        `[dsp-probe] ${selectedGroups.length} groups finished in ${totalElapsed.toFixed(1)}s (${workers} workers)\n`,
      );
    } else {
      const arg =
        selectedGroups.length === PROBE_GROUPS.length ? "all" : selectedGroups.join(",");
      const [grp, elapsed] = await runGroup(arg);
      if (arg !== "all") {
        writeErr(`[dsp-probe] group=${grp} elapsed=${elapsed.toFixed(1)}s\n`);
      }
    }

    // Headless may return zero after a script exception.
    const expectedInventory = new Set<string>();
    for (const group of selectedGroups) {
      for (const name of GROUP_OUTPUTS[group]) {
        expectedInventory.add(name);
      }
    }
    for (const report of catalog) {
      expectedInventory.add(report.expected.source);
    }
    if (fullSpi && selectedGroups.includes("core")) {
      expectedInventory.add("spi");
    }
    requireReportInventory(work, expectedInventory);

    const selected = new Set<ProbeGroup>(selectedGroups);
    const tablesFn = deps.coefficientTables ?? coefficientTables;
    const tables = tablesFn(decoded);
    const reports: Record<string, Buffer> = {};

    if (selected.has("core") && fullSpi) {
      const checkFullSpiFn = deps.checkFullSpiReport ?? checkFullSpiReport;
      await checkFullSpiFn(spiPath);
    }

    const readReportFn = deps.readCatalogReport ?? readCatalogReport;
    for (const report of catalog) {
      if (report.route !== "check") continue;
      const { source, size: framedSize } = report.expected;
      const prefixSpec = Object.hasOwn(PREFIX_REPORT_SPECS, source)
        ? PREFIX_REPORT_SPECS[source]
        : undefined;
      if (prefixSpec !== undefined) {
        const prefix = Buffer.concat(
          prefixSpec[1].map(([kind, address, size]) =>
            kind === "cinit"
              ? requireCinitTable(tables, source, address, size)
              : requireRomSlice(decoded, source, address, size),
          ),
        );
        const raw = readReportFn(join(work, source), framedSize - prefix.length);
        reports[source] = Buffer.concat([prefix, raw]);
        continue;
      }
      const reference = Object.hasOwn(CINIT_REPORT_TABLES, source)
        ? CINIT_REPORT_TABLES[source]
        : undefined;
      if (reference === undefined) {
        let fileSize = framedSize;
        if (source === "commands") {
          fileSize -= UART_WRITE_MASK_BYTES;
        }
        reports[source] = readReportFn(join(work, source), fileSize);
        continue;
      }
      const table = requireCinitTable(tables, source, reference.address, reference.size);
      const fileSize = framedSize - reference.size;
      const raw = readReportFn(join(work, source), fileSize);
      if (source === "tx-input" && !table.equals(cwCosineTableBytes(decoded))) {
        throw new Error("TX input .cinit table does not match the decoded curve");
      }
      reports[source] = Buffer.concat([table, raw]);
    }

    if (selected.has("rx")) {
      requireRxSsbPrefixes(reports, tables);
      for (const source of ["rts-tangent", "apf-linked"] as const) {
        if (Object.hasOwn(reports, source)) {
          checkTangentTables(reports[source], tables, source);
        }
      }
    }

    let enabled: number | null = null;
    let writeMask: Buffer | null = null;
    if (Object.hasOwn(reports, "result")) {
      writeMask = reports.result.subarray(0, UART_WRITE_MASK_BYTES);
      const modelMaskFn = deps.modelMask ?? modelMask;
      const compareMasksFn = deps.compareMasks ?? compareMasks;
      enabled = compareMasksFn(writeMask, modelMaskFn(workspace));
    }
    if (Object.hasOwn(reports, "commands")) {
      if (writeMask === null) {
        throw new Error("UART0 write-enable mask unavailable");
      }
      reports.commands = Buffer.concat([writeMask, reports.commands]);
    }
    if (Object.hasOwn(reports, "tx-ssb")) {
      const checkTxSsbFn = deps.checkTxSsbCoefficients ?? checkTxSsbCoefficients;
      checkTxSsbFn(reports["tx-ssb"], tables);
    }
    if (Object.hasOwn(reports, "tx-fm-subtone")) {
      const checkTxFmSubtoneFn = deps.checkTxFmSubtoneTables ?? checkTxFmSubtoneTables;
      checkTxFmSubtoneFn(reports["tx-fm-subtone"], decoded, tables);
    }
    if (catalog.length > 0 || Object.keys(reports).length > 0) {
      const checkReportsFn = deps.checkReports ?? ((exp, reps) => checkReports(exp, reps));
      await checkReportsFn(
        catalog.map(report => report.expected),
        reports,
      );
    }
    const printFingerprintsFn =
      deps.printQualificationTableFingerprints ??
      ((t, s) => printQualificationTableFingerprints(t, s, writeOut));
    printFingerprintsFn(tables, selected);
    return enabled;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

function isOsOrSubprocessError(error: unknown): boolean {
  if (error instanceof DspProbeSubprocessError) return true;
  if (error instanceof Error && "errno" in error && typeof error.errno === "number") {
    return true;
  }
  return false;
}

export interface MainIo {
  prog?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  deps?: CheckDeps;
}

function usageText(prog: string): string {
  return `usage: ${prog} [-h] [--full-spi] [-j JOBS] [--groups GROUPS] [--check-ts-shadow] decoded_image\n`;
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  io: MainIo = {},
): Promise<number> {
  const prog = io.prog ?? "check-dsp-execution";
  const writeOut = io.stdout ?? (text => process.stdout.write(text));
  const writeErr = io.stderr ?? (text => process.stderr.write(text));

  let fullSpi = false;
  let jobsRaw = "1";
  let groupsRaw = "all";
  let checkTsShadow = false;
  const positional: string[] = [];
  let endOfFlags = false;

  const failUsage = (message: string): number => {
    writeErr(`${usageText(prog)}${prog}: error: ${message}\n`);
    return 2;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (arg === "-h" || arg === "--help")) {
      writeOut(
        `${usageText(prog)}\n` +
          "Check isolated C674x DSP execution probes against stock DSP 02-05 firmware.\n\n" +
          "positional arguments:\n" +
          "  decoded_image         decoded stock AH065_V0205.bin file\n\n" +
          "options:\n" +
          "  -h, --help            show this help message and exit\n" +
          "  --full-spi            run both 10,001-sample phases without advancing the counter (several minutes)\n" +
          "  -j JOBS, --jobs JOBS  parallel Ghidra probe groups (positive integer or 'auto', default: 1)\n" +
          "  --groups GROUPS       comma-separated probe groups to run (core,rx,io,tx or 'all', default: all)\n" +
          "  --check-ts-shadow     also require TypeScript shadow validation for the selected probe groups (stock CI pilot)\n",
      );
      return 0;
    }
    if (!endOfFlags && arg === "--full-spi") {
      fullSpi = true;
      continue;
    }
    if (!endOfFlags && arg === "--check-ts-shadow") {
      checkTsShadow = true;
      continue;
    }
    if (!endOfFlags && (arg === "-j" || arg === "--jobs" || arg.startsWith("--jobs=") || (arg.startsWith("-j") && arg.length > 2))) {
      if (arg === "-j" || arg === "--jobs") {
        if (i + 1 >= argv.length) return failUsage(`argument ${arg}: expected one argument`);
        jobsRaw = argv[++i];
      } else if (arg.startsWith("--jobs=")) {
        jobsRaw = arg.slice("--jobs=".length);
      } else {
        jobsRaw = arg.slice(2);
      }
      continue;
    }
    if (!endOfFlags && (arg === "--groups" || arg.startsWith("--groups="))) {
      if (arg === "--groups") {
        if (i + 1 >= argv.length) return failUsage("argument --groups: expected one argument");
        groupsRaw = argv[++i];
      } else {
        groupsRaw = arg.slice("--groups=".length);
      }
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg.length > 1) {
      return failUsage(`unrecognized arguments: ${arg}`);
    }
    positional.push(arg);
  }

  if (positional.length !== 1) {
    return failUsage(
      positional.length === 0
        ? "the following arguments are required: decoded_image"
        : `unrecognized arguments: ${positional.slice(1).join(" ")}`,
    );
  }

  let selected: Set<ProbeGroup>;
  let enabled: number | null;
  try {
    selected = new Set(parseGroups(groupsRaw));
    enabled = await check(positional[0], {
      fullSpi,
      jobs: jobsRaw,
      groups: groupsRaw,
      checkTsShadow,
      deps: { stdout: writeOut, stderr: writeErr, ...io.deps },
    });
  } catch (error) {
    if (isOsOrSubprocessError(error)) {
      // Exception text can contain private paths and the complete headless argv.
      return failUsage("DSP probe file access or subprocess failed");
    }
    const message = error instanceof Error ? error.message : String(error);
    return failUsage(message);
  }

  const out = (line: string) => writeOut(`${line}\n`);
  if (selected.has("core")) {
    out(`DSP 02-05 0x1180ef84: 128/128 write enables match (${enabled} enabled)`);
    out(
      "DSP 02-05 0x1180eb20: link gate, 128 writes and polls, mask controls and notifications match (2 seeds)",
    );
    out("DSP 02-05 0x11815d84: isolated ISTP, IER, IFR and CSR results match (2 seeds)");
    out(
      "DSP 02-05 0x11817200/0x1180f1e0: UART0 setup, supplied PSC polls, INT6 routing and port aliases match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11815000: caller GIE writes and links match (8 startup windows, 2 changed callbacks)",
    );
    out(
      "DSP 02-05 0x11802000: all 16 ISTP first transfers and stack saves/restores match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11816f80/0x11816e80/0x118173c0: 120 direct splits and 240 linked " +
        "rounding and truncation calls match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11813960: 128 finite cosine calls, including 84 linked " +
        "truncations and splits, match (2 seeds)",
    );
  }
  if (selected.has("rx")) {
    out(
      "DSP 02-05 0x11804a84/0x11813440/0x11813460: 256 frame gates and 224 RX dispatch prefixes match " +
        "(2 seeds, paired slot 0x52 values)",
    );
    out(
      "DSP 02-05 0x11815600/0x118101a0/0x11815760: 64 linked and 40 isolated RX demod setups match " +
        "(2 seeds, paired slot 0x52 values)",
    );
    out(
      "DSP 02-05 0x1181562c/0x11816d60: 20 AM blocks, 1920 fast roots and DC steps, " +
        "save/restore and 2 isolated pops match (2 seeds, paired slot 0x52 values on AM)",
    );
    out(
      "DSP 02-05 0x11815784: 52 SSB-path blocks and 208 linked biquads match " +
        "(4 phases, 2 seeds, paired slot 0x52 values)",
    );
    out(
      "DSP 02-05 0x11814620/0x11810488: 120 isolated and 68 linked phase calls match " +
        "(24 four-pair FM windows, supplied I/Q, 2 seeds)",
    );
    out(
      "DSP 02-05 0x11810510/0x1180ffa0: 11 FM AF blocks, 87 linked 48-word sections, " +
        "9 returns and 2 stops at CTCSS detector entry match",
    );
    out(
      "DSP 02-05 0x11810b00/0x11810d38: 22 RX Low-Cut blocks, 11 coefficient recalculations, " +
        "24 linked biquads and 7 final bypass copies match (2 seeds)",
    );
    out(
      "DSP 02-05 0x1180fc40/0x1180fca4: 2 CTCSS resets, 2 linked FFTs and 11 supplied spectra " +
        "match (separate peak schedule, no tap caller)",
    );
    out(
      "DSP 02-05 0x1180e520/0x1180e560: 2 CW zero-beat resets, 4 blocks (24 linked biquads, " +
        "2 linked 512-point FFTs) and 11 supplied spectra match",
    );
  }
  if (selected.has("core")) {
    out(
      "DSP 02-05 0x11814258/0x11814200: 2 linked and 1 isolated PLL setup, 12 delay returns match (supplied status)",
    );
    out(
      "DSP 02-05 0x1180f454: 256 IIR inputs, full RX, 0x52 default/store and queued replies match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11812d68/0x11812ae0: Timer2 setup, link gate and 16 watchdog cases match (2 seeds)",
    );
    out(
      "DSP 02-05 0x118080a8/0x11809f80: 301 S-meter and COMP polls match per seed (supplied log10, 2 seeds)",
    );
  }
  if (selected.has("tx")) {
    out(
      "DSP 02-05 0x11813824/0x11813874: ePWM1 A/B compares match " +
        "(1,536 helper calls, 56 duty calls, 8 startup and 128 AGC tail windows)",
    );
    out(
      "DSP 02-05 0x11814f68: ePWM1 output setup matches " +
        "(352 helper calls and 8 startup windows, 2 seeds)",
    );
    out(
      "DSP 02-05 0x11814ea0: ePWM1 time base matches " +
        "(984 helper calls and 8 startup windows, 2 seeds)",
    );
  }
  if (selected.has("rx")) {
    out(
      "DSP 02-05 0x11811e6c/0x11811d60/0x11811e8c: 12 RX Contour resets, 64 updates and 32 runner " +
        "windows match (46 inert coefficient returns, 12 bypasses and 20 stops before the biquad)",
    );
    out(
      "DSP 02-05 0x11808ba0/0x11808a34/0x11808308: IF noise blanker setup and command caches match " +
        "(4 history resets, 6 initializations, 104 updates, 2 seeds)",
    );
    out(
      "DSP 02-05 0x11808860/0x11808500: IF noise blanker routing, delay and sample decisions match " +
        "(22 runner calls, 2 bypasses, 20 linked 32-sample blocks)",
    );
    out(
      "DSP 02-05 0x11808194/0x11807884/0x11807a48: RX AGC init, reset and command caches match " +
        "(4 initializations, 8 resets, 36 update prefixes, supplied power results, 2 seeds)",
    );
  }
  if (selected.has("core")) {
    const mode = fullSpi ? "continuous" : "seeded counters";
    out(
      `DSP 02-05 0x1181306c/0x11812e20: SPI1 setup, INT7, both sample phases and meter gate match (${mode}, 2 seeds)`,
    );
  }
  if (selected.has("io")) {
    out(
      "DSP 02-05 0x11812a0c: CS4270 control, seven frames and 19,780 delay increments match (2 seeds + control)",
    );
    out("DSP 02-05 0x1180f810/0x1180f6c0: McASP0 reset and 256 INT8 status pairs match (2 seeds)");
    out("DSP 02-05 0x1180f868/0x11803b98: six EDMA sets and 363 INT5 prefixes match (2 seeds)");
    out(
      "DSP 02-05 0x1180f9c0: McASP0 format, DMA enables and both XSTAT waits match (2 seeds)",
    );
    out("DSP 02-05 0x11803d24: key edges, mute and IF input match over 162 INT5 blocks (2 seeds)");
  }
  if (selected.has("core")) {
    out("DSP 02-05 0x1180c240: CW setup, stable ramps and shape changes match (2 seeds)");
    out(
      "DSP 02-05 0x11816200/0x11816ac0/0x11817040: 12 radix-2 passes, 13 permutations " +
        "and 2 buffer clears match (isolated calls, including 512 and 1024 points)",
    );
    out("DSP 02-05 0x11816780/0x11816c20: 96 fills and 86 byte copies match (isolated calls)");
    out(
      "DSP 02-05 0x11817180: 20 aligned word-copy data paths match " +
        "(return delayed two cycles, counts of at least 16 bytes)",
    );
  }
  if (selected.has("io")) {
    out("DSP 02-05 0x11803a80: TX/RX switch dispatch and input mute match (2 seeds)");
    out("DSP 02-05 0x1180b840/0x11813450: baseband reset and RX dirty flag match (2 seeds)");
    out("DSP 02-05 0x11815b80: TX reset and SSB/CW oscillator setup match (15 shifts, 2 seeds)");
    out("DSP 02-05 0x11815b94: TX modulator dispatch and setup match (784 calls per seed, 2 seeds)");
  }
  if (selected.has("tx")) {
    out("DSP 02-05 0x1180b8b0: TX baseband 32-to-4 filtering and calls match (10 modes, 2 seeds)");
    out("DSP 02-05 0x11803d24: INT5 TX input, fade and dispatch match (54 blocks per seed, 2 seeds)");
    out("DSP 02-05 0x118042e4: DMA output, bank handoff and DVS repeats match (416 blocks)");
    out(
      "DSP 02-05 0x1180a804: DVS commands, states and UART notifications match " +
        "(3,124 parses, 404 INT5 blocks)",
    );
    out(
      "DSP 02-05 0x1180ac34: DVS erase requests and notifications match " +
        "(2,560 calls with supplied poll results)",
    );
    out(
      "DSP 02-05 0x1180ab28 and 0x1180aa78: DVS staging and stop replies match " +
        "(832 four-sample blocks, 192 final transfers)",
    );
    out(
      "DSP 02-05 0x1180a044/0x11809e00 and 0x1180a544/0x1180a3ac: TX processor setup, " +
        "cache and both compression boundaries match (2 seeds, supplied power and division)",
    );
    out(
      "DSP 02-05 0x118111c4/0x118110b0/0x11810f60/0x118112c4: TX EQ reset, cache, " +
        "coefficients and in-place sections match (2 seeds, supplied division and cosine)",
    );
    out(
      "DSP 02-05 0x118147e0/0x118148b0/0x11815ef4/0x11815dc0: 120 NCO steps, " +
        "108 linked and 184 isolated fast sine/cosine calls match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11816470: 24 CW carrier blocks, 18 linked initializations, " +
        "768 oscillator steps and 576 fast cosine calls match (2 seeds)",
    );
    out(
      "DSP 02-05 0x11814980: TX AM routing, DC and cosine steps and five sections match (4 blocks)",
    );
    out(
      "DSP 02-05 0x11812058/0x11816014: TX FM pre-emphasis and CTCSS match " +
        "(62 four-word blocks, 224 cosine steps, 124 biquad calls)",
    );
    out(
      "DSP 02-05 0x118120cc: 8 TX FM blocks, 4 deviation updates, 256 oscillator steps " +
        "and 249 fast cosine calls match (2 seeds)",
    );
    out(
      "DSP 02-05 0x118123e0: TX SSB shift, quadrature mix, nine sections and output clamp match (10 blocks)",
    );
    out(
      "DSP 02-05 0x11814cc0/0x118166a0/0x11816100: 88 square roots with linked helpers, " +
        "88 splits and 1,056 scales match (2 seeds)",
    );
    out(
      "DSP 02-05 0x1180a0c4/0x11816fe0: 40 compression windows with 160 linked roots, " +
        "84 linked and 96 direct divisions match (2 seeds)",
    );
  }
  if (selected.has("rx")) {
    out(
      "DSP 02-05 0x118061a4/0x11805c60/0x11806570/0x1180692c: 64 CW APF windows, " +
        "70 FIR setups and 72 linked divisions match (2 seeds, supplied tangent)",
    );
    out(
      "DSP 02-05 0x11805c60/0x11813fe0: 48 CW APF updates, 30 linked tangents and " +
        "120 coefficient divisions match (2 seeds, split schedules)",
    );
    out(
      "DSP 02-05 0x118062d4/0x11813dc0: 34 APF sample steps, 32 direct and 102 linked sine calls, " +
        "90 FIR steps with signed remainder match (2 seeds, synthetic filters)",
    );
    out(
      "DSP 02-05 0x11810660/0x118170c0/0x11816b80: 78 software divisions, " +
        "36 direct NaN checks and 20 direct high products match (2 seeds, split schedules)",
    );
    out(
      "DSP 02-05 0x11813fe0/0x118141e0: 160 finite tangent calls and shared returns match " +
        "(linked truncation, split and software division, 2 seeds)",
    );
  }
  if (selected.has("tx")) {
    out(
      "DSP 02-05 0x1180ad50 and 0x1180ad00: DVS TX conversion and dispatch match " +
        "(66 calls, 264 conversions, stages 0–4 and invalid stage 5)",
    );
    out(
      "DSP 02-05 0x1180ae68: DVS playback matches with checked branch targets " +
        "(712 calls including 10 AF windows, 1,576 output samples)",
    );
  }
  if (selected.has("rx")) {
    out(
      "DSP 02-05 0x11807240, 0x1180b694 and 0x1180ca2c: notch resets match " +
        "(120 calls, IF updates return immediately); 0x1180afc4: 1,200 IF update windows match",
    );
    out(
      "DSP 02-05 0x11802698/0x11802718/0x11802798/0x11802c68: 320 RX IF width selections " +
        "match (2 seeds; SSB builder and FM stage loader return immediately)",
    );
    out(
      "DSP 02-05 0x118024d0/0x11802320: 116 SSB builds with linked stage loads and " +
        "32 direct loads match (2 seeds, supplied widths, pointers and shifts)",
    );
    out(
      "DSP 02-05 0x118028a0: 364 CW/RTTY/DATA RX IF switch-arm windows match " +
        "(304 linked builds, 48 cache hits, 12 bypasses, 2 seeds, stop before sample processing)",
    );
    out("DSP 02-05 0x11803a0c and 0x1180e500: RX IF and scope resets match (24 calls)");
  }
  if (selected.has("io")) {
    out("DSP 02-05 0x11813164: TX passband setup and three AF resets match (2 seeds)");
    out(
      "DSP 02-05 0x118119a0/0x11811588/0x11810cf8: boot AF chain and RX high/low cut " +
        "initializers match (12 isolated calls, 2 seeds)",
    );
    out(
      "DSP 02-05 0x11814b50/0x11814c10/0x11816a00: stride-two and full FIR steps, " +
        "wrap and signed remainder match (68 steps, 18 isolated remainders, 2 seeds)",
    );
    out("DSP 02-05 0x118132cc: TX passband dispatch and cache match (410 calls per seed, 2 seeds)");
    out("DSP 02-05 0x11813200: four-sample TX cascades and section histories match (2 seeds)");
    out("DSP 02-05 0x118132cc: UART-driven TX filter changes match (two 11-block trials)");
  }
  if (selected.has("core")) {
    out("DSP 02-05 0x1180f254: UART0 rings and interrupt enable match (2 seeds)");
    out("DSP 02-05 0x1180f3f4: 1,056 UART0 pops match per seed (2 seeds)");
    out("DSP 02-05 0x1180f2e0/0x1180f100: UART0 reply order matches at 32 positions (2 seeds)");
    out("DSP 02-05 0x1180c1d0/0x1180c208: 4/4 key edges match (2 seeds, 5 fields)");
    out(
      "DSP 02-05 0x11802f04: 90/90 RX mode changes invalidate only the incoming cache slot (2 seeds)",
    );
  }
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main();
}
