/**
 * Verify scoped diff-only SPW FRAM restore against stock MAIN 01-10 in RadioSim.
 *
 * Exercises the real JS planner/frame builder (`site/web/fram_restore.js`) directly
 * over RadioSim's SCI4 CAT byte stream against decoded stock MAIN 01-10 + PANEL 01-01.
 * Proves `cpu` (simulator) behavior only, not physical hardware (`bench`) behavior.
 *
 * Run from the study root: node sim/tests/verify-fram-restore.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSprFrame } from "../../site/web/fram_backup.js";
import { buildSpwFrame, planFramRestore } from "../../site/web/fram_restore.js";
import { RadioSim } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const PROTECTED_END = 0x0150;
const FREQ_40M_A = 0x089e + 3 * 0x5a + 0x4a;
const HEADER_40M_A = 0x089e + 3 * 0x5a;
const DIRTY_FLAGS = 0xff200d;

interface RestorePlanBundle {
  effectiveTarget: Uint8Array;
  frames: Array<{ addr: number; frame: Uint8Array }>;
  sprFrames: Array<{ addr: number; frame: Uint8Array }>;
}

async function buildRestorePlan(
  live: Uint8Array,
  target: Uint8Array,
  options: { regions?: readonly string[]; preserveCat?: boolean } = {},
): Promise<RestorePlanBundle> {
  const opts: { preserveCatSettings: boolean; regions?: string[] } = {
    preserveCatSettings: options.preserveCat ?? true,
  };
  if (options.regions !== undefined) {
    opts.regions = [...options.regions];
  }
  const plan = await planFramRestore(live, target, opts);
  const frames = plan.steps.map((s) => ({
    addr: s.addr,
    frame: buildSpwFrame(s.addr, s.b0, s.b1),
  }));
  const verifyAddrs = [...new Set(plan.steps.map((s) => s.addr))].sort((a, b) => a - b);
  const sprFrames = verifyAddrs.map((addr) => ({
    addr,
    frame: buildSprFrame(addr),
  }));
  return { effectiveTarget: plan.effectiveTarget, frames, sprFrames };
}

function sendBinaryExpect(sim: RadioSim, frame: Uint8Array, expectLen: number): Buffer {
  sim.catRead(4096);
  sim.catWrite(frame);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < 40; i++) {
    sim.stepMs(10);
    const chunk = sim.catRead(256);
    if (chunk.length > 0) {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= expectLen) break;
    }
  }
  return Buffer.concat(chunks);
}

function verifySprPair(sim: RadioSim, addr: number, sprFrame: Uint8Array): [number, number] {
  const reply = sendBinaryExpect(sim, sprFrame, 9);
  assert.equal(reply.length, 9, `SPR 0x${addr.toString(16)}: expected 9 bytes, got ${reply.length}`);
  assert.equal(reply.subarray(0, 3).toString("ascii"), "SPR", `SPR 0x${addr.toString(16)}: bad prefix`);
  assert.equal(reply[8], 0x3b, `SPR 0x${addr.toString(16)}: bad terminator`);
  assert.equal((reply[3] << 8) | reply[4], addr, `SPR 0x${addr.toString(16)}: echoed address mismatch`);
  let sum = 0;
  for (let i = 0; i < 7; i++) sum += reply[i];
  assert.equal(sum & 0xff, reply[7], `SPR 0x${addr.toString(16)}: checksum mismatch`);
  return [reply[5], reply[6]];
}

function applyPlan(sim: RadioSim, plan: RestorePlanBundle): void {
  const okAck = Buffer.from("A;", "ascii");
  for (const item of plan.frames) {
    assert.ok(item.addr >= PROTECTED_END, `addr 0x${item.addr.toString(16)} < PROTECTED_END`);
    assert.equal(item.addr & 1, 0, `addr 0x${item.addr.toString(16)} not even`);
    const reply = sendBinaryExpect(sim, item.frame, 2);
    assert.deepEqual(
      reply,
      okAck,
      `SPW 0x${item.addr.toString(16)} expected A;, got ${reply.toString("hex")}`,
    );
  }
}

export async function verifyFramRestore(mainImg: Uint8Array, panelImg: Uint8Array): Promise<void> {
  using sim = new RadioSim(mainImg, panelImg);
  sim.bootToOperating();
  sim.stepMs(500);
  assert.equal(sim.cat("ID;"), "ID0650;", "Stock RadioSim did not answer ID0650;");
  const baselineSnap = sim.snapshot();
  const baselineFram = sim.framBytes();

  // 1. SPW binary framing with 0x3b in addr, data, and checksum
  {
    sim.restore(baselineSnap);
    const live = sim.framBytes();
    const target = Buffer.from(live);
    target[0x563a] = 0x3b;
    target[0x563b] = 0x3b;
    const base = (0x53 + 0x50 + 0x57 + 0x58 + 0x00) & 0xff;
    target[0x5800] = (0x3b - base) & 0xff;
    target[0x5801] = 0x00;

    const plan = await buildRestorePlan(live, target, { regions: ["mods"] });
    assert.equal(plan.frames.length, 2);
    applyPlan(sim, plan);

    for (const item of plan.sprFrames) {
      const [b0, b1] = verifySprPair(sim, item.addr, item.frame);
      assert.deepEqual([b0, b1], [target[item.addr], target[item.addr + 1]]);
    }
    assert.deepEqual(sim.framBytes().subarray(0, PROTECTED_END), live.subarray(0, PROTECTED_END));
    assert.deepEqual(Buffer.from(sim.framBytes()), target);
  }

  // 2. Scoped restore survives torn VFO bounds and graceful reboot
  {
    sim.restore(baselineSnap);
    const backup = Buffer.from(baselineFram);
    backup.writeUInt32BE(56_000_000, FREQ_40M_A);
    backup[HEADER_40M_A] = 0x02; // CW-U mode
    backup[0x01f0] = (backup[0x01f0] ^ 0x05) & 0x0f;
    Buffer.from([5, 0x4e, 0x31, 0x52, 0x57, 0x4a]).copy(backup, 0x05a6); // 5 + "N1RWJ"
    Buffer.from([0x46, 0x10, 0x20, 0x30]).copy(backup, 0x5800);
    backup[0x01fe] = (backup[0x01fe] ^ 0x01) & 0xff;
    backup[0x021b] = (backup[0x021b] ^ 0x01) & 0xff;

    assert.equal(sim.cat("FA007012350;", { waitMs: 200 }), "");
    const live = Buffer.from(sim.framBytes());
    assert.equal(live.readUInt32BE(FREQ_40M_A), 7_012_350);

    const plan = await buildRestorePlan(live, backup, {
      regions: ["menus", "cw_keyer", "vfo", "mods"],
      preserveCat: true,
    });
    const effectiveTarget = Buffer.from(plan.effectiveTarget);
    applyPlan(sim, plan);

    for (const item of plan.sprFrames) {
      const [b0, b1] = verifySprPair(sim, item.addr, item.frame);
      assert.deepEqual(
        [b0, b1],
        [effectiveTarget[item.addr], effectiveTarget[item.addr + 1]],
        `SPR mismatch at 0x${item.addr.toString(16)}`,
      );
    }

    const afterRestore = Buffer.from(sim.framBytes());
    assert.deepEqual(afterRestore.subarray(0, PROTECTED_END), live.subarray(0, PROTECTED_END));
    assert.equal(afterRestore[0x01fe], live[0x01fe]);
    assert.equal(afterRestore[0x021b], live[0x021b]);
    assert.deepEqual(afterRestore, effectiveTarget);

    // Graceful power-off (PS0;) must not clobber restored FRAM user regions
    sim.catWrite("PS0;");
    sim.stepMs(300);
    const afterPowerOff = Buffer.from(sim.framBytes());
    assert.deepEqual(afterPowerOff.subarray(PROTECTED_END), effectiveTarget.subarray(PROTECTED_END));
    assert.deepEqual(afterPowerOff.subarray(0x000a, 0x0138), live.subarray(0x000a, 0x0138));

    // Cold-boot with restored FRAM and verify live CAT reflects it
    sim.powerCycle({ seedPowerOn: true });
    sim.bootToOperating();
    sim.stepMs(500);
    assert.equal(sim.cat("ID;"), "ID0650;");
    assert.equal(sim.cat("FA;"), "FA056000000;");
    assert.deepEqual(
      Buffer.from(sim.framBytes().subarray(0x5800, 0x5804)),
      Buffer.from([0x46, 0x10, 0x20, 0x30]),
    );
    assert.deepEqual(
      Buffer.from(sim.framBytes().subarray(0x05a6, 0x05ac)),
      Buffer.from([5, 0x4e, 0x31, 0x52, 0x57, 0x4a]),
    );
  }

  // 3. Dirty VFO dial before restore is detected or cleaned
  {
    sim.restore(baselineSnap);
    assert.equal(sim.cat("FA007150000;", { waitMs: 200 }), "");
    sim.turnMainDial(3);
    sim.stepMs(200);
    assert.notEqual(sim.readMainRam(DIRTY_FLAGS) & 0xc0, 0);

    const live = Buffer.from(sim.framBytes());
    const backup = Buffer.from(live);
    backup[HEADER_40M_A] = 0x02;

    const plan = await buildRestorePlan(live, backup, { regions: ["vfo"] });
    applyPlan(sim, plan);
    const effectiveTarget = Buffer.from(plan.effectiveTarget);
    assert.deepEqual(Buffer.from(sim.framBytes()), effectiveTarget);
    assert.equal(sim.cat("FA;"), "FA007150000;");
    assert.equal(sim.framBytes()[HEADER_40M_A], 0x02);
  }

  // 4. Interrupted mid-restore still boots cleanly
  {
    sim.restore(baselineSnap);
    const live = Buffer.from(sim.framBytes());
    const backup = Buffer.from(live);
    for (let i = 0; i < 16; i++) backup[0x5800 + i] = 0x10 + i;
    Buffer.concat([Buffer.from([9]), Buffer.from("CQ POTA  ", "ascii")]).copy(backup, 0x05a6);
    backup.writeUInt32BE(7_055_000, FREQ_40M_A);

    const plan = await buildRestorePlan(live, backup, { regions: ["mods", "cw_keyer", "vfo"] });
    const half = Math.max(1, Math.trunc(plan.frames.length / 2));
    const okAck = Buffer.from("A;", "ascii");
    for (const item of plan.frames.slice(0, half)) {
      const reply = sendBinaryExpect(sim, item.frame, 2);
      assert.deepEqual(reply, okAck);
    }

    const partialFram = Buffer.from(sim.framBytes());
    assert.deepEqual(partialFram.subarray(0, PROTECTED_END), live.subarray(0, PROTECTED_END));

    sim.powerCycle({ seedPowerOn: true });
    sim.bootToOperating();
    sim.stepMs(500);
    assert.equal(sim.cat("ID;"), "ID0650;");
    assert.deepEqual(
      Buffer.from(sim.framBytes().subarray(0, PROTECTED_END)),
      live.subarray(0, PROTECTED_END),
    );
  }

  console.log("PASS FRAM restore verification (4 cases)");
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-fram-restore.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  await verifyFramRestore(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
