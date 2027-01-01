import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BUTTON_BUNDLES,
  UPGRADE_HANDOFFS,
  applyFkBundle,
  assertMenuBaselineUnchanged,
  extraCustomizedMenuBusReads,
  inspectPreFlashFramLayout,
  isLegacyFavoritesDefaults,
  modeBanksIdentical,
  parsePresetQuery,
  parseUpgradeQuery,
  planSettingsUpgrade,
  readFkLayoutSnapshot,
  requiredLiveReads,
  upgradeHandoffHref,
} from "../site/web/upgrade_rules.js";
import {
  RECOMMENDED_SETTINGS_PROFILE,
  buildProfileMenuPreset,
  buildProfileMenuSettings,
} from "../site/web/preset_profiles.js";
import {
  formatFkErrorMessage,
  parseFkErrorCode,
} from "../site/web/preset_cat.js";
import {
  describeQuickSetupHeading,
  summarizePresetSettingsPeek,
} from "../site/web/settings_setup_ui.js";

const {
  capturePreFlashUpgradeContext,
  computeJourneyStages,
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
  assert.deepEqual(requiredLiveReads({ modIds: ["voltmeter"] }), {
    menus: [],
    needsButtons: false,
    needsMenuBusDefaultMask: false,
  });
  assert.deepEqual(
    requiredLiveReads({ modIds: ["smart-quick-dial", "mode-select", "vfo-dial-steps", "softkey-pages"] }),
    { menus: ["14-01", "11-07", "14-02", "14-05"], needsButtons: true, needsMenuBusDefaultMask: false },
  );
  assert.deepEqual(
    requiredLiveReads({ modIds: ["band-key", "eco-dim", "swr-tone"] }),
    { menus: ["19-05", "19-04", "19-02"], needsButtons: false, needsMenuBusDefaultMask: true },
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

test("parseFkErrorCode and formatFkErrorMessage handle all FK01E codes and reject unknown codes", () => {
  const codes = ["BUSY", "SAVE", "VERSION", "FORMAT", "RESOURCE", "SLOT", "CURSOR", "VALUE"] as const;
  for (const code of codes) {
    assert.equal(parseFkErrorCode(`FK01E,${code};`), code);
    const msg = formatFkErrorMessage(code);
    assert.match(msg, new RegExp(`FK01E,${code}`));
    const targeted = formatFkErrorMessage(code, "Hold [F] + A");
    assert.match(targeted, new RegExp(`FK01E,${code}`));
    assert.match(targeted, /Hold \[F\] \+ A/);
  }
  assert.match(formatFkErrorMessage("BUSY"), /Radio is busy.*Exit Menu, F-LIST, Scope.*idle receive/i);
  assert.match(formatFkErrorMessage("BUSY", "SSB · A"), /Radio is busy while accessing SSB · A.*Exit Menu/i);
  for (const bad of ["FK01E,UNKNOWN;", "FK01E,BUSY", "FK02E,BUSY;", "FK01C,00,END;", "?;", ""]) {
    assert.equal(parseFkErrorCode(bad), null);
  }
});

test("readFkLayoutSnapshot reports FK01E,BUSY and other FK01E errors cleanly instead of Malformed", async () => {
  const makeCat = (responder: (cmd: string) => string) => ({
    run: <T>(fn: () => Promise<T>) => fn(),
    request: async (cmd: string) => responder(cmd),
  });

  // 1. FK01E,BUSY; on initial discovery (FK01C,00;) — e.g. Menu still open after checking 18-01
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => cmd === "FK01C,00;" ? "FK01E,BUSY;" : "")),
    (err: Error) => {
      assert.match(err.message, /Radio is busy \(FK01E,BUSY\)/);
      assert.match(err.message, /Exit Menu, F-LIST, Scope/);
      assert.doesNotMatch(err.message, /Malformed/);
      return true;
    },
  );

  // 2. FK01E,BUSY; mid-discovery (FK01C,01;)
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => (
      cmd === "FK01C,00;" ? "FK01C,00,FAV,007,01;" : "FK01E,BUSY;"
    ))),
    /Radio is busy \(FK01E,BUSY\).*Exit Menu/,
  );

  // 3. Other FK01E,<CODE>; replies during discovery report the specific code
  for (const code of ["SAVE", "RESOURCE", "SLOT", "CURSOR", "VALUE", "FORMAT", "VERSION"]) {
    await assert.rejects(
      () => readFkLayoutSnapshot(makeCat(() => `FK01E,${code};`)),
      (err: Error) => {
        assert.match(err.message, new RegExp(`FK01E,${code}`));
        assert.doesNotMatch(err.message, /Malformed|Unexpected/);
        return true;
      },
    );
  }

  // 4. FK01E,BUSY; and other FK01E,<CODE>; during slot reads (FK01R)
  const favCaps: Record<string, string> = {
    "FK01C,00;": "FK01C,00,FAV,007,01;",
    "FK01C,01;": "FK01C,01,END;",
  };
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => favCaps[cmd] ?? "FK01E,BUSY;")),
    /Radio is busy while accessing Hold \[F\] \+ A \(FK01E,BUSY\).*Exit Menu/,
  );
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => (
      favCaps[cmd] ?? (cmd === "FK01R,FAV,A;" ? "FK01V,FAV,A,FUNC:15;" : "FK01E,SLOT;")
    ))),
    /Hold \[F\] \+ B.*FK01E,SLOT/,
  );
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => favCaps[cmd] ?? "?;")),
    /CAT rejected reading Hold \[F\] \+ A/,
  );

  // 5. Truly malformed / unknown FK01E / non-FK replies still fail cleanly
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(() => "FK01E,UNKNOWN;")),
    /Malformed FK discovery reply/,
  );
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(() => "FK01C,00,FAV,000,01;")),
    /Malformed FK discovery reply/,
  );
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(() => "ID0650;")),
    /Unexpected FK discovery reply/,
  );
  await assert.rejects(
    () => readFkLayoutSnapshot(makeCat(cmd => favCaps[cmd] ?? "FK01E,UNKNOWN;")),
    /Unexpected FK read reply for Hold \[F\] \+ A/,
  );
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

