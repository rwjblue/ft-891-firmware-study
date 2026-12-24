import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  buildSsbIf, checkRxIfStages, checkRxIfStagesReport, loadIfStages, RX_IF_STAGES_TABLE_LAYOUT,
  stageImage, StageTrial, stageTrials,
} from "../../tools/dsp/rx-if-stages.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const L2 = 0x11800000;

function synthetic(seed: number): Buffer {
  const ram = Buffer.alloc(0x40000, seed);
  for (const [at, first, count] of [
    [0x2d090, 100, 21], [0x2d0e8, 200, 21], [0x2d218, -30, 21], [0x2d270, 40, 21],
    [0x2d448, 300, 14], [0x2d608, 400, 14], [0x2da30, 500, 9], [0x2da90, 600, 9],
  ]) {
    for (let i = 0; i < count; i++) ram.writeFloatLE(first + i, at + 4 * i);
  }
  return ram;
}

function expectExpansion(ram: Buffer, bank: number, source: number, first: number, count: number) {
  ram.writeUInt32LE(source, bank + 8);
  const triples = [first, first + 1, first + 2];
  for (let i = 3; i < count + 2; i++) triples.push(1, first + i, 1);
  triples.forEach((x, i) => ram.writeFloatLE(x, bank + 16 + i * 4));
}

test("each direct numerator hit preserves stale triples regardless of the other bank", () => {
  const base = 0x2db8c;
  for (const [left, right] of [[7, 7], [1, 12], [12, 1]]) {
    for (let mask = 0; mask < 4; mask++) {
      const ram = synthetic(0x85);
      const banks = left === 7
        ? [[base + 36, 0x1182da90, 600, left], [base + 1024, 0x1182da90, 600, right]]
        : [[base + 36, 0x1182d448, 300, left], [base + 1024, 0x1182d608, 400, right]];
      banks.forEach(([at, source, , count], i) => {
        ram.writeUInt16LE(count, at);
        ram.writeUInt32LE(source, at + 4);
        if (mask & (1 << i)) ram.writeUInt32LE(source, at + 8);
      });
      const expected = Buffer.from(ram);
      banks.forEach(([at, source, first, count], i) => {
        if (!(mask & (1 << i))) expectExpansion(expected, at, source, first, count);
      });
      loadIfStages(ram, L2 + base);
      assert.deepEqual(ram, expected);
    }
  }
});

test("B4 selects only the first step; the active slot and supplied pointer select the second", () => {
  for (const base of [0x2db8c, 0x2eb8c]) {
    for (let mask = 0; mask < 4; mask++) {
      const ram = synthetic(base === 0x2db8c ? 0xb6 : 0xca);
      ram.writeUInt16LE(0, base);
      ram.writeUInt16LE(19, base + 2);
      ram.writeUInt32LE(0x1182d218, 0x35df8); // Opposite sideband's offset table.
      ram.writeInt16LE(-7, 0x3208e);
      if (mask & 1) ram.writeUInt32LE(0x1182d448, base + 44);
      if (mask & 2) ram.writeUInt32LE(0x1182d608, base + 1032);
      const expected = Buffer.from(ram);
      for (const [at, source, denominator, first, bit] of [
        [base + 36, 0x1182d448, 0x1182d480, 300, 1], [base + 1024, 0x1182d608, 0x1182d640, 400, 2],
      ]) {
        expected.writeUInt16LE(12, at);
        expected.writeUInt32LE(source, at + 4);
        expected.writeUInt32LE(denominator, at + 12);
        if (!(bit & mask)) expectExpansion(expected, at, source, first, 12);
      }
      expected.writeUInt32LE(0x1182d0e8, 0x35df4);
      expected.writeInt16LE(-7, 0x35dfc);
      expected.writeFloatLE(-70, 0x35e00);
      expected.writeFloatLE(103, base + 1012);
      expected.writeFloatLE(219, base + 2000);
      expected.writeFloatLE(219, base + 2004);
      // Independently rounded binary32 steps for 103 and 219 - (-11) - 70 = 160.
      expected.writeUInt32LE(0x3bdce669, base + 1016);
      expected.writeUInt32LE(0x3c2b92a7, base + 2008);
      for (const offset of [32, 1020, 2012]) expected.writeUInt32LE(0, base + offset);
      for (const at of [base + 628, base + 1616, 0x2e370]) expected.fill(0, at, at + 384);
      buildSsbIf(ram, L2 + base, 3);
      assert.deepEqual(ram, expected);
    }
  }
});

test("signed shift extremes change the second step but not the reference or first step", () => {
  const base = 0x2db8c, ram = synthetic(0xcc);
  ram.writeUInt16LE(1, base);
  ram.writeUInt16LE(0, base + 4);
  ram.writeUInt32LE(0x1182d218, 0x35df8);
  for (const [shift, step] of [[-32768, 0xc1ab73d2], [32767, 0x41abb023]]) {
    ram.writeInt16LE(shift, 0x3208e);
    buildSsbIf(ram, L2 + base, 20);
    assert.equal(ram.readInt16LE(0x35dfc), shift);
    assert.equal(ram.readFloatLE(0x35e00), shift * 10);
    assert.equal(ram.readUInt32LE(base + 1016), 0x3c00adfd);
    assert.equal(ram.readFloatLE(base + 2004), 200);
    assert.equal(ram.readUInt32LE(base + 2008), step);
  }
});

