// DSP 02-05 synthetic TX mode selection, setup and sample call boundaries.
import { cwInit, ssbInit } from "./mod-reset.ts";
import { bits, words } from "./words.ts";

const STACK = 0x11835d20, STORE = 0x80000000;
const DIRTY = 0x11835ecc, LAST = 0x11835ece, MODE = 0x118320ae;
const MODES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 0x105, 0x8000, 0xffff];

export function modDispatch(seed: number, previous: number, mode: number, dirty: number): Buffer {
  const events: Buffer[] = [];
  function access(address: number, data: Buffer): void {
    events.push(words(address), Buffer.of(data.length), data);
  }
  function half(address: number, value: number): void {
    access(address, words(value).subarray(0, 2));
  }
  function call(target: number, link: number, a4 = 0x1000, b4 = 0x2000): void {
    // Width zero marks five entry register snapshots, not necessarily arguments.
    events.push(words(target), Buffer.of(0), words(a4, b4, 0x3000, link, STACK - 24));
  }

  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const saved = [
    [STACK, words(reg(0x2c))],
    [STACK - 8, words(reg(0x1028), reg(0x102c))],
    [STACK - 16, words(reg(0x28))],
  ] as const;
  for (const [address, data] of saved) access(STORE | address, data);
  half(LAST, previous);
  half(MODE, mode);
  half(DIRTY, dirty);
  half(STORE | LAST, mode);
  const refresh = dirty | Number(previous !== mode);
  half(STORE | DIRTY, refresh);

  const shift = seed ? 70 : 0;
  if ([2, 3, 7, 8].includes(mode)) {
    let b4 = 0x2000;
    if (refresh) {
      call(0x11816400, 0x11815c2c);
      events.push(cwInit(shift));
      // CW setup leaves its frequency in B4; A4 carries the output pointer.
      b4 = bits(24000 - 10 * shift);
    }
    call(0x11816470, 0x11815c32, 0x3000, b4);
  } else if (mode === 5) {
    if (refresh) {
      call(0x11814ae8, 0x11815c54);
      for (const addr of [0x11835ed0, 0x11833428, 0x1183342c]) access(STORE | addr, words(0));
    }
    call(0x11814980, 0x11815c60, 0x1000, 0x3000);
  } else if (mode === 6) {
    if (refresh) {
      call(0x1181226c, 0x11815c40);
      access(STORE | 0x11835dc4, words(0));
      half(STORE | 0x11835dcc, 0);
      access(STORE | 0x11835dd0, words(0));
      access(STORE | 0x11835dd4, words(0));
      access(STORE | 0x11833208, words(0, 0));
      access(STORE | 0x11833210, words(0, 0));
      access(STORE | 0x11835dd8, words(0));
    }
    call(0x118120cc, 0x11815c48, 0x1000, 0x3000);
  } else {
    if (refresh) {
      const side = Number(mode === 0 || mode === 4);
      call(0x118126c8, 0x11815c70, side);
      events.push(ssbInit(shift, side));
    }
    call(0x118123e0, 0x11815c7a);
  }
  half(STORE | DIRTY, 0);
  for (const [address, data] of saved.toReversed()) access(address, data);
  return Buffer.concat(events);
}

export function* dispatchTrials(): Generator<[seed: number, previous: number, mode: number, dirty: number]> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const previous of MODES) {
      for (const mode of MODES) {
        for (const dirty of [0, 1, 2, 0x8000]) yield [seed, previous, mode, dirty];
      }
    }
  }
}

export function checkDispatch(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const trial of dispatchTrials()) {
    const expected = modDispatch(...trial);
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected TX dispatch at seed, previous, mode, dirty = (${trial.join(", ")})`);
    }
    offset = end;
    records++;
  }
  if (offset !== bytes.length) throw new Error("extra TX dispatch accesses");
  return { records };
}
