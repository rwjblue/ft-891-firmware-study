import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxDnrSpectral } from "../../tools/dsp/rx-dnr-spectral.ts";
import { parseToml } from "../../tools/toml.ts";
import { syntheticRxDnrSpectralReport } from "./rx-dnr-spectral-fixtures.ts";

const report = syntheticRxDnrSpectralReport();
const firstEnd = 4 + 808, secondEnd = firstEnd + 542;

function flip(offset: number): Buffer {
  const altered = Buffer.from(report);
  altered[offset] ^= 1;
  return altered;
}

test("DNR spectral fixtures pin the signed guard, rounded products and rolling state", () => {
  assert.equal(report.length, 1961);
  assert.deepEqual(checkRxDnrSpectral(report), { calls: 3, rows: 3, tapUpdates: 5 });
  assert.deepEqual([608, 612, 640, 644, 656, 660].map(at => report.readFloatLE(at)), [2, -2, 2, -10, 1, 6]);
  // Exit history and estimate from separately rounded multiply/add, both bitwise +0.
  const finalSnapshot = report.length - 204;
  assert.equal(report.readUInt32LE(finalSnapshot + 16), 0);
  assert.equal(report.readUInt32LE(finalSnapshot + 52), 0);
});

test("DNR spectral stock catalog selects the actual RX report, not the offline fixture", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-dnr-spectral"], {
    group: "rx", route: "check", bytes: 233441, counts: { calls: 10, rows: 63, tapUpdates: 6156 },
  });
  assert.throws(() => checkRxDnrSpectral(flip(0)), /call 0: entry registers/);
});

test("DNR spectral rejects altered inputs, accesses, numeric results, return and guards", () => {
  for (const [at, field] of [
    [4 + 7 * 4, "entry registers"], [64 + 4, "entry source or guard"], [152, "entry parameters or guard"],
    [292, "access byte count"], [300, "stack access"], [301, "stack access"],
    [404 + 5, "estimate access"], [548, "return registers"], [556, "return registers"],
    [584, "exit source or guard"], [612, "exit history or guard"], [644, "exit residual or guard"],
    [664, "exit estimate or guard"], [696, "exit stack or guard"], [700, "exit DNR state or guard"],
  ] as const) {
    assert.throws(() => checkRxDnrSpectral(flip(at)), new RegExp(`call 0: ${field}`), `offset ${at}`);
  }
  // Swap a history read and write without altering final RAM, values or the trace length.
  const reversed = Buffer.from(report);
  report.copy(reversed, 332, 341, 350);
  report.copy(reversed, 341, 332, 341);
  assert.throws(() => checkRxDnrSpectral(reversed), /history access/);
  const stray = Buffer.from(report);
  stray.writeUInt32LE(0x11835020, 323);
  assert.throws(() => checkRxDnrSpectral(stray), /out-of-window access/);
});

test("DNR spectral rejects missing, reordered, truncated and trailing records", () => {
  const swapped = Buffer.concat([report.subarray(0, 4), report.subarray(firstEnd, secondEnd),
    report.subarray(4, firstEnd), report.subarray(secondEnd)]);
  assert.throws(() => checkRxDnrSpectral(swapped), /call 0: entry registers/);
  assert.throws(() => checkRxDnrSpectral(report.subarray(0, secondEnd)), /call 2: entry registers/);
  assert.throws(() => checkRxDnrSpectral(report.subarray(0, 547)), /truncated accesses/);
  assert.throws(() => checkRxDnrSpectral(report.subarray(0, -1)), /call 2: exit DNR state or guard/);
  assert.throws(() => checkRxDnrSpectral(Buffer.concat([report, Buffer.of(0)])), /trailing DNR spectral data/);
});
