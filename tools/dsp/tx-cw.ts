// DSP 02-05 CW sample entry with linked setup and cosine steps, not TX dispatch.
import { ncoStepEvents } from "./nco-math.ts";
import { bits, value, words } from "./words.ts";

const RUN = 0x11816470, SETUP = 0x11816400, SETUP_LINK = 0x11816492, STEP_LINK = 0x118164b4;
const STACK = 0x11835d20, SP = STACK - 56, RETURN = 0x11800000, STORE = 0x80000000;
const SHIFT = 0x118320be, CACHE = 0x11835e80, INCREMENT = CACHE + 8, PHASE = CACHE + 12;
const BUFFERS = [0x118270a0, 0x118276a0, 0x11827ca0];
const SHIFTS = [186, -70, -70, 70, 0, 2399, 2400, 2401, -7199, -7200, -7201];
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

function* cwSequence(seed: number, rejected: boolean): Generator<Buffer> {
  const fill = (base: number, count: number) => words(...Array.from({ length: count }, (_, i) => seed ^ (base + 4 * i)));
  const command = fill(SHIFT - 2, 2);
  const state = fill(CACHE - 4, 6);
  const frame = fill(STACK - 64, 18);
  const banks = BUFFERS.map(addr => fill(addr - 4, 34));
  const snapshot = () => Buffer.concat([command, state, frame, ...banks]);
  state.writeInt16LE(rejected ? -70 : 186, 4);
  state.writeFloatLE(seed ? 7.75 : -3.25, 8);
  const invalid = seed ? value(bits(2 * Math.PI) + 1) : -0.5;
  state.writeFloatLE(rejected ? invalid : seed ? 0.5 : 0.25, 12);
  state.writeFloatLE(seed ? 6 : 1, 16);

  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const saved = [reg(0x1008), RETURN];
  for (const low of [0x28, 0x1028, 0x30, 0x1030, 0x38]) saved.push(reg(low), reg(low + 4));
  saved.push(0x11835d28);
  const slots: [number, Buffer][] = [];
  for (let i = 0; i < saved.length; i += 2) slots.push([STACK - 48 + 4 * i, words(...saved.slice(i, i + 2))]);

  let bank = (Number(seed !== 0) + (rejected ? SHIFTS.length : 0)) % 3;
  for (const shift of rejected ? [-70] : SHIFTS) {
    command.writeInt16LE(shift, 2);
    const events = [
      snapshot(), boundary(RUN, RETURN, STACK, BUFFERS[bank], BUFFERS[(bank + 1) % 3], BUFFERS[(bank + 2) % 3]),
      boundary(0x11817380, RUN + 4, STACK, RETURN),
    ];
    for (const [addr, pair] of slots.toReversed()) events.push(access(STORE | addr, pair));
    frame.set(words(...saved), 16);
    const cached = state.readInt16LE(4);
    events.push(access(SHIFT, half(shift)), access(CACHE, half(cached)));
    if (shift !== cached) {
      const carrier = 10 * shift;
      const turns = f((24000 - carrier) * f(1 / 96000));
      const step = f((turns + turns) * f(Math.PI));
      events.push(
        boundary(SETUP, SETUP_LINK, SP), access(SHIFT, half(shift)),
        access(STORE | PHASE, words(0)), access(STORE | CACHE, half(shift)),
        access(STORE | (CACHE + 4), words(bits(carrier))),
        // The increment store retires after the caller resumes.
        boundary(SETUP_LINK, SETUP_LINK, SP), access(STORE | INCREMENT, words(bits(step))),
      );
      state.writeInt16LE(shift, 4);
      state.set(words(bits(carrier), bits(step), 0), 8);
    }
    const step = state.readFloatLE(12);
    let phase = state.readFloatLE(16);
    for (let i = 0; i < 32; i++) {
      events.push(access(INCREMENT, words(bits(step))));
      const [next, sample] = ncoStepEvents(events, "cosine", PHASE, phase, step, STEP_LINK, SP);
      phase = next;
      const output = words(bits(sample * f(0.03)));
      events.push(access(STORE | (BUFFERS[bank] + i * 4), output));
      banks[bank].set(output, 4 + i * 4);
    }
    state.writeFloatLE(phase, 16);
    frame.writeUInt32LE(STEP_LINK, 8);
    events.push(boundary(0x11817360, 0x118164cc, SP, STEP_LINK));
    for (const slot of slots) events.push(access(...slot));
    events.push(boundary(RETURN, ...saved), snapshot());
    yield Buffer.concat(events);
    bank = (bank + 1) % 3;
  }
}

export function* txCwTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    yield* cwSequence(seed, false);
    yield* cwSequence(seed, true);
  }
}

export function checkTxCw(bytes: Uint8Array): void {
  let offset = 0, block = 0;
  for (const expected of txCwTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`CW carrier block ${block} mismatch`);
    offset = end;
    block++;
  }
  if (offset !== bytes.length) throw new Error("unexpected data after final CW carrier block");
}
