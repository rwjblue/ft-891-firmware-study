// DSP 02-05 CW zero-beat, using only synthetic filter and twiddle tables.
import { pair } from "./biquad.ts";
import { bitrev, radix2, tableRoots } from "./fft.ts";
import { biquad48Access } from "./fm-af.ts";
import { bits, words } from "./words.ts";

const STATE = 0x11832eb0, BUSY = 0x11835e0a, PTR = 0x11835e90, PITCH = 0x11832090, STATUS = 0x11832050;
const BP = 0x11832e38, AP = 0x11832e80, WORK = 0x118270a0, FFT = 0x118288a0, ROOTS = 0x1181e090;
const INPUT = FFT + 4096, POWER = FFT + 6144, STACK = 0x11835d20, SP = STACK - 448;
const RETURN = 0x11800000, STORE = 0x80000000, SEED = 0x5a5a5a5a, f = Math.fround;
const LINKS = [0x1180e604, 0x1180e624, 0x1180e648, 0x1180e668, 0x1180e68c, 0x1180e6b0];
type Tables = { numerators: Uint8Array; denominators: Uint8Array; twiddles: Uint8Array };
type Bin = [index: number, real: number, imag: number];
type Supplied = { label: string; target: number; bins: Bin[] };
type Block = "cursor 0" | "cursor 480" | "silence" | "square prefix";

function* spectra(): Generator<Supplied> {
  for (const i of [76, 77, 78, 511]) yield { label: `bin ${i}`, target: 600, bins: [[i, 0.1, 0.2]] };
  yield { label: "equal peaks", target: 600, bins: [[77, 3, -4], [78, 5, 0]] };
  yield { label: "changed target", target: 500, bins: [[78, 0.1, 0.2]] };
  const y = 0.6760177612304688;
  for (const count of [9, 10]) {
    for (const [label, imag] of [["equal", y], ["above", y + 2 ** -24]] as const) {
      const bins: Bin[] = [[64, 0, -1]];
      for (let k = 512 - count; k < 512; k++) bins.push([k, 0.5, imag]);
      yield { label: `${count} ${label}`, target: 600, bins };
    }
  }
  const scaled: Bin[] = [[64, 0, -0.5]];
  for (let i = 502; i < 512; i++) scaled.push([i, 0.25, (y + 2 ** -24) / 2]);
  yield { label: "scaled above", target: 600, bins: scaled };
}

