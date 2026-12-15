// Synthetic entry windows. The transition outcomes are pinned separately from the model.
const cases: readonly (readonly [command: number, cacheStore: boolean, index: number])[] = [
  [0, true, 0], [0, false, 0], [1, true, 1], [2, true, 2], [3, true, 3], [4, true, 4],
  [5, true, 5], [6, true, 6], [7, true, 7], [7, false, 7], [8, true, 8], [8, false, 8],
  [9, true, 9], [10, true, 10], [11, true, 11], [12, true, 12], [13, true, 13], [14, true, 14],
  [15, true, 15], [15, false, 15], [16, true, 15], [16, false, 15], [0x7fff, true, 15], [0x7fff, false, 15],
  [0x8000, true, 15], [0x8000, true, 15], [0xffff, true, 15], [0xffff, true, 15], [0, true, 0], [0, false, 0],
];

function dwords(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32LE(value >>> 0, 4 * i));
  return bytes;
}

function guard(address: number, length: number, seed: number): Buffer {
  const bytes = Buffer.alloc(length);
  for (let i = 0, low = (13 * address + seed) % 128; i < length; i++, low = (low + 13) % 128) {
    bytes[i] = 128 + low;
  }
  return bytes;
}

export function syntheticDnrUpdateRecords(): Buffer[] {
  const records: Buffer[] = [];
  for (const [seed, sp, sample, link, sign] of [
    [0x5a5a5a5a, 0x11835d20, 0x118264a0, 0x11800000, 1],
    [0xa5a5a5a5, 0x11835b20, 0x11826aa0, 0x11800020, -1],
  ]) {
    let previous = 999;
    for (const [trial, [command, store, index]] of cases.entries()) {
      const before = Buffer.concat([
        guard(0x1182f570, 112, seed), guard(0x11832090, 16, seed), guard(sample - 8, 208, seed),
        guard(sp - 456, 464, seed), guard(0x11835eb0, 16, seed),
      ]);
      before.writeUInt16LE(previous, 84);
      before.writeUInt16LE(command, 118);
      before.writeFloatLE(sign * (trial - 16) / 8, 136);
      for (let i = 1; i < 48; i++) before.writeFloatLE(sign * (i - 24) / 8, 136 + 4 * i);
      const after = Buffer.from(before);
      const trace = Buffer.alloc(store ? 115 : 101);
      let next = 0;
      function event(tag: number, value: Buffer) {
        trace.writeUInt32LE(tag, next);
        trace[next + 4] = value.length;
        value.copy(trace, next + 5);
        next += 5 + value.length;
      }
      const saved = [
        [0, 0x11835d28], [-8, seed ^ 56, seed ^ 60], [-16, seed ^ 4144, seed ^ 4148],
        [-24, seed ^ 48, seed ^ 52], [-32, seed ^ 4136, seed ^ 4140], [-40, seed ^ 40, seed ^ 44],
        [-48, seed ^ 4104, link],
      ];
      for (const [offset, ...data] of saved) {
        const bytes = dwords(...data);
        event(0x80000000 + sp + offset, bytes);
        bytes.copy(after, 792 + offset);
      }
      event(0x1182f5c4, before.subarray(84, 86));
      event(0x11832096, before.subarray(118, 120));
      if (store) {
        event(0x11832096, before.subarray(118, 120));
        event(0x9182f5c4, before.subarray(118, 120));
        after.writeUInt16LE(command, 84);
      }
      records.push(Buffer.concat([dwords(seed), before, dwords(trace.length), trace,
        dwords(0x11811aa8, 0x1180da10, 0x1180da98, sp - 0x1c0, 0x11835d28, index, sample,
          0x11833030, 0x11833078, 0x1182f578, sp - 0xf8, 48), after]));
      previous = command;
    }
  }
  return records;
}

export function syntheticDnrUpdateReport(): Buffer {
  return Buffer.concat(syntheticDnrUpdateRecords());
}
