import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { buildChangelogIndex } from "../tools/build-changelog-index.ts";
import { checkSite } from "../tools/site-contract.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");
const root = join(repo, "site/.check");

for (const file of ["superseded.mjs", "version_report.mjs"]) {
  test(`tests/${file}`, () => {
    execFileSync(process.execPath, [`tests/${file}`], { cwd: repo });
  });
}

test("renamed mods resolve old links and notes, not immutable v2 identifiers", async t => {
  // Rename a choice in an isolated copy of the browser modules, not the published snapshots.
  const dir = temporaryRoot(t);
  const web = join(repo, "site/web");
  for (const name of readdirSync(web).filter(name => name.endsWith(".js"))) {
    let source = readFileSync(join(web, name), "utf8");
    if (name === "catalog.js") {
      source = source.replaceAll('"menu-favorites"', '"new-menu"')
        .replace('id: "new-menu",', 'id: "new-menu",\n    aliases: ["menu-favorites", "old-menu"],');
    }
    writeFileSync(join(dir, name), source);
  }
  const { catalogSelectionQuery, resolveSelectionFromQuery, PATCH_BY_ID } = await import(join(dir, "catalog.js"));
  const { parseModsPageQuery } = await import(join(dir, "mods.js"));
  const { parseFlashPageQuery } = await import(join(dir, "flash_ui.js"));
  const { computeWhatsNew, encodeBuildCode } = await import(join(dir, "build_id.js"));
  const { manifestReport, parseVersionInput, parseVersionVsReply, recipeLinks } = await import(join(dir, "version_report.js"));
  const { compareRecommended, groupUpdates } = await import(join(dir, "decoder_changes.js"));
  const { lookupFirmwareDistribution } = await import(join(dir, "firmware_distribution.js"));
  const mods = ["key-bus", "menu-favorites"];
  const current = ["key-bus", "new-menu"];
  const query = "?mods=menu-favorites,old-menu,new-menu";
  assert.equal(PATCH_BY_ID["menu-favorites"], undefined);
  assert.deepEqual([...resolveSelectionFromQuery(query).patchIds], current);
  assert.deepEqual([...parseFlashPageQuery(query).selectedIds], current);
  assert.deepEqual([...parseModsPageQuery(query).selectedIds], current);
  assert.equal(parseModsPageQuery("?mod=old-menu").modalModId, "new-menu");
  assert.equal(parseModsPageQuery("", "#mod-menu-favorites").modalModId, "new-menu");
  assert.equal(catalogSelectionQuery(mods), "mods=new-menu");

  const date = "2026-12-11";
  const { code, modIds } = encodeBuildCode({ date, modIds: [...mods, "new-menu"] });
  assert.deepEqual(modIds, current);
  assert.deepEqual(parseVersionVsReply(`VS${date},0000000,${code},key-bus,menu-favorites;`).modIds, current);
  const legacy = manifestReport({ schemaVersion: 1, mods, buildCode: code });
  assert.deepEqual(legacy.selection, current);
  assert.equal(legacy.manifestMods[1].id, "menu-favorites");
  const past = { mods: ["menu-favorites"], date: "2026-12-12" };
  const later = { mods: ["new-menu"], distributionRevision: 2 };
  const changelogIndex = { entries: [past, later] };
  const updates = computeWhatsNew({ decoded: legacy.decoded, changelogIndex });
  assert.deepEqual(updates.updatesAfterDate, [past]);
  assert.equal(groupUpdates(updates.installedMods, [past]).groups[0].title, "Menu Favorites");

  const { snapshotSha256 } = lookupFirmwareDistribution(1);
  const receipt = { schemaVersion: 1, mods, buildCode: "000GG0008V", buildDate: date,
    distribution: { revision: 1, snapshotSha256 }, customPatchesIncluded: false };
  const historical = manifestReport(receipt);
  const report = computeWhatsNew({ decoded: historical.decoded, changelogIndex });
  assert.deepEqual(report.updatesAfterRevision, [later]);
  assert.equal(groupUpdates(report.installedMods, [later]).groups[0].title, "menu-favorites");
  assert.ok(!report.newMods.some((mod: { id: string }) => mod.id === "new-menu"));
  assert.deepEqual(compareRecommended(parseVersionInput("002GG00006").decoded), {
    added: ["Band Up/Down", "Fine Quick Dial"],
    omitted: [
      "WAIT Defer",
      "Smart ATAS Tune",
      "CAT ATAS Tune",
      "SWR Hold",
      "S-Meter Hold",
      "SWR Sweep",
      "Voice CQ Repeat",
      "Dynamic TX Power",
      "Smart Quick Dial",
      "VFO Dial Steps",
      "Clarifier XIT Toggle",
      "Band Scope Auto Level",
      "SWR Audio Tone",
      "Band Badge",
      "Eco Backlight Dim",
      "Band Key Mode",
      "True IPO",
      "Scope Band Switch Fix",
      "CTCSS / DCS LPF Sync",
      "CAT RX Queue Sync",
      "Smart CW Break-In",
    ],
  });
  assert.deepEqual(historical.decoded.modIds, mods);
  assert.deepEqual(historical.decoded.choiceIds, ["menu-favorites"]);

  // A single note can address a renamed mod and a provider of another mod.
  // Match aliases against today's IDs, but walk the original distribution's graph.
  const { encodeBuildCodeV2 } = await import(join(dir, "build_code_v2.js"));
  const mixedCode = encodeBuildCodeV2(lookupFirmwareDistribution(1), ["menu-favorites", "profiles"]);
  const mixed = { ...later, mods: ["new-menu", "function-pages"] };
  const changes = computeWhatsNew({ decoded: parseVersionInput(mixedCode).decoded, changelogIndex: { entries: [mixed] } });
  assert.deepEqual(changes.updatesAfterRevision, [mixed]);
  assert.deepEqual(groupUpdates(changes.installedMods, changes.updatesAfterRevision, changes.providerConsumers).groups,
    [{ title: "menu-favorites + Operating Profiles", entries: [mixed] }]);
  assert.deepEqual(recipeLinks(historical, { currentRevision: 2 }), {});
  assert.throws(() => manifestReport({ ...receipt, mods: current }), /doesn’t match/);
  assert.throws(() => parseVersionVsReply(`VS${date},0000000,000GG0008V,key-bus,new-menu;`), /doesn’t match/);
});

