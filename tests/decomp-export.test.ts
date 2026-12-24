/** Exercise the export wrapper without a radio image or a Ghidra install. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "@ltd/j-toml";
import {
  classifyWarning,
  destination,
  exportDecomp,
  manifest,
  readBytesReport,
  readCalls,
  readDataRefs,
  readFunctions,
  readInlineReport,
  readNoreturn,
  readStrings,
  readTruncations,
  readUndefined,
  referenceShares,
  replaceBoard,
  stageMap,
  studyCommit,
  writePriority,
  type FunctionRow,
} from "../tools/decomp-export.ts";
import { settingsFor } from "../tools/ghidra-project.ts";

interface StudyFixture {
  folder: string;
  study: string;
  git: (args: readonly string[], cwd?: string) => string;
}

function makeStudyFixture(t: TestContext): StudyFixture {
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "ft891 export test ")));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const study = join(folder, "study");
  mkdirSync(study);

  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
  );
  function git(args: readonly string[], cwd: string = study): string {
    const result = spawnSync("git", ["-C", cwd, ...args], {
      env: cleanEnv,
      encoding: "utf8",
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  git(["init", "-q"]);
  git(["config", "user.name", "Firmware Study Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  git(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(study, "study.md"), "synthetic\n", "utf8");
  git(["add", "."]);
  git(["commit", "-qm", "Initial test checkout"]);

  return { folder, study, git };
}

test("records clean commit and refuses dirty tree", t => {
  const fx = makeStudyFixture(t);
  assert.equal(studyCommit(fx.study), fx.git(["rev-parse", "HEAD"]));
  const cases: readonly [string, boolean][] = [
    ["new.md", false],
    ["study.md", false],
    ["study.md", true],
  ];
  for (const [relPath, staged] of cases) {
    const file = join(fx.study, relPath);
    writeFileSync(file, "changed\n", "utf8");
    if (staged) fx.git(["add", relPath]);
    assert.throws(() => studyCommit(fx.study), /uncommitted/);
    if (relPath === "new.md") {
      unlinkSync(file);
    } else {
      fx.git(["restore", "--worktree", "--staged", relPath]);
    }
  }
});

test("refuses study and linked worktree including symlink paths", t => {
  const fx = makeStudyFixture(t);
  const linked = join(fx.folder, "other workspace");
  fx.git(["worktree", "add", "--detach", linked]);
  const alias = join(fx.folder, "indirect");
  symlinkSync(linked, alias, "dir");

  for (const dir of [
    fx.study,
    linked,
    alias,
    join(linked, "missing"),
    join(alias, "missing"),
  ]) {
    assert.throws(() => destination(dir, "MAIN-01-10", fx.study), /study repo/);
  }
  assert.equal(existsSync(join(linked, "missing")), false);
});

test("accepts other repo but refuses symlinked decomp or board and public study remote clones", t => {
  const fx = makeStudyFixture(t);
  const unrelated = join(fx.folder, "private repo");
  mkdirSync(unrelated);
  fx.git(["init", "-q"], unrelated);
  const out = destination(unrelated, "MAIN-01-10", fx.study);
  assert.equal(out, join(unrelated, "decomp", "MAIN-01-10"));

  symlinkSync(fx.study, join(unrelated, "decomp"), "dir");
  assert.throws(() => destination(unrelated, "MAIN-01-10", fx.study), /symlink/);
  unlinkSync(join(unrelated, "decomp"));

  mkdirSync(join(unrelated, "decomp"));
  symlinkSync(fx.study, out, "dir");
  assert.throws(() => destination(unrelated, "MAIN-01-10", fx.study), /symlink/);
  unlinkSync(out);

  // Separate clone with the public study remote is also refused.
  const separateClone = join(fx.folder, "separate study clone");
  mkdirSync(separateClone);
  fx.git(["init", "-q"], separateClone);
  fx.git(["remote", "add", "origin", "https://github.com/rwjblue/ft-891-firmware-study.git"], separateClone);
  assert.throws(() => destination(separateClone, "MAIN-01-10", fx.study), /study repo/);
});

test("staged map preserves names but does not seed code or data in free space", t => {
  const fx = makeStudyFixture(t);
  const rows = [
    { address: 0x10n, size: 4n, kind: "code", name: "entry", note: "Entry note" },
    { address: 0x11n, size: 1n, kind: "label", name: "operand", note: "" },
    { address: 0x14n, size: 2n, kind: "data", name: "values", note: "Table" },
    { address: 0x20n, size: 32n, kind: "free", name: "erased", note: "Free span" },
    { address: 0x22n, size: 4n, kind: "code", name: "patch", note: "Patch code" },
    { address: 0x26n, size: 4n, kind: "data", name: "patch_data", note: "Patch data" },
    { address: 0x2an, size: 4n, kind: "ram", name: "bss_word", note: "L2 BSS" },
  ];
  const path = join(fx.folder, "map.tsv");
  stageMap(rows, path);
  assert.deepEqual(readFileSync(path, "utf8").trimEnd().split("\n"), [
    "0x10\t4\tcode\tentry\tEntry note",
    "0x11\t1\tlabel\toperand\t",
    "0x14\t2\tdata\tvalues\tTable",
    "0x20\t32\tfree\terased\tFree span",
    "0x22\t4\tlabel\tpatch\tPatch code",
    "0x26\t4\tlabel\tpatch_data\tPatch data",
    "0x2a\t4\tram\tbss_word\tL2 BSS",
  ]);
});

test("manifest and board replacement", t => {
  const fx = makeStudyFixture(t);
  const settings = settingsFor("MAIN", "01-10");
  const stage = join(fx.folder, "stage");
  mkdirSync(join(stage, "0x00"), { recursive: true });
  writeFileSync(
    join(stage, "0x00/0x000400.c"),
    "/* Map note: WARNING: synthetic note text must not count. */\n\n" +
      "/* WARNING: Removing unreachable block (ram,0x00000404) */\n" +
      "/* WARNING: Removing unreachable block (ram,0x00000408) */\n" +
      "void ent(void) {}\n",
    "utf8",
  );
  mkdirSync(join(stage, "0x1180"), { recursive: true });
  writeFileSync(
    join(stage, "0x1180/0x11802200.c"),
    "/* WARNING: This function may have set the stack pointer */\n",
    "utf8",
  );
  writeFileSync(join(stage, "0x1180/0x11802300.c"), "/* failed */\n", "utf8");
  const functionsPath = join(stage, "functions.tsv");
  writeFileSync(
    functionsPath,
    "address\tsize\tname\tname_source\tcallers\tstatus\tfile\n" +
      "0x000400\t4\tent\tmap\t1\tok\t0x00/0x000400.c\n" +
      "0x11802200\t8\tFUN_11802200\tghidra\t0\ttimeout\t0x1180/0x11802200.c\n" +
      "0x11802300\t2\tFUN_11802300\tghidra\t0\tfailed\t0x1180/0x11802300.c\n",
    "utf8",
  );

  const { counts, warnings } = readFunctions(stage);
  assert.deepEqual(warnings, {
    removing_unreachable_block: 2,
    stack_pointer_modified: 1,
  });

  const byteCounts = {
    defined_data: 1024,
    free: 64,
    functions: 14,
    other_code: 0,
    total: 1280,
    undefined: 178,
    used: 1216,
  };
  const references = {
    data_named: 1,
    data_named_share: 0.5,
    data_total: 2,
    function_named: 1,
    function_named_share: 0.25,
    function_total: 4,
  };
  const sha = fx.git(["rev-parse", "HEAD"]);
  const imageDigest = createHash("sha256").update("test image").digest("hex");
  const mapDigest = createHash("sha256").update("test map").digest("hex");
  const manifestText = manifest(
    settings,
    sha,
    imageDigest,
    mapDigest,
    "12.2",
    "12.2-study-test",
    "1.1.0-test",
    counts,
    byteCounts,
    references,
    warnings,
  );
  const receipt = parse[1.0](manifestText, { joiner: "\n", bigint: false }) as Record<string, unknown>;
  assert.equal(receipt.format_version, 2);
  assert.equal(receipt.study_commit, sha);
  assert.equal(receipt.image_sha256, imageDigest);
  assert.equal(receipt.map_sha256, mapDigest);
  assert.equal(receipt.ghidra_version, "12.2");
  assert.equal(receipt.ghidra_build, "12.2-study-test");
  assert.equal(receipt.processor_module_version, "1.1.0-test");
  assert.deepEqual({ ...(receipt.counts as Record<string, unknown>) }, {
    functions: 3,
    map_named: 1,
    ok: 1,
    truncated: 0,
    timeout: 1,
    failed: 1,
  });
  assert.deepEqual({ ...(receipt.bytes as Record<string, unknown>) }, byteCounts);
  assert.deepEqual({ ...(receipt.references as Record<string, unknown>) }, references);
  assert.deepEqual({ ...(receipt.warnings as Record<string, unknown>) }, warnings);
  const settingsTable = receipt.settings as Record<string, unknown>;
  assert.equal("decompile_timeout_seconds" in settingsTable, true);
  assert.deepEqual(settingsTable.non_returning, []);
  assert.equal(settingsTable.inline_dispatcher, 0x2a6aa);
  assert.equal(settingsTable.inline_out_of_range, "return-to-parent");

  writeFileSync(join(stage, "MANIFEST.toml"), manifestText, "utf8");
  const out = join(fx.folder, "new output", "decomp", "MAIN-01-10");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "stale.c"), "", "utf8");
  const neighbor = join(fx.folder, "new output", "decomp", "PANEL-01-01");
  mkdirSync(neighbor);
  writeFileSync(join(neighbor, "untouched"), "", "utf8");

  replaceBoard(stage, out);
  assert.equal(existsSync(join(out, "stale.c")), false);
  assert.deepEqual(readFileSync(join(out, "functions.tsv")), readFileSync(functionsPath));
  assert.deepEqual(readFileSync(join(out, "MANIFEST.toml")), readFileSync(join(stage, "MANIFEST.toml")));
  assert.equal(existsSync(join(neighbor, "untouched")), true);

  unlinkSync(join(stage, "0x00/0x000400.c"));
  assert.throws(() => readFunctions(stage), /missing function file/);
});

