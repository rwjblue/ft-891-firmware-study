/** Offline synthetic dual-MCU & FRAM observer tests for `tools/radiosim.ts` + `tools/simobserver.ts`. */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FLASH_SIZE,
  OBS_ABI_VERSION,
  OBS_BOARD_MAIN,
  OBS_BOARD_PANEL,
  OBS_FRAM_FLAG_BP_BLOCKED,
  OBS_FRAM_FLAG_COMMITTED,
  OBS_FRAM_FLAG_PARTIAL,
  OBS_WATCH_CONTROL,
  OBS_WATCH_CONTROL_ALL,
  OBS_WATCH_DEST,
  OBS_WATCH_EXC,
  OBS_WATCH_ORIGIN,
  OBS_WATCH_VECTOR,
  OBS_WATCH_WRITE,
  RadioSim,
  SimFaultError,
  SimObserverError,
  type ObsRule,
} from "../tools/radiosim.ts";
import { BoardExecutionTracker, TrackerViolation } from "../tools/simobserver.ts";

function movLImm(reg: number, val: number): Buffer {
  const b = Buffer.alloc(6);
  b.writeUInt16BE(0x7a00 | (reg & 7), 0);
  b.writeUInt32BE(val >>> 0, 2);
  return b;
}

function movBImm(reg: number, val: number): Buffer {
  return Buffer.from([0xf0 | (reg & 0xf), val & 0xff]);
}

function movBStore32(reg: number, addr: number): Buffer {
  const b = Buffer.alloc(6);
  b.writeUInt16BE(0x6aa0 | (reg & 0xf), 0);
  b.writeUInt32BE(addr & 0x00ffffff, 2);
  return b;
}

function jsr24(addr: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE((0x5e000000 | (addr & 0x00ffffff)) >>> 0, 0);
  return b;
}

function jmp24(addr: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE((0x5a000000 | (addr & 0x00ffffff)) >>> 0, 0);
  return b;
}

function rts(): Buffer {
  return Buffer.from([0x54, 0x70]);
}

function rte(): Buffer {
  return Buffer.from([0x56, 0x70]);
}

function sleepInsn(): Buffer {
  return Buffer.from([0x01, 0x80]);
}

function makeFlash(
  resetPc: number,
  chunks: readonly [number, Buffer][],
  vectors?: Readonly<Record<number, number>>,
): Buffer {
  const buf = Buffer.alloc(FLASH_SIZE, 0xff);
  buf.writeUInt32BE(resetPc >>> 0, 0);
  if (vectors) {
    for (const [vecNum, target] of Object.entries(vectors)) {
      buf.writeUInt32BE(target >>> 0, Number(vecNum) * 4);
    }
  }
  for (const [addr, data] of chunks) {
    data.copy(buf, addr);
  }
  return buf;
}

function idleFlash(): Buffer {
  return makeFlash(0x000200, [[0x000200, Buffer.concat([movLImm(7, 0x00ffc000), sleepInsn()])]]);
}

function emitFramSpiByte(val: number, wpBit = 0x04): Buffer {
  const parts: Buffer[] = [];
  for (let bit = 7; bit >= 0; bit--) {
    const mosi = (val >> bit) & 1 ? 0x02 : 0x00;
    parts.push(movBImm(8, wpBit | mosi), movBStore32(8, 0xffff5e));
    parts.push(movBImm(8, 0x08 | wpBit | mosi), movBStore32(8, 0xffff5e));
  }
  return Buffer.concat(parts);
}

function emitFramCs(high: boolean, wpBit = 0x04): Buffer {
  const val = (high ? 0x01 : 0x00) | 0x08 | wpBit;
  return Buffer.concat([movBImm(8, val), movBStore32(8, 0xffff5e)]);
}

