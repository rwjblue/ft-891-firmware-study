// DSP 02-05, 0x118036e4: apply supplied, already prepared sections to one 32-sample block.
import { biquad32 } from "./biquad.ts";
import { bits, words } from "./words.ts";

const ENTRY = 0x118036e4, RETURN = 0x11800000, SP = 0x11835d20;
const FRAME = SP - 320, WORK0 = FRAME + 8, WORK1 = FRAME + 136;
const INPUT = 0x11830000, OUTPUT = 0x11830100, B = 0x11830400, A = 0x11830600, HISTORY = 0x11830800;
const SEEDED = 0x5a5a5a5a;
const CASES = [
  { sections: 0, seed: 0, inPlace: false, blocks: 1 },
  { sections: 1, seed: 0, inPlace: true, blocks: 2 },
  { sections: 2, seed: SEEDED, inPlace: false, blocks: 2 },
  { sections: 7, seed: SEEDED, inPlace: true, blocks: 1 },
  { sections: 9, seed: SEEDED, inPlace: false, blocks: 1 },
  { sections: 15, seed: 0, inPlace: false, blocks: 1 },
  { sections: 24, seed: SEEDED, inPlace: true, blocks: 2 },
];

function boundary(pc: number, ...regs: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...regs)]);
}

function guard(at: number, size: number, seed: number): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (at + i)) & 0x7f)));
}

function inputBlock(sections: number, seed: number, silent: boolean): Buffer {
  if (sections === 0) {
    // No arithmetic: both linked copies should preserve these payloads bit-for-bit.
    return Buffer.concat(Array.from({ length: 8 }, () => words(0x80000000, 0x7fc12345, 1, 0x3f800001)));
  }
  return words(...Array.from({ length: 32 }, (_, i) => bits(silent ? 0 : seed ? ((17 * i + 3) % 67 - 33) / 83 :
    i === 0 ? 1 : i === 30 ? -.5 : i === 31 ? .25 : 0)));
}

export function* rxIfAmFmApplyBlocks() {
  for (const { sections, seed, inPlace, blocks } of CASES) {
    const input = seed ? OUTPUT : INPUT, output = inPlace ? input : seed ? INPUT : OUTPUT;
    const buffers = [guard(INPUT - 8, 144, seed), guard(OUTPUT - 8, 144, seed)];
    const numerator = guard(B - 8, 304, seed), denominator = guard(A - 8, 208, seed);
    const history = guard(HISTORY - 8, 208, seed);
    const guards = [guard(FRAME - 8, 8, seed), guard(SP + 4, 8, seed)];
    const saved = [0x1008, 0, 0x28, 0x2c, 0x1028, 0x102c, 0x30, 0x34, 0x1030, 0x1034, 0x38, 0x3c]
      .map(at => seed ? seed ^ at : 0);
    saved[1] = RETURN;
    saved.push(0x11835d28, SP);
    const returned = boundary(RETURN, ...saved);

    for (let j = 0; j < sections; j++) {
      words(...[(8 + j % 3) / 16, (j + 1) / 128, -(j + 3) / 256].map(bits)).copy(numerator, 8 + 12 * j);
      // Store the prepared denominator as a1, a2 and history as s0, s1, in biquad32 argument order.
      words(...[-(j + 2) / 128, (24 - j) / 256].map(bits)).copy(denominator, 8 + 8 * j);
      words(bits(seed ? (j + 1) / 512 : 0), bits(seed ? -(j + 3) / 1024 : 0)).copy(history, 8 + 8 * j);
    }
    for (let block = 0; block < blocks; block++) {
      let samples = inputBlock(sections, seed, block === 1), work = WORK0;
      samples.copy(buffers[input === INPUT ? 0 : 1], 8);
      const events = [boundary(ENTRY, RETURN, SP, sections, B, A, HISTORY, input, output),
        boundary(0x11817180, 0x11803704, FRAME, WORK0, input, 128)];
      for (let j = 0; j < sections; j++) {
        const next = work === WORK0 ? WORK1 : WORK0;
        const b = 12 * j, a = 8 * j;
        events.push(boundary(0x11811aa8, 0x11803750, FRAME, work, B + b, A + a, HISTORY + a, next, 32), samples);
        const [filtered, savedHistory] = biquad32(Array.from({ length: 32 }, (_, i) => samples.readFloatLE(i * 4)),
          [numerator.readFloatLE(b + 8), numerator.readFloatLE(b + 12), numerator.readFloatLE(b + 16)],
          [denominator.readFloatLE(a + 8), denominator.readFloatLE(a + 12)],
          [history.readFloatLE(a + 8), history.readFloatLE(a + 12)]);
        words(...savedHistory.map(bits)).copy(history, a + 8);
        samples = words(...filtered.map(bits));
        work = next;
      }
      events.push(boundary(0x11816c20, 0x118037ac, FRAME, output, work, 128), samples, returned);
      samples.copy(buffers[output === INPUT ? 0 : 1], 8);
      yield { data: Buffer.concat([...events, ...buffers, numerator, denominator, history, ...guards]), sections, inPlace };
    }
  }
}

export function checkRxIfAmFmApply(bytes: Uint8Array): Record<string, number> {
  let offset = 0, blocks = 0, sections = 0, copyOnlyBlocks = 0, inPlaceBlocks = 0;
  for (const row of rxIfAmFmApplyBlocks()) {
    const end = offset + row.data.length;
    if (!row.data.equals(bytes.subarray(offset, end))) throw new Error(`RX IF AM/FM application block ${blocks} mismatch`);
    offset = end;
    blocks++;
    sections += row.sections;
    copyOnlyBlocks += Number(row.sections === 0);
    inPlaceBlocks += Number(row.inPlace);
  }
  if (offset !== bytes.length) throw new Error("extra RX IF AM/FM application data");
  return { blocks, sections, copyOnlyBlocks, inPlaceBlocks };
}
