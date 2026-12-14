// DSP 02-05: final RAM at the sample entry, not a model of the dispatcher.
const L2 = 0x11800000;
const arms = {
  cw: { modes: [2, 7], command: 0x32074 },
  rtty: { modes: [3, 8], command: 0x32076 },
  data: { modes: [4, 9], command: 0x32078 },
};
const f = Math.fround;

function step(hz: number): number {
  return f(f(hz * f(1 / 96000)) * f(2 * Math.PI));
}

function setBank(ram: Buffer, bank: number, count: number, source: number, denominator: number) {
  ram.writeUInt16LE(count, bank);
  ram.writeUInt32LE(source, bank + 4);
  ram.writeUInt32LE(denominator, bank + 12);
  if (ram.readUInt32LE(bank + 8) === source) return;
  ram.writeUInt32LE(source, bank + 8);
  const start = source - L2;
  ram.copy(ram, bank + 16, start, start + 12);
  for (let i = 1; i < count; i++) {
    const at = bank + 16 + 12 * i;
    ram.writeFloatLE(1, at);
    ram.writeUInt32LE(ram.readUInt32LE(start + 8 + 4 * i), at + 4);
    ram.writeFloatLE(1, at + 8);
  }
}

// Caller supplies the arm and comparison slot. Only a build writes the active slot.
export function selectCwDataIf(ram: Buffer, state: number, arm: keyof typeof arms, slot: number, gate: number): boolean {
  if (state !== 0x1182db8c && state !== 0x1182db8c + 4096) throw new RangeError("unexpected RX IF state address");
  const base = state - L2;
  const active = ram.readUInt16LE(base);
  const { modes, command } = arms[arm];
  if (!modes.includes(slot) || !modes.includes(active) || (gate !== 0 && gate !== 1)) {
    throw new RangeError("outside tested CW/RTTY/DATA RX IF controls");
  }
  if (gate) return false;
  const raw = ram.readUInt16LE(command);
  if (raw === ram.readUInt16LE(base + 2 + 2 * slot)) return false;

  const index = Math.min(raw, 16);
  ram.writeUInt16LE(index, base + 2 + 2 * active);
  ram.writeUInt16LE(index, 0x35e04);
  if (index < 10) {
    setBank(ram, base + 36, 24, 0x1182d320, 0x1182d388);
    setBank(ram, base + 1024, 24, 0x1182d4e0, 0x1182d548);
  } else {
    setBank(ram, base + 36, 12, 0x1182d448, 0x1182d480);
    setBank(ram, base + 1024, 12, 0x1182d608, 0x1182d640);
  }
  const center = ram.readFloatLE(0x2d140 + 4 * index);
  const high = ram.readFloatLE(0x2d188 + 4 * index);
  const ref = ram.readFloatLE(0x2d1d0 + 4 * index);
  const offset = ram.readFloatLE(0x2d2c8 + 4 * index);
  const shift = ram.readInt16LE(0x3208e);
  ram.writeFloatLE(center, base + 24);
  ram.writeFloatLE(step(center), base + 28);
  ram.writeFloatLE(high, base + 1012);
  ram.writeFloatLE(step(high), base + 1016);
  ram.writeFloatLE(ref, base + 2000);
  ram.writeFloatLE(ref, base + 2004);
  ram.writeFloatLE(step(f(ref - offset + 10 * shift)), base + 2008);
  ram.writeUInt32LE(0x1182d1d0, 0x35df4);
  ram.writeUInt32LE(0x1182d2c8, 0x35df8);
  ram.writeInt16LE(shift, 0x35dfc);
  ram.writeFloatLE(10 * shift, 0x35e00);
  for (const start of [base + 628, base + 1616, 0x2e370]) ram.fill(0, start, start + 384);
  for (const at of [32, 1020, 2012]) ram.writeUInt32LE(0, base + at);
  ram.writeUInt16LE(1, 0x35e06);
  return true;
}
