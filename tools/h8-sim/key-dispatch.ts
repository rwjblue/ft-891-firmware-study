/** Differentially verify c/key_dispatch.c against stock MAIN 01-10 in H8SX sim. */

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

export const FIXTURE = join(ROOT, "tests/h8/key_dispatch");
export const MARKER = Buffer.from("KDISP-DONE\n", "ascii");
export const RECORD_SIZE = 24;
export const INPUT_SIZE = 12;

export const RAM_NAMES = [
  "dial_motion_flags",
  "boot_link_ready_flags",
  "key_event_flags",
  "rx_audio_mute_flags",
  "tx_band_and_1750_flags",
  "quick_dial_rounding_flags",
  "cw_beacon_and_ui_flags",
  "dispatch_state",
  "active_key_code",
  "key_scan_code",
  "key_hold_timer",
] as const;

/** Generate an exhaustive differential test suite covering all branches and hooks. */
export function buildVectors(): Buffer[] {
  const vectors: Buffer[] = [];

  // 1. State 0 (idle): 2*2*16*4*2 = 512
  for (const bootReady of [0x00, 0x08]) {
    for (const lockout of [0x00, 0x80]) {
      for (let evLow = 0; evLow < 16; evLow++) {
        for (const beacon of [0x00, 0x01, 0x02, 0x03]) {
          for (const hook of [0x00, 0x02]) {
            vectors.push(
              Buffer.from([
                0x02, // dial_motion_flags
                bootReady | 0x20, // preserve unrelated bits
                evLow | 0xc0, // bit 7 + bit 6 present
                0x0f, // rx_audio_mute_flags
                0x07, // tx_band_and_1750_flags
                lockout | 0x10, // quick_dial_rounding_flags
                beacon | 0x40, // cw_beacon_and_ui_flags
                0, // dispatch_state = 0
                0x11, // active_key_code (distinct from scan code)
                0x2a, // key_scan_code
                0x55, // key_hold_timer
                hook,
              ]),
            );
          }
        }
      }
    }
  }

  // 2. State 1 (single key held): 2*16*4*4 = 512
  for (const tick of [0x00, 0x02]) {
    for (let evLow = 0; evLow < 16; evLow++) {
      for (const timer of [0, 1, 2, 200]) {
        for (const hook of [0x00, 0x01, 0x04, 0x05]) {
          vectors.push(
            Buffer.from([
              tick | 0x04,
              0x08,
              evLow | 0xd0, // bits 7, 6, 4 set to verify exact clear masks
              0xff,
              0xff,
              0x55, // includes bit 4 teardown flag
              0xaa,
              1, // dispatch_state = 1
              0x03,
              0x09,
              timer,
              hook,
            ]),
          );
        }
      }
    }
  }

  // 3. State 2 (multi-key / wait release): 16*4 = 64
  for (let evLow = 0; evLow < 16; evLow++) {
    for (const tdBits of [0x00, 0x40, 0x80, 0xc0]) {
      vectors.push(
        Buffer.from([
          0x02,
          0x08,
          evLow | tdBits | 0x10,
          0x3c,
          0x13,
          0x90,
          0x03,
          2, // dispatch_state = 2
          0x01,
          0x04,
          0x77,
          0x00,
        ]),
      );
    }
  }

  // 4. Out-of-range states (3, 4, 255): must return immediately after debounce+edge_scan
  for (const state of [3, 4, 255]) {
    vectors.push(
      Buffer.from([0x02, 0x08, 0xcf, 0x0f, 0x07, 0x10, 0x02, state, 0x01, 0x02, 0x01, 0x07]),
    );
  }

  return vectors;
}

export function parseRecords(rc: number, stdout: Buffer, expectedCount: number): Buffer[] {
  return parseH8Records(rc, stdout, expectedCount, MARKER, RECORD_SIZE, "key_dispatch");
}

export function runHostOracle(vectors: readonly Uint8Array[], workdir: string): Buffer[] {
  const exe = compileHostOracle(workdir, {
    cSources: [join(ROOT, "c/key_dispatch.c"), join(ROOT, "tests/key_dispatch_test.c")],
    exeName: "key_dispatch_oracle",
    pedantic: true,
  });
  return runHostOracleExec(exe, ["--batch"], vectors.length, RECORD_SIZE, {
    stdin: Buffer.concat(vectors),
  });
}

export function formatRecord(rec: Uint8Array): string {
  const ram = RAM_NAMES.map((name, i) => `${name}=0x${rec[i].toString(16).padStart(2, "0")}`).join(", ");
  const cnt = rec[11];
  const evs = Array.from(rec.subarray(12, 12 + Math.min(cnt, 12)));
  return `RAM(${ram}) events(${cnt})=[${evs.join(", ")}]`;
}

export function run(sim: string, mainPath: string): number {
  const image = readStockMain(mainPath);
  const b = binutils();
  const vectors = buildVectors();
  const t = mkdtempSync(join(tmpdir(), "ft891-key-dispatch-"));
  try {
    writeFileSync(join(t, "main.bin"), image);
    writeFileSync(join(t, "vectors.bin"), packVectors(vectors));
    const elf = assembleAndLinkH8(t, b, {
      fixtureDir: FIXTURE,
      elfName: "key_dispatch.elf",
      includeWorkdir: false,
      entry: "_start",
      linkOrder: "runner-first",
    });
    const proc = runH8Elf(sim, elf, { timeoutMs: 60_000 });
    const stockRecs = parseRecords(proc.returncode, proc.stdout, vectors.length);
    const modelRecs = runHostOracle(vectors, t);
    return assertRecordsMatch(vectors, modelRecs, stockRecs, (idx, vec, want, got) =>
      `mismatch at vector ${idx} (input=${Buffer.from(vec).toString("hex")}):\n` +
      `  stock H8SX: ${formatRecord(got)}\n` +
      `  C model:    ${formatRecord(want)}`,
    );
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const args = parseSimCliArgs(argv, { prog: "key-dispatch-sim", requireMain: true });
  if (args.help) {
    console.log("usage: mise run test-key-dispatch [--sim PATH] --main PATH");
    return;
  }
  try {
    const n = run(resolveSim(args.sim), args.main!);
    console.log(
      `H8SX key_dispatch: ${n} differential vectors matched ` +
        "(all 11 RAM bytes + ordered callee trace bit-for-bit identical)",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`key-dispatch-sim: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
