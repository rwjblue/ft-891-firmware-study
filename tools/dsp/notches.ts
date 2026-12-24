// DSP 02-05 notch resets and the IF update before coefficient math.
import { bits, words } from "./words.ts";

export const DNF = 0x11822000;
export const AF = 0x11832c78;
export const IF = 0x11832430;
export const INDEX = 0x11835e34;
const MODE = 0x1183206e;
const NOTCH = 0x11832082;
const SHIFT = 0x1183208e;
const STACK = 0x11835d20;
const STORE = 0x80000000;

function access(events: Buffer[], address: number, data: Buffer): void {
  events.push(words(address), Buffer.of(data.length), data);
}

function accessHalf(events: Buffer[], address: number, value: number): void {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(value & 0xffff);
  access(events, address, data);
}

function accessWord(events: Buffer[], address: number, value: number): void {
  access(events, address, words(value));
}

function accessZero(events: Buffer[], address: number, width: number): void {
  access(events, address, Buffer.alloc(width));
}

function clear(events: Buffer[], start: number, size: number): void {
  // The stock helper aligns to eight and clears pairs of doublewords.
  if (start % 8) {
    accessWord(events, STORE | start, 0);
    start += 4;
    size -= 4;
  }
  const paired = Math.floor(size / 16) * 16;
  for (let offset = 0; offset < paired; offset += 8) {
    accessZero(events, STORE | (start + offset), 8);
  }
  for (let offset = paired; offset < size; offset++) {
    accessZero(events, STORE | (start + offset), 1);
  }
}

function ifInit(events: Buffer[], image: Buffer, mode: number, notch: number, shift: number): void {
  // Keep bank 0 selected: simulated update entries immediately return.
  const active = notch & 0xfff;
  accessHalf(events, NOTCH, notch);
  accessWord(events, STORE | (INDEX + 4), 0);
  accessWord(events, STORE | (INDEX + 8), 0);
  if (active) {
    accessHalf(events, MODE, mode);
    accessHalf(events, IF + 8, 0);
  }
  accessHalf(events, STORE | INDEX, 0);
  if (active) {
    accessHalf(events, IF + 2, 0);
    accessHalf(events, IF, 0);
    if (mode) accessHalf(events, MODE, mode);
    accessHalf(events, SHIFT, shift);
    accessHalf(events, STORE | (IF + 2), notch);
    if (shift) {
      accessHalf(events, SHIFT, shift);
      accessHalf(events, STORE | IF, shift);
    }
    if (mode) accessHalf(events, STORE | (IF + 8), mode);
    image.writeInt16LE(shift, 0);
    image.writeUInt16LE(notch, 2);
    image.writeUInt16LE(mode, 8);
    accessZero(events, 0x1180b762, 0);
  } else {
    accessHalf(events, STORE | (IF + 2), 0);
  }
  accessHalf(events, INDEX, 0);
  accessHalf(events, NOTCH, notch);
  if (active) {
    accessHalf(events, MODE, mode);
    accessHalf(events, IF + 8, mode);
    accessHalf(events, IF + 2, notch);
    accessHalf(events, IF, shift);
    accessHalf(events, SHIFT, shift);
    // The cached word is sign extended; the command word is unsigned.
    if (notch & 0x8000) {
      accessHalf(events, STORE | (IF + 2), notch);
      accessZero(events, 0x1180b808, 0);
    }
  } else {
    accessHalf(events, STORE | (IF + 2), 0);
  }
  accessHalf(events, STORE | INDEX, 0);
}

