/** Count inline ABI assembly after relocation/relaxation, without estimating op sizes. */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runChecked } from "../h8cc.ts";
import { sections, sectionsEqual, type Section } from "./splashproof.ts";

export interface SourceBytesReport {
  executable_bytes: number;
  compiler_generated_bytes: number;
  inline_abi_assembly_bytes: number;
  inline_bytes_per_section: Record<string, number>;
  readonly_data_bytes: number;
}

export function measure(
  folder: string,
  bindir: string,
  parts: Record<string, Section>,
  objects: readonly string[],
  script: string,
  executable: readonly string[],
): SourceBytesReport {
  const check = join(folder, "abi-measure");
  mkdirSync(check, { mode: 0o700 });
  const labels: string[] = [];
  for (let index = 0; index < objects.length; index++) {
    const obj = objects[index];
    const source = join(folder, `${obj.slice(0, -2)}.s`);
    const result: string[] = [];
    let opened: string | null = null;
    const raw = readFileSync(source, "utf8");
    const lines = raw.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === "; #APP") {
        if (opened !== null) {
          throw new Error("nested assembly attribution region");
        }
        opened = `panel_abi_${index}_${labels.length}`;
        result.push(`${opened}_start:\n`);
      }
      if (trimmed === "; #NO_APP") {
        if (opened === null) {
          throw new Error("unknown assembly attribution end");
        }
        result.push(`${opened}_end:\n`);
        labels.push(opened);
        opened = null;
      }
      result.push(line);
    }
    if (opened !== null) {
      throw new Error("unclosed assembly attribution region");
    }
    const asm = join(check, basename(source));
    writeFileSync(asm, result.join(""), "utf8");
    runChecked([join(bindir, "h8300-elf-as"), "-o", join(check, obj), asm]);
  }
  const elf = join(check, "measure.elf");
  runChecked(
    [
      join(bindir, "h8300-elf-ld"),
      "-m",
      "h8300sxelf",
      "--relax",
      "-T",
      script,
      "-o",
      elf,
      ...objects,
    ],
    { cwd: check },
  );
  if (!sectionsEqual(sections(bindir, elf), parts)) {
    throw new Error("assembly attribution changed the final linked component");
  }
  const text = runChecked([join(bindir, "h8300-elf-nm"), "-n", elf]).toString("utf8");
  const addresses = new Map<string, number>();
  for (const m of text.matchAll(/^([0-9a-f]+) \w (panel_abi_\w+)$/gm)) {
    addresses.set(m[2], Number.parseInt(m[1], 16));
  }
  const counted = new Map<string, Set<number>>(executable.map(k => [k, new Set<number>()]));
  for (const tag of labels) {
    const a = addresses.get(`${tag}_start`);
    const b = addresses.get(`${tag}_end`);
    if (a === undefined || b === undefined) {
      throw new Error("missing assembly attribution label");
    }
    if (a === b) continue;
    const owners: string[] = [];
    for (const n of counted.keys()) {
      const part = parts[n];
      if (part.address <= a && a < b && b <= part.address + part.data.length) {
        owners.push(n);
      }
    }
    if (owners.length !== 1) {
      throw new Error("assembly attribution outside fixed functions");
    }
    const seen = counted.get(owners[0])!;
    for (let addr = a; addr < b; addr++) {
      if (seen.has(addr)) {
        throw new Error("duplicate assembly attribution");
      }
      seen.add(addr);
    }
  }
  const execSet = new Set(executable);
  let total = 0;
  for (const n of executable) total += parts[n].data.length;
  let assembly = 0;
  const inlineBytesPerSection: Record<string, number> = {};
  for (const [k, v] of counted.entries()) {
    assembly += v.size;
    inlineBytesPerSection[k] = v.size;
  }
  let readonlyDataBytes = 0;
  for (const [n, v] of Object.entries(parts)) {
    if (!execSet.has(n)) readonlyDataBytes += v.data.length;
  }
  return {
    executable_bytes: total,
    compiler_generated_bytes: total - assembly,
    inline_abi_assembly_bytes: assembly,
    inline_bytes_per_section: inlineBytesPerSection,
    readonly_data_bytes: readonlyDataBytes,
  };
}
