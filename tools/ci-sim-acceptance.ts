/** CI helpers for the private-fixture simulator acceptance lanes.
 *
 * Subcommands:
 *   verify-zip <zipPath>       Verify the stock firmware archive SHA-256 against data/stock-2022-12.toml.
 *   run-native --temp <dir>    Pre-build Rust simulator artifacts and run the native/WASM acceptance suite in parallel.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadStockProfile } from "./firmware-map.ts";
import { buildNapiAddon } from "./radiosim.ts";
import { buildCoreRlib } from "./simbuild.ts";

export const REPO_ROOT = resolve(import.meta.dirname, "..");

export interface AcceptanceCheck {
  name: string;
  cmd: readonly string[];
}

export interface AcceptanceCheckResult {
  name: string;
  exitCode: number;
  elapsedSeconds: number;
  stdout: string;
  stderr: string;
}

export function verifyStockArchiveSha256(zipPath: string, repoRoot: string = REPO_ROOT): string {
  const profile = loadStockProfile(repoRoot);
  const archive = profile.archive;
  if (!archive || typeof archive !== "object" || typeof (archive as { sha256?: unknown }).sha256 !== "string") {
    throw new Error("missing archive.sha256 in data/stock-2022-12.toml");
  }
  const want = (archive as { sha256: string }).sha256;
  const got = createHash("sha256").update(readFileSync(zipPath)).digest("hex");
  if (got !== want) {
    throw new Error(`stock archive SHA-256 mismatch: got ${got}, expected ${want}`);
  }
  return got;
}

export function buildNativeAcceptanceChecks(tempDir: string): AcceptanceCheck[] {
  const zipPath = join(tempDir, "ft891-stock.zip");
  const communityPatches = join(tempDir, "891flash", "patches");
  const decoded = join(tempDir, "decoded");
  const mainBin = join(decoded, "AH065_M_V0110.bin");
  const panelBin = join(decoded, "AH065_P_V0101.bin");
  const dspDat = join(decoded, "AH065_V0205.dat");

  // Longest suites first to minimize wall-clock tail across runner vCPUs.
  return [
    ...[1, 2, 3, 4].map((shard) => ({
      name: `verify_preset_menu_cat_${shard}`,
      cmd: ["node", "sim/tests/verify-preset-menu-cat.ts", decoded, "--shard", `${shard}/4`],
    })),
    { name: "verify_rx_widths", cmd: ["node", "sim/tests/verify-rx-widths.ts", decoded] },
    { name: "verify_dsp_queue", cmd: ["node", "sim/tests/verify-dsp-queue.ts", mainBin] },
    {
      name: "sim_script_stock",
      cmd: [
        "mise",
        "run",
        "sim-script",
        "--main",
        mainBin,
        "--panel",
        panelBin,
        "--script",
        "sim/script/examples/stock_smoke.sim.toml",
        "--script",
        "sim/script/examples/cw_width_return.sim.toml",
        "--script",
        "sim/script/examples/stock_ssb_split.sim.toml",
        "--script",
        "sim/script/examples/stock_ssb_filters.sim.toml",
        "--script",
        "sim/script/examples/stock_data_memory.sim.toml",
      ],
    },
    {
      name: "sim_script_bundled_stack",
      cmd: [
        "mise",
        "run",
        "sim-script",
        "--main",
        mainBin,
        "--panel",
        panelBin,
        "--patch",
        "site/web/patches/key-bus.patch.json",
        "--patch",
        "site/web/patches/lifecycle-bus.patch.json",
        "--patch",
        "site/web/patches/function-pages.patch.json",
        "--patch",
        "site/web/patches/display-bus.patch.json",
        "--patch",
        "site/web/patches/tx-bus.patch.json",
        "--patch",
        "site/web/patches/menu-bus.patch.json",
        "--patch",
        "site/web/patches/menu-favorites.patch.json",
        "--patch",
        "site/web/patches/softkey-pages.patch.json",
        "--patch",
        "site/web/patches/shift-multi.patch.json",
        "--patch",
        "site/web/patches/profiles.patch.json",
        "--patch",
        "site/web/patches/dual-tx-meter.patch.json",
        "--patch",
        "site/web/patches/band-filters.patch.json",
        "--patch",
        "site/web/patches/data-wide-default.patch.json",
        "--patch",
        "site/web/patches/swr-meter.patch.json",
        "--patch",
        "site/web/patches/quick-tune.patch.json",
        "--patch",
        "site/web/patches/mode-select.patch.json",
        "--patch",
        "site/web/patches/dynamic-power.patch.json",
        "--script",
        "sim/script/examples/bundled_stack_smoke.sim.toml",
      ],
    },
    { name: "verify_relay_build", cmd: ["node", "sim/tests/verify_relay_build.mjs", zipPath, communityPatches] },
    {
      name: "verify_recommended_wasm",
      cmd: ["node", "sim/tests/verify_recommended_wasm.mjs", zipPath, communityPatches],
    },
    { name: "verify_panel_bridge", cmd: ["node", "sim/tests/verify-panel-bridge.ts", decoded] },
    { name: "verify_mode_selection", cmd: ["node", "sim/tests/verify-mode-selection.ts", decoded] },
    { name: "verify_ssb_bfo_cat", cmd: ["node", "sim/tests/verify-ssb-bfo-cat.ts", decoded] },
    { name: "verify_qmb_fram", cmd: ["node", "sim/tests/verify-qmb-fram.ts", decoded] },
    { name: "verify_fram_restore", cmd: ["node", "sim/tests/verify-fram-restore.ts", decoded] },
    { name: "verify_swr_samples", cmd: ["node", "sim/tests/verify-swr-samples.ts", decoded] },
    { name: "verify_dvs_playback", cmd: ["node", "sim/tests/verify-dvs-playback.ts", decoded] },
    { name: "study_dsp_check_models", cmd: ["mise", "run", "study", "dsp", dspDat, "--check-models", mainBin] },
  ];
}

function runOneCheck(check: AcceptanceCheck): Promise<AcceptanceCheckResult> {
  const start = performance.now();
  return new Promise((resolvePromise) => {
    const child = spawn(check.cmd[0], check.cmd.slice(1), { stdio: ["ignore", "pipe", "pipe"] });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => outChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
    child.on("error", (err) => {
      resolvePromise({
        name: check.name,
        exitCode: 1,
        elapsedSeconds: (performance.now() - start) / 1000,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: `${Buffer.concat(errChunks).toString("utf8")}${err.message}\n`,
      });
    });
    child.on("close", (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 0);
      const sigNote = signal ? `\nterminated by signal ${signal}\n` : "";
      resolvePromise({
        name: check.name,
        exitCode,
        elapsedSeconds: (performance.now() - start) / 1000,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: `${Buffer.concat(errChunks).toString("utf8")}${sigNote}`,
      });
    });
  });
}

export async function runChecksInParallel(
  checks: readonly AcceptanceCheck[],
  options: {
    workers?: number;
    runner?: (check: AcceptanceCheck) => Promise<AcceptanceCheckResult>;
  } = {},
): Promise<AcceptanceCheckResult[]> {
  const runner = options.runner ?? runOneCheck;
  const maxWorkers = Math.max(1, Math.min(checks.length || 1, options.workers ?? availableParallelism()));
  const results = new Array<AcceptanceCheckResult>(checks.length);
  let nextIdx = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIdx++;
      if (idx >= checks.length) return;
      results[idx] = await runner(checks[idx]);
    }
  }

  await Promise.all(Array.from({ length: maxWorkers }, () => worker()));
  return results;
}

export async function runNativeAcceptance(tempDir: string): Promise<number> {
  // Pre-build ft891-sim-napi (.node) and ft891-sim-core (.rlib for verify-panel-bridge)
  // once so parallel native tests reuse them without racing.
  buildNapiAddon();
  buildCoreRlib();

  const checks = buildNativeAcceptanceChecks(tempDir);
  const start = performance.now();
  const results = await runChecksInParallel(checks);
  const failed: string[] = [];

  for (const res of results) {
    const status = res.exitCode === 0 ? "PASS" : `FAIL (rc=${res.exitCode})`;
    process.stdout.write(`=== [${status}] ${res.name} (${res.elapsedSeconds.toFixed(1)}s) ===\n`);
    if (res.stdout.trimEnd()) {
      process.stdout.write(`${res.stdout.trimEnd()}\n`);
    }
    if (res.stderr.trimEnd()) {
      process.stderr.write(`${res.stderr.trimEnd()}\n`);
    }
    if (res.exitCode !== 0) {
      failed.push(res.name);
    }
  }

  const totalElapsed = (performance.now() - start) / 1000;
  process.stdout.write(
    `Native checks finished in ${totalElapsed.toFixed(1)}s (${checks.length - failed.length}/${checks.length} passed)\n`,
  );
  if (failed.length > 0) {
    process.stderr.write(`Failed native checks: ${failed.join(", ")}\n`);
    return 1;
  }
  return 0;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const [subcmd, ...rest] = argv;
  if (subcmd === "verify-zip") {
    if (rest.length !== 1) {
      process.stderr.write("usage: node tools/ci-sim-acceptance.ts verify-zip <zipPath>\n");
      return 2;
    }
    const sha = verifyStockArchiveSha256(rest[0]);
    process.stdout.write(`Verified stock archive SHA-256 (${sha.slice(0, 12)}...)\n`);
    return 0;
  }
  if (subcmd === "run-native") {
    let tempDir = process.env.RUNNER_TEMP ?? "";
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--temp" && i + 1 < rest.length) {
        tempDir = rest[++i];
      } else {
        process.stderr.write(`usage: node tools/ci-sim-acceptance.ts run-native --temp <dir>\n`);
        return 2;
      }
    }
    if (!tempDir) {
      process.stderr.write("error: --temp <dir> (or RUNNER_TEMP) is required\n");
      return 2;
    }
    return runNativeAcceptance(tempDir);
  }
  process.stderr.write(
    "usage: node tools/ci-sim-acceptance.ts <verify-zip <zipPath> | run-native --temp <dir>>\n",
  );
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
