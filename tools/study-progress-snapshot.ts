import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parse } from "@ltd/j-toml";
import { decodeUtf8 } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";

export const requiredCounts = [
  "calls", "data_refs", "failed", "functions", "map_named", "noreturn", "ok", "strings", "timeout",
  "top_called_min_callers", "top_called_named", "top_called_total", "undefined_ranges", "warnings",
] as const;
export const optionalCounts = ["truncated", "inline_call_sites", "inline_handler_entries", "inline_switch_sites"] as const;
const requiredBytes = [
  "defined_data", "free", "functions", "map_named_functions", "other_code", "total", "undefined", "used",
] as const;
const requiredReferences = [
  "data_named", "data_total", "flash_named", "flash_total", "function_named", "function_total",
  "io_named", "io_total", "ram_named", "ram_total",
] as const;

export interface Component {
  board: string;
  version: string;
  name?: string;
  bytes?: number;
  decoded_sha256?: string;
  decoded_bytes?: number;
}

function component(value: unknown): value is Component {
  return typeof value === "object" && value !== null
    && "board" in value && typeof value.board === "string" && "version" in value && typeof value.version === "string"
    && (!("name" in value) || typeof value.name === "string") && (!("bytes" in value) || typeof value.bytes === "number")
    && (!("decoded_sha256" in value) || typeof value.decoded_sha256 === "string")
    && (!("decoded_bytes" in value) || typeof value.decoded_bytes === "number");
}

export function progressComponents(profile: Record<string, unknown>): Component[] {
  const { component: components } = profile;
  if (!Array.isArray(components) || !components.every(component)) throw new Error("invalid stock components");
  return components;
}

