import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "@ltd/j-toml";
import { loadMaps, loadStockProfile } from "../tools/firmware-map.ts";
import { progressRowCounts } from "../tools/study-progress-rows.ts";
import { formatSnapshotToml, loadSnapshots } from "../tools/study-progress-snapshot.ts";
import { formatProgress } from "../tools/study-progress.ts";
import { coveragePercent, evidenceSummary, mapHeader, publicMaps } from "./study-map-reference.ts";

const root = resolve(import.meta.dirname, "..");
const script = "tools/study-progress.ts";

function runProgress(cwd: string, args: string[], stdout: string, { status = 0, stderr = "", width = 80 } = {}) {
  const env = { ...process.env, COLUMNS: String(width), NO_COLOR: "1" };
  const actual = spawnSync(process.execPath, [script, ...args], { cwd, env });
  const context = `study progress ${args.join(" ")}`;
  assert.ifError(actual.error);
  assert.equal(actual.status, status, `${context}: ${actual.stderr}`);
  assert.deepEqual(actual.stderr, Buffer.from(stderr), context);
  assert.deepEqual(actual.stdout, Buffer.from(stdout), context);
}

function fails(cwd: string, args: string[], status: 1 | 2, diagnostic: string, width = 80) {
  runProgress(cwd, args, "", { status, stderr: `${diagnostic}\n`, width });
}

// Historical Python table_digest for the three synthetic MAIN tables below.
const mapSha256 = "b1ce9d2575bffc82ea958f4e284af5638f6646bc00a893b73f7ae29bb44431a5";
const header = `${mapHeader}\n`;
const snapshot = `format_version = 1
board = "MAIN"
version = "test"
image_sha256 = "${"a".repeat(64)}"
study_commit = "0123456789abcde"
map_sha256 = "${mapSha256}"
ghidra_version = "example"
processor_module = "example"
processor_module_version = "1"

[counts]
calls = 9007199254740993
data_refs = 3
failed = 1
functions = 16
map_named = 1
noreturn = 0
ok = 14
strings = 0
timeout = 1
top_called_min_callers = 10
top_called_named = 0
top_called_total = 0
undefined_ranges = 1
warnings = 3

[bytes]
defined_data = 1
free = 2
functions = 8
map_named_functions = 5
other_code = 1
total = 16
undefined = 4
used = 14

[references]
data_named = 1
data_total = 3
flash_named = 3
flash_total = 16
function_named = 0
function_total = 9007199254740993
io_named = 0
io_total = 0
ram_named = 1
ram_total = 2

[warnings]
first = 1
second = 2
`;

function snapshotFixture(t: TestContext) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "study-progress-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const progress = join(cwd, "data/progress");
  mkdirSync(progress, { recursive: true });
  const path = join(progress, "MAIN-test.toml");
  function read(source: string) {
    writeFileSync(path, source);
    const component = { board: "MAIN", version: "test", decoded_bytes: 16, decoded_sha256: "a".repeat(64) };
    return loadSnapshots(cwd, [component]).get("MAIN")!;
  }
  return { cwd, progress, path, read };
}

function fixture(t: TestContext) {
  const { cwd, progress, path } = snapshotFixture(t);
  // Copy the reader beside the synthetic data it resolves relative to its package.
  const tools = join(cwd, "tools");
  mkdirSync(tools, { recursive: true });
  copyFileSync(join(root, "package.json"), join(cwd, "package.json"));
  for (const file of ["study.ts", "study-progress.ts", "study-progress-rows.ts", "study-progress-snapshot.ts", "study-progress-update.ts",
    "firmware-map.ts", "map-source.ts", "toml.ts"]) {
    copyFileSync(join(root, "tools", file), join(tools, file));
  }
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
  const maps = join(cwd, "data/map");
  mkdirSync(join(maps, "MAIN-test"), { recursive: true });
  writeFileSync(join(cwd, "source.md"), "");
  writeFileSync(join(cwd, "data/stock-2022-12.toml"), `[[component]]
board = "PANEL"
version = "test"
name = "undecoded"
bytes = 12345
[[component]]
board = "MAIN"
version = "test"
name = "main"
bytes = 32
decoded_bytes = 16
decoded_sha256 = "${"a".repeat(64)}"
[[component]]
board = "DSP"
version = "test"
name = "dsp"
bytes = 24
decoded_bytes = 12
decoded_sha256 = "${"b".repeat(64)}"
`);
  writeFileSync(join(maps, "MAIN-test.tsv"), header + "0x0\t1\tcode\tstart\tcpu\tsource.md\t\n");
  writeFileSync(join(maps, "MAIN-test/α.tsv"), header + "0x2\t\tlabel\tother\tbench\tsource.md\tcafé\n");
  writeFileSync(join(maps, "MAIN-test/z.tsv"), header + "0x1\t\tlabel\tpoint\tmanual\tsource.md\t\n");
  writeFileSync(join(maps, "DSP-test.tsv"), header + "0x0\t12\tfree\terased\tcpu\tsource.md\t\n");
  writeFileSync(path, snapshot);
  return { cwd, maps, progress, path };
}

function grouped(value: number | bigint): string {
  return String(value).replace(/\B(?=(\d{3})+$)/g, ",");
}

test("the docs/status.md evidence table tracks live maps", () => {
  const status = readFileSync(join(root, "docs/status.md"), "utf8").split(/\r?\n/);
  for (const { board, version, counts, rows } of publicMaps(root)) {
    const row = `| ${[`**${board} ${version}**`, ...counts.map(grouped), grouped(rows.length)].join(" | ")} |`;
    assert.ok(status.includes(row), `Update docs/status.md from study progress: ${row}`);
  }
});

