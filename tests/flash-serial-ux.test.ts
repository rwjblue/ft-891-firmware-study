import assert from "node:assert/strict";
import { test } from "node:test";

const {
  applyPortTransition,
  boardSetup,
  computeFlashingPlan,
  describeBoardTransition,
  describeTransitionSteps,
  extractPortFingerprint,
  formatSerialOpenError,
  hasSessionRadioData,
  hasSessionRadioVerification,
  isRetryableSerialOpenError,
  isSerialOpenError,
  matchesWriteIntent,
  openSerialPortWithRetry,
  portFingerprintsConflict,
  readUncertainWrite,
  resetRadioSessionState,
  resolveFlashButtonState,
  runGuardedFlash,
  setupCatState,
  wrapTransportOpenWithRetry,
} = await import(new URL("../site/.check/flash_ui.js", import.meta.url).href);

function makePort(vid: number | null = 0x10c4, pid: number | null = 0xea70) {
  return {
    connected: true,
    getInfo() {
      const info: Record<string, number> = {};
      if (vid !== null) info.usbVendorId = vid;
      if (pid !== null) info.usbProductId = pid;
      return info;
    },
  };
}

function makeSession(port: unknown, overrides: Record<string, unknown> = {}) {
  return {
    port,
    verifiedCat: { port, baud: 38400 },
    writeIntent: { port, baud: 38400, target: "main", confirmed: true },
    forceStockReinstallBoard: "",
    radioVersions: {
      idReply: "ID0650;",
      ver: { main: "01-10", panel: "01-01", dsp: "02-05" },
      inspectedAt: 1700000000000,
    },
    boardWriteStatus: {
      main: { status: "flashed", required: true, readback: true, sha256: "a".repeat(64) },
      panel: null,
      dsp: null,
    },
    boardDryRunStatus: {
      main: { status: "dry-run", sha256: "a".repeat(64) },
      panel: null,
      dsp: null,
    },
    lastCompletedBoard: "main",
    lastCompletedKind: "flashed",
    selectedBackup: { id: "bk-1", bytes: new Uint8Array(32768), pass2Bytes: new Uint8Array(32768) },
    selectedBackupId: "bk-1",
    preFlashUpgradeContext: { vsReply: "", ver: { main: "01-10", panel: "01-01", dsp: "02-05" }, framBytes: null },
    lastVerifiedDevice: { usbVendorId: 0x10c4, usbProductId: 0xea70, verifiedAt: 1700000000000 },
    sessionDisconnected: false,
    ...overrides,
  };
}

test("extractPortFingerprint and portFingerprintsConflict distinguish same bridge vs different device", () => {
  const cp2105A = extractPortFingerprint(makePort(0x10c4, 0xea70));
  const cp2105B = extractPortFingerprint(makePort(0x10c4, 0xea70));
  const ftdi = extractPortFingerprint(makePort(0x0403, 0x6001));
  const unknown = extractPortFingerprint(makePort(null, null));

  assert.deepEqual(cp2105A, { usbVendorId: 0x10c4, usbProductId: 0xea70 });
  assert.equal(unknown, null);
  assert.equal(portFingerprintsConflict(cp2105A, cp2105B), false);
  assert.equal(portFingerprintsConflict(cp2105A, ftdi), true);
  assert.equal(portFingerprintsConflict(cp2105A, unknown), false);
  assert.equal(portFingerprintsConflict(unknown, ftdi), false);
});

