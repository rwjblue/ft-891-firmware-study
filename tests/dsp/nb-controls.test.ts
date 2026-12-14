import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("NB config selects two independent tables; only the level nibble saturates at ten", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./nb-controls.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows));
  const pairs = new Set<number>();
  const levels = new Set<number>();
  for (const row of rows) {
    assert.ok(Array.isArray(row) && row.length === 5);
    const [config, level, width, depth, index] = row;
    for (const word of [config, level]) assert.match(word, /^0x[0-9a-f]{4}$/);
    const low = Number(level) % 16;
    assert.equal(width, Math.floor(Number(config) / 16) % 4);
    assert.equal(depth, Number(config) % 4);
    assert.equal(index, Math.min(10, low));
    pairs.add(width * 4 + depth);
    levels.add(low);
  }
  assert.equal(rows.length, 16);
  assert.equal(pairs.size, 16);
  assert.equal(levels.size, 16);
});
