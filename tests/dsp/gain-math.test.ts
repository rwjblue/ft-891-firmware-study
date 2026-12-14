import { validateCheckerGroups } from "../../tools/dsp/checker-groups.ts";
import { fmTrials } from "../../tools/dsp/fm-phase.ts";
import { frameWindows } from "../../tools/dsp/rx-frame.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  checkGainMath, gainTrial, gainTrials, root, rootEvents, scale, split, value,
} from "../../tools/dsp/gain-math.ts";
import { istpTrials } from "../../tools/dsp/istp-vectors.ts";
import { syntheticNbSamplesReport } from "../../tools/dsp/nb-samples.ts";
import { ncoTrials } from "../../tools/dsp/nco-math.ts";
import { roundingTrials } from "../../tools/dsp/rts-rounding.ts";
import { syntheticTxAmReport } from "../../tools/dsp/tx-am.ts";
import { compressionTrials } from "../../tools/dsp/tx-compression.ts";
import { txCwTrials } from "../../tools/dsp/tx-cw.ts";

// DSP 02-05 model assumptions: only these inputs differ from nearest by one ULP.
const corrections = new Map([
  [0x3fd183ef, 1], [0x40671c00, -1], [0x3f1db6dc, -1], [0x3b3b3ee7, -1],
]);

// Exact positive normal binary32 value in units of 2^-149.
function units(word: number): bigint {
  assert.ok(word >= 0x00800000 && word < 0x7f800000, `not positive normal: ${word.toString(16)}`);
  return BigInt(0x800000 | (word & 0x7fffff)) << BigInt((word >>> 23) - 1);
}

