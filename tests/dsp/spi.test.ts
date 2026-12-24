import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkSpi, spiTrial } from "../../tools/dsp/spi.ts";

const seeds = [0, 0x5a5a5a5a];
const short = seeds.map(seed => [...spiTrial(seed)]);
const initial = Array.from({ length: 16 }, (_, i) => 100 + i);
const halfStores = new Set([0x91835e60, 0x91835e62, 0x91835e64, 0x91835e6c]);

function unpack(row: Buffer) {
  const traffic = row.subarray(1, 1 + row[0]);
  const events: number[][] = [];
  for (let i = 0; i < traffic.length;) {
    const address = traffic.readUInt32LE(i);
    i += 4;
    if (halfStores.has(address)) {
      events.push([address, traffic.readUInt16LE(i)]);
      i += 2;
    } else if (address >= 0x11833348 && address < 0x11833388) {
      events.push([address, traffic.readUInt32LE(i), traffic.readUInt32LE(i + 4)]);
      i += 8;
    } else {
      events.push([address, address === 0x91835e68 ? traffic.readFloatLE(i) : traffic.readUInt32LE(i)]);
      i += 4;
    }
  }
  const state = row.subarray(1 + row[0]);
  const fields = [state.readUInt32LE(), state.readUInt16LE(4), state.readUInt16LE(6), state.readUInt16LE(8),
    state.readUInt16LE(10), state.readFloatLE(12), state.readUInt16LE(16)];
  const ring = Array.from({ length: 16 }, (_, i) => state.readUInt32LE(18 + 4 * i));
  return { events, fields, ring, poll: state.subarray(82) };
}

function checkMeter(poll: Buffer, high: number, level: number): void {
  assert.equal(poll.length, 41);
  assert.deepEqual([poll[0], poll.readFloatLE(1), poll.readFloatLE(5)], [0x21, 1, 101.5]);
  const word = high * 256 + level;
  assert.deepEqual(Array.from({ length: 5 }, (_, i) => poll.readUInt16LE(9 + 2 * i)), [word, level, word, 0x7755, 0]);
  assert.deepEqual([poll.readFloatLE(19), poll.readFloatLE(23)], [0.25, 3.75]);
  assert.deepEqual([...poll.subarray(27)], [0x70, 12, 4, 3, 0, level, 4, 1, 4, 3, 0, high, 4, 1]);
}

function vectorEvents(vector: number): number[][] {
  return [[0x81800044, 0x800], [0x01f0e064, vector], [0x91835e5c, Math.floor(vector / 2)]];
}

