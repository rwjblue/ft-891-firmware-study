import assert from "node:assert/strict";
import { test } from "node:test";

const { RECOMMENDED_PATCH_IDS } = await import(new URL("../site/web/catalog.js", import.meta.url).href);
const {
  CONTROL_ZONES,
  MENU_SECTIONS,
  buildControlGrammar,
  buildControlReference,
  buildFunctionReference,
  buildMenuAnnotations,
  buildMenuReference,
} = await import(new URL("../site/web/manual_controls.js", import.meta.url).href);
const {
  buildManualBook,
  buildOperatingLcdScene,
  describeManualBuild,
  parseManualPageQuery,
} = await import(new URL("../site/web/manual_chapters.js", import.meta.url).href);
const { renderSingleLcdSvg } = await import(new URL("../site/web/mod_previews.js", import.meta.url).href);

function collectSvgText(node: { textContent?: string; children?: unknown[] }): string[] {
  const out: string[] = [];
  if (node.textContent) out.push(node.textContent);
  for (const child of (node.children || []) as Array<{ textContent?: string; children?: unknown[] }>) {
    out.push(...collectSvgText(child));
  }
  return out;
}

function mockSvgDoc() {
  const create = (tag: string) => ({
    tag,
    attrs: {} as Record<string, string>,
    children: [] as unknown[],
    textContent: "",
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    appendChild(child: unknown) { this.children.push(child); return child; },
  });
  return {
    createElementNS: (_ns: string, tag: string) => create(tag),
    createElement: (tag: string) => create(tag),
  };
}

test("parseManualPageQuery defaults to Recommended and parses stock, mods, codes, diff, and errors", () => {
  const def = parseManualPageQuery("", "");
  assert.equal(def.mode, "recommended");
  assert.equal(def.queryError, "");
  assert.equal(def.highlightDiff, false);
  assert.deepEqual([...def.selectedIds], RECOMMENDED_PATCH_IDS);

  const stock = parseManualPageQuery("?preset=stock&diff=1", "#controls");
  assert.equal(stock.mode, "stock");
  assert.equal(stock.selectedIds.size, 0);
  assert.equal(stock.highlightDiff, true);
  assert.equal(stock.anchor, "controls");

  const custom = parseManualPageQuery("?mods=voltmeter,modekeys");
  assert.equal(custom.mode, "custom");
  assert.deepEqual([...custom.selectedIds], ["voltmeter", "modekeys"]);
  assert.equal(custom.queryError, "");

  const coded = parseManualPageQuery("?code=0CC-000QW3");
  assert.equal(coded.queryError, "");
  assert.ok(coded.decodedFromUrl);
  assert.equal(coded.decodedFromUrl.canonicalCode, "0CC-000QW3");
  assert.equal(coded.selectedIds.size, 9);

  const ambiguous = parseManualPageQuery("?code=0CC-000QW3&mods=voltmeter");
  assert.match(ambiguous.queryError, /ambiguous/i);
  assert.equal(ambiguous.mode, "recommended");

  const invalidCode = parseManualPageQuery("?code=not-a-code");
  assert.ok(invalidCode.queryError.length > 0);
  assert.equal(invalidCode.mode, "recommended");
});

test("buildControlReference synthesizes all 16 physical front-panel controls for Recommended, Stock, and opt-ins", () => {
  const rec = buildControlReference(RECOMMENDED_PATCH_IDS);
  assert.equal(rec.length, 16);
  const byId = Object.fromEntries(rec.map((c: { id: string }) => [c.id, c]));
  assert.deepEqual(
    CONTROL_ZONES.map((z: { id: string }) => z.id),
    ["under-lcd", "knobs", "top-edge"]
  );
  assert.equal(byId.f.modEnhanced, true);
  assert.match(byId.f.summary, /~2 s/);
  assert.equal(byId.a.label, "[A] Soft Key");
  assert.match(byId.a.summary, /1st LCD slot/);
  assert.equal(byId.b.label, "[B] Soft Key");
  assert.match(byId.b.summary, /2nd LCD slot/);
  assert.equal(byId.c.label, "[C] Soft Key");
  assert.match(byId.c.summary, /3rd LCD slot/);
  assert.equal(byId.clar.modEnhanced, true);
  assert.match(byId.clar.summary, /temporary XIT/i);
  assert.equal(byId.vm_write.modEnhanced, true);
  assert.match(byId.vm_write.summary, /SWR Audio Tone/i);
  assert.equal(byId.band.modEnhanced, true);
  assert.match(byId.band.summary, /FAST.*BAND/i);

  const stock = buildControlReference([]);
  assert.equal(stock.length, 16);
  assert.equal(stock.every((c: { modEnhanced: boolean }) => !c.modEnhanced), true);
  assert.match(stock.find((c: { id: string }) => c.id === "f").summary, /~1 s/);

  const optIns = buildControlReference(["atas-tune", "waitdefer", "us-60m-vfo", "modekeys"]);
  const optMap = Object.fromEntries(optIns.map((c: { id: string }) => [c.id, c]));
  assert.equal(optMap.vm.modEnhanced, true);
  assert.match(optMap.vm.summary, /ATAS-120A/);
  assert.equal(optMap.vfo.modEnhanced, true);
  assert.equal(optMap.a.modEnhanced, true);
  assert.match(optMap.a.role, /Per-Mode/i);
});

