import assert from "node:assert/strict";
import { test } from "node:test";
import {
  UPGRADE_HANDOFFS,
  assertMenuBaselineUnchanged,
  inspectPreFlashFramLayout,
  isLegacyFavoritesDefaults,
  modeBanksIdentical,
  parseUpgradeQuery,
  planSettingsUpgrade,
  readFkLayoutSnapshot,
  requiredLiveReads,
  upgradeHandoffHref,
} from "../site/web/upgrade_rules.js";

const {
  capturePreFlashUpgradeContext,
  describePostFlashUpgradeIntro,
  invalidateRadioVersionsForBoard,
  resolveBeforeBuildFromContext,
} = await import(new URL("../site/.check/flash_ui.js", import.meta.url).href);

const { decodeVersionCode, parseVersionVsReply } = await import(new URL("../site/.check/version_report.js", import.meta.url).href);
const { formatVsReply, BUILD_VERSION_SLOTS } = await import(new URL("../site/.check/build_id.js", import.meta.url).href);

function uniformButtons(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    "MODEKEYS,SSBA": "FUNC:05", "MODEKEYS,SSBB": "FUNC:02", "MODEKEYS,SSBC": "FUNC:04",
    "MODEKEYS,CWA": "FUNC:05", "MODEKEYS,CWB": "FUNC:02", "MODEKEYS,CWC": "FUNC:04",
    "MODEKEYS,DATAA": "FUNC:05", "MODEKEYS,DATAB": "FUNC:02", "MODEKEYS,DATAC": "FUNC:04",
    "MODEKEYS,FMA": "FUNC:05", "MODEKEYS,FMB": "FUNC:02", "MODEKEYS,FMC": "FUNC:04",
    "PAGES,P2A": "FUNC:10", "PAGES,P2B": "FUNC:08", "PAGES,P2C": "FUNC:03",
    "FAV,A": "FUNC:08", "FAV,B": "FUNC:01", "FAV,C": "FUNC:10",
    "MULTI,SHIFT": "TOOL:PWR",
    ...overrides,
  };
}

function distinctModeButtons(overrides: Record<string, string> = {}): Record<string, string> {
  return uniformButtons({
    "MODEKEYS,CWA": "FUNC:16", "MODEKEYS,CWB": "FUNC:18", "MODEKEYS,CWC": "FUNC:20",
    "MODEKEYS,DATAA": "FUNC:02", "MODEKEYS,DATAB": "FUNC:04", "MODEKEYS,DATAC": "FUNC:11",
    ...overrides,
  });
}

test("upgrade handoff query helpers validate keys and reject unknown values", () => {
  assert.equal(upgradeHandoffHref("per-mode-p1"), "./presets.html?upgrade=per-mode-p1");
  assert.equal(upgradeHandoffHref("favorites-d10"), "./presets.html?upgrade=favorites-d10");
  assert.throws(() => upgradeHandoffHref("unknown"), /Unknown upgrade handoff/);
  assert.equal(parseUpgradeQuery("?upgrade=per-mode-p1"), UPGRADE_HANDOFFS["per-mode-p1"]);
  assert.equal(parseUpgradeQuery("?upgrade=favorites-d10"), UPGRADE_HANDOFFS["favorites-d10"]);
  assert.equal(parseUpgradeQuery("?upgrade=bogus"), null);
  assert.equal(parseUpgradeQuery(""), null);
});

test("requiredLiveReads requests only the CAT queries needed by the installed mods", () => {
  assert.deepEqual(requiredLiveReads({ modIds: ["voltmeter"] }), { menus: [], needsButtons: false });
  assert.deepEqual(
    requiredLiveReads({ modIds: ["smart-quick-dial", "mode-select", "vfo-dial-steps", "softkey-pages"] }),
    { menus: ["14-01", "11-07", "14-02", "14-05"], needsButtons: true },
  );
});