test("gain root corrections stay local to their binary32 inputs", () => {
  const vectors: unknown = JSON.parse(readFileSync(new URL("./gain-math.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(vectors) && vectors.length > 0, "expected gain root vectors");
  const seen = new Set<number>();
  for (const pair of vectors) {
    assert.ok(Array.isArray(pair) && pair.length === 2, "expected [input, result]");
    for (const word of pair) assert.match(word, /^0x[0-9a-f]{8}$/);
    const [input, expected] = pair.map(Number);
    assert.ok(!seen.has(input), `duplicate input ${pair[0]}`);
    seen.add(input);

    // Undo the correction, then bracket sqrt(x) between adjacent midpoints.
    // Compare 4x with the squared sums in units of 2^-298, without taking a root.
    const nearest = expected - (corrections.get(input) ?? 0);
    const y = units(nearest);
    const lower = units(nearest - 1) + y;
    const upper = y + units(nearest + 1);
    const fourX = 4n * units(input) * (1n << 149n);
    assert.ok(lower ** 2n < fourX && fourX < upper ** 2n, `wrong root for ${pair[0]}: ${pair[1]}`);
  }
  for (const center of corrections.keys()) {
    for (const input of [center - 1, center, center + 1]) {
      assert.ok(seen.has(input), `missing input 0x${input.toString(16)}`);
    }
  }
});

test("split normalizes each signed trial magnitude and scale inverts it exactly", () => {
  // Input, binary32 fraction in [0.5, 1), power of two.
  for (const [input, fraction, power] of [
    [0x00800000, 0x3f000000, -125], [0x00800001, 0x3f000001, -125],
    [0x3dcccccd, 0x3f4ccccd, -3], [0x3e800000, 0x3f000000, -1],
    [0x3f000000, 0x3f000000, 0], [0x3f7fffff, 0x3f7fffff, 0],
    [0x3f800000, 0x3f000000, 1], [0x3f800001, 0x3f000001, 1],
    [0x3fd183ef, 0x3f5183ef, 1], [0x40000000, 0x3f000000, 2],
    [0x40400000, 0x3f400000, 2], [0x40671c00, 0x3f671c00, 2],
    [0x40800000, 0x3f000000, 3], [0x41100000, 0x3f100000, 4],
    [0x41800000, 0x3f000000, 5], [0x42c80000, 0x3f480000, 7],
    [0x7effffff, 0x3f7fffff, 127], [0x7f000000, 0x3f000000, 128],
    [0x7f7fffff, 0x3f7fffff, 128],
  ]) {
    for (const sign of [0, 0x80000000]) {
      assert.deepEqual(split(input + sign), [fraction + sign, power]);
      assert.deepEqual(scale(fraction + sign, power), [input + sign, null]);
    }
  }
});

test("gain helpers preserve exponent-zero inputs except that root returns positive zero", () => {
  assert.equal(value(0x80000000), -0);
  for (const word of [0, 1, 0x007fffff, 0x80000000, 0x80000001, 0x807fffff]) {
    assert.deepEqual(split(word), [word, 0]);
    assert.deepEqual(scale(word, 128), [word, null]);
    assert.deepEqual(root(word), [0, null]);
  }
  for (const word of [0x7f800000, 0xff800000, 0x7fc00000, 0xffc00000]) {
    for (const operation of ["split", "scale", "root"] as const) {
      assert.throws(() => gainTrial(0, word, operation), /nonfinite/);
    }
  }
});

test("scale distinguishes signed underflow from saturation with errno 2", () => {
  assert.deepEqual(scale(0xbf800000, -126), [0x80800000, null]);
  assert.deepEqual(scale(0xbf800000, -127), [0x80000000, null]);
  assert.deepEqual(scale(0x80800000, -23), [0x80000000, null]);
  assert.deepEqual(scale(0x80800000, -24), [0, null]);
  assert.deepEqual(scale(0x3fffffff, 127), [0x7f7fffff, null]);
  assert.deepEqual(scale(0x3f800000, 128), [0x7f7fffff, 2]);
  assert.deepEqual(scale(0xbf800000, 128), [0xff7fffff, 2]);
  const record = gainTrial(0, 0xbf800000, "scale", 128);
  assert.equal(record.subarray(0, 9).toString("hex"), "dccf82910402000000");
});

test("root handles both exponent parities and stores errno 1 for negative normals", () => {
  for (const [input, expected] of [
    [0x3e800000, 0x3f000000], [0x40000000, 0x3fb504f3],
    [0x41100000, 0x40400000], [0x42c80000, 0x41200000],
  ]) {
    assert.deepEqual(root(input), [expected, null]);
    assert.deepEqual(root(input + 0x80000000), [0, 1]);
  }
  // After the three saves: split(4), exponent store/load, then scale(1.955566..., -2).
  const record = gainTrial(0, 0x40800000, "root");
  assert.equal(record.subarray(31, 82).toString("hex"),
    "00008040045d8311" + "045d83910403000000" + "0000003f" + "045d83110403000000" +
    "045d83910402000000" + "fd4ffa3ffefffffffd4ffa3e");
  // For 0.125 the exponent is -2. Floor division, not truncation, gives a shift of +1.
  const small = gainTrial(0, 0x3e000000, "root");
  assert.equal(small.subarray(61, 82).toString("hex"), "045d839104fcffffff65ffb03f0100000065ff3040");
  const negative = gainTrial(0, 0xc0800000, "root");
  assert.equal(negative.subarray(31, 40).toString("hex"), "dccf82910401000000");
});

test("root agrees with the independently bracketed correction vectors", () => {
  const vectors = JSON.parse(readFileSync(new URL("./gain-math.json", import.meta.url), "utf8"));
  assert.ok(vectors.length > 0);
  for (const [input, expected] of vectors) {
    assert.deepEqual(root(Number(input)), [Number(expected), null], input);
  }
});

test("root events use the caller's stack, write callback and saved register pair", () => {
  const events: Buffer[] = [];
  const stores: number[][] = [];
  const result = rootEvents(events, (...args) => { stores.push(args); }, 0x3f800000, 0x1000,
    [0x12345678, 0xabcdef01, 0x80000001, 0xffffffff]);
  assert.equal(result, 0x3f800000);
  assert.deepEqual(stores, [
    [0x1000, 0xabcdef01], [0xff8, 0x80000001, 0xffffffff], [0xff0, 0x12345678],
    [0xfe4, 1], [0xfe4, 0],
  ]);
  assert.equal(Buffer.concat(events).subarray(-31).toString("hex"),
    "f00f00000478563412" + "f80f00000801000080ffffffff" + "001000000401efcdab");
});

test("checkGainMath rejects changes to accesses, arguments, results, guards and length", () => {
  const records = [...gainTrials()];
  assert.equal(records.length, 1232);
  const data = Buffer.concat(records);
  // Synthetic gain_trials() from the Python model at 5c68a86e, not probe output.
  assert.equal(data.length, 83456);
  assert.equal(createHash("sha256").update(data).digest("hex"),
    "3be8f49a42c68872baeb594ef8e858d6741cc23725b3243151ccd7f81fbc1677");
  checkGainMath(data);
  assert.throws(() => checkGainMath(data.subarray(0, -1)), /gain math trial 1231$/);
  assert.throws(() => checkGainMath(Buffer.concat([data, Buffer.of(0)])), /extra DSP gain math data/);

  const args = data.indexOf(Buffer.from("00008040045d8311", "hex"));
  assert.equal(args, 29050);
  for (const [trial, start, offsets] of [
    [0, 0, [0, 4, 5]],
    [433, args, [0, 4, 17, 39, 43, 47]],
    [1231, data.length, [-60, -56, -1]],
  ] as const) {
    for (const offset of offsets) {
      const bad = Uint8Array.from(data);
      bad[start + offset] ^= 1;
      assert.throws(() => checkGainMath(bad), { message: `unexpected DSP gain math trial ${trial}` });
    }
  }
});

const checkerDir = new URL("../../tools/dsp/", import.meta.url);
const checkerArgs = [
  "--experimental-strip-types", "--permission", "--allow-fs-read=.", "--disable-sigusr1", "main.ts",
];
const rejected = { status: 1, stdout: "", stderr: "" };

function runChecker(input: Buffer, { cwd = checkerDir, args = checkerArgs, keepOpen = false, env = {} } = {}) {
  return new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(process.execPath, args, {
      cwd, env, timeout: 5000, maxBuffer: 2048,
    }, (error, stdout, stderr) => {
      if (error && error.code !== 1) reject(error);
      else resolve({ status: error ? 1 : 0, stdout, stderr });
    });
    assert.ok(child.stdin);
    // A bad early slot can close the pipe before a large batch finishes
    // writing. Still require the checker's actual exit status and output.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE" && error.code !== "ECONNRESET") reject(error);
    });
    if (keepOpen) child.stdin.write(input);
    else child.stdin.end(input);
  });
}

