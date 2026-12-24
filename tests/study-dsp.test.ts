import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { loadMaps } from "../tools/firmware-map.ts";
import { checkDspModels, ssbWords } from "../tools/study-dsp-models.ts";

const root = resolve(import.meta.dirname, "..");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const words = (...values: number[]) => Buffer.from(Uint8Array.from(values.flatMap(v => [v, v >>> 8, v >>> 16, v >>> 24])));
const raised = "dsp_cw_tx_env_raised_cosine_table";
const linear = "dsp_cw_tx_env_linear_table";
const eq = "dsp_eq_contour_db_table";
const modelReport = [
  "CW: 17 MAIN widths agree with three initialized DSP tables",
  "SSB: 21 matching MAIN widths, 21 mirrored DSP offsets; CW rule: 3 mismatches at indices [2, 9, 20]",
  `${raised}: 98/99 exact, all within tolerance`,
  `${linear}: 99/99 exact, all within tolerance`,
  `${eq}: 80/81 exact, all within tolerance`,
].join("\n");

function floats(values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => buf.writeFloatLE(value, i * 4));
  return buf;
}

function modelFixture() {
  const main = Buffer.alloc(0x20000);
  main[0x1f6cf] = 23;
  main[0x1f58f] = 4;
  main[0x1f59b] = 2;
  const cw = Array.from({ length: 17 }, (_, i) => 81 + 7 * i);
  cw.forEach((val, i) => {
    main.writeUInt16BE(val, 0x1f59e + 2 * i);
    main.writeUInt16BE(val, 0x1f6f2 + 46 + 2 * i);
  });
  const ssb = Array.from({ length: 21 }, (_, i) => 2400 + 8 * i);
  ssb.forEach((val, i) => {
    main.writeUInt16BE(val, 0x1f52e + 2 * i);
    main.writeUInt16BE(val, 0x1f6f2 + 2 * i);
  });
  const low = ssb.map((w, i) => 16000 + w / 2 + Number(i === 2 || i === 9 || i === 20));
  const offset = ssb.map((_, i) => 33 + 5 * i);
  const table = new Map<string, Buffer>([
    ["dsp_rx_if_cw_center_hz_table", floats(cw.map(w => 16000 + w / 2))],
    ["dsp_rx_if_cw_lo_edge_hz_table", floats(cw.map(w => (32000 + w) / 2))],
    ["dsp_rx_if_cw_hi_edge_hz_table", floats(cw.map(w => 32000 + w))],
    ["dsp_rx_if_ssb_lo_edge_hz_table", floats(low)],
    ["dsp_rx_if_ssb_hi_edge_hz_table", floats(low.map(w => w + w))],
    ["dsp_rx_if_usb_center_offset_table", floats(offset)],
    ["dsp_rx_if_lsb_center_offset_table", floats(offset.map(n => -n))],
    ["dsp_rx_if_usb_center_hz_table", floats(low.map((w, i) => w + offset[i]))],
    ["dsp_rx_if_lsb_center_hz_table", floats(low.map((w, i) => w - offset[i]))],
    // A sine-square identity, a near-zero perturbation, and binary32's successor of unity.
    [raised, floats([7e-9, ...Array.from({ length: 96 }, (_, i) => Math.sin((i + 1) * Math.PI / 192) ** 2), 1, 1])],
    [linear, floats([...Array.from({ length: 97 }, (_, i) => (i / 3) / 32), 1, 1])],
    [eq, floats(Array.from({ length: 81 }, (_, i) => i === 40 ? 1 + 2 ** -23 : Math.sqrt(10 ** ((i - 40) / 10))))],
  ]);
  return { main, table };
}

test("checkDspModels counts rounded matches, reports nonfatal SSB counterexamples, and guards initialized tables", () => {
  const { main, table } = modelFixture();
  const check = () => checkDspModels(name => table.get(name), main);
  assert.equal(check(), modelReport);

  const linearBytes = table.get(linear)!;
  table.delete(linear);
  assert.throws(check, { message: `missing initialized DSP table ${linear}` });
  table.set(linear, linearBytes.subarray(0, -4));
  assert.throws(check, { message: `expected 99 binary32 entries in ${linear}` });
  table.set(linear, linearBytes);
  for (const bad of [NaN, Infinity, -Infinity, 0]) {
    linearBytes.writeFloatLE(bad, 98 * 4);
    assert.throws(check, { message: Number.isFinite(bad) ? `${linear} differs from model at index 98` : `non-finite value in ${linear}` });
  }
  linearBytes.writeFloatLE(1, 98 * 4);

  const cosine = table.get(raised)!;
  cosine.writeFloatLE(11e-9);
  assert.throws(check, { message: `${raised} differs from model at index 0` });
  cosine.writeFloatLE(7e-9);
  const gain = table.get(eq)!;
  gain.writeFloatLE(1 + 2 ** -22, 40 * 4);
  assert.throws(check, { message: `${eq} differs from model at index 40` });
});