test("warning classification strips site specifics", () => {
  assert.equal(classifyWarning("Subroutine does not return"), "subroutine_does_not_return");
  assert.equal(
    classifyWarning("Function: inline_switch_dispatch replaced with injection: ft891_inline_dispatch"),
    "call_fixup_injection",
  );
  assert.equal(
    classifyWarning("Heritage AFTER dead removal. Example location: er0 : 0x0002236a"),
    "heritage_after_dead_removal",
  );
  assert.equal(
    classifyWarning("Switch with 1 destination removed at 0x0002b5aa : 5 cases all go to same destination"),
    "switch_single_destination_removed",
  );
  assert.equal(
    classifyWarning("Could not recover jumptable at 0x0002a6c4. Too many branches"),
    "jumptable_not_recovered",
  );
  assert.equal(
    classifyWarning("Novel warning at 0x00001234 (ram,0x000044)"),
    "novel_warning",
  );
});

test("truncations require ordered sites in truncated functions", t => {
  const fx = makeStudyFixture(t);
  const functions = [
    { address: "0x000400", status: "truncated" as const },
    { address: "0x000500", status: "ok" as const },
    { address: "0x11802200", status: "truncated" as const },
  ];
  const path = join(fx.folder, "truncations.tsv");
  const header = "function\tsite\tkind\n";
  const first = "0x000400\t0x000404\thalt_baddata\n";
  const second = "0x000400\t0x000410\thalt_unimplemented\n";
  const dsp = "0x11802200\t0x1180220a\thalt_baddata\n";

  writeFileSync(path, header, "utf8");
  assert.deepEqual(readTruncations(fx.folder, functions), []);
  writeFileSync(path, header + first + second + dsp, "utf8");
  assert.equal(readTruncations(fx.folder, functions).length, 3);

  for (const invalid of [
    first,
    header + first + first,
    header + second + first,
    header + dsp + first,
    header + first.replace("0x000400", "0x000500"),
    header + first.replace("0x000400", "0x000600"),
    header + first.replace("0x000404", "-1"),
    header + first.replace("halt_baddata", "halt_unknown"),
  ]) {
    writeFileSync(path, invalid, "utf8");
    assert.throws(() => readTruncations(fx.folder, functions), /truncations\.tsv/);
  }
});

