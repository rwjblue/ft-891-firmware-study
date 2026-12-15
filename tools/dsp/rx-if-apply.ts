// DSP 02-05: one in-place RX IF application block with supplied coefficients and controls.
import { biquad32 } from "./biquad.ts";
import { ncoStepEvents } from "./nco-math.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x118032d8, RETURN = 0x11800000, SP = 0x11835d20, STORE = 0x80000000;
const OUTER_SP = SP - 368, INNER_SP = OUTER_SP - 320;
const POST_B = 0x11830f68, POST_A = 0x11830fd8, POST_HISTORY = 0x11831020;
const STATE = 0x1182db8c, DEN = [0x11830400, 0x11830500];
const REF = 0x1182d040, OFFSET = 0x1182d060, COMMAND = 0x1183208e;
const CONTROL = 0x11835df0, REF_PTR = CONTROL + 4, OFFSET_PTR = CONTROL + 8;
const CACHE = CONTROL + 12, SHIFT = CONTROL + 16, READY = CONTROL + 22;
const f = Math.fround, SCALE = f(10 ** (17 / 20));
const LINKS = [
  [0x11803320, 0x1180334c, 0x1180336c, 0x11803390, 0x118033b8, 0x118033e4, 0x1180340c, 0x11803438, 0x11803458],
  [0x118035c8, 0x118035e8, 0x1180360c, 0x1180362c, 0x11803650, 0x11803674, 0x11803698, 0x118036b8, 0x118036d8],
];

// Register seed, section counts, active mode, cached width, ready, cached shift, commands on successive blocks.
const TRIALS = [
  [0, [1, 2], 0, 3, 0, 0, [0]], [0, [1, 2], 7, 4, 0, 0, [-32768, -32768]],
  [0, [0, 0], 1, 0, 1, 0, [0]], [1, [2, 1], 9, 6, 0, -1, [32767]],
  [1, [1, 2], 2, 3, 0x100, 0, [0, 5, 5]], [1, [12, 24], 4, 6, 0xffff, 249, [-7, -7]],
] as const;

function boundary(pc: number, ...regs: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...regs)]);
}

function access(at: number, value: number, size = 4): Buffer {
  return Buffer.concat([words(at), Buffer.of(size), words(value).subarray(0, size)]);
}

function floatWords(values: readonly number[]): Buffer {
  return words(...values.map(bits));
}

type Samples = { at: number; values: number[] };

function section(events: Buffer[], input: Samples, dst: number, sp: number, link: number,
  bp: number, ap: number, hp: number, numerator: number[], denominator: number[], history: number[]) {
  events.push(boundary(0x11811aa8, link, sp, input.at, bp, ap, hp, dst, 32), floatWords(input.values));
  const [values, saved] = biquad32(input.values, numerator, denominator, history);
  return { samples: { at: dst, values }, saved };
}

function fixedBank(events: Buffer[], samples: Samples, input: number, post: Buffer, pass: 0 | 1): Samples {
  for (const [j, link] of LINKS[pass].entries()) {
    const b = 4 + 12 * j, a = POST_A - POST_B + 4 + 8 * j;
    const h = POST_HISTORY - POST_B + 4 + 72 * pass + 8 * j;
    const dest = j === 8 ? input : OUTER_SP + 8 + 128 * (j % 2);
    const { samples: filtered, saved } = section(events, samples, dest, OUTER_SP, link,
      POST_B + 12 * j, POST_A + 8 * j, POST_HISTORY + 72 * pass + 8 * j,
      [0, 4, 8].map(n => post.readFloatLE(b + n)), [0, 4].map(n => post.readFloatLE(a + n)),
      [0, 4].map(n => post.readFloatLE(h + n)));
    floatWords(saved).copy(post, h);
    if (pass === 0 && j === 8) {
      // This store drains into the shift window after the ninth call returns.
      events.push(access(STORE | (POST_HISTORY + 68), bits(saved[1])));
    }
    samples = filtered;
  }
  return samples;
}

