import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const task = join(root, "mise/tasks/study");
const counts = [9, 8, 7, 12, 9, 9, 10, 10, 7, 7, 8, 10, 8, 7, 8, 20, 5, 5];
const ids = counts.flatMap((count, group) => Array.from({ length: count }, (_, item) =>
  `${(group + 101).toString().slice(1)}-${(item + 101).toString().slice(1)}`));
const imageName = "-fictional MAIN";
const manualName = "fictional manual.txt";
const manualOK = "159 menu IDs match OM pp. 51–55\n";
const badStock = "study: expected decoded stock MAIN (size and SHA-256 must match)\n";
const menusUsage = "usage: python -m ft891study menus [-h] [--id ID] [--manual-text MANUAL_TEXT]\n                                  main\n";
const functionsUsage = "usage: python -m ft891study functions [-h] [--id ID] main\n";
const rootUsage = "usage: python -m ft891study [-h]\n"
  + "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n";
const firstMenu = "01-01   G!         SYNTH~                MAIN 0x138f0  OM p. 51\n";
const functionRows = ["5A B!~", "3 XY  ", "2Q    ", "1\x86    ", "1\x87    "];

function fictionalMain(): Buffer {
  const image = Buffer.alloc(0x16000);
  let base = 0;
  for (const [group, count] of counts.entries()) {
    image[0x100da + group] = count;
    image[0x100ec + group] = base;
    base += count;
  }
  for (const [index, id] of ids.entries()) {
    const text = index === 0 ? " G!       SYNTH~              " : "LAB       SAMPLE              ";
    image.write(id + text, 0x138f0 + index * 35, "ascii");
  }
  for (let index = 0; index < 44; index++) {
    image.write(functionRows[index] ?? "2ZZ   ", 0x5b38 + index * 6, "latin1");
  }
  return image;
}

const manualPages = Array.from({ length: 52 }, () => "");
manualPages[0] = "Fictional cover: ignore 99-99";
for (const [begin, end] of [[0, 32], [32, 64], [64, 106], [106, 146], [146, 159]]) {
  const page = ids.slice(begin, end).reverse();
  manualPages.push(`Résumé\r\n${page.join("\r\n")}\n${page[0]}  72-78-79  70-77𝟡  ３22-99`);
}
const manualText = manualPages.join("\f");

type Command = "menus" | "functions";

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "study-panel-ui-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const checkout = join(temp, "checkout");
  const inputs = join(temp, "inputs");
  const bin = join(temp, "bin");
  for (const dir of [join(checkout, "tools"), join(checkout, "data"), join(inputs, "data"), bin]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const source of ["study", "study-panel-ui", "panel-ui", "stock-main", "firmware-map", "map-source", "toml"]) {
    cpSync(join(root, `tools/${source}.ts`), join(checkout, `tools/${source}.ts`));
  }
  cpSync(join(root, "package.json"), join(checkout, "package.json"));
  symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"));
  symlinkSync(process.execPath, join(bin, "node"));
  const profile = join(checkout, "data/stock-2022-12.toml");
  const imagePath = join(inputs, imageName);
  const manualPath = join(inputs, manualName);
  const image = fictionalMain();
  function pin(bytes: Buffer) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(profile, `[[component]]\nboard = "DSP"\n\n[[component]]\nboard = "MAIN"\ndecoded_bytes = ${bytes.length}\ndecoded_sha256 = "${digest}"\n`);
  }
  pin(image);
  writeFileSync(imagePath, image);
  writeFileSync(manualPath, manualText);
  function run(command: Command, args: string[], columns = "80", routed = false) {
    const env = { ...process.env, PATH: bin, COLUMNS: columns, NODE_OPTIONS: "" };
    const result = routed
      ? spawnSync("/bin/bash", [task, command, ...args], { cwd: checkout, env, encoding: "utf8" })
      : spawnSync(process.execPath, [join(checkout, "tools/study-panel-ui.ts"), command, ...args], { cwd: inputs, env, encoding: "utf8" });
    assert.ifError(result.error);
    return [result.status, result.stdout, result.stderr];
  }
  return { image, imagePath, inputs, manualPath, pin, profile, run };
}