test("MAIN and PANEL dual-MCU nested calls, tail transfer, and off/on parity", () => {
  const mainEntry = 0x000200;
  const outerPc = 0x000400;
  const innerPc = 0x000500;
  const tailPc = 0x000600;

  const mainProg = Buffer.concat([movLImm(7, 0x00ffc000), jsr24(outerPc), sleepInsn()]);
  const outerPrefix = Buffer.concat([movBImm(8, 0x11), movBStore32(8, 0xff3000), jsr24(innerPc)]);
  const outerTailJmpPc = outerPc + outerPrefix.length;
  const outerProg = Buffer.concat([outerPrefix, jmp24(tailPc)]);
  const innerProg = Buffer.concat([movBImm(8, 0x22), movBStore32(8, 0xff3001), rts()]);
  const tailProg = Buffer.concat([movBImm(8, 0x33), movBStore32(8, 0xff3002), rts()]);
  const mainImg = makeFlash(mainEntry, [
    [mainEntry, mainProg],
    [outerPc, outerProg],
    [innerPc, innerProg],
    [tailPc, tailProg],
  ]);

  const panelEntry = 0x000200;
  const panelHelper = 0x000400;
  const panelProg = Buffer.concat([movLImm(7, 0x00ffc000), jsr24(panelHelper), sleepInsn()]);
  const panelHelperProg = Buffer.concat([movBImm(8, 0xa5), movBStore32(8, 0xff24f6), rts()]);
  const panelImg = makeFlash(panelEntry, [
    [panelEntry, panelProg],
    [panelHelper, panelHelperProg],
  ]);

  let stOff;
  let ramOff: Uint8Array;
  let lcdOff: Uint8Array;
  {
    using simOff = new RadioSim(mainImg, panelImg);
    simOff.stepMs(1);
    stOff = simOff.status();
    ramOff = simOff.readMainRamBytes(0xff3000, 4);
    lcdOff = simOff.lcdBytes();
  }

  const rules: ObsRule[] = [
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3004 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL_ALL },
    { board: OBS_BOARD_PANEL, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff24f6, hi: 0xff24f8 },
    { board: OBS_BOARD_PANEL, flags: OBS_WATCH_CONTROL_ALL },
  ];

  let obsSt;
  let events;
  let stOn;
  let ramOn: Uint8Array;
  let lcdOn: Uint8Array;
  {
    using simOn = new RadioSim(mainImg, panelImg);
    simOn.enableObserver(rules, { maxEvents: 256 });
    simOn.stepMs(1);
    obsSt = simOn.observerStatus();
    events = simOn.drainObserverEvents();
    stOn = simOn.status();
    ramOn = simOn.readMainRamBytes(0xff3000, 4);
    lcdOn = simOn.lcdBytes();
  }

  assert.equal(stOff.mainInsns, stOn.mainInsns);
  assert.equal(stOff.panelInsns, stOn.panelInsns);
  assert.equal(stOff.lcdWriteCount, stOn.lcdWriteCount);
  assert.deepEqual(Buffer.from(ramOff), Buffer.from([0x11, 0x22, 0x33, 0x00]));
  assert.deepEqual(Buffer.from(ramOff), Buffer.from(ramOn));
  assert.deepEqual(Buffer.from(lcdOff), Buffer.from(lcdOn));

  assert.equal(obsSt.version, OBS_ABI_VERSION);
  assert.equal(obsSt.epoch, 1);
  assert.equal(obsSt.dropped, 0);
  assert.equal(obsSt.overflow, false);
  assert.equal(obsSt.emitted, events.length);
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i),
  );
  assert.deepEqual(new Set(events.map((e) => e.board)), new Set(["main", "panel"]));

  const mainActor = (pc: number): string | null => {
    if (pc >= outerPc && pc < innerPc) return "outer";
    if (pc >= innerPc && pc < tailPc) return "inner";
    if (pc >= tailPc && pc < tailPc + 0x100) return "tail";
    return null;
  };

  const tracker = new BoardExecutionTracker({
    board: "main",
    resolveActor: mainActor,
    permittedTailEdges: [[outerTailJmpPc, tailPc]],
  });
  let sawInnerNoInherit = false;
  let sawTailNoInherit = false;
  for (const ev of events) {
    tracker.feed(ev);
    if (ev.board === "main" && ev.kind === "call" && ev.addr === outerPc) {
      tracker.grantPermission("lease:outer");
      assert.equal(tracker.activePermissions.has("lease:outer"), true);
    } else if (ev.board === "main" && ev.kind === "call" && ev.addr === innerPc) {
      assert.equal(tracker.activePermissions.size, 0);
      sawInnerNoInherit = true;
    } else if (ev.board === "main" && ev.kind === "jump" && ev.addr === tailPc) {
      assert.equal(tracker.activePermissions.size, 0);
      assert.equal(tracker.activeFrame?.actor, "tail");
      sawTailNoInherit = true;
    }
  }

  assert.equal(sawInnerNoInherit, true);
  assert.equal(sawTailNoInherit, true);
  assert.equal(tracker.frames.length, 0);
  assert.equal(tracker.completed.length, 2);
  assert.equal(tracker.completed[0].actor, "inner");
  assert.equal(tracker.completed[1].actor, "tail");
  assert.deepEqual(tracker.completed[1].tailHistory, [[outerTailJmpPc, tailPc]]);
});

