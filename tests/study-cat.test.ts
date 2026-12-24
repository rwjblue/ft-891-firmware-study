import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { loadMaps } from "../tools/firmware-map.ts";
import { catMainAddresses } from "../tools/study-cat.ts";

const root = resolve(import.meta.dirname, "..");
const task = join(root, "mise/tasks/study");
const imageName = "-fictional MAIN";
const badStock = "study: expected decoded stock MAIN (size and SHA-256 must match)\n";
const usage = "usage: python -m ft891study cat [-h] [--code CODE] main\n";
const rootUsage = "usage: python -m ft891study [-h]\n"
  + "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n";

const opcodes = [..."JKLMNPQRSTU"].flatMap(letter => [..."0123456789A"].map(suffix => letter + suffix));
const handlers = opcodes.map((_, index) => 0x1b000 + index * 8);
handlers[0] = 0x18300;
handlers[120] = 0x1bffe;

function fictionalMain(): Buffer {
  const image = Buffer.alloc(0x1c000);
  image.writeUInt16BE(120, 0x193b2);
  image.write(opcodes.join(""), 0x19598, "ascii");
  for (const [index, handler] of handlers.entries()) image.writeUInt32BE(handler, 0x193b4 + index * 4);
  Buffer.of(0x58, 0x00, 0x10, 0x54).copy(image, 0x18300); // Forward branch to the error handler.
  Buffer.of(0x58, 0x00, 0x00, 0x10).copy(image, 0x1b008); // Branch to a different target.
  Buffer.of(0x58, 0x01, 0xe3, 0x44).copy(image, 0x1b010); // Same target, wrong opcode.
  Buffer.of(0x58, 0x00, 0xe3, 0x04).copy(image, 0x1b050); // Backward branch to the error handler.
  Buffer.of(0x58, 0x00).copy(image, 0x1bffe); // Valid pointer, but not a complete branch.
  return image;
}

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "study-cat-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const checkout = join(temp, "checkout");
  const inputs = join(temp, "inputs");
  const bin = join(temp, "bin");
  for (const dir of [join(checkout, "tools"), join(checkout, "data"), join(inputs, "data"), bin]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const source of ["study", "study-cat", "stock-main", "firmware-map", "map-source", "toml"]) {
    cpSync(join(root, `tools/${source}.ts`), join(checkout, `tools/${source}.ts`));
  }
  cpSync(join(root, "package.json"), join(checkout, "package.json"));
  symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"));
  symlinkSync(process.execPath, join(bin, "node"));
  const profile = join(checkout, "data/stock-2022-12.toml");
  const imagePath = join(inputs, imageName);
  const image = fictionalMain();
  function pin(bytes: Buffer) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(profile, `[[component]]\nboard = "MAIN"\ndecoded_bytes = ${bytes.length}\ndecoded_sha256 = "${digest}"\n`);
  }
  pin(image);
  writeFileSync(imagePath, image);
  function run(args: string[], { columns = "80", routed = false } = {}) {
    const env = { ...process.env, PATH: bin, COLUMNS: columns, NODE_OPTIONS: "" };
    const result = routed
      ? spawnSync("/bin/bash", [task, "cat", ...args], { cwd: checkout, env, encoding: "utf8" })
      : spawnSync(process.execPath, [join(checkout, "tools/study-cat.ts"), ...args], { cwd: inputs, env, encoding: "utf8" });
    assert.ifError(result.error);
    return [result.status, result.stdout, result.stderr] as const;
  }
  return { image, imagePath, inputs, pin, profile, run };
}

test("study cat lists all 121 fictional rows and marks only branches to the error handler", t => {
  const { imagePath, run } = fixture(t);
  const [status, output, stderr] = run(["--", imageName]);
  assert.equal(status, 0);
  assert.equal(stderr, "");
  const lines = output.split("\n");
  assert.equal(lines.pop(), "");
  assert.equal(lines.length, 121);
  assert.deepEqual(lines.map((line, index) => {
    const match = /^( *\d+)  ([A-Z][A-Z0-9])  MAIN (0x[0-9a-f]{6})(  stub)?$/.exec(line);
    assert.ok(match, line);
    assert.equal(match[1].length, 3);
    assert.equal(Number(match[1]), index);
    assert.equal(Number(match[3]), handlers[index]);
    return match[2];
  }), opcodes);
  assert.deepEqual(lines.filter(line => line.endsWith("  stub")), [
    "  0  J0  MAIN 0x018300  stub", " 10  JA  MAIN 0x01b050  stub",
  ]);
  assert.equal(lines[1], "  1  J1  MAIN 0x01b008");
  assert.equal(lines[120], "120  UA  MAIN 0x01bffe");
  assert.deepEqual(run(["--code", "ja", imagePath], { routed: true }), [0, " 10  JA  MAIN 0x01b050  stub\n", ""]);
  assert.deepEqual(run(["--co=j0", "--", imageName]), [0, "  0  J0  MAIN 0x018300  stub\n", ""]);
  assert.deepEqual(run(["--code=j0", "--code=j1", "--", imageName]), [0, "  1  J1  MAIN 0x01b008\n", ""]);
  for (const code of ["zz", "", " j0", "j0\n", "-7zz"]) {
    assert.deepEqual(run(["--code", code, "--", imageName]),
      [1, "", `study: no cat command '${code.replace("\n", "\\n")}'\n`]);
  }
  assert.deepEqual(run(["--code=I'm", "--", imageName]), [1, "", 'study: no cat command "I\'m"\n']);
});

