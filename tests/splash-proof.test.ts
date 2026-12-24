/** Provenance failures on fictional bytes; no radio, toolchain or update required. */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import * as proof from "../tools/splash/splashproof.ts";
import * as sim from "../tools/splash/splashsim.ts";

const HEADER =
  "fiction:     file format elf32-h8300\nIdx Name Size VMA LMA File off Algn Flags\n";

function row(
  name: string,
  address: number,
  size: number,
  offset: number,
  flags = "CONTENTS, ALLOC, LOAD, CODE",
  lma: number | null = null,
): string {
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, "0");
  return `  1 ${name} ${hex(size)} ${hex(address)} ${hex(lma === null ? address : lma)} ${hex(offset)} 2**1 ${flags}\n`;
}

test("uses each section file offset, not its runtime address", () => {
  const report = HEADER + row(".a", 0x1234, 1, 3) + row(".b", 0x2000, 2, 0);
  const got = proof.loadable(report, Buffer.from("ABCDEFGH"));
  const flags = ["CONTENTS", "ALLOC", "LOAD", "CODE"];
  assert.ok(
    proof.sectionsEqual(got, {
      ".a": proof.makeSection(0x1234, Buffer.from("D"), flags),
      ".b": proof.makeSection(0x2000, Buffer.from("AB"), flags),
    }),
  );
});

test("overlapping, truncated, or unsupported image fails", async t => {
  const r = row(".a", 10, 2, 0);
  const badRows = [
    row(".b", 11, 1, 1),
    row(".a", 12, 1, 2),
    row(".b", 12, 1, 3),
    row(".b", 12, 1, 1, "CONTENTS, ALLOC, LOAD, CODE", 9),
    row(".b", 12, 1, 1, "ALLOC"),
    row(".b", 0xffffffff, 2, 0),
    "  2 unexpected layout\n",
  ];
  for (const bad of badRows) {
    await t.test(bad.trim(), () => {
      assert.throws(() => proof.loadable(HEADER + r + bad, Buffer.from("ABC")));
    });
  }
});

test("map must pin the whole object contribution in its named output", async t => {
  const loaded: Record<string, proof.Section> = {
    ".fixture": proof.makeSection(0x70000, Buffer.from("setup")),
    ".model_text": proof.makeSection(0x70006, Buffer.from("abR")),
    ".model_glyphs": proof.makeSection(0x70009, Buffer.from("12")),
  };
  const inputs: Record<string, proof.Section> = {
    ".text": proof.makeSection(0, Buffer.from("ab?")),
    ".rodata": proof.makeSection(0, Buffer.from("12")),
  };
  const code = " .text 0x00070006 0x3 display.o\n";
  const glyph = " .rodata 0x00070009 0x2 display.o\n";
  const got = proof.modelContributions(code + glyph, loaded, inputs);
  assert.deepEqual(got[".text"], {
    test_vma: 0x70006,
    bytes: 3,
    sha256: proof.digest(Buffer.from("abR")),
  });
  for (const bad of [
    code,
    code + code + glyph,
    code.replace("06", "00") + glyph,
    code + glyph.replace("0x2", "0x1"),
    code.replace("display.o", "driver.o") + glyph,
  ]) {
    await t.test(bad.trim(), () => {
      assert.throws(() => proof.modelContributions(bad, loaded, inputs));
    });
  }
  loaded[".model_glyphs"] = proof.makeSection(0x70009, Buffer.from("13"));
  assert.throws(() => proof.modelContributions(code + glyph, loaded, inputs), /lettering/);
});

test("linked stock prefix, not the harness tail, must match", async t => {
  const spans: Record<string, readonly [number, number, number]> = { ".tiny": [1, 3, 1] };
  proof.compareStock(
    { ".tiny": proof.makeSection(1, Buffer.from("bc!")) },
    Buffer.from("abcde"),
    spans,
  );
  for (const [data, addr] of [
    [Buffer.from("bd!"), 1],
    [Buffer.from("bc!"), 2],
    [Buffer.from("b"), 1],
    [Buffer.from("bc!!"), 1],
  ] as const) {
    await t.test(`${data.toString()}@${addr}`, () => {
      assert.throws(
        () =>
          proof.compareStock({ ".tiny": proof.makeSection(addr, data) }, Buffer.from("abcde"), spans),
        /fixture mismatch/,
      );
    });
  }
  assert.throws(() => proof.compareStock({}, Buffer.from("abcde"), spans));
});

test("wrong reference script is never executed", t => {
  const root = mkdtempSync(join(tmpdir(), "ft891-splash-proof-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = join(root, "untrusted.py");
  writeFileSync(script, "raise SystemExit(0)\n", "utf8");
  assert.throws(
    () =>
      sim.corroboratePanel(root, script, Buffer.from("synthetic"), {
        runFn() {
          throw new assert.AssertionError({ message: "executed" });
        },
      }),
    /pinned FT-891 Internals/,
  );
  assert.equal(existsSync(join(root, "reference-decoder.py")), false);
});
