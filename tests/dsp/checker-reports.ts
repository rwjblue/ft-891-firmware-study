import { afCutInitTrials } from "../../tools/dsp/af-cut-init.ts";
import { agcTrials } from "../../tools/dsp/agc.ts";
import { apfTrials } from "../../tools/dsp/apf.ts";
import { apfSampleTrials } from "../../tools/dsp/apf-sample.ts";
import { inputTrial } from "../../tools/dsp/audio-input.ts";
import { outputs } from "../../tools/dsp/audio-output.ts";
import { switchTrial } from "../../tools/dsp/audio-switch.ts";
import { syntheticBasebandReport } from "../../tools/dsp/baseband.ts";
import { codecTrial } from "../../tools/dsp/codec.ts";
import { coreResultTrials } from "../../tools/dsp/core-result.ts";
import { raisedCosineTable, waveBlocks } from "../../tools/dsp/cw-wave.ts";
import { dmaTrial } from "../../tools/dsp/dma.ts";
import { epwmCompareTrials } from "../../tools/dsp/epwm-compare.ts";
import { epwmOutputTrials } from "../../tools/dsp/epwm-output.ts";
import { epwmTimebaseTrials } from "../../tools/dsp/epwm-timebase.ts";
import { fmTrials } from "../../tools/dsp/fm-phase.ts";
import { gainTrials } from "../../tools/dsp/gain-math.ts";
import { istpTrials } from "../../tools/dsp/istp-vectors.ts";
import { mcaspTrial } from "../../tools/dsp/mcasp.ts";
import { memoryTrials } from "../../tools/dsp/memory-helpers.ts";
import { meterTrial } from "../../tools/dsp/meters.ts";
import { dispatchTrials, modDispatch } from "../../tools/dsp/mod-dispatch.ts";
import { modResetTrials } from "../../tools/dsp/mod-reset.ts";
import { syntheticNbSamplesReport } from "../../tools/dsp/nb-samples.ts";
import { ncoTrials } from "../../tools/dsp/nco-math.ts";
import { notchTrials } from "../../tools/dsp/notches.ts";
import { filterTrial, runTrial } from "../../tools/dsp/passband.ts";
import { cosineTrials } from "../../tools/dsp/rts-cosine.ts";
import { roundingTrials } from "../../tools/dsp/rts-rounding.ts";
import { afNotchBlocks, afNotchRoutes } from "../../tools/dsp/rx-af-manual-notch.ts";
import { rxAmEnvelopeTrials } from "../../tools/dsp/rx-am-envelope.ts";
import { rxAutoNotchUpdateTrials } from "../../tools/dsp/rx-auto-notch-update.ts";
import { rxAutoNotchAdaptTrials } from "../../tools/dsp/rx-auto-notch-adapt.ts";
import { rxAutoNotchRunTrials } from "../../tools/dsp/rx-auto-notch-run.ts";
import { rxContourTrials } from "../../tools/dsp/rx-contour.ts";
import { rxContourCoeffTrials, syntheticContourGainTable } from "../../tools/dsp/rx-contour-coeff.ts";
import { setupWindows } from "../../tools/dsp/rx-demod.ts";
import { frameWindows } from "../../tools/dsp/rx-frame.ts";
import { rxIfAmFmApplyBlocks } from "../../tools/dsp/rx-if-am-fm-apply.ts";
import { rxIfApplyBlocks } from "../../tools/dsp/rx-if-apply.ts";
import { rxIfCascadeBlocks } from "../../tools/dsp/rx-if-cascade.ts";
import { rxIfDispatchTrials } from "../../tools/dsp/rx-if-dispatch.ts";
import { syntheticRxLowCutReport } from "../../tools/dsp/rx-low-cut.ts";
import { rxManualNotchBlocks } from "../../tools/dsp/rx-manual-notch.ts";
import { rxResetTrials } from "../../tools/dsp/rx-reset.ts";
import { rxScopeGainRecords } from "../../tools/dsp/rx-scope-gain.ts";
import { spiTrial } from "../../tools/dsp/spi.ts";
import { startupInterruptTrials } from "../../tools/dsp/startup-interrupts.ts";
import { streamTrials } from "../../tools/dsp/stream.ts";
import { timerTrial } from "../../tools/dsp/timer.ts";
import { syntheticTxAmReport } from "../../tools/dsp/tx-am.ts";
import { compressionTrials } from "../../tools/dsp/tx-compression.ts";
import { txCwTrials } from "../../tools/dsp/tx-cw.ts";
import { syntheticTxEqGainTable, txEqTrials } from "../../tools/dsp/tx-eq.ts";
import { syntheticTxFmSubtoneReport } from "../../tools/dsp/tx-fm-subtone.ts";
import { txFmTrials } from "../../tools/dsp/tx-fm.ts";
import { txInputs } from "../../tools/dsp/tx-input.ts";
import { processorTrials, syntheticTxProcessorGainTable } from "../../tools/dsp/tx-processor.ts";
import { syntheticTxSsbReport } from "../../tools/dsp/tx-ssb.ts";
import { txVoiceTrials } from "../../tools/dsp/tx-voice.ts";
import { commandTrial } from "../../tools/dsp/uart-commands.ts";
import { uartInterruptTrial } from "../../tools/dsp/uart-interrupts.ts";
import { uartStartupTrials } from "../../tools/dsp/uart-startup.ts";
import { eraseTrials } from "../../tools/dsp/voice-erase.ts";
import { playbackTrials } from "../../tools/dsp/voice-playback.ts";
import { recordingTrials } from "../../tools/dsp/voice-recording.ts";
import { voiceTrials } from "../../tools/dsp/voice.ts";
import { bits, words } from "../../tools/dsp/words.ts";
import { syntheticAbortHaltReport } from "./abort-halt-fixtures.ts";
import { syntheticArgsMainReport } from "./args-main-fixtures.ts";
import { syntheticAudioPipelineInitReport } from "./audio-pipeline-init-fixtures.ts";
import { syntheticExpfReport, syntheticPow10fReport } from "./exponential-fixtures.ts";
import { syntheticCosineFoldsReport, syntheticCosineTable } from "./rts-cosine-fixtures.ts";
import { syntheticDivuReport } from "./rts-divu-fixtures.ts";
import { syntheticRtsIsnanDReport } from "./rts-isnan-d-fixtures.ts";
import { syntheticRtsLdexpDReport } from "./rts-ldexp-d-fixtures.ts";
import { syntheticRtsModfDReport } from "./rts-modf-d-fixtures.ts";
import { syntheticMulhiReport } from "./rts-mulhi-fixtures.ts";
import { syntheticRxAutoNotchFilterReport } from "./rx-auto-notch-filter-fixtures.ts";
import { syntheticRxDnrInitReport } from "./rx-dnr-init-fixtures.ts";
import { syntheticDnrUpdateReport } from "./rx-dnr-update-fixtures.ts";
import { syntheticRxDnrSpectralReport } from "./rx-dnr-spectral-fixtures.ts";
import { syntheticRxHighCutReport } from "./rx-high-cut-fixtures.ts";
import { rxSsbSchedule, syntheticRxSsbFrame } from "./rx-ssb-fixtures.ts";
import { syntheticStartupFirstRedirectReport } from "./startup-first-redirect-fixtures.ts";