test("IRQ service steps: fg suspension, budget exclusion, stack headroom, and ISR guard", () => {
  const mainEntry = 0x000200;
  const fgWork = 0x000400;
  const isrPc = 0x000600;
  const fgOnlySvc = 0x000700;

  const mainProg = Buffer.concat([
    movLImm(7, 0x00ffc000),
    movBImm(8, 0x01),
    movBStore32(8, 0xffffbc), // TSTR = 1
    movBStore32(8, 0xffffc4), // TIER_0 = 1
    Buffer.from([0x06, 0x7f]), // andc #0x7f, ccr
    jsr24(fgWork),
    sleepInsn(),
    Buffer.from([0x40, 0xfc]), // bra -4
  ]);
  const fgProg = Buffer.concat([
    Buffer.from([0x79, 0x00, 0x1b, 0x58]), // mov.w #7000, r0
    Buffer.from([0x1b, 0x50]), // dec.w #1, r0
    Buffer.from([0x46, 0xfc]), // bne -4
    rts(),
  ]);
  const isrGood = Buffer.concat([
    Buffer.from([0x01, 0x10, 0x6d, 0xf0]), // stm.l er0-er1, @-er7
    movBImm(8, 0x77),
    movBStore32(8, 0xff3010),
    Buffer.alloc(32, 0), // 16 nops
    Buffer.from([0x01, 0x10, 0x6d, 0x71]), // ldm.l @er7+, er0-er1
    rte(),
  ]);
  const mainImg = makeFlash(
    mainEntry,
    [
      [mainEntry, mainProg],
      [fgWork, fgProg],
      [isrPc, isrGood],
    ],
    { 88: isrPc },
  );

  const rules: ObsRule[] = [
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3010, hi: 0xff3012 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_EXC, lo: 0xffbf00, hi: 0xffc000 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_VECTOR, lo: 88 * 4, hi: 89 * 4 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_ORIGIN | OBS_WATCH_WRITE, lo: isrPc, hi: isrPc + 0x80 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: fgWork, hi: isrPc + 0x100 },
    { board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: mainEntry, hi: mainEntry + 0x40 },
  ];

  let events;
  {
    using sim = new RadioSim(mainImg, idleFlash());
    sim.enableObserver(rules, { maxEvents: 4096 });
    sim.stepMs(2);
    events = sim.drainObserverEvents();
  }

  const tracker = new BoardExecutionTracker({
    board: "main",
    resolveActor: (pc) =>
      pc >= fgWork && pc < isrPc ? "fg_work" : pc >= isrPc && pc < fgOnlySvc ? "isr" : null,
    foregroundOnlyEntries: [fgOnlySvc],
  });
  let sawIrq = false;
  let sawSuspended = false;
  let sawRestored = false;
  for (const ev of events) {
    tracker.feed(ev);
    if (ev.kind === "call" && ev.addr === fgWork) {
      tracker.grantPermission("fg:active");
    } else if (ev.kind === "irq") {
      sawIrq = true;
      assert.equal(tracker.activePermissions.size, 0);
      sawSuspended = true;
    } else if (ev.kind === "rte" && sawIrq) {
      assert.equal(tracker.activePermissions.has("fg:active"), true);
      sawRestored = true;
    }
  }

  assert.equal(sawIrq && sawSuspended && sawRestored, true);
  assert.equal(
    events.some((ev) => ev.kind === "vector_read" && ev.addr === 88 * 4 && ev.value === isrPc),
    true,
  );
  assert.equal(tracker.completed.length, 1);
  const fgDone = tracker.completed[0];
  assert.equal(fgDone.actor, "fg_work");
  assert.ok(fgDone.fgInsns < fgDone.totalInsns);
  assert.equal(fgDone.fgInsns, 14002);
  assert.equal(fgDone.maxStackBytes, 16);

  // Negative test: ISR calling foreground-only service MUST be forbidden
  const isrBad = Buffer.concat([jsr24(fgOnlySvc), rte()]);
  const badImg = makeFlash(
    mainEntry,
    [
      [mainEntry, mainProg],
      [fgWork, fgProg],
      [isrPc, isrBad],
      [fgOnlySvc, rts()],
    ],
    { 88: isrPc },
  );
  let badEvents;
  {
    using sim = new RadioSim(badImg, idleFlash());
    sim.enableObserver(
      [
        { board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: fgWork, hi: fgOnlySvc + 0x20 },
        { board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: mainEntry, hi: mainEntry + 0x40 },
      ],
      { maxEvents: 4096 },
    );
    sim.stepMs(2);
    badEvents = sim.drainObserverEvents();
  }
  const badTracker = new BoardExecutionTracker({
    board: "main",
    foregroundOnlyEntries: [fgOnlySvc],
  });
  assert.throws(
    () => badTracker.feedAll(badEvents),
    (err: unknown) => err instanceof TrackerViolation && err.rule === "isr.foreground_only",
  );

  // Filtered control stream watching only an ISR-called helper
  const isrHelper = 0x000720;
  const helperImg = makeFlash(
    mainEntry,
    [
      [mainEntry, mainProg],
      [fgWork, fgProg],
      [isrPc, Buffer.concat([jsr24(isrHelper), rte()])],
      [isrHelper, rts()],
    ],
    { 88: isrPc },
  );
  let filteredEvents;
  {
    using sim = new RadioSim(helperImg, idleFlash());
    sim.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: isrHelper, hi: isrHelper + 0x10 }],
      { maxEvents: 256 },
    );
    sim.stepMs(2);
    filteredEvents = sim.drainObserverEvents();
  }
  assert.equal(
    filteredEvents.some((ev) => ev.kind === "irq" || ev.kind === "rte"),
    false,
  );
  const ftracker = new BoardExecutionTracker({
    board: "main",
    resolveActor: (pc) => (pc === isrHelper ? "isr_helper" : null),
  });
  let granted = false;
  for (const ev of filteredEvents) {
    ftracker.feed(ev);
    if (ev.kind === "call" && ev.addr === isrHelper) {
      assert.equal(ftracker.irqDepth, 1);
      assert.notEqual(ftracker.activeFrame, null);
      ftracker.grantPermission("isr:helper");
      assert.equal(ftracker.activePermissions.has("isr:helper"), true);
      granted = true;
    }
  }
  assert.equal(granted, true);
  assert.equal(ftracker.completed.length, 1);
  assert.equal(ftracker.completed[0].irqDepth, 1);
});

