/** Compose and execute stacked H8SX firmware patches on real or synthetic images. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadStockProfile } from "./firmware-map.ts";
import { REPO_ROOT, resolveElfSim } from "./simbuild.ts";
import { readStockDecoded, readStockMain } from "./stock-main.ts";
import { parseToml } from "./toml.ts";

export const FIXTURE_DIR = join(REPO_ROOT, "tests", "h8", "patch_sim");
export const ROM_SECTIONS = [".text", ".rodata"] as const;
export const HOOK_SIZE = 4;
export const PTR_SIZE = 4;
export const MAIN_MARKER = Buffer.from("PSIMMDONE!\n", "ascii");
export const PANEL_MARKER = Buffer.from("PSIMPDONE!\n", "ascii");
export const SYNTH_MARKER = Buffer.from("PSIMSDONE!\n", "ascii");

const SYMBOL_RE = /^[A-Za-z_][A-Za-z_0-9]*$/;
const HEX_BYTES_RE = /^(?:[0-9a-fA-F]{2})+$/;

const H8CC_FLAGS = [
  "-msx",
  "-std=c99",
  "-Os",
  "-ffreestanding",
  "-fomit-frame-pointer",
  "-fno-jump-tables",
] as const;

export interface PlaceEntry {
  readonly address: number;
  readonly sources: readonly string[];
  readonly headers: readonly string[];
  readonly over: "erased" | "stock";
  readonly size: number | null;
}

export interface HookEntry {
  readonly address: number;
  readonly insn: "jsr" | "jmp";
  readonly symbol: string;
  readonly expect: Uint8Array | null;
}

export interface PtrEntry {
  readonly address: number;
  readonly symbol: string;
  readonly erased: boolean;
  readonly expect: Uint8Array | null;
}

export interface AllocSpan {
  readonly kind: string;
  readonly start: number;
  readonly end: number;
  readonly patch: string;
}

export interface PatchEdit {
  readonly address: number;
  readonly data: Uint8Array;
  readonly expect: Uint8Array | null;
}

export interface StackTarget {
  readonly board: "main" | "panel";
  readonly baseName: string;
  readonly baseSize: number;
  readonly baseSha256: string;
  readonly places: readonly PlaceEntry[];
  readonly hooks: readonly HookEntry[];
  readonly ptrs: readonly PtrEntry[];
  readonly edits: readonly PatchEdit[];
  readonly symbols: Readonly<Record<string, number>>;
}

export interface StackSpec {
  readonly id: string;
  readonly root: string;
  readonly name: string;
  readonly version: string;
  readonly note: string;
  readonly requires: readonly string[];
  readonly conflicts: readonly string[];
  readonly allocations: readonly AllocSpan[];
  readonly targets: Readonly<Record<string, StackTarget>>;
}

export interface AppliedRegion {
  readonly patch: string;
  readonly kind: "place" | "hook" | "ptr" | "bytes";
  readonly address: number;
  readonly data: Uint8Array;
  readonly erased: boolean;
  readonly expect: Uint8Array | null;
}

export interface StackResult {
  readonly images: Readonly<Record<string, Uint8Array>>;
  readonly regions: Readonly<Record<string, readonly AppliedRegion[]>>;
  readonly specs: readonly StackSpec[];
}

export interface StockProfileComponent {
  board: string;
  version: string;
  name: string;
  decoded_bytes: number;
  decoded_sha256: string;
}

export interface StockProfileLike {
  component: readonly StockProfileComponent[];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function checkTable(value: unknown, keys: string, where: string): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    throw new Error(`${where}: expected a table`);
  }
  const allowed = new Set(keys.split(" "));
  const unknown = Object.keys(value).filter((k) => !allowed.has(k)).sort();
  if (unknown.length > 0) {
    throw new Error(`${where}: unknown fields: ${unknown.join(", ")}`);
  }
  return value;
}

function requireText(value: unknown, where: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${where}: expected a nonempty string`);
  }
  return value;
}

function requireArray(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${where}: expected an array`);
  }
  return value;
}

function requireAddress(value: unknown, where: string, even = false): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${where}: address must be an integer`);
  }
  if (even && value % 2 !== 0) {
    throw new Error(`${where}: address must be even`);
  }
  return value;
}

function requireSymbol(value: unknown, where: string): string {
  if (typeof value !== "string" || !SYMBOL_RE.test(value)) {
    throw new Error(`${where}: expected a symbol identifier`);
  }
  return value;
}

function optionalExpect(
  value: unknown,
  where: string,
  expectedLen?: number,
): Uint8Array | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !HEX_BYTES_RE.test(value)) {
    throw new Error(`${where}: expect must be nonempty pairs of hex digits`);
  }
  const raw = Buffer.from(value, "hex");
  if (expectedLen !== undefined && raw.length !== expectedLen) {
    throw new Error(`${where}: expect must be ${expectedLen} bytes, got ${raw.length}`);
  }
  return raw;
}

function parseHexField(value: unknown, where: string): Uint8Array {
  if (typeof value !== "string" || value.length === 0 || value.length % 2 !== 0) {
    throw new Error(`${where}: expected a non-empty even-length hex string`);
  }
  if (!HEX_BYTES_RE.test(value)) {
    throw new Error(`${where}: invalid hex`);
  }
  return Buffer.from(value, "hex");
}

function checkSpans(spans: readonly [number, number][], limit: number, where: string): void {
  const sorted = [...spans].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  let end = 0;
  for (const [start, length] of sorted) {
    if (length <= 0) {
      throw new Error(`${where}: empty region at 0x${start.toString(16)}`);
    }
    if (start < 0 || start + length > limit) {
      throw new Error(`${where}: region at 0x${start.toString(16)} is outside the image`);
    }
    if (start < end) {
      throw new Error(`${where}: overlapping regions at 0x${start.toString(16)}`);
    }
    end = start + length;
  }
}

function parseFiles(
  root: string,
  values: unknown,
  extensions: readonly string[],
  where: string,
): string[] {
  const paths: string[] = [];
  for (const value of requireArray(values, where)) {
    const raw = requireText(value, where);
    if (!extensions.includes(extname(raw))) {
      throw new Error(`${where}: expected a ${extensions.join(" or ")} file`);
    }
    const parts = raw.split(/[\\/]/);
    if (
      isAbsolute(raw) ||
      parts.includes("..") ||
      parts[0].startsWith("-") ||
      parts[0].startsWith("@")
    ) {
      throw new Error(`${where}: use relative paths within the spec directory`);
    }
    const full = join(root, raw);
    if (!existsSync(full)) {
      throw new Error(`${where}: missing file ${raw}`);
    }
    const real = realpathSync(full);
    if (real !== resolve(full) || lstatSync(full).isSymbolicLink()) {
      throw new Error(`${where}: symlink paths are not supported: ${raw}`);
    }
    if (!statSync(full).isFile()) {
      throw new Error(`${where}: missing file ${raw}`);
    }
    paths.push(parts.join("/"));
  }
  return paths;
}

function parsePlace(root: string, value: unknown, where: string): PlaceEntry {
  const tbl = checkTable(value, "address sources headers over size", where);
  const address = requireAddress(tbl.address, where, true);
  const over = tbl.over === undefined ? "erased" : tbl.over;
  if (over !== "erased" && over !== "stock") {
    throw new Error(`${where}: over must be "erased" or "stock"`);
  }
  let size: number | null = null;
  if (tbl.size !== undefined) {
    if (typeof tbl.size !== "number" || !Number.isInteger(tbl.size) || tbl.size <= 0) {
      throw new Error(`${where}: size must be a positive integer`);
    }
    size = tbl.size;
  }
  const sources = parseFiles(root, tbl.sources, [".s", ".c"], `${where}.sources`);
  if (sources.length === 0) {
    throw new Error(`${where}: sources must not be empty`);
  }
  const headers = parseFiles(root, tbl.headers ?? [], [".h"], `${where}.headers`);
  return { address, sources, headers, over, size };
}

function parseHook(value: unknown, where: string): HookEntry {
  const tbl = checkTable(value, "address insn symbol expect", where);
  const address = requireAddress(tbl.address, where, true);
  const insn = tbl.insn;
  if (insn !== "jsr" && insn !== "jmp") {
    throw new Error(`${where}: insn must be jsr or jmp`);
  }
  const expect = optionalExpect(tbl.expect, `${where}.expect`, HOOK_SIZE);
  return { address, insn, symbol: requireSymbol(tbl.symbol, where), expect };
}

function parsePtr(value: unknown, where: string): PtrEntry {
  const tbl = checkTable(value, "address symbol over expect", where);
  const address = requireAddress(tbl.address, where, true);
  const over = tbl.over === undefined ? "stock" : tbl.over;
  if (over !== "erased" && over !== "stock") {
    throw new Error(`${where}: over must be "erased" or "stock"`);
  }
  const expect = optionalExpect(tbl.expect, `${where}.expect`, PTR_SIZE);
  const ff = Buffer.alloc(PTR_SIZE, 0xff);
  if (over === "erased" && expect !== null && Buffer.compare(expect, ff) !== 0) {
    throw new Error(`${where}: over = "erased" conflicts with non-ff expect`);
  }
  const resolvedExpect = expect ?? (over === "erased" ? ff : null);
  return {
    address,
    symbol: requireSymbol(tbl.symbol, where),
    erased: over === "erased",
    expect: resolvedExpect,
  };
}

function parseEdit(value: unknown, where: string): PatchEdit {
  const tbl = checkTable(value, "address hex expect", where);
  const address = requireAddress(tbl.address, where);
  const raw = tbl.hex;
  if (typeof raw !== "string" || !HEX_BYTES_RE.test(raw)) {
    throw new Error(`${where}: hex must be nonempty pairs of hex digits`);
  }
  const data = Buffer.from(raw, "hex");
  const expect = optionalExpect(tbl.expect, `${where}.expect`, data.length);
  return { address, data, expect };
}

function parseAllocations(value: unknown, patchId: string): AllocSpan[] {
  if (value === undefined || value === null) return [];
  if (!isPlainRecord(value)) {
    throw new Error(`${patchId}: allocations must be a table`);
  }
  const allowed = new Set(["main_ram", "panel_ram", "fram", "main_slots", "panel_slots"]);
  const unknown = Object.keys(value).filter((k) => !allowed.has(k)).sort();
  if (unknown.length > 0) {
    throw new Error(`${patchId}: unknown allocations keys: ${unknown.join(", ")}`);
  }
  const spans: AllocSpan[] = [];
  for (const kind of ["main_ram", "panel_ram", "fram"] as const) {
    const entries = value[kind] ?? [];
    if (!Array.isArray(entries)) {
      throw new Error(`${patchId}: allocations.${kind} must be an array`);
    }
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i];
      if (!isPlainRecord(item)) {
        throw new Error(`${patchId}: allocations.${kind}[${i}] must be a table`);
      }
      const start = item.start;
      const end = item.end;
      if (
        typeof start !== "number" ||
        !Number.isInteger(start) ||
        typeof end !== "number" ||
        !Number.isInteger(end) ||
        start < 0 ||
        end <= start
      ) {
        throw new Error(`${patchId}: allocations.${kind}[${i}] requires 0 <= start < end`);
      }
      spans.push({ kind, start, end, patch: patchId });
    }
  }
  return spans;
}

/** Read an 891flash-format `.patch.json` specification. */
export function readJsonPatchSpec(path: string): StackSpec {
  const absPath = realpathSync(path);
  const value: unknown = JSON.parse(readFileSync(absPath, "utf8"));
  if (!isPlainRecord(value)) {
    throw new Error(`${basename(absPath)}: expected a JSON object`);
  }
  const fname = basename(absPath);
  const patchId = fname.endsWith(".patch.json")
    ? fname.slice(0, -".patch.json".length)
    : basename(fname, extname(fname));
  const name = requireText(value.name, `${patchId}:name`);
  const version = requireText(value.version, `${patchId}:version`);
  const note =
    value.note === undefined ? "" : typeof value.note === "string" ? value.note : requireText(value.note, `${patchId}:note`);
  const rawTargets = value.targets;
  if (!isPlainRecord(rawTargets) || Object.keys(rawTargets).length === 0) {
    throw new Error(`${patchId}: expected a non-empty targets object`);
  }

  const targets: Record<string, StackTarget> = {};
  for (const [board, raw] of Object.entries(rawTargets)) {
    const where = `${patchId}:targets.${board}`;
    if (board !== "main" && board !== "panel") {
      throw new Error(`${where}: unsupported target; use main or panel`);
    }
    if (!isPlainRecord(raw)) {
      throw new Error(`${where}: expected a JSON object`);
    }
    const baseName = requireText(raw.base_name, `${where}.base_name`);
    const baseSize = raw.base_size;
    if (typeof baseSize !== "number" || !Number.isInteger(baseSize) || baseSize <= 0) {
      throw new Error(`${where}.base_size: expected a positive integer`);
    }
    const baseSha256 = requireText(raw.base_sha256, `${where}.base_sha256`);
    const rawRegions = raw.regions;
    if (!Array.isArray(rawRegions) || rawRegions.length === 0) {
      throw new Error(`${where}.regions: expected a non-empty array`);
    }
    const edits: PatchEdit[] = [];
    for (let i = 0; i < rawRegions.length; i++) {
      const item = rawRegions[i];
      const rwhere = `${where}.regions[${i}]`;
      if (!isPlainRecord(item)) {
        throw new Error(`${rwhere}: expected a JSON object`);
      }
      const off = item.offset;
      if (typeof off !== "string") {
        throw new Error(`${rwhere}.offset: expected a hex string`);
      }
      if (!/^(?:0[xX])?[0-9a-fA-F]+$/.test(off.trim())) {
        throw new Error(`${rwhere}.offset: invalid hex offset`);
      }
      const address = Number.parseInt(off.trim(), 16);
      if (!Number.isSafeInteger(address) || address < 0) {
        throw new Error(`${rwhere}.offset: expected a non-negative offset`);
      }
      const data = parseHexField(item.hex, `${rwhere}.hex`);
      const expectRaw = item.expect;
      const expect =
        expectRaw !== undefined && expectRaw !== null
          ? parseHexField(expectRaw, `${rwhere}.expect`)
          : null;
      if (expect !== null && expect.length !== data.length) {
        throw new Error(`${rwhere}: expect length must match hex length`);
      }
      edits.push({ address, data, expect });
    }
    checkSpans(
      edits.map((e) => [e.address, e.data.length]),
      baseSize,
      where,
    );
    targets[board] = {
      board,
      baseName,
      baseSize,
      baseSha256,
      places: [],
      hooks: [],
      ptrs: [],
      edits,
      symbols: {},
    };
  }

  return {
    id: patchId,
    root: dirname(absPath),
    name,
    version,
    note,
    requires: [],
    conflicts: [],
    allocations: [],
    targets,
  };
}

