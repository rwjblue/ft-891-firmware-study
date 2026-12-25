/** Offline tests of the restricted DSP checker and its generic host transport. */

import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { before, describe, it } from "node:test";
import { loadReportCatalog } from "../tools/check-dsp-execution.ts";
import {
  checkBatch,
  checkReports,
  encodePacket,
  exchange,
  prepareBatches,
  RESTRICTED_NODE_ARGS,
  type Batch,
  type CheckBatchOptions,
  type ExpectedReport,
} from "../tools/dsp-transport.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FAILURE = { message: /^DSP report check failed$/ };
const NODE = realpathSync.native(process.execPath);
const ONE: ExpectedReport = { source: "one", size: 1, counts: { someCount: 0, otherCount: 1 } };
const TWO: ExpectedReport = { source: "two", size: 2, counts: {} };
const DATA: Record<string, Buffer> = { one: Buffer.from("x"), two: Buffer.from("yz") };
const ROW_ONE = Buffer.from('{"source":"one","bytes":1,"counts":{"someCount":0,"otherCount":1}}');
const ROW_TWO = Buffer.from('{"source":"two","bytes":2,"counts":{}}');
const REPLY = Buffer.concat([
  Buffer.from('{"version":3,"checked":['),
  ROW_ONE,
  Buffer.from(","),
  ROW_TWO,
  Buffer.from("]}\n"),
]);

interface FixtureRow {
  source: string;
  bytes: number;
  counts: Record<string, number>;
  data: string;
}

