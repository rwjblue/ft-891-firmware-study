import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { biquad4 } from "../../tools/dsp/biquad.ts";
import {
  BAND_CHANGES, cascadeBlocks, checkCascades, checkCascadesReport, checkLiveBand, checkLiveBandReport,
  switchedBlocks, syntheticPassbandPrefix,
} from "../../tools/dsp/cascades.ts";
import { FILTERS } from "../../tools/dsp/passband.ts";
import { bits, words } from "../../tools/dsp/words.ts";

function identityTables(): Map<number, Buffer> {
  const tables = new Map<number, Buffer>();
  for (const [bp, ap, n] of FILTERS) {
    tables.set(bp, Buffer.concat(Array.from({ length: n }, () => words(bits(1), 0, 0))));
    tables.set(ap, Buffer.alloc(8 * n));
  }
  return tables;
}

test("impulse and live history match exact dyadic biquad steps", () => {
  const blocks = cascadeBlocks(new Map());
  const first = blocks.next().value![2];
  assert.deepEqual(
    Array.from({ length: 6 }, (_, i) => first.readFloatLE(4 * i)),
    [3 / 4, -11 / 32, 55 / 256, -99 / 2048, 319 / 16384, -99 / 32768],
  );
  const second = blocks.next().value![2];
  // The next input starts at 3/16; the first state word survives the call.
  assert.equal(second.readFloatLE(0), 3 / 32 + 319 / 16384);
});

test("second sample adds saved word before previous input and tail reverses feedback subtraction", () => {
  const eps = 2 ** -25;
  const [y1] = biquad4([1, 1, 0, 0], [1, eps, 0], [0, 0], [0, -1]);
  assert.equal(y1[1], eps);
  const [y2] = biquad4([1, 2, 1, 0], [1, 0, 0], [1, eps], [0, 0]);
  assert.deepEqual(y2.slice(0, 3), [1, 1, 0]);
  const [y3, saved] = biquad4([0, 1, 2, 1], [0, 1, 0], [1, eps], [0, 0]);
  assert.deepEqual(y3, [0, 0, 1, 1]);
  assert.deepEqual(saved, [-eps, -eps]);
});

test("all section counts, distinct pointers and malformed filter rejection", () => {
  const tables = identityTables();
  const [bp, ap, n] = FILTERS[6];
  tables.set(bp, Buffer.concat([tables.get(bp)!.subarray(0, -12), words(bits(0.5), 0, 0)]));
  const records = [...cascadeBlocks(tables)];
  assert.equal(records.length, 32);
  for (const [index, block, record] of records.slice(4)) {
    assert.equal(record.length, 16 + 8 * FILTERS[index][2]);
    if (block === 0) {
      assert.deepEqual(
        Array.from({ length: 4 }, (_, i) => record.readFloatLE(4 * i)),
        [index === 6 ? 0.5 : 1, 0, 0, 0],
      );
    }
  }
  tables.delete(bp);
  assert.throws(() => [...cascadeBlocks(tables)], /filter 6/);
  tables.set(bp, Buffer.alloc(12 * n));
  tables.set(ap, Buffer.concat([tables.get(ap)!, Buffer.alloc(4)]));
  assert.throws(() => [...cascadeBlocks(tables)], /filter 6/);
});

test("checkCascades and checkCascadesReport match Python SHA-256 and reject corruption or wrong length", () => {
  const tables = identityTables();
  const one = Buffer.concat([...cascadeBlocks(tables)].map(([, , data]) => data));
  assert.equal(one.length, 2240);
  const expected = Buffer.concat([one, one]);
  assert.equal(createHash("sha256").update(expected).digest("hex"),
    "a97d28e712ef5eb02b9a45a7156195dd554ab7095408c30bc106752f875795ac");
  assert.equal(checkCascades(expected, tables), 64);
  const framed = Buffer.concat([syntheticPassbandPrefix(), expected]);
  assert.deepEqual(checkCascadesReport(framed), { blocks: 64 });
  for (const offset of [0, 16, one.length, expected.length - 1]) {
    const damaged = Buffer.from(expected);
    damaged[offset] ^= 1;
    assert.throws(() => checkCascades(damaged, tables), /unexpected TX cascade/);
  }
  for (const damaged of [one, expected.subarray(0, -1), Buffer.concat([expected, Buffer.from("X")])]) {
    assert.throws(() => checkCascades(damaged, tables));
  }
  assert.throws(() => checkCascadesReport(framed.subarray(0, 100)), /passband tables/);
});

test("live passband tail survives shorter filter, resets on mode change, and rejects corruption", () => {
  const tables = identityTables();
  const [, ap, n] = FILTERS[4];
  tables.set(ap, Buffer.concat([Buffer.alloc(8 * (n - 1)), words(bits(-0.5), 0)]));
  const blocks = [...switchedBlocks(tables)];
  assert.equal(blocks.length, 11);
  const tail = 16 + 8 * (n - 1);
  assert.notDeepEqual(blocks[2].subarray(tail), Buffer.alloc(144 - tail));
  for (const i of [3, 4]) assert.deepEqual(blocks[i].subarray(tail), blocks[2].subarray(tail));
  assert.ok(blocks[5].readFloatLE(0) > 1.0);
  assert.deepEqual(blocks[6], blocks[0]);
  assert.deepEqual(blocks[8], Buffer.concat([words(bits(1)), Buffer.alloc(140)]));
  assert.deepEqual(blocks[9], blocks[8]);

  const identity = identityTables();
  const audio = [...switchedBlocks(identity)];
  const parts: Buffer[] = [];
  for (const word of [0x0032, 0xab57]) {
    for (const [i, [mode, selector]] of BAND_CHANGES.entries()) {
      const header = Buffer.alloc(8);
      header.writeUInt16LE(mode, 0);
      header.writeUInt16LE(i >= 4 ? word : 0x0032, 2);
      header.writeUInt16LE(selector, 4);
      header.writeUInt16LE(mode !== 6 ? 1 : 0, 6);
      parts.push(header, audio[i]);
    }
  }
  const records = Buffer.concat(parts);
  assert.equal(records.length, 3344);
  assert.equal(createHash("sha256").update(records).digest("hex"),
    "6f0a3b9827e679c4f5ad5004aeaa5f67114b96ad236ac5b9dee8bf245042332e");
  assert.equal(checkLiveBand(records, identity), 22);
  const framed = Buffer.concat([syntheticPassbandPrefix(), records]);
  assert.deepEqual(checkLiveBandReport(framed), { blocks: 22 });
  for (const offset of [2 * 152 + 4, 8 * 152 + 6, 15 * 152 + 2, 15 * 152 + 8, records.length - 1]) {
    const changed = Buffer.from(records);
    changed[offset] ^= 1;
    assert.throws(() => checkLiveBand(changed, identity), /live passband block/);
  }
  for (const bad of [records.subarray(0, -1), Buffer.concat([records, Buffer.from("X")])]) {
    assert.throws(() => checkLiveBand(bad, identity));
  }
  assert.throws(() => checkLiveBandReport(framed.subarray(0, 100)), /passband tables/);
});
