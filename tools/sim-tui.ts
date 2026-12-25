/** Interactive terminal simulator (`mise run sim-tui`) launcher for Rust `ft891-tui`.
 *
 * Composes optional `patch.toml` / `.patch.json` stacks locally via `tools/radiosim.ts`
 * (`tools/patchsim.ts`) into a private temporary directory, then launches the pinned
 * Rust `ft891-tui` binary from `rwjblue/ft891-sim`. Never distributes Yaesu firmware.
 */

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadRadioImages } from "./radiosim.ts";
import { buildSimTui } from "./simbuild.ts";

export interface SimTuiArgs {
  main: string;
  panel: string;
  dsp: string | null;
  patches: string[];
  profile: string | null;
  fram: string | null;
  braille: boolean;
  noAot: boolean;
  dspWavIn: string | null;
  dspWavOut: string | null;
  dspFailOnOverrun: boolean;
  allowDvsFlash: boolean;
  label: string | null;
}

export class SimTuiUsageError extends Error {
  readonly exitCode: number;
  readonly isHelp: boolean;

  constructor(message: string, exitCode = 2, isHelp = false) {
    super(message);
    this.name = "SimTuiUsageError";
    this.exitCode = exitCode;
    this.isHelp = isHelp;
  }
}

export function simTuiUsage(): string {
  return (
    "Interactive terminal FT-891 virtual radio simulator (dual/tri-MCU).\n\n" +
    "USAGE:\n" +
    "  mise run sim-tui --main <PATH> --panel <PATH> [OPTIONS]\n\n" +
    "REQUIRED:\n" +
    "  --main <PATH>           Decoded MAIN 01-10 .bin image (393,216 bytes, user-supplied)\n" +
    "  --panel <PATH>          Decoded PANEL 01-01 .bin image (393,216 bytes, user-supplied)\n\n" +
    "OPTIONS:\n" +
    "  --dsp <PATH>            Optional DSP 02-05 .dat boot-table or decoded 256 KiB L2 .bin (Tri-MCU)\n" +
    "  --patch <PATH>          Optional patch.toml directory/file or 891flash .patch.json (repeatable)\n" +
    "  --profile <PATH>        Optional stock profile TOML file (defaults to data/stock-2022-12.toml)\n" +
    "  --fram <PATH>           Optional 32 KiB FRAM persistence file (loaded on boot, saved on exit)\n" +
    "  --braille               Start in compact 80x12 Braille LCD mode (default auto-fits width)\n" +
    "  --no-aot                Disable automatic native Tier 3 AOT for the real C6746 DSP\n" +
    "  --dsp-wav-in <PATH>     Optional RIFF WAV file injected into real DSP McASP0 RX\n" +
    "  --dsp-wav-out <PATH>    Optional output RIFF WAV path capturing real DSP 96 kHz McASP0 TX AF audio\n" +
    "  --dsp-fail-on-overrun   Fault if the real C6746 DSP reports any audio/INT5/4ms overrun\n" +
    "  --allow-dvs-flash       Opt out of default fail-loudly DVS NOR flash guards\n" +
    "  --label <TEXT>          Optional banner label override (defaults to STOCK / PATCHED (N) [+DSP])\n" +
    "  -h, --help              Print this help text and exit\n"
  );
}

