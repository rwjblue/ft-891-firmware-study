/** Export Ghidra C for a verified stock board into a separate directory. */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import {
  coverage,
  decodeUtf8,
  loadMap,
  mapTableDigest,
  stageMap,
  type FirmwareMap,
} from "./firmware-map.ts";
import {
  ROOT,
  TIMEOUT_SECONDS,
  allowedNonReturning,
  inlineDispatcherArgs,
  nonReturningArg,
  readInlineReport,
  runHeadless,
  settingsFor,
  type BoardSettings,
  type RunHeadlessOptions,
} from "./ghidra-project.ts";
import { renameDirectory } from "./localfiles.ts";
import { DECODED_BOARDS, readStockDecoded } from "./stock-main.ts";
import { parseToml } from "./toml.ts";

export { ROOT, TIMEOUT_SECONDS, readInlineReport, stageMap };

export const COLUMNS = ["address", "size", "name", "name_source", "callers", "status", "file"] as const;
export const TRUNCATION_COLUMNS = ["function", "site", "kind"] as const;
export const NORETURN_COLUMNS = ["address", "name", "name_source", "reason"] as const;
export const UNDEFINED_COLUMNS = ["address", "end", "size"] as const;
export const CALL_COLUMNS = ["caller", "site", "callee", "caller_name", "callee_name", "callee_source"] as const;
export const DATA_REF_COLUMNS = ["function", "site", "address", "access", "region", "name", "name_source"] as const;
export const STRING_COLUMNS = ["address", "size", "refs", "name", "name_source", "value"] as const;
export const PRIORITY_COLUMNS = ["kind", "address", "name", "priority", "references", "functions"] as const;
export const BYTE_KEYS = new Set([
  "defined_data",
  "free",
  "functions",
  "other_code",
  "total",
  "undefined",
  "used",
]);

const STUDY_REMOTE = /github\.com[:/]rwjblue\/ft-891-firmware-study(?:\.git)?\/?$/i;
const WARNING_COMMENT = /\/\*\s*WARNING:\s*(.+?)\s*\*\//g;
const WARNING_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/^Subroutine does not return$/, "subroutine_does_not_return"],
  [/^Removing unreachable block\b/, "removing_unreachable_block"],
  [/^Function:\s*.+?\s+replaced with injection:/, "call_fixup_injection"],
  [/^Globals starting with '_' overlap smaller symbols/, "overlapping_globals"],
  [/^Restarted to delay deadcode elimination\b/, "restarted_deadcode_elimination"],
  [/^This function may have set the stack pointer$/, "stack_pointer_modified"],
  [/^Switch is manually overridden$/, "switch_manually_overridden"],
  [/^Switch with 1 destination removed\b/, "switch_single_destination_removed"],
  [/^Could not recover jumptable\b/, "jumptable_not_recovered"],
  [/^Could not find normalized switch variable\b/, "jumptable_switch_variable_missing"],
  [/^Treating indirect jump as call$/, "indirect_jump_as_call"],
  [/^Type propagation algorithm not settling$/, "type_propagation_not_settling"],
  [/^Heritage AFTER dead removal\b/, "heritage_after_dead_removal"],
  [/^This is an inlined function$/, "inlined_function"],
  [/^Control flow encountered bad instruction data$/, "bad_instruction_data"],
  [/^Bad instruction - Truncating control flow here$/, "bad_instruction_truncated"],
  [/^Do nothing block with infinite loop$/, "infinite_loop_empty_block"],
];

export interface FunctionRow {
  address: string;
  offset: number;
  size: number;
  name: string;
  name_source: "map" | "ghidra";
  callers: number;
  status: "ok" | "truncated" | "timeout" | "failed";
  file: string;
}

export interface FunctionCounts {
  functions: number;
  map_named: number;
  ok: number;
  truncated: number;
  timeout: number;
  failed: number;
  [key: string]: number;
}

export interface NoreturnRow {
  address: string;
  offset: number;
  name: string;
  name_source: "map" | "ghidra";
  reason: string;
}

export interface CallRow {
  caller: string;
  caller_offset: number;
  site: string;
  callee: string;
  callee_offset: number;
  caller_name: string;
  callee_name: string;
  callee_source: "map" | "ghidra";
}

export interface DataRefRow {
  function: string;
  function_offset: number;
  site: string;
  address: string;
  address_offset: number;
  access: "read" | "write" | "read_write";
  region: "ram" | "io" | "flash";
  name: string;
  name_source: "map" | "unnamed";
}

export interface StringRow {
  address: string;
  offset: number;
  size: number;
  refs: number;
  name: string;
  name_source: "map" | "unnamed";
  value: string;
}

