import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { deflateRawSync } from "node:zlib";
import { loadStockProfile } from "../tools/firmware-map.ts";
import { readStockDecoded } from "../tools/stock-main.ts";

const root = resolve(import.meta.dirname, "..");
const sha = (data: Buffer) => createHash("sha256").update(data).digest("hex");

function crc(data: Buffer) {
  let bits = -1;
  for (const byte of data) {
    bits ^= byte;
    for (let i = 0; i < 8; i++) bits = (bits >>> 1) ^ (bits & 1 ? 0xedb88320 : 0);
  }
  return (~bits) >>> 0;
}

interface Item {
  name: string | Buffer;
  data: Buffer;
  method?: number;
  packed?: Buffer;
  size?: number;
  crc?: number;
  descriptor?: "signed" | "unsigned";
  localName?: string;
  centralExtra?: Buffer;
}

// Build fictional ZIP32 records directly from the ZIP layout, without the reader or vendor bytes.
function zip(items: Item[], comment = "", preamble = "") {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  const localOffsets: number[] = [];
  const centralOffsets: number[] = [];
  let offset = 0;
  let centralBytes = 0;
  for (const item of items) {
    const name = typeof item.name === "string" ? Buffer.from(item.name) : item.name;
    const localName = item.localName === undefined ? name : Buffer.from(item.localName);
    const extra = item.centralExtra ?? Buffer.alloc(0);
    const flags = (typeof item.name === "string" ? 0x800 : 0) | (item.descriptor ? 8 : 0);
    const method = item.method ?? 0;
    const data = item.packed ?? (method === 8 ? deflateRawSync(item.data) : item.data);
    const size = item.size ?? item.data.length;
    const checksum = item.crc ?? crc(item.data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(flags, 6);
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(localName.length, 26);
    localOffsets.push(offset + preamble.length);
    local.push(header, localName, data);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(data.length, 20);
    record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(extra.length, 30);
    record.writeUInt32LE(offset, 42);
    centralOffsets.push(centralBytes);
    central.push(record, name, extra);
    centralBytes += record.length + name.length + extra.length;
    offset += header.length + localName.length + data.length;
    if (item.descriptor) {
      const descriptor = record.subarray(16, 28);
      if (item.descriptor === "signed") {
        local.push(Buffer.from([0x50, 0x4b, 0x07, 0x08]));
        offset += 4;
      }
      local.push(descriptor);
      offset += 12;
    } else record.copy(header, 14, 16, 28);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50);
  eocd.writeUInt16LE(items.length, 8);
  eocd.writeUInt16LE(items.length, 10);
  eocd.writeUInt32LE(centralBytes, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(Buffer.byteLength(comment), 20);
  return {
    bytes: Buffer.concat([Buffer.from(preamble), ...local, ...central, eocd, Buffer.from(comment)]),
    local: localOffsets, central: centralOffsets.map(pos => pos + offset + preamble.length),
    eocd: offset + preamble.length + centralBytes,
  };
}

const main = { name: "main.example", data: Buffer.from("fictional main sample") };
const dsp = { name: "dsp.example", data: Buffer.from("fictional dsp sample"), method: 8 };
const panel = { name: "panel.example", data: Buffer.from("fictional panel sample") };
const baseline = zip([panel, dsp, main]).bytes;
const stockPath = "-original bundle.zip";
const usage = "usage: python -m ft891study inventory [-h] zip\n";
const help = usage + "\npositional arguments:\n  zip\n\noptions:\n  -h, --help  show this help message and exit\n";
const rootUsage = "usage: python -m ft891study [-h]\n"
  + "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n";
const mainOK = `MAIN   demo-main  main.example: match  ${sha(main.data)}\n`;
const dspOK = `DSP    demo-dsp  dsp.example: match  ${sha(dsp.data)}\n`;
const panelOK = `PANEL  demo-panel  panel.example: match  ${sha(panel.data)}\n`;

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), "study-inventory-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const checkout = join(temp, "checkout");
  const bin = join(temp, "bin");
  const inputs = join(temp, "inputs");
  mkdirSync(bin);
  mkdirSync(inputs);
  mkdirSync(join(checkout, "data"), { recursive: true });
  mkdirSync(join(checkout, "tools"));
  for (const source of ["study", "study-inventory", "stock-zip", "firmware-map", "map-source", "toml"]) {
    cpSync(join(root, `tools/${source}.ts`), join(checkout, `tools/${source}.ts`));
  }
  cpSync(join(root, "package.json"), join(checkout, "package.json"));
  symlinkSync(join(root, "node_modules"), join(checkout, "node_modules"));
  symlinkSync(process.execPath, join(bin, "node"));
  const profile = join(checkout, "data/stock-2022-12.toml");
  function pinArchive(archive: Buffer) {
    writeFileSync(profile, `[archive]\nbytes = 1\nsha256 = '${sha(archive)}'\n` +
      [main, dsp, panel].map(({ name, data }) => {
        const board = name.split(".")[0];
        return `\n[[component]]\nboard = '${board.toUpperCase()}'\nversion = 'demo-${board}'\nname = '${name}'\n`
          + `bytes = ${data.length}\nsha256 = '${sha(data)}'\n`;
      }).join(""));
  }
  pinArchive(baseline);
  const bundle = join(inputs, stockPath);
  writeFileSync(bundle, baseline);
  function run(args: string[], routed = false, columns = "80") {
    const env = { ...process.env, PATH: bin, COLUMNS: columns, NODE_OPTIONS: "" };
    const result = routed
      ? spawnSync("/bin/bash", [join(root, "mise/tasks/study"), "inventory", ...args], { cwd: checkout, env, encoding: "utf8" })
      : spawnSync(process.execPath, [join(checkout, "tools/study-inventory.ts"), ...args], { cwd: inputs, env, encoding: "utf8" });
    assert.ifError(result.error);
    return [result.status, result.stdout, result.stderr];
  }
  function inspect(bytes: Buffer) {
    writeFileSync(bundle, bytes);
    return run(["--", stockPath]);
  }
  return { bundle, checkout, inputs, pinArchive, profile, run, inspect };
}

