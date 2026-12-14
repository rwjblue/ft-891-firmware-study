import type { CheckerRegistrations } from "../../tools/dsp/checker-batch.ts";

// Copied into a temporary code-only directory by test_dsp_transport.py.
export const registrations: CheckerRegistrations = Array.from({ length: 125 }, (_, i) => {
  const name = `synthetic-checker-${String(i).padStart(3, "0")}`;
  let checked = false;
  return [name, (data: Buffer) => {
    const size = i < 3 ? 512 * 1024 : 1;
    if (checked || data.length !== size || !data.every(byte => byte === i)) {
      throw new Error("invalid synthetic report or repeated check");
    }
    checked = true;
    return { trial: i + 1 };
  }];
});