export interface ReferenceShares {
  data_named: number;
  data_named_share: number;
  data_total: number;
  function_named: number;
  function_named_share: number;
  function_total: number;
}

export interface ByteCounts {
  defined_data: number;
  free: number;
  functions: number;
  other_code: number;
  total: number;
  undefined: number;
  used: number;
}

function stripGitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
}

export function repoCommand(
  root: string,
  args: readonly string[],
  options: { check?: boolean } = {},
): { stdout: Buffer; stderr: Buffer; status: number | null } {
  const { check = true } = options;
  const [command, ...rest] = args;
  const result = spawnSync(command, rest, {
    cwd: root,
    env: stripGitEnv(),
    encoding: "buffer",
  });
  if (result.error) throw result.error;
  if (check && result.status !== 0) {
    const stderr = result.stderr.toString("utf8").trim();
    throw new Error(stderr || `Command '${args.join(" ")}' returned non-zero exit status ${result.status ?? result.signal}`);
  }
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

function sameFile(a: string, b: string): boolean {
  const statA = statSync(a, { bigint: true, throwIfNoEntry: false });
  const statB = statSync(b, { bigint: true, throwIfNoEntry: false });
  return statA !== undefined && statB !== undefined && statA.dev === statB.dev && statA.ino === statB.ino;
}

function isRelativeTo(path: string, base: string): boolean {
  if (path === base) return true;
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return path.startsWith(prefix);
}

function parentsOf(path: string): string[] {
  const result: string[] = [];
  let current = path;
  for (;;) {
    result.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return result;
}

/** Resolve symlinks in the existing prefix while keeping any missing suffix, like Python's Path.resolve(). */
function resolvePathLikePython(input: string): string {
  const start = input.startsWith("/") ? "/" : realpathSync.native(process.cwd());
  let current = start;
  let missing = false;
  for (const part of input.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      current = dirname(current);
      if (missing) {
        try {
          current = realpathSync.native(current);
          missing = false;
        } catch {
          // Still in non-existent tail.
        }
      }
      continue;
    }
    const candidate = join(current, part);
    if (!missing) {
      try {
        current = realpathSync.native(candidate);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          missing = true;
          current = candidate;
        } else {
          throw error;
        }
      }
    } else {
      current = candidate;
    }
  }
  return current;
}

export function studyCommit(root: string): string {
  const checkoutRaw = repoCommand(root, ["git", "rev-parse", "--show-toplevel"]).stdout.toString("utf8");
  const checkout = checkoutRaw.replace(/\n$/, "");
  if (!sameFile(checkout, root)) {
    throw new Error("run from a Git checkout of the study repo");
  }
  const status = repoCommand(root, ["git", "status", "--porcelain=v1", "-z", "--untracked-files=all"]).stdout;
  if (status.length > 0) {
    throw new Error("the study checkout has uncommitted changes");
  }
  return repoCommand(root, ["git", "rev-parse", "--verify", "HEAD"]).stdout.toString("ascii").trim();
}

export function studyWorktrees(root: string): string[] {
  const trees: string[] = [root];
  const listed = repoCommand(root, ["git", "worktree", "list", "--porcelain", "-z"]).stdout;
  for (const rawField of listed.toString("utf8").split("\0")) {
    if (rawField.startsWith("worktree ")) {
      trees.push(rawField.slice("worktree ".length));
    }
  }
  if (statSync(join(root, ".jj"), { throwIfNoEntry: false })?.isDirectory()) {
    // Git sees the colocated worktrees; jj also knows about workspaces
    // created without --colocate. Do not snapshot any of them.
    const names = repoCommand(root, [
      "jj",
      "--ignore-working-copy",
      "workspace",
      "list",
      "-T",
      'name ++ "\\n"',
    ]).stdout.toString("utf8");
    for (const name of names.split(/\r?\n/)) {
      if (!name) continue;
      const value = repoCommand(root, [
        "jj",
        "--ignore-working-copy",
        "workspace",
        "root",
        "--name",
        name,
      ]).stdout.toString("utf8");
      trees.push(value.replace(/\n$/, ""));
    }
  }
  return trees;
}

