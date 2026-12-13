// Mandatory comparisons while the Python producers and validator are in service.
// The standalone website suite has its own expectations and never imports this file.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { copyStudySite, driftCases, mutate } from "./site-contract-fixtures.ts";
import {
  first, flasherFixture, hash, manifest, orderedSources, snapshot, temporaryRoot,
} from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "../..");
const cli = join(import.meta.dirname, "build-changelog-index.ts");

// Temporary differential oracle while both producers are present. Compare CLI bytes,
// not parsed JSON: indentation, key order, escaping, links and the final LF all matter.
function compareWithPython(root: string, args: string[]) {
  const out = join(root, "out/index.json");
  const options = [...args, "--out", out];
  const expected = execFileSync("python", [join(repo, "tools/build_changelog_index.py"), ...options]);
  const bytes = readFileSync(out);
  rmSync(out);
  assert.deepEqual(execFileSync(process.execPath, [cli, ...options]), expected);
  assert.deepEqual(readFileSync(out), bytes);
}

test("study render and Decoder index match the shipped producer byte for byte", t => {
  const root = temporaryRoot(t);
  const expected = execFileSync("python", [join(repo, "tools/build_changelog_index.py"), "--render"]);
  assert.deepEqual(execFileSync(process.execPath, [cli, "--render"]), expected);
  compareWithPython(root, ["--study-only"]);
});

test("ordered mixed sources match Python byte for byte", t => {
  const root = temporaryRoot(t);
  const sources = orderedSources(root);
  compareWithPython(root, ["--study-changelog", sources[0][1], "--patches-changelog", sources[1][1]]);
});

test("offline CLI matches Python's assets, metadata and pin failures without Python on Node's PATH", t => {
  const { manifestPath, fromLocal, destDir } = flasherFixture(t);
  const names = ["2", "10", "__proto__", "📻.js", "\ue000.js"];
  for (const name of names) writeFileSync(join(fromLocal, name), first);
  writeFileSync(manifestPath, manifest + names.map(name => `"${name}" = "${hash(first)}"`).join("\n"));
  const oracle = join(import.meta.dirname, "../fetch_web_flasher.py");
  const tool = join(import.meta.dirname, "fetch-web-flasher.ts");
  const oracleDir = `${destDir}-python`;
  mkdirSync(destDir);
  mkdirSync(oracleDir);
  const compare = (status: number, ...flags: string[]) => {
    const args = ["--manifest", manifestPath, "--from-local", fromLocal, "--dest-dir", "vendor", "--force", ...flags];
    const node = spawnSync(process.execPath, [tool, ...args], {
      cwd: destDir, encoding: "utf8", env: { ...process.env, PATH: "" },
    });
    const python = spawnSync("python", [oracle, ...args], { cwd: oracleDir, encoding: "utf8" });
    assert.equal(python.status, status, python.error?.message ?? python.stderr);
    assert.equal(node.status, status, node.stderr);
    assert.equal(node.stdout, python.stdout);
    assert.equal(node.stderr, python.stderr);
    assert.deepEqual(snapshot(join(destDir, "vendor")), snapshot(join(oracleDir, "vendor")));
  };
  compare(0);
  writeFileSync(join(fromLocal, "a.js"), first);
  compare(1);
  compare(0, "--allow-unpinned");
});

// Temporary differential oracle: check the very same fixture with both CLIs.
function oracle(root: string, expectedStatus: number, ...options: string[]) {
  const result = spawnSync("python", ["-m", "tests.site_contract", "--root", root, ...options], {
    cwd: repo, encoding: "utf8",
  });
  assert.equal(result.status, expectedStatus, result.error?.message ?? result.stderr);
  return result.stdout;
}

test("Python agrees on the prepared site, manifest, publication refusal and drift", async t => {
  const root = copyStudySite(t);
  const validator = join(import.meta.dirname, "site-contract.ts");
  const run = (...options: string[]) => execFileSync(process.execPath, [validator, "--root", root, ...options], { encoding: "utf8" });
  assert.equal(run(), oracle(root, 0));
  assert.equal(run("--manifest"), oracle(root, 0, "--manifest"));
  assert.equal(oracle(root, 2, "--published-patches", root, "--manifest"), "");
  for (const fixture of driftCases) {
    const [file, original] = fixture;
    await t.test(`${file}: ${original}`, t => {
      mutate(t, root, fixture);
      assert.equal(oracle(root, 2, "--manifest"), "");
    });
  }
});