function lengthWord(length: number): Buffer {
  const word = Buffer.alloc(4);
  word.writeUInt32LE(length);
  return word;
}

function frame(data: Buffer): Buffer {
  return Buffer.concat([lengthWord(data.length), data]);
}

const gain = { source: "gain-math", bytes: 83456, data: Buffer.concat([...gainTrials()]) };
const istp = { source: "istp-vectors", bytes: 2496, data: Buffer.concat([...istpTrials()].map(trial => trial.data)) };
const nco = { source: "nco-math", bytes: 30708, data: Buffer.concat([...ncoTrials()]) };
const rounding = { source: "rts-rounding", bytes: 57720, data: Buffer.concat([...roundingTrials()]) };
const cw = { source: "tx-cw", bytes: 138276, data: Buffer.concat([...txCwTrials()]) };
const compression = { source: "tx-compression", bytes: 66628, data: Buffer.concat([...compressionTrials()]) };
const am = { source: "tx-am", bytes: 61824, data: syntheticTxAmReport() };
const nb = { source: "nb-samples", bytes: 409819, data: syntheticNbSamplesReport() };
// Pin the wire order independently of the checker registry.
const reports = [gain, istp, nco, rounding, cw, compression, am, nb];
type Report = (typeof reports)[number];
const selections = Array.from({ length: 2 ** reports.length - 1 }, (_, i) =>
  reports.filter((_, slot) => (i + 1) & (1 << slot)));
const skip = lengthWord(0);

function batch(selected: Report[], corrupt?: Report): Buffer {
  return Buffer.concat(reports.map(report => {
    if (!selected.includes(report)) return skip;
    const slot = frame(report.data);
    if (report === corrupt) slot[slot.length - 1] ^= 1;
    return slot;
  }));
}

test("the restricted DSP checker returns one ordered response for every nonempty selection", async () => {
  const registry = reports.map(report => report.source);
  for (const { data, bytes } of reports) assert.equal(data.length, bytes);
  const counts: Record<string, Record<string, number>> = {
    "tx-am": { syntheticBlocks: 4, stockBlocks: 0 },
    "nb-samples": { syntheticRecords: 37, stockRecords: 0 },
  };
  for (const selected of selections) {
    const checked = selected.map(({ source, bytes }) => ({ source, bytes, counts: counts[source] ?? {} }));
    assert.deepEqual(await runChecker(batch(selected)), {
      status: 0,
      stdout: JSON.stringify({ version: 1, registry, checked }) + "\n",
      stderr: "",
    });
  }
});

test("the DSP checker rejects each corrupt report without a partial response", async () => {
  for (const selected of selections) {
    for (const corrupt of selected) {
      assert.deepEqual(await runChecker(batch(selected, corrupt)), rejected,
        `corrupt ${corrupt.source} in ${selected.map(report => report.source).join(", ")}`);
    }
  }
});

