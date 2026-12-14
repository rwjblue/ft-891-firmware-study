// DSP 02-05 RX Low-Cut. Reproduce the isolated report, not a live AF chain.
import { createHash } from "node:crypto";
import { biquad48, pair } from "./biquad.ts";
import { tangentTerms } from "./rts-tangent.ts";
import { bits, words } from "./words.ts";

const UPDATE = 0x11810b00, RUN = 0x11810d38, LINK = 0x11810d4c, RETURN = 0x11800000;
const SP = 0x11835d20, LOCAL = SP - 256, TEMP = LOCAL + 8, MATH = LOCAL - 56;
const STATE = 0x118330a8, FREQ = 0x118320da, SLOPE = FREQ + 2, X = 0x118270a0, Y = X + 256;
const STORE = 0x80000000, f = Math.fround;
const STOCK_SHA256 = "36e9df01849e69e275fcee09d88287480c7bde092886e6e87a02b6e3a0df7b40";
const synthetic = words(bits(-2 / 21), bits(1 / 105), bits(-3 / 7));

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

function half(word: number): Buffer {
  return words(word).subarray(0, 2);
}

function access(at: number, data: Buffer): Buffer {
  return Buffer.concat([words(at), Buffer.of(data.length), data]);
}

function frame(events: Buffer[], sp: number, saved: number[], push: boolean) {
  const outer = sp === SP;
  const slots: Buffer[] = [];
  for (let i = 0; i < saved.length; i += 2) {
    slots.push(access((push ? STORE : 0) | (sp - 48 + 4 * i), words(...saved.slice(i, i + 2))));
  }
  if (push) events.push(boundary(0x11817380, outer ? RUN + 8 : UPDATE + 4, sp, saved[1]), ...slots.reverse());
  else events.push(boundary(0x11817360, outer ? 0x11810f48 : 0x11810cf8, sp - 56), ...slots, boundary(saved[1], ...saved));
}

function update(events: Buffer[], state: Buffer, freq: number, slope: number, table: Buffer) {
  const cached = state.readUInt16LE(), oldSlope = state.readUInt16LE(8);
  events.push(access(FREQ, half(freq)), access(STATE, half(cached)));
  if (cached === freq) {
    events.push(access(STATE + 8, half(oldSlope)), access(SLOPE, half(slope)));
    if (oldSlope === slope) return;
  }
  events.push(access(FREQ, half(freq)), access(SLOPE, half(slope)), access(STORE | STATE, half(freq)),
    access(STATE, half(freq)), access(STORE | (STATE + 8), half(slope)));
  state.writeUInt16LE(freq);
  state.writeUInt16LE(slope, 8);
  const scale = freq === 0 ? 0 : Math.min(1000, Math.max(100, 50 * freq));
  function write(offset: number, a: number, b?: number) {
    const at = STORE | (STATE + offset);
    state.writeFloatLE(a, offset);
    if (b === undefined) events.push(access(at, words(bits(a))));
    else {
      state.writeFloatLE(b, offset + 4);
      events.push(pair(at, a, b));
    }
  }
  function divide(link: number, a: number, b: number): number {
    const result = f(a / b);
    events.push(boundary(0x11810660, link, MATH, bits(a), bits(b)), boundary(link, link, MATH, bits(result)));
    return result;
  }
  write(4, scale);
  if (scale) {
    for (const offset of [24, 32, 40]) write(offset, 0, 0);
    const angle = f(f(Math.PI) * scale);
    const inverse = divide(0x11810be8, 1, f(24000 + 2 * angle));
    const gain = f(inverse * 24000);
    write(16, gain);
    write(12, -gain);
    write(20, f(inverse * f(24000 - 2 * angle)));
    const r = divide(0x11810c24, angle, 12000);
    const { p, q } = tangentTerms(r, [table.readFloatLE(), table.readFloatLE(4), table.readFloatLE(8)]);
    const t = f(p / q);
    events.push(boundary(0x11813fe0, 0x11810c28, MATH, bits(r)), boundary(0x11810c28, 0x11810c28, MATH, bits(t)));
    const first = divide(0x11810c38, 1, f(1 + t));
    write(48, first, -first);
    write(72, divide(0x11810c58, f(t - 1), f(1 + t)), 0);
    const square = f(t * t), denom = f(f(1 + t) + square);
    const second = divide(0x11810c88, 2, 2 * denom);
    write(56, 0, second);
    write(64, -2 * second, second);
    const a2 = divide(0x11810cc4, 2 * f(1 + f(square - t)), 2 * denom);
    write(80, divide(0x11810ce0, 2 * f(square - 1), denom), a2);
  }
  state.writeUInt16LE(Number(scale !== 0), 10);
  events.push(access(STORE | (STATE + 10), half(state.readUInt16LE(10))));
}

