import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkNbSetup, checkNbSetupReport, NB_SETUP_TABLE_LAYOUT, NbSetup, nbSetupTrials } from "../../tools/dsp/nb-setup.ts";

const rows: [string, string, number, number, number][] = JSON.parse(
  readFileSync(new URL("./nb-controls.json", import.meta.url), "utf8"),
);

test("NB config selects two independent tables; only the level nibble saturates at ten", () => {
  assert.ok(Array.isArray(rows));
  const pairs = new Set<number>();
  const levels = new Set<number>();
  for (const row of rows) {
    assert.ok(Array.isArray(row) && row.length === 5);
    const [config, level, width, depth, index] = row;
    for (const word of [config, level]) assert.match(word, /^0x[0-9a-f]{4}$/);
    const low = Number(level) % 16;
    assert.equal(width, Math.floor(Number(config) / 16) % 4);
    assert.equal(depth, Number(config) % 4);
    assert.equal(index, Math.min(10, low));
    pairs.add(width * 4 + depth);
    levels.add(low);
  }
  assert.equal(rows.length, 16);
  assert.equal(pairs.size, 16);
  assert.equal(levels.size, 16);
});

// Same synthetic table bytes as tests/test_dsp_nb.py, including all selector combinations.
const tables = Buffer.from(Array.from({ length: 256 * 512 }, (_, i) => i % 256));
const imageSize = 0xba0 + 560 + 16 + 36;
const state = 0x118303d8, config = 0x118320ee, level = 0x118320f0;
const store = 0x80000000, factor = 0x918303e4, defaultFactor = 0x3f8ccccd;

function seededImage(seed: number): Buffer {
  return Buffer.concat([[0x118303d0, 0xba0], [0x11831de0, 560], [0x118320e8, 16], [0x11835e04, 36]]
    .map(([start, size]) => Buffer.from(Array.from({ length: size }, (_, i) => 128 + ((start + i) ^ seed) % 128))));
}

function image(record: Buffer): Buffer {
  return record.subarray(-imageSize);
}

function accesses(record: Buffer): Buffer {
  return record.subarray(0, -imageSize);
}

function access(tag: number, size: number, value = 0): Buffer {
  const bytes = Buffer.alloc(5 + size);
  bytes.writeUInt32LE(tag);
  bytes[4] = size;
  if (value) bytes.writeUIntLE(value, 5, size);
  return bytes;
}

test("NB history resets exactly 68 interleaved pairs and five words without loads", () => {
  const nb = new NbSetup(0, tables);
  const expected = seededImage(0);
  assert.ok(!expected.includes(0));
  expected.fill(0, 0xba0 + 8, 0xba0 + 8 + 544);
  expected.fill(0, imageSize - 28, imageSize - 8);
  const record = nb.history();
  assert.deepEqual(image(record), expected);
  assert.deepEqual(nb.history(), record);

  const pair = (i: number) => access(0x91831de8 + 8 * i, 8);
  const near = (i: number) => access(0x91835e0c + 4 * i, 4);
  const order = [
    2, 33, 34, 32, 35, 1, 3, 0, 6,
    37, 38, 36, 39, 5, 7, 10, 4,
    41, 42, 40, 43, 9, 11, 14, 8,
    45, 46, 44, 47, 13, 15, 18, 12,
    49, 50, 48, 51, 17, 19, 22, 16,
    53, 54, 52, 55, 21, 23, 26, 20,
    57, 58, 56, 59, 25, 27, 30, 24,
    61, 62, 60, 63, 29, 31, 28,
  ];
  assert.deepEqual(accesses(record), Buffer.concat([
    near(1), near(3), near(4), ...order.map(pair), near(0), pair(66), pair(65),
    Buffer.of(0), pair(64), Buffer.of(0), pair(67), near(2),
  ]));
});

