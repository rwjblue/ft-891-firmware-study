import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { temporaryRoot } from "./website-fixtures.ts";
import { copyStudySite, driftCases, lexicalErrors, mutate } from "./site-contract-fixtures.ts";
import { checkSite, checkWriter, web } from "../tools/site-contract.ts";
import { parsePage, semantics } from "../tools/site-html.ts";

const cli = join(import.meta.dirname, "../tools/site-contract.ts");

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

test("each page has one icon and unique, unambiguous social metadata", () => {
  // A lookup by name alone would hide an earlier, conflicting card or icon.
  const site = "https://ft891.n1rwj.com/";
  const checkRoot = join(import.meta.dirname, "../site/.check");
  const dynamicImageUrl = (relPath: string) => {
    const hash8 = createHash("sha256").update(readFileSync(join(checkRoot, relPath))).digest("hex").slice(0, 8);
    return `${site}${relPath}?v=${hash8}`;
  };
  const expectedImages: Record<string, string> = {
    index: `${site}og-card.png`,
    features: dynamicImageUrl("og/features.png"),
    manual: dynamicImageUrl("og/manual.png"),
    simulator: `${site}og-simulator.png`,
    flash: `${site}og-flash.png`,
    decoder: `${site}og-decoder.png`,
    presets: `${site}og-presets.png`,
    changelog: dynamicImageUrl("og/changelog.png"),
    sdk: `${site}og-sdk.png`,
    faq: `${site}og-faq.png`,
    recovery: `${site}og-recovery.png`,
    "how-the-radio-works": `${site}og-how-the-radio-works.png`,
    "how-we-studied-it": `${site}og-how-we-studied-it.png`,
  };
  const seenImages = new Set<string>();
  for (const [page, expectedImage] of Object.entries(expectedImages)) {
    const html = readFileSync(join(checkRoot, `${page}.html`), "utf8");
    const head = parsePage(page, html).children.find(el => el.tag === "head");
    assert(head);
    for (const [tag, key, name, attr, value] of [
      ["link", "rel", "icon", "href", "./favicon.svg"],
      ["meta", "property", "og:url", "content", page === "index" ? site : `${site}${page}.html`],
      ["meta", "property", "og:image", "content", expectedImage],
      ["meta", "name", "twitter:card", "content", "summary_large_image"],
      ["meta", "name", "twitter:image", "content", expectedImage],
    ] as const) {
      assert.deepEqual(
        head.children.filter(el => el.tag === tag && el.attrs[key] === name).map(el => el.attrs[attr]),
        [value], `${page}: ${name}`,
      );
    }
    seenImages.add(expectedImage);
  }
  assert.equal(seenImages.size, 13);

  for (const [relHtml, canonical, ogRel] of [
    ["features/spectral-dnr/index.html", `${site}features/spectral-dnr/`, "og/mods/spectral-dnr.png"],
    ["changelog/dist-30/index.html", `${site}changelog/dist-30/`, "og/changelog/dist-30.png"],
  ] as const) {
    const html = readFileSync(join(checkRoot, relHtml), "utf8");
    const doc = parsePage(relHtml, html);
    const head = doc.children.find(el => el.tag === "head");
    const body = doc.children.find(el => el.tag === "body");
    assert(head && body);
    const expectedImage = dynamicImageUrl(ogRel);
    for (const [tag, key, name, attr, value] of [
      ["link", "rel", "icon", "href", "../../favicon.svg"],
      ["link", "rel", "canonical", "href", canonical],
      ["meta", "property", "og:url", "content", canonical],
      ["meta", "property", "og:image", "content", expectedImage],
      ["meta", "name", "twitter:card", "content", "summary_large_image"],
      ["meta", "name", "twitter:image", "content", expectedImage],
    ] as const) {
      assert.deepEqual(
        head.children.filter(el => el.tag === tag && el.attrs[key] === name).map(el => el.attrs[attr]),
        [value], `${relHtml}: ${name}`,
      );
    }
    if (relHtml.startsWith("features/")) {
      assert.equal(body.attrs["data-initial-mod"], "spectral-dnr");
    }
  }
});

