import assert from "node:assert/strict";
import { test } from "node:test";
import { checkStartupFirstRedirect } from "../../tools/dsp/startup-first-redirect.ts";
import { words } from "../../tools/dsp/words.ts";
import { startupFirstRedirectAdvanceOffset as at, syntheticStartupFirstRedirectReport } from "./startup-first-redirect-fixtures.ts";

const NONE = 0xffffffff;
const report = syntheticStartupFirstRedirectReport();

function rejects(advance: number, word: number, value: number, error: RegExp): void {
  const changed = Buffer.from(report);
  changed.writeUInt32LE(value, at(advance, word));
  assert.throws(() => checkStartupFirstRedirect(changed), error);
}

function swap(a: number, b: number, count: number): Buffer {
  const changed = Buffer.from(report);
  changed.set(report.subarray(a, a + count * 4), b);
  changed.set(report.subarray(b, b + count * 4), a);
  return changed;
}

test("startup-first-redirect accepts the independent clobber and signed-link fixture only as synthetic", () => {
  assert.equal(report.length, 1104);
  assert.deepEqual(checkStartupFirstRedirect(report), { syntheticEntries: 1, stockEntries: 0 });
  const padded = Buffer.concat([Buffer.of(1), report, Buffer.of(2)]);
  assert.deepEqual(checkStartupFirstRedirect(padded.subarray(1, -1)), { syntheticEntries: 1, stockEntries: 0 });
});

test("startup-first-redirect rejects malformed framing and synthetic-to-stock substitution before records", () => {
  for (const data of [report.subarray(0, 80), report.subarray(0, -1), Buffer.concat([report, Buffer.of(0)])]) {
    assert.throws(() => checkStartupFirstRedirect(data), /report length mismatch/);
  }
  for (const [offset, value, error] of [[0, 1, /version/], [4, 2, /profile/], [4, 0, /identity lengths/],
    [132, 17, /advance count/]] as const) {
    const changed = Buffer.from(report);
    changed.writeUInt32LE(value, offset);
    assert.throws(() => checkStartupFirstRedirect(changed), error);
  }
});

test("startup-first-redirect pins admissible stock entry readbacks independently of synthetic seeds", () => {
  const stockPrefix = Buffer.from(report);
  words(0, 262144, 68).copy(stockPrefix, 4);
  assert.throws(() => checkStartupFirstRedirect(stockPrefix), /decoded image fingerprint/);
  Buffer.from("158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba", "hex").copy(stockPrefix, 16);
  assert.throws(() => checkStartupFirstRedirect(stockPrefix), /live cover fingerprint/);
  Buffer.from("386b10155693cff1629f52ffa1ee57ea5b49b959f43fb6c35d75ce4fe36e038a", "hex").copy(stockPrefix, 48);
  assert.throws(() => checkStartupFirstRedirect(stockPrefix), /entry state word 0 mismatch/);

  // Independent declaration pins, not stock records: the remaining body is still synthetic and must fail.
  words(0x648abdab, 0x34000080, 0x45000240, 0x82990840, 0xb456b014,
    0, 0, 0, 0, 5, 7, 0x56000140, 0x78234540).copy(stockPrefix, 80);
  assert.throws(() => checkStartupFirstRedirect(stockPrefix), /advance 1 scheduler word 0 mismatch/);
  for (const [word, oldPin] of [
    [0, 0x3a5c2468], [1, 0x31415926], [2, 0x27182819], [3, 0x53a1b2c3], [4, 0x62d4e5f6],
    [9, 3], [10, 2], [11, 0x11816e80], [12, 0x11816e00],
  ]) {
    const changed = Buffer.from(stockPrefix);
    changed.writeUInt32LE(oldPin, 80 + 4 * word);
    assert.throws(() => checkStartupFirstRedirect(changed), new RegExp(`entry state word ${word} mismatch`));
  }
});

test("startup-first-redirect checks scheduler metadata for stepped issue and idle markers", () => {
  assert.throws(() => checkStartupFirstRedirect(swap(at(14), at(15), 6)), /advance 14 scheduler/);
  rejects(12, 2, 5, /advance 12 scheduler/); // First delay has age one, not five remaining.
  rejects(8, 3, 64, /advance 8 scheduler/); // A control commit is not a GPR hazard.
  rejects(14, 3, NONE, /advance 14 scheduler/); // Delay-2 write supplies the first idle's incoming E1.
  rejects(15, 3, 35, /advance 15 scheduler/);
  rejects(14, 4, 1, /advance 14 scheduler issue/); // An idle advance does not issue a packet.
  rejects(13, 4, 0, /advance 13 scheduler issue/);
  rejects(16, 0, 0x8438, /advance 16 scheduler/); // The last issue is before the cut.
  rejects(16, 0, 0x16a70, /advance 16 scheduler/); // The last issue is not at the target.
  rejects(14, 5, 1, /advance 14 event count/); // No addressed work during an idle.
});

