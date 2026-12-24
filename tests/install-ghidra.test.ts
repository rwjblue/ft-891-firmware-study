/** Offline tests for mise/install-ghidra-c6000.ts and mise/install-ghidra-h8-specs.ts. */

import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import {
  GHIDRA_BUILD,
  listZipMembers,
  patchCompilerSource,
  patchManualSinc,
  readGhidraBuildFromMiseToml,
  readZipMember,
  replaceZipMembers,
  requireRegularFiles,
} from "../mise/install-ghidra-c6000.ts";
import { installH8Specs } from "../mise/install-ghidra-h8-specs.ts";

const ROOT = resolve(import.meta.dirname, "..");

function makeTempDir(t: TestContext, prefix = "ft891-install-ghidra-"): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildMinimalZip(entries: readonly [string, Buffer][], comment = ""): Buffer {
  const local: Buffer[] = [];
  const cd: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const rawName = Buffer.from(name, "utf8");
    const compressed = deflateRawSync(data);
    const crc = crc32(data) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x0021, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(rawName.length, 26);
    lh.writeUInt16LE(0, 28);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0x0021, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(rawName.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE((0o644 << 16) >>> 0, 38);
    ch.writeUInt32LE(offset, 42);

    local.push(lh, rawName, compressed);
    cd.push(ch, rawName);
    offset += lh.length + rawName.length + compressed.length;
  }
  const cdBuf = Buffer.concat(cd);
  const commentBuf = Buffer.from(comment, "utf8");
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(commentBuf.length, 20);
  return Buffer.concat([...local, cdBuf, eocd, commentBuf]);
}

test("mise/install-ghidra-*.ts use Node built-in modules only (zero node_modules imports)", () => {
  for (const script of ["mise/install-ghidra-c6000.ts", "mise/install-ghidra-h8-specs.ts"]) {
    const src = readFileSync(join(ROOT, script), "utf8");
    const imports = [...src.matchAll(/^\s*import\s+[\s\S]*?from\s+["']([^"']+)["'];/gm)].map(m => m[1]);
    assert.ok(imports.length > 0, `expected imports in ${script}`);
    for (const specifier of imports) {
      assert.ok(
        specifier.startsWith("node:"),
        `${script} must not import non-builtin module '${specifier}' (runs before npm ci)`,
      );
    }
  }
});

test("readGhidraBuildFromMiseToml reads pinned version and ignores multiline postinstall", t => {
  assert.equal(readGhidraBuildFromMiseToml(join(ROOT, "mise.toml")), GHIDRA_BUILD);

  const dir = makeTempDir(t);
  const fakeToml = join(dir, "mise.toml");
  writeFileSync(
    fakeToml,
    '[tools."http:ft891-ghidra"]\n' +
      'version = "12.2-test"\n' +
      "postinstall = '''\n" +
      'version = "not-a-real-key"\n' +
      "'''\n",
    "utf8",
  );
  assert.equal(readGhidraBuildFromMiseToml(fakeToml), "12.2-test");

  writeFileSync(fakeToml, "[tools]\nnode = \"24\"\n", "utf8");
  assert.throws(() => readGhidraBuildFromMiseToml(fakeToml), /missing/);
});

test("patchManualSinc and patchCompilerSource reject unexpected digests", () => {
  assert.throws(
    () => patchManualSinc(Buffer.from("wrong content")),
    /unexpected ghidra-c6000 source/,
  );
  assert.throws(
    () => patchCompilerSource(Buffer.from("wrong content")),
    /unexpected C6000 pipeline compiler source/,
  );
});

test("requireRegularFiles rejects symlinks and directories", t => {
  const dir = makeTempDir(t);
  const file = join(dir, "real.txt");
  writeFileSync(file, "ok", "utf8");
  requireRegularFiles(file);

  const link = join(dir, "link.txt");
  symlinkSync(file, link);
  assert.throws(() => requireRegularFiles(link), /regular file/);
  assert.throws(() => requireRegularFiles(dir), /regular file/);
});