test("noreturn validation", t => {
  const fx = makeStudyFixture(t);
  const stage = join(fx.folder, "stage-nr");
  mkdirSync(stage);
  writeFileSync(
    join(stage, "noreturn.tsv"),
    "address\tname\tname_source\treason\n" +
      "0x000420\thalt_thunk\tmap\tthunk:0x0004a0\n" +
      "0x0004a0\tconfigured_halt\tmap\tsettings\n" +
      "0x02a6aa\tinline_switch_dispatch\tmap\tinline_dispatcher\n",
    "utf8",
  );
  assert.equal(readNoreturn(stage, [0x4a0, 0x2a6aa]).length, 3);

  // Reject an unconfigured non-returning function.
  writeFileSync(
    join(stage, "noreturn.tsv"),
    "address\tname\tname_source\treason\n0x003a52\tFUN_00003a52\tghidra\tsettings\n",
    "utf8",
  );
  assert.throws(() => readNoreturn(stage, [0x2a6aa]), /invalid noreturn\.tsv/);

  // Reject a thunk to an unconfigured address.
  writeFileSync(
    join(stage, "noreturn.tsv"),
    "address\tname\tname_source\treason\n0x000420\tbad_thunk\tghidra\tthunk:0x003a52\n",
    "utf8",
  );
  assert.throws(() => readNoreturn(stage, [0x2a6aa]), /invalid noreturn\.tsv/);
});

