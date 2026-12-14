import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkRtsCosineFolds, cosineFoldTrials, cosineTrials } from "../../tools/dsp/rts-cosine.ts";
import { parseToml } from "../../tools/toml.ts";
import { syntheticCosineFoldsReport, syntheticCosineTable as table } from "./rts-cosine-fixtures.ts";

const report = syntheticCosineFoldsReport();
const tableBytes = 16, callBytes = 499;

// Independently pin the nearest binary32 input word, expected fold integers,
// and true cosine signs at its predecessor, itself and its successor.
const axes: readonly {
  center: number;
  folds: readonly [number, number, number];
  signs: readonly [number, number, number];
  tie?: readonly [delta: number, halfTurns: number];
}[] = [
  { center: 0x416231d6, folds: [5, 5, 5], signs: [1, -1, -1] }, // 9π/2
  { center: 0x4196cbe4, folds: [6, 7, 7], signs: [1, 1, 1], tie: [0, 6.5] }, // 6π
  { center: 0x457fd7ec, folds: [1303, 1303, 1304], signs: [-1, -1, -1], tie: [1, 1303.5] }, // 1303π
  { center: 0x457ff10e, folds: [1304, 1304, 1304], signs: [-1, -1, 1] }, // 2607π/2
];

test("RTS cosine fold calls cover new adjacent inputs at both fold ties and zero crossings", () => {
  const legacy = new Set(Array.from(cosineTrials(table), trial => trial.readUInt32LE(13)));
  let offset = tableBytes;
  for (const sp of [0x11835d20, 0x11835c20]) {
    for (const { center, folds, signs, tie } of axes) {
      for (const delta of [-1, 0, 1]) {
        const positive = report.subarray(offset, offset + callBytes);
        const negative = report.subarray(offset + callBytes, offset + 2 * callBytes);
        offset += 2 * callBytes;
        const word = center + delta;
        assert.equal(positive.readUInt32LE(13), word);
        assert.equal(negative.readUInt32LE(13), word + 0x80000000);
        assert.ok(!legacy.has(word), `already covered: ${word.toString(16)}`);
        assert.equal(positive.readUInt32LE(9), sp);
        assert.deepEqual(positive.subarray(17), negative.subarray(17));
        assert.equal(positive.readUInt32LE(96), 0x118173c0); // truncf boundary
        assert.equal(positive.readUInt32LE(117), folds[delta + 1]);
        if (tie) {
          const q = positive.readFloatLE(113);
          if (delta === tie[0]) assert.equal(q, tie[1]);
          if (delta < tie[0]) assert.ok(q < tie[1]);
        }
        const sample = positive.readFloatLE(callBytes - 96);
        assert.equal(Math.sign(sample), signs[delta + 1]);
        assert.ok(Math.abs(sample - Math.cos(positive.readFloatLE(13))) < 2 ** -23);
      }
    }
  }
  assert.equal(offset, report.length);
});

test("RTS cosine fold stock expectations cannot accept the synthetic coefficient table", () => {
  const catalog = parseToml(readFileSync(new URL("../../data/dsp-reports.toml", import.meta.url), "utf8"));
  const stock = { syntheticCalls: 0, stockCalls: 48 };
  assert.deepEqual(catalog["rts-cosine-folds"], { group: "core", route: "check", bytes: 23968, counts: stock });
  assert.equal(report.length, 23968);
  const result = checkRtsCosineFolds(report);
  assert.deepEqual(result, { syntheticCalls: 48, stockCalls: 0 });
  assert.notDeepEqual(result, stock);
  assert.throws(() => checkRtsCosineFolds(report.subarray(tableBytes)), /coefficients/);
  assert.throws(() => checkRtsCosineFolds(report.subarray(0, tableBytes - 1)), /coefficients/);
  const altered = Buffer.from(table);
  altered[0] ^= 1;
  // The records agree with the altered coefficients; the fingerprint must reject them anyway.
  assert.throws(() => checkRtsCosineFolds(Buffer.concat([altered, ...cosineFoldTrials(altered)])), /coefficients/);
});

test("RTS cosine fold report rejects corrupt, reordered, truncated and extra records", () => {
  const cut = tableBytes + callBytes;
  const [first, second] = [report.subarray(tableBytes, cut), report.subarray(cut, cut + callBytes)];
  const swapped = Buffer.concat([table, second, first, report.subarray(cut + callBytes)]);
  assert.throws(() => checkRtsCosineFolds(swapped), /trial 0 mismatch/);
  for (const field of [117, 241, 259, callBytes - 96, callBytes - 1]) {
    const altered = Buffer.from(report);
    altered[tableBytes + field] ^= 1;
    assert.throws(() => checkRtsCosineFolds(altered), /trial 0 mismatch/);
  }
  assert.throws(() => checkRtsCosineFolds(report.subarray(0, -1)), /trial 47 mismatch/);
  assert.throws(() => checkRtsCosineFolds(Buffer.concat([report, first])), /trailing RTS cosine/);
});