export function table(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function integer(value: unknown): value is bigint {
  return typeof value === "bigint" && value >= 0n;
}

function keyList(keys: string[]): string {
  keys.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return `[${keys.map(quoted).join(", ")}]`;
}

function section<K extends string, O extends string = never>(
  raw: Record<string, unknown>, name: string, required: readonly K[], optional: readonly O[] = [],
): Record<K, bigint> & Partial<Record<O, bigint>> {
  const values = raw[name];
  if (!table(values)) throw new Error(`[${name}] must be a table`);
  const missing = required.filter(key => !Object.hasOwn(values, key));
  if (missing.length) throw new Error(`[${name}] missing keys: ${keyList(missing)}`);
  const allowed = new Set<string>([...required, ...optional]);
  const extra = Object.keys(values).filter(key => !allowed.has(key));
  if (extra.length) throw new Error(`[${name}] unexpected keys: ${keyList(extra)}`);
  for (const [key, value] of Object.entries(values)) {
    if (!integer(value)) throw new Error(`[${name}].${key} must be a non-negative integer`);
  }
  return values as Record<K, bigint> & Partial<Record<O, bigint>>;
}

function loadSnapshot(path: string, components: readonly Component[]) {
  if (statSync(path).isDirectory()) throw new Error(`[Errno 21] Is a directory: ${quoted(path)}`);
  // Keep integers distinct from floats (including 1.0) and sum them exactly.
  const data = decodeUtf8(readFileSync(path));
  const raw = parse[1.0]({ path, data }, { joiner: "\n", bigint: true, x: { order: true } });
  return validateSnapshot(path, raw, components);
}

export function validateSnapshot(path: string, raw: Record<string, unknown>, components: readonly Component[]) {
  // Unlike Python's equality check, do not accept true or 1.0 as the schema version.
  if (raw.format_version !== 1n) throw new Error(`${path}: expected format_version = 1`);
  function field(key: string): string {
    const value = raw[key];
    if (typeof value !== "string" || !value) throw new Error(`${path}: missing string field ${quoted(key)}`);
    return value;
  }
  const board = field("board");
  const version = field("version");
  const imageSha256 = field("image_sha256");
  const studyCommit = field("study_commit");
  const mapSha256 = field("map_sha256");
  const ghidraVersion = field("ghidra_version");
  const processorModule = field("processor_module");
  const processorModuleVersion = field("processor_module_version");
  const filename = `${board}-${version}.toml`;
  if (basename(path) !== filename) throw new Error(`${path}: filename must match ${filename}`);
  const component = components.find(c => c.board === board && c.version === version && "decoded_sha256" in c);
  if (!component) throw new Error(`${path}: no decoded stock component for ${board} ${version}`);
  if (component.decoded_sha256 !== imageSha256) {
    throw new Error(`${path}: image_sha256 does not match stock release profile`);
  }

  const counts = section(raw, "counts", requiredCounts, optionalCounts);
  if (counts.ok + (counts.truncated ?? 0n) + counts.failed + counts.timeout !== counts.functions) {
    throw new Error(`${path}: ok + truncated + failed + timeout must equal functions`);
  }
  if (counts.map_named > counts.functions) throw new Error(`${path}: map_named exceeds functions`);
  if (counts.top_called_named > counts.top_called_total) {
    throw new Error(`${path}: top_called_named exceeds top_called_total`);
  }

  const bytes = section(raw, "bytes", requiredBytes);
  if (component.decoded_bytes === undefined || bytes.total !== BigInt(component.decoded_bytes)) {
    throw new Error(`${path}: bytes.total does not match decoded_bytes`);
  }
  if (bytes.used + bytes.free !== bytes.total) throw new Error(`${path}: bytes.used + bytes.free must equal bytes.total`);
  if (bytes.functions + bytes.other_code + bytes.defined_data + bytes.undefined !== bytes.used) {
    throw new Error(`${path}: used-flash breakdown does not sum to bytes.used`);
  }
  if (bytes.map_named_functions > bytes.functions) {
    throw new Error(`${path}: bytes.map_named_functions exceeds bytes.functions`);
  }

  const references = section(raw, "references", requiredReferences);
  for (const prefix of ["function", "data", "io", "ram", "flash"] as const) {
    if (references[`${prefix}_named`] > references[`${prefix}_total`]) {
      throw new Error(`${path}: ${prefix}_named exceeds ${prefix}_total`);
    }
  }
  if (references.function_total !== counts.calls) {
    throw new Error(`${path}: references.function_total must equal counts.calls`);
  }
  if (references.data_total !== counts.data_refs) {
    throw new Error(`${path}: references.data_total must equal counts.data_refs`);
  }

  const warningCounts = table(raw.warnings) ? Object.values(raw.warnings) : undefined;
  if (!warningCounts?.every(integer)) throw new Error(`${path}: [warnings] must map names to non-negative integers`);
  if (warningCounts.reduce((sum, value) => sum + value, 0n) !== counts.warnings) {
    throw new Error(`${path}: sum of [warnings] must equal counts.warnings`);
  }
  return {
    board, version, imageSha256, studyCommit, mapSha256, ghidraVersion, processorModule, processorModuleVersion,
    counts, bytes, references, warnings: raw.warnings as Record<string, bigint>,
  };
}

export type ProgressSnapshot = ReturnType<typeof validateSnapshot>;

function snapshotString(value: string): string {
  // Python's json.dumps escapes non-BMP characters as surrogate pairs, invalid in TOML.
  if (/[\ud800-\udfff]/.test(value)) throw new Error("Snapshot metadata cannot use surrogate escapes in TOML");
  return JSON.stringify(value).replace(/[\x7f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// Match progress.format_toml only for canonical public snapshots. The Python
// header and keys are unquoted; reject inputs that cannot round-trip there.
export function formatSnapshotToml(snapshot: ProgressSnapshot): string {
  const { board, version } = snapshot;
  if (/[\x00-\x08\x0a-\x1f\x7f]/.test(board + version)) {
    throw new Error("Invalid control character in snapshot header");
  }
  const lines = [
    `# Aggregate, public-safe static-analysis milestone snapshot for ${board} ${version}.`,
    "# Generated from a private decomp-export board directory with:",
    '#   mise run study progress --update-from "$DECOMP/decomp"',
    "# Contains integer counts, tool versions and digests only — no code or strings.",
    "",
    "format_version = 1",
    `board = ${snapshotString(board)}`,
    `version = ${snapshotString(version)}`,
    `image_sha256 = ${snapshotString(snapshot.imageSha256)}`,
    `study_commit = ${snapshotString(snapshot.studyCommit)}`,
    `map_sha256 = ${snapshotString(snapshot.mapSha256)}`,
    `ghidra_version = ${snapshotString(snapshot.ghidraVersion)}`,
    `processor_module = ${snapshotString(snapshot.processorModule)}`,
    `processor_module_version = ${snapshotString(snapshot.processorModuleVersion)}`,
  ];
  for (const name of ["counts", "bytes", "references", "warnings"] as const) {
    lines.push("", `[${name}]`);
    const values: Record<string, bigint> = snapshot[name];
    for (const key of Object.keys(values).sort()) {
      if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error(`[${name}] requires bare TOML keys`);
      lines.push(`${key} = ${values[key]}`);
    }
  }
  return lines.join("\n") + "\n";
}

export function loadSnapshots(root: string, components: readonly Component[]) {
  const directory = join(root, "data/progress");
  const snapshots = new Map<string, ProgressSnapshot>();
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) return snapshots;
  const names = readdirSync(directory).filter(name => name.endsWith(".toml"));
  for (const name of names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const snapshot = loadSnapshot(join(directory, name), components);
    snapshots.set(snapshot.board, snapshot);
  }
  return snapshots;
}