test("NB initialization preserves holes and coefficients, then overwrites the selected factor", () => {
  const seed = 0x5a5a5a5a;
  const nb = new NbSetup(seed, tables);
  const record = nb.initialize();
  assert.deepEqual(nb.initialize(), record);
  const before = seededImage(seed);
  const expected = Buffer.from(before);
  expected.fill(0, 8, 2872);
  for (const [at, size] of [
    [0x303da, 2], [0x303e2, 2], [0x30b6e, 2], [0x30b72, 2], [0x30d36, 2], [0x30d3c, 4], [0x30f02, 6],
  ]) {
    const offset = at - 0x303d0;
    before.copy(expected, offset, offset, offset + size);
  }
  expected.writeUInt16LE(1, 12);
  expected.writeUInt16LE(5, 14);
  tables.copy(expected, 16, 0x1eb52, 0x1eb54);
  expected.writeFloatLE(1.1, 20);
  tables.copy(expected, 24, 0x1eb3c, 0x1eb40);
  tables.copy(expected, 0x970, 0x1eb2c, 0x1eb30);
  tables.copy(expected, 0xb2e, 0x1eb4a, 0x1eb4c);
  expected.fill(0, 0xb58, 0xb98);
  assert.deepEqual(image(record), expected);

  const events = accesses(record);
  const selected = events.indexOf(access(factor, 4, tables.readUInt32LE(0x1eaec)));
  assert.ok(selected >= 0 && selected < events.indexOf(access(factor, 4, defaultFactor)));
  const tail = Buffer.concat([
    access(factor, 4, defaultFactor), Buffer.of(0),
    ...Array.from({ length: 8 }, (_, i) => access(0x91830ef4 + i, 1)),
    Buffer.of(0), access(0x91830f00, 2),
  ]);
  assert.deepEqual(events.subarray(-tail.length), tail);

  // A simultaneous miss on dirty RAM also sets the width index and restores entry five.
  expected.writeUInt16LE(0x11, 8);
  expected.writeUInt16LE(1, 10);
  tables.copy(expected, 20, 0x1eaec, 0x1eaf0);
  expected.writeUInt16LE(0x11, 0xba0 + 560 + 6);
  expected.writeUInt16LE(5, 0xba0 + 560 + 8);
  const dirty = new NbSetup(seed, tables).update(0x11, 5);
  assert.deepEqual(image(dirty), expected);

  // Only initialization defers the final eight square-buffer clears.
  const lastBytes = Array.from({ length: 8 }, (_, i) => access(0x91830d2c + i, 1));
  const reset = [access(0x91830d38, 4), access(0x91830d34, 2)];
  assert.ok(events.includes(Buffer.concat([...reset, ...lastBytes])));
  assert.ok(accesses(dirty).includes(Buffer.concat([...lastBytes, ...reset])));
});

test("NB controls load all five selected entries and store the raw nibble before clipping", () => {
  for (const [cfg, word, width, depth, index] of rows) {
    const record = new NbSetup(0, tables).update(Number(cfg), Number(word));
    const snapshot = image(record), events = accesses(record);
    assert.deepEqual([8, 10, 12, 14].map(at => snapshot.readUInt16LE(at)), [Number(cfg), width, depth, index]);
    for (const [at, base, size, entry] of [
      [16, 0x1eb50, 2, width], [0xb2e, 0x1eb48, 2, width], [0x970, 0x1eb28, 4, width],
      [24, 0x1eb38, 4, depth], [20, 0x1ead8, 4, index],
    ]) {
      const offset = base + entry * size;
      assert.deepEqual(snapshot.subarray(at, at + size), tables.subarray(offset, offset + size));
      assert.ok(events.includes(access(0x11800000 + offset, size, tables.readUIntLE(offset, size))));
    }
    const low = Number(word) % 16;
    const writes = [access(store + state + 6, 2, low)];
    if (low !== index) writes.push(access(store + state + 6, 2, index));
    const value = tables.readUInt32LE(0x1ead8 + 4 * index);
    const tail = Buffer.concat([
      access(level, 2, Number(word)), access(level, 2, Number(word)), ...writes,
      access(0x1181ead8 + 4 * index, 4, value), access(factor, 4, value), Buffer.of(0, 0),
    ]);
    assert.deepEqual(events.subarray(-tail.length), tail);
  }
});

test("NB config-only rebuild resets the factor, a cache hit does nothing and level-only restores it", () => {
  const nb = new NbSetup(0, tables);
  const entry = tables.readUInt32LE(0x1eaec);
  nb.initialize();
  assert.equal(image(nb.update(0, 0x1005)).readUInt32LE(20), entry);
  const rebuilt = nb.update(0x12, 5);
  assert.equal(image(rebuilt).readUInt32LE(20), defaultFactor);
  const reads = [access(config, 2, 0x12), access(state, 2, 0x12), access(state + 6, 2, 5)];
  assert.deepEqual(nb.update(0x12, 5), Buffer.concat([...reads, access(level, 2, 5), Buffer.of(0, 0), image(rebuilt)]));
  const restored = nb.update(0x12, 0x1005);
  assert.equal(image(restored).readUInt32LE(20), entry);
  assert.deepEqual(nb.update(0x12, 0x1005), restored);
  assert.deepEqual(accesses(restored), Buffer.concat([
    ...reads, access(level, 2, 0x1005), access(level, 2, 0x1005), access(store + state + 6, 2, 5),
    access(0x1181eaec, 4, entry), access(factor, 4, entry), Buffer.of(0, 0),
  ]));
  const disabled = nb.update(0, 5);
  assert.deepEqual(image(disabled).subarray(10, 0xba0), image(restored).subarray(10, 0xba0));
  assert.deepEqual(accesses(disabled), Buffer.concat([
    access(config, 2), access(state, 2, 0x12), access(config, 2), access(store + state, 2),
    access(state + 6, 2, 5), access(level, 2, 5), Buffer.of(0, 0),
  ]));
});

