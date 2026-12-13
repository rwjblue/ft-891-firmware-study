import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { loadMaps } from "./firmware-map.ts";
import { checkSource } from "./map-source.ts";

const root = resolve(import.meta.dirname, "../..");
const script = "tools/node/study-map.ts";
const header = "address\tsize\tkind\tname\tevidence\tsource\tnote";
const example = { address: "0x10", size: "8", kind: "code", name: "example", evidence: "cpu", source: "example.md", note: "" };

function row(fields: Partial<typeof example> = {}): string {
  return Object.values({ ...example, ...fields }).join("\t");
}

function parity(cwd: string, args: string[], status = 0, width = 80) {
  const env = { ...process.env, COLUMNS: String(width), NO_COLOR: "1", PYTHONDONTWRITEBYTECODE: "1" };
  const options = { cwd, env, maxBuffer: 8 * 1024 * 1024 };
  const reference = spawnSync("python", ["-m", "ft891study", "map", ...args], options);
  const actual = spawnSync(process.execPath, [script, ...args], options);
  const context = `study map ${args.join(" ")}`;
  assert.ifError(reference.error);
  assert.ifError(actual.error);
  assert.equal(reference.status, status, `${context}: unexpected oracle result: ${reference.stderr}`);
  assert.equal(actual.status, status, `${context}: ${actual.stderr}`);
  assert.deepEqual(actual.stderr, reference.stderr, context);
  assert.deepEqual(actual.stdout, reference.stdout, context);
  return actual.stdout.toString();
}

function fixture(t: TestContext) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "study-map-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const cwd = join(temp, "study");
  const maps = join(cwd, "data/map");
  mkdirSync(join(maps, "MAIN-test"), { recursive: true });
  writeFileSync(join(cwd, "example.md"), "");
  writeFileSync(join(temp, "outside.md"), "");
  writeFileSync(join(cwd, "data/stock-2022-12.toml"), `
[[component]]
board = "MAIN"
version = "test"
decoded_bytes = 128
decoded_sha256 = "${"a".repeat(64)}"
[[component]]
board = "DSP"
version = "test"
decoded_bytes = 256
decoded_sha256 = "${"b".repeat(64)}"
image_base = 0x1000
image_writable = true
`);
  // Both CLIs locate data relative to their package, not the current directory.
  // Copy the readers so they see the same temporary tables and source paths.
  mkdirSync(join(cwd, "ft891study"));
  for (const name of readdirSync(join(root, "ft891study"))) {
    if (name.endsWith(".py")) copyFileSync(join(root, "ft891study", name), join(cwd, "ft891study", name));
  }
  const tools = join(cwd, "tools/node");
  mkdirSync(tools, { recursive: true });
  copyFileSync(join(root, "package.json"), join(cwd, "package.json"));
  for (const file of ["study-map.ts", "firmware-map.ts", "map-source.ts", "toml.ts"]) {
    copyFileSync(join(import.meta.dirname, file), join(tools, file));
  }
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
  function table(name: string, ...rows: string[]) {
    writeFileSync(join(maps, name), [header, ...rows, ""].join("\n"));
  }
  return { cwd, maps, table };
}

test("study map matches complete public TSVs, filters and coverage byte for byte", () => {
  for (const args of [
    [], ["--coverage"], ["--board", "PANEL", "--evidence", "cpu"], ["--evidence", "upstream"],
    ["--board=MAIN", "--evidence=stock-binary"], ["--evidence", "bench"], ["--b", "DSP", "--e", "manual"],
    ["--board", "DSP", "--board", "PANEL", "--cov", "--coverage"],
  ]) parity(root, args);
  for (const board of ["MAIN", "PANEL", "DSP"]) parity(root, ["--board", board, "--coverage"]);
});

test("study map preserves help, invalid arguments, quoted values and status 2", () => {
  parity(root, ["--help"]);
  parity(root, ["-h"], 0, 65);
  parity(root, ["-h"], 0, 120);
  for (const args of [
    ["--board"], ["--evidence", "--coverage"], ["--board", "MAIN PANEL"], ["--board=main"],
    ["--evidence", "CPU"], ["--coverage", "--evidence", "cpu"], ["--evidence", "manual", "--coverage"],
    ["--coverage=true"], ["--help=no"], ["--unknown", "extra"], ["--", "--board", "MAIN"], ["--=foo"],
  ]) parity(root, args, 2);
});