function resolveProfile(profile?: StockProfileLike | string | null): StockProfileLike {
  if (!profile) {
    return loadStockProfile(REPO_ROOT) as unknown as StockProfileLike;
  }
  if (typeof profile === "string") {
    return parseToml(readFileSync(profile, "utf8")) as unknown as StockProfileLike;
  }
  return profile;
}

/** Read a `patch.toml` or 891flash `.patch.json` spec for stack composition. */
export function readStackSpec(
  path: string,
  options: { profile?: StockProfileLike | string | null } = {},
): StackSpec {
  const st = statSync(path);
  if (st.isFile() && extname(path) === ".json") {
    return readJsonPatchSpec(path);
  }
  const specPath = realpathSync(st.isDirectory() ? join(path, "patch.toml") : path);
  const specRoot = dirname(specPath);
  const patchId = basename(specRoot);
  const value = parseToml(readFileSync(specPath, "utf8"));
  checkTable(value, "name version note target requires conflicts allocations", `${patchId}:spec`);
  const name = requireText(value.name, "name");
  const version = requireText(value.version, "version");
  const note = requireText(value.note, "note");
  const requires = requireArray(value.requires ?? [], "requires").map((v) =>
    requireText(v, "requires"),
  );
  const conflicts = requireArray(value.conflicts ?? [], "conflicts").map((v) =>
    requireText(v, "conflicts"),
  );
  const allocations = parseAllocations(value.allocations, patchId);

  const rawTargets = value.target;
  if (!isPlainRecord(rawTargets) || Object.keys(rawTargets).length === 0) {
    throw new Error(`${patchId}: expected at least one target table`);
  }
  const profile = resolveProfile(options.profile);

  const targets: Record<string, StackTarget> = {};
  for (const [board, raw] of Object.entries(rawTargets)) {
    const where = `${patchId}:target.${board}`;
    if (board !== "main" && board !== "panel") {
      throw new Error(`${where}: unsupported target; use main or panel`);
    }
    const tbl = checkTable(raw, "release place hook ptr bytes symbols", where);
    const release = requireText(tbl.release, `${where}.release`);
    const comp = profile.component.find(
      (c) => c.board === board.toUpperCase() && c.version === release,
    );
    if (!comp) {
      throw new Error(`${where}: unknown release ${JSON.stringify(release)}`);
    }

    const entries = (key: string) => requireArray(tbl[key] ?? [], `${where}.${key}`);
    const places = entries("place").map((v, i) => parsePlace(specRoot, v, `${where}.place[${i}]`));
    const hooks = entries("hook").map((v, i) => parseHook(v, `${where}.hook[${i}]`));
    const ptrs = entries("ptr").map((v, i) => parsePtr(v, `${where}.ptr[${i}]`));
    const edits = entries("bytes").map((v, i) => parseEdit(v, `${where}.bytes[${i}]`));
    if (places.length === 0 && hooks.length === 0 && ptrs.length === 0 && edits.length === 0) {
      throw new Error(`${where}: no regions`);
    }

    const rawSymbols = tbl.symbols ?? {};
    if (!isPlainRecord(rawSymbols)) {
      throw new Error(`${where}.symbols: expected a table`);
    }
    const symbols: Record<string, number> = {};
    for (const [sname, saddr] of Object.entries(rawSymbols)) {
      requireSymbol(sname, `${where}.symbols`);
      const addr = requireAddress(saddr, `${where}.symbols.${sname}`);
      if (addr < 0 || addr > 0xffffff) {
        throw new Error(`${where}.symbols.${sname}: expected a 24-bit address`);
      }
      symbols[sname] = addr;
    }

    for (const hook of hooks) {
      if (places.length === 0 || Object.hasOwn(symbols, hook.symbol)) {
        throw new Error(`${where}.hook: ${hook.symbol} must be a placed symbol`);
      }
    }
    for (const ptr of ptrs) {
      if (places.length === 0 || Object.hasOwn(symbols, ptr.symbol)) {
        throw new Error(`${where}.ptr: ${ptr.symbol} must be a placed symbol`);
      }
    }

    const limit = comp.decoded_bytes;
    checkSpans(
      [
        ...places.map((p): [number, number] => [p.address, p.size ?? 1]),
        ...hooks.map((h): [number, number] => [h.address, HOOK_SIZE]),
        ...ptrs.map((pt): [number, number] => [pt.address, PTR_SIZE]),
        ...edits.map((e): [number, number] => [e.address, e.data.length]),
      ],
      limit,
      where,
    );

    const baseFile = comp.name.replace(/\.[^.]+$/, "") + ".bin";
    targets[board] = {
      board,
      baseName: basename(baseFile),
      baseSize: limit,
      baseSha256: comp.decoded_sha256,
      places,
      hooks,
      ptrs,
      edits,
      symbols,
    };
  }

  return {
    id: patchId,
    root: specRoot,
    name,
    version,
    note,
    requires,
    conflicts,
    allocations,
    targets,
  };
}