const zipLine = (bytes: Buffer, match = "different") => `ZIP    ${match}  ${sha(bytes)}\n`;

test("study inventory checks stored and deflated members in profile order under Node without Python", t => {
  const { bundle, checkout, inputs, run } = fixture(t);
  assert.deepEqual(run([bundle], true), [0, zipLine(baseline, "match") + mainOK + dspOK + panelOK, ""]);
  assert.deepEqual(run(["--", stockPath]), [0, zipLine(baseline, "match") + mainOK + dspOK + panelOK, ""]);
  assert.deepEqual(readdirSync(inputs), [stockPath]);
  assert.deepEqual(readdirSync(checkout).sort(), ["data", "node_modules", "package.json", "tools"]);
});

test("study inventory uses the checked-in profile to reject fictional bytes at the stock names and lengths", t => {
  const { inspect, profile } = fixture(t);
  cpSync(join(root, "data/stock-2022-12.toml"), profile);
  const fictionalMain = Buffer.alloc(546612);
  const fictionalDsp = Buffer.alloc(124260);
  const fictionalPanel = Buffer.alloc(140014);
  const archive = zip([
    { name: "AH065_P_V0101.SFL", data: fictionalPanel },
    { name: "AH065_V0205.dat", data: fictionalDsp, method: 8 },
    { name: "AH065_M_V0110.SFL", data: fictionalMain },
  ]).bytes;
  assert.deepEqual(inspect(archive), [1, zipLine(archive)
    + `MAIN   01-10  AH065_M_V0110.SFL: different  ${sha(fictionalMain)}\n`
    + `DSP    02-05  AH065_V0205.dat: different  ${sha(fictionalDsp)}\n`
    + `PANEL  01-01  AH065_P_V0101.SFL: different  ${sha(fictionalPanel)}\n`, ""]);
});

test("study inventory checks the outer archive and members independently, ignoring unrelated ZIP payloads", t => {
  const { inspect, pinArchive } = fixture(t);
  const repack = zip([
    { ...main, name: "folder/./main.example/.", method: 8, descriptor: "signed" },
    { ...dsp, name: Buffer.from("\x82/dsp.example", "latin1"), descriptor: "unsigned" },
    { ...panel, name: "bundlé/panel.example" },
    { ...main, name: "folder\\main.example", method: 99 },
    { ...main, name: "folder/MAIN.example", method: 8, packed: Buffer.from([0xff]) },
    { ...dsp, name: "folder/dsp.example/", crc: 0 },
    { ...panel, name: "ignored.dat", method: 99 },
  ], "ordinary archive comment", "synthetic prefix");
  repack.bytes.writeUInt32LE(0, repack.local[6]);
  assert.deepEqual(inspect(repack.bytes), [1, zipLine(repack.bytes) + mainOK + dspOK + panelOK, ""]);

  const otherPanel = Buffer.alloc(panel.data.length, 1);
  const archive = zip([main, dsp, { ...panel, data: otherPanel }]).bytes;
  pinArchive(archive);
  assert.deepEqual(inspect(archive), [1, zipLine(archive, "match") + mainOK + dspOK
    + `PANEL  demo-panel  panel.example: different  ${sha(otherPanel)}\n`, ""]);
});

