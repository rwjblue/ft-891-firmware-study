// DSP 02-05 synthetic McASP0 reset and INT8 status traffic.
import { words } from "./words.ts";

const MCASP = 0x01d00000, COUNT = 0x11835db0;
const STORE = 0x80000000, DATA = 1 << 5;

function record(events: number[], ...state: number[]): Buffer {
  // The one-byte length covers only the access log, not the INT8 snapshot.
  return Buffer.concat([Buffer.of(4 * events.length), words(...events, ...state)]);
}

function reset(seed: number): Buffer {
  const events: number[] = [];
  for (const [psc, module] of [[0x01e27000, 7], [0x01c10000, 0], [0x01c10000, 1]]) {
    events.push(STORE | (psc + 0xa00 + 4 * module), 3, STORE | (psc + 0x120), 1,
      psc + 0x128, 0, psc + 0x800 + 4 * module, 3);
  }
  // The mux reads see the result of GPIO setup, not the original seed.
  const pin0 = (seed & 0xf0f0f00f) | 0x08080880;
  const pin2 = (seed & 0xffff0fff) | 0x4000;
  events.push(
    0x01c14120, pin0, STORE | 0x01c14120, (pin0 & 0xff0f0f0f) | 0x101010,
    0x01c14128, pin2, STORE | 0x01c14128, (pin2 & 0xffffff) | 0x11000000,
    STORE | (MCASP + 0x60), 0, STORE | (MCASP + 0xa0), 0,
  );
  return record(events);
}

function* statusPairs(): Generator<[number, number]> {
  const other = 0xffffffff ^ DATA;
  for (const rx of [0, DATA]) {
    for (const tx of [0, DATA]) {
      yield [rx, tx];
      yield [rx | other, tx | other];
      for (let bit = 0; bit < 32; bit++) {
        const mask = 1 << bit;
        if (mask === DATA) continue;
        yield [rx | mask, tx];
        yield [rx, tx | mask];
      }
    }
  }
}

export function* mcaspTrial(seed: number): Generator<Buffer> {
  yield reset(seed);
  let count = 0xffffffff;
  for (const [rx, tx] of statusPairs()) {
    const events = [
      MCASP + 0x80, rx, STORE | (COUNT + 4), rx,
      MCASP + 0xc0, tx, COUNT + 4, rx, STORE | (COUNT + 8), tx,
    ];
    if (!(rx & DATA)) {
      events.push(COUNT, count);
      if (!(tx & DATA)) count = (count + 1) >>> 0;
      events.push(STORE | COUNT, count);
    }
    events.push(STORE | 0x01800044, 1 << 29);
    yield record(events, count, rx, tx);
  }
}

export function checkMcasp(bytes: Uint8Array): void {
  let offset = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let step = 0;
    for (const expected of mcaspTrial(seed)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected McASP0 INT8 result at step ${step} (seed ${seed})`);
      }
      offset = end;
      step++;
    }
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing INT8 data");
}