test("startup-first-redirect numbers issue images in order without assigning IDs to the idle advances", () => {
  rejects(1, 11, 0, /advance 1 event 1 word 5 mismatch/);
  rejects(2, 11, 1, /advance 2 event 1 word 5 mismatch/); // Old singleton or repeated issue image.
  assert.throws(() => checkStartupFirstRedirect(swap(at(2, 11), at(3, 11), 1)), /advance 2 event 1 word 5 mismatch/);
  rejects(11, 10, 10, /advance 11 event 1 word 4 mismatch/); // The previous B4 commit already has the captured value.
  rejects(13, 29, 12, /advance 13 event 4 word 5 mismatch/);
  rejects(16, 11, 16, /advance 16 event 1 word 5 mismatch/); // The final issue is 14, not advance 16.
});

test("startup-first-redirect requires both same-value MVC commits with their own issue-image sources", () => {
  const reusedImage = Buffer.from(report);
  reusedImage.writeUInt32LE(7, at(8, 10));
  reusedImage.writeUInt32LE(7, at(8, 19));
  assert.throws(() => checkStartupFirstRedirect(reusedImage), /advance 8 event 1 word 4 mismatch/);

  for (const advance of [7, 8]) {
    rejects(advance, 6, 0, /event 1/); // Replace the source with an endpoint-equal literal, not a B4 read.
    rejects(advance, 7, 35, /event 1/); // Another register, same reported value.
    rejects(advance, 12, advance === 7 ? 20 : 18, /event 1/);
    rejects(advance, 13, 1, /event 1/); // The high selector must remain zero.
    const otherImage = advance === 7 ? 8 : 7;
    rejects(advance, 10, otherImage, /event 1 word 4 mismatch/); // Rebind only the source.
    rejects(advance, 19, otherImage, /event 2 word 5 mismatch/); // Rebind only the commit.
    rejects(advance, 18, advance === 7 ? 2 : 1, /event 2/); // The other MVC's sample is not this one.
    rejects(advance, 5, 1, /event count/); // Final zero alone does not establish the addressed write.
  }
});

test("startup-first-redirect rejects late, wrong-source and equal-value substitute branch operands", () => {
  assert.throws(() => checkStartupFirstRedirect(swap(at(11, 6), at(12, 6), 6)), /advance 11 event 1/);
  rejects(11, 7, 35, /advance 11 event 1/);
  rejects(11, 9, 0x27182819, /advance 11 event 1/); // Not the incoming B4 seed.
  rejects(16, 14, 0, /advance 16 event 2/); // Same value without the original capture's definition.
  rejects(16, 16, 0xa5b6c7d8, /advance 16 event 2/); // A live-B4 reread sees the delay clobber.
});

test("startup-first-redirect requires the typed link computation and separately encoded idle count", () => {
  rejects(13, 7, 0x8428, /advance 13 event 1/); // A neighbor's slot happens to yield the same fetch base.
  rejects(13, 9, 0x8430, /advance 13 event 1/); // Slot PC is not the fetch base.
  rejects(13, 12, 17, /advance 13 event 2/); // Not the encoded negative displacement.
  rejects(13, 16, 4, /advance 13 event 2/); // Distinct base and displacement definitions.
  rejects(13, 17, 1, /advance 13 event 2/); // Even with both empty advances still present.
  rejects(13, 20, 4, /advance 13 event 3/); // The add cannot read the same definition twice.
  rejects(13, 21, 8, /advance 13 event 3/);
  rejects(13, 28, 0, /advance 13 event 4/); // Endpoint-equal literal in place of the add result.
});

test("startup-first-redirect requires final E1 commit, consumed operand, PC write, callback and frame finish in order", () => {
  const last = at(16, 6), consume = at(16, 12), pcWrite = at(16, 17);
  const early = Buffer.concat([report.subarray(0, last), report.subarray(consume, pcWrite),
    report.subarray(last, consume), report.subarray(pcWrite)]);
  assert.throws(() => checkStartupFirstRedirect(early), /advance 16 event 1/);
  assert.throws(() => checkStartupFirstRedirect(swap(pcWrite, at(16, 20), 3)), /advance 16 event 3/);
  rejects(16, 5, 7, /advance 16 event count/);
  rejects(16, 15, 2, /advance 16 event 2/); // Width of the actual indirect operand.
  rejects(16, 19, 0x8438, /advance 16 event 3/); // PC callback alone is not the addressed PC write.
  rejects(16, 21, 2, /advance 16 event 4/); // Wrong address space, right numeric target.
  rejects(16, 22, 0x8438, /advance 16 event 4/); // Right PC write, wrong callback destination.
  rejects(16, 24, 0x8438, /advance 16 event 5/);
  rejects(16, 27, 0x8380, /advance 16 event 6/); // PCE1 is not the model PC readback.
  rejects(17, 11, 0x16a70, /final state/); // PCE1 stays unchanged.
});
