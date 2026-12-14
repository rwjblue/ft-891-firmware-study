// DSP 02-05 synthetic CS4270 control port: 32-bit reads and high-tagged stores.
import { words } from "./words.ts";

const STORE = 0x80000000;
const PINMUX = 0x01c14120;
const DIR01 = 0x01e26010, SET = 0x01e26018, CLEAR = 0x01e2601c, DIR67 = 0x01e26088;
const CLOCK = 1 << 5, DATA = 1 << 6, SELECT = 1 << 7, RESET = 1 << 13;
const SPINS = 0x11835ed8, TABLE = 0x1181eb04;

function pins(seed: number): Buffer {
  const events: number[] = [];
  for (const [index, keep, value] of [
    [0, 0xf0f0f00f, 0x08080880],
    [1, 0xfffff000, 0x888],
    [2, 0xffff0fff, 0x4000],
    [7, 0x0fffffff, 0x10000000],
    [16, 0xff, 0x88888800],
    [17, 0xffffff00, 0x88],
    [4, 0, 0x88888844],
  ]) {
    const address = PINMUX + 4 * index;
    events.push(address, seed, STORE | address, (seed & keep) | value);
  }
  const outputs = seed & 0xf0ffffff;
  return words(...events, STORE | DIR01, 0x10004a00,
    DIR67, seed, STORE | DIR67, outputs,
    DIR67, outputs, STORE | DIR67, outputs | 0xf0000000);
}

function cs4270Write(register: number): number {
  // DS686F2 §§6.2 and 8: address, write bit, register pointer, value.
  // Only Mode Control selects double-speed master and MCLK / 1.5.
  const mode = (1 << 4) | (1 << 1);
  return (0x4f << 17) | (register << 8) | (register === 3 ? mode : 0);
}

export function codecTrial(seed: number): Buffer {
  const events = [pins(seed)];
  let count = seed;
  function delay(units: number): void {
    // Batch one delay, retaining both accesses for every counter increment.
    const accesses: number[] = [];
    for (let i = 0; i < 46 * units; i++) {
      accesses.push(SPINS, count);
      count = (count + 1) >>> 0;
      accesses.push(STORE | SPINS, count);
    }
    events.push(words(...accesses));
  }
  function store(address: number, pin: number): void {
    events.push(words(STORE | address, pin));
  }

  store(SET, RESET);
  delay(10);
  for (let i = 1; i <= 7; i++) {
    store(CLEAR, SELECT);
    delay(1);
    const word = seed === 0xffffffff ? Math.imul(0xa5010203, i) : cs4270Write(i + 1);
    events.push(words(TABLE + 4 * i, word));
    for (let bit = 23; bit >= 0; bit--) {
      store(word & (1 << bit) ? SET : CLEAR, DATA);
      delay(1);
      store(SET, CLOCK);
      delay(1);
      store(CLEAR, CLOCK);
    }
    delay(1);
    store(SET, SELECT);
    delay(10);
  }
  return Buffer.concat(events);
}

export function checkCodec(bytes: Uint8Array): void {
  let offset = 0;
  for (const seed of [0, 0x5a5a5a5a, 0xffffffff]) {
    const expected = codecTrial(seed);
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected CS4270 access or delay (seed ${seed})`);
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing CS4270 data");
}
