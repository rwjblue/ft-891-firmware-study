/** Offline unit tests for `tools/scriptsim.ts` (declarative `.sim.toml` runner). */

import assert from "node:assert/strict";
import { globSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RadioSim, REPO_ROOT, type DspCmd } from "../tools/radiosim.ts";
import { loadScript, main, runScript } from "../tools/scriptsim.ts";
import {
  buildSyntheticDspDat,
  buildSyntheticDspUartWords,
  buildSyntheticPair,
} from "./radiosim-fixtures.ts";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "ft891-scriptsim-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("synthetic end-to-end script actions and assertions", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const script = {
    name: "synthetic full coverage",
    step: [
      { action: "boot", timeout_ms: 200, poll_ms: 10 },
      { action: "assert_dsp", link_ready: true, tx_active: false },
      { action: "assert_leds", rx: true, tx: false, raw: 0x80 },
      { action: "assert_main_ram", addr: 0xff2449, equals: 138, min: 130, max: 145 },
      { action: "assert_fram", addr: 0x0008, equals: 0xa5 },
      { action: "assert_lcd_region", rect: [0, 0, 1, 8], equals_pixels: 4 },
      { action: "snapshot_lcd", name: "boot_lcd" },
      { action: "assert_lcd_unchanged", against: "boot_lcd" },
      { action: "save_fram", name: "initial_fram" },
      { action: "assert_cat", cmd: "A;", equals: "B<" },
      { action: "cat", cmd: "X" },
      { action: "key_down", key: "F" },
      { action: "step_ms", ms: 5 },
      { action: "assert_panel_ram", addr: 0xff2101, equals: 0xfd },
      { action: "key_up", key: "F" },
      { action: "step_ms", ms: 5 },
      { action: "assert_panel_ram", addr: 0xff2101, equals: 0xff },
      { action: "key_tap", key: "A", hold_ms: 10, settle_ms: 10 },
      { action: "key_hold", key: "B", hold_ms: 20, settle_ms: 10 },
      {
        action: "key_chord",
        held_key: "F",
        second_key: "CLAR",
        pre_hold_ms: 10,
        chord_ms: 10,
        settle_ms: 10,
      },
      { action: "turn_main_dial", steps: 6, step_ms: 5 },
      { action: "assert_panel_ram", addr: 0xff2102, equals: 6 },
      { action: "turn_multi", detents: 2, step_ms: 5 },
      { action: "assert_panel_ram", addr: 0xff2103, equals: 0xf8 },
      { action: "set_meters", smeter: 0x55, vdd_adc: 0x90 },
      { action: "set_ptt", mic: true },
      { action: "set_ptt", mic: false },
      { action: "set_cw_key", dot: true, dash: false, tx_req: false },
      { action: "set_cw_key", dot: false, dash: false, tx_req: false },
      { action: "turn_enc3", steps: 2, step_ms: 5 },
      { action: "set_af_pot", value: 0x90 },
      { action: "set_fc50", attached: true, wait_ms: 10 },
      { action: "set_fc50_load", antenna_swr10: 32, matched_swr10: 11, tune_ms: 200 },
      {
        action: "assert_fc50",
        attached: true,
        wait_active: false,
        matched: false,
        max_swr10: 32,
      },
      { action: "set_fc50", attached: false },
      { action: "assert_fc50", attached: false },
      {
        action: "set_atas",
        attached: true,
        pos_um: 290000,
        min_swr10: 12,
        coast_ms: 45,
        overcurrent: false,
      },
      {
        action: "assert_atas",
        attached: true,
        motor_dir: 0,
        max_swr10: 12,
        overcurrent: false,
      },
      { action: "set_atas", attached: false },
      { action: "assert_atas", attached: false },
      { action: "set_wdt_timeout", main_ms: 0, panel_ms: 0 },
      {
        action: "assert_wdt",
        main_enabled: false,
        panel_enabled: false,
        main_overflows: 0,
        panel_overflows: 0,
      },
      { action: "load_fram", name: "initial_fram" },
      { action: "power_cycle" },
      { action: "boot", timeout_ms: 200, poll_ms: 10 },
      { action: "assert_main_ram", addr: 0xff2449, mask: 0xff, not_equals: 0 },
    ],
  };

  using sim = new RadioSim(mainImg, panelImg);
  const res = runScript(sim, script);
  assert.equal(res.passed, true, res.error ?? undefined);
  assert.equal(res.stepsRun, script.step.length);
  assert.equal(res.error, null);
});

