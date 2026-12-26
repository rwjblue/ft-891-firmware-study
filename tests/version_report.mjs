import assert from "node:assert/strict";
import { buildArtifactManifest, buildShareUrl, computeWhatsNew, decodeBuildCode, encodeBuildCode, formatVsReply } from "../site/web/build_id.js";
import { encodeBuildCodeV2 } from "../site/web/build_code_v2.js";
import { RECOMMENDED_PATCH_IDS, resolveSelectionFromQuery } from "../site/web/catalog.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "../site/web/firmware_distribution.js";
import { compareRecommended, groupDecoderUpdates, groupUpdates, noteText } from "../site/web/decoder_changes.js";
import { flashBuildPreview, parseFlashPageQuery } from "../site/web/flash_ui.js";
import { parseModsPageQuery, summarizeManualBuildChanges } from "../site/web/mods.js";
import {
  catReport, compareRecipeChangelog, decoderHref, manifestReport, parseVersionInput, parseVersionQuery, parseVersionVsReply, recipeLinks,
} from "../site/web/version_report.js";

const example = "./decoder.html?code=0CC-000QW3";
const decode = url => parseVersionQuery(new URL(url, "https://example.org").search);
const flash = report => parseFlashPageQuery(new URL(recipeLinks(report).flash, "https://example.org").search);
assert.equal(decode(example).decoded.modIds.length, 9);
assert.equal(decoderHref(parseVersionInput(" occ000qw3 ")), example);
for (const suffix of ["+f3ca", "%2Bf3ca"]) {
  const pasted = parseVersionInput(`https://example.org/flash.html?code=0cc000qw3${suffix}&target=panel&baud=9600#decode`);
  assert.equal(decoderHref(pasted), example + "%2BF3CA");
  assert.equal(flash(pasted).target, "panel");
  assert.equal(flash(pasted).decodedFromUrl.commitSuffix, "F3CA");
  assert.equal(flash(decode(decoderHref(pasted))).target, "main");
}
assert.equal(decoderHref(decode(example + "&verified=true&port=id&mods=a&target=dsp")), example);
assert.equal(parseVersionQuery("?port=foo"), null);
for (const invalid of ["?code=invalid", "?code=", "?main=V01-10", "?panel=01-00;", "?code=0CB-000003&code=0CC-000QW3", "?main=01-10&main=01-11", "?dsp=01234567"]) {
  assert.throws(() => parseVersionQuery(invalid));
}
for (const invalid of ["", "?;", "?mods=unknown", "?preset=default", "?target=main", "https://example.org", "VS2026-12-11,abcdefg,bad,voltmeter;", "VS2026-12-11,0000000,0CBGH0000,voltmeter;", "0CB-000003+xxxx", "0CBGH0000"]) {
  assert.throws(() => parseVersionInput(invalid));
}

assert.equal(decoderHref(parseVersionInput("VS1000003")), "./decoder.html?code=VS1-000003");

const versions = { main: "01-10", panel: "01-01", dsp: "02-05" };
const ver = { ...versions, raw: "private" };
const base = "main=01-10&panel=01-01&dsp=02-05";
const snapshot = { ver, idReply: "private", radioIdentity: "private" };
const vsReply = "VS2026-12-11,f3ca8bd,0CB-800003,voltmeter,...,custom;";
const cat = catReport({ ...snapshot, vsReply });
assert.equal(decoderHref(cat), `./decoder.html?code=0CB-800003%2BF3CA&${base}`);
assert.deepEqual(decode(decoderHref(cat)), cat);
assert.equal(flash(cat).missingCustomPatch, true);
assert.equal(recipeLinks(cat).partial, true);
assert.equal(decoderHref(parseVersionInput("VS2026-12-12,0000000,0CC-000QW3,private;")), example);
assert.equal(decoderHref(parseVersionInput("VS2026-12-12,private,0CC-000QW3,private;")), example);
assert.throws(() => catReport({ idReply: "private" }));
for (const reply of ["", "?;", "malformed"]) {
  const report = catReport({ ...snapshot, vsReply: reply });
  assert.equal(decoderHref(report), `./decoder.html?${base}`);
  assert.deepEqual(decode(decoderHref(report)), { decoded: null, versions });
  assert.deepEqual(recipeLinks(report), {});
}
assert.deepEqual(recipeLinks({ decoded: { version: 1, date: "2026-12-11", modIds: [], unknownBits: [27], custom: false, canonicalCode: "0CB-400000" } }), {});
assert.deepEqual(recipeLinks(parseVersionInput("0CB-400000")).simulator, "./simulator.html?mods=vfo-dial-steps");
assert.equal(recipeLinks(parseVersionInput("0CB-000020")).simulator, "");
assert.equal(recipeLinks(parseVersionInput("0CB-800000")).simulator, "");
assert.equal(recipeLinks(parseVersionInput("0CB-000021")).simulator, "./simulator.html?mods=voltmeter");
assert.equal(recipeLinks(parseVersionInput("?preset=stock")).simulator, "./simulator.html?preset=stock");
const selection = parseVersionInput("?mods=voltmeter&target=dsp");
assert.equal(decoderHref(selection), "./decoder.html");
assert.equal(flash(selection).target, "dsp");
assert.deepEqual([...flash(selection).selectedIds], ["voltmeter"]);

