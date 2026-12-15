import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkRxDemodSetup, setupEvents, setupWindows } from "../../tools/dsp/rx-demod.ts";

const seeds = [0, 0x5a5a5a5a];
const groups = seeds.map(seed => [...setupWindows(seed)]);
const records = groups.flatMap(group => [...group, ...group].map(([, data]) => data));
const report = Buffer.concat(records);
const windows = new Map(groups[0]);
const IMAGE = 508, SP = 0x11835cd8, STACK = 0x11835d20, RETURN = 0x11800000;
const SOURCE = 0x11826aa0, WORK = 0x118270a0;
const selectors = [0, 1, 2, 0x100, 0x8000, 0xffff];
const inputs = [0, 1, 2, 0x100, 0x8000, 0x10000, 0x80000000, 0xffffffff];

test("setupWindows matches the Python record boundaries and complete two-seed, two-slot report", () => {
  for (const group of groups) {
    assert.equal(group.length, 26);
    assert.equal(new Map(group).size, 26);
  }
  // tools/dsp_rx_demod_model.py at 8dabb6ed: LE32 length before each record, then raw checker input.
  assert.equal(records.length, 104);
  const framed = createHash("sha256");
  for (const record of records) {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(record.length);
    framed.update(size).update(record);
  }
  assert.equal(framed.digest("hex"), "629c3d846c05b09d937345b5db0840cb138b20ea4b80a734a54681498500a908");
  assert.equal(report.length, 144620);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "3ace46f059a9011c8620cb5eb4871ae69541301b1c80df260e0a8c6a15d80eda");
  const padded = new Uint8Array(report.length + 2);
  padded.set(report, 1);
  assert.deepEqual(checkRxDemodSetup(padded.subarray(1, -1)), { records: 104 });
});

test("only the active history and fields change between poisoned images, including isolated calls", () => {
  for (const [i, seed] of seeds.entries()) {
    // Absolute start addresses of the six guarded spans in report order.
    const before = Buffer.concat([
      [0x118325f8, 288], [0x11833160, 112], [0x118333b0, 40],
      [0x11835e18, 36], [0x11835e68, 16], [0x11835ed8, 16],
    ].map(([base, length]) => Buffer.from(Array.from({ length }, (_, j) => ((base + j) ^ seed) | 0x80))));
    assert.equal(before.length, IMAGE);
    assert.ok(!before.includes(0));
    const cases = new Map(groups[i]);
    function check(label: string, after: Buffer, mode?: number) {
      const record = cases.get(label)!;
      assert.deepEqual(record.subarray(0, IMAGE), before, label);
      const end = record.length - (mode === undefined ? 0 : 4);
      assert.deepEqual(record.subarray(end - IMAGE, end), after, label);
      if (mode !== undefined) assert.deepEqual(record.subarray(end), Buffer.of(mode, 0, 1, 0x80));
    }
    const am = Buffer.from(before).fill(0, 408, 432).fill(0, 482, 484);
    check("mode=5 narrow=0x0", am, 5);
    check("isolated init=0x11815600 A4=0x11826aa0", am);
    for (const narrow of selectors) {
      const fm = Buffer.from(before).fill(0, 8, 216).fill(0, 448, 450).fill(0, 452, 468);
      fm.writeUInt32LE(0x3f800000, 452);
      fm.writeUInt32LE(narrow === 0 ? 0x4019999a : 0x4099999a, 460);
      check(`mode=6 narrow=0x${narrow.toString(16)}`, fm, 6);
      if (narrow === 0x100) check("isolated init=0x118101a0 A4=0x11826aa0", fm);
    }
    const ssb = Buffer.from(before).fill(0, 296, 356);
    for (const mode of [0, 1, 2, 3, 4, 7, 8, 9, 10]) check(`mode=${mode} narrow=0x0`, ssb, mode);
    for (const arg of inputs) check(`isolated init=0x11815760 A4=0x${arg.toString(16)}`, ssb);
  }
});

