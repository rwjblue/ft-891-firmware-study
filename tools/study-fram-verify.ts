import { hash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";
import { getSystemErrorMessage } from "node:util";
import { quoted } from "./map-source.ts";

const { FRAM_SIZE, verifyFramDump }: {
  FRAM_SIZE: number;
  verifyFramDump(bytes: Uint8Array): Promise<{ size: number; sha256: string; arenaUsedBytes: number; arenaSize: number }>;
} = await import(new URL("../site/web/fram_backup.js", import.meta.url).href);

const program = "python -m ft891study";
const command = `${program} fram-verify`;
const columns = Number(process.env.COLUMNS);
const width = (Number.isInteger(columns) && columns > 0 ? columns : process.stdout.columns || 80) - 2;

class UsageError extends Error {}

function wrap(parts: string[], indent: string, limit: number): string[] {
  const lines: string[] = [];
  let line = indent;
  for (const part of parts) {
    if (line !== indent && line.length + 1 + part.length > limit) {
      lines.push(line);
      line = indent;
    }
    line += (line === indent ? "" : " ") + part;
  }
  return [...lines, line];
}

function usage(prog: string, positionals: string[]): string {
  const prefix = `usage: ${prog}`;
  const full = `${prefix} [-h] ${positionals.join(" ")}`;
  if (full.length <= width) return full;
  if (prefix.length <= 0.75 * width) {
    return [`${prefix} [-h]`, ...wrap(positionals, " ".repeat(prefix.length + 1), width)].join("\n");
  }
  const indent = "       ";
  const lines = wrap(["[-h]", ...positionals], indent, width);
  return [prefix, ...(lines.length === 1 ? lines : [`${indent}[-h]`, ...wrap(positionals, indent, width)])].join("\n");
}

const framUsage = () => usage(command, ["first", "[second]"]);

function help(): string {
  const position = Math.min(14, Math.max(width - 20, 4));
  const label = "  -h, --help";
  const lines = wrap("show this help message and exit".split(" "), " ".repeat(position), Math.max(width, position + 11));
  if (label.length <= position - 2) lines[0] = label.padEnd(position) + lines[0].slice(position);
  else lines.unshift(label);
  return `${framUsage()}\n\npositional arguments:\n  first\n  second\n\noptions:\n${lines.join("\n")}\n`;
}

// Python's Path removes redundant slashes and dots, but must not collapse `..` across a symlink.
function capturePath(arg: string): string {
  const root = arg.startsWith("//") && !arg.startsWith("///") ? "//" : arg.startsWith("/") ? "/" : "";
  return (root + arg.split("/").filter(part => part && part !== ".").join("/")) || ".";
}

type CapturePaths = [first: string, second?: string];

function parseArgs(args: string[]): CapturePaths | undefined {
  const files: string[] = [];
  const unknown: string[] = [];
  let literal = false;
  let lastFile = -1;
  // Match argparse's two positionals, abbreviated --help and error precedence.
  for (const [i, arg] of args.entries()) {
    if (!literal && arg === "--") {
      literal = true;
      if (files.length === 2 && lastFile !== i - 1) unknown.push(arg);
      continue;
    }
    if (!literal && arg.startsWith("-") && arg.length > 1) {
      const [flag, value] = arg.split(/=(.*)/s);
      if (arg.startsWith("-h") || (flag.startsWith("--") && "--help".startsWith(flag))) {
        let explicit: string | undefined = value;
        if (arg.startsWith("-h") && flag !== "-h") {
          const tail = arg.replace(/^-h+/, "");
          explicit = tail.startsWith("=") ? tail.slice(1) : tail.startsWith("-") ? tail : undefined;
        }
        if (explicit !== undefined) {
          throw new UsageError(`${framUsage()}\n${command}: error: argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        }
        return;
      }
      // argparse treats negative-number-like and space-containing tokens as paths.
      if (!/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" ")) {
        unknown.push(arg);
        continue;
      }
    }
    if (files.length === 2) unknown.push(arg);
    else {
      files.push(capturePath(arg));
      lastFile = i;
    }
  }
  if (!files.length) {
    throw new UsageError(`${framUsage()}\n${command}: error: the following arguments are required: first`);
  }
  if (unknown.length) {
    const top = usage(program, ["{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ..."]);
    throw new UsageError(`${top}\n${program}: error: unrecognized arguments: ${unknown.join(" ")}`);
  }
  return [files[0], files[1]];
}

function readFramDump(path: string, first?: BigIntStats): { bytes: Buffer; stat: BigIntStats } {
  const regularFileError = "expected a regular FRAM dump file";
  function check(stat: BigIntStats) {
    if (first && stat.dev === first.dev && stat.ino === first.ino) {
      throw new Error("supply two separate captures, not the same file");
    }
    if (!stat.isFile()) throw new Error(regularFileError);
  }

  let pathStat: BigIntStats;
  try {
    pathStat = statSync(path, { bigint: true });
  } catch (error) {
    // Python checks is_file() on the first path, but samefile() stats the second first.
    if (first) throw error;
    throw new Error(regularFileError);
  }
  check(pathStat);

  // Check the opened file too; a path replaced by a FIFO must not block open or reach read.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    check(stat);
    const bytes = Buffer.alloc(FRAM_SIZE + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== FRAM_SIZE) throw new Error(`expected exactly ${FRAM_SIZE} bytes per FRAM dump`);
    return { bytes: bytes.subarray(0, length), stat };
  } finally {
    closeSync(fd);
  }
}

async function report([first, second]: CapturePaths): Promise<string> {
  const { bytes, stat } = readFramDump(first);
  let comparison = "single dump; pre-flash pair NOT verified";
  if (second !== undefined) {
    const other = readFramDump(second, stat).bytes;
    if (hash("sha256", bytes) !== hash("sha256", other) || !bytes.equals(other)) {
      throw new Error("FRAM dumps differ; repeat both captures");
    }
    comparison = "pair matches byte for byte";
  }

  const { size, sha256, arenaUsedBytes, arenaSize } = await verifyFramDump(bytes).catch((error: Error) => {
    // The browser capitalizes the verifier's diagnostics; the study CLI does not.
    throw new Error(error.message[0].toLowerCase() + error.message.slice(1));
  });
  return `${size} bytes; SHA-256 ${sha256}; ${comparison}\n`
    + "Alignment and user settings signatures OK; 302-byte alignment table populated\n"
    + `Patch arena 0x556a..0x7fff: ${arenaUsedBytes}/${arenaSize} bytes outside 0x00/0xff\n`;
}

function diagnostic(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ("errno" in error && typeof error.errno === "number" && error.errno < 0) {
    const message = getSystemErrorMessage(error.errno);
    const path = "path" in error && typeof error.path === "string" ? `: ${quoted(error.path)}` : "";
    const description = message === "i/o error" ? "Input/output error" : message[0].toUpperCase() + message.slice(1);
    return `[Errno ${-error.errno}] ${description}${path}`;
  }
  return error.message;
}

if (import.meta.main) {
  try {
    const files = parseArgs(process.argv.slice(2));
    process.stdout.write(files ? await report(files) : help());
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