const manifest = { schemaVersion: 1, buildCode: "0CB-800003", customPatchesIncluded: true,
  mods: ["bandupdown", { id: "voltmeter", patchSha256: "private" }], shareUrl: "private" };
const local = manifestReport(manifest);
assert.equal(local.manifestMods[1].patchSha256, "private");
assert.equal(decoderHref(local), "./decoder.html");
assert.equal(recipeLinks(local).flash, "./flash.html?code=0CB-800003");
assert.equal(recipeLinks(local).manual, "./manual.html?code=0CB-800003");
assert.equal(recipeLinks(local).manualPdf, "./features.html?code=0CB-800003&view=pdf");
assert.equal(recipeLinks(selection).manual, "./manual.html?mods=voltmeter");
assert.equal(recipeLinks(selection).manualPdf, "./features.html?mods=voltmeter&view=pdf");
assert.equal(flash(local).missingCustomPatch, true);
assert.throws(() => manifestReport({ ...manifest, bundleKind: "backup-only" }));
assert.throws(() => manifestReport({ ...manifest, mods: [] }));
assert.deepEqual(recipeLinks(manifestReport({ ...manifest, buildCode: "0CB-004000", mods: ["swr-plot"], customPatchesIncluded: false })), {}); // retired swr-plot bit 17 cannot be rebuilt
assert.equal(flash(manifestReport({ schemaVersion: 1, mods: [], buildCode: "V01-10" })).mode, "stock");

// V1 identities and receipts are exact even when today's picker can't rebuild them.
for (const [code, ids] of [
  ["0CB-000040", ["key-bus"]],
  ["0CB-000080", ["menu-favorites"]],
  ["0CB-000041", ["voltmeter", "key-bus"]],
  ["0CB-0000C0", ["key-bus", "menu-favorites"]],
]) {
  assert.deepEqual(decodeBuildCode(code).modIds, ids);
  const receipt = buildArtifactManifest({ code, modIds: ids });
  assert.deepEqual(receipt.mods.map(mod => mod.id), ids);
  const report = manifestReport(receipt);
  assert.deepEqual(report.selection, ids);
  if (code === "0CB-0000C0") {
    assert.equal(recipeLinks(report).simulator, "./simulator.html?mods=menu-favorites");
    assert.equal(recipeLinks(report).flash, `./flash.html?code=${code}`);
    assert.deepEqual([...flash(report).selectedIds], ids);
    assert.equal(new URL(buildShareUrl("https://example.org/flash.html", { modIds: ids })).search, "?mods=menu-favorites");
  } else {
    const rebuild = parseFlashPageQuery(`?code=${code}`);
    assert.match(rebuild.queryError, /cannot be rebuilt/);
    assert.deepEqual(rebuild.decodedFromUrl.modIds, ids);
    assert.deepEqual(recipeLinks(report), {});
  }
}
assert.deepEqual(recipeLinks(parseVersionInput("?mods=key-bus,menu-favorites")), recipeLinks(parseVersionInput("?mods=menu-favorites")));
for (const input of ["?mods=key-bus", "?mods=voltmeter,key-bus", "?code=0CB-000001&mods=menu-favorites"]) {
  assert.throws(() => parseVersionInput(input));
  assert.ok(parseFlashPageQuery(input).queryError);
}

// Compare the actual mod set with today's preset, not its historical name.
const compare = input => compareRecommended(parseVersionInput(input).decoded);
const match = { added: [], omitted: [] };
const currentDist = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
const recommendedCode = encodeBuildCodeV2(currentDist, currentDist.firmware.presets.recommended);
const recommendedCustom = encodeBuildCodeV2(currentDist, currentDist.firmware.presets.recommended, true);
assert.deepEqual(compare(recommendedCode), match);
assert.deepEqual(compareRecommended({ modIds: RECOMMENDED_PATCH_IDS.filter(id => id !== "key-bus"), unknownBits: [] }), match); // Recommended without internal key-bus
assert.deepEqual(compare(recommendedCustom), match); // custom files aren't catalog mods
const newSinceDist5 = [
  "SWR Sweep",
  "Voice CQ Repeat",
  "Dynamic TX Power",
  "Smart Quick Dial",
  "VFO Dial Steps",
  "Clarifier XIT Toggle",
  "Band Scope Auto Level",
  "SWR Audio Tone",
  "Band Badge",
  "Band Key Mode",
];
assert.deepEqual(compare("0CG-00HZR7"), { added: ["Band Up/Down", "Fine Quick Dial"], omitted: newSinceDist5 }); // historical Recommended before Distribution 6/7/9/13
assert.deepEqual(compare("0CG-80HZW7"), { added: ["Band Up/Down", "Fine Quick Dial"], omitted: newSinceDist5 }); // custom files aren't catalog mods
assert.deepEqual(compare("0CG-00HVWQ"), { added: ["Band Up/Down", "Fine Quick Dial", "Per-Mode Soft Keys"], omitted: ["Hybrid Soft Keys", ...newSinceDist5] });
assert.deepEqual(compare("0CB-003ZWF+F3CA"), {
  added: ["Band Up/Down", "Fine Quick Dial", "WAIT Defer (opt-in)", "Smart ATAS Tune"], omitted: ["Mode & Sideband Select", ...newSinceDist5],
});
const empty = compare("0CG-000000");
assert.deepEqual(empty.added, []);
assert.equal(empty.omitted.length, 20);
assert.ok(empty.omitted.includes("Voltmeter") && !empty.omitted.includes("[F]-Shift Layer"));
assert.deepEqual(compare("0CF-004040"), { added: ["Manual SWR Plot (retired)"], omitted: empty.omitted });
assert.deepEqual(compare("0CB-000010"), { added: ["IF-SHIFT Preserve (retired)"], omitted: empty.omitted });
assert.deepEqual(compare("0CC-000010"), { added: ["IF-SHIFT Preserve (retired)"], omitted: empty.omitted });
assert.deepEqual(recipeLinks(parseVersionInput("0CC-000010")), {});
assert.deepEqual(recipeLinks(manifestReport({ schemaVersion: 1, buildCode: "0CC-000010", mods: [{ id: "ifshift_preserve", version: "3.1" }], customPatchesIncluded: false })), {});
assert.equal(compareRecommended({ modIds: RECOMMENDED_PATCH_IDS, unknownBits: [27] }), null); // unknown bits block comparison
assert.equal(compare("?preset=recommended"), null);
assert.equal(compare("V01-10"), null);

