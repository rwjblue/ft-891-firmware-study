import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseToml } from "./toml.ts";

const cwd = join(import.meta.dirname, "../..");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "site tasks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["python", "python3", "bun"]) {
    writeFileSync(join(root, name), '#!/bin/sh\necho "Unexpected launcher: $0" >&2\nexit 97\n', { mode: 0o755 });
  }
  const env = { ...process.env, PATH: `${root}:${process.env.PATH}` };
  const task = (name: string, ...args: string[]) => execFileSync(`mise/tasks/${name}`, args, { cwd, env });
  return { root, env, task };
}

test("index tasks keep revision stdout machine-readable and forward render and output paths", t => {
  const { root, task } = fixture(t);
  const read = (name: string) => readFileSync(join(cwd, name));
  const pin = parseToml(read("data/patches-web.toml").toString());
  assert.equal(task("build-changelog-index", "--published-revision").toString(), `${pin.revision}\n`);
  assert.deepEqual(task("changelog"), task("build-changelog-index", "--render"));
  const out = join(root, "study index.json");
  task("build-changelog-index", "--study-only", "--out", out);
  assert.deepEqual(readFileSync(out), read("site/.check/changelog_index.json"));
});

test("test-site prints only verified manifest lines and nothing for an invalid root", t => {
  const { root, env, task } = fixture(t);
  const manifest = task("test-site", "--root", "site/.check", "--manifest").toString();
  assert.match(manifest, /^(?:[a-f0-9]{64}  [\w./-]+\n)+$/);
  assert.doesNotMatch(manifest, /vendor\//);
  const invalid = spawnSync("mise/tasks/test-site", ["--root", root, "--manifest"], { cwd, env });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout.length, 0);
  assert.match(invalid.stderr.toString(), /missing .*extra/);
});

test("fetch-web-flasher forwards custom local sources and destination paths", t => {
  const { root, task } = fixture(t);
  const source = "// local fixture\n";
  const hash = createHash("sha256").update(source).digest("hex");
  const custom = join(root, "test manifest.toml");
  writeFileSync(join(root, "example.js"), source);
  writeFileSync(custom, `repo = "example/test"\nref = "fixture"\n[files_sha256]\n"example.js" = "${hash}"\n`);
  const dest = join(root, "writer files");
  task("fetch-web-flasher", "--manifest", custom, "--from-local", root, "--dest-dir", dest, "--force");
  assert.equal(readFileSync(join(dest, "example.js"), "utf8"), source);
});
