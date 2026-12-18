import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { publicationWriterRef, withPublicationWriter } from "../tools/publication-writer.ts";

function remoteFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-writer-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "origin.git");
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
  git("init", "--bare", "--quiet", "--template=", remote);
  const inRemote = (...args: string[]) => git(`--git-dir=${remote}`, ...args);
  const log: string[] = [];
  const options = { remote, log: (line: string) => log.push(line) };
  const claims = () => inRemote("for-each-ref", "--format=%(objectname) %(refname)");
  const owner = () => inRemote("rev-parse", publicationWriterRef);
  return { root, remote, inRemote, log, options, claims, owner };
}

test("publication writer excludes prepare, merge and collapse across independent local scratch repos", t => {
  const f = remoteFixture(t);
  let first: string;
  withPublicationWriter("prepare", false, () => {
    first = f.owner();
    assert.match(first, /^[a-f0-9]{40}$/);
    assert.equal(f.claims(), `${first} ${publicationWriterRef}`);
    for (const task of ["prepare", "merge", "collapse"] as const) {
      assert.throws(() => withPublicationWriter(task, false, () => assert.fail("contender ran"), f.options),
        /could not be acquired.*No batch operation ran/s);
      assert.equal(f.owner(), first);
    }
    // Read-only operations can proceed while a different host owns the writer.
    for (const task of ["prepare", "merge", "collapse"] as const) {
      withPublicationWriter(task, true, () => assert.equal(f.owner(), first), f.options);
    }
  }, f.options);
  assert.equal(f.claims(), "");
  withPublicationWriter("prepare", false, () => assert.notEqual(f.owner(), first), f.options);
  assert.equal(f.claims(), "");
});

test("publication dry run never claims a ref and claim failure never runs the operation", t => {
  const f = remoteFixture(t);
  const missing = { ...f.options, remote: join(f.root, "missing.git") };
  assert.equal(withPublicationWriter("prepare", true, () => "preview", missing), "preview");
  assert.equal(f.log.length, 0);
  assert.throws(() => withPublicationWriter("prepare", false, () => assert.fail("operation ran without acknowledgement"), missing),
    /could not be acquired.*No batch operation ran/s);
  assert.equal(f.claims(), "");
});

test("publication writer releases a preflight failure or confirmed settlement, but retains uncertain writes", t => {
  const f = remoteFixture(t);
  assert.throws(() => withPublicationWriter("prepare", false, () => { throw new Error("signing-required"); }, f.options), /signing-required/);
  assert.equal(f.claims(), "");
  withPublicationWriter("collapse", false, guard => {
    guard.requireRecovery();
    guard.confirmSettled();
  }, f.options);
  assert.equal(f.claims(), "");
  assert.throws(() => withPublicationWriter("collapse", false, guard => {
    guard.requireRecovery();
    throw new Error("connection lost after write request");
  }, f.options), /connection lost/);
  assert.match(f.log.at(-1)!, new RegExp(`retained ${publicationWriterRef} at ${f.owner()}`));
  assert.throws(() => withPublicationWriter("merge", false, () => assert.fail("uncertain claim was bypassed"), f.options), /could not be acquired/);
});

test("publication writer fails closed on unconfirmed release and cannot delete a replaced claim", t => {
  const f = remoteFixture(t);
  f.inRemote("config", "receive.denyDeletes", "true");
  assert.throws(() => withPublicationWriter("merge", false, () => {}, f.options), /Could not confirm release/);
  const retained = f.owner();
  f.inRemote("config", "--unset", "receive.denyDeletes");
  f.inRemote("update-ref", "-d", publicationWriterRef, retained);
  assert.throws(() => withPublicationWriter("merge", false, () => {
    f.inRemote("update-ref", publicationWriterRef, retained, f.owner());
  }, f.options), /Could not confirm release.*Inspect the exact claim/s);
  assert.equal(f.owner(), retained);
});

test("publication writer does not release or run when acknowledgement of a created claim is lost", t => {
  const f = remoteFixture(t);
  const bin = join(f.root, "bin");
  mkdirSync(bin);
  const path = process.env.PATH!;
  const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim().replaceAll("'", "'\\''");
  // Execute the real push to the fixture, then simulate a transport failure before reporting success.
  writeFileSync(join(bin, "git"), `#!/bin/sh\ngit='${realGit}'\nfor arg do\n  if [ "$arg" = "push" ]; then\n    "$git" "$@" >/dev/null || exit $?\n    exit 1\n  fi\ndone\nexec "$git" "$@"\n`, { mode: 0o755 });
  try {
    process.env.PATH = `${bin}:${path}`;
    assert.throws(() => withPublicationWriter("prepare", false, () => assert.fail("unconfirmed operation ran"), f.options),
      /could not be acquired.*No batch operation ran/s);
  } finally {
    process.env.PATH = path;
  }
  assert.equal(f.claims(), `${f.owner()} ${publicationWriterRef}`);
  assert.throws(() => withPublicationWriter("merge", false, () => assert.fail("unconfirmed claim was bypassed"), f.options), /could not be acquired/);
});

test("publication writer enforces non-empty explicit tokens and sanitizes credentialed push errors", t => {
  const f = remoteFixture(t);
  assert.throws(() => withPublicationWriter("prepare", false, () => assert.fail("empty token ran"), { ...f.options, token: "" }),
    /requires a non-empty token/);
  const missing = { ...f.options, remote: join(f.root, "missing.git"), token: "synthetic-app-token" };
  assert.throws(() => withPublicationWriter("prepare", false, () => assert.fail("missing remote ran"), missing), error => {
    const text = error instanceof Error ? error.message : String(error);
    assert.match(text, /could not be acquired: git push failed/);
    assert.doesNotMatch(text, /missing\.git|synthetic-app-token/);
    return true;
  });
});
