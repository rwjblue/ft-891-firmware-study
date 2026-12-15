// DSP 02-05 synthetic EDMA channel requests, audio descriptors and INT5 prefix.
import { words } from "./words.ts";

const STORE = 0x80000000, MAX = 0xffffffff;
const CC = 0x01c00000, PARAM = CC + 0x4000, PORT = 0x01d02000;
const TX = [0x11825ca0, 0x11825da0], RX = [0x118260a0, 0x118262a0];
const COUNT = 0x11835d7c, FLAGS = 0x11835e58;

export function dmaSetup(seed: number, access = seed): Buffer {
  const registers = new Map([[CC + 0x348, access]]);
  const events: number[] = [];
  function update(address: number, clear = 0, bits = 0): void {
    const old = registers.get(address) ?? seed;
    const value = (old & ~clear) | bits;
    events.push(address, old, STORE | address, value);
    registers.set(address, value);
  }

  for (const channel of [0, 1]) {
    // Keep both queue accesses and the request writes that the descriptor replaces.
    update(CC + 0x348, 0, 1 << channel);
    update(CC + 0x240, 7 << (4 * channel));
    update(CC + 0x240);
    update(CC + 0x2260, 0, 1 << channel);
    update(PARAM + 32 * channel, 63 << 12);
    update(PARAM + 32 * channel, 0, channel << 12);

    const first = 40 + 2 * channel;
    const receive = channel === 0;
    for (const [slot, buffer, link] of [[channel, 0, first], [first, 0, first + 1], [first + 1, 1, first]]) {
      // Only linked receive descriptors request completion. Both directions use TCC 0.
      const completion = receive && slot !== channel ? 1 << 20 : 0;
      const descriptor = [
        (2 << 8) | (1 << channel) | completion, receive ? PORT : TX[buffer],
        (64 << 16) | 4, receive ? RX[buffer] : PORT,
        receive ? 4 << 16 : 4, link * 32, 0, 1,
      ];
      descriptor.forEach((word, i) => events.push(STORE | (PARAM + 32 * slot + 4 * i), word));
    }
  }
  return words(...events);
}

function prefix(pending: number, src: number, dst: number, count: number, flags: number): Buffer {
  const events = [STORE | 0x01e26018, 1 << 16, CC + 0x2268, pending];
  if (pending & 1) {
    events.push(STORE | (CC + 0x2270), 1, PARAM + 36, src, COUNT, count,
      STORE | 0x11835d54, src < TX[1] ? TX[1] : TX[0], FLAGS, flags);
    count = (count + 1) >>> 0;
    if (count > 100) {
      flags ^= 4;
      events.push(STORE | FLAGS, flags, STORE | COUNT, 0,
        STORE | (flags & 4 ? 0x01e26090 : 0x01e26094), 1 << 26);
    } else {
      events.push(STORE | COUNT, count);
    }
    events.push(PARAM + 12, dst, STORE | 0x11835d58, dst < RX[1] ? RX[1] : RX[0]);
  }
  const data = words(...events);
  return Buffer.concat([Buffer.of(data.length), data]);
}

function probes([low, high]: number[]): number[] {
  return [0, low, high - 1, high, high + 1, MAX];
}

export function* dmaTrial(seed: number): Generator<Buffer> {
  yield dmaSetup(seed);
  yield prefix(1, TX[0], RX[0], 0, seed);
  for (const pending of [0, MAX - 1]) yield prefix(pending, 0, 0, 100, seed);
  for (const pending of [1, MAX]) {
    for (const src of probes(TX)) {
      for (const dst of probes(RX)) {
        for (const count of [0, 99, 100, MAX - 1, MAX]) yield prefix(pending, src, dst, count, seed);
      }
    }
  }
}

export function checkDma(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const seed of [0, 0xa5a5a5a5]) {
    let step = 0;
    for (const expected of dmaTrial(seed)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected EDMA/INT5 result at step ${step} (seed ${seed})`);
      }
      offset = end;
      step++;
    }
    records += step;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing EDMA/INT5 data");
  return { records };
}
