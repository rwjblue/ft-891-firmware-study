import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { registrations } from "../../tools/dsp/registry.ts";
import { reports } from "./checker-reports.ts";
import type { CheckerReport } from "./checker-reports.ts";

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
    // An invalid header or report can close stdin before the parent finishes writing.
    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE" && error.code !== "ECONNRESET") reject(error);
    });
    if (keepOpen) child.stdin.write(input);
    else child.stdin.end(input);
  });
}

function uint32(n: number): Buffer {
  const word = Buffer.alloc(4);
  word.writeUInt32LE(n);
  return word;
}

function nameField(name: Buffer): Buffer {
  return Buffer.concat([Buffer.of(name.length), name]);
}

function frame({ source, data }: CheckerReport): Buffer {
  return Buffer.concat([nameField(Buffer.from(source)), uint32(data.length), data]);
}

function batch(...selected: CheckerReport[]): Buffer {
  return Buffer.concat([uint32(selected.length), ...selected.map(frame)]);
}

function accepted(selected: readonly CheckerReport[]) {
  const checked = selected.map(({ source, bytes, counts }) => ({ source, bytes, counts }));
  return { status: 0, stdout: JSON.stringify({ version: 3, checked }) + "\n", stderr: "" };
}

function corrupt(report: CheckerReport): CheckerReport {
  const data = Buffer.from(report.data);
  data[data.length - 1] ^= 1;
  return { ...report, data };
}

function fixture(source: string): CheckerReport {
  const report = reports.find(report => report.source === source);
  assert.ok(report, `missing fixture for ${source}`);
  return report;
}

const gain = fixture("gain-math");
const rxFm = fixture("rx-fm-phase");

test("every registered DSP checker has an independent synthetic fixture", () => {
  assert.deepEqual(registrations.map(([name]) => name).sort(), reports.map(report => report.source).sort());
});

for (const report of reports) {
  test(`the restricted DSP checker accepts ${report.source} alone and rejects corruption`, async () => {
    assert.equal(report.data.length, report.bytes);
    assert.deepEqual(await runChecker(batch(report)), accepted([report]));
    assert.deepEqual(await runChecker(batch(corrupt(report)), { keepOpen: true }), rejected);
  });
}

test("the restricted checker rejects truncated table-prefixed reports", async () => {
  for (const source of ["ramps", "tx-processor", "tx-eq", "tx-input"]) {
    const report = fixture(source);
    const truncated = { ...report, data: report.data.subarray(0, -1) };
    assert.deepEqual(await runChecker(batch(truncated), { keepOpen: true }), rejected, source);
  }
});

test("the DSP checker returns only selected reports in request order", async () => {
  const selected = [rxFm, fixture("nb-samples"), fixture("tx-cw"), gain];
  assert.deepEqual(await runChecker(batch(...selected)), accepted(selected));
});

const core = ["istp-vectors", "memory-helpers", "rts-rounding", "uart-startup", "startup-interrupts", "ramps",
  "result", "commands", "interrupts"].map(fixture);
const folds = fixture("rts-cosine-folds"), timers = fixture("timers"), meters = fixture("meters");
const divu = fixture("rts-divu");
const tx = [fixture("epwm"), fixture("epwm-output"), fixture("epwm-timebase"), divu,
  ...["tx-cw", "tx-am", "tx-compression", "nco-math", "tx-fm", "tx-ssb"].map(fixture)];
const subtone = fixture("tx-fm-subtone"), voice = fixture("voice");
const dvs = ["erases", "tx-processor", "tx-eq", "recordings", "playback", "tx-voice"].map(fixture);
const txAudio = [fixture("audio-out"), fixture("tx-input")];

test("the restricted checker dispatches the complete core selection", async () => {
  const selected = [...core, fixture("abort-halt"), folds, timers, meters];
  assert.deepEqual(await runChecker(batch(...selected)), accepted(selected));
});

test("the restricted checker accepts the split TX selection with or without gain shadow", async () => {
  for (const [first, second] of [
    [[...tx, subtone], dvs],
    [[gain, ...tx], [subtone, ...dvs]],
  ]) {
    assert.deepEqual(await runChecker(batch(...first)), accepted(first));
    const damaged = first.with(first.indexOf(divu), corrupt(divu));
    assert.deepEqual(await runChecker(batch(...damaged), { keepOpen: true }), rejected);
    assert.deepEqual(await runChecker(batch(...second)), accepted(second));
    assert.deepEqual(await runChecker(batch(voice)), accepted([voice]));
    assert.deepEqual(await runChecker(batch(...txAudio)), accepted(txAudio));
    assert.deepEqual(await runChecker(batch(...first, ...second, voice, ...txAudio)), rejected);
  }
  assert.deepEqual(await runChecker(batch(txAudio[0], corrupt(txAudio[1])), { keepOpen: true }), rejected);
  const shadowBatch = [subtone, ...dvs];
  for (const index of [1, 3, shadowBatch.length - 1]) {
    const damaged = shadowBatch.with(index, corrupt(shadowBatch[index]));
    assert.deepEqual(await runChecker(batch(...damaged), { keepOpen: true }), rejected);
  }
});

