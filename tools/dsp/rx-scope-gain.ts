import { bits, value, words } from "./words.ts";

const STATE = 0x118329d0, COMMAND = 0x118320ec;
const ACTIVE = STATE + 2, MODE = STATE + 4, GAIN_BYTE = STATE + 6;
const NUMERATOR = STATE + 8, DENOMINATOR = STATE + 12, HISTORY = STATE + 16;
const RMS = STATE + 64, SCALED_RMS = STATE + 68, LOG_LEVEL = STATE + 72;
const SHIFTED_LEVEL = STATE + 76, CLIPPED_LEVEL = STATE + 80;
const QUANTIZED = STATE + 84, SAMPLE = STATE + 86, RMS_SCALE = STATE + 88;
const CORRECTION = STATE + 92, RECHECK = STATE + 100;
const SECTION = 0x11811aa8, LOG_DOUBLE = 0x118171c0, ROOT = 0x11814cc0, LOG_FLOAT = 0x118154a0;
const FRAME = 0x11835d20 - 56 - 0x188;
const f = Math.fround;
const outputLogs: Partial<Record<number, number>> = { 3: -3.9375, 4: 2, 5: -5, 6: 0, 7: -3.96875, 10: .171875, 11: 4 };

const banks = [
  { numerator: 0x11832918, denominator: 0x11832948, scale: 0x42de8781,
    links: [0x1180e258, 0x1180e286, 0x1180e2b0, 0x1180e3a4], numeratorFirst: [false, true, false, false] },
  { numerator: 0x11832968, denominator: 0x118329a8, scale: 0x42de9298,
    links: [0x1180e300, 0x1180e328, 0x1180e350, 0x1180e376, 0x1180e3a4],
    numeratorFirst: [false, false, true, true, true] },
];

// One synthetic output block per active call. The uneven lanes in call 10
// distinguish the binary32 reduction from summing the block in binary64.
function scopeSamples(call: number): readonly number[] {
  const lanes = call === 5 ? [0, 0, 0, 0] : call === 10 ? [2, 2 ** -11, 2 ** -11, 2 ** -11] :
    call === 4 || call === 7 || call === 11 ? [0, 0, 0, -.5] : [1, -2, 2, -4];
  return Array.from({ length: 32 }, (_, i) => lanes[i % 4]);
}

function scopeMeanSquare(samples: readonly number[]): number {
  const sums = [0, 0, 0, 0];
  for (const [i, sample] of samples.entries()) {
    const lane = i % 4;
    sums[lane] = f(sums[lane] + f(sample ** 2));
  }
  return f(f(f(f(sums[0] + sums[1]) + sums[3]) + sums[2]) / 32);
}

function access(address: number, size: 1 | 2 | 4, word: number, store = false): Buffer {
  const record = Buffer.alloc(5 + size);
  record.writeUInt32LE(address + (store ? 0x80000000 : 0));
  record[4] = size;
  record.writeUIntLE((word >>> 0) % 2 ** (8 * size), 5, size);
  return record;
}

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

