// DSP 02-05 RX cut filter reports share frames, command accesses and 48-sample transfers.
import { createHash } from "node:crypto";
import { biquad48, pair } from "./biquad.ts";
import { tangentTerms } from "./rts-tangent.ts";
import { bits, words } from "./words.ts";

const RETURN = 0x11800000, X = 0x118270a0, Y = X + 256;
const SP = 0x11835d20, LOCAL = SP - 256, TEMP = LOCAL + 8, MATH = LOCAL - 56;
const LOW = 0x118330a8, HIGH = LOW + 96;
const STORE = 0x80000000, f = Math.fround;
const STOCK_SHA256 = "36e9df01849e69e275fcee09d88287480c7bde092886e6e87a02b6e3a0df7b40";
const synthetic = words(bits(-2 / 21), bits(1 / 105), bits(-3 / 7));

type Commands = [freq: number, slope: number][];
type Calculation = {
  scale: number;
  write(offset: number, x: number, y?: number): void;
  divide(link: number, x: number, y: number): number;
  tangent(link: number, x: number): number;
};

export interface CutPath {
  name: "Low-Cut" | "High-Cut";
  state: number;
  freq: number;
  run: number;
  saveLink: number;
  update: number;
  link: number;
  init: number;
  exit: number;
  sections: [number, number];
  boot: Commands;
  seeded: Commands;
  scale(code: number): number;
  calculate(trial: Calculation): void;
}

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

function half(word: number): Buffer {
  return words(word).subarray(0, 2);
}

function access(at: number, data: Buffer): Buffer {
  return Buffer.concat([words(at), Buffer.of(data.length), data]);
}

function frame(cut: CutPath, events: Buffer[], sp: number, saved: number[], push: boolean) {
  const outer = sp === SP;
  const slots: Buffer[] = [];
  for (let i = 0; i < saved.length; i += 2) {
    slots.push(access((push ? STORE : 0) | (sp - 48 + 4 * i), words(...saved.slice(i, i + 2))));
  }
  if (push) events.push(boundary(0x11817380, outer ? cut.saveLink : cut.update + 4, sp, saved[1]), ...slots.reverse());
  else events.push(boundary(0x11817360, outer ? cut.exit : cut.init, sp - 56), ...slots, boundary(saved[1], ...saved));
}

function update(cut: CutPath, events: Buffer[], state: Buffer, freq: number, slope: number, table: Buffer) {
  const cached = state.readUInt16LE(), oldSlope = state.readUInt16LE(8);
  events.push(access(cut.freq, half(freq)), access(cut.state, half(cached)));
  if (cached === freq) {
    events.push(access(cut.state + 8, half(oldSlope)), access(cut.freq + 2, half(slope)));
    if (oldSlope === slope) return;
  }
  events.push(access(cut.freq, half(freq)), access(cut.freq + 2, half(slope)), access(STORE | cut.state, half(freq)),
    access(cut.state, half(freq)), access(STORE | (cut.state + 8), half(slope)));
  state.writeUInt16LE(freq);
  state.writeUInt16LE(slope, 8);
  const scale = freq === 0 ? 0 : cut.scale(freq);
  function write(offset: number, a: number, b?: number) {
    const at = STORE | (cut.state + offset);
    state.writeFloatLE(a, offset);
    if (b === undefined) events.push(access(at, words(bits(a))));
    else {
      state.writeFloatLE(b, offset + 4);
      events.push(pair(at, a, b));
    }
  }
  function divide(link: number, a: number, b: number, sp = MATH): number {
    const result = f(a / b);
    events.push(boundary(0x11810660, link, sp, bits(a), bits(b)), boundary(link, link, sp, bits(result)));
    return result;
  }
  function tangent(link: number, x: number): number {
    events.push(boundary(0x11813fe0, link, MATH, bits(x)));
    // These positive inputs need at most one fold. High-Cut also records the
    // inner division and its link, before the odd path negates the quotient.
    const fold = Math.trunc(f(f(x * f(2 / Math.PI)) + 0.5));
    const high = 1.5703125, low = f(Math.PI / 2 - high), limit = f(Math.PI / 4);
    const raw = f(f(x - fold * high) - fold * low);
    const residue = Math.min(limit, Math.max(-limit, raw));
    const { p, q } = tangentTerms(residue, [table.readFloatLE(), table.readFloatLE(4), table.readFloatLE(8)]);
    const t = cut.state === LOW ? f(p / q) :
      fold ? -divide(0x11814184, q, p, MATH - 48) : divide(0x118141cc, p, q, MATH - 48);
    events.push(boundary(link, link, MATH, bits(t)));
    return t;
  }
  write(4, scale);
  if (scale) {
    for (const offset of [24, 32, 40]) write(offset, 0, 0);
    cut.calculate({ scale, write, divide, tangent });
  }
  state.writeUInt16LE(Number(scale !== 0), 10);
  events.push(access(STORE | (cut.state + 10), half(state.readUInt16LE(10))));
}