test("the offset follows the supplied pointer, not the mode", () => {
  const ram = synthetic(0x97), base = 0x2db8c;
  ram.writeUInt16LE(1, base);
  ram.writeUInt16LE(0, base + 4);
  ram.writeInt16LE(0, 0x3208e);
  for (const [address, step] of [[0x1182d270, 0x3c2b92a7], [0x1182d218, 0x3c76a2cf]]) {
    ram.writeUInt32LE(address, 0x35df8);
    buildSsbIf(ram, L2 + base, 0);
    assert.equal(ram.readUInt32LE(base + 2008), step); // 200 - 40, then 200 - (-30).
  }
});

test("reject controls outside this model instead of indexing a neighboring table", () => {
  const base = 0x2db8c, ram = synthetic(0xf3);
  ram.writeUInt16LE(0, base);
  ram.writeUInt16LE(0, base + 2);
  ram.writeUInt32LE(0x1182d270, 0x35df8);
  for (const width of [-1, 2.5, 21]) assert.throws(() => buildSsbIf(ram, L2 + base, width), /width/);
  ram.writeUInt16LE(999, base + 2);
  assert.throws(() => buildSsbIf(ram, L2 + base, 4), /width/);
  ram.writeUInt16LE(0, base + 2);
  ram.writeUInt32LE(0, 0x35df8);
  assert.throws(() => buildSsbIf(ram, L2 + base, 4), /offset/);
  ram.writeUInt16LE(2, base);
  assert.throws(() => buildSsbIf(ram, L2 + base, 4), /mode/);
  ram.writeUInt16LE(0, base + 36);
  ram.writeUInt32LE(0x1182d448, base + 40);
  assert.throws(() => loadIfStages(ram, L2 + base), /count/);
});

function floatRange(first: number, count: number): Buffer {
  return words(...Array.from({ length: count }, (_, i) => bits(first + i)));
}

const traceTables = new Map<number, Buffer>([
  [0x1182d090, floatRange(100, 21)], [0x1182d0e8, floatRange(200, 21)],
  [0x1182d218, floatRange(-30, 21)], [0x1182d270, floatRange(40, 21)],
  [0x1182d448, floatRange(300, 14)], [0x1182d608, floatRange(400, 14)],
  [0x1182da30, floatRange(500, 9)], [0x1182da90, floatRange(600, 9)],
]);

test("stageTrials matches Python SHA-256 and checkRxIfStages rejects bad tables, swaps, and corruption", () => {
  const image = stageImage(traceTables);
  const rows = [...stageTrials(traceTables)];
  const report = Buffer.concat(rows);
  assert.equal(rows.length, 148);
  assert.equal(report.length, 1_162_300);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "2e7273be2db0a0d2c47597240d49d1fc7273f84c874a9a2ff977fd90e4c8d80c");
  assert.equal(checkRxIfStages(report, traceTables), 148);
  const prefix = Buffer.concat(RX_IF_STAGES_TABLE_LAYOUT.map(([addr]) => traceTables.get(addr)!));
  assert.deepEqual(checkRxIfStagesReport(Buffer.concat([prefix, report])), { records: 148 });

  for (const [address, data] of traceTables) {
    for (const badData of [undefined, data.subarray(0, -1), Buffer.concat([data, Buffer.from("x")])]) {
      const bad = new Map(traceTables);
      if (badData === undefined) bad.delete(address);
      else bad.set(address, badData);
      assert.throws(() => stageImage(bad), /RX IF stage table/);
    }
  }
  const direct = new StageTrial(image, 0);
  const hitRow = direct.direct(0, 3);
  const reads = [44, 40, 1032, 1028].map(o => Buffer.concat([words(0x1182db8c + o), Buffer.of(4), words(0x1182da30)]));
  assert.deepEqual(hitRow.subarray(25, hitRow.length - direct.snapshot().length), Buffer.concat([...reads, Buffer.of(0, 0)]));
  const pair = Buffer.concat([reads[0], reads[1]]);
  const at = report.indexOf(pair);
  assert.ok(at >= 0);
  const swappedReads = Buffer.from(report);
  Buffer.concat([reads[1], reads[0]]).copy(swappedReads, at);
  assert.throws(() => checkRxIfStages(swappedReads, traceTables), /RX IF stage trial/);

  const storeMarker = Buffer.concat([words(0x80000000 | (0x1182db8c + 52)), Buffer.of(4), words(bits(500))]);
  const storeAt = rows[0].indexOf(storeMarker);
  const snapLen = direct.snapshot().length;
  for (const pos of [0, storeAt + 4, storeAt + 5, rows[0].length - snapLen, report.length - 1]) {
    const bad = Buffer.from(report);
    bad[pos] ^= 1;
    assert.throws(() => checkRxIfStages(bad, traceTables), /RX IF stage trial/);
  }
  const swapped = Buffer.concat([rows[1], rows[0], ...rows.slice(2)]);
  for (const bad of [swapped, report.subarray(0, -1), Buffer.concat([report, Buffer.from("x")])]) {
    assert.throws(() => checkRxIfStages(bad, traceTables), /RX IF stage/);
  }
});