test("study menus and functions print fictional tables and filter through the Node-only task", t => {
  const { imagePath, run } = fixture(t);
  const [menuStatus, menus, menuError] = run("menus", ["--", imageName]);
  assert.equal(menuStatus, 0);
  assert.equal(menuError, "");
  assert.ok(typeof menus === "string");
  const lines = menus.trimEnd().split("\n");
  assert.equal(lines.length, 159);
  assert.deepEqual(lines.map(line => line.slice(0, 5)), ids);
  assert.deepEqual([lines[32], lines[64], lines[106], lines[146], lines[158]], [
    "04-09  LAB         SAMPLE                MAIN 0x13d50  OM p. 52",
    "08-01  LAB         SAMPLE                MAIN 0x141b0  OM p. 53",
    "13-01  LAB         SAMPLE                MAIN 0x1476e  OM p. 54",
    "16-18  LAB         SAMPLE                MAIN 0x14ce6  OM p. 55",
    "18-05  LAB         SAMPLE                MAIN 0x14e8a  OM p. 55",
  ]);
  assert.deepEqual(run("menus", ["--i=01-01", imagePath], "80", true), [0, firstMenu, ""]);
  assert.deepEqual(run("menus", ["--id", "1-01", "--", imageName]), [1, "", "study: no menus record with ID '1-01'\n"]);
  assert.deepEqual(run("menus", ["--id", "", "--", imageName]), [1, "", "study: no menus record with ID ''\n"]);

  const [funcStatus, functions, funcError] = run("functions", ["--", imageName]);
  assert.equal(funcStatus, 0);
  assert.equal(funcError, "");
  assert.ok(typeof functions === "string");
  const records = functions.trimEnd().split("\n");
  assert.equal(records.length, 44);
  assert.deepEqual(records.slice(0, 5), [
    " 0  A B!~         MAIN 0x05b38", " 1   XY           MAIN 0x05b3e", " 2  Q             MAIN 0x05b44",
    " 3  glyph 0x86    MAIN 0x05b4a", " 4  glyph 0x87    MAIN 0x05b50",
  ]);
  assert.equal(records[43], "43  ZZ            MAIN 0x05c3a");
  assert.deepEqual(run("functions", [imagePath, "--id", "+000_٤"], "80", true), [0, " 4  glyph 0x87    MAIN 0x05b50\n", ""]);
  assert.deepEqual(run("functions", ["--id", "-001", "--", imageName]), [1, "", "study: no functions record with ID -1\n"]);
  assert.deepEqual(run("functions", ["--id=9007199254740993", "--", imageName]), [1, "", "study: no functions record with ID 9007199254740993\n"]);
});

test("study panel tables gate decoded MAIN by exact size and digest before parsing", t => {
  const { image, imagePath, inputs, profile, run } = fixture(t);
  const args = ["--", imageName];
  for (const bytes of [image.subarray(0, -1), Buffer.concat([image, Buffer.of(0)]), Buffer.alloc(image.length)]) {
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run("menus", args), [1, "", badStock]);
    assert.deepEqual(run("functions", args), [1, "", badStock]);
  }
  truncateSync(imagePath, 3 * 2 ** 30); // A sparse oversize input must not be read in full.
  assert.deepEqual(run("menus", args), [1, "", badStock]);
  writeFileSync(imagePath, Buffer.alloc(393216));
  cpSync(profile, join(inputs, "data/stock-2022-12.toml"));
  cpSync(join(root, "data/stock-2022-12.toml"), profile);
  assert.deepEqual(run("menus", args), [1, "", badStock]);
  writeFileSync(imagePath, image);
  // Even a matching manifest in cwd can't override the code-relative copy.
  assert.deepEqual(run("functions", args), [1, "", badStock]);
  assert.deepEqual(run("menus", ["./missing image"]), [1, "", "study: [Errno 2] No such file or directory: 'missing image'\n"]);
  assert.deepEqual(run("functions", [""]), [1, "", "study: [Errno 21] Is a directory: '.'\n"]);
});

test("study menus checks every section, base, row ID and ASCII field before filtering", t => {
  const { image, imagePath, pin, run } = fixture(t);
  const last = 0x138f0 + 158 * 35;
  function bad(bytes: Buffer, message: string) {
    pin(bytes);
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run("menus", ["--id=01-01", "--", imageName]), [1, "", `study: ${message}\n`]);
  }
  bad(image.subarray(0, 0x100fd), "invalid menu section counts");
  bad(image.subarray(0, last + 34), "expected menu record 18-05");
  for (const [offset, value, message] of [
    [0x100da + 17, 0, "invalid menu section counts"],
    [0x100da + 17, 6, "invalid menu section counts"],
    [0x100ec + 17, 20, "unexpected base for section 18"],
    [last, 0xb1, "expected menu record 18-05"],
    [last + 5, 0xcc, "invalid display text"],
    [last + 15, 0x1f, "invalid display text"],
  ] as const) {
    const invalid = Buffer.from(image);
    invalid[offset] = value;
    bad(invalid, message);
  }
  const zero = Buffer.from(image);
  zero[0x100da + 16] += zero[0x100da + 17];
  zero[0x100da + 17] = 0; // Total still 159, but a section may not be empty.
  bad(zero, "invalid menu section counts");
  bad(Buffer.from(image).fill(0x20, last + 15, last + 35), "invalid display text");
});

