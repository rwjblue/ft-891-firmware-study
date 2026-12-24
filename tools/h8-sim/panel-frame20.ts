/** Differentially verify c/panel_frame20.c against stock MAIN 01-10 & PANEL 01-01. */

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

export const FIXTURE = join(ROOT, "tests/h8/panel_frame20");
export const MAIN_MARKER = Buffer.from("PF20MDONE!\n", "ascii");
export const PANEL_MARKER = Buffer.from("PF20PDONE!\n", "ascii");
export const MAIN_INPUT_SIZE = 16;
export const MAIN_RECORD_SIZE = 16;
export const PANEL_INPUT_SIZE = 16;
export const PANEL_RECORD_SIZE = 28;

export const MAIN_SLICES: readonly StockSlice[] = [
  ["main_panel_tx.local", 0x02226c, 0x022302], // 150 B
  ["main_memcmp.local", 0x02a806, 0x02a844], // 62 B
];

export const PANEL_SLICES: readonly StockSlice[] = [
  ["panel_draw_op.local", 0x002496, 0x0024e4], // 78 B
  ["panel_memcpy.local", 0x007e3a, 0x007e46], // 12 B
  ["panel_rx_dispatch.local", 0x008e30, 0x0092b4], // 1,156 B
];

export const EXPECTED_PANEL_CMD_TABLE: ReadonlyArray<readonly [number, number]> = [
  [0x20, 182],
  [0x21, 366],
  [0x40, 384],
  [0x42, 378],
  [0x70, 379],
  [0x71, 100],
  [0x72, 240],
  [0x74, 1],
  [0x31, 1],
  [0x76, 1],
  [0x43, 291],
];

/** Build MAIN 0x20 TX differential vectors (96). */
export function buildMainVectors(): Buffer[] {
  const vecs: Buffer[] = [];
  // 1. Pace timer x force bit x trigger bit x identical vs changed (16)
  for (const pace of [0, 3]) {
    for (const pforce of [0x00, 0x80]) {
      for (const trig of [0x00, 0x01]) {
        for (const same of [0, 1]) {
          vecs.push(
            Buffer.from([
              pace,
              pforce,
              trig,
              0x05,
              0x30,
              same,
              0,
              0x11,
              0xa1,
              0xb2,
              0xc3,
              0xd4,
              0,
              0,
              0,
              0,
            ]),
          );
        }
      }
    }
  }
  // 2. Single-byte change across key payload offsets (80)
  const auxProfiles: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0x00, 0x00, 0x00, 0x00, 0x00],
    [0x10, 0x01, 0x7f, 0x05, 0x28],
    [0x5a, 0x02, 0xff, 0x13, 0x88],
    [0xff, 0x03, 0x80, 0x0c, 0x34],
    [0x21, 0x04, 0x42, 0x0e, 0x01],
    [0x77, 0x05, 0xc0, 0x09, 0x99],
    [0xaa, 0x01, 0x00, 0x10, 0x20],
    [0xc3, 0x02, 0x15, 0x12, 0x00],
  ];
  for (const off of [0, 1, 19, 40, 100, 167, 168, 169, 180, 181]) {
    for (const [seed, a168, a169, a180, a181] of auxProfiles) {
      vecs.push(
        Buffer.from([0, 0, 0, 0x00, 0x20, 0, off, seed, a168, a169, a180, a181, 0, 0, 0, 0]),
      );
    }
  }
  return vecs;
}

function packPanelVec(
  ringEmpty: number,
  splashHold: number,
  startupTimer: number,
  ringStartOff: number,
  payload19: number,
  seed: number,
  aux168: number,
  aux169: number,
  aux180: number,
  aux181: number,
): Buffer {
  const buf = Buffer.alloc(PANEL_INPUT_SIZE, 0);
  buf[0] = ringEmpty;
  buf[1] = splashHold;
  buf.writeUInt16BE(startupTimer, 2);
  buf.writeUInt16BE(ringStartOff, 4);
  buf[6] = payload19;
  buf[7] = seed;
  buf[8] = aux168;
  buf[9] = aux169;
  buf[10] = aux180;
  buf[11] = aux181;
  return buf;
}

