import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { AF, checkNotches, DNF, IF, INDEX, notchTrials, reset, update } from "../../tools/dsp/notches.ts";
import { words } from "../../tools/dsp/words.ts";

const STORE = 0x80000000;

function* parseEvents(record: Buffer): Generator<[number, number, bigint]> {
  let pos = 0;
  while (pos < record.length) {
    const address = record.readUInt32LE(pos);
    const width = record[pos + 4];
    pos += 5;
    let value = 0n;
    for (let i = width - 1; i >= 0; i--) value = (value << 8n) | BigInt(record[pos + i]);
    yield [address, width, value];
    pos += width;
  }
}

test("auto notch is not just a clear", () => {
  const record = reset(0, DNF);
  const image = record.subarray(record.length - (0x1c78 + 28));
  const guard = Buffer.alloc(4, 0xa5);
  assert.deepEqual(image.subarray(0, 4), guard);
  const one = Buffer.alloc(4);
  one.writeFloatLE(1.0);
  assert.deepEqual(image.subarray(4, -24), Buffer.concat([Buffer.alloc(0x1c30), one, Buffer.alloc(68)]));
  assert.deepEqual(image.subarray(-24), Buffer.concat([guard, guard, Buffer.alloc(8), guard, guard]));
  const writes = [...parseEvents(record.subarray(0, record.length - image.length))];
  assert.ok(writes.some(([a, w, v]) => a === ((STORE | (DNF + 0xe14)) >>> 0) && w === 4 && v === 0n));
  assert.ok(writes.some(([a, w, v]) => a === ((STORE | (DNF + 0x1c30)) >>> 0) && w === 4 && v === 0x3f800000n));
  assert.ok(writes.some(([a, w, v]) => a === ((STORE | (DNF + 0x1c70)) >>> 0) && w === 8 && v === 0n));
});

test("manual bank width and sentinels", () => {
  const af = reset(0, AF);
  const bank = Buffer.alloc(116);
  bank.writeUInt16LE(999, 0);
  assert.deepEqual(af.subarray(-256, -24), Buffer.concat([bank, bank]));
  const expectedTail = Buffer.concat([Buffer.alloc(2), Buffer.alloc(2, 0xa5), Buffer.alloc(8), Buffer.alloc(4, 0xa5)]);
  for (const record of [af, reset(0, IF, 9, 0)]) {
    assert.deepEqual(record.subarray(-16), expectedTail);
  }
});

test("IF reset with update returning immediately", () => {
  for (const [word, links] of [
    [0, []],
    [0x8000, []],
    [2, [0x1180b762]],
    [0x7fff, [0x1180b762]],
    [0x8001, [0x1180b762, 0x1180b808]],
    [0xffff, [0x1180b762, 0x1180b808]],
  ] as const) {
    const record = reset(0, IF, 9, word, -17);
    const trace = [...parseEvents(record.subarray(0, record.length - 492))];
    assert.deepEqual(trace.filter(([, n]) => n === 0).map(([a]) => a), [...links]);
    const expected = Buffer.alloc(464);
    if (links.length) {
      expected.writeInt16LE(-17, 0);
      expected.writeUInt16LE(word, 2);
      expected.writeUInt16LE(9, 8);
    }
    assert.deepEqual(record.subarray(-488, -24), expected);
    if (!links.length) {
      assert.equal(trace.filter(([a, w, v]) => a === ((STORE | (IF + 2)) >>> 0) && w === 2 && v === 0n).length, 2);
    }
  }
});

test("update selects opposite bank and limits only the register", () => {
  for (const bank of [0, 1]) {
    for (let mode = 0; mode < 10; mode++) {
      const record = update(bank, mode, 0x1141, -17);
      const dest = IF + 232 * (1 - bank);
      const trace = [...parseEvents(record.subarray(0, -16))];
      assert.ok(trace.some(([a, w, v]) => a === ((STORE | INDEX) >>> 0) && w === 2 && v === BigInt(1 - bank)));
      assert.ok(trace.some(([a, w, v]) => a === ((STORE | (dest + 4)) >>> 0) && w === 4 && v === 0x4548a000n));
      assert.ok(trace.some(([a, w, v]) => a === ((STORE | (dest + 32)) >>> 0) && w === 2 && v === 1n));
      const signed = [0, 3, 4, 7].includes(mode) ? -3200.0 : 3200.0;
      const tail = record.subarray(-16);
      assert.deepEqual([tail.readFloatLE(0), tail.readFloatLE(4), tail.readFloatLE(8), tail.readUInt32LE(12)],
        [signed, -170.0, 1.0, dest]);
    }
  }
});

test("update Q read and negative zero", () => {
  const record = update(0, 0, 0, 23);
  const trace = [...parseEvents(record.subarray(0, -16))];
  assert.ok(trace.some(([a, w, v]) => a === INDEX + 16 && w === 4 && v === 0x40000000n));
  const tail = record.subarray(-16, -4);
  assert.deepEqual(tail, Buffer.concat([words(0x80000000), (() => {
    const b = Buffer.alloc(8);
    b.writeFloatLE(230.0, 0);
    b.writeFloatLE(2.0, 4);
    return b;
  })()]));
  const wideTrace = [...parseEvents(update(0, 0, 0x1000, 23).subarray(0, -16))];
  assert.ok(!wideTrace.some(([a, w, v]) => a === INDEX + 16 && w === 4 && v === 0x40000000n));
});

test("checkNotches matches Python oracle SHA-256 and rejects corruptions, order and length", () => {
  const rows = [...notchTrials()];
  assert.equal(rows.length, 1320);
  assert.deepEqual(rows[0], rows[1]);
  const data = Buffer.concat(rows);
  assert.equal(data.length, 427056);
  // Synthetic Python notch_trials() digest.
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "ee821afbfabd6ffa57d6195de3b81c41644cf918a00714c3ffae43ba0be4b4cf");
  assert.deepEqual(checkNotches(data), { records: 1320 });
  for (const pos of [0, rows[0].length, data.length - 12]) {
    const bad = Buffer.from(data);
    bad[pos] ^= 1;
    assert.throws(() => checkNotches(bad), /unexpected notch/);
  }
  assert.throws(() => checkNotches(data.subarray(0, -1)), /unexpected notch/);
  assert.throws(() => checkNotches(Buffer.concat([data, Buffer.from("!")])), /extra notch/);
});
