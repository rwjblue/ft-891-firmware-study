import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

for (const name of ["test-node", "test-site"]) {
  test(`${name} explains missing setup before invoking npm`, t => {
    const cwd = mkdtempSync(join(tmpdir(), `${name}-`));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const task = join(import.meta.dirname, "../../mise/tasks", name);
    const result = spawnSync("/bin/bash", [task], { cwd, env: { PATH: "" }, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /mise run setup first/);
  });
}
