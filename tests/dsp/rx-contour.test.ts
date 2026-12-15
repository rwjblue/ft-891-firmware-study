import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxContour, rxContourTrials } from "../../tools/dsp/rx-contour.ts";
import { words } from "../../tools/dsp/words.ts";

const records = [...rxContourTrials()];
const imageSize = 88 + 14 + 36 + 208;
const image = (record: Buffer) => record.subarray(-imageSize);
const events = (record: Buffer) => record.subarray(0, -imageSize);
const tag = (address: number, width = 0) => Buffer.concat([words(address), Buffer.of(width)]);
const clear = (offset: number) => Buffer.concat([tag(0x918332b8 + offset, 8), words(0, 0)]);
const coefficient = tag(0x11811c00), section = tag(0x11811aa8);

test("Contour init calls update even on a masked hit and clears only history after it returns", () => {
  for (const base of [0, 54]) {
    const seed = base ? 0x5a : 0;
    const hit = records[base], enable = records[base + 4];
    const expected = Buffer.from(Array.from({ length: 88 }, (_, i) => 128 + (((48 + i) ^ seed) % 128)));
    expected.writeUInt16LE(7, 8);
    expected.writeInt16LE(-2, 10);
    expected.writeUInt16LE(3, 12);
    expected.writeUInt16LE(1, 30);
    expected.fill(0, 32, 48);
    assert.deepEqual(image(hit).subarray(0, 88), expected);
    assert.deepEqual(hit, records[base + 1]);
    assert.equal(image(hit).readUInt16LE(92), 0x8007);
    assert.equal(events(hit).includes(coefficient), false);
    assert.ok(events(hit).includes(Buffer.concat([tag(0x11811d60), words(0x11811e70, 0x11835d18)])));
    const tail = Buffer.concat([tag(0x11811e70), words(0x11811e70, 0x11835d18), clear(32), clear(24)]);
    for (const record of records.slice(base, base + 6)) assert.ok(events(record).includes(tail));
    const firstClear = events(enable).indexOf(clear(24));
    assert.ok(firstClear >= 0 && firstClear < events(enable).indexOf(coefficient));
    assert.ok(events(enable).indexOf(tail) > events(enable).indexOf(coefficient));
    assert.equal(events(records[base + 5]).includes(coefficient), false);
  }
});

test("Contour applies the raw low 12 bits, signed level and unsigned width, but changed zero vetoes refresh", () => {
  for (const base of [6, 60]) {
    const first = (i: number) => records[base + 2 * i];
    const off = image(first(1)), all = image(first(9));
    assert.equal(off.readUInt16LE(8), 0);
    assert.equal(off.readUInt16LE(30), 0);
    assert.equal(off.readFloatLE(20), 4);
    assert.equal(off.readFloatLE(24), 0.5);
    assert.equal(events(first(1)).includes(coefficient), false);
    assert.equal(all.readUInt16LE(8), 4095);
    assert.equal(all.readFloatLE(16), 40950);
    assert.equal(all.readFloatLE(20), -32768);
    assert.equal(all.readFloatLE(24), 32767);
    assert.equal(image(first(15)).readFloatLE(16), 80);
    for (const i of [4, 5]) {
      assert.equal(image(first(i)).readUInt16LE(30), 0);
      assert.ok(events(first(i)).includes(coefficient));
    }
    for (let i = 0; i < 16; i++) {
      const repeat = records[base + 2 * i + 1];
      assert.deepEqual(image(repeat), image(first(i)));
      assert.equal(events(repeat).includes(coefficient), i === 13 || i === 14);
    }
    assert.equal(image(first(13)).readFloatLE(24), 32768);
    assert.equal(image(first(14)).readFloatLE(24), 65535);
  }
});