test("assertion failure reports clear error", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const script = {
    name: "expected fail",
    step: [
      { action: "boot", timeout_ms: 200, poll_ms: 10 },
      { label: "check wrong VDD", action: "assert_main_ram", addr: 0xff2449, equals: 99 },
    ],
  };
  using sim = new RadioSim(mainImg, panelImg);
  const res = runScript(sim, script);
  assert.equal(res.passed, false);
  assert.equal(res.stepsRun, 1);
  assert.notEqual(res.error, null);
  assert.ok(res.error!.includes("check wrong VDD"));
  assert.ok(res.error!.includes("expected 0x63"));
});

test("CAT silent setter is an exact predicate", () => {
  let reply = "";
  const mockSim = {
    status: () => ({ simMs: 0 }),
    cat: () => reply,
    dspRtStatus: () => ({ attached: false }),
  } as unknown as RadioSim;
  const step = { action: "assert_cat", cmd: "SH0112;", equals: "" };
  assert.equal(runScript(mockSim, { step: [step] }).passed, true);
  reply = "?;";
  assert.equal(runScript(mockSim, { step: [step] }).passed, false);
  reply = "";
  for (const bad of [{ equals: false }, { startswith: "" }, { contains: "" }]) {
    const res = runScript(mockSim, { step: [{ ...step, ...bad }] });
    assert.ok(res.error?.includes("string"), `expected 'string' in ${res.error}`);
  }
});

test("DSP command windows", () => {
  const mark = { action: "snapshot_dsp", name: "before" };
  const check = {
    action: "assert_dsp_commands",
    since: "before",
    ops: [0x31, 0x34],
    equals: [
      [0x34, 513],
      [0x31, 7],
    ],
  };
  const width: DspCmd = { op: 0x34, lo: 1, hi: 2, arg: 513 };
  const mode: DspCmd = { op: 0x31, lo: 7, hi: 0, arg: 7 };
  const other: DspCmd = { op: 0x39, lo: 1, hi: 0, arg: 1 };

  const compare = (log: DspCmd[], count: number, changes: Record<string, unknown> = {}) => {
    let callIdx = 0;
    const summaries = [
      { cmdCount: 100, rxRebuildCount: 2 },
      { cmdCount: 100 + count, rxRebuildCount: 3 },
    ];
    const mockSim = {
      status: () => ({ simMs: 0 }),
      dspSummary: () => summaries[callIdx++],
      dspLog: () => log,
      dspRtStatus: () => ({ attached: false }),
    } as unknown as RadioSim;
    return runScript(mockSim, { step: [mark, { ...check, ...changes }] });
  };

  assert.equal(compare([mode, width, other, mode], 3, { rx_rebuilds: 1 }).passed, true);
  assert.ok(compare([width, mode], 2, { rx_rebuilds: 0 }).error?.includes("rebuilds"));
  assert.equal(compare([width, mode], 0, { equals: [] }).passed, true);
  assert.equal(compare([width, other], 1, { equals: [] }).passed, true);
  assert.equal(
    compare([...Array<DspCmd>(63).fill(width), mode], 64, {
      ops: [0x31],
      equals: [[0x31, 7]],
    }).passed,
    true,
  );
  for (const commands of [[mode, width], [width, width, mode], [mode], [width]]) {
    assert.ok(compare(commands, commands.length).error?.includes("got"));
  }
  for (const delta of [-1, 65]) {
    assert.ok(compare(Array<DspCmd>(64).fill(other), delta, { equals: [] }).error?.includes("incomplete"));
  }
  for (const ops of [[], [true], [-1], [128], "31"]) {
    assert.ok(compare([], 0, { ops }).error?.includes("7-bit"));
  }
  for (const bad of [null, [1], [[0x31]], [[0x30, 0]], [[0x31, false]], [[0x31, 65536]]]) {
    assert.ok(compare([], 0, { equals: bad }).error?.includes("pairs"));
  }

  using sim = new RadioSim();
  const res = runScript(sim, {
    step: [mark, { action: "power_cycle" }, { ...check, equals: [] }],
  });
  assert.ok(res.error?.includes("unknown DSP snapshot"));
});