test("buildControlGrammar adapts [F] timing and Shift chords accurately", () => {
  const rec = buildControlGrammar(RECOMMENDED_PATCH_IDS);
  assert.equal(rec.fTiming.length, 3);
  assert.ok(rec.shiftChords.some((c: { action: string }) => /Menu Favorites/.test(c.action)));
  assert.ok(rec.shiftChords.some((c: { action: string }) => /Flip Soft-Key Page/.test(c.action)));
  assert.ok(rec.shiftChords.some((c: { action: string }) => /Shift MULTI/.test(c.action)));
  assert.ok(rec.shiftChords.some((c: { action: string }) => /SWR Audio Tone/.test(c.action)));
  assert.ok(rec.shiftChords.some((c: { action: string }) => /Band Down/.test(c.action)));

  const stock = buildControlGrammar([]);
  assert.equal(stock.fTiming.length, 2);
  assert.equal(stock.shiftChords.length, 0);
});

test("buildMenuReference covers all 159 numbered menus across 18 sections with build-aware annotations", () => {
  const recSections = buildMenuReference(RECOMMENDED_PATCH_IDS);
  assert.equal(recSections.length, MENU_SECTIONS.length);
  const totalMenus = recSections.reduce((sum: number, s: { items: unknown[] }) => sum + s.items.length, 0);
  assert.equal(totalMenus, 159);

  const recNotes = buildMenuAnnotations(RECOMMENDED_PATCH_IDS);
  for (const id of ["04-01", "04-04", "05-04", "05-18", "11-07", "14-01", "14-02", "14-03", "14-05", "16-01", "16-06", "18-01"]) {
    assert.ok(recNotes.has(id), `Expected Recommended annotation on Menu ${id}`);
  }
  assert.equal(recNotes.has("08-05"), false, "data-wide-default changes WDH, not Menu 08-05 DATA RX low cut");

  const stockNotes = buildMenuAnnotations([]);
  assert.equal(stockNotes.size, 0);
});

test("buildFunctionReference covers all 43 stock F-LIST items plus active MODS tools", () => {
  const rec = buildFunctionReference(RECOMMENDED_PATCH_IDS);
  assert.equal(rec.stockFunctions.length, 43);
  assert.deepEqual(
    rec.modsTools.map((t: { id: string }) => t.id),
    ["PROFL", "QTUNE", "PWR"]
  );

  const withSweep = buildFunctionReference([...RECOMMENDED_PATCH_IDS, "swr-sweep"]);
  assert.deepEqual(
    withSweep.modsTools.map((t: { id: string }) => t.id),
    ["PROFL", "QTUNE", "SWEEP", "PWR"]
  );

  const stock = buildFunctionReference([]);
  assert.equal(stock.stockFunctions.length, 43);
  assert.equal(stock.modsTools.length, 0);
});

test("buildManualBook and buildOperatingLcdScene produce coherent Recommended, Stock, and partial editions", () => {
  const recBook = buildManualBook(RECOMMENDED_PATCH_IDS);
  assert.equal(recBook.build.isRecommended, true);
  assert.equal(recBook.build.isStock, false);
  assert.equal(recBook.chapters.length, 3);
  assert.deepEqual(
    recBook.chapters.map((c: { id: string }) => c.id),
    ["tour", "controls", "reference"]
  );

  const recLcd = buildOperatingLcdScene(RECOMMENDED_PATCH_IDS);
  assert.equal(recLcd.rxScene.topRight, "13.8V");
  assert.equal(recLcd.txScene.secondMeterLabel, "SWR");
  const recTxSvg = renderSingleLcdSvg(mockSvgDoc(), recLcd.txScene, "Transmit (TX)", true);
  const recTxTexts = collectSvgText(recTxSvg);
  assert.ok(recTxTexts.includes("PO"), "Expected PO meter label in rendered TX SVG");
  assert.ok(recTxTexts.includes("SWR"), "Expected SWR second meter label in rendered TX SVG");
  assert.ok(recTxTexts.includes("13.4V"), "Expected live voltage in rendered TX SVG");

  const stockLcd = buildOperatingLcdScene([]);
  assert.equal(stockLcd.rxScene.topRight, "");
  assert.equal(stockLcd.txScene.secondMeterLabel, undefined);
  const stockTxSvg = renderSingleLcdSvg(mockSvgDoc(), stockLcd.txScene, "Transmit (TX)", false);
  const stockTxTexts = collectSvgText(stockTxSvg);
  assert.ok(stockTxTexts.includes("PO"));
  assert.equal(stockTxTexts.includes("SWR"), false);

  const partial = describeManualBuild(["voltmeter"], {
    decodedFromUrl: { canonicalCode: "0CB-800001", date: "2026-12-11", custom: true, unknownBits: [] },
  });
  assert.equal(partial.isPartial, true);
  assert.equal(partial.hasCustom, true);
  assert.equal(partial.buildCode, "0CB-800001");

  // Legacy build codes with retired features (e.g. swr-plot bit 17) must stay partial, never Stock
  const retiredQuery = parseManualPageQuery("?code=0CB-004000");
  assert.equal(retiredQuery.mode, "custom");
  assert.equal(retiredQuery.queryError, "");
  const retiredBuild = describeManualBuild([...retiredQuery.selectedIds], {
    decodedFromUrl: retiredQuery.decodedFromUrl,
  });
  assert.equal(retiredBuild.isStock, false);
  assert.equal(retiredBuild.isPartial, true);
  assert.deepEqual(retiredBuild.retiredMods, ["swr-plot"]);
});