test("checked-in progress snapshots validate against the stock profile and account for every function", () => {
  const { component } = loadStockProfile(root);
  assert.ok(Array.isArray(component));
  const snapshots = loadSnapshots(root, component);
  assert.deepEqual([...snapshots.keys()].sort(), ["DSP", "MAIN", "PANEL"]);
  for (const [board, { counts }] of snapshots) {
    assert.equal(counts.failed, 0n, `${board} failed`);
    assert.equal(counts.timeout, 0n, `${board} timeout`);
    assert.equal(counts.ok + (counts.truncated ?? 0n), counts.functions, board);
    assert.ok(counts.functions > 0n, `${board} has no functions`);
  }
});

test("progressRowCounts applies the caller minimum per function but sums all map-named bytes", () => {
  const functions = [
    { size: 9007199254740993n, callers: 9n, nameSource: "map" },
    { size: 2n, callers: 10n, nameSource: "map" },
    { size: 2n, callers: 10n, nameSource: "map" },
    { size: 7n, callers: 9007199254740992n, nameSource: "Map" },
    { size: 8n, callers: 9007199254740993n, nameSource: "auto" },
  ];
  assert.deepEqual(progressRowCounts(functions.values(), []), {
    counts: { top_called_min_callers: 10n, top_called_named: 2n, top_called_total: 4n },
    bytes: { map_named_functions: 9007199254740997n },
    references: { io_named: 0n, io_total: 0n, ram_named: 0n, ram_total: 0n, flash_named: 0n, flash_total: 0n },
  });
  assert.deepEqual(progressRowCounts(functions, [], 9007199254740993n).counts, {
    top_called_min_callers: 9007199254740993n, top_called_named: 0n, top_called_total: 1n,
  });
});

test("progressRowCounts counts distinct raw addresses per region, named if any row uses the map", () => {
  const references = [
    { region: "io", address: "0xA", nameSource: "auto" },
    { region: "io", address: "0xA", nameSource: "map" },
    { region: "io", address: "0xA", nameSource: "map" },
    { region: "io", address: "0xa", nameSource: "Map" },
    { region: "ram", address: "0xA", nameSource: "auto" },
    { region: "ram", address: "0xB", nameSource: "map" },
    { region: "ram", address: "0xb", nameSource: "map" },
    { region: "ram", address: "0xC", nameSource: "auto" },
    { region: "flash", address: "0xA", nameSource: "map" },
    { region: "flash", address: "0xA", nameSource: "auto" },
    { region: "flash", address: "0x0A", nameSource: "map" },
    { region: "flash", address: "0xa", nameSource: "map" },
    { region: "RAM", address: "0xC", nameSource: "map" },
    { region: "__proto__", address: "0xD", nameSource: "map" },
  ];
  assert.deepEqual(progressRowCounts([], references.values()), {
    counts: { top_called_min_callers: 10n, top_called_named: 0n, top_called_total: 0n },
    bytes: { map_named_functions: 0n },
    references: { io_named: 1n, io_total: 2n, ram_named: 2n, ram_total: 4n, flash_named: 3n, flash_total: 3n },
  });
});

test("formatSnapshotToml reproduces all three checked-in snapshots byte for byte", () => {
  const { component } = loadStockProfile(root);
  assert.ok(Array.isArray(component));
  const snapshots = loadSnapshots(root, component);
  assert.equal(snapshots.size, 3);
  for (const loaded of snapshots.values()) {
    const original = readFileSync(join(root, `data/progress/${loaded.board}-${loaded.version}.toml`));
    assert.deepEqual(Buffer.from(formatSnapshotToml(loaded)), original, loaded.board);
  }
});

test("formatSnapshotToml orders fields and preserves exact counts, warning names and escapes", t => {
  const { read } = snapshotFixture(t);
  const header = `# Aggregate, public-safe static-analysis milestone snapshot for MAIN test.
# Generated from a private decomp-export board directory with:
#   mise run study progress --update-from "$DECOMP/decomp"
# Contains integer counts, tool versions and digests only — no code or strings.

`;
  const canonical = snapshot
    .replace('processor_module = "example"', String.raw`processor_module = "caf\u00e9 \"v\" \\ \b\t\n\f\r\u001b\u007f"`)
    .replace("map_named = 1", "inline_call_sites = 0\ninline_handler_entries = 2\ninline_switch_sites = 1\nmap_named = 1")
    .replace("undefined_ranges = 1", "truncated = 0\nundefined_ranges = 1")
    .replace("warnings = 3", "warnings = 9007199254740995")
    .replace("first = 1\nsecond = 2", "10 = 1\n2 = 0\nZ = 1\n__proto__ = 9007199254740993\na-b = 0");
  const unordered = canonical.trimEnd().split("\n\n").map(block => {
    const lines = block.split("\n");
    const first = block.startsWith("[") ? lines.shift() : 'ignored = "not metadata"';
    return [first, ...lines.reverse()].join("\n");
  }).join("\n\n");
  const loaded = read(unordered.replace("\\u00e9", "é"));
  assert.ok(!Object.hasOwn(loaded, "ignored"));
  assert.equal(loaded.processorModule, 'café "v" \\ \b\t\n\f\r\x1b\x7f');
  assert.equal(loaded.warnings.__proto__, 9007199254740993n);
  const rendered = formatSnapshotToml(loaded);
  assert.equal(rendered, header + canonical);
  assert.deepEqual(read(rendered), loaded);
  const empty = snapshot.replace("warnings = 3", "warnings = 0").replace("first = 1\nsecond = 2\n", "");
  assert.equal(formatSnapshotToml(read(empty)), header + empty);
  assert.throws(() => read(canonical.replace("10 = 1", "10 = 2")), /sum of \[warnings\] must equal counts.warnings/);
});