function processBlock(events: Buffer[], state: Buffer, src: number, dst: number, input: number[]) {
  const read = (offset: number) => state.readFloatLE(offset);
  const slope = state.readUInt16LE(8);
  events.push(access(STATE + 8, half(slope)));
  let output = input;
  if (slope === 0) {
    const coefficients = [20, 12, 16].map(offset => access(STATE + offset, words(bits(read(offset)))));
    const history = () => pair(STATE + 24, read(24), read(28));
    events.push(history(), ...coefficients);
    output = input.map((x, i) => {
      const sample = access(src + 4 * i, words(bits(x)));
      const feed = f(f(read(12) * read(24)) + f(read(16) * x));
      const y = f(feed + f(read(20) * read(28)));
      const at = dst + 4 * i;
      events.push(history(), sample, sample, access(STORE | at, words(bits(y))),
        access(STORE | (STATE + 24), words(bits(x))), access(at, words(bits(y))), ...coefficients,
        access(STORE | (STATE + 28), words(bits(y))));
      state.writeFloatLE(x, 24);
      state.writeFloatLE(y, 28);
      return y;
    });
  } else {
    for (const [i, link] of [0x11810eb0, 0x11810ed4].entries()) {
      const b = 48 + 12 * i, a = 72 + 8 * i, h = 24 + 8 * i;
      const io = { events, src: i ? TEMP : src, dst: i ? dst : TEMP, bp: STATE + b, ap: STATE + a, hp: STATE + h };
      events.push(boundary(0x11811aa8, link, LOCAL, io.src, io.bp, io.ap, io.hp, io.dst, 48));
      const [samples, saved] = biquad48(output, [read(b), read(b + 4), read(b + 8)],
        [read(a), read(a + 4)], [read(h), read(h + 4)], io);
      events.push(boundary(link, LOCAL), access(STORE | (io.hp + 4), words(bits(saved[1]))));
      state.writeFloatLE(saved[0], h);
      state.writeFloatLE(saved[1], h + 4);
      output = samples;
    }
  }
  const gate = state.readUInt16LE(10);
  events.push(access(STATE + 10, half(gate)));
  if (gate) return output;
  // Bypass copies over the filtered destination without undoing the history writes.
  const transfer = (base: number, i: number) => pair(base + 4 * i, input[i], input[i + 1]);
  for (let i = 0; i <= 48; i += 4) {
    if (i < 48) events.push(transfer(src, i + 2), transfer(src, i));
    if (i) events.push(transfer(STORE | dst, i - 4), transfer(STORE | dst, i - 2));
  }
  return input;
}

function* lowCutBlocks(table: Buffer): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const poison = (at: number, n: number) => Buffer.from(Array.from({ length: n }, (_, i) => 0x80 | (seed ^ (at + i))));
    const state = seed ? poison(STATE, 96) : Buffer.alloc(96);
    const [src, dst] = seed ? [Y, X] : [X, Y];
    const outer = [0x1008, 0, 40, 44, 0x1028, 0x102c, 48, 52, 0x1030, 0x1034, 56, 60].map(n => seed ? seed ^ n : 0);
    outer[1] = RETURN;
    outer.push(0x11835d28);
    const inner = outer.slice();
    inner[1] = LINK;
    inner[2] = src;
    inner[4] = dst;
    inner[7] = RETURN;
    if (seed) {
      state.writeUInt16LE(19);
      state.writeFloatLE(-7.5, 4);
      state.writeUInt32LE(0, 8);
      for (let i = 0; i < 21; i++) state.writeFloatLE((i - 6) / 32, 12 + 4 * i);
    } else {
      state.writeUInt16LE(999);
      state.writeUInt16LE(999, 8);
    }
    const commands = seed ? [[19,0], [19,1], [20,1], [21,1], [21,0], [21,0], [0,0], [0,256], [5,256], [5,1], [5,1]] :
      [[0,0], [1,0], [1,0], [2,0], [2,1], [2,1], [0,1], [0,1], [0,0], [3,0], [3,1]];
    for (const [index, [freq, slope]] of commands.entries()) {
      const input = Array.from({ length: 48 }, (_, i) => index === 1 ? Number(i === 0) : index === 2 ? 0 :
        f(((37 * i + 3 * index) % 89 - 44) / 47));
      const events = [boundary(RUN, RETURN, SP, src, dst)];
      frame(events, SP, outer, true);
      events.push(boundary(UPDATE, LINK, LOCAL));
      frame(events, LOCAL, inner, true);
      update(events, state, freq, slope, table);
      frame(events, LOCAL, inner, false);
      const output = processBlock(events, state, src, dst, input);
      frame(events, SP, outer, false);
      events.push(poison(FREQ - 4, 4), half(freq), half(slope), poison(SLOPE + 2, 4),
        poison(STATE - 8, 8), state, poison(STATE + 96, 104));
      for (const at of [X, Y]) events.push(poison(at - 8, 8), words(...(at === src ? input : output).map(bits)), poison(at + 192, 8));
      events.push(poison(SP - 440, 8), poison(SP + 4, 8));
      yield Buffer.concat(events);
    }
  }
}

export function syntheticRxLowCutReport(): Buffer {
  return Buffer.concat([synthetic, ...lowCutBlocks(synthetic)]);
}

export function checkRxLowCut(bytes: Uint8Array): Record<string, number> {
  const table = Buffer.from(bytes.subarray(0, 12));
  const offline = table.equals(synthetic);
  if (!offline && createHash("sha256").update(table).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected RX Low-Cut tangent coefficients");
  }
  let offset = table.length, block = 0;
  for (const expected of lowCutBlocks(table)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`RX Low-Cut block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("extra RX Low-Cut data");
  return offline ? { syntheticBlocks: block, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: block };
}
