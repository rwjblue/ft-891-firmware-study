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
const {
  SAVED_PRESET_PREFIXES,
  listSavedBrowserPresets,
  parseCockpitPreset,
} = await import(new URL("../site/web/manual_cockpit.js", import.meta.url).href);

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
  assert.equal(byId.vm_write.modEnhanced, false);
  assert.equal(byId.vm.modEnhanced, false);
  assert.equal(byId.band.modEnhanced, true);
  assert.match(byId.band.summary, /PICKER, default.*UP-DN.*19-05/);

  const stock = buildControlReference([]);
  assert.equal(stock.length, 16);
  assert.equal(stock.every((c: { modEnhanced: boolean }) => !c.modEnhanced), true);
  assert.match(stock.find((c: { id: string }) => c.id === "f").summary, /~1 s/);

  const optIns = buildControlReference(["atas-tune", "waitdefer", "us-60m-vfo", "modekeys"]);
  const optMap = Object.fromEntries(optIns.map((c: { id: string }) => [c.id, c]));
  assert.equal(optMap.vm.modEnhanced, false);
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
  assert.ok(rec.shiftChords.some((c: { action: string }) => /Band Down/.test(c.action)));
  assert.equal(rec.shiftChords.some((c: { action: string }) => /SWR Audio Tone|ATAS/.test(c.action)), false);

  const stock = buildControlGrammar([]);
  assert.equal(stock.fTiming.length, 2);
  assert.equal(stock.shiftChords.length, 0);
});

test("buildMenuReference covers all 159 stock menus plus Group 19 MODS with build-aware annotations", () => {
  const recSections = buildMenuReference(RECOMMENDED_PATCH_IDS);
  assert.equal(recSections.length, MENU_SECTIONS.length + 1);
  const stockCount = recSections.slice(0, MENU_SECTIONS.length).reduce((sum: number, s: { items: unknown[] }) => sum + s.items.length, 0);
  assert.equal(stockCount, 159);
  const group19 = recSections[recSections.length - 1];
  assert.equal(group19.id, "19");
  assert.deepEqual(
    group19.items.map((i: { id: string }) => i.id),
    ["19-02", "19-03", "19-04", "19-05", "19-06", "19-07", "19-08", "19-09", "19-11", "19-12", "19-14", "19-18", "19-19"]
  );
  const bandKey = group19.items.find((item: { id: string }) => item.id === "19-05");
  assert.equal(bandKey.defaultLabel, "PICKER");
  assert.equal(bandKey.cat, "EX1905");

  const recNotes = buildMenuAnnotations(RECOMMENDED_PATCH_IDS);
  for (const id of ["02-02", "02-03", "02-04", "04-01", "05-04", "05-18", "07-09", "11-07", "14-01", "14-02", "14-03", "14-05", "16-01", "16-06", "16-15", "18-01"]) {
    assert.ok(recNotes.has(id), `Expected Recommended annotation on Menu ${id}`);
  }
  assert.equal(recNotes.has("04-04"), false, "voice-memory-repeat 1.2.0 uses Menus 19-18/19-19 instead of stock 04-04");
  assert.equal(recNotes.has("08-05"), false, "data-wide-default changes WDH, not Menu 08-05 DATA RX low cut");

  const stockNotes = buildMenuAnnotations([]);
  assert.equal(stockNotes.size, 0);
});