test("formatSnapshotToml rejects inputs that cannot round-trip through the Python format", t => {
  const { read } = snapshotFixture(t);
  for (const key of ["", "a.b", "two words", "é", "line\nbreak"]) {
    const loaded = read(snapshot.replace("first = 1", `${JSON.stringify(key)} = 1`));
    assert.equal(loaded.warnings[key], 1n);
    assert.throws(() => formatSnapshotToml(loaded), /\[warnings\] requires bare TOML keys/);
  }
  const loaded = read(snapshot.replace("example", "😀"));
  assert.equal(loaded.ghidraVersion, "😀");
  assert.throws(() => formatSnapshotToml(loaded), /surrogate escapes/);
  const valid = read(snapshot);
  for (const override of [{ board: "MAIN\nx = 1" }, { version: "test\r" }, { board: "MAIN\x7f" }]) {
    assert.throws(() => formatSnapshotToml({ ...valid, ...override }), /control character in snapshot header/);
  }
});

test("study progress matches the complete public report, filters, abbreviations and repeated flags", () => {
  // Read the public source TOML directly, not through the study loaders or formatter.
  const { component } = parse[1.0](readFileSync(join(root, "data/stock-2022-12.toml"), "utf8"));
  assert(Array.isArray(component));
  const maps = publicMaps(root);
  assert.equal(component.length, maps.length);
  const blocks = component.map(entry => {
    const { board, version } = entry as { board: string; version: string };
    const map = maps.find(map => map.board === board && map.version === version);
    assert(map, `${board} ${version}`);
    const { mapped, available, counts, digest } = map;
    const milestone = parse[1.0](readFileSync(join(root, `data/progress/${board}-${version}.toml`), "utf8"));
    const c = milestone.counts as Record<string, bigint>;
    const b = milestone.bytes as Record<string, bigint>;
    const r = milestone.references as Record<string, bigint>;
    const freshness = milestone.map_sha256 === digest ? "matches current map"
      : `milestone ${String(milestone.study_commit).slice(0, 8)}; map updated since`;
    const truncation = Object.hasOwn(c, "truncated") ? `${c.truncated} truncated` : "truncation not measured";
    const ratio = (part: bigint | number, whole: bigint | number, group = true) =>
      `${group ? grouped(part) : part}/${group ? grouped(whole) : whole} (${coveragePercent(part, whole, 1)})`;
    const block = [
      `${board} ${version}`,
      `  public map: ${grouped(mapped)}/${grouped(available)} used flash bytes mapped (${coveragePercent(mapped, available, 1)})`,
      `  evidence rows: ${evidenceSummary(counts)}`,
      `  static snapshot (${freshness}, Ghidra ${milestone.ghidra_version}):`,
      `    decompile health: ${grouped(c.ok)}/${grouped(c.functions)} ok (${truncation}, ${c.failed} failed, ${c.timeout} timeout, ${c.warnings} warnings)`,
      ...(Object.hasOwn(c, "inline_call_sites") ? [
        `    inline switches:  ${c.inline_call_sites} call sites, ${c.inline_switch_sites} switches recovered, ${grouped(c.inline_handler_entries)} handler entries`,
      ] : []),
      `    functions named:  ${ratio(c.map_named, c.functions)}; ${grouped(b.map_named_functions)}/${grouped(b.functions)} function bytes (${coveragePercent(b.map_named_functions, b.functions, 1)})`,
      `    high-fan-in (>=${c.top_called_min_callers} callers): ${c.top_called_named}/${c.top_called_total} named (${coveragePercent(c.top_called_named, c.top_called_total, 1)})`,
      `    call edges named: ${ratio(r.function_named, r.function_total)}`,
      `    unique refs:      ${[["I/O", "io"], ["RAM", "ram"], ["flash", "flash"]]
        .map(([label, key]) => `${label} ${ratio(r[`${key}_named`], r[`${key}_total`], false)}`).join(", ")}`,
      `    undefined flash:  ${grouped(b.undefined)}/${grouped(b.used)} used bytes (${coveragePercent(b.undefined, b.used, 1)}; ${c.undefined_ranges} ranges)`,
    ].join("\n") + "\n";
    runProgress(root, ["--board", board], block);
    if (board === "PANEL") runProgress(root, ["--bo=DSP", "--board=PANEL"], block);
    if (board === "MAIN") runProgress(root, ["--b", "MAIN"], block);
    return block;
  });
  const report = blocks.join("\n");
  runProgress(root, [], report);
  const result = spawnSync(process.execPath, [join(root, script)], { cwd: import.meta.dirname, env: { PATH: "" } });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.deepEqual(result.stdout, Buffer.from(report));
  assert.equal(result.stderr.length, 0);
});

