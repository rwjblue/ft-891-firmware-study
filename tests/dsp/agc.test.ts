import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { AgcState, agcTrials, checkAgc } from "../../tools/dsp/agc.ts";

const AGC = 0x11832fa8, ATTEN = 0x11835d8c, ADC = 0x11835e68;
const STACK = 0x11835d20, STORE = 0x80000000;
const IMAGE = 144 + 16 + 12;
const UPDATE_TAIL = 3 * 8 + IMAGE;
const SAVES = 9 + 6 * 13;

function access(address: number, width: number, value: number): Buffer {
  const bytes = Buffer.alloc(5 + width);
  bytes.writeUInt32LE(address);
  bytes[4] = width;
  if (width === 8) bytes.writeBigUInt64LE(BigInt(value), 5);
  else bytes.writeUIntLE(value, 5, width);
  return bytes;
}

function dirtyImage(fill: number): Buffer {
  const image = Buffer.alloc(IMAGE);
  const addresses = [
    ...Array.from({ length: 36 }, (_, i) => AGC - 4 + i * 4),
    ATTEN - 4, ATTEN, ATTEN + 4, ATTEN + 8, ADC - 4, ADC, ADC + 4,
  ];
  addresses.forEach((address, i) => image.writeInt32LE(address ^ fill, 4 * i));
  return image;
}

test("initialize clears exactly 136 bytes before setting defaults and preserves all three windows' guards", () => {
  const state = new AgcState(0x5a5a5a5a);
  const expected = dirtyImage(0x5a5a5a5a);
  assert.deepEqual(state.image(), expected);
  expected.fill(0, 4, 140);
  for (const offset of [0, 4, 12, 80, 94]) expected.writeUInt16LE(999, 4 + offset);
  for (const [offset, value] of [[56, 1], [72, 127], [84, 1 / 60], [100, 1]]) {
    expected.writeFloatLE(value, 4 + offset);
  }
  const record = state.initialize();
  const clear = Buffer.concat([
    ...Array.from({ length: 16 }, (_, i) => access(STORE + AGC + 8 * i, 8, 0)),
    ...Array.from({ length: 8 }, (_, i) => access(STORE + AGC + 128 + i, 1, 0)),
  ]);
  assert.deepEqual(record.subarray(18, 18 + clear.length), clear);
  assert.deepEqual(record.subarray(-IMAGE), expected);
  assert.deepEqual(state.image(), expected);
  assert.deepEqual(state.initialize(), record);
});

test("reset leaves PWM halves, ADC ready, command caches and guards intact on dirty and populated state", () => {
  const stores = Buffer.concat([
    access(STORE + ADC, 4, 0), access(STORE + AGC + 28, 4, 0), access(STORE + AGC + 40, 4, 0),
    access(STORE + AGC + 2, 2, 20),
  ]);
  const dirty = dirtyImage(0xa5a5a5a5);
  assert.ok(!dirty.includes(0));
  for (const populated of [false, true]) {
    const state = new AgcState(0);
    assert.deepEqual(state.image(), dirty);
    const expected = Buffer.from(dirty);
    if (populated) {
      state.update([1, 254, 256]);
      expected.writeUInt16LE(1, 4);
      expected.writeUInt16LE(254, 8);
      expected.writeFloatLE(2, 12);
      expected.writeUInt16LE(256, 16);
      expected.writeFloatLE(0.04, 20);
      expected.writeUInt16LE(254, 148);
    }
    for (const at of [32, 44, 164]) expected.writeUInt32LE(0, at);
    expected.writeUInt16LE(20, 6);
    const record = Buffer.concat([stores, expected]);
    assert.deepEqual(state.reset(), record);
    assert.deepEqual(state.reset(), record);
    assert.deepEqual(state.image(), expected);
  }
});

function commandEvents(record: Buffer): Buffer {
  return record.subarray(SAVES, -UPDATE_TAIL);
}

