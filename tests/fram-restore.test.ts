import assert from "node:assert/strict";
import { test } from "node:test";
import { FRAM_SIZE, buildSprFrame } from "../site/web/fram_backup.js";
import {
  CAT_RATE_ADDR,
  CAT_TOT_RTS_ADDR,
  FRAM_REGIONS,
  PROTECTED_END,
  RESTORABLE_REGION_IDS,
  buildSpwFrame,
  diffFramImages,
  executeFramRestore,
  planFramRestore,
  sendSpwPair,
} from "../site/web/fram_restore.js";

function makeValidFram(): Uint8Array {
  const bytes = new Uint8Array(FRAM_SIZE);
  bytes.set([0xa5, 0x5a, 0xa5, 0x5a], 2);
  bytes[0x0006] = 0x12;
  bytes[0x0007] = 0x34;
  bytes[0x0008] = 0xa5;
  bytes[0x0137] = 0x55;
  return bytes;
}

function writeU32BE(buf: Uint8Array, addr: number, value: number): void {
  buf[addr] = (value >>> 24) & 0xff;
  buf[addr + 1] = (value >>> 16) & 0xff;
  buf[addr + 2] = (value >>> 8) & 0xff;
  buf[addr + 3] = value & 0xff;
}

function readU32BE(buf: Uint8Array, addr: number): number {
  return (
    ((buf[addr] << 24) |
      (buf[addr + 1] << 16) |
      (buf[addr + 2] << 8) |
      buf[addr + 3]) >>>
    0
  );
}

class FakeCatTransport {
  fram: Uint8Array;
  txFrames: Uint8Array[] = [];
  spwCount = 0;
  sprCount = 0;
  onSpw?: (addr: number, b0: number, b1: number, fram: Uint8Array) => Uint8Array | null | undefined;
  onSpr?: (addr: number, fram: Uint8Array) => Uint8Array | null | undefined;
  private rxQueue: Uint8Array[] = [];

  constructor(initialFram: Uint8Array) {
    this.fram = new Uint8Array(initialFram);
  }

  clearInput(): void {
    this.rxQueue = [];
  }

  async send(frame: Uint8Array): Promise<void> {
    this.txFrames.push(new Uint8Array(frame));
    if (frame.length === 9 && frame[0] === 0x53 && frame[1] === 0x50 && frame[2] === 0x57) {
      const addr = (frame[3] << 8) | frame[4];
      const b0 = frame[5];
      const b1 = frame[6];
      let sum = 0;
      for (let i = 0; i < 7; i++) sum = (sum + frame[i]) & 0xff;
      assert.equal(frame[7], sum, "SPW checksum mismatch");
      assert.equal(frame[8], 0x3b, "SPW missing ';'");
      this.spwCount++;
      const custom = this.onSpw?.(addr, b0, b1, this.fram);
      if (custom !== undefined) {
        if (custom !== null) this.rxQueue.push(custom);
        return;
      }
      this.fram[addr] = b0;
      this.fram[addr + 1] = b1;
      this.rxQueue.push(new Uint8Array([0x41, 0x3b]));
      return;
    }
    if (frame.length === 7 && frame[0] === 0x53 && frame[1] === 0x50 && frame[2] === 0x52) {
      const addr = (frame[3] << 8) | frame[4];
      assert.deepEqual(frame, buildSprFrame(addr));
      this.sprCount++;
      const custom = this.onSpr?.(addr, this.fram);
      if (custom !== undefined) {
        if (custom !== null) this.rxQueue.push(custom);
        return;
      }
      const b0 = this.fram[addr];
      const b1 = this.fram[addr + 1];
      const reply = new Uint8Array([0x53, 0x50, 0x52, frame[3], frame[4], b0, b1, 0, 0x3b]);
      let sum = 0;
      for (let i = 0; i < 7; i++) sum = (sum + reply[i]) & 0xff;
      reply[7] = sum;
      this.rxQueue.push(reply);
      return;
    }
    throw new Error(`Unexpected frame length ${frame.length}`);
  }

  async readExactly(n: number): Promise<Uint8Array | null> {
    const next = this.rxQueue.shift();
    if (!next || next.length < n) return null;
    return next.slice(0, n);
  }
}

