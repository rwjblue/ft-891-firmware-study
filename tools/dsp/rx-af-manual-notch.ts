// DSP 02-05 AF manual notch: caller routing and prepared 48-sample blocks.
import { biquad48 } from "./biquad.ts";
import { bits, words } from "./words.ts";

const SP = 0x11834d20, FRAME = SP - 56 - 0x308, SAMPLES = SP + 0xc08;
const RUN = 0x1180ca8c, LINK = 0x1180928c, SENTINEL = 0x11800000;
const BANK = 0x11832c78, BANK_BYTES = 116, NEAR = 0x11835ea0, COMMAND = 0x11832082;
const N = 48, SEEDED = 0x5a5a5a5a, f = Math.fround;
const LINKS = [
  [0x1180ccd8, 0x1180ccf8, 0x1180cd18, 0x1180cd38, 0x1180cd58, 0x1180cd78],
  [0x1180cdac, 0x1180cdd0, 0x1180cdf0, 0x1180ce10, 0x1180ce30, 0x1180ce50],
];
const WINDOWS = [[SAMPLES - 8, 208], [BANK - 8, 248], [NEAR - 4, 20], [COMMAND - 4, 10],
  [FRAME - 8, 8], [SP + 4, 8]];

const CASES = [
  { bank: 0, cache: 0x8000, command: 0x8000, ready: [true, true], count: 30, gain: .25, seed: SEEDED, blocks: 1 },
  { bank: 1, cache: 7, command: 7, ready: [false, false], count: 360, gain: .5, seed: SEEDED, blocks: 1 },
  { bank: 0, cache: 3, command: 3, ready: [true, false], count: 17, gain: .5, seed: 0, blocks: 2 },
  { bank: 1, cache: 0x1003, command: 0x1003, ready: [false, true], count: 180, gain: .25, seed: SEEDED, blocks: 1 },
  { bank: 1, cache: 9, command: 0, ready: [true, false], count: 360, gain: 1, seed: SEEDED, blocks: 1 },
  { bank: 0, cache: 0x1009, command: 0x8000, ready: [true, true], count: 360, gain: .5, seed: SEEDED, blocks: 1 },
  { bank: 1, cache: 7, command: 7, ready: [true, true], count: 359, gain: .25, seed: SEEDED, blocks: 2 },
  { bank: 0, cache: 5, command: 5, ready: [true, true], count: 360, gain: 1, seed: SEEDED, blocks: 1 },
];

function guard(at: number, size: number, seed: number): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
}

export function* afNotchRoutes() {
  for (let mode = 0; mode < 10; mode++) {
    const fm = mode === 6, notch = mode === 5 || fm;
    yield words(mode, fm ? 0x11809274 : 0, fm ? SAMPLES : 0,
      notch ? RUN : LINK, notch ? LINK : SENTINEL, SP, notch ? SAMPLES : 0);
  }
}

