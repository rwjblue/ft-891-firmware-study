/** Offline unit tests for tools/h8-sim/key-softkey.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as keysoftkeysim from "../tools/h8-sim/key-softkey.ts";

test("vectors cover all ops and pack cleanly", () => {
  const vectors = keysoftkeysim.buildVectors();
  assert.equal(vectors.length, 244);
  assert.ok(vectors.every(v => v.length === keysoftkeysim.INPUT_SIZE));
  const ops = new Set(vectors.map(v => v[0]));
  assert.deepEqual(ops, new Set([0, 1, 2, 3, 4, 5, 6, 7]));
  const packed = keysoftkeysim.packVectors(vectors);
  assert.equal(packed.length, 4 + vectors.length * keysoftkeysim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: keysoftkeysim.RECORD_SIZE }, (_, i) => i));
  const good = keysoftkeysim.parseRecords(37, Buffer.concat([rec, keysoftkeysim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => keysoftkeysim.parseRecords(0, Buffer.concat([rec, keysoftkeysim.MARKER]), 1));
  assert.throws(() => keysoftkeysim.parseRecords(37, rec, 1));
  assert.throws(() =>
    keysoftkeysim.parseRecords(37, Buffer.concat([rec.subarray(0, -1), keysoftkeysim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline", t => {
  const vectors = keysoftkeysim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-key-softkey-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const records = keysoftkeysim.runHostOracle(vectors, tmp);
  assert.equal(records.length, vectors.length);
  vectors.forEach((vec, i) => {
    const rec = records[i];
    assert.equal(rec[13], 1); // saved_regs_ok
    assert.ok(rec[14] < 20); // no call-trace truncation
    // [CLAR] (key 4) on short_release..final_release must emit 0 calls
    if (vec[0] >= keysoftkeysim.OP_SHORT_REL && vec[1] === 4) {
      assert.equal(rec[14], 0);
    }
  });
});
