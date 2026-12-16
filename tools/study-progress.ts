import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { coverage, evidence, loadMaps, loadStockProfile } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { loadSnapshots, progressComponents, type ProgressSnapshot } from "./study-progress-snapshot.ts";
import { updateProgressFromExport } from "./study-progress-update.ts";

const boards = ["MAIN", "DSP", "PANEL"];
const program = "python -m ft891study";
const boardFlag = `--board {${boards.join(",")}}`;
const updateFlag = "--update-from UPDATE_FROM";
const commands = "{fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...";
const width = (Number(process.env.COLUMNS) || process.stdout.columns || 80) - 2;

class UsageError extends Error {}

function usage(command: string, flags: string[], positional?: string): string {
  const prefix = `usage: ${command}`;
  const options = ["[-h]", ...flags];
  const parts = positional ? [...options, positional] : options;
  const full = `${prefix} ${parts.join(" ")}`;
  if (full.length <= width) return full;
  const lines: string[] = [];
  const long = prefix.length > 0.75 * width;
  const indent = " ".repeat(long ? 7 : prefix.length + 1);
  let line = prefix;
  if (long) {
    lines.push(prefix);
    line = indent;
  }
  for (const part of parts) {
    const space = line.endsWith(" ") ? "" : " ";
    if (line !== indent && (line.length + space.length + part.length > width || (!long && part === positional))) {
      lines.push(line);
      line = indent;
    }
    line += (line === indent ? "" : space) + part;
  }
  return [...lines, line].join("\n");
}

function help(allowUpdate: boolean): string {
  const synopsis = allowUpdate ? usage(`${program} progress`, [`[${boardFlag}]`, `[${updateFlag}]`])
    : usage("node tools/study-progress.ts", [`[${boardFlag}]`]);
  const description = allowUpdate ? "" : "Summarize public map coverage and static milestones (read-only).\n\n";
  const options = [["-h, --help", "show this help message and exit"],
    [boardFlag, allowUpdate ? "show or update one board" : "show one board"]];
  if (allowUpdate) options.push([updateFlag, "refresh data/progress/*.toml from a private decomp-export directory"]);
  const position = Math.min(24, Math.max(width - 20, 4));
  const available = Math.max(width - position, 11);
  const indent = " ".repeat(position);
  const lines = options.map(([flag, text]) => {
    const wrapped: string[] = [];
    while (text.length > available) {
      const head = text.slice(0, available + 1);
      const end = Math.max(head.lastIndexOf(" "), head.slice(0, available).lastIndexOf("-") + 1) || available;
      wrapped.push(text.slice(0, end));
      text = text.slice(end).trimStart();
    }
    wrapped.push(text);
    const label = `  ${flag}`;
    return (label.length <= position - 2 ? label.padEnd(position) : `${label}\n${indent}`) + wrapped.join(`\n${indent}`);
  });
  return `${synopsis}\n\n${description}options:\n${lines.join("\n")}\n`;
}