test("FRAM SPI attempts, commits, protections, and partial transactions", () => {
  const entry = 0x000200;
  const parts: Buffer[] = [movLImm(7, 0x00ffc000)];
  let pos = parts[0].length;
  const push = (...bufs: Buffer[]) => {
    for (const b of bufs) {
      parts.push(b);
      pos += b.length;
    }
  };

  // 1) Blocked WRITE at 0x0200 while BP=11
  const tx1Pc = entry + pos;
  push(
    emitFramCs(false),
    emitFramSpiByte(0x02),
    emitFramSpiByte(0x02),
    emitFramSpiByte(0x00),
    emitFramSpiByte(0x5a),
    emitFramCs(true),
  );
  // 2) Unlock: WREN + WRSR(0x00)
  push(
    emitFramCs(false),
    emitFramSpiByte(0x06),
    emitFramSpiByte(0x01),
    emitFramSpiByte(0x00),
    emitFramCs(true),
  );
  // 3) Committed WRITE at 0x0200 = 0x5A
  const tx3Pc = entry + pos;
  push(
    emitFramCs(false),
    emitFramSpiByte(0x02),
    emitFramSpiByte(0x02),
    emitFramSpiByte(0x00),
    emitFramSpiByte(0x5a),
    emitFramCs(true),
  );
  // 4) READ at 0x0200
  push(
    emitFramCs(false),
    emitFramSpiByte(0x03),
    emitFramSpiByte(0x02),
    emitFramSpiByte(0x00),
    emitFramSpiByte(0x00),
    emitFramCs(true),
  );
  // 5) Partial aborted WRITE
  const tx5Pc = entry + pos;
  push(emitFramCs(false), emitFramSpiByte(0x02), emitFramSpiByte(0x04), emitFramCs(true));
  push(sleepInsn());

  const mainImg = makeFlash(entry, [[entry, Buffer.concat(parts)]]);

  let framOff: Uint8Array;
  let stOff;
  {
    using simOff = new RadioSim(mainImg, idleFlash());
    simOff.stepMs(2);
    framOff = simOff.framBytes();
    stOff = simOff.status();
  }

  let events;
  let framOn: Uint8Array;
  let stOn;
  {
    using simOn = new RadioSim(mainImg, idleFlash());
    simOn.enableObserver([], { maxEvents: 256, observeFram: true });
    simOn.stepMs(2);
    events = simOn.drainObserverEvents();
    framOn = simOn.framBytes();
    stOn = simOn.status();
  }

  assert.deepEqual(Buffer.from(framOff), Buffer.from(framOn));
  assert.equal(framOn[0x0200], 0x5a);
  assert.equal(stOff.framWriteCount, 1);
  assert.equal(stOn.framWriteCount, 1);
  assert.equal(stOff.framReadCount, 1);
  assert.equal(stOn.framReadCount, 1);

  const tracker = new BoardExecutionTracker({ board: "main" });
  tracker.feedAll(events);
  assert.equal(tracker.rejectedFramWrites().length, 1);
  assert.equal(tracker.committedFramWrites().length, 1);
  assert.equal(tracker.incompleteFramEvents.length, 1);

  const rej = tracker.rejectedFramWrites()[0];
  assert.equal(rej.addr, 0x0200);
  assert.equal(rej.value, 0x5a);
  assert.equal(rej.oldValue, 0xff);
  assert.notEqual(rej.flags & OBS_FRAM_FLAG_BP_BLOCKED, 0);
  assert.equal(rej.flags & OBS_FRAM_FLAG_COMMITTED, 0);
  assert.equal(rej.initiatorPc, tx1Pc + 2);

  const com = tracker.committedFramWrites()[0];
  assert.equal(com.addr, 0x0200);
  assert.equal(com.value, 0x5a);
  assert.notEqual(com.flags & OBS_FRAM_FLAG_COMMITTED, 0);
  assert.equal(com.initiatorPc, tx3Pc + 2);

  const inc = tracker.incompleteFramEvents[0];
  assert.equal(inc.kind, "fram_incomplete");
  assert.notEqual(inc.flags & OBS_FRAM_FLAG_PARTIAL, 0);
  assert.equal(inc.initiatorPc, tx5Pc + 2);
});

