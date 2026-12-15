import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkTxInputs, checkTxInputsReport, txInputs } from "../../tools/dsp/tx-input.ts";

// Synthetic RAMP from tests/test_dsp_tx_input.py: first unity at index 96.
const RAMP = Array.from({ length: 99 }, (_, i) => Math.fround(Math.min(1, i / 96)));
const rampBytes = Buffer.alloc(4 * RAMP.length);
RAMP.forEach((gain, i) => rampBytes.writeFloatLE(gain, 4 * i));
const blocks = [...txInputs(RAMP)];
const report = Buffer.concat([...blocks, ...txInputs(RAMP)]);
const prefixedReport = Buffer.concat([rampBytes, report]);

type Event = [address: number, width: number, ...data: number[]];
function events(block: Buffer): Event[] {
  const log: Event[] = [];
  for (let at = 0; at < block.length;) {
    const address = block.readUInt32LE(at), width = block[at + 4];
    assert.ok([0, 2, 4, 8].includes(width));
    at += 5;
    // Width zero marks a call with three arguments and a return address.
    const data = width === 2 ? [block.readUInt16LE(at)] :
      Array.from({ length: (width || 16) / 4 }, (_, i) => block.readUInt32LE(at + i * 4));
    log.push([address, width, ...data]);
    at += width || 16;
  }
  return log;
}

function values(log: Event[], address: number): number[] {
  return log.filter(([a]) => a === address).map(([, , value]) => value);
}

function word(value: number): number {
  const bytes = Buffer.alloc(4);
  bytes.writeFloatLE(value);
  return bytes.readUInt32LE();
}

function sample(i: number, bank: number): number {
  if (i === 0) return 8388607;
  if (i === 31) return -8388608;
  return -8479893 + 530001 * i + bank;
}

// Exact binary32 scale as a fraction. Only the two extrema clip.
function scaled(i: number, bank: number): number {
  if (i === 0) return Math.fround(0.99);
  if (i === 31) return Math.fround(-0.99);
  return Math.fround(sample(i, bank) * 0xfffcf0 / 2 ** 47);
}

test("txInputs matches the public Python block boundaries and both complete seed runs", () => {
  assert.equal(blocks.length, 54);
  assert.equal(report.length, 181160);
  // tools/dsp_tx_input_model.py at 025acfe7, with each block length prefixed as u32le.
  const framed = createHash("sha256");
  for (const block of blocks) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(block.length);
    framed.update(length).update(block);
  }
  assert.equal(framed.digest("hex"), "0cc0020813050782aaace7356d18c8602d7b0357ac690adab0e7cf538a744133");
  const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  for (const start of [0, 90580]) {
    assert.equal(hash(report.subarray(start, start + 90580)),
      "e128dfb36441e9287578f153d26ea850f2f35ad2fc20172267059a013822c8a9");
  }
  assert.equal(hash(report), "4db96f1acaeb0294f9cbe210f0c7977b36f41fa2e2ce95a430871416d3dcc250");
});

test("txInputs reads later frames first and stores rounded second-slot pairs six pairs behind", () => {
  for (const [bank, rx] of [0x118260a0, 0x118262a0].entries()) {
    const log = events(blocks[21 * bank]);
    const start = log.findIndex(([a]) => a === 0x11825c86);
    assert.deepEqual(log.slice(start, start + 2), [[0x11825c86, 2, 1], [0x81e26094, 4, 0x08000000]]);
    const pairs = log.slice(start + 2, log.findIndex(([a]) => a === 0x11825c90));
    assert.equal(pairs.length, 64);
    for (let i = 0; i < 32; i += 2) {
      // Twelve reads precede the first interleaved read/store pair. The final twelve stores drain it.
      const read = i + Math.max(0, i - 12), store = i + Math.min(32, i + 14);
      assert.deepEqual(pairs.slice(read, read + 2), [
        [rx + 8 * i + 12, 4, sample(i + 1, bank) >>> 0], [rx + 8 * i + 4, 4, sample(i, bank) >>> 0],
      ]);
      assert.deepEqual(pairs.slice(store, store + 2), [
        [0x91825ea0 + 4 * i, 4, word(scaled(i, bank))], [0x91825ea4 + 4 * i, 4, word(scaled(i + 1, bank))],
      ]);
    }
  }
});

