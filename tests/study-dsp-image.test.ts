import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  symlinkSync, truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { decodeL2Image, formatSummary, parseBootTable } from "../tools/study-dsp-image.ts";

// Fictional sections in file order: high boundary, low boundary, adjacent to the low section.
const valid = Buffer.from([
  "34000000 ec070000 03008011",
  "04000000 fcff8311 01234567",
  "04000000 00008011 d38a7654",
  "04000000 04008011 10203040",
  "00000000",
].join(" ").replaceAll(" ", ""), "hex");
const flat = Buffer.concat([Buffer.from("d38a765410203040", "hex"), Buffer.alloc(262132), Buffer.from("01234567", "hex")]);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const summary = [
  "DSP boot table: 52 B, checksum=0x000007ec, entry=0x11800003",
  "Loaded sections: 3 (12/262,144 B of L2 RAM)",
  `Decoded L2 RAM SHA-256: ${digest(flat)}`,
  "Idx  File Off   L2 Address  End         Size",
  "  0  0x000014   0x1183fffc  0x1183ffff       4 (0x00004)",
  "  1  0x000020   0x11800000  0x11800003       4 (0x00004)",
  "  2  0x00002c   0x11800004  0x11800007       4 (0x00004)",
].join("\n");
const badStock = "expected stock DSP .dat (size and SHA-256 must match data/stock-2022-12.toml)";
const existing = "choose a new private output directory; refusing an existing path";
const checkout = "private files must be outside Git/jj";
const cannotConfirm = "could not confirm private directory is outside Git";
const root = resolve(import.meta.dirname, "..");

function withHeader(body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(body.length + 8);
  header.writeUInt32LE([...body].reduce((sum, byte) => sum + byte, 0), 4);
  return Buffer.concat([header, body]);
}

function boot(body: string): Buffer {
  return withHeader(Buffer.from(body.replaceAll(" ", ""), "hex"));
}

test("study DSP decodes fictional sections in file order into an exact zero-filled L2 image", () => {
  const raw = Buffer.from(valid);
  const { table, image } = decodeL2Image(raw);
  raw.fill(0); // The table retains its own payloads for the later audit.
  assert.deepEqual(table, {
    fileLength: 52, checksum: 0x7ec, entryPoint: 0x11800003, loadedBytes: 12,
    sections: [
      { index: 0, fileOffset: 20, address: 0x1183fffc, end: 0x11840000, size: 4, data: Buffer.from("01234567", "hex") },
      { index: 1, fileOffset: 32, address: 0x11800000, end: 0x11800004, size: 4, data: Buffer.from("d38a7654", "hex") },
      { index: 2, fileOffset: 44, address: 0x11800004, end: 0x11800008, size: 4, data: Buffer.from("10203040", "hex") },
    ],
  });
  assert.deepEqual(image, flat);
  assert.equal(formatSummary(table, image), summary);
});

test("study DSP rejects malformed headers, sections, terminators and entry points with specific diagnostics", () => {
  const badChecksum = Buffer.from(valid);
  badChecksum.writeUInt32LE(0xdeadbeef, 4);
  for (const [raw, message] of [
    [valid.subarray(0, 15), "DSP boot table is truncated"],
    [valid.subarray(0, -1), "DSP header length 52 does not match file size 51"],
    [badChecksum, "DSP checksum mismatch: header 0xdeadbeef, computed 0x000007ec"],
    [boot("00008011 00000000"), "DSP boot table contains no sections"],
    [boot("00008011 04000000 aa"), "truncated section header at offset 0xc"],
    [boot("00008011 ffffffff 00008011 aabbccdd"), "section 0 payload extends past end of file"],
    [boot("fcff7f11 04000000 fcff7f11 aabbccdd 00000000"), "section 0 at 0x117ffffc..0x11800000 lies outside C674x L2 RAM"],
    [boot("fcff8311 08000000 fcff8311 aabbccdd ffffffff 00000000"), "section 0 at 0x1183fffc..0x11840004 lies outside C674x L2 RAM"],
    [boot("fcffffff 04000000 fcffffff aabbccdd 00000000"), "section 0 at 0xfffffffc..0x100000000 lies outside C674x L2 RAM"],
    [boot("02008011 04000000 02008011 aabbccdd 00000000"), "section 0 at 0x11800002 (size 4) is not 4-byte aligned"],
    [boot("00008011 03000000 00008011 aabbcc 00000000"), "section 0 at 0x11800000 (size 3) is not 4-byte aligned"],
    [boot("04008011 04000000 04008011 aabbccdd 08000000 00008011 00000000 11111111 00000000"),
      "section 1 overlaps 0x11800004..0x11800008"],
    [boot("04008011 04000000 00008011 aabbccdd 00000000"), "entry point 0x11800004 does not fall inside any loaded section"],
    [boot("00008011 04000000 00008011 aabbccdd 000000"), "DSP boot table missing 0x00000000 terminator"],
    [withHeader(Buffer.concat([valid.subarray(8), Buffer.of(0)])), "unexpected 1 trailing bytes after terminator"],
  ] as const) {
    assert.throws(() => parseBootTable(raw), { message });
  }
});

