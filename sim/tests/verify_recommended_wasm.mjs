// Real-firmware WebAssembly acceptance check for the current published
// Distribution's Recommended and Recommended (Per-Mode Soft Keys) presets.
// Exercises the exact Web Flasher pipeline (prepareFlashingImages + build-version
// + panel-relay + pinned rwjblue/891flash patches) and boots the prepared
// MAIN + PANEL images in site/web/ft891sim.wasm.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { encodeFirmwareBuildCode, parseVsReply } from "../../site/web/build_id.js";
import {
  GRID_PROVIDERS,
  PATCH_BY_ID,
  RECOMMENDED_MODEKEYS_PATCH_IDS,
  RECOMMENDED_PATCH_IDS,
  catalogChoiceIds,
  sharedProvidersFor,
} from "../../site/web/catalog.js";
import { KEY_IDS } from "../../site/web/controls_meta.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "../../site/web/firmware_distribution.js";
import { computeFlashingPlan } from "../../site/web/flash_ui.js";
import { patchTargetsBoard, prepareFlashingImages, sha256Hex } from "../../site/web/patcher.js";
import { extractYaesuFirmwareZip } from "../../site/web/sfl_zip.js";
import { bootAndVerifySlot, catQuery } from "./verify_stock_wasm.mjs";

const DATE = "2026-12-20";
const STOCK_ZIP_SHA256 = "24086acc014696e8641467b49657729b04eba60d59e05c4b37e23984a9bdaebc";
const WEB_DIR = new URL("../../site/web/", import.meta.url);
const asset = name => fs.readFileSync(new URL(name, WEB_DIR));

const PRESETS = [
  {
    id: "recommended",
    modIds: RECOMMENDED_PATCH_IDS,
    hasPages: true,
  },
  {
    id: "recommended-modekeys",
    modIds: RECOMMENDED_MODEKEYS_PATCH_IDS,
    hasPages: false,
  },
];

function countLitPixelsInRect(lcdBytes, x0, y0, x1, y1) {
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const page = y >> 3;
    const bit = 1 << (y & 7);
    const rowBase = page * 160;
    for (let x = x0; x < x1; x++) {
      if (lcdBytes[rowBase + x] & bit) count++;
    }
  }
  return count;
}

