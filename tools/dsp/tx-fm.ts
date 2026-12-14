// DSP 02-05 mode-6 samples, starting after dispatch and any pre-emphasis.
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x118120cc, LINK = 0x11815c48, STEP_LINK = 0x1181224c;
const SP = 0x11835d20 - 24, LOCAL = SP - 56, STORE = 0x80000000;
const DEV = 0x118320bc, CACHE = 0x11835dcc, GAIN = CACHE + 4, INCREMENT = CACHE + 8, PHASE = CACHE + 12;
const X = 0x11825f20, Y = 0x11825fa0, Z = 0x11826020;
const f = Math.fround;

function boundary(pc: number, ...registers: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...registers)]);
}

function access(address: number, data: Buffer): Buffer {
  return Buffer.concat([words(address), Buffer.of(data.length), data]);
}

function half(n: number): Buffer {
  return words(n).subarray(0, 2);
}

export function* txFmTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    const poison = (at: number, length: number) =>
      Buffer.from(Array.from({ length }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
    const reg = (offset: number) => seed ? seed ^ offset : 0;
    const saved = [reg(0x1008), LINK];
    for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
    saved.push(0x11835d28);
    const slots: [number, Buffer][] = [];
    for (let i = 0; i < saved.length; i += 2) slots.push([SP - 48 + 4 * i, words(...saved.slice(i, i + 2))]);

    const [src, dst, a6] = seed ? [Z, X, Y] : [X, Z, Z];
    const commands = seed ? [220, 476, 476, -1024] : [0, 220, 220, 0];
    // The second sequence starts with a cache hit but a deliberately unrelated gain and increment.
    let cached = commands[0], gain = seed ? -7.5 : 0, increment = seed ? 0.25 : 0, phase = seed ? 0.625 : 0;
    for (const [block, dev] of commands.entries()) {
      const events = [boundary(ENTRY, LINK, SP, src, dst, a6), boundary(0x11817380, ENTRY + 4, SP, LINK)];
      for (const [addr, data] of slots.toReversed()) events.push(access(STORE | addr, data));
      events.push(access(CACHE, half(cached)), access(DEV, half(dev)));
      if (cached !== dev) {
        cached = dev;
        gain = f(dev * f(500 / 17));
        increment = f(f(gain * f(1 / 96000)) * f(2 * Math.PI));
        events.push(access(DEV, half(dev)), access(STORE | CACHE, half(dev)),
          access(STORE | GAIN, words(bits(gain))), access(STORE | INCREMENT, words(bits(increment))));
      }
      events.push(access(INCREMENT, words(bits(increment))));
      const inputs = [], outputs = [];
      for (let i = 0; i < 32; i++) {
        const x = block === 2 ? 0 : f(((17 * i + 3) % 67 - 33) / 37);
        inputs.push(bits(x));
        events.push(access(src + 4 * i, words(bits(x))), access(INCREMENT, words(bits(increment))));
        const step = f(f(Math.PI / 2) + f(f(f(1.4) * x) * increment));
        const [next, carrier] = ncoStepEvents(events, "cosine", PHASE, phase, step, STEP_LINK, LOCAL);
        phase = next;
        const sample = bits(carrier * f(0.07315));
        outputs.push(sample);
        events.push(access(STORE | (dst + 4 * i), words(sample)));
      }
      events.push(boundary(0x11817360, 0x1181226c, LOCAL, STEP_LINK));
      for (const slot of slots) events.push(access(...slot));
      events.push(boundary(LINK, ...saved),
        poison(X - 8, 8), words(...(seed ? outputs : inputs)), poison(Y, 128),
        words(...(seed ? inputs : outputs)), poison(Z + 128, 8),
        poison(DEV - 4, 4), half(dev), poison(DEV + 2, 6),
        poison(CACHE - 12, 12), half(cached), poison(CACHE + 2, 2),
        words(bits(gain), bits(increment), bits(phase)), poison(PHASE + 4, 4),
        poison(LOCAL - 8, 8), poison(SP + 4, 8));
      yield Buffer.concat(events);
    }
  }
}

export function checkTxFm(bytes: Uint8Array): void {
  let offset = 0, block = 0;
  for (const expected of txFmTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`TX FM block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final TX FM block");
}