test("Contour runner tests the gate independently of the cached code and stops before the in-place section", () => {
  for (const base of [38, 92]) {
    const block = base === 38 ? 0x11835b20 : 0x11835a20;
    const stop = Buffer.concat([section, words(0x11811fdc, 0x11835d10, block, 0x118332e0, 0x118332f4, 0x118332d0, block, 48)]);
    const back = Buffer.concat([tag(0x11800000), words(0x11800000, 0x11835d20)]);
    for (const [i, record] of records.slice(base, base + 16).entries()) {
      const end = [1, 3, 4, 5, 6, 10].includes(i) ? back : stop;
      assert.deepEqual(events(record).subarray(-end.length), end);
      assert.equal(events(record).includes(Buffer.concat([clear(24), clear(32)])), i === 2 || i === 15);
      assert.deepEqual(image(record).subarray(138), image(records[base]).subarray(138));
    }
    assert.equal(image(records[base + 10]).readUInt16LE(8), 7); // Closed.
    assert.equal(image(records[base + 11]).readUInt16LE(8), 0); // Open.
    assert.equal(image(records[base + 11]).readUInt16LE(30), 0x8000);
  }
});

const report = Buffer.concat(records);

test("rxContourTrials matches the synthetic Python report boundaries and checkRxContour counts every record", () => {
  const sizes = [
    // Init.
    506, 506, 573, 506, 582, 506,
    // Update.
    436, 436, 503, 436, 512, 436, 436, 436, 472, 436, 472, 436, 457, 436, 472, 436,
    472, 436, 532, 436, 436, 436, 436, 436, 486, 436, 495, 472, 472, 472, 558, 436,
    // Run.
    471, 536, 547, 469, 505, 505, 490, 507, 507, 567, 469, 471, 521, 530, 507, 593,
  ];
  assert.deepEqual(records.map(record => record.length), [...sizes, ...sizes]);
  assert.equal(records.filter(record => events(record).includes(coefficient)).length, 46);
  assert.equal(records.filter(record => events(record).includes(section)).length, 20);
  assert.equal(report.length, 52_138);
  // Digest of the independent Python model's synthetic records.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "75f50904e2a17a5ced643a7fb6c62a922a6a1fd74bc7ab2ebccb309abe9b46aa");
  assert.deepEqual(checkRxContour(report), { records: 108 });
});

test("checkRxContour rejects changed accesses, calls, guards, order and length", () => {
  for (const [address, width, offset] of [
    [0x118320a0, 2, 6], [0x118320a2, 2, 5], [0x118320a4, 2, 5], [0x918332ce, 2, 5], [0x918332d0, 8, 12],
    [0x11811c00, 0, 5], [0x11811c00, 0, 12], [0x11811d60, 0, 9],
    [0x11811aa8, 0, 12], [0x11811aa8, 0, 29], [0x11811aa8, 0, 33],
  ]) {
    const at = report.indexOf(tag(address, width));
    assert.ok(at >= 0);
    const bad = Uint8Array.from(report);
    bad[at + offset] ^= 1;
    assert.throws(() => checkRxContour(bad), /RX Contour record/);
  }
  for (const index of [0, 7, 15, 21, 32, 48, 60, 87, 88, 100, 113, 137, 138, imageSize - 1]) {
    const bad = Buffer.from(report);
    bad[bad.length - imageSize + index] ^= 1;
    assert.throws(() => checkRxContour(bad), /record 107/);
  }
  const history = Buffer.concat([clear(32), clear(24)]);
  const at = events(records[0]).indexOf(history);
  assert.ok(at >= 0);
  const reordered = Buffer.from(report);
  Buffer.concat([clear(24), clear(32)]).copy(reordered, at);
  assert.throws(() => checkRxContour(reordered), { message: "RX Contour record 0 mismatch" });
  assert.throws(() => checkRxContour(Buffer.concat(records.toReversed())), /record 0/);
  assert.throws(() => checkRxContour(Buffer.concat(records.toSpliced(2, 2, records[3], records[2]))), /record 2/);
  assert.throws(() => checkRxContour(report.subarray(0, -1)), /record 107/);
  assert.throws(() => checkRxContour(Buffer.concat([report, Buffer.of(0)])), /extra RX Contour/);
});
