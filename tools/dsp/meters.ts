// DSP 02-05 synthetic S-meter and speech processor (COMP) polls.
import { bits } from "./words.ts";

function log10(input: number): number {
  return Math.fround(Math.log10(Math.fround(input)));
}

export function* meterTrial(high: number): Generator<Buffer> {
  let smeter = 0x7755, level = 255, cache = 0x66aa;
  let comp = 0x7755, count = 0, gain = 0.25, held = 3.75;

  function record(slot: 0x21 | 0x25, touched: number, log?: number, fix?: number): Buffer {
    const data = Buffer.alloc(41);
    data[0] = slot;
    // All actual call inputs are finite; all ones means no call.
    data.writeUInt32LE(log === undefined ? 0xffffffff : bits(log), 1);
    data.writeUInt32LE(fix === undefined ? 0xffffffff : bits(fix), 5);
    data.writeUInt16LE(smeter, 9);
    data.writeUInt16LE(level, 11);
    data.writeUInt16LE(cache, 13);
    data.writeUInt16LE(comp, 15);
    data.writeUInt16LE(count, 17);
    data.writeFloatLE(gain, 19);
    data.writeFloatLE(held, 23);
    data[27] = touched;
    const reply = slot === 0x21 ? smeter : comp;
    data[28] = 12;
    data.set([4, 3, 0, reply & 0xff, 4, 1, 4, 3, 0, reply >>> 8, 4, 1], 29);
    return data;
  }

  yield record(0x21, 0x20); // Active scope stores only the local level.
  yield record(0x21, 0); // Zero input makes no stores.

  function receive(product: number, offset: number, ready = true): Buffer {
    const fix = 2 * (offset - 20 * log10(product));
    const code = Math.trunc(fix) & 0xffff;
    level = ready ? Math.max(0, 255 - code) : 255;
    smeter = cache = (high << 8) | level;
    return record(0x21, 0x70, product, fix);
  }

  yield receive(1, 50.75, false);
  for (const product of [1, 10, 100, 1000, 0.01]) yield receive(product, 50.75);
  for (let integer = -1; integer <= 256; integer++) yield receive(1, integer / 2 + 0.125);

  for (const input of [0.25, 1, 0, 0.005, 0.01, 0.1, 10]) {
    gain = input;
    for (count = 1; count < 5; count++) {
      comp = Math.trunc(held);
      yield record(0x25, 0x0c);
    }
    const argument = Math.max(0.01, gain);
    count = 0;
    gain = 1;
    held = Math.fround(Math.abs(20 * log10(argument)));
    comp = Math.trunc(held);
    yield record(0x25, 0x0f, argument);
  }
}

export function checkMeters(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const high of [0x34, 0xab]) {
    let poll = 0;
    for (const expected of meterTrial(high)) {
      poll++;
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected DSP meter poll ${poll} (high byte ${high})`);
      }
      offset = end;
    }
    records += poll;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing DSP meter data");
  return { records };
}