test("checkDspModels rejects cross-board CW/SSB disagreements separately from inconsistent DSP SSB tables", () => {
  const { main, table } = modelFixture();
  const check = () => checkDspModels(name => table.get(name), main);
  for (const [address, message] of [
    [0x1f6f2 + 46, "standalone CW widths disagree with the display lookup"],
    [0x1f52e + 41, "standalone SSB widths disagree with the display lookup"],
  ] as const) {
    main[address] ^= 1;
    assert.throws(check, { message });
    main[address] ^= 1;
  }
  for (const [name, message] of [
    ["dsp_rx_if_cw_lo_edge_hz_table", "dsp_rx_if_cw_lo_edge_hz_table disagrees with MAIN CW code 0"],
    ["dsp_rx_if_usb_center_offset_table", "inconsistent DSP SSB tables at index 0"],
  ] as const) {
    const original = table.get(name)!;
    table.set(name, Buffer.alloc(original.length));
    assert.throws(check, { message });
    table.set(name, original);
  }
});

function cliFixture(t: TestContext) {
  const { main, table } = modelFixture();
  const pkg = realpathSync.native(mkdtempSync(join(tmpdir(), "study-dsp-cli-")));
  t.after(() => rmSync(pkg, { recursive: true, force: true }));
  const paths = ["package.json", "mise/tasks/study", ...[
    "study", "study-dsp", "study-dsp-cinit", "study-dsp-image", "study-dsp-models", "study-cw-width", "stock-main",
    "private-output", "firmware-map", "map-source", "toml", "dsp/cw-wave", "dsp/cinit-report", "dsp/words",
  ].map(tool => `tools/${tool}.ts`)];
  const shards = "data/map/DSP-02-05";
  for (const path of [...paths, `${shards}/ram-cinit.tsv`]) mkdirSync(dirname(join(pkg, path)), { recursive: true });
  for (const path of paths) copyFileSync(join(root, path), join(pkg, path));
  symlinkSync(join(root, "node_modules"), join(pkg, "node_modules"));
  // Only Node and the Git worktree probe are available in the DSP task's PATH.
  symlinkSync(process.execPath, join(pkg, "node"));
  writeFileSync(join(pkg, "git"), '#!/bin/bash\nexec /usr/bin/git "$@"\n', { mode: 0o755 });

  const base = 0x11800000;
  const records = [...table, ...Array.from({ length: 140 }, (_, i): [string, Buffer] => [`fixture_${i}`, words(i + 1)])]
    .map(([name, bytes], i) => ({ name, bytes, addr: base + 0x6000 + i * 0x200 }));
  const init = Buffer.concat([...records.map(({ bytes, addr }) => Buffer.concat([
    words(bytes.length, addr), bytes, Buffer.alloc((8 - bytes.length % 8) % 8),
  ])), words(0)]);
  const boot: [number, Buffer][] = Array.from({ length: 5 }, (_, i) => [base + i * 4, words(i + 100)]);
  boot.push([base + 0x4000, init]);
  const body = Buffer.concat([words(base), ...boot.flatMap(([addr, bytes]) => [words(bytes.length, addr), bytes]), words(0)]);
  const checksum = [...body].reduce((sum, byte) => sum + byte, 0);
  const raw = Buffer.concat([words(body.length + 8, checksum), body]);
  const flat = Buffer.alloc(0x40000);
  for (const [addr, bytes] of boot) flat.set(bytes, addr - base);
  const runtime = Buffer.from(flat);
  for (const { bytes, addr } of records) runtime.set(bytes, addr - base);
  const hash = digest(flat);

  const dat = "-fictional DSP.dat";
  const mainPath = "fictional MAIN.bin";
  writeFileSync(join(pkg, dat), raw);
  writeFileSync(join(pkg, mainPath), main);
  const writeProfile = (decodedHash = hash) => writeFileSync(join(pkg, "data/stock-2022-12.toml"), `
[[component]]
board = "MAIN"
version = "01-10"
decoded_bytes = ${main.length}
decoded_sha256 = "${digest(main)}"

[[component]]
board = "DSP"
version = "02-05"
bytes = ${raw.length}
sha256 = "${digest(raw)}"
image_base = 0x11800000
image_writable = true
decoded_bytes = 262144
decoded_sha256 = "${decodedHash}"
`);
  writeProfile();
  const row = (addr: number, size: number, kind: string, name: string) =>
    `0x${addr.toString(16)}\t${size}\t${kind}\t${name}\tstock-binary\tpackage.json\tFictional extent.\n`;
  const header = "address\tsize\tkind\tname\tevidence\tsource\tnote\n";
  writeFileSync(join(pkg, `${shards}.tsv`), header + row(base + 0x4000, init.length, "label", "dsp_boot_sec5") +
    row(base + 0x6000, 0x14000, "free", "fixture_gap"));
  const ram = ({ bytes, addr, name }: typeof records[number]) => row(addr, bytes.length, "ram", name);
  writeFileSync(join(pkg, shards, "ram-cinit.tsv"), header + records.slice(0, 12).map(ram).join(""));
  writeFileSync(join(pkg, shards, "ram-cinit-near.tsv"), header + ram(records[12]));
  writeFileSync(join(pkg, shards, "other.tsv"), header + records.slice(13).map(ram).join(""));

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  function cli(...args: string[]) {
    const result = spawnSync("/bin/bash", ["mise/tasks/study", "dsp", ...args], {
      cwd: pkg, encoding: "utf8", env: { ...env, PATH: pkg, COLUMNS: "80" },
    });
    assert.ifError(result.error);
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }
  const audit = [
    "DSP 02-05 .cinit: 152 exact RAM extents (2,384 B)",
    "Verified ram-cinit.tsv: 12, ram-cinit-near.tsv: 1, other RAM rows: 139",
    `Decoded L2 RAM SHA-256: ${hash}`,
    `Post-.cinit L2 RAM SHA-256: ${digest(runtime)}`,
    "",
  ].join("\n");
  const summary = [
    `DSP boot table: 4,296 B, checksum=0x${checksum.toString(16).padStart(8, "0")}, entry=0x11800000`,
    "Loaded sections: 6 (4,232/262,144 B of L2 RAM)",
    `Decoded L2 RAM SHA-256: ${hash}`,
    "Idx  File Off   L2 Address  End         Size",
    "  0  0x000014   0x11800000  0x11800003       4 (0x00004)",
    "  1  0x000020   0x11800004  0x11800007       4 (0x00004)",
    "  2  0x00002c   0x11800008  0x1180000b       4 (0x00004)",
    "  3  0x000038   0x1180000c  0x1180000f       4 (0x00004)",
    "  4  0x000044   0x11800010  0x11800013       4 (0x00004)",
    "  5  0x000050   0x11804000  0x11805073    4212 (0x01074)",
    "",
  ].join("\n");
  return { pkg, cli, dat, mainPath, main, raw, flat, writeProfile, summary, audit };
}

