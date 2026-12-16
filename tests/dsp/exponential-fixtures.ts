// These records use only invented table payloads and independent expected result/row pairs.
type Call = readonly [input: number, result: number, rows?: readonly [number, number]];

const EXPF: readonly Call[] = [
  [0, 0x3f800000], [0x80000000, 0x3f800000],
  [0x38000000, 0x3f800100], [0xb8000000, 0x3f7ffe00],
  [0x3f800000, 0x402df854, [1, 6]], [0xbf800000, 0x3ebc5ab2, [2, 4]],
  [0x3a800000, 0x3f802004, [0, 0]], [0xba800000, 0x3f7fc008, [0, 0]],
];
const POW10F: readonly Call[] = [
  [0, 0x3f800000], [0x80000000, 0x3f800000],
  [0x38000000, 0x3f80024d], [0xb8000000, 0x3f7ffb65],
  [0x3f800000, 0x41200000, [1, 4]], [0xbf800000, 0x3dcccccd, [2, 6]],
  [0x3a800000, 0x3f8049c4, [0, 0]], [0xba800000, 0x3f7f6ccd, [0, 0]],
];

type Window = "coefficients" | "lookup";
type Alteration = { window: Window; address?: number; payload?: boolean };

function words(...values: number[]): Buffer {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeUInt32LE(value, 4 * index));
  return bytes;
}

function makeReport(cases: readonly Call[], entry: number, tiny: [number, number], reduced: [number, number],
    coefficientsAt: number, lookupAt: number, coefficientTag: number, lookupTag: number, alteration?: Alteration) {
  const coefficients = words(coefficientTag + 1, coefficientTag + 2, coefficientTag + 3);
  const lookup = Buffer.concat(Array.from({ length: 7 }, (_, row) => words(lookupTag + row, lookupTag + 0x100 + row)));
  if (alteration?.window === "coefficients") {
    coefficientsAt = alteration.address ?? coefficientsAt;
    if (alteration.payload) coefficients[8] ^= 1;
  } else if (alteration?.window === "lookup") {
    lookupAt = alteration.address ?? lookupAt;
    if (alteration.payload) lookup[8] ^= 1;
  }
  function read(address: number, data: Buffer, offset: number, width: number) {
    return Buffer.concat([words(address + offset), Buffer.of(width), data.subarray(offset, offset + width)]);
  }
  const calls = [0, 0x5a5a5a5a].flatMap((seed, frame) => cases.map(([input, result, rows], i) => {
    const stack = frame === 0 ? 0x11835d20 : 0x11835c20;
    const events = rows ? Buffer.concat([
      read(coefficientsAt, coefficients, 0, 4), read(coefficientsAt, coefficients, 8, 4),
      read(coefficientsAt, coefficients, 4, 4), read(lookupAt, lookup, 8 * rows[0], 8),
      read(lookupAt, lookup, 8 * rows[1], 8),
    ]) : Buffer.alloc(0);
    return Buffer.concat([
      words(entry, seed, i, input, 0x11800000, 0x11800000, stack, result,
        ...(rows ? reduced : tiny), Number(rows !== undefined), 0, events.length),
      words(0x80 | (frame ? 0x00800000 : 0), 0, rows ? 0x80 : 0, 1, 0),
      words(...Array.from({ length: 10 }, (_, reg) => seed ^ (reg + 1)), 0x11835d28),
      words(...Array.from({ length: 10 }, (_, offset) => seed ^ (stack - 32 + 4 * offset)),
        seed ^ 0x1182cfd8, seed ^ 0x1182cfdc, seed ^ 0x1182cfe0),
      events,
    ]);
  }));
  return Buffer.concat([words(coefficientsAt, 12), coefficients, words(lookupAt, 56), lookup, ...calls]);
}

export function syntheticExpfReport(alteration?: Alteration) {
  return makeReport(EXPF, 0x11815360, [0x118153a8, 0x118153c0], [0x1181546e, 0x11815480],
    0x1181ebc0, 0x118172c0, 0x65787000, 0x1200, alteration);
}

export function syntheticPow10fReport(alteration?: Alteration) {
  return makeReport(POW10F, 0x118151ac, [0x11815224, 0x1181523c], [0x118152ec, 0x118152fc],
    0x1181ebb0, 0x1181eb60, 0x706f7700, 0x3400, alteration);
}
