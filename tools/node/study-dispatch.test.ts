import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "../..");
const task = join(root, "mise/tasks/study");
const env = { ...process.env, COLUMNS: "80", NO_COLOR: "1", PYTHONDONTWRITEBYTECODE: "1" };

function temporaryPath(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), "study-dispatch-"));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function study(args: string[], path: string, cwd = root) {
  return spawnSync("/bin/bash", [task, ...args], { cwd, env: { ...env, PATH: path } });
}

test("study map and progress reads preserve output and errors with only Node on PATH", t => {
  const path = temporaryPath(t);
  symlinkSync(process.execPath, join(path, "node"));
  for (const args of [
    ["map", "--help"], ["map", "--board", "PANEL", "--evidence", "cpu"], ["map", "--coverage"],
    ["map", "--board", "MAIN DSP"], ["progress"], ["progress", "--board", "DSP", "--b=PANEL"],
    ["progress", "--board", "MAIN DSP"], ["progress", "--", "--help"],
  ]) {
    const expected = spawnSync("python", ["-m", "ft891study", ...args], { cwd: root, env });
    const actual = study(args, path);
    assert.ifError(expected.error);
    assert.ifError(actual.error);
    assert.equal(actual.status, expected.status, `${args.join(" ")}: ${actual.stderr}`);
    assert.deepEqual(actual.stdout, expected.stdout);
    assert.deepEqual(actual.stderr, expected.stderr);
  }
});

test("study retains full progress and top-level help without Node dependencies", t => {
  const cwd = temporaryPath(t);
  for (const args of [["--help"], ["progress", "--help"], ["progress", "--he"], ["progress", "-h"]]) {
    const expected = spawnSync("python", ["-m", "ft891study", ...args], { cwd: root, env });
    const actual = spawnSync("/bin/bash", [task, ...args], { cwd, env: { ...env, PYTHONPATH: root } });
    assert.equal(expected.status, 0, expected.stderr.toString());
    assert.equal(actual.status, 0, actual.stderr.toString());
    assert.deepEqual(actual.stdout, expected.stdout);
    assert.deepEqual(actual.stderr, expected.stderr);
    if (args[0] === "progress") assert.match(actual.stdout.toString(), /--update-from/);
  }
});

test("study passes update spellings and all unmigrated commands to Python verbatim", t => {
  const path = temporaryPath(t);
  // Record argv instead of ever executing an update or opening an input file.
  writeFileSync(join(path, "python"), `#!/bin/bash\nprintf '%s\\0' "$@"\nexit 17\n`, { mode: 0o755 });
  const cases = [[], ["unknown"], ["progress", "--board", "MAIN", "--update-from", "a path"],
    ["progress", "--update-from=another path", "--board=DSP"], ["progress", "--update-from"],
    ["progress", "--u=path"], ["progress", "--update-f", "path"], ["progress", "--update-from", "--help"]];
  for (const command of ["inventory", "menus", "functions", "cat", "cw-width", "dsp", "fram-verify"]) {
    cases.push([command, "two words", "--board", "", "--", "--update-from"]);
  }
  for (const args of cases) {
    const result = study(args, path, path);
    assert.equal(result.status, 17, `${args.join(" ")}: ${result.stderr}`);
    assert.equal(result.stdout.toString(), ["-m", "ft891study", ...args, ""].join("\0"));
    assert.equal(result.stderr.length, 0);
  }
});

test("study reads never install, retry on Python, or mask the Node exit code", t => {
  const path = temporaryPath(t);
  for (const executable of ["python", "npm"]) {
    writeFileSync(join(path, executable), "#!/bin/bash\necho unexpected >&2\nexit 1\n", { mode: 0o755 });
  }
  for (const command of ["map", "progress"]) {
    const missing = study([command], path, path);
    assert.equal(missing.status, 1);
    assert.equal(missing.stdout.length, 0);
    assert.equal(missing.stderr.toString(), "Missing Node dependencies. Run mise run setup first.\n");
    const noNode = study([command], path);
    assert.equal(noNode.status, 127);
    assert.equal(noNode.stdout.length, 0);
    assert.match(noNode.stderr.toString(), /node/);
  }
  writeFileSync(join(path, "node"), "#!/bin/bash\nexit 43\n", { mode: 0o755 });
  for (const command of ["map", "progress"]) {
    const failed = study([command], path);
    assert.equal(failed.status, 43);
    assert.equal(failed.stdout.length + failed.stderr.length, 0);
  }
});
