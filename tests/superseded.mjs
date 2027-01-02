import assert from "node:assert/strict";
import { buildShareUrl, computeWhatsNew, decodeBuildCode, encodeBuildCode } from "../site/web/build_id.js";
import {
  ACTIVE_PRESETS, DISTRIBUTION_PRESETS, HISTORICAL_PRESETS, PATCH_BY_ID, PATCH_CATALOG, RETIRED_BUILD_MODS,
  catalogChoices, catalogSelectionQuery, resolveSelectionFromQuery, togglePatchSelection, visibleConflicts,
} from "../site/web/catalog.js";
import { parseFlashPageQuery } from "../site/web/flash_ui.js";
import { formatCheatSheetText, getAllCatalogModIds } from "../site/web/mod_previews.js";
import { MODS_RECOMMENDED_IDS, parseModsPageQuery } from "../site/web/mods.js";
import { patchEvidence } from "../site/web/patch_evidence.js";
import { manifestReport, parseVersionInput, recipeLinks } from "../site/web/version_report.js";

const retired = "ifshift_preserve";
const replacement = "band-filters";
const superseded = "modekeys";
const supersededTarget = "softkey-pages";
const supersededIds = new Set(["bandupdown", "quickdial_fine", "modekeys", "eq"]);
const search = href => new URL(href, "https://example.org").search;

// Active discovery hides superseded mods and completely excludes retired mods.
const choices = PATCH_CATALOG.filter(m => !supersededIds.has(m.id));
assert.deepEqual(catalogChoices(), choices);
assert.deepEqual(getAllCatalogModIds(), choices.map(m => m.id));
assert.deepEqual(catalogChoices(supersededIds), PATCH_CATALOG);
assert.equal(PATCH_BY_ID[retired], undefined);
assert.equal(PATCH_BY_ID["bandupdown"].supersededBy, "band-key");
assert.equal(PATCH_BY_ID["quickdial_fine"].supersededBy, "smart-quick-dial");
assert.equal(PATCH_BY_ID[superseded].supersededBy, supersededTarget);
assert.equal(PATCH_BY_ID["eq"].supersededBy, "rx-eq");
assert.deepEqual(visibleConflicts(PATCH_BY_ID[supersededTarget], new Set()), []);
assert.deepEqual(visibleConflicts(PATCH_BY_ID[supersededTarget], new Set([superseded])), [superseded]);
assert.deepEqual(visibleConflicts(PATCH_BY_ID[replacement], new Set()), []);
assert.deepEqual([patchEvidence(retired, "3.1").status, PATCH_BY_ID[replacement].status], ["bench", "bench"]);
assert.match(formatCheatSheetText([superseded]).replace(/\s+/g, " "), /Superseded by Hybrid Soft Keys/);
assert.match(formatCheatSheetText([replacement]).replace(/\s+/g, " "), /XIT.*19-06.*Service Alignment/);

// Active presets stay clean; recommended and rwjblue-suite stay active; recommended-modekeys was retired in Dist 31; franco-proven is historical.
assert.ok(ACTIVE_PRESETS.every(p => !p.patchIds.some(id => supersededIds.has(id) || id === retired)));
assert.ok(ACTIVE_PRESETS.find(p => p.id === "recommended").patchIds.includes(replacement));
assert.ok(ACTIVE_PRESETS.find(p => p.id === "rwjblue-suite").patchIds.includes(replacement));
assert.equal(ACTIVE_PRESETS.find(p => p.id === "recommended-modekeys"), undefined);
assert.equal(DISTRIBUTION_PRESETS.find(p => p.id === "recommended-modekeys"), undefined);
assert.deepEqual(
  resolveSelectionFromQuery("?preset=recommended-modekeys").patchIds,
  new Set(ACTIVE_PRESETS.find(p => p.id === "recommended").patchIds),
);
assert.equal(DISTRIBUTION_PRESETS.find(p => p.id === "franco-proven"), undefined);
assert.deepEqual(HISTORICAL_PRESETS.find(p => p.id === "franco-proven").patchIds, ["voltmeter", "modekeys", retired]);
assert.ok(MODS_RECOMMENDED_IDS.includes(replacement));
assert.deepEqual([...parseFlashPageQuery("").selectedIds], [...MODS_RECOMMENDED_IDS]);

