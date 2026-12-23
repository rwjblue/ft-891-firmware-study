import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { moduleGraph, moduleScripts, pages } from "../tools/sync-web-modules.ts";

const web = fileURLToPath(new URL("../site/web/", import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "web-modules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function keyed(root: string, path: string, ref = "") {
  return `${path}?${ref}v=${hash("sha256", readFileSync(join(root, path))).slice(0, 16)}`;
}

test("moduleScripts reproduces all eight blocks exactly; every URL keys its own bytes", () => {
  assert.deepEqual(Object.keys(pages), ["index", "features", "manual", "simulator", "flash", "decoder", "presets", "changelog"]);
  const catalog = readFileSync(join(web, "catalog.js"), "utf8");
  const ref = catalog.match(/FLASH_891_ENGINE_REF = "([0-9a-f]{40})"/)![1];
  for (const [page, entry] of Object.entries(pages)) {
    const html = readFileSync(new URL(`../site/.check/${page}.html`, import.meta.url), "utf8");
    const block = html.match(/<script type="importmap">[^<]*<\/script>\s*<script type="module" [^>]*><\/script>/);
    assert.equal(moduleScripts(web, entry), block?.[0], page);
    const { src, imports } = moduleGraph(web, entry);
    const pin = page === "flash" ? `ref=${ref}&` : "";
    assert.equal(src, keyed(web, `./${entry}.js`, pin));
    for (const [path, url] of Object.entries(imports)) {
      if (path.startsWith("./vendor/")) {
        assert.equal(page, "flash");
        assert.match(path, /^\.\/vendor\/891flash\/(patch|util)\.js$/);
        assert.equal(url, `${path}?ref=${ref}`);
      } else {
        const pinned = ["./catalog.js", "./build_id.js"].includes(path);
        assert.equal(url, keyed(web, path, pinned ? pin : ""));
      }
    }
  }
});

test("recomputing module URLs never reads or rewrites an HTML template", t => {
  const root = fixture(t);
  writeFileSync(join(root, "main.js"), 'import "./dep.js";');
  const dep = join(root, "dep.js");
  writeFileSync(dep, "");
  const before = moduleGraph(root, "main");
  const stale = join(root, "main.html");
  writeFileSync(stale, "stale");
  writeFileSync(dep, "export const changed = true;");
  const after = moduleGraph(root, "main");
  assert.equal(after.src, before.src);
  assert.notEqual(after.imports["./dep.js"], before.imports["./dep.js"]);
  assert.equal(after.imports["./dep.js"], keyed(root, "./dep.js"));
  assert.equal(readFileSync(stale, "utf8"), "stale");
});

test("moduleGraph follows imports, re-exports, cycles and dynamic literals without running JS", t => {
  const root = fixture(t);
  writeFileSync(join(root, "main.js"), `
    import "./side.js";
    import { foo } from "./bar.js";
    export * from "./star.js";
    export { foo } from "./bar.js";
    async function lazy() { await import('./lazy.js'); await import(\`./more.js\`); }
    // import "./missing.js";
    throw new Error('import "./missing.js";');
  `);
  writeFileSync(join(root, "side.js"), `import "./main.js";`);
  writeFileSync(join(root, "bar.js"), `export { foo } from "./leaf.js";`);
  writeFileSync(join(root, "leaf.js"), "export const foo = '📻';\r\n");
  for (const name of ["lazy", "more", "star"]) writeFileSync(join(root, `${name}.js`), "");
  const { src, imports } = moduleGraph(root, "main");
  assert.equal(src, keyed(root, "./main.js"));
  assert.deepEqual(Object.keys(imports), ["./bar.js", "./lazy.js", "./leaf.js", "./more.js", "./side.js", "./star.js"]);
  for (const [path, url] of Object.entries(imports)) assert.equal(url, keyed(root, path));
});

test("moduleGraph keeps only the two computed Flash writer imports lazy", t => {
  const root = fixture(t);
  const code = 'import(`./vendor/891flash/transport.js?ref=${FLASH_891_ENGINE_REF}`);' +
    'import(`./vendor/891flash/flash.js?ref=${FLASH_891_ENGINE_REF}`);';
  writeFileSync(join(root, "flash_ui.js"), code);
  const { imports } = moduleGraph(root, "flash_ui");
  assert.deepEqual(Object.keys(imports), ["./vendor/891flash/patch.js", "./vendor/891flash/util.js"]);
  writeFileSync(join(root, "decoder.js"), code);
  assert.throws(() => moduleGraph(root, "decoder"), /literal import/);
  writeFileSync(join(root, "flash_ui.js"), code.replace("transport.js", "other.js"));
  assert.throws(() => moduleGraph(root, "flash_ui"), /literal import/);
});

test("moduleGraph tracks the three versioned leaf imports in sim_worker.js", t => {
  const root = fixture(t);
  const code =
    "import(`./c674x_wasm_jit.js${qJit}`);" +
    "import(`./sim_runtime_helpers.js${qHelpers}`);" +
    "import(`./dvs_audio.js${qDvs}`);";
  writeFileSync(join(root, "sim_worker.js"), code);
  for (const leaf of ["c674x_wasm_jit.js", "sim_runtime_helpers.js", "dvs_audio.js"]) {
    writeFileSync(join(root, leaf), `export const x = ${JSON.stringify(leaf)};`);
  }
  const { imports } = moduleGraph(root, "sim_worker");
  assert.deepEqual(Object.keys(imports), ["./c674x_wasm_jit.js", "./dvs_audio.js", "./sim_runtime_helpers.js"]);
  writeFileSync(join(root, "decoder.js"), code);
  assert.throws(() => moduleGraph(root, "decoder"), /literal import/);
  writeFileSync(join(root, "sim_worker.js"), code.replace("dvs_audio.js", "other.js"));
  assert.throws(() => moduleGraph(root, "sim_worker"), /literal import/);
});

test("moduleGraph rejects invalid modules and unresolved edges", t => {
  const root = fixture(t);
  const file = join(root, "main.js");
  assert.throws(() => moduleGraph(root, "../outside"), /flat local module/);
  for (const path of ["../outside.js", "./sub/module.js", "./query.js?v=1", "pkg", "https://example.org/a.js"]) {
    writeFileSync(file, `import ${JSON.stringify(path)};`);
    assert.throws(() => moduleGraph(root, "main"), /flat local module/);
  }
  writeFileSync(file, `import "./missing.js";`);
  assert.throws(() => moduleGraph(root, "main"), /ENOENT/);
  writeFileSync(file, `import(other);`);
  assert.throws(() => moduleGraph(root, "main"), /literal import/);
  writeFileSync(file, `export {`);
  assert.throws(() => moduleGraph(root, "main"), SyntaxError);
});
