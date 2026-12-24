/** Differentially verify c/vfo_swap.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/vfo_swap");
export const MARKER = Buffer.from("VFOSWPDONE\n", "ascii");
export const INPUT_SIZE = 24;
export const RECORD_SIZE = 36;

export const SLICES: readonly StockSlice[] = [
  ["vfo_flush_mf.local", 0x002992, 0x002a42], // 176 B
  ["vfo_save_and_flush.local", 0x002b72, 0x002d1c], // 426 B
  ["vfo_calc_band.local", 0x002e40, 0x002ee0], // 160 B
  ["vfo_swap_raw.local", 0x003ae0, 0x003b00], // 32 B
  ["vfo_swap_ab.local", 0x007046, 0x0070fa], // 180 B
];

export const OP_CALC_BAND = 0;
export const OP_SWAP_RAW = 1;
export const OP_SAVE_ACTIVE = 2;
export const OP_FLUSH = 3;
export const OP_SWAP_AB = 4;

interface VfoSwapVecOptions {
  dial?: number;
  synth?: number;
  tempTx?: number;
  qdial?: number;
  cwEdit?: number;
  scan?: number;
  listScr?: number;
  atas?: number;
  memMode?: number;
  homeMt?: number;
  split?: number;
  bandIdx?: number;
  fieldOff?: number;
  dataByte?: number;
  cond?: number;
  homeAddr?: number;
  memAddr?: number;
  seedA?: number;
  seedB?: number;
}

function vec(op: number, opts: VfoSwapVecOptions = {}): Buffer {
  const buf = Buffer.alloc(INPUT_SIZE, 0);
  buf[0] = op;
  buf[1] = opts.dial ?? 0;
  buf[2] = opts.synth ?? 0;
  buf[3] = opts.tempTx ?? 0;
  buf[4] = opts.qdial ?? 0;
  buf[5] = opts.cwEdit ?? 0;
  buf[6] = opts.scan ?? 0;
  buf[7] = opts.listScr ?? 0;
  buf[8] = opts.atas ?? 0;
  buf[9] = opts.memMode ?? 0;
  buf[10] = opts.homeMt ?? 0;
  buf[11] = opts.split ?? 0;
  buf[12] = opts.bandIdx ?? 0x53;
  buf[13] = opts.fieldOff ?? 0x11;
  buf[14] = opts.dataByte ?? 0x42;
  buf[15] = opts.cond ?? 0x01;
  buf.writeUInt16BE(opts.homeAddr ?? 0x2300, 16);
  buf.writeUInt16BE(opts.memAddr ?? 0x2800, 18);
  buf[20] = opts.seedA ?? 0x10;
  buf[21] = opts.seedB ?? 0x90;
  buf[22] = 0;
  buf[23] = 0;
  return buf;
}

/** Build differential vectors across all 8 VFO swap & FRAM persistence routines. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. vfo_calc_band_fram_addr: all 16 nibble values for both VFO-A and VFO-B (32)
  for (const synth of [0x00, 0x08]) {
    for (let band = 0; band < 16; band++) {
      const bidx = synth === 0 ? band : band << 4;
      vectors.push(vec(OP_CALC_BAND, { synth, bandIdx: bidx }));
    }
  }

  // 2. vfo_swap_records_raw: multiple distinct seed pairs verifying all 90 B swap (4)
  for (const [sa, sb] of [
    [0x00, 0x80],
    [0x11, 0xaa],
    [0x55, 0xcc],
    [0xfe, 0x01],
  ] as const) {
    vectors.push(vec(OP_SWAP_RAW, { seedA: sa, seedB: sb }));
  }

  // 3. vfo_save_active_to_fram (80)
  const memModes = [0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7e];
  for (const synth of [0x00, 0x08]) {
    for (const homeMt of [0x00, 0x20, 0x80, 0xc0]) {
      for (const mm of memModes) {
        for (const cond of [0x00, 0x01]) {
          if (synth === 0x08 && mm !== 0x00 && mm !== 0x08) continue;
          vectors.push(
            vec(OP_SAVE_ACTIVE, {
              synth,
              homeMt,
              memMode: mm,
              cond,
              bandIdx: 0x74,
              fieldOff: 0x2b,
              dataByte: 0x9e,
            }),
          );
        }
      }
    }
  }

  // 4. vfo_flush_to_fram (216)
  for (const synth of [0x00, 0x08]) {
    for (const split of [0x00, 0x80]) {
      for (const dial of [0x00, 0x40, 0x80, 0x10, 0x20, 0xf0]) {
        for (const homeMt of [0x00, 0x20]) {
          for (const mm of [0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]) {
            if (homeMt === 0x20 && mm !== 0x00 && mm !== 0x08) continue;
            vectors.push(vec(OP_FLUSH, { synth, split, dial, homeMt, memMode: mm }));
          }
        }
      }
    }
  }

  // 5. vfo_swap_a_b (31)
  vectors.push(vec(OP_SWAP_AB, { cond: 0x02 })); // band_step_ready blocked (Z=0)
  vectors.push(vec(OP_SWAP_AB, { atas: 0x20 }));
  vectors.push(vec(OP_SWAP_AB, { cwEdit: 0x80 }));
  vectors.push(vec(OP_SWAP_AB, { listScr: 0x80 }));
  vectors.push(vec(OP_SWAP_AB, { qdial: 0x40 }));
  vectors.push(vec(OP_SWAP_AB, { tempTx: 0x01 }));
  vectors.push(vec(OP_SWAP_AB, { scan: 0x80 })); // scan_stop early exit
  for (const split of [0x00, 0x80]) {
    for (const dial of [0x00, 0x10, 0x20, 0x40, 0x80, 0xf0]) {
      for (const mm of [0x00, 0x08]) {
        vectors.push(vec(OP_SWAP_AB, { split, dial, memMode: mm }));
      }
    }
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "vfo_swap.h"
#include <stdio.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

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
        uint8_t v[24], rec[36];
        struct vfo_swap_input in;
        struct vfo_swap_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.dial_motion_flags = v[1];
        in.vfo_synth_flags = v[2];
        in.vfo_temp_and_tx_flags = v[3];
        in.quick_dial_rounding_flags = v[4];
        in.cw_edit_and_list_flags = v[5];
        in.scan_status_flags = v[6];
        in.panel_list_screen_flags = v[7];
        in.atas_active_and_tx_flags = v[8];
        in.vfo_memory_mode_flags = v[9];
        in.vfo_home_and_mt_flags = v[10];
        in.proc_eq_and_split_flags = v[11];
        in.vfo_band_indices = v[12];
        in.field_offset = v[13];
        in.data_byte = v[14];
        in.cond_flags = v[15];
        in.home_fram_addr = rd16(v + 16);
        in.mem_fram_addr = rd16(v + 18);
        in.vfo_a_seed = v[20];
        in.vfo_b_seed = v[21];
        vfo_swap_step(&in, &out);
        wr16(rec + 0, out.ret_r4);
        wr16(rec + 2, out.fram_write_addr);
        rec[4] = out.fram_write_byte;
        rec[5] = out.dial_motion_flags;
        rec[6] = out.vfo_synth_flags;
        rec[7] = out.vfo_home_and_mt_flags;
        rec[8] = out.records_swapped;
        rec[9] = out.saved_regs_ok;
        rec[10] = out.call_count;
        rec[11] = 0;
        for (k = 0; k < 24; ++k) rec[12 + k] = out.calls[k];
        if (fwrite(rec, 1, 36, stdout) != 36) return 2;
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const vecFile = join(workdir, "vectors.local");
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/vfo_swap.c")],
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
    elfName: "vfo_swap_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-vfo-swap-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} synth=0x${v[2].toString(16).padStart(2, "0")} dial=0x${v[1].toString(16).padStart(2, "0")}):\n` +
      `  host : ${h.subarray(0, 12).toString("hex")} calls=[${Array.from(h.subarray(12, 12 + h[10])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 12).toString("hex")} calls=[${Array.from(s.subarray(12, 12 + s[10])).join(", ")}]`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "vfo-swap-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-vfo-swap [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: vfo_swap C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
