// DSP 02-05 mode-5 sample boundary: isolated AM blocks with linked math.
import { dcBlock } from "./baseband.ts";
import { bits, value, words } from "./words.ts";

const AM = 0x118333b8;
const AM_INDEX = 0x11835e6e;
const WORK = 0x118270a0;
const SOURCE = 0x11826aa0;
const STACK = 0x11835d20;
const SP = STACK - 72;
const LINK = 0x118135f8;
const SAVE = 0x11817380;
const RESTORE = 0x11817360;
const ROOT_LINK = 0x118156cc;
const DC_LINK = 0x118156d4;
const STORE = 0x80000000;
const f = Math.fround;

export function fastRoot(x: number): number {
  // Only zero and the positive normal range exercised by the AM controls.
  if (x === 0) return 0.0;
  if (!(x >= 1 / 64 && x <= 2)) throw new Error("outside AM root controls");
  // Retain eight fraction bits of the binary32 reciprocal-root estimate.
  const word = (bits(1 / Math.sqrt(x)) & ~0x7fff) >>> 0;
  let estimate = value(word);
  for (let i = 0; i < 2; i++) {
    const product = f(x * estimate);
    const correction = f(1.5 - f(product * (0.5 * estimate)));
    estimate = f(estimate * correction);
  }
  return f(x * estimate);
}

export function power(ring: readonly number[]): number {
  const quadrature = f((ring[1] - ring[3]) * 0.5);
  return f(f(ring[2] * ring[2]) + f(quadrature * quadrature));
}

export function samples(block: number): number[] {
  if (block === 0) return Array(384).fill(0.0);
  if (block === 1) return [0.0, 0.0, 1.0, ...Array(381).fill(0.0)];
  if (block === 4) return Array.from({ length: 384 }, (_, i) => f(((17 * i + 31) % 257 - 128) / 133));
  return Array.from({ length: 384 }, (_, i) => f(((71 * i + 11) % 509 - 254) / 263));
}

function poison(seed: number, address: number, size: number): Buffer {
  return Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((seed ^ (address + i)) & 0x7f)));
}

function boundary(pc: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(...args)]);
}

function access(events: Buffer[], address: number, data: Buffer): void {
  events.push(words(address), Buffer.of(data.length), data);
}

function accessWord(events: Buffer[], address: number, word: number): void {
  access(events, address, words(word));
}

function accessHalf(events: Buffer[], address: number, half: number): void {
  const data = Buffer.alloc(2);
  data.writeUInt16LE(half & 0xffff);
  access(events, address, data);
}

function frameAccess(events: Buffer[], saved: Buffer, push: boolean): void {
  // Ascending frame: B2:B3, alternating A and B pairs, then B14 alone.
  const indices = push ? [12, 10, 8, 6, 4, 2, 0] : [0, 2, 4, 6, 8, 10, 12];
  for (const i of indices) {
    if (push && i === 2) {
      // The last two doublewords are still pending at the A3 continuation.
      events.push(boundary(0x11815630, 0x11815630, SP - 56));
    }
    const address = SP - 48 + 4 * i;
    const pair = saved.subarray(4 * i, Math.min(saved.length, 4 * i + 8));
    access(events, address | (push ? STORE : 0), pair);
  }
}

export function isolatedRestore(seed: number): Buffer {
  const registers = Array.from({ length: 13 }, (_, i) => (seed ^ (0x32320000 + i)) >>> 0);
  registers[1] = LINK;
  const saved = words(...registers);
  const events: Buffer[] = [
    boundary(RESTORE, ...Array.from({ length: 13 }, (_, i) => (seed ^ (0x71710000 + i)) >>> 0)),
  ];
  frameAccess(events, saved, false);
  events.push(boundary(LINK, ...registers));
  return Buffer.concat([...events, poison(seed, SP - 56, 8), saved, poison(seed, SP + 4, 8)]);
}

function envelopeStep(events: Buffer[], ring: readonly number[], dc: readonly [number, number]): [number, number] {
  // These paired transfers appear as eight byte accesses in the executor.
  const ringPair = words(bits(ring[1]), bits(ring[2]));
  for (let offset = 0; offset < 8; offset++) {
    access(events, AM + 4 + offset, Buffer.of(ringPair[offset]));
  }
  accessWord(events, AM + 12, bits(ring[3]));
  const x = power(ring);
  const root = fastRoot(x);
  const sp = SP - 56;
  events.push(
    boundary(0x11816d60, ROOT_LINK, sp, bits(x)),
    boundary(ROOT_LINK, ROOT_LINK, sp, bits(root)),
    boundary(0x11811a70, DC_LINK, sp, bits(root), AM + 16),
  );
  const [, updated] = dcBlock([root], dc);
  for (const [tag, pair] of [[0, dc], [STORE, updated]] as const) {
    const raw = words(bits(pair[0]), bits(pair[1]));
    for (let i = 0; i < 8; i++) access(events, tag | (AM + 16 + i), Buffer.of(raw[i]));
  }
  accessWord(events, AM + 20, bits(updated[1]));
  events.push(boundary(DC_LINK, DC_LINK, sp, bits(updated[1])));
  return updated;
}

