// DSP 02-05, 0x1180b28c: one IF block with prepared banks, not coefficient generation.
import { biquad32 } from "./biquad.ts";
import { bits, value, words } from "./words.ts";

const ENTRY = 0x1180b28c, RETURN = 0x11800000, SP = 0x11835d20;
const FRAME = SP - 56 - 520, WORK0 = FRAME + 8, WORK1 = FRAME + 0x88;
const CURRENT_RESULT = FRAME + 0x108, PREVIOUS_RESULT = FRAME + 0x188;
const BANK0 = 0x11832430, BANK_BYTES = 232, INDEX = 0x11835e34, COMMANDS = 0x1183206c;
const HISTORY = [0x64, 0x6c, 0x74, 0xa4, 0xac, 0xb4];
const CURRENT_LINKS = [0x1180b3b4, 0x1180b3d2, 0x1180b3ee, 0x1180b40e, 0x1180b42e, 0x1180b44c];
const PREVIOUS_LINKS = [0x1180b4a4, 0x1180b4c8, 0x1180b4ea, 0x1180b50e, 0x1180b532, 0x1180b558];
const HOLD_SAMPLES = 2880, GAIN_STEP = value(0x39b60b61), SEEDED = 0x5a5a5a5a;
const f = Math.fround;
const CASES = [
  { mode: 5, command: 0x1003, bank: 1, current: true, previous: true, count: 2879, gain: .5, seed: SEEDED, blocks: 1 },
  { mode: 0, command: 0, bank: 0, current: true, previous: true, count: 0, gain: 0, seed: 0, blocks: 1 },
  { mode: 9, command: 0x8000, bank: 1, current: true, previous: true, count: 2880, gain: .5, seed: SEEDED, blocks: 1 },
  { mode: 4, command: 5, bank: 0, current: false, previous: false, count: 2880, gain: .5, seed: SEEDED, blocks: 1 },
  { mode: 2, command: 7, bank: 0, current: true, previous: true, count: 2880, gain: 1, seed: 0, blocks: 2 },
  { mode: 8, command: 9, bank: 1, current: false, previous: true, count: 2880, gain: .25, seed: SEEDED, blocks: 1 },
  { mode: 9, command: 0x1003, bank: 1, current: true, previous: true, count: 2848, gain: .25, seed: SEEDED, blocks: 2 },
  { mode: 6, command: 3, bank: 0, current: true, previous: true, count: 2880, gain: value(0x3f7ff000), seed: SEEDED, blocks: 2 },
];

function boundary(pc: number, ...regs: number[]) {
  return Buffer.concat([words(pc), Buffer.of(0), words(...regs)]);
}

function guard(at: number, size: number, seed: number) {
  return Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
}

function inputBlock(raw: boolean, seeded: boolean, silent: boolean) {
  if (raw) return Buffer.concat(Array.from({ length: 8 }, () => words(0x80000000, 0x7fc12345, 1, 0x3f800001)));
  return words(...Array.from({ length: 32 }, (_, i) => bits(silent ? 0 : seeded ? ((17 * i + 3) % 67 - 33) / 83 :
    i === 0 ? 1 : i === 30 ? -.5 : i === 31 ? .25 : 0)));
}

function runBank(events: Buffer[], banks: Buffer, bank: number, current: boolean, input: Buffer, src: number) {
  const base = BANK0 + bank * BANK_BYTES, start = 8 + bank * BANK_BYTES;
  const b = [0x24, 0x28, 0x2c].map(at => banks.readFloatLE(start + at));
  const a = [0x48, 0x4c].map(at => banks.readFloatLE(start + at));
  const result = current ? CURRENT_RESULT : PREVIOUS_RESULT;
  const links = current ? CURRENT_LINKS : PREVIOUS_LINKS;
  let samples = input;
  for (const [j, offset] of HISTORY.entries()) {
    const dst = [WORK0, WORK1, result][j % 3];
    events.push(boundary(0x11811aa8, links[j], FRAME, src, base + 0x24, base + 0x48, base + offset, dst, 32), samples);
    const [filtered, saved] = biquad32(Array.from({ length: 32 }, (_, i) => samples.readFloatLE(i * 4)), b, a,
      [banks.readFloatLE(start + offset), banks.readFloatLE(start + offset + 4)]);
    words(...saved.map(bits)).copy(banks, start + offset);
    samples = words(...filtered.map(bits));
    src = dst;
  }
  return samples;
}

function mixBanks(current: Buffer, previous: Buffer, initialGain: number) {
  let gain = initialGain;
  const mixed = [];
  for (let i = 0; i < 32; i++) {
    // The sample uses the incoming gain; the following sample gets the increment.
    const weight = f(1 - gain);
    mixed.push(bits(f(f(current.readFloatLE(i * 4) * gain) + f(previous.readFloatLE(i * 4) * weight))));
    if (gain < 1) gain = f(gain + GAIN_STEP);
  }
  return { samples: words(...mixed), gain };
}

