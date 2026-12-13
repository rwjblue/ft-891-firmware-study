import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, globSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { loadMaps } from "../tools/firmware-map.ts";
import { checkSource } from "../tools/map-source.ts";

const root = resolve(import.meta.dirname, "..");
const script = "tools/study-map.ts";
const header = "address\tsize\tkind\tname\tevidence\tsource\tnote";
const example = { address: "0x10", size: "8", kind: "code", name: "example", evidence: "cpu", source: "example.md", note: "" };

function row(fields: Partial<typeof example> = {}): string {
  return Object.values({ ...example, ...fields }).join("\t");
}

function runMap(cwd: string, args: string[], { status = 0, width = 80, stderr = "" }:
    { status?: number; width?: number; stderr?: string } = {}) {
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
  assert.deepEqual(actual.stderr, Buffer.from(stderr), context);
  assert(isUtf8(actual.stdout), context); // Equality on the decoded string is byte-exact.
  return actual.stdout.toString();
}

function fails(cwd: string, args: string[], status: 1 | 2, diagnostic: string) {
  assert.equal(runMap(cwd, args, { status, stderr: `${diagnostic}\n` }), "");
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
  const tools = join(cwd, "tools");
  mkdirSync(tools, { recursive: true });
  copyFileSync(join(root, "package.json"), join(cwd, "package.json"));
  for (const file of ["study-map.ts", "firmware-map.ts", "map-source.ts", "toml.ts"]) {
    copyFileSync(join(root, "tools", file), join(tools, file));
  }
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
  function table(name: string, ...rows: string[]) {
    writeFileSync(join(maps, name), [header, ...rows, ""].join("\n"));
  }
  return { cwd, maps, table };
}

// The three public address spaces in docs/firmware-map.md, not a snapshot of their changing rows.
const images = [
  { board: "DSP", version: "02-05", base: 0x11800000, bytes: 262144 },
  { board: "MAIN", version: "01-10", base: 0, bytes: 393216 },
  { board: "PANEL", version: "01-01", base: 0, bytes: 393216 },
];

function publicRows({ board, version }: typeof images[number]) {
  const stem = `data/map/${board}-${version}`;
  const files = globSync([`${stem}.tsv`, `${stem}/*.tsv`], { cwd: root })
    .filter(file => statSync(join(root, file), { throwIfNoEntry: false })?.isFile());
  assert(files.includes(`${stem}.tsv`));
  return files.flatMap(file => {
    const [title, ...lines] = readFileSync(join(root, file), "utf8").split(/\r\n?|\n/);
    assert.equal(title, header, file);
    if (lines.at(-1) === "") lines.pop();
    return lines.map(line => {
      const [address, size, ...fields] = line.split("\t");
      const text = [board, version, address.replace(/^0x0+(?=.)/, "0x"), size.replace(/^0+/, ""), ...fields].join("\t");
      return { board, text, address: BigInt(address), size: BigInt(size), kind: fields[0], tag: fields[2] };
    });
  });
}

function coveragePercent(mapped: number, available: number): string {
  // Preserve which side of a half-cent the scaled binary value lies on.
  // Near the smallest boundary (0.005), 60 fractional digits already suffice.
  const scaled = (mapped / available * 100).toFixed(64) as `${number}`;
  const cents = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2, roundingMode: "halfEven" });
  return `${cents.format(scaled)}%`;
}

