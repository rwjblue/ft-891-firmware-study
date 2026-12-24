import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  checkRxIfWidth, checkRxIfWidthReport, RX_IF_WIDTH_TABLE_LAYOUT, selectRxIfWidth, WidthTrial, widthTables, widthTrials,
} from "../../tools/dsp/rx-if-width.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const L2 = 0x11800000, state = 0x2db8c;
const b = [0x1182d6a0, 0x1182d7c8, 0x1182d888, 0x1182d948];
const a = [0x1182d708, 0x1182d810, 0x1182d8d0, 0x1182d990];

function synthetic(base: number, slot: number, old: number): Buffer {
  const ram = Buffer.alloc(0x40000, base === state ? 0xa5 : 0x5a);
  ram.writeUInt16LE(slot, base);
  ram.writeUInt16LE(old, base + 2 * (slot + 1));
  // Three distinct rows, including a tempting nine-section FM row.
  for (let i = 0; i < 3; i++) {
    ram.writeUInt16LE(i === 2 ? 9 : 7, 0x2db68 + 2 * i);
    ram.writeUInt32LE(0x100 + i, 0x2db70 + 4 * i);
    ram.writeUInt32LE(0x200 + i, 0x2db80 + 4 * i);
  }
  for (let i = 0; i < 4; i++) {
    const count = i === 0 ? 24 : 15;
    ram.writeUInt16LE(count, 0x2da08 + 2 * i);
    ram.writeUInt32LE(b[i], 0x2da10 + 4 * i);
    ram.writeUInt32LE(a[i], 0x2da20 + 4 * i);
    for (let j = 0; j < count + 2; j++) ram.writeFloatLE(100 * i + j + 2, b[i] - L2 + 4 * j);
  }
  return ram;
}

function expectedSelection(ram: Buffer, base: number, index: number, clear: boolean): Buffer {
  const result = Buffer.from(ram);
  result.writeUInt16LE(index, base + 2 + 2 * ram.readUInt16LE(base));
  result.writeUInt32LE(0x10000 + index, 0x35e04);
  if (clear) {
    for (const offset of [0x20, 0x3fc, 0x7dc]) result.writeUInt32LE(0, base + offset);
    for (const start of [base + 0x274, base + 0x650, 0x2e370]) result.fill(0, start, start + 0x180);
  }
  return result;
}

test("direct USB and LSB use distinct words, centers and offset banks regardless of slot or prior width", () => {
  for (const selector of ["usb", "lsb"] as const) {
    for (let slot = 0; slot < 10; slot++) {
      for (const [raw, index] of [[0, 0], [1, 1], [20, 20], [21, 20], [256, 20], [65535, 20]]) {
        for (const old of [index, 999]) {
          const base = slot % 2 ? state + 4096 : state;
          const ram = synthetic(base, slot, old);
          const usb = selector === "usb";
          ram.writeUInt16LE(raw, usb ? 0x32072 : 0x32070);
          ram.writeFloatLE(15231, 0x2d038 + 4 * index);
          ram.writeFloatLE(17127, 0x2cfe0 + 4 * index);
          const expected = expectedSelection(ram, base, index, false);
          expected.writeUInt32LE(usb ? 0x1182d270 : 0x1182d218, 0x35df8);
          expected.writeFloatLE(usb ? 15231 : 17127, base + 24);
          // Rounding the reciprocal and intermediate product separately matters for both centers.
          expected.writeUInt32LE(usb ? 0x3f7f32a8 : 0x3f8f7b9b, base + 28);
          assert.deepEqual(selectRxIfWidth(ram, selector, L2 + base), {
            target: 0x118024d0, link: usb ? 0x11802710 : 0x11802790, a4: L2 + base, b4: index,
          });
          assert.ok(ram.equals(expected), `${selector} slot ${slot}, raw ${raw}, old ${old}`);
        }
      }
    }
  }
});

test("FM stops at row one, refreshes both descriptors and clears histories even on a hit", () => {
  const base = state + 4096;
  for (const raw of [0, 1, 2, 0x100, 0x8000, 0xffff]) {
    const index = raw === 0 ? 0 : 1;
    const ram = synthetic(base, 9, index);
    ram.writeUInt16LE(raw, 0x3207c);
    const expected = expectedSelection(ram, base, index, true);
    for (const bank of [base + 0x24, base + 0x400]) {
      expected.writeUInt16LE(7, bank);
      expected.writeUInt32LE(0x100 + index, bank + 4);
      expected.writeUInt32LE(0x200 + index, bank + 12);
    }
    assert.deepEqual(selectRxIfWidth(ram, "fm", L2 + base), {
      target: 0x11802320, link: 0x1180281a, a4: L2 + base, b4: L2 + base + 0x400, a6: 0x1182db70,
    });
    assert.ok(ram.equals(expected));
  }
});

