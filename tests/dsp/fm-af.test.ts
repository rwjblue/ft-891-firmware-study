import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { biquadEvents } from "../../tools/dsp/biquad.ts";
import {
  biquad48Access, checkRxFmAf, checkRxFmAfReport, collectTap, FM_AF_TABLE_LAYOUT, fmAfBiquad, fmAfCascade, fmAfWindows,
} from "../../tools/dsp/fm-af.ts";

const vectors: Record<string, unknown> = JSON.parse(readFileSync(new URL("./fm-af.json", import.meta.url), "utf8"));

test("the CTCSS tap takes every fifth sample across five 48-word blocks", () => {
  const rows = vectors.decimation;
  assert.ok(Array.isArray(rows) && rows.length === 5);
  let phase = 0;
  for (let block = 0; block < 5; block++) {
    const row: unknown = rows[phase];
    assert.ok(Array.isArray(row) && row.length === 3 && row[0] === phase);
    const indices = [];
    for (let i = 0; i < 48; i++) {
      if (phase === 0) indices.push(i);
      if (++phase === 5) phase = 0;
    }
    assert.deepEqual(row[2], indices);
    assert.equal(row[1], phase);
  }
  assert.equal(phase, 0);
});

// First three coefficients of a polynomial product in unit delays.
function product([a, b, c]: number[], [x, y, z]: number[]): number[] {
  return [a * x, a * y + b * x, a * z + b * y + c * x];
}

test("the two FM AF tails give different impulse responses after the common gain", () => {
  const gain = 0.5 * 3;
  assert.deepEqual(vectors.tone0, [gain * 1.25 ** 2, 0, 0]);

  // For this synthetic impulse, output × denominator = gain × numerator.
  // The triples and pairs overlap. All products here are exact dyadics.
  const { shared, tone3 } = vectors;
  assert.ok(Array.isArray(shared) && shared.length === 9 && shared.every(Number.isFinite));
  assert.ok(Array.isArray(tone3) && tone3.length === 3 && tone3.every(Number.isFinite));
  const [a, b, c, d, e, f, g, h, i] = shared;
  const numerator = product(product([a, b, c], [d, e, f]), [g, h, i]);
  const denominator = product(product([1, a, b], [1, c, d]), [1, e, f]);
  assert.deepEqual(product(tone3, denominator), numerator.map(x => gain * x));
});

const STORE = 0x80000000, WORK = 0x118270a0, AF_SP = 0x11835d20 - 448, TAP_SP = AF_SP - 448;
const TONE = 0x11832094, PHASE = 0x1182e562, CURSOR = 0x1182e564, CACHE = 0x1182e566, GATE = 0x1182e568;
const SHARED = 0x11832780, RING = 0x1182e578, COPY = 0x118288a0, DETECT = 0x1180fca4;
const low = AF_SP + 8, high = AF_SP + 200;
const ramp = Array.from({ length: 48 }, (_, i) => i);

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((x, i) => data.writeUInt32LE(x, 4 * i));
  return data;
}

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((x, i) => data.writeFloatLE(x, 4 * i));
  return data;
}

// Public synthetic tests/test_dsp_rx_fm_af.py tables(): tap gain -1, common AF gain 3/2.
function tables(): Map<number, Uint8Array> {
  assert.ok(Array.isArray(vectors.shared));
  return new Map([
    [0x1182e4f0, floats(1, 0, 0, 2, 0, 0, -1, 0, 0, 0.5, 0, 0)], [0x1182e520, Buffer.alloc(32)],
    [0x11832720, floats(0.5, 0, 0)], [0x11832730, Buffer.alloc(8)],
    [0x11832740, floats(3, 0, 0)], [0x11832750, Buffer.alloc(8)],
    [0x11832760, floats(1.25, 0, 0)], [0x11832770, Buffer.alloc(8)],
    [SHARED, floats(99, ...vectors.shared).subarray(4)], [0x118327a8, floats(0, 1, 2, 3, 4, 5)],
  ]);
}

function header(address: number, width: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(width)]);
}

function half(address: number, value: number): Buffer {
  return Buffer.concat([header(address, 2), Buffer.of(value, value >> 8)]);
}

