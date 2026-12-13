import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { buildChangelogIndex } from "./build-changelog-index.ts";
import { driftCases, lexicalErrors } from "./site-contract-fixtures.ts";
import { assets, checkSite, checkWriter, referencePages, web } from "./site-contract.ts";
import { parsePage, semantics } from "./site-html.ts";

const repo = resolve(import.meta.dirname, "../..");
const cli = join(import.meta.dirname, "site-contract.ts");

function temporaryRoot(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "site-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("semantic HTML ignores layout, not literal content, structure or attributes", () => {
  const parsed = (html: string) => [...semantics(parsePage("fixture", "<!doctype html>" + html))];
  const before = parsed('<p lang="en" id="example">Two words</p>');
  assert.deepEqual(before, parsed('<p id="example" lang="en">\n Two <!-- note -->   words </p>'));
  assert.notDeepEqual(before, parsed('<p lang="en" id="example">Changed</p>'));
  assert.notDeepEqual(before, parsed('<p lang="en" id="new">Two words</p>'));
  assert.notDeepEqual(parsed("<pre>a b</pre>"), parsed("<pre>a  b</pre>"));
  assert.notDeepEqual(parsed("<pre><b>a</b> b</pre>"), parsed("<pre><b>a</b>  b</pre>"));
  assert.notDeepEqual(parsed("<textarea>a b</textarea>"), parsed("<textarea>a  b</textarea>"));
  assert.deepEqual(parsed("<textarea>&lt;b&gt;</textarea>"), parsed("<textarea><b></textarea>"));
  assert.deepEqual(parsed("<svg><path /></svg>"), parsed("<svg><path></path></svg>"));
  assert.deepEqual(parsed("<p>a&amp;b<br />c</p>"), parsed("<p>a&#38;b<br>c</p>"));
  assert.deepEqual(parsed('<script type="importmap">{"a":"&amp;","b":1}</script>'),
    parsed('<script type="importmap">{ "b": 1, "a": "&amp;" }</script>'));
  assert.notDeepEqual(parsed('<script type="importmap">{"a":"&amp;"}</script>'),
    parsed('<script type="importmap">{"a":"&"}</script>'));
});

test("HTML must be explicitly closed with one HTML5 declaration and unique attributes", () => {
  for (const html of [
    '<script src="./site_theme.js"/>', "<div></span>", "<div>", "<div><i></div></i>",
    "<div/>", "<p id='a' ID='a'></p>", "<p><br></br></p>", "<p></p><p></p>",
    "<svg><path /></svg><script/>", "<!doctype html><p></p>",
  ]) assert.throws(() => parsePage("fixture", "<!doctype html>" + html), /fixture: invalid HTML/, html);
  for (const prefix of ["", "<!doctype  html>", '<!DOCTYPE html PUBLIC "legacy">']) {
    assert.throws(() => parsePage("fixture", prefix + "<html></html>"), /HTML5 doctype/);
  }
});

test("writer requires exact remote metadata and matching bytes", t => {
  const root = temporaryRoot(t);
  const writer = join(root, "vendor/891flash");
  mkdirSync(writer, { recursive: true });
  const contents = "// fixture";
  const module = join(writer, "example.js");
  writeFileSync(module, contents);
  const digest = createHash("sha256").update(contents).digest("hex");
  const pin = { repo: "example/test", ref: "a".repeat(40), files_sha256: { "example.js": digest } };
  const expected = { ...pin, source: "remote", unpinned: false };
  const meta = join(writer, "meta.json");
  for (const change of [
    { unpinned: true }, { unpinned: 0 }, { unpinned: undefined }, { source: "local" },
    { repo: "other/test" }, { ref: "b".repeat(40) }, { files_sha256: {} }, { extra: true },
  ]) {
    writeFileSync(meta, JSON.stringify({ ...expected, ...change }));
    assert.throws(() => checkWriter(root, pin), /writer metadata/);
  }
  writeFileSync(meta, JSON.stringify(expected));
  assert.deepEqual(checkWriter(root, pin), new Map([["vendor/891flash/example.js", digest]]));
  writeFileSync(module, "// damaged");
  assert.throws(() => checkWriter(root, pin), /writer SHA-256/);
});

