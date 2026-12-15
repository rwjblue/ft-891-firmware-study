// DSP 02-05 DNF runner with synthetic biquad coefficients and prepared filter outputs.
import { createHash } from "node:crypto";
import { bits, value, words } from "./words.ts";

const BANK = 0x11822000, BANK_BYTES = 0xe1c, HEAD = 0x11823c38, RING = 0x11823c78;
const B = 0x11833030, A = 0x11833078;
const SP = 0x11835d20, FRAME = SP - 56 - 0x608, RETURN = 0x11800000;
const RUN = 0x118072c0, SWITCH = 0x118072f4, RESET = 0x11806b74;
const LIMIT = value(0x3f666666), INCREMENT = value(0x3a51b718), RAMP = 0x38aec33e;
const LENGTH = 96 * 4;

type Controls = [command: number, cache: number, counter: number, flag: number, step: number,
  gain0: number, gain1: number, cursor: number, clipped: boolean];

const cases: readonly Controls[] = [
  [0, 1, 4, 1, .25, .25, .75, 2047, false],
  [0, 0, 2, 0, .25, .25, .75, 17, true],
  [1, 0, 3, 1, .25, .25, .75, 2000, false],
  [0x100, 0x100, 3, 0, .25, 1, .75, 0, false],
  [0x100, 0x100, 3, 1, .25, 1, .75, 111, true],
  [1, 1, 2, 0, 1, .25, .75, 2046, false],
  [1, 1, 2, 1, 1, .25, .75, 952, false],
  [1, 1, 0, 1, .5, .25, .75, 1960, false],
];

function digest(...buffers: Buffer[]): Buffer {
  const sha = createHash("sha256");
  for (const buffer of buffers) sha.update(buffer);
  return sha.digest();
}