test("buildMenuReference and buildManualBook append build-filtered Group 19 MODS when Menu Bus is active", () => {
  // Stock build omits Group 19 completely even when menuBusEnabled is true
  const stockSections = buildMenuReference([], { menuBusEnabled: true });
  assert.equal(stockSections.length, MENU_SECTIONS.length);
  assert.equal(stockSections.some((s: { id: string }) => s.id === "19"), false);

  // Active Menu Bus build includes only installed consumer mods' 19-XX entries
  const activeSections = buildMenuReference(["atas-tune", "eco-dim"], { menuBusEnabled: true });
  assert.equal(activeSections.length, MENU_SECTIONS.length + 1);
  const group19 = activeSections[activeSections.length - 1];
  assert.equal(group19.id, "19");
  assert.equal(group19.isCustom, true);
  assert.deepEqual(
    group19.items.map((i: { id: string; cat: string; modId: string }) => [i.id, i.cat, i.modId]),
    [
      ["19-01", "EX1901", "atas-tune"],
      ["19-04", "EX1904", "eco-dim"],
    ]
  );
  assert.match(group19.items[0].valueText, /<=1\.5.*MIN DIP/);
  assert.equal(group19.items[0].catSyntax, "EX1901; / EX19010;–EX19014;");
  assert.equal(group19.items[1].catSyntax, "EX1904; / EX19040;–EX19044;");

  const tune = buildMenuReference(["quick-tune"], { menuBusEnabled: true }).at(-1);
  assert.deepEqual(tune.items.map((row: { id: string; catSyntax: string }) => [row.id, row.catSyntax]), [
    ["19-11", "EX1911; / EX191105;–EX191110;"],
    ["19-12", "EX1912; / EX19120;–EX19128;"],
  ]);
  assert.match(tune.items[1].valueText, /2s.*30s.*AUTO/);

  const dist21Menus = buildMenuReference(["vfo-accel", "smart-cw-bkin", "meter-avg"], { menuBusEnabled: true }).at(-1);
  assert.deepEqual(
    dist21Menus.items.map((row: { id: string; cat: string; modId: string; catSyntax: string }) => [
      row.id,
      row.cat,
      row.modId,
      row.catSyntax,
    ]),
    [
      ["19-15", "EX1915", "vfo-accel", "EX1915; / EX19150;–EX19151;"],
      ["19-17", "EX1917", "meter-avg", "EX1917; / EX19170;–EX19172;"],
    ]
  );

  const dist27Menus = buildMenuReference(["wspr-beacon", "sotamat"], { menuBusEnabled: true }).at(-1);
  assert.deepEqual(
    dist27Menus.items.map((row: { id: string; cat: string; modId: string }) => [row.id, row.cat, row.modId]),
    [
      ["19-20", "EX1920", "wspr-beacon"],
      ["19-21", "EX1921", "wspr-beacon"],
      ["19-22", "EX1922", "wspr-beacon"],
      ["19-23", "EX1923", "wspr-beacon"],
      ["19-24", "EX1924", "wspr-beacon"],
      ["19-25", "EX1925", "wspr-beacon"],
      ["19-26", "EX1926", "wspr-beacon"],
      ["19-27", "EX1927", "sotamat"],
      ["19-28", "EX1928", "sotamat"],
      ["19-29", "EX1929", "sotamat"],
      ["19-30", "EX1930", "sotamat"],
    ]
  );

  const dist31Menus = buildMenuReference(["rx-eq"], { menuBusEnabled: true }).at(-1);
  assert.deepEqual(
    dist31Menus.items.map((row: { id: string; cat: string; modId: string; catSyntax: string }) => [row.id, row.cat, row.modId, row.catSyntax]),
    [["19-31", "EX1931", "rx-eq", "EX1931; / EX19310;–EX19315;"]],
  );

  const dist32Menus = buildMenuReference(["fm-smeter", "cw-wpm-badge"], { menuBusEnabled: true }).at(-1);
  assert.deepEqual(
    dist32Menus.items.map((row: { id: string; cat: string; modId: string; catSyntax: string }) => [row.id, row.cat, row.modId, row.catSyntax]),
    [
      ["19-32", "EX1932", "fm-smeter", "EX1932; / EX19320;–EX19321;"],
      ["19-33", "EX1933", "cw-wpm-badge", "EX1933; / EX19330;–EX19331;"],
    ],
  );

  // Book heading and CAT chapter dynamically reflect Group 19 items
  const book = buildManualBook(["atas-tune", "eco-dim"], { menuBusEnabled: true });
  const refCh = book.chapters.find((c: { id: string }) => c.id === "reference");
  assert.match(refCh.sections[0].title, /01-01 – 19-04/);
  const catCh = book.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  const catExt = catCh.sections.find((s: { id: string }) => s.id === "cat-extensions");
  assert.ok(catExt.table.rows.some((r: string[]) => r[0] === "EX1901;–EX1904;"));

  // Read-only 3-digit integer formatting
  const syntheticSections = buildMenuReference(["demo-ro"], {
    menuBusEnabled: true,
    menuBusItems: [
      {
        menu: "19-96",
        slot: 95,
        cat: "EX1996",
        catWidth: 3,
        modId: "demo-ro",
        path: "patches/demo-ro/patch.toml",
        title: "DEMO RO",
        kind: "int",
        default: 42,
        min: 0,
        max: 255,
        step: 1,
        unit: "ms",
        readOnly: true,
        vfoRefresh: false,
        summary: "Read-only counter.",
      },
    ],
  });
  const roItem = syntheticSections[syntheticSections.length - 1].items[0];
  assert.equal(roItem.readOnly, true);
  assert.equal(roItem.catSyntax, "EX1996; (read-only)");
  assert.match(roItem.valueText, /0–255 ms.*default 42 ms · read-only/);
});