test("study progress preserves argument errors, status 2, widths and quoted values", () => {
  const usage = `usage: python -m ft891study progress [-h] [--board {MAIN,DSP,PANEL}]
                                     [--update-from UPDATE_FROM]`;
  const narrow = `usage: python -m ft891study progress [-h]
                                     [--board {MAIN,DSP,PANEL}]
                                     [--update-from UPDATE_FROM]`;
  const wide = "usage: python -m ft891study progress [-h] [--board {MAIN,DSP,PANEL}] [--update-from UPDATE_FROM]";
  const invalid = (args: string[], reason: string, expected = usage, width = 80) =>
    fails(root, args, 2, `${expected}\npython -m ft891study progress: error: ${reason}`, width);
  const choices = (value: string) => `argument --board: invalid choice: ${value} (choose from 'MAIN', 'DSP', 'PANEL')`;
  invalid(["--board"], "argument --board: expected one argument");
  invalid(["--board=main"], choices("'main'"));
  invalid(["--board", "MAIN DSP"], choices("'MAIN DSP'"));
  invalid(["--board", "'quoted'"], choices(`"'quoted'"`));
  invalid(["--board", "--help"], "argument --board: expected one argument");
  invalid(["--help=no"], "argument -h/--help: ignored explicit argument 'no'");
  invalid(["--=foo"], "ambiguous option: --=foo could match --help, --board, --update-from");
  invalid(["--board", "-1"], choices("'-1'"), narrow, 65);
  invalid(["--board", "dsp"], choices("'dsp'"), wide, 120);
  const unknown = `usage: python -m ft891study [-h]
                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...
python -m ft891study: error: unrecognized arguments: `;
  for (const args of [["--unknown", "value"], ["--", "--board", "MAIN"], ["--coverage"], ["--", "--help"]]) {
    fails(root, args, 2, unknown + args.join(" "));
  }
});

test("direct study progress help is read-only and update attempts redirect without writing", t => {
  const { cwd, path } = fixture(t);
  const files = readdirSync(join(cwd, "data"), { recursive: true }).sort();
  const help = `usage: node tools/study-progress.ts [-h] [--board {MAIN,DSP,PANEL}]

Summarize public map coverage and static milestones (read-only).

options:
  -h, --help            show this help message and exit
  --board {MAIN,DSP,PANEL}
                        show one board
`;
  for (const arg of ["--help", "-h"]) runProgress(cwd, [arg], help);
  for (const args of [["--update-from", "missing"], ["--update-from=missing"], ["--u", "missing"]]) {
    fails(cwd, args, 2, "study progress: read-only; use mise run study progress --update-from PATH to refresh snapshots");
    assert.equal(readFileSync(path, "utf8"), snapshot);
    assert.deepEqual(readdirSync(join(cwd, "data"), { recursive: true }).sort(), files);
  }
});

const mainMap = `MAIN test
  public map: 1/16 used flash bytes mapped (6.2%)
  evidence rows: manual=1  stock-binary=0  cpu=1  bench=1  upstream=0
`;
const mainMilestone = `  static snapshot (matches current map, Ghidra example):
    decompile health: 14/16 ok (truncation not measured, 1 failed, 1 timeout, 3 warnings)
    functions named:  1/16 (6.2%); 5/8 function bytes (62.5%)
    high-fan-in (>=10 callers): 0/0 named (0.0%)
    call edges named: 0/9,007,199,254,740,993 (0.0%)
    unique refs:      I/O 0/0 (0.0%), RAM 1/2 (50.0%), flash 3/16 (18.8%)
    undefined flash:  4/14 used bytes (28.6%; 1 ranges)
`;
const noSnapshot = "  static snapshot: none checked in\n";
const noMap = "  status: no address map, Ghidra board profile, or decomp snapshot yet\n";

function syntheticReport(main: string): string {
  return `PANEL test
  stock file: undecoded (12,345 B) — not decoded yet
${noMap}
${main}
DSP test
  public map: 0/0 used flash bytes mapped (0.0%)
  evidence rows: manual=0  stock-binary=0  cpu=1  bench=0  upstream=0
${noSnapshot}`;
}

test("progress uses stock order, unmeasured truncation, zero denominators and ties to even", t => {
  const { cwd, maps, progress, path } = fixture(t);
  runProgress(cwd, [], syntheticReport(mainMap + mainMilestone));
  writeFileSync(path, snapshot.replace("ok = 14", "ok = 13\ntruncated = 1\ninline_call_sites = 0\ninline_switch_sites = 0\ninline_handler_entries = 1234"));
  const measured = mainMilestone.replace(
    "14/16 ok (truncation not measured, 1 failed, 1 timeout, 3 warnings)",
    "13/16 ok (1 truncated, 1 failed, 1 timeout, 3 warnings)\n    inline switches:  0 call sites, 0 switches recovered, 1,234 handler entries",
  );
  runProgress(cwd, [], syntheticReport(mainMap + measured));
  rmSync(progress, { recursive: true });
  runProgress(cwd, ["--board=MAIN"], mainMap + noSnapshot);
  rmSync(maps, { recursive: true });
  runProgress(cwd, ["--board=MAIN"], `MAIN test\n  stock file: main (32 B) — not decoded yet\n${noMap}`);
});

