/** Build an 891flash patch from original H8 sources; never write to a radio. */

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, posix, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadStockProfile } from "./firmware-map.ts";
import { binutils, compileC, ROOT, runChecked } from "./h8cc.ts";
import { privateParent } from "./private-output.ts";
import { parseToml } from "./toml.ts";

export const HOOK_SIZE = 4;
export const PTR_SIZE = 4;
export const ROM_SECTIONS = [".text", ".rodata"] as const;
export const SYMBOL = /^[A-Za-z_][A-Za-z_0-9]*$/;
export const PATCH_ID = /^[a-z][a-z0-9_-]{1,39}$/;
export const HEX_BYTES = /^(?:[0-9a-fA-F]{2})+$/;

export interface StockComponent {
  board: string;
  version: string;
  name: string;
  decoded_bytes: number;
  decoded_sha256: string;
}

export interface StockProfileLike {
  component: StockComponent[];
}

export interface Region {
  readonly address: number;
  readonly data: Buffer;
  readonly erased: boolean;
  readonly expect: Buffer | null;
}

export function makeRegion(
  address: number,
  data: Buffer,
  options: { erased?: boolean; expect?: Buffer | null } = {},
): Region {
  return {
    address,
    data,
    erased: options.erased ?? false,
    expect: options.expect ?? null,
  };
}

export class Place {
  readonly address: number;
  readonly sources: readonly string[];
  readonly headers: readonly string[];
  readonly over: "erased" | "stock";
  readonly size: number | null;

  constructor(
    address: number,
    sources: readonly string[],
    headers: readonly string[],
    over: "erased" | "stock",
    size: number | null,
  ) {
    this.address = address;
    this.sources = sources;
    this.headers = headers;
    this.over = over;
    this.size = size;
  }

  region(data: Buffer): Region {
    if (this.size !== null && data.length !== this.size) {
      throw new Error(`place 0x${this.address.toString(16)}: expected ${this.size} bytes, got ${data.length}`);
    }
    const expect = this.over === "erased" ? Buffer.alloc(data.length, 0xff) : null;
    return makeRegion(this.address, data, { erased: this.over === "erased", expect });
  }
}

export interface Hook {
  readonly address: number;
  readonly insn: "jsr" | "jmp";
  readonly symbol: string;
  readonly expect: Buffer | null;
}

export class Ptr {
  readonly address: number;
  readonly symbol: string;
  readonly over: "erased" | "stock";
  readonly expect: Buffer | null;

  constructor(
    address: number,
    symbol: string,
    over: "erased" | "stock" = "stock",
    expect: Buffer | null = null,
  ) {
    this.address = address;
    this.symbol = symbol;
    this.over = over;
    this.expect = expect;
  }

  resolvedExpect(): Buffer | null {
    if (this.expect !== null) return this.expect;
    return this.over === "erased" ? Buffer.alloc(PTR_SIZE, 0xff) : null;
  }
}

export interface SpanClaim {
  readonly start: number;
  readonly end: number;
  readonly note: string;
}

export interface Allocations {
  readonly main_ram: readonly SpanClaim[];
  readonly fram: readonly SpanClaim[];
  readonly main_slots: readonly SpanClaim[];
  readonly panel_slots: readonly SpanClaim[];
}

export function emptyAllocations(): Allocations {
  return { main_ram: [], fram: [], main_slots: [], panel_slots: [] };
}

export interface Target {
  readonly base_name: string;
  readonly base_size: number;
  readonly base_sha256: string;
  readonly places: readonly Place[];
  readonly hooks: readonly Hook[];
  readonly edits: readonly Region[];
  readonly symbols: Readonly<Record<string, number>>;
  readonly ptrs: readonly Ptr[];
}

export interface Spec {
  readonly root: string;
  readonly name: string;
  readonly version: string;
  readonly note: string;
  readonly targets: Readonly<Record<string, Target>>;
  readonly allocations: Allocations;
  readonly requires: readonly string[];
  readonly conflicts: readonly string[];
}

export interface PatchRegionRow {
  offset: string;
  hex: string;
  expect?: string;
}

