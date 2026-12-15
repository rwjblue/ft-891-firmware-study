// DSP 02-05 RX SSB, from a ready frame through the sample return.
import { pair } from "./biquad.ts";
import { PHASE, SSB, setupEvents } from "./rx-demod.ts";
import { boundary, demodExit, frameTask, SOURCES, STACK, STORE, WORK } from "./rx-frame.ts";
import { bits, words } from "./words.ts";

const SAMPLES = 384, SAMPLE_BYTES = 4 * SAMPLES;
const SOURCE = SOURCES[1], LINK = 0x118136b0, SP = STACK - 72;
const DEMOD_LINK = 0x11804b16, SAVE_LINK = 0x11815788, POP_LINK = 0x118158c0;
const SECTION_LINKS = [0x11815850, 0x1181586c, 0x1181588c, 0x118158b4];
const FIRST = 0x118331a8, SECOND = 0x118331b8, NUM = 0x11833268, DEN = 0x11833298;
// Three 384-word arrays below the register save area.
const LOCAL = SP - 56 - 3 * SAMPLE_BYTES - 8;
const LOW = LOCAL + 8, HIGH = LOW + SAMPLE_BYTES, PRODUCT = HIGH + SAMPLE_BYTES;
const SECTION_BUFFERS = [[PRODUCT, LOW], [LOW, HIGH], [HIGH, LOW], [LOW, WORK + SAMPLE_BYTES]] as const;
const f = Math.fround;

export type RxSsbTables = ReadonlyMap<number, Uint8Array>;

function table(tables: RxSsbTables, address: number, count: number): Buffer {
  const data = tables.get(address);
  if (data?.byteLength !== 4 * count) {
    throw new Error(`missing or malformed RX SSB table at 0x${address.toString(16)}`);
  }
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function sampleAccess(address: number, sample: number): Buffer {
  return access(address, words(bits(sample)));
}

function half(value: number): Buffer {
  return words(value).subarray(0, 2);
}

function floats(samples: readonly number[]): Buffer {
  return words(...samples.map(bits));
}

// At a delay boundary or a biquad continuation only the stack is sampled.
function cycle(pc: number, sp: number): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(sp)]);
}

export function scaleRxSsb(events: Buffer[], samples: readonly number[], mode: number): number[] {
  if (samples.length < SAMPLES) throw new Error("expected 384 SSB source samples");
  const gain = f(mode === 2 || mode === 7 ? 2.05 : 1.93);
  const scaled = samples.map(x => f(x * gain));
  // Six source pairs precede the first write. The last pair drains in the call delay.
  const pairs = SAMPLES / 2;
  for (let i = 0; i < pairs + 5; i++) {
    if (i < pairs) events.push(pair(SOURCE + 8 * i, samples[2 * i], samples[2 * i + 1]));
    if (i >= 5) {
      const j = i - 5;
      if (j === pairs - 1) events.push(boundary(LINK, LINK, SP));
      events.push(pair(STORE | (SOURCE + 8 * j), scaled[2 * j], scaled[2 * j + 1]));
    }
  }
  events.push(boundary(0x11815784, LINK, SP, SOURCE, WORK, bits(gain)));
  return scaled;
}

export function quadratureRxSsb(
  events: Buffer[], samples: readonly number[], phase: number, tables: RxSsbTables,
): [direct: number[], product: number[]] {
  if (!Number.isInteger(phase) || phase < 0 || phase > 3 || samples.length !== SAMPLES) {
    throw new Error("expected phase 0..3 and one 384-word SSB input");
  }
  const first = table(tables, FIRST, 4), second = table(tables, SECOND, 4);
  const index = (i: number) => (phase + i + 1) & 3;
  // The first product stays at B4. Only the second feeds section 0.
  const direct = samples.map((x, i) => f(x * first.readFloatLE(4 * index(i))));
  const product = samples.map((x, i) => f(x * second.readFloatLE(4 * index(i))));
  const read = (i: number) => events.push(sampleAccess(SOURCE + 4 * i, samples[i]));
  function start(i: number): void {
    read(i);
    const p = 4 * index(i);
    events.push(sampleAccess(FIRST + p, first.readFloatLE(p)));
  }
  const finish = (i: number) => events.push(sampleAccess(STORE | (PRODUCT + 4 * i), product[i]));

  events.push(access(PHASE, half(phase)));
  start(0);
  for (let i = 0; i < SAMPLES; i++) {
    if (i) read(i - 1);
    events.push(sampleAccess(STORE | (WORK + 4 * i), direct[i]));
    if (i < SAMPLES - 1) start(i + 1);
    const p = 4 * index(i);
    events.push(sampleAccess(SECOND + p, second.readFloatLE(p)));
    if (i) finish(i - 1);
  }
  read(SAMPLES - 1);
  finish(SAMPLES - 1);
  events.push(cycle(SECTION_LINKS[0], LOCAL), access(STORE | PHASE, half(index(SAMPLES - 1))));
  return [direct, product];
}

