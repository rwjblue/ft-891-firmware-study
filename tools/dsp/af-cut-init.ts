// DSP 02-05 boot AF and RX cut entries, separate from TX/RX switch dispatch.
import { words } from "./words.ts";

const SP = 0x11835d20, STORE = 0x80000000, AF_LINK = 0x11811a28;
const AF_WINDOWS = [[0x1182a898, 2064], [0x11831018, 1520], [0x11832220, 24], [0x11835e90, 48], [SP - 72, 80]];
const CUT_WINDOWS = [[0x118330a0, 208], [SP - 12, 20]];
type Entry = "chain" | "high" | "low";

// Replay the stores into seeded RAM. The Python stock oracle instead builds the final images by extent.
function* calls(entry: Entry, seed: number): Generator<Buffer> {
  const windows = (entry === "chain" ? AF_WINDOWS : CUT_WINDOWS).map(([base, length]) => {
    const memory = Buffer.alloc(length);
    for (let i = 0; i < length; i++) memory[i] = 0x80 | ((base + i) ^ seed);
    return { base, memory };
  });
  const events: Buffer[] = [];
  const reg = (offset: number) => seed ? seed ^ offset : 0;

  function ram(address: number, width: number): Buffer {
    for (const { base, memory } of windows) {
      const offset = address - base;
      if (offset >= 0 && offset + width <= memory.length) return memory.subarray(offset, offset + width);
    }
    throw new Error("outside AF/cut init windows");
  }

  function store(address: number, width = 8, low = 0, high = 0): void {
    const data = words(low, high).subarray(0, width);
    events.push(words(STORE | address), Buffer.of(width), data);
    ram(address, width).set(data);
  }

  function restore(address: number, width: number): void {
    events.push(words(address), Buffer.of(width), Buffer.from(ram(address, width)));
  }

  function boundary(pc: number, ...registers: number[]): void {
    events.push(words(pc), Buffer.of(0), words(...registers));
  }

  function clearPrefix(): void {
    for (let i = 0; i < 72; i += 8) {
      store(0x11831020 + i);
      store(0x11831068 + i);
    }
  }

  function resampler(): void {
    const sp = SP - 16;
    boundary(0x1181180c, AF_LINK, sp);
    store(sp, 4, 0x11835d28);
    store(sp - 8, 8, reg(56), reg(60));
    store(sp - 16, 8, reg(0x1030), 0x11800000);
    store(sp - 24, 8, reg(48), reg(52));
    store(sp - 32, 8, reg(0x1028), reg(0x102c));
    store(sp - 40);
    store(sp - 48, 8, 5, AF_LINK);
    clearPrefix();
    const tx = 0x118311e0, rx = 0x11831300;
    for (const [line, desc, handle] of [[tx, 0x1183141c, 0x11835eac], [rx, 0x1183142c, 0x11835eb0]]) {
      for (let i = 0; i < 71; i++) store(line + 4 * i, 4);
      [line, 0x11831150, 71, 0].forEach((word, i) => store(desc + 4 * i, 4, word));
      store(handle, 4, desc);
    }
    for (let i = 0; i < 280; i += 8) {
      store(tx + i);
      store(rx + i);
    }
    store(rx + 280, 4);
    store(tx + 280, 4);
    for (let i = 0; i < 144; i += 8) {
      store(0x11831440 + i);
      store(0x118314d0 + i);
    }
    store(0x11835eb4, 2);
    store(0x11832228);
    store(0x11835eb6, 2);
    for (let i = 0; i < 128; i++) store(0x11831580 + i, 1);
    for (let i = 48; i > 0; i -= 8) restore(sp - i, 8);
    restore(sp, 4);
    boundary(AF_LINK, AF_LINK, sp);
  }

  for (let pass = 0; pass < 2; pass++) {
    events.length = 0;
    if (entry === "chain") {
      store(SP, 4, reg(0x1034));
      store(SP - 8, 8, reg(40), reg(44));
      for (let i = 0; i < 32; i += 8) {
        for (const section of [2, 0, 3, 1, 4]) store(0x118310b0 + 32 * section + i);
      }
      clearPrefix();
      resampler();
      for (let i = 0; i < 2048; i += 8) store(0x1182a8a0 + i);
      for (const index of [0, 2, 3, 1]) store(0x11835e98 + 2 * index, 2);
      restore(SP - 8, 8);
    } else {
      const high = entry === "high";
      const base = high ? 0x11833108 : 0x118330a8, link = high ? 0x118115a8 : 0x11810d18;
      store(SP, 4, reg(44));
      store(SP - 4, 4, reg(40));
      boundary(0x11816780, link, SP - 8, base, 0, 96);
      for (let i = 0; i < 96; i += 8) store(base + i);
      boundary(link, link, SP - 8);
      restore(SP - 4, 4);
      for (const i of high ? [8, 0] : [0, 8]) store(base + i, 2, 999);
    }
    restore(SP, 4);
    yield Buffer.concat([...events, ...windows.map(window => window.memory)]);
  }
}

export function* afCutInitTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const entry of ["chain", "high", "low"] as const) yield* calls(entry, seed);
  }
}

export function checkAfCutInit(bytes: Uint8Array): { records: number } {
  let offset = 0, index = 0;
  for (const record of afCutInitTrials()) {
    if (!record.equals(bytes.subarray(offset, offset + record.length))) {
      throw new Error(`unexpected AF/cut init record ${index}`);
    }
    offset += record.length;
    index++;
  }
  if (offset !== bytes.length) throw new Error("extra AF/cut init data");
  return { records: index };
}
