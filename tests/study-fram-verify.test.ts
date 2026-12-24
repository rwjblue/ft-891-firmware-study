import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const cli = "tools/study-fram-verify.ts";
const task = join(root, "mise/tasks/study");
const usage = "usage: python -m ft891study fram-verify [-h] first [second]";
const unknown = `usage: python -m ft891study [-h]
                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...
python -m ft891study: error: unrecognized arguments: `;
const help = `${usage}

positional arguments:
  first
  second

options:
  -h, --help  show this help message and exit
`;

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "study-fram-verify-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  // Exercise the unmodified entry point with no Python, npm, TOML or installed packages.
  for (const file of [cli, "tools/study.ts", "tools/map-source.ts", "site/web/fram_backup.js", "site/web/sha256.js"]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    copyFileSync(join(root, file), join(cwd, file));
  }
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  const data = Buffer.alloc(32768);
  data.set([0xa5, 0x5a, 0xa5, 0x5a], 2);
  data[0x0137] = 1;
  data.set([0x96, 0x23, 0xff], 0x5569);
  data[0x7fff] = 0x42;
  function write(name: string, bytes = data) {
    writeFileSync(join(cwd, name), bytes);
  }
  function run(args: string[], status: number, stdout: string, stderr: string, columns = "80", viaTask = false) {
    const executable = viaTask ? "/bin/bash" : join(bin, "node");
    const argv = viaTask ? [task, "fram-verify", ...args] : [cli, ...args];
    const result = spawnSync(executable, argv, { cwd, env: { PATH: bin, COLUMNS: columns }, encoding: "utf8", timeout: 5000 });
    assert.ifError(result.error);
    assert.equal(result.status, status, `fram-verify ${JSON.stringify(args)}: ${result.stderr}`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, stderr);
  }
  function fails(args: string[], message: string) {
    run(args, 1, "", `study: ${message}\n`);
  }
  return { cwd, data, write, run, fails };
}

function report(data: Buffer, comparison: string): string {
  const digest = createHash("sha256").update(data).digest("hex");
  return `32768 bytes; SHA-256 ${digest}; ${comparison}
Alignment and user settings signatures OK; 302-byte alignment table populated
Patch arena 0x556a..0x7fff: 2/10902 bytes outside 0x00/0xff
`;
}

test("fram-verify reports only the aggregate digest, alignment and arena bounds without writing files", t => {
  const { cwd, data, write, run } = fixture(t);
  write("first pass");
  write("-second");
  symlinkSync("first pass", join(cwd, "symlink"));
  const entries = readdirSync(cwd);
  const single = report(data, "single dump; pre-flash pair NOT verified");
  const pair = report(data, "pair matches byte for byte");
  run(["symlink"], 0, single, "");
  run(["first pass", "--", "-second"], 0, pair, "", "80", true);
  run(["--", "symlink", "-second"], 0, pair, "");
  assert.deepEqual(readdirSync(cwd), entries);
  assert.deepEqual(readFileSync(join(cwd, "first pass")), data);
  assert.deepEqual(readFileSync(join(cwd, "-second")), data);

  const emptyArena = Buffer.from(data).fill(0, 0x556a);
  write("empty-arena", emptyArena);
  run(["empty-arena"], 0, report(emptyArena, "single dump; pre-flash pair NOT verified").replace("2/10902", "0/10902"), "");
});

test("fram-verify rejects aliases of one capture before validating signatures", t => {
  const { cwd, data, write, fails } = fixture(t);
  data[2] = 0;
  write("first");
  linkSync(join(cwd, "first"), join(cwd, "hardlink"));
  symlinkSync("first", join(cwd, "symlink"));
  for (const alias of ["first", "./first", "hardlink", "symlink"]) {
    fails(["first", alias], "supply two separate captures, not the same file");
  }
});

test("fram-verify rejects a differing pair before validating either signature or alignment", t => {
  const { data, write, fails } = fixture(t);
  data[2] = 0;
  data[0x0137] = 0;
  write("first");
  write("matching");
  data[0x7fff] ^= 1;
  write("differing");
  fails(["first", "differing"], "FRAM dumps differ; repeat both captures");
  fails(["first", "matching"], "bad alignment signature at 0x0002");
});

test("fram-verify rejects either bad signature and all-zero or erased alignment", t => {
  const { data, write, fails } = fixture(t);
  for (const [offset, signature] of [[2, "alignment signature at 0x0002"], [4, "user settings signature at 0x0004"]] as const) {
    for (const index of [offset, offset + 1]) {
      const bad = Buffer.from(data);
      bad[index] = 0;
      write("bad", bad);
      fails(["bad"], `bad ${signature}`);
    }
  }
  for (const fill of [0, 0xff]) {
    write("blank", Buffer.from(data).fill(fill, 0x000a, 0x0138));
    fails(["blank"], "blank factory alignment table (0x000a..0x0137)");
  }
});

test("fram-verify rejects short, overlong, missing and nonregular inputs", t => {
  const { cwd, data, write, fails } = fixture(t);
  write("first");
  write("short", data.subarray(0, -1));
  write("long", Buffer.concat([data, Buffer.from([0xff])]));
  for (const bad of ["short", "long"]) {
    fails([bad], "expected exactly 32768 bytes per FRAM dump");
    fails(["first", bad], "expected exactly 32768 bytes per FRAM dump");
  }
  mkdirSync(join(cwd, "directory"));
  const fifo = spawnSync("mkfifo", [join(cwd, "fifo")]);
  assert.ifError(fifo.error);
  assert.equal(fifo.status, 0, fifo.stderr.toString());
  for (const bad of ["directory", "fifo"]) {
    fails([bad], "expected a regular FRAM dump file");
    fails(["first", bad], "expected a regular FRAM dump file");
  }
  fails(["missing"], "expected a regular FRAM dump file");
  fails(["first", "./missing"], "[Errno 2] No such file or directory: 'missing'");
  fails([""], "expected a regular FRAM dump file");
});

test("fram-verify preserves help, option termination and usage diagnostics", t => {
  const { run, fails } = fixture(t);
  for (const option of ["-h", "--help", "--he"]) run(["ignored", option], 0, help, "");
  run(["--help"], 0, help.replace(usage, "usage: python -m ft891study fram-verify\n       [-h] first [second]"), "", "48");
  for (const args of [[], ["--unknown"], ["--"]]) {
    run(args, 2, "", `${usage}\npython -m ft891study fram-verify: error: the following arguments are required: first\n`);
  }
  run(["--hel=foo"], 2, "", `${usage}\npython -m ft891study fram-verify: error: argument -h/--help: ignored explicit argument 'foo'\n`);
  for (const [args, extra] of [
    [["first", "second", "third"], "third"], [["first", "--unknown", "second"], "--unknown"],
    [["first", "second", "--", "--help"], "--help"],
  ] as const) run([...args], 2, "", `${unknown}${extra}\n`);
  fails(["--", "--help"], "expected a regular FRAM dump file");
});
