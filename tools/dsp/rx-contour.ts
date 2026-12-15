// DSP 02-05 RX Contour caller windows; no coefficient or sample arithmetic.
import { words } from "./words.ts";

const INIT = 0x11811e6c, UPDATE = 0x11811d60, RUN = 0x11811e8c;
const STATE = 0x118332b8, COMMAND = 0x118320a0, STACK = 0x11835d20;
const RETURN = 0x11800000, LINK = 0x11811e70, STORE = 0x80000000;

type Control = [cached: number, gate: number, freq: number, level: number, width: number];
const controls: Control[] = [
  [7, 1, 0x8007, -2, 3], [7, 1, 0, 4, 0], [0, 0, 1, -2, 3], [0, 0, 0, -2, 3],
  [0, 0, 0x1000, -2, 0], [0, 0, 0, -4, 3], [7, 1, 0x1000, -2, 3], [7, 1, 7, -3, 3],
  [7, 1, 7, -2, 0], [7, 1, 0xffff, -32768, 0x7fff], [7, 0, 7, -2, 3], [0, 0x8000, 0, -2, 3],
  [7, 1, 8, -2, 3], [7, 1, 7, 2, 0x8000], [7, 1, 7, -2, 0xffff], [7, 0, 0x1008, -3, 0],
];

function half(x: number): Buffer {
  return words(x).subarray(0, 2);
}

function float(x: number): Buffer {
  const data = Buffer.alloc(4);
  data.writeFloatLE(x);
  return data;
}

function* windows(seed: number, entry: number, [cached, gate, freq, level, width]: Control): Generator<Buffer> {
  const guard = (at: number, size: number) =>
    Buffer.from(Array.from({ length: size }, (_, i) => 128 + (((at + i) ^ seed) & 127)));
  const reg = (offset: number) => seed ? seed ^ offset : 0;
  const block = STACK - (seed ? 768 : 512), runner = entry === RUN;
  const state = guard(STATE - 8, 88), commands = guard(COMMAND - 4, 14), stack = guard(STACK - 24, 36);
  Buffer.concat([half(cached), half(-2), half(3)]).copy(state, 8);
  state.writeUInt16LE(gate, 30);
  Buffer.concat([half(freq), half(level), half(width)]).copy(commands, 4);

  for (let pass = 0; pass < (runner ? 1 : 2); pass++) {
    const events: Buffer[] = [];
    function boundary(pc: number, ...registers: number[]) {
      events.push(words(pc), Buffer.of(0), words(...registers));
    }
    function access(address: number, size: number, write?: Buffer) {
      const [image, offset] = address >= STACK - 24 ? [stack, address - STACK + 24] :
        address >= STATE ? [state, address - STATE + 8] : [commands, address - COMMAND + 4];
      if (write) write.copy(image, offset);
      events.push(words(write ? address | STORE : address), Buffer.of(size), Buffer.from(image.subarray(offset, offset + size)));
    }
    function store(offset: number, data: Buffer) {
      access(STATE + offset, data.length, data);
    }
    boundary(entry, RETURN, STACK, block);
    access(STACK, 4, words(runner ? reg(0x1034) : RETURN));
    if (runner) access(STACK - 8, 8, words(reg(40), reg(44)));
    if (entry === INIT) {
      boundary(UPDATE, LINK, STACK - 8);
      access(STACK - 8, 4, words(LINK));
    }

    const levelMiss = state.readInt16LE(10) !== level;
    // A high-bit width misses even on a repeat of the same unsigned word.
    const widthMiss = state.readInt16LE(12) !== width;
    const code = freq % 4096, codeMiss = code !== state.readUInt16LE(8);
    const opening = state.readUInt16LE(30) === 0;
    if (runner) {
      for (const offset of [2, 4]) {
        access(STATE + offset, 2);
        access(COMMAND + offset, 2);
      }
    } else {
      access(COMMAND + 2, 2);
      access(STATE + 2, 2);
    }
    if (levelMiss) access(COMMAND + 2, 2);
    if (!runner) {
      access(COMMAND + 4, 2);
      access(STATE + 4, 2);
    }
    if (levelMiss) store(12, float(level));
    if (widthMiss) access(COMMAND + 4, 2);
    if (levelMiss) store(2, half(level));
    if (widthMiss) {
      store(4, half(width));
      store(16, float(width || 0.5));
    }
    access(COMMAND, 2);
    access(STATE, 2);
    if (codeMiss) {
      access(COMMAND, 2);
      store(0, half(code));
      if (!code) {
        store(22, half(0));
      } else {
        access(STATE + 22, 2);
        if (runner) store(22, half(1));
        store(8, float(code * 10));
        if (!runner && opening) store(32, words(0, 0));
        if (!runner) store(22, half(1));
        if (opening) store(24, words(0, 0));
        if (runner && opening) store(32, words(0, 0));
      }
    }
    if (codeMiss ? code !== 0 : levelMiss || widthMiss) {
      boundary(0x11811c00, runner ? 0x11811fa4 : 0x11811e66, STACK - (entry === UPDATE ? 8 : 16));
    }
    if (entry === INIT) {
      access(STACK - 8, 4);
      boundary(LINK, LINK, STACK - 8);
      store(32, words(0, 0));
      store(24, words(0, 0));
    }
    if (runner) access(STATE + 22, 2);
    if (runner && state.readUInt16LE(30)) {
      boundary(0x11811aa8, 0x11811fdc, STACK - 16, block, STATE + 40, STATE + 60, STATE + 24, block, 48);
    } else {
      if (runner) access(STACK - 8, 8);
      access(STACK, 4);
      boundary(RETURN, RETURN, STACK);
    }
    yield Buffer.concat([...events, state, commands, stack, guard(block - 8, 208)]);
  }
}

export function* rxContourTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const entry of [INIT, UPDATE, RUN]) {
      for (const row of entry === INIT ? controls.slice(0, 3) : controls) yield* windows(seed, entry, row);
    }
  }
}

export function checkRxContour(data: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const expected of rxContourTrials()) {
    if (!expected.equals(data.subarray(offset, offset + expected.length))) throw new Error(`RX Contour record ${records} mismatch`);
    offset += expected.length;
    records++;
  }
  if (offset !== data.length) throw new Error("extra RX Contour data");
  return { records };
}