test("FRAM_REGIONS partitions 0x0000..0x7fff with zero gaps or overlaps", () => {
  let cursor = 0;
  for (const region of FRAM_REGIONS) {
    assert.equal(region.start, cursor);
    assert.ok(region.end > region.start);
    cursor = region.end;
  }
  assert.equal(cursor, FRAM_SIZE);
  assert.equal(FRAM_REGIONS[0].id, "protected");
  assert.equal(FRAM_REGIONS[0].end, PROTECTED_END);
  assert.equal(FRAM_REGIONS[0].restorable, false);
});

test("buildSpwFrame enforces restorable even range and handles binary 0x3b bytes cleanly", () => {
  for (const bad of [-2, 0x0000, 0x0002, 0x000a, 0x014e, 0x0151, 0x7fff, 0x8000, 0x10000, 1.5]) {
    assert.throws(() => buildSpwFrame(bad, 0x00, 0x00), /0x0150\.\.0x7ffe/);
  }
  for (const [b0, b1] of [[-1, 0], [0, 256], [1.5, 0]]) {
    assert.throws(() => buildSpwFrame(0x5800, b0, b1), /payload bytes/);
  }

  // Exercise 0x3b (';') in address, payload, and checksum positions.
  const frame = buildSpwFrame(0x3b3a, 0x3b, 0x3b);
  assert.equal(frame.length, 9);
  assert.deepEqual(Array.from(frame.slice(0, 7)), [0x53, 0x50, 0x57, 0x3b, 0x3a, 0x3b, 0x3b]);
  const expectedSum = (0x53 + 0x50 + 0x57 + 0x3b + 0x3a + 0x3b + 0x3b) & 0xff;
  assert.equal(frame[7], expectedSum);
  assert.equal(frame[8], 0x3b);

  // Pick a pair whose modular checksum itself equals 0x3b.
  const base = (0x53 + 0x50 + 0x57 + 0x58 + 0x00) & 0xff;
  const b0 = (0x3b - base) & 0xff;
  const sum3b = buildSpwFrame(0x5800, b0, 0x00);
  assert.equal(sum3b[7], 0x3b);
  assert.equal(sum3b[8], 0x3b);
});

test("planFramRestore blocks on unit fingerprint mismatch (jumpers or factory alignment)", async () => {
  const live = makeValidFram();
  const wrongAlign = makeValidFram();
  wrongAlign[0x000a] ^= 0x01;
  const alignDiff = await diffFramImages(live, wrongAlign);
  assert.equal(alignDiff.unitFingerprint.matches, false);
  assert.equal(alignDiff.unitFingerprint.alignmentMatches, false);
  assert.equal(alignDiff.unitFingerprint.alignmentDiffBytes, 1);
  await assert.rejects(() => planFramRestore(live, wrongAlign), /unit fingerprint mismatch/);

  const wrongJumper = makeValidFram();
  wrongJumper[0x0007] ^= 0x08;
  const jumperDiff = await diffFramImages(live, wrongJumper);
  assert.equal(jumperDiff.unitFingerprint.matches, false);
  assert.equal(jumperDiff.unitFingerprint.jumperMatches, false);
  await assert.rejects(() => planFramRestore(live, wrongJumper), /unit fingerprint mismatch/);
});