test("undefined and bytes report validation", t => {
  const fx = makeStudyFixture(t);
  const stage = join(fx.folder, "stage-bytes");
  mkdirSync(stage);
  writeFileSync(
    join(stage, "undefined.tsv"),
    "address\tend\tsize\n0x000410\t0x000420\t16\n0x000430\t0x000440\t16\n",
    "utf8",
  );
  const { rows: ranges, total } = readUndefined(stage);
  assert.equal(ranges.length, 2);
  assert.equal(total, 32);

  const report = join(fx.folder, "bytes.toml");
  writeFileSync(
    report,
    "defined_data = 100\nfree = 68\nfunctions = 200\nother_code = 0\ntotal = 400\nundefined = 32\nused = 332\n",
    "utf8",
  );
  const parsed = readBytesReport(report, 400, 332, 32);
  assert.equal(parsed.functions, 200);

  // Mismatched undefined total fails.
  assert.throws(() => readBytesReport(report, 400, 332, 30), /inconsistent byte accounting/);

  // Overlapping undefined range fails.
  writeFileSync(
    join(stage, "undefined.tsv"),
    "address\tend\tsize\n0x000410\t0x000420\t16\n0x000418\t0x000428\t16\n",
    "utf8",
  );
  assert.throws(() => readUndefined(stage), /invalid undefined\.tsv/);
});

