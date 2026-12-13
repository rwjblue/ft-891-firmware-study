import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { cpSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { checkSite } from "./site-contract.ts";
import { elements, parsePage } from "./site-html.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "../..");
const study = join(repo, "site/.check");
const published = join(repo, "site/dist");
const source = join(repo, "sim/web");
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const sha256 = (path: string) => hash("sha256", readFileSync(join(source, path)));
const commit = (cwd: string) => execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

// Explicit browser boundaries, not the scanner's dependency graph. Each URL
// below is checked against the original file's bytes, not the emitted map.
const common = ["catalog", "patch_evidence", "sha256"];
const apps = [
  ["index", "home", ["walkthrough"]],
  ["mods", "mods", ["mod_previews", "supersession"]],
  ["simulator", "app", ["build_id", "controls_meta", "fram_backup", "fw_cache", "mod_previews", "patcher",
    "sfl_zip", "sim_helpers", "supersession", "walkthrough"]],
  ["flash", "flash_ui", ["build_id", "fram_backup", "fw_cache", "mod_previews", "patcher", "radio_lock",
    "sfl_zip", "supersession", "vendor/891flash/patch", "vendor/891flash/util", "version_report"]],
  ["decoder", "decoder", ["build_id", "decoder_changes", "fram_backup", "mod_previews", "radio_lock",
    "supersession", "version_report"]],
] as const;
const guides = ["recovery", "how-the-radio-works", "how-we-studied-it"];
const patches = [
  "atas-tune", "band-filters", "build-version", "data-wide-default", "dual-tx-meter", "idle-multi",
  "key-bus", "menu-favorites", "panel-relay", "profiles", "quick-tune", "softkey-pages",
];

function checkModules(root: string) {
  const pin = read(repo, "data/891flash-web.toml").match(/^ref = "([a-f0-9]{40})"$/m);
  assert(pin);
  const ref = `ref=${pin[1]}`;
  for (const [slug, entry, imports] of apps) {
    const html = read(root, `${slug}.html`);
    const scripts = elements(parsePage(slug, html), "script");
    assert.deepEqual(scripts.map(s => s.attrs.type), [undefined, "importmap", "module"], slug);
    function url(name: string) {
      const path = `./${name}.js`;
      if (name.startsWith("vendor/")) return `${path}?${ref}`;
      const pinned = slug === "flash" && ["build_id", "catalog", "flash_ui"].includes(name);
      return `${path}?${pinned ? `${ref}&` : ""}v=${sha256(path).slice(0, 16)}`;
    }
    const expected = [...common, ...imports].sort().map(name => [`./${name}.js`, url(name)]);
    const map = JSON.parse(scripts[1].text);
    assert.deepEqual(Object.entries(map.imports), expected, slug);
    assert.equal(scripts[2].attrs.src, url(entry));
    assert(html.includes(`src="${url(entry).replaceAll("&", "&amp;")}"`));
    if (entry !== "app") assert.doesNotMatch(read(root, `${entry}.js`), /ft891sim\.wasm|app\.js/);
    assert.doesNotMatch(html, /enable-experimental-flashing/);
  }
}

function checkPages(root: string) {
  for (const slug of [...apps.map(([slug]) => slug), ...guides]) {
    const html = read(root, `${slug}.html`);
    const prefix = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/";
    for (const { attrs } of elements(parsePage(slug, html), "a")) {
      if (attrs.href?.startsWith(prefix)) {
        const path = decodeURIComponent(new URL(attrs.href).pathname).slice(new URL(prefix).pathname.length);
        assert(statSync(join(repo, path)).isFile(), `${slug}: ${path}`);
      }
    }
    if (guides.includes(slug)) {
      assert.match(html, /<h1 /);
      assert.deepEqual(html.match(/<script[^>]*>/g), ['<script src="./site_theme.js">']);
      assert.doesNotMatch(html, /href="(?:\.\.?\/)?[^":]+\.md(?:#|")/);
    }
  }
  const flash = read(root, "flash.html");
  assert.match(flash, /id="setup-cat"[\s\S]*id="board-setup"/);
  assert.match(flash, /id="btn-panel-map"/);
  assert.match(flash, /Franco Venturi/);
  assert.match(flash, /\.\/recovery\.html#if-programming-fails/);
  assert.doesNotMatch(flash, /role="tablist"|id="decode-input"|chk-embed|embed-build-version|embed build code/i);
  assert.doesNotMatch(read(root, "flash_ui.js"), /innerHTML|enable-experimental-flashing/);
  for (const file of ["decoder.html", "decoder.js"]) {
    assert.doesNotMatch(read(root, file), /flash_ui\.js|vendor\/891flash|fw_cache\.js|innerHTML/);
  }
  const sim = read(root, "simulator.html");
  for (const id of ["mode-segmented", "shared-deck", "control-inspector", "bench-tools-drawer", "onboarding-stage",
    "onboarding-video", "btn-onboarding-boot", "btn-setup-boot", "page-drop-overlay", "live-workbench",
    "missions-grid", "signal-presets"]) assert(sim.includes(`id="${id}"`), id);
  for (const value of ['class="mode-seg active" data-view="patched"', "lcd-softkey-hotspots", 'class="yaesu-aside"',
    "web.archive.org/web/20250531074125id_", "Yaesu FT-891 Page (Files Tab)"]) assert(sim.includes(value), value);
  for (const html of [sim, read(root, "index.html")]) {
    for (const ext of ["webm", "mp4"]) assert(html.includes(`./demo-walkthrough.${ext}`));
  }
}

// Audit the public JSON directly, without rebuilding any patches. A collision
// is a shared byte on the same board, including within a single patch.
type Region = { offset: string | number; hex: string; expect?: string };
type Patch = { targets: Record<string, { regions: Region[] }> };

function checkRegions(docs: Patch[]) {
  const touched = new Set<string>();
  for (const { targets } of docs) {
    assert(targets && Object.keys(targets).length, "missing targets");
    for (const [board, target] of Object.entries(targets)) {
      assert(Array.isArray(target.regions), "missing regions");
      for (const region of target.regions) {
        assert(!("expect" in region), "public bundles must not contain expect bytes");
        const start = Number(region.offset);
        assert(Number.isSafeInteger(start) && start >= 0, "invalid offset");
        const hex = region.hex.replaceAll(" ", "");
        assert.match(hex, /^(?:[0-9a-fA-F]{2})+$/, "invalid hex bytes");
        for (let i = 0; i < hex.length / 2; i++) {
          const byte = `${board.toLowerCase()}:${start + i}`;
          assert(!touched.has(byte), `collision at ${byte}`);
          touched.add(byte);
        }
      }
    }
  }
}

test("public bundle rejects expect bytes, malformed regions and overlapping bytes", () => {
  const patch = (region: Region, board = "main") => ({ targets: { [board]: { regions: [region] } } });
  const region = { offset: "0x40000", hex: "11 22" };
  assert.throws(() => checkRegions([{ targets: {} }]), /missing targets/);
  assert.throws(() => checkRegions([patch({ ...region, expect: "ffff" })]), /expect/);
  assert.throws(() => checkRegions([patch({ ...region, hex: "abc" })]), /invalid hex/);
  assert.throws(() => checkRegions([patch({ ...region, offset: "bad" })]), /invalid offset/);
  assert.throws(() => checkRegions([patch(region), patch({ offset: "0x40001", hex: "3344" }, "MAIN")]), /collision/);
  checkRegions([patch(region), patch(region, "panel"), patch({ ...region, offset: 0x40002 })]);
});

function checkIndex(root: string, notes?: string) {
  const index = JSON.parse(read(root, "changelog_index.json"));
  const sources = [["ft-891-firmware-study", repo]];
  if (notes !== undefined) sources.push(["ft-891-patches", notes]);
  assert.equal(index.schemaVersion, 1);
  assert.match(index.latestDate, /^\d{4}-\d\d-\d\d$/);
  assert.equal(index.entries[0].date, index.latestDate);
  assert.deepEqual(index.sources, sources.map(([name]) => name));
  assert.deepEqual(index.repoVersions, Object.fromEntries(sources.map(([name, path]) => {
    const revision = commit(path);
    return [name, { commit: revision, short: revision.slice(0, 8) }];
  })));
  assert.deepEqual(Object.keys(index.bundledPatches), patches);
  checkRegions(patches.map(id => {
    const path = `patches/${id}.patch.json`;
    const patch = JSON.parse(read(root, path));
    assert.equal(patch.id, id);
    assert.deepEqual(index.bundledPatches[id], { version: patch.version, sha256: sha256(path) });
    return patch;
  }));
}

function testOutput(root: string, notes?: string) {
  test(`${root}: eight routes and exact asset inventory`, () => {
    const manifest = checkSite(root, notes);
    assert.equal(manifest.size, notes === undefined ? 44 : 48);
    const wasm = readFileSync(join(root, "ft891sim.wasm"));
    assert(wasm.length > 4096);
    assert.deepEqual(wasm.subarray(0, 4), Buffer.from("\0asm"));
  });
  test(`${root}: exact module URLs and request boundaries`, () => checkModules(root));
  test(`${root}: reading links, guides, controls and page isolation`, () => checkPages(root));
  test(`${root}: index versions, sources and raw patch digests`, () => checkIndex(root, notes));
}

testOutput(study);

export function testPublishedSite(notes: string) {
  testOutput(published, notes);
  test("publication rejects stale provenance and damaged writer bytes", t => {
    const root = temporaryRoot(t);
    checkSite(published, notes);
    cpSync(published, root, { recursive: true });
    for (const [file, before, after, error] of [
      ["changelog_index.json", commit(notes), "stale", /repoVersions/],
      ["vendor/891flash/meta.json", '"remote"', '"local"', /writer metadata/],
      ["vendor/891flash/patch.js", /^/, " ", /writer SHA-256/],
    ] as const) {
      const path = join(root, file);
      const original = read(root, file);
      const changed = original.replace(before, after);
      assert.notEqual(original, changed);
      writeFileSync(path, changed);
      assert.throws(() => checkSite(root, notes), error);
      writeFileSync(path, original);
    }
  });
}