test("study map needs no Python executable or particular working directory", () => {
  const result = spawnSync(process.execPath, [join(root, script), "--coverage"], {
    cwd: import.meta.dirname, env: { PATH: "" }, encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /MAIN .* flash bytes mapped/);
});

test("merge shards, normalize numeric fields and newlines, and exclude nested free bytes", t => {
  const { cwd, maps, table } = fixture(t);
  table("MAIN-test.tsv", row({ address: "0x00", size: "0128", name: "bank" }),
    row({ address: "0x20", size: "", name: "entry" }), row({ address: "0x20000000000001", kind: "io" }));
  table("MAIN-test/patches.tsv", row({ address: "0x50", name: "patch", evidence: "upstream" }));
  table("MAIN-test/spaces.tsv", row({ address: "0x40", size: "64", kind: "free", name: "erased" }),
    row({ address: "0x44", size: "4", kind: "free", name: "nested" }));
  table("MAIN-test/not-a-table.txt", "not a row");
  writeFileSync(join(maps, "MAIN-test/data.tsv"), `${header}\r\n${row({ name: "field", kind: "data", note: "café" })}`);
  table("DSP-test.tsv", row({ address: "0xffc", size: "4", kind: "io", name: "adjacent" }),
    row({ address: "0x1000", size: "256", kind: "free", name: "empty" }), row({ address: "0x1010", kind: "ram" }));
  parity(cwd, []);
  const coverage = parity(cwd, ["--coverage"]);
  assert.match(coverage, /DSP test: 0\/0 flash bytes mapped\n/);
  assert.match(coverage, /MAIN test: 64\/64 flash bytes mapped \(100.00%\)/);
});

test("coverage rounds ties to even and excludes labels and unsized rows", t => {
  const { cwd, table } = fixture(t);
  writeFileSync(join(cwd, "data/stock-2022-12.toml"), `[[component]]
board = "MAIN"
version = "test"
decoded_bytes = 800
decoded_sha256 = "${"a".repeat(64)}"
`);
  table("MAIN-test.tsv", row({ size: "1" }), row({ name: "point", size: "" }),
    row({ address: "0x11", size: "4", kind: "label", name: "landmark" }));
  assert.match(parity(cwd, ["--coverage"]), /1\/800 flash bytes mapped \(0.12%\)/);
});

test("bad tables fail before printing even when the offending board is filtered out", t => {
  const { cwd, maps, table } = fixture(t);
  table("DSP-test.tsv", row({ address: "0x1000" }));
  const fail = () => parity(cwd, ["--board", "DSP"], 1);
  writeFileSync(join(maps, "MAIN-test.tsv"), "not a header\n");
  fail();
  for (const bytes of [[0xff], [0xe2, 0x80], [0xe2, 0x80, 0x31]]) {
    writeFileSync(join(maps, "MAIN-test.tsv"), Buffer.concat([Buffer.from(`${header}\n${row()}`), Buffer.from(bytes)]));
    fail();
  }
  for (const bad of [row().slice(0, -1), row({ address: "0xA" }), row({ size: "0" }), row({ kind: "other" }),
    row({ size: "1".repeat(4301) }),
    row({ name: "NotValid" }), row({ evidence: "sim" }), row({ source: "../outside.md" }),
    row({ source: "https://example.org:bogus/" }), row({ source: "https://github.com/a/b/blob/main/x" }),
    row({ source: `https://github.com/a/b/blob/${"d".repeat(40)}/%2e%2e/x` })]) {
    table("MAIN-test.tsv", bad);
    fail();
  }
  table("MAIN-test.tsv", row());
  for (const rows of [
    [row({ address: "0x20" })], [row({ name: "duplicate_span" })], [row({ address: "0x14", name: "cross" })],
    [row({ address: "0x30" }), row({ address: "0x20" })], [row({ size: "" }), row()],
  ]) {
    table("MAIN-test/topic.tsv", ...rows);
    fail();
  }
});

test("bind each filename to a decoded component and validate image boundaries and writable RAM", t => {
  const { cwd, table } = fixture(t);
  table("MAIN-test.tsv", row({ kind: "ram" }));
  assert.throws(() => loadMaps(cwd), /ram must lie outside/);
  table("MAIN-test.tsv", row({ address: "0x80", kind: "label", size: "" }));
  assert.throws(() => loadMaps(cwd), /label must lie inside/);
  table("MAIN-test.tsv", row());
  for (const [fields, error] of [
    [{ address: "0xff8" }, /code must lie inside/],
    [{ address: "0x10fc", kind: "data" }, /data must lie inside/],
    [{ address: "0xffc", kind: "ram" }, /completely inside/],
    [{ address: "0xffc", kind: "io" }, /io must lie outside/],
    [{ address: "0x1040", kind: "ram", size: "" }, /must nest inside/],
  ] as const) {
    table("DSP-test.tsv", row(fields));
    assert.throws(() => loadMaps(cwd), error);
  }
  parity(cwd, ["--coverage"], 1);
  table("DSP-test.tsv");
  table("PANEL-unknown.tsv", row());
  parity(cwd, [], 1);
});

test("sources stay inside the repo or use HTTPS with immutable GitHub paths and API refs", t => {
  const { cwd } = fixture(t);
  symlinkSync("../outside.md", join(cwd, "escape.md"));
  symlinkSync("../", join(cwd, "parent"), "dir");
  const sha = "d".repeat(40);
  const github = "https://github.com/a/b/blob/";
  const raw = "https://raw.githubusercontent.com/a/b/";
  const api = "https://api.github.com/repos/a/b/contents/file.md";
  for (const source of ["example.md", "https://example.org/ref", `${github}${sha}/file.md#L1`, `${raw}${sha}/file.md`,
    `${api}?ref=${sha}`, `https://api.github.com/repos/a/b/git/trees/${sha}`]) {
    checkSource(cwd, source);
  }
  for (const source of ["", "missing.md", "../outside.md", join(cwd, "example.md"), "escape.md", "parent/../example.md",
    "http://example.org/ref", "https:///ref", "https://example.org:65536/", "https://example.org/a b"]) {
    assert.throws(() => checkSource(cwd, source), /source/, source);
  }
  for (const source of [`${github}main/${sha}`, `${github}${sha}d/file`, `${raw}main/file`, `${api}?ref=main`, api,
    `${api}?ref=${sha}&ref=`, `https://GITHUB%2ecom./a/b/blob/main/x`, "https://gist.github.com/unpinned"]) {
    assert.throws(() => checkSource(cwd, source), /40-character commit/, source);
  }
  for (const path of ["../main", "%2E%2E/main", "folder%5C..%5Cmain", "folder%2f.%2fx"]) {
    assert.throws(() => checkSource(cwd, `${github}${sha}/${path}`), /dot segments/, path);
  }
});
