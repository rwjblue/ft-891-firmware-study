import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  checkRxIfCwData, checkRxIfCwDataReport, cwDataImage, CwDataTrial, cwDataTrials,
  RX_IF_CW_DATA_TABLE_LAYOUT, selectCwDataIf,
} from "../../tools/dsp/rx-if-cw-data.ts";
import { bits, words } from "../../tools/dsp/words.ts";

const state = 0x1182db8c, l2 = 0x11800000;
const arms = [["cw", 2, 7, 0x32074], ["rtty", 3, 8, 0x32076], ["data", 4, 9, 0x32078]] as const;

function image(base: number, mode: number, shift: number): Buffer {
  const ram = Buffer.alloc(0x40000, base === state ? 0xa5 : 0x5a);
  ram.writeUInt16LE(mode, base - l2);
  ram.writeInt16LE(shift, 0x3208e);
  ram.writeUInt16LE(2, 0x32074);
  ram.writeUInt16LE(10, 0x32076);
  ram.writeUInt16LE(15, 0x32078);
  for (const [addr, start] of [[0x2d140, 100], [0x2d188, 400], [0x2d1d0, 200], [0x2d2c8, 10]]) {
    for (let i = 0; i < 17; i++) ram.writeFloatLE(start + i, addr + 4 * i);
  }
  for (const [addr, start, count] of [[0x2d320, 500, 26], [0x2d4e0, 600, 26], [0x2d448, 700, 14], [0x2d608, 800, 14]]) {
    for (let i = 0; i < count; i++) ram.writeFloatLE(start + i, addr + 4 * i);
  }
  return ram;
}

test("each supplied arm compares its full command with the supplied slot but writes the active slot", () => {
  for (const [arm, low, high, command] of arms) {
    for (const [mode, slot] of [[low, high], [high, low]]) {
      for (const raw of [0, 9, 10, 16, 17, 256, 999, 32767, 32768, 65535]) {
        const ram = image(state, mode, -7);
        const cache = state - l2 + 2;
        ram.writeUInt16LE(raw, command);
        const old = raw === 256 ? 0 : raw > 16 ? 16 : 999;
        ram.writeUInt16LE(old, cache + 2 * slot);
        ram.writeUInt16LE(raw, cache + 2 * mode);
        const commands = Buffer.from(ram.subarray(0x3206c, 0x32094));
        assert.equal(selectCwDataIf(ram, state, arm, slot, 0), true);
        const index = raw > 16 ? 16 : raw;
        assert.equal(ram.readUInt16LE(cache + 2 * slot), old);
        assert.equal(ram.readUInt16LE(cache + 2 * mode), index);
        assert.equal(ram.readUInt16LE(0x35e04), index);
        assert.equal(ram.readFloatLE(state - l2 + 24), 100 + index);
        assert.equal(ram.readFloatLE(state - l2 + 1012), 400 + index);
        assert.equal(ram.readFloatLE(state - l2 + 2000), 200 + index);
        assert.equal(ram.readUInt32LE(state - l2 + 2008), 0x3c00adfd); // (200+i) - (10+i) - 70
        assert.deepEqual(ram.subarray(0x3206c, 0x32094), commands);
      }
    }
  }
});

test("a hit or supplied bypass leaves the whole image untouched, including the shift", () => {
  for (const [arm, low, high, command] of arms) {
    for (const raw of [10, 999, 65535]) {
      for (const gate of [0, 1]) {
        const ram = image(state, low, 32767);
        ram.writeUInt16LE(raw, command);
        ram.writeUInt16LE(gate ? 1 : raw, state - l2 + 2 + 2 * high);
        const before = Buffer.from(ram);
        assert.equal(selectCwDataIf(ram, state, arm, high, gate), false);
        assert.deepEqual(ram, before);
      }
    }
  }
});

test("rows 9 and 10 switch both prototypes, skip matches independently and clear all three histories", () => {
  const shifts = [-32768, -7, 1, 32767];
  // Binary32 steps for 105.25 - (-31) + 10 * shift, calculated separately.
  const steps = [0xc1ab8063, 0x3b8e1572, 0x3c1cd40c, 0x41aba392];
  for (const [index, count, b, a] of [
    [9, 24, [0x2d320, 0x2d4e0], [0x2d388, 0x2d548]],
    [10, 12, [0x2d448, 0x2d608], [0x2d480, 0x2d640]],
  ] as const) {
    for (const addr of [state, state + 4096]) {
      const base = addr - l2;
      for (let mask = 0; mask < 4; mask++) {
        const ram = image(addr, 7, shifts[mask]);
        ram.writeUInt16LE(index, 0x32074);
        ram.writeUInt16LE(999, base + 16);
        ram.writeFloatLE(200.5, 0x2d140 + 4 * index);
        ram.writeFloatLE(800.75, 0x2d188 + 4 * index);
        ram.writeFloatLE(105.25, 0x2d1d0 + 4 * index);
        ram.writeFloatLE(-31, 0x2d2c8 + 4 * index);
        if (mask & 1) ram.writeUInt32LE(l2 + b[0], base + 44);
        if (mask & 2) ram.writeUInt32LE(l2 + b[1], base + 1032);
        const expected = Buffer.from(ram);
        expected.writeUInt16LE(index, base + 16);
        expected.writeFloatLE(200.5, base + 24);
        expected.writeUInt32LE(0x3c570092, base + 28);
        expected.writeFloatLE(800.75, base + 1012);
        expected.writeUInt32LE(0x3d56aac9, base + 1016);
        expected.writeFloatLE(105.25, base + 2000);
        expected.writeFloatLE(105.25, base + 2004);
        expected.writeUInt32LE(steps[mask], base + 2008);
        expected.writeUInt32LE(0x1182d1d0, 0x35df4);
        expected.writeUInt32LE(0x1182d2c8, 0x35df8);
        expected.writeInt16LE(shifts[mask], 0x35dfc);
        expected.writeFloatLE(shifts[mask] * 10, 0x35e00);
        expected.writeUInt16LE(index, 0x35e04);
        expected.writeUInt16LE(1, 0x35e06);
        for (const [i, bank] of [base + 36, base + 1024].entries()) {
          expected.writeUInt16LE(count, bank);
          expected.writeUInt32LE(l2 + b[i], bank + 4);
          expected.writeUInt32LE(l2 + b[i], bank + 8);
          expected.writeUInt32LE(l2 + a[i], bank + 12);
          if (mask & (1 << i)) continue;
          const lead = (index === 9 ? 500 : 700) + 100 * i;
          const triples = [lead, lead + 1, lead + 2];
          for (let j = 1; j < count; j++) triples.push(1, lead + j + 2, 1);
          triples.forEach((word, j) => expected.writeFloatLE(word, bank + 16 + 4 * j));
        }
        for (const offset of [32, 1020, 2012]) expected.writeUInt32LE(0, base + offset);
        expected.fill(0, base + 628, base + 1012);
        expected.fill(0, base + 1616, base + 2000);
        expected.fill(0, 0x2e370, 0x2e4f0);
        assert.equal(selectCwDataIf(ram, addr, "cw", 7, 0), true);
        assert.deepEqual(ram, expected);
      }
    }
  }
});