function trial(seed: number, input: "reset" | Block | Supplied, b: Buffer, a: Buffer,
  roots: ReturnType<typeof tableRoots>): Buffer {
  const [inputAt, powerAt] = input === "silence" ? [POWER, INPUT] : [INPUT, POWER];
  const events: Buffer[] = [];
  const windows = [[STATE - 8, 104], [BUSY - 8, 18], [PTR - 8, 24], [STATUS - 8, 80],
    [WORK - 8, 208], [FFT - 8, 8208], [SP - 8, 8], [STACK + 4, 8]].map(([base, length]) => {
    const data = Buffer.alloc(length);
    for (let i = 0; i < length; i++) data[i] = 0x80 | (seed ^ (base + i));
    return { base, data };
  });
  function ram(address: number, width: number): Buffer {
    for (const { base, data } of windows) {
      const i = address - base;
      if (i >= 0 && i + width <= data.length) return data.subarray(i, i + width);
    }
    throw new Error("outside CW zero-beat windows");
  }
  function boundary(pc: number, ...args: number[]): void {
    events.push(words(pc), Buffer.of(0), words(...args));
  }
  function access(address: number, data: Buffer): void {
    events.push(words(address), Buffer.of(data.length), Buffer.from(data));
  }
  function store(address: number, width: number, value = 0): void {
    const data = words(value, 0).subarray(0, width);
    access(STORE | address, data);
    ram(address, width).set(data);
  }
  function frame(push: boolean): void {
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [reg(0x1008), RETURN];
    for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
    saved.push(0x11835d28);
    if (push) boundary(0x11817380, 0x1180e564, STACK, RETURN);
    else boundary(0x11817360, 0x1180eb10, STACK - 56);
    for (let i = 0; i <= 12; i += 2) {
      const slot = push ? 12 - i : i;
      access((push ? STORE : 0) | (STACK - 48 + slot * 4), words(...saved.slice(slot, slot + 2)));
    }
    if (!push) boundary(RETURN, ...saved);
  }
  function collect(block: Block): void {
    const pitch = ram(PITCH, 2), cache = ram(STATE, 2);
    access(STATE, cache);
    access(PITCH, pitch);
    store(BUSY, 2, 1);
    if (!cache.equals(pitch)) {
      access(PITCH, pitch);
      store(STATE, 2, pitch.readUInt16LE());
      store(STATE + 4, 4, bits(10 * pitch.readUInt16LE()));
    }
    const ramp = block === "cursor 480";
    let samples = Array.from({ length: 48 }, (_, i) => ramp ? (i - 24) / 64 : Number(block !== "silence" && i === 0));
    ram(WORK, 192).set(words(...samples.map(bits)));
    ram(STATE - 8, 8).set(a.subarray(-8)); // Last two denominator words border the control block.
    let src = WORK;
    for (const [i, link] of LINKS.entries()) {
      const bp = BP + 12 * i, ap = AP + 8 * i, hp = STATE + 40 + 8 * i, dst = SP + (i % 2 ? 200 : 8);
      boundary(0x11811aa8, link, SP, src, bp, ap, hp, dst, 48);
      const [out, saved] = biquad48Access(events, src, bp, ap, hp, dst, samples,
        [b.readFloatLE(i * 12), b.readFloatLE(i * 12 + 4), b.readFloatLE(i * 12 + 8)],
        [a.readFloatLE(i * 8), a.readFloatLE(i * 8 + 4)], ramp ? [(2 * i - 5) / 2048, (2 * i - 4) / 2048] : [0, 0]);
      ram(hp, 4).writeFloatLE(saved[0]);
      boundary(link, SP);
      store(hp + 4, 4, bits(saved[1]));
      src = dst;
      samples = out;
    }
    const cursor = ram(STATE + 16, 2).readUInt16LE();
    access(STATE + 16, ram(STATE + 16, 2));
    access(PTR, ram(PTR, 4));
    for (let i = 0; i < cursor; i++) ram(inputAt + 4 * i, 4).writeFloatLE(block === "silence" ? 0 : (i % 8 < 4 ? 1 : -1) / 128);
    for (let i = 0; i < 48; i += 3) {
      access(src + 4 * i, words(bits(samples[i])));
      store(inputAt + 4 * (cursor + i / 3), 4, bits(samples[i]));
    }
    store(STATE + 16, 2, (cursor + 16) % 512);
  }
  function transform(): void {
    const samples = Array.from({ length: 512 }, (_, i): [number, number] => {
      const x = ram(inputAt + 4 * i, 4);
      access(inputAt + 4 * i, x);
      store(FFT + 8 * i + 4, 4);
      store(FFT + 8 * i, 4, x.readUInt32LE());
      return [x.readFloatLE(), 0];
    });
    boundary(0x11816200, 0x1180e78e, SP, FFT, ROOTS, 512);
    access(STORE | SP, words(FFT));
    const raw = radix2(events, FFT, samples, ROOTS, roots);
    access(SP, words(FFT));
    boundary(0x11816ac0, 0x1180e798, SP, FFT, 512);
    ram(FFT, 4096).set(bitrev(events, FFT, raw));
  }
  function search(): void {
    access(PTR + 4, ram(PTR + 4, 4));
    let peak = 0, best = 0, read = 0, count = 0;
    const powers: number[] = [];
    for (let i = 0; i < 512; i++) {
      while (read < Math.min(512, i + 8)) {
        const at = FFT + 8 * read++;
        const z = ram(at, 8);
        access(at, z);
        powers.push(f(f(z.readFloatLE() ** 2) + f(z.readFloatLE(4) ** 2)));
      }
      if (powers[i] > best) { best = powers[i]; peak = i; }
      store(powerAt + 4 * i, 4, bits(powers[i]));
    }
    store(STATE + 18, 2, peak);
    const threshold = f(f(0.707) * best);
    for (let start = 0; start < 512; start += 16) {
      for (const offset of [6, 0, 8, 14, 4, 12, 10, 2]) {
        const i = start + offset;
        events.push(pair(powerAt + 4 * i, powers[i], powers[i + 1]));
        for (const p of [powers[i], powers[i + 1]]) if (p > threshold) count++;
      }
    }
    const target = ram(STATE + 4, 4);
    access(STATE + 4, target);
    const position = peak * 7.8125 + 0.5, delta = position - target.readFloatLE();
    const biased = Math.sign(delta) * (Math.min(990, Math.abs(delta)) + 5);
    const result = count > 10 ? 0 : Math.trunc(f(f(0.1) * biased));
    store(STATE + 24, 4, bits(position));
    store(STATE + 28, 4, bits(biased));
    if (count <= 10) store(STATE + 32, 2);
    store(STATE + 8, 2, result);
    if (count > 10) store(STATE + 32, 2, 1);
    store(STATUS, 2, result);
  }
  if (input === "reset") {
    access(STORE | STACK, words(RETURN));
    boundary(0x11816780, 0x1180e534, STACK - 8, STATE, 0, 36);
    for (let i = 0; i < 32; i += 8) store(STATE + i, 8);
    for (let i = 32; i < 36; i++) store(STATE + i, 1);
    for (let i = 40; i < 88; i += 8) store(STATE + i, 8);
    store(BUSY, 2);
    access(STACK, words(RETURN));
    events.push(Buffer.of(0, 0));
    boundary(RETURN, RETURN, STACK);
  } else {
    ram(PTR, 8).set(words(inputAt, powerAt));
    if (typeof input === "string") {
      const cursor = input === "cursor 0" ? 0 : input === "cursor 480" ? 480 : 496;
      ram(STATE + 16, 2).writeUInt16LE(cursor);
      ram(PITCH, 2).writeUInt16LE(input === "silence" ? 105 : 50);
      ram(STATE, 2).writeUInt16LE(seed ? 50 : 0);
      ram(STATE + 4, 4).writeFloatLE(600);
      frame(true);
      collect(input);
      if (ram(STATE + 16, 2).readUInt16LE() === 0) { transform(); search(); }
    } else {
      ram(BUSY, 2).writeUInt16LE(1);
      ram(PITCH, 2).writeUInt16LE(60);
      ram(STATE, 2).writeUInt16LE(60);
      ram(STATE + 4, 4).writeFloatLE(input.target);
      ram(STATE + 16, 2).writeUInt16LE(0);
      ram(FFT, 4096).fill(0);
      for (const [k, x, y] of input.bins) ram(FFT + 8 * k, 8).set(words(bits(x), bits(y)));
      search();
    }
    store(BUSY, 2);
    frame(false);
  }
  return Buffer.concat([...events, ...windows.map(w => w.data)]);
}

