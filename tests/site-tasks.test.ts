import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parseToml } from "../tools/toml.ts";

const cwd = join(import.meta.dirname, "..");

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
  assert.match(String(pin.bundle_revision), /^[0-9a-f]{40}$/);
  assert.ok(read("site/web/catalog.js").includes(`ft-891-patches/blob/${pin.bundle_revision}"`));
  assert.equal(task("build-changelog-index", "--published-revision").toString(), `${pin.revision}\n`);
  assert.deepEqual(task("changelog"), task("build-changelog-index", "--render"));
  const out = join(root, "study index.json");
  task("build-changelog-index", "--study-only", "--out", out);
  assert.deepEqual(readFileSync(out), read("site/.check/changelog_index.json"));
});

test("index task includes explicit patches history and preserves the previous output on errors", t => {
  const { root, task, env } = fixture(t);
  const study = join(root, "study", "changelog");
  const patches = join(root, "patch notes", "changelog");
  const catalog = join(root, "fixture catalog.js");
  const out = join(root, "previous index.json");
  const day = join(patches, "2026-12-12");
  mkdirSync(study, { recursive: true });
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, "tune.toml"), 'audience="operator"\nsection="Fixed"\nmods=["atas-tune", "quick-tune"]\nsummary="Tune fix."');
  writeFileSync(catalog, `export const PATCH_CATALOG = [{
    id: "quick-tune",
  }, {
    id: "atas-tune",
  }];
export const PATCH_BY_ID = {};`);
  const args = ["--study-changelog", study, "--patches-changelog", patches, "--catalog-js", catalog, "--out", out];
  task("build-changelog-index", ...args);
  const previous = readFileSync(out, "utf8");
  assert.deepEqual(JSON.parse(previous), {
    schemaVersion: 1, latestDate: "2026-12-12", sources: ["ft-891-firmware-study", "ft-891-patches"],
    repoVersions: {}, bundledPatches: {},
    entries: [{ source: "ft-891-patches", date: "2026-12-12", section: "Fixed",
      mods: ["atas-tune", "quick-tune"], summary: "Tune fix." }],
  });
  writeFileSync(join(day, "broken.toml"), "mods = [");
  const failed = spawnSync("mise/tasks/build-changelog-index", args, { cwd, env, encoding: "utf8" });
  assert.equal(failed.status, 2);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /broken\.toml:/);
  assert.equal(readFileSync(out, "utf8"), previous);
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
  const full = spawnSync("mise/tasks/test-site", ["--root", "site/.check", "--published-patches", root, "--manifest"],
    { cwd, env, encoding: "utf8" });
  assert.equal(full.status, 2);
  assert.equal(full.stdout, "");
  assert.match(full.stderr, /missing .*vendor\/891flash\/meta.json/);
});

test("fetch-web-flasher forwards custom local sources and destination paths", t => {
  const { root, task, env } = fixture(t);
  const source = "// local fixture\n";
  const hash = createHash("sha256").update(source).digest("hex");
  const custom = join(root, "test manifest.toml");
  writeFileSync(join(root, "example.js"), source);
  writeFileSync(custom, `repo = "example/test"\nref = "fixture"\n[files_sha256]\n"example.js" = "${hash}"\n`);
  const dest = join(root, "writer files");
  const args = ["--manifest", custom, "--from-local", root, "--dest-dir", dest];
  task("fetch-web-flasher", ...args, "--force");
  writeFileSync(join(root, "example.js"), "changed");
  const forced = spawnSync("mise/tasks/fetch-web-flasher", [...args, "--force"], { cwd, env, encoding: "utf8" });
  assert.equal(forced.status, 1);
  assert.match(forced.stderr, /SHA-256 mismatch for example.js/);
  assert.equal(readFileSync(join(dest, "example.js"), "utf8"), source);
  task("fetch-web-flasher", ...args, "--allow-unpinned");
  assert.equal(readFileSync(join(dest, "example.js"), "utf8"), "changed");
});

test("build-site forwards force and the pinned notes path, and stops on producer failure", t => {
  const { root, env } = fixture(t);
  // Exercise the real wrapper and build entry without cleaning either emitted
  // root, fetching assets or starting another Astro build in the test suite.
  for (const dir of ["mise/tasks", "site/web", "sim/wasm"]) mkdirSync(join(root, dir), { recursive: true });
  for (const path of ["node_modules", "site/build.ts", "mise/require-node-tools.sh"]) {
    symlinkSync(join(cwd, path), join(root, path));
  }
  writeFileSync(join(root, "git"), "#!/bin/sh\nexit 97\n", { mode: 0o755 });
  for (const task of ["build-wasm", "build-mod-guides", "build-menu-bus-items", "fetch-web-flasher", "build-changelog-index"]) {
    const stop = task === "build-changelog-index" ? "exit 17" : "";
    writeFileSync(join(root, "mise/tasks", task), `#!/bin/sh\nprintf '%s\\n' "$0" "$@" >> calls\n${stop}\n`, { mode: 0o755 });
  }
  const run = (...args: string[]) => spawnSync(join(cwd, "mise/tasks/build-site"), args,
    { cwd: root, env, encoding: "utf8" });
  for (const [args, reason] of [
    [["--published-patches"], /argument/i],
    [["--published-patches", "  "], /Expected a patches checkout/],
    [["--study-only", "--published-patches", "patch notes"], /Offline checks must not use a patches checkout/],
  ] as const) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
  }
  const result = run("--force", "--published-patches", "patch notes");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Command failed: mise\/tasks\/build-changelog-index/);
  assert.deepEqual(readFileSync(join(root, "calls"), "utf8").trimEnd().split("\n"), [
    "mise/tasks/build-mod-guides", "mise/tasks/build-menu-bus-items", "mise/tasks/build-wasm", "--force", "mise/tasks/fetch-web-flasher", "--force",
    "mise/tasks/build-changelog-index", "--published-patches", join(realpathSync(root), "patch notes"),
  ]);
});
