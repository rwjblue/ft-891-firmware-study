/** Check real H8 links against a fictional image or a pinned 891flash patch. */

import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { binutils, ROOT, runChecked, SubprocessError } from "../../../tools/h8cc.ts";
import {
  linkTarget,
  patchDocument,
  Place,
  readImages,
  readSpec,
  type PatchTargetDoc,
  type Target,
} from "../../../tools/patchbuild.ts";

export const FIXTURE = import.meta.dirname;
export const PIN = "80c6c2838abe86ac4e0b9ad85d46b2265f705943";

function requireCond(condition: boolean, error: string): void {
  if (!condition) throw new Error(error);
}

export function writes(target: Pick<PatchTargetDoc, "regions">): Map<number, Buffer> {
  const map = new Map<number, Buffer>();
  for (const r of target.regions) {
    map.set(parseInt(r.offset, 16), Buffer.from(r.hex, "hex"));
  }
  return map;
}

export function linkMapSymbols(listing: string): Record<string, number> {
  const result: Record<string, number> = {};
  const re = /^[ \t]*(0x[0-9a-fA-F]+)[ \t]+([A-Za-z_][A-Za-z_0-9]*)[ \t]*$/gm;
  for (const match of listing.matchAll(re)) {
    result[match[2]] = parseInt(match[1], 16);
  }
  return result;
}

function mapsEqual(a: Map<number, Buffer>, b: Map<number, Buffer>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const other = b.get(k);
    if (!other || !v.equals(other)) return false;
  }
  return true;
}

export function rejectRam(work: string, bindir: string, target: Target): void {
  const cases: ReadonlyArray<readonly [string, string | null]> = [
    [".data\n.byte 5\n", null],
    [".bss\n.space 2\n", null],
    [".comm _ram,2,2\n", "common symbol"],
    ['.section .rodata.writable,"aw",@progbits\n.byte 7\n', "ROM bytes"],
    ['.section .text.nobits,"ax",@nobits\n.space 4\n', "ROM bytes"],
  ];
  cases.forEach(([assembly, diagnostic], i) => {
    const source = join(work, `ram${i}.s`);
    writeFileSync(source, `.h8300sx\n.text\n\trts\n${assembly}`, "ascii");
    const bad: Target = {
      ...target,
      places: [new Place(0x40, [basename(source)], [], "erased", null)],
      hooks: [],
      edits: [],
      symbols: {},
      ptrs: [],
    };
    let rejected = false;
    try {
      linkTarget(bad, work, bindir, null, join(work, `reject${i}`));
    } catch (error) {
      rejected = true;
      if (error instanceof SubprocessError) {
        if (diagnostic !== null || error.cmd[0] !== join(bindir, "h8300-elf-ld")) {
          throw error;
        }
      } else if (error instanceof Error) {
        if (diagnostic === null || !error.message.includes(diagnostic)) {
          throw error;
        }
      } else {
        throw error;
      }
    }
    if (!rejected) {
      throw new Error(`patch accepted RAM input: ${assembly.split("\n")[0]}`);
    }
  });
}