test("planSettingsUpgrade respects EX1900 accept-defaults vs user-pinned bits and bandupdown -> 19-05 migration", () => {
  const allAccept = new Uint8Array(12).fill(0xff);
  // 1. Upgrading from bandupdown -> band-key with 19-05 accepting defaults auto-checks 19-05 -> UP-DN
  const migrated = planSettingsUpgrade({
    beforeBuild: { modIds: ["bandupdown"] },
    afterBuild: { modIds: ["band-key", "eco-dim", "swr-tone"] },
    liveMenus: { "19-05": "PICKER", "19-04": "OFF", "19-02": "OFF" },
    menuBusDefaultMask: allAccept,
  });
  const bandKeyMig = migrated.menuUpdates.find(u => u.menu === "19-05");
  assert(bandKeyMig);
  assert.equal(bandKeyMig.id, "band-key-migrate-from-bandupdown");
  assert.equal(bandKeyMig.targetValue, "UP-DN");
  assert.equal(bandKeyMig.defaultSelected, true);
  assert.equal(bandKeyMig.keepAcceptDefaults, true);
  // Must not duplicate 19-05 with the opt-in suggestion
  assert.equal(migrated.menuUpdates.filter(u => u.menu === "19-05").length, 1);
  // Opt-in suggestions for eco-dim (19-04) and swr-tone (19-02) are unchecked by default
  const ecoOpt = migrated.menuUpdates.find(u => u.menu === "19-04");
  assert(ecoOpt);
  assert.equal(ecoOpt.targetValue, "60 SEC");
  assert.equal(ecoOpt.defaultSelected, false);
  assert.equal(ecoOpt.keepAcceptDefaults, true);
  assert.match(ecoOpt.detail, /wakes the screen/i);
  const swrOpt = migrated.menuUpdates.find(u => u.menu === "19-02");
  assert(swrOpt);
  assert.equal(swrOpt.targetValue, "ON");
  assert.equal(swrOpt.defaultSelected, false);
  assert.equal(swrOpt.keepAcceptDefaults, true);

  // 2. Non-bandupdown build gets 19-05 as opt-in (defaultSelected: false)
  const freshBandKey = planSettingsUpgrade({
    beforeBuild: { stock: true },
    afterBuild: { modIds: ["band-key"] },
    liveMenus: { "19-05": "PICKER" },
    menuBusDefaultMask: allAccept,
  });
  assert.equal(freshBandKey.menuUpdates.length, 1);
  assert.equal(freshBandKey.menuUpdates[0].id, "band-key-up-dn");
  assert.equal(freshBandKey.menuUpdates[0].defaultSelected, false);

  // 3. User-pinned bits (bit = 0) are automatically preserved and NEVER proposed
  const pinnedMask = new Uint8Array(12).fill(0xff);
  pinnedMask[0] &= ~(1 << 1); // 19-02 pinned
  pinnedMask[0] &= ~(1 << 3); // 19-04 pinned
  pinnedMask[0] &= ~(1 << 4); // 19-05 pinned
  const pinnedPlan = planSettingsUpgrade({
    beforeBuild: { modIds: ["bandupdown"] },
    afterBuild: { modIds: ["band-key", "eco-dim", "swr-tone"] },
    liveMenus: { "19-05": "PICKER", "19-04": "OFF", "19-02": "OFF" },
    menuBusDefaultMask: pinnedMask,
  });
  assert.equal(pinnedPlan.menuUpdates.length, 0);
  assert.deepEqual(
    pinnedPlan.preserved.map(p => p.id),
    ["menu-19-05-preserved", "menu-19-04-preserved", "menu-19-02-preserved"],
  );
  assert(pinnedPlan.preserved.every(p => /user-pinned/.test(p.detail)));

  // 4. When bit = 1 (accept defaults), even a non-OFF prior recommended default (e.g. 30 SEC) updates to 60 SEC
  const futureDefaultUpdate = planSettingsUpgrade({
    afterBuild: { modIds: ["eco-dim"] },
    liveMenus: { "19-04": "30 SEC" },
    menuBusDefaultMask: allAccept,
  });
  assert.equal(futureDefaultUpdate.menuUpdates.length, 1);
  assert.equal(futureDefaultUpdate.menuUpdates[0].targetValue, "60 SEC");
});

