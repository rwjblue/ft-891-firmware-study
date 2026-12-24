/** Verify atomic directory rename (renameatx_np / renameat2) and negative controls. */

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renameDirectory } from "../tools/localfiles.ts";

function makeTempDir(t: { after: (fn: () => void) => void }, prefix = "ft891-localfiles-"): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("renameDirectory publishes a new directory atomically with noreplace", t => {
  const root = makeTempDir(t);
  const staging = join(root, "tmp-stage", "ready");
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(staging, "ok.txt"), "hello\n", "utf8");

  renameDirectory(root, "tmp-stage/ready", "published");
  assert.equal(existsSync(staging), false);
  assert.equal(readFileSync(join(root, "published", "ok.txt"), "utf8"), "hello\n");
});

test("renameDirectory refuses collisions with existing dir, file, or dangling symlink", t => {
  const root = makeTempDir(t);
  const src = join(root, "src");
  mkdirSync(src);
  writeFileSync(join(src, "new.txt"), "new\n", "utf8");

  // Existing directory
  const existingDir = join(root, "existing-dir");
  mkdirSync(existingDir);
  writeFileSync(join(existingDir, "keep.txt"), "old\n", "utf8");
  assert.throws(
    () => renameDirectory(root, "src", "existing-dir"),
    (err: NodeJS.ErrnoException) => err.code === "EEXIST" && /existing output/.test(err.message),
  );
  assert.equal(readFileSync(join(existingDir, "keep.txt"), "utf8"), "old\n");
  assert.equal(existsSync(join(src, "new.txt")), true);

  // Existing regular file
  const existingFile = join(root, "existing-file");
  writeFileSync(existingFile, "file\n", "utf8");
  assert.throws(
    () => renameDirectory(root, "src", "existing-file"),
    (err: NodeJS.ErrnoException) => err.code === "EEXIST" && /existing output/.test(err.message),
  );
  assert.equal(readFileSync(existingFile, "utf8"), "file\n");

  // Existing dangling symlink
  const dangling = join(root, "dangling");
  symlinkSync(join(root, "nonexistent"), dangling);
  assert.throws(
    () => renameDirectory(root, "src", "dangling"),
    (err: NodeJS.ErrnoException) => err.code === "EEXIST" && /existing output/.test(err.message),
  );
  assert.equal(existsSync(join(src, "new.txt")), true);
});

test("renameDirectory exchanges two directories atomically", t => {
  const root = makeTempDir(t);
  const stage = join(root, ".stage", "board");
  const live = join(root, "MAIN-01-10");
  mkdirSync(stage, { recursive: true });
  mkdirSync(live);
  writeFileSync(join(stage, "version.txt"), "v2\n", "utf8");
  writeFileSync(join(live, "version.txt"), "v1\n", "utf8");

  renameDirectory(root, ".stage/board", "MAIN-01-10", { exchange: true });
  assert.equal(readFileSync(join(live, "version.txt"), "utf8"), "v2\n");
  assert.equal(readFileSync(join(stage, "version.txt"), "utf8"), "v1\n");
});

test("renameDirectory fails closed on symlinks at parent, source, or exchange target", t => {
  const root = makeTempDir(t);
  const realParent = join(root, "real");
  mkdirSync(realParent);
  const src = join(realParent, "src");
  mkdirSync(src);
  const linkParent = join(root, "link-parent");
  symlinkSync(realParent, linkParent, "dir");

  // Symlink parent refused via O_NOFOLLOW
  assert.throws(() => renameDirectory(linkParent, "src", "dst"));
  assert.equal(existsSync(join(realParent, "dst")), false);

  // Symlink source refused
  const srcLink = join(realParent, "src-link");
  symlinkSync(src, srcLink, "dir");
  assert.throws(() => renameDirectory(realParent, "src-link", "dst"));
  assert.equal(existsSync(join(realParent, "dst")), false);

  // Symlink target refused on exchange
  const targetLink = join(realParent, "target-link");
  symlinkSync(src, targetLink, "dir");
  assert.throws(() => renameDirectory(realParent, "src", "target-link", { exchange: true }));

  // Non-directory source refused
  writeFileSync(join(realParent, "file-src"), "x", "utf8");
  assert.throws(() => renameDirectory(realParent, "file-src", "dst"));
});

test("renameDirectory rejects path traversal, absolute paths, and multi-component targets", t => {
  const root = makeTempDir(t);
  assert.throws(() => renameDirectory(root, "../escape", "dst"), /invalid source path/);
  assert.throws(() => renameDirectory(root, "/abs/path", "dst"), /invalid source path/);
  assert.throws(() => renameDirectory(root, "a/./b", "dst"), /invalid source path/);
  assert.throws(() => renameDirectory(root, "src", "sub/dst"), /invalid target name/);
  assert.throws(() => renameDirectory(root, "src", ".."), /invalid target name/);
  assert.throws(() => renameDirectory(root, "src", "."), /invalid target name/);
});