test("cold boot enforcement, snapshot scrubbing, restore rejection, epoch reset, and isolation", () => {
  const entry = 0x000200;
  const prog = Buffer.concat([movLImm(7, 0x00ffc000), movBImm(8, 0x42), movBStore32(8, 0xff3000), sleepInsn()]);
  const img = makeFlash(entry, [[entry, prog]]);

  // 1) Cannot attach observer after execution
  {
    using sim = new RadioSim(img, idleFlash());
    sim.stepMs(1);
    assert.throws(
      () =>
        sim.enableObserver([
          { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3002 },
        ]),
      SimObserverError,
    );
  }

  // 2) Snapshot from observed session scrubs host pointers and restores cleanly into unobserved instance
  let snap: Uint8Array;
  {
    using simObs = new RadioSim(img, idleFlash());
    simObs.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3002 }],
      { maxEvents: 64, observeFram: true },
    );
    simObs.stepMs(1);
    snap = simObs.snapshot();
    assert.throws(() => simObs.restore(snap), SimObserverError);

    simObs.drainObserverEvents();
    simObs.reset();
    assert.equal(simObs.observerStatus().epoch, 2);
    simObs.stepMs(1);
    const epoch2Events = simObs.drainObserverEvents();
    assert.equal(
      epoch2Events.some((ev) => ev.epoch === 2 && ev.kind === "data_write" && ev.addr === 0xff3000),
      true,
    );
  }

  // 2b) BoardExecutionTracker clears boot-local frames, IRQ depth, and permissions on epoch change
  const loopFn = 0x000400;
  const resetProg = Buffer.concat([
    movLImm(7, 0x00ffc000),
    jsr24(loopFn),
    sleepInsn(),
    Buffer.from([0x40, 0xfc]),
  ]);
  const loopProg = Buffer.from([0x40, 0xfe]); // bra -2
  const resetImg = makeFlash(entry, [
    [entry, resetProg],
    [loopFn, loopProg],
  ]);
  {
    using simEp = new RadioSim(resetImg, idleFlash());
    simEp.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_CONTROL, lo: entry, hi: loopFn + 0x20 }],
      { maxEvents: 256 },
    );
    simEp.stepMs(1);
    const ep1Events = simEp.drainObserverEvents();
    const tracker = new BoardExecutionTracker({
      board: "main",
      resolveActor: (pc) => (pc === loopFn ? "loop_fn" : null),
    });
    for (const ev of ep1Events) {
      tracker.feed(ev);
      if (ev.kind === "call" && ev.addr === loopFn) {
        tracker.grantPermission("ep1:secret");
      }
    }
    assert.equal(tracker.frames.length, 1);
    assert.equal(tracker.activePermissions.has("ep1:secret"), true);

    simEp.reset();
    simEp.stepMs(1);
    const ep2Events = simEp.drainObserverEvents();
    assert.equal(ep2Events.some((ev) => ev.epoch === 2), true);
    tracker.feedAll(ep2Events);
    assert.equal(tracker.epoch, 2);
    assert.deepEqual(tracker.epochTransitions, [[1, 2]]);
    assert.equal(tracker.frames.length, 1);
    assert.equal(tracker.activePermissions.size, 0);
  }

  // Restore into ordinary unobserved instance works cleanly
  {
    using simPlain = new RadioSim(img, idleFlash());
    simPlain.restore(snap);
    simPlain.stepMs(1);
    assert.equal(simPlain.readMainRam(0xff3000), 0x42);
    assert.throws(
      () =>
        simPlain.enableObserver([
          { board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3002 },
        ]),
      SimObserverError,
    );
  }

  // 3) Per-instance isolation
  {
    using simA = new RadioSim(img, idleFlash());
    using simB = new RadioSim(img, idleFlash());
    simA.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3001 }],
      { maxEvents: 32 },
    );
    simB.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff4000, hi: 0xff4001 }],
      { maxEvents: 32 },
    );
    simA.stepMs(1);
    simB.stepMs(1);
    assert.equal(simA.drainObserverEvents().length, 1);
    assert.equal(simB.drainObserverEvents().length, 0);
  }
});

