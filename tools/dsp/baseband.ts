// DSP 02-05 TX baseband through decimation and the next call boundaries.
import { createHash } from "node:crypto";
import { biquad32 } from "./biquad.ts";
import { bits, words } from "./words.ts";

const f = Math.fround;
// Stock-binary fingerprints for 0x11833268 (48 bytes) and 0x11833298 (32 bytes),
// shared with RX SSB quadrature in data/stock-2022-12.toml.
const STOCK_B_SHA256 = "3a49009d44dd0fb01df7de25c0b4d94d5024ca6e5c2c38d76c89d523674a8b6b";
const STOCK_A_SHA256 = "b3c54745d86b2644e02726288093d95145ad0db1e6713f2b12e9dc2480307f48";
const TABLE_B_BYTES = 48;
const TABLE_A_BYTES = 32;
const PREFIX_BYTES = TABLE_B_BYTES + TABLE_A_BYTES;

export function syntheticBasebandTables(): Buffer {
  return Buffer.concat([
    ...Array.from({ length: 4 }, () => words(bits(1), 0, 0)),
    Buffer.alloc(TABLE_A_BYTES),
  ]);
}

const syntheticTables = syntheticBasebandTables();

export function dcBlock(samples: readonly number[], previous: readonly [number, number]):
  [output: number[], saved: [number, number]] {
  // The DC blocker retains the last input and the rounded output.
  let [x1, y1] = previous;
  const pole = f(0.999);
  const result: number[] = [];
  for (const x of samples) {
    y1 = f(f(x + f(pole * y1)) - x1);
    x1 = x;
    result.push(y1);
  }
  return [result, [x1, y1]];
}

export function basebandAudio(bBytes: Uint8Array, aBytes: Uint8Array, varied: boolean): Buffer {
  if (bBytes.byteLength !== TABLE_B_BYTES || aBytes.byteLength !== TABLE_A_BYTES) {
    throw new Error("missing or malformed TX baseband coefficients");
  }
  const bBuf = Buffer.from(bBytes.buffer, bBytes.byteOffset, bBytes.byteLength);
  const aBuf = Buffer.from(aBytes.buffer, aBytes.byteOffset, aBytes.byteLength);
  const b = Array.from({ length: 12 }, (_, i) => bBuf.readFloatLE(4 * i));
  const a = Array.from({ length: 8 }, (_, i) => aBuf.readFloatLE(4 * i));
  let samples: number[];
  let dc: [number, number];
  let saved: number[];
  if (varied) {
    samples = Array.from({ length: 32 }, (_, i) => ((i * 7 + 4) % 29 - 11) / 16);
    dc = [0.125, -0.375];
    saved = Array.from({ length: 8 }, (_, i) => (i - 3) / 256);
  } else {
    samples = [1.0, ...Array(31).fill(0.0)];
    dc = [0.0, 0.0];
    saved = Array(8).fill(0.0);
  }
  [samples, dc] = dcBlock(samples, dc);
  const stages: number[][] = [samples];
  const history: [number, number][] = [];
  for (let i = 0; i < 4; i++) {
    let pair: [number, number];
    [samples, pair] = biquad32(samples, b.slice(3 * i, 3 * i + 3), a.slice(2 * i, 2 * i + 2), saved.slice(2 * i, 2 * i + 2));
    stages.push(samples);
    history.push(pair);
  }
  const decimated = [0, 8, 16, 24].map(i => samples[i]);
  return Buffer.concat([
    ...stages.map(stage => words(...stage.map(bits))),
    words(bits(dc[0]), bits(dc[1])),
    ...history.map(([s0, s1]) => words(bits(s0), bits(s1))),
    words(...decimated.map(bits)),
    words(...decimated.map(bits)),
  ]);
}

export function basebandCalls(mode: number): [target: number, arg: number, link: number][] {
  // Target, A4 and B3 at each immediate-return helper entry.
  const main = 0x11835ca8, copy = 0x11835cb8;
  const calls: [number, number, number][] = [
    [0, 1, 5].includes(mode) ? [0x1180a544, main, 0x1180ba38] : [0x1180a3ac, copy, 0x1180ba2c],
    [0x118112c4, main, 0x1180ba40],
    [0x118132cc, main, 0x1180ba48],
    [0x1180ad50, main, 0x1180ba50],
  ];
  if (mode === 6) calls.push([0x11812058, main, 0x1180ba60]);
  return calls;
}

export function* basebandTrials(tables: Uint8Array): Generator<Buffer> {
  if (tables.byteLength !== PREFIX_BYTES) throw new Error("missing or malformed TX baseband coefficients");
  const bBytes = tables.subarray(0, TABLE_B_BYTES);
  const aBytes = tables.subarray(TABLE_B_BYTES, PREFIX_BYTES);
  for (const varied of [false, true]) {
    const audio = basebandAudio(bBytes, aBytes, varied);
    for (let mode = 0; mode < 10; mode++) {
      const calls = Buffer.concat(basebandCalls(mode).map(call => words(...call)));
      yield Buffer.concat([audio, calls]);
    }
  }
}

export function syntheticBasebandReport(): Buffer {
  return Buffer.concat([syntheticTables, ...basebandTrials(syntheticTables)]);
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function checkBaseband(bytes: Uint8Array): { syntheticRecords: number; stockRecords: number } {
  if (bytes.byteLength < PREFIX_BYTES) throw new Error("missing or malformed TX baseband coefficients");
  const prefix = bytes.subarray(0, PREFIX_BYTES);
  const synthetic = syntheticTables.equals(prefix);
  if (!synthetic && (sha256(prefix.subarray(0, TABLE_B_BYTES)) !== STOCK_B_SHA256 ||
    sha256(prefix.subarray(TABLE_B_BYTES)) !== STOCK_A_SHA256)) {
    throw new Error("unexpected TX baseband coefficients");
  }
  let offset = PREFIX_BYTES, records = 0;
  for (const expected of basebandTrials(prefix)) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected TX baseband prefix at record ${records}`);
    }
    offset = end;
    records++;
  }
  if (offset !== bytes.byteLength) throw new Error("extra TX baseband data");
  return synthetic ? { syntheticRecords: records, stockRecords: 0 } : { syntheticRecords: 0, stockRecords: records };
}
