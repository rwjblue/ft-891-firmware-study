import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { cpSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { test } from "node:test";
import { checkSite } from "./site-contract.ts";
import { elements, parsePage } from "./site-html.ts";
import { apps, referenceGuides, referenceScripts } from "./site-input-reference.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "../..");
const study = join(repo, "site/.check");
const published = join(repo, "site/dist");
const source = join(repo, "sim/web");
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const sha256 = (path: string) => hash("sha256", readFileSync(join(source, path)));
const commit = (cwd: string) => execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

const patches = [
  "atas-tune", "band-filters", "build-version", "data-wide-default", "dual-tx-meter", "idle-multi",
  "key-bus", "menu-favorites", "panel-relay", "profiles", "quick-tune", "softkey-pages",
];

function checkModules(root: string) {
  const expected = referenceScripts(source);
  for (const [slug, entry] of apps) {
    const { src, imports } = expected[slug];
    const html = read(root, `${slug}.html`);
    const scripts = elements(parsePage(slug, html), "script");
    assert.deepEqual(scripts.map(s => s.attrs), [
      { src: "./site_theme.js" }, { type: "importmap" }, { type: "module", src },
    ], slug);
    assert.deepEqual(Object.entries(JSON.parse(scripts[1].text).imports), Object.entries(imports), slug);
    assert(html.includes(`src="${src.replaceAll("&", "&amp;")}"`));
    if (entry !== "app") {
      assert.doesNotMatch(html, /src="\.\/app\.js/);
      assert.doesNotMatch(read(root, `${entry}.js`), /ft891sim\.wasm|app\.js/);
    }
    assert.doesNotMatch(html, /enable-experimental-flashing/);
  }
}

const readingPrefix = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/";

function checkReadingLinks(slug: string, html: string) {
  // Keep literal matches (including SVG xlink:href) alongside parsed attributes.
  const hrefs = new Set(Array.from(html.matchAll(/href="([^"]+)"/g), match => match[1]));
  for (const { attrs } of elements(parsePage(slug, html))) {
    if (attrs.href) hrefs.add(attrs.href);
  }
  for (const href of hrefs) {
    if (!href.startsWith(readingPrefix)) continue;
    // A URL parser would normalize encoded parent segments across the ref.
    const path = decodeURIComponent(href.slice(readingPrefix.length).split(/[?#]/, 1)[0]);
    assert(!isAbsolute(path) && !path.split(/[\\/]/).includes(".."), `${slug}: not a repository path: ${href}`);
    const target = realpathSync(join(repo, path));
    assert(target.startsWith(repo + sep) && statSync(target).isFile(), `${slug}: ${path}`);
  }
}

test("repository links must name files on main in both literal and parsed hrefs", () => {
  const check = (tag: string) => checkReadingLinks("fixture", `<!doctype html><html>${tag}</html>`);
  check(`<a href="${readingPrefix}%52EADME.md?plain=1#intro">README</a>`);
  check(`<svg><use xlink:href="${readingPrefix}docs%2Fbuild-version-spec.md#overview"/></svg>`);
  assert.throws(() => check(`<a href="${readingPrefix}%2e%2e/oops/README.md">wrong ref</a>`), /not a repository path/);
  assert.throws(() => check(`<svg><use xlink:href="${readingPrefix}missing-reader.md"/></svg>`), /missing-reader\.md/);
  assert.throws(() => check(`<link rel='help' href='${readingPrefix}missing-help.md'>`), /missing-help\.md/);
});

function checkPages(root: string) {
  const guides = new Map(referenceGuides().map(({ slug, article }) => [slug, article]));
  for (const slug of [...apps.map(([slug]) => slug), ...guides.keys()]) {
    const html = read(root, `${slug}.html`);
    checkReadingLinks(slug, html);
    if (guides.has(slug)) {
      assert(html.includes(`<article>${guides.get(slug)}</article>`), slug);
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
  const home = read(root, "index.html");
  assert.match(home, /id="hero-video"/);
  for (const html of [sim, home]) {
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
