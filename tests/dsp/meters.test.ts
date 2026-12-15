import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkMeters, meterTrial } from "../../tools/dsp/meters.ts";

const highs = [0x34, 0xab];
const initialComp = [0x7755, 0, 0.25, 3.75];

function decode(data: Buffer) {
  assert.equal(data.length, 41);
  const input = (offset: number) => data.readUInt32LE(offset) === 0xffffffff ? null : data.readFloatLE(offset);
  const slot = data[0];
  const reply = slot === 0x21 ? 9 : 15;
  // UART length, then two complete store sequences, low byte first.
  assert.deepEqual([...data.subarray(28)], [12, 4, 3, 0, data[reply], 4, 1, 4, 3, 0, data[reply + 1], 4, 1]);
  return {
    slot, log: input(1), fix: input(5), touched: data[27],
    smeter: [data.readUInt16LE(9), data.readUInt16LE(11), data.readUInt16LE(13)],
    comp: [data.readUInt16LE(15), data.readUInt16LE(17), data.readFloatLE(19), data.readFloatLE(23)],
  };
}

test("meterTrial leaves the S-meter slot and cache alone on scope and zero-input exits", () => {
  for (const high of highs) {
    const [scope, zero] = meterTrial(high);
    const unchanged = { slot: 0x21, log: null, fix: null, smeter: [0x7755, 255, 0x66aa], comp: initialComp };
    assert.deepEqual(decode(scope), { ...unchanged, touched: 0x20 });
    assert.deepEqual(decode(zero), { ...unchanged, touched: 0 });
  }
});

test("meterTrial gates the converted S-meter level, truncates to a halfword and inverts without wrapping", () => {
  for (const high of highs) {
    const records = [...meterTrial(high)];
    assert.equal(records.length, 301);
    function receive(index: number, log: number, fix: number, level: number) {
      const word = high * 256 + level;
      assert.deepEqual(decode(records[index]), {
        slot: 0x21, log, fix, touched: 0x70, smeter: [word, level, word], comp: initialComp,
      }, `S-meter index ${index}`);
    }
    receive(2, 1, 101.5, 255); // Not ready: still calls both helpers.
    receive(3, 1, 101.5, 154);
    receive(4, 10, 61.5, 194);
    receive(5, 100, 21.5, 234);
    receive(6, 1000, -18.5, 0);
    receive(7, Math.fround(0.01), 181.5, 74);
    receive(8, 1, -0.75, 255); // Unlike -18.5, truncation gives zero.
    for (let code = 0; code < 256; code++) receive(9 + code, 1, code + 0.25, 255 - code);
    receive(265, 1, 256.25, 0);
  }
});

test("meterTrial refreshes COMP on poll five, resets gain and holds the fractional result across gain changes", () => {
  // 20 * |log10(1/4)| with binary32 rounding at the log and product boundaries.
  const quarter = 12.041200637817383;
  const gains = [0.25, 1, 0, 0.005, 0.01, 0.1, 10];
  const logInputs = [0.25, 1, 0.01, 0.01, 0.01, 0.1, 10];
  const held = [3.75, quarter, 0, 40, 40, 40, 20, 20];
  const replies = [3, 12, 0, 40, 40, 40, 20, 20];
  for (const high of highs) {
    const polls = [...meterTrial(high)].slice(266).map(decode);
    const unchanged = { slot: 0x25, fix: null, smeter: [high * 256, 0, high * 256] };
    for (const [i, gain] of gains.entries()) {
      for (let count = 1; count <= 4; count++) {
        assert.deepEqual(polls[5 * i + count - 1], {
          ...unchanged, log: null, touched: 0x0c, comp: [replies[i], count, Math.fround(gain), held[i]],
        });
      }
      assert.deepEqual(polls[5 * i + 4], {
        ...unchanged, log: Math.fround(logInputs[i]), touched: 0x0f, comp: [replies[i + 1], 0, 1, held[i + 1]],
      });
    }
  }
});

test("checkMeters counts the complete report and rejects altered calls, state, store masks, UART bytes, order and length", () => {
  const trials = highs.map(high => [...meterTrial(high)]);
  const records = trials.flat();
  const report = Buffer.concat(records);
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  const good = padded.subarray(1, -1);
  assert.equal(records.length, 602);
  assert.equal(good.length, 24_682);
  // Synthetic meter_trial(0x34) then meter_trial(0xab) at 62b6e304, not probe output.
  assert.equal(createHash("sha256").update(good).digest("hex"),
    "c639ee138212815b5f53d9d9f6a0e3a63651221f13e6acbfd8cb088b2a36b70b");
  assert.deepEqual(checkMeters(good), { records: 602 });
  for (const [index, offsets] of [
    [0, [0, 1, 5, 27]], [3, [1, 9, 11]], [4, [5, 32]], [7, [13]],
    [270, [1, 15, 17, 19, 27]], [271, [23, 27]], [301 + 265, [28, 29, 38]], [601, [40]],
  ] as const) {
    for (const offset of offsets) {
      const bad = good.slice();
      bad[index * 41 + offset] ^= 1;
      const high = index < 301 ? 0x34 : 0xab;
      assert.throws(() => checkMeters(bad), { message: `unexpected DSP meter poll ${index % 301 + 1} (high byte ${high})` });
    }
  }
  // The first two polls have no high-byte-dependent stores or replies.
  assert.throws(() => checkMeters(Buffer.concat([...trials[1], ...trials[0]])), {
    message: "unexpected DSP meter poll 3 (high byte 52)",
  });
  [records[269], records[270]] = [records[270], records[269]];
  assert.throws(() => checkMeters(Buffer.concat(records)), /DSP meter poll 270 /);
  assert.throws(() => checkMeters(good.subarray(0, -1)), /DSP meter poll 301 \(high byte 171\)/);
  assert.throws(() => checkMeters(Buffer.concat([good, Buffer.of(0)])), /trailing DSP meter data/);
});