test("observer overflow distinguished from success and CPU fault", () => {
  const entry = 0x000200;
  const noisyProg = Buffer.concat([
    movLImm(7, 0x00ffc000),
    movBImm(8, 1),
    movBStore32(8, 0xff3000),
    movBStore32(8, 0xff3001),
    movBStore32(8, 0xff3002),
    movBStore32(8, 0xff3003),
    sleepInsn(),
  ]);
  const noisyImg = makeFlash(entry, [[entry, noisyProg]]);
  {
    using sim = new RadioSim(noisyImg, idleFlash());
    sim.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3004 }],
      { maxEvents: 2 },
    );
    assert.throws(
      () => sim.stepMs(1),
      (err: unknown) => {
        assert.ok(err instanceof SimObserverError);
        assert.notEqual(err.status, null);
        assert.equal(err.status?.overflow, true);
        assert.equal(err.status?.dropped, 2);
        assert.equal(err.status?.emitted, 2);
        return true;
      },
    );
  }

  const faultImg = makeFlash(entry, [[entry, Buffer.from([0x00, 0x01])]]);
  {
    using sim = new RadioSim(faultImg, idleFlash());
    sim.enableObserver(
      [{ board: OBS_BOARD_MAIN, flags: OBS_WATCH_DEST | OBS_WATCH_WRITE, lo: 0xff3000, hi: 0xff3004 }],
      { maxEvents: 32 },
    );
    assert.throws(() => sim.stepMs(1), SimFaultError);
  }
});

