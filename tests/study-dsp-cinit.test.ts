import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const base = 0x11800000;
const source = 0x11808000;
const end = 0x11840000;
const terminator = Buffer.alloc(4);
const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const hex = (n: number) => `0x${n.toString(16)}`;

type Payload = readonly [address: number, data: Buffer];
type MapRow = readonly [address: number, size: number, kind: string, name: string];
const coeffs: Payload = [0x11801001, Buffer.from("fictional-coeffs!")];
const slot: Payload = [0x11801012, Buffer.of(0xb3, 0xe4)];
const other: Payload[] = Array.from({ length: 150 }, (_, i) => [end - (150 - i) * 8, Buffer.alloc(8, i + 1)]);
// Neither the boot sections nor the .cinit records are sorted by destination.
const entries: Payload[] = [other[149], slot, coeffs, ...other.slice(0, -1).reverse()];
const bootParts: Payload[] = [
  [base + 0x500, Buffer.from("five")], [base + 4, Buffer.from("next")], [base + 0x9000, Buffer.from("high")],
  [base, Buffer.from("base")], [base + 0x400, Buffer.from("four")],
];
const lastPart: Payload = [base + 0xa000, Buffer.from("last")];
const otherRows: MapRow[] = [
  [base + 0x2000, 8, "ram", "bss"],
  ...other.map(([address, data], i): MapRow => [address, data.length, "ram", `extra_${i}`]),
];

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => data.writeUInt32LE(value, i * 4));
  return data;
}

function record([address, data]: Payload): Buffer {
  return Buffer.concat([words(data.length, address), data, Buffer.alloc((8 - data.length % 8) % 8)]);
}

const stream = Buffer.concat([...entries.map(record), terminator]);

function boot(sections: readonly Payload[]) {
  const body = Buffer.concat([words(base), ...sections.flatMap(([address, data]) => [words(data.length, address), data]), terminator]);
  const raw = Buffer.concat([words(8 + body.length, body.reduce((sum, byte) => sum + byte, 0)), body]);
  const flat = Buffer.alloc(0x40000);
  for (const [address, data] of sections) flat.set(data, address - base);
  return { raw, flat };
}

async function fixture(t: TestContext) {
  const pkg = realpathSync.native(mkdtempSync(join(tmpdir(), "study-dsp-cinit-")));
  t.after(() => rmSync(pkg, { recursive: true, force: true }));
  const maps = join(pkg, "data/map");
  const shards = join(maps, "DSP-02-05");
  const dat = join(pkg, "fictional.dat");
  const profile = join(pkg, "data/stock-2022-12.toml");
  for (const dir of [join(pkg, "tools"), join(pkg, "docs"), shards]) mkdirSync(dir, { recursive: true });
  for (const tool of ["study-dsp-cinit", "study-dsp-image", "private-output", "firmware-map", "map-source", "toml"]) {
    copyFileSync(join(root, `tools/${tool}.ts`), join(pkg, `tools/${tool}.ts`));
  }
  copyFileSync(join(root, "package.json"), join(pkg, "package.json"));
  symlinkSync(join(root, "node_modules"), join(pkg, "node_modules"));
  writeFileSync(join(pkg, "docs/fictional.md"), "Fictional map source.\n");

  function writeTsv(path: string, rows: readonly MapRow[]) {
    writeFileSync(path, "address\tsize\tkind\tname\tevidence\tsource\tnote\n" + rows.map(([address, size, kind, name]) =>
      `${hex(address)}\t${size || ""}\t${kind}\t${name}\tstock-binary\tdocs/fictional.md\tFictional.\n`).join(""));
  }
  function writeLayout(address = source, size = stream.length) {
    writeTsv(join(maps, "DSP-02-05.tsv"), [
      [base + 0x1000, 0x2000, "free", "low_gap"],
      ...(size ? [[address, size, "label", "dsp_boot_sec5"] as const] : []),
      [base + 0x30000, 0x10000, "free", "high_gap"],
    ]);
  }
  function installBoot(sections: readonly Payload[]) {
    const { raw, flat } = boot(sections);
    writeFileSync(dat, raw);
    const writeProfile = (overrides: Partial<{ imageBase: number; decodedSize: number; decodedHash: string }> = {}) => {
      const { imageBase = base, decodedSize = flat.length, decodedHash = digest(flat) } = overrides;
      writeFileSync(profile, [
        "[[component]]", 'board = "DSP"', 'version = "02-05"',
        `bytes = ${raw.length}`, `sha256 = "${digest(raw)}"`,
        `image_base = ${hex(imageBase)}`, "image_writable = true",
        `decoded_bytes = ${decodedSize}`, `decoded_sha256 = "${decodedHash}"`, "",
      ].join("\n"));
    };
    writeProfile();
    return { raw, flat, writeProfile };
  }
  function installCinit(data: Buffer = stream, address = source) {
    writeLayout(address, data.length);
    return installBoot([...bootParts, [address, data], lastPart]);
  }
  const installed = installCinit();
  const coeffRow = [coeffs[0], coeffs[1].length, "ram", "coeffs"] as const;
  const slotRow = [slot[0], slot[1].length, "ram", "slot"] as const;
  writeTsv(join(shards, "ram-cinit.tsv"), [coeffRow]);
  writeTsv(join(shards, "ram-cinit-near.tsv"), [slotRow]);
  writeTsv(join(shards, "other.tsv"), otherRows);
  // The production code sees fixed code-relative paths, with no mock profile, record count or injection flags.
  const { auditStockDspCinit }: typeof import("../tools/study-dsp-cinit.ts") =
    await import(pathToFileURL(join(pkg, "tools/study-dsp-cinit.ts")).href);
  return {
    pkg, maps, shards, dat, profile, ...installed, coeffRow, slotRow, writeTsv, writeLayout, installBoot, installCinit,
    audit: () => auditStockDspCinit(dat),
  };
}