// Independent wire encoders for the expected access and register snapshots.
function access(address: number, width: number, value = 0): Buffer {
  const event = Buffer.alloc(5 + width);
  event.writeUInt32LE(address);
  event[4] = width;
  event.writeUIntLE(value, 5, Math.min(width, 4));
  return event;
}

function store(address: number, width: number, value = 0): Buffer {
  return access(0x80000000 + address, width, value);
}

function stop(pc: number, link: number, sp: number, ...args: number[]): Buffer {
  const event = Buffer.alloc(13 + args.length * 4);
  event.writeUInt32LE(pc);
  [link, sp, ...args].forEach((word, i) => event.writeUInt32LE(word, 5 + 4 * i));
  return event;
}

function checkLinked(label: string, ...events: Buffer[]) {
  const trace = windows.get(label)!.subarray(IMAGE, -IMAGE - 4);
  const expected = Buffer.concat(events);
  assert.deepEqual(trace.subarray(-expected.length), expected, label);
}

function checkIsolated(label: string, ...events: Buffer[]) {
  assert.deepEqual(windows.get(label)!.subarray(IMAGE, -IMAGE), Buffer.concat(events), label);
}

test("AM resumes with three stores pending, but drains them before sample entry or isolated return", () => {
  const first = store(0x118333c8, 8);
  const tail = [store(0x118333b8, 8), store(0x11835e6e, 2), store(0x118333c0, 8)];
  const resume = stop(0x118135f0, 0x118135f0, SP);
  checkLinked("mode=5 narrow=0x0", stop(0x11815600, 0x118135f0, SP, SOURCE, WORK),
    first, resume, ...tail, stop(0x1181562c, 0x118135f8, SP, SOURCE, WORK));
  checkIsolated("isolated init=0x11815600 A4=0x11826aa0", stop(0x11815600, RETURN, STACK, SOURCE),
    first, ...tail, stop(RETURN, RETURN, STACK));
  assert.deepEqual(setupEvents(5, 0, 0x118135f0, SP, { isolated: true }), Buffer.concat([first, ...tail, resume]));
});

test("FM reads the full selector between interleaved history clears and the final eight stores", () => {
  const clears = (...offsets: number[]) => offsets.map(offset => store(0x11832600 + offset, 8));
  for (const narrow of selectors) {
    const setup = [
      store(0x11835e28, 4), store(0x11835e30, 4), ...clears(0), store(0x11835e20, 2), ...clears(8),
      store(0x11835e24, 4, 0x3f800000), ...clears(80, 16, 88, 24, 96, 32, 104, 40, 112, 48, 120, 56, 128, 64, 136, 72),
      access(0x11832092, 2, narrow), store(0x11835e2c, 4, narrow ? 0x4099999a : 0x4019999a),
      ...clears(144, 152, 160, 184, 168, 192, 176, 200),
    ];
    checkLinked(`mode=6 narrow=0x${narrow.toString(16)}`, stop(0x118101a0, 0x118135ac, SP, SOURCE, WORK),
      ...setup, stop(0x118135ac, 0x118135ac, SP), stop(0x11810270, 0x118135b4, SP, SOURCE, WORK));
    if (narrow === 0x100) checkIsolated("isolated init=0x118101a0 A4=0x11826aa0",
      stop(0x118101a0, RETURN, STACK, SOURCE), ...setup, stop(RETURN, RETURN, STACK));
  }
});

test("SSB caller polarities and full-width isolated A4 inputs all clear exactly 60 bytes", () => {
  const clears = [0, 8, 16, 24, 32, 40, 48].map(offset => store(0x11833168 + offset, 8));
  clears.push(store(0x118331a0, 4));
  for (const [modes, arg, link] of [
    [[0, 3, 4], 1, 0x11813636], [[1, 8, 9], 0, 0x1181352e], [[2], 0, 0x11813676],
    [[7], 1, 0x1181356e], [[10], 0, 0x118134ee],
  ] as const) {
    for (const mode of modes) checkLinked(`mode=${mode} narrow=0x0`,
      stop(0x11815760, link, SP, arg, WORK), ...clears, stop(link, link, SP));
  }
  for (const arg of inputs) checkIsolated(`isolated init=0x11815760 A4=0x${arg.toString(16)}`,
    stop(0x11815760, RETURN, STACK, arg), ...clears, stop(RETURN, RETURN, STACK));
});

