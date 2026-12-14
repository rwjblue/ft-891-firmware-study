// DSP 02-05: isolated RX IF cascade with supplied, already expanded descriptors.
import { biquadEvents } from "./biquad.ts";
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x11802fa8, RETURN = 0x11800000, SP = 0x11835d20, STORE = 0x80000000;
const LOCAL = SP - 320, LOW = LOCAL + 8, HIGH = LOCAL + 136, DEST = SP - 56;
const INPUT = 0x11830000, OUTPUT = 0x11830100, DEN = [0x11830400, 0x11830500];
const COUNTS = [[0, 0], [1, 0], [0, 1], [1, 2], [2, 1], [7, 7], [12, 12], [15, 15], [24, 24]];
const f = Math.fround, SCALE = f(10 ** (17 / 20));

function boundary(pc: number, ...regs: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...regs)]);
}

function access(address: number, ...values: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * values.length), words(...values)]);
}

type Cascade = { base: number; state: Buffer; den: Buffer[]; events: Buffer[] };
type Samples = { src: number; values: number[] };

function mix({ base, state, events }: Cascade, { src, values }: Samples, pass: 0 | 1 | 2): Samples {
  const offset = [28, 1016, 2008][pass], link = [0x11802fd4, 0x118030d8, 0x118032a0][pass];
  const dst = [LOW, src, OUTPUT][pass];
  const step = state.readFloatLE(offset);
  let phase = state.readFloatLE(offset + 4);
  if (pass === 2) events.push(access(DEST, OUTPUT));
  if (pass !== 0) events.push(access(base + offset, bits(step)));
  for (const [i, x] of values.entries()) {
    if (pass === 0) events.push(access(base + offset, bits(step)));
    const [next, cosine] = ncoStepEvents(events, "cosine", base + offset + 4, phase, step, link, LOCAL);
    phase = next;
    events.push(access(src + 4 * i, bits(x)));
    // Only the middle and last loops fetch the next step before the store.
    if (pass !== 0 && i < 31) events.push(access(base + offset, bits(step)));
    const product = f(x * cosine);
    values[i] = pass === 2 ? f(product * SCALE) : product;
    events.push(access(STORE | (dst + 4 * i), bits(values[i])));
  }
  state.writeFloatLE(phase, offset + 4);
  return { src: dst, values };
}

function filterBank({ base, state, den, events }: Cascade, { src, values }: Samples, bank: 36 | 1024): Samples {
  const count = state.readUInt16LE(bank), link = bank === 36 ? 0x1180304e : 0x11803178;
  const countRead = Buffer.concat([words(base + bank), Buffer.of(2), state.subarray(bank, bank + 2)]);
  const denominator = state.readUInt32LE(bank + 12), table = den[DEN.indexOf(denominator)];
  for (let j = 0; j < count; j++) {
    events.push(countRead, access(base + bank + 12, denominator));
    const bp = bank + 16 + 12 * j, hp = bank + 592 + 8 * j;
    const b = [0, 4, 8].map(n => state.readFloatLE(bp + n));
    const a = [0, 4].map(n => table.readFloatLE(8 + 8 * j + n));
    const history = [state.readFloatLE(hp), state.readFloatLE(hp + 4)];
    const call = { link, sp: LOCAL, src, bp: base + bp, ap: denominator + 8 * j,
      hp: base + hp, dst: src === LOW ? HIGH : LOW };
    const { output, next0, next1 } = biquadEvents(events, call, values, b, a, history);
    state.writeFloatLE(next0, hp);
    state.writeFloatLE(next1, hp + 4);
    src = call.dst;
    values = output;
  }
  events.push(countRead);
  return { src, values };
}

type Block = { data: Buffer; sections: number; cosineSteps: number };

