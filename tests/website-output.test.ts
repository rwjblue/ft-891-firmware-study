import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { cpSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { test } from "node:test";
import { parse } from "@ltd/j-toml";
import { history, indexBytes } from "./changelog-reference.ts";
import { PATCH_CATALOG } from "../site/web/catalog.js";
import { buildPublicChangelogDataset } from "../tools/public-changelog.ts";
import { checkSite } from "../tools/site-contract.ts";
import { elements, parsePage, text, type SiteElement } from "../tools/site-html.ts";
import { apps, referenceGuides, referenceScripts } from "./site-input-reference.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");
const study = join(repo, "site/.check");
const published = join(repo, "site/dist");
const source = join(repo, "site/web");
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const sha256 = (path: string) => hash("sha256", readFileSync(join(source, path)));
const commit = (cwd: string) => execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();

const patches = [
  "atas-tune", "badge-bus", "band-badge", "band-filters", "band-key", "build-version", "cat-atas-tune", "cat-dvs-upload", "cat-queue-sync", "cessb", "clar-xit", "ctcss-lpf-sync", "cw-decode", "cw-wpm-badge", "data-wide-default", "display-bus", "dsp-idle", "dual-tx-meter", "dynamic-power", "eco-dim", "fm-smeter", "function-pages",
  "idle-sleep", "key-bus", "lifecycle-bus", "menu-bus", "menu-favorites", "meter-avg", "mode-select", "panel-relay", "profiles", "quick-tune", "rx-eq", "s-meter-hold", "scope-auto-level", "scope-band-switch", "scratch-bus", "shift-multi", "smart-cw-bkin", "smart-quick-dial", "softkey-pages", "sotamat", "spectral-dnr",
  "swr-hold", "swr-meter", "swr-replay", "swr-sweep", "swr-tone", "true-ipo", "tx-bus", "us-60m-vfo", "vfo-accel", "vfo-dial-steps", "voice-memory-repeat", "wspr-beacon",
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
  // Verify rebased depth-2 importmap on per-mod pages and script-light changelog permalinks.
  const modHtml = read(root, "features/spectral-dnr/index.html");
  const modScripts = elements(parsePage("features/spectral-dnr/index.html", modHtml), "script");
  const rebase = (p: string) => (p.startsWith("./") ? `../../${p.slice(2)}` : p);
  const expectedModSrc = rebase(expected.features.src);
  const expectedModImports = Object.entries(expected.features.imports).map(([k, v]) => [rebase(k), rebase(v)]);
  assert.deepEqual(modScripts.map(s => s.attrs), [
    { src: "../../site_theme.js" }, { type: "importmap" }, { type: "module", src: expectedModSrc },
  ]);
  assert.deepEqual(Object.entries(JSON.parse(modScripts[1]!.text).imports), expectedModImports);

  const clHtml = read(root, "changelog/dist-30/index.html");
  const clScripts = elements(parsePage("changelog/dist-30/index.html", clHtml), "script");
  assert.deepEqual(clScripts.map(s => s.attrs), [{ src: "../../site_theme.js" }]);
}

const readingPrefix = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/";