test("reject controls outside the supplied states, mode pairs and gate values", () => {
  const ram = image(state, 2, 0);
  const before = Buffer.from(ram);
  assert.throws(() => selectCwDataIf(ram, state + 4, "cw", 2, 0), /state address/);
  assert.throws(() => selectCwDataIf(ram, state, "rtty", 3, 0), RangeError);
  assert.throws(() => selectCwDataIf(ram, state, "cw", 9, 0), RangeError);
  assert.throws(() => selectCwDataIf(ram, state, "cw", 2, 2), RangeError);
  assert.deepEqual(ram, before);
});

function floatRange(start: number, count: number): Buffer {
  return words(...Array.from({ length: count }, (_, i) => bits(start + i)));
}

const traceTables = new Map<number, Buffer>([
  [0x1182d140, floatRange(100, 17)], [0x1182d188, floatRange(400, 17)],
  [0x1182d1d0, floatRange(200, 17)], [0x1182d2c8, floatRange(10, 21)],
  [0x1182d320, floatRange(500, 26)], [0x1182d4e0, floatRange(600, 26)],
  [0x1182d448, floatRange(700, 14)], [0x1182d608, floatRange(800, 14)],
]);

test("cwDataTrials matches Python SHA-256 and checkRxIfCwData rejects bad tables, swaps, and corruption", () => {
  const img = cwDataImage(traceTables);
  const rows = [...cwDataTrials(traceTables)];
  const report = Buffer.concat(rows);
  assert.equal(rows.length, 364);
  assert.equal(report.length, 3_164_004);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "bfeeb2afe98846b0c4d96aba90e9aa3df794bda584995bff669e3a359abdbcf9");
  assert.equal(checkRxIfCwData(report, traceTables), 364);
  const prefix = Buffer.concat(RX_IF_CW_DATA_TABLE_LAYOUT.map(([addr]) => traceTables.get(addr)!));
  assert.deepEqual(checkRxIfCwDataReport(Buffer.concat([prefix, report])), { records: 364 });

  for (const [address, data] of traceTables) {
    for (const badData of [undefined, data.subarray(0, -1), Buffer.concat([data, Buffer.from("x")])]) {
      const bad = new Map(traceTables);
      if (badData === undefined) bad.delete(address);
      else bad.set(address, badData);
      assert.throws(() => cwDataImage(bad), /RX IF CW/);
    }
  }
  const builder = Buffer.concat([words(0x118028a0), Buffer.of(0), words(0x118038d4, 0x11835d20)]);
  const stop = Buffer.concat([words(0x118032d8), Buffer.of(0), words(0x118039d8, 0x11835d20, 0x11830000)]);
  assert.equal(rows.filter(r => r.subarray(0, stop.length).equals(stop)).length, 12);
  assert.equal(rows.filter(r => r.subarray(14, 14 + stop.length).equals(stop)).length, 48);
  const [first, second] = rows;
  for (const pos of [0, 8, first.indexOf(builder) + 5, first.indexOf(stop), first.length - 28, first.length - 1, report.length - 1]) {
    const bad = Buffer.from(report);
    bad[pos] ^= 1;
    assert.throws(() => checkRxIfCwData(bad, traceTables), /RX IF CW/);
  }
  const swapped = Buffer.concat([second, first, ...rows.slice(2)]);
  const reordered = Buffer.concat([report.subarray(7, 14), report.subarray(0, 7), report.subarray(14)]);
  for (const bad of [reordered, swapped, report.subarray(0, -1), Buffer.concat([report, Buffer.from("x")])]) {
    assert.throws(() => checkRxIfCwData(bad, traceTables), /RX IF CW/);
  }
  const trial = new CwDataTrial(img, 0);
  trial.select(2, 7, 17, 16, -7);
  assert.equal(trial.snapshot().readFloatLE(28), 116);
});
