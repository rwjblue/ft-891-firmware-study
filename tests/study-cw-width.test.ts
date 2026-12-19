import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { widthReadings } from "../tools/study-cw-width.ts";

const root = resolve(import.meta.dirname, "..");
const task = join(root, "mise/tasks/study");
const imageName = "-fictional MAIN";
const badStock = "study: expected decoded stock MAIN (size and SHA-256 must match)\n";
const usage = "usage: python -m ft891study cw-width [-h] [--assembly] main\n";
const rootUsage = "usage: python -m ft891study [-h]\n"
  + "                            {fram-verify,fram-diff,inventory,menus,functions,cat,dsp,cw-width,map,progress} ...\n";
const report = `17 CW widths agree; display index = CW code + 3
Code  Width (Hz)  WDH-off fallback
   0         258
   1        4660
   2          55  narrow
   3        1025
   4       65281
   5         512
   6          90
   7         256
   8        2048
   9       32769
  10       16384
  11           1
  12       65535
  13        4097
  14         111  normal
  15           0
  16       43981
`;

function fictionalMain(): Buffer {
  const image = Buffer.alloc(0x20000);
  image[0x1f6cf] = 3;
  image[0x1f58f] = 14;
  image[0x1f59b] = 2;
  const words = Buffer.from("0102123400370401ff010200005a01000800800140000001ffff1001006f0000abcd", "hex");
  words.copy(image, 0x1f59e);
  words.copy(image, 0x1f6f8); // Three words into the display table, with nonmatching leading data.
  return image;
}

function fixture(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "study-cw-width-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const bin = join(cwd, "bin");
  for (const dir of ["tools", "data", "bin"]) mkdirSync(join(cwd, dir));
  for (const source of ["study", "study-cw-width", "stock-main", "firmware-map", "map-source", "toml"]) {
    cpSync(join(root, `tools/${source}.ts`), join(cwd, `tools/${source}.ts`));
  }
  cpSync(join(root, "package.json"), join(cwd, "package.json"));
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"));
  symlinkSync(process.execPath, join(bin, "node"));
  const profile = join(cwd, "data/stock-2022-12.toml");
  const imagePath = join(cwd, "fictional MAIN; $literal");
  symlinkSync(imagePath, join(cwd, imageName));
  const image = fictionalMain();
  function pin(bytes: Buffer) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(profile, `[[component]]\nboard = "MAIN"\ndecoded_bytes = ${bytes.length}\ndecoded_sha256 = "${digest}"\n`);
    writeFileSync(imagePath, bytes);
  }
  pin(image);
  const tool = join(bin, "h8300-elf-objdump");
  const log = join(cwd, "argv");
  function run(args: string[], { columns = "80", input = "", fail = "" } = {}) {
    const env = { ...process.env, PATH: bin, COLUMNS: columns, NODE_OPTIONS: "", CW_ARGV: log, CW_FAIL: fail };
    const result = spawnSync("/bin/bash", [task, "cw-width", ...args], { cwd, env, input, encoding: "utf8" });
    assert.ifError(result.error);
    return [result.status, result.stdout, result.stderr] as const;
  }
  return { image, imagePath, log, pin, profile, run, tool };
}

test("widthReadings decodes both big-endian tables and WDH-off roles without changing the image", () => {
  const image = fictionalMain();
  assert.deepEqual(widthReadings(image), {
    bias: 3, normal: 14, narrow: 2,
    widths: [258, 4660, 55, 1025, 65281, 512, 90, 256, 2048, 32769, 16384, 1, 65535, 4097, 111, 0, 43981],
  });
  assert.deepEqual(image, fictionalMain());
  for (const end of [0x1f6cf, 0x1f719]) {
    assert.throws(() => widthReadings(image.subarray(0, end)), /image too small to hold CW width tables/);
  }
});

test("study cw-width prints the exact report through the Node-only dispatcher", t => {
  const { log, run, tool } = fixture(t);
  writeFileSync(tool, `#!/bin/bash\nprintf invoked > "$CW_ARGV"\nexit 99\n`, { mode: 0o755 });
  assert.deepEqual(run(["--", imageName]), [0, report, ""]);
  assert.throws(() => readFileSync(log), { code: "ENOENT" });
});

test("study cw-width gates size and SHA-256 before parsing or discovering objdump", t => {
  const { image, imagePath, profile, run } = fixture(t);
  const wrongHash = Buffer.from(image);
  wrongHash[0x1f59e] ^= 1; // The standalone table would also fail the cross-check.
  for (const bytes of [image.subarray(0, -1), Buffer.concat([image, Buffer.of(0)]), wrongHash]) {
    writeFileSync(imagePath, bytes);
    assert.deepEqual(run(["--assembly", "--", imageName]), [1, "", badStock]);
  }
  cpSync(join(root, "data/stock-2022-12.toml"), profile);
  writeFileSync(imagePath, Buffer.alloc(393216));
  assert.deepEqual(run(["--", imageName]), [1, "", badStock]);
  assert.deepEqual(run(["./missing MAIN"]), [1, "", "study: [Errno 2] No such file or directory: 'missing MAIN'\n"]);
  assert.deepEqual(run([""]), [1, "", "study: [Errno 21] Is a directory: '.'\n"]);
});