test("generated web assets stay ignored and the build-version spec stays linked", () => {
  const spec = "docs/build-version-spec.md";
  assert(statSync(join(repo, spec)).isFile());
  assert(readFileSync(join(repo, "AGENTS.md"), "utf8").includes(`](${spec})`));
  assert(readFileSync(join(repo, "sim/README.md"), "utf8").includes(`](../${spec})`));
  const generated = [
    "site/web/ft891sim.wasm", "site/web/c674x_wasm_jit.js", "site/web/vendor/891flash/flash.js",
    "site/web/changelog_index.json", "site/web/firmware_distribution.js", "site/web/menu_bus_data.js", "site/web/mod_guides_data.js",
  ];
  for (const path of generated) {
    execFileSync("git", ["check-ignore", "--no-index", "-q", path], { cwd: repo });
    assert.equal(execFileSync("git", ["ls-files", "--", path], { cwd: repo, encoding: "utf8" }), "");
  }
  // A colocated jj working copy can track generated files before they reach Git's index.
  if (statSync(join(repo, ".jj"), { throwIfNoEntry: false })?.isDirectory()) {
    const tracked = spawnSync("jj", ["--no-pager", "file", "list", "--", ...generated], {
      cwd: repo, encoding: "utf8",
    });
    if (tracked.error && "code" in tracked.error && tracked.error.code === "ENOENT") return;
    assert.ifError(tracked.error);
    assert.equal(tracked.status, 0, tracked.stderr);
    assert.equal(tracked.stdout.trim(), "", "generated web assets must not be tracked in jj");
  }
});