test("study inventory preserves duplicate names and compares the declared size before touching payloads", t => {
  const { inspect } = fixture(t);
  const archive = zip([
    { ...main, name: "folder/main.example", method: 99 },
    { ...main, name: "folder/main.example", method: 99 },
    { ...panel, method: 8, packed: Buffer.from([0xff]), size: 1 },
  ]);
  archive.bytes.writeUInt32LE(0, archive.central[1] + 42); // Even two references to the same local record count.
  assert.deepEqual(inspect(archive.bytes), [1, zipLine(archive.bytes)
    + "MAIN   demo-main  main.example: expected one member, found 2\n"
    + "DSP    demo-dsp  dsp.example: expected one member, found 0\n"
    + "PANEL  demo-panel  panel.example: different size (1)\n", ""]);
  const empty = zip([]).bytes;
  assert.deepEqual(inspect(empty), [1, zipLine(empty)
    + "MAIN   demo-main  main.example: expected one member, found 0\n"
    + "DSP    demo-dsp  dsp.example: expected one member, found 0\n"
    + "PANEL  demo-panel  panel.example: expected one member, found 0\n", ""]);
});

test("study inventory honors a verified Unicode path extra field without changing local-name checks", t => {
  const { inspect } = fixture(t);
  const rawName = Buffer.from("placeholder");
  const path = Buffer.from("étude/panel.example");
  const extra = Buffer.alloc(9 + path.length);
  extra.writeUInt16LE(0x7075);
  extra.writeUInt16LE(5 + path.length, 2);
  extra[4] = 1;
  extra.writeUInt32LE(crc(rawName), 5);
  path.copy(extra, 9);
  const archive = zip([main, dsp, { ...panel, name: rawName, centralExtra: extra }]).bytes;
  assert.deepEqual(inspect(archive), [1, zipLine(archive) + mainOK + dspOK + panelOK, ""]);
});

test("study inventory rejects malformed members and metadata atomically", t => {
  const { inspect } = fixture(t);
  const archive = (last: Item) => zip([main, dsp, last]).bytes;
  const normal = () => zip([main, dsp, panel]);
  const central = normal();
  central.bytes.writeUInt16LE(0xffff, central.central[2] + 30);
  const count = normal();
  count.bytes.writeUInt16LE(2, count.eocd + 8);
  count.bytes.writeUInt16LE(2, count.eocd + 10);
  const zip64 = normal();
  zip64.bytes.writeUInt32LE(0xffffffff, zip64.eocd + 16);
  const overlap = normal();
  overlap.bytes.writeUInt32LE(1, overlap.central[1] + 42);
  const split = normal();
  split.bytes.writeUInt16LE(1, split.eocd + 4);
  const descriptor = zip([main, dsp, { ...panel, descriptor: "signed" }]);
  descriptor.bytes.writeUInt32LE(1, descriptor.central[0] - 8);
  const parts: [string, Buffer, RegExp | string][] = [
    ["not ZIP", Buffer.from("fictional non-ZIP file"), "File is not a zip file"],
    ["truncated end record", baseline.subarray(0, baseline.length - 1), "File is not a zip file"],
    ["truncated central record", central.bytes, "Truncated central directory"],
    ["incorrect entry count", count.bytes, "Unexpected data in central directory"],
    ["ZIP64", zip64.bytes, "ZIP64 archives are not supported"],
    ["split archive", split.bytes, "Multi-disk ZIP archives are not supported"],
    ["overlap", overlap.bytes, /^Truncated file header$|^Overlapped entries:/],
    ["wrong local name", archive({ ...panel, localName: "other.example" }), /^File name in directory 'panel\.example' and header 'other\.example' differ/],
    ["unsupported method", archive({ ...panel, method: 99 }), "That compression method is not supported"],
    ["bad CRC", archive({ ...panel, crc: (crc(panel.data) ^ 1) >>> 0 }), "Bad CRC-32 for file 'panel.example'"],
    ["bad descriptor", descriptor.bytes, "Invalid ZIP data descriptor for 'panel.example'"],
    ["stored lengths disagree", archive({ ...panel, packed: Buffer.from("!") }), "Bad uncompressed size for file 'panel.example'"],
    ["inflate overrun", archive({ ...panel, method: 8, packed: deflateRawSync(Buffer.alloc(200_000)) }), "Bad uncompressed size for file 'panel.example'"],
    ["inflate underrun", archive({ ...panel, method: 8, packed: deflateRawSync(Buffer.from("short")) }), "Bad uncompressed size for file 'panel.example'"],
    ["truncated deflate", archive({ ...panel, method: 8, packed: deflateRawSync(panel.data).subarray(0, 3) }), /unexpected end/],
    ["trailing deflate data", archive({ ...panel, method: 8, packed: Buffer.concat([deflateRawSync(panel.data), Buffer.from("!")]) }), /^Trailing data in deflated ZIP member/],
  ];
  for (const [label, bytes, diagnostic] of parts) {
    const [status, stdout, stderr] = inspect(bytes);
    assert.equal(status, 1, label);
    assert.equal(stdout, "", label);
    assert.ok(typeof stderr === "string" && stderr.startsWith("study: ") && stderr.endsWith("\n"), `${label}: ${stderr}`);
    const message = (stderr as string).slice(7, -1);
    if (diagnostic instanceof RegExp) assert.match(message, diagnostic, label);
    else assert.equal(message, diagnostic, label);
  }
});