export function rxSsbSection(
  events: Buffer[], index: number, samples: readonly number[], [s0, s1]: readonly [number, number], tables: RxSsbTables,
): [output: number[], history: [number, number]] {
  const buffers = SECTION_BUFFERS[index];
  if (!buffers) throw new Error("expected RX SSB section 0..3");
  const [src, dst] = buffers;
  const b = table(tables, NUM, 12), a = table(tables, DEN, 8);
  if (samples.length !== SAMPLES) throw new Error("expected 384 SSB section samples");
  const bOffset = 12 * index, aOffset = 8 * index;
  const bp = NUM + bOffset, ap = DEN + aOffset, history = SSB + aOffset;
  const b0 = b.readFloatLE(bOffset), b1 = b.readFloatLE(bOffset + 4), b2 = b.readFloatLE(bOffset + 8);
  const a1 = a.readFloatLE(aOffset), a2 = a.readFloatLE(aOffset + 4);
  const link = SECTION_LINKS[index];
  if (index) events.push(cycle(link, LOCAL));
  events.push(boundary(0x11811aa8, link, LOCAL, src, bp, ap, history, dst, SAMPLES));

  // The shared traced biquad helpers cover shorter calls. This is one continuous
  // 384-word section, with the caller recording a stack-only continuation.
  const x = samples;
  const y = [f(s0 + f(b0 * x[0]))];
  y.push(f(f(f(s1 + f(b0 * x[1])) + f(b1 * x[0])) - f(a1 * y[0])));
  for (let i = 2; i < SAMPLES; i++) {
    const feed = f(f(f(b2 * x[i - 2]) + f(b1 * x[i - 1])) + f(b0 * x[i]));
    y.push(f(f(feed - f(a2 * y[i - 2])) - f(a1 * y[i - 1])));
  }
  const last = SAMPLES - 1;
  // The saved state subtracts the newer feedback term first, unlike the loop.
  const tail = f(f(b2 * x[last - 1]) + f(b1 * x[last]));
  const next0 = f(f(tail - f(a1 * y[last])) - f(a2 * y[last - 1]));
  const next1 = f(f(b2 * x[last]) - f(a2 * y[last]));

  events.push(pair(src, x[0], x[1]), pair(bp, b0, b1), sampleAccess(bp, b0), sampleAccess(src, x[0]),
    pair(history, s0, s1), sampleAccess(ap, a1), pair(src, x[0], x[1]), pair(ap, a1, a2),
    sampleAccess(STORE | dst, y[0]), sampleAccess(STORE | (dst + 4), y[1]),
    pair(dst, y[0], y[1]), pair(bp + 4, b1, b2));
  for (let i = 2; i < SAMPLES + 2; i++) {
    if (i < SAMPLES) events.push(sampleAccess(src + 4 * i, x[i]));
    if (i >= 4) events.push(sampleAccess(STORE | (dst + 4 * (i - 2)), y[i - 2]));
  }
  events.push(sampleAccess(STORE | history, next0), sampleAccess(bp + 8, b2), sampleAccess(ap + 4, a2),
    cycle(link, LOCAL));
  if (index === 3) events.push(cycle(POP_LINK, SP - 56));
  events.push(sampleAccess(STORE | (history + 4), next1));
  return [y, [next0, next1]];
}

