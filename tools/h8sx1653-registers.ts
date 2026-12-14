import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { columns, decodeUtf8 } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { unicode16Boundaries } from "./unicode16.ts";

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

// Python whitespace includes the ASCII separators but not the BOM. Keep the
// literal space in a two-word port module distinct from column separators.
const space = String.raw`[\p{White_Space}\x1c-\x1f]`;
const token = String.raw`[^\p{White_Space}\x1c-\x1f]+`;
const trim = new RegExp(`^${space}+|${space}+$`, "gu");
const spaces = new RegExp(`${space}+`, "u");
const manualRow = new RegExp(
  `^${space}*(.+?)${space}{2,}([A-Za-z][A-Za-z0-9_]*)${space}+(8|16|32)${space}+H'([0-9A-F]{5})`
  + `${space}+(${token}(?: port)?)${space}+(?:(?:8|16|32)${space}+)?${token}/${token}${space}*$`, "u",
);

export function parseManualPage(page: string): Register[] {
  const registers: Register[] = [];
  for (const line of page.split(/\r\n|[\n-\r\x1c-\x1e\x85\u2028\u2029]/)) {
    const text = line.replace(trim, "");
    if (text.startsWith("Note:")) break;
    if (text === "register" && registers.length) {
      registers.at(-1)!.register += " register";
    } else if (/H'[0-9A-F]{5}(?![\p{L}\p{N}_])/u.test(unicode16Boundaries(line))) {
      const match = manualRow.exec(line);
      if (!match) throw new Error(`unrecognized register row: ${text}`);
      // Only the low 20 address bits are printed. The optional bus width is not the register size.
      const [, name, abbreviation, bits, address, module] = match;
      registers.push({
        address: 0xf00000 | parseInt(address, 16), bits: Number(bits), abbreviation, module,
        register: name.split(spaces).filter(Boolean).join(" ").replace(/\*$/, ""),
      });
    }
  }
  return registers;
}

export function extract(text: string): Register[] {
  const revision = "REJ09B0219-0100";
  const pages = text.split("\f").slice(927, 938);
  if (pages.length !== 11 || pages.some(page => !page.includes(revision) || !page.includes("Rev.1.00"))) {
    throw new Error(`expected form-feed-separated PDF pages 928–938 of ${revision} Rev. 1.00`);
  }
  const registers = pages.flatMap(parseManualPage).sort((a, b) => a.address - b.address);
  if (registers.length !== 370) throw new Error(`expected 370 register entries, found ${registers.length}`);
  validateRegisters(registers);
  return registers;
}

function quoteField(field: string): string {
  return /[\t\r\n"]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

export function registerTsv(registers: readonly Register[]): string {
  const lines = [header];
  for (const { address, bits, abbreviation, module, register } of registers) {
    lines.push([`0x${address.toString(16)}`, String(bits), abbreviation, module, register].map(quoteField).join("\t"));
  }
  return lines.join("\n") + "\n";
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

const program = "node tools/h8sx1653-registers.ts";
type Action = "extract" | "generate";

function usage(action?: Action): string {
  if (!action) return `usage: ${program} [-h] {extract,generate} ...`;
  return `usage: ${program} ${action} [-h]${action === "extract" ? " text" : ""}`;
}

function invalid(message: string, action?: Action): void {
  const command = action ? `${program} ${action}` : program;
  console.error(`${usage(action)}\n${command}: error: ${message}`);
  process.exitCode = 2;
}

function help(action?: Action, value?: string): void {
  if (value !== undefined) return invalid(`argument -h/--help: ignored explicit argument ${quoted(value)}`, action);
  console.log(usage(action));
  if (!action) {
    console.log(`
Extract H8SX/1653 register facts and generate both boards' I/O maps.

positional arguments:
  {extract,generate}
    extract           print the source TSV from local manual text
    generate          regenerate both board tables from the source TSV

options:
  -h, --help          show this help message and exit`);
  } else {
    if (action === "extract") console.log("\npositional arguments:\n  text");
    console.log("\noptions:\n  -h, --help  show this help message and exit");
  }
}

function main(args: string[]): void {
  let action: Action | undefined;
  let textIndex = -1;
  let literal = false;
  const extra: string[] = [];
  for (const [i, arg] of args.entries()) {
    if (!literal && arg === "--") {
      literal = true;
      // Only a positional argument can consume the separator, including one just after text.
      if (action === "generate" || (textIndex >= 0 && i !== textIndex + 1)) extra.push(arg);
      continue;
    }
    if (!literal && arg.startsWith("-") && arg !== "-") {
      const [name, value] = arg.split(/=(.*)/s);
      if (name.startsWith("--") && "--help".startsWith(name)) return help(action, value);
      if (arg.startsWith("-h")) {
        const suffix = arg.replace(/^-h+/, "");
        if (suffix.startsWith("-")) return help(action, suffix);
        return help(action, suffix.startsWith("=") ? value : undefined);
      }
      if (name === "-") return invalid(`ambiguous option: ${arg} could match -h, --help`, action);
      // argparse treats negative-number prefixes and names containing a space as paths.
      if (!arg.includes(" ") && !/^-\.?\p{Nd}/u.test(unicode16Boundaries(arg))) {
        extra.push(arg);
        continue;
      }
    }
    if (!action) {
      if (arg !== "extract" && arg !== "generate") {
        return invalid(`argument action: invalid choice: ${quoted(arg)} (choose from 'extract', 'generate')`);
      }
      action = arg;
      literal = false; // The subcommand parses its own options, even after a leading --.
    } else if (action === "extract" && textIndex < 0) {
      textIndex = i;
    } else {
      extra.push(arg);
    }
  }
  if (!action) return invalid("the following arguments are required: action");
  if (action === "extract" && textIndex < 0) return invalid("the following arguments are required: text", action);
  if (extra.length) return invalid(`unrecognized arguments: ${extra.join(" ")}`);

  if (action === "extract") {
    // Like Path, drop empty and '.' components without resolving '..' across symlinks.
    const file = args[textIndex];
    const parts = file.split("/").filter(part => part && part !== ".");
    const path = (file.startsWith("/") ? "/" : "") + parts.join("/");
    const text = decodeUtf8(readFileSync(path || "."));
    process.stdout.write(registerTsv(extract(text)));
  } else {
    const tsv = boardTsv();
    for (const board of ["MAIN-01-10", "PANEL-01-01"]) {
      const dir = resolve(import.meta.dirname, "../data/map", board);
      if (!existsSync(dir)) mkdirSync(dir);
      writeFileSync(resolve(dir, "registers.tsv"), tsv);
    }
  }
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`register tables: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}
