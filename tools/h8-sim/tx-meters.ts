/** Differentially verify c/tx_meters.c against stock MAIN 01-10 and PANEL 01-01. */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSim } from "../elfsim.ts";
import { readStockDecoded, readStockMain } from "../stock-main.ts";
import {
  assembleAndLinkH8,
  assertRecordsMatch,
  binutils,
  compileHostOracle,
  packVectors,
  parseRecords,
  parseSimCliArgs,
  ROOT,
  runH8Elf,
  runHostOracleExec,
  type StockSlice,
  writeSlices,
} from "./common.ts";

export { packVectors, parseRecords };

export const FIXTURE = join(ROOT, "tests/h8/tx_meters");

export const MAIN_MARKER = Buffer.from("MMTR-DONE!\n", "ascii");
export const MAIN_INPUT_SIZE = 26;
export const MAIN_RECORD_SIZE = 16;
export const MAIN_SLICES: readonly StockSlice[] = [
  ["meter_core.local", 0x02b37e, 0x02b4ea], // 364 B
  ["inline_switch.local", 0x02a6aa, 0x02a6c8], // 30 B
];

export const PANEL_MARKER = Buffer.from("PMTR-DONE!\n", "ascii");
export const PANEL_INPUT_SIZE = 16;
export const PANEL_RECORD_SIZE = 256;
export const PANEL_SLICES: readonly StockSlice[] = [
  ["panel_meter_draw.local", 0x004ee2, 0x005062], // 384 B
  ["panel_meter_ticks.local", 0x007f28, 0x008132], // 522 B
];

/** Build 6 x 118 big-endian synthetic scale words (zero vendor artwork). */
export function synthScalesBlob(): Buffer {
  const buf = Buffer.alloc(6 * 118 * 2);
  let offset = 0;
  for (let scaleIdx = 0; scaleIdx < 6; scaleIdx++) {
    for (let col = 0; col < 118; col++) {
      const lo = ((scaleIdx + 1) * 0x13 + col) & 0x0f;
      const hi = ((scaleIdx + 1) * 0x29 + col * 3) & 0x0f;
      buf.writeUInt16BE((hi << 8) | lo, offset);
      offset += 2;
    }
  }
  return buf;
}

interface MainMeterVecOptions {
  dial?: number;
  waitDisp?: number;
  swrFlags?: number;
  radioMode?: number;
  waitTuner?: number;
  atas?: number;
  phdr?: number;
  txSel?: number;
  alignSel?: number;
  panelVal?: number;
  txRxNz?: number;
  rxSmeter?: number;
  poBar?: number;
  poCat?: number;
  alc?: number;
  alcSc?: number;
  swrBar?: number;
  swrCat?: number;
  compBar?: number;
  compCat?: number;
  idBar?: number;
  idSc?: number;
  vddDv?: number;
  vddSc?: number;
}

function mvec(op: number, opts: MainMeterVecOptions = {}): Buffer {
  return Buffer.from([
    op,
    opts.dial ?? 0x01,
    opts.waitDisp ?? 0x00,
    opts.swrFlags ?? 0xff,
    opts.radioMode ?? 0x00,
    opts.waitTuner ?? 0x00,
    opts.atas ?? 0x00,
    opts.phdr ?? 0x00,
    opts.txSel ?? 0,
    opts.alignSel ?? 0,
    opts.panelVal ?? 0x77,
    opts.txRxNz ?? 0,
    opts.rxSmeter ?? 0x44,
    opts.poBar ?? 0x61,
    opts.poCat ?? 0x62,
    opts.alc ?? 0x71,
    opts.alcSc ?? 0x72,
    opts.swrBar ?? 0x81,
    opts.swrCat ?? 0x82,
    opts.compBar ?? 0x91,
    opts.compCat ?? 0x92,
    opts.idBar ?? 0xa1,
    opts.idSc ?? 0xa2,
    opts.vddDv ?? 0x8a,
    opts.vddSc ?? 0xb2,
    0,
  ]);
}