test("study cw-width rejects lookup mismatches and invalid fallback codes before reporting", t => {
  const { pin, run } = fixture(t);
  for (const [offset, value, message] of [
    [0x1f59e, 0, "standalone CW widths disagree with the display lookup"],
    [0x1f719, 0, "standalone CW widths disagree with the display lookup"],
    [0x1f6cf, 0, "standalone CW widths disagree with the display lookup"],
    [0x1f58f, 17, "invalid WDH-off width codes"],
    [0x1f59b, 255, "invalid WDH-off width codes"],
    [0x1f59b, 14, "invalid WDH-off width codes"],
  ] as const) {
    const bad = fictionalMain();
    bad[offset] = value;
    pin(bad);
    assert.deepEqual(run(["--assembly", "--", imageName]), [1, "", `study: ${message}\n`]);
  }
});

test("study cw-width preserves plain help, argument handling and usage statuses", t => {
  const { profile, run } = fixture(t);
  rmSync(profile); // Neither help nor usage failures should read the manifest.
  assert.deepEqual(run(["--assembly", "missing MAIN", "--he"]), [0, usage + `
positional arguments:
  main        decoded stock MAIN 01-10 binary

options:
  -h, --help  show this help message and exit
  --assembly  also show the selector and index helper using h8300-elf-objdump
`, ""]);
  assert.deepEqual(run(["-hh"], { columns: "40" }), [0, `usage: python -m ft891study cw-width
       [-h] [--assembly] main

positional arguments:
  main        decoded stock MAIN 01-10
              binary

options:
  -h, --help  show this help message
              and exit
  --assembly  also show the selector
              and index helper using
              h8300-elf-objdump
`, ""]);
  for (const [args, message] of [
    [[], "the following arguments are required: main"],
    [["--as"], "the following arguments are required: main"],
    [["--a=on", "main"], "argument --assembly: ignored explicit argument 'on'"],
    [["--assembly="], "argument --assembly: ignored explicit argument ''"],
    [["--h=yes"], "argument -h/--help: ignored explicit argument 'yes'"],
    [["-hh-no"], "argument -h/--help: ignored explicit argument '-no'"],
    [["--=on"], "ambiguous option: --=on could match --help, --assembly"],
  ] as const) {
    assert.deepEqual(run([...args]), [2, "", usage + `python -m ft891study cw-width: error: ${message}\n`]);
  }
  for (const [args, rejected] of [
    [["--bogus", "main", "extra"], "--bogus extra"],
    [["--", imageName, "--assembly"], "--assembly"],
    [["main", "--assembly", "--"], "--"],
    [["--assembly", "false", "main"], "main"],
  ] as const) {
    assert.deepEqual(run([...args]), [2, "", rootUsage + `python -m ft891study: error: unrecognized arguments: ${rejected}\n`]);
  }
});

test("study cw-width --assembly reports before invoking objdump twice with exact argv and inherited streams", t => {
  const { imagePath, log, run, tool } = fixture(t);
  const args = ["--ass", "--assembly", "--", imageName];
  assert.deepEqual(run(args), [1, report, "study: install the optional toolchain with 'mise -E h8 install'\n"]);
  mkdirSync(tool, { mode: 0o755 });
  assert.deepEqual(run(args), [1, report, "study: install the optional toolchain with 'mise -E h8 install'\n"]);
  rmSync(tool, { recursive: true });

  writeFileSync(tool, `#!/bin/bash
printf '%s\\0' "$@" >> "$CW_ARGV"
printf 'stub %s\\n' "$7"
printf 'stderr %s\\n' "$8" >&2
if [[ "$7" = --start-address=128352 ]]; then
  IFS= read -r line
  printf 'stdin: %s\\n' "$line"
  [[ "$CW_FAIL" = signal ]] && kill -TERM "$$"
  [[ "$CW_FAIL" = status ]] && exit 23
fi
exit 0
`, { mode: 0o755 });
  const resolved = realpathSync.native(imagePath);
  const common = ["-D", "-b", "binary", "-m", "h8300sx", "--no-show-raw-insn"];
  const first = [...common, "--start-address=128352", "--stop-address=128414", resolved];
  const second = [...common, "--start-address=128714", "--stop-address=128722", resolved];
  const firstOutput = "stub --start-address=128352\nstdin: inherited input\n";
  const firstError = "stderr --stop-address=128414\n";
  const input = "inherited input\n";
  assert.deepEqual(run(args, { input }), [0, report + firstOutput + "stub --start-address=128714\n",
    firstError + "stderr --stop-address=128722\n"]);
  assert.equal(readFileSync(log, "utf8"), [...first, ...second, ""].join("\0"));

  const invocation = "Command '[" + [tool, ...first].map(arg => `'${arg}'`).join(", ") + "]'";
  for (const [fail, reason] of [["status", "returned non-zero exit status 23"], ["signal", "died with <Signals.SIGTERM: 15>"]]) {
    rmSync(log);
    assert.deepEqual(run(args, { input, fail }), [1, report + firstOutput, firstError + `study: ${invocation} ${reason}.\n`]);
    assert.equal(readFileSync(log, "utf8"), [...first, ""].join("\0")); // First failure prevents the second call.
  }
  writeFileSync(tool, "#!/no-such-objdump-interpreter\n");
  assert.deepEqual(run(args), [1, report, `study: [Errno 2] No such file or directory: '${tool}'\n`]);
});