test("transient USB disconnect + same-VID/PID reconnect preserves radioVersions and board progress", () => {
  const port1 = makePort(0x10c4, 0xea70);
  const session = makeSession(port1);

  const disc = applyPortTransition(session, null, { reason: "disconnect" });
  assert.deepEqual(disc, { changed: true, preservedSession: true, resetDevice: false });
  assert.equal(session.port, null);
  assert.equal(session.verifiedCat, null);
  assert.equal(session.writeIntent, null);
  assert.equal(session.sessionDisconnected, true);
  assert.equal(session.boardWriteStatus.main?.status, "flashed");
  assert.equal(session.boardDryRunStatus.main?.status, "dry-run");
  assert.equal(session.lastCompletedBoard, "main");
  assert.equal(session.selectedBackupId, "bk-1");
  assert.equal(session.radioVersions?.ver?.dsp, "02-05");
  assert.equal(hasSessionRadioVerification(session.radioVersions), true);

  const port2 = makePort(0x10c4, 0xea70);
  const reconn = applyPortTransition(session, port2, { reason: "select" });
  assert.deepEqual(reconn, { changed: true, preservedSession: true, resetDevice: false });
  assert.equal(session.port, port2);
  assert.equal(session.verifiedCat, null);
  assert.equal(session.writeIntent, null);
  assert.equal(session.sessionDisconnected, false);
  assert.equal(session.boardWriteStatus.main?.status, "flashed");
  assert.equal(session.radioVersions?.ver?.panel, "01-01");
  assert.equal(session.selectedBackupId, "bk-1");
  assert.equal(session.preFlashUpgradeContext?.ver?.main, "01-10");
});

test("selecting a different USB VID/PID resets radio session state cleanly", () => {
  const port1 = makePort(0x10c4, 0xea70);
  const session = makeSession(port1);
  applyPortTransition(session, null, { reason: "disconnect" });

  const otherBridge = makePort(0x0403, 0x6001);
  const res = applyPortTransition(session, otherBridge, { reason: "select" });
  assert.deepEqual(res, { changed: true, preservedSession: false, resetDevice: true });
  assert.equal(session.port, otherBridge);
  assert.equal(session.radioVersions, null);
  assert.deepEqual(session.boardWriteStatus, { main: null, panel: null, dsp: null });
  assert.deepEqual(session.boardDryRunStatus, { main: null, panel: null, dsp: null });
  assert.equal(session.lastCompletedBoard, "");
  assert.equal(session.selectedBackup, null);
  assert.equal(session.selectedBackupId, "");
  assert.equal(session.preFlashUpgradeContext, null);
  assert.equal(session.lastVerifiedDevice, null);
  assert.equal(hasSessionRadioData(session), false);
});

test("explicit resetRadioSessionState clears all verified radio and board progress", () => {
  const port = makePort(0x10c4, 0xea70);
  const session = makeSession(port);
  resetRadioSessionState(session);

  assert.equal(session.port, port);
  assert.equal(session.verifiedCat, null);
  assert.equal(session.writeIntent, null);
  assert.equal(session.radioVersions, null);
  assert.deepEqual(session.boardWriteStatus, { main: null, panel: null, dsp: null });
  assert.deepEqual(session.boardDryRunStatus, { main: null, panel: null, dsp: null });
  assert.equal(session.lastCompletedBoard, "");
  assert.equal(session.selectedBackup, null);
  assert.equal(session.preFlashUpgradeContext, null);
  assert.equal(session.lastVerifiedDevice, null);
  assert.equal(hasSessionRadioVerification(session.radioVersions), false);
});

test("factory DSP V02-08 downgrade block stays strictly enforced across USB disconnect and reconnect", () => {
  const port1 = makePort(0x10c4, 0xea70);
  const session = makeSession(port1, {
    radioVersions: {
      idReply: "ID0650;",
      ver: { main: "01-10", panel: "01-01", dsp: "02-08" },
      inspectedAt: 1700000000000,
    },
  });

  applyPortTransition(session, null, { reason: "disconnect" });
  const port2 = makePort(0x10c4, 0xea70);
  applyPortTransition(session, port2, { reason: "select" });

  const plan = computeFlashingPlan({
    mode: "patched",
    selectedIds: new Set(["scope"]),
    customPatches: [],
    prepared: null,
    radioVersions: session.radioVersions,
  });
  const dspStep = plan.steps.find((s: { board: string }) => s.board === "dsp");
  assert.equal(dspStep.downgradeBlocked, true);
  assert.equal(dspStep.installedVersion, "02-08");

  const btn = resolveFlashButtonState({
    target: "dsp",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: false,
    sessionVerified: hasSessionRadioVerification(session.radioVersions),
    boardVersionInspected: true,
    downgradeBlocked: dspStep.downgradeBlocked,
    downgradeReason: dspStep.reason,
  });
  assert.equal(btn.disabled, true);
  assert.match(btn.label, /Downgrade Prevented \(DSP\)/);
});