test("planFramRestore hard-rejects protected region and preserves unselected neighbor bytes across odd boundaries", async () => {
  const live = makeValidFram();
  const target = makeValidFram();
  // Also mutate unreferenced protected gap byte 0x0000 and power state 0x0008 (outside fingerprint).
  target[0x0000] = 0x77;
  target[0x0008] = 0xff;
  // Mutate both sides of the shared 0x273a (vfo) / 0x273b (memories) boundary.
  live[0x273a] = 0x11;
  live[0x273b] = 0x22;
  target[0x273a] = 0xaa;
  target[0x273b] = 0xbb;

  await assert.rejects(() => planFramRestore(live, target, { regions: ["protected"] }), /not restorable/);
  await assert.rejects(() => planFramRestore(live, target, { regions: ["unknown"] }), /not restorable/);

  // Selecting only 'memories' must write 0x273b=0xbb while preserving 0x273a=0x11 and 0x0000..0x014f.
  // Default live state is VFO-A band 0 (region 'vfo'), so 'memories'-only emits just the changed pair.
  const memOnly = await planFramRestore(live, target, { regions: ["memories"] });
  assert.equal(memOnly.effectiveTarget[0x0000], 0x00);
  assert.equal(memOnly.effectiveTarget[0x0008], 0xa5);
  assert.equal(memOnly.effectiveTarget[0x273a], 0x11);
  assert.equal(memOnly.effectiveTarget[0x273b], 0xbb);
  assert.deepEqual(memOnly.steps, [{ addr: 0x273a, b0: 0x11, b1: 0xbb }]);

  // Selecting only 'vfo' must write 0x273a=0xaa while preserving 0x273b=0x22,
  // plus rewrite the active VFO-A band-0 record (0x089e..0x08f7) after step 0 to repair any dirty-VFO flush.
  const vfoOnly = await planFramRestore(live, target, { regions: ["vfo"] });
  assert.equal(vfoOnly.effectiveTarget[0x273a], 0xaa);
  assert.equal(vfoOnly.effectiveTarget[0x273b], 0x22);
  assert.deepEqual(vfoOnly.steps[0], { addr: 0x273a, b0: 0xaa, b1: 0x22 });
  assert.ok(vfoOnly.steps.some((s) => s.addr === 0x089e + 0x4a));
  assert.ok(vfoOnly.steps.every((s) => s.addr !== 0x273a || s.b1 === 0x22));
});

test("planFramRestore preserves live CAT settings by default and defers CAT pairs to the end when opted in", async () => {
  const live = makeValidFram();
  const target = makeValidFram();
  // Mutate both CAT bytes AND their even/odd pair neighbors plus runtime + mods.
  live[0x01fe] = 0x01;
  live[0x01ff] = 0x10;
  live[0x021a] = 0x20;
  live[0x021b] = 0x03;

  target[0x01fe] = 0x02; // CAT TOT/RTS changed
  target[0x01ff] = 0x11; // neighbor menu byte changed
  target[0x021a] = 0x21; // neighbor menu byte changed
  target[0x021b] = 0x00; // CAT RATE changed
  target[0x0150] = 0x09; // runtime changed
  target[0x5800] = 0x46; // mods changed

  // Default preserveCatSettings: true keeps 0x01fe & 0x021b live while still restoring 0x01ff & 0x021a.
  const preserved = await planFramRestore(live, target);
  assert.equal(preserved.catSettingsWillChange, false);
  assert.equal(preserved.effectiveTarget[CAT_TOT_RTS_ADDR], 0x01);
  assert.equal(preserved.effectiveTarget[0x01ff], 0x11);
  assert.equal(preserved.effectiveTarget[0x021a], 0x21);
  assert.equal(preserved.effectiveTarget[CAT_RATE_ADDR], 0x03);

  // With preserveCatSettings: false, CAT pairs are deferred after mods, active-VFO settle, and runtime.
  const restoredCat = await planFramRestore(live, target, { preserveCatSettings: false });
  assert.equal(restoredCat.catSettingsWillChange, true);
  const addrs = restoredCat.steps.map((s) => s.addr);
  assert.equal(addrs[0], 0x5800);
  assert.deepEqual(addrs.slice(-3), [0x0150, 0x01fe, 0x021a]);
  assert.equal(restoredCat.steps.at(-2)?.b0, 0x02);
  assert.equal(restoredCat.steps.at(-1)?.b1, 0x00);

  // Without vfo selected, no active-VFO rewrite is injected; exact order is mods -> runtime -> CAT.
  const noVfoCat = await planFramRestore(live, target, {
    regions: ["mods", "menus", "runtime"],
    preserveCatSettings: false,
  });
  assert.deepEqual(noVfoCat.steps.map((s) => s.addr), [0x5800, 0x0150, 0x01fe, 0x021a]);
});

