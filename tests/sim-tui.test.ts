/** Offline unit tests for `tools/sim-tui.ts` and `buildSimTui` (zero Yaesu firmware). */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { buildSimTui, type CargoSpawnFn } from "../tools/simbuild.ts";
import {
  SimTuiUsageError,
  buildRustTuiArgs,
  parseSimTuiArgs,
  runSimTui,
} from "../tools/sim-tui.ts";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "ft891-sim-tui-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("sim-tui CLI parsing and forwarding", () => {
  it("parses all flags including repeatable --patch and --flag=value syntax", () => {
    const parsed = parseSimTuiArgs([
      "--main",
      "/tmp/main.bin",
      "--panel=/tmp/panel.bin",
      "--dsp",
      "/tmp/dsp.dat",
      "--patch",
      "/tmp/p1.patch.json",
      "--patch=/tmp/p2",
      "--profile",
      "/tmp/profile.toml",
      "--fram=/tmp/state.fram",
      "--braille",
      "--no-aot",
      "--dsp-wav-in",
      "/tmp/in.wav",
      "--dsp-wav-out=/tmp/out.wav",
      "--dsp-fail-on-overrun",
      "--allow-dvs-flash",
      "--label=CUSTOM",
    ]);

    assert.deepEqual(parsed, {
      main: "/tmp/main.bin",
      panel: "/tmp/panel.bin",
      dsp: "/tmp/dsp.dat",
      patches: ["/tmp/p1.patch.json", "/tmp/p2"],
      profile: "/tmp/profile.toml",
      fram: "/tmp/state.fram",
      braille: true,
      noAot: true,
      dspWavIn: "/tmp/in.wav",
      dspWavOut: "/tmp/out.wav",
      dspFailOnOverrun: true,
      allowDvsFlash: true,
      label: "CUSTOM",
    });

    assert.deepEqual(
      buildRustTuiArgs(parsed, { mainPath: "/tmp/c_main.bin", panelPath: "/tmp/c_panel.bin", appliedCount: 2 }),
      [
        "--main",
        "/tmp/c_main.bin",
        "--panel",
        "/tmp/c_panel.bin",
        "--dsp",
        "/tmp/dsp.dat",
        "--no-aot",
        "--dsp-wav-in",
        "/tmp/in.wav",
        "--dsp-wav-out",
        "/tmp/out.wav",
        "--dsp-fail-on-overrun",
        "--allow-dvs-flash",
        "--fram",
        "/tmp/state.fram",
        "--braille",
        "--label",
        "CUSTOM",
      ],
    );
  });

  it("handles --help and rejects missing required or invalid flags", () => {
    for (const flag of ["-h", "--help"]) {
      let out = "";
      let err = "";
      const rc = runSimTui([flag], {
        stdout: (s) => {
          out += s;
        },
        stderr: (s) => {
          err += s;
        },
        buildBin: () => assert.fail("help must not build ft891-tui"),
      });
      assert.equal(rc, 0);
      assert.equal(err, "");
      assert.match(out, /--main <PATH>/);
      assert.match(out, /--patch <PATH>/);
      assert.match(out, /--dsp-wav-out <PATH>/);
    }

    assert.throws(
      () => parseSimTuiArgs(["--main", "m.bin"]),
      (err: unknown) => err instanceof SimTuiUsageError && err.exitCode === 2 && err.message.includes("--panel"),
    );
    assert.throws(
      () => parseSimTuiArgs(["--panel", "p.bin"]),
      (err: unknown) => err instanceof SimTuiUsageError && err.exitCode === 2 && err.message.includes("--main"),
    );
    assert.throws(
      () => parseSimTuiArgs(["--main", "m.bin", "--panel", "p.bin", "--unknown"]),
      (err: unknown) => err instanceof SimTuiUsageError && err.exitCode === 2 && err.message.includes("--unknown"),
    );
    assert.throws(
      () => parseSimTuiArgs(["--main", "m.bin", "--panel", "p.bin", "--braille=1"]),
      (err: unknown) => err instanceof SimTuiUsageError && err.exitCode === 2 && err.message.includes("does not take a value"),
    );
  });

  it("composes --patch stacks into a temporary directory, forwards to ft891-tui, and cleans up", () => {
    const mainImg = Buffer.alloc(0x100, 0xff);
    const panelImg = Buffer.alloc(0x100, 0xff);
    mainImg[0x10] = 0x11;

    withTempDir((td) => {
      const mp = join(td, "main.bin");
      const pp = join(td, "panel.bin");
      writeFileSync(mp, mainImg);
      writeFileSync(pp, panelImg);

      const mSha = createHash("sha256").update(mainImg).digest("hex");
      const pSha = createHash("sha256").update(panelImg).digest("hex");
      const prof = join(td, "profile.toml");
      writeFileSync(
        prof,
        `[[component]]\nboard = "MAIN"\nversion = "test"\n` +
          `name = "AH065_M_TEST.SFL"\ndecoded_bytes = ${mainImg.length}\ndecoded_sha256 = "${mSha}"\n\n` +
          `[[component]]\nboard = "PANEL"\nversion = "test"\n` +
          `name = "AH065_P_TEST.SFL"\ndecoded_bytes = ${panelImg.length}\ndecoded_sha256 = "${pSha}"\n`,
        "utf8",
      );
      const patchDir = join(td, "tiny-toml");
      mkdirSync(patchDir);
      writeFileSync(
        join(patchDir, "patch.toml"),
        `name = "Tiny TOML"\nversion = "1.0"\nnote = "synthetic test patch"\n\n` +
          `[target.main]\nrelease = "test"\n\n` +
          `[[target.main.bytes]]\naddress = 0x10\nhex = "22"\n`,
        "utf8",
      );

      let observedCmd = "";
      let observedArgs: string[] = [];
      let composedMainPath = "";
      let composedMainByte = -1;
      let composedPanelBytes: Buffer | null = null;

      const rc = runSimTui(
        ["--main", mp, "--panel", pp, "--dsp", join(td, "dsp.dat"), "--patch", patchDir, "--profile", prof, "--braille"],
        {
          buildBin: () => "/fake/bin/ft891-tui",
          spawn: (cmd, args, opts) => {
            observedCmd = cmd;
            observedArgs = [...args];
            assert.equal(opts.stdio, "inherit");
            composedMainPath = args[args.indexOf("--main") + 1];
            const composedPanelPath = args[args.indexOf("--panel") + 1];
            assert.notEqual(composedMainPath, mp);
            assert.notEqual(composedPanelPath, pp);
            composedMainByte = readFileSync(composedMainPath)[0x10];
            composedPanelBytes = readFileSync(composedPanelPath);
            return { status: 7, signal: null };
          },
        },
      );

      assert.equal(rc, 7);
      assert.equal(observedCmd, "/fake/bin/ft891-tui");
      assert.equal(composedMainByte, 0x22);
      assert.deepEqual(composedPanelBytes, panelImg);
      assert.ok(observedArgs.includes("--braille"));
      assert.equal(observedArgs[observedArgs.indexOf("--label") + 1], "PATCHED (1)+DSP");
      assert.equal(existsSync(dirname(composedMainPath)), false, "temporary composed dir must be cleaned up");
    });
  });

  it("passes stock images directly without writing temporary copies when no --patch is given", () => {
    let observedArgs: string[] = [];
    const rc = runSimTui(["--main", "/abs/main.bin", "--panel", "/abs/panel.bin", "--fram", "/abs/state.fram"], {
      buildBin: () => "/fake/bin/ft891-tui",
      spawn: (_cmd, args) => {
        observedArgs = [...args];
        return { status: 0, signal: null };
      },
    });
    assert.equal(rc, 0);
    assert.deepEqual(observedArgs, [
      "--main",
      "/abs/main.bin",
      "--panel",
      "/abs/panel.bin",
      "--fram",
      "/abs/state.fram",
    ]);
  });

  it("buildSimTui resolves the ft891-tui Cargo JSON binary artifact", () => {
    withTempDir((root) => {
      const simDir = join(root, "ft891-sim");
      mkdirSync(simDir);
      writeFileSync(join(simDir, "Cargo.toml"), "[workspace]\n", "utf8");
      const exeSuffix = process.platform === "win32" ? ".exe" : "";
      const expectedBin = resolve(root, `ft891-tui${exeSuffix}`);
      writeFileSync(expectedBin, "stub-tui", "utf8");

      const seen: string[][] = [];
      const fakeSpawn: CargoSpawnFn = (cmd, args) => {
        seen.push([cmd, ...args]);
        const msg = {
          reason: "compiler-artifact",
          target: { name: "ft891-tui", kind: ["bin"] },
          filenames: [expectedBin],
          executable: expectedBin,
        };
        return { status: 0, stdout: `${JSON.stringify(msg)}\n`, stderr: "" };
      };

      const prevBackend = process.env.FT891_SIM_BACKEND;
      const prevDir = process.env.FT891_SIM_DIR;
      process.env.FT891_SIM_BACKEND = "rust";
      process.env.FT891_SIM_DIR = simDir;
      try {
        assert.equal(buildSimTui({ spawn: fakeSpawn }), expectedBin);
      } finally {
        if (prevBackend === undefined) delete process.env.FT891_SIM_BACKEND;
        else process.env.FT891_SIM_BACKEND = prevBackend;
        if (prevDir === undefined) delete process.env.FT891_SIM_DIR;
        else process.env.FT891_SIM_DIR = prevDir;
      }

      assert.equal(seen.length, 1);
      assert.ok(seen[0].includes("ft891-sim-tui"));
      assert.ok(seen[0].includes("ft891-tui"));
    });
  });
});
