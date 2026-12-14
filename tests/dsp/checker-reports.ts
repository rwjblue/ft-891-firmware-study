import { gainTrials } from "../../tools/dsp/gain-math.ts";
import { istpTrials } from "../../tools/dsp/istp-vectors.ts";
import { syntheticNbSamplesReport } from "../../tools/dsp/nb-samples.ts";
import { ncoTrials } from "../../tools/dsp/nco-math.ts";
import { roundingTrials } from "../../tools/dsp/rts-rounding.ts";
import { syntheticTxAmReport } from "../../tools/dsp/tx-am.ts";
import { compressionTrials } from "../../tools/dsp/tx-compression.ts";
import { txCwTrials } from "../../tools/dsp/tx-cw.ts";

// Pin the wire order independently of the checker registry.
export const reports = [
  { source: "gain-math", bytes: 83456, counts: {}, data: Buffer.concat([...gainTrials()]) },
  { source: "istp-vectors", bytes: 2496, counts: {}, data: Buffer.concat([...istpTrials()].map(trial => trial.data)) },
  { source: "nco-math", bytes: 30708, counts: {}, data: Buffer.concat([...ncoTrials()]) },
  { source: "rts-rounding", bytes: 57720, counts: {}, data: Buffer.concat([...roundingTrials()]) },
  { source: "tx-cw", bytes: 138276, counts: {}, data: Buffer.concat([...txCwTrials()]) },
  { source: "tx-compression", bytes: 66628, counts: {}, data: Buffer.concat([...compressionTrials()]) },
  { source: "tx-am", bytes: 61824, counts: { syntheticBlocks: 4, stockBlocks: 0 }, data: syntheticTxAmReport() },
  { source: "nb-samples", bytes: 409819, counts: { syntheticRecords: 37, stockRecords: 0 }, data: syntheticNbSamplesReport() },
];

// Export synthetic inputs only when the host transport tests request them.
if (import.meta.main) {
  process.stdout.write(JSON.stringify(reports.map(({ data, ...slot }) => ({ ...slot, data: data.toString("base64") }))));
}