test("AM compares prior numerator pointers independently, expands only misses and preserves unused tails", () => {
  for (const [raw, index, count] of [[0, 0, 24], [1, 1, 15], [2, 2, 15], [3, 3, 15], [4, 3, 15], [65535, 3, 15]]) {
    for (let mask = 0; mask <= 3; mask++) {
      const ram = synthetic(state, 5, mask ? 999 : index);
      ram.writeUInt16LE(raw, 0x3207a);
      ram.writeUInt16LE(15, 0x2dbb0);
      ram.writeUInt16LE(15, 0x2df8c);
      if (mask & 1) ram.writeUInt32LE(b[index], 0x2dbb8);
      if (mask & 2) ram.writeUInt32LE(b[index], 0x2df94);
      const expected = expectedSelection(ram, state, index, true);
      for (const [bank, bit] of [[0x2dbb0, 1], [0x2df8c, 2]]) {
        expected.writeUInt16LE(count, bank);
        expected.writeUInt32LE(b[index], bank + 4);
        expected.writeUInt32LE(b[index], bank + 8);
        expected.writeUInt32LE(a[index], bank + 12);
        if (mask & bit) continue;
        const first = index * 100 + 2;
        const triples = [first, first + 1, first + 2];
        for (let i = 3; i < count + 2; i++) triples.push(1, first + i, 1);
        triples.forEach((x, i) => expected.writeFloatLE(x, bank + 16 + 4 * i));
      }
      assert.equal(selectRxIfWidth(ram, "am"), null);
      assert.ok(ram.equals(expected), `AM width ${raw}, mask ${mask}`);
    }
  }
});

test("reject unsupported inputs rather than treating the reset sentinel as an active slot", () => {
  for (const slot of [10, 999, 65535]) {
    const bad = synthetic(state, 0, 999);
    bad.writeUInt16LE(slot, state);
    assert.throws(() => selectRxIfWidth(bad, "usb"), /slots/);
  }
  const ram = synthetic(state, 3, 999);
  ram.writeUInt16LE(1, 0x3207a);
  ram.writeUInt16LE(0, 0x2da0a);
  assert.throws(() => selectRxIfWidth(ram, "am"), /count/);
  assert.throws(() => selectRxIfWidth(ram, "fm", 0), /address/);
});

function u16(...values: number[]): Buffer {
  const out = Buffer.alloc(2 * values.length);
  values.forEach((v, i) => out.writeUInt16LE(v, 2 * i));
  return out;
}

function storeEvent(address: number, val: number, size: 1 | 2 | 4 | 8 = 4): Buffer {
  const data = size === 8 ? Buffer.alloc(8) : words(val).subarray(0, size);
  return Buffer.concat([words(0x80000000 | address), Buffer.of(size), data]);
}

const traceTables = new Map<number, Buffer>([
  [0x1182cfe0, words(...Array.from({ length: 21 }, (_, i) => bits(17107 + i)))],
  [0x1182d038, words(...Array.from({ length: 21 }, (_, i) => bits(15211 + i)))],
  [0x1182da08, u16(24, 15, 15, 15)],
  [0x1182da10, words(...b)],
  [0x1182da20, words(...a)],
  [0x1182db68, u16(7, 7, 9)],
  [0x1182db70, words(41, 42, 43)],
  [0x1182db80, words(51, 52, 53)],
  ...b.map((addr, i): [number, Buffer] => [
    addr, words(...Array.from({ length: i === 0 ? 26 : 17 }, (_, j) => bits(i * 100 + j + 2))),
  ]),
]);

test("widthTrials matches Python SHA-256 and checkRxIfWidth rejects bad tables, swaps, and corruption", () => {
  const image = widthTables(traceTables);
  const rows = [...widthTrials(traceTables)];
  const report = Buffer.concat(rows);
  assert.equal(rows.length, 320);
  assert.equal(report.length, 1_637_624);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "6bafbe0bb76e07fc0b4cf55cfa5660380cb9edc6559652385616547c8d65a2c3");
  assert.equal(checkRxIfWidth(report, traceTables), 320);
  const prefix = Buffer.concat(RX_IF_WIDTH_TABLE_LAYOUT.map(([addr]) => traceTables.get(addr)!));
  assert.deepEqual(checkRxIfWidthReport(Buffer.concat([prefix, report])), { records: 320 });

  for (const [address, data] of traceTables) {
    const bad = new Map(traceTables);
    bad.set(address, data.subarray(0, -1));
    assert.throws(() => widthTables(bad), /malformed/);
  }
  for (const address of [0x1182da08, 0x1182da10, 0x1182db68]) {
    const bad = new Map(traceTables);
    bad.set(address, Buffer.alloc(traceTables.get(address)!.length));
    assert.throws(() => widthTables(bad), /bank layout/);
  }
  for (const [index, marker] of [
    [0, words(0x11832072)], [27, storeEvent(L2 + state + 2, 1, 2)], [94, words(0x11802790)],
    [188, words(0x1182db70)], [244, storeEvent(L2 + state + 52, 0x40000000)],
  ] as const) {
    const bad = Buffer.from(rows[index]);
    const at = bad.lastIndexOf(marker);
    assert.ok(at >= 0);
    bad[at] ^= 1;
    assert.throws(() => checkRxIfWidth(Buffer.concat(rows.with(index, bad)), traceTables),
      new RegExp(`width trial ${index}$`));
  }
  const swapped = Buffer.concat([rows[1], rows[0], ...rows.slice(2)]);
  const flippedEnd = Buffer.from(report);
  flippedEnd[flippedEnd.length - 1] ^= 1;
  for (const bad of [swapped, flippedEnd, report.subarray(0, -1), Buffer.concat([report, Buffer.of(0)])]) {
    assert.throws(() => checkRxIfWidth(bad, traceTables), /RX IF width/);
  }
  // Verify sideband trail stops at builder boundary before ready store.
  const sideband = new WidthTrial(image, 0);
  sideband.select(0x33, 7, 20);
  const events = Buffer.concat(sideband.events);
  const boundary = Buffer.concat([
    words(0x118024d0, 0x11802710, 0x11835d20, L2 + state, 20), Buffer.of(0, 0), storeEvent(0x11835e06, 1, 2),
  ]);
  assert.ok(events.subarray(-boundary.length).equals(boundary));
});
