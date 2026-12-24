/** Differentially verify c/key_softkey.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/key_softkey");
export const MARKER = Buffer.from("KEYSKDONE!\n", "ascii");
export const INPUT_SIZE = 28;
export const RECORD_SIZE = 36;

export const SLICES: readonly StockSlice[] = [
  ["grid_cursor.local", 0x0042e0, 0x00433e], // 94 B
  ["abc_press.local", 0x004fb4, 0x00515c], // 424 B
  ["abc_rel_hold_grid.local", 0x005586, 0x00570c], // 390 B
  ["clar_press.local", 0x005c40, 0x005db2], // 370 B
  ["noop_rts.local", 0x00d012, 0x00d014], // 2 B
  ["key_tables.local", 0x00d23c, 0x00d584], // 840 B
  ["inline_switch.local", 0x02a6aa, 0x02a6c8], // 30 B
];

export const OP_GRID_CURSOR = 0;
export const OP_GRID_BOUNDS = 1;
export const OP_PRESS = 2;
export const OP_SHORT_REL = 3;
export const OP_LONG_HOLD = 4;
export const OP_REPEAT = 5;
export const OP_MULTI = 6;
export const OP_FINAL_REL = 7;

interface SoftkeyVecOptions {
  key?: number;
  keyEvent?: number;
  f201a?: number;
  radioMode?: number;
  cwEdit?: number;
  f2026?: number;
  tuner?: number;
  popup?: number;
  listScr?: number;
  special?: number;
  f2054?: number;
  clar?: number;
  activeFunc?: number;
  pressedSlot?: number;
  vfoMode?: number;
  scopeFlags?: number;
  softA?: number;
  softB?: number;
  softC?: number;
  gridPage?: number;
  cursors?: readonly [number, number, number, number, number, number];
  cond?: number;
}

function vec(op: number, opts: SoftkeyVecOptions = {}): Buffer {
  const cursors = opts.cursors ?? [0, 1, 2, 3, 4, 0];
  return Buffer.from([
    op,
    opts.key ?? 2,
    opts.keyEvent ?? 0,
    opts.f201a ?? 0,
    opts.radioMode ?? 0,
    opts.cwEdit ?? 0,
    opts.f2026 ?? 0,
    opts.tuner ?? 0,
    opts.popup ?? 0,
    opts.listScr ?? 0,
    opts.special ?? 0,
    opts.f2054 ?? 0,
    opts.clar ?? 0,
    opts.activeFunc ?? 0x15,
    opts.pressedSlot ?? 0xee,
    opts.vfoMode ?? 0x02,
    opts.scopeFlags ?? 0,
    opts.softA ?? 0x08,
    opts.softB ?? 0x09,
    opts.softC ?? 0x0a,
    opts.gridPage ?? 0,
    ...cursors,
    opts.cond ?? 0,
  ]);
}

/** Build differential vectors covering grid, [A]/[B]/[C], and [CLAR] dispatch. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. function_grid_cursor_to_func_id: pages 0..5 x cursor 0..5 + out-of-range 6, 255 (38)
  for (let page = 0; page < 6; page++) {
    for (let c = 0; c < 6; c++) {
      const cursors: [number, number, number, number, number, number] = [
        (c + 0) & 0x0f,
        (c + 1) & 0x0f,
        (c + 2) & 0x0f,
        (c + 3) & 0x0f,
        (c + 4) & 0x0f,
        (c + 5) & 0x0f,
      ];
      vectors.push(vec(OP_GRID_CURSOR, { gridPage: page, cursors }));
    }
  }
  for (const badPage of [6, 255]) {
    vectors.push(vec(OP_GRID_CURSOR, { gridPage: badPage }));
  }

  // 2. function_grid_page_bounds: pages 0..5 x cursor 0..5 (36)
  for (let page = 0; page < 6; page++) {
    for (let c = 0; c < 6; c++) {
      const cursors: [number, number, number, number, number, number] = [
        (c + 0) & 0x0f,
        (c + 1) & 0x0f,
        (c + 2) & 0x0f,
        (c + 3) & 0x0f,
        (c + 4) & 0x0f,
        (c + 5) & 0x0f,
      ];
      vectors.push(vec(OP_GRID_BOUNDS, { gridPage: page, cursors }));
    }
  }

  // 3. [A]/[B]/[C] press (keys 2, 3, 5): every individual guard & normal path (39)
  for (const key of [2, 3, 5]) {
    vectors.push(vec(OP_PRESS, { key })); // clean normal soft-key press
    vectors.push(vec(OP_PRESS, { key, cwEdit: 0x80 }));
    vectors.push(vec(OP_PRESS, { key, cond: 0x01 })); // 0x40f4 C=1
    vectors.push(vec(OP_PRESS, { key, special: 0x80 }));
    vectors.push(vec(OP_PRESS, { key, listScr: 0x10 })); // QMB list
    vectors.push(vec(OP_PRESS, { key, popup: 0x80 })); // F-LIST
    vectors.push(vec(OP_PRESS, { key, f2026: 0x80 })); // scan stop
    vectors.push(vec(OP_PRESS, { key, radioMode: 0x08 })); // menu mode (B/C only!)
    vectors.push(vec(OP_PRESS, { key, tuner: 0x02 })); // scope
    vectors.push(vec(OP_PRESS, { key, listScr: 0x80 })); // memory list
    vectors.push(vec(OP_PRESS, { key, f201a: 0x40 })); // aux 201a
    vectors.push(vec(OP_PRESS, { key, cwEdit: 0x80, special: 0x80, cond: 0x01 }));
    vectors.push(vec(OP_PRESS, { key, listScr: 0x90, popup: 0x80, tuner: 0x02 }));
  }

  // 4. [A]/[B]/[C] short-release: full product of popup, tuner, QMB list (3*8 = 24)
  for (const key of [2, 3, 5]) {
    for (const popup of [0x00, 0x80]) {
      for (const tuner of [0x00, 0x02]) {
        for (const qmb of [0x00, 0x10]) {
          vectors.push(vec(OP_SHORT_REL, { key, popup, tuner, listScr: qmb }));
        }
      }
    }
  }

  // 5. [A]/[B]/[C] long-hold (3*12 + 3*4 = 48)
  for (const key of [2, 3, 5]) {
    for (let page = 0; page < 6; page++) {
      for (const validC of [0x00, 0x02]) {
        vectors.push(
          vec(OP_LONG_HOLD, {
            key,
            popup: 0x80,
            gridPage: page,
            cursors: [3, 4, 2, 1, 5, 1],
            cond: validC,
          }),
        );
      }
    }
    for (const tuner of [0x00, 0x02]) {
      for (const qmb of [0x00, 0x10]) {
        vectors.push(vec(OP_LONG_HOLD, { key, popup: 0x00, tuner, listScr: qmb }));
      }
    }
  }

  // 6. [A]/[B]/[C] repeat-hold, multi-press, final-release (9)
  for (const op of [OP_REPEAT, OP_MULTI, OP_FINAL_REL]) {
    for (const key of [2, 3, 5]) {
      vectors.push(vec(op, { key, activeFunc: 0x10 + key }));
    }
  }

  // 7. [CLAR] (key 4) across ALL 5 non-press dispatchers -> stock no-op rts (5)
  for (const op of [OP_SHORT_REL, OP_LONG_HOLD, OP_REPEAT, OP_MULTI, OP_FINAL_REL]) {
    vectors.push(vec(op, { key: 4, popup: 0x80, clar: 0x80 }));
  }

  // 8. [CLAR] (key 4) press (40)
  vectors.push(vec(OP_PRESS, { key: 4, special: 0x80 }));
  vectors.push(vec(OP_PRESS, { key: 4, radioMode: 0x08 })); // menu browse
  vectors.push(vec(OP_PRESS, { key: 4, radioMode: 0x0c })); // menu edit -> cancel
  vectors.push(vec(OP_PRESS, { key: 4, cond: 0x04 })); // 0x40a4 C=1
  vectors.push(vec(OP_PRESS, { key: 4, cond: 0x08 })); // 0x40ea C=1
  vectors.push(vec(OP_PRESS, { key: 4, radioMode: 0x80, cond: 0x00 })); // align C=0
  vectors.push(vec(OP_PRESS, { key: 4, radioMode: 0x80, cond: 0x80 })); // align C=1
  vectors.push(vec(OP_PRESS, { key: 4, cond: 0x10 })); // TX busy (0x2eebe Z=0)
  vectors.push(vec(OP_PRESS, { key: 4, f2054: 0x20 }));
  vectors.push(vec(OP_PRESS, { key: 4, tuner: 0x02 }));
  vectors.push(vec(OP_PRESS, { key: 4, cwEdit: 0x80 }));
  vectors.push(vec(OP_PRESS, { key: 4, listScr: 0x80 }));
  vectors.push(vec(OP_PRESS, { key: 4, f2026: 0x80 })); // scan stop
  for (const vfoMode of [0x00, 0x02, 0x04, 0x06, 0x08, 0x10, 0x20, 0x40]) {
    for (const clar of [0x00, 0x80]) {
      if (vfoMode === 0x40) {
        vectors.push(vec(OP_PRESS, { key: 4, vfoMode: 0x40, clar, cond: 0x00 }));
        vectors.push(vec(OP_PRESS, { key: 4, vfoMode: 0x40, clar, cond: 0x20 }));
        vectors.push(vec(OP_PRESS, { key: 4, vfoMode: 0x40, clar, cond: 0x60 }));
      } else {
        vectors.push(vec(OP_PRESS, { key: 4, vfoMode, clar }));
      }
    }
  }

  // 9. Out-of-range key codes across all 6 key dispatch tables (12)
  for (const op of [OP_PRESS, OP_SHORT_REL, OP_LONG_HOLD, OP_REPEAT, OP_MULTI, OP_FINAL_REL]) {
    for (const key of [32, 255]) {
      vectors.push(vec(op, { key }));
    }
  }

  return vectors;
}

export function parseRecords(returncode: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(returncode, stdout, expectedCount, MARKER, RECORD_SIZE);
}

const HOST_DRIVER_C = `
#include "key_softkey.h"
#include <stdio.h>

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
        uint8_t v[28], rec[36];
        struct key_softkey_input in;
        struct key_softkey_result out;
        int k;
        if (fread(v, 1, 28, f) != 28) return 2;
        in.op = v[0];
        in.active_key_code = v[1];
        in.key_event_flags = v[2];
        in.flags_201a = v[3];
        in.radio_mode_flags = v[4];
        in.cw_edit_and_list_flags = v[5];
        in.flags_2026 = v[6];
        in.tuner_active_flags = v[7];
        in.panel_popup_screen_flags = v[8];
        in.panel_list_screen_flags = v[9];
        in.panel_special_mode_flags = v[10];
        in.flags_2054 = v[11];
        in.clarifier_flags = v[12];
        in.active_function_id = v[13];
        in.softkey_pressed_slot = v[14];
        in.vfo_memory_mode_flags = v[15];
        in.softkey_and_scope_flags = v[16];
        in.soft_key_a = v[17];
        in.soft_key_b = v[18];
        in.soft_key_c = v[19];
        in.func_grid_page_index = v[20];
        for (k = 0; k < 6; ++k) in.page_cursors[k] = v[21 + k];
        in.stub_cond_flags = v[27];
        key_softkey_step(&in, &out);
        rec[0] = out.ret_r0l;
        rec[1] = out.ret_r0h;
        rec[2] = out.key_event_flags;
        rec[3] = out.panel_popup_screen_flags;
        rec[4] = out.clarifier_flags;
        rec[5] = out.active_function_id;
        rec[6] = out.softkey_pressed_slot;
        rec[7] = out.vfo_memory_mode_flags;
        rec[8] = out.softkey_and_scope_flags;
        rec[9] = out.soft_key_a;
        rec[10] = out.soft_key_b;
        rec[11] = out.soft_key_c;
        rec[12] = out.last_arg_r0l;
        rec[13] = out.saved_regs_ok;
        rec[14] = out.call_count;
        rec[15] = 0;
        for (k = 0; k < 20; ++k) rec[16 + k] = out.calls[k];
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
    cSources: [join(ROOT, "c/key_softkey.c")],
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
    elfName: "key_softkey_diff.elf",
  });
  const res = runH8Elf(simBin, elf);
  return parseRecords(res.returncode, res.stdout, vectors.length);
}

export function compare(simBin: string, mainBin: string): number {
  const vectors = buildVectors();
  const wd = mkdtempSync(join(tmpdir(), "ft891-key-softkey-"));
  try {
    const host = runHostOracle(vectors, wd);
    const stock = runStockSim(simBin, mainBin, vectors, wd);
    return assertRecordsMatch(vectors, host, stock, (idx, v, h, s) =>
      `mismatch at vector ${idx} (op=${v[0]} key=${v[1]}):\n` +
      `  host : ${h.subarray(0, 16).toString("hex")} calls=[${Array.from(h.subarray(16, 16 + h[14])).join(", ")}]\n` +
      `  stock: ${s.subarray(0, 16).toString("hex")} calls=[${Array.from(s.subarray(16, 16 + s[14])).join(", ")}]`,
    );
  } finally {
    rmSync(wd, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "key-softkey-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-key-softkey [--sim PATH] --main PATH");
    return;
  }
  const n = compare(resolveSim(args.sim), args.main!);
  console.log(
    `H8SX: key_softkey C vs stock MAIN 01-10: all ${n} differential vectors matched bit-for-bit`,
  );
}

if (import.meta.main) {
  main();
}