/** Build MAIN 01-10 meter update & TX/alignment selection vectors. */
export function buildMainVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. meter_select_tx_display: 16 * 2 * 2 = 64
  for (let txSel = 0; txSel < 16; txSel++) {
    for (const atas of [0x00, 0x20]) {
      for (const tuner of [0x00, 0x80]) {
        vectors.push(mvec(1, { txSel: txSel | 0xa0, atas, waitTuner: tuner }));
      }
    }
  }

  // 2. meter_select_alignment_display: 8 * 2 = 16
  for (let alignSel = 0; alignSel < 8; alignSel++) {
    for (const waitDisp of [0x00, 0x80]) {
      vectors.push(mvec(2, { alignSel, waitDisp }));
    }
  }

  // 3. meter_update_task: 1 + 16 + 7 + 6 = 30
  vectors.push(mvec(0, { dial: 0x00 }));
  for (const radioMode of [0x00, 0x80]) {
    for (const waitDisp of [0x00, 0x80]) {
      for (const phdr of [0x00, 0x04]) {
        for (const txRxNz of [0, 1]) {
          vectors.push(mvec(0, { dial: 0x01, radioMode, waitDisp, phdr, txRxNz }));
        }
      }
    }
  }
  for (let txSel = 0; txSel < 7; txSel++) {
    vectors.push(mvec(0, { dial: 0x01, waitDisp: 0x80, phdr: 0x04, txRxNz: 0, txSel }));
  }
  for (let alignSel = 0; alignSel < 6; alignSel++) {
    vectors.push(mvec(0, { dial: 0x01, radioMode: 0x80, waitDisp: 0x80, alignSel }));
  }

  return vectors;
}

interface PanelMeterVecOptions {
  mode?: number;
  val?: number;
  boot?: number;
  sched?: number;
  disp?: number;
  bcd?: number;
  txCached?: number;
  peakVal?: number;
  peakSub?: number;
  peakTmr?: number;
  peakDur?: number;
  target?: number;
  cur?: number;
  decay?: number;
  fbSeed?: number;
}

function pvec(op: number, opts: PanelMeterVecOptions = {}): Buffer {
  return Buffer.from([
    op,
    opts.mode ?? 0x00,
    opts.val ?? 0,
    opts.boot ?? 0x02,
    opts.sched ?? 0x10,
    opts.disp ?? 0x40,
    opts.bcd ?? 0x00,
    opts.txCached ?? 0,
    opts.peakVal ?? 0,
    opts.peakSub ?? 50,
    opts.peakTmr ?? 1,
    opts.peakDur ?? 1,
    opts.target ?? 0,
    opts.cur ?? 0,
    opts.decay ?? 1,
    opts.fbSeed ?? 0x81,
  ]);
}

/** Build PANEL 01-01 meter rendering, decay, and peak-hold vectors. */
export function buildPanelVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. draw_meter_and_scale: all 256 raw values
  for (let v = 0; v < 256; v++) {
    vectors.push(
      pvec(0, {
        mode: 0x50, // peak=1, TX=1, scale=0 (PO)
        val: v,
        disp: 0x40,
        bcd: 0x02,
        txCached: 0,
        peakDur: 1,
        peakVal: Math.max(0, v - 10),
        cur: 0,
        fbSeed: 0x81,
      }),
    );
  }

  // 2. Scale/mode transitions, SWR 1-col floor, peak duration decoding, init
  for (const txBit of [0x00, 0x10]) {
    for (let scale = 0; scale < 6; scale++) {
      vectors.push(
        pvec(0, {
          mode: 0x40 | txBit | scale,
          val: 0,
          disp: 0x40,
          bcd: txBit ? 0x02 : 0x00,
          txCached: scale,
          peakDur: 1,
          peakVal: 128,
          cur: 0,
        }),
      );
    }
  }
  for (const peakBits of [0x00, 0x40, 0x80, 0xc0]) {
    for (const prevDur of [0, 1, 4]) {
      for (const val of [40, 200]) {
        vectors.push(
          pvec(0, {
            mode: peakBits | 0x10 | 2, // TX SWR
            val,
            disp: 0x40,
            bcd: 0x02,
            txCached: 2,
            peakDur: prevDur,
            peakVal: 100,
            cur: 60,
          }),
        );
      }
    }
  }
  for (const [disp, bcd, txCached] of [
    [0x00, 0x00, 0],
    [0x40, 0x00, 0],
    [0x40, 0x02, 1],
  ] as const) {
    vectors.push(
      pvec(0, {
        mode: 0xd0, // peak=3->4, TX=1, scale=0
        val: 180,
        disp,
        bcd,
        txCached,
        peakDur: 2,
        peakVal: 220,
        cur: 50,
      }),
    );
  }

  // 3. tick_meter_decay (7)
  for (const [boot, sched, cur, target, decay] of [
    [0x00, 0x10, 20, 10, 1],
    [0x02, 0x00, 20, 10, 1],
    [0x02, 0x10, 10, 10, 1],
    [0x02, 0x10, 20, 10, 2],
    [0x02, 0x10, 20, 10, 1],
    [0x02, 0x10, 1, 0, 1],
    [0x02, 0x10, 5, 40, 1],
  ] as const) {
    vectors.push(
      pvec(1, {
        mode: 0x52,
        val: 20,
        boot,
        sched,
        disp: 0x40,
        bcd: 0x02,
        txCached: 2,
        peakDur: 1,
        peakVal: 150,
        target,
        cur,
        decay,
        fbSeed: 0xff,
      }),
    );
  }

  // 4. tick_meter_peak_hold (6)
  for (const [disp, sub, tmr, cur] of [
    [0x00, 1, 1, 20],
    [0x40, 1, 0, 20],
    [0x40, 5, 2, 20],
    [0x40, 1, 2, 20],
    [0x40, 1, 1, 20],
    [0x40, 1, 1, 0],
  ] as const) {
    vectors.push(
      pvec(2, {
        mode: 0x52,
        disp,
        bcd: 0x02,
        txCached: 2,
        peakDur: 2,
        peakVal: 200,
        peakSub: sub,
        peakTmr: tmr,
        cur,
        fbSeed: 0xff,
      }),
    );
  }

  // 5. meter_state_reset (op 3) and meter_peak_reset (op 4) (2)
  vectors.push(pvec(3, { peakVal: 120, peakSub: 12, peakTmr: 3, cur: 45 }));
  vectors.push(pvec(4, { peakVal: 120, peakSub: 12, peakTmr: 3, cur: 45 }));

  return vectors;
}

