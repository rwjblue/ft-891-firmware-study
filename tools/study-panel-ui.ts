import { readFileSync } from "node:fs";
import { getSystemErrorMessage } from "node:util";
import { decodeUtf8 } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { checkManual, readFunctions, readMenus } from "./panel-ui.ts";
import { readStockMain } from "./stock-main.ts";

const program = "python -m ft891study";
const commands = "{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...";
const idHelp = "one record; e.g. 18-03 for menus, 10 for functions";
const manualHelp = "check all menu IDs against a page-preserving text export of the Operating Manual";

type Command = "menus" | "functions";
class UsageError extends Error {}

function integer(value: string): bigint | undefined {
  const match = /^\p{White_Space}*([+-]?\p{Nd}(?:_?\p{Nd})*)\p{White_Space}*$/u.exec(value);
  if (!match) return;
  const digits = [...match[1].replace(/^[+-]|_/g, "")];
  if (digits.length > 4300) return; // Python's default decimal conversion limit.
  const decimal = digits.map(digit => {
    if (digit >= "0" && digit <= "9") return digit;
    const code = digit.codePointAt(0)!;
    let first = code;
    // Each Unicode decimal block has ten digits; adjacent blocks can touch.
    while (/\p{Nd}/u.test(String.fromCodePoint(first - 1))) first--;
    return String((code - first) % 10);
  }).join("");
  return BigInt(decimal) * (match[1].startsWith("-") ? -1n : 1n);
}

const columns = integer(process.env.COLUMNS ?? "");
const width = (columns !== undefined && columns > 0n ? Number(columns) : process.stdout.columns || 80) - 2;

// Match argparse's option/positional wrapping rather than splitting a metavariable off its option.
function usage(prog: string, options: string[], positional: string): string {
  const prefix = `usage: ${prog}`;
  const full = `${prefix} ${options.join(" ")} ${positional}`;
  if (full.length <= width) return full;
  if (prefix.length > 0.75 * width) {
    const second = `       ${options.join(" ")} ${positional}`;
    if (second.length <= width) return `${prefix}\n${second}`;
  }
  const short = prefix.length <= 0.75 * width;
  const indent = " ".repeat(short ? prefix.length + 1 : 7);
  const lines = short ? [] : [prefix];
  let line = short ? prefix : indent;
  for (const option of options) {
    if (line !== indent && line.length + 1 + option.length > width) {
      lines.push(line);
      line = indent;
    }
    line += (line === indent ? "" : " ") + option;
  }
  return [...lines, line, indent + positional].join("\n");
}

function syntax(command: Command): string {
  return usage(`${program} ${command}`, command === "menus" ? ["[-h]", "[--id ID]", "[--manual-text MANUAL_TEXT]"] : ["[-h]", "[--id ID]"], "main");
}

function help(command: Command): string {
  const position = Math.min(command === "menus" ? 24 : 14, Math.max(width - 20, 4));
  const indent = " ".repeat(position);
  const available = Math.max(width - position, 11);
  function entry(name: string, text: string): string {
    const lines: string[] = [];
    let line = "";
    for (const part of text.split(/(?<=\p{L}-)(?=\p{L})|(?<= )|(?= )/u)) {
      if (line && line.length + part.length > available) {
        lines.push(line.trimEnd());
        line = "";
      }
      if (line || part !== " ") line += part;
    }
    lines.push(line.trimEnd());
    const label = `  ${name}`;
    return (label.length <= position - 2 ? label.padEnd(position) : `${label}\n${indent}`) + lines.join(`\n${indent}`);
  }
  const options = [entry("-h, --help", "show this help message and exit"), entry("--id ID", idHelp)];
  if (command === "menus") options.push(entry("--manual-text MANUAL_TEXT", manualHelp));
  return `${syntax(command)}\n\npositional arguments:\n${entry("main", "decoded stock MAIN 01-10 binary")}\n\noptions:\n${options.join("\n")}\n`;
}

function inputPath(arg: string): string {
  // Match pathlib's lexical spelling without normalizing '..' across symlinks.
  const root = arg.startsWith("//") && !arg.startsWith("///") ? "//" : arg.startsWith("/") ? "/" : "";
  return (root + arg.split("/").filter(part => part && part !== ".").join("/")) || ".";
}