test("the DSP checker rejects malformed frames without output", async () => {
  const frames = reports.map(report => frame(report.data));
  for (const [index, { source, data }] of reports.entries()) {
    const prefix = frames.slice(0, index);
    const remainingSkips = frames.slice(index + 1).map(() => skip);
    for (const [name, ...tail] of [
      ["missing header"],
      ["short header", frames[index].subarray(0, 3)],
      ["short skip header", skip.subarray(0, 3)],
      ["short frame", frames[index].subarray(0, -1)],
      ["complete frame with a short report", frame(data.subarray(0, -1)), ...remainingSkips],
    ] as const) {
      assert.deepEqual(await runChecker(Buffer.concat([...prefix, ...tail])), rejected, `${source}: ${name}`);
    }
  }
  for (const [name, input] of [
    ["no selection", batch([])],
    ["trailing byte", Buffer.concat([...frames, Buffer.of(0)])],
    ["extra frame", Buffer.concat([...frames, skip])],
  ] as const) {
    assert.deepEqual(await runChecker(input), rejected, name);
  }
});

test("the DSP checker rejects oversized lengths and unexpected launches before EOF", async () => {
  // Keep stdin open so a checker waiting for the declared payload would time out.
  let remaining = 1024 * 1024;
  const prefix: Buffer[] = [];
  for (const { source, data } of reports) {
    const oversized = Buffer.concat([...prefix, lengthWord(remaining + 1)]);
    assert.deepEqual(await runChecker(oversized, { keepOpen: true }), rejected, source);
    prefix.push(frame(data));
    remaining -= data.length;
  }
  assert.deepEqual(await runChecker(Buffer.alloc(0), {
    cwd: new URL("../", checkerDir), args: [...checkerArgs.slice(0, -1), "dsp/main.ts"], keepOpen: true,
  }), rejected);
  for (const args of [
    ["main.ts"],
    ["--allow-fs-read=..", ...checkerArgs],
    [...checkerArgs, "unexpected"],
  ]) {
    assert.deepEqual(await runChecker(Buffer.alloc(0), { args, keepOpen: true }), rejected, args.join(" "));
  }
});

const groupedArgs = [...checkerArgs.slice(0, -1), "grouped-main.ts"];
function runGroupedChecker(input: Buffer, options?: Parameters<typeof runChecker>[1]) {
  return runChecker(input, { args: groupedArgs, ...options });
}

function groupedBatch(group: string, ...slots: Buffer[]): Buffer {
  return Buffer.concat([frame(Buffer.from(group)), ...slots]);
}

const rxFrames = {
  source: "rx-frames", bytes: 69304,
  data: Buffer.concat([0, 0x5a5a5a5a].flatMap(seed => {
    const windows = [...frameWindows(seed)].map(([, data]) => data);
    return [...windows, ...windows]; // Both slot 0x52 values produce the same frame windows.
  })),
};
const rxFm = { source: "rx-fm-phase", bytes: 28468, data: Buffer.concat([...fmTrials()]) };
const rxReports = [rxFrames, rxFm];
const rxSelections = [[rxFrames], [rxFm], rxReports];

function rxBatch(selected: (typeof rxReports)[number][], corrupt?: (typeof rxReports)[number]): Buffer {
  return groupedBatch("rx", ...rxReports.map(report => {
    if (!selected.includes(report)) return skip;
    const slot = frame(report.data);
    if (report === corrupt) slot[slot.length - 1] ^= 1;
    return slot;
  }));
}

test("the grouped DSP checker routes core and all nonempty RX selections in wire order", async () => {
  const { source, bytes } = reports[0];
  assert.deepEqual(await runGroupedChecker(groupedBatch("core", batch([reports[0]]))), {
    status: 0,
    stdout: JSON.stringify({ version: 2, group: "core", registry: reports.map(r => r.source),
      checked: [{ source, bytes, counts: {} }] }) + "\n",
    stderr: "",
  });

  const registry = rxReports.map(report => report.source);
  for (const { data, bytes } of rxReports) assert.equal(data.length, bytes);
  for (const selected of rxSelections) {
    const checked = selected.map(({ source, bytes }) => ({ source, bytes, counts: {} }));
    assert.deepEqual(await runGroupedChecker(rxBatch(selected)), {
      status: 0,
      stdout: JSON.stringify({ version: 2, group: "rx", registry, checked }) + "\n",
      stderr: "",
    });
  }
});

test("the grouped DSP checker rejects each corrupt RX report without a partial response or waiting for EOF", async () => {
  for (const selected of rxSelections) {
    for (const corrupt of selected) {
      assert.deepEqual(await runGroupedChecker(rxBatch(selected, corrupt), { keepOpen: true }), rejected,
        `corrupt ${corrupt.source} in ${selected.map(report => report.source).join(", ")}`);
    }
  }
});

