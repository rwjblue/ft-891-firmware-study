import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  amWindows, checkRxAmEnvelope, fastRoot, isolatedRestore, power, rxAmEnvelopeTrials, samples,
} from "../../tools/dsp/rx-am-envelope.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const STORE = 0x80000000;
const f = Math.fround;

function edge(pc: number, link: number, sp = 0x11835ca0): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp)]);
}

function store(address: number, val: number): Buffer {
  return Buffer.concat([words(STORE | address), Buffer.of(4), words(bits(val))]);
}

function splitBy(buf: Buffer, sep: Buffer): Buffer[] {
  const parts: Buffer[] = [];
  let start = 0;
  for (;;) {
    const idx = buf.indexOf(sep, start);
    if (idx < 0) {
      parts.push(buf.subarray(start));
      return parts;
    }
    parts.push(buf.subarray(start, idx));
    start = idx + sep.length;
  }
}

test("power uses middle sample and half difference, not adjacent I/Q", () => {
  for (const a of [-1, 0, 1]) {
    assert.equal(power([a, 0, 0, 0]), 0);
    assert.equal(power([a, 0.5, -0.25, 0.5]), 0.0625);
    assert.equal(power([a, -0.5, 0.25, 0.5]), 0.3125);
    assert.equal(power([a, 0.5, -0.25, -0.5]), 0.3125);
  }
});

test("root error against rounded sqrt, not a tolerance", () => {
  const entry = edge(0x11816d60, 0x118156cc);
  const resume = edge(0x118156cc, 0x118156cc);
  const errors = new Map<number, number>();
  const inputs = new Set<number>();
  for (const window of amWindows(0)) {
    const groups = splitBy(window, entry).slice(1);
    assert.equal(groups.length, 96);
    for (const group of groups) {
      const x = group.readFloatLE(0);
      inputs.add(x);
      assert.deepEqual(group.subarray(4, 17), resume);
      const y = group.readUInt32LE(17);
      const err = y - bits(Math.sqrt(x));
      errors.set(err, (errors.get(err) ?? 0) + 1);
    }
  }
  assert.equal(inputs.size, 254);
  assert.deepEqual(Object.fromEntries([...errors.entries()].sort((a, b) => a[0] - b[0])),
    { [-1]: 45, 0: 374, 1: 56, 2: 5 });
  for (const x of [0, 0.25, 1]) assert.equal(bits(fastRoot(x)), bits(Math.sqrt(x)));
  for (const x of [-1, 2 ** -126, 4, Infinity, NaN]) {
    assert.throws(() => fastRoot(x), /outside AM root controls/);
  }
});

test("impulse DC tail and zero stuffing", () => {
  const [silence, impulse] = [...amWindows(0)];
  assert.ok(silence.includes(Buffer.alloc(3072)));
  const gain = f(148.4);
  const second = f(gain * (f(0.999) - 1));
  const seq = [gain, 0, 0, 0, second, 0, 0, 0];
  seq.forEach((x, i) => assert.ok(impulse.includes(store(0x118270a0 + 4 * i, x))));
  assert.ok(impulse.includes(words(...seq.map(bits))));
});

test("add feedback before subtraction is observable", () => {
  const reset = [...amWindows(0)][2];
  const groups = splitBy(reset, edge(0x11811a70, 0x118156d4)).slice(1, 3);
  const [first, second] = groups.map(g => g.readFloatLE(0));
  const feedback = f(f(0.999) * first);
  const y = f(f(second + feedback) - first);
  assert.notEqual(y, f(f(second - first) + feedback));
  assert.ok(reset.includes(Buffer.concat([edge(0x118156d4, 0x118156d4), words(bits(y))])));
  assert.ok(reset.includes(store(0x118270b0, f(y * f(148.4)))));
});

test("wrap consumes supplied then carried samples", () => {
  const [, , reset, seeded, follow] = [...amWindows(0)];
  const root = edge(0x11816d60, 0x118156cc);
  for (const [window, old, next] of [
    [reset, samples(2).slice(1, 3), samples(2)[3]],
    [seeded, [0.5, -0.75], samples(3)[0]],
    [follow, samples(3).slice(-2), samples(4)[0]],
  ] as const) {
    const [a, b] = old;
    const expected = f(f(b * b) + f(f((a - next) / 2) ** 2));
    assert.equal(window.readFloatLE(window.indexOf(root) + root.length), expected);
  }
  assert.deepEqual(seeded.subarray(-3204, -3148), follow.subarray(0, 56));
  assert.deepEqual(seeded.subarray(-1612), follow.subarray(1592, 3204));
});

test("guarded restore and pending pair order", () => {
  const pop = isolatedRestore(0);
  const regs = Array.from({ length: 13 }, (_, i) => 0x32320000 + i);
  regs[1] = 0x118135f8;
  assert.deepEqual(pop.subarray(pop.length - 60, pop.length - 8), words(...regs));
  assert.ok(pop.includes(Buffer.concat([words(0x118135f8), Buffer.of(0), words(...regs)])));
  const save = [...amWindows(0)][0];
  const resume = edge(0x11815630, 0x11815630);
  const seq = Buffer.concat([
    words(0x91835cb8), Buffer.of(8), words(0x61610004, 0x61610005),
    resume,
    words(0x91835cb0), Buffer.of(8), words(0x61610002, 0x61610003),
    words(0x91835ca8), Buffer.of(8), words(0x61610000, 0x118135f8),
  ]);
  assert.ok(save.includes(seq));
});

test("checkRxAmEnvelope matches Python oracle SHA-256 and rejects bad link, access, operand, guard or length", () => {
  const data = Buffer.concat([...rxAmEnvelopeTrials()]);
  assert.equal(data.length, 898978);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "94ca0febdb058fd4ebef85370549c0e7d673689780e0b8353edb0b7f610b80fc");
  assert.deepEqual(checkRxAmEnvelope(data), { restores: 2, blocks: 20 });
  const windows = Buffer.concat([...amWindows(0x5a5a5a5a)]);
  const halfRead = Buffer.concat([words(0x11835e6e), Buffer.of(2, 3, 0)]);
  for (const pos of [
    5,
    data.indexOf(edge(0x11817380, 0x11815630, 0x11835cd8)) + 5,
    data.indexOf(halfRead) + 4,
    data.indexOf(Buffer.concat([edge(0x118156cc, 0x118156cc), words(bits(1))])) + 13,
    data.indexOf(edge(0x11811a70, 0x118156d4)) + 17,
    data.indexOf(store(0x118270a0, 148.4)) + 5,
    data.length - 1,
  ]) {
    assert.ok(pos >= 0);
    const bad = Buffer.from(data);
    bad[pos] ^= 1;
    assert.throws(() => checkRxAmEnvelope(bad), /AM/);
  }
  assert.throws(() => checkRxAmEnvelope(data.subarray(0, data.length - windows.length)), /AM mismatch/);
  assert.throws(() => checkRxAmEnvelope(Buffer.concat([data, Buffer.of(0)])), /unexpected AM data/);
});