test("planSettingsUpgrade falls back to preFlashFramBytes magic and untouched-default values without EX1900", () => {
  // FRAM backup with saved eco-dim (0x5b66='E') and swr-tone (0x5b64='S'), but uninitialized band-key (0x5b6a=0xFF)
  const fram = new Uint8Array(0x8000).fill(0xff);
  fram[0x5b64] = 0x53; // swr-tone saved
  fram[0x5b66] = 0x45; // eco-dim saved
  const inspected = inspectPreFlashFramLayout(fram);
  assert.equal(inspected?.hasSwrTone, true);
  assert.equal(inspected?.hasEcoDim, true);
  assert.equal(inspected?.hasBandKey, false);

  const framFallback = planSettingsUpgrade({
    beforeBuild: { modIds: ["bandupdown"] },
    afterBuild: { modIds: ["band-key", "eco-dim", "swr-tone"] },
    preFlashFramBytes: fram,
    liveMenus: { "19-05": "PICKER", "19-04": "OFF", "19-02": "OFF" },
    menuBusDefaultMask: null,
  });
  // 19-04 and 19-02 preserved from FRAM magic; 19-05 proposed as migration with keepAcceptDefaults=false
  assert.deepEqual(framFallback.preserved.map(p => p.id), ["menu-19-04-preserved", "menu-19-02-preserved"]);
  assert.equal(framFallback.menuUpdates.length, 1);
  assert.equal(framFallback.menuUpdates[0].menu, "19-05");
  assert.equal(framFallback.menuUpdates[0].defaultSelected, true);
  assert.equal(framFallback.menuUpdates[0].keepAcceptDefaults, false);

  // Without EX1900 or FRAM backup, custom non-default value (30 SEC) is preserved; untouched default (OFF) is offered
  const valueFallback = planSettingsUpgrade({
    afterBuild: { modIds: ["eco-dim", "swr-tone"] },
    liveMenus: { "19-04": "30 SEC", "19-02": "OFF" },
    menuBusDefaultMask: null,
  });
  assert.deepEqual(valueFallback.preserved.map(p => p.id), ["menu-19-04-preserved"]);
  assert.equal(valueFallback.menuUpdates.length, 1);
  assert.equal(valueFallback.menuUpdates[0].menu, "19-02");
  assert.equal(valueFallback.menuUpdates[0].keepAcceptDefaults, false);

  // Explicit settingsProfile: null disables declarative menu rules
  const disabledProfile = planSettingsUpgrade({
    afterBuild: { modIds: ["eco-dim", "smart-quick-dial"] },
    liveMenus: { "19-04": "OFF", "14-01": "5 kHz" },
    settingsProfile: null,
  });
  assert.equal(disabledProfile.menuUpdates.length, 0);
});

