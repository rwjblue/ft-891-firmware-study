/** Differentially verify c/fram_io.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/fram_io");
export const MARKER = Buffer.from("FRAM-DONE!\n", "ascii");
export const INPUT_SIZE = 24;
export const RECORD_SIZE = 140;
export const MAX_EVENTS = 28;

export const SLICE_START = 0x003762;
export const SLICE_END = 0x003988; // 550 bytes: fram_read_byte .. fram_spi_read_byte
const SLICES: readonly StockSlice[] = [["fram_io.local", SLICE_START, SLICE_END]];

export const OP_READ_BYTE = 0;
export const OP_READ_BLOCK = 1;
export const OP_WRITE_BYTE = 2;
export const OP_WRITE_BLOCK = 3;
export const OP_SPI_WRITE_BYTE = 4;
export const OP_SPI_READ_BYTE = 5;

function vec(
  op: number,
  count: number,
  addr: number,
  ierInit: number,
  pfdrInit: number,
  r0hInit: number,
  data: readonly number[] | Uint8Array,
): Buffer {
  const buf = Buffer.alloc(INPUT_SIZE, 0);
  buf[0] = op;
  buf[1] = count;
  buf.writeUInt16BE(addr, 2);
  buf[4] = ierInit;
  buf[5] = pfdrInit;
  buf[6] = r0hInit;
  buf[7] = 0;
  for (let i = 0; i < Math.min(16, data.length); i++) {
    buf[8 + i] = data[i];
  }
  return buf;
}

/** Build 768 differential vectors covering all 6 FRAM SPI driver routines. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. Exhaustive 256 byte values through fram_spi_write_byte (256)
  for (let b = 0; b < 256; b++) {
    vectors.push(vec(OP_SPI_WRITE_BYTE, 1, 0x0000, 0x04, 0xf9, 0x77, [b]));
  }

  // 2. Exhaustive 256 byte values through fram_spi_read_byte (256)
  for (let b = 0; b < 256; b++) {
    vectors.push(vec(OP_SPI_READ_BYTE, 1, 0x0000, 0x04, 0xf9, 0x77, [b]));
  }

  // 3. fram_read_byte: addresses x IER x PFDR x byte patterns (64)
  const addrsSingle = [0x0000, 0x00ff, 0x0100, 0x5800, 0x5804, 0x7fff, 0xfffe, 0xffff];
  for (const addr of addrsSingle) {
    for (const ier of [0x00, 0xff]) {
      for (const pfdr of [0x09, 0xf9]) {
        for (const val of [0x00, 0xa5]) {
          vectors.push(vec(OP_READ_BYTE, 1, addr, ier, pfdr, 0x33, [val]));
        }
      }
    }
  }

  // 4. fram_write_byte: addresses x IER x PFDR x byte patterns (64)
  for (const addr of addrsSingle) {
    for (const ier of [0x00, 0xff]) {
      for (const pfdr of [0x09, 0xf9]) {
        for (const val of [0x55, 0xff]) {
          vectors.push(vec(OP_WRITE_BYTE, 1, addr, ier, pfdr, 0xcc, [val]));
        }
      }
    }
  }

  // 5. fram_read_block: lengths 1..16 x 4 (addr, ier, pfdr) profiles (64)
  const blockProfiles: ReadonlyArray<readonly [number, number, number]> = [
    [0x0000, 0x04, 0x09],
    [0x5800, 0x00, 0xf9],
    [0xfff8, 0xfb, 0xa9],
    [0xffff, 0xff, 0x59],
  ];
  for (let length = 1; length <= 16; length++) {
    for (const [addr, ier, pfdr] of blockProfiles) {
      const data = Array.from({ length: 16 }, (_, i) => (0x10 * i + length) & 0xff);
      vectors.push(vec(OP_READ_BLOCK, length, addr, ier, pfdr, 0x12, data));
    }
  }

  // 6. fram_write_block: lengths 1..16 x 4 (addr, ier, pfdr) profiles (64)
  for (let length = 1; length <= 16; length++) {
    for (const [addr, ier, pfdr] of blockProfiles) {
      const data = Array.from({ length: 16 }, (_, i) => (0xf0 - 0x0d * i + length) & 0xff);
      vectors.push(vec(OP_WRITE_BLOCK, length, addr, ier, pfdr, 0x34, data));
    }
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "fram_io.h"
#include <stdio.h>
#include <stdlib.h>

static uint16_t rd16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}
static void wr16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)(v & 0xFFu);
}

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    if (argc != 2) return 2;
    f = fopen(argv[1], "rb");
    if (!f) return 2;
    if (fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[24], rec[140];
        struct fram_io_input in;
        struct fram_io_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.count = v[1];
        in.addr = rd16(v + 2);
        in.ier_init = v[4];
        in.pfdr_init = v[5];
        in.r0h_init = v[6];
        for (k = 0; k < 16; ++k) in.data[k] = v[8 + k];
        fram_io_step(&in, &out);
        rec[0] = out.ret_r0l;
        rec[1] = out.final_ier;
        rec[2] = out.final_pfdr;
        rec[3] = out.wdog_count;
        wr16(rec + 4, out.final_r1);
        wr16(rec + 6, out.final_r2);
        wr16(rec + 8, out.er3_delta);
        rec[10] = out.saved_regs_ok;
        rec[11] = out.event_count;
        for (k = 0; k < 16; ++k) rec[12 + k] = out.dst_buf[k];
        for (k = 0; k < 28; ++k) {
            rec[28 + 4 * k + 0] = out.events[k].kind;
            rec[28 + 4 * k + 1] = out.events[k].byte_val;
            rec[28 + 4 * k + 2] = out.events[k].pfdr;
            rec[28 + 4 * k + 3] = out.events[k].ier;
        }
        if (fwrite(rec, 1, 140, stdout) != 140) return 2;
    }
    fclose(f);
    return 0;
}
`;

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const vecFile = join(workdir, "vectors.local");
  writeFileSync(vecFile, packVectors(vectors));
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/fram_io.c")],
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
    elfName: "fram_io_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-fram-io-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} count=${v[1]} addr=0x${v[2].toString(16).padStart(2, "0")}${v[3].toString(16).padStart(2, "0")}):\n` +
      `  host : ${h.subarray(0, 28).toString("hex")} ev=${h.subarray(28, 28 + 4 * h[11]).toString("hex")}\n` +
      `  stock: ${s.subarray(0, 28).toString("hex")} ev=${s.subarray(28, 28 + 4 * s[11]).toString("hex")}`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "fram-io-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-fram-io [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: fram_io C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
