// DSP 02-05 synthetic INT5 key transitions, mute timing and first-slot IF staging.
import { bits, words } from "./words.ts";

const SYNC = 0x11825c88, MUTE = 0x11825c9e, ENV = 0x11831a80, COUNT = 0x11835d78;
const STORE = 0x80000000, SCALE = Math.fround(1.19203719e-7), LIMIT = Math.fround(0.99);

export type InputState = { previous: number; mute: number; count: number };
type Controls = { gpio: number; release: number; block: number; bank: number; tx: number };

function sample(i: number, block: number, bank: number): number {
  if (i === 0) return -(1 << 23);
  if (i === 31) return (1 << 23) - 1;
  return (i - 16) * 530001 + 37 * block + bank;
}

export function inputBlock(
  { previous, mute, count }: InputState, { gpio, release, block, bank, tx }: Controls,
): { bytes: Buffer; state: InputState } {
  const events: Buffer[] = [];
  function read(address: number, value: number, width: 2 | 4 = 4): void {
    events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
  }
  function store(address: number, value: number, width: 2 | 4 = 4): void {
    read(STORE | address, value, width);
  }

  const high = (gpio >>> 9) & 1;
  read(0x01e26020, gpio);
  read(SYNC + 2, previous, 2);
  store(SYNC, high, 2);
  store(SYNC + 2, high, 2);
  if (previous !== high) {
    if (high) {
      read(ENV + 16, release, 2);
      store(ENV + 28, 0, 2);
      store(ENV, 94, 2);
      store(ENV + 26, 1, 2);
    } else {
      store(SYNC + 8, 0, 2);
      store(ENV + 26, 1, 2);
      store(ENV, 0, 2);
      store(ENV + 28, 1, 2);
    }
    store(ENV + 18, high ? release : 0, 2);
    store(ENV + 20, bits(high));
    read(SYNC, high, 2);
  }
  // Unlike the envelope, the mute timer restarts on every low block.
  if (high) read(MUTE, mute, 2);
  else {
    mute = 480;
    store(MUTE, mute, 2);
  }

  const rx = 0x118260a0 + bank * 512;
  const rxBase = 0x118264a0 + bank * 1536, txBase = 0x11827ca0 + bank * 1536;
  const out = rxBase + block * 128;
  read(0x11835d58, rx);
  read(SYNC + 16, block, 2);
  read(0x11835d5c, rxBase);
  read(0x11835d68, txBase);
  store(0x11835d6c, txBase + block * 128);
  store(0x11835d60, out);
  for (let i = 0; i < 32; i++) {
    if (mute) {
      store(out + 4 * i, 0);
      store(MUTE, --mute, 2);
    } else {
      const raw = sample(i, block, bank);
      read(rx + 8 * i, raw);
      const scaled = Math.fround(raw * SCALE);
      store(out + 4 * i, bits(Math.min(LIMIT, Math.max(-LIMIT, scaled))));
    }
  }
  read(COUNT, count);
  count = (count + 1) % 101;
  store(COUNT, count);
  read(SYNC - 2, tx, 2);
  return { bytes: Buffer.concat(events), state: { previous: high, mute, count } };
}

// The two register seeds produce the same sequence of input accesses.
export function* inputTrial(): Generator<Buffer> {
  let state = { previous: 1, mute: 0, count: 99 };
  const sequence = [0, 0xfffffdff, ...Array<number>(16).fill(512)];
  for (const [i, gpio] of sequence.entries()) {
    const result = inputBlock(state, { gpio, release: 4, block: i % 12, bank: i % 2, tx: i % 2 });
    yield result.bytes;
    state = result.state;
  }
  for (const [bank, gpio] of [512, 0xffffffff].entries()) {
    for (let block = 0; block < 12; block++) {
      for (const mute of [0, 1, 31, 32, 33, 65535]) {
        yield inputBlock({ previous: block % 2, mute, count: block },
          { gpio, release: 2 + (block % 3) * 2, block, bank, tx: bank }).bytes;
      }
    }
  }
}

export function checkInput(bytes: Uint8Array): { records: number } {
  let offset = 0;
  let records = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let block = 0;
    for (const expected of inputTrial()) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected INT5 input at block ${block} (seed ${seed})`);
      }
      offset = end;
      block++;
    }
    records += block;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing INT5 input data");
  return { records };
}
