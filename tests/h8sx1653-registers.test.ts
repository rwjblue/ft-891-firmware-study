import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { boardTsv, extract, mapTsv, parseManualPage, readRegisters, registerTsv } from "../tools/h8sx1653-registers.ts";

const header = "address\tbits\tabbreviation\tmodule\tregister";

test("parseManualPage folds wrapped names, uses register bits and stops at notes", () => {
  const page = "register\r\n  Sample\t\u00a0gate*  G_1  8  H'FEA42  Demo port  32  α/β \r"
    + "\u001fregister\t\u0085Flags  F 16 H'FFF20 UNIT read/—\u2028"
    + " Count**  C 32 H'FEA44 UNIT_2 8 fast/slow\n\tNote: H'FEA42\nBad H'FFF20";
  assert.deepEqual(parseManualPage(page), [
    { address: 0xffea42, bits: 8, abbreviation: "G_1", module: "Demo port", register: "Sample gate register" },
    { address: 0xffff20, bits: 16, abbreviation: "F", module: "UNIT", register: "Flags" },
    { address: 0xffea44, bits: 32, abbreviation: "C", module: "UNIT_2", register: "Count*" },
  ]);
});

test("parseManualPage rejects malformed rows with a standalone five-digit address", () => {
  assert.deepEqual(parseManualPage("H'FEA400 H'FEA40_ H'FEA40é H'fea40 H'FEA4"), []);
  const row = "Test  EX 8 H'FEA40 UNIT 16 a/b";
  // Unicode 17's new letters end a word in Python 3.14, but remain intact in names and errors.
  assert.equal(parseManualPage(`\u088f${row}`)[0].register, "\u088fTest");
  for (const line of [
    "Broken H'FEA40.", "H'FEA40\u088f", row.replace("  ", " "), row.replace("EX", "1X"), row.replace("8", "24"),
    row.replace("UNIT", "UNIT  port"), row.replace("16", "64"), row.replace("a/b", "a"), `${row} extra`,
  ]) {
    assert.throws(() => parseManualPage(`  ${line}\t`), { message: `unrecognized register row: ${line}` });
  }
});

test("registerTsv quotes only special fields, doubles quotes and ends each row with LF", () => {
  const row = { address: 0xffeabc, bits: 16, abbreviation: "Ab", module: "A\tB", register: 'A "label"' };
  assert.equal(registerTsv([]), `${header}\n`);
  assert.equal(registerTsv([row, { ...row, module: "A\rB", register: "C\nD" }]),
    `${header}\n0xffeabc\t16\tAb\t"A\tB"\t"A ""label"""\n0xffeabc\t16\tAb\t"A\rB"\t"C\nD"\n`);
});

function syntheticPages(): string[] {
  const pages = Array<string>(11).fill("REJ09B0219-0100 Rev.1.00");
  for (let i = 369; i >= 0; i--) {
    const address = (0xfea00 + i).toString(16).toUpperCase();
    pages[i % 11] += `\nSample "${i}"  R${i} 8 H'${address} TEST 16 a/b`;
  }
  return pages;
}

const prefix = "\f".repeat(926) + "outside H'FEA00\f";

test("extract sorts all 370 entries from PDF pages 928–938 and renders exact TSV", () => {
  const text = prefix + syntheticPages().join("\f") + "\foutside H'FEA00";
  const expected = Array.from({ length: 370 }, (_, i) =>
    `0x${(0xffea00 + i).toString(16)}\t8\tR${i}\tTEST\t"Sample ""${i}"""\n`);
  assert.equal(registerTsv(extract(text)), `${header}\n${expected.join("")}`);
});

test("extract requires the pinned revision on all eleven pages, exact count and valid spans", () => {
  const pages = syntheticPages();
  const text = prefix + pages.join("\f");
  for (const invalid of [
    prefix + pages.slice(0, -1).join("\f"), "\f" + text,
    text.replace("REJ09B0219-0100", "REJ09B0219-0200"), text.replace(pages[5], pages[5].replace("Rev.1.00", "Rev.1.01")),
  ]) {
    assert.throws(() => extract(invalid), /expected form-feed-separated PDF pages 928–938/);
  }
  assert.throws(() => extract(text.replace(/Sample "0"[^\f\n]*/, "")), /expected 370 register entries, found 369/);
  assert.throws(() => extract(text + "\nExtra  E 8 H'FFF20 T a/b"), /expected 370 register entries, found 371/);
  for (const invalid of [text.replace("R0 8", "R0 16"), text.replace("R0 8 H'FEA00", "R0 8 H'FE9FF")]) {
    assert.throws(() => extract(invalid), /invalid, overlapping or unsorted register/);
  }
});

