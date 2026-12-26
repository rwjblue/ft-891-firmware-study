/** Offline unit tests for `tools/radiosim.ts` and `tools/simbuild.ts` (zero Yaesu firmware). */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  DSP_MODE_NAMES,
  FRAM_SIZE,
  Key,
  LCD_FB_SIZE,
  RadioSim,
  SimFaultError,
  lcdPixel,
  lcdRegionPopcount,
  loadRadioImages,
  loadWav96kPairs,
  renderLcdBraille,
  renderLcdHalfblocks,
  resolveKey,
} from "../tools/radiosim.ts";
import { buildElfSim, buildNapiAddon, platformCdylibSuffix, type CargoSpawnFn } from "../tools/simbuild.ts";
import {
  buildSyntheticDspBin,
  buildSyntheticDspDat,
  buildSyntheticDspUartWords,
  buildSyntheticPair,
  dspEncMvkS,
  dspEncMvkhS,
  dspEncStwD,
} from "./radiosim-fixtures.ts";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "ft891-radiosim-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function withEnv<T>(patch: Record<string, string | undefined>, fn: () => T): T {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(patch)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const [k, v] of prev) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test("LCD renderers: halfblock and braille", () => {
  const fb = Buffer.alloc(LCD_FB_SIZE);
  fb[0] = 0b00001101; // Column 0: rows 0, 2, 3
  fb[1] = 0b00000010; // Column 1: row 1

  assert.equal(lcdPixel(fb, 0, 0), true);
  assert.equal(lcdPixel(fb, 0, 1), false);
  assert.equal(lcdPixel(fb, 1, 1), true);
  assert.equal(lcdRegionPopcount(fb, 0, 0, 2, 4), 4);

  const hb = renderLcdHalfblocks(fb);
  assert.equal(hb.length, 24);
  assert.equal(hb[0].length, 160);
  assert.equal(hb[0][0], "▀");
  assert.equal(hb[0][1], "▄");
  assert.equal(hb[1][0], "█");

  const br = renderLcdBraille(fb);
  assert.equal(br.length, 12);
  assert.equal(br[0].length, 80);
  assert.equal(br[0].charCodeAt(0), 0x2800 | 0x55);
});

test("key name resolution and DSP mode names", () => {
  assert.equal(resolveKey("f"), Key.F);
  assert.equal(resolveKey("V/M"), Key.VM);
  assert.equal(resolveKey("A/B"), Key.AB);
  assert.equal(resolveKey("mode"), Key.BAND);
  assert.deepEqual(
    Array.from({ length: 10 }, (_, i) => DSP_MODE_NAMES[i]),
    ["USB", "LSB", "CW-L", "RTTY-L", "DATA-L", "AM", "FM", "CW-U", "RTTY-U", "DATA-U"],
  );
  assert.throws(() => resolveKey("not-a-key"));
});

test("mainIoShadow is separate from RAM", () => {
  const [main, panel] = buildSyntheticPair();
  const rom = Buffer.from(main);
  const writes: readonly [number, number][] = [
    [0xffff5c, 0x20],
    [0xffee51, 0xa1],
    [0xff2449, 0x8a],
  ];
  const parts: Buffer[] = writes.map(([addr, value]) => {
    const b = Buffer.alloc(8);
    b.writeUInt32BE((0x017d4800 | value) >>> 0, 0);
    b.writeUInt32BE(addr >>> 0, 4);
    return b;
  });
  parts.push(Buffer.from([0x40, 0xfe]));
  const code = Buffer.concat(parts);
  code.copy(rom, 0x400);

  using sim = new RadioSim(rom, panel);
  sim.stepMs(1);
  assert.equal(sim.mainIoShadow(0xffff5c), 0x20);
  assert.equal(sim.mainIoShadow(0xffee51), 0xa1);
  assert.equal(sim.readMainRam(0xffff5c), 0);
  assert.equal(sim.readMainRam(0xff2449), 0x8a);
  assert.equal(sim.mainIoShadow(0xff2449), 0);
  for (const badAddr of [-1, 0x1000000, 0x100ffff5c]) {
    assert.throws(() => sim.mainIoShadow(badAddr), RangeError);
  }
});