test("calls, data-refs, strings, priority, and shares", t => {
  const fx = makeStudyFixture(t);
  const stage = join(fx.folder, "stage-xrefs");
  mkdirSync(stage);
  const functions: FunctionRow[] = [
    {
      address: "0x000400",
      offset: 0x400,
      size: 16,
      name: "mapped_fn",
      name_source: "map",
      callers: 5,
      status: "ok",
      file: "0x00/0x000400.c",
    },
    {
      address: "0x000500",
      offset: 0x500,
      size: 12,
      name: "FUN_00000500",
      name_source: "ghidra",
      callers: 2,
      status: "ok",
      file: "0x00/0x000500.c",
    },
    {
      address: "0x000600",
      offset: 0x600,
      size: 8,
      name: "FUN_00000600",
      name_source: "ghidra",
      callers: 3,
      status: "ok",
      file: "0x00/0x000600.c",
    },
    {
      address: "0x000700",
      offset: 0x700,
      size: 8,
      name: "FUN_00000700",
      name_source: "ghidra",
      callers: 0,
      status: "ok",
      file: "0x00/0x000700.c",
    },
  ];
  writeFileSync(
    join(stage, "calls.tsv"),
    "caller\tsite\tcallee\tcaller_name\tcallee_name\tcallee_source\n" +
      "0x000400\t0x000402\t0x000400\tmapped_fn\tmapped_fn\tmap\n" +
      "0x000400\t0x000406\t0x000500\tmapped_fn\tFUN_00000500\tghidra\n" +
      "0x000400\t0x00040a\t0x000600\tmapped_fn\tFUN_00000600\tghidra\n" +
      "0x000500\t0x000502\t0x000600\tFUN_00000500\tFUN_00000600\tghidra\n",
    "utf8",
  );
  writeFileSync(
    join(stage, "data-refs.tsv"),
    "function\tsite\taddress\taccess\tregion\tname\tname_source\n" +
      "0x000400\t0x000400\t0x000900\tread\tflash\tmenu_labels\tmap\n" +
      "0x000400\t0x000404\t0xff2000\tread\tram\tflag\tmap\n" +
      "0x000400\t0x000408\t0xff2100\twrite\tram\t\tunnamed\n" +
      "0x000500\t0x000500\t0xff2100\tread_write\tram\t\tunnamed\n" +
      "0x000500\t0x000504\t0xffea00\twrite\tio\t\tunnamed\n",
    "utf8",
  );
  writeFileSync(
    join(stage, "strings.tsv"),
    "address\tsize\trefs\tname\tname_source\tvalue\n" +
      "0x000900\t8\t1\tmenu_labels\tmap\tTEST_STR\n",
    "utf8",
  );

  const calls = readCalls(stage);
  const dataRefs = readDataRefs(stage);
  const strings = readStrings(stage);
  assert.equal(calls.length, 4);
  assert.equal(dataRefs.length, 5);
  assert.equal(strings.length, 1);

  const shares = referenceShares(calls, dataRefs);
  assert.deepEqual(shares, {
    data_named: 2,
    data_named_share: 0.4,
    data_total: 5,
    function_named: 1,
    function_named_share: 0.25,
    function_total: 4,
  });

  const count = writePriority(stage, functions, calls, dataRefs);
  assert.equal(count, 4);
  assert.deepEqual(readFileSync(join(stage, "priority.tsv"), "utf8").trimEnd().split("\n"), [
    "kind\taddress\tname\tpriority\treferences\tfunctions",
    "function\t0x000600\tFUN_00000600\t3\t2\t3",
    "function\t0x000500\tFUN_00000500\t2\t1\t2",
    "ram\t0xff2100\t\t2\t2\t2",
    "io\t0xffea00\t\t1\t1\t1",
  ]);

  // Unsorted calls.tsv is rejected.
  writeFileSync(
    join(stage, "calls.tsv"),
    "caller\tsite\tcallee\tcaller_name\tcallee_name\tcallee_source\n" +
      "0x000500\t0x000502\t0x000600\tFUN_00000500\tFUN_00000600\tghidra\n" +
      "0x000400\t0x000402\t0x000400\tmapped_fn\tmapped_fn\tmap\n",
    "utf8",
  );
  assert.throws(() => readCalls(stage), /invalid calls\.tsv/);
});

test("inline report requires expected call count", t => {
  const fx = makeStudyFixture(t);
  const report = join(fx.folder, "inline-result.toml");
  writeFileSync(
    report,
    "inline_call_sites = 2\ninline_handler_entries = 4\ninline_switch_sites = 2\n",
    "utf8",
  );
  assert.equal(readInlineReport(report, 2).inline_handler_entries, 4);
  assert.throws(() => readInlineReport(report, 3), /incomplete inline table/);
});

test("dirty checkout stops before launch", t => {
  const fx = makeStudyFixture(t);
  let headlessCalled = false;
  assert.throws(
    () =>
      exportDecomp("MAIN", join(fx.folder, "not an image"), join(fx.folder, "not created"), {
        studyCommit: () => {
          throw new Error("uncommitted");
        },
        runHeadless: () => {
          headlessCalled = true;
        },
      }),
    /uncommitted/,
  );
  assert.equal(headlessCalled, false);
  assert.equal(existsSync(join(fx.folder, "not created")), false);
});
