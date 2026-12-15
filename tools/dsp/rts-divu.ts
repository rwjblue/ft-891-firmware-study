const STACK = 0x11835d20, RETURN = 0x11800000;
const SEEDS = [0, 0x5a5a5a5a];
const MAX = 0xffffffff, HIGH = 0x80000000;

type Operands = [dividend: number, divisor: number];

function neighbors(boundary: number, divisor: number): Operands[] {
  return [-1, 0, 1].map(delta => [boundary + delta, divisor]);
}

const operands: readonly Operands[] = [
  [0, 1], [0, MAX], [37, 5], [5, 37], [MAX, 1], [MAX, 3], [MAX, MAX], [MAX, HIGH],
  [HIGH, HIGH + 1], [HIGH + 1, 3], [HIGH, 1], [MAX - 1, MAX],
  ...[2, 7, 15, 16, 30].flatMap(k => neighbors(2 ** k, 2 ** k)),
  ...neighbors(32_768 * 65_537, 65_537),
];

export function checkRtsDivu(bytes: Uint8Array) {
  // LE u32: seed, entry A4/B4, result A4, return PC/B3/B15, access trace bytes, distinct written bytes.
  const recordBytes = 9 * 4;
  const expectedBytes = SEEDS.length * operands.length * recordBytes;
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(`RTS divu report length mismatch: expected ${expectedBytes}, got ${bytes.byteLength}`);
  }

  const report = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let calls = 0;
  for (const seed of SEEDS) {
    for (const [dividend, divisor] of operands) {
      const word = (index: number) => report.getUint32(calls * recordBytes + 4 * index, true);
      const entryA4 = word(1), entryB4 = word(2);
      if (entryB4 === 0) throw new Error(`RTS divu trial ${calls}: zero divisor`);
      if (word(0) !== seed || entryA4 !== dividend || entryB4 !== divisor) {
        throw new Error(`RTS divu trial ${calls}: seed or operands mismatch`);
      }
      if (BigInt(word(3)) !== BigInt(entryA4) / BigInt(entryB4)) {
        throw new Error(`RTS divu trial ${calls}: quotient mismatch`);
      }
      if (word(4) !== RETURN || word(5) !== RETURN || word(6) !== STACK) {
        throw new Error(`RTS divu trial ${calls}: return PC, link or stack mismatch`);
      }
      if (word(7) !== 0 || word(8) !== 0) throw new Error(`RTS divu trial ${calls}: unexpected data access`);
      calls++;
    }
  }
  return { calls };
}