const success = (stdout: string) => ({ status: 0, stdout, stderr: "" });
const failure = (message: string, stdout = "") => ({ status: 1, stdout, stderr: `study: ${message}\n` });

test("study dsp runs summary, decode, audit and model checks offline with aggregate output", t => {
  const { cli, pkg, dat, mainPath, raw, main, flat, summary, audit } = cliFixture(t);
  const before = readdirSync(pkg, { recursive: true }).sort();
  assert.deepEqual(cli("--", dat), success(summary));
  assert.deepEqual(cli("--audit-c", "--", dat), success(audit));
  assert.deepEqual(cli(`--check-m=${mainPath}`, "--", dat), success(audit + modelReport + "\n"));
  assert.deepEqual(readdirSync(pkg, { recursive: true }).sort(), before);
  const output = join(pkg, "private decoded L2.bin");
  assert.deepEqual(cli("--dec", output, "--", dat), success(summary + `Wrote 262,144 B decoded L2 RAM image to ${output}\n`));
  assert.equal(statSync(output).mode & 0o777, 0o600);
  assert.deepEqual(readFileSync(output), flat);
  assert.deepEqual(readFileSync(join(pkg, dat)), raw);
  assert.deepEqual(readFileSync(join(pkg, mainPath)), main);

  const dangling = join(pkg, "dangling");
  symlinkSync(join(pkg, "missing target"), dangling);
  for (const path of [output, dangling, ""]) {
    assert.deepEqual(cli(`--decode=${path}`, "--", dat), failure("choose a new private output directory; refusing an existing path"));
  }
  assert.deepEqual(readFileSync(output), flat);
  assert.equal(existsSync(join(pkg, "missing target")), false);
  const repo = join(pkg, "another checkout");
  mkdirSync(join(repo, ".jj"), { recursive: true });
  symlinkSync(repo, join(pkg, "alias"));
  assert.deepEqual(cli("--decode", "alias/new.bin", "--", dat), failure("private files must be outside Git/jj"));
  assert.equal(existsSync(join(repo, "new.bin")), false);
});