test("NB repeated high-bit commands miss even with equal caches", () => {
  const nb = new NbSetup(0, tables, [0x1012, 0x8005]);
  const dirty = nb.update(0x1012, 0x8005);
  assert.deepEqual(accesses(dirty).subarray(0, 42), Buffer.concat([
    access(config, 2, 0x1012), access(state, 2, 0x1012), access(state + 6, 2, 0x8005),
    access(level, 2, 0x8005), access(level, 2, 0x8005), access(store + state + 6, 2, 5),
  ]));
  // These three commands select identical entries but the full configuration changes.
  for (const cfg of [0x12, 0x1012, 0x10de]) {
    const changed = nb.update(cfg, 5);
    assert.ok(accesses(changed).includes(access(0x91830f28, 8)));
    assert.deepEqual([8, 10, 12].map(at => image(changed).readUInt16LE(at)), [cfg, 1, 2]);
  }
  for (const cfg of [0x7fff, 0x8000, 0xffff]) {
    nb.update(cfg, 5);
    const repeat = accesses(nb.update(cfg, 5));
    assert.equal(repeat.includes(access(store + state, 2, cfg)), cfg !== 0x7fff);
    assert.equal(repeat.includes(access(0x91830f28, 8)), cfg !== 0x7fff);
  }
});

const records = Array.from(nbSetupTrials(tables));
const report = Buffer.concat(records);

test("NB setup trials match the complete synthetic Python report for both seeds", () => {
  assert.equal(records.length, 114);
  assert.equal(report.length, 1_374_032);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "f885fd13f53f967a242da553eb44e051b74db4d36b75434f5af25c6a207963e8");
  checkNbSetup(report, tables);
  const padded = new Uint8Array(1 + report.length + tables.length);
  padded.set(report, 1);
  padded.set(tables, 1 + report.length);
  checkNbSetup(padded.subarray(1, 1 + report.length), padded.subarray(1 + report.length));
});

test("checkNbSetup rejects changed widths, tags, reads, table data, idle boundaries, holes and guards", () => {
  const selected = accesses(records[3]).indexOf(access(0x1181eaec, 4, tables.readUInt32LE(0x1eaec)));
  const clear = accesses(records[5]).indexOf(access(0x91830f28, 8));
  assert.ok(selected >= 0 && clear >= 0);
  for (const [i, offset] of [
    [0, 4], [0, -imageSize + 10], [3, selected + 5], [5, clear], [48, 28],
    [54, 3], [54, -imageSize - 37], [55, -1], [113, -imageSize + 0xb50],
  ]) {
    const bad = Buffer.from(records[i]);
    bad[offset < 0 ? bad.length + offset : offset] ^= 0x80;
    assert.throws(() => checkNbSetup(Buffer.concat(records.with(i, bad)), tables), new RegExp(`NB setup record ${i}$`));
  }
});

test("checkNbSetup rejects reordered accesses and trials, truncation and extra bytes", () => {
  const reordered = Buffer.concat([report.subarray(9, 16), report.subarray(0, 9), report.subarray(16)]);
  assert.throws(() => checkNbSetup(reordered, tables), /NB setup record 0$/);
  const swapped = records.with(2, records[3]).with(3, records[2]);
  assert.throws(() => checkNbSetup(Buffer.concat(swapped), tables), /NB setup record 2$/);
  assert.throws(() => checkNbSetup(report.subarray(0, -1), tables), /NB setup record 113$/);
  assert.throws(() => checkNbSetup(Buffer.concat([report, Buffer.of(0)]), tables), /extra NB setup records/);
  const prefix = Buffer.concat(NB_SETUP_TABLE_LAYOUT.map(([addr, size]) => tables.subarray(addr - 0x11800000, addr - 0x11800000 + size)));
  assert.deepEqual(checkNbSetupReport(Buffer.concat([prefix, report])), { records: 114 });
});
