/** Offline unit tests for tools/h8-sim/fram-io.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as framiosim from "../tools/h8-sim/fram-io.ts";

test("vectors cover all ops and pack cleanly", () => {
  const vectors = framiosim.buildVectors();
  assert.equal(vectors.length, 768);
  assert.ok(vectors.every(v => v.length === framiosim.INPUT_SIZE));
  const ops = new Set(vectors.map(v => v[0]));
  assert.deepEqual(ops, new Set([0, 1, 2, 3, 4, 5]));
  const packed = framiosim.packVectors(vectors);
  assert.equal(packed.length, 4 + vectors.length * framiosim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: framiosim.RECORD_SIZE }, (_, i) => i & 0xff));
  const good = framiosim.parseRecords(37, Buffer.concat([rec, framiosim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => framiosim.parseRecords(0, Buffer.concat([rec, framiosim.MARKER]), 1));
  assert.throws(() => framiosim.parseRecords(37, rec, 1));
  assert.throws(() =>
    framiosim.parseRecords(37, Buffer.concat([rec.subarray(0, -1), framiosim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline", t => {
  const vectors = framiosim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-fram-io-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const records = framiosim.runHostOracle(vectors, tmp);
  assert.equal(records.length, vectors.length);
  // Spot-check watchdog counts: 1 for block ops (1, 3), 0 for byte/SPI ops
  vectors.forEach((vec, i) => {
    const rec = records[i];
    const expectedWdog = vec[0] === 1 || vec[0] === 3 ? 1 : 0;
    assert.equal(rec[3], expectedWdog);
    assert.equal(rec[10], 1);
  });
});