function checkPageLinks(slug: string, html: string) {
  const doc = parsePage(slug, html);
  // Keep literal matches (including SVG xlink:href) alongside parsed attributes.
  const hrefs = new Set(Array.from(html.matchAll(/href="([^"]+)"/g), match => match[1]));
  for (const { attrs } of elements(doc)) {
    if (attrs.href) hrefs.add(attrs.href);
    for (const name of ["href", "src", "poster"]) {
      const value = attrs[name];
      if (!value) continue;
      // URL would turn a leading slash-backslash into an external authority.
      const path = value.split(/[?#]/, 1)[0];
      const host = /^(?:[a-z][a-z\d+.-]*:)?\/\/([^/]+)/i.exec(path)?.[1];
      if (!host || host === "ft891.n1rwj.com") {
        assert(!path.includes("\\"), `${slug}: invalid local ${name}: ${value}`);
      }
    }
  }
  for (const href of hrefs) {
    if (!href.startsWith(readingPrefix)) continue;
    // A URL parser would normalize encoded parent segments across the ref.
    const path = decodeURIComponent(href.slice(readingPrefix.length).split(/[?#]/, 1)[0]);
    assert(!isAbsolute(path) && !path.split(/[\\/]/).includes(".."), `${slug}: not a repository path: ${href}`);
    const target = realpathSync(join(repo, path));
    assert(target.startsWith(repo + sep) && statSync(target).isFile(), `${slug}: ${path}`);
  }
  return doc;
}

test("local href, src and poster paths cannot become external during URL parsing", () => {
  for (const name of ["href", "src", "poster"]) {
    const check = (value: string) => checkPageLinks("fixture", `<!doctype html><a ${name}="${value}"></a>`);
    for (const url of ["./features.html", "/features.html?view=all", "https://example.org/", "//example.org/", "#ecosystem"]) check(url);
    for (const path of ["/\\example.org/features.html", "&#92;\\example.org/features.html", "./bad\\path"]) {
      assert.throws(() => check(path), new RegExp(`invalid local ${name}`));
    }
  }
});

test("repository links must name files on main in both literal and parsed hrefs", () => {
  const check = (tag: string) => checkPageLinks("fixture", `<!doctype html><html>${tag}</html>`);
  check(`<a href="${readingPrefix}%52EADME.md?plain=1#intro">README</a>`);
  check(`<svg><use xlink:href="${readingPrefix}docs%2Fbuild-version-spec.md#overview"/></svg>`);
  assert.throws(() => check(`<a href="${readingPrefix}%2e%2e/oops/README.md">wrong ref</a>`), /not a repository path/);
  assert.throws(() => check(`<svg><use xlink:href="${readingPrefix}missing-reader.md"/></svg>`), /missing-reader\.md/);
  assert.throws(() => check(`<link rel='help' href='${readingPrefix}missing-help.md'>`), /missing-help\.md/);
});

const guideLinks = ["./faq.html", "./how-the-radio-works.html", "./how-we-studied-it.html", "./recovery.html"];
const riskNotice = "Flashing firmware carries risk; keep verified radio backups and unmodified stock firmware on hand.";

test("the six app footers group feedback, mod ideas and coffee without changing guide footers", () => {
  const coffee = "https://buymeacoffee.com/n1rwj";
  const topics = (node: SiteElement) => elements(node, "button")
    .filter(el => "data-feedback-email" in el.attrs).map(el => el.attrs["data-feedback-topic"]);
  for (const slug of [...apps.map(([name]) => name), "sdk", ...referenceGuides().map(({ slug }) => slug)]) {
    const doc = parsePage(slug, read(study, `${slug}.html`));
    const guide = guideLinks.includes(`./${slug}.html`);
    const support = elements(doc, "a").filter(a => a.attrs.href === coffee);
    assert.equal(support.length, guide ? 0 : 1, slug);
    const help = elements(doc).find(el => el.attrs.id === "help");
    if (guide) {
      assert(!help, slug);
      continue;
    }
    assert(help && elements(doc, "footer").some(footer => elements(footer).includes(help)), slug);
    assert.equal(text(elements(help, "h2")[0]), "How can I help?");
    assert.deepEqual(elements(help, "a").map(a => a.attrs.href), [
      "https://github.com/rwjblue/ft-891-firmware-study/issues/new",
      "https://github.com/rwjblue/ft-891-patches/issues/new?template=patch-idea.md",
      coffee,
    ], slug);
    assert.deepEqual(topics(help), [slug === "flash" ? "build-report" : "general", "mod-idea"], slug);
    if (slug === "index" || slug === "features") assert.deepEqual(topics(doc), topics(help), `no duplicate ${slug} prompts`);
  }
});

function checkStructure(slug: string, doc: SiteElement) {
  const body = doc.children.find(el => el.tag === "body");
  assert(body, slug);
  if (slug === "flash") {
    const footer = body.children.find(el => el.tag === "footer");
    assert(footer && text(footer).includes(riskNotice), "Flash risk notice in page footer");
  }
  if (!guideLinks.includes(`./${slug}.html`)) return;
  const main = body.children.find(el => el.tag === "main" && el.attrs.class === "guide container");
  assert(main, `${slug}: guide container`);
  const navs = main.children.filter(el => el.tag === "nav" && el.attrs["aria-label"] === "Guides");
  const links = navs.flatMap(nav => nav.children.filter(el => el.tag === "a").map(el => el.attrs.href));
  assert.deepEqual(links.sort(), guideLinks, `${slug}: direct guide links`);
  const url = `${readingPrefix}docs/${slug}.md`;
  assert(main.children.some(el => el.tag === "footer" && el.children.some(a => a.tag === "a" && a.attrs.href === url)),
    `${slug}: direct guide source`);
}

test("guide links are direct children and the risk notice is in the page footer", () => {
  const check = (slug: string, body: string) => checkStructure(slug,
    parsePage(slug, `<!doctype html><html><body>${body}</body></html>`));
  const links = guideLinks.map(href => `<a href="${href}">Guide</a>`);
  const nav = (body: string) => `<nav aria-label="Guides">${body}</nav>`;
  const source = `<a href="${readingPrefix}docs/recovery.md">Source</a>`;
  const guide = (navigation: string, anchor = source) => check("recovery",
    `<main class="guide container">${navigation}<footer>${anchor}</footer></main>`);
  const valid = nav(links.toReversed().join(""));
  guide(valid);
  for (const invalid of [valid + nav('<a href="./index.html">Home</a>'), nav(links.slice(1).join("")),
    nav(`<span>${links.join("")}</span>`), valid.replace("./recovery.html", "./index.html")]) {
    assert.throws(() => guide(invalid), /direct guide links/);
  }
  assert.throws(() => guide(valid, `<span>${source}</span>`), /direct guide source/);
  check("flash", `<footer>${riskNotice}</footer>`);
  assert.throws(() => check("flash", `<main><footer>${riskNotice}</footer></main><footer></footer>`), /page footer/);
});

function checkPages(root: string) {
  const guides = new Map(referenceGuides().map(({ slug, article }) => [slug, article]));
  for (const slug of [...apps.map(([slug]) => slug), "sdk", ...guides.keys()]) {
    const html = read(root, `${slug}.html`);
    const doc = checkPageLinks(slug, html);
    checkStructure(slug, doc);
    if (guides.has(slug)) {
      assert(html.includes(`<article>${guides.get(slug)}</article>`), slug);
      assert.match(html, /<h1 /);
      assert.deepEqual(html.match(/<script[^>]*>/g), ['<script src="./site_theme.js">']);
      assert.doesNotMatch(html, /href="(?:\.\.?\/)?[^":]+\.md(?:#|")/);
    }
  }
  for (const rel of ["features/spectral-dnr/index.html", "changelog/dist-30/index.html"]) {
    checkPageLinks(rel, read(root, rel));
  }
  const flash = read(root, "flash.html");
  assert.match(flash, /id="setup-cat"[\s\S]*id="board-setup"/);
  assert.match(flash, /id="btn-panel-map"/);
  assert.match(flash, /Franco Venturi/);
  assert.match(flash, /\.\/recovery\.html#if-programming-fails/);
  assert.match(
    flash,
    /id="fw-card"[\s\S]*id="link-yaesu-firmware"[\s\S]*href="https:\/\/www\.yaesu\.com\/product-detail\.aspx\?Model=FT-891&(?:amp;)?CatName=HF%20Transceivers%2FAmplifiers"[\s\S]*target="_blank"[\s\S]*rel="noopener"[\s\S]*id="fw-dropzone"/,
  );
  assert.match(
    flash,
    /id="connect-card"[\s\S]*id="verify-setup-card"[^>]*class="panel flash-section flash-verify-card"[\s\S]*id="verify-setup-heading">4\. Verify &amp; finish setup<\/h2>[\s\S]*id="result-upgrade-panel"[^>]*class="flash-upgrade-panel"[\s\S]*id="btn-upgrade-check"/,
  );
  assert.match(
    flash,
    /id="verify-setup-checklist"[\s\S]*18-01 MAIN[\s\S]*18-02 DSP[\s\S]*18-03 LCD[\s\S]*V02-05[\s\S]*V01-01/,
  );
  assert.match(
    read(root, "decoder.html"),
    /18-02 DSP<\/code> and <code>18-03 LCD<\/code> \(PANEL\) keep showing stock base versions/,
  );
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
  const { entries, latestDate, repoVersions } = history(repo, notes);
  const bytes = readFileSync(join(root, "changelog_index.json"));
  assert.deepEqual(bytes, indexBytes(entries, latestDate, repoVersions, notes !== undefined));
  const index = JSON.parse(bytes.toString());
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
  const pin = parse[1.0](read(repo, "data/patches-web.toml"));
  const listing = patches.map(id => {
    const path = `patches/${id}.patch.json`;
    return `${sha256(path)}  ${path}\n`;
  });
  assert.match(String(pin.revision), /^[a-f0-9]{40}$/);
  assert.equal(pin.bundle_sha256, hash("sha256", listing.join("")));
  if (notes !== undefined) assert.equal(commit(notes), pin.revision);
  checkRegions(patches.map(id => {
    const path = `patches/${id}.patch.json`;
    const patch = JSON.parse(read(root, path));
    assert.equal(patch.id, id);
    assert.deepEqual(index.bundledPatches[id], { version: patch.version, sha256: sha256(path) });
    return patch;
  }));
}

const BASE_STATIC_ASSETS = 116; // non-patch static assets (3 dynamic OG cards moved to build-time og/); published builds add 4 pinned vendor/891flash files

function testOutput(root: string, notes?: string) {
  test(`${root}: routes, feeds, dynamic OG cards and exact asset inventory`, () => {
    const manifest = checkSite(root, notes);
    const sources: [string, string][] = [["ft-891-firmware-study", repo]];
    if (notes !== undefined) sources.push(["ft-891-patches", notes]);
    const changelogEntries = buildPublicChangelogDataset(sources, {
      requirePublishedPatchNotes: notes !== undefined,
    }).entries.length;
    const dynamicOgCount = 3 + PATCH_CATALOG.length + changelogEntries;
    assert.equal(manifest.size, BASE_STATIC_ASSETS + patches.length + dynamicOgCount + (notes === undefined ? 0 : 4));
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