// The same published entry can be shared in one recipe and specific to just
// one mod in another. No dependence on the current index or its size.
const note = (summary, ...mods) => ({ date: "2026-12-12", source: "ft-891-patches", summary, mods });
const keys = note("Show `P1` and `P2`.", "softkey-pages");
const assign = note("Assign a **numbered** item.", "softkey-pages");
const power = note("Adjust power.", "menu-favorites");
const shared = note("Use the keys together.", "softkey-pages", "bandupdown", "profiles");
const general = note("Shared by everyone.", "*");
const earlier = { ...note("Read voltage.", "voltmeter"), date: "2026-12-11" };
const changelogIndex = { entries: [keys, shared, general, power, assign, earlier] };
const changes = code => computeWhatsNew({ decoded: parseVersionInput(code).decoded, changelogIndex });
const today = changes("0CC-000QW3+ABCD");
assert.deepEqual(today.updatesAfterDate, []);
assert.deepEqual(groupUpdates(today.installedMods, today.sameDayUpdates), {
  groups: [
    { title: "Menu Favorites", entries: [power] },
    { title: "Hybrid Soft Keys", entries: [keys, assign] },
    { title: "Band Up/Down + Hybrid Soft Keys", entries: [shared] },
  ],
  general: [general],
});
const previous = changes("0CB-000003");
assert.deepEqual(groupUpdates(previous.installedMods, previous.updatesAfterDate), {
  groups: [{ title: "Band Up/Down", entries: [shared] }], general: [general],
});
assert.deepEqual(previous.sameDayUpdates, [earlier]);
const future = changes("0CD-000QW3");
assert.deepEqual([...future.updatesAfterDate, ...future.sameDayUpdates], []);
assert.deepEqual(groupUpdates(future.installedMods, []), { groups: [], general: [] });
assert.deepEqual(noteText(keys), { summary: "Show P1 and P2.", source: "Patches" });
assert.equal(noteText(assign).summary, "Assign a numbered item.");

// Published snapshot 1 as a read-only fixture; no radio build issued this code.
const first = lookupFirmwareDistribution(1);
const v2 = "000GG0008V";
const v2custom = "008GG001GV";
const sameRevision = { currentRevision: first.revision };
const v2recipe = parseVersionInput(`${v2.toLowerCase().replaceAll("0", "o")}+f3ca`);
assert.equal(v2recipe.decoded.version, 2);
assert.equal(v2recipe.decoded.revision, first.revision);
assert.equal(v2recipe.decoded.date, undefined);
assert.deepEqual(v2recipe.decoded.choiceIds, ["menu-favorites"]);
assert.deepEqual(v2recipe.decoded.modIds, ["key-bus", "menu-favorites"]);
assert.deepEqual(v2recipe.decoded.patchIds, ["display-bus", "key-bus", "menu-favorites", "build-version", "panel-relay"]);
assert.equal(decoderHref(v2recipe), `./decoder.html?code=${v2}%2BF3CA`);
for (const plus of ["+", "%2B"]) {
  const query = `?code=${v2}${plus}f3ca&target=panel`;
  assert.equal(decoderHref(parseVersionInput(query)), decoderHref(v2recipe));
  assert.equal(parseFlashPageQuery(query, sameRevision).target, "panel");
  assert.deepEqual([...parseModsPageQuery(query, "", sameRevision).selectedIds], v2recipe.decoded.modIds);
}
const v2links = recipeLinks(v2recipe, sameRevision);
assert.equal(v2links.flash, `./flash.html?code=${v2}%2BF3CA`);
assert.equal(v2links.manual, `./manual.html?code=${v2}%2BF3CA`);
assert.equal(v2links.simulator, "./simulator.html?mods=menu-favorites");
assert.equal(v2links.partial, false);
const preview = flashBuildPreview({ modIds: v2recipe.decoded.modIds, patchesMain: true, date: "2026-12-11" });
assert.equal(preview.code, encodeBuildCodeV2(lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision), ["menu-favorites"]));
assert.equal(preview.buildInfo.version, 2);
assert.equal(parseVersionInput(preview.code).decoded.revision, FIRMWARE_DISTRIBUTION.revision);

