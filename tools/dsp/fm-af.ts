// DSP 02-05 supplied 48-sample FM AF blocks, through return or detector entry.
import { bits, words } from "./words.ts";

const STACK = 0x11835d20, AF_SP = STACK - 448, TAP_SP = STACK - 896, STORE = 0x80000000;
const SAVE = 0x11817380, RESTORE = 0x11817360, RETURN = 0x11800000, WORK = 0x118270a0;
const TAP = 0x1180ffa0, TAP_LINK = 0x11810524, DETECT = 0x1180fca4, BIQUAD = 0x11811aa8;
const TONE = 0x11832094, PHASE = 0x1182e562, CURSOR = 0x1182e564, CACHE = 0x1182e566, GATE = 0x1182e568;
const RING = 0x1182e578, COPY = 0x118288a0, TAP_HIST = 0x1182e540, AF_HIST = 0x11832690;
const TAP_B = 0x1182e4f0, TAP_A = 0x1182e520, SHARED = 0x11832780;
const f = Math.fround;

type Tables = ReadonlyMap<number, Uint8Array>;
type Input = [tone: number, cache: number, gate: number, phase: number, cursor: number];
const WRAP: Input = [3, 2, 0, 4, 1014];
// Neither the mode nor slot 0x52 is read by these schedules.
const CASES: Input[] = [
  [0, 50, 1, 0, 41], [3, 50, 1, 0, 41], [0, 2, 1, 4, 1014], WRAP, [3, 2, 1, 4, 1014],
  WRAP, // mode 5 instead of 6
  WRAP, // slot 0xab57 instead of 0x32
  [3, 2, 1, 1, 1014], [3, 1, 0, 0, 1015], [3, 2, 1, 2, 503], [3, 2, 1, 3, 0],
];

function coefficients(tables: Tables): Map<number, number> {
  const values = new Map<number, number>();
  for (const [address, count] of [
    [TAP_B, 12], [TAP_A, 8], [0x11832720, 3], [0x11832730, 2], [0x11832740, 3],
    [0x11832750, 2], [0x11832760, 3], [0x11832770, 2], [SHARED, 9], [0x118327a8, 6],
  ]) {
    const data = tables.get(address);
    if (data?.byteLength !== 4 * count) {
      throw new Error(`missing or malformed FM AF coefficients at 0x${address.toString(16)}`);
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < data.byteLength; i += 4) values.set(address + i, view.getFloat32(i, true));
  }
  return values;
}

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function half(address: number, value: number): Buffer {
  return access(address, words(value).subarray(0, 2));
}

function sample(address: number, x: number): Buffer {
  return access(address, words(bits(x)));
}

function frame(events: Buffer[], seed: number, routine: "tap" | "af", action: "save" | "restore"): void {
  const tap = routine === "tap", push = action === "save";
  const sp = tap ? AF_SP : STACK, link = tap ? TAP_LINK : RETURN;
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const saved = [reg(0x1008), link];
  for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
  saved.push(0x11835d28);
  if (tap) {
    saved[6] = WORK;
    saved[9] = RETURN;
  }
  if (push) events.push(boundary(SAVE, tap ? 0x1180ffa4 : 0x11810514, sp, link));
  else events.push(boundary(RESTORE, tap ? 0x118101a0 : 0x11810658, sp - 56));
  for (let i = 0; i <= 12; i += 2) {
    const slot = push ? 12 - i : i;
    events.push(access((push ? STORE : 0) | (sp - 48 + 4 * slot), words(...saved.slice(slot, slot + 2))));
  }
  if (!push) events.push(boundary(link, ...saved));
}

type Pair = [number, number];
type Triple = [number, number, number];

export function fmAfBiquad(
  x: readonly number[], [b0, b1, b2]: Triple, [a1, a2]: Pair, [s0, s1]: Pair,
): [output: number[], saved: Pair] {
  if (x.length !== 48) throw new Error("expected 48 FM AF samples");
  const first = f(s0 + f(b0 * x[0]));
  const second = f(f(s1 + f(b0 * x[1])) + f(b1 * x[0]));
  const y = [first, f(second - f(a1 * first))];
  for (let i = 2; i < 48; i++) {
    const tail = f(f(b2 * x[i - 2]) + f(b1 * x[i - 1]));
    const sum = f(tail + f(b0 * x[i]));
    y.push(f(f(sum - f(a2 * y[i - 2])) - f(a1 * y[i - 1])));
  }
  // Only the saved state subtracts the newer feedback term first.
  const tail = f(f(b2 * x[46]) + f(b1 * x[47]));
  const saved: Pair = [f(f(tail - f(a1 * y[47])) - f(a2 * y[46])), f(f(b2 * x[47]) - f(a2 * y[47]))];
  if (!y.every(Number.isFinite) || !saved.every(Number.isFinite)) throw new Error("expected finite FM AF results");
  return [y, saved];
}

