/**
 * Real-firmware WebAssembly simulator acceptance check (optional, requires
 * the user's own official FT-891_Firmware_Update_2022_12.zip).
 *
 * Exercises the exact client-side browser pipeline in Node.js:
 *  1. Decodes & SHA-256-verifies MAIN 01-10 and PANEL 01-01 from the ZIP via
 *     site/web/sfl_zip.js (zero external dependencies).
 *  2. Optionally writes decoded .bin images to --out-dir (outside the repo,
 *     e.g. $RUNNER_TEMP/decoded) for downstream native sim-script runs.
 *  3. Boots Slot 0 (Stock) and Slot 1 (all bundled clean-room web patches)
 *     in site/web/ft891sim.wasm and verifies zero faults, DSP link ready,
 *     non-blank LCD output, and live CAT responses (ID0650;, FA007000000;).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PATCH_CATALOG, GRID_PROVIDERS, loadSimulatorStack } from "../../site/web/catalog.js";
import { compileAndAttachWasmJit, detachWasmJit } from "../../site/web/c674x_wasm_jit.js";
import { KEY_IDS } from "../../site/web/controls_meta.js";
import { readDspJitPollState } from "../../site/web/sim_runtime_helpers.js";
import { selectedModsTool, seedHoldBench, seedSweepBench, tuneSweepBench, sweepReflectedAdc, sweepTxHz } from "../../site/web/sim_helpers.js";
import { applyPatchJsonStack } from "../../site/web/patcher.js";
import { extractYaesuFirmwareZip } from "../../site/web/sfl_zip.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..");
const WEB_DIR = path.join(REPO_ROOT, "site", "web");

function parseArgs(argv) {
  let zipPath = null;
  let outDir = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out-dir") {
      if (i + 1 >= argv.length) {
        throw new Error("--out-dir requires a directory argument");
      }
      outDir = argv[++i];
    } else if (!arg.startsWith("-") && zipPath === null) {
      zipPath = arg;
    } else {
      throw new Error(`Unexpected argument: ${arg}`);
    }
  }
  if (!zipPath) {
    throw new Error(
      "Usage: node sim/tests/verify_stock_wasm.mjs <FT-891_Firmware_Update_2022_12.zip> [--out-dir <external-dir>]"
    );
  }
  return { zipPath, outDir };
}

function countLitPixels(lcdBytes) {
  let count = 0;
  for (let i = 0; i < lcdBytes.length; i++) {
    let b = lcdBytes[i];
    while (b !== 0) {
      b &= b - 1;
      count++;
    }
  }
  return count;
}

export function catQuery(w, slot, cmd, maxWaitMs = 400) {
  while (w.wasm_cat_read_byte(slot) >= 0) {
    // Drain stale bytes
  }
  for (let i = 0; i < cmd.length; i++) {
    w.wasm_cat_write_byte(slot, cmd.charCodeAt(i));
  }
  let reply = "";
  const stepMs = 10;
  for (let elapsed = 0; elapsed < maxWaitMs; elapsed += stepMs) {
    assert.equal(w.wasm_step_ms(slot, stepMs), 0, `slot ${slot} faulted during CAT ${cmd}`);
    let ch;
    while ((ch = w.wasm_cat_read_byte(slot)) >= 0) {
      reply += String.fromCharCode(ch);
      if (reply.endsWith(";")) {
        return reply;
      }
    }
  }
  return reply;
}

export function bootAndVerifySlot(w, mem, slot, label, mainBytes, panelBytes, bootMs = 4500, sweepBench = false, holdBench = false) {
  w.wasm_init(slot);
  if (holdBench) seedHoldBench(w, slot);
  if (sweepBench) seedSweepBench(w, slot);
  mem.set(mainBytes, w.wasm_main_flash_ptr(slot));
  mem.set(panelBytes, w.wasm_panel_flash_ptr(slot));
  w.wasm_reset(slot);

  const chunkMs = 50;
  for (let t = 0; t < bootMs; t += chunkMs) {
    const rc = w.wasm_step_ms(slot, chunkMs);
    assert.equal(
      rc,
      0,
      `${label}: WASM step faulted at ${t}ms (main_status=${w.wasm_get_main_status(slot)}, ` +
        `main_pc=0x${w.wasm_get_main_fault_pc(slot).toString(16)}, ` +
        `panel_status=${w.wasm_get_panel_status(slot)}, ` +
        `panel_pc=0x${w.wasm_get_panel_fault_pc(slot).toString(16)})`
    );
  }

  const mainStatus = w.wasm_get_main_status(slot);
  const panelStatus = w.wasm_get_panel_status(slot);
  assert.ok(mainStatus === 0 || mainStatus === 1, `${label}: MAIN CPU fault status ${mainStatus}`);
  assert.ok(panelStatus === 0 || panelStatus === 1, `${label}: PANEL CPU fault status ${panelStatus}`);
  assert.equal(w.wasm_get_dsp_field(slot, 2), 1, `${label}: DSP link_ready expected 1`);
  assert.ok(w.wasm_get_lcd_writes(slot) > 0, `${label}: expected LCD writes > 0`);

  const lcdPtr = w.wasm_lcd_ptr(slot);
  const lcdSize = w.wasm_lcd_size();
  const litPixels = countLitPixels(mem.subarray(lcdPtr, lcdPtr + lcdSize));
  assert.ok(litPixels > 100, `${label}: expected >100 lit LCD pixels, got ${litPixels}`);

  // Match the browser: set up the virtual load immediately after boot.
  // Probing ID and FA first shifts the CAT writes by two simulator steps
  // and can leave the mixed stack at the stock 7 MHz starting point.
  if (sweepBench) {
    tuneSweepBench(w, slot);
    assert.equal(w.wasm_step_ms(slot, 350), 0, `${label}: Sweep setup faulted`);
    assert.equal(catQuery(w, slot, "MD0;"), "MD02;", `${label}: expected USB`);
  }

  const idReply = catQuery(w, slot, "ID;");
  assert.equal(idReply, "ID0650;", `${label}: unexpected CAT ID; reply ${JSON.stringify(idReply)}`);

  const faReply = catQuery(w, slot, "FA;");
  assert.equal(
    faReply,
    sweepBench ? "FA014200000;" : "FA007000000;",
    `${label}: unexpected CAT FA; reply ${JSON.stringify(faReply)}`
  );

  console.log(
    `PASS WASM slot ${slot} (${label}): booted ${bootMs}ms, DSP ready, ` +
      `${litPixels} lit LCD px, CAT ${idReply} ${faReply}`
  );
}

function resolvePhysicalPath(targetPath) {
  let base;
  let rest;
  if (path.isAbsolute(targetPath)) {
    base = path.parse(targetPath).root;
    rest = targetPath.slice(base.length).split(/[\\/]+/).filter(Boolean);
  } else {
    const cwd = fs.realpathSync(process.cwd());
    base = path.parse(cwd).root;
    rest = [
      ...cwd.slice(base.length).split(/[\\/]+/).filter(Boolean),
      ...targetPath.split(/[\\/]+/).filter(Boolean),
    ];
  }

  let stack = [];
  let symlinks = 0;
  let i = 0;
  while (i < rest.length) {
    const seg = rest[i++];
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      stack.pop();
      continue;
    }
    const candidate = path.join(base, ...stack, seg);
    let st = null;
    try {
      st = fs.lstatSync(candidate);
    } catch (err) {
      if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) {
        throw err;
      }
    }
    if (st && st.isSymbolicLink()) {
      if (++symlinks > 40) {
        throw new Error(`Too many symlink levels resolving path: ${targetPath}`);
      }
      const linkTarget = fs.readlinkSync(candidate);
      const remaining = rest.slice(i);
      if (path.isAbsolute(linkTarget)) {
        base = path.parse(linkTarget).root;
        stack = [];
        rest = [
          ...linkTarget.slice(base.length).split(/[\\/]+/).filter(Boolean),
          ...remaining,
        ];
      } else {
        rest = [...linkTarget.split(/[\\/]+/).filter(Boolean), ...remaining];
      }
      i = 0;
      continue;
    }
    stack.push(seg);
  }
  return path.join(base, ...stack);
}

function isInsideDir(candidate, root) {
  const rel = path.relative(root, candidate);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

export function assertSafeOutDir(outDir, repoRoot = REPO_ROOT) {
  const realRoot = resolvePhysicalPath(repoRoot);
  const realOut = resolvePhysicalPath(outDir);
  if (isInsideDir(realOut, realRoot)) {
    throw new Error(
      `Refusing to write decoded firmware inside repository checkout: ${realOut}`
    );
  }
  return realOut;
}

export function writeDecodedBinarySafe(outDir, filename, bytes, repoRoot = REPO_ROOT) {
  const safeOut = assertSafeOutDir(outDir, repoRoot);
  const destPath = path.join(safeOut, filename);
  assertSafeOutDir(destPath, repoRoot);
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(destPath, flags, 0o600);
  try {
    fs.writeFileSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

// Drive the same controls and read the same grid as the guided demos.
// No fixed cursor, hand-built provider stack or forced MAIN/PANEL state.
async function verifyMods(w, mem, { mainBytes, panelBytes }, read) {
  const step = ms => assert.equal(w.wasm_step_ms(1, ms), 0);
  const tap = key => {
    w.wasm_set_key(1, key, 1);
    step(110);
    w.wasm_set_key(1, key, 0);
    step(260);
  };
  const tools = { QTUNE: "quick-tune", PROFL: "profiles", SWEEP: "swr-sweep" };
  for (const names of [["SWEEP"], ["QTUNE"], ["PROFL"], Object.keys(tools)]) {
    const ids = ["key-bus", ...names.map(name => tools[name])];
    const stack = await loadSimulatorStack(ids, read);
    const image = await applyPatchJsonStack(mainBytes, panelBytes, stack);
    if (!names.includes("SWEEP")) assert.deepEqual(image.panelBytes, panelBytes);
    const sweep = names.includes("SWEEP");
    bootAndVerifySlot(w, mem, 1, names.join(" + "), image.mainBytes, image.panelBytes, 6200, sweep, names.includes("QTUNE"));
    // Keep the stock USB demo, but use the mixed stack to exercise a real
    // dial step. A CAT frequency set alone skips the deferred VFO save.
    const tuned = sweep && names.length > 1;
    if (tuned) {
      assert.equal(catQuery(w, 1, "MD03;"), "");
      assert.equal(catQuery(w, 1, "FA007158995;"), "");
      assert.equal(catQuery(w, 1, "MD0;"), "MD03;");
      assert.equal(catQuery(w, 1, "FA;"), "FA007158995;");
      w.wasm_turn_main_dial(1, 1);
      step(350);
      assert.equal(w.wasm_read_main_ram(1, 0xff200d) & 0xc0, 0x40, "dial step");
    }
    for (let i = 0; i < 8 && !selectedModsTool(w); i++) tap(KEY_IDS.F);
    for (const name of names) {
      assert.equal(selectedModsTool(w), name);
      w.wasm_turn_multi(1, 1);
      step(330);
    }
    assert.equal(selectedModsTool(w), names[0]);
    if (sweep) {
      if (names.length > 1) {
        w.wasm_turn_multi(1, -1);
        step(330);
      }
      assert.equal(selectedModsTool(w), "SWEEP");
      const points = new Set();
      const ram = addr => w.wasm_read_main_ram(1, addr);
      if (tuned) assert.equal(ram(0xff200d) & 0xc0, 0x40, "dial save pending");
      w.wasm_set_key(1, KEY_IDS.MULTI_PUSH, 1);
      step(110);
      w.wasm_set_key(1, KEY_IDS.MULTI_PUSH, 0);
      for (let ms = 0; ms < 12000; ms += 10) {
        const hz = sweepTxHz(w, 1);
        if (ram(0xff9034) === 7) points.add(hz);
        if (ms % 70 === 0) w.wasm_set_meters(1, 53, 138, 128, sweepReflectedAdc(hz, 32), 64, 85, 48);
        step(10);
        if (ram(0xff9092) === 8) break;
      }
      const start = tuned ? 7_059_000 : 14_100_000;
      assert.deepEqual([...points], Array.from({ length: 41 }, (_, i) => start + 5000 * i));
      assert.equal(ram(0xff9092), 8, "frozen review");
      step(350);
      const trace = Array.from({ length: 41 }, (_, i) => w.wasm_read_panel_ram(1, 0xff2a19 + 65 + i));
      const dip = tuned ? 16 : 14;
      assert.ok(trace.every(Boolean) && trace[dip] < trace[0] && trace[dip] < trace[40], trace.join(","));
      assert.equal(catQuery(w, 1, "FA;"), tuned ? "FA007159000;" : "FA014200000;");
      tap(KEY_IDS.F);
      assert.equal(selectedModsTool(w), "SWEEP");
    } else {
      tap(KEY_IDS.MULTI_PUSH);
      if (names[0] === "QTUNE") {
        const notice = () => String.fromCharCode(...Array.from({ length: 10 },
          (_, i) => w.wasm_read_panel_ram(1, 0xff29f3 + i))).trim();
        assert.equal(w.wasm_read_main_ram(1, 0xff9034), 3);
        assert.equal(notice(), "AUTO 10s");
        tap(KEY_IDS.MULTI_PUSH);
        assert.equal(w.wasm_read_main_ram(1, 0xff9034), 0);
        assert.equal(notice(), "CANCEL");
      } else {
        assert.equal(w.wasm_read_main_ram(1, 0xff9050), 2);
        tap(KEY_IDS.F);
        assert.equal(selectedModsTool(w), "PROFL");
      }
    }
  }
}

function verifyMenuFavorites(w, layout) {
  const { exchange, transport } = JSON.parse(fs.readFileSync(
    path.join(REPO_ROOT, "data/configuration/v1/vectors.json"), "utf8"));
  const check = (cmd, reply) => assert.equal(catQuery(w, 1, cmd), reply, cmd);
  const step = ms => assert.equal(w.wasm_step_ms(1, ms), 0);
  check("AI;", "AI0;");
  check("FK01C,00;", exchange.resources[0]);
  // The shared vector illustrates an older FAV-only build. Walk the actual
  // layout through END before using its unchanged Shift binding exchange.
  if (layout === "HYBRID") {
    check("FK01C,01;", "FK01C,01,MODEKEYS,FFF,02;");
    check("FK01C,02;", "FK01C,02,PAGES,038,03;");
    check("FK01C,03;", "FK01C,03,MULTI,002,04;");
    check("FK01C,04;", "FK01C,04,END;");
    check("FK01R,KEYS,B;", "FK01E,RESOURCE;");
    check("FK01R,PAGES,P1A;", "FK01E,SLOT;");
    check("FK01R,MULTI,NORMAL;", "FK01E,SLOT;");
    check("FK01R,MODEKEYS,SSBA;", "FK01V,MODEKEYS,SSBA,FUNC:10;");
    check("FK01R,MODEKEYS,SSBB;", "FK01V,MODEKEYS,SSBB,FUNC:09;");
    check("FK01R,MODEKEYS,SSBC;", "FK01V,MODEKEYS,SSBC,FUNC:16;");
    check("FK01R,PAGES,P2A;", "FK01V,PAGES,P2A,FUNC:04;");
    check("FK01R,PAGES,P2B;", "FK01V,PAGES,P2B,FUNC:13;");
    check("FK01R,PAGES,P2C;", "FK01V,PAGES,P2C,PAGE:MODS;");
    check("FK01R,MULTI,SHIFT;", "FK01V,MULTI,SHIFT,TOOL:PWR;");
    check("FK01W,MULTI,SHIFT,FUNC:03;", "FK01V,MULTI,SHIFT,FUNC:03;");
    check("FK01W,MODEKEYS,CWB,MENU:1603;", "FK01V,MODEKEYS,CWB,MENU:1603;");
    const modsActions = [
      "PAGE:MODS",
      "TOOL:QTUNE",
      "TOOL:SWEEP",
      "TOOL:PROFL",
      "TOOL:PWR",
      "TOOL:CWDEC",
      "TOOL:MODE",
    ];
    for (const [res, slot] of [["PAGES", "P2B"], ["MULTI", "SHIFT"], ["FAV", "B"]]) {
      modsActions.forEach((action, idx) => {
        const cur = String(idx).padStart(3, "0");
        const next = String(idx + 1).padStart(3, "0");
        check(`FK01A,${res},${slot},${cur};`, `FK01A,${res},${slot},${cur},${action},Y,${next};`);
      });
      const end = String(modsActions.length).padStart(3, "0");
      check(`FK01A,${res},${slot},${end};`, `FK01A,${res},${slot},${end},END;`);
    }
    check("FK01W,PAGES,P2B,TOOL:PROFL;", "FK01V,PAGES,P2B,TOOL:PROFL;");
    check("FK01Q,PAGES,P2B,TOOL:QTUNE;", "FK01Q,PAGES,P2B,TOOL:QTUNE,Y;");
    check("FK01W,PAGES,P2B,TOOL:QTUNE;", "FK01V,PAGES,P2B,TOOL:QTUNE;");
    assert.equal(w.wasm_read_main_ram(1, 0xff9034), 0, "binding must not start Quick Tune");
  } else {
    check("FK01C,01;", "FK01C,01,KEYS,007,02;");
    check("FK01C,02;", "FK01C,02,END;");
    check("FK01R,PAGES,P2B;", "FK01E,RESOURCE;");
    check("FK01R,MODEKEYS,CWB;", "FK01E,RESOURCE;");
    check("FK01R,MULTI,SHIFT;", "FK01E,RESOURCE;");
    check("FK01Q,KEYS,B,MENU:1603;", "FK01Q,KEYS,B,MENU:1603,N;");
    check("FK01W,KEYS,B,FUNC:00;", "FK01V,KEYS,B,FUNC:00;");
    check("FK01A,FAV,B,000;", "FK01A,FAV,B,000,TOOL:PWR,Y,001;");
    check("FK01A,FAV,B,001;", "FK01A,FAV,B,001,END;");
  }
  check("FK01R,FAV,A;", "FK01V,FAV,A,FUNC:15;");
  check("FK01R,FAV,B;", "FK01V,FAV,B,FUNC:05;");
  check("FK01R,FAV,C;", "FK01V,FAV,C,FUNC:10;");
  // Seed FAV,B to MENU:1601 so the shared v1 protocol vectors exercise their
  // lowercase read + MENU:1601 -> MENU:1603 exchange unchanged.
  check("FK01W,FAV,B,MENU:1601;", "FK01V,FAV,B,MENU:1601;");
  for (const pair of transport) check(...pair);
  check("FK01Q,FAV,B,FUNC:18;", "FK01Q,FAV,B,FUNC:18,N;");
  check("FK01W,FAV,B,FUNC:18;", "FK01E,VALUE;");
  check(...exchange.probe);
  check(...exchange.before);
  check(...exchange.change);
  check(...exchange.verify);
  assert.equal(w.wasm_read_main_ram(1, 0xff9060), 0, "assignment must not open the editor");
  check("EX1601;", "EX1601050;");
  check("EX1603;", "EX1603050;");

  w.wasm_set_key(1, KEY_IDS.F, 1);
  step(500);
  // PANEL operating frame: three inverted Shift labels, six bytes per key.
  const labels = [0, 1, 2].map(key => String.fromCharCode(...Array.from({ length: 4 },
    (_, i) => w.wasm_read_panel_ram(1, 0xff29bf + key * 6 + i))));
  assert.deepEqual(labels, ["\x83DNR", "\x83HFP", "\x83WDH"]);
  check("FK01W,FAV,B,MENU:1601;", "FK01E,BUSY;");
  w.wasm_set_key(1, KEY_IDS.F, 0);
  step(250);
  check(...exchange.verify);
  w.wasm_power_cycle(1);
  step(4500);
  check(...exchange.verify);
  if (layout === "HYBRID") {
    check("FK01R,MODEKEYS,CWB;", "FK01V,MODEKEYS,CWB,MENU:1603;");
    check("FK01R,PAGES,P2B;", "FK01V,PAGES,P2B,TOOL:QTUNE;");
    check("FK01R,MULTI,SHIFT;", "FK01V,MULTI,SHIFT,FUNC:03;");
    assert.equal(w.wasm_read_main_ram(1, 0xff9034), 0, "restart must not start Quick Tune");
  } else {
    check("FK01R,KEYS,B;", "FK01V,KEYS,B,FUNC:00;");
  }
  console.log(`PASS WASM Menu Favorites: FK v1 ${layout}, Shift preview, busy rejection and restart`);
}

async function verifyHolds(w, mem, { mainBytes, panelBytes }, read) {
  const step = ms => assert.equal(w.wasm_step_ms(1, ms), 0);
  const labels = () => String.fromCharCode(...Array.from({ length: 8 },
    (_, i) => w.wasm_read_panel_ram(1, 0xff295b + 60 + i)));
  for (const ids of [["swr-hold"], ["s-meter-hold"], ["swr-hold", "s-meter-hold"]]) {
    const stack = await loadSimulatorStack(ids, read);
    const image = await applyPatchJsonStack(mainBytes, panelBytes, stack);
    assert.deepEqual(image.panelBytes, panelBytes);
    const swr = ids.includes("swr-hold");
    const signal = ids.includes("s-meter-hold");
    bootAndVerifySlot(w, mem, 1, ids.join(" + "), image.mainBytes, panelBytes, 6200, false, swr);
    w.wasm_set_meters(1, 32, 138, 128, 27, 64, 85, 48);
    step(500);
    w.wasm_set_ptt(1, 1, 0);
    step(350);
    assert.equal(labels(), signal ? "\xe0S9 \xc0+60" : "\0".repeat(8));
    w.wasm_set_meters(1, 32, 138, 128, 13, 64, 85, 48);
    step(250);
    w.wasm_set_ptt(1, 0, 0);
    step(350);
    assert.equal(labels(), swr ? "\xc0SWR\xc01.5" : "\0".repeat(8));
  }
}

async function verifyTriMcuWasmJit(w, mem, { mainBytes, panelBytes, dspBytes }, label = "Tri-MCU + C6746 WASM JIT") {
  w.wasm_init(1);
  mem.set(mainBytes, w.wasm_main_flash_ptr(1));
  mem.set(panelBytes, w.wasm_panel_flash_ptr(1));
  mem.set(dspBytes, w.wasm_dsp_dat_ptr());
  assert.equal(w.wasm_load_dsp_dat(1, dspBytes.length), 1, `${label}: failed to load DSP .dat`);
  w.wasm_reset(1);

  const stepChecked = (ms, elapsed) => {
    const rc = w.wasm_step_ms(1, ms);
    assert.equal(
      rc,
      0,
      `${label}: WASM step faulted at ${elapsed}ms (main_status=${w.wasm_get_main_status(1)}, ` +
        `panel_status=${w.wasm_get_panel_status(1)}, ` +
        `dsp_status=${w.wasm_get_dsp_rt_field(1, 2)}, ` +
        `dsp_pc=0x${(w.wasm_get_dsp_rt_field(1, 7) >>> 0).toString(16)}, ` +
        `dsp_fault_pc=0x${(w.wasm_get_dsp_rt_field(1, 8) >>> 0).toString(16)}, ` +
        `dsp_fault_addr=0x${(w.wasm_get_dsp_rt_field(1, 10) >>> 0).toString(16)})`
    );
  };

  try {
    // Mirror the browser boot pipeline: warm up DSP packet cache out of reset,
    // attach the client-side C6746 WASM JIT, hot-recompile once after initial
    // hot-code discovery, and verify full boot + live CAT with zero DSP faults.
    const bootMs = 4500;
    const chunkMs = 50;
    let jitAttached = false;
    let recompiled = false;
    for (let t = 0; t < bootMs; t += chunkMs) {
      stepChecked(chunkMs, t);
      const elapsed = t + chunkMs;
      const poll = readDspJitPollState(w, 1);
      if (!jitAttached && poll.attached && !poll.inReset && poll.pktCacheCount > 0) {
        const jit = await compileAndAttachWasmJit(w, { fromCache: true });
        assert.equal(jit.supported, true, `${label}: expected WebAssembly tail-call support`);
        assert.equal(jit.attached, true, `${label}: expected C6746 WASM JIT to attach (${jit.reason ?? "ok"})`);
        jitAttached = true;
      } else if (jitAttached && !recompiled && elapsed >= 300) {
        const jit = await compileAndAttachWasmJit(w, { fromCache: true });
        assert.equal(jit.attached, true, `${label}: hot recompile failed (${jit.reason ?? "ok"})`);
        recompiled = true;
      }
    }

    assert.equal(jitAttached, true, `${label}: DSP never left reset to attach JIT`);
    assert.equal(recompiled, true, `${label}: expected hot recompile after DSP warmup`);
    assert.equal(w.wasm_get_dsp_rt_field(1, 0), 1, `${label}: DSP expected attached`);
    assert.equal(w.wasm_get_dsp_rt_field(1, 2), 0, `${label}: DSP CPU status expected Ok (0)`);
    assert.equal(w.wasm_get_dsp_rt_field(1, 4), 1, `${label}: C6746 WASM JIT expected active`);
    assert.equal(w.wasm_get_dsp_field(1, 2), 1, `${label}: DSP link_ready expected 1`);
    assert.ok(w.wasm_get_lcd_writes(1) > 0, `${label}: expected LCD writes > 0`);

    const lcdPtr = w.wasm_lcd_ptr(1);
    const lcdSize = w.wasm_lcd_size();
    const litPixels = countLitPixels(mem.subarray(lcdPtr, lcdPtr + lcdSize));
    assert.ok(litPixels > 100, `${label}: expected >100 lit LCD pixels, got ${litPixels}`);

    const idReply = catQuery(w, 1, "ID;");
    assert.equal(idReply, "ID0650;", `${label}: unexpected CAT ID; reply ${JSON.stringify(idReply)}`);
    const faReply = catQuery(w, 1, "FA;");
    assert.equal(faReply, "FA007000000;", `${label}: unexpected CAT FA; reply ${JSON.stringify(faReply)}`);

    console.log(
      `PASS WASM Tri-MCU (${label}): booted ${bootMs}ms with C6746 WASM JIT, ` +
        `DSP ready, ${litPixels} lit LCD px, CAT ${idReply} ${faReply}`
    );
  } finally {
    detachWasmJit(w);
    w.wasm_detach_dsp(1);
  }
}

async function main() {
  const { zipPath, outDir } = parseArgs(process.argv.slice(2));
  const zipBytes = new Uint8Array(fs.readFileSync(zipPath));
  const extracted = await extractYaesuFirmwareZip(zipBytes);
  console.log(
    `Decoded & SHA-256-verified ${extracted.mainName} (${extracted.mainBytes.length} B) ` +
      `and ${extracted.panelName} (${extracted.panelBytes.length} B)`
  );

  if (outDir !== null) {
    const safeOut = assertSafeOutDir(outDir);
    fs.mkdirSync(safeOut, { recursive: true });
    assertSafeOutDir(safeOut);
    writeDecodedBinarySafe(safeOut, "AH065_M_V0110.bin", extracted.mainBytes);
    writeDecodedBinarySafe(safeOut, "AH065_P_V0101.bin", extracted.panelBytes);
  }

  const allLocalCatalog = PATCH_CATALOG.filter((p) => p.source?.type === "local");
  const localCatalog = allLocalCatalog.filter((p) => p.simulatable);
  const byId = new Map([...allLocalCatalog, ...GRID_PROVIDERS].map((p) => [p.id, p]));
  const read = id => JSON.parse(fs.readFileSync(path.resolve(WEB_DIR, byId.get(id).source.url), "utf8"));
  const bundledDocs = await loadSimulatorStack(localCatalog.map(p => p.id), read);

  const patched = await applyPatchJsonStack(
    extracted.mainBytes,
    extracted.panelBytes,
    bundledDocs
  );
  // Also verify non-simulatable local mods (such as cat-dvs-upload) apply cleanly on their own.
  for (const nonSim of allLocalCatalog.filter((p) => !p.simulatable)) {
    const nonSimDocs = await loadSimulatorStack([nonSim.id], read);
    await applyPatchJsonStack(extracted.mainBytes, extracted.panelBytes, nonSimDocs);
  }

  const wasmBytes = fs.readFileSync(path.join(WEB_DIR, "ft891sim.wasm"));
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const w = instance.exports;
  const mem = new Uint8Array(w.memory.buffer);

  bootAndVerifySlot(w, mem, 0, "Stock 2022-12", extracted.mainBytes, extracted.panelBytes);
  bootAndVerifySlot(
    w,
    mem,
    1,
    `Bundled ${bundledDocs.length}-patch stack`,
    patched.mainBytes,
    patched.panelBytes
  );
  assert.equal(catQuery(w, 0, "FK01C,00;"), "?;");
  verifyMenuFavorites(w, "HYBRID");
  const favorites = await loadSimulatorStack(["key-bus", "menu-favorites"], read);
  const image = await applyPatchJsonStack(extracted.mainBytes, extracted.panelBytes, favorites);
  assert.deepEqual(image.panelBytes, extracted.panelBytes);
  bootAndVerifySlot(w, mem, 1, "Menu Favorites", image.mainBytes, image.panelBytes);
  verifyMenuFavorites(w, "KEYS");
  const pages = await loadSimulatorStack(["key-bus", "menu-favorites", "softkey-pages"], read);
  const noGrid = await applyPatchJsonStack(extracted.mainBytes, extracted.panelBytes, pages);
  assert.deepEqual(noGrid.panelBytes, extracted.panelBytes);
  bootAndVerifySlot(w, mem, 1, "Pages without tools", noGrid.mainBytes, noGrid.panelBytes);
  assert.equal(catQuery(w, 1, "FK01C,01;"), "FK01C,01,MODEKEYS,FFF,02;");
  assert.equal(catQuery(w, 1, "FK01C,02;"), "FK01C,02,PAGES,038,03;");
  assert.equal(catQuery(w, 1, "FK01C,03;"), "FK01C,03,END;");
  assert.equal(catQuery(w, 1, "FK01A,MODEKEYS,SSBA,000;"), "FK01A,MODEKEYS,SSBA,000,END;");
  assert.equal(catQuery(w, 1, "FK01Q,MODEKEYS,SSBA,PAGE:MODS;"), "FK01Q,MODEKEYS,SSBA,PAGE:MODS,N;");
  assert.equal(catQuery(w, 1, "FK01R,PAGES,P2C;"), "FK01V,PAGES,P2C,FUNC:07;");
  assert.equal(catQuery(w, 1, "FK01W,PAGES,P2A,TOOL:QTUNE;"), "FK01E,VALUE;");
  await verifyMods(w, mem, extracted, read);
  await verifyHolds(w, mem, extracted, read);
  if (extracted.dspBytes) {
    await verifyTriMcuWasmJit(
      w,
      mem,
      { mainBytes: patched.mainBytes, panelBytes: patched.panelBytes, dspBytes: extracted.dspBytes },
      `Bundled ${bundledDocs.length}-patch stack + DSP`
    );
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
  await main();
}