function sample(address: number, x: number): Buffer {
  return Buffer.concat([header(address, 4), floats(x)]);
}

function section(link: number, src: number, b: number, a: number, hp: number, dst: number): Buffer {
  return Buffer.concat([header(0x11811aa8, 0), words(link, AF_SP, src, b, a, hp, dst, 48)]);
}

function find(data: Buffer, record: Buffer, start = 0): number {
  const at = data.indexOf(record, start);
  assert.ok(at >= start, `missing ${record.toString("hex")} after ${start}`);
  return at;
}

function snapshot(block: Buffer): Buffer {
  return block.subarray(-(208 + 80 + 4160 + 8208 + 24));
}

const blocks = [...fmAfWindows(tables())];
const report = Buffer.concat(blocks);

test("fmAfBiquad and fmAfCascade require 48 samples, distinct from a 384-sample SSB section", () => {
  for (const n of [4, 32, 47, 49, 384]) {
    const x = Array(n).fill(0);
    assert.throws(() => fmAfBiquad(x, [1, 0, 0], [0, 0], [0, 0]), /48 FM AF/);
    assert.throws(() => fmAfCascade([], x, Array(8).fill(0), new Map()), /48 FM AF/);
    assert.throws(() => collectTap([], x, Array(1024).fill(0), 0, 0, 0), /48 FM AF/);
  }
  const delayed = [9, -2, ...ramp.slice(0, 46)];
  assert.deepEqual(fmAfBiquad(ramp, [0, 0, 1], [0, 0], [9, -2]), [delayed, [46, 47]]);
  const input = tables();
  input.set(0x1182e4f0, floats(0, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0));
  const history = [9, -2, 0, 0, 0, 0, 0, 0];
  assert.deepEqual(fmAfCascade([], ramp, history, input), delayed);
  assert.deepEqual(history, [46, 47, 0, 0, 0, 0, 0, 0]);
  assert.throws(() => fmAfBiquad(ramp, [2 ** 127, 0, 0], [0, 0], [0, 0]), /finite FM AF/);
  // The last input only reaches the second saved word, not any output sample.
  assert.throws(() => fmAfBiquad(Array(47).fill(0).concat(2), [0, 0, 2 ** 127], [0, 0], [0, 0]), /finite FM AF/);
});

test("biquadEvents links 4 and 32 samples; biquad48Access leaves the return and last store to its caller", () => {
  const call = { link: 4, sp: 8, src: 0x100, bp: 0x200, ap: 0x210, hp: 0x220, dst: 0x300 };
  const { link, sp, src, bp, ap, hp, dst } = call;
  const events: Buffer[] = [];
  const linked = (x: number[]) => biquadEvents(events, call, x, [0, 0, 1], [0, 0], [9, -2]);
  const body = (x: number[]) => biquad48Access(events, src, bp, ap, hp, dst, x, [0, 0, 1], [0, 0], [9, -2]);
  assert.throws(() => linked(ramp), /four or 32 biquad/);
  for (const n of [4, 32]) assert.throws(() => body(ramp.slice(0, n)), /48 FM AF/);
  assert.throws(() => body(ramp.with(47, Infinity)), /finite FM AF/);
  assert.equal(events.length, 0);
  for (const n of [4, 32]) {
    events.length = 0;
    const output = [9, -2, ...ramp.slice(0, n - 2)];
    assert.deepEqual(linked(ramp.slice(0, n)), { output, next0: n - 2, next1: n - 1 });
    assert.deepEqual(events[0], Buffer.concat([header(0x11811aa8, 0), words(link, sp, src, bp, ap, hp, dst, n)]));
    assert.equal(events[1].length, 8 * 6);
    assert.deepEqual(events.slice(-2), [Buffer.concat([header(link, 0), words(sp)]), sample(STORE + hp + 4, n - 1)]);
  }
  events.length = 0;
  assert.deepEqual(body(ramp), [[9, -2, ...ramp.slice(0, 46)], [46, 47]]);
  const reads = [...floats(0, 1)].map((byte, i) => Buffer.concat([header(src + i, 1), Buffer.of(byte)]));
  assert.deepEqual(events.slice(0, 8), reads);
  assert.deepEqual(events.slice(-3), [sample(STORE + hp, 46), sample(bp + 8, 1), sample(ap + 4, 0)]);
});

