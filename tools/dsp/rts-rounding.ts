// DSP 02-05: finite binary32 splits, both directly and inside the two wrappers.
import { bits, value, words } from "./words.ts";

const MODFF = 0x11816f80, ROUNDF = 0x11816e80, TRUNCF = 0x118173c0;
const RETURN = 0x11800000, STACK = 0x11835d20, ERRNO = 0x1182cfdc;
const STORE = 0x80000000, SIGN = 0x80000000;
const MAGNITUDES = [
  0, 1, 0x007fffff, 0x00800000, 0x3e800000, 0x3effffff, 0x3f000000, 0x3f000001,
  0x3f7fffff, 0x3f800000, 0x3f800001, 0x3fbfffff, 0x3fc00000, 0x3fc00001, 0x40000000,
  0x401fffff, 0x40200000, 0x40200001, 0x40300000, 0x4a7fffff, 0x4a800000, 0x4a800001,
  0x4afffffe, 0x4affffff, 0x4b000000, 0x4b000001, 0x4b7fffff, 0x4b800000, 0x4f000000, 0x7f7fffff,
];

export function roundingWords(word: number): [fraction: number, whole: number, nearest: number] {
  const exponent = ((word >>> 23) & 255) - 127;
  if (word !== (word >>> 0) || exponent === 128) throw new Error("expected a finite binary32 word");
  if (exponent >= 23) return [0, word, word];
  // Below one the store is +0, but the fraction retains even a negative zero.
  const whole = exponent < 0 ? 0 : (word & (-1 << (23 - exponent))) >>> 0;
  const fraction = value(word) - value(whole);
  const nearest = Math.abs(fraction) < 0.5 ? whole : bits(value(whole) + Math.sign(fraction));
  return [bits(fraction), whole, nearest];
}

function boundary(pc: number, link: number, sp: number, ...args: number[]): Buffer {
  return Buffer.concat([words(pc), Buffer.of(0), words(link, sp, ...args)]);
}

function access(address: number, ...data: number[]): Buffer {
  return Buffer.concat([words(address), Buffer.of(4 * data.length), words(...data)]);
}

function* roundingPair(entry: number, seed: number, magnitude: number): Generator<Buffer> {
  const sp = seed ? STACK - 256 : STACK;
  const ram = new Map<number, number>();
  for (let a = sp - 40; a <= sp + 4; a += 4) ram.set(a, seed ^ a);
  for (let a = ERRNO - 4; a <= ERRNO + 4; a += 4) ram.set(a, seed ^ a);
  const link = entry === MODFF ? RETURN : entry === ROUNDF ? 0x11816e92 : 0x118173cc;
  const frame = entry === MODFF ? sp : sp - (entry === ROUNDF ? 24 : 8);
  const slot = entry === MODFF ? sp - (seed ? 36 : 32) : frame + 4;
  const saves: [address: number, ...data: number[]][] = [];
  if (entry === ROUNDF) saves.push([sp, seed ^ 0xb10], [sp - 8, seed ^ 0xa10, seed ^ 0xa11]);
  if (entry === TRUNCF) saves.push([sp, RETURN]);

  // Reuse the guarded RAM across the two calls, reversing their order by seed.
  for (const sign of seed ? [SIGN, 0] : [0, SIGN]) {
    const word = magnitude + sign;
    const [fraction, whole, nearest] = roundingWords(word);
    const events: Buffer[] = [];
    if (entry !== MODFF) events.push(boundary(entry, RETURN, sp, word));
    for (const [address, ...data] of saves) {
      events.push(access(STORE | address, ...data));
      data.forEach((v, i) => ram.set(address + 4 * i, v));
    }
    events.push(
      boundary(MODFF, link, frame, word, slot, ram.get(slot)!),
      access(STORE | slot, whole),
      boundary(link, link, frame, fraction),
    );
    ram.set(slot, whole);
    if (entry !== MODFF) {
      events.push(access(slot, whole));
      for (const save of saves.toReversed()) events.push(access(...save));
      events.push(boundary(RETURN, RETURN, sp, entry === TRUNCF ? whole : nearest));
    }
    events.push(words(...ram.values()));
    yield Buffer.concat(events);
  }
}

export function* roundingTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const magnitude of MAGNITUDES) {
      for (const entry of [MODFF, ROUNDF, TRUNCF]) yield* roundingPair(entry, seed, magnitude);
    }
  }
}

export function checkRtsRounding(bytes: Uint8Array): void {
  let offset = 0, trial = 0;
  for (const record of roundingTrials()) {
    const end = offset + record.length;
    if (!record.equals(bytes.subarray(offset, end))) throw new Error(`RTS rounding trial ${trial} mismatch`);
    offset = end;
    trial++;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing RTS rounding data");
}
