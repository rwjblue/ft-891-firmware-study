import { statSync } from "node:fs";
import { quoted } from "./map-source.ts";

// Keep the plain argparse spelling while the independent Python CLI ships.
export const studyProgram = "python -m ft891study";

interface StudyCommand {
  name: string;
  help: string;
  standalone?: true;
  run: (args: string[], rootExtras: readonly string[]) => void | Promise<void>;
}

// Literal, lazy imports keep root help and FRAM independent of npm packages.
const commands: readonly StudyCommand[] = [
  { name: "fram-verify", help: "check one or compare two private 32 KiB FRAM dumps offline", standalone: true,
    run: async (args, extra) => (await import("./study-fram-verify.ts")).runStudyFramVerify(args, extra) },
  { name: "fram-diff", help: "compare a live 32 KiB FRAM dump against a backup by region offline", standalone: true,
    run: async (args, extra) => (await import("./study-fram-diff.ts")).runStudyFramDiff(args, extra) },
  { name: "inventory", help: "check the stock update ZIP and its three images",
    run: async (args, extra) => (await import("./study-inventory.ts")).runStudyInventory(args, extra) },
  { name: "menus", help: "list stock MAIN's numbered menu records",
    run: async (args, extra) => (await import("./study-panel-ui.ts")).runStudyPanelUi("menus", args, extra) },
  { name: "functions", help: "list stock MAIN's front-panel function records",
    run: async (args, extra) => (await import("./study-panel-ui.ts")).runStudyPanelUi("functions", args, extra) },
  { name: "cat", help: "list stock MAIN's CAT commands and handler addresses",
    run: async (args, extra) => (await import("./study-cat.ts")).runStudyCat(args, extra) },
  { name: "dsp", help: "inspect or decode the stock DSP 02-05 TI C674x boot table (.dat)",
    run: async (args, extra) => (await import("./study-dsp.ts")).runStudyDsp(args, extra) },
  { name: "cw-width", help: "cross-check the two CW width lookups",
    run: async (args, extra) => (await import("./study-cw-width.ts")).runStudyCwWidth(args, extra) },
  { name: "map", help: "list the checked-in firmware addresses or report coverage",
    run: async (args, extra) => (await import("./study-map.ts")).runStudyMap(args, extra) },
  { name: "progress", help: "summarize map coverage and static decompilation milestones across all boards",
    run: async (args, extra) => (await import("./study-progress.ts")).runStudyProgress(args, true, extra) },
];

const choices = `{${commands.map(({ name }) => name).join(",")}}`;
const columns = process.env.COLUMNS?.trim() ?? "";
const width = ((/^\+?\d(?:_?\d)*$/.test(columns) && Number(columns.replaceAll("_", ""))) || process.stdout.columns || 80) - 2;

function usage(): string {
  const prefix = `usage: ${studyProgram}`;
  const positional = `${choices} ...`;
  const full = `${prefix} [-h] ${positional}`;
  if (full.length <= width) return full;
  if (prefix.length <= 0.75 * width) return `${prefix} [-h]\n${" ".repeat(prefix.length + 1)}${positional}`;
  return `${prefix}\n       [-h]${width >= 12 + positional.length ? " " : "\n       "}${positional}`;
}

// Argparse wraps prose (including hyphenated words), but keeps the usage
// choices and action labels intact even on a very narrow terminal.
function wrap(text: string, limit: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let part of text.split(/(?<=\p{L}{2}-)(?=\p{L}{2})|(?<= )|(?= )/u)) {
    while (part.length > limit) {
      const remaining = limit - line.length;
      lines.push((line + part.slice(0, remaining)).trimEnd());
      part = part.slice(remaining);
      line = "";
    }
    if (line && line.length + part.length > limit) {
      lines.push(line.trimEnd());
      line = "";
    }
    if (line || part !== " ") line += part;
  }
  if (line) lines.push(line.trimEnd());
  return lines;
}

function help(): string {
  const position = Math.min(24, Math.max(width - 20, 4));
  const indent = " ".repeat(position);
  function entry(label: string, text: string): string {
    const prefix = label.length <= position - 2 ? label.padEnd(position) : `${label}\n${indent}`;
    return prefix + wrap(text, Math.max(width - position, 11)).join(`\n${indent}`);
  }
  return `${usage()}\n\n${wrap("Command-line interface for the study; all inputs are opened read-only.", Math.max(width, 11)).join("\n")}

positional arguments:
  ${choices}
${commands.map(command => entry(`    ${command.name}`, command.help)).join("\n")}

options:
${entry("  -h, --help", "show this help message and exit")}
`;
}

export class StudyUsageError extends Error {}

function invalid(message: string): never {
  throw new StudyUsageError(`${usage()}\n${studyProgram}: error: ${message}`);
}

export function checkStudyExtras(rootExtras: readonly string[], commandExtras: string[]): void {
  const extras = [...rootExtras, ...commandExtras];
  if (extras.length) invalid(`unrecognized arguments: ${extras.join(" ")}`);
}

export function reportStudyError(error: unknown, diagnostic = (error: unknown) => error instanceof Error ? error.message : String(error)): void {
  if (error instanceof StudyUsageError) {
    console.error(error.message);
    process.exitCode = 2;
  } else {
    console.error(`study: ${diagnostic(error)}`);
    process.exitCode = 1;
  }
}

function hasSetup(): boolean {
  try {
    return statSync("node_modules/@ltd/j-toml/package.json").isFile();
  } catch {
    return false;
  }
}

async function dispatchStudy(args: string[]): Promise<void> {
  const extra: string[] = [];
  let literal = false;
  for (const [index, arg] of args.entries()) {
    if (!literal) {
      if (arg === "--") {
        literal = true;
        continue;
      }
      const [key, value] = arg.split(/=(.*)/s);
      const shortHelp = /^-h+(?:=([\s\S]*)|(-[\s\S]*))?/.exec(arg);
      if (shortHelp || (key.startsWith("--") && "--help".startsWith(key))) {
        const explicit = shortHelp ? shortHelp[1] ?? shortHelp[2] : value;
        if (explicit !== undefined) invalid(`argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        process.stdout.write(help());
        return;
      }
      if (arg.startsWith("-") && arg.length > 1 && !/^-\.?\p{Nd}/u.test(arg) && !arg.includes(" ")) {
        extra.push(arg);
        continue;
      }
    }
    const command = commands.find(({ name }) => name === arg);
    if (!command) invalid(`argument command: invalid choice: ${quoted(arg)} (choose from ${commands.map(({ name }) => quoted(name)).join(", ")})`);
    if (!command.standalone && !hasSetup()) {
      console.error("Missing Node dependencies. Run mise run setup first.");
      process.exitCode = 1;
      return;
    }
    // Let the subparser handle help and usage errors before reporting leftover
    // root options, but never run the action with any leftover arguments.
    await command.run(args.slice(index + 1), extra);
    return;
  }
  invalid("the following arguments are required: command");
}

if (import.meta.main) void dispatchStudy(process.argv.slice(2)).catch(reportStudyError);