test("study map matches complete public TSVs, filters and coverage byte for byte", () => {
  const rows = images.flatMap(publicRows);
  // One exact match per input row plus strict order uniquely determines the byte stream.
  // Check order as a property, without sorting the inputs like the production reader.
  function listing(args: string[], expected: typeof rows) {
    const [title, ...lines] = runMap(root, args).split("\n");
    assert.equal(title, `board\tversion\t${header}`);
    assert.equal(lines.pop(), "");
    assert.equal(lines.length, expected.length);
    const pending = new Map(expected.map(r => [r.text, r]));
    let prev: typeof rows[number] | undefined;
    for (const line of lines) {
      const r = pending.get(line);
      assert(r, `unexpected or repeated row: ${line}`);
      assert(!prev || prev.board < r.board || (prev.board === r.board &&
        (prev.address < r.address || (prev.address === r.address && prev.size > r.size))), `out of order: ${line}`);
      pending.delete(line);
      prev = r;
    }
    assert.equal(pending.size, 0);
    return lines;
  }
  const all = listing([], rows);
  assert.deepEqual(new Set(all.map(line => line.split("\t", 2).join("\t"))),
    new Set(images.map(({ board, version }) => `${board}\t${version}`)));
  const panelCpu = listing(["--board", "PANEL", "--evidence", "cpu"], rows.filter(r => r.board === "PANEL" && r.tag === "cpu"));
  assert(panelCpu.length > 0, "expected PANEL cpu rows");
  const upstream = listing(["--evidence", "upstream"], rows.filter(r => r.tag === "upstream"));
  assert(upstream.length > 0, "expected upstream rows");
  listing(["--board=MAIN", "--evidence=stock-binary"], rows.filter(r => r.board === "MAIN" && r.tag === "stock-binary"));
  listing(["--evidence", "bench"], rows.filter(r => r.tag === "bench"));
  listing(["--b", "DSP", "--e", "manual"], rows.filter(r => r.board === "DSP" && r.tag === "manual"));

  // Count byte membership instead of traversing nested spans: free wins over code/data.
  const summaries = images.map(({ board, version, base, bytes }) => {
    const entries = rows.filter(r => r.board === board);
    const mask = new Uint8Array(bytes);
    for (const { address, size, kind } of entries) {
      if (kind !== "code" && kind !== "data" && kind !== "free") continue;
      const start = Number(address) - base;
      const end = start + Number(size);
      for (let i = start; i < end; i++) mask[i] |= kind === "free" ? 2 : 1;
    }
    const mapped = mask.filter(b => b === 1).length;
    const available = mask.filter(b => b < 2).length;
    const fraction = available ? ` (${coveragePercent(mapped, available)})` : "";
    const counts = ["manual", "stock-binary", "cpu", "bench", "upstream"]
      .map(tag => `${tag}=${entries.filter(r => r.tag === tag).length}`).join("  ");
    const summary = `${board} ${version}: ${mapped}/${available} flash bytes mapped${fraction}\n  ${counts}\n`;
    assert.equal(runMap(root, ["--board", board, "--coverage"]), summary);
    if (board === "PANEL") {
      assert.equal(runMap(root, ["--board", "DSP", "--board", "PANEL", "--cov", "--coverage"]), summary);
    }
    return summary;
  });
  assert.equal(runMap(root, ["--coverage"]), summaries.join(""));
});