test("served Flash prepares v2 receipt metadata from the current published distribution", async () => {
  const history = join(repo, "data/firmware-distributions");
  const revisions = readdirSync(history).map(name => Number(name.replace(/\.json$/, "")));
  const { revision, snapshotSha256 } = JSON.parse(readFileSync(join(history, `${Math.max(...revisions)}.json`), "utf8"));
  const { FIRMWARE_DISTRIBUTION: distribution, lookupFirmwareDistribution } =
    await import(new URL("../site/.check/firmware_distribution.js", import.meta.url).href);
  assert.deepEqual(distribution, { revision, snapshotSha256 });
  assert.equal(lookupFirmwareDistribution(revision).firmware.rules.embeddedBuildCode, "v2");
  assert.equal(lookupFirmwareDistribution(1).firmware.rules.embeddedBuildCode, "v1");
  assert.match(snapshotSha256, /^[a-f0-9]{64}$/);
  assert.match(readFileSync(join(root, "flash.html"), "utf8"), /\.\/firmware_distribution\.js\?v=[a-f0-9]{16}/);

  const { BuildCodeV2Error, boardManifestEntry, buildArtifactManifest, buildFirmwareBundleFiles, buildShareUrl, encodeBuildCode, encodeFirmwareBuildCode } =
    await import(new URL("../site/.check/build_id.js", import.meta.url).href);
  const { describeBuildCodeOverflow, flashBuildPreview, parseFlashPageQuery } =
    await import(new URL("../site/.check/flash_ui.js", import.meta.url).href);
  const { recoverDistributionRecipe } =
    await import(new URL("../site/.check/distribution_recipe.js", import.meta.url).href);
  const { manifestReport, parseVersionInput, recipeLinks } = await import(new URL("../site/.check/version_report.js", import.meta.url).href);
  const date = "2090-02-28";
  const modIds = ["voltmeter"];
  const { buildInfo, error } = flashBuildPreview({ date, modIds, patchesMain: true });
  assert.equal(error, "");
  assert.equal(buildInfo.version, 2);
  assert.deepEqual(buildInfo.distribution, distribution);
  const shareUrl = buildShareUrl("https://example.org/flash.html", { code: buildInfo.extendedCode, target: "panel" });
  assert.equal(new URL(shareUrl).searchParams.has("date"), false);
  assert.deepEqual([...parseFlashPageQuery(new URL(shareUrl).search).selectedIds], modIds);
  assert.deepEqual(recipeLinks(parseVersionInput("000GG0008V")), {});
  assert.match(parseFlashPageQuery("?code=000GG0008V").queryError, /readable, but automatic transfer is unavailable/);
  for (const [input, reason] of [
    [{ lookupDistribution: () => undefined }, /Missing current firmware distribution/],
    [{ lookupDistribution: () => lookupFirmwareDistribution(1) }, /Stale firmware distribution/],
    [{ lookupDistribution: () => ({ ...lookupFirmwareDistribution(revision), snapshotSha256: "f".repeat(64) }) }, /Stale firmware distribution/],
    [{ date: "2090-02-29" }, /Invalid build date/],
    [{ modIds: ["menu-favorites"] }, /does not exactly match/],
    [{ modIds: ["voltmeter", "key-bus"] }, /does not exactly match/],
    [{ modIds: ["voltmeter", "not-published"] }, /does not exactly match/],
    [{ modIds: ["voltmeter", "voltmeter"] }, /does not exactly match/],
    [{ modIds: ["modekeys", "key-bus", "softkey-pages"] }, /conflicts/],
    [{ modIds: ["ifshift_preserve", "band-filters"] }, /does not exactly match/],
  ] as const) {
    const blocked = flashBuildPreview({ date, modIds, patchesMain: true, ...input });
    assert.match(blocked.error, reason);
    assert.equal(blocked.code, "");
    assert.equal(blocked.buildInfo, null);
  }
  const commits = { "891flash": { repo: "rwjblue/891flash", ref: "a".repeat(40) } };
  const patchMetas = { voltmeter: { version: "1.0", sha256: "b".repeat(64) } };
  const panel = { bytes: new Uint8Array([1]), baseSha256: "c".repeat(64), sha256: "d".repeat(64), modified: true };
  const options = { ...buildInfo, commits, patchMetas, shareUrl };
  const standalone = buildArtifactManifest({ ...options, boards: { panel: boardManifestEntry(panel) } });
  const { entries, manifest } = buildFirmwareBundleFiles({ ...options, boards: { panel } });
  assert.deepEqual(JSON.parse(entries.find((entry: { name: string }) => entry.name === "manifest.json").data), manifest);
  for (const receipt of [standalone, manifest]) {
    assert.deepEqual(receipt.distribution, distribution);
    assert.equal(receipt.buildCode, buildInfo.code);
    assert.equal(receipt.buildDate, date);
    assert.deepEqual(receipt.commits, commits);
    assert.equal(receipt.shareUrl, shareUrl);
    assert.equal(receipt.mods[0].patchSha256, patchMetas.voltmeter.sha256);
    assert.equal(receipt.boards.panel.baseSha256, panel.baseSha256);
    assert.equal(receipt.boards.panel.resultSha256, panel.sha256);
    assert.equal(manifestReport(receipt).decoded.revision, revision);
    assert.equal(manifestReport(receipt).date, date);
  }
  const legacy = encodeBuildCode({ date: "2026-12-11", modIds });
  assert.equal(legacy.code, "0CB-000001");
  const oldReceipt = buildArtifactManifest({ ...legacy, boards: { panel: boardManifestEntry(panel) } });
  assert.equal(manifestReport(oldReceipt).decoded.version, 1);
  const stock = { ...panel, modified: false, sha256: panel.baseSha256 };
  assert(!Object.hasOwn(buildArtifactManifest({ date, distribution, code: "V01-10", boards: { panel: boardManifestEntry(stock) } }), "distribution"));
  assert(!Object.hasOwn(buildFirmwareBundleFiles({ date, distribution, boards: { panel: stock } }).manifest, "distribution"));
  assert(!Object.hasOwn(buildFirmwareBundleFiles(options).manifest, "distribution"));
  const local = flashBuildPreview({ date, modIds: [], custom: true }).buildInfo;
  const custom = buildFirmwareBundleFiles({ ...local, boards: { panel },
    customPatches: [{ name: "synthetic.patch.json", doc: {} }] }).manifest;
  assert.deepEqual(custom.distribution, distribution);
  assert.deepEqual(custom.mods, []);
  assert.equal(manifestReport(custom).custom, true);
  assert.equal(parseFlashPageQuery(`?code=${local.code}`).missingCustomPatch, true);

  // Build-code v2 overflow: encodeFirmwareBuildCode throws structured BuildCodeV2Error
  // and flashBuildPreview formats clear, operator-friendly guidance.
  const currentSnapshot = lookupFirmwareDistribution(revision)!;
  const recChoices: readonly string[] = currentSnapshot.firmware.presets.recommended;
  const recSet = new Set(recChoices);
  const byId = new Map<string, { id: string; conflicts: readonly string[] }>(
    currentSnapshot.firmware.catalog.map((m: { id: string; conflicts: readonly string[] }) => [m.id, m]),
  );
  const keptRec = recChoices.slice(7);
  const candidateOptIns = [
    ...(currentSnapshot.firmware.choices.includes("swr-sweep") && !recSet.has("swr-sweep") ? ["swr-sweep"] : []),
    ...[...currentSnapshot.firmware.choices].reverse().filter((id: string) => !recSet.has(id) && id !== "swr-sweep"),
  ];
  const overflowChoices = [...keptRec];
  let overflowErr: { code?: string; details?: { closestPreset: string; overBy: number } } | null = null;
  for (const id of candidateOptIns) {
    const conflicts = byId.get(id)?.conflicts ?? [];
    if (overflowChoices.some(existing => conflicts.includes(existing) || (byId.get(existing)?.conflicts ?? []).includes(id))) {
      continue;
    }
    overflowChoices.push(id);
    const { catalogIds } = recoverDistributionRecipe(currentSnapshot.firmware, overflowChoices);
    try {
      encodeFirmwareBuildCode({ date, modIds: catalogIds, distributionSnapshot: currentSnapshot });
    } catch (err) {
      if (err instanceof BuildCodeV2Error && (err as { code?: string }).code === "selection-overflow") {
        overflowErr = err as { code?: string; details?: { closestPreset: string; overBy: number } };
        break;
      }
      throw err;
    }
  }
  assert.ok(overflowErr?.details, "expected current distribution overflow case");
  assert.equal(overflowErr.details.closestPreset, "recommended");
  assert.equal(overflowErr.details.overBy, 1);
  const overflowModIds = recoverDistributionRecipe(currentSnapshot.firmware, overflowChoices).catalogIds;
  const overflowPreview = flashBuildPreview({ date, modIds: overflowModIds, patchesMain: true });
  assert.equal(overflowPreview.buildInfo, null);
  assert.equal(overflowPreview.code, "");
  assert.equal(overflowPreview.display, "Can’t prepare firmware");
  assert.match(overflowPreview.label, /10-character Menu 18-01 build code/);
  assert.equal(overflowPreview.error, describeBuildCodeOverflow(overflowErr.details));
  assert.match(overflowPreview.error, /not out of flash or RAM memory/i);
  assert.match(overflowPreview.error, /10-character Menu 18-01 firmware build code/);
  assert.match(overflowPreview.error, /Recommended/);
  assert.match(overflowPreview.error, /over the guaranteed limit of \d+/);
  assert.doesNotMatch(overflowPreview.error, /from any available base/);

  // Unit coverage for all describeBuildCodeOverflow branches and presets.
  const recBoth = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 11, added: 4, removed: 7,
    maxGuaranteedDistance: 10, overBy: 1, choiceCount: 37, inPartialBoundaryClass: true,
    bases: [{ base: 0, preset: "stock", distance: 16, added: 16, removed: 0 }, { base: 1, preset: "recommended", distance: 11, added: 4, removed: 7 }],
  });
  assert.match(recBoth, /not out of flash or RAM memory/);
  assert.match(recBoth, /11 differences from Recommended \(7 unchecked, 4 added\), which is 1 over the guaranteed limit of 10/);
  assert.match(recBoth, /keep 1 more Recommended mod checked or uncheck 1 extra opt-in mod\./);

  const recPlural = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 12, added: 5, removed: 7,
    maxGuaranteedDistance: 10, overBy: 2, choiceCount: 37, inPartialBoundaryClass: false,
    bases: [{ base: 1, preset: "recommended", distance: 12, added: 5, removed: 7 }],
  });
  assert.match(recPlural, /keep 2 more Recommended mods checked or uncheck 2 extra opt-in mods\./);

  const recRemovedOnly = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 11, added: 0, removed: 11,
    maxGuaranteedDistance: 10, overBy: 1, choiceCount: 37, inPartialBoundaryClass: true,
    bases: [{ base: 1, preset: "recommended", distance: 11, added: 0, removed: 11 }],
  });
  assert.match(recRemovedOnly, /11 differences from Recommended \(11 unchecked\), which is 1 over the guaranteed limit of 10/);
  assert.match(recRemovedOnly, /keep 1 more Recommended mod checked\./);

  const recAddedOnly = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 12, added: 12, removed: 0,
    maxGuaranteedDistance: 10, overBy: 2, choiceCount: 37, inPartialBoundaryClass: false,
    bases: [{ base: 1, preset: "recommended", distance: 12, added: 12, removed: 0 }],
  });
  assert.match(recAddedOnly, /12 differences from Recommended \(12 added\), which is 2 over the guaranteed limit of 10/);
  assert.match(recAddedOnly, /uncheck 2 extra opt-in mods\./);

  const recSplit = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 14, added: 2, removed: 12,
    maxGuaranteedDistance: 10, overBy: 4, choiceCount: 37, inPartialBoundaryClass: false,
    bases: [{ base: 1, preset: "recommended", distance: 14, added: 2, removed: 12 }],
  });
  assert.match(recSplit, /keep 4 more Recommended mods checked \(or reduce differences by 4/);

  const recCombined = describeBuildCodeOverflow({
    closestBase: 1, closestPreset: "recommended", distance: 15, added: 7, removed: 8,
    maxGuaranteedDistance: 5, overBy: 10, choiceCount: 100, inPartialBoundaryClass: false,
    bases: [{ base: 1, preset: "recommended", distance: 15, added: 7, removed: 8 }],
  });
  assert.match(recCombined, /reduce differences from Recommended by 10/);

  const stockWithRec = describeBuildCodeOverflow({
    closestBase: 0, closestPreset: "stock", distance: 11, added: 11, removed: 0,
    maxGuaranteedDistance: 10, overBy: 1, choiceCount: 37, inPartialBoundaryClass: true,
    bases: [{ base: 0, preset: "stock", distance: 11, added: 11, removed: 0 }, { base: 1, preset: "recommended", distance: 14, added: 3, removed: 11 }],
  });
  assert.match(stockWithRec, /11 differences from Stock \(11 mods selected\), which is 1 over the guaranteed limit of 10/);
  assert.match(stockWithRec, /uncheck 1 mod — or start from the Recommended preset\./);

  const stockOnly = describeBuildCodeOverflow({
    closestBase: 0, closestPreset: "stock", distance: 15, added: 15, removed: 0,
    maxGuaranteedDistance: 14, overBy: 1, choiceCount: 30, inPartialBoundaryClass: true,
    bases: [{ base: 0, preset: "stock", distance: 15, added: 15, removed: 0 }],
  });
  assert.match(stockOnly, /To get back within the limit, uncheck 1 mod\.$/);

  const modekeysMsg = describeBuildCodeOverflow({
    closestBase: 2, closestPreset: "recommended-modekeys", distance: 12, added: 6, removed: 6,
    maxGuaranteedDistance: 10, overBy: 2, choiceCount: 37, inPartialBoundaryClass: false,
    bases: [{ base: 2, preset: "recommended-modekeys", distance: 12, added: 6, removed: 6 }],
  });
  assert.match(modekeysMsg, /12 differences from Recommended \(Mode Keys\) \(6 unchecked, 6 added\)/);
  assert.match(modekeysMsg, /keep 2 more Recommended \(Mode Keys\) mods checked or uncheck 2 extra opt-in mods\./);
});

