/** Negative controls for local candidate packaging; no firmware is required. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { crc32 } from "node:zlib";
import * as v from "../tools/voltmeter.ts";

function makeTempDir(t: TestContext): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "ft891-voltmeter-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

test("CLI separates build-only and output modes", async t => {
  const root = makeTempDir(t);
  const cases: Array<[string[], string]> = [
    [[], "supply the stock ZIP"],
    [["archive.zip"], "supply the stock ZIP"],
    [["archive.zip", "new-dir", "--source-only"], "does not accept a stock ZIP"],
  ];
  for (const [args, reason] of cases) {
    await t.test(args.join(" ") || "<empty>", () => {
      const proc = spawnSync(
        process.execPath,
        [join(v.ROOT, "tools/voltmeter.ts"), root, ...args],
        { encoding: "utf8" },
      );
      assert.equal(proc.status, 2, proc.stderr);
      assert.ok(proc.stderr.includes(reason), proc.stderr);
    });
  }
});

test("won't replace existing output", async t => {
  const root = makeTempDir(t);
  const out = join(root, "existing");
  mkdirSync(out);
  const sentinel = join(out, "keep");
  writeFileSync(sentinel, Buffer.from("keep"));
  await assert.rejects(() => v.prepare(root, join(root, "missing"), out, null), /new output/);
  assert.deepEqual(readFileSync(sentinel), Buffer.from("keep"));
});

test("no output in git", async t => {
  const root = makeTempDir(t);
  const init = spawnSync("git", ["init", "-q", root], { encoding: "utf8" });
  assert.equal(init.status, 0, init.stderr);
  await assert.rejects(
    () => v.prepare(root, join(root, "missing"), join(root, "out"), null),
    /outside any Git/,
  );
});

test("worktree marker and git diagnostic fail closed", async t => {
  const root = makeTempDir(t);
  const nested = join(root, "linked", "output");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, "linked", ".git"), "gitdir: elsewhere", "utf8");
  await assert.rejects(
    () => v.prepare(root, join(root, "missing"), join(nested, "run"), null),
    /outside any Git/,
  );
  await assert.rejects(
    () =>
      v.prepare(root, join(root, "missing"), join(root, "new"), null, {
        runGit: () => ({ status: 128, stderr: "fatal: cannot access repository" }),
      }),
    /could not verify/,
  );
  assert.equal(existsSync(join(root, "new")), false);
});

test("verifier checked even if patch data is unchanged", t => {
  const root = makeTempDir(t);
  const data: Record<string, Buffer> = {
    tool: Buffer.from("reference program"),
    patch: Buffer.from("unchanged metadata"),
  };
  const manifest = join(root, "manifest");
  writeFileSync(
    manifest,
    Object.entries(data)
      .map(([n, b]) => `${createHash("sha256").update(b).digest("hex")}  ${n}\n`)
      .join(""),
    "utf8",
  );
  data.tool = Buffer.from("unexpected program");

  const readBlob = (cmd: readonly string[]): Buffer => {
    assert.ok(cmd.includes("--no-replace-objects"));
    const spec = cmd[cmd.length - 1];
    return data[spec.split(":").pop()!];
  };

  assert.throws(
    () => v.sourceTree(root, join(root, "work"), { digestsPath: manifest, readBlob }),
    /source SHA-256 mismatch/,
  );
  assert.equal(existsSync(join(root, "work", "tool")), false);
});

test("unknown ZIP stops before compilation", async t => {
  const root = makeTempDir(t);
  const p = join(root, "FT-891_Firmware_Update_2022_12.zip");
  writeFileSync(p, buildZip([{ name: "AH065_M_V0110.SFL", data: Buffer.from("synthetic") }]));
  let built = false;
  await assert.rejects(
    () =>
      v.prepare(root, p, join(root, "out"), null, {
        sourceTreeFn() {
          built = true;
        },
      }),
    /stock/,
  );
  assert.equal(built, false);
  assert.equal(existsSync(join(root, "out")), false);
});

test("only a unique identical compiler result can be packaged", () => {
  const blob = Buffer.from("original fixture");
  const regions: v.ReleaseRegion[] = [
    { hex: blob.toString("hex").toUpperCase() },
    { hex: "00" },
  ];
  const info = v.bindReleaseRegion(regions, blob);
  assert.equal(regions[0].hex, blob.toString("hex"));
  assert.equal(info.bytes, blob.length);
  assert.equal(info.sha256, createHash("sha256").update(blob).digest("hex"));
  for (const bad of [
    Buffer.alloc(0),
    Buffer.concat([blob.subarray(0, blob.length - 1), Buffer.from("x")]),
  ]) {
    assert.throws(() => v.bindReleaseRegion(regions, bad), /unique/);
  }
  assert.throws(() => v.bindReleaseRegion([...regions, regions[0]], blob), /unique/);
});

test("same-size one-byte change fails", t => {
  const root = makeTempDir(t);
  const f = join(root, "demo");
  const expected = createHash("sha256").update("synthetic").digest("hex");
  writeFileSync(f, "synthetic");
  assert.equal(v.checked(f, expected), expected);
  writeFileSync(f, "synthetiC");
  assert.throws(() => v.checked(f, expected), /mismatch/);
});