test("the restricted checker accepts mixed core, IO and TX batches across shard boundaries", async () => {
  const io = ["codec", "mcasp", "startup"].map(fixture);
  const filters = fixture("filters"), runs = fixture("runs");
  const int5Io = ["blocks", "switches", "mod-resets", "mod-dispatch", "dma"].map(fixture);
  // In the mixed selection, gain shadow changes only the first batch.
  for (const selected of [core, [gain, ...core], [...io, folds], [...tx, subtone],
    [...dvs, timers], [filters, runs], [voice, meters], int5Io, txAudio]) {
    assert.deepEqual(await runChecker(batch(...selected)), accepted(selected));
  }
  assert.deepEqual(await runChecker(batch(filters, runs, voice)), rejected);
  assert.deepEqual(await runChecker(batch(filters, corrupt(runs)), { keepOpen: true }), rejected);
});

test("mixed RX batches accept SSB frames and reject late corruption or partial input atomically", async () => {
  const first = fixture("rx-ssb-00000000-0032-00-08");
  const last = fixture("rx-ssb-5a5a5a5a-ab57-08-13");
  const otherSlot = fixture("rx-ssb-5a5a5a5a-0032-08-13");
  const selected = [rxFm, last];
  assert.deepEqual(await runChecker(batch(...selected)), accepted(selected));
  assert.deepEqual(await runChecker(batch(first, last)), rejected);
  assert.deepEqual(await runChecker(batch(rxFm, { ...last, data: otherSlot.data })), rejected);
  assert.deepEqual(await runChecker(batch(rxFm, corrupt(last)), { keepOpen: true }), rejected);
  assert.deepEqual(await runChecker(batch(...selected).subarray(0, -1)), rejected);
});

test("RX control reports return exact counts and reject an altered or partial final setup", async () => {
  const last = fixture("rx-demod-setup");
  const selected = [rxFm, fixture("agc"), fixture("rx-contour"), fixture("rx-resets"), last];
  assert.deepEqual(await runChecker(batch(...selected)), accepted(selected));
  assert.deepEqual(await runChecker(batch(...selected.with(-1, corrupt(last))), { keepOpen: true }), rejected);
  assert.deepEqual(await runChecker(batch(...selected).subarray(0, -1)), rejected);
});

test("swapped reports and late corruption fail without partial output or EOF", async () => {
  const options = { keepOpen: true };
  assert.deepEqual(await runChecker(batch({ ...gain, data: rxFm.data }, { ...rxFm, data: gain.data }), options), rejected);
  assert.deepEqual(await runChecker(batch(gain, corrupt(rxFm)), options), rejected);
});

test("the DSP checker rejects malformed counts and names before reading a report", async () => {
  const one = uint32(1);
  const highBit = Buffer.from(gain.source);
  highBit[0] |= 0x80;
  const options = { keepOpen: true };
  for (const input of [
    uint32(0), uint32(0xffffffff),
    Buffer.concat([one, Buffer.of(33)]),
    ...[Buffer.alloc(0), Buffer.from("constructor"), Buffer.from("../gain-math"),
      Buffer.from("gain-math\0"), Buffer.from("gain-math\n"), highBit].map(name => Buffer.concat([one, nameField(name)])),
    Buffer.concat([uint32(2), frame(gain), nameField(Buffer.from(gain.source))]),
  ]) {
    assert.deepEqual(await runChecker(input, options), rejected, input.subarray(0, 40).toString("hex"));
  }
});

test("the DSP checker requires complete frames and strict EOF without partial output", async () => {
  const complete = batch(gain);
  const lengthOffset = 4 + 1 + gain.source.length;
  for (const input of [
    complete.subarray(0, 3), complete.subarray(0, 6), complete.subarray(0, lengthOffset + 3),
    complete.subarray(0, -1), batch({ ...gain, data: gain.data.subarray(0, -1) }),
    Buffer.concat([uint32(2), frame(gain)]),
  ]) {
    assert.deepEqual(await runChecker(input), rejected, `input length ${input.length}`);
  }
  for (const tail of [Buffer.of(0), frame(rxFm)]) {
    assert.deepEqual(await runChecker(Buffer.concat([complete, tail]), { keepOpen: true }), rejected);
  }
});

test("the DSP checker rejects zero and oversized report lengths without reading their bodies", async () => {
  const batchLimit = 1024 * 1024;
  const singleLimit = 4 * 1024 * 1024;
  for (const input of [
    Buffer.concat([uint32(1), nameField(Buffer.from(gain.source)), uint32(0)]),
    Buffer.concat([uint32(1), nameField(Buffer.from(gain.source)), uint32(singleLimit + 1)]),
    Buffer.concat([uint32(2), frame(gain), nameField(Buffer.from(rxFm.source)), uint32(batchLimit - gain.bytes + 1)]),
  ]) {
    assert.deepEqual(await runChecker(input, { keepOpen: true }), rejected);
  }
});

test("the DSP checker rejects unexpected launches before EOF", async () => {
  const empty = Buffer.alloc(0);
  assert.deepEqual(await runChecker(empty, {
    cwd: new URL("../", checkerDir), args: [...checkerArgs.slice(0, -1), "dsp/main.ts"], keepOpen: true,
  }), rejected);
  assert.deepEqual(await runChecker(empty, { env: { NODE_OPTIONS: "--no-warnings" }, keepOpen: true }), rejected);
  for (const args of [
    ["main.ts"],
    ["--allow-fs-read=..", ...checkerArgs],
    checkerArgs.filter(arg => arg !== "--disable-sigusr1"),
    [...checkerArgs, "unexpected"],
  ]) {
    assert.deepEqual(await runChecker(empty, { args, keepOpen: true }), rejected, args.join(" "));
  }
});
