// DSP 02-05 AM sample entry, including the DC, cosine and five biquad calls.
import { createHash } from "node:crypto";
import { biquadEvents, pair } from "./biquad.ts";
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x11814980, LINK = 0x11815c60, SP = 0x11835d20 - 24, STORE = 0x80000000;
const LOCAL = SP - 56 - 264, LOW = LOCAL + 8, HIGH = LOCAL + 136;
const INPUT = 0x11825f20, MIDDLE = 0x11825fa0, OUTPUT = 0x11826020;
const DC = 0x11833428, PHASE = 0x11835ed0, DC_LINK = 0x118149d6, NCO_LINK = 0x118149e4;
const NUM = 0x11832af0, DEN = 0x11832b30, HISTORY = 0x11831068;
const LINKS = [0x11814a58, 0x11814a74, 0x11814a94, 0x11814ab8, 0x11814ae0];
const f = Math.fround;

// The prefix is the 60-byte numerator record followed by the 40-byte denominator
// record, without alignment padding. The only accepted synthetic prefix is five unit delays.
const STOCK_SHA256 = "e5e1c8976fa0e0ea23a6eaf7cba0d7c1b825506fc7ce427b70a3103bafcba789";
const UNIT_DELAYS = Buffer.concat([...Array<Buffer>(5).fill(words(0, bits(1), 0)), Buffer.alloc(40)]);

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

function cascade(events: Buffer[], tables: Buffer, history: number[], mixed: number[]): number[] {
  let x = mixed, src = LOW;
  for (const [j, link] of LINKS.entries()) {
    const dst = j === 4 ? OUTPUT : j % 2 ? LOW : HIGH;
    const bp = NUM + 12 * j, ap = DEN + 8 * j, hp = HISTORY + 8 * j;
    const b = [0, 4, 8].map(i => tables.readFloatLE(12 * j + i));
    const a = [0, 4].map(i => tables.readFloatLE(60 + 8 * j + i));
    if (dst === OUTPUT) events.push(access(LOCAL + 264, OUTPUT));
    const { output, next0, next1 } = biquadEvents(events, { link, sp: LOCAL, src, bp, ap, hp, dst },
      x, b, a, history.slice(2 * j, 2 * j + 2));
    history[2 * j] = next0;
    history[2 * j + 1] = next1;
    x = output;
    src = dst;
  }
  return x;
}

function* txAmBlocks(tables: Buffer): Generator<Buffer> {
  // Only the last silent block inherits state from the preceding signed input.
  for (const [seed, blocks] of [[0, [true]], [0, [false]], [0x5a5a5a5a, [false, true]]] as const) {
    let lastInput = seed ? 0.125 : 0, lastOutput = seed ? -0.375 : 0, phase = seed ? 0.625 : 0;
    const history = Array.from({ length: 10 }, (_, i) => seed ? (-1) ** i * (i + 1) / 1024 : 0);
    const poison = (at: number, size: number) =>
      Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
    const guard = (at: number, data: Buffer, size = 8) =>
      Buffer.concat([poison(at - size, size), data, poison(at + data.length, size)]);
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [reg(0x1008), LINK];
    for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
    saved.push(0x11835d28);
    for (const silent of blocks) {
      const events = [boundary(ENTRY, LINK, SP, INPUT, OUTPUT), boundary(0x11817380, ENTRY + 4, SP, LINK)];
      for (let i = 12; i >= 0; i -= 2) events.push(access(STORE | (SP - 48 + 4 * i), ...saved.slice(i, i + 2)));
      events.push(access(STORE | (LOCAL + 264), OUTPUT));
      const inputs = Array.from({ length: 32 }, (_, i) => silent ? 0 : f(((17 * i + 3) % 67 - 33) / 83));
      const mixed = [];
      for (const [i, x] of inputs.entries()) {
        events.push(access(INPUT + 4 * i, bits(x)), boundary(0x11811a70, DC_LINK, LOCAL, bits(x), DC),
          pair(DC, lastInput, lastOutput));
        lastOutput = f(f(x + f(f(0.999) * lastOutput)) - lastInput);
        lastInput = x;
        events.push(pair(STORE | DC, x, lastOutput), access(DC + 4, bits(lastOutput)),
          boundary(DC_LINK, DC_LINK, LOCAL, bits(lastOutput)));
        const [next, carrier] = ncoStepEvents(events, "cosine", PHASE, phase, f(Math.PI / 2), NCO_LINK, LOCAL);
        phase = next;
        const envelope = f(1 + f(f(6.23) * lastOutput));
        const sample = f(f(carrier * envelope) * f(0.02));
        events.push(access(STORE | (LOW + 4 * i), bits(sample)));
        mixed.push(sample);
      }
      const output = cascade(events, tables, history, mixed);
      events.push(boundary(0x11817360, 0x11814ae8, SP - 56));
      for (let i = 0; i < 13; i += 2) events.push(access(SP - 48 + 4 * i, ...saved.slice(i, i + 2)));
      events.push(boundary(LINK, ...saved),
        guard(INPUT, Buffer.concat([words(...inputs.map(bits)), poison(MIDDLE, 128), words(...output.map(bits))])),
        guard(DC, words(bits(lastInput), bits(lastOutput))), guard(PHASE, words(bits(phase)), 4),
        guard(HISTORY, words(...history.map(bits))), poison(LOCAL - 8, 8), poison(SP + 4, 8));
      yield Buffer.concat(events);
    }
  }
}

export function syntheticTxAmReport({ firstSectionFeedback = false } = {}): Buffer {
  const tables = Buffer.from(UNIT_DELAYS);
  if (firstSectionFeedback) tables.writeFloatLE(0.5, 60);
  return Buffer.concat([tables, ...txAmBlocks(tables)]);
}

export function checkTxAm(bytes: Uint8Array): Record<string, number> {
  const tables = Buffer.from(bytes.subarray(0, 100));
  const synthetic = tables.equals(UNIT_DELAYS);
  if (!synthetic && createHash("sha256").update(tables).digest("hex") !== STOCK_SHA256) {
    throw new Error("unexpected TX AM coefficients");
  }
  let offset = tables.length, block = 0;
  for (const expected of txAmBlocks(tables)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`TX AM block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final TX AM block");
  return synthetic ? { syntheticBlocks: block, stockBlocks: 0 } : { syntheticBlocks: 0, stockBlocks: block };
}