test("synthetic dual-MCU runtime, CAT, FRAM persistence, keys and encoders", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  using sim = new RadioSim(mainImg, panelImg);
  const elapsed = sim.bootToOperating({ timeoutMs: 200, pollMs: 10 });
  assert.ok(elapsed <= 50, `expected boot <= 50 ms, got ${elapsed}`);

  const st = sim.status();
  assert.equal(st.rxLed, true);
  assert.equal(st.txLed, false);
  assert.equal(st.vddDecivolts, 138);

  const dsp = sim.dspSummary();
  assert.equal(dsp.linkReady, true);
  assert.deepEqual([dsp.versionMajor, dsp.versionMinor], [2, 5]);

  const fb = sim.lcdBytes();
  assert.equal(fb.length, LCD_FB_SIZE);
  assert.equal(fb[0], 0x55);

  assert.equal(sim.cat("A;", { waitMs: 20 }), "B<");

  // FRAM persistence across powerCycle
  const fram = Buffer.from(sim.framBytes());
  assert.equal(fram.length, FRAM_SIZE);
  assert.equal(fram[0x0008], 0xa5);
  assert.equal(fram[0x000d], 0x00);
  fram[0x1234] = 0xab;
  fram[0x000d] = 0x42;
  sim.loadFram(fram);
  sim.powerCycle();
  assert.equal(sim.framBytes()[0x1234], 0xab);
  assert.equal(sim.framBytes()[0x000d], 0x42);
  sim.bootToOperating({ timeoutMs: 200, pollMs: 10 });

  // Key press/release and encoder turns
  sim.keyDown(Key.F);
  sim.stepMs(5);
  assert.equal(sim.readPanelRam(0xff2101), 0xfd);
  sim.keyUp(Key.F);
  sim.stepMs(5);
  assert.equal(sim.readPanelRam(0xff2101), 0xff);

  sim.turnMainDial(4, { stepMs: 5 });
  assert.equal(sim.readPanelRam(0xff2102), 4);
  sim.turnMulti(1, { stepMs: 5 });
  assert.equal(sim.readPanelRam(0xff2103), 0xfc);
});

test("loadRadioImages with profile path and patch.toml", () => {
  const mainImg = Buffer.alloc(0x100, 0xff);
  const panelImg = Buffer.alloc(0x100, 0xff);
  mainImg[0x10] = 0x11;

  withTempDir((td) => {
    const mp = join(td, "main.bin");
    const pp = join(td, "panel.bin");
    writeFileSync(mp, mainImg);
    writeFileSync(pp, panelImg);

    const mSha = createHash("sha256").update(mainImg).digest("hex");
    const pSha = createHash("sha256").update(panelImg).digest("hex");
    const prof = join(td, "profile.toml");
    writeFileSync(
      prof,
      `[[component]]\nboard = "MAIN"\nversion = "test"\n` +
        `name = "AH065_M_TEST.SFL"\ndecoded_bytes = ${mainImg.length}\ndecoded_sha256 = "${mSha}"\n\n` +
        `[[component]]\nboard = "PANEL"\nversion = "test"\n` +
        `name = "AH065_P_TEST.SFL"\ndecoded_bytes = ${panelImg.length}\ndecoded_sha256 = "${pSha}"\n`,
      "utf8",
    );
    const patchDir = join(td, "tiny-toml");
    mkdirSync(patchDir);
    writeFileSync(
      join(patchDir, "patch.toml"),
      `name = "Tiny TOML"\nversion = "1.0"\nnote = "synthetic test patch"\n\n` +
        `[target.main]\nrelease = "test"\n\n` +
        `[[target.main.bytes]]\naddress = 0x10\nhex = "22"\n`,
      "utf8",
    );

    const { mainBytes, panelBytes, applied } = loadRadioImages(mp, pp, [patchDir], {
      profile: prof,
    });
    assert.deepEqual(applied, ["tiny-toml"]);
    assert.equal(mainBytes[0x10], 0x22);
    assert.deepEqual(Buffer.from(panelBytes), panelImg);
  });
});

