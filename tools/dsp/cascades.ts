// DSP 02-05 four-sample TX passband cascades and UART-driven live passband checks.
import { biquad4 } from "./biquad.ts";
import { FILTERS } from "./passband.ts";
import { bits, words } from "./words.ts";

type Pair = [number, number];
type Tables = ReadonlyMap<number, Uint8Array>;

export const PASSBAND_TABLE_LAYOUT: readonly (readonly [address: number, size: number])[] = FILTERS.flatMap(
  ([bp, ap, n]) => [[bp, 12 * n], [ap, 8 * n]] as const,
);
export const PASSBAND_PREFIX_BYTES = PASSBAND_TABLE_LAYOUT.reduce((sum, [, size]) => sum + size, 0);

// Each probe block starts with a fresh impulse. The 0x55 change to filter 0
// arrives one byte per block; all later writes complete between blocks.
// [mode, selector after the parser, active filter or null for bypass]
export const BAND_CHANGES: readonly (readonly [mode: number, selector: number, index: number | null])[] = [
  [0, 4, 4], [0, 4, 4], [0, 4, 4], [0, 0, 0], [0, 0, 0], [0, 4, 4],
  [1, 4, 4], [7, 3, 6], [6, 3, null], [6, 2, null], [5, 2, 2],
];

function coefficients(tables: Tables, index: number): [b: number[], a: number[], count: number] {
  const [bp, ap, n] = FILTERS[index];
  const rawB = tables.get(bp), rawA = tables.get(ap);
  if (rawB?.byteLength !== 12 * n || rawA?.byteLength !== 8 * n) {
    throw new Error(`missing or malformed TX passband filter ${index}`);
  }
  const bView = new DataView(rawB.buffer, rawB.byteOffset, rawB.byteLength);
  const aView = new DataView(rawA.buffer, rawA.byteOffset, rawA.byteLength);
  const b = Array.from({ length: 3 * n }, (_, i) => bView.getFloat32(4 * i, true));
  const a = Array.from({ length: 2 * n }, (_, i) => aView.getFloat32(4 * i, true));
  return [b, a, n];
}

function apply(samples: readonly number[], history: Pair[], b: readonly number[], a: readonly number[], count: number): number[] {
  let out = [...samples];
  for (let j = 0; j < count; j++) {
    [out, history[j]] = biquad4(out, b.slice(3 * j, 3 * j + 3), a.slice(2 * j, 2 * j + 2), history[j]);
  }
  return out;
}

function packHistory(history: readonly Pair[]): Buffer {
  return words(...history.flatMap(([s0, s1]) => [bits(s0), bits(s1)]));
}

export function* cascadeBlocks(tables: Tables): Generator<[index: number, block: number, data: Buffer]> {
  for (let index = -1; index < FILTERS.length; index++) {
    let b: number[], a: number[], history: Pair[];
    if (index === -1) {
      b = [0.5, 0.25, 0.125];
      a = [0.125, -0.0625];
      history = [[0.25, -0.5]];
    } else {
      let n: number;
      [b, a, n] = coefficients(tables, index);
      history = Array.from({ length: n }, () => [0, 0]);
    }
    for (let block = 0; block < 4; block++) {
      const input = block
        ? Array.from({ length: 4 }, (_, i) => (((4 * block + i) * 7) % 17 - 8) / 16)
        : [1, 0, 0, 0];
      const samples = apply(input, history, b, a, history.length);
      yield [index, block, Buffer.concat([words(...samples.map(bits)), packHistory(history)])];
    }
  }
}

export function checkCascades(actual: Uint8Array, tables: Tables): number {
  let offset = 0, blocks = 0;
  for (const layout of ["in-place", "separate"]) {
    for (const [index, block, expected] of cascadeBlocks(tables)) {
      const end = offset + expected.length;
      if (!expected.equals(actual.subarray(offset, end))) {
        throw new Error(`unexpected TX cascade ${index}, block ${block} (${layout})`);
      }
      offset = end;
      blocks++;
    }
  }
  if (offset !== actual.byteLength) throw new Error("unexpected trailing TX cascade data");
  return blocks;
}

export function* switchedBlocks(tables: Tables): Generator<Buffer> {
  let history: Pair[] = Array.from({ length: 16 }, () => [0, 0]);
  let previous = 0;
  for (const [mode, , index] of BAND_CHANGES) {
    if (mode !== previous) history = Array.from({ length: 16 }, () => [0, 0]);
    let data = [1, 0, 0, 0];
    if (index !== null) {
      // A shorter filter leaves the unused suffix in place, not zeroed.
      const [b, a, count] = coefficients(tables, index);
      data = apply(data, history, b, a, count);
    }
    yield Buffer.concat([words(...data.map(bits)), packHistory(history)]);
    previous = mode;
  }
}

export function checkLiveBand(actual: Uint8Array, tables: Tables): number {
  let offset = 0, blocks = 0;
  for (const word of [0x0032, 0xab57]) {
    let block = 0;
    for (const audio of switchedBlocks(tables)) {
      const [mode, selector, index] = BAND_CHANGES[block];
      const slot52 = block < 4 ? 0x0032 : word;
      const header = Buffer.alloc(8);
      header.writeUInt16LE(mode, 0);
      header.writeUInt16LE(slot52, 2);
      header.writeUInt16LE(selector, 4);
      header.writeUInt16LE(index === null ? 0 : 1, 6);
      const expected = Buffer.concat([header, audio]);
      const end = offset + expected.length;
      if (!expected.equals(actual.subarray(offset, end))) {
        throw new Error(`unexpected live passband block ${block} (0x52=0x${word.toString(16).padStart(4, "0")})`);
      }
      offset = end;
      block++;
      blocks++;
    }
  }
  if (offset !== actual.byteLength) throw new Error("unexpected trailing live passband data");
  return blocks;
}

function unpackPassbandPrefix(bytes: Uint8Array): [tables: Map<number, Uint8Array>, body: Uint8Array] {
  if (bytes.byteLength < PASSBAND_PREFIX_BYTES) throw new Error("missing or malformed TX passband tables");
  const tables = new Map<number, Uint8Array>();
  let offset = 0;
  for (const [address, size] of PASSBAND_TABLE_LAYOUT) {
    tables.set(address, bytes.subarray(offset, offset + size));
    offset += size;
  }
  return [tables, bytes.subarray(offset)];
}

export function checkCascadesReport(bytes: Uint8Array): { blocks: number } {
  const [tables, body] = unpackPassbandPrefix(bytes);
  return { blocks: checkCascades(body, tables) };
}

export function checkLiveBandReport(bytes: Uint8Array): { blocks: number } {
  const [tables, body] = unpackPassbandPrefix(bytes);
  return { blocks: checkLiveBand(body, tables) };
}

export function syntheticPassbandPrefix(): Buffer {
  return Buffer.concat(FILTERS.flatMap(([, , n]) => [
    ...Array.from({ length: n }, () => words(bits(1), 0, 0)),
    Buffer.alloc(8 * n),
  ]));
}
