// DSP 02-05 DNR control prefix, from entry to the first biquad boundary.
import { words } from "./words.ts";

const dp = 0x11835d28, cacheAddress = 0x1182f5c4, commandAddress = 0x11832096;
const commands = [0, 0, 1, 2, 3, 4, 5, 6, 7, 7, 8, 8, 9, 10, 11, 12, 13, 14, 15, 15, 16, 16,
  0x7fff, 0x7fff, 0x8000, 0x8000, 0xffff, 0xffff, 0, 0];

export function dnrLevelUpdate(cache: number, command: number) {
  // The equality check compares a signed command with an unsigned cache.
  // A miss reloads the command unsigned before storing the raw halfword.
  const signedCommand = (command << 16) >> 16;
  const storeCache = signedCommand !== cache;
  const nextCache = storeCache ? command : cache;
  return { storeCache, nextCache, index: Math.min(nextCache, 15) };
}

function halfword(value: number): Buffer {
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function access(address: number, value: Buffer, store = false): Buffer {
  return Buffer.concat([words(store ? address | 0x80000000 : address), Buffer.of(value.length), value]);
}

function dnrUpdateTrial(variant: number, trial: number, cache: number, command: number) {
  const seed = variant === 0 ? 0x5a5a5a5a : 0xa5a5a5a5;
  const sp = 0x11835d20 - 0x200 * variant, samples = 0x118264a0 + 0x600 * variant;
  const link = 0x11800000 + 32 * variant, frame = sp - 448, stackStart = sp - 456;
  function guard(start: number, size: number): Buffer {
    return Buffer.from(Array.from({ length: size }, (_, i) => 0x80 | ((13 * (start + i) + seed) & 0x7f)));
  }
  const state = guard(0x1182f570, 112), commandRam = guard(0x11832090, 16);
  const input = guard(samples - 8, 208), stack = guard(stackStart, 464), near = guard(0x11835eb0, 16);
  state.writeUInt16LE(cache, cacheAddress - 0x1182f570);
  commandRam.writeUInt16LE(command, commandAddress - 0x11832090);
  for (let i = 0; i < 48; i++) {
    const sample = (i === 0 ? trial - 16 : i - 24) / 8;
    input.writeFloatLE(variant === 0 ? sample : -sample, 8 + 4 * i);
  }
  const before = Buffer.concat([state, commandRam, input, stack, near]);

  // Stock ABI save: one word and six descending doublewords, low register first.
  const saves = [words(dp), words(seed ^ 0x38, seed ^ 0x3c), words(seed ^ 0x1030, seed ^ 0x1034),
    words(seed ^ 0x30, seed ^ 0x34), words(seed ^ 0x1028, seed ^ 0x102c), words(seed ^ 0x28, seed ^ 0x2c),
    words(seed ^ 0x1008, link)];
  const events = saves.map((data, i) => {
    const address = sp - 8 * i;
    data.copy(stack, address - stackStart);
    return access(address, data, true);
  });
  const expected = dnrLevelUpdate(cache, command);
  events.push(access(cacheAddress, halfword(cache)), access(commandAddress, halfword(command)));
  if (expected.storeCache) {
    events.push(access(commandAddress, halfword(command)), access(cacheAddress, halfword(command), true));
    state.writeUInt16LE(expected.nextCache, cacheAddress - 0x1182f570);
  }
  const trace = Buffer.concat(events);
  const boundary = words(0x11811aa8, 0x1180da10, 0x1180da98, frame, dp, expected.index,
    samples, 0x11833030, 0x11833078, 0x1182f578, frame + 0xc8, 48);
  const after = Buffer.concat([state, commandRam, input, stack, near]);
  return { ...expected, fields: [
    ["seed", words(seed)], ["prepared RAM", before], ["trace length", words(trace.length)],
    ["ordered accesses", trace], ["first biquad boundary", boundary], ["final RAM", after],
  ] as const };
}

export function checkRxDnrUpdate(report: Uint8Array) {
  let offset = 0, entries = 0, cacheStores = 0, clampedLevels = 0;
  for (const variant of [0, 1]) {
    let cache = 999; // Provided to the update entry; initialization did not run.
    for (const [trial, command] of commands.entries()) {
      const expected = dnrUpdateTrial(variant, trial, cache, command);
      for (const [field, bytes] of expected.fields) {
        const actual = report.subarray(offset, offset + bytes.length);
        if (!bytes.equals(actual)) {
          const byte = bytes.findIndex((value, i) => value !== actual[i]);
          throw new Error(`DNR update trial ${entries}: ${field} mismatch at byte ${byte}`);
        }
        offset += bytes.length;
      }
      cache = expected.nextCache;
      entries++;
      cacheStores += Number(expected.storeCache);
      clampedLevels += Number(command > expected.index);
    }
  }
  if (offset !== report.length) throw new Error("trailing DNR update data");
  return { entries, cacheStores, clampedLevels };
}