test("map_sha256 binds raw newlines, UTF-8 relative paths and shard membership without caching", t => {
  const { cwd, maps } = fixture(t);
  const digest = () => loadMaps(cwd).find(table => table.board === "MAIN")!.mapSha256;
  const fresh = () => runProgress(cwd, [], syntheticReport(mainMap + mainMilestone));
  const stale = (map = mainMap) => runProgress(cwd, [], syntheticReport(map + mainMilestone.replace(
    "matches current map", "milestone 01234567; map updated since",
  )));
  const shard = join(maps, "MAIN-test/α.tsv");
  const renamed = join(maps, "MAIN-test/a.tsv");
  const original = readFileSync(shard, "utf8");
  assert.equal(digest(), mapSha256);
  fresh();
  writeFileSync(shard, original.replaceAll("\n", "\r\n"));
  assert.notEqual(digest(), mapSha256);
  stale();
  writeFileSync(shard, original);
  renameSync(shard, renamed);
  stale();
  rmSync(renamed);
  stale(mainMap.replace("bench=1", "bench=0"));
  writeFileSync(shard, original);
  writeFileSync(join(maps, "MAIN-test/ignored.txt"), "not a table");
  assert.equal(digest(), mapSha256);
  fresh();
});

test("progress validates unselected snapshots before printing, with exact semantic errors", t => {
  const { cwd, progress, path } = fixture(t);
  const fail = (reason: string) => fails(cwd, ["--board", "DSP"], 1, `study: ${reason}`);
  for (const [before, after, reason] of [
    ["format_version = 1", "format_version = 2", `${path}: expected format_version = 1`],
    ['version = "test"', 'version = ""', `${path}: missing string field 'version'`],
    ["processor_module =", "other =", `${path}: missing string field 'processor_module'`],
    ["a".repeat(64), "c".repeat(64), `${path}: image_sha256 does not match stock release profile`],
    ["[counts]", "[wrong]", "[counts] must be a table"],
    ["calls = 9007199254740993\ndata_refs = 3", "unknown = 1", "[counts] missing keys: ['calls', 'data_refs']"],
    ["[counts]", "[counts]\nz = 1\na = 2", "[counts] unexpected keys: ['a', 'z']"],
    ["ok = 14", "ok = -1", "[counts].ok must be a non-negative integer"],
    ["failed = 1", "failed = true", "[counts].failed must be a non-negative integer"],
    ["failed = 1", "failed = 1.0", "[counts].failed must be a non-negative integer"],
    ["ok = 14", "ok = 13", `${path}: ok + truncated + failed + timeout must equal functions`],
    ["map_named = 1", "map_named = 17", `${path}: map_named exceeds functions`],
    ["top_called_named = 0", "top_called_named = 1", `${path}: top_called_named exceeds top_called_total`],
    ["total = 16", "total = 17", `${path}: bytes.total does not match decoded_bytes`],
    ["free = 2", "free = 1", `${path}: bytes.used + bytes.free must equal bytes.total`],
    ["undefined = 4", "undefined = 5", `${path}: used-flash breakdown does not sum to bytes.used`],
    ["map_named_functions = 5", "map_named_functions = 9", `${path}: bytes.map_named_functions exceeds bytes.functions`],
    ["flash_named = 3", "flash_named = 17", `${path}: flash_named exceeds flash_total`],
    ["function_total = 9007199254740993", "function_total = 9007199254740992", `${path}: references.function_total must equal counts.calls`],
    ["data_total = 3", "data_total = 4", `${path}: references.data_total must equal counts.data_refs`],
    ["first = 1", "first = 1.0", `${path}: [warnings] must map names to non-negative integers`],
    ["first = 1", "first = -1", `${path}: [warnings] must map names to non-negative integers`],
    ["second = 2", "second = 3", `${path}: sum of [warnings] must equal counts.warnings`],
    ["[warnings]", "[other]", `${path}: [warnings] must map names to non-negative integers`],
  ]) {
    assert.ok(snapshot.includes(before));
    writeFileSync(path, snapshot.replace(before, after));
    fail(reason);
  }
  writeFileSync(path, Buffer.from([0xff]));
  fail("'utf-8' codec can't decode byte 0xff in position 0: invalid start byte");
  writeFileSync(path, snapshot);
  const wrong = join(progress, "PANEL-test.toml");
  renameSync(path, wrong);
  fail(`${wrong}: filename must match MAIN-test.toml`);
  writeFileSync(wrong, snapshot.replace("MAIN", "PANEL"));
  fail(`${wrong}: no decoded stock component for PANEL test`);
});

test("progress reports missing stock files, dangling snapshots and directories with their paths", t => {
  const { cwd, path } = fixture(t);
  rmSync(path);
  symlinkSync("missing.toml", path);
  fails(cwd, [], 1, `study: [Errno 2] No such file or directory: '${path}'`);
  rmSync(path);
  mkdirSync(path);
  fails(cwd, [], 1, `study: [Errno 21] Is a directory: '${path}'`);
  const stock = join(cwd, "data/stock-2022-12.toml");
  rmSync(stock);
  fails(cwd, [], 1, `study: [Errno 2] No such file or directory: '${stock}'`);
});

test("progress requires a TOML integer version, not Python's numerically equal true or 1.0", t => {
  const { cwd, path } = fixture(t);
  for (const value of ["true", "1.0"]) {
    writeFileSync(path, snapshot.replace("format_version = 1", `format_version = ${value}`));
    fails(cwd, [], 1, `study: ${path}: expected format_version = 1`);
  }
});