test("checkRxDemodSetup rejects changed accesses, links, ordering, arguments and slot traffic", () => {
  function reject(from: Buffer, to: Buffer, expected: RegExp) {
    const at = report.indexOf(from);
    assert.ok(at >= 0);
    const changed = Buffer.concat([report.subarray(0, at), to, report.subarray(at + from.length)]);
    assert.throws(() => checkRxDemodSetup(changed), expected);
  }
  const fm = /mode=6 narrow=0x0/, ssb = /mode=0 narrow=0x0/, am = /mode=5 narrow=0x0/;
  const q = store(0x11835e28, 4), dc = store(0x11835e30, 4), index = store(0x11835e20, 2);
  reject(Buffer.concat([q, dc]), Buffer.concat([dc, q]), fm);
  reject(index, store(0x11835e20, 4), fm);
  reject(access(0x11832092, 2, 0x100), access(0x11832092, 1), /mode=6 narrow=0x100/);
  reject(store(0x11835e2c, 4, 0x4099999a), store(0x11835e2c, 4, 0x4019999a), /mode=6 narrow=0x1$/);
  reject(store(0x118326c8, 8), Buffer.alloc(0), fm);
  for (const extra of [access(0x118320b0, 1, 0x32), access(0x118320b1, 1), store(0x118320af, 2)]) {
    reject(index, Buffer.concat([index, extra]), fm);
  }
  const last = store(0x118331a0, 4), resume = stop(0x118135f0, 0x118135f0, SP);
  reject(last, store(0x118331a0, 8), ssb);
  reject(last, Buffer.concat([last, store(0x11835edc, 2)]), ssb);
  reject(stop(0x11815760, RETURN, STACK, 0x10000), stop(0x11815760, RETURN, STACK, 0), /A4=0x10000/);
  reject(resume, stop(0x118135f0, 0x118135f8, SP), am);
  reject(resume, Buffer.concat([resume, store(0x11835eca, 2)]), am);
});

test("checkRxDemodSetup rejects RAM-only corruption in guards, inactive modes and phase", () => {
  for (const [mode, offset] of [[6, 216], [6, 450], [0, 356], [0, 496], [5, 432], [5, 8]]) {
    const changed = Buffer.from(records[mode]);
    const at = changed.length - 4 - IMAGE + offset;
    assert.notEqual(changed[at], 0);
    changed[at] = 0;
    assert.throws(() => checkRxDemodSetup(Buffer.concat(records.with(mode, changed))), new RegExp(`mode=${mode} `));
  }
  const before = Buffer.from(report);
  before[0] = 0;
  assert.throws(() => checkRxDemodSetup(before), /seed=0x0 slot 0x52=0x32 mode=0 /);
});

test("checkRxDemodSetup rejects swapped windows, a missing slot run, truncation and trailing data", () => {
  const swapped = records.with(32, records[33]).with(33, records[32]);
  const second = /seed=0x0 slot 0x52=0xab57/;
  assert.throws(() => checkRxDemodSetup(Buffer.concat(swapped)), second);
  assert.throws(() => checkRxDemodSetup(Buffer.concat(records.slice(26))), second);
  const last = /seed=0x5a5a5a5a slot 0x52=0xab57 isolated init=0x11815760 A4=0xffffffff/;
  const changed = Buffer.from(report);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => checkRxDemodSetup(changed), last);
  assert.throws(() => checkRxDemodSetup(report.subarray(0, -1)), last);
  assert.throws(() => checkRxDemodSetup(Buffer.concat([report, Buffer.of(0)])), /extra RX demod setup data/);
});