test("snapshot and restore across instances", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  let snap: Uint8Array;
  {
    using sim1 = new RadioSim(mainImg, panelImg);
    sim1.stepMs(10);
    assert.equal(sim1.status().simMs, 10);
    snap = sim1.snapshot();
    assert.ok(snap.length > 700_000);
    sim1.stepMs(15);
    assert.equal(sim1.status().simMs, 25);
    assert.equal(sim1.cat("A;", { waitMs: 20 }), "B<");
  }

  using sim2 = new RadioSim();
  assert.throws(() => sim2.restore(Buffer.from("short")), RangeError);
  assert.throws(() => sim2.readMainRamBytes(0xff2449, -1), RangeError);
  sim2.restore(snap);
  assert.equal(sim2.status().simMs, 10);
  assert.deepEqual(Buffer.from(sim2.readMainRamBytes(0xff2449, 1)), Buffer.from([138]));
  assert.equal(sim2.cat("C;", { waitMs: 20 }), "D<");
  assert.equal(sim2.status().simMs, 30);
});

test("WDT, CW key, enc3, AF pot, FC-50, ATAS, and RF scope API", () => {
  const mainRom = Buffer.alloc(0x1000, 0xff);
  const panelRom = Buffer.alloc(0x1000, 0xff);
  mainRom.writeUInt32BE(0x000400, 0);
  mainRom.writeUInt32BE(0x000500, 88 * 4);
  panelRom.writeUInt32BE(0x000400, 0);
  panelRom.writeUInt32BE(0x000500, 101 * 4);

  const mcode = Buffer.from([
    0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
    0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc,
    // Arm WDT (TCSR=0x26) + enable SCI6 TX/RX + send 0xff, 0xf0, 0x01, 0x02
    0x79, 0x00, 0xa5, 0x26, 0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,
    0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xf6, 0x12,
    0x01, 0x7d, 0x48, 0xff, 0x00, 0xff, 0xf6, 0x13,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
    0x01, 0x7d, 0x48, 0xf0, 0x00, 0xff, 0xf6, 0x13,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xf6, 0x13,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
    0x01, 0x7d, 0x48, 0x02, 0x00, 0xff, 0xf6, 0x13,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
    0x01, 0x41, 0x07, 0x00,
    // loop at 0x047c:
    0x6a, 0x28, 0x00, 0xff, 0xff, 0x41, // io_port2 -> 0xff2100
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,
    0x6a, 0x28, 0x00, 0xff, 0xfb, 0xa1, // io_porti -> 0xff2101
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x01,
    0x01, 0x80, // sleep (no kick in loop -> tests WDT timeout!)
    0x5a, 0x00, 0x04, 0x7c,
  ]);
  const pcode = Buffer.from([
    0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
    0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x4c,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xf4,
    0x01, 0x7d, 0x48, 0x08, 0x00, 0xff, 0xff, 0xbc,
    0x79, 0x00, 0xa5, 0x26, 0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,
    0x01, 0x41, 0x07, 0x00,
    // loop at 0x0434:
    0x79, 0x00, 0x5a, 0x00, 0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4, // kick PANEL WDT
    0x6a, 0x28, 0x00, 0xff, 0xfb, 0x27, // enc3 low -> 0xff2100
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0xa0, // ADC AN0
    0x6a, 0x28, 0x00, 0xff, 0xff, 0x90, // ADDRA hi -> 0xff2101
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x01,
    0x01, 0x80,
    0x5a, 0x00, 0x04, 0x34,
  ]);
  mcode.copy(mainRom, 0x0400);
  Buffer.from([0x56, 0x70]).copy(mainRom, 0x0500);
  pcode.copy(panelRom, 0x0400);
  Buffer.from([0x56, 0x70]).copy(panelRom, 0x0500);

  using sim = new RadioSim(mainRom, panelRom);
  assert.throws(() => sim.setAfPot(256), RangeError);
  assert.throws(() => sim.setFc50({ attached: true, waitMs: -1 }), RangeError);
  assert.throws(() => sim.setWdtTimeout({ mainMs: -1 }), RangeError);

  sim.setFc50({ attached: true, waitMs: 20 });
  sim.reset();
  sim.setCwKey({ dot: true, dash: false, txReq: true });
  sim.setAfPot(0xa4);
  sim.turnEnc3(3, { stepMs: 2 });

  const st = sim.status();
  assert.ok(st.mainInsns > 0);
  assert.ok(st.panelInsns > 0);
  assert.equal(st.mainWdtEnabled, true);
  assert.equal(st.panelWdtEnabled, true);
  assert.ok(st.panelWdtKicks >= 3);
  assert.equal(st.fc50Attached, true);
  assert.equal(st.fc50WaitActive, true);
  assert.equal(st.fc50CmdCount, 1);
  assert.equal(sim.readMainRam(0xff2100), ~(0x08 | 0x40) & 0xff);
  assert.equal(sim.readMainRam(0xff2101), 0xf9);
  assert.equal(sim.readPanelRam(0xff2100), 3);
  assert.equal(sim.readPanelRam(0xff2101), 0xa4);

  sim.stepMs(20);
  const st2 = sim.status();
  assert.equal(st2.fc50WaitActive, false);
  assert.equal(st2.sidetoneHz, 0);
  assert.equal(st2.rfScopeEnabled, true);
  sim.setRfScope(false);
  assert.equal(sim.status().rfScopeEnabled, false);
  sim.setRfScope(true);
  assert.equal(sim.status().rfScopeEnabled, true);

  assert.throws(() => sim.setFc50Load({ antennaSwr10: 100 }), RangeError);
  assert.throws(() => sim.setFc50Load({ tuneMs: -1 }), RangeError);
  assert.throws(() => sim.setAtas({ posUm: 500001 }), RangeError);
  assert.throws(() => sim.setAtas({ minSwr10: 9 }), RangeError);
  assert.throws(() => sim.setAtas({ coastMs: -1 }), RangeError);

  sim.setFc50Load({ antennaSwr10: 32, matchedSwr10: 11, tuneMs: 500 });
  const stFc = sim.status();
  assert.equal(stFc.fc50Swr10, 32);
  assert.equal(stFc.fc50MemCount, 0);
  assert.equal(stFc.fc50TuneCount, 0);
  assert.equal(stFc.fc50Matched, false);

  sim.setAtas({
    attached: true,
    posUm: 290000,
    minSwr10: 12,
    coastMs: 45,
    overcurrent: true,
  });
  const stAt = sim.status();
  assert.equal(stAt.atasAttached, true);
  assert.equal(stAt.atasPosUm, 290000);
  assert.equal(stAt.atasTargetUm, 290000);
  assert.equal(stAt.atasSwr10, 12);
  assert.equal(stAt.atasOvercurrent, true);
  assert.equal(stAt.atasMotorDir, 0);
  sim.setAtas({ attached: false, overcurrent: false });
  assert.equal(sim.status().atasAttached, false);

  sim.setWdtTimeout({ mainMs: 5, panelMs: 0 });
  assert.throws(
    () => sim.stepMs(20),
    (err: unknown) => {
      assert.ok(err instanceof SimFaultError);
      assert.equal(err.status.mainStatus, 5);
      assert.equal(err.status.mainWdtOverflows, 1);
      return true;
    },
  );
});

