// Offline tests for tools/sync-web-patches.ts and tools/update-web-patches.ts.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { parseCatalogUpstreamPins } from "../tools/upstream-flash-pin.ts";
import {
  BUNDLED_PATCH_IDS,
  computeDspDatOverhead,
  formatPatchJson,
  loadUpstreamFlashPin,
  main as syncWebPatchesMain,
  renderLocalEvidenceBlock,
  syncCatalogMetadata,
  syncUpstreamCatalogMetadata,
  upstreamPatchesSha256,
  validateAliases,
  validatePublicBundle,
  type PatchDoc,
} from "../tools/sync-web-patches.ts";
import { parseToml } from "../tools/toml.ts";

const ROOT = resolve(import.meta.dirname, "..");
const WEB = "site/web";
const WEB_DIR = join(ROOT, WEB);
const PINS = "data/patches-web.toml";
const HISTORY = "data/firmware-distributions";
const SELECTABLE = ["atas-tune", "band-filters"] as const;
const AUTOMATIC: Readonly<Record<string, string>> = {
  "build-version": "BUILD_VERSION_SHA256",
  "panel-relay": "PANEL_RELAY_SHA256",
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Batch Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();
}

function write(root: string, relPath: string, text: string): void {
  const target = join(root, relPath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
}

function commit(root: string, message: string): string {
  git(root, "add", "-A");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function sha256(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function bundleSha256(root: string): string {
  const patchDir = join(root, WEB, "patches");
  const files = readdirSync(patchDir)
    .filter((name) => name.endsWith(".patch.json"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sha256(
    files
      .map((name) => `${sha256(readFileSync(join(patchDir, name), "utf8"))}  patches/${name}\n`)
      .join(""),
  );
}

interface BatchFixture {
  root: string;
  patches: string;
  base: string;
  study: string;
  pin: string;
  baseHead: string;
  originalHistory: Buffer;
  patch: (patchId: string, opts?: { version?: string; byte?: string; offset?: number }) => string;
  patchNote: (summary: string, mod?: string) => void;
  batch: (opts?: { rev?: string; dryRun?: boolean; coordination?: string }) => Promise<{
    status: number | null;
    stdout: string;
    stderr: string;
  }>;
  batchOk: (opts?: { rev?: string; dryRun?: boolean; coordination?: string }) => Promise<string>;
  assertClean: () => void;
}

function createBatchFixture(t: TestContext): BatchFixture {
  const root = mkdtempSync(join(tmpdir(), "ft891-batch-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const patches = join(root, "public-patches");
  mkdirSync(patches);
  git(patches, "init", "-q", "--initial-branch=main");

  function patch(
    patchId: string,
    { version = "1.0.0", byte = "aa", offset }: { version?: string; byte?: string; offset?: number } = {},
  ): string {
    const resolvedOffset = offset ?? BUNDLED_PATCH_IDS.indexOf(patchId);
    const raw = formatPatchJson({
      id: patchId,
      version,
      targets: { main: { regions: [{ offset: resolvedOffset, hex: byte }] } },
    });
    const spec = `patches/${patchId}/patch.toml`;
    write(patches, spec, `version = "${version}"\n`);
    write(patches, `${spec}.json`, raw);
    return raw;
  }

  function patchNote(summary: string, mod = "atas-tune"): void {
    write(
      patches,
      "changelog/2026-01-01/patch.toml",
      `section = "Changed"\naudience = "operator"\nsummary = "${summary}"\nmods = ["${mod}"]\n`,
    );
  }

  for (const patchId of BUNDLED_PATCH_IDS) {
    patch(patchId);
  }
  patchNote("Initial patches.");
  const pin = commit(patches, "Initial patches");

  const base = join(root, "published-study");
  mkdirSync(base);
  git(base, "init", "-q", "--initial-branch=main");
  write(base, ".gitignore", "/node_modules\n/site/web/mod_guides_data.js\n");
  write(base, "package.json", '{"type":"module"}\n');
  symlinkSync(join(ROOT, "node_modules"), join(base, "node_modules"), "dir");

  for (const relPath of [
    "tools/build-changelog-index.ts",
    "tools/build-mod-guides.ts",
    "tools/changelog.ts",
    "tools/firmware-distribution.ts",
    "tools/sync-web-patches.ts",
    "tools/toml.ts",
    "tools/upstream-flash-pin.ts",
    `${WEB}/distribution_recipe.js`,
    `${WEB}/build_code_v2.js`,
    ...SELECTABLE.map((patchId) => `data/mods/${patchId}.toml`),
  ]) {
    write(base, relPath, readFileSync(join(ROOT, relPath), "utf8"));
  }

  for (const patchId of BUNDLED_PATCH_IDS) {
    write(base, `${WEB}/patches/${patchId}.patch.json`, patch(patchId));
  }

  write(
    base,
    PINS,
    `bundle_revision = "${pin}"\nrevision = "${pin}"\n` +
      `bundle_sha256 = "${bundleSha256(base)}"\n`,
  );

  const entries: Record<string, string> = {};
  for (let i = 0; i < BUNDLED_PATCH_IDS.length; i++) {
    const patchId = BUNDLED_PATCH_IDS[i];
    const raw = readFileSync(join(base, WEB, `patches/${patchId}.patch.json`), "utf8");
    entries[patchId] =
      `  {\n    id: "${patchId}",\n    version: "1.0.0",\n` +
      `    bitIndex: ${i},\n` +
      '    requires: [], conflicts: [],\n    source: { type: "local",\n' +
      `      url: "./patches/${patchId}.patch.json",\n` +
      `      sha256: "${sha256(raw)}",\n    },\n  },\n`;
  }

  const excludedProviders = new Set<string>([...SELECTABLE, ...Object.keys(AUTOMATIC)]);
  write(
    base,
    `${WEB}/catalog.js`,
    `export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/${pin}";\n` +
      "export const PATCH_CATALOG = [\n" +
      SELECTABLE.map((patchId) => entries[patchId]).join("") +
      "];\nexport const PATCH_BY_ID = {};\nexport const DISTRIBUTION_PRESETS = [];\n" +
      "export const GRID_PROVIDERS = [\n" +
      BUNDLED_PATCH_IDS.filter((p) => !excludedProviders.has(p))
        .map((p) => entries[p])
        .join("") +
      "];\n",
  );

  const pins = Object.entries(AUTOMATIC)
    .map(([patchId, name]) => `const ${name} = "${sha256(patch(patchId))}";\n`)
    .join("");
  write(
    base,
    `${WEB}/patcher.js`,
    pins +
      "export const DSP_DAT_MAX_SIZE = 0x30000;\n" +
      "export const STOCK_FINGERPRINTS = {};\n" +
      "export const automaticMainPatchUrl = id => `./patches/${id}.patch.json?sha256=${" +
      'id === "build-version" ? BUILD_VERSION_SHA256 : PANEL_RELAY_SHA256}`;\n',
  );
  write(base, `${WEB}/build_id.js`, "export const BUILD_VERSION_SLOTS = {};\n");
  write(base, `${WEB}/patch_evidence.js`, "// local-evidence:start\n// local-evidence:end\n");
  write(
    base,
    "changelog/2026-01-01/fixture.toml",
    'section = "Added"\naudience = "developer"\nsummary = "Fixture."\n',
  );

  execFileSync(process.execPath, ["tools/firmware-distribution.ts", "--write"], { cwd: base });
  const originalHistory = readFileSync(join(base, HISTORY, "1.json"));
  const baseHead = commit(base, "Publish initial distribution");

  const study = join(root, "study");
  git(root, "clone", "-q", base, study);
  symlinkSync(join(ROOT, "node_modules"), join(study, "node_modules"), "dir");

  // Stand in only for the upstream compiler. The study uses its real sync,
  // digest, distribution and notes validation tools against the local clones.
  write(
    root,
    "bin/mise",
    '#!/bin/sh\nset -eu\n[ "$1 $2 $3 $4 $6" = "-E h8 run build-patch --out" ]\ncp "$5.json" "$7"\n',
  );
  chmodSync(join(root, "bin/mise"), 0o755);

  const fixture: BatchFixture = {
    root,
    patches,
    base,
    study,
    pin,
    baseHead,
    originalHistory,
    patch,
    patchNote,
    async batch({ rev, dryRun = false, coordination = "clear" } = {}) {
      return await new Promise<{ status: number | null; stdout: string; stderr: string }>(
        (resolveChild, rejectChild) => {
          const child = spawn(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              `
              import { updateWebPatches, checkCompetingPublications } from './tools/update-web-patches.ts';
              const [repository, studyRemote, patchesRemote, revision, dryRun, coordination] = process.argv.slice(1);
              try {
                await updateWebPatches({ repository, studyRemote, patchesRemote, revision: revision || undefined,
                  dryRun: dryRun === 'true', checkOpenPullRequests: cwd => checkCompetingPublications(cwd, url => {
                    if (url.includes('/files?')) {
                      if (coordination === 'failed') throw new Error('fixture: API request failed');
                      return [[coordination === 'conflict' ? { filename: 'renamed.json',
                        previous_filename: 'data/firmware-distributions/2.json' } : { filename: 'README.md' }]];
                    }
                    return [[{ number: 123, html_url: 'https://github.com/example/study/pull/123' }]];
                  }) });
              } catch (error) { console.error(error.message); process.exitCode = 1; }
              `,
              study,
              base,
              patches,
              rev ?? "",
              String(dryRun),
              coordination,
            ],
            {
              cwd: ROOT,
              env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}` },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("error", rejectChild);
          child.on("close", (status) => resolveChild({ status, stdout, stderr }));
        },
      );
    },
    async batchOk(opts) {
      const result = await fixture.batch(opts);
      assert.equal(result.status, 0, result.stderr + result.stdout);
      return result.stdout;
    },
    assertClean() {
      assert.equal(git(study, "status", "--porcelain", "--untracked-files=all"), "");
      assert.equal(git(study, "rev-parse", "HEAD"), fixture.baseHead);
      assert.equal(git(study, "rev-parse", "origin/main"), fixture.baseHead);
      assert.equal(existsSync(join(study, WEB, "changelog_index.json")), false);
      assert.equal(existsSync(join(study, WEB, "mod_guides_data.js")), false);
    },
  };
  return fixture;
}

// --- Migrated from tests/test_wasm_web.py ---

test("bundled public patches have no stock expect bytes and pass validatePublicBundle", () => {
  const patchesDir = join(WEB_DIR, "patches");
  const expectedFiles = BUNDLED_PATCH_IDS.map((id) => `${id}.patch.json`).sort();
  const actualFiles = readdirSync(patchesDir)
    .filter((name) => name.endsWith(".patch.json") && statSync(join(patchesDir, name)).isFile())
    .sort();
  assert.deepEqual(actualFiles, expectedFiles);

  const docs: Record<string, PatchDoc> = {};
  for (const name of actualFiles) {
    const filePath = join(patchesDir, name);
    const data = JSON.parse(readFileSync(filePath, "utf8")) as PatchDoc;
    assert.ok(Object.hasOwn(data, "targets"), `${name} missing targets`);
    const targets = data.targets as Record<string, { regions?: Record<string, unknown>[] }>;
    for (const [board, target] of Object.entries(targets)) {
      for (const region of target.regions ?? []) {
        assert.equal(
          Object.hasOwn(region, "expect"),
          false,
          `${name} (${board}) must not embed stock expect bytes`,
        );
      }
    }
    docs[name.slice(0, -".patch.json".length)] = data;
  }
  validatePublicBundle(docs);
});

test("syncCatalogMetadata tracks and cleans up patch aliases", (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "ft891-sync-aliases-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const catalogPath = join(tmp, "catalog.js");
  const original = readFileSync(join(WEB_DIR, "catalog.js"), "utf8");
  writeFileSync(catalogPath, original, "utf8");

  const doc = JSON.parse(
    readFileSync(join(WEB_DIR, "patches/menu-favorites.patch.json"), "utf8"),
  ) as PatchDoc;
  const id = String(doc.id);

  const sync = (checkOnly = true) =>
    syncCatalogMetadata({ [id]: doc }, { [id]: formatPatchJson(doc) }, catalogPath, { checkOnly });

  assert.equal(sync(), false);
  doc.aliases = ["old-menu", "older_menu"];
  assert.equal(sync(), true);
  assert.equal(readFileSync(catalogPath, "utf8"), original);
  assert.equal(sync(false), true);
  assert.equal(sync(), false);
  const synced = readFileSync(catalogPath, "utf8");
  assert.ok(synced.includes('    aliases: ["old-menu", "older_menu"],'));
  // An alias-only edit must be detected even when the pin is current.
  writeFileSync(catalogPath, synced.replace("older_menu", "stale-menu"), "utf8");
  assert.equal(sync(), true);
  assert.equal(sync(false), true);
  delete doc.aliases;
  assert.equal(sync(false), true);
  assert.equal(readFileSync(catalogPath, "utf8"), original);
});

test("syncCatalogMetadata matches and repairs dspDatOverhead for bundled DSP patches", (t) => {
  const catalogText = readFileSync(join(WEB_DIR, "catalog.js"), "utf8");
  const dspDocs: Record<string, PatchDoc> = {};
  const rendered: Record<string, string> = {};
  const patchFiles = readdirSync(join(WEB_DIR, "patches"))
    .filter((f) => f.endsWith(".patch.json"))
    .sort();
  for (const file of patchFiles) {
    const doc = JSON.parse(readFileSync(join(WEB_DIR, "patches", file), "utf8")) as PatchDoc;
    const overhead = computeDspDatOverhead(doc);
    if (overhead !== null) {
      const patchId = String(doc.id);
      dspDocs[patchId] = doc;
      rendered[patchId] = formatPatchJson(doc);
      assert.ok(catalogText.includes(`    dspDatOverhead: ${overhead},\n`), patchId);
    }
  }
  assert.ok(Object.keys(dspDocs).length >= 5);
  assert.equal(computeDspDatOverhead(dspDocs["dsp-idle"]), 296);
  assert.equal(computeDspDatOverhead(dspDocs["cat-dvs-upload"]), 1096);
  assert.equal(computeDspDatOverhead(dspDocs["cessb"]), 1640);
  assert.equal(computeDspDatOverhead(dspDocs["spectral-dnr"]), -824);
  assert.equal(computeDspDatOverhead(dspDocs["rx-eq"]), -1040);

  // Prefix trim vs interior split trim accounting in computeDspDatOverhead
  assert.equal(
    computeDspDatOverhead({
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: "0x1181d090", size: 6144 }],
          sections: [{ address: "0x11836e00", hex: "00".repeat(3264) }],
        },
      },
    }),
    -2872,
  );
  assert.equal(
    computeDspDatOverhead({
      targets: {
        dsp: {
          format: "dat-l2",
          trim_sections: [{ address: "0x1181d100", size: 1024 }],
          sections: [],
        },
      },
    }),
    -1016,
  );

  const tmp = mkdtempSync(join(tmpdir(), "ft891-sync-dsp-overhead-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const catalogPath = join(tmp, "catalog.js");
  writeFileSync(catalogPath, catalogText, "utf8");
  assert.equal(syncCatalogMetadata(dspDocs, rendered, catalogPath, { checkOnly: true }), false);
  // Stale dspDatOverhead (both positive and negative) must be detected and corrected automatically.
  const stale = catalogText
    .replace("dspDatOverhead: 296,", "dspDatOverhead: 999,")
    .replace("dspDatOverhead: -2872,", "dspDatOverhead: 3272,");
  writeFileSync(catalogPath, stale, "utf8");
  assert.equal(syncCatalogMetadata(dspDocs, rendered, catalogPath, { checkOnly: true }), true);
  assert.equal(syncCatalogMetadata(dspDocs, rendered, catalogPath, { checkOnly: false }), true);
  assert.equal(readFileSync(catalogPath, "utf8"), catalogText);
});

test("validateAliases rejects invalid and ambiguous patch names", () => {
  const catalog = readFileSync(join(WEB_DIR, "catalog.js"), "utf8");
  const badCases: unknown[] = [
    null,
    "old",
    [1],
    ["Bad"],
    ["*"],
    ["old", "old"],
    ["self"],
    ["other"],
    ["shared"],
    ["voltmeter"],
    ["swr-plot"],
  ];
  for (const aliases of badCases) {
    const docs: Record<string, PatchDoc> = {
      self: { aliases },
      other: { aliases: ["shared"] },
    };
    assert.throws(() => validateAliases(docs, catalog), /alias/, `expected failure for ${JSON.stringify(aliases)}`);
  }
});

test("validatePublicBundle rejects profiles without function-pages", () => {
  assert.throws(
    () => validatePublicBundle({ profiles: { requires: ["function-pages"] } }),
    /profiles: missing bundled dependency function-pages/,
  );
});

test("renderLocalEvidenceBlock limits idle-multi issue #70 to the original 0.1 trial", () => {
  const doc: PatchDoc = {
    id: "idle-multi",
    version: "0.3.0",
    testing: {
      status: "issue",
      note: "F + turn beeped and dismissed preview; plain MULTI had no visible WDH response (#70).",
    },
  };
  const evidence = (version: string) =>
    renderLocalEvidenceBlock({ "idle-multi": { ...doc, version } });

  for (const version of ["0.2.0", "0.3.0"]) {
    assert.ok(evidence(version).includes('status: "cpu"'));
  }
  for (const version of ["0.1.0", "0.4.0"]) {
    assert.ok(evidence(version).includes("#70"));
  }
  (doc.testing as Record<string, unknown>).note = "New finding";
  assert.ok(evidence("0.3.0").includes("New finding"));
});

test("validatePublicBundle rejects expect bytes, collisions, and invalid dat-l2 DSP guards/bounds", () => {
  assert.throws(
    () =>
      validatePublicBundle({
        bad: {
          targets: {
            main: {
              regions: [{ offset: "0x1000", hex: "0000", expect: "ffff" }],
            },
          },
        },
      }),
    /expect/,
  );

  assert.throws(
    () =>
      validatePublicBundle({
        p1: { targets: { main: { regions: [{ offset: "0x40000", hex: "1122" }] } } },
        p2: { targets: { main: { regions: [{ offset: "0x40001", hex: "3344" }] } } },
      }),
    /collision/,
  );

  const validDsp: PatchDoc = {
    hardware_guard: { codec: "CS4270", compatible_versions: ["02-05"] },
    targets: {
      dsp: {
        format: "dat-l2",
        sections: [{ address: "0x11834d24", hex: "00e00100" }],
        regions: [{ offset: "0x11815000", hex: "00000000" }],
      },
    },
  };
  validatePublicBundle({ "dsp-ok": validDsp });

  assert.throws(
    () =>
      validatePublicBundle({
        "dsp-no-guard": {
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: "0x11834d24", hex: "00e00100" }],
            },
          },
        },
      }),
    /hardware_guard/,
  );

  assert.throws(
    () =>
      validatePublicBundle({
        "dsp-bad-codec": {
          hardware_guard: { codec: "TLV320", compatible_versions: ["02-05"] },
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: "0x11834d24", hex: "00e00100" }],
            },
          },
        },
      }),
    /CS4270/,
  );

  assert.throws(
    () =>
      validatePublicBundle({
        "dsp-bad-ver": {
          hardware_guard: { codec: "CS4270", compatible_versions: ["02-04"] },
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: "0x11834d24", hex: "00e00100" }],
            },
          },
        },
      }),
    /02-05/,
  );

  assert.throws(
    () =>
      validatePublicBundle({
        "dsp-a": validDsp,
        "dsp-b": {
          hardware_guard: { codec: "CS4270", compatible_versions: ["02-05"] },
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: "0x11834d24", hex: "11223344" }],
            },
          },
        },
      }),
    /DSP L2 byte collision/,
  );

  const badTargets: readonly [Record<string, unknown>, RegExp][] = [
    [
      { format: "dat-l2", sections: [{ address: "0x11801000", hex: "00e00100" }] },
      /writable L2 bounds/,
    ],
    [
      { format: "dat-l2", regions: [{ offset: "0x11801ffc", hex: "00000000" }] },
      /writable L2 RAM/,
    ],
    [
      { format: "dat-l2", sections: [{ offset: "0x11834d24", hex: "00e00100" }] },
      /address/,
    ],
    [
      { format: "dat-l2", sections: [{ address: "0x11834d24", data: "00e00100" }] },
      /hex/,
    ],
    [
      { format: "dat-l2", regions: [{ address: "0x11815000", hex: "00000000" }] },
      /offset/,
    ],
    [
      { format: "dat-l2", regions: [{ offset: "0x11815000", data: "00000000" }] },
      /hex/,
    ],
  ];
  for (const [badTarget, needle] of badTargets) {
    assert.throws(
      () =>
        validatePublicBundle({
          "dsp-bad": {
            hardware_guard: { codec: "CS4270", compatible_versions: ["02-05"] },
            targets: { dsp: badTarget },
          },
        }),
      needle,
    );
  }
});

test("sync-web-patches CLI supports --list and rejects invalid flag combinations or missing patches dir", () => {
  const listRes = spawnSync(process.execPath, [join(ROOT, "tools/sync-web-patches.ts"), "--list"], {
    encoding: "utf8",
  });
  assert.equal(listRes.status, 0, listRes.stderr);
  assert.deepEqual(listRes.stdout.trim().split("\n"), [...BUNDLED_PATCH_IDS]);

  assert.equal(syncWebPatchesMain(["--check", "--list"]), 2);
  assert.equal(syncWebPatchesMain(["--patches-dir", join(ROOT, "nonexistent-patches-dir-xyz")]), 2);
});

// --- Migrated from tests/test_update_web_patches.py ---

test("dry-run and batch update pins, evidence, automatic components, and one snapshot", async (t) => {
  const fx = createBatchFixture(t);
  fx.patch("atas-tune", { version: "1.1.0", byte: "bb" });
  commit(fx.patches, "Change one selectable patch");
  const automatic = fx.patch("panel-relay", { version: "2.0.0", byte: "cc" });
  fx.patchNote("The selectable patch changed.");
  fx.patch("unbundled", { offset: 255 });
  const selected = commit(fx.patches, "Change automatic panel patch and add an unintegrated mod");

  const sourceFile = "patches/atas-tune/patch.toml.json";
  write(fx.patches, sourceFile, "Dirty local source, not part of main.\n");
  const report = await fx.batchOk({ dryRun: true });
  for (const expected of [
    "would change",
    "atas-tune: 1.0.0 -> 1.1.0",
    "panel-relay: 1.0.0 -> 2.0.0",
    "review integration: unbundled",
    "Distribution 2 proposed",
  ]) {
    assert.ok(report.includes(expected), `expected ${expected} in:\n${report}`);
  }
  fx.assertClean();

  assert.ok((await fx.batchOk()).includes("Prepared unstaged changes"));
  assert.equal(readFileSync(join(fx.patches, sourceFile), "utf8"), "Dirty local source, not part of main.\n");
  assert.equal(git(fx.patches, "rev-parse", "HEAD"), selected);

  const pin = parseToml(readFileSync(join(fx.study, PINS), "utf8"));
  assert.deepEqual(pin, {
    revision: selected,
    bundle_revision: selected,
    bundle_sha256: bundleSha256(fx.study),
  });
  const catalog = readFileSync(join(fx.study, WEB, "catalog.js"), "utf8");
  assert.ok(catalog.includes(selected));
  assert.ok(catalog.includes('version: "1.1.0"'));
  assert.ok(readFileSync(join(fx.study, WEB, "patch_evidence.js"), "utf8").includes('id: "atas-tune", version: "1.1"'));
  assert.ok(readFileSync(join(fx.study, WEB, "patcher.js"), "utf8").includes(sha256(automatic)));
  assert.equal(existsSync(join(fx.study, WEB, "patches/unbundled.patch.json")), false);

  const snapshots = readdirSync(join(fx.study, HISTORY))
    .filter((name) => name.endsWith(".json"))
    .sort();
  assert.deepEqual(snapshots, ["1.json", "2.json"]);
  assert.deepEqual(readFileSync(join(fx.study, HISTORY, "1.json")), fx.originalHistory);
  const snapshot = JSON.parse(readFileSync(join(fx.study, HISTORY, "2.json"), "utf8")) as {
    provenance: Record<string, { sha256: string }>;
  };
  assert.equal(snapshot.provenance["panel-relay"].sha256, sha256(automatic));
  assert.equal(git(fx.study, "diff", "--cached", "--name-only"), "");

  const beforeMtimes = snapshots.map((name) => statSync(join(fx.study, HISTORY, name), { bigint: true }).mtimeNs);
  assert.ok((await fx.batchOk({ coordination: "conflict" })).includes("exact batch is already prepared"));
  const afterMtimes = snapshots.map((name) => statSync(join(fx.study, HISTORY, name), { bigint: true }).mtimeNs);
  assert.deepEqual(afterMtimes, beforeMtimes);
});

test("short merged ref notes and metadata do not consume a revision", async (t) => {
  const fx = createBatchFixture(t);
  fx.patch("atas-tune", { version: "1.1.0" });
  fx.patchNote("Notes and metadata only.");
  const selected = commit(fx.patches, "Update notes and version metadata");
  fx.patch("band-filters", { byte: "dd" });
  commit(fx.patches, "Later merged firmware change");

  const report = await fx.batchOk({ rev: selected.slice(0, 12), coordination: "conflict" });
  assert.ok(report.includes("Distribution 1 unchanged"));
  assert.equal(existsSync(join(fx.study, HISTORY, "2.json")), false);
  assert.ok(readFileSync(join(fx.study, PINS), "utf8").includes(selected));
  commit(fx.study, "Publish metadata-only update locally");
  assert.ok((await fx.batchOk({ rev: selected })).includes("Already up to date"));
  assert.equal(git(fx.study, "status", "--porcelain"), "");
});

test("bad, unmerged, and older refs do not modify the checkout", async (t) => {
  const fx = createBatchFixture(t);
  git(fx.patches, "checkout", "-qb", "unmerged");
  fx.patch("atas-tune", { byte: "bb" });
  const unmerged = commit(fx.patches, "Unmerged change");
  git(fx.patches, "checkout", "-q", "main");

  for (const [rev, diagnostic] of [
    ["HEAD", "requires a full or short commit SHA"],
    [unmerged, "not merged"],
    ["f".repeat(40), "not an unambiguous commit SHA"],
  ] as const) {
    const result = await fx.batch({ rev });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(diagnostic), `expected ${diagnostic} in:\n${result.stderr}`);
    fx.assertClean();
  }

  fx.patch("atas-tune", { byte: "cc" });
  commit(fx.patches, "Merged change");
  await fx.batchOk();
  commit(fx.study, "Record pending batch");
  const result = await fx.batch({ rev: fx.pin });
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("does not descend from the current pin"));
  assert.equal(git(fx.study, "status", "--porcelain"), "");
});

test("coordination errors and failed validation leave no partial update", async (t) => {
  const fx = createBatchFixture(t);
  fx.patch("atas-tune", { byte: "bb" });
  commit(fx.patches, "Change selectable patch");

  for (const [coordination, diagnostic] of [
    ["conflict", "Coordinate distribution publication order"],
    ["failed", "Could not check open study PRs"],
  ] as const) {
    const result = await fx.batch({ coordination });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes(diagnostic), `expected ${diagnostic} in:\n${result.stderr}`);
    fx.assertClean();
  }

  fx.patchNote("An unpublished mod note.", "unbundled");
  commit(fx.patches, "Add note with an unknown mod ID");
  let result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("unknown mod IDs: ['unbundled']"));
  fx.assertClean();

  fx.patch("atas-tune", { offset: BUNDLED_PATCH_IDS.indexOf("band-filters") });
  commit(fx.patches, "Add an overlapping patch");
  result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("flash byte collision"));
  fx.assertClean();

  unlinkSync(join(fx.patches, "patches/atas-tune/patch.toml"));
  commit(fx.patches, "Remove a configured patch upstream");
  result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("Missing configured patch manifests: atas-tune"));
  fx.assertClean();
});

test("local edits and stale study base are not overwritten", async (t) => {
  const fx = createBatchFixture(t);
  fx.patch("atas-tune", { byte: "bb" });
  commit(fx.patches, "Change selectable patch");

  write(fx.study, `${WEB}/patch_evidence.js`, "Local evidence edit.\n");
  let result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("has local edits"));
  assert.equal(readFileSync(join(fx.study, WEB, "patch_evidence.js"), "utf8"), "Local evidence edit.\n");
  assert.equal(existsSync(join(fx.study, HISTORY, "2.json")), false);

  git(fx.study, "restore", `${WEB}/patch_evidence.js`);
  write(fx.study, `${HISTORY}/2.json`, "Local snapshot.\n");
  result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("refusing to overwrite"));
  assert.equal(readFileSync(join(fx.study, HISTORY, "2.json"), "utf8"), "Local snapshot.\n");

  unlinkSync(join(fx.study, HISTORY, "2.json"));
  write(fx.base, "README.md", "Updated study target.\n");
  commit(fx.base, "Advance study main");
  result = await fx.batch();
  assert.notEqual(result.status, 0);
  assert.ok(result.stderr.includes("behind origin/main"));
  fx.assertClean();
});

test("syncUpstreamCatalogMetadata and fail-closed pin checks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "ft891-upstream-sync-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const patchesDir = join(root, "patches-repo");
  const catalogPath = join(root, "catalog.js");
  const oldRef = "a".repeat(40);
  const newRef = "b".repeat(40);
  const engineRef = "e".repeat(40);
  const oldSha = "1".repeat(64);
  const newSha = "2".repeat(64);
  const catalogTemplate =
    `export const FLASH_891_PATCHES_REF = "${oldRef}";\n` +
    "export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/rwjblue/891flash/${FLASH_891_PATCHES_REF}/patches`;\n" +
    `export const FLASH_891_ENGINE_REF = "${engineRef}";\n` +
    "export const PATCH_CATALOG = Object.freeze([\n" +
    "  {\n" +
    '    id: "modekeys",\n' +
    "    bitIndex: 4,\n" +
    '    version: "1.0",\n' +
    "    source: {\n" +
    '      type: "remote",\n' +
    "      url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json`,\n" +
    `      sha256: "${oldSha}",\n` +
    "    },\n" +
    "  },\n" +
    "]);\n";
  writeFileSync(catalogPath, catalogTemplate, "utf8");

  // Missing data/891flash.toml fails closed.
  assert.throws(
    () => syncUpstreamCatalogMetadata(patchesDir, catalogPath),
    (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT",
  );

  // Legacy [recommended_sha256] schema fails closed.
  write(
    patchesDir,
    "data/891flash.toml",
    `revision = "${newRef}"\n[recommended_sha256]\nft891_modekeys = "${newSha}"\n`,
  );
  assert.throws(() => loadUpstreamFlashPin(patchesDir), /legacy schema/);

  // Missing remote catalog ID fails closed.
  write(
    patchesDir,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${newRef}"\nrecommended = ["voltmeter"]\n` +
      '[patches.voltmeter]\nfile = "ft891_voltmeter.patch.json"\nversion = "1.0"\n' +
      `sha256 = "${newSha}"\n`,
  );
  assert.throws(() => syncUpstreamCatalogMetadata(patchesDir, catalogPath), /missing from/);

  // Mismatched filename fails closed.
  write(
    patchesDir,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${newRef}"\nrecommended = ["modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_other.patch.json"\nversion = "1.1"\n' +
      `sha256 = "${newSha}"\n`,
  );
  assert.throws(() => syncUpstreamCatalogMetadata(patchesDir, catalogPath), /filename mismatch/);

  // Valid sync updates FLASH_891_PATCHES_REF + remote version/sha256 and leaves FLASH_891_ENGINE_REF untouched.
  write(
    patchesDir,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${newRef}"\nrecommended = ["modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_modekeys.patch.json"\nversion = "1.1"\n' +
      `sha256 = "${newSha}"\n`,
  );
  assert.equal(syncUpstreamCatalogMetadata(patchesDir, catalogPath, { checkOnly: true }), true);
  assert.ok(readFileSync(catalogPath, "utf8").includes(oldRef));
  assert.equal(syncUpstreamCatalogMetadata(patchesDir, catalogPath), true);
  const updated = readFileSync(catalogPath, "utf8");
  assert.ok(updated.includes(`export const FLASH_891_PATCHES_REF = "${newRef}";`));
  assert.ok(updated.includes(`export const FLASH_891_ENGINE_REF = "${engineRef}";`));
  assert.ok(updated.includes('version: "1.1"'));
  assert.ok(updated.includes(`sha256: "${newSha}"`));
  assert.equal(syncUpstreamCatalogMetadata(patchesDir, catalogPath, { checkOnly: true }), false);

  // Remote GRID_PROVIDERS entries sync alongside PATCH_CATALOG and are parsed by parseCatalogUpstreamPins.
  const catalogWithProvider =
    catalogTemplate +
    "export const GRID_PROVIDERS = [\n" +
    "  {\n" +
    '    id: "keyhook-chain",\n' +
    '    version: "1.0",\n' +
    '    shortName: "Key-Hook Chain",\n' +
    "    source: {\n" +
    '      type: "remote",\n' +
    "      url: `${FLASH_891_RAW_BASE}/ft891_keyhook_chain.patch.json`,\n" +
    `      sha256: "${oldSha}",\n` +
    "    },\n" +
    "  },\n" +
    "];\n";
  writeFileSync(catalogPath, catalogWithProvider, "utf8");
  write(
    patchesDir,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${newRef}"\nrecommended = ["keyhook-chain", "modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_modekeys.patch.json"\nversion = "1.1"\n' +
      `sha256 = "${newSha}"\n` +
      '[patches.keyhook-chain]\nfile = "ft891_keyhook_chain.patch.json"\nversion = "1.1"\n' +
      `sha256 = "${newSha}"\n`,
  );
  assert.equal(syncUpstreamCatalogMetadata(patchesDir, catalogPath), true);
  const parsedWithProvider = parseCatalogUpstreamPins(readFileSync(catalogPath, "utf8"), catalogPath);
  assert.deepEqual(
    parsedWithProvider.remotePatches.map((p) => `${p.id}@${p.version}:${p.file}`).sort(),
    ["keyhook-chain@1.1:ft891_keyhook_chain.patch.json", "modekeys@1.1:ft891_modekeys.patch.json"],
  );
});

test("remote patch sync allocates revision on digest change only", async (t) => {
  const fx = createBatchFixture(t);
  const rev1 = "1".repeat(40);
  const rev2 = "2".repeat(40);
  const rev3 = "3".repeat(40);
  const engineRef = "e".repeat(40);
  const remoteV1 = formatPatchJson({
    version: "1.0",
    targets: { main: { regions: [{ offset: 200, hex: "11" }] } },
  });
  const remoteV2 = formatPatchJson({
    version: "1.1",
    targets: { main: { regions: [{ offset: 200, hex: "22" }] } },
  });
  const shaV1 = sha256(remoteV1);
  const shaV2 = sha256(remoteV2);

  const files = new Map<string, Buffer>([
    [`/${rev1}/patches/ft891_modekeys.patch.json`, Buffer.from(remoteV1, "utf8")],
    [`/${rev2}/patches/ft891_modekeys.patch.json`, Buffer.from(remoteV1, "utf8")],
    [`/${rev3}/patches/ft891_modekeys.patch.json`, Buffer.from(remoteV2, "utf8")],
  ]);

  const server = createServer((req, res) => {
    const payload = req.url ? files.get(req.url) : undefined;
    if (!payload) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": String(payload.length),
    });
    res.end(payload);
  });
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });
  const port = (server.address() as AddressInfo).port;

  // Seed initial upstream data/891flash.toml + remote catalog entry at rev1.
  write(
    fx.patches,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${rev1}"\nrecommended = ["modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_modekeys.patch.json"\nversion = "1.0"\n' +
      `sha256 = "${shaV1}"\n`,
  );
  const pin1 = commit(fx.patches, "Add upstream 891flash pin at rev1");
  const upstreamDigest1 = upstreamPatchesSha256(loadUpstreamFlashPin(fx.patches), ["modekeys"]);

  const catalogText = readFileSync(join(fx.base, WEB, "catalog.js"), "utf8");
  const catalogWithRemote =
    `export const FLASH_891_PATCHES_REF = "${rev1}";\n` +
    `export const FLASH_891_RAW_BASE = \`http://127.0.0.1:${port}/\${FLASH_891_PATCHES_REF}/patches\`;\n` +
    `export const FLASH_891_ENGINE_REF = "${engineRef}";\n` +
    catalogText
      .replace(fx.pin, pin1)
      .replace(
        "export const PATCH_CATALOG = [\n",
        "export const PATCH_CATALOG = [\n" +
          "  {\n" +
          '    id: "modekeys",\n' +
          '    name: "Per-Mode Soft Keys",\n' +
          "    bitIndex: 99,\n" +
          '    version: "1.0",\n' +
          "    requires: [], conflicts: [],\n" +
          "    source: {\n" +
          '      type: "remote",\n' +
          "      url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json`,\n" +
          `      sha256: "${shaV1}",\n` +
          "    },\n" +
          "  },\n",
      );
  write(fx.base, "data/mods/modekeys.toml", readFileSync(join(ROOT, "data/mods/modekeys.toml"), "utf8"));
  write(fx.base, `${WEB}/catalog.js`, catalogWithRemote);
  write(
    fx.base,
    PINS,
    `bundle_revision = "${pin1}"\nrevision = "${pin1}"\n` +
      `bundle_sha256 = "${bundleSha256(fx.base)}"\n` +
      `upstream_patches_sha256 = "${upstreamDigest1}"\n`,
  );
  unlinkSync(join(fx.base, HISTORY, "1.json"));
  await execFileAsync(process.execPath, ["tools/firmware-distribution.ts", "--write"], { cwd: fx.base });
  fx.baseHead = commit(fx.base, "Seed remote catalog entry at rev1");
  git(fx.study, "fetch", "-q", "origin", "main");
  git(fx.study, "reset", "--hard", "-q", "origin/main");

  // 1. Revision-only bump with identical remote bytes: no new distribution revision.
  write(
    fx.patches,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${rev2}"\nrecommended = ["modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_modekeys.patch.json"\nversion = "1.0"\n' +
      `sha256 = "${shaV1}"\n`,
  );
  commit(fx.patches, "Bump 891flash revision with unchanged modekeys bytes");
  const reportRevOnly = await fx.batchOk({ coordination: "conflict" });
  assert.ok(reportRevOnly.includes("Distribution 1 unchanged"));
  assert.equal(existsSync(join(fx.study, HISTORY, "2.json")), false);
  const studyCatalog = readFileSync(join(fx.study, WEB, "catalog.js"), "utf8");
  assert.ok(studyCatalog.includes(`export const FLASH_891_PATCHES_REF = "${rev2}";`));
  assert.ok(studyCatalog.includes(`export const FLASH_891_ENGINE_REF = "${engineRef}";`));
  commit(fx.study, "Apply rev-only remote pin update");
  git(fx.base, "fetch", "-q", fx.study, "HEAD");
  git(fx.base, "reset", "--hard", "-q", "FETCH_HEAD");
  git(fx.study, "fetch", "-q", "origin", "main");

  // 2. Remote patch digest change + unenrolled patch ID: allocates Distribution 2.
  write(
    fx.patches,
    "data/891flash.toml",
    `repo = "rwjblue/891flash"\nrevision = "${rev3}"\nrecommended = ["modekeys"]\n` +
      '[patches.modekeys]\nfile = "ft891_modekeys.patch.json"\nversion = "1.1"\n' +
      `sha256 = "${shaV2}"\n` +
      '[patches.waitdefer]\nfile = "ft891_waitdefer.patch.json"\nversion = "1.3"\n' +
      `sha256 = "${shaV1}"\n`,
  );
  commit(fx.patches, "Bump modekeys to 1.1 and add unenrolled waitdefer");
  const reportBump = await fx.batchOk();
  assert.ok(reportBump.includes("modekeys: 1.0 -> 1.1"));
  assert.ok(reportBump.includes("not enrolled in catalog.js; review integration: waitdefer"));
  assert.ok(reportBump.includes("Distribution 2 proposed"));
  assert.equal(existsSync(join(fx.study, HISTORY, "2.json")), true);
  const snapshot2 = JSON.parse(readFileSync(join(fx.study, HISTORY, "2.json"), "utf8")) as {
    provenance: Record<string, { sha256: string; version: string }>;
  };
  assert.equal(snapshot2.provenance.modekeys.sha256, shaV2);
  assert.equal(snapshot2.provenance.modekeys.version, "1.1");
  const studyCatalog2 = readFileSync(join(fx.study, WEB, "catalog.js"), "utf8");
  assert.ok(studyCatalog2.includes(`export const FLASH_891_PATCHES_REF = "${rev3}";`));
  assert.ok(studyCatalog2.includes(`export const FLASH_891_ENGINE_REF = "${engineRef}";`));
  assert.equal(studyCatalog2.includes("waitdefer"), false);
});
