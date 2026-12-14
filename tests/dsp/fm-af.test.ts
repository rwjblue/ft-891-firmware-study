import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const vectors: Record<string, unknown> = JSON.parse(readFileSync(new URL("./fm-af.json", import.meta.url), "utf8"));

test("the CTCSS tap takes every fifth sample across five 48-word blocks", () => {
  const rows = vectors.decimation;
  assert.ok(Array.isArray(rows) && rows.length === 5);
  let phase = 0;
  for (let block = 0; block < 5; block++) {
    const row: unknown = rows[phase];
    assert.ok(Array.isArray(row) && row.length === 3 && row[0] === phase);
    const indices = [];
    for (let i = 0; i < 48; i++) {
      if (phase === 0) indices.push(i);
      if (++phase === 5) phase = 0;
    }
    assert.deepEqual(row[2], indices);
    assert.equal(row[1], phase);
  }
  assert.equal(phase, 0);
});

// First three coefficients of a polynomial product in unit delays.
function product([a, b, c]: number[], [x, y, z]: number[]): number[] {
  return [a * x, a * y + b * x, a * z + b * y + c * x];
}

test("the two FM AF tails give different impulse responses after the common gain", () => {
  const gain = 0.5 * 3;
  assert.deepEqual(vectors.tone0, [gain * 1.25 ** 2, 0, 0]);

  // For this synthetic impulse, output × denominator = gain × numerator.
  // The triples and pairs overlap. All products here are exact dyadics.
  const { shared, tone3 } = vectors;
  assert.ok(Array.isArray(shared) && shared.length === 9 && shared.every(Number.isFinite));
  assert.ok(Array.isArray(tone3) && tone3.length === 3 && tone3.every(Number.isFinite));
  const [a, b, c, d, e, f, g, h, i] = shared;
  const numerator = product(product([a, b, c], [d, e, f]), [g, h, i]);
  const denominator = product(product([1, a, b], [1, c, d]), [1, e, f]);
  assert.deepEqual(product(tone3, denominator), numerator.map(x => gain * x));
});