for (const [phase, seed] of seeds.entries()) {
  const rows = short[phase], high = phase ? 0xab : 0x34;

  test(`SPI1 seed ${seed}: setup order and full-width INT7 vector gating`, () => {
    assert.equal(rows.length, 295);
    const setup = unpack(rows[0]);
    assert.deepEqual(setup.events, [
      [0x81e27a28, 3], [0x81e27120, 1], [0x01e27128, 0], [0x01e27828, 3],
      [0x01c14134, seed], [0x81c14134, phase ? 0x5a51511a : 0x10110],
      [0x81f0e000, 1], [0x81f0e000, 0], [0x81f0e004, 3], [0x81f0e014, 0xa01],
      [0x81f0e050, 0x2ff0f], [0x81f0e04c, 1], [0x81f0e00c, 0x100], [0x81f0e004, 0x1000003],
      [0x01800104, 0xc2345619], [0x81800104, 0xab345619], [0x81f0e008, 0x100],
      [0x91835e6c, 0], [0x91835e68, 0], [0x81f0e038, 0], [0x91835e64, 0],
    ]);
    const unchanged = [14, phase, 0, 0x3344, 0, 0];
    assert.deepEqual(setup.fields, [0xabcdef, ...unchanged]);
    assert.deepEqual(setup.ring, initial);
    checkMeter(setup.poll, high, 255);
    for (let step = 1; step <= 257; step++) {
      const vector = step === 257 ? 0x10024 : step - 1;
      const expected = vectorEvents(vector);
      const accepted = vector === 0x24 || vector === 0x25;
      const word = 0x1000 + vector;
      if (accepted) expected.push([0x81f0e038, 0], [0x01f0e040, word], [0x91835e5c, word], [0x91835e6c, 0]);
      const { events, fields, ring, poll } = unpack(rows[step]);
      assert.deepEqual(events, expected);
      assert.deepEqual(fields, [accepted ? word : Math.floor(vector / 2), ...unchanged]);
      assert.deepEqual(ring, initial);
      assert.equal(poll.length, 0);
    }
  });

  test(`SPI1 seed ${seed}: slot writes precede pair reads; mean and ready outlive averaging`, () => {
    // Keep oldest first. The abbreviated trial skips whole turns but carries the same queue.
    const history = [114, 115, ...initial.slice(0, 14)];
    for (let step = 258; step <= 292; step++) {
      const n = step <= 274 ? 9985 + step - 258 : 19986 + step - 275;
      const word = (73 * n + 3) % 32768, sample = Math.floor(word / 4);
      history.shift();
      history.push(sample);
      const index = (14 + n) % 16, slot = (13 + n) % 16;
      const ring = [...history.slice(16 - index), ...history.slice(0, 16 - index)];
      const averaging = step >= 274 && step <= 290;
      const mean = averaging ? history.reduce((a, b) => a + b) / 16 : step < 274 ? 0 : 4433.75;
      const count = n % 10001;
      const expected = [
        ...vectorEvents(n % 2 ? 0x25 : 0x24), [0x81f0e038, 0], [0x01f0e040, word],
        [0x91835e60, index], [0x91833348 + 4 * slot, sample],
      ];
      if (step === 274 || step === 291) {
        expected.push([0x91835e62, step === 274 ? phase + 2 : phase], [0x91835e64, 0],
          [step === 274 ? 0x81e26090 : 0x81e26094, 0x2000000]);
      } else {
        expected.push([0x91835e64, count]);
      }
      if (averaging) {
        for (let i = 0; i < 8; i++) expected.push([0x11833348 + 8 * i, ring[2 * i], ring[2 * i + 1]]);
        expected.push([0x91835e68, mean], [0x91835e6c, 1]);
      }
      const row = unpack(rows[step]);
      assert.deepEqual(row.events, expected, `step ${step}`);
      assert.deepEqual(row.ring, ring);
      assert.deepEqual(row.fields, [18, index, averaging ? phase + 2 : phase, count, 0x3344, mean, Number(step >= 274)]);
      if (step === 273) checkMeter(row.poll, high, 255);
      else if (step === 274 || step === 291) checkMeter(row.poll, high, 154);
      else assert.equal(row.poll.length, 0);
    }
    assert.equal(unpack(rows[274]).fields[5], 2157.75);
    assert.equal(unpack(rows[290]).fields[5], 4433.75);
    assert.notEqual(unpack(rows[291]).ring.reduce((a, b) => a + b) / 16, 4433.75);
  });

  test(`SPI1 seed ${seed}: scope clears readiness without advancing; high bits stay unsigned`, () => {
    const scope = unpack(rows[293]), sample = unpack(rows[294]);
    assert.deepEqual(scope.events, [
      ...vectorEvents(0x24), [0x81f0e038, 0], [0x01f0e040, 0x89abcdef], [0x91835e5c, 0x89abcdef], [0x91835e6c, 0],
    ]);
    assert.deepEqual(scope.fields, [0x89abcdef, 1, phase, 1, 0x3344, 4433.75, 0]);
    assert.deepEqual(scope.ring, unpack(rows[292]).ring);
    checkMeter(scope.poll, high, 255);
    assert.deepEqual(sample.events, [
      ...vectorEvents(0x25), [0x81f0e038, 0], [0x01f0e040, 0x80001249],
      [0x91835e60, 2], [0x9183334c, 0x20000492], [0x91835e64, 2],
    ]);
    assert.deepEqual(sample.fields, [18, 2, phase, 2, 0x3344, 4433.75, 0]);
    assert.deepEqual(sample.ring, scope.ring.with(1, 0x20000492));
    checkMeter(sample.poll, high, 255);
  });
}

