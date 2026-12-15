// RadioSim only. Not a catalog entry, build code, upload or flasher input.
import { applyPatchJsonStack, inspectFirmwareImage } from "./patcher.js";
import { mainCode, panelCode, profilesCode, profilesClaims, sampleAddress, sweepClaims } from "./sweep_fixture.js";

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
export async function prepareSweep(main, panel, trace, patches, withProfiles) {
  if (!SWEEP_TRACES.has(trace)) throw new Error("Unknown SWR replay trace");
  const checks = await Promise.all([
    inspectFirmwareImage(main, "main"), inspectFirmwareImage(panel, "panel"),
  ]);
  if (!checks.every((check) => check.isStock)) {
    throw new Error("SWR replay requires verified stock MAIN 01-10 and PANEL 01-01.");
  }
  const stack = [...patches, {
    id: "swr-sweep", requires: ["key-bus"], allocations: sweepClaims,
    targets: { main: target(mainCode), panel: target(panelCode) },
  }];
  // The pinned radio package still binds F + QMB. Use PROFL instead when
  // sharing the simulator's MODS grid, never both implementations.
  if (withProfiles) stack.push({
    id: "profiles", requires: ["swr-sweep"], allocations: profilesClaims,
    targets: { main: target(profilesCode) },
  });
  const result = await applyPatchJsonStack(main, panel, stack);

  // 41 synthetic samples in tenths. Zero is a gap, not a good match.
  const samples = result.mainBytes.subarray(sampleAddress, sampleAddress + 41);
  for (let i = 0; i < samples.length; i++) {
    if (trace === "sweep-tie") samples[i] = 13 + Math.min(Math.abs(i - 10), Math.abs(i - 30)) * 3;
    if (trace === "sweep-gaps" && (i === 7 || (i >= 15 && i <= 18) || i === 30)) samples[i] = 0;
    if (trace === "sweep-high") samples[i] = 55 + 2 * Math.abs(i - 20);
  }
  return result;
}
