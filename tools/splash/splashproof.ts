/** Provenance checks for read-only CPU fixtures. Never construct a firmware image. */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runChecked } from "../h8cc.ts";

// Half-open spans actually imported by tests/h8/splash/stock.s. The two
// nonzero tails belong to the test harness, not to the stock firmware.
export const STOCK_INPUTS: Record<string, readonly [number, number, number]> = {
  ".startup": [0x11be, 0x1212, 0],
  ".render": [0x1a00, 0x5a72, 0],
  ".render_tables": [0x5b88, 0x7c72, 0],
  ".main_loop": [0x7c72, 0x7c7e, 4],
  ".copy_helper": [0x7e22, 0x7e46, 0],
  ".other_caller": [0x8f92, 0x8f9e, 4],
  ".operating": [0x90da, 0x9102, 0],
  ".art_tables": [0x96a0, 0xc630, 0],
};

export function digest(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export interface Section {
  readonly address: number;
  readonly data: Buffer;
  readonly flags: ReadonlySet<string>;
}

export function makeSection(
  address: number,
  data: Uint8Array,
  flags: Iterable<string> = [],
): Section {
  return {
    address,
    data: Buffer.from(data),
    flags: new Set(flags),
  };
}

export function sectionsEqual(
  a: Record<string, Section>,
  b: Record<string, Section>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key)) return false;
    const sa = a[key];
    const sb = b[key];
    if (sa.address !== sb.address) return false;
    if (!sa.data.equals(sb.data)) return false;
    if (sa.flags.size !== sb.flags.size) return false;
    for (const flag of sa.flags) {
      if (!sb.flags.has(flag)) return false;
    }
  }
  return true;
}

function splitMax(line: string, maxsplit: number): string[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  const parts: string[] = [];
  let i = 0;
  const len = trimmed.length;
  while (i < len && parts.length < maxsplit) {
    while (i < len && /\s/.test(trimmed[i])) i++;
    const start = i;
    while (i < len && !/\s/.test(trimmed[i])) i++;
    if (start < i) parts.push(trimmed.slice(start, i));
  }
  while (i < len && /\s/.test(trimmed[i])) i++;
  if (i < len) parts.push(trimmed.slice(i));
  return parts;
}

/** Use the pinned BFD tool's load addresses and offsets. Never log contents. */
export function loadable(
  report: string,
  data: Uint8Array,
  options: { executable?: boolean } = {},
): Record<string, Section> {
  const executable = options.executable ?? true;
  if (!report.includes("file format elf32-h8300") || !report.includes("File off")) {
    throw new Error("unexpected H8 section table");
  }
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const found: Record<string, Section> = {};
  for (const line of report.split(/\r?\n/)) {
    const row = splitMax(line, 7);
    if (row.length === 0 || !/^\d+$/.test(row[0])) {
      continue;
    }
    if (row.length < 7 || !row[6].startsWith("2**")) {
      throw new Error("unrecognized H8 section row");
    }
    const flags = new Set(row.length === 8 ? row[7].split(", ") : []);
    const name = row[1];
    const nums = row.slice(2, 6).map(v => {
      if (!/^[0-9a-fA-F]+$/.test(v)) throw new Error("invalid H8 section extent");
      return Number.parseInt(v, 16);
    });
    const [size, vma, lma, offset] = nums;
    if (!nums.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff)) {
      throw new Error("invalid H8 section extent");
    }
    if (size === 0 || (!flags.has("ALLOC") && !flags.has("LOAD"))) {
      continue;
    }
    if (
      !flags.has("CONTENTS") ||
      !flags.has("ALLOC") ||
      !flags.has("LOAD") ||
      vma + size > 0x100000000 ||
      lma !== vma ||
      offset + size > buf.length
    ) {
      throw new Error("invalid loadable section");
    }
    if (Object.hasOwn(found, name)) {
      throw new Error("duplicate loadable section");
    }
    if (
      executable &&
      Object.values(found).some(
        s => vma < s.address + s.data.length && s.address < vma + size,
      )
    ) {
      throw new Error("overlapping fixture sections");
    }
    found[name] = {
      address: vma,
      data: Buffer.from(buf.subarray(offset, offset + size)),
      flags,
    };
  }
  if (Object.keys(found).length === 0) {
    throw new Error("no loadable sections");
  }
  return found;
}

