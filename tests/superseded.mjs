import assert from "node:assert/strict";
import { buildShareUrl, computeWhatsNew, decodeBuildCode, encodeBuildCode } from "../site/web/build_id.js";
import {
  ACTIVE_PRESETS, PATCH_BY_ID, PATCH_CATALOG, catalogChoices, catalogSelectionQuery,
  resolveSelectionFromQuery, togglePatchSelection, visibleConflicts,
} from "../site/web/catalog.js";
import { parseFlashPageQuery } from "../site/web/flash_ui.js";
import { formatCheatSheetText, getAllCatalogModIds } from "../site/web/mod_previews.js";
import { MODS_RECOMMENDED_IDS, parseModsPageQuery } from "../site/web/mods.js";
import { manifestReport, parseVersionInput, recipeLinks } from "../site/web/version_report.js";

const old = "ifshift_preserve";
const current = "band-filters";
const supersededIds = new Set(["quickdial_fine", "modekeys", "ifshift_preserve"]);
const named = ["voltmeter", "modekeys", old];
const search = href => new URL(href, "https://example.org").search;
const choices = PATCH_CATALOG.filter(m => !supersededIds.has(m.id));
assert.deepEqual(catalogChoices(), choices);
assert.deepEqual(getAllCatalogModIds(), choices.map(m => m.id));
assert.deepEqual(catalogChoices(supersededIds), PATCH_CATALOG);
assert.equal(PATCH_BY_ID[old].supersededBy, current);
assert.equal(PATCH_BY_ID["quickdial_fine"].supersededBy, "smart-quick-dial");
assert.equal(PATCH_BY_ID["modekeys"].supersededBy, "softkey-pages");
assert.deepEqual(visibleConflicts(PATCH_BY_ID[current], new Set()), []);
assert.deepEqual(visibleConflicts(PATCH_BY_ID[current], new Set([old])), [old]);
assert.deepEqual([PATCH_BY_ID[old].status, PATCH_BY_ID[current].status], ["bench", "bench"]);
assert.match(formatCheatSheetText([old]).replace(/\s+/g, " "), /SSB IF SHIFT.*Superseded by Per-Band Filters/);
assert.match(formatCheatSheetText([current]).replace(/\s+/g, " "), /XIT.*stock MAIN.*Service Alignment/);
assert.ok(ACTIVE_PRESETS.every(p => !p.patchIds.some(id => supersededIds.has(id))));
assert.ok(ACTIVE_PRESETS.find(p => p.id === "recommended").patchIds.includes(current));
assert.equal(ACTIVE_PRESETS.find(p => p.id === "recommended-modekeys"), undefined);
assert.ok(MODS_RECOMMENDED_IDS.includes(current));
assert.deepEqual([...parseFlashPageQuery("").selectedIds], [...MODS_RECOMMENDED_IDS]);
assert.deepEqual(parseModsPageQuery("?mod=" + old).selectedIds, new Set(MODS_RECOMMENDED_IDS));
assert.equal(parseModsPageQuery("", "#mod-" + old).modalModId, old);

// These are historical identities, not round trips through today's UI presets.
for (const [code, expected] of [
  ["0CC-000010", [old]], // bit 5
  ["0CC-000200", [current]], // bit 11
  ["0CC-00001K", ["voltmeter", "bandupdown", "modekeys", old]],
  ["0CC-00001H", named],
]) {
  const decoded = decodeBuildCode(code);
  assert.deepEqual(decoded.modIds, expected);
  assert.equal(encodeBuildCode({ date: decoded.date, modIds: expected }).code, code);
  const query = catalogSelectionQuery(expected);
  assert.deepEqual([...parseModsPageQuery(query).selectedIds], expected);
  assert.equal(search(buildShareUrl("https://example.org/flash.html", { modIds: expected })), "?" + query);
  for (const report of [parseVersionInput(code), manifestReport({ schemaVersion: 1, mods: expected, buildCode: code }),
    manifestReport({ schemaVersion: 1, mods: expected.map(id => ({ id })) })]) {
    const links = recipeLinks(report);
    assert.deepEqual([...parseFlashPageQuery(search(links.flash)).selectedIds], expected);
    assert.deepEqual([...resolveSelectionFromQuery(search(links.simulator)).patchIds], expected);
  }
}
for (const query of ["?preset=franco-proven", "?mods=" + named.join(",")]) {
  assert.deepEqual([...parseModsPageQuery(query).selectedIds], named);
  assert.deepEqual([...parseFlashPageQuery(query).selectedIds], named);
  assert.deepEqual([...resolveSelectionFromQuery(query).patchIds], named);
  assert.deepEqual(parseVersionInput(query).selection, named);
}

// Discovery ignores old bits, not the installed list or its changelog matches.
const entry = { date: "2026-12-12", mods: [old] };
const compare = modIds => computeWhatsNew({ decoded: { date: "2026-11-01", modIds }, changelogIndex: { entries: [entry] } });
assert.ok(!compare([]).newMods.some(m => m.id === old));
assert.deepEqual(compare([old]).installedMods, [PATCH_BY_ID[old]]);
assert.deepEqual(compare([old]).updatesAfterDate, [entry]);
assert.deepEqual(compare([old]).newMods.find(m => m.id === current).conflictsWith, [old]);
for (const [first, last] of [[old, current], [current, old]]) {
  const query = `?mods=${first},${last}`;
  assert.deepEqual(togglePatchSelection(new Set([first]), last, true).nextIds, new Set([last]));
  assert.deepEqual(parseFlashPageQuery(query).selectedIds, new Set([last]));
  assert.deepEqual(parseModsPageQuery(query).selectedIds, new Set([last]));
  assert.match(parseModsPageQuery(query).note, /Swapped out/);
}
assert.deepEqual(recipeLinks(manifestReport({ schemaVersion: 1, mods: [old, current] })), {});
assert.deepEqual(recipeLinks(parseVersionInput("0CC-000210")), {});
assert.match(parseFlashPageQuery("?code=0CC-000210").queryError, /conflicts/);
