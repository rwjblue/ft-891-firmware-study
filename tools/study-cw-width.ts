import { spawnSync } from "node:child_process";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { delimiter } from "node:path";
import { getSystemErrorMessage } from "node:util";
import { quoted } from "./map-source.ts";
import { readStockMain } from "./stock-main.ts";
import { checkStudyExtras, reportStudyError, StudyUsageError, studyProgram } from "./study.ts";

const widthCount = 17;
const cwWords = 0x1f59e;
export const displayWords = 0x1f6f2;
// Immediate operands in the CW branch and the WDH-off selector, MAIN 01-10.
const displayBias = 0x1f6cf;
const normalDefault = 0x1f58f;
const narrowDefault = 0x1f59b;

export function widthReadings(image: Buffer): { bias: number; widths: number[]; normal: number; narrow: number } {
  if (image.length <= displayBias) throw new Error("image too small to hold CW width tables");
  const bias = image[displayBias];
  const displayStart = displayWords + 2 * bias;
  if (image.length < displayStart + 2 * widthCount) throw new Error("image too small to hold CW width tables");

  const widths = Array.from({ length: widthCount }, (_, i) => image.readUInt16BE(cwWords + 2 * i));
  if (widths.some((hz, i) => hz !== image.readUInt16BE(displayStart + 2 * i))) {
    throw new Error("standalone CW widths disagree with the display lookup");
  }
  const normal = image[normalDefault], narrow = image[narrowDefault];
  if (normal >= widthCount || narrow >= widthCount || normal === narrow) throw new Error("invalid WDH-off width codes");
  return { bias, widths, normal, narrow };
}

const command = `${studyProgram} cw-width`;
const columns = Number(process.env.COLUMNS);
const width = (Number.isInteger(columns) && columns > 0 ? columns : process.stdout.columns || 80) - 2;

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

const syntax = () => usage(command, ["[-h]", "[--assembly]"], "main");

