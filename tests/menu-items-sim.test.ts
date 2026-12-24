/** Offline unit tests for tools/h8-sim/menu-items.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as menuitemssim from "../tools/h8-sim/menu-items.ts";

test("vectors pack cleanly", () => {
  const vecs = menuitemssim.buildVectors();
  assert.equal(vecs.length, 1224);
  assert.ok(vecs.every(v => v.length === menuitemssim.INPUT_SIZE));
  const blob = menuitemssim.packVectors(vecs);
  assert.equal(blob.length, 4 + vecs.length * menuitemssim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: menuitemssim.RECORD_SIZE }, (_, i) => i));
  const good = menuitemssim.parseRecords(37, Buffer.concat([rec, menuitemssim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => menuitemssim.parseRecords(0, Buffer.concat([rec, menuitemssim.MARKER]), 1));
  assert.throws(() => menuitemssim.parseRecords(37, rec, 1));
  assert.throws(() =>
    menuitemssim.parseRecords(37, Buffer.concat([rec.subarray(0, 10), menuitemssim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline without truncation", t => {
  const vecs = menuitemssim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-menu-items-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const recs = menuitemssim.runHostOracle(vecs, tmp);
  assert.equal(recs.length, vecs.length);
  let maxCalls = 0;
  for (const rec of recs) {
    assert.equal(rec[17], 1); // saved_regs_ok
    assert.ok(rec[18] < 6); // no call-trace truncation
    maxCalls = Math.max(maxCalls, rec[18]);
  }
  assert.equal(maxCalls, 2);
});
