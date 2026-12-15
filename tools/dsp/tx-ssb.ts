// DSP 02-05 SSB transmit samples, with supplied inputs and setup state.
import { createHash } from "node:crypto";
import { biquadEvents, pair } from "./biquad.ts";
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x118123e0, LINK = 0x11815c7a, SP = 0x11835d20 - 24, STORE = 0x80000000;
const LOCAL = SP - 56 - 272, LOW = LOCAL + 8, HIGH = LOCAL + 136;
const DEST = LOCAL + 264, SIN_PTR = LOCAL + 268, COUNT = LOCAL + 272;
const X = 0x11825f20, Y = 0x11825fa0, Z = 0x11826020;
const SHIFT = 0x118320be, CACHE = 0x11835ddc, STEP = CACHE + 8;
const COS_PHASE = CACHE + 12, SIN_PHASE = CACHE + 16, SIGN = CACHE + 20;
const DC_X = 0x118333d0, DC_Y = DC_X + 8, HISTORY = 0x11831068;
const NUM = 0x11832a38, DEN = 0x11832aa8;
const LINKS = [0x11812558, 0x11812574, 0x11812594, 0x118125b8, 0x118125e0,
  0x11812604, 0x11812628, 0x11812648, 0x11812670];
const f = Math.fround;

// No alignment padding between the two private .cinit payloads. Offline, use nine unit delays.
const STOCK_SHA256 = "59384f62a019c645af3f97ac9ff8dd59142807d69fe818dd803a4b0319de546a";
const UNIT_DELAYS = Buffer.concat([...Array<Buffer>(9).fill(words(0, bits(1), 0)), Buffer.alloc(72)]);

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function half(n: number): Buffer {
  return words(n).subarray(0, 2);
}

function increment(offset: number): number {
  return f(f((24000 + offset) * f(1 / 96000)) * f(2 * Math.PI));
}

function dcStep(events: Buffer[], addr: number, link: number, x: number, state: number[]): number {
  const [prevX, prevY] = state;
  const y = f(f(x + f(f(.999) * prevY)) - prevX);
  events.push(boundary(0x11811a70, link, LOCAL, bits(x), addr), pair(addr, prevX, prevY),
    pair(STORE | addr, x, y), access(addr + 4, words(bits(y))), boundary(link, link, LOCAL, bits(y)));
  state[0] = x;
  state[1] = y;
  return y;
}

function cascade(events: Buffer[], tables: Buffer, history: number[], mixed: number[], dest: number): number[] {
  let samples = mixed, src = LOW;
  for (const [i, link] of LINKS.entries()) {
    const dst = i === 8 ? dest : i % 2 ? LOW : HIGH;
    const bp = NUM + 12 * i, ap = DEN + 8 * i, hp = HISTORY + 8 * i;
    const b = [0, 4, 8].map(n => tables.readFloatLE(12 * i + n));
    const a = [0, 4].map(n => tables.readFloatLE(108 + 8 * i + n));
    if (dst === dest) events.push(access(DEST, words(dest)));
    const { output, next0, next1 } = biquadEvents(events, { link, sp: LOCAL, src, bp, ap, hp, dst },
      samples, b, a, history.slice(2 * i, 2 * i + 2));
    history[2 * i] = next0;
    history[2 * i + 1] = next1;
    samples = output;
    src = dst;
  }
  // The tail rereads Z and writes it in place, after all history stores.
  const limit = f(.99);
  const clipped = samples.map(x => Math.max(-limit, Math.min(limit, x)));
  for (let i = 0; i < 37; i++) {
    if (i < 32) events.push(access(dest + 4 * i, words(bits(samples[i]))));
    if (i >= 5) events.push(access(STORE | (dest + 4 * (i - 5)), words(bits(clipped[i - 5]))));
  }
  return clipped;
}

