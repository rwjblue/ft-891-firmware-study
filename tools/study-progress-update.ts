import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { basename, join, sep } from "node:path";
import { parse } from "@ltd/j-toml";
import { decodeUtf8, loadStockProfile } from "./firmware-map.ts";
import { quoted } from "./map-source.ts";
import { progressRowCounts } from "./study-progress-rows.ts";
import {
  formatSnapshotToml, optionalCounts, progressComponents, requiredCounts, table, validateSnapshot,
} from "./study-progress-snapshot.ts";

// Preserve '..' after a symlink when passing private source paths to the OS.
function child(parent: string, name: string): string {
  return parent === "." ? name : `${parent.replace(/\/$/, "")}/${name}`;
}

function sourceStat(path: string) {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
  }
}

function within(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory + sep);
}

function readExportFile(path: string, output: string): Buffer {
  const stat = statSync(path);
  if (stat.isDirectory()) throw new Error(`[Errno 21] Is a directory: ${quoted(path)}`);
  if (!stat.isFile()) throw new Error(`${path}: expected a regular export file`);
  if (within(realpathSync.native(path), output)) throw new Error(`${path}: export overlaps data/progress`);
  return readFileSync(path);
}

function readManifest(path: string, output: string) {
  const data = readExportFile(path, output);
  try {
    return parse[1.0](decodeUtf8(data), { joiner: "\n", bigint: true, x: { order: true } });
  } catch {
    // Parser diagnostics can quote the private content that failed to parse.
    throw new Error(`${path}: invalid export manifest TOML`);
  }
}

function* exportRows(path: string, output: string, fields: readonly string[]) {
  const data = readExportFile(path, output);
  let text: string;
  try {
    text = decodeUtf8(data);
  } catch {
    throw new Error(`${path}: invalid UTF-8`);
  }
  // The exporter writes literal tab separators (csv.QUOTE_NONE in its validator).
  const lines = text.split(/\r\n?|\n/);
  const header = lines[0].split("\t");
  const indices = fields.map(field => header.indexOf(field));
  if (indices.includes(-1) || new Set(header).size !== header.length) {
    throw new Error(`${path}: expected TSV columns ${fields.join(", ")}`);
  }
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const row = lines[i].split("\t");
    if (row.length !== header.length) throw new Error(`${path}:${i + 1}: invalid TSV column count`);
    yield indices.map(index => row[index]);
  }
}

function* functionRows(path: string, output: string) {
  for (const [size, callers, nameSource] of exportRows(path, output, ["size", "callers", "name_source"])) {
    if (!/^\d+$/.test(size) || !/^\d+$/.test(callers)) {
      throw new Error(`${path}: size and callers must be non-negative decimal integers`);
    }
    yield { size: BigInt(size), callers: BigInt(callers), nameSource };
  }
}

function* referenceRows(path: string, output: string) {
  for (const [region, address, nameSource] of exportRows(path, output, ["region", "address", "name_source"])) {
    yield { region, address, nameSource };
  }
}

function requireDestination(path: string, kind: "file" | "directory") {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && !(kind === "file" ? info.isFile() : info.isDirectory())) {
    throw new Error(`${path}: expected a regular ${kind}, not a symlink or other entry`);
  }
}

export function updateProgressFromExport(root: string, input: string, board?: string): string[] {
  const data = join(realpathSync.native(root), "data");
  const output = join(data, "progress");
  requireDestination(data, "directory");
  requireDestination(join(data, "stock-2022-12.toml"), "file");
  requireDestination(output, "directory");
  const targets = progressComponents(loadStockProfile(root))
    .filter(component => component.decoded_sha256 !== undefined)
    .map(component => {
      const key = `${component.board}-${component.version}`;
      if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error("invalid stock progress filename");
      return { component, key };
    });
  const pending: { path: string; toml: string }[] = [];
  function prepare(directory: string, manifest: Record<string, unknown>, { component, key }: typeof targets[number]) {
    if (manifest.board !== component.board || manifest.version !== component.version) {
      throw new Error(`${child(directory, "MANIFEST.toml")}: board and version do not match ${key}`);
    }
    const source = realpathSync.native(directory);
    if (within(source, output) || within(output, source)) throw new Error(`${directory}: export overlaps data/progress`);
    const path = join(output, `${key}.toml`);
    requireDestination(path, "file");
    const { counts, bytes, references } = manifest;
    if (!table(counts) || !table(bytes) || !table(references)) {
      throw new Error(`${child(directory, "MANIFEST.toml")}: expected [counts], [bytes] and [references] tables`);
    }
    const rows = progressRowCounts(
      functionRows(child(directory, "functions.tsv"), output),
      referenceRows(child(directory, "data-refs.tsv"), output),
    );
    const snapshot = validateSnapshot(path, {
      ...manifest,
      format_version: 1n,
      counts: {
        ...Object.fromEntries([...requiredCounts, ...optionalCounts].filter(name => Object.hasOwn(counts, name))
          .map(name => [name, counts[name]])),
        ...rows.counts,
      },
      bytes: { ...bytes, ...rows.bytes },
      references: {
        ...Object.fromEntries(["data_named", "data_total", "function_named", "function_total"]
          .filter(name => Object.hasOwn(references, name)).map(name => [name, references[name]])),
        ...rows.references,
      },
      warnings: manifest.warnings ?? {},
    }, [component]);
    if (snapshot.counts.inline_call_sites !== undefined
        && (snapshot.counts.inline_handler_entries === undefined || snapshot.counts.inline_switch_sites === undefined)) {
      throw new Error("[counts] inline_call_sites requires inline_switch_sites and inline_handler_entries");
    }
    pending.push({ path, toml: formatSnapshotToml(snapshot) });
  }

  let directory = ((input.startsWith("/") ? "/" : "") + input.split("/").filter(part => part && part !== ".").join("/")) || ".";
  const single = child(directory, "MANIFEST.toml");
  if (sourceStat(single)?.isFile()) {
    const manifest = readManifest(single, output);
    const target = targets.find(({ component }) => component.board === manifest.board && component.version === manifest.version);
    if (!target) throw new Error(`${single}: board and version do not match a decoded stock component`);
    const actualBoard = target.component.board;
    if (board && board !== actualBoard) {
      throw new Error(`export directory ${directory} is for ${actualBoard}, not [${quoted(board)}]`);
    }
    prepare(directory, manifest, target);
  } else {
    const nested = child(directory, "decomp");
    if (sourceStat(nested)?.isDirectory()) directory = nested;
    for (const target of targets) {
      if (board && board !== target.component.board) continue;
      const boardDir = child(directory, target.key);
      const manifest = child(boardDir, "MANIFEST.toml");
      if (sourceStat(manifest)?.isFile()) prepare(boardDir, readManifest(manifest, output), target);
    }
  }
  if (!pending.length) throw new Error(`no matching board MANIFEST.toml found under ${directory}`);

  // Validate the whole batch first. Replace rather than truncate existing files
  // so that even a hard link to an export file cannot modify the input.
  mkdirSync(output, { recursive: true });
  const staged = mkdtempSync(join(output, ".study-progress-"));
  try {
    for (const { path, toml } of pending) writeFileSync(join(staged, basename(path)), toml, { flag: "wx" });
    for (const { path } of pending) renameSync(join(staged, basename(path)), path);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
  return pending.map(({ path }) => join("data/progress", basename(path)));
}