// Superseded mods remain selectable through explicit legacy links and codes.
assert.deepEqual(parseModsPageQuery("?mod=" + superseded).selectedIds, new Set(MODS_RECOMMENDED_IDS));
assert.equal(parseModsPageQuery("", "#mod-" + superseded).modalModId, superseded);
for (const [code, expected] of [
  ["0CC-00000G", [superseded]], // bit 4
  ["0CC-000200", [replacement]], // bit 11
  ["0CC-00000K", ["voltmeter", "bandupdown", superseded]],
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

// Retired IF-SHIFT / WIDTH Preserve: bit 5, ID, addedDate, MAIN board, evidence & changelog preserved; rebuilds blocked.
const retiredEntry = RETIRED_BUILD_MODS.find(m => m.id === retired);
assert.equal(retiredEntry.bitIndex, 5);
assert.equal(retiredEntry.addedDate, "2026-11-27");
assert.deepEqual(retiredEntry.boards, ["Main"]);
assert.equal(retiredEntry.replacedBy, replacement);
assert.equal(PATCH_BY_ID[replacement].bitIndex, 11);

for (const [code, expected] of [
  ["0CC-000010", [retired]], // bit 5
  ["0CC-00001K", ["voltmeter", "bandupdown", "modekeys", retired]],
  ["0CC-00001H", ["voltmeter", "modekeys", retired]],
]) {
  const decoded = decodeBuildCode(code);
  assert.deepEqual(decoded.modIds, expected);
  assert.throws(() => encodeBuildCode({ date: decoded.date, modIds: expected }), /is retired/);
  assert.throws(() => catalogSelectionQuery(expected), /IF-SHIFT Preserve \(retired\)/);
  for (const report of [parseVersionInput(code), manifestReport({ schemaVersion: 1, mods: expected, buildCode: code }),
    manifestReport({ schemaVersion: 1, mods: expected.map(id => ({ id, version: id === retired ? "3.1" : "1.0" })) })]) {
    assert.deepEqual(recipeLinks(report), {});
  }
  const flash = parseFlashPageQuery(`?code=${code}`);
  assert.equal(flash.selectedIds.size, 0);
  assert.equal(flash.mode, "patched");
  assert.match(flash.queryError, /IF-SHIFT Preserve \(retired\)/);
  assert.match(flash.queryError, /Per-Band Filters/);
  const mods = parseModsPageQuery(`?code=${code}`);
  assert.equal(mods.selectedIds.size, 0);
  assert.match(mods.error, /IF-SHIFT Preserve \(retired\)/);
}

// Legacy detail links do not open a modal or select the retired mod, and explain the retirement.
for (const [qs, hash] of [[`?mod=${retired}`, ""], ["", `#mod-${retired}`]]) {
  const detail = parseModsPageQuery(qs, hash);
  assert.equal(detail.modalModId, "");
  assert.match(detail.note, /IF-SHIFT Preserve \(retired\)/);
  assert.match(detail.note, /Per-Band Filters/);
}

// Legacy preset and mixed selection links explain the retirement and never fall back to Recommended or stock.
for (const query of [
  "?preset=franco-proven",
  `?mods=${retired}`,
  `?mods=voltmeter,modekeys,${retired}`,
  `?mods=${retired},${replacement}`,
  `?mods=${replacement},${retired}`,
]) {
  const mods = parseModsPageQuery(query);
  assert.equal(mods.selectedIds.size, 0, query);
  assert.match(mods.error, /IF-SHIFT Preserve \(retired\)/, query);
  assert.match(mods.error, /Per-Band Filters/, query);
  const flash = parseFlashPageQuery(query);
  assert.equal(flash.selectedIds.size, 0, query);
  assert.equal(flash.mode, "patched", query);
  assert.match(flash.queryError, /IF-SHIFT Preserve \(retired\)/, query);
  const sim = resolveSelectionFromQuery(query);
  assert.equal(sim.patchIds.size, 0, query);
  assert.match(sim.error, /IF-SHIFT Preserve \(retired\)/, query);
  assert.throws(() => parseVersionInput(query), /IF-SHIFT Preserve \(retired\)/, query);
}

// Discovery ignores retired bits, while installed list, changelog matches, and conflict hints remain intact.
const entry = { date: "2026-12-12", mods: [retired] };
const compare = modIds => computeWhatsNew({ decoded: { date: "2026-11-01", modIds }, changelogIndex: { entries: [entry] } });
assert.ok(!compare([]).newMods.some(m => m.id === retired));
assert.deepEqual(compare([retired]).installedMods, [retiredEntry]);
assert.deepEqual(compare([retired]).updatesAfterDate, [entry]);
assert.deepEqual(compare([retired]).newMods.find(m => m.id === replacement).conflictsWith, [retired]);

// Active superseded conflict swap (modekeys <-> softkey-pages) still swaps cleanly in either direction.
for (const [first, last] of [[superseded, supersededTarget], [supersededTarget, superseded]]) {
  const query = `?mods=${first},${last}`;
  const expected = last === supersededTarget ? new Set(["key-bus", last]) : new Set([last]);
  assert.deepEqual(togglePatchSelection(new Set([first]), last, true).nextIds, expected);
  assert.deepEqual(parseFlashPageQuery(query).selectedIds, expected);
  assert.deepEqual(parseModsPageQuery(query).selectedIds, expected);
  assert.match(parseModsPageQuery(query).note, /Swapped out/);
}
assert.deepEqual(recipeLinks(manifestReport({ schemaVersion: 1, mods: [superseded, "key-bus", supersededTarget] })), {});
assert.deepEqual(recipeLinks(parseVersionInput("0CC-00044G")), {});
assert.match(parseFlashPageQuery("?code=0CC-00044G").queryError, /conflicts/);
assert.deepEqual(recipeLinks(manifestReport({ schemaVersion: 1, mods: [retired, replacement] })), {});
assert.deepEqual(recipeLinks(parseVersionInput("0CC-000210")), {});
assert.match(parseFlashPageQuery("?code=0CC-000210").queryError, /IF-SHIFT Preserve \(retired\)/);

// Transitive requirement conflicts: enabling an item whose required dependency conflicts with
// an already-selected choice (e.g. eq -> requires bandupdown -> conflicts band-key) swaps out
// the conflicting choice and cascade-disables anything that depended on the swapped-out choice.
{
  const syntheticCatalog = {
    "keyhook-chain": { id: "keyhook-chain", shortName: "Key-Hook Chain", internal: true, simulatable: true, requires: [], conflicts: [] },
    "bandupdown": { id: "bandupdown", shortName: "Band Up/Down", simulatable: true, requires: ["keyhook-chain"], conflicts: ["band-key"] },
    "band-key": { id: "band-key", shortName: "Band Key Mode", simulatable: true, requires: [], conflicts: ["bandupdown"] },
    "band-key-addon": { id: "band-key-addon", shortName: "Band Key Add-on", simulatable: true, requires: ["band-key"], conflicts: [] },
    "eq": { id: "eq", shortName: "RX Audio EQ", simulatable: false, requires: ["keyhook-chain", "bandupdown"], conflicts: ["scope"] },
    "scope": { id: "scope", shortName: "DSP Scope", simulatable: false, requires: [], conflicts: ["eq"] },
  };
  const res = togglePatchSelection(
    new Set(["band-key", "band-key-addon"]),
    "eq",
    true,
    { includeNonSimulatable: true, patchById: syntheticCatalog },
  );
  assert.deepEqual(res.nextIds, new Set(["keyhook-chain", "bandupdown", "eq"]));
  assert.ok(res.notes.some((n) => /Also enabled required Band Up\/Down/.test(n)));
  assert.ok(res.notes.some((n) => /Swapped out Band Key Mode/.test(n)));
  assert.ok(res.notes.some((n) => /Also disabled Band Key Add-on/.test(n)));

  // Disabling bandupdown transitively disables eq too.
  const disabled = togglePatchSelection(
    res.nextIds,
    "bandupdown",
    false,
    { includeNonSimulatable: true, patchById: syntheticCatalog },
  );
  assert.deepEqual(disabled.nextIds, new Set());
  assert.ok(disabled.notes.some((n) => /Also disabled RX Audio EQ/.test(n)));
}
