import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const task = resolve(import.meta.dirname, "../mise/tasks/study");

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
  function nodeDependencies() {
    const toml = join(cwd, "node_modules/@ltd/j-toml");
    mkdirSync(toml, { recursive: true });
    writeFileSync(join(toml, "package.json"), "{}");
  }
  function study(args: string[]) {
    const result = spawnSync("/bin/bash", [task, ...args], { cwd, env: { ...process.env, PATH: bin } });
    assert.ifError(result.error);
    return result;
  }
  // NUL delimiters preserve spaces and empty arguments. The nonzero exit must come from exec.
  function record(name: "node" | "python") {
    executable(name, `printf '%s\\0' "$@"\nexit 17`);
  }
  function forwards(args: string[], expected: string[]) {
    const result = study(args);
    assert.equal(result.status, 17, `${args.join(" ")}: ${result.stderr}`);
    assert.deepEqual(result.stdout, Buffer.from([...expected, ""].join("\0")));
    assert.equal(result.stderr.length, 0);
  }
  return { cwd, executable, nodeDependencies, study, record, forwards };
}

test("study routes inventory, map, panel tables, CAT, CW width, DSP and all progress modes to Node with argv intact", t => {
  const { nodeDependencies, record, forwards } = fixture(t);
  nodeDependencies();
  record("node");
  for (const [command, ...args] of [
    ["inventory", "--he"], ["inventory", "two words", ""], ["inventory", "--", "-zip"],
    ["map", "--help"], ["map", "--board", "PANEL", "--evidence", "cpu"], ["map", "--coverage"],
    ["map", "--board", "MAIN DSP"], ["progress"], ["progress", "--board", "DSP", "--b=PANEL"],
    ["progress", "--board", "MAIN DSP"], ["progress", "--", "--help"], ["progress", "--", "--update-from", "a path"],
    ["progress", "--help"], ["progress", "--he"], ["progress", "-h"],
    ["progress", "--board", "MAIN", "--update-from", "a path"],
    ["progress", "--update-from=another path", "--board=DSP"], ["progress", "--update-from"],
    ["progress", "--u=path"], ["progress", "--update-f", "path"], ["progress", "--update-from", "--help"],
    ["progress", "--up", ""], ["progress", "--update-from=-dash=equals"],
    ["menus", "--manual-text", "two words", "--id", "", "--", "-main"],
    ["functions", "--id=-4", "main path"], ["menus", "--help"], ["functions", "--he"],
    ["cat", "--code", "", "--", "-main path"], ["cat", "--he"],
    ["cw-width", "--a", "--", "-main path"], ["cw-width", ""], ["cw-width", "--he"],
    ["dsp", "--help"], ["dsp", "file"], ["dsp", "--dec=a path", "--", "-input"],
    ["dsp", "two words", "--check-models", ""], ["dsp", "--audit-cinit", "file"],
  ]) {
    const panelTable = command === "menus" || command === "functions";
    const prefix = command === "progress" ? ["--allow-update"] : panelTable ? [command] : [];
    forwards([command, ...args], [`tools/study-${panelTable ? "panel-ui" : command}.ts`, ...prefix, ...args]);
  }
});

test("study routes fram-verify to Node with argv intact and no Python or Node packages", t => {
  const { cwd, record, forwards } = fixture(t);
  record("node");
  for (const args of [["-h"], ["two words", ""], ["--", "-first", "second"]]) {
    forwards(["fram-verify", ...args], ["tools/study-fram-verify.ts", ...args]);
  }
  assert.deepEqual(readdirSync(cwd), []);
});

test("study still routes top-level help and command errors to Python without Node dependencies", t => {
  const { cwd, record, forwards } = fixture(t);
  record("python");
  const cases = [[], ["unknown"], ["--help"]];
  for (const args of cases) forwards(args, ["-m", "ft891study", ...args]);
  assert.deepEqual(readdirSync(cwd), []);
});

test("study Node commands never install, retry on Python, or mask the Node exit code", t => {
  const { cwd, executable, nodeDependencies, study } = fixture(t);
  for (const name of ["python", "python3", "npm"]) {
    executable(name, `echo ${name} >> unexpected\nexit 1`);
  }
  const commands = ["inventory", "map", "progress", "menus", "functions", "cat", "cw-width", "dsp"];
  for (const command of commands) {
    const missing = study([command]);
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout.length, 0);
    assert.equal(missing.stderr.toString(), "Missing Node dependencies. Run mise run setup first.\n");
  }
  assert.deepEqual(readdirSync(cwd), []);
  const framWithoutNode = study(["fram-verify", "--help"]);
  assert.equal(framWithoutNode.status, 127);
  assert.equal(framWithoutNode.stdout.length, 0);
  assert.equal(framWithoutNode.stderr.toString().replace(/: line \d+: /, ": "), `${task}: exec: node: not found\n`);
  nodeDependencies();
  for (const command of commands) {
    const noNode = study([command]);
    assert.equal(noNode.status, 127);
    assert.equal(noNode.stdout.length, 0);
    assert.equal(noNode.stderr.toString().replace(/: line \d+: /, ": "), `${task}: exec: node: not found\n`);
  }
  executable("node", 'printf "%s\\n" "$1" >> calls\nexit 43');
  for (const command of [...commands, "fram-verify"]) {
    const failed = study([command]);
    assert.equal(failed.status, 43);
    assert.equal(failed.stdout.length, 0);
    assert.equal(failed.stderr.length, 0);
  }
  assert.deepEqual(readdirSync(cwd).sort(), ["calls", "node_modules"]);
  assert.equal(readFileSync(join(cwd, "calls"), "utf8"),
    "tools/study-inventory.ts\ntools/study-map.ts\ntools/study-progress.ts\ntools/study-panel-ui.ts\ntools/study-panel-ui.ts\n" +
    "tools/study-cat.ts\ntools/study-cw-width.ts\ntools/study-dsp.ts\ntools/study-fram-verify.ts\n");
});