test("boot timeout fails when readiness is not reached", () => {
  const idleRom = Buffer.alloc(0x1000, 0xff);
  idleRom.writeUInt32BE(0x000400, 0);
  Buffer.from([0x01, 0x80, 0x5a, 0x00, 0x04, 0x00]).copy(idleRom, 0x0400);

  using sim = new RadioSim(idleRom, idleRom);
  const res = runScript(sim, {
    name: "boot timeout",
    step: [{ action: "boot", timeout_ms: 20, poll_ms: 5 }],
  });
  assert.equal(res.passed, false);
  assert.ok(res.error?.includes("timed out"));

  const res2 = runScript(sim, {
    name: "bad poll",
    step: [{ action: "boot", timeout_ms: 20, poll_ms: 0 }],
  });
  assert.equal(res2.passed, false);
  assert.ok(res2.error?.includes("poll_ms must be > 0"));
});

test("CLI JSON output and checked-in example scripts parse cleanly", () => {
  const examples = globSync("*.sim.toml", { cwd: join(REPO_ROOT, "sim", "script", "examples") }).sort();
  assert.ok(examples.length > 0);
  for (const file of examples) {
    const parsed = loadScript(join(REPO_ROOT, "sim", "script", "examples", file));
    assert.ok(Array.isArray(parsed.step) && parsed.step.length > 0);
  }

  const [mainImg, panelImg] = buildSyntheticPair();
  withTempDir((td) => {
    const mp = join(td, "main.bin");
    const pp = join(td, "panel.bin");
    const sp = join(td, "tiny.sim.toml");
    writeFileSync(mp, mainImg);
    writeFileSync(pp, panelImg);
    writeFileSync(
      sp,
      'name = "cli smoke"\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n' +
        '[[step]]\naction = "assert_cat"\ncmd = "A;"\nstartswith = "B"\n',
      "utf8",
    );
    const lines: string[] = [];
    const rc = main(["--main", mp, "--panel", pp, "--script", sp, "--json"], {
      stdout: (s) => lines.push(s),
    });
    assert.equal(rc, 0);
    const payload = JSON.parse(lines.join("\n")) as {
      passed: boolean;
      scripts: Array<{ name: string }>;
    };
    assert.equal(payload.passed, true);
    assert.equal(payload.scripts[0].name, "cli smoke");
  });
});

test("multi-script reuses cold boot snapshot safely", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  withTempDir((td) => {
    const mp = join(td, "main.bin");
    const pp = join(td, "panel.bin");
    writeFileSync(mp, mainImg);
    writeFileSync(pp, panelImg);

    const s1 = join(td, "s1.sim.toml");
    writeFileSync(
      s1,
      'name = "first"\n' +
        '[[step]]\naction = "snapshot_dsp"\nname = "cold"\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n' +
        '[[step]]\naction = "set_fc50"\nattached = true\nwait_ms = 5\n' +
        '[[step]]\naction = "power_cycle"\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n',
      "utf8",
    );
    const s2 = join(td, "s2.sim.toml");
    writeFileSync(
      s2,
      'name = "second"\n' +
        '[[step]]\naction = "snapshot_dsp"\nname = "cold"\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n' +
        '[[step]]\naction = "assert_fc50"\nattached = false\n' +
        '[[step]]\naction = "assert_cat"\ncmd = "A;"\nstartswith = "B"\n',
      "utf8",
    );
    const s3 = join(td, "s3.sim.toml");
    writeFileSync(
      s3,
      'name = "pre_boot_mutated"\n' +
        '[[step]]\naction = "set_fc50"\nattached = true\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n' +
        '[[step]]\naction = "assert_fc50"\nattached = true\n',
      "utf8",
    );

    let bootCalls = 0;
    const realBoot = RadioSim.prototype.bootToOperating;
    RadioSim.prototype.bootToOperating = function (opts) {
      bootCalls++;
      return realBoot.call(this, opts);
    };
    const lines: string[] = [];
    try {
      const rc = main(
        ["--main", mp, "--panel", pp, "--script", s1, "--script", s2, "--script", s3, "--json"],
        { stdout: (s) => lines.push(s) },
      );
      assert.equal(rc, 0);
    } finally {
      RadioSim.prototype.bootToOperating = realBoot;
    }
    const payload = JSON.parse(lines.join("\n")) as { passed: boolean };
    assert.equal(payload.passed, true);
    assert.equal(bootCalls, 3);
  });
});