const scopeReport = parseVersionInput(v2custom);
assert.equal(recipeLinks(scopeReport, sameRevision).simulator, v2links.simulator);
assert.equal(recipeLinks(scopeReport, sameRevision).partial, true);
assert.equal(parseFlashPageQuery(`?code=${v2custom}`, sameRevision).missingCustomPatch, true);
for (const query of [`?code=${v2}`, `?code=${v2}&mods=menu-favorites`, `?code=${v2}&preset=stock`]) {
  const result = resolveSelectionFromQuery(query);
  assert.match(result.error, /Build-code links are not supported/);
  assert.equal(result.patchIds.size, 0);
}

const buildDate = "2090-02-28"; // v2 CAT/manifest dates do not use the v1 wire epoch.
const fullV2 = `VS${buildDate},f3ca8bd,${v2},key-bus,menu-favorites;`;
const catV2 = catReport({ vsReply: fullV2, ver });
assert.equal(catV2.date, buildDate);
assert.equal(catV2.decoded.date, undefined);
assert.equal(decoderHref(catV2), `./decoder.html?code=${v2}%2BF3CA&${base}`);
assert.equal(parseVersionQuery(new URL(decoderHref(catV2), "https://example.org").search).date, undefined);
assert.equal(parseVersionInput("VS2026-12-16,0000000,000GG0000B,;").decoded.modIds.length, 0);
const recV2 = "00AGG0000Q";
const recV2Mods = parseVersionInput(recV2).decoded.modIds;
const truncV2 = formatVsReply({ date: "2026-12-16", code: recV2, modIds: recV2Mods, custom: true, maxLen: 127 });
assert.ok(truncV2.length <= 127 && truncV2.endsWith(",...,custom;"));
assert.deepEqual(parseVersionVsReply(truncV2).modIds, recV2Mods);
assert.deepEqual(catReport({ vsReply: truncV2 }).decoded.modIds, recV2Mods);
assert.equal(parseVersionVsReply(truncV2).custom, true);
for (const reply of [fullV2.replace("2090-02-28", "2090-02-29"), fullV2.replace(v2, `${v2}+BEEF`),
  fullV2.replace("f3ca8bd", "not-hex"), fullV2.replace("key-bus,", ""), fullV2.replace("key-bus", "menu-favorites"),
  fullV2.replace("key-bus", "unknown"), fullV2.replace("menu-favorites;", "menu-favorites,custom;"), `${fullV2}${fullV2}`,
  truncV2.replace("...,custom;", "...;"), truncV2.replace("...,custom;", "custom,...;"), truncV2.replace("voltmeter", "unknown")]) {
  assert.throws(() => parseVersionInput(reply), /VS;/, reply);
}

const receiptV2 = {
  schemaVersion: 1, buildCode: v2custom, extendedBuildCode: `${v2custom}+F3CA`, buildDate,
  distribution: { revision: first.revision, snapshotSha256: first.snapshotSha256 },
  mods: scopeReport.decoded.modIds, customPatchesIncluded: true,
};
const localV2 = manifestReport(receiptV2);
assert.equal(localV2.date, buildDate);
assert.equal(localV2.decoded.commitSuffix, "F3CA");
assert.equal(decoderHref(localV2), "./decoder.html");
assert.equal(recipeLinks(localV2, sameRevision).flash, `./flash.html?code=${v2custom}%2BF3CA`);
for (const change of [
  { distribution: undefined }, { distribution: { ...receiptV2.distribution, revision: 2 } },
  { distribution: { ...receiptV2.distribution, snapshotSha256: "a".repeat(64) } },
  { extendedBuildCode: v2 }, { mods: ["menu-favorites", "scope"] },
  { customPatchesIncluded: false }, { customPatchesIncluded: "true" }, { buildDate: undefined }, { schemaVersion: 2 },
]) {
  assert.throws(() => manifestReport({ ...receiptV2, ...change }), /manifest|build date/);
}

// Synthetic history advances and changes order/preset. Reading the first
// recipe must neither use the new preset nor lose historical dependencies.
const second = { ...first, revision: 2, firmware: { ...first.firmware,
  choices: [...first.firmware.choices].reverse(), presets: { ...first.firmware.presets, recommended: ["voltmeter"] },
} };
const advanced = { currentRevision: second.revision, lookupDistribution: rev => [first, second][rev - 1] };
const old = parseVersionInput("002GG00006", advanced);
assert.deepEqual(old.decoded.choiceIds, first.firmware.presets.recommended);
assert.ok(old.decoded.modIds.includes("key-bus"));
assert.deepEqual(compareRecommended(old.decoded), { added: ["Band Up/Down", "Fine Quick Dial"], omitted: newSinceDist5 });
assert.deepEqual(recipeLinks(old, advanced), {});
for (const parse of [q => parseFlashPageQuery(q, advanced), q => parseModsPageQuery(q, "", advanced)]) {
  const stale = parse("?code=002GG00006");
  assert.match(stale.error || stale.queryError, /readable, but automatic transfer is unavailable/);
  assert.equal(stale.selectedIds.size, 0);
  const current = parse(`?code=${encodeBuildCodeV2(second, ["voltmeter"])}`);
  assert.equal(current.error || current.queryError || "", "");
  assert.deepEqual([...current.selectedIds], ["voltmeter"]);
  for (const [input, error] of [
    ["?code=0R2GG0000F", /Missing firmware distribution 49/], ["?code=000GG0008W", /checksum/],
    [`?code=${v2}&preset=recommended`, /ambiguous/], [`?code=${v2}&code=${v2}`, /ambiguous/],
  ]) {
    const blocked = parse(input);
    assert.match(blocked.error || blocked.queryError, error);
    assert.equal(blocked.selectedIds.size, 0);
  }
}
const unknownVs = `VS${buildDate},0000000,0R2GG0000F,;`;
assert.throws(() => parseVersionInput(unknownVs, advanced), /Missing firmware distribution 49/);
const unknownCat = catReport({ vsReply: unknownVs, ver }, advanced);
assert.equal(unknownCat.decoded, null);
assert.match(unknownCat.vsError, /Missing firmware distribution 49/);
assert.deepEqual(recipeLinks(unknownCat, advanced), {});
assert.throws(() => parseVersionInput("000GG0008W", advanced), /checksum/);
assert.throws(() => parseVersionInput("000GG0008", advanced), /Unsupported build-code format|Invalid calendar date/);

