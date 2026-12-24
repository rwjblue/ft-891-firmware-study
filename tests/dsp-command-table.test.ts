/** Offline failure checks for the optional DSP 02-05 packet probe. */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import {
  check,
  compareMasks,
  cwCosineTableBytes,
  GROUP_OUTPUTS,
  loadReportCatalog,
  parseGroups,
  parseJobs,
  PROBE_GROUPS,
  type HeadlessExecOptions,
} from "../tools/check-dsp-execution.ts";
import { gainSamples, raisedCosineTable } from "../tools/dsp/cw-wave.ts";

describe("DspCommandTableTests", () => {
  it("wrong digest stops before ghidra", async t => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-cmd-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const image = join(tmp, "synthetic");
    writeFileSync(image, Buffer.alloc(0x40000));
    let launched = false;
    await assert.rejects(
      check(image, {
        deps: {
          headless: () => {
            launched = true;
            return "unused";
          },
        },
      }),
      /SHA-256/,
    );
    assert.equal(launched, false);
  });

  it("headless success without script result is not a pass", async () => {
    await assert.rejects(
      check(import.meta.filename, {
        deps: {
          readDecoded: () => Buffer.from("synthetic"),
          headless: () => "unused",
          runHeadless: () => {},
        },
      }),
      /did not complete/,
    );
  });

  it("matching counts do not hide swapped slots", () => {
    const mask = Buffer.alloc(128);
    for (let i = 0; i < 128; i++) mask[i] = i & 1;
    assert.equal(compareMasks(mask, mask), 64);
    const swapped = Buffer.from(mask);
    swapped[126] = 1;
    swapped[127] = 0;
    assert.throws(() => compareMasks(mask, swapped), /2\/128/);
  });

  it("reject incomplete and nonbinary results even if equal", () => {
    for (const bad of [
      Buffer.alloc(127),
      Buffer.alloc(129),
      Buffer.concat([Buffer.alloc(127), Buffer.of(2)]),
    ]) {
      assert.throws(() => compareMasks(bad, bad), /128 binary/);
    }
  });

  it("parseJobs and disjoint group partition", () => {
    assert.equal(parseJobs(null), 1);
    assert.equal(parseJobs(undefined), 1);
    assert.equal(parseJobs(""), 1);
    assert.equal(parseJobs(1), 1);
    assert.equal(parseJobs("4"), 4);
    assert.ok(parseJobs("auto") >= 1);
    for (const bad of [0, -1, true, "0", "-2", "abc"]) {
      assert.throws(() => parseJobs(bad));
    }

    assert.deepEqual(Object.keys(GROUP_OUTPUTS), [...PROBE_GROUPS]);
    for (const group of PROBE_GROUPS) {
      assert.deepEqual(GROUP_OUTPUTS[group], [], `unexpected legacy outputs in ${group}`);
    }
    const catalog = loadReportCatalog();
    const byGroup = new Map<string, Set<string>>(PROBE_GROUPS.map(g => [g, new Set()]));
    for (const row of catalog) {
      assert.equal(row.route, "check");
      byGroup.get(row.group)!.add(row.expected.source);
    }
    for (const [group, names] of byGroup.entries()) {
      assert.ok(names.size > 0, `empty catalog group ${group}`);
    }
    for (const [group, source] of [
      ["core", "fft"],
      ["rx", "rx-fm-af"],
      ["rx", "ctcss"],
      ["rx", "cw-zerobeat"],
      ["rx", "rx-if-width"],
      ["rx", "rx-if-stages"],
      ["rx", "rx-if-cw-data"],
      ["rx", "nb-setup"],
      ["rx", "apf-linked"],
      ["rx", "soft-division"],
      ["rx", "rts-tangent"],
      ["io", "fir-steps"],
      ["io", "cascades"],
      ["io", "live"],
      ["tx", "gain-math"],
    ] as const) {
      assert.ok(byGroup.get(group)!.has(source), `missing ${source} in ${group}`);
    }
  });

  it("missing output fails its group", async t => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-missing-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const catalog = loadReportCatalog();

    for (const [group, missing] of [
      ["core", "rts-cosine"],
      ["tx", "tx-fm-subtone"],
      ["io", "af-cut-init"],
      ["rx", "rx-if-width"],
      ["rx", "rx-if-stages"],
      ["rx", "rx-if-cw-data"],
      ["rx", "ctcss"],
      ["rx", "cw-zerobeat"],
      ["rx", "apf-linked"],
      ["rx", "apf-sample"],
      ["rx", "rx-contour"],
      ["rx", "rts-tangent"],
      ["rx", "rx-low-cut"],
    ] as const) {
      await assert.rejects(
        check(import.meta.filename, {
          groups: group,
          deps: {
            readDecoded: () => Buffer.from("synthetic"),
            privateParent: () => tmp,
            headless: () => "unused",
            stderr: () => {},
            runHeadless: cmd => {
              assert.equal(cmd.at(-2), group);
              const work = dirname(cmd[cmd.indexOf("C674xProbe.java") + 2]);
              const names = new Set<string>([
                ...GROUP_OUTPUTS[group],
                ...catalog
                  .filter(row => row.group === group && row.route === "check")
                  .map(row => row.expected.source),
              ]);
              assert.ok(names.has(missing));
              for (const name of names) {
                if (name !== missing) writeFileSync(join(work, name), "");
              }
            },
          },
        }),
        /missing report/,
      );
    }
  });

  it("parallel jobs dispatches all groups with isolated dirs", async t => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-parallel-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const calls: { cmd: readonly string[]; opts: HeadlessExecOptions }[] = [];

    await assert.rejects(
      check(import.meta.filename, {
        jobs: 4,
        fullSpi: true,
        deps: {
          readDecoded: () => Buffer.from("synthetic"),
          privateParent: () => tmp,
          headless: () => "unused",
          stderr: () => {},
          runHeadless: (cmd, opts) => {
            calls.push({ cmd, opts });
            assert.equal(cmd[cmd.indexOf("C674xProbe.java") + 1 + 7], "true");
            assert.equal(opts.timeoutMs, 3600_000);
          },
        },
      }),
      /did not complete/,
    );

    assert.equal(calls.length, PROBE_GROUPS.length);
    const groups = calls.map(c => c.cmd.at(-2));
    assert.deepEqual(new Set(groups), new Set(PROBE_GROUPS));
    const projDirs = calls.map(c => c.cmd[1]);
    const xdgDirs = calls.map(c => c.opts.env.XDG_CONFIG_HOME);
    assert.equal(new Set(projDirs).size, PROBE_GROUPS.length);
    assert.equal(new Set(xdgDirs).size, PROBE_GROUPS.length);
  });

  it("parallel jobs stops scheduling and waits for active workers before workspace cleanup", async t => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-parallel-cleanup-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const started: string[] = [];
    let releaseSecond!: () => void;
    const secondDone = new Promise<void>(resolve => {
      releaseSecond = resolve;
    });
    let secondSawWorkspaceAfterFirstFailed = false;
    let workspaceDir = "";

    const promise = check(import.meta.filename, {
      jobs: 2,
      deps: {
        readDecoded: () => Buffer.from("synthetic"),
        privateParent: () => tmp,
        headless: () => "unused",
        stderr: () => {},
        runHeadless: async cmd => {
          const group = cmd.at(-2)!;
          workspaceDir = dirname(cmd[1]);
          started.push(group);
          if (started.length === 1) {
            throw new Error("first worker failed");
          }
          await secondDone;
          secondSawWorkspaceAfterFirstFailed = existsSync(workspaceDir);
        },
      },
    });

    // Give the event loop a tick so worker 1 fails while worker 2 is still active.
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(existsSync(workspaceDir), true);
    releaseSecond();

    await assert.rejects(promise, { message: "first worker failed" });
    assert.equal(started.length, 2);
    assert.equal(secondSawWorkspaceAfterFirstFailed, true);
    assert.equal(existsSync(workspaceDir), false);
  });

  it("parseGroups and single group dispatch", () => {
    assert.deepEqual(parseGroups(null), [...PROBE_GROUPS]);
    assert.deepEqual(parseGroups("all"), [...PROBE_GROUPS]);
    assert.deepEqual(parseGroups("tx,core"), ["core", "tx"]);
    for (const bad of ["bogus", "core,,rx", ","]) {
      assert.throws(() => parseGroups(bad));
    }
  });

  it("missing nb-samples fails rx with all other reports present", async t => {
    const tmp = mkdtempSync(join(tmpdir(), "dsp-nb-"));
    t.after(() => rmSync(tmp, { recursive: true, force: true }));
    const rxReports = new Set(
      loadReportCatalog()
        .filter(row => row.group === "rx" && row.route === "check")
        .map(row => row.expected.source),
    );
    assert.ok(rxReports.has("nb-samples"));
    const otherReports = [...rxReports, ...GROUP_OUTPUTS.rx].filter(name => name !== "nb-samples");
    const calls: (readonly string[])[] = [];

    await assert.rejects(
      check(import.meta.filename, {
        groups: "rx",
        deps: {
          readDecoded: () => Buffer.from("synthetic"),
          privateParent: () => tmp,
          headless: () => "unused",
          stderr: () => {},
          runHeadless: cmd => {
            calls.push(cmd);
            const work = dirname(cmd[cmd.indexOf("C674xProbe.java") + 2]);
            for (const name of otherReports) writeFileSync(join(work, name), "");
          },
        },
      }),
      /missing report/,
    );

    assert.equal(calls.length, 1);
    assert.equal(calls[0].at(-2), "rx");
  });

  it("cwCosineTableBytes resolves by .cinit destination and rejects wrong address", () => {
    const curve = raisedCosineTable();
    curve[0] = -0.0;
    curve[1] = 1 / 4096;
    const payload = Buffer.alloc(396);
    curve.forEach((v, i) => payload.writeFloatLE(v, 4 * i));
    const firstHeader = Buffer.alloc(8);
    firstHeader.writeUInt32LE(13416, 0);
    firstHeader.writeUInt32LE(0x11820000, 4);
    const first = Buffer.concat([firstHeader, Buffer.alloc(13416)]);

    const section = (address: number) => {
      const hdr = Buffer.alloc(8);
      hdr.writeUInt32LE(396, 0);
      hdr.writeUInt32LE(address, 4);
      return Buffer.concat([Buffer.alloc(0x17400), first, hdr, payload, Buffer.alloc(8)]);
    };

    const decoded = section(0x11831aa0);
    const extracted = cwCosineTableBytes(decoded);
    assert.deepEqual(extracted, payload);
    const table = Array.from({ length: 99 }, (_, i) => extracted.readFloatLE(4 * i));
    assert.deepEqual(table, curve);
    assert.equal(gainSamples(2, true, table)[1], 1 / 8192);
    assert.notEqual(gainSamples(2, true)[1], 1 / 8192);
    assert.deepEqual(gainSamples(1, true, table), gainSamples(1, true));
    assert.throws(() => gainSamples(2, true, table.slice(0, -1)), /99 CW/);
    assert.throws(() => cwCosineTableBytes(section(0x11831c30)), /Missing CW/);
  });
});