test("study map preserves help, invalid arguments, quoted values and status 2", () => {
  const usage = `usage: python -m ft891study map [-h] [--board {MAIN,PANEL,DSP}]
                                [--evidence {manual,stock-binary,cpu,bench,upstream} |
                                --coverage]`;
  const wide = `usage: python -m ft891study map [-h] [--board {MAIN,PANEL,DSP}] [--evidence {manual,stock-binary,cpu,bench,upstream} |
                                --coverage]`;
  const options = `

options:
  -h, --help            show this help message and exit
  --board {MAIN,PANEL,DSP}
                        show one board
  --evidence {manual,stock-binary,cpu,bench,upstream}
                        show rows with this evidence
  --coverage            summarize evidence counts and non-`;
  assert.equal(runMap(root, ["--help"]), `${usage}${options}erased flash
                        coverage
`);
  assert.equal(runMap(root, ["-h"], { width: 65 }), `${usage}${options}
                        erased flash coverage
`);
  assert.equal(runMap(root, ["-h"], { width: 120 }), `${wide}${options}erased flash coverage\n`);

  const invalid = (args: string[], reason: string) => fails(root, args, 2, `${usage}\npython -m ft891study map: error: ${reason}`);
  invalid(["--board"], "argument --board: expected one argument");
  invalid(["--evidence", "--coverage"], "argument --evidence: expected one argument");
  const boards = "(choose from 'MAIN', 'PANEL', 'DSP')";
  invalid(["--board", "MAIN PANEL"], `argument --board: invalid choice: 'MAIN PANEL' ${boards}`);
  invalid(["--board=main"], `argument --board: invalid choice: 'main' ${boards}`);
  invalid(["--board", "it's"], `argument --board: invalid choice: "it's" ${boards}`);
  invalid(["--evidence", "CPU"], "argument --evidence: invalid choice: 'CPU' (choose from 'manual', 'stock-binary', 'cpu', 'bench', 'upstream')");
  invalid(["--coverage", "--evidence", "cpu"], "argument --evidence: not allowed with argument --coverage");
  invalid(["--evidence", "manual", "--coverage"], "argument --coverage: not allowed with argument --evidence");
  invalid(["--coverage=true"], "argument --coverage: ignored explicit argument 'true'");
  invalid(["--help=no"], "argument -h/--help: ignored explicit argument 'no'");
  invalid(["--=foo"], "ambiguous option: --=foo could match --help, --board, --evidence, --coverage");
  const unknown = `usage: python -m ft891study [-h]
                            {fram-verify,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...
python -m ft891study: error: unrecognized arguments: `;
  fails(root, ["--unknown", "extra"], 2, `${unknown}--unknown extra`);
  fails(root, ["--", "--board", "MAIN"], 2, `${unknown}-- --board MAIN`);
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
  mkdirSync(join(maps, "MAIN-test/ignored.tsv"));
  writeFileSync(join(maps, "MAIN-test/data.tsv"), `${header}\r\n${row({ name: "field", kind: "data", note: "café" })}`);
  table("DSP-test.tsv", row({ address: "0xffc", size: "4", kind: "io", name: "adjacent" }),
    row({ address: "0x1000", size: "256", kind: "free", name: "empty" }), row({ address: "0x1010", kind: "ram" }));
  assert.equal(runMap(cwd, []), `board\tversion\t${header}
DSP\ttest\t0xffc\t4\tio\tadjacent\tcpu\texample.md\t
DSP\ttest\t0x1000\t256\tfree\tempty\tcpu\texample.md\t
DSP\ttest\t0x1010\t8\tram\texample\tcpu\texample.md\t
MAIN\ttest\t0x0\t128\tcode\tbank\tcpu\texample.md\t
MAIN\ttest\t0x10\t8\tdata\tfield\tcpu\texample.md\tcafé
MAIN\ttest\t0x20\t\tcode\tentry\tcpu\texample.md\t
MAIN\ttest\t0x40\t64\tfree\terased\tcpu\texample.md\t
MAIN\ttest\t0x44\t4\tfree\tnested\tcpu\texample.md\t
MAIN\ttest\t0x50\t8\tcode\tpatch\tupstream\texample.md\t
MAIN\ttest\t0x20000000000001\t8\tio\texample\tcpu\texample.md\t
`);
  assert.equal(runMap(cwd, ["--coverage"]), `DSP test: 0/0 flash bytes mapped
  manual=0  stock-binary=0  cpu=3  bench=0  upstream=0
MAIN test: 64/64 flash bytes mapped (100.00%)
  manual=0  stock-binary=0  cpu=6  bench=0  upstream=1
`);
});

test("coverage rounds ties to even and excludes labels and unsized rows", t => {
  const { cwd, table } = fixture(t);
  for (const [mapped, available, expected] of [
    [1, 800, "0.12%"], [3, 800, "0.38%"],           // Exact ties, even below and above.
    [1, 20000, "0.01%"], [3, 20000, "0.01%"],     // Just above 0.005 and just below 0.015.
  ] as const) {
    assert.equal(coveragePercent(mapped, available), expected);
    writeFileSync(join(cwd, "data/stock-2022-12.toml"), `[[component]]
board = "MAIN"
version = "test"
decoded_bytes = ${available}
decoded_sha256 = "${"a".repeat(64)}"
`);
    table("MAIN-test.tsv", row({ size: String(mapped) }), row({ name: "point", size: "" }),
      row({ address: mapped === 1 ? "0x11" : "0x13", size: "4", kind: "label", name: "landmark" }));
    assert.equal(runMap(cwd, ["--coverage"]), `MAIN test: ${mapped}/${available} flash bytes mapped (${expected})
  manual=0  stock-binary=0  cpu=3  bench=0  upstream=0
`);
  }
});