const v2Note = (summary, distributionRevision, ...mods) => ({ ...note(summary, ...mods), distributionRevision });
const included = v2Note("Included", 1, "menu-favorites");
const later = v2Note("Same date, later publication", 2, "menu-favorites");
const laterGeneral = v2Note("All operators, later publication", 2, "*");
const dateOnly = { ...note("Date alone does not establish inclusion", "menu-favorites"), date: "2026-12-17" };
const v2Index = { entries: [dateOnly, included, later, laterGeneral, v2Note("Not installed", 2, "waitdefer")] };
const v2Updates = computeWhatsNew({ decoded: v2recipe.decoded, changelogIndex: v2Index });
assert.deepEqual(v2Updates.updatesAfterRevision, [later, laterGeneral]);
assert.deepEqual(v2Updates.updatesAfterDate, []);
assert.deepEqual(v2Updates.sameDayUpdates, []);
assert.ok(!v2Updates.newMods.some(mod => mod.id === "voltmeter"), "present in the distribution, though not selected");
assert.equal(summarizeManualBuildChanges({ decoded: v2recipe.decoded, changelogIndex: v2Index }).later[0].summary, later.summary);
const v1Updates = computeWhatsNew({ decoded: decodeBuildCode("0CC-0000C0"), changelogIndex: v2Index });
assert.deepEqual(v1Updates.updatesAfterDate, [dateOnly]);
assert.deepEqual(v1Updates.sameDayUpdates, [included, later, laterGeneral]);

const pageClick = { ...note("A short F press plays the key click when leaving MODS.", "function-pages"), date: "2026-12-16" };
const providerIndex = { entries: [pageClick] };
const v1With = (modIds, date = "2026-12-15") => decodeBuildCode(encodeBuildCode({ date, modIds }).code);
const providerUpdates = (decoded, index = providerIndex) => compareRecipeChangelog({ decoded, changelogIndex: index });
const providerGroups = (updates, entries = updates.updatesAfterDate) =>
  groupUpdates(updates.installedMods, entries, updates.providerConsumers).groups;
const currentConsumers = [
  ["profiles", "Operating Profiles"], ["quick-tune", "Quick Tune"], ["swr-sweep", "SWR Sweep"],
];
for (const [id, title] of currentConsumers) {
  const updates = providerUpdates(v1With(["key-bus", id]));
  assert.deepEqual(updates.updatesAfterDate, [pageClick]);
  assert.deepEqual(providerGroups(updates), [{ title, entries: [pageClick] }]);
}
const retiredPlot = providerUpdates(decodeBuildCode("0CF-004040"));
assert.deepEqual(providerGroups(retiredPlot), [{ title: "Manual SWR Plot (retired)", entries: [pageClick] }]);
for (const ids of [[], ["key-bus", "menu-favorites"]]) {
  assert.deepEqual(providerUpdates(v1With(ids)).updatesAfterDate, []);
}
assert.throws(() => v1With(["function-pages"]), /Unknown catalog mod ID/);
assert.ok(resolveSelectionFromQuery("?mods=function-pages").error);

const withConsumers = v1With(["key-bus", ...currentConsumers.map(([id]) => id)], pageClick.date);
const mixedTags = { ...pageClick, mods: ["function-pages", "profiles", "lifecycle-bus"] };
const mixedIndex = { entries: [mixedTags] };
const sameDayProvider = providerUpdates(withConsumers, mixedIndex);
const sharedTitle = "Operating Profiles + Quick Tune + SWR Sweep";
assert.deepEqual(sameDayProvider.sameDayUpdates, [mixedTags]);
assert.deepEqual(providerGroups(sameDayProvider, sameDayProvider.sameDayUpdates), [{ title: sharedTitle, entries: [mixedTags] }]);
assert.deepEqual(summarizeManualBuildChanges({ decoded: withConsumers, changelogIndex: mixedIndex }).sameDay,
  [{ date: pageClick.date, modTitle: sharedTitle, summary: pageClick.summary, source: "Patches" }]);

