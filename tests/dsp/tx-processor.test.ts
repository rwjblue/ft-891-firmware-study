import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  checkTxProcessor, checkTxProcessorReport, COPY, GAIN, INIT, MAIN, Processor, processorTrials, syntheticTxProcessorGainTable, UPDATE,
} from "../../tools/dsp/tx-processor.ts";
import { words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const STATE = 0x11832b58, LEVEL = 0x118320b8, STORE = 0x80000000;
const COMPRESS = 0x1180a0c4, RESTORE = 0x11817360;
const TABLE = syntheticTxProcessorGainTable();
const records = [...processorTrials(TABLE)];
const report = Buffer.concat(records);

function floats(...values: number[]): Buffer {
  const data = Buffer.alloc(4 * values.length);
  values.forEach((value, i) => data.writeFloatLE(value, 4 * i));
  return data;
}

function access(address: number, value: number, size: 2 | 4 = 2): Buffer {
  return Buffer.concat([words(address), Buffer.of(size), words(value).subarray(0, size)]);
}

function occurrences(data: Buffer, needle: Buffer): number {
  let count = 0;
  for (let i = data.indexOf(needle); i !== -1; i = data.indexOf(needle, i + needle.length)) count++;
  return count;
}

function ram(record: Buffer, wrapper = false): Buffer {
  const end = record.length - (wrapper ? 32 : 0);
  return record.subarray(end - 84, end);
}

test("processorTrials matches the Python record boundaries and complete synthetic report", () => {
  assert.equal(TABLE.length, 202);
  assert.deepEqual(Array.from({ length: 101 }, (_, i) => TABLE.readUInt16LE(2 * i)),
    Array.from({ length: 101 }, (_, i) => 17 + i));
  assert.equal(records.length, 186);
  assert.equal(report.length, 51_556);
  // tools/dsp_tx_processor_model.py at af50d58c with tests/test_dsp_tx_processor.py's TABLES.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "5cd8eebb2cb374e27b01a3331e9c780ff042cf00752399691070d24f4df73fc4");
  assert.equal(framedRecordSha256(records), "1e2a5ba30878feafd97e564e0a5861e0f1e414f26acaf6803496c90b587d54ba");
});

test("Processor initializer hits the 999 sentinel and leaves the supplied parameters and guards alone", () => {
  const processor = new Processor(0, TABLE);
  const before = words(...Array.from({ length: 21 }, (_, i) => 0xa5a5a5a5 ^ (STATE - 4 + 4 * i)));
  const initialized = ram(processor.run(INIT, 999));
  const expected = Buffer.alloc(76);
  expected.writeUInt16LE(999);
  before.copy(expected, 4, 8, 24);
  expected.writeFloatLE(1, 24);
  expected.writeFloatLE(1, 28);
  expected.writeFloatLE(0.106, 36);
  assert.deepEqual(initialized, Buffer.concat([before.subarray(0, 4), expected, before.subarray(-4)]));
  const parameters = floats(2, 3, 4, 4);
  assert.deepEqual(ram(processor.run(INIT, 37)).subarray(8, 24), parameters);
  const zero = ram(processor.run(INIT, 0));
  assert.deepEqual(zero.subarray(8, 24), parameters);
  assert.equal(zero.readUInt16LE(48), 0);
  // Earlier records are snapshots, not views into the carried state.
  assert.equal(initialized.readUInt16LE(4), 999);
});

test("Processor retains all cache bits, clips only the index and repeats signed high-bit misses", () => {
  const processor = new Processor(0x5a5a5a5a, TABLE);
  for (const [word, index] of [
    [99, 99], [100, 100], [101, 100], [256, 100], [0x7fff, 100],
    [0x8000, 0], [0x8001, 1], [0x8065, 100], [0xffff, 100],
  ]) {
    const first = processor.run(UPDATE, word);
    const repeat = processor.run(UPDATE, word);
    assert.equal(ram(repeat).readUInt16LE(4), word);
    assert.equal(ram(repeat).readUInt16LE(6), index);
    const read = access(LEVEL, word);
    assert.equal(occurrences(first, read), 2);
    assert.equal(occurrences(repeat, read), word & 0x8000 ? 2 : 1);
    const lookup = access(GAIN + 2 * index, 17 + index);
    assert.equal(first.includes(lookup), index !== 0);
    assert.equal(repeat.includes(lookup), Boolean(index && (word & 0x8000)));
    assert.equal(ram(repeat).readUInt16LE(48), Number(index !== 0));
  }
});

test("Processor records the rounded math operands separately from each seed's supplied results", () => {
  for (const [seed, power] of [[0, 2], [0x5a5a5a5a, 8]]) {
    const processor = new Processor(seed, TABLE);
    const record = processor.run(UPDATE, 100);
    assert.ok(record.includes(Buffer.concat([words(0x11809ef4), floats(0.6)])));
    assert.ok(record.includes(Buffer.concat([words(0x11809f0c), floats(1, power)])));
    assert.ok(record.includes(Buffer.concat([words(0x11809f50), floats(1, 234)])));
    assert.deepEqual(ram(record).subarray(8, 24), floats(power, power + 1, power + 2, power + 2));
    // Level 99 distinguishes rounding the first multiply from rounding only at the call.
    assert.ok(processor.run(UPDATE, 99).includes(words(0x11809ef4, 0x3f181063)));
  }
});

test("Processor wrappers preserve register observations, copy clear, cached gate and both sample blocks", () => {
  for (const [entry, resume, block, cached, bypass] of [
    [MAIN, 0x1180a6d4, 0x11835ca8, STATE + 44, 0x1180a6d8],
    [COPY, 0x1180a540, 0x11835cb8, STATE, 0x1180a544],
  ] as const) {
    for (const seed of [0, 0x5a5a5a5a]) {
      const processor = new Processor(seed, TABLE);
      processor.run(INIT, 0);
      const changed = processor.run(entry, 1);
      const hit = processor.run(entry, 1);
      const clear = access(STORE | (STATE + 24), 0, 4);
      const expectedBlocks = seed
        ? floats(0.375, 0.25, 0.125, -0, -0.125, -0.25, -0.375, -0.5)
        : floats(-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1);
      for (const record of [changed, hit]) {
        assert.equal(record.includes(clear), entry === COPY);
        assert.equal(ram(record, true).readFloatLE(28), entry === COPY ? 0 : 1);
        assert.deepEqual(record.subarray(-32), expectedBlocks);
      }
      assert.ok(changed.includes(words(COMPRESS, resume, block, STATE + 36, STATE + 16)));
      const b6 = seed ? seed ^ 0x1018 : 0;
      assert.ok(hit.includes(words(COMPRESS, resume, block, cached, b6)));
      assert.ok(processor.run(entry, 1, 0).includes(words(RESTORE, bypass)));
      assert.ok(processor.run(entry, 0).includes(words(RESTORE, bypass)));
      for (const gate of [2, 0x8000]) {
        const forced = processor.run(entry, 0, gate);
        assert.ok(forced.includes(access(STATE + 44, gate)));
        assert.ok(forced.includes(words(COMPRESS, resume, block, cached, b6)));
      }
      assert.ok(processor.run(entry, 0, 0).includes(words(RESTORE, bypass)));
    }
  }
});

test("Processor and checkTxProcessor require an exact external u16le gain table", () => {
  assert.throws(() => Reflect.construct(Processor, [0]), /gain table/);
  for (const length of [0, 200, 204]) {
    const malformed = new Uint8Array(length);
    assert.throws(() => new Processor(0, malformed), /gain table/);
    assert.throws(() => checkTxProcessor(report, malformed), /gain table/);
  }
  const table = new Uint8Array(204).subarray(1, -1);
  table.set(TABLE);
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  view.setUint16(2, 0, true);
  view.setUint16(2 * 37, 0xff80, true);
  const processor = new Processor(0, table);
  for (const [word, gain] of [[1, 0], [37, 0xff80]]) {
    const record = processor.run(UPDATE, word);
    assert.ok(record.includes(access(GAIN + 2 * word, gain)));
    assert.ok(record.includes(Buffer.concat([words(0x11809f50), floats(1, 2 * gain)])));
    assert.equal(ram(record).readUInt16LE(48), 1);
    assert.deepEqual(ram(record).subarray(8, 24), floats(2, 3, 4, 4));
  }
  const external = Buffer.concat([...processorTrials(table)]);
  assert.equal(external.length, report.length);
  checkTxProcessor(external, table);
  assert.throws(() => checkTxProcessor(external, TABLE), /TX processor record 1$/);
  assert.throws(() => checkTxProcessor(report, table), /TX processor record 1$/);
});

test("checkTxProcessor rejects changed order, widths, math, targets, guards and length", () => {
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  checkTxProcessor(padded.subarray(1, -1), TABLE);
  const reordered = Buffer.concat([report.subarray(9, 18), report.subarray(0, 9), report.subarray(18)]);
  assert.throws(() => checkTxProcessor(reordered, TABLE), /TX processor record 0$/);
  assert.throws(() => checkTxProcessor(report.subarray(0, -1), TABLE), /TX processor record 185$/);
  assert.throws(() => checkTxProcessor(Buffer.concat([report, Buffer.of(0)]), TABLE), /extra TX processor records$/);
  for (const [tag, delta, trial] of [
    [LEVEL, 4, 0], [0x11809ef4, 4, 1], [0x1180a654, 8, 64], [0x1180a50a, 8, 126],
    [COMPRESS, 0, 64], [COMPRESS, 8, 64], [RESTORE, 4, 62],
  ]) {
    const bad = Buffer.from(report);
    const start = bad.indexOf(words(tag));
    assert.ok(start >= 0);
    bad[start + delta] ^= 1;
    assert.throws(() => checkTxProcessor(bad, TABLE), { message: `unexpected TX processor record ${trial}` });
  }
  // Both guarded state edges and the final sample word in the last wrapper.
  for (const offset of [-116, -33, -1]) {
    const bad = Buffer.from(report);
    bad[bad.length + offset] ^= 1;
    assert.throws(() => checkTxProcessor(bad, TABLE), /TX processor record 185$/);
  }
});

test("checkTxProcessorReport accepts the offset u16le payload and reports only synthetic records", () => {
  const bytes = Buffer.concat([TABLE, report]);
  assert.equal(bytes.length, 51_758);
  const padded = new Uint8Array(bytes.length + 2).fill(0xff);
  padded.set(bytes, 1);
  assert.deepEqual(Object.entries(checkTxProcessorReport(padded.subarray(1, -1))),
    [["syntheticRecords", 186], ["stockRecords", 0]]);
});

test("checkTxProcessorReport binds all gain bytes even when the explicit report agrees", () => {
  const unused = Buffer.from(TABLE);
  unused.writeUInt16LE(0, 0); // Level zero never reads a gain.
  checkTxProcessor(report, unused);
  for (const table of [Buffer.alloc(202), unused]) {
    assert.throws(() => checkTxProcessorReport(Buffer.concat([table, report])), /unexpected TX processor \.cinit table/);
  }
  const changed = Buffer.from(TABLE);
  changed[2 * 37] ^= 1;
  const changedReport = Buffer.concat([...processorTrials(changed)]);
  assert.throws(() => checkTxProcessorReport(Buffer.concat([changed, changedReport])), /unexpected TX processor \.cinit table/);
  assert.throws(() => checkTxProcessorReport(Buffer.concat([TABLE, changedReport])), /TX processor record 1$/);
});

test("checkTxProcessorReport requires exact lengths and checks through the final record", () => {
  const bytes = Buffer.concat([TABLE, report]);
  const truncatedTable = TABLE.subarray(0, 201);
  for (const malformed of [report, truncatedTable, Buffer.concat([truncatedTable, report]),
    bytes.subarray(0, -1), Buffer.concat([bytes, Buffer.of(0)])]) {
    assert.throws(() => checkTxProcessorReport(malformed), /report size \(expected 51758 bytes\)/);
  }
  bytes[bytes.length - 1] ^= 1;
  assert.throws(() => checkTxProcessorReport(bytes), /TX processor record 185$/);
});