test("study dsp validates independent pins and emits the audit before any MAIN failure", t => {
  const { cli, pkg, dat, mainPath, main, raw, writeProfile, summary, audit } = cliFixture(t);
  const datError = "expected stock DSP .dat (size and SHA-256 must match data/stock-2022-12.toml)";
  const damaged = Buffer.from(raw);
  damaged[damaged.length - 1] ^= 1;
  writeFileSync(join(pkg, dat), damaged);
  for (const flags of [[], ["--decode", "not-created"], ["--audit-cinit"], ["--check-models", mainPath]]) {
    assert.deepEqual(cli(...flags, "--", dat), failure(datError));
  }
  assert.equal(existsSync(join(pkg, "not-created")), false);
  writeFileSync(join(pkg, dat), raw);
  writeProfile("0".repeat(64));
  assert.deepEqual(cli("--", dat), success(summary));
  for (const flags of [["--audit-cinit"], ["--check-models", mainPath]]) {
    assert.deepEqual(cli(...flags, "--", dat), failure("expected decoded stock DSP 02-05 L2 size, base and SHA-256"));
  }
  writeProfile();
  assert.deepEqual(cli("--check-models", "missing MAIN's image", "--", dat),
    failure(`[Errno 2] No such file or directory: "missing MAIN's image"`, audit));
  assert.deepEqual(cli("--check-models=", "--", dat), failure("[Errno 21] Is a directory: '.'", audit));
  const damagedMain = Buffer.from(main);
  damagedMain[0] ^= 1;
  writeFileSync(join(pkg, mainPath), damagedMain);
  assert.deepEqual(cli("--check-models", mainPath, "--", dat), failure("expected decoded stock MAIN (size and SHA-256 must match)", audit));
  assert.deepEqual(cli("missing.dat"), failure("[Errno 2] No such file or directory: 'missing.dat'"));
  assert.deepEqual(cli("."), failure("[Errno 21] Is a directory: '.'"));
});

const usage = "usage: python -m ft891study dsp [-h] [--audit-cinit | --check-models MAIN |\n" +
  "                                --decode DECODE]\n                                dat\n";

test("study dsp preserves plain help, missing arguments, and action mutual exclusion", t => {
  const { cli } = cliFixture(t);
  assert.deepEqual(cli("--he"), success(usage + `
positional arguments:
  dat                  stock AH065_V0205.dat file

options:
  -h, --help           show this help message and exit
  --audit-cinit        verify .cinit against mapped RAM extents and report
                       counts and L2 hashes only
  --check-models MAIN  compare generated gains and decoded MAIN widths with
                       initialized DSP tables
  --decode DECODE      write the decoded 256 KiB flat L2 RAM image to a new
                       path outside any checkout
`));
  for (const [args, error] of [
    [[], "the following arguments are required: dat"],
    [["file", "--decode"], "argument --decode: expected one argument"],
    [["file", "--check-models", "--"], "argument --check-models: expected one argument"],
    [["--audit-cinit=yes"], "argument --audit-cinit: ignored explicit argument 'yes'"],
    [["-h=x"], "argument -h/--help: ignored explicit argument 'x'"],
    [["file", "--audit-cinit", "--decode=out"], "argument --decode: not allowed with argument --audit-cinit"],
    [["file", "--audit-cinit", "--check-models=main"], "argument --check-models: not allowed with argument --audit-cinit"],
    [["file", "--check-models=main", "--decode=out"], "argument --decode: not allowed with argument --check-models"],
  ] as const) {
    assert.deepEqual(cli(...args), { status: 2, stdout: "", stderr: `${usage}python -m ft891study dsp: error: ${error}\n` });
  }
  assert.deepEqual(cli("file", "--xyz"), {
    status: 2, stdout: "", stderr: "usage: python -m ft891study [-h]\n" +
      "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n" +
      "python -m ft891study: error: unrecognized arguments: --xyz\n",
  });
});

test("study dsp-models MAIN reader addresses have map rows", () => {
  const mainMap = loadMaps(root).find(table => table.board === "MAIN");
  assert.ok(mainMap, "missing MAIN map");
  const mapped = new Set(mainMap.rows.map(row => row.address));
  assert.ok(mapped.has(BigInt(ssbWords)), `ssbWords at 0x${ssbWords.toString(16)} has no MAIN map row`);
});