// S-Meter Hold only declares Badge Bus; the Display Bus note reaches it transitively.
const display = { ...pageClick, mods: ["display-bus"] };
assert.deepEqual(providerGroups(providerUpdates(v1With(["s-meter-hold"]), { entries: [display] })),
  [{ title: "S-Meter Hold", entries: [display] }]);

const taggedPageClick = { ...pageClick, distributionRevision: 2 };
const publishedProvider = v2Note("Function Pages already included", 1, "function-pages");
const providerV2Index = { entries: [pageClick, taggedPageClick, publishedProvider] };
const profiles = decodeBuildCode(encodeBuildCodeV2(first, ["profiles"]), { lookupDistribution: () => first });
assert.deepEqual(providerUpdates(profiles).updatesAfterRevision, []); // No revision on the upstream note.
assert.deepEqual(providerUpdates(profiles, providerV2Index).updatesAfterRevision, [taggedPageClick]);
const stockV2 = decodeBuildCode(encodeBuildCodeV2(first, []), { lookupDistribution: () => first });
assert.deepEqual(providerUpdates(stockV2, providerV2Index).updatesAfterRevision, []);

// Synthetic old dependency graph: Quick Tune installs the provider, Profiles does not.
// Both mods are present so a current-map or recipe-wide provider check would misgroup it.
const beforeProfilesUsedPages = { ...first, firmware: { ...first.firmware, patches: { ...first.firmware.patches,
  profiles: { ...first.firmware.patches.profiles, requires: [] },
} } };
const historical = ids => decodeBuildCode(encodeBuildCodeV2(beforeProfilesUsedPages, ids),
  { lookupDistribution: () => beforeProfilesUsedPages });
assert.deepEqual(providerUpdates(historical(["profiles"]), providerV2Index).updatesAfterRevision, []);
const historicalMixed = historical(["profiles", "quick-tune"]);
assert.ok(historicalMixed.patchIds.includes("function-pages"));
const historicalUpdates = providerUpdates(historicalMixed, providerV2Index);
assert.deepEqual(historicalUpdates.updatesAfterRevision, [taggedPageClick]);
assert.deepEqual(providerGroups(historicalUpdates, historicalUpdates.updatesAfterRevision),
  [{ title: "Quick Tune", entries: [taggedPageClick] }]);

// v2 per-distribution version diffs and clean provider grouping
const dist7Rec = parseVersionInput("032GG0000H").decoded;
assert.equal(dist7Rec.version, 2);
assert.equal(dist7Rec.revision, 7);
const dist7Diff = compareRecipeChangelog({
  decoded: dist7Rec,
  changelogIndex: {
    entries: [
      {
        date: "2026-12-19",
        source: "ft-891-patches",
        summary: "Mode & Sideband Select 0.3 stays open.",
        mods: ["mode-select"],
        distributionRevision: 9,
      },
      {
        date: "2026-12-19",
        source: "ft-891-patches",
        summary: "Shared MODS key click.",
        mods: ["function-pages"],
        distributionRevision: 9,
      },
    ],
  },
});
assert.equal(dist7Diff.latestRevision, FIRMWARE_DISTRIBUTION.revision);
assert.deepEqual(dist7Diff.modVersionChanges["mode-select"], { before: "0.2.1", after: "1.1.0" });
assert.ok(dist7Diff.providerVersionChanges.some(p => p.id === "display-bus" && p.before === "0.2.0" && p.after === "0.4.0"));
assert.ok(dist7Diff.providerVersionChanges.some(p => p.id === "tx-bus" && p.before === "0.4.2" && p.after === "0.8.0"));
const dist7Grouped = groupDecoderUpdates(dist7Diff.installedMods, dist7Diff.updatesAfterRevision, {
  providerConsumers: dist7Diff.providerConsumers,
  modVersionChanges: dist7Diff.modVersionChanges,
  providerVersionChanges: dist7Diff.providerVersionChanges,
});
assert.deepEqual(
  dist7Grouped.groups.map(g => ({ title: g.title, versionChange: g.versionChange, hasConsumers: g.consumers.length > 0 })),
  [
    { title: "Voltmeter", versionChange: { before: "1.0", after: "1.1" }, hasConsumers: false },
    { title: "Band Up/Down", versionChange: { before: "1.1", after: "2.0" }, hasConsumers: false },
    { title: "Menu Favorites", versionChange: { before: "1.11.1", after: "1.15.0" }, hasConsumers: false },
    { title: "Shift MULTI", versionChange: { before: "0.6.2", after: "0.8.0" }, hasConsumers: false },
    { title: "Dual TX Meters", versionChange: { before: "1.0.0", after: "1.1.0" }, hasConsumers: false },
    { title: "Per-Band Filters", versionChange: { before: "1.0.0", after: "1.1.0" }, hasConsumers: false },
    { title: "Hybrid Soft Keys", versionChange: { before: "2.1.1", after: "2.4.0" }, hasConsumers: false },
    { title: "Operating Profiles", versionChange: { before: "0.3.2", after: "1.2.0" }, hasConsumers: false },
    { title: "DATA Default Width", versionChange: { before: "0.1.0", after: "0.2.0" }, hasConsumers: false },
    { title: "Quick Tune", versionChange: { before: "2.3.0", after: "2.5.0" }, hasConsumers: false },
    { title: "Mode & Sideband Select", versionChange: { before: "0.2.1", after: "1.1.0" }, hasConsumers: false },
    { title: "Voice CQ Repeat", versionChange: { before: "0.1.1", after: "1.0.0" }, hasConsumers: false },
    { title: "Dynamic TX Power", versionChange: { before: "0.2.1", after: "0.2.2" }, hasConsumers: false },
    { title: "Smart Quick Dial", versionChange: { before: "0.1.0", after: "0.2.0" }, hasConsumers: false },
    { title: "MODS Grid", versionChange: { before: "0.7.1", after: "1.2.0" }, hasConsumers: true },
  ],
);
assert.ok(dist7Grouped.sharedUpdates.some(u => u.id === "display-bus" && u.shortName === "Display Bus"));
assert.ok(dist7Grouped.sharedUpdates.some(u => u.id === "tx-bus" && u.shortName === "TX Bus"));

