/** Spec and JSON checks with fictional data; no H8 tools or firmware required. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { buildTar } from "../tools/h8cc.ts";
import {
  buildPatch,
  checkHookSymbols,
  checkRomSections,
  linkerScript,
  makeRegion,
  PATCH_ID,
  patchDocument,
  readImages,
  readSpec,
  type StockComponent,
  type StockProfileLike,
  writePatch,
} from "../tools/patchbuild.ts";
import { linkMapSymbols } from "./h8/patch/verify.ts";

const SPEC = `
name = "Fictional patch"
version = "0.1"
note = "Not for a radio."

[target.main]
release = "01-10"

[[target.main.place]]
address = 2
sources = ["helper.s", "routine.c"]
headers = ["c/fixture.h"]
size = 4

[[target.main.hook]]
address = 8
insn = "jsr"
symbol = "_feature"

[[target.main.bytes]]
address = 15
hex = "AB"

[target.main.symbols]
_stock = 0xff0200
`;

const MAIN = Buffer.from([0x80, 0x81, 0xff, 0xff, 0xff, 0xff, 0x86, 0x87, 8, 9, 10, 11, 12, 13, 14, 15]);
const PANEL = Buffer.from([...MAIN].reverse());

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function component(board: string, image: Buffer, version: string): StockComponent {
  return {
    board: board.toUpperCase(),
    version,
    name: `fictional-${board}.SFL`,
    decoded_bytes: image.length,
    decoded_sha256: sha256(image),
  };
}

function makeFixture(t: test.TestContext) {
  const rawRoot = mkdtempSync(join(tmpdir(), "ft891-test-patchbuild-"));
  t.after(() => rmSync(rawRoot, { recursive: true, force: true }));
  const root = realpathSync.native(rawRoot);
  mkdirSync(join(root, "c"));
  for (const name of ["helper.s", "routine.c", "c/fixture.h"]) {
    writeFileSync(join(root, name), "");
  }
  const profile: StockProfileLike = {
    component: [component("main", MAIN, "01-10"), component("panel", PANEL, "01-01")],
  };
  const specPath = join(root, "patch.toml");
  const mainPath = join(root, "misleading-panel-name.bin");
  writeFileSync(mainPath, MAIN);
  const panelPath = join(root, "other-name.bin");
  writeFileSync(panelPath, PANEL);

  const spec = (text: string = SPEC) => {
    writeFileSync(specPath, text, "utf8");
    return readSpec(specPath, { profile });
  };
  const linked = (s: ReturnType<typeof readSpec>) => ({
    main: [s.targets.main.places[0].region(Buffer.from("code")), makeRegion(8, Buffer.from("hook"))],
  });
  return { root, profile, specPath, mainPath, panelPath, spec, linked };
}

test("reads relative sources and stock symbols", t => {
  const f = makeFixture(t);
  const target = f.spec().targets.main;
  assert.equal(target.places.length, 1);
  const [place] = target.places;
  assert.deepEqual(place.sources, ["helper.s", "routine.c"]);
  assert.deepEqual(place.headers, ["c/fixture.h"]);
  assert.equal(place.over, "erased");
  assert.deepEqual(target.symbols, { _stock: 0xff0200 });
});

test("link script places all text before rodata", t => {
  const f = makeFixture(t);
  const target = f.spec(SPEC.replace("_stock =", "SECTIONS =")).targets.main;
  const script = linkerScript(target, [["helper.o", "routine.o"]], ["hook.o"]);
  assert.ok(script.includes(".place0 0x2 :"));
  assert.ok(script.includes(".hook0 0x8 :"));
  assert.ok(script.includes('"SECTIONS" = 0xff0200;'));
  assert.ok(script.indexOf("routine.o(.text") < script.indexOf("helper.o(.rodata"));
  assert.ok(script.includes("*(COMMON)"));
  assert.ok(script.includes("SIZEOF(.unsupported) == 0"));
});

test("link map symbols keep H8 ELF spelling", () => {
  const listing = "                0x00000040                _patch_test\n";
  assert.deepEqual(linkMapSymbols(listing), { _patch_test: 0x40 });
});

test("ROM sections need read-only loaded bytes", () => {
  const row = (name: string, size: number, flags: string) =>
    `  3 ${name} ${size.toString(16).padStart(8, "0")}  00000000  00000000  00000036  2**0  ${flags}\n`;
  checkRomSections("test.s", row(".text", 2, "CONTENTS, ALLOC, LOAD, READONLY, CODE"));
  checkRomSections("test.s", row(".text.empty", 0, "ALLOC, CODE"));
  for (const [name, flags] of [
    [".rodata.writable", "CONTENTS, ALLOC, LOAD, DATA"],
    [".text.nobits", "ALLOC, READONLY, CODE"],
    [".rodata.tls", "CONTENTS, ALLOC, LOAD, READONLY, DATA, THREAD_LOCAL"],
  ] as const) {
    assert.throws(() => checkRomSections("test.s", row(name, 2, flags)), /ROM bytes/);
  }
});

test("hook must resolve to an exported symbol inside a place", t => {
  const f = makeFixture(t);
  const hooks = f.spec().targets.main.hooks;
  const places = [makeRegion(2, Buffer.from("code"))];
  for (const binding of ["g     F", " w    F"]) {
    checkHookSymbols(hooks, places, `00000002 ${binding} .place0 00000000 _feature`);
  }
  for (const line of [
    "00000002 g       *ABS* 00000000 _feature",
    "00000002 l     F .place0 00000000 _feature",
    "00000003 g     F .place0 00000000 _feature",
    "00000006 g     F .place0 00000000 _feature",
    "00000000         *UND* 00000000 _feature",
  ]) {
    assert.throws(() => checkHookSymbols(hooks, places, line), /placed symbol/);
  }
});

test("literal-only build does not need tools and can write inside git", t => {
  const f = makeFixture(t);
  f.spec(SPEC.split("[[target.main.place]]")[0] + '[[target.main.bytes]]\naddress = 15\nhex = "ab"\n');
  const gitInit = spawnSync("git", ["init", "-q", f.root]);
  assert.equal(gitInit.status, 0);
  const outPath = join(f.root, "out.json");
  const noTools = (): string => {
    throw new Error("no H8 tools");
  };
  assert.throws(
    () => buildPatch(f.specPath, outPath, { images: [f.mainPath], getBinutils: noTools }),
    /outside Git\/jj/,
  );
  assert.equal(existsSync(outPath), false);

  buildPatch(f.specPath, outPath, { getBinutils: noTools });
  assert.throws(() => buildPatch(f.specPath, outPath, { getBinutils: noTools }), /new output file/);
  assert.throws(
    () => buildPatch(f.specPath, f.specPath, { overwrite: true, getBinutils: noTools }),
    /build input/,
  );
  writeFileSync(outPath, "stale");
  buildPatch(f.specPath, outPath, { overwrite: true, getBinutils: noTools });
  const target = JSON.parse(readFileSync(outPath, "utf8")).targets.main;
  assert.equal(target.base_name, "AH065_M_V0110.bin");
  assert.deepEqual(target.regions, [{ offset: "0xf", hex: "ab" }]);
});

test("bad specs are rejected with descriptive errors", t => {
  const f = makeFixture(t);
  const cases: ReadonlyArray<readonly [string, string, RegExp]> = [
    ['version = "0.1"', "version = 1", /version/],
    ["target.main", "target.dsp", /unsupported target/],
    ['release = "01-10"', 'release = "00-00"', /release/],
    ["address = 2", "address = 3", /even/],
    ["address = 8", "address = 7", /even/],
    ["address = 2", "address = true", /integer/],
    ["address = 8", "address = 14", /outside/],
    ["address = 8", "address = 4", /overlap/],
    ["address = 15", "address = -1", /outside/],
    ["address = 15", "address = 16", /outside/],
    ['hex = "AB"', 'hex = "A"', /hex/],
    ['hex = "AB"', 'hex = ""', /hex/],
    ['insn = "jsr"', 'insn = "bra"', /jsr or jmp/],
    ['symbol = "_feature"', 'symbol = "_bad;"', /symbol/],
    ['symbol = "_feature"', 'symbol = "_stock"', /placed symbol/],
    ['"helper.s", "routine.c"', "", /sources/],
    ['"helper.s"', '"helper.o"', /sources/],
    ['"helper.s"', '"../helper.s"', /relative/],
    ['"helper.s"', '"/helper.s"', /relative/],
    ['"helper.s"', '"missing.s"', /missing/],
    ["size = 4", "size = 0", /size/],
    ["size = 4", 'over = "auto"', /over/],
    ["size = 4", "sizes = 4", /sizes/],
    ["_stock = 0xff0200", "_stock = 0x1000000", /24-bit/],
  ];
  for (const [oldStr, newStr, pattern] of cases) {
    assert.throws(() => f.spec(SPEC.replace(oldStr, newStr)), pattern, `case: ${newStr}`);
  }
});

test("subdir symlink is not accepted as a source", t => {
  const f = makeFixture(t);
  symlinkSync(join(f.root, "helper.s"), join(f.root, "alias.s"));
  assert.throws(() => f.spec(SPEC.replace('"helper.s"', '"alias.s"')), /symlink/);
});

test("layout checks linked lengths and overlap", t => {
  const f = makeFixture(t);
  const spec = f.spec();
  assert.throws(() => spec.targets.main.places[0].region(Buffer.from("bad")), /expected 4 bytes, got 3/);
  for (const [regions, pattern] of [
    [[makeRegion(13, Buffer.from("3+1!"))], /outside/],
    [[makeRegion(3, Buffer.alloc(0))], /empty/],
    [[makeRegion(14, Buffer.from("xy"))], /overlap/],
    [[makeRegion(4, Buffer.from("abc")), makeRegion(2, Buffer.from("def"))], /overlap/],
  ] as const) {
    assert.throws(() => patchDocument(spec, { main: regions }, {}), pattern);
  }
  const doc = patchDocument(spec, { main: [makeRegion(0, Buffer.from("x")), makeRegion(1, Buffer.from("y"))] }, {});
  assert.deepEqual(
    doc.targets.main.regions.map(r => r.offset),
    ["0x0", "0x1", "0xf"],
  );
});

test("JSON without an image matches 891flash shape", t => {
  const f = makeFixture(t);
  const spec = f.spec();
  const result = patchDocument(spec, f.linked(spec), {});
  const rootName = basename(spec.root);
  const expected = {
    ...(PATCH_ID.test(rootName) ? { id: rootName } : {}),
    name: "Fictional patch",
    version: "0.1",
    note: "Not for a radio.",
    targets: {
      main: {
        base_name: "fictional-main.bin",
        base_size: 16,
        base_sha256: sha256(MAIN),
        regions: [
          { offset: "0x2", hex: "636f6465" },
          { offset: "0x8", hex: "686f6f6b" },
          { offset: "0xf", hex: "ab" },
        ],
      },
    },
  };
  assert.deepEqual(result, expected);
});

test("image matches by fingerprint not name, order, or size alone", t => {
  const f = makeFixture(t);
  let spec = f.spec(
    `${SPEC}\n[target.panel]\nrelease = "01-01"\n[[target.panel.bytes]]\naddress = 0\nhex = "00"\n`,
  );
  assert.deepEqual(readImages([f.panelPath, f.mainPath], spec), { panel: PANEL, main: MAIN });
  assert.deepEqual(readImages([], spec), {});
  assert.throws(() => readImages([f.panelPath], spec), /missing.*main/);
  assert.throws(() => readImages([f.mainPath, f.mainPath], spec), /duplicate.*main/);

  spec = f.spec();
  for (const wrong of [
    PANEL,
    MAIN.subarray(0, MAIN.length - 1),
    Buffer.concat([MAIN, Buffer.from("!")]),
    Buffer.concat([Buffer.from("!"), MAIN.subarray(1)]),
  ]) {
    writeFileSync(f.panelPath, wrong);
    assert.throws(() => readImages([f.panelPath], spec), /size and SHA-256/);
  }
});

test("private JSON uses original spans and full result hash", t => {
  const f = makeFixture(t);
  const spec = f.spec();
  const images = readImages([f.mainPath], spec);
  const target = patchDocument(spec, f.linked(spec), images).targets.main;
  assert.deepEqual(
    target.regions.map(r => r.expect),
    ["ffffffff", "08090a0b", "0f"],
  );
  const expected = Buffer.concat([
    Buffer.from([0x80, 0x81]),
    Buffer.from("code"),
    Buffer.from([0x86, 0x87]),
    Buffer.from("hook"),
    Buffer.from([0x0c, 0x0d, 0x0e, 0xab]),
  ]);
  assert.equal(target.result_sha256, sha256(expected));
});

test("erased placement is checked at every byte but stock is allowed", t => {
  const f = makeFixture(t);
  const bad = Buffer.from(MAIN);
  bad[5] = 0xfe;
  f.profile.component[0] = component("main", bad, "01-10");
  writeFileSync(f.mainPath, bad);
  let spec = f.spec();
  assert.throws(() => patchDocument(spec, f.linked(spec), readImages([f.mainPath], spec)), /not erased/);
  spec = f.spec(SPEC.replace("size = 4", 'size = 4\nover = "stock"'));
  const doc = patchDocument(spec, f.linked(spec), readImages([f.mainPath], spec));
  assert.equal(doc.targets.main.regions[0].expect, "fffffffe");
});

test("private output is exclusive and refused inside checkouts", t => {
  const f = makeFixture(t);
  const spec = f.spec();
  const doc = patchDocument(spec, f.linked(spec), readImages([f.mainPath], spec));
  const git = join(f.root, "git");
  const worktree = join(f.root, "worktree");
  const jj = join(f.root, "jj");
  assert.equal(spawnSync("git", ["init", "-q", git]).status, 0);
  mkdirSync(worktree);
  writeFileSync(join(worktree, ".git"), "gitdir: elsewhere", "utf8");
  mkdirSync(join(jj, ".jj"), { recursive: true });
  const alias = join(f.root, "alias");
  symlinkSync(git, alias, "dir");
  for (const parent of [git, worktree, jj, alias]) {
    const out = join(parent, "out.json");
    assert.throws(() => writePatch(out, doc, { private: true }), /outside Git\/jj/);
    assert.equal(existsSync(out), false);
  }
  const priv = join(f.root, "private.json");
  writePatch(priv, doc, { private: true });
  assert.deepEqual(JSON.parse(readFileSync(priv, "utf8")), doc);
  assert.equal(statSync(priv).mode & 0o777, 0o600);

  const dangling = join(f.root, "dangling.json");
  symlinkSync(join(f.root, "absent.json"), dangling);
  for (const existing of [priv, dangling]) {
    assert.throws(() => writePatch(existing, doc, { private: true }), /new output file/);
  }
  assert.deepEqual(JSON.parse(readFileSync(priv, "utf8")), doc);
  assert.equal(existsSync(dangling), false);

  writePatch(priv, { new: true }, { private: true, overwrite: true });
  assert.deepEqual(JSON.parse(readFileSync(priv, "utf8")), { new: true });
  assert.equal(statSync(priv).mode & 0o777, 0o600);
  for (const unsafe of [dangling, git, join(git, "out.json")]) {
    assert.throws(() => writePatch(unsafe, doc, { private: true, overwrite: true }));
  }
  assert.equal(lstatSync(dangling).isSymbolicLink(), true);
});

test("private output is refused in an explicit markerless worktree", t => {
  const f = makeFixture(t);
  const git = join(f.root, "metadata");
  const tree = join(f.root, "worktree");
  assert.equal(spawnSync("git", ["init", "--bare", "-q", git]).status, 0);
  mkdirSync(tree);
  const out = join(tree, "private.json");
  const spec = f.spec();
  const doc = patchDocument(spec, f.linked(spec), readImages([f.mainPath], spec));

  const origGitDir = process.env.GIT_DIR;
  const origGitWorkTree = process.env.GIT_WORK_TREE;
  t.after(() => {
    if (origGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = origGitDir;
    if (origGitWorkTree === undefined) delete process.env.GIT_WORK_TREE;
    else process.env.GIT_WORK_TREE = origGitWorkTree;
  });

  process.env.GIT_DIR = git;
  process.env.GIT_WORK_TREE = tree;
  assert.throws(() => writePatch(out, doc, { private: true }), /outside Git\/jj/);
  assert.equal(existsSync(out), false);

  assert.equal(spawnSync("git", ["--git-dir", git, "config", "core.bare", "false"]).status, 0);
  assert.equal(spawnSync("git", ["--git-dir", git, "config", "core.worktree", tree]).status, 0);
  delete process.env.GIT_WORK_TREE;
  const active = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  assert.equal(active.status, 0);
  assert.equal(active.stdout.replace(/\n$/, ""), tree);
  assert.throws(() => writePatch(out, doc, { private: true }), /outside Git\/jj/);
  assert.equal(existsSync(out), false);
});

test("reads ptrs, allocations, dependencies, and stackable document", t => {
  const f = makeFixture(t);
  const v2Spec = `
name = "Stackable v2 patch"
version = "0.2"
note = "Tests ptrs, allocations, requires, conflicts, and expect."
requires = ["key-bus"]
conflicts = ["modekeys"]

[allocations]
main_ram = [{ start = 0xff9020, end = 0xff9024, note = "state" }]
fram = [{ start = 0x5800, end = 0x5810, note = "persist" }]
main_slots = [{ start = 0x40000, end = 0x40010, note = "table" }]

[target.main]
release = "01-10"

[[target.main.place]]
address = 2
sources = ["helper.s"]
size = 4

[[target.main.hook]]
address = 8
insn = "jsr"
symbol = "_feature"
expect = "08090a0b"

[[target.main.ptr]]
address = 12
symbol = "_feature"
over = "erased"

[target.main.symbols]
_stock = 0xff0200
`;
  const spec = f.spec(v2Spec);
  assert.deepEqual(spec.requires, ["key-bus"]);
  assert.deepEqual(spec.conflicts, ["modekeys"]);
  assert.equal(spec.allocations.main_ram[0].start, 0xff9020);
  assert.equal(spec.allocations.fram[0].end, 0x5810);
  assert.equal(spec.allocations.main_slots[0].end, 0x40010);
  const target = spec.targets.main;
  assert.equal(target.ptrs.length, 1);
  assert.deepEqual(target.ptrs[0].resolvedExpect(), Buffer.from([0xff, 0xff, 0xff, 0xff]));

  const script = linkerScript(target, [["helper.o"]], ["hook.o"], ["ptr.o"]);
  assert.ok(script.includes("__place0_text_end = .;"));
  assert.ok(script.includes(".ptr0 0xc : { ptr.o(.text) }"));

  const linked = {
    main: [
      target.places[0].region(Buffer.from("code")),
      makeRegion(8, Buffer.from("hook"), { expect: Buffer.from([0x08, 0x09, 0x0a, 0x0b]) }),
      makeRegion(12, Buffer.from([0x00, 0x00, 0x00, 0x02]), {
        erased: true,
        expect: Buffer.from([0xff, 0xff, 0xff, 0xff]),
      }),
    ],
  };
  const doc = patchDocument(spec, linked, {}, { stackable: true });
  assert.equal(doc.allocations?.main_ram?.[0].start, 0xff9020);
  assert.equal(doc.allocations?.fram?.[0].end, 0x5810);
  assert.deepEqual(doc.allocations, patchDocument(spec, linked, {}).allocations);
  assert.deepEqual(doc.requires, ["key-bus"]);
  assert.deepEqual(doc.conflicts, ["modekeys"]);
  assert.equal("result_sha256" in doc.targets.main, false);
  assert.deepEqual(
    doc.targets.main.regions.map(r => r.expect),
    ["ffffffff", "08090a0b", "ffffffff"],
  );

  // Expect mismatch against an image must fail closed
  const badLinked = {
    main: [
      target.places[0].region(Buffer.from("code")),
      makeRegion(8, Buffer.from("hook"), { expect: Buffer.from([0xde, 0xad, 0xbe, 0xef]) }),
    ],
  };
  assert.throws(
    () => patchDocument(spec, badLinked, readImages([f.mainPath], spec)),
    /expect mismatch/,
  );
});

test("buildTar produces a valid ustar archive readable by tar", t => {
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-h8cc-tar-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const tarBuf = buildTar([
    { name: "c/fixture.h", data: Buffer.from("int x;\n", "utf8") },
    { name: "routine.c", data: Buffer.from('#include "fixture.h"\n', "utf8") },
  ]);
  const res = spawnSync("tar", ["xf", "-"], { cwd: tmp, input: tarBuf });
  assert.ifError(res.error);
  assert.equal(res.status, 0);
  assert.equal(readFileSync(join(tmp, "c/fixture.h"), "utf8"), "int x;\n");
  assert.equal(readFileSync(join(tmp, "routine.c"), "utf8"), '#include "fixture.h"\n');
});
