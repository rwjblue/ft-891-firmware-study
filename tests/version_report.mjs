import assert from "node:assert/strict";
import { buildArtifactManifest, buildShareUrl, computeWhatsNew, decodeBuildCode, encodeBuildCode } from "../site/web/build_id.js";
import { RECOMMENDED_PATCH_IDS } from "../site/web/catalog.js";
import { compareRecommended, groupUpdates, noteText } from "../site/web/decoder_changes.js";
import { parseFlashPageQuery } from "../site/web/flash_ui.js";
import {
  catReport, decoderHref, manifestReport, parseVersionInput, parseVersionQuery, recipeLinks,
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
assert.deepEqual(recipeLinks(parseVersionInput("0CB-400000")), {});
assert.deepEqual(recipeLinks(parseVersionInput("VS2026-12-11,0000000,0CB-400000,;")), {});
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
assert.equal(recipeLinks(local).manual, "./mods.html?code=0CB-800003&view=manual");
assert.equal(recipeLinks(local).manualPdf, "./mods.html?code=0CB-800003&view=pdf");
assert.equal(recipeLinks(selection).manual, "./mods.html?mods=voltmeter&view=manual");
assert.equal(recipeLinks(selection).manualPdf, "./mods.html?mods=voltmeter&view=pdf");
assert.equal(flash(local).missingCustomPatch, true);
assert.throws(() => manifestReport({ ...manifest, bundleKind: "backup-only" }));
assert.throws(() => manifestReport({ ...manifest, mods: [] }));
assert.deepEqual(recipeLinks(manifestReport({ ...manifest, buildCode: "0CB-400000" })), {});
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
const { code: recommendedCode } = encodeBuildCode({ date: "2026-12-16", modIds: RECOMMENDED_PATCH_IDS });
assert.deepEqual(compare(recommendedCode), match);
assert.deepEqual(compare("0CG-00HZR7"), match); // Recommended without internal key-bus
assert.deepEqual(compare("0CG-80HZW7"), match); // custom files aren't catalog mods
assert.deepEqual(compare("0CG-00HVWQ"), { added: ["Per-Mode Soft Keys"], omitted: ["2-Page Soft Keys"] });
assert.deepEqual(compare("0CB-003ZWF+F3CA"), {
  added: ["WAIT Defer (opt-in)", "Smart ATAS Tune"], omitted: ["Mode & Sideband Select"],
});
const empty = compare("0CG-000000");
assert.deepEqual(empty.added, []);
assert.equal(empty.omitted.length, 12);
assert.ok(empty.omitted.includes("Voltmeter") && !empty.omitted.includes("[F]-Shift Layer"));
assert.deepEqual(compare("0CF-004040"), { added: ["Manual SWR Plot (retired)"], omitted: empty.omitted });
assert.deepEqual(compare("0CB-000010"), { added: ["IF-SHIFT Preserve"], omitted: empty.omitted });
assert.equal(compare("0CG-40HZW7"), null); // otherwise a match, but bit 27 is unknown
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
    { title: "2-Page Soft Keys", entries: [keys, assign] },
    { title: "Band Up/Down + 2-Page Soft Keys", entries: [shared] },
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
