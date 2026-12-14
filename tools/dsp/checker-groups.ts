import { validCheckerName, validateCheckerSlots } from "./checker-batch.ts";
import type { CheckerSlots } from "./checker-batch.ts";
import { checkRxFm } from "./fm-phase.ts";
import { registrations } from "./registry.ts";
import { checkRxFrames } from "./rx-frame.ts";

type CheckerGroup = readonly [name: string, slots: CheckerSlots];

// Group and slot names are fixed here; slot order is the frame and response order.
export const checkerGroups: readonly CheckerGroup[] = [
  ["core", Object.entries(registrations)],
  ["rx", [
    ["rx-frames", checkRxFrames],
    ["rx-fm-phase", checkRxFm],
  ]],
];

export function validateCheckerGroups(groups: readonly CheckerGroup[]): ReadonlyMap<string, CheckerSlots> {
  if (groups.length < 1 || groups.length > 8) throw new Error("invalid DSP checker groups");
  const byName = new Map<string, CheckerSlots>();
  for (const [name, slots] of groups) {
    if (!validCheckerName(name) || byName.has(name)) throw new Error("invalid DSP checker group name");
    validateCheckerSlots(slots);
    byName.set(name, slots);
  }
  return byName;
}
