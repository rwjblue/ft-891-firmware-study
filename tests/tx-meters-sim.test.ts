/** Offline unit tests for tools/h8-sim/tx-meters.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as txmeterssim from "../tools/h8-sim/tx-meters.ts";

test("vectors and synth scales pack cleanly", () => {
  const mVecs = txmeterssim.buildMainVectors();
  const pVecs = txmeterssim.buildPanelVectors();
  assert.equal(mVecs.length, 110);
  assert.equal(pVecs.length, 310);
  assert.ok(mVecs.every(v => v.length === txmeterssim.MAIN_INPUT_SIZE));
  assert.ok(pVecs.every(v => v.length === txmeterssim.PANEL_INPUT_SIZE));
  assert.equal(txmeterssim.synthScalesBlob().length, 6 * 118 * 2);
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: txmeterssim.MAIN_RECORD_SIZE }, (_, i) => i));
  const good = txmeterssim.parseRecords(
    37,
    Buffer.concat([rec, txmeterssim.MAIN_MARKER]),
    1,
    txmeterssim.MAIN_MARKER,
    txmeterssim.MAIN_RECORD_SIZE,
  );
  assert.deepEqual(good, [rec]);
  assert.throws(() =>
    txmeterssim.parseRecords(
      0,
      Buffer.concat([rec, txmeterssim.MAIN_MARKER]),
      1,
      txmeterssim.MAIN_MARKER,
      txmeterssim.MAIN_RECORD_SIZE,
    ),
  );
  assert.throws(() =>
    txmeterssim.parseRecords(37, rec, 1, txmeterssim.MAIN_MARKER, txmeterssim.MAIN_RECORD_SIZE),
  );
});

test("host oracles match all vectors offline without truncation", t => {
  const mVecs = txmeterssim.buildMainVectors();
  const pVecs = txmeterssim.buildPanelVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-tx-meters-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const mRecs = txmeterssim.runHostOracle("main", mVecs, tmp);
  const pRecs = txmeterssim.runHostOracle("panel", pVecs, tmp);
  assert.equal(mRecs.length, mVecs.length);
  assert.equal(pRecs.length, pVecs.length);
  for (const rec of mRecs) {
    assert.equal(rec[4], 1); // saved_regs_ok
    assert.ok(rec[5] < 10); // no call-trace truncation
  }
  for (const rec of pRecs) {
    assert.equal(rec[12], 1); // saved_regs_ok
    assert.ok(rec[13] < 6); // no call-trace truncation
  }
});