test("planFramRestore orders 4-byte VFO frequency writes so no intermediate value leaves 30 kHz..56 MHz", async () => {
  const freq40m = 0x089e + 3 * 0x5a + 0x4a;
  const freq20m = 0x089e + 5 * 0x5a + 0x4a;
  const freq6m = 0x089e + 10 * 0x5a + 0x4a;

  const live = makeValidFram();
  const target = makeValidFram();

  // Case 1: 0x006A_FFFE (7.012 MHz) -> 0x0356_7E00 (56.000 MHz): writing HI first gives 56.033 MHz (>56 MHz); must write LO first.
  writeU32BE(live, freq40m, 0x006a_fffe);
  writeU32BE(target, freq40m, 0x0356_7e00);
  // Also mutate header byte +0x00 of the same 40m record to verify frequency lands before header.
  target[0x089e + 3 * 0x5a] = 0x02;

  // Case 2: 0x0000_88B8 (35 kHz) -> 0x0356_2FE0 (55.980 MHz): BOTH single-step intermediates are out of range -> needs 3-step via 0x006A.
  writeU32BE(live, freq20m, 35_000);
  writeU32BE(target, freq20m, 55_980_000);

  // Case 3: 0x0356_7E00 (56.000 MHz) -> 0x0000_7530 (30 kHz): writing LO first gives 0x0356_7530 (in range); writing HI first gives 0x0000_7E00 (in range).
  writeU32BE(live, freq6m, 56_000_000);
  writeU32BE(target, freq6m, 30_000);
  // Point active VFO-A at 40m (band 3) so the post-settle rewrite covers 40m too.
  live[0x015a] = 0x03;
  target[0x015a] = 0x03;

  const plan = await planFramRestore(live, target, { regions: ["vfo"] });

  // Replay steps on a simulated buffer and assert every intermediate 32-bit frequency is in [30_000, 56_000_000].
  const sim = new Uint8Array(live);
  let headerStepIdx = -1;
  let lastFreq40StepIdx = -1;
  for (const [idx, step] of plan.steps.entries()) {
    sim[step.addr] = step.b0;
    sim[step.addr + 1] = step.b1;
    if (step.addr === 0x089e + 3 * 0x5a) headerStepIdx = idx;
    if (step.addr === freq40m || step.addr === freq40m + 2) lastFreq40StepIdx = idx;
    for (const freqAddr of [freq40m, freq20m, freq6m]) {
      const hz = readU32BE(sim, freqAddr);
      assert.ok(hz >= 30_000 && hz <= 56_000_000, `Out-of-range intermediate ${hz} Hz at 0x${freqAddr.toString(16)}`);
    }
  }
  assert.ok(lastFreq40StepIdx >= 0 && headerStepIdx > lastFreq40StepIdx, "header must be written after frequency");
  assert.equal(readU32BE(sim, freq40m), 0x0356_7e00);
  assert.equal(readU32BE(sim, freq20m), 55_980_000);
  assert.equal(readU32BE(sim, freq6m), 30_000);
});

test("executeFramRestore writes diffs, verifies every range over SPR, and stops on write/readback/cancel errors", async () => {
  const live = makeValidFram();
  const target = makeValidFram();
  target[0x01e6] = 0x3b;
  target[0x01e7] = 0x99;
  target[0x5800] = 0x46;
  target[0x5801] = 0x12;

  const plan = await planFramRestore(live, target, { regions: ["menus", "mods"] });
  const transport = new FakeCatTransport(live);
  const progressEvents: Array<{ phase: string; done: number; total: number }> = [];
  const result = await executeFramRestore(transport, plan, {
    onProgress: (_frac: number, info: { phase: string; done: number; total: number }) => {
      progressEvents.push(info);
    },
  });

  assert.equal(result.verified, true);
  assert.equal(result.rebootRequired, true);
  assert.equal(result.writesCompleted, 2);
  assert.equal(transport.spwCount, 2);
  assert.ok(transport.sprCount > 0);
  assert.deepEqual(transport.fram, plan.effectiveTarget);
  assert.ok(progressEvents.some((e) => e.phase === "write"));
  assert.ok(progressEvents.some((e) => e.phase === "verify"));

  // Stop immediately on rejected SPW reply ('?;').
  const rejectTransport = new FakeCatTransport(live);
  rejectTransport.onSpw = () => new Uint8Array([0x3f, 0x3b]);
  await assert.rejects(() => executeFramRestore(rejectTransport, plan), /Unexpected SPW reply/);
  assert.equal(rejectTransport.spwCount, 1);

  // Stop immediately on SPW timeout.
  const timeoutTransport = new FakeCatTransport(live);
  timeoutTransport.onSpw = () => null;
  await assert.rejects(() => sendSpwPair(timeoutTransport, 0x5800, 1, 2), /Timeout waiting for SPW/);

  // Fail loudly if SPR readback detects non-persistence despite 'A;'.
  const lieTransport = new FakeCatTransport(live);
  lieTransport.onSpw = () => new Uint8Array([0x41, 0x3b]); // ACK without writing
  await assert.rejects(() => executeFramRestore(lieTransport, plan), /SPR readback mismatch/);

  // Fail loudly if protected bytes somehow changed during restore.
  const corruptProtected = new FakeCatTransport(live);
  corruptProtected.onSpw = (addr, b0, b1, fram) => {
    fram[addr] = b0;
    fram[addr + 1] = b1;
    fram[0x000a] = 0x99;
    return new Uint8Array([0x41, 0x3b]);
  };
  await assert.rejects(() => executeFramRestore(corruptProtected, plan), /SPR readback mismatch.*0x000a/);

  // Abort cleanly when signal is cancelled.
  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () => executeFramRestore(new FakeCatTransport(live), plan, { signal: abortController.signal }),
    /cancelled/
  );
  assert.equal(RESTORABLE_REGION_IDS.length, 6);
});

