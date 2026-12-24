/**
 * Stock MAIN 01-10 virtual DVS 0x47 playback and async 0xC7 reply verification.
 *
 * Exercises stock MAIN 01-10's dsp_rx_dispatch (0x0203DE) -> dsp_rx_dvs_reply_handler
 * (0x02046C) end-to-end with PANEL 01-01 in RadioSim. Does not validate physical NOR
 * audio or on-radio hardware behavior.
 *
 * Run from the study root: node sim/tests/verify-dvs-playback.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RadioSim } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const DVS_ACK_FLAGS = 0xff2041;
const TX_RX_SEQ_STATE = 0xff23fc;
const DVS_SEL_CH = 0xff242f;

export function verifyDvsPlayback(mainImg: Uint8Array, panelImg: Uint8Array): void {
  using sim = new RadioSim(mainImg, panelImg);
  sim.bootToOperating();
  sim.stepMs(200);
  // USB, Speech Processor ON (fires 0xA5 TX polls alongside 0xA1/0xA2),
  // and Menu 05-11 Voice Recording ON so REC SETTING exposes PB + CH1..CH5.
  const setupReply = sim.cat("FA014200000;MD02;PR01;EX05111;");
  assert.equal(setupReply, "", `Unexpected setup CAT reply: ${JSON.stringify(setupReply)}`);
  // Navigate 4 [F] taps to REC SETTING, toggle PB (Transmit on playback) ON,
  // then highlight CH1 (2 detents past PB).
  for (let i = 0; i < 4; i++) {
    sim.keyTap("f", { holdMs: 80, settleMs: 100 });
  }
  sim.turnMulti(1, { stepMs: 40 });
  sim.keyTap("multi", { holdMs: 80, settleMs: 100 });
  sim.turnMulti(2, { stepMs: 40 });
  const snapCh1 = sim.snapshot();

  const resetCh1 = () => {
    sim.restore(snapCh1);
    sim.setDvsPlayback(5476, 0x1c, { channelDurationsMs: { 1: 3881 } });
  };

  // 1. Default slots and record cycle
  resetCh1();
  sim.keyTap("multi", { holdMs: 50, settleMs: 30 });
  sim.stepMs(200);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 3);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX2;");
  assert.equal(sim.dvsState().modeName, "PLAYING");
  sim.cat("PB00;", { waitMs: 100 });
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");

  // Record a 350 ms clip onto empty CH3 via CAT LM03; -> PTT -> LM00;.
  assert.equal(Boolean(sim.dvsState().emptyMask & (1 << 2)), true);
  sim.cat("LM03;", { waitMs: 150 });
  sim.setPtt({ mic: true });
  sim.stepMs(350);
  assert.equal(sim.dvsState().modeName, "RECORDING");
  assert.equal(sim.dvsState().activeCh, 2);
  sim.cat("LM00;", { waitMs: 100 });
  sim.setPtt({ mic: false });
  sim.stepMs(100);

  const recState = sim.dvsState();
  assert.equal(Boolean(recState.emptyMask & (1 << 2)), false);
  assert.ok(recState.durationMs[2] >= 300, `duration ${recState.durationMs[2]} < 300`);
  assert.ok(recState.durationMs[2] <= 500, `duration ${recState.durationMs[2]} > 500`);

  // Play back newly recorded CH3 via CAT PB03; and verify TX -> RX EOF recovery.
  sim.cat("PB03;", { waitMs: 100 });
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX2;");
  sim.stepMs(recState.durationMs[2] + 150);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);

  // 2. EOF TX -> RX recovery across poll phases (120..216 ms in 4 ms steps)
  for (let dur = 120; dur < 220; dur += 4) {
    sim.restore(snapCh1);
    sim.setDvsPlayback(dur);
    sim.keyTap("multi", { holdMs: 50, settleMs: 30 });
    assert.equal(sim.readMainRam(DVS_SEL_CH), 0, `dur=${dur}`);
    assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0, `dur=${dur}`);
    assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 3, `dur=${dur}`);
    assert.equal(sim.cat("TX;", { waitMs: 10 }), "TX2;", `dur=${dur}`);
    assert.equal(sim.dspSummary().txActive, true, `dur=${dur}`);

    sim.stepMs(dur + 120);
    assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00, `dur=${dur}`);
    assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 0, `dur=${dur}`);
    assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;", `dur=${dur}`);
    assert.equal(sim.dspSummary().txActive, false, `dur=${dur}`);
  }

  // 3. Empty slot notification aborts playback
  resetCh1();
  sim.setDvsPlayback(2000, 1 << 0);
  sim.keyTap("multi", { holdMs: 50, settleMs: 120 });
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 0);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");
  assert.equal(sim.dspSummary().txActive, false);

  // 4. Early stop cancels pending EOF
  resetCh1();
  sim.setDvsPlayback(400);
  sim.keyTap("multi", { holdMs: 50, settleMs: 30 });
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0);
  assert.equal(sim.cat("TX;", { waitMs: 10 }), "TX2;");

  sim.cat("PB00;", { waitMs: 100 });
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 0);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");

  // Re-trigger immediately: stale EOF from cancelled cycle must not cut fresh playback short
  sim.keyTap("multi", { holdMs: 50, settleMs: 30 });
  assert.equal(sim.cat("TX;", { waitMs: 10 }), "TX2;");
  sim.stepMs(220);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0);
  assert.equal(sim.cat("TX;", { waitMs: 10 }), "TX2;");
  sim.stepMs(260);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 0);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");

  // 5. Snapshot/restore preserves mid-playback countdown
  resetCh1();
  sim.setDvsPlayback(300);
  sim.keyTap("multi", { holdMs: 50, settleMs: 30 });
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0);
  const midSnap = sim.snapshot();

  sim.stepMs(320);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");

  sim.restore(midSnap);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0xa0);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 3);
  sim.stepMs(320);
  assert.equal(sim.readMainRam(DVS_ACK_FLAGS), 0x00);
  assert.equal(sim.readMainRam(TX_RX_SEQ_STATE), 0);
  assert.equal(sim.cat("TX;", { waitMs: 20 }), "TX0;");

  console.log("PASS DVS playback verification (5 cases)");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-dvs-playback.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  verifyDvsPlayback(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
