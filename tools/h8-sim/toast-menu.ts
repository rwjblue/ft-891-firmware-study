/** Differentially verify c/toast_menu.c against stock MAIN 01-10 in H8SX sim. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSim } from "../elfsim.ts";
import { readStockMain } from "../stock-main.ts";
import {
  assembleAndLinkH8,
  assertRecordsMatch,
  binutils,
  compileHostOracle,
  packVectors,
  parseRecords as parseH8Records,
  parseSimCliArgs,
  ROOT,
  runH8Elf,
  runHostOracleExec,
  type StockSlice,
  writeSlices,
} from "./common.ts";

export { packVectors };

export const FIXTURE = join(ROOT, "tests/h8/toast_menu");
export const MARKER = Buffer.from("TOASTDONE!\n", "ascii");
export const INPUT_SIZE = 28;
export const RECORD_SIZE = 64;

export const SLICES: readonly StockSlice[] = [
  ["menu_save_if_dirty.local", 0x004e38, 0x004e54], // 28 B
  ["softkey_focused.local", 0x00ba8c, 0x00baec], // 96 B
  ["menu_edit_step.local", 0x00fe20, 0x00fe36], // 22 B
  ["payload_tail.local", 0x022f66, 0x022fb0], // 74 B
  ["toast_overlay.local", 0x0234c8, 0x02403a], // 2,930 B
  ["inline_switch.local", 0x02a6aa, 0x02a6c8], // 30 B
];

export const OP_MENU_SAVE = 0;
export const OP_MENU_EDIT = 1;
export const OP_SOFTKEY_FOCUSED = 2;
export const OP_TOAST_TAIL = 3;

interface ToastVecOptions {
  radioModeFlags?: number;
  bandStepFlags?: number;
  cwEditFlags?: number;
  popupFlags?: number;
  scopeFlags?: number;
  tempFunc?: number;
  focusedFunc?: number;
  softA?: number;
  softB?: number;
  softC?: number;
  statusOvl?: number;
  focusTimer?: number;
  opMode?: number;
  rxMode?: number;
  moniLevel?: number;
  agcState?: number;
  widthHz?: number;
  flagByte?: number;
  auxU8?: number;
  shiftHz?: number;
  freq10hz?: number;
}

function vec(op: number, opts: ToastVecOptions = {}): Buffer {
  const buf = Buffer.alloc(INPUT_SIZE, 0);
  buf[0] = op;
  buf[1] = opts.radioModeFlags ?? 0;
  buf[2] = opts.bandStepFlags ?? 0;
  buf[3] = opts.cwEditFlags ?? 0;
  buf[4] = opts.popupFlags ?? 0;
  buf[5] = opts.scopeFlags ?? 0;
  buf[6] = opts.tempFunc ?? 0;
  buf[7] = opts.focusedFunc ?? 0;
  buf[8] = opts.softA ?? 0x01;
  buf[9] = opts.softB ?? 0x02;
  buf[10] = opts.softC ?? 0x03;
  buf[11] = opts.statusOvl ?? 0;
  buf.writeUInt16BE(opts.focusTimer ?? 0, 12);
  buf[14] = opts.opMode ?? 0;
  buf[15] = opts.rxMode ?? 0;
  buf[16] = opts.moniLevel ?? 0;
  buf[17] = opts.agcState ?? 0;
  buf.writeUInt16BE(opts.widthHz ?? 0, 18);
  buf[20] = opts.flagByte ?? 0;
  buf[21] = opts.auxU8 ?? 0;
  buf.writeInt16BE(opts.shiftHz ?? 0, 22);
  buf.writeUInt16BE(opts.freq10hz ?? 0, 24);
  buf.writeUInt16BE(0, 26);
  return buf;
}

/** Generate comprehensive differential vectors across all toast & menu paths. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. menu_save_if_dirty: dirty bit clear/set with unrelated bits (8)
  for (const dirty of [0x00, 0x02]) {
    for (const other of [0x00, 0x01, 0x80, 0xfd]) {
      vectors.push(vec(OP_MENU_SAVE, { radioModeFlags: dirty | (other & ~0x02) }));
    }
  }

  // 2. menu_edit_step: direction bit 2 clear/set with unrelated bits (8)
  for (const dec of [0x00, 0x04]) {
    for (const other of [0x00, 0x01, 0x80, 0xfb]) {
      vectors.push(vec(OP_MENU_EDIT, { bandStepFlags: dec | (other & ~0x04) }));
    }
  }

  // 3. softkey_get_focused_func_id: full priority matrix (16)
  for (const tempEn of [0x00, 0x02]) {
    for (const popupEn of [0x00, 0x80]) {
      for (let sel = 0; sel < 4; sel++) {
        vectors.push(
          vec(OP_SOFTKEY_FOCUSED, {
            cwEditFlags: tempEn | 0x40,
            popupFlags: popupEn | 0x10,
            scopeFlags: sel | 0xfc,
            tempFunc: 0x0a,
            focusedFunc: 0x09,
            softA: 0x01,
            softB: 0x02,
            softC: 0x03,
          }),
        );
      }
    }
  }

  // 4. Toast timer == 0 (inactive) across status_overlay_flags values (4)
  for (const st of [0x00, 0x01, 0x80, 0xfe]) {
    vectors.push(
      vec(OP_TOAST_TAIL, {
        cwEditFlags: 0x02,
        tempFunc: 0x0a,
        statusOvl: st,
        focusTimer: 0,
      }),
    );
  }

  // 5. All 47 function IDs (0..44 + 45, 255) with flag off & on (94)
  const fids = [...Array.from({ length: 45 }, (_, i) => i), 45, 255];
  for (const fid of fids) {
    for (const flagByte of [0x00, 0xff]) {
      vectors.push(
        vec(OP_TOAST_TAIL, {
          cwEditFlags: 0x02,
          tempFunc: fid,
          focusTimer: 5,
          opMode: 2,
          rxMode: 2,
          moniLevel: 50,
          agcState: flagByte ? 0x50 : 0x00,
          widthHz: 2400,
          flagByte,
          auxU8: 12,
          shiftHz: flagByte ? -150 : 0,
          freq10hz: 125,
        }),
      );
    }
  }

  // 6. MONI (0x03): all modes 0..12 x off/on x boundary levels (78)
  for (let mode = 0; mode < 13; mode++) {
    for (const [flagByte, lvl] of [
      [0x00, 0],
      [0x01, 0],
      [0x01, 7],
      [0x01, 42],
      [0x01, 100],
      [0x01, 255],
    ] as const) {
      vectors.push(
        vec(OP_TOAST_TAIL, {
          cwEditFlags: 0x02,
          tempFunc: 0x03,
          focusTimer: 1,
          opMode: mode,
          moniLevel: lvl,
          flagByte,
        }),
      );
    }
  }

  // 7. NAR (0x07): all effective RX modes 0..11 x narrow bit x width boundaries (72)
  for (let rxMode = 0; rxMode < 12; rxMode++) {
    for (const [flagByte, hz] of [
      [0x00, 50],
      [0xff, 300],
      [0x00, 2400],
      [0xff, 9999],
      [0x00, 10000],
      [0xff, 12000],
    ] as const) {
      vectors.push(
        vec(OP_TOAST_TAIL, {
          cwEditFlags: 0x02,
          tempFunc: 0x07,
          focusTimer: 2,
          opMode: rxMode,
          rxMode,
          widthHz: hz,
          flagByte,
        }),
      );
    }
  }

  // 8. SHIFT (0x09): all modes 0..11 x signed Hz boundaries (84)
  for (let mode = 0; mode < 12; mode++) {
    for (const hz of [-1200, -100, -10, -1, 0, 1, 1200]) {
      vectors.push(
        vec(OP_TOAST_TAIL, {
          cwEditFlags: 0x02,
          tempFunc: 0x09,
          focusTimer: 3,
          opMode: mode,
          shiftHz: hz,
        }),
      );
    }
  }

  // 9. NOTCH (0x0B), DNF (0x10), CONTOUR (0x11): all modes 0..12 x off/on (78)
  for (const fid of [0x0b, 0x10, 0x11]) {
    for (let mode = 0; mode < 13; mode++) {
      for (const flagByte of [0x00, 0xff]) {
        vectors.push(
          vec(OP_TOAST_TAIL, {
            cwEditFlags: 0x02,
            tempFunc: fid,
            focusTimer: 4,
            opMode: mode,
            flagByte,
            freq10hz: 320,
          }),
        );
      }
    }
  }

  // 10. Numeric/table edge cases
  for (const lvl of [0, 1, 9, 10, 99, 100, 255]) {
    vectors.push(
      vec(OP_TOAST_TAIL, {
        cwEditFlags: 0x02,
        tempFunc: 0x02,
        focusTimer: 1,
        flagByte: 0x04,
        auxU8: lvl,
      }),
    );
  }
  for (let nb = 0; nb < 16; nb++) {
    vectors.push(
      vec(OP_TOAST_TAIL, {
        cwEditFlags: 0x02,
        tempFunc: 0x08,
        focusTimer: 1,
        flagByte: 0x02,
        auxU8: nb,
      }),
    );
  }
  for (const hz of [0, 5, 50, 500, 2400, 9999, 10000, 12000, 65535]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x0a, focusTimer: 1, widthHz: hz }),
    );
  }
  for (let mtr = 0; mtr < 5; mtr++) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x0c, focusTimer: 1, auxU8: mtr }),
    );
  }
  for (const agc of [0x00, 0x40, 0x50, 0x60, 0x70]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x0e, focusTimer: 1, agcState: agc }),
    );
  }
  for (const dnr of [0x00, 0x10, 0x11, 0x19, 0x1a, 0x1f]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x0f, focusTimer: 1, flagByte: dnr }),
    );
  }
  for (const wpm of [4, 9, 10, 20, 60]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x1e, focusTimer: 1, auxU8: wpm }),
    );
  }
  for (const apf of [0xe7, 0xff, 0x00, 0x01, 0x19]) {
    vectors.push(
      vec(OP_TOAST_TAIL, {
        cwEditFlags: 0x02,
        tempFunc: 0x20,
        focusTimer: 1,
        flagByte: 0x20,
        auxU8: apf,
      }),
    );
  }
  for (const pitch of [0, 10, 40, 75]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x21, focusTimer: 1, auxU8: pitch }),
    );
  }
  for (const toneFlags of [0x00, 0x40, 0x50, 0x60, 0x70]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x24, focusTimer: 1, flagByte: toneFlags }),
    );
  }
  for (const idx of [0, 10, 49]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x25, focusTimer: 1, auxU8: idx }),
    );
  }
  for (const idx of [0, 50, 103]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x26, focusTimer: 1, auxU8: idx }),
    );
  }
  for (const rpt of [0x00, 0x04, 0x08, 0x0c]) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x27, focusTimer: 1, flagByte: rpt }),
    );
  }
  for (let span = 0; span < 5; span++) {
    vectors.push(
      vec(OP_TOAST_TAIL, { cwEditFlags: 0x02, tempFunc: 0x2c, focusTimer: 1, auxU8: span }),
    );
  }

  // 11. Focus selection via normal soft-key A/B/C/CLAR and popup focus inside payload tail (5)
  for (const [popup, sel] of [
    [0x80, 0],
    [0x00, 0],
    [0x00, 1],
    [0x00, 2],
    [0x00, 3],
  ] as const) {
    vectors.push(
      vec(OP_TOAST_TAIL, {
        cwEditFlags: 0x00,
        popupFlags: popup,
        scopeFlags: sel,
        focusedFunc: 0x21,
        softA: 0x01,
        softB: 0x05,
        softC: 0x1e,
        focusTimer: 1,
        flagByte: 0xff,
        auxU8: 25,
      }),
    );
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "toast_menu.h"
#include <stdio.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }
static void wr32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);  p[3] = (uint8_t)v;
}

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    if (argc != 2) return 2;
    f = fopen(argv[1], "rb");
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[28], rec[64];
        struct toast_menu_input in;
        struct toast_menu_result out;
        int k;
        if (fread(v, 1, 28, f) != 28) return 2;
        in.op = v[0];
        in.radio_mode_flags = v[1];
        in.band_step_flags = v[2];
        in.cw_edit_and_list_flags = v[3];
        in.panel_popup_screen_flags = v[4];
        in.softkey_and_scope_flags = v[5];
        in.softkey_temp_func_id = v[6];
        in.softkey_focused_func_id = v[7];
        in.soft_key_a = v[8];
        in.soft_key_b = v[9];
        in.soft_key_c = v[10];
        in.status_overlay_flags = v[11];
        in.softkey_focus_timer = rd16(v + 12);
        in.op_mode_id = v[14];
        in.eff_rx_mode_id = v[15];
        in.moni_level = v[16];
        in.agc_state = v[17];
        in.width_hz = rd16(v + 18);
        in.flag_byte = v[20];
        in.aux_u8 = v[21];
        in.shift_hz = (int16_t)rd16(v + 22);
        in.freq_10hz = rd16(v + 24);
        toast_menu_step(&in, &out);
        for (k = 0; k < 64; ++k) rec[k] = 0;
        rec[0] = out.ret_r0l;
        rec[1] = out.status_overlay_flags;
        wr16(rec + 2, out.er2_delta);
        rec[4] = out.saved_regs_ok;
        rec[5] = out.call_count;
        for (k = 0; k < 10; ++k) rec[6 + k] = out.calls[k];
        rec[16] = out.memcpy_count;
        wr32(rec + 17, out.memcpys[0].src_addr);
        rec[21] = out.memcpys[0].dst_off;
        rec[22] = out.memcpys[0].len;
        wr32(rec + 23, out.memcpys[1].src_addr);
        rec[27] = out.memcpys[1].dst_off;
        rec[28] = out.memcpys[1].len;
        for (k = 0; k < 28; ++k) rec[30 + k] = out.toast_buf[k];
        if (fwrite(rec, 1, 64, stdout) != 64) return 2;
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const vecFile = join(workdir, "vectors.local");
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/toast_menu.c")],
    driverSource: HOST_DRIVER_C,
  });
  return runHostOracleExec(exe, [vecFile], vectors.length, RECORD_SIZE);
}

export function runStockSim(
  simBin: string,
  mainBin: string,
  vectors: readonly Uint8Array[],
  workdir: string,
): Buffer[] {
  const image = readStockMain(mainBin);
  writeSlices(workdir, image, SLICES);
  writeFileSync(join(workdir, "vectors.local"), packVectors(vectors));
  const elf = assembleAndLinkH8(workdir, binutils(), {
    fixtureDir: FIXTURE,
    elfName: "toast_menu_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-toast-menu-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} func=0x${v[6].toString(16).padStart(2, "0")} mode=${v[14]}):\n` +
      `  host : hdr=${h.subarray(0, 30).toString("hex")} buf=${h.subarray(30, 58).toString("hex")}\n` +
      `  stock: hdr=${s.subarray(0, 30).toString("hex")} buf=${s.subarray(30, 58).toString("hex")}`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "toast-menu-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-toast-menu [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: toast_menu C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