test("session-verified PANEL continuation avoids normal-mode CAT nag while keeping write guards intact", () => {
  const disconnectedSetup = setupCatState({
    verified: false,
    sessionVerified: true,
    hasPort: false,
    dryRun: false,
    target: "panel",
  });
  assert.equal(disconnectedSetup.showGuide, true);
  assert.equal(disconnectedSetup.showPrerequisite, false);
  assert.equal(disconnectedSetup.showVerifyButton, false);
  assert.equal(disconnectedSetup.showResetSession, true);
  assert.match(disconnectedSetup.message, /Using verified radio info.*Reconnect USB/);

  const reconnectedSetup = setupCatState({
    verified: false,
    sessionVerified: true,
    hasPort: true,
    dryRun: false,
    target: "panel",
  });
  assert.equal(reconnectedSetup.showGuide, true);
  assert.equal(reconnectedSetup.showPrerequisite, false);
  assert.equal(reconnectedSetup.showVerifyButton, false);
  assert.equal(reconnectedSetup.showResetSession, true);
  assert.match(reconnectedSetup.message, /no need to return to normal mode/i);

  // Without port or erase confirmation, flashing remains disabled; with both + inspected version, enabled.
  const noPortBtn = resolveFlashButtonState({
    target: "panel",
    hasPort: false,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: false,
    verifiedPort: false,
    sessionVerified: true,
    boardVersionInspected: true,
  });
  assert.equal(noPortBtn.disabled, true);
  assert.match(noPortBtn.reason, /Select a CAT serial port first/);

  const readyBtn = resolveFlashButtonState({
    target: "panel",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: false,
    sessionVerified: true,
    boardVersionInspected: true,
  });
  assert.equal(readyBtn.disabled, false);
  assert.equal(readyBtn.label, "Erase & Flash PANEL");

  // Write intent still binds to the exact port handle.
  const portA = makePort(0x10c4, 0xea70);
  const portB = makePort(0x10c4, 0xea70);
  const image = { sha256: "b".repeat(64) };
  const intent = {
    port: portA,
    baud: 38400,
    target: "panel",
    image,
    sha256: image.sha256,
    skipCat: false,
    confirmed: true,
  };
  assert.equal(
    matchesWriteIntent(intent, { port: portA, baud: 38400, target: "panel", image, verifiedPort: false, sessionVerified: true }),
    true
  );
  assert.equal(
    matchesWriteIntent(intent, { port: portB, baud: 38400, target: "panel", image, verifiedPort: false, sessionVerified: true }),
    false
  );
});

test("boardSetup copy reflects preserved session state on USB disconnect and scopes dry-run copy to MAIN", () => {
  for (const board of ["main", "panel", "dsp"]) {
    const setup = boardSetup(board);
    assert.doesNotMatch(setup.check, /disconnecting USB clears the CAT check/i);
    assert.match(setup.check, /verified versions and board progress stay saved/i);
    if (board === "main") {
      assert.match(setup.steps[1], /connect USB-B for a dry run\./);
    } else {
      assert.doesNotMatch(setup.steps[1], /dry run/i);
      assert.match(setup.steps[1], /connect USB-B\./);
    }
  }
});