export function rxSsbWindow(seed: number, block: number, tables: RxSsbTables): Buffer {
  // Check all four record extents before constructing the initial snapshot.
  const first = table(tables, FIRST, 4), second = table(tables, SECOND, 4);
  const num = table(tables, NUM, 12), den = table(tables, DEN, 8);
  const mode = block === 8 ? 1 : block === 9 ? 2 : block === 10 ? 7 : 0;
  const phase = block < 8 ? block % 4 : 0;
  const refresh = block < 4 || block >= 8;
  const history = Array.from({ length: 16 }, (_, i) => (-1) ** i * (i + 1) / 1024);
  if (block === 11) history[15] = .375;
  let samples = Array.from({ length: SAMPLES }, (_, i) => block === 12
    ? (i === 352 ? 1 : i === 353 ? -1 : 0)
    : f(((71 * i + 11) % 509 - 254) / 263));

  function poison(address: number, size: number): Buffer {
    const data = Buffer.alloc(size);
    for (let i = 0; i < size; i++) data[i] = 0x80 | ((seed ^ (address + i)) & 0x7f);
    return data;
  }
  function guard(address: number, ...data: Buffer[]): Buffer {
    const size = data.reduce((total, part) => total + part.length, 0);
    return Buffer.concat([poison(address - 8, 8), ...data, poison(address + size, 8)]);
  }
  let work = poison(WORK, 2 * SAMPLE_BYTES), stack = poison(LOCAL, SP + 8 - LOCAL);
  const snapshot = () => Buffer.concat([
    guard(SOURCE, floats(samples), work), guard(SSB, floats(history), first, second), guard(NUM, num, den),
    poison(PHASE - 4, 4), half(phase), poison(PHASE + 2, 6), stack,
  ]);
  const events = [snapshot(), frameTask(seed, { bank: 1, mode, last: mode ^ Number(refresh), dirty: refresh ? 0x8000 : 0 })];
  if (refresh) {
    const [, link] = demodExit(mode, true, SOURCE);
    events.push(setupEvents(mode, 0, link, SP));
    history.fill(0, 0, 15);
  }
  samples = scaleRxSsb(events, samples, mode);

  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const registers = [reg(0x1008), LINK, SOURCE, DEMOD_LINK, WORK, reg(0x102c), 0x11825c86, 0x11800000,
    reg(0x1030), reg(0x1034), reg(0x38), reg(0x3c), 0x11835d28] as const;
  const saved = words(...registers);
  events.push(cycle(SAVE_LINK, SP), boundary(0x11817380, SAVE_LINK, SP, LINK));
  for (let i = 48; i >= 0; i -= 8) {
    if (i === 8) events.push(boundary(SAVE_LINK, SAVE_LINK, SP - 56));
    events.push(access(STORE | (SP - 48 + i), saved.subarray(i, i + 8)));
  }
  const [direct, product] = quadratureRxSsb(events, samples, phase, tables);
  const stages = [product];
  for (let i = 0; i < SECTION_LINKS.length; i++) {
    const h = 2 * i;
    const [output, updated] = rxSsbSection(events, i, stages[i], [history[h], history[h + 1]], tables);
    [history[h], history[h + 1]] = updated;
    stages.push(output);
  }
  events.push(boundary(0x11817360, POP_LINK, SP - 56));
  for (let i = 0; i < saved.length; i += 8) events.push(access(SP - 48 + i, saved.subarray(i, i + 8)));
  events.push(boundary(LINK, ...registers));
  work = Buffer.concat([floats(direct), floats(stages[4])]);
  stack = Buffer.concat([poison(LOCAL, 8), floats(stages[3]), floats(stages[2]), floats(product),
    poison(SP - 56, 8), saved, poison(SP + 4, 4)]);
  events.push(snapshot());
  return Buffer.concat(events);
}

// The caller supplies trusted tables; this checks consistency, not stock provenance.
export function checkRxSsb(actual: Uint8Array, tables: RxSsbTables): void {
  let offset = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    const windows: Buffer[] = [];
    // Slot 0x52 varies but SSB must not read it; the two runs are byte-identical.
    for (const slot of [0x32, 0xab57]) {
      for (let block = 0; block < 13; block++) {
        const expected = windows[block] ??= rxSsbWindow(seed, block, tables);
        const end = offset + expected.length;
        if (!expected.equals(actual.subarray(offset, end))) {
          throw new Error(`RX SSB mismatch: seed=0x${seed.toString(16)} slot=0x${slot.toString(16)} block=${block}`);
        }
        offset = end;
      }
    }
  }
  if (offset !== actual.length) throw new Error("extra RX SSB data");
}
