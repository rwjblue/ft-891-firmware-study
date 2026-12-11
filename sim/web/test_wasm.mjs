/**
 * Offline Node.js verification for sim/web/ft891sim.wasm and sim/web/patcher.js.
 * Uses only synthetic H8SX dual-MCU images (zero Yaesu firmware required).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  FLASH_SIZE,
  applyPatchJsonStack,
  inspectFirmwareImage,
  sha256Hex,
} from "./patcher.js";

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
}

await testWasmDualSlot();
await testPatcher();
console.log("WASM web simulator: dual-slot ft891sim.wasm and patcher.js tests passed");