function powerCall(link: number, input: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32LE(link);
  bytes.writeFloatLE(input, 4);
  return bytes;
}

test("only misses reread the command and store it; only attenuation updates the near-data copy", () => {
  const state = new AgcState(0);
  state.initialize();
  const expected = state.image();
  const spill = access(STORE + STACK - 68, 4, 0);
  const enable = access(0x11832084, 2, 1), atten = access(0x11832086, 2, 254), band = access(0x11832088, 2, 256);
  const enableHit = [access(AGC, 2, 1), enable, spill];
  const attenHit = [access(AGC + 4, 2, 254), atten];
  const oldAtten = [access(AGC + 4, 2, 999), access(0x11832086, 2, 999)];
  const oldBand = [access(AGC + 12, 2, 999), access(0x11832088, 2, 999)];
  const hit = state.update([999, 999, 999]);
  assert.deepEqual(commandEvents(hit), Buffer.concat([
    access(AGC, 2, 999), access(0x11832084, 2, 999), spill, ...oldAtten, ...oldBand,
  ]));
  assert.deepEqual(state.image(), expected);
  const changed = state.update([1, 999, 999]);
  assert.equal(changed.length, hit.length + 14);
  assert.deepEqual(commandEvents(changed), Buffer.concat([
    access(AGC, 2, 999), enable, enable, spill, access(STORE + AGC, 2, 1), ...oldAtten, ...oldBand,
  ]));
  expected.writeUInt16LE(1, 4);
  assert.deepEqual(state.image(), expected);
  // Both isolated changes give -1/40, but they use different links and supplied results.
  assert.deepEqual(commandEvents(state.update([1, 254, 999])), Buffer.concat([
    ...enableHit, oldAtten[0], atten, atten, access(STORE + ATTEN, 2, 254), access(STORE + AGC + 4, 2, 254),
    powerCall(0x11807ad4, -1 / 40), access(STORE + AGC + 8, 4, 0x40000000), ...oldBand,
  ]));
  expected.writeUInt16LE(254, 8);
  expected.writeFloatLE(2, 12);
  expected.writeUInt16LE(254, 148);
  assert.deepEqual(state.image(), expected);
  assert.deepEqual(commandEvents(state.update([1, 254, 256])), Buffer.concat([
    ...enableHit, ...attenHit, oldBand[0], band, band, access(STORE + AGC + 12, 2, 256),
    powerCall(0x11807b2c, -1 / 40), access(STORE + AGC + 16, 4, 0x3d23d70a),
  ]));
  expected.writeUInt16LE(256, 16);
  expected.writeFloatLE(0.04, 20);
  assert.deepEqual(commandEvents(state.update([1, 254, 256])), Buffer.concat([
    ...enableHit, ...attenHit, access(AGC + 12, 2, 256), band,
  ]));
  assert.deepEqual(state.image(), expected);
});

test("high-bit repeats compare unsigned caches to signed commands but use unsigned power inputs", () => {
  const state = new AgcState(0);
  state.initialize();
  // 0x8001 distinguishes scaling by binary32 0.025 from dividing by 40 (0x444b3666).
  for (const [word, signed, magnitude] of [
    [0x7fff, 32767, 0], [0x8000, -32768, 0x444b34cd], [0x8001, -32767, 0x444b3667], [0xffff, -1, 0x44cc0000],
  ]) {
    state.update([word, word, word]);
    const record = state.update([word, word, word]);
    const operands = record.subarray(-UPDATE_TAIL, -IMAGE);
    for (const at of [0, 8, 16]) {
      assert.equal(operands.readUInt32LE(at), word);
      assert.equal(operands.readInt32LE(at + 4), signed);
    }
    const events = commandEvents(record);
    assert.equal(events.length, signed < 0 ? 134 : 51);
    for (const [link, sign] of [[0x11807ad4, 0], [0x11807b2c, 0x80000000]]) {
      const target = Buffer.alloc(4);
      target.writeUInt32LE(link);
      const at = events.indexOf(target);
      if (signed >= 0) assert.equal(at, -1);
      else {
        assert.ok(at >= 0);
        assert.equal(events.readUInt32LE(at + 4), magnitude + sign);
      }
    }
  }
});