test("site/web/test_wasm.mjs completes the dual-slot and patcher tests without arguments", () => {
  // test-site already built the source WASM and the Flash page this script reads.
  const result = spawnSync(process.execPath, [join(repo, "site/web/test_wasm.mjs")], {
    cwd: repo, stdio: ["ignore", "pipe", "pipe"],
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert(isUtf8(result.stdout), "test_wasm.mjs stdout is not valid UTF-8");
  assert(isUtf8(result.stderr), "test_wasm.mjs stderr is not valid UTF-8");
  assert.match(result.stdout.toString(), /^WASM web simulator: .* tests passed$/m);
});

test("verify_stock_wasm output rejects dotdot prefixes, dangling links and symlink/.. escapes", t => {
  // Even a broken guard must not write inside a real checkout.
  for (let dir = realpathSync(tmpdir()); dir !== dirname(dir); dir = dirname(dir)) {
    assert(!existsSync(join(dir, ".git")) && !existsSync(join(dir, ".jj")), "Use a temporary directory outside checkouts");
  }
  const dir = realpathSync(temporaryRoot(t));
  const helper = join(import.meta.dirname, "wasm-output-guard.ts");
  const stdout = execFileSync(process.execPath, [helper, dir], { cwd: dir, encoding: "utf8" });
  // A premature process.exit(0) must not count as a completed test.
  assert.equal(stdout.trim(), "out-dir guard ok");
  assert(!existsSync(join(dir, "checkout/leaked.bin")));
});

test("emitted test_wasm.mjs receives the seven mixed Decoder entries via --changelog-stdin", t => {
  const dir = temporaryRoot(t);
  const study = "ft-891-firmware-study";
  const patches = "ft-891-patches";
  const notes = join(dir, patches, "changelog/2026-12-12");
  const day = join(dir, study, "changelog/2026-12-11");
  mkdirSync(notes, { recursive: true });
  mkdirSync(day, { recursive: true });
  const older = join(dir, patches, "changelog/2026-12-10");
  mkdirSync(older);
  writeFileSync(join(day, "flasher.toml"), 'audience="operator"\nsection="Changed"\nsummary="Legacy flasher note."\nmods=["*"]');
  writeFileSync(join(notes, "a.toml"), 'audience="operator"\nsection="Fixed"\nsummary="Favorites fix."\nmods=["menu-favorites"]');
  writeFileSync(join(older, "original.toml"), 'audience="operator"\nsection="Added"\nsummary="Older soft-key note."\nmods=["softkey-pages"]');
  writeFileSync(join(day, "page.toml"), 'audience="operator"\nsection="Fixed"\nsummary="Same-day fix."\nmods=["softkey-pages"]');
  writeFileSync(join(notes, "page.toml"), `audience="operator"\nsection="Changed"
summary="The screen now shows which soft-key page is active."
mods=["softkey-pages"]
links=["https://example.org/pull/1"]`);
  writeFileSync(join(notes, "both.toml"), 'audience="operator"\nsection="Fixed"\nsummary="Both keys work."\nmods=["menu-favorites","softkey-pages"]');
  writeFileSync(join(notes, "everyone.toml"), 'audience="operator"\nsection="Added"\nsummary="All operators."\nmods=["*"]');
  writeFileSync(join(notes, "docs.toml"), 'audience="operator"\nsection="Changed"\nsummary="Flasher docs for `softkey-pages`."\nmods=[]');
  const sources = [study, patches].map(name => [name, join(dir, name)] as const);
  const index = buildChangelogIndex(sources);
  assert.deepEqual(index.sources, [study, patches]);
  assert.deepEqual(index.repoVersions, {});
  assert.equal(index.latestDate, "2026-12-12");
  assert.deepEqual(index.entries, [
    { source: patches, date: "2026-12-12", section: "Added", summary: "All operators.", mods: ["*"] },
    { source: patches, date: "2026-12-12", section: "Changed", mods: ["softkey-pages"],
      summary: "The screen now shows which soft-key page is active." },
    { source: patches, date: "2026-12-12", section: "Fixed", mods: ["menu-favorites"],
      summary: "Favorites fix." },
    { source: patches, date: "2026-12-12", section: "Fixed", mods: ["menu-favorites", "softkey-pages"], summary: "Both keys work." },
    { source: study, date: "2026-12-11", section: "Changed", summary: "Legacy flasher note.", mods: ["*"] },
    { source: study, date: "2026-12-11", section: "Fixed", summary: "Same-day fix.", mods: ["softkey-pages"] },
    { source: patches, date: "2026-12-10", section: "Added", summary: "Older soft-key note.", mods: ["softkey-pages"] },
  ]);
  // A newer human-only note must not change the operator index or its latest date.
  const next = join(dir, patches, "changelog/2026-12-13");
  mkdirSync(next);
  writeFileSync(join(next, "docs.toml"), 'audience="developer"\nsection="Added"\nsummary="New docs."\nmods=["*"]');
  assert.deepEqual(buildChangelogIndex(sources), index);
  for (const id of ["no-such-mod", "panel-relay", "build-version", "recommended"]) {
    writeFileSync(join(notes, "invalid.toml"), `audience="operator"\nsection="Added"\nsummary="Note."\nmods=["${id}"]`);
    assert.throws(() => buildChangelogIndex(sources), new RegExp(`unknown mod IDs: .*${id}`));
  }
  // Only run the local, byte-verified build's own test script, never a user-supplied root.
  checkSite(root);
  const run = () => spawnSync(process.execPath, [join(root, "test_wasm.mjs"), "--changelog-stdin"], {
    cwd: repo, input: JSON.stringify(index), encoding: "utf8",
  });
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /tests passed/);
  // The general simulator suite also passes without reading stdin.
  index.entries[0].summary = "Wrong operator update.";
  const invalid = run();
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /Wrong operator update\./);
});

