/** Offline unit tests for `tools/patchsim.ts` (no Yaesu firmware required). */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  applyRegions,
  composeStack,
  injectStubs,
  readStackSpec,
  validateStackMetadata,
  type AppliedRegion,
  type StockProfileLike,
} from "../tools/patchsim.ts";

function makeProfile(mainBytes: Buffer): StockProfileLike {
  return {
    component: [
      {
        board: "MAIN",
        version: "01-10",
        name: "fictional-main.SFL",
        decoded_bytes: mainBytes.length,
        decoded_sha256: createHash("sha256").update(mainBytes).digest("hex"),
      },
    ],
  };
}

function withFixture(
  fn: (ctx: {
    root: string;
    base: Buffer;
    profile: StockProfileLike;
    makePatch: (name: string, tomlBody: string) => string;
    makeJsonPatch: (
      filename: string,
      regions: Array<{ offset: string; expect?: string; hex: string }>,
      base?: Uint8Array,
    ) => string;
  }) => void,
): void {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ft891-patchsim-test-")));
  try {
    const base = Buffer.concat([Buffer.alloc(0x100, 0x00), Buffer.alloc(0x100, 0xff)]);
    const profile = makeProfile(base);
    const makePatch = (name: string, tomlBody: string): string => {
      const d = join(dir, name);
      mkdirSync(d);
      writeFileSync(join(d, "entry.s"), ".h8300sx\n.text\n.global _fn\n_fn:\n\trts\n");
      writeFileSync(join(d, "patch.toml"), tomlBody);
      return d;
    };
    const makeJsonPatch = (
      filename: string,
      regions: Array<{ offset: string; expect?: string; hex: string }>,
      img: Uint8Array = base,
    ): string => {
      const p = join(dir, filename);
      writeFileSync(
        p,
        JSON.stringify({
          name: "JSON Test Patch",
          version: "1.0",
          note: "Offline unit test",
          targets: {
            main: {
              base_name: "fictional-main.bin",
              base_size: img.length,
              base_sha256: createHash("sha256").update(img).digest("hex"),
              regions,
            },
          },
        }),
      );
      return p;
    };
    fn({ root: dir, base, profile, makePatch, makeJsonPatch });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("readStackSpec parses ptr and metadata", () => {
  withFixture(({ profile, makePatch }) => {
    const d = makePatch(
      "consumer",
      'name = "Consumer"\nversion = "0.1"\nnote = "Test"\n' +
        'requires = ["bus"]\nconflicts = ["other"]\n' +
        "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9004\n" +
        "[[allocations.fram]]\nstart = 0x5800\nend = 0x5804\n" +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.place]]\naddress = 0x120\nsources = ["entry.s"]\nover = "erased"\n' +
        '[[target.main.ptr]]\naddress = 0x100\nsymbol = "_fn"\nover = "erased"\n',
    );
    const spec = readStackSpec(d, { profile });
    assert.equal(spec.id, "consumer");
    assert.deepEqual(spec.requires, ["bus"]);
    assert.deepEqual(spec.conflicts, ["other"]);
    assert.equal(spec.allocations.length, 2);
    assert.equal(spec.targets.main.ptrs.length, 1);
    assert.equal(spec.targets.main.ptrs[0].address, 0x100);
  });
});

