/** Check the private project wrapper with fictional board fingerprints. */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import type { FirmwareMap } from "../tools/firmware-map.ts";
import {
  ROOT,
  TIMEOUT_SECONDS,
  allowedNonReturning,
  createProject,
  main,
  nonReturningArg,
  type BoardSettings,
  type GhidraProjectDeps,
  type HeadlessExec,
} from "../tools/ghidra-project.ts";

interface Fixture {
  root: string;
  image: string;
  out: string;
  boards: Record<string, Buffer>;
  headlessPath: string;
  launcherCalls: number;
  execCalls: number;
  deps: GhidraProjectDeps;
  setExec: (fn: HeadlessExec) => void;
}

function makeFixture(t: TestContext): Fixture {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "ft891 demo ")));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const image = join(root, "any filename");
  const out = join(root, "new project");
  const boards: Record<string, Buffer> = {
    MAIN: Buffer.from("demo-MAIN!"),
    PANEL: Buffer.from("demo-PANEL"),
  };
  writeFileSync(image, boards.MAIN);

  const profile = {
    component: Object.entries(boards).map(([board, data]) => ({
      board,
      version: board === "MAIN" ? "01-10" : "01-01",
      decoded_bytes: data.length,
      decoded_sha256: createHash("sha256").update(data).digest("hex"),
    })),
  };

  const headlessPath = "/fictional/Ghidra install/support/analyzeHeadless";
  const fixture: Fixture = {
    root,
    image,
    out,
    boards,
    headlessPath,
    launcherCalls: 0,
    execCalls: 0,
    deps: {},
    setExec(fn: HeadlessExec) {
      execImpl = fn;
    },
  };

  let execImpl: HeadlessExec = () => {
    throw new Error("unexpected headless execution");
  };

  fixture.deps = {
    root: ROOT,
    profile,
    loadMap(path: string) {
      const board = basename(path).includes("MAIN") ? "MAIN" : "PANEL";
      const version = board === "MAIN" ? "01-10" : "01-01";
      const data = boards[board];
      const map: FirmwareMap = {
        board,
        version,
        base: 0n,
        end: BigInt(data.length),
        writable: false,
        mapSha256: "0".repeat(64),
        rows: [
          {
            address: 0x4n,
            size: 2n,
            kind: "code",
            name: "demo_entry",
            evidence: "stock-binary",
            source: "README.md",
            note: "",
            location: "synthetic:2",
          },
        ],
      };
      return { map, decodedSha256: createHash("sha256").update(data).digest("hex") };
    },
    headless() {
      fixture.launcherCalls += 1;
      return headlessPath;
    },
    exec(argv, options) {
      fixture.execCalls += 1;
      execImpl(argv, options);
    },
  };

  return fixture;
}

function saveProject(argv: string[], missing?: string): void {
  const stage = argv[1];
  const board = argv[2];
  writeFileSync(join(stage, `${board}.gpr`), "");
  mkdirSync(join(stage, `${board}.rep`));
  if (missing !== "setup") {
    writeFileSync(argv[argv.indexOf("-preScript") + 2], "PASS\n");
  }
  const postIdx = argv.indexOf("-postScript");
  if (postIdx !== -1) {
    if (missing !== "apply") {
      writeFileSync(argv[postIdx + 5], "PASS\n");
    }
    if (argv.length > postIdx + 8 && argv[postIdx + 8].endsWith(".toml")) {
      const expected = Number(argv[postIdx + 7]);
      if (missing === "inline_bad") {
        writeFileSync(
          argv[postIdx + 8],
          `inline_call_sites = ${expected - 1}\ninline_handler_entries = 4\ninline_switch_sites = 1\n`,
        );
      } else if (missing !== "inline") {
        writeFileSync(
          argv[postIdx + 8],
          `inline_call_sites = ${expected}\ninline_handler_entries = 4\ninline_switch_sites = ${expected}\n`,
        );
      }
    }
  }
  let log = "";
  if (missing !== "analysis") {
    log += `INFO REPORT: Analysis succeeded for file: ${dirname(dirname(stage))}/${board}.bin\n`;
  }
  if (missing !== "save") {
    log += `INFO REPORT: Save succeeded for: /${board}.bin (${board}:/${board}.bin)\n`;
  }
  writeFileSync(argv[argv.indexOf("-log") + 1], log);
}

test("refuses wrong size or hash before launch", t => {
  const fx = makeFixture(t);
  for (const data of [
    Buffer.from("short"),
    Buffer.concat([fx.boards.MAIN, Buffer.from("!")]),
    fx.boards.PANEL,
  ]) {
    writeFileSync(fx.image, data);
    assert.throws(
      () => createProject("MAIN", fx.image, fx.out, { deps: fx.deps }),
      /decoded stock MAIN/,
    );
  }
  assert.equal(fx.launcherCalls, 0);
  assert.deepEqual(readdirSync(fx.root), [basename(fx.image)]);
});

test("refuses existing destination and destinations in checkouts", t => {
  const fx = makeFixture(t);
  mkdirSync(fx.out);
  assert.throws(
    () => createProject("MAIN", fx.image, fx.out, { deps: fx.deps }),
    /existing/,
  );
  for (const marker of [".git", ".jj"]) {
    const repo = join(fx.root, `checkout-${marker.slice(1)}`);
    mkdirSync(join(repo, marker), { recursive: true });
    assert.throws(
      () => createProject("MAIN", fx.image, join(repo, "new"), { deps: fx.deps }),
      /outside Git\/jj/,
    );
    assert.equal(existsSync(join(repo, "new")), false);
  }
  assert.equal(fx.launcherCalls, 0);
  assert.deepEqual(readdirSync(fx.out), []);
});

