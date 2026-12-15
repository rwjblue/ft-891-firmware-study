// DSP 02-05 DNF command update only, ending at the leaf return.
import { createHash } from "node:crypto";
import { words } from "./words.ts";

const COMMAND = 0x11832098, COMPARE = 0x11822006;
const HEAD = 0x11823c38, LEAK = 0x11835e70, FRAME = 0x11835e74, ADAPT = FRAME + 2;
const WINDOWS = [
  [0x1181fff8, 0x11825c80], [0x11832090, 0x118320a8], [0x11835e68, 0x11835e84],
] as const;
const SEQUENCES = [
  [0, 0, 1, 1, 0x0101, 0x240c, 0x8000, 0, 0, 0x240c, 0x240c, 0xffff, 0],
  [0x1234, 0x1234, 0],
  [0x8000, 0x8000],
] as const;

type Width = 2 | 4 | 8;
type Access = { store: boolean; address: number; width: Width; word: number; byteStores?: true };

export function autoNotchUpdate(command: number, compare: number) {
  const accesses: Access[] = [
    { store: false, address: COMMAND, width: 2, word: command },
    { store: false, address: COMPARE, width: 2, word: compare },
  ];
  const store = (address: number, width: Width, word: number) => accesses.push({ store: true, address, width, word });
  // The comparison uses the signed command and the unsigned state halfword.
  if ((command << 16 >> 16) === compare) return { path: "hit", accesses } as const;
  accesses.push({ store: false, address: COMMAND, width: 2, word: command });
  store(COMPARE, 2, command);
  if (command === 0) return { path: "zeroMiss", accesses } as const;

  const bankSpan = (start: number, bytes: number, word: number) => {
    // The nonaligned doubleword stores report eight ordered byte accesses,
    // even at aligned addresses. The adaptation header uses aligned stores.
    for (let offset = 0; offset < bytes; offset += 8) {
      accesses.push({ store: true, address: start + offset, width: 8, word, byteStores: true });
    }
  };
  bankSpan(0x1182240c, 512, 0);
  bankSpan(0x1182290c, 896, 0);
  bankSpan(0x1182200c, 1024, 0);
  store(0x11822008, 2, 0);
  store(0x11822000, 4, 0);
  bankSpan(0x11823228, 512, 0);
  bankSpan(0x11823728, 896, 0);
  bankSpan(0x11822e28, 1024, 0);
  store(ADAPT, 2, 0);
  store(LEAK, 4, 0x3f7ffff8);
  store(0x11822e1c, 4, 0);
  store(0x11822e14, 4, 0);
  store(FRAME, 2, 0);
  store(0x11823c30, 4, 0x3f800000);
  store(0x11822e24, 2, 0);
  for (let offset = 0; offset < 64; offset += 8) store(HEAD + offset, 8, 0);
  return { path: "nonzeroMiss", accesses } as const;
}

function accessBytes(access: Access): Buffer {
  const { store, address, width, word, byteStores } = access;
  const tag = address | (store ? 0x80000000 : 0);
  const value = words(word, 0).subarray(0, width);
  if (byteStores) return Buffer.concat(Array.from(value, (byte, i) => Buffer.concat([words(tag + i), Buffer.of(1, byte)])));
  return Buffer.concat([words(tag), Buffer.of(width), value]);
}

// Every record is the complete ordered data-access stream, then a hash of the guarded RAM windows.
export function* rxAutoNotchUpdateTrials() {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const [initialCompare, ...commands] of SEQUENCES) {
      const ram = WINDOWS.map(([start, end]) => {
        const data = Buffer.alloc(end - start);
        for (let p = start; p < end; p += 4) data.writeUInt32LE((p ^ seed ^ 0x53535353) >>> 0, p - start);
        return { start, end, data };
      });
      const put = (address: number, width: Width, word: number) => {
        const window = ram.find(({ start, end }) => start <= address && address + width <= end);
        if (!window) throw new Error("out-of-range DNF state write");
        words(word, 0).copy(window.data, address - window.start, 0, width);
      };
      let compare: number = initialCompare;
      put(COMPARE, 2, compare);
      for (const [index, command] of commands.entries()) {
        const stamp = 0xa5a55010 + index;
        put(COMMAND, 2, command);
        for (const address of [0x1182200c, 0x11822e28, HEAD, FRAME]) put(address, 4, stamp);
        const { path, accesses } = autoNotchUpdate(command, compare);
        for (const { store, address, width, word } of accesses) {
          if (!store) continue;
          put(address, width, word);
          if (address === COMPARE) compare = word;
        }
        const hash = createHash("sha256");
        for (const { data } of ram) hash.update(data);
        yield { path, data: Buffer.concat([...accesses.map(accessBytes), hash.digest()]) };
      }
    }
  }
}

export function checkRxAutoNotchUpdate(bytes: Uint8Array) {
  let offset = 0, calls = 0, hits = 0, zeroMisses = 0, nonzeroMisses = 0;
  for (const { path, data } of rxAutoNotchUpdateTrials()) {
    const end = offset + data.length;
    const actual = bytes.subarray(offset, end);
    if (!data.equals(actual)) {
      const first = data.findIndex((byte, i) => byte !== actual[i]);
      throw new Error(`DNF update call ${calls} mismatch at record byte ${first}`);
    }
    offset = end;
    calls++;
    hits += Number(path === "hit");
    zeroMisses += Number(path === "zeroMiss");
    nonzeroMisses += Number(path === "nonzeroMiss");
  }
  if (offset !== bytes.length) throw new Error("trailing DNF update data");
  return { calls, hits, zeroMisses, nonzeroMisses };
}