export function synthetic(work: string, bindir: string, gccImage?: string): void {
  const base = Buffer.alloc(512, 0xff);
  base.write("test", 0, "ascii");
  base.write("call", 0x20, "ascii");
  base.write("jump", 0x28, "ascii");
  base.write("old code", 0x40, "ascii");
  base.write("ab", 0x180, "ascii");
  const image = join(work, "fictional.bin");
  writeFileSync(image, base);
  const profile = {
    component: [
      {
        board: "MAIN",
        version: "01-10",
        name: "fictional.SFL",
        decoded_bytes: base.length,
        decoded_sha256: createHash("sha256").update(base).digest("hex"),
      },
    ],
  };
  const spec = readSpec(join(FIXTURE, "patch.toml"), { profile });
  const target = spec.targets.main;
  const link = join(work, "link");
  const linked = { main: linkTarget(target, spec.root, bindir, gccImage, link) };
  const doc = patchDocument(spec, linked, readImages([image], spec)).targets.main;
  const regions = writes(doc);

  const symbols = linkMapSymbols(readFileSync(join(link, "linked.map"), "utf8"));
  for (const hook of target.hooks) {
    const opcode = hook.insn === "jsr" ? 0x5e : 0x5a;
    const symAddr = symbols[hook.symbol];
    const expected = Buffer.from([
      opcode,
      (symAddr >> 16) & 0xff,
      (symAddr >> 8) & 0xff,
      symAddr & 0xff,
    ]);
    requireCond(
      regions.get(hook.address)?.equals(expected) === true,
      `hook 0x${hook.address.toString(16)} disagrees with link map`,
    );
  }

  const flat = join(work, "flat.bin");
  runChecked([
    join(bindir, "h8300-elf-objcopy"),
    "--gap-fill=0xff",
    "-O",
    "binary",
    join(link, "linked.elf"),
    flat,
  ]);
  const blob = readFileSync(flat);
  const start = 0x20; // The first hook is the lowest address in the ELF.
  for (const place of target.places) {
    const code = regions.get(place.address)!;
    const offset = place.address - start;
    requireCond(
      code.equals(blob.subarray(offset, offset + code.length)),
      `place 0x${place.address.toString(16)} disagrees with objcopy`,
    );
  }
  const table = symbols._fixture_words - start;
  requireCond(
    blob.subarray(table, table + 8).equals(Buffer.from("123456789abcdef0", "hex")),
    "missing C read-only table",
  );

  const applied = Buffer.from(base);
  for (const row of doc.regions) {
    const offset = parseInt(row.offset, 16);
    const data = regions.get(offset)!;
    const end = offset + data.length;
    requireCond(
      Buffer.from(row.expect!, "hex").equals(applied.subarray(offset, end)),
      "wrong expect bytes",
    );
    data.copy(applied, offset);
  }
  const expected = Buffer.from(base);
  blob.copy(expected, start);
  expected[0x180] = 0xd0;
  expected[0x181] = 0xc0;
  requireCond(
    applied.equals(expected),
    "patched image disagrees with whole-ELF objcopy and literal edit",
  );
  requireCond(
    doc.result_sha256 === createHash("sha256").update(expected).digest("hex"),
    "wrong result SHA-256",
  );

  rejectRam(work, bindir, target);
  let compiler = ["h8300-linux-gnu-gcc", "-dumpfullversion"];
  if (gccImage) {
    compiler = [
      "docker",
      "run",
      "--pull=never",
      "--rm",
      "--network",
      "none",
      "--read-only",
      gccImage,
      ...compiler,
    ];
  }
  const version = runChecked(compiler).toString("utf8").trim();
  console.log(`H8 GCC ${version}: placements, both hooks and full fictional image match`);
}

export function upstream(work: string, bindir: string, checkout: string): void {
  const inputs = new Map<string, Buffer>();
  const manifest = join(ROOT, "data/ifshift-source.sha256");
  for (const line of readFileSync(manifest, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [expected, name] = trimmed.split(/\s+/, 2);
    const data = runChecked([
      "git",
      "--no-replace-objects",
      "-C",
      checkout,
      "cat-file",
      "blob",
      `${PIN}:${name}`,
    ]);
    requireCond(
      createHash("sha256").update(data).digest("hex") === expected,
      `${name}: SHA-256 mismatch`,
    );
    inputs.set(basename(name), data);
  }
  writeFileSync(join(work, "ifshift_preserve.s"), inputs.get("ifshift_preserve.s")!);
  const specDest = join(work, "ifshift.toml");
  copyFileSync(join(FIXTURE, "ifshift.toml"), specDest);
  const spec = readSpec(specDest);
  const linked = {
    main: linkTarget(spec.targets.main, spec.root, bindir, null, join(work, "link")),
  };
  const built = patchDocument(spec, linked, {}).targets.main;
  const released = (
    JSON.parse(inputs.get("ft891_ifshift_preserve.patch.json")!.toString("utf8")) as {
      targets: { main: PatchTargetDoc };
    }
  ).targets.main;
  for (const key of ["base_name", "base_size", "base_sha256"] as const) {
    requireCond(
      built[key] === released[key],
      `IF-shift ${key} disagrees with the published patch`,
    );
  }
  requireCond(
    mapsEqual(writes(built), writes(released)),
    "IF-shift regions disagree with the published patch",
  );
  console.log("IF-shift: 86-byte placement and both jsr hooks match 891flash (no C compiler)");
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "gcc-image": { type: "string" },
      upstream: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log("usage: mise run test-patch [--gcc-image IMAGE | --upstream PATH]");
    return;
  }
  if (values["gcc-image"] && values.upstream) {
    process.stderr.write("test-patch: --gcc-image and --upstream are mutually exclusive\n");
    process.exit(2);
  }
  try {
    const bindir = binutils();
    const temp = mkdtempSync(join(tmpdir(), "ft891-test-patch-"));
    try {
      if (values.upstream === undefined) {
        synthetic(temp, bindir, values["gcc-image"]);
      } else {
        upstream(temp, bindir, values.upstream);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`test-patch: ${message}\n`);
    process.exit(1);
  }
}

if (import.meta.main) {
  main();
}