test("post-flash version guidance clarifies Menu 18-01 build code vs stock 18-02/18-03 base versions", () => {
  const returnFromMain = boardSetup("main", { returnFromMain: true });
  assert.equal(returnFromMain.pgm, "right");
  assert.match(returnFromMain.check, /Menu 18-01 MAIN/);
  assert.match(returnFromMain.check, /18-02 DSP and 18-03 LCD.*V02-05 \/ V01-01/);
  assert.doesNotMatch(returnFromMain.check, /18-01 through 18-03/);

  const panelDone = describeBoardTransition("panel", null, true);
  assert.match(panelDone, /Menu 18-01 MAIN/);
  assert.match(panelDone, /18-02 DSP and 18-03 LCD.*V02-05 \/ V01-01/);
  assert.doesNotMatch(panelDone, /18-01 through 18-03/);

  const stepsWithCode = describeTransitionSteps("panel", null, true, "0CC-000QW3");
  assert.equal(stepsWithCode.length, 4);
  assert.match(stepsWithCode[3], /Menu 18-01 MAIN.*0CC-000QW3/);
  assert.match(stepsWithCode[3], /only 18-01 shows the custom build code/i);
  assert.match(stepsWithCode[3], /18-02 DSP and 18-03 LCD.*V02-05 \/ V01-01/);

  const stepsWithoutCode = describeTransitionSteps("panel", null, true, "");
  assert.equal(stepsWithoutCode.length, 4);
  assert.match(stepsWithoutCode[3], /Menu 18-01 MAIN/);
  assert.match(stepsWithoutCode[3], /18-02 DSP and 18-03 LCD.*V02-05 \/ V01-01/);
  assert.doesNotMatch(stepsWithoutCode[3], /18-01 through 18-03|confirm build code/);
});

test("formatSerialOpenError produces actionable macOS, Windows, and generic guidance preserving original detail", () => {
  const netErr = Object.assign(
    new Error("Failed to execute 'open' on 'SerialPort': Failed to open serial port."),
    { name: "NetworkError" }
  );
  const macFmt = formatSerialOpenError(netErr, { platform: "macOS", target: "main" });
  assert.equal(macFmt.isSerialOpenError, true);
  assert.equal(macFmt.platform, "macos");
  assert.match(macFmt.headline, /MAIN.*no erase or write was sent/);
  assert.match(macFmt.summary, /WSJT-X.*FLRig.*Hamlib/);
  assert.match(macFmt.summary, /Enhanced USB port/);
  assert.match(macFmt.summary, /cu\.SLAB_USBtoUART.*cu\.usbserial/);
  assert.match(macFmt.detail, /NetworkError: Failed to execute 'open' on 'SerialPort'/);

  const invalidStateErr = Object.assign(
    new Error("Failed to execute 'open' on 'SerialPort': The port is already open."),
    { name: "InvalidStateError" }
  );
  const winFmt = formatSerialOpenError(invalidStateErr, { platform: "Win32", target: "panel" });
  assert.equal(winFmt.platform, "windows");
  assert.match(winFmt.summary, /already open in Chrome/);
  assert.match(winFmt.summary, /Device Manager/);
  assert.match(winFmt.detail, /InvalidStateError/);

  const genericFmt = formatSerialOpenError(netErr, { platform: "Linux", target: "cat" });
  assert.equal(genericFmt.platform, "linux");
  assert.match(genericFmt.headline, /CAT verification/);
  assert.match(genericFmt.summary, /Unplug and replug/);
  assert.equal(isRetryableSerialOpenError(Object.assign(new Error("Cancelled"), { name: "NotFoundError" })), false);
  assert.equal(isSerialOpenError(netErr), true);
});

