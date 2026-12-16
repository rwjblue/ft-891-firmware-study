import { resolve } from "node:path";
import { getSystemErrorMessage } from "node:util";
import { loadStockProfile } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { readStockInventory } from "./stock-zip.ts";

const program = "python -m ft891study";
const command = `${program} inventory`;
const commands = "{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...";
const columns = Number(process.env.COLUMNS);
const width = (Number.isInteger(columns) && columns > 0 ? columns : process.stdout.columns || 80) - 2;

class UsageError extends Error {}

function usage(prog: string, positional: string): string {
  const prefix = `usage: ${prog}`;
  const full = `${prefix} [-h] ${positional}`;
  if (full.length <= width) return full;
  if (prefix.length <= 0.75 * width) return `${prefix} [-h]\n${" ".repeat(prefix.length + 1)}${positional}`;
  const indent = "       ";
  return `${prefix}\n${indent}[-h]${indent.length + 5 + positional.length <= width ? " " : `\n${indent}`}${positional}`;
}

function help(): string {
  const label = "  -h, --help";
  const indent = Math.min(14, Math.max(width - 20, 4));
  const limit = Math.max(width - indent, 11);
  const lines: string[] = [];
  let line = "";
  for (const word of "show this help message and exit".split(" ")) {
    if (line && line.length + 1 + word.length > limit) {
      lines.push(line);
      line = "";
    }
    line += (line ? " " : "") + word;
  }
  lines.push(line);
  const detail = lines.map(line => " ".repeat(indent) + line);
  if (label.length <= indent - 2) detail[0] = label.padEnd(indent) + lines[0];
  else detail.unshift(label);
  return `${usage(command, "zip")}\n\npositional arguments:\n  zip\n\noptions:\n${detail.join("\n")}\n`;
}

function parse(args: string[]): string | undefined {
  let zip: string | undefined;
  let literal = false;
  let pathIndex = -1;
  const unknown: string[] = [];
  for (const [i, arg] of args.entries()) {
    if (!literal && arg === "--") {
      literal = true;
      if (zip !== undefined && pathIndex !== i - 1) unknown.push(arg);
      continue;
    }
    if (!literal && arg.startsWith("-") && arg.length > 1) {
      const [flag, value] = arg.split(/=(.*)/s);
      // argparse allows abbreviations and clustered short help flags.
      if (arg.startsWith("-h") || (flag.startsWith("--") && "--help".startsWith(flag))) {
        const tail = arg.startsWith("-h") ? arg.replace(/^-h+/, "") : "";
        const explicit = arg.startsWith("-h")
          ? tail.startsWith("=") ? tail.slice(1) : tail.startsWith("-") ? tail : undefined
          : value;
        if (explicit !== undefined) {
          throw new UsageError(`${usage(command, "zip")}\n${command}: error: argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        }
        return;
      }
      if (!/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" ")) {
        unknown.push(arg);
        continue;
      }
    }
    if (zip === undefined) {
      zip = arg;
      pathIndex = i;
    } else unknown.push(arg);
  }
  if (zip === undefined) throw new UsageError(`${usage(command, "zip")}\n${command}: error: the following arguments are required: zip`);
  if (unknown.length) throw new UsageError(`${usage(program, commands)}\n${program}: error: unrecognized arguments: ${unknown.join(" ")}`);
  // Match pathlib without collapsing '..' across symlinks.
  const root = zip.startsWith("//") && !zip.startsWith("///") ? "//" : zip.startsWith("/") ? "/" : "";
  return (root + zip.split("/").filter(part => part && part !== ".").join("/")) || ".";
}

function diagnostic(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ("syscall" in error && "errno" in error && typeof error.errno === "number" && error.errno < 0) {
    const message = getSystemErrorMessage(error.errno);
    const description = message === "i/o error" ? "Input/output error" : message[0].toUpperCase() + message.slice(1);
    const path = "path" in error && typeof error.path === "string" ? `: ${quoted(error.path)}` : "";
    return `[Errno ${-error.errno}] ${description}${path}`;
  }
  return error.message;
}

if (import.meta.main) {
  try {
    const zip = parse(process.argv.slice(2));
    if (zip === undefined) process.stdout.write(help());
    else {
      const rows = await readStockInventory(zip, loadStockProfile(resolve(import.meta.dirname, "..")));
      process.stdout.write(rows.map(row => row.report).join("\n") + "\n");
      if (!rows.every(row => row.matches)) process.exitCode = 1;
    }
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