// Unaligned-capable pairs appear as eight individual byte reads.
function pair(events: Buffer[], address: number, x: number, y: number): void {
  for (const [i, byte] of words(bits(x), bits(y)).entries()) events.push(access(address + i, Buffer.of(byte)));
}

export function biquad48Access(
  events: Buffer[], src: number, bp: number, ap: number, hp: number, dst: number,
  input: readonly number[], b: Triple, a: Pair, state: Pair,
): [number[], Pair] {
  const [out, saved] = fmAfBiquad(input, b, a, state);
  pair(events, src, input[0], input[1]);
  pair(events, bp, b[0], b[1]);
  events.push(sample(bp, b[0]), sample(src, input[0]));
  pair(events, hp, ...state);
  events.push(sample(ap, a[0]));
  pair(events, src, input[0], input[1]);
  pair(events, ap, ...a);
  events.push(sample(STORE | dst, out[0]), sample(STORE | (dst + 4), out[1]));
  pair(events, dst, out[0], out[1]);
  pair(events, bp + 4, b[1], b[2]);
  // Reads lead stores by two samples until the last two outputs drain.
  for (let i = 2; i < 50; i++) {
    if (i < 48) events.push(sample(src + 4 * i, input[i]));
    if (i >= 4) events.push(sample(STORE | (dst + 4 * (i - 2)), out[i - 2]));
  }
  events.push(sample(STORE | hp, saved[0]), sample(bp + 8, b[2]), sample(ap + 4, a[1]));
  return [out, saved];
}

type Stage = [link: number, bp: number, ap: number, index: number];
const TAP_STAGES: Stage[] = [0x11810024, 0x11810040, 0x11810064, 0x1181008c].map(
  (link, i) => [link, TAP_B + 12 * i, TAP_A + 8 * i, i],
);
const COMMON: Stage[] = [[0x11810550, 0x11832720, 0x11832730, 0], [0x1181057c, 0x11832740, 0x11832750, 1]];
const OFF: Stage[] = [...COMMON, [0x118105c4, 0x11832760, 0x11832770, 2], [0x11810650, 0x11832760, 0x11832770, 3]];
// Both coefficient pointers start at SHARED, with different strides. Neither uses the adjacent six-word record.
const ON: Stage[] = [
  ...COMMON, [0x11810610, SHARED, SHARED, 5],
  [0x11810630, SHARED + 12, SHARED + 8, 6], [0x11810650, SHARED + 24, SHARED + 16, 7],
];

export function fmAfCascade(
  events: Buffer[], samples: readonly number[], history: number[], tables: Tables, tone?: number,
): readonly number[] {
  if (samples.length !== 48) throw new Error("expected 48 FM AF samples");
  const values = coefficients(tables);
  const tap = tone === undefined;
  const sp = tap ? TAP_SP : AF_SP, base = tap ? TAP_HIST : AF_HIST;
  const stages = tap ? TAP_STAGES : tone ? ON : OFF;
  let src = WORK;
  for (const [i, [link, bp, ap, index]] of stages.entries()) {
    if (!tap && i === 2) events.push(half(TONE, tone));
    const dst = !tap && i === stages.length - 1 ? WORK : sp + (i % 2 ? 200 : 8);
    const hp = base + 8 * index;
    const b: Triple = [values.get(bp)!, values.get(bp + 4)!, values.get(bp + 8)!];
    const a: Pair = [values.get(ap)!, values.get(ap + 4)!];
    events.push(boundary(BIQUAD, link, sp, src, bp, ap, hp, dst, 48));
    const [output, saved] = biquad48Access(events, src, bp, ap, hp, dst, samples, b, a,
      [history[2 * index], history[2 * index + 1]]);
    // The second history store retires after the caller resumes.
    events.push(boundary(link, sp), sample(STORE | (hp + 4), saved[1]));
    [history[2 * index], history[2 * index + 1]] = saved;
    samples = output;
    src = dst;
  }
  return samples;
}

