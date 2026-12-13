import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

const script = join(import.meta.dirname, "../tools/check-public-files.ts");
const oracle = join(import.meta.dirname, "../tools/check_public_files.py");
const python = execFileSync("python", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();

function fixture(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "public files-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, "repo");
  mkdirSync(cwd);
  const env = {
    PATH: process.env.PATH, HOME: home, GIT_CEILING_DIRECTORIES: home, GIT_CONFIG_NOSYSTEM: "1",
    LC_ALL: "C", PYTHONUTF8: "1",
  };
  function git(args: string[], input?: Buffer) {
    return execFileSync("git", args, { cwd, env, input });
  }
  git(["init", "-q"]);
  function file(name: string, content = "") {
    const path = join(cwd, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  function run(directory: string, status: number, path = env.PATH) {
    const options = { cwd: directory, env: { ...env, PATH: path } };
    const reference = spawnSync(python, [oracle], options);
    const actual = spawnSync(process.execPath, [script], options);
    for (const result of [reference, actual]) {
      assert.ifError(result.error);
      assert.equal(result.status, status, result.stderr.toString());
      assert.equal(result.stdout.length, 0);
    }
    return { reference: reference.stderr, actual: actual.stderr };
  }
  function check(names: string[], directory = cwd) {
    const { reference, actual } = run(directory, names.length ? 1 : 0);
    const expected = names.map(name => `Private research input in public file inventory: ${name}\n`).join("");
    assert.deepEqual(reference, Buffer.from(expected));
    assert.deepEqual(actual, reference);
  }
  return { home, cwd, env, git, file, run, check };
}

test("the check task runs the Node guard at the repo root and propagates failures", t => {
  const { home, cwd, env, git, file } = fixture(t);
  const task = join(import.meta.dirname, "../mise/tasks/check");
  mkdirSync(join(cwd, "tools"), { recursive: true });
  symlinkSync(script, join(cwd, "tools/check-public-files.ts"));
  // Stub only Ruff. Keep Python and package installers off PATH.
  writeFileSync(join(home, "ruff"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  function run(status: number) {
    const result = spawnSync("/bin/bash", [task], { cwd, env: { ...env, PATH: home }, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout, "");
    return result.stderr;
  }
  assert.match(run(127), /node/);
  symlinkSync(process.execPath, join(home, "node"));
  assert.match(run(1), /git ENOENT/);
  const gitPath = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  symlinkSync(gitPath, join(home, "git"));
  file(".gitignore", "*.bin\n");
  file("ignored.bin");
  assert.equal(run(0), "");
  git(["add", "-f", "ignored.bin"]);
  file("-two lines\n雪.PDF");
  assert.equal(run(1), "Private research input in public file inventory: -two lines\n雪.PDF\n" +
    "Private research input in public file inventory: ignored.bin\n");
});

test("empty and public inventories honor Git excludes and exact path boundaries", t => {
  const { check, file } = fixture(t);
  check([]);
  file(".gitignore", "ignored/\n*.sfl\n");
  file(".git/info/exclude", "local.bin\n");
  for (const name of [
    "ignored/private.zip", "notes/stock.sfl", "local.bin", "docs/private/file", "docs/work/file",
    "docs/build/file", "decomp", "decompile/notes.md", "dir.gpr/notes.md", "file.rep.md", "a.bin.txt",
    ".zip", "...PDF", "file.zip.", "literal\\decomp\\name", "docs/ghidra-decomp.md",
  ]) file(name);
  check([]);
});

test("reports every nonignored untracked and force-added path, including missing worktree files", t => {
  const { file, git, check, cwd } = fixture(t);
  file(".gitignore", "*.bin\n/private/\n");
  file("tracked.bin");
  file("private/notes.md");
  git(["add", "-f", "--", "tracked.bin", "private/notes.md"]);
  rmSync(join(cwd, "tracked.bin"));
  const bad = [
    "archive.ZiP", "notes/MAIN.SfL", "DSP.DAT", "run.exe", "Notes.PdF", "stock.lst", "file.ELF",
    "stock.o", "file.GpR", "x.GZF", "file.srec", "Work/file", "BUILD/readme", "x/DecoMP/id.c",
    "root/project.ReP/notes", "leaf.rep", "..hidden.zip", "-quoted 'name'\t\n☃.pdf",
  ];
  for (const name of bad) file(name);
  check([...bad.sort(), "private/notes.md", "tracked.bin"]);
});

test("like git ls-files, scope and top-level checks are relative to the invocation directory", t => {
  const { file, cwd, check } = fixture(t);
  file("outside.pdf");
  file("child/work/note.md");
  file("child/clean/readme");
  check(["outside.pdf"]);
  check(["work/note.md"], join(cwd, "child"));
  check([], join(cwd, "child/clean"));
});

test("large NUL-delimited Git inventories preserve invalid bytes and literal replacement characters", t => {
  const { git, check } = fixture(t);
  const hash = git(["hash-object", "-w", "--stdin"], Buffer.alloc(0)).toString().trim();
  const entry = `100644 ${hash}\t`;
  // Populate the index directly: not every filesystem supports non-UTF-8 names.
  const large = Array.from({ length: 5000 }, (_, i) => `${entry}a${i}-${"x".repeat(210)}\0`).join("");
  git(["update-index", "-z", "--index-info"], Buffer.concat([
    Buffer.from(`${large}${entry}z-☃-�-`), Buffer.from([0xff, 0xe2, 0x82]), Buffer.from(".bin\0"),
  ]));
  check(["z-☃-�-\\udcff\\udce2\\udc82.bin"]);
});

test("only Git is needed on PATH, and an unterminated final name is still checked", t => {
  const { home, cwd, run } = fixture(t);
  writeFileSync(join(home, "git"), "#!/bin/sh\nprintf 'safe\\000\\000unsafe.zip'\n", { mode: 0o755 });
  const { reference, actual } = run(cwd, 1, home);
  assert.deepEqual(actual, reference);
  assert.equal(actual.toString(), "Private research input in public file inventory: unsafe.zip\n");
});

test("Git failures preserve the diagnostic and fail without reporting a partial inventory", t => {
  const { home, cwd, run } = fixture(t);
  const outside = run(home, 1);
  for (const output of [outside.reference, outside.actual]) {
    assert.match(output.toString(), /^fatal: not a git repository/);
    assert.match(output.toString(), /returned non-zero exit status 128/);
  }
  const missing = run(cwd, 1, home);
  assert.match(missing.reference.toString(), /No such file or directory: 'git'/);
  assert.match(missing.actual.toString(), /git ENOENT/);
  for (const [exit, reason] of [["exit 7", /returned non-zero exit status 7/], ["kill -TERM $$", /SIGTERM/]] as const) {
    writeFileSync(join(home, "git"), `#!/bin/sh\nprintf 'partial.bin\\000'\necho 'failed' >&2\n${exit}\n`, { mode: 0o755 });
    const { reference, actual } = run(cwd, 1, home);
    for (const output of [reference, actual]) {
      assert.match(output.toString(), /^failed\n/);
      assert.match(output.toString(), reason);
      assert.doesNotMatch(output.toString(), /partial.bin/);
    }
  }
});

for (const [name, isPrivate] of [
  ["notes/MAIN.SfL", true],
  ["archive/DSP.DAT", true],
  ["doc/Notes.PdF", true],
  ["work/file", true],
  ["decompile/MAIN.rep/idata", true],
  ["decomp/MAIN-01-10/0x00/0x000400.c", true],
  ["private/file.md", true],
  ["sample.bin", true],
  ["stock.o", true],
  ["scenario.O", true],
  ["frame.bin", true],
  ["handoff.bin", true],
  ["asset.bin", true],
  ["docs/studies/cw-width.md", false],
  ["docs/ghidra-decomp.md", false],
  ["data/progress/MAIN-01-10.toml", false],
  ["tests/test_stock.py", false],
  ["data/stock-2022-12.toml", false],
] as const) {
  test(`${isPrivate ? "rejects" : "allows"} Git path ${name}`, t => {
    const { file, git, check } = fixture(t);
    file(name);
    // A public name must pass classification, not just disappear from the inventory.
    assert.deepEqual(git(["ls-files", "--others", "--exclude-standard", "-z"]), Buffer.from(`${name}\0`));
    check(isPrivate ? [name] : []);
  });
}