test("study cat rejects malformed tables before filtering or printing rows", t => {
  const { image, imagePath, pin, run } = fixture(t);
  function bad(bytes: Buffer, message: string) {
    pin(bytes);
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run(["--code=j0", "--", imageName]), [1, "", `study: ${message}\n`]);
  }
  const lastCode = 0x19688;
  const lastHandler = 0x19594;
  bad(image.subarray(0, lastCode + 1), "image too small to hold CAT tables");
  const wrongCount = Buffer.from(image);
  wrongCount.writeUInt16BE(121, 0x193b2);
  bad(wrongCount, "unexpected CAT handler table count 122 (expected 121)");
  for (const [code, message] of [
    ["J0", "duplicate CAT command code 'J0'"],
    ["a1", "invalid CAT command code 'a1' at index 120"],
    ["1A", "invalid CAT command code '1A' at index 120"],
    ["U\n", "invalid CAT command code 'U\\n' at index 120"],
    ["\xca0", "non-ASCII CAT command at index 120"],
    ["U\xb0", "non-ASCII CAT command at index 120"],
  ]) {
    const invalid = Buffer.from(image);
    invalid.write(code, lastCode, "latin1");
    bad(invalid, message);
  }
  for (const [pointer, hex] of [[0, "0x0"], [0x1b001, "0x1b001"], [0x1c000, "0x1c000"], [0xff000000, "0xff000000"]] as const) {
    const invalid = Buffer.from(image);
    invalid.writeUInt32BE(pointer, lastHandler);
    bad(invalid, `invalid handler address ${hex} for CAT command UA`);
  }
});

test("study cat requires the code-relative decoded MAIN size and SHA-256 before inspection", t => {
  const { image, imagePath, inputs, profile, run } = fixture(t);
  const args = ["--", imageName];
  const wrongHash = Buffer.from(image);
  wrongHash[0x193b3] = 0; // Its table would also fail validation.
  for (const bytes of [image.subarray(0, -1), Buffer.concat([image, Buffer.of(0)]), wrongHash]) {
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run(args), [1, "", badStock]);
  }
  cpSync(profile, join(inputs, "data/stock-2022-12.toml"));
  cpSync(join(root, "data/stock-2022-12.toml"), profile);
  writeFileSync(imagePath, image);
  assert.deepEqual(run(args), [1, "", badStock]); // A manifest beside the input cannot override the pin.
  writeFileSync(imagePath, Buffer.alloc(393216));
  assert.deepEqual(run(args), [1, "", badStock]); // Exact production size alone is insufficient.
  assert.deepEqual(run(["./missing image"]), [1, "", "study: [Errno 2] No such file or directory: 'missing image'\n"]);
  assert.deepEqual(run([""]), [1, "", "study: [Errno 21] Is a directory: '.'\n"]);
});

test("study cat preserves plain help, usage errors and exit statuses", t => {
  const { profile, run } = fixture(t);
  rmSync(profile); // Help and usage must not open the profile or image.
  assert.deepEqual(run(["missing image", "--he"], { routed: true }), [0, usage + `
positional arguments:
  main         decoded stock MAIN 01-10 binary

options:
  -h, --help   show this help message and exit
  --code CODE  one two-character CAT opcode; e.g. FA
`, ""]);
  assert.deepEqual(run(["-hh"], { columns: "40" }), [0, `usage: python -m ft891study cat
       [-h] [--code CODE] main

positional arguments:
  main         decoded stock MAIN
               01-10 binary

options:
  -h, --help   show this help message
               and exit
  --code CODE  one two-character CAT
               opcode; e.g. FA
`, ""]);
  for (const [args, message] of [
    [[], "the following arguments are required: main"],
    [["--code", "JA"], "the following arguments are required: main"],
    [["missing image", "--code"], "argument --code: expected one argument"],
    [["--code", "--", imageName], "argument --code: expected one argument"],
    [["--code", "--help"], "argument --code: expected one argument"],
    [["--he=on"], "argument -h/--help: ignored explicit argument 'on'"],
    [["--=on"], "ambiguous option: --=on could match --help, --code"],
  ] as const) {
    assert.deepEqual(run([...args]), [2, "", usage + `python -m ft891study cat: error: ${message}\n`]);
  }
  assert.deepEqual(run(["--bogus", "main", "extra"]),
    [2, "", rootUsage + "python -m ft891study: error: unrecognized arguments: --bogus extra\n"]);
  assert.deepEqual(run(["--", imageName, "--code", "JA"]),
    [2, "", rootUsage + "python -m ft891study: error: unrecognized arguments: --code JA\n"]);
});

test("study cat MAIN reader addresses have map rows", () => {
  const mainMap = loadMaps(root).find(table => table.board === "MAIN");
  assert.ok(mainMap, "missing MAIN map");
  const mapped = new Set(mainMap.rows.map(row => row.address));
  for (const [symbol, address] of Object.entries(catMainAddresses)) {
    assert.ok(mapped.has(BigInt(address)), `${symbol} at 0x${address.toString(16)} has no MAIN map row`);
  }
});
