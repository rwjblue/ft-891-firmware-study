/** Offline unit tests for tools/h8-sim/multi-knob.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as multiknobsim from "../tools/h8-sim/multi-knob.ts";

test("vectors pack cleanly and cover all 45 func IDs", () => {
  const vectors = multiknobsim.buildVectors();
  assert.equal(vectors.length, 1063);
  assert.ok(vectors.every(v => v.length === multiknobsim.INPUT_SIZE));
  const packed = multiknobsim.packVectors(vectors);
  assert.equal(packed.length, 4 + vectors.length * multiknobsim.INPUT_SIZE);
  // Ensure all 45 switch IDs appear in soft_key_a vectors
  const seenA = new Set(vectors.map(v => v[23]));
  for (let id = 0; id < 45; id++) {
    assert.ok(seenA.has(id), `missing func ID ${id}`);
  }
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: multiknobsim.RECORD_SIZE }, (_, i) => i));
  const good = multiknobsim.parseRecords(37, Buffer.concat([rec, multiknobsim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => multiknobsim.parseRecords(0, Buffer.concat([rec, multiknobsim.MARKER]), 1));
  assert.throws(() => multiknobsim.parseRecords(37, rec, 1));
  assert.throws(() =>
    multiknobsim.parseRecords(37, Buffer.concat([rec.subarray(0, -1), multiknobsim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline", t => {
  const vectors = multiknobsim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-multi-knob-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const records = multiknobsim.runHostOracle(vectors, tmp);
  assert.equal(records.length, vectors.length);
  // Every vector must leave cat_multi_knob_steps (offset 11) zeroed on exit
  assert.ok(records.every(rec => rec[11] === 0));
});