export function* rxIfCascadeBlocks(): Generator<Block> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const base = seed ? 0x1182eb8c : 0x1182db8c, input = seed ? OUTPUT : INPUT;
    const guard = (at: number, size: number) =>
      Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [reg(0x1008), RETURN];
    for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
    saved.push(0x11835d28);

    for (const counts of COUNTS) {
      const impulse = !seed && counts[0] + counts[1] <= 1;
      const guarded = guard(base - 4, 2024), state = guarded.subarray(4, 2020);
      const den = DEN.map(addr => guard(addr - 8, 208));
      const source = guard(INPUT - 8, 144), dest = guard(OUTPUT - 8, 144);
      for (const [i, at] of [28, 1016, 2008].entries()) {
        state.writeFloatLE(impulse ? 0 : (i + 1) / 8, at);
        state.writeFloatLE(seed ? [6, .625, 1.125][i] : 0, at + 4);
      }
      for (const [i, bank] of [36, 1024].entries()) {
        const table = seed ? 1 - i : i;
        state.writeUInt16LE(counts[i], bank);
        state.writeUInt32LE(DEN[table], bank + 12);
        for (let j = 0; j < counts[i]; j++) {
          const k = 24 * i + j + 1;
          words(bits(1 - k / 256), bits(k / 512), bits(-k / 1024)).copy(state, bank + 16 + 12 * j);
          words(bits(-(k + 1) / 256), bits((49 - k) / 512)).copy(den[table], 8 + 8 * j);
          words(bits(seed ? k / 512 : 0), bits(seed ? -(k + 1) / 1024 : 0)).copy(state, bank + 592 + 8 * j);
        }
      }

      const carry = (counts[0] === 1 && counts[1] === 2) || counts[0] === 24;
      for (const silent of carry ? [false, true] : [false]) {
        const samples = Array.from({ length: 32 }, (_, i) => {
          if (impulse) return i === 0 ? 1 : i === 30 ? -.5 : i === 31 ? .25 : 0;
          return silent ? 0 : f(((17 * i + 3) % 67 - 33) / 83);
        });
        words(...samples.map(bits)).copy(seed ? dest : source, 8);
        const events = [boundary(ENTRY, RETURN, SP, base, input, OUTPUT), boundary(0x11817380, ENTRY + 4, SP, RETURN)];
        for (let i = 12; i >= 0; i -= 2) events.push(access(STORE | (SP - 48 + 4 * i), ...saved.slice(i, i + 2)));
        events.push(access(STORE | DEST, OUTPUT));
        const cascade = { base, state, den, events };
        const first = mix(cascade, { src: input, values: samples }, 0);
        const filtered = filterBank(cascade, first, 36);
        // The middle mix is in place; the running buffer choice survives the bank change.
        const middle = mix(cascade, filtered, 1);
        const second = filterBank(cascade, middle, 1024);
        const last = mix(cascade, second, 2);
        words(...last.values.map(bits)).copy(dest, 8);
        events.push(boundary(0x11817360, 0x118032d8, SP - 56, 0x118032a0));
        for (let i = 0; i <= 12; i += 2) events.push(access(SP - 48 + 4 * i, ...saved.slice(i, i + 2)));
        events.push(boundary(RETURN, ...saved), guarded, ...den, source, dest, guard(LOCAL - 8, 8), guard(SP + 4, 8));
        const cosineSteps = first.values.length + middle.values.length + last.values.length;
        yield { data: Buffer.concat(events), sections: counts[0] + counts[1], cosineSteps };
      }
    }
  }
}

export function checkRxIfCascade(bytes: Uint8Array): Record<string, number> {
  let offset = 0, blocks = 0, sections = 0, cosineSteps = 0;
  for (const row of rxIfCascadeBlocks()) {
    const end = offset + row.data.length;
    if (!row.data.equals(bytes.subarray(offset, end))) throw new Error(`RX IF cascade block ${blocks} mismatch`);
    blocks++;
    sections += row.sections;
    cosineSteps += row.cosineSteps;
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("extra RX IF cascade data");
  return { blocks, sections, cosineSteps };
}
