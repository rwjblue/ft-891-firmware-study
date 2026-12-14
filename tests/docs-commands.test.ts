import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { documents, readDocument, root } from "./docs.ts";

function isFile(path: string) {
  return statSync(join(root, path), { throwIfNoEntry: false })?.isFile();
}

function checkCommands(page: string) {
  const text = readDocument(join(root, page));
  // Python's \w includes Unicode letters and numbers. The spaces here are literal.
  for (const command of text.matchAll(/mise ((?:-E [\p{L}\p{N}_-]+ )*)run ([\p{L}\p{N}_-]+)( -- )?/gu)) {
    const [invocation, envs, task, separator] = command;
    for (const [, env] of envs.matchAll(/-E ([^ ]+)/g)) {
      assert.ok(isFile(`mise.${env}.toml`), env);
    }
    assert.ok(isFile(`mise/tasks/${task}`), invocation);
    assert.equal(separator, undefined, `Pass flags directly: ${invocation}`);
  }
}

test("documented mise commands use existing environments and tasks and pass flags directly", async t => {
  for (const page of documents()) {
    if (basename(page) !== "CHANGELOG.md") await t.test(page, () => checkCommands(page));
  }
});
