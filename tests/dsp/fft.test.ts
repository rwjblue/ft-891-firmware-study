import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const vector: Record<string, unknown> = JSON.parse(readFileSync(new URL("./fft.json", import.meta.url), "utf8"));

test("the eight complex bins match a direct negative-exponent DFT without division by N", () => {
  const { samples, bins } = vector;
  assert.ok(Array.isArray(samples) && samples.length === 8);
  const expected = samples.map((_, k) => {
    let re = 0, im = 0;
    for (const [j, pair] of samples.entries()) {
      assert.ok(Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
      const [x, y] = pair;
      const angle = -2 * Math.PI * j * k / samples.length;
      re += x * Math.cos(angle) - y * Math.sin(angle);
      im += x * Math.sin(angle) + y * Math.cos(angle);
    }
    // This dyadic control agrees after one final rounding. Not a general FFT error bound.
    return [Math.fround(re), Math.fround(im)];
  });
  assert.deepEqual(bins, expected);
  assert.notDeepEqual(expected[1], expected[7], "opposite signs must be distinguishable");
  assert.equal(new Set(expected.map(pair => pair.join(","))).size, 8);
});

test("the raw FFT order separates even and odd bins at every level", () => {
  function split(indices: number[]): number[] {
    if (indices.length === 1) return indices;
    return [...split(indices.filter((_, i) => i % 2 === 0)), ...split(indices.filter((_, i) => i % 2 === 1))];
  }
  assert.deepEqual(vector.rawOrder, split([0, 1, 2, 3, 4, 5, 6, 7]));
});