export function* rxManualNotchBlocks() {
  for (const trial of CASES) {
    const { mode, command, bank, seed } = trial, previousBank = bank ^ 1;
    const input = seed ? 0x11826aa0 : 0x118264a0, shift = seed ? -17 : 0;
    const samplesWindow = guard(input - 8, 144, seed), banks = guard(BANK0 - 8, 480, seed);
    const state = guard(INDEX - 4, 24, seed), commands = guard(COMMANDS, 40, seed);
    const stackGuards = [guard(FRAME - 8, 8, seed), guard(SP + 4, 8, seed)];
    const enabled = (command & 0xfff) !== 0;
    const returned = [0x1008, 0, 0x28, 0x2c, 0x1028, 0x102c, 0x30, 0x34, 0x1030, 0x1034, 0x38, 0x3c]
      .map(at => seed ? seed ^ at : 0);
    returned[1] = RETURN;
    returned.push(0x11835d28, SP);
    commands.writeInt16LE(mode, 2);
    commands.writeUInt16LE(command, 0x16);
    commands.writeInt16LE(shift, 0x22);
    state.writeUInt16LE(bank, 4);
    let { count, gain } = trial;
    for (let b = 0; b < 2; b++) {
      const at = 8 + b * BANK_BYTES, current = b === bank;
      const ready = current ? trial.current : trial.previous;
      banks.writeInt16LE(current ? shift : 27, at);
      banks.writeUInt16LE(current ? enabled && mode !== 5 ? command : 0x123 : 0, at + 2);
      banks.writeUInt16LE(current ? mode : 1, at + 8);
      banks.writeUInt16LE(ready ? b === 0 ? 2 : 0x8001 : 0, at + 0xe4);
      words(...(b === 0 ? [.5, .125, -.0625] : [.75, -.0625, .03125]).map(bits)).copy(banks, at + 0x24);
      words(...(b === 0 ? [-.125, .0625] : [.0625, -.03125]).map(bits)).copy(banks, at + 0x48);
      for (const [j, offset] of HISTORY.entries()) {
        words(bits(seed ? (1 + j + 8 * b) / 512 : 0), bits(seed ? -(3 + j + 8 * b) / 1024 : 0)).copy(banks, at + offset);
      }
    }
    for (let block = 0; block < trial.blocks; block++) {
      const events: Buffer[] = [boundary(ENTRY, RETURN, SP, input)];
      const supplied = inputBlock(mode === 5 || !enabled || (!trial.current && !trial.previous), seed !== 0, block !== 0);
      const filtered: (Buffer | undefined)[] = [];
      let mask = 0, sections = 0, output = supplied, hold = false, blend = false;
      if (mode !== 5) {
        if (!enabled) {
          banks.writeUInt16LE(0, 8 + bank * BANK_BYTES + 2);
          mask |= 1 << (1 + bank);
        } else {
          if (trial.current) filtered[bank] = runBank(events, banks, bank, true, supplied, input);
          if (trial.previous && gain < 1) filtered[previousBank] = runBank(events, banks, previousBank, false, supplied, input);
        }
      }
      const current = filtered[bank], previous = filtered[previousBank];
      for (const [b, result] of filtered.entries()) {
        if (result) {
          sections += 6;
          mask |= 1 | (0x3f << (3 + 6 * b));
        }
      }
      if (current && previous) {
        if (count < HOLD_SAMPLES) {
          hold = true;
          output = previous;
          count += 32;
          mask |= 1 << 15;
        } else {
          blend = true;
          const mixed = mixBanks(current, previous, gain);
          output = mixed.samples;
          gain = mixed.gain;
          mask |= 1 << 16;
        }
      } else {
        output = current ?? previous ?? supplied;
      }
      state.writeUInt32LE(count, 8);
      state.writeFloatLE(gain, 12);
      output.copy(samplesWindow, 8);
      events.push(boundary(RETURN, ...returned), words(mask), samplesWindow, banks, state, commands, ...stackGuards);
      for (const result of filtered) if (result) events.push(result);
      yield { data: Buffer.concat(events), sections, hold, blend };
    }
  }
}

export function checkRxManualNotch(bytes: Uint8Array): Record<string, number> {
  let offset = 0, blocks = 0, sections = 0, bypassBlocks = 0, holdBlocks = 0, blendBlocks = 0;
  for (const row of rxManualNotchBlocks()) {
    const end = offset + row.data.length, observed = bytes.subarray(offset, end);
    if (!row.data.equals(observed)) {
      const first = row.data.findIndex((byte, i) => byte !== observed[i]);
      throw new Error(`RX IF manual notch block ${blocks} mismatch at byte ${first}`);
    }
    offset = end;
    blocks++;
    sections += row.sections;
    bypassBlocks += Number(row.sections === 0);
    holdBlocks += Number(row.hold);
    blendBlocks += Number(row.blend);
  }
  if (offset !== bytes.length) throw new Error("extra RX IF manual notch data");
  return { blocks, sections, bypassBlocks, holdBlocks, blendBlocks };
}