/** Build PANEL 0x20 RX ring-wrap & draw_operating_screen differential vectors (48). */
export function buildPanelVectors(): Buffer[] {
  const vecs: Buffer[] = [];
  // 1. Empty ring, splash hold, startup timer nonzero (6)
  for (const off of [0, 217]) {
    vecs.push(packPanelVec(1, 0, 0, off, 0, 0x10, 1, 2, 3, 4));
    vecs.push(packPanelVec(0, 1, 0, off, 0, 0x20, 5, 6, 7, 8));
    vecs.push(packPanelVec(0, 0, 10, off, 0, 0x30, 9, 10, 11, 12));
  }
  // 2. Full 0x20 RX + draw across ring wrap offsets x payload[19] bit 0 x aux payloads (42)
  const auxProfiles: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [0x00, 0x00, 0x00, 0x00, 0x00],
    [0x33, 0x02, 0x99, 0x0d, 0x80],
    [0xa5, 0x04, 0xfe, 0x0e, 0x22],
  ];
  for (const off of [0, 1, 100, 215, 217, 398, 399]) {
    for (const p19 of [0x00, 0x01]) {
      for (const [seed, a168, a169, a180, a181] of auxProfiles) {
        vecs.push(packPanelVec(0, 0, 0, off, p19, seed, a168, a169, a180, a181));
      }
    }
  }
  return vecs;
}

export function verifyPanelCmdTables(panelImage: Buffer): void {
  const actual: Array<[number, number]> = [];
  for (let i = 0; i < 11; i++) {
    const id = panelImage[0x008b7a + i];
    const len = panelImage.readUInt16BE(0x008b86 + i * 2);
    actual.push([id, len]);
  }
  const matches =
    actual.length === EXPECTED_PANEL_CMD_TABLE.length &&
    actual.every(
      ([id, len], i) =>
        id === EXPECTED_PANEL_CMD_TABLE[i][0] && len === EXPECTED_PANEL_CMD_TABLE[i][1],
    );
  if (!matches) {
    throw new Error(
      `PANEL rx_cmd table mismatch:\n  expected: ${JSON.stringify(EXPECTED_PANEL_CMD_TABLE)}\n  actual  : ${JSON.stringify(actual)}`,
    );
  }
}

