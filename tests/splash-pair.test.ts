/** Check the splash history policy with fictional commits and source files. */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import * as pair from "../tools/splash/splashpair.ts";

test("unrelated commits are listed unaudited", async t => {
  const cases: Array<Array<readonly [string, string, string]>> = [
    [["3", "0", "data/example.tsv"]],
    [["-", "-", "tests/ghidra/Example.java"]],
    [],
  ];
  for (const rows of cases) {
    await t.test(JSON.stringify(rows), () => {
      assert.deepEqual(pair.auditCommit("unrelated", "Another Author", "Notes", rows), {
        id: "unrelated",
        author: "Another Author",
        subject: "Notes",
        changed_paths: rows.length,
        audited: false,
      });
    });
  }
});

test("text input updates pass even with unrelated binary changes", async t => {
  for (const path of ["mise.lock", "data/voltmeter-source.sha256", "tools/splash/splashpair.ts"]) {
    await t.test(path, () => {
      const entry = pair.auditCommit("text", "Robert Jackson", "Update pins", [
        ["1", "1", path],
        ["-", "-", "docs/example.tsv"],
      ]);
      assert.equal(entry.audited, true);
      assert.equal(entry.changed_paths, 2);
    });
  }
});

test("binary change to an input is rejected", () => {
  // A historical path need not exist in the current checkout.
  assert.throws(
    () =>
      pair.auditCommit("binary", "Robert Jackson", "Remove old input", [
        ["-", "-", "c/old.c"],
      ]),
    /non-text/,
  );
});

test("input change from another author is rejected", () => {
  assert.throws(
    () =>
      pair.auditCommit("other", "Another Author", "Edit source", [
        ["2", "1", "c/example.c"],
      ]),
    /unexpected author/,
  );
});

test("audit uses the same root-relative globs as source hashing", async t => {
  const paths: Record<string, boolean> = {
    "c/example.c": true,
    "tools/splash/example.ts": true,
    "tests/h8/splash/example.s": true,
    "mise.sim.lock": true,
    "mise/tasks/panel-splash": true,
    "examples/c/example.c": false,
    "c/subdir/example.c": false,
    "tools/splash/subdir/example.ts": false,
    "examples/mise.sim.lock": false,
    "mise/tasks/test": false,
  };
  const work = mkdtempSync(join(tmpdir(), "ft891-splash-pair-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  for (const name of Object.keys(paths)) {
    const p = join(work, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, "example\n", "utf8");
  }
  const sources = pair.originalSources(work);
  assert.deepEqual(
    new Set(Object.keys(sources)),
    new Set(Object.entries(paths).filter(([, inc]) => inc).map(([n]) => n)),
  );
  for (const name of Object.keys(paths)) {
    await t.test(name, () => {
      const entry = pair.auditCommit("scope", "Robert Jackson", "Edit", [
        ["1", "0", name],
      ]);
      assert.equal(entry.audited, Object.hasOwn(sources, name));
    });
  }
});
