/** Offline unit tests for tools/h8-sim/key-dispatch.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as keydispatchsim from "../tools/h8-sim/key-dispatch.ts";

test("vectors cover all states and pack cleanly", () => {
  const vectors = keydispatchsim.buildVectors();
  assert.equal(vectors.length, 1091);
  assert.ok(vectors.every(v => v.length === keydispatchsim.INPUT_SIZE));
  const states = new Set(vectors.map(v => v[7]));
  assert.deepEqual(states, new Set([0, 1, 2, 3, 4, 255]));
  const packed = keydispatchsim.packVectors(vectors);
  assert.equal(packed.length, 4 + vectors.length * keydispatchsim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: keydispatchsim.RECORD_SIZE }, (_, i) => i));
  const good = keydispatchsim.parseRecords(37, Buffer.concat([rec, keydispatchsim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => keydispatchsim.parseRecords(0, Buffer.concat([rec, keydispatchsim.MARKER]), 1));
  assert.throws(() => keydispatchsim.parseRecords(37, rec, 1));
  assert.throws(() =>
    keydispatchsim.parseRecords(37, Buffer.concat([rec.subarray(0, -1), keydispatchsim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline", t => {
  const vectors = keydispatchsim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-key-dispatch-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const records = keydispatchsim.runHostOracle(vectors, tmp);
  assert.equal(records.length, vectors.length);
  // Spot-check out-of-range states emit only [debounce(1), edge_scan(2)]
  vectors.forEach((vec, i) => {
    const rec = records[i];
    if (vec[7] >= 3) {
      assert.equal(rec[11], 2);
      assert.deepEqual(Array.from(rec.subarray(12, 14)), [1, 2]);
      assert.deepEqual(rec.subarray(0, 11), vec.subarray(0, 11));
    }
  });
});
