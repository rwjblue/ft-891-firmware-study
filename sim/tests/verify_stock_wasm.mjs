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
import { KEY_IDS } from "../../site/web/controls_meta.js";
import { selectedModsTool } from "../../site/web/sim_helpers.js";
import { sweepReplay } from "../../site/web/sweep_preview.js";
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

export function bootAndVerifySlot(w, mem, slot, label, mainBytes, panelBytes, bootMs = 4500) {
  w.wasm_init(slot);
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

  assert.equal(w.wasm_get_main_status(slot), 0, `${label}: MAIN CPU status non-zero`);
  assert.equal(w.wasm_get_panel_status(slot), 0, `${label}: PANEL CPU status non-zero`);
  assert.equal(w.wasm_get_dsp_field(slot, 2), 1, `${label}: DSP link_ready expected 1`);
  assert.ok(w.wasm_get_lcd_writes(slot) > 0, `${label}: expected LCD writes > 0`);

  const lcdPtr = w.wasm_lcd_ptr(slot);
  const lcdSize = w.wasm_lcd_size();
  const litPixels = countLitPixels(mem.subarray(lcdPtr, lcdPtr + lcdSize));
  assert.ok(litPixels > 100, `${label}: expected >100 lit LCD pixels, got ${litPixels}`);

  const idReply = catQuery(w, slot, "ID;");
  assert.equal(idReply, "ID0650;", `${label}: unexpected CAT ID; reply ${JSON.stringify(idReply)}`);

  const faReply = catQuery(w, slot, "FA;");
  assert.equal(
    faReply,
    "FA007000000;",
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
  const tools = { SWEEP: "swr-sweep", QTUNE: "quick-tune", PROFL: "profiles" };
  for (const names of [["SWEEP"], ["QTUNE"], ["PROFL"], Object.keys(tools)]) {
    const ids = ["key-bus", ...names.map(name => tools[name])];
    const stack = await loadSimulatorStack(ids, {
      "swr-sweep": () => sweepReplay(mainBytes, panelBytes, "sweep-dip"),
    }, read);
    const image = await applyPatchJsonStack(mainBytes, panelBytes, stack);
    if (!names.includes("SWEEP")) assert.deepEqual(image.panelBytes, panelBytes);
    bootAndVerifySlot(w, mem, 1, names.join(" + "), image.mainBytes, image.panelBytes);
    for (let i = 0; i < 8 && !selectedModsTool(w); i++) tap(KEY_IDS.F);
    for (const name of names) {
      assert.equal(selectedModsTool(w), name);
      w.wasm_turn_multi(1, 1);
      step(330);
    }
    assert.equal(selectedModsTool(w), names[0]);
    tap(KEY_IDS.MULTI_PUSH);
    if (names[0] === "SWEEP") {
      assert.equal(w.wasm_read_panel_ram(1, 0xff2a1c), "S".charCodeAt(0));
      tap(KEY_IDS.F);
      assert.equal(selectedModsTool(w), "SWEEP");
    } else if (names[0] === "QTUNE") {
      assert.equal(w.wasm_read_main_ram(1, 0xff9034), 3);
      tap(KEY_IDS.MULTI_PUSH);
      assert.equal(w.wasm_read_main_ram(1, 0xff9034), 0);
    } else {
      assert.equal(w.wasm_read_main_ram(1, 0xff9050), 2);
      tap(KEY_IDS.F);
      assert.equal(selectedModsTool(w), "PROFL");
    }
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

  const localCatalog = PATCH_CATALOG.filter((p) => p.source?.type === "local");
  const byId = new Map([...localCatalog, ...GRID_PROVIDERS].map((p) => [p.id, p]));
  const read = id => JSON.parse(fs.readFileSync(path.resolve(WEB_DIR, byId.get(id).source.url), "utf8"));
  const bundledDocs = await loadSimulatorStack(localCatalog.map(p => p.id), {}, read);

  const patched = await applyPatchJsonStack(
    extracted.mainBytes,
    extracted.panelBytes,
    bundledDocs
  );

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
  await verifyMods(w, mem, extracted, read);
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : null;
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
  await main();
}