test("DVS playback wrapper, validation, stop, and snapshot/restore", () => {
  const mainRom = Buffer.alloc(0x1000, 0xff);
  const panelRom = Buffer.alloc(0x1000, 0xff);
  mainRom.writeUInt32BE(0x000400, 0);
  mainRom.writeUInt32BE(0x000500, 88 * 4);
  panelRom.writeUInt32BE(0x000400, 0);

  const mcode = Buffer.from([
    0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
    0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
    0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc,
    0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xff, 0x62,
    0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xfe, 0x92,
    // Send 0x47, 0x64, 0x21 on SCI2
    0x01, 0x7d, 0x48, 0x47, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x01, 0x7d, 0x48, 0x64, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x01, 0x7d, 0x48, 0x21, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x7a, 0x01, 0x00, 0xff, 0x21, 0x10,
    0x01, 0x41, 0x07, 0x00,
    // loop_top (0x0470):
    0x6a, 0x28, 0x00, 0xff, 0xff, 0x64,
    0x73, 0x68,
    0x47, 0x20,
    0x6a, 0x28, 0x00, 0xff, 0xff, 0x65,
    0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xff, 0x64,
    0x68, 0x98,
    0x0b, 0x01,
    0x6a, 0x28, 0x00, 0xff, 0x21, 0x00,
    0x0a, 0x08,
    0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,
    // skip_rx: check CAT RX for stop trigger
    0x6a, 0x28, 0x00, 0xff, 0xfe, 0x94,
    0x73, 0x68,
    0x47, 0x3e,
    0x6a, 0x28, 0x00, 0xff, 0xfe, 0x95,
    0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xfe, 0x94,
    // Send 0x47, 0x00, 0x01 (stop ch 1) on SCI2
    0x01, 0x7d, 0x48, 0x47, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0x63,
    0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
    // skip_cat:
    0x01, 0x80,
    0x5a, 0x00, 0x04, 0x70,
  ]);
  mcode.copy(mainRom, 0x0400);
  Buffer.from([0x56, 0x70]).copy(mainRom, 0x0500);
  Buffer.from([0x01, 0x80]).copy(panelRom, 0x0400);

  using sim = new RadioSim(mainRom, panelRom);
  assert.throws(() => sim.setDvsPlayback(-1), RangeError);
  assert.throws(() => sim.setDvsPlayback(100, 0x20), RangeError);
  assert.throws(() => sim.setDvsPlayback(100, 0, { channelDurationsMs: { 5: 100 } }), RangeError);
  assert.throws(() => sim.setDvsPlayback(100, 0, { channelDurationsMs: { 0: -5 } }), RangeError);

  const initDvs = sim.dvsState();
  assert.equal(initDvs.emptyMask, 0x1c);
  assert.deepEqual(initDvs.durationMs, [5476, 3881, 0, 0, 0]);
  sim.stepMs(100);
  assert.equal(sim.readMainRam(0xff2100), 1);
  assert.equal(sim.readMainRam(0xff2110), 0x06);
  const playingDvs = sim.dvsState();
  assert.equal(playingDvs.modeName, "PLAYING");
  assert.equal(playingDvs.activeCh, 1);
  assert.ok(playingDvs.remainingMs > 2000);

  sim.setDvsPlayback(30);
  sim.reset();
  sim.stepMs(10);
  assert.equal(sim.readMainRam(0xff2100), 1);
  const snap = sim.snapshot();
  sim.stepMs(25);
  assert.equal(sim.readMainRam(0xff2100), 3);
  assert.deepEqual(Buffer.from(sim.readMainRamBytes(0xff2110, 3)), Buffer.from([0x06, 0xc7, 0x21]));

  sim.restore(snap);
  assert.equal(sim.readMainRam(0xff2100), 1);
  sim.stepMs(25);
  assert.deepEqual(Buffer.from(sim.readMainRamBytes(0xff2110, 3)), Buffer.from([0x06, 0xc7, 0x21]));

  sim.restore(snap);
  sim.catWrite("S");
  sim.stepMs(40);
  assert.equal(sim.readMainRam(0xff2100), 2);
  assert.deepEqual(Buffer.from(sim.readMainRamBytes(0xff2110, 2)), Buffer.from([0x06, 0x06]));

  sim.setDvsPlayback(30, 1 << 1);
  sim.reset();
  sim.stepMs(20);
  assert.equal(sim.readMainRam(0xff2100), 3);
  assert.deepEqual(Buffer.from(sim.readMainRamBytes(0xff2110, 3)), Buffer.from([0x06, 0xc7, 0x41]));
});