test("malformed maps fail first; broken TOML and incomplete inline counts never yield partial reports", t => {
  const { cwd, maps, path } = fixture(t);
  const base = join(maps, "MAIN-test.tsv");
  const original = readFileSync(base);
  writeFileSync(path, snapshot + "first = 2\n");
  writeFileSync(base, "bad header\n");
  fails(cwd, ["--board=DSP"], 1, `study: ${base}:1: expected header: address size kind name evidence source note`);
  writeFileSync(base, original);
  const inline = "[counts] inline_call_sites requires inline_switch_sites and inline_handler_entries";
  for (const [bad, reason] of [
    [snapshot + "first = 2\n", `Duplicate property definition\n    at (${path}:${snapshot.split("\n").length}:0)`],
    ["[counts", `Table header is not closed\n    at (${path}:1:0)`],
    [snapshot.replace("[counts]", "[counts]\ninline_call_sites = 1"), inline],
    [snapshot.replace("[counts]", "[counts]\ninline_call_sites = 1\ninline_switch_sites = 0"), inline],
  ]) {
    writeFileSync(path, bad);
    assert.throws(() => formatProgress(cwd), { message: reason });
    fails(cwd, [], 1, `study: ${reason}`);
  }
});

const mainExportManifest = `format_version = 2
board = "MAIN"
version = "test"
image_sha256 = "${"a".repeat(64)}"
study_commit = "0123456789abcde"
map_sha256 = "${mapSha256}"
ghidra_version = "example"
processor_module = 'synthetic café'
processor_module_version = "1"
ghidra_build = "ignored synthetic build"

[settings]
unused = "not public"

[counts]
functions = 4
ok = 2
truncated = 1
failed = 1
timeout = 0
map_named = 2
inline_call_sites = 1
inline_switch_sites = 1
inline_handler_entries = 2
calls = 9007199254740993
data_refs = 9
noreturn = 0
strings = 0
undefined_ranges = 1
warnings = 9007199254740994
ignored_export_counter = 2

[bytes]
total = 16
used = 14
free = 2
functions = 8
other_code = 1
defined_data = 1
undefined = 4

[references]
data_total = 9
data_named = 5
data_named_share = 0.5556
function_total = 9007199254740993
function_named = 9007199254740992
function_named_share = 1.0

[warnings]
second = 9007199254740993
first = 1
`;

// Independent expected bytes: manifest counters and per-row aggregates, not a
// re-rendering of the parser's output. Names, settings and shares are excluded.
const mainUpdated = String.raw`# Aggregate, public-safe static-analysis milestone snapshot for MAIN test.
# Generated from a private decomp-export board directory with:
#   mise run study progress --update-from "$DECOMP/decomp"
# Contains integer counts, tool versions and digests only — no code or strings.

format_version = 1
board = "MAIN"
version = "test"
image_sha256 = "${"a".repeat(64)}"
study_commit = "0123456789abcde"
map_sha256 = "${mapSha256}"
ghidra_version = "example"
processor_module = "synthetic caf\u00e9"
processor_module_version = "1"

[counts]
calls = 9007199254740993
data_refs = 9
failed = 1
functions = 4
inline_call_sites = 1
inline_handler_entries = 2
inline_switch_sites = 1
map_named = 2
noreturn = 0
ok = 2
strings = 0
timeout = 0
top_called_min_callers = 10
top_called_named = 1
top_called_total = 2
truncated = 1
undefined_ranges = 1
warnings = 9007199254740994

[bytes]
defined_data = 1
free = 2
functions = 8
map_named_functions = 5
other_code = 1
total = 16
undefined = 4
used = 14

[references]
data_named = 5
data_total = 9
flash_named = 2
flash_total = 2
function_named = 9007199254740992
function_total = 9007199254740993
io_named = 1
io_total = 2
ram_named = 1
ram_total = 2

[warnings]
first = 1
second = 9007199254740993
`;

const dspExportManifest = `format_version = 2
board = "DSP"
version = "test"
image_sha256 = "${"b".repeat(64)}"
study_commit = "0123456789abcde"
map_sha256 = "${mapSha256}"
ghidra_version = "example"
processor_module = "example"
processor_module_version = "1"

[counts]
calls = 0
data_refs = 1
failed = 0
functions = 1
map_named = 1
noreturn = 0
ok = 1
strings = 0
timeout = 0
undefined_ranges = 0
warnings = 0

[bytes]
defined_data = 0
free = 8
functions = 4
other_code = 0
total = 12
undefined = 0
used = 4

[references]
data_named = 1
data_total = 1
function_named = 0
function_total = 0
`;

const dspUpdated = `# Aggregate, public-safe static-analysis milestone snapshot for DSP test.
# Generated from a private decomp-export board directory with:
#   mise run study progress --update-from "$DECOMP/decomp"
# Contains integer counts, tool versions and digests only — no code or strings.

format_version = 1
board = "DSP"
version = "test"
image_sha256 = "${"b".repeat(64)}"
study_commit = "0123456789abcde"
map_sha256 = "${mapSha256}"
ghidra_version = "example"
processor_module = "example"
processor_module_version = "1"

[counts]
calls = 0
data_refs = 1
failed = 0
functions = 1
map_named = 1
noreturn = 0
ok = 1
strings = 0
timeout = 0
top_called_min_callers = 10
top_called_named = 0
top_called_total = 0
undefined_ranges = 0
warnings = 0

[bytes]
defined_data = 0
free = 8
functions = 4
map_named_functions = 4
other_code = 0
total = 12
undefined = 0
used = 4

[references]
data_named = 1
data_total = 1
flash_named = 0
flash_total = 0
function_named = 0
function_total = 0
io_named = 1
io_total = 1
ram_named = 0
ram_total = 0

[warnings]
`;

