import assert from "node:assert/strict";
import { computeWhatsNew } from "../site/web/build_id.js";
import { groupUpdates, noteText } from "../site/web/decoder_changes.js";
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
for (const invalid of ["", "?;", "?mods=unknown", "?preset=default", "?target=main", "https://example.org", "VS2026-12-11,abcdefg,bad,voltmeter;", "0CB-000003+xxxx"]) {
  assert.throws(() => parseVersionInput(invalid));
}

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