export function sections(
  bindir: string,
  path: string,
  options: { executable?: boolean } = {},
): Record<string, Section> {
  const report = runChecked([join(bindir, "h8300-elf-objdump"), "-w", "-h", path]).toString(
    "utf8",
  );
  return loadable(report, readFileSync(path), options);
}

/** Compare every admitted stock prefix; ignore *only* declared fixture tails. */
export function compareStock(
  loaded: Record<string, Section>,
  authenticatedImage: Uint8Array,
  spans: Record<string, readonly [number, number, number]> = STOCK_INPUTS,
): void {
  const img = Buffer.from(
    authenticatedImage.buffer,
    authenticatedImage.byteOffset,
    authenticatedImage.byteLength,
  );
  for (const [name, [start, end, tail]] of Object.entries(spans)) {
    const sec = Object.hasOwn(loaded, name) ? loaded[name] : undefined;
    if (
      !(0 <= start && start < end && end <= img.length) ||
      sec === undefined ||
      sec.address !== start ||
      sec.data.length !== end - start + tail ||
      !sec.data.subarray(0, end - start).equals(img.subarray(start, end))
    ) {
      throw new Error(`linked stock fixture mismatch in ${name}`);
    }
  }
}

export interface ModelContribution {
  test_vma: number;
  bytes: number;
  sha256: string;
}

/**
 * GNU ld resolves code relocations; measure the bytes in its final ELF.
 *
 * The map ties those final ranges to display.o. Original lettering has no
 * relocations, so also require byte identity with the input object there.
 */
export function modelContributions(
  mapText: string,
  loaded: Record<string, Section>,
  obj: Record<string, Section>,
): Record<string, ModelContribution> {
  const re = /^\s+(\.text|\.rodata)\s+(0x[0-9a-f]+)\s+(0x[0-9a-f]+)\s+display\.o[ \t]*$/gm;
  const lines: Array<[string, string, string]> = [];
  for (const m of mapText.matchAll(re)) {
    lines.push([m[1], m[2], m[3]]);
  }
  const seenNames = new Set(lines.map(r => r[0]));
  if (lines.length !== 2 || seenNames.size !== 2 || !seenNames.has(".text") || !seenNames.has(".rodata")) {
    throw new Error("missing or ambiguous display.o map contribution");
  }
  const fixture = loaded[".fixture"];
  if (fixture === undefined || fixture.address !== 0x70000) {
    throw new Error("not the synthetic C fixture");
  }
  const result: Record<string, ModelContribution> = {};
  const outputs: Record<string, string> = {
    ".text": ".model_text",
    ".rodata": ".model_glyphs",
  };
  for (const [name, rawAddr, rawLen] of lines) {
    const address = Number.parseInt(rawAddr, 16);
    const size = Number.parseInt(rawLen, 16);
    const region = loaded[outputs[name]];
    const inputSec = Object.hasOwn(obj, name) ? obj[name] : undefined;
    if (
      inputSec === undefined ||
      region === undefined ||
      address !== region.address ||
      !size ||
      size !== inputSec.data.length ||
      size !== region.data.length
    ) {
      throw new Error("invalid display.o contribution");
    }
    const payload = region.data;
    if (name === ".rodata" && !payload.equals(inputSec.data)) {
      throw new Error("linked original lettering differs from source object");
    }
    result[name] = { test_vma: address, bytes: size, sha256: digest(payload) };
  }
  return result;
}
