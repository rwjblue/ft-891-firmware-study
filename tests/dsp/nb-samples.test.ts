import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkNbSamples, syntheticNbSamplesReport, syntheticNbSamplesTrial } from "../../tools/dsp/nb-samples.ts";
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
  // Config 1 without bit 12 still calls the biquad, with history at 0x11830f28.
  assert.ok(record(1).includes(Buffer.concat([
    words(0x11811aa8), Buffer.of(0),
    words(0x118088aa, 0x11835c88, 0x118264a0, 0x11830f08, 0x11830f18, 0x11830f28, 0x11835c90, 32),
  ])));
  assert.deepEqual(record(2).subarray(-64, -56), words(bits(1), bits(-0.5)));
  assert.deepEqual(output(3), silent.with(4, 1 / 4).with(5, -1 / 8));
  // Only the cached config and its command halfword change in the update windows.
  const samplesBytes = 144 + 168 + 16;
  const setupBytes = 0xba0 + 560 + 16 + 36;
  const setup = (i: number) => record(i).subarray(-samplesBytes - setupBytes, -samplesBytes);
  const expected = Buffer.from(setup(3));
  for (const offset of [8, 0xba0 + 560 + 6]) {
    assert.equal(expected.readUInt16LE(offset), 1);
    expected.writeUInt16LE(0, offset);
  }
  assert.deepEqual(setup(4), expected);
  assert.deepEqual(output(7).slice(16, 18), [1, -0.5]);
  assert.ok(!record(7).includes(half(0x1183206e, 0)));
});

test("NB reconfiguration clears biquad history without writing previous short power", () => {
  // The active squares still contain 1 and 1/4, but only -1/2 and four zeros qualified.
  const previous = Math.fround((1 + 1 / 4) * Math.fround(1 / 6));
  assert.ok(record(3).includes(Buffer.concat([
    word(0x11830d3c, previous), half(0x11830b70, 5), half(0x11830b70, 5),
    word(0x11830b74, 1 / 4), word(0x91830b74, 1 / 4), half(0x91830b70, 6),
  ])));

  const rebuilt = record(5);
  const updateReturn = rebuilt.indexOf(Buffer.concat([words(0x11808870), Buffer.of(0), words(0x11835c88)]));
  assert.ok(updateReturn > 0);
  const update = rebuilt.subarray(0, updateReturn);
  assert.ok(update.includes(Buffer.concat([words(0x91830f28), Buffer.of(8), words(0, 0)])));
  assert.ok(!update.includes(words(0x91830d3c)));
  // Unlike stock feedback, this fixture's two-tap tail has died out before the rebuild.
  assert.ok(!rebuilt.includes(half(0x91830b70, 1)));
});

test("NB reconfigure clears biquad carry but not previous short power after a sample 31 pulse", () => {
  const previousAndCount = Buffer.concat([word(0x11830d3c, 1 / 6), half(0x11830b70, 0)]);
  const firstOutput = Buffer.concat([words(0x918264a0), Buffer.of(4)]);
  for (const [config, first] of [[1, -0.5], [0x1001, 0]]) {
    const trial = syntheticNbSamplesTrial();
    const pulse = trial.block(1, 0x1005, 0, 31);
    assert.ok(pulse.includes(word(0x11835c90 + 4 * 31, 1)));
    assert.ok(pulse.includes(word(0x91830f28, -0.5)));

    const quiet = trial.block(config, 5, 0, -1);
    const start = quiet.indexOf(word(0x11835c90, first));
    const end = quiet.indexOf(firstOutput, start);
    assert.ok(start > 0 && end > start);
    const events = quiet.subarray(start, end);
    assert.ok(events.includes(previousAndCount));
    assert.ok(events.includes(half(0x91830b70, 1)));
    // The rebuild clears the square slots too, so no later zero qualifies.
    if (config === 0x1001) assert.ok(!quiet.includes(half(0x91830b70, 2)));
  }
});

test("NB hold selects depth, full mode word or replay, including wrapping and carry", () => {
  assert.ok(record(9).includes(Buffer.concat([
    half(0x11830b70, 480), word(0x11830b74, 15), word(0x91830b78, 15 / 480),
    word(0x91830b74, 0), half(0x91830b70, 0),
  ])));
  assert.deepEqual(output(9).slice(16, 18), [1 / 4, -1 / 8]);
  // Seven triggers with a hold of six cover twelve mode reads, even on zero outputs.
  const modeRead = half(0x1183206e, 0);
  function modeReads(i: number): number {
    const data = record(i);
    let count = 0;
    for (let at = data.indexOf(modeRead); at !== -1; at = data.indexOf(modeRead, at + modeRead.length)) count++;
    return count;
  }
  assert.equal(modeReads(9), 12);
  assert.deepEqual(output(17).slice(16, 18), [1 / 8, -1 / 16]);
  assert.deepEqual(output(11), output(13));
  assert.deepEqual(output(11).slice(6, 18), Array.from({ length: 12 }, (_, i) => (462 + i) / 512));
  assert.ok(!record(11).includes(half(0x1183206e, 0)));
  assert.ok(record(13).includes(half(0x1183206e, 5)));
  assert.ok(record(15).includes(half(0x1183206e, 0x105)));
  assert.deepEqual(output(15), output(9));
  assert.deepEqual(output(19).slice(30), [1 / 4, -1 / 8]);
  assert.deepEqual(output(21).slice(0, 3), [-110 / 128, -1 / 128, -2 / 128]);
  assert.ok(record(23).includes(Buffer.concat([
    half(0x91830b6e, 480), half(0x11830b6e, 480), half(0x91830b6e, 0),
  ])));
  assert.ok(record(24).includes(Buffer.concat([half(0x11830f00, 4), half(0x118303dc, 1), half(0x1183206e, 0)])));
  assert.equal(modeReads(24), 4);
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
  // Independent Python oracle hashes of the 20,731-byte update and the update minus its last byte.
  assert.equal(record(6).toString("hex"),
    "592be137965eb5f3f14e0ea31a0e0a6d42f8e5a0975e574d4fd6666358dba377");
  const truncated = Buffer.from("5b60e12ab293400b4e802bacbb993916c87efc96461ed76fa36988028c39e577", "hex");
  const corrupt = Buffer.from(record(6));
  corrupt[31] ^= 1;
  for (const replacement of [corrupt, Buffer.alloc(0), record(8), truncated]) {
    const bad = Buffer.concat([report.subarray(0, offsets[6]), replacement, report.subarray(offsets[7])]);
    assert.throws(() => checkNbSamples(bad), /NB sample record 6 mismatch/);
  }
});

test("checkNbSamples rejects a shortened numerator or denominator coefficient payload", () => {
  // The prefix starts with the two .cinit payloads: 12-byte numerator and 8-byte denominator.
  for (const end of [12, 20]) {
    const short = Buffer.concat([report.subarray(0, end - 1), report.subarray(end)]);
    assert.throws(() => checkNbSamples(short), { message: "unexpected NB sample tables" });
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
