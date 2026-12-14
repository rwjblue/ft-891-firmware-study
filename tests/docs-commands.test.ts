import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

// Like pathlib's *.md and rglob: include dotfiles, don't descend through directory links.
function* documents(dir: string): Generator<string> {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const page = join(dir, entry.name);
    if (entry.name.endsWith(".md") && entry.name !== "CHANGELOG.md") yield page;
    if (dir && entry.isDirectory()) yield* documents(page);
  }
}

function isFile(path: string) {
  return statSync(join(root, path), { throwIfNoEntry: false })?.isFile();
}

function checkCommands(page: string) {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(join(root, page)));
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
  for (const dir of ["", "docs", "sim", "tests/h8"]) {
    if (!statSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const page of documents(dir)) await t.test(page, () => checkCommands(page));
  }
});
