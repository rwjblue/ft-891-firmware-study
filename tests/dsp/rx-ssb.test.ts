import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { biquad32 } from "../../tools/dsp/biquad.ts";
import { checkRxSsb, quadratureRxSsb, rxSsbSection, rxSsbWindow, scaleRxSsb } from "../../tools/dsp/rx-ssb.ts";
import type { RxSsbTables } from "../../tools/dsp/rx-ssb.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const FIRST = 0x118331a8, SECOND = 0x118331b8, NUM = 0x11833268, DEN = 0x11833298;
const SOURCE = 0x11826aa0, WORK = 0x118270a0, PHASE = 0x11835edc, STORE = 0x80000000;
const SAMPLE_LINK = 0x118136b0, SP = 0x11835cd8, LOCAL = 0x11834a98;
const SAMPLES = 384, SNAPSHOT = 4624 + 112 + 96 + 12 + 4680;
const f = Math.fround;

// Independent wire encoders and public synthetic coefficients from tests/test_dsp_rx_ssb.py.
function words(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeUInt32LE(value, 4 * i));
  return data;
}

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeFloatLE(value, 4 * i));
  return data;
}

function tables(): Map<number, Uint8Array> {
  return new Map([
    [FIRST, floats(1, -2, 0, 3)], [SECOND, floats(-4, 0, 5, 6)],
    [NUM, floats(2, 0, 0, 3, 0, 0, -1, 0, 0, .25, 0, 0)], [DEN, Buffer.alloc(32)],
  ]);
}

function header(address: number, width: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(width)]);
}

function sample(address: number, value: number): Buffer {
  return Buffer.concat([header(address, 4), floats(value)]);
}

function half(address: number, value: number): Buffer {
  return Buffer.concat([header(address, 2), Buffer.of(value, value >> 8)]);
}

function stop(pc: number, ...regs: number[]): Buffer {
  return Buffer.concat([header(pc, 0), words(...regs)]);
}