function tempDir(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "h8sx1653-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(t: TestContext) {
  const path = join(tempDir(t), "registers.tsv");
  return (data: string | Buffer) => {
    writeFileSync(path, data);
    return readRegisters(path);
  };
}

test("duplicate abbreviations use module families, then addresses for remaining collisions", t => {
  const read = fixture(t);
  const registers = read(`${header}
0xffea01\t8\tEX\tTEST_0\tExample one
0xffea02\t8\tEX\tTEST_0\tExample one alias
0xffea03\t8\tEX\tOTHER_0\tExample two
0xffea04\t8\tEx\tI/O port_12\tExample three
`);
  const rows = mapTsv(registers).trimEnd().split("\n").slice(1).map(line => line.split("\t"));
  assert.deepEqual(rows.map(row => row[3]), ["io_test_ex_ffea01", "io_test_ex_ffea02", "io_other_ex", "io_i_o_port_ex"]);
  for (const [, size, kind, , evidence] of rows) assert.deepEqual([size, kind, evidence], ["1", "io", "manual"]);
  assert.equal(rows[0].at(-1), "Example one (TEST_0).");
});

test("both checked-in board tables match the shared H8SX/1653 source byte for byte", () => {
  assert.equal(readRegisters().length, 370);
  const expected = Buffer.from(boardTsv());
  for (const board of ["MAIN-01-10", "PANEL-01-01"]) {
    const path = resolve(import.meta.dirname, "../data/map", board, "registers.tsv");
    assert.ok(readFileSync(path).equals(expected), `${path} differs from the shared register source`);
  }
});

test("watchdog word-write aliases precede and preserve the byte registers", () => {
  const watchdog = boardTsv().split("\n").slice(1).map(line => line.split("\t"))
    .filter(([address]) => Number(address) >= 0xffffa4 && Number(address) <= 0xffffa7)
    .map(([address, size, , name]) => [address, size, name]);
  assert.deepEqual(watchdog, [
    ["0xffffa4", "2", "io_wdt_tcnt_tcsr_write"],
    ["0xffffa4", "1", "io_tcsr"],
    ["0xffffa5", "1", "io_tcnt"],
    ["0xffffa6", "2", "io_wdt_rstcsr_write"],
    ["0xffffa7", "1", "io_rstcsr"],
  ]);
});

test("registers can be adjacent and fill either I/O range through its last byte", t => {
  const read = fixture(t);
  const registers = read(`${header}\r\nFFEA00\t8\tA\tT\tFirst\r0Xff_fe_fe\t１６\tB\tT\tWord\n`
    + "0xffff20\t32\tC\tT\tLong\n0xffff24\t8\tD\tT\tAdjacent\n0xffffff\t8\tE\tT\tLast");
  assert.deepEqual(registers.map(({ address, bits }) => [address, bits]), [
    [0xffea00, 8], [0xfffefe, 16], [0xffff20, 32], [0xffff24, 8], [0xffffff, 8],
  ]);
});

test("register validation rejects invalid fields, crossing a boundary, overlap and unsorted input", t => {
  const read = fixture(t);
  const valid = "0xffea01\t8\tEX\tTEST\tExample";
  for (const row of [
    valid.replace("\t8\t", "\t24\t"), valid.replace("EX", "1X"), valid.replace("EX", "E-X"),
    valid.replace("TEST", ""), valid.replace("Example", ""),
    valid.replace("ffea01", "ffe9ff"), valid.replace("ffea01", "ffff1f"),
    "0xfffeff\t16\tEX\tTEST\tWord", "0xfffffd\t32\tEX\tTEST\tLong",
    `0xffea00\t16\tA\tTEST\tWord\n${valid}`, `0xffea02\t8\tA\tTEST\tLater\n${valid}`,
  ]) {
    assert.throws(() => read(`${header}\n${row}\n`), /invalid, overlapping or unsorted register/, row);
  }
});