const names = [
  "manifest.json", "README.txt", "CHEAT_SHEET.txt", "OPERATOR_MANUAL.pdf",
  "firmware/ft891-main-0CB-000003.bin",
  "backup/ft891-fram-pass1-20261211-deadbeef.bin", "backup/ft891-fram-pass2-20261211-deadbeef.bin",
];

// Assert exactly this seven-member, uncompressed ZIP layout. No extraction, input
// filenames or browser ZIP reader. zlib computes the CRC independently.
function checkBundle(zip: Buffer) {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, "end record");
  assert.equal(zip.readUInt32LE(end + 4), 0);
  assert.equal(zip.readUInt16LE(end + 8), names.length);
  assert.equal(zip.readUInt16LE(end + 10), names.length);
  assert.equal(zip.readUInt16LE(end + 20), 0);
  const start = zip.readUInt32LE(end + 16);
  assert.equal(start + zip.readUInt32LE(end + 12), end);
  let central = start;
  let local = 0;
  const data = names.map(name => {
    assert.equal(zip.readUInt32LE(central), 0x02014b50);
    assert.equal(zip.readUInt32LE(central + 42), local, "local offset");
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    assert.equal(zip.readUInt16LE(local + 6), 0x0800, "UTF-8");
    assert.equal(zip.readUInt16LE(local + 8), 0, "store");
    assert.equal(zip.readUInt16LE(local + 26), name.length);
    assert.equal(zip.readUInt16LE(local + 28), 0);
    assert.equal(zip.readUInt32LE(central + 30), 0);
    assert.deepEqual(zip.subarray(local + 4, local + 30), zip.subarray(central + 6, central + 32), "header mismatch");
    const payload = local + 30 + name.length;
    assert.equal(zip.toString("utf8", local + 30, payload), name);
    assert.equal(zip.toString("utf8", central + 46, central + 46 + name.length), name);
    const size = zip.readUInt32LE(local + 18);
    assert.equal(size, zip.readUInt32LE(local + 22));
    const bytes = zip.subarray(payload, payload + size);
    assert.equal(crc32(bytes), zip.readUInt32LE(local + 14), `CRC: ${name}`);
    central += 46 + name.length;
    local = payload + size;
    return bytes;
  });
  assert.equal(local, start);
  assert.equal(central, end);
  assert(isUtf8(data[0]), "manifest.json is not valid UTF-8");
  const manifest = JSON.parse(data[0].toString());
  assert.equal(manifest.buildCode, "0CB-000003");
  assert.equal(manifest.commits["ft-891-firmware-study"], "abc12345");
  assert.deepEqual(manifest.bundleFiles, names);
  assert(isUtf8(data[1]), "README.txt is not valid UTF-8");
  assert.ok(data[1].length > 0, "README.txt should be non-empty");
  assert(isUtf8(data[2]), "CHEAT_SHEET.txt is not valid UTF-8");
  assert.match(data[2].toString(), /RM8;/);
  const manualPdf = data[3].toString("latin1");
  assert.ok(manualPdf.startsWith("%PDF-1.4\n") && manualPdf.endsWith("%%EOF\n"), "valid PDF");
  assert.match(manualPdf, /0CB-000003/);
  assert.deepEqual(data[4], Buffer.from([1, 2, 3, 4]));
  for (const pass of data.slice(5)) assert.deepEqual(pass, Buffer.from([0xa5, 0x5a, 0, 1]));
}