const trials = [...agcTrials()];
const stream = Buffer.concat(trials);

test("agcTrials repeats dirty reset, init, nine control triples and in-use reset for each seed", () => {
  const sizes = [
    206, 206, 535, 535, 334, 334, 417, 334, 348, 334, 372, 334,
    365, 334, 403, 334, 417, 334, 417, 417, 417, 417, 206, 206,
  ];
  assert.equal(trials.length, 48);
  assert.deepEqual(trials.map(t => t.length), [...sizes, ...sizes]);
  const commands = [
    [999, 999, 999], [0, 0, 0], [1, 0, 0], [1, 254, 0], [1, 254, 256], [1, 255, 255],
    [32767, 256, 254], [-32768, -32767, -1], [-1, -1, -32768],
  ];
  for (const start of [0, 24]) {
    for (const index of [0, 2, 22]) assert.deepEqual(trials[start + index], trials[start + index + 1]);
    let cached = [999, 999, 999];
    for (const [i, record] of trials.slice(start + 4, start + 22).entries()) {
      const operands = record.subarray(-UPDATE_TAIL, -IMAGE);
      const signed = commands[Math.floor(i / 2)];
      assert.deepEqual([0, 8, 16].map(at => operands.readUInt32LE(at)), cached);
      assert.deepEqual([4, 12, 20].map(at => operands.readInt32LE(at)), signed);
      cached = signed.map(x => x & 0xffff);
      assert.deepEqual([4, 8, 16].map(at => record.readUInt16LE(record.length - IMAGE + at)), cached);
    }
  }
  // Synthetic Python agc_trials() at 1227af2f, not probe output.
  assert.equal(stream.length, 17_112);
  assert.equal(createHash("sha256").update(stream).digest("hex"),
    "c07b3174bac0638cdc8be2b58ebc12126ac104eaee8dfbd00929ba771dff598e");
});

test("checkAgc rejects reordered accesses or trials, corrupt widths, operands, state, guards and length", () => {
  const padded = Uint8Array.from(Buffer.concat([Buffer.of(0), stream, Buffer.of(0)]));
  assert.deepEqual(checkAgc(padded.subarray(1, -1)), { records: 48 });
  const reordered = Buffer.concat([stream.subarray(9, 18), stream.subarray(0, 9), stream.subarray(18)]);
  assert.throws(() => checkAgc(reordered), /AGC state record 0$/);
  const power = trials[6].indexOf(powerCall(0x11807ad4, -255 / 40));
  assert.ok(power > SAVES);
  for (const [trial, offsets] of [
    [1, [4, 5]], [3, [18, 22]], [6, [power, power + 4]], [19, [-UPDATE_TAIL, 6 - UPDATE_TAIL, 8 - IMAGE]],
    [23, [-1]], [30, [14, 18]], [47, [-172, -32, -28, -16, -12, -4]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Buffer.from(trials[trial]);
      bad[offset < 0 ? bad.length + offset : offset] ^= 1;
      assert.throws(() => checkAgc(Buffer.concat(trials.with(trial, bad))),
        { message: `unexpected AGC state record ${trial}` });
    }
  }
  const swapped = Buffer.concat(trials.toSpliced(6, 2, trials[7], trials[6]));
  assert.throws(() => checkAgc(swapped), /AGC state record 6$/);
  assert.throws(() => checkAgc(stream.subarray(0, -1)), /AGC state record 47$/);
  assert.throws(() => checkAgc(Buffer.concat([stream, Buffer.of(0)])), /extra AGC state records/);
});
