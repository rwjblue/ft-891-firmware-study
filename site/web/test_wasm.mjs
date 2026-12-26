/**
 * Offline Node.js verification for site/web/ft891sim.wasm and site/web/patcher.js.
 * Run `mise run test-site` first for the emitted Flash page and WASM.
 * Uses only synthetic H8SX dual-MCU images (zero Yaesu firmware required).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import {
  manifestReport,
  parseVersionInput,
  recipeLinks,
} from "./version_report.js";
import {
  DVS_MODE,
  DEFAULT_CW_MEMORY_1,
  createDvsSlotBank,
  readDvsSnapshot,
  reconcileDvsTransition,
  concatPcmChunks,
  shouldResumeDvsPlayback,
  formatDvsTelemetry,
  seedCwKeyerMemory1,
} from "./dvs_audio.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "./firmware_distribution.js";
import {
  DSP_DAT_MAX_SIZE,
  FLASH_SIZE,
  STOCK_FINGERPRINTS,
  applyDspPatchStack,
  applyPatchJsonStack,
  automaticMainPatchUrl,
  inspectFirmwareImage,
  prepareFlashingImages,
  serializeDspBootTable,
  sha256Hex,
  validatePatchStackMetadata,
} from "./patcher.js";
import {
  crc32Bytes,
  createZipArchive,
  decodeFirmwareFile,
  decodeSfl,
  extractZipEntries,
} from "./sfl_zip.js";
import {
  DISTRIBUTION_PRESETS,
  DSP_DAT_MAX_SIZE as CATALOG_DSP_DAT_MAX_SIZE,
  FT891_SCOPE_DAT_SIZE,
  HISTORICAL_PRESETS,
  FEATURE_BY_ID,
  FEATURE_CATALOG,
  FEATURE_TASK_ORDER,
  FLASH_891_ENGINE_REF,
  FLASH_891_PATCHES_REF,
  MOD_CATEGORY_ORDER,
  PATCH_CATALOG,
  RETIRED_BUILD_MODS,
  RECOMMENDED_PATCH_IDS,
  STOCK_DSP_DAT_SIZE,
  GRID_PROVIDERS,
  computeDspDatBudget,
  dspPatchDatOverhead,
  isPlumbingPatch,
  isRecommendedSelection,
  loadSimulatorStack,
  canonicalModId,
  canonicalOrderPatchIds,
  catalogSelectionQuery,
  fetchCatalogPatchEntry,
  groupCatalogByCategory,
  resolveFeatureId,
  resolveSelectionFromQuery,
  searchFeatures,
  togglePatchSelection,
} from "./catalog.js";
import {
  clearBootSnapshots,
  clearCachedFirmware,
  computeBootSnapshotKey,
  deleteFramBackup,
  listFramBackups,
  loadBootSnapshot,
  loadCachedFirmware,
  markFramBackupDownloaded,
  saveBootSnapshot,
  saveCachedFirmware,
  saveFramBackup,
} from "./fw_cache.js";
import {
  ALIGNMENT_START,
  FRAM_SIGNATURE_HI,
  FRAM_SIGNATURE_LO,
  FRAM_SIZE,
  NEWER_RADIO_STORAGE_KEY,
  PATCH_ARENA_START,
  WebSerialCatTransport,
  buildSprFrame,
  captureVerifiedFramBackup,
  clearNewerRadioNotice,
  findNewerFactoryBoards,
  formatNewerFactoryWarning,
  parseSprReply,
  parseVerReply,
  queryRadioVersionsOverCat,
  readNewerRadioNotice,
  rememberNewerRadioVersions,
  verifyCatAndInspect,
  verifyCatConnection,
  verifyFramBackupPair,
} from "./fram_backup.js";
import {
  KEY_IDS,
  ONE_SHOT_F_TARGETS,
  ONE_SHOT_FAST_TARGETS,
  getControlInfo,
  mapKeyboardEvent,
} from "./controls_meta.js";
import {
  CW_INPUT_STORAGE_KEY,
  CW_MIDI_PRESETS,
  DEFAULT_KEYER_SETTINGS,
  assignCustomMidiNote,
  createKeyerInputState,
  loadKeyerSettings,
  saveKeyerSettings,
  resolveEffectiveMidiConfig,
  shouldAutoSuggestPreset,
  suggestPresetForPortName,
  parseMidiNoteEvent,
  parseMidiKeyMessage,
  sanitizeMidiNote,
  sanitizeMidiChannel,
} from "./cw_input.js";
import {
  BUILD_VERSION_SLOTS,
  V1_MAX_BIT_INDEX,
  buildArtifactManifest,
  buildFirmwareBundleFiles,
  buildShareUrl,
  computeWhatsNew,
  decodeBuildCode,
  decodeBuildDate,
  decodeCrockford,
  encodeBuildCode,
  encodeFirmwareBuildCode,
  encodeBuildDate,
  encodeCrockford,
  formatVsReply,
  parseVsReply,
  spliceAsciiSlot,
  spliceBuildVersionSlots,
} from "./build_id.js";
import {
  buildLastFlashedRecord,
  buildSafeFlashUi,
  flashBuildPreview,
  flashProgress,
  flashResult,
  formatEta,
  trackFlashProgress,
  verifiedCatPort,
  matchesWriteIntent,
  classifySelectedMods,
  clearUncertainWrite,
  computeFlashingPlan,
  computeJourneyStages,
  describeDspBudgetOverflow,
  describeIncompatibleSelectionAction,
  removeIncompatibleMods,
  boardSetup,
  canReuseHeldSession,
  setupCatState,
  supportsDryRun,
  MAIN_SESSION_IDLE_MS,
  describeBoardTransition,
  describeTransitionSteps,
  dryRunContinuation,
  formatExpectedDigest,
  groupFlashModsByEvidence,
  invalidateRadioVersionsForBoard,
  STOCK_BOARD_VERSIONS,
  mergeRadioVersionsSnapshot,
  parseFlashPageQuery,
  runGuardedFlash,
  readUncertainWrite,
  recordBoardWriteSuccess,
  resolveBoardRunStatus,
  beginBackupCapture,
  resolveBackupExports,
  resolveFlashButtonState,
  selectFlashWriter,
  panelMapSummary,
  PANEL_ENGINE_SHA256,
  PANEL_TRANSPORT_SHA256,
  checkPanelSession,
  panelWriteOptions,
  panelWriteResult,
  legacyDecoderHref,
  writeUncertainWrite,
} from "./flash_ui.js";
import {
  SIGNAL_PRESETS,
  HANDS_ON_MISSIONS,
  SYNTHETIC_HF_SIGNALS,
  formatSMeter,
  formatTxPower,
  formatSwr,
  formatVoltage,
  getActiveMissions,
  bootedMainPatchIds,
  captureBootRecipe,
  seedSweepBench,
  sweepReflectedAdc,
  sweepTxHz,
  demoAvailable,
  matchMissionsForInteraction,
  morseKeyDownAtMs,
  computeLiveRxSignal,
  computeRxAudioParams,
  selectDspTargetSlot,
  shouldRebootForDspViewChange,
  readDspRtSnapshot,
  readDspJitPollState,
  formatDspRtTelemetry,
  formatSimFaultMessage,
  createDspJitController,
  computeAdaptiveStepBudget,
} from "./sim_helpers.js";
import { createSimWorkerRuntime } from "./sim_worker.js";
import {
  createKiwiSdrClient,
  parseKiwiEndpoint,
  parseKiwiMsgText,
  parseKiwiSndIqPacket,
} from "./kiwisdr_client.js";
import {
  MOD_CHEAT_SHEET_ENTRIES,
  MOD_GUIDES,
  MOD_PREVIEW_SPECS,
  buildMasterPanelSpec,
  buildOperatorCheatSheet,
  formatCheatSheetText,
} from "./mod_previews.js";
import { majorMinor, operatorEvidence, patchEvidence } from "./patch_evidence.js";
import { buildOperatorManualPdf, manualPdfFilename, sanitizePdfText } from "./manual_pdf.js";
import {
  MODS_RECOMMENDED_IDS,
  buildModsUrl,
  parseModsPageQuery,
  summarizeManualBuildChanges,
  summarizeSelectedBoards,
} from "./mods.js";
import {
  WALKTHROUGH_CHAPTERS,
  WALKTHROUGH_DURATION_SEC,
  WALKTHROUGH_PLAYBACK_RATE,
  findWalkthroughChapter,
} from "./walkthrough.js";
import {
  WASM_TAIL_CALL_PROBE,
  compileAndAttachWasmJit,
  detachWasmJit,
  supportsWasmTailCall,
} from "./c674x_wasm_jit.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function putBe32(buf, off, val) {
  buf[off + 0] = (val >>> 24) & 0xff;
  buf[off + 1] = (val >>> 16) & 0xff;
  buf[off + 2] = (val >>> 8) & 0xff;
  buf[off + 3] = val & 0xff;
}

function buildSyntheticPair(lcdByte) {
  const mainRom = new Uint8Array(FLASH_SIZE).fill(0xff);
  const panelRom = new Uint8Array(FLASH_SIZE).fill(0xff);

  putBe32(mainRom, 0, 0x000400);
  putBe32(mainRom, 88 * 4, 0x000500);
  putBe32(panelRom, 0, 0x000400);
  putBe32(panelRom, 101 * 4, 0x000500);

  const mcode = Uint8Array.from([
    0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
    0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc,
    0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xff, 0x62,
    0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xfe, 0x92,
    0x01, 0x7d, 0x48, 0xf0, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x01, 0x7d, 0x48, 0x8a, 0x00, 0xff, 0x24, 0x49,
    0x01, 0x41, 0x07, 0x00,
    // loop_top (0x0452): echo CAT byte + 1
    0x6a, 0x28, 0x00, 0xff, 0xfe, 0x94,
    0x73, 0x68,
    0x47, 0x1e,
    0x6a, 0x28, 0x00, 0xff, 0xfe, 0x95,
    0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xfe, 0x94,
    0x0a, 0x08,
    0x6a, 0xa8, 0x00, 0xff, 0xfe, 0x93,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xfe, 0x94,
    0x01, 0x80,
    0x5a, 0x00, 0x04, 0x52,
  ]);
  const misr = Uint8Array.from([0x56, 0x70]);
  mainRom.set(mcode, 0x0400);
  mainRom.set(misr, 0x0500);

  const pcode = Uint8Array.from([
    0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
    0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x4c,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xf4,
    0x01, 0x7d, 0x48, 0x08, 0x00, 0xff, 0xff, 0xbc,
    0x01, 0x7d, 0x48, lcdByte, 0x00, 0xff, 0x24, 0xf6,
    0x01, 0x7d, 0x48, 0x40, 0x00, 0xff, 0xfb, 0xa6,
    0x01, 0x41, 0x07, 0x00,
    // loop_top (0x043a): sample keys0 + enc1_lo
    0x6a, 0x28, 0x00, 0xff, 0xfb, 0xa3,
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x01,
    0x6a, 0x28, 0x00, 0xff, 0xff, 0xd7,
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x02,
    0x01, 0x80,
    0x5a, 0x00, 0x04, 0x3a,
  ]);
  panelRom.set(pcode, 0x0400);
  panelRom.set(misr, 0x0500);
  return { mainRom, panelRom };
}

async function testWasmDualSlot() {
  const wasmBytes = fs.readFileSync(path.join(__dirname, "ft891sim.wasm"));
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const w = instance.exports;
  const mem = new Uint8Array(w.memory.buffer);

  assert.equal(w.wasm_slot_count(), 2);
  assert.equal(w.wasm_flash_size(), FLASH_SIZE);
  assert.equal(w.wasm_lcd_size(), 960);
  assert.equal(w.wasm_fram_size(), 32768);

  const slot0 = buildSyntheticPair(0x55);
  const slot1 = buildSyntheticPair(0xaa);

  for (const [s, pair] of [[0, slot0], [1, slot1]]) {
    w.wasm_init(s);
    mem.set(pair.mainRom, w.wasm_main_flash_ptr(s));
    mem.set(pair.panelRom, w.wasm_panel_flash_ptr(s));
    w.wasm_reset(s);
  }

  // Distinct key + dial inputs on slot 0 vs slot 1
  w.wasm_set_key(0, 1, 1); // [F] pressed on slot 0
  w.wasm_turn_main_dial(1, 9);
  w.wasm_cat_write_byte(0, "A".charCodeAt(0));
  w.wasm_cat_write_byte(1, "X".charCodeAt(0));

  assert.equal(w.wasm_step_ms(0, 10), 0);
  assert.equal(w.wasm_step_ms(1, 10), 0);

  // Verify independent LCD framebuffers, DSP handshake, VDD, LEDs, keys, dial, CAT
  assert.equal(mem[w.wasm_lcd_ptr(0)], 0x55);
  assert.equal(mem[w.wasm_lcd_ptr(1)], 0xaa);
  assert.equal(w.wasm_get_dsp_field(0, 2), 1); // link_ready
  assert.equal(w.wasm_get_dsp_field(1, 2), 1);
  assert.equal(w.wasm_get_vdd_dv(0), 138);
  assert.equal(w.wasm_get_leds(0), 0x40);
  assert.equal(w.wasm_read_panel_ram(0, 0xff2101), 0xfd); // [F] bit 1 low
  assert.equal(w.wasm_read_panel_ram(1, 0xff2101), 0xff); // no key pressed
  assert.equal(w.wasm_read_panel_ram(1, 0xff2102), 9);
  assert.equal(w.wasm_cat_read_byte(0), "B".charCodeAt(0));
  assert.equal(w.wasm_cat_read_byte(1), "Y".charCodeAt(0));

  // Verify FRAM persistence across wasm_power_cycle
  const framPtr = w.wasm_fram_ptr(0);
  mem[framPtr + 0x1234] = 0x7e;
  w.wasm_power_cycle(0);
  assert.equal(mem[framPtr + 0x1234], 0x7e);
  assert.equal(mem[framPtr + 0x0008], 0xa5);

  // Verify Phase 4 WASM peripheral exports & board telemetry getter
  w.wasm_set_af_pot(0, 0xb2);
  assert.equal(w.wasm_get_board_field(0, 13), 0xb2);
  w.wasm_set_fc50(0, 1, 250);
  w.wasm_set_fc50_load(0, 32, 11, 600);
  assert.equal(w.wasm_get_board_field(0, 8), 1); // fc50_attached
  assert.equal(w.wasm_get_board_field(0, 9), 0); // fc50_wait_active
  assert.equal(w.wasm_get_board_field(0, 16), 0); // fc50_matched
  assert.equal(w.wasm_get_board_field(0, 18), 32); // fc50_swr10
  assert.equal(w.wasm_get_board_field(0, 19), 0); // fc50_mem_count
  assert.equal(w.wasm_get_board_field(0, 20), 0); // fc50_tune_count
  w.wasm_set_fc50_load(0, 0, 11, 600);
  w.wasm_set_fc50(0, 0, 0);
  assert.equal(w.wasm_get_board_field(0, 8), 0);

  // Virtual ATAS-120A exports & telemetry fields (21..27)
  w.wasm_set_atas(0, 1, 290000, 12, 45, 1);
  assert.equal(w.wasm_get_board_field(0, 21), 1); // atas_attached
  assert.equal(w.wasm_get_board_field(0, 22), 0); // atas_motor_dir
  assert.equal(w.wasm_get_board_field(0, 23), 290000); // atas_pos_um
  assert.equal(w.wasm_get_board_field(0, 24), 290000); // atas_target_um (default 14.2 MHz)
  assert.equal(w.wasm_get_board_field(0, 25), 12); // atas_swr10
  assert.equal(w.wasm_get_board_field(0, 26), 1); // atas_overcurrent
  assert.equal(w.wasm_get_board_field(0, 27), 0); // atas_move_ms
  w.wasm_set_atas(0, 0, -1, 12, 45, 0);
  assert.equal(w.wasm_get_board_field(0, 21), 0);
  assert.equal(w.wasm_get_board_field(0, 26), 0);
  w.wasm_set_cw_key(0, 1, 0, 0);
  w.wasm_set_cw_key(0, 0, 0, 0);
  w.wasm_turn_enc3(0, 3);
  w.wasm_set_wdt_timeout(0, 0, 0);
  assert.equal(w.wasm_get_dsp_field(0, 27), 0); // dvs_mode IDLE
  assert.equal(w.wasm_get_dsp_field(0, 31), 0x1c); // default CH1 & CH2 populated, CH3..CH5 empty
  assert.equal(w.wasm_get_dsp_field(0, 33), 5476); // default CH1 duration
  assert.equal(w.wasm_get_dsp_field(0, 34), 3881); // default CH2 duration
  assert.equal(w.wasm_get_dsp_field(0, 35), 0); // default CH3 empty
  w.wasm_set_dvs_playback(0, 100, 0x02);
  assert.equal(w.wasm_get_dsp_field(0, 31), 0x02);
  assert.equal(w.wasm_get_dsp_field(0, 33), 100);
  assert.equal(w.wasm_get_dsp_field(0, 34), 0);
  w.wasm_set_dvs_channel(0, 1, 50, 0);
  assert.equal(w.wasm_get_dsp_field(0, 31), 0x00);
  assert.equal(w.wasm_get_dsp_field(0, 34), 50);
  w.wasm_set_dvs_playback(0, 0, 0);
  assert.equal(w.wasm_get_dsp_field(0, 31), 0x1f); // duration 0 marks all slots empty
  assert.equal(w.wasm_step_ms(0, 2), 0);
  assert.ok(w.wasm_get_board_field(0, 11) >= 0); // main_kinsns
  assert.ok(w.wasm_get_board_field(0, 12) >= 0); // panel_kinsns
  assert.equal(w.wasm_get_board_field(0, 14), 0); // sidetone_hz (off)
  assert.equal(w.wasm_get_board_field(0, 15), 1); // rf_scope_enabled (default on)
  w.wasm_set_rf_scope(0, 0);
  assert.equal(w.wasm_get_board_field(0, 15), 0);
  w.wasm_set_rf_scope(0, 1);
  assert.equal(w.wasm_get_board_field(0, 15), 1);
}

function testSweepSelection() {
  const main = new DataView(new ArrayBuffer(0x10000));
  main.setUint32(0x20ba, 7_000_000); // temporary CAT work record
  main.setUint32(0x23a6, 7_184_000);
  const wasm = { wasm_read_main_ram: (slot, addr) => slot === 1 ? main.getUint8(addr - 0xff0000) : 0 };
  assert.equal(sweepTxHz(wasm, 1), 7_184_000);

  const fram = new Uint8Array(256).fill(255);
  seedSweepBench({ memory: fram, wasm_fram_ptr: () => 0, wasm_fram_size: () => fram.length }, 1);
  assert.deepEqual([fram[0xdf], fram[0xe3], fram[0xe7]], [128, 128, 128]);
  assert.deepEqual([fram[0x3b], fram[0x3c], fram[0xd1], fram[0xd2]], [255, 192, 32, 255]);
  for (const hz of [1_900_000, 7_140_000, 10_125_000, 14_170_000, 50_125_000]) {
    assert.ok(sweepReflectedAdc(hz, 100) < sweepReflectedAdc(hz + 20_000, 100));
  }

  const query = "?mods=profiles,swr-sweep";
  const selected = new Set(["profiles", "key-bus", "swr-sweep"]);
  assert.deepEqual(parseModsPageQuery(query).selectedIds, selected);
  assert.deepEqual(resolveSelectionFromQuery(query).patchIds, selected);
  const shared = buildModsUrl("https://example.org/features.html", { selectedIds: selected });
  assert.deepEqual(parseFlashPageQuery(new URL(shared).search).selectedIds, selected);
  assert.deepEqual(togglePatchSelection(selected, "key-bus", false).nextIds, selected);
  const ids = ["key-bus", "swr-sweep"];
  assert.match(formatCheatSheetText(ids), /transmits automatically/);
  assert.match(formatCheatSheetText(ids), /repeat\s+until\s+stopped/);
  const pdf = new TextDecoder("latin1").decode(buildOperatorManualPdf(ids));
  assert.match(pdf, /SWR Sweep/);
  assert.match(pdf, /transmits automatically/);
}

async function testPatcher() {
  const stockMain = new Uint8Array(64).fill(0xff);
  const stockPanel = new Uint8Array(64).fill(0xff);
  stockMain[0x10] = 0x11;
  stockPanel[0x20] = 0x22;
  const mainSha = await sha256Hex(stockMain);
  const panelSha = await sha256Hex(stockPanel);

  const info = await inspectFirmwareImage(stockMain, "main");
  assert.equal(info.isStock, false);
  assert.equal(info.sha256, mainSha);

  const p1 = {
    id: "p1",
    name: "Patch One",
    version: "1.0",
    targets: {
      main: {
        base_size: 64,
        base_sha256: mainSha,
        regions: [{ offset: "0x10", expect: "11", hex: "99" }],
      },
      panel: {
        base_size: 64,
        base_sha256: panelSha,
        regions: [{ offset: "0x20", expect: "22", hex: "88" }],
      },
    },
  };
  const res = await applyPatchJsonStack(stockMain, stockPanel, [p1]);
  assert.equal(res.mainBytes[0x10], 0x99);
  assert.equal(res.panelBytes[0x20], 0x88);
  assert.equal(stockMain[0x10], 0x11); // original unmodified

  // Expect mismatch must fail closed
  const badExpect = {
    id: "bad-expect",
    targets: {
      main: {
        base_size: 64,
        regions: [{ offset: "0x10", expect: "00", hex: "99" }],
      },
    },
  };
  await assert.rejects(() => applyPatchJsonStack(stockMain, stockPanel, [badExpect]), /expect mismatch/);

  // Overlap collision across patches must fail closed
  const collide = {
    id: "p2",
    targets: {
      main: {
        base_size: 64,
        regions: [{ offset: "0x10", hex: "77" }],
      },
    },
  };
  await assert.rejects(() => applyPatchJsonStack(stockMain, stockPanel, [p1, collide]), /byte collision/);

  // Metadata validation: requires, conflicts, duplicate IDs, and allocations
  const reqMod = {
    id: "dep-mod",
    requires: ["p1"],
    allocations: {
      main_ram: [{ start: "0xff9000", end: "0xff9004" }],
      fram: [{ start: "0x5800", size: 16 }],
    },
    targets: {
      main: { base_size: 64, regions: [{ offset: "0x12", hex: "aa" }] },
    },
  };
  await assert.rejects(
    () => applyPatchJsonStack(stockMain, stockPanel, [reqMod]),
    /requires missing patch "p1"/
  );
  const okDep = await applyPatchJsonStack(stockMain, stockPanel, [p1, reqMod]);
  assert.equal(okDep.mainBytes[0x12], 0xaa);

  const conflictMod = {
    id: "conflict-mod",
    conflicts: ["p1"],
    targets: { main: { base_size: 64, regions: [{ offset: "0x14", hex: "bb" }] } },
  };
  await assert.rejects(
    () => applyPatchJsonStack(stockMain, stockPanel, [p1, conflictMod]),
    /conflicts with patch "p1"/
  );

  // Duplicate ID must fail closed
  assert.throws(() => validatePatchStackMetadata([p1, { ...p1 }]), /Duplicate patch ID "p1"/);

  // Overlapping RAM allocation must fail closed, while adjacent non-overlapping succeeds
  const ramOverlap = {
    id: "ram-overlap",
    allocations: { main_ram: [{ start: "0xff9002", end: "0xff9006" }] },
    targets: { main: { base_size: 64, regions: [{ offset: "0x16", hex: "cc" }] } },
  };
  await assert.rejects(
    () => applyPatchJsonStack(stockMain, stockPanel, [p1, reqMod, ramOverlap]),
    /allocations\.main_ram .* overlaps dep-mod/
  );

  const ramAdjacent = {
    id: "ram-adjacent",
    allocations: {
      main_ram: [{ start: "0xff9004", end: "0xff9008" }],
      fram: [{ start: "0x5810", end: "0x5820" }],
    },
    targets: { main: { base_size: 64, regions: [{ offset: "0x16", hex: "cc" }] } },
  };
  const okAdj = await applyPatchJsonStack(stockMain, stockPanel, [p1, reqMod, ramAdjacent]);
  assert.equal(okAdj.mainBytes[0x16], 0xcc);

  // Per-target requires (e.g. eco-dim: MAIN-only buses + empty PANEL requires)
  const ecoLike = {
    id: "eco-dim-sim",
    requires: ["p1"],
    targets: {
      main: {
        base_size: 64,
        requires: ["p1"],
        regions: [{ offset: "0x18", hex: "dd" }],
      },
      panel: {
        base_size: 64,
        requires: [],
        regions: [{ offset: "0x18", hex: "ee" }],
      },
    },
  };
  const okEco = await applyPatchJsonStack(stockMain, stockPanel, [p1, ecoLike]);
  assert.equal(okEco.mainBytes[0x18], 0xdd);
  assert.equal(okEco.panelBytes[0x18], 0xee);
  assert.throws(
    () => validatePatchStackMetadata([{ id: "bad-target-req", targets: { panel: { requires: "p1", regions: [] } } }]),
    /\(panel\): "requires" must be an array/
  );

  // When vendored 891flash patch.js is present (fetched at site build time),
  // verify applyPatches stacks eco-dim-style per-target requires on standalone PANEL
  // and supports dat-l2 DSP stacking plus hardened validateDSP().
  const vendorPatchPath = path.join(__dirname, "vendor/891flash/patch.js");
  if (fs.existsSync(vendorPatchPath)) {
    const { applyPatches, parseDSP, serializeDSP, sha256hex } = await import(
      new URL("./vendor/891flash/patch.js", import.meta.url).href
    );
    const vMain = new Uint8Array(64).fill(0xff);
    vMain[0] = 0xaa;
    const vPanel = new Uint8Array(64).fill(0xff);
    vPanel[0] = 0x55;
    const vMainHash = await sha256hex(vMain);
    const vPanelHash = await sha256hex(vPanel);
    const keyBus = {
      id: "key-bus",
      name: "Key Bus",
      targets: {
        main: { base_size: 64, base_sha256: vMainHash, regions: [{ offset: "0x10", hex: "11", expect: "ff" }] },
      },
    };
    const ecoDim = {
      id: "eco-dim",
      name: "Eco Dim",
      requires: ["key-bus"],
      targets: {
        main: {
          base_size: 64,
          base_sha256: vMainHash,
          requires: ["key-bus"],
          regions: [{ offset: "0x12", hex: "22", expect: "ff" }],
        },
        panel: {
          base_size: 64,
          base_sha256: vPanelHash,
          requires: [],
          regions: [{ offset: "0x12", hex: "33", expect: "ff" }],
        },
      },
    };
    const panelRes = await applyPatches(vPanel, [{ patch: ecoDim, target: "panel" }]);
    assert.equal(panelRes.image[0x12], 0x33);
    assert.equal(panelRes.applied.length, 1);
    await assert.rejects(
      applyPatches(vMain, [{ patch: ecoDim, target: "main" }]),
      /requires patch "key-bus"/
    );
    const mainRes = await applyPatches(vMain, [
      { patch: keyBus, target: "main" },
      { patch: ecoDim, target: "main" },
    ]);
    assert.equal(mainRes.image[0x10], 0x11);
    assert.equal(mainRes.image[0x12], 0x22);

    // dat-l2 multi-DSP stacking in vendored 891flash/patch.js
    const stockDsp = serializeDSP(0x11802000, [
      { addr: 0x11802000, data: new Uint8Array(32).fill(0x11) },
    ]);
    const stockDspHash = await sha256hex(stockDsp);
    const dspModA = {
      id: "dsp-a",
      name: "DSP A",
      targets: {
        dsp: {
          format: "dat-l2",
          base_size: stockDsp.length,
          base_sha256: stockDspHash,
          sections: [{ address: "0x1183e000", hex: "a1a2a3a4" }],
          regions: [{ offset: "0x11802004", expect: "1111", hex: "aabb" }],
        },
      },
    };
    const dspModB = {
      id: "dsp-b",
      name: "DSP B",
      targets: {
        dsp: {
          format: "dat-l2",
          base_size: stockDsp.length,
          base_sha256: stockDspHash,
          sections: [{ address: "0x1183d000", hex: "b1b2b3b4" }],
          regions: [{ offset: "0x1180200c", expect: "1111", hex: "ccdd" }],
        },
      },
    };
    const dspStacked = await applyPatches(stockDsp, [
      { patch: dspModA, target: "dsp" },
      { patch: dspModB, target: "dsp" },
    ]);
    const parsedStacked = parseDSP(dspStacked.image);
    assert.equal(parsedStacked.sections.length, 3);
    assert.equal(parsedStacked.sections[0].data[4], 0xaa);
    assert.equal(parsedStacked.sections[0].data[12], 0xcc);

    const vendorFlashPath = path.join(__dirname, "vendor/891flash/flash.js");
    if (fs.existsSync(vendorFlashPath)) {
      const { validateDSP } = await import(
        new URL("./vendor/891flash/flash.js", import.meta.url).href
      );
      validateDSP(dspStacked.image);
      const lowL2 = serializeDSP(0x11802000, [
        { addr: 0x11800000, data: new Uint8Array(4) },
        { addr: 0x11802000, data: new Uint8Array(8) },
      ]);
      assert.throws(() => validateDSP(lowL2), /l2_unloaded_low/);
    }
  }
}

function buildSrec(rtype, addr, data) {
  const addrBytes = rtype === "2"
    ? [(addr >>> 16) & 0xff, (addr >>> 8) & 0xff, addr & 0xff]
    : [(addr >>> 8) & 0xff, addr & 0xff];
  const count = addrBytes.length + data.length + 1;
  const body = [...addrBytes, ...data];
  let sum = count;
  for (const b of body) sum += b;
  const chk = (~sum) & 0xff;
  return (
    "S" +
    rtype +
    count.toString(16).toUpperCase().padStart(2, "0") +
    body.map((b) => b.toString(16).toUpperCase().padStart(2, "0")).join("") +
    chk.toString(16).toUpperCase().padStart(2, "0")
  );
}

function encodeSyntheticSfl(records) {
  const table = [
    0x1e, 0x27, 0x1b, 0x12, 0x11, 0x16, 0x19, 0x17,
    0x24, 0x25, 0x29, 0x1c, 0x0d, 0x0b, 0x06, 0x04,
    0x03, 0x01, 0x02, 0x05, 0x07, 0x0c, 0x0e, 0x0f,
    0x18, 0x1d, 0x20, 0x22, 0x2a, 0x2b, 0x08, 0x09,
    0x0a, 0x10, 0x13, 0x14, 0x15, 0x1a, 0x1f, 0x21,
    0x28, 0x23, 0x26,
  ];
  let ctr = 0;
  const encStr = (s) => {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      out.push((s.charCodeAt(i) + table[ctr]) & 0xff);
      ctr = (ctr + 1) % table.length;
    }
    return Buffer.from(out);
  };
  const lines = [Buffer.from("; Synthetic SFL test header")];
  for (let i = 0; i < records.length; i++) {
    if (i === 0) {
      lines.push(Buffer.concat([Buffer.from("VS"), encStr(records[i].slice(2))]));
    } else {
      lines.push(encStr(records[i]));
    }
  }
  return new Uint8Array(Buffer.concat(lines.flatMap((l) => [l, Buffer.from("\r\n")])));
}

function buildSyntheticZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const rawBuf = Buffer.from(data);
    const compBuf = deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = deflate ? 8 : 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, compBuf);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...localParts, cdBuf, eocd]));
}

async function testSflAndZip() {
  const sfl = encodeSyntheticSfl([
    buildSrec("0", 0x0000, [0x48, 0x49]),
    buildSrec("1", 0x0010, [0xde, 0xad, 0xbe, 0xef]),
    buildSrec("2", 0x020004, [0x12, 0x34]),
    buildSrec("9", 0x0000, []),
  ]);
  for (const addr of [FLASH_SIZE - 1, FLASH_SIZE, FLASH_SIZE + 1]) {
    const bad = encodeSyntheticSfl([buildSrec("0", 0, []), buildSrec("2", addr, [1, 2]), buildSrec("9", 0, [])]);
    assert.throws(() => decodeSfl(bad), /outside flash/);
  }
  const img = decodeSfl(sfl);
  assert.equal(img.length, FLASH_SIZE);
  assert.equal(img[0x0000], 0xff);
  assert.deepEqual(Array.from(img.subarray(0x0010, 0x0014)), [0xde, 0xad, 0xbe, 0xef]);
  assert.deepEqual(Array.from(img.subarray(0x020004, 0x020006)), [0x12, 0x34]);

  const auto = decodeFirmwareFile(sfl, "TEST.SFL");
  assert.equal(auto.format, "sfl");
  assert.equal(auto.bytes[0x0010], 0xde);

  assert.throws(() => decodeSfl(new Uint8Array([0x01, 0x02, 0x03])), /No VS record/);

  const zipBytes = buildSyntheticZip([
    { name: "nested/TEST_M.SFL", data: sfl, deflate: true },
    { name: "nested/RAW.bin", data: new Uint8Array([1, 2, 3, 4]), deflate: false },
    { name: "readme.txt", data: Buffer.from("ignored"), deflate: false },
  ]);
  const extracted = await extractZipEntries(zipBytes);
  assert.equal(extracted.has("nested/TEST_M.SFL"), true);
  assert.equal(extracted.has("nested/RAW.bin"), true);
  assert.equal(extracted.has("readme.txt"), false);
  const fromZip = decodeSfl(extracted.get("nested/TEST_M.SFL"));
  assert.equal(fromZip[0x0011], 0xad);
}

// Expected order is independent of the resolver. Both the simulator and
// the radio builder must include each provider exactly once, without
// assigning any of them a selection bit.
const gridProviders = ["lifecycle-bus", "function-pages"];
const sweepProviders = ["scratch-bus", "swr-meter", "swr-replay"];
const providerCases = [
  [[], []],
  [["menu-favorites"], ["display-bus"]],
  [["swr-hold"], ["display-bus", "badge-bus", "swr-meter", "menu-bus"]],
  [["s-meter-hold"], ["display-bus", "badge-bus", "menu-bus"]],
  [["swr-hold", "s-meter-hold"], ["display-bus", "badge-bus", "swr-meter", "menu-bus"]],
  [["profiles"], gridProviders],
  [["quick-tune"], [...gridProviders, "tx-bus", "display-bus", "menu-bus", "swr-meter"]],
  [["profiles", "quick-tune"], [...gridProviders, "tx-bus", "display-bus", "menu-bus", "swr-meter"]],
  [["swr-sweep"], [...gridProviders, ...sweepProviders, "tx-bus"]],
  [["swr-sweep", "swr-hold", "s-meter-hold"],
    [...gridProviders, ...sweepProviders, "tx-bus", "display-bus", "badge-bus", "menu-bus"]],
  [["quick-tune", "swr-sweep"], [...gridProviders, "tx-bus", "display-bus", "menu-bus", "swr-meter", "scratch-bus", "swr-replay"]],
  [["menu-favorites", "profiles", "quick-tune", "swr-sweep"],
    ["display-bus", ...gridProviders, "tx-bus", "menu-bus", "swr-meter", "scratch-bus", "swr-replay"]],
  [["dynamic-power"], gridProviders],
  [["eco-dim"], ["lifecycle-bus", "menu-bus"]],
  [["atas-tune"], ["menu-bus"]],
  [["swr-tone"], ["tx-bus", "swr-meter", "menu-bus"]],
  [["band-key"], ["menu-bus"]],
  [["voice-memory-repeat"], ["lifecycle-bus", "display-bus", "badge-bus"]],
];

async function testCatalogAndBundledPatches() {
  assert.ok(PATCH_CATALOG.length >= 16);
  assert.ok(DISTRIBUTION_PRESETS.length >= 3);
  assert.ok(HISTORICAL_PRESETS.some((p) => p.id === "franco-proven"));

  const groupedAll = groupCatalogByCategory(PATCH_CATALOG);
  assert.deepEqual(
    groupedAll.map((g) => g.category),
    MOD_CATEGORY_ORDER
  );
  assert.equal(
    groupedAll.reduce((sum, g) => sum + g.items.length, 0),
    PATCH_CATALOG.length
  );
  const groupedRec = groupCatalogByCategory(PATCH_CATALOG.filter((p) => p.inRecommended));
  assert.ok(groupedRec.length >= 3);
  assert.equal(
    groupedRec.reduce((sum, g) => sum + g.items.length, 0),
    PATCH_CATALOG.filter((p) => p.inRecommended).length
  );
  const withCustom = groupCatalogByCategory([
    { id: "x", category: "Audio" },
    { id: "y", category: "Display & Metering" },
  ]);
  assert.deepEqual(
    withCustom.map((g) => g.category),
    ["Display & Metering", "Audio"]
  );

  // Enabling menu-favorites, profiles, or quick-tune must pull in required key-bus
  const r1 = togglePatchSelection(new Set(), "menu-favorites", true);
  assert.equal(r1.nextIds.has("key-bus"), true);
  assert.equal(r1.nextIds.has("menu-favorites"), true);
  const rProf = togglePatchSelection(new Set(), "profiles", true);
  assert.equal(rProf.nextIds.has("key-bus"), true);
  assert.equal(rProf.nextIds.has("profiles"), true);
  const rQt = togglePatchSelection(new Set(), "quick-tune", true);
  assert.equal(rQt.nextIds.has("key-bus"), true);
  assert.equal(rQt.nextIds.has("quick-tune"), true);
  const rAt = togglePatchSelection(new Set(), "atas-tune", true);
  assert.equal(rAt.nextIds.has("key-bus"), false);
  assert.equal(rAt.nextIds.has("atas-tune"), true);
  const rBk = togglePatchSelection(new Set(["bandupdown"]), "band-key", true);
  assert.equal(rBk.nextIds.has("key-bus"), true);
  assert.equal(rBk.nextIds.has("band-key"), true);
  assert.equal(rBk.nextIds.has("bandupdown"), false);
  const rEco = togglePatchSelection(new Set(), "eco-dim", true);
  assert.equal(rEco.nextIds.has("key-bus"), true);
  assert.equal(rEco.nextIds.has("eco-dim"), true);
  const rSleep = togglePatchSelection(new Set(), "idle-sleep", true);
  assert.equal(rSleep.nextIds.has("key-bus"), false);
  assert.equal(rSleep.nextIds.has("idle-sleep"), true);
  const rDspIdle = togglePatchSelection(new Set(), "dsp-idle", true);
  assert.equal(rDspIdle.nextIds.has("key-bus"), false);
  assert.equal(rDspIdle.nextIds.has("dsp-idle"), true);
  const rCw = togglePatchSelection(new Set(), "cw-decode", true);
  assert.equal(rCw.nextIds.has("key-bus"), true);
  assert.equal(rCw.nextIds.has("cw-decode"), true);
  const rTrueIpo = togglePatchSelection(new Set(), "true-ipo", true);
  assert.equal(rTrueIpo.nextIds.has("key-bus"), false);
  assert.equal(rTrueIpo.nextIds.has("true-ipo"), true);
  const rScopeBand = togglePatchSelection(new Set(), "scope-band-switch", true);
  assert.equal(rScopeBand.nextIds.has("key-bus"), false);
  assert.equal(rScopeBand.nextIds.has("scope-band-switch"), true);
  const rCtcss = togglePatchSelection(new Set(), "ctcss-lpf-sync", true);
  assert.equal(rCtcss.nextIds.has("key-bus"), false);
  assert.equal(rCtcss.nextIds.has("ctcss-lpf-sync"), true);
  // cessb and cat-dvs-upload now stack simultaneously under 128 KiB (4-way DSP compaction)
  const rCessbStack = togglePatchSelection(new Set(["cat-dvs-upload"]), "cessb", true, { includeNonSimulatable: true });
  assert.equal(rCessbStack.nextIds.has("cessb"), true);
  assert.equal(rCessbStack.nextIds.has("cat-dvs-upload"), true);
  assert.equal(rCessbStack.nextIds.has("key-bus"), false);

  // Enabling modekeys must swap out softkey-pages
  const r2 = togglePatchSelection(new Set(["key-bus", "softkey-pages"]), "modekeys", true);
  assert.equal(r2.nextIds.has("modekeys"), true);
  assert.equal(r2.nextIds.has("softkey-pages"), false);

  assert.equal(r2.nextIds.has("key-bus"), false);

  // The provider remains until the last dependent is removed.
  const r3 = togglePatchSelection(new Set(["key-bus", "menu-favorites", "shift-multi", "voltmeter"]), "menu-favorites", false);
  assert.deepEqual(r3.nextIds, new Set(["key-bus", "shift-multi", "voltmeter"]));
  assert.deepEqual(togglePatchSelection(r3.nextIds, "shift-multi", false).nextIds, new Set(["voltmeter"]));

  // All local bundled patches must be valid JSON with zero stock expect fields
  const localPatches = [...PATCH_CATALOG, ...GRID_PROVIDERS].filter((p) => p.source?.type === "local");
  assert.equal(localPatches.length, 43);
  const readPatch = id => JSON.parse(fs.readFileSync(path.join(__dirname, "patches", id + ".patch.json")));
  for (const [tools, providers] of providerCases) {
    const ids = ["key-bus", ...tools];
    const stack = await loadSimulatorStack(ids, readPatch);
    assert.deepEqual(stack.map(p => p.id), [...providers, ...ids]);
    assert.doesNotMatch(catalogSelectionQuery(tools), /key-bus|function-pages|lifecycle-bus|tx-bus|display-bus|badge-bus|swr-meter|menu-bus/);
  }
  const seenOffsets = { main: new Set(), panel: new Set(), dsp: new Set() };
  const localPatchObjs = [];
  for (const p of localPatches) {
    const bytes = fs.readFileSync(path.join(__dirname, p.source.url));
    assert.equal(await sha256Hex(bytes), p.source.sha256, `Review evidence before updating ${p.id}`);
    const raw = bytes.toString("utf8");
    const obj = JSON.parse(raw);
    assert.equal(obj.id, p.id);
    assert.deepEqual(p.aliases ?? [], obj.aliases ?? [], `Sync aliases for ${p.id}`);
    for (const bucket of ["main_ram", "fram", "main_slots", "panel_slots"]) {
      assert.ok(Array.isArray(obj.allocations?.[bucket]), `${p.id}: missing allocations.${bucket}`);
    }
    localPatchObjs.push(obj);
    for (const [board, tgt] of Object.entries(obj.targets)) {
      for (const reg of tgt.regions ?? []) {
        assert.equal("expect" in reg, false, `${p.id} must not bundle stock expect bytes`);
        const off = parseInt(reg.offset, 16);
        const len = reg.hex.length / 2;
        for (let i = 0; i < len; i++) {
          const a = off + i;
          assert.equal(seenOffsets[board].has(a), false, `bundled patch collision at ${board} 0x${a.toString(16)}`);
          seenOffsets[board].add(a);
        }
      }
      for (const sec of tgt.sections ?? []) {
        assert.equal("expect" in sec, false, `${p.id} must not bundle stock expect bytes`);
        const off = parseInt(sec.address, 16);
        const len = sec.hex.length / 2;
        for (let i = 0; i < len; i++) {
          const a = off + i;
          assert.equal(seenOffsets[board].has(a), false, `bundled patch collision at ${board} 0x${a.toString(16)}`);
          seenOffsets[board].add(a);
        }
      }
    }
  }
  // All local bundled patches (including both cessb and cat-dvs-upload after DSP compaction) stack cleanly.
  validatePatchStackMetadata(localPatchObjs);
  const checkExtra = (extra) => validatePatchStackMetadata([...localPatchObjs, extra]);
  for (const id of ["ifshift_preserve", "ifshift-preserve"]) {
    assert.throws(() => checkExtra({ id }), /Retired patches are not supported: ifshift_preserve/);
  }
  assert.throws(() => checkExtra({ name: "FT-891 IF-SHIFT/WIDTH preserve across band change" }), /Retired patches are not supported: ifshift_preserve/);
  assert.throws(() => checkExtra({ targets: { MAIN: { regions: [{ offset: "0x3202" }, { offset: 0x323c }] } } }), /Retired patches are not supported: ifshift_preserve/);
  assert.throws(() => checkExtra({ name: "FT-891 Per-Mode Soft Keys" }), /softkey-pages: conflicts/);
  const renamed = { targets: { MAIN: { regions: [{ offset: "0x15ee" }, { offset: 0x2f600 }] } } };
  assert.throws(() => checkExtra(renamed), /softkey-pages: conflicts/);
  assert.throws(() => checkExtra({ ...renamed, id: "other" }), /Conflicting upstream/);
  validatePatchStackMetadata([{ id: "my_mod" }, { id: "dep", requires: ["my-mod"] }]);
  for (const bucket of ["main_ram", "fram", "main_slots"]) {
    const owner = localPatchObjs.find((p) => p.allocations?.[bucket]?.length);
    const allocations = { [bucket]: owner.allocations[bucket] };
    assert.throws(() => checkExtra({ id: "extra", allocations }), /overlaps/);
  }
  for (const preset of DISTRIBUTION_PRESETS) assert.ok(!preset.patchIds.includes("waitdefer"));
  const proven = HISTORICAL_PRESETS.find((p) => p.id === "franco-proven");
  assert.deepEqual(proven.patchIds, ["voltmeter", "modekeys", "ifshift_preserve"]);
  assert.equal(patchEvidence("ifshift_preserve", "3.1").status, "bench");
  assert.equal(canonicalOrderPatchIds(DISTRIBUTION_PRESETS[0].patchIds).length, 21);
  const band = PATCH_CATALOG.find((p) => p.id === "bandupdown");
  assert.equal(band.status, "cpu");
  assert.equal(band.statusLabel, "Simulator tested");
  assert.equal(band.version, "2.0");
  assert.match(band.gesture, /MODE SELECT/);
  const eq = PATCH_CATALOG.find((p) => p.id === "eq");
  assert.equal(eq.status, "bench");
  assert.equal(eq.statusLabel, "Radio tested");
  assert.equal(eq.version, "1.0");
  assert.deepEqual(eq.conflicts, ["scope"]);
  assert.equal(GRID_PROVIDERS.some((p) => p.id === "keyhook-chain" && p.source.type === "remote"), true);
  assert.match(FLASH_891_PATCHES_REF, /^[0-9a-f]{40}$/);
  assert.match(FLASH_891_ENGINE_REF, /^[0-9a-f]{40}$/);
  assert.equal(band.source.url, `https://raw.githubusercontent.com/rwjblue/891flash/${FLASH_891_PATCHES_REF}/patches/ft891_bandupdown.patch.json`);
  assert.match(band.source.sha256, /^[0-9a-f]{64}$/);
  assert.equal(parseFlashPageQuery("").selectedIds.has(band.id), false);
  assert.equal(parseFlashPageQuery("").selectedIds.has("band-key"), true);

  // URL query parameter resolution for deep links into simulator.html
  const qDefault = resolveSelectionFromQuery("");
  assert.equal(qDefault.hasExplicitSelection, false);
  assert.deepEqual(qDefault.patchIds, new Set(RECOMMENDED_PATCH_IDS));
  assert.equal(qDefault.patchIds.has("swr-sweep"), true);
  for (const id of ["swr-hold", "s-meter-hold"]) {
    assert.equal(qDefault.patchIds.has(id), false);
    assert.equal(resolveSelectionFromQuery("?preset=recommended-modekeys").patchIds.has(id), false);
    assert.deepEqual(resolveSelectionFromQuery("?mods=" + id).patchIds, new Set([id]));
    assert.deepEqual(parseFlashPageQuery("?mods=" + id).selectedIds, new Set([id]));
    assert.deepEqual((await loadSimulatorStack([id], readPatch)).map(p => p.id),
      ["display-bus", "badge-bus", ...(id === "swr-hold" ? ["swr-meter"] : []), "menu-bus", id]);
  }
  assert.equal(qDefault.view, null);
  assert.equal(qDefault.theme, null);

  const qPreset = resolveSelectionFromQuery("?preset=recommended-modekeys&view=patched&theme=amber");
  assert.equal(qPreset.hasExplicitSelection, true);
  assert.equal(qPreset.patchIds.has("modekeys"), true);
  assert.equal(qPreset.patchIds.has("swr-sweep"), true);
  assert.equal(qPreset.patchIds.has("softkey-pages"), false);
  assert.equal(qPreset.view, "patched");
  assert.equal(qPreset.theme, "amber");

  const qStock = resolveSelectionFromQuery("?preset=stock");
  assert.equal(qStock.hasExplicitSelection, true);
  assert.equal(qStock.patchIds.size, 0);

  const qMods = resolveSelectionFromQuery("?mods=menu-favorites,voltmeter");
  assert.equal(qMods.hasExplicitSelection, true);
  assert.equal(qMods.patchIds.has("key-bus"), true);
  assert.equal(qMods.patchIds.has("menu-favorites"), true);
  assert.equal(qMods.patchIds.has("voltmeter"), true);
  assert.equal(qMods.patchIds.size, 3);

  const qUnknown = resolveSelectionFromQuery("?mods=nonexistent&view=bogus&theme=bogus&demo=bogus");
  assert.match(qUnknown.error, /unknown or ambiguous/);
  assert.equal(qUnknown.patchIds.size, 0);
  assert.equal(qUnknown.view, null);
  assert.equal(qUnknown.theme, null);
  assert.equal(qUnknown.demo, null);

  const qDemo = resolveSelectionFromQuery("?mods=dual-tx-meter&demo=dual-tx");
  assert.equal(qDemo.hasExplicitSelection, true);
  assert.equal(qDemo.patchIds.has("dual-tx-meter"), true);
  assert.equal(qDemo.demo, "dual-tx");

  const qFc50 = resolveSelectionFromQuery("?mods=waitdefer&demo=fc50-waitdefer");
  assert.equal(qFc50.hasExplicitSelection, true);
  assert.equal(qFc50.patchIds.has("waitdefer"), true);
  assert.equal(qFc50.demo, "fc50-waitdefer");

  const qQuickTune = resolveSelectionFromQuery("?mods=quick-tune,data-wide-default&demo=quick-tune");
  assert.equal(qQuickTune.hasExplicitSelection, true);
  assert.equal(qQuickTune.patchIds.has("key-bus"), true);
  assert.equal(qQuickTune.patchIds.has("quick-tune"), true);
  assert.equal(qQuickTune.patchIds.has("data-wide-default"), true);
  assert.equal(qQuickTune.demo, "quick-tune");
  const qAtas = resolveSelectionFromQuery("?mods=atas-tune&demo=atas-tune");
  assert.equal(qAtas.hasExplicitSelection, true);
  assert.equal(qAtas.patchIds.has("key-bus"), false);
  assert.equal(qAtas.patchIds.has("atas-tune"), true);
  assert.equal(qAtas.demo, "atas-tune");
}

function makeMockIndexedDb() {
  const stores = new Map([
    ["firmware", new Map()],
    ["fram-backups", new Map()],
  ]);
  const storeData = stores.get("firmware");
  const getMap = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name);
  };
  const makeDb = () => ({
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name) {
      getMap(name);
    },
    close() {},
    transaction(name, _mode) {
      const map = getMap(name);
      const tx = { oncomplete: null, onerror: null, onabort: null };
      const finish = () => queueMicrotask(() => tx.oncomplete && tx.oncomplete());
      tx.objectStore = () => ({
        put(val, key) {
          const k = key !== undefined ? key : val?.id;
          map.set(k, val);
          const req = { onsuccess: null };
          queueMicrotask(() => {
            if (req.onsuccess) req.onsuccess();
            finish();
          });
          return req;
        },
        get(key) {
          const req = { result: map.get(key), onsuccess: null };
          queueMicrotask(() => {
            if (req.onsuccess) req.onsuccess();
            finish();
          });
          return req;
        },
        getAll() {
          const req = { result: Array.from(map.values()), onsuccess: null };
          queueMicrotask(() => {
            if (req.onsuccess) req.onsuccess();
            finish();
          });
          return req;
        },
        delete(key) {
          map.delete(key);
          const req = { onsuccess: null };
          queueMicrotask(() => {
            if (req.onsuccess) req.onsuccess();
            finish();
          });
          return req;
        },
      });
      return tx;
    },
  });
  return {
    storeData,
    stores,
    open() {
      const req = { result: makeDb(), onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

async function testFwCache() {
  // Missing IndexedDB degrades gracefully
  assert.equal(await loadCachedFirmware(null), null);
  assert.equal(await saveCachedFirmware({ mainBytes: new Uint8Array(4), panelBytes: new Uint8Array(4) }, null), false);
  assert.equal(await clearCachedFirmware(null), false);

  // Some browser contexts throw on access, before indexedDB.open().
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  try {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      get() { throw new Error("Storage denied"); },
    });
    assert.equal(await loadCachedFirmware(), null);
    assert.equal(await clearCachedFirmware(), false);
    assert.deepEqual(await listFramBackups(), []);
  } finally {
    if (original) Object.defineProperty(globalThis, "indexedDB", original);
    else delete globalThis.indexedDB;
  }

  // Corrupt / non-stock cached entries must be rejected and evicted automatically
  const mockIdb = makeMockIndexedDb();
  const fakeMain = new Uint8Array(FLASH_SIZE).fill(0xaa);
  const fakePanel = new Uint8Array(FLASH_SIZE).fill(0xbb);
  assert.equal(await saveCachedFirmware({ mainBytes: fakeMain, panelBytes: fakePanel }, mockIdb), true);
  assert.equal(mockIdb.storeData.size, 1);
  assert.equal(await loadCachedFirmware(mockIdb), null);
  assert.equal(mockIdb.storeData.size, 0);

  // Synthetic stock images exercise a full load and a subsequent simulator
  // pair-only import. Restore the real fingerprints before any other tests.
  const pair = { mainBytes: fakeMain, panelBytes: fakePanel };
  const dspBytes = new Uint8Array(STOCK_FINGERPRINTS.dsp.size).fill(0xcc);
  const originalHashes = Object.values(STOCK_FINGERPRINTS).map(fp => fp.sha256);
  try {
    STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(fakeMain);
    STOCK_FINGERPRINTS.panel.sha256 = await sha256Hex(fakePanel);
    STOCK_FINGERPRINTS.dsp.sha256 = await sha256Hex(dspBytes);
    assert.equal(await saveCachedFirmware({ ...pair, dspBytes, dspName: "test.dat" }, mockIdb), true);
    assert.equal(await saveCachedFirmware(pair, mockIdb), true);
    mockIdb.storeData.set("private-firmware-zip", { bytes: [1, 2, 3] });
    const restored = await loadCachedFirmware(mockIdb);
    assert.equal(mockIdb.storeData.has("private-firmware-zip"), false);
    assert.deepEqual(restored.mainBytes, fakeMain);
    assert.deepEqual(restored.panelBytes, fakePanel);
    assert.deepEqual(restored.dspBytes, dspBytes);
    assert.equal(restored.dspName, "test.dat");
    mockIdb.storeData.get("stock-2022-12").dspBytes[0] ^= 1;
    assert.equal((await loadCachedFirmware(mockIdb)).dspBytes, null);
  } finally {
    Object.values(STOCK_FINGERPRINTS).forEach((fp, i) => { fp.sha256 = originalHashes[i]; });
  }

  // Truncated record must also be evicted
  mockIdb.storeData.set("stock-2022-12", { mainBytes: new Uint8Array(16), panelBytes: new Uint8Array(16) });
  assert.equal(await loadCachedFirmware(mockIdb), null);
  assert.equal(mockIdb.storeData.size, 0);

  // Boot snapshot cache: graceful fallback when IndexedDB is unavailable
  assert.equal(await loadBootSnapshot("k", 1, null), null);
  assert.equal(
    await saveBootSnapshot(
      { id: "k", schemaVersion: 1, dspSlot: 1, slot0Bytes: new Uint8Array(16), slot1Bytes: new Uint8Array(16) },
      null
    ),
    false
  );
  assert.equal(await clearBootSnapshots(null), false);

  // Deterministic boot snapshot key varies with schema, DSP slot, firmware, and bench flags
  const keyBase = {
    schemaVersion: 1,
    stockMain: fakeMain,
    stockPanel: fakePanel,
    stockDsp: null,
    patchedMain: fakeMain,
    patchedPanel: fakePanel,
    patchedDsp: dspBytes,
    dspSlot: 1,
    benchSeedKind: "default",
    sweepBench: false,
    fc50Attached: false,
    atasAttached: false,
  };
  const keyA = await computeBootSnapshotKey(keyBase);
  assert.equal(keyA, await computeBootSnapshotKey({ ...keyBase }), "snapshot key must be deterministic");
  assert.notEqual(keyA, await computeBootSnapshotKey({ ...keyBase, schemaVersion: 2 }));
  assert.notEqual(keyA, await computeBootSnapshotKey({ ...keyBase, dspSlot: -1, patchedDsp: null }));
  assert.notEqual(keyA, await computeBootSnapshotKey({ ...keyBase, sweepBench: true }));
  assert.notEqual(keyA, await computeBootSnapshotKey({ ...keyBase, fc50Attached: true }));
  assert.notEqual(keyA, await computeBootSnapshotKey({ ...keyBase, atasAttached: true }));

  // Gzip round-trip, 4-entry LRU eviction, schema/corrupt auto-eviction, and clearBootSnapshots
  const snap0 = new Uint8Array(4096);
  const snap1 = new Uint8Array(4096);
  for (let i = 0; i < 4096; i++) {
    snap0[i] = i & 7;
    snap1[i] = (i * 3) & 15;
  }
  const bootStore = mockIdb.stores.get("boot-snapshots") || new Map();
  mockIdb.stores.set("boot-snapshots", bootStore);
  assert.equal(
    await saveBootSnapshot({ id: "snap-1", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 100 }, mockIdb),
    true
  );
  assert.equal(
    await saveBootSnapshot({ id: "snap-2", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 200 }, mockIdb),
    true
  );
  assert.equal(
    await saveBootSnapshot({ id: "snap-3", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 300 }, mockIdb),
    true
  );
  assert.equal(
    await saveBootSnapshot({ id: "snap-4", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 400 }, mockIdb),
    true
  );
  const rawStored = bootStore.get("snap-1");
  if (typeof CompressionStream === "function") {
    assert.equal(rawStored.compressed, true);
    assert.ok(rawStored.slot0Bytes.length < snap0.length, "gzip should shrink repetitive snapshot payload");
  }
  // Touch snap-1 so snap-2 becomes least recently used
  const loaded1 = await loadBootSnapshot("snap-1", 1, mockIdb);
  assert.ok(loaded1);
  assert.deepEqual(loaded1.slot0Bytes, snap0);
  assert.deepEqual(loaded1.slot1Bytes, snap1);
  assert.equal(loaded1.dspSlot, 1);

  // Adding a 5th snapshot must evict snap-2 (LRU) and preserve snap-1, snap-3, snap-4, snap-5
  assert.equal(
    await saveBootSnapshot({ id: "snap-5", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 500 }, mockIdb),
    true
  );
  assert.equal(bootStore.size, 4);
  assert.equal(bootStore.has("snap-2"), false, "LRU entry snap-2 must be evicted");
  assert.equal(bootStore.has("snap-1"), true, "recently used snap-1 must be retained");

  // Schema version mismatch must return null and auto-evict the stale record
  assert.equal(await loadBootSnapshot("snap-1", 2, mockIdb), null);
  assert.equal(bootStore.has("snap-1"), false, "schema-mismatched snapshot must be evicted");

  // Corrupt gzip bytes must return null and auto-evict
  if (typeof DecompressionStream === "function") {
    const rec3 = bootStore.get("snap-3");
    bootStore.set("snap-3", { ...rec3, compressed: true, slot0Bytes: new Uint8Array([0xff, 0x00, 0xde, 0xad]) });
    assert.equal(await loadBootSnapshot("snap-3", 1, mockIdb), null);
    assert.equal(bootStore.has("snap-3"), false, "corrupt gzip snapshot must be evicted");
  }

  assert.equal(await clearBootSnapshots(mockIdb), true);
  assert.equal(bootStore.size, 0);

  // Concurrent save + clear (e.g. clicking Forget right after cold boot) must leave 0 records
  const pendingSave = saveBootSnapshot(
    { id: "snap-race", schemaVersion: 1, dspSlot: 1, slot0Bytes: snap0, slot1Bytes: snap1, savedAt: 600 },
    mockIdb
  );
  assert.equal(await clearBootSnapshots(mockIdb), true);
  assert.equal(await pendingSave, false);
  assert.equal(bootStore.size, 0, "clearBootSnapshots must cancel/drain concurrent in-flight saves");
}

function testControlsMetaAndKeyboard() {
  const rec = new Set(DISTRIBUTION_PRESETS[0].patchIds);
  const empty = new Set();

  // Dynamic mod-aware labels & inspector copy
  const bandPatched = getControlInfo("band", rec);
  assert.equal(bandPatched.modEnhanced, true);
  assert.equal(bandPatched.sublabel, "BAND/MODE");
  assert.equal(bandPatched.fastSublabel, "");
  assert.match(bandPatched.patched, /PICKER, default.*UP-DN.*19-05/);
  const legacyBand = getControlInfo("band", new Set(["bandupdown"]));
  assert.equal(legacyBand.sublabel, "↑ / FAST+↓");
  assert.equal(legacyBand.fastSublabel, "BAND ↓");
  assert.match(bandPatched.patched, /Band Up/);
  assert.match(bandPatched.patched, /MODE SELECT/);
  for (const control of ["band", "mode", "multi", "vfo"]) {
    const picker = getControlInfo(control, new Set(["mode-select"]));
    assert.equal(picker.modEnhanced, true);
    assert.match(picker.patched, /click MULTI or press BAND/i);
    assert.doesNotMatch(getControlInfo(control, empty).patched, /LSB \/ AUTO/);
  }

  const bandStock = getControlInfo("band", empty);
  assert.equal(bandStock.modEnhanced, false);
  assert.equal(bandStock.sublabel, "BAND/MODE");

  const multiPatched = getControlInfo("multi", rec);
  assert.equal(multiPatched.shiftSublabel, "RF PWR");
  assert.match(multiPatched.patched, /Dynamic TX Power across 16-01\.\.16-06.*Plain MULTI stays stock.*MLT:.*\[F\]\+turn saves immediately/);

  const qmbPatched = getControlInfo("qmb", rec);
  assert.equal(qmbPatched.shiftSublabel, "");
  assert.equal(getControlInfo("ab", rec).shiftSublabel, "");
  assert.match(multiPatched.patched, /PROFL.*QTUNE/);
  const clarPatched = getControlInfo("clar", rec);
  assert.equal(clarPatched.shiftSublabel, "PAGE");
  assert.match(clarPatched.patched, /P1\/P2.*current page.*PG2\/PG1/);
  assert.equal(getControlInfo("a", rec).shiftSublabel, "DNR");
  assert.equal(getControlInfo("b", rec).shiftSublabel, "IPO");
  assert.equal(getControlInfo("c", rec).shiftSublabel, "WDH");
  for (const id of ["a", "b", "c"]) {
    assert.match(getControlInfo(id, rec).patched, /04-01, 11-07, 16-01–16-06, and PWR edit live with MULTI/);
  }
  assert.match(getControlInfo("c", rec).patched, /LV1 → LV2 → LV3 → AUT/);
  const amPatched = getControlInfo("am", rec);
  assert.equal(amPatched.modEnhanced, false);
  assert.equal(amPatched.shiftSublabel, "");

  // Peripheral control inspector metadata (CW, RF/SQL, AF, FC-50, Audio)
  assert.equal(getControlInfo("fc50", rec).modEnhanced, false);
  const fc50Patched = getControlInfo("fc50", new Set(["waitdefer"]));
  assert.equal(fc50Patched.modEnhanced, true);
  assert.equal(fc50Patched.sublabel, "WAIT DEFER");
  assert.match(fc50Patched.patched, /WAIT/);
  assert.equal(getControlInfo("fc50", empty).modEnhanced, false);
  const recWithAtas = new Set([...rec, "atas-tune"]);
  assert.equal(getControlInfo("atas", rec).sublabel, "40m–6m WHIP");
  assert.equal(getControlInfo("atas", recWithAtas).sublabel, "SOFT LAND");
  assert.match(getControlInfo("atas", recWithAtas).patched, /Menu 19-01/);
  assert.equal(getControlInfo("atas", empty).sublabel, "40m–6m WHIP");
  assert.equal(getControlInfo("vm", recWithAtas).shiftSublabel, "");
  assert.equal(getControlInfo("vm", recWithAtas).modEnhanced, false);
  assert.equal(getControlInfo("cw-dot", rec).sublabel, "IO_PORT2");
  assert.equal(getControlInfo("cw-dash", rec).label, "CW Dash Paddle");
  assert.equal(getControlInfo("rfsql", rec).sublabel, "ENC3");
  assert.equal(getControlInfo("af", rec).sublabel, "PANEL AN0");
  assert.equal(getControlInfo("audio", rec).sublabel, "BEEP + CW + DVS");
  assert.equal(getControlInfo("power", rec).keyId, KEY_IDS.POWER);
  assert.equal(getControlInfo("power", rec).sublabel, "LOCK");

  // One-shot chord target sets
  assert.equal(ONE_SHOT_F_TARGETS.has(KEY_IDS.A), true);
  assert.equal(ONE_SHOT_F_TARGETS.has(KEY_IDS.QMB), false);
  assert.equal(ONE_SHOT_F_TARGETS.has(KEY_IDS.AB), false);
  assert.equal(ONE_SHOT_FAST_TARGETS.has(KEY_IDS.BAND), true);

  // Keyboard mapping: normal radio keys, dials, PTT, and input guards
  assert.deepEqual(mapKeyboardEvent({ code: "KeyX" }), { type: "key", keyId: KEY_IDS.AB, controlId: "ab" });
  assert.deepEqual(mapKeyboardEvent({ code: "KeyV" }), { type: "key", keyId: KEY_IDS.VM, controlId: "vm" });
  assert.deepEqual(mapKeyboardEvent({ code: "KeyF" }), { type: "key", keyId: KEY_IDS.F, controlId: "f" });
  assert.deepEqual(mapKeyboardEvent({ code: "KeyA" }), { type: "key", keyId: KEY_IDS.A, controlId: "a" });
  assert.deepEqual(mapKeyboardEvent({ code: "KeyD" }), { type: "key", keyId: KEY_IDS.BAND, controlId: "band" });
  assert.deepEqual(mapKeyboardEvent({ code: "ArrowLeft" }), { type: "vfo", delta: -4 });
  assert.deepEqual(mapKeyboardEvent({ code: "ArrowRight", shiftKey: true }), { type: "vfo", delta: 12 });
  assert.deepEqual(mapKeyboardEvent({ code: "ArrowUp" }), { type: "multi", detent: 1 });
  assert.deepEqual(mapKeyboardEvent({ code: "Space" }), { type: "ptt" });
  assert.deepEqual(mapKeyboardEvent({ code: "Escape" }), { type: "release-all" });
  assert.deepEqual(mapKeyboardEvent({ code: "Enter", target: { tagName: "BODY" } }), {
    type: "key",
    keyId: KEY_IDS.MULTI_PUSH,
    controlId: "multi",
  });
  // Must ignore text inputs, focused buttons on Enter, and OS shortcut chords on keydown
  assert.equal(mapKeyboardEvent({ code: "KeyF", target: { tagName: "INPUT" } }), null);
  assert.equal(mapKeyboardEvent({ code: "KeyA", ctrlKey: true }), null);
  assert.equal(mapKeyboardEvent({ code: "KeyF", metaKey: true }), null);
  assert.equal(mapKeyboardEvent({ code: "Enter", target: { tagName: "BUTTON" } }), null);
  // Keyup release mapping must ignore focus and modifier changes so held keys never stick
  assert.deepEqual(
    mapKeyboardEvent({ code: "KeyF", ctrlKey: true, target: { tagName: "INPUT" } }, { ignoreContext: true }),
    { type: "key", keyId: KEY_IDS.F, controlId: "f" }
  );
  assert.deepEqual(
    mapKeyboardEvent({ code: "Space", metaKey: true, target: { tagName: "INPUT" } }, { ignoreContext: true }),
    { type: "ptt" }
  );

  // CW keyboard paddles: [ / ] always active, opt-in Left/Right Ctrl for Vail/VBand adapters
  assert.equal(getControlInfo("cw-dot", rec).keycap, "[");
  assert.equal(getControlInfo("cw-dash", rec).keycap, "]");
  assert.deepEqual(mapKeyboardEvent({ code: "BracketLeft" }), { type: "cw-paddle", paddle: "dit", isCtrl: false });
  assert.deepEqual(mapKeyboardEvent({ code: "BracketRight" }), { type: "cw-paddle", paddle: "dah", isCtrl: false });
  assert.equal(mapKeyboardEvent({ code: "BracketLeft", target: { tagName: "INPUT" } }), null);
  assert.equal(mapKeyboardEvent({ code: "BracketRight", target: { isContentEditable: true } }), null);
  assert.equal(mapKeyboardEvent({ code: "BracketLeft", ctrlKey: true }), null);
  // Ctrl paddles disabled by default
  assert.equal(mapKeyboardEvent({ code: "ControlLeft", ctrlKey: true }), null);
  assert.equal(mapKeyboardEvent({ code: "ControlRight", ctrlKey: true }), null);
  // Ctrl paddles opt-in: standalone Left/Right Ctrl map to dit/dah, Ctrl+<letter> is never stolen
  assert.deepEqual(
    mapKeyboardEvent({ code: "ControlLeft", ctrlKey: true }, { ctrlPaddles: true }),
    { type: "cw-paddle", paddle: "dit", isCtrl: true }
  );
  assert.deepEqual(
    mapKeyboardEvent({ code: "ControlRight", ctrlKey: true }, { ctrlPaddles: true }),
    { type: "cw-paddle", paddle: "dah", isCtrl: true }
  );
  assert.equal(mapKeyboardEvent({ code: "KeyC", ctrlKey: true }, { ctrlPaddles: true }), null);
  assert.equal(mapKeyboardEvent({ code: "KeyR", ctrlKey: true }, { ctrlPaddles: true }), null);
  assert.equal(
    mapKeyboardEvent({ code: "ControlLeft", ctrlKey: true, target: { tagName: "INPUT" } }, { ctrlPaddles: true }),
    null
  );
  // Checkbox/range focus must not trap CW paddles (e.g. right after clicking the Ctrl-paddles toggle),
  // while text/number inputs and non-paddle keys on checkboxes remain blocked.
  assert.deepEqual(
    mapKeyboardEvent({ code: "ControlLeft", ctrlKey: true, target: { tagName: "INPUT", type: "checkbox" } }, { ctrlPaddles: true }),
    { type: "cw-paddle", paddle: "dit", isCtrl: true }
  );
  assert.deepEqual(
    mapKeyboardEvent({ code: "BracketLeft", target: { tagName: "INPUT", type: "checkbox" } }),
    { type: "cw-paddle", paddle: "dit", isCtrl: false }
  );
  assert.equal(
    mapKeyboardEvent({ code: "KeyF", target: { tagName: "INPUT", type: "checkbox" } }),
    null
  );
  assert.equal(
    mapKeyboardEvent({ code: "BracketLeft", target: { tagName: "INPUT", type: "number" } }),
    null
  );
  assert.equal(
    mapKeyboardEvent({ code: "ControlLeft", ctrlKey: true, metaKey: true }, { ctrlPaddles: true }),
    null
  );
  assert.deepEqual(
    mapKeyboardEvent({ code: "ControlLeft", target: { tagName: "INPUT" } }, { ignoreContext: true }),
    { type: "cw-paddle", paddle: "dit", isCtrl: true }
  );
}

function testCwInputAndMidi() {
  // Port name preset heuristics
  assert.equal(suggestPresetForPortName("HaliKey Pro"), "halikey-pro");
  assert.equal(suggestPresetForPortName("HaliKey-Pro MIDI"), "halikey-pro");
  assert.equal(suggestPresetForPortName("HaliKey MIDI"), "halikey-midi");
  assert.equal(suggestPresetForPortName("CTR2-MIDI"), "halikey-midi");
  assert.equal(suggestPresetForPortName("Vail Adapter"), "vail-midi");
  assert.equal(suggestPresetForPortName("Generic USB Keyboard"), null);

  // Reconnecting the saved preferred port must preserve an explicitly chosen non-Custom preset
  assert.equal(
    shouldAutoSuggestPreset({
      portName: "HaliKey MIDI",
      preferredPortName: "HaliKey MIDI",
      currentPreset: "halikey-pro",
    }),
    false
  );
  // First connect (no preferred port) or switching to a different keyer still auto-suggests
  assert.equal(
    shouldAutoSuggestPreset({
      portName: "HaliKey Pro",
      preferredPortName: "",
      currentPreset: "halikey-midi",
    }),
    true
  );
  assert.equal(
    shouldAutoSuggestPreset({
      portName: "Vail Adapter",
      preferredPortName: "HaliKey MIDI",
      currentPreset: "halikey-pro",
    }),
    true
  );
  // Custom preset is never overwritten by auto-suggest
  assert.equal(
    shouldAutoSuggestPreset({
      portName: "HaliKey Pro",
      preferredPortName: "",
      currentPreset: "custom",
    }),
    false
  );

  // Raw note parsing + MoMIDI v0.1 non-note message filtering
  assert.deepEqual(parseMidiNoteEvent(new Uint8Array([0x90, 20, 127])), {
    channel: 1,
    note: 20,
    velocity: 127,
    pressed: true,
  });
  assert.deepEqual(parseMidiNoteEvent(new Uint8Array([0x90, 20, 42])), {
    channel: 1,
    note: 20,
    velocity: 42,
    pressed: true,
  });
  assert.deepEqual(parseMidiNoteEvent(new Uint8Array([0x90, 20, 0])), {
    channel: 1,
    note: 20,
    velocity: 0,
    pressed: false,
  });
  assert.deepEqual(parseMidiNoteEvent(new Uint8Array([0x80, 20, 64])), {
    channel: 1,
    note: 20,
    velocity: 64,
    pressed: false,
  });
  assert.equal(parseMidiNoteEvent(new Uint8Array([0xa0, 20, 5])), null); // Polyphonic Aftertouch
  assert.equal(parseMidiNoteEvent(new Uint8Array([0xb0, 0, 1])), null); // Control Change
  assert.equal(parseMidiNoteEvent(new Uint8Array([0xf3, 1])), null); // Song Select
  assert.equal(parseMidiNoteEvent(new Uint8Array([0xf0, 0x02, 0xf7])), null); // SysEx
  assert.equal(parseMidiNoteEvent(new Uint8Array([0xf8])), null); // Timing Clock

  // HaliKey MIDI preset: MoMIDI timed/untimed notes + shared-Tip PTT ignored in CW mode
  const hkMidi = resolveEffectiveMidiConfig({ preset: "halikey-midi" });
  assert.equal(hkMidi.ignorePttInCw, true);
  assert.deepEqual(parseMidiKeyMessage([0x90, 20, 35], hkMidi, { isCwMode: true }), {
    role: "dit",
    pressed: true,
    ignored: false,
    note: 20,
    channel: 1,
    velocity: 35,
  });
  assert.equal(parseMidiKeyMessage([0x90, 21, 127], hkMidi, { isCwMode: true }).role, "dah");
  assert.equal(parseMidiKeyMessage([0x90, 30, 127], hkMidi, { isCwMode: true }).role, "straight");
  assert.deepEqual(parseMidiKeyMessage([0x90, 31, 127], hkMidi, { isCwMode: false }), {
    role: "ptt",
    pressed: true,
    ignored: false,
    note: 31,
    channel: 1,
    velocity: 127,
  });
  assert.deepEqual(parseMidiKeyMessage([0x90, 31, 127], hkMidi, { isCwMode: true }), {
    role: "ptt",
    pressed: false,
    ignored: true,
    ignoredReason: "cw-mode-ptt",
    note: 31,
    channel: 1,
    velocity: 127,
  });
  // Releasing PTT in CW mode still delivers release so PTT cannot stick across a mode change
  assert.deepEqual(parseMidiKeyMessage([0x80, 31, 0], hkMidi, { isCwMode: true }), {
    role: "ptt",
    pressed: false,
    ignored: false,
    note: 31,
    channel: 1,
    velocity: 0,
  });

  // HaliKey Pro preset: dedicated Note 30 straight key, Note 31 PTT active in all modes, paddle swap
  const hkProSwap = resolveEffectiveMidiConfig({ preset: "halikey-pro", swapPaddles: true });
  assert.equal(hkProSwap.ignorePttInCw, false);
  assert.equal(parseMidiKeyMessage([0x90, 20, 127], hkProSwap, { isCwMode: true }).role, "dah");
  assert.equal(parseMidiKeyMessage([0x90, 21, 127], hkProSwap, { isCwMode: true }).role, "dit");
  assert.equal(parseMidiKeyMessage([0x90, 30, 127], hkProSwap, { isCwMode: true }).role, "straight");
  assert.deepEqual(parseMidiKeyMessage([0x90, 31, 127], hkProSwap, { isCwMode: true }), {
    role: "ptt",
    pressed: true,
    ignored: false,
    note: 31,
    channel: 1,
    velocity: 127,
  });

  // Vail MIDI preset: Channel 1 Notes 0/1/2, other channels ignored
  const vail = resolveEffectiveMidiConfig({ preset: "vail-midi" });
  assert.equal(parseMidiKeyMessage([0x90, 1, 127], vail).role, "dit");
  assert.equal(parseMidiKeyMessage([0x90, 2, 127], vail).role, "dah");
  assert.equal(parseMidiKeyMessage([0x90, 0, 127], vail).role, "straight");
  assert.equal(parseMidiKeyMessage([0x91, 1, 127], vail), null); // Channel 2 ignored

  // Custom preset: remapped notes, disabled notes, channel filter
  const custom = resolveEffectiveMidiConfig({
    preset: "custom",
    customNotes: { dit: 60, dah: 62, straight: null, ptt: 64 },
    customChannel: 4,
    customIgnorePttInCw: true,
  });
  assert.equal(parseMidiKeyMessage([0x93, 60, 100], custom).role, "dit");
  assert.equal(parseMidiKeyMessage([0x90, 60, 100], custom), null); // Wrong channel
  assert.equal(parseMidiKeyMessage([0x93, 30, 100], custom), null); // Straight disabled
  assert.equal(parseMidiKeyMessage([0x93, 64, 100], custom, { isCwMode: true }).ignored, true);

  // Multi-source state merging & disconnect/blur cleanup
  const st = createKeyerInputState();
  st.setSource("pointer", "dit", true);
  st.setSource("keyboard", "dit", true);
  assert.equal(st.snapshot().cwDot, true);
  st.setSource("pointer", "dit", false);
  assert.equal(st.snapshot().cwDot, true); // Keyboard still holds dit
  st.setSource("keyboard", "dit", false);
  assert.equal(st.snapshot().cwDot, false);

  st.setSource("midi", "straight", true);
  st.setSource("midi", "ptt", true);
  st.setSource("keyboard", "dah", true);
  let snap = st.snapshot();
  assert.equal(snap.cwDot, true);
  assert.equal(snap.cwDash, true);
  assert.equal(snap.midiPtt, true);
  st.clearSource("midi");
  snap = st.snapshot();
  assert.equal(snap.cwDot, false);
  assert.equal(snap.midiPtt, false);
  assert.equal(snap.cwDash, true); // Keyboard preserved across MIDI disconnect
  st.clearAll();
  snap = st.snapshot();
  assert.equal(snap.cwDot, false);
  assert.equal(snap.cwDash, false);
  assert.equal(snap.midiPtt, false);

  // Storage round-trip, sanitization, malformed JSON, and throwing storage resilience
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };
  assert.equal(
    saveKeyerSettings(fakeStorage, {
      preset: "halikey-pro",
      ctrlPaddles: true,
      swapPaddles: true,
      customNotes: { dit: 40, dah: null, straight: 999, ptt: 45 },
      customChannel: 7,
      customIgnorePttInCw: true,
      preferredPortName: "HaliKey Pro",
    }),
    true
  );
  const loaded = loadKeyerSettings(fakeStorage);
  assert.equal(loaded.preset, "halikey-pro");
  assert.equal(loaded.ctrlPaddles, true);
  assert.equal(loaded.swapPaddles, true);
  assert.equal(loaded.customNotes.dit, 40);
  assert.equal(loaded.customNotes.dah, null);
  assert.equal(loaded.customNotes.straight, DEFAULT_KEYER_SETTINGS.customNotes.straight);
  assert.equal(loaded.customNotes.ptt, 45);
  assert.equal(loaded.customChannel, 7);
  assert.equal(loaded.preferredPortName, "HaliKey Pro");

  mem.set(CW_INPUT_STORAGE_KEY, "{not-json");
  assert.equal(loadKeyerSettings(fakeStorage).preset, CW_MIDI_PRESETS["halikey-midi"].id);

  // Whitespace-only note/channel strings sanitize to null (never 0)
  assert.equal(sanitizeMidiNote("   "), null);
  assert.equal(sanitizeMidiNote(" 0 "), 0);
  assert.equal(sanitizeMidiChannel("   "), null);
  assert.equal(sanitizeMidiChannel(" 12 "), 12);

  // Custom note reassignment clears any conflicting role so Learn never creates shadowed duplicates
  const reassigned = assignCustomMidiNote({ dit: 20, dah: 21, straight: 30, ptt: 31 }, "straight", 20);
  assert.deepEqual(reassigned.customNotes, { dit: null, dah: 21, straight: 20, ptt: 31 });
  assert.deepEqual(reassigned.displacedRoles, ["dit"]);
  const cleared = assignCustomMidiNote(reassigned.customNotes, "straight", "");
  assert.equal(cleared.customNotes.straight, null);
  assert.deepEqual(cleared.displacedRoles, []);

  // Throwing globalThis.localStorage getter resilience (default-arg resolution)
  const origDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() { throw new Error("SecurityError: storage disabled"); },
    });
    assert.equal(loadKeyerSettings().preset, "halikey-midi");
    assert.equal(saveKeyerSettings(undefined, loaded), false);
  } finally {
    if (origDesc) Object.defineProperty(globalThis, "localStorage", origDesc);
    else delete globalThis.localStorage;
  }

  const brokenStorage = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
  };
  assert.equal(loadKeyerSettings(brokenStorage).preset, "halikey-midi");
  assert.equal(saveKeyerSettings(brokenStorage, loaded), false);
}

function testSimHelpersMissionsAndSignals() {
  assert.ok(SIGNAL_PRESETS.length >= 5);
  assert.equal(HANDS_ON_MISSIONS.length, 8);
  assert.equal(bootedMainPatchIds(new Uint8Array(FLASH_SIZE), []), null);
  assert.equal(bootedMainPatchIds(null, []).size, 0);
  const booted = bootedMainPatchIds(null, [{ id: "quick-tune" }, { id: "atas_tune" }]);
  assert.deepEqual(booted, new Set(["quick-tune", "atas-tune"]));
  const legacy = bootedMainPatchIds(null, [{ id: "quickdial_fine" }, { id: "band-filters" }]);
  assert.match(getControlInfo("vfo", legacy).patched, /Fine Quick Dial/);
  assert.equal(getControlInfo("band", legacy).modEnhanced, true);
  assert.equal(getControlInfo("band", new Set(["ifshift_preserve"])).modEnhanced, false);
  const setup = {
    selectedPatchIds: new Set(["key-bus", "swr-sweep"]), extraPatchJsonFiles: [],
    stockMain: Uint8Array.of(1), stockPanel: Uint8Array.of(2), prebuiltMain: null,
  };
  const recipe = captureBootRecipe(setup);
  setup.selectedPatchIds.add("profiles");
  setup.extraPatchJsonFiles.push({ id: "custom" });
  setup.stockMain.fill(0);
  setup.prebuiltMain = Uint8Array.of(3);
  assert.deepEqual([...recipe.selectedPatchIds], ["key-bus", "swr-sweep"]);
  assert.deepEqual(recipe.extraPatchJsonFiles, []);
  assert.equal(recipe.stockMain[0], 1);
  assert.equal(recipe.prebuiltMain, null);
  assert.deepEqual(getActiveMissions(recipe.selectedPatchIds), []);
  for (const id of ["shift-preview", "dual-tx", "quick-tune", "profiles"]) {
    assert.equal(demoAvailable(id, recipe.selectedPatchIds), false);
    assert.equal(demoAvailable(id, null), false);
  }
  assert.equal(demoAvailable("profiles", setup.selectedPatchIds), true);
  assert.doesNotMatch(getControlInfo("hold-f", recipe.selectedPatchIds).patched, /ATAS|MULTI|CLAR/);
  const pages = new Set(["key-bus", "softkey-pages"]);
  assert.doesNotMatch(getControlInfo("clar", pages).patched, /BIND MODS/);
  assert.doesNotMatch(getControlInfo("a", ["quick-tune"]).patched, /bind the tool/);
  assert.match(getControlInfo("clar", [...pages, "profiles"]).patched, /On RX.*On MODS.*BIND MODS/);
  assert.doesNotMatch(getControlInfo("a", [...pages, "profiles"]).patched, /bind the tool/);
  assert.match(getControlInfo("a", [...pages, "quick-tune"]).patched, /on QTUNE to bind the tool.*transmit/);
  assert.match(getControlInfo("c", [...pages, "swr-sweep"]).patched, /on SWEEP to bind the tool.*transmit/);
  const peek = getActiveMissions(pages).find(m => m.id === "peek-shift");
  assert.match(peek.instruction, /PG2/);
  assert.doesNotMatch(peek.instruction, /MLT|favorite/);
  assert.doesNotMatch(getActiveMissions(["bandupdown"])[0].instruction, /filter/);

  // Ham-unit signal formatters
  assert.equal(formatSMeter(0), "S0 (0%)");
  assert.match(formatSMeter(156), /^S9 /);
  assert.match(formatSMeter(205), /^S9\+\d+ /);
  assert.equal(formatTxPower(128), "50W (50%)");
  assert.equal(formatSwr(128, 0), "1.0:1 (0%)");
  assert.match(formatSwr(150, 76), /^2\.\d:1 /);
  assert.match(formatSwr(100, 100), /^>5\.0:1 /);
  assert.equal(formatVoltage(138), "13.8 V");

  // Mission filtering by active mod pack
  const rec = new Set(DISTRIBUTION_PRESETS[0].patchIds);
  assert.equal(getActiveMissions(rec).length, 7);
  assert.equal(getActiveMissions(new Set()).length, 0);
  assert.equal(getActiveMissions(new Set(["dual-tx-meter"])).length, 1);

  // Mission completion matching
  const completed = new Set();
  assert.deepEqual(matchMissionsForInteraction({ type: "f-shift" }, rec, completed), ["peek-shift"]);
  completed.add("peek-shift");
  assert.deepEqual(matchMissionsForInteraction({ type: "f-shift" }, rec, completed), []);

  // Synthetic HF signals, Morse keyer, live S-meter flicker, and RX audio shaping
  assert.ok(SYNTHETIC_HF_SIGNALS.length >= 15);
  const morseSamples = [];
  for (let ms = 0; ms < 2000; ms += 65) {
    morseSamples.push(morseKeyDownAtMs("CQ DE K4VZ", ms, 18));
  }
  assert.ok(morseSamples.includes(true) && morseSamples.includes(false));

  // S-meter flickers organically around non-zero base on RX, stays quiet at 0 off-beacon
  const flickerVals = new Set();
  for (let ms = 0; ms < 2000; ms += 100) {
    const sig = computeLiveRxSignal({ baseSmeter: 64, freqHz: 7115000, mode: 1, simMs: ms });
    assert.ok(sig.smeter >= 0 && sig.smeter <= 255);
    assert.ok(sig.noiseLevel > 0);
    flickerVals.add(sig.smeter);
  }
  assert.ok(flickerVals.size >= 4, "S-meter should visibly flicker over time");

  const quietOffBeacon = computeLiveRxSignal({ baseSmeter: 0, freqHz: 7115000, mode: 1, simMs: 500 });
  assert.equal(quietOffBeacon.smeter, 0);
  assert.equal(quietOffBeacon.noiseLevel, 0);

  // Tuning onto a CW beacon produces keyed tone + boosted S-meter during key-down
  let sawBeaconTone = false;
  for (let ms = 0; ms < 1500; ms += 50) {
    const sig = computeLiveRxSignal({ baseSmeter: 30, freqHz: 7028000, mode: 7, simMs: ms, cwPitchHz: 700 });
    if (sig.toneGain > 0) {
      sawBeaconTone = true;
      assert.equal(sig.beaconId, "40m-cw-1");
      assert.ok(sig.smeter >= 120);
      assert.ok(sig.toneHz >= 500 && sig.toneHz <= 900);
      break;
    }
  }
  assert.ok(sawBeaconTone, "tuning onto 40m CW beacon should emit keyed tone");

  // RX audio params: ducks on TX/sidetone, DNR lowers noise, narrower CW width increases Q
  const baseRx = computeLiveRxSignal({ baseSmeter: 80, freqHz: 7115000, mode: 1, simMs: 250 });
  const rxNormal = computeRxAudioParams({ rxSignal: baseRx, mode: 1, widthCode: 12, dnrLevel: 0, afRaw: 180 });
  const rxDnr = computeRxAudioParams({ rxSignal: baseRx, mode: 1, widthCode: 12, dnrLevel: 12, afRaw: 180 });
  assert.ok(rxNormal.noiseGain > rxDnr.noiseGain && rxDnr.noiseGain > 0);

  const rxCwNarrowest = computeRxAudioParams({ rxSignal: baseRx, mode: 7, widthCode: 0, afRaw: 180 });
  const rxCw100Hz = computeRxAudioParams({ rxSignal: baseRx, mode: 7, widthCode: 1, afRaw: 180 });
  const rxCwNarrow = computeRxAudioParams({ rxSignal: baseRx, mode: 7, widthCode: 3, afRaw: 180 });
  const rxCwWide = computeRxAudioParams({ rxSignal: baseRx, mode: 7, widthCode: 14, afRaw: 180 });
  assert.ok(rxCwNarrowest.filterQ > rxCw100Hz.filterQ);
  assert.ok(rxCw100Hz.filterQ > rxCwNarrow.filterQ);
  assert.ok(rxCwNarrow.filterQ > rxCwWide.filterQ);

  // Narrowing IF Width or shifting IF Shift away from a CW tone attenuates toneGain
  const offCenterTone = { smeter: 160, noiseLevel: 0.4, toneHz: 1150, toneGain: 1.0, beaconId: "40m-cw-1" };
  const toneInWide = computeRxAudioParams({ rxSignal: offCenterTone, mode: 7, widthCode: 14, cwPitchHz: 700, afRaw: 200 });
  const toneInNarrow = computeRxAudioParams({ rxSignal: offCenterTone, mode: 7, widthCode: 2, cwPitchHz: 700, afRaw: 200 });
  assert.ok(toneInWide.toneGain > toneInNarrow.toneGain * 2);

  const centeredTone = { smeter: 160, noiseLevel: 0.4, toneHz: 700, toneGain: 1.0, beaconId: "40m-cw-1" };
  const toneCentered = computeRxAudioParams({ rxSignal: centeredTone, mode: 7, widthCode: 4, ifShift: 0, cwPitchHz: 700, afRaw: 200 });
  const toneShiftedAway = computeRxAudioParams({ rxSignal: centeredTone, mode: 7, widthCode: 4, ifShift: 800, cwPitchHz: 700, afRaw: 200 });
  assert.ok(toneShiftedAway.filterFreqHz > toneCentered.filterFreqHz + 300);
  assert.ok(toneCentered.toneGain > toneShiftedAway.toneGain * 3);

  const rxTxMuted = computeRxAudioParams({ rxSignal: baseRx, mode: 1, afRaw: 180, txActive: true });
  assert.equal(rxTxMuted.noiseGain, 0);
  assert.equal(rxTxMuted.toneGain, 0);
  const rxBeepDucked = computeRxAudioParams({ rxSignal: baseRx, mode: 1, afRaw: 180, sidetoneHz: 880 });
  assert.equal(rxBeepDucked.noiseGain, 0);
  assert.deepEqual(matchMissionsForInteraction({ type: "multi-turn", fHeld: false }, rec, completed), []);
  assert.deepEqual(matchMissionsForInteraction({ type: "multi-turn", fHeld: true }, rec, completed), ["dial-power"]);
  assert.deepEqual(matchMissionsForInteraction({ type: "ptt-on" }, rec, completed), ["dual-tx"]);
  assert.deepEqual(matchMissionsForInteraction({ type: "key-press", keyId: 11, fHeld: false }, rec, completed), ["band-hop"]);
  assert.deepEqual(matchMissionsForInteraction({ type: "key-press", keyId: 4, fHeld: true }, rec, completed), ["flip-softkeys"]);
  for (const keyId of [6, 10]) {
    assert.deepEqual(matchMissionsForInteraction({ type: "key-press", keyId, fHeld: true }, rec, completed), []);
  }
  assert.deepEqual(matchMissionsForInteraction({ type: "mods-open", tool: "PROFL" }, rec, completed), ["open-profiles"]);
  assert.deepEqual(matchMissionsForInteraction({ type: "mods-open", tool: "QTUNE" }, rec, completed), ["quick-tune"]);
  assert.deepEqual(matchMissionsForInteraction({ type: "atas-target-change", targetIdx: 1 }, new Set([...rec, "atas-tune"]), completed), ["atas-tune"]);
}

function testWalkthroughChapters() {
  assert.ok(WALKTHROUGH_PLAYBACK_RATE > 0.4 && WALKTHROUGH_PLAYBACK_RATE < 1.0);
  assert.equal(WALKTHROUGH_CHAPTERS.length, 4);
  assert.equal(WALKTHROUGH_CHAPTERS[0].startSec, 0);
  for (let i = 1; i < WALKTHROUGH_CHAPTERS.length; i++) {
    assert.equal(WALKTHROUGH_CHAPTERS[i].startSec, WALKTHROUGH_CHAPTERS[i - 1].endSec);
  }
  assert.equal(WALKTHROUGH_CHAPTERS[WALKTHROUGH_CHAPTERS.length - 1].endSec, WALKTHROUGH_DURATION_SEC);

  const c0 = findWalkthroughChapter(0);
  assert.equal(c0.index, 0);
  assert.equal(c0.chapter.id, "swr-sweep");
  assert.equal(c0.progress, 0);

  // Chapter starts are keyframes in both 25 fps encodings.
  for (const [i, frame] of [0, 239, 333, 423].entries()) {
    assert.equal(findWalkthroughChapter(frame / 25).index, i);
    if (i) assert.equal(findWalkthroughChapter((frame - 1) / 25).index, i - 1);
  }

  const c1 = findWalkthroughChapter(11.0);
  assert.equal(c1.index, 1);
  assert.equal(c1.chapter.id, "shift-pg2");
  assert.ok(c1.progress > 0 && c1.progress < 1);

  const c2 = findWalkthroughChapter(15.0);
  assert.equal(c2.index, 2);
  assert.equal(c2.chapter.id, "dual-tx");

  const c3 = findWalkthroughChapter(21.0);
  assert.equal(c3.index, 3);
  assert.equal(c3.chapter.id, "compare-stock");

  const clamped = findWalkthroughChapter(999);
  assert.equal(clamped.index, 3);
  assert.equal(clamped.progress, 1);
}

function testBuildVersionSpecAndDecoder() {
  // Golden append-only bitIndex registry (docs/build-version-spec.md).
  // Never renumber or reuse an existing bitIndex; append new mods at the next free integer.
  const GOLDEN_BIT_INDICES = {
    voltmeter: 0,
    bandupdown: 1,
    quickdial_fine: 2,
    waitdefer: 3,
    modekeys: 4,
    ifshift_preserve: 5,
    scope: 6,
    "key-bus": 7,
    "menu-favorites": 8,
    "shift-multi": 9,
    "dual-tx-meter": 10,
    "band-filters": 11,
    "softkey-pages": 12,
    profiles: 13,
    "data-wide-default": 14,
    "quick-tune": 15,
    "atas-tune": 16,
    "swr-plot": 17,
    "swr-sweep": 18,
    "mode-select": 19,
    "swr-hold": 20,
    "s-meter-hold": 21,
    "cat-atas-tune": 22,
    "voice-memory-repeat": 23,
    "dynamic-power": 24,
    "us-60m-vfo": 25,
    "smart-quick-dial": 26,
    "vfo-dial-steps": 27,
    "clar-xit": 28,
    "scope-auto-level": 29,
    "swr-tone": 30,
    "band-badge": 31,
    "idle-sleep": 32,
    "eco-dim": 33,
    "band-key": 34,
    "dsp-idle": 35,
    "cat-dvs-upload": 36,
    "cw-decode": 37,
    "cessb": 38,
    "true-ipo": 39,
    "scope-band-switch": 40,
    "ctcss-lpf-sync": 41,
    eq: 42,
  };
  const buildMods = [...PATCH_CATALOG, ...RETIRED_BUILD_MODS];
  const seenBits = new Set();
  for (const item of buildMods) {
    assert.ok(
      Number.isSafeInteger(item.bitIndex) && item.bitIndex >= 0,
      `${item.id} must declare non-negative integer bitIndex (see docs/build-version-spec.md)`
    );
    assert.ok(!seenBits.has(item.bitIndex), `duplicate bitIndex ${item.bitIndex} on ${item.id}`);
    seenBits.add(item.bitIndex);
    assert.match(item.addedDate || "", /^\d{4}-\d{2}-\d{2}$/, `${item.id} must declare YYYY-MM-DD addedDate`);
    if (Object.hasOwn(GOLDEN_BIT_INDICES, item.id)) {
      assert.equal(
        item.bitIndex,
        GOLDEN_BIT_INDICES[item.id],
        `bitIndex for ${item.id} is immutable (docs/build-version-spec.md)`
      );
    }
  }
  for (const [id, bit] of Object.entries(GOLDEN_BIT_INDICES)) {
    const found = buildMods.find((p) => p.id === canonicalModId(id));
    assert.ok(found && found.bitIndex === bit, `missing golden catalog bitIndex ${bit} for ${id}`);
  }

  const spec = fs.readFileSync(path.join(__dirname, "../../docs/build-version-spec.md"), "utf8");
  assert.deepEqual(
    spec.split("\n").filter((line) => /^\| `\d+` \| `[\w-]+` (?:\(retired\) )?\| `\d{4}-/.test(line)),
    buildMods.sort((a, b) => a.bitIndex - b.bitIndex)
      .map(mod => `| \`${mod.bitIndex}\` | \`${mod.id}\`${RETIRED_BUILD_MODS.includes(mod) ? " (retired)" : ""} | \`${mod.addedDate}\` |`),
    "Update the registry in docs/build-version-spec.md when changing the catalog"
  );

  // Crockford Base32 encoding + normalization (i/l -> 1, o -> 0, case-insensitive)
  assert.equal(encodeCrockford(0, 3), "000");
  assert.equal(encodeCrockford(31, 1), "Z");
  assert.equal(decodeCrockford("oil"), decodeCrockford("011"));
  assert.throws(() => decodeCrockford("0U0"), /invalid character/i);

  // Golden date vectors
  assert.equal(encodeBuildDate("2026-01-01"), "011");
  assert.equal(decodeBuildDate("011"), "2026-01-01");
  assert.equal(encodeBuildDate("2026-12-11"), "0CB");
  assert.equal(decodeBuildDate("0CB"), "2026-12-11");
  assert.equal(encodeBuildDate("2089-12-31"), "ZWZ");
  assert.equal(decodeBuildDate("ZWZ"), "2089-12-31");
  assert.throws(() => encodeBuildDate("2025-12-31"), /out of range/i);
  assert.throws(() => encodeBuildDate("2026-02-30"), /Invalid build day/i);

  // Golden v1 vectors
  const v1a = encodeBuildCode({ date: "2026-12-11", modIds: ["bandupdown", "voltmeter"] });
  assert.equal(v1a.version, 1);
  assert.equal(v1a.code, "0CB-000003");
  const dec1a = decodeBuildCode("ocb-000003"); // normalized o -> 0, lowercase
  assert.equal(dec1a.version, 1);
  assert.equal(dec1a.date, "2026-12-11");
  assert.deepEqual(dec1a.modIds, ["voltmeter", "bandupdown"]);
  assert.equal(dec1a.custom, false);
  assert.equal(dec1a.canonicalCode, "0CB-000003");

  const v1b = encodeBuildCode({
    date: "2026-12-11",
    modIds: ["voltmeter", "bandupdown", "key-bus", "menu-favorites"],
    custom: true,
    commit: "f3ca8bde",
  });
  assert.equal(v1b.code, "0CB-8000C3");
  assert.equal(v1b.extendedCode, "0CB-8000C3+F3CA");
  const dec1b = decodeBuildCode(v1b.extendedCode);
  assert.equal(dec1b.custom, true);
  assert.equal(dec1b.commitSuffix, "F3CA");
  assert.deepEqual(dec1b.modIds, ["voltmeter", "bandupdown", "key-bus", "menu-favorites"]);

  // Earlier Recommended recipes don't silently acquire the picker.
  assert.equal(decodeBuildCode("0CF-001ZW7").modIds.includes("mode-select"), false);

  // Reject the entire reserved upper half, with or without hyphen or suffix.
  for (const digit of "GHJKMNPQRSTVWXYZ") {
    assert.throws(() => decodeBuildCode(`0CB-${digit}00000`), /Unsupported build-code format/);
    assert.throws(() => decodeBuildCode(`ocb${digit.toLowerCase()}00000+f3ca`), /Unsupported build-code format/);
  }
  assert.throws(() => decodeBuildCode("0R2GG0000F"), /Missing firmware distribution 49/);

  // CAT VS; reply formatting & parsing (including stock ?; fallback)
  const vsLine = formatVsReply({
    date: "2026-12-11",
    commit: "f3ca8bde",
    code: v1a.code,
    modIds: v1a.modIds,
  });
  assert.equal(vsLine, "VS2026-12-11,f3ca8bd,0CB-000003,voltmeter,bandupdown;");
  const parsedVs = parseVsReply(vsLine);
  assert.equal(parsedVs.supported, true);
  assert.equal(parsedVs.date, "2026-12-11");
  assert.equal(parsedVs.commit, "f3ca8bd");
  assert.equal(parsedVs.code, "0CB-000003");
  assert.deepEqual(parsedVs.modIds, ["voltmeter", "bandupdown"]);
  assert.equal(parsedVs.custom, false);
  assert.deepEqual(parseVsReply("?;"), { supported: false, isStockOrUnpatched: true });
  for (const list of ["voltmeter", "..."]) {
    assert.throws(() => parseVsReply(`VS2026-12-11,0000000,0CB-GH0000,${list};`), /Unsupported build-code format/);
  }

  // "What's new for me?" changelog diffing (strictly newer + same-day callout + new mods)
  const mockChangelog = {
    entries: [
      { date: "2026-12-12", section: "Fixed", source: "ft-891-patches", mods: ["voltmeter"], summary: "Voltmeter update" },
      { date: "2026-12-11", section: "Fixed", source: "ft-891-firmware-study", mods: ["bandupdown"], summary: "Same-day band fix", distributionRevision: 1 },
      { date: "2026-12-11", section: "Fixed", source: "ft-891-firmware-study", mods: ["*"], summary: "Second same-day firmware update", distributionRevision: 2 },
      { date: "2026-12-10", section: "Fixed", source: "ft-891-patches", mods: ["voltmeter"], summary: "Older fix" },
      { date: "2026-12-12", section: "Fixed", source: "ft-891-patches", mods: ["profiles"], summary: "Unrelated mod fix" },
    ],
  };
  const whatsNew = computeWhatsNew({ decoded: dec1a, changelogIndex: mockChangelog });
  assert.equal(whatsNew.updatesAfterDate.length, 1);
  assert.equal(whatsNew.updatesAfterDate[0].summary, "Voltmeter update");
  assert.equal(whatsNew.sameDayUpdates.length, 2);
  assert.ok(whatsNew.newMods.some((m) => m.id === "atas-tune"));

  // The offline Python suite passes the real indexer output for two mixed repos.
  if (process.argv.includes("--changelog-stdin")) {
    const changelogIndex = JSON.parse(fs.readFileSync(0, "utf8"));
    const changes = (date, modIds) => computeWhatsNew({
      decoded: decodeBuildCode(encodeBuildCode({ date, modIds }).code), changelogIndex,
    });
    const summaries = (entries) => entries.map((e) => e.summary);
    const installed = changes("2026-12-11", ["softkey-pages"]);
    assert.deepEqual(summaries(installed.updatesAfterDate), [
      "All operators.", "The screen now shows which soft-key page is active.", "Both keys work.",
    ]);
    assert.ok(installed.updatesAfterDate.every((e) => e.source === "ft-891-patches"));
    assert.deepEqual(summaries(installed.sameDayUpdates), ["Legacy flasher note.", "Same-day fix."]);
    assert.ok(installed.newMods.some((m) => m.id === "atas-tune"));
    const today = changes("2026-12-12", ["softkey-pages"]);
    assert.deepEqual(today.updatesAfterDate, []);
    assert.deepEqual(today.sameDayUpdates, installed.updatesAfterDate);
    assert.deepEqual(summaries(changes("2026-12-11", ["voltmeter"]).updatesAfterDate), ["All operators."]);
    const both = changes("2026-12-11", ["softkey-pages", "menu-favorites"]);
    assert.equal(summaries(both.updatesAfterDate).filter((s) => s === "Both keys work.").length, 1);
    assert.ok(!changelogIndex.entries.some((e) => e.summary.startsWith("Flasher docs")));
  }

  // Shareable URL + manifest + dynamic ASCII slot splicing
  const url = buildShareUrl("https://ft891.n1rwj.com/flash.html?enable-experimental-flashing", {
    code: v1a.code,
    target: "main",
  });
  assert.equal(url, "https://ft891.n1rwj.com/flash.html?code=0CB-000003&target=main");
  const manifest = buildArtifactManifest({
    code: v1a.code,
    date: v1a.date,
    modIds: v1a.modIds,
    shareUrl: url,
  });
  assert.equal(manifest.buildCode, "0CB-000003");
  assert.equal(manifest.mods.length, 2);

  const buf = new Uint8Array(32).fill(0xff);
  spliceAsciiSlot(buf, 4, 10, "0CB-000003");
  assert.equal(new TextDecoder().decode(buf.subarray(4, 14)), "0CB-000003");
  assert.throws(() => spliceAsciiSlot(buf, 4, 10, "TOO-LONG-STRING"), /exceeds slot maxLen/);
}

function testBuildCodeCapacity() {
  const date = "2026-12-11";
  const catalog = [0, 27, 28, 32].map(bitIndex => ({
    id: `mod-${bitIndex}`, shortName: `Feature ${bitIndex}`, bitIndex,
  }));
  for (const [custom, code] of [[false, "0CB-400001"], [true, "0CB-C00001"]]) {
    const encoded = encodeBuildCode({ date, modIds: ["mod-27", "mod-0"], custom, catalog });
    assert.equal(encoded.version, 1);
    assert.equal(encoded.code, code);
    const decoded = decodeBuildCode(code.replace("-", ""), { catalog });
    assert.deepEqual(decoded.modIds, ["mod-0", "mod-27"]);
    assert.equal(decoded.custom, custom);
  }
  assert.throws(() => encodeBuildCode({ date, modIds: ["unknown"], catalog }), /Unknown catalog mod ID/);
  assert.throws(() => encodeBuildCode({ date, modIds: ["mod-32"], catalog }), /can’t represent these features: Feature 32/);

  // The flasher must preserve the selection and custom files, not offer a partial build.
  const modIds = Object.freeze(["mod-27", "mod-28", "mod-32"]);
  const preview = (modIds, custom = false) => flashBuildPreview({ date, modIds, custom, patchesMain: true });
  for (const custom of [false, true]) {
    const blocked = preview(modIds, custom);
    assert.match(blocked.error, /does not exactly match the published firmware distribution/);
    assert.equal(blocked.buildInfo, null);
    assert.equal(blocked.code, "");
    assert.match(blocked.display, /Can’t prepare firmware/);
    assert.doesNotMatch(blocked.label + blocked.error, /\bCAT\b|manifest|bitIndex|after flashing|Remove the custom/i);
  }
  assert.equal(preview(["voltmeter"], true).buildInfo.version, 2);
  assert.equal(preview([]).code, "V01-10");
  for (const code of ["0CB-400000", "0CB-400001"]) { // bit 27 is now vfo-dial-steps; verify unknown-bit blocking against a catalog without bit 27
    const without27 = PATCH_CATALOG.filter(m => m.bitIndex !== 27);
    assert.deepEqual(decodeBuildCode(code, { catalog: without27 }).unknownBits, [27]);
    const invalid = flashBuildPreview({ date, modIds: [], queryError: "Unrecognized mod bit 27 in build code." });
    assert.match(invalid.error, /unrecognized mod bit/i);
    assert.equal(invalid.code, "");
    assert.equal(invalid.buildInfo, null);
    assert.ok(resolveBackupExports({ buildCodeError: invalid.error }).copyDisabled);
  }
  assert.deepEqual(decodeBuildCode("0CB-400000").modIds, ["vfo-dial-steps"]);
}

async function testRetiredSWRPlot() {
  const id = "swr-plot";
  const modIds = ["key-bus", id];
  const date = "2026-12-15";
  const v1 = "0CF-004040";
  const decoded = decodeBuildCode(v1);
  assert.deepEqual(decoded.modIds, modIds);
  assert.deepEqual(decoded.unknownBits, []);
  assert.deepEqual(recipeLinks({ decoded }), {});
  const { installedMods, newMods } = computeWhatsNew({ decoded });
  assert.equal(installedMods[1].shortName, "Manual SWR Plot (retired)");
  assert.ok(!newMods.some(mod => mod.id === id));
  const mods = parseModsPageQuery(`?code=${v1}&view=pdf&download=1`);
  assert.match(mods.note, /Manual SWR Plot \(retired\)/);
  assert.equal(mods.autoDownload, false);
  assert.equal(mods.selectedIds.size, 0);
  assert.throws(() => encodeBuildCode({ date, modIds }), /is retired/);
  assert.throws(() => encodeBuildCode({ date, catalog: [...PATCH_CATALOG, { id: "future", bitIndex: 17 }] }), /Duplicate catalog bitIndex 17/);
  assert.ok(!PATCH_CATALOG.some(mod => mod.id === id));
  await assert.rejects(fetchCatalogPatchEntry(id), /Unknown catalog patch/);
  const staleUpload = { id, targets: { main: { regions: [{ offset: 0, hex: "00" }] } } };
  await assert.rejects(prepareFlashingImages({}, [staleUpload]), /Retired patches are not supported: swr-plot/);
  await assert.rejects(applyPatchJsonStack(new Uint8Array(1), new Uint8Array(1), [staleUpload]),
    /Retired patches are not supported: swr-plot/);
  for (const search of [`?code=${v1}`, `?mods=quick-tune,${id}`]) {
    const flash = parseFlashPageQuery(search);
    assert.match(flash.queryError, /Manual SWR Plot \(retired\)/);
    assert.equal(flash.mode, "patched");
    assert.equal(flash.selectedIds.size, 0);
  }
  const onlyRetired = resolveSelectionFromQuery(`?mods=${id}&preset=recommended`);
  assert.ok(onlyRetired.error);
  assert.equal(onlyRetired.patchIds.size, 0);
  const mixed = resolveSelectionFromQuery(`?mods=${id},swr-sweep`);
  assert.equal(mixed.patchIds.size, 0);
  assert.match(mixed.error, /Manual SWR Plot \(retired\)/);

  // An installed historical recipe still identifies the PANEL patch after MAIN changes.
  for (const suffix of [modIds.join(","), "..."]) {
    const snapshot = { vsReply: `VS${date},0000000,${v1},${suffix};`, ver: STOCK_BOARD_VERSIONS };
    const plan = computeFlashingPlan({ selectedIds: ["key-bus", "quick-tune"], radioVersions: snapshot });
    assert.equal(plan.steps.find(step => step.board === "panel").action, "revert-stock");
    const afterMain = invalidateRadioVersionsForBoard(snapshot, "main");
    assert.ok(afterMain.boardStates.panel.hadKnownPatch);
  }
}

async function testRetiredIfShiftPreserve() {
  const id = "ifshift_preserve";
  const date = "2026-12-12";
  const v1 = "0CC-000010";
  const decoded = decodeBuildCode(v1);
  assert.deepEqual(decoded.modIds, [id]);
  assert.deepEqual(decoded.unknownBits, []);
  assert.equal(decoded.date, date);
  assert.deepEqual(recipeLinks({ decoded }), {});
  const { installedMods, newMods } = computeWhatsNew({ decoded });
  assert.equal(installedMods[0].shortName, "IF-SHIFT Preserve (retired)");
  assert.equal(installedMods[0].addedDate, "2026-11-27");
  assert.deepEqual(installedMods[0].boards, ["Main"]);
  assert.ok(!newMods.some(mod => mod.id === id));
  assert.equal(patchEvidence(id, "3.1").status, "bench");
  const mods = parseModsPageQuery(`?code=${v1}&view=pdf&download=1`);
  assert.match(mods.note, /IF-SHIFT Preserve \(retired\)/);
  assert.match(mods.note, /Per-Band Filters/);
  assert.equal(mods.autoDownload, false);
  assert.equal(mods.selectedIds.size, 0);
  const legacyDetail = parseModsPageQuery(`?mod=${id}`);
  assert.equal(legacyDetail.modalModId, "");
  assert.match(legacyDetail.note, /IF-SHIFT Preserve \(retired\)/);
  assert.match(legacyDetail.note, /Per-Band Filters/);
  assert.throws(() => encodeBuildCode({ date, modIds: [id] }), /is retired/);
  assert.throws(() => encodeBuildCode({ date, catalog: [...PATCH_CATALOG, { id: "future", bitIndex: 5 }] }), /Duplicate catalog bitIndex 5/);
  assert.ok(!PATCH_CATALOG.some(mod => mod.id === id));
  await assert.rejects(fetchCatalogPatchEntry(id), /Unknown catalog patch/);
  for (const staleUpload of [
    { id, targets: { main: { regions: [{ offset: 0, hex: "00" }] } } },
    { id: "ifshift-preserve", targets: { main: { regions: [{ offset: 0, hex: "00" }] } } },
    { name: "FT-891 IF-SHIFT/WIDTH preserve across band change", targets: { main: { regions: [{ offset: 0, hex: "00" }] } } },
    { targets: { MAIN: { regions: [{ offset: "0x3202", hex: "00" }, { offset: "0x323c", hex: "00" }] } } },
  ]) {
    await assert.rejects(prepareFlashingImages({}, [staleUpload]), /Retired patches are not supported: ifshift_preserve/);
    await assert.rejects(applyPatchJsonStack(new Uint8Array(1), new Uint8Array(1), [staleUpload]),
      /Retired patches are not supported: ifshift_preserve/);
  }
  for (const search of [`?code=${v1}`, "?code=0CC-00001K", "?code=0CC-000210", `?mods=${id}`, `?mods=voltmeter,${id}`, "?preset=franco-proven"]) {
    const flash = parseFlashPageQuery(search);
    assert.match(flash.queryError, /IF-SHIFT Preserve \(retired\)/, search);
    assert.match(flash.queryError, /Per-Band Filters/, search);
    assert.equal(flash.mode, "patched", search);
    assert.equal(flash.selectedIds.size, 0, search);
  }
  for (const search of [`?mods=${id}`, `?mods=voltmeter,${id}`, "?preset=franco-proven", `?mods=${id},band-filters`]) {
    const sim = resolveSelectionFromQuery(search);
    assert.equal(sim.patchIds.size, 0, search);
    assert.match(sim.error, /IF-SHIFT Preserve \(retired\)/, search);
    assert.match(sim.error, /Per-Band Filters/, search);
  }

  // An installed historical IF-SHIFT Preserve recipe attributes MAIN only (never PANEL or DSP).
  for (const suffix of [id, "..."]) {
    const snapshot = { vsReply: `VS${date},0000000,${v1},${suffix};`, ver: STOCK_BOARD_VERSIONS };
    const plan = computeFlashingPlan({ mode: "stock", selectedIds: [], radioVersions: snapshot });
    assert.equal(plan.steps.find(step => step.board === "main").action, "revert-stock");
    assert.equal(plan.steps.find(step => step.board === "panel").action, "skip");
    assert.equal(plan.steps.find(step => step.board === "dsp").action, "skip");
    const afterPanel = invalidateRadioVersionsForBoard(snapshot, "panel");
    assert.ok(afterPanel.boardStates.main.hadKnownPatch);
  }
}

async function testDspPatchingAndFramBackup() {
  // DSP stock fingerprint present
  assert.equal(STOCK_FINGERPRINTS.dsp.size, 124260);
  assert.match(STOCK_FINGERPRINTS.dsp.sha256, /^[0-9a-f]{64}$/);

  // Variable-length DSP format:"dat" patching (grows image + checks base/result SHA-256)
  const stockDsp = new Uint8Array([0x10, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04, 0x00, 0x6f, 0x81, 0x11, 0xaa, 0xbb, 0xcc, 0xdd]);
  const dspBaseHash = await sha256Hex(stockDsp);
  const expectedGrown = new Uint8Array(20);
  expectedGrown.set(stockDsp);
  expectedGrown[0] = 0x14;
  expectedGrown.set([0xde, 0xad, 0xbe, 0xef], 16);
  const expectedResultHash = await sha256Hex(expectedGrown);

  const dspPatch = {
    id: "test-dsp",
    name: "Test DSP",
    targets: {
      dsp: {
        format: "dat",
        base_size: 16,
        base_sha256: dspBaseHash,
        result_size: 20,
        result_sha256: expectedResultHash,
        regions: [
          { offset: "0x0", hex: "14", expect: "10" },
          { offset: "0x10", hex: "deadbeef" },
        ],
      },
    },
  };
  const dspRes = await applyDspPatchStack(stockDsp, [dspPatch]);
  assert.equal(dspRes.dspBytes.length, 20);
  assert.equal(dspRes.sha256, expectedResultHash);
  assert.equal(dspRes.modified, true);

  // Overlapping DSP writes rejected
  await assert.rejects(
    () =>
      applyDspPatchStack(stockDsp, [
        dspPatch,
        { id: "dup-dsp", targets: { dsp: { format: "dat", regions: [{ offset: "0x0", hex: "20" }] } } },
      ]),
    /byte collision/
  );

  // Conflicting or truncating DSP result_size across stacked patches must be rejected
  await assert.rejects(
    () =>
      applyDspPatchStack(stockDsp, [
        dspPatch,
        { id: "shrink-dsp", targets: { dsp: { format: "dat", result_size: 16, regions: [{ offset: "0x2", hex: "99" }] } } },
      ]),
    /conflicting result_size/
  );
  await assert.rejects(
    () =>
      applyDspPatchStack(stockDsp, [
        { id: "write-high", targets: { dsp: { format: "dat", regions: [{ offset: "0x0e", hex: "1122" }] } } },
        { id: "truncate-high", targets: { dsp: { format: "dat", result_size: 14, regions: [{ offset: "0x0", hex: "0e" }] } } },
      ]),
    /discard earlier write/
  );

  // prepareFlashingImages returns verified MAIN, PANEL, and DSP digests
  const fakeMain = new Uint8Array(FLASH_SIZE).fill(0xff);
  const fakePanel = new Uint8Array(FLASH_SIZE).fill(0xff);
  // Missing stockDsp must be rejected when a patch targets DSP, while allowed for MAIN/PANEL-only stacks
  await assert.rejects(
    () => prepareFlashingImages({ stockMain: fakeMain, stockPanel: fakePanel, stockDsp: null }, [dspPatch]),
    /DSP stock image .* is required/
  );
  const mainOnlyPrep = await prepareFlashingImages({ stockMain: fakeMain, stockPanel: fakePanel, stockDsp: null }, []);
  assert.equal(mainOnlyPrep.boards.dsp, null);

  // Independent single-board stock preparation (e.g. DSP-only or MAIN-only stock load)
  const dspOnlyStock = await prepareFlashingImages({ stockDsp }, []);
  assert.equal(dspOnlyStock.boards.main, null);
  assert.equal(dspOnlyStock.boards.panel, null);
  assert.equal(dspOnlyStock.boards.dsp.modified, false);
  const mainOnlyStock = await prepareFlashingImages({ stockMain: fakeMain }, []);
  assert.equal(mainOnlyStock.boards.main.modified, false);
  assert.equal(mainOnlyStock.boards.panel, null);
  await assert.rejects(
    () =>
      prepareFlashingImages({ stockMain: fakeMain }, [
        { id: "panel-mod", targets: { panel: { regions: [{ offset: "0x10000", hex: "01" }] } } },
      ]),
    /PANEL stock image .* is required/
  );

  const prep = await prepareFlashingImages({ stockMain: fakeMain, stockPanel: fakePanel, stockDsp }, [dspPatch]);
  assert.equal(prep.boards.main.modified, false);
  assert.equal(prep.boards.panel.modified, false);
  assert.equal(prep.boards.dsp.modified, true);
  assert.equal(prep.boards.dsp.sha256, expectedResultHash);

  // FRAM backup module MUST remain strictly read-only (never emit SPW)
  const framSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fram_backup.js"), "utf8");
  assert.doesNotMatch(framSrc, /\bSPW\b/i, "fram_backup.js must never contain SPW write commands");

  // SPR frame builder & reply parser — including addresses/bytes/checksum containing 0x3b (';')
  const f0 = buildSprFrame(0x3b3a);
  assert.equal(f0.length, 7);
  assert.equal(f0[0], 0x53);
  assert.equal(f0[3], 0x3b);
  assert.equal(f0[4], 0x3a);
  assert.equal(f0[6], 0x3b);
  assert.throws(() => buildSprFrame(0x0001), /even integer/);
  assert.throws(() => buildSprFrame(0x8000), /even integer/);

  const rep = new Uint8Array([0x53, 0x50, 0x52, 0x3b, 0x3a, 0x3b, 0xa5, 0x00, 0x3b]);
  rep[7] = (rep[0] + rep[1] + rep[2] + rep[3] + rep[4] + rep[5] + rep[6]) & 0xff;
  assert.deepEqual(parseSprReply(rep, 0x3b3a), [0x3b, 0xa5]);
  rep[7] ^= 0x01;
  assert.throws(() => parseSprReply(rep, 0x3b3a), /bad checksum/);

  // Build synthetic valid 32 KiB FRAM image (matching fram_backup.js rules)
  const makeValidFram = () => {
    const img = new Uint8Array(FRAM_SIZE).fill(0xff);
    img[2] = FRAM_SIGNATURE_HI;
    img[3] = FRAM_SIGNATURE_LO;
    img[4] = FRAM_SIGNATURE_HI;
    img[5] = FRAM_SIGNATURE_LO;
    img[ALIGNMENT_START] = 0x42;
    img[ALIGNMENT_START + 1] = 0x3b; // embedded ';' byte
    img[PATCH_ARENA_START] = 0x11;
    img[PATCH_ARENA_START + 1] = 0x22;
    return img;
  };
  const framA = makeValidFram();
  const framB = new Uint8Array(framA);
  const vPair = await verifyFramBackupPair(framA, framB);
  assert.equal(vPair.pairVerified, true);
  assert.equal(vPair.arenaUsedBytes, 2);

  // Reject same buffer, mismatched pass, bad signature, and blank alignment table
  await assert.rejects(() => verifyFramBackupPair(framA, framA), /two independent captures/);
  framB[0x100] ^= 0xff;
  await assert.rejects(() => verifyFramBackupPair(framA, framB), /FRAM passes differ/);
  const badSig = makeValidFram();
  badSig[2] = 0x00;
  await assert.rejects(() => verifyFramBackupPair(badSig, new Uint8Array(badSig)), /Bad alignment signature/);
  const blankAlign = makeValidFram();
  blankAlign.fill(0xff, ALIGNMENT_START, 0x0138);
  await assert.rejects(() => verifyFramBackupPair(blankAlign, new Uint8Array(blankAlign)), /Blank factory alignment/);

  // Full 2-pass mock SPR capture (32,768 reads = 2 x 16,384)
  const mockImage = makeValidFram();
  let lastReply = null;
  const mockTransport = {
    opened: false,
    closed: false,
    async open() { this.opened = true; },
    async close() { this.closed = true; },
    clearInput() {},
    async send(frame) {
      assert.equal(frame.length, 7);
      assert.equal(frame[0], 0x53);
      assert.equal(frame[1], 0x50);
      assert.equal(frame[2], 0x52);
      const addr = (frame[3] << 8) | frame[4];
      const b0 = mockImage[addr];
      const b1 = mockImage[addr + 1];
      const sum = (0x53 + 0x50 + 0x52 + frame[3] + frame[4] + b0 + b1) & 0xff;
      lastReply = new Uint8Array([0x53, 0x50, 0x52, frame[3], frame[4], b0, b1, sum, 0x3b]);
    },
    async readExactly(n) {
      assert.equal(n, 9);
      return lastReply;
    },
  };
  let progressCalls = 0;
  const captured = await captureVerifiedFramBackup(mockTransport, {
    baud: 38400,
    onProgress: () => { progressCalls++; },
  });
  assert.equal(mockTransport.opened, true);
  assert.equal(mockTransport.closed, true);
  assert.ok(progressCalls > 0);
  assert.equal(captured.sha256, vPair.sha256);
  assert.ok(captured.pass2Bytes instanceof Uint8Array && captured.pass2Bytes.length === FRAM_SIZE);
  assert.notEqual(captured.bytes, captured.pass2Bytes);

  // The standalone connection check must not begin a backup or query versions.
  for (const reply of ["ID0650;", "ID0651;", "?;", null]) {
    const events = [];
    const probe = {
      async open(rate) { events.push(rate); },
      async send(bytes) { events.push(new TextDecoder().decode(bytes)); },
      async readAsciiReply() { return reply; },
      async close() { events.push("closed"); },
    };
    assert.equal(await verifyCatConnection(probe, 9600), reply === "ID0650;");
    assert.deepEqual(events, [9600, "ID;", "closed"]);
    probe.readAsciiReply = async () => { throw new Error("disconnected"); };
    await assert.rejects(verifyCatConnection(probe, 19200), /disconnected/);
    assert.deepEqual(events.slice(-3), [19200, "ID;", "closed"]);
  }

  // verifyCatAndInspect checks ID0650; first, then reads VERAH065H; and VS; on the same connection.
  {
    const events = [];
    const replies = ["ID0650;", "VER MV01-10 DSP02-08 LCD01-01;", "?;"];
    const probe = {
      async open(rate) { events.push(rate); },
      clearInput() {},
      async send(bytes) { events.push(new TextDecoder().decode(bytes)); },
      async readAsciiReply() { return replies.shift() ?? null; },
      async close() { events.push("closed"); },
    };
    const res = await verifyCatAndInspect(probe, 38400);
    assert.equal(res.verified, true);
    assert.equal(res.radioVersions.ver.dsp, "02-08");
    assert.equal(res.radioVersions.vsReply, "");
    assert.deepEqual(events, [38400, "ID;", "VERAH065H;", "VS;", "closed"]);
  }
  {
    const events = [];
    const probe = {
      async open(rate) { events.push(rate); },
      clearInput() {},
      async send(bytes) { events.push(new TextDecoder().decode(bytes)); },
      async readAsciiReply() { return "ID0000;"; },
      async close() { events.push("closed"); },
    };
    const res = await verifyCatAndInspect(probe, 9600);
    assert.equal(res.verified, false);
    assert.equal(res.radioVersions, null);
    assert.deepEqual(events, [9600, "ID;", "closed"]);
  }

  // Stock FT-891 CAT uses 8-N-2 (stopBits: 2)
  const catTx = new WebSerialCatTransport({});
  assert.equal(catTx.stopBits, 2);

  // IndexedDB FRAM backup store CRUD + structural validation
  const mockIdb = makeMockIndexedDb();
  const saved = await saveFramBackup(captured, mockIdb);
  assert.ok(saved && saved.id.startsWith("fram-"));
  let listed = await listFramBackups(mockIdb);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].downloaded, false);
  assert.ok(listed[0].pass2Bytes instanceof Uint8Array);
  // Retire legacy exports even if there are no cached stock files.
  mockIdb.storeData.set("private-firmware-zip", { bytes: [1] });
  assert.equal(await loadCachedFirmware(mockIdb), null);
  assert.equal(mockIdb.storeData.has("private-firmware-zip"), false);
  assert.equal((await listFramBackups(mockIdb))[0].id, saved.id);
  assert.equal(await markFramBackupDownloaded(saved.id, mockIdb), true);
  listed = await listFramBackups(mockIdb);
  assert.equal(listed[0].downloaded, true);

  // Structurally invalid dump with matching SHA-256 must be rejected by saveFramBackup
  const badFram = new Uint8Array(FRAM_SIZE).fill(0xff);
  const badSha = await sha256Hex(badFram);
  await assert.rejects(
    () => saveFramBackup({ bytes: badFram, sha256: badSha }, mockIdb),
    /Bad alignment signature/
  );
  assert.equal(await deleteFramBackup(saved.id, mockIdb), true);
  assert.equal(await markFramBackupDownloaded(saved.id, mockIdb), false);
  assert.equal((await listFramBackups(mockIdb)).length, 0);
}

async function testFlashUiGateAndHelpers() {
  for (const previous of [null, { bytes: [1], pass2Bytes: [1] }]) {
    for (const outcome of ["success", "cancel", "error"]) {
      const state = {
        selectedBackup: previous, selectedBackupId: previous ? "old" : "",
        target: "main", prepared: { boards: { main: {} } },
      };
      beginBackupCapture(state);
      assert.equal(state.selectedBackup, null);
      assert.equal(state.selectedBackupId, "");
      if (outcome === "success") state.selectedBackup = { bytes: [2], pass2Bytes: [2] };
      const busy = resolveBackupExports(state);
      assert.ok(busy.zipDisabled && busy.copyDisabled && busy.manifestDisabled);
      assert.equal(busy.label, "Backup in progress…");
      state.framBusy = false;
      const ready = resolveBackupExports(state);
      assert.ok(!ready.zipDisabled && !ready.copyDisabled && !ready.manifestDisabled);
      assert.equal(ready.label, outcome === "success" ? "Download Complete Bundle (.zip)" : "Download Firmware ZIP (no backup)");
      state.lastPlan = { requiredBoards: ["main", "panel"] };
      if (outcome === "success") assert.equal(resolveBackupExports(state).label, "Download ZIP (incomplete)");
      state.prepared = null;
      const noFirmware = resolveBackupExports(state);
      assert.equal(noFirmware.zipDisabled, outcome !== "success");
      assert.equal(noFirmware.manifestDisabled, true);
      assert.equal(noFirmware.label, outcome === "success" ? "Download Backup ZIP (no firmware)" : "Download ZIP");
    }
  }

  // A different port (even with identical USB IDs), a disconnect or a
  // changed CAT rate cannot inherit the model check from normal mode.
  const ids = { usbVendorId: 0x10c4, usbProductId: 0xea70 };
  const enhanced = { getInfo: () => ids };
  const standard = { ...enhanced };
  const otherRadio = { ...enhanced };
  const checked = { port: enhanced, baud: 9600 };
  assert.ok(verifiedCatPort(checked, enhanced, 9600));
  assert.ok(!verifiedCatPort(checked, standard, 9600));
  assert.ok(!verifiedCatPort(checked, otherRadio, 9600));
  assert.ok(!verifiedCatPort(checked, enhanced, 19200));
  assert.ok(!verifiedCatPort(checked, null, 9600));
  assert.ok(!verifiedCatPort(null, enhanced, 9600));

  // A decision on the current handle is not proof of CAT. Recheck the
  // decision against the exact image and connection at dispatch as well.
  const image = { sha256: "a".repeat(64) };
  for (const verifiedPort of [true, false]) {
    const current = { ...checked, target: "main", image, verifiedPort };
    const intent = { ...current, sha256: image.sha256, skipCat: !verifiedPort, confirmed: true };
    assert.ok(matchesWriteIntent(intent, current));
    assert.ok(!matchesWriteIntent(null, current)); // new page, no previous decision
    for (const changed of [{ port: null }, { port: standard }, { port: otherRadio },
      { baud: 19200 }, { target: "panel" }, { image: null }, { image: { ...image } },
      { verifiedPort: !verifiedPort }]) {
      assert.ok(!matchesWriteIntent(intent, { ...current, ...changed }));
    }
    assert.ok(!matchesWriteIntent({ ...intent, sha256: "old" }, current));
    enhanced.connected = false;
    assert.ok(!verifiedCatPort(checked, enhanced, 9600));
    assert.ok(!matchesWriteIntent(intent, current));
    delete enhanced.connected;
  }

  // Neither obsolete flags nor build links affect the write controls.
  for (const query of ["", "mods=voltmeter&embed=1&target=dsp", "preset=stock",
    "code=0CC-000QW3&embed=0&target=panel", "mods=unknown"]) {
    const regular = parseFlashPageQuery("?" + query);
    for (const flag of ["enable-experimental-flashing", "enable-experimental-flashing=false",
      "enable-experimental-flashing&enable-experimental-flashing"]) {
      assert.deepEqual(parseFlashPageQuery("?" + flag + "&" + query), regular);
    }
  }
  const dryOk = resolveFlashButtonState({ hasPort: true });
  assert.equal(dryOk.disabled, false);
  assert.equal(dryOk.isLiveWrite, false);
  assert.equal(supportsDryRun("main"), true);
  assert.equal(supportsDryRun("panel"), false);
  assert.equal(supportsDryRun("dsp"), false);

  for (const target of ["main", "panel", "dsp"]) {
    const ready = {
      target,
      hasPort: true,
      hasPreparedBoard: true,
      dryRun: false,
      liveConfirm: true,
      verifiedPort: true,
      boardVersionInspected: true,
    };
    const dryState = resolveFlashButtonState({ ...ready, dryRun: true });
    assert.equal(dryState.disabled, target !== "main");
    if (target !== "main") assert.match(dryState.reason, /MAIN only/);
    assert.equal(resolveFlashButtonState(ready).disabled, false);
    const unverified = resolveFlashButtonState({ ...ready, verifiedPort: false });
    assert.equal(unverified.disabled, true);
    assert.match(unverified.reason, /Connect & Verify/);
    const downgradedLive = resolveFlashButtonState({
      ...ready,
      downgradeBlocked: true,
      downgradeReason: `Newer ${target.toUpperCase()} installed`,
    });
    assert.equal(downgradedLive.disabled, true);
    assert.equal(downgradedLive.isLiveWrite, true);
    assert.match(downgradedLive.label, /Downgrade Prevented/i);
    assert.match(downgradedLive.reason, /Newer/);
    const downgradedDry = resolveFlashButtonState({
      ...ready,
      dryRun: true,
      downgradeBlocked: true,
    });
    assert.equal(downgradedDry.disabled, true);
    const unneededLive = resolveFlashButtonState({
      ...ready,
      unneededBlocked: true,
      unneededReason: `Unchanged ${target.toUpperCase()}`,
    });
    assert.equal(unneededLive.disabled, true);
    assert.equal(unneededLive.isLiveWrite, false);
    assert.equal(unneededLive.label, `No Flash Needed (${target.toUpperCase()})`);
    assert.match(unneededLive.reason, /Unchanged/);
    const unneededDry = resolveFlashButtonState({
      ...ready,
      dryRun: true,
      unneededBlocked: true,
    });
    assert.equal(unneededDry.disabled, true);
    assert.equal(unneededDry.label, `No Flash Needed (${target.toUpperCase()})`);
    const skipChoice = {
      ...ready,
      verifiedPort: false,
      skipCat: true,
      labMode: target === "dsp",
      boardVersionInspected: false,
      boardVersionConfirmed: true,
    };
    for (const choice of [ready, skipChoice]) {
      assert.equal(resolveFlashButtonState(choice).disabled, false);
      for (const blocked of [{ liveConfirm: false }, { hasPort: false }, { hasPreparedBoard: false },
        { hasUncertainWrite: true }, { downgradeBlocked: true }, { selectionBlocked: true },
        { unneededBlocked: true }, { serialBusy: true }, { returningToNormal: true }]) {
        assert.equal(resolveFlashButtonState({ ...choice, ...blocked }).disabled, true);
      }
    }
  }
  // Outside Lab Mode, DSP live writes require a verified CAT port AND an inspected DSP version (Skip CAT / manual confirmation cannot bypass).
  {
    const dspNoCat = resolveFlashButtonState({
      target: "dsp", hasPort: true, hasPreparedBoard: true, dryRun: false, liveConfirm: true,
      verifiedPort: false, skipCat: true, labMode: false, boardVersionInspected: false, boardVersionConfirmed: true,
    });
    assert.equal(dspNoCat.disabled, true);
    assert.match(dspNoCat.label, /CAT Verification Required \(DSP\)/);
    assert.match(dspNoCat.reason, /lab=1/);
    const dspUninspected = resolveFlashButtonState({
      target: "dsp", hasPort: true, hasPreparedBoard: true, dryRun: false, liveConfirm: true,
      verifiedPort: true, labMode: false, boardVersionInspected: false, boardVersionConfirmed: true,
    });
    assert.equal(dspUninspected.disabled, true);
    assert.match(dspUninspected.label, /DSP Version Not Verified Over CAT/);
    assert.match(dspUninspected.reason, /lab=1/);
  }
  // Uninspected MAIN, PANEL, and Lab-Mode DSP writes must stay disabled until the board version is CAT-inspected or explicitly confirmed.
  for (const [target, menuPattern] of [
    ["main", /18-01 MAIN VERSION.*V01-10/],
    ["panel", /18-03 LCD VERSION.*V01-01/],
    ["dsp", /18-02 DSP VERSION.*V02-05/],
  ]) {
    for (const base of [
      { target, hasPort: true, hasPreparedBoard: true, dryRun: false, liveConfirm: true, verifiedPort: true, labMode: target === "dsp" },
      { target, hasPort: true, hasPreparedBoard: true, dryRun: false, liveConfirm: true, verifiedPort: false, skipCat: true, labMode: target === "dsp" },
    ]) {
      const gated = resolveFlashButtonState({ ...base, boardVersionInspected: false, boardVersionConfirmed: false });
      assert.equal(gated.disabled, true);
      assert.match(gated.label, new RegExp(`Confirm ${target.toUpperCase()} Version`, "i"));
      assert.match(gated.reason, menuPattern);
      const confirmed = resolveFlashButtonState({ ...base, boardVersionInspected: false, boardVersionConfirmed: true });
      assert.equal(confirmed.disabled, false);
    }
  }
  // Shared version_report newer-factory helpers + sticky localStorage warning (never authorizes writes).
  {
    assert.deepEqual(findNewerFactoryBoards({ main: "01-10", panel: "01-01", dsp: "02-05" }), []);
    const newerDsp = findNewerFactoryBoards({ main: "01-10", panel: "01-01", dsp: "02-08" });
    assert.equal(newerDsp.length, 1);
    assert.equal(newerDsp[0].board, "dsp");
    assert.equal(newerDsp[0].installedVersion, "02-08");
    assert.match(formatNewerFactoryWarning(newerDsp), /DSP V02-08.*Standard MAIN \+ PANEL Open Firmware works normally.*do not downgrade it to V02-05/);
    // Policy guard: Recommended presets must stay MAIN + PANEL only (no DSP patches) while factory V02-06+ radios cannot be downgraded.
    for (const preset of DISTRIBUTION_PRESETS.filter((p) => p.id.startsWith("recommended"))) {
      for (const id of preset.patchIds) {
        const boards = (PATCH_CATALOG.find((m) => m.id === id)?.boards || []).map((b) => String(b).toLowerCase());
        assert.ok(
          !boards.includes("dsp"),
          `Recommended preset "${preset.id}" must not include DSP patch "${id}" (keep DSP mods opt-in for factory V02-06+ radios)`
        );
      }
    }
    for (const id of RECOMMENDED_PATCH_IDS) {
      const boards = (PATCH_CATALOG.find((m) => m.id === id)?.boards || []).map((b) => String(b).toLowerCase());
      assert.ok(
        !boards.includes("dsp"),
        `RECOMMENDED_PATCH_IDS must not include DSP patch "${id}"`
      );
    }
    const pastedVer = parseVersionInput("VER MV01-10 DSP02-08 LCD01-01;");
    assert.deepEqual(pastedVer.versions, { main: "01-10", dsp: "02-08", panel: "01-01" });
    const storeMap = new Map();
    const fakeStore = {
      getItem: k => storeMap.get(k) ?? null,
      setItem: (k, v) => storeMap.set(k, v),
      removeItem: k => storeMap.delete(k),
    };
    assert.equal(rememberNewerRadioVersions({ main: "01-10", panel: "01-01", dsp: "02-05" }, fakeStore), null);
    assert.equal(readNewerRadioNotice(fakeStore), null);
    const saved = rememberNewerRadioVersions({ main: "01-10", panel: "01-01", dsp: "02-08" }, fakeStore);
    assert.equal(saved.boards.dsp, "02-08");
    assert.ok(storeMap.has(NEWER_RADIO_STORAGE_KEY));
    const readBack = readNewerRadioNotice(fakeStore);
    assert.equal(readBack.boards.dsp, "02-08");
    assert.equal(readBack.newerBoards.length, 1);
    clearNewerRadioNotice(fakeStore);
    assert.equal(readNewerRadioNotice(fakeStore), null);
  }
  const heldDryBtn = resolveFlashButtonState({ target: "main", hasPort: true, dryRun: true, heldSessionActive: true });
  assert.equal(heldDryBtn.disabled, false);
  assert.equal(heldDryBtn.label, "Recheck Connection (MAIN)");
  const heldLiveBtn = resolveFlashButtonState({
    target: "main", hasPort: true, hasPreparedBoard: true, dryRun: false,
    liveConfirm: true, verifiedPort: true, boardVersionInspected: true, heldSessionActive: true,
  });
  assert.equal(heldLiveBtn.disabled, false);
  assert.equal(heldLiveBtn.label, "Erase & Flash MAIN (Open Session)");

  // Held MAIN session reuse checks every binding invariant (target, port, image, CAT, baud, expiry).
  {
    const portA = { connected: true };
    const now = 1_000_000;
    const baseHeld = {
      target: "main",
      session: { active: true },
      port: portA,
      sha256: "abc123",
      verifiedPort: true,
      baud: 38400,
      expiresAt: now + MAIN_SESSION_IDLE_MS,
    };
    const baseCur = { target: "main", port: portA, sha256: "abc123", verifiedPort: true, baud: 38400 };
    assert.equal(canReuseHeldSession(baseHeld, baseCur, now), true);
    assert.equal(canReuseHeldSession(baseHeld, baseCur, now + MAIN_SESSION_IDLE_MS - 1), true);
    assert.equal(canReuseHeldSession(baseHeld, baseCur, now + MAIN_SESSION_IDLE_MS), false);
    assert.equal(canReuseHeldSession({ ...baseHeld, session: { active: false } }, baseCur, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, target: "panel" }, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, port: { connected: true } }, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, port: { connected: false } }, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, sha256: "other" }, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, verifiedPort: false }, now), false);
    assert.equal(canReuseHeldSession(baseHeld, { ...baseCur, baud: 9600 }, now), false);
  }

  // Reopen a paired recipe on PANEL. Neither the recipe nor the reported
  // version is evidence of a previous write in this tab.
  const resume = parseFlashPageQuery("?code=0CC-000QW3&embed=0&target=panel");
  assert.equal(resume.target, "panel");
  assert.deepEqual(resume, parseFlashPageQuery("?code=0CC-000QW3&target=panel"));
  const pairedPlan = computeFlashingPlan({ ...resume, radioVersions: { ver: { main: "01-10" } } });
  assert.deepEqual(pairedPlan.requiredBoards, ["main", "panel"]);
  assert.equal(resolveBoardRunStatus(null, "main-digest"), "");
  const loaded = { pageRef: FLASH_891_ENGINE_REF, moduleRef: FLASH_891_ENGINE_REF,
    meta: { repo: "rwjblue/891flash", ref: FLASH_891_ENGINE_REF, unpinned: false, files_sha256: { "flash.js": PANEL_ENGINE_SHA256, "transport.js": PANEL_TRANSPORT_SHA256 } } };
  const engine = { WebSerialTransport: class { assertNoInput() {} closeChecked() {} },
    flashPanelVerified() {},
    inspectPanelMap() {}, flashPanelChecksum() {}, flashFirmware() {}, flashDsp() {} };
  const partial = panelMapSummary({ phase: "erase-map", mapReply: {
    receivedBytes: 32, firstMs: 18, lastMs: 21, elapsedMs: 500 } }, false);
  assert.match(partial, /Stopped at erase-map.*32\/117 bytes in 500 ms.*18\/21 ms/);
  assert.doesNotMatch(partial, /ranges matched/);
  assert.match(panelMapSummary({}, true), /14 ranges matched.*No selection.*fresh physical entry/);
  const operation = { target: resume.target, requiredBoards: pairedPlan.requiredBoards, dryRun: false };
  assert.throws(() => selectFlashWriter(engine, { ...operation, dryRun: true }, loaded), /MAIN only/);
  assert.throws(() => selectFlashWriter(engine, { target: "dsp", requiredBoards: ["dsp"], dryRun: true }, loaded), /MAIN only/);
  assert.equal(selectFlashWriter(engine, operation, loaded), engine.flashPanelVerified);
  for (const stale of [{ meta: { ...loaded.meta, files_sha256: { "flash.js": PANEL_ENGINE_SHA256 } } },
    { pageRef: "old" }, { moduleRef: "old" }, { meta: null },
    { meta: { ...loaded.meta, files_sha256: {} } }, { meta: { ...loaded.meta, ref: "old" } }, { meta: { ...loaded.meta, unpinned: true } }]) {
    assert.throws(() => selectFlashWriter(engine, operation, { ...loaded, ...stale }), /out of date/);
  }
  for (const stale of [{ flashPanelVerified: undefined }, { WebSerialTransport: class { assertNoInput() {} } },
    { inspectPanelMap: undefined }, { flashPanelChecksum: undefined }, { WebSerialTransport: class {} }]) {
    assert.throws(() => selectFlashWriter({ ...engine, ...stale }, operation, loaded), /out of date/);
  }
  // Stock, paired continuation after an automatically modified MAIN and a
  // separate PANEL job all ask for the same current-session decision.
  const auto = "compatibility-or-full", strict = "require-full";
  const ordinary = { firmware: new Uint8Array(4), expected: "panel:" + "a".repeat(64), ui: {} };
  const completedMain = { status: "flashed", readback: true, sha256: "m" };
  for (const prior of [{}, { mode: "stock" }, { mode: "patched", selectedIds: new Set(["panel-relay"]) },
    { prepared: { boards: { main: { modified: true, appliedPatches: ["panel-relay"] } } },
      boardWriteStatus: { main: completedMain }, lastCompletedBoard: "main" },
    { mode: "stock", boardWriteStatus: { main: completedMain } },
    { catSkipped: true }, { verifiedCat: {} }, { buildCode: "0CC-000QW3" },
    { radioVersions: { ver: { main: "01-10" } } }, { verification: strict, readback: true },
    { lastDiagnostics: { mapValidated: true, verification: "checksum+readback" } }]) {
    assert.deepEqual(panelWriteOptions({ ...ordinary, ...prior }),
      { ...ordinary, target: "panel", dryRun: false, verification: auto });
  }
  const panelInput = { bytes: new Uint8Array(393216), sha256: "panel-hash" };
  const shortResult = { target: "panel", intent: auto, dryRun: false, imageSha256: panelInput.sha256,
    digestPinned: true, imageBytes: 393216, outcome: "complete", status: Array(3).fill({ error: 0 }),
    eraseAck: true, endAck: true, blockAcks: 3072, expectedSum: 0x01fe0000, reportedSum: 0x01fe0000,
    matchedBytes: 0, verification: "checksum", readback: false, eraseMapRequested: false };
  assert.equal(panelWriteResult(shortResult, auto, panelInput), false);
  assert.throws(() => panelWriteResult({ ...shortResult, intent: strict }, strict, panelInput), /incomplete/);
  const fullResult = { ...shortResult, verification: "checksum+readback", readback: true, matchedBytes: 393216,
    eraseMapRequested: true, mapValidated: true, mapReply: { receivedBytes: 117 }, eraseBlocks: Array(14) };
  for (const intent of [auto, strict]) assert.equal(panelWriteResult({ ...fullResult, intent }, intent, panelInput), true);
  for (const fault of [{ intent: strict }, { outcome: "stopped" }, { endAck: false }, { blockAcks: 3071 },
    { status: [{ error: 1 }] }, { status: [{ error: 0 }, { error: 0 }, { error: 1 }] }, { readback: false },
    { matchedBytes: 393215 }, { reportedSum: 0 }, { expectedSum: 0, reportedSum: 0 }, { imageSha256: "stale" },
    { eraseMapRequested: false }, { eraseBlocks: [] }, { mapValidated: false }, { verification: undefined }]) {
    assert.throws(() => panelWriteResult({ ...fullResult, ...fault }, auto, panelInput), /incomplete/);
  }
  const mainOp = { ...operation, target: "main" };
  assert.throws(() => selectFlashWriter({}, mainOp, loaded), /out of date/);
  assert.equal(selectFlashWriter(engine, mainOp, loaded), engine.flashFirmware);
  assert.equal(selectFlashWriter(engine, { ...mainOp, requiredBoards: ["main"] }, {}), engine.flashFirmware);
  assert.equal(selectFlashWriter(engine, { ...operation, target: "dsp", requiredBoards: [] }, {}), engine.flashDsp);

  // Query parsing (?code=, ?mods=, ?target=)
  const fromCode = parseFlashPageQuery("?code=0CB-000003&target=panel");
  assert.equal(fromCode.target, "panel");
  assert.equal(fromCode.mode, "patched");
  assert.equal(fromCode.missingCustomPatch, false);
  assert.deepEqual(Array.from(fromCode.selectedIds), ["voltmeter", "bandupdown"]);

  // Custom-only and catalog+custom codes must stay in patched mode and flag missing custom patches
  const fromCustomOnly = parseFlashPageQuery("?code=0CB-800000");
  assert.equal(fromCustomOnly.mode, "patched");
  assert.equal(fromCustomOnly.missingCustomPatch, true);
  assert.equal(fromCustomOnly.selectedIds.size, 0);

  const fromCustomPlusCatalog = parseFlashPageQuery("?code=0CB-800003");
  assert.equal(fromCustomPlusCatalog.mode, "patched");
  assert.equal(fromCustomPlusCatalog.missingCustomPatch, true);
  assert.deepEqual(Array.from(fromCustomPlusCatalog.selectedIds), ["voltmeter", "bandupdown"]);

  // Non-simulatable DSP mods (scope, bitIndex 6 -> 0x40 = 000020 in Crockford) stay selectable on flash.html
  const fromScopeCode = parseFlashPageQuery("?code=0CB-000020");
  assert.equal(fromScopeCode.mode, "patched");
  assert.deepEqual(Array.from(fromScopeCode.selectedIds), ["scope"]);
  const fromScopeMods = parseFlashPageQuery("?mods=scope,voltmeter");
  assert.equal(fromScopeMods.mode, "patched");
  assert.deepEqual(
    canonicalOrderPatchIds(fromScopeMods.selectedIds, { includeNonSimulatable: true }),
    ["voltmeter", "scope"]
  );
  assert.deepEqual(canonicalOrderPatchIds(fromScopeMods.selectedIds), ["voltmeter"]);
  const toggledScope = togglePatchSelection(new Set(["voltmeter"]), "scope", true, {
    includeNonSimulatable: true,
  });
  assert.ok(toggledScope.nextIds.has("scope"));

  const fromStock = parseFlashPageQuery("?preset=stock&target=dsp");
  assert.equal(fromStock.mode, "stock");
  assert.equal(fromStock.target, "dsp");
  assert.equal(fromStock.missingCustomPatch, false);
  assert.equal(fromStock.selectedIds.size, 0);

  // Mod classification & evidence grouping keeps untested mods distinct from simulator-tested mods
  const classified = classifySelectedMods(["true-ipo", "atas-tune", "scope"]);
  assert.deepEqual(classified.radioTested.map((m) => m.id), ["true-ipo"]);
  assert.deepEqual(classified.simTested.map((m) => m.id), ["atas-tune"]);
  assert.deepEqual(classified.untested.map((m) => m.id), ["scope"]);
  assert.deepEqual(classified.labMods.map((m) => m.id), ["atas-tune", "scope"]);

  const evidenceGroups = groupFlashModsByEvidence(PATCH_CATALOG);
  const benchGroup = evidenceGroups.find((g) => g.id === "bench");
  const issueGroup = evidenceGroups.find((g) => g.id === "issue");
  const cpuGroup = evidenceGroups.find((g) => g.id === "cpu");
  const untestedGroup = evidenceGroups.find((g) => g.id === "untested");
  assert.ok(benchGroup && benchGroup.items.some((m) => m.id === "true-ipo" && m.version === "1.0.0"));
  assert.ok(benchGroup && benchGroup.items.some((m) => m.id === "s-meter-hold" && m.version === "1.0.0"));
  assert.ok(benchGroup && benchGroup.items.some((m) => m.id === "voice-memory-repeat" && m.version === "1.0.0"));
  assert.ok(cpuGroup.items.some((m) => m.id === "quick-tune"));
  for (const [id, version] of Object.entries({
    voltmeter: "1.1",
    "atas-tune": "0.4.0",
    "band-filters": "1.1.0",
    "band-key": "0.3.0",
    "cat-atas-tune": "0.1.0",
    "ctcss-lpf-sync": "0.1.0",
    "data-wide-default": "0.2.0",
    "dsp-idle": "0.2.2",
    "dual-tx-meter": "1.1.0",
    "cat-dvs-upload": "0.1.3",
    "cw-decode": "0.2.0",
    "cessb": "0.2.3",
    "menu-favorites": "1.15.0", "softkey-pages": "2.4.0", "shift-multi": "0.8.0",
    "mode-select": "1.1.0", "swr-hold": "0.2.0", "swr-sweep": "0.7.0", profiles: "1.2.0",
    "dynamic-power": "0.2.2", "smart-quick-dial": "0.2.0", "vfo-dial-steps": "0.1.0",
    "clar-xit": "0.1.0", "us-60m-vfo": "0.1.1",
    "scope-auto-level": "0.2.0", "scope-band-switch": "0.1.0", "swr-tone": "0.3.0", "band-badge": "0.1.1",
    "idle-sleep": "0.2.0", "eco-dim": "0.3.0",
  })) assert.ok(cpuGroup.items.some(m => m.id === id && m.version === version), id);
  assert.equal(patchEvidence("dynamic-power", "0.1").status, "cpu");
  assert.equal(patchEvidence("menu-favorites", "1.10").status, "cpu");
  assert.equal(patchEvidence("shift-multi", "0.5").status, "cpu");
  assert.equal(patchEvidence("softkey-pages", "2.0").status, "cpu");
  assert.equal(patchEvidence("softkey-pages", "1.0").status, "bench");
  assert.equal(patchEvidence("softkey-pages", "1.3").status, "cpu");
  assert.equal(patchEvidence("menu-favorites", "1.9").status, "cpu");
  assert.equal(patchEvidence("menu-favorites", "1.7").status, "cpu");
  assert.equal(patchEvidence("shift-multi", "0.4").status, "cpu");
  assert.equal(patchEvidence("function-pages", "0.6").status, "cpu");
  assert.equal(patchEvidence("modekeys", "1.1").status, "bench");
  assert.equal(patchEvidence("scope", "1.2").status, "untested");
  assert.equal(patchEvidence("menu-favorites", "1.2").status, "cpu");
  assert.equal(patchEvidence("menu-favorites", "1.1").status, "cpu");
  assert.equal(patchEvidence("menu-favorites", "1.0").status, "bench");
  assert.equal(patchEvidence("swr-sweep", "0.1").status, "cpu");
  assert.equal(patchEvidence("swr-sweep", "0.2").status, "cpu");
  assert.equal(patchEvidence("swr-sweep", "0.3").status, "cpu");
  assert.equal(patchEvidence("swr-sweep", "0.4").status, "cpu");
  assert.ok(cpuGroup.items.some((m) => m.id === "shift-multi"));
  assert.ok(cpuGroup.items.some((m) => m.id === "data-wide-default"));
  assert.ok(cpuGroup.items.some((m) => m.id === "quickdial_fine"));

  // SemVer major.minor carryover: patch bumps keep bench; minor/major bumps fail closed
  assert.equal(majorMinor("1.0.0"), "1.0");
  assert.equal(majorMinor("1.0.7"), "1.0");
  assert.equal(majorMinor("1.1"), "1.1");
  assert.equal(majorMinor("bad"), null);
  assert.equal(patchEvidence("key-bus", "1.0.0").status, "bench");
  assert.equal(patchEvidence("key-bus", "1.0.3").status, "bench");
  assert.equal(patchEvidence("key-bus", "1.1.0").status, "cpu");
  assert.ok(cpuGroup.items.some((m) => m.id === "key-bus" && m.version === "1.1.1"));
  assert.equal(patchEvidence("key-bus", "1.2.0").status, "untested");
  assert.equal(patchEvidence("key-bus", "2.0.0").status, "untested");

  const bandupdown = cpuGroup.items.find((m) => m.id === "bandupdown");
  assert.equal(bandupdown.version, "2.0");
  assert.equal(bandupdown.statusLabel, "Simulator tested");
  assert.equal(patchEvidence("bandupdown", "1.1").status, "bench");
  const eqMod = benchGroup.items.find((m) => m.id === "eq");
  assert.equal(eqMod.version, "1.0");
  assert.equal(eqMod.statusLabel, "Radio tested");
  assert.equal(patchEvidence(eqMod.id, eqMod.version).status, "bench");
  assert.equal(patchEvidence("keyhook-chain", "1.1").status, "cpu");
  const voltmeter = cpuGroup.items.find((m) => m.id === "voltmeter");
  assert.equal(voltmeter.version, "1.1");
  assert.equal(voltmeter.statusLabel, "Simulator tested");
  assert.equal(patchEvidence("voltmeter", "1.0").status, "bench");

  const quickTune = cpuGroup.items.find((m) => m.id === "quick-tune");
  assert.equal(quickTune.version, "2.5.0");
  assert.equal(patchEvidence("quick-tune", "2.3").status, "cpu");
  assert.equal(patchEvidence("quick-tune", "2.2").status, "cpu");
  assert.equal(patchEvidence("quick-tune", "2.1").status, "cpu");
  assert.equal(patchEvidence("quick-tune", "2.0").status, "cpu");
  assert.equal(quickTune.statusLabel, "Simulator tested");
  assert.equal(quickTune.radioNote, undefined);
  assert.match(patchEvidence("quick-tune", "1.0").radioNote, /<= 5 W/);
  assert.equal(patchEvidence("profiles", "0.2").status, "cpu");

  // Known issues stay flagged on historical regressions; idle-multi 0.2 is simulator-tested
  const idleMulti = patchEvidence("idle-multi", "0.2.0");
  assert.equal(idleMulti.status, "cpu");
  assert.equal(idleMulti.statusLabel, "Simulator tested");
  assert.equal(idleMulti.hardwareWarning, undefined);
  const oldIdle = patchEvidence("idle-multi", "0.1.0");
  assert.equal(oldIdle.status, "issue");
  assert.match(oldIdle.hardwareWarning, /#70/);
  const oldBand = patchEvidence("bandupdown", "1.0");
  assert.equal(oldBand.status, "issue");
  assert.equal(oldBand.statusLabel, "Known issue");
  assert.match(oldBand.hardwareWarning, /MODE SELECT/);

  const patchMetas = {
    "key-bus": { version: "1.0.0" },
    "shift-multi": { version: "0.4.0" },
    "menu-favorites": { version: "9.9.0" },
  };
  const receipt = buildArtifactManifest({ modIds: Object.keys(patchMetas), patchMetas });
  assert.deepEqual(receipt.mods.map((m) => m.status), ["bench", "cpu", "untested"]);
  const printed = buildOperatorCheatSheet(["key-bus", "shift-multi", "quick-tune"], patchMetas);
  assert.deepEqual(printed.warnings.map((w) => w.modId), []);
  assert.doesNotMatch(formatCheatSheetText(["bandupdown"]), /Known issue|#73/);
  assert.equal(evidenceGroups.flatMap((g) => g.items).length, PATCH_CATALOG.length);
  assert.equal(groupFlashModsByEvidence([{ id: "new", status: "unknown" }])[0].id, "untested");
  for (const mod of PATCH_CATALOG) {
    assert.match(mod.source.sha256, /^[a-f0-9]{64}$/);
    assert.ok(majorMinor(mod.version), `${mod.id} must declare a valid version`);
    if (mod.source.type === "local") {
      const bundled = JSON.parse(fs.readFileSync(path.join(__dirname, mod.source.url), "utf8"));
      assert.equal(mod.version, bundled.version, `${mod.id} catalog version must match bundled JSON`);
    }
    assert.deepEqual(patchEvidence(mod.id, "99.99.0"), { status: "untested", statusLabel: "Untested" });
    assert.equal(patchEvidence("another-mod", mod.version).status, "untested");
    assert.deepEqual(operatorEvidence(mod.id, "99.99.0"), { status: "untested", statusLabel: "Untested" });
  }
  const sheet = formatCheatSheetText(["key-bus", "menu-favorites", "softkey-pages", "shift-multi"]).replace(/\s+/g, " ");
  assert.match(sheet, /P1.*P2.*PG2\/PG1/);
  assert.match(sheet, /MLT:.*Dynamic TX Power.*MLT:HF SSB PWR/);
  assert.match(sheet, /CW SPEED/);
  assert.match(sheet, /MULTI offers SHIFT/);
  assert.match(sheet, /BIND MODS: A B C/);
  assert.match(sheet, /QTUNE can transmit immediately.*SWEEP requests one automatic pass/);
  assert.match(formatCheatSheetText(["modekeys"]), /MODEKEYS/);
  const pagesPdf = new TextDecoder("latin1").decode(buildOperatorManualPdf(["softkey-pages"]));
  assert.match(pagesPdf, /BIND[\s\S]*MODS:[\s\S]*A[\s\S]*B[\s\S]*C/);
  assert.match(pagesPdf, /MODEKEYS[\s\S]*PAGES/);
  assert.ok(cpuGroup && !cpuGroup.items.some((m) => m.id === "scope"));
  assert.ok(untestedGroup && untestedGroup.items.some((m) => m.id === "scope"));

  // Browser-side vector OPERATOR_MANUAL.pdf generator & filename helper
  assert.equal(
    manualPdfFilename({ buildCode: "0CD-000QW3", buildDate: "2026-12-13" }),
    "FT-891-Operator-Manual-0CD-000QW3-2026-12-13.pdf"
  );
  assert.equal(
    manualPdfFilename({ buildDate: "2026-12-13", isStock: true }),
    "FT-891-Operator-Manual-Stock-2026-12-13.pdf"
  );
  assert.equal(sanitizePdfText("F-LIST → MTR · ±24 kHz"), "F-LIST -> MTR - +/-24 kHz");
  assert.equal(sanitizePdfText("50 Ω"), "50 ohm");
  const longLink = "https://ft891.n1rwj.com/features.html?mods=" + MODS_RECOMMENDED_IDS.map(encodeURIComponent).join("%2C");
  const gridPdf = new TextDecoder("latin1").decode(buildOperatorManualPdf(["key-bus", "quick-tune"], { shareUrl: longLink }));
  assert.match(gridPdf, /50 ohm/);
  assert.match(gridPdf, /10 W ceiling.*Simulator tested/);
  assert.match(gridPdf, /EX1911/);
  assert.match(gridPdf, /EX1912/);
  const rows = gridPdf.split("(Pack Link:) Tj")[1].split("\n").filter(line => line.startsWith("(") && line.endsWith(") Tj"));
  let link = "";
  for (const row of rows) {
    const chunk = row.slice(1, -4);
    assert.ok(chunk.length * 7.8 * 0.6 <= 524, "Pack link fits the page");
    link += chunk;
    if (link.length >= longLink.length) break;
  }
  assert.equal(link, longLink);
  const manualPdf = buildOperatorManualPdf(MODS_RECOMMENDED_IDS, {
    buildCode: "0CD-000QW3",
    buildDate: "2026-12-13",
    shareUrl: "https://ft891.n1rwj.com/features.html?preset=recommended",
    bundleKind: "prepared",
  });
  const pdfText = new TextDecoder("latin1").decode(manualPdf);
  assert.ok(pdfText.startsWith("%PDF-1.4\n"));
  assert.ok(pdfText.endsWith("%%EOF\n"));
  assert.match(pdfText, /FT-891 Custom Operator Manual/);
  assert.match(pdfText, /0CD-000QW3/);
  assert.match(pdfText, /2026-12-13/);
  assert.match(pdfText, /MAIN \+ PANEL/);
  assert.match(pdfText, /Front-Panel Control Map/);
  assert.match(pdfText, /Mode & Sideband Select/);
  assert.match(pdfText, /LSB \/ AUTO \/ USB/);
  const stockPdf = buildOperatorManualPdf([], { buildDate: "2026-12-13", bundleKind: "prepared" });
  assert.match(new TextDecoder("latin1").decode(stockPdf), /V01-10 \\\(Stock\\\)/);
  // Unknown prepared version must show Untested in the PDF instead of inheriting catalog bench status
  const unknownVersionPdf = buildOperatorManualPdf(["voltmeter"], {
    buildDate: "2026-12-13",
    bundleKind: "prepared",
    patchMetas: { voltmeter: { version: "2.0.0" } },
  });
  assert.match(new TextDecoder("latin1").decode(unknownVersionPdf), /Untested/);

  // Group 19 (MODS) Menu Bus items appear in cheat sheet & PDF only when Menu Bus is active for installed mods
  const menuBusSheet = buildOperatorCheatSheet(["atas-tune", "swr-tone"], null, { menuBusEnabled: true });
  assert.deepEqual(menuBusSheet.menuBusItems.map((i) => i.menu), ["19-01", "19-02"]);
  const menuBusTxt = formatCheatSheetText(["atas-tune", "swr-tone"], { sheet: menuBusSheet });
  assert.match(menuBusTxt, /GROUP 19 \(MODS\) MENUS & CAT EX19XX/);
  assert.match(menuBusTxt, /19-01 ATAS TARGET \(EX1901\)/);
  assert.match(menuBusTxt, /19-02 SWR TONE \(EX1902\)/);
  assert.doesNotMatch(menuBusTxt, /19-04 ECO DIM/);
  const menuBusPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf(["atas-tune", "swr-tone"], {
      buildDate: "2026-12-21",
      menuBusEnabled: true,
    })
  );
  assert.match(menuBusPdfText, /GROUP 19 \\\(MODS\\\) MENUS & CAT EX19XX/);
  assert.match(menuBusPdfText, /19-01 ATAS TARGET/);
  assert.doesNotMatch(menuBusPdfText, /19-04 ECO DIM/);
  const stockCheatNo19 = formatCheatSheetText([]);
  assert.doesNotMatch(stockCheatNo19, /GROUP 19/);

  // Custom-only and catalog+custom builds must preserve custom-patch warnings and NEVER claim stock
  const customOnlyPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf([], {
      buildCode: "0CC-800000",
      buildDate: "2026-12-12",
      customPatchesIncluded: true,
    })
  );
  assert.match(customOnlyPdfText, /0CC-800000/);
  assert.match(customOnlyPdfText, /Custom patches/i);
  assert.doesNotMatch(customOnlyPdfText, /V01-10 \\\(Stock\\\)/);
  assert.doesNotMatch(customOnlyPdfText, /identically to stock/i);

  const catalogPlusCustomPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf(["voltmeter"], {
      buildCode: "0CB-800001",
      buildDate: "2026-12-11",
      customPatchesIncluded: true,
    })
  );
  assert.match(catalogPlusCustomPdfText, /0CB-800001/);
  assert.match(catalogPlusCustomPdfText, /1 \+ custom/);
  assert.match(catalogPlusCustomPdfText, /not documented in this catalog reference/i);

  // Unknown catalog bits must likewise preserve partial-reference warnings and never claim stock
  const unknownBitsOnlyPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf([], {
      buildCode: "0CD-040000",
      buildDate: "2026-12-13",
      unknownBits: [22],
    })
  );
  assert.match(unknownBitsOnlyPdfText, /0CD-040000/);
  assert.match(unknownBitsOnlyPdfText, /unrecognized.*\[22\]/i);
  assert.doesNotMatch(unknownBitsOnlyPdfText, /V01-10 \\\(Stock\\\)/);
  assert.doesNotMatch(unknownBitsOnlyPdfText, /identically to stock/i);

  const catalogPlusUnknownPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf(["voltmeter"], {
      buildCode: "0CD-040001",
      buildDate: "2026-12-13",
      unknownBits: [22],
    })
  );
  assert.match(catalogPlusUnknownPdfText, /0CD-040001/);
  assert.match(catalogPlusUnknownPdfText, /1 \+ partial/);
  assert.match(catalogPlusUnknownPdfText, /Unrecognized catalog bit\\\(s\\\) \[22\]/);

  // Date-aware build-change notice (Option 2A) filters strictly to mod-specific updates
  const sampleIndex = {
    entries: [
      { date: "2026-12-12", source: "ft-891-patches", mods: ["bandupdown"], summary: "Restore **MODE SELECT** on long press." },
      { date: "2026-12-11", source: "ft-891-firmware-study", mods: ["voltmeter"], summary: "Read `RM8;` voltage." },
      { date: "2026-12-13", source: "ft-891-firmware-study", mods: ["*"], summary: "General site styling update." },
    ],
  };
  const decodedOlder = decodeBuildCode("0CB-000003"); // 2026-12-11: voltmeter + bandupdown
  const changes = summarizeManualBuildChanges({ decoded: decodedOlder, changelogIndex: sampleIndex });
  assert.ok(changes);
  assert.equal(changes.buildCode, "0CB-000003");
  assert.equal(changes.buildDate, "2026-12-11");
  assert.equal(changes.later.length, 1);
  assert.equal(changes.later[0].modTitle, "Band Up/Down");
  assert.equal(changes.later[0].summary, "Restore MODE SELECT on long press.");
  assert.equal(changes.sameDay.length, 1);
  assert.equal(changes.sameDay[0].modTitle, "Voltmeter");
  assert.equal(changes.decoderHref, "./decoder.html?code=0CB-000003");

  // General "*" site notes alone must not trigger a manual build-date notice
  const decodedCurrent = decodeBuildCode("0CD-000003"); // 2026-12-13
  assert.equal(
    summarizeManualBuildChanges({ decoded: decodedCurrent, changelogIndex: sampleIndex }),
    null
  );

  // PDF cover renders BUILD-DATE NOTICE when buildChanges are provided
  const datedPdfText = new TextDecoder("latin1").decode(
    buildOperatorManualPdf(["voltmeter", "bandupdown"], {
      buildCode: "0CB-000003",
      buildDate: "2026-12-11",
      buildChanges: changes,
    })
  );
  assert.match(datedPdfText, /BUILD-DATE NOTICE/);
  assert.match(datedPdfText, /predates 1 later update/);
  assert.match(datedPdfText, /Restore MODE SELECT on long press/);
  assert.match(datedPdfText, /decoder\.html\?code=0CB-000003/);

  const francoProven = HISTORICAL_PRESETS.find((p) => p.id === "franco-proven");
  for (const selection of ["code=0CC-000QW3", "mods=voltmeter", ...DISTRIBUTION_PRESETS.map(p => "preset=" + p.id), "preset=franco-proven"]) {
    const query = "?" + selection + "&target=panel";
    for (const old of ["0", "false", "1", "true"]) {
      assert.deepEqual(parseFlashPageQuery(query + "&embed=" + old), parseFlashPageQuery(query));
    }
  }
  const url = buildShareUrl("https://ft891.n1rwj.com/flash.html?embed=0", {
    code: "0CC-000QW3", target: "panel", embedBuildVersion: false,
  });
  assert.equal(url, "https://ft891.n1rwj.com/flash.html?code=0CC-000QW3&target=panel");
  const html = fs.readFileSync(path.join(__dirname, "../../site/.check/flash.html"), "utf8");
  assert.doesNotMatch(html, /chk-embed|embed-build-version|embed build code/i);

  // Unrecognized ?mods= or ?preset= surfaces explicit queryError instead of silent fallback
  const badMods = parseFlashPageQuery("?mods=does_not_exist");
  assert.ok(badMods.queryError.length > 0);
  assert.equal(badMods.selectedIds.size, 0);
  const badPreset = parseFlashPageQuery("?preset=unknown_preset");
  assert.ok(badPreset.queryError.length > 0);

  // Bit 25 (0CB-100000) is now us-60m-vfo; reserved v1 bit 29 (0CB-G00000) must surface queryError instead of falling back to stock
  assert.deepEqual([...parseFlashPageQuery("?code=0CB-100000").selectedIds], ["us-60m-vfo"]);
  const unsupportedBitQuery = parseFlashPageQuery("?code=0CB-G00000");
  assert.ok(unsupportedBitQuery.queryError.length > 0);
  assert.match(unsupportedBitQuery.queryError, /unsupported build-code format/i);

  // Immutable activeOp prevents live UI checkbox/target changes from mutating busy label,
  // and unresolved uncertain write blocks BOTH dryRun and live writes.
  const inFlightBtn = resolveFlashButtonState({
    target: "panel",
    dryRun: true,
    hasPort: true,
    hasPreparedBoard: true,
    activeOp: { target: "main", dryRun: false },
  });
  assert.equal(inFlightBtn.disabled, true);
  assert.equal(inFlightBtn.isLiveWrite, true);
  assert.equal(inFlightBtn.label, "Flashing MAIN…");

  const blockedDry = resolveFlashButtonState({
    target: "main",
    dryRun: true,
    hasPort: true,
    hasPreparedBoard: true,
    hasUncertainWrite: true,
  });
  assert.equal(blockedDry.disabled, true);
  assert.match(blockedDry.label, /Unresolved Write Warning/i);

  // board:sha256 expected digest formatting for 891flash prepareImage()
  assert.equal(formatExpectedDigest("MAIN", "ABCDEF01"), "main:abcdef01");
  assert.equal(formatExpectedDigest("dsp", ""), "");
  assert.throws(() => formatExpectedDigest("bogus", "abcd"), /Unsupported flash target/);

  // Only MAIN starts a second progress phase for byte readback.
  for (const target of ["main", "panel"]) {
    let current;
    const board = target.toUpperCase();
    const p = trackFlashProgress(target, (value, label) => { current = { value, label }; });
    assert.equal(flashProgress(target, "connect").value, null);
    p.sent([0x40]);
    assert.deepEqual(current, { value: null, label: `Erasing ${board}…` });
    p.sent([0x4f]);
    assert.equal(current.value, null);
    p.sent(new Uint8Array([0x50, 0, 0, 0, 0, 1, 2]));
    p.progress(0.5);
    assert.deepEqual(current, { value: 0.5, label: `Writing ${board} · 50% · 192 / 384 KiB` });
    p.progress(1);
    assert.equal(current.value, null);
    p.sent([0x4b]);
    assert.equal(current.value, null);
    if (target === "panel") {
      assert.equal(current.label, "Checking PANEL checksum…");
    } else {
      assert.match(current.label, /readback pending/);
      p.sent([0x52]);
      p.progress(0.25);
      assert.deepEqual(current, { value: 0.25, label: `Verifying ${board} · 25% · 96 / 384 KiB` });
      p.progress(1);
    }
    assert.equal(current.value, null);
    assert.doesNotMatch(current.label, /Complete/);
    assert.doesNotThrow(() => trackFlashProgress(target, () => { throw Error(); }).sent([0x40]));
  }
  assert.equal(flashProgress("dsp", "write", 0.5).label, "Writing DSP · 50%");
  assert.doesNotMatch(flashProgress("dsp", "write", 1).label, /readback|Complete/);

  // UI callback isolation prevents display throws from aborting serial writes
  const safeUi = buildSafeFlashUi(
    () => { throw new Error("log boom"); },
    () => { throw new Error("progress boom"); },
    () => { throw new Error("download boom"); }
  );
  assert.doesNotThrow(() => safeUi.log("hello", "dim"));
  assert.doesNotThrow(() => safeUi.progress(0.5, "halfway"));
  assert.doesNotThrow(() => safeUi.diagnostics({ outcome: "stopped" }));

  // Uncertain-write sentinel persists cleanly across reloads
  const memStore = new Map();
  const fakeStorage = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, v),
    removeItem: (k) => memStore.delete(k),
  };
  assert.equal(readUncertainWrite(fakeStorage), null);
  writeUncertainWrite({ target: "main", sha256: "deadbeef", startedAt: 123 }, fakeStorage);
  assert.equal(readUncertainWrite(fakeStorage).target, "main");
  clearUncertainWrite(fakeStorage);
  assert.equal(readUncertainWrite(fakeStorage), null);

  // Simulate the pinned writer's transport boundary without importing vendor code.
  // Errors deliberately have identical text: only the exchange establishes phase.
  const attempt = { id: "attempt-A", target: "main", dryRun: false };
  const sent = [];
  const replies = [];
  const port = {
    send: async bytes => { sent.push([...bytes]); },
    readExactly: async () => replies.shift() ?? null,
  };
  const noResponse = async t => {
    for (let i = 0; i < 20; i++) {
      await t.send([0]);
      await t.readExactly(1, 20);
    }
    throw new Error("same failure");
  };
  assert.match(await runGuardedFlash(port, attempt, noResponse, fakeStorage), /No response/);
  assert.deepEqual(sent, Array.from({ length: 20 }, () => [0]));
  assert.equal(readUncertainWrite(fakeStorage), null);
  await runGuardedFlash(port, { ...attempt, dryRun: true }, async t => {
    assert.equal(readUncertainWrite(fakeStorage), null);
    await t.send([0]);
  }, fakeStorage);
  const sync = async (t, ack = 0xe6) => {
    replies.push([0], [ack]);
    for (const byte of [0, 0x55]) {
      await t.send([byte]);
      await t.readExactly(1, 20);
    }
  };
  assert.match(await runGuardedFlash(port, { ...attempt, target: "panel" }, async t => {
    await sync(t, 0xff);
    throw new Error("same failure");
  }, fakeStorage), /sync reply/);
  assert.match(await runGuardedFlash(port, { ...attempt, target: "dsp" }, async t => {
    for (let i = 0; i < 3; i++) {
      await t.send([7]);
      await t.readExactly(1, 3000);
    }
    throw new Error("same failure");
  }, fakeStorage), /DSP sync/);
  assert.equal(await runGuardedFlash(port, attempt, sync, fakeStorage), "");
  assert.equal(readUncertainWrite(fakeStorage), null);
  assert.match(await runGuardedFlash(port, attempt, async t => {
    replies.push([1]);
    await t.send([0]);
    await t.readExactly(1, 20);
    throw new Error("same failure");
  }, fakeStorage), /Unexpected sync response/);
  // Model a session that no longer answers Step 0 after the inquiries.
  // Only a physical comparison can establish whether MAIN behaves this way.
  const dryAttempt = { ...attempt, dryRun: true };
  const inspect = async t => {
    await sync(t);
    for (const cmd of [0x20, 0x27, 0x25, 0x26]) {
      await t.send([cmd]);
      await t.readExactly(2, 500);
    }
  };
  assert.equal(await runGuardedFlash(port, dryAttempt, inspect, fakeStorage), "");
  const beforeRetry = sent.length;
  assert.match(await runGuardedFlash(port, dryAttempt, async t => {
    replies.push([0x15]);
    await t.send([0]);
    await t.readExactly(1, 20);
    throw new Error("unexpected probe reply");
  }, fakeStorage), /Unexpected sync response/);
  assert.deepEqual(sent.slice(beforeRetry), [[0]]);
  assert.equal(await runGuardedFlash(port, dryAttempt, inspect, fakeStorage), "");
  assert.equal(readUncertainWrite(fakeStorage), null);
  assert.match(await runGuardedFlash(port, attempt, async t => {
    await inspect(t);
    throw new Error("invalid geometry");
  }, fakeStorage), /before selection.*invalid geometry/);
  assert.equal(readUncertainWrite(fakeStorage), null);
  // Resumed MAIN session skips Step 0: stops before selection clear the recovery
  // warning, while failures at/after Step 3 selection keep it armed.
  const resumedAttempt = { ...attempt, resumedSession: true };
  assert.match(await runGuardedFlash(port, resumedAttempt, async () => {
    throw new Error("unexpected extra input");
  }, fakeStorage), /Open MAIN session stopped before selection.*unexpected extra input/);
  assert.equal(readUncertainWrite(fakeStorage), null);
  assert.match(await runGuardedFlash(port, resumedAttempt, async t => {
    await t.send([0x20]);
    await t.readExactly(18, 500);
    throw new Error("model ID query: timeout");
  }, fakeStorage), /before selection.*model ID query: timeout/);
  assert.equal(readUncertainWrite(fakeStorage), null);
  await assert.rejects(runGuardedFlash(port, resumedAttempt, async t => {
    for (const cmd of [0x20, 0x27, 0x25, 0x26]) {
      await t.send([cmd]);
      await t.readExactly(2, 500);
    }
    await t.send([0x10, 4]);
    await t.readExactly(1, 500);
    throw new Error("selection failed");
  }, fakeStorage), /selection failed/);
  assert.deepEqual(readUncertainWrite(fakeStorage), resumedAttempt);
  clearUncertainWrite(fakeStorage);
  assert.equal(await runGuardedFlash(port, resumedAttempt, async t => {
    for (const cmd of [0x20, 0x27, 0x25, 0x26]) {
      await t.send([cmd]);
      await t.readExactly(2, 500);
    }
    await t.send([0x10, 4]);
    replies.push([6]);
    await t.readExactly(1, 500);
  }, fakeStorage), "");
  assert.equal(readUncertainWrite(fakeStorage), null);
  for (const phase of ["unknown", "selection", "erase", "write"]) {
    await assert.rejects(runGuardedFlash(port, attempt, async t => {
      if (phase !== "unknown") {
        await inspect(t);
        assert.deepEqual(readUncertainWrite(fakeStorage), attempt);
        await t.send(phase === "selection" ? [0x10, 4] : [0x40]);
        if (phase === "write") {
          replies.push([6]);
          await t.readExactly(1, 15000);
          await t.send([0x50, 1]);
          memStore.clear(); // site data lost while the write was in flight
        }
        await t.readExactly(1, 10000);
      }
      throw new Error("same failure");
    }, fakeStorage), /same failure/);
    const reloaded = readUncertainWrite(fakeStorage);
    assert.deepEqual(reloaded, attempt);
    assert.ok(resolveFlashButtonState({ hasPort: true, hasUncertainWrite: Boolean(reloaded) }).disabled);
    await assert.rejects(runGuardedFlash(port, attempt, noResponse, fakeStorage), /Unresolved/);
    clearUncertainWrite(fakeStorage);
  }
  const panelAttempt = { ...attempt, target: "panel" };
  const op = Object.freeze({ target: "panel", port, sha256: "candidate" });
  const owner = { ...panelAttempt, sha256: op.sha256 };
  const active = { activeOp: op, port, target: "panel" };
  checkPanelSession(active, op, owner, { ...owner });
  for (const changed of [{ target: "main" }, { port: {} }, { port: null }, { activeOp: null }, { activeOp: { ...op } }]) {
    assert.throws(() => checkPanelSession({ ...active, ...changed }, op, owner, owner), /session/);
  }
  for (const changed of [null, { id: "other" }, { target: "dsp" }, { dryRun: true }, { sha256: "stale" }]) {
    assert.throws(() => checkPanelSession(active, op, owner, changed && { ...owner, ...changed }), /owner/);
  }
  assert.match(await runGuardedFlash(port, panelAttempt, async () => {
    throw new Error("missing witness");
  }, fakeStorage), /preflight.*missing witness/);
  assert.equal(readUncertainWrite(fakeStorage), null);
  for (const last of [0x25, 0x26, 0x40, 0x50, 0x4b, 0x52]) {
    const run = runGuardedFlash(port, panelAttempt, async t => {
      await sync(t);
      const map = last === 0x26 || last === 0x52 ? [0x26] : [];
      for (const cmd of [0x20, 0x27, 0x25, ...map, 0x10, 0x40, 0x50, 0x4b, 0x52]) {
        await t.send([cmd]);
        if (cmd === last) throw new Error("bad reply");
      }
    }, fakeStorage);
    const beforeSelection = last === 0x25 || last === 0x26;
    if (beforeSelection) assert.match(await run, /before selection/);
    else await assert.rejects(run, /bad reply/);
    assert.deepEqual(readUncertainWrite(fakeStorage), beforeSelection ? null : panelAttempt);
    clearUncertainWrite(fakeStorage);
  }
  const other = { ...attempt, id: "attempt-B" };
  await runGuardedFlash(port, attempt, async t => {
    writeUncertainWrite(other, fakeStorage);
    await noResponse(t);
  }, fakeStorage);
  assert.deepEqual(readUncertainWrite(fakeStorage), other);
  clearUncertainWrite(fakeStorage);
  await assert.rejects(runGuardedFlash(port, attempt, noResponse, {}), /Cannot save/);

  for (const hash of ["", "#flash", "#backup", "#fram", "#unknown"]) {
    assert.equal(legacyDecoderHref(hash, "?code=0CB-000003"), null);
  }
  for (const hash of ["#decode", "#decoder"]) {
    assert.equal(legacyDecoderHref(hash, "?code=occ000qw3%2Babcd&target=panel&port=ignored"),
      "./decoder.html?code=0CC-000QW3%2BABCD");
    assert.equal(legacyDecoderHref(hash, "?code=bad"), "./decoder.html");
    assert.equal(legacyDecoderHref(hash), "./decoder.html");
  }

  // VERAH065H; parser, CAT version snapshot, & multi-board guided flashing planner
  const ver = parseVerReply("VER MV01-10 DSP02-05 LCD01-01;");
  assert.deepEqual(ver, {
    main: "01-10",
    dsp: "02-05",
    panel: "01-01",
    raw: "VER MV01-10 DSP02-05 LCD01-01;",
  });
  assert.equal(parseVerReply("?;"), null);

  const mockCatReplies = ["ID0650;", "VER MV01-10 DSP02-05 LCD01-01;", "?;"];
  const mockCatSent = [];
  const mockCat = {
    clearInput: () => {},
    send: async (bytes) => mockCatSent.push(new TextDecoder().decode(bytes)),
    readAsciiReply: async () => mockCatReplies.shift() || "",
  };
  const catSnap = await queryRadioVersionsOverCat(mockCat);
  assert.deepEqual(mockCatSent, ["ID;", "VERAH065H;", "VS;"]);
  assert.equal(catSnap.idReply, "ID0650;");
  assert.equal(catSnap.ver.dsp, "02-05");
  assert.equal(catSnap.vsReply, "");

  // Voltmeter + Band Up/Down requires MAIN -> PANEL (blocks unneeded DSP, no stock-reinstall opt-in in patched mode)
  const planVm = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["voltmeter", "bandupdown"],
    radioVersions: { ver },
  });
  assert.deepEqual(planVm.requiredBoards, ["main", "panel"]);
  assert.deepEqual(planVm.unneededBlockedBoards, ["dsp"]);
  assert.equal(planVm.steps.find((s) => s.board === "dsp").required, false);
  assert.equal(planVm.steps.find((s) => s.board === "dsp").unneededBlocked, true);
  assert.equal(planVm.steps.find((s) => s.board === "dsp").canForceStockReinstall, false);

  // MAIN-only mod blocks both PANEL and DSP as unneeded
  const planMainOnly = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
  });
  assert.deepEqual(planMainOnly.requiredBoards, ["main"]);
  assert.deepEqual(planMainOnly.unneededBlockedBoards, ["panel", "dsp"]);
  assert.equal(planMainOnly.steps.find((s) => s.board === "main").unneededBlocked, false);
  assert.equal(planMainOnly.steps.find((s) => s.board === "panel").unneededBlocked, true);
  assert.equal(planMainOnly.steps.find((s) => s.board === "dsp").unneededBlocked, true);

  // Patched mode with no mods selected blocks all three boards as unneeded
  const planPatchedEmpty = computeFlashingPlan({ mode: "patched", selectedIds: [] });
  assert.deepEqual(planPatchedEmpty.requiredBoards, []);
  assert.deepEqual(planPatchedEmpty.unneededBlockedBoards, ["main", "panel", "dsp"]);

  // Selecting a DSP mod (scope or custom DSP patch) enables DSP while keeping untouched boards blocked
  const planScopeUninspected = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["scope"],
  });
  assert.deepEqual(planScopeUninspected.requiredBoards, ["main", "dsp"]);
  assert.deepEqual(planScopeUninspected.unneededBlockedBoards, ["panel"]);
  assert.equal(planScopeUninspected.steps.find((s) => s.board === "dsp").unneededBlocked, false);
  assert.equal(planScopeUninspected.steps.find((s) => s.board === "dsp").action, "patch");
  const planCustomDsp = computeFlashingPlan({
    mode: "patched",
    selectedIds: [],
    customPatches: [{ name: "custom-dsp.patch.json", doc: { targets: { dsp: { format: "dat", regions: [] } } } }],
  });
  assert.deepEqual(planCustomDsp.requiredBoards, ["dsp"]);
  assert.deepEqual(planCustomDsp.unneededBlockedBoards, ["main", "panel"]);

  // Older DSP on radio automatically adds DSP to the flashing plan even without DSP mods
  const planOldDsp = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-04" } },
  });
  assert.deepEqual(planOldDsp.requiredBoards, ["main", "dsp"]);
  assert.deepEqual(planOldDsp.unneededBlockedBoards, ["panel"]);
  assert.equal(planOldDsp.steps.find((s) => s.board === "dsp").action, "update-stock");
  assert.equal(planOldDsp.steps.find((s) => s.board === "dsp").unneededBlocked, false);

  // Reverting a radio that previously had a known DSP mod (scope) enables DSP revert in stock mode
  const scopeCode = encodeBuildCode({ date: "2026-12-11", modIds: ["scope"] }).code;
  const planRevertDsp = computeFlashingPlan({
    mode: "stock",
    selectedIds: [],
    radioVersions: { ver, vsReply: `VS2026-12-11,a7f2,${scopeCode},scope;` },
  });
  assert.deepEqual(planRevertDsp.requiredBoards, ["main", "dsp"]);
  assert.deepEqual(planRevertDsp.unneededBlockedBoards, ["panel"]);
  assert.equal(planRevertDsp.steps.find((s) => s.board === "dsp").action, "revert-stock");
  assert.equal(planRevertDsp.steps.find((s) => s.board === "dsp").unneededBlocked, false);

  // Newer DSP on radio (factory 02-08 on 2026 Lot 20 units, or 02-06 > bundled 02-05) MUST
  // hard-block downgrade in BOTH stock and patched modes — including when a DSP mod (scope)
  // or custom DSP patch is selected.
  for (const newerDspVer of ["02-08", "02-06"]) {
    const planNewerDsp = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["bandupdown"],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: newerDspVer } },
    });
    assert.deepEqual(planNewerDsp.requiredBoards, ["main"]);
    assert.deepEqual(planNewerDsp.blockedBoards, ["dsp"]);
    assert.deepEqual(planNewerDsp.unneededBlockedBoards, ["panel"]);
    const newerDspStep = planNewerDsp.steps.find((s) => s.board === "dsp");
    assert.equal(newerDspStep.action, "downgrade-blocked");
    assert.equal(newerDspStep.downgradeBlocked, true);
    assert.equal(newerDspStep.modifiedByStack, false);
    assert.equal(newerDspStep.unneededBlocked, false);
    assert.equal(newerDspStep.required, false);
    assert.equal(newerDspStep.versionInspected, true);
    assert.match(newerDspStep.reason, new RegExp(`V${newerDspVer}.*left untouched.*never touch DSP`, "i"));
  }

  // Selecting a multi-board mod targeting a downgrade-blocked board (e.g. scope on factory DSP V02-08)
  // must block partial installation of companion boards until the incompatible mod is removed.
  const planNewerDspWithScope = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["voltmeter", "scope"],
    radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
  });
  assert.deepEqual(planNewerDspWithScope.requiredBoards, []);
  assert.deepEqual(planNewerDspWithScope.blockedBoards, ["dsp"]);
  assert.deepEqual(planNewerDspWithScope.selectionBlockedBoards, ["main", "panel"]);
  assert.deepEqual(planNewerDspWithScope.unneededBlockedBoards, []);
  assert.deepEqual(planNewerDspWithScope.incompatibleBoards, ["dsp"]);
  assert.deepEqual(planNewerDspWithScope.incompatibleCatalogIds, ["scope"]);
  assert.deepEqual(planNewerDspWithScope.incompatibleCustomNames, []);
  const conflictDspStep = planNewerDspWithScope.steps.find((s) => s.board === "dsp");
  assert.equal(conflictDspStep.action, "downgrade-blocked");
  assert.equal(conflictDspStep.downgradeBlocked, true);
  assert.equal(conflictDspStep.modifiedByStack, true);
  assert.equal(conflictDspStep.unneededBlocked, false);
  assert.equal(conflictDspStep.required, false);
  assert.match(conflictDspStep.reason, /V02-08.*V02-05.*lock up/i);
  for (const companion of ["main", "panel"]) {
    const step = planNewerDspWithScope.steps.find((s) => s.board === companion);
    assert.equal(step.action, "incompatible-selection");
    assert.equal(step.selectionBlocked, true);
    assert.equal(step.unneededBlocked, false);
    assert.equal(step.required, false);
    assert.match(step.reason, /Remove.*above to flash compatible boards/i);
  }
  // One-click removal of incompatible DSP mods preserves compatible MAIN/PANEL mods (including
  // restoring exact Recommended when Recommended + DSP mods were selected) and removes custom DSP patches
  // while keeping custom MAIN patches and pruning orphaned plumbing/dependent mods.
  {
    const recPlusDsp = [...RECOMMENDED_PATCH_IDS, "dsp-idle", "cat-dvs-upload"];
    const customMain = { name: "custom-main.patch.json", doc: { targets: { main: { regions: [] } } } };
    const customDsp = { name: "custom-dsp.patch.json", doc: { targets: { dsp: { format: "dat-l2", regions: [] } } } };
    for (const newerDspVer of ["02-06", "02-08"]) {
      const conflictPlan = computeFlashingPlan({
        mode: "patched",
        selectedIds: recPlusDsp,
        customPatches: [customMain, customDsp],
        radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: newerDspVer } },
      });
      assert.deepEqual(conflictPlan.incompatibleBoards, ["dsp"]);
      assert.deepEqual(conflictPlan.incompatibleCatalogIds, ["dsp-idle", "cat-dvs-upload"]);
      assert.deepEqual(conflictPlan.incompatibleCustomNames, ["custom-dsp.patch.json"]);
      const action = describeIncompatibleSelectionAction(conflictPlan, {
        selectedIds: recPlusDsp,
        customPatches: [customMain, customDsp],
      });
      assert.ok(action);
      assert.equal(action.canSwitchToRecommended, false);
      assert.match(action.removeLabel, /Remove 3 incompatible DSP mods & continue/);
      assert.match(action.message, new RegExp(`factory DSP V${newerDspVer}`, "i"));

      const trimmed = removeIncompatibleMods({
        selectedIds: recPlusDsp,
        customPatches: [customMain, customDsp],
        blockedBoards: conflictPlan.incompatibleBoards,
      });
      assert.equal(trimmed.changed, true);
      assert.deepEqual(trimmed.removedCatalogIds, ["dsp-idle", "cat-dvs-upload"]);
      assert.deepEqual(trimmed.removedDependentIds, []);
      assert.deepEqual(trimmed.removedCustomNames, ["custom-dsp.patch.json"]);
      assert.deepEqual(trimmed.nextCustomPatches, [customMain]);
      assert.equal(isRecommendedSelection(trimmed.nextIds), true);

      const unblockedPlan = computeFlashingPlan({
        mode: "patched",
        selectedIds: trimmed.nextIds,
        customPatches: trimmed.nextCustomPatches,
        radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: newerDspVer } },
      });
      assert.deepEqual(unblockedPlan.requiredBoards, ["main", "panel"]);
      assert.deepEqual(unblockedPlan.selectionBlockedBoards, []);
      assert.deepEqual(unblockedPlan.incompatibleBoards, []);
    }

    // DSP-only selection (0 compatible mods left) offers Switch to Recommended (MAIN + PANEL)
    // unless MAIN or PANEL is also downgrade-blocked.
    const dspOnlyPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["dsp-idle"],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
    });
    const dspOnlyAction = describeIncompatibleSelectionAction(dspOnlyPlan, {
      selectedIds: ["dsp-idle"],
    });
    assert.ok(dspOnlyAction);
    assert.equal(dspOnlyAction.canSwitchToRecommended, true);
    assert.equal(dspOnlyAction.removeLabel, "Remove DSP Idle Sleep (02-05)");
    assert.equal(dspOnlyAction.recommendedLabel, "Switch to Recommended (MAIN + PANEL)");
    assert.equal(dspOnlyAction.preview.remainingVisibleCount, 0);
    assert.equal(dspOnlyAction.preview.nextIds.size, 0);

    const newerMainAndDspPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["dsp-idle"],
      radioVersions: { ver: { main: "01-11", panel: "01-01", dsp: "02-08" } },
    });
    const newerMainAction = describeIncompatibleSelectionAction(newerMainAndDspPlan, {
      selectedIds: ["dsp-idle"],
    });
    assert.ok(newerMainAction);
    assert.equal(newerMainAction.canSwitchToRecommended, false);

    // Transitive dependent & orphaned internal plumbing pruning on synthetic catalog.
    const syntheticCatalog = [
      { id: "bus-a", shortName: "Bus A", internal: true, boards: ["Main"], requires: [] },
      { id: "dsp-core", shortName: "DSP Core", boards: ["DSP"], requires: ["bus-a"] },
      { id: "main-ui", shortName: "Main UI", boards: ["Main"], requires: ["dsp-core"] },
      { id: "safe-mod", shortName: "Safe Mod", boards: ["Main"], requires: [] },
    ];
    const cascaded = removeIncompatibleMods({
      selectedIds: ["bus-a", "dsp-core", "main-ui", "safe-mod"],
      blockedBoards: ["dsp"],
      catalog: syntheticCatalog,
    });
    assert.equal(cascaded.changed, true);
    assert.deepEqual(cascaded.removedCatalogIds, ["dsp-core"]);
    assert.deepEqual(cascaded.removedDependentIds, ["main-ui"]);
    assert.deepEqual([...cascaded.nextIds], ["safe-mod"]);
    assert.equal(cascaded.remainingVisibleCount, 1);
  }
  // Removing scope on the same DSP V02-08 radio immediately unblocks MAIN + PANEL while keeping DSP blocked.
  const planNewerDspWithoutScope = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["voltmeter"],
    radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
  });
  assert.deepEqual(planNewerDspWithoutScope.requiredBoards, ["main", "panel"]);
  assert.deepEqual(planNewerDspWithoutScope.blockedBoards, ["dsp"]);
  assert.deepEqual(planNewerDspWithoutScope.selectionBlockedBoards, []);

  const planNewerDspStock = computeFlashingPlan({
    mode: "stock",
    selectedIds: [],
    radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
  });
  assert.deepEqual(planNewerDspStock.requiredBoards, []);
  assert.deepEqual(planNewerDspStock.blockedBoards, ["dsp"]);
  assert.deepEqual(planNewerDspStock.unneededBlockedBoards, ["main", "panel"]);
  assert.equal(planNewerDspStock.steps.find((s) => s.board === "dsp").action, "downgrade-blocked");
  assert.equal(planNewerDspStock.steps.find((s) => s.board === "dsp").canForceStockReinstall, false);
  assert.equal(planNewerDspStock.steps.find((s) => s.board === "main").canForceStockReinstall, true);
  assert.equal(planNewerDspStock.steps.find((s) => s.board === "panel").canForceStockReinstall, true);
  const untouchedStockJourney = computeJourneyStages({
    plan: planNewerDspStock,
    stockLoaded: { main: true, panel: true, dsp: true },
    catVerified: true,
  });
  assert.equal(untouchedStockJourney.stages.find((s) => s.id === "boards-none").badge, "0 needed");
  assert.equal(untouchedStockJourney.stages.find((s) => s.id === "boards-none").hint, "Up to date");
  const blockedJourney = computeJourneyStages({
    plan: planNewerDspWithScope,
    stockLoaded: { main: true, panel: true, dsp: true },
    catVerified: true,
  });
  assert.equal(blockedJourney.stages.find((s) => s.id === "boards-none").badge, "Blocked");
  assert.match(blockedJourney.summary, /Downgrade blocked.*DSP/i);

  // Live DSP 3-sector 196,608 B .dat size-budget checks (catalog + custom .patch.json)
  {
    assert.equal(STOCK_DSP_DAT_SIZE, STOCK_FINGERPRINTS.dsp.size);
    assert.equal(STOCK_DSP_DAT_SIZE, 124260);
    assert.equal(FT891_SCOPE_DAT_SIZE, 127988);
    assert.equal(CATALOG_DSP_DAT_MAX_SIZE, DSP_DAT_MAX_SIZE);
    assert.equal(CATALOG_DSP_DAT_MAX_SIZE, 196608);

    // Exact parity between dspPatchDatOverhead and bundled patch JSONs / serializeDspBootTable
    for (const [id, expectedOverhead] of [
      ["dsp-idle", 296],
      ["cat-dvs-upload", 1096],
      ["cessb", 1640],
    ]) {
      const doc = JSON.parse(fs.readFileSync(path.join(__dirname, "patches", `${id}.patch.json`), "utf8"));
      assert.equal(dspPatchDatOverhead(doc), expectedOverhead);
      const catalogEntry = PATCH_CATALOG.find((m) => m.id === id);
      assert.equal(catalogEntry?.dspDatOverhead, expectedOverhead);
    }

    // Verify exact parity with applyDspPatchStack on a synthetic stock DSP boot table
    const syntheticStockDsp = serializeDspBootTable(0x11802000, [
      { address: 0x11802000, data: new Uint8Array(64) },
    ]);
    const multiSecCustomDoc = {
      id: "multi-sec-custom",
      name: "Multi-Section Custom DSP",
      targets: {
        dsp: {
          format: "dat-l2",
          sections: [
            { address: "0x11834d00", hex: "11".repeat(400) },
            { address: "0x11835000", hex: "22".repeat(1000) },
          ],
          regions: [{ offset: "0x11802004", hex: "deadbeef" }],
        },
      },
    };
    const multiSecOverhead = dspPatchDatOverhead(multiSecCustomDoc);
    assert.equal(multiSecOverhead, (8 + 400) + (8 + 1000));
    const appliedMulti = await applyDspPatchStack(syntheticStockDsp, [multiSecCustomDoc]);
    assert.equal(appliedMulti.dspBytes.length - syntheticStockDsp.length, multiSecOverhead);

    // Empty / non-DSP selections
    const emptyBudget = computeDspDatBudget(["voltmeter", "band-key"], []);
    assert.equal(emptyBudget.hasDspMods, false);
    assert.equal(emptyBudget.usedBytes, 124260);
    assert.equal(emptyBudget.overheadBytes, 0);
    assert.equal(emptyBudget.exceeded, false);

    // Solo DSP mods (compacted caves in Dist 17)
    assert.equal(computeDspDatBudget(["dsp-idle"]).usedBytes, 124556);
    assert.equal(computeDspDatBudget(["cat-dvs-upload"]).usedBytes, 125356);
    assert.equal(computeDspDatBudget(["cessb"]).usedBytes, 125900);
    const soloScope = computeDspDatBudget(["scope"]);
    assert.equal(soloScope.hasScope, true);
    assert.equal(soloScope.baseBytes, 127988);
    assert.equal(soloScope.usedBytes, 127988);
    assert.equal(soloScope.exceeded, false);

    // Under-budget combinations including 4-way scope stack and 4-way eq stack under 196,608 B (192 KiB / 3 sectors)
    const idleDvs = computeDspDatBudget(["dsp-idle", "cat-dvs-upload"]);
    assert.equal(idleDvs.usedBytes, 125652);
    assert.equal(idleDvs.exceeded, false);

    const scopeIdleDvs = computeDspDatBudget(["scope", "dsp-idle", "cat-dvs-upload"]);
    assert.equal(scopeIdleDvs.usedBytes, 129380);
    assert.equal(scopeIdleDvs.remainingBytes, 67228);
    assert.equal(scopeIdleDvs.exceeded, false);

    const scopeIdleCessb = computeDspDatBudget(["scope", "dsp-idle", "cessb"]);
    assert.equal(scopeIdleCessb.usedBytes, 129924);
    assert.equal(scopeIdleCessb.remainingBytes, 66684);
    assert.equal(scopeIdleCessb.exceeded, false);

    const fourWay = computeDspDatBudget(["scope", "dsp-idle", "cat-dvs-upload", "cessb"]);
    assert.equal(fourWay.usedBytes, 131020);
    assert.equal(fourWay.remainingBytes, 65588);
    assert.equal(fourWay.exceeded, false);

    const soloEq = computeDspDatBudget(["eq"]);
    assert.equal(soloEq.usedBytes, 144628);
    assert.equal(soloEq.remainingBytes, 51980);
    assert.equal(soloEq.exceeded, false);

    const fourWayEq = computeDspDatBudget(["eq", "dsp-idle", "cat-dvs-upload", "cessb"]);
    assert.equal(fourWayEq.usedBytes, 147660);
    assert.equal(fourWayEq.remainingBytes, 48948);
    assert.equal(fourWayEq.exceeded, false);

    // Exact ceiling boundary (196,608 B fits; +4 B exceeds)
    const exactFitCustom = {
      name: "exact-fit.patch.json",
      doc: {
        targets: {
          dsp: {
            format: "dat-l2",
            sections: [{ address: "0x1183b000", hex: "aa".repeat(65580) }], // 8 + 65580 = 65588 B -> 131,020 + 65,588 = 196,608
          },
        },
      },
    };
    const exactBudget = computeDspDatBudget(["scope", "dsp-idle", "cat-dvs-upload", "cessb"], [exactFitCustom]);
    assert.equal(exactBudget.usedBytes, 196608);
    assert.equal(exactBudget.remainingBytes, 0);
    assert.equal(exactBudget.overflowBytes, 0);
    assert.equal(exactBudget.exceeded, false);

    // Legacy format:"dat" custom patch overhead (result_size - base_size) and in-place regions-only (+0 B)
    assert.equal(
      dspPatchDatOverhead({ targets: { dsp: { format: "dat", base_size: 124260, result_size: 162260, regions: [] } } }),
      38000
    );
    assert.equal(
      dspPatchDatOverhead({ targets: { dsp: { format: "dat", regions: [{ offset: "0x10", hex: "aa" }] } } }),
      0
    );
    // Two legacy format:"dat" patches with the same result_size share one absolute resize in applyLegacyRawDspPatchStack()
    const legacyA = {
      name: "legacy-a.patch.json",
      doc: { targets: { dsp: { format: "dat", base_size: 124260, result_size: 162260, regions: [] } } },
    };
    const legacyB = {
      name: "legacy-b.patch.json",
      doc: { targets: { dsp: { format: "dat", base_size: 124260, result_size: 162260, regions: [] } } },
    };
    const legacySharedBudget = computeDspDatBudget([], [legacyA, legacyB]);
    assert.equal(legacySharedBudget.usedBytes, 162260);
    assert.equal(legacySharedBudget.overheadBytes, 38000);
    assert.equal(legacySharedBudget.exceeded, false);
    // Adding a dat-l2 patch lifts legacy patches into L2 sections (additive section accounting)
    const legacyPlusL2Budget = computeDspDatBudget(["dsp-idle"], [legacyA, legacyB]);
    assert.equal(legacyPlusL2Budget.usedBytes, 124260 + 296 + 38000 + 38000);
    assert.equal(legacyPlusL2Budget.exceeded, true);

    // Over-budget combination: custom dat-l2 DSP patch (+67,296 B) pushes scope + dsp-idle + cat-dvs-upload to 196,676 B (+68 B over)
    const overCustom = {
      name: "custom-dsp-extra.patch.json",
      doc: {
        id: "custom-dsp-extra",
        targets: {
          dsp: {
            format: "dat-l2",
            sections: [{ address: "0x1183b000", hex: "aa".repeat(67288) }], // 8 + 67288 = 67296 B
          },
        },
      },
    };
    const overBudget = computeDspDatBudget(["scope", "dsp-idle", "cat-dvs-upload"], [overCustom]);
    assert.equal(overBudget.usedBytes, 196676);
    assert.equal(overBudget.overflowBytes, 68);
    assert.equal(overBudget.exceeded, true);
    const overMsg = describeDspBudgetOverflow(overBudget);
    assert.match(overMsg, /196,676 B/);
    assert.match(overMsg, /by 68 bytes over the 196,608 B 3-sector NOR limit/);
    assert.match(overMsg, /custom-dsp-extra\.patch\.json \(\+67,296 B\)/);
    assert.match(overMsg, /DSP-FFT Panadapter \(\+3,728 B\)/);
    assert.match(overMsg, /DVS over USB CAT \(\+1,096 B\)/);
    assert.match(overMsg, /DSP Idle Sleep \(02-05\) \(\+296 B\)/);

    // Flashing plan: under-budget includes calm byte readout in DSP reason
    const underPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["scope", "dsp-idle", "cat-dvs-upload"],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-05" } },
    });
    assert.equal(underPlan.dspBudgetExceeded, false);
    assert.deepEqual(underPlan.requiredBoards, ["main", "dsp"]);
    assert.match(underPlan.steps.find((s) => s.board === "dsp").reason, /129,380 \/ 196,608 B/);

    // Flashing plan: over-budget blocks DSP (dspBudgetExceeded) AND blocks companion MAIN (selectionBlocked) because mixed MAIN+DSP mods participate
    const overPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["scope", "dsp-idle", "cat-dvs-upload"],
      customPatches: [overCustom],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-05" } },
    });
    assert.equal(overPlan.dspBudgetExceeded, true);
    assert.deepEqual(overPlan.requiredBoards, []);
    assert.deepEqual(overPlan.blockedBoards, []);
    assert.deepEqual(overPlan.selectionBlockedBoards, ["main"]);
    assert.deepEqual(overPlan.unneededBlockedBoards, ["panel"]);
    const overDspStep = overPlan.steps.find((s) => s.board === "dsp");
    assert.equal(overDspStep.dspBudgetExceeded, true);
    assert.equal(overDspStep.required, false);
    assert.equal(overDspStep.action, "dsp-budget-exceeded");
    assert.equal(overDspStep.unneededBlocked, false);
    assert.match(overDspStep.reason, /by 68 bytes over the 196,608 B 3-sector NOR limit/);
    const overMainStep = overPlan.steps.find((s) => s.board === "main");
    assert.equal(overMainStep.selectionBlocked, true);
    assert.equal(overMainStep.dspBudgetSelectionBlocked, true);
    assert.equal(overMainStep.required, false);
    assert.equal(overMainStep.action, "dsp-budget-exceeded");
    assert.match(overMainStep.reason, /DSP-FFT Panadapter.*DVS over USB CAT.*196,608 B/i);

    // Unchecking scope brings the exact same stack back under 196,608 B!
    const recoveredPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["dsp-idle", "cat-dvs-upload"],
      customPatches: [overCustom],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-05" } },
    });
    assert.equal(recoveredPlan.dspBudgetExceeded, false);
    assert.equal(recoveredPlan.dspBudget.usedBytes, 192948);
    assert.equal(recoveredPlan.dspBudget.remainingBytes, 3660);
    assert.deepEqual(recoveredPlan.requiredBoards, ["main", "dsp"]);
    assert.deepEqual(recoveredPlan.selectionBlockedBoards, []);
    assert.match(recoveredPlan.steps.find((s) => s.board === "dsp").reason, /192,948 \/ 196,608 B/);

    // DSP-only overflow alongside a MAIN-only mod blocks both DSP and modified MAIN consistently
    // (because prepareFlashingImages cannot prepare an over-budget build recipe until a DSP mod is dropped)
    const hugeDspOnlyCustom = {
      name: "huge-dsp-only.patch.json",
      doc: {
        targets: {
          dsp: {
            format: "dat-l2",
            sections: [{ address: "0x11834000", hex: "aa".repeat(72120) }], // 8 + 72120 = 72128 B; + dsp-idle (296) -> 196,684 B
          },
        },
      },
    };
    const dspOnlyOverPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["bandupdown", "dsp-idle"],
      customPatches: [hugeDspOnlyCustom],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-05" } },
    });
    assert.equal(dspOnlyOverPlan.dspBudgetExceeded, true);
    assert.deepEqual(dspOnlyOverPlan.requiredBoards, []);
    assert.deepEqual(dspOnlyOverPlan.selectionBlockedBoards, ["main"]);
    assert.deepEqual(dspOnlyOverPlan.unneededBlockedBoards, ["panel"]);
    assert.equal(dspOnlyOverPlan.steps.find((s) => s.board === "dsp").dspBudgetExceeded, true);
    assert.equal(dspOnlyOverPlan.steps.find((s) => s.board === "main").selectionBlocked, true);
    assert.equal(dspOnlyOverPlan.steps.find((s) => s.board === "main").dspBudgetSelectionBlocked, true);
    assert.match(dspOnlyOverPlan.steps.find((s) => s.board === "main").reason, /cannot be prepared until a DSP mod is dropped/i);

    // Factory DSP V02-08 downgrade block takes precedence over DSP budget overflow
    const v0208OverPlan = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["scope", "dsp-idle", "cat-dvs-upload"],
      customPatches: [overCustom],
      radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
    });
    assert.equal(v0208OverPlan.dspBudgetExceeded, false);
    assert.equal(v0208OverPlan.steps.find((s) => s.board === "dsp").downgradeBlocked, true);
    assert.equal(v0208OverPlan.steps.find((s) => s.board === "dsp").dspBudgetExceeded, false);
    assert.equal(v0208OverPlan.steps.find((s) => s.board === "main").selectionBlocked, true);
    assert.equal(v0208OverPlan.steps.find((s) => s.board === "main").dspBudgetSelectionBlocked, false);

    // Button state, journey stages, backup exports, and bundle ZIP omit/block budget-blocked boards
    const dspBtnBlocked = resolveFlashButtonState({
      target: "dsp",
      hasPort: true,
      hasPreparedBoard: true,
      dryRun: false,
      verifiedPort: true,
      dspVersionInspected: true,
      liveConfirm: true,
      dspBudgetExceeded: true,
      downgradeReason: overDspStep.reason,
    });
    assert.equal(dspBtnBlocked.disabled, true);
    assert.match(dspBtnBlocked.label, /Blocked — DSP Exceeds 196,608 B \(DSP\)/);

    const mainBtnBlocked = resolveFlashButtonState({
      target: "main",
      hasPort: true,
      hasPreparedBoard: true,
      dryRun: true,
      selectionBlocked: true,
      dspBudgetSelectionBlocked: true,
      downgradeReason: overMainStep.reason,
    });
    assert.equal(mainBtnBlocked.disabled, true);
    assert.match(mainBtnBlocked.label, /Blocked — DSP Exceeds 196,608 B \(MAIN\)/);

    const overJourney = computeJourneyStages({
      plan: overPlan,
      stockLoaded: { main: true, panel: true, dsp: true },
      catVerified: true,
    });
    assert.equal(overJourney.stages.find((s) => s.id === "boards-none").badge, "Blocked");
    assert.equal(overJourney.stages.find((s) => s.id === "boards-none").hint, "DSP > 196,608 B");
    assert.match(overJourney.summary, /196,608 B/);

    const fakePrepared = {
      boards: {
        main: { bytes: new Uint8Array(16), sha256: "a".repeat(64), baseSha256: "b".repeat(64), modified: true },
        dsp: { bytes: new Uint8Array(16), sha256: "c".repeat(64), baseSha256: "d".repeat(64), modified: true },
      },
    };
    const overExports = resolveBackupExports({
      target: "dsp",
      prepared: fakePrepared,
      lastPlan: overPlan,
      framBusy: false,
      selectedBackup: null,
      buildCodeError: "",
    });
    assert.deepEqual(overExports.boardsReady, []);
    assert.equal(overExports.zipDisabled, true);
    assert.equal(overExports.manifestDisabled, true);

    const overBundle = buildFirmwareBundleFiles({
      code: "TESTCODE",
      date: "2026-12-23",
      modIds: ["scope", "dsp-idle", "cat-dvs-upload"],
      boards: fakePrepared.boards,
      flashingPlan: overPlan,
    });
    assert.equal(overBundle.entries.some((e) => e.name.startsWith("firmware/")), false);
    assert.equal(overBundle.manifest.flashingPlan.omittedBoards.some((b) => b.board === "dsp" && b.action === "dsp-budget-exceeded"), true);
    assert.equal(overBundle.manifest.flashingPlan.omittedBoards.some((b) => b.board === "main" && b.action === "dsp-budget-exceeded"), true);
  }

  // Newer MAIN (01-11 > 01-10) and newer PANEL (01-02 > 01-01) must likewise hard-block downgrades
  // even when mods targeting MAIN and PANEL are selected.
  const planNewerMainPanel = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["voltmeter", "bandupdown"],
    radioVersions: { ver: { main: "01-11", panel: "01-02", dsp: "02-05" } },
  });
  assert.deepEqual(planNewerMainPanel.requiredBoards, []);
  assert.deepEqual(planNewerMainPanel.blockedBoards, ["main", "panel"]);
  assert.deepEqual(planNewerMainPanel.unneededBlockedBoards, ["dsp"]);
  for (const board of ["main", "panel"]) {
    const step = planNewerMainPanel.steps.find((s) => s.board === board);
    assert.equal(step.action, "downgrade-blocked");
    assert.equal(step.downgradeBlocked, true);
    assert.equal(step.unneededBlocked, false);
    assert.equal(step.required, false);
  }
  assert.equal(planNewerMainPanel.steps.find((s) => s.board === "dsp").downgradeBlocked, false);
  assert.equal(planNewerMainPanel.steps.find((s) => s.board === "dsp").unneededBlocked, true);

  // Uninspected DSP without DSP mods is unneededBlocked and warns against newer factory DSP downgrades.
  for (const mode of ["stock", "patched"]) {
    const uninspectedPlan = computeFlashingPlan({ mode, selectedIds: mode === "patched" ? ["bandupdown"] : [] });
    const dspStep = uninspectedPlan.steps.find((s) => s.board === "dsp");
    assert.equal(dspStep.versionInspected, false);
    assert.equal(dspStep.downgradeBlocked, false);
    assert.equal(dspStep.unneededBlocked, true);
    assert.match(dspStep.reason, /V02-08/);
    if (mode === "stock") {
      assert.deepEqual(uninspectedPlan.requiredBoards, ["main", "panel"]);
      assert.deepEqual(uninspectedPlan.unneededBlockedBoards, ["dsp"]);
    }
  }

  // Reinspection with failed VERAH065H; (ver: null) on the same port must preserve known newer versions
  // so a transient read failure never clears a downgrade block on MAIN, PANEL, or DSP.
  {
    const initialNewer = {
      idReply: "ID0650;",
      ver: { main: "01-11", panel: "01-02", dsp: "02-08", raw: "VER MV01-11 DSP02-08 LCD01-02;" },
      vsReply: "",
    };
    const failedReinspect = { idReply: "ID0650;", verReply: "?;", ver: null, vsReply: "" };
    const merged = mergeRadioVersionsSnapshot(initialNewer, failedReinspect);
    assert.deepEqual(merged.ver, initialNewer.ver);
    const planAfterFailedReinspect = computeFlashingPlan({
      mode: "patched",
      selectedIds: ["voltmeter", "scope"],
      radioVersions: merged,
    });
    assert.deepEqual(planAfterFailedReinspect.blockedBoards, ["main", "panel", "dsp"]);
    assert.deepEqual(planAfterFailedReinspect.requiredBoards, []);
  }

  // Removing Voltmeter when radio previously ran Voltmeter schedules PANEL revert to stock
  const vmCode = encodeBuildCode({ date: "2026-12-11", modIds: ["voltmeter", "bandupdown"] }).code;
  const planRevertPanel = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: {
      ver,
      vsReply: `VS2026-12-11,a7f2,${vmCode},voltmeter,bandupdown;`,
    },
  });
  assert.deepEqual(planRevertPanel.requiredBoards, ["main", "panel"]);
  assert.equal(planRevertPanel.steps.find((s) => s.board === "panel").action, "revert-stock");

  // Stock Only on a stock up-to-date radio requires zero flashes and blocks all boards as unneeded,
  // while preserving explicit same-version stock-reinstall opt-in (since VER alone cannot prove stock bytes).
  const planAlreadyStock = computeFlashingPlan({
    mode: "stock",
    selectedIds: [],
    radioVersions: { ver },
  });
  assert.deepEqual(planAlreadyStock.requiredBoards, []);
  assert.deepEqual(planAlreadyStock.unneededBlockedBoards, ["main", "panel", "dsp"]);
  for (const step of planAlreadyStock.steps) {
    assert.equal(step.canForceStockReinstall, true);
  }

  // Previously installed custom patch must NOT mark PANEL/DSP as unmodified stock
  const customCode = encodeBuildCode({
    date: "2026-12-11",
    modIds: ["bandupdown"],
    custom: true,
  }).code;
  const customVs = `VS2026-12-11,a7f2,${customCode},bandupdown,custom;`;
  const planStockAfterCustom = computeFlashingPlan({
    mode: "stock",
    selectedIds: [],
    radioVersions: { ver, vsReply: customVs },
  });
  assert.deepEqual(planStockAfterCustom.requiredBoards, ["main", "panel", "dsp"]);
  assert.deepEqual(planStockAfterCustom.unneededBlockedBoards, []);
  assert.equal(planStockAfterCustom.steps.find((s) => s.board === "panel").action, "revert-stock");
  assert.equal(planStockAfterCustom.steps.find((s) => s.board === "dsp").action, "revert-stock");

  const planPatchedAfterCustom = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: { ver, vsReply: customVs },
  });
  assert.equal(planPatchedAfterCustom.steps.find((s) => s.board === "panel").action, "optional");
  assert.equal(planPatchedAfterCustom.steps.find((s) => s.board === "panel").unneededBlocked, true);
  assert.match(planPatchedAfterCustom.steps.find((s) => s.board === "panel").reason, /custom patch.*Restore Stock/i);

  // Transition guidance reminds operator to slide PGM switch back RIGHT after MAIN
  assert.match(dryRunContinuation("main"), /PGM still LEFT.*supply off and on again/);
  assert.match(dryRunContinuation("main", { sessionActive: true }), /connected and ready.*without power-cycling.*Disconnect/);
  assert.match(dryRunContinuation("main", { sessionActive: false, sessionReason: "expired" }), /timed out.*supply off and on again/);
  assert.match(dryRunContinuation("main", { sessionActive: false, sessionReason: "disconnect" }), /USB disconnected.*supply off and on again/);
  assert.match(dryRunContinuation("main", { sessionActive: false, sessionReason: "unexpected-input" }), /Unexpected serial input.*supply off and on again/);
  for (const board of ["panel", "dsp"]) assert.equal(dryRunContinuation(board), "");
  // A stock restore disappears from the remaining plan once its version
  // snapshot is refreshed, but still counts in this install's result.
  const install = {
    lastCompletedBoard: "main", lastCompletedKind: "flashed",
    prepared: { boards: { main: { sha256: "m" }, panel: { sha256: "p" }, dsp: { sha256: "d" } } },
    boardWriteStatus: {
      main: { status: "flashed", sha256: "m", required: true, readback: true },
      dsp: { status: "flashed", sha256: "d", required: false, readback: false },
    },
  };
  assert.match(flashResult(install, []).action, /All required boards flashed/);
  const oneOfTwo = flashResult(install, ["panel"]);
  assert.equal(oneOfTwo.next, "panel");
  assert.match(oneOfTwo.action, /PANEL still needs/);
  assert.match(oneOfTwo.transition, /PGM switch back RIGHT.*Select PANEL/);
  const mainThenDsp = flashResult({ ...install, boardWriteStatus: { main: install.boardWriteStatus.main } }, ["dsp"]);
  assert.equal(mainThenDsp.next, "dsp");
  assert.match(mainThenDsp.title, /1 of 2/);
  assert.match(oneOfTwo.title, /1 of 2/);
  assert.match(oneOfTwo.checks, /384 KiB/);
  assert.equal(flashResult(install, [], true), null);
  assert.equal(flashResult({ ...install, activeOp: {} }, []), null);
  assert.equal(flashResult({ ...install, lastCompletedKind: "dry-run" }, []), null);
  assert.equal(flashResult({ ...install, lastCompletedKind: "" }, []), null);
  assert.equal(flashResult({ ...install, prepared: null }, []), null);
  const dspResult = flashResult({ ...install, lastCompletedBoard: "dsp" }, []);
  assert.doesNotMatch(dspResult.title, /verified/);
  assert.match(dspResult.checks, /No readback/);
  install.boardWriteStatus.panel = { status: "flashed", sha256: "p", required: true, readback: false };
  install.lastCompletedBoard = "panel";
  const finalBoard = flashResult(install, []);
  assert.equal(finalBoard.allDone, true);
  assert.match(finalBoard.title, /PANEL programmed · checksum matched.*2 of 2/);
  assert.match(finalBoard.checks, /No byte readback/);
  install.boardWriteStatus.panel.readback = true;
  assert.match(flashResult(install, []).checks, /Map and checksum.*393,216/);
  install.boardWriteStatus.panel.readback = false;
  const onlyPanel = flashResult({ ...install, boardWriteStatus: { panel: install.boardWriteStatus.panel } }, pairedPlan.requiredBoards);
  assert.equal(onlyPanel.allDone, false);
  assert.equal(onlyPanel.next, undefined);
  assert.match(onlyPanel.title, /1 of 2/);
  assert.match(onlyPanel.action, /MAIN wasn’t verified.*leave MAIN installed/);
  assert.doesNotMatch(onlyPanel.action, /All required|Select MAIN|needs to be flashed/);
  assert.equal(onlyPanel.next, undefined);
  assert.equal(onlyPanel.exit, "");
  assert.equal(finalBoard.next, undefined);
  assert.match(finalBoard.exit, /18-01/);
  install.prepared.boards.panel.sha256 = "new-image";
  assert.equal(flashResult(install, []), null);

  for (const dryRun of [true, false]) {
    for (const verified of [true, false]) {
      const setup = setupCatState({ dryRun, verified });
      assert.equal(setup.showStatus, true);
      assert.equal(setup.showGuide, dryRun || verified);
      assert.equal(setup.showPrerequisite, !dryRun && !verified);
      assert.match(setup.message, verified ? /CAT verified/ : /Connect & Verify.*normal mode/);
      const blocked = setupCatState({ dryRun, verified, blocked: true });
      assert.ok(!blocked.showGuide && !blocked.showStatus && !blocked.showPrerequisite);
    }
  }
  assert.equal(setupCatState({ dryRun: false, verified: false, returning: true }).showGuide, true);
  const skippedSetup = setupCatState({ dryRun: false, verified: false, skipCat: true });
  assert.ok(skippedSetup.showGuide && skippedSetup.showPrerequisite);
  assert.match(skippedSetup.message, /CAT not verified.*this attempt/);
  assert.ok(!setupCatState({ dryRun: false, skipCat: true, blocked: true }).showGuide);
  const mainSetup = boardSetup("main");
  assert.equal(mainSetup.pgm, "left");
  assert.match(mainSetup.steps[0], /off.*unplug DC.*except the Enhanced USB/);
  assert.match(mainSetup.check, /disconnecting USB clears the CAT check/i);
  assert.match(mainSetup.steps[3], /Do not press.*PWR/);
  const panelSetup = boardSetup("panel");
  assert.equal(panelSetup.pgm, "right");
  assert.deepEqual(panelSetup.keys, ["BAND", "FAST", "PWR/LOCK"]);
  assert.match(panelSetup.steps[3], /blank.*orange/);
  assert.deepEqual(boardSetup("dsp").keys, ["F", "C", "PWR/LOCK"]);
  assert.match(boardSetup("dsp").steps[3], /DSP WRITE MODE/);
  assert.equal(boardSetup("main", { returnFromMain: true }).pgm, "right");
  assert.ok(resolveFlashButtonState({ hasPort: true, returningToNormal: true }).disabled);
  for (const board of ["main", "panel", "dsp"]) {
    assert.equal(boardSetup(board, { activeOp: {} }), null);
    assert.equal(boardSetup(board, { uncertain: {}, returnFromMain: true }), null);
  }
  for (const board of ["panel", "dsp"]) {
    const nonDry = setupCatState({ dryRun: true, verified: false, target: board });
    assert.equal(nonDry.showGuide, false);
    assert.equal(nonDry.showPrerequisite, true);
    assert.equal(nonDry.allowSkipCat, board !== "dsp");
    assert.doesNotMatch(nonDry.message, /Dry Run/);
  }
  // DSP outside Lab Mode forbids Skip CAT; Lab Mode restores Skip CAT for recovery.
  {
    const dspNoLab = setupCatState({ dryRun: false, verified: false, skipCat: true, target: "dsp", labMode: false });
    assert.equal(dspNoLab.allowSkipCat, false);
    assert.equal(dspNoLab.showGuide, false);
    assert.match(dspNoLab.message, /CAT verification required/);
    const dspLab = setupCatState({ dryRun: false, verified: false, skipCat: true, target: "dsp", labMode: true });
    assert.equal(dspLab.allowSkipCat, true);
    assert.equal(dspLab.showGuide, true);
  }
  assert.match(describeBoardTransition("main", "panel", false), /PGM switch back RIGHT.*Select PANEL/i);
  assert.equal(dryRunContinuation("panel"), "");
  const panelDone = describeBoardTransition("panel", "main", false);
  assert.match(panelDone, /MAIN wasn’t verified/);
  assert.doesNotMatch(panelDone, /Select MAIN|plan complete/i);
  assert.match(describeBoardTransition("panel", null, true), /Check versions in Menu/);
  assert.match(describeBoardTransition("main", null, true), /PGM switch back RIGHT/i);

  // Ordered physical transition steps and end-to-end journey roadmap
  const mainToPanelSteps = describeTransitionSteps("main", "panel", false);
  assert.equal(mainToPanelSteps.length, 3);
  assert.match(mainToPanelSteps[1], /PGM switch back RIGHT/i);
  assert.match(mainToPanelSteps[2], /BAND \+ FAST \+ PWR/);
  assert.deepEqual(describeTransitionSteps("panel", "main", false), []);
  const allDoneSteps = describeTransitionSteps("panel", null, true, "0CC-000QW3");
  assert.equal(allDoneSteps.length, 4);
  assert.match(allDoneSteps[3], /Menu 18-01 MAIN.*0CC-000QW3/);
  const panelOnlyDoneSteps = describeTransitionSteps("panel", null, true, "");
  assert.match(panelOnlyDoneSteps[3], /Menu 18-01 through 18-03/);
  assert.doesNotMatch(panelOnlyDoneSteps[3], /build code/);

  // Completed stock restore drops out of plan.requiredBoards, but journey stays complete
  const journeyStockRestoreDone = computeJourneyStages({
    plan: { requiredBoards: [] },
    stockLoaded: { main: true, panel: true },
    catVerified: true,
    boardWriteStatus: {
      main: { status: "flashed", required: true, sha256: "aaaa" },
      panel: { status: "flashed", required: true, sha256: "bbbb" },
    },
    prepared: { boards: { main: { sha256: "aaaa" }, panel: { sha256: "bbbb" } } },
    activeTarget: "panel",
  });
  assert.equal(journeyStockRestoreDone.allBoardsFlashed, true);
  assert.equal(journeyStockRestoreDone.stages.find(s => s.id === "board-main").status, "done");
  assert.equal(journeyStockRestoreDone.stages.find(s => s.id === "board-panel").status, "done");
  assert.equal(journeyStockRestoreDone.stages.find(s => s.id === "verify").status, "current");
  assert.match(journeyStockRestoreDone.summary, /All required boards flashed/);

  const journeyEmpty = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: false, panel: false },
  });
  assert.equal(journeyEmpty.stages.length, 5);
  assert.equal(journeyEmpty.stages[0].status, "current");
  assert.equal(journeyEmpty.allStockLoaded, false);
  assert.match(journeyEmpty.summary, /Step 1: Load/);

  const journeyAfterMain = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: true, panel: true },
    catVerified: true,
    hasBackup: true,
    boardWriteStatus: { main: { status: "flashed", sha256: "aaaa" }, panel: null },
    prepared: { boards: { main: { sha256: "aaaa" }, panel: { sha256: "bbbb" } } },
    activeTarget: "panel",
  });
  assert.equal(journeyAfterMain.stages.find(s => s.id === "board-main").status, "done");
  assert.equal(journeyAfterMain.stages.find(s => s.id === "board-panel").status, "current");
  assert.equal(journeyAfterMain.allBoardsFlashed, false);
  assert.match(journeyAfterMain.summary, /Ready to flash PANEL \(board 2 of 2\)/);

  const journeyAllDone = computeJourneyStages({
    plan: { requiredBoards: ["main", "panel"] },
    stockLoaded: { main: true, panel: true },
    catVerified: true,
    boardWriteStatus: {
      main: { status: "flashed", sha256: "aaaa" },
      panel: { status: "flashed", sha256: "bbbb" },
    },
    prepared: { boards: { main: { sha256: "aaaa" }, panel: { sha256: "bbbb" } } },
    activeTarget: "panel",
  });
  assert.equal(journeyAllDone.allBoardsFlashed, true);
  assert.equal(journeyAllDone.stages.find(s => s.id === "verify").status, "current");
  assert.match(journeyAllDone.summary, /All required boards flashed/);

  // Per-board completion status stays bound to the exact transferred image SHA-256
  assert.equal(resolveBoardRunStatus({ status: "flashed", sha256: "aaaa" }, "aaaa"), "flashed");
  assert.equal(resolveBoardRunStatus({ status: "flashed", sha256: "aaaa" }, "bbbb"), "");
  assert.equal(resolveBoardRunStatus({ status: "dry-run", sha256: "" }, ""), "dry-run");
  assert.equal(resolveBoardRunStatus({ status: "flashed", sha256: "" }, ""), "");

  // Per-board invalidation preserves pending reverts/updates on untouched boards
  // while marking the written board so it is never falsely skipped later.
  const afterMainWrite = invalidateRadioVersionsForBoard(
    {
      ver: { main: "01-10", panel: "01-01", dsp: "02-04" },
      vsReply: `VS2026-12-11,a7f2,${vmCode},voltmeter,bandupdown;`,
    },
    "main"
  );
  const planAfterMain = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: afterMainWrite,
  });
  assert.deepEqual(planAfterMain.requiredBoards, ["main", "panel", "dsp"]);
  assert.equal(planAfterMain.steps.find((s) => s.board === "panel").action, "revert-stock");
  assert.equal(planAfterMain.steps.find((s) => s.board === "dsp").action, "update-stock");

  const afterStockVmPanelWrite = invalidateRadioVersionsForBoard(
    invalidateRadioVersionsForBoard({ ver }, "main"),
    "panel"
  );
  const planAfterVmRemoved = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: afterStockVmPanelWrite,
  });
  assert.deepEqual(planAfterVmRemoved.requiredBoards, ["main", "panel"]);
  assert.equal(planAfterVmRemoved.steps.find((s) => s.board === "panel").action, "revert-stock");

  // Uninspected Stock Only restore keeps PANEL required after writing MAIN
  const afterUninspectedMain = invalidateRadioVersionsForBoard(null, "main");
  const planStockUninspected = computeFlashingPlan({
    mode: "stock",
    selectedIds: [],
    radioVersions: afterUninspectedMain,
  });
  assert.deepEqual(planStockUninspected.requiredBoards, ["main", "panel"]);
  assert.equal(planStockUninspected.steps.find((s) => s.board === "panel").action, "restore-stock");

  // Re-inspecting CAT after flashing MAIN (without yet reverting PANEL) preserves PANEL's revert
  const bandCode = encodeBuildCode({ date: "2026-12-11", modIds: ["bandupdown"] }).code;
  const afterMainReinspect = mergeRadioVersionsSnapshot(afterMainWrite, {
    ver: { main: "01-10", panel: "01-01", dsp: "02-05" },
    vsReply: `VS2026-12-11,a7f2,${bandCode},bandupdown;`,
  });
  const planAfterReinspect = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: afterMainReinspect,
  });
  assert.deepEqual(planAfterReinspect.requiredBoards, ["main", "panel"]);
  assert.equal(planAfterReinspect.steps.find((s) => s.board === "panel").action, "revert-stock");

  // Flashing stock PANEL clears PANEL's pending revert
  const afterPanelStock = recordBoardWriteSuccess(afterMainReinspect, "panel", { modified: false });
  const planAfterPanelStock = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: afterPanelStock,
  });
  assert.deepEqual(planAfterPanelStock.requiredBoards, ["main"]);

  assert.deepEqual(decodeBuildCode("0CC-00001K").modIds, ["voltmeter", "bandupdown", "modekeys", "ifshift_preserve"]);
  assert.deepEqual(decodeBuildCode("0CC-00001H").modIds, francoProven.patchIds);
  assert.throws(() => encodeBuildCode({ date: "2026-12-12", modIds: francoProven.patchIds }), /is retired/);
  assert.deepEqual(decodeBuildCode("0CC-000QW3").modIds, [
    "voltmeter", "bandupdown", "key-bus", "menu-favorites", "shift-multi",
    "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default",
  ]);

  // Strict target validation rejects unknown boards and malformed formats
  assert.throws(
    () => validatePatchStackMetadata([{ id: "bad-board", targets: { bogus: { regions: [] } } }]),
    /unsupported target board/i
  );
  assert.throws(
    () => validatePatchStackMetadata([{ id: "bad-fmt", targets: { main: { format: "srec", regions: [] } } }]),
    /unsupported target format/i
  );
}

async function testBuildVersionDynamicEmbedding() {
  // 1. Long v1-representable stack truncates VS; cleanly within 127 B and round-trips losslessly via parseVsReply
  const recPreset = DISTRIBUTION_PRESETS.find((p) => p.id === "recommended");
  assert.throws(
    () => encodeBuildCode({ date: "2026-12-11", modIds: recPreset.patchIds }),
    /Clarifier XIT Toggle/
  );
  const v1LongIds = recPreset.patchIds.filter((id) => PATCH_CATALOG.find((p) => p.id === id).bitIndex <= V1_MAX_BIT_INDEX);
  const recEnc = encodeBuildCode({
    date: "2026-12-11",
    modIds: v1LongIds,
    commit: "a7f2b3c",
  });
  const truncVs = formatVsReply({
    date: "2026-12-11",
    commit: "a7f2b3c",
    code: recEnc.code,
    modIds: v1LongIds,
    custom: false,
    maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
  });
  assert.ok(truncVs.length <= 127, `VS reply exceeded 127 B: ${truncVs.length}`);
  assert.ok(truncVs.endsWith(",...;"));
  const parsedRec = parseVsReply(truncVs);
  assert.equal(parsedRec.supported, true);
  assert.equal(parsedRec.date, "2026-12-11");
  assert.equal(parsedRec.code, recEnc.code);
  assert.deepEqual(parsedRec.modIds.slice().sort(), v1LongIds.slice().sort());
  assert.equal(parsedRec.custom, false);

  // Truncated custom stack preserves custom=true
  const customEnc = encodeBuildCode({
    date: "2026-12-11",
    modIds: v1LongIds,
    custom: true,
  });
  const truncCustomVs = formatVsReply({
    date: "2026-12-11",
    commit: "1234567",
    code: customEnc.code,
    modIds: v1LongIds,
    custom: true,
    maxLen: 127,
  });
  assert.ok(truncCustomVs.length <= 127);
  assert.ok(truncCustomVs.endsWith(",...,custom;"));
  const parsedCustom = parseVsReply(truncCustomVs);
  assert.equal(parsedCustom.custom, true);
  assert.deepEqual(parsedCustom.modIds.slice().sort(), v1LongIds.slice().sort());

  // Only stand in for the unavailable stock input. The template, populated
  // outputs and bundle entries all go through real SHA-256.
  const syntheticMain = new Uint8Array(FLASH_SIZE).fill(0xff);
  const syntheticPanel = new Uint8Array(FLASH_SIZE).fill(0xff);
  const digest = crypto.subtle.digest;
  crypto.subtle.digest = function (algorithm, bytes) {
    if (bytes === syntheticMain) return Buffer.from(STOCK_FINGERPRINTS.main.sha256, "hex");
    if (bytes === syntheticPanel) return Buffer.from(STOCK_FINGERPRINTS.panel.sha256, "hex");
    return digest.call(this, algorithm, bytes);
  };
  try {
    await testPreparedBuildIdentity(syntheticMain, syntheticPanel);
  } finally {
    crypto.subtle.digest = digest;
  }
}

async function testPreparedBuildIdentity(syntheticMain, syntheticPanel) {
  const stockPanel = syntheticPanel.slice();
  const templateBytes = fs.readFileSync(path.join(__dirname, "patches/build-version.patch.json"));
  const relayBytes = fs.readFileSync(path.join(__dirname, "patches/panel-relay.patch.json"));
  for (const [id, bytes] of [["build-version", templateBytes], ["panel-relay", relayBytes]]) {
    assert.equal(automaticMainPatchUrl(id), `./patches/${id}.patch.json?sha256=${await sha256Hex(bytes)}`);
  }
  const relay = JSON.parse(relayBytes);
  assert.equal(relay.id, "panel-relay");
  assert.equal(relay.version, "0.1.0");
  assert.equal(await sha256Hex(relayBytes), "b9612d3b629cb39d1bbbfa50f563351b2be7550e0ea6e61774e485d2a3885ea8");
  assert.deepEqual(Object.keys(relay.targets), ["main"]);
  assert.equal(relay.targets.main.base_sha256, STOCK_FINGERPRINTS.main.sha256);
  assert.deepEqual(relay.targets.main.regions.map(r => [Number(r.offset), r.hex.length / 2]), [[0x26330, 4], [0x48000, 258]]);
  assert.ok(!PATCH_CATALOG.some(p => p.id === relay.id));
  assert.ok(parseFlashPageQuery("?mods=panel-relay").queryError);
  assert.ok(!DISTRIBUTION_PRESETS.some(p => p.patchIds.includes(relay.id)));
  const stockDsp = new Uint8Array([1, 2, 3]);
  const stock = { stockMain: syntheticMain, stockPanel, stockDsp };
  const date = "2090-02-28"; // The actual build date is not in the v2 word.
  const distributionSnapshot = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
  const encode = ({ modIds = [], ...fields }) => encodeFirmwareBuildCode({ date, modIds, distributionSnapshot, ...fields });
  const readVs = reply => parseVsReply(reply, { lookupDistribution: lookupFirmwareDistribution });
  const dec = new TextDecoder();
  for (const [tools, providers] of providerCases) {
    if (!tools.length) continue; // Internal Key Bus alone is not an encodable recipe.
    const { selectedIds } = parseFlashPageQuery(`?${catalogSelectionQuery(tools)}`);
    const modIds = canonicalOrderPatchIds(selectedIds, { includeNonSimulatable: true });
    const docs = modIds.map(id => JSON.parse(fs.readFileSync(path.join(__dirname, "patches", id + ".patch.json"))));
    const sweep = tools.includes("swr-sweep");
    const eco = tools.includes("eco-dim");
    const patchesPanel = sweep || eco;
    const day = tools.some(id => id.endsWith("-hold")) ? "2026-12-16" : sweep ? "2026-12-15" : date;
    const buildVersion = { ...encode({ date: day, modIds }), templateBytes };
    const inputs = patchesPanel ? { ...stock, stockPanel: syntheticPanel } : stock;
    const prepared = await prepareFlashingImages(inputs, docs, { distributionSnapshot, buildVersion, relayBytes });
    const { main, panel, dsp } = prepared.boards;
    const mainProviders = providers.filter(id => id !== "swr-replay");
    if (sweep) {
      for (const input of [null, prepared]) {
        const plan = computeFlashingPlan({ selectedIds: modIds, prepared: input });
        assert.deepEqual(plan.requiredBoards, ["main", "panel"]);
        assert.match(plan.steps.find(s => s.board === "panel").reason, /SWR Sweep/);
      }
      await assert.rejects(prepareFlashingImages({ stockMain: syntheticMain }, docs, { distributionSnapshot, buildVersion, relayBytes }), /PANEL stock/);
    }
    if (eco) {
      const plan = computeFlashingPlan({ selectedIds: modIds, prepared });
      assert.deepEqual(plan.requiredBoards, ["main", "panel"]);
      assert.match(plan.steps.find(s => s.board === "panel").reason, /Eco Backlight Dim/);
    }
    const { decoded } = readVs(main.embeddedBuildVersion.vsReply);
    const { patches } = distributionSnapshot.firmware;
    assert.deepEqual(main.appliedPatches, decoded.patchIds.filter(id => patches[id].targets.includes("main")));
    assert.deepEqual(new Set(main.appliedPatches), new Set([...mainProviders, ...modIds, "build-version", "panel-relay"]));
    if (mainProviders.includes("display-bus")) {
      const display = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/display-bus.patch.json")));
      for (const { offset, hex } of display.targets.main.regions) {
        const start = Number(offset);
        const bytes = main.bytes.subarray(start, start + hex.length / 2);
        assert.equal(Buffer.from(bytes).toString("hex"), hex, `Display Bus in MAIN at ${offset}`);
      }
    }
    assert.deepEqual(readVs(main.embeddedBuildVersion.vsReply).modIds, modIds);
    const expectedPanelPatches = [...(sweep ? ["swr-replay"] : []), ...(eco ? ["eco-dim"] : [])];
    assert.deepEqual(panel.appliedPatches, expectedPanelPatches);
    assert.equal(panel.modified, patchesPanel);
    if (!patchesPanel) assert.deepEqual(panel.bytes, stockPanel);
    assert.equal(dsp.modified, false);
    assert.deepEqual(dsp.bytes, stockDsp);
  }
  // Neither hold requires Key Bus, a PANEL update or another selected mod.
  for (const code of ["0CG-010000", "0CG-020000", "0CG-030000"]) {
    const { modIds, date } = decodeBuildCode(code);
    const docs = modIds.map(id => JSON.parse(fs.readFileSync(path.join(__dirname, "patches", id + ".patch.json"))));
    const buildVersion = { ...encode({ date, modIds }), templateBytes };
    const prepared = await prepareFlashingImages(stock, docs, { distributionSnapshot, buildVersion, relayBytes });
    const report = readVs(prepared.boards.main.embeddedBuildVersion.vsReply);
    assert.equal(report.code, buildVersion.code);
    assert.equal(report.decoded.version, 2);
    assert.deepEqual(report.modIds, modIds);
    assert.deepEqual(computeFlashingPlan({ selectedIds: modIds, prepared }).requiredBoards, ["main"]);
    assert.deepEqual(prepared.boards.panel.bytes, stockPanel);
    assert.deepEqual(prepared.boards.dsp.bytes, stockDsp);
  }
  for (const suffix of ["", "&embed=0", "&embed=false"]) {
    const selection = parseFlashPageQuery("?code=0CC-000QW3&target=panel" + suffix);
    const modIds = canonicalOrderPatchIds(selection.selectedIds, { includeNonSimulatable: true });
    const info = encode({ date, modIds });
    const patches = modIds.map((id, i) => ({
      id, targets: { main: { regions: [{ offset: 0x1000 + i, hex: "10" }] } },
    }));
    patches[0].targets.panel = { regions: [{ offset: 42, hex: "11" }] };
    const prepared = await prepareFlashingImages(stock, patches, {
      distributionSnapshot, buildVersion: { ...info, templateBytes }, relayBytes,
    });
    const { main, panel, dsp } = prepared.boards;
    assert.match(info.code, /^[0-9A-HJKMNP-TV-Z]{10}$/);
    assert.equal(encode({ date: "2026-12-12", modIds }).code, info.code);
    assert.deepEqual(main.appliedPatches, [...modIds, "build-version", "panel-relay"]);
    assert.equal(main.panelRelay.patchSha256, await sha256Hex(relayBytes));
    assert.equal(main.panelRelay.version, "0.1.0");
    assert.equal(main.panelRelay.status, "cpu");
    assert.match(main.panelRelay.source, /6181e39bb35fe8e1921e1c1263e499fb6c731498\/patches\/panel-relay$/);
    assert.equal(main.embeddedBuildVersion.templateSha256, await sha256Hex(templateBytes));
    assert.equal(main.embeddedBuildVersion.templateVersion, "1.0.0");
    assert.equal(dec.decode(main.bytes.slice(0x43000, 0x4300a)), info.code);
    assert.equal(dec.decode(main.bytes.slice(0x4300c, 0x43020)), `MAIN:${info.code}     `);
    const reply = main.embeddedBuildVersion.vsReply;
    assert.equal(dec.decode(main.bytes.slice(0x43020, 0x430a0)), reply.padEnd(128, "\0"));
    assert.ok(reply.endsWith(",...;"));
    assert.deepEqual(readVs(reply).modIds, modIds);
    assert.equal(readVs(reply).date, date);
    assert.equal(readVs(reply).code, info.code);
    assert.equal(main.sha256, await sha256Hex(main.bytes));
    // Removing just the relay must match a low-level build with the same v2 identity.
    const control = main.bytes.slice();
    for (const region of relay.targets.main.regions) {
      const offset = Number(region.offset);
      const bytes = Buffer.from(region.hex, "hex");
      assert.ok(bytes.equals(main.bytes.slice(offset, offset + bytes.length)));
      control.fill(0xff, offset, offset + bytes.length);
    }
    const before = await applyPatchJsonStack(syntheticMain, stockPanel, [...patches, JSON.parse(templateBytes)]);
    spliceBuildVersionSlots(before.mainBytes, info);
    assert.deepEqual(control, before.mainBytes);
    // Revert the slot text too to compare with the frozen v1 fixture.
    const legacy = encodeBuildCode({ date: "2026-12-12", modIds });
    spliceBuildVersionSlots(control, legacy);
    assert.equal(await sha256Hex(control), "99ebcf8d7a086cca63c9470e9a97ecfbcd0b2ef7f9f5d7a0735f27f40a6650f6");
    const expectedPanel = stockPanel.slice();
    expectedPanel[42] = 0x11;
    assert.deepEqual(panel.bytes, expectedPanel);
    assert.deepEqual(dsp.bytes, stockDsp);
    const plan = computeFlashingPlan({ ...selection, prepared });
    assert.deepEqual(plan.requiredBoards, ["main", "panel"]);
    assert.equal(plan.steps[0].patchCount, modIds.length);
    assert.equal(formatExpectedDigest("main", main.sha256), "main:" + main.sha256);
    const { entries, manifest } = buildFirmwareBundleFiles({ ...info, boards: prepared.boards, flashingPlan: plan });
    const zip = await extractZipEntries(createZipArchive(entries));
    const record = manifest.boards.main;
    assert.deepEqual(zip.get(record.file), main.bytes);
    assert.equal(record.resultSha256, main.sha256);
    assert.deepEqual(record.embeddedBuildVersion, main.embeddedBuildVersion);
    assert.deepEqual(record.panelRelay, main.panelRelay);
    assert.deepEqual(zip.get(manifest.boards.panel.file), panel.bytes);
    assert.equal(manifest.boards.dsp, undefined, "unneeded DSP board must be omitted from offline ZIP bundle");
    assert.ok(![...zip.keys()].some((k) => k.includes("-dsp-")), "ZIP must not include unneeded DSP binary");
    assert.ok(manifest.flashingPlan.omittedBoards.some((b) => b.board === "dsp"), "manifest records omitted DSP board");
    assert.deepEqual(manifest.flashingPlan.requiredBoards, ["main", "panel"]);
    // Downgrade-blocked DSP must also be omitted from offline ZIP even if DSP was otherwise targeted.
    {
      const stockPrepared = {
        boards: {
          main: { ...main, modified: false, appliedPatches: [] },
          panel: { ...panel, modified: false, appliedPatches: [] },
          dsp: { ...dsp, modified: false, appliedPatches: [] },
        },
      };
      const blockedPlan = computeFlashingPlan({
        mode: "stock",
        prepared: stockPrepared,
        radioVersions: { ver: { main: "01-09", panel: "01-01", dsp: "02-08" } },
      });
      const blockedBundle = buildFirmwareBundleFiles({ ...info, boards: stockPrepared.boards, flashingPlan: blockedPlan });
      const blockedZip = await extractZipEntries(createZipArchive(blockedBundle.entries));
      assert.equal(blockedBundle.manifest.boards.dsp, undefined);
      assert.equal(blockedBundle.manifest.boards.panel, undefined);
      assert.ok(blockedZip.has(blockedBundle.manifest.boards.main.file));
      assert.ok(![...blockedZip.keys()].some((k) => k.includes("-dsp-")));
      assert.ok(blockedBundle.manifest.flashingPlan.omittedBoards.some((b) => b.board === "dsp" && b.action === "downgrade-blocked"));
      const readmeText = blockedBundle.entries.find((e) => e.name === "README.txt").data;
      assert.match(readmeText, /DSP omitted from archive \(downgrade-blocked\)/);
      // Companion modified boards are also omitted when a selected mod touches a downgrade-blocked board.
      const incompatPrepared = {
        boards: {
          main: { ...main, modified: true, appliedPatches: ["scope"] },
          panel: { ...panel, modified: false, appliedPatches: [] },
          dsp: { ...dsp, modified: true, appliedPatches: ["scope"] },
        },
      };
      const incompatPlan = computeFlashingPlan({
        mode: "patched",
        selectedIds: ["scope"],
        prepared: incompatPrepared,
        radioVersions: { ver: { main: "01-10", panel: "01-01", dsp: "02-08" } },
      });
      const incompatBundle = buildFirmwareBundleFiles({ ...info, boards: incompatPrepared.boards, flashingPlan: incompatPlan });
      assert.deepEqual(Object.keys(incompatBundle.manifest.boards), []);
      assert.ok(incompatBundle.manifest.flashingPlan.omittedBoards.some((b) => b.board === "main" && b.action === "incompatible-selection"));
      assert.ok(incompatBundle.manifest.flashingPlan.omittedBoards.some((b) => b.board === "dsp" && b.action === "downgrade-blocked"));
    }
    const completed = { ...selection, prepared, lastCompletedBoard: "main", lastCompletedKind: "flashed",
      boardWriteStatus: { main: { status: "flashed", sha256: main.sha256, required: true, readback: true } } };
    assert.equal(flashResult(completed, plan.requiredBoards).next, "panel");
    assert.deepEqual(manifest.mods.map(m => m.id), modIds);
    assert.equal(manifest.flashingPlan.steps[0].action, "patch");
    assert.equal(manifest.buildCode, info.code);
    assert.deepEqual(manifest.distribution, FIRMWARE_DISTRIBUTION);
    const localReport = manifestReport(JSON.parse(entries.find(entry => entry.name === "manifest.json").data));
    assert.equal(localReport.date, date);
    assert.deepEqual(localReport.decoded.modIds, modIds);
    assert.equal(localReport.decoded.revision, FIRMWARE_DISTRIBUTION.revision);
  }

  const custom = { id: "local", targets: { Main: { regions: [{ offset: 10, hex: "01" }] } } };
  const buildVersion = { ...encode({ date, custom: true }), templateBytes };
  const stale = { ...buildVersion };
  const transient = new Uint8Array(relayBytes);
  const pending = prepareFlashingImages(stock, [custom], { distributionSnapshot, buildVersion: stale, relayBytes: transient });
  stale.code = "";
  transient.fill(0);
  const patched = await pending;
  assert.equal(patched.boards.main.bytes[10], 1);
  assert.equal(patched.boards.main.panelRelay.version, "0.1.0");
  const options = { distributionSnapshot, buildVersion, relayBytes };
  for (const bad of [undefined, null, relay, templateBytes, relayBytes.subarray(1)]) {
    await assert.rejects(prepareFlashingImages(stock, [custom], { distributionSnapshot, buildVersion, relayBytes: bad }), /verified panel-relay/);
  }
  for (const spoof of [relay, { ...custom, id: " Panel_Relay " }, { ...custom, name: "PANEL-RELAY" }]) {
    await assert.rejects(prepareFlashingImages(stock, [spoof], options), /reserved/);
  }
  await assert.rejects(prepareFlashingImages(stock, [{ ...relay, id: "renamed" }], options), /collision/);
  await assert.rejects(prepareFlashingImages(stock, [{ ...custom, conflicts: ["panel-relay"] }], options), /conflict/);
  const customVs = patched.boards.main.embeddedBuildVersion.vsReply;
  assert.equal(customVs, `VS${date},0000000,${buildVersion.code},custom;`);
  const customReport = readVs(customVs);
  assert.equal(customReport.decoded.revision, distributionSnapshot.revision);
  assert.equal(customReport.custom, true);
  assert.deepEqual(customReport.modIds, []);
  // A syntactically valid MAIN template with the VS hook missing is unsafe.
  const broken = JSON.parse(templateBytes);
  broken.targets.main.regions.shift();
  const damaged = new TextEncoder().encode(JSON.stringify(broken));
  for (const snapshot of [undefined, lookupFirmwareDistribution(1)]) {
    await assert.rejects(prepareFlashingImages(stock, [custom], { ...options, distributionSnapshot: snapshot }), /firmware distribution/);
  }
  for (const invalid of [null, { templateBytes: null }, { templateBytes: damaged },
    { code: "" }, { code: "0CC-000000" }, { extendedCode: "wrong" }, { date: "" }, { custom: false },
    { distribution: { ...FIRMWARE_DISTRIBUTION, snapshotSha256: "f".repeat(64) } }]) {
    await assert.rejects(prepareFlashingImages(stock, [custom], {
      distributionSnapshot, buildVersion: invalid && { ...buildVersion, ...invalid },
    }), /build code|build-version/);
  }
  await assert.rejects(prepareFlashingImages(stock, [custom]), /build code/);
  await assert.rejects(prepareFlashingImages(stock, [custom], { distributionSnapshot, buildVersion: { ...buildVersion,
    templateBytes: undefined, patchDoc: custom } }), /template/);
  for (const spoof of [{ id: "build-version" }, { id: " Build_Version " }, { name: "BUILD-VERSION" }]) {
    await assert.rejects(prepareFlashingImages(stock, [{ ...custom, ...spoof }], { buildVersion }), /reserved/);
  }
  await assert.rejects(prepareFlashingImages(stock, [custom, JSON.parse(templateBytes)], { buildVersion }), /reserved/);
  await assert.rejects(prepareFlashingImages(stock, [{ ...custom, conflicts: ["build-version"] }], options), /conflict/);
  for (const offset of [0x19570, 0x43000, 0x43011, 0x43020, 0x430a0, 0x26330, 0x26333, 0x48000, 0x48101]) {
    const collision = { targets: { MAIN: { regions: [{ offset, hex: "00" }] } } };
    await assert.rejects(prepareFlashingImages(stock, [collision], options), /collision/);
  }

  // Use an ordinary (unmocked) input for stock and non-MAIN operations.
  const unchanged = { ...stock, stockMain: syntheticMain.slice() };
  await assert.rejects(prepareFlashingImages(unchanged, [custom], options), /base_sha256 mismatch/);
  // Even a stale identity request cannot mark stock or add MAIN to another board's plan.
  const restore = await prepareFlashingImages(unchanged, [], options);
  for (const b of Object.values(restore.boards)) {
    assert.equal(b.sha256, b.baseSha256);
    assert.equal(b.modified, false);
  }
  assert.equal(restore.boards.main.embeddedBuildVersion, null);
  assert.equal(restore.boards.main.panelRelay, null);
  for (const board of ["panel", "dsp"]) {
    const doc = { targets: { [board]: { regions: [{ offset: 1, hex: "42" }] } } };
    if (board === "panel") doc.targets.main = { regions: [] };
    const selection = { customPatches: [{ doc }], embedBuildVersion: true };
    assert.deepEqual(computeFlashingPlan(selection).requiredBoards, [board]);
    const prepared = await prepareFlashingImages(unchanged, [doc], options);
    assert.deepEqual(computeFlashingPlan({ ...selection, prepared }).requiredBoards, [board]);
    assert.deepEqual(prepared.boards.main.bytes, syntheticMain);
    assert.equal(prepared.boards.main.embeddedBuildVersion, null);
    assert.equal(prepared.boards.main.panelRelay, null);
    const single = await prepareFlashingImages({ stockPanel, stockDsp }, [doc]);
    assert.equal(single.boards.main, null);
    assert.equal(single.boards[board].modified, true);
  }

  const wide = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/data-wide-default.patch.json")));
  const mixed = encode({ date, modIds: [wide.id], custom: true, commit: "a7f2" });
  const result = await prepareFlashingImages(stock, [wide, custom], {
    distributionSnapshot, buildVersion: { ...mixed, commit: "a7f2", templateBytes }, relayBytes,
  });
  assert.deepEqual(result.boards.main.appliedPatches, ["menu-bus", wide.id, custom.id, "build-version", "panel-relay"]);
  await assert.rejects(prepareFlashingImages(stock, [custom, wide], {
    distributionSnapshot, buildVersion: { ...mixed, commit: "a7f2", templateBytes }, relayBytes,
  }), /selected patches/);
  assert.equal(dec.decode(result.boards.main.bytes.slice(0x43011, 0x43020)), mixed.extendedCode);
  const mixedVs = result.boards.main.embeddedBuildVersion.vsReply;
  assert.equal(mixedVs, `VS${date},a7f2,${mixed.code},data-wide-default,custom;`);
  assert.deepEqual(readVs(mixedVs).modIds, [wide.id]);
  assert.equal(readVs(mixedVs).custom, true);

  // Custom .patch.json requiring pinned GRID_PROVIDERS (e.g. lifecycle-bus + badge-bus)
  // auto-resolves those providers (and transitive display-bus) when catalog dependencies
  // like key-bus are selected, without needing unrelated mods (swr-hold / s-meter-hold)
  // or altering buildInfo.modIds / build codes.
  const keyBusDoc = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/key-bus.patch.json")));
  const menuFavDoc = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/menu-favorites.patch.json")));
  const swrHoldDoc = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/swr-hold.patch.json")));
  const customWithProviders = {
    id: "voice-memory-repeat",
    requires: ["key-bus", "lifecycle-bus", "badge-bus"],
    targets: { main: { regions: [{ offset: 10, hex: "42" }] } },
  };
  const keyBusModIds = canonicalOrderPatchIds(["key-bus", "menu-favorites"], { includeNonSimulatable: true });
  const keyBusBuild = encode({ date, modIds: keyBusModIds, custom: true, commit: "b3c4" });
  const keyBusOpts = {
    distributionSnapshot,
    buildVersion: { ...keyBusBuild, commit: "b3c4", templateBytes },
    relayBytes,
  };
  const customProvRes = await prepareFlashingImages(
    stock,
    [keyBusDoc, menuFavDoc, customWithProviders],
    keyBusOpts
  );
  // menu-favorites pulls display-bus; custom pulls lifecycle-bus + badge-bus (deduping display-bus).
  assert.deepEqual(customProvRes.boards.main.appliedPatches, [
    "display-bus",
    "lifecycle-bus",
    "badge-bus",
    "key-bus",
    "menu-favorites",
    "voice-memory-repeat",
    "build-version",
    "panel-relay",
  ]);
  assert.equal(customProvRes.boards.main.bytes[10], 0x42);
  const badgeBusDoc = JSON.parse(fs.readFileSync(path.join(__dirname, "patches/badge-bus.patch.json")));
  for (const { offset, hex } of badgeBusDoc.targets.main.regions) {
    const start = Number(offset);
    assert.equal(
      Buffer.from(customProvRes.boards.main.bytes.subarray(start, start + hex.length / 2)).toString("hex"),
      hex
    );
  }
  const customProvReport = readVs(customProvRes.boards.main.embeddedBuildVersion.vsReply);
  assert.equal(customProvReport.code, keyBusBuild.code);
  assert.deepEqual(customProvReport.modIds, keyBusModIds);
  assert.equal(customProvReport.custom, true);

  // Duplicate provider resolution: both catalog (swr-hold) and custom require badge-bus,
  // including underscore/whitespace variant, must deduplicate cleanly.
  const dupModIds = canonicalOrderPatchIds(["key-bus", "menu-favorites", "swr-hold"], { includeNonSimulatable: true });
  const dupBuild = encode({ date, modIds: dupModIds, custom: true });
  const customDupProv = {
    ...customWithProviders,
    requires: ["key-bus", " badge_bus ", "badge-bus", "lifecycle_bus"],
  };
  const dupRes = await prepareFlashingImages(
    stock,
    [keyBusDoc, menuFavDoc, swrHoldDoc, customDupProv],
    { distributionSnapshot, buildVersion: { ...dupBuild, templateBytes }, relayBytes }
  );
  assert.deepEqual(dupRes.boards.main.appliedPatches, [
    "display-bus",
    "badge-bus",
    "swr-meter",
    "menu-bus",
    "lifecycle-bus",
    "key-bus",
    "menu-favorites",
    "swr-hold",
    "voice-memory-repeat",
    "build-version",
    "panel-relay",
  ]);
  assert.equal(new Set(dupRes.boards.main.appliedPatches).size, dupRes.boards.main.appliedPatches.length);

  // Custom attempting to impersonate any GRID_PROVIDERS ID is still rejected.
  for (const spoof of [
    { id: "badge-bus" },
    { id: " Badge_Bus " },
    { name: "LIFECYCLE-BUS" },
    { id: "display-bus" },
    { id: "swr-replay" },
  ]) {
    await assert.rejects(
      prepareFlashingImages(stock, [{ ...custom, ...spoof }], options),
      /reserved/
    );
  }

  // Custom requiring an unselected catalog mod (key-bus / voltmeter), a provider whose
  // catalog dependency (key-bus via function-pages) is unselected, or an unknown ID
  // must fail validation cleanly without altering buildInfo.modIds / build codes.
  const snapshotBefore = structuredClone(buildVersion);
  await assert.rejects(
    prepareFlashingImages(stock, [customWithProviders], options),
    /voice-memory-repeat: requires missing patch "key-bus"/
  );
  await assert.rejects(
    prepareFlashingImages(stock, [{ ...custom, requires: ["voltmeter"] }], options),
    /local: requires missing patch "voltmeter"/
  );
  await assert.rejects(
    prepareFlashingImages(stock, [{ ...custom, requires: ["function-pages"] }], options),
    /function-pages: requires missing patch "key-bus"/
  );
  await assert.rejects(
    prepareFlashingImages(stock, [{ ...custom, requires: ["nonexistent-provider"] }], options),
    /local: requires missing patch "nonexistent-provider"/
  );
  await assert.rejects(
    prepareFlashingImages(
      stock,
      [keyBusDoc, menuFavDoc, { ...customWithProviders, conflicts: ["display-bus"] }],
      keyBusOpts
    ),
    /conflicts with patch "display-bus"/
  );
  assert.deepEqual(buildVersion.modIds, snapshotBefore.modIds);
  assert.equal(buildVersion.code, snapshotBefore.code);
  assert.equal(buildVersion.extendedCode, snapshotBefore.extendedCode);
  assert.equal(buildVersion.custom, snapshotBefore.custom);

  // Custom MAIN patch requiring PANEL provider swr-replay patches PANEL and surfaces in flashing plan.
  const customNeedPanelProv = {
    id: "custom-sweep",
    requires: ["swr-replay"],
    targets: { main: { regions: [{ offset: 12, hex: "55" }] } },
  };
  const panelProvPrep = await prepareFlashingImages(
    { ...stock, stockPanel: syntheticPanel },
    [customNeedPanelProv],
    options
  );
  assert.deepEqual(panelProvPrep.boards.panel.appliedPatches, ["swr-replay"]);
  assert.equal(panelProvPrep.boards.panel.modified, true);
  const panelProvPlan = computeFlashingPlan({
    customPatches: [{ name: "custom-sweep.patch.json", doc: customNeedPanelProv }],
    prepared: panelProvPrep,
  });
  assert.deepEqual(panelProvPlan.requiredBoards, ["main", "panel"]);
  assert.match(panelProvPlan.steps.find(s => s.board === "panel").reason, /swr-replay/);

  // Direct spliceBuildVersionSlots smoke test
  const modEnc = encodeBuildCode({ date: "2026-12-11", modIds: ["data-wide-default"], commit: "a7f2" });
  const buf = new Uint8Array(FLASH_SIZE).fill(0xff);
  const spliced = spliceBuildVersionSlots(buf, {
    date: "2026-12-11",
    code: modEnc.code,
    extendedCode: modEnc.extendedCode,
    commit: "a7f2",
    modIds: ["data-wide-default"],
  });
  assert.equal(spliced.menuText, modEnc.code);
  assert.equal(dec.decode(buf.slice(0x43000, 0x4300a)), modEnc.code);
  assert.equal(dec.decode(buf.slice(0x43011, 0x43020)), modEnc.extendedCode);
  assert.equal(spliced.vsReply, `VS2026-12-11,a7f2,${modEnc.code},data-wide-default;`);
}

async function testZipWriterAndBundle() {
  // 1. Standard IEEE 802.3 CRC-32 check vector ("123456789" -> 0xcbf43926)
  assert.equal(crc32Bytes(new TextEncoder().encode("123456789")), 0xcbf43926);

  // 2. Reject path traversal and duplicate names
  assert.throws(
    () => createZipArchive([{ name: "../escape.bin", data: new Uint8Array([1]) }]),
    /Unsafe ZIP entry path/
  );
  assert.throws(
    () =>
      createZipArchive([
        { name: "a.bin", data: new Uint8Array([1]) },
        { name: "a.bin", data: new Uint8Array([2]) },
      ]),
    /duplicate entry/
  );

  // 3. Assemble a full bundle (firmware + manifest + README + 2-pass FRAM backup + custom patch)
  const fakeMain = new Uint8Array([0x11, 0x22, 0x33, 0x44]);
  const fakeDsp = new Uint8Array([0x55, 0x66]);
  const fakeFram = new Uint8Array([0xa5, 0x5a, 0x00, 0x01]);
  const { manifest, entries } = buildFirmwareBundleFiles({
    code: "0CB-000003",
    extendedCode: "0CB-000003+ABCD",
    date: "2026-12-11",
    commits: {
      "ft-891-firmware-study": "1cd07128ef8c3cd352eb66fdb38e22712ce7d0bb",
      "891flash": { repo: "rwjblue/891flash", ref: FLASH_891_ENGINE_REF, engineRef: FLASH_891_ENGINE_REF, catalogRef: FLASH_891_PATCHES_REF },
    },
    modIds: ["voltmeter", "bandupdown"],
    patchMetas: {
      voltmeter: { version: "1.0", sha256: "aaaaaaaaaaaaaaaa" },
    },
    customPatches: [
      { name: "my-mod.patch.json", doc: { id: "my-mod", targets: { main: { regions: [] } } } },
      { name: "my-mod.patch.json", doc: { id: "my-mod-2", targets: { main: { regions: [] } } } },
    ],
    boards: {
      main: {
        bytes: fakeMain,
        baseSha256: "0000",
        sha256: "1111",
        modified: true,
        appliedPatches: ["voltmeter", "bandupdown"],
      },
      dsp: {
        bytes: fakeDsp,
        baseSha256: "2222",
        sha256: "2222",
        modified: false,
        appliedPatches: [],
      },
    },
    latestBackup: {
      bytes: fakeFram,
      pass2Bytes: new Uint8Array(fakeFram),
      sha256: "deadbeefcafebabe",
      arenaUsedBytes: 12,
      baud: 38400,
      radioIdentity: "ID0650;",
      capturedAt: Date.UTC(2026, 11, 11, 23, 0, 0),
    },
    shareUrl: "https://ft891.n1rwj.com/flash.html?code=0CB-000003",
  });

  assert.equal(manifest.buildCode, "0CB-000003");
  assert.equal(manifest.commits["ft-891-firmware-study"], "1cd07128ef8c3cd352eb66fdb38e22712ce7d0bb");
  assert.equal(manifest.mods.length, 2);
  assert.equal(manifest.mods[0].patchSha256, "aaaaaaaaaaaaaaaa");
  assert.deepEqual(manifest.mods.map((m) => m.status), ["bench", "untested"]);
  assert.doesNotMatch(entries.find((e) => e.name === "CHEAT_SHEET.txt").data, /Radio tested upstream|0CC-000QW3|0CC-000QC7/);
  assert.equal(manifest.customPatches.length, 2);
  assert.deepEqual(manifest.radioBackup.files, [
    "backup/ft891-fram-pass1-20261211-deadbeef.bin",
    "backup/ft891-fram-pass2-20261211-deadbeef.bin",
  ]);
  const names = entries.map((e) => e.name);
  assert.ok(names.includes("manifest.json"));
  assert.ok(names.includes("README.txt"));
  assert.ok(names.includes("CHEAT_SHEET.txt"));
  assert.equal(manifest.bundleKind, "complete");
  assert.equal(manifest.radioBackup.verification, "complete-2pass");
  const readmeEntry = entries.find((e) => e.name === "README.txt");
  // STOP CONDITIONS and BACKUP PREREQUISITE must appear BEFORE any ft891flash CLI commands
  const stopIdx = readmeEntry.data.indexOf("STOP CONDITIONS & RECOVERY CARD");
  const backupIdx = readmeEntry.data.indexOf("RADIO BACKUP (FRAM)");
  const dryRunIdx = readmeEntry.data.indexOf("ft891flash --main --dry-run PORT firmware/ft891-main-0CB-000003.bin");
  assert.ok(stopIdx > 0 && backupIdx > stopIdx && dryRunIdx > backupIdx);
  assert.match(readmeEntry.data, /STOP after the dry run/);
  assert.ok(readmeEntry.data.includes(`https://github.com/rwjblue/891flash/tree/${FLASH_891_ENGINE_REF}`));
  assert.doesNotMatch(readmeEntry.data, /ft891flash --\w+ (?!--dry-run )/);
  assert.doesNotMatch(readmeEntry.data, /\b891flash --main\b/);
  assert.match(readmeEntry.data, /CHEAT_SHEET\.txt/);
  const cheatEntry = entries.find((e) => e.name === "CHEAT_SHEET.txt");
  assert.match(cheatEntry.data, /Build Code : 0CB-000003/);
  assert.match(cheatEntry.data, /RM8;/);
  assert.match(cheatEntry.data, /Hold \[FAST\] \+ tap \[BAND\]/);

  // Hardware restrictions from untested/experimental mods still surface in README.txt
  const restrictedMods = ["scope"];
  const restricted = buildFirmwareBundleFiles({
    code: encodeBuildCode({ date: "2026-12-13", modIds: restrictedMods }).code,
    date: "2026-12-13",
    modIds: restrictedMods,
    boards: { main: { bytes: fakeMain, baseSha256: "00", sha256: "11", modified: true } },
  });
  const restrictedReadme = restricted.entries.find((e) => e.name === "README.txt").data;
  assert.match(restrictedReadme, /STOP after the dry run/);
  assert.match(restrictedReadme, /HARDWARE RESTRICTIONS IN THIS STACK/);
  assert.match(restrictedReadme, /Untested MAIN \+ DSP relocation/);
  assert.doesNotMatch(restrictedReadme, /ft891flash --\w+ (?!--dry-run )/);

  // Backup-only bundle (before stock firmware is loaded) must NOT fabricate a build code or write commands
  const backupOnly = buildFirmwareBundleFiles({
    code: null,
    date: "2026-12-12",
    modIds: ["voltmeter"],
    boards: {},
    latestBackup: {
      bytes: fakeFram,
      pass2Bytes: new Uint8Array(fakeFram),
      sha256: "deadbeefcafebabe",
      arenaUsedBytes: 0,
      baud: 38400,
      capturedAt: Date.UTC(2026, 11, 12, 0, 0, 0),
    },
  });
  assert.equal(backupOnly.manifest.bundleKind, "backup-only");
  assert.equal(backupOnly.manifest.buildCode, null);
  assert.deepEqual(backupOnly.manifest.mods, []);
  assert.deepEqual(backupOnly.manifest.plannedStack.modIds, ["voltmeter"]);
  const backupOnlyNames = backupOnly.entries.map((e) => e.name);
  assert.ok(backupOnlyNames.includes("manifest.json"));
  assert.ok(backupOnlyNames.includes("README.txt"));
  assert.ok(backupOnlyNames.includes("CHEAT_SHEET.txt"));
  assert.ok(backupOnlyNames.includes("backup/ft891-fram-pass1-20261212-deadbeef.bin"));
  const backupOnlyReadme = backupOnly.entries.find((e) => e.name === "README.txt").data;
  assert.match(backupOnlyReadme, /stock firmware was not loaded/i);
  assert.doesNotMatch(backupOnlyReadme, /ft891flash --/);

  // Single-pass backup is flagged incomplete (never "complete-2pass")
  const singlePass = buildFirmwareBundleFiles({
    code: "0CB-000003",
    date: "2026-12-12",
    modIds: ["voltmeter"],
    boards: {
      main: { bytes: fakeMain, baseSha256: "00", sha256: "11", modified: true, appliedPatches: ["voltmeter"] },
    },
    latestBackup: {
      bytes: fakeFram,
      pass2Bytes: null,
      sha256: "deadbeefcafebabe",
      arenaUsedBytes: 0,
      baud: 38400,
      capturedAt: Date.UTC(2026, 11, 12, 0, 0, 0),
    },
  });
  assert.equal(singlePass.manifest.bundleKind, "partial");
  assert.equal(singlePass.manifest.radioBackup.verification, "single-pass-incomplete");
  assert.match(singlePass.entries.find((e) => e.name === "README.txt").data, /SINGLE pass/i);

  // Custom-only build (modIds: [], 1 custom patch) must NEVER be labeled stock firmware
  const customOnly = buildFirmwareBundleFiles({
    code: "0CB-800000",
    date: "2026-12-12",
    modIds: [],
    customPatches: [{ name: "my-local.patch.json", doc: { id: "my-local", targets: { main: { regions: [] } } } }],
    boards: {
      main: { bytes: fakeMain, baseSha256: "00", sha256: "11", modified: true, appliedPatches: ["my-local"] },
    },
  });
  const customReadme = customOnly.entries.find((e) => e.name === "README.txt").data;
  const customCheat = customOnly.entries.find((e) => e.name === "CHEAT_SHEET.txt").data;
  assert.match(customReadme, /NOT stock firmware/i);
  assert.doesNotMatch(customCheat, /100% stock/i);
  assert.match(customCheat, /my-local\.patch\.json/);

  // A required PANEL stock revert must not expose a live command either.
  const revertPlan = computeFlashingPlan({
    mode: "patched",
    selectedIds: ["bandupdown"],
    radioVersions: {
      ver: { main: "01-10", panel: "01-01", dsp: "02-05" },
      vsReply: `VS2026-12-11,a7f2,${encodeBuildCode({ date: "2026-12-11", modIds: ["voltmeter", "bandupdown"] }).code},voltmeter,bandupdown;`,
    },
  });
  const revertBundle = buildFirmwareBundleFiles({
    code: "0CB-000002",
    date: "2026-12-12",
    modIds: ["bandupdown"],
    boards: {
      main: { bytes: fakeMain, baseSha256: "00", sha256: "11", modified: true, appliedPatches: ["bandupdown"] },
      panel: { bytes: fakeDsp, baseSha256: "22", sha256: "22", modified: false, appliedPatches: [] },
    },
    flashingPlan: revertPlan,
  });
  assert.equal(revertBundle.manifest.flashingPlan.blockedWriteScope, "ft891flash-cli");
  assert.deepEqual(revertBundle.manifest.flashingPlan.blockedWriteBoards, ["main", "panel", "dsp"]);
  const revertReadme = revertBundle.entries.find((e) => e.name === "README.txt").data;
  assert.match(revertReadme, /PANEL writes are blocked in this CLI/);
  assert.doesNotMatch(revertReadme, /ft891flash --\w+ (?!--dry-run )/);
  assert.match(revertReadme, /ft891flash --panel --dry-run PORT firmware\/ft891-panel-0CB-000002\.bin/);

  // Keep canonical provenance separate from the HTTP cache key. A different
  // well-formed patch or a damaged response must never populate the cache.
  const origFetch = globalThis.fetch;
  const requests = [];
  let bytes = fs.readFileSync(path.join(__dirname, "patches/key-bus.patch.json"));
  globalThis.fetch = async (url, opts) => {
    requests.push([url, opts.cache]);
    return new Response(bytes);
  };
  try {
    for (const id of ["bandupdown", "band-filters", "voltmeter", "menu-favorites"]) {
      const { source } = PATCH_CATALOG.find(entry => entry.id === id);
      await assert.rejects(fetchCatalogPatchEntry(id), /patch SHA-256 mismatch.*no write.*reload.*prepare again/);
      const expected = source.type === "local" ? `./patches/${id}.patch.json?sha256=${source.sha256}` : source.url;
      assert.deepEqual(requests.at(-1), [expected, "no-cache"]);
    }
    bytes = new Uint8Array([0xff]);
    await assert.rejects(fetchCatalogPatchEntry("menu-favorites"), /Menu Favorites: patch SHA-256 mismatch/);
    for (const { id, source } of [...PATCH_CATALOG, ...GRID_PROVIDERS].filter(p => p.source.type === "local")) {
      assert.equal(source.url, `./patches/${id}.patch.json`);
      bytes = fs.readFileSync(path.join(__dirname, source.url));
      const fetched = await fetchCatalogPatchEntry(id);
      assert.deepEqual(requests.at(-1), [`${source.url}?sha256=${source.sha256}`, "no-cache"]);
      assert.equal(fetched.doc.id, id);
      assert.equal(await sha256Hex(fetched.rawBytes), await sha256Hex(bytes));
      assert.equal(await fetchCatalogPatchEntry(id), fetched);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.ok(names.includes("firmware/ft891-main-0CB-000003.bin"));
  assert.ok(names.includes("firmware/ft891-dsp-0CB-000003.dat"));
  assert.ok(names.includes("backup/ft891-fram-pass1-20261211-deadbeef.bin"));
  assert.ok(names.includes("backup/ft891-fram-pass2-20261211-deadbeef.bin"));
  assert.ok(names.includes("custom-patches/my-mod.patch.json"));
  assert.ok(names.includes("custom-patches/2-my-mod.patch.json"));

  const zipBytes = createZipArchive(entries, { date: new Date(Date.UTC(2026, 11, 11, 23, 0, 0)) });
  // Round-trip binary members back through extractZipEntries()
  const extracted = await extractZipEntries(zipBytes);
  assert.deepEqual(extracted.get("firmware/ft891-main-0CB-000003.bin"), fakeMain);
  assert.deepEqual(extracted.get("firmware/ft891-dsp-0CB-000003.dat"), fakeDsp);
  assert.deepEqual(extracted.get("backup/ft891-fram-pass1-20261211-deadbeef.bin"), fakeFram);
  assert.deepEqual(extracted.get("backup/ft891-fram-pass2-20261211-deadbeef.bin"), fakeFram);
}

function testModsRecommendation() {
  const expected = [
    "voltmeter", "key-bus", "menu-favorites",
    "shift-multi", "dual-tx-meter", "band-filters", "softkey-pages", "profiles",
    "data-wide-default", "quick-tune", "mode-select", "swr-sweep", "voice-memory-repeat",
    "dynamic-power", "smart-quick-dial", "vfo-dial-steps", "clar-xit",
    "scope-auto-level", "swr-tone", "band-badge", "band-key",
  ];
  assert.deepEqual(RECOMMENDED_PATCH_IDS, expected);
  assert.deepEqual(MODS_RECOMMENDED_IDS, RECOMMENDED_PATCH_IDS);
  assert.deepEqual(
    PATCH_CATALOG.filter((p) => p.inRecommended).map((p) => p.id),
    RECOMMENDED_PATCH_IDS
  );
  assert.equal(isPlumbingPatch(PATCH_CATALOG.find((p) => p.id === "key-bus")), true);
  assert.equal(isRecommendedSelection(expected), true);
  assert.equal(isRecommendedSelection([...expected, "atas-tune"]), false);

  // Cross-tool consistency contract: Features/Customize, Simulator, and Install all share the exact same Recommended default.
  assert.deepEqual(parseModsPageQuery("").selectedIds, new Set(RECOMMENDED_PATCH_IDS));
  assert.deepEqual(parseFlashPageQuery("").selectedIds, new Set(RECOMMENDED_PATCH_IDS));
  assert.deepEqual(resolveSelectionFromQuery("").patchIds, new Set(RECOMMENDED_PATCH_IDS));
  assert.deepEqual(DISTRIBUTION_PRESETS[0].patchIds, expected);

  // Operator-facing feature discovery solves task-oriented search (e.g., USB/LSB sideband switching)
  // and keeps Recommended groups balanced (no lonely 1-card sections).
  assert.ok(FEATURE_CATALOG.length >= 14);
  for (const group of FEATURE_TASK_ORDER) {
    const recInGroup = FEATURE_CATALOG.filter((f) => f.tier === "recommended" && f.taskGroup === group);
    assert.ok(recInGroup.length >= 2, `expected >= 2 recommended features in group ${group}, got ${recInGroup.length}`);
  }
  const sidebandHits = searchFeatures("USB LSB");
  assert.equal(sidebandHits[0].modId, "mode-select");
  assert.equal(searchFeatures("USB/LSB")[0].modId, "mode-select");
  assert.deepEqual(parseFlashPageQuery("?mods=mode-select").selectedIds, new Set(["key-bus", "mode-select"]));
  assert.equal(resolveSelectionFromQuery("?preset=recommended-modekeys").patchIds.has("mode-select"), true);
  assert.ok(sidebandHits.some((f) => f.id === "programmable-shortcuts" && f.modId === "menu-favorites"));
  assert.ok(searchFeatures("keyer straight key").some((f) => f.id === "programmable-shortcuts"));
  assert.ok(searchFeatures("ft8 waterfall").some((f) => f.id === "data-wide-default"));
  assert.ok(searchFeatures("band scope auto level").some((f) => f.id === "scope-auto-level" && f.tier === "recommended"));
  assert.ok(searchFeatures("swr tone").some((f) => f.id === "swr-tone" && f.tier === "recommended"));
  assert.ok(searchFeatures("swr sweep").some((f) => f.id === "swr-sweep" && f.tier === "recommended"));
  assert.ok(searchFeatures("idle sleep").some((f) => f.id === "idle-sleep" && f.tier === "optional" && f.taskGroup === "Power & Battery"));
  assert.ok(searchFeatures("eco backlight").some((f) => f.id === "eco-dim" && f.tier === "optional" && f.taskGroup === "Power & Battery"));
  assert.ok(searchFeatures("dsp idle").some((f) => f.id === "dsp-idle" && f.tier === "optional" && f.taskGroup === "Power & Battery"));
  const powerTask = searchFeatures("", { taskGroup: "Power & Battery" });
  assert.deepEqual(powerTask.map((f) => f.id), ["idle-sleep", "eco-dim", "dsp-idle"]);
  assert.equal(resolveFeatureId("band-up-down"), "band-key");
  const extras = searchFeatures("", { taskGroup: "extras" });
  assert.ok(extras.length >= 4 && extras.every((f) => f.tier === "optional" || f.tier === "lab"));
  for (const feat of FEATURE_CATALOG) {
    assert.ok(FEATURE_BY_ID[feat.id] === feat);
    assert.ok(PATCH_CATALOG.some((m) => m.id === feat.modId), `unknown modId for feature ${feat.id}`);
  }
  assert.equal(resolveFeatureId("quick-sideband"), "programmable-shortcuts");
  assert.equal(resolveFeatureId("programmable-shortcuts"), "programmable-shortcuts");
  const qFeature = parseModsPageQuery("?feature=quick-sideband");
  assert.equal(qFeature.featureId, "programmable-shortcuts");
  assert.equal(qFeature.view, "features");

  // Live flash ETA formatting and simulated clock tracking
  assert.equal(formatEta(0), "");
  assert.equal(formatEta(42), "~42s left");
  assert.equal(formatEta(95), "~1m 35s left");
  assert.equal(formatEta(120), "~2m left");
  let fakeClock = 1000;
  let lastProgress = null;
  const etaTracker = trackFlashProgress("main", (value, label) => { lastProgress = { value, label }; }, { now: () => fakeClock });
  etaTracker.sent([0x50, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]); // write start at t=1s
  fakeClock = 21000; // +20s elapsed
  etaTracker.progress(0.25); // 25% in 20s => ~60s left
  assert.match(lastProgress.label, /Writing MAIN · 25% · 96 \/ 384 KiB · ~1m left/);

  // Last-flashed My Firmware record handles stock restores separately and only records MAIN writes
  assert.equal(buildLastFlashedRecord({ target: "panel", modified: true, buildInfo: { code: "0CF-000QW3" } }), null);
  assert.equal(buildLastFlashedRecord({ target: "dsp", modified: false }), null);
  const stockLast = buildLastFlashedRecord({ target: "main", modified: false, buildDate: "2026-12-15", boards: ["main"] });
  assert.deepEqual(stockLast.versions, { main: "01-10" });
  assert.equal(stockLast.href, "./decoder.html?main=01-10");
  const patchedLast = buildLastFlashedRecord({
    target: "main",
    modified: true,
    embeddedBuildCode: "0CF-000QW3",
    buildDate: "2026-12-15",
    boards: ["main"],
  });
  assert.equal(patchedLast.code, "0CF-000QW3");
  assert.equal(patchedLast.href, "./decoder.html?code=0CF-000QW3");

  // Complete archive ZIP includes flash logs and MCU diagnostics when provided
  const archiveWithLogs = buildFirmwareBundleFiles({
    code: "0CC-000QW3",
    date: "2026-12-15",
    modIds: ["voltmeter"],
    boards: { main: { bytes: new Uint8Array([1, 2, 3, 4]), sha256: "a".repeat(64), modified: true, appliedPatches: ["voltmeter"] } },
    flashLogText: "12:00:00  DONE.\n",
    diagnostics: { target: "main", outcome: "ok", blockAcks: 384 },
  });
  assert.ok(archiveWithLogs.entries.some((e) => e.name === "logs/FLASH_LOG.txt"));
  assert.ok(archiveWithLogs.entries.some((e) => e.name === "logs/MCU_DIAGNOSTICS.json"));
  assert.ok(archiveWithLogs.manifest.bundleFiles.includes("logs/FLASH_LOG.txt"));
  assert.ok(archiveWithLogs.manifest.bundleFiles.includes("logs/MCU_DIAGNOSTICS.json"));

  const withSwrHold = [...expected, "swr-hold"];
  const simQuery = catalogSelectionQuery(withSwrHold);
  assert.deepEqual(parseModsPageQuery(simQuery).selectedIds, new Set(withSwrHold));
  assert.deepEqual(resolveSelectionFromQuery(simQuery).patchIds, new Set(withSwrHold));
  assert.deepEqual(parseFlashPageQuery(simQuery).selectedIds, new Set(withSwrHold));
  assert.deepEqual(buildOperatorCheatSheet(withSwrHold).modIds, canonicalOrderPatchIds(withSwrHold));
  assert.deepEqual(summarizeSelectedBoards(expected), ["MAIN", "PANEL"]);
  const presetRec = parseModsPageQuery("?preset=recommended");
  assert.deepEqual(presetRec.selectedIds, new Set(expected));

  // Historical build codes and links keep decoding and round-tripping identically
  const previous = [
    "voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
    "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default",
  ];
  assert.deepEqual(decodeBuildCode("0CC-000QC7").modIds, previous);
  const oldQuery = catalogSelectionQuery(previous);
  assert.deepEqual(parseModsPageQuery(oldQuery).selectedIds, new Set(previous));
  assert.deepEqual(parseFlashPageQuery(oldQuery).selectedIds, new Set(previous));
  assert.deepEqual(resolveSelectionFromQuery(oldQuery).patchIds, new Set(previous));

  const query = catalogSelectionQuery(MODS_RECOMMENDED_IDS);
  assert.equal(query, "mods=" + encodeURIComponent(expected.filter(id => id !== "key-bus").join(",")));
  const mods = parseModsPageQuery(query);
  assert.equal(mods.note, ""); // No missing dependencies or conflicts to resolve.
  assert.deepEqual(mods.selectedIds, new Set(expected));
  assert.deepEqual(buildOperatorCheatSheet(expected).modIds, expected);
  assert.deepEqual(resolveSelectionFromQuery(query).patchIds, mods.selectedIds);
  assert.deepEqual(parseFlashPageQuery(query).selectedIds, mods.selectedIds);
}

function testModsPackBuilderAndPreviews() {
  // Every catalog mod must have a clean-room LCD preview spec, unified operating guide, and cheat-sheet entry
  for (const mod of PATCH_CATALOG) {
    assert.ok(MOD_PREVIEW_SPECS[mod.id], `missing MOD_PREVIEW_SPECS for ${mod.id}`);
    assert.ok(MOD_PREVIEW_SPECS[mod.id].stock, `missing stock LCD spec for ${mod.id}`);
    assert.ok(MOD_PREVIEW_SPECS[mod.id].patched, `missing patched LCD spec for ${mod.id}`);
    const guide = MOD_GUIDES[mod.id];
    assert.ok(guide && guide.modeBadge && guide.panel, `missing MOD_GUIDES for ${mod.id}`);
    assert.ok(Array.isArray(guide.use) && guide.use.length > 0, `missing MOD_GUIDES.use for ${mod.id}`);
    assert.ok(
      Array.isArray(MOD_CHEAT_SHEET_ENTRIES[mod.id]) &&
        MOD_CHEAT_SHEET_ENTRIES[mod.id].length > 0,
      `missing MOD_CHEAT_SHEET_ENTRIES for ${mod.id}`
    );
  }
  const gridPanel = buildMasterPanelSpec(["key-bus", "profiles", "quick-tune"]);
  assert.ok(gridPanel.controls.find(c => c.id === "f").alsoTap);
  assert.equal(gridPanel.controls.find(c => c.id === "multi").action, "push-turn");
  const masterPanel = buildMasterPanelSpec(MODS_RECOMMENDED_IDS);
  assert.ok(masterPanel.controls.some((c) => c.id === "f" && c.action === "hold"));
  assert.ok(masterPanel.controls.some((c) => c.id === "clar"));

  for (const mod of PATCH_CATALOG) {
    assert.ok(mod.summary && mod.summary.length <= 110, `Check card summary: ${mod.id}`);
    assert.ok(mod.stock && mod.solution && mod.gesture, `Missing detail: ${mod.id}`);
  }

  // Features/Customize, Install, and Simulator all default to the exact same canonical Recommended firmware.
  assert.deepEqual(parseModsPageQuery("").selectedIds, new Set(MODS_RECOMMENDED_IDS));
  assert.deepEqual(parseModsPageQuery("?mod=voltmeter").selectedIds, new Set(MODS_RECOMMENDED_IDS));
  assert.deepEqual(parseFlashPageQuery("").selectedIds, new Set(MODS_RECOMMENDED_IDS));
  const historicalPreset = parseFlashPageQuery("?preset=franco-proven");
  assert.equal(historicalPreset.selectedIds.size, 0);
  assert.match(historicalPreset.queryError, /IF-SHIFT Preserve \(retired\)/);
  for (const search of ["?mods=voltmeter,missing", "?mods=constructor", "?preset=bad",
    "?mods=", "?mods=voltmeter&preset=stock", "?mods=scope&mods=voltmeter",
    "?mods=key-bus", "?mods=voltmeter,key-bus", "?mods=key-bus,softkey-pages,modekeys"]) {
    assert.equal(parseModsPageQuery(search).selectedIds.size, 0);
    assert.ok(parseModsPageQuery(search).note);
    assert.ok(parseFlashPageQuery(search).queryError);
    assert.ok(resolveSelectionFromQuery(search).error);
  }
  for (const search of ["?preset=stock", "?mods=scope", "?mods=modekeys,softkey-pages",
    "?mods=menu-favorites,voltmeter&embed=0", ...DISTRIBUTION_PRESETS.map(p => `?preset=${p.id}`)]) {
    const mods = parseModsPageQuery(search);
    const query = catalogSelectionQuery(mods.selectedIds, false);
    assert.doesNotMatch(query, /embed/);
    const flash = parseFlashPageQuery(query);
    assert.equal(flash.queryError, "");
    assert.deepEqual(flash.selectedIds, mods.selectedIds);
    assert.equal(flash.mode, mods.selectedIds.size ? "patched" : "stock");
    const back = parseModsPageQuery(catalogSelectionQuery(flash.selectedIds));
    assert.deepEqual(back.selectedIds, mods.selectedIds);
  }
  for (const search of ["?mods=menu-favorites", "?mods=key-bus,menu-favorites", "?mods=menu-favorites,key-bus"]) {
    const expanded = new Set(["key-bus", "menu-favorites"]);
    assert.deepEqual(parseModsPageQuery(search).selectedIds, expanded);
    assert.deepEqual(parseFlashPageQuery(search).selectedIds, expanded);
    assert.deepEqual(resolveSelectionFromQuery(search).patchIds, expanded);
    assert.equal(catalogSelectionQuery(expanded), "mods=menu-favorites");
  }
  assert.throws(() => catalogSelectionQuery(["key-bus"]), /Cannot share/);
  assert.deepEqual(parseModsPageQuery("?mods=softkey-pages,modekeys").selectedIds, new Set(["modekeys"]));
  const swap = parseModsPageQuery("?mods=modekeys,softkey-pages");
  assert.deepEqual(swap.selectedIds, new Set(["key-bus", "softkey-pages"]));
  assert.match(swap.note, /Swapped out/);

  // Query parsing handles ?mod=<id>, #mod-<id>, ?mods=..., ?preset=stock
  const q1 = parseModsPageQuery("?mod=profiles&mods=voltmeter,bandupdown", "");
  assert.equal(q1.modalModId, "profiles");
  assert.deepEqual(Array.from(q1.selectedIds).sort(), ["bandupdown", "voltmeter"]);

  const q2 = parseModsPageQuery("", "#mod-dual-tx-meter");
  assert.equal(q2.modalModId, "dual-tx-meter");

  const q3 = parseModsPageQuery("?mod=nonexistent&preset=stock", "");
  assert.equal(q3.modalModId, "");
  assert.equal(q3.selectedIds.size, 0);

  // Direct Operator Manual, PDF, and build-code deep links on features.html
  const radioIds = canonicalOrderPatchIds(MODS_RECOMMENDED_IDS, { includeNonSimulatable: true })
    .filter((id) => PATCH_CATALOG.find((p) => p.id === id).bitIndex <= V1_MAX_BIT_INDEX);
  const recCode = encodeBuildCode({
    date: "2026-12-13",
    modIds: radioIds,
    custom: false,
  }).code;
  const qManual = parseModsPageQuery("?mods=voltmeter,dual-tx-meter&view=manual", "");
  assert.equal(qManual.view, "manual");
  assert.equal(qManual.scope, "selected");
  assert.equal(qManual.autoDownload, false);
  assert.deepEqual(Array.from(qManual.selectedIds).sort(), ["dual-tx-meter", "voltmeter"]);

  const qHashManual = parseModsPageQuery("?mods=voltmeter", "#controls-guide");
  assert.equal(qHashManual.view, "manual");

  const qPdf = parseModsPageQuery("?mods=voltmeter,dual-tx-meter&view=pdf&download=1", "");
  assert.equal(qPdf.view, "pdf");
  assert.equal(qPdf.autoDownload, true);
  assert.deepEqual(Array.from(qPdf.selectedIds).sort(), ["dual-tx-meter", "voltmeter"]);

  const qAllManual = parseModsPageQuery("?view=manual&scope=all", "");
  assert.equal(qAllManual.view, "manual");
  assert.equal(qAllManual.scope, "all");

  const qCodeManual = parseModsPageQuery(`?code=${recCode}&view=manual`, "");
  assert.equal(qCodeManual.view, "manual");
  assert.equal(qCodeManual.error, "");
  assert.equal(qCodeManual.fromCode?.canonicalCode, recCode);
  assert.equal(qCodeManual.fromCode?.date, "2026-12-13");
  assert.deepEqual(qCodeManual.selectedIds, new Set(radioIds));

  const qCodePdf = parseModsPageQuery(`?code=${recCode} abcd&view=pdf`, "");
  assert.equal(qCodePdf.view, "pdf");
  assert.equal(qCodePdf.fromCode?.commitSuffix, "ABCD");
  assert.deepEqual(qCodePdf.selectedIds, new Set(radioIds));

  assert.match(parseModsPageQuery("?code=0CC-000210&view=pdf", "").error,
    /IF-SHIFT Preserve \(retired\)/);
  assert.match(parseModsPageQuery("?code=0CC-00044G&view=pdf", "").error,
    /Per-Mode Soft Keys conflicts with Hybrid Soft Keys/);
  for (const badCodeQuery of [
    "?code=not-a-code&view=pdf",
    `?code=${recCode}&mods=voltmeter&view=manual`,
    `?code=${recCode}&code=${recCode}`,
    "?code=0CC-000210&view=pdf", // retired mod (ifshift_preserve) + band-filters
    "?code=0CC-00044G&view=pdf", // conflicting mods (modekeys + softkey-pages)
  ]) {
    const bad = parseModsPageQuery(badCodeQuery, "");
    assert.equal(bad.selectedIds.size, 0, `expected empty selection for ${badCodeQuery}`);
    assert.equal(bad.view, "customize", `expected customize fallback for ${badCodeQuery}`);
    assert.ok(bad.error, `expected error for ${badCodeQuery}`);
  }

  // buildModsUrl round-trips cleanly across features, customize, manual, PDF, and code links
  assert.equal(
    buildModsUrl("https://ft891.n1rwj.com/features.html", {
      featureId: "programmable-shortcuts",
      view: "features",
    }),
    "https://ft891.n1rwj.com/features.html?feature=programmable-shortcuts"
  );
  const customFeaturesHref = buildModsUrl("https://ft891.n1rwj.com/features.html", {
    selectedIds: ["voltmeter", "dual-tx-meter"],
    view: "features",
  });
  assert.equal(
    customFeaturesHref,
    "https://ft891.n1rwj.com/features.html?mods=voltmeter%2Cdual-tx-meter&view=features"
  );
  assert.equal(parseModsPageQuery(new URL(customFeaturesHref).search).view, "features");
  const manualHref = buildModsUrl("https://ft891.n1rwj.com/features.html", {
    selectedIds: ["voltmeter", "dual-tx-meter"],
    view: "manual",
  });
  assert.equal(
    manualHref,
    "https://ft891.n1rwj.com/features.html?mods=voltmeter%2Cdual-tx-meter&view=manual"
  );
  const pdfCodeHref = buildModsUrl("https://ft891.n1rwj.com/features.html", {
    code: recCode,
    view: "pdf",
  });
  assert.equal(pdfCodeHref, `https://ft891.n1rwj.com/features.html?code=${recCode}&view=pdf`);
  const allManualHref = buildModsUrl("https://ft891.n1rwj.com/features.html", {
    selectedIds: ["voltmeter"],
    view: "manual",
    scope: "all",
  });
  assert.equal(
    allManualHref,
    "https://ft891.n1rwj.com/features.html?mods=voltmeter&view=manual&scope=all"
  );

  // Board summary orders MAIN, PANEL, DSP cleanly
  assert.deepEqual(summarizeSelectedBoards(["voltmeter", "scope"]), ["MAIN", "PANEL", "DSP"]);
  assert.deepEqual(summarizeSelectedBoards(["bandupdown"]), ["MAIN"]);
  assert.deepEqual(summarizeSelectedBoards([]), []);

  // Operator cheat sheet filters strictly to the selected mod stack
  const sheet = buildOperatorCheatSheet(["voltmeter", "profiles"]);
  assert.deepEqual(sheet.modIds, ["voltmeter", "profiles"]);
  assert.ok(sheet.groups.some((g) => g.group === "Display & Metering"));
  assert.ok(sheet.groups.some((g) => g.group === "Controls & Shortcuts"));

  const text = formatCheatSheetText(["voltmeter", "profiles"], {
    buildCode: "0CB-000003",
    buildDate: "2026-12-12",
  });
  assert.match(text, /Build Code : 0CB-000003/);
  assert.match(text, /MODS.*PROFL/);
  assert.match(text, /RM8;/);

  const stockText = formatCheatSheetText([]);
  assert.match(stockText, /100% stock/i);

  const combined = formatCheatSheetText(["profiles", "quick-tune"]);
  assert.match(combined, /QTUNE/);
  assert.match(combined, /without\s+confirmation/);
  assert.match(combined, /TUNE\s+7s/);
  assert.match(combined, /19-11/);
  assert.match(combined, /19-12/);
  assert.match(combined, /STABLE/);
  assert.match(combined, /INTERRUPT/);
  assert.doesNotMatch(combined, /QMB|A\/B/);
  assert.equal(MOD_PREVIEW_SPECS["quick-tune"].patched.selectedCell, "QTUNE");
  assert.deepEqual(MOD_PREVIEW_SPECS.profiles.patched.grid, ["SSB", "CW", "FT8", "USR"]);

  // Power defaults are 16-01 HF SSB PWR (not 16-03), band-filters includes XIT & alignment warning,
  // and scope uses ZS301;/ZS7;/ZS300; PC-host polling (not bare ZS;).
  const sideband = MOD_PREVIEW_SPECS["mode-select"].patched;
  assert.deepEqual(sideband.grid, ["LSB", "AUTO", "USB"]);
  assert.equal(sideband.selectedCell, "AUTO");
  const holds = ["swr-hold", "s-meter-hold"];
  const holdGuide = formatCheatSheetText(holds).replace(/\s+/g, " ");
  assert.match(holdGuide, /highest valid SWR from that transmission \(default 10 s\)/);
  assert.match(holdGuide, /19-08 SWR HOLD \(EX1908\)/);
  assert.match(holdGuide, /peak signal from your last five seconds of listening \(default 5 s display\)/);
  assert.match(holdGuide, /19-09 SMETER HOLD \(EX1909\)/);
  const holdPdf = new TextDecoder("latin1").decode(buildOperatorManualPdf(holds));
  assert.match(holdPdf, /Default 10 s - Menu 19-08 \/ CAT EX1908 - Simulator tested/);
  assert.match(holdPdf, /Default 5 s - Menu 19-09 \/ CAT EX1909\)/);
  const pickerGuide = formatCheatSheetText(["mode-select"]).replace(/\s+/g, " ");
  assert.match(pickerGuide, /MODE SELECT.*LSB.*AUTO.*USB.*per band.*11-07/);
  assert.doesNotMatch(pickerGuide, /\[F\]\s*\+\s*\[C\]/);
  const favorite = MOD_PREVIEW_SPECS["menu-favorites"];
  assert.match(favorite.caption, /DNR.*IPO.*WDH/);
  const favorites = ["key-bus", "menu-favorites"];
  const favoriteGuide = formatCheatSheetText(favorites).replace(/\s+/g, " ");
  assert.match(favoriteGuide, /DNR.*IPO.*WDH/);
  assert.match(favoriteGuide, /CAT FK v1.*simulator only.*FK01C,00;.*FAV.*HFP/);
  const favoritePdf = new TextDecoder("latin1").decode(buildOperatorManualPdf(favorites));
  assert.match(favoritePdf, /CAT FK v1 - simulator only/);
  assert.match(favoritePdf, /FK01C,00;/);
  assert.equal(favorite.patched.banner, "HF SSB PWR");
  assert.equal(favorite.patched.subLine, "50W");
  assert.match(MOD_PREVIEW_SPECS["shift-multi"].caption, /Dynamic TX Power/);
  assert.equal(MOD_PREVIEW_SPECS["softkey-pages"].patched.pageBadge, "P1");
  assert.equal(MOD_PREVIEW_SPECS["softkey-pages"].patched.softKeys[0], "WDH");
  assert.match(formatCheatSheetText(["softkey-pages"]).replace(/\s+/g, " "), /SSB A\?A=OK.*F-LIST/);
  assert.equal(MOD_PREVIEW_SPECS["softkey-pages"].patched.clarTag, "CLA");
  assert.match(MOD_CHEAT_SHEET_ENTRIES["band-filters"][0].desc, /XIT/);
  assert.match(MOD_CHEAT_SHEET_ENTRIES["band-filters"][0].desc, /Service Alignment Mode/);
  assert.match(MOD_CHEAT_SHEET_ENTRIES.scope[0].key, /ZS301;.*ZS7;.*ZS300;/);
  assert.match(MOD_PREVIEW_SPECS.scope.patchedLabel, /PC Panadapter Output/i);

  // Custom-only and backup-only cheat sheets must NEVER claim 100% stock or embedded build check when off
  const customOnlyText = formatCheatSheetText([], {
    buildCode: "0CB-800000",
    buildDate: "2026-12-12",
    customPatchNames: ["my-hack.patch.json"],
    embeddedBuildVersion: false,
  });
  assert.doesNotMatch(customOnlyText, /100% stock/i);
  assert.match(customOnlyText, /my-hack\.patch\.json/);
  assert.match(customOnlyText, /no patched MAIN/i);

  const backupOnlyCheat = formatCheatSheetText(["voltmeter"], {
    buildDate: "2026-12-12",
    bundleKind: "backup-only",
  });
  assert.match(backupOnlyCheat, /NO firmware images built/i);
  assert.doesNotMatch(backupOnlyCheat, /Build Code\s*:/);
}

function testDvsAudioHelpers() {
  const bank = createDvsSlotBank();
  assert.equal(bank.length, 5);
  assert.equal(bank[0].source, "preset");
  assert.equal(bank[0].durationMs, 5476);
  assert.equal(bank[0].audioUrl, "./dvs-ch1.mp3");
  assert.match(bank[0].displayText, /CQ POTA.*N1RWJ/i);
  assert.equal(bank[1].source, "preset");
  assert.equal(bank[1].durationMs, 3881);
  assert.equal(bank[1].audioUrl, "./dvs-ch2.mp3");
  assert.equal(bank[2].source, "empty");

  const snapIdle = {
    mode: DVS_MODE.IDLE,
    modeName: "IDLE",
    activeCh: 0,
    elapsedMs: 0,
    remainingMs: 0,
    emptyMask: 0x1c,
    eventSeq: 0,
    durations: [5476, 3881, 0, 0, 0],
  };
  assert.equal(formatDvsTelemetry(snapIdle), "1:5.5s 2:3.9s");

  // Erase CH1 -> clears preset bank[0]
  const snapErase = {
    ...snapIdle,
    mode: DVS_MODE.ERASING,
    modeName: "ERASE",
    activeCh: 0,
    emptyMask: 0x1d,
    eventSeq: 1,
    durations: [0, 3881, 0, 0, 0],
  };
  const eraseAct = reconcileDvsTransition(snapIdle, snapErase, bank);
  assert.equal(eraseAct.erasedCh, 0);
  assert.equal(bank[0].source, "empty");
  assert.equal(bank[0].audioUrl, "");
  assert.equal(formatDvsTelemetry(snapErase), "ERASE CH1");

  // Record CH1 start & stop
  const snapRec = {
    ...snapErase,
    mode: DVS_MODE.RECORDING,
    modeName: "REC",
    activeCh: 0,
    elapsedMs: 1500,
    remainingMs: 18500,
    eventSeq: 2,
  };
  const recStart = reconcileDvsTransition(snapErase, snapRec, bank);
  assert.equal(recStart.recordStartedCh, 0);
  assert.equal(formatDvsTelemetry(snapRec), "REC CH1 (1.5s)");

  const snapRecDone = {
    ...snapRec,
    mode: DVS_MODE.IDLE,
    modeName: "IDLE",
    emptyMask: 0x1c,
    eventSeq: 3,
    durations: [1500, 3881, 0, 0, 0],
  };
  const recStop = reconcileDvsTransition(snapRec, snapRecDone, bank);
  assert.deepEqual(recStop.recordStopped, { ch: 0, durationMs: 1500, completed: true });

  // Playback start & stop
  const snapPlay = {
    ...snapRecDone,
    mode: DVS_MODE.PLAYING,
    modeName: "PLAY",
    activeCh: 1,
    remainingMs: 3881,
    eventSeq: 4,
  };
  const playStart = reconcileDvsTransition(snapRecDone, snapPlay, bank);
  assert.equal(playStart.playStartedCh, 1);
  assert.equal(formatDvsTelemetry(snapPlay), "PLAY CH2 (3.9s)");

  const playStop = reconcileDvsTransition(snapPlay, snapRecDone, bank);
  assert.equal(playStop.playStopped, true);

  // Resume check after temporary silence (pause/unmute/tab restore)
  assert.equal(shouldResumeDvsPlayback(snapPlay, 1, true, null, false), true);
  assert.equal(shouldResumeDvsPlayback(snapPlay, 1, true, "1:4", false), false);
  assert.equal(shouldResumeDvsPlayback(snapPlay, 1, true, "0:4", false), true);
  assert.equal(shouldResumeDvsPlayback(snapPlay, 1, false, null, false), false);
  assert.equal(shouldResumeDvsPlayback(snapPlay, 1, true, null, true), false);
  assert.equal(shouldResumeDvsPlayback(snapRecDone, 1, true, null, false), false);

  // PCM chunk concatenation with max-sample cap
  const pcm = concatPcmChunks([new Float32Array([0.1, 0.2, 0.3]), new Float32Array([0.4, 0.5])], 4);
  assert.equal(pcm.length, 4);
  assert.ok(Math.abs(pcm[0] - 0.1) < 1e-6 && Math.abs(pcm[3] - 0.4) < 1e-6);

  // readDvsSnapshot + seedCwKeyerMemory1 mock checks
  const fakeFields = new Map([
    [27, DVS_MODE.PLAYING], [28, 0], [29, 200], [30, 5276], [31, 0x1c], [32, 7],
    [33, 5476], [34, 3881], [35, 0], [36, 0], [37, 0],
  ]);
  const readSnap = readDvsSnapshot({ wasm_get_dsp_field: (_s, id) => fakeFields.get(id) ?? 0 }, 0);
  assert.equal(readSnap.mode, DVS_MODE.PLAYING);
  assert.equal(readSnap.durations[0], 5476);

  const catOut = [];
  let stepped = 0;
  seedCwKeyerMemory1({
    wasm_cat_write_byte: (_s, b) => catOut.push(String.fromCharCode(b)),
    wasm_step_ms: (_s, ms) => { stepped += ms; return 0; },
    wasm_cat_read_byte: () => -1,
  }, 1);
  assert.equal(catOut.join(""), `EX04070;KM1${DEFAULT_CW_MEMORY_1}};`);
  assert.equal(stepped, 75);

  const micMeta = getControlInfo("mic", new Set(["voice-memory-repeat"]));
  assert.match(micMeta.label, /Microphone/i);
}

async function testWasmTriMcuAndJit() {
  const wasmBytes = fs.readFileSync(path.join(__dirname, "ft891sim.wasm"));
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const w = instance.exports;
  const mem = new Uint8Array(w.memory.buffer);

  // 1. Slim __wasm__ footprint checks
  const dspSize = w.wasm_dsp_board_sizeof();
  const boardSize = w.wasm_board_sizeof();
  assert.ok(dspSize > 500_000 && dspSize < 4_500_000, `expected slim ft891_dsp_board < 4.5 MiB, got ${dspSize}`);
  assert.ok(boardSize < 1_100_000, `expected slim ft891_board (pointer to dsp), got ${boardSize}`);
  assert.equal(w.wasm_dsp_l2_size(), 262144);
  assert.ok(w.__indirect_function_table instanceof WebAssembly.Table, "expected exported __indirect_function_table");
  assert.equal(WASM_TAIL_CALL_PROBE.length, 26);
  assert.equal(typeof supportsWasmTailCall(), "boolean");

  // Helper encoders for clean synthetic C674x test images
  const encNop = (n) => ((n - 1) & 0xf) << 13;
  const encMvk = (imm16, dst, side) => (((dst & 31) << 23) | ((imm16 & 0xffff) << 7) | 0x28 | ((side & 1) << 1)) >>> 0;
  const encMvkh = (hi16, dst, side) => (((dst & 31) << 23) | ((hi16 & 0xffff) << 7) | 0x68 | ((side & 1) << 1)) >>> 0;
  const encLdw = (base, u5, dst, y, s) =>
    (((dst & 31) << 23) | ((base & 31) << 18) | ((u5 & 31) << 13) | (1 << 9) | ((y & 1) << 7) | 0x64 | ((s & 1) << 1)) >>> 0;
  const encStw = (src, base, u5, y, s) =>
    (((src & 31) << 23) | ((base & 31) << 18) | ((u5 & 31) << 13) | (1 << 9) | ((y & 1) << 7) | 0x74 | ((s & 1) << 1)) >>> 0;

  const buildDat = (words, entry = 0x11800400) => {
    const payload = new Uint8Array(words.length * 4);
    const dvp = new DataView(payload.buffer);
    words.forEach((word, i) => dvp.setUint32(i * 4, word >>> 0, true));
    const totalLen = 12 + 8 + payload.length + 4;
    const out = new Uint8Array(totalLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, totalLen, true);
    dv.setUint32(8, entry, true);
    dv.setUint32(12, payload.length, true);
    dv.setUint32(16, entry, true);
    out.set(payload, 20);
    dv.setUint32(20 + payload.length, 0, true);
    let sum = 0;
    for (let i = 8; i < totalLen; i++) sum = (sum + out[i]) >>> 0;
    dv.setUint32(4, sum, true);
    return out;
  };

  // Synthetic C674x UART0 responder: polls RBR, stores byte to 0x11801000, replies [0x05, 0x02]
  const uartWords = [
    encMvk(0x2000, 0, 1), encMvkh(0x01c4, 0, 1),
    encMvk(0x0428, 4, 1), encMvkh(0x1180, 4, 1),
    encMvk(0x1000, 5, 1), encMvkh(0x1180, 5, 1),
    encMvk(0x0005, 3, 0), encMvk(0x0002, 4, 0),
    encNop(1), encNop(1),
    encLdw(0, 0, 1, 1, 0),
    encNop(4),
    ((4 << 29) | (1 << 28) | 0x00100362) >>> 0,
    encNop(5),
    encStw(1, 5, 0, 1, 0),
    encStw(3, 0, 0, 1, 0),
    encStw(4, 0, 0, 1, 0),
    0x00100362,
    encNop(5),
  ];
  const pair = buildSyntheticPair(0x55);
  const dat = buildDat(uartWords);

  // 2. Load Tri-MCU via .dat in slot 0 and run C99 interpreter baseline
  w.wasm_init(0);
  mem.set(pair.mainRom, w.wasm_main_flash_ptr(0));
  mem.set(pair.panelRom, w.wasm_panel_flash_ptr(0));
  mem.set(dat, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(0, dat.length), 1);
  w.wasm_reset(0);
  assert.equal(w.wasm_get_dsp_rt_field(0, 0), 1); // attached
  assert.equal(w.wasm_step_ms(0, 5), 0);
  const interpCyc = w.wasm_get_dsp_rt_field(0, 12);
  const interpPc = w.wasm_get_dsp_rt_field(0, 7);
  assert.ok(interpCyc >= 5 * 368640);
  assert.equal(w.wasm_get_dsp_rt_field(0, 26), 1); // uart_rx_count
  assert.equal(w.wasm_get_dsp_rt_field(0, 27), 2); // uart_tx_count
  assert.equal(w.wasm_read_dsp_l2(0, 0x11801000), 0xf0);
  assert.equal(w.wasm_get_dsp_field(0, 2), 1); // link_ready

  // 3. Reject corrupt .dat
  const badDat = new Uint8Array(dat);
  badDat[20] ^= 0xff;
  mem.set(badDat, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(0, badDat.length), 0);

  // 4. Reload valid .dat, warm up cache, attach WASM JIT, and verify bit-exact parity!
  mem.set(dat, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(0, dat.length), 1);
  w.wasm_reset(0);
  // Step 1 ms so interpreter populates pkt_cache, then compile & attach JIT from cache
  assert.equal(w.wasm_step_ms(0, 1), 0);
  const jitRes = await compileAndAttachWasmJit(w, { fromCache: true });
  if (supportsWasmTailCall()) {
    assert.equal(jitRes.attached, true, `expected JIT attach, got reason=${jitRes.reason}`);
    assert.ok(jitRes.pkt_count > 0);
    assert.equal(w.wasm_get_dsp_rt_field(0, 4), 1); // aot_active
    // Reset & step full 5 ms under JIT to verify exact cycle & PC parity vs interpreter
    w.wasm_reset(0);
    w.wasm_enable_aot(1);
    assert.equal(w.wasm_step_ms(0, 5), 0);
    assert.equal(w.wasm_get_dsp_rt_field(0, 12), interpCyc, "WASM JIT cycle parity");
    assert.equal(w.wasm_get_dsp_rt_field(0, 7), interpPc, "WASM JIT PC parity");
    assert.equal(w.wasm_read_dsp_l2(0, 0x11801000), 0xf0);
    assert.equal(w.wasm_get_dsp_field(0, 2), 1);
    detachWasmJit(w);
    assert.equal(w.wasm_get_dsp_rt_field(0, 4), 0);
  } else {
    assert.equal(jitRes.attached, false);
    assert.equal(jitRes.reason, "wasm-tail-call-unsupported");
  }

  // Graceful fallback when export table is absent
  const noTableRes = await compileAndAttachWasmJit({ ...w, __indirect_function_table: undefined });
  assert.equal(noTableRes.attached, false);
  assert.equal(noTableRes.reason, "missing-wasm-jit-exports");

  // 5. FP status flag parity (INTSP, ADDSP, MPYSP inexact -> FADCR / FMCR = 0x80) across C99 & WASM JIT
  const encFp = (op10, s1, s2, dst, side = 0, x = 0) =>
    (((dst & 31) << 23) | ((s2 & 31) << 18) | ((s1 & 31) << 13) | ((x & 1) << 12) | op10 | ((side & 1) << 1)) >>> 0;
  const readDspCtrl = (ctrlIdx) => {
    const dv = new DataView(w.memory.buffer);
    return dv.getUint32(w.wasm_cpu_ptr() + w.wasm_offset(1) + ctrlIdx * 4, true);
  };
  const readDspGpr = (regIdx) => {
    const dv = new DataView(w.memory.buffer);
    return dv.getUint32(w.wasm_cpu_ptr() + w.wasm_offset(0) + regIdx * 4, true);
  };
  const verifyFpCase = async (label, words, expectedReg, expectedVal, ctrlIdx, expectedCtrl) => {
    const fpDat = buildDat(words);
    mem.set(fpDat, w.wasm_dsp_dat_ptr());
    assert.equal(w.wasm_load_dsp_dat(0, fpDat.length), 1, `${label}: load`);
    w.wasm_reset(0);
    assert.equal(w.wasm_step_ms(0, 1), 0, `${label}: interp step`);
    assert.equal(readDspGpr(expectedReg), expectedVal, `${label}: interp gpr`);
    assert.equal(readDspCtrl(ctrlIdx), expectedCtrl, `${label}: interp ctrl`);
    if (supportsWasmTailCall()) {
      w.wasm_reset(0);
      const fpJit = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
      assert.equal(fpJit.attached, true, `${label}: jit attach`);
      assert.equal(w.wasm_step_ms(0, 1), 0, `${label}: jit step`);
      assert.equal(readDspGpr(expectedReg), expectedVal, `${label}: jit gpr parity`);
      assert.equal(readDspCtrl(ctrlIdx), expectedCtrl, `${label}: jit ctrl flag parity`);
      detachWasmJit(w);
    }
  };
  // INTSP.L1 0x10000001 -> 0x4d800000 + FADCR |= 0x80 (spin with B.S1 $+0; NOP 5)
  await verifyFpCase("INTSP inexact", [
    encMvk(0x0001, 0, 0), encMvkh(0x1000, 0, 0),
    encFp(0x0958, 0, 0, 2), encNop(5), 0x00000010, encNop(5),
  ], 2, 0x4d800000, 27, 0x80);
  // ADDSP.L1 1.0f + 2^-24 -> 0x3f800000 + FADCR |= 0x80
  await verifyFpCase("ADDSP inexact", [
    encMvk(0x0000, 3, 0), encMvkh(0x3f80, 3, 0),
    encMvk(0x0000, 4, 0), encMvkh(0x3380, 4, 0),
    encFp(0x0218, 3, 4, 6), encNop(5), 0x00000010, encNop(5),
  ], 6, 0x3f800000, 27, 0x80);
  // MPYSP.M1 (1 + 2^-23)^2 -> 0x3f800002 + FMCR |= 0x80
  await verifyFpCase("MPYSP inexact", [
    encMvk(0x0001, 7, 0), encMvkh(0x3f80, 7, 0),
    encFp(0x0e00, 7, 7, 8), encNop(5), 0x00000010, encNop(5),
  ], 8, 0x3f800002, 29, 0x80);
  // Dual-side MPYSP.M1 + MPYSP.M2 must compose FMCR |= 0x80 | 0x00800000 (not overwrite!)
  await verifyFpCase("MPYSP dual-side FMCR compose", [
    encMvk(0x0001, 7, 0), encMvkh(0x3f80, 7, 0),
    encMvk(0x0001, 7, 1), encMvkh(0x3f80, 7, 1),
    encFp(0x0e00, 7, 7, 8, 0), encNop(5),
    encFp(0x0e00, 7, 7, 8, 1), encNop(5),
    // Run one more MPYSP.M1 after both INEX bits are set to exercise the native f32 fast path
    encFp(0x0e00, 7, 7, 9, 0), encNop(5),
    0x00000010, encNop(5),
  ], 9, 0x3f800002, 29, 0x00800080);
  // Dual-side ADDSP.L1 + ADDSP.L2 must compose FADCR |= 0x80 | 0x00800000
  await verifyFpCase("ADDSP dual-side FADCR compose", [
    encMvk(0x0000, 3, 0), encMvkh(0x3f80, 3, 0),
    encMvk(0x0000, 4, 0), encMvkh(0x3380, 4, 0),
    encMvk(0x0000, 3, 1), encMvkh(0x3f80, 3, 1),
    encMvk(0x0000, 4, 1), encMvkh(0x3380, 4, 1),
    encFp(0x0218, 3, 4, 6, 0), encNop(5),
    encFp(0x0218, 3, 4, 6, 1), encNop(5),
    encFp(0x0218, 3, 4, 5, 0), encNop(5),
    0x00000010, encNop(5),
  ], 5, 0x3f800000, 27, 0x00800080);
  // 32-bit LDNDW / STNDW unaligned lift parity under AMR == 0
  if (supportsWasmTailCall()) {
    // LDNDW.D1T1 *+A4(2), A7:A6  -> low3=1, bit8=1, op=2, mode=1(+off), y=0, s=0, rd=6 (scale=0 -> byte offset 2)
    const encLdndwByte = (base, off, dstPair) =>
      (((dstPair & 0x1e) << 23) | ((base & 31) << 18) | ((off & 31) << 13) | (1 << 9) | (1 << 8) | (2 << 4) | (1 << 2)) >>> 0;
    // STNDW.D1T1 A7:A6, *+A5(2)  -> low3=5, bit8=1, op=7, mode=1(+off), y=0, s=0, rd=6 (scale=0 -> byte offset 2)
    const encStndwByte = (srcPair, base, off) =>
      (((srcPair & 0x1e) << 23) | ((base & 31) << 18) | ((off & 31) << 13) | (1 << 9) | (1 << 8) | (7 << 4) | (5 << 2)) >>> 0;
    const ndwWords = [
      encMvk(0x1000, 4, 0), encMvkh(0x1180, 4, 0),
      encMvk(0x1010, 5, 0), encMvkh(0x1180, 5, 0),
      encLdndwByte(4, 2, 6), encNop(5),
      encStndwByte(6, 5, 2), encNop(5),
      0x00000010, encNop(5),
    ];
    const ndwDat = buildDat(ndwWords);
    const l2View = new Uint8Array(w.memory.buffer, w.wasm_dsp_l2_ptr(), w.wasm_dsp_l2_size());
    const runNdw = async (useJit) => {
      mem.set(ndwDat, w.wasm_dsp_dat_ptr());
      assert.equal(w.wasm_load_dsp_dat(0, ndwDat.length), 1);
      w.wasm_reset(0);
      for (let i = 0; i < 8; i++) l2View[0x1002 + i] = 0x11 + i * 0x11;
      for (let i = 0; i < 16; i++) l2View[0x1010 + i] = 0;
      if (useJit) {
        const jr = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
        assert.equal(jr.attached, true);
      }
      assert.equal(w.wasm_step_ms(0, 1), 0);
      const out = { a6: readDspGpr(6), a7: readDspGpr(7), dst: Array.from(l2View.slice(0x1012, 0x101a)) };
      if (useJit) detachWasmJit(w);
      return out;
    };
    const ndwInt = await runNdw(false);
    const ndwJit = await runNdw(true);
    assert.deepEqual(ndwJit, ndwInt, "32-bit LDNDW/STNDW lift parity");
    assert.equal(ndwJit.a6, 0x44332211);
    assert.equal(ndwJit.a7, 0x88776655);

    // SPINT parity: exact, negative ties-to-even inexact -> FADCR |= 0x80, fast-path after INEX set, and overflow fallback
    await verifyFpCase("SPINT exact 42.0f", [
      encMvk(0x0000, 3, 0), encMvkh(0x4228, 3, 0), // 42.0f
      encFp(0x0158, 0, 3, 6, 0), encNop(5), 0x00000010, encNop(5),
    ], 6, 42, 27, 0);
    await verifyFpCase("SPINT ties-to-even inexact + fast-path follow-up", [
      encMvk(0x0000, 3, 0), encMvkh(0xc020, 3, 0), // -2.5f -> -2 (ties-to-even), FADCR |= 0x80
      encFp(0x0158, 0, 3, 6, 0), encNop(5),
      encMvk(0x0000, 4, 0), encMvkh(0xbfc0, 4, 0), // -1.5f -> -2 (ties-to-even via fast path!)
      encFp(0x0158, 0, 4, 7, 0), encNop(5),
      0x00000010, encNop(5),
    ], 7, 0xfffffffe, 27, 0x80);
    await verifyFpCase("SPINT overflow 2^31 fallback", [
      encMvk(0x0000, 3, 0), encMvkh(0x4f00, 3, 0), // 2^31 -> 0x7fffffff + FADCR |= 0xc0
      encFp(0x0158, 0, 3, 6, 0), encNop(5), 0x00000010, encNop(5),
    ], 6, 0x7fffffff, 27, 0xc0);

    // Lifted .D scaled address ops (ADDAW/SUBAW/ADDAD), OR.S imm (0x08f0), and 4-cycle MVD parity
    const encAddaS = (op12, r1, r2, rd, side = 0) =>
      (((rd & 31) << 23) | ((r2 & 31) << 18) | ((r1 & 31) << 13) | (1 << 12) | op12 | ((side & 1) << 1)) >>> 0;
    const encOrSImm = (scst5, r2, rd, side = 0, x = 0) =>
      (((rd & 31) << 23) | ((r2 & 31) << 18) | ((scst5 & 31) << 13) | ((x & 1) << 12) | 0x08f0 | ((side & 1) << 1)) >>> 0;
    const encMvd = (r2, rd, side = 0, x = 0) =>
      (((rd & 31) << 23) | ((r2 & 31) << 18) | (0x1a << 13) | ((x & 1) << 12) | 0x00f0 | ((side & 1) << 1)) >>> 0;
    const liftWords = [
      encMvk(0x1000, 1, 0),                  // A1 = 0x1000
      encMvk(5, 2, 0),                       // A2 = 5
      encAddaS(0x0c40, 2, 1, 3, 0),          // ADDAW A1, A2, A3 -> 0x1000 + 20 = 0x1014
      encAddaS(0x0cc0, 2, 3, 4, 0),          // SUBAW A3, A2, A4 -> 0x1014 - 20 = 0x1000
      encAddaS(0x0e40, 2, 1, 5, 0),          // ADDAD A1, A2, A5 -> 0x1000 + 40 = 0x1028
      encOrSImm(-4 & 31, 2, 6, 0),           // OR.S -4, A2, A6  -> 0xfffffffc | 5 = 0xfffffffd
      encMvk(0x1111, 7, 0),                  // A7 = 0x1111 (initial)
      encMvk(0x2222, 8, 0),                  // A8 = 0x2222 (MVD source)
      encMvd(8, 7, 0),                       // MVD A8, A7 (lands 4 cycles later)
      encOrSImm(0, 7, 9, 0),                 // A9 reads A7 1 cycle later -> MUST still see 0x1111!
      encNop(4),                             // wait for MVD to land
      encOrSImm(0, 7, 10, 0),                // A10 reads A7 after delay -> MUST see 0x2222!
      0x00000210, encNop(5),                 // B.S1 0x11800430 (self-spin at idx 12)
    ];
    const liftDat = buildDat(liftWords);
    const runLift = async (useJit) => {
      mem.set(liftDat, w.wasm_dsp_dat_ptr());
      assert.equal(w.wasm_load_dsp_dat(0, liftDat.length), 1);
      w.wasm_reset(0);
      let cold32Calls = 0;
      if (useJit) {
        const wrapped = Object.create(null);
        for (const k of Object.keys(w)) {
          wrapped[k] = k === "rt_exec_cold32" ? (...a) => { cold32Calls++; return w[k](...a); } : w[k];
        }
        const jr = await compileAndAttachWasmJit(wrapped, { entryPc: 0x11800400, fromCache: false });
        assert.equal(jr.attached, true);
      }
      assert.equal(w.wasm_step_ms(0, 1), 0);
      const out = {
        a3: readDspGpr(3), a4: readDspGpr(4), a5: readDspGpr(5),
        a6: readDspGpr(6), a7: readDspGpr(7), a9: readDspGpr(9), a10: readDspGpr(10),
        cold32Calls,
      };
      if (useJit) detachWasmJit(w);
      return out;
    };
    const liftInt = await runLift(false);
    const liftJit = await runLift(true);
    assert.deepEqual(
      { a3: liftJit.a3, a4: liftJit.a4, a5: liftJit.a5, a6: liftJit.a6, a7: liftJit.a7, a9: liftJit.a9, a10: liftJit.a10 },
      { a3: liftInt.a3, a4: liftInt.a4, a5: liftInt.a5, a6: liftInt.a6, a7: liftInt.a7, a9: liftInt.a9, a10: liftInt.a10 },
      "lifted ADDAW/SUBAW/ADDAD/OR.S/MVD parity"
    );
    assert.equal(liftJit.a3, 0x1014);
    assert.equal(liftJit.a4, 0x1000);
    assert.equal(liftJit.a5, 0x1028);
    assert.equal(liftJit.a6, 0xfffffffd);
    assert.equal(liftJit.a9, 0x1111, "MVD must not land before 4-cycle delay");
    assert.equal(liftJit.a10, 0x2222, "MVD must land after 4-cycle delay");
    assert.equal(liftJit.cold32Calls, 0, "lifted ADDAW/SUBAW/ADDAD/OR.S/MVD must not call rt_exec_cold32");

    // Unrolled scalar SPLOOP (ii=2, ADDSP lat=4 -> unroll=2) with odd ILC=5 exercising
    // hoisted S_INEX_OK, 1x phased remainder/final tail, and inline slow WB commit (FADCR + ILC/PIPE_ILC)
    const encMvcToCtrl = (src2B, crfDst, crhi = 0) =>
      (((crfDst & 31) << 23) | ((src2B & 31) << 18) | ((crhi & 31) << 13) | 0x03a2) >>> 0;
    const encSploop = (ii) => ((((ii - 1) & 31) << 23) | 0x00038000) >>> 0;
    const encSpkernel = (kfstg = 0) => (((kfstg & 63) << 22) | 0x00034000) >>> 0;
    const sploopTailWords = [
      encMvk(0x0000, 3, 0), encMvkh(0x3f80, 3, 0), // A3 = 1.0f
      encMvk(0x0000, 4, 0), encMvkh(0x3380, 4, 0), // A4 = 2^-24 (inexact when added to 1.0f -> sets FADCR.INEX)
      encMvk(0x0000, 5, 0), encMvkh(0x4000, 5, 0), // A5 = 2.0f (accumulator)
      encFp(0x0218, 3, 4, 6, 0), encNop(5),        // prime FADCR.INEX = 0x80 via inline slow WB commit!
      encMvk(5, 0, 1),                             // B0 = 5 (odd ILC for unroll=2 -> 2x scalar + 1x phased tail + final iter)
      encMvcToCtrl(0, 13, 0),                      // MVC B0, ILC (schedules ILC + PIPE_ILC slow WB!)
      encNop(4),
      encSploop(2),                                // SPLOOP 2 (ii=2)
      encFp(0x0218, 5, 3, 5, 0),                   // ph0: ADDSP A5, A3, A5 (lat=4 -> unroll=2, effIi=4)
      encNop(1),                                   // ph1: NOP
      encSpkernel(0),                              // SPKERNEL
      encNop(5),
      0x00000010, encNop(5),
    ];
    const sploopTailDat = buildDat(sploopTailWords);
    const runSploopTail = async (useJit) => {
      mem.set(sploopTailDat, w.wasm_dsp_dat_ptr());
      assert.equal(w.wasm_load_dsp_dat(0, sploopTailDat.length), 1);
      w.wasm_reset(0);
      let slowWbCalls = 0;
      if (useJit) {
        const wrapped = Object.create(null);
        for (const k of Object.keys(w)) {
          wrapped[k] = k === "rt_commit_wb_slow" ? (...a) => { slowWbCalls++; return w[k](...a); } : w[k];
        }
        const jr = await compileAndAttachWasmJit(wrapped, { entryPc: 0x11800400, fromCache: false });
        assert.equal(jr.attached, true);
        assert.ok(jr.scalar_sploops >= 1, "ii=2 ADDSP SPLOOP must compile as scalar SPLOOP");
      }
      assert.equal(w.wasm_step_ms(0, 1), 0);
      const out = {
        a5: readDspGpr(5),
        a6: readDspGpr(6),
        fadcr: readDspCtrl(27),
        ilc: readDspCtrl(18),
        slowWbCalls,
      };
      if (useJit) detachWasmJit(w);
      return out;
    };
    const spTailInt = await runSploopTail(false);
    const spTailJit = await runSploopTail(true);
    assert.deepEqual(
      { a5: spTailJit.a5, a6: spTailJit.a6, fadcr: spTailJit.fadcr, ilc: spTailJit.ilc },
      { a5: spTailInt.a5, a6: spTailInt.a6, fadcr: spTailInt.fadcr, ilc: spTailInt.ilc },
      "unrolled ii=2 SPLOOP with odd ILC=5 phased tail & hoisted INEX must match interpreter bit-for-bit"
    );
    assert.equal(spTailJit.fadcr, 0x80, "inline slow WB commit must preserve FADCR.INEX");
    assert.equal(spTailJit.slowWbCalls, 0, "FADCR/ILC/PIPE_ILC slow WB slots must commit inline without rt_commit_wb_slow");
  }

  // 5b. Self-modifying L2 write under WASM JIT invalidates BOTH JIT and interpreter packet cache
  if (supportsWasmTailCall()) {
    const mvk1A2 = encMvk(1, 2, 0);
    const mvk2A2 = encMvk(2, 2, 0);
    const smcWords = [
      encMvk(0x0420, 0, 1), encMvkh(0x1180, 0, 1), // 0..1: B0 = 0x11800420 (target insn)
      encMvk(0x1000, 5, 1), encMvkh(0x1180, 5, 1), // 2..3: B5 = 0x11801000 (trigger flag)
      encMvk(mvk2A2 & 0xffff, 3, 0), encMvkh((mvk2A2 >>> 16) & 0xffff, 3, 0), // 4..5: A3 = MVK 2, A2
      encMvk(0x0420, 4, 1), encMvkh(0x1180, 4, 1), // 6..7: B4 = 0x11800420 (loop head)
      // 8 (0x11800420): target instruction overwritten by STW below
      mvk1A2,
      encLdw(5, 0, 1, 1, 0), // 9: A1 = *(0x11801000)
      encNop(4),             // 10
      // 11: [A1] STW.D2T1 A3, *+B0(0)  (pred_reg=A1 -> creg=4, z=0)
      ((4 << 29) | encStw(3, 0, 0, 1, 0)) >>> 0,
      0x00100362,            // 12: B.S2 B4 (loop back to 0x11800420)
      encNop(5),             // 13
    ];
    const smcDat = buildDat(smcWords);
    mem.set(smcDat, w.wasm_dsp_dat_ptr());
    assert.equal(w.wasm_load_dsp_dat(0, smcDat.length), 1);
    w.wasm_reset(0);
    // Warm up interpreter packet cache while trigger flag == 0 (A2 stays 1)
    assert.equal(w.wasm_step_ms(0, 1), 0);
    assert.equal(readDspGpr(2), 1);
    // Compile & attach WASM JIT from the warmed interpreter packet cache
    const smcJit = await compileAndAttachWasmJit(w, { fromCache: true });
    assert.equal(smcJit.attached, true);
    // Arm trigger flag in L2 RAM so JIT executes the self-modifying STW onto 0x11800420
    const l2Dv = new DataView(w.memory.buffer, w.wasm_dsp_l2_ptr(), 0x40000);
    l2Dv.setUint32(0x1000, 1, true);
    assert.equal(w.wasm_step_ms(0, 1), 0);
    // Both JIT and interpreter packet cache must have invalidated, executing MVK 2, A2!
    assert.equal(w.wasm_get_dsp_rt_field(0, 4), 0, "SMC must disable stale WASM JIT");
    assert.equal(readDspGpr(2), 2, "SMC must invalidate interpreter pkt_cache too");
    detachWasmJit(w);

    // 5c. Self-modifying L2 write occurring WHILE async WebAssembly.compile() is pending
    // must abort stale JIT attachment and keep executing the modified instruction.
    mem.set(smcDat, w.wasm_dsp_dat_ptr());
    assert.equal(w.wasm_load_dsp_dat(0, smcDat.length), 1);
    w.wasm_reset(0);
    assert.equal(w.wasm_step_ms(0, 1), 0);
    assert.equal(readDspGpr(2), 1);
    const origCompile = WebAssembly.compile;
    let injectedSmc = false;
    WebAssembly.compile = async (bytes) => {
      if (!injectedSmc) {
        injectedSmc = true;
        // Simulate tickLoop advancing the C99 interpreter and executing the SMC write
        // while async JIT compilation is in flight.
        const l2PendingDv = new DataView(w.memory.buffer, w.wasm_dsp_l2_ptr(), 0x40000);
        l2PendingDv.setUint32(0x1000, 1, true);
        assert.equal(w.wasm_step_ms(0, 1), 0);
      }
      return origCompile.call(WebAssembly, bytes);
    };
    let pendingSmcRes;
    try {
      pendingSmcRes = await compileAndAttachWasmJit(w, { fromCache: true });
    } finally {
      WebAssembly.compile = origCompile;
    }
    assert.equal(injectedSmc, true);
    assert.equal(pendingSmcRes.attached, false, "SMC during pending compile must not attach stale JIT");
    assert.equal(pendingSmcRes.aborted, true);
    assert.equal(pendingSmcRes.reason, "smc-during-compile");
    assert.equal(w.wasm_get_dsp_rt_field(0, 4), 0, "AOT must stay disabled after pending-compile SMC");
    assert.equal(readDspGpr(2), 2, "modified instruction must execute on interpreter");
    detachWasmJit(w);
  }

  // 6. DVS EMIFA NOR guard trips in WASM Tri-MCU mode (even after JIT compile)
  const dvsWords = [
    encMvk(0x0000, 0, 1),
    encMvkh(0x6200, 0, 1),
    encMvk(0x00aa, 0, 0),
    encStw(0, 0, 0, 1, 0),
    0x0001e000,
  ];
  const dvsDat = buildDat(dvsWords);
  mem.set(dvsDat, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(0, dvsDat.length), 1);
  w.wasm_reset(0);
  if (supportsWasmTailCall()) {
    const dvsJit = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
    assert.equal(dvsJit.attached, true);
  }
  assert.equal(w.wasm_step_ms(0, 1), -1);
  assert.equal(w.wasm_get_dsp_rt_field(0, 6), 2); // FT891_DSP_GUARD_EMIFA_NOR
  assert.equal(w.wasm_get_dsp_rt_field(0, 24), 1); // emifa_writes

  // 6. Detach returns slot 0 cleanly to dual-MCU mock mode
  detachWasmJit(w);
  w.wasm_detach_dsp(0);
  assert.equal(w.wasm_get_dsp_rt_field(0, 0), 0);
  w.wasm_reset(0);
  assert.equal(w.wasm_step_ms(0, 2), 0);

  // 7. Compare-mode dual-slot isolation: slot 0 on dsp_mock, slot 1 on real C6746 + WASM JIT
  const pair0 = buildSyntheticPair(0x33);
  const pair1 = buildSyntheticPair(0xcc);
  w.wasm_init(0);
  mem.set(pair0.mainRom, w.wasm_main_flash_ptr(0));
  mem.set(pair0.panelRom, w.wasm_panel_flash_ptr(0));
  w.wasm_reset(0);

  w.wasm_init(1);
  mem.set(pair1.mainRom, w.wasm_main_flash_ptr(1));
  mem.set(pair1.panelRom, w.wasm_panel_flash_ptr(1));
  mem.set(dat, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(1, dat.length), 1);
  w.wasm_reset(1);

  assert.equal(w.wasm_get_dsp_rt_field(0, 0), 0, "compare slot 0 stays on dsp_mock");
  assert.equal(w.wasm_get_dsp_rt_field(1, 0), 1, "compare slot 1 owns real C6746 DSP");
  assert.equal(w.wasm_step_ms(0, 2), 0);
  assert.equal(w.wasm_step_ms(1, 2), 0);
  assert.ok(w.wasm_get_dsp_rt_field(1, 34) > 0, "pkt_cache_count exposed via field 34");
  assert.equal(mem[w.wasm_lcd_ptr(0)], 0x33);
  assert.equal(mem[w.wasm_lcd_ptr(1)], 0xcc);

  if (supportsWasmTailCall()) {
    // Aborted compile must leave AOT detached and not overwrite table
    const aborted = await compileAndAttachWasmJit(w, { fromCache: true, shouldAbort: () => true });
    assert.equal(aborted.attached, false);
    assert.equal(aborted.aborted, true);
    assert.equal(w.wasm_get_dsp_rt_field(1, 4), 0);

    // Normal attach + double-buffered non-detaching hot-swap recompile
    const cmpJit = await compileAndAttachWasmJit(w, { fromCache: true });
    assert.equal(cmpJit.attached, true);
    assert.equal(w.wasm_get_dsp_rt_field(1, 4), 1);
    assert.equal(w.wasm_step_ms(0, 2), 0);
    assert.equal(w.wasm_step_ms(1, 2), 0);

    // Verify active JIT stays live (aot_active === 1) while a recompile is in flight
    const origCompileHot = WebAssembly.compile;
    let sawLiveDuringRecompile = false;
    WebAssembly.compile = async (bytes) => {
      if (w.wasm_get_dsp_rt_field(1, 4) === 1) {
        assert.equal(w.wasm_step_ms(1, 1), 0);
        sawLiveDuringRecompile = w.wasm_get_dsp_rt_field(1, 4) === 1;
      }
      return origCompileHot.call(WebAssembly, bytes);
    };
    let reCmpJit;
    try {
      reCmpJit = await compileAndAttachWasmJit(w, { fromCache: true });
    } finally {
      WebAssembly.compile = origCompileHot;
    }
    assert.equal(sawLiveDuringRecompile, true, "live JIT bank must remain active during async recompile");
    assert.equal(reCmpJit.attached, true);
    assert.equal(w.wasm_step_ms(1, 2), 0);
    detachWasmJit(w);
  }
  w.wasm_detach_dsp(1);

  // 8. Pure L2-RAM polling self-loop fast-forward parity (C99 interpreter vs. WASM JIT)
  if (supportsWasmTailCall()) {
    // 0x11800400: MVK 0x2000, A0; MVKH 0x11800000, A0;
    // 0x11800408 (loop): LDW *+A0(0), A1; NOP 4; [!A1] B +2 (0x11800408); NOP 5
    const encBImmPred = (creg, z, disp21, s = 0) =>
      (((creg & 7) << 29) | ((z & 1) << 28) | ((disp21 & 0x1fffff) << 7) | 0x10 | ((s & 1) << 1)) >>> 0;
    const pollWords = [
      encMvk(0x2000, 0, 0),
      encMvkh(0x1180, 0, 0),
      encLdw(0, 0, 1, 0, 0),
      encNop(4),
      encBImmPred(4, 1, 2, 0), // creg=4 (A1), z=1 ([!A1]), PCE1=0x11800400 + (2<<2) = 0x11800408
      encNop(5),
    ];
    const pollDat = buildDat(pollWords);
    const runPoll = async (withJit) => {
      w.wasm_init(0);
      mem.set(pair0.mainRom, w.wasm_main_flash_ptr(0));
      mem.set(pair0.panelRom, w.wasm_panel_flash_ptr(0));
      mem.set(pollDat, w.wasm_dsp_dat_ptr());
      assert.equal(w.wasm_load_dsp_dat(0, pollDat.length), 1);
      w.wasm_reset(0);
      // Warm 1 ms on C99 to populate packet cache, or run directly
      assert.equal(w.wasm_step_ms(0, 1), 0);
      if (withJit) {
        const res = await compileAndAttachWasmJit(w, { fromCache: true });
        assert.equal(res.attached, true);
      }
      assert.equal(w.wasm_step_ms(0, 2), 0);
      const out = {
        pc: w.wasm_get_dsp_rt_field(0, 7) >>> 0,
        cycLo: w.wasm_get_dsp_rt_field(0, 12) >>> 0,
        cycHi: w.wasm_get_dsp_rt_field(0, 13) >>> 0,
        actLo: w.wasm_get_dsp_rt_field(0, 14) >>> 0,
        actHi: w.wasm_get_dsp_rt_field(0, 15) >>> 0,
        a0: readDspGpr(0),
        a1: readDspGpr(1),
      };
      detachWasmJit(w);
      w.wasm_detach_dsp(0);
      return out;
    };
    const c99Out = await runPoll(false);
    const jitOut = await runPoll(true);
    assert.deepEqual(jitOut, c99Out, "pure self-loop fast-forward must match C99 interpreter bit-for-bit");

    // 8b. Pending writeback on loop entry must NOT fast-forward across live-in mutation
    // Self-contained L2 setup so DRST reload preserves memory:
    //   [0x11802000] = 0x11802008, [0x11802004] = 0, [0x11802008] = 1
    //   0x11800424: LDW *+A2(0), A0 (5-cycle delayed writeback to live-in A0!)
    //   0x11800428 (loop, PCE1=0x11800420, disp=2 -> 0x11800428):
    //               LDW *+A0(0), A1; NOP 4; [!A1] B +2; NOP 5; IDLE
    const wbPollWords = [
      encMvk(0x2008, 3, 0),      // 0x11800400: A3 = 0x11802008
      encMvkh(0x1180, 3, 0),     // 0x11800404
      encMvk(0x2000, 2, 0),      // 0x11800408: A2 = 0x11802000
      encMvkh(0x1180, 2, 0),     // 0x1180040c
      encStw(3, 2, 0, 0, 0),     // 0x11800410: [0x11802000] = 0x11802008
      encMvk(1, 4, 0),           // 0x11800414: A4 = 1
      encStw(4, 3, 0, 0, 0),     // 0x11800418: [0x11802008] = 1
      encMvk(0x2004, 0, 0),      // 0x1180041c: A0 = 0x11802004
      encMvkh(0x1180, 0, 0),     // 0x11800420 (PCE1 = 0x11800420)
      encLdw(2, 0, 0, 0, 0),     // 0x11800424: LDW *+A2(0), A0 (lands during iter 1)
      encLdw(0, 0, 1, 0, 0),     // 0x11800428: loop entry -> LDW *+A0(0), A1
      encNop(4),                 // 0x1180042c
      encBImmPred(4, 1, 2, 0),   // 0x11800430: [!A1] B 0x11800428
      encNop(5),                 // 0x11800434
      encMvk(0x5555, 5, 0),      // 0x11800438: sentinel A5 = 0x5555 (reached only if loop exits!)
      encBImmPred(0, 0, 7, 0),   // 0x1180043c: unconditional B 0x1180043c (clean exit spin)
      encNop(5),                 // 0x11800440
    ];
    const wbPollDat = buildDat(wbPollWords);
    const runWbPoll = async (withJit) => {
      w.wasm_init(0);
      mem.set(pair0.mainRom, w.wasm_main_flash_ptr(0));
      mem.set(pair0.panelRom, w.wasm_panel_flash_ptr(0));
      mem.set(wbPollDat, w.wasm_dsp_dat_ptr());
      assert.equal(w.wasm_load_dsp_dat(0, wbPollDat.length), 1);
      w.wasm_reset(0);
      if (withJit) {
        const res = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
        assert.equal(res.attached, true);
      }
      assert.equal(w.wasm_step_ms(0, 1), 0);
      const out = {
        pc: w.wasm_get_dsp_rt_field(0, 7) >>> 0,
        a0: readDspGpr(0),
        a1: readDspGpr(1),
        a5: readDspGpr(5),
        actLo: w.wasm_get_dsp_rt_field(0, 14) >>> 0,
      };
      detachWasmJit(w);
      w.wasm_detach_dsp(0);
      return out;
    };
    const wbC99 = await runWbPoll(false);
    const wbJit = await runWbPoll(true);
    assert.equal(wbC99.a0, 0x11802008);
    assert.equal(wbC99.a1, 1);
    assert.equal(wbC99.a5, 0x5555, "delayed writeback to A0 must exit loop and reach sentinel");
    assert.deepEqual(wbJit, wbC99, "pending writeback on pure self-loop entry must match C99 bit-for-bit");

    // 9. Live JIT inline store must watch newly-staged higher-offset code pages during hot recompile
    // Active JIT at 0x11800400 (page 2, maxCodeOff=0x600) repeatedly stores to 0x11800c00 (page 6).
    const smcLoopWords = [
      encMvk(0x0c00, 0, 0),
      encMvkh(0x1180, 0, 0),
      encMvk(0x1234, 1, 0),
      encStw(1, 0, 0, 0, 0),    // STW A1, *+A0(0) -> writes 0x11800c00
      encBImmPred(0, 0, 3, 0),  // unconditional B +3 -> 0x1180040c
      encNop(5),
    ];
    const smcDat = buildDat(smcLoopWords);
    w.wasm_init(0);
    mem.set(pair0.mainRom, w.wasm_main_flash_ptr(0));
    mem.set(pair0.panelRom, w.wasm_panel_flash_ptr(0));
    mem.set(smcDat, w.wasm_dsp_dat_ptr());
    assert.equal(w.wasm_load_dsp_dat(0, smcDat.length), 1);
    w.wasm_reset(0);
    // Write a non-zero NOP instruction at 0x11800c00 so static discovery at 0x11800c00 discovers page 6
    const l2View = new DataView(w.memory.buffer, w.wasm_dsp_l2_ptr(), 0x40000);
    l2View.setUint32(0x0c00, encNop(1), true);
    l2View.setUint32(0x0c04, encBImmPred(0, 0, 0, 0), true); // B +0 (self-loop at 0x11800c00)
    l2View.setUint32(0x0c08, encNop(5), true);

    const activeJit = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
    assert.equal(activeJit.attached, true);
    assert.equal(activeJit.max_code_off, 0x600, "initial active JIT covers only page 2");

    // Start hot recompile targeting page 6 (0x11800c00); while compile is in flight, step live JIT
    // so its inline STW writes to 0x11800c00. Live JIT must catch the staged page write!
    const origCompileSmc = WebAssembly.compile;
    let liveActiveDuringStep = false;
    let genBefore = 0;
    let genAfter = 0;
    WebAssembly.compile = async (bytes) => {
      genBefore = w.wasm_get_aot_code_gen() >>> 0;
      assert.equal(w.wasm_step_ms(0, 1), 0);
      genAfter = w.wasm_get_aot_code_gen() >>> 0;
      liveActiveDuringStep = w.wasm_get_dsp_rt_field(0, 4) === 1;
      return origCompileSmc.call(WebAssembly, bytes);
    };
    let stagedRes;
    try {
      stagedRes = await compileAndAttachWasmJit(w, { entryPc: 0x11800c00, fromCache: false });
    } finally {
      WebAssembly.compile = origCompileSmc;
    }
    assert.ok(genAfter > genBefore, "live JIT store to higher-offset staged page must bump aot_code_gen");
    assert.equal(liveActiveDuringStep, true, "staged-only SMC must keep active JIT bank live");
    assert.equal(stagedRes.aborted, true);
    assert.equal(stagedRes.reason, "smc-during-compile");
    assert.equal(stagedRes.attached, true);
    detachWasmJit(w);
    w.wasm_detach_dsp(0);

    // 10. Regression test for C674xWbSlot.port_mask clearing across JIT/interpreter handoff.
    // Interpreter executes LDW -> B1 (sets WB_PORT_LD2=0x200 in wb[k].port_mask) in a delay slot
    // before branching into JIT code, where JIT FN.commit_wb commits wb[k]. Every retired slot
    // (count === 0) MUST have port_mask === 0 so subsequent interpreter schedules never hit
    // false FaultPipeline (#8) when the 16-slot ring wraps.
    const wbPortWords = [
      encMvk(0x0800, 4, 1),      // 0x11800400: B4 = 0x11800800 (uncovered interpreter block)
      encMvkh(0x1180, 4, 1),     // 0x11800404
      encMvk(0x0418, 5, 1),      // 0x11800408: B5 = 0x11800418 (JIT loop re-entry)
      encMvkh(0x1180, 5, 1),     // 0x1180040c
      encMvk(0x2000, 2, 0),      // 0x11800410: A2 = 0x11802000
      encMvkh(0x1180, 2, 0),     // 0x11800414
      0x00100362,                // 0x11800418 (JIT loop): B.S2 B4 -> 0x11800800 (lands in 6 cyc)
      encNop(4),                 // 0x1180041c: commits interpreter's LDW in JIT FN.commit_wb!
      encLdw(2, 0, 1, 0, 0),     // 0x11800420: JIT LDW *+A2(0), A1 -> FN.sched_wb (count 0 -> 1)
    ];
    const wbPortDat = buildDat(wbPortWords);
    w.wasm_init(0);
    mem.set(pair0.mainRom, w.wasm_main_flash_ptr(0));
    mem.set(pair0.panelRom, w.wasm_panel_flash_ptr(0));
    mem.set(wbPortDat, w.wasm_dsp_dat_ptr());
    assert.equal(w.wasm_load_dsp_dat(0, wbPortDat.length), 1);
    w.wasm_reset(0);
    // Uncovered interpreter block at 0x11800800 (not reachable via static discovery from 0x11800400):
    // branches back to JIT 0x11800418 and issues LDW -> B1 (WB_PORT_LD2) that retires inside JIT.
    const l2PortView = new DataView(w.memory.buffer, w.wasm_dsp_l2_ptr(), 0x40000);
    l2PortView.setUint32(0x0800, 0x00140362, true);              // B.S2 B5 -> 0x11800418 (lands in 6 cyc)
    l2PortView.setUint32(0x0804, encNop(3), true);               // 3 delay cycles
    l2PortView.setUint32(0x0808, encLdw(2, 0, 1, 0, 1), true);   // LDW *+A2(0), B1 (retires inside JIT!)
    l2PortView.setUint32(0x080c, encNop(1), true);               // final delay slot
    const wbPortJit = await compileAndAttachWasmJit(w, { entryPc: 0x11800400, fromCache: false });
    assert.equal(wbPortJit.attached, true);
    assert.equal(w.wasm_step_ms(0, 2), 0, "JIT/interpreter WB ring wrap must not hit FaultPipeline (#8)");
    assert.equal(w.wasm_get_dsp_rt_field(0, 2), 0, "DSP CPU status must stay Ok (0)");
    const cpuDv = new DataView(w.memory.buffer, w.wasm_cpu_ptr());
    const wbOff = w.wasm_offset(15);
    const wbSlotSz = w.wasm_offset(16);
    const wbCntOff = w.wasm_offset(20);
    for (let s = 0; s < 16; s++) {
      const base = wbOff + s * wbSlotSz;
      const cnt = cpuDv.getUint8(base + wbCntOff);
      const portMask = cpuDv.getUint16(base + wbCntOff + 2, true);
      if (cnt === 0) {
        assert.equal(portMask, 0, `empty WB slot ${s} must have cleared port_mask (got 0x${portMask.toString(16)})`);
      }
    }
    detachWasmJit(w);
    w.wasm_detach_dsp(0);
  }
}

async function testWebSimTriMcuHelpers() {
  // Slot assignment across single-radio & Compare vs. Stock modes
  assert.equal(selectDspTargetSlot("patched", false), -1);
  assert.equal(selectDspTargetSlot("both", false), -1);
  assert.equal(selectDspTargetSlot("stock", false), -1);
  assert.equal(selectDspTargetSlot("patched", true), 1);
  assert.equal(selectDspTargetSlot("both", true), 1);
  assert.equal(selectDspTargetSlot("stock", true), 0);
  // View switches that change the required DSP owner trigger clean reassignment; patched <-> both stays instant
  assert.equal(shouldRebootForDspViewChange("both", 1, true), false);
  assert.equal(shouldRebootForDspViewChange("patched", 1, true), false);
  assert.equal(shouldRebootForDspViewChange("stock", 1, true), true);
  assert.equal(shouldRebootForDspViewChange("patched", 0, true), true);
  assert.equal(shouldRebootForDspViewChange("both", 0, true), true);
  assert.equal(shouldRebootForDspViewChange("stock", 0, true), false);
  assert.equal(shouldRebootForDspViewChange("stock", -1, false), false);

  // captureBootRecipe snapshots DSP & viewMode defensively
  const origDsp = new Uint8Array([1, 2, 3, 4]);
  const recipe = captureBootRecipe({
    stockMain: new Uint8Array([10]),
    stockPanel: new Uint8Array([20]),
    stockDsp: origDsp,
    prebuiltMain: null,
    prebuiltPanel: null,
    prebuiltDsp: null,
    selectedPatchIds: new Set(["voltmeter"]),
    selectedPresetId: "custom",
    extraPatchJsonFiles: [],
    viewMode: "both",
  });
  origDsp[0] = 99;
  assert.equal(recipe.stockDsp[0], 1);
  assert.equal(recipe.viewMode, "both");

  // readDspRtSnapshot + formatDspRtTelemetry (Mock vs C99 vs JIT vs Overruns/EMIFA alerts)
  const mockSnap = readDspRtSnapshot({ wasm_get_dsp_rt_field: () => 0 }, 0);
  assert.equal(mockSnap.attached, false);
  const mockTiles = formatDspRtTelemetry(mockSnap);
  assert.equal(mockTiles.length, 1);
  assert.equal(mockTiles[0].label, "ENGINE");
  assert.equal(mockTiles[0].value, "Mock");

  const fakeRtFields = new Map([
    [0, 1], [1, 0], [2, 0], [3, 1], [4, 1], [5, 1], [6, 0],
    [12, 10_000_000], [13, 0], [14, 2_500_000], [15, 0],
    [16, 7_500_000], [17, 0], [18, 7_500_000], [19, 0],
    [20, 80], [23, 0], [24, 0], [25, 0], [26, 42], [27, 19],
    [29, 0], [30, 0], [34, 620], [35, 1_200_000], [36, 0], [37, 24576], [38, 294912],
  ]);
  const fakeWasm = {
    wasm_get_dsp_rt_field: (_slot, id) => fakeRtFields.get(id) ?? 0,
    wasm_get_main_status: () => 0,
    wasm_get_panel_status: () => 0,
    wasm_get_main_fault_pc: () => 0,
    wasm_get_panel_fault_pc: () => 0,
  };
  const jitSnap = readDspRtSnapshot(fakeWasm, 1);
  assert.equal(jitSnap.attached, true);
  assert.equal(jitSnap.aotActive, true);
  assert.equal(jitSnap.megpdPct, 75);
  assert.equal(jitSnap.gp1LoadPct, 12);
  assert.equal(jitSnap.int5PeakPct, 20);
  assert.equal(jitSnap.pktCacheCount, 620);
  const jitTiles = formatDspRtTelemetry(jitSnap, { compiling: false, lastResult: { pkt_count: 620 } });
  assert.equal(jitTiles.find((t) => t.label === "ENGINE")?.value, "C6746 JIT");
  assert.equal(jitTiles.find((t) => t.label === "SLEEP")?.value, "MEGPD 75.0%");
  assert.equal(jitTiles.find((t) => t.label === "LOAD")?.value, "INT5 20% · GP1[1] 12.0%");
  assert.equal(jitTiles.find((t) => t.label === "OVERRUNS"), undefined);
  assert.equal(jitTiles.find((t) => t.label === "EMIFA"), undefined);

  // Overruns + EMIFA guard alert tiles & fault diagnostic formatting
  fakeRtFields.set(4, 0);
  fakeRtFields.set(23, 2);
  fakeRtFields.set(24, 1);
  fakeRtFields.set(6, 2);
  fakeRtFields.set(10, 0x1180ac34);
  fakeRtFields.set(11, 0x62000000);
  const alertSnap = readDspRtSnapshot(fakeWasm, 1);
  const alertTiles = formatDspRtTelemetry(alertSnap, { compiling: true });
  assert.equal(alertTiles.find((t) => t.label === "ENGINE")?.value, "C6746 C99 (JIT…)");
  assert.equal(alertTiles.find((t) => t.label === "OVERRUNS")?.tone, "warn");
  assert.match(alertTiles.find((t) => t.label === "EMIFA")?.value || "", /WR:1.*EMIFA NOR/);
  assert.match(formatSimFaultMessage(fakeWasm, 1), /DSP EMIFA NOR trip on slot 1.*1180ac34.*62000000/);

  // createDspJitController: unsupported tail calls -> zero compiles, clean C99 fallback
  let compileCalls = 0;
  let detachCalls = 0;
  const unsupportedCtrl = createDspJitController({
    compileFn: async () => { compileCalls++; return { supported: true, attached: true, pkt_count: 100 }; },
    detachFn: () => { detachCalls++; },
    supportsTailCallFn: () => false,
  });
  unsupportedCtrl.reset({}, 1);
  assert.equal(unsupportedCtrl.isSupported(), false);
  assert.equal(unsupportedCtrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 100, pktCacheCount: 500 }, 1000), null);
  assert.equal(compileCalls, 0);

  // createDspJitController: warmup -> attach -> SMC invalidation -> cold-path re-harvest -> reset abort
  let pendingResolve = null;
  const ctrl = createDspJitController({
    compileFn: async (_w, opts) => {
      compileCalls++;
      if (compileCalls === 3) {
        return await new Promise((resolve) => {
          pendingResolve = () => resolve(opts.shouldAbort() ? { supported: true, attached: false, aborted: true } : { supported: true, attached: true, pkt_count: 800 });
        });
      }
      return { supported: true, attached: true, pkt_count: compileCalls === 1 ? 500 : 600 };
    },
    detachFn: () => { detachCalls++; },
    supportsTailCallFn: () => true,
    warmupInt5Frames: 40,
    smcWarmupInt5Frames: 10,
    recompileCacheDelta: 50,
    recompileCooldownMs: 1000,
    maxCompiles: 5,
  });
  ctrl.reset({}, 1);
  // Below warmup threshold -> stays on C99
  assert.equal(ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 20, aotActive: false, pktCacheCount: 200 }, 100), null);
  assert.equal(compileCalls, 0);
  // Warmup reached -> triggers async compile & attaches
  const p1 = ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 40, aotActive: false, pktCacheCount: 500 }, 200);
  assert.ok(p1);
  assert.equal(ctrl.isCompiling(), true);
  await p1;
  assert.equal(ctrl.isCompiling(), false);
  assert.equal(ctrl.isAttached(), true);
  assert.equal(compileCalls, 1);

  // SMC invalidation: aotActive drops 1 -> 0; waits smcWarmupInt5Frames + cooldown before re-compiling
  assert.equal(ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 45, aotActive: false, pktCacheCount: 510 }, 500), null);
  assert.equal(ctrl.isAttached(), false);
  assert.equal(ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 50, aotActive: false, pktCacheCount: 515 }, 1500), null);
  const p2 = ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 55, aotActive: false, pktCacheCount: 520 }, 1500);
  assert.ok(p2);
  await p2;
  assert.equal(ctrl.isAttached(), true);
  assert.equal(compileCalls, 2);

  // Cold-path cache growth triggers re-harvest; reset() mid-compile aborts cleanly
  const p3 = ctrl.maybeTrigger({}, { attached: true, inReset: false, cpuStatus: 0, int5Frames: 120, aotActive: true, pktCacheCount: 700 }, 3500);
  assert.ok(p3);
  assert.equal(ctrl.isCompiling(), true);
  await Promise.resolve();
  assert.equal(typeof pendingResolve, "function");
  ctrl.reset({}, -1);
  pendingResolve();
  const res3 = await p3;
  assert.equal(res3.aborted, true);
  assert.equal(ctrl.isAttached(), false);
  assert.equal(ctrl.slot, -1);

  // Lightweight 6-field JIT poll helper matches full DSP runtime snapshot
  const pollSnap = readDspJitPollState(fakeWasm, 1);
  assert.equal(pollSnap.attached, true);
  assert.equal(pollSnap.inReset, false);
  assert.equal(pollSnap.cpuStatus, 0);
  assert.equal(pollSnap.aotActive, false);
  assert.equal(pollSnap.int5Frames, 80);
  assert.equal(pollSnap.pktCacheCount, 620);

  // Double-buffered JIT controller keeps live JIT attached during cold-path recompile
  let dbDetachCalls = 0;
  let dbCancelCalls = 0;
  const dbWasm = {
    wasm_cancel_staged_aot: () => { dbCancelCalls++; },
    wasm_get_aot_active: () => 1,
  };
  let dbResolve = null;
  const dbCtrl = createDspJitController({
    compileFn: async (_w, _opts) => new Promise((resolve) => {
      dbResolve = resolve;
    }),
    detachFn: () => { dbDetachCalls++; },
    supportsTailCallFn: () => true,
    warmupInt5Frames: 40,
    recompileCacheDelta: 100,
    recompileCooldownMs: 1000,
  });
  dbCtrl.reset(dbWasm, 1);
  assert.equal(dbDetachCalls, 1); // reset detaches once
  const dbP1 = dbCtrl.maybeTrigger(dbWasm, { attached: true, inReset: false, cpuStatus: 0, aotActive: false, int5Frames: 40, pktCacheCount: 400 }, 100);
  await Promise.resolve();
  dbResolve({ supported: true, attached: true, pkt_count: 400 });
  await dbP1;
  assert.equal(dbCtrl.isAttached(), true);
  const detachBeforeHotSwap = dbDetachCalls;
  const dbP2 = dbCtrl.maybeTrigger(dbWasm, { attached: true, inReset: false, cpuStatus: 0, aotActive: true, int5Frames: 120, pktCacheCount: 550 }, 5000);
  assert.ok(dbP2);
  await Promise.resolve();
  assert.equal(dbCtrl.isCompiling(), true);
  assert.equal(dbCtrl.isAttached(), true, "double-buffered recompile must keep prior JIT attached while compiling");
  assert.equal(dbDetachCalls, detachBeforeHotSwap, "must not detach active JIT before hot-swap");
  dbResolve({ supported: true, attached: true, pkt_count: 550 });
  await dbP2;
  assert.equal(dbCtrl.isAttached(), true);
  assert.equal(dbCancelCalls, 0);

  // Adaptive frame pacing: fast JIT runs 1x RT, slow C99 throttles without locking up
  const fastBudget = computeAdaptiveStepBudget({ pendingSimMs: 16.5, msPerSimMs: 0.3, maxFrameWallMs: 14 });
  assert.equal(fastBudget.dt, 16);
  const slowBudget = computeAdaptiveStepBudget({ pendingSimMs: 50, msPerSimMs: 5.0, maxFrameWallMs: 14 });
  assert.equal(slowBudget.dt, 2);
  assert.ok(slowBudget.nextPending <= 2, "excess backlog shed when behind real time");

  // Dedicated Web Worker runtime protocol (offline init with versioned leaf URLs -> read-fram -> forget)
  const wasmBytes = fs.readFileSync(path.join(__dirname, "ft891sim.wasm"));
  const emitted = [];
  const runtime = createSimWorkerRuntime((msg) => emitted.push(msg));
  const testVersions = {
    jit: "0123456789abcdef",
    helpers: "fedcba9876543210",
    dvs: "abcdef0123456789",
  };
  await runtime.handleMessage({
    type: "init",
    reqId: 1,
    wasmBytes: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    versions: testVersions,
  });
  const readyMsg = emitted.find((m) => m.type === "ready" && m.reqId === 1);
  assert.ok(readyMsg, "worker runtime emits ready after init");
  assert.ok(readyMsg.loadedUrls.jit.endsWith(`c674x_wasm_jit.js?v=${testVersions.jit}`), "worker loads versioned JIT module");
  assert.ok(readyMsg.loadedUrls.helpers.endsWith(`sim_runtime_helpers.js?v=${testVersions.helpers}`), "worker loads versioned runtime helpers");
  assert.ok(readyMsg.loadedUrls.dvs.endsWith(`dvs_audio.js?v=${testVersions.dvs}`), "worker loads versioned DVS module");
  await runtime.handleMessage({ type: "read-fram", reqId: 2, slot: 1 });
  const framMsg = emitted.find((m) => m.type === "fram-data" && m.reqId === 2);
  assert.ok(framMsg && framMsg.bytes instanceof Uint8Array && framMsg.bytes.length === 32768);

  // Live DSP WebAudio worker control messages & WASM audio ring exports
  await runtime.handleMessage({
    type: "set-dsp-audio",
    enabled: true,
    scene: 1,
    noisePct: 25,
    qrn: true,
    txMonitor: true,
  });
  await runtime.handleMessage({ type: "push-dsp-mic", pcm: new Float32Array(64) });
  await runtime.handleMessage({ type: "push-dsp-rx-voice", pcm: new Float32Array(64) });
  await runtime.handleMessage({ type: "clear-dsp-rx-voice" });
  await runtime.handleMessage({
    type: "set-dsp-rx-iq",
    centerHz: 14_030_000,
    sampleRateHz: 48_000,
    swapIq: false,
  });
  await runtime.handleMessage({ type: "push-dsp-rx-iq", iq: new Float32Array(128) });
  await runtime.handleMessage({ type: "clear-dsp-rx-iq" });
  await runtime.handleMessage({ type: "set-dsp-audio", enabled: false });

  const { instance: audioInst } = await WebAssembly.instantiate(wasmBytes, {});
  const aw = audioInst.exports;
  assert.equal(typeof aw.wasm_audio_enable, "function", "ft891sim.wasm exports wasm_audio_enable");
  assert.equal(typeof aw.wasm_audio_set_scene, "function", "ft891sim.wasm exports wasm_audio_set_scene");
  assert.equal(typeof aw.wasm_audio_drain_tx, "function", "ft891sim.wasm exports wasm_audio_drain_tx");
  assert.equal(typeof aw.wasm_audio_set_rx_iq, "function", "ft891sim.wasm exports wasm_audio_set_rx_iq");
  assert.equal(typeof aw.wasm_audio_push_rx_iq, "function", "ft891sim.wasm exports wasm_audio_push_rx_iq");
  assert.equal(typeof aw.wasm_audio_clear_rx_iq, "function", "ft891sim.wasm exports wasm_audio_clear_rx_iq");
  aw.wasm_init(0);
  aw.wasm_audio_enable(1);
  assert.equal(aw.wasm_audio_get_stat(0, 9), 1, "wasm_audio_enable(1) activates DSP audio engine");
  aw.wasm_audio_set_scene(3, 15, 1, 1);
  const inPtr = aw.wasm_audio_in_buf_ptr();
  assert.ok(inPtr > 0 && aw.wasm_audio_tx_buf_ptr() > 0, "audio staging pointers are valid");
  new Float32Array(aw.memory.buffer, inPtr, 32).fill(0.25);
  assert.equal(aw.wasm_audio_push_mic(32), 32);
  assert.equal(aw.wasm_audio_get_stat(0, 1), 32);
  assert.equal(aw.wasm_audio_push_rx_voice(32), 32);
  assert.equal(aw.wasm_audio_get_stat(0, 2), 32);
  aw.wasm_audio_clear_rx_voice();
  assert.equal(aw.wasm_audio_get_stat(0, 2), 0);
  aw.wasm_audio_set_rx_iq(14_074_000, 48_000, 0);
  new Float32Array(aw.memory.buffer, inPtr, 64).fill(0.2);
  assert.equal(aw.wasm_audio_push_rx_iq(32), 32);
  assert.equal(aw.wasm_audio_get_stat(0, 10), 32);
  assert.equal(aw.wasm_audio_get_stat(0, 11), 14_074_000);
  assert.equal(aw.wasm_audio_get_stat(0, 12), 48_000);
  aw.wasm_audio_clear_rx_iq();
  assert.equal(aw.wasm_audio_get_stat(0, 10), 0);
  assert.equal(aw.wasm_audio_drain_tx(64), 0);
  aw.wasm_audio_enable(0);
  assert.equal(aw.wasm_audio_get_stat(0, 9), 0);

  // Core F891SNAP WASM snapshot exports + worker capture/restore/corrupt-fallback round-trip
  assert.ok(readyMsg.snapshotSchemaVersion >= 1, "worker ready reports positive snapshotSchemaVersion");
  assert.equal(typeof aw.wasm_snapshot_schema_version, "function");
  assert.equal(typeof aw.wasm_snapshot_buf_cap, "function");
  assert.equal(typeof aw.wasm_snapshot_buf_ptr, "function");
  assert.equal(typeof aw.wasm_snapshot_export, "function");
  assert.equal(typeof aw.wasm_snapshot_import, "function");
  assert.ok(aw.wasm_snapshot_schema_version() >= 1);
  assert.ok(aw.wasm_snapshot_buf_cap() >= 512 * 1024);

  const synth0 = buildSyntheticPair(0x55);
  const synth1 = buildSyntheticPair(0xaa);
  const copyInto = (ptr, src) => new Uint8Array(aw.memory.buffer, ptr, src.length).set(src);
  aw.wasm_init(0);
  copyInto(aw.wasm_main_flash_ptr(0), synth0.mainRom);
  copyInto(aw.wasm_panel_flash_ptr(0), synth0.panelRom);
  aw.wasm_reset(0);
  assert.equal(aw.wasm_step_ms(0, 5), 0);
  const snapLen = aw.wasm_snapshot_export(0);
  assert.ok(snapLen > 24 && snapLen <= aw.wasm_snapshot_buf_cap());
  const snapPtr = aw.wasm_snapshot_buf_ptr();
  const snapCopy = new Uint8Array(aw.memory.buffer, snapPtr, snapLen).slice();
  assert.equal(new TextDecoder().decode(snapCopy.subarray(0, 8)), "F891SNAP");
  // Corrupt CRC fails without crashing
  const badSnap = snapCopy.slice();
  badSnap[30] ^= 0xff;
  new Uint8Array(aw.memory.buffer, snapPtr, badSnap.length).set(badSnap);
  assert.equal(aw.wasm_snapshot_import(0, badSnap.length), 0, "corrupt CRC must be rejected");
  // Valid snapshot restores cleanly
  new Uint8Array(aw.memory.buffer, snapPtr, snapCopy.length).set(snapCopy);
  assert.equal(aw.wasm_snapshot_import(0, snapCopy.length), 1);

  // Worker boot -> captureSnapshot -> instant restore -> corrupt-snapshot fallback
  const makeBootMsg = (reqId, extra = {}) => ({
    type: "boot",
    reqId,
    stockMain: synth0.mainRom.slice().buffer,
    stockPanel: synth0.panelRom.slice().buffer,
    stockDsp: null,
    patchedMain: synth1.mainRom.slice().buffer,
    patchedPanel: synth1.panelRom.slice().buffer,
    patchedDsp: null,
    dspSlot: -1,
    viewMode: "both",
    benchOpen: false,
    installedPatchIds: [],
    sweepBench: false,
    metersConfig: { smeter: 20, swr: 0, po: 0, alc: 0, comp: 0, id: 0, vdd: 138, fc50Attached: false, atasAttached: false },
    cwKeyState: [],
    ...extra,
  });

  await runtime.handleMessage(makeBootMsg(10, { captureSnapshot: true }));
  const coldDone = emitted.find((m) => m.type === "boot-done" && m.reqId === 10);
  assert.ok(coldDone, "cold boot emits boot-done");
  assert.equal(coldDone.restoredFromSnapshot, false);
  assert.ok(coldDone.snapshot?.slot0Bytes instanceof Uint8Array);
  assert.ok(coldDone.snapshot?.slot1Bytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(coldDone.snapshot.slot0Bytes.subarray(0, 8)), "F891SNAP");
  assert.equal(new TextDecoder().decode(coldDone.snapshot.slot1Bytes.subarray(0, 8)), "F891SNAP");

  await runtime.handleMessage(
    makeBootMsg(11, {
      snapshot: {
        slot0Bytes: coldDone.snapshot.slot0Bytes.slice(),
        slot1Bytes: coldDone.snapshot.slot1Bytes.slice(),
      },
      captureSnapshot: true,
    })
  );
  const fastDone = emitted.find((m) => m.type === "boot-done" && m.reqId === 11);
  assert.ok(fastDone, "snapshot boot emits boot-done");
  assert.equal(fastDone.restoredFromSnapshot, true);
  assert.equal(fastDone.snapshot, null);
  assert.equal(fastDone.slots[0].simMs, coldDone.slots[0].simMs);
  assert.equal(fastDone.slots[1].simMs, coldDone.slots[1].simMs);

  const badSlot1 = coldDone.snapshot.slot1Bytes.slice();
  badSlot1[30] ^= 0xff;
  await runtime.handleMessage(
    makeBootMsg(12, {
      snapshot: {
        slot0Bytes: coldDone.snapshot.slot0Bytes.slice(),
        slot1Bytes: badSlot1,
      },
      captureSnapshot: true,
    })
  );
  const fallbackDone = emitted.find((m) => m.type === "boot-done" && m.reqId === 12);
  assert.ok(fallbackDone, "corrupt snapshot must fall back cleanly to cold boot");
  assert.equal(fallbackDone.restoredFromSnapshot, false);
  assert.ok(fallbackDone.snapshot?.slot0Bytes instanceof Uint8Array, "fallback cold boot re-captures a valid snapshot");

  // Explicit Save/Load Radio State (export-snapshot -> import-snapshot + corrupt rejection)
  await runtime.handleMessage({ type: "export-snapshot", reqId: 13, slot: 1 });
  const expMsg = emitted.find((m) => m.type === "snapshot-data" && m.reqId === 13);
  assert.ok(expMsg && expMsg.bytes instanceof Uint8Array && expMsg.bytes.length > 24);
  assert.equal(new TextDecoder().decode(expMsg.bytes.subarray(0, 8)), "F891SNAP");

  await runtime.handleMessage({
    type: "import-snapshot",
    reqId: 14,
    slot: 1,
    bytes: expMsg.bytes.slice(),
    prevPaused: true,
  });
  const impDone = emitted.find((m) => m.type === "import-snapshot-done" && m.reqId === 14);
  assert.ok(impDone && impDone.slot === 1 && impDone.slots[1]);

  const corruptManual = expMsg.bytes.slice();
  corruptManual[32] ^= 0xff;
  await runtime.handleMessage({
    type: "import-snapshot",
    reqId: 15,
    slot: 1,
    bytes: corruptManual,
    prevPaused: true,
  });
  const impErr = emitted.find((m) => m.type === "req-error" && m.reqId === 15);
  assert.ok(impErr && /rejected/i.test(impErr.message));

  // Dual-DSP 2nd-worker single-slot isolation (activeSlots: [0] / [1]) + srcFramBytes copy-fram
  await runtime.handleMessage(
    makeBootMsg(16, {
      activeSlots: [0],
      patchedMain: null,
      patchedPanel: null,
      captureSnapshot: true,
    })
  );
  const slot0Only = emitted.find((m) => m.type === "boot-done" && m.reqId === 16);
  assert.ok(slot0Only && slot0Only.slots[0] && slot0Only.slots[1] === null);
  assert.ok(slot0Only.snapshot?.slot0Bytes instanceof Uint8Array);
  assert.equal(slot0Only.snapshot.slot1Bytes, null);

  await runtime.handleMessage(
    makeBootMsg(17, {
      activeSlots: [1],
      stockMain: null,
      stockPanel: null,
      captureSnapshot: true,
    })
  );
  const slot1Only = emitted.find((m) => m.type === "boot-done" && m.reqId === 17);
  assert.ok(slot1Only && slot1Only.slots[0] === null && slot1Only.slots[1]);
  assert.equal(slot1Only.snapshot.slot0Bytes, null);
  assert.ok(slot1Only.snapshot?.slot1Bytes instanceof Uint8Array);

  await runtime.handleMessage({
    type: "copy-fram",
    reqId: 18,
    prevPaused: true,
    srcFramBytes: new Uint8Array(32768).fill(0xff),
  });
  const copyDone = emitted.find((m) => m.type === "copy-fram-done" && m.reqId === 18);
  assert.ok(copyDone && copyDone.slots[1]);

  await runtime.handleMessage({ type: "forget" });
  runtime.stopLoop();
}

function testKiwiSdrClient() {
  // Endpoint parsing + HTTPS mixed-content guidance
  assert.equal(parseKiwiEndpoint("wss://kiwi.example.org:8073", "https:").ok, true);
  assert.equal(parseKiwiEndpoint("ws://127.0.0.1:8074", "https:").ok, true);
  assert.equal(parseKiwiEndpoint("localhost:8074", "https:").wsUrl, "ws://localhost:8074");
  assert.equal(parseKiwiEndpoint("kiwi.example.org", "https:").wsUrl, "wss://kiwi.example.org:8073");
  const blocked = parseKiwiEndpoint("ws://public.kiwi.org:8073", "https:");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.mixedContentBlocked, true);
  assert.match(blocked.error, /--kiwi-relay/);
  assert.equal(parseKiwiEndpoint("ws://public.kiwi.org:8073", "http:").ok, true);

  // SND IQ binary packet decoding (big-endian and little-endian + reject non-IQ / compressed)
  const makeSnd = (flags, iVal, qVal, littleEndian) => {
    const buf = new ArrayBuffer(24);
    const u8 = new Uint8Array(buf);
    const dv = new DataView(buf);
    u8.set([0x53, 0x4e, 0x44, flags], 0);
    dv.setUint32(4, 99, true);
    dv.setUint16(8, 470, false); // -80.0 dBm
    dv.setInt16(20, iVal, littleEndian);
    dv.setInt16(22, qVal, littleEndian);
    return buf;
  };
  const be = parseKiwiSndIqPacket(makeSnd(0x08, 16384, -8192, false));
  assert.ok(be && be.seq === 99 && be.frames === 1);
  assert.ok(Math.abs(be.smeterDbm - -80.0) < 0.05);
  assert.ok(Math.abs(be.iq[0] - 0.5) < 1e-4 && Math.abs(be.iq[1] + 0.25) < 1e-4);

  const le = parseKiwiSndIqPacket(makeSnd(0x88, -16384, 8192, true));
  assert.ok(le && Math.abs(le.iq[0] + 0.5) < 1e-4 && Math.abs(le.iq[1] - 0.25) < 1e-4);

  assert.equal(parseKiwiSndIqPacket(makeSnd(0x00, 1, 2, false)), null, "reject non-IQ audio packet");
  assert.equal(parseKiwiSndIqPacket(makeSnd(0x18, 1, 2, false)), null, "reject compressed IQ packet");

  // MSG text parsing
  assert.equal(parseKiwiMsgText("MSG audio_rate=20250").sampleRateHz, 20250);
  assert.match(parseKiwiMsgText("MSG badp=1").error, /password/i);
  assert.match(parseKiwiMsgText("MSG too_busy=4").error, /busy/i);

  // Live mock WebSocket handshake, IQ delivery, and automatic VFO-follow retune
  const sent = [];
  const listeners = new Map();
  let mockWs = null;
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.binaryType = "";
      mockWs = this;
    }
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    }
    send(data) {
      sent.push(data);
    }
    close() {
      this.readyState = 3;
      for (const fn of listeners.get("close") || []) fn();
    }
  }
  const fire = (ev, payload) => {
    for (const fn of listeners.get(ev) || []) fn(payload);
  };

  let clock = 10_000;
  const configs = [];
  const rxChunks = [];
  const statuses = [];
  const client = createKiwiSdrClient({
    endpoint: "ws://127.0.0.1:8074",
    initialVfoHz: 14_030_000,
    pageProtocol: "https:",
    WebSocketImpl: MockWebSocket,
    nowFn: () => clock,
    onConfig: (c) => configs.push(c),
    onIqFrames: (iq) => rxChunks.push(iq),
    onStatus: (s) => {
      // Must never throw TDZ accessing `client` during construction
      assert.ok(client);
      statuses.push(s.state);
    },
  });
  assert.match(mockWs.url, /^ws:\/\/127\.0\.0\.1:8074\/kiwi\/\d+\/SND$/);
  fire("open");
  assert.ok(sent.includes("SET auth t=kiwi p=#"));
  assert.ok(sent.includes("SET compression=0"));
  assert.ok(sent.some((s) => s.includes("SET mod=iq") && s.includes("freq=14030.000")));

  fire("message", { data: "MSG audio_rate=20250" });
  assert.equal(configs[configs.length - 1].sampleRateHz, 20250);

  fire("message", { data: makeSnd(0x08, 8192, -4096, false) });
  assert.equal(rxChunks.length, 1);
  assert.equal(rxChunks[0].length, 2);

  // Small VFO move (<= 3 kHz) does not retune; >3 kHz retunes KiwiSDR
  assert.equal(client.setVfoHz(14_031_500), false);
  clock += 500;
  assert.equal(client.setVfoHz(7_030_000), true);
  assert.ok(sent.some((s) => s.includes("freq=7030.000")));

  client.close();
}

await testWasmDualSlot();
await testWasmTriMcuAndJit();
await testWebSimTriMcuHelpers();
testKiwiSdrClient();
await testPatcher();
testSweepSelection();
await testSflAndZip();
await testCatalogAndBundledPatches();
await testFwCache();
testControlsMetaAndKeyboard();
testCwInputAndMidi();
testDvsAudioHelpers();
testSimHelpersMissionsAndSignals();
testWalkthroughChapters();
testBuildVersionSpecAndDecoder();
testBuildCodeCapacity();
await testRetiredSWRPlot();
await testRetiredIfShiftPreserve();
await testDspPatchingAndFramBackup();
await testFlashUiGateAndHelpers();
await testZipWriterAndBundle();
await testBuildVersionDynamicEmbedding();
testModsRecommendation();
testModsPackBuilderAndPreviews();
console.log("WASM web simulator: dual-slot ft891sim.wasm, patcher, SFL/ZIP, catalog, fw_cache, controls_meta, cw_input, sim_helpers, walkthrough, build_id, DSP, FRAM backup, flash_ui, build-version embedding, bundle ZIP, and mods pack/previews tests passed");