// Temporary differential oracle: check the very same fixture with both CLIs.
function oracle(root: string, expectedStatus: number, ...options: string[]) {
  const result = spawnSync("python", ["-m", "tests.site_contract", "--root", root, ...options], {
    cwd: repo, encoding: "utf8",
  });
  assert.equal(result.status, expectedStatus, result.error?.message ?? result.stderr);
  return result.stdout;
}

test("check a prepared offline site without touching the served HTML, index or writer", async t => {
  execFileSync(join(repo, "mise/tasks/build-wasm"), { cwd: repo });
  const root = temporaryRoot(t);
  const lines: string[] = [];
  for (const name of [...assets].sort()) {
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(web, name), dest);
    const digest = createHash("sha256").update(readFileSync(dest)).digest("hex");
    lines.push(`${digest}  ${name}\n`);
  }
  for (const [name, html] of referencePages()) writeFileSync(join(root, name), html);
  const index = buildChangelogIndex([["ft-891-firmware-study", join(repo, "CHANGELOG.md")]]);
  writeFileSync(join(root, "changelog_index.json"), JSON.stringify(index));
  const run = (...options: string[]) => execFileSync(process.execPath, [cli, "--root", root, ...options], { encoding: "utf8" });
  assert.equal(run(), oracle(root, 0));
  const manifest = run("--manifest");
  assert.equal(manifest, lines.join(""));
  assert.equal(manifest, oracle(root, 0, "--manifest"));

  for (const fixture of [...driftCases, ...lexicalErrors]) {
    const [file, original, change, reason] = fixture;
    await t.test(`${file}: ${original} → ${reason.source}`, t => {
      const path = join(root, file);
      const before = readFileSync(path, "utf8");
      assert(before.includes(original), `missing fixture: ${original}`);
      t.after(() => writeFileSync(path, before));
      writeFileSync(path, before.replace(original, change));
      assert.throws(() => checkSite(root), reason);
      if (driftCases.includes(fixture)) assert.equal(oracle(root, 2, "--manifest"), "");
    });
  }

  await t.test("reject extra files without a partial manifest", t => {
    const extra = join(root, "leftover.html");
    writeFileSync(extra, "stale");
    t.after(() => rmSync(extra));
    const result = spawnSync(process.execPath, [cli, "--root", root, "--manifest"], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /extra .*leftover.html/);
  });

  await t.test("published mode cannot pass a study-only tree", () => {
    const args = ["--published-patches", root, "--manifest"];
    const result = spawnSync(process.execPath, [cli, "--root", root, ...args], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, oracle(root, 2, ...args));
    assert.match(result.stderr, /missing .*vendor\/891flash\/meta.json/);
  });

  await t.test("reject even a known writer cache path outside sim/web", t => {
    const writer = join(root, "vendor/891flash");
    mkdirSync(writer, { recursive: true });
    t.after(() => rmSync(writer, { recursive: true }));
    writeFileSync(join(writer, "meta.json"), "{}");
    assert.throws(() => checkSite(root), /extra .*meta.json/);
  });

  await t.test("reject symlinks at the root or in any subdirectory", t => {
    const alias = join(temporaryRoot(t), "site");
    symlinkSync(root, alias);
    assert.throws(() => checkSite(alias + "/"), /not a site directory/);
    const link = join(root, "patches", "nested");
    symlinkSync(root, link);
    t.after(() => rmSync(link));
    assert.throws(() => checkSite(root), /symlink/);
  });

  await t.test("check compatibility paths and asset bytes, not just filenames", () => {
    for (const name of ["wasm_api.c", "build_wasm.sh", "test_wasm.mjs"]) {
      const path = join(root, name);
      rmSync(path);
      assert.throws(() => checkSite(root), /missing/);
      copyFileSync(join(web, name), path);
    }
    for (const name of ["ft891sim.wasm", "demo-walkthrough.webm", "patches/profiles.patch.json"]) {
      const path = join(root, name);
      writeFileSync(path, "changed");
      assert.throws(() => checkSite(root), /SHA-256/);
      copyFileSync(join(web, name), path);
    }
  });
});