const HOST_DRIVER_C = `
#include "panel_frame20.h"
#include <stdio.h>
#include <string.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    int is_panel;
    if (argc != 3) return 2;
    is_panel = (strcmp(argv[1], "panel") == 0);
    f = fopen(argv[2], "rb");
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        if (!is_panel) {
            uint8_t v[16], rec[16];
            struct pf20_main_input in;
            struct pf20_main_result out;
            if (fread(v, 1, 16, f) != 16) return 2;
            in.pace_timer = v[0];
            in.pace_force_flags = v[1];
            in.trigger_flags = v[2];
            in.tx_flags = v[3];
            in.sci5_scr = v[4];
            in.same_as_prev = v[5];
            in.diff_offset = v[6];
            in.seed = v[7];
            in.aux168 = v[8];
            in.aux169 = v[9];
            in.aux180 = v[10];
            in.aux181 = v[11];
            pf20_main_step(&in, &out);
            memset(rec, 0, sizeof(rec));
            rec[0] = out.tx_started;
            rec[1] = out.checksum;
            wr16(rec + 2, out.tx_len);
            rec[4] = out.tx_retries;
            rec[5] = out.trigger_flags;
            rec[6] = out.tx_flags;
            rec[7] = out.sci5_scr;
            rec[8] = out.shadow_aux168;
            rec[9] = out.shadow_aux169;
            rec[10] = out.shadow_aux180;
            rec[11] = out.shadow_aux181;
            rec[12] = out.saved_regs_ok;
            rec[13] = out.stage_called;
            if (fwrite(rec, 1, 16, stdout) != 16) return 2;
        } else {
            uint8_t v[16], rec[28];
            struct pf20_panel_input in;
            struct pf20_panel_result out;
            int k;
            if (fread(v, 1, 16, f) != 16) return 2;
            in.ring_empty = v[0];
            in.splash_hold = v[1];
            in.startup_timer = rd16(v + 2);
            in.ring_start_off = rd16(v + 4);
            in.payload19 = v[6];
            in.seed = v[7];
            in.aux168 = v[8];
            in.aux169 = v[9];
            in.aux180 = v[10];
            in.aux181 = v[11];
            pf20_panel_step(&in, &out);
            memset(rec, 0, sizeof(rec));
            wr16(rec + 0, out.next_ring_off);
            rec[2] = out.screen_id;
            rec[3] = out.status_flags;
            rec[4] = out.payload_ok;
            rec[5] = out.rx_aux168;
            rec[6] = out.rx_aux169;
            rec[7] = out.rx_aux180;
            rec[8] = out.rx_aux181;
            rec[9] = out.saved_regs_ok;
            rec[10] = out.call_count;
            for (k = 0; k < 16; ++k) rec[12 + k] = out.calls[k];
            if (fwrite(rec, 1, 28, stdout) != 28) return 2;
        }
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(
  board: "main" | "panel",
  vectors: readonly Uint8Array[],
  workdir: string,
): Buffer[] {
  const vecFile = join(workdir, `${board}_vectors.local`);
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/panel_frame20.c")],
    driverSource: HOST_DRIVER_C,
  });
  const recSize = board === "main" ? MAIN_RECORD_SIZE : PANEL_RECORD_SIZE;
  return runHostOracleExec(exe, [board, vecFile], vectors.length, recSize);
}

function runSim(
  simBin: string,
  board: "main" | "panel",
  image: Buffer,
  slices: readonly StockSlice[],
  vectors: readonly Uint8Array[],
  workdir: string,
): Buffer[] {
  writeSlices(workdir, image, slices);
  writeFileSync(join(workdir, `${board}_vectors.local`), packVectors(vectors));
  const elf = assembleAndLinkH8(workdir, binutils(), {
    fixtureDir: FIXTURE,
    stockAsm: `${board}_stock.s`,
    runnerAsm: `${board}_runner.s`,
    linkerScript: `${board}_stock.x`,
    stockObjName: `${board}_stock.o`,
    runnerObjName: `${board}_runner.o`,
    elfName: `pf20_${board}.elf`,
  });
  const res = runH8Elf(simBin, elf);
  const marker = board === "main" ? MAIN_MARKER : PANEL_MARKER;
  const recSize = board === "main" ? MAIN_RECORD_SIZE : PANEL_RECORD_SIZE;
  return parseRecords(res.returncode, res.stdout, vectors.length, marker, recSize);
}

export function compare(simBin: string, mainBin: string, panelBin: string): [number, number] {
  const mainImg = readStockMain(mainBin);
  const panelImg = readStockDecoded(panelBin, "PANEL");
  verifyPanelCmdTables(panelImg);
  const mVecs = buildMainVectors();
  const pVecs = buildPanelVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-pf20-"));
  try {
    const mHost = runHostOracle("main", mVecs, wd);
    const mStock = runSim(simBin, "main", mainImg, MAIN_SLICES, mVecs, wd);
    const pHost = runHostOracle("panel", pVecs, wd);
    const pStock = runSim(simBin, "panel", panelImg, PANEL_SLICES, pVecs, wd);
    assertRecordsMatch(mVecs, mHost, mStock, (idx, v, h, s) =>
      `MAIN mismatch at vector ${idx} (vec=${Buffer.from(v).toString("hex")}):\n` +
      `  host : ${h.toString("hex")}\n  stock: ${s.toString("hex")}`,
    );
    assertRecordsMatch(pVecs, pHost, pStock, (idx, v, h, s) =>
      `PANEL mismatch at vector ${idx} (vec=${Buffer.from(v).toString("hex")}):\n` +
      `  host : ${h.subarray(0, 12).toString("hex")} calls=[${Array.from(h.subarray(12, 12 + h[10])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 12).toString("hex")} calls=[${Array.from(s.subarray(12, 12 + s[10])).join(", ")}]`,
    );
    return [mVecs.length, pVecs.length];
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, {
    prog: "panel-frame20-sim",
    requireMain: true,
    requirePanel: true,
  });
  if (args.help) {
    console.log("usage: mise run test-panel-frame20 [--sim PATH] --main PATH --panel PATH");
    return;
  }
  const [nm, np] = compare(resolveSim(args.sim), args.main!, args.panel!);
  console.log(
    `H8SX: panel_frame20 C vs stock MAIN 01-10 (${nm} vectors) + PANEL 01-01 (${np} vectors): ` +
      `all ${nm + np} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
