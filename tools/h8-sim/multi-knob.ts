/** Differentially verify c/multi_knob.c against stock MAIN 01-10 in H8SX sim. */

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
} from "./common.ts";

export { packVectors };

export const FIXTURE = join(ROOT, "tests/h8/multi_knob");
export const MARKER = Buffer.from("MKNOB-DONE\n", "ascii");
export const INPUT_SIZE = 34;
export const RECORD_SIZE = 48;

interface MultiKnobVecOptions {
  wait_display_flags?: number;
  band_step_flags?: number;
  vfo_temp_and_tx_flags?: number;
  quick_dial_rounding_flags?: number;
  radio_mode_flags?: number;
  cw_edit_and_list_flags?: number;
  tuner_active_flags?: number;
  panel_popup_screen_flags?: number;
  panel_list_screen_flags?: number;
  panel_refresh_req_flags?: number;
  clarifier_flags?: number;
  cat_multi_knob_steps?: number;
  multi_knob_prev_raw?: number;
  panel_enc2_raw?: number;
  softkey_temp_func_id?: number;
  softkey_focused_func_id?: number;
  softkey_focus_timer?: number;
  panel_meter_agc_popup_type?: number;
  panel_toast_feature_id?: number;
  vfo_memory_mode_flags?: number;
  proc_eq_and_split_flags?: number;
  softkey_and_scope_flags?: number;
  soft_key_a?: number;
  soft_key_b?: number;
  soft_key_c?: number;
  func_grid_page_index?: number;
  func_grid_page_cursors?: readonly [number, number, number, number, number, number];
  pred_flags?: number;
}

/** Build one 34-byte input vector (33 RAM bytes + 1 pred_flags byte). */
function vec(kw: MultiKnobVecOptions = {}): Buffer {
  const timer = kw.softkey_focus_timer ?? 0;
  const cursors = kw.func_grid_page_cursors ?? [0, 0, 0, 0, 0, 0];
  return Buffer.from([
    kw.wait_display_flags ?? 0,
    kw.band_step_flags ?? 0,
    kw.vfo_temp_and_tx_flags ?? 0,
    kw.quick_dial_rounding_flags ?? 0,
    kw.radio_mode_flags ?? 0,
    kw.cw_edit_and_list_flags ?? 0,
    kw.tuner_active_flags ?? 0,
    kw.panel_popup_screen_flags ?? 0,
    kw.panel_list_screen_flags ?? 0,
    kw.panel_refresh_req_flags ?? 0,
    kw.clarifier_flags ?? 0,
    kw.cat_multi_knob_steps ?? 0,
    kw.multi_knob_prev_raw ?? 0,
    kw.panel_enc2_raw ?? 1,
    kw.softkey_temp_func_id ?? 0,
    kw.softkey_focused_func_id ?? 0,
    (timer >> 8) & 0xff,
    timer & 0xff,
    kw.panel_meter_agc_popup_type ?? 0,
    kw.panel_toast_feature_id ?? 0,
    kw.vfo_memory_mode_flags ?? 0,
    kw.proc_eq_and_split_flags ?? 0,
    kw.softkey_and_scope_flags ?? 0,
    kw.soft_key_a ?? 0,
    kw.soft_key_b ?? 0,
    kw.soft_key_c ?? 0,
    kw.func_grid_page_index ?? 0,
    ...cursors,
    kw.pred_flags ?? 0,
  ]);
}

