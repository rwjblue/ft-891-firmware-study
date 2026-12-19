import { closeSync, constants, fstatSync, openSync, readSync, statSync, type BigIntStats } from "node:fs";
import { getSystemErrorMessage } from "node:util";
import { quoted } from "./map-source.ts";
import { checkStudyExtras, reportStudyError, StudyUsageError, studyProgram } from "./study.ts";

const { FRAM_SIZE }: { FRAM_SIZE: number } = await import(
  new URL("../site/web/fram_backup.js", import.meta.url).href
);

interface DiffResult {
  liveSha256: string;
  targetSha256: string;
  identical: boolean;
  unitFingerprint: {
    matches: boolean;
    jumperMatches: boolean;
    alignmentMatches: boolean;
    jumperDiffBytes: number;
    alignmentDiffBytes: number;
  };
  protectedDiffBytes: number;
  catSettings: {
    totRtsChanged: boolean;
    rateChanged: boolean;
    anyChanged: boolean;
  };
  regions: Array<{
    id: string;
    label: string;
    start: number;
    end: number;
    size: number;
    restorable: boolean;
    changedBytes: number;
    changedPairs: number;
  }>;
  totalRestorableDiffBytes: number;
  totalRestorableDiffPairs: number;
}

const { diffFramImages }: {
  diffFramImages(liveBytes: Uint8Array, targetBytes: Uint8Array): Promise<DiffResult>;
} = await import(new URL("../site/web/fram_restore.js", import.meta.url).href);

const command = `${studyProgram} fram-diff`;
const columns = Number(process.env.COLUMNS);
const width = (Number.isInteger(columns) && columns > 0 ? columns : process.stdout.columns || 80) - 2;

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

const diffUsage = () => usage(command, ["live", "backup"]);

function help(): string {
  const position = Math.min(14, Math.max(width - 20, 4));
  const label = "  -h, --help";
  const lines = wrap("show this help message and exit".split(" "), " ".repeat(position), Math.max(width, position + 11));
  if (label.length <= position - 2) lines[0] = label.padEnd(position) + lines[0].slice(position);
  else lines.unshift(label);
  return `${diffUsage()}\n\npositional arguments:\n  live\n  backup\n\noptions:\n${lines.join("\n")}\n`;
}

function capturePath(arg: string): string {
  const root = arg.startsWith("//") && !arg.startsWith("///") ? "//" : arg.startsWith("/") ? "/" : "";
  return (root + arg.split("/").filter(part => part && part !== ".").join("/")) || ".";
}

type DiffPaths = [live: string, backup: string];

function parseArgs(args: string[], rootExtras: readonly string[]): DiffPaths | undefined {
  const files: string[] = [];
  const unknown: string[] = [];
  let literal = false;
  let lastFile = -1;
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
          throw new StudyUsageError(`${diffUsage()}\n${command}: error: argument -h/--help: ignored explicit argument ${quoted(explicit)}`);
        }
        return;
      }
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
  const missing = ["live", "backup"].slice(files.length);
  if (missing.length) {
    throw new StudyUsageError(`${diffUsage()}\n${command}: error: the following arguments are required: ${missing.join(", ")}`);
  }
  checkStudyExtras(rootExtras, unknown);
  return [files[0], files[1]];
}

function readFramDump(path: string): Uint8Array {
  const regularFileError = "expected a regular FRAM dump file";
  let pathStat: BigIntStats;
  try {
    pathStat = statSync(path, { bigint: true });
  } catch {
    throw new Error(regularFileError);
  }
  if (!pathStat.isFile()) throw new Error(regularFileError);

  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw new Error(regularFileError);
    const bytes = Buffer.alloc(FRAM_SIZE + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== FRAM_SIZE) throw new Error(`expected exactly ${FRAM_SIZE} bytes per FRAM dump`);
    return new Uint8Array(bytes.buffer, bytes.byteOffset, length);
  } finally {
    closeSync(fd);
  }
}

function hex4(value: number): string {
  return `0x${value.toString(16).padStart(4, "0")}`;
}

export async function formatFramDiffReport(livePath: string, backupPath: string): Promise<string> {
  const liveBytes = readFramDump(livePath);
  const backupBytes = readFramDump(backupPath);
  const diff = await diffFramImages(liveBytes, backupBytes).catch((error: Error) => {
    throw new Error(error.message[0].toLowerCase() + error.message.slice(1));
  });

  const fp = diff.unitFingerprint;
  const fingerprintLine = fp.matches
    ? "Unit fingerprint (0x0006..0x0007 jumpers, 0x000a..0x0137 alignment): MATCH"
    : `Unit fingerprint (0x0006..0x0007 jumpers, 0x000a..0x0137 alignment): MISMATCH (jumpers ${fp.jumperDiffBytes}/2 B, alignment ${fp.alignmentDiffBytes}/302 B; restore blocked)`;

  const catNotes: string[] = [];
  if (diff.catSettings.totRtsChanged) catNotes.push("05-07/05-08 CAT TOT/RTS (0x01fe)");
  if (diff.catSettings.rateChanged) catNotes.push("05-06 CAT RATE (0x021b)");
  const catLine = catNotes.length
    ? `CAT serial settings differ: ${catNotes.join(", ")}`
    : "CAT serial settings (0x01fe, 0x021b): unchanged";

  const lines = [
    `Live SHA-256:   ${diff.liveSha256}`,
    `Backup SHA-256: ${diff.targetSha256}`,
    fingerprintLine,
    catLine,
    `Restorable user data (0x0150..0x7fff): ${diff.totalRestorableDiffBytes} B (${diff.totalRestorableDiffPairs} SPW pairs) differ`,
  ];
  for (const region of diff.regions) {
    const scope = region.restorable ? "restorable" : "protected";
    lines.push(
      `  ${region.id.padEnd(10)} ${hex4(region.start)}..${hex4(region.end - 1)}  ${String(region.changedBytes).padStart(5)}/${String(region.size).padStart(5)} B  (${region.changedPairs} pairs, ${scope})`
    );
  }
  return `${lines.join("\n")}\n`;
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

export async function runStudyFramDiff(args: string[], rootExtras: readonly string[] = []): Promise<void> {
  try {
    const files = parseArgs(args, rootExtras);
    process.stdout.write(files ? await formatFramDiffReport(files[0], files[1]) : help());
  } catch (error) {
    reportStudyError(error, diagnostic);
  }
}

if (import.meta.main) await runStudyFramDiff(process.argv.slice(2));
