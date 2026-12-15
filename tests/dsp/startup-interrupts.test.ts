import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkStartupInterrupts, startupInterruptTrials } from "../../tools/dsp/startup-interrupts.ts";
import { words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const trials = [...startupInterruptTrials()];
const records = trials.map(([, record]) => record);
const report = Buffer.concat(records);
const rows = records.map(record => Array.from({ length: record.length / 4 }, (_, i) => record.readUInt32LE(i * 4)));
const labels = [
  "seed 0x0, CSR low 0", "seed 0x0, CSR low 1", "seed 0x0, CSR low 2", "seed 0x0, CSR low 3",
  "seed 0x5a5a5a5a, CSR low 0", "seed 0x5a5a5a5a, CSR low 1", "seed 0x5a5a5a5a, CSR low 2", "seed 0x5a5a5a5a, CSR low 3",
  "changed callback 0", "changed callback 1", "isolated PLL",
];

test("startupInterruptTrials matches the ordered synthetic records and complete little-endian report", () => {
  assert.deepEqual(trials.map(([label]) => label), labels);
  assert.deepEqual(records.map(record => record.length / 4), [472, 346, 346, 346, 346, 346, 346, 472, 346, 346, 126]);
  assert.equal(report.length, 15_352);
  // Fingerprints of the former Python synthetic records, not stock output.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "6754cd5604cc2cc73945425b7bf1a204a6633986f2ec087eb304eff35dce00f6");
  assert.equal(framedRecordSha256(records), "06bfe3616b1abb9ff03fbdfe38c8944fc0b1538fcc60d4b0b86c2dcc66078c0a");
  checkStartupInterrupts(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkStartupInterrupts(padded.subarray(1, -1));
});

// Entry CSR, entry TSR, IER, TSR after DINT, masked CSR, enabled CSR.
// The second seed puts opposite low bits in CSR and TSR.
const states = [
  [0, 0x50000000, 0, 0x50000000, 0, 1],
  [1, 0x50000001, 0, 0x50000002, 0, 1],
  [2, 0x50000002, 0, 0x50000000, 2, 3],
  [3, 0x50000003, 0, 0x50000002, 2, 3],
  [0x12340040, 0x50000001, 0x3fa, 0x50000002, 0x12340040, 0x12340041],
  [0x12340041, 0x50000000, 0x3fa, 0x50000000, 0x12340040, 0x12340041],
  [0x12340042, 0x50000003, 0x3fa, 0x50000002, 0x12340042, 0x12340043],
  [0x12340043, 0x50000002, 0x3fa, 0x50000000, 0x12340042, 0x12340043],
];
const unchanged = [0x11800000, 0, 0x150]; // ISTP, ICR, IFR

test("the idle label precedes controller entry; only its return writes TSR then CSR and leaves IER alone", () => {
  for (const [i, [csr, tsr, ier, after, masked]] of states.entries()) {
    assert.deepEqual(rows[i].slice(0, 64), [
      0x11815000, csr, tsr, ier, ...unchanged,
      0x11817380, 0x11815004, csr, tsr, ier, 0x11815004, 5,
      0x11815a20, 0x11815018, csr, tsr, ier, 0x01e27000, 3, 0, 3, 0x11815018, 5,
      0x11815020, csr,
      0x11815d84, 0x11815020, csr, tsr, ier, 0x11815020, 5,
      0x11815020, csr,
      2, 0x11815020, csr, after, ier, ...unchanged,
      1, 0x11815020, masked, after, ier, ...unchanged,
      0x11814258, 0x11815040, masked, after, ier, 1, 39, 0, 1, 0, 4, 5,
    ], labels[i]);
  }
});

test("all 37 dispatches keep their links and only the command loop sees GIE forced on", () => {
  for (const [i, [, , ier, tsr, masked, enabled]] of states.entries()) {
    const row = rows[i];
    const start = i === 0 || i === 7 ? 217 : 91; // Live PLL setup adds 126 words.
    assert.equal(row[start], 0x1180f810);
    assert.deepEqual(row.slice(start - 27, start - 18), [
      0x11815040, 5, 0x11816860, 0x11815044, masked, tsr, ier, 0x11815044, 5,
    ]);
    const initializers = row.slice(start, row.indexOf(0x81e26094, start)); // Ends at the first late GPIO store.
    assert.equal(initializers.length, 29 * 7, labels[i]); // Five earlier calls and three loop calls make 37.
    for (let j = 0; j < initializers.length / 7; j++) {
      const offset = 7 * j, link = 0x118150c4 + 4 * j;
      assert.deepEqual(initializers.slice(offset + 1, offset + 7), [link, masked, tsr, ier, link, 5]);
    }
    for (const [target, link] of [[0x11817200, 0x118150d4], [0x1180f9c0, 0x11815128], [0x1180b840, 0x11815134]]) {
      const index = row.indexOf(target);
      assert.deepEqual(row.slice(index + 1, index + 3), [link, masked]);
    }
    assert.deepEqual(row.slice(-39), [
      0x11815158, masked, enabled, 1, 0x11815158, enabled, tsr, ier, ...unchanged,
      0x1180eb20, 0x11815164, enabled, tsr, ier, 0x11815164, 5,
      0x11804a84, 0x11815168, enabled, tsr, ier, 0x11815168, 5,
      0x11815170, enabled,
      0x1180eb20, 0x11815164, enabled, tsr, ier, 0x1180eb20, enabled, tsr, ier, ...unchanged,
    ], labels[i]);
  }
});

test("the SPI callback reaches UART and the final callback supplies current CSR to B0 between GPIO stores", () => {
  for (const [i, current, tsr] of [[8, 0x24000002, 0x50000000], [9, 0x24000003, 0x50000002]]) {
    const row = rows[i];
    assert.deepEqual(row.slice(112, 126), [
      0x1181306c, 0x118150d0, 0, tsr, 0, 0x118150d0, 5,
      0x11817200, 0x118150d4, 0x11000003, tsr, 0, 0x118150d4, 5,
    ]);
    assert.deepEqual(row.slice(287, 318), [
      0x1180b840, 0x11815134, 0x11000003, tsr, 0, 0x11815134, 5,
      0x81e26094, 0x1000000, 0x11815150, current,
      0x81e26094, 0x2000000, 0x11815154, current, current,
      0x81e26090, 0x8000000, 0x81e26090, 0x4000000,
      0x11815158, current, 0x24000003, 1, 0x11815158, 0x24000003, tsr, 0, ...unchanged,
    ]);
    assert.deepEqual(row.slice(-7), [0x1180eb20, 0x24000003, tsr, 0, ...unchanged]);
  }
});

test("two live PLL calls and one isolated call preserve the saved link across all four counter delays", () => {
  assert.deepEqual(rows.flatMap((row, i) => row.includes(0x118142a0) ? [i] : []), [0, 7, 10]);
  for (const [i, start, link, csr, tsr, ier] of [
    [0, 64, 0x11815040, 0, 0x50000000, 0],
    [7, 64, 0x11815040, 0x12340042, 0x50000000, 0x3fa],
    [10, 0, 0x11800000, 3, 2, 0x130],
  ]) {
    const pll = rows[i].slice(start, start + 126);
    const entry = [link, csr, tsr, ier, ...(i === 10 ? [0, 0, 0] : unchanged)];
    assert.deepEqual(pll.slice(0, 7), entry);
    for (const [offset, resume, count, stores, reads] of [
      [19, 0x118142a0, 2, 4, 6], [47, 0x118142ec, 300, 302, 602],
      [80, 0x118143cc, 40, 42, 82], [93, 0x118143da, 300, 302, 602],
    ]) {
      assert.deepEqual(pll.slice(offset, offset + 10), [
        resume, count, tsr + 0x4000, tsr, resume, resume, 0x11835d20, stores, reads, 0xffffffff,
      ]);
    }
    assert.deepEqual(pll.slice(57, 80), [
      0x81c11110, 39, 0x81c11114, 0x8000, 0x81c11128, 0x8001, 0x01c1113c,
      0x81c11118, 0x8000, 0x81c1111c, 0x8001, 0x81c11160, 0x8003,
      0x81c11168, 0x8000, 0x81c11120, 0x8004, 0x81c1116c, 0x8005,
      0x01c11138, 0x81c11138, 1, 0x01c1113c,
    ]);
    assert.equal(pll.filter(word => word === 0x01c1113c).length, 2);
    assert.deepEqual(pll.slice(-12), [link, link, 0xffffffff, 0x11835d20, 2, ...entry]);
  }
});

test("checkStartupInterrupts rejects bad links, early enable, write attribution, masks, B0 and PLL events", () => {
  // Trial, field within the signature, bit mask, then the identifying words.
  for (const [i, field, mask, ...signature] of [
    [0, 1, 4, 0x11815d84, 0x11815020],
    [0, 1, 1, 0x11815020, 0, 0x11815d84],
    [0, 0, 3, 2, 0x11815020, 0, 0x50000000],
    [0, 2, 2, 1, 0x11815020, 0, 0x50000000],
    [0, 4, 0x40, 0x11817200, 0x118150d4],
    [0, 4, 2, 0x1180f9c0, 0x11815128],
    [0, 2, 1, 1, 0x11815158, 1],
    [8, 2, 2, 0x11815154, 0x24000002, 0x24000002],
    [0, 1, 1, 0x118142ec, 300],
    [0, 3, 1, 0x118143cc, 0x118143cc, 0x11835d20, 42],
    [0, 1, 4, 0x11815040, 0x11815040, 0xffffffff, 0x11835d20, 2],
    [10, 4, 1, 0x11800000, 0x11800000, 0xffffffff, 0x11835d20, 2],
    [0, 0, 4, 0x01c1113c],
  ]) {
    const offset = records[i].indexOf(words(...signature));
    assert.ok(offset >= 0 && offset % 4 === 0, `missing word signature in ${labels[i]}`);
    const bad = records.slice();
    bad[i] = Buffer.from(records[i]);
    bad[i][offset + field * 4] ^= mask;
    assert.throws(() => checkStartupInterrupts(Buffer.concat(bad)), {
      message: `unexpected startup interrupt result (${labels[i]})`,
    });
  }
});

test("checkStartupInterrupts rejects reordered writes and trials, truncation at each boundary and trailing data", () => {
  // Swap the TSR and CSR writes even though their snapshots agree for the first trial.
  const reversed = Buffer.from(report);
  reversed.set(report.subarray(36 * 4, 44 * 4), 44 * 4);
  reversed.set(report.subarray(44 * 4, 52 * 4), 36 * 4);
  assert.throws(() => checkStartupInterrupts(reversed), /startup interrupt result \(seed 0x0, CSR low 0\)/);
  let end = 0;
  for (const [i, record] of records.entries()) {
    const error = { message: `unexpected startup interrupt result (${labels[i]})` };
    end += record.length;
    assert.throws(() => checkStartupInterrupts(report.subarray(0, end - 1)), error);
    if (i + 1 < records.length) {
      const swapped = records.slice();
      [swapped[i], swapped[i + 1]] = [records[i + 1], record];
      assert.throws(() => checkStartupInterrupts(Buffer.concat(swapped)), error);
    }
  }
  assert.throws(() => checkStartupInterrupts(Buffer.concat([report, Buffer.of(0)])), /trailing startup interrupt data/);
});