test("fmAfBiquad rounds products before addition and reverses feedback order only for saved state", () => {
  const x = 1 + 2 ** -23, state = -(1 + 2 ** -22);
  assert.equal(x * x + state, 2 ** -46);
  assert.equal(fmAfBiquad([x, ...Array(47).fill(0)], [x, 0, 0], [0, 0], [state, 0])[0][0], 0);
  // 1 + epsilon rounds to 1, but (1 - 1) + epsilon survives.
  const epsilon = 2 ** -25;
  const tail = [...Array(46).fill(0), -epsilon, 1];
  const [out, saved] = fmAfBiquad(tail, [1, 1, 0], [1, 1], [0, 0]);
  assert.deepEqual(out.slice(-2), [-epsilon, 1]);
  assert.deepEqual(saved, [epsilon, -1]);
  const shifted = [...tail.slice(1), 0];
  assert.deepEqual(fmAfBiquad(shifted, [1, 1, 0], [1, 1], [0, 0])[0].slice(-3), [-epsilon, 1, 0]);
});

test("fmAfWindows taps the original impulse before AF rereads it and selects the tone tail", () => {
  const [off, on] = blocks;
  for (const [block, expected] of [[off, vectors.tone0], [on, vectors.tone3]] as const) {
    let at = find(block, sample(STORE + RING + 41 * 4, -1));
    at = find(block, sample(WORK, 1), at);
    at = find(block, Buffer.concat([sample(STORE + low, 0.5), sample(STORE + low + 4, 0)]), at);
    at = find(block, Buffer.concat([
      sample(WORK + 8, 0), sample(WORK + 12, 0), sample(WORK + 16, 0), sample(STORE + low + 8, 0),
    ]), at);
    at = find(block, sample(STORE + high, 1.5), at);
    find(block, header(TONE, 2), at);
    assert.ok(Array.isArray(expected));
    assert.deepEqual(snapshot(block).subarray(8, 20), floats(...expected));
  }
  find(off, Buffer.concat([half(CACHE, 50), half(STORE + CACHE, 50), half(STORE + GATE, 0)]));
  find(on, Buffer.concat([half(STORE + CACHE, 2), half(STORE + GATE, 1)]));
});

test("fmAfWindows shares coefficients, not histories, and stores each second history word after return", () => {
  const [off, on] = blocks;
  const first = find(off, section(0x118105c4, high, 0x11832760, 0x11832770, 0x118326a0, low));
  find(off, section(0x11810650, low, 0x11832760, 0x11832770, 0x118326a8, WORK), first);
  let at = 0;
  for (const [link, src, b, a, hp, dst] of [
    [0x11810610, high, 0, 0, 0x118326b8, low], [0x11810630, low, 12, 8, 0x118326c0, high],
    [0x11810650, high, 24, 16, 0x118326c8, WORK],
  ]) {
    at = find(on, section(link, src, SHARED + b, SHARED + a, hp, dst), at);
    at = find(on, header(STORE + hp, 4), at);
    at = find(on, Buffer.concat([header(link, 0), words(AF_SP), header(STORE + hp + 4, 4)]), at);
  }
  const changed = tables();
  changed.set(0x118327a8, Buffer.alloc(24));
  checkRxFmAf(report, changed);
  changed.set(SHARED, Buffer.alloc(36));
  assert.notDeepEqual(snapshot([...fmAfWindows(changed)][1]), snapshot(on));
  assert.throws(() => checkRxFmAf(report, changed), /FM AF block 1 mismatch/);
});

test("fmAfWindows requires all ten coefficient records at their exact sizes", () => {
  for (const [address, data] of tables()) {
    const changed = tables();
    changed.delete(address);
    assert.throws(() => fmAfWindows(changed).next(), /FM AF coefficients/);
    for (const n of [data.length - 1, data.length + 4]) {
      changed.set(address, new Uint8Array(n));
      assert.throws(() => fmAfWindows(changed).next(), /FM AF coefficients/);
    }
  }
});