test("txInputs separates first-slot mute, second-slot hold after unpack and TX-off", () => {
  for (const [bank, rx] of [0x118260a0, 0x118262a0].entries()) {
    const [live, held, off] = [0, 10, 20].map(i => events(blocks[bank * 21 + i]));
    for (const log of [live, held]) {
      assert.deepEqual(values(log, rx), bank ? [] : [0xff800000]);
      assert.deepEqual(values(log, rx + 4), [8388607]);
      assert.deepEqual(values(log, 0x91825f1c), [0xbf7d70a4]);
    }
    assert.deepEqual(values(live, 0x91825ea0), [0x3f7d70a4]);
    assert.deepEqual(values(held, 0x91825ea0), [0x3f7d70a4, 0]);
    const hold = held.findIndex(([a]) => a === 0x11825c90);
    assert.deepEqual(held.slice(hold, held.findIndex(([a]) => a === 0x118320ae)), [
      [0x11825c90, 2, 1], ...Array.from({ length: 16 }, (_, i) => [0x91825ea0 + 8 * i, 8, 0, 0]),
    ]);
    assert.deepEqual(values(held, 0x11825c8c), []);
    assert.deepEqual(off.at(-1), [0x11825c86, 2, 0]);
    assert.deepEqual(off.filter(([a]) => a >= 0x118260a0 && a < 0x118264a0).map(([a]) => a),
      Array.from({ length: 32 }, (_, i) => rx + i * 8));
  }
});

test("txInputs releases hold while muted, uses saved gain before each lookup and stops at unity", () => {
  for (const start of [42, 48]) {
    const ramp = blocks.slice(start, start + 6).map(events);
    assert.deepEqual(values(ramp[1], 0x91825c9e).at(-1), 448);
    assert.deepEqual(values(ramp[1], 0x91825c90), [0]);
    assert.deepEqual(values(ramp[1], 0x91825ea4).at(-1), 0x80000000); // negative zero
    assert.deepEqual(ramp.map(log => values(log, 0x91825c8c)), [
      [], [word(RAMP[31])], [word(RAMP[63])], [word(RAMP[95])], [word(1)], [word(1)],
    ]);
    for (const [block, first, count] of [[1, 0, 32], [2, 32, 32], [3, 64, 32], [4, 96, 1], [5, 97, 0]]) {
      const log = ramp[block];
      const expected = [[0x11825c90, 2, 0], [0x11825c8c, 4, word(first ? RAMP[first - 1] : 0)]];
      if (count) expected.push([0x11835ec4, 4, 0x11831aa0]);
      for (let i = 0; i < count; i++) {
        const index = first + i, x = scaled(i, block % 2), gain = index ? RAMP[index - 1] : 0;
        expected.push([0x11825ea0 + 4 * i, 4, word(x)], [0x11825c92, 2, index],
          [0x91825ea0 + 4 * i, 4, word(x * gain)], [0x11831aa0 + 4 * index, 4, word(RAMP[index])],
          [0x91825c92, 2, index + 1]);
      }
      expected.push([0x91825c8c, 4, word(RAMP[first + count - 1])]);
      assert.deepEqual(log.slice(log.findIndex(([a]) => a === 0x11825c90),
        log.findIndex(([a]) => a === 0x118320ae)), expected);
    }
  }
});

test("txInputs dispatches every TX mode after baseband or alternating CW buffer clears", () => {
  for (const [index, block] of blocks.entries()) {
    if (index === 20 || index === 41) continue;
    const mode = index < 42 ? index % 21 % 10 : index < 48 ? 0 : 7;
    const log = events(block), start = log.findIndex(([a]) => a === 0x118320ae);
    const cw = [2, 3, 7, 8].includes(mode);
    const baseband = [0x1180b8b0, 0, 0x11825ea0, 0x11825f20, 0x11825fa0, 0x118042a6];
    const clears = Array.from({ length: 32 }, (_, i) =>
      [0x91825f20 + (i % 2) * 128 + Math.floor(i / 2) * 8, 8, 0, 0]);
    assert.deepEqual(log.slice(start), [
      [0x118320ae, 2, mode], ...(cw ? clears : [baseband]),
      [0x11815b94, 0, 0x11825f20, 0x11825fa0, 0x11826020, 0x118042da],
    ]);
  }
});

