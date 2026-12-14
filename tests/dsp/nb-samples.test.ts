import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkNbSamples, syntheticNbSamplesReport } from "../../tools/dsp/nb-samples.ts";
import { bits, value, words } from "../../tools/dsp/words.ts";

const report = syntheticNbSamplesReport();
// Record boundaries from the Python oracle with the synthetic two-tap filter.
const offsets = [68, 4167, 37233, 53877, 70169, 74236, 107302, 107334, 123867, 123899, 141135,
  141167, 158571, 158603, 176091, 176123, 193359, 193391, 210627, 210659, 234832, 234864, 276203,
  276235, 293484, 309621, 309653, 326567, 326599, 342889, 342921, 359211, 359243, 376041, 376073,
  392871, 392903, 409819];
function record(i: number): Buffer {
  return report.subarray(offsets[i], offsets[i + 1]);
}

function output(i: number): number[] {
  const block = record(i).subarray(-320, -192);
  return Array.from({ length: 32 }, (_, j) => block.readFloatLE(4 * j));
}

function half(address: number, x: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(2, x, x >> 8)]);
}

function word(address: number, x: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(4), words(bits(x))]);
}

test("NB previous-power and trigger comparisons at equality and adjacent binary32 words", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./nb-samples.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows) && rows.length === 6);
  const f = Math.fround;
  const factor = f(10 ** 0.3);
  for (const [i, row] of rows.entries()) {
    assert.ok(Array.isArray(row) && row.length === 6);
    const [x, previousWord, referenceWord, count, accumulate, trigger] = row;
    for (const word of [previousWord, referenceWord]) assert.match(word, /^0x[0-9a-f]{8}$/);
    const previous = value(Number(previousWord));
    const reference = value(Number(referenceWord));
    const power = f(x * x * f(1 / 6));
    // Both test squares and these integer-scaled products are exact in binary64.
    assert.equal(accumulate, 2 * x * x < 5 * previous);
    const mean = count === 480 && accumulate ? 15 / 480 : reference;
    const threshold = f(f(mean * factor) * factor);
    assert.equal(trigger, power > threshold);
    const trial = record(26 + 2 * i);
    const start = trial.indexOf(word(0x11835c90, x));
    const end = trial.indexOf(word(0x918264a0, trigger ? -1 / 8 : -1 / 2), start);
    assert.ok(start > 0 && end > start);
    const events = trial.subarray(start, end);
    assert.ok(events.includes(word(0x11830d3c, previous)));
    assert.equal(events.includes(half(0x11830b70, count)), accumulate);
    assert.ok(events.includes(word(0x11830b78, mean)));
    assert.equal(events.includes(half(0x91830f00, 6)), trigger);
    assert.equal(output(26 + 2 * i)[0], trigger ? -1 / 8 : -1 / 2);
    if (i < 3) {
      assert.deepEqual([x, count, previous], [1, 0, f(0.4)]);
      assert.equal(Number(referenceWord), 0x3d2b7a66 + i - 1);
      assert.equal(threshold, value(0x3e2aaaab + i - 1));
      // Rounding the double comparison first loses a qualifying sample.
      assert.equal(f(2.5 * previous), x * x);
      if (i === 1) assert.ok(f(reference * f(factor * factor)) < power);
    } else {
      assert.deepEqual([x, count, reference], [1.25, 480, 1 / 8]);
      assert.equal(Number(previousWord), 0x3f200000 + i - 4);
      assert.ok(power < f(f(reference * factor) * factor));
    }
  }
});

test("NB bypass preserves the impulse; a live untriggered block still delays it", () => {
  const silent = Array<number>(32).fill(0);
  for (const i of [0, 4]) {
    assert.deepEqual(output(i), silent.with(26, 1));
    assert.ok(record(i).includes(words(0x11808308)));
    assert.ok(!record(i).includes(words(0x11811aa8)));
  }
  for (const i of [1, 2, 5]) assert.deepEqual(output(i), silent);
  assert.deepEqual(record(2).subarray(-64, -56), words(bits(1), bits(-0.5)));
  assert.deepEqual(output(3), silent.with(4, 1 / 4).with(5, -1 / 8));
  // Unlike stock feedback, the synthetic two-tap tail has already died out.
  assert.ok(!record(5).includes(half(0x91830b70, 1)));
  assert.deepEqual(output(7).slice(16, 18), [1, -0.5]);
  assert.ok(!record(7).includes(half(0x1183206e, 0)));
});

