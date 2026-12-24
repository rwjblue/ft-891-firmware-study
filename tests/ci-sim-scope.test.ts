import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, it } from "node:test";
import { classifySimScope, parseNulPaths } from "../tools/ci-sim-scope.ts";

const ROOT = join(import.meta.dirname, "..");

describe("classifySimScope", () => {
  it("fails closed on empty or unsafe path lists", () => {
    assert.deepEqual(classifySimScope([]), {
      runDsp: true,
      runNative: true,
      dspTrigger: "<empty changed-file list>",
      nativeTrigger: "<empty changed-file list>",
    });
    for (const bad of ["../outside.ts", "/abs/path.md", "docs\\win.md", "docs//dup.md", ""]) {
      const res = classifySimScope([bad]);
      assert.equal(res.runDsp, true, `expected dsp=true for ${JSON.stringify(bad)}`);
      assert.equal(res.runNative, true, `expected native=true for ${JSON.stringify(bad)}`);
    }
  });

  it("skips both heavy stock lanes for docs, site, changelog, and pure TS test/tool PRs", () => {
    const res = classifySimScope([
      "site/src/pages/index.astro",
      "docs/studies/operator-map.md",
      "README.md",
      "AGENTS.md",
      "CHANGELOG.development.md",
      "changelog/2026-12-13/example.toml",
      "tests/docs-commands.test.ts",
      "tests/dsp/fm-phase.test.ts",
      "tests/website-tests.ts",
      "tools/study-map.ts",
    ]);
    assert.deepEqual(res, {
      runDsp: false,
      runNative: false,
      dspTrigger: null,
      nativeTrigger: null,
    });
  });

  it("runs only native/WASM for browser, build, and DSP model-only CLI inputs", () => {
    for (const path of [
      "site/web/catalog.js",
      "site/web/patches/key-bus.patch.json",
      "sim/wasm/wasm_api.c",
      "sim/wasm/build_wasm.sh",
      "data/mods/menu-favorites.toml",
      "tools/build-mod-guides.ts",
      "tools/study-dsp-cinit.ts",
      "tools/study-dsp-models.ts",
      "tools/stock-main.ts",
      "tools/study-cw-width.ts",
    ]) {
      const res = classifySimScope([path]);
      assert.equal(res.runDsp, false, `expected dsp=false for ${path}`);
      assert.equal(res.runNative, true, `expected native=true for ${path}`);
      assert.equal(res.nativeTrigger, path);
    }
  });

  it("runs only DSP for Ghidra probe and isolated DSP model changes", () => {
    for (const path of [
      "tests/ghidra/C674xProbe.java",
      "tests/ghidra/C674xSysEmu.java",
      "tools/check_dsp_execution.py",
      "tools/check_dsp_sys_emu.py",
      "tools/check-dsp-routines.ts",
      "tools/dsp_rx_fm_af_model.py",
      "tests/test_dsp_rx_fm_af.py",
    ]) {
      const res = classifySimScope([path]);
      assert.equal(res.runDsp, true, `expected dsp=true for ${path}`);
      assert.equal(res.runNative, false, `expected native=false for ${path}`);
      assert.equal(res.dspTrigger, path);
    }
  });

  it("runs both lanes for shared firmware maps, core simulator, Python package, toolchain, and workflow changes", () => {
    for (const path of [
      "data/map/DSP-02-05/rx.tsv",
      "data/stock-2022-12.toml",
      "tools/study.ts",
      "tools/study-dsp.ts",
      "tools/study-dsp-image.ts",
      "tools/private-output.ts",
      "tools/firmware-map.ts",
      "tools/map-source.ts",
      "tools/toml.ts",
      "tools/dsp/cw-wave.ts",
      "tools/dsp/cinit-report.ts",
      "tools/dsp/words.ts",
      ".npmrc",
      "package.json",
      "package-lock.json",
      "sim/core/dsp_mock.c",
      "ft891study/dsp_models.py",
      "tests/test_dsp_models.py",
      "mise.toml",
      "mise.lock",
      "mise/tasks/study",
      ".github/workflows/check.yml",
      "tools/ci-sim-scope.ts",
      "unknown-new-root-file.txt",
    ]) {
      const res = classifySimScope([path]);
      assert.equal(res.runDsp, true, `expected dsp=true for ${path}`);
      assert.equal(res.runNative, true, `expected native=true for ${path}`);
    }
  });

  it("parses NUL-delimited stdin in CLI mode", () => {
    assert.deepEqual(parseNulPaths("docs/a.md\0site/b.astro\0"), ["docs/a.md", "site/b.astro"]);
    const proc = spawnSync(process.execPath, [join(ROOT, "tools/ci-sim-scope.ts")], {
      input: "tests/ghidra/C674xProbe.java\0changelog/2026-12-13/x.toml\0",
      encoding: "utf8",
    });
    assert.equal(proc.status, 0, proc.stderr);
    assert.equal(proc.stdout, "run_dsp=true\nrun_native=false\n");
  });
});