test("Tri-MCU bin and dat UART handshake, AOT toggle, and WAV output flush", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const words = buildSyntheticDspUartWords();
  const dspBin = buildSyntheticDspBin(words);
  const dspDat = buildSyntheticDspDat(words);

  for (const useAot of [false, true]) {
    using sim = new RadioSim(mainImg, panelImg, { dspImage: dspDat, dspAot: useAot });
    sim.stepMs(5);
    const rt = sim.dspRtStatus();
    assert.equal(rt.attached, true);
    assert.ok(rt.totalCycles >= 5 * 368_640);
    assert.equal(rt.uartRxCount, 1);
    assert.equal(rt.uartTxCount, 2);
    assert.equal(rt.emifaWrites, 0);
    assert.equal(sim.readDspL2(0x11801000), 0xf0);
    assert.equal(sim.dspSummary().linkReady, true);

    sim.detachDsp();
    assert.equal(sim.dspRtStatus().attached, false);
  }

  withTempDir((tmp) => {
    const wavOut = join(tmp, "out.wav");
    {
      using sim = new RadioSim(mainImg, panelImg, {
        dspImage: dspBin,
        dspEntryPc: 0x11800400,
        dspAot: false,
        dspWavOut: wavOut,
      });
      sim.stepMs(2);
      assert.equal(sim.dspRtStatus().attached, true);
      assert.equal(sim.readDspL2(0x11801000), 0xf0);
    }
    assert.equal(existsSync(wavOut), true);
    assert.equal(readFileSync(wavOut).subarray(0, 4).toString("ascii"), "RIFF");
  });
});

