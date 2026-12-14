// DSP 02-05 isolated calls. Access widths and ordering are those of the packet executor.
import { words } from "./words.ts";

const MEMSET = 0x11816780, MEMCPY = 0x11816c20, COPY_FLOAT_BLOCK = 0x11817180;
const DST = 0x11820800, SRC = 0x11820200, STORE = 0x80000000;
const RETURN = 0x11800000, SP = 0x11835d20;
const idle = Buffer.of(0xff);

function trial(entry: number, seed: number, dst: number, b4: number, n: number): Buffer {
  const report = [words(entry, dst, b4, n)];
  const target = Buffer.alloc(n + 16);
  const source = Buffer.alloc(n + 16);
  for (let i = 0; i < target.length; i++) {
    target[i] = 0x40 | ((i ^ seed) & 63);
    source[i] = 0x80 | ((37 * i + seed) & 127);
  }
  const block = entry === COPY_FLOAT_BLOCK;
  const size = block ? n & ~3 : n;
  if (block) source.set(words(0x80000000, 0x3f800001, 0x7fc12345, 1), 8);
  if (entry === MEMSET) target.fill(b4 & 255, 8, 8 + n);
  else source.copy(target, 8, 8, 8 + size);

  let written = 0, read = 0;
  function store(width: number) {
    report.push(words(STORE | (dst + written)), Buffer.of(width), target.subarray(8 + written, 8 + written + width));
    written += width;
  }
  function readTo(end: number) {
    const width = block ? 4 : 1;
    while (read < end) {
      report.push(words(b4 + read), Buffer.of(width), source.subarray(8 + read, 8 + read + width));
      read += width;
    }
  }
  function writeTo(end: number) {
    while (written < end) store(block ? 4 : 1);
  }

  if (entry === MEMSET) {
    const gap = -dst & 7;
    if (n > gap) {
      for (const width of [1, 2, 4]) if (gap & width) store(width);
    }
    while (n - written >= 16) {
      store(8);
      store(8);
    }
    // The last two bits select a split pair and a single byte, respectively.
    const tail = n - written;
    writeTo(n - (tail & 3));
    if (tail & 2) store(1);
    report.push(idle);
    if (tail & 2) store(1);
    report.push(idle);
    if (tail & 1) store(1);
  } else if (!block && n < 24) {
    readTo(n);
    writeTo(n % 8);
    report.push(idle);
    writeTo(Math.min(n, written + 8));
    report.push(idle);
    writeTo(n);
  } else {
    // Byte copies finish a short prefix first. The loops then read ahead
    // three groups of eight bytes or seven individual 32-bit words.
    const prefix = block ? 0 : 16 + n % 8;
    const group = block ? 4 : 8;
    const lead = block ? 28 : 24;
    readTo(prefix);
    writeTo(prefix);
    while (read < size) {
      if (read - written === lead) writeTo(written + group);
      readTo(read + group);
    }
    writeTo(size);
    report.push(idle, idle);
  }
  report.push(words(RETURN, RETURN, SP, dst), target);
  if (entry !== MEMSET) report.push(source);
  return Buffer.concat(report);
}

export function* memoryTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (let n = 0; n <= 17; n++) yield trial(MEMSET, seed, DST, 0x123456a5, n);
    for (let gap = 1; gap <= 7; gap++) {
      for (const n of [gap - 1, gap, gap + 1, gap + 31]) {
        yield trial(MEMSET, seed, DST + 8 - gap, 0x123456a5, n);
      }
    }
    yield trial(MEMSET, seed, DST, 0, 32);
    yield trial(MEMSET, seed, DST, -1, 33);
    for (let n = 0; n <= 32; n++) yield trial(MEMCPY, seed, DST + n % 8, SRC + 3 * n % 8, n);
    for (let i = 0; i < 8; i++) yield trial(MEMCPY, seed, DST + i, SRC + 7 - i, 48 + i);
    for (const n of [40, 128]) yield trial(MEMCPY, seed, DST, SRC, n);
    for (const n of [16, 17, 18, 19, 20, 24, 28, 32, 35, 128]) {
      yield trial(COPY_FLOAT_BLOCK, seed, DST + (n & 4), SRC + ((n >> 1) & 4), n);
    }
  }
}

export function checkMemoryHelpers(bytes: Uint8Array): void {
  let offset = 0, index = 0;
  for (const expected of memoryTrials()) {
    if (!expected.equals(bytes.subarray(offset, offset + expected.length))) {
      throw new Error(`unexpected DSP memory trial ${index}`);
    }
    offset += expected.length;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra DSP memory data");
}
