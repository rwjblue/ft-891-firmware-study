// DSP 02-05 final RAM effects only. The caller supplies L2, including tables and controls.
const L2 = 0x11800000;
const f = Math.fround;

export function loadIfStages(ram: Buffer, state: number): void {
  const base = state - L2;
  for (const bank of [base + 36, base + 1024]) {
    const source = ram.readUInt32LE(bank + 4);
    if (source === ram.readUInt32LE(bank + 8)) continue;
    const count = ram.readUInt16LE(bank);
    if (![1, 7, 12].includes(count)) throw new RangeError("outside tested RX IF section counts");
    ram.writeUInt32LE(source, bank + 8);
    const start = source - L2;
    for (let j = 0; j < 12; j += 4) ram.writeUInt32LE(ram.readUInt32LE(start + j), bank + 16 + j);
    for (let i = 1; i < count; i++) {
      const at = bank + 16 + 12 * i;
      ram.writeFloatLE(1, at);
      ram.writeUInt32LE(ram.readUInt32LE(start + 8 + 4 * i), at + 4);
      ram.writeFloatLE(1, at + 8);
    }
  }
}

function step(hz: number): number {
  return f(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

export function buildSsbIf(ram: Buffer, state: number, width: number): void {
  const base = state - L2;
  const mode = ram.readUInt16LE(base);
  if (mode > 1) throw new RangeError("outside tested SSB modes");
  const cached = ram.readUInt16LE(base + 2 + 2 * mode);
  if (!Number.isInteger(width) || width < 0 || width > 20 || cached > 20) {
    throw new RangeError("outside tested SSB width rows");
  }
  const offsets = ram.readUInt32LE(0x35df8);
  if (offsets !== 0x1182d218 && offsets !== 0x1182d270) throw new RangeError("unknown SSB offset table");
  const high = ram.readFloatLE(0x2d090 + 4 * width);
  const ref = ram.readFloatLE(0x2d0e8 + 4 * cached);
  const offset = ram.readFloatLE(offsets - L2 + 4 * cached);
  const shift = ram.readInt16LE(0x3208e);
  ram.writeInt16LE(shift, 0x35dfc);
  ram.writeFloatLE(shift * 10, 0x35e00);
  ram.writeUInt32LE(0x1182d0e8, 0x35df4);
  ram.writeFloatLE(high, base + 1012);
  ram.writeFloatLE(step(high), base + 1016);
  ram.writeFloatLE(ref, base + 2000);
  ram.writeFloatLE(ref, base + 2004);
  ram.writeFloatLE(step(f(ref - offset + shift * 10)), base + 2008);
  for (const [bank, source, denominator] of [
    [base + 36, 0x1182d448, 0x1182d480], [base + 1024, 0x1182d608, 0x1182d640],
  ]) {
    ram.writeUInt16LE(12, bank);
    ram.writeUInt32LE(source, bank + 4);
    ram.writeUInt32LE(denominator, bank + 12);
  }
  loadIfStages(ram, state);
  for (const at of [base + 628, base + 1616, 0x2e370]) ram.fill(0, at, at + 384);
  for (const offset of [32, 1020, 2012]) ram.writeUInt32LE(0, base + offset);
}
