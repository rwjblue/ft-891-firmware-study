/** Offline unit tests for tools/h8-sim/vfo-band-copy.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as vfobandcopysim from "../tools/h8-sim/vfo-band-copy.ts";

test("vectors pack cleanly", () => {
  const vecs = vfobandcopysim.buildVectors();
  assert.equal(vecs.length, 176);
  assert.ok(vecs.every(v => v.length === vfobandcopysim.INPUT_SIZE));
  const blob = vfobandcopysim.packVectors(vecs);
  assert.equal(blob.length, 4 + vecs.length * vfobandcopysim.INPUT_SIZE);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: vfobandcopysim.RECORD_SIZE }, (_, i) => i));
  const good = vfobandcopysim.parseRecords(37, Buffer.concat([rec, vfobandcopysim.MARKER]), 1);
  assert.deepEqual(good, [rec]);
  assert.throws(() => vfobandcopysim.parseRecords(0, Buffer.concat([rec, vfobandcopysim.MARKER]), 1));
  assert.throws(() => vfobandcopysim.parseRecords(37, rec, 1));
  assert.throws(() =>
    vfobandcopysim.parseRecords(37, Buffer.concat([rec.subarray(0, 10), vfobandcopysim.MARKER]), 1),
  );
});

test("host oracle matches all vectors offline without truncation", t => {
  const vecs = vfobandcopysim.buildVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-vfo-band-copy-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const recs = vfobandcopysim.runHostOracle(vecs, tmp);
  assert.equal(recs.length, vecs.length);
  let maxCalls = 0;
  for (const rec of recs) {
    assert.equal(rec[14], 1); // saved_regs_ok
    assert.ok(rec[15] < 16); // no call-trace truncation
    maxCalls = Math.max(maxCalls, rec[15]);
  }
  assert.equal(maxCalls, 11);
});