function fixture(t: TestContext) {
  const temp = realpathSync.native(mkdtempSync(join(tmpdir(), "study-dsp-image-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const pkg = join(temp, "package");
  const inputs = join(temp, "inputs");
  const outputs = join(temp, "private output");
  for (const dir of [join(pkg, "tools"), join(pkg, "data"), join(inputs, "data"), outputs]) mkdirSync(dir, { recursive: true });
  for (const source of ["study-dsp-image", "private-output", "firmware-map", "map-source", "toml"]) {
    copyFileSync(join(root, `tools/${source}.ts`), join(pkg, `tools/${source}.ts`));
  }
  copyFileSync(join(root, "package.json"), join(pkg, "package.json"));
  symlinkSync(join(root, "node_modules"), join(pkg, "node_modules"));
  const profile = join(pkg, "data/stock-2022-12.toml");
  const dat = "AH065_V0205.dat";
  function setRaw(bytes: Buffer) {
    writeFileSync(join(inputs, dat), bytes);
    writeFileSync(profile, `[[component]]\nboard = "DSP"\nbytes = ${bytes.length}\nsha256 = "${digest(bytes)}"\n`);
  }
  setRaw(valid);
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  function run(target?: string, { env = {}, limited = false }: { env?: NodeJS.ProcessEnv; limited?: boolean } = {}) {
    const source = `import { summarizeStockDsp } from ${JSON.stringify(join(pkg, "tools/study-dsp-image.ts"))};
      if (process.env.DSP_TEST_UMASK) process.umask(0o777);
      try { console.log(summarizeStockDsp(...process.argv.slice(1))); }
      catch (error) { console.error(error.message); process.exitCode = 1; }`;
    const args = [process.execPath, "--input-type=module", "--eval", source, "--", dat, ...(target === undefined ? [] : [target])];
    const command = limited ? ["/bin/bash", "-c", 'ulimit -f 1 || exit 99; trap "" XFSZ; exec "$@"', "bash", ...args] : args;
    const result = spawnSync(command[0], command.slice(1), {
      cwd: inputs, env: { ...cleanEnv, ...env, NODE_OPTIONS: "" }, encoding: "utf8", timeout: 10000,
    });
    assert.ifError(result.error);
    return [result.status, result.stdout, result.stderr] as const;
  }
  function git(...args: string[]) {
    const result = spawnSync("git", args, { cwd: temp, env: cleanEnv, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
  }
  return { temp, inputs, outputs, profile, source: join(inputs, dat), setRaw, run, git };
}

test("study DSP uses only the code-relative raw size and SHA-256 pin before parsing or output", t => {
  const { inputs, outputs, profile, source, run } = fixture(t);
  const output = join(outputs, "l2.bin");
  assert.deepEqual(run(), [0, `${summary}\n`, ""]);
  assert.deepEqual(readdirSync(outputs), []);

  const wrongHash = Buffer.from(valid);
  wrongHash[0] ^= 1; // Would also fail parsing, if the raw gate were skipped.
  for (const bytes of [valid.subarray(0, -1), Buffer.concat([valid, Buffer.of(0)]), wrongHash]) {
    writeFileSync(source, bytes);
    assert.deepEqual(run(output), [1, "", `${badStock}\n`]);
  }
  truncateSync(source, 0x2_0000_0000); // Sparse; a whole-file read would exceed Node's readFile limit.
  assert.deepEqual(run(output), [1, "", `${badStock}\n`]);

  copyFileSync(profile, join(inputs, "data/stock-2022-12.toml"));
  copyFileSync(join(root, "data/stock-2022-12.toml"), profile);
  writeFileSync(source, valid);
  assert.deepEqual(run(output), [1, "", `${badStock}\n`]);
  writeFileSync(source, Buffer.alloc(124260)); // A fictional .dat with the exact stock name and size still fails.
  assert.deepEqual(run(output), [1, "", `${badStock}\n`]);
  assert.deepEqual(readdirSync(outputs), []);
});

test("study DSP writes exact private bytes to the physical parent without clobbering", t => {
  const { inputs, outputs, run } = fixture(t);
  const leaf = "decoded L2.bin";
  const output = join(outputs, leaf);
  symlinkSync(outputs, join(inputs, "output alias"));
  const alias = `output alias/${leaf}`;
  assert.deepEqual(run(alias, { env: { DSP_TEST_UMASK: "1" } }), [0, `${summary}\nWrote 262,144 B decoded L2 RAM image to ${output}\n`, ""]);
  assert.deepEqual(readFileSync(output), flat);
  assert.equal(statSync(output).mode & 0o777, 0o600);
  assert.deepEqual(run(alias), [1, "", `${existing}\n`]);
  const missing = join(outputs, "not created");
  const dangling = join(outputs, "dangling.bin");
  symlinkSync(missing, dangling);
  assert.deepEqual(run(dangling), [1, "", `${existing}\n`]);
  assert.match(run(join(missing, leaf))[2], /^ENOENT:/);
  assert.deepEqual(readdirSync(outputs).sort(), ["dangling.bin", leaf]);
  assert.deepEqual(readFileSync(output), flat);
});

test("study DSP refuses checkout markers, symlink escapes and unmarked Git worktrees", t => {
  const { temp, inputs, outputs, run, git } = fixture(t);
  const marked = join(temp, "marked");
  const inside = join(marked, "inside");
  mkdirSync(inside, { recursive: true });
  symlinkSync(inside, join(inputs, "into-marked"));
  for (const marker of [".git", ".jj"]) {
    // A dangling marker is still a filesystem entry.
    const path = join(marked, marker);
    symlinkSync(join(temp, "missing"), path);
    assert.deepEqual(run("into-marked/new.bin"), [1, "", `${checkout}\n`]);
    assert.deepEqual(run("into-marked/../new.bin"), [1, "", `${checkout}\n`]);
    rmSync(path);
  }
  assert.deepEqual(readdirSync(inside), []);
  assert.deepEqual(readdirSync(marked), ["inside"]);

  const output = join(outputs, "new.bin");
  const metadata = join(temp, "git-metadata");
  git("init", "--bare", "--quiet", metadata);
  const bareChild = join(metadata, "child");
  mkdirSync(bareChild);
  assert.deepEqual(run(join(bareChild, "new.bin"), { env: { GIT_CEILING_DIRECTORIES: metadata } }), [1, "", `${cannotConfirm}\n`]);
  assert.deepEqual(readdirSync(bareChild), []);
  git(`--git-dir=${metadata}`, "config", "core.bare", "false");
  git(`--git-dir=${metadata}`, "config", "core.worktree", outputs);
  for (const env of [{ GIT_WORK_TREE: outputs }, { GIT_DIR: metadata }]) {
    assert.deepEqual(run(output, { env }), [1, "", `${checkout}\n`]);
    assert.deepEqual(readdirSync(outputs), []);
  }
});

test("study DSP fails closed on an unexpected Git probe and cleans up a failed write", t => {
  const { temp, outputs, run, setRaw } = fixture(t);
  const output = join(outputs, "l2.bin");
  const bin = join(temp, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'fatal: unrelated Git failure' >&2\nexit 128\n", { mode: 0o700 });
  assert.deepEqual(run(output, { env: { PATH: bin } }), [1, "", `${cannotConfirm}\n`]);
  assert.deepEqual(readdirSync(outputs), []);

  const [status, stdout, stderr] = run(output, { limited: true });
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /^EFBIG:/);
  assert.deepEqual(readdirSync(outputs), []);

  setRaw(valid.subarray(0, 10));
  assert.deepEqual(run(output), [1, "", "DSP boot table is truncated\n"]);
  assert.deepEqual(readdirSync(outputs), []);
});
