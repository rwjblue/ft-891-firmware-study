/**
 * Qualify stock 11-07 SSB BFO CAT writes in RadioSim, not on hardware.
 *
 * Run from the study root: node sim/tests/verify-ssb-bfo-cat.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readMenus } from "../../tools/panel-ui.ts";
import { RadioSim } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const SSB_BFO_READ = "EX1107;";
const SSB_BFO_FLAGS = 0xff8d6c;
const SSB_BFO_FRAM = 0x01ec;
const SSB_BFO_MASK = 0x03;

export function verifySsbBfoCat(mainImg: Buffer, panelImg: Buffer): void {
  // 1. Stock menu key
  const row = readMenus(mainImg)[0x62];
  assert.deepEqual([row.number, row.label], ["11-07", "SSB BFO"]);

  using sim = new RadioSim(mainImg, panelImg);
  const bootIdleRx = () => {
    sim.bootToOperating();
    sim.stepMs(500);
    assert.equal(sim.cat("AI;"), "AI0;");
    assert.equal(sim.cat("TX;"), "TX0;");
  };
  bootIdleRx();
  const baseline = sim.snapshot();

  const assertBfo = (value: number, flags: number) => {
    const expected = (flags & ~SSB_BFO_MASK) | value;
    assert.equal(sim.cat(SSB_BFO_READ), `EX1107${value};`);
    assert.equal(sim.readMainRam(SSB_BFO_FLAGS), expected);
    assert.equal(sim.framBytes()[SSB_BFO_FRAM], expected);
  };

  // 2. Set, read, restore, and restart
  sim.restore(baseline);
  const initial = sim.cat(SSB_BFO_READ);
  assert.equal(initial, "EX11072;");
  const original = Number.parseInt(initial[initial.length - 2], 10);
  const flags = sim.readMainRam(SSB_BFO_FLAGS);
  assertBfo(original, flags);

  for (const [value, mode] of [
    [0, "USB"],
    [1, "LSB"],
    [original, "LSB"],
  ] as const) {
    assert.equal(sim.cat(`EX1107${value};`, { waitMs: 500 }), "");
    assertBfo(value, flags);
    assert.equal(sim.dspSummary().rxModeName, mode);
    sim.powerCycle();
    bootIdleRx();
    assertBfo(value, flags);
    assert.equal(sim.dspSummary().rxModeName, mode);
  }

  // 3. Invalid set keeps live and saved value
  sim.restore(baseline);
  const flags2 = sim.readMainRam(SSB_BFO_FLAGS);
  assert.equal(sim.cat("EX11070;", { waitMs: 500 }), "");
  assertBfo(0, flags2);
  const saved = Buffer.from(sim.framBytes());
  for (const payload of ["3", "4", "5", "6", "7", "8", "9", "A", "00"]) {
    assert.equal(sim.cat(`EX1107${payload};`, { waitMs: 500 }), "?;");
    assertBfo(0, flags2);
    assert.deepEqual(Buffer.from(sim.framBytes()), saved, "FRAM content changed");
  }

  console.log("PASS SSB BFO CAT verification (3 cases)");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-ssb-bfo-cat.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  verifySsbBfoCat(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