// Synthetic command RAM, helper returns and section output are the same controls
// used for the isolated stock caller. No section or log implementation is modeled.
export function* rxScopeGainRecords(): Generator<{ data: Buffer; changed: boolean; active: boolean; sections: number }> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const state = Buffer.alloc(112);
    for (let off = 0; off < state.length; off += 4) {
      state.writeUInt32LE(((STATE - 4 + off) ^ seed ^ 0x6e51a20c) >>> 0, off);
    }
    state.writeUInt32LE(0, 4);
    state.writeUInt16LE(seed ? 0x7f80 : 0x707f, 8);
    const on = seed ? 0x107f : 0x1000;
    const commands = [0, 0xff, 0xff, on, on, 0x1100, 0x1100, seed ? 0x8f81 : 0x8080, 0, 0, 0x1100, 0x1100];
    for (const [call, command] of commands.entries()) {
      const trace: Buffer[] = [];
      const read = (a: number, size: 1 | 2 | 4): number => {
        const word = a === COMMAND ? command : state.readUIntLE(a - STATE + 4, size);
        trace.push(access(a, size, word));
        return word;
      };
      const write = (a: number, size: 1 | 2 | 4, word: number) => {
        const data = access(a, size, word, true);
        trace.push(data);
        data.copy(state, a - STATE + 4, 5);
      };
      const changed = read(COMMAND, 2) !== read(STATE, 2);
      if (changed) {
        read(COMMAND, 2); // reloads for the cached word, active mask, mode and low byte
        const activeMask = read(COMMAND, 2) & 0xf000;
        const mode = read(COMMAND, 2) & 0x0f00;
        write(ACTIVE, 2, activeMask);
        const enabling = read(ACTIVE, 2) !== 0;
        const gain = read(COMMAND, 2) & 0xff;
        write(MODE, 2, mode);
        if (enabling) read(MODE, 2);
        write(STATE, 2, command);
        write(GAIN_BYTE, 1, gain);
        if (enabling) {
          const bank = banks[Number(mode !== 0)];
          write(NUMERATOR, 4, bank.numerator);
          write(RMS_SCALE, 4, bank.scale);
          write(DENOMINATOR, 4, bank.denominator);
          for (let i = 0; i < 48; i++) write(HISTORY + i, 1, 0);
          const signedGain = (read(GAIN_BYTE, 1) << 24) >> 24;
          const arg = Buffer.alloc(8);
          arg.writeDoubleLE(f(signedGain * f(.05)));
          trace.push(boundary(LOG_DOUBLE, 0x1180e1e8, arg.readUInt32LE(), arg.readUInt32LE(4)));
          const correction = call === 3 ? (seed ? -1.25 : .75 + 3 * 2 ** -26) :
            call === 5 ? 1.5 : call === 7 ? -2 : 2.5;
          write(CORRECTION, 4, bits(correction));
        }
        write(RECHECK, 2, 23);
      }

      const active = read(ACTIVE, 2) !== 0;
      let sections = 0;
      if (active) {
        const bank = banks[Number(read(MODE, 2) !== 0)];
        sections = bank.links.length;
        const scratch = [FRAME + 0x88, FRAME + 0x108];
        for (let i = 0; i < sections; i++) {
          let b = bank.numeratorFirst[i] ? read(NUMERATOR, 4) : undefined;
          const a = read(DENOMINATOR, 4);
          b ??= read(NUMERATOR, 4);
          const input = i === 0 ? (seed ? 0x11826aa0 : 0x118264a0) : scratch[(i - 1) % 2];
          const output = i === sections - 1 ? FRAME + 8 : scratch[i % 2];
          trace.push(boundary(SECTION, bank.links[i], input, b + 12 * i, a + 8 * i, HISTORY + 8 * i, output, 32));
        }
        const samples = scopeSamples(call);
        for (let i = 0; i < samples.length; i += 4) {
          for (const j of [i + 2, i]) {
            trace.push(Buffer.concat([words(FRAME + 8 + 4 * j), Buffer.of(8), words(bits(samples[j]), bits(samples[j + 1]))]));
          }
        }
        const mean = scopeMeanSquare(samples), rms = f(Math.sqrt(mean));
        trace.push(boundary(ROOT, 0x1180e428, bits(mean)), boundary(0x1180e428, bits(rms)));
        const scaled = f(rms * value(read(RMS_SCALE, 4)));
        write(RMS, 4, bits(rms));
        write(SCALED_RMS, 4, bits(scaled));
        trace.push(boundary(LOG_FLOAT, 0x1180e456, bits(scaled)));
        const log = outputLogs[call];
        if (log === undefined) throw new Error("missing scope output log control");
        const level = f(20 * log), shifted = f(level + 80), raw = f(f(1.25 * shifted) + .5);
        const clipped = Math.max(0, Math.min(127, raw));
        write(LOG_LEVEL, 4, bits(level));
        write(SHIFTED_LEVEL, 4, bits(shifted));
        write(CLIPPED_LEVEL, 4, bits(raw));
        if (clipped !== raw) write(CLIPPED_LEVEL, 4, bits(clipped));
        const quantized = Math.trunc(f(clipped * value(read(CORRECTION, 4))));
        write(QUANTIZED, 2, quantized);
        write(SAMPLE, 2, 0x7ffd - 256 * quantized);
      }
      const bytes = Buffer.concat(trace);
      yield { data: Buffer.concat([words(bytes.length), bytes, words(Number(active)), state]), changed, active, sections };
    }
  }
}

export function checkRxScopeGain(report: Buffer): { calls: number; updates: number; activeCalls: number; sections: number } {
  let offset = 0, calls = 0, updates = 0, activeCalls = 0, sections = 0;
  for (const record of rxScopeGainRecords()) {
    const end = offset + record.data.length;
    if (!report.subarray(offset, end).equals(record.data)) throw new Error(`RX scope gain call ${calls} mismatch`);
    offset = end;
    calls++;
    updates += Number(record.changed);
    activeCalls += Number(record.active);
    sections += record.sections;
  }
  if (offset !== report.length) throw new Error("trailing RX scope gain data");
  return { calls, updates, activeCalls, sections };
}