function* txSsbBlocks(tables: Buffer): Generator<Buffer> {
  for (const [seed, sign] of [[0, 1], [0, -1], [0x5a5a5a5a, -1]]) {
    const poison = (at: number, length: number) =>
      Buffer.from(Array.from({ length }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
    const guard = (at: number, data: Buffer, n = 8) =>
      Buffer.concat([poison(at - n, n), data, poison(at + data.length, n)]);
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [reg(0x1008), LINK];
    for (const lo of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(lo), reg(lo + 4));
    saved.push(0x11835d28);
    const slots: [number, Buffer][] = [];
    for (let i = 0; i < saved.length; i += 2) slots.push([SP - 48 + 4 * i, words(...saved.slice(i, i + 2))]);

    const [srcX, srcY, dest] = seed ? [Z, X, Y] : [X, Y, Z];
    const commands = seed ? [186, -70, -70, 0] : [0, 0, -150];
    let cached = seed ? 186 : -150, offset = seed ? -7.5 : -1500, step = seed ? .25 : increment(offset);
    let cosPhase = seed ? .625 : 0, sinPhase = seed ? 1.125 : 0;
    const dcX = seed ? [-5 / 16, -3 / 16] : [0, 0], dcY = seed ? [-1 / 16, 1 / 16] : [0, 0];
    const history = Array.from({ length: 16 }, (_, i) => seed ? (-1) ** i * (i + 1) / 1024 : 0);
    history.push(seed ? 127 / 128 : 0, seed ? -1.25 : 0);

    for (const [block, shift] of commands.entries()) {
      const events = [boundary(ENTRY, LINK, SP, srcX, srcY, dest), boundary(0x11817380, ENTRY + 4, SP, LINK)];
      for (const [addr, data] of slots.toReversed()) events.push(access(STORE | addr, data));
      events.push(access(CACHE, half(cached)), access(SHIFT, half(shift)), access(STORE | DEST, words(dest)));
      if (shift !== cached) {
        cached = shift;
        offset = 10 * shift;
        step = increment(offset);
        events.push(access(SHIFT, half(shift)), access(STORE | CACHE, half(shift)),
          access(STORE | (CACHE + 4), words(bits(offset))), access(STORE | STEP, words(bits(step))));
      }
      events.push(access(STORE | SIN_PTR, words(SIN_PHASE)), access(STORE | COUNT, words(32)));
      const xs = [], ys = [], mixed = [];
      for (let i = 0; i < 32; i++) {
        const x = block === 2 ? 0 : f(((17 * i + 3) % 67 - 33) / 83);
        const y = block === 2 ? 0 : f(((23 * i + 5) % 71 - 35) / 97);
        xs.push(bits(x));
        ys.push(bits(y));
        events.push(access(srcX + 4 * i, words(bits(x))));
        const dx = dcStep(events, DC_X, 0x118124ac, x, dcX);
        events.push(access(srcY + 4 * i, words(bits(y))));
        const dy = dcStep(events, DC_Y, 0x118124c0, y, dcY);
        events.push(access(STEP, words(bits(step))));
        const [nextCos, cos] = ncoStepEvents(events, "cosine", COS_PHASE, cosPhase, step, 0x118124cc, LOCAL);
        cosPhase = nextCos;
        events.push(access(STEP, words(bits(step))), access(SIN_PTR, words(SIN_PHASE)));
        const [nextSin, sin] = ncoStepEvents(events, "sine", SIN_PHASE, sinPhase, step, 0x118124e0, LOCAL);
        sinPhase = nextSin;
        const sample = f(f(f(dx * cos) + sign * f(dy * sin)) * f(.281));
        mixed.push(sample);
        events.push(access(SIGN, words(bits(sign))), access(COUNT, words(32 - i)),
          access(STORE | (LOW + 4 * i), words(bits(sample))), access(STORE | COUNT, words(31 - i)));
      }
      const output = cascade(events, tables, history, mixed, dest).map(bits);
      events.push(boundary(0x11817360, 0x118126c8, SP - 56, output[31]));
      for (const slot of slots) events.push(access(...slot));
      const banks = seed ? words(...ys, ...output, ...xs) : words(...xs, ...ys, ...output);
      events.push(boundary(LINK, ...saved), guard(X, banks), poison(SHIFT - 4, 4), half(shift), poison(SHIFT + 2, 6),
        guard(CACHE, Buffer.concat([half(cached), poison(CACHE + 2, 2),
          words(bits(offset), bits(step), bits(cosPhase), bits(sinPhase), bits(sign))]), 4),
        guard(DC_X, words(...dcX.map(bits), ...dcY.map(bits))), guard(HISTORY, words(...history.map(bits))),
        poison(LOCAL - 8, 8), poison(SP + 4, 8));
      yield Buffer.concat(events);
    }
  }
}

export function syntheticTxSsbReport({ firstSectionFeedback = false } = {}): Buffer {
  const tables = Buffer.from(UNIT_DELAYS);
  if (firstSectionFeedback) tables.writeFloatLE(.125, 108);
  return Buffer.concat([tables, ...txSsbBlocks(tables)]);
}

export function checkTxSsb(bytes: Uint8Array): Record<string, number> {
  const tables = Buffer.from(bytes.subarray(0, 180));
  const synthetic = tables.equals(UNIT_DELAYS);
  if (!synthetic && createHash("sha256").update(tables).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected TX SSB coefficients");
  }
  let offset = tables.length, block = 0;
  for (const expected of txSsbBlocks(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`TX SSB block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final TX SSB block");
  return synthetic ? { syntheticBlocks: block, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: block };
}
