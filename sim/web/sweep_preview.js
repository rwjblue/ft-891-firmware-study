// RadioSim only. Not a catalog entry, build code, upload or flasher input.
import { inspectFirmwareImage } from "./patcher.js";
import { mainCode, panelCode, requiredPatches, sampleAddress, sweepClaims } from "./sweep_fixture.js";

export const SWEEP_TRACES = new Map([
  ["sweep-dip", "Single dip"],
  ["sweep-tie", "Two equal dips"],
  ["sweep-gaps", "Missing readings"],
  ["sweep-high", "High SWR"],
]);

function target(code) {
  return { regions: code.map(([offset, hex]) => ({ offset, hex })) };
}

// Use the same collision and allocation checks as ordinary mods. Only the
// simulator knows about these regions; no catalog source or build-code bit.
export async function sweepReplay(main, panel, trace) {
  if (!SWEEP_TRACES.has(trace)) throw new Error("Unknown SWR replay trace");
  const checks = await Promise.all([
    inspectFirmwareImage(main, "main"), inspectFirmwareImage(panel, "panel"),
  ]);
  if (!checks.every((check) => check.isStock)) {
    throw new Error("SWR replay requires verified stock MAIN 01-10 and PANEL 01-01.");
  }
  // Change only the 41 synthetic readings, before normal stack validation.
  const targets = { main: target(mainCode), panel: target(panelCode) };
  const region = targets.main.regions.find(({ offset, hex }) =>
    sampleAddress >= offset && sampleAddress + 41 <= offset + hex.length / 2);
  if (!region) throw new Error("Missing SWR replay sample table");
  const start = (sampleAddress - region.offset) * 2;
  const samples = region.hex.slice(start, start + 82).match(/../g).map(hex => parseInt(hex, 16));
  for (let i = 0; i < samples.length; i++) {
    if (trace === "sweep-tie") samples[i] = 13 + Math.min(Math.abs(i - 10), Math.abs(i - 30)) * 3;
    if (trace === "sweep-gaps" && (i === 7 || (i >= 15 && i <= 18) || i === 30)) samples[i] = 0;
    if (trace === "sweep-high") samples[i] = 55 + 2 * Math.abs(i - 20);
  }
  const hex = samples.map(n => n.toString(16).padStart(2, "0")).join("");
  region.hex = region.hex.slice(0, start) + hex + region.hex.slice(start + hex.length);
  return { id: "swr-sweep", requires: requiredPatches, allocations: sweepClaims, targets };
}