test("preset_profiles builds declarative menu maps and portable v2 presets cleanly", () => {
  const full = buildProfileMenuSettings(RECOMMENDED_SETTINGS_PROFILE);
  assert.deepEqual(full, {
    "14-01": "AUTO",
    "11-07": "AUTO",
    "19-05": "UP-DN",
    "19-04": "60 SEC",
    "19-02": "ON",
    "14-02": "10 Hz / 1 kHz",
    "14-05": "10 Hz / 1 kHz",
  });
  const scoped = buildProfileMenuSettings(RECOMMENDED_SETTINGS_PROFILE, ["band-key", "mode-select"]);
  assert.deepEqual(scoped, { "11-07": "AUTO", "19-05": "UP-DN" });
  const v2 = buildProfileMenuPreset(RECOMMENDED_SETTINGS_PROFILE, { modIds: ["band-key", "eco-dim"] });
  assert.equal(v2?.protocolVersion, 2);
  assert.deepEqual(v2?.configuration.menuSettings, { "19-05": "UP-DN", "19-04": "60 SEC" });
  assert.equal(buildProfileMenuPreset(RECOMMENDED_SETTINGS_PROFILE, { modIds: ["voltmeter"] }), null);
});

test("parsePresetQuery resolves valid preset IDs and rejects unknown values", () => {
  assert.equal(parsePresetQuery("?preset=recommended"), "recommended");
  assert.equal(parsePresetQuery("?preset=RECOMMENDED"), "recommended");
  assert.equal(parsePresetQuery("?preset=bogus"), null);
  assert.equal(parsePresetQuery(""), null);
});

