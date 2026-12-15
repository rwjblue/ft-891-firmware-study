import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRxContourCoeff, rxContourCoeffTrials, syntheticContourGainTable } from "../../tools/dsp/rx-contour-coeff.ts";
import { parseToml } from "../../tools/toml.ts";

const table = syntheticContourGainTable();
const records = [...rxContourCoeffTrials(table)];
const report = Buffer.concat([table, ...records]);
const tableBytes = 324, recordBytes = 400;
const state = 254 + 8;

function taps(record: Buffer): number[] {
  return [40, 44, 48, 60, 64].map(offset => record.readFloatLE(state + offset));
}

test("RX Contour coefficient trials check gain clamps, signed wrap and both divisors", () => {
  const indexes = [0, 0, 33, 40, 47, 80, 80, 0];
  const gain = [0.375, 0.375, 0.890625, 1, 1.4375, 3.5, 3.5, 0.375];
  const divisor = [0.375, 0.375, 5.34375, 2, 6, 14, 14, 0.75];
  for (let i = 0; i < 16; i++) {
    const record = records[i], row = i % 8;
    assert.equal(record.length, recordBytes);
    assert.equal(record.readUInt32LE(60), 0x118327d0 + 4 * indexes[row]);
    assert.equal(record.readFloatLE(state + 12), gain[row]);
    assert.equal(record.readFloatLE(104), divisor[row]);
    assert.equal(record.readUInt32LE(92), 0x11811ca0);
    assert.equal(record.readUInt32LE(117), 0x11811cb0);
    assert.equal(record.readUInt32LE(142), 0x11811cb8);
  }
  // Equal clamped gains yield equal taps even with opposite preloaded gate values.
  assert.deepEqual(taps(records[0]), taps(records[1]));
  assert.deepEqual(taps(records[5]), taps(records[6]));
  assert.equal(records[5].readUInt16LE(state + 22), 1);
  assert.equal(records[6].readUInt16LE(state + 22), 0);
});

test("RX Contour coefficient trials pin zero-angle taps and non-unity arithmetic", () => {
  // q = 0 gives pole = 1 and the gain correction vanishes. The middle taps
  // must reflect only the two prepared cosine values, not a real cos(0).
  assert.deepEqual(taps(records[3]), [1, -1, 1, -1, 1]);
  assert.deepEqual(taps(records[11]), [1, 0.5, 1, 0.5, 1]);
  assert.equal(records[3].readUInt32LE(108), 0);
  assert.equal(records[3].readUInt32LE(133), 0x3f800000);

  // Independent real-number form: 700 Hz, width 3 and gain 1.4375.
  // Use a bound for the rounded reciprocal and intermediate binary32 operations.
  const q = 7 * Math.PI / 360;
  const pole = (1 - q) / (1 + q);
  const correction = (1.4375 - 1) * (1 - pole) / 2;
  const middle = -(1 + pole) / 2;
  const expected = [1 + correction, middle, pole - correction, middle, pole];
  for (const [i, actual] of taps(records[4]).entries()) {
    assert.ok(Math.abs(actual - expected[i]) < 2 ** -21, `tap ${i}`);
  }
});

test("RX Contour synthetic tables cannot meet the stock catalog", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  assert.deepEqual(catalog["rx-contour-coeff"], {
    group: "rx", route: "check", bytes: 6724, counts: { syntheticCalls: 0, stockCalls: 16 },
  });
  assert.equal(report.length, 6724);
  assert.deepEqual(checkRxContourCoeff(report), { syntheticCalls: 16, stockCalls: 0 });
  const changed = Buffer.from(table);
  changed.writeFloatLE(0.5, 0);
  assert.throws(() => checkRxContourCoeff(Buffer.concat([changed, ...rxContourCoeffTrials(changed)])), /gain table/);
  assert.throws(() => checkRxContourCoeff(report.subarray(tableBytes)), /gain table/);
  assert.throws(() => checkRxContourCoeff(report.subarray(0, tableBytes - 1)), /gain table/);
});

test("RX Contour coefficient report rejects reordered, corrupted, short and trailing records", () => {
  assert.throws(() => checkRxContourCoeff(Buffer.concat([table, records[1], records[0], ...records.slice(2)])), /trial 0/);
  for (const field of [13, 60, 100, 108, 133, 154, 158, state + 22, state + 24, state + 40, 342, 399]) {
    const altered = Buffer.from(report);
    altered[tableBytes + field] ^= 1;
    assert.throws(() => checkRxContourCoeff(altered), /trial 0/);
  }
  assert.throws(() => checkRxContourCoeff(report.subarray(0, -1)), /trial 15/);
  assert.throws(() => checkRxContourCoeff(Buffer.concat([report, records[0]])), /trailing/);
});