function progressTask(cwd: string) {
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  const task = join(root, "mise/tasks/study");
  return (args: string[], stdout: string, status = 0, stderr = "", width = 80) => {
    const env = { ...process.env, PATH: bin, COLUMNS: String(width), NO_COLOR: "1" };
    const result = spawnSync("/bin/bash", [task, "progress", ...args], { cwd, env });
    assert.ifError(result.error);
    const context = `study progress ${args.join(" ")}`;
    assert.equal(result.status, status, `${context}: ${result.stderr}`);
    assert.deepEqual(result.stderr, Buffer.from(stderr), context);
    assert.deepEqual(result.stdout, Buffer.from(stdout), context);
  };
}

function exportFixture(t: TestContext) {
  const checkout = fixture(t);
  const source = realpathSync(mkdtempSync(join(tmpdir(), "study progress=export-")));
  t.after(() => rmSync(source, { recursive: true, force: true }));
  const decomp = join(source, "decomp");
  const main = join(decomp, "MAIN-test");
  const dsp = join(decomp, "DSP-test");
  mkdirSync(main, { recursive: true });
  mkdirSync(dsp);
  const functionHeader = "address\tsize\tname\tname_source\tcallers\tstatus\tfile\n";
  const refHeader = "function\tsite\taddress\taccess\tregion\tname\tname_source\n";
  const files = new Map([
    [join(main, "MANIFEST.toml"), mainExportManifest],
    [join(dsp, "MANIFEST.toml"), dspExportManifest],
    [join(main, "functions.tsv"), (functionHeader
      + "0x0\t4\tsynthetic_private_symbol\tmap\t9\tok\t0x0.c\n"
      + "0x4\t1\tmore_private_text\tmap\t10\tok\t0x4.c\n"
      + "0x5\t2\tunused\tghidra\t9007199254740993\ttruncated\t0x5.c\n"
      + "0x7\t1\tunused\tghidra\t0\tfailed\t0x7.c\n").replaceAll("\n", "\r\n")],
    [join(dsp, "functions.tsv"), functionHeader + "0x0\t4\tother\tmap\t9\tok\t0x0.c\n"],
    [join(main, "data-refs.tsv"), refHeader + [
      ["0xA", "io", "unnamed"], ["0xA", "io", "map"], ["0xa", "io", "unnamed"],
      ["0xA", "ram", "map"], ["0xB", "ram", "unnamed"],
      ["0xA", "flash", "map"], ["0x0A", "flash", "map"], ["0xA", "flash", "unnamed"],
      ["0xA", "ignored", "map"],
    ].map(([address, region, nameSource], index) => `0x0\t${index}\t${address}\tread\t${region}\tunused\t${nameSource}\n`).join("").trimEnd()],
    [join(dsp, "data-refs.tsv"), refHeader + "0x0\t0x0\t0xA\tread\tio\tdsp_only\tmap\n"],
    [join(main, "unused.c"), "unread synthetic text"],
  ]);
  for (const [file, text] of files) writeFileSync(file, text);
  return { ...checkout, source, decomp, main, dsp, files, run: progressTask(checkout.cwd) };
}

const progressUsage = `usage: python -m ft891study progress [-h] [--board {MAIN,DSP,PANEL}]
                                     [--update-from UPDATE_FROM]
`;

test("study progress task owns full help, update argument diagnostics and read routing without Python", t => {
  const { cwd, path } = fixture(t);
  const run = progressTask(cwd);
  const help = progressUsage + `
options:
  -h, --help            show this help message and exit
  --board {MAIN,DSP,PANEL}
                        show or update one board
  --update-from UPDATE_FROM
                        refresh data/progress/*.toml from a private decomp-
                        export directory
`;
  for (const arg of ["--help", "--he", "-h", "-help"]) run([arg], help);
  run(["--u=missing", "--help"], help);
  run(["--help"], help.replace("\n                                     [--update-from", " [--update-from")
    .replace("decomp-\n                        export", "decomp-export"), 0, "", 120);
  run(["--b=MAIN"], mainMap + mainMilestone);
  const invalid = (args: string[], reason: string) =>
    run(args, "", 2, `${progressUsage}python -m ft891study progress: error: ${reason}\n`);
  for (const arg of ["--u", "--update-from"]) invalid([arg], "argument --update-from: expected one argument");
  invalid(["--update-f", "--help"], "argument --update-from: expected one argument");
  invalid(["--update-from", "--", "source"], "argument --update-from: expected one argument");
  invalid(["--help=", "--update-from=missing"], "argument -h/--help: ignored explicit argument ''");
  invalid(["--u=missing", "--b=dsp"], "argument --board: invalid choice: 'dsp' (choose from 'MAIN', 'DSP', 'PANEL')");
  run(["--", "--u=missing"], "", 2, "usage: python -m ft891study [-h]\n"
    + "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n"
    + "python -m ft891study: error: unrecognized arguments: -- --u=missing\n");
  run(["--update-f", "missing export"], "", 1, "study: no matching board MANIFEST.toml found under missing export\n");
  run(["--update-from=--help"], "", 1, "study: no matching board MANIFEST.toml found under --help\n");
  run(["--update-from="], "", 1, "study: no matching board MANIFEST.toml found under .\n");
  assert.equal(readFileSync(path, "utf8"), snapshot);
});