describe("RestrictedCheckerTests", () => {
  const expected = new Map<string, ExpectedReport>();
  const reports = new Map<string, Buffer>();

  before(() => {
    const fixture = join(ROOT, "tests/dsp/checker-reports.ts");
    const proc = spawnSync(process.execPath, [fixture], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
    assert.ifError(proc.error);
    assert.equal(proc.status, 0, proc.stderr);
    const rows = JSON.parse(proc.stdout) as FixtureRow[];
    for (const r of rows) {
      expected.set(r.source, { source: r.source, size: r.bytes, counts: r.counts });
      reports.set(r.source, Buffer.from(r.data, "base64"));
    }
  });

  it("same restricted launch for single and mixed selections", async () => {
    const gain = expected.get("gain-math")!;
    const phase = expected.get("rx-fm-phase")!;
    const work = mkdtempSync(join(tmpdir(), "dsp-transport-launch-"));
    const prevCwd = process.cwd();
    const prevPath = process.env.PATH;
    const prevHome = process.env.HOME;
    const prevNodeOptions = process.env.NODE_OPTIONS;
    const calls: { cmd: string; args: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }[] = [];

    try {
      process.chdir(work);
      process.env.PATH = "";
      process.env.HOME = work;
      process.env.NODE_OPTIONS = "--bad-option";

      for (const selection of [[gain], [phase], [phase, gain]]) {
        const data: Record<string, Buffer> = {};
        for (const r of [...selection].reverse()) {
          data[r.source] = reports.get(r.source)!;
        }
        await checkReports(selection, data, {
          spawn: (cmd, args, opts) => {
            calls.push({ cmd, args: [...args], cwd: opts.cwd, env: { ...opts.env } });
            return spawn(cmd, args, opts);
          },
        });
        const last = calls.at(-1)!;
        assert.equal(last.cmd, NODE);
        assert.deepEqual(last.args, [...RESTRICTED_NODE_ARGS]);
        assert.deepEqual(last.env, {});
        assert.equal(last.cwd, realpathSync.native(join(ROOT, "tools/dsp")));
      }
      assert.equal(calls.length, 3);
    } finally {
      process.chdir(prevCwd);
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevNodeOptions === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = prevNodeOptions;
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("codec and gain fit one restricted batch then rx-fm-phase splits", async () => {
    const gain = expected.get("gain-math")!;
    const codec = expected.get("codec")!;
    const phase = expected.get("rx-fm-phase")!;
    const nearCap: Record<string, Buffer> = {
      [gain.source]: reports.get(gain.source)!,
      [codec.source]: reports.get(codec.source)!,
    };
    assert.equal(
      Object.values(nearCap).reduce((sum, buf) => sum + buf.length, 0),
      1045976,
    );
    const seenBatches: string[][] = [];
    const wrapBatch = async (batch: Batch, opts: CheckBatchOptions) => {
      seenBatches.push(batch.frames.map(([name]) => name.toString("ascii")));
      await checkBatch(batch, opts);
    };
    await checkReports([gain, codec], nearCap, { checkBatch: wrapBatch });
    await checkReports(
      [gain, codec, phase],
      { ...nearCap, [phase.source]: reports.get(phase.source)! },
      { checkBatch: wrapBatch },
    );
    assert.deepEqual(seenBatches, [
      ["gain-math", "codec"],
      ["gain-math", "codec"],
      ["rx-fm-phase"],
    ]);
  });

  it("rx-frames match seed fingerprints in mixed dispatch", async () => {
    const phase = expected.get("rx-fm-phase")!;
    const matches = loadReportCatalog().filter(row => row.expected.source === "rx-frames");
    assert.equal(matches.length, 1);
    const frames = matches[0].expected;
    assert.deepEqual(frames, { source: "rx-frames", size: 69304, counts: {} });
    const data = reports.get(frames.source)!;
    // The former Python schedule at c6631f04 emitted 17,326 bytes per slot run.
    const slotBytes = 17326;
    let offset = 0;
    for (const [, digest] of [
      [0, "9fac1f2fe1584b2579847151958fa96cd2b71382fe323b344bfe0e23128d11f0"],
      [0x5a5a5a5a, "f3da367509ee67130f0d5cd99223fb8798bca6d8338fc52240d05ad82bf29e18"],
    ] as const) {
      for (const _slot of [0x32, 0xab57]) {
        assert.equal(
          createHash("sha256").update(data.subarray(offset, offset + slotBytes)).digest("hex"),
          digest,
        );
        offset += slotBytes;
      }
    }
    assert.equal(offset, data.length);
    const pair: Record<string, Buffer> = {
      [frames.source]: data,
      [phase.source]: reports.get(phase.source)!,
    };
    await checkReports([phase, frames], pair);
    const corrupted = Buffer.from(data);
    corrupted[corrupted.length - 1] ^= 1;
    await assert.rejects(
      checkReports([phase, frames], { ...pair, [frames.source]: corrupted }),
      FAILURE,
    );
  });

  it("synthetic tx-am cannot satisfy stock counts in a mixed batch", async () => {
    const gain = expected.get("gain-math")!;
    const synthetic = expected.get("tx-am")!;
    const stock = loadReportCatalog().find(r => r.expected.source === "tx-am")!.expected;
    const pair: Record<string, Buffer> = {
      [gain.source]: reports.get(gain.source)!,
      [synthetic.source]: reports.get(synthetic.source)!,
    };
    assert.equal(pair["tx-am"].length, stock.size);
    await checkReports([gain, synthetic], pair);
    await assert.rejects(checkReports([gain, stock], pair), FAILURE);
  });

  it("mixed rx rejects synthetic nb-samples as stock", async () => {
    const phase = expected.get("rx-fm-phase")!;
    const synthetic = expected.get("nb-samples")!;
    const stock = loadReportCatalog().find(r => r.expected.source === "nb-samples")!.expected;
    const pair: Record<string, Buffer> = {
      [phase.source]: reports.get(phase.source)!,
      [synthetic.source]: reports.get(synthetic.source)!,
    };
    assert.notEqual(synthetic.size, stock.size);
    await checkReports([phase, synthetic], pair);

    let batchCalls = 0;
    await assert.rejects(
      checkReports([phase, stock], pair, {
        checkBatch: async (batch, opts) => {
          batchCalls++;
          await checkBatch(batch, opts);
        },
      }),
      FAILURE,
    );
    assert.equal(batchCalls, 0);

    // Even with a matching frame length, the returned counts identify this as synthetic.
    await assert.rejects(
      checkReports([phase, { ...stock, size: synthetic.size }], pair, {
        checkBatch: async (batch, opts) => {
          batchCalls++;
          await checkBatch(batch, opts);
        },
      }),
      FAILURE,
    );
    assert.equal(batchCalls, 1);
  });

  it("checker rejects corruption and host rejects metadata drift", async () => {
    const gain = expected.get("gain-math")!;
    const phase = expected.get("rx-fm-phase")!;
    const pair: Record<string, Buffer> = {
      [gain.source]: reports.get(gain.source)!,
      [phase.source]: reports.get(phase.source)!,
    };
    const data = pair[phase.source];
    const corrupted = Buffer.from(data);
    corrupted[corrupted.length - 1] ^= 1;
    await assert.rejects(
      checkReports([gain, phase], { ...pair, [phase.source]: corrupted }),
      FAILURE,
    );
    await assert.rejects(
      checkReports([{ ...gain, counts: { unexpectedCount: 0 } }, phase], pair),
      FAILURE,
    );
    await assert.rejects(
      checkReports(
        [gain, { ...phase, source: "stale" }],
        { [gain.source]: pair[gain.source], stale: data },
      ),
      FAILURE,
    );
  });
});

describe("ScalingCheckerTests", () => {
  function setupScaling(t: { after: (fn: () => void) => void }) {
    const code = realpathSync.native(mkdtempSync(join(tmpdir(), "dsp-scaling-")));
    t.after(() => rmSync(code, { recursive: true, force: true }));
    copyFileSync(join(ROOT, "tools/dsp/checker-batch.ts"), join(code, "checker-batch.ts"));
    copyFileSync(join(ROOT, "tests/dsp/scaling-checkers.ts"), join(code, "scaling-checkers.ts"));
    writeFileSync(
      join(code, "main.ts"),
      'import { serveChecker } from "./checker-batch.ts";\n' +
        'import { registrations } from "./scaling-checkers.ts";\n' +
        "serveChecker(import.meta.dirname, registrations);\n",
      "utf8",
    );
    const expectedList: ExpectedReport[] = Array.from({ length: 125 }, (_, i) => ({
      source: `synthetic-checker-${String(i).padStart(3, "0")}`,
      size: i < 3 ? 524288 : 1,
      counts: { trial: i + 1 },
    }));
    const reportMap: Record<string, Buffer> = {};
    expectedList.forEach((r, i) => {
      reportMap[r.source] = Buffer.alloc(r.size, i);
    });
    return { code, expectedList, reportMap };
  }

  it("125 names checked once across payload and response splits", async t => {
    const { code, expectedList, reportMap } = setupScaling(t);
    const exchanges: { packet: Buffer; reply: Buffer }[] = [];
    await checkReports(expectedList, reportMap, {
      codeDir: code,
      exchange: async (child, packet, reply, deadlineMs) => {
        exchanges.push({ packet: Buffer.from(packet), reply: Buffer.from(reply) });
        await exchange(child, packet, reply, deadlineMs);
      },
    });
    const checked: ExpectedReport[] = [];
    const boundaries = new Set<string>();
    let previous: [number, number] | null = null;
    for (const { packet, reply } of exchanges) {
      assert.ok(reply.length <= 2048);
      const rows = (JSON.parse(reply.toString("ascii")) as {
        checked: { source: string; bytes: number; counts: Record<string, number> }[];
      }).checked;
      assert.equal(packet.readUInt32LE(0), rows.length);
      let cursor = 4;
      let payload = 0;
      for (const row of rows) {
        const length = packet[cursor];
        const source = packet.subarray(cursor + 1, cursor + 1 + length).toString("ascii");
        cursor += 1 + length;
        const size = packet.readUInt32LE(cursor);
        cursor += 4;
        assert.deepEqual([source, size], [row.source, row.bytes]);
        assert.deepEqual(packet.subarray(cursor, cursor + size), reportMap[source]);
        cursor += size;
        payload += size;
        checked.push({ source, size, counts: row.counts });
      }
      assert.equal(cursor, packet.length);
      assert.ok(payload <= 1024 * 1024);
      if (previous !== null) {
        const [priorPayload, priorResponse] = previous;
        const firstRowSize = Buffer.byteLength(JSON.stringify(rows[0]), "ascii");
        boundaries.add(
          `${priorPayload + rows[0].bytes > 1024 * 1024}:${priorResponse + 1 + firstRowSize > 2048}`,
        );
      } else {
        assert.equal(payload, 1024 * 1024);
      }
      previous = [payload, reply.length];
    }
    assert.deepEqual(checked, expectedList);
    assert.deepEqual(boundaries, new Set(["true:false", "false:true"]));
  });

  it("bad report or counts in last batch fails the whole selection", async t => {
    const { code, expectedList, reportMap } = setupScaling(t);
    const last = expectedList.at(-1)!;
    for (const [exp, reps] of [
      [expectedList, { ...reportMap, [last.source]: Buffer.from("x") }],
      [[...expectedList.slice(0, -1), { ...last, counts: { trial: 0 } }], reportMap],
    ] as const) {
      const replies: Buffer[] = [];
      await assert.rejects(
        checkReports(exp, reps, {
          codeDir: code,
          exchange: async (child, packet, reply, deadlineMs) => {
            replies.push(reply);
            await exchange(child, packet, reply, deadlineMs);
          },
        }),
        FAILURE,
      );
      assert.ok(replies.length > 2);
      assert.ok(replies.at(-1)!.includes(Buffer.from(last.source, "ascii")));
    }
  });

  it("child independently caps response bytes", t => {
    const { code, expectedList, reportMap } = setupScaling(t);
    // This unsplit selection fits the payload and count bounds, but not the response.
    const frames = expectedList
      .slice(3, 43)
      .map(r => [Buffer.from(r.source, "ascii"), reportMap[r.source]] as const);
    const child = spawnSync(NODE, [...RESTRICTED_NODE_ARGS], {
      cwd: code,
      env: {},
      input: encodePacket(frames),
      timeout: 5000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 1);
    assert.equal(child.stdout.length, 0);
    assert.equal(child.stderr.length, 0);
  });
});

describe("TransportTests", () => {
  it("stock rx reports split in catalog order", () => {
    const expectedList = loadReportCatalog()
      .filter(row => row.group === "rx" && row.route === "check")
      .map(row => row.expected);
    const reportMap: Record<string, Buffer> = {};
    for (const row of expectedList) {
      reportMap[row.source] = Buffer.alloc(row.size);
    }
    const batches = prepareBatches(expectedList, reportMap);
    assert.deepEqual(
      batches.flatMap(b => b.frames),
      expectedList.map(row => [Buffer.from(row.source, "ascii"), reportMap[row.source]]),
    );
    // Stock nb-samples and rx-dnr-spectral are larger than their synthetic inputs;
    // reports above 1 MiB run alone in a single-report batch up to 4 MiB.
    assert.deepEqual(
      batches.map(batch => batch.frames.reduce((sum, [, data]) => sum + data.length, 0)),
      [
        829824, 441851, 706440, 441851, 706440, 441851, 706440, 982033, 419603, 1038418,
        1002278, 606458, 898978, 776996, 2867215, 1709346, 1638170, 1162820, 3164612, 1374124,
        293450,
      ],
    );
    assert.deepEqual(
      batches.slice(10).map(batch => batch.frames.map(([name]) => name.toString("ascii"))),
      [
        [
          "rx-scope-gain",
          "rx-auto-notch-adapt",
          "rx-auto-notch-update",
          "rx-auto-notch-filter",
          "rx-manual-notch",
          "agc",
          "rx-contour",
          "rx-resets",
          "rx-demod-setup",
          "rx-low-cut",
        ],
        ["apf-sample", "notches"],
        ["rx-am-envelope"],
        ["apf", "rx-fm-af"],
        ["ctcss"],
        ["cw-zerobeat"],
        ["rx-if-width"],
        ["rx-if-stages"],
        ["rx-if-cw-data"],
        ["nb-setup"],
        ["apf-linked", "soft-division", "rts-tangent"],
      ],
    );
  });

  it("wire bytes", () => {
    const [batch, ...rest] = prepareBatches([ONE, TWO], DATA);
    assert.equal(rest.length, 0);
    assert.deepEqual(
      encodePacket(batch.frames),
      Buffer.from("\x02\0\0\0\x03one\x01\0\0\0x\x03two\x02\0\0\0yz", "latin1"),
    );
    assert.deepEqual(batch.response, REPLY);
  });

  it("maximum response is allowed and next report starts a batch", () => {
    const smallMeta: ExpectedReport = { source: "one", size: 1, counts: { a: 0 } };
    const [small] = prepareBatches([smallMeta], { one: Buffer.from("x") });
    const exactMeta: ExpectedReport = {
      ...smallMeta,
      counts: { ["a".repeat(2049 - small.response.length)]: 0 },
    };
    const [first, second, ...rest] = prepareBatches([exactMeta, TWO], DATA);
    assert.equal(rest.length, 0);
    assert.equal(first.response.length, 2048);
    assert.deepEqual(second.frames, [[Buffer.from("two"), Buffer.from("yz")]]);
  });

  it("invalid selections never launch even if error is in a later batch", async () => {
    const large: ExpectedReport = { source: "large", size: 1024 * 1024, counts: {} };
    const soloMax: ExpectedReport = { source: "solo-max", size: 4 * 1024 * 1024, counts: {} };
    let launched = 0;
    const cases: [unknown, unknown][] = [
      [[], {}],
      [[ONE, ONE], { one: Buffer.from("x") }],
      [[ONE, TWO], { one: Buffer.from("x") }],
      [[ONE], DATA],
      [[ONE], { one: Buffer.alloc(0) }],
      [[ONE], { one: Buffer.from("xx") }],
      [[ONE], { one: new Uint8Array([0x78]) }],
      [[{ ...ONE, source: "a".repeat(33) }], { ["a".repeat(33)]: Buffer.from("x") }],
      [[{ ...ONE, source: "one\n" }], { "one\n": Buffer.from("x") }],
      [[{ ...ONE, size: 0 }], { one: Buffer.alloc(0) }],
      [[{ ...ONE, size: true }], { one: Buffer.from("x") }],
      [[{ ...soloMax, size: soloMax.size + 1 }], { "solo-max": Buffer.alloc(soloMax.size + 1) }],
      [[{ ...ONE, counts: { a: false } }], { one: Buffer.from("x") }],
      [[{ ...ONE, counts: { a: -1 } }], { one: Buffer.from("x") }],
      [[{ ...ONE, counts: { a: 2 ** 53 } }], { one: Buffer.from("x") }],
      [[{ ...ONE, counts: { "bad-key": 0 } }], { one: Buffer.from("x") }],
      [
        [large, { ...ONE, counts: { ["a".repeat(2048)]: 1 } }],
        { large: Buffer.alloc(large.size), one: Buffer.from("x") },
      ],
    ];
    for (const [exp, reps] of cases) {
      await assert.rejects(
        checkReports(exp as ExpectedReport[], reps as Record<string, Buffer>, {
          spawn: () => {
            launched++;
            throw new Error("should not spawn");
          },
        }),
        FAILURE,
      );
    }
    assert.equal(launched, 0);
  });

  it("no links or fixtures in read grant", async t => {
    const work = realpathSync.native(mkdtempSync(join(tmpdir(), "dsp-grant-")));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const code = join(work, "dsp");
    mkdirSync(code);
    const outside = join(work, "fixture");
    writeFileSync(outside, "");
    let launched = 0;
    const opts = {
      codeDir: code,
      spawn: () => {
        launched++;
        throw new Error("should not spawn");
      },
    };
    const path = join(code, "link.ts");
    for (const makeLink of [
      () => symlinkSync(outside, path),
      () => linkSync(outside, path),
    ]) {
      makeLink();
      await assert.rejects(checkReports([ONE, TWO], DATA, opts), FAILURE);
      unlinkSync(path);
    }
    writeFileSync(join(code, "fixture.json"), "");
    await assert.rejects(checkReports([ONE, TWO], DATA, opts), FAILURE);
    assert.equal(launched, 0);
  });

  async function rejectedChild(
    script: string,
    { blocked = false, timeoutMs = 5000 }: { blocked?: boolean; timeoutMs?: number } = {},
  ): Promise<{ exitCode: number | null; signalCode: NodeJS.Signals | null }> {
    let spawned: ChildProcess | undefined;
    const expectedList = blocked ? [{ ...ONE, size: 1024 * 1024 }] : [ONE, TWO];
    const reportMap = blocked ? { [ONE.source]: Buffer.alloc(1024 * 1024) } : DATA;

    await assert.rejects(
      checkReports(expectedList, reportMap, {
        timeoutMs,
        spawn: () => {
          // Substitute only at spawn; exercise real OS pipes, wait and cleanup.
          spawned = spawn(NODE, ["--input-type=module", "-e", script], {
            env: {},
            stdio: ["pipe", "pipe", "pipe"],
          });
          return spawned;
        },
      }),
      FAILURE,
    );

    assert.ok(spawned);
    assert.ok(spawned.stdin?.destroyed || spawned.stdin?.writableEnded);
    assert.ok(spawned.stdout?.destroyed || spawned.stdout?.readableEnded);
    assert.ok(spawned.stderr?.destroyed || spawned.stderr?.readableEnded);
    assert.ok(spawned.pid !== undefined);
    // Child must already be reaped (ESRCH).
    assert.throws(() => process.kill(spawned!.pid!, 0), { code: "ESRCH" });
    return { exitCode: spawned.exitCode, signalCode: spawned.signalCode };
  }

  function replaceFirst(buf: Buffer, search: Buffer, replacement: Buffer): Buffer {
    const idx = buf.indexOf(search);
    assert.notEqual(idx, -1);
    return Buffer.concat([buf.subarray(0, idx), replacement, buf.subarray(idx + search.length)]);
  }

  it("only exact success is accepted", async () => {
    const outputs: Buffer[] = [
      Buffer.alloc(0),
      Buffer.from([0xff]),
      Buffer.from("SENSITIVE"),
      REPLY.subarray(0, -1),
      Buffer.concat([REPLY, Buffer.from("\n")]),
      Buffer.concat([REPLY, REPLY]),
      replaceFirst(REPLY, Buffer.from('"version":3'), Buffer.from('"version":2')),
      replaceFirst(REPLY, Buffer.from('"version":3'), Buffer.from('"version":3,"version":3')),
      replaceFirst(
        REPLY,
        Buffer.concat([ROW_ONE, Buffer.from(","), ROW_TWO]),
        Buffer.concat([ROW_TWO, Buffer.from(","), ROW_ONE]),
      ),
      replaceFirst(REPLY, Buffer.concat([ROW_ONE, Buffer.from(",")]), Buffer.alloc(0)),
      replaceFirst(REPLY, ROW_ONE, Buffer.concat([ROW_ONE, Buffer.from(","), ROW_ONE])),
      replaceFirst(
        REPLY,
        ROW_ONE,
        Buffer.concat([
          ROW_ONE,
          Buffer.from(","),
          replaceFirst(ROW_ONE, Buffer.from('"one"'), Buffer.from('"three"')),
        ]),
      ),
      replaceFirst(REPLY, Buffer.from('"source":"one"'), Buffer.from('"source":"other"')),
      replaceFirst(REPLY, Buffer.from('"bytes":1'), Buffer.from('"bytes":2')),
      replaceFirst(REPLY, Buffer.from('"someCount":0'), Buffer.from('"someCount":false')),
      replaceFirst(REPLY, Buffer.from('"someCount":0'), Buffer.from('"someCount":1')),
      replaceFirst(
        REPLY,
        Buffer.from('"someCount":0,"otherCount":1'),
        Buffer.from('"otherCount":1,"someCount":0'),
      ),
      replaceFirst(REPLY, Buffer.from('"someCount":0,'), Buffer.alloc(0)),
    ];

    const drainStdin =
      'import { readFileSync, writeSync } from "node:fs"; readFileSync(0);';
    for (const output of outputs) {
      const hex = output.toString("hex");
      await rejectedChild(`${drainStdin} writeSync(1, Buffer.from("${hex}", "hex"));`);
    }
    const replyHex = REPLY.toString("hex");
    const success = `${drainStdin} writeSync(1, Buffer.from("${replyHex}", "hex"));`;
    await rejectedChild(`${success} writeSync(2, Buffer.from("SENSITIVE"));`);
    const exited = await rejectedChild(`${success} process.exit(17);`);
    assert.equal(exited.exitCode, 17);
  });

  it("flood on either pipe fails before stdin drains", async () => {
    for (const fd of [1, 2]) {
      const start = performance.now();
      const status = await rejectedChild(
        `import { writeSync } from "node:fs";
         const buf = Buffer.alloc(65536, "S");
         try { for (let i = 0; i < 160; i++) writeSync(${fd}, buf); } catch {}
         setTimeout(() => {}, 10_000);`,
        { blocked: true },
      );
      assert.equal(status.signalCode, "SIGKILL");
      assert.ok((performance.now() - start) / 1000 < 3);
    }
  });

  it("deadline includes blocked write, read, and wait after eof", async () => {
    const replyHex = REPLY.toString("hex");
    for (const [blocked, prefix] of [
      [true, ""],
      [
        false,
        `import { readFileSync, writeSync } from "node:fs";
         readFileSync(0);
         writeSync(1, Buffer.from("${replyHex}", "hex"));`,
      ],
      [
        false,
        `import { closeSync, readFileSync, writeSync } from "node:fs";
         readFileSync(0);
         writeSync(1, Buffer.from("${replyHex}", "hex"));
         closeSync(1);
         closeSync(2);`,
      ],
    ] as const) {
      const start = performance.now();
      const status = await rejectedChild(`${prefix}\nsetTimeout(() => {}, 10_000);`, {
        blocked,
        timeoutMs: 500,
      });
      assert.equal(status.signalCode, "SIGKILL");
      const elapsedSec = (performance.now() - start) / 1000;
      assert.ok(elapsedSec >= 0.48, `expected >= 0.48s, got ${elapsedSec}`);
      assert.ok(elapsedSec < 3, `expected < 3s, got ${elapsedSec}`);
    }
  });
});