test("collectTap appends all five phases without reading the gate on a short block", () => {
  assert.ok(Array.isArray(vectors.decimation));
  for (const [phase, end, indices] of vectors.decimation) {
    const events: Buffer[] = [], ring = Array(1024).fill(-1);
    assert.deepEqual(collectTap(events, ramp, ring, phase, 1013, 1), { phase: end, cursor: 1013 + indices.length });
    assert.deepEqual(ring.slice(1013, 1013 + indices.length), indices);
    assert.equal(ring[1023], -1);
    const expected = [half(CURSOR, 1013), half(PHASE, phase)];
    for (const [j, i] of indices.entries()) {
      expected.push(
        sample(TAP_SP + 200 + 4 * i, i), half(STORE + CURSOR, 1014 + j), sample(STORE + RING + 4 * (1013 + j), i),
      );
    }
    expected.push(half(STORE + PHASE, end));
    assert.deepEqual(Buffer.concat(events), Buffer.concat(expected));
  }
});

test("collectTap completes the block after wrap, rotates oldest first, then reads the gate", () => {
  const events: Buffer[] = [], ring = Array.from({ length: 1024 }, (_, i) => i + 100);
  const oldestFirst = [...ring.slice(1, 1015), 0, 5, 10, 15, 20, 25, 30, 35, 40, 45];
  const { phase, cursor, copy } = collectTap(events, ramp, ring, 0, 1015, 1);
  assert.deepEqual([phase, cursor], [3, 1]);
  assert.deepEqual(ring, [45, ...oldestFirst.slice(0, -1)]);
  assert.deepEqual(copy, floats(...oldestFirst.flatMap(x => [x, 0])));
  const data = Buffer.concat(events);
  find(data, Buffer.concat([
    half(STORE + CURSOR, 1), sample(STORE + RING, 45), half(STORE + PHASE, 3),
    sample(RING + 4, 101), sample(RING + 8, 102), header(STORE + COPY, 8), floats(101, 0),
  ]));
  const suffix = Buffer.concat([
    header(STORE + COPY + 8184, 8), floats(45, 0), half(GATE, 1), header(DETECT, 0),
    words(0x11810194, TAP_SP, COPY + 8192), floats(45), words(0, RING, CURSOR, 0),
  ]);
  assert.deepEqual(data.subarray(-suffix.length), suffix);
});

test("fmAfWindows preserves the gate on cache hits and stops only on gated wraps", () => {
  const [off, bypass, stop, mode5, slot, short, miss] = blocks.slice(2);
  assert.deepEqual(bypass, mode5);
  assert.deepEqual(bypass, slot);
  find(off, half(GATE, 0));
  find(bypass, half(GATE, 0));
  assert.ok(!stop.includes(header(STORE + GATE, 2)));
  find(miss, half(STORE + GATE, 1));
  assert.ok(!short.includes(header(GATE, 2)));
  const a = snapshot(bypass), b = snapshot(stop);
  assert.deepEqual(a.subarray(288, 328), b.subarray(288, 328));
  assert.equal(a.readUInt16LE(328), 0);
  assert.equal(b.readUInt16LE(328), 1);
  assert.deepEqual(a.subarray(330), b.subarray(330));
  assert.notDeepEqual(a.subarray(0, 208), b.subarray(0, 208));
  assert.deepEqual(b.subarray(8, 200), floats(...ramp.map(i => ((i * 37 + 3) % 89 - 44) / 47)));
  for (const [block, start, end] of [[off, 8, 16], [bypass, 4, 10], [stop, 0, 16]] as const) {
    for (let i = 0; i < 16; i++) {
      const initial = (-1) ** i * (i + 9) / 2048;
      assert.equal(snapshot(block).readFloatLE(216 + 4 * i) === initial, i >= start && i < end, `history ${i}`);
    }
  }
  for (const [i, block] of blocks.entries()) {
    const entry = i === 4 || i === 8;
    const at = block.length - snapshot(block).length - (entry ? 37 : 57);
    assert.deepEqual(block.subarray(at, at + 5), header(entry ? DETECT : 0x11800000, 0));
  }
  for (const [pc, expected] of [[0x11811aa8, 87], [DETECT, 2]]) {
    const marker = header(pc, 0);
    let count = 0;
    for (let i = report.indexOf(marker); i !== -1; i = report.indexOf(marker, i + marker.length)) count++;
    assert.equal(count, expected);
  }
});

