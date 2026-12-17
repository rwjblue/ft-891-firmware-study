import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { documents, readDocument, root } from "./docs.ts";
import { unicode16Boundaries } from "./docs-unicode.ts";

function isFile(path: string) {
  return statSync(join(root, path), { throwIfNoEntry: false })?.isFile();
}

function commands(text: string) {
  // Python's \w includes Unicode letters and numbers. The spaces here are literal.
  return unicode16Boundaries(text).matchAll(/mise ((?:-E [\p{L}\p{N}_-]+ )*)run ([\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]+)*)( -- )?/gu);
}

function checkCommands(page: string) {
  for (const command of commands(readDocument(join(root, page)))) {
    const [invocation, envs, task, separator] = command;
    for (const [, env] of envs.matchAll(/-E ([^ ]+)/g)) {
      assert.ok(isFile(`mise.${env}.toml`), env);
    }
    assert.ok(isFile(`mise/tasks/${task.replaceAll(":", "/")}`), invocation);
    assert.equal(separator, undefined, `Pass flags directly: ${invocation}`);
  }
}

test("Unicode 16 word boundaries end task names without adding command spaces", () => {
  const text = "mise run missing\u088fx; mise run check\u{323b0}-- flag; mise -E é run 試_Ⅲ -- flag";
  assert.deepEqual([...commands(text)].map(match => match.slice(1)), [
    ["", "missing", undefined], ["", "check", undefined], ["-E é ", "試_Ⅲ", " -- "],
  ]);
  assert.deepEqual([...commands("mise -E h8\u088f run check; mise run \u088fcheck")], []);
});

test("namespaced mise tasks are recognized with their full names and separators", () => {
  assert.deepEqual([...commands("mise run publication:status --json; mise run publication:status -- --json")]
    .map(match => match.slice(1)), [["", "publication:status", undefined], ["", "publication:status", " -- "]]);
});

test("documented mise commands use existing environments and tasks and pass flags directly", async t => {
  for (const page of documents()) {
    if (basename(page) !== "CHANGELOG.md") await t.test(page, () => checkCommands(page));
  }
});
