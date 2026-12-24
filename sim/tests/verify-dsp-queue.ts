/** Check MAIN 01-10's DSP queue, DVS replies, deviation and AM/FM GPIO paths on the H8SX core. */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compileRustProbe } from "../../tools/simbuild.ts";
import { readStockMain } from "../../tools/stock-main.ts";

const PROBE_SOURCES = [
  "dsp_queue.rs",
  "dvs_setup.rs",
  "dvs_receive.rs",
  "fm_deviation.rs",
  "mode_gpio.rs",
] as const;

export function runProbe(image: Uint8Array, source: string): void {
  const testsDir = import.meta.dirname;
  const tmp = mkdtempSync(join(tmpdir(), "ft891-dsp-queue-"));
  try {
    const exe = join(tmp, "probe");
    compileRustProbe(join(testsDir, source), exe);
    const proc = spawnSync(exe, {
      input: image,
      timeout: 60_000,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (proc.error) throw proc.error;
    if (proc.status !== 0) {
      throw new Error(`probe ${source} exited with status ${proc.status}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const mainImagePath = argv.find((a) => !a.startsWith("-"));
  if (!mainImagePath || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-dsp-queue.ts MAIN_IMAGE");
    return mainImagePath ? 0 : 2;
  }
  const image = readStockMain(mainImagePath);
  for (const source of PROBE_SOURCES) {
    runProbe(image, source);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