test("checkTxInputs rejects changed samples, widths, calls and fade data in either seed", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.equal(checkTxInputs(padded.subarray(1, -1), RAMP), undefined);
  for (const [seed, offset] of [[0, 0], [0x5a5a5a5a, 90580]]) {
    for (const [block, position] of [
      [0, 0], [0, 694], [0, 830], [0, -42], [0, -21], // GPIO, width, clipped sample, both targets
      [20, -1], [43, 1283], [46, -52], [53, -1], // TX-off, curve pointer, saved gain, final return
    ]) {
      const start = offset + blocks.slice(0, block).reduce((sum, b) => sum + b.length, 0);
      const bad = Buffer.from(report);
      bad[start + (position < 0 ? blocks[block].length + position : position)] ^= 1;
      assert.throws(() => checkTxInputs(bad, RAMP), {
        message: `unexpected INT5 TX block ${block} for seed 0x${seed.toString(16)}`,
      });
    }
  }
});

test("checkTxInputs rejects reordered blocks, missing data, extra bytes and a truncated curve", () => {
  const swapped = Buffer.concat([blocks[1], blocks[0], report.subarray(blocks[0].length + blocks[1].length)]);
  assert.throws(() => checkTxInputs(swapped, RAMP), /block 0 for seed 0x0/);
  assert.throws(() => checkTxInputs(report.subarray(0, 90580), RAMP), /block 0 for seed 0x5a5a5a5a/);
  assert.throws(() => checkTxInputs(report.subarray(0, -1), RAMP), /block 53 for seed 0x5a5a5a5a/);
  assert.throws(() => checkTxInputs(Buffer.concat([report, Buffer.of(0)]), RAMP), /extra INT5 TX input data/);
  assert.throws(() => checkTxInputs(report, RAMP.slice(0, 96)), /invalid TX gain at index 96/);
});

test("checkTxInputsReport counts synthetic blocks in response order from an unaligned bounded view", () => {
  assert.equal(rampBytes.length, 396);
  assert.equal(prefixedReport.length, 181556);
  // Python's <99f prefix followed by both unchanged seed runs.
  assert.equal(createHash("sha256").update(prefixedReport).digest("hex"),
    "fb477f674da2eeb9459e5505f1b79da8323c3e47fee6ad96c912a4e9a96d2ec4");
  const padded = new Uint8Array(prefixedReport.length + 5).fill(0xff);
  padded.set(prefixedReport, 3);
  assert.deepEqual(Object.entries(checkTxInputsReport(padded.subarray(3, -2))), [
    ["syntheticBlocks", 108], ["stockBlocks", 0],
  ]);
});

test("checkTxInputsReport rejects missing or truncated prefixes, short reports and trailing data", () => {
  for (const bad of [report, rampBytes.subarray(0, -1), prefixedReport.subarray(1),
    prefixedReport.subarray(0, -1), Buffer.concat([prefixedReport, Buffer.of(0)])]) {
    assert.throws(() => checkTxInputsReport(bad), /table-prefixed report size \(expected 181556 bytes\)/);
  }
});

test("checkTxInputsReport rejects noncanonical tables even when the explicit-table check succeeds", () => {
  const altered = Buffer.from(rampBytes);
  altered[4 * 31] ^= 1;
  const gains = RAMP.map((_, i) => altered.readFloatLE(4 * i));
  const matching = Buffer.concat([...txInputs(gains), ...txInputs(gains)]);
  checkTxInputs(matching, gains);
  assert.throws(() => checkTxInputsReport(Buffer.concat([altered, matching])), /unexpected INT5 TX input \.cinit table/);
  const unused = Buffer.from(prefixedReport);
  unused[4 * 98] ^= 1; // The final entry is never read by the fade.
  assert.throws(() => checkTxInputsReport(unused), /unexpected INT5 TX input \.cinit table/);
  const swappedEndian = Buffer.concat([Buffer.from(rampBytes).swap32(), report]);
  assert.throws(() => checkTxInputsReport(swappedEndian), /unexpected INT5 TX input \.cinit table/);
});

test("checkTxInputsReport rejects reordered blocks and report mutations after a valid prefix", () => {
  const swapped = Buffer.concat([rampBytes, blocks[1], blocks[0], report.subarray(blocks[0].length + blocks[1].length)]);
  assert.throws(() => checkTxInputsReport(swapped), /block 0 for seed 0x0/);
  for (const [offset, error] of [
    [396, /block 0 for seed 0x0/],
    [396 + 90580, /block 0 for seed 0x5a5a5a5a/],
    [181556 - 1, /block 53 for seed 0x5a5a5a5a/],
  ] as const) {
    const bad = Buffer.from(prefixedReport);
    bad[offset] ^= 1;
    assert.throws(() => checkTxInputsReport(bad), error);
  }
});
