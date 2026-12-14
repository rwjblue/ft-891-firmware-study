import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

type Run = { coefficients: number[]; outputs: number[] };
type Trial = {
  name: string; index: number; delay: number[]; samples: number[]; step: Run; mod: Run;
};
const vectors: { steps: Trial[]; remainders: number[][] } =
  JSON.parse(readFileSync(new URL("./fir-steps.json", import.meta.url), "utf8"));

for (const routine of ["step", "mod"] as const) {
  test(`FIR ${routine}: oldest to newest, carrying history across the split`, () => {
    const covered = new Set<string>();
    for (const trial of vectors.steps) {
      const { name, index, delay, samples } = trial;
      const { coefficients, outputs } = trial[routine];
      assert.equal(delay.length, 5);
      assert.ok(Number.isInteger(index) && index >= 0 && index < delay.length);
      for (const x of [...delay, ...samples, ...coefficients]) assert.equal(x, Math.fround(x));
      // Keep a chronological queue, not the stock oracle's physical ring indices.
      const history = [...delay.slice(index), ...delay.slice(0, index)];
      const actual = samples.map(sample => {
        history.shift();
        history.push(sample);
        const values = routine === "mod" ? history : [history[0], history[2], history[4]];
        assert.equal(coefficients.length, values.length);
        const products = values.map((v, i) => Math.fround(v * coefficients[i]));
        const add = (a: number, b: number) => Math.fround(a + b);
        const result = products.reduce(add, 0);
        if (name === "product") {
          const fused = values.reduce((a, v, i) => Math.fround(a + v * coefficients[i]), 0);
          assert.equal(fused, 2 ** -46);
          assert.notEqual(result, fused);
        }
        if (name === "sum") {
          assert.equal(products.reduceRight(add, 0), 2 ** -24);
          assert.notEqual(result, Math.fround(products.reduce((a, b) => a + b, 0)));
        }
        return result;
      });
      assert.deepEqual(actual, outputs, name);
      assert.ok(actual.length > 0 && !covered.has(name));
      covered.add(name);
    }
    assert.deepEqual(covered, new Set(["impulse", "mixed", "sum", "product"]));
  });
}

test("remainder uses the dividend sign and only defined signed 32-bit divisions", () => {
  const signs = new Set<string>();
  for (const [a, b, result] of vectors.remainders) {
    for (const x of [a, b, result]) assert.equal(x, x | 0);
    assert.ok(b !== 0 && !(a === -(2 ** 31) && b === -1));
    assert.equal(BigInt(a) % BigInt(b), BigInt(result));
    if (result !== 0 && Math.abs(a) > Math.abs(b)) signs.add(`${Math.sign(a)},${Math.sign(b)}`);
  }
  assert.equal(signs.size, 4);
});