export interface PatchTargetDoc {
  base_name: string;
  base_size: number;
  base_sha256: string;
  regions: PatchRegionRow[];
  result_sha256?: string;
}

export interface PatchDocument {
  id?: string;
  name: string;
  version: string;
  note: string;
  requires?: string[];
  conflicts?: string[];
  allocations?: Partial<Record<keyof Allocations, SpanClaim[]>>;
  targets: Record<string, PatchTargetDoc>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function checkTable(value: unknown, keys: string, where: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${where}: expected a table`);
  }
  const allowed = new Set(keys.split(" "));
  const unknown = Object.keys(value).filter(k => !allowed.has(k)).sort();
  if (unknown.length > 0) {
    throw new Error(`${where}: unknown fields: ${unknown.join(", ")}`);
  }
  return value;
}

function checkText(value: unknown, where: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${where}: expected a nonempty string`);
  }
  return value;
}

function checkArray(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${where}: expected an array`);
  }
  return value;
}

function checkAddress(value: unknown, where: string, even: boolean = false): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`${where}: address must be an integer`);
  }
  if (even && value % 2 !== 0) {
    throw new Error(`${where}: address must be even`);
  }
  return value;
}

export function checkSpans(spans: ReadonlyArray<readonly [number, number]>, limit: number, where: string): void {
  const sorted = [...spans].sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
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

function checkFiles(root: string, values: unknown, extensions: readonly string[], where: string): string[] {
  const paths: string[] = [];
  for (const value of checkArray(values, where)) {
    const raw = checkText(value, where);
    const suffix = extname(raw);
    if (!extensions.includes(suffix)) {
      throw new Error(`${where}: expected a ${extensions.join(" or ")} file`);
    }
    const parts = raw.split(/[\\/]/).filter(p => p.length > 0 && p !== ".");
    if (
      isAbsolute(raw) ||
      raw.startsWith("\\") ||
      parts.length === 0 ||
      parts.includes("..") ||
      parts[0].startsWith("-") ||
      parts[0].startsWith("@")
    ) {
      throw new Error(`${where}: use relative paths within the spec directory`);
    }
    const relPosix = posix.join(...parts);
    const full = join(root, ...parts);
    let st;
    try {
      st = lstatSync(full);
    } catch {
      throw new Error(`${where}: missing file ${relPosix}`);
    }
    if (st.isSymbolicLink() || realpathSync.native(full) !== full) {
      throw new Error(`${where}: symlink paths are not supported: ${relPosix}`);
    }
    if (!st.isFile()) {
      throw new Error(`${where}: missing file ${relPosix}`);
    }
    paths.push(relPosix);
  }
  return paths;
}

function parsePlace(root: string, value: unknown, where: string): Place {
  const tbl = checkTable(value, "address sources headers over size", where);
  const address = checkAddress(tbl.address, where, true);
  const over = tbl.over === undefined ? "erased" : tbl.over;
  if (over !== "erased" && over !== "stock") {
    throw new Error(`${where}: over must be "erased" or "stock"`);
  }
  const size = tbl.size === undefined ? null : tbl.size;
  if (size !== null && (typeof size !== "number" || !Number.isInteger(size) || size <= 0)) {
    throw new Error(`${where}: size must be a positive integer`);
  }
  const sources = checkFiles(root, tbl.sources, [".s", ".c"], `${where}.sources`);
  if (sources.length === 0) {
    throw new Error(`${where}: sources must not be empty`);
  }
  const headers = checkFiles(root, tbl.headers ?? [], [".h"], `${where}.headers`);
  return new Place(address, sources, headers, over, size);
}

function checkSymbol(value: unknown, where: string): string {
  if (typeof value !== "string" || !SYMBOL.test(value)) {
    throw new Error(`${where}: expected a symbol identifier`);
  }
  return value;
}

function parseOptionalExpect(value: unknown, where: string, expectedLen?: number): Buffer | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !HEX_BYTES.test(value)) {
    throw new Error(`${where}: expect must be nonempty pairs of hex digits`);
  }
  const raw = Buffer.from(value, "hex");
  if (expectedLen !== undefined && raw.length !== expectedLen) {
    throw new Error(`${where}: expect must be ${expectedLen} bytes, got ${raw.length}`);
  }
  return raw;
}

function parseHook(value: unknown, where: string): Hook {
  const tbl = checkTable(value, "address insn symbol expect", where);
  const address = checkAddress(tbl.address, where, true);
  const insn = tbl.insn;
  if (insn !== "jsr" && insn !== "jmp") {
    throw new Error(`${where}: insn must be jsr or jmp`);
  }
  const expect = parseOptionalExpect(tbl.expect, `${where}.expect`, HOOK_SIZE);
  return { address, insn, symbol: checkSymbol(tbl.symbol, where), expect };
}

function parsePtr(value: unknown, where: string): Ptr {
  const tbl = checkTable(value, "address symbol over expect", where);
  const address = checkAddress(tbl.address, where, true);
  const over = tbl.over === undefined ? "stock" : tbl.over;
  if (over !== "erased" && over !== "stock") {
    throw new Error(`${where}: over must be "erased" or "stock"`);
  }
  const expect = parseOptionalExpect(tbl.expect, `${where}.expect`, PTR_SIZE);
  if (over === "erased" && expect !== null && !expect.equals(Buffer.alloc(PTR_SIZE, 0xff))) {
    throw new Error(`${where}: over = "erased" conflicts with non-ff expect`);
  }
  return new Ptr(address, checkSymbol(tbl.symbol, where), over, expect);
}

function parsePatchIds(value: unknown, where: string): string[] {
  if (value === undefined || value === null) return [];
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of checkArray(value, where)) {
    if (typeof entry !== "string" || !PATCH_ID.test(entry)) {
      throw new Error(`${where}: expected lowercase patch id (e.g. key-bus), got ${JSON.stringify(entry)}`);
    }
    if (seen.has(entry)) {
      throw new Error(`${where}: duplicate patch id ${JSON.stringify(entry)}`);
    }
    seen.add(entry);
    items.push(entry);
  }
  return items;
}

function parseClaims(value: unknown, where: string): SpanClaim[] {
  const claims: SpanClaim[] = [];
  for (const [i, entry] of checkArray(value, where).entries()) {
    const itemWhere = `${where}[${i}]`;
    const tbl = checkTable(entry, "start end note", itemWhere);
    const start = checkAddress(tbl.start, `${itemWhere}.start`);
    const end = checkAddress(tbl.end, `${itemWhere}.end`);
    if (end <= start) {
      throw new Error(`${itemWhere}: end must be greater than start`);
    }
    const note = tbl.note === undefined ? "" : tbl.note;
    if (typeof note !== "string") {
      throw new Error(`${itemWhere}.note: expected a string`);
    }
    claims.push({ start, end, note });
  }
  return claims;
}

function parseAllocations(value: unknown): Allocations {
  if (value === undefined || value === null) return emptyAllocations();
  const tbl = checkTable(value, "main_ram fram main_slots panel_slots", "allocations");
  return {
    main_ram: parseClaims(tbl.main_ram ?? [], "allocations.main_ram"),
    fram: parseClaims(tbl.fram ?? [], "allocations.fram"),
    main_slots: parseClaims(tbl.main_slots ?? [], "allocations.main_slots"),
    panel_slots: parseClaims(tbl.panel_slots ?? [], "allocations.panel_slots"),
  };
}

function parseEdit(value: unknown, where: string): Region {
  const tbl = checkTable(value, "address hex expect", where);
  const address = checkAddress(tbl.address, where);
  const raw = tbl.hex;
  if (typeof raw !== "string" || !HEX_BYTES.test(raw)) {
    throw new Error(`${where}: hex must be nonempty pairs of hex digits`);
  }
  const data = Buffer.from(raw, "hex");
  const expect = parseOptionalExpect(tbl.expect, `${where}.expect`, data.length);
  return makeRegion(address, data, { expect });
}

function parseTarget(root: string, board: string, value: unknown, profile: StockProfileLike): Target {
  const where = `target.${board}`;
  if (board !== "main" && board !== "panel") {
    throw new Error(`${where}: unsupported target; use main or panel`);
  }
  const tbl = checkTable(value, "release place hook ptr bytes symbols", where);
  const release = checkText(tbl.release, `${where}.release`);
  const component = profile.component.find(
    c => c.board === board.toUpperCase() && c.version === release,
  );
  if (!component) {
    throw new Error(`${where}: unknown release ${JSON.stringify(release)}`);
  }

  const entries = (key: string): unknown[] => checkArray(tbl[key] ?? [], `${where}.${key}`);
  const places = entries("place").map((v, i) => parsePlace(root, v, `${where}.place[${i}]`));
  const hooks = entries("hook").map((v, i) => parseHook(v, `${where}.hook[${i}]`));
  const ptrs = entries("ptr").map((v, i) => parsePtr(v, `${where}.ptr[${i}]`));
  const edits = entries("bytes").map((v, i) => parseEdit(v, `${where}.bytes[${i}]`));
  if (places.length === 0 && hooks.length === 0 && ptrs.length === 0 && edits.length === 0) {
    throw new Error(`${where}: no regions`);
  }

  const rawSymbols = tbl.symbols === undefined ? {} : tbl.symbols;
  if (!isRecord(rawSymbols)) {
    throw new Error(`${where}.symbols: expected a table`);
  }
  const symbols: Record<string, number> = {};
  for (const [name, address] of Object.entries(rawSymbols)) {
    checkSymbol(name, `${where}.symbols`);
    const addr = checkAddress(address, `${where}.symbols.${name}`);
    if (addr < 0 || addr > 0xffffff) {
      throw new Error(`${where}.symbols.${name}: expected a 24-bit address`);
    }
    symbols[name] = addr;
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

  const limit = component.decoded_bytes;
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

  const baseStem = component.name.replace(/\.[^.]+$/, "");
  return {
    base_name: `${baseStem}.bin`,
    base_size: limit,
    base_sha256: component.decoded_sha256,
    places,
    hooks,
    edits,
    symbols,
    ptrs,
  };
}

export function readSpec(path: string, options: { profile?: StockProfileLike } = {}): Spec {
  const realSpec = realpathSync.native(path);
  const value = parseToml(readFileSync(realSpec, "utf8"));
  checkTable(value, "name version note target allocations requires conflicts", "spec");
  const rawTargets = value.target;
  if (!isRecord(rawTargets) || Object.keys(rawTargets).length === 0) {
    throw new Error("spec: expected at least one target table");
  }
  const requires = parsePatchIds(value.requires, "spec.requires");
  const conflicts = parsePatchIds(value.conflicts, "spec.conflicts");
  const root = dirname(realSpec);
  const slug = basename(root);
  if (requires.includes(slug)) {
    throw new Error(`spec.requires: patch ${JSON.stringify(slug)} cannot require itself`);
  }
  if (conflicts.includes(slug)) {
    throw new Error(`spec.conflicts: patch ${JSON.stringify(slug)} cannot conflict with itself`);
  }
  const conflictSet = new Set(conflicts);
  const overlap = requires.filter(id => conflictSet.has(id)).sort();
  if (overlap.length > 0) {
    throw new Error(`spec: patches cannot be in both requires and conflicts: ${overlap.join(", ")}`);
  }

  const profile: StockProfileLike =
    options.profile ?? (loadStockProfile(ROOT) as unknown as StockProfileLike);
  const targets: Record<string, Target> = {};
  for (const [k, v] of Object.entries(rawTargets)) {
    targets[k] = parseTarget(root, k, v, profile);
  }
  return {
    root,
    name: checkText(value.name, "name"),
    version: checkText(value.version, "version"),
    note: checkText(value.note, "note"),
    targets,
    allocations: parseAllocations(value.allocations),
    requires,
    conflicts,
  };
}

export function readImages(paths: readonly string[], spec: Spec): Record<string, Buffer> {
  if (paths.length === 0) return {};
  const limit = Math.max(...Object.values(spec.targets).map(t => t.base_size));
  const images: Record<string, Buffer> = {};
  for (const p of paths) {
    const buf = Buffer.alloc(limit + 1);
    const fd = openSync(p, "r");
    let count = 0;
    try {
      while (count < buf.length) {
        const n = readSync(fd, buf, count, buf.length - count, null);
        if (n === 0) break;
        count += n;
      }
    } finally {
      closeSync(fd);
    }
    const image = buf.subarray(0, count);
    const digest = createHash("sha256").update(image).digest("hex");
    const matches = Object.entries(spec.targets)
      .filter(([, t]) => image.length === t.base_size && digest === t.base_sha256)
      .map(([board]) => board);
    if (matches.length !== 1) {
      throw new Error(`${p}: size and SHA-256 must match exactly one decoded stock target`);
    }
    const [board] = matches;
    if (Object.hasOwn(images, board)) {
      throw new Error(`${p}: duplicate image for ${board}`);
    }
    images[board] = image;
  }
  const missing = Object.keys(spec.targets).filter(board => !Object.hasOwn(images, board)).sort();
  if (missing.length > 0) {
    throw new Error(`missing decoded image for ${missing.join(", ")}`);
  }
  return images;
}

/** Turn linked sections and literal edits into 891flash's JSON fields. */
export function patchDocument(
  spec: Spec,
  linked: Readonly<Record<string, readonly Region[]>>,
  images: Readonly<Record<string, Buffer>>,
  options: { stackable?: boolean } = {},
): PatchDocument {
  const stackable = options.stackable ?? false;
  const hasImages = Object.keys(images).length > 0;
  const targets: Record<string, PatchTargetDoc> = {};

  for (const [board, target] of Object.entries(spec.targets)) {
    const regions = [...(linked[board] ?? []), ...target.edits].sort((a, b) => a.address - b.address);
    checkSpans(
      regions.map((r): [number, number] => [r.address, r.data.length]),
      target.base_size,
      board,
    );
    const rows: PatchRegionRow[] = [];
    const out: PatchTargetDoc = {
      base_name: target.base_name,
      base_size: target.base_size,
      base_sha256: target.base_sha256,
      regions: rows,
    };
    targets[board] = out;

    const image = hasImages ? images[board] : undefined;
    const result = image ? Buffer.from(image) : undefined;
    for (const region of regions) {
      const row: PatchRegionRow = {
        offset: `0x${region.address.toString(16)}`,
        hex: region.data.toString("hex"),
      };
      if (image && result) {
        const original = image.subarray(region.address, region.address + region.data.length);
        if (region.erased && !original.equals(Buffer.alloc(region.data.length, 0xff))) {
          throw new Error(`${board}: place 0x${region.address.toString(16)} is not erased (0xff)`);
        }
        if (region.expect !== null && !region.expect.equals(original)) {
          throw new Error(
            `${board}: expect mismatch at 0x${region.address.toString(16)}: ` +
              `spec has ${region.expect.toString("hex")}, image has ${original.toString("hex")}`,
          );
        }
        row.expect = original.toString("hex");
        region.data.copy(result, region.address);
      } else if (stackable) {
        if (region.expect === null) {
          throw new Error(`${board}: region 0x${region.address.toString(16)} needs expect bytes for --stackable`);
        }
        row.expect = region.expect.toString("hex");
      }
      rows.push(row);
    }
    if (result && !stackable) {
      out.result_sha256 = createHash("sha256").update(result).digest("hex");
    }
  }

  const doc: PatchDocument = {
    ...(PATCH_ID.test(basename(spec.root)) ? { id: basename(spec.root) } : {}),
    name: spec.name,
    version: spec.version,
    note: spec.note,
    ...(spec.requires.length > 0 ? { requires: [...spec.requires] } : {}),
    ...(spec.conflicts.length > 0 ? { conflicts: [...spec.conflicts] } : {}),
    targets,
  };

  const claims: Partial<Record<keyof Allocations, SpanClaim[]>> = {};
  for (const key of ["main_ram", "fram", "main_slots", "panel_slots"] as const) {
    if (spec.allocations[key].length > 0) {
      claims[key] = spec.allocations[key].map(s => ({ start: s.start, end: s.end, note: s.note }));
    }
  }
  if (Object.keys(claims).length > 0) {
    // Keep field order matching Python: id, name, version, note, requires, conflicts, allocations, targets.
    const { targets: t, ...rest } = doc;
    return { ...rest, allocations: claims, targets: t };
  }
  return doc;
}

export function linkerScript(
  target: Target,
  placeObjects: readonly (readonly string[])[],
  hookObjects: readonly string[],
  ptrObjects: readonly string[] = [],
): string {
  if (placeObjects.length !== target.places.length) {
    throw new Error("placeObjects length must match target.places");
  }
  if (hookObjects.length !== target.hooks.length) {
    throw new Error("hookObjects length must match target.hooks");
  }
  if (ptrObjects.length !== target.ptrs.length) {
    throw new Error("ptrObjects length must match target.ptrs");
  }

  const sections: Array<[number, string, string[]]> = [];
  target.places.forEach((place, i) => {
    const objects = placeObjects[i];
    const textInputs = objects.map(obj => `${obj}(.text .text.*)`);
    const rodataInputs = objects.map(obj => `${obj}(.rodata .rodata.*)`);
    sections.push([
      place.address,
      `.place${i}`,
      [...textInputs, `__place${i}_text_end = .;`, ...rodataInputs],
    ]);
  });
  target.hooks.forEach((hook, i) => {
    sections.push([hook.address, `.hook${i}`, [`${hookObjects[i]}(.text)`]]);
  });
  target.ptrs.forEach((ptr, i) => {
    sections.push([ptr.address, `.ptr${i}`, [`${ptrObjects[i]}(.text)`]]);
  });

  const lines: string[] = ['OUTPUT_FORMAT("elf32-h8300")', "OUTPUT_ARCH(h8300sx)"];
  for (const [name, address] of Object.entries(target.symbols)) {
    lines.push(`"${name}" = 0x${address.toString(16)};`);
  }
  lines.push("SECTIONS {");
  sections.sort((a, b) => (a[0] - b[0]) || a[1].localeCompare(b[1]));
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

export function checkRomSections(source: string, listing: string): void {
  const rowRe =
    /^[ \t]*\d+[ \t]+(.+?)[ \t]+([0-9a-fA-F]+)(?:[ \t]+[0-9a-fA-F]+){3}[ \t]+2\*\*\d+[ \t]*(.*)$/gm;
  const rows = [...listing.matchAll(rowRe)];
  if (rows.length === 0) {
    throw new Error(`${source}: could not read input section headers`);
  }
  for (const match of rows) {
    const [, name, sizeHex, attributes] = match;
    if (
      parseInt(sizeHex, 16) !== 0 &&
      ROM_SECTIONS.some(kind => name === kind || name.startsWith(`${kind}.`))
    ) {
      const flags = new Set(attributes.split(",").map(flag => flag.trim()));
      const required = ["CONTENTS", "ALLOC", "LOAD", "READONLY"];
      if (!required.every(f => flags.has(f)) || flags.has("THREAD_LOCAL")) {
        throw new Error(`${source}: ${name} must contain read-only, loadable ROM bytes`);
      }
    }
  }
}

export function checkHookSymbols(
  hooks: readonly { readonly symbol: string }[],
  places: readonly Region[],
  listing: string,
): void {
  const sections = new Map<string, Region>(places.map((place, i) => [`.place${i}`, place]));
  const wanted = new Set(hooks.map(hook => hook.symbol));
  const found = new Set<string>();
  for (const line of listing.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 5) continue;
    const sym = fields[fields.length - 1];
    if (!wanted.has(sym) || !"gwu".includes(fields[1][0])) continue;
    for (const field of fields.slice(2, -1)) {
      const region = sections.get(field);
      if (region) {
        const address = parseInt(fields[0], 16);
        if (address % 2 === 0 && region.address <= address && address < region.address + region.data.length) {
          found.add(sym);
        }
      }
    }
  }
  const missing = [...wanted].filter(s => !found.has(s)).sort();
  if (missing.length > 0) {
    throw new Error(`hook target must be an even placed symbol: ${missing.join(", ")}`);
  }
}

/** Link one board and extract one blob per explicitly addressed section. */
export function linkTarget(
  target: Target,
  root: string,
  bindir: string,
  gccImage: string | null | undefined,
  work: string,
): Region[] {
  mkdirSync(work);
  const tool = (name: string): string => join(bindir, `h8300-elf-${name}`);
  const assemble = (source: string, obj: string): void => {
    runChecked([tool("as"), "-mach=h8300sx", "-o", obj, source], { cwd: root });
  };

  const places: string[][] = [];
  target.places.forEach((place, i) => {
    const objects: string[] = [];
    place.sources.forEach((source, j) => {
      const obj = join(work, `place${i}_${j}.o`);
      if (source.endsWith(".c")) {
        compileC(source, obj, bindir, gccImage, { root, headers: place.headers });
      } else {
        assemble(join(root, source), obj);
      }
      const headers = runChecked([tool("objdump"), "-hw", obj]).toString("utf8");
      checkRomSections(source, headers);
      const defined = runChecked([tool("nm"), "-P", "--defined-only", obj]).toString("utf8");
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
      objects.push(basename(obj));
    });
    places.push(objects);
  });

  const hooks: string[] = [];
  target.hooks.forEach((hook, i) => {
    const source = join(work, `hook${i}.s`);
    const obj = join(work, `hook${i}.o`);
    writeFileSync(source, `.h8300sx\n.text\n\t${hook.insn} @${hook.symbol}:24\n`, "ascii");
    assemble(source, obj);
    hooks.push(basename(obj));
  });

  const ptrs: string[] = [];
  target.ptrs.forEach((ptr, i) => {
    const source = join(work, `ptr${i}.s`);
    const obj = join(work, `ptr${i}.o`);
    writeFileSync(source, `.h8300sx\n.text\n\t.long ${ptr.symbol}\n`, "ascii");
    assemble(source, obj);
    ptrs.push(basename(obj));
  });

  writeFileSync(join(work, "patch.x"), linkerScript(target, places, hooks, ptrs), "ascii");
  runChecked(
    [
      tool("ld"),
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
      ...places.flat(),
      ...hooks,
      ...ptrs,
    ],
    { cwd: work },
  );

  const extract = (section: string): Buffer => {
    const raw = join(work, `${section.slice(1)}.bin`);
    runChecked([tool("objcopy"), "-j", section, "-O", "binary", "linked.elf", raw], { cwd: work });
    return readFileSync(raw);
  };

  const regions: Region[] = target.places.map((p, i) => p.region(extract(`.place${i}`)));
  if (target.hooks.length > 0 || target.ptrs.length > 0) {
    const listing = runChecked([tool("objdump"), "-t", join(work, "linked.elf")]).toString("utf8");
    checkHookSymbols([...target.hooks, ...target.ptrs], regions, listing);
  }
  target.hooks.forEach((hook, i) => {
    const data = extract(`.hook${i}`);
    if (data.length !== HOOK_SIZE) {
      throw new Error(`hook 0x${hook.address.toString(16)}: expected ${HOOK_SIZE} bytes, got ${data.length}`);
    }
    regions.push(makeRegion(hook.address, data, { expect: hook.expect }));
  });
  target.ptrs.forEach((ptr, i) => {
    const data = extract(`.ptr${i}`);
    if (data.length !== PTR_SIZE) {
      throw new Error(`ptr 0x${ptr.address.toString(16)}: expected ${PTR_SIZE} bytes, got ${data.length}`);
    }
    regions.push(
      makeRegion(ptr.address, data, {
        erased: ptr.over === "erased",
        expect: ptr.resolvedExpect(),
      }),
    );
  });
  return regions;
}

function resolveOutputPath(path: string, isPrivate: boolean, overwrite: boolean): string {
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing !== undefined) {
    if (!overwrite) {
      throw new Error("choose a new output file or pass --overwrite");
    }
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new Error("--overwrite requires a regular file, not a symlink or directory");
    }
  }
  const parentDir = dirname(path);
  const parent = isPrivate ? privateParent(parentDir) : realpathSync.native(parentDir);
  return join(parent, basename(path));
}

export function writePatch(
  path: string,
  document: unknown,
  options: { private: boolean; overwrite?: boolean },
): string {
  const overwrite = options.overwrite ?? false;
  const out = resolveOutputPath(path, options.private, overwrite);
  const tempPath = join(dirname(out), `.ft891-patch-${process.pid}-${randomBytes(8).toString("hex")}.tmp`);
  const payload = `${JSON.stringify(document, null, 2)}\n`;
  const fd = openSync(
    tempPath,
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
    0o600,
  );
  try {
    writeFileSync(fd, payload, "utf8");
    closeSync(fd);
    if (overwrite) {
      renameSync(tempPath, out);
    } else {
      linkSync(tempPath, out);
    }
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      // Already closed.
    }
    throw error;
  } finally {
    rmSync(tempPath, { force: true });
  }
  return out;
}

function sameFile(a: string, b: string): boolean {
  const sa = statSync(a, { bigint: true, throwIfNoEntry: false });
  const sb = statSync(b, { bigint: true, throwIfNoEntry: false });
  return sa !== undefined && sb !== undefined && sa.dev === sb.dev && sa.ino === sb.ino;
}

export interface BuildPatchOptions {
  images?: readonly string[];
  gccImage?: string | null;
  stackable?: boolean;
  overwrite?: boolean;
  getBinutils?: () => string;
}

export function buildPatch(
  specPath: string,
  outPath: string,
  options: BuildPatchOptions = {},
): string {
  const images = options.images ?? [];
  const gccImage = options.gccImage ?? null;
  const stackable = options.stackable ?? false;
  const overwrite = options.overwrite ?? false;
  const getBinutils = options.getBinutils ?? binutils;

  // Refuse unsafe destinations before reading any image or invoking tools.
  const isPrivate = images.length > 0 || stackable;
  const out = resolveOutputPath(outPath, isPrivate, overwrite);
  const spec = readSpec(specPath);
  if (overwrite && lstatSync(out, { throwIfNoEntry: false }) !== undefined) {
    const inputs: string[] = [specPath, ...images];
    for (const target of Object.values(spec.targets)) {
      for (const place of target.places) {
        for (const f of [...place.sources, ...place.headers]) {
          inputs.push(join(spec.root, f));
        }
      }
    }
    if (inputs.some(source => sameFile(out, source))) {
      throw new Error("refusing to overwrite a build input");
    }
  }
  const matched = readImages(images, spec);
  const linked: Record<string, Region[]> = {};
  for (const board of Object.keys(spec.targets)) linked[board] = [];
  if (Object.values(spec.targets).some(t => t.places.length > 0)) {
    const bindir = getBinutils();
    const temp = mkdtempSync(join(tmpdir(), "ft891-patch-"));
    try {
      for (const [board, target] of Object.entries(spec.targets)) {
        if (target.places.length > 0) {
          linked[board] = linkTarget(target, spec.root, bindir, gccImage, join(temp, board));
        }
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return writePatch(out, patchDocument(spec, linked, matched, { stackable }), {
    private: isPrivate,
    overwrite,
  });
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: {
      out: { type: "string" },
      overwrite: { type: "boolean", default: false },
      image: { type: "string", multiple: true },
      stackable: { type: "boolean", default: false },
      "gcc-image": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: true,
  });
  if (values.help) {
    console.log(
      "usage: mise run build-patch SPEC --out FILE [--overwrite] [--image FILE]... [--stackable] [--gcc-image IMAGE]",
    );
    return;
  }
  if (positionals.length !== 1 || !values.out) {
    process.stderr.write("build-patch: expected SPEC positional argument and required --out FILE\n");
    process.exit(2);
  }
  try {
    console.log(
      buildPatch(resolve(positionals[0]), values.out, {
        images: values.image ?? [],
        gccImage: values["gcc-image"],
        stackable: values.stackable,
        overwrite: values.overwrite,
      }),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`build-patch: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