test("buildFunctionReference covers all 43 stock F-LIST items plus active MODS tools", () => {
  const rec = buildFunctionReference(RECOMMENDED_PATCH_IDS);
  assert.equal(rec.stockFunctions.length, 43);
  assert.deepEqual(
    rec.modsTools.map((t: { id: string }) => t.id),
    ["PROFL", "QTUNE", "SWEEP", "PWR"]
  );

  const withoutSweep = buildFunctionReference(RECOMMENDED_PATCH_IDS.filter((id: string) => id !== "swr-sweep"));
  assert.deepEqual(
    withoutSweep.modsTools.map((t: { id: string }) => t.id),
    ["PROFL", "QTUNE", "PWR"]
  );

  const stock = buildFunctionReference([]);
  assert.equal(stock.stockFunctions.length, 43);
  assert.equal(stock.modsTools.length, 0);
});

test("buildManualBook and buildOperatingLcdScene produce coherent Recommended, Stock, and partial editions", () => {
  const recBook = buildManualBook(RECOMMENDED_PATCH_IDS);
  assert.equal(recBook.build.isRecommended, true);
  assert.equal(recBook.build.isStock, false);
  assert.equal(recBook.chapters.length, 9);
  assert.deepEqual(
    recBook.chapters.map((c: { id: string }) => c.id),
    [
      "tour",
      "controls",
      "basic-operation",
      "receiver",
      "antennas-metering",
      "playbooks",
      "profiles-presets",
      "cat-panadapter",
      "reference",
    ]
  );

  // Verify Chapter 6 includes dedicated POTA Activator playbooks by mode
  const playbooks = recBook.chapters.find((c: { id: string }) => c.id === "playbooks");
  const playbookIds = playbooks.sections.map((s: { id: string }) => s.id);
  assert.ok(playbookIds.includes("playbook-pota-cw"));
  assert.ok(playbookIds.includes("playbook-pota-ssb"));
  assert.ok(playbookIds.includes("playbook-pota-digital"));

  const potaCw = playbooks.sections.find((s: { id: string }) => s.id === "playbook-pota-cw");
  const potaCwText = [potaCw.intro, ...potaCw.steps.map((s: { title: string; detail: string }) => `${s.title} ${s.detail}`)].join(" ");
  assert.match(potaCwText, /CW memories|CH1/i);
  assert.match(potaCwText, /ZIN/i);

  // Verify Chapter 7 Operating Profiles documents profile-local vs. station-global categories and rationale,
  // accurately matching the shipped profiles version (0.3.3 keeps 02-xx global; 1.1.0+ enables profile-local dimmers).
  const recProfilesCh = recBook.chapters.find((c: { id: string }) => c.id === "profiles-presets");
  const recProfilesSec = recProfilesCh.sections.find((s: { id: string }) => s.id === "profiles-on-radio");
  assert.ok(recProfilesSec.table, "Expected global vs. profile-local settings table when profiles is active");
  const recProfilesText = JSON.stringify(recProfilesSec);
  assert.match(recProfilesText, /02-03 LCD DIMMER/);
  assert.match(recProfilesText, /02-02 KEY BACKLIT/);
  assert.match(recProfilesText, /02-04 TX\/BUSY LED/);
  assert.match(recProfilesText, /02-01 LCD CONTRAST/);
  assert.match(recProfilesText, /05-17 REF FREQ ADJ/);
  assert.match(recProfilesText, /05-06 CAT RATE/);
  assert.match(recProfilesText, /Station-global \(protected\)/);

  const v03Book = buildManualBook(RECOMMENDED_PATCH_IDS, { profilesVersion: "0.3.3" });
  const v03ProfilesSec = v03Book.chapters
    .find((c: { id: string }) => c.id === "profiles-presets")
    .sections.find((s: { id: string }) => s.id === "profiles-on-radio");
  assert.doesNotMatch(v03ProfilesSec.intro, /Day\/Night/);
  assert.match(JSON.stringify(v03ProfilesSec), /Station-global \(shipped 0\.3\.3\)/);

  const v11Book = buildManualBook(RECOMMENDED_PATCH_IDS, { profilesVersion: "1.1.0" });
  const v11ProfilesSec = v11Book.chapters
    .find((c: { id: string }) => c.id === "profiles-presets")
    .sections.find((s: { id: string }) => s.id === "profiles-on-radio");
  assert.match(v11ProfilesSec.intro, /Day\/Night/);
  assert.match(JSON.stringify(v11ProfilesSec), /Profile-local \(1\.1\.0\+\)/);

  // Profiles without band-filters must not promise per-band filter preservation across band changes
  const profilesOnlySec = buildManualBook(["profiles"]).chapters
    .find((c: { id: string }) => c.id === "profiles-presets")
    .sections.find((s: { id: string }) => s.id === "profiles-on-radio");
  const profilesOnlyText = JSON.stringify(profilesOnlySec);
  assert.match(profilesOnlyText, /Not saved by profiles/);
  assert.doesNotMatch(profilesOnlyText, /Stock \/ band-filters/);

  // Verify Stock edition adapts playbooks & CAT extensions cleanly
  const stockBook = buildManualBook([]);
  assert.equal(stockBook.chapters.length, 9);
  const stockProfilesCh = stockBook.chapters.find((c: { id: string }) => c.id === "profiles-presets");
  const stockProfilesSec = stockProfilesCh.sections.find((s: { id: string }) => s.id === "profiles-on-radio");
  assert.equal(stockProfilesSec.table, null);
  const stockCat = stockBook.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  const stockCatCmds = stockCat.sections[1].table.rows.map((r: string[]) => r[0]);
  assert.deepEqual(stockCatCmds, ["VS;"]);

  const recCat = recBook.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  const recCatCmds = recCat.sections[1].table.rows.map((r: string[]) => r[0]);
  assert.ok(recCatCmds.includes("RM8;"));
  assert.ok(recCatCmds.includes("FK…;"));
  assert.ok(recCatCmds.includes("EX14010;–EX14016;"));

  // Custom build with Hybrid Soft Keys alone must not advertise FK CAT, QTUNE/PWR, or Shift MULTI
  const pagesOnlyBook = buildManualBook(["key-bus", "softkey-pages"]);
  const pagesOnlyCat = pagesOnlyBook.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  const pagesOnlyCatCmds = pagesOnlyCat.sections[1].table.rows.map((r: string[]) => r[0]);
  assert.equal(pagesOnlyCatCmds.includes("FK…;"), false);
  const pagesOnlyPlaybooks = pagesOnlyBook.chapters.find((c: { id: string }) => c.id === "playbooks");
  const pagesOnlyPotaSsb = pagesOnlyPlaybooks.sections.find((s: { id: string }) => s.id === "playbook-pota-ssb");
  const pagesOnlyPotaSsbText = JSON.stringify(pagesOnlyPotaSsb);
  assert.doesNotMatch(pagesOnlyPotaSsbText, /QTUNE|\[F\] \+ turn MULTI|MODS → PWR|\[[ABC]\] PWR/);
  assert.match(pagesOnlyPotaSsbText, /Menu 16-01/);
  const pagesOnlyPotaCw = pagesOnlyPlaybooks.sections.find((s: { id: string }) => s.id === "playbook-pota-cw");
  const pagesOnlyPotaCwText = JSON.stringify(pagesOnlyPotaCw);
  assert.doesNotMatch(pagesOnlyPotaCwText, /QTUNE|\[F\] \+ turn MULTI|MODS → PWR|\[[ABC]\] PWR/);

  // Adding Menu Favorites exposes FK…; in Chapter 8
  const favPagesBook = buildManualBook(["key-bus", "softkey-pages", "menu-favorites"]);
  const favPagesCat = favPagesBook.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  assert.ok(favPagesCat.sections[1].table.rows.some((r: string[]) => r[0] === "FK…;"));

  // Custom build with SWR Sweep must preserve bench-only / shielded-load restrictions
  const sweepBook = buildManualBook(["swr-sweep"]);
  const sweepAnt = sweepBook.chapters.find((c: { id: string }) => c.id === "antennas-metering");
  const sweepText = JSON.stringify(sweepAnt);
  assert.match(sweepText, /NOT for on-air use/i);
  assert.match(sweepText, /shielded load/i);
  assert.match(sweepText, /41 frequencies/i);
  assert.match(sweepText, /40–200 kHz/);
  assert.doesNotMatch(JSON.stringify(sweepBook), /DS01/);
  assert.match(JSON.stringify(buildManualBook(["cat-dvs-upload"])), /DS01.*Never downgrade/);
  assert.match(JSON.stringify(buildManualBook(["cessb"])), /19-13.*CESSB.*EX1913/);
  assert.match(JSON.stringify(buildManualBook(["cw-decode"])), /19-10.*CW DECODE.*EX1910/);
  assert.match(JSON.stringify(buildManualBook(["true-ipo"])), /True IPO.*RL1001/);
  assert.match(JSON.stringify(buildManualBook(["dual-tx-meter"])), /19-14.*DUAL TX MTR.*EX1914/);
  assert.match(JSON.stringify(buildManualBook(["scope-band-switch"])), /13\.9.*33\.0 MHz/);
  assert.match(JSON.stringify(buildManualBook(["ctcss-lpf-sync"])), /127\.3.*131\.8 Hz.*PD2/);
  assert.match(JSON.stringify(buildManualBook(["cat-queue-sync"])), /dequeue.*SCI4/i);
  assert.match(JSON.stringify(buildManualBook(["smart-cw-bkin"])), /07-09.*EX0709/);
  assert.match(JSON.stringify(buildManualBook(["meter-avg"])), /19-17.*METER AVG.*EX1917/);
  assert.match(JSON.stringify(buildManualBook(["vfo-accel"])), /19-15.*VFO ACCEL.*EX1915/);
  assert.match(JSON.stringify(buildManualBook(["voice-memory-repeat"])), /19-18.*VMR DELAY.*EX1918.*19-19.*VMR REPEATS.*EX1919/);
  assert.match(JSON.stringify(buildManualBook(["voice-memory-repeat"])), /FH-2/);
  const wsprBookText = JSON.stringify(buildManualBook(["wspr-beacon"]));
  assert.match(wsprBookText, /BM; \/ BMC/);
  assert.match(wsprBookText, /19-20.*WSPR PWR.*EX1920/);
  assert.match(wsprBookText, /19-26.*WSPR TUNE.*EX1926/);
  const smatBookText = JSON.stringify(buildManualBook(["sotamat"]));
  assert.match(smatBookText, /SF; \/ SF1/);
  assert.match(smatBookText, /19-27.*SMAT PWR.*EX1927/);
  assert.match(smatBookText, /19-30.*SMAT TUNE.*EX1930/);

  // Distribution 21–23 mods integrate cleanly into chapter playbooks, controls, and stock menu annotations
  const dist21Book = buildManualBook(["vfo-accel", "smart-cw-bkin", "meter-avg", "cat-queue-sync"]);
  const dist21Basic = dist21Book.chapters.find((c: { id: string }) => c.id === "basic-operation");
  assert.match(JSON.stringify(dist21Basic), /19-15 VFO ACCEL/);
  const dist21Ant = dist21Book.chapters.find((c: { id: string }) => c.id === "antennas-metering");
  assert.match(JSON.stringify(dist21Ant), /19-17 METER AVG/);
  const dist21Play = dist21Book.chapters.find((c: { id: string }) => c.id === "playbooks");
  assert.match(JSON.stringify(dist21Play), /Menu 07-09 CW BK-IN DELAY/);
  const dist21Cat = dist21Book.chapters.find((c: { id: string }) => c.id === "cat-panadapter");
  assert.match(JSON.stringify(dist21Cat), /CAT RX Queue Interrupt-Race Fix/);
  const dist21Controls = buildControlReference(["vfo-accel"]);
  const mainDial = dist21Controls.find((c: { id: string }) => c.id === "vfo");
  assert.ok(mainDial.touchingMods.includes("vfo-accel"));
  for (const ctrl of dist21Controls) {
    assert.ok(
      ctrl.tips.every((tip: unknown) => typeof tip === "string" && tip.length > 0),
      `Control ${ctrl.id} must only contain string tips`,
    );
  }
  const dist21MenuNotes = buildMenuAnnotations(["vfo-accel", "smart-cw-bkin", "meter-avg"]);
  assert.ok(dist21MenuNotes.get("02-05")?.some((n: { modId: string }) => n.modId === "meter-avg"));
  assert.ok(dist21MenuNotes.get("07-09")?.some((n: { modId: string }) => n.modId === "smart-cw-bkin"));
  assert.ok(dist21MenuNotes.get("14-02")?.some((n: { modId: string }) => n.modId === "vfo-accel"));
  assert.ok(dist21MenuNotes.get("14-05")?.some((n: { modId: string }) => n.modId === "vfo-accel"));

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

test("manual_cockpit parses v1 and v2 presets, builds control overrides and menu values, and safely scans browser storage", () => {
  const v2Preset = JSON.stringify({
    $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
    protocolVersion: 2,
    radio: "FT-891",
    name: "POTA CW Running",
    configuration: {
      buttons: {
        modes: {
          CWA: { type: "function", id: "MESSAGE1" },
          CWB: { type: "function", id: "SPEED" },
          CWC: { type: "function", id: "WIDTH" },
        },
        pages: {
          P2A: { type: "tool", id: "QTUNE" },
          P2B: { type: "tool", id: "PWR" },
        },
        favorites: {
          B: { type: "menu", id: "16-03" },
        },
        multi: {
          SHIFT: { type: "menu", id: "16-03" },
        },
      },
      menuSettings: {
        "04-01": "ELEKEY-B",
        "16-03": 25,
      },
    },
  });

  const cockpit = parseCockpitPreset(v2Preset);
  assert.equal(cockpit.name, "POTA CW Running");
  assert.equal(cockpit.protocolVersion, 2);
  assert.equal(cockpit.buttonCount, 7);
  assert.equal(cockpit.menuCount, 2);
  assert.equal(cockpit.modeGroups.length, 1);
  assert.equal(cockpit.modeGroups[0].id, "CW");
  assert.equal(cockpit.page2.length, 2);
  assert.equal(cockpit.favorites.length, 1);
  assert.equal(cockpit.multi.length, 1);
  assert.equal(cockpit.menuValueById.get("16-03"), "25 W");
  assert.equal(cockpit.menuValueById.get("04-01"), "ELEKEY-B");
  assert.ok(cockpit.controlOverrides.a.some((s: string) => /CW:.*CH1/.test(s)));
  assert.ok(cockpit.controlOverrides.b.some((s: string) => /\[F\]\+B Favorite.*16-03/.test(s)));
  assert.ok(cockpit.controlOverrides.multi.some((s: string) => /\[F\] \+ turn MULTI.*16-03/.test(s)));

  // Reject malformed preset JSON
  assert.throws(() => parseCockpitPreset("{not valid"));

  // Safe localStorage scan skips corrupt entries and unrelated keys
  const store: Record<string, string> & { getItem?: (k: string) => string | null } = {
    "unrelated-key": "hello",
    [`${SAVED_PRESET_PREFIXES[2]}POTA CW Running`]: v2Preset,
    [`${SAVED_PRESET_PREFIXES[1]}Corrupt`]: "{bad json",
  };
  Object.defineProperty(store, "getItem", {
    value: (k: string) => (Object.hasOwn(store, k) ? store[k] : null),
    enumerable: false,
  });
  const saved = listSavedBrowserPresets(store);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, "POTA CW Running");
  assert.equal(saved[0].protocolVersion, 2);

  // Mod-extended menu values (Smart Quick Dial AUTO, VFO Dial Steps, Eco Dim 0) work in My Cockpit
  const modV2 = JSON.stringify({
    $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
    protocolVersion: 2,
    radio: "FT-891",
    name: "Open Firmware Field",
    configuration: {
      menuSettings: {
        "02-03": 0,
        "14-01": "AUTO",
        "14-02": "10 Hz / 1 kHz",
      },
    },
  });
  const modCockpit = parseCockpitPreset(modV2);
  assert.equal(modCockpit.menuCount, 3);
  assert.equal(modCockpit.menuValueById.get("02-03"), "0");
  assert.equal(modCockpit.menuValueById.get("14-01"), "AUTO");
  assert.equal(modCockpit.menuValueById.get("14-02"), "10 Hz / 1 kHz");
});

test("Operating Manual documents Band Up/Down v3.0 silent-band mode selection accurately", () => {
  const withModeSelect = buildManualBook(["eq", "bandupdown", "mode-select", "profiles", "key-bus"]);
  const bandCtrlWith = withModeSelect.controls.find((c: { id: string }) => c.id === "band");
  assert.ok(bandCtrlWith);
  assert.doesNotMatch(bandCtrlWith.summary, /hold \[BAND\] alone/i);
  assert.match(bandCtrlWith.summary, /MODS → MODE/);
  assert.ok(
    !bandCtrlWith.gestures.some((g: { trigger: string }) => /Hold \[BAND\]/i.test(g.trigger)),
    "bandupdown v3.0 should not list Hold [BAND] as a MODE SELECT gesture"
  );
  assert.ok(bandCtrlWith.gestures.some((g: { trigger: string }) => g.trigger.includes("MODS → MODE")));

  const bandsSectionWith = withModeSelect.chapters
    .flatMap((ch: { sections?: Array<{ id: string; intro: string; steps: Array<{ detail: string }> }> }) => ch.sections ?? [])
    .find((s: { id: string }) => s.id === "basic-bands-modes");
  assert.ok(bandsSectionWith);
  assert.doesNotMatch(bandsSectionWith.intro, /holding \[BAND\] opens MODE SELECT/i);
  assert.match(bandsSectionWith.steps[1].detail, /MODS → MODE/);
  assert.doesNotMatch(bandsSectionWith.steps[1].detail, /^Hold \[BAND\]/);

  // Without a function-pages provider (MODS page), mode-select cannot expose MODS -> MODE.
  const withoutModsPage = buildManualBook(["eq", "bandupdown", "mode-select", "key-bus"]);
  const bandCtrlNoMods = withoutModsPage.controls.find((c: { id: string }) => c.id === "band");
  assert.ok(bandCtrlNoMods);
  assert.match(bandCtrlNoMods.summary, /CAT MD0<mode>;/);
  assert.doesNotMatch(bandCtrlNoMods.summary, /switch modes via MODS → MODE/);

  const soloBandUpDown = buildManualBook(["bandupdown"]);
  const bandCtrlSolo = soloBandUpDown.controls.find((c: { id: string }) => c.id === "band");
  assert.ok(bandCtrlSolo);
  assert.match(bandCtrlSolo.summary, /CAT MD0<mode>;/);
  assert.doesNotMatch(bandCtrlSolo.summary, /CAT MD0;/);
  assert.ok(!bandCtrlSolo.gestures.some((g: { trigger: string }) => /Hold \[BAND\]/i.test(g.trigger)));

  // Stock and Band Key Mode still keep Hold [BAND] (~1 s) for MODE SELECT, and document BAND SELECT changes.
  const withBandKey = buildManualBook(["band-key", "mode-select", "s-meter-hold", "key-bus"]);
  const bandCtrlKey = withBandKey.controls.find((c: { id: string }) => c.id === "band");
  assert.ok(bandCtrlKey.gestures.some((g: { trigger: string }) => g.trigger === "Hold [BAND] (~1 s)"));
  const tapBandGesture = bandCtrlKey.gestures.find((g: { trigger: string }) => g.trigger === "Tap [BAND]");
  assert.ok(tapBandGesture);
  assert.match(tapBandGesture.effect, /16 counts\/cell vs\. stock 64/);
  assert.match(tapBandGesture.effect, /0\.5 s/);

  const bandsSectionKey = withBandKey.chapters
    .flatMap((ch: { sections?: Array<{ id: string; steps: Array<{ detail: string }> }> }) => ch.sections ?? [])
    .find((s: { id: string }) => s.id === "basic-bands-modes");
  assert.ok(bandsSectionKey);
  assert.match(bandsSectionKey.steps[0].detail, /BAND SELECT.*4× faster.*16 counts\/cell.*0\.5 s/);

  // S-Meter Hold distinguishes Menu 19-09 TX badge from stock Menu 02-05 live RX/TX meter bar PEAK HOLD.
  const smeterNotes = buildMenuAnnotations(["s-meter-hold"]);
  assert.ok(smeterNotes.get("02-05")?.some((n: { modId: string; text: string }) =>
    n.modId === "s-meter-hold" && /19-09 TX SMETER HOLD/.test(n.text) && /while transmitting/.test(n.text)));
  const metersSection = withBandKey.chapters
    .flatMap((ch: { sections?: Array<{ id: string; steps: Array<{ detail: string }> }> }) => ch.sections ?? [])
    .find((s: { id: string }) => s.id === "ant-meters");
  assert.ok(metersSection);
  assert.ok(metersSection.steps.some((s: { detail: string }) =>
    /TX-only/.test(s.detail) && /02-05 PEAK HOLD/.test(s.detail) && /19-09 TX SMETER HOLD/.test(s.detail)));
});

test("renderSingleLcdSvg supports selectedSoftKey, eqBars, and overlap guards", () => {
  type MockNode = { tag: string; attrs: Record<string, string>; textContent: string; children: MockNode[] };
  const scopeSvg = renderSingleLcdSvg(mockSvgDoc(), {
    topLeft: "7.074.00  USB",
    topRight: "100k",
    spectrum: true,
    meterLabel: "S",
    meterFrac: 0.5,
    softKeys: ["SPN", "SWP", "AUT"],
    selectedSoftKey: 2,
  }, "Scope Auto Level", true) as unknown as MockNode;
  const softKeyRects = scopeSvg.children.filter((n) => n.tag === "rect" && n.attrs.y === "85");
  assert.equal(softKeyRects.length, 3);
  assert.equal(softKeyRects[0].attrs.fill, "#10324e");
  assert.equal(softKeyRects[1].attrs.fill, "#10324e");
  assert.equal(softKeyRects[2].attrs.fill, "#38bdf8");
  assert.equal(collectSvgText(scopeSvg).includes("S"), false, "spectrum suppresses overlapping meter bar");

  const eqSvg = renderSingleLcdSvg(mockSvgDoc(), {
    topLeft: "14.230.00",
    topRight: "MEM 1",
    eqBars: true,
    subLine: "100Hz                                  3600Hz",
    softKeys: ["SAV", "RCL", ""],
  }, "RX EQ", true) as unknown as MockNode;
  const eqRects = eqSvg.children.filter((n) => n.tag === "rect" && n.attrs.width === "11");
  assert.equal(eqRects.length, 16);
  assert.ok(eqSvg.children.some((n) => n.tag === "line" && n.attrs.y1 === "49.5"));

  const bannerSvg = renderSingleLcdSvg(mockSvgDoc(), {
    topLeft: "USB  VFO-A",
    topRight: "",
    freq: "14.230.00",
    banner: "AUTO:HF SSB",
    bannerAccent: "cyan",
    meterLabel: "S",
    meterFrac: 0.4,
    subLine: "49W",
  }, "Shift MULTI", true) as unknown as MockNode;
  assert.equal(collectSvgText(bannerSvg).includes("S"), false, "banner+freq suppresses overlapping meter bar");
});