test("planSettingsUpgrade classifies mode (fresh/upgrade/unknown), keptAsIs, recommended, optional, buttonBundles, and alreadyActive", () => {
  const mask = new Uint8Array(12).fill(0xff);
  mask[0] &= ~(1 << 6); // 19-07 DATA WIDTH user-pinned
  const extraReads = extraCustomizedMenuBusReads(
    { modIds: ["band-key", "eco-dim", "data-wide-default", "band-filters"] },
    mask,
    ["19-05", "19-04"],
  );
  assert.deepEqual(extraReads, ["19-07"]);

  const freshPlan = planSettingsUpgrade({
    beforeBuild: { stock: true },
    afterBuild: { modIds: ["smart-quick-dial", "mode-select", "band-key", "eco-dim", "band-filters", "softkey-pages"] },
    liveMenus: { "14-01": "5 kHz", "11-07": "USB", "19-05": "PICKER", "19-04": "OFF" },
    liveButtons: uniformButtons(),
    menuBusDefaultMask: new Uint8Array(12).fill(0xff),
  });
  assert.equal(freshPlan.mode, "fresh");
  assert.deepEqual(freshPlan.recommended.map(u => u.menu), ["14-01", "11-07"]);
  assert.deepEqual(freshPlan.optional.map(u => u.menu), ["19-04", "19-05"]);
  assert.equal(freshPlan.buttonBundles.length, 1);
  assert.equal(freshPlan.buttonBundles[0].id, "per-mode-p1");
  assert.equal(freshPlan.buttonBundles[0].changes.length, 12);
  assert(freshPlan.alreadyActive.some(a => a.menu === "19-06" && a.value === "ALL"));

  const upgradePlan = planSettingsUpgrade({
    beforeBuild: { modIds: ["bandupdown"] },
    afterBuild: { modIds: ["band-key", "eco-dim", "data-wide-default", "band-filters"] },
    liveMenus: { "19-05": "PICKER", "19-04": "OFF", "19-07": "2400Hz" },
    menuBusDefaultMask: mask,
  });
  assert.equal(upgradePlan.mode, "upgrade");
  const kept1907 = upgradePlan.keptAsIs.find(k => k.kind === "menu" && k.menu === "19-07");
  assert(kept1907 && kept1907.kind === "menu");
  assert.equal(kept1907.formattedCurrent, "2400Hz");
  assert.equal(kept1907.overrideTarget, "3000Hz");
  assert.equal(kept1907.canResetAcceptDefault, true);
  assert.deepEqual(upgradePlan.recommended.map(u => u.menu), ["19-05"]);
  assert.deepEqual(upgradePlan.optional.map(u => u.menu), ["19-04"]);

  const unknownPlan = planSettingsUpgrade({
    beforeBuild: null,
    afterBuild: { modIds: ["band-key", "data-wide-default"] },
    liveMenus: { "19-05": "PICKER" },
    menuBusDefaultMask: null,
  });
  assert.equal(unknownPlan.mode, "unknown");
  // Without EX1900 bitmap, unread 19-07 must NOT be reported as a confirmed active default
  assert.equal(unknownPlan.alreadyActive.some(a => a.menu === "19-07"), false);

  // Without EX1900 bitmap, a live non-default 19-07 reading goes to keptAsIs, and a live default reading goes to alreadyActive
  const olderBusLive = planSettingsUpgrade({
    beforeBuild: null,
    afterBuild: { modIds: ["data-wide-default", "band-filters"] },
    liveMenus: { "19-07": "2400Hz", "19-06": "ALL" },
    menuBusDefaultMask: null,
  });
  assert(olderBusLive.keptAsIs.some(k => k.kind === "menu" && k.menu === "19-07" && k.formattedCurrent === "2400Hz"));
  assert(olderBusLive.alreadyActive.some(a => a.menu === "19-06" && a.value === "ALL"));
  assert.equal(olderBusLive.alreadyActive.some(a => a.menu === "19-07"), false);
});

test("applyFkBundle verifies baseline, probes FK01Q, writes FK01W, and verifies FK01R read-back", async () => {
  const baseline = uniformButtons();
  const live = { ...baseline };
  const sent: string[] = [];
  const makeCat = (denySlot = "") => ({
    run: <T>(fn: () => Promise<T>) => fn(),
    requireIdleReceive: async () => { sent.push("IDLE"); },
    request: async (cmd: string) => {
      sent.push(cmd);
      const [op, res, slot, val] = cmd.slice(0, -1).split(",");
      const id = `${res},${slot}`;
      if (op === "FK01R") return `FK01V,${id},${live[id]};`;
      if (op === "FK01Q") return `${cmd.slice(0, -1)},${id === denySlot ? "N" : "Y"};`;
      if (op === "FK01W") {
        live[id] = val;
        return `FK01V,${id},${val};`;
      }
      throw new Error(`unexpected ${cmd}`);
    },
  });

  // 1. Denied probe blocks all writes
  await assert.rejects(
    () => applyFkBundle(makeCat("MODEKEYS,CWA"), BUTTON_BUNDLES["per-mode-p1"], baseline),
    /CW · A cannot accept.*No writes sent/,
  );
  assert.equal(sent.some(c => c.startsWith("FK01W")), false);

  // 2. Radio-side baseline drift blocks all writes
  live["MODEKEYS,SSBA"] = "FUNC:15";
  sent.length = 0;
  await assert.rejects(
    () => applyFkBundle(makeCat(), BUTTON_BUNDLES["per-mode-p1"], baseline),
    /SSB · A changed on the radio since checking/,
  );
  assert.equal(sent.some(c => c.startsWith("FK01W")), false);
  live["MODEKEYS,SSBA"] = baseline["MODEKEYS,SSBA"];

  // 3. Clean apply writes and verifies all 12 per-mode Page 1 slots
  sent.length = 0;
  const result = await applyFkBundle(makeCat(), BUTTON_BUNDLES["per-mode-p1"], baseline);
  assert.equal(result.changed.length, 12);
  assert.equal(result.verified.length, 12);
  assert.equal(result.current["MODEKEYS,SSBA"], "FUNC:10");
  assert.equal(result.current["MODEKEYS,CWA"], "FUNC:30");
  assert.equal(result.current["PAGES,P2A"], baseline["PAGES,P2A"]);
  assert.equal(sent.filter(c => c.startsWith("FK01Q")).length, 12);
  assert.equal(sent.filter(c => c.startsWith("FK01W")).length, 12);
});