/** Check requires, conflicts, and RAM/FRAM allocation overlap across a stack. */
export function validateStackMetadata(specs: readonly StackSpec[]): void {
  const ids = specs.map((s) => s.id);
  const idSet = new Set(ids);
  if (idSet.size !== ids.length) {
    throw new Error("duplicate patch IDs in stack");
  }
  for (const spec of specs) {
    for (const req of spec.requires) {
      if (!idSet.has(req)) {
        throw new Error(`patch ${JSON.stringify(spec.id)} requires missing patch ${JSON.stringify(req)}`);
      }
    }
    for (const conf of spec.conflicts) {
      if (idSet.has(conf)) {
        throw new Error(`patch ${JSON.stringify(spec.id)} conflicts with ${JSON.stringify(conf)}`);
      }
    }
  }

  const byKind = new Map<string, AllocSpan[]>();
  for (const spec of specs) {
    for (const alloc of spec.allocations) {
      let arr = byKind.get(alloc.kind);
      if (!arr) {
        arr = [];
        byKind.set(alloc.kind, arr);
      }
      arr.push(alloc);
    }
  }
  for (const [kind, spans] of byKind) {
    spans.sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));
    for (let i = 1; i < spans.length; i++) {
      const prev = spans[i - 1];
      const curr = spans[i];
      if (curr.start < prev.end) {
        throw new Error(
          `allocation overlap in ${kind}: ${prev.patch} [0x${prev.start.toString(16)}..0x${prev.end.toString(16)}) overlaps ${curr.patch} [0x${curr.start.toString(16)}..0x${curr.end.toString(16)})`,
        );
      }
    }
  }
}

function symbolAddresses(listing: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of listing.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length >= 5 && "gwu".includes(fields[1][0] ?? "")) {
      if (/^[0-9a-fA-F]+$/.test(fields[0])) {
        out[fields[fields.length - 1]] = Number.parseInt(fields[0], 16);
      }
    }
  }
  return out;
}

function checkRomSections(source: string, listing: string): void {
  const re =
    /^[ \t]*\d+[ \t]+(.+?)[ \t]+([0-9a-fA-F]+)(?:[ \t]+[0-9a-fA-F]+){3}[ \t]+2\*\*\d+[ \t]*(.*)$/gm;
  const rows: Array<[string, string, string]> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(listing)) !== null) {
    rows.push([m[1], m[2], m[3]]);
  }
  if (rows.length === 0) {
    throw new Error(`${source}: could not read input section headers`);
  }
  for (const [name, sizeHex, attrs] of rows) {
    if (
      Number.parseInt(sizeHex, 16) !== 0 &&
      ROM_SECTIONS.some((kind) => name === kind || name.startsWith(`${kind}.`))
    ) {
      const flags = new Set(attrs.split(",").map((f) => f.trim()));
      const required = ["CONTENTS", "ALLOC", "LOAD", "READONLY"];
      if (!required.every((f) => flags.has(f)) || flags.has("THREAD_LOCAL")) {
        throw new Error(`${source}: ${name} must contain read-only, loadable ROM bytes`);
      }
    }
  }
}

function checkHookSymbols(
  symbols: readonly string[],
  places: readonly AppliedRegion[],
  listing: string,
): void {
  const sections = new Map<string, AppliedRegion>();
  places.forEach((p, i) => sections.set(`.place${i}`, p));
  const wanted = new Set(symbols);
  const found = new Set<string>();
  for (const line of listing.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 5) continue;
    const sym = fields[fields.length - 1];
    if (!wanted.has(sym) || !"gwu".includes(fields[1][0] ?? "")) continue;
    for (const field of fields.slice(2, -1)) {
      const region = sections.get(field);
      if (region) {
        const addr = Number.parseInt(fields[0], 16);
        if (addr % 2 === 0 && addr >= region.address && addr < region.address + region.data.length) {
          found.add(sym);
        }
      }
    }
  }
  const missing = [...wanted].filter((s) => !found.has(s)).sort();
  if (missing.length > 0) {
    throw new Error(`hook target must be an even placed symbol: ${missing.join(", ")}`);
  }
}

function linkerScript(
  target: StackTarget,
  placeObjects: readonly (readonly string[])[],
  hookObjects: readonly string[],
): string {
  const sections: Array<[number, string, string[]]> = [];
  target.places.forEach((place, i) => {
    const objs = placeObjects[i];
    const textInputs = objs.map((obj) => `${obj}(.text .text.*)`);
    const rodataInputs = objs.map((obj) => `${obj}(.rodata .rodata.*)`);
    sections.push([
      place.address,
      `.place${i}`,
      [...textInputs, `__place${i}_text_end = .;`, ...rodataInputs],
    ]);
  });
  target.hooks.forEach((hook, i) => {
    sections.push([hook.address, `.hook${i}`, [`${hookObjects[i]}(.text)`]]);
  });

  const lines: string[] = ['OUTPUT_FORMAT("elf32-h8300")', "OUTPUT_ARCH(h8300sx)"];
  for (const [name, address] of Object.entries(target.symbols)) {
    lines.push(`"${name}" = 0x${address.toString(16)};`);
  }
  lines.push("SECTIONS {");
  sections.sort((a, b) => a[0] - b[0]);
  for (const [address, section, inputs] of sections) {
    lines.push(`  ${section} 0x${address.toString(16)} : { ${inputs.join(" ")} }`);
  }
  lines.push(
    "  /DISCARD/ : { *(.comment .note.GNU-stack) }",
    "  .unsupported (NOLOAD) : { *(COMMON) *(*) }",
    '  ASSERT(SIZEOF(.unsupported) == 0, "patch cannot contain .data, .bss, common or other unsupported sections")',
    "}",
  );
  return `${lines.join("\n")}\n`;
}

