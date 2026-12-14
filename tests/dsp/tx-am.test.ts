import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkTxAm, syntheticTxAmReport } from "../../tools/dsp/tx-am.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const f = Math.fround;
const report = syntheticTxAmReport();
const PREFIX = 100, BLOCK = 15431, IMAGE = 508;
function block(index: number): Buffer {
  return report.subarray(PREFIX + index * BLOCK, PREFIX + (index + 1) * BLOCK);
}

function hex(x: number): string {
  return `0x${bits(x).toString(16).padStart(8, "0")}`;
}

const quarter = f(Math.PI / 2), turn = 4 * quarter;
function advance(phase: number): number {
  const sum = f(phase + quarter);
  return sum > turn ? f(sum - turn) : sum;
}

test("the seeded TX AM phase distinguishes two successive blocks from a restart", () => {
  let phase = 5 / 8;
  for (let i = 1; i <= 64; i++) {
    phase = advance(phase);
    if (i % 4 === 0) assert.equal(phase, 5 / 8 + (i / 4) * 2 ** -21);
    if (i % 32 === 0) assert.equal(block(i === 32 ? 2 : 3).subarray(-IMAGE).readFloatLE(428), phase);
  }
});

test("TX AM advances before mixing and rounds each operation in the signed envelope", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./tx-am.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows) && rows.length === 8);
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  const trial = block(1), output = trial.subarray(-IMAGE + 264, -IMAGE + 392);
  assert.deepEqual(output.subarray(0, 20), Buffer.alloc(20));
  let phase = 0, lastInput = 0, lastOutput = 0, offset = 0;
  for (const [i, row] of rows.entries()) {
    const x = f(((17 * i + 3) % 67 - 33) / 83);
    const feedback = f(f(.999) * lastOutput);
    const dc = f(f(x + feedback) - lastInput);
    const envelope = f(1 + f(f(6.23) * dc));
    phase = advance(phase);
    // At these axes use host sine of a double difference, not the DSP polynomial.
    const arg = f(phase + quarter), n = Math.round(arg / Math.PI);
    const carrier = f((-1) ** n * Math.sin(arg - n * splitPi));
    const mixed = f(f(envelope * carrier) * f(.02));
    assert.deepEqual(row, [hex(phase), hex(dc), hex(mixed)]);
    // Each DC result precedes the updated phase and the unfiltered product.
    for (const [address, sample] of [[0x1183342c, dc], [0x91835ed0, phase], [0x91835bd0 + 4 * i, mixed]]) {
      const event = Buffer.concat([words(address), Buffer.of(4), words(bits(sample))]);
      const at = trial.indexOf(event, offset);
      assert.ok(at >= offset);
      offset = at + event.length;
    }
    // The synthetic cascade is exactly five unit delays.
    assert.equal(output.readFloatLE(4 * (i + 5)), mixed);
    if (i === 0) {
      assert.ok(envelope < 0 && mixed > 0); // No zero clamp; the old phase would give a negative product.
      assert.notEqual(mixed, f(f(envelope * f(.02)) * carrier));
    }
    if (i === 1) {
      assert.notEqual(dc, f(f(x - lastInput) + feedback));
      assert.notEqual(envelope, f(1 + f(6.23) * dc));
    }
    if (i === 3) assert.equal(phase, turn);
    if (i === 7) assert.equal(phase, 2 ** -21);
    lastInput = x;
    lastOutput = dc;
  }
});

test("the five pending samples emerge in reverse section order on the silent follow-on", () => {
  const seeded = block(2).subarray(-IMAGE), follow = block(3).subarray(-IMAGE);
  const pending = Array.from({ length: 5 }, (_, i) => seeded.readUInt32LE(444 + 8 * i));
  assert.equal(new Set(pending).size, 5);
  assert.deepEqual(follow.subarray(264, 284), words(...pending.reverse()));
});

test("checkTxAm distinguishes the synthetic report and rejects missing, changed or reordered records", () => {
  // Independent Python tx_am_blocks with the synthetic unit-delay pair of tables.
  assert.equal(report.length, PREFIX + 4 * BLOCK);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "18e33582d002ef0b94df96ceb0edff855f3e254ba0575fdca08ce6ad1c51c212");
  assert.deepEqual(checkTxAm(report), { syntheticBlocks: 4, stockBlocks: 0 });
  for (const offset of [0, 4, 59, 60, 99]) {
    const bad = Uint8Array.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkTxAm(bad), /TX AM coefficients/);
  }
  for (const bad of [report.subarray(0, 99), report.subarray(PREFIX),
    Buffer.concat([report.subarray(60, PREFIX), report.subarray(0, 60), report.subarray(PREFIX)])]) {
    assert.throws(() => checkTxAm(bad), /TX AM coefficients/);
  }
});

test("checkTxAm rejects changed steps, table reads, histories, output, guards, block order and length", () => {
  for (const [address, width, delta] of [
    [0x11811a70, 0, 13], [0x118148b0, 0, 17], [0x11815dc0, 0, 13], [0x11811aa8, 0, 25],
    [0x11832af0, 1, 5], [0x11832b30, 1, 5], [0x9183108c, 4, 5], [0x91826020, 4, 5],
  ]) {
    const bad = Uint8Array.from(report);
    const at = block(0).indexOf(Buffer.concat([words(address), Buffer.of(width)]));
    assert.ok(at > 0);
    bad[PREFIX + at + delta] ^= 1;
    assert.throws(() => checkTxAm(bad), /TX AM block 0 mismatch/);
  }
  const swapped = Buffer.concat([report.subarray(0, PREFIX), block(0), block(2), block(1), block(3)]);
  assert.throws(() => checkTxAm(swapped), /TX AM block 1 mismatch/);
  const changed = Buffer.from(report);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => checkTxAm(changed), /TX AM block 3 mismatch/);
  assert.throws(() => checkTxAm(report.subarray(0, -1)), /TX AM block 3 mismatch/);
  assert.throws(() => checkTxAm(Buffer.concat([report, Buffer.of(0)])), /after final TX AM block/);
});