test("CLI Tri-MCU DSP and assert_dsp_rt", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const dspDat = buildSyntheticDspDat(buildSyntheticDspUartWords());
  withTempDir((td) => {
    const mp = join(td, "main.bin");
    const pp = join(td, "panel.bin");
    const dp = join(td, "dsp.dat");
    const sp = join(td, "tri.sim.toml");
    writeFileSync(mp, mainImg);
    writeFileSync(pp, panelImg);
    writeFileSync(dp, dspDat);
    writeFileSync(
      sp,
      'name = "tri-mcu synthetic"\n' +
        '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n' +
        '[[step]]\naction = "assert_dsp"\nlink_ready = true\n' +
        '[[step]]\naction = "assert_dsp_rt"\n' +
        "attached = true\n" +
        "uart_rx_min = 1\n" +
        "uart_tx_min = 2\n" +
        "emifa_writes_max = 0\n" +
        "audio_overruns_max = 0\n",
      "utf8",
    );
    const lines: string[] = [];
    const rc = main(
      ["--main", mp, "--panel", pp, "--dsp", dp, "--no-aot", "--script", sp, "--json"],
      { stdout: (s) => lines.push(s) },
    );
    assert.equal(rc, 0);
    const payload = JSON.parse(lines.join("\n")) as {
      passed: boolean;
      scripts: Array<{
        dsp_rt: {
          attached: boolean;
          emifa_writes: number;
          uart_rx_count: number;
          uart_tx_count: number;
        };
      }>;
    };
    assert.equal(payload.passed, true);
    const dspRt = payload.scripts[0].dsp_rt;
    assert.equal(dspRt.attached, true);
    assert.equal(dspRt.emifa_writes, 0);
    assert.ok(dspRt.uart_rx_count >= 1);
    assert.ok(dspRt.uart_tx_count >= 2);
  });
});

test("CLI Tri-MCU multi-script isolates external inputs and FRAM", () => {
  const [mainImg, panelImg] = buildSyntheticPair();
  const dspDat = buildSyntheticDspDat(buildSyntheticDspUartWords());
  withTempDir((td) => {
    const mp = join(td, "main.bin");
    const pp = join(td, "panel.bin");
    const dp = join(td, "dsp.dat");
    const s1 = join(td, "first.sim.toml");
    const s2 = join(td, "second.sim.toml");
    writeFileSync(mp, mainImg);
    writeFileSync(pp, panelImg);
    writeFileSync(dp, dspDat);
    writeFileSync(
      s1,
      'name = "tri-mcu script 1"\n' +
        '[[step]]\naction = "step_ms"\nms = 2\n' +
        '[[step]]\naction = "set_ptt"\nmic = true\n' +
        '[[step]]\naction = "assert_dsp_rt"\nattached = true\nuart_rx_min = 1\n',
      "utf8",
    );
    writeFileSync(
      s2,
      'name = "tri-mcu script 2"\n' +
        '[[step]]\naction = "assert_dsp_rt"\nattached = true\nuart_rx_min = 0\n' +
        '[[step]]\naction = "assert_fram"\naddr = 0x0010\nequals = 0xff\n' +
        '[[step]]\naction = "step_ms"\nms = 2\n' +
        '[[step]]\naction = "assert_dsp_rt"\nattached = true\nuart_rx_min = 1\nuart_tx_min = 2\n',
      "utf8",
    );

    const seenSims = new Set<RadioSim>();
    const seenStartCycles: number[] = [];
    const seenFramByte: number[] = [];
    const lines: string[] = [];
    const rc = main(
      [
        "--main",
        mp,
        "--panel",
        pp,
        "--dsp",
        dp,
        "--no-aot",
        "--script",
        s1,
        "--script",
        s2,
        "--json",
      ],
      {
        stdout: (s) => lines.push(s),
        runScriptFn: (sim, script, opts) => {
          seenSims.add(sim);
          seenStartCycles.push(sim.dspRtStatus().totalCycles);
          seenFramByte.push(sim.framBytes()[0x0010]);
          const res = runScript(sim, script, opts);
          if (seenSims.size === 1) {
            const dirty = Buffer.from(sim.framBytes());
            dirty[0x0010] = 0x42;
            sim.loadFram(dirty);
          }
          return res;
        },
      },
    );
    assert.equal(rc, 0, lines.join("\n"));
    const payload = JSON.parse(lines.join("\n")) as { passed: boolean };
    assert.equal(payload.passed, true);
    assert.equal(seenSims.size, 2);
    assert.deepEqual(seenStartCycles, [0, 0]);
    assert.deepEqual(seenFramByte, [0xff, 0xff]);
  });
});
