// Check a prepared document root without starting a server or fetching assets.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as equal, parseArgs } from "node:util";
import { renderPresetData } from "../site/preset-data.ts";
import { PATCH_CATALOG } from "../site/web/catalog.js";
import {
  buildChangelogIndex,
  publishedNotes,
  publishedRevision,
  verifyUpstreamFlashPinMatchesCatalog,
} from "./build-changelog-index.ts";
import { parseToml } from "./toml.ts";
import { loadModGuides, renderModGuidesModule } from "./build-mod-guides.ts";
import { guides, renderArticle } from "./build-web-guides.ts";
import { loadManifest } from "./fetch-web-flasher.ts";
import { renderFirmwareDistributionModule } from "./firmware-distribution.ts";
import { renderMenuBusDataModule } from "./menu-bus-items.ts";
import { OG_HEIGHT, OG_WIDTH, readPngDimensions } from "./og-cards.ts";
import { buildPublicChangelogDataset, renderAtomFeed } from "./public-changelog.ts";
import { elements, parsePage, semantics, text, words, type SiteElement } from "./site-html.ts";
import { moduleScripts } from "./sync-web-modules.ts";

const repo = resolve(import.meta.dirname, "..");
export const web = join(repo, "site/web");
const wasmSources = new Set(["build_wasm.sh"]);

// Keep the bridge sources at their original public URLs.
export function assetRoot(name: string) {
  return wasmSources.has(name) ? join(repo, "sim/wasm") : web;
}

const site = new URL("https://ft891.n1rwj.com/");
const entries = new Map([
  ["index.html", "home"], ["features.html", "mods"], ["manual.html", "manual"], ["simulator.html", "app"],
  ["flash.html", "flash_ui"], ["decoder.html", "decoder"], ["presets.html", "presets"], ["changelog.html", "changelog"],
]);
const guideRoutes = new Set(["faq.html", "recovery.html", "how-the-radio-works.html", "how-we-studied-it.html"]);
const staticRoutes = new Set(["sdk.html"]);
export const redirectRoutes: ReadonlyMap<string, string> = new Map([["mods.html", "features.html"]]);
export const routes = new Set([...entries.keys(), ...guideRoutes, ...staticRoutes, ...redirectRoutes.keys()]);
export const feeds = new Set(["changelog.xml", "firmware.xml"]);
// Match sync-web-patches.ts BUNDLED_PATCH_IDS, never a glob of the candidate.
const bundledPatchIds = [
  "atas-tune", "badge-bus", "band-badge", "band-filters", "band-key", "build-version", "cat-atas-tune", "cat-dvs-upload", "cat-queue-sync", "cessb", "clar-xit", "ctcss-lpf-sync", "cw-decode", "cw-wpm-badge", "data-wide-default", "display-bus", "dsp-idle", "dual-tx-meter", "dynamic-power", "eco-dim", "fm-smeter", "function-pages",
  "idle-sleep", "key-bus", "lifecycle-bus", "menu-bus", "menu-favorites", "meter-avg", "mode-select", "panel-relay", "profiles", "quick-tune", "rx-eq", "s-meter-hold", "scope-auto-level", "scope-band-switch", "scratch-bus", "shift-multi", "smart-cw-bkin", "smart-quick-dial", "softkey-pages", "sotamat", "spectral-dnr",
  "swr-hold", "swr-meter", "swr-replay", "swr-sweep", "swr-tone", "true-ipo", "tx-bus", "us-60m-vfo", "vfo-accel", "vfo-dial-steps", "voice-memory-repeat", "wspr-beacon",
];
const staticOgImages: Readonly<Record<string, string>> = {
  "index.html": "og-card.png",
  "simulator.html": "og-simulator.png",
  "flash.html": "og-flash.png",
  "decoder.html": "og-decoder.png",
  "presets.html": "og-presets.png",
  "sdk.html": "og-sdk.png",
  "faq.html": "og-faq.png",
  "recovery.html": "og-recovery.png",
  "how-the-radio-works.html": "og-how-the-radio-works.png",
  "how-we-studied-it.html": "og-how-we-studied-it.png",
};
const dynamicTopLevelOgImages: Readonly<Record<string, string>> = {
  "features.html": "og/features.png",
  "manual.html": "og/manual.png",
  "changelog.html": "og/changelog.png",
};
const spectralDnrAudioFiles = [
  "audio/spectral-dnr/shannon-volmet-8957khz/off.mp3",
  ...Array.from({ length: 15 }, (_, i) => `audio/spectral-dnr/shannon-volmet-8957khz/stock-${String(i + 1).padStart(2, "0")}.mp3`),
  ...Array.from({ length: 15 }, (_, i) => `audio/spectral-dnr/shannon-volmet-8957khz/spectral-${String(i + 1).padStart(2, "0")}.mp3`),
];
export const assets = new Set([
  "tokens.css", "style.css", "favicon.svg", "swr-sweep.svg", ...Object.values(staticOgImages), "demo-walkthrough.mp4", "demo-walkthrough.webm",
  "demo-walkthrough-poster.jpg", "dvs-ch1.mp3", "dvs-ch2.mp3", ...spectralDnrAudioFiles, "ft891sim.wasm", "build_code_v2.js", "build_id.js", "c674x_wasm_jit.js", "catalog.js", "controls_meta.js", "cw_input.js", "dvs_audio.js",
  "decoder_changes.js", "distribution_recipe.js", "firmware_distribution.js", "fram_backup.js", "fram_restore.js", "fw_cache.js", "kiwisdr_client.js", "manual.css", "manual_chapters.js", "manual_cockpit.js", "manual_controls.js", "manual_pdf.js", "manual_playbooks.js", "menu_bus_data.js", "mod_audio_demo.js", "mod_guides_data.js", "mod_previews.js", "patch_evidence.js",
  "patcher.js", "radio_lock.js", "selection_links.js", "settings_setup_ui.js", "sfl_zip.js", "sha256.js", "sim_helpers.js", "sim_runtime_helpers.js", "sim_worker.js", "site_theme.js",
  "supersession.js", "upgrade_rules.js", "version_report.js", "walkthrough.js", "preset_json.js", "schemas/ft-891-preset-v1.json", "schemas/ft-891-preset-v2.json",
  "presets.css", "preset_backup.js", "preset_cat.js", "preset_data.js", "preset_file.js", "preset_profiles.js", "preset_radio.js", "preset_menu_registry.js", "preset_menu_values.js", "preset_model.js", "preset_grid.js", "preset_panel.js", "preset_search.js",
  ...Array.from(entries.values(), entry => `${entry}.js`),
  ...bundledPatchIds.map(id => `patches/${id}.patch.json`),
  // Compatibility paths published by Pages, not additional runtime dependencies.
  ...wasmSources, "test_wasm.mjs",
]);
const index = "changelog_index.json";
const vendor = "vendor/891flash/";
const cfBeaconSrc = "https://static.cloudflareinsights.com/beacon.min.js";
type Pin = ReturnType<typeof loadManifest>;

