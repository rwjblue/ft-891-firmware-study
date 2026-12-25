/** Stock-runner inventory and shadow checks with synthetic probe outputs only. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { before, describe, it, type TestContext } from "node:test";
import {
  check,
  checkTxFmSubtoneTables,
  checkTxSsbCoefficients,
  coefficientTables,
  compareMasks,
  DspProbeSubprocessError,
  GROUP_OUTPUTS,
  loadReportCatalog,
  main,
  modelMask,
  PREFIX_REPORT_SPECS,
  printQualificationTableFingerprints,
  PROBE_GROUPS,
  readCatalogReport,
  REPORT_CATALOG,
  ROOT,
  TANGENT_CINIT_TABLES,
  type CatalogReport,
  type CheckDeps,
  type ProbeGroup,
} from "../tools/check-dsp-execution.ts";
import { raisedCosineTable } from "../tools/dsp/cw-wave.ts";
import {
  checkBatch,
  checkReports,
  prepareBatches,
  type Batch,
  type CheckBatchOptions,
  type ExpectedReport,
} from "../tools/dsp-transport.ts";

function packFloats(...values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeFloatLE(v, i * 4));
  return buf;
}

function packU16s(...values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 2);
  values.forEach((v, i) => buf.writeUInt16LE(v, i * 2));
  return buf;
}

function packU32s(...values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v, i * 4));
  return buf;
}

function flipLastByte(buf: Buffer): Buffer {
  const copy = Buffer.from(buf);
  copy[copy.length - 1] ^= 1;
  return copy;
}

function cat(group: ProbeGroup, route: "check" | "shadow", expected: ExpectedReport): CatalogReport {
  return { group, route, expected };
}

function exp(source: string, size: number, counts: Record<string, number> = {}): ExpectedReport {
  return { source, size, counts };
}

const ERASES_REPORT = exp("erases", 201048, { records: 2688 });
const STOCK_WRITE_COUNTS = { syntheticEnabled: 0, stockEnabled: 53 };
const SYNTHETIC_WRITE_COUNTS = { syntheticEnabled: 64, stockEnabled: 0 };
const INTERRUPTS_REPORT = exp("interrupts", 49238, { records: 532 });
const METERS_REPORT = exp("meters", 24682, { records: 602 });
const CORE_RECORD_REPORTS = [INTERRUPTS_REPORT, METERS_REPORT] as const;
const UART_REPORTS = [
  exp("result", 43234, STOCK_WRITE_COUNTS),
  exp("commands", 455396, STOCK_WRITE_COUNTS),
  INTERRUPTS_REPORT,
] as const;
const VOICE_REPORT = exp("voice", 1009410, { records: 3588 });
const DVS_REPORTS = [
  ERASES_REPORT,
  exp("recordings", 392256, { records: 1360 }),
  exp("playback", 128066, { records: 602 }),
  exp("tx-voice", 39716, { records: 66 }),
  VOICE_REPORT,
] as const;
const TX_DVS_BATCH = ["erases", "tx-processor", "tx-eq", "recordings", "playback", "tx-voice"];
const COSINE_FOLDS_REPORT = exp("rts-cosine-folds", 23968, { syntheticCalls: 0, stockCalls: 48 });
const TIMERS_REPORT = exp("timers", 11560, { records: 108 });
const PASSBAND_AND_INT5_REPORTS = (
  [
    ["filters", 285646, 282],
    ["runs", 441758, 840],
    ["blocks", 216772, 324],
    ["switches", 54922, 252],
    ["mod-resets", 17506, 184],
    ["mod-dispatch", 347252, 1568],
    ["dma", 64310, 728],
  ] as const
).map(([source, size, records]) => exp(source, size, { records }));
const RX_CONTROL_REPORTS = (
  [
    ["agc", 17112, 48],
    ["rx-contour", 52138, 108],
    ["rx-resets", 77364, 24],
    ["rx-demod-setup", 144620, 104],
  ] as const
).map(([source, size, records]) => exp(source, size, { records }));
const INT5_IO_BATCH = ["blocks", "switches", "mod-resets", "mod-dispatch", "dma"];
const FULL_IO_BATCHES = [
  ["codec", "mcasp", "startup", "audio-pipeline-init"],
  ["filters", "runs", ...INT5_IO_BATCH.slice(0, 3)],
  [...INT5_IO_BATCH.slice(3), "af-cut-init", "fir-steps", "cascades", "live"],
];
const AF_CUT_INIT_REPORT = exp("af-cut-init", 50268, { records: 12 });
const BATCH2_IO_REPORTS = [
  exp("fir-steps", 50452, { records: 86 }),
  exp("cascades", 5540, { blocks: 64 }),
  exp("live", 4404, { blocks: 22 }),
] as const;
const TX_AUDIO_BATCH = ["audio-out", "tx-input"];
const AUDIO_OUT_REPORT = exp("audio-out", 622636, { records: 432 });
const TX_INPUT_REPORT = exp("tx-input", 181556, { syntheticBlocks: 0, stockBlocks: 108 });
const CINIT_CHECK_REPORTS = [
  cat("core", "check", exp("ramps", 40956, { syntheticBlocks: 0, stockBlocks: 312 })),
  cat("tx", "check", exp("tx-processor", 51758, { syntheticRecords: 0, stockRecords: 186 })),
  cat("tx", "check", exp("tx-eq", 54082, { syntheticRecords: 0, stockRecords: 32 })),
  cat("tx", "check", TX_INPUT_REPORT),
] as const;
const CINIT_SYNTHETIC_COUNTS: Record<string, Record<string, number>> = {
  ramps: { syntheticBlocks: 312, stockBlocks: 0 },
  "tx-processor": { syntheticRecords: 186, stockRecords: 0 },
  "tx-eq": { syntheticRecords: 32, stockRecords: 0 },
  "tx-input": { syntheticBlocks: 108, stockBlocks: 0 },
};
const CINIT_SYNTHETIC_REPORTS: Record<string, ExpectedReport> = Object.fromEntries(
  CINIT_CHECK_REPORTS.map(row => [
    row.expected.source,
    { ...row.expected, counts: CINIT_SYNTHETIC_COUNTS[row.expected.source] },
  ]),
);
const CINIT_FILE_SIZES: Record<string, number> = {
  ramps: 40560,
  "tx-processor": 51556,
  "tx-eq": 53758,
  "tx-input": 181160,
};
// Construct the public reference tables independently of the TypeScript frames.
const CINIT_TABLES: Record<string, readonly [number, Buffer]> = {
  ramps: [0x11831aa0, packFloats(...raisedCosineTable())],
  "tx-processor": [0x11832ba8, packU16s(...Array.from({ length: 101 }, (_, i) => 17 + i))],
  "tx-eq": [0x118327d0, packFloats(...Array.from({ length: 81 }, (_, i) => 1 + (i - 40) / 64))],
  "tx-input": [0x11831aa0, packFloats(...Array.from({ length: 99 }, (_, i) => Math.min(1, i / 96)))],
};
const GAIN_MATH_REPORT = exp("gain-math", 83456, {});
const ISTP_VECTORS_REPORT = exp("istp-vectors", 2496, {});
const MEMORY_HELPERS_REPORT = exp("memory-helpers", 52638, {});
const RTS_ROUNDING_REPORT = exp("rts-rounding", 57720, {});
const STARTUP_REPORTS = [
  exp("uart-startup", 1354, {}),
  exp("startup-interrupts", 15352, {}),
] as const;
const POSITIONAL_IO_REPORTS = [
  exp("codec", 962520, {}),
  exp("mcasp", 35618, {}),
  exp("startup", 11056, {}),
] as const;
const AUDIO_PIPELINE_INIT_REPORT = exp("audio-pipeline-init", 696, {
  initializations: 2,
  clearStores: 24,
  postCallStores: 0,
});
const NB_SAMPLES_REPORT = exp("nb-samples", 425474, { syntheticRecords: 0, stockRecords: 37 });
const RX_FM_PHASE_REPORT = exp("rx-fm-phase", 28468, {});
const RX_SSB_STOCK_REPORTS = (
  [
    ["rx-ssb-00000000-0032-00-08", 706440, 8],
    ["rx-ssb-00000000-0032-08-13", 441851, 5],
    ["rx-ssb-00000000-ab57-00-08", 706440, 8],
    ["rx-ssb-00000000-ab57-08-13", 441851, 5],
    ["rx-ssb-5a5a5a5a-0032-00-08", 706440, 8],
    ["rx-ssb-5a5a5a5a-0032-08-13", 441851, 5],
    ["rx-ssb-5a5a5a5a-ab57-00-08", 706440, 8],
    ["rx-ssb-5a5a5a5a-ab57-08-13", 441851, 5],
  ] as const
).map(([source, size, windows]) => exp(source, size, { syntheticWindows: 0, stockWindows: windows }));
const RX_SSB_TABLES = new Map<number, Buffer>([
  [0x118331a8, packFloats(1, -2, 0, 3)],
  [0x118331b8, packFloats(-4, 0, 5, 6)],
  [0x11833268, packFloats(2, 0, 0, 3, 0, 0, -1, 0, 0, 0.25, 0, 0)],
  [0x11833298, Buffer.alloc(32)],
]);
const POSITIONAL_EPWM_REPORTS = [
  exp("epwm", 94664, {}),
  exp("epwm-output", 23512, {}),
  exp("epwm-timebase", 62128, {}),
] as const;
const TX_AM_REPORT = exp("tx-am", 61824, { syntheticBlocks: 0, stockBlocks: 4 });
const TX_COMPRESSION_REPORT = exp("tx-compression", 66628, {});
const NCO_MATH_REPORT = exp("nco-math", 30708, {});
const TX_FM_REPORT = exp("tx-fm", 48296, {});
const TX_FM_SUBTONE_REPORT = exp("tx-fm-subtone", 136565, {
  syntheticBlocks: 0,
  stockBlocks: 62,
});
const TX_FM_SUBTONE_SYNTHETIC_REPORT: ExpectedReport = {
  ...TX_FM_SUBTONE_REPORT,
  counts: { syntheticBlocks: 62, stockBlocks: 0 },
};
// Independently supply feedback, a unit delay and a ramp, never read these from a report.
const TX_FM_SUBTONE_TABLES = new Map<number, Buffer>([
  [0x118331c8, packFloats(0.5, 0.25, -0.125)],
  [0x118331d8, packFloats(-0.5, 0.25)],
  [0x118331e8, packFloats(0, 1, 0)],
  [0x118331f8, Buffer.alloc(8)],
]);
const TX_FM_SUBTONE_IMAGE = Buffer.concat([
  Buffer.alloc(0x1e894),
  packFloats(...Array.from({ length: 50 }, (_, i) => 7 * (i + 1) + 0.125)),
]);
const TX_SSB_REPORT = exp("tx-ssb", 311982, { syntheticBlocks: 0, stockBlocks: 10 });
const TX_SSB_SYNTHETIC_REPORT: ExpectedReport = {
  ...TX_SSB_REPORT,
  counts: { syntheticBlocks: 10, stockBlocks: 0 },
};
const TX_SSB_UNIT_DELAYS = new Map<number, Buffer>([
  [0x11832a38, Buffer.concat(Array.from({ length: 9 }, () => packFloats(0, 1, 0)))],
  [0x11832aa8, Buffer.alloc(72)],
]);
const BASEBAND_REPORT = exp("baseband", 15304, { syntheticRecords: 0, stockRecords: 20 });
const BASEBAND_SYNTHETIC_REPORT: ExpectedReport = {
  ...BASEBAND_REPORT,
  counts: { syntheticRecords: 20, stockRecords: 0 },
};
const BASEBAND_TABLES = new Map<number, Buffer>([
  [0x11833268, Buffer.concat(Array.from({ length: 4 }, () => packFloats(1, 0, 0)))],
  [0x11833298, Buffer.alloc(32)],
]);
const BATCH1_CATALOG_REPORTS = [
  cat("core", "check", exp("rts-cosine", 58228, { syntheticCalls: 0, stockCalls: 128 })),
  cat("core", "check", exp("spi", 70470, { records: 590 })),
  cat("io", "check", exp("af-cut-init", 50268, { records: 12 })),
  cat("rx", "check", exp("rx-low-cut", 145805, { syntheticBlocks: 0, stockBlocks: 22 })),
  cat("rx", "check", exp("apf-sample", 179402, { records: 66 })),
  cat("rx", "check", exp("notches", 427056, { records: 1320 })),
  cat("rx", "check", exp("rx-am-envelope", 898978, { restores: 2, blocks: 20 })),
  cat("rx", "check", exp("apf", 381210, { records: 64 })),
  cat("tx", "check", BASEBAND_REPORT),
] as const;
const BATCH2_CATALOG_REPORTS = [
  cat("tx", "check", GAIN_MATH_REPORT),
  cat("core", "check", exp("fft", 2007368, { records: 15 })),
  cat("rx", "check", exp("rx-fm-af", 395786, { blocks: 11 })),
  cat("rx", "check", exp("ctcss", 2867215, { records: 15 })),
  cat("rx", "check", exp("cw-zerobeat", 1709346, { records: 17 })),
  cat("rx", "check", exp("rx-if-width", 1638170, { records: 320 })),
  cat("rx", "check", exp("rx-if-stages", 1162820, { records: 148 })),
  cat("rx", "check", exp("rx-if-cw-data", 3164612, { records: 364 })),
  cat("rx", "check", exp("nb-setup", 1374124, { records: 114 })),
  cat("rx", "check", exp("apf-linked", 66020, { syntheticUpdates: 0, stockUpdates: 48 })),
  cat("rx", "check", exp("soft-division", 55090, { records: 134 })),
  cat("rx", "check", exp("rts-tangent", 172340, { syntheticCalls: 0, stockCalls: 160 })),
  ...BATCH2_IO_REPORTS.map(report => cat("io", "check", report)),
] as const;

const GAIN_MATH_ROW = `
[gain-math]
group = "tx"
route = "check"
bytes = 83456
counts = {}
`;
const SHADOW_ROW = `
[gain-math]
group = "tx"
route = "shadow"
bytes = 83456
counts = {}
`;
const FUTURE = "synthetic-checker-003";
const FUTURE_ROW = `
[${FUTURE}]
group = "io"
route = "check"
bytes = 1
counts = { trial = 4 }
`;

function syntheticCinitImage(tables: ReadonlyMap<number, Buffer>): Buffer {
  const parts: Buffer[] = [];
  let sectionLen = 0;
  for (const [address, table] of tables.entries()) {
    const rec = Buffer.concat([packU32s(table.length, address), table]);
    const pad = (8 - ((sectionLen + rec.length) % 8)) % 8;
    parts.push(rec, Buffer.alloc(pad));
    sectionLen += rec.length + pad;
  }
  const padding = 0x1aa0c - 0x17400 - sectionLen - 12;
  parts.push(packU32s(padding, 0x11838000), Buffer.alloc(padding + 4));
  return Buffer.concat([Buffer.alloc(0x17400), ...parts]);
}

function catalogBySource(rows: readonly CatalogReport[]): Map<string, CatalogReport> {
  return new Map(rows.map(r => [r.expected.source, r]));
}

describe("StockDspReportCatalogTests", () => {
  it("stock catalog is valid and declares gain-math check", () => {
    const catalog = loadReportCatalog();
    assert.ok(
      catalog.some(
        r =>
          r.group === "tx" &&
          r.route === "check" &&
          r.expected.source === GAIN_MATH_REPORT.source &&
          r.expected.size === GAIN_MATH_REPORT.size &&
          Object.keys(r.expected.counts).length === 0,
      ),
    );
    assert.ok(!GROUP_OUTPUTS.tx.includes("gain-math"));
  });

  it("stock catalog requires batch2 migrated reports and empty legacy groups", () => {
    const bySource = catalogBySource(loadReportCatalog());
    for (const group of PROBE_GROUPS) {
      assert.deepEqual(GROUP_OUTPUTS[group], []);
    }
    for (const row of BATCH2_CATALOG_REPORTS) {
      const actual = bySource.get(row.expected.source)!;
      assert.deepEqual(actual, row);
      assert.deepEqual(Object.keys(actual.expected.counts), Object.keys(row.expected.counts));
    }
  });

  it("stock catalog requires core, io, tx positional and control reports", () => {
    const bySource = catalogBySource(loadReportCatalog());
    assert.deepEqual(bySource.get("memory-helpers"), cat("core", "check", MEMORY_HELPERS_REPORT));
    assert.deepEqual(bySource.get("rts-rounding"), cat("core", "check", RTS_ROUNDING_REPORT));
    for (const report of STARTUP_REPORTS) {
      assert.deepEqual(bySource.get(report.source), cat("core", "check", report));
    }
    for (const report of POSITIONAL_IO_REPORTS) {
      assert.deepEqual(bySource.get(report.source), cat("io", "check", report));
    }
    for (const report of POSITIONAL_EPWM_REPORTS) {
      assert.deepEqual(bySource.get(report.source), cat("tx", "check", report));
    }
    assert.deepEqual(bySource.get("timers"), cat("core", "check", TIMERS_REPORT));
    assert.ok(!GROUP_OUTPUTS.core.includes("timers"));
  });

  it("stock catalog requires passband, int5, and rx control reports in order", () => {
    const catalog = loadReportCatalog();
    const passbandNames = new Set(PASSBAND_AND_INT5_REPORTS.map(r => r.source));
    assert.deepEqual(
      catalog.filter(row => passbandNames.has(row.expected.source)),
      PASSBAND_AND_INT5_REPORTS.map(r => cat("io", "check", r)),
    );
    const rxControlNames = new Set(RX_CONTROL_REPORTS.map(r => r.source));
    assert.deepEqual(
      catalog.filter(row => rxControlNames.has(row.expected.source)),
      RX_CONTROL_REPORTS.map(r => cat("rx", "check", r)),
    );
  });

  it("stock catalog requires the exact ordered rx-ssb frame set", () => {
    const rows = loadReportCatalog().filter(row => row.expected.source.startsWith("rx-ssb-"));
    assert.deepEqual(
      rows,
      RX_SSB_STOCK_REPORTS.map(r => cat("rx", "check", r)),
    );
    for (const row of rows) {
      assert.deepEqual(Object.keys(row.expected.counts), ["syntheticWindows", "stockWindows"]);
      assert.ok(!GROUP_OUTPUTS.rx.includes(row.expected.source));
    }
    assert.ok(!GROUP_OUTPUTS.rx.includes("rx-ssb-quadrature"));
    assert.equal(
      rows.reduce((sum, row) => sum + (row.expected.size - 116), 0),
      4592236,
    );
  });

  it("stock catalog requires table-prefixed, uart, meters, dvs, batch1, and tx/rx reports", () => {
    const bySource = catalogBySource(loadReportCatalog());
    for (const row of CINIT_CHECK_REPORTS) {
      const source = row.expected.source;
      const actual = bySource.get(source)!;
      assert.deepEqual(actual, row);
      assert.deepEqual(Object.keys(actual.expected.counts), Object.keys(row.expected.counts));
      assert.equal(actual.expected.size, CINIT_FILE_SIZES[source] + CINIT_TABLES[source][1].length);
    }
    for (const [group, reports] of [
      ["core", [...UART_REPORTS, METERS_REPORT]],
      ["tx", DVS_REPORTS],
    ] as const) {
      for (const report of reports) {
        const row = bySource.get(report.source)!;
        assert.deepEqual(row, cat(group, "check", report));
        assert.deepEqual(Object.keys(row.expected.counts), Object.keys(report.counts));
      }
    }
    for (const row of BATCH1_CATALOG_REPORTS) {
      const actual = bySource.get(row.expected.source)!;
      assert.deepEqual(actual, row);
      assert.deepEqual(Object.keys(actual.expected.counts), Object.keys(row.expected.counts));
    }
    for (const [group, report] of [
      ["tx", TX_AM_REPORT],
      ["tx", TX_COMPRESSION_REPORT],
      ["tx", NCO_MATH_REPORT],
      ["tx", TX_FM_REPORT],
      ["tx", TX_SSB_REPORT],
      ["tx", TX_FM_SUBTONE_REPORT],
      ["rx", NB_SAMPLES_REPORT],
    ] as const) {
      const actual = bySource.get(report.source)!;
      assert.deepEqual(actual, cat(group, "check", report));
      assert.deepEqual(Object.entries(actual.expected.counts), Object.entries(report.counts));
    }
  });

  it("stock tx catalog splits erase, table, and voice batches", () => {
    const catalog = loadReportCatalog().filter(row => row.group === "tx");
    assert.ok(catalog.some(row => row.expected.source === AUDIO_OUT_REPORT.source));
    const expected = catalog.filter(row => row.route === "check").map(row => row.expected);
    const reports = Object.fromEntries(expected.map(r => [r.source, Buffer.alloc(r.size)]));
    const batches = prepareBatches(expected, reports);
    assert.deepEqual(
      batches.map(b => [
        b.frames.length,
        b.frames.reduce((s, [, d]) => s + d.length, 0),
        b.response.length,
      ]),
      [
        [11, 923634, 636],
        [7, 1003491, 538],
        [1, 1009410, 87],
        [9, 915010, 689],
      ],
    );
    assert.deepEqual(
      batches.slice(1).map(b => b.frames.map(([name]) => name.toString("ascii"))),
      [
        ["tx-fm-subtone", ...TX_DVS_BATCH],
        ["voice"],
        [...TX_AUDIO_BATCH, ...expected.slice(-7).map(r => r.source)],
      ],
    );
  });

  it("stock catalog batches core, io, and tx reports by payload not shard", () => {
    const catalog = loadReportCatalog().filter(
      row => row.group === "core" || row.group === "io" || row.group === "tx",
    );
    const expected = catalog.filter(row => row.route === "check").map(row => row.expected);
    const reports = Object.fromEntries(expected.map(r => [r.source, Buffer.alloc(r.size)]));
    const batches = prepareBatches(expected, reports);
    assert.deepEqual(
      batches.map(b => [
        b.frames.length,
        b.frames.reduce((s, [, d]) => s + d.length, 0),
        b.response.length,
      ]),
      [
        [13, 808920, 941],
        [5, 1033858, 366],
        [11, 976743, 677],
        [7, 878486, 507],
        [2, 727404, 145],
        [2, 1034092, 146],
        [5, 700762, 333],
        [10, 1028404, 744],
        [2, 65572, 175],
        [1, 2007368, 83],
        [3, 60396, 199],
      ],
    );
    assert.deepEqual(
      batches.slice(3).map(b => b.frames.map(([name]) => name.toString("ascii"))),
      [
        [...TX_DVS_BATCH, "timers"],
        ["filters", "runs"],
        ["voice", "meters"],
        INT5_IO_BATCH,
        [...TX_AUDIO_BATCH, ...expected.slice(-14, -6).map(r => r.source)],
        ["af-cut-init", "baseband"],
        ["fft"],
        ["fir-steps", "cascades", "live"],
      ],
    );
  });
});

describe("QualificationTableFingerprintTests", () => {
  it("only selected table digests are printed", () => {
    const tables = new Map<number, Buffer>([
      [0x11831aa0, Buffer.alloc(396, "R")],
      [0x11832ba8, Buffer.alloc(202, "P")],
      [0x118327d0, Buffer.alloc(324, "E")],
      [0x118331a8, Buffer.alloc(16, "A")],
      [0x118331b8, Buffer.alloc(16, "B")],
      [0x11833268, Buffer.alloc(48, "N")],
      [0x11833298, Buffer.alloc(32, "D")],
      [0x11830000, Buffer.from("not a qualification table")],
    ]);
    const curve =
      "0x11831aa0 (396 bytes) SHA-256: 6afe8ecfc8272fc2909cbaf47e844eb2c6868c044dab92a055f7c2234acca259";
    const txTables = [
      "DSP 02-05 .cinit tx-processor 0x11832ba8 (202 bytes) SHA-256: " +
        "d7f4bc85fe6d22c922cb341145d0737268e0f7284309620888a01499ea7aa66b",
      "DSP 02-05 .cinit tx-eq 0x118327d0 (324 bytes) SHA-256: " +
        "916e0a2039a8bb5da13070e4208b4ad7e0a23807f654a92c2dde73712e86eb88",
    ];
    const coreCurve = `DSP 02-05 .cinit ramps ${curve}`;
    for (const [selected, expected] of [
      [["io"], []],
      [
        ["io", "rx"],
        [
          "DSP 02-05 .cinit rx-ssb-quadrature 0x118331a8 (16 bytes) SHA-256: " +
            "991204fba2b6216d476282d375ab88d20e6108d109aecded97ef424ddd114706",
          "DSP 02-05 .cinit rx-ssb-quadrature 0x118331b8 (16 bytes) SHA-256: " +
            "900dfeb7f1b5e344209e2abce56c333dafe606fb3bf59f68ab2b0e2ef8a0662b",
          "DSP 02-05 .cinit rx-ssb-quadrature 0x11833268 (48 bytes) SHA-256: " +
            "500059245c6e6c3ed0a7533594f54d3e2bf0e87bff580f0147b02ef0d35bdffd",
          "DSP 02-05 .cinit rx-ssb-quadrature 0x11833298 (32 bytes) SHA-256: " +
            "bb391415c05e39d77ca17381d3be3f7d0cd5e5332e5a579311adaa0aa62106e9",
        ],
      ],
      [["core"], [coreCurve]],
      [["tx"], [...txTables, `DSP 02-05 .cinit tx-input ${curve}`]],
      [["core", "tx"], [coreCurve, ...txTables]],
    ] as const) {
      let out = "";
      printQualificationTableFingerprints(tables, new Set<ProbeGroup>(selected), s => {
        out += s;
      });
      assert.deepEqual(out ? out.trimEnd().split("\n") : [], expected);
    }
  });

  it("missing or wrong table extents produce no fingerprints", () => {
    for (const data of [null, Buffer.alloc(323), Buffer.alloc(325)]) {
      const tables = new Map<number, Buffer>([[0x11832ba8, Buffer.alloc(202)]]);
      if (data !== null) tables.set(0x118327d0, data);
      let out = "";
      assert.throws(
        () =>
          printQualificationTableFingerprints(tables, new Set<ProbeGroup>(["tx"]), s => {
            out += s;
          }),
        /missing or malformed tx-eq \.cinit table/,
      );
      assert.equal(out, "");
    }
  });

  it("rx-ssb requires all four exact table extents before printing", () => {
    const exact: readonly (readonly [number, number])[] = [
      [0x118331a8, 16],
      [0x118331b8, 16],
      [0x11833268, 48],
      [0x11833298, 32],
    ];
    for (const [address, size] of exact) {
      for (const badSize of [null, size - 1, size + 1]) {
        const tables = new Map<number, Buffer>();
        for (const [a, n] of exact) {
          if (a !== address) tables.set(a, Buffer.alloc(n));
        }
        if (badSize !== null) tables.set(address, Buffer.alloc(badSize));
        let out = "";
        assert.throws(
          () =>
            printQualificationTableFingerprints(tables, new Set<ProbeGroup>(["rx"]), s => {
              out += s;
            }),
          /missing or malformed rx-ssb-quadrature \.cinit table/,
        );
        assert.equal(out, "");
      }
    }
  });
});

interface FixtureRow {
  source: string;
  bytes: number;
  counts: Record<string, number>;
  data: string;
}

describe("DspReportCatalogTests", () => {
  let publicWriteMask: Buffer;
  let cMaskUartFixtures: Record<string, Buffer>;
  let fullTxFixtures: Record<string, FixtureRow>;
  let fixtures: Record<string, Buffer>;

  before(() => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-mask-"));
    try {
      publicWriteMask = modelMask(tmp);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    const fixtureScript = join(ROOT, "tests/dsp/checker-reports.ts");
    const runFixture = (args: string[] = []): FixtureRow[] => {
      const proc = spawnSync(process.execPath, [fixtureScript, ...args], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        timeout: 60_000,
      });
      assert.ifError(proc.error);
      assert.equal(proc.status, 0, proc.stderr);
      return JSON.parse(proc.stdout) as FixtureRow[];
    };
    const rows = runFixture();
    fixtures = Object.fromEntries(rows.map(r => [r.source, Buffer.from(r.data, "base64")]));
    cMaskUartFixtures = Object.fromEntries(
      runFixture(["--uart-c-mask", publicWriteMask.toString("hex")]).map(r => [
        r.source,
        Buffer.from(r.data, "base64"),
      ]),
    );
    fullTxFixtures = Object.fromEntries(runFixture(["--full-tx"]).map(r => [r.source, r]));
  });

  function createHarness(t: TestContext) {
    const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "dsp-cat-")));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const catalogFile = join(temp, "catalog.toml");
    writeFileSync(catalogFile, "", "utf8");

    const state = {
      catalogRows: null as CatalogReport[] | null,
      decodedImage: Buffer.from("synthetic") as Buffer,
      readDecodedCalls: [] as [string, string][],
      tablesOverride: null as Map<number, Buffer> | null,
      useRealCoefficientTables: false,
      coefficientTablesCalls: [] as Buffer[],
      modelMaskOverride: publicWriteMask as Buffer | null,
      modelMaskCalls: [] as string[],
      compareMasksCalls: [] as [Buffer, Buffer][],
      fingerprintsCalls: [] as [ReadonlyMap<number, Buffer>, ReadonlySet<ProbeGroup>][],
      headlessCalls: [] as (readonly string[])[],
      headlessError: null as Error | null,
      txFmSubtoneCalls: [] as [Buffer, Buffer, ReadonlyMap<number, Buffer>][],
      txSsbCalls: [] as [Buffer, ReadonlyMap<number, Buffer>][],
      tsCalls: [] as [readonly ExpectedReport[], Readonly<Record<string, Buffer>>][],
      tsSkipReal: false,
      tsCustom: null as
        | ((exp: readonly ExpectedReport[], reps: Readonly<Record<string, Buffer>>) => Promise<void>)
        | null,
      batchCalls: [] as Batch[],
      batchWrapper: null as ((batch: Batch, opts: CheckBatchOptions) => Promise<void>) | null,
      codeDirOverride: undefined as string | undefined,
      readCalls: [] as [string, number][],

      gain: null as Buffer | null,
      ioReports: {} as Record<string, Buffer>,
      epwmReports: {} as Record<string, Buffer>,
      dvsReports: {} as Record<string, Buffer>,
      timersReport: null as Buffer | null,
      coreRecordReports: {} as Record<string, Buffer>,
      uartReports: {} as Record<string, Buffer>,
      audioOut: null as Buffer | null,
      rxControlReports: {} as Record<string, Buffer>,
      cinitReports: {} as Record<string, Buffer>,
      compression: null as Buffer | null,
      nco: null as Buffer | null,
      txFm: null as Buffer | null,
      txFmSubtone: null as Buffer | null,
      txSsb: null as Buffer | null,
      rxSsbReports: {} as Record<string, Buffer>,
      memory: null as Buffer | null,
      rounding: null as Buffer | null,
      startupReports: {} as Record<string, Buffer>,
      extra: {} as Record<string, (path: string) => void>,
      omit: new Set<string>(),
    };

    const writeCatalog = (text: string) => {
      state.catalogRows = null;
      writeFileSync(catalogFile, text, "utf8");
    };

    const useStockCatalogRows = (...reports: ExpectedReport[]) => {
      const wanted = new Set(reports.map(r => r.source));
      state.catalogRows = loadReportCatalog(REPORT_CATALOG).filter(row =>
        wanted.has(row.expected.source),
      );
    };

    const useCinitFixtures = (...sources: string[]) => {
      state.cinitReports = {};
      const tables = new Map<number, Buffer>();
      for (const source of sources) {
        const full = fixtures[source];
        state.cinitReports[source] = full.subarray(full.length - CINIT_FILE_SIZES[source]);
        const [address, table] = CINIT_TABLES[source];
        tables.set(address, table);
      }
      state.useRealCoefficientTables = true;
      state.tablesOverride = null;
      state.decodedImage = syntheticCinitImage(tables);
      return tables;
    };

    const useUartFixtures = (frames: Record<string, Buffer>) => {
      state.uartReports = {
        result: frames.result,
        commands: frames.commands.subarray(128),
      };
      state.coreRecordReports.interrupts = fixtures.interrupts;
    };

    const useRxSsbFixtures = () => {
      state.rxSsbReports = Object.fromEntries(
        RX_SSB_STOCK_REPORTS.map(r => [r.source, fixtures[r.source]]),
      );
      state.useRealCoefficientTables = true;
      state.tablesOverride = null;
      state.decodedImage = syntheticCinitImage(RX_SSB_TABLES);
    };

    const produce = (cmd: readonly string[]) => {
      state.headlessCalls.push(cmd);
      if (state.headlessError) throw state.headlessError;
      assert.equal(cmd.at(-1), "-deleteProject");
      const args = cmd.slice(cmd.indexOf("C674xProbe.java") + 1, -1);
      assert.equal(args.length, 42);
      const work = dirname(args[1]);
      assert.deepEqual(
        args.slice(1, 4),
        ["result", "commands", "interrupts"].map(n => join(work, n)),
      );
      assert.deepEqual(args.slice(6, 8), [join(work, "spi"), "false"]);
      assert.deepEqual(
        args.slice(8, 13),
        ["codec", "mcasp", "dma", "startup", "blocks"].map(n => join(work, n)),
      );
      assert.equal(args[4], join(work, "timers"));
      assert.equal(args[13], join(work, "ramps"));
      assert.deepEqual(args.slice(15, 17), [join(work, "filters"), join(work, "runs")]);
      assert.deepEqual(args.slice(22, 24), [join(work, "tx-input"), join(work, "audio-out")]);
      assert.deepEqual(args.slice(24, 26), [join(work, "voice"), join(work, "rx-resets")]);
      assert.deepEqual(
        args.slice(26, 29),
        ["erases", "recordings", "playback"].map(n => join(work, n)),
      );
      assert.equal(args[34], join(work, "tx-voice"));
      assert.deepEqual(
        args.slice(29, 34),
        ["notches", "epwm", "epwm-output", "epwm-timebase", "agc"].map(n => join(work, n)),
      );
      assert.deepEqual(
        args.slice(35, 41),
        ["tx-processor", "tx-eq", "gain-math", "tx-compression", "apf", "soft-division"].map(n =>
          join(work, n),
        ),
      );

      const groups = args[41] === "all" ? [...PROBE_GROUPS] : args[41].split(",");
      const writeIfPresent = (path: string, data: Buffer | undefined) => {
        const name = basename(path);
        if (data !== undefined && !state.omit.has(name)) {
          writeFileSync(path, data);
        }
      };

      for (const [group, indices, reportDict] of [
        ["core", [1, 2], state.uartReports],
        ["core", [3, 5], state.coreRecordReports],
        ["rx", [25, 33], state.rxControlReports],
        ["tx", [24, 26, 27, 28, 34], state.dvsReports],
      ] as const) {
        if (groups.includes(group)) {
          for (const idx of indices) {
            writeIfPresent(args[idx], reportDict[basename(args[idx])]);
          }
        }
      }
      for (const [group, idx] of [
        ["core", 13],
        ["tx", 22],
        ["tx", 35],
        ["tx", 36],
      ] as const) {
        if (groups.includes(group)) {
          writeIfPresent(args[idx], state.cinitReports[basename(args[idx])]);
        }
      }
      if (groups.includes("core")) {
        if (state.timersReport !== null) writeIfPresent(args[4], state.timersReport);
        if (state.memory !== null) writeIfPresent(join(work, "memory-helpers"), state.memory);
        if (state.rounding !== null) writeIfPresent(join(work, "rts-rounding"), state.rounding);
        for (const [source, data] of Object.entries(state.startupReports)) {
          writeIfPresent(join(work, source), data);
        }
      }
      if (groups.includes("rx")) {
        for (const source of ["rx-demod-setup", "rx-contour"]) {
          writeIfPresent(join(work, source), state.rxControlReports[source]);
        }
        for (const [source, data] of Object.entries(state.rxSsbReports)) {
          writeIfPresent(join(work, source), data);
        }
      }
      if (groups.includes("io")) {
        const ioTargets = [
          ...args.slice(8, 13),
          ...[14, 15, 16, 17, 18, 19, 20].map(i => args[i]),
          join(work, AUDIO_PIPELINE_INIT_REPORT.source),
          join(work, AF_CUT_INIT_REPORT.source),
          join(work, "fir-steps"),
        ];
        for (const target of ioTargets) {
          writeIfPresent(target, state.ioReports[basename(target)]);
        }
      }
      if (groups.includes("tx")) {
        if (state.audioOut !== null) writeIfPresent(args[23], state.audioOut);
        for (const target of args.slice(30, 33)) {
          writeIfPresent(target, state.epwmReports[basename(target)]);
        }
        if (state.nco !== null) writeIfPresent(join(work, "nco-math"), state.nco);
        if (state.txFm !== null) writeIfPresent(join(work, "tx-fm"), state.txFm);
        if (state.txFmSubtone !== null)
          writeIfPresent(join(work, "tx-fm-subtone"), state.txFmSubtone);
        if (state.txSsb !== null) writeIfPresent(join(work, "tx-ssb"), state.txSsb);
        if (state.gain !== null) writeIfPresent(args[37], state.gain);
        if (state.compression !== null) writeIfPresent(args[38], state.compression);
      }
      for (const [name, fn] of Object.entries(state.extra)) {
        fn(join(work, name));
      }
    };

    const deps = (): CheckDeps => ({
      reportCatalogPath: catalogFile,
      ...(state.catalogRows !== null ? { loadReportCatalog: () => state.catalogRows! } : {}),
      readDecoded: (path, board) => {
        state.readDecodedCalls.push([path, board]);
        return state.decodedImage;
      },
      privateParent: () => temp,
      headless: () => "unused",
      runHeadless: produce,
      coefficientTables: decoded => {
        state.coefficientTablesCalls.push(decoded);
        if (state.tablesOverride !== null) return state.tablesOverride;
        if (state.useRealCoefficientTables) return coefficientTables(decoded);
        return new Map();
      },
      modelMask: work => {
        state.modelMaskCalls.push(work);
        if (state.modelMaskOverride !== null) return state.modelMaskOverride;
        return modelMask(work);
      },
      compareMasks: (actual, model) => {
        state.compareMasksCalls.push([actual, model]);
        return compareMasks(actual, model);
      },
      readCatalogReport: (path, size) => {
        state.readCalls.push([basename(path), size]);
        return readCatalogReport(path, size);
      },
      checkTxSsbCoefficients: (report, tables) => {
        state.txSsbCalls.push([report, tables]);
        checkTxSsbCoefficients(report, tables);
      },
      checkTxFmSubtoneTables: (report, decoded, tables) => {
        state.txFmSubtoneCalls.push([report, decoded, tables]);
        checkTxFmSubtoneTables(report, decoded, tables);
      },
      checkReports: async (expected, reports) => {
        state.tsCalls.push([expected, reports]);
        if (state.tsSkipReal) return;
        if (state.tsCustom) {
          await state.tsCustom(expected, reports);
          return;
        }
        await checkReports(expected, reports, {
          codeDir: state.codeDirOverride,
          checkBatch: async (batch, opts) => {
            state.batchCalls.push(batch);
            if (state.batchWrapper) {
              await state.batchWrapper(batch, opts);
            } else {
              await checkBatch(batch, opts);
            }
          },
        });
      },
      printQualificationTableFingerprints: (tables, selected) => {
        state.fingerprintsCalls.push([tables, selected]);
      },
      stderr: () => {},
    });

    const runCheck = (groups: string, checkTsShadow = false) =>
      check(import.meta.filename, { groups, checkTsShadow, deps: deps() });

    const runCli = async (argv: string[]) => {
      let stdout = "";
      let stderr = "";
      const code = await main(argv, {
        prog: "check-dsp-execution",
        stdout: s => {
          stdout += s;
        },
        stderr: s => {
          stderr += s;
        },
        deps: deps(),
      });
      return { code, stdout, stderr };
    };

    const useFullIoFixtures = () => {
      const audioInit: ExpectedReport = {
        ...AUDIO_PIPELINE_INIT_REPORT,
        counts: { ...AUDIO_PIPELINE_INIT_REPORT.counts, postCallStores: 4 },
      };
      const rows = loadReportCatalog(REPORT_CATALOG)
        .filter(row => row.group === "io")
        .map(row =>
          row.expected.source === AUDIO_PIPELINE_INIT_REPORT.source
            ? { ...row, expected: audioInit }
            : row,
        );
      state.catalogRows = rows;
      const ioTables = new Map<number, Buffer>();
      const rawBatch2: Record<string, Buffer> = {};
      for (const source of ["fir-steps", "cascades", "live"] as const) {
        const framed = fixtures[source];
        let cursor = 0;
        for (const [, address, size] of PREFIX_REPORT_SPECS[source][1]) {
          const chunk = framed.subarray(cursor, cursor + size);
          if (ioTables.has(address)) assert.deepEqual(ioTables.get(address), chunk);
          ioTables.set(address, chunk);
          cursor += size;
        }
        rawBatch2[source] = framed.subarray(cursor);
      }
      state.useRealCoefficientTables = false;
      state.tablesOverride = ioTables;
      state.ioReports = {
        ...Object.fromEntries(POSITIONAL_IO_REPORTS.map(r => [r.source, fixtures[r.source]])),
        [audioInit.source]: fixtures[AUDIO_PIPELINE_INIT_REPORT.source],
        ...Object.fromEntries(PASSBAND_AND_INT5_REPORTS.map(r => [r.source, fixtures[r.source]])),
        [AF_CUT_INIT_REPORT.source]: fixtures[AF_CUT_INIT_REPORT.source],
        ...rawBatch2,
      };
      return rows;
    };

    const useMixedRxFixtures = () => {
      const expected = [RX_FM_PHASE_REPORT, ...RX_SSB_STOCK_REPORTS, ...RX_CONTROL_REPORTS];
      useStockCatalogRows(...expected);
      useRxSsbFixtures();
      state.rxControlReports = Object.fromEntries(
        RX_CONTROL_REPORTS.map(r => [r.source, fixtures[r.source]]),
      );
      state.extra[RX_FM_PHASE_REPORT.source] = p =>
        writeFileSync(p, fixtures[RX_FM_PHASE_REPORT.source]);
      const data: Record<string, Buffer> = {
        [RX_FM_PHASE_REPORT.source]: fixtures[RX_FM_PHASE_REPORT.source],
        ...state.rxSsbReports,
        ...state.rxControlReports,
      };
      return { expected, data };
    };

    const syntheticRxSsbExpected = (rows: readonly ExpectedReport[]): ExpectedReport[] =>
      rows.map(row =>
        Object.hasOwn(state.rxSsbReports, row.source)
          ? {
              ...row,
              counts: { syntheticWindows: row.counts.stockWindows, stockWindows: 0 },
            }
          : row,
      );

    return {
      temp,
      state,
      writeCatalog,
      useStockCatalogRows,
      useCinitFixtures,
      useUartFixtures,
      useRxSsbFixtures,
      useFullIoFixtures,
      useMixedRxFixtures,
      syntheticRxSsbExpected,
      runCheck,
      runCli,
    };
  }

  it("gain-math check reads once and passes to restricted checker", async t => {
    const h = createHarness(t);
    h.writeCatalog(GAIN_MATH_ROW);
    h.state.gain = fixtures["gain-math"];
    await h.runCheck("tx");
    assert.equal(h.state.headlessCalls.length, 1);
    assert.deepEqual(h.state.readCalls, [["gain-math", GAIN_MATH_REPORT.size]]);
    assert.equal(h.state.tsCalls.length, 1);
    assert.deepEqual(h.state.tsCalls[0], [[GAIN_MATH_REPORT], { "gain-math": h.state.gain }]);
  });

  it("dvs rejects unlisted, missing, and wrong-size outputs before dispatch", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(...DVS_REPORTS);
    const rows = [...h.state.catalogRows!];
    h.state.dvsReports = Object.fromEntries(DVS_REPORTS.map(r => [r.source, fixtures[r.source]]));
    for (const row of rows) {
      const source = row.expected.source;
      const data = fixtures[source];
      h.state.catalogRows = rows.filter(r => r !== row);
      await assert.rejects(h.runCheck("tx"), /Unexpected DSP report output/);
      h.state.catalogRows = rows;
      for (const [bad, message] of [
        [null, /missing report/],
        [data.subarray(0, -1), /Unexpected DSP report size/],
        [Buffer.concat([data, Buffer.of(0)]), /Unexpected DSP report size/],
      ] as const) {
        if (bad === null) delete h.state.dvsReports[source];
        else h.state.dvsReports[source] = bad;
        await assert.rejects(h.runCheck("tx"), message);
      }
      h.state.dvsReports[source] = data;
    }
    assert.equal(h.state.tsCalls.length, 0);
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("dvs same-size corruption in restricted batches fails cli without success", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(...DVS_REPORTS);
    h.state.dvsReports = Object.fromEntries(DVS_REPORTS.map(r => [r.source, fixtures[r.source]]));
    for (const report of DVS_REPORTS) {
      const source = report.source;
      const data = fixtures[source];
      const corrupted = flipLastByte(data);
      h.state.dvsReports[source] = corrupted;
      h.state.batchCalls = [];
      const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "tx"]);
      assert.equal(code, 2);
      assert.match(stderr, /error: DSP report check failed/);
      assert.equal(stdout, "");
      assert.equal(h.state.batchCalls.length, source === VOICE_REPORT.source ? 2 : 1);
      assert.ok(
        h.state.batchCalls
          .at(-1)!
          .frames.some(([n, d]) => n.toString("ascii") === source && d.equals(corrupted)),
      );
      h.state.dvsReports[source] = data;
    }
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("positional meters and audio-out follow shards and share bounded bytes", async t => {
    const h = createHarness(t);
    const rows = [cat("core", "check", METERS_REPORT), cat("tx", "check", AUDIO_OUT_REPORT)];
    h.useStockCatalogRows(METERS_REPORT, AUDIO_OUT_REPORT);
    h.state.audioOut = fixtures["audio-out"];
    h.state.coreRecordReports.meters = fixtures.meters;
    const fx: Record<string, Buffer> = { "audio-out": h.state.audioOut, meters: fixtures.meters };
    for (const group of ["core", "tx"] as const) {
      h.state.tsCalls = [];
      h.state.readCalls = [];
      const expected = rows.filter(r => r.group === group).map(r => r.expected);
      await h.runCheck(group);
      assert.equal(h.state.tsCalls.length, 1);
      assert.deepEqual(h.state.tsCalls[0], [
        expected,
        Object.fromEntries(expected.map(r => [r.source, fx[r.source]])),
      ]);
      assert.deepEqual(
        h.state.readCalls,
        expected.map(r => [r.source, r.size]),
      );
    }
  });

  it("timers, meters, dvs, passband, int5, and tx-audio use real batches", async t => {
    const h = createHarness(t);
    const txInput = CINIT_SYNTHETIC_REPORTS["tx-input"];
    const selected = new Set([
      ERASES_REPORT.source,
      TIMERS_REPORT.source,
      METERS_REPORT.source,
      VOICE_REPORT.source,
      AUDIO_OUT_REPORT.source,
      TX_INPUT_REPORT.source,
      ...PASSBAND_AND_INT5_REPORTS.map(r => r.source),
    ]);
    const rows = loadReportCatalog(REPORT_CATALOG)
      .filter(row => selected.has(row.expected.source))
      .map(row =>
        row.expected.source === TX_INPUT_REPORT.source ? { ...row, expected: txInput } : row,
      );
    h.state.catalogRows = rows;
    h.state.audioOut = fixtures["audio-out"];
    h.useCinitFixtures("tx-input");
    h.state.dvsReports = { erases: fixtures.erases, voice: fixtures.voice };
    h.state.timersReport = fixtures.timers;
    h.state.coreRecordReports.meters = fixtures.meters;
    h.state.ioReports = Object.fromEntries(
      PASSBAND_AND_INT5_REPORTS.map(r => [r.source, fixtures[r.source]]),
    );
    await h.runCheck("tx,core,io");
    assert.deepEqual(
      h.state.batchCalls.map(b => b.frames.map(([n]) => n.toString("ascii"))),
      [["erases", "timers", "filters", "runs"], ["voice", "meters"], INT5_IO_BATCH, TX_AUDIO_BATCH],
    );
    assert.equal(h.state.headlessCalls.at(-1)!.at(-2), "core,io,tx");
  });

  it("audio-out rejects bad inventory, size, and same-size corruption", async t => {
    const h = createHarness(t);
    h.state.audioOut = fixtures["audio-out"];
    await assert.rejects(h.runCheck("tx"), /Unexpected DSP report output/);
    h.useStockCatalogRows(AUDIO_OUT_REPORT);
    h.state.omit.add("audio-out");
    await assert.rejects(h.runCheck("tx"), /missing report/);
    h.state.omit.clear();
    for (const wrong of [
      fixtures["audio-out"].subarray(0, -1),
      Buffer.concat([fixtures["audio-out"], Buffer.of(0)]),
    ]) {
      h.state.audioOut = wrong;
      await assert.rejects(h.runCheck("tx"), /Unexpected DSP report size/);
    }
    assert.equal(h.state.tsCalls.length, 0);

    h.state.audioOut = flipLastByte(fixtures["audio-out"]);
    const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "tx"]);
    assert.equal(code, 2);
    assert.ok(stderr.endsWith("error: DSP report check failed\n"));
    assert.equal(stdout, "");
    assert.equal(h.state.batchCalls.length, 1);
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("rx control reports reject unlisted, missing, and wrong sizes before dispatch", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(...RX_SSB_STOCK_REPORTS);
    h.useRxSsbFixtures();
    for (const report of RX_CONTROL_REPORTS) {
      h.state.rxControlReports = { [report.source]: fixtures[report.source] };
      await assert.rejects(h.runCheck("rx"), /Unexpected DSP report output/);
    }
    h.useStockCatalogRows(...RX_CONTROL_REPORTS, ...RX_SSB_STOCK_REPORTS);
    for (const report of RX_CONTROL_REPORTS) {
      const data = fixtures[report.source];
      h.state.rxControlReports = Object.fromEntries(
        RX_CONTROL_REPORTS.map(r => [r.source, fixtures[r.source]]),
      );
      h.state.omit.add(report.source);
      await assert.rejects(h.runCheck("rx"), /missing report/);
      h.state.omit.clear();
      for (const wrong of [data.subarray(0, -1), Buffer.concat([data, Buffer.of(0)])]) {
        h.state.rxControlReports[report.source] = wrong;
        await assert.rejects(h.runCheck("rx"), /Unexpected DSP report size/);
      }
    }
    assert.equal(h.state.tsCalls.length, 0);
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("passband and int5 reject unlisted, missing, wrong size, and late-batch corruption", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(...PASSBAND_AND_INT5_REPORTS);
    const rows = [...h.state.catalogRows!];
    h.state.ioReports = Object.fromEntries(
      PASSBAND_AND_INT5_REPORTS.map(r => [r.source, fixtures[r.source]]),
    );
    for (const row of rows) {
      const source = row.expected.source;
      const data = fixtures[source];
      h.state.catalogRows = rows.filter(r => r !== row);
      await assert.rejects(h.runCheck("io"), /Unexpected DSP report output/);
      h.state.catalogRows = rows;
      h.state.omit.add(source);
      await assert.rejects(h.runCheck("io"), /missing report/);
      h.state.omit.clear();
      for (const wrong of [data.subarray(0, -1), Buffer.concat([data, Buffer.of(0)])]) {
        h.state.ioReports[source] = wrong;
        await assert.rejects(h.runCheck("io"), /Unexpected DSP report size/);
      }
      h.state.ioReports[source] = data;
    }
    assert.equal(h.state.tsCalls.length, 0);

    const fullRows = h.useFullIoFixtures();
    for (const report of PASSBAND_AND_INT5_REPORTS) {
      const source = report.source;
      const data = fixtures[source];
      const lastBatch = FULL_IO_BATCHES.findIndex(b => b.includes(source));
      for (const [badData, counts] of [
        [flipLastByte(data), report.counts],
        [data, { records: report.counts.records + 1 }],
      ] as const) {
        h.state.ioReports[source] = badData;
        h.state.batchCalls = [];
        h.state.catalogRows = fullRows.map(row =>
          row.expected.source === source ? { ...row, expected: { ...report, counts } } : row,
        );
        const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "io"]);
        assert.equal(code, 2);
        assert.match(stderr, /error: DSP report check failed\n/);
        assert.equal(stdout, "");
        assert.deepEqual(
          h.state.batchCalls.map(b => b.frames.map(([n]) => n.toString("ascii"))),
          FULL_IO_BATCHES.slice(0, lastBatch + 1),
        );
      }
      h.state.ioReports[source] = data;
    }
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("timers checks bounded read, inventory, size, corruption, and count mismatch", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(TIMERS_REPORT);
    h.state.timersReport = fixtures.timers;
    await h.runCheck("io", true);
    assert.equal(h.state.tsCalls.length, 0);

    await h.runCheck("core");
    assert.deepEqual(h.state.readCalls, [["timers", TIMERS_REPORT.size]]);
    assert.equal(h.state.batchCalls.length, 1);

    h.state.catalogRows = null;
    h.writeCatalog("");
    await assert.rejects(h.runCheck("core"), /Unexpected DSP report output/);
    h.useStockCatalogRows(TIMERS_REPORT);
    h.state.omit.add("timers");
    await assert.rejects(h.runCheck("core"), /missing report/);
    h.state.omit.clear();
    for (const wrong of [
      fixtures.timers.subarray(0, -1),
      Buffer.concat([fixtures.timers, Buffer.of(0)]),
    ]) {
      h.state.timersReport = wrong;
      await assert.rejects(h.runCheck("core"), /Unexpected DSP report size/);
    }
    for (const [report, timers] of [
      [TIMERS_REPORT, flipLastByte(fixtures.timers)],
      [{ ...TIMERS_REPORT, counts: { records: 109 } }, fixtures.timers],
    ] as const) {
      h.state.timersReport = timers;
      h.state.catalogRows = [cat("core", "check", report)];
      const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "core"]);
      assert.equal(code, 2);
      assert.match(stderr, /error: DSP report check failed/);
      assert.equal(stdout, "");
    }
  });

  it("core qualifies uart reports with the public c mask", async t => {
    const h = createHarness(t);
    h.useCinitFixtures("ramps");
    h.useUartFixtures(cMaskUartFixtures);
    h.state.startupReports = Object.fromEntries(
      STARTUP_REPORTS.map(r => [r.source, fixtures[r.source]]),
    );
    h.state.memory = fixtures["memory-helpers"];
    h.state.rounding = fixtures["rts-rounding"];
    h.state.extra = {
      "istp-vectors": p => writeFileSync(p, fixtures["istp-vectors"]),
      "rts-cosine-folds": p => writeFileSync(p, fixtures["rts-cosine-folds"]),
    };
    assert.equal(
      createHash("sha256").update(publicWriteMask).digest("hex"),
      "0b6eb8b3ca04a2830966486931ac4d2325d382d3bdcb329bfd36d64f6f5f5708",
    );
    const syntheticCounts: Record<string, Record<string, number>> = {
      ramps: CINIT_SYNTHETIC_COUNTS.ramps,
      "rts-cosine-folds": { syntheticCalls: 48, stockCalls: 0 },
    };
    h.state.timersReport = fixtures.timers;
    h.state.coreRecordReports.meters = fixtures.meters;
    const fixtureSources = new Set([
      ...Object.keys(h.state.cinitReports),
      ...Object.keys(h.state.coreRecordReports),
      ...Object.keys(h.state.uartReports),
      ...Object.keys(h.state.extra),
      ...Object.keys(h.state.startupReports),
      MEMORY_HELPERS_REPORT.source,
      RTS_ROUNDING_REPORT.source,
      TIMERS_REPORT.source,
    ]);
    const rows = loadReportCatalog(REPORT_CATALOG)
      .filter(row => row.group === "core" && fixtureSources.has(row.expected.source))
      .map(row => ({
        ...row,
        expected: {
          ...row.expected,
          counts: syntheticCounts[row.expected.source] ?? row.expected.counts,
        },
      }));
    h.state.catalogRows = rows;
    h.state.modelMaskOverride = null; // Run real Rust modelMask probe.
    const enabled = await h.runCheck("core");
    assert.equal(enabled, 53);
    assert.equal(h.state.batchCalls.length, 1);
    assert.equal(h.state.fingerprintsCalls.length, 1);
    assert.equal(h.state.modelMaskCalls.length, 1);
    assert.equal(h.state.compareMasksCalls.length, 1);
    const [, sentFrames] = h.state.tsCalls[0];
    assert.deepEqual(
      sentFrames.commands,
      Buffer.concat([h.state.uartReports.result.subarray(0, 128), h.state.uartReports.commands]),
    );
  });

  it("uart commands require validated result mask and reject synthetic mask, inventory, and corruption", async t => {
    const h = createHarness(t);
    h.useUartFixtures(cMaskUartFixtures);
    const rows = UART_REPORTS.map(r => cat("core", "check", r));
    const savedResult = h.state.uartReports.result;
    delete h.state.uartReports.result;
    h.state.catalogRows = rows.slice(1);
    await assert.rejects(h.runCheck("core"), /write-enable mask unavailable/);
    assert.equal(h.state.modelMaskCalls.length, 0);

    h.state.uartReports.result = savedResult;
    h.state.catalogRows = rows;
    for (const bad of [
      Buffer.alloc(0),
      Buffer.concat([publicWriteMask.subarray(0, -1), Buffer.of(2)]),
    ]) {
      h.state.modelMaskOverride = bad;
      await assert.rejects(h.runCheck("core"), /expected 128 binary/);
    }
    const altered = Buffer.from(publicWriteMask);
    [altered[0], altered[16]] = [altered[16], altered[0]];
    h.state.modelMaskOverride = altered;
    await assert.rejects(h.runCheck("core"), /2\/128 write enables differ/);
    assert.equal(h.state.tsCalls.length, 0);

    // Synthetic mask cannot meet either stock count.
    h.useUartFixtures({ result: fixtures.result, commands: fixtures.commands });
    h.state.modelMaskOverride = h.state.uartReports.result.subarray(0, 128);
    for (const stock of UART_REPORTS.slice(0, 2)) {
      h.state.catalogRows = UART_REPORTS.map(report =>
        cat(
          "core",
          "check",
          report === stock || report.source === "interrupts"
            ? report
            : { ...report, counts: SYNTHETIC_WRITE_COUNTS },
        ),
      );
      await assert.rejects(h.runCheck("core"), { message: /^DSP report check failed$/ });
    }
    assert.equal(h.state.tsCalls.length, 2);

    // Corruption fails CLI without success.
    h.state.modelMaskOverride = publicWriteMask;
    h.useUartFixtures(cMaskUartFixtures);
    h.state.catalogRows = rows;
    for (const source of ["result", "commands"] as const) {
      const orig = h.state.uartReports[source];
      h.state.uartReports[source] = flipLastByte(orig);
      h.state.batchCalls = [];
      const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "core"]);
      assert.equal(code, 2);
      assert.ok(stderr.endsWith("error: DSP report check failed\n"));
      assert.equal(stdout, "");
      assert.equal(h.state.batchCalls.length, 1);
      h.state.uartReports[source] = orig;
    }
    assert.equal(h.state.fingerprintsCalls.length, 0);
  });

  it("interrupts and meters reject inventory, size, and corruption", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(...CORE_RECORD_REPORTS);
    const rows = [...h.state.catalogRows!];
    h.state.coreRecordReports = {
      interrupts: fixtures.interrupts,
      meters: fixtures.meters,
    };
    for (const row of rows) {
      const source = row.expected.source;
      const data = fixtures[source];
      h.state.catalogRows = rows.filter(r => r !== row);
      await assert.rejects(h.runCheck("core"), /Unexpected DSP report output/);
      h.state.catalogRows = rows;
      h.state.omit.add(source);
      await assert.rejects(h.runCheck("core"), /missing report/);
      h.state.omit.clear();
      for (const wrong of [data.subarray(0, -1), Buffer.concat([data, Buffer.of(0)])]) {
        h.state.coreRecordReports[source] = wrong;
        await assert.rejects(h.runCheck("core"), /Unexpected DSP report size/);
      }
      h.state.coreRecordReports[source] = data;
    }
    assert.equal(h.state.tsCalls.length, 0);
    for (const report of CORE_RECORD_REPORTS) {
      const source = report.source;
      const data = fixtures[source];
      h.state.coreRecordReports[source] = flipLastByte(data);
      const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "core"]);
      assert.equal(code, 2);
      assert.ok(stderr.endsWith("error: DSP report check failed\n"));
      assert.equal(stdout, "");
      h.state.coreRecordReports[source] = data;
    }
  });

  it("cinit reports pass decoded prefix and reject inventory, size, corruption, bad reference, and synthetic for stock", async t => {
    const h = createHarness(t);
    const rows = CINIT_CHECK_REPORTS.map(row => ({
      ...row,
      expected: CINIT_SYNTHETIC_REPORTS[row.expected.source],
    }));
    h.state.catalogRows = rows;
    for (const group of ["core", "io", "tx"] as const) {
      const expected = rows.filter(r => r.group === group).map(r => r.expected);
      const sources = expected.map(r => r.source);
      h.useCinitFixtures(...sources);
      h.state.readCalls = [];
      h.state.tsCalls = [];
      h.state.batchCalls = [];
      await h.runCheck(group);
      assert.deepEqual(
        h.state.readCalls,
        sources.map(s => [s, CINIT_FILE_SIZES[s]]),
      );
      if (expected.length > 0) {
        assert.equal(h.state.tsCalls.length, 1);
        assert.equal(h.state.batchCalls.length, 1);
      } else {
        assert.equal(h.state.tsCalls.length, 0);
      }
    }

    // Negative controls on each cinit report.
    const unusedOffset: Record<string, number> = {
      ramps: 395,
      "tx-processor": 0,
      "tx-eq": 4,
      "tx-input": 395,
    };
    for (const row of CINIT_CHECK_REPORTS) {
      const source = row.expected.source;
      const tables = h.useCinitFixtures(source);
      const raw = h.state.cinitReports[source];
      const [address, table] = CINIT_TABLES[source];
      const syntheticRow = { ...row, expected: CINIT_SYNTHETIC_REPORTS[source] };

      h.writeCatalog("");
      await assert.rejects(h.runCheck(row.group), /Unexpected DSP report output/);

      h.state.catalogRows = [syntheticRow];
      h.state.omit.add(source);
      await assert.rejects(h.runCheck(row.group), /missing report/);
      h.state.omit.clear();
      for (const malformed of [
        raw.subarray(0, -1),
        Buffer.concat([raw, Buffer.of(0)]),
        fixtures[source],
      ]) {
        h.state.cinitReports[source] = malformed;
        await assert.rejects(h.runCheck(row.group), /Unexpected DSP report size/);
      }
      h.state.cinitReports[source] = flipLastByte(raw);
      const { code, stdout, stderr } = await h.runCli([
        import.meta.filename,
        "--groups",
        row.group,
      ]);
      assert.equal(code, 2);
      assert.ok(stderr.endsWith("error: DSP report check failed\n"));
      assert.equal(stdout, "");
      h.state.cinitReports[source] = raw;

      for (const bad of [null, table.subarray(0, -1), Buffer.concat([table, Buffer.of(0)])]) {
        const ref = new Map(tables);
        if (bad === null) ref.delete(address);
        else ref.set(address, bad);
        h.state.decodedImage = syntheticCinitImage(ref);
        await assert.rejects(
          h.runCheck(row.group),
          new RegExp(`missing or malformed ${source} \\.cinit table`),
        );
      }
      const badTable = Buffer.from(table);
      badTable[unusedOffset[source]] ^= 1;
      const refBad = new Map(tables);
      refBad.set(address, badTable);
      h.state.decodedImage = syntheticCinitImage(refBad);
      await assert.rejects(h.runCheck(row.group), { message: /^DSP report check failed$/ });

      // Synthetic table cannot satisfy stock catalog counts.
      h.state.decodedImage = syntheticCinitImage(tables);
      h.state.catalogRows = [row];
      await assert.rejects(h.runCheck(row.group), { message: /^DSP report check failed$/ });
    }
  });

  it("tx-input requires exact curve bytes independently from decoded image", async t => {
    const h = createHarness(t);
    h.useStockCatalogRows(TX_INPUT_REPORT);
    const tables = h.useCinitFixtures("tx-input");
    h.state.useRealCoefficientTables = false;
    h.state.tablesOverride = tables;
    const [address, prefix] = CINIT_TABLES["tx-input"];
    for (const [imageTables, pattern] of [
      [new Map(), /^Missing CW cosine table$/],
      [new Map([[address, prefix.subarray(0, -1)]]), /^Missing CW cosine table$/],
      [new Map([[address, Buffer.concat([prefix, Buffer.of(0)])]]), /^Missing CW cosine table$/],
      [
        new Map([[address, Buffer.concat([packFloats(-0.0), prefix.subarray(4)])]]),
        /^TX input \.cinit table does not match the decoded curve$/,
      ],
      [
        new Map([[address, flipLastByte(prefix)]]),
        /^TX input \.cinit table does not match the decoded curve$/,
      ],
    ] as const) {
      h.state.decodedImage = syntheticCinitImage(imageTables);
      await assert.rejects(h.runCheck("tx"), { message: pattern });
    }
    assert.equal(h.state.tsCalls.length, 0);
  });

  it("rx-ssb rejects incomplete/changed catalog, bad files, bad tables, and matches aggregate digest", async t => {
    const h = createHarness(t);
    // Aggregate digest check.
    const rawParts: Buffer[] = [];
    const coefficients = Buffer.concat([...RX_SSB_TABLES.values()]);
    RX_SSB_STOCK_REPORTS.forEach((report, ordinal) => {
      const frame = fixtures[report.source];
      assert.equal(frame.length, report.size);
      assert.deepEqual(frame.subarray(0, 116), Buffer.concat([packU32s(ordinal), coefficients]));
      rawParts.push(frame.subarray(116));
    });
    const aggregate = Buffer.concat(rawParts);
    assert.equal(aggregate.length, 4_592_236);
    assert.equal(
      createHash("sha256").update(aggregate).digest("hex"),
      "73c9697f9e85117d9f562aee20bd298ef3e49e7564dd19bc653d090968eb3c50",
    );

    // Incomplete or changed catalog fails before headless.
    const tomlRows = RX_SSB_STOCK_REPORTS.map(
      r =>
        `[${r.source}]\ngroup = "rx"\nroute = "check"\nbytes = ${r.size}\n` +
        `counts = { syntheticWindows = 0, stockWindows = ${r.counts.stockWindows} }\n`,
    );
    const last = tomlRows.at(-1)!;
    for (const catalog of [
      [],
      tomlRows.slice(0, -1),
      [...tomlRows.slice(0, -2), last, tomlRows.at(-2)!],
      [...tomlRows, last.replace("08-13", "05-10")],
      [...tomlRows.slice(0, -1), last.replace("08-13", "05-10")],
      [...tomlRows.slice(0, -1), last.replace('"rx"', '"io"')],
      [...tomlRows.slice(0, -1), last.replace("441851", "441850")],
      [...tomlRows.slice(0, -1), last.replace("stockWindows = 5", "stockWindows = 4")],
      [
        ...tomlRows.slice(0, -1),
        last.replace(
          "syntheticWindows = 0, stockWindows = 5",
          "stockWindows = 5, syntheticWindows = 0",
        ),
      ],
    ]) {
      h.writeCatalog(catalog.join(""));
      await assert.rejects(h.runCheck("rx"), /Invalid RX SSB report catalog/);
    }
    assert.equal(h.state.headlessCalls.length, 0);

    // Partial, extra, or swapped ordinal files.
    h.useStockCatalogRows(...RX_SSB_STOCK_REPORTS);
    h.useRxSsbFixtures();
    const otherSlot = RX_SSB_STOCK_REPORTS[5].source;
    const late = RX_SSB_STOCK_REPORTS.at(-1)!.source;
    const data = h.state.rxSsbReports[late];
    const swapped = h.state.rxSsbReports[otherSlot];
    assert.deepEqual(data.subarray(4), swapped.subarray(4));
    h.state.omit.add(late);
    await assert.rejects(h.runCheck("rx"), /missing report/);
    h.state.omit.clear();
    h.state.extra["rx-ssb-quadrature"] = p => writeFileSync(p, "");
    await assert.rejects(h.runCheck("rx"), /Unexpected DSP report output/);
    h.state.extra = {};
    for (const [payload, msg] of [
      [data.subarray(0, -1), /Unexpected DSP report size/],
      [Buffer.concat([data, Buffer.of(0)]), /Unexpected DSP report size/],
      [swapped, /unexpected RX SSB frame ordinal/],
    ] as const) {
      h.state.rxSsbReports[late] = payload;
      await assert.rejects(h.runCheck("rx"), msg);
    }
    h.state.rxSsbReports[late] = data;

    // Every decoded extent and prefix table byte checked before dispatch.
    for (const [address, table] of RX_SSB_TABLES.entries()) {
      const oversized = RX_SSB_TABLES.has(address + table.length)
        ? /overlapping \.cinit destinations/
        : /missing or malformed rx-ssb-quadrature \.cinit table/;
      for (const [invalid, msg] of [
        [null, /missing or malformed rx-ssb-quadrature \.cinit table/],
        [table.subarray(0, -1), /missing or malformed rx-ssb-quadrature \.cinit table/],
        [Buffer.concat([table, Buffer.of(0)]), oversized],
      ] as const) {
        const tables = new Map(RX_SSB_TABLES);
        if (invalid === null) tables.delete(address);
        else tables.set(address, invalid);
        h.state.decodedImage = syntheticCinitImage(tables);
        await assert.rejects(h.runCheck("rx"), msg);
      }
    }
    h.state.decodedImage = syntheticCinitImage(RX_SSB_TABLES);
    for (const offset of [4, 20, 36, 84]) {
      const copy = Buffer.from(fixtures[late]);
      copy[offset] ^= 1;
      h.state.rxSsbReports[late] = copy;
      await assert.rejects(h.runCheck("rx"), /RX SSB coefficients do not match decoded tables/);
    }
    assert.equal(h.state.tsCalls.length, 0);
  });

  it("mixed rx batches reject stock counts, pass synthetic, and reject final-batch defects", async t => {
    const h = createHarness(t);
    const { expected, data } = h.useMixedRxFixtures();
    await assert.rejects(h.runCheck("rx"), { message: /^DSP report check failed$/ });
    assert.equal(h.state.fingerprintsCalls.length, 0);

    h.state.tsCalls = [];
    h.state.readCalls = [];
    h.state.batchCalls = [];
    h.state.tsCustom = (rows, reps) =>
      checkReports(h.syntheticRxSsbExpected(rows), reps, {
        checkBatch: async (batch, opts) => {
          h.state.batchCalls.push(batch);
          await checkBatch(batch, opts);
        },
      });
    await h.runCheck("rx");
    assert.deepEqual(
      h.state.readCalls,
      expected.map(r => [r.source, r.size]),
    );
    assert.equal(h.state.fingerprintsCalls.length, 1);

    // Final batch corruption or wrong count fails CLI with sanitized error.
    const lastSsb = RX_SSB_STOCK_REPORTS.at(-1)!.source;
    for (const defect of [lastSsb, null, ...RX_CONTROL_REPORTS.map(r => r.source)]) {
      h.state.rxSsbReports = Object.fromEntries(
        RX_SSB_STOCK_REPORTS.map(r => [r.source, fixtures[r.source]]),
      );
      h.state.rxControlReports = Object.fromEntries(
        RX_CONTROL_REPORTS.map(r => [r.source, fixtures[r.source]]),
      );
      if (defect !== null) {
        const corrupted = flipLastByte(data[defect]);
        if (defect === lastSsb) h.state.rxSsbReports[defect] = corrupted;
        else h.state.rxControlReports[defect] = corrupted;
      }
      h.state.tsCustom = (rows, reps) => {
        const replies = h.syntheticRxSsbExpected(rows);
        if (defect === null) {
          replies[replies.length - 1] = {
            ...replies[replies.length - 1],
            counts: { records: 103 },
          };
        }
        return checkReports(replies, reps);
      };
      const { code, stdout, stderr } = await h.runCli([import.meta.filename, "--groups", "rx"]);
      assert.equal(code, 2);
      assert.equal(
        stderr.trimEnd().split("\n").at(-1),
        "check-dsp-execution: error: DSP report check failed",
      );
      assert.ok(!stderr.includes(h.temp));
      assert.ok(!stderr.includes(defect ?? "rx-demod-setup"));
      assert.equal(stdout, "");
    }
  });

  it("full io batches dispatch only in io and read passband and int5 once", async t => {
    const h = createHarness(t);
    h.useFullIoFixtures();
    for (const group of ["core", "tx"] as const) {
      await h.runCheck(group);
      assert.equal(h.state.tsCalls.length, 0);
    }
    h.state.readCalls = [];
    h.state.batchCalls = [];
    await h.runCheck("io");
    const passbandNames = new Set(PASSBAND_AND_INT5_REPORTS.map(r => r.source));
    assert.deepEqual(
      h.state.readCalls.filter(([name]) => passbandNames.has(name)),
      PASSBAND_AND_INT5_REPORTS.map(r => [r.source, r.size]),
    );
    assert.deepEqual(
      h.state.batchCalls.map(b => b.frames.map(([n]) => n.toString("ascii"))),
      FULL_IO_BATCHES,
    );
  });

  it("full tx batches include table reports and withhold fingerprints on late failure", async t => {
    const h = createHarness(t);
    const stockRows = loadReportCatalog(REPORT_CATALOG).filter(r => r.group === "tx");
    const syntheticReports: Record<string, ExpectedReport> = {
      ...CINIT_SYNTHETIC_REPORTS,
      "tx-am": { ...TX_AM_REPORT, counts: { syntheticBlocks: 4, stockBlocks: 0 } },
      "tx-fm-subtone": TX_FM_SUBTONE_SYNTHETIC_REPORT,
      "tx-ssb": TX_SSB_SYNTHETIC_REPORT,
      baseband: BASEBAND_SYNTHETIC_REPORT,
    };
    const rows = stockRows.map(row => {
      let expected = row.expected;
      const source = expected.source;
      if (Object.hasOwn(syntheticReports, source)) {
        expected = syntheticReports[source];
      } else if (Object.hasOwn(fullTxFixtures, source)) {
        const fx = fullTxFixtures[source];
        const keys = Object.keys(fx.counts);
        if (keys.length === 2 && keys.join(",") === Object.keys(expected.counts).join(",")) {
          const [synKey, stockKey] = keys;
          if (
            synKey.startsWith("synthetic") &&
            stockKey === `stock${synKey.slice("synthetic".length)}` &&
            fx.counts[synKey] > 0 &&
            fx.counts[stockKey] === 0 &&
            expected.counts[synKey] === 0 &&
            expected.counts[stockKey] > 0
          ) {
            expected = { ...expected, size: fx.bytes, counts: fx.counts };
          }
        }
      }
      return { ...row, expected };
    });
    h.state.catalogRows = rows;
    h.state.gain = fixtures["gain-math"];
    h.state.epwmReports = Object.fromEntries(
      POSITIONAL_EPWM_REPORTS.map(r => [r.source, fixtures[r.source]]),
    );
    h.state.compression = fixtures["tx-compression"];
    h.state.nco = fixtures["nco-math"];
    h.state.txFm = fixtures["tx-fm"];
    h.state.txSsb = fixtures["tx-ssb"];
    h.state.txFmSubtone = fixtures["tx-fm-subtone"];
    h.state.dvsReports = Object.fromEntries(DVS_REPORTS.map(r => [r.source, fixtures[r.source]]));
    h.state.audioOut = fixtures["audio-out"];
    const tables = new Map<number, Buffer>([
      ...TX_SSB_UNIT_DELAYS,
      ...TX_FM_SUBTONE_TABLES,
      ...BASEBAND_TABLES,
      ...h.useCinitFixtures("tx-processor", "tx-eq", "tx-input"),
    ]);
    const cinitImage = syntheticCinitImage(tables);
    const image = Buffer.concat([cinitImage, TX_FM_SUBTONE_IMAGE.subarray(cinitImage.length)]);
    h.state.decodedImage = image;
    h.state.useRealCoefficientTables = false;
    h.state.tablesOverride = tables;

    await h.runCheck("io");
    assert.equal(h.state.txFmSubtoneCalls.length, 0);
    assert.equal(h.state.tsCalls.length, 0);

    const basebandPrefix = PREFIX_REPORT_SPECS.baseband[1].reduce((s, [, , n]) => s + n, 0);
    for (const row of rows) {
      const source = row.expected.source;
      if (Object.hasOwn(fullTxFixtures, source)) {
        const buf = Buffer.from(fullTxFixtures[source].data, "base64");
        h.state.extra[source] = p => writeFileSync(p, buf, { flag: "wx" });
      }
    }
    h.state.extra.baseband = p =>
      writeFileSync(p, fixtures.baseband.subarray(basebandPrefix), { flag: "wx" });

    h.state.batchCalls = [];
    h.state.fingerprintsCalls = [];
    await h.runCheck("tx");
    const secondBatch = ["tx-fm-subtone", ...TX_DVS_BATCH];
    const finalBatch = [...TX_AUDIO_BATCH, ...rows.slice(-7).map(r => r.expected.source)];
    assert.deepEqual(
      h.state.batchCalls.map(b => b.frames.map(([n]) => n.toString("ascii"))),
      [rows.slice(0, 11).map(r => r.expected.source), secondBatch, ["voice"], finalBatch],
    );
    assert.equal(h.state.fingerprintsCalls.length, 1);

    // Late count mismatch still withholds fingerprints.
    const stockBySource = new Map(stockRows.map(r => [r.expected.source, r.expected]));
    for (const [mismatched, failedBatch, failedNames] of [
      [TX_FM_SUBTONE_REPORT, 2, secondBatch],
      [
        {
          ...syntheticReports["tx-processor"],
          counts: { syntheticRecords: 185, stockRecords: 0 },
        },
        2,
        secondBatch,
      ],
      [
        { ...syntheticReports["tx-eq"], counts: { syntheticRecords: 31, stockRecords: 0 } },
        2,
        secondBatch,
      ],
      [{ ...stockBySource.get("tx-voice")!, counts: { records: 65 } }, 2, secondBatch],
      [{ ...VOICE_REPORT, counts: { records: 3587 } }, 3, ["voice"]],
      [{ ...AUDIO_OUT_REPORT, counts: { records: 431 } }, 4, finalBatch],
      [TX_INPUT_REPORT, 4, finalBatch],
    ] as const) {
      h.state.catalogRows = rows.map(row =>
        row.expected.source === mismatched.source ? { ...row, expected: mismatched } : row,
      );
      h.state.batchCalls = [];
      h.state.fingerprintsCalls = [];
      await assert.rejects(h.runCheck("tx"), { message: /^DSP report check failed$/ });
      assert.equal(h.state.batchCalls.length, failedBatch);
      assert.deepEqual(
        h.state.batchCalls.at(-1)!.frames.map(([n]) => n.toString("ascii")),
        failedNames,
      );
      assert.equal(h.state.fingerprintsCalls.length, 0);
    }
  });

  it("tx-ssb and tx-fm-subtone reject invalid external tables before dispatch", async t => {
    const h = createHarness(t);
    h.state.catalogRows = [cat("tx", "check", TX_SSB_SYNTHETIC_REPORT)];
    h.state.txSsb = fixtures["tx-ssb"];
    for (const [address, data] of TX_SSB_UNIT_DELAYS.entries()) {
      for (const defect of ["truncated", "missing", "same-length"] as const) {
        const tables = new Map(TX_SSB_UNIT_DELAYS);
        if (defect === "truncated") tables.set(address, data.subarray(0, -4));
        else if (defect === "missing") tables.delete(address);
        else tables.set(address, flipLastByte(data));
        h.state.tablesOverride = tables;
        await assert.rejects(h.runCheck("tx"), /TX SSB coefficients/);
      }
    }
    h.state.txSsb = null;

    h.useStockCatalogRows(TX_FM_SUBTONE_REPORT);
    h.state.txFmSubtone = fixtures["tx-fm-subtone"];
    h.state.decodedImage = TX_FM_SUBTONE_IMAGE;
    for (const [address, payload] of TX_FM_SUBTONE_TABLES.entries()) {
      for (const [replacement, msg] of [
        [null, /coefficients/],
        [payload.subarray(0, -4), /coefficients/],
        [flipLastByte(payload), /do not match the decoded image/],
      ] as const) {
        const tables = new Map(TX_FM_SUBTONE_TABLES);
        if (replacement === null) tables.delete(address);
        else tables.set(address, replacement);
        h.state.tablesOverride = tables;
        await assert.rejects(h.runCheck("tx"), msg);
      }
    }
    h.state.tablesOverride = TX_FM_SUBTONE_TABLES;
    for (const [decoded, msg] of [
      [TX_FM_SUBTONE_IMAGE.subarray(0, -200), /short TX FM subtone table/],
      [TX_FM_SUBTONE_IMAGE.subarray(0, -1), /short TX FM subtone table/],
      [flipLastByte(TX_FM_SUBTONE_IMAGE), /do not match the decoded image/],
    ] as const) {
      h.state.decodedImage = decoded;
      await assert.rejects(h.runCheck("tx"), msg);
    }
    assert.equal(h.state.tsCalls.length, 0);
  });

  it("batch2 rom prefix and tangent tables validate before dispatch", async t => {
    const h = createHarness(t);
    const fftRow = BATCH2_CATALOG_REPORTS.find(r => r.expected.source === "fft")!;
    h.useStockCatalogRows(fftRow.expected);
    const fftPrefix = fixtures.fft.subarray(0, 6144);
    const fftRaw = fixtures.fft.subarray(6144);
    h.state.extra.fft = p => writeFileSync(p, fftRaw);
    h.state.decodedImage = Buffer.alloc(0x1d090);
    await assert.rejects(h.runCheck("core"), /missing or malformed fft ROM table/);
    assert.equal(h.state.tsCalls.length, 0);

    const image = Buffer.alloc(0x20000);
    fftPrefix.subarray(0, 2048).copy(image, 0x1e090);
    fftPrefix.subarray(2048, 6144).copy(image, 0x1d090);
    h.state.decodedImage = image;
    await h.runCheck("core");
    assert.equal(h.state.tsCalls.length, 1);

    for (const source of ["rts-tangent", "apf-linked"] as const) {
      const fixture = fixtures[source];
      h.useRxSsbFixtures();
      h.state.catalogRows = [
        ...RX_SSB_STOCK_REPORTS.map(r => cat("rx", "check", r)),
        cat("rx", "check", exp(source, fixture.length, {})),
      ];
      h.state.extra = { [source]: p => writeFileSync(p, fixture) };
      const tables = new Map(RX_SSB_TABLES);
      let cursor = 0;
      for (const [address, size] of TANGENT_CINIT_TABLES) {
        tables.set(address, fixture.subarray(cursor, cursor + size));
        cursor += size;
      }
      const bad0 = Buffer.from(fixture.subarray(0, 4));
      bad0[0] ^= 1;
      tables.set(0x11833400, bad0);
      h.state.useRealCoefficientTables = false;
      h.state.tablesOverride = tables;
      h.state.tsCalls = [];
      await assert.rejects(
        h.runCheck("rx"),
        new RegExp(`${source} inputs do not match decoded tables`),
      );
      assert.equal(h.state.tsCalls.length, 0);
    }
  });

  it("future report is discovered in its group and checked by name", async t => {
    const h = createHarness(t);
    h.writeCatalog(GAIN_MATH_ROW + FUTURE_ROW);
    h.state.gain = fixtures["gain-math"];
    await h.runCheck("tx");
    assert.equal(h.state.tsCalls.length, 1);
    h.state.tsCalls = [];

    h.state.extra[FUTURE] = p => writeFileSync(p, Buffer.of(3));
    const code = join(h.temp, "code");
    mkdirSync(code);
    copyFileSync(join(ROOT, "tools/dsp/checker-batch.ts"), join(code, "checker-batch.ts"));
    copyFileSync(join(ROOT, "tests/dsp/scaling-checkers.ts"), join(code, "scaling-checkers.ts"));
    writeFileSync(
      join(code, "main.ts"),
      'import { serveChecker } from "./checker-batch.ts";\n' +
        'import { registrations } from "./scaling-checkers.ts";\n' +
        "serveChecker(import.meta.dirname, registrations);\n",
      "utf8",
    );
    h.state.codeDirOverride = code;
    await h.runCheck("io");
    assert.deepEqual(h.state.tsCalls[0], [
      [exp(FUTURE, 1, { trial: 4 })],
      { [FUTURE]: Buffer.of(3) },
    ]);
    h.writeCatalog(GAIN_MATH_ROW + FUTURE_ROW.replace("trial = 4", "trial = 5"));
    await assert.rejects(h.runCheck("io"), { message: /^DSP report check failed$/ });
  });

  it("catalog rejects bad names, shards, collisions, routes, sizes, and counts", async t => {
    const h = createHarness(t);
    const ramps =
      '[ramps]\ngroup = "core"\nroute = "check"\nbytes = 40956\ncounts = { syntheticBlocks = 0, stockBlocks = 312 }\n';
    for (const bad of [
      ramps.replace('"core"', '"tx"'),
      ramps.replace('"check"', '"shadow"'),
      ramps.replace("40956", "396"),
      FUTURE_ROW.replace(FUTURE, '"../escaped"'),
      FUTURE_ROW.replace(FUTURE, '"/escaped"'),
      FUTURE_ROW.replace(FUTURE, "fir-steps"),
      FUTURE_ROW.replace(FUTURE, "baseband")
        .replace('"io"', '"core"')
        .replace("bytes = 1", "bytes = 15304"),
      FUTURE_ROW.replace(FUTURE, "baseband")
        .replace('"io"', '"tx"')
        .replace("bytes = 1", "bytes = 80"),
      FUTURE_ROW.replace(FUTURE, "commands")
        .replace('"io"', '"core"')
        .replace("bytes = 1", "bytes = 128"),
      FUTURE_ROW.replace('"io"', '"not-a-group"'),
      FUTURE_ROW.replace('"check"', '"shadow"'),
      FUTURE_ROW.replace('"check"', '"ignored"'),
      FUTURE_ROW.replace("bytes = 1", "bytes = true"),
      FUTURE_ROW.replace("bytes = 1", "bytes = 4194305"),
      FUTURE_ROW.replace("trial = 4", "trial = -1"),
      FUTURE_ROW.replace("trial = 4", "trial = false"),
      FUTURE_ROW + FUTURE_ROW,
      `${FUTURE_ROW}path = "different"\n`,
      SHADOW_ROW,
    ]) {
      h.writeCatalog(bad);
      await assert.rejects(h.runCheck("tx"), { message: /^Invalid DSP report catalog$/ });
    }
    assert.equal(h.state.headlessCalls.length, 0);
  });

  it("missing stock catalog report fails its group", async t => {
    const h = createHarness(t);
    const stockBytes = readFileSync(REPORT_CATALOG, "utf8");
    h.writeCatalog(stockBytes);
    const reports = loadReportCatalog(REPORT_CATALOG);
    for (const group of PROBE_GROUPS) {
      const sources = reports
        .filter(r => r.group === group && r.route === "check")
        .map(r => r.expected.source);
      for (const missing of [...sources].sort()) {
        h.state.omit = new Set([missing]);
        h.state.gain = Buffer.alloc(0);
        h.state.compression = Buffer.alloc(0);
        h.state.nco = Buffer.alloc(0);
        h.state.ioReports = Object.fromEntries(
          POSITIONAL_IO_REPORTS.map(r => [r.source, Buffer.alloc(0)]),
        );
        const skipped = new Set([
          missing,
          "gain-math",
          "tx-compression",
          "nco-math",
          ...Object.keys(h.state.ioReports),
        ]);
        h.state.extra = {};
        for (const s of sources) {
          if (!skipped.has(s)) h.state.extra[s] = p => writeFileSync(p, "");
        }
        await assert.rejects(h.runCheck(group), /missing report/);
      }
    }
    assert.equal(h.state.tsCalls.length, 0);
  });

  it("report inventory and size fail before dispatch", async t => {
    const h = createHarness(t);
    h.writeCatalog(GAIN_MATH_ROW + FUTURE_ROW);
    h.state.gain = fixtures["gain-math"];
    const target = join(h.temp, "outside-report");
    writeFileSync(target, Buffer.of(3));
    for (const [group, produceFn, msg] of [
      ["io", null, /missing report/],
      ["tx", (p: string) => writeFileSync(p, Buffer.of(3)), /Unexpected DSP report output/],
      ["io", (p: string) => symlinkSync(target, p), /Invalid DSP report file/],
      ["io", (p: string) => linkSync(target, p), /Invalid DSP report file/],
      ["io", (p: string) => mkdirSync(p), /Invalid DSP report file/],
      ["io", (p: string) => writeFileSync(p, Buffer.alloc(0)), /Unexpected DSP report size/],
      ["io", (p: string) => writeFileSync(p, Buffer.of(3, 4)), /Unexpected DSP report size/],
    ] as const) {
      h.state.extra = produceFn ? { [FUTURE]: produceFn } : {};
      await assert.rejects(h.runCheck(group), msg);
    }
    assert.equal(h.state.tsCalls.length, 0);
  });

  it("cli hides headless failure argv", async t => {
    const h = createHarness(t);
    h.state.headlessError = new DspProbeSubprocessError(`headless ${h.temp}`);
    const { code, stderr } = await h.runCli([
      import.meta.filename,
      "--groups",
      "tx",
      "--check-ts-shadow",
    ]);
    assert.equal(code, 2);
    assert.match(stderr, /DSP probe file access or subprocess failed/);
    assert.ok(!stderr.includes(h.temp));
  });
});
