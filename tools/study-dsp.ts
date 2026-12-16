import { getSystemErrorMessage } from "node:util";
import { quoted } from "./map-source.ts";
import { summarizeStockDsp } from "./study-dsp-image.ts";

const program = "python -m ft891study";
const command = `${program} dsp`;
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

const syntax = () => usage(command, ["[-h]", "[--audit-cinit |", "--check-models MAIN |", "--decode DECODE]"], "dat");

function help(): string {
  const position = Math.min(23, Math.max(width - 20, 4));
  const indent = " ".repeat(position);
  const available = Math.max(width - position, 11);
  function entry(name: string, text: string): string {
    const lines: string[] = [];
    let line = "";
    for (const word of text.split(" ")) {
      if (line && line.length + 1 + word.length > available) {
        lines.push(line);
        line = "";
      }
      line += (line ? " " : "") + word;
    }
    lines.push(line);
    const label = `  ${name}`;
    return (label.length <= position - 2 ? label.padEnd(position) : `${label}\n${indent}`) + lines.join(`\n${indent}`);
  }
  return `${syntax()}\n\npositional arguments:\n${entry("dat", "stock AH065_V0205.dat file")}\n\noptions:\n` +
    `${entry("-h, --help", "show this help message and exit")}\n` +
    `${entry("--audit-cinit", "verify .cinit against mapped RAM extents and report counts and L2 hashes only")}\n` +
    `${entry("--check-models MAIN", "compare generated gains and decoded MAIN widths with initialized DSP tables")}\n` +
    `${entry("--decode DECODE", "write the decoded 256 KiB flat L2 RAM image to a new path outside any checkout")}\n`;
}

const flags = ["--help", "--audit-cinit", "--check-models", "--decode"] as const;
type Action = Exclude<typeof flags[number], "--help">;
const matches = (key: string) => key.startsWith("--") ? flags.filter(flag => flag.startsWith(key)) : [];
const isOption = (arg: string) => arg.startsWith("-h") || matches(arg.split("=", 1)[0]).length > 0 ||
  (arg.startsWith("-") && arg.length > 1 && !/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" "));

function inputPath(value: string): string {
  // Match pathlib's lexical spelling without normalizing '..' across symlinks.
  const root = value.startsWith("//") && !value.startsWith("///") ? "//" : value.startsWith("/") ? "/" : "";
  return (root + value.split("/").filter(part => part && part !== ".").join("/")) || ".";
}

type Selection = { flag: "--audit-cinit" } | { flag: Exclude<Action, "--audit-cinit">; path: string };

function parse(args: string[]): { dat: string; selection?: Selection } | undefined {
  const extra: string[] = [];
  let dat: string | undefined;
  let datIndex = -1;
  let selection: Selection | undefined;
  let literal = false;
  const invalid = (message: string): never => {
    throw new UsageError(`${syntax()}\n${command}: error: ${message}`);
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!literal && arg === "--") {
      literal = true;
      if (dat !== undefined && datIndex !== i - 1) extra.push(arg);
    } else if (!literal && isOption(arg)) {
      const [key, value] = arg.split(/=(.*)/s);
      const candidates = matches(key);
      if (candidates.length > 1) invalid(`ambiguous option: ${arg} could match ${candidates.join(", ")}`);
      const shortHelp = /^-h+(?:=([\s\S]*)|(-[\s\S]*))?/.exec(arg);
      const flag = shortHelp ? "--help" : candidates[0];
      let next: Selection | undefined;
      if (flag === "--help" || flag === "--audit-cinit") {
        const explicit = shortHelp ? shortHelp[1] ?? shortHelp[2] : value;
        if (explicit !== undefined) {
          invalid(`argument ${flag === "--help" ? "-h/--help" : flag}: ignored explicit argument ${quoted(explicit)}`);
        }
        if (flag === "--help") return;
        next = { flag };
      } else if (flag) {
        const optionValue = value ?? args[i + 1];
        if (optionValue === undefined || (value === undefined && isOption(optionValue))) {
          invalid(`argument ${flag}: expected one argument`);
        }
        if (value === undefined) i++;
        next = { flag, path: inputPath(optionValue) };
      }
      if (next) {
        if (selection && selection.flag !== next.flag) invalid(`argument ${next.flag}: not allowed with argument ${selection.flag}`);
        selection = next;
      } else extra.push(arg);
    } else if (dat === undefined) {
      dat = inputPath(arg);
      datIndex = i;
    } else extra.push(arg);
  }

  if (dat === undefined) return invalid("the following arguments are required: dat");
  if (extra.length) {
    throw new UsageError(`${usage(program, ["[-h]"], commands)}\n${program}: error: unrecognized arguments: ${extra.join(" ")}`);
  }
  return { dat, selection };
}

function diagnostic(error: unknown, filename?: string): string {
  if (!(error instanceof Error)) return String(error);
  if ("errno" in error && typeof error.errno === "number" && error.errno < 0) {
    const message = getSystemErrorMessage(error.errno);
    const directory = "code" in error && error.code === "EISDIR";
    const description = directory ? "Is a directory"
      : message === "i/o error" ? "Input/output error" : message[0].toUpperCase() + message.slice(1);
    const path = "path" in error && typeof error.path === "string" ? error.path : directory ? filename : undefined;
    return `[Errno ${-error.errno}] ${description}${path === undefined ? "" : `: ${quoted(path)}`}`;
  }
  return error.message;
}

async function run(args: string[]): Promise<void> {
  const options = parse(args);
  if (!options) {
    process.stdout.write(help());
    return;
  }
  const { dat, selection } = options;
  if (selection?.flag === "--audit-cinit") {
    const { auditStockDspCinit } = await import("./study-dsp-cinit.ts");
    console.log(auditStockDspCinit(dat));
  } else if (selection?.flag === "--check-models") {
    const { readStockDspCinit } = await import("./study-dsp-cinit.ts");
    const runtime = readStockDspCinit(dat);
    // Deliver the audit before reading MAIN, including when MAIN validation fails.
    await new Promise<void>((resolve, reject) => process.stdout.write(`${runtime.summary}\n`, error => error ? reject(error) : resolve()));
    const { readStockMain } = await import("./stock-main.ts");
    const { checkDspModels } = await import("./study-dsp-models.ts");
    try {
      console.log(checkDspModels(runtime.table, readStockMain(selection.path)));
    } catch (error) {
      throw new Error(diagnostic(error, selection.path));
    }
  } else {
    console.log(summarizeStockDsp(dat, selection?.path));
  }
}

if (import.meta.main) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exitCode = 2;
    } else {
      console.error(`study: ${diagnostic(error)}`);
      process.exitCode = 1;
    }
  }
}
