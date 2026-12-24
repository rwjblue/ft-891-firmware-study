/** Test H8 C against optional stock CW routines and the fixed PANEL display release. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { resolveSim } from "./elfsim.ts";
import { binutils, compileC, displayObjects, ROOT, runChecked } from "./h8cc.ts";
import { readStockMain } from "./stock-main.ts";
import { widthReadings } from "./study-cw-width.ts";

const CW_CODE_START = 0x1f560;
const CW_CODE_END = 0x1f59e;
const VOLTMETER_PIN = "80c6c2838abe86ac4e0b9ad85d46b2265f705943";
const VOLTMETER_PATCH = "patches/ft891_voltmeter.patch.json";
const VOLTMETER_DIGESTS = join(ROOT, "data", "voltmeter-source.sha256");

interface PatchRegionJson {
  offset: string;
  hex: string;
  expect?: string;
}

function pinnedVoltmeterFile(checkout: string, name: string): Buffer {
  const hashes = new Map<string, string>();
  for (const line of readFileSync(VOLTMETER_DIGESTS, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{64})\s+(.+)$/.exec(trimmed);
    if (!match) continue;
    hashes.set(match[2], match[1]);
  }
  const expected = hashes.get(name);
  if (!expected) {
    throw new Error(`${name}: not listed in voltmeter-source.sha256`);
  }
  const data = runChecked([
    "git",
    "--no-replace-objects",
    "-C",
    checkout,
    "cat-file",
    "blob",
    `${VOLTMETER_PIN}:${name}`,
  ]);
  if (createHash("sha256").update(data).digest("hex") !== expected) {
    throw new Error(`${name}: source SHA-256 mismatch`);
  }
  return data;
}

function bindReleaseRegion(regions: PatchRegionJson[], blob: Buffer): { bytes: number; sha256: string } {
  const matches = regions.filter(r => Buffer.from(r.hex, "hex").equals(blob));
  if (matches.length !== 1) {
    throw new Error("linked region is not a unique byte-for-byte release match");
  }
  matches[0].hex = blob.toString("hex");
  return { bytes: blob.length, sha256: createHash("sha256").update(blob).digest("hex") };
}

export function runH8Sim(
  sim: string,
  mainBin?: string,
  docker?: string,
  upstream?: string,
): void {
  const b = binutils();
  const t = mkdtempSync(join(tmpdir(), "ft891-h8sim-"));
  try {
    const assemble = (src: string, dst: string): void => {
      runChecked([join(b, "h8300-elf-as"), "-o", join(t, dst), src], { cwd: t });
    };

    const execute = (
      objects: readonly string[],
      expected: number = 0,
      panelRegions?: PatchRegionJson[],
    ): void => {
      const elf = join(t, "test.elf");
      const linkArgs = [
        join(b, "h8300-elf-ld"),
        "-m",
        "h8300sxelf",
        ...(panelRegions !== undefined
          ? ["-T", join(ROOT, "tests/h8/display.x")]
          : ["-Ttext=0x1000"]),
        "-e",
        "_start",
        "-o",
        elf,
        join(t, "start.o"),
        ...objects.map(o => join(t, o)),
      ];
      runChecked(linkArgs);
      if (panelRegions !== undefined) {
        const region = join(t, "test-display.bin");
        runChecked([join(b, "h8300-elf-objcopy"), "-j", ".display", "-O", "binary", elf, region]);
        bindReleaseRegion(panelRegions, readFileSync(region));
      }
      const proc = spawnSync(sim, ["--h8300sx", elf], { timeout: 60_000, stdio: "inherit" });
      if (proc.error) throw proc.error;
      if (proc.status !== expected) {
        throw new Error(`simulator returned ${proc.status}; expected ${expected}`);
      }
    };

    assemble(join(ROOT, "tests/h8/start.s"), "start.o");
    // Don't let a simulator that always exits zero certify successful tests.
    const fail = join(t, "exit37.s");
    writeFileSync(fail, ".h8300sx\n.text\n.global _main\n_main:\nmov.w #37,r0\nrts\n");
    assemble(fail, "exit37.o");
    execute(["exit37.o"], 37);
    assemble(join(ROOT, "tests/h8/semantics.s"), "semantics.o");
    execute(["semantics.o"]);
    const headers = ["c/cw_width.h"];
    compileC("c/cw_width.c", join(t, "selector.o"), b, docker, { headers });
    compileC("tests/cw_width_test.c", join(t, "vectors.o"), b, docker, { headers });
    execute(["selector.o", "vectors.o"]);
    console.log("H8SX: exit-status control and C self-test passed");

    if (mainBin) {
      const image = readStockMain(mainBin);
      writeFileSync(join(t, "selector.local"), image.subarray(CW_CODE_START, CW_CODE_END));
      // Only the decision following selection, ending before transport.
      writeFileSync(join(t, "request.local"), image.subarray(0x1f3f8, 0x1f416));
      const { widths } = widthReadings(image);
      const widthsBuf = Buffer.alloc(widths.length * 2);
      widths.forEach((hz, i) => widthsBuf.writeUInt16BE(hz, i * 2));
      writeFileSync(join(t, "widths.local"), widthsBuf);
      assemble(join(ROOT, "tests/h8/oracle.s"), "oracle.o");
      compileC("tests/h8/compare.c", join(t, "compare.o"), b, docker, { headers });
      execute(["selector.o", "oracle.o", "compare.o"]);
      console.log(
        "H8SX: C vs stock: 20,480 selector cases, 16,384 request decisions and all 17 Hz entries matched",
      );
    }

    if (upstream) {
      for (const name of ["panel_volt.c", "panel_volt_hook.s"]) {
        writeFileSync(join(t, name), pinnedVoltmeterFile(upstream, `patch-src/voltmeter/${name}`));
      }
      const { reference, study } = displayObjects(t, t, b, docker);
      assemble(join(t, "panel_volt_hook.s"), "hook.o");
      compileC("tests/h8/overlay.c", join(t, "display-test.o"), b, docker);
      const patchJson = JSON.parse(
        pinnedVoltmeterFile(upstream, VOLTMETER_PATCH).toString("utf8"),
      ) as { targets: { panel: { regions: PatchRegionJson[] } } };
      const regions = patchJson.targets.panel.regions;
      for (const obj of [reference, study]) {
        execute(["display-test.o", "hook.o", basename(obj)], 0, regions);
      }
      console.log(
        "H8SX: reference and study renderers passed through the byte-verified 254-byte PANEL region; simulated watchdog and flush continuation reached in order",
      );
    }
  } finally {
    rmSync(t, { recursive: true, force: true });
  }
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      sim: { type: "string" },
      main: { type: "string" },
      "gcc-image": { type: "string" },
      "voltmeter-source": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(
      "usage: mise run test-h8 [--sim PATH] [--main PATH] [--gcc-image IMAGE] [--voltmeter-source PATH]",
    );
    return;
  }
  try {
    runH8Sim(resolveSim(values.sim), values.main, values["gcc-image"], values["voltmeter-source"]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`h8-test: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
