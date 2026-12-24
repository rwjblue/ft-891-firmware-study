/**
 * Generate same-VFO WIDTH cases for stock MAIN 01-10 + PANEL 01-01.
 *
 * Run with node sim/tests/verify-rx-widths.ts DECODED_DIR. No saved FRAM,
 * DSP execution or measured audio. All inputs go through the simulated CAT port.
 */

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RadioSim } from "../../tools/radiosim.ts";
import { runScript, type ScriptDoc } from "../../tools/scriptsim.ts";
import { readStockDecoded, readStockMain } from "../../tools/stock-main.ts";

interface ModeSpec {
  readonly name: string;
  readonly request: string;
  readonly op: number;
  readonly boundary: number; // shared by narrow and normal
  readonly last: number;
}

const CW_WIDTHS = 17;

const MODES: readonly ModeSpec[] = [
  { name: "CW", request: "3", op: 0x34, boundary: 9, last: CW_WIDTHS - 1 },
  { name: "LSB", request: "1", op: 0x32, boundary: 8, last: 20 },
  { name: "USB", request: "2", op: 0x33, boundary: 8, last: 20 },
  { name: "RTTY", request: "6", op: 0x35, boundary: 9, last: 16 },
  { name: "DATA", request: "8", op: 0x36, boundary: 9, last: 16 },
];

function selectCmd(code: number): string {
  return `SH01${String(code + 1).padStart(2, "0")};`;
}

function* cases(mode: ModeSpec, narrow: boolean, initialPrev: number): Generator<ScriptDoc> {
  const inAllowed = (code: number): boolean =>
    narrow ? code >= 0 && code <= mode.boundary : code >= mode.boundary && code <= mode.last;

  const codes = Array.from({ length: 21 }, (_, i) => i).sort(
    (a, b) => Number(inAllowed(a)) - Number(inAllowed(b)),
  );
  let previous = initialPrev;

  for (const code of codes) {
    const accepted = inAllowed(code);
    const selected = accepted ? code : previous;
    const changed = selected !== previous;
    const step: Record<string, unknown>[] = [
      { action: "snapshot_dsp", name: "selection" },
      { action: "assert_cat", cmd: selectCmd(code), equals: accepted ? "" : "?;" },
      { action: "assert_cat", cmd: "SH0;", equals: selectCmd(selected) },
      {
        action: "assert_dsp_commands",
        since: "selection",
        ops: [0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38],
        equals: changed ? [[mode.op, selected]] : [],
        rx_rebuilds: Number(changed),
      },
    ];
    if (accepted && mode.name === "CW") {
      step.push(
        { action: "snapshot_dsp", name: "detour" },
        { action: "cat", cmd: "MD01;", wait_ms: 150 },
        { action: "assert_dsp", rx_mode_name: "LSB" },
        { action: "cat", cmd: "MD03;", wait_ms: 150 },
        { action: "assert_cat", cmd: "SH0;", equals: selectCmd(selected) },
        {
          action: "assert_dsp_commands",
          since: "detour",
          ops: [0x31, 0x34],
          equals: [
            [0x31, 1],
            [0x31, 7],
          ],
          rx_rebuilds: 2,
        },
      );
    }
    step.push(
      { action: "assert_cat", cmd: "NA0;", equals: `NA0${Number(narrow)};` },
      { action: "assert_dsp", rx_width_op: mode.op, rx_width_code: selected },
    );
    yield { name: `NAR=${Number(narrow)} ${mode.name} code ${code}`, step };
    previous = selected;
  }
}

export function checkVfo(sim: RadioSim, mode: ModeSpec, narrow: boolean, boot = true): void {
  const seed = narrow ? 4 : 11;
  const steps: Record<string, unknown>[] = boot ? [{ action: "boot" }] : [];
  if (mode.name === "USB") {
    steps.push({ action: "assert_cat", cmd: "EX11070;", equals: "" });
  }
  steps.push(
    { action: "cat", cmd: `MD0${mode.request};`, wait_ms: 200 },
    { action: "cat", cmd: `NA0${Number(narrow)};` },
    { action: "cat", cmd: selectCmd(seed) },
    { action: "assert_cat", cmd: "SH0;", equals: selectCmd(seed) },
    { action: "assert_dsp", rx_width_op: mode.op, rx_width_code: seed },
  );
  const setup: ScriptDoc = { name: `fresh ${mode.name} VFO`, step: steps };
  for (const script of [setup, ...cases(mode, narrow, seed)]) {
    const result = runScript(sim, script);
    if (!result.passed) {
      throw new Error(`${result.name}: ${result.error}`);
    }
  }
}

export function verifyRxWidths(mainImg: Uint8Array, panelImg: Uint8Array): void {
  using sim = new RadioSim(mainImg, panelImg);
  const boot = runScript(sim, { name: "boot stock radio", step: [{ action: "boot" }] });
  if (!boot.passed) {
    throw new Error(`${boot.name}: ${boot.error}`);
  }
  const baseline = sim.snapshot();
  for (const mode of MODES) {
    for (const narrow of [false, true]) {
      sim.restore(baseline);
      checkVfo(sim, mode, narrow, false);
    }
  }
  console.log(`PASS RX WIDTH: ${MODES.length} modes × 21 CAT numbers × 2 NAR settings`);
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const root = argv.find((a) => !a.startsWith("-"));
  if (!root || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-rx-widths.ts DECODED_DIR");
    return root ? 0 : 2;
  }
  verifyRxWidths(
    readStockMain(join(root, "AH065_M_V0110.bin")),
    readStockDecoded(join(root, "AH065_P_V0101.bin"), "PANEL"),
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
