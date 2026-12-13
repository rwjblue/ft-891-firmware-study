import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadManifest } from "../tools/node/fetch-web-flasher.ts";
import { assetPaths } from "../tools/node/site-contract.ts";
import { checkAssetPaths, checkInputs, clean, compareAssets, copyFiles } from "./stage.ts";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-stage-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "web");
  const out = join(root, "output");
  mkdirSync(source);
  writeFileSync(join(source, "index.html"), "not an asset");
  writeFileSync(join(source, "home.js"), "module");
  writeFileSync(join(source, "unexpected.txt"), "ignore me");
  return { source, out };
}

test("stage contract files plus generated metadata, not arbitrary paths", () => {
  const names = ["patches/one.patch.json", "changelog_index.json", "vendor/891flash/meta.json"];
  checkAssetPaths(names);
  assert.throws(() => checkAssetPaths([]), /Empty asset list/);
  for (const name of ["", "../local.js", "a/../../b.js", "/outside.png", "flash.html", "a.js\nb.js"]) {
    assert.throws(() => checkAssetPaths([name]), /Invalid asset/);
  }
});

test("only the full build stages the four pinned writer files and their metadata", () => {
  const offline = assetPaths();
  assert.ok(offline.includes("changelog_index.json"));
  assert.ok(!offline.some(path => path.startsWith("vendor/")));
  const full = assetPaths(loadManifest());
  const writer = ["flash.js", "meta.json", "patch.js", "transport.js", "util.js"];
  assert.deepEqual(full, [...offline, ...writer.map(name => `vendor/891flash/${name}`)].sort());
});

test("copy only named files, reject missing files, collisions and byte drift", t => {
  const { source, out } = fixture(t);
  const files = ["home.js"];
  copyFiles(source, out, files);
  compareAssets(source, out, files);
  assert.deepEqual(readdirSync(out), files);
  assert.throws(() => copyFiles(source, out, ["missing.js"]), /ENOENT/);
  assert.throws(() => copyFiles(source, out, files), /EEXIST/);
  writeFileSync(join(out, "home.js"), "changed");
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
