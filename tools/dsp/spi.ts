// DSP 02-05 synthetic SPI1 setup, INT7 traffic and S-meter polls.
import { bits, words } from "./words.ts";

const SPI = 0x01f0e000, RING = 0x11833348, LAST = 0x11835e5c;

function halfwords(...values: number[]): Buffer {
  const data = Buffer.alloc(2 * values.length);
  values.forEach((value, i) => data.writeUInt16LE(value, 2 * i));
  return data;
}

function store(address: number, value: number): Buffer {
  return words(0x80000000 | address, value);
}

function storeHalf(address: number, value: number): Buffer {
  return store(address, value).subarray(0, 6);
}

function setup(seed: number): Buffer[] {
  const mux = 0x01c14134;
  return [
    store(0x01e27a28, 3), store(0x01e27120, 1), words(0x01e27128, 0), words(0x01e27828, 3),
    words(mux, seed), store(mux, (seed & 0xfff0f00f) | 0x10110),
    store(SPI, 1), store(SPI, 0), store(SPI + 4, 3), store(SPI + 0x14, 0xa01),
    store(SPI + 0x50, 0x2ff0f), store(SPI + 0x4c, 1), store(SPI + 0x0c, 0x100),
    store(SPI + 4, 0x1000003), words(0x01800104, 0xc2345619), store(0x01800104, 0xab345619),
    store(SPI + 8, 0x100), storeHalf(LAST + 16, 0), store(LAST + 12, 0),
    store(SPI + 0x38, 0), storeHalf(LAST + 8, 0),
  ];
}

function meter(seed: number, ready: number): Buffer {
  // Fixed AGC product 1 and offset 50.75: only readiness overrides 255 - trunc(101.5).
  const high = seed ? 0xab : 0x34, level = ready ? 154 : 255;
  const word = (high << 8) | level;
  return Buffer.concat([
    Buffer.of(0x21), words(bits(1), bits(101.5)), halfwords(word, level, word, 0x7755, 0),
    words(bits(0.25), bits(3.75)), Buffer.of(0x70, 12, 4, 3, 0, level, 4, 1, 4, 3, 0, high, 4, 1),
  ]);
}

export function* spiTrial(seed: number, full = false): Generator<Buffer> {
  const ring = Array.from({ length: 16 }, (_, i) => 100 + i);
  let index = 14, phase = seed ? 1 : 0, count = 0;
  let last = 0xabcdef, mean = 0, ready = 0;

  function record(events: Buffer[], poll = false): Buffer {
    const size = events.reduce((sum, event) => sum + event.length, 0);
    const parts = [
      Buffer.of(size), ...events, words(last), halfwords(index, phase, count, 0x3344),
      words(bits(mean)), halfwords(ready), words(...ring),
    ];
    if (poll) parts.push(meter(seed, ready));
    return Buffer.concat(parts);
  }

  function interrupt(vector: number, word: number, mode: "scope" | "sample", poll = false): Buffer {
    last = vector >>> 1;
    const events = [store(0x01800044, 1 << 11), words(SPI + 0x64, vector), store(LAST, last)];
    if (last !== 0x12) return record(events);
    events.push(store(SPI + 0x38, 0), words(SPI + 0x40, word));
    if (mode === "scope") {
      last = word;
      ready = 0;
      events.push(store(LAST, last), storeHalf(LAST + 16, ready));
    } else {
      const slot = index;
      ring[slot] = word >>> 2;
      index = (index + 1) % 16;
      events.push(storeHalf(LAST + 4, index), store(RING + 4 * slot, ring[slot]));
      count++;
      if (count === 10001) {
        count = 0;
        phase ^= 2;
        events.push(storeHalf(LAST + 6, phase), storeHalf(LAST + 8, count),
          store(phase & 2 ? 0x01e26090 : 0x01e26094, 1 << 25));
      } else {
        events.push(storeHalf(LAST + 8, count));
      }
      if (phase & 2) {
        // Read eight pairs after the slot update. Turning averaging off holds both mean and ready.
        for (let i = 0; i < 16; i += 2) events.push(words(RING + 4 * i, ring[i], ring[i + 1]));
        mean = ring.reduce((sum, sample) => sum + sample, 0) / 16;
        ready = 1;
        events.push(store(LAST + 12, bits(mean)), storeHalf(LAST + 16, ready));
      }
    }
    return record(events, poll);
  }

  yield record(setup(seed), true);
  for (let vector = 0; vector < 256; vector++) yield interrupt(vector, 0x1000 + vector, "scope");
  yield interrupt(0x10024, 1, "sample");
  for (const [first, end] of [[1, 10001], [10002, 20003]]) {
    if (!full) count = 9984; // Skip 624 whole ring turns, then replace all 16 slots before the boundary.
    for (let n = first + count; n <= end; n++) {
      const poll = n === 10000 || n === 10001 || n === 20002;
      yield interrupt(0x24 | (n & 1), (73 * n + 3) & 0x7fff, "sample", poll);
    }
  }
  yield interrupt(0x24, 0x89abcdef, "scope", true);
  yield interrupt(0x25, 0x80001249, "sample", true);
}

export function checkSpi(bytes: Uint8Array, full = false): { records: number } {
  let offset = 0, records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let step = 0;
    for (const expected of spiTrial(seed, full)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected SPI1 INT7 result at step ${step} (seed ${seed})`);
      }
      offset = end;
      step++;
      records++;
    }
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing INT7 data");
  return { records };
}