test("Tri-MCU DVS guard trips SimFaultError", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const dvsWords = [
    dspEncMvkS(0x0000, 0, 1),
    dspEncMvkhS(0x6200, 0, 1),
    dspEncMvkS(0x00aa, 0, 0),
    dspEncStwD(0, 0, 0, 1, 0),
    0x0001e000, // IDLE
  ];
  const dspDat = buildSyntheticDspDat(dvsWords);
  using sim = new RadioSim(mainImg, panelImg, { dspImage: dspDat, dspAot: false });
  assert.throws(() => sim.stepMs(1), SimFaultError);
  const rt = sim.dspRtStatus();
  assert.equal(rt.dvsGuardTrip, 2);
  assert.equal(rt.emifaWrites, 1);
});

test("Tri-MCU snapshot and restore explicitly rejected", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const dspDat = buildSyntheticDspDat(buildSyntheticDspUartWords());
  let dualSnap: Uint8Array;
  {
    using dual = new RadioSim(mainImg, panelImg);
    dualSnap = dual.snapshot();
  }

  using tri = new RadioSim(mainImg, panelImg, { dspImage: dspDat, dspAot: false });
  tri.stepMs(1);
  assert.throws(() => tri.snapshot(), /Tri-MCU/);
  assert.throws(() => tri.restore(dualSnap), /Tri-MCU/);
});

test("Tri-MCU repeated WAV flush preserves captured audio", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const dspDat = buildSyntheticDspDat(buildSyntheticDspUartWords());
  const batch0 = [0x100000, -0x100000, 0x200000, -0x200000];
  const batch1 = [0x300000, -0x300000];
  const pending = [...batch0];

  withTempDir((tmp) => {
    const wavOut = join(tmp, "repeated.wav");
    {
      using sim = new RadioSim(mainImg, panelImg, {
        dspImage: dspDat,
        dspAot: false,
        dspWavOut: wavOut,
        dspWavBits: 24,
        dspWavOutStereo: true,
      });
      sim.drainDspAudioTxPcm = () => {
        const out = Int32Array.from(pending);
        pending.length = 0;
        return out;
      };
      assert.equal(sim.flushDspWavOut(), 2);
      assert.equal(sim.flushDspWavOut(), 0);
      assert.deepEqual(loadWav96kPairs(wavOut), batch0);
      pending.push(...batch1);
      assert.equal(sim.flushDspWavOut(), 1);
      assert.deepEqual(loadWav96kPairs(wavOut), [...batch0, ...batch1]);
    }
    assert.deepEqual(loadWav96kPairs(wavOut), [...batch0, ...batch1]);
  });
});

