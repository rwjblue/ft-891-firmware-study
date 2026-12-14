// DSP 02-05: stop at the first transfer from each ISTP slot, before executing its target.
const istp = 0x11802000;
const stack = 0x11835d20;
const nmi = istp + 32;
const targets = new Map([
  [0, 0x11800020],
  [4, 0x11812ae0],
  [5, 0x11803b98],
  [6, 0x1180f454],
  [7, 0x11812e20],
  [8, 0x1180f6c0],
  [15, 0x11816f00],
]);

function transfer(entry: number, target: number, b0: number, sp: number): Buffer {
  const data = Buffer.alloc(5 * 12 + 2 * 9);
  let offset = 0;
  function words(...values: number[]) {
    for (const value of values) offset = data.writeUInt32LE(value >>> 0, offset);
  }
  function access(address: number) {
    words(address);
    data[offset++] = 4;
    words(b0);
  }

  words(entry, b0, sp);
  access(0x80000000 | (sp - 4)); // Store B0.
  words(entry + 12, target, sp - 4);
  access(sp - 4); // Reload B0.
  // Only SP has been restored at the start of the last delay cycle.
  words(entry + 24, target, sp);
  words(target, b0, sp);
  words(b0 ^ 0xaaaaaaaa, b0, b0 ^ 0x55555555);
  return data;
}

export function* istpTrials(): Generator<{ slot: number; sp: number; data: Buffer }> {
  for (let slot = 0; slot < 16; slot++) {
    const entry = istp + 32 * slot;
    const target = targets.get(slot) ?? nmi;
    for (const [seed, sp] of [[0x13579bdf, stack], [0xeca86420, stack - 0x100]]) {
      yield { slot, sp, data: transfer(entry, target, seed ^ slot, sp) };
    }
  }
}

export function checkIstpVectors(bytes: Uint8Array): void {
  let offset = 0;
  for (const { slot, sp, data } of istpTrials()) {
    const end = offset + data.length;
    if (!data.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected ISTP transfer (slot ${slot}, SP 0x${sp.toString(16)})`);
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing ISTP data");
}
