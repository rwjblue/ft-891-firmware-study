import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { moduleGraph, moduleScripts, pages } from "./sync-web-modules.ts";

const web = fileURLToPath(new URL("../../sim/web/", import.meta.url));

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "web-modules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function keyed(root: string, path: string, ref = "") {
  return `${path}?${ref}v=${hash("sha256", readFileSync(join(root, path))).slice(0, 16)}`;
}

test("moduleScripts reproduces all five blocks exactly; every URL keys its own bytes", () => {
  assert.deepEqual(Object.keys(pages), ["index", "mods", "simulator", "flash", "decoder"]);
  const catalog = readFileSync(join(web, "catalog.js"), "utf8");
  const ref = catalog.match(/FLASH_891_REF = "([0-9a-f]{40})"/)![1];
  for (const [page, entry] of Object.entries(pages)) {
    const html = readFileSync(join(web, `${page}.html`), "utf8");
    const block = html.match(/  <script type="importmap">[^<]*<\/script>\s*<script type="module" [^>]*><\/script>/);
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
  const code = 'import(`./vendor/891flash/transport.js?ref=${FLASH_891_REF}`);' +
    'import(`./vendor/891flash/flash.js?ref=${FLASH_891_REF}`);';
  writeFileSync(join(root, "flash_ui.js"), code);
  const { imports } = moduleGraph(root, "flash_ui");
  assert.deepEqual(Object.keys(imports), ["./vendor/891flash/patch.js", "./vendor/891flash/util.js"]);
  writeFileSync(join(root, "decoder.js"), code);
  assert.throws(() => moduleGraph(root, "decoder"), /literal import/);
  writeFileSync(join(root, "flash_ui.js"), code.replace("transport.js", "other.js"));
  assert.throws(() => moduleGraph(root, "flash_ui"), /literal import/);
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

test("sync-web-modules --check never writes; refresh replaces just the script blocks", t => {
  const cwd = fixture(t);
  const root = join(cwd, "sim/web");
  mkdirSync(root, { recursive: true });
  const tool = fileURLToPath(new URL("./sync-web-modules.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [tool, ...args], { cwd, encoding: "utf8" });
  const stale = 'before\n  <script type="importmap">{}</script>\n  <script type="module" src="old"></script>\nafter';
  for (const [page, entry] of Object.entries(pages)) {
    writeFileSync(join(root, `${entry}.js`), "");
    writeFileSync(join(root, `${page}.html`), stale);
  }
  assert.match(run("--unknown").stderr, /usage/);
  assert.equal(run("--check").status, 1);
  for (const page of Object.keys(pages)) assert.equal(readFileSync(join(root, `${page}.html`), "utf8"), stale);
  assert.equal(run().status, 0);
  assert.equal(run("--check").status, 0);
  for (const [page, entry] of Object.entries(pages)) {
    assert.equal(readFileSync(join(root, `${page}.html`), "utf8"), `before\n${moduleScripts(root, entry)}\nafter`);
  }
  writeFileSync(join(root, "index.html"), stale + stale);
  assert.match(run().stderr, /expected one import map/);
});
