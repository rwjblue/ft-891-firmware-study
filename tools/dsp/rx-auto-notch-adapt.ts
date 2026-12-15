// DSP 02-05, 0x11806b74: adaptation-state reset, not a sample or command update.
import { createHash } from "node:crypto";
import { words } from "./words.ts";

const BANK0 = 0x11822000, BANK1 = 0x11822e1c, HEADER = 0x11823c38;
const LEAK = 0x11835e70, FRAME = 0x11835e74, FLAG = 0x11835e76;
const RESET_LEAK = 0x3f7ffff8;
const WINDOWS = [[0x1181fff8, 0x11825c80], [0x11832090, 0x118320a8], [0x11835e68, 0x11835e84]] as const;
const SEEDS = [0, 0x5a5a5a5a];

type Store = readonly [address: number, width: 1 | 2 | 4 | 8, value: number];

function* resetStores(): Generator<Store> {
  for (const bank of [BANK0, BANK1]) {
    // The probe sees eight ascending byte accesses per nonaligned doubleword
    // instruction, even where the effective address is aligned.
    for (const [offset, length] of [[0x40c, 512], [0x90c, 896], [0xc, 1024]]) {
      for (let i = 0; i < length; i++) yield [bank + offset + i, 1, 0];
    }
    if (bank === BANK0) {
      yield [bank + 8, 2, 0];
      yield [bank, 4, 0];
    }
  }
  yield [FLAG, 2, 0];
  yield [LEAK, 4, RESET_LEAK];
  yield [BANK1, 4, 0];
  yield [BANK0 + 0xe14, 4, 0];
  yield [FRAME, 2, 0];
  // An integer addition of eight to the word, not a binary32 addition.
  yield [BANK1 + 0xe14, 4, RESET_LEAK + 8];
  yield [BANK1 + 8, 2, 0];
  for (let i = 0; i < 64; i += 8) yield [HEADER + i, 8, 0];
}

export function* rxAutoNotchAdaptTrials() {
  const stores = [...resetStores()];
  const events = stores.map(([address, width, value]) =>
    Buffer.concat([words(address | 0x80000000), Buffer.of(width), words(value, 0).subarray(0, width)]));
  for (const seed of SEEDS) {
    const ram = WINDOWS.map(([lo, hi]) => {
      const data = Buffer.alloc(hi - lo);
      for (let at = lo; at < hi; at += 4) data.writeUInt32LE((at ^ seed ^ 0x53535353) >>> 0, at - lo);
      return { lo, hi, data };
    });
    function write(at: number, data: Buffer) {
      const win = ram.find(({ lo, hi }) => at >= lo && at + data.length <= hi);
      if (!win) throw new Error("automatic notch reset store outside guarded RAM");
      data.copy(win.data, at - win.lo);
    }
    for (const [at, val] of [[0x11832098, seed ? 0x8001 : 0], [BANK0 + 6, seed ? 0x1234 : 0xabcd],
      [FRAME, seed ? 0xffff : 0], [FLAG, seed ? 0x8001 : 0]]) write(at, words(val).subarray(0, 2));
    for (const [at, val] of [[0x11835e78, seed ? 0x80000000 : 0x7f800001],
      [BANK0 + 0x40c, seed ? 0x80000000 : 0x7fc12345],
      [BANK1 + 0x40c, seed ? 0x7fc12345 : 0x80000000]]) write(at, words(val));
    for (let pass = 0; pass < 2; pass++) {
      for (const [address, width, value] of stores) write(address, words(value, 0).subarray(0, width));
      const sha = createHash("sha256");
      for (const { data } of ram) sha.update(data);
      yield { events, digest: sha.digest() };
    }
  }
}

export function checkRxAutoNotchAdapt(report: Buffer) {
  let offset = 0, calls = 0, stores = 0;
  for (const { events, digest } of rxAutoNotchAdaptTrials()) {
    for (const [i, event] of events.entries()) {
      if (!event.equals(report.subarray(offset, offset + event.length))) {
        throw new Error(`RX automatic notch adaptation call ${calls}, store ${i} mismatch`);
      }
      offset += event.length;
    }
    if (!digest.equals(report.subarray(offset, offset + digest.length))) {
      throw new Error(`RX automatic notch adaptation call ${calls} guarded state mismatch`);
    }
    offset += digest.length;
    calls++;
    stores += events.length;
  }
  if (offset !== report.length) throw new Error("trailing RX automatic notch adaptation data");
  return { calls, stores };
}