test("applyFkBundle reports FK01E,BUSY and other FK01E errors cleanly across FK01R, FK01Q, and FK01W", async () => {
  const baseline = uniformButtons();
  const bundle = BUTTON_BUNDLES["per-mode-p1"];
  const makeCat = (override: (cmd: string, normal: string) => string) => {
    const live = { ...baseline };
    const sent: string[] = [];
    const cat = {
      run: <T>(fn: () => Promise<T>) => fn(),
      requireIdleReceive: async () => { sent.push("IDLE"); },
      request: async (cmd: string) => {
        sent.push(cmd);
        const [op, res, slot, val] = cmd.slice(0, -1).split(",");
        const id = `${res},${slot}`;
        let normal = "";
        if (op === "FK01R") normal = `FK01V,${id},${live[id]};`;
        else if (op === "FK01Q") normal = `${cmd.slice(0, -1)},Y;`;
        else if (op === "FK01W") normal = `FK01V,${id},${val};`;
        const reply = override(cmd, normal);
        if (op === "FK01W" && reply === normal) live[id] = val;
        return reply;
      },
    };
    return { cat, sent };
  };

  // 1. FK01E,BUSY; on pre-write baseline read (FK01R)
  {
    const { cat, sent } = makeCat((cmd, normal) => cmd === "FK01R,MODEKEYS,SSBA;" ? "FK01E,BUSY;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline),
      /Radio is busy while accessing SSB · A \(FK01E,BUSY\).*Exit Menu/,
    );
    assert.equal(sent.some(c => c.startsWith("FK01W")), false);
  }

  // 2. FK01E,BUSY; and FK01E,RESOURCE; on preflight probe (FK01Q)
  {
    const { cat, sent } = makeCat((cmd, normal) => cmd === "FK01Q,MODEKEYS,CWA,FUNC:30;" ? "FK01E,BUSY;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline),
      /Radio is busy while accessing CW · A \(FK01E,BUSY\).*Exit Menu.*No writes sent/,
    );
    assert.equal(sent.some(c => c.startsWith("FK01W")), false);
  }
  {
    const { cat, sent } = makeCat((cmd, normal) => cmd === "FK01Q,MODEKEYS,CWA,FUNC:30;" ? "FK01E,RESOURCE;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline),
      /CW · A.*FK01E,RESOURCE.*No writes sent/,
    );
    assert.equal(sent.some(c => c.startsWith("FK01W")), false);
  }

  // 3. FK01E,BUSY; on write (FK01W) marks slot Rejected and gives actionable busy message
  {
    const states: Record<string, string> = {};
    const { cat } = makeCat((cmd, normal) => cmd === "FK01W,MODEKEYS,SSBA,FUNC:10;" ? "FK01E,BUSY;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline, { onSlotState: (id, s) => { states[id] = s; } }),
      /Radio is busy while accessing SSB · A \(FK01E,BUSY\).*Exit Menu/,
    );
    assert.equal(states["MODEKEYS,SSBA"], "Rejected");
  }

  // 4. FK01E,SAVE; on write (FK01W) leaves slot Unconfirmed (never Rejected)
  {
    const states: Record<string, string> = {};
    const { cat } = makeCat((cmd, normal) => cmd === "FK01W,MODEKEYS,SSBA,FUNC:10;" ? "FK01E,SAVE;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline, { onSlotState: (id, s) => { states[id] = s; } }),
      /could not confirm saving SSB · A \(FK01E,SAVE\)/,
    );
    assert.equal(states["MODEKEYS,SSBA"], "Unconfirmed");
  }

  // 5. FK01E,VALUE; on write (FK01W) marks slot Rejected and reports code
  {
    const states: Record<string, string> = {};
    const { cat } = makeCat((cmd, normal) => cmd === "FK01W,MODEKEYS,SSBA,FUNC:10;" ? "FK01E,VALUE;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline, { onSlotState: (id, s) => { states[id] = s; } }),
      /SSB · A \(FK01E,VALUE\)/,
    );
    assert.equal(states["MODEKEYS,SSBA"], "Rejected");
  }

  // 6. FK01E,BUSY; on post-write read-back (FK01R) leaves slot Unconfirmed
  {
    const states: Record<string, string> = {};
    let wrote = false;
    const { cat } = makeCat((cmd, normal) => {
      if (cmd === "FK01W,MODEKEYS,SSBA,FUNC:10;") { wrote = true; return normal; }
      if (wrote && cmd === "FK01R,MODEKEYS,SSBA;") return "FK01E,BUSY;";
      return normal;
    });
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline, { onSlotState: (id, s) => { states[id] = s; } }),
      /Radio is busy while accessing SSB · A \(FK01E,BUSY\)/,
    );
    assert.equal(states["MODEKEYS,SSBA"], "Unconfirmed");
  }

  // 7. Unknown FK01E code falls back cleanly to Unexpected reply (and leaves write Unconfirmed)
  {
    const states: Record<string, string> = {};
    const { cat } = makeCat((cmd, normal) => cmd === "FK01W,MODEKEYS,SSBA,FUNC:10;" ? "FK01E,UNKNOWN;" : normal);
    await assert.rejects(
      () => applyFkBundle(cat, bundle, baseline, { onSlotState: (id, s) => { states[id] = s; } }),
      /Unexpected FK write reply for SSB · A/,
    );
    assert.equal(states["MODEKEYS,SSBA"], "Unconfirmed");
  }
});

