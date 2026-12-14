import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { coverage, decodeUtf8, evidence, loadMaps, loadStockProfile } from "../tools/firmware-map.ts";
import { progressRowCounts } from "../tools/study-progress-rows.ts";
import { formatSnapshotToml, loadSnapshots } from "../tools/study-progress-snapshot.ts";
import { formatProgress } from "../tools/study-progress.ts";

const root = resolve(import.meta.dirname, "..");
const script = "tools/study-progress.ts";

function compare(cwd: string, args: string[], status = 0, width = 80) {
  const env = { ...process.env, COLUMNS: String(width), NO_COLOR: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const expected = spawnSync("python", ["-m", "ft891study", "progress", ...args], { cwd, env });
  const actual = spawnSync(process.execPath, [script, ...args], { cwd, env });
  assert.ifError(expected.error);
  assert.ifError(actual.error);
  assert.equal(expected.status, status, `unexpected oracle result: ${expected.stderr}`);
  assert.equal(actual.status, status, `${args.join(" ")}: ${actual.stderr}`);
  assert.deepEqual(actual.stdout, expected.stdout, args.join(" "));
  assert.deepEqual(actual.stderr, expected.stderr, args.join(" "));
  if (status) assert.equal(actual.stdout.length, 0);
  return actual.stdout.toString();
}

// The Python table_digest for the three synthetic MAIN tables below.
const mapSha256 = "b1ce9d2575bffc82ea958f4e284af5638f6646bc00a893b73f7ae29bb44431a5";
const header = "address\tsize\tkind\tname\tevidence\tsource\tnote\n";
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
  // Both entry points resolve data relative to their package, not the cwd.
  mkdirSync(join(cwd, "ft891study"));
  for (const file of readdirSync(join(root, "ft891study"))) {
    if (file.endsWith(".py")) copyFileSync(join(root, "ft891study", file), join(cwd, "ft891study", file));
  }
  const tools = join(cwd, "tools");
  mkdirSync(tools, { recursive: true });
  copyFileSync(join(root, "package.json"), join(cwd, "package.json"));
  for (const file of ["study-progress.ts", "study-progress-snapshot.ts", "firmware-map.ts", "map-source.ts", "toml.ts"]) {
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

test("the docs/status.md evidence table tracks live maps", () => {
  // Match Python's splitlines() without trimming the Markdown rows.
  const status = decodeUtf8(readFileSync(join(root, "docs/status.md"))).split(/\r\n|[\n-\r\x1c-\x1e\x85\u2028\u2029]/);
  const grouped = new Intl.NumberFormat("en-US").format;
  for (const table of loadMaps(root)) {
    const { counts } = coverage(table);
    const label = `**${table.board} ${table.version}**`;
    const values = evidence.map(tag => grouped(counts[tag]));
    const row = `| ${[label, ...values, grouped(table.rows.length)].join(" | ")} |`;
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
  const report = compare(root, []);
  for (const [board, version] of Object.entries({ MAIN: "01-10", DSP: "02-05", PANEL: "01-01" })) {
    const block = compare(root, ["--board", board]);
    assert.ok(block.startsWith(`${board} ${version}\n`), block);
    assert.match(block, /static snapshot \(/);
    assert.match(block, /decompile health:/);
    assert.match(block, /functions named:/);
    if (board === "DSP") assert.doesNotMatch(block, /MAIN|PANEL/);
    assert.ok(report.includes(block), board);
  }
  compare(root, ["--bo=DSP", "--board=PANEL"]);
  compare(root, ["--b", "MAIN"]);
  const result = spawnSync(process.execPath, [join(root, script)], { cwd: import.meta.dirname, env: { PATH: "" } });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), report);
});

test("study progress preserves argument errors, status 2 and quoted values", () => {
  for (const args of [
    ["--board"], ["--board=main"], ["--board", "MAIN DSP"], ["--board", "'quoted'"], ["--board", "--help"],
    ["--help=no"], ["--=foo"], ["--unknown", "value"], ["--", "--board", "MAIN"], ["--coverage"],
  ]) compare(root, args, 2);
  compare(root, ["--board", "-1"], 2, 65);
  compare(root, ["--board", "dsp"], 2, 120);
});

test("direct study progress help is read-only and update attempts redirect without writing", t => {
  const { cwd, path } = fixture(t);
  for (const arg of ["--help", "-h"]) {
    const result = spawnSync(process.execPath, [script, arg], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--board \{MAIN,DSP,PANEL\}/);
    assert.match(result.stdout, /read-only/);
    assert.doesNotMatch(result.stdout, /update-from/);
    assert.equal(result.stderr, "");
  }
  for (const args of [["--update-from", "missing"], ["--update-from=missing"], ["--u", "missing"]]) {
    const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /read-only; use mise run study progress --update-from PATH/);
    assert.equal(readFileSync(path, "utf8"), snapshot);
  }
});

test("progress uses stock order, unmeasured truncation, zero denominators and ties to even", t => {
  const { cwd, maps, progress, path } = fixture(t);
  const report = compare(cwd, []);
  assert.match(report, /^PANEL test\n  stock file: undecoded \(12,345 B\) — not decoded yet/);
  assert.match(report, /1\/16 used flash bytes mapped \(6\.2%\)/);
  assert.match(report, /truncation not measured, 1 failed, 1 timeout, 3 warnings/);
  assert.match(report, /0\/9,007,199,254,740,993 \(0\.0%\)/);
  assert.match(report, /flash 3\/16 \(18\.8%\)/);
  assert.match(report, /DSP test\n  public map: 0\/0 used flash bytes mapped \(0\.0%\)/);
  assert.match(report, /static snapshot: none checked in/);
  writeFileSync(path, snapshot.replace("ok = 14", "ok = 13\ntruncated = 1\ninline_call_sites = 0\ninline_switch_sites = 0\ninline_handler_entries = 1234"));
  assert.match(compare(cwd, []), /1 truncated, .*\n    inline switches:  0 call sites, 0 switches recovered, 1,234 handler entries/);
  rmSync(progress, { recursive: true });
  assert.match(compare(cwd, ["--board=MAIN"]), /none checked in/);
  rmSync(maps, { recursive: true });
  assert.match(compare(cwd, ["--board=MAIN"]), /stock file: main/);
});

test("map_sha256 binds raw newlines, UTF-8 relative paths and shard membership without caching", t => {
  const { cwd, maps } = fixture(t);
  const digest = () => loadMaps(cwd).find(table => table.board === "MAIN")!.mapSha256;
  const fresh = () => assert.match(compare(cwd, []), /matches current map/);
  const stale = () => assert.match(compare(cwd, []), /milestone 01234567; map updated since/);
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
  stale();
  writeFileSync(shard, original);
  writeFileSync(join(maps, "MAIN-test/ignored.txt"), "not a table");
  assert.equal(digest(), mapSha256);
  fresh();
});

test("progress validates unselected snapshots before printing, with exact semantic errors", t => {
  const { cwd, progress, path } = fixture(t);
  const fail = () => compare(cwd, ["--board", "DSP"], 1);
  for (const [before, after] of [
    ["format_version = 1", "format_version = 2"], ["version = \"test\"", "version = \"\""],
    ["processor_module =", "other ="], ["a".repeat(64), "c".repeat(64)], ["[counts]", "[wrong]"],
    ["calls = 9007199254740993\ndata_refs = 3", "unknown = 1"], ["[counts]", "[counts]\nz = 1\na = 2"],
    ["ok = 14", "ok = -1"], ["failed = 1", "failed = true"], ["failed = 1", "failed = 1.0"],
    ["ok = 14", "ok = 13"], ["map_named = 1", "map_named = 17"], ["top_called_named = 0", "top_called_named = 1"],
    ["total = 16", "total = 17"], ["free = 2", "free = 1"], ["undefined = 4", "undefined = 5"],
    ["map_named_functions = 5", "map_named_functions = 9"], ["flash_named = 3", "flash_named = 17"],
    ["function_total = 9007199254740993", "function_total = 9007199254740992"], ["data_total = 3", "data_total = 4"],
    ["first = 1", "first = 1.0"], ["first = 1", "first = -1"], ["second = 2", "second = 3"], ["[warnings]", "[other]"],
  ]) {
    assert.ok(snapshot.includes(before));
    writeFileSync(path, snapshot.replace(before, after));
    fail();
  }
  writeFileSync(path, Buffer.from([0xff]));
  fail();
  writeFileSync(path, snapshot);
  const wrong = join(progress, "PANEL-test.toml");
  renameSync(path, wrong);
  fail();
  writeFileSync(wrong, snapshot.replace("MAIN", "PANEL"));
  fail();
});

test("progress reports missing stock files, dangling snapshots and directories with their paths", t => {
  const { cwd, path } = fixture(t);
  rmSync(path);
  symlinkSync("missing.toml", path);
  compare(cwd, [], 1);
  rmSync(path);
  mkdirSync(path);
  compare(cwd, [], 1);
  rmSync(join(cwd, "data/stock-2022-12.toml"));
  compare(cwd, [], 1);
});

test("progress requires a TOML integer version, not Python's numerically equal true or 1.0", t => {
  const { cwd, path } = fixture(t);
  for (const value of ["true", "1.0"]) {
    writeFileSync(path, snapshot.replace("format_version = 1", `format_version = ${value}`));
    const expected = spawnSync("python", ["-m", "ft891study", "progress"], { cwd, encoding: "utf8" });
    assert.equal(expected.status, 0, expected.stderr);
    assert.match(expected.stdout, /matches current map/);
    const actual = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
    assert.equal(actual.status, 1);
    assert.equal(actual.stdout, "");
    assert.equal(actual.stderr, `study: ${path}: expected format_version = 1\n`);
  }
});

test("malformed maps fail first; broken TOML and incomplete inline counts never yield partial reports", t => {
  const { cwd, maps, path } = fixture(t);
  const base = join(maps, "MAIN-test.tsv");
  const original = readFileSync(base);
  writeFileSync(path, snapshot + "first = 2\n");
  writeFileSync(base, "bad header\n");
  compare(cwd, ["--board=DSP"], 1);
  writeFileSync(base, original);
  // Use native parser locations and a direct diagnostic instead of a Python traceback.
  for (const [bad, pythonError, nodeError] of [
    [snapshot + "first = 2\n", /Cannot overwrite a value/, /Duplicate property definition/],
    ["[counts", /Expected '\]'/, /Table header is not closed/],
    [snapshot.replace("[counts]", "[counts]\ninline_call_sites = 1"), /KeyError: 'inline_switch_sites'/,
      /inline_call_sites requires inline_switch_sites and inline_handler_entries/],
    [snapshot.replace("[counts]", "[counts]\ninline_call_sites = 1\ninline_switch_sites = 0"), /KeyError: 'inline_handler_entries'/,
      /inline_call_sites requires inline_switch_sites and inline_handler_entries/],
  ] as const) {
    writeFileSync(path, bad);
    assert.throws(() => formatProgress(cwd), nodeError);
    const expected = spawnSync("python", ["-m", "ft891study", "progress"], { cwd, encoding: "utf8" });
    const actual = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
    for (const result of [expected, actual]) {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
    }
    assert.match(expected.stderr, pythonError);
    assert.match(actual.stderr, nodeError);
    if (!bad.includes("inline_call_sites")) {
      assert.ok(actual.stderr.includes(path));
      assert.match(actual.stderr, /MAIN-test\.toml:\d+:\d+/);
    }
  }
});
