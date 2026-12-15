// DSP 02-05 synthetic INT5 DMA output, frame handoff and periodic DVS replies.
import { bits, value, words } from "./words.ts";

const STORE = 0x80000000, SYNC = 0x11825c88, OUTPUT = 0x11826020;
const INDEX = SYNC + 16, BANK = SYNC + 18, READY = SYNC + 20;
const TX = [0x11825ca0, 0x11825da0];
const RX_BASE = [0x118264a0, 0x11826aa0], TX_BASE = [0x11827ca0, 0x118282a0];
const SCALE = (1 << 23) - 1, GAIN = value(0x404a62c2);

function access(events: Buffer[], address: number, data: number, width: 1 | 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(data).subarray(0, width));
}

export function secondSlot(events: Buffer[], base: number, samples: number[], gain: number): void {
  access(events, 0x11835d54, base);
  access(events, 0x11835d74, bits(gain));
  // Each doubleword load leads its two stores by nine pairs, odd frame first.
  for (let pair = 0; pair < 25; pair++) {
    if (pair < 16) {
      const i = 2 * pair;
      events.push(words(OUTPUT + 8 * pair), Buffer.of(8), words(bits(samples[i]), bits(samples[i + 1])));
    }
    if (pair >= 9) {
      const even = 2 * (pair - 9);
      for (const i of [even + 1, even]) {
        const scaled = Math.fround(Math.fround(gain * samples[i]) * SCALE);
        access(events, STORE | (base + 8 * i + 4), Math.trunc(scaled));
      }
    }
  }
}

export function firstSlot(
  events: Buffer[], base: number, stage: number, samples: number[], scope: number, key: number, scopeSample: number,
): void {
  const temp = 0x11835d20 - 128 + 4;
  access(events, STORE | temp, 0, 2);
  access(events, 0x118329d2, scope, 2);
  if (scope) {
    access(events, 0x11832a26, scopeSample, 2);
    access(events, STORE | temp, scopeSample, 2);
    access(events, SYNC, key, 2);
  }
  access(events, 0x11835d54, base);
  if (scope && key) {
    access(events, temp, scopeSample, 2);
    for (let group = 0; group < 32; group += 4) {
      for (const i of [0, 2, 1, 3]) access(events, STORE | (base + 8 * (group + i)), scopeSample << 8);
    }
    return;
  }
  access(events, 0x11835d6c, stage);
  function store(i: number): void {
    access(events, STORE | (base + 8 * i), Math.trunc(Math.fround(samples[i] * SCALE)));
  }
  // Staged pairs arrive as eight byte reads. The first even store precedes frame 3.
  for (let pair = 0; pair < 23; pair++) {
    if (pair < 16) {
      const data = words(bits(samples[2 * pair]), bits(samples[2 * pair + 1]));
      for (const [j, byte] of data.entries()) access(events, stage + 8 * pair + j, byte, 1);
    }
    if (pair === 7) store(0);
    if (pair >= 6 && pair < 22) store(2 * (pair - 6) + 1);
    if (pair >= 8) store(2 * (pair - 7));
  }
}

function handoff(events: Buffer[], index: number, bank: number): [number, number] {
  access(events, INDEX, index, 2);
  if (index < 11) {
    access(events, STORE | INDEX, index + 1, 2);
    return [index + 1, bank];
  }
  access(events, BANK, bank, 2);
  bank ^= 1;
  access(events, STORE | INDEX, 0, 2);
  access(events, STORE | BANK, bank, 2);
  access(events, STORE | 0x11835d64, RX_BASE[bank]);
  access(events, STORE | 0x11835d70, TX_BASE[bank]);
  access(events, STORE | 0x11835d60, RX_BASE[1 - bank]);
  access(events, STORE | 0x11835d5c, RX_BASE[1 - bank]);
  access(events, STORE | 0x11835d68, TX_BASE[1 - bank]);
  access(events, STORE | 0x11835d6c, TX_BASE[1 - bank]);
  access(events, STORE | READY, 1, 2);
  return [0, bank];
}

export function notify(
  events: Buffer[], source: number, counter: number, pending: number, request: number, count: number,
): number {
  access(events, source, request, 2);
  if (!request) return count;
  access(events, counter, count, 2);
  count = (count + 1) & 0xffff;
  access(events, STORE | counter, count, 2);
  access(events, counter, count, 2);
  if (count > 100) {
    count = 0;
    access(events, STORE | counter, count, 2);
    access(events, source, request, 2);
    access(events, STORE | pending, request, 2);
  }
  return count;
}

function snapshot(leftSource: number, rightSource: number, left: number, right: number, repeat: boolean): Buffer {
  const reply = repeat ? [0xc7, 0x21, 0xc7, 0x42] : [];
  const ports = reply.flatMap(byte => [4, 3, 0, byte, 4, 1]);
  const state = Buffer.alloc(21);
  state.writeUInt16LE(leftSource, 2);
  state.writeUInt16LE(left, 4);
  state.writeUInt16LE(right, 8);
  state.writeUInt16LE(rightSource, 12);
  state[20] = ports.length;
  return Buffer.concat([state, Buffer.from(ports)]);
}

// One run: four task snapshots interleaved with 102 shared-state blocks and two wrap controls.
export function* outputs(dropTx: boolean): Generator<Buffer> {
  let index = 0, bank = 1, left = 0, right = 0;
  let leftSource = 0x12, rightSource = 0x13;
  yield snapshot(leftSource, rightSource, left, right, true);
  for (let block = 0; block < 104; block++) {
    const events: Buffer[] = [];
    const base = TX[block % 2], stage = TX_BASE[1 - bank] + 128 * index;
    const audio = Array.from({ length: 32 }, (_, i) => Math.fround((i - 15 + block % 3) / 19));
    const staged = Array.from({ length: 32 }, (_, i) => Math.fround((16 - i - block % 5) / 21));
    secondSlot(events, base, audio, [GAIN, 1, 0][block % 3]);
    firstSlot(events, base, stage, staged, block & 4 ? 0x8000 : 0, (block >> 1) & 1, block & 1 ? -0x7edd : 0x1234);
    [index, bank] = handoff(events, index, bank);
    if (block >= 102) {
      left = right = 0xffff;
      [leftSource, rightSource] = block === 102 ? [1, 0] : [0, 1];
    }
    left = notify(events, 0x11832210, 0x11832212, 0x11832214, leftSource, left);
    right = notify(events, 0x1183221a, 0x11832216, 0x11832218, rightSource, right);
    yield Buffer.concat(events);
    if (block >= 99 && block <= 101) {
      // A task call with TX low clears both requests before the next block.
      if (block === 100 && dropTx) leftSource = rightSource = 0;
      yield snapshot(leftSource, rightSource, left, right, block === 100 && !dropTx);
    }
  }
}

export function checkAudioOut(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const dropTx of [false, true]) {
      let record = 0;
      for (const expected of outputs(dropTx)) {
        const end = offset + expected.length;
        if (!expected.equals(bytes.subarray(offset, end))) {
          throw new Error(`unexpected INT5 output record ${record} (seed=0x${seed.toString(16)}, drop_tx=${dropTx})`);
        }
        offset = end;
        record++;
      }
      records += record;
    }
  }
  if (offset !== bytes.length) throw new Error("extra INT5 output records");
  return { records };
}