test("createZipArchive: browser bundle headers, names, CRC-32, payloads and damage", async () => {
  const { buildFirmwareBundleFiles } = await import(new URL("../site/web/build_id.js", import.meta.url).href);
  const { createZipArchive } = await import(new URL("../site/web/sfl_zip.js", import.meta.url).href);
  const backup = Uint8Array.of(0xa5, 0x5a, 0, 1);
  const { entries } = buildFirmwareBundleFiles({
    code: "0CB-000003", date: "2026-12-11", commits: { "ft-891-firmware-study": "abc12345" }, modIds: ["voltmeter"],
    boards: { main: { bytes: Uint8Array.of(1, 2, 3, 4), baseSha256: "aa", sha256: "bb", modified: true, appliedPatches: ["voltmeter"] } },
    latestBackup: { bytes: backup, pass2Bytes: backup.slice(), sha256: "deadbeef00", arenaUsedBytes: 0,
      baud: 38400, radioIdentity: "ID0650;", capturedAt: Date.UTC(2026, 11, 11) },
    shareUrl: "https://ft891.n1rwj.com/flash.html?code=0CB-000003",
  });
  checkBundle(Buffer.from(createZipArchive(entries)));
  const zip = Buffer.from(createZipArchive(entries, { date: new Date("2026-12-11T00:00:00Z") }));
  checkBundle(zip);
  assert.throws(() => checkBundle(zip.subarray(0, -1)), /end record/);
  const central = zip.readUInt32LE(zip.length - 6);
  const wrongOffset = Buffer.from(zip);
  wrongOffset[central + 42] ^= 1;
  assert.throws(() => checkBundle(wrongOffset), /local offset/);
  zip[central - 1] ^= 1;
  assert.throws(() => checkBundle(zip), /CRC: backup/);
  assert.throws(() => createZipArchive([entries[0], entries[0]]), /duplicate entry/);
  for (const name of ["../x", "a/../x", "a\\..\\x", "a//x"]) {
    assert.throws(() => createZipArchive([{ name, data: "" }]), /Unsafe ZIP entry path/);
  }
});
