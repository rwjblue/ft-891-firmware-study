// DSP 02-05 synthetic INT5 second-slot unpack, pre-modulation fade and TX dispatch.
import { inputBlock } from "./audio-input.ts";
import { bindCinitReport } from "./cinit-report.ts";
import { CW_CURVE_STOCK_SHA256 } from "./cw-wave.ts";
import { bits, words } from "./words.ts";

const INPUT = 0x11825ea0, FIRST = 0x11825f20, SECOND = 0x11825fa0, OUTPUT = 0x11826020;
const SYNC = 0x11825c88, CURVE = 0x11831aa0, STORE = 0x80000000;
const SCALE = Math.fround(1.19203719e-7), LIMIT = Math.fround(0.99);
const CURVE_ENTRIES = 99;
const REPORT_SPEC = {
  name: "INT5 TX input",
  tableBytes: 4 * CURVE_ENTRIES,
  // Both curves first reach unity at index 96, so the same fade iterations are recorded.
  reportBytes: 181160,
  stockSha256: CW_CURVE_STOCK_SHA256,
  // Public linear ramp from tests/test_dsp_tx_input.py.
  syntheticTable: words(...Array.from({ length: CURVE_ENTRIES }, (_, i) => bits(Math.min(1, i / 96)))),
};

type FadeState = { gain: number; index: number };

function access(events: Buffer[], address: number, value: number, width: 2 | 4 = 4): void {
  events.push(words(address), Buffer.of(width), words(value).subarray(0, width));
}

function clear(events: Buffer[], ...buffers: number[]): void {
  for (let offset = 0; offset < 128; offset += 8) {
    for (const base of buffers) events.push(words(STORE | (base + offset)), Buffer.of(8), words(0, 0));
  }
}

function unpack(events: Buffer[], bank: number): number[] {
  access(events, STORE | 0x01e26094, 1 << 27);
  const rx = 0x118260a0 + bank * 512, samples: number[] = [];
  // Read later frames first, then drain pairs in sample order six pairs behind.
  for (let pair = 0; pair < 22; pair++) {
    if (pair < 16) {
      for (const i of [2 * pair + 1, 2 * pair]) {
        const raw = i === 0 ? 8388607 : i === 31 ? -8388608 : (i - 16) * 530001 + 123 + bank;
        access(events, rx + 8 * i + 4, raw);
        samples[i] = Math.min(LIMIT, Math.max(-LIMIT, Math.fround(raw * SCALE)));
      }
    }
    if (pair >= 6) {
      const first = 2 * (pair - 6);
      for (const i of [first, first + 1]) access(events, STORE | (INPUT + 4 * i), bits(samples[i]));
    }
  }
  return samples;
}

function fade(
  events: Buffer[], samples: number[], table: ArrayLike<number>, held: number, { gain, index }: FadeState,
): FadeState {
  access(events, SYNC + 8, held, 2);
  if (held) {
    clear(events, INPUT);
    return { gain, index };
  }
  access(events, SYNC + 4, bits(gain));
  if (gain < 1) {
    access(events, 0x11835ec4, CURVE);
    for (const [i, sample] of samples.entries()) {
      if (gain >= 1) break;
      const address = INPUT + 4 * i;
      access(events, address, bits(sample));
      access(events, SYNC + 10, index, 2);
      access(events, STORE | address, bits(sample * gain));
      gain = table[index];
      if (!Number.isFinite(gain)) throw new Error(`invalid TX gain at index ${index}`);
      access(events, CURVE + 4 * index, bits(gain));
      access(events, STORE | (SYNC + 10), ++index, 2);
    }
  }
  access(events, STORE | (SYNC + 4), bits(gain));
  return { gain, index };
}

function route(events: Buffer[], mode: number): void {
  access(events, 0x118320ae, mode, 2);
  if ([2, 3, 7, 8].includes(mode)) clear(events, FIRST, SECOND);
  else events.push(words(0x1180b8b0), Buffer.of(0), words(INPUT, FIRST, SECOND, 0x118042a6));
  events.push(words(0x11815b94), Buffer.of(0), words(FIRST, SECOND, OUTPUT, 0x118042da));
}

// One seed's blocks, using the caller's synthetic binary32 gain curve.
export function* txInputs(table: ArrayLike<number>): Generator<Buffer> {
  for (const bank of [0, 1]) {
    for (const held of [0, 1]) {
      for (let mode = 0; mode < 10; mode++) {
        const first = inputBlock({ previous: 1, mute: bank * 480, count: 99 },
          { gpio: 512, release: 4, block: mode, bank, tx: 1 });
        const events = [first.bytes];
        const samples = unpack(events, bank);
        fade(events, samples, table, held, { gain: 1, index: 0 });
        route(events, mode);
        yield Buffer.concat(events);
      }
    }
    yield inputBlock({ previous: 1, mute: 0, count: 99 },
      { gpio: 512, release: 4, block: 11, bank, tx: 0 }).bytes;
  }

  for (const mode of [0, 7]) {
    let state = { previous: 1, mute: 480, count: 99 };
    let held = 1, ramp = { gain: 0, index: 0 };
    for (let block = 0; block < 6; block++) {
      const bank = block % 2, gpio = block === 1 ? 0 : 512;
      if (state.previous && !gpio) held = 0;
      const first = inputBlock(state, { gpio, release: 4, block, bank, tx: 1 });
      state = first.state;
      const events = [first.bytes];
      const samples = unpack(events, bank);
      ramp = fade(events, samples, table, held, ramp);
      route(events, mode);
      yield Buffer.concat(events);
    }
  }
}

function validateTxInputs(bytes: Uint8Array, table: ArrayLike<number>): number {
  let offset = 0, blocks = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    let block = 0;
    for (const expected of txInputs(table)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected INT5 TX block ${block} for seed 0x${seed.toString(16)}`);
      }
      offset = end;
      block++;
    }
    blocks += block;
  }
  if (offset !== bytes.length) throw new Error("extra INT5 TX input data");
  return blocks;
}

export function checkTxInputs(bytes: Uint8Array, table: ArrayLike<number>): void {
  validateTxInputs(bytes, table);
}

export function checkTxInputsReport(bytes: Uint8Array): { syntheticBlocks: number; stockBlocks: number } {
  const { table, report, synthetic } = bindCinitReport(bytes, REPORT_SPEC);
  const curve = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const gains = Array.from({ length: CURVE_ENTRIES }, (_, i) => curve.getFloat32(4 * i, true));
  const blocks = validateTxInputs(report, gains);
  return synthetic ? { syntheticBlocks: blocks, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: blocks };
}
