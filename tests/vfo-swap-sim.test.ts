/** Offline unit tests for tools/h8-sim/vfo-swap.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as vfoswapsim from "../tools/h8-sim/vfo-swap.ts";

test("vectors pack cleanly", () => {
  const vecs = vfoswapsim.buildVectors();
  assert.equal(vecs.length, 363);
  assert.ok(vecs.every(v => v.length === vfoswapsim.INPUT_SIZE));
  const blob = vfoswapsim.packVectors(vecs);
  assert.equal(blob.length, 4 + vecs.length * vfoswapsim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: vfoswapsim.RECORD_SIZE }, (_, i) => i));
  const good = vfoswapsim.parseRecords(37, Buffer.concat([rec, vfoswapsim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => vfoswapsim.parseRecords(0, Buffer.concat([rec, vfoswapsim.MARKER]), 1));
  assert.throws(() => vfoswapsim.parseRecords(37, rec, 1));
  assert.throws(() =>
    vfoswapsim.parseRecords(37, Buffer.concat([rec.subarray(0, 10), vfoswapsim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline without truncation", t => {
  const vecs = vfoswapsim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-vfo-swap-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const recs = vfoswapsim.runHostOracle(vecs, tmp);
  assert.equal(recs.length, vecs.length);
  let maxCalls = 0;
  for (const rec of recs) {
    assert.equal(rec[9], 1); // saved_regs_ok
    assert.ok(rec[10] < 24); // no call-trace truncation
    maxCalls = Math.max(maxCalls, rec[10]);
  }
  assert.equal(maxCalls, 21);
});