export function* afNotchBlocks() {
  for (const [trial, control] of CASES.entries()) {
    const { bank, command, cache, ready, seed, blocks } = control;
    const [samples, banks, near, commandWindow, ...guards] = WINDOWS.map(([at, size]) => guard(at, size, seed));
    commandWindow.writeUInt16LE(command, 4);
    near.writeUInt16LE(bank, 4);
    let { count, gain } = control;
    for (let i = 0; i < 2; i++) {
      const at = 8 + i * BANK_BYTES, side = Number(i !== bank);
      banks.writeUInt16LE(side ? 0x8000 : cache, at);
      banks.writeUInt16LE(ready[side] ? i + 1 : 0, at + 112);
      const b = i === 0 ? [.625, .125, -.0625] : [.75, -.0625, .03125];
      const a = i === 0 ? [-.125, .0625] : [.0625, -.03125];
      words(...b.map(bits)).copy(banks, at + 32);
      words(...a.map(bits)).copy(banks, at + 52);
      for (let section = 0; section < 6; section++) {
        const salt = section + 8 * i;
        words(bits(seed ? (1 + salt) / 512 : 0), bits(seed ? -(3 + salt) / 1024 : 0)).copy(banks, at + 64 + 8 * section);
      }
    }

    for (let block = 0; block < blocks; block++) {
      const at = 8 + bank * BANK_BYTES, calls: Buffer[] = [];
      let mask = 0;
      let active = banks.readUInt16LE(at);
      if (active !== command) {
        if ((command & 0xfff) !== 0) throw new Error("AF notch model only supports prepared enabled commands");
        active = 0;
        banks.writeUInt16LE(active, at);
        mask |= 1 << (1 + bank);
      }
      const eligible = ready.map(flag => flag && (active & 0xfff) !== 0);
      const input = Array.from({ length: N }, (_, i) => block ? 0 : seed ? ((19 * i + 3) % 71 - 35) / 64 :
        i === 0 ? 1 : i === 46 ? -.5 : i === 47 ? .25 : 0);
      const branchOutput = eligible.map((enabled, side) => {
        if (!enabled) return undefined;
        const selected = bank ^ side, base = BANK + selected * BANK_BYTES, start = 8 + selected * BANK_BYTES;
        const work = [FRAME + 8, FRAME + 0xc8, FRAME + (side ? 0x248 : 0x188)];
        const b: [number, number, number] = [banks.readFloatLE(start + 32), banks.readFloatLE(start + 36),
          banks.readFloatLE(start + 40)];
        const a: [number, number] = [banks.readFloatLE(start + 52), banks.readFloatLE(start + 56)];
        let x = input;
        for (let section = 0; section < 6; section++) {
          const h = 64 + 8 * section;
          calls.push(Buffer.concat([words(LINKS[side][section], FRAME, section ? work[(section - 1) % 3] : SAMPLES,
            base + 32, base + 52, base + h, work[section % 3], N), words(...x.map(bits))]));
          const [y, saved] = biquad48(x, b, a, [banks.readFloatLE(start + h), banks.readFloatLE(start + h + 4)]);
          words(...saved.map(bits)).copy(banks, start + h);
          mask |= 1 << (3 + 6 * selected + section);
          x = y;
        }
        return x;
      });

      const [current, previous] = branchOutput;
      let output = current ?? previous;
      let held = false, blended = false;
      if (current && previous) {
        if (count < 360) {
          output = previous;
          count += N;
          mask |= 1 << 15;
          held = true;
        } else {
          blended = true;
          const advance = () => {
            if (gain < 1) {
              gain = f(gain + f(1 / 360));
              mask |= 1 << 16;
            }
          };
          output = [];
          for (let i = 0; i < N; i++) {
            output.push(f(f(current[i] * gain) + f(previous[i] * f(1 - gain))));
            advance();
          }
        }
      }
      if (output) {
        mask |= 1;
        words(...output.map(bits)).copy(samples, 8);
      } else {
        // No output stores: preserve signed zero, a NaN payload and a subnormal as raw words.
        const raw = words(0x80000000, 0x7fc12345, 1, 0x3f800001);
        for (let i = 0; i < N / 4; i++) raw.copy(samples, 8 + i * raw.length);
      }
      near.writeUInt32LE(count, 8);
      near.writeFloatLE(gain, 12);
      yield { sections: calls.length, bypassed: !output, held, blended,
        data: Buffer.concat([words(trial, block, calls.length), ...calls, words(mask), samples, banks, near, commandWindow, ...guards]) };
    }
  }
}

export function checkRxAfManualNotch(bytes: Uint8Array): Record<string, number> {
  let offset = 0;
  const match = (expected: Buffer, label: string) => {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) throw new Error(`AF manual notch ${label} mismatch`);
    offset += expected.length;
  };
  let routes = 0, blocks = 0, sections = 0, bypassed = 0, held = 0, blended = 0;
  for (const data of afNotchRoutes()) match(data, `route ${routes++}`);
  for (const row of afNotchBlocks()) {
    match(row.data, `block ${blocks++}`);
    sections += row.sections;
    bypassed += Number(row.bypassed);
    held += Number(row.held);
    blended += Number(row.blended);
  }
  if (offset !== bytes.length) throw new Error("extra AF manual notch data");
  return { routes, blocks, sections, bypassed, held, blended };
}
