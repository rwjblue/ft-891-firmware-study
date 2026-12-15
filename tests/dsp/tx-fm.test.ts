import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxFm, txFmTrials } from "../../tools/dsp/tx-fm.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const blocks = [...txFmTrials()], report = Buffer.concat(blocks);
const IMAGE = 460; // Guarded X/Y/Z, command, state and stack guards.
const f = Math.fround, quarter = f(Math.PI / 2), turn = 4 * quarter;
const ENTRY = 0x118120cc, LINK = 0x11815c48, STEP_LINK = 0x1181224c;
const SP = 0x11835d08, LOCAL = 0x11835cd0, STORE = 0x80000000;
const X = 0x11825f20, Y = 0x11825fa0, Z = 0x11826020;
const DEV = 0x118320bc, CACHE = 0x11835dcc, GAIN = 0x11835dd0, INCREMENT = 0x11835dd4, PHASE = 0x11835dd8;
const stepCall = boundary(0x118148b0, STEP_LINK, LOCAL, PHASE);
const stepReturn = boundary(STEP_LINK, STEP_LINK, LOCAL);
const mathCall = boundary(0x11815dc0, 0x11814976, LOCAL - 8);
const rejectedStep = Buffer.concat([access(STORE | LOCAL, 4, STEP_LINK), access(LOCAL, 4, STEP_LINK)]);

function header(address: number, width: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(width)]);
}

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([header(pc, 0), words(...registers)]);
}

function access(address: number, width: 2 | 4, value: number): Buffer {
  return Buffer.concat([header(address, width), words(value).subarray(0, width)]);
}

function eventOffset(data: Buffer, event: Buffer, start = 0): number {
  const at = data.indexOf(event, start);
  assert.ok(at >= start, `missing event at or after byte ${start}`);
  return at;
}

function expectAt(data: Buffer, at: number, event: Buffer): number {
  assert.deepEqual(data.subarray(at, at + event.length), event, `event at byte ${at}`);
  return at + event.length;
}

function countEvents(data: Buffer, event: Buffer): number {
  let count = 0;
  for (let at = data.indexOf(event); at !== -1; at = data.indexOf(event, at + event.length)) count++;
  return count;
}

function advance(phase: number, step: number): number {
  if (step < 0) return phase;
  const sum = f(phase + step);
  return sum > turn ? f(sum - turn) : sum;
}

test("zero deviation produces a quarter-turn carrier even on changing signed inputs", () => {
  const image = blocks[0].subarray(-IMAGE);
  const splitPi = 3.140625 + f(Math.PI - 3.140625);
  let phase = 0;
  for (let i = 0; i < 32; i++) {
    phase = advance(phase, quarter);
    assert.equal(image.readFloatLE(8 + 4 * i), f(((17 * i + 3) % 67 - 33) / 37));
    // At these axes host sine of the reduced argument suffices, independently of the fast polynomial.
    const arg = f(phase + quarter), n = Math.round(arg / Math.PI);
    const sample = f((-1) ** n * Math.sin(arg - n * splitPi));
    assert.equal(image.readFloatLE(264 + 4 * i), f(sample * f(0.07315)));
  }
  assert.equal(image.readFloatLE(436), 2 ** -21);
});