// Multi-mod notes retain per-mod version diffs for covered members without single-mod notes
const multiGrouped = groupDecoderUpdates(
  [
    { id: "menu-favorites", shortName: "Menu Favorites" },
    { id: "shift-multi", shortName: "Shift MULTI" },
  ],
  [
    {
      date: "2026-12-18",
      source: "ft-891-patches",
      summary: "Shared guard fix across Menu Favorites and Shift MULTI.",
      mods: ["menu-favorites", "shift-multi"],
      distributionRevision: 7,
    },
  ],
  {
    modVersionChanges: {
      "menu-favorites": { before: "1.10.0", after: "1.11.1" },
      "shift-multi": { before: "0.5.0", after: "0.6.2" },
    },
  },
);
assert.equal(multiGrouped.groups.length, 1);
assert.equal(multiGrouped.groups[0].title, "Menu Favorites + Shift MULTI");
assert.deepEqual(multiGrouped.groups[0].versionChanges, [
  { id: "menu-favorites", shortName: "Menu Favorites", before: "1.10.0", after: "1.11.1" },
  { id: "shift-multi", shortName: "Shift MULTI", before: "0.5.0", after: "0.6.2" },
]);

// Multi-provider notes retain per-provider version diffs without losing them from sharedUpdates
const multiProviderGrouped = groupDecoderUpdates(
  [
    { id: "menu-favorites", shortName: "Menu Favorites" },
    { id: "quick-tune", shortName: "5 W Quick Tune" },
  ],
  [
    {
      date: "2026-12-19",
      source: "ft-891-patches",
      summary: "Preserve registers across Display Bus and TX Bus.",
      mods: ["display-bus", "tx-bus"],
      distributionRevision: 9,
    },
  ],
  {
    providerConsumers: new Map([
      ["display-bus", new Set(["menu-favorites"])],
      ["tx-bus", new Set(["quick-tune"])],
    ]),
    providerVersionChanges: [
      { id: "display-bus", shortName: "Display Bus", before: "0.2.0", after: "0.3.0", consumers: ["Menu Favorites"] },
      { id: "tx-bus", shortName: "TX Bus", before: "0.4.2", after: "0.4.3", consumers: ["5 W Quick Tune"] },
    ],
  },
);
assert.equal(multiProviderGrouped.groups.length, 1);
assert.equal(multiProviderGrouped.groups[0].title, "Display Bus + TX Bus");
assert.deepEqual(multiProviderGrouped.groups[0].versionChanges, [
  { id: "display-bus", shortName: "Display Bus", before: "0.2.0", after: "0.3.0" },
  { id: "tx-bus", shortName: "TX Bus", before: "0.4.2", after: "0.4.3" },
]);
assert.deepEqual(multiProviderGrouped.sharedUpdates, []);