test("observed checkpoint restore preserves observer and rejects mismatched/unobserved flash", () => {
  const entry = 0x000200;
  const prog = Buffer.concat([
    movLImm(7, 0x00ffc000),
    movBImm(8, 0x11),
    movBStore32(8, 0xff3000),
    movBImm(8, 0x22),
    movBStore32(8, 0xff3001),
    sleepInsn(),
  ]);
  const imgA = makeFlash(entry, [[entry, prog]]);
  const imgB = makeFlash(entry, [
    [entry, Buffer.concat([prog.subarray(0, prog.length - 2), Buffer.from([0x00, 0x00]), sleepInsn()])],
  ]);
  const rule: ObsRule = {
    board: OBS_BOARD_MAIN,
    flags: OBS_WATCH_DEST | OBS_WATCH_WRITE,
    lo: 0xff3000,
    hi: 0xff3002,
  };

  let foreignSnap: Uint8Array;
  {
    using simB = new RadioSim(imgB, idleFlash());
    simB.stepMs(1);
    foreignSnap = simB.snapshot();
  }

  let unobservedSameImgSnap: Uint8Array;
  {
    using simUnobs = new RadioSim(imgA, idleFlash());
    simUnobs.stepMs(1);
    unobservedSameImgSnap = simUnobs.snapshot();
  }

  using sim = new RadioSim(imgA, idleFlash());
  sim.enableObserver([rule], { maxEvents: 64 });
  assert.throws(() => sim.restoreObservedCheckpoint(unobservedSameImgSnap), SimObserverError);

  const ckpt = sim.snapshot();
  sim.stepMs(1);
  const ev1 = sim.drainObserverEvents();
  assert.deepEqual(
    ev1.map((e) => e.addr),
    [0xff3000, 0xff3001],
  );
  assert.equal(ev1.every((e) => e.epoch === 1), true);
  assert.equal(sim.readMainRam(0xff3000), 0x11);

  assert.throws(() => sim.restore(ckpt), SimObserverError);
  assert.throws(() => sim.restoreObservedCheckpoint(foreignSnap), SimObserverError);
  assert.throws(() => sim.restoreObservedCheckpoint(unobservedSameImgSnap), SimObserverError);

  sim.restoreObservedCheckpoint(ckpt);
  assert.equal(sim.observerStatus().epoch, 2);
  assert.equal(sim.readMainRam(0xff3000), 0x00);
  sim.stepMs(1);
  const ev2 = sim.drainObserverEvents();
  assert.deepEqual(
    ev2.map((e) => e.addr),
    [0xff3000, 0xff3001],
  );
  assert.equal(ev2.every((e) => e.epoch === 2), true);
  assert.equal(sim.readMainRam(0xff3000), 0x11);

  for (let i = 0; i < 70; i++) {
    sim.stepMs(1);
    sim.drainObserverEvents();
    sim.snapshot();
  }
  sim.snapshot();
  sim.restoreObservedCheckpoint(ckpt);
  assert.equal(sim.observerStatus().epoch, 3);
  assert.equal(sim.readMainRam(0xff3000), 0x00);
});