test("txFmTrials preserves routing, cache access order and phase across all sample steps", () => {
  // Exact dyadic controls for the separately rounded gain, turns and radians conversions.
  const commands = [0, 220, 220, 0, 220, 476, 476, -1024];
  const gain220 = 3312941 / 2 ** 9, inc220 = 14210267 / 2 ** 25, inc476 = 15372927 / 2 ** 24;
  const gains = [0, gain220, gain220, 0, -7.5, 14000, 14000, -15420235 / 2 ** 9];
  const increments = [0, inc220, inc220, 0, 0.25, inc476, inc476, -16535585 / 2 ** 23];
  assert.notEqual(gain220, f(220 * 500 / 17));
  assert.notEqual(inc220, f(f(gain220 / 96000) * turn));
  assert.equal(countEvents(report, stepCall), 256);
  assert.equal(countEvents(report, mathCall), 249);
  let phase = 0, scaleDifferences = 0;
  const rejected = [];
  for (const [i, block] of blocks.entries()) {
    const image = block.subarray(-IMAGE), dev = commands[i], gain = gains[i], inc = increments[i];
    const cached = i % 4 === 0 ? dev : commands[i - 1];
    const [src, dst, a6, inputs, outputs] = i < 4 ? [X, Z, Z, 8, 264] : [Z, X, Y, 264, 8];
    if (i === 4) phase = 5 / 8;
    const oldPhase = phase;
    expectAt(block, 0, boundary(ENTRY, LINK, SP, src, dst, a6));
    assert.equal(image.readInt16LE(404), dev);
    assert.equal(image.readInt16LE(424), dev);
    assert.equal(image.readFloatLE(428), gain);
    assert.equal(image.readFloatLE(432), inc);

    const cacheRead = access(CACHE, 2, cached), commandRead = access(DEV, 2, dev);
    const incrementRead = access(INCREMENT, 4, bits(inc));
    const commandEvents = [cacheRead, commandRead];
    if (dev === cached) {
      assert.ok(!block.includes(header(STORE | CACHE, 2)));
      assert.ok(!block.includes(header(STORE | GAIN, 4)));
      assert.ok(!block.includes(header(STORE | INCREMENT, 4)));
    } else {
      commandEvents.push(commandRead, access(STORE | CACHE, 2, dev),
        access(STORE | GAIN, 4, bits(gain)), access(STORE | INCREMENT, 4, bits(inc)));
    }
    let offset = expectAt(block, eventOffset(block, cacheRead), Buffer.concat([...commandEvents, incrementRead]));
    assert.equal(countEvents(block, incrementRead), 33);
    assert.ok(!block.includes(header(GAIN, 4)));

    for (let j = 0; j < 32; j++) {
      const x = i % 4 === 2 ? 0 : f(((17 * j + 3) % 67 - 33) / 37);
      const step = f(quarter + f(f(x * f(1.4)) * inc));
      if (i === 1 && j === 3) assert.notEqual(step, f(quarter + f(f(x * inc) * f(1.4))));
      if (i === 0 || i === 2 || i === 3 || i === 6) assert.equal(step, quarter);
      assert.equal(image.readFloatLE(inputs + 4 * j), x);
      const stepAt = expectAt(block, offset, Buffer.concat([access(src + 4 * j, 4, bits(x)), incrementRead, stepCall]));
      assert.equal(block.readFloatLE(stepAt), step);
      const afterStep = stepAt + 4, ret = eventOffset(block, stepReturn, afterStep);
      if (j === 0) expectAt(block, afterStep + 9, access(PHASE, 4, bits(phase))); // After the stack save.
      const carrierAt = ret + stepReturn.length, carrier = block.readFloatLE(carrierAt);
      phase = advance(phase, step);
      if (step < 0) {
        rejected.push([i, j]);
        assert.equal(carrier, 0);
        assert.deepEqual(block.subarray(afterStep, ret), rejectedStep);
      } else {
        assert.ok(block.subarray(afterStep, ret).includes(mathCall));
        assert.ok(Math.abs(carrier - Math.cos(phase)) < 1e-6);
      }
      const output = image.readFloatLE(outputs + 4 * j);
      assert.equal(output, f(carrier * f(0.07315)));
      if (output !== f(carrier * 0.07315)) scaleDifferences++;
      offset = expectAt(block, carrierAt + 4, access(STORE | (dst + 4 * j), 4, bits(output)));
    }
    expectAt(block, offset, boundary(0x11817360, 0x1181226c, LOCAL, STEP_LINK));
    assert.equal(image.readFloatLE(436), phase);
    if (i % 4 === 2) assert.equal(phase - oldPhase, 2 ** -18);
  }
  assert.deepEqual(rejected, [7, 11, 15, 19, 23, 27, 31].map(j => [7, j]));
  assert.ok(scaleDifferences > 0);
});

test("txFmTrials preserves the ordered Python synthetic records and their boundaries", () => {
  // Fingerprints from the former Python model for both synthetic sequences, not stock output.
  assert.deepEqual(blocks.map(block => block.length), [6093, 6116, 6093, 6125, 6093, 6116, 6093, 5567]);
  assert.equal(report.length, 48_296);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "45bbc5c2f73c3c1618a15bdd1d06f2a2c17e654956ba118223ae4ac24aa192b8");
  assert.equal(framedRecordSha256(blocks), "24e3bbb2aacab2d8003cf95b547ab603407af00c298bde5dc959afc41688b913");
  checkTxFm(report);
});

test("checkTxFm rejects changed routing, deviation, links, carry, guards, block order and length", () => {
  const store = eventOffset(report, header(STORE | Z, 4)), step = eventOffset(report, stepCall);
  for (const offset of [
    13, 17, 21, // A4, B4 and A6 at entry.
    eventOffset(report, access(DEV, 2, 220)) + 6,
    eventOffset(report, access(STORE | CACHE, 2, 220)),
    eventOffset(report, access(PHASE, 4, 0)) + 5,
    step + 5, step + 17, eventOffset(report, mathCall) + 13, store + 5,
    eventOffset(report, header(DEV, 2)) + 6,
    eventOffset(report, header(STORE | CACHE, 2)) + 5,
    eventOffset(report, header(STORE | INCREMENT, 4)) + 5,
    eventOffset(report, stepReturn) + 13,
  ]) {
    const bad = Buffer.from(report);
    bad[offset] ^= 1;
    assert.throws(() => checkTxFm(bad), /TX FM block/, `byte ${offset}`);
  }
  for (const offset of [136, 426, 436, IMAGE - 1]) {
    const bad = Buffer.from(report);
    bad[bad.length - IMAGE + offset] ^= 1;
    assert.throws(() => checkTxFm(bad), /TX FM block 7/);
  }
  // Swap the first output store and the immediately following input load (9 bytes each).
  const reordered = Buffer.concat([
    report.subarray(0, store), report.subarray(store + 9, store + 18),
    report.subarray(store, store + 9), report.subarray(store + 18),
  ]);
  assert.throws(() => checkTxFm(reordered), /TX FM block 0/);
  assert.throws(() => checkTxFm(Buffer.concat(blocks.toReversed())), /TX FM block 0/);
  assert.throws(() => checkTxFm(Buffer.concat(blocks.toSpliced(1, 2, blocks[2], blocks[1]))), /TX FM block 1/);
  assert.throws(() => checkTxFm(report.subarray(0, -1)), /TX FM block 7/);
  assert.throws(() => checkTxFm(Buffer.concat([report, Buffer.of(0)])), /after final TX FM block/);
});
