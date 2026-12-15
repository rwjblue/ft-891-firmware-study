// DSP 02-05: one supplied four-word block, not the downstream FM modulator.
import { createHash } from "node:crypto";
import { biquadEvents } from "./biquad.ts";
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x11812058, LINK = 0x1180ba60, SP = 0x11835d20 - 384, BLOCK = SP + 264;
const SUBTONE = 0x11816014, SUBTONE_LINK = 0x11812094, STEP_LINK = 0x118160cc;
const LOCAL = SP - 8, INNER = LOCAL - 56, STORE = 0x80000000;
const COMMAND = 0x118320ba, STATE = 0x11833410, VALUES = 0x1181e894;
const NUM = 0x118331c8, HISTORY = 0x11833208, LINKS = [0x1181208e, 0x118120c0];
const f = Math.fround, SCALE = f(f(2 * Math.PI) / 12000);

// Four packed .cinit records and the 50 nonzero selector words. The offline
// control pairs a feedback section with a unit delay and a synthetic ramp.
const STOCK_SHA256 = "f77b79ace602c2ad40a6186267c427f6f5cee2f07b28dd9f9a1a911804586964";
const SYNTHETIC = words(...[
  .5, .25, -.125, -.5, .25, 0, 1, 0, 0, 0,
  ...Array.from({ length: 50 }, (_, i) => 7 * (i + 1) + .125),
].map(bits));

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

function half(address: number, word: number): Buffer {
  return Buffer.concat([words(address), Buffer.of(2), words(word).subarray(0, 2)]);
}

function frame(events: Buffer[], saved: number[], push: boolean): void {
  events.push(push ? boundary(0x11817380, SUBTONE + 4, LOCAL, SUBTONE_LINK) : boundary(0x11817360, 0x11816100, INNER));
  for (let i = 0; i <= 12; i += 2) {
    const slot = push ? 12 - i : i;
    events.push(access((push ? STORE : 0) | (LOCAL - 48 + 4 * slot), ...saved.slice(slot, slot + 2)));
  }
  if (!push) events.push(boundary(SUBTONE_LINK, ...saved));
}

type Trial = [command: number, silent: boolean];

function* sequence(tables: Buffer, seed: number, gate: number, cached: number, trials: Trial[], address = BLOCK): Generator<Buffer> {
  const sections = LINKS.map((link, i) => {
    const bp = NUM + 32 * i, hp = HISTORY + 8 * i;
    const call = { link, sp: LOCAL, src: address, bp, ap: bp + 16, hp, dst: address };
    const b = [0, 4, 8].map(offset => tables.readFloatLE(20 * i + offset));
    const a = [12, 16].map(offset => tables.readFloatLE(20 * i + offset));
    const state = seed ? [(2 * i + 1) / 64, -(2 * i + 2) / 64] : [0, 0];
    return { call, b, a, state };
  });
  function section(events: Buffer[], index: number, x: number[]): number[] {
    const { call, b, a, state } = sections[index];
    const { output, next0, next1 } = biquadEvents(events, call, x, b, a, state);
    sections[index].state = [next0, next1];
    return output;
  }
  const poison = (at: number, n: number) =>
    Buffer.from(Array.from({ length: n }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
  const guard = (at: number, data: Buffer, before = 8, after = 8) =>
    Buffer.concat([poison(at - before, before), data, poison(at + data.length, after)]);
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  // B2 at each return contains that section's second numerator coefficient.
  const saved = [bits(sections[1].b[1]), LINK];
  for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
  saved.push(0x11835d28);
  const inner = [bits(sections[0].b[1]), SUBTONE_LINK, address, LINK, ...saved.slice(4)];
  let phase = seed ? f(Math.PI / 2) : 0, step = phase;
  for (const [command, silent] of trials) {
    const events = [boundary(ENTRY, LINK, SP, address), access(STORE | SP, saved[3]), access(STORE | (SP - 4), saved[2])];
    const x = section(events, 0, silent ? [0, 0, 0, 0] : [.5, -.25, .125, -.0625]);
    events.push(boundary(SUBTONE, SUBTONE_LINK, LOCAL, address));
    frame(events, inner, true);
    events.push(half(COMMAND, command), half(STATE + 2, cached));
    if (command === cached) {
      events.push(half(STATE, gate));
    } else {
      cached = command;
      gate = Number(command !== 0);
      events.push(half(COMMAND, command), half(STORE | (STATE + 2), cached));
      if (gate) {
        const offset = (command - 1) * 4;
        const value = tables.readFloatLE(40 + offset);
        phase = 0;
        step = f(value * SCALE);
        events.push(access(VALUES + offset, bits(value)), access(STORE | (STATE + 4), 0), access(STORE | (STATE + 8), bits(step)));
      }
      events.push(half(STORE | STATE, gate));
    }
    if (gate) {
      for (const [i, sample] of x.entries()) {
        events.push(access(STATE + 8, bits(step)));
        const [next, cosine] = ncoStepEvents(events, "cosine", STATE + 4, phase, step, STEP_LINK, INNER);
        phase = next;
        const at = address + 4 * i, sum = f(sample + f(f(.005) * cosine));
        x[i] = f(f(.9) * sum);
        events.push(access(at, bits(sample)), access(STORE | at, bits(sum)), access(STORE | at, bits(x[i])));
      }
    }
    frame(events, inner, false);
    const output = section(events, 1, x), offset = address - BLOCK;
    events.push(access(SP - 4, saved[2]), access(SP, saved[3]), boundary(LINK, ...saved),
      guard(address, words(...output.map(bits)), 8 + offset, 24 - offset),
      guard(COMMAND, words(command).subarray(0, 2), 2, 4),
      guard(STATE, words(gate | (cached << 16), bits(phase), bits(step))),
      guard(HISTORY, words(...sections.flatMap(s => s.state.map(bits)))), poison(INNER - 8, 8), poison(SP + 4, 8));
    yield Buffer.concat(events);
  }
}

function* blocks(tables: Buffer): Generator<Buffer> {
  yield* sequence(tables, 0, 0, 0, [0, 3, 3, 0, 0].map(command => [command, true]));
  const seed = 0x5a5a5a5a;
  const held: Trial[] = [[3, false], [3, false], [0, true], [0, false]];
  for (let command = 1; command <= 50; command++) held.push([command, false]);
  yield* sequence(tables, seed, 1, 3, held);
  yield* sequence(tables, seed, 0, 3, [[3, false]]);
  yield* sequence(tables, seed, 1, 0, [[0, false]]);
  yield* sequence(tables, seed, 1, 3, [[3, false]], BLOCK + 16);
}

export function syntheticTxFmSubtoneReport(flippedPrefixOffset?: number): Buffer {
  const tables = Buffer.from(SYNTHETIC);
  if (flippedPrefixOffset !== undefined) tables[flippedPrefixOffset] ^= 1;
  return Buffer.concat([tables, ...blocks(tables)]);
}

export function checkTxFmSubtone(bytes: Uint8Array): Record<string, number> {
  const tables = Buffer.from(bytes.subarray(0, SYNTHETIC.length));
  const synthetic = tables.equals(SYNTHETIC);
  if (!synthetic && createHash("sha256").update(tables).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected TX FM subtone tables");
  }
  let offset = tables.length, block = 0;
  for (const expected of blocks(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`TX FM subtone block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final TX FM subtone block");
  return synthetic ? { syntheticBlocks: block, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: block };
}