const HOST_DRIVER_C = `
#include "tx_meters.h"
#include <stdio.h>
#include <string.h>

static int run_main(const char *path) {
    FILE *f = fopen(path, "rb");
    uint8_t hdr[4];
    uint32_t count, i;
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[26], rec[16];
        struct main_meter_input in;
        struct main_meter_result out;
        int k;
        if (fread(v, 1, 26, f) != 26) return 2;
        in.op = v[0]; in.dial_motion_flags = v[1]; in.wait_display_flags = v[2];
        in.swr_display_flags = v[3]; in.radio_mode_flags = v[4]; in.wait_tuner_flags = v[5];
        in.atas_active_and_tx = v[6]; in.io_phdr = v[7]; in.tx_meter_select = v[8];
        in.align_meter_select = v[9]; in.panel_meter_value = v[10]; in.tx_rx_state_nz = v[11];
        in.rx_smeter_ret = v[12]; in.tx_meter_po_bar = v[13]; in.tx_meter_po_cat = v[14];
        in.tx_meter_alc = v[15]; in.alc_scaled_ret = v[16]; in.tx_meter_swr_bar = v[17];
        in.tx_meter_swr_cat = v[18]; in.comp_bar_ret = v[19]; in.comp_cat_ret = v[20];
        in.tx_meter_id = v[21]; in.id_scaled_ret = v[22]; in.vdd_decivolts = v[23];
        in.vdd_meter_scaled = v[24];
        main_meter_step(&in, &out);
        rec[0] = out.ret_r0l; rec[1] = out.ret_r1l; rec[2] = out.panel_meter_value;
        rec[3] = out.swr_display_flags; rec[4] = out.saved_regs_ok; rec[5] = out.call_count;
        for (k = 0; k < 10; ++k) rec[6 + k] = out.calls[k];
        if (fwrite(rec, 1, 16, stdout) != 16) return 2;
    }
    fclose(f);
    return 0;
}

static int run_panel(const char *path) {
    FILE *f = fopen(path, "rb");
    uint8_t hdr[4];
    uint32_t count, i;
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[16], rec[256];
        struct panel_meter_input in;
        struct panel_meter_result out;
        int k;
        if (fread(v, 1, 16, f) != 16) return 2;
        in.op = v[0]; in.op_meter_mode = v[1]; in.op_meter_value = v[2];
        in.panel_boot_flags = v[3]; in.scheduler_tick_flags = v[4]; in.display_state = v[5];
        in.meter_and_bcd_flags = v[6]; in.meter_tx_scale_cached = v[7];
        in.meter_peak_value = v[8]; in.meter_peak_subtimer = v[9];
        in.meter_peak_timer = v[10]; in.meter_peak_duration_cfg = v[11];
        in.meter_target_cols = v[12]; in.meter_current_cols = v[13];
        in.meter_decay_timer = v[14]; in.fb_seed_byte = v[15];
        panel_meter_step(&in, &out);
        rec[0] = out.render_bit_offset; rec[1] = out.display_state;
        rec[2] = out.meter_and_bcd_flags; rec[3] = out.meter_tx_scale_cached;
        rec[4] = out.meter_peak_value; rec[5] = out.meter_peak_subtimer;
        rec[6] = out.meter_peak_timer; rec[7] = out.meter_peak_duration_cfg;
        rec[8] = out.meter_target_cols; rec[9] = out.meter_current_cols;
        rec[10] = out.meter_decay_timer; rec[11] = out.badge_idx;
        rec[12] = out.saved_regs_ok; rec[13] = out.call_count;
        for (k = 0; k < 6; ++k) rec[14 + k] = out.calls[k];
        memcpy(rec + 20, out.fb_page2, 118);
        memcpy(rec + 138, out.fb_page3, 118);
        if (fwrite(rec, 1, 256, stdout) != 256) return 2;
    }
    fclose(f);
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    if (strcmp(argv[1], "main") == 0) return run_main(argv[2]);
    if (strcmp(argv[1], "panel") == 0) return run_panel(argv[2]);
    return 2;
}
`;