test("Stock -> Distribution 10 pre-checks 14-01 AUTO and offers per-mode Page 1 handoff when uniform", () => {
  const plan = planSettingsUpgrade({
    beforeBuild: { stock: true },
    afterBuild: { modIds: ["smart-quick-dial", "mode-select", "vfo-dial-steps", "softkey-pages", "menu-favorites"] },
    liveMenus: { "14-01": "5 kHz", "11-07": "AUTO", "14-02": "10 Hz", "14-05": "5 Hz" },
    liveButtons: uniformButtons(),
  });
  const qd = plan.menuUpdates.find(u => u.id === "smart-quick-dial-auto");
  assert(qd);
  assert.equal(qd.defaultSelected, true);
  assert.equal(qd.currentValue, "5 kHz");
  assert.equal(qd.targetValue, "AUTO");
  assert.match(qd.detail, /Stock Menu 14-01/);
  // Optional vfo-dial-steps items are unchecked by default
  assert.equal(plan.menuUpdates.find(u => u.id === "vfo-dial-steps-ssb-fast")?.defaultSelected, false);
  assert.equal(plan.menuUpdates.find(u => u.id === "vfo-dial-steps-cw-fast")?.defaultSelected, false);
  // Uniform Page 1 offers Presets handoff without overwriting
  assert.equal(plan.presetHandoffs.length, 1);
  assert.equal(plan.presetHandoffs[0].handoffKey, "per-mode-p1");
});

test("quickdial_fine -> smart-quick-dial pre-checks 14-01 AUTO; existing smart-quick-dial does not nag", () => {
  const fromFine = planSettingsUpgrade({
    beforeBuild: { modIds: ["quickdial_fine"] },
    afterBuild: { modIds: ["smart-quick-dial"] },
    liveMenus: { "14-01": "10 kHz" },
  });
  assert.equal(fromFine.menuUpdates.length, 1);
  assert.equal(fromFine.menuUpdates[0].defaultSelected, true);
  assert.equal(fromFine.menuUpdates[0].targetValue, "AUTO");

  const alreadySmart = planSettingsUpgrade({
    beforeBuild: { modIds: ["smart-quick-dial"] },
    afterBuild: { modIds: ["smart-quick-dial"] },
    liveMenus: { "14-01": "5 kHz" },
  });
  assert.equal(alreadySmart.menuUpdates.length, 0);
});

test("standalone presets.html without beforeBuild pre-checks 14-01 AUTO only on untouched legacy defaults", () => {
  const legacyDefault = planSettingsUpgrade({
    beforeBuild: null,
    afterBuild: { modIds: ["smart-quick-dial"] },
    liveMenus: { "14-01": "10 kHz" },
  });
  assert.equal(legacyDefault.menuUpdates[0].defaultSelected, true);

  const customStep = planSettingsUpgrade({
    beforeBuild: null,
    afterBuild: { modIds: ["smart-quick-dial"] },
    liveMenus: { "14-01": "50 kHz" },
  });
  assert.equal(customStep.menuUpdates[0].defaultSelected, false);
});

test("modekeys -> Hybrid preserves distinct per-mode banks with no per-mode P1 handoff", () => {
  const fram = new Uint8Array(0x8000);
  fram[0x5600] = 0x4d; // 'M' modekeys
  assert.equal(inspectPreFlashFramLayout(fram)?.hasModekeys, true);
  assert.equal(modeBanksIdentical(distinctModeButtons()), false);

  const plan = planSettingsUpgrade({
    beforeBuild: { modIds: ["modekeys"] },
    afterBuild: { modIds: ["softkey-pages", "menu-favorites"] },
    preFlashFramBytes: fram,
    liveButtons: distinctModeButtons(),
  });
  assert.equal(plan.presetHandoffs.length, 0);
  assert(plan.preserved.some(p => p.id === "modekeys-preserved"));
});