// Critical-fix advisory matching (severity = "critical" + optional affectsDistributions)
{
  const dist16 = lookupFirmwareDistribution(16);
  const dist17 = lookupFirmwareDistribution(17);
  const dist18 = lookupFirmwareDistribution(18);
  const dist19Synthetic = { ...dist18, revision: 19 };
  const lookup19 = rev => (rev === 19 ? dist19Synthetic : lookupFirmwareDistribution(rev));

  const codeDist16Cessb = encodeBuildCodeV2(dist16, ["cessb"]);
  const codeDist17Cessb = encodeBuildCodeV2(dist17, ["cessb"]);
  const codeDist18Cessb = "08JMKFY2M1"; // Dist 18 build including cessb
  const codeDist18NoCessb = encodeBuildCodeV2(dist18, dist18.firmware.presets.recommended);
  const codeDist19Cessb = encodeBuildCodeV2(dist19Synthetic, ["cessb"]);

  const decoded16 = decodeBuildCode(codeDist16Cessb, { lookupDistribution: lookup19 });
  const decoded17 = decodeBuildCode(codeDist17Cessb, { lookupDistribution: lookup19 });
  const decoded18 = decodeBuildCode(codeDist18Cessb, { lookupDistribution: lookup19 });
  const decoded18NoCessb = decodeBuildCode(codeDist18NoCessb, { lookupDistribution: lookup19 });
  const decoded19 = decodeBuildCode(codeDist19Cessb, { lookupDistribution: lookup19 });
  assert.equal(decoded18.revision, 18);
  assert.ok(decoded18.modIds.includes("cessb"));
  assert.ok(!decoded18NoCessb.modIds.includes("cessb"));

  const scopedCritical = {
    date: "2026-12-25",
    section: "Fixed",
    source: "ft-891-patches",
    summary: "Fixed CESSB TX freeze introduced in Distributions 17–18.",
    mods: ["cessb"],
    distributionRevision: 19,
    severity: "critical",
    affectsDistributions: [17, 18],
  };
  const unscopedCritical = {
    date: "2026-12-25",
    section: "Fixed",
    source: "ft-891-patches",
    summary: "Fixed critical regression affecting all earlier CESSB builds.",
    mods: ["cessb"],
    distributionRevision: 19,
    severity: "critical",
  };

  // Scoped critical advisory matches Dist 17 and Dist 18 (with cessb),
  // skips Dist 16 (unaffected), Dist 19 (already fixed), and Dist 18 without cessb.
  const scopedIndex = { entries: [scopedCritical] };
  const adv18 = computeWhatsNew({ decoded: decoded18, changelogIndex: scopedIndex, latestDistribution: dist19Synthetic });
  assert.equal(adv18.criticalAdvisories.length, 1);
  assert.equal(adv18.criticalAdvisories[0].entry, scopedCritical);
  assert.equal(adv18.criticalAdvisories[0].distributionRevision, 19);
  assert.deepEqual(adv18.criticalAdvisories[0].affectsDistributions, [17, 18]);
  assert.deepEqual(adv18.criticalAdvisories[0].matchedMods.map(m => m.id), ["cessb"]);

  const adv17 = computeWhatsNew({ decoded: decoded17, changelogIndex: scopedIndex, latestDistribution: dist19Synthetic });
  assert.equal(adv17.criticalAdvisories.length, 1);
  assert.deepEqual(adv17.criticalAdvisories[0].matchedMods.map(m => m.id), ["cessb"]);

  const adv16 = computeWhatsNew({ decoded: decoded16, changelogIndex: scopedIndex, latestDistribution: dist19Synthetic });
  assert.deepEqual(adv16.criticalAdvisories, []);
  assert.deepEqual(adv16.updatesAfterRevision, [scopedCritical]);

  const adv19 = computeWhatsNew({ decoded: decoded19, changelogIndex: scopedIndex, latestDistribution: dist19Synthetic });
  assert.deepEqual(adv19.criticalAdvisories, []);

  const adv18Other = computeWhatsNew({ decoded: decoded18NoCessb, changelogIndex: scopedIndex, latestDistribution: dist19Synthetic });
  assert.deepEqual(adv18Other.criticalAdvisories, []);

  // Unscoped critical advisory (no affectsDistributions) matches Dist 16 as well.
  const adv16Unscoped = computeWhatsNew({
    decoded: decoded16,
    changelogIndex: { entries: [unscopedCritical] },
    latestDistribution: dist19Synthetic,
  });
  assert.equal(adv16Unscoped.criticalAdvisories.length, 1);
  assert.equal(adv16Unscoped.criticalAdvisories[0].affectsDistributions, null);

  // v1 build matches unscoped later critical fixes (including via alias/provider),
  // ignores affectsDistributions-scoped fixes and same-day notes.
  const v1Build = decodeBuildCode("0CC-000QW3"); // 2026-12-12, includes menu-favorites, softkey-pages
  const v1Unscoped = {
    date: "2026-12-15",
    section: "Fixed",
    source: "ft-891-patches",
    summary: "Critical fix for Menu Favorites.",
    mods: ["menu-favorites"],
    severity: "critical",
  };
  const v1Scoped = {
    ...v1Unscoped,
    summary: "Scoped to Dist 17-18 only.",
    affectsDistributions: [17, 18],
  };
  const v1SameDay = {
    ...v1Unscoped,
    date: "2026-12-12",
    summary: "Same-day critical note.",
  };
  const v1Adv = computeWhatsNew({
    decoded: v1Build,
    changelogIndex: { entries: [v1Unscoped, v1Scoped, v1SameDay] },
  });
  assert.equal(v1Adv.criticalAdvisories.length, 1);
  assert.equal(v1Adv.criticalAdvisories[0].entry, v1Unscoped);
  assert.deepEqual(v1Adv.criticalAdvisories[0].matchedMods.map(m => m.id), ["menu-favorites"]);

  // Shared provider critical fix resolves to affected installed consumers.
  const providerCritical = {
    date: "2026-12-16",
    section: "Fixed",
    source: "ft-891-patches",
    summary: "Critical Function Pages fix.",
    mods: ["function-pages"],
    distributionRevision: 2,
    severity: "critical",
  };
  const profAdv = providerUpdates(profiles, { entries: [providerCritical] });
  assert.equal(profAdv.criticalAdvisories.length, 1);
  assert.deepEqual(profAdv.criticalAdvisories[0].matchedMods.map(m => m.id), ["profiles"]);

  // Wildcard "*" critical fix matches patched builds with mods, not empty 0-mod stock builds.
  const wildcardCritical = {
    date: "2026-12-16",
    section: "Fixed",
    source: "ft-891-patches",
    summary: "Critical fix for all patched builds.",
    mods: ["*"],
    distributionRevision: 2,
    severity: "critical",
  };
  assert.equal(providerUpdates(profiles, { entries: [wildcardCritical] }).criticalAdvisories.length, 1);
  assert.equal(providerUpdates(stockV2, { entries: [wildcardCritical] }).criticalAdvisories.length, 0);
}