test("validateStackMetadata rejects missing req, conflicts, and alloc overlap", () => {
  withFixture(({ profile, makePatch }) => {
    const bus = readStackSpec(
      makePatch(
        "bus",
        'name = "Bus"\nversion = "0.1"\nnote = "Test"\n' +
          "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9004\n" +
          '[target.main]\nrelease = "01-10"\n' +
          '[[target.main.place]]\naddress = 0x120\nsources = ["entry.s"]\nover = "erased"\n',
      ),
      { profile },
    );
    const cons = readStackSpec(
      makePatch(
        "cons",
        'name = "Cons"\nversion = "0.1"\nnote = "Test"\n' +
          'requires = ["bus"]\nconflicts = ["bad"]\n' +
          "[[allocations.main_ram]]\nstart = 0xff9004\nend = 0xff9008\n" +
          '[target.main]\nrelease = "01-10"\n' +
          '[[target.main.place]]\naddress = 0x140\nsources = ["entry.s"]\nover = "erased"\n',
      ),
      { profile },
    );
    const bad = readStackSpec(
      makePatch(
        "bad",
        'name = "Bad"\nversion = "0.1"\nnote = "Test"\n' +
          '[target.main]\nrelease = "01-10"\n' +
          '[[target.main.place]]\naddress = 0x160\nsources = ["entry.s"]\nover = "erased"\n',
      ),
      { profile },
    );
    const overlap = readStackSpec(
      makePatch(
        "overlap",
        'name = "Overlap"\nversion = "0.1"\nnote = "Test"\n' +
          "[[allocations.main_ram]]\nstart = 0xff9002\nend = 0xff9006\n" +
          '[target.main]\nrelease = "01-10"\n' +
          '[[target.main.place]]\naddress = 0x180\nsources = ["entry.s"]\nover = "erased"\n',
      ),
      { profile },
    );
    validateStackMetadata([bus, cons]);
    assert.throws(() => validateStackMetadata([cons]), /requires missing patch/);
    assert.throws(() => validateStackMetadata([bus, cons, bad]), /conflicts with/);
    assert.throws(() => validateStackMetadata([bus, overlap]), /allocation overlap in main_ram/);
  });
});

test("applyRegions detects overlaps and non-erased bytes", () => {
  withFixture(({ base }) => {
    const r1: AppliedRegion = {
      patch: "p1",
      kind: "place",
      address: 0x100,
      data: Buffer.from([0x54, 0x70]),
      erased: true,
      expect: null,
    };
    const r2: AppliedRegion = {
      patch: "p2",
      kind: "ptr",
      address: 0x104,
      data: Buffer.from([0x00, 0x04, 0x01, 0x00]),
      erased: true,
      expect: null,
    };
    const patched = applyRegions("main", base, [r1, r2]);
    assert.deepEqual(Buffer.from(patched.subarray(0x100, 0x102)), Buffer.from([0x54, 0x70]));
    assert.deepEqual(
      Buffer.from(patched.subarray(0x104, 0x108)),
      Buffer.from([0x00, 0x04, 0x01, 0x00]),
    );

    const rDup: AppliedRegion = {
      patch: "p3",
      kind: "ptr",
      address: 0x106,
      data: Buffer.from([0x00, 0x04, 0x02, 0x00]),
      erased: true,
      expect: null,
    };
    assert.throws(() => applyRegions("main", base, [r1, r2, rDup]), /flash overlap/);

    const rNonErased: AppliedRegion = {
      patch: "p4",
      kind: "place",
      address: 0x20,
      data: Buffer.from([0x54, 0x70]),
      erased: true,
      expect: null,
    };
    assert.throws(() => applyRegions("main", base, [rNonErased]), /not erased/);
  });
});

test("injectStubs encodes jmp and protects patched regions", () => {
  withFixture(({ base }) => {
    const r1: AppliedRegion = {
      patch: "p1",
      kind: "hook",
      address: 0x10,
      data: Buffer.from([0x5a, 0x04, 0x01, 0x00]),
      erased: false,
      expect: null,
    };
    const out = injectStubs(base, { 0x20: 0x060124 }, [r1]);
    assert.deepEqual(Buffer.from(out.subarray(0x20, 0x24)), Buffer.from([0x5a, 0x06, 0x01, 0x24]));
    assert.throws(() => injectStubs(base, { 0x10: 0x060124 }, [r1]), /collides with patch/);
  });
});

test("composeStack supports bytes-only patch without linking", () => {
  withFixture(({ base, profile, makePatch }) => {
    const d = makePatch(
      "bytesonly",
      'name = "Bytes Only"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.bytes]]\naddress = 0x10\nhex = "5470"\n',
    );
    const res = composeStack([d], { main: base }, { bindir: "/nonexistent-bindir", profile });
    assert.deepEqual(Buffer.from(res.images.main.subarray(0x10, 0x12)), Buffer.from([0x54, 0x70]));
    assert.equal(res.regions.main.length, 1);
    assert.equal(res.regions.main[0].kind, "bytes");
  });
});