test("register reader rejects malformed TSV and partial integers", t => {
  const read = fixture(t);
  assert.throws(() => read("\ufeff" + header), /invalid register header/);
  assert.throws(() => read(Buffer.from([0xff])), /can't decode/);
  for (const line of ["", "0xffea00\t8\tA\tTEST", "0xffea00\t8\tA\tTEST\tFirst\textra"]) {
    assert.throws(() => read(`${header}\n${line}\n`), /:2: expected 5 tab-separated columns/);
  }
  assert.throws(() => read(`${header}\n0xffea00z\t8\tA\tTEST\tFirst`), /:2: invalid base 16 integer/);
  for (const bits of ["8.0", "\u{11de8}"]) {
    assert.throws(() => read(`${header}\n0xffea00\t${bits}\tA\tTEST\tFirst`), /:2: invalid base 10 integer/);
  }
});

function cli(t: TestContext) {
  // Never launch the generator from a checkout, even if TMPDIR points inside one.
  const cwd = tempDir(t);
  for (let dir = cwd; dirname(dir) !== dir; dir = dirname(dir)) {
    assert(!existsSync(join(dir, ".git")) && !existsSync(join(dir, ".jj")), `temporary directory inside ${dir}`);
  }
  const root = join(cwd, "copy");
  const script = "tools/h8sx1653-registers.ts";
  const source = "data/h8sx1653/registers.tsv";
  for (const file of [script, "tools/firmware-map.ts", "tools/map-source.ts", "tools/toml.ts", "tools/unicode16.ts",
    "package.json", "node_modules/@ltd/j-toml", source]) {
    cpSync(resolve(import.meta.dirname, "..", file), join(root, file), { recursive: true });
  }
  const maps = join(root, "data/map");
  mkdirSync(maps);
  function run(args: string[], status = 0, error?: RegExp | string) {
    const result = spawnSync(process.execPath, [join(root, script), ...args], { cwd });
    assert.ifError(result.error);
    assert.equal(result.status, status, `${args.join(" ")}: ${result.stderr}`);
    if (typeof error === "string") assert.equal(result.stderr.toString(), error, JSON.stringify(args));
    else if (error) assert.match(result.stderr.toString(), error);
    else assert.equal(result.stderr.length, 0);
    if (status) assert.equal(result.stdout.length, 0);
    return result.stdout;
  }
  return { run, cwd, maps, source: join(root, source) };
}

const program = "node tools/h8sx1653-registers.ts";
const usage = `usage: ${program} [-h] {extract,generate} ...`;
const extractUsage = `usage: ${program} extract [-h] text`;
const generateUsage = `usage: ${program} generate [-h]`;

test("register CLI shows help for the active command without reading or generating tables", t => {
  const { run, maps, source } = cli(t);
  rmSync(source);
  const top = `${usage}

Extract H8SX/1653 register facts and generate both boards' I/O maps.

positional arguments:
  {extract,generate}
    extract           print the source TSV from local manual text
    generate          regenerate both board tables from the source TSV

options:
  -h, --help          show this help message and exit
`;
  const options = "\n\noptions:\n  -h, --help  show this help message and exit\n";
  for (const args of [["--help"], ["-h", "generate"], ["--bad", "--he"], ["-hh"]]) {
    assert.equal(run(args).toString(), top);
  }
  for (const args of [["extract", "-h"], ["extract", "missing", "--hel"], ["--", "extract", "--help"]]) {
    assert.equal(run(args).toString(), `${extractUsage}\n\npositional arguments:\n  text${options}`);
  }
  for (const args of [["generate", "--help"], ["generate", "--h", "--bad"], ["--bad", "generate", "-hx"]]) {
    assert.equal(run(args).toString(), generateUsage + options);
  }
  assert.deepEqual(readdirSync(maps), []);
});

test("register CLI reports usage errors before file access and never generates on extra arguments", t => {
  const { run, maps } = cli(t);
  const root = `${usage}\n${program}: error: `;
  const extract = `${extractUsage}\n${program} extract: error: `;
  const generate = `${generateUsage}\n${program} generate: error: `;
  for (const args of [[], ["--"], ["--bad"]]) {
    run(args, 2, root + "the following arguments are required: action\n");
  }
  const invalid = root + "argument action: invalid choice: ";
  const choices = " (choose from 'extract', 'generate')\n";
  run(["other"], 2, invalid + "'other'" + choices);
  run(["other", "--help"], 2, invalid + "'other'" + choices);
  run(["--", "-h"], 2, invalid + "'-h'" + choices);
  for (const args of [["extract"], ["extract", "--bad"], ["extract", "--"]]) {
    run(args, 2, extract + "the following arguments are required: text\n");
  }
  const ignored = "argument -h/--help: ignored explicit argument ";
  run(["--he=yes", "generate"], 2, root + ignored + "'yes'\n");
  run(["extract", "-h="], 2, extract + ignored + "''\n");
  run(["generate", "--help=no"], 2, generate + ignored + "'no'\n");
  run(["generate", "-h-h"], 2, generate + ignored + "'-h'\n");
  const unknown = root + "unrecognized arguments: ";
  run(["extract", "a", "b"], 2, unknown + "b\n");
  run(["--bad", "extract", "a", "--wrong", "b"], 2, unknown + "--bad --wrong b\n");
  run(["extract", "a", "--", "--help"], 2, unknown + "--help\n");
  run(["extract", "--", "a", "--"], 2, unknown + "--\n");
  run(["--bad", "generate"], 2, unknown + "--bad\n");
  for (const extra of [["extra"], ["--"], ["--bad"], ["--", "-h"], ["--helpx"], ["-xh"]]) {
    run(["generate", ...extra], 2, unknown + extra.join(" ") + "\n");
  }
  assert.deepEqual(readdirSync(maps), []);
});

test("extract reads a cwd-relative UTF-8 file and writes only the complete TSV to stdout", t => {
  const { run, cwd } = cli(t);
  const text = prefix + syntheticPages().join("\f").replace("Sample", "Échantillon");
  const input = join(cwd, "sample text");
  writeFileSync(input, text);
  const expected = Buffer.from(registerTsv(extract(text)));
  assert.deepEqual(run(["extract", "sample text"]), expected);
  assert.deepEqual(run(["extract", `${input}/.`, "--"]), expected);
  for (const name of ["-", "-2.txt", "-.５", "--sample text"]) {
    writeFileSync(join(cwd, name), text);
    assert.deepEqual(run(["extract", name]), expected);
  }
  for (const name of ["--help", "--"]) {
    writeFileSync(join(cwd, name), text);
    assert.deepEqual(run(["extract", "--", name]), expected);
  }
  run(["extract", "missing/../sample text"], 1, /^register tables: .*missing/);
  writeFileSync(input, Buffer.concat([Buffer.from(text), Buffer.from([0xff])]));
  run(["extract", "sample text"], 1, /^register tables: 'utf-8' codec can't decode/);
  writeFileSync(input, text.replace("R0 8", "R0 16"));
  run(["extract", "sample text"], 1, /^register tables: invalid, overlapping or unsorted register/);
  run(["extract", "missing"], 1, /^register tables: .*missing/);
});

test("generate creates and replaces both module-relative 372-row tables byte for byte", t => {
  const { run, maps, cwd } = cli(t);
  const main = join(maps, "MAIN-01-10");
  mkdirSync(main);
  for (const args of [["generate"], ["--", "generate"]]) {
    writeFileSync(join(main, "registers.tsv"), "stale");
    assert.equal(run(args).length, 0);
    assert(!existsSync(join(cwd, "data")));
    for (const board of ["MAIN-01-10", "PANEL-01-01"]) {
      const actual = readFileSync(join(maps, board, "registers.tsv"));
      assert.equal(actual.toString().trimEnd().split("\n").length, 373);
      assert.ok(actual.equals(readFileSync(resolve(import.meta.dirname, "../data/map", board, "registers.tsv"))), board);
    }
  }
});

test("generate validates the source before writing and reports output failures", t => {
  const { run, maps, source } = cli(t);
  const valid = readFileSync(source);
  const main = join(maps, "MAIN-01-10");
  mkdirSync(main);
  const path = join(main, "registers.tsv");
  writeFileSync(path, "unchanged");
  writeFileSync(source, Buffer.concat([valid, Buffer.from([0xff])]));
  run(["generate"], 1, /^register tables: 'utf-8' codec can't decode/);
  writeFileSync(source, valid.toString().replace("\t8\t", "\t24\t"));
  run(["generate"], 1, /^register tables: invalid, overlapping or unsorted register/);
  assert.equal(readFileSync(path, "utf8"), "unchanged");
  assert(!existsSync(join(maps, "PANEL-01-01")));
  writeFileSync(source, valid);
  rmSync(path);
  mkdirSync(path);
  run(["generate"], 1, /^register tables: .*registers\.tsv/);
});
