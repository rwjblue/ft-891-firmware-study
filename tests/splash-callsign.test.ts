/** Original fixtures for the fixed source-link checks; no target input bytes. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { bounds } from "../tools/splash/splashbaseline.ts";
import * as title from "../tools/splash/splashcallsign.ts";
import * as proof from "../tools/splash/splashproof.ts";

test("only one fixed display contribution per section", () => {
  const part = proof.makeSection(40, Buffer.from("fake"), ["READONLY", "CODE"]);
  const row = " .draw 0x28 0x4 draw.o\n";
  const opts: title.CheckMapOptions = {
    owners: { ".draw": "draw.o" },
    layout: { ".draw": [40, 4, proof.digest(part.data)] },
  };
  title.checkMap({ ".draw": part }, row, opts);
  for (const mapping of [
    row + row,
    row.replace("draw.o", "other.o"),
    row.replace("0x4", "0x5"),
  ]) {
    assert.throws(() => title.checkMap({ ".draw": part }, mapping, opts), /map contribution/);
  }
  for (const wrong of [
    proof.makeSection(40, Buffer.from("fake"), ["DATA", "READONLY"]),
    proof.makeSection(40, Buffer.from("FAKE"), part.flags),
  ]) {
    assert.throws(() => title.checkMap({ ".draw": wrong }, row, opts));
  }
  assert.throws(() => title.checkMap({ ".draw": part, ".extra": part }, row, opts), /unexpected/);
});

test("fixed layout keeps text, art, and original lifetimes separate", () => {
  const edges = bounds(title.LAYOUT, 0x60000);
  const code = edges
    .filter(([, , n]) => title.OWNERS[n] !== "tiles.o")
    .map(([a, z]) => [a, z] as const);
  const data = edges
    .filter(([, , n]) => title.OWNERS[n] === "tiles.o")
    .map(([a, z]) => [a, z] as const);
  assert.equal(
    code.reduce((sum, [a, z]) => sum + (z - a), 0),
    364,
  );
  assert.equal(
    data.reduce((sum, [a, z]) => sum + (z - a), 0),
    40,
  );
  const allowedCodeSpans: ReadonlyArray<readonly [number, number]> = [
    [0x219c, 0x21c4],
    [0x21c4, 0x22a2],
    [0x22dc, 0x2300],
    [0x2300, 0x2324],
    [0x5b88, 0x5b98],
    [0x5ba6, 0x5bba],
  ];
  assert.ok(
    code.every(([a, z]) => allowedCodeSpans.some(([lo, hi]) => lo <= a && a < z && z <= hi)),
  );
  assert.deepEqual(data, [
    [0x1fdc, 0x1fe0],
    [0x9f70, 0x9f7b],
    [0x9f7c, 0x9f95],
  ]);
});