test("read and compose JSON patch alongside TOML patch", () => {
  withFixture(({ base, profile, makePatch, makeJsonPatch }) => {
    const tomlDir = makePatch(
      "bytesonly",
      'name = "Bytes Only"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.bytes]]\naddress = 0x10\nhex = "5470"\n',
    );
    const jp = makeJsonPatch("ft891_testmod.patch.json", [
      { offset: "0x20", expect: "00000000", hex: "5a000180" },
      { offset: "0x180", expect: "ffff", hex: "5470" },
    ]);
    const spec = readStackSpec(jp);
    assert.equal(spec.id, "ft891_testmod");
    assert.equal(spec.targets.main.edits.length, 2);
    assert.deepEqual(Buffer.from(spec.targets.main.edits[0].expect!), Buffer.from([0, 0, 0, 0]));

    const res = composeStack(
      [tomlDir, jp],
      { main: base },
      { bindir: "/nonexistent-bindir", profile },
    );
    assert.deepEqual(Buffer.from(res.images.main.subarray(0x10, 0x12)), Buffer.from([0x54, 0x70]));
    assert.deepEqual(
      Buffer.from(res.images.main.subarray(0x20, 0x24)),
      Buffer.from([0x5a, 0x00, 0x01, 0x80]),
    );
    assert.deepEqual(Buffer.from(res.images.main.subarray(0x180, 0x182)), Buffer.from([0x54, 0x70]));
  });
});

test("JSON patch rejects expect mismatch and flash overlap", () => {
  withFixture(({ base, profile, makePatch, makeJsonPatch }) => {
    const badExpect = makeJsonPatch("bad_expect.patch.json", [
      { offset: "0x20", expect: "deadbeef", hex: "5a000180" },
    ]);
    assert.throws(
      () => composeStack([badExpect], { main: base }, { bindir: "/nonexistent-bindir", profile }),
      /do not match expect/,
    );

    const badLen = makeJsonPatch("bad_len.patch.json", [
      { offset: "0x20", expect: "0000", hex: "5a000180" },
    ]);
    assert.throws(() => readStackSpec(badLen), /expect length must match hex length/);

    const tomlDir = makePatch(
      "collide_toml",
      'name = "Collide"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.bytes]]\naddress = 0x22\nhex = "1234"\n',
    );
    const jp = makeJsonPatch("collide_json.patch.json", [
      { offset: "0x20", expect: "00000000", hex: "5a000180" },
    ]);
    assert.throws(
      () => composeStack([tomlDir, jp], { main: base }, { bindir: "/nonexistent-bindir", profile }),
      /flash overlap/,
    );
  });
});

test("TOML bytes expect enforced in composeStack", () => {
  withFixture(({ base, profile, makePatch }) => {
    const badToml = makePatch(
      "bad_toml_expect",
      'name = "Bad TOML expect"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.bytes]]\naddress = 0x20\nhex = "5470"\nexpect = "ffff"\n',
    );
    assert.throws(
      () => composeStack([badToml], { main: base }, { bindir: "/nonexistent-bindir", profile }),
      /do not match expect/,
    );

    const goodToml = makePatch(
      "good_toml_expect",
      'name = "Good TOML expect"\nversion = "0.1"\nnote = "Test"\n' +
        '[target.main]\nrelease = "01-10"\n' +
        '[[target.main.bytes]]\naddress = 0x20\nhex = "5470"\nexpect = "0000"\n',
    );
    const res = composeStack([goodToml], { main: base }, { bindir: "/nonexistent-bindir", profile });
    assert.deepEqual(Buffer.from(res.images.main.subarray(0x20, 0x22)), Buffer.from([0x54, 0x70]));
  });
});