export function* amWindows(seed: number): Generator<Buffer> {
  const registers = Array.from({ length: 13 }, (_, i) => (seed ^ (0x61610000 + i)) >>> 0);
  registers[1] = LINK;
  registers[12] = 0x11835d28;
  const saved = words(...registers);

  const guard = (address: number, data: Buffer) => Buffer.concat([
    poison(seed, address - 8, 8), data, poison(seed, address + data.length, 8),
  ]);

  let ring = [0.0, 0.0, 0.0, 0.0];
  let dc: [number, number] = [0.0, 0.0];
  let index = 0;
  let source: number[] = [];
  let output: Buffer = Buffer.alloc(0);
  let stack: Buffer = Buffer.alloc(0);

  const snapshot = () => {
    const idx = Buffer.alloc(2);
    idx.writeUInt16LE(index);
    return Buffer.concat([
      guard(AM, words(...ring.map(bits), bits(dc[0]), bits(dc[1]))),
      poison(seed, AM_INDEX - 2, 2),
      idx,
      poison(seed, AM_INDEX + 2, 4),
      guard(SOURCE, Buffer.concat([words(...source.map(bits)), output])),
      guard(SP - 48, stack),
    ]);
  };

  for (let block = 0; block < 5; block++) {
    if (block !== 4) {
      ring = [0.0, 0.0, 0.0, 0.0];
      dc = [0.0, 0.0];
      index = 0;
      if (block === 3) {
        ring = [-0.125, 0.5, -0.75, 0.25];
        dc = [0.375, -0.0625];
        index = 3;
      }
      output = poison(seed, WORK, 1536);
      stack = poison(seed, SP - 48, 52);
    }
    source = samples(block);
    const events: Buffer[] = [
      snapshot(),
      boundary(0x1181562c, LINK, SP, SOURCE, WORK),
      boundary(SAVE, 0x11815630, SP, LINK),
    ];
    frameAccess(events, saved, true);
    stack = saved;
    const outWords: number[] = [];
    for (let i = 0; i < source.length; i++) {
      const sample = source[i];
      accessHalf(events, AM_INDEX, index);
      accessWord(events, SOURCE + 4 * i, bits(sample));
      ring[index] = sample;
      accessWord(events, STORE | (AM + 4 * index), bits(sample));
      index = (index + 1) % 4;
      accessHalf(events, STORE | AM_INDEX, index);
      if (index === 0) {
        dc = envelopeStep(events, ring, dc);
        for (const out of [f(dc[1] * f(148.4)), 0, 0, 0]) {
          accessWord(events, STORE | (WORK + 4 * outWords.length), bits(out));
          outWords.push(bits(out));
        }
      }
    }
    output = words(...outWords);
    accessHalf(events, AM_INDEX, index);
    events.push(boundary(RESTORE, 0x1181574c, SP - 56, DC_LINK));
    frameAccess(events, saved, false);
    events.push(boundary(LINK, ...registers), snapshot());
    yield Buffer.concat(events);
  }
}

export function* rxAmEnvelopeTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    yield isolatedRestore(seed);
    const windows = [...amWindows(seed)];
    yield* windows;
    yield* windows;
  }
}

export function checkRxAmEnvelope(bytes: Uint8Array): { restores: number; blocks: number } {
  let offset = 0, restores = 0, blocks = 0;
  for (const seed of [0, 0x5a5a5a5a]) {
    const expectedRestore = isolatedRestore(seed);
    if (!expectedRestore.equals(bytes.subarray(offset, offset + expectedRestore.length))) {
      throw new Error(`isolated AM restore mismatch: seed=0x${seed.toString(16)}`);
    }
    offset += expectedRestore.length;
    restores++;
    const windows = [...amWindows(seed)];
    for (const slot of [0x32, 0xab57]) {
      for (let block = 0; block < windows.length; block++) {
        const expected = windows[block];
        const end = offset + expected.length;
        if (!expected.equals(bytes.subarray(offset, end))) {
          throw new Error(`AM mismatch: seed=0x${seed.toString(16)} slot=0x${slot.toString(16)} block=${block}`);
        }
        offset = end;
        blocks++;
      }
    }
  }
  if (bytes.byteLength !== offset) throw new Error("unexpected AM data after final block");
  return { restores, blocks };
}