export function runHostOracle(
  board: "main" | "panel",
  vectors: readonly Uint8Array[],
  workdir: string,
): Buffer[] {
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/tx_meters.c")],
    driverSource: HOST_DRIVER_C,
  });
  const vecFile = join(workdir, `${board}_vectors.local`);
  writeFileSync(vecFile, packVectors(vectors));
  const recSize = board === "main" ? MAIN_RECORD_SIZE : PANEL_RECORD_SIZE;
  return runHostOracleExec(exe, [board, vecFile], vectors.length, recSize, { label: board });
}

function runH8(
  simBin: string,
  stockS: string,
  runnerS: string,
  linkerX: string,
  vectors: readonly Uint8Array[],
  workdir: string,
  marker: Buffer,
  recSize: number,
): Buffer[] {
  writeFileSync(join(workdir, "vectors.local"), packVectors(vectors));
  const elf = assembleAndLinkH8(workdir, binutils(), {
    fixtureDir: FIXTURE,
    stockAsm: stockS,
    runnerAsm: runnerS,
    linkerScript: linkerX,
    elfName: "diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length, marker, recSize);
}

export function compareMain(simBin: string, mainBin: string): number {
  const vectors = buildMainVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-main-meters-"));
  try {
    const image = readStockMain(mainBin);
    writeSlices(wd, image, MAIN_SLICES);
    const host = runHostOracle("main", vectors, wd);
    const stock = runH8(
      simBin,
      "main_stock.s",
      "main_runner.s",
      "main_stock.x",
      vectors,
      wd,
      MAIN_MARKER,
      MAIN_RECORD_SIZE,
    );
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `MAIN mismatch at vector ${idx} (op=${v[0]} tx_sel=0x${v[8].toString(16).padStart(2, "0")}):\n` +
      `  host : ${h.subarray(0, 6).toString("hex")} calls=[${Array.from(h.subarray(6, 6 + h[5])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 6).toString("hex")} calls=[${Array.from(s.subarray(6, 6 + s[5])).join(", ")}]`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function comparePanel(simBin: string, panelBin: string): number {
  const vectors = buildPanelVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-panel-meters-"));
  try {
    const image = readStockDecoded(panelBin, "PANEL");
    writeSlices(wd, image, PANEL_SLICES);
    writeFileSync(join(wd, "synth_scales.local"), synthScalesBlob());
    const host = runHostOracle("panel", vectors, wd);
    const stock = runH8(
      simBin,
      "panel_stock.s",
      "panel_runner.s",
      "panel_stock.x",
      vectors,
      wd,
      PANEL_MARKER,
      PANEL_RECORD_SIZE,
    );
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `PANEL mismatch at vector ${idx} (op=${v[0]} mode=0x${v[1].toString(16).padStart(2, "0")} val=${v[2]}):\n` +
      `  host hdr : ${h.subarray(0, 20).toString("hex")}\n` +
      `  stock hdr: ${s.subarray(0, 20).toString("hex")}\n` +
      `  p2 diff  : ${!h.subarray(20, 138).equals(s.subarray(20, 138))}  p3 diff: ${!h.subarray(138, 256).equals(s.subarray(138, 256))}`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, {
    prog: "tx-meters-sim",
    allowPanel: true,
    requireEither: true,
  });
  if (args.help) {
    console.log("usage: mise run test-tx-meters [--sim PATH] [--main PATH] [--panel PATH]");
    return;
  }
  const sim = resolveSim(args.sim);
  if (args.main) {
    const nm = compareMain(sim, args.main);
    console.log(
      `H8SX: tx_meters C vs stock MAIN 01-10: all ${nm} differential vectors matched bit-for-bit`,
    );
  }
  if (args.panel) {
    const np = comparePanel(sim, args.panel);
    console.log(
      `H8SX: tx_meters C vs stock PANEL 01-01: all ${np} differential vectors matched bit-for-bit`,
    );
  }
}

if (import.meta.main) {
  main();
}
