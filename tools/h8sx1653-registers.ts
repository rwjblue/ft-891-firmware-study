import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { columns, decodeUtf8 } from "./firmware-map.ts";

const source = resolve(import.meta.dirname, "../data/h8sx1653/registers.tsv");
const header = "address\tbits\tabbreviation\tmodule\tregister";
const ioRanges = [[0xffea00, 0xfffeff], [0xffff20, 0xffffff]];
const manual = "https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual";

export interface Register {
  address: number;
  bits: number;
  abbreviation: string;
  module: string;
  register: string;
}

export function validateRegisters(registers: readonly Register[]): void {
  let end = 0;
  for (const row of registers) {
    const { address, bits, abbreviation, module, register } = row;
    const next = address + bits / 8;
    if (![8, 16, 32].includes(bits) || !Number.isInteger(address) || address < end
        || !ioRanges.some(([first, last]) => first <= address && next - 1 <= last)
        || !/^[A-Za-z][A-Za-z0-9_]*$/.test(abbreviation) || !module || !register) {
      throw new Error(`invalid, overlapping or unsorted register: ${JSON.stringify(row)}`);
    }
    end = next;
  }
}

// Python's int accepts decimal digits from any script and separators between digits.
function integer(field: string, base: 10 | 16, location: string): number {
  const text = field.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "").replace(/\p{Nd}/gu, digit => {
    const code = digit.codePointAt(0)!;
    // Leave Unicode 17's new digits unconverted: Python 3.14 uses Unicode 16.
    if (code >= 0x11de0 && code <= 0x11de9) return digit;
    let zero = code;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String((code - zero) % 10);
  });
  const pattern = base === 16 ? /^[+-]?(?:0[xX]_?)?[\da-fA-F](?:_?[\da-fA-F])*$/ : /^[+-]?\d(?:_?\d)*$/;
  if (!pattern.test(text)) throw new Error(`${location}: invalid base ${base} integer: ${field}`);
  const digits = text.replaceAll("_", "");
  if (base === 10 && digits.replace(/^[+-]/, "").length > 4300) throw new Error(`${location}: too many digits`);
  return parseInt(digits, base);
}

export function readRegisters(path = source): Register[] {
  const lines = decodeUtf8(readFileSync(path)).split(/\r\n?|\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.shift() !== header) throw new Error(`${path}: invalid register header`);
  const registers = lines.map((line, i) => {
    const location = `${path}:${i + 2}`;
    const fields = line.split("\t");
    if (fields.length !== 5) throw new Error(`${location}: expected 5 tab-separated columns`);
    if (fields.some(field => [...field].length > 131072)) throw new Error(`${location}: field exceeds CSV limit`);
    const [address, bits, abbreviation, module, register] = fields;
    return { address: integer(address, 16, location), bits: integer(bits, 10, location), abbreviation, module, register };
  });
  validateRegisters(registers);
  return registers;
}

interface IoRow {
  address: number;
  size: number;
  name: string;
  page: number;
  note: string;
}

function counts(names: string[]) {
  const result = new Map<string, number>();
  for (const name of names) result.set(name, (result.get(name) ?? 0) + 1);
  return result;
}

export function mapTsv(registers: readonly Register[], access: readonly IoRow[] = []): string {
  const abbreviations = registers.map(row => row.abbreviation.toLowerCase());
  const byAbbreviation = counts(abbreviations);
  const names = abbreviations.map((abbr, i) => {
    if (byAbbreviation.get(abbr) === 1) return abbr;
    // The abbreviation already includes the channel number.
    const family = registers[i].module.toLowerCase().replace(/_\d+$/, "").replace(/[^a-z0-9]+/g, "_");
    return `${family}_${abbr}`;
  });
  const byName = counts(names);
  const rows = [...access];
  registers.forEach(({ address, bits, register, module }, i) => {
    let name = names[i];
    if (byName.get(name) !== 1) name += `_${address.toString(16)}`;
    rows.push({ address, size: bits / 8, name: `io_${name}`, page: 928, note: `${register} (${module}).` });
  });
  rows.sort((a, b) => a.address - b.address || b.size - a.size);
  const lines = [columns.join("\t")];
  for (const { address, size, name, page, note } of rows) {
    lines.push(`0x${address.toString(16)}\t${size}\tio\t${name}\tmanual\t${manual}#page=${page}\t${note}`);
  }
  return lines.join("\n") + "\n";
}

export function boardTsv(): string {
  // §13.6.1: word writes alias the byte registers, so add them only after source validation.
  return mapTsv(readRegisters(), [
    { address: 0xffffa4, size: 2, name: "io_wdt_tcnt_tcsr_write", page: 589,
      note: "Watchdog timer: word-write address shared by TCNT and TCSR." },
    { address: 0xffffa6, size: 2, name: "io_wdt_rstcsr_write", page: 589,
      note: "Watchdog timer: word-write address for RSTCSR." },
  ]);
}
