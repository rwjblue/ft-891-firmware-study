import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { biquadEvents } from "../../tools/dsp/biquad.ts";
import { checkTxFmSubtone, syntheticTxFmSubtoneReport } from "../../tools/dsp/tx-fm-subtone.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { framedRecordSha256 } from "./record-hash.ts";

const f = Math.fround, quarter = f(Math.PI / 2);
const report = syntheticTxFmSubtoneReport();
const prefix = report.subarray(0, 240);
const entry = Buffer.concat([words(0x11812058), Buffer.of(0), words(0x1180ba60, 0x11835ba0)]);
const blocks: Buffer[] = [];
for (let at = report.indexOf(entry); at !== -1;) {
  const next = report.indexOf(entry, at + 1);
  blocks.push(report.subarray(at, next === -1 ? report.length : next));
  at = next;
}
const image = (i: number) => blocks[i].subarray(-132);
const output = (i: number) => image(i).subarray(8, 24);
const oscillator = (i: number) => image(i).subarray(64, 76);
const history = (i: number) => image(i).subarray(92, 108);

function event(address: number, width: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(width), words(...data)]);
}

function half(address: number, data: number): Buffer {
  return event(address, 2, data).subarray(0, 7);
}

function countEvent(block: Buffer, needle: Buffer): number {
  let count = 0;
  for (let at = block.indexOf(needle); at !== -1; at = block.indexOf(needle, at + needle.length)) count++;
  return count;
}

function hex(x: number): string {
  return `0x${bits(x).toString(16).padStart(8, "0")}`;
}

