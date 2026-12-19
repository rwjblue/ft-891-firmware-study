import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const task = join(root, "mise/tasks/study");
const commands = ["fram-verify", "fram-diff", "inventory", "menus", "functions", "cat", "dsp", "cw-width", "map", "progress"];
const usage = `usage: python -m ft891study [-h]
                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...
`;
const error = `${usage}python -m ft891study: error: `;
const help = `${usage}
Command-line interface for the study; all inputs are opened read-only.

positional arguments:
  {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress}
    fram-verify         check one or compare two private 32 KiB FRAM dumps
                        offline
    fram-diff           compare a live 32 KiB FRAM dump against a backup by
                        region offline
    inventory           check the stock update ZIP and its three images
    menus               list stock MAIN's numbered menu records
    functions           list stock MAIN's front-panel function records
    cat                 list stock MAIN's CAT commands and handler addresses
    dsp                 inspect or decode the stock DSP 02-05 TI C674x boot
                        table (.dat)
    cw-width            cross-check the two CW width lookups
    map                 list the checked-in firmware addresses or report
                        coverage
    progress            summarize map coverage and static decompilation
                        milestones across all boards

options:
  -h, --help            show this help message and exit
`;
const narrowHelp = `usage: python -m ft891study
       [-h]
       {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...

Command-line interface
for the study; all
inputs are opened
read-only.

positional arguments:
  {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress}
    fram-verify
    check one or
    compare two
    private 32 KiB
    FRAM dumps offline
    fram-diff
    compare a live 32
    KiB FRAM dump
    against a backup
    by region offline
    inventory
    check the stock
    update ZIP and its
    three images
    menus
    list stock MAIN's
    numbered menu
    records
    functions
    list stock MAIN's
    front-panel
    function records
    cat
    list stock MAIN's
    CAT commands and
    handler addresses
    dsp
    inspect or decode
    the stock DSP
    02-05 TI C674x
    boot table (.dat)
    cw-width
    cross-check the
    two CW width
    lookups
    map
    list the checked-
    in firmware
    addresses or
    report coverage
    progress
    summarize map
    coverage and
    static
    decompilation
    milestones across
    all boards

options:
  -h, --help
    show this help
    message and exit
`;

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "study-dispatch-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const bin = join(temp, "bin");
  const cwd = join(temp, "checkout");
  mkdirSync(bin);
  mkdirSync(cwd);
  function executable(name: string, body: string) {
    writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  }
  for (const name of ["python", "python3", "npm"]) executable(name, `echo ${name} >> unexpected\nexit 44`);
  function useNode(withActions = false) {
    symlinkSync(process.execPath, join(bin, "node"));
    if (withActions) {
      // Use the real actions, but with no private inputs and no interpreters on PATH.
      symlinkSync(join(root, "tools"), join(cwd, "tools"), "dir");
    } else {
      // Root help and setup diagnostics must load without any action modules or packages.
      mkdirSync(join(cwd, "tools"));
      writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
      for (const path of ["tools/study.ts", "tools/map-source.ts"]) copyFileSync(join(root, path), join(cwd, path));
    }
  }
  function study(args: string[], columns = "80") {
    const result = spawnSync("/bin/bash", [task, ...args], {
      cwd, env: { PATH: bin, COLUMNS: columns, FORCE_COLOR: "1" }, encoding: "utf8", timeout: 5000,
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }
  function expect(args: string[], status: number, stdout: string, stderr: string, columns?: string) {
    assert.deepEqual(study(args, columns), { status, stdout, stderr }, JSON.stringify(args));
  }
  return { cwd, useNode, executable, study, expect };
}

test("the task execs only Node, forwarding root and action argv including spaces and empty arguments", t => {
  const { cwd, executable, expect } = fixture(t);
  // NUL delimiters distinguish an empty argument from no arguments and preserve spaces.
  executable("node", 'printf "%s\\0" "$@"\nexit 43');
  for (const args of [[], [""], ["--he"], ["--", "map"], ["unknown"], ...commands.map(command => [command, "--", "a path", "", "--option=value"])]) {
    expect(args, 43, ["tools/study.ts", ...args, ""].join("\0"), "");
  }
  assert.deepEqual(readdirSync(cwd), []);
});

test("study root help and errors are plain argparse-style Node output without npm setup", t => {
  const { cwd, useNode, expect } = fixture(t);
  useNode();
  for (const flag of ["-h", "-hh", "--h", "--help"]) expect([flag, "unknown"], 0, help, "");
  expect(["--other", "--hel"], 0, help, "");
  expect(["--help"], 0, narrowHelp, "", "24");
  expect(["--help"], 0, help, "", "0");
  expect(["--help"], 0, help.replace(usage, usage.trimEnd().replace(/\n +/, " ") + "\n")
    .replace(/\n {24}(offline|region offline|table \(\.dat\)|coverage|milestones)/g, " $1"), "", "120");
  for (const args of [[], ["--"], ["--what"], ["--what", "--"]]) {
    expect(args, 2, "", `${error}the following arguments are required: command\n`);
  }
  for (const [args, repr] of [
    [[""], "''"], [["MAP"], "'MAP'"], [["d"], "'d'"], [["toString"], "'toString'"], [["__proto__"], "'__proto__'"],
    [["./study-map.ts"], "'./study-map.ts'"], [["../../inventory"], "'../../inventory'"], [["a path"], "'a path'"],
    [["--unknown", "what's this", "--help"], '"what\'s this"'], [["--", "--help"], "'--help'"], [["-.1"], "'-.1'"],
  ] as const) {
    expect([...args], 2, "", `${error}argument command: invalid choice: ${repr} (choose from 'fram-verify', 'fram-diff', 'inventory', 'menus', 'functions', 'cat', 'dsp', 'cw-width', 'map', 'progress')\n`);
  }
  for (const [flag, value] of [["--he=two words", "two words"], ["--=x", "x"], ["-hh=", ""], ["-h-", "-"]]) {
    expect([flag], 2, "", `${error}argument -h/--help: ignored explicit argument '${value}'\n`);
  }
  for (const command of commands.slice(2)) {
    expect([command, "--help"], 1, "", "Missing Node dependencies. Run mise run setup first.\n");
  }
  assert.deepEqual(readdirSync(cwd).sort(), ["package.json", "tools"]);
});

test("study dispatches help, usage failures and runtime failures through the real Node actions", t => {
  const { cwd, useNode, expect, study } = fixture(t);
  useNode(true);
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
  for (const command of commands) {
    const normalHelp = study([command, "--help"]);
    assert.equal(normalHelp.status, 0, normalHelp.stderr);
    assert.match(normalHelp.stdout, new RegExp(`^usage: python -m ft891study ${command} `));
    assert.equal(normalHelp.stderr, "");
    // Option termination at the root does not stop the subparser from recognizing help.
    expect(["--root-unknown", "--", command, "--he"], 0, normalHelp.stdout, "");
    const positional = command === "map" || command === "progress" ? [] : ["--", "synthetic missing path"];
    if (command === "fram-verify" || command === "fram-diff") positional.push("optional second path");
    expect(["--root-unknown", command, ...positional, ""], 2, "", `${error}unrecognized arguments: --root-unknown \n`);
  }
  expect(["--root-unknown", "map", "--bad"], 2, "", `${error}unrecognized arguments: --root-unknown --bad\n`);
  expect(["--root-unknown", "cat", "--code"], 2, "",
    "usage: python -m ft891study cat [-h] [--code CODE] main\npython -m ft891study cat: error: argument --code: expected one argument\n");
  expect(["--", "fram-verify", "--", "-missing path", ""], 1, "", "study: expected a regular FRAM dump file\n");
  expect(["--", "cat", "--", "-missing path"], 1, "", "study: [Errno 2] No such file or directory: '-missing path'\n");
  assert.deepEqual(readdirSync(cwd).sort(), ["node_modules", "tools"]);
});

test("study does not fall back or install when Node is missing", t => {
  const { cwd, study } = fixture(t);
  for (const args of [[], ["--help"], ["unknown"], ...commands.map(command => [command])]) {
    const result = study(args);
    assert.deepEqual({ ...result, stderr: result.stderr.replace(/: line \d+: /, ": ") }, {
      status: 127, stdout: "", stderr: `${task}: exec: node: not found\n`,
    });
  }
  assert.deepEqual(readdirSync(cwd), []);
});
