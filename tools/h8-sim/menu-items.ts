/** Differentially verify c/menu_items.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/menu_items");
export const MARKER = Buffer.from("MENUITDONE\n", "ascii");
export const INPUT_SIZE = 24;
export const RECORD_SIZE = 28;

export const SLICES: readonly StockSlice[] = [
  ["mode_pred.local", 0x003e1a, 0x003e62], // 72 B
  ["tx_pwr_cfg.local", 0x00c926, 0x00c9c0], // 154 B
  ["menus.local", 0x00fdcc, 0x0129fe], // 11,314 B
  ["cw_iambic.local", 0x02107a, 0x02108c], // 18 B
  ["inline_switch.local", 0x02a6aa, 0x02a6c8], // 30 B
  ["tx_pwr_eff.local", 0x02bba8, 0x02bc04], // 92 B
  ["tx_pwr_cap.local", 0x02bd4c, 0x02bd72], // 38 B
];

export const OP_SCROLL = 0;
export const OP_INC = 1;
export const OP_DEC = 2;
export const OP_IS_DEFAULT = 3;
export const OP_RESET_DEFAULT = 4;
export const OP_CAT_PWR_LIMIT = 5;
export const OP_PWR_GET_EFFECTIVE = 6;
export const OP_PWR_CAP_10W = 7;

export const IDX_KEYER_TYPE = 0x0c;
export const IDX_SSB_BFO = 0x62;
export const PWR_INDICES = [0x84, 0x85, 0x86, 0x87, 0x88, 0x89] as const;

interface MenuVecOptions {
  idx?: number;
  row?: number;
  stepFlags?: number;
  jumper?: number;
  radioMode?: number;
  synth?: number;
  cwForce?: number;
  cwIambic?: number;
  atas?: number;
  waitTuner?: number;
  bandGrp?: number;
  txMode?: number;
  bfo?: number;
  keyer?: number;
  pwrs?: readonly [number, number, number, number, number, number];
  argPwr?: number;
}

function vec(op: number, opts: MenuVecOptions = {}): Buffer {
  const pwrs = opts.pwrs ?? [50, 20, 50, 50, 20, 50];
  return Buffer.from([
    op,
    opts.idx ?? 0,
    opts.row ?? 0,
    opts.stepFlags ?? 0,
    opts.jumper ?? 0x18,
    opts.radioMode ?? 0,
    opts.synth ?? 0,
    opts.cwForce ?? 0,
    opts.cwIambic ?? 0x06,
    opts.atas ?? 0,
    opts.waitTuner ?? 0,
    opts.bandGrp ?? 0,
    opts.txMode ?? 0,
    opts.bfo ?? 0xa2,
    opts.keyer ?? 0xb0,
    pwrs[0],
    pwrs[1],
    pwrs[2],
    pwrs[3],
    pwrs[4],
    pwrs[5],
    opts.argPwr ?? 0,
    0,
    0,
  ]);
}

/** Build differential vectors across menu_scroll, 04-01, 11-07, 16-01..06, and TX power. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. menu_scroll_item: boundaries & cursor clamping for both directions (32)
  for (const step of [0x00, 0x04]) {
    for (const idx of [0, 1, 79, 158]) {
      for (const row of [0, 1, 2, 3]) {
        vectors.push(vec(OP_SCROLL, { idx, row, stepFlags: step }));
      }
    }
  }

  // 2. 04-01 KEYER TYPE (0x0c): all 8 raw 3-bit values x 4 ops (32)
  for (const op of [OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT]) {
    for (let val = 0; val < 8; val++) {
      vectors.push(vec(op, { idx: IDX_KEYER_TYPE, keyer: 0x85 | (val << 4), cwIambic: 0xff }));
    }
  }

  // 3. 11-07 SSB BFO (0x62): all 4 raw 2-bit values x 4 ops (16)
  for (const op of [OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT]) {
    for (let val = 0; val < 4; val++) {
      vectors.push(vec(op, { idx: IDX_SSB_BFO, bfo: 0xac | val }));
    }
  }

  // 4. 16-01..16-06 TX PWR (0x84..0x89): 6*4*9*4 = 864
  PWR_INDICES.forEach((mIdx, slot) => {
    for (const jumper of [0x00, 0x08, 0x10, 0x18]) {
      for (const val of [0, 5, 10, 20, 25, 40, 50, 99, 100]) {
        const pwrs: [number, number, number, number, number, number] = [33, 33, 33, 33, 33, 33];
        pwrs[slot] = val;
        for (const op of [OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT]) {
          vectors.push(vec(op, { idx: mIdx, jumper, pwrs, cwForce: 0x10 }));
        }
      }
    }
  });

  // 5. cat_tx_power_limit_apply: band_grp (0..5) x tx_mode (0..7) x jumper (4) = 192
  for (let bg = 0; bg < 6; bg++) {
    for (let mode = 0; mode < 8; mode++) {
      for (const jumper of [0x00, 0x08, 0x10, 0x18]) {
        vectors.push(vec(OP_CAT_PWR_LIMIT, { bandGrp: bg, txMode: mode, jumper }));
      }
    }
  }

  // 6. tx_power_get_effective: alignment flag (0/1) x band_grp (0,3,4,5) x tx_mode (0..7) = 64
  for (const align of [0x00, 0x80]) {
    for (const bg of [0, 3, 4, 5]) {
      for (let mode = 0; mode < 8; mode++) {
        vectors.push(
          vec(OP_PWR_GET_EFFECTIVE, {
            radioMode: align,
            bandGrp: bg,
            txMode: mode,
            pwrs: [11, 22, 33, 44, 55, 66],
          }),
        );
      }
    }
  }

  // 7. tx_power_cap_10w_for_tuner: atas x wait_tuner x powers around 10 W boundary (24)
  for (const atas of [0x00, 0x20]) {
    for (const wt of [0x00, 0x80]) {
      for (const pwr of [0, 5, 9, 10, 11, 100]) {
        vectors.push(vec(OP_PWR_CAP_10W, { atas, waitTuner: wt, argPwr: pwr }));
      }
    }
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "menu_items.h"
#include <stdio.h>
#include <string.h>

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
        uint8_t v[24], rec[28];
        struct menu_items_input in;
        struct menu_items_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.menu_selected_index = v[1];
        in.menu_cursor_row = v[2];
        in.band_step_flags = v[3];
        in.jumper_config_lo = v[4];
        in.radio_mode_flags = v[5];
        in.vfo_synth_flags = v[6];
        in.cw_force_request_flags = v[7];
        in.cw_iambic_flags = v[8];
        in.atas_active_and_tx_flags = v[9];
        in.wait_tuner_flags = v[10];
        in.synth_tx_pwr_band_group = v[11];
        in.effective_tx_mode = v[12];
        in.menu_bfo_polarity_flags = v[13];
        in.menu_cw_keyer_type = v[14];
        memcpy(in.tx_pwr_menus, v + 15, 6);
        in.arg_pwr = v[21];
        menu_items_step(&in, &out);
        memset(rec, 0, sizeof(rec));
        rec[0] = out.ret_val;
        rec[1] = out.min_pwr;
        rec[2] = out.max_pwr;
        rec[3] = out.menu_selected_index;
        rec[4] = out.menu_cursor_row;
        rec[5] = out.radio_mode_flags;
        rec[6] = out.vfo_synth_flags;
        rec[7] = out.cw_force_request_flags;
        rec[8] = out.cw_iambic_flags;
        rec[9] = out.menu_bfo_polarity_flags;
        rec[10] = out.menu_cw_keyer_type;
        memcpy(rec + 11, out.tx_pwr_menus, 6);
        rec[17] = out.saved_regs_ok;
        rec[18] = out.call_count;
        rec[19] = 0;
        for (k = 0; k < 6; ++k) rec[20 + k] = out.calls[k];
        if (fwrite(rec, 1, 28, stdout) != 28) return 2;
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const vecFile = join(workdir, "vectors.local");
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/menu_items.c")],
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
    elfName: "menu_items_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-menu-items-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} idx=0x${v[1].toString(16).padStart(2, "0")} jumper=0x${v[4].toString(16).padStart(2, "0")}):\n` +
      `  host : ${h.subarray(0, 20).toString("hex")} calls=[${Array.from(h.subarray(20, 20 + h[18])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 20).toString("hex")} calls=[${Array.from(s.subarray(20, 20 + s[18])).join(", ")}]`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "menu-items-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-menu-items [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: menu_items C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