test("planFramRestore repairs unseen dirty-VFO flush on frequency even when only header changed", async () => {
  const live = makeValidFram();
  const target = makeValidFram();
  const base40 = 0x089e + 3 * 0x5a;
  const freq40 = base40 + 0x4a;
  live[0x015a] = 0x03;
  target[0x015a] = 0x03;
  writeU32BE(live, freq40, 7_150_000);
  writeU32BE(target, freq40, 7_150_000);
  // Only the header byte differs in FRAM; frequency appears identical in the snapshot.
  target[base40] = 0x02;

  const plan = await planFramRestore(live, target, { regions: ["vfo"] });
  const transport = new FakeCatTransport(live);
  let dirtyFlushed = false;
  transport.onSpw = (addr, b0, b1, fram) => {
    fram[addr] = b0;
    fram[addr + 1] = b1;
    if (!dirtyFlushed) {
      dirtyFlushed = true;
      // Simulate vfo_flush_to_fram persisting an unseen pending RAM dial edit on the first SPW.
      writeU32BE(fram, freq40, 7_150_300);
    }
    return new Uint8Array([0x41, 0x3b]);
  };

  const result = await executeFramRestore(transport, plan);
  assert.equal(result.verified, true);
  assert.equal(readU32BE(transport.fram, freq40), 7_150_000);
  assert.equal(transport.fram[base40], 0x02);
});

test("planFramRestore routes split-side (0x0153 & 0x80) MT dirty flushes through MT record rewrite", async () => {
  const live = makeValidFram();
  const target = makeValidFram();
  const mtStart = 0x26e1;
  const mtFreq = mtStart + 0x4a;
  // Active split-side VFO-B (0x0153 & 0x80) in Memory Tune mode (0x0150 & 0x08).
  live[0x0150] = 0x08;
  live[0x0153] = 0x80;
  target[0x0150] = 0x08;
  target[0x0153] = 0x80;
  writeU32BE(live, mtFreq, 14_074_000);
  writeU32BE(target, mtFreq, 14_074_000);
  // Only MT header byte differs; frequency appears identical in live FRAM snapshot.
  target[mtStart] = 0x09;

  const plan = await planFramRestore(live, target, { regions: ["vfo"] });
  const transport = new FakeCatTransport(live);
  let dirtyFlushed = false;
  transport.onSpw = (addr, b0, b1, fram) => {
    fram[addr] = b0;
    fram[addr + 1] = b1;
    if (!dirtyFlushed) {
      dirtyFlushed = true;
      // Simulate vfo_flush_to_fram persisting a pending MT dial edit on split-side VFO-B.
      writeU32BE(fram, mtFreq, 14_074_500);
    }
    return new Uint8Array([0x41, 0x3b]);
  };

  const result = await executeFramRestore(transport, plan);
  assert.equal(result.verified, true);
  assert.equal(readU32BE(transport.fram, mtFreq), 14_074_000);
  assert.equal(transport.fram[mtStart], 0x09);
});