export function parseSimTuiArgs(argv: readonly string[]): SimTuiArgs {
  let main: string | null = null;
  let panel: string | null = null;
  let dsp: string | null = null;
  const patches: string[] = [];
  let profile: string | null = null;
  let fram: string | null = null;
  let braille = false;
  let noAot = false;
  let dspWavIn: string | null = null;
  let dspWavOut: string | null = null;
  let dspFailOnOverrun = false;
  let allowDvsFlash = false;
  let label: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === "-h" || raw === "--help") {
      throw new SimTuiUsageError(simTuiUsage(), 0, true);
    }

    let flag = raw;
    let inlineVal: string | undefined;
    if (raw.startsWith("--")) {
      const eq = raw.indexOf("=");
      if (eq !== -1) {
        flag = raw.slice(0, eq);
        inlineVal = raw.slice(eq + 1);
      }
    }

    const takeVal = (name: string): string => {
      if (inlineVal !== undefined) {
        if (inlineVal.length === 0) {
          throw new SimTuiUsageError(`error: missing value for ${name}\n\n${simTuiUsage()}`);
        }
        return inlineVal;
      }
      if (i + 1 >= argv.length) {
        throw new SimTuiUsageError(`error: missing value for ${name}\n\n${simTuiUsage()}`);
      }
      return argv[++i];
    };

    const rejectVal = (name: string): void => {
      if (inlineVal !== undefined) {
        throw new SimTuiUsageError(`error: ${name} does not take a value\n\n${simTuiUsage()}`);
      }
    };

    switch (flag) {
      case "--main":
        main = takeVal("--main");
        break;
      case "--panel":
        panel = takeVal("--panel");
        break;
      case "--dsp":
        dsp = takeVal("--dsp");
        break;
      case "--patch":
        patches.push(takeVal("--patch"));
        break;
      case "--profile":
        profile = takeVal("--profile");
        break;
      case "--fram":
        fram = takeVal("--fram");
        break;
      case "--dsp-wav-in":
        dspWavIn = takeVal("--dsp-wav-in");
        break;
      case "--dsp-wav-out":
        dspWavOut = takeVal("--dsp-wav-out");
        break;
      case "--label":
        label = takeVal("--label");
        break;
      case "--braille":
        rejectVal("--braille");
        braille = true;
        break;
      case "--no-aot":
        rejectVal("--no-aot");
        noAot = true;
        break;
      case "--dsp-fail-on-overrun":
        rejectVal("--dsp-fail-on-overrun");
        dspFailOnOverrun = true;
        break;
      case "--allow-dvs-flash":
        rejectVal("--allow-dvs-flash");
        allowDvsFlash = true;
        break;
      default:
        throw new SimTuiUsageError(`error: unrecognized argument: ${raw}\n\n${simTuiUsage()}`);
    }
  }

  if (!main) {
    throw new SimTuiUsageError(`error: missing required argument --main <PATH>\n\n${simTuiUsage()}`);
  }
  if (!panel) {
    throw new SimTuiUsageError(`error: missing required argument --panel <PATH>\n\n${simTuiUsage()}`);
  }

  return {
    main,
    panel,
    dsp,
    patches,
    profile,
    fram,
    braille,
    noAot,
    dspWavIn,
    dspWavOut,
    dspFailOnOverrun,
    allowDvsFlash,
    label,
  };
}

export function buildRustTuiArgs(
  args: SimTuiArgs,
  resolved: { mainPath: string; panelPath: string; appliedCount: number },
): string[] {
  const out: string[] = ["--main", resolved.mainPath, "--panel", resolved.panelPath];
  if (args.dsp !== null) out.push("--dsp", args.dsp);
  if (args.noAot) out.push("--no-aot");
  if (args.dspWavIn !== null) out.push("--dsp-wav-in", args.dspWavIn);
  if (args.dspWavOut !== null) out.push("--dsp-wav-out", args.dspWavOut);
  if (args.dspFailOnOverrun) out.push("--dsp-fail-on-overrun");
  if (args.allowDvsFlash) out.push("--allow-dvs-flash");
  if (args.fram !== null) out.push("--fram", args.fram);
  if (args.braille) out.push("--braille");

  if (args.label !== null) {
    out.push("--label", args.label);
  } else if (resolved.appliedCount > 0) {
    const suffix = args.dsp !== null ? "+DSP" : "";
    out.push("--label", `PATCHED (${resolved.appliedCount})${suffix}`);
  }
  return out;
}

export type TuiSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions,
) => { status: number | null; signal: NodeJS.Signals | null; error?: Error };

export interface RunSimTuiOptions {
  buildBin?: () => string;
  spawn?: TuiSpawnFn;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

export function runSimTui(argv: readonly string[], options: RunSimTuiOptions = {}): number {
  const stdout = options.stdout ?? ((s: string) => process.stdout.write(s));
  const stderr = options.stderr ?? ((s: string) => process.stderr.write(s));
  const buildBin = options.buildBin ?? (() => buildSimTui());
  const spawn = options.spawn ?? spawnSync;

  let args: SimTuiArgs;
  try {
    args = parseSimTuiArgs(argv);
  } catch (err) {
    if (err instanceof SimTuiUsageError) {
      if (err.isHelp) stdout(err.message);
      else stderr(err.message);
      return err.exitCode;
    }
    throw err;
  }

  let tempDir: string | null = null;
  try {
    let mainPath = args.main;
    let panelPath = args.panel;
    let appliedCount = 0;

    if (args.patches.length > 0) {
      const composed = loadRadioImages(args.main, args.panel, args.patches, {
        profile: args.profile,
      });
      appliedCount = composed.applied.length;
      tempDir = mkdtempSync(join(tmpdir(), "ft891-sim-tui-"));
      chmodSync(tempDir, 0o700);
      mainPath = join(tempDir, "main.bin");
      panelPath = join(tempDir, "panel.bin");
      writeFileSync(mainPath, composed.mainBytes, { mode: 0o600 });
      writeFileSync(panelPath, composed.panelBytes, { mode: 0o600 });
    }

    const tuiBin = buildBin();
    const rustArgs = buildRustTuiArgs(args, { mainPath, panelPath, appliedCount });
    const proc = spawn(tuiBin, rustArgs, { stdio: "inherit" });
    if (proc.error) {
      throw proc.error;
    }
    if (proc.status !== null) {
      return proc.status;
    }
    if (proc.signal) {
      return 1;
    }
    return 0;
  } finally {
    if (tempDir !== null) {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runSimTui(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`sim-tui: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
