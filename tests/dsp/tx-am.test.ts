import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkTxAm, syntheticTxAmReport } from "../../tools/dsp/tx-am.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const f = Math.fround;
const report = syntheticTxAmReport();
const PREFIX = 100, BLOCK = 15431, IMAGE = 508;
const INPUT = 0x11825f20, OUTPUT = 0x11826020, LOCAL = 0x11835bc8, STORE = 0x80000000;
const LOW = 0x11835bd0, HIGH = 0x11835c50, DC = 0x11833428, PHASE = 0x11835ed0;
const DC_LINK = 0x118149d6, NCO_LINK = 0x118149e4;

function block(index: number): Buffer {
  return report.subarray(PREFIX + index * BLOCK, PREFIX + (index + 1) * BLOCK);
}

function event(address: number, width: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(width), words(...data)]);
}

function byteReads(address: number, data: Buffer): Buffer {
  return Buffer.concat(Array.from(data, (byte, i) => Buffer.concat([event(address + i, 1), Buffer.of(byte)])));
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
  const entry = event(0x11814980, 0, 0x11815c60, 0x11835d08, INPUT, OUTPUT);
  assert.deepEqual(trial.subarray(0, entry.length), entry);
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
    // Each X read reaches DC; its return precedes the oscillator call and updated product.
    for (const expected of [
      event(INPUT + 4 * i, 4, bits(x)),
      event(DC + 4, 4, bits(dc)), event(DC_LINK, 0, DC_LINK, LOCAL, bits(dc)),
      event(0x118148b0, 0, NCO_LINK, LOCAL, PHASE, 0x3fc90fdb),
      event(STORE | PHASE, 4, bits(phase)), event(STORE | (LOW + 4 * i), 4, bits(mixed)),
    ]) {
      const at = trial.indexOf(expected, offset);
      assert.ok(at >= offset, `missing ordered event ${expected.toString("hex")} for sample ${i}`);
      offset = at + expected.length;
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

test("TX AM routes five sections with separate histories and writes Z before reloading it", () => {
  const seeded = block(2), image = seeded.subarray(-IMAGE);
  let offset = 0;
  for (const [i, link] of [0x11814a58, 0x11814a74, 0x11814a94, 0x11814ab8, 0x11814ae0].entries()) {
    const [src, dst] = i % 2 ? [HIGH, LOW] : [LOW, HIGH];
    const hp = 0x11831068 + 8 * i;
    const call = event(0x11811aa8, 0, link, LOCAL, src, 0x11832af0 + 12 * i, 0x11832b30 + 8 * i,
      hp, i === 4 ? OUTPUT : dst, 32);
    const at = seeded.indexOf(call, offset);
    assert.ok(at >= offset, `missing section ${i} call`);
    if (i === 4) {
      // Unit delay: section 5 starts with 9/1024, then adds section 4's first result to -10/1024.
      const z0 = bits(9 / 1024), z1 = bits(-3 / 1024);
      const stores = Buffer.concat([event(STORE | OUTPUT, 4, z0), event(STORE | (OUTPUT + 4), 4, z1)]);
      const wrote = seeded.indexOf(stores, at + call.length);
      const reloaded = seeded.indexOf(event(OUTPUT, 1));
      const reads = byteReads(OUTPUT, words(z0, z1));
      assert.ok(wrote >= at + call.length);
      assert.equal(reloaded, wrote + stores.length);
      assert.deepEqual(seeded.subarray(reloaded, reloaded + reads.length), reads);
    }
    // The caller stores the second history word just after return. Preserve the sign bit of zero.
    const returned = Buffer.concat([event(link, 0, LOCAL), event(STORE | (hp + 4), 4, image.readUInt32LE(448 + 8 * i))]);
    const end = seeded.indexOf(returned, at + call.length);
    assert.ok(end >= at + call.length, `missing section ${i} return and history store`);
    offset = end + returned.length;
  }
});

test("the silent TX AM follow-on reads the saved DC and phase; pending samples emerge in reverse section order", () => {
  const seeded = block(2).subarray(-IMAGE), follow = block(3);
  const dc = byteReads(DC, seeded.subarray(408, 416));
  const phase = event(PHASE, 4, seeded.readUInt32LE(428));
  for (const [tag, saved] of [[event(DC, 1), dc], [event(PHASE, 4), phase]]) {
    const at = follow.indexOf(tag);
    assert.ok(at >= 0);
    assert.deepEqual(follow.subarray(at, at + saved.length), saved);
  }
  const pending = Array.from({ length: 5 }, (_, i) => seeded.readUInt32LE(444 + 8 * i));
  assert.equal(new Set(pending).size, 5);
  assert.deepEqual(follow.subarray(-IMAGE + 264, -IMAGE + 284), words(...pending.reverse()));
  assert.notDeepEqual(follow.subarray(-IMAGE + 264, -IMAGE + 392), block(0).subarray(-IMAGE + 264, -IMAGE + 392));
});

test("checkTxAm distinguishes the synthetic report and rejects missing, changed or reordered records", () => {
  // The fingerprint was checked byte-for-byte against the retired Python model.
  assert.equal(report.length, PREFIX + 4 * BLOCK);
  const tables = Buffer.alloc(PREFIX); // Five [0, 1, 0] triples and then five zero pairs.
  for (let at = 4; at < 60; at += 12) tables.writeFloatLE(1, at);
  assert.deepEqual(report.subarray(0, PREFIX), tables);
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
  const denominatorAndBody = report.subarray(60), body = report.subarray(PREFIX);
  const shortNumerator = Buffer.concat([tables.subarray(0, 52), denominatorAndBody]);
  const shortDenominator = Buffer.concat([tables.subarray(0, PREFIX - 4), body]);
  assert.throws(() => checkTxAm(shortNumerator), /TX AM coefficients/);
  assert.throws(() => checkTxAm(shortDenominator), /TX AM coefficients/);
  // Zero padding after the numerator can look like part of the zero denominator,
  // but the probe omits the .cinit alignment gap and the block must start at byte 100.
  const padded = Buffer.concat([report.subarray(0, 60), Buffer.alloc(4), report.subarray(60)]);
  assert.throws(() => checkTxAm(padded), /TX AM block 0 mismatch/);
});

test("checkTxAm rejects self-consistent feedback tables and a feedback body with the unit-delay prefix", () => {
  const alternate = syntheticTxAmReport({ firstSectionFeedback: true });
  // This 0.5 denominator control matched the retired Python model byte-for-byte.
  assert.equal(createHash("sha256").update(alternate).digest("hex"),
    "e2a84ea5f3c3f990164c04cbb8f4fa67e24a56df96f7aba3d2f3730ba0a4e0be");
  assert.throws(() => checkTxAm(alternate), /TX AM coefficients/);
  const mismatched = Buffer.concat([report.subarray(0, PREFIX), alternate.subarray(PREFIX)]);
  assert.throws(() => checkTxAm(mismatched), /TX AM block 0 mismatch/);
});

test("checkTxAm rejects changed routing, steps, state, tables, output, guards, block order and length", () => {
  for (const [address, width, delta] of [
    [0x11814980, 0, 13], [0x11814980, 0, 17], [INPUT, 4, 5], [PHASE, 4, 5],
    [0x11811a70, 0, 13], [DC_LINK, 0, 13], [0x118148b0, 0, 17], [0x11815dc0, 0, 13],
    [NCO_LINK, 0, 13], [0x11811aa8, 0, 25],
    [0x11832af0, 1, 5], [0x11832b30, 1, 5], [0x9183108c, 4, 5], [STORE | OUTPUT, 4, 5],
  ]) {
    const bad = Uint8Array.from(report);
    const tag = event(address, width);
    const at = block(0).indexOf(tag);
    assert.ok(at >= 0, `missing event ${tag.toString("hex")}`);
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
