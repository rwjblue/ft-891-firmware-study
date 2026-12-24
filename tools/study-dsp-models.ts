import { raisedCosineTable } from "./dsp/cw-wave.ts";
import { displayWords, widthReadings } from "./study-cw-width.ts";

export const ssbWords = 0x1f52e; // MAIN 01-10, between the USB and CW selectors.
const ssbCount = 21;

type ReadTable = (name: string) => Buffer | undefined;

function floats(table: ReadTable, name: string, count: number): number[] {
  const data = table(name);
  if (data === undefined) throw new Error(`missing initialized DSP table ${name}`);
  if (data.length !== 4 * count) throw new Error(`expected ${count} binary32 entries in ${name}`);
  const values = Array.from({ length: count }, (_, i) => data.readFloatLE(4 * i));
  if (!values.every(Number.isFinite)) throw new Error(`non-finite value in ${name}`);
  return values;
}

function compare(table: ReadTable, name: string, prediction: readonly number[], absolute: number, relative: number): string {
  const actual = floats(table, name, prediction.length);
  let exact = 0;
  for (const [i, value] of actual.entries()) {
    const expected = Math.fround(prediction[i]);
    const tolerance = Math.max(absolute, relative * Math.max(Math.abs(value), Math.abs(expected)));
    if (Math.abs(value - expected) > tolerance) throw new Error(`${name} differs from model at index ${i}`);
    if (value === expected) exact++;
  }
  return `${name}: ${exact}/${actual.length} exact, all within tolerance`;
}

function checkWidths(table: ReadTable, main: Buffer): string[] {
  const { widths } = widthReadings(main);
  // These relationships do not establish a hardware sample rate or a physical passband.
  for (const [suffix, multiple] of [["center", 1], ["lo_edge", 1], ["hi_edge", 2]] as const) {
    const name = `dsp_rx_if_cw_${suffix}_hz_table`;
    for (const [i, value] of floats(table, name, widths.length).entries()) {
      if (2 * value !== multiple * (32000 + widths[i])) throw new Error(`${name} disagrees with MAIN CW code ${i}`);
    }
  }

  const high = floats(table, "dsp_rx_if_ssb_hi_edge_hz_table", ssbCount);
  const low = floats(table, "dsp_rx_if_ssb_lo_edge_hz_table", ssbCount);
  const left = floats(table, "dsp_rx_if_lsb_center_offset_table", ssbCount);
  const right = floats(table, "dsp_rx_if_usb_center_offset_table", ssbCount);
  const lsb = floats(table, "dsp_rx_if_lsb_center_hz_table", ssbCount);
  const usb = floats(table, "dsp_rx_if_usb_center_hz_table", ssbCount);
  for (let i = 0; i < ssbCount; i++) {
    if (high[i] !== 2 * low[i] || left[i] !== -right[i] || lsb[i] !== low[i] + left[i] || usb[i] !== low[i] + right[i]) {
      throw new Error(`inconsistent DSP SSB tables at index ${i}`);
    }
  }

  // Applying the CW rule to SSB is a counterexample, not a validation failure.
  const different: number[] = [];
  for (let i = 0; i < ssbCount; i++) {
    const width = main.readUInt16BE(displayWords + 2 * i);
    if (width !== main.readUInt16BE(ssbWords + 2 * i)) throw new Error("standalone SSB widths disagree with the display lookup");
    if (high[i] !== 32000 + width) different.push(i);
  }
  return [
    `CW: ${widths.length} MAIN widths agree with three initialized DSP tables`,
    `SSB: 21 matching MAIN widths, 21 mirrored DSP offsets; CW rule: ${different.length} mismatches at indices [${different.join(", ")}]`,
  ];
}

/** Compare in-memory startup tables, not the transfer functions of live filters. */
export function checkDspModels(table: ReadTable, main: Buffer): string {
  const widths = checkWidths(table, main);
  // The linear curve has the cosine table's two unity guards; shape 1 uses a separate arithmetic ramp.
  const linear = [...Array.from({ length: 97 }, (_, i) => i / 96), 1, 1];
  const eq = Array.from({ length: 81 }, (_, i) => 10 ** ((i - 40) / 20));
  return [
    ...widths,
    compare(table, "dsp_cw_tx_env_raised_cosine_table", raisedCosineTable(), 1e-8, 0),
    compare(table, "dsp_cw_tx_env_linear_table", linear, 1e-8, 0),
    compare(table, "dsp_eq_contour_db_table", eq, 0, 1.2e-7),
  ].join("\n");
}
