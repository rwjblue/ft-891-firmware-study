import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";

const root = resolve(import.meta.dirname, "..");
const cli = "tools/study-fram-diff.ts";
const task = join(root, "mise/tasks/study");
const usage = "usage: python -m ft891study fram-diff [-h] live backup";

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "study-fram-diff-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "node"));
  for (const file of [
    cli,
    "tools/study.ts",
    "tools/map-source.ts",
    "site/web/fram_backup.js",
    "site/web/fram_restore.js",
    "site/web/sha256.js",
  ]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    copyFileSync(join(root, file), join(cwd, file));
  }
  writeFileSync(join(cwd, "package.json"), '{"type":"module"}');
  const live = Buffer.alloc(32768);
  live.set([0xa5, 0x5a, 0xa5, 0x5a], 2);
  live[0x0006] = 0x00;
  live[0x0007] = 0x18;
  live[0x0137] = 0x42;

  function write(name: string, bytes: Uint8Array) {
    writeFileSync(join(cwd, name), bytes);
  }
  function run(args: string[], viaTask = false) {
    const executable = viaTask ? "/bin/bash" : join(bin, "node");
    const argv = viaTask ? [task, "fram-diff", ...args] : [cli, ...args];
    const result = spawnSync(executable, argv, {
      cwd,
      env: { PATH: bin, COLUMNS: "80" },
      encoding: "utf8",
      timeout: 5000,
    });
    assert.ifError(result.error);
    return result;
  }
  return { cwd, live, write, run };
}

test("fram-diff reports matching unit fingerprint, per-region counts and CAT deltas standalone", (t) => {
  const { live, write, run } = fixture(t);
  const backup = Buffer.from(live);
  backup[0x01fe] = 0x03; // CAT TOT/RTS
  backup[0x021b] = 0x02; // CAT RATE
  backup[0x5800] = 0x46; // mod arena
  write("live.bin", live);
  write("backup.bin", backup);

  const res = run(["live.bin", "backup.bin"], true);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, "");
  assert.match(res.stdout, /Unit fingerprint .*: MATCH/);
  assert.match(res.stdout, /CAT serial settings differ: 05-07\/05-08 CAT TOT\/RTS \(0x01fe\), 05-06 CAT RATE \(0x021b\)/);
  assert.match(res.stdout, /Restorable user data \(0x0150\.\.0x7fff\): 3 B \(3 SPW pairs\) differ/);
  assert.match(res.stdout, /protected\s+0x0000\.\.0x014f\s+0\/\s+336 B/);
  assert.match(res.stdout, /menus\s+0x01e6\.\.0x02ad\s+2\/\s+200 B/);
  assert.match(res.stdout, /mods\s+0x556a\.\.0x7fff\s+1\/10902 B/);
});

test("fram-diff flags unit fingerprint mismatch and enforces usage/validation", (t) => {
  const { live, write, run } = fixture(t);
  const otherUnit = Buffer.from(live);
  otherUnit[0x000a] = 0x99;
  write("live.bin", live);
  write("other.bin", otherUnit);

  const mismatch = run(["live.bin", "other.bin"]);
  assert.equal(mismatch.status, 0, mismatch.stderr);
  assert.match(mismatch.stdout, /MISMATCH \(jumpers 0\/2 B, alignment 1\/302 B; restore blocked\)/);

  const missingArg = run(["live.bin"]);
  assert.equal(missingArg.status, 2);
  assert.equal(
    missingArg.stderr,
    `${usage}\npython -m ft891study fram-diff: error: the following arguments are required: backup\n`
  );

  const badSig = Buffer.from(live);
  badSig[2] = 0;
  write("bad.bin", badSig);
  const invalid = run(["live.bin", "bad.bin"]);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, "study: bad alignment signature at 0x0002\n");
});