/** Generate a comprehensive differential suite covering all MULTI knob paths. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. Encoder delta & wraparound + toast id == 7
  for (const prev of [0x00, 0x01, 0x7f, 0xff]) {
    for (const cur of [0x00, 0x01, 0x80, 0xfe, 0xff]) {
      for (const toastId of [0, 7]) {
        vectors.push(
          vec({
            multi_knob_prev_raw: prev,
            panel_enc2_raw: cur,
            cat_multi_knob_steps: 9,
            panel_toast_feature_id: toastId,
            soft_key_a: 10,
          }),
        );
      }
    }
  }

  // 2. Screen-mode priority tree
  for (const rm of [0x00, 0x01, 0x08, 0x0c, 0x80, 0xc0, 0x89]) {
    for (const cw of [0x00, 0x80]) {
      for (const pl of [0x00, 0x10, 0x80, 0x90]) {
        for (const vt of [0x00, 0x40]) {
          vectors.push(
            vec({
              radio_mode_flags: rm,
              cw_edit_and_list_flags: cw,
              panel_list_screen_flags: pl,
              vfo_temp_and_tx_flags: vt,
              soft_key_a: 10,
            }),
          );
        }
      }
    }
  }

  // 3. Exhaustive 45-way adjust switch + out-of-range (0..50, 0xff)
  const funcIds = [...Array.from({ length: 51 }, (_, i) => i), 0xff];
  for (const funcId of funcIds) {
    for (const slot of [0, 1, 2]) {
      vectors.push(
        vec({
          softkey_and_scope_flags: slot,
          soft_key_a: slot === 0 ? funcId : 0,
          soft_key_b: slot === 1 ? funcId : 0,
          soft_key_c: slot === 2 ? funcId : 0,
        }),
      );
    }
    vectors.push(
      vec({
        cw_edit_and_list_flags: 0x02,
        softkey_temp_func_id: funcId,
        soft_key_a: 0,
      }),
    );
    vectors.push(
      vec({
        tuner_active_flags: 0x02,
        panel_popup_screen_flags: 0x80,
        softkey_focus_timer: 50,
        softkey_focused_func_id: funcId,
      }),
    );
  }

  // 4. Focused slot 3 (CLAR) and popup LUTs + popup inhibit
  vectors.push(vec({ softkey_and_scope_flags: 3 }));
  for (const popType of [0, 1]) {
    vectors.push(vec({ panel_popup_screen_flags: 0x10, panel_meter_agc_popup_type: popType }));
  }
  for (let featId = 0; featId < 8; featId++) {
    vectors.push(vec({ panel_popup_screen_flags: 0x08, panel_toast_feature_id: featId }));
  }
  for (const inhibitMask of [0x20, 0x40, 0x60]) {
    vectors.push(vec({ panel_popup_screen_flags: inhibitMask, soft_key_a: 10 }));
  }

  // 5. F-LIST page cursor wrap (pages 0..6, CW & CCW, boundary cursors)
  for (let page = 0; page < 7; page++) {
    for (const enc of [1, 0xff]) {
      for (const curVal of [0, 1, 4, 5, 7, 9, 11, 15]) {
        vectors.push(
          vec({
            panel_enc2_raw: enc,
            panel_popup_screen_flags: 0x80,
            softkey_focus_timer: 0,
            func_grid_page_index: page,
            func_grid_page_cursors: [curVal, curVal, curVal, curVal, curVal, curVal],
          }),
        );
      }
    }
  }

  // 6. Tuner active on operating screen
  for (const ssf of [0x00, 0x80]) {
    for (const waitF of [0x00, 0x80]) {
      for (const enc of [1, 0xff]) {
        vectors.push(
          vec({
            tuner_active_flags: 0x02,
            softkey_and_scope_flags: ssf,
            wait_display_flags: waitF,
            panel_enc2_raw: enc,
          }),
        );
      }
    }
  }

  // 7. Quick Dial / Memory / CLAR path
  for (let pred = 0; pred < 8; pred++) {
    for (const clar of [0x00, 0x80]) {
      for (const waitF of [0x00, 0x80]) {
        for (const enc of [1, 0xff]) {
          vectors.push(
            vec({
              softkey_and_scope_flags: 0x80,
              clarifier_flags: clar,
              wait_display_flags: waitF,
              panel_enc2_raw: enc,
              pred_flags: pred,
            }),
          );
        }
      }
    }
  }

  // 8. VFO-B / opposite VFO / CLAR path
  for (const splitF of [0x00, 0x10]) {
    for (const clar of [0x00, 0x80]) {
      for (const waitF of [0x00, 0x80]) {
        for (const qdF of [0x00, 0x80]) {
          for (const vmm of [0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]) {
            for (const vt of [0x00, 0x01]) {
              for (const pred of [0x00, 0x08]) {
                vectors.push(
                  vec({
                    softkey_and_scope_flags: 0xc0,
                    proc_eq_and_split_flags: splitF,
                    clarifier_flags: clar,
                    wait_display_flags: waitF,
                    quick_dial_rounding_flags: qdF,
                    vfo_memory_mode_flags: vmm,
                    vfo_temp_and_tx_flags: vt,
                    pred_flags: pred,
                  }),
                );
              }
            }
          }
        }
      }
    }
  }

  // 9. Non-zero softkey_focus_timer bypasses Quick Dial / VFO-B
  for (const ssf of [0x80, 0x81, 0x82, 0x83, 0xc0]) {
    vectors.push(
      vec({
        softkey_and_scope_flags: ssf,
        softkey_focus_timer: 120,
        soft_key_a: 10,
        soft_key_b: 4,
        soft_key_c: 30,
      }),
    );
  }

  return vectors;
}

export function parseRecords(rc: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(rc, stdout, expectedCount, MARKER, RECORD_SIZE, "multi_knob");
}

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/multi_knob.c"), join(ROOT, "tests/multi_knob_test.c")],
    exeName: "multi_knob_oracle",
    pedantic: true,
  });
  return runHostOracleExec(exe, ["--batch"], vectors.length, RECORD_SIZE, {
    stdin: Buffer.concat(vectors),
  });
}

export function run(sim: string, mainPath: string): number {
  const image = readStockMain(mainPath);
  const b = binutils();
  const vectors = buildVectors();
  const t = mkdtempSync(join(tmpdir(), "ft891-multi-knob-"));
  try {
    writeFileSync(join(t, "main.bin"), image);
    writeFileSync(join(t, "vectors.bin"), packVectors(vectors));
    const elf = assembleAndLinkH8(t, b, {
      fixtureDir: FIXTURE,
      elfName: "multi_knob.elf",
      includeWorkdir: false,
      entry: "_start",
      linkOrder: "runner-first",
    });
    const proc = runH8Elf(sim, elf, { timeoutMs: 60_000 });
    const stockRecs = parseRecords(proc.returncode, proc.stdout, vectors.length);
    const modelRecs = runHostOracle(vectors, t);
    return assertRecordsMatch(vectors, modelRecs, stockRecs, (idx, vecItem, want, got) =>
      `mismatch at vector ${idx} (input=${Buffer.from(vecItem).toString("hex")}):\n` +
      `  stock H8SX: ram=${got.subarray(0, 33).toString("hex")} steps=${got[33]} ev(${got[34]})=[${Array.from(got.subarray(35, 35 + Math.min(got[34], 13))).join(", ")}]\n` +
      `  C model:    ram=${want.subarray(0, 33).toString("hex")} steps=${want[33]} ev(${want[34]})=[${Array.from(want.subarray(35, 35 + Math.min(want[34], 13))).join(", ")}]`,
    );
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "multi-knob-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-multi-knob [--sim PATH] --main PATH");
    return;
  }
  try {
    const n = run(resolveSim(args.sim), args.main!);
    console.log(
      `H8SX multi_knob: ${n} differential vectors matched ` +
        "(all 33 RAM bytes + observed steps + ordered callee/adjust trace bit-for-bit identical)",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`multi-knob-sim: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