test("replaceZipMembers preserves order, untouched members, and appends new members sorted", t => {
  const dir = makeTempDir(t);
  const origPath = join(dir, "orig.jar");
  const stagedPath = join(dir, "staged.jar");
  writeFileSync(
    origPath,
    buildMinimalZip(
      [
        ["META-INF/MANIFEST.MF", Buffer.from("Manifest-Version: 1.0\n")],
        ["c6000/C6000PipelineCompiler.class", Buffer.from("old-bytes")],
        ["c6000/Other.class", Buffer.from("keep-me")],
      ],
      "demo-comment",
    ),
  );

  replaceZipMembers(
    origPath,
    stagedPath,
    new Map([
      ["c6000/C6000PipelineCompiler.class", Buffer.from("new-bytes")],
      ["c6000/C6000PipelineCompiler$Z.class", Buffer.from("z-inner")],
      ["c6000/C6000PipelineCompiler$A.class", Buffer.from("a-inner")],
    ]),
  );

  assert.deepEqual(listZipMembers(stagedPath), [
    "META-INF/MANIFEST.MF",
    "c6000/C6000PipelineCompiler.class",
    "c6000/Other.class",
    "c6000/C6000PipelineCompiler$A.class",
    "c6000/C6000PipelineCompiler$Z.class",
  ]);
  assert.equal(readZipMember(stagedPath, "META-INF/MANIFEST.MF").toString(), "Manifest-Version: 1.0\n");
  assert.equal(readZipMember(stagedPath, "c6000/C6000PipelineCompiler.class").toString(), "new-bytes");
  assert.equal(readZipMember(stagedPath, "c6000/Other.class").toString(), "keep-me");
  assert.equal(readZipMember(stagedPath, "c6000/C6000PipelineCompiler$A.class").toString(), "a-inner");
  assert.equal(readZipMember(stagedPath, "c6000/C6000PipelineCompiler$Z.class").toString(), "z-inner");
});

test("installH8Specs promotes __regparam2 and __regparam3 defaults and updates h8.ldefs", t => {
  const dir = makeTempDir(t);
  const langs = join(dir, "languages");
  mkdirSync(langs);
  writeFileSync(
    join(langs, "h8.ldefs"),
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      "<language_definitions>\n" +
      '  <language processor="H8SX" endian="big" size="32" variant="advanced" version="1.0" slafile="h8sx_advanced.sla" processorspec="h8sx_advanced.pspec" id="h8sx:BE:32:advanced">\n' +
      "    <description>Renesas H8SX, advanced mode</description>\n" +
      '    <compiler name="GCC" spec="h8_advanced.cspec" id="default"/>\n' +
      '    <external_name tool="gnu" name="h8300sx"/>\n' +
      "  </language>\n" +
      "</language_definitions>\n",
    "utf8",
  );
  writeFileSync(
    join(langs, "h8_advanced.cspec"),
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      "<compiler_spec>\n" +
      "  <default_proto>\n" +
      '    <prototype name="__stdcall" extrapop="4" stackshift="4">\n' +
      "      <input><pentry minsize=\"1\" maxsize=\"4\"><register name=\"er0\"/></pentry></input>\n" +
      "    </prototype>\n" +
      "  </default_proto>\n" +
      '  <prototype name="__regparam2" extrapop="4" stackshift="4">\n' +
      "    <input><pentry minsize=\"1\" maxsize=\"4\"><register name=\"er0\"/></pentry></input>\n" +
      "  </prototype>\n" +
      '  <prototype name="__regparam3" extrapop="4" stackshift="4">\n' +
      "    <input><pentry minsize=\"1\" maxsize=\"4\"><register name=\"er1\"/></pentry></input>\n" +
      "  </prototype>\n" +
      "</compiler_spec>\n",
    "utf8",
  );

  installH8Specs(langs);

  const ldefs = readFileSync(join(langs, "h8.ldefs"), "utf8");
  assert.match(ldefs, /<compiler name="GCC" spec="h8_advanced\.cspec" id="default" \/>/);
  assert.match(ldefs, /<compiler name="Renesas __regparam2" spec="ft891_h8_regparam2\.cspec" id="__regparam2" \/>/);
  assert.match(ldefs, /<compiler name="Renesas __regparam3" spec="ft891_h8_regparam3\.cspec" id="__regparam3" \/>/);
  assert.ok(ldefs.indexOf("__regparam2") < ldefs.indexOf("__regparam3"));
  assert.ok(ldefs.indexOf("__regparam3") < ldefs.indexOf("external_name"));

  const reg2 = readFileSync(join(langs, "ft891_h8_regparam2.cspec"), "utf8");
  assert.match(reg2, /<default_proto>\s*<prototype name="__regparam2"/);
  assert.match(reg2, /<\/default_proto>\s*<prototype name="__stdcall"/);

  const reg3 = readFileSync(join(langs, "ft891_h8_regparam3.cspec"), "utf8");
  assert.match(reg3, /<default_proto>\s*<prototype name="__regparam3"/);
  assert.match(reg3, /<\/default_proto>\s*<prototype name="__stdcall"/);

  // Missing expected language fails closed.
  writeFileSync(join(langs, "h8.ldefs"), "<language_definitions/>\n", "utf8");
  assert.throws(() => installH8Specs(langs), /h8sx:BE:32:advanced/);
});
