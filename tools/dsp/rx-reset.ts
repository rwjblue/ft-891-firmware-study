// DSP 02-05 scope and RX IF filter startup resets, distinct from mode changes.
import { words } from "./words.ts";

const STACK = 0x11835d20, STORE = 0x80000000;
const SCOPE = 0x118329d0, FILTER = 0x1182db8c;
const SHIFT = 0x11835dfc, HZ = 0x11835e00, READY = 0x11835e06;

function resetEvents(scope: boolean, seed: number): Buffer {
  const events: Buffer[] = [];
  function access(address: number, width: 1 | 2 | 4 | 8, value = 0): void {
    events.push(words(address), Buffer.of(width), words(value, 0).subarray(0, width));
  }

  if (scope) {
    access(STORE | STACK, 4, 0x11800000);
    for (let i = 0; i < 96; i += 8) access(STORE | (SCOPE + i), 8);
    for (let i = 96; i < 104; i++) access(STORE | (SCOPE + i), 1);
    access(STACK, 4, 0x11800000);
  } else {
    const saved44 = seed ? seed ^ 44 : 0, saved40 = seed ? seed ^ 40 : 0;
    access(STORE | STACK, 4, saved44);
    access(STORE | (STACK - 4), 4, saved40);
    // Clear a word to align the paired stores, then finish the tail byte by byte.
    access(STORE | FILTER, 4);
    for (let i = 4; i < 2004; i += 8) access(STORE | (FILTER + i), 8);
    for (let i = 2004; i < 2016; i++) access(STORE | (FILTER + i), 1);
    // Mode is one halfword store; the ten widths are stored as individual bytes.
    access(STORE | FILTER, 2, 999);
    for (let i = 2; i < 22; i++) access(STORE | (FILTER + i), 1, 999 >>> (8 * (i % 2)));
    access(STACK - 4, 4, saved40);
    access(STORE | SHIFT, 2, 999);
    access(STORE | HZ, 4);
    access(STORE | READY, 2);
    access(STACK, 4, saved44);
  }
  return Buffer.concat(events);
}

// Build final memory independently of the access trace, including the untouched neighbors.
function resetImage(scope: boolean, poison: number): Buffer {
  const cache = Buffer.alloc(20, words(0x4c314d23));
  if (scope) return Buffer.concat([Buffer.alloc(40, poison), Buffer.alloc(104), Buffer.alloc(108, poison), cache]);

  const state = Buffer.alloc(2016);
  for (let i = 0; i < 11; i++) state.writeUInt16LE(999, 2 * i);
  cache.writeUInt16LE(999, 4);
  cache.writeUInt32LE(0, 8);
  cache.writeUInt16LE(0, 14);
  return Buffer.concat([Buffer.alloc(12, poison), state, Buffer.alloc(388, poison), cache]);
}

export function* rxResetTrials(): Generator<Buffer> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const poison of [0xa5, 0x5a, 0xff]) {
      for (const scope of [true, false]) {
        const events = resetEvents(scope, seed), image = resetImage(scope, poison);
        // The second call repeats every store without reseeding memory.
        for (let pass = 0; pass < 2; pass++) yield Buffer.concat([events, image]);
      }
    }
  }
}

export function checkRxResets(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const record of rxResetTrials()) {
    if (!record.equals(bytes.subarray(offset, offset + record.length))) {
      throw new Error(`unexpected RX reset record ${records}`);
    }
    offset += record.length;
    records++;
  }
  if (offset !== bytes.length) throw new Error("extra RX reset records");
  return { records };
}