test("openSerialPortWithRetry closes stale handle and retries once on pre-write NetworkError / InvalidStateError", async () => {
  let opens = 0;
  let closes = 0;
  let retries = 0;
  const sleeps: number[] = [];
  const fakePort = {
    connected: true,
    async close() { closes++; },
  };

  const result = await openSerialPortWithRetry(
    fakePort,
    async () => {
      opens++;
      if (opens === 1) {
        throw Object.assign(new Error("Failed to execute 'open' on 'SerialPort': Failed to open serial port."), {
          name: "NetworkError",
        });
      }
      return "opened";
    },
    {
      settleMs: 300,
      onRetry: () => { retries++; },
      sleep: async (ms: number) => { sleeps.push(ms); },
    }
  );
  assert.equal(result, "opened");
  assert.equal(opens, 2);
  assert.equal(closes, 1);
  assert.equal(retries, 1);
  assert.deepEqual(sleeps, [300]);

  // Both attempts failing surfaces the error after exactly one retry.
  let failOpens = 0;
  let failCloses = 0;
  await assert.rejects(
    openSerialPortWithRetry(
      { connected: true, async close() { failCloses++; } },
      async () => {
        failOpens++;
        throw Object.assign(new Error("The port is already open."), { name: "InvalidStateError" });
      },
      { settleMs: 250, sleep: async () => {} }
    ),
    /already open/
  );
  assert.equal(failOpens, 2);
  assert.equal(failCloses, 1);

  // Never retries after a write has started or when aborted/disconnected.
  let afterWriteOpens = 0;
  await assert.rejects(
    openSerialPortWithRetry(
      fakePort,
      async () => {
        afterWriteOpens++;
        throw Object.assign(new Error("Failed to open serial port."), { name: "NetworkError" });
      },
      { hasStartedWrite: () => true, sleep: async () => {} }
    ),
    /Failed to open/
  );
  assert.equal(afterWriteOpens, 1);

  let disconnectedOpens = 0;
  await assert.rejects(
    openSerialPortWithRetry(
      { connected: false, async close() {} },
      async () => {
        disconnectedOpens++;
        throw Object.assign(new Error("Failed to open serial port."), { name: "NetworkError" });
      },
      { sleep: async () => {} }
    ),
    /Failed to open/
  );
  assert.equal(disconnectedOpens, 1);
});

test("wrapTransportOpenWithRetry and runGuardedFlash clear uncertain-write lock when pre-write open fails", async () => {
  let openCalls = 0;
  let closeCalls = 0;
  let reportedOpenErr: unknown = null;
  const port = { connected: true, async close() { closeCalls++; } };
  const transport = wrapTransportOpenWithRetry(
    {
      async open() {
        openCalls++;
        throw Object.assign(new Error("Failed to execute 'open' on 'SerialPort': Failed to open serial port."), {
          name: "NetworkError",
        });
      },
      async close() {},
      send() {},
      clearInput() {},
      assertNoInput() {},
      reopen() {},
      drainTail() {},
      async readExactly() { return null; },
    },
    port,
    {
      settleMs: 0,
      sleep: async () => {},
      onOpenError: (err: unknown) => { reportedOpenErr = err; },
    }
  );

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  const failure = await runGuardedFlash(
    transport,
    { id: "open-fail-1", target: "main", dryRun: false, sha256: "c".repeat(64), startedAt: Date.now() },
    async (conn: { open: (baud: number) => Promise<void> }) => {
      await conn.open(19200);
    },
    storage
  );

  assert.equal(openCalls, 2);
  assert.equal(closeCalls, 1);
  assert.ok(reportedOpenErr instanceof Error);
  assert.match(failure, /Could not open the serial port for MAIN/);
  assert.equal(readUncertainWrite(storage), null);
});

test("runGuardedFlash classifies pre-send DSP/MAIN errors and DSP sync timeouts as safe no-write without leaving uncertain-write lock", async () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  const makeNoopPort = () => ({
    async open() {},
    async close() {},
    send() {},
    clearInput() {},
    assertNoInput() {},
    reopen() {},
    drainTail() {},
    async readExactly() { return null; },
  });

  // Pre-send DSP error (e.g. prepareImage validation throwing before 0x07 is sent)
  const dspPreflight = await runGuardedFlash(
    makeNoopPort(),
    { id: "dsp-preflight-1", target: "dsp", dryRun: false, sha256: "d".repeat(64), startedAt: Date.now() },
    async () => {
      throw new Error("DSP checksum mismatch in prepareImage");
    },
    storage
  );
  assert.match(dspPreflight, /DSP preflight stopped.*DSP checksum mismatch/);
  assert.equal(readUncertainWrite(storage), null);

  // Pre-send MAIN error (e.g. invalid reset vector before any byte hits the wire)
  const mainPreflight = await runGuardedFlash(
    makeNoopPort(),
    { id: "main-preflight-1", target: "main", dryRun: false, sha256: "e".repeat(64), startedAt: Date.now() },
    async () => {
      throw new Error("invalid reset vector");
    },
    storage
  );
  assert.match(mainPreflight, /MAIN preflight stopped.*invalid reset vector/);
  assert.equal(readUncertainWrite(storage), null);

  // DSP 0x07 sync timeout (3 failed replies) returns safe no-write syncFailure
  const dspSyncFail = await runGuardedFlash(
    makeNoopPort(),
    { id: "dsp-sync-1", target: "dsp", dryRun: false, sha256: "f".repeat(64), startedAt: Date.now() },
    async (conn: { send: (b: number[]) => Promise<void>; readExactly: (n: number, t: number) => Promise<Uint8Array | null> }) => {
      for (let i = 0; i < 3; i++) {
        await conn.send([0x07]);
        await conn.readExactly(1, 3000);
      }
      throw new Error("DSP sync failed");
    },
    storage
  );
  assert.match(dspSyncFail, /No valid DSP sync reply/);
  assert.equal(readUncertainWrite(storage), null);
});