export function* rxAutoNotchRunTrials() {
  for (const [trial, [command, cached, counter, adaptFlag, initialStep, gain0, gain1, cursor, clip]] of cases.entries()) {
    const guard = trial & 1 ? 0x27 : 0x53;
    const input = 0x118264a0 + (trial & 1) * 0x600;
    const bankRam = Buffer.alloc(RING + 8192 + 16 - BANK, guard);
    const nearRam = Buffer.alloc(24, guard), commands = Buffer.alloc(12, guard), coefficients = Buffer.alloc(128, guard);
    const bankWord = (at: number, word: number) => bankRam.writeUInt32LE(word >>> 0, at - BANK + 8);
    const resetBanks = () => {
      for (const i of [0, 1]) {
        const base = 8 + i * BANK_BYTES;
        bankRam.fill(0, base, base + 4);
        bankRam.fill(0, base + 8, base + 10);
        bankRam.fill(0, base + 0x00c, base + 0x60c);
        bankRam.fill(0, base + 0x90c, base + 0xc8c);
        bankRam.writeUInt32LE(bits(i), base + 0xe14);
      }
    };
    bankRam.fill(0, HEAD - BANK + 8, RING - BANK + 8); // Zero initial history, or clear on the linked reset.
    bankWord(BANK + 0xe14, bits(gain0));
    bankWord(BANK + BANK_BYTES + 0xe14, bits(gain1));
    commands.writeUInt16LE(command, 4);
    coefficients.fill(0, 4, 124);
    for (let i = 0; i < 6; i++) coefficients.writeUInt32LE(bits(i & 1 ? .25 : .5), 4 + 12 * i);

    const cache = command;
    let frameCount = counter, flag = adaptFlag, step = initialStep;
    if (command !== cached && command !== 0) {
      resetBanks();
      frameCount = flag = 0;
    }
    bankRam.writeUInt16LE(cache, 8 + 6);
    const record = [words(RUN, input, RETURN, SP, 0x11817380, 0x118072c4, RETURN, SP),
      words(0x11806ccc, 0x118072d0, FRAME, 0x118072d0, cache, frameCount, flag, bits(step))];

    const reset = frameCount === 0;
    if (frameCount > 3) {
      record.push(words(0x118074d0, 0x118074d0));
      frameCount = 0;
    } else if (reset) {
      record.push(words(SWITCH, 0x118074d4, RESET, 0x118074d8, FRAME));
      resetBanks();
      frameCount = 1;
      flag = 0;
    } else if (frameCount === 2) {
      record.push(words(SWITCH, 0x11807344));
      step = Math.fround(step + INCREMENT);
      if (step >= 1) {
        frameCount = 3;
        bankWord(BANK + 0xe18, flag ? RAMP : RAMP | 0x80000000);
        bankWord(BANK + BANK_BYTES + 0xe18, flag ? RAMP | 0x80000000 : RAMP);
      }
    } else if (frameCount === 3) {
      record.push(words(SWITCH, 0x118072f8));
      if ((flag ? gain0 : gain1) >= 1) frameCount = 1;
    } else {
      throw new Error("DNF runner counter 1 was not exercised");
    }

    const clipped = Array.from({ length: 48 }, (_, i) => {
      const x = ((11 * i + trial) & 15) / 32;
      return clip && i % 8 === 3 ? (trial === 1 ? -1.25 : -.25) : clip && i % 8 === 6 ? 1.25 : x;
    });
    let writes = 0n;
    for (const [i, x] of clipped.entries()) {
      const limited = Math.max(-LIMIT, Math.min(LIMIT, x));
      if (limited !== x) writes |= 1n << BigInt(i);
      clipped[i] = limited;
    }
    const leak = writes ? 0x3dcccccd : 0x3f7ffff8;
    record.push(words(frameCount, flag, bits(step), leak));

    const src = FRAME + 8, dst = src + LENGTH, savedSrc = dst + LENGTH, otherDst = savedSrc + LENGTH;
    const links = [0x118075f0, 0x11807610, 0x11807630, 0x11807654, 0x11807678, 0x118076a0];
    for (const [j, link] of links.entries()) {
      const [from, to] = j & 1 ? [dst, src] : [src, dst];
      record.push(words(0x11811aa8, link, FRAME, from, B + 12 * j, A + 8 * j, HEAD + 8 * j, to, 96));
    }
    const filtered = Array.from({ length: 96 }, (_, i) => i % 2 === 0 ? bits(clipped[i / 2] / 256) : 0);
    for (const [i, word] of filtered.entries()) bankWord(RING + 4 * ((cursor + i) & 0x7ff), word);
    const filterInput = digest(words(...filtered));
    record.push(words(0x11816c20, 0x118076b0, FRAME, savedSrc, src, LENGTH),
      words(0x11806f20, 0x11807700, FRAME, BANK, src, dst), filterInput,
      words(0x11806f20, 0x11807714, FRAME, BANK + BANK_BYTES, savedSrc, otherDst), filterInput,
      words(0x11817360, 0x1180779c, SP - 56, RETURN, RETURN, SP));

    const bypass = cache === 0;
    // The prepared leaves return distinct 96-word blocks. The runner selects
    // the even elements and adds them only when its full cached halfword is nonzero.
    const samples = bypass ? clipped : clipped.map((_, i) => ((2 * i + 1) / 128) + ((2 * i - 33) / 256));
    if (!bypass) writes = (1n << 48n) - 1n;
    const inputRam = Buffer.alloc(208, guard);
    words(...samples.map(bits)).copy(inputRam, 8);
    nearRam.writeUInt32LE(leak, 4);
    nearRam.writeUInt16LE(frameCount, 8);
    nearRam.writeUInt16LE(flag, 10);
    nearRam.writeUInt32LE(bits(step), 12);
    nearRam.writeUInt32LE((cursor + 96) & 0x7ff, 16);
    record.push(words(Number(writes & 0xffffffffn), Number(writes >> 32n)), digest(inputRam), digest(bankRam),
      digest(commands, nearRam, coefficients));
    yield { data: Buffer.concat(record), bypass, reset, sections: links.length };
  }
}

export function checkRxAutoNotchRun(bytes: Uint8Array) {
  let offset = 0, blocks = 0, bypassBlocks = 0, linkedResets = 0, linkedSections = 0;
  for (const { data, bypass, reset, sections } of rxAutoNotchRunTrials()) {
    const end = offset + data.length;
    const actual = bytes.subarray(offset, end);
    if (!data.equals(actual)) {
      const first = data.findIndex((byte, i) => byte !== actual[i]);
      throw new Error(`RX auto notch runner trial ${blocks} mismatch at record byte ${first}`);
    }
    offset = end;
    blocks++;
    bypassBlocks += Number(bypass);
    linkedResets += Number(reset);
    linkedSections += sections;
  }
  if (offset !== bytes.length) throw new Error("trailing RX auto notch runner data");
  return { blocks, bypassBlocks, linkedResets, linkedSections };
}
