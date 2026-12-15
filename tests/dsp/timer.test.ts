import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { checkTimers, timerTrial } from "../../tools/dsp/timer.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const trials = [
  { seed: 0, early: false }, { seed: 0, early: true },
  { seed: 0x5a5a5a5a, early: false }, { seed: 0x5a5a5a5a, early: true },
];
const trialRecords = trials.map(({ seed, early }) => [...timerTrial(seed, early)]);
const records = trialRecords.flat();

// Public synthetic Python timer_trial() at 8d1cd6d2, not probe output.
// Concatenate the four trials in the order above, then zlib-compress and base64-encode.
const pythonReport = inflateSync(Buffer.from(`
eNrtmM1Kw0AUhTP56U8oVGoLLUgprYusXIgPEKsLF10UFCkK0mWWPkLSblxWcONb9BHyLD5Bly6dSW5gMmnqzISC4A3o6aTj
OXMnk/FjtqN4Fxn0OgHtgp7HOwJaaJ9S7af3zTP43iYh+X686lCNPqneQn+qEfswgnaWx7dDqg8v63eX6pwqu78AnYHegfKX
yzc83wiTEbFkq+4YnEZMWUJTcGgqOzQEh4ayQ11wqCs71ASHmrKDIzg4yg624GArO1iCg6XsYAoOprIDERxy7QsZB9axNS46
ZX7EaNmWcWkT+pu+JP5vngsY1Wb5xfqROTytGTdjFvfESPIjZcu6f3C2LtjWuGXk5gavNdo22Da5d6xdfbRdsG2BFdNubrRL
ndEO6IdgHBO2B/njONmrGlZM/FSj6z2xg1w1gU41Q4hlN14hVjZ+WL3qCcSvFGIn1av2IHatUbVXrWr+GZtC3BT+73gQm63W
NhdL5GP5qrNnLBPbgahOodpAp9oVTLIpGd+DuF6h6kCn6rVifB8i+4Xqw2M9633v/RT63RwYVjorb8daC4f2BZnhGfLDq7Jm
9u0f8rO3OfaaOrTPyM/iFvn47/BxylJOwlKmTSqxcoHMKnGznlsZQ+u5lfG0nlsZW+u5lXF2wQ2ZG5kbmRuZG5kbmRuZG5m7
wNxP9GKMPU+VgEb3VGWYm/09K/eZKjI3nknjmTTyMfIx8jHyMfIx8jHyMfIx8jGeSeOZNJ5JI3MjcyNzI3MjcyNz/3vm/gEY
hSi5`, "base64"));
const countdownSizes = [
  [202, 66, 66, 66, 66, 66, 66, 66, 66, 66, 84],
  [202, 66, 66, 78, 78, 78, 78, 78, 78, 78, 84],
];
const watchdogSizes = [87, 87, 87, 87, 119, 127, 119, 127, 119, 119, 127, 127, 151, 159, 159, 167];
const sizes = trials.flatMap(({ early }) => [...countdownSizes[Number(early)], ...watchdogSizes]);
const boundaries = [0];
for (const size of sizes) boundaries.push(boundaries[boundaries.length - 1] + size);
const pythonRecords = sizes.map((_, i) => pythonReport.subarray(boundaries[i], boundaries[i + 1]));

function split(record: Buffer): { events: Buffer; state: number[]; poll: Buffer } {
  const end = 1 + record[0];
  const state = Array.from({ length: 5 }, (_, i) => record.readUInt32LE(end + i * 4));
  state.push(record.readUInt16LE(end + 20));
  return { events: record.subarray(1, end), state, poll: record.subarray(end + 22) };
}

function mismatch(index: number): { message: string } {
  const { seed, early } = trials[Math.floor(index / 27)];
  return { message: `unexpected INT4 result at step ${index % 27} (seed ${seed}, early version: ${early ? "True" : "False"})` };
}

test("timerTrial matches all Python records byte for byte and checkTimers accepts the complete report", () => {
  assert.deepEqual(trialRecords.map(rows => rows.length), [27, 27, 27, 27]);
  assert.deepEqual(records.map(row => row.length), sizes);
  assert.deepEqual([0, 27, 54, 81, 108].map(i => boundaries[i]), [0, 2848, 5780, 8628, 11560]);
  for (const [i, row] of records.entries()) assert.deepEqual(row, pythonRecords[i], `record ${i}`);
  const report = Buffer.concat(records);
  assert.equal(report.length, 11560);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "8c647cb22d4fd041ff9bebff8c15b006b198fbecf0a2d1ed406887231c4ce56f");
  assert.equal(framedRecordSha256(records), "95687bbfa293001cc79b400c9f56c5db66f46384ee577752f1cc26cc2d8c2dfa");
  assert.deepEqual(checkTimers(pythonReport), { records: 108 });
  const padded = new Uint8Array(pythonReport.length + 2);
  padded.set(pythonReport, 1);
  checkTimers(padded.subarray(1, -1));
});

