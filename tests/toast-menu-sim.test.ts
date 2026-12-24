/** Offline unit tests for tools/h8-sim/toast-menu.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as toastmenusim from "../tools/h8-sim/toast-menu.ts";

test("vectors cover all ops and pack cleanly", () => {
  const vectors = toastmenusim.buildVectors();
  assert.equal(vectors.length, 529);
  assert.ok(vectors.every(v => v.length === toastmenusim.INPUT_SIZE));
  const ops = new Set(vectors.map(v => v[0]));
  assert.deepEqual(ops, new Set([0, 1, 2, 3]));
  const packed = toastmenusim.packVectors(vectors);
  assert.equal(packed.length, 4 + vectors.length * toastmenusim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: toastmenusim.RECORD_SIZE }, (_, i) => i));
  const good = toastmenusim.parseRecords(37, Buffer.concat([rec, toastmenusim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => toastmenusim.parseRecords(0, Buffer.concat([rec, toastmenusim.MARKER]), 1));
  assert.throws(() => toastmenusim.parseRecords(37, rec, 1));
  assert.throws(() =>
    toastmenusim.parseRecords(37, Buffer.concat([rec.subarray(0, -1), toastmenusim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline", t => {
  const vectors = toastmenusim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-toast-menu-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const records = toastmenusim.runHostOracle(vectors, tmp);
  assert.equal(records.length, vectors.length);
  vectors.forEach((vec, i) => {
    const rec = records[i];
    assert.equal(rec[4], 1); // saved_regs_ok
    const expectedDelta = vec[0] === toastmenusim.OP_TOAST_TAIL ? 58 : 0;
    const actualDelta = (rec[2] << 8) | rec[3];
    assert.equal(actualDelta, expectedDelta);
  });
});