export function reset(seed: number, base: number, mode = 9, notch = 0xffff, shift = -17): Buffer {
  const events: Buffer[] = [];
  const size = base === DNF ? 0xe1c : base === IF ? 0xe8 : 0x74;
  const fill = seed ? 0x5a : 0xa5;
  const guard = Buffer.alloc(4, fill);
  let image = Buffer.alloc(size * 2);
  const near = Buffer.alloc(20, fill);
  const reg = (n: number) => (seed ? (seed ^ n) >>> 0 : 0);
  const [a10, a11, b10, b11] = [40, 44, 0x1028, 0x102c].map(reg);
  const saved: [number, Buffer][] = base === DNF
    ? [[STACK, words(0x11800000)]]
    : base === AF
      ? [[STACK, words(b10)], [STACK - 8, words(a10, a11)]]
      : [[STACK, words(a11)], [STACK - 8, words(b10, b11)], [STACK - 16, words(a10)]];
  for (const [address, data] of saved) access(events, STORE | address, data);
  clear(events, base, size);
  clear(events, base + size, size);
  if (base === DNF) {
    near.fill(0, 4, 12);
    accessHalf(events, STORE | 0x11835e76, 0);
    accessWord(events, STORE | 0x11835e78, 0);
    accessHalf(events, STORE | 0x11835e74, 0);
    accessWord(events, STORE | (base + size - 8), 0);
    accessWord(events, STORE | (base + 2 * size - 8), 0x3f800000);
    image.writeFloatLE(1.0, 2 * size - 8);
    image = Buffer.concat([image, Buffer.alloc(64)]);
    for (let offset = 0; offset < 64; offset += 8) {
      accessZero(events, STORE | (base + 2 * size + offset), 8);
    }
  } else {
    near.fill(0, 4, 6);
    near.fill(0, 8, 16);
    if (base === AF) {
      accessHalf(events, STORE | 0x11835ea0, 0);
      accessWord(events, STORE | 0x11835ea4, 0);
      accessWord(events, STORE | 0x11835ea8, 0);
      for (const offset of [0, size]) {
        accessHalf(events, STORE | (base + offset), 999);
        image.writeUInt16LE(999, offset);
      }
    } else {
      ifInit(events, image, mode, notch, shift);
    }
  }
  for (const [address, data] of saved.toReversed()) access(events, address, data);
  return Buffer.concat([...events, guard, image, guard, near]);
}

export function update(bank: number, mode: number, notch: number, shift: number): Buffer {
  // Independent update window: loads/stores then A0, A5, A11 and A10.
  const events: Buffer[] = [];
  const dest = IF + (1 - bank) * 0xe8;
  const wide = Number((notch >>> 12) !== 0);
  accessHalf(events, INDEX, bank);
  accessHalf(events, MODE, mode);
  accessHalf(events, SHIFT, shift);
  accessHalf(events, NOTCH, notch);
  accessHalf(events, STORE | dest, shift);
  accessHalf(events, dest, shift);
  accessHalf(events, STORE | (dest + 2), notch);
  accessWord(events, INDEX + 12, 0x3f800000);
  accessHalf(events, dest + 2, notch);
  accessWord(events, STORE | (INDEX + 4), 0);
  accessHalf(events, STORE | INDEX, 1 - bank);
  accessWord(events, STORE | (INDEX + 8), 0);
  if (!wide) accessWord(events, INDEX + 16, 0x40000000);
  accessHalf(events, STORE | (dest + 8), mode);
  accessHalf(events, dest + 2, notch);
  accessHalf(events, STORE | (dest + 32), wide);
  const hz = 10.0 * (notch & 0xfff);
  accessWord(events, STORE | (dest + 4), bits(hz));
  accessHalf(events, dest + 8, mode);
  let limited = Math.min(hz, 3200.0);
  if ([0, 3, 4, 7].includes(mode)) limited = -limited;
  return Buffer.concat([...events, words(bits(limited), bits(shift * 10.0), bits(wide ? 1.0 : 2.0), dest)]);
}

export function* notchTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const base of [DNF, AF]) {
      const record = reset(seed, base);
      yield record;
      yield record;
    }
    for (const mode of [0, 9]) {
      for (const shift of [0, -17]) {
        for (const notch of [0, 0x8000, 2, 0x1002, 0x7fff, 0x8001, 0xffff]) {
          const record = reset(seed, IF, mode, notch, shift);
          yield record;
          yield record;
        }
      }
    }
    for (const bank of [0, 1]) {
      for (let mode = 0; mode < 10; mode++) {
        for (const shift of [-17, 0, 23]) {
          for (const notch of [0, 1, 319, 320, 321, 0xfff, 0x1000, 0x1141, 0x8001, 0xffff]) {
            yield update(bank, mode, notch, shift);
          }
        }
      }
    }
  }
}

export function checkNotches(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const record of notchTrials()) {
    const end = offset + record.length;
    if (!record.equals(bytes.subarray(offset, end))) throw new Error(`unexpected notch record ${records}`);
    offset = end;
    records++;
  }
  if (offset !== bytes.length) throw new Error("extra notch records");
  return { records };
}
