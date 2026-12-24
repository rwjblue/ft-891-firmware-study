/**
 * Stock MAIN 01-10 / PANEL 01-01 CAT requests vs. DSP control commands, not audio.
 *
 * Run from the study root: node sim/tests/verify-mode-selection.ts DECODED_DIR
 */

import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { RadioSim, type DspCmd } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

const OPERATING_MODE = 0xff2070;
const DSP_LAST_RX_MODE = 0xff2d3b;
const DSP_MODE_CODE_TABLE = 0x1fea6;
const PORT_D = 0xffff5c;
const PORT_D_DIRECTION = 0xfffb8c;
const PORT_M = 0xffee51;
const SYNTH_CHANGE_FLAGS = 0xff2014;
const BAND_CHANGE_PULSE_TIMER = 0xff23d3;
const AM_SELECT = 0x10;
const FM_SELECT = 0x20;
const ATT_IPO_MASK = 0xc0;

export function verifyModeSelection(mainImg: Uint8Array, panelImg: Uint8Array): void {
  using sim = new RadioSim(mainImg, panelImg);
  sim.bootToOperating();
  sim.stepMs(200);
  assert.ok(sim.dspSummary().linkReady, "DSP link not ready after boot");
  const baseline = sim.snapshot();

  const reset = () => {
    sim.restore(baseline);
    assert.ok(sim.dspSummary().linkReady);
  };

  const setMenu = (menu: string, value: number) => {
    assert.equal(sim.cat(`EX${menu}${value};`, { waitMs: 200 }), "");
    assert.equal(sim.cat(`EX${menu};`), `EX${menu}${value};`);
  };

  const commandsSince = (start: number): DspCmd[] => {
    const count = sim.dspSummary().cmdCount - start;
    const log = sim.dspLog();
    assert.ok(count >= 0, `negative command delta ${count}`);
    assert.ok(count <= log.length, "DSP command history lost");
    return log.slice(log.length - count);
  };

  const checkMode = (md: string, requested: number, effective: number): DspCmd[] => {
    const before = sim.dspSummary();
    assert.equal(sim.cat(`MD0${md};`, { waitMs: 200 }), "");
    assert.equal(sim.cat("MD0;"), `MD0${md};`);
    assert.equal(sim.readMainRam(OPERATING_MODE) & 0x0f, requested);
    const code = mainImg[DSP_MODE_CODE_TABLE + effective];
    assert.equal(sim.readMainRam(DSP_LAST_RX_MODE), code);
    const dsp = sim.dspSummary();
    assert.equal(dsp.rxMode, code);
    const commands = commandsSince(before.cmdCount);
    const modes = commands.filter((c) => c.op === 0x31).map((c) => c.arg);
    if (before.rxMode !== code) {
      assert.ok(modes.length > 0, "missing RX mode change");
    }
    assert.deepEqual(
      modes,
      Array.from({ length: modes.length }, () => code),
    );
    return commands;
  };

  const checkModePins = (md: string) => {
    const mask = AM_SELECT | FM_SELECT;
    const expected: Record<string, number> = {
      "4": FM_SELECT,
      B: FM_SELECT,
      "5": AM_SELECT,
      D: AM_SELECT,
    };
    assert.equal(sim.mainIoShadow(PORT_D_DIRECTION) & mask, mask);
    assert.equal(sim.mainIoShadow(PORT_D) & mask, expected[md] ?? 0);
  };

  // 1. Auto BFO boundaries
  reset();
  assert.equal(sim.cat("EX1107;"), "EX11072;");
  for (const hz of [4_999_999, 5_000_000, 5_499_999, 5_500_000, 7_000_000, 9_999_999, 10_000_000]) {
    const fa = `FA${String(hz).padStart(9, "0")};`;
    assert.equal(sim.cat(fa, { waitMs: 200 }), "");
    const usb = (hz >= 5_000_000 && hz < 5_500_000) || hz >= 10_000_000;
    checkMode("1", 0, Number(usb));
    checkMode("2", 1, Number(usb));
    assert.equal(sim.cat("FA;"), fa);
    assert.equal(sim.dspSummary().rxModeName, usb ? "USB" : "LSB");
  }
  setMenu("0707", 2);
  assert.equal(sim.cat("MD03;", { waitMs: 200 }), "");
  for (const hz of [5_000_000, 9_999_999, 10_000_000]) {
    const fa = `FA${String(hz).padStart(9, "0")};`;
    assert.equal(sim.cat(fa, { waitMs: 200 }), "");
    const effective = hz >= 10_000_000 ? 2 : 3;
    checkMode("3", 2, effective);
    checkMode("7", 3, effective);
    assert.equal(sim.cat("FA;"), fa);
  }

  // 2. Fixed BFO and RTTY RX polarity
  reset();
  const pairs: readonly [string, string, number, string, number][] = [
    ["1107", "2", 1, "1", 0],
    ["0707", "3", 2, "7", 3],
    ["0812", "C", 9, "8", 8],
    ["1011", "9", 7, "6", 6],
  ];
  for (const [menu, usbMd, usbId, lsbMd, lsbId] of pairs) {
    for (const [value, effective] of [
      [0, usbId],
      [1, lsbId],
    ] as const) {
      setMenu(menu, value);
      checkMode(usbMd, usbId, effective);
      checkMode(lsbMd, lsbId, effective);
    }
  }
  setMenu("1011", 1);
  setMenu("1007", 1);
  checkMode("9", 7, 6);
  setMenu("1006", 1);
  checkMode("6", 6, 7);
  checkMode("9", 7, 7);

  // 3. Passband menu and mic PTT
  reset();
  const txCmds = (start: number) =>
    commandsSince(start)
      .filter((c) => c.op === 0x10 || c.op === 0x51 || c.op === 0x52 || c.op === 0x55)
      .map((c) => [c.op, c.arg]);

  assert.equal(sim.cat("EX1109;"), "EX11093;");
  for (const value of [0, 1, 2, 3, 4, 4, 1]) {
    const before = sim.dspSummary().cmdCount;
    setMenu("1109", value);
    assert.deepEqual(txCmds(before), [[0x55, value]]);
  }
  for (let value = 5; value < 10; value++) {
    const before = sim.dspSummary().cmdCount;
    assert.equal(sim.cat(`EX1109${value};`, { waitMs: 180 }), "?;");
    assert.equal(sim.cat("EX1109;"), "EX11091;");
    assert.deepEqual(txCmds(before), []);
  }
  setMenu("1109", 4);

  const pttCases: readonly [string, number, number | null][] = [
    ["2", 1, 4],
    ["1", 1, 4],
    ["3", 7, 3],
    ["7", 7, 3],
    ["5", 5, 2],
    ["4", 5, null],
    ["B", 5, null],
    ["D", 5, 2],
    ["C", 9, 3],
    ["6", 8, 3],
    ["9", 8, 3],
    ["1", 1, 4],
  ];
  for (const [md, expectedMode, selector] of pttCases) {
    const beforeCmd = sim.dspSummary().cmdCount;
    assert.equal(sim.cat(`MD0${md};`, { waitMs: 200 }), "");
    assert.equal(sim.cat("MD0;"), `MD0${md};`);
    assert.deepEqual(txCmds(beforeCmd), []);
    checkModePins(md);
    const before = sim.dspSummary();
    const expected: Array<[number, number]> = [];
    if (before.txMode !== expectedMode) expected.push([0x51, expectedMode]);
    if (selector !== null) expected.push([0x55, selector]);
    sim.setPtt({ mic: true });
    sim.stepMs(230);
    assert.deepEqual(txCmds(before.cmdCount), [...expected, [0x10, 1]]);
    assert.equal(sim.dspSummary().txMode, expectedMode);
    checkModePins(md);
    const beforeRel = sim.dspSummary().cmdCount;
    sim.setPtt();
    sim.stepMs(230);
    assert.deepEqual(txCmds(beforeRel), [[0x10, 0]]);
    checkModePins(md);
  }

  // 4. AM/FM share mode code, not width command
  reset();
  const amFmCases: readonly [string, number, number][] = [
    ["4", 5, 0x38],
    ["5", 4, 0x37],
    ["B", 5, 0x38],
    ["D", 4, 0x37],
  ];
  for (const [md, mode, widthOp] of amFmCases) {
    const commands = checkMode(md, mode, mode);
    checkModePins(md);
    const dsp = sim.dspSummary();
    assert.equal(dsp.rxMode, 5);
    const modes = commands.filter((c) => c.op === 0x31).map((c) => c.arg);
    assert.deepEqual(modes, md === "4" ? [5] : []);
    const widths = commands
      .filter((c) => c.op === 0x37 || c.op === 0x38)
      .map((c) => [c.op, c.arg]);
    assert.deepEqual(widths, [[widthOp, dsp.widthCode[widthOp - 0x32]]]);
  }

  // 5. ATT/IPO Port D truth table + PM2 blanking pulse
  reset();
  assert.equal(sim.mainIoShadow(PORT_D_DIRECTION) & ATT_IPO_MASK, ATT_IPO_MASK);
  const attCases: readonly [string, string, number, number][] = [
    ["RA00;", "PA01;", 0x80, 1],
    ["RA00;", "PA00;", 0xc0, 3],
    ["RA01;", "PA01;", 0xc0, 3],
    ["RA01;", "PA00;", 0x40, 2],
  ];
  for (const [raCmd, paCmd, expectedPd, expectedCache] of attCases) {
    assert.equal(sim.cat(raCmd, { waitMs: 120 }), "");
    assert.equal(sim.cat(paCmd, { waitMs: 120 }), "");
    assert.equal(sim.cat("RA0;"), raCmd);
    assert.equal(sim.cat("PA0;"), paCmd);
    assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, expectedPd);
    assert.equal(sim.readMainRam(SYNTH_CHANGE_FLAGS) & 0x03, expectedCache);
  }

  for (const cmd of ["FA014200000;", "MD02;", "RA00;", "PA00;", "SV;"]) {
    assert.equal(sim.cat(cmd, { waitMs: 150 }), "");
  }
  for (const cmd of ["FA014200000;", "MD02;", "RA01;", "PA01;"]) {
    assert.equal(sim.cat(cmd, { waitMs: 150 }), "");
  }
  sim.stepMs(50);
  assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, 0xc0);
  assert.equal(sim.readMainRam(BAND_CHANGE_PULSE_TIMER), 0);
  assert.equal(sim.mainIoShadow(PORT_M) & 0x04, 0);

  const swapAndCheckPulse = (): boolean => {
    assert.equal(sim.cat("SV;", { waitMs: 5 }), "");
    let sawPulse = false;
    for (let i = 0; i < 30; i++) {
      sim.stepMs(1);
      if (
        sim.readMainRam(BAND_CHANGE_PULSE_TIMER) !== 0 ||
        (sim.mainIoShadow(PORT_M) & 0x04) !== 0
      ) {
        sawPulse = true;
      }
    }
    return sawPulse;
  };

  assert.equal(swapAndCheckPulse(), false, "ATT-only -> IPO-only should not fire PM2 in stock");
  assert.equal(sim.cat("RA0;"), "RA00;");
  assert.equal(sim.cat("PA0;"), "PA00;");
  assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, 0xc0);

  assert.equal(swapAndCheckPulse(), false, "IPO-only -> ATT-only should not fire PM2 in stock");
  assert.equal(sim.cat("RA0;"), "RA01;");
  assert.equal(sim.cat("PA0;"), "PA01;");
  assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, 0xc0);

  for (const cmd of ["RA00;", "PA01;"]) {
    assert.equal(sim.cat(cmd, { waitMs: 150 }), "");
  }
  sim.stepMs(50);
  assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, 0x80);
  assert.equal(swapAndCheckPulse(), true, "normal RX -> IPO-only should fire PM2 in stock");
  assert.equal(sim.mainIoShadow(PORT_D) & ATT_IPO_MASK, 0xc0);

  console.log("PASS mode selection verification (5 cases)");
}

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  const folder = argv.find((a) => !a.startsWith("-"));
  if (!folder || argv.includes("-h") || argv.includes("--help")) {
    console.log("usage: node sim/tests/verify-mode-selection.ts DECODED_DIR");
    return folder ? 0 : 2;
  }
  const mainImg = readStockDecoded(join(folder, "AH065_M_V0110.bin"), "MAIN");
  const panelImg = readStockDecoded(join(folder, "AH065_P_V0101.bin"), "PANEL");
  verifyModeSelection(mainImg, panelImg);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main();
}