test("study DSP .cinit audits 152 exact extents and returns only counts and L2 hashes", async t => {
  const { pkg, maps, dat, raw, flat, audit } = await fixture(t);
  // An unrelated board does not participate in this audit.
  writeFileSync(join(maps, "MAIN-01-10.tsv"), "not a map\n");
  const runtime = Buffer.from(flat);
  runtime.write("fictional-coeffs!", 0x1001);
  runtime.writeUInt16BE(0xb3e4, 0x1012);
  const tail = Buffer.concat(Array.from({ length: 150 }, (_, i) => Buffer.alloc(8, i + 1)));
  runtime.set(tail, 0x40000 - tail.length);
  const before = readdirSync(pkg, { recursive: true }).sort();
  assert.equal(audit(), [
    "DSP 02-05 .cinit: 152 exact RAM extents (1,219 B)",
    "Verified ram-cinit.tsv: 1, ram-cinit-near.tsv: 1, other RAM rows: 150",
    `Decoded L2 RAM SHA-256: ${digest(flat)}`,
    `Post-.cinit L2 RAM SHA-256: ${digest(runtime)}`,
  ].join("\n"));
  assert.deepEqual(readdirSync(pkg, { recursive: true }).sort(), before);
  assert.deepEqual(readFileSync(dat), raw);
});

test("study DSP .cinit requires the raw fingerprint before boot parsing and the independent decoded size, base and hash", async t => {
  const { dat, raw, flat, writeProfile, audit } = await fixture(t);
  const wrongRaw = Buffer.from(raw);
  wrongRaw[0] ^= 1;
  for (const bytes of [raw.subarray(0, -1), Buffer.concat([raw, Buffer.of(0)]), wrongRaw]) {
    writeFileSync(dat, bytes);
    assert.throws(audit, { message: "expected stock DSP .dat (size and SHA-256 must match data/stock-2022-12.toml)" });
  }
  writeFileSync(dat, raw);
  for (const override of [{ decodedSize: flat.length + 1 }, { imageBase: base + 4 }, { decodedHash: "0".repeat(64) }]) {
    writeProfile(override);
    assert.throws(audit, { message: "expected decoded stock DSP 02-05 L2 size, base and SHA-256" });
  }
});