function help(): string {
  const position = Math.min(14, Math.max(width - 20, 4));
  const indent = " ".repeat(position);
  const available = Math.max(width - position, 11);
  function entry(name: string, text: string): string {
    const lines: string[] = [];
    let line = "";
    for (const part of text.split(/(?<=\p{L}{2}-)(?=\p{L}{2})|(?<= )|(?= )/u)) {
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
    `${entry("-h, --help", "show this help message and exit")}\n` +
    `${entry("--assembly", "also show the selector and index helper using h8300-elf-objdump")}\n`;
}

function parse(args: string[], rootExtras: readonly string[]): { main: string; assembly: boolean } | undefined {
  const extra: string[] = [];
  let main: string | undefined;
  let mainIndex = -1;
  let assembly = false;
  let literal = false;
  const invalid = (message: string): never => {
    throw new StudyUsageError(`${syntax()}\n${command}: error: ${message}`);
  };

  for (const [i, arg] of args.entries()) {
    if (!literal) {
      if (arg === "--") {
        literal = true;
        if (main !== undefined && mainIndex !== i - 1) extra.push(arg);
        continue;
      }
      const [key, value] = arg.split(/=(.*)/s);
      const matches = key.startsWith("--") ? ["--help", "--assembly"].filter(flag => flag.startsWith(key)) : [];
      if (matches.length > 1) invalid(`ambiguous option: ${arg} could match ${matches.join(", ")}`);
      const shortHelp = /^-h+(?:=([\s\S]*)|(-[\s\S]*))?/.exec(arg);
      if (shortHelp || matches[0] === "--help") {
        const explicit = shortHelp ? shortHelp[1] ?? shortHelp[2] : value;
        if (explicit !== undefined) invalid(`argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        return;
      }
      if (matches[0] === "--assembly") {
        if (value !== undefined) invalid(`argument --assembly: ignored explicit argument ${quoted(value)}`);
        assembly = true;
        continue;
      }
      if (arg.startsWith("-") && arg.length > 1 && !/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" ")) {
        extra.push(arg);
        continue;
      }
    }
    if (main === undefined) {
      main = arg;
      mainIndex = i;
    } else extra.push(arg);
  }

  if (main === undefined) return invalid("the following arguments are required: main");
  checkStudyExtras(rootExtras, extra);
  // Match pathlib's lexical spelling without normalizing '..' across symlinks.
  const root = main.startsWith("//") && !main.startsWith("///") ? "//" : main.startsWith("/") ? "/" : "";
  main = (root + main.split("/").filter(part => part && part !== ".").join("/")) || ".";
  return { main, assembly };
}

function diagnostic(error: unknown, filename?: string): string {
  if (!(error instanceof Error)) return String(error);
  if ("errno" in error && typeof error.errno === "number" && error.errno < 0) {
    const message = getSystemErrorMessage(error.errno);
    const directory = "code" in error && error.code === "EISDIR";
    const description = directory ? "Is a directory"
      : message === "i/o error" ? "Input/output error" : message[0].toUpperCase() + message.slice(1);
    const path = "path" in error && typeof error.path === "string" ? error.path : filename;
    return `[Errno ${-error.errno}] ${description}${path === undefined ? "" : `: ${quoted(path)}`}`;
  }
  return error.message;
}

const objdump = "h8300-elf-objdump";
// Stop before the first data word and after the index helper's return.
const codeRanges = [[0x1f560, 0x1f59e], [0x1f6ca, 0x1f6d2]] as const;

export const CW_WIDTH_READER_ADDRESSES: Readonly<Record<string, number | readonly (readonly [number, number])[]>> = {
  CW_WORDS: cwWords,
  DISPLAY_WORDS: displayWords,
  DISPLAY_BIAS: displayBias,
  NORMAL_DEFAULT: normalDefault,
  NARROW_DEFAULT: narrowDefault,
  CODE_RANGES: codeRanges,
};

function findObjdump(): string {
  const path = process.env.PATH ?? "/usr/bin:/bin";
  for (const dir of path ? path.split(delimiter) : []) {
    const candidate = dir && !dir.endsWith("/") ? `${dir}/${objdump}` : dir + objdump;
    try {
      accessSync(candidate, constants.X_OK);
      if (!statSync(candidate).isDirectory()) return candidate;
    } catch {
      // An unusable entry does not hide a later executable on PATH.
    }
  }
  throw new Error("install the optional toolchain with 'mise -E h8 install'");
}

function showAssembly(main: string): void {
  const tool = findObjdump();
  for (const [start, end] of codeRanges) {
    const args = ["-D", "-b", "binary", "-m", "h8300sx", "--no-show-raw-insn",
      `--start-address=${start}`, `--stop-address=${end}`, realpathSync.native(main)];
    const result = spawnSync(tool.includes("/") ? tool : `./${tool}`, args, { stdio: "inherit", shell: false });
    if (result.error) throw new Error(diagnostic(result.error, tool));
    if (result.status !== 0) {
      const call = `[${[tool, ...args].map(quoted).join(", ")}]`;
      const reason = result.signal ? `died with <Signals.${result.signal}: ${osConstants.signals[result.signal]}>`
        : `returned non-zero exit status ${result.status}`;
      throw new Error(`Command '${call}' ${reason}.`);
    }
  }
}

async function run(args: string[], rootExtras: readonly string[]): Promise<void> {
  const options = parse(args, rootExtras);
  if (!options) {
    process.stdout.write(help());
    return;
  }
  let image: Buffer;
  try {
    image = readStockMain(options.main);
  } catch (error) {
    const path = error instanceof Error && "code" in error && error.code === "EISDIR" ? options.main : undefined;
    throw new Error(diagnostic(error, path));
  }
  const { bias, widths, normal, narrow } = widthReadings(image);
  const rows = widths.map((hz, i) => {
    const role = i === normal ? "  normal" : i === narrow ? "  narrow" : "";
    return `${String(i).padStart(4)}  ${String(hz).padStart(10)}${role}`;
  });
  const report = `${widths.length} CW widths agree; display index = CW code + ${bias}\n` +
    `Code  Width (Hz)  WDH-off fallback\n${rows.join("\n")}\n`;
  // Flush the report before looking up the optional tool or sharing stdout with it.
  await new Promise<void>((resolve, reject) => process.stdout.write(report, error => error ? reject(error) : resolve()));
  if (options.assembly) showAssembly(options.main);
}

export async function runStudyCwWidth(args: string[], rootExtras: readonly string[] = []): Promise<void> {
  try {
    await run(args, rootExtras);
  } catch (error) {
    reportStudyError(error, diagnostic);
  }
}

if (import.meta.main) await runStudyCwWidth(process.argv.slice(2));