test("study inventory has argparse help, usage statuses and clean file and profile diagnostics", t => {
  const { run, profile } = fixture(t);
  for (const flag of ["-h", "-hh", "--h", "--help"]) assert.deepEqual(run([flag]), [0, help, ""]);
  assert.deepEqual(run(["-h"], false, "35"), [0, "usage: python -m ft891study inventory\n       [-h] zip\n\n"
    + "positional arguments:\n  zip\n\noptions:\n  -h, --help\n             show this help\n             message and exit\n", ""]);
  assert.deepEqual(run([]), [2, "", usage + "python -m ft891study inventory: error: the following arguments are required: zip\n"]);
  assert.deepEqual(run(["--unknown"]), run([]));
  assert.deepEqual(run(["-h="], true), [2, "", usage + "python -m ft891study inventory: error: argument -h/--help: ignored explicit argument ''\n"]);
  assert.deepEqual(run([stockPath.slice(1), "two words", "--bad"]), [2, "", rootUsage
    + "python -m ft891study: error: unrecognized arguments: two words --bad\n"]);
  assert.deepEqual(run(["./no such file.zip"]), [1, "", "study: [Errno 2] No such file or directory: 'no such file.zip'\n"]);
  assert.deepEqual(run([""]), [1, "", "study: [Errno 21] Is a directory: '.'\n"]);
  writeFileSync(profile, "[archive]\nsha256 = 'not a digest'\n");
  assert.deepEqual(run(["--", stockPath]), [1, "", "study: invalid stock profile archive SHA-256\n"]);
  assert.deepEqual(run(["--help"]), [0, help, ""]);
});

test("readStockDecoded verifies MAIN size and SHA-256 regardless of filename", t => {
  const { inputs } = fixture(t);
  const demo = Buffer.from("original synthetic UI example");
  const fakeProfile = {
    component: [
      {
        board: "MAIN",
        decoded_bytes: demo.length,
        decoded_sha256: sha(demo),
      },
    ],
  };
  const path = join(inputs, "arbitrary filename");
  writeFileSync(path, demo);
  assert.deepEqual(readStockDecoded(path, "MAIN", { profile: fakeProfile }), demo);
  for (const bad of [Buffer.alloc(0), Buffer.alloc(demo.length), Buffer.concat([demo, Buffer.from("!")])]) {
    writeFileSync(path, bad);
    assert.throws(() => readStockDecoded(path, "MAIN", { profile: fakeProfile }), /decoded stock MAIN/);
  }
});

test("checked-in stock catalog defines MAIN, DSP, and PANEL with valid sizes and SHA-256 digests", () => {
  const release = loadStockProfile(root) as {
    archive: { bytes: number; sha256: string };
    component: Array<{ board: string; menu: string; bytes: number; sha256: string }>;
  };
  assert.deepEqual(
    new Set(release.component.map(c => `${c.board}:${c.menu}`)),
    new Set(["MAIN:18-01", "DSP:18-02", "PANEL:18-03"]),
  );
  for (const entry of [release.archive, ...release.component]) {
    assert.ok(entry.bytes > 0);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/);
  }
});
