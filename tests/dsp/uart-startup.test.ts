import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkUartStartup, uartStartupTrials } from "../../tools/dsp/uart-startup.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const trials = [...uartStartupTrials()];
const rows = trials.map(([, record]) => record), report = Buffer.concat(rows);

function readWords(data: Buffer): number[] {
  assert.equal(data.length % 4, 0);
  return Array.from({ length: data.length / 4 }, (_, i) => data.readUInt32LE(4 * i));
}

function accesses(data: Buffer): number[][] {
  const events: number[][] = [];
  for (let i = 0; i < data.length;) {
    const width = data[i + 4];
    events.push([data.readUInt32LE(i), width, data.readUIntLE(i + 5, width)]);
    i += 5 + width;
  }
  return events;
}

test("global startup clears IFR 15:4 without forcing GIE or enabling INT6", () => {
  assert.deepEqual(trials.map(([label, record]) => [label, record.length]), [
    ["global", 16], ["immediate", 317], ["delayed", 344],
    ["global", 16], ["immediate", 317], ["delayed", 344],
  ]);
  assert.deepEqual(readWords(rows[0]), [0x11802000, 2, 0, 0]);
  assert.deepEqual(readWords(rows[3]), [0x11802000, 2, 0xdead0007, 0x20001111]);
  assert.deepEqual(rows.slice(4), rows.slice(1, 3));
});

test("UART0 setup enters PSC0 module 9, polls both status registers and preserves unrelated pins", () => {
  for (const row of [rows[1], rows[2]]) {
    assert.deepEqual(readWords(row.subarray(0, 24)), [0x11817208, 0x1180f1f4, 0x01c10000, 9, 0, 3]);
    assert.deepEqual(accesses(row.subarray(24, 42)), [[0x81c10a24, 4, 3], [0x81c10120, 4, 1]]);
  }
  assert.deepEqual(accesses(rows[1].subarray(42, 78)), [
    [0x01c10128, 4, 0], [0x01c10824, 4, 3], [0x01c1412c, 4, 0], [0x81c1412c, 4, 0x00220000],
  ]);
  assert.deepEqual(accesses(rows[2].subarray(42, 105)), [
    [0x01c10128, 4, 0x40000003], [0x01c10128, 4, 0x40000002],
    [0x01c10824, 4, 0x8302], [0x01c10824, 4, 0x8323], [0x01c10824, 4, 0x8303],
    [0x01c1412c, 4, 0xffffffff], [0x81c1412c, 4, 0xff22ffff],
  ]);
});

for (const { name, data, ier, enabled, pending, cleared, csr, mux, mapped, received } of [
  { name: "immediate", data: rows[1].subarray(78), ier: 0x92, enabled: 0xd2, pending: 0xf0, cleared: 0xb0,
    csr: 0, mux: 0, mapped: 0x00260000, received: 0x7f },
  { name: "delayed", data: rows[2].subarray(105), ier: 0xa5d2, enabled: 0xa5d2, pending: 0xcafefffb, cleared: 0xcafeffbb,
    csr: 0x20001111, mux: 0xc2f75619, mapped: 0xc2a65619, received: 0x83 },
]) {
  test(`${name}: mapping clears pending INT6 before CPU enable and preserves CSR`, () => {
    assert.deepEqual(readWords(data.subarray(43, 67)), [0x11817210, ier, pending, csr, 6, 0x26]);
    assert.deepEqual(accesses(data.subarray(67, 85)), [[0x01800104, 4, mux], [0x81800104, 4, mapped]]);
    assert.deepEqual(readWords(data.subarray(85, 105)), [0x11817218, ier, cleared, csr, 6]);
    assert.deepEqual(readWords(data.subarray(105, 121)), [0x11817220, enabled, cleared, csr]);
  });

  test(`${name}: UART0 writes FCR twice, enables UART IER separately and returns RBR without enqueueing`, () => {
    assert.deepEqual(accesses(data.subarray(0, 43)), [
      [0x81c42030, 2, 0x6001], [0x81c42034, 1, 0], [0x81c42020, 1, 44], [0x81c42024, 1, 1],
      [0x81c4200c, 1, 3], [0x81c42008, 1, 7], [0x81c42008, 1, 1],
    ]);
    assert.deepEqual(accesses(data.subarray(121, 139)), [
      [0x81c42004, 1, 1], [0x81c42000, 1, 0], [0x01c42000, 1, received],
    ]);
    assert.deepEqual(readWords(data.subarray(139, 159)), [0x11802000, enabled, cleared, csr, received]);
    const rings = data.subarray(159);
    assert.deepEqual(rings.subarray(0, 10), Buffer.of(1, 0, 0, 0, 0, 0, 0, 0, 0, 0));
    assert.deepEqual(rings.subarray(10, 42), Buffer.alloc(32, 0x5a));
    assert.deepEqual(rings.subarray(42, 48), Buffer.alloc(6));
    assert.deepEqual(rings.subarray(48), Buffer.alloc(32, 0x5a));
  });
}