test("uninspected DSP allows explicit Menu 18-02 confirmation outside Lab Mode while preserving sticky newer-DSP and hard downgrade blocks", () => {
  // Without sticky newer DSP notice: DSP allows Skip CAT + Menu 18-02 <= V02-05 confirmation outside Lab Mode
  const catState = setupCatState({
    verified: false,
    skipCat: false,
    dryRun: false,
    target: "dsp",
    labMode: false,
  });
  assert.equal(catState.allowSkipCat, true);
  assert.equal(catState.showGuide, false);
  assert.match(catState.message, /strongly recommended for DSP/i);

  const skippedCat = setupCatState({
    verified: false,
    skipCat: true,
    dryRun: false,
    target: "dsp",
    labMode: false,
  });
  assert.equal(skippedCat.allowSkipCat, true);
  assert.equal(skippedCat.showGuide, true);

  // Missing Menu 18-02 confirmation keeps Erase & Flash DSP disabled
  const needVersion = resolveFlashButtonState({
    target: "dsp",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: false,
    skipCat: true,
    labMode: false,
    boardVersionInspected: false,
    boardVersionConfirmed: false,
  });
  assert.equal(needVersion.disabled, true);
  assert.match(needVersion.label, /Confirm DSP Version First/);

  // Checking BOTH Skip CAT + Menu 18-02 confirmation + live erase confirm enables Erase & Flash DSP
  const readyManual = resolveFlashButtonState({
    target: "dsp",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: false,
    skipCat: true,
    labMode: false,
    boardVersionInspected: false,
    boardVersionConfirmed: true,
  });
  assert.equal(readyManual.disabled, false);
  assert.equal(readyManual.label, "Erase & Flash DSP");

  // Undismissed sticky newer-factory DSP (V02-08) blocks manual bypass outside Lab Mode
  const stickyCat = setupCatState({
    verified: false,
    skipCat: true,
    dryRun: false,
    target: "dsp",
    labMode: false,
    stickyNewerDspVersion: "02-08",
  });
  assert.equal(stickyCat.allowSkipCat, false);
  assert.equal(stickyCat.showGuide, false);

  const stickyBtn = resolveFlashButtonState({
    target: "dsp",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: false,
    skipCat: true,
    labMode: false,
    stickyNewerDspVersion: "02-08",
    boardVersionInspected: false,
    boardVersionConfirmed: true,
  });
  assert.equal(stickyBtn.disabled, true);
  assert.match(stickyBtn.label, /CAT Verification Required \(DSP\)/);

  // CAT-detected factory DSP V02-06 / V02-08 downgrade block remains 100% unbypassable even in Lab Mode
  const hardBlocked = resolveFlashButtonState({
    target: "dsp",
    hasPort: true,
    hasPreparedBoard: true,
    dryRun: false,
    liveConfirm: true,
    verifiedPort: true,
    skipCat: true,
    labMode: true,
    boardVersionInspected: true,
    boardVersionConfirmed: true,
    downgradeBlocked: true,
  });
  assert.equal(hardBlocked.disabled, true);
  assert.match(hardBlocked.label, /Downgrade Prevented \(DSP\)/);
});
