// DSP 02-05 isolated dsp_dnr_init, including the return-delay stores.
import { words } from "./words.ts";

const workingRam = 0x1182f570, alpha = 0x11835eb8, dp = 0x11835d28;
const seeds = [0x5a5a5a5a, 0xa5a5a5a5];

function store(address: number, width: 2 | 4 | 8, value = 0): Buffer {
  const data = Buffer.alloc(width);
  if (width === 2) data.writeUInt16LE(value);
  if (width === 4) data.writeUInt32LE(value);
  return Buffer.concat([words(address | 0x80000000), Buffer.of(width), data]);
}

function clearDoublewords(first: number, count: number, second?: number): Buffer[] {
  return Array.from({ length: count }, (_, i) => second === undefined
    ? [store(first + 8 * i, 8)]
    : [store(first + 8 * i, 8), store(second + 8 * i, 8)]).flat();
}

function initEvents(): Buffer {
  return Buffer.concat([
    ...clearDoublewords(0x1182f7d8, 64),
    store(0x1182f5bc, 4),
    ...clearDoublewords(0x1182f578, 8),
    ...clearDoublewords(0x1182f5d8, 16),
    ...clearDoublewords(0x1182f9d8, 24, 0x1182fbd8),
    ...clearDoublewords(0x1182fdd8, 88),
    store(0x1182f5c0, 2),
    store(0x1182f5b8, 4),
    store(alpha, 4, 0x3f7fbe77),
    store(0x1182f5d0, 4),
    store(0x1182f5c8, 4),
    store(0x1182f5c4, 2, 999),
    store(0x1182f5c6, 2),
    store(0x1182f5cc, 4),
    store(0x1182f5c2, 2),
  ]);
}

function poison(start: number, bytes: number, seed: number): Buffer {
  return Buffer.from(Array.from({ length: bytes }, (_, i) => {
    const address = start + i;
    return 0x80 | ((37 * address + (address >>> 7) + seed) & 0x7f);
  }));
}

function initState(seed: number, sp: number) {
  const work = poison(workingRam, 0xe70, seed);
  const near = poison(alpha - 8, 24, seed);
  const command = poison(0x11832090, 16, seed);
  const stack = poison(sp - 8, 16, seed);
  const before = Buffer.concat([work, near, command, stack]);
  for (const [start, end] of [[0x1182f578, 0x1182f5d4], [0x1182f5d8, 0x1182f658],
    [0x1182f7d8, 0x1182fa98], [0x1182fbd8, 0x1182fc98], [0x1182fdd8, 0x11830098]]) {
    work.fill(0, start - workingRam, end - workingRam);
  }
  work.writeUInt16LE(999, 0x1182f5c4 - workingRam);
  near.writeUInt32LE(0x3f7fbe77, 8);
  return { before, after: Buffer.concat([work, near, command, stack]) };
}

export function checkRxDnrInit(report: Uint8Array) {
  const events = initEvents();
  let offset = 0;
  for (const [trial, seed] of seeds.entries()) {
    const link = 0x11800000 + 32 * trial, sp = 0x11835d20 - 256 * trial;
    const { before, after } = initState(seed, sp);
    for (const [field, expected] of [
      ["seed", words(seed)], ["initial state", before], ["access length", words(events.length)],
      ["ordered accesses", events], ["return registers", words(link, link, sp, dp)], ["final state", after],
    ] as const) {
      const actual = report.subarray(offset, offset + expected.length);
      if (!expected.equals(actual)) {
        const byte = expected.findIndex((value, i) => value !== actual[i]);
        throw new Error(`DNR init trial ${trial}: ${field} mismatch at byte ${byte}`);
      }
      offset += expected.length;
    }
  }
  if (offset !== report.length) throw new Error("trailing DNR init data");
  return { calls: 2, alignedDoublewordStores: 448 };
}