test("softkey-pages 1.x global P1/P2 -> Hybrid preserves P1/P2 and offers per-mode P1 handoff", () => {
  const fram = new Uint8Array(0x8000);
  fram[0x5807] = 0x50; // 'P' legacy 1.x pages
  const plan = planSettingsUpgrade({
    beforeBuild: { version: 2, revision: 2, modIds: ["softkey-pages"] },
    afterBuild: { version: 2, revision: 10, modIds: ["softkey-pages", "menu-favorites"] },
    preFlashFramBytes: fram,
    liveButtons: uniformButtons(),
  });
  assert(plan.preserved.some(p => p.id === "global-softkeys-preserved"));
  assert.equal(plan.presetHandoffs.length, 1);
  assert.equal(plan.presetHandoffs[0].handoffKey, "per-mode-p1");
  assert.match(plan.presetHandoffs[0].detail, /global Page 1 \/ Page 2/);
});

test("mode-select flags fixed 11-07 USB/LSB -> AUTO and skips when already AUTO", () => {
  const fixed = planSettingsUpgrade({
    afterBuild: { modIds: ["mode-select"] },
    liveMenus: { "11-07": "USB" },
  });
  assert.equal(fixed.menuUpdates.length, 1);
  assert.equal(fixed.menuUpdates[0].menu, "11-07");
  assert.equal(fixed.menuUpdates[0].targetValue, "AUTO");
  assert.equal(fixed.menuUpdates[0].defaultSelected, true);

  const auto = planSettingsUpgrade({
    afterBuild: { modIds: ["mode-select"] },
    liveMenus: { "11-07": "AUTO" },
  });
  assert.equal(auto.menuUpdates.length, 0);
});

test("legacy Hold [F] favorites (04-01/16-01/11-07) offers favorites-d10; custom favorites stay preserved", () => {
  const legacyButtons = distinctModeButtons({ "FAV,A": "MENU:0401", "FAV,B": "MENU:1601", "FAV,C": "MENU:1107" });
  assert.equal(isLegacyFavoritesDefaults(legacyButtons), true);
  const legacyPlan = planSettingsUpgrade({
    afterBuild: { modIds: ["softkey-pages", "menu-favorites"] },
    liveButtons: legacyButtons,
  });
  assert.equal(legacyPlan.presetHandoffs.length, 1);
  assert.equal(legacyPlan.presetHandoffs[0].handoffKey, "favorites-d10");

  const customButtons = distinctModeButtons({ "FAV,A": "FUNC:08", "FAV,B": "FUNC:01", "FAV,C": "FUNC:10" });
  assert.equal(isLegacyFavoritesDefaults(customButtons), false);
  const customPlan = planSettingsUpgrade({
    afterBuild: { modIds: ["softkey-pages", "menu-favorites"] },
    liveButtons: customButtons,
  });
  assert.equal(customPlan.presetHandoffs.length, 0);
  assert(customPlan.preserved.some(p => p.id === "favorites-preserved"));
});

test("capturePreFlashUpgradeContext preserves pre-flash VS; and FRAM across MAIN write invalidation", () => {
  const framBytes = new Uint8Array(0x8000);
  framBytes[0x5807] = 0x50;
  const dist10 = decodeVersionCode("04JGG0000G");
  const vsReply = formatVsReply({
    date: "2026-12-20",
    commit: "abcdef0",
    code: dist10.canonicalCode,
    modIds: dist10.modIds,
    maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
  });
  const radioVersions = {
    ver: { main: "01-10", panel: "01-01", dsp: "02-05" },
    vsReply,
  };
  const captured = capturePreFlashUpgradeContext(radioVersions, { bytes: framBytes });
  const invalidated = invalidateRadioVersionsForBoard(radioVersions, "main");
  assert.equal(invalidated.vsReply, "");
  assert.equal(captured.vsReply, vsReply);
  assert.equal(captured.framBytes, framBytes);

  // Re-capturing after invalidation preserves the prior snapshot
  const recapped = capturePreFlashUpgradeContext(invalidated, null, captured);
  assert.equal(recapped.vsReply, vsReply);
  assert.equal(recapped.framBytes, framBytes);

  // Resolves decoded v2 build when VS; present, or stock marker when only VER was read
  const decoded = resolveBeforeBuildFromContext(captured);
  assert.equal(decoded.decoded.canonicalCode, parseVersionVsReply(vsReply).decoded.canonicalCode);
  assert.deepEqual(resolveBeforeBuildFromContext({ vsReply: "", ver: { main: "01-10" }, framBytes: null }), { stock: true });
  assert.equal(resolveBeforeBuildFromContext(null), null);
});

