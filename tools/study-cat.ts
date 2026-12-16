import { getSystemErrorMessage } from "node:util";
import { quoted } from "./map-source.ts";
import { readStockMain } from "./stock-main.ts";

const commandCount = 121;
const errorHandler = 0x19358;
const tableMaxIndex = 0x193b2;
const handlerTable = 0x193b4;
const commandTable = 0x19598;

function readCatCommands(image: Buffer): { index: number; code: string; handler: number; stub: boolean }[] {
  // The command table ends last; both tables and the error handler precede this boundary.
  if (image.length < commandTable + commandCount * 2) {
    throw new Error("image too small to hold CAT tables");
  }
  const count = image.readUInt16BE(tableMaxIndex) + 1;
  if (count !== commandCount) {
    throw new Error(`unexpected CAT handler table count ${count} (expected ${commandCount})`);
  }

  const seen = new Set<string>();
  return Array.from({ length: count }, (_, index) => {
    const offset = commandTable + index * 2;
    if (image[offset] > 0x7f || image[offset + 1] > 0x7f) {
      throw new Error(`non-ASCII CAT command at index ${index}`);
    }
    const code = image.toString("ascii", offset, offset + 2);
    if (!/^[A-Z][A-Z0-9]$/.test(code)) {
      throw new Error(`invalid CAT command code ${quoted(code)} at index ${index}`);
    }
    if (seen.has(code)) throw new Error(`duplicate CAT command code ${quoted(code)}`);
    seen.add(code);

    const handler = image.readUInt32BE(handlerTable + index * 4);
    if (handler === 0 || handler >= image.length || handler % 2 !== 0) {
      throw new Error(`invalid handler address 0x${handler.toString(16)} for CAT command ${code}`);
    }
    const stub = handler + 4 <= image.length && image.readUInt16BE(handler) === 0x5800 &&
      handler + 4 + image.readInt16BE(handler + 2) === errorHandler;
    return { index, code, handler, stub };
  });
}

const program = "python -m ft891study";
const command = `${program} cat`;
const commands = "{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...";
const columns = Number(process.env.COLUMNS);
const width = (Number.isInteger(columns) && columns > 0 ? columns : process.stdout.columns || 80) - 2;

class UsageError extends Error {}

function usage(prog: string, options: string[], positional: string): string {
  const prefix = `usage: ${prog}`;
  const full = `${prefix} ${options.join(" ")} ${positional}`;
  if (full.length <= width) return full;
  const short = prefix.length <= 0.75 * width;
  const indent = " ".repeat(short ? prefix.length + 1 : 7);
  const second = `${indent}${options.join(" ")} ${positional}`;
  if (!short && second.length <= width) return `${prefix}\n${second}`;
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

const syntax = () => usage(command, ["[-h]", "[--code CODE]"], "main");

function help(): string {
  const position = Math.min(15, Math.max(width - 20, 4));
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
  return `${syntax()}\n\npositional arguments:\n${entry("main", "decoded stock MAIN 01-10 binary")}\n\noptions:\n` +
    `${entry("-h, --help", "show this help message and exit")}\n${entry("--code CODE", "one two-character CAT opcode; e.g. FA")}\n`;
}

const flags = ["--help", "--code"];
const matches = (key: string) => key.startsWith("--") ? flags.filter(flag => flag.startsWith(key)) : [];
const isOption = (arg: string) => arg.startsWith("-h") || matches(arg.split("=", 1)[0]).length > 0 ||
  (arg.startsWith("-") && arg.length > 1 && !/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" "));

function parse(args: string[]): { main: string; code?: string } | undefined {
  const extra: string[] = [];
  let main: string | undefined;
  let mainIndex = -1;
  let code: string | undefined;
  let literal = false;
  const invalid = (message: string): never => {
    throw new UsageError(`${syntax()}\n${command}: error: ${message}`);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!literal && arg === "--") {
      literal = true;
      if (main !== undefined && mainIndex !== i - 1) extra.push(arg);
    } else if (!literal && isOption(arg)) {
      const [key, value] = arg.split(/=(.*)/s);
      const candidates = matches(key);
      if (candidates.length > 1) invalid(`ambiguous option: ${arg} could match ${candidates.join(", ")}`);
      const shortHelp = /^-h+(?:=([\s\S]*)|(-[\s\S]*))?/.exec(arg);
      if (shortHelp || candidates[0] === "--help") {
        const explicit = shortHelp ? shortHelp[1] ?? shortHelp[2] : value;
        if (explicit !== undefined) invalid(`argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        return;
      }
      if (candidates[0] === "--code") {
        const optionValue = value ?? args[i + 1];
        if (optionValue === undefined || (value === undefined && isOption(optionValue))) {
          invalid("argument --code: expected one argument");
        }
        if (value === undefined) i++;
        code = optionValue;
      } else extra.push(arg);
    } else if (main === undefined) {
      main = arg;
      mainIndex = i;
    } else extra.push(arg);
  }

  if (main === undefined) return invalid("the following arguments are required: main");
  if (extra.length) {
    throw new UsageError(`${usage(program, ["[-h]"], commands)}\n${program}: error: unrecognized arguments: ${extra.join(" ")}`);
  }
  // Match pathlib's lexical spelling without normalizing '..' across symlinks.
  const root = main.startsWith("//") && !main.startsWith("///") ? "//" : main.startsWith("/") ? "/" : "";
  main = (root + main.split("/").filter(part => part && part !== ".").join("/")) || ".";
  return { main, code };
}

function readMain(path: string): Buffer {
  try {
    return readStockMain(path);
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

function run(args: string[]): void {
  const options = parse(args);
  if (!options) {
    process.stdout.write(help());
    return;
  }
  const rows = readCatCommands(readMain(options.main));
  const want = options.code?.toUpperCase();
  const lines = rows.filter(row => want === undefined || row.code === want).map(row =>
    `${String(row.index).padStart(3)}  ${row.code}  MAIN 0x${row.handler.toString(16).padStart(6, "0")}${row.stub ? "  stub" : ""}`);
  if (!lines.length) throw new Error(`no cat command ${quoted(options.code!)}`);
  process.stdout.write(lines.join("\n") + "\n");
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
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