function readText(path: string) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

function sha256(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function inventory(root: string) {
  assert(lstatSync(root).isDirectory(), `not a site directory: ${root}`);
  const files = new Set<string>();
  function visit(prefix: string) {
    for (const item of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + item.name;
      assert(!item.isSymbolicLink(), `symlink: ${path}`);
      if (item.isDirectory()) visit(`${path}/`);
      else {
        assert(item.isFile(), `not a regular file: ${path}`);
        files.add(path);
      }
    }
  }
  visit("");
  return files;
}

export function checkWriter(root: string, pin: Pin) {
  const meta: unknown = JSON.parse(readText(join(root, vendor, "meta.json")));
  assert(equal(meta, { ...pin, unpinned: false, source: "remote" }), "writer metadata mismatch");
  const hashes = new Map<string, string>();
  for (const [name, digest] of Object.entries(pin.files_sha256)) {
    assert(sha256(join(root, vendor, name)) === digest, `writer SHA-256 mismatch: ${name}`);
    hashes.set(vendor + name, digest);
  }
  return hashes;
}

// Only these non-HTML paths may be copied into Astro's public directory.
export function assetPaths(pin?: Pin) {
  const names = [...assets, index];
  if (pin) names.push(...Object.keys(pin.files_sha256).map(name => vendor + name), vendor + "meta.json");
  return names.sort();
}

function checkAssets(root: string, pin: Pin, publishedPatches?: string) {
  const modIds = (PATCH_CATALOG as readonly { id: string }[]).map(m => m.id);
  const modRoutes = new Map(modIds.map(id => [`features/${id}/index.html`, id]));
  const baseDynamicOgPaths = [
    ...Object.values(dynamicTopLevelOgImages),
    ...modIds.map(id => `og/mods/${id}.png`),
  ];

  const paths = assetPaths(publishedPatches !== undefined ? pin : undefined);
  const baseExpected = new Set([...paths, ...routes, ...modRoutes.keys(), ...feeds, ...baseDynamicOgPaths]);
  const actual = inventory(root);
  const missingBase = [...baseExpected].filter(name => !actual.has(name)).sort();
  assert(!missingBase.length, `missing [${missingBase}], extra []`);

  const hashes = new Map<string, string>();
  for (const name of [...assets].sort()) {
    const digest = sha256(join(root, name));
    assert(digest === sha256(join(assetRoot(name), name)), `SHA-256 mismatch: ${name}`);
    hashes.set(name, digest);
  }
  assert(readFileSync(join(root, "ft891sim.wasm")).subarray(0, 4).equals(Buffer.from("\0asm")), "invalid WASM");
  assert.equal(
    readText(join(root, "mod_guides_data.js")),
    renderModGuidesModule(loadModGuides()),
    "stale or mismatched mod_guides_data.js",
  );

  assert.equal(readText(join(root, "preset_data.js")), renderPresetData(), "stale or mismatched preset_data.js");
  assert.equal(readText(join(root, "firmware_distribution.js")), renderFirmwareDistributionModule(),
    "stale or mismatched firmware_distribution.js");
  assert.equal(readText(join(root, "menu_bus_data.js")), renderMenuBusDataModule(),
    "stale or mismatched menu_bus_data.js");

  const revision = publishedRevision(undefined, root);
  const catalogText = readText(join(root, "catalog.js"));
  const flashUiText = readText(join(root, "flash_ui.js"));
  assert(catalogText.includes(`export const FLASH_891_ENGINE_REF = "${pin.ref}";`),
    "catalog.js FLASH_891_ENGINE_REF mismatch with data/891flash-web.toml");
  assert(flashUiText.includes(`PANEL_ENGINE_SHA256 = "${pin.files_sha256["flash.js"]}"`),
    "flash_ui.js PANEL_ENGINE_SHA256 mismatch with data/891flash-web.toml");
  assert(flashUiText.includes(`PANEL_TRANSPORT_SHA256 = "${pin.files_sha256["transport.js"]}"`),
    "flash_ui.js PANEL_TRANSPORT_SHA256 mismatch with data/891flash-web.toml");

  const sources: [string, string][] = [["ft-891-firmware-study", repo]];
  if (publishedPatches !== undefined) {
    sources.push(["ft-891-patches", publishedNotes(publishedPatches, revision)]);
    const upstreamPinPath = join(publishedPatches, "data/891flash.toml");
    const patchesWeb = parseToml(readText(join(repo, "data/patches-web.toml")));
    verifyUpstreamFlashPinMatchesCatalog(
      readText(upstreamPinPath),
      upstreamPinPath,
      join(root, "catalog.js"),
      {
        bundleRevision: typeof patchesWeb.bundle_revision === "string" ? patchesWeb.bundle_revision : revision,
        expectedDigest: typeof patchesWeb.upstream_patches_sha256 === "string" ? patchesWeb.upstream_patches_sha256 : undefined,
      },
    );
    for (const [name, digest] of checkWriter(root, pin)) hashes.set(name, digest);
  }
  const expectedIndex = buildChangelogIndex(sources);
  if (publishedPatches !== undefined) {
    assert(equal(new Set(Object.keys(expectedIndex.repoVersions)), new Set(expectedIndex.sources)),
      "missing source revision");
  }
  const received: Record<string, unknown> = JSON.parse(readText(join(root, index)));
  assert(received && typeof received === "object" && !Array.isArray(received), `${index}: expected an object`);
  for (const [field, value] of Object.entries(expectedIndex)) {
    assert(equal(received[field], value), `${index}: stale or missing ${field}`);
  }
  assert(equal(Object.keys(received).sort(), Object.keys(expectedIndex).sort()), `${index}: unexpected fields`);
  const publicDataset = buildPublicChangelogDataset(sources, {
    requirePublishedPatchNotes: publishedPatches !== undefined,
  });
  assert.equal(readText(join(root, "changelog.xml")), renderAtomFeed(publicDataset, "all"), "changelog.xml mismatch");
  assert.equal(readText(join(root, "firmware.xml")), renderAtomFeed(publicDataset, "firmware"), "firmware.xml mismatch");

  const changelogIds = publicDataset.entries.map(e => e.id);
  const changelogRoutes = new Map(changelogIds.map(id => [`changelog/${id}/index.html`, id]));
  const dynamicOgPaths = [
    ...baseDynamicOgPaths,
    ...changelogIds.map(id => `og/changelog/${id}.png`),
  ];
  const allRoutes = new Set([...routes, ...modRoutes.keys(), ...changelogRoutes.keys()]);
  const expected = new Set([...paths, ...allRoutes, ...feeds, ...dynamicOgPaths]);
  const missing = [...expected].filter(name => !actual.has(name)).sort();
  const extra = [...actual].filter(name => !expected.has(name)).sort();
  assert(!missing.length && !extra.length, `missing [${missing}], extra [${extra}]`);

  const ogHashes = new Map<string, string>();
  for (const name of [...dynamicOgPaths].sort()) {
    const bytes = readFileSync(join(root, name));
    assert(bytes.length > 1024, `suspiciously small OG PNG: ${name}`);
    const dims = readPngDimensions(bytes);
    assert(dims.width === OG_WIDTH && dims.height === OG_HEIGHT,
      `unexpected OG PNG dimensions for ${name}: ${dims.width}x${dims.height}`);
    const digest = createHash("sha256").update(bytes).digest("hex");
    ogHashes.set(name, digest);
    hashes.set(name, digest);
  }
  return {
    hashes,
    ogHashes,
    allRoutes,
    modRoutes,
    changelogRoutes,
    studyCommit: expectedIndex.repoVersions["ft-891-firmware-study"]?.commit ?? "",
  };
}

function checkGuide(page: string, body: SiteElement) {
  const slug = page.slice(0, -5);
  assert(Object.hasOwn(guides, slug), "unknown guide");
  const main = body.children.find(el => el.tag === "main" && el.attrs.class === "guide container");
  assert(main, "guide container");
  const nav = main.children.find(el => el.tag === "nav" && el.attrs["aria-label"] === "Guides");
  assert(nav && equal(new Set(elements(nav, "a").map(a => a.attrs.href)),
    new Set([...guideRoutes].map(name => "./" + name))), "guide links");
  const footer = main.children.find(el => el.tag === "footer");
  const url = `https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/${slug}.md`;
  assert(footer && elements(footer, "a").some(a => a.attrs.href === url), "guide source");
  const articles = main.children.filter(el => el.tag === "article");
  assert.equal(articles.length, 1, "one guide article");
  const source = readText(join(repo, `docs/${slug}.md`));
  const expected = parsePage(page, `<!doctype html><article>${renderArticle(source)}</article>`);
  assert(equal([...semantics(articles[0])], [...semantics(expected)]), "guide article mismatch");
}

function checkAttribution(page: string, doc: SiteElement, nav: SiteElement, footer: SiteElement,
  meta: Map<string | undefined, string | undefined>) {
  const owner = "https://github.com/rwjblue";
  const authorSite = "https://n1rwj.com";
  const upstream = "https://github.com/fventuri";
  const badge = elements(nav, "a").find(el => el.attrs.class === "collab-badge");
  const badges = elements(doc).filter(el => words(el.attrs.class).includes("collab-badge"));
  assert(badge && badges.length === 1 && badges[0] === badge && text(badge) === "N1RWJ"
    && badge.attrs.href === authorSite && badge.attrs.title === "Built by Robert Jackson (N1RWJ)"
    && badge.attrs.target === "_blank" && words(badge.attrs.rel).includes("noopener"), "single N1RWJ nav badge");
  const credits = [
    owner + "/ft-891-firmware-study", owner + "/ft-891-patches", upstream + "/891flash",
    upstream + "/ft891-internals", owner, upstream,
  ];
  const links = elements(footer, "a").map(a => a.attrs.href).filter(href => href && credits.includes(href));
  assert(equal(links, credits), "footer credit order");
  if (page === "index.html") {
    const byline = elements(doc, "p").find(el => el.attrs.class === "hero-byline");
    assert(byline && text(byline) === "By Robert Jackson N1RWJ"
      && byline.children.find(el => el.tag === "a")?.attrs.href === authorSite, "Overview byline");
  }
  if (page === "flash.html") {
    const tag = elements(doc, "span").find(el => el.attrs.class === "section-tag");
    assert(tag && text(tag).includes("Built on 891flash (K4VZ)")
      && tag.children.find(el => el.tag === "a")?.attrs.href === upstream + "/891flash", "Flash engine credit");
  }
  const alt = meta.get("og:image:alt");
  assert(alt && alt === meta.get("twitter:image:alt") && !alt.includes("K4VZ × N1RWJ"), "social alt text");
}

function checkShell(
  page: string,
  doc: SiteElement,
  studyCommit: string,
  options: {
    base: string;
    canonical: string;
    expectedImageUrl: string;
    fullShell: boolean;
    bodyClass?: string;
    initialMod?: string;
    isSubpage: boolean;
  },
) {
  const { base, canonical, expectedImageUrl, fullShell, bodyClass, initialMod, isSubpage } = options;
  const head = doc.children.find(el => el.tag === "head");
  const body = doc.children.find(el => el.tag === "body");
  assert(doc.attrs.lang === "en" && head && head.children.find(el => el.tag === "title")?.text, "language or title");
  const links = head.children.filter(el => el.tag === "link");
  assert(links.some(el => el.attrs.rel === "icon" && el.attrs.href === `${base}favicon.svg`), "favicon");
  for (const feedHref of [`${base}changelog.xml`, `${base}firmware.xml`]) {
    assert(
      links.some(el => el.attrs.rel === "alternate" && el.attrs.type === "application/atom+xml" && el.attrs.href === feedHref),
      `Atom feed discovery link: ${feedHref}`,
    );
  }
  const tags = head.children.filter(el => el.tag === "meta");
  assert(tags.some(el => el.attrs.name === "color-scheme" && el.attrs.content === "light dark"), "theme choices");
  assert(!elements(doc, "base").length, "relative URL base");
  assert(equal(links.filter(el => el.attrs.rel === "canonical").map(el => el.attrs.href), [canonical]), "canonical URL");
  assert(body && body.attrs.class === bodyClass, "body class");
  if (initialMod !== undefined) {
    assert.equal(body.attrs["data-initial-mod"], initialMod, "data-initial-mod attribute");
  }
  const nav = body.children.find(el => el.tag === "nav" && el.attrs["aria-label"] === "Primary");
  assert(nav && nav.children.some(el => el.tag === "div" && el.attrs.class === "nav-inner"), "theme mount");
  const active = elements(doc, "a").filter(a => a.attrs["aria-current"] === "page").map(a => a.attrs.href);
  assert(equal(active, isSubpage ? [] : [`${base}${page}`]), "active route");
  const footer = body.children.find(el => el.tag === "footer");
  for (const section of fullShell ? [nav, footer] : [nav]) {
    assert(section, "missing navigation or footer");
    const names = new Set(elements(section, "a").filter(text).map(a => a.attrs.href));
    for (const name of entries.keys()) assert(names.has(`${base}${name}`), "navigation links or names");
  }
  const meta = new Map(tags.map(({ attrs }) => [attrs.property || attrs.name, attrs.content]));
  if (studyCommit) assert.equal(meta.get("ft891-site-build"), studyCommit, "stale site build metadata");
  assert(/^[1-9]\d*$/.test(meta.get("ft891-firmware-distribution") ?? ""), "firmware distribution metadata");
  assert(
    meta.get("og:url") === canonical &&
      meta.get("twitter:card") === "summary_large_image" &&
      meta.get("og:image") === expectedImageUrl &&
      meta.get("twitter:image") === expectedImageUrl,
    "social metadata",
  );
  if (fullShell) {
    assert(footer);
    checkAttribution(page, doc, nav, footer, meta);
  } else {
    const alt = meta.get("og:image:alt");
    assert(alt && alt === meta.get("twitter:image:alt") && !alt.includes("K4VZ × N1RWJ"), "social alt text");
  }
  return { head, body, ogImage: expectedImageUrl };
}

const anchors: Record<string, string[]> = {
  "index.html": ["ecosystem", "faq"],
  "features.html": ["controls-guide"],
  "faq.html": [
    "will-flashing-wipe-my-menu-settings-or-memory-channels",
    "does-it-work-on-a-mars-modded-ft-891",
    "what-is-fram-and-can-the-sites-backup-tool-restore-it",
    "what-do-the-test-status-badges-mean",
  ],
  "recovery.html": ["before-changing-firmware", "if-programming-fails", "why-main-and-panel-differ"],
  "how-the-radio-works.html": ["three-processors-two-paths"],
};

function checkLinks(
  page: string,
  doc: SiteElement,
  pages: Map<string, SiteElement>,
  allRoutes: ReadonlySet<string>,
  ogAssets: ReadonlyMap<string, string>,
) {
  const nodes = elements(doc);
  const ids = new Set<string>();
  for (const { attrs: { id } } of nodes) {
    if (id === undefined) continue;
    assert(!ids.has(id), `duplicate IDs: ${id}`);
    ids.add(id);
  }
  for (const id of anchors[page] ?? []) assert(ids.has(id), `missing deep links: ${id}`);
  for (const { attrs } of nodes) {
    for (const attr of ["for", "aria-labelledby", "aria-controls", "aria-describedby"]) {
      for (const label of words(attrs[attr])) assert(ids.has(label), `${attr} references missing ${label}`);
    }
    for (const attr of ["href", "src", "poster"]) {
      const value = attrs[attr];
      if (value === undefined) continue;
      assert(!/^mailto:/i.test(value.trim()), `raw mailto link in HTML: ${value}`);
      const url = new URL(value, site.href + page);
      if (url.host !== site.host) continue;
      let path = url.pathname.slice(1) || "index.html";
      if (path.endsWith("/")) path += "index.html";
      assert(allRoutes.has(path) || assets.has(path) || feeds.has(path) || ogAssets.has(path), `bad local target: ${path}`);
      if (!redirectRoutes.has(page)) {
        assert(!redirectRoutes.has(path), `link to redirect route: ${path}`);
      }
      const fragment = url.hash.slice(1);
      if (!fragment || (path === "flash.html" && ["backup", "fram", "decode", "decoder"].includes(fragment))) continue;
      const target = pages.get(path);
      assert(target && elements(target).some(el => el.attrs.id === fragment), `bad anchor: ${fragment}`);
    }
  }
  return ids;
}

function checkControls(page: string, body: SiteElement, ref: string, isModSubpage = false) {
  if (page === "presets.html") {
    const byId = new Map(elements(body).map(el => [el.attrs.id, el]));
    for (const id of ["radio-connect", "radio-apply", "backup-use", "menu-preview", "menu-apply"]) {
      const button = byId.get(id);
      assert(button?.tag === "button" && "disabled" in button.attrs, `disabled ${id}`);
    }
    assert("hidden" in (byId.get("backup-review")?.attrs ?? {}), "hidden backup review");
    assert("hidden" in (byId.get("radio-connected")?.attrs ?? {}), "hidden radio controls");
    assert("hidden" in (byId.get("menu-review")?.attrs ?? {}), "hidden Menu review");
  }
  if (page === "flash.html") {
    const byId = new Map(elements(body).map(el => [el.attrs.id, el]));
    assert(byId.get("panel-verification")?.attrs["data-ref"] === ref, "engine ref");
    const action = byId.get("btn-run-flash");
    assert(action?.tag === "button" && "disabled" in action.attrs, "disabled Flash action");
    assert(elements(body, "footer").some(footer => text(footer).includes(
      "Flashing firmware carries risk; keep verified radio backups and unmodified stock firmware on hand.")), "Flash risk notice");
    for (const name of ["chk-dry-run", "chk-force-stock-reinstall", "chk-skip-cat", "chk-confirm-board-version", "chk-confirm-erase"]) {
      const box = byId.get(name);
      assert(box?.tag === "input" && box.attrs.type === "checkbox"
        && ("checked" in box.attrs) === (name === "chk-dry-run")
        && box.attrs.autocomplete === "off" && "disabled" in box.attrs, name);
    }
  }
  if (page === "features.html" || isModSubpage) {
    assert(body.children.some(el => el.tag === "div" && el.attrs.id === "mod-detail-modal"),
      "dialog must be a body child");
  }
}

function checkScripts(
  page: string,
  doc: SiteElement,
  head: SiteElement,
  root: string,
  ids: Set<string>,
  analyticsToken: string,
  options: {
    base: string;
    entry?: string;
    styleQuery?: string;
    scriptCache?: Map<string, SiteElement[]>;
    lookupCache?: Map<string, Set<string>>;
  },
) {
  const { base, entry, styleQuery = "", scriptCache, lookupCache } = options;
  const allScripts = elements(doc, "script");
  const headScripts = head.children.filter(el => el.tag === "script");
  const theme = headScripts[0];
  assert(theme && equal(theme.attrs, { src: `${base}site_theme.js` }), "blocking theme script");
  const styles = head.children.filter(el => el.tag === "link" && el.attrs.rel === "stylesheet");
  const pageCss: Record<string, string> = { "presets.html": `${base}presets.css`, "manual.html": `${base}manual.css` };
  if (pageCss[page]) assert.equal(styles.at(-1)?.attrs.href, pageCss[page]);
  const tokensHref = styles.at(pageCss[page] ? -3 : -2)?.attrs.href;
  const href = styles.at(pageCss[page] ? -2 : -1)?.attrs.href;
  assert(tokensHref === `${base}tokens.css` && href === `${base}style.css${styleQuery}`
    && head.children.indexOf(theme) < head.children.indexOf(styles[0]), "expected theme before CSS and exact stylesheet URL");
  let beacon: SiteElement | undefined;
  if (analyticsToken) {
    assert(headScripts.length === 2, "expected Cloudflare Web Analytics beacon");
    beacon = headScripts[1];
    assert(
      equal(beacon.attrs, {
        defer: "",
        src: cfBeaconSrc,
        "data-cf-beacon": JSON.stringify({ token: analyticsToken }),
      }) && head.children.indexOf(beacon) > head.children.indexOf(styles.at(-1)!),
      "unexpected Cloudflare Web Analytics beacon",
    );
  }
  const scripts = beacon ? allScripts.filter(el => el !== beacon) : allScripts;
  if (!entry) {
    assert(scripts.length === 1 && scripts[0] === theme, "guide script");
    return;
  }
  assert(equal(scripts.map(el => el.attrs.type), [undefined, "importmap", "module"]), "script order");
  assert(!elements(doc, "link").some(el => el.attrs.rel === "modulepreload"), "unexpected module preload");
  // Scan the actual candidate bytes, without executing candidate scripts.
  const cacheKey = `${base}\0${entry}`;
  let expected = scriptCache?.get(cacheKey);
  if (!expected) {
    const generated = moduleScripts(root, entry, base);
    expected = parsePage(page, `<!doctype html><html>${generated}</html>`).children;
    scriptCache?.set(cacheKey, expected);
  }
  assert(equal([...semantics(scripts[1])], [...semantics(expected[0])]), "stale import map");
  assert(equal([...semantics(scripts[2])], [...semantics(expected[1])]), "stale module entry");
  let lookups = lookupCache?.get(entry);
  if (!lookups) {
    const js = readText(join(root, `${entry}.js`));
    const lookup = /(?:\$|document\.getElementById)\(\s*["']([\p{L}\p{N}_-]+)["']\s*\)/gu;
    lookups = new Set(Array.from(js.matchAll(lookup), match => match[1]));
    lookupCache?.set(entry, lookups);
  }
  const missing = [...lookups].filter(id => !ids.has(id)).sort();
  assert(lookups.size && !missing.length, `${entry}.js: missing DOM IDs [${missing}]`);
}

function checkRedirect(page: string, doc: SiteElement, target: string) {
  const canonical = site.href + target;
  const relativeTarget = `./${target}`;
  const head = doc.children.find(el => el.tag === "head");
  const body = doc.children.find(el => el.tag === "body");
  assert(doc.attrs.lang === "en" && head && body && head.children.find(el => el.tag === "title")?.text,
    "language, head, body or title");
  assert(!elements(doc, "base").length, "relative URL base");
  const links = head.children.filter(el => el.tag === "link");
  assert(links.some(el => el.attrs.rel === "icon" && el.attrs.href === "./favicon.svg"), "favicon");
  assert(equal(links.filter(el => el.attrs.rel === "canonical").map(el => el.attrs.href), [canonical]),
    "redirect canonical URL");
  const metas = elements(head, "meta");
  assert(metas.some(el => el.attrs.name === "robots" && el.attrs.content === "noindex"), "redirect robots noindex");
  assert(
    metas.some(el => el.attrs["http-equiv"]?.toLowerCase() === "refresh" && el.attrs.content === `0;url=${relativeTarget}`),
    "redirect meta refresh",
  );
  const scripts = elements(doc, "script");
  assert.equal(scripts.length, 1, "single inline redirect script");
  assert(!scripts[0].attrs.src && !scripts[0].attrs.type, "inline redirect script");
  assert(
    scripts[0].text.includes(`window.location.replace(${JSON.stringify(relativeTarget)} + window.location.search + window.location.hash)`),
    "redirect script preserves search and hash",
  );
  const noscripts = elements(body, "noscript");
  assert(
    noscripts.some(ns => elements(ns, "a").some(a => a.attrs.href === relativeTarget && text(a))),
    "redirect noscript fallback link",
  );
}

export function checkSite(
  root = join(repo, "site/.check"),
  publishedPatches?: string,
  analyticsToken = process.env.FT891_CF_WEB_ANALYTICS_TOKEN?.trim() || "",
) {
  root = resolve(root);
  // Only the default manifest enforces the published repo, immutable ref and four-file set.
  const pin = loadManifest();
  const { hashes, ogHashes, allRoutes, modRoutes, changelogRoutes, studyCommit } =
    checkAssets(root, pin, publishedPatches);
  const pages = new Map<string, SiteElement>();
  for (const name of [...allRoutes].sort()) {
    const html = readText(join(root, name));
    assert(!/ft891@n1rwj\.com/i.test(html), `${name}: plaintext feedback email in HTML`);
    pages.set(name, parsePage(name, html));
  }
  const rootBodyClasses: Record<string, string> = {
    "features.html": "mods-page", "simulator.html": "sim-page", "flash.html": "flash-page",
  };
  const rootStyleQueries: Record<string, string> = {
    "features.html": "?ui=279", "flash.html": "?ui=279", "decoder.html": "?ui=279", "simulator.html": "?ui=279",
  };
  const seenOgImages = new Set<string>();
  const scriptCache = new Map<string, SiteElement[]>();
  const lookupCache = new Map<string, Set<string>>();
  for (const [name, doc] of pages) {
    try {
      const redirectTarget = redirectRoutes.get(name);
      if (redirectTarget) {
        checkRedirect(name, doc, redirectTarget);
        checkLinks(name, doc, pages, allRoutes, ogHashes);
        continue;
      }
      const modId = modRoutes.get(name);
      const changelogId = changelogRoutes.get(name);
      let base = "./";
      let canonical = name === "index.html" ? site.href : site.href + name;
      let expectedImageUrl = "";
      let fullShell = entries.has(name) || staticRoutes.has(name);
      let bodyClass: string | undefined = rootBodyClasses[name];
      let entry: string | undefined = entries.get(name);
      let styleQuery = rootStyleQueries[name] ?? "";
      let isSubpage = false;
      if (modId !== undefined) {
        base = "../../";
        canonical = `${site.href}features/${modId}/`;
        const ogPath = `og/mods/${modId}.png`;
        const digest = ogHashes.get(ogPath);
        assert(digest, `missing OG digest for ${ogPath}`);
        expectedImageUrl = `${site.href}${ogPath}?v=${digest.slice(0, 8)}`;
        fullShell = true;
        bodyClass = "mods-page";
        entry = "mods";
        styleQuery = "?ui=279";
        isSubpage = true;
      } else if (changelogId !== undefined) {
        base = "../../";
        canonical = `${site.href}changelog/${changelogId}/`;
        const ogPath = `og/changelog/${changelogId}.png`;
        const digest = ogHashes.get(ogPath);
        assert(digest, `missing OG digest for ${ogPath}`);
        expectedImageUrl = `${site.href}${ogPath}?v=${digest.slice(0, 8)}`;
        fullShell = true;
        isSubpage = true;
      } else if (Object.hasOwn(dynamicTopLevelOgImages, name)) {
        const ogPath = dynamicTopLevelOgImages[name]!;
        const digest = ogHashes.get(ogPath);
        assert(digest, `missing OG digest for ${ogPath}`);
        expectedImageUrl = `${site.href}${ogPath}?v=${digest.slice(0, 8)}`;
      } else {
        const staticImg = staticOgImages[name];
        assert(staticImg, `missing static OG image mapping for ${name}`);
        expectedImageUrl = `${site.href}${staticImg}`;
      }
      const { head, body, ogImage } = checkShell(name, doc, studyCommit, {
        base,
        canonical,
        expectedImageUrl,
        fullShell,
        bodyClass,
        initialMod: modId,
        isSubpage,
      });
      assert(!seenOgImages.has(ogImage), `duplicate og:image across routes: ${ogImage}`);
      seenOgImages.add(ogImage);
      const ids = checkLinks(name, doc, pages, allRoutes, ogHashes);
      checkControls(name, body, pin.ref, modId !== undefined);
      checkScripts(name, doc, head, root, ids, analyticsToken, {
        base,
        entry,
        styleQuery,
        scriptCache,
        lookupCache,
      });
      if (guideRoutes.has(name)) checkGuide(name, body);
    } catch (error) {
      throw new Error(`${name}: ${error instanceof Error ? error.message : error}`);
    }
  }
  return hashes;
}

if (import.meta.main) {
  const usage = "site-contract.ts [--root DIR] [--published-patches DIR] [--manifest]";
  try {
    const { values } = parseArgs({ options: {
      root: { type: "string" }, "published-patches": { type: "string" },
      manifest: { type: "boolean" }, help: { type: "boolean", short: "h" },
    } });
    if (values.help) {
      console.log(`Usage: ${usage}

Check a prepared site without fetching assets or executing its scripts.
  --root DIR               Site directory (default: site/.check)
  --published-patches DIR  Require the pinned writer and two-source index using this clean notes checkout
  --manifest               Print verified asset digests instead of a summary`);
    } else {
      const hashes = checkSite(values.root, values["published-patches"]);
      if (values.manifest) {
        for (const name of [...hashes.keys()].sort()) console.log(`${hashes.get(name)}  ${name}`);
      } else {
        console.log(`${hashes.size} verified assets, dynamic routes, and generated metadata passed`);
      }
    }
  } catch (error) {
    console.error(`Usage: ${usage}\nsite-contract.ts: error: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 2;
  }
}