export function destination(output: string, key: string, root: string): string {
  const resolvedOutput = resolvePathLikePython(output);
  const parents = parentsOf(resolvedOutput);
  const existing = parents.filter(p => existsSync(p));
  for (const worktree of studyWorktrees(root)) {
    const resolvedWorktree = resolvePathLikePython(worktree);
    if (
      isRelativeTo(resolvedOutput, resolvedWorktree) ||
      (existsSync(resolvedWorktree) && existing.some(parent => sameFile(parent, resolvedWorktree)))
    ) {
      throw new Error("export output must be outside the study repo and its workspaces");
    }
  }
  // Also refuse another clone with the public study remote, even though
  // it has a separate Git database and isn't listed as a linked worktree.
  for (const folder of existing) {
    if (!existsSync(join(folder, ".git"))) continue;
    const remotes = repoCommand(
      folder,
      ["git", "config", "--local", "--get-regexp", "^remote\\..*\\.url$"],
      { check: false },
    );
    const lines = remotes.stdout.toString("utf8").split(/\r?\n/);
    if (lines.some(line => STUDY_REMOTE.test(line))) {
      throw new Error("export output must be outside the study repo and its workspaces");
    }
  }

  const board = join(resolvedOutput, "decomp", key);
  for (const part of [resolvedOutput, dirname(board), board]) {
    const lst = lstatSync(part, { throwIfNoEntry: false });
    if (lst?.isSymbolicLink()) {
      throw new Error(`refusing symlink at export destination: ${part}`);
    }
    if (lst && !lst.isDirectory()) {
      throw new Error(`export destination is not a directory: ${part}`);
    }
  }
  return board;
}

export function classifyWarning(message: string): string {
  const text = message.trim();
  for (const [pattern, kind] of WARNING_PATTERNS) {
    if (pattern.test(text)) return kind;
  }
  let cleaned = text.replace(/\([^)]*0x[0-9a-fA-F]+[^)]*\)/g, "");
  cleaned = cleaned.replace(/\bat\s+0x[0-9a-fA-F]+\b/g, "");
  cleaned = cleaned.replace(/0x[0-9a-fA-F]+/g, "");
  cleaned = cleaned.replace(/\b\d+\b/g, "");
  const slug = cleaned.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug || "other";
}

function readTsv(path: string, expectedColumns: readonly string[]): string[][] {
  const name = basename(path);
  const text = decodeUtf8(readFileSync(path));
  const lines = text.length === 0 ? [] : text.split(/\r\n?|\n/);
  if (lines.length > 0 && lines.at(-1) === "") {
    lines.pop();
  }
  if (lines.length === 0) {
    throw new Error(`invalid ${name} header`);
  }
  const header = lines[0].split("\t");
  if (header.length !== expectedColumns.length || header.some((col, i) => col !== expectedColumns[i])) {
    throw new Error(`invalid ${name} header`);
  }
  const rows: string[][] = [];
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split("\t");
    if (row.length !== expectedColumns.length) {
      throw new Error(`invalid ${name} column count`);
    }
    rows.push(row);
  }
  return rows;
}

