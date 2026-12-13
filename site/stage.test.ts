import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { assets, checkInputs, clean, compareAssets, copyFiles } from "./stage.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-stage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "web");
  const out = join(root, "output");
  mkdirSync(source);
  writeFileSync(join(source, "index.html"), "legacy");
  writeFileSync(join(source, "unexpected.txt"), "ignore me");
  return { source, out };
}

test("stage contract files plus generated metadata, not arbitrary paths", () => {
  const digest = "0".repeat(64);
  const line = `${digest}  patches/one.patch.json`;
  const offline = ["patches/one.patch.json", "changelog_index.json"];
  assert.deepEqual(assets(line + "\n", false), offline);
  assert.deepEqual(assets(line, true), [...offline, "vendor/891flash/meta.json"]);
  for (const name of ["../local.js", "a/../../b.js", "/outside.png", "flash.html"]) {
    assert.throws(() => assets(`${digest}  ${name}`, false), /Invalid asset/);
  }
});

test("copy only named files, reject missing files, collisions and byte drift", t => {
  const { source, out } = fixture(t);
  const files = ["index.html"];
  copyFiles(source, out, files);
  compareAssets(source, out, files);
  assert.deepEqual(readdirSync(out), files);
  assert.throws(() => copyFiles(source, out, ["missing.js"]), /ENOENT/);
  assert.throws(() => copyFiles(source, out, files), /EEXIST/);
  writeFileSync(join(out, "index.html"), "changed");
  assert.throws(() => compareAssets(source, out, files), /Changed asset/);
  clean(out);
  clean(out);
  copyFiles(source, out, files);
  compareAssets(source, out, files);
});

test("reject links before running producers, cleaning or copying", t => {
  const { source, out } = fixture(t);
  symlinkSync(source, out, "dir");
  assert.throws(() => clean(out), /Not a directory/);
  assert.throws(() => checkInputs(out), /Not a directory/);
  checkInputs(source);
  symlinkSync(join(source, "index.html"), join(source, "changelog_index.json"));
  assert.throws(() => checkInputs(source), /Not a regular file/);
});