test("settings_setup_ui helpers summarize pre-flash peek and adaptive Step 4 headings", () => {
  const peek = summarizePresetSettingsPeek([
    "smart-quick-dial", "mode-select", "band-key", "eco-dim", "swr-tone",
    "band-filters", "data-wide-default", "softkey-pages", "menu-favorites",
  ]);
  assert.deepEqual(peek.recommended.map(r => r.menu), ["14-01", "11-07"]);
  assert.deepEqual(peek.optional.map(o => o.menu), ["19-04", "19-05", "19-02"]);
  assert(peek.firmwareDefaults.some(d => d.menu === "19-06" && d.value === "ALL"));
  assert(peek.firmwareDefaults.some(d => d.menu === "19-07" && d.value === "3000Hz"));
  assert(peek.firmwareDefaults.some(d => d.label === "Hybrid Soft Keys"));
  assert(peek.firmwareDefaults.some(d => d.label === "Hold [F] Favorites" && /DNR \/ IPO \/ WDH/.test(d.value)));

  assert.match(describeQuickSetupHeading("fresh", "Recommended", "flash"), /Finish Setup: Recommended Quick Setup/);
  assert.match(describeQuickSetupHeading("upgrade", "Recommended", "flash"), /Verify Upgrade & Review What’s New/);
  assert.match(describeQuickSetupHeading("unknown", "Recommended", "presets"), /Preset Quick Setup · Recommended/);
});