test("fmAfWindows guards the work buffer and leaves the copy poisoned until a wrap", () => {
  const impulse = snapshot(blocks[0]), wrap = snapshot(blocks[3]);
  assert.deepEqual(impulse.subarray(0, 8), Buffer.from("98999a9b9c9d9e9f", "hex"));
  assert.deepEqual(wrap.subarray(0, 8), Buffer.from("c2c3c0c1c6c7c4c5", "hex"));
  const copy = 208 + 80 + 4160 + 8;
  assert.deepEqual(impulse.subarray(copy, copy + 8), Buffer.from("a0a1a2a3a4a5a6a7", "hex"));
  // The last selected sample fills slot 1023 exactly; no rotation past slot zero.
  assert.equal(wrap.readUInt16LE(324), 0);
  assert.deepEqual(wrap.subarray(copy, copy + 8), floats(-511 / 512, 0));
  assert.deepEqual(wrap.subarray(copy + 8184, copy + 8192), floats(-((46 * 37 + 3) % 89 - 44) / 47, 0));
});

test("checkRxFmAf matches all eleven synthetic Python windows", () => {
  // tests/test_dsp_rx_fm_af.py tables() at 1227af2f, not a stock report.
  assert.deepEqual(blocks.map(b => b.length), [
    23853, 25144, 46388, 47665, 40926, 47665, 47665, 25105, 40940, 25105, 25130,
  ]);
  assert.equal(report.length, 395_586);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "8c1fc776cf168fec37eb9727c927faf5fa2180a4820ab194df5187a0ab698d23");
  checkRxFmAf(Uint8Array.from(report), tables());
});

test("checkRxFmAf rejects changed accesses, pointers, state, copy, handoff, guards, order and length", () => {
  const marker = find(report, section(0x11810610, high, SHARED, SHARED, 0x118326b8, low));
  const store = find(report, sample(STORE + WORK, 2.34375));
  const history = find(report, header(STORE + 0x118326cc, 4));
  const copy = find(report, header(STORE + COPY, 8));
  const detect = find(report, header(DETECT, 0));
  const end = blocks[0].length - snapshot(blocks[0]).length;
  for (const [block, base, offsets] of [
    [0, store, [0, 4, 5]], [1, marker, [5, 13, 17, 21, 25, 29, 33]], [1, history, [5]],
    [2, copy, [5, 12]], [4, detect, [13, 17, 29]], [0, end, [0, 8, 200, 216, 288, 320, 344, 4456]],
    [10, report.length, [-25, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Buffer.from(report);
      bad[base + offset] ^= 1;
      assert.throws(() => checkRxFmAf(bad, tables()), { message: `FM AF block ${block} mismatch` });
    }
  }
  const cursor = half(CURSOR, 41), phase = half(PHASE, 0);
  const swapped = Buffer.from(report);
  swapped.set(Buffer.concat([phase, cursor]), find(report, Buffer.concat([cursor, phase])));
  assert.throws(() => checkRxFmAf(swapped, tables()), /FM AF block 0 mismatch/);
  const reordered = Buffer.concat(blocks.toSpliced(0, 2, blocks[1], blocks[0]));
  assert.throws(() => checkRxFmAf(reordered, tables()), /block 0 mismatch/);
  assert.throws(() => checkRxFmAf(report.subarray(0, -1), tables()), /FM AF block 10 mismatch/);
  assert.throws(() => checkRxFmAf(Buffer.concat([report, Buffer.of(0)]), tables()), /extra FM AF data/);
  const map = tables();
  const prefix = Buffer.concat(FM_AF_TABLE_LAYOUT.map(([addr]) => map.get(addr)!));
  assert.deepEqual(checkRxFmAfReport(Buffer.concat([prefix, report])), { blocks: 11 });
});