test("simbuild backend validation, missing dir, and Cargo JSON artifact resolution", () => {
  withEnv({ FT891_SIM_BACKEND: "bogus", FT891_SIM_NAPI_PATH: undefined }, () => {
    assert.throws(() => buildNapiAddon(), /unsupported FT891_SIM_BACKEND/);
    assert.throws(() => buildElfSim(), /unsupported FT891_SIM_BACKEND/);
  });

  withTempDir((emptyDir) => {
    withEnv(
      { FT891_SIM_BACKEND: "rust", FT891_SIM_DIR: emptyDir, FT891_SIM_NAPI_PATH: undefined },
      () => {
        assert.throws(() => buildNapiAddon(), /ft891-sim checkout/);
        assert.throws(() => buildElfSim(), /ft891-sim checkout/);
      },
    );
  });

  withTempDir((root) => {
    const simDir = join(root, "ft891-sim");
    mkdirSync(simDir);
    writeFileSync(join(simDir, "Cargo.toml"), "[workspace]\n", "utf8");
    const customTarget = join(root, "custom-target");
    const relDir = join(customTarget, "aarch64-apple-darwin", "release");
    mkdirSync(relDir, { recursive: true });

    const suffix = platformCdylibSuffix();
    const libName =
      process.platform === "win32" ? `ft891_sim_napi${suffix}` : `libft891_sim_napi${suffix}`;
    const exeSuffix = process.platform === "win32" ? ".exe" : "";
    const expectedCdylib = resolve(relDir, libName);
    const expectedNode = resolve(relDir, "ft891sim.node");
    const expectedElf = resolve(relDir, `h8sx-elf-run${exeSuffix}`);
    writeFileSync(expectedCdylib, Buffer.from("stub-napi"));
    writeFileSync(expectedElf, Buffer.from("stub-elf"));

    const seenCmds: string[][] = [];
    const fakeSpawn: CargoSpawnFn = (cmd, args) => {
      seenCmds.push([cmd, ...args]);
      const msg = args.includes("ft891-sim-napi")
        ? {
            reason: "compiler-artifact",
            target: { name: "ft891_sim_napi", kind: ["cdylib"] },
            filenames: [expectedCdylib],
            executable: null,
          }
        : {
            reason: "compiler-artifact",
            target: { name: "h8sx-elf-run", kind: ["bin"] },
            filenames: [expectedElf],
            executable: expectedElf,
          };
      return { status: 0, stdout: `${JSON.stringify(msg)}\n`, stderr: "" };
    };

    withEnv(
      {
        FT891_SIM_BACKEND: "rust",
        FT891_SIM_DIR: simDir,
        FT891_SIM_NAPI_PATH: undefined,
        CARGO_TARGET_DIR: customTarget,
        CARGO: "cargo",
      },
      () => {
        assert.equal(buildNapiAddon({ spawn: fakeSpawn }), expectedNode);
        assert.equal(existsSync(expectedNode), true);
        assert.equal(buildElfSim({ spawn: fakeSpawn }), expectedElf);
      },
    );

    assert.equal(seenCmds.length, 2);
    for (const cmd of seenCmds) {
      assert.ok(cmd.includes("--message-format=json"));
      const idx = cmd.indexOf("--target-dir");
      assert.ok(idx >= 0);
      assert.equal(cmd[idx + 1], resolve(customTarget));
    }
  });

  withEnv(
    {
      FT891_SIM_BACKEND: "rust",
      FT891_SIM_DIR: undefined,
      FT891_SIM_NAPI_PATH: undefined,
      FT891_SIM_BIN_DIR: undefined,
    },
    () => {
      const addonPath = buildNapiAddon();
      assert.ok(existsSync(addonPath), `expected prebuilt addon at ${addonPath}`);
      assert.match(addonPath, /@rwjblue\/ft891-sim-.*ft891sim\.node$/);
      const elfPath = buildElfSim();
      assert.ok(existsSync(elfPath), `expected prebuilt h8sx-elf-run at ${elfPath}`);
      assert.match(elfPath, /@rwjblue\/ft891-sim-.*h8sx-elf-run/);
    },
  );
});
