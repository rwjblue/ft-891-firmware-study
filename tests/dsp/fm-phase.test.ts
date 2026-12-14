import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("FM phase straddles the negative x cut and keeps both positive x controls", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./fm-phase.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const t = 1 / 256;
  const missing = new Set([`${t},-1`, `${-t},-1`, `${t},1`, `${-t},1`]);
  const word = new DataView(new ArrayBuffer(4));
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 3, "expected [y, x, binary32 radians]");
    const [y, x, expected] = row;
    assert.ok(typeof y === "number" && typeof x === "number" && missing.delete(`${y},${x}`),
      `unexpected or duplicate pair (${y}, ${x})`);
    assert.match(expected, /^0x[0-9a-f]{8}$/);
    word.setUint32(0, Number(expected));
    const angle = word.getFloat32(0);
    assert.equal(Math.sign(angle), Math.sign(y));

    // Alternating series bounds on atan(t); reflect about pi/2 for x < 0.
    // Both endpoints must round to the same word, not just the same quadrant.
    const lo = t - t ** 3 / 3;
    const hi = lo + t ** 5 / 5;
    const bounds = x > 0 ? [lo, hi] : [3.14159265 - hi, 3.14159266 - lo];
    for (const bound of bounds) assert.equal(Math.abs(angle), Math.fround(bound));
  }
  assert.deepEqual([...missing], []);
});