async function preparePreset(stock, preset, communityDir, distributionSnapshot) {
  const expectedChoices = distributionSnapshot.firmware.presets[preset.id];
  assert.ok(Array.isArray(expectedChoices), `Missing preset ${preset.id} in distribution ${distributionSnapshot.revision}`);
  assert.deepEqual(catalogChoiceIds(preset.modIds), expectedChoices, `${preset.id}: catalog preset drifted from distribution snapshot`);

  const info = encodeFirmwareBuildCode({
    date: DATE,
    modIds: preset.modIds,
    custom: false,
    distributionSnapshot,
  });
  const docs = [];
  for (const id of info.modIds) {
    const { source } = PATCH_BY_ID[id];
    const bytes = source.type === "local"
      ? asset(source.url)
      : fs.readFileSync(path.join(communityDir, path.basename(source.url)));
    assert.equal(await sha256Hex(bytes), source.sha256, `${preset.id}: SHA-256 mismatch for ${id}`);
    docs.push({ id, ...JSON.parse(bytes) });
  }

  const templateBytes = asset("patches/build-version.patch.json");
  const relayBytes = asset("patches/panel-relay.patch.json");
  const buildVersion = { ...info, templateBytes };

  const readProviderBytes = provider => provider.source.type === "local"
    ? asset(provider.source.url)
    : fs.readFileSync(path.join(communityDir, path.basename(provider.source.url)));
  const expectedProviders = await sharedProvidersFor(docs, id => {
    const provider = GRID_PROVIDERS.find(p => p.id === id);
    assert.ok(provider, `Unknown shared provider: ${id}`);
    return JSON.parse(readProviderBytes(provider));
  });
  const originalFetch = globalThis.fetch;
  let prepared;
  try {
    globalThis.fetch = async url => {
      const provider = GRID_PROVIDERS.find(({ source }) =>
        url === (source.type === "local" ? `${source.url}?sha256=${source.sha256}` : source.url)
      );
      assert.ok(provider, `Unexpected fetch during ${preset.id} preparation: ${url}`);
      return new Response(readProviderBytes(provider));
    };
    prepared = await prepareFlashingImages(stock, docs, { buildVersion, distributionSnapshot, relayBytes });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const { main, panel, dsp } = prepared.boards;
  const plan = computeFlashingPlan({ selectedIds: info.modIds, prepared });
  assert.deepEqual(plan.requiredBoards, ["main", "panel"], `${preset.id}: expected main + panel`);
  assert.equal(main.modified, true, `${preset.id}: MAIN must be modified`);
  assert.equal(panel.modified, true, `${preset.id}: PANEL must be modified`);
  assert.equal(dsp.modified, false, `${preset.id}: DSP must remain stock`);

  const expectedMainPatches = [
    ...expectedProviders.filter(p => patchTargetsBoard(p, "main")).map(p => p.id),
    ...docs.filter(d => patchTargetsBoard(d, "main")).map(d => d.id),
    "build-version",
    "panel-relay",
  ];
  const expectedPanelPatches = [
    ...expectedProviders.filter(p => patchTargetsBoard(p, "panel")).map(p => p.id),
    ...docs.filter(d => patchTargetsBoard(d, "panel")).map(d => d.id),
  ];
  assert.deepEqual(main.appliedPatches, expectedMainPatches, `${preset.id}: unexpected MAIN appliedPatches`);
  assert.deepEqual(panel.appliedPatches, expectedPanelPatches, `${preset.id}: unexpected PANEL appliedPatches`);
  assert.deepEqual(dsp.appliedPatches, [], `${preset.id}: unexpected DSP appliedPatches`);
  assert.equal(await sha256Hex(main.bytes), main.sha256, `${preset.id}: MAIN SHA-256 mismatch`);
  assert.equal(await sha256Hex(panel.bytes), panel.sha256, `${preset.id}: PANEL SHA-256 mismatch`);
  assert.equal(await sha256Hex(dsp.bytes), stock.stockDspSha256, `${preset.id}: DSP bytes changed`);

  const vs = parseVsReply(main.embeddedBuildVersion.vsReply, { lookupDistribution: lookupFirmwareDistribution });
  assert.equal(vs.decoded.version, 2, `${preset.id}: expected v2 build code`);
  assert.equal(vs.decoded.revision, distributionSnapshot.revision, `${preset.id}: unexpected distribution revision`);
  assert.equal(vs.code, info.code, `${preset.id}: VS code mismatch`);
  assert.equal(vs.date, DATE, `${preset.id}: VS date mismatch`);
  assert.equal(vs.custom, false, `${preset.id}: VS custom flag should be false`);
  assert.deepEqual(vs.modIds, info.modIds, `${preset.id}: VS modIds mismatch`);

  return { info, prepared };
}

function verifyBootedPreset(w, mem, preset, info, main) {
  const step = ms => assert.equal(w.wasm_step_ms(0, ms), 0, `${preset.id}: WASM faulted during step(${ms})`);
  const mainRam = addr => w.wasm_read_main_ram(0, addr);
  const panelRam = addr => w.wasm_read_panel_ram(0, addr);
  const checkCat = (cmd, expected) => assert.equal(catQuery(w, 0, cmd), expected, `${preset.id}: ${cmd}`);
  const lcdSlice = () => mem.subarray(w.wasm_lcd_ptr(0), w.wasm_lcd_ptr(0) + w.wasm_lcd_size());

  // 1. Live VS; build-code reply matches the current Distribution v2 code.
  assert.equal(catQuery(w, 0, "VS;", 1000), main.embeddedBuildVersion.vsReply, `${preset.id}: VS; reply mismatch`);

  // 2. Voltmeter active: RM8; reply, MAIN RAM vdd_decivolts, and Page 0 upper-right glyphs.
  w.wasm_set_meters(0, 53, 138, 128, 20, 64, 85, 48);
  step(250);
  assert.equal(mainRam(0xff2449), 138, `${preset.id}: expected vdd_decivolts == 138`);
  const rm8High = catQuery(w, 0, "RM8;");
  assert.equal(rm8High, "RM8138;", `${preset.id}: unexpected RM8; reply at 13.8 V`);
  const voltPixels = countLitPixelsInRect(lcdSlice(), 118, 0, 160, 8);
  assert.ok(voltPixels >= 25, `${preset.id}: expected >=25 lit voltmeter LCD px, got ${voltPixels}`);

  w.wasm_set_meters(0, 53, 112, 128, 20, 64, 85, 48);
  step(300);
  assert.equal(mainRam(0xff2449), 112, `${preset.id}: expected vdd_decivolts == 112 after sag`);
  const rm8Low = catQuery(w, 0, "RM8;");
  assert.equal(rm8Low, "RM8112;", `${preset.id}: unexpected RM8; reply at 11.2 V`);

  w.wasm_set_meters(0, 53, 138, 128, 20, 64, 85, 48);
  step(250);

  // 3. CAT FK v1 capability layout and fresh defaults check.
  checkCat("FK01C,00;", "FK01C,00,FAV,007,01;");
  checkCat("FK01C,01;", "FK01C,01,MODEKEYS,FFF,02;");
  if (preset.hasPages) {
    checkCat("FK01C,02;", "FK01C,02,PAGES,038,03;");
    checkCat("FK01C,03;", "FK01C,03,MULTI,002,04;");
    checkCat("FK01C,04;", "FK01C,04,END;");
    checkCat("FK01R,MODEKEYS,SSBA;", "FK01V,MODEKEYS,SSBA,FUNC:10;");
    checkCat("FK01R,MODEKEYS,SSBB;", "FK01V,MODEKEYS,SSBB,FUNC:09;");
    checkCat("FK01R,MODEKEYS,SSBC;", "FK01V,MODEKEYS,SSBC,FUNC:16;");
    checkCat("FK01R,PAGES,P2A;", "FK01V,PAGES,P2A,FUNC:04;");
    checkCat("FK01R,PAGES,P2B;", "FK01V,PAGES,P2B,FUNC:13;");
    checkCat("FK01R,PAGES,P2C;", "FK01V,PAGES,P2C,PAGE:MODS;");
  } else {
    checkCat("FK01C,02;", "FK01C,02,MULTI,002,03;");
    checkCat("FK01C,03;", "FK01C,03,END;");
    checkCat("FK01R,PAGES,P2A;", "FK01E,RESOURCE;");
  }
  checkCat("FK01R,FAV,A;", "FK01V,FAV,A,FUNC:15;");
  checkCat("FK01R,FAV,B;", "FK01V,FAV,B,FUNC:05;");
  checkCat("FK01R,FAV,C;", "FK01V,FAV,C,FUNC:10;");
  checkCat("FK01R,MULTI,SHIFT;", "FK01V,MULTI,SHIFT,TOOL:PWR;");

  // 4. Shift preview: hold [F] shows default DNR, IPO, WDH without entering Menu.
  w.wasm_set_key(0, KEY_IDS.F, 1);
  step(500);
  const shiftLabels = [0, 1, 2].map(key => String.fromCharCode(...Array.from({ length: 4 },
    (_, i) => panelRam(0xff29bf + key * 6 + i))));
  assert.deepEqual(shiftLabels, ["\x83DNR", "\x83IPO", "\x83WDH"], `${preset.id}: unexpected Shift preview labels`);
  w.wasm_set_key(0, KEY_IDS.F, 0);
  step(250);
  assert.equal(mainRam(0xff2023) & 0x08, 0, `${preset.id}: releasing [F] entered Menu`);

  // 5. Real multi-turn operator interaction: bind [F]+[B] to 16-01 (HF SSB PWR)
  //    and turn the live power overlay 3 detents.
  checkCat("FK01W,FAV,B,MENU:1601;", "FK01V,FAV,B,MENU:1601;");
  w.wasm_set_key(0, KEY_IDS.F, 1);
  step(350);
  w.wasm_set_key(0, KEY_IDS.B, 1);
  step(120);
  w.wasm_set_key(0, KEY_IDS.B, 0);
  w.wasm_set_key(0, KEY_IDS.F, 0);
  step(250);
  assert.equal(mainRam(0xff2023) & 0x08, 0, `${preset.id}: [F]+[B] opened Menu instead of live overlay`);
  assert.equal(panelRam(0xff2962) & 1, 1, `${preset.id}: [F]+[B] center live overlay not active`);
  assert.equal(mainRam(0xff8dcc), 50, `${preset.id}: expected default HF SSB power 50 W`);

  // First click, then two more detents in sequence (multi-turn).
  w.wasm_turn_multi(0, -1);
  step(200);
  assert.equal(mainRam(0xff8dcc), 49, `${preset.id}: first detent did not change HF SSB power to 49 W`);
  w.wasm_turn_multi(0, -1);
  step(50);
  w.wasm_turn_multi(0, -1);
  step(200);
  assert.equal(mainRam(0xff8dcc), 47, `${preset.id}: multi-detent turn did not reach 47 W`);
  const powerText = String.fromCharCode(panelRam(0xff29e5), panelRam(0xff29e6), panelRam(0xff29e7));
  assert.equal(powerText, "47W", `${preset.id}: expected live overlay text "47W", got ${JSON.stringify(powerText)}`);

  w.wasm_set_key(0, KEY_IDS.MULTI_PUSH, 1);
  step(90);
  w.wasm_set_key(0, KEY_IDS.MULTI_PUSH, 0);
  step(200);
  assert.equal(panelRam(0xff2962) & 1, 0, `${preset.id}: MULTI push did not dismiss live overlay`);
  checkCat("EX1601;", "EX1601047;");

  // 6. Quick-dial (Smart Quick Dial on Recommended, legacy quickdial_fine on recommended-modekeys) + VFO Dial Steps + band selection.
  assert.equal(catQuery(w, 0, "EX14015;"), "", `${preset.id}: EX14015; rejected (quick-dial mod inactive?)`);
  checkCat("EX1401;", "EX14015;");
  if (preset.id === "recommended") {
    assert.equal(catQuery(w, 0, "EX14016;"), "", `${preset.id}: EX14016; (AUTO) rejected (smart-quick-dial inactive?)`);
    checkCat("EX1401;", "EX14016;");
    assert.equal(catQuery(w, 0, "EX14025;"), "", `${preset.id}: EX14025; (10Hz/1kHz) rejected (vfo-dial-steps inactive?)`);
    checkCat("EX1402;", "EX14025;");
  }
  const tap = key => {
    w.wasm_set_key(0, key, 1);
    step(100);
    w.wasm_set_key(0, key, 0);
    step(250);
  };
  // Band Key Mode opens the picker until the operator opts into stepping.
  // The legacy bandupdown preset always steps and has no Menu 19-05.
  if (preset.modIds.includes("band-key")) {
    checkCat("EX1905;", "EX19050;");
    tap(KEY_IDS.BAND);
    assert.equal(mainRam(0xff2031) & 0x40, 0x40, `${preset.id}: BAND SELECT did not open`);
    tap(KEY_IDS.F);
    assert.equal(mainRam(0xff2031) & 0x40, 0, `${preset.id}: [F] did not cancel BAND SELECT`);
    checkCat("FA;", "FA007000000;");
    checkCat("EX19051;", "");
    checkCat("EX1905;", "EX19051;");
  }
  tap(KEY_IDS.BAND);
  const afterBandUp = catQuery(w, 0, "FA;");
  assert.equal(afterBandUp, "FA010100000;", `${preset.id}: [BAND] tap did not step 40m -> 30m`);

  console.log(
    `PASS WASM ${preset.id} (dist r${info.distribution.revision} ${info.code}, ` +
      `${main.appliedPatches.length} MAIN / ${preset.hasPages ? "HYBRID" : "MODEKEYS"}): ` +
      `VS ok, RM8 ${rm8High}->${rm8Low}, Shift [DNR/IPO/WDH], [F]+[B] 50->47W, BAND -> ${afterBandUp}`
  );
}

export async function verifyRecommendedWasm(zipPath, communityDir) {
  if (!zipPath || !communityDir) {
    throw new Error(
      "Usage: node sim/tests/verify_recommended_wasm.mjs <FT-891_Firmware_Update_2022_12.zip> <891flash-patches-dir>"
    );
  }
  const raw = new Uint8Array(fs.readFileSync(zipPath));
  assert.equal(await sha256Hex(raw), STOCK_ZIP_SHA256, "Stock ZIP SHA-256 mismatch");
  const { mainBytes, panelBytes, dspBytes } = await extractYaesuFirmwareZip(raw);
  const stock = {
    stockMain: mainBytes,
    stockPanel: panelBytes,
    stockDsp: dspBytes,
    stockDspSha256: await sha256Hex(dspBytes),
  };

  const distributionSnapshot = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
  assert.ok(distributionSnapshot, `Missing distribution snapshot r${FIRMWARE_DISTRIBUTION.revision}`);
  const wasmBytes = asset("ft891sim.wasm");

  for (const preset of PRESETS) {
    const { info, prepared } = await preparePreset(stock, preset, communityDir, distributionSnapshot);
    const { main, panel } = prepared.boards;
    const { instance: { exports: w } } = await WebAssembly.instantiate(wasmBytes);
    const mem = new Uint8Array(w.memory.buffer);
    bootAndVerifySlot(w, mem, 0, `${preset.id} (${info.code})`, main.bytes, panel.bytes);
    verifyBootedPreset(w, mem, preset, info, main);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyRecommendedWasm(process.argv[2], process.argv[3]);
}