function find(data: Buffer, event: Buffer, from = 0): number {
  const at = data.indexOf(event, from);
  assert.ok(at >= from, `missing ${event.toString("hex")} at or after byte ${from}`);
  return at;
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function windows(seed: number, coeff: RxSsbTables): Buffer[] {
  return Array.from({ length: 13 }, (_, block) => rxSsbWindow(seed, block, coeff));
}

const cold = windows(0, tables()), seeded = windows(0x5a5a5a5a, tables());
const records = [...cold, ...cold, ...seeded, ...seeded];
const groupSize = 1148059, reportSize = 4592236, report = Buffer.concat(records);
const image = (block: number) => cold[block].subarray(-SNAPSHOT);

test("rxSsbWindow matches Python record lengths and bytes across both seeds and both slots", () => {
  // Generated with tools/dsp_rx_ssb_model.py at 8d1cd6d2, only using the public tables above.
  const lengths = [88347, 88347, 88347, 88347, 88234, 88234, 88234, 88234, 88347, 88347, 88347, 88347, 88347];
  assert.equal(records.length, 52);
  assert.deepEqual(records.map(record => record.length), [...lengths, ...lengths, ...lengths, ...lengths]);
  assert.equal(lengths.reduce((n, length) => n + length, 0), groupSize);
  assert.equal(report.length, reportSize);
  assert.equal(sha256(report), "73c9697f9e85117d9f562aee20bd298ef3e49e7564dd19bc653d090968eb3c50");
  assert.equal(framedRecordSha256(records), "2b2fa5daf74e88673c2884b3dcde46529b95ed99633d164b34d5d39dd1135ba0");
  const padded = new Uint8Array(reportSize + 2);
  padded.set(report, 1);
  checkRxSsb(padded.subarray(1, -1), tables());
});

test("scaleRxSsb emits the last scaled pair between call delay and sample entry", () => {
  const events: Buffer[] = [];
  const gain = f(1.93), samples = Array.from({ length: SAMPLES }, (_, i) => i % 2 ? -1 : .5);
  assert.deepEqual(scaleRxSsb(events, samples, 0), samples.map(x => x * gain));
  const trace = Buffer.concat(events);
  function transfer(base: number, data: Buffer): Buffer {
    return Buffer.concat(Array.from(data, (byte, i) => Buffer.concat([header(base + i, 1), Buffer.of(byte)])));
  }
  const written = floats(gain / 2, -gain);
  const first = Buffer.concat([transfer(SOURCE, floats(...samples.slice(0, 12))), transfer(STORE + SOURCE, written)]);
  const last = Buffer.concat([
    stop(SAMPLE_LINK, SAMPLE_LINK, SP), transfer(0x91827098, written),
    stop(0x11815784, SAMPLE_LINK, SP, SOURCE, WORK, 0x3ff70a3d),
  ]);
  assert.deepEqual(trace.subarray(0, first.length), first);
  assert.deepEqual(trace.subarray(-last.length), last);
  assert.equal(trace.length, 18470);
  assert.equal(sha256(trace), "dc70b7fea9af6838116f6836cb0232a06fefcf5597847ee99cdba3db10d2acf0");
  assert.throws(() => scaleRxSsb([], samples.slice(1), 0), /384 SSB source samples/);
});

test("quadratureRxSsb advances phase before selecting both products and rereads each input", () => {
  const samples = Array.from({ length: SAMPLES }, (_, i) => [1, -2, 3, -4][i % 4]);
  const cases = [
    [[-2, -0, 9, -4], [0, -10, 18, 16]], [[0, -6, 3, 8], [5, -12, -12, -0]],
    [[3, -2, -6, -0], [6, 8, 0, -20]], [[1, 4, 0, -12], [-4, -0, 15, -24]],
  ];
  for (const [phase, [first, second]] of cases.entries()) {
    const events: Buffer[] = [];
    const [direct, product] = quadratureRxSsb(events, samples, phase, tables());
    assert.deepEqual(direct, samples.map((_, i) => first[i % 4]));
    assert.deepEqual(product, samples.map((_, i) => second[i % 4]));
    const trace = Buffer.concat(events);
    assert.deepEqual(trace.subarray(0, 7), half(PHASE, phase));
    assert.deepEqual(trace.subarray(-7), half(STORE + PHASE, phase));
    for (const i of [0, 1, 383]) {
      const read = sample(SOURCE + 4 * i, samples[i]);
      const first = find(trace, read);
      const second = find(trace, read, first + read.length);
      assert.equal(trace.indexOf(read, second + read.length), -1);
    }
    if (phase === 0) {
      assert.equal(trace.length, 20759);
      assert.equal(sha256(trace), "8cbd4e388b729a6a6a4f6a37b60f0089913b81a4f3f476a0dfa0eb7396d27fa3");
    }
  }
  for (const [phase, n] of [[-1, 384], [4, 384], [.5, 384], [0, 383], [3, 385]]) {
    assert.throws(() => quadratureRxSsb([], Array(n).fill(0), phase, tables()), /phase 0\.\.3 and one 384-word/);
  }
});

test("rxSsbWindow filters only the second product of opposite impulses and overwrites the first stage", () => {
  const after = image(12), gain = f(1.93);
  const offset = 352 * 4;
  assert.deepEqual(after.subarray(8 + offset, 16 + offset), floats(gain, -gain));
  assert.deepEqual(after.subarray(1544 + offset, 1552 + offset),
    Buffer.concat([floats(-2 * gain), words(STORE)])); // Negative zero in the direct product.
  const product = f(-5 * gain), first = product * 2, second = f(first * 3), third = -second, output = third / 4;
  assert.deepEqual(after.subarray(3080 + offset, 3088 + offset), floats(0, output));
  let start = 0;
  for (const [base, value] of [
    [0x118356a0, product], [0x11834aa0, first], [0x118350a0, second], [0x11834aa0, third], [0x118276a0, output],
  ]) start = find(cold[12], sample(STORE + base + offset + 4, value), start) + 9;
  for (const [i, value] of [third, second, product].entries()) {
    assert.equal(after.readFloatLE(after.length - 4680 + 8 + i * 1536 + offset + 4), value);
  }
});

test("rxSsbWindow setup polarity does not flip the output but CW changes the gain", () => {
  const [ssb, other, cw, reverse] = [0, 8, 9, 10].map(image);
  assert.deepEqual(ssb, other);
  assert.deepEqual(cw, reverse);
  assert.notDeepEqual(ssb.subarray(1544, 4616), cw.subarray(1544, 4616));
  assert.equal(ssb.readFloatLE(8), f(f(-243 / 263) * f(1.93)));
  assert.equal(cw.readFloatLE(8), f(f(-243 / 263) * f(2.05)));
});

test("rxSsbWindow preserves inactive history and the uncleared tail word", () => {
  for (let phase = 0; phase < 4; phase++) {
    const cleared = image(phase), warm = image(phase + 4);
    assert.deepEqual(cleared.subarray(0, 3080), warm.subarray(0, 3080));
    assert.notDeepEqual(cleared.subarray(3080, 4616), warm.subarray(3080, 4616));
    assert.deepEqual(cleared.subarray(4632 + 32, 4632 + 60), Buffer.alloc(28));
    assert.deepEqual(warm.subarray(4632 + 32, 4632 + 64),
      floats(...Array.from({ length: 8 }, (_, i) => (-1) ** i * (9 + i) / 1024)));
  }
  const base = image(0), changed = image(11), tail = 4632 + 60;
  assert.deepEqual(base.subarray(0, tail), changed.subarray(0, tail));
  assert.deepEqual(base.subarray(tail + 4), changed.subarray(tail + 4));
  assert.equal(base.readFloatLE(tail), -1 / 64);
  assert.equal(changed.readFloatLE(tail), .375);
});

test("rxSsbSection is continuous over 384 samples and rounds saved feedback in a distinct order", () => {
  const coeff = tables();
  const eps = 2 ** -24, b = [1, eps, 0], a = [1, 0];
  const x = [...Array(31).fill(0), 1, 1, ...Array(351).fill(0)];
  coeff.set(NUM, floats(...b, ...b, ...b, ...b));
  coeff.set(DEN, floats(...a, ...a, ...a, ...a));
  const [full] = rxSsbSection([], 0, x, [0, 0], coeff);
  const [, next] = biquad32(x.slice(0, 32), b, a, [0, 0]);
  const [split] = biquad32(x.slice(32, 64), b, a, next);
  assert.equal(full[32], 0);
  assert.equal(split[0], eps);
  for (const n of [383, 385]) assert.throws(() => rxSsbSection([], 0, Array(n).fill(0), next, coeff), /384 SSB section/);

  const epsilon = 2 ** -25;
  coeff.set(NUM, floats(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0));
  coeff.set(DEN, floats(1, epsilon, 1, epsilon, 1, epsilon, 1, epsilon));
  const [y, saved] = rxSsbSection([], 0, [...Array(381).fill(0), 1, 2, 1], [0, 0], coeff);
  assert.deepEqual(y.slice(-2), [1, 1]);
  assert.deepEqual(saved, [-epsilon, -epsilon]);
});

test("rxSsbWindow keeps the last history store after POP_LINK and restores registers in stack order", () => {
  const record = seeded[0], seed = 0x5a5a5a5a, popLink = 0x118158c0;
  const regs = [seed ^ 0x1008, SAMPLE_LINK, SOURCE, 0x11804b16, WORK, seed ^ 0x102c, 0x11825c86, 0x11800000,
    seed ^ 0x1030, seed ^ 0x1034, seed ^ 0x38, seed ^ 0x3c, 0x11835d28];
  const saved = words(...regs);
  const restore = Buffer.concat([
    stop(0x118158b4, LOCAL), stop(popLink, SP - 56), sample(0x91833184, 0), stop(0x11817360, popLink, SP - 56),
    ...[0, 8, 16, 24, 32, 40, 48].map(i => Buffer.concat([header(SP - 48 + i, i === 48 ? 4 : 8), saved.subarray(i, i + 8)])),
    stop(SAMPLE_LINK, ...regs),
  ]);
  assert.deepEqual(record.subarray(-SNAPSHOT - restore.length, -SNAPSHOT), restore);
  assert.deepEqual(record.subarray(-56, -4), saved);
});

test("checkRxSsb requires all four exact table extents and rejects same-size wrong tables", () => {
  for (const [address, data] of tables()) {
    const error = new RegExp(`table at 0x${address.toString(16)}`);
    for (const bad of [undefined, data.subarray(0, -4), Buffer.concat([data, Buffer.alloc(4)])]) {
      const damaged = tables();
      if (bad) damaged.set(address, bad);
      else damaged.delete(address);
      assert.throws(() => rxSsbWindow(0, 0, damaged), error);
      assert.throws(() => checkRxSsb(report, damaged), error);
    }
    const damaged = tables();
    const wrong = Buffer.from(data);
    wrong[0] ^= 1;
    damaged.set(address, wrong);
    assert.throws(() => checkRxSsb(report, damaged), /seed=0x0 slot=0x32 block=0/);
  }
});

test("checkRxSsb matches a second Python report with nonzero feedback only when given those tables", () => {
  const coeff = tables();
  // Subarray views also check that table decoding honors byteOffset and byteLength.
  coeff.set(NUM, floats(99, .625, .125, -.03125, .75, -.25, .0625, .5, .375, -.125, -.25, -.125, .0625).subarray(4));
  coeff.set(DEN, floats(99, -.125, .03125, .125, -.125, -.25, -.0625, .25, .0625).subarray(4));
  const a = windows(0, coeff), b = windows(0x5a5a5a5a, coeff);
  const order = [...a, ...a, ...b, ...b], feedback = Buffer.concat(order);
  assert.deepEqual(order.map(row => row.length), records.map(row => row.length));
  assert.equal(feedback.length, reportSize);
  assert.equal(sha256(feedback), "674a553446359044bcfae67c18707bbdc833262c2942a3e712c1f8996f278c37");
  assert.equal(framedRecordSha256(order), "e0221a865a80c21491fbbd201ae61aa9a1bb1700b303ac551f8d68dd0bd14a74");
  checkRxSsb(feedback, coeff);
  assert.throws(() => checkRxSsb(feedback, tables()), /seed=0x0 slot=0x32 block=0/);
  assert.throws(() => checkRxSsb(report, coeff), /seed=0x0 slot=0x32 block=0/);
});

test("checkRxSsb rejects all 17 Python damage cases, as well as swapped windows and a missing slot", () => {
  const coeff = tables(), damaged = Buffer.from(report);
  const call = find(report, stop(0x11811aa8, 0x11815850, LOCAL, 0x118356a0, NUM, DEN, 0x11833168, 0x11834aa0, 384));
  const resume = stop(0x11815850, LOCAL);
  const pending = find(report, Buffer.concat([resume, sample(0x9183316c, 0)]), call);
  const first = /seed=0x0 slot=0x32 block=0/, second = /seed=0x0 slot=0xab57 block=0/;
  const last = /seed=0x5a5a5a5a slot=0xab57 block=12/;
  const hash = createHash("sha256");
  function reject(data: Buffer, error: RegExp): void {
    hash.update(words(data.length)).update(data);
    assert.throws(() => checkRxSsb(data, coeff), error);
  }
  for (const offset of [
    0, find(report, stop(0x11815784, SAMPLE_LINK)) + 21, find(report, half(PHASE, 0)) + 4,
    find(report, sample(FIRST + 4, -2)) + 5, find(report, half(STORE + PHASE, 0)) + 5,
    call + 5, call + 13, call + 25, call + 33, find(report, header(0x91834aa0, 4), call) + 5,
    pending + resume.length + 5, groupSize, reportSize - 1,
  ]) {
    damaged[offset] ^= 1;
    reject(damaged, offset === groupSize ? second : offset === reportSize - 1 ? last : first);
    damaged[offset] ^= 1;
  }
  const late = Buffer.concat([report.subarray(0, pending), report.subarray(pending + 9, pending + 18),
    report.subarray(pending, pending + 9), report.subarray(pending + 18)]);
  const withSlotRead = Buffer.concat([report.subarray(0, call), header(0x118320b1, 1), Buffer.of(0), report.subarray(call)]);
  reject(late, first);
  reject(withSlotRead, first);
  reject(report.subarray(0, -1), last);
  reject(Buffer.concat([report, Buffer.of(0)]), /extra RX SSB data/);
  assert.equal(hash.digest("hex"), "dcfcd0276366babf7e9d27d7c5d87207a2b9d692c5aa54ef051a47d2d566be64");

  assert.throws(() => checkRxSsb(Buffer.concat([records[1], records[0], ...records.slice(2)]), coeff), first);
  assert.throws(() => checkRxSsb(report.subarray(groupSize), coeff), second);
});
