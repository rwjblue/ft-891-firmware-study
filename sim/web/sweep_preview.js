// RadioSim only. Not a catalog entry, build code, upload or flasher input.
import { inspectFirmwareImage, parseHexBytes } from "./patcher.js";
import { mainCode, panelCode, sampleAddress } from "./sweep_fixture.js";

export const SWEEP_TRACES = new Map([
  ["sweep-dip", "Single dip"],
  ["sweep-tie", "Two equal dips"],
  ["sweep-gaps", "Missing readings"],
  ["sweep-high", "High SWR"],
]);

// Only write to the simulator's private copies. Never stack the fixture on
// top of a preset or an unverified upload, even if its size looks right.
export async function prepareSweep(main, panel, trace) {
  if (!SWEEP_TRACES.has(trace)) throw new Error("Unknown SWR replay trace");
  const checks = await Promise.all([
    inspectFirmwareImage(main, "main"), inspectFirmwareImage(panel, "panel"),
  ]);
  if (!checks.every((check) => check.isStock)) {
    throw new Error("SWR replay requires verified stock MAIN 01-10 and PANEL 01-01.");
  }
  for (const [image, code] of [[main, mainCode], [panel, panelCode]]) {
    for (const [offset, hex] of code) image.set(parseHexBytes(hex, "SWR preview"), offset);
  }

  // 41 synthetic samples in tenths. Zero is a gap, not a good match.
  const samples = main.subarray(sampleAddress, sampleAddress + 41);
  for (let i = 0; i < samples.length; i++) {
    if (trace === "sweep-tie") samples[i] = 13 + Math.min(Math.abs(i - 10), Math.abs(i - 30)) * 3;
    if (trace === "sweep-gaps" && (i === 7 || (i >= 15 && i <= 18) || i === 30)) samples[i] = 0;
    if (trace === "sweep-high") samples[i] = 55 + 2 * Math.abs(i - 20);
  }
}
