import { resolve } from "node:path";
import { columns, coverage, evidence, loadMaps } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";

const boards = ["MAIN", "PANEL", "DSP"];
const program = "python -m ft891study";
const boardFlag = `--board {${boards.join(",")}}`;
const evidenceFlag = `--evidence {${evidence.join(",")}}`;

// Keep the existing argparse usage and diagnostics while both CLIs ship.
function wrap(prefix: string, parts: string[]): string {
  const width = (Number(process.env.COLUMNS) || process.stdout.columns || 80) - 2;
  const lines: string[] = [];
  let line = prefix;
  for (const part of parts) {
    const gap = line.endsWith("-") ? "" : " ";
    if (line !== prefix && line.length + gap.length + part.length > width) {
      lines.push(line);
      line = " ".repeat(prefix.length + 1) + part;
    } else {
      line += gap + part;
    }
  }
  return [...lines, line].join("\n");
}

function usage(): string {
  return wrap(`usage: ${program} map`, ["[-h]", `[${boardFlag}]`, `[${evidenceFlag} |`, "--coverage]"]);
}

function help(): string {
  return `${usage()}

options:
  -h, --help            show this help message and exit
  ${boardFlag}
                        show one board
  ${evidenceFlag}
                        show rows with this evidence
${wrap("  --coverage           ", "summarize evidence counts and non-erased flash coverage".split(/ |(?<=-)/))}
`;
}

class UsageError extends Error {}

interface Options {
  board?: string;
  evidence?: string;
  coverage: boolean;
}

function parseOptions(args: string[]): Options | undefined {
  const options: Options = { coverage: false };
  const unknown: string[] = [];
  const flags = ["--help", "--board", "--evidence", "--coverage"];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      unknown.push(...args.slice(i));
      break;
    }
    const [key, value] = arg.split(/=(.*)/s);
    const matches = key.startsWith("--") ? flags.filter(name => name.startsWith(key)) : [];
    if (matches.length > 1) {
      throw new UsageError(`${usage()}\n${program} map: error: ambiguous option: ${arg} could match ${matches.join(", ")}`);
    }
    const flag = key.startsWith("-h") ? "--help" : matches[0];
    if (!flag) {
      unknown.push(arg);
      continue;
    }
    const name = flag === "--help" ? "-h/--help" : flag;
    function invalid(message: string): never {
      throw new UsageError(`${usage()}\n${program} map: error: argument ${name}: ${message}`);
    }
    if (flag === "--help" || flag === "--coverage") {
      if (value !== undefined) invalid(`ignored explicit argument ${quoted(value)}`);
      if (flag === "--help") return;
      if (options.evidence) invalid("not allowed with argument --evidence");
      options.coverage = true;
      continue;
    }
    const choice = value ?? args[++i];
    if (choice === undefined || (value === undefined && /^-./.test(choice) && !/^-\.?\d/.test(choice) && !choice.includes(" "))) {
      invalid("expected one argument");
    }
    const choices = flag === "--board" ? boards : evidence;
    if (!choices.includes(choice)) invalid(`invalid choice: ${quoted(choice)} (choose from ${choices.map(quoted).join(", ")})`);
    if (flag === "--board") {
      options.board = choice;
    } else {
      if (options.coverage) invalid("not allowed with argument --coverage");
      options.evidence = choice;
    }
  }
  if (unknown.length) {
    const commands = "{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...";
    const top = wrap(`usage: ${program}`, ["[-h]", commands]);
    throw new UsageError(`${top}\n${program}: error: unrecognized arguments: ${unknown.join(" ")}`);
  }
  return options;
}

function percent(mapped: bigint, available: bigint): string {
  if (!available) return "";
  const value = Number(mapped) / Number(available) * 100;
  // Only odd eighths are binary-exact half-cent ties. Python rounds those
  // to an even hundredth; toFixed alone would always round up.
  const rounded = value * 8 % 2 === 1 ? Math.round(value * 50) / 50 : value;
  return ` (${rounded.toFixed(2)}%)`;
}

function report(options: Options): string {
  // Validate every board, including unselected rows, before emitting anything.
  const tables = loadMaps(resolve(import.meta.dirname, "../.."));
  const lines = options.coverage ? [] : [["board", "version", ...columns].join("\t")];
  for (const table of tables) {
    const { board, version } = table;
    if (options.board && board !== options.board) continue;
    if (options.coverage) {
      const { counts, mapped, available } = coverage(table);
      lines.push(`${board} ${version}: ${mapped}/${available} flash bytes mapped${percent(mapped, available)}`);
      lines.push("  " + evidence.map(tag => `${tag}=${counts[tag]}`).join("  "));
    } else {
      for (const row of table.rows) {
        if (options.evidence && row.evidence !== options.evidence) continue;
        lines.push([board, version, `0x${row.address.toString(16)}`, row.size || "", row.kind,
          row.name, row.evidence, row.source, row.note].join("\t"));
      }
    }
  }
  return lines.length ? lines.join("\n") + "\n" : "";
}

if (import.meta.main) {
  try {
    const options = parseOptions(process.argv.slice(2));
    process.stdout.write(options ? report(options) : help());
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
