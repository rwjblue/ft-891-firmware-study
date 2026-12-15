// DSP 02-05 coefficient entry with prepared cache state and cosine, and linked finite divisions.
import { createHash } from "node:crypto";
import { refinedDivision } from "./tx-compression.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x11811c00, STATE = 0x118332b8, COMMAND = 0x118320a0, GAIN = 0x118327d0;
const STACK = 0x11835d20, RETURN = 0x11800000, STORE = 0x80000000;
const DIVIDE = 0x11816fe0, COSINE = 0x11813960;
const TABLE_BYTES = 81 * 4;
const STOCK_SHA256 = "07614bbf615196a35a3088d4a161259c2101457192f7515a13d1d27a3e6d8366";
const f = Math.fround;

const cases = [
  [-41, 300, 0, 0], [-40, 300, 0, 1], [-7, 700, 3, 1], [0, 0, 1, 0],
  [7, 700, 3, 1], [40, 2800, 7, 1], [41, 2800, 7, 0], [32767, 40950, 1, 0x8000],
] as const;

export function syntheticContourGainTable(): Buffer {
  return words(...Array.from({ length: 81 }, (_, i) => bits(i <= 40 ? (24 + i) / 64 : (i - 24) / 16)));
}

export function* rxContourCoeffTrials(table: Buffer): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [level, frequency, width, gate] of cases) {
      const guard = (at: number, size: number) =>
        Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((at + i) ^ seed)));
      const sp = STACK - (seed ? 256 : 0);
      const state = guard(STATE - 8, 88), stack = guard(sp - 32, 44);
      state.writeUInt16LE(frequency / 10, 8);
      state.writeInt16LE(level, 10);
      state.writeUInt16LE(width, 12);
      state.writeFloatLE(frequency, 16);
      state.writeFloatLE(level, 20);
      state.writeFloatLE(width || 0.5, 24);
      state.writeUInt16LE(gate, 30);

      const events: Buffer[] = [];
      const boundary = (pc: number, ...regs: number[]) => events.push(words(pc), Buffer.of(0), words(...regs));
      const access = (at: number, data: Buffer, store = false) =>
        events.push(words(store ? at | STORE : at), Buffer.of(data.length), Buffer.from(data));
      const store = (image: Buffer, base: number, offset: number, data: Buffer) => {
        access(base + offset, data, true);
        data.copy(image, offset);
      };
      const divide = (link: number, top: number, bottom: number) => {
        boundary(DIVIDE, link, sp - 24, bits(top), bits(bottom));
        const result = refinedDivision(top, bottom);
        events.push(words(bits(result)));
        return result;
      };

      boundary(ENTRY, RETURN, sp);
      store(stack, sp - 32, 32, words(seed ^ 11));
      store(stack, sp - 32, 24, words(seed ^ 12, seed ^ 13));
      store(stack, sp - 32, 16, words(seed ^ 10));
      access(STATE + 2, state.subarray(10, 12));
      access(STATE + 8, state.subarray(16, 20));
      // The add wraps to a signed halfword before clamping, not after.
      const tableOffset = 4 * Math.max(0, Math.min(80, (level + 40) << 16 >> 16));
      const gainWord = table.subarray(tableOffset, tableOffset + 4);
      const gain = gainWord.readFloatLE();
      access(GAIN + tableOffset, gainWord);
      store(state, STATE - 8, 20, gainWord);
      access(STATE + 16, state.subarray(24, 28));

      const angle = f(f(frequency * f(2 * Math.PI)) * f(1 / 12000));
      const first = divide(0x11811ca0, angle, f(2 * (width || 0.5) * Math.min(1, gain)));
      const pole = divide(0x11811cb0, f(1 - first), f(1 + first));
      const cosine = seed ? -0.25 : 0.5;
      boundary(COSINE, 0x11811cb8, sp - 24, bits(angle));
      events.push(words(bits(cosine)));

      const halfPole = f(-0.5 * pole);
      const scale = f(0.25 + f(0.5 * halfPole));
      const delta = f(gain - 1);
      const middle = f(-2 * f(cosine * f(0.5 - halfPole)));
      const b0 = f(2 * f(0.5 + f(delta * scale)));
      const b2 = f(2 * f(f(-delta * scale) - halfPole));
      for (const [offset, pair] of [
        [56, words(bits(1), bits(middle))], [48, words(bits(b2), 0)],
        [40, words(bits(b0), bits(middle))], [64, words(bits(f(-2 * halfPole)), 0)],
      ] as const) store(state, STATE - 8, offset + 8, pair);
      for (const [offset, size] of [[16, 4], [24, 8], [32, 4]]) {
        access(sp - 32 + offset, stack.subarray(offset, offset + size));
      }
      boundary(RETURN, RETURN, sp);
      yield Buffer.concat([...events, state, guard(COMMAND - 4, 14), stack]);
    }
  }
}

export function checkRxContourCoeff(data: Uint8Array): Record<string, number> {
  const table = Buffer.from(data.subarray(0, TABLE_BYTES));
  const synthetic = table.equals(syntheticContourGainTable());
  if (!synthetic && (table.length !== TABLE_BYTES || createHash("sha256").update(table).digest("hex") !== STOCK_SHA256)) {
    throw new Error("unexpected RX Contour gain table");
  }
  let offset = TABLE_BYTES, calls = 0;
  for (const expected of rxContourCoeffTrials(table)) {
    const actual = data.subarray(offset, offset + expected.length);
    if (!expected.equals(actual)) {
      const first = expected.findIndex((byte, i) => byte !== actual[i]);
      throw new Error(`RX Contour coefficient trial ${calls} mismatch at record byte ${first}`);
    }
    offset += expected.length;
    calls++;
  }
  if (offset !== data.length) throw new Error("trailing RX Contour coefficient data");
  return { syntheticCalls: synthetic ? calls : 0, stockCalls: synthetic ? 0 : calls };
}