function updateShift(events: Buffer[], state: Buffer, control: Buffer, tables: Buffer, command: number, ready: number) {
  const cached = control.readInt16LE(CACHE - CONTROL);
  events.push(access(COMMAND, command, 2), access(CACHE, cached, 2));
  if (command !== cached) {
    const mode = state.readUInt16LE(0), slot = 2 + 2 * mode, width = state.readInt16LE(slot);
    const ref = tables.readFloatLE(4 + 4 * width), offset = tables.readFloatLE(36 + 4 * width);
    const shift = f(10 * command);
    const step = f(f(f(f(ref - offset) + shift) * f(1 / 96000)) * f(2 * Math.PI));
    events.push(access(REF_PTR, REF), access(COMMAND, command, 2), access(STATE, mode, 2),
      access(STATE + slot, width, 2), access(STATE, mode, 2), access(STORE | SHIFT, bits(shift)),
      access(REF + 4 * width, bits(ref)), access(OFFSET_PTR, OFFSET), access(STORE | (STATE + 2004), bits(ref)),
      access(STORE | (STATE + 2000), bits(ref)), access(STATE + slot, width, 2), access(OFFSET + 4 * width, bits(offset)),
      access(STORE | CACHE, command, 2), access(STORE | (STATE + 2008), bits(step)));
    control.writeInt16LE(command, CACHE - CONTROL);
    control.writeFloatLE(shift, SHIFT - CONTROL);
    floatWords([ref, ref, step]).copy(state, 2000);
  }
  events.push(access(READY, ready, 2));
  return Number(command !== cached);
}

function linkedCascade(events: Buffer[], input: Samples, state: Buffer, den: Buffer[], counts: readonly number[]): Samples {
  events.push(boundary(0x11802fa8, 0x118035a8, OUTER_SP, STATE, input.at, input.at));
  const low = INNER_SP + 8, high = low + 128;
  let block = input;
  for (const [pass, stepAt] of [28, 1016, 2008].entries()) {
    const link = [0x11802fd4, 0x118030d8, 0x118032a0][pass];
    const step = state.readFloatLE(stepAt);
    let phase = state.readFloatLE(stepAt + 4);
    const at = [low, block.at, input.at][pass];
    block = { at, values: block.values.map(x => {
      let cosine: number;
      [phase, cosine] = ncoStepEvents(events, "cosine", STATE + stepAt + 4, phase, step, link, INNER_SP);
      const product = f(x * cosine);
      return pass === 2 ? f(product * SCALE) : product;
    }) };
    state.writeFloatLE(phase, stepAt + 4);
    if (pass === 2) break;
    const bank = 36 + 988 * pass, a = state.readUInt32LE(bank + 12), table = den[DEN.indexOf(a)];
    for (let j = 0; j < counts[pass]; j++) {
      const b = bank + 16 + 12 * j, h = bank + 592 + 8 * j, d = 8 * j;
      const { samples, saved } = section(events, block, block.at === low ? high : low, INNER_SP,
        pass === 0 ? 0x1180304e : 0x11803178, STATE + b, a + d, STATE + h,
        [0, 4, 8].map(n => state.readFloatLE(b + n)), [0, 4].map(n => table.readFloatLE(8 + d + n)),
        [0, 4].map(n => state.readFloatLE(h + n)));
      floatWords(saved).copy(state, h);
      block = samples;
    }
  }
  events.push(boundary(0x118035a8, 0x118035a8, OUTER_SP));
  return block;
}