function parseHexStrict(value: string): number | undefined {
  if (!/^(?:0x)?[0-9a-fA-F]+$/.test(value)) return undefined;
  const parsed = Number.parseInt(value.startsWith("0x") ? value.slice(2) : value, 16);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseIntStrict(value: string): number | undefined {
  if (!/^-?\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function compareTuples(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function readFunctions(stage: string): {
  counts: FunctionCounts;
  functions: FunctionRow[];
  warnings: Record<string, number>;
} {
  const counts: FunctionCounts = {
    functions: 0,
    map_named: 0,
    ok: 0,
    truncated: 0,
    timeout: 0,
    failed: 0,
  };
  const functions: FunctionRow[] = [];
  const warningCounts = new Map<string, number>();
  let last = -1;

  for (const [address, size, name, source, callers, status, filename] of readTsv(
    join(stage, "functions.tsv"),
    COLUMNS,
  )) {
    const offset = parseHexStrict(address);
    const sizeVal = parseIntStrict(size);
    const callersVal = parseIntStrict(callers);
    if (offset === undefined || sizeVal === undefined || callersVal === undefined) {
      throw new Error(`invalid functions.tsv row at ${address}`);
    }
    const expectedAddr =
      offset > 0xffffff
        ? `0x${offset.toString(16).padStart(8, "0")}`
        : `0x${offset.toString(16).padStart(6, "0")}`;
    const expectedFile = `0x${(offset >>> 16).toString(16).padStart(2, "0")}/${expectedAddr}.c`;
    if (
      offset <= last ||
      sizeVal <= 0 ||
      callersVal < 0 ||
      !name ||
      (source !== "map" && source !== "ghidra") ||
      (status !== "ok" && status !== "truncated" && status !== "timeout" && status !== "failed") ||
      address !== expectedAddr ||
      filename !== expectedFile
    ) {
      throw new Error(`invalid functions.tsv row at ${address}`);
    }
    const sourceFile = join(stage, filename);
    if (!statSync(sourceFile, { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`missing function file at ${address}`);
    }
    const lines = decodeUtf8(readFileSync(sourceFile)).split(/\r\n?|\n/);
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (idx === 0 && line.startsWith("/* Map note:")) continue;
      for (const match of line.matchAll(WARNING_COMMENT)) {
        const kind = classifyWarning(match[1]);
        warningCounts.set(kind, (warningCounts.get(kind) ?? 0) + 1);
      }
    }
    counts.functions += 1;
    if (source === "map") counts.map_named += 1;
    counts[status] += 1;
    functions.push({
      address,
      offset,
      size: sizeVal,
      name,
      name_source: source,
      callers: callersVal,
      status,
      file: filename,
    });
    last = offset;
  }

  const warnings: Record<string, number> = {};
  for (const key of [...warningCounts.keys()].sort()) {
    warnings[key] = warningCounts.get(key)!;
  }
  return { counts, functions, warnings };
}

export function readTruncations(
  stage: string,
  functions: readonly Pick<FunctionRow, "address" | "status">[],
): [string, string, string][] {
  // A truncated function can have several halt sites or no usable locations.
  const truncated = new Set(functions.filter(f => f.status === "truncated").map(f => f.address));
  const rows: [string, string, string][] = [];
  let last: [number, number] | undefined;

  for (const [entry, site, kind] of readTsv(join(stage, "truncations.tsv"), TRUNCATION_COLUMNS)) {
    if (
      !truncated.has(entry) ||
      !/^0x(?:[0-9a-f]{6}|[1-9a-f][0-9a-f]{7})$/.test(site) ||
      (kind !== "halt_baddata" && kind !== "halt_unimplemented")
    ) {
      throw new Error(`invalid truncations.tsv row at ${entry} ${site}`);
    }
    const entryOff = parseHexStrict(entry);
    const siteOff = parseHexStrict(site);
    if (entryOff === undefined || siteOff === undefined) {
      throw new Error(`invalid truncations.tsv row at ${entry} ${site}`);
    }
    const key: [number, number] = [entryOff, siteOff];
    if (last !== undefined && compareTuples(key, last) <= 0) {
      throw new Error(`duplicate or unsorted truncations.tsv row at ${entry} ${site}`);
    }
    rows.push([entry, site, kind]);
    last = key;
  }
  return rows;
}

export function readNoreturn(stage: string, allowedAddresses: readonly number[]): NoreturnRow[] {
  const allowed = new Set(allowedAddresses);
  const rows: NoreturnRow[] = [];
  let last = -1;

  for (const [address, name, source, reason] of readTsv(join(stage, "noreturn.tsv"), NORETURN_COLUMNS)) {
    const offset = parseHexStrict(address);
    if (offset === undefined) {
      throw new Error(`invalid noreturn.tsv row at ${address}`);
    }
    let validTarget: boolean;
    if (reason.startsWith("thunk:")) {
      const target = parseHexStrict(reason.slice("thunk:".length));
      validTarget = target !== undefined && allowed.has(target);
    } else {
      validTarget = (reason === "inline_dispatcher" || reason === "settings") && allowed.has(offset);
    }
    if (
      offset <= last ||
      !validTarget ||
      !name ||
      (source !== "map" && source !== "ghidra")
    ) {
      throw new Error(`invalid noreturn.tsv row at ${address}`);
    }
    rows.push({
      address,
      offset,
      name,
      name_source: source,
      reason,
    });
    last = offset;
  }
  return rows;
}

export function readUndefined(stage: string): { rows: [number, number, number][]; total: number } {
  const rows: [number, number, number][] = [];
  let lastEnd = -1;
  let total = 0;

  for (const [address, end, size] of readTsv(join(stage, "undefined.tsv"), UNDEFINED_COLUMNS)) {
    const startVal = parseHexStrict(address);
    const endVal = parseHexStrict(end);
    const sizeVal = parseIntStrict(size);
    if (
      startVal === undefined ||
      endVal === undefined ||
      sizeVal === undefined ||
      startVal < lastEnd ||
      sizeVal <= 0 ||
      endVal !== startVal + sizeVal
    ) {
      throw new Error(`invalid undefined.tsv row at ${address}`);
    }
    rows.push([startVal, endVal, sizeVal]);
    total += sizeVal;
    lastEnd = endVal;
  }
  return { rows, total };
}

export function readCalls(stage: string): CallRow[] {
  const rows: CallRow[] = [];
  let last: [number, number, number] | undefined;

  for (const [caller, site, callee, callerName, calleeName, calleeSource] of readTsv(
    join(stage, "calls.tsv"),
    CALL_COLUMNS,
  )) {
    const callerOff = parseHexStrict(caller);
    const siteOff = parseHexStrict(site);
    const calleeOff = parseHexStrict(callee);
    if (callerOff === undefined || siteOff === undefined || calleeOff === undefined) {
      throw new Error(`invalid calls.tsv row at ${caller} ${site}`);
    }
    const key: [number, number, number] = [callerOff, siteOff, calleeOff];
    if (
      (last !== undefined && compareTuples(key, last) <= 0) ||
      !callerName ||
      !calleeName ||
      (calleeSource !== "map" && calleeSource !== "ghidra")
    ) {
      throw new Error(`invalid calls.tsv row at ${caller} ${site}`);
    }
    rows.push({
      caller,
      caller_offset: callerOff,
      site,
      callee,
      callee_offset: calleeOff,
      caller_name: callerName,
      callee_name: calleeName,
      callee_source: calleeSource,
    });
    last = key;
  }
  return rows;
}

export function readDataRefs(stage: string): DataRefRow[] {
  const rows: DataRefRow[] = [];
  let last: [number, number, number] | undefined;

  for (const [func, site, address, access, region, name, source] of readTsv(
    join(stage, "data-refs.tsv"),
    DATA_REF_COLUMNS,
  )) {
    const funcOff = parseHexStrict(func);
    const siteOff = parseHexStrict(site);
    const addrOff = parseHexStrict(address);
    if (funcOff === undefined || siteOff === undefined || addrOff === undefined) {
      throw new Error(`invalid data-refs.tsv row at ${func} ${site}`);
    }
    const key: [number, number, number] = [funcOff, siteOff, addrOff];
    if (
      (last !== undefined && compareTuples(key, last) <= 0) ||
      (access !== "read" && access !== "write" && access !== "read_write") ||
      (region !== "ram" && region !== "io" && region !== "flash") ||
      (source !== "map" && source !== "unnamed") ||
      (source === "map" && !name)
    ) {
      throw new Error(`invalid data-refs.tsv row at ${func} ${site}`);
    }
    rows.push({
      function: func,
      function_offset: funcOff,
      site,
      address,
      address_offset: addrOff,
      access,
      region,
      name,
      name_source: source,
    });
    last = key;
  }
  return rows;
}

export function readStrings(stage: string): StringRow[] {
  const rows: StringRow[] = [];
  let last = -1;

  for (const [address, size, refs, name, source, value] of readTsv(
    join(stage, "strings.tsv"),
    STRING_COLUMNS,
  )) {
    const offset = parseHexStrict(address);
    const sizeVal = parseIntStrict(size);
    const refsVal = parseIntStrict(refs);
    if (
      offset === undefined ||
      sizeVal === undefined ||
      refsVal === undefined ||
      offset <= last ||
      sizeVal <= 0 ||
      refsVal < 0 ||
      (source !== "map" && source !== "unnamed") ||
      (source === "map" && !name)
    ) {
      throw new Error(`invalid strings.tsv row at ${address}`);
    }
    rows.push({
      address,
      offset,
      size: sizeVal,
      refs: refsVal,
      name,
      name_source: source,
      value,
    });
    last = offset;
  }
  return rows;
}

export function readBytesReport(
  path: string,
  expectedTotal: number,
  expectedUsed: number,
  undefinedTotal: number,
): ByteCounts {
  const counts = parseToml(readFileSync(path, "utf8"));
  const keys = Object.keys(counts);
  if (
    keys.length !== BYTE_KEYS.size ||
    keys.some(k => !BYTE_KEYS.has(k)) ||
    Object.values(counts).some(v => typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
  ) {
    throw new Error("inconsistent byte accounting report");
  }
  const typed = counts as unknown as ByteCounts;
  if (
    typed.total !== expectedTotal ||
    typed.used !== expectedUsed ||
    typed.used + typed.free !== typed.total ||
    typed.functions + typed.other_code + typed.defined_data + typed.undefined !== typed.used ||
    typed.undefined !== undefinedTotal
  ) {
    throw new Error("inconsistent byte accounting report");
  }
  return typed;
}

/** Round `numerator / denominator` to 4 decimal places using round-half-to-even (matching Python's round). */
function roundShare4(numerator: number, denominator: number): number {
  if (denominator === 0) return 0.0;
  const scaled = BigInt(numerator) * 10000n;
  const denom = BigInt(denominator);
  const quotient = scaled / denom;
  const remainder = scaled % denom;
  const twiceRem = remainder * 2n;
  let rounded = quotient;
  if (twiceRem > denom || (twiceRem === denom && (quotient & 1n) === 1n)) {
    rounded += 1n;
  }
  return Number(rounded) / 10000;
}

export function referenceShares(calls: readonly CallRow[], dataRefs: readonly DataRefRow[]): ReferenceShares {
  const fnTotal = calls.length;
  let fnNamed = 0;
  for (const row of calls) {
    if (row.callee_source === "map") fnNamed += 1;
  }
  const dataTotal = dataRefs.length;
  let dataNamed = 0;
  for (const row of dataRefs) {
    if (row.name_source === "map") dataNamed += 1;
  }
  return {
    data_named: dataNamed,
    data_named_share: roundShare4(dataNamed, dataTotal),
    data_total: dataTotal,
    function_named: fnNamed,
    function_named_share: roundShare4(fnNamed, fnTotal),
    function_total: fnTotal,
  };
}

export function writePriority(
  stage: string,
  functions: readonly FunctionRow[],
  calls: readonly CallRow[],
  dataRefs: readonly DataRefRow[],
): number {
  const callSites = new Map<number, number>();
  for (const row of calls) {
    callSites.set(row.callee_offset, (callSites.get(row.callee_offset) ?? 0) + 1);
  }

  interface RankedRow {
    sortKey: [number, number, number];
    fields: readonly string[];
  }

  const fnRows: RankedRow[] = [];
  for (const fn of functions) {
    if (fn.name_source === "map") continue;
    const callers = fn.callers;
    const refs = callSites.get(fn.offset) ?? 0;
    if (callers === 0 && refs === 0) continue;
    fnRows.push({
      sortKey: [-callers, -refs, fn.offset],
      fields: ["function", fn.address, fn.name, String(callers), String(refs), String(callers)],
    });
  }
  fnRows.sort((a, b) => compareTuples(a.sortKey, b.sortKey));

  const regionRows: Record<"ram" | "io", RankedRow[]> = { ram: [], io: [] };
  for (const region of ["ram", "io"] as const) {
    const refCounts = new Map<number, number>();
    const refFuncs = new Map<number, Set<number>>();
    const addrText = new Map<number, string>();
    for (const row of dataRefs) {
      if (row.region !== region || row.name_source === "map") continue;
      const off = row.address_offset;
      refCounts.set(off, (refCounts.get(off) ?? 0) + 1);
      let funcs = refFuncs.get(off);
      if (!funcs) {
        funcs = new Set();
        refFuncs.set(off, funcs);
      }
      funcs.add(row.function_offset);
      addrText.set(off, row.address);
    }
    const ranked: RankedRow[] = [];
    for (const [off, count] of refCounts.entries()) {
      const funcCount = refFuncs.get(off)!.size;
      ranked.push({
        sortKey: [-count, -funcCount, off],
        fields: [region, addrText.get(off)!, "", String(count), String(count), String(funcCount)],
      });
    }
    ranked.sort((a, b) => compareTuples(a.sortKey, b.sortKey));
    regionRows[region] = ranked;
  }

  const lines: string[] = [PRIORITY_COLUMNS.join("\t")];
  for (const row of fnRows) {
    lines.push(row.fields.join("\t"));
  }
  for (const region of ["ram", "io"] as const) {
    for (const row of regionRows[region]) {
      lines.push(row.fields.join("\t"));
    }
  }
  writeFileSync(join(stage, "priority.tsv"), `${lines.join("\n")}\n`, "utf8");
  return fnRows.length + regionRows.ram.length + regionRows.io.length;
}

const FLOAT_KEYS = new Set(["data_named_share", "function_named_share"]);

function formatTomlValue(key: string, value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(item => JSON.stringify(item)).join(", ")}]`;
  }
  if (typeof value === "number" && FLOAT_KEYS.has(key)) {
    return Number.isInteger(value) ? `${value}.0` : String(value);
  }
  return JSON.stringify(value);
}

function sortedEntries(record: Record<string, unknown>): [string, unknown][] {
  return Object.keys(record)
    .sort()
    .map(key => [key, record[key]]);
}

export function manifest(
  settings: BoardSettings,
  commit: string,
  imageDigest: string,
  mapDigest: string,
  version: string,
  ghidraBuild: string,
  moduleVersion: string,
  counts: Record<string, number>,
  byteCounts: ByteCounts,
  references: ReferenceShares,
  warnings: Record<string, number>,
): string {
  const inline = settings.inlineDispatcher;
  const dispatch: [string, unknown][] = inline
    ? [
        ["inline_dispatcher", inline.address],
        ...(inline.wordAddress !== undefined ? [["inline_word_dispatcher", inline.wordAddress] as [string, unknown]] : []),
        ["inline_out_of_range", inline.outOfRange],
      ]
    : [];

  const entries: [string | null, unknown][] = [
    ["format_version", 2],
    ["board", settings.board],
    ["version", settings.version],
    ["image_sha256", imageDigest],
    ["study_commit", commit],
    ["map_sha256", mapDigest],
    ["ghidra_version", version],
    ["ghidra_build", ghidraBuild],
    ["processor_module", settings.module],
    ["processor_module_version", moduleVersion],
    [null, "\n[settings]"],
    ["language", settings.language],
    ["image_base", settings.imageBase],
    ["setup_script", settings.setupScript],
    ["calling_convention", settings.callingConvention],
    ["decompile_timeout_seconds", TIMEOUT_SECONDS],
    ["non_returning", [...settings.nonReturning]],
    ...dispatch,
    [null, "\n[counts]"],
    ...sortedEntries(counts),
    [null, "\n[bytes]"],
    ...sortedEntries(byteCounts as unknown as Record<string, unknown>),
    [null, "\n[references]"],
    ...sortedEntries(references as unknown as Record<string, unknown>),
    [null, "\n[warnings]"],
    ...sortedEntries(warnings),
    [null, ""],
  ];

  return entries
    .map(([name, value]) => (name ? `${name} = ${formatTomlValue(name, value)}` : String(value)))
    .join("\n");
}

export function replaceBoard(stage: string, board: string): void {
  const parent = dirname(board);
  mkdirSync(parent, { mode: 0o700, recursive: true });
  const tmp = mkdtempSync(join(parent, ".ft891-export-"));
  try {
    const ready = join(tmp, "board");
    cpSync(stage, ready, { recursive: true, verbatimSymlinks: true });
    // Exchange two whole directories on the same filesystem. The
    // previous board then lives in tmp and is removed with it.
    renameDirectory(parent, relative(parent, ready), basename(board), {
      exchange: lstatSync(board, { throwIfNoEntry: false }) !== undefined,
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export interface ExportDeps {
  root?: string;
  studyCommit?: (root: string) => string;
  settingsFor?: (board: string) => BoardSettings;
  readDecoded?: (image: string, board: string) => Buffer;
  loadMap?: (path: string) => { map: FirmwareMap; decodedSha256: string };
  mapTableDigest?: (path: string) => string;
  miseCurrent?: (tool: string, root: string) => string;
  runHeadless?: (
    settings: BoardSettings,
    project: string,
    work: string,
    data: Buffer,
    options?: RunHeadlessOptions,
  ) => void;
}

function defaultMiseCurrent(tool: string, root: string): string {
  const result = spawnSync("mise", ["current", tool], { cwd: root, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`mise current ${tool} failed: ${result.stderr.trim()}`);
  }
  return result.stdout.trim();
}

export function exportDecomp(
  board: string,
  image: string,
  output: string,
  deps: ExportDeps = {},
): { target: string; counts: FunctionCounts } {
  const root = deps.root ?? ROOT;
  const getCommit = deps.studyCommit ?? studyCommit;
  const getSettings = deps.settingsFor ?? (b => settingsFor(b, undefined, { root }));
  const getDecoded = deps.readDecoded ?? ((img, b) => readStockDecoded(img, b, { root }));
  const getMap = deps.loadMap ?? (p => loadMap(root, p));
  const getDigest = deps.mapTableDigest ?? mapTableDigest;
  const getMiseCurrent = deps.miseCurrent ?? defaultMiseCurrent;
  const execHeadless = deps.runHeadless ?? runHeadless;

  const commit = getCommit(root);
  const settings = getSettings(board);
  const target = destination(output, settings.key, root);
  const data = getDecoded(image, board);
  const mapPath = join(root, "data", "map", `${settings.key}.tsv`);
  const loaded = getMap(mapPath);
  const table = loaded.map;
  const decodedSha256 = loaded.decodedSha256;
  const decodedBytes = Number(table.end - table.base);
  const mapDigest = table.mapSha256;

  // The study rebuilds the C6000 decoder without changing its upstream tag.
  const ghidraBuild = getMiseCurrent("http:ft891-ghidra", root);
  const moduleVersion = getMiseCurrent(settings.module, root);

  const tmp = mkdtempSync(join(realpathSync.native(tmpdir()), "ft891-decomp-"));
  const work = realpathSync.native(tmp);
  try {
    const stage = join(work, "export");
    mkdirSync(stage, { mode: 0o700 });
    const { available } = coverage(table);
    const expectedUsed = Number(available);
    const mapFile = join(work, "map.tsv");
    stageMap(table.rows, mapFile);
    const versionFile = join(work, "export.result");
    const bytesReport = join(work, "bytes-result.toml");
    const inline = settings.inlineDispatcher;
    const report = join(work, "inline-result.toml");
    const extra: string[] = [];
    if (inline !== undefined) {
      const [addresses, callSites] = inlineDispatcherArgs(inline);
      extra.push(addresses, callSites, report);
    }
    const post: string[] = [
      "ExportDecomp.java",
      mapFile,
      stage,
      String(TIMEOUT_SECONDS),
      versionFile,
      ...extra,
      `--bytes-report=${bytesReport}`,
    ];
    const nrArg = nonReturningArg(settings);
    if (nrArg !== undefined) {
      post.push(nrArg);
    }

    execHeadless(settings, join(work, "project"), work, data, {
      mapFile,
      post,
      deleteProject: true,
      root,
    });

    if (!statSync(versionFile, { throwIfNoEntry: false })?.isFile()) {
      throw new Error("Ghidra export did not complete");
    }
    const version = readFileSync(versionFile, "utf8").trim();
    const { counts, functions, warnings } = readFunctions(stage);
    readTruncations(stage, functions);
    const noreturnRows = readNoreturn(stage, allowedNonReturning(settings));
    const { rows: undefinedRows, total: undefinedTotal } = readUndefined(stage);
    const byteCounts = readBytesReport(bytesReport, decodedBytes, expectedUsed, undefinedTotal);
    const calls = readCalls(stage);
    const dataRefs = readDataRefs(stage);
    const strings = readStrings(stage);
    writePriority(stage, functions, calls, dataRefs);
    const references = referenceShares(calls, dataRefs);

    counts.calls = calls.length;
    counts.data_refs = dataRefs.length;
    counts.noreturn = noreturnRows.length;
    counts.strings = strings.length;
    counts.undefined_ranges = undefinedRows.length;
    counts.warnings = Object.values(warnings).reduce((sum, n) => sum + n, 0);
    if (inline !== undefined) {
      Object.assign(counts, readInlineReport(report, inline.callSites));
    }

    writeFileSync(
      join(stage, "MANIFEST.toml"),
      manifest(
        settings,
        commit,
        decodedSha256,
        mapDigest,
        version,
        ghidraBuild,
        moduleVersion,
        counts,
        byteCounts,
        references,
        warnings,
      ),
      "utf8",
    );

    if (getCommit(root) !== commit || getDigest(mapPath) !== mapDigest) {
      throw new Error("the study checkout changed during export");
    }
    replaceBoard(stage, destination(dirname(dirname(target)), settings.key, root));
    return { target, counts };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function usageText(): string {
  return `usage: mise run decomp-export [-h] {${DECODED_BOARDS.join(",")}} decoded_image output_dir\n`;
}

export interface MainIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  deps?: ExportDeps;
}

export function main(argv: readonly string[] = process.argv.slice(2), io: MainIo = {}): number {
  const writeOut = io.stdout ?? (text => process.stdout.write(text));
  const writeErr = io.stderr ?? (text => process.stderr.write(text));

  const positional: string[] = [];
  let endOfFlags = false;
  for (const arg of argv) {
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (arg === "-h" || arg === "--help")) {
      writeOut(
        `${usageText()}\n` +
          "Export Ghidra C for a verified stock board into a separate directory.\n",
      );
      return 0;
    }
    if (!endOfFlags && arg.startsWith("-")) {
      writeErr(`${usageText()}decomp-export: error: unrecognized arguments: ${arg}\n`);
      return 2;
    }
    positional.push(arg);
  }

  if (positional.length !== 3) {
    writeErr(`${usageText()}decomp-export: error: expected board, decoded_image, and output_dir\n`);
    return 2;
  }
  const [board, decodedImage, outputDir] = positional;
  if (!(DECODED_BOARDS as readonly string[]).includes(board)) {
    writeErr(
      `${usageText()}decomp-export: error: argument board: invalid choice: '${board}' ` +
        `(choose from ${DECODED_BOARDS.join(", ")})\n`,
    );
    return 2;
  }

  try {
    const { target, counts } = exportDecomp(board, decodedImage, outputDir, io.deps);
    writeOut(
      `${target}: ${counts.functions} functions, ${counts.map_named} map names, ` +
        `${counts.truncated} truncated, ${counts.failed} failed, ${counts.timeout} timed out, ` +
        `${counts.warnings} warnings\n`,
    );
    if ("inline_call_sites" in counts) {
      writeOut(
        `${counts.inline_call_sites} inline calls resolved, ` +
          `${counts.inline_handler_entries} handler entries, ` +
          `${counts.inline_switch_sites} switches recognized\n`,
      );
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeErr(`decomp-export: ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main();
}