test("study DSP .cinit requires the aligned mapped extent at file section 5 and excludes every loaded boot section", async t => {
  const { audit, writeLayout, installBoot, installCinit } = await fixture(t);
  const sourceError = { message: "DSP .cinit section does not match aligned dsp_boot_sec5" };
  for (const [address, size] of [[source + 8, stream.length], [source, stream.length - 8], [source, 0]]) {
    writeLayout(address, size);
    assert.throws(audit, sourceError);
  }
  writeLayout();
  for (const sections of [bootParts, [...bootParts, lastPart, [source, stream] as const]]) {
    installBoot(sections);
    assert.throws(audit, sourceError);
  }
  installCinit(stream, source + 4);
  assert.throws(audit, sourceError);

  installCinit(Buffer.concat([...entries.slice(1).map(record), terminator]));
  assert.throws(audit, { message: "expected 152 DSP .cinit records, got 151" });
  for (const [destination, index] of [[base, 3], [source, 5], [lastPart[0], 6]]) {
    installCinit(Buffer.concat([record([destination, Buffer.alloc(4)]), ...entries.slice(1).map(record), terminator]));
    assert.throws(audit, { message: `.cinit destination overlaps boot section ${index}` });
  }
});

test("study DSP .cinit rejects malformed records with the original diagnostics", async t => {
  const { installCinit, audit } = await fixture(t);
  const good = record([base + 0x1100, Buffer.from("abc")]);
  const padded = Buffer.from(good);
  padded[15] = 1;
  const complete = (data: Buffer) => Buffer.concat([data, terminator]);
  for (const [data, message] of [
    [terminator, "DSP .cinit contains no records"],
    [good, "DSP .cinit missing terminator"],
    [complete(complete(good)), "DSP .cinit trailing bytes after terminator"],
    [Buffer.concat([good, words(1)]), "truncated .cinit header at offset 0x10"],
    [words(8, base, 1), "truncated .cinit payload at offset 0x0"],
    [good.subarray(0, 12), "invalid .cinit padding at offset 0xb"],
    [complete(padded), "invalid .cinit padding at offset 0xb"],
    [complete(record([base - 1, Buffer.alloc(2)])), ".cinit destination 0x117fffff outside C674x L2 RAM"],
    [complete(record([end - 1, Buffer.alloc(2)])), ".cinit destination 0x1183ffff outside C674x L2 RAM"],
    [complete(record([0xfffffffe, Buffer.alloc(4)])), ".cinit destination 0xfffffffe outside C674x L2 RAM"],
    [complete(Buffer.concat([record([base + 0x1102, Buffer.alloc(3)]), good])),
      "overlapping .cinit destinations at 0x11801102"],
  ] as const) {
    installCinit(data);
    assert.throws(audit, { message });
  }
});

test("study DSP .cinit distinguishes partial and unmapped destinations in record order", async t => {
  const { shards, writeTsv, audit } = await fixture(t);
  const path = join(shards, "other.tsv");
  const rest = otherRows.slice(0, -2); // Two missing rows: report the first encoded record, not the lowest address.
  const lastAddress = end - 8;
  for (const [row, message] of [
    [[lastAddress, 4, "ram", "short"], "partial .cinit match at 0x1183fff8 (8 B) with short at 0x1183fff8 (4 B)"],
    [[lastAddress + 2, 4, "ram", "shifted"], "partial .cinit match at 0x1183fff8 (8 B) with shifted at 0x1183fffa (4 B)"],
    [[lastAddress, 0, "ram", "point"], "partial .cinit match at 0x1183fff8 (8 B) with point at 0x1183fff8 (None B)"],
    [[lastAddress, 8, "label", "not_ram"], "unmapped .cinit destination at 0x1183fff8"],
  ] as const) {
    writeTsv(path, [...rest, row]);
    assert.throws(audit, { message });
  }
});

test("study DSP .cinit requires every row of both dedicated shards, with original file and line provenance", async t => {
  const { shards, coeffRow, slotRow, writeTsv, audit } = await fixture(t);
  for (const [name, row] of [["ram-cinit.tsv", coeffRow], ["ram-cinit-near.tsv", slotRow]] as const) {
    const path = join(shards, name);
    writeTsv(path, [row, [base + 0x1800, 2, "ram", "uninitialized"]]);
    assert.throws(audit, { message: `${path}:3: missing .cinit record for uninitialized` });
    writeTsv(path, [row]);
  }
  const nearPath = join(shards, "ram-cinit-near.tsv");
  writeTsv(join(shards, "other.tsv"), [slotRow, ...otherRows]);
  writeTsv(nearPath, []);
  assert.match(audit(), /Verified ram-cinit\.tsv: 1, ram-cinit-near\.tsv: 0, other RAM rows: 151/);
  rmSync(nearPath);
  assert.throws(audit, { message: `[Errno 2] No such file or directory: '${nearPath}'` });
});
