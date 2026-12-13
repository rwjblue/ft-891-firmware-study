import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// DSP 02-05 model assumptions: only these inputs differ from nearest by one ULP.
const corrections = new Map([
  [0x3fd183ef, 1], [0x40671c00, -1], [0x3f1db6dc, -1], [0x3b3b3ee7, -1],
]);

// Exact positive normal binary32 value in units of 2^-149.
function units(word: number): bigint {
  assert.ok(word >= 0x00800000 && word < 0x7f800000, `not positive normal: ${word.toString(16)}`);
  return BigInt(0x800000 | (word & 0x7fffff)) << BigInt((word >>> 23) - 1);
}

test("gain root corrections stay local to their binary32 inputs", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./gain-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors) && vectors.length > 0, "expected gain root vectors");
  const seen = new Set<number>();
  for (const pair of vectors) {
    assert.ok(Array.isArray(pair) && pair.length === 2, "expected [input, result]");
    for (const word of pair) assert.match(word, /^0x[0-9a-f]{8}$/);
    const [input, expected] = pair.map(Number);
    assert.ok(!seen.has(input), `duplicate input ${pair[0]}`);
    seen.add(input);

    // Undo the correction, then bracket sqrt(x) between adjacent midpoints.
    // Compare 4x with the squared sums in units of 2^-298, without taking a root.
    const nearest = expected - (corrections.get(input) ?? 0);
    const y = units(nearest);
    const lower = units(nearest - 1) + y;
    const upper = y + units(nearest + 1);
    const fourX = 4n * units(input) * (1n << 149n);
    assert.ok(lower ** 2n < fourX && fourX < upper ** 2n, `wrong root for ${pair[0]}: ${pair[1]}`);
  }
  for (const center of corrections.keys()) {
    for (const input of [center - 1, center, center + 1]) {
      assert.ok(seen.has(input), `missing input 0x${input.toString(16)}`);
    }
  }
});