function parse(command: Command, args: string[]): { main: string; manual?: string; id?: string | bigint } | undefined {
  const flags = command === "menus" ? ["--help", "--id", "--manual-text"] : ["--help", "--id"];
  const extra: string[] = [];
  let main: string | undefined;
  let mainIndex = -1;
  let manual: string | undefined;
  let id: string | bigint | undefined;
  let literal = false;
  const invalid = (message: string): never => {
    throw new UsageError(`${syntax(command)}\n${program} ${command}: error: ${message}`);
  };
  const matches = (key: string) => key.startsWith("--") ? flags.filter(flag => flag.startsWith(key)) : [];
  const isOption = (arg: string) => arg.startsWith("-h") || matches(arg.split("=", 1)[0]).length > 0 ||
    (arg.startsWith("-") && arg.length > 1 && !/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" "));

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!literal && arg === "--") {
      literal = true;
      if (main !== undefined && mainIndex !== i - 1) extra.push(arg);
      continue;
    }
    if (!literal && isOption(arg)) {
      const [key, value] = arg.split(/=(.*)/s);
      const candidates = matches(key);
      if (candidates.length > 1) invalid(`ambiguous option: ${arg} could match ${candidates.join(", ")}`);
      const shortHelp = /^-h+(?:=([\s\S]*)|(-[\s\S]*))?/.exec(arg);
      const flag = shortHelp ? "--help" : candidates[0];
      if (flag === "--help") {
        const explicit = shortHelp ? shortHelp[1] ?? shortHelp[2] : value;
        if (explicit !== undefined) invalid(`argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        return;
      }
      if (flag) {
        const optionValue = value ?? args[i + 1];
        if (optionValue === undefined || (value === undefined && isOption(optionValue))) {
          invalid(`argument ${flag}: expected one argument`);
        }
        if (value === undefined) i++;
        if (flag === "--manual-text") manual = inputPath(optionValue);
        else if (command === "menus") id = optionValue;
        else {
          id = integer(optionValue);
          if (id === undefined) invalid(`argument --id: invalid int value: ${quoted(optionValue)}`);
        }
      } else extra.push(arg);
      continue;
    }
    if (main === undefined) {
      main = inputPath(arg);
      mainIndex = i;
    } else extra.push(arg);
  }

  if (main === undefined) return invalid("the following arguments are required: main");
  if (extra.length) {
    throw new UsageError(`${usage(program, ["[-h]"], commands)}\n${program}: error: unrecognized arguments: ${extra.join(" ")}`);
  }
  return { main, manual, id };
}

function readInput<T>(path: string, read: (path: string) => T): T {
  try {
    return read(path);
  } catch (error) {
    if (error instanceof Error && "errno" in error && typeof error.errno === "number" && error.errno < 0) {
      const directory = "code" in error && error.code === "EISDIR";
      const message = getSystemErrorMessage(error.errno);
      const description = directory ? "Is a directory"
        : message === "i/o error" ? "Input/output error" : message[0].toUpperCase() + message.slice(1);
      const filename = "path" in error && typeof error.path === "string" ? error.path : directory ? path : undefined;
      throw new Error(`[Errno ${-error.errno}] ${description}${filename === undefined ? "" : `: ${quoted(filename)}`}`);
    }
    throw error;
  }
}

const hexOffset = (offset: number) => `0x${offset.toString(16).padStart(5, "0")}`;

function run(command: Command, args: string[]): void {
  const options = parse(command, args);
  if (!options) {
    process.stdout.write(help(command));
    return;
  }
  const { main, manual, id } = options;
  const image = readInput(main, readStockMain);
  let lines: string[];
  if (command === "menus") {
    const rows = readMenus(image);
    if (manual !== undefined) {
      checkManual(rows, decodeUtf8(readInput(manual, path => readFileSync(path))));
      console.error(`${rows.length} menu IDs match OM pp. 51–55`);
    }
    lines = rows.filter(row => id === undefined || id === row.number).map(row =>
      `${row.number}  ${row.group.padEnd(10)}  ${row.label.padEnd(20)}  MAIN ${hexOffset(row.offset)}  OM p. ${row.manualPage}`);
  } else {
    lines = readFunctions(image).filter(row => id === undefined || id === BigInt(row.index)).map(row =>
      `${String(row.index).padStart(2)}  ${row.label.padEnd(12)}  MAIN ${hexOffset(row.offset)}`);
  }
  if (!lines.length) throw new Error(`no ${command} record with ID ${typeof id === "string" ? quoted(id) : id}`);
  process.stdout.write(lines.join("\n") + "\n");
}

if (import.meta.main) {
  const [, , command, ...args] = process.argv;
  try {
    if (command !== "menus" && command !== "functions") throw new Error("expected menus or functions");
    run(command, args);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exitCode = 2;
    } else {
      console.error(`study: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}
