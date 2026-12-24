/**
 * Stock SWR display values vs synthetic detector inputs, not measured RF.
 *
 * Run from the study root: node sim/tests/verify-swr-samples.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RadioSim } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const PHDR = 0xfffba4;
const TX_STATE = 0xff23fc;
const FWD_RAW = 0xff243b; // REV_RAW follows
const REV_CAL = 0xff2e9e;
const SWR_METER = 0xff893d;
const SWR_BAR = 0xff2448;

export function verifySwrSamples(mainImg: Uint8Array, panelImg: Uint8Array): void {
  using sim = new RadioSim(mainImg, panelImg);
  sim.bootToOperating();
  sim.stepMs(200);
  assert.equal(sim.cat("FA014200000;MD02;"), "");
  assert.equal(sim.cat("FA;MD0;"), "FA014200000;MD02;");
  sim.setPtt({ mic: true });
  sim.stepMs(150);
  assert.equal(sim.readMainRam(0xff23af), 2);
  assert.equal(sim.readMainRam(0xff8c7b), 255);

  const samples: readonly [number, number, number, number, number][] = [
    [100, 10, 19, 52, 204],
    [100, 0, 0, 0, 0],
    [10, 8, 15, 255, 255],
    [9, 8, 15, 0, 0],
    [100, 10, 19, 52, 204],
    [100, 129, 0, 0, 0],
    [255, 10, 19, 13, 51],
    [100, 10, 19, 52, 204],
  ];
  for (const [forward, reflected, corrected, meter, bar] of samples) {
    sim.setMeters({ fwdPower: forward, revPower: reflected });
    sim.stepMs(40);
    assert.equal(sim.readMainRam(TX_STATE), 3);
    assert.notEqual(sim.mainIoShadow(PHDR) & 4, 0);
    assert.deepEqual(
      Buffer.from(sim.readMainRamBytes(FWD_RAW, 2)),
      Buffer.from([forward, reflected]),
    );
    assert.equal(sim.readMainRam(REV_CAL), corrected);
    assert.equal(sim.readMainRam(SWR_METER), meter);
    assert.equal(sim.readMainRam(SWR_BAR), bar);
    assert.equal(sim.cat("RM6;"), `RM6${String(meter).padStart(3, "0")};`);
  }

  sim.setPtt();
  sim.stepMs(250);
  sim.setMeters({ fwdPower: 0, revPower: 0 });
  sim.stepMs(250);
  assert.equal(sim.readMainRam(TX_STATE), 0);
  assert.equal(sim.mainIoShadow(PHDR) & 4, 0);
  assert.deepEqual(Buffer.from(sim.readMainRamBytes(FWD_RAW, 2)), Buffer.from([100, 10]));
  assert.equal(sim.readMainRam(SWR_METER), 52);
  assert.equal(sim.cat("RM6;"), "RM6000;");

  console.log("PASS SWR samples verification");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-swr-samples.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  verifySwrSamples(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
