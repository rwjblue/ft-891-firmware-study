import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

for (const name of ["test-node", "test-site"]) {
  test(`${name} explains missing setup before invoking npm`, t => {
    const cwd = mkdtempSync(join(tmpdir(), `${name}-`));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const task = join(import.meta.dirname, "../mise/tasks", name);
    const result = spawnSync("/bin/bash", [task], { cwd, env: { PATH: "" }, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /mise run setup first/);
  });
}

function misplacedTests(tools: string) {
  return globSync("**/*.test.ts", { cwd: tools, exclude: ["**/node_modules/**"] }).sort();
}

// Both the root glob and the standalone website runner load this suite.
test("no test is left in tools outside the tests glob", () => {
  assert.deepEqual(misplacedTests(join(import.meta.dirname, "../tools")), [], "Move tool tests to tests/");
});

test("tool test discovery finds direct and nested tests but skips dependencies and directory links", t => {
  const root = mkdtempSync(join(tmpdir(), "tool-tests-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const tools = join(root, "tools");
  for (const dir of ["node/node_modules/pkg", "node_modules/pkg"]) {
    mkdirSync(join(tools, dir), { recursive: true });
    writeFileSync(join(tools, dir, "dependency.test.ts"), "");
  }
  mkdirSync(join(root, "outside"));
  writeFileSync(join(root, "outside/linked.test.ts"), "");
  symlinkSync(join(root, "outside"), join(tools, "linked"), "dir");
  assert.deepEqual(misplacedTests(tools), []);
  writeFileSync(join(tools, "direct.test.ts"), "");
  writeFileSync(join(tools, "node/nested.test.ts"), "");
  assert.deepEqual(misplacedTests(tools), ["direct.test.ts", join("node", "nested.test.ts")]);
});