test("normalize a valid 4300-digit zero-padded size", t => {
  const { cwd, table } = fixture(t);
  table("MAIN-test.tsv", row({ size: "8".padStart(4300, "0") }));
  assert.equal(runMap(cwd, []), `board\tversion\t${header}\nMAIN\ttest\t0x10\t8\tcode\texample\tcpu\texample.md\t\n`);
});

test("bad tables fail before printing even when the offending board is filtered out", t => {
  const { cwd, maps, table } = fixture(t);
  table("DSP-test.tsv", row({ address: "0x1000" }));
  const fail = (message: string) => fails(cwd, ["--board", "DSP"], 1, `study: ${message}`);
  const base = join(maps, "MAIN-test.tsv");
  writeFileSync(base, "not a header\n");
  fail(`${base}:1: expected header: address size kind name evidence source note`);
  for (const [bytes, reason] of [
    [[0xff], "byte 0xff in position 79: invalid start byte"],
    [[0xe2, 0x80], "bytes in position 79-80: unexpected end of data"],
    [[0xe2, 0x80, 0x31], "bytes in position 79-80: invalid continuation byte"],
  ] as const) {
    writeFileSync(base, Buffer.concat([Buffer.from(`${header}\n${row()}`), Buffer.from(bytes)]));
    fail(`'utf-8' codec can't decode ${reason}`);
  }
  for (const [bad, reason] of [
    [row().slice(0, -1), "expected 7 tab-separated columns"],
    [row({ address: "0xA" }), "address must be lower-case hex starting with 0x"],
    [row({ size: "0" }), "size must be a positive decimal byte count or blank"],
    [row({ kind: "other" }), "invalid kind 'other'"],
    [row({ size: "1".repeat(4301) }), "Exceeds the limit (4300 digits) for integer string conversion: "
      + "value has 4301 digits; use sys.set_int_max_str_digits() to increase the limit"],
    [row({ name: "NotValid" }), "invalid name 'NotValid'"],
    [row({ evidence: "sim" }), "invalid evidence 'sim'"],
    [row({ evidence: "" }), "invalid evidence ''"],
    [row({ source: "../outside.md" }), "source '../outside.md' must be a repository path or an https URL"],
    [row({ source: "https://example.org:bogus/" }), "invalid https source 'https://example.org:bogus/': "
      + "Port could not be cast to integer value as 'bogus'"],
    [row({ source: "https://github.com/a/b/blob/main/x" }), "GitHub source must pin a 40-character commit"],
    [row({ source: `https://github.com/a/b/blob/${"d".repeat(40)}/%2e%2e/x` }), "GitHub source path must not use dot segments"],
  ]) {
    table("MAIN-test.tsv", bad);
    fail(`${base}:2: ${reason}`);
  }
  table("MAIN-test.tsv", row());
  const order = "3: sort by address, then largest size first";
  for (const [rows, reason] of [
    [[row({ address: "0x20" })], `2: duplicate name 'example' (also at ${base}:2)`],
    [[row({ name: "duplicate_span" })], `2: duplicate address and size (also at ${base}:2)`],
    [[row({ address: "0x14", name: "cross" })], `2: cross overlaps example without nesting (${base}:2)`],
    [[row({ address: "0x30" }), row({ address: "0x20" })], order],
    [[row({ size: "" }), row()], order],
  ] as const) {
    table("MAIN-test/topic.tsv", ...rows);
    fail(`${join(maps, "MAIN-test/topic.tsv")}:${reason}`);
  }
});

test("bind each filename to a decoded component and validate image boundaries and writable RAM", t => {
  const { cwd, maps, table } = fixture(t);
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
  fails(cwd, ["--coverage"], 1, `study: ${join(maps, "DSP-test.tsv")}:2: ram inside a writable image must nest inside a free span`);
  table("DSP-test.tsv");
  table("PANEL-unknown.tsv", row());
  fails(cwd, [], 1, `study: ${join(maps, "PANEL-unknown.tsv")}: no decoded stock component for this filename`);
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
