// DSP 02-05 TX EQ: ordered accesses around supplied math and four-sample in-place sections.
import { biquadEvents } from "./biquad.ts";
import { bindCinitReport } from "./cinit-report.ts";
import { bits, value, words } from "./words.ts";

export const TX_EQ_GAIN_ADDRESS = 0x118327d0;
const STATE = 0x11832d60, COMMAND = 0x118320c4, STORE = 0x80000000;
const TX_SP = 0x11835d20 - 384, BLOCK = TX_SP + 264;
const BAND_COUNT = 3, BAND_BYTES = 72, CONTROLS_PER_BAND = 3;
const MAX_LEVEL = 40, GAIN_COUNT = 2 * MAX_LEVEL + 1;
const INIT_LINKS = [0x11811284, 0x1181128a, 0x11811290];
const RUN_LINKS = [0x118112e0, 0x118112f0, 0x11811302];
const SECTION_LINKS = [0x11811338, 0x11811368, 0x11811394];
const f = Math.fround;

function signed(word: number): number {
  return (word << 16) >> 16;
}

function floats(data: Buffer, offset: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => data.readFloatLE(offset + 4 * i));
}

// Public fixture from tests/test_dsp_tx_eq.py, not stock coefficients.
export function syntheticTxEqGainTable(): Buffer {
  return words(...Array.from({ length: GAIN_COUNT }, (_, i) => bits(1 + (i - MAX_LEVEL) / 64)));
}

export class TxEq {
  private readonly seed: number;
  private readonly gains: number[];
  private readonly ram: Buffer;
  private readonly blocks: Buffer;
  private events: Buffer[] = [];

  // Supply the 81 little-endian binary32 gains in order from −40 to +40.
  constructor(seed: number, gainTable: Uint8Array) {
    if (gainTable?.byteLength !== 4 * GAIN_COUNT) throw new Error("missing or malformed TX EQ gain table");
    const data = new DataView(gainTable.buffer, gainTable.byteOffset, gainTable.byteLength);
    this.gains = Array.from({ length: GAIN_COUNT }, (_, i) => data.getFloat32(4 * i, true));
    this.seed = seed;
    const fill = seed || 0xa5a5a5a5;
    this.ram = words(...Array.from({ length: BAND_COUNT * BAND_BYTES / 4 + 2 }, (_, i) => fill ^ (STATE - 4 + 4 * i)));
    this.blocks = Buffer.concat([words(fill ^ (BLOCK - 4)), Buffer.alloc(32), words(fill ^ (BLOCK + 32))]);
  }

  private access(address: number, data: number, size: 1 | 2 | 4 = 4): void {
    this.events.push(words(address), Buffer.of(size), words(data).subarray(0, size));
  }

  private load(offset: number, size: 2 | 4 = 2): number {
    const data = this.ram.readUIntLE(4 + offset, size);
    this.access(STATE + offset, data, size);
    return data;
  }

  private store(offset: number, data: number, size: 1 | 2 | 4 = 2): void {
    this.access(STORE | (STATE + offset), data, size);
    this.ram.writeUIntLE(data, 4 + offset, size);
  }

  private initialize(): void {
    // Three interleaved records, not a clear of the 216-byte buffer.
    for (const offset of [2, 148, 4, 80, 146, 152, 12, 16, 8, 0, 156, 92, 144, 74, 84, 88, 72, 76, 160, 164, 20]) {
      const field = offset % BAND_BYTES;
      if (field >= 8 && field <= 16) this.store(offset, bits(9999), 4);
      else this.store(offset, field === 20 ? 0 : 9999);
    }
  }

  private coefficients(base: number): void {
    const level = signed(this.load(base + 2));
    if (level < -MAX_LEVEL || level > MAX_LEVEL) throw new Error("TX EQ gain outside the tested table");
    const frequency = value(this.load(base + 8, 4));
    const index = MAX_LEVEL + level, gain = this.gains[index];
    const gainWord = bits(gain);
    this.access(TX_EQ_GAIN_ADDRESS + 4 * index, gainWord);
    this.store(base + 12, gainWord, 4);
    const width = value(this.load(base + 16, 4));
    const angle = f(f(frequency * f(2 * Math.PI)) * f(1 / 12000));
    const divisor = f(2 * width * (gain < 1 ? gain : 1));
    // Controlled results, not division or cosine implementations.
    const [ratio, pole, cosine] = this.seed ? [0.125, 0.375, -0.25] : [0.375, 0.25, 0.5];
    this.events.push(words(0x11810ff0, bits(angle), bits(divisor)),
      words(0x11811004, bits(1 - ratio), bits(1 + ratio)), words(0x1181100c, bits(angle)));
    const middle = f(-cosine * (1 + pole));
    const change = f(f(gain - 1) * (1 - pole) / 2);
    for (const [offset, a, b] of [[56, 1, middle], [64, pole, 0], [48, pole - change, 0], [40, 1 + change, middle]]) {
      for (const [i, byte] of words(bits(a), bits(b)).entries()) this.store(base + offset + i, byte, 1);
    }
  }