test("TX FM: add after the first section, write the sum, then scale it before the second section", () => {
  const rows: unknown = JSON.parse(readFileSync(new URL("./tx-fm-subtone.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(rows) && rows.length === 4);
  for (const [index, address, samples] of [[5, 0x11835ca8, output(5)], [61, 0x11835cb8, image(61).subarray(24, 40)]] as const) {
    const block = blocks[index];
    assert.deepEqual(block.subarray(0, entry.length + 4), Buffer.concat([entry, words(address)]));
    let phase = quarter, offset = block.indexOf(event(0x11816014, 0, 0x11812094, 0x11835b98, address));
    assert.ok(offset > 0);
    // Transposed recurrence with exact dyadics, independent of the shared biquad loop.
    let u = 1 / 64, v = -2 / 64, delay = 3 / 64, pending = -4 / 64;
    for (const [i, x] of [.5, -.25, .125, -.0625].entries()) {
      const first = .5 * x + u;
      [u, v] = [v + .25 * x + .5 * first, -.125 * x - .25 * first];
      phase = f(phase + quarter);
      if (phase > 4 * quarter) phase = f(phase - 4 * quarter);
      // Near the axes the small residuals disappear on addition to these four samples.
      const tone = [-1, 0, 1, 0][i] * f(.005);
      const sum = f(first + tone), attenuated = f(f(.9) * sum);
      assert.deepEqual(rows[i], [phase, first, sum, attenuated, delay].map(hex));
      if (i === 0) assert.notEqual(attenuated, f(f(f(.9) * first) + tone));
      if (i === 3) assert.notEqual(attenuated, f(.9 * sum));
      const at = address + 4 * i;
      const stores = Buffer.concat([event(at, 4, bits(first)),
        event(at | 0x80000000, 4, bits(sum)), event(at | 0x80000000, 4, bits(attenuated))]);
      for (const expected of [event(0x118148b0, 0, 0x118160cc, 0x11835b60, 0x11833414, bits(quarter)),
        event(0x91833414, 4, bits(phase)), stores]) {
        const pos = block.indexOf(expected, offset);
        assert.ok(pos >= offset);
        offset = pos + expected.length;
      }
      assert.equal(samples.readFloatLE(4 * i), delay);
      [delay, pending] = [f(attenuated + pending), 0];
    }
    const second = block.indexOf(event(0x11811aa8, 0, 0x118120c0, 0x11835b98, address,
      0x118331e8, 0x118331f8, 0x11833210, address, 4), offset);
    assert.ok(second >= offset);
    // The second history word is only stored after the section returns to its caller.
    const resume = Buffer.concat([event(0x118120c0, 0, 0x11835b98), event(0x91833214, 4, 0)]);
    assert.ok(block.indexOf(resume, second) > second);
    assert.deepEqual(history(index), words(...[u, v, delay, pending].map(bits)));
    if (index === 5) assert.equal(output(6).readFloatLE(0), delay);
  }
  assert.equal(output(7).readFloatLE(0), history(6).readFloatLE(8));
});

test("TX FM: changing selector rebuilds the step and resets phase; zero freezes both, not the filters", () => {
  const scale = f(f(2 * Math.PI) * f(1 / 12000));
  assert.notEqual(scale, f(2 * Math.PI / 12000));
  for (let selector = 1; selector <= 50; selector++) {
    const value = 7 * selector + .125, step = f(value * scale);
    const block = blocks[8 + selector];
    const read = event(0x1181e894 + 4 * (selector - 1), 4, bits(value));
    const setup = Buffer.concat([half(0x118320ba, selector), half(0x11833412, selector - 1),
      half(0x118320ba, selector), half(0x91833412, selector), read,
      event(0x91833414, 4, 0), event(0x91833418, 4, bits(step))]);
    assert.ok(block.includes(setup));
    assert.deepEqual(oscillator(8 + selector), words((selector << 16) | 1, bits(4 * step), bits(step)));
  }
  const step = f(21.125 * scale);
  let phase = 0;
  assert.deepEqual(output(0), Buffer.alloc(16));
  for (let i = 1; i <= 8; i++) {
    phase = f(phase + step);
    if (i % 4 === 0) assert.deepEqual(oscillator(i / 4), words(0x30001, bits(phase), bits(step)));
  }
  assert.ok(output(1).readFloatLE(4) > 0);
  assert.notDeepEqual(output(1), output(0));
  assert.equal(output(2).readUInt32LE(0), history(1).readUInt32LE(8));
  assert.notEqual(oscillator(2).readUInt32LE(4), oscillator(1).readUInt32LE(4));
  for (const i of [3, 4]) assert.deepEqual(oscillator(i), words(0, bits(phase), bits(step)));
  const tail = history(2).readUInt32LE(8);
  assert.notEqual(tail, 0);
  assert.deepEqual(output(3), words(tail, 0, 0, 0));
  assert.deepEqual(output(4), Buffer.alloc(16));
});

test("TX FM: a cache hit obeys the saved gate, and both stages follow the supplied A4", () => {
  const call = event(0x118148b0, 0, 0x118160cc);
  for (const [index, selector, gate] of [[5, 3, 1], [59, 3, 0], [60, 0, 1]]) {
    const command = half(0x118320ba, selector);
    assert.ok(blocks[index].includes(Buffer.concat([command, half(0x11833412, selector), half(0x11833410, gate)])));
    assert.equal(countEvent(blocks[index], command), 1);
    assert.equal(countEvent(blocks[index], event(0x11833418, 4)), 4 * gate);
  }
  assert.ok(!blocks[59].includes(call)); // selector 3 with gate clear
  assert.deepEqual(output(59), words(...[3 / 64, 13 / 64, 13 / 128, -5 / 64].map(bits)));
  assert.notDeepEqual(output(5), output(59));
  assert.ok(blocks[60].includes(call)); // selector 0 with gate set
  assert.deepEqual(output(60), output(5));
  assert.deepEqual(image(61).subarray(24, 40), output(5));
  assert.deepEqual(history(61), history(5));
  assert.notDeepEqual(output(61), output(5));
  for (const i of [5, 61]) {
    const address = i === 5 ? 0x11835ca8 : 0x11835cb8;
    const section = (link: number, b: number, hp: number) =>
      event(0x11811aa8, 0, link, 0x11835b98, address, b, b + 16, hp, address, 4);
    const first = blocks[i].indexOf(section(0x1181208e, 0x118331c8, 0x11833208));
    const mix = blocks[i].indexOf(event(0x11816014, 0, 0x11812094, 0x11835b98, address));
    const second = blocks[i].indexOf(section(0x118120c0, 0x118331e8, 0x11833210));
    assert.ok(first > 0 && mix > first && second > mix);
  }
});

test("biquadEvents rejects a partial block before recording a call", () => {
  const call = { link: 0x1181208e, sp: 0x11835b98, src: 16, bp: 32, ap: 48, hp: 56, dst: 16 };
  const events: Buffer[] = [];
  for (const n of [3, 5, 31, 33]) {
    assert.throws(() => biquadEvents(events, call, Array(n).fill(0), [1, 0, 0], [0, 0], [0, 0]), /biquad samples/);
  }
  assert.equal(events.length, 0);
});

test("checkTxFmSubtone validates all tables, ordered accesses, saved state, guards and framing", () => {
  assert.equal(report.length, 136565);
  assert.equal(blocks.length, 62);
  // Captured from the former Python predictor with the same synthetic coefficients and ramp.
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "fda5f23662442b47d360ba0471a21302136e00f5d7005f1d9696211522c9eccc");
  assert.equal(framedRecordSha256([prefix, ...blocks]),
    "5bbbc29bb34f81068a242e1a3a4bc3dbfc4ded3299d8a025de700f880e971032");
  assert.deepEqual(checkTxFmSubtone(report), { syntheticBlocks: 62, stockBlocks: 0 });
  for (const at of [0, 12, 20, 32, 40, 239]) {
    const bad = Uint8Array.from(report);
    bad[at] ^= 1;
    assert.throws(() => checkTxFmSubtone(bad), /subtone tables/);
  }
  for (const [i, address, width, delta] of [
    [0, 0x11811aa8, 0, 29], [1, 0x118320ba, 2, 5], [1, 0x91833412, 2, 5],
    [2, 0x11833410, 2, 5], [3, 0x91833410, 2, 5], [5, 0x118148b0, 0, 17],
    [5, 0x91833414, 4, 5], [5, 0x11815dc0, 0, 13], [5, 0x9183320c, 4, 5],
    [5, 0x91833214, 4, 5], [58, 0x1181e958, 4, 0], [61, 0x91835cb8, 4, 5],
  ]) {
    const at = blocks[i].indexOf(event(address, width));
    assert.ok(at >= 0);
    const bad = Buffer.from(report);
    bad[blocks[i].byteOffset - report.byteOffset + at + delta] ^= 1;
    assert.throws(() => checkTxFmSubtone(bad), new RegExp(`subtone block ${i} mismatch`));
  }
  const swapped = Buffer.concat([prefix, blocks[1], blocks[0], ...blocks.slice(2)]);
  assert.throws(() => checkTxFmSubtone(swapped), /subtone block 0 mismatch/);
  const changed = Buffer.from(report);
  changed[changed.length - 1] ^= 1;
  assert.throws(() => checkTxFmSubtone(changed), /subtone block 61 mismatch/);
  assert.throws(() => checkTxFmSubtone(report.subarray(0, -1)), /subtone block 61 mismatch/);
  assert.throws(() => checkTxFmSubtone(Buffer.concat([report, Buffer.of(0)])), /after final TX FM subtone/);
});

function flipReportByte(offset: number): Buffer {
  const bad = Buffer.from(report);
  bad[offset < 0 ? bad.length + offset : offset] ^= 1;
  return bad;
}

function eventPayload(needle: Buffer): number {
  const at = report.indexOf(needle, prefix.length);
  assert.ok(at >= prefix.length);
  return at + 5;
}

test("checkTxFmSubtone rejects all 21 historical Python payloads byte for byte", () => {
  // Lengths and SHA-256s captured from the former Python tests in unittest order.
  type Damaged = [name: string, bytes: Buffer, length: number, digest: string, error: RegExp];
  const changedEvents = [
    ["entry A4", prefix.length + 13, 0, "f7bd81ab1c45b0582d61088cbb0c6d3e706840a52ee35ca92e2b002c6ef1d22f"],
    ["selector cache store", eventPayload(half(0x91833412, 3)), 1, "e9905939ff6975e2ec0da63efc2872fc3dc1275597b6cc09d3e2dd8c83cdd7e1"],
    ["phase reset", eventPayload(event(0x91833414, 4, 0)), 1, "f6f4d611e1f2c5cc767646918b1537ce5aba0b106dfeafe74ce5d1a865d686b2"],
    ["mixer sum store", eventPayload(event(0x91835ca8, 4, 0x3e8570a4)), 5, "7e43405da753bcaa37f625d4d8daed4282cf8019859b5659356f2dda6f6f4993"],
    ["mixer scaled store", eventPayload(event(0x91835ca8, 4, 0x3e703127)), 5, "eb2b36a9ce4d9917d9d787942bcbc0c595586dc77eb7fea4d13b03957e640123"],
    ["sample guard", -132, 61, "ae4eb58b0a020d351c886d7090651f20821c2e23256f2b7fda5020e2791be330"],
    ["copy output", -108, 61, "083e1de03f9f8a5d847dca2ac2080cf6d1e26a0ae2936ad53fa59cfbdcdb0290"],
    ["command window", -82, 61, "979ce99afc69e01e4c97c72900aa627fb0b59085a4fb5daea41c3bf6ce8cf34e"],
    ["oscillator phase", -64, 61, "b26ff48ed705e2d41abea693176e83ca8f27dda61cc26882c4569d4e0d9045a2"],
    ["history", -40, 61, "b7245ed89f0f583f6ce035978be052e4ee3f896be8f59c6d1ae9c1661dccfac2"],
    ["stack guard", -1, 61, "63e02476182b792ac975ee5ec9acacd4c55e7fe423b0972c05eb2e47856d54cb"],
  ] as const;
  const cases: Damaged[] = changedEvents.map(([name, at, block, digest]) =>
    [name, flipReportByte(at), 136565, digest, new RegExp(`subtone block ${block} mismatch`)]);
  cases.push(
    ["swap blocks 1 and 2", Buffer.concat([prefix, blocks[0], blocks[2], blocks[1], ...blocks.slice(3)]), 136565,
      "136200286b00159d769d1cd8908f036ecea77be604fc094cd674ca15c09c63bf", /subtone block 1 mismatch/],
    ["truncated", report.subarray(0, -1), 136564,
      "02c65de09d894145bdd5b47a48fec336a7b6b8ab72c6a0ebebfb212a0973528a", /subtone block 61 mismatch/],
    ["trailing byte", Buffer.concat([report, Buffer.of(0)]), 136566,
      "c24b9c42623af3124daa604dd023ba3c39cba2e7abc6826dca5413f3a02207b8", /after final TX FM subtone/],
  );
  for (const [at, digest] of [
    [0, "279be660f74c1a5d782b6786e56f3b6171e8dbb82ab80079cb656c5e89ddee33"],
    [12, "e0311e2282bf664eba5d88c9fa441af5a4ec8b675eb0c04845fede2098399e5e"],
    [20, "3945401e7ee3464886d28295089f42324efc1a4ef7860f6bfb16dd9d2251eb2e"],
    [32, "271a3857fb3a4c97116914186c262942e241df2bf3d2c18c8740a8f0423d3baf"],
    [40, "d98049667cdc10b21c557806bb7e581facef4147b65a51c03bb70c91a4022453"],
    [236, "dabd28c6c7af8e57ff10f0a92fc6b1a5433693f32eb2df0983ce03f5e722f4c8"],
  ] as const) {
    const alternate = syntheticTxFmSubtoneReport(at);
    cases.push([`regenerated with altered prefix byte ${at}`, alternate, 136565, digest, /subtone tables/]);
    // Keep the original prefix but use a trace regenerated with a different selector 50.
    if (at === 236) cases.push(["selector 50 trace disagrees with valid prefix",
      Buffer.concat([prefix, alternate.subarray(prefix.length)]), 136565,
      "51da8c410828f48db7bf1582bbb4e981d50e4174abbfa6d00c0add9d8f2e2aa4", /subtone block 58 mismatch/]);
  }
  assert.equal(cases.length, 21);
  assert.equal(new Set(cases.map(([, , , digest]) => digest)).size, 21);
  for (const [name, bytes, length, digest, error] of cases) {
    assert.equal(bytes.length, length, name);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, name);
    assert.throws(() => checkTxFmSubtone(bytes), error, name);
  }
  assert.equal(framedRecordSha256(cases.map(([, bytes]) => bytes)),
    "d52c387588a77eccf5ec61429c666769b104285a42cde0ec6927b7d6cfbb9551");
});