export interface CheckerReport {
  source: string;
  bytes: number;
  counts: Record<string, number>;
  data: Buffer;
  recordLengths?: number[];
  // Opt in only for full-TX catalog test siblings without another mock producer.
  fullTx?: true;
}

function syntheticRampsReport(): Buffer {
  const curve = raisedCosineTable();
  const records = [words(...curve.map(bits))];
  const shapes = [1, 2, 3, 4];
  for (const varied of [false, true]) {
    for (const shape of shapes) {
      for (const nextShape of shapes) {
        for (const down of [true, false]) {
          records.push(...waveBlocks(curve, shape, down, { varied, nextShape }));
        }
      }
    }
  }
  return Buffer.concat(records);
}

function syntheticTxInputRecords(): Buffer[] {
  const curve = Array.from({ length: 99 }, (_, i) => Math.fround(Math.min(1, i / 96)));
  return [words(...curve.map(bits)), ...txInputs(curve), ...txInputs(curve)];
}

function uartMaskReports(mask: Uint8Array, counts: Record<string, number>): CheckerReport[] {
  return [
    { source: "result", bytes: 43234, counts,
      data: Buffer.concat([mask, ...Array.from(coreResultTrials(), ([, record]) => record)]) },
    { source: "commands", bytes: 455396, counts,
      data: Buffer.concat([mask, ...commandTrial(mask, false), ...commandTrial(mask, true)]) },
  ];
}