test("continuous SPI1 converges with each abbreviated segment after 16 replacements", () => {
  const reports: Buffer[] = [];
  for (const [phase, seed] of seeds.entries()) {
    const rows = [...spiTrial(seed, true)];
    assert.equal(rows.length, 20263);
    assert.deepEqual(rows.slice(0, 258), short[phase].slice(0, 258));
    assert.equal(unpack(rows[258]).ring[14], 19);
    assert.equal(unpack(rows[257 + 449]).ring[14], 3); // First 15-bit wrap.
    assert.deepEqual(unpack(rows[257 + 10002]).fields, [18, 0, phase + 2, 1, 0x3344, 2176, 1]);
    for (const [n, step, length] of [[10000, 273, 2], [20001, 290, 5]]) {
      const start = 257 + n;
      assert.notDeepEqual(unpack(rows[start - 1]).ring, unpack(short[phase][step - 1]).ring);
      assert.deepEqual(rows.slice(start, start + length), short[phase].slice(step, step + length));
    }
    reports.push(Buffer.concat(rows));
  }
  const stream = Buffer.concat(reports);
  // Synthetic spi_trial() at 62b6e304, not probe output.
  assert.equal(stream.length, 7_977_798);
  assert.equal(createHash("sha256").update(stream).digest("hex"),
    "e7e7df5495d25b019762d74ea2dbc6aa5491f8b69e15ce1c9e325f403f301e71");
  assert.deepEqual(checkSpi(stream, true), { records: 40526 });
  assert.throws(() => checkSpi(stream), /INT7 result at step 258/);
  // Corrupt the first continuous-only SPIBUF sample of the second seed, well past 1 MiB.
  const prefix = short[1].slice(0, 258).reduce((size, row) => size + row.length, 0);
  stream[reports[0].length + prefix + 37] ^= 1;
  assert.throws(() => checkSpi(stream, true), /INT7 result at step 258 \(seed 1515870810\)/);
});

test("checkSpi rejects changed traffic, ring, phase, mean, readiness, meters, order and length", () => {
  const rows = short.flat(), stream = Buffer.concat(rows);
  assert.equal(rows.length, 590);
  assert.equal(stream.length, 70_470);
  assert.equal(createHash("sha256").update(stream).digest("hex"),
    "3e42e4f34ae1404045458e5fcecb7bab9156c34dd610e14d749aa7d83dccb308");
  assert.deepEqual(checkSpi(Uint8Array.from(stream)), { records: 590 });
  assert.throws(() => checkSpi(stream, true), /INT7 result at step 258/);
  const offsets = [0];
  for (const row of rows) offsets.push(offsets.at(-1)! + row.length);
  for (const [step, pos] of [
    [0, 0], [0, 5], [37, 34], [258, -8], // Event length, PSC, SPIBUF read, slot 14.
    [274, 59], [274, 64], [274, 90], [290, -70], // Phase, counter store, pair read, mean.
    [291, -9], [293, -107], [589, -3], [589, -1], // Held level, readiness, final high byte and UART store.
  ]) {
    const bad = Buffer.from(stream);
    bad[offsets[pos < 0 ? step + 1 : step] + pos] ^= 1;
    assert.throws(() => checkSpi(bad), {
      message: `unexpected SPI1 INT7 result at step ${step % 295} (seed ${seeds[Math.floor(step / 295)]})`,
    });
  }
  [rows[37], rows[38]] = [rows[38], rows[37]];
  assert.throws(() => checkSpi(Buffer.concat(rows)), /INT7 result at step 37/);
  assert.throws(() => checkSpi(Buffer.concat([...short[1], ...short[0]])), /INT7 result at step 0/);
  assert.throws(() => checkSpi(stream.subarray(0, -1)), /INT7 result at step 294/);
  assert.throws(() => checkSpi(Buffer.concat([stream, Buffer.of(0)])), /unexpected trailing INT7 data/);
});
