/** Exercise final delivery using only fictional bytes in private test directories. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import * as delivery from "../tools/splash/splashdelivery.ts";
import * as pair from "../tools/splash/splashpair.ts";
import * as proof from "../tools/splash/splashproof.ts";

function setupFixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-splash-delivery-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, "out");
  const files: Record<string, string> = {};
  const hashes: Record<string, readonly [string, string]> = {};
  const variants: Record<string, delivery.ReceiptVariant> = {};
  for (const k of ["baseline", "callsign"]) {
    files[k] = join(root, k);
    writeFileSync(files[k], Buffer.from(k, "utf8"));
    const d = proof.digest(Buffer.from(`${k}-decoded`, "utf8"));
    const s = proof.digest(Buffer.from(k, "utf8"));
    hashes[k] = [d, s];
    variants[k] = {
      decoded_sha256: d,
      sfl_sha256: s,
      installed_event_records: 364,
    };
  }
  const receipt: delivery.DeliveryReceipt = {
    two_fresh_builds: true,
    builds: [
      { variants: structuredClone(variants) },
      { variants: structuredClone(variants) },
    ],
  };
  return { root, out, files, hashes, receipt };
}

test("complete set is private and cannot replace an existing path", t => {
  const { out, files, hashes, receipt } = setupFixture(t);
  const sha = delivery.deliver(out, files, receipt, { hashes });
  assert.equal(proof.digest(readFileSync(join(out, "receipt.json"))), sha);
  assert.deepEqual(JSON.parse(readFileSync(join(out, "receipt.json"), "utf8")), receipt);
  assert.deepEqual(
    new Set(readdirSync(out)),
    new Set(["baseline", "callsign", "receipt.json"]),
  );
  for (const name of Object.keys(files)) {
    const f = join(out, name, delivery.baseline.FILENAME);
    assert.deepEqual(readFileSync(f), Buffer.from(name, "utf8"));
    assert.equal(statSync(f).mode & 0o077, 0);
  }
  assert.throws(() => delivery.deliver(out, files, receipt, { hashes }), /existing/);
});

test("no half pair or stage left on validation or rename failure", t => {
  const { root, out, files, hashes, receipt } = setupFixture(t);
  assert.throws(
    () => delivery.deliver(out, { baseline: files.baseline }, receipt, { hashes }),
    /partial/,
  );
  const mutations: Array<(v: delivery.ReceiptVariant) => void> = [
    v => { v.sfl_sha256 = "wrong"; },
    v => { v.installed_event_records = 363; },
  ];
  for (const mutate of mutations) {
    const modified = structuredClone(receipt);
    mutate(modified.builds![1].variants.callsign);
    const first = modified.builds![0].variants.callsign;
    assert.deepEqual([first.decoded_sha256, first.sfl_sha256], [...hashes.callsign]);
    assert.equal(first.installed_event_records, 364);
    assert.throws(
      () => delivery.deliver(out, files, modified, { hashes }),
      /both installed/,
    );
  }
  assert.throws(
    () =>
      delivery.deliver(out, files, receipt, {
        hashes,
        renameFn() {
          throw new Error("exclusive rename unavailable");
        },
      }),
    /exclusive rename unavailable/,
  );
  writeFileSync(files.callsign, Buffer.from("wrong"));
  assert.throws(() => delivery.deliver(out, files, receipt, { hashes }), /changed/);
  assert.deepEqual(new Set(readdirSync(root)), new Set(["baseline", "callsign"]));
});

test("racing empty destination is not replaced", t => {
  const { out, files, hashes, receipt } = setupFixture(t);
  const other: number[] = [];
  assert.throws(
    () =>
      delivery.deliver(out, files, receipt, {
        hashes,
        renameFn(parent, stage, name) {
          mkdirSync(out);
          other.push(statSync(out).ino);
          delivery.renameDirectory(parent, stage, name);
        },
      }),
    err => err instanceof Error && (err as NodeJS.ErrnoException).code === "EEXIST",
  );
  assert.deepEqual(readdirSync(out), []);
  assert.equal(statSync(out).ino, other[0]);
});

test("checkout alias and dangling destination are refused", t => {
  const { root, out } = setupFixture(t);
  const link = join(root, "alias");
  const actual = join(root, "real");
  mkdirSync(actual);
  mkdirSync(join(actual, ".jj"));
  symlinkSync(actual, link, "dir");
  assert.throws(() => delivery.destination(join(link, "new")), /outside/);
  symlinkSync(join(root, "missing"), out);
  assert.throws(() => delivery.destination(out), /existing/);
  assert.ok(lstatSync(out, { throwIfNoEntry: false }) !== undefined);
});

test("both private arguments required before output", t => {
  const { out } = setupFixture(t);
  for (const args of [
    ["--out", out],
    ["--tools", "test", "--out", out],
  ]) {
    const proc = spawnSync(
      process.execPath,
      [join(pair.ROOT, "tools/splash/splashsim.ts"), ...args],
      { cwd: pair.ROOT, encoding: "utf8" },
    );
    assert.equal(proc.status, 2, proc.stderr);
    assert.equal(existsSync(out), false);
  }
});
