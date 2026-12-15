// DSP 02-05 CW keying envelope, not the pre-modulation INT5 fade.
import { bindCinitReport } from "./cinit-report.ts";
import { bits, words } from "./words.ts";

const BLOCK_SAMPLES = 32, INTERVALS = 96, CURVE_ENTRIES = INTERVALS + 3;
const SAMPLE_BYTES = 4 * BLOCK_SAMPLES, BLOCK_BYTES = SAMPLE_BYTES + 2;
const LINEAR_BLOCKS = 14, LINEAR_STEP = 1 / 432; // Round the gain, not the step.
const f = Math.fround;

// Analytical half-cosine with two unity guards; not the exact stock curve.
export function raisedCosineTable(): number[] {
  const table = Array.from({ length: INTERVALS + 1 }, (_, i) => f((1 - Math.cos(Math.PI * i / INTERVALS)) / 2));
  return [...table, 1, 1];
}

function validate(shape: number, keyDown: boolean): void {
  if (!Number.isInteger(shape) || shape < 1 || shape > 4) throw new Error("CW shape must be an integer from 1 to 4");
  if (typeof keyDown !== "boolean") throw new Error("key_down must be a boolean");
}

function samples(shapes: readonly number[], keyDown: boolean, table?: ArrayLike<number>): number[] {
  const gains: number[] = [];
  const endpoint = Number(keyDown), direction = keyDown ? 1 : -1;
  let linearGain = 1 - endpoint;
  let index = keyDown ? 0 : 94;
  const limit = keyDown ? 95 : 0;
  // The original shape seeds release even when the first block uses arithmetic.
  let substep = keyDown ? 0 : Math.max(2, 2 * (shapes[0] - 1));
  for (const shape of shapes) {
    if (shape === 1) {
      for (let i = 0; i < BLOCK_SAMPLES; i++) {
        // Compare before stepping: the attack can overshoot for one sample.
        linearGain = keyDown
          ? (linearGain < 1 ? f(linearGain + LINEAR_STEP) : 1)
          : (linearGain > LINEAR_STEP ? f(linearGain - LINEAR_STEP) : 0);
        gains.push(linearGain);
      }
      continue;
    }
    table ??= raisedCosineTable();
    if (table.length !== CURVE_ENTRIES) throw new Error("Expected 99 CW curve entries");
    const n = 2 * (shape - 1), reciprocal = f(1 / n);
    for (let i = 0; i < BLOCK_SAMPLES; i++) {
      if (index === limit) {
        gains.push(endpoint);
        continue;
      }
      const slope = f(reciprocal * f(table[index + 1] - table[index]));
      gains.push(f(table[index] + f(substep * slope)));
      // Use the old substep before rollover, even if the new N is smaller.
      const rollover = keyDown ? substep >= n - 1 : substep <= 1;
      if (rollover) {
        index += direction;
        // Only the new index is saved at the call boundary, not the local reset.
        if (i !== BLOCK_SAMPLES - 1) substep = keyDown ? 0 : n;
      } else {
        substep += direction;
      }
    }
  }
  return gains;
}

/** Predict a fresh edge (wire shape 1..4) through its last block. Shape 1 never reads a table. */
export function gainSamples(shape: number, keyDown: boolean, table?: ArrayLike<number>): number[] {
  validate(shape, keyDown);
  const blocks = shape === 1 ? LINEAR_BLOCKS : INTERVALS / BLOCK_SAMPLES * 2 * (shape - 1);
  return samples(Array<number>(blocks).fill(shape), keyDown, table);
}

/** Predict two blocks, applying the second selection at sample 33 without another key edge. */
export function changeSamples(shape: number, nextShape: number, keyDown: boolean, table?: ArrayLike<number>): number[] {
  validate(shape, keyDown);
  validate(nextShape, keyDown);
  return samples([shape, nextShape], keyDown, table);
}

export function* waveBlocks(
  table: ArrayLike<number>, shape: number, down: boolean,
  { varied, nextShape = shape }: { varied: boolean; nextShape?: number },
): Generator<Buffer> {
  const changed = nextShape !== shape;
  const gains = changed ? changeSamples(shape, nextShape, down, table) : gainSamples(shape, down, table);
  const activeBlocks = changed ? 2 : gains.length / BLOCK_SAMPLES - 1;
  // One further block exercises inactive pass-through or clearing.
  if (!changed) gains.push(...Array<number>(BLOCK_SAMPLES).fill(Number(down)));
  for (let start = 0; start < gains.length; start += BLOCK_SAMPLES) {
    const block = start / BLOCK_SAMPLES, bytes = Buffer.alloc(BLOCK_BYTES);
    for (let i = 0; i < BLOCK_SAMPLES; i++) {
      const input = varied ? (1 + (11 * block + i) % 31) / 32 : 1;
      bytes.writeFloatLE(gains[start + i] * input, i * 4);
    }
    bytes.writeUInt16LE(Number(block < activeBlocks), SAMPLE_BYTES);
    yield bytes;
  }
}

function checkCwWaveBlocks(bytes: Uint8Array, table: ArrayLike<number>): number {
  if (table?.length !== CURVE_ENTRIES) throw new Error("Expected 99 CW curve entries");
  let offset = 0;
  for (const varied of [false, true]) {
    for (let shape = 1; shape <= 4; shape++) {
      for (let nextShape = 1; nextShape <= 4; nextShape++) {
        for (const down of [true, false]) {
          let block = 0;
          for (const expected of waveBlocks(table, shape, down, { varied, nextShape })) {
            const end = offset + BLOCK_BYTES;
            if (!expected.equals(bytes.subarray(offset, end))) {
              throw new Error(
                `CW ramp mismatch: shape=${shape} next_shape=${nextShape} ` +
                `down=${down ? "True" : "False"} varied=${varied ? "True" : "False"} block ${block}`,
              );
            }
            offset = end;
            block++;
          }
        }
      }
    }
  }
  if (offset !== bytes.length) throw new Error("Unexpected trailing CW ramp data");
  return offset / BLOCK_BYTES;
}

/** Check the ramps report against an explicit 99-entry binary32 curve. */
export function checkCwWaves(bytes: Uint8Array, table: ArrayLike<number>): void {
  checkCwWaveBlocks(bytes, table);
}

// DSP 02-05 (data/stock-2022-12.toml), .cinit at 0x11831aa0: #521 head 96af38f7,
// Sim Acceptance DSP run 49577945767, core job 152661204716.
export const CW_CURVE_STOCK_SHA256 = "7166abff05a9257fd50175ec9c79c72c05f0f96c2ba8d0b0d64cf0a29d4433b7";

const cwWavesReport = {
  name: "CW ramps",
  tableBytes: 396,
  reportBytes: 40_560,
  stockSha256: CW_CURVE_STOCK_SHA256,
  syntheticTable: words(...raisedCosineTable().map(bits)),
};

/** Check the raw binary32le curve followed by the unchanged ramps report. */
export function checkCwWavesReport(bytes: Uint8Array): { syntheticBlocks: number; stockBlocks: number } {
  const { table, report, synthetic } = bindCinitReport(bytes, cwWavesReport);
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const curve = Array.from({ length: CURVE_ENTRIES }, (_, i) => view.getFloat32(4 * i, true));
  const blocks = checkCwWaveBlocks(report, curve);
  return { syntheticBlocks: synthetic ? blocks : 0, stockBlocks: synthetic ? 0 : blocks };
}