  private update(band: number, controls: readonly number[], link: number): void {
    const base = BAND_BYTES * band, firstControl = CONTROLS_PER_BAND * band;
    this.events.push(words(link, STATE + base, 0x5c + firstControl));
    const command = (field: number) => {
      const i = firstControl + field, word = controls[i] & 0xffff;
      this.access(COMMAND + 2 * i, word, 2);
      return signed(word);
    };

    // Unsigned cached frequency and width miss on repeated high-bit commands.
    let refresh = false;
    if (this.load(base) !== command(0)) {
      this.store(base, command(0) & 0xffff);
      const frequency = this.load(base);
      this.store(base + 20, Number(frequency !== 0));
      if (frequency) {
        this.store(base + 8, bits(100 * frequency), 4);
        refresh = true;
      }
    }
    let level = signed(this.load(base + 2)) !== command(1) ? command(1) : undefined;
    let width = command(2) !== this.load(base + 4) ? command(2) : undefined;
    if (level !== undefined) {
      this.store(base + 2, level & 0xffff);
      level = signed(this.load(base + 2));
    }
    if (width !== undefined) {
      this.store(base + 4, width & 0xffff);
      width = this.load(base + 4);
    }
    if (level !== undefined) this.store(base + 12, bits(level), 4);
    if (width !== undefined) this.store(base + 16, bits(width || 0.5), 4);
    if (refresh || level !== undefined || width !== undefined) this.coefficients(base);
  }

  private section(band: number): void {
    const base = BAND_BYTES * band, link = SECTION_LINKS[band];
    const call = { link, sp: TX_SP - 56, src: BLOCK, dst: BLOCK, bp: STATE + base + 40,
      ap: STATE + base + 60, hp: STATE + base + 24 };
    const accesses: Buffer[] = [];
    const { output, next0, next1 } = biquadEvents(accesses, call, floats(this.blocks, 4, 4),
      floats(this.ram, 4 + base + 40, 3), floats(this.ram, 4 + base + 60, 2), floats(this.ram, 4 + base + 24, 2));
    // TX EQ records only the entry link and accesses. Omit the return boundary, not the last history store.
    accesses[0] = words(link);
    accesses.splice(-2, 1);
    this.events.push(...accesses);
    words(...output.map(bits)).copy(this.blocks, 4);
    words(bits(next0), bits(next1)).copy(this.ram, 4 + base + 24);
  }

  // Apply optional gate overrides before command updates; serialize events, guarded RAM and guarded samples.
  block(controls: readonly number[], { init = false, gates = [] }: { init?: boolean; gates?: readonly number[] } = {}): Buffer {
    if (controls.length !== BAND_COUNT * CONTROLS_PER_BAND) throw new Error("expected nine TX EQ controls");
    if (gates.length > BAND_COUNT) throw new Error("expected up to three TX EQ gates");
    this.events = [];
    for (const [band, gate] of gates.entries()) this.ram.writeUInt16LE(gate, 4 + BAND_BYTES * band + 20);
    const step = this.seed ? -0.125 : 0.25;
    for (let i = 0; i < 8; i++) this.blocks.writeFloatLE((i - 3) * step, 4 + 4 * i);
    if (init) this.initialize();
    for (const [band, link] of (init ? INIT_LINKS : RUN_LINKS).entries()) this.update(band, controls, link);
    if (init) {
      for (const first of [24, 32]) {
        for (const band of [2, 0, 1]) {
          for (let i = 0; i < 8; i++) this.store(BAND_BYTES * band + first + i, 0, 1);
        }
      }
    } else {
      for (let band = 0; band < BAND_COUNT; band++) {
        if (this.load(BAND_BYTES * band + 20)) this.section(band);
      }
    }
    return Buffer.concat([...this.events, this.ram, this.blocks]);
  }
}

export function* txEqTrials(gainTable: Uint8Array): Generator<Buffer> {
  const sentinel = Array<number>(9).fill(9999), off = Array<number>(9).fill(0);
  const active = [1, -6, 0, 5, 0, 2, 17, 4, 3];
  const changes = [2, -6, 0, 5, 2, 2, 17, 4, 4];
  const skip = [2, -6, 0, 0, 2, 2, 17, 4, 4];
  const limits = [0x8000, -40, 1, 2, -1, 0x8000, 0xffff, 40, 0xffff];
  for (const seed of [0, 0x5a5a5a5a]) {
    const eq = new TxEq(seed, gainTable);
    yield eq.block(sentinel, { init: true });
    yield eq.block(sentinel);
    yield eq.block(active, { init: true });
    for (const controls of [active, active, changes, changes, skip, skip]) yield eq.block(controls);
    yield eq.block(skip, { gates: [0, 2, 0x8000] });
    for (const controls of [off, off, limits, limits]) yield eq.block(controls);
    yield eq.block(sentinel, { init: true });
    yield eq.block(off, { init: true });
  }
}

function checkTxEqRecords(data: Uint8Array, gainTable: Uint8Array): number {
  let offset = 0, index = 0;
  for (const expected of txEqTrials(gainTable)) {
    const end = offset + expected.length;
    if (!expected.equals(data.subarray(offset, end))) throw new Error(`unexpected TX EQ record ${index}`);
    offset = end;
    index++;
  }
  if (offset !== data.length) throw new Error("extra TX EQ records");
  return index;
}

export function checkTxEq(data: Uint8Array, gainTable: Uint8Array): void {
  checkTxEqRecords(data, gainTable);
}

// DSP 02-05 (data/stock-2022-12.toml), .cinit at TX_EQ_GAIN_ADDRESS: #521 head 96af38f7,
// Sim Acceptance DSP run 49577945767, tx job 152661204641.
const txEqReport = {
  name: "TX EQ",
  tableBytes: 324,
  reportBytes: 53_758,
  stockSha256: "07614bbf615196a35a3088d4a161259c2101457192f7515a13d1d27a3e6d8366",
  syntheticTable: syntheticTxEqGainTable(),
};

/** Check the raw binary32le gain table followed by the unchanged TX EQ report. */
export function checkTxEqReport(bytes: Uint8Array): { syntheticRecords: number; stockRecords: number } {
  const { table, report, synthetic } = bindCinitReport(bytes, txEqReport);
  const records = checkTxEqRecords(report, table);
  return { syntheticRecords: synthetic ? records : 0, stockRecords: synthetic ? 0 : records };
}
