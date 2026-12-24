/**
 * Stock MAIN 01-10 QMB recall cursor and deferred tuning persistence.
 *
 * Run from the study root: node sim/tests/verify-qmb-fram.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RadioSim } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const QMB_STATE = 0xff8ce4;
const QMB_SAVED_START = 0x164;
const QMB_SAVED_END = 0x166;
const BROWSE = 0xff8e36;
const DIRTY = 0xff200d;
const VFO_A = 0xff2114;
const FREQ_A = 0x089e + 3 * 0x5a + 0x4a;
const FREQ_B = 0x1654 + 3 * 0x5a + 0x4a;

export function verifyQmbFram(mainImg: Uint8Array, panelImg: Uint8Array): void {
  using sim = new RadioSim(mainImg, panelImg);
  sim.bootToOperating();
  sim.stepMs(500);
  const baseline = sim.snapshot();

  const assertCursor = (active: number, packed: number) => {
    const pair = Buffer.from([active, packed]);
    assert.deepEqual(Buffer.from(sim.readMainRamBytes(QMB_STATE, 2)), pair);
    assert.deepEqual(Buffer.from(sim.framBytes().subarray(QMB_SAVED_START, QMB_SAVED_END)), pair);
  };

  const frequency = (): number => Buffer.from(sim.readMainRamBytes(VFO_A, 4)).readUInt32BE(0);

  // 1. Recall saves current index before advancing
  sim.restore(baseline);
  for (let slot = 1; slot <= 4; slot++) {
    sim.turnMainDial(1);
    sim.stepMs(200);
    assert.equal(sim.cat("QI;", { waitMs: 1200 }), "");
    assertCursor(0, slot << 4);
  }
  const expectedPacked = [0x40, 0x31, 0x22, 0x13];
  for (let index = 0; index < expectedPacked.length; index++) {
    assert.equal(sim.cat("QR;", { waitMs: 1200 }), "");
    assert.equal(frequency(), 7_000_040 - index * 10);
    assertCursor(1, expectedPacked[index]);
    assert.equal(sim.readMainRam(BROWSE), (index + 1) % 4);
  }
  sim.turnMainDial(1);
  sim.stepMs(200);
  assertCursor(0, 0x13);

  // 2. Tuning rewrites QMB pair but defers frequency
  sim.restore(baseline);
  assert.equal(sim.cat("FA007159000;", { waitMs: 500 }), "");
  const baseFram = Buffer.from(sim.framBytes());
  assert.equal(baseFram.readUInt32BE(FREQ_A), 7_159_000);
  assert.equal(sim.readMainRam(DIRTY) & 0xf0, 0);

  const marked = Buffer.from(baseFram);
  marked[QMB_SAVED_START] = 0x01;
  marked[QMB_SAVED_START + 1] = 0x31;
  sim.loadFram(marked);
  for (const steps of [1, -1, 4]) {
    const writes = sim.status().framWriteCount;
    sim.turnMainDial(steps);
    sim.stepMs(500);
    assert.equal(sim.status().framWriteCount - writes, 2 * Math.abs(steps));
    assert.deepEqual(Buffer.from(sim.framBytes()), baseFram);
    assert.equal(sim.readMainRam(DIRTY) & 0xf0, 0x40);
  }
  assert.equal(frequency(), 7_159_040);
  sim.stepMs(1000);
  assert.deepEqual(Buffer.from(sim.framBytes()), baseFram);
  sim.keyTap("AB");
  sim.stepMs(500);
  assert.equal(Buffer.from(sim.framBytes()).readUInt32BE(FREQ_B), 7_159_040);

  console.log("PASS QMB FRAM verification (2 cases)");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-qmb-fram.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  verifyQmbFram(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
