type Store = readonly [address: number, bytes: Buffer];
const zero8 = Buffer.alloc(8);

function zeroPairs(start: number, end: number): Store[] {
  return Array.from({ length: (end - start) / 8 }, (_, i) => [start + 8 * i, zero8]);
}

export function syntheticRxDnrInitReport(): Buffer {
  const spectrum: Store[] = [];
  for (let offset = 0; offset < 192; offset += 8) {
    spectrum.push([0x1182f9d8 + offset, zero8], [0x1182fbd8 + offset, zero8]);
  }
  const stores: Store[] = [
    ...zeroPairs(0x1182f7d8, 0x1182f9d8), [0x1182f5bc, Buffer.alloc(4)],
    ...zeroPairs(0x1182f578, 0x1182f5b8), ...zeroPairs(0x1182f5d8, 0x1182f658),
    ...spectrum, ...zeroPairs(0x1182fdd8, 0x11830098),
    [0x1182f5c0, Buffer.alloc(2)], [0x1182f5b8, Buffer.alloc(4)],
    [0x11835eb8, Buffer.of(0x77, 0xbe, 0x7f, 0x3f)], [0x1182f5d0, Buffer.alloc(4)],
    [0x1182f5c8, Buffer.alloc(4)], [0x1182f5c4, Buffer.of(0xe7, 0x03)],
    [0x1182f5c6, Buffer.alloc(2)], [0x1182f5cc, Buffer.alloc(4)], [0x1182f5c2, Buffer.alloc(2)],
  ];
  const events = Buffer.concat(stores.map(([address, data]) => {
    const record = Buffer.alloc(5 + data.length);
    record.writeUInt32LE(0x80000000 + address);
    record[4] = data.length;
    data.copy(record, 5);
    return record;
  }));
  const trials = [[0x5a5a5a5a, 0x11800000, 0x11835d20], [0xa5a5a5a5, 0x11800020, 0x11835c20]];
  return Buffer.concat(trials.map(([seed, link, sp]) => {
    const windows = [[0x1182f570, 3696], [0x11835eb0, 24], [0x11832090, 16], [sp - 8, 16]];
    const before = windows.map(([base, length]) => Buffer.from(Array.from({ length }, (_, i) => {
      const address = base + i;
      return 128 + (37 * (address % 128) + Math.floor(address / 128) + seed % 128) % 128;
    })));
    const after = before.map(data => Buffer.from(data));
    for (const [address, data] of stores) {
      const window = windows.findIndex(([start, length]) => address >= start && address + data.length <= start + length);
      if (window < 0) throw new Error("synthetic DNR store outside seeded state");
      data.copy(after[window], address - windows[window][0]);
    }
    const seedWord = Buffer.alloc(4), eventLength = Buffer.alloc(4), returned = Buffer.alloc(16);
    seedWord.writeUInt32LE(seed);
    eventLength.writeUInt32LE(events.length);
    [link, link, sp, 0x11835d28].forEach((word, i) => returned.writeUInt32LE(word, i * 4));
    return Buffer.concat([seedWord, ...before, eventLength, events, returned, ...after]);
  }));
}