test("NB hold selects depth, full mode word or replay, including wrapping and carry", () => {
  assert.deepEqual(output(9).slice(16, 18), [1 / 4, -1 / 8]);
  assert.deepEqual(output(17).slice(16, 18), [1 / 8, -1 / 16]);
  assert.deepEqual(output(11), output(13));
  assert.deepEqual(output(11).slice(6, 18), Array.from({ length: 12 }, (_, i) => (462 + i) / 512));
  assert.ok(!record(11).includes(half(0x1183206e, 0)));
  assert.ok(record(13).includes(half(0x1183206e, 5)));
  assert.ok(record(15).includes(half(0x1183206e, 0x105)));
  assert.deepEqual(output(15), output(9));
  assert.deepEqual(output(19).slice(30), [1 / 4, -1 / 8]);
  assert.deepEqual(output(21).slice(0, 3), [-110 / 128, -1 / 128, -2 / 128]);
  assert.ok(record(23).includes(Buffer.concat([half(0x11830b6e, 480), half(0x91830b6e, 0)])));
  assert.ok(record(24).includes(Buffer.concat([half(0x11830f00, 4), half(0x118303dc, 1), half(0x1183206e, 0)])));
  assert.deepEqual(output(24).slice(2, 4), [1 / 4, -1 / 8]);
});

test("checkNbSamples identifies the synthetic report and rejects changed tables and update digests", () => {
  assert.equal(report.length, 409819);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "ce9004d427386765d7b4640d22469f97cbec738427e58802e5432aaa8d28446f");
  assert.deepEqual(checkNbSamples(report), { syntheticRecords: 37, stockRecords: 0 });
  for (const offset of [0, 12, 20, 28, 32, 44, 56, 67]) {
    const bad = Uint8Array.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkNbSamples(bad), /NB sample tables/);
  }
  assert.throws(() => checkNbSamples(report.subarray(0, 67)), /NB sample tables/);
  const digests = offsets.slice(0, -1).map((_, i) => record(i)).filter(data => data.length === 32);
  assert.equal(digests.length, 15);
  const corrupt = Buffer.from(record(6));
  corrupt[31] ^= 1;
  for (const replacement of [corrupt, Buffer.alloc(0), record(8)]) {
    const bad = Buffer.concat([report.subarray(0, offsets[6]), replacement, report.subarray(offsets[7])]);
    assert.throws(() => checkNbSamples(bad), /NB sample record 6 mismatch/);
  }
});

test("checkNbSamples checks linked calls, pending stores, guards, block order and exact length", () => {
  const pulse = record(2);
  for (const [address, width, delta] of [
    [0x11808308, 0, 5], [0x11811aa8, 0, 25], [0x91830f2c, 4, 5], [0x11808500, 0, 13],
    [0x11835c90 + 4 * 26, 4, 4], [0x918264a0, 4, 5], [0x11800000, 0, 9],
  ]) {
    const bad = Uint8Array.from(report);
    const pos = pulse.indexOf(Buffer.concat([words(address), Buffer.of(width)]));
    assert.ok(pos > 0);
    bad[offsets[2] + pos + delta] ^= 1;
    assert.throws(() => checkNbSamples(bad), /NB sample record 2 mismatch/);
  }
  for (const offset of [-329, -328, -320, -168, -1]) {
    const bad = Uint8Array.from(report);
    bad[offsets[3] + offset] ^= 1;
    assert.throws(() => checkNbSamples(bad), /NB sample record 2 mismatch/);
  }
  const swapped = Buffer.concat([report.subarray(0, offsets[2]), record(3), pulse, report.subarray(offsets[4])]);
  assert.throws(() => checkNbSamples(swapped), /NB sample record 2 mismatch/);
  assert.throws(() => checkNbSamples(report.subarray(0, -1)), /NB sample record 36 mismatch/);
  assert.throws(() => checkNbSamples(Buffer.concat([report, Buffer.of(0)])), /extra NB sample records/);
});
