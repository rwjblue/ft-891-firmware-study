/** The frame protocol uses synthetic data here. Never print a private framebuffer. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadStockProfile } from "../tools/firmware-map.ts";
import * as sim from "../tools/splash/splashsim.ts";
import { parseToml } from "../tools/toml.ts";

test("inventory counts unique identified stock code", () => {
  const reconstruction = parseToml(
    readFileSync(join(sim.ROOT, "data/reconstruction.toml"), "utf8"),
  ) as {
    subsystem: Array<{
      name: string;
      decoded_sha256: string;
      stock_executable_bytes_studied: number;
      routines: Array<{ ranges: Array<[number, number]>; stock_bytes: number }>;
    }>;
  };
  const matches = reconstruction.subsystem.filter(s => s.name === "startup display");
  assert.equal(matches.length, 1);
  const entry = matches[0];
  const profile = loadStockProfile(sim.ROOT) as {
    component: Array<{ board: string; decoded_sha256: string; decoded_bytes: number }>;
  };
  const board = profile.component.find(c => c.board === "PANEL")!;
  assert.equal(entry.decoded_sha256, board.decoded_sha256);
  const unique = new Set<number>();
  for (const routine of entry.routines) {
    assert.ok(
      routine.ranges.every(([a, b]) => 0 <= a && a < b && b <= board.decoded_bytes),
    );
    const covered = new Set<number>();
    for (const [a, b] of routine.ranges) {
      for (let off = a; off < b; off++) covered.add(off);
    }
    assert.equal(covered.size, routine.stock_bytes);
    for (const off of covered) unique.add(off);
  }
  assert.equal(unique.size, entry.stock_executable_bytes_studied);
});

test("pages and lower glyph row", () => {
  const art = Buffer.alloc(184);
  for (let i = 0; i < 92; i++) {
    art[2 * i] = 0x01;
    art[2 * i + 1] = 0x80;
  }
  const baseline = sim.expected(art, false);
  let ones = 0;
  for (const b of baseline) if (b === 0x01) ones++;
  assert.equal(ones, 92);
  assert.equal(baseline[354], 0x80);
  assert.equal(baseline[605], 0x01);
  const custom = sim.expected(art, true);
  assert.deepEqual(custom.subarray(0, 640), baseline.subarray(0, 640));
  assert.equal(custom[865], 1); // bottom-left of N at pixel (65,40)
  assert.equal(custom[864], 0);
  assert.equal(custom[870], 0); // first gutter
  assert.throws(() => sim.expected(art.subarray(0, art.length - 1), true));
});

test("event parser rejects false success and truncation", async t => {
  const cases: Array<[number, Buffer]> = [
    [0, sim.MARKER],
    [37, Buffer.alloc(0)],
    [37, Buffer.concat([Buffer.from("x"), sim.MARKER])],
    [37, Buffer.concat([Buffer.alloc(998 * 3), sim.MARKER])],
  ];
  for (const [rc, payload] of cases) {
    await t.test(`rc=${rc},size=${payload.length}`, () => {
      assert.throws(() => sim.events(rc, payload));
    });
  }
});

test("clean state does not mask a wrong glyph", () => {
  const art = Buffer.alloc(184);
  const start = Buffer.alloc(960, 0x85);
  const frame = Buffer.from(sim.expected(art, true));
  frame[865] ^= 1;

  const wronglyDrawn: sim.ModelRunFn = () => [
    { kind: sim.WATCH, regs: [], ccr: 0, state: 255, guards: sim.GUARDS, frame: start },
    {
      kind: sim.END,
      regs: [...sim.SEEDED, 0],
      ccr: 0,
      state: 254,
      guards: sim.GUARDS,
      frame,
    },
  ];

  assert.throws(
    () => sim.checkModel(wronglyDrawn, start, 255, art, true),
    /pixel specification/,
  );
});

test("sprite control cannot accept an inert vertical shift", () => {
  const art = Buffer.alloc(184);
  const inertShift: sim.SpriteRunner = {
    run(caseName, seed, state, a) {
      // Positive frames are right, but the zero-shift request is ignored.
      const frame = sim.expected(a, caseName !== "sprite_logo");
      return [
        {
          kind: sim.WATCH,
          regs: [],
          ccr: 0,
          state,
          guards: sim.GUARDS,
          frame: Buffer.from(seed),
        },
        {
          kind: sim.END,
          regs: [],
          ccr: 0,
          state: state & 0xfe,
          guards: sim.GUARDS,
          frame,
        },
      ];
    },
  };
  assert.throws(() => sim.checkNativeSprite(inertShift, art), /did not draw at row 32/);
});

test("stock ordinary boundary does not self-certify", async t => {
  const base = sim.expected(Buffer.alloc(184), false);
  const lettered = sim.expected(Buffer.alloc(184), true);
  const cases: Array<[readonly [number, number], RegExp]> = [
    [[0, 0], /neighboring bytes/],
    [[0x91, 0], /callsign pixels/],
  ];
  for (const [guards, reason] of cases) {
    await t.test(guards.join(","), () => {
      const e: sim.SplashEvent = {
        kind: sim.FLUSH,
        regs: [],
        ccr: 0,
        state: 0,
        guards,
        frame: lettered,
      };
      assert.throws(() => sim.checkOrdinary(e, base, lettered), reason);
    });
  }
});

test("bogus GIT_DIR cannot hide a bare repository", t => {
  const name = mkdtempSync(join(tmpdir(), "ft891-splash-bare-"));
  t.after(() => rmSync(name, { recursive: true, force: true }));
  const init = spawnSync("git", ["init", "-q", "--bare", name], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  const prevGitDir = process.env.GIT_DIR;
  process.env.GIT_DIR = `${name}/missing`;
  try {
    assert.throws(() => sim.safeTemp({ tempDir: name }), /outside Git/);
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
  }
});

test("refuse in-checkout scratch", t => {
  const root = mkdtempSync(join(tmpdir(), "ft891-splash-jj-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".jj"));
  assert.throws(() => sim.safeTemp({ tempDir: root }), /outside Git/);
});

test("ambiguous repository check is not permission", t => {
  const name = mkdtempSync(join(tmpdir(), "ft891-splash-ambig-"));
  t.after(() => rmSync(name, { recursive: true, force: true }));
  assert.throws(
    () =>
      sim.safeTemp({
        tempDir: name,
        runGit: () => ({
          status: 128,
          stderr: Buffer.from("fatal: not a git repository: '/missing'\n", "ascii"),
        }),
      }),
    /could not confirm/,
  );
});

test("wrong ZIP stops before decoder or compiler", async t => {
  const root = mkdtempSync(join(tmpdir(), "ft891-splash-zip-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bad = join(root, "not-stock");
  writeFileSync(bad, Buffer.from("not the stock update"));
  await assert.rejects(
    () =>
      sim.privatePanel(root, root, bad, {
        pinnedFileFn() {
          throw new assert.AssertionError({ message: "decoder used" });
        },
      }),
    /exact December/,
  );
  assert.equal(existsSync(join(root, "panel.bin")), false);
});

test("reference decoder reports missing system python3 clearly", () => {
  const enoent = Object.assign(new Error("spawnSync python3 ENOENT"), { code: "ENOENT" });
  assert.throws(
    () => sim.assertReferenceDecoderResult({ status: null, error: enoent }),
    /requires a system python3 on PATH/,
  );
  assert.throws(
    () => sim.assertReferenceDecoderResult({ status: 1 }),
    /reference PANEL decode failed/,
  );
  assert.doesNotThrow(() => sim.assertReferenceDecoderResult({ status: 0 }));
});