test("mods.html emits a canonical, query- and hash-preserving redirect to features.html", () => {
  const html = readFileSync(join(import.meta.dirname, "../site/.check/mods.html"), "utf8");
  const doc = parsePage("mods.html", html);
  const head = doc.children.find(el => el.tag === "head");
  const body = doc.children.find(el => el.tag === "body");
  assert(head && body);
  assert.deepEqual(
    head.children.filter(el => el.tag === "link" && el.attrs.rel === "canonical").map(el => el.attrs.href),
    ["https://ft891.n1rwj.com/features.html"],
  );
  assert(html.includes('http-equiv="refresh" content="0;url=./features.html"'));
  assert(html.includes('window.location.replace("./features.html" + window.location.search + window.location.hash)'));
  assert(html.includes('<noscript>') && html.includes('href="./features.html"'));
});

test("the browser and published v1 schema agree with the shared preset vectors", async () => {
  const { parsePreset, VersionError } = await import(new URL("../site/.check/preset_json.js", import.meta.url).href);
  const path = "schemas/ft-891-preset-v1.json";
  const schema = JSON.parse(readFileSync(join(import.meta.dirname, "../site/.check", path), "utf8"));
  assert.equal(schema.$id, `https://ft891.n1rwj.com/${path}`);
  const validate = new Ajv2020({ strict: true }).compile<Record<string, unknown>>(schema);
  const fixtures = join(import.meta.dirname, "../data/configuration/v1");
  const sample = JSON.parse(readFileSync(join(fixtures, "cw-power.json"), "utf8"));
  const { bindings, presets, blocked } = JSON.parse(readFileSync(join(fixtures, "vectors.json"), "utf8"));
  for (const [expected, input] of presets) {
    const bytes = Buffer.from(input);
    if (expected === "VERSION") {
      assert.throws(() => parsePreset(bytes), VersionError, input);
    } else if (expected === "FORMAT") {
      assert.throws(
        () => assert(validate(parsePreset(bytes))),
        (err: unknown) => !(err instanceof VersionError) &&
          (err instanceof SyntaxError || err instanceof assert.AssertionError),
        input,
      );
    } else {
      assert.equal(expected, "OK");
      assert(validate(parsePreset(bytes)), input);
    }
  }
  // Eligibility depends on the radio, not the document structure.
  assert(validate({ ...sample, configuration: blocked.configuration }));
  const padded = Buffer.from(JSON.stringify(sample).padStart(16384));
  assert(validate(parsePreset(padded)));
  assert.throws(
    () => parsePreset(Buffer.concat([padded, Buffer.from(" ")])),
    (err: unknown) => err instanceof RangeError && !(err instanceof VersionError),
  );
  assert.throws(() => parsePreset(Buffer.from([0xff])), TypeError);
  assert(validate(sample));
  assert(validate({ ...sample, $schema: schema.$id }));
  for (const [bank, slot, type, id] of bindings) {
    assert(validate({ ...sample, configuration: { [bank]: { [slot]: { type, id } } } }));
  }
  const action = { type: "function", id: "WIDTH" };
  for (const invalid of [
    { protocolVersion: 2 }, { radio: "wrong" }, { extra: true }, { $schema: "other" },
    { configuration: {} }, { configuration: { plain: {} } }, { configuration: { favorites: { A: null } } },
    { configuration: { plain: { D: action } } }, { configuration: { plain: { A: { ...action, type: "menu" } } } },
    { configuration: { pages: { P1A: action }, modes: { CWA: action } } },
  ]) assert(!validate({ ...sample, ...invalid }), JSON.stringify(invalid));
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

test("check a prepared offline site without touching the served HTML, index or writer", async t => {
  const root = copyStudySite(t);
  // Check the CLI's list against the actual copied files, not its own allowlist.
  const copied = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && !file.name.endsWith(".html") && !file.name.endsWith(".xml") && file.name !== "changelog_index.json")
    .map(file => relative(root, join(file.parentPath, file.name)));
  // The Python authoring test ties these source files to the evaluated bundle IDs.
  const patches = readdirSync(join(web, "patches")).filter(name => name.endsWith(".patch.json"))
    .map(name => `patches/${name}`);
  const spectralDnrAudio = [
    "audio/spectral-dnr/shannon-volmet-8957khz/off.mp3",
    ...Array.from({ length: 15 }, (_, i) => `audio/spectral-dnr/shannon-volmet-8957khz/stock-${String(i + 1).padStart(2, "0")}.mp3`),
    ...Array.from({ length: 15 }, (_, i) => `audio/spectral-dnr/shannon-volmet-8957khz/spectral-${String(i + 1).padStart(2, "0")}.mp3`),
  ];
  const copiedStatic = copied.filter(name => !name.startsWith("og/")).sort();
  const copiedDynamicOg = copied.filter(name => name.startsWith("og/")).sort();
  const expectedAssets = [
    "app.js", ...spectralDnrAudio, "build_code_v2.js", "build_id.js", "build_wasm.sh", "c674x_wasm_jit.js", "catalog.js", "changelog.js", "controls_meta.js", "cw_input.js", "decoder.js", "decoder_changes.js", "distribution_recipe.js", "dvs-ch1.mp3", "dvs-ch2.mp3", "dvs_audio.js",
    "demo-walkthrough-poster.jpg", "demo-walkthrough.mp4", "demo-walkthrough.webm", "favicon.svg", "firmware_distribution.js", "flash_ui.js",
    "fram_backup.js", "fram_restore.js", "ft891sim.wasm", "fw_cache.js", "home.js", "kiwisdr_client.js", "manual.css", "manual.js", "manual_chapters.js", "manual_cockpit.js", "manual_controls.js", "manual_pdf.js", "manual_playbooks.js", "menu_bus_data.js", "mod_audio_demo.js", "mod_guides_data.js", "mod_previews.js", "mods.js", "og-card.png",
    "og-decoder.png", "og-faq.png", "og-flash.png", "og-how-the-radio-works.png", "og-how-we-studied-it.png",
    "og-presets.png", "og-recovery.png", "og-sdk.png", "og-simulator.png",
    "preset_backup.js", "preset_cat.js", "preset_data.js", "preset_file.js", "preset_profiles.js", "preset_radio.js", "preset_menu_registry.js", "preset_menu_values.js", "preset_model.js", "preset_grid.js", "preset_panel.js", "preset_search.js", "presets.css", "presets.js",
    "patch_evidence.js", "patcher.js", ...patches, "radio_lock.js", "preset_json.js", "schemas/ft-891-preset-v1.json", "schemas/ft-891-preset-v2.json", "selection_links.js", "settings_setup_ui.js", "sfl_zip.js", "sha256.js", "sim_helpers.js", "sim_runtime_helpers.js", "sim_worker.js",
    "site_theme.js", "style.css", "supersession.js", "swr-sweep.svg", "test_wasm.mjs", "tokens.css", "upgrade_rules.js", "version_report.js", "walkthrough.js",
  ].sort();
  assert.deepEqual(copiedStatic, expectedAssets);
  assert.ok(copiedDynamicOg.includes("og/features.png"));
  assert.ok(copiedDynamicOg.includes("og/changelog.png"));
  assert.ok(copiedDynamicOg.includes("og/manual.png"));
  assert.ok(copiedDynamicOg.includes("og/mods/spectral-dnr.png"));
  assert.ok(copiedDynamicOg.includes("og/changelog/dist-30.png"));
  const source = (name: string) => name.startsWith("og/")
    ? join(root, name)
    : ["build_wasm.sh"].includes(name)
      ? join(import.meta.dirname, "../sim/wasm", name)
      : join(web, name);
  const lines = copied.sort().map(name => {
    const digest = createHash("sha256").update(readFileSync(source(name))).digest("hex");
    return `${digest}  ${name}\n`;
  });
  const run = (...options: string[]) => execFileSync(process.execPath, [cli, "--root", root, ...options], { encoding: "utf8" });
  assert.equal(run(), `${copied.length} verified assets, dynamic routes, and generated metadata passed\n`);
  const manifest = run("--manifest");
  assert.equal(manifest, lines.join(""));

  const cliChecked = new Set([driftCases[0], lexicalErrors[0]]);
  for (const fixture of [...driftCases, ...lexicalErrors]) {
    const [file, original, , reason] = fixture;
    await t.test(`${file}: ${original} → ${reason.source}`, t => {
      mutate(t, root, fixture);
      assert.throws(() => checkSite(root), reason);
      if (cliChecked.has(fixture)) {
        const result = spawnSync(process.execPath, [cli, "--root", root, "--manifest"], { encoding: "utf8" });
        assert.equal(result.status, 2, result.error?.message ?? result.stderr);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, reason);
      }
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
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /missing .*vendor\/891flash\/meta.json/);
  });

  await t.test("reject a known writer cache path in offline output", t => {
    const writer = join(root, "vendor/891flash");
    mkdirSync(writer, { recursive: true });
    t.after(() => rmSync(writer, { recursive: true }));
    writeFileSync(join(writer, "meta.json"), "{}");
    assert.throws(() => checkSite(root), /extra .*meta.json/);
  });

  await t.test("verifyUpstreamFlashPinMatchesCatalog checks cross-repo data/891flash.toml agreement", async () => {
    const { verifyUpstreamFlashPinMatchesCatalog } = await import("../tools/build-changelog-index.ts");
    const { FLASH_891_PATCHES_REF, PATCH_BY_ID } = await import("../site/web/catalog.js");
    const catalogPath = join(root, "catalog.js");
    const legacyRev = "967e252d96a0a0040f6e74b0156662c04ce94417";
    const patchesRef = FLASH_891_PATCHES_REF;
    const legacyToml = `revision = "${patchesRef}"\n[recommended_sha256]\nft891_voltmeter = "${PATCH_BY_ID.voltmeter.source.sha256}"\n`;
    verifyUpstreamFlashPinMatchesCatalog(legacyToml, "legacy-pin", catalogPath, { bundleRevision: legacyRev });
    assert.throws(
      () => verifyUpstreamFlashPinMatchesCatalog(legacyToml.replace(patchesRef, "0".repeat(40)), "legacy-pin", catalogPath, { bundleRevision: legacyRev }),
      /FLASH_891_PATCHES_REF/,
    );
    assert.throws(
      () => verifyUpstreamFlashPinMatchesCatalog(legacyToml, "legacy-pin", catalogPath, { bundleRevision: "1".repeat(40) }),
      /legacy \[recommended_sha256\] schema is not supported/,
    );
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
    for (const name of ["build_wasm.sh", "test_wasm.mjs"]) {
      const path = join(root, name);
      rmSync(path);
      assert.throws(() => checkSite(root), /missing/);
      copyFileSync(source(name), path);
    }
    for (const name of ["ft891sim.wasm", "demo-walkthrough.webm", "patches/profiles.patch.json"]) {
      const path = join(root, name);
      writeFileSync(path, "changed");
      assert.throws(() => checkSite(root), /SHA-256/);
      copyFileSync(join(web, name), path);
    }
  });

  await t.test("enforce Cloudflare Web Analytics beacon only when configured and reject raw mailto", t => {
    const token = "73c2d79fa2114ea3b06ee88ecd40a86f";
    const beacon = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token":"${token}"}'></script>`;
    const pages = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(file => file.isFile() && file.name.endsWith(".html"))
      .map(file => relative(root, join(file.parentPath, file.name)))
      .filter(name => name !== "mods.html");
    const originals = new Map(pages.map(name => [name, readFileSync(join(root, name), "utf8")]));
    t.after(() => {
      for (const [name, html] of originals) writeFileSync(join(root, name), html);
    });
    assert.throws(() => checkSite(root, undefined, token), /Cloudflare Web Analytics beacon/);
    for (const name of pages) {
      writeFileSync(join(root, name), originals.get(name)!.replace("</head>", `${beacon}</head>`));
    }
    checkSite(root, undefined, token);
    assert.throws(() => checkSite(root, undefined, ""), /script order|guide script/);
    assert.throws(() => checkSite(root, undefined, "0".repeat(32)), /unexpected Cloudflare Web Analytics beacon/);
    for (const [name, html] of originals) writeFileSync(join(root, name), html);
    writeFileSync(join(root, "index.html"), originals.get("index.html")!.replace("</body>", '<a href="mailto:test@example.com">x</a></body>'));
    assert.throws(() => checkSite(root), /raw mailto link/);
  });
});