test("MAIN and PANEL mapped import commands by default", t => {
  const fx = makeFixture(t);
  const cases: readonly [string, string | undefined, string, readonly string[]][] = [
    ["MAIN", undefined, "default", ["0x2a6aa,0x2a6ac", "144", "return-to-parent"]],
    ["PANEL", "__regparam2", "__regparam2", ["0x8e00", "3", "last-entry"]],
    ["PANEL", "__regparam3", "__regparam3", ["0x8e00", "3", "last-entry"]],
    ["MAIN", "__stdcall", "default", ["0x2a6aa,0x2a6ac", "144", "return-to-parent"]],
  ];

  for (const [board, convention, spec, inlineArgs] of cases) {
    const data = fx.boards[board];
    writeFileSync(fx.image, data);
    const out = join(fx.root, `${board} ${convention ?? "None"}`);

    fx.setExec((argv, { env }) => {
      const stage = argv[1];
      const work = dirname(dirname(stage));
      assert.equal(dirname(work), fx.root);
      assert.equal(basename(work).startsWith("."), false);
      assert.equal(stage, join(work, "staging", basename(out)));
      assert.equal(existsSync(out), false);
      assert.equal(env.XDG_CONFIG_HOME, join(work, "config"));
      assert.equal(env.XDG_CACHE_HOME, join(work, "cache"));
      assert.deepEqual(argv, [
        fx.headlessPath,
        stage,
        board,
        "-import",
        join(work, `${board}.bin`),
        "-loader",
        "BinaryLoader",
        "-loader-baseAddr",
        "0x0",
        "-processor",
        "h8sx:BE:32:advanced",
        "-cspec",
        spec,
        "-scriptPath",
        join(ROOT, "tools", "ghidra"),
        "-preScript",
        "SetupH8sx.java",
        join(work, "setup.result"),
        join(work, "map.tsv"),
        ...inlineArgs,
        "-postScript",
        "ExportDecomp.java",
        "apply",
        join(work, "map.tsv"),
        String(TIMEOUT_SECONDS),
        join(work, "apply.result"),
        inlineArgs[0],
        inlineArgs[1],
        join(work, "inline-result.toml"),
        "-log",
        join(work, "headless.log"),
      ]);
      assert.equal(argv.includes("-deleteProject"), false);
      assert.deepEqual(
        readFileSync(join(work, "map.tsv"), "utf8").replace(/\n$/, "").split("\n"),
        ["0x4\t2\tcode\tdemo_entry\t"],
      );
      writeFileSync(fx.image, Buffer.from("changed after validation"));
      assert.deepEqual(readFileSync(join(work, `${board}.bin`)), data);
      saveProject(argv);
    });

    assert.equal(
      createProject(board, fx.image, out, { convention, deps: fx.deps }),
      join(out, `${board}.gpr`),
    );
    assert.deepEqual(new Set(readdirSync(out)), new Set([`${board}.gpr`, `${board}.rep`]));
    assert.equal(statSync(out).mode & 0o077, 0);
  }
  assert.equal(fx.execCalls, 4);
});

test("--no-map creates bare project without map or post-script", t => {
  const fx = makeFixture(t);
  const seen: string[][] = [];
  fx.setExec(argv => {
    seen.push(argv);
    saveProject(argv);
  });
  let stdout = "";
  let stderr = "";
  const rc = main(["MAIN", fx.image, fx.out, "--no-map"], {
    stdout: text => {
      stdout += text;
    },
    stderr: text => {
      stderr += text;
    },
    deps: fx.deps,
  });
  assert.equal(rc, 0, stderr);
  assert.match(stdout, /Open .*MAIN\.gpr with 'mise exec -- ghidraRun'\./);
  const argv = seen[0];
  assert.equal(argv.includes("-postScript"), false);
  assert.equal(argv.includes("0x2a6aa"), false);
  const preIdx = argv.indexOf("-preScript");
  const logIdx = argv.indexOf("-log");
  assert.deepEqual(argv.slice(preIdx, logIdx), ["-preScript", "SetupH8sx.java", argv[preIdx + 2]]);
});

test("does not publish when headless exits zero without setup, analysis, save, or apply", t => {
  const fx = makeFixture(t);
  const cases: readonly [string, RegExp][] = [
    ["setup", /setup/],
    ["analysis", /analysis/],
    ["save", /save/],
    ["apply", /map apply/],
    ["inline", /incomplete inline table/],
    ["inline_bad", /incomplete inline table/],
  ];
  for (const [missing, pattern] of cases) {
    fx.setExec(argv => saveProject(argv, missing));
    assert.throws(
      () => createProject("MAIN", fx.image, fx.out, { deps: fx.deps }),
      pattern,
    );
    assert.deepEqual(readdirSync(fx.root), [basename(fx.image)]);
  }
});

test("passes configured non-returning addresses to setup and post", t => {
  const fx = makeFixture(t);
  const settings: BoardSettings = {
    board: "MAIN",
    version: "01-10",
    key: "MAIN-01-10",
    language: "h8sx:BE:32:advanced",
    imageBase: 0,
    setupScript: "SetupH8sx.java",
    callingConvention: "__stdcall",
    module: "http:ft891-h8",
    nonReturning: [0x4a0, 0x520],
  };
  assert.deepEqual(allowedNonReturning(settings), [0x4a0, 0x520]);
  assert.equal(nonReturningArg(settings), "--non-returning=0x4a0,0x520");

  const seen: string[][] = [];
  fx.setExec(argv => {
    seen.push(argv);
    saveProject(argv);
  });
  createProject("MAIN", fx.image, fx.out, {
    deps: {
      ...fx.deps,
      settingsFor: () => settings,
    },
  });
  const count = seen[0].filter(arg => arg === "--non-returning=0x4a0,0x520").length;
  assert.equal(count, 2);
});