test("the tenth tick and the early version response set ready independently", () => {
  const emptyPoll = Buffer.of(0, 0, 0);
  const versionReply = Buffer.of(1, 0, 12, 4, 3, 0, 5, 4, 1, 4, 3, 0, 2, 4, 1);
  const readyReply = Buffer.of(1, 0, 12, 4, 3, 0, 0x32, 4, 1, 4, 3, 0, 0, 4, 1);
  for (const [normal, early] of [[trialRecords[0], trialRecords[1]], [trialRecords[2], trialRecords[3]]]) {
    for (let step = 0; step <= 10; step++) {
      const tick = split(normal[step]), alternate = split(early[step]);
      assert.deepEqual(tick.state, [0, 0, 0, 10 - step, 0, Number(step === 10)]);
      assert.deepEqual(tick.poll, step === 10 ? readyReply : emptyPoll);
      assert.deepEqual(alternate.events, tick.events);
      assert.deepEqual(alternate.state, [0, 0, 0, 10 - step, 0, Number(step > 3)]);
      assert.deepEqual(alternate.poll, step === 3 ? versionReply : step > 3 ? readyReply : emptyPoll);
    }
    assert.deepEqual(early.slice(10), normal.slice(10));
    assert.deepEqual(split(normal[10]).events.subarray(-6), Buffer.from("0c2283910100", "hex"));
  }
});

test("the heartbeat alternates and watchdog recovery handles channel 1 before channel 0", () => {
  const steps = trialRecords[0].slice(11).map(split);
  assert.deepEqual(steps[0].state, [0, 3, 5, 0, 1, 1]);
  assert.deepEqual(steps[1].state, [0, 6, 10, 0, 0, 1]);
  for (const [probe, { events, poll }] of steps.entries()) {
    assert.equal(poll.length, 0);
    assert.equal(events.length % 8, 0);
    const pairs = Array.from({ length: events.length / 8 }, (_, i) =>
      [events.readUInt32LE(i * 8), events.readUInt32LE(i * 8 + 4)]);
    assert.deepEqual(pairs.slice(4, 6), [
      [0x91835e58, (probe + 1) % 2], [probe % 2 ? 0x81e26094 : 0x81e26090, 1 << 24],
    ]);
    const controls = pairs.filter(([address]) => 0x81c02200 <= address && address < 0x81c02300);
    const expected: number[][] = [];
    for (const bit of [2, 1]) {
      if (probe & (bit << 2)) {
        if (probe & bit) expected.push([0x81c02270, bit]);
        expected.push([0x81c02240, bit]);
      }
    }
    assert.deepEqual(controls, expected, `watchdog input pair ${probe}`);
    if (probe === 15) {
      assert.deepEqual(pairs.slice(6), [
        [0x01c02268, 0x83], [0x81c02270, 2], [0x81c02240, 2], [0x01c00308, 0x40],
        [0x81c00308, 0x42], [0x91835e50, 40],
        [0x01c02268, 0x83], [0x81c02270, 1], [0x81c02240, 1], [0x01c00308, 0x42],
        [0x81c00308, 0x43], [0x91835e4c, 24],
      ]);
    }
  }
});

test("checkTimers rejects the exact damaged reports from the Python controls", () => {
  const cases = [
    [0, 5], // Timer setup store
    [9, -3], // Parser ready too early
    [10, 46], // Final ready halfword
    [10, -3], // Second THR byte
    [11, -6], // Heartbeat
    [30, -9], // Version response
    [54, 1], // Nonzero seed
    [107, 45], // Final GPIO write
  ];
  const damaged = cases.map(([index, byte]) => {
    const bad = Buffer.from(pythonReport);
    bad[boundaries[byte < 0 ? index + 1 : index] + byte] ^= 1;
    return bad;
  });
  const truncated = pythonReport.subarray(0, -1), trailing = Buffer.concat([pythonReport, Buffer.of(0)]);
  assert.equal(framedRecordSha256([...damaged, truncated, trailing]),
    "a217b54881c6288c5335f701f13a48b8f887ebd576a9569cf5e21b90ac2b0cb3");
  for (const [i, [index, byte]] of cases.entries()) {
    assert.throws(() => checkTimers(damaged[i]), mismatch(index), `record ${index}, byte ${byte}`);
  }
  assert.throws(() => checkTimers(truncated), mismatch(107));
  assert.throws(() => checkTimers(trailing), { message: "unexpected trailing INT4 data" });
});

test("checkTimers rejects a bad length byte, reordered accesses, records and trials, and boundary truncation", () => {
  const badLength = Buffer.from(pythonReport);
  badLength[boundaries[10]] ^= 1;
  assert.throws(() => checkTimers(badLength), mismatch(10));

  const last = pythonRecords[107];
  const at = 1 + 7 * 8; // Swap the first channel's interrupt clear and secondary event clear.
  const swapped = Buffer.concat([last.subarray(0, at), last.subarray(at + 8, at + 16),
    last.subarray(at, at + 8), last.subarray(at + 16)]);
  assert.throws(() => checkTimers(Buffer.concat(pythonRecords.with(107, swapped))), mismatch(107));
  assert.throws(() => checkTimers(Buffer.concat(pythonRecords.with(11, pythonRecords[12]).with(12, pythonRecords[11]))),
    mismatch(11));
  assert.throws(() => checkTimers(Buffer.concat([...pythonRecords.slice(27, 54), ...pythonRecords.slice(0, 27),
    ...pythonRecords.slice(54)])), mismatch(3));
  assert.throws(() => checkTimers(Buffer.concat([...pythonRecords.slice(54), ...pythonRecords.slice(0, 54)])), mismatch(0));
  for (const index of [0, 10, 11, 27, 54, 81]) {
    assert.throws(() => checkTimers(pythonReport.subarray(0, boundaries[index])), mismatch(index));
  }
});
