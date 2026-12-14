import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const word = new DataView(new ArrayBuffer(4));
function binary32(hex: string): number {
  assert.match(hex, /^0x[0-9a-f]{8}$/);
  word.setUint32(0, Number(hex));
  return word.getFloat32(0);
}

test("NCO fast sine and cosine fold each quarter turn and its binary32 neighbors", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./nco-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors));
  const missing = new Set<number>();
  for (const quarter of [1, 2, 3, 4]) {
    word.setFloat32(0, quarter * Math.PI / 2);
    for (const delta of [-1, 0, 1]) missing.add(word.getUint32(0) + delta);
  }
  const f = Math.fround;
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  for (const row of vectors) {
    assert.ok(Array.isArray(row) && row.length === 5, "expected angle and two [fold, sample] pairs");
    const [angle, sinFold, sine, cosFold, cosine] = row;
    const x = binary32(angle);
    assert.ok(missing.delete(Number(angle)), `unexpected or duplicate input ${angle}`);
    for (const [arg, n, sample, reference] of [
      [x, sinFold, binary32(sine), Math.sin(x)],
      [f(x + f(Math.PI / 2)), cosFold, binary32(cosine), Math.cos(x)],
    ]) {
      const distance = Math.abs(f(arg * f(1 / Math.PI)) - n);
      assert.ok(Number.isInteger(n) && (distance < .5 || (distance === .5 && n % 2 === 0)),
        `wrong nearest-even fold for ${angle}`);
      // Near these axes the reduced sine rounds to the small residue or ±1.
      // Use host sine on a double difference, not the DSP polynomial.
      assert.equal(sample, f((-1) ** n * Math.sin(arg - n * splitPi)));
      assert.ok(Math.abs(sample - reference) < 2 ** -22);
      if (Math.abs(sample) < .5) assert.notEqual(sample, f(reference));
    }
  }
  assert.deepEqual([...missing], []);
});