export function collectTap(
  events: Buffer[], samples: readonly number[], ring: number[], phase: number, cursor: number, gate: number,
): { phase: number; cursor: number; copy?: Buffer } {
  if (samples.length !== 48) throw new Error("expected 48 FM AF samples");
  events.push(half(CURSOR, cursor), half(PHASE, phase));
  let wrapped = false;
  for (let i = (5 - phase) % 5; i < 48; i += 5) {
    const x = samples[i], dest = RING + 4 * cursor;
    ring[cursor] = x;
    cursor = (cursor + 1) % 1024;
    if (cursor === 0) wrapped = true;
    events.push(sample(TAP_SP + 200 + 4 * i, x), half(STORE | CURSOR, cursor), sample(STORE | dest, x));
  }
  phase = (phase + 48) % 5;
  events.push(half(STORE | PHASE, phase));
  if (!wrapped) return { phase, cursor };

  // Rotate from the final cursor. Two reads precede the first zero-padded doubleword store.
  const copy = Buffer.alloc(8192);
  for (let i = 0; i <= 1024; i++) {
    if (i < 1024) {
      const j = (cursor + i) % 1024;
      events.push(sample(RING + 4 * j, ring[j]));
      copy.writeFloatLE(ring[j], 8 * i);
    }
    if (i) events.push(access(STORE | (COPY + 8 * (i - 1)), copy.subarray(8 * (i - 1), 8 * i)));
  }
  events.push(half(GATE, gate));
  if (gate) events.push(boundary(DETECT, 0x11810194, TAP_SP, COPY + 8192, copy.readUInt32LE(8184), 0, RING, CURSOR, 0));
  return { phase, cursor, copy };
}

function poison(seed: number, address: number, size: number): Buffer {
  const data = Buffer.alloc(size);
  for (let i = 0; i < size; i++) data[i] = 0x80 | ((seed ^ (address + i)) & 0x7f);
  return data;
}

export function* fmAfWindows(tables: Tables): Generator<Buffer> {
  for (const [block, input] of CASES.entries()) {
    let [tone, cache, gate, phase, cursor] = input;
    const impulse = block < 2, seed = impulse ? 0 : 0x5a5a5a5a;
    let samples: readonly number[] = Array.from({ length: 48 }, (_, i) =>
      impulse ? Number(i === 0) : f(((i * 37 + 3) % 89 - 44) / 47));
    const state = Array.from({ length: 24 }, (_, i) => impulse ? 0 : (-1) ** i * (i + 1) / 2048);
    const tapHistory = state.slice(0, 8), afHistory = state.slice(8);
    const ring = Array.from({ length: 1024 }, (_, i) => (i - 511) / 512);
    const events: Buffer[] = [];
    frame(events, seed, "af", "save");
    events.push(boundary(TAP, TAP_LINK, AF_SP, WORK));
    frame(events, seed, "tap", "save");
    events.push(half(TONE, tone), half(CACHE, cache));
    if (tone - 1 !== cache) {
      cache = tone ? tone - 1 : 50;
      gate = tone ? 1 : 0;
      events.push(half(STORE | CACHE, cache), half(STORE | GATE, gate));
    }
    const filtered = fmAfCascade(events, samples, tapHistory, tables);
    const end = collectTap(events, filtered, ring, phase, cursor, gate);
    if (!(end.copy && gate)) {
      frame(events, seed, "tap", "restore");
      samples = fmAfCascade(events, samples, afHistory, tables, tone);
      frame(events, seed, "af", "restore");
    }

    const guarded = (address: number, data: Buffer) => Buffer.concat([
      poison(seed, address - 8, 8), data, poison(seed, address + data.length, 8),
    ]);
    events.push(
      guarded(WORK, words(...samples.map(bits))), guarded(AF_HIST, words(...afHistory.map(bits))),
      words(...tapHistory.map(bits)), poison(seed, PHASE - 2, 2),
      words(end.phase | (end.cursor << 16), cache | (gate << 16)),
      poison(seed, GATE + 2, RING - GATE - 2), words(...ring.map(bits)), poison(seed, RING + 4096, 8),
      guarded(COPY, end.copy ?? poison(seed, COPY, 8192)),
      poison(seed, 0x11832050, 8), poison(seed, TAP_SP, 8), poison(seed, STACK + 4, 8),
    );
    yield Buffer.concat(events);
  }
}

export function checkRxFmAf(bytes: Uint8Array, tables: Tables): void {
  let block = 0, offset = 0;
  for (const expected of fmAfWindows(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`FM AF block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("extra FM AF data");
}