test("the grouped DSP checker rejects malformed, unrecognized and misplaced group selectors", async () => {
  for (const input of [skip.subarray(0, 3), groupedBatch("rx").subarray(0, -1)]) {
    assert.deepEqual(await runGroupedChecker(input), rejected);
  }
  // None of these headers or selectors requires any subsequent slot data to reject.
  for (const input of [skip, lengthWord(33), lengthWord(0xffffffff),
    groupedBatch("unknown"), groupedBatch("constructor"), groupedBatch("../rx"),
    groupedBatch("rx\0"), frame(Buffer.of(0xf2, 0x78)), batch([reports[0]]),
  ]) {
    assert.deepEqual(await runGroupedChecker(input, { keepOpen: true }), rejected, input.subarray(0, 16).toString("hex"));
  }
  assert.deepEqual(await runChecker(groupedBatch("rx"), { keepOpen: true }), rejected);
});

test("the grouped DSP checker rejects malformed RX slots and trailing bytes without output", async () => {
  const frames = rxReports.map(report => frame(report.data));
  for (const [index, { source, data }] of rxReports.entries()) {
    const prefix = frames.slice(0, index);
    const remainingSkips = frames.slice(index + 1).map(() => skip);
    for (const [name, ...tail] of [
      ["missing header"],
      ["short header", frames[index].subarray(0, 3)],
      ["short skip header", skip.subarray(0, 3)],
      ["short frame", frames[index].subarray(0, -1)],
      ["complete frame with a short report", frame(data.subarray(0, -1)), ...remainingSkips],
    ] as const) {
      assert.deepEqual(await runGroupedChecker(groupedBatch("rx", ...prefix, ...tail)), rejected, `${source}: ${name}`);
    }
  }
  assert.deepEqual(await runGroupedChecker(rxBatch([]), { keepOpen: true }), rejected);
  for (const tail of [Buffer.of(0), skip, groupedBatch("core")]) {
    assert.deepEqual(await runGroupedChecker(groupedBatch("rx", ...frames, tail), { keepOpen: true }), rejected);
  }
});

test("the grouped DSP checker rejects per-slot oversize and unexpected launches before EOF", async () => {
  let remaining = 1024 * 1024;
  const prefix: Buffer[] = [];
  for (const { source, data } of rxReports) {
    const oversized = groupedBatch("rx", ...prefix, lengthWord(remaining + 1));
    assert.deepEqual(await runGroupedChecker(oversized, { keepOpen: true }), rejected, source);
    prefix.push(frame(data));
    remaining -= data.length;
  }
  assert.deepEqual(await runGroupedChecker(Buffer.alloc(0), {
    cwd: new URL("../", checkerDir), args: [...groupedArgs.slice(0, -1), "dsp/grouped-main.ts"], keepOpen: true,
  }), rejected);
  assert.deepEqual(await runGroupedChecker(Buffer.alloc(0), {
    env: { NODE_OPTIONS: "--no-warnings" }, keepOpen: true,
  }), rejected);
  for (const args of [
    ["grouped-main.ts"],
    ["--allow-fs-read=..", ...groupedArgs],
    groupedArgs.filter(arg => arg !== "--disable-sigusr1"),
    [...groupedArgs, "rx"],
  ]) {
    assert.deepEqual(await runGroupedChecker(Buffer.alloc(0), { args, keepOpen: true }), rejected, args.join(" "));
  }
});

test("validateCheckerGroups rejects invalid configuration anywhere in the group table", () => {
  const check = () => {};
  const valid = ["valid", [["first", check]]] as const;
  assert.throws(() => validateCheckerGroups([]), /invalid DSP checker groups/);
  const nineGroups = Array.from({ length: 9 }, (_, i) => [`group-${i}`, valid[1]] as const);
  assert.throws(() => validateCheckerGroups(nineGroups), /invalid DSP checker groups/);
  for (const name of ["valid", "", "RX", "rx\n", "a".repeat(33)]) {
    assert.throws(() => validateCheckerGroups([valid, [name, valid[1]]]), /invalid DSP checker group name/);
  }
  const otherCheck = () => {};
  const nineSlots = Array.from({ length: 9 }, (_, i) => [`slot-${i}`, () => {}] as const);
  for (const slots of [[], nineSlots, [["", otherCheck]],
    [["second", check], ["second", otherCheck]], [["second", check], ["third", check]],
  ] as const) {
    assert.throws(() => validateCheckerGroups([valid, ["other", slots]]), /invalid DSP registry/);
  }
});