test("assertMenuBaselineUnchanged rejects radio-side edits made after checking upgrade tips", () => {
  assert.doesNotThrow(() => assertMenuBaselineUnchanged({ "14-01": "10 kHz", "11-07": "USB" }, { "14-01": "10 kHz", "11-07": "USB" }));
  assert.throws(
    () => assertMenuBaselineUnchanged({ "14-01": "10 kHz" }, { "14-01": "50 kHz" }),
    /Menu 14-01 changed on the radio since checking \(reviewed 10 kHz, now 50 kHz\)/,
  );
});

test("readFkLayoutSnapshot reads hybrid FK layout read-only and tolerates stock ?;", async () => {
  const stockCat = {
    run: <T>(fn: () => Promise<T>) => fn(),
    request: async (cmd: string) => cmd === "FK01C,00;" ? "?;" : "",
  };
  const stockResult = await readFkLayoutSnapshot(stockCat);
  assert.equal(stockResult.liveButtons, null);
  assert.equal(stockResult.availableBanks.size, 0);

  const slots = uniformButtons();
  const replies: Record<string, string> = {
    "FK01C,00;": "FK01C,00,FAV,007,01;",
    "FK01C,01;": "FK01C,01,MODEKEYS,FFF,02;",
    "FK01C,02;": "FK01C,02,PAGES,038,03;",
    "FK01C,03;": "FK01C,03,MULTI,002,04;",
    "FK01C,04;": "FK01C,04,END;",
  };
  const hybridCat = {
    run: <T>(fn: () => Promise<T>) => fn(),
    request: async (cmd: string) => {
      if (cmd in replies) return replies[cmd];
      const match = /^FK01R,([^;]+);$/.exec(cmd);
      assert(match && match[1] in slots, `unexpected ${cmd}`);
      return `FK01V,${match[1]},${slots[match[1]]};`;
    },
  };
  const hybrid = await readFkLayoutSnapshot(hybridCat);
  assert.deepEqual(hybrid.liveButtons, slots);
  assert.deepEqual([...hybrid.availableBanks].sort(), ["favorites", "modes", "multi", "pages"]);
});

test("describePostFlashUpgradeIntro tailors flash.html Step 4 copy to the flashed mod selection", () => {
  const generic = describePostFlashUpgradeIntro(["voltmeter"]);
  assert.match(generic, /verify your new build code and check for recommended setting upgrades/);

  const sqdOnly = describePostFlashUpgradeIntro(["smart-quick-dial"]);
  assert.match(sqdOnly, /verify your new build code and enable Smart Quick Dial AUTO \(Menu 14-01\)\./);

  const twoMods = describePostFlashUpgradeIntro(["smart-quick-dial", "softkey-pages"]);
  assert.match(twoMods, /enable Smart Quick Dial AUTO \(Menu 14-01\), and review per-mode soft-key layout tips\./);

  const allThree = describePostFlashUpgradeIntro(["smart-quick-dial", "mode-select", "softkey-pages"]);
  assert.match(allThree, /enable Smart Quick Dial AUTO \(Menu 14-01\), check SSB auto-sideband \(Menu 11-07\), and review per-mode soft-key layout tips\./);
});
