/** Differentially verify c/vfo_band_copy.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/vfo_band_copy");
export const MARKER = Buffer.from("VBCOPYDONE\n", "ascii");
export const INPUT_SIZE = 24;
export const RECORD_SIZE = 32;

export const SLICES: readonly StockSlice[] = [
  ["vfo_loaders.local", 0x003a52, 0x003ae0], // 142 B
  ["vfo_copy.local", 0x007100, 0x007258], // 344 B
  ["select_band.local", 0x00b004, 0x00b1e2], // 478 B
];

export const OP_LOAD_RX = 0;
export const OP_LOAD_OPP = 1;
export const OP_LOAD_A = 2;
export const OP_LOAD_B = 3;
export const OP_COPY_RAW_A_TO_B = 4;
export const OP_COPY_RAW_B_TO_A = 5;
export const OP_COPY_A_TO_B = 6;
export const OP_COPY_B_TO_A = 7;
export const OP_SELECT_BAND = 8;

interface VbcVecOptions {
  keyEvt?: number;
  synth?: number;
  tempTx?: number;
  qdial?: number;
  scan?: number;
  atas?: number;
  memMode?: number;
  split?: number;
  bandIdx?: number;
  targetBand?: number;
  cond?: number;
  stack?: readonly [number, number, number, number, number, number, number, number];
  seedA?: number;
  seedB?: number;
}

function vec(op: number, opts: VbcVecOptions = {}): Buffer {
  const stack = opts.stack ?? [0x00, 0x55, 0xaa, 0x24, 0x00, 0x55, 0xaa, 0x24];
  return Buffer.from([
    op,
    opts.keyEvt ?? 0,
    opts.synth ?? 0,
    opts.tempTx ?? 0,
    opts.qdial ?? 0,
    opts.scan ?? 0,
    opts.atas ?? 0,
    opts.memMode ?? 0,
    opts.split ?? 0,
    opts.bandIdx ?? 0x53,
    opts.targetBand ?? 0,
    opts.cond ?? 0x06,
    stack[0],
    stack[1],
    stack[2],
    stack[3],
    stack[4],
    stack[5],
    stack[6],
    stack[7],
    opts.seedA ?? 0x10,
    opts.seedB ?? 0x90,
    0,
    0,
  ]);
}

/** Build differential vectors across loaders, raw copies, A->B/B->A, and band select. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. vfo_load_{rx,opp,a,b} & vfo_copy_record_{a_to_b,b_to_a} (12)
  for (const op of [OP_LOAD_RX, OP_LOAD_OPP]) {
    for (const split of [0x00, 0x80]) {
      vectors.push(vec(op, { split, synth: split === 0 ? 0x08 : 0x00 }));
    }
  }
  for (const [op, sa, sb] of [
    [OP_LOAD_A, 0x11, 0x88],
    [OP_LOAD_A, 0x33, 0xaa],
    [OP_LOAD_B, 0x11, 0x88],
    [OP_LOAD_B, 0x33, 0xaa],
    [OP_COPY_RAW_A_TO_B, 0x12, 0x90],
    [OP_COPY_RAW_A_TO_B, 0x55, 0xcc],
    [OP_COPY_RAW_B_TO_A, 0x12, 0x90],
    [OP_COPY_RAW_B_TO_A, 0x55, 0xcc],
  ] as const) {
    vectors.push(vec(op, { seedA: sa, seedB: sb }));
  }

  // 2. vfo_copy_a_to_b & vfo_copy_b_to_a: all 5 guards + 4 plain/split refresh paths (18)
  for (const op of [OP_COPY_A_TO_B, OP_COPY_B_TO_A]) {
    vectors.push(vec(op, { qdial: 0x40 }));
    vectors.push(vec(op, { tempTx: 0x01 }));
    vectors.push(vec(op, { cond: 0x01 })); // band_step_ready blocked
    vectors.push(vec(op, { atas: 0x20 }));
    vectors.push(vec(op, { scan: 0x80 }));
    for (const split of [0x00, 0x80]) {
      for (const plainC of [0x00, 0x02]) {
        vectors.push(vec(op, { split, cond: plainC }));
      }
    }
  }

  // 3. vfo_select_band: all memory-mode exits x get_active_mem carry (16)
  for (const mm of [0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7e]) {
    for (const memC of [0x00, 0x04]) {
      vectors.push(
        vec(OP_SELECT_BAND, { memMode: mm, cond: memC, bandIdx: 0x53, targetBand: 7 }),
      );
    }
  }

  // 4. vfo_select_band: different-band switches for VFO-A and VFO-B across bands 0..12 (26)
  for (const synth of [0x00, 0x08]) {
    for (let target = 0; target < 13; target++) {
      const cur = (target + 1) % 13;
      const bidx = synth === 0 ? cur : cur << 4;
      vectors.push(vec(OP_SELECT_BAND, { synth, bandIdx: bidx, targetBand: target }));
    }
  }

  // 5. vfo_select_band: same-band stack cycling for all 13 bands x VFO-A/B x 4 slots (104)
  for (const synth of [0x00, 0x08]) {
    for (let band = 0; band < 13; band++) {
      for (let slotVal = 0; slotVal < 4; slotVal++) {
        const bidx = synth === 0 ? band : band << 4;
        const byteIdx = (band >> 2) + (synth === 0 ? 0 : 4);
        const shift = (band & 3) * 2;
        const stk: [number, number, number, number, number, number, number, number] = [
          0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa,
        ];
        stk[byteIdx] = (0xaa & ~(0x03 << shift)) | (slotVal << shift);
        vectors.push(vec(OP_SELECT_BAND, { synth, bandIdx: bidx, targetBand: band, stack: stk }));
      }
    }
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "vfo_band_copy.h"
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
        uint8_t v[24], rec[32];
        struct vbc_input in;
        struct vbc_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.key_event_flags = v[1];
        in.vfo_synth_flags = v[2];
        in.vfo_temp_and_tx_flags = v[3];
        in.quick_dial_rounding_flags = v[4];
        in.scan_status_flags = v[5];
        in.atas_active_and_tx_flags = v[6];
        in.vfo_memory_mode_flags = v[7];
        in.proc_eq_and_split_flags = v[8];
        in.vfo_band_indices = v[9];
        in.target_band = v[10];
        in.cond_flags = v[11];
        memcpy(in.band_stack, v + 12, 8);
        in.seed_a = v[20];
        in.seed_b = v[21];
        vfo_band_copy_step(&in, &out);
        memset(rec, 0, sizeof(rec));
        rec[0] = out.key_event_flags;
        rec[1] = out.vfo_synth_flags;
        rec[2] = out.vfo_memory_mode_flags;
        rec[3] = out.vfo_band_indices;
        memcpy(rec + 4, out.band_stack, 8);
        rec[12] = out.work_matches;
        rec[13] = out.copy_state;
        rec[14] = out.saved_regs_ok;
        rec[15] = out.call_count;
        for (k = 0; k < 16; ++k) rec[16 + k] = out.calls[k];
        if (fwrite(rec, 1, 32, stdout) != 32) return 2;
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const vecFile = join(workdir, "vectors.local");
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/vfo_band_copy.c")],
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
    elfName: "vfo_band_copy_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-vbc-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} synth=0x${v[2].toString(16).padStart(2, "0")} band=0x${v[10].toString(16).padStart(2, "0")}):\n` +
      `  host : ${h.subarray(0, 16).toString("hex")} calls=[${Array.from(h.subarray(16, 16 + h[15])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 16).toString("hex")} calls=[${Array.from(s.subarray(16, 16 + s[15])).join(", ")}]`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "vfo-band-copy-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-vfo-band-copy [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: vfo_band_copy C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
