/** Offline unit tests for tools/h8-sim/panel-frame20.ts (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as panelframe20sim from "../tools/h8-sim/panel-frame20.ts";

test("vectors pack cleanly", () => {
  const mVecs = panelframe20sim.buildMainVectors();
  const pVecs = panelframe20sim.buildPanelVectors();
  assert.equal(mVecs.length, 96);
  assert.equal(pVecs.length, 48);
  assert.ok(mVecs.every(v => v.length === panelframe20sim.MAIN_INPUT_SIZE));
  assert.ok(pVecs.every(v => v.length === panelframe20sim.PANEL_INPUT_SIZE));
});

test("parseRecords rejects bad exit, marker, or length", () => {
  const rec = Buffer.from(Array.from({ length: panelframe20sim.MAIN_RECORD_SIZE }, (_, i) => i));
  const good = panelframe20sim.parseRecords(
    37,
    Buffer.concat([rec, panelframe20sim.MAIN_MARKER]),
    1,
    panelframe20sim.MAIN_MARKER,
    panelframe20sim.MAIN_RECORD_SIZE,
  );
  assert.deepEqual(good, [rec]);
  assert.throws(() =>
    panelframe20sim.parseRecords(
      0,
      Buffer.concat([rec, panelframe20sim.MAIN_MARKER]),
      1,
      panelframe20sim.MAIN_MARKER,
      panelframe20sim.MAIN_RECORD_SIZE,
    ),
  );
  assert.throws(() =>
    panelframe20sim.parseRecords(
      37,
      rec,
      1,
      panelframe20sim.MAIN_MARKER,
      panelframe20sim.MAIN_RECORD_SIZE,
    ),
  );
});

test("host oracles match all vectors offline without truncation", t => {
  const mVecs = panelframe20sim.buildMainVectors();
  const pVecs = panelframe20sim.buildPanelVectors();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-panel-frame20-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const mRecs = panelframe20sim.runHostOracle("main", mVecs, tmp);
  const pRecs = panelframe20sim.runHostOracle("panel", pVecs, tmp);
  assert.equal(mRecs.length, mVecs.length);
  assert.equal(pRecs.length, pVecs.length);
  for (const rec of mRecs) {
    assert.equal(rec[12], 1); // saved_regs_ok
  }
  let maxCalls = 0;
  for (const rec of pRecs) {
    assert.equal(rec[9], 1); // saved_regs_ok
    assert.ok(rec[10] < 16); // no call-trace truncation
    maxCalls = Math.max(maxCalls, rec[10]);
  }
  assert.equal(maxCalls, 14);
});