export function* cwZeroBeatTrials({ numerators, denominators, twiddles }: Tables): Generator<[string, Buffer]> {
  if (numerators.length !== 72 || denominators.length !== 48) throw new Error("expected six CW zero-beat sections");
  const b = Buffer.from(numerators), a = Buffer.from(denominators), roots = tableRoots(twiddles, 512);
  for (const seed of [0, SEED]) {
    yield [`reset 0x${seed.toString(16)}`, trial(seed, "reset", b, a, roots)];
    const blocks: Block[] = seed ? ["cursor 480", "square prefix"] : ["cursor 0", "silence"];
    for (const block of blocks) yield [block, trial(seed, block, b, a, roots)];
  }
  for (const input of spectra()) yield [input.label, trial(SEED, input, b, a, roots)];
}

export const CW_ZEROBEAT_PREFIX_BYTES = 72 + 48 + 2048;

export function checkCwZeroBeat(report: Uint8Array, tables: Tables): void {
  let offset = 0;
  for (const [label, expected] of cwZeroBeatTrials(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(report.subarray(offset, end))) throw new Error(`unexpected CW zero-beat ${label} record`);
    offset = end;
  }
  if (offset !== report.length) throw new Error("extra CW zero-beat data");
}

export function checkCwZeroBeatReport(bytes: Uint8Array): { records: number } {
  if (bytes.byteLength < CW_ZEROBEAT_PREFIX_BYTES) throw new Error("incomplete CW zero-beat tables");
  checkCwZeroBeat(bytes.subarray(CW_ZEROBEAT_PREFIX_BYTES), {
    numerators: bytes.subarray(0, 72),
    denominators: bytes.subarray(72, 120),
    twiddles: bytes.subarray(120, CW_ZEROBEAT_PREFIX_BYTES),
  });
  return { records: 17 };
}