function parseOptions(args: string[], allowUpdate: boolean): { board?: string; updateFrom?: string } | undefined {
  const flags = ["--help", "--board", "--update-from"];
  const unknown: string[] = [];
  let board: string | undefined;
  let updateFrom: string | undefined;
  // Match the existing study command's argparse errors and option abbreviations.
  function invalid(message: string): never {
    const command = `${program} progress`;
    throw new UsageError(`${usage(command, [`[${boardFlag}]`, `[${updateFlag}]`])}\n${command}: error: ${message}`);
  }
  function isOption(value: string): boolean {
    const [key] = value.split("=", 1);
    return value === "--" || key.startsWith("-h") || (key.startsWith("--") && flags.some(flag => flag.startsWith(key)))
      || (/^-./s.test(value) && !/^-\.?\d/.test(value) && !value.includes(" "));
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      unknown.push(...args.slice(i));
      break;
    }
    const [key, value] = arg.split(/=(.*)/s);
    const matches = key.startsWith("--") ? flags.filter(flag => flag.startsWith(key)) : [];
    if (matches.length > 1) invalid(`ambiguous option: ${arg} could match ${matches.join(", ")}`);
    const flag = key.startsWith("-h") ? "--help" : matches[0];
    if (flag === "--help") {
      const explicit = key === "-h" || key.startsWith("--") ? value : arg[2] === "-" ? arg.slice(2) : undefined;
      if (explicit !== undefined) invalid(`argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
      return;
    }
    if (flag === "--update-from" && !allowUpdate) {
      throw new UsageError("study progress: read-only; use mise run study progress --update-from PATH to refresh snapshots");
    }
    if (flag !== "--board" && flag !== "--update-from") {
      unknown.push(arg);
      continue;
    }
    const argument = value ?? args[++i];
    if (argument === undefined || (value === undefined && isOption(argument))) {
      invalid(`argument ${flag}: expected one argument`);
    }
    if (flag === "--update-from") updateFrom = argument;
    else if (boards.includes(argument)) board = argument;
    else invalid(`argument --board: invalid choice: ${quoted(argument)} (choose from ${boards.map(quoted).join(", ")})`);
  }
  if (unknown.length) {
    throw new UsageError(`${usage(program, [], commands)}\n${program}: error: unrecognized arguments: ${unknown.join(" ")}`);
  }
  return { board, updateFrom };
}

const grouped = new Intl.NumberFormat("en-US").format;

function percent(part: bigint, whole: bigint): string {
  const value = whole ? Number(part) / Number(whole) * 100 : 0;
  // At one decimal the only binary-exact ties end in .25 or .75.
  // Python rounds to even, unlike toFixed's round up at .25.
  const rounded = value % 1 === 0.25 ? Math.floor(value * 10) / 10 : value;
  return `${rounded.toFixed(1)}%`;
}

function snapshotLines(snapshot: ProgressSnapshot, mapSha256: string): string[] {
  const { counts, bytes, references: refs } = snapshot;
  const freshness = snapshot.mapSha256 === mapSha256 ? "matches current map"
    : `milestone ${[...snapshot.studyCommit].slice(0, 8).join("")}; map updated since`;
  const truncation = counts.truncated === undefined ? "truncation not measured" : `${counts.truncated} truncated`;
  const lines = [
    `  static snapshot (${freshness}, Ghidra ${snapshot.ghidraVersion}):`,
    `    decompile health: ${grouped(counts.ok)}/${grouped(counts.functions)} ok `
      + `(${truncation}, ${counts.failed} failed, ${counts.timeout} timeout, ${counts.warnings} warnings)`,
  ];
  if (counts.inline_call_sites !== undefined) {
    if (counts.inline_switch_sites === undefined || counts.inline_handler_entries === undefined) {
      throw new Error("[counts] inline_call_sites requires inline_switch_sites and inline_handler_entries");
    }
    lines.push(`    inline switches:  ${counts.inline_call_sites} call sites, `
      + `${counts.inline_switch_sites} switches recovered, ${grouped(counts.inline_handler_entries)} handler entries`);
  }
  lines.push(
    `    functions named:  ${grouped(counts.map_named)}/${grouped(counts.functions)} `
      + `(${percent(counts.map_named, counts.functions)}); `
      + `${grouped(bytes.map_named_functions)}/${grouped(bytes.functions)} function bytes `
      + `(${percent(bytes.map_named_functions, bytes.functions)})`,
    `    high-fan-in (>=${counts.top_called_min_callers} callers): `
      + `${counts.top_called_named}/${counts.top_called_total} named (${percent(counts.top_called_named, counts.top_called_total)})`,
    `    call edges named: ${grouped(refs.function_named)}/${grouped(refs.function_total)} `
      + `(${percent(refs.function_named, refs.function_total)})`,
    `    unique refs:      I/O ${refs.io_named}/${refs.io_total} (${percent(refs.io_named, refs.io_total)}), `
      + `RAM ${refs.ram_named}/${refs.ram_total} (${percent(refs.ram_named, refs.ram_total)}), `
      + `flash ${refs.flash_named}/${refs.flash_total} (${percent(refs.flash_named, refs.flash_total)})`,
    `    undefined flash:  ${grouped(bytes.undefined)}/${grouped(bytes.used)} used bytes `
      + `(${percent(bytes.undefined, bytes.used)}; ${counts.undefined_ranges} ranges)`,
  );
  return lines;
}

export function formatProgress(root: string, board?: string): string {
  const profile = loadStockProfile(root);
  const components = progressComponents(profile);
  // Validate all maps and snapshots before filtering or emitting any output.
  const tables = statSync(join(root, "data/map"), { throwIfNoEntry: false })?.isDirectory() ? loadMaps(root, profile) : [];
  const snapshots = loadSnapshots(root, components);
  const blocks: string[] = [];
  for (const entry of components) {
    if (board && board !== entry.board) continue;
    const lines = [`${entry.board} ${entry.version}`];
    const table = tables.findLast(item => item.board === entry.board);
    if (!table) {
      if (!entry.name || entry.bytes === undefined) throw new Error(`missing stock file details for ${entry.board}`);
      lines.push(`  stock file: ${entry.name} (${grouped(entry.bytes)} B) — not decoded yet`,
        "  status: no address map, Ghidra board profile, or decomp snapshot yet");
    } else {
      const { counts, mapped, available } = coverage(table);
      lines.push(`  public map: ${grouped(mapped)}/${grouped(available)} used flash bytes mapped (${percent(mapped, available)})`,
        "  evidence rows: " + evidence.map(tag => `${tag}=${counts[tag]}`).join("  "));
      const snapshot = snapshots.get(entry.board);
      if (snapshot) lines.push(...snapshotLines(snapshot, table.mapSha256));
      else lines.push("  static snapshot: none checked in");
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}

function diagnostic(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if ("path" in error && typeof error.path === "string" && "code" in error) {
    if (error.code === "ENOENT") return `[Errno 2] No such file or directory: ${quoted(error.path)}`;
    if (error.code === "EACCES") return `[Errno 13] Permission denied: ${quoted(error.path)}`;
  }
  return error.message;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const allowUpdate = args[0] === "--allow-update";
    if (allowUpdate) args.shift();
    const options = parseOptions(args, allowUpdate);
    const root = resolve(import.meta.dirname, "..");
    if (!options) process.stdout.write(help(allowUpdate));
    else if (options.updateFrom === undefined) process.stdout.write(formatProgress(root, options.board) + "\n");
    else process.stdout.write(updateProgressFromExport(root, options.updateFrom, options.board)
      .map(path => `Updated ${path}\n`).join(""));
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