test("checkUartStartup accepts the complete report, including an offset Uint8Array view", () => {
  // Fingerprints of the former Python synthetic records, not stock output.
  assert.equal(report.length, 1354);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "679cb0a1d563c6d45d38b5789875eb3a11955bd49a49ae3915d1ed3db4b3ee69");
  assert.equal(framedRecordSha256(rows), "6ea8008f30dce464f3f6879d70de852d91a26bf3a4126b72185bcaceb9993272");
  checkUartStartup(report);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkUartStartup(padded.subarray(1, -1));
});

test("checkUartStartup rejects altered boundaries, accesses, return values and ring state", () => {
  for (const [index, offset, mask] of [
    [0, 12, 1], [1, 4, 4], [1, 12, 1], [2, 74, 0x20], // GIE, PSC link, module, intermediate poll.
    [1, 82, 3], [2, 109, 3], // Halfword width after immediate and delayed PSC setup.
    [2, 188, 0x80], [1, 171, 0x40], // Mux high bit, pending at enable.
    [3, 10, 1], [4, 187, 0x40], [4, 195, 1], // Preserved IFR, CPU IER and CSR.
    [5, -118, 4], [5, -103, 0x80], [5, -84, 0x83], // UART IER address, RBR read tag, A4.
    [5, -80, 1], [5, -70, 1], [5, -38, 1], [5, -1, 1], // Both ring headers and payloads.
  ]) {
    const bad = Buffer.from(rows[index]);
    bad[offset < 0 ? bad.length + offset : offset] ^= mask;
    assert.throws(() => checkUartStartup(Buffer.concat(rows.with(index, bad))), {
      message: `unexpected UART0 startup result (${trials[index][0]})`,
    });
  }
});

test("checkUartStartup rejects reordered FCR writes, trials and seeds, truncation and trailing data", () => {
  const swapped = Buffer.from(rows[1]);
  swapped.set(rows[1].subarray(115, 121), 109);
  swapped.set(rows[1].subarray(109, 115), 115);
  assert.throws(() => checkUartStartup(Buffer.concat(rows.with(1, swapped))), /UART0 startup result \(immediate\)/);
  assert.throws(() => checkUartStartup(Buffer.concat([rows[0], rows[2], rows[1], ...rows.slice(3)])), /\(immediate\)/);
  assert.throws(() => checkUartStartup(Buffer.concat([...rows.slice(3), ...rows.slice(0, 3)])), /\(global\)/);
  assert.throws(() => checkUartStartup(report.subarray(0, 677)), /\(global\)/);
  assert.throws(() => checkUartStartup(report.subarray(0, -1)), /\(delayed\)/);
  assert.throws(() => checkUartStartup(Buffer.concat([report, Buffer.of(0)])), /unexpected trailing UART0 startup data/);
});