test("study functions rejects invalid lengths, padding and multi-byte glyphs before filtering", t => {
  const { image, imagePath, pin, run } = fixture(t);
  const last = 0x5b38 + 43 * 6;
  function bad(bytes: Buffer, message: string) {
    pin(bytes);
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run("functions", ["--id=4", "--", imageName]), [1, "", `study: ${message}\n`]);
  }
  bad(image.subarray(0, last + 5), "invalid function length at ID 43");
  for (const [row, message] of [
    ["6AAAAA", "invalid function length at ID 43"], ["\xb2ZZ   ", "invalid function length at ID 43"],
    ["2ZZ  !", "invalid function padding at ID 43"], ["2\x87A   ", "invalid display text"],
    ["1\x88    ", "invalid display text"], ["1     ", "invalid display text"],
  ]) {
    const invalid = Buffer.from(image);
    invalid.write(row, last, "latin1");
    bad(invalid, message);
  }
});

test("study menus compares all five manual page sets before filtering and keeps the diagnostic on stderr", t => {
  const { manualPath, run } = fixture(t);
  const args = ["--man", manualName, "--id=01-01", "--", imageName];
  assert.deepEqual(run("menus", args), [0, firstMenu, manualOK]);
  assert.deepEqual(run("menus", ["--manual-t=" + manualName, "--id=99-99", "--", imageName]),
    [1, "", manualOK + "study: no menus record with ID '99-99'\n"]);

  const swapped = manualText.replace("01-01", "18-05").replace("18-05\r\n18-04", "01-01\r\n18-04");
  writeFileSync(manualPath, swapped);
  assert.deepEqual(run("menus", args), [1, "", "study: OM p. 51: missing ['01-01'], unexpected ['18-05']\n"]);
  writeFileSync(manualPath, manualText.replaceAll("18-05", "99-99 ٠١-٠١ 90-91"));
  assert.deepEqual(run("menus", args), [1, "", "study: OM p. 55: missing ['18-05'], unexpected ['90-91', '99-99', '٠١-٠١']\n"]);
  writeFileSync(manualPath, manualPages.slice(0, -1).join("\f"));
  assert.deepEqual(run("menus", args), [1, "", "study: expected the English Operating Manual with PDF page breaks\n"]);
  writeFileSync(manualPath, Buffer.concat([Buffer.of(0xff), Buffer.from(manualText)]));
  assert.deepEqual(run("menus", args), [1, "", "study: 'utf-8' codec can't decode byte 0xff in position 0: invalid start byte\n"]);
});

test("study panel table usage, help, option abbreviations and strict integer parsing match argparse", t => {
  const { run } = fixture(t);
  assert.deepEqual(run("menus", ["-hh"], "40"), [0, `usage: python -m ft891study menus
       [-h] [--id ID]
       [--manual-text MANUAL_TEXT]
       main

positional arguments:
  main            decoded stock MAIN
                  01-10 binary

options:
  -h, --help      show this help
                  message and exit
  --id ID         one record; e.g.
                  18-03 for menus, 10
                  for functions
  --manual-text MANUAL_TEXT
                  check all menu IDs
                  against a page-
                  preserving text
                  export of the
                  Operating Manual
`, ""]);
  assert.deepEqual(run("functions", ["--he"]), [0, functionsUsage + `
positional arguments:
  main        decoded stock MAIN 01-10 binary

options:
  -h, --help  show this help message and exit
  --id ID     one record; e.g. 18-03 for menus, 10 for functions
`, ""]);
  assert.deepEqual(run("menus", ["--unknown"]), [2, "", menusUsage + "python -m ft891study menus: error: the following arguments are required: main\n"]);
  assert.deepEqual(run("menus", ["--manual-text", "--help"]), [2, "", menusUsage + "python -m ft891study menus: error: argument --manual-text: expected one argument\n"]);
  assert.deepEqual(run("menus", ["--=1"]), [2, "", menusUsage + "python -m ft891study menus: error: ambiguous option: --=1 could match --help, --id, --manual-text\n"]);
  assert.deepEqual(run("menus", ["-hh="]), [2, "", menusUsage + "python -m ft891study menus: error: argument -h/--help: ignored explicit argument ''\n"]);
  assert.deepEqual(run("functions", ["--manual-text", "manual path"]), [2, "", rootUsage + "python -m ft891study: error: unrecognized arguments: --manual-text\n"]);
  assert.deepEqual(run("functions", ["--", imageName, "--id", "4"]), [2, "", rootUsage + "python -m ft891study: error: unrecognized arguments: --id 4\n"]);
  for (const value of ["", "4x", "4.0", "1e1", "0x4", "4__0", "1 2"]) {
    assert.deepEqual(run("functions", [`--id=${value}`]), [2, "", functionsUsage + `python -m ft891study functions: error: argument --id: invalid int value: '${value}'\n`]);
  }
});