test("computeJourneyStages promotes Verify & Setup final stage and marks it done after CAT verify/apply", () => {
  const preFlash = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: false, panel: false },
  });
  const preVerify = preFlash.stages.find((s: { id: string }) => s.id === "verify");
  assert.equal(preVerify.num, "4");
  assert.equal(preVerify.title, "Verify & Setup");
  assert.equal(preVerify.status, "pending");
  assert.equal(preVerify.badge, "Step 4");
  assert.equal(preVerify.scrollTarget, "verify-setup-card");

  // Returning user verifies/applies settings on a fresh tab without re-flashing
  const returningVerified = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: false, panel: false },
    postFlashVerified: true,
  });
  const retVerifyStage = returningVerified.stages.find((s: { id: string }) => s.id === "verify");
  assert.equal(retVerifyStage.status, "done");
  assert.equal(retVerifyStage.badge, "Verified ✓");
  assert.equal(retVerifyStage.scrollTarget, "verify-setup-card");
  assert.match(returningVerified.summary, /Firmware verified over USB CAT/);

  const returningApplied = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: false, panel: false },
    postFlashVerified: true,
    postFlashSetupApplied: true,
  });
  assert.equal(returningApplied.stages.find((s: { id: string }) => s.id === "verify").badge, "Setup ✓");
  assert.match(returningApplied.summary, /quick setup settings applied/);

  const flashedArgs = {
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: true, panel: true },
    catVerified: true,
    boardWriteStatus: {
      main: { status: "flashed", sha256: "aaaa" },
      panel: { status: "flashed", sha256: "bbbb" },
    },
    prepared: { boards: { main: { sha256: "aaaa" }, panel: { sha256: "bbbb" } } },
    activeTarget: "panel",
  };
  const beforeVerify = computeJourneyStages(flashedArgs);
  const stageBefore = beforeVerify.stages.find((s: { id: string }) => s.id === "verify");
  assert.equal(stageBefore.num, "4");
  assert.equal(stageBefore.title, "Verify & Setup");
  assert.equal(stageBefore.status, "current");
  assert.equal(stageBefore.badge, "Ready");
  assert.equal(stageBefore.scrollTarget, "verify-setup-card");

  const verified = computeJourneyStages({ ...flashedArgs, postFlashVerified: true });
  const stageVerified = verified.stages.find((s: { id: string }) => s.id === "verify");
  assert.equal(stageVerified.status, "done");
  assert.equal(stageVerified.badge, "Verified ✓");

  const applied = computeJourneyStages({ ...flashedArgs, postFlashVerified: true, postFlashSetupApplied: true });
  const stageApplied = applied.stages.find((s: { id: string }) => s.id === "verify");
  assert.equal(stageApplied.status, "done");
  assert.equal(stageApplied.badge, "Setup ✓");
});

test("computeJourneyStages aligns rail numbering with page section headings for 0, 1, 2, and 3 boards", () => {
  const nums = (requiredBoards: string[]) =>
    computeJourneyStages({ plan: { requiredBoards } }).stages.map((s: { id: string; num: string; scrollTarget: string }) => ({
      id: s.id,
      num: s.num,
      scrollTarget: s.scrollTarget,
    }));

  assert.deepEqual(nums([]), [
    { id: "firmware", num: "1", scrollTarget: "fw-card" },
    { id: "backup", num: "2", scrollTarget: "fram-backup-card" },
    { id: "boards-none", num: "3", scrollTarget: "connect-card" },
    { id: "verify", num: "4", scrollTarget: "verify-setup-card" },
  ]);
  assert.deepEqual(nums(["main"]), [
    { id: "firmware", num: "1", scrollTarget: "fw-card" },
    { id: "backup", num: "2", scrollTarget: "fram-backup-card" },
    { id: "board-main", num: "3", scrollTarget: "connect-card" },
    { id: "verify", num: "4", scrollTarget: "verify-setup-card" },
  ]);
  assert.deepEqual(nums(["main", "panel"]), [
    { id: "firmware", num: "1", scrollTarget: "fw-card" },
    { id: "backup", num: "2", scrollTarget: "fram-backup-card" },
    { id: "board-main", num: "3a", scrollTarget: "connect-card" },
    { id: "board-panel", num: "3b", scrollTarget: "connect-card" },
    { id: "verify", num: "4", scrollTarget: "verify-setup-card" },
  ]);
  assert.deepEqual(nums(["main", "panel", "dsp"]), [
    { id: "firmware", num: "1", scrollTarget: "fw-card" },
    { id: "backup", num: "2", scrollTarget: "fram-backup-card" },
    { id: "board-main", num: "3a", scrollTarget: "connect-card" },
    { id: "board-panel", num: "3b", scrollTarget: "connect-card" },
    { id: "board-dsp", num: "3c", scrollTarget: "connect-card" },
    { id: "verify", num: "4", scrollTarget: "verify-setup-card" },
  ]);
});
