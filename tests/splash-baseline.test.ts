/** Exercise the bounded rebuild's rejection paths without firmware or an H8 tool. */

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SubprocessError } from "../tools/h8cc.ts";
import * as baseline from "../tools/splash/splashbaseline.ts";
import type { LayoutSpec } from "../tools/splash/splashcallsign.ts";
import * as proof from "../tools/splash/splashproof.ts";
import * as sim from "../tools/splash/splashsim.ts";

function findFilename(dir: string, filename: string): string[] {
  const hits: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) hits.push(...findFilename(full, filename));
    else if (entry.name === filename) hits.push(full);
  }
  return hits;
}

test("boundaries reject overlap, empty, or out-of-range spans", async t => {
  for (const spans of [
    [[0, 0]],
    [[-1, 1]],
    [[7, 2]],
    [
      [2, 2],
      [3, 1],
    ],
  ]) {
    await t.test(JSON.stringify(spans), () => {
      const layout: LayoutSpec = {};
      spans.forEach(([a, b], k) => {
        layout[String(k)] = [a, b, ""];
      });
      assert.throws(() => baseline.bounds(layout, 8), /out-of-range/);
    });
  }
});

test("decoded proof checks entire image and linked payload", async t => {
  const original = Buffer.from("abcdefgh");
  const decoded = Buffer.from("abXYefZh");
  const parts = {
    ".one": proof.makeSection(2, Buffer.from("XY")),
    ".two": proof.makeSection(6, Buffer.from("Z")),
  };
  const layout: LayoutSpec = Object.fromEntries(
    Object.entries(parts).map(([k, v]) => [k, [v.address, v.data.length, proof.digest(v.data)]]),
  );
  const rec = baseline.validateImage(original, decoded, parts, { layout });
  assert.deepEqual(
    rec.map(r => r.bytes_different_from_stock),
    [2, 1],
  );
  for (let offset = 0; offset < decoded.length; offset++) {
    await t.test(`flip byte ${offset}`, () => {
      const changed = Buffer.from(decoded);
      changed[offset] ^= 1;
      assert.throws(() => baseline.validateImage(original, changed, parts, { layout }));
    });
  }
  for (const wrong of [
    {},
    { ...parts, ".extra": proof.makeSection(5, Buffer.from("Z")) },
    { ...parts, ".one": proof.makeSection(3, Buffer.from("XY")) },
    { ...parts, ".one": proof.makeSection(2, Buffer.from("XZ")) },
  ]) {
    assert.throws(() => baseline.validateImage(original, decoded, wrong, { layout }));
  }
  assert.throws(() =>
    baseline.validateImage(original, Buffer.concat([decoded, Buffer.from("!")]), parts, { layout }),
  );
});

test("wrong board or revision before build", async t => {
  for (const [board, version, name] of [
    ["MAIN", "01-10", baseline.FILENAME],
    ["PANEL", "01-02", baseline.FILENAME],
    ["PANEL", "01-01", "not-panel.SFL"],
  ]) {
    await t.test(`${board}-${version}-${name}`, () => {
      assert.throws(() =>
        baseline.panelProfile({
          component: [{ board, version, name }],
        }),
      );
    });
  }
});

test("wrong decoded revision and failed link leave no wrapper", t => {
  const wrapped = Buffer.from("fictional wrapper");
  const profile: baseline.PanelProfile = {
    board: "PANEL",
    version: "01-01",
    name: baseline.FILENAME,
    bytes: wrapped.length,
    decoded_bytes: 7,
    decoded_sha256: proof.digest(Buffer.from("fiction")),
    sha256: proof.digest(wrapped),
  };
  const work = mkdtempSync(join(tmpdir(), "ft891-splash-baseline-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  assert.throws(
    () =>
      baseline.prepare(work, "", null, Buffer.from("wrong!!"), {
        panelProfileFn: () => profile,
        buildFn: () => {
          throw new assert.AssertionError({ message: "compiled" });
        },
      }),
    /stock PANEL image/,
  );
  writeFileSync(join(work, "panel.SFL"), wrapped);
  assert.throws(
    () =>
      baseline.prepare(work, "", null, Buffer.from("fiction"), {
        panelProfileFn: () => profile,
        metadataFn: () => ({ header: Buffer.alloc(0), values: {} }),
        buildFn: () => {
          throw new SubprocessError(["ld"], 1, null, "");
        },
      }),
    SubprocessError,
  );
  assert.deepEqual(findFilename(work, baseline.FILENAME), []);
});

test("PC probe requires trap at right boundary and normal off-path run", async t => {
  const obj = Object.create(sim.Fixture.prototype) as sim.Fixture;
  obj.sim = "test";
  obj.folder = ".";
  const full = Buffer.concat([Buffer.alloc(998 * 7), sim.MARKER]);

  const reply = (code: number, data: Buffer) => ({
    status: code,
    stdout: data,
    stderr: Buffer.from("program stopped with signal 5", "ascii"),
  });

  const success = [
    reply(5, full.subarray(0, 1996)),
    reply(5, full.subarray(0, 1996)),
    reply(5, full.subarray(0, 2994)),
    reply(37, full),
  ];

  const evaluate = (replies: typeof success) => {
    let idx = 0;
    obj.checkPcs("fiction.elf", full, {
      runFn: () => replies[idx++],
    });
  };

  evaluate(success);
  const badCases: Array<[number, ReturnType<typeof reply>]> = [
    [0, reply(37, full)],
    [1, reply(5, full.subarray(0, 1995))],
    [2, reply(5, full.subarray(0, 1996))],
    [3, reply(5, full)],
  ];
  for (const [idx, bad] of badCases) {
    await t.test(`bad probe ${idx}`, () => {
      assert.throws(() => evaluate(success.map((s, i) => (i === idx ? bad : s))));
    });
  }
});