const processorGainTable = syntheticTxProcessorGainTable();
const eqGainTable = syntheticTxEqGainTable();
const syntheticWriteMask = Buffer.alloc(128).map((_, i) => i % 2);
const audioOutRecords = [0, 0x5a5a5a5a].flatMap(() => [...outputs(false), ...outputs(true)]);
const txInputRecords = syntheticTxInputRecords();

// Pin names, sizes and counts independently of the checker registry and response.
export const reports: readonly CheckerReport[] = [
  { source: "codec", bytes: 962520, counts: {}, data: Buffer.concat([0, 0x5a5a5a5a, 0xffffffff].map(codecTrial)) },
  { source: "mcasp", bytes: 35618, counts: {}, data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => [...mcaspTrial(seed)])) },
  { source: "startup", bytes: 11056, counts: {}, data: Buffer.concat(Array.from(streamTrials(), ([, record]) => record)) },
  { source: "audio-pipeline-init", bytes: 696, counts: { initializations: 2, clearStores: 24, postCallStores: 4 },
    data: syntheticAudioPipelineInitReport() },
  { source: "gain-math", bytes: 83456, counts: {}, data: Buffer.concat([...gainTrials()]) },
  { source: "istp-vectors", bytes: 2496, counts: {}, data: Buffer.concat([...istpTrials()].map(trial => trial.data)) },
  { source: "memory-helpers", bytes: 52638, counts: {}, data: Buffer.concat([...memoryTrials()]) },
  { source: "nco-math", bytes: 30708, counts: {}, data: Buffer.concat([...ncoTrials()]) },
  { source: "rts-cosine-folds", bytes: 23968, counts: { syntheticCalls: 48, stockCalls: 0 }, data: syntheticCosineFoldsReport() },
  { source: "rts-divu", bytes: 2160, counts: { calls: 60 }, data: syntheticDivuReport(), fullTx: true },
  { source: "rts-isnan-d", bytes: 14320, counts: { calls: 80 }, data: syntheticRtsIsnanDReport(), fullTx: true },
  { source: "rts-ldexp-d", bytes: 2800, counts: { calls: 28 }, data: syntheticRtsLdexpDReport(), fullTx: true },
  { source: "rts-modf-d", bytes: 5650, counts: { calls: 50 }, data: syntheticRtsModfDReport(), fullTx: true },
  { source: "rts-mulhi", bytes: 8008, counts: { calls: 28, earlyCalls: 22, lateCalls: 6 }, data: syntheticMulhiReport(), fullTx: true },
  { source: "expf", bytes: 3196, counts: { syntheticCalls: 16, stockCalls: 0 },
    data: syntheticExpfReport(), fullTx: true },
  { source: "pow10f", bytes: 3196, counts: { syntheticCalls: 16, stockCalls: 0 },
    data: syntheticPow10fReport(), fullTx: true },
  { source: "rts-rounding", bytes: 57720, counts: {}, data: Buffer.concat([...roundingTrials()]) },
  { source: "uart-startup", bytes: 1354, counts: {}, data: Buffer.concat(Array.from(uartStartupTrials(), ([, record]) => record)) },
  { source: "startup-interrupts", bytes: 15352, counts: {}, data: Buffer.concat(Array.from(startupInterruptTrials(), ([, record]) => record)) },
  { source: "ramps", bytes: 40956, counts: { syntheticBlocks: 312, stockBlocks: 0 }, data: syntheticRampsReport() },
  ...uartMaskReports(syntheticWriteMask, { syntheticEnabled: 64, stockEnabled: 0 }),
  { source: "interrupts", bytes: 49238, counts: { records: 532 },
    data: Buffer.concat([...uartInterruptTrial(false), ...uartInterruptTrial(true)]) },
  { source: "abort-halt", bytes: 3644, counts: { abortEntries: 2, haltEntries: 2, haltRecurrences: 4 },
    data: syntheticAbortHaltReport() },
  { source: "startup-first-redirect", bytes: 1104, counts: { syntheticEntries: 1, stockEntries: 0 },
    data: syntheticStartupFirstRedirectReport() },
  { source: "args-main", bytes: 2332, counts: { syntheticEntries: 2, stockEntries: 0 },
    data: syntheticArgsMainReport() },
  { source: "epwm", bytes: 94664, counts: {}, data: Buffer.concat([...epwmCompareTrials()]) },
  { source: "epwm-output", bytes: 23512, counts: {}, data: Buffer.concat([...epwmOutputTrials()]) },
  { source: "epwm-timebase", bytes: 62128, counts: {}, data: Buffer.concat([...epwmTimebaseTrials()]) },
  { source: "tx-cw", bytes: 138276, counts: {}, data: Buffer.concat([...txCwTrials()]), fullTx: true },
  { source: "tx-compression", bytes: 66628, counts: {}, data: Buffer.concat([...compressionTrials()]) },
  { source: "tx-am", bytes: 61824, counts: { syntheticBlocks: 4, stockBlocks: 0 }, data: syntheticTxAmReport(), fullTx: true },
  { source: "tx-fm", bytes: 48296, counts: {}, data: Buffer.concat([...txFmTrials()]) },
  { source: "tx-fm-subtone", bytes: 136565, counts: { syntheticBlocks: 62, stockBlocks: 0 }, data: syntheticTxFmSubtoneReport() },
  { source: "tx-ssb", bytes: 311982, counts: { syntheticBlocks: 10, stockBlocks: 0 }, data: syntheticTxSsbReport() },
  { source: "erases", bytes: 201048, counts: { records: 2688 }, data: Buffer.concat([...eraseTrials(), ...eraseTrials()]) },
  { source: "tx-processor", bytes: 51758, counts: { syntheticRecords: 186, stockRecords: 0 },
    data: Buffer.concat([processorGainTable, ...processorTrials(processorGainTable)]) },
  { source: "tx-eq", bytes: 54082, counts: { syntheticRecords: 32, stockRecords: 0 },
    data: Buffer.concat([eqGainTable, ...txEqTrials(eqGainTable)]) },
  { source: "recordings", bytes: 392256, counts: { records: 1360 }, data: Buffer.concat([...recordingTrials(), ...recordingTrials()]) },
  { source: "playback", bytes: 128066, counts: { records: 602 }, data: Buffer.concat([...playbackTrials(), ...playbackTrials()]) },
  { source: "tx-voice", bytes: 39716, counts: { records: 66 }, data: Buffer.concat([...txVoiceTrials(), ...txVoiceTrials()]) },
  { source: "timers", bytes: 11560, counts: { records: 108 }, data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed =>
    [...timerTrial(seed, false), ...timerTrial(seed, true)])) },
  { source: "filters", bytes: 285646, counts: { records: 282 }, data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed =>
    Array.from(filterTrial(seed), ([, record]) => record))) },
  { source: "runs", bytes: 441758, counts: { records: 840 }, data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => [...runTrial(seed)])) },
  { source: "voice", bytes: 1009410, counts: { records: 3588 }, data: Buffer.concat([...voiceTrials(), ...voiceTrials()]) },
  { source: "meters", bytes: 24682, counts: { records: 602 },
    data: Buffer.concat([0x34, 0xab].flatMap(high => [...meterTrial(high)])) },
  { source: "blocks", bytes: 216772, counts: { records: 324 }, data: Buffer.concat([...inputTrial(), ...inputTrial()]) },
  { source: "switches", bytes: 54922, counts: { records: 252 },
    data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => [...switchTrial(seed)])) },
  { source: "mod-resets", bytes: 17506, counts: { records: 184 },
    data: Buffer.concat([0, 0x5a5a5a5a].flatMap(() => Array.from(modResetTrials(), ([, record]) => record))) },
  { source: "mod-dispatch", bytes: 347252, counts: { records: 1568 },
    data: Buffer.concat(Array.from(dispatchTrials(), trial => modDispatch(...trial))) },
  { source: "dma", bytes: 64310, counts: { records: 728 },
    data: Buffer.concat([0, 0xa5a5a5a5].flatMap(seed => [...dmaTrial(seed)])) },
  { source: "audio-out", bytes: 622636, counts: { records: 432 },
    data: Buffer.concat(audioOutRecords), recordLengths: audioOutRecords.map(record => record.length) },
  { source: "tx-input", bytes: 181556, counts: { syntheticBlocks: 108, stockBlocks: 0 },
    data: Buffer.concat(txInputRecords), recordLengths: txInputRecords.map(record => record.length) },
  { source: "nb-samples", bytes: 409819, counts: { syntheticRecords: 37, stockRecords: 0 }, data: syntheticNbSamplesReport() },
  { source: "rx-af-manual-notch", bytes: 17556,
    counts: { routes: 10, blocks: 10, sections: 54, bypassed: 4, held: 1, blended: 2 },
    data: Buffer.concat([...afNotchRoutes(), ...Array.from(afNotchBlocks(), row => row.data)]) },
  { source: "rx-auto-notch-update", bytes: 412714, counts: { calls: 30, hits: 10, zeroMisses: 6, nonzeroMisses: 14 },
    data: Buffer.concat(Array.from(rxAutoNotchUpdateTrials(), row => row.data)) },
  { source: "rx-dnr-init", bytes: 21044, counts: { calls: 2, alignedDoublewordStores: 448 }, data: syntheticRxDnrInitReport() },
  { source: "rx-frames", bytes: 69304, counts: {}, data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => {
    const windows = [...frameWindows(seed)].map(([, data]) => data);
    return [...windows, ...windows]; // Both slot 0x52 values produce the same frame windows.
  })) },
  { source: "rx-auto-notch-filter", bytes: 136, counts: { blocks: 2, samples: 192, weightUpdates: 24576 },
    data: syntheticRxAutoNotchFilterReport() },
  { source: "rx-auto-notch-run", bytes: 4568, counts: { blocks: 8, bypassBlocks: 2, linkedResets: 2, linkedSections: 48 },
    data: Buffer.concat(Array.from(rxAutoNotchRunTrials(), row => row.data)) },
  { source: "rx-dnr-update", bytes: 107984, counts: { entries: 60, cacheStores: 46, clampedLevels: 16 }, data: syntheticDnrUpdateReport() },
  { source: "rx-dnr-spectral", bytes: 1961, counts: { calls: 3, rows: 3, tapUpdates: 5 }, data: syntheticRxDnrSpectralReport() },
  { source: "rx-contour-coeff", bytes: 6724, counts: { syntheticCalls: 16, stockCalls: 0 }, data: syntheticContourCoeffReport() },
  { source: "rx-high-cut", bytes: 186162, counts: { syntheticBlocks: 31, stockBlocks: 0 }, data: syntheticRxHighCutReport() },
  { source: "rx-if-cascade", bytes: 771028, counts: { blocks: 22, sections: 350, cosineSteps: 2112 },
    data: Buffer.concat(Array.from(rxIfCascadeBlocks(), row => row.data)) },
  { source: "rx-if-apply", bytes: 154193, counts: { blocks: 10, refreshes: 4, cascades: 6, bankSections: 81 },
    data: Buffer.concat(Array.from(rxIfApplyBlocks(), row => row.data)) },
  { source: "rx-if-am-fm-apply", bytes: 27025, counts: { blocks: 10, sections: 85, copyOnlyBlocks: 1, inPlaceBlocks: 5 },
    data: Buffer.concat(Array.from(rxIfAmFmApplyBlocks(), row => row.data)) },
  { source: "rx-if-dispatch", bytes: 68616, counts: { dispatches: 54, modeChanges: 30, tableReads: 52 },
    data: Buffer.concat(Array.from(rxIfDispatchTrials(), row => row.data)) },
  { source: "rx-manual-notch", bytes: 19826, counts: { blocks: 11, sections: 60, bypassBlocks: 4, holdBlocks: 1, blendBlocks: 2 },
    data: Buffer.concat(Array.from(rxManualNotchBlocks(), row => row.data)) },
  { source: "rx-auto-notch-adapt", bytes: 117572, counts: { calls: 4, stores: 19524 },
    data: Buffer.concat(Array.from(rxAutoNotchAdaptTrials(), ({ events, digest }) => Buffer.concat([...events, digest]))) },
  { source: "rx-fm-phase", bytes: 28468, counts: {}, data: Buffer.concat([...fmTrials()]) },
  { source: "rx-scope-gain", bytes: 14991, counts: { calls: 24, updates: 12, activeCalls: 14, sections: 65 },
    data: Buffer.concat(Array.from(rxScopeGainRecords(), row => row.data)) },
  ...rxSsbSchedule.map((_, ordinal) => syntheticRxSsbFrame(ordinal)),
  { source: "agc", bytes: 17112, counts: { records: 48 }, data: Buffer.concat([...agcTrials()]) },
  { source: "rx-contour", bytes: 52138, counts: { records: 108 }, data: Buffer.concat([...rxContourTrials()]) },
  { source: "rx-resets", bytes: 77364, counts: { records: 24 }, data: Buffer.concat([...rxResetTrials()]) },
  { source: "rx-demod-setup", bytes: 144620, counts: { records: 104 },
    data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => {
      const windows = Array.from(setupWindows(seed), ([, record]) => record);
      return [...windows, ...windows]; // Both slot 0x52 values produce the same setup windows.
    })) },
  { source: "rts-cosine", bytes: 58228, counts: { syntheticCalls: 128, stockCalls: 0 },
    data: Buffer.concat([syntheticCosineTable, ...cosineTrials(syntheticCosineTable)]) },
  { source: "spi", bytes: 70470, counts: { records: 590 },
    data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => [...spiTrial(seed)])) },
  { source: "af-cut-init", bytes: 50268, counts: { records: 12 }, data: Buffer.concat([...afCutInitTrials()]) },
  { source: "rx-low-cut", bytes: 145805, counts: { syntheticBlocks: 22, stockBlocks: 0 },
    data: syntheticRxLowCutReport() },
  { source: "apf-sample", bytes: 179402, counts: { records: 66 }, data: Buffer.concat([...apfSampleTrials()]) },
  { source: "notches", bytes: 427056, counts: { records: 1320 }, data: Buffer.concat([...notchTrials()]) },
  { source: "rx-am-envelope", bytes: 898978, counts: { restores: 2, blocks: 20 },
    data: Buffer.concat([...rxAmEnvelopeTrials()]) },
  { source: "apf", bytes: 381210, counts: { records: 64 }, data: Buffer.concat([...apfTrials()]) },
  { source: "baseband", bytes: 15304, counts: { syntheticRecords: 20, stockRecords: 0 },
    data: syntheticBasebandReport() },
];

function syntheticContourCoeffReport(): Buffer {
  const table = syntheticContourGainTable();
  return Buffer.concat([table, ...rxContourCoeffTrials(table)]);
}

// Export public test inputs only when the host transport tests request them.
if (import.meta.main) {
  let selected = reports;
  if (process.argv[2] === "--full-tx") selected = reports.filter(report => report.fullTx === true);
  if (process.argv[2] === "--uart-c-mask") {
    selected = uartMaskReports(Buffer.from(process.argv[3], "hex"), { syntheticEnabled: 0, stockEnabled: 53 });
  }
  const txAudio = process.argv[2] === "--tx-audio";
  if (txAudio) selected = reports.filter(report => report.source === "audio-out" || report.source === "tx-input");
  process.stdout.write(JSON.stringify(selected.map(({ source, bytes, counts, data, recordLengths }) => ({
    source, bytes, counts, data: data.toString("base64"), ...(txAudio ? { recordLengths } : {}),
  }))));
}
