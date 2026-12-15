// Synthetic ABI fixtures with literal results independent of the checker.
const SCALES = [
  [0x3ff0000000000000n, 0, 0x3ff0000000000000n],
  [0xbff0000000000000n, 1, 0xc000000000000000n],
  [0x3fe0000000000000n, 1, 0x3ff0000000000000n],
  [0xc000000000000000n, -1, 0xbff0000000000000n],
  [0x3ff123456789abcdn, 11, 0x40a123456789abcdn],
  [0xbff123456789abcdn, -11, 0xbf4123456789abcdn],
  [0x3ff0000000000001n, -1, 0x3fe0000000000001n],
  [0x3fefffffffffffffn, 1, 0x3fffffffffffffffn],
  [0x3ff0000000000000n, -1022, 0x0010000000000000n],
  [0x3ff0000000000000n, 1023, 0x7fe0000000000000n],
  [0x0010000000000000n, 1022, 0x3ff0000000000000n],
  [0x7fefffffffffffffn, -1023, 0x3fffffffffffffffn],
  [0x0010000000000000n, 0, 0x0010000000000000n],
  [0x7fefffffffffffffn, 0, 0x7fefffffffffffffn],
] as const;

const FRAMES = [[0, 0x11835d20], [0x5a5a5a5a, 0x11835c20]] as const;

function record(seed: number, sp: number, index: number, input: bigint, scale: number, output: bigint): Buffer {
  const header = Buffer.alloc(48);
  header.writeUInt32LE(0x118158c0, 0);
  header.writeUInt32LE(seed, 4);
  header.writeUInt32LE(index, 8);
  header.writeBigUInt64LE(input, 12);
  header.writeInt32LE(scale, 20);
  header.writeUInt32LE(0x11800000, 24);
  header.writeUInt32LE(0x11800000, 28);
  header.writeUInt32LE(sp, 32);
  header.writeBigUInt64LE(output, 36);
  const guards = Buffer.alloc(52);
  for (let i = 0; i < 40; i += 4) guards.writeUInt32LE((sp - 32 + i) ^ seed, i);
  for (let i = 0; i < 12; i += 4) guards.writeUInt32LE((0x1182cfd8 + i) ^ seed, 40 + i);
  return Buffer.concat([header, guards]);
}

export function syntheticRtsLdexpDReport(): Buffer {
  return Buffer.concat(FRAMES.flatMap(([seed, sp]) => SCALES.map(([input, scale, output], index) =>
    record(seed, sp, index, input, scale, output))));
}
