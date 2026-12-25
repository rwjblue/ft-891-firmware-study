/** Offline unit tests for `tools/ci-sim-acceptance.ts` and `syncSourceNodeModules`. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildNativeAcceptanceChecks,
  runChecksInParallel,
  verifyStockArchiveSha256,
} from "../tools/ci-sim-acceptance.ts";
import { syncSourceNodeModules } from "../tools/update-web-patches.ts";

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "ft891-ci-acceptance-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("ci-sim-acceptance", () => {
  it("verifies stock archive SHA-256 against data/stock-2022-12.toml and rejects mismatches", () => {
    withTempDir((tmp) => {
      const payload = Buffer.from("synthetic stock archive bytes");
      const digest = createHash("sha256").update(payload).digest("hex");
      mkdirSync(join(tmp, "data"));
      writeFileSync(join(tmp, "data", "stock-2022-12.toml"), `[archive]\nbytes = ${payload.length}\nsha256 = "${digest}"\n`);
      const zipPath = join(tmp, "stock.zip");
      writeFileSync(zipPath, payload);

      assert.equal(verifyStockArchiveSha256(zipPath, tmp), digest);

      writeFileSync(zipPath, Buffer.from("tampered archive bytes"));
      assert.throws(() => verifyStockArchiveSha256(zipPath, tmp), /SHA-256 mismatch/);
    });
  });

  it("constructs the expected native acceptance check matrix and preserves result order", async () => {
    const checks = buildNativeAcceptanceChecks("/tmp/runner");
    const names = checks.map((c) => c.name);
    assert.equal(checks.length, 18);
    assert.ok(names.includes("verify_preset_menu_cat_1"));
    assert.ok(names.includes("verify_preset_menu_cat_4"));
    assert.ok(names.includes("sim_script_stock"));
    assert.ok(names.includes("sim_script_bundled_stack"));
    assert.ok(names.includes("study_dsp_check_models"));
    assert.ok(checks.every((c) => !c.cmd[0].includes("python")));

    const results = await runChecksInParallel(checks.slice(0, 4), {
      workers: 2,
      runner: async (check) => ({
        name: check.name,
        exitCode: 0,
        elapsedSeconds: 0.1,
        stdout: check.name,
        stderr: "",
      }),
    });
    assert.deepEqual(
      results.map((r) => r.name),
      names.slice(0, 4),
    );
  });

  it("syncSourceNodeModules creates a gitignored real directory when package.json exists and cleans up otherwise", () => {
    withTempDir((tmp) => {
      const studyModules = join(tmp, "study-node-modules");
      mkdirSync(join(studyModules, "typescript", "bin"), { recursive: true });
      writeFileSync(join(studyModules, "typescript", "bin", "tsc"), "stub\n");

      const source = join(tmp, "patches");
      mkdirSync(source);
      execFileSync("git", ["init", "-q", "--template="], { cwd: source });
      writeFileSync(join(source, ".gitignore"), "node_modules/\n");

      // Without package.json, nothing is created.
      syncSourceNodeModules(source, studyModules);
      assert.equal(existsSync(join(source, "node_modules")), false);

      // With package.json, a real directory is created with symlinked entries and ignored by git.
      writeFileSync(join(source, "package.json"), '{"type":"module"}\n');
      syncSourceNodeModules(source, studyModules);
      assert.equal(lstatSync(join(source, "node_modules")).isDirectory(), true);
      assert.equal(existsSync(join(source, "node_modules", "typescript", "bin", "tsc")), true);
      const status = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
        cwd: source,
        encoding: "utf8",
      });
      assert.doesNotMatch(status, /node_modules/);

      // When checking out a commit without package.json, node_modules is removed cleanly.
      rmSync(join(source, "package.json"));
      syncSourceNodeModules(source, studyModules);
      assert.equal(existsSync(join(source, "node_modules")), false);
    });
  });
});