function runChecked(
  cmd: string,
  args: readonly string[],
  options: { cwd?: string; input?: Buffer } = {},
): Buffer {
  const proc = spawnSync(cmd, args, {
    cwd: options.cwd,
    input: options.input,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.error) {
    throw new Error(`failed to execute ${cmd}: ${proc.error.message}`);
  }
  if (proc.status !== 0) {
    const stderr = proc.stderr ? proc.stderr.toString("utf8") : "";
    throw new Error(`command failed (${cmd} ${args.join(" ")}): exit ${proc.status}\n${stderr}`);
  }
  return proc.stdout ?? Buffer.alloc(0);
}

function buildTarArchive(root: string, files: readonly string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const relPath of files) {
    const content = readFileSync(join(root, relPath));
    const header = Buffer.alloc(512, 0);
    const nameBytes = Buffer.from(relPath, "utf8");
    if (nameBytes.length > 100) {
      throw new Error(`tar path too long (>100 bytes): ${relPath}`);
    }
    nameBytes.copy(header, 0);
    Buffer.from("0000644\0", "ascii").copy(header, 100);
    Buffer.from("0000000\0", "ascii").copy(header, 108);
    Buffer.from("0000000\0", "ascii").copy(header, 116);
    Buffer.from(`${content.length.toString(8).padStart(11, "0")}\0`, "ascii").copy(header, 124);
    Buffer.from("00000000000\0", "ascii").copy(header, 136);
    header.fill(0x20, 148, 156);
    header[156] = 0x30; // '0' regular file
    Buffer.from("ustar\0", "ascii").copy(header, 257);
    Buffer.from("00", "ascii").copy(header, 263);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    Buffer.from(`${sum.toString(8).padStart(6, "0")}\0 `, "ascii").copy(header, 148);
    chunks.push(header, content);
    const pad = (512 - (content.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

function compileCSource(
  source: string,
  objPath: string,
  bindir: string,
  dockerImage: string | null | undefined,
  root: string,
  headers: readonly string[],
): void {
  const asmPath = objPath.replace(/\.o$/, ".s");
  const gccCmd = ["h8300-linux-gnu-gcc", ...H8CC_FLAGS, "-Ic", "-S", source, "-o", "-"];
  let out: Buffer;
  if (dockerImage) {
    const tar = buildTarArchive(root, [source, ...headers]);
    out = runChecked(
      "docker",
      [
        "run",
        "--pull=never",
        "--rm",
        "-i",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp",
        dockerImage,
        "sh",
        "-ec",
        'cd /tmp; tar xf -; exec "$@"',
        "sh",
        ...gccCmd,
      ],
      { cwd: root, input: tar },
    );
  } else {
    out = runChecked(gccCmd[0], gccCmd.slice(1), { cwd: root });
  }
  writeFileSync(asmPath, out);
  runChecked(join(bindir, "h8300-elf-as"), ["-o", objPath, asmPath]);
}

export function resolveBinutils(): string {
  const proc = spawnSync("mise", ["where", "http:h8300-elf@2.47"], { encoding: "utf8" });
  if (proc.status === 0 && proc.stdout.trim()) {
    return join(proc.stdout.trim(), "bin");
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (dir && existsSync(join(dir, "h8300-elf-as"))) {
      return dir;
    }
  }
  throw new Error("could not locate h8300-elf binutils (install via `mise where http:h8300-elf@2.47`)");
}

/** Link one patch target into AppliedRegion blobs (places, hooks, ptrs, edits). */
export function linkStackTarget(
  target: StackTarget,
  patchId: string,
  root: string,
  bindir: string | null | undefined,
  gccImage: string | null | undefined,
  work: string,
): AppliedRegion[] {
  const applied: AppliedRegion[] = [];
  if (target.places.length > 0) {
    if (!bindir) {
      throw new Error(`${patchId}: bindir is required to link placed sources`);
    }
    mkdirSync(work, { recursive: true });
    const subwork = join(work, "pb");
    mkdirSync(subwork, { recursive: true });
    const tool = (name: string) => join(bindir, `h8300-elf-${name}`);
    const assemble = (source: string, obj: string) => {
      runChecked(tool("as"), ["-mach=h8300sx", "-o", obj, source], { cwd: root });
    };

    const placeObjs: string[][] = [];
    for (let i = 0; i < target.places.length; i++) {
      const place = target.places[i];
      const objs: string[] = [];
      for (let j = 0; j < place.sources.length; j++) {
        const source = place.sources[j];
        const obj = join(subwork, `place${i}_${j}.o`);
        if (source.endsWith(".c")) {
          compileCSource(source, obj, bindir, gccImage, root, place.headers);
        } else {
          assemble(join(root, source), obj);
        }
        const headers = runChecked(tool("objdump"), ["-hw", obj]).toString("utf8");
        checkRomSections(source, headers);
        const defined = runChecked(tool("nm"), ["-P", "--defined-only", obj]).toString("utf8");
        for (const line of defined.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const [name, kind] = trimmed.split(/\s+/);
          if (kind === "C") {
            throw new Error(`${source}: common symbol ${name} requires RAM`);
          }
          if (Object.hasOwn(target.symbols, name)) {
            throw new Error(`${source}: ${name} also defined as a stock symbol`);
          }
        }
        objs.push(basename(obj));
      }
      placeObjs.push(objs);
    }

    const hookObjs: string[] = [];
    for (let i = 0; i < target.hooks.length; i++) {
      const hook = target.hooks[i];
      const src = join(subwork, `hook${i}.s`);
      const obj = join(subwork, `hook${i}.o`);
      writeFileSync(src, `.h8300sx\n.text\n\t${hook.insn} @${hook.symbol}:24\n`, "ascii");
      assemble(src, obj);
      hookObjs.push(basename(obj));
    }

    writeFileSync(join(subwork, "patch.x"), linkerScript(target, placeObjs, hookObjs), "ascii");
    runChecked(
      tool("ld"),
      [
        "-m",
        "h8300sxelf",
        "--no-relax",
        "--no-demangle",
        "-T",
        "patch.x",
        "-Map",
        "linked.map",
        "-o",
        "linked.elf",
        ...placeObjs.flat(),
        ...hookObjs,
      ],
      { cwd: subwork },
    );

    const extract = (section: string): Buffer => {
      const raw = join(subwork, `${section.slice(1)}.bin`);
      runChecked(tool("objcopy"), ["-j", section, "-O", "binary", "linked.elf", raw], {
        cwd: subwork,
      });
      return readFileSync(raw);
    };

    const placeRegions: AppliedRegion[] = [];
    for (let i = 0; i < target.places.length; i++) {
      const place = target.places[i];
      const data = extract(`.place${i}`);
      if (place.size !== null && data.length !== place.size) {
        throw new Error(
          `place 0x${place.address.toString(16)}: expected ${place.size} bytes, got ${data.length}`,
        );
      }
      const erased = place.over === "erased";
      const reg: AppliedRegion = {
        patch: patchId,
        kind: "place",
        address: place.address,
        data,
        erased,
        expect: erased ? Buffer.alloc(data.length, 0xff) : null,
      };
      placeRegions.push(reg);
      applied.push(reg);
    }

    let listing: string | null = null;
    if (target.hooks.length > 0 || target.ptrs.length > 0) {
      listing = runChecked(tool("objdump"), ["-t", join(subwork, "linked.elf")]).toString("utf8");
      checkHookSymbols(
        [...target.hooks.map((h) => h.symbol), ...target.ptrs.map((pt) => pt.symbol)],
        placeRegions,
        listing,
      );
    }

    for (let i = 0; i < target.hooks.length; i++) {
      const hook = target.hooks[i];
      const data = extract(`.hook${i}`);
      if (data.length !== HOOK_SIZE) {
        throw new Error(
          `hook 0x${hook.address.toString(16)}: expected ${HOOK_SIZE} bytes, got ${data.length}`,
        );
      }
      applied.push({
        patch: patchId,
        kind: "hook",
        address: hook.address,
        data,
        erased: false,
        expect: hook.expect,
      });
    }

    if (target.ptrs.length > 0 && listing !== null) {
      const symAddrs = symbolAddresses(listing);
      for (const pt of target.ptrs) {
        const addr = symAddrs[pt.symbol];
        const data = Buffer.alloc(4);
        data.writeUInt32BE(addr >>> 0, 0);
        applied.push({
          patch: patchId,
          kind: "ptr",
          address: pt.address,
          data,
          erased: pt.erased,
          expect: pt.expect,
        });
      }
    }
  }

  for (const edit of target.edits) {
    applied.push({
      patch: patchId,
      kind: "bytes",
      address: edit.address,
      data: edit.data,
      erased: false,
      expect: edit.expect,
    });
  }
  return applied;
}

/** Apply non-overlapping regions onto baseImage, checking expect/erased & bounds. */
export function applyRegions(
  board: string,
  baseImage: Uint8Array,
  regions: readonly AppliedRegion[],
): Uint8Array {
  const limit = baseImage.length;
  const out = Buffer.from(baseImage);
  const claimed: Array<[number, number, AppliedRegion]> = [];
  const sorted = [...regions].sort((a, b) =>
    a.address !== b.address ? a.address - b.address : a.data.length - b.data.length,
  );
  for (const r of sorted) {
    const end = r.address + r.data.length;
    if (r.address < 0 || end > limit) {
      throw new Error(
        `${board}: ${r.patch} ${r.kind} at 0x${r.address.toString(16)} exceeds image size 0x${limit.toString(16)}`,
      );
    }
    if (claimed.length > 0 && r.address < claimed[claimed.length - 1][1]) {
      const prev = claimed[claimed.length - 1][2];
      throw new Error(
        `${board}: flash overlap at 0x${r.address.toString(16)} between ${prev.patch} (${prev.kind}) and ${r.patch} (${r.kind})`,
      );
    }
    const baseSlice = baseImage.subarray(r.address, end);
    if (r.expect !== null && Buffer.compare(baseSlice, r.expect) !== 0) {
      throw new Error(
        `${board}: ${r.patch} ${r.kind} at 0x${r.address.toString(16)} base bytes do not match expect`,
      );
    }
    if (r.erased && baseSlice.some((b) => b !== 0xff)) {
      throw new Error(
        `${board}: ${r.patch} ${r.kind} at 0x${r.address.toString(16)} is not erased (0xff)`,
      );
    }
    out.set(r.data, r.address);
    claimed.push([r.address, end, r]);
  }
  return out;
}

/** Parse, validate, link, and apply a multi-patch stack onto base board images. */
export function composeStack(
  specPaths: readonly string[],
  images: Readonly<Record<string, Uint8Array>>,
  options: {
    bindir?: string | null;
    gccImage?: string | null;
    profile?: StockProfileLike | string | null;
  } = {},
): StackResult {
  const specs = specPaths.map((p) => readStackSpec(p, { profile: options.profile }));
  validateStackMetadata(specs);

  const neededBoards = new Set<string>();
  for (const s of specs) {
    for (const b of Object.keys(s.targets)) neededBoards.add(b);
  }
  for (const board of [...neededBoards].sort()) {
    if (!Object.hasOwn(images, board)) {
      throw new Error(`missing decoded base image for board ${JSON.stringify(board)}`);
    }
    const img = images[board];
    const sha = createHash("sha256").update(img).digest("hex");
    for (const spec of specs) {
      const t = spec.targets[board];
      if (t && (img.length !== t.baseSize || sha !== t.baseSha256)) {
        throw new Error(`${board}: base image does not match ${spec.id} release expectations`);
      }
    }
  }

  const regionsByBoard: Record<string, AppliedRegion[]> = {};
  for (const b of Object.keys(images)) regionsByBoard[b] = [];

  const tmp = mkdtempSync(join(tmpdir(), "ft891-patchstack-"));
  try {
    specs.forEach((spec, i) => {
      for (const [board, target] of Object.entries(spec.targets)) {
        const linked = linkStackTarget(
          target,
          spec.id,
          spec.root,
          options.bindir,
          options.gccImage,
          join(tmp, `${i}_${spec.id}_${board}`),
        );
        regionsByBoard[board].push(...linked);
      }
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  const patched: Record<string, Uint8Array> = {};
  const frozenRegions: Record<string, readonly AppliedRegion[]> = {};
  for (const [board, baseImg] of Object.entries(images)) {
    const regs = [...regionsByBoard[board]].sort((a, b) => a.address - b.address);
    patched[board] = applyRegions(board, baseImg, regs);
    frozenRegions[board] = regs;
  }

  return { images: patched, regions: frozenRegions, specs };
}

/** Write 4-byte H8SX `jmp @target:24` stubs at unpatched boundary addresses. */
export function injectStubs(
  image: Uint8Array,
  stubs: Readonly<Record<number, number>> | ReadonlyMap<number, number>,
  protectedRegions: readonly AppliedRegion[],
): Uint8Array {
  const buf = Buffer.from(image);
  const protectedSpans = protectedRegions.map(
    (r): [number, number, AppliedRegion] => [r.address, r.address + r.data.length, r],
  );
  const entries: Array<[number, number]> =
    stubs instanceof Map
      ? [...stubs.entries()]
      : Object.entries(stubs).map(([k, v]) => [Number(k), v]);

  for (const [addr, target] of entries) {
    if (addr % 2 !== 0 || target % 2 !== 0 || target < 0 || target > 0xffffff) {
      throw new Error(`invalid stub mapping 0x${addr.toString(16)} -> 0x${target.toString(16)}`);
    }
    const end = addr + 4;
    for (const [pStart, pEnd, r] of protectedSpans) {
      if (addr < pEnd && pStart < end) {
        throw new Error(
          `stub at 0x${addr.toString(16)} collides with patch ${r.patch} (${r.kind} at 0x${pStart.toString(16)})`,
        );
      }
    }
    buf[addr] = 0x5a;
    buf[addr + 1] = (target >>> 16) & 0xff;
    buf[addr + 2] = (target >>> 8) & 0xff;
    buf[addr + 3] = target & 0xff;
  }
  return buf;
}

function assembleAndRunPatched(options: {
  simBin: string;
  bindir: string;
  patchedImage: Uint8Array;
  protectedRegions: readonly AppliedRegion[];
  runnerS: string;
  stubMap: Readonly<Record<number, string>>;
  expectedMarker: Buffer;
  expectedBytes: number;
  asDefs?: Readonly<Record<string, number>>;
  imageBase?: number;
  fixtureBase?: number;
  dataBase?: number;
}): Buffer {
  const {
    simBin,
    bindir,
    patchedImage,
    protectedRegions,
    runnerS,
    stubMap,
    expectedMarker,
    expectedBytes,
    asDefs = {},
    imageBase = 0x000000,
    fixtureBase = 0x060000,
    dataBase = 0x068000,
  } = options;

  const wd = mkdtempSync(join(tmpdir(), "ft891-patchsim-"));
  try {
    const imgFile = join(wd, "image.local");
    writeFileSync(imgFile, patchedImage);
    const imgS = join(wd, "image.s");
    writeFileSync(imgS, '    .h8300sx\n    .section .image,"ax"\n    .incbin "image.local"\n');
    const ldX = join(wd, "sim.x");
    writeFileSync(
      ldX,
      `OUTPUT_FORMAT("elf32-h8300")\n` +
        `OUTPUT_ARCH(h8300sx)\n` +
        `ENTRY(_start)\n` +
        `SECTIONS {\n` +
        `  .image 0x${imageBase.toString(16)} : { *(.image) }\n` +
        `  .fixture 0x${fixtureBase.toString(16)} : { *(.fixture .text .text.* .rodata .rodata.*) }\n` +
        `  .fixture.data 0x${dataBase.toString(16)} : { *(.fixture.data .data .bss) }\n` +
        `  /DISCARD/ : { *(.comment .note.GNU-stack) }\n` +
        `}\n`,
    );
    const asBin = join(bindir, "h8300-elf-as");
    const ldBin = join(bindir, "h8300-elf-ld");
    const objdumpBin = join(bindir, "h8300-elf-objdump");

    const runnerO = join(wd, "runner.o");
    const asArgs = ["-I", wd];
    for (const [k, v] of Object.entries(asDefs)) {
      asArgs.push("--defsym", `${k}=${Math.trunc(v)}`);
    }
    asArgs.push(runnerS, "-o", runnerO);
    runChecked(asBin, asArgs);

    const buildElf = (): string => {
      const imgO = join(wd, "image.o");
      runChecked(asBin, ["-I", wd, imgS, "-o", imgO]);
      const elf = join(wd, "sim.elf");
      runChecked(ldBin, ["-m", "h8300sxelf", "-T", ldX, imgO, runnerO, "-o", elf]);
      return elf;
    };

    let elf = buildElf();
    const stubEntries = Object.entries(stubMap);
    if (stubEntries.length > 0) {
      const syms = symbolAddresses(runChecked(objdumpBin, ["-t", elf]).toString("utf8"));
      const resolved = new Map<number, number>();
      for (const [addrStr, symName] of stubEntries) {
        if (!Object.hasOwn(syms, symName)) {
          throw new Error(`runner missing stub symbol ${JSON.stringify(symName)}`);
        }
        resolved.set(Number(addrStr), syms[symName]);
      }
      writeFileSync(imgFile, injectStubs(patchedImage, resolved, protectedRegions));
      elf = buildElf();
    }

    const res = spawnSync(simBin, ["--h8300sx", elf], { maxBuffer: 16 * 1024 * 1024 });
    if (res.error) throw res.error;
    const stdout = res.stdout ?? Buffer.alloc(0);
    const stderr = res.stderr ?? Buffer.alloc(0);
    if (res.status !== 37) {
      throw new Error(
        `simulator exited with ${res.status}, expected 37\nstdout=${stdout.toString("latin1")}\nstderr=${stderr.toString("utf8")}`,
      );
    }
    if (
      stdout.length < expectedMarker.length ||
      Buffer.compare(stdout.subarray(stdout.length - expectedMarker.length), expectedMarker) !== 0
    ) {
      throw new Error(
        `simulator missing marker ${expectedMarker.toString("ascii")}: got ${stdout.toString("hex")}`,
      );
    }
    const body = stdout.subarray(0, stdout.length - expectedMarker.length);
    if (body.length !== expectedBytes) {
      throw new Error(`expected ${expectedBytes} result bytes, got ${body.length}`);
    }
    return Buffer.from(body);
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

const SYNTH_BASE_S = `\
    .h8300sx
    .text
    .global _stock_dispatch
    .global _stock_fallback
    .global _stock_tail_entry
    .global _stock_tail_callee
    .global _stock_flush_entry
    .global _stock_watchdog
_stock_dispatch:
    /* Hook site at 0x000010 (4 bytes): jmp @_stock_fallback:24 */
    .org 0x0010
    jmp     @_stock_fallback:24
    .org 0x0020
_stock_fallback:
    mov.b   #0x11, r0l
    mov.b   r0l, @0xff2000:32
    rts
    .org 0x0040
_stock_tail_entry:
    jsr     @_stock_tail_callee:24
    mov.b   #0x22, r0l
    mov.b   r0l, @0xff2002:32
    rts
    .org 0x0060
_stock_tail_callee:
    mov.b   #0x33, r0l
    mov.b   r0l, @0xff2001:32
    rts
    .org 0x0080
_stock_flush_entry:
    /* Hook site at 0x000080 (4 bytes): jsr @_stock_watchdog:24 (mirrors PANEL 0x5a72) */
    jsr     @_stock_watchdog:24
    mov.b   #0x44, r0l
    mov.b   r0l, @0xff2005:32
    rts
    .org 0x00a0
_stock_watchdog:
    mov.b   #0x66, r0l
    mov.b   r0l, @0xff2006:32
    rts
`;

const SYNTH_BUS_S = `\
    .h8300sx
    .text
    .global _bus_dispatch
_bus_dispatch:
    xor.l   er0, er0
    mov.b   @0xff2010:32, r0l
    shll.l  #2, er0
    add.l   #bus_table, er0
    mov.l   @er0, er1
    cmp.l   #0xffffffff, er1
    beq     .fallback
    jmp     @er1
.fallback:
    jmp     @stock_fallback:24
`;

const SYNTH_CONSUMER_S = `\
    .h8300sx
    .text
    .global _consumer_handler
_consumer_handler:
    mov.b   #0x77, r0l
    mov.b   r0l, @0xff2000:32
    rts
`;

const SYNTH_TAIL_S = `\
    .h8300sx
    .text
    .global _tail_hook
_tail_hook:
    jsr     @stock_tail_callee:24
    mov.b   #0x99, r0l
    mov.b   r0l, @0xff2003:32
    rts
`;

const SYNTH_JSON_OVERLAY_S = `\
    .h8300sx
    .text
    .global _json_overlay_entry
_json_overlay_entry:
    mov.b   #0x55, r0l
    mov.b   r0l, @0xff2004:32
    jsr     @0x0000a0:24
    jmp     @0x000084:24
`;

const SYNTH_RUNNER_S = `\
    .h8300sx
    .section .fixture,"ax"
    .global _start
_start:
    mov.l   #0x80000, er7
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    /* 1. Unregistered key=0 -> bus sees 0xFFFFFFFF -> stock_fallback writes 0x11 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2000:32
    mov.b   r0l, @0xff2010:32
    jsr     @0x000010:24
    mov.b   @0xff2000:32, r0l
    mov.b   r0l, @(out_buf + 0)

    /* 2. Registered key=2 -> bus loads ptr[2] at 0x40008 -> consumer writes 0x77 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2000:32
    mov.b   #2, r0l
    mov.b   r0l, @0xff2010:32
    jsr     @0x000010:24
    mov.b   @0xff2000:32, r0l
    mov.b   r0l, @(out_buf + 1)

    /* 3. Tail jsr hook at 0x000040 -> calls stock_tail_callee (0x33), sets 0x99, then stock sets 0x22 */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2001:32
    mov.b   r0l, @0xff2002:32
    mov.b   r0l, @0xff2003:32
    jsr     @0x000040:24
    mov.b   @0xff2001:32, r0l
    mov.b   r0l, @(out_buf + 2)
    mov.b   @0xff2002:32, r0l
    mov.b   r0l, @(out_buf + 3)
    mov.b   @0xff2003:32, r0l
    mov.b   r0l, @(out_buf + 4)

    /* 4. Prebuilt .patch.json hook at 0x000080 -> overlay (0x55), watchdog (0x66), cont (0x44) */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2004:32
    mov.b   r0l, @0xff2005:32
    mov.b   r0l, @0xff2006:32
    jsr     @0x000080:24
    mov.b   @0xff2004:32, r0l
    mov.b   r0l, @(out_buf + 5)
    mov.b   @0xff2005:32, r0l
    mov.b   r0l, @(out_buf + 6)
    mov.b   @0xff2006:32, r0l
    mov.b   r0l, @(out_buf + 7)

    /* Verify ER5, ER6, ER7 preserved across all 4 calls. */
    mov.b   #1, r0l
    cmp.l   #0x55667788, er5
    bne     .bad_regs
    cmp.l   #0x99aabbcc, er6
    bne     .bad_regs
    mov.l   @saved_sp, er1
    cmp.l   er1, er7
    beq     .ok_regs
.bad_regs:
    xor.b   r0l, r0l
.ok_regs:
    mov.b   r0l, @(out_buf + 8)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #9, er2
    jsr     @0xc7:24

    mov.l   #1, er0
    mov.l   #done_marker, er1
    mov.l   #11, er2
    jsr     @0xc7:24

    mov.b   #37, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

    .section .fixture.data,"aw"
    .balign 4
saved_sp:    .long 0
out_buf:     .space 12
done_marker: .ascii "PSIMSDONE!\\n"
`;

/** Build a synthetic H8SX image + 4 stacked patches and verify end-to-end execution. */
export function runSyntheticSim(simBin: string, options: { bindir?: string } = {}): number {
  const bindir = options.bindir ?? resolveBinutils();
  const wd = mkdtempSync(join(tmpdir(), "ft891-patchsim-synth-"));
  try {
    const baseS = join(wd, "base.s");
    const baseO = join(wd, "base.o");
    const baseElf = join(wd, "base.elf");
    const baseBin = join(wd, "base.bin");
    const baseX = join(wd, "base.x");
    writeFileSync(baseS, SYNTH_BASE_S);
    runChecked(join(bindir, "h8300-elf-as"), ["-mach=h8300sx", "-o", baseO, baseS]);
    writeFileSync(
      baseX,
      'OUTPUT_FORMAT("elf32-h8300")\nOUTPUT_ARCH(h8300sx)\nSECTIONS { .text 0x000000 : { *(.text) } /DISCARD/ : { *(.comment) } }\n',
    );
    runChecked(join(bindir, "h8300-elf-ld"), ["-m", "h8300sxelf", "-T", baseX, "-o", baseElf, baseO]);
    runChecked(join(bindir, "h8300-elf-objcopy"), ["-O", "binary", baseElf, baseBin]);

    const raw = Buffer.alloc(0x41000, 0xff);
    const code = readFileSync(baseBin);
    code.copy(raw, 0);
    const baseSha = createHash("sha256").update(raw).digest("hex");
    const profile: StockProfileLike = {
      component: [
        {
          board: "MAIN",
          version: "01-10",
          name: "synth-main.SFL",
          decoded_bytes: raw.length,
          decoded_sha256: baseSha,
        },
      ],
    };

    const busDir = join(wd, "bus");
    mkdirSync(busDir);
    writeFileSync(join(busDir, "bus.s"), SYNTH_BUS_S);
    writeFileSync(
      join(busDir, "patch.toml"),
      'name = "Synthetic Bus"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.place]]\naddress = 0x40100\nsources = ["bus.s"]\nover = "erased"\n' +
        '[[target.main.hook]]\naddress = 0x000010\ninsn = "jmp"\nsymbol = "_bus_dispatch"\n' +
        "[target.main.symbols]\nbus_table = 0x40000\nstock_fallback = 0x000020\n",
    );

    const consDir = join(wd, "consumer");
    mkdirSync(consDir);
    writeFileSync(join(consDir, "consumer.s"), SYNTH_CONSUMER_S);
    writeFileSync(
      join(consDir, "patch.toml"),
      'name = "Synthetic Consumer"\nversion = "0.1"\nnote = "Test"\n' +
        'requires = ["bus"]\n' +
        "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9002\n" +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.place]]\naddress = 0x40200\nsources = ["consumer.s"]\nover = "erased"\n' +
        '[[target.main.ptr]]\naddress = 0x40008\nsymbol = "_consumer_handler"\nover = "erased"\n',
    );

    const tailDir = join(wd, "tail");
    mkdirSync(tailDir);
    writeFileSync(join(tailDir, "tail.s"), SYNTH_TAIL_S);
    writeFileSync(
      join(tailDir, "patch.toml"),
      'name = "Synthetic Tail"\nversion = "0.1"\nnote = "Test"\n' +
        "[[allocations.main_ram]]\nstart = 0xff9002\nend = 0xff9004\n" +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.place]]\naddress = 0x40300\nsources = ["tail.s"]\nover = "erased"\n' +
        '[[target.main.hook]]\naddress = 0x000040\ninsn = "jsr"\nsymbol = "_tail_hook"\n' +
        "[target.main.symbols]\nstock_tail_callee = 0x000060\n",
    );

    const ovS = join(wd, "overlay.s");
    const ovO = join(wd, "overlay.o");
    const ovElf = join(wd, "overlay.elf");
    const ovBin = join(wd, "overlay.bin");
    const ovX = join(wd, "overlay.x");
    writeFileSync(ovS, SYNTH_JSON_OVERLAY_S);
    runChecked(join(bindir, "h8300-elf-as"), ["-mach=h8300sx", "-o", ovO, ovS]);
    writeFileSync(
      ovX,
      'OUTPUT_FORMAT("elf32-h8300")\nOUTPUT_ARCH(h8300sx)\nSECTIONS { .text 0x040400 : { *(.text) } /DISCARD/ : { *(.comment) } }\n',
    );
    runChecked(join(bindir, "h8300-elf-ld"), ["-m", "h8300sxelf", "-T", ovX, "-o", ovElf, ovO]);
    runChecked(join(bindir, "h8300-elf-objcopy"), ["-O", "binary", ovElf, ovBin]);
    const ovBytes = readFileSync(ovBin);
    const jsonPatch = join(wd, "synth_overlay.patch.json");
    writeFileSync(
      jsonPatch,
      JSON.stringify({
        name: "Synthetic JSON Overlay",
        version: "1.0",
        note: "Test 891flash-format JSON coexistence",
        targets: {
          main: {
            base_name: "synth-main.bin",
            base_size: raw.length,
            base_sha256: baseSha,
            regions: [
              {
                offset: "0x80",
                expect: raw.subarray(0x80, 0x84).toString("hex"),
                hex: Buffer.from([0x5a, 0x04, 0x04, 0x00]).toString("hex"),
              },
              {
                offset: "0x40400",
                expect: "ff".repeat(ovBytes.length),
                hex: ovBytes.toString("hex"),
              },
            ],
          },
        },
      }),
    );

    const result = composeStack([busDir, consDir, tailDir, jsonPatch], { main: raw }, { bindir, profile });
    const runnerS = join(wd, "runner.s");
    writeFileSync(runnerS, SYNTH_RUNNER_S);
    const body = assembleAndRunPatched({
      simBin,
      bindir,
      patchedImage: result.images.main,
      protectedRegions: result.regions.main,
      runnerS,
      stubMap: {},
      expectedMarker: SYNTH_MARKER,
      expectedBytes: 9,
    });
    const expected = Buffer.from([0x11, 0x77, 0x33, 0x22, 0x99, 0x55, 0x44, 0x66, 0x01]);
    if (Buffer.compare(body, expected) !== 0) {
      throw new Error(
        `synthetic patched-stack mismatch: expected ${expected.toString("hex")}, got ${body.toString("hex")}`,
      );
    }
    return 4;
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export const MAIN_BOUNDARY_STUBS: Readonly<Record<number, string>> = {
  0x002736: "_stub_fram_16e",
  0x002744: "_stub_fram_170",
  0x00379c: "_stub_fram_read_block",
  0x00387c: "_stub_fram_write_block",
  0x004e38: "_stub_menu_save_if_dirty",
  0x00570c: "_stub_func_press",
  0x0057be: "_stub_func_release",
  0x00a182: "_stub_txw_clear",
  0x00a5e6: "_stub_cw_spot_stop",
  0x00b8ce: "_stub_multi_enc_read",
  0x00bd20: "_stub_multi_adjust",
  0x00be0a: "_stub_clear_temp_toast",
  0x00d014: "_stub_key_debounce",
  0x00d0bc: "_stub_key_edge_scan",
  0x00d23c: "_stub_key_press",
  0x00d2c8: "_stub_key_short_rel",
  0x00d354: "_stub_key_long_hold",
  0x00d3e0: "_stub_key_repeat",
  0x00d46c: "_stub_key_multi",
  0x00d4f8: "_stub_key_final_rel",
  0x00fe20: "_stub_menu_edit_step",
  0x0129fe: "_stub_menu_item_fmt",
  0x01e566: "_stub_atas_stop",
  0x01e7f4: "_stub_beep_click",
  0x01e83a: "_stub_beep_confirm",
  0x0225a2: "_stub_stage_operating_frame",
  0x0230fe: "_stub_fmt_func_label",
  0x0234c8: "_stub_build_toast",
  0x0242b0: "_stub_fmt_242b0",
  0x024328: "_stub_fmt_status_badge",
  0x02ac44: "_stub_cw_beacon_stop",
  0x02afd8: "_stub_apo_reset",
  0x02b360: "_stub_meter_vdd",
};

export const PANEL_BOUNDARY_STUBS: Readonly<Record<number, string>> = {
  0x0024e4: "_stub_draw_24e4",
  0x0027b0: "_stub_draw_27b0",
  0x0034c6: "_stub_draw_overlays",
  0x004820: "_stub_draw_4820",
  0x0049c8: "_stub_draw_49c8",
  0x004a0e: "_stub_draw_4a0e",
  0x004aa4: "_stub_draw_4aa4",
  0x004b9c: "_stub_draw_4b9c",
  0x004d84: "_stub_draw_4d84",
  0x004df6: "_stub_draw_4df6",
  0x004e18: "_stub_draw_sub",
  0x004ee2: "_stub_draw_meter",
  0x005a76: "_stub_lcd_flush_cont",
  0x005b88: "_stub_lcd_clear",
  0x0083c6: "_stub_watchdog",
};

function touchesAddress(regions: readonly AppliedRegion[], addr: number): boolean {
  return regions.some((r) => addr >= r.address && addr < r.address + r.data.length);
}

export interface StockPatchSummary {
  patches: string[];
  main_regions: number;
  main_sp_ok: number;
  main_unhooked_press: number;
  main_f_hold_ext: [number, number, number];
  main_f_rel_cancel: [number, number];
  main_f_2s_long_hold: number;
  main_fav_recalled: [number, number];
  main_skp_pages: [number[], number[]];
  main_idle_multi: [number, number, number, number];
  main_rx_aux168: number;
  main_rx_aux169: number;
  main_tx_aux168: number;
  main_tx_aux169: number;
  main_volt180: number;
  main_volt181: number;
  main_tail_badges: number;
  panel_regions?: number;
  panel_sp_ok?: number;
  panel_rx_seq?: number[];
  panel_tx_seq?: number[];
  panel_rx_page0_volt_nz?: number;
  panel_tx_page0_volt_nz?: number;
  panel_tx_page4_nonzero?: number;
}

/** Compose real patches onto decoded stock MAIN (+ optional PANEL) and simulate in H8SX. */
export function runStockPatchSim(
  simBin: string,
  options: {
    mainBin: string;
    panelBin?: string | null;
    patchDirs: readonly string[];
    gccImage?: string | null;
    bindir?: string | null;
  },
): StockPatchSummary {
  const bindir = options.bindir ?? resolveBinutils();
  const images: Record<string, Uint8Array> = { main: readStockMain(options.mainBin) };
  if (options.panelBin) {
    images.panel = readStockDecoded(options.panelBin, "PANEL");
  }

  const result = composeStack(options.patchDirs, images, {
    bindir,
    gccImage: options.gccImage,
  });
  const hasPanelVolt =
    result.regions.panel !== undefined && touchesAddress(result.regions.panel, 0x005a72);
  const hasPanelDtm =
    result.regions.panel !== undefined && touchesAddress(result.regions.panel, 0x0024c6);

  const mainBody = assembleAndRunPatched({
    simBin,
    bindir,
    patchedImage: result.images.main,
    protectedRegions: result.regions.main,
    runnerS: join(FIXTURE_DIR, "main_runner.s"),
    stubMap: MAIN_BOUNDARY_STUBS,
    expectedMarker: MAIN_MARKER,
    expectedBytes: 40,
  });

  const spOk = mainBody[0];
  const unhookedPress = mainBody[1];
  const fHoldExtFlag = mainBody[2];
  const fHoldExtTimer = mainBody[3];
  const fHoldExtStockLh = mainBody[4];
  const fRelCancelFlag = mainBody[5];
  const fRelCancelStockSr = mainBody[6];
  const f2sStockLh = mainBody[7];
  const favRecalledMenu = mainBody[18];
  const favRecalledMode = mainBody[19];
  const skpPage1 = [...mainBody.subarray(20, 23)];
  const skpPage0Restored = [...mainBody.subarray(23, 26)];
  const idleMultiD1Adj = mainBody[26];
  const idleMultiD2Edit = mainBody[27];
  const idleMultiD2Fmt = mainBody[28];
  const idleMultiD2Suppress = mainBody[29];
  const rxAux168 = mainBody[30];
  const rxAux169 = mainBody[31];
  const txAux168 = mainBody[32];
  const txAux169 = mainBody[33];
  const volt180 = mainBody[34];
  const volt181 = mainBody[35];
  const mainStageOpCalls = mainBody[36];
  const mainTailBadges = mainBody[37];

  if (spOk !== 1) {
    throw new Error(`patched MAIN corrupted stack pointer (ER7): ${mainBody.toString("hex")}`);
  }
  if (unhookedPress !== 1) {
    throw new Error(`patched MAIN failed unhooked key press pass-through: ${mainBody.toString("hex")}`);
  }
  if (mainStageOpCalls !== 1) {
    throw new Error(
      `patched MAIN 0x022280 hook failed to invoke panel_stage_operating_frame: ${mainBody.toString("hex")}`,
    );
  }

  const summary: StockPatchSummary = {
    patches: result.specs.map((s) => s.id),
    main_regions: result.regions.main.length,
    main_sp_ok: spOk,
    main_unhooked_press: unhookedPress,
    main_f_hold_ext: [fHoldExtFlag, fHoldExtTimer, fHoldExtStockLh],
    main_f_rel_cancel: [fRelCancelFlag, fRelCancelStockSr],
    main_f_2s_long_hold: f2sStockLh,
    main_fav_recalled: [favRecalledMenu, favRecalledMode],
    main_skp_pages: [skpPage1, skpPage0Restored],
    main_idle_multi: [idleMultiD1Adj, idleMultiD2Edit, idleMultiD2Fmt, idleMultiD2Suppress],
    main_rx_aux168: rxAux168,
    main_rx_aux169: rxAux169,
    main_tx_aux168: txAux168,
    main_tx_aux169: txAux169,
    main_volt180: volt180,
    main_volt181: volt181,
    main_tail_badges: mainTailBadges,
  };

  if (result.images.panel && result.regions.panel.length > 0) {
    const panelBody = assembleAndRunPatched({
      simBin,
      bindir,
      patchedImage: result.images.panel,
      protectedRegions: result.regions.panel,
      runnerS: join(FIXTURE_DIR, "panel_runner.s"),
      stubMap: PANEL_BOUNDARY_STUBS,
      expectedMarker: PANEL_MARKER,
      expectedBytes: 24,
      asDefs: {
        CFG_RX_AUX168: rxAux168,
        CFG_RX_AUX169: rxAux169,
        CFG_TX_AUX168: txAux168,
        CFG_TX_AUX169: txAux169,
        CFG_VOLT180: volt180,
        CFG_VOLT181: volt181,
      },
    });
    const pSpOk = panelBody[0];
    const rxSeq = [...panelBody.subarray(2, 2 + panelBody[1])];
    const txSeq = [...panelBody.subarray(7, 7 + panelBody[6])];
    const rxP0VoltNz = panelBody[11];
    const rxP0OtherNz = panelBody[12];
    const rxP4Nz = panelBody[13];
    const txP0VoltNz = panelBody[14];
    const txP0OtherNz = panelBody[15];
    const txP4Nz = panelBody[16];
    const nonopP0VoltNz = panelBody[17];
    const nonopWdOk = panelBody[18];

    if (pSpOk !== 1) {
      throw new Error(`patched PANEL corrupted stack pointer (ER7): ${panelBody.toString("hex")}`);
    }
    if (rxSeq.join(",") !== "1,2,3,4") {
      throw new Error(
        `patched PANEL RX order must be [sub(1), overlays(2), watchdog(3), flush(4)], got [${rxSeq.join(", ")}]`,
      );
    }
    const expectedTxSeq = hasPanelDtm ? [2, 3, 4] : [1, 2, 3, 4];
    if (txSeq.join(",") !== expectedTxSeq.join(",")) {
      throw new Error(
        `patched PANEL TX order mismatch: expected [${expectedTxSeq.join(", ")}], got [${txSeq.join(", ")}]`,
      );
    }
    if (rxP0OtherNz !== 0 || txP0OtherNz !== 0) {
      throw new Error(
        `patched PANEL spilled into Page 0 [0..140): rx=${rxP0OtherNz} tx=${txP0OtherNz}`,
      );
    }
    if (nonopWdOk !== 1 || nonopP0VoltNz !== 0) {
      throw new Error(
        `patched PANEL non-operating flush guard failed: wd_ok=${nonopWdOk} volt_nz=${nonopP0VoltNz}`,
      );
    }
    if (hasPanelDtm && (rxP4Nz !== 0 || txP4Nz === 0)) {
      throw new Error(`dual-tx-meter PANEL Page 4 mismatch: rx=${rxP4Nz} tx=${txP4Nz}`);
    }
    if (hasPanelVolt && (rxP0VoltNz === 0 || txP0VoltNz === 0)) {
      throw new Error(
        `voltmeter PANEL Page 0 [140..160) empty: rx=${rxP0VoltNz} tx=${txP0VoltNz}`,
      );
    }

    summary.panel_regions = result.regions.panel.length;
    summary.panel_sp_ok = pSpOk;
    summary.panel_rx_seq = rxSeq;
    summary.panel_tx_seq = txSeq;
    summary.panel_rx_page0_volt_nz = rxP0VoltNz;
    summary.panel_tx_page0_volt_nz = txP0VoltNz;
    summary.panel_tx_page4_nonzero = txP4Nz;
  }

  return summary;
}

function fmtHex2(n: number): string {
  return `0x${n.toString(16).padStart(2, "0")}`;
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let sim: string | null = null;
  let synthetic = false;
  let mainPath: string | null = null;
  let panelPath: string | null = null;
  let gccImage: string | null = null;
  let composeOutDir: string | null = null;
  let profilePath: string | null = null;
  let profileJsonPath: string | null = null;
  let bindir: string | null = null;
  const patches: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      return argv[++i];
    };
    if (arg === "--sim") sim = next();
    else if (arg === "--synthetic") synthetic = true;
    else if (arg === "--main") mainPath = next();
    else if (arg === "--panel") panelPath = next();
    else if (arg === "--patch") patches.push(next());
    else if (arg === "--gcc-image") gccImage = next();
    else if (arg === "--compose-out") composeOutDir = next();
    else if (arg === "--profile") profilePath = next();
    else if (arg === "--profile-json") profileJsonPath = next();
    else if (arg === "--bindir") bindir = next();
    else if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: node tools/patchsim.ts [--sim PATH] [--synthetic] [--main PATH] [--panel PATH] [--patch PATH]... [--gcc-image IMG]",
      );
      return 0;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  // Bridge mode for legacy Python callers (e.g. ft891study.radiosim.load_radio_images).
  if (composeOutDir) {
    if (!mainPath || !panelPath) {
      throw new Error("--compose-out requires --main and --panel");
    }
    let profile: StockProfileLike | string | null = profilePath;
    if (profileJsonPath) {
      profile = JSON.parse(readFileSync(profileJsonPath, "utf8")) as StockProfileLike;
    }
    const res = composeStack(
      patches,
      { main: readFileSync(mainPath), panel: readFileSync(panelPath) },
      { bindir, gccImage, profile },
    );
    mkdirSync(composeOutDir, { recursive: true });
    writeFileSync(join(composeOutDir, "main.bin"), res.images.main);
    writeFileSync(join(composeOutDir, "panel.bin"), res.images.panel);
    writeFileSync(
      join(composeOutDir, "applied.json"),
      JSON.stringify(res.specs.map((s) => s.id)),
    );
    return 0;
  }

  const simBin = resolveElfSim(sim);
  if (synthetic || patches.length === 0) {
    const n = runSyntheticSim(simBin, { bindir: bindir ?? undefined });
    console.log(
      `H8SX: synthetic ${n}-patch stacked image (patch.toml + .patch.json) verified end-to-end (ER5/ER6/ER7 preserved)`,
    );
  }

  if (patches.length > 0) {
    if (!mainPath) {
      throw new Error("--main is required when simulating real patches");
    }
    const summary = runStockPatchSim(simBin, {
      mainBin: mainPath,
      panelBin: panelPath,
      patchDirs: patches,
      gccImage,
      bindir,
    });
    const panelSuffix =
      summary.panel_regions !== undefined
        ? `; PANEL regions=${summary.panel_regions} sp_ok=${summary.panel_sp_ok} ` +
          `rx_seq=[${summary.panel_rx_seq?.join(", ")}] tx_seq=[${summary.panel_tx_seq?.join(", ")}] ` +
          `page0_volt=(${summary.panel_rx_page0_volt_nz},${summary.panel_tx_page0_volt_nz}) ` +
          `page4_tx=${summary.panel_tx_page4_nonzero}`
        : "";
    console.log(
      `H8SX: patched stock stack (${summary.patches.join(", ")}) verified cleanly: ` +
        `MAIN regions=${summary.main_regions} sp_ok=${summary.main_sp_ok} ` +
        `tx_aux=(${fmtHex2(summary.main_tx_aux168)},${fmtHex2(summary.main_tx_aux169)}) ` +
        `volt=(${fmtHex2(summary.main_volt180)},${fmtHex2(summary.main_volt181)})${panelSuffix}`,
    );
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