test("study progress updates synthetic root, decomp and single-board inputs in stock order with exact TOML", t => {
  const { run, files, source, decomp, main, progress, path } = exportFixture(t);
  const dsp = join(progress, "DSP-test.toml");
  const wroteMain = "Updated data/progress/MAIN-test.toml\n";
  const wroteDSP = "Updated data/progress/DSP-test.toml\n";
  run(["--board=DSP", "--u=missing", `--update-from=${source}`], wroteDSP);
  assert.equal(readFileSync(path, "utf8"), snapshot);
  assert.deepEqual(readFileSync(dsp), Buffer.from(dspUpdated));
  for (const args of [["--update-from", source], ["--update-f", decomp]]) {
    run(args, wroteMain + wroteDSP);
    assert.deepEqual(readFileSync(path), Buffer.from(mainUpdated));
    assert.deepEqual(readFileSync(dsp), Buffer.from(dspUpdated));
  }
  rmSync(progress, { recursive: true });
  run(["--b=DSP", "--board", "MAIN", "--u", main], wroteMain);
  assert.deepEqual(readdirSync(progress), ["MAIN-test.toml"]);
  assert.deepEqual(readFileSync(path), Buffer.from(mainUpdated));
  for (const [file, text] of files) assert.deepEqual(readFileSync(file), Buffer.from(text), file);
});

test("study progress validates all selected exports before changing any snapshot", t => {
  const { run, source, main, dsp, progress, path } = exportFixture(t);
  const manifest = join(dsp, "MANIFEST.toml");
  const output = join(progress, "DSP-test.toml");
  const args = ["--update-from", source];
  const fail = (reason: string) => {
    run(args, "", 1, `study: ${reason}\n`);
    assert.equal(readFileSync(path, "utf8"), snapshot);
    assert.deepEqual(readdirSync(progress), ["MAIN-test.toml"]);
  };
  for (const [bad, reason] of [
    [dspExportManifest.replace('board = "DSP"', 'board = "MAIN"'), `${manifest}: board and version do not match DSP-test`],
    [dspExportManifest.replace('version = "test"', 'version = "../test"'), `${manifest}: board and version do not match DSP-test`],
    [dspExportManifest.replace("b".repeat(64), "a".repeat(64)), `${output}: image_sha256 does not match stock release profile`],
    [dspExportManifest.replace("total = 12", "total = 13"), `${output}: bytes.total does not match decoded_bytes`],
    [dspExportManifest.replace("ok = 1", "ok = 1.0"), "[counts].ok must be a non-negative integer"],
    [dspExportManifest.replace("function_total = 0", "function_total = 1"), `${output}: references.function_total must equal counts.calls`],
    [dspExportManifest.replace("warnings = 0", "warnings = 1"), `${output}: sum of [warnings] must equal counts.warnings`],
    [dspExportManifest.replace("strings = 0", "inline_call_sites = 1\nstrings = 0"), "[counts] inline_call_sites requires inline_switch_sites and inline_handler_entries"],
    [`${dspExportManifest}\n[warnings]\n"two words" = 0`, "[warnings] requires bare TOML keys"],
    [`${dspExportManifest}\ninvalid = synthetic_private_literal`, `${manifest}: invalid export manifest TOML`],
  ]) {
    writeFileSync(manifest, bad);
    fail(reason);
  }
  run(["--u", main, "--board", "DSP"], "", 1, `study: export directory ${main} is for MAIN, not ['DSP']\n`);
  writeFileSync(manifest, dspExportManifest);
  const missing = join(dsp, "data-refs.tsv");
  rmSync(missing);
  fail(`[Errno 2] No such file or directory: '${missing}'`);
  const functions = join(dsp, "functions.tsv");
  writeFileSync(functions, "size\tcallers\tname_source\nsynthetic_private_literal\t10\tmap\n");
  fail(`${functions}: size and callers must be non-negative decimal integers`);
  run(["--u", source, "--board", "PANEL"], "", 1,
    `study: no matching board MANIFEST.toml found under ${join(source, "decomp")}\n`);
  // An unselected broken export is ignored, unlike a broken selected one.
  run(["--u", source, "--board", "MAIN"], "Updated data/progress/MAIN-test.toml\n");
  assert.equal(readFileSync(path, "utf8"), mainUpdated);
});

test("study progress cannot escape data/progress or mutate a linked export input", t => {
  const { run, cwd, source, main, progress, path } = exportFixture(t);
  const args = ["--u", source];
  const target = join(progress, "DSP-test.toml");
  const input = join(main, "functions.tsv");
  const original = readFileSync(input);
  symlinkSync(input, target);
  run(args, "", 1, `study: ${target}: expected a regular file, not a symlink or other entry\n`);
  assert.equal(readFileSync(path, "utf8"), snapshot);
  assert.deepEqual(readFileSync(input), original);
  rmSync(target);
  renameSync(progress, join(cwd, "outside"));
  symlinkSync(join(cwd, "outside"), progress, "dir");
  run(args, "", 1, `study: ${progress}: expected a regular directory, not a symlink or other entry\n`);
  assert.deepEqual(readdirSync(join(cwd, "outside")), ["MAIN-test.toml"]);
  rmSync(progress);
  renameSync(join(cwd, "outside"), progress);

  const functions = join(main, "functions.tsv");
  const inProgress = join(progress, "functions.tsv");
  renameSync(functions, inProgress);
  symlinkSync(inProgress, functions);
  run(args, "", 1, `study: ${functions}: export overlaps data/progress\n`);
  assert.equal(readFileSync(path, "utf8"), snapshot);
  rmSync(functions);
  renameSync(inProgress, functions);

  rmSync(path);
  linkSync(functions, path);
  run(["--u", main], "Updated data/progress/MAIN-test.toml\n");
  assert.deepEqual(readFileSync(functions), original);
  assert.deepEqual(readFileSync(path), Buffer.from(mainUpdated));
});