function processBlock(cut: CutPath, events: Buffer[], state: Buffer, src: number, dst: number, input: number[]) {
  const read = (offset: number) => state.readFloatLE(offset);
  const slope = state.readUInt16LE(8);
  events.push(access(cut.state + 8, half(slope)));
  let output = input;
  if (slope === 0) {
    // Same read order, opposite input assignments on the seeded, unequal pair.
    const [current, previous] = cut.state === HIGH ? [12, 16] : [16, 12];
    const coefficients = [20, 12, 16].map(offset => access(cut.state + offset, words(bits(read(offset)))));
    const history = () => pair(cut.state + 24, read(24), read(28));
    events.push(history(), ...coefficients);
    output = input.map((x, i) => {
      const sample = access(src + 4 * i, words(bits(x)));
      const feed = f(f(read(previous) * read(24)) + f(read(current) * x));
      const y = f(feed + f(read(20) * read(28)));
      const at = dst + 4 * i;
      events.push(history(), sample, sample, access(STORE | at, words(bits(y))),
        access(STORE | (cut.state + 24), words(bits(x))), access(at, words(bits(y))), ...coefficients,
        access(STORE | (cut.state + 28), words(bits(y))));
      state.writeFloatLE(x, 24);
      state.writeFloatLE(y, 28);
      return y;
    });
  } else {
    for (const [i, link] of cut.sections.entries()) {
      const b = 48 + 12 * i, a = 72 + 8 * i, h = 24 + 8 * i;
      const io = { events, src: i ? TEMP : src, dst: i ? dst : TEMP, bp: cut.state + b, ap: cut.state + a, hp: cut.state + h };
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
  events.push(access(cut.state + 10, half(gate)));
  if (gate) return output;
  // Bypass copies over the filtered destination without undoing the history writes.
  const transfer = (base: number, i: number) => pair(base + 4 * i, input[i], input[i + 1]);
  for (let i = 0; i <= 48; i += 4) {
    if (i < 48) events.push(transfer(src, i + 2), transfer(src, i));
    if (i) events.push(transfer(STORE | dst, i - 4), transfer(STORE | dst, i - 2));
  }
  return input;
}

export function* cutBlocks(cut: CutPath, table: Buffer): Generator<Buffer> {
  if (table.length !== 12) throw new Error("expected three RX cut tangent coefficients");
  for (const seed of [0, 0x5a5a5a5a]) {
    const poison = (at: number, n: number) => Buffer.from(Array.from({ length: n }, (_, i) => 0x80 | (seed ^ (at + i))));
    const state = seed ? poison(cut.state, 96) : Buffer.alloc(96);
    const [src, dst] = seed ? [Y, X] : [X, Y];
    const outer = [0x1008, 0, 40, 44, 0x1028, 0x102c, 48, 52, 0x1030, 0x1034, 56, 60].map(n => seed ? seed ^ n : 0);
    outer[1] = RETURN;
    outer.push(0x11835d28);
    const inner = outer.slice();
    inner[1] = cut.link;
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
    const commands = seed ? cut.seeded : cut.boot;
    for (const [index, [freq, slope]] of commands.entries()) {
      const input = Array.from({ length: 48 }, (_, i) => index === 1 ? Number(i === 0) : index === 2 ? 0 :
        f(((37 * i + 3 * index) % 89 - 44) / 47));
      const events = [boundary(cut.run, RETURN, SP, src, dst)];
      frame(cut, events, SP, outer, true);
      events.push(boundary(cut.update, cut.link, LOCAL));
      frame(cut, events, LOCAL, inner, true);
      update(cut, events, state, freq, slope, table);
      frame(cut, events, LOCAL, inner, false);
      const output = processBlock(cut, events, state, src, dst, input);
      frame(cut, events, SP, outer, false);
      events.push(poison(cut.freq - 4, 4), half(freq), half(slope), poison(cut.freq + 4, 4),
        poison(LOW - 8, 8 + cut.state - LOW), state, poison(cut.state + 96, 8 + HIGH - cut.state));
      for (const at of [X, Y]) events.push(poison(at - 8, 8), words(...(at === src ? input : output).map(bits)), poison(at + 192, 8));
      events.push(poison(SP - 440, 8), poison(SP + 4, 8));
      yield Buffer.concat(events);
    }
  }
}

export function syntheticCutReport(cut: CutPath): Buffer {
  return Buffer.concat([synthetic, ...cutBlocks(cut, synthetic)]);
}

export function checkCut(cut: CutPath, bytes: Uint8Array): Record<string, number> {
  const table = Buffer.from(bytes.subarray(0, 12));
  const offline = table.equals(synthetic);
  if (!offline && createHash("sha256").update(table).digest("hex") !== STOCK_SHA256) {
    throw new Error(`unexpected RX ${cut.name} tangent coefficients`);
  }
  let offset = table.length, block = 0;
  for (const expected of cutBlocks(cut, table)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`RX ${cut.name} block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error(`extra RX ${cut.name} data`);
  return offline ? { syntheticBlocks: block, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: block };
}