export function* rxIfApplyBlocks() {
  for (const [seeded, counts, mode, width, ready, cached, commands] of TRIALS) {
    const seed = seeded ? 0x5a5a5a5a : 0, input = seeded ? 0x11830100 : 0x11830000;
    const guard = (at: number, n: number) => Buffer.from(Array.from({ length: n }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
    const data = guard(STATE - 4, 2024), state = data.subarray(4, 2020);
    const post = guard(POST_B - 4, 332), den = DEN.map(at => guard(at - 8, 208));
    const tables = guard(REF - 4, 72), commandArea = guard(COMMAND - 4, 10), control = guard(CONTROL, 28);
    const samples = guard(input - 8, 144);
    const saved = [0x1008, 0, 0x28, 0x2c, 0x1028, 0x102c, 0x30, 0x34, 0x1030, 0x1034, 0x38, 0x3c]
      .map(at => seeded ? seed ^ at : 0);
    saved[1] = RETURN;
    saved.push(0x11835d28);
    const returned = boundary(RETURN, ...saved);
    const guards = [guard(SP - 704, 8), guard(SP + 4, 8)];
    state.writeUInt16LE(mode, 0);
    for (let i = 0; i < 10; i++) state.writeUInt16LE(i === mode ? width : (i + 1) % 8, 2 + 2 * i);
    for (let i = 0; i < 8; i++) {
      tables.writeFloatLE(1600.25 + 13.125 * i, 4 + 4 * i);
      tables.writeFloatLE(12.625 - 1.375 * i, 36 + 4 * i);
    }
    words(REF, OFFSET).copy(control, REF_PTR - CONTROL);
    control.writeInt16LE(cached, CACHE - CONTROL);
    control.writeFloatLE(42.125, SHIFT - CONTROL);
    control.writeUInt16LE(ready, READY - CONTROL);
    floatWords([1111.25, 2222.5]).copy(state, 2000);
    for (let i = 0; i < 9; i++) {
      floatWords([1 - i / 64, (i + 1) / 128, -(i + 2) / 256]).copy(post, 4 + 12 * i);
      floatWords([-(i + 1) / 128, (9 - i) / 256]).copy(post, POST_A - POST_B + 4 + 8 * i);
    }
    for (let i = 0; i < 36; i++) post.writeFloatLE(seeded ? (i - 17) / 1024 : 0, POST_HISTORY - POST_B + 4 + 4 * i);
    for (const [i, at] of [28, 1016, 2008].entries()) {
      floatWords(seeded ? [(i + 1) / 16, [6, .625, 1.125][i]] : [0, 0]).copy(state, at);
    }
    for (const [i, bank] of [36, 1024].entries()) {
      const table = seeded ? 1 - i : i;
      state.writeUInt16LE(counts[i], bank);
      state.writeUInt32LE(DEN[table], bank + 12);
      for (let j = 0; j < counts[i]; j++) {
        const k = 24 * i + j + 1;
        floatWords([1 - k / 256, k / 512, -k / 1024]).copy(state, bank + 16 + 12 * j);
        floatWords([-(k + 1) / 256, (49 - k) / 512]).copy(den[table], 8 + 8 * j);
        floatWords(seeded ? [k / 512, -(k + 1) / 1024] : [0, 0]).copy(state, bank + 592 + 8 * j);
      }
    }
    for (const [block, command] of commands.entries()) {
      commandArea.writeInt16LE(command, 4);
      const values = Array.from({ length: 32 }, (_, i) => block === 0 ? f(((17 * i + 3) % 67 - 33) / 83) : block === 1 ? 0 : (31 - i) / 128);
      const events = [boundary(ENTRY, RETURN, SP, input)];
      let current = fixedBank(events, { at: input, values }, input, post, 0);
      const refreshes = updateShift(events, state, control, tables, command, ready);
      if (ready) current = linkedCascade(events, current, state, den, counts);
      const output = fixedBank(events, current, input, post, 1);
      floatWords(output.values).copy(samples, 8);
      const dataOut = Buffer.concat([...events, returned, samples, data, post, ...den, tables, commandArea, control, ...guards]);
      yield { data: dataOut, refreshes, cascades: Number(ready !== 0), bankSections: ready ? counts[0] + counts[1] : 0 };
    }
  }
}

export function checkRxIfApply(bytes: Uint8Array): Record<string, number> {
  let offset = 0, blocks = 0, refreshes = 0, cascades = 0, bankSections = 0;
  for (const row of rxIfApplyBlocks()) {
    const end = offset + row.data.length;
    if (!row.data.equals(bytes.subarray(offset, end))) throw new Error(`RX IF application block ${blocks} mismatch`);
    offset = end;
    blocks++;
    refreshes += row.refreshes;
    cascades += row.cascades;
    bankSections += row.bankSections;
  }
  if (offset !== bytes.length) throw new Error("extra RX IF application data");
  return { blocks, refreshes, cascades, bankSections };
}
