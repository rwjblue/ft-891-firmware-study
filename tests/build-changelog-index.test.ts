import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  buildChangelogIndex, publishedNotes, publishedRevision,
} from "../tools/build-changelog-index.ts";
import { history, indexBytes } from "./changelog-reference.ts";
import { orderedSources } from "./website-fixtures.ts";

const repo = join(import.meta.dirname, "..");
const cli = join(import.meta.dirname, "../tools/build-changelog-index.ts");
const web = join(repo, "site/web");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("TOML is the only input, with stable source, filename and key order", t => {
  const root = fixture(t);
  const sources = orderedSources(root);
  const index = buildChangelogIndex(sources);
  assert.deepEqual(index.sources, ["study", "patches"]);
  assert.deepEqual(index.repoVersions, {});
  assert.equal(index.latestDate, "2026-12-12");
  assert.deepEqual(index.entries.map(e => `${e.source}: ${e.summary}`), [
    "study: A → B, not quick-tune.", "study: Everyone.",
    "patches: A → B, not quick-tune.", "patches: Everyone.",
  ]);
  assert.deepEqual(index.entries[0].mods, ["softkey-pages", "menu-favorites"]);
  assert.deepEqual(Object.keys(index.entries[0]), ["source", "date", "mods", "summary", "section"]);
  assert.equal(buildChangelogIndex(sources.toReversed()).entries[0].source, "patches");
  for (const [, dir] of sources) rmSync(join(dir, "CHANGELOG.md"));
  assert.deepEqual(buildChangelogIndex(sources), index);
});

test("the MODS key click provider note renders and indexes once without selecting consumers", t => {
  const root = fixture(t);
  const dir = join(root, "changelog/2026-12-16");
  const newer = join(root, "changelog/2026-12-17");
  mkdirSync(dir, { recursive: true });
  mkdirSync(newer);
  const file = join(dir, "mods-page-beep.toml");
  // Isolate the operator note from ft-891-patches #162, not newer patch notes.
  const summary = "A short F press now plays the usual key click when leaving MODS. Simulator verified.";
  const upstream = `audience = "operator"\nsection = "Fixed"\nsummary = "${summary}"\nmods = ["function-pages"]\n`;
  writeFileSync(file, upstream + 'links = ["https://github.com/rwjblue/ft-891-patches/issues/161"]\n');
  writeFileSync(join(newer, "dev.toml"), upstream.replace('"operator"', '"developer"'));
  writeFileSync(join(newer, "advice.toml"), upstream.replace('["function-pages"]', '[]'));
  const sources = [["ft-891-patches", root]] as const;
  const index = buildChangelogIndex(sources);
  assert.equal(index.latestDate, "2026-12-16");
  assert.deepEqual(index.entries, [{ source: "ft-891-patches", date: "2026-12-16", section: "Fixed",
    summary, mods: ["function-pages"] }]);
  const all = execFileSync(process.execPath, [cli, "--render", "--all", "--study-changelog", join(root, "changelog")],
    { encoding: "utf8" });
  assert.ok(all.includes(`**operator:** ${summary} [ft-891-patches#161]`));
  assert.ok(all.includes(`**developer:** ${summary}`));

  for (const [tags, error] of [
    ['["function-pages", "function-page"]', /unknown mod IDs: \['function-page'\]/],
    ['["*", "function-pages"]', /"\*" must stand alone/],
    ['["function-pages", "function-pages"]', /mods must be distinct/],
  ] as const) {
    writeFileSync(file, upstream.replace('["function-pages"]', tags));
    assert.throws(() => buildChangelogIndex(sources), error);
  }
});

test("render writes both views deterministically without feeding them back to the index", t => {
  const root = fixture(t);
  const [[, study]] = orderedSources(root);
  const out = join(root, "index.json");
  const operator = join(study, "CHANGELOG.md");
  const development = join(study, "CHANGELOG.development.md");
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "--study-changelog", join(study, "changelog"),
    "--out", out, ...args]);
  run("--study-only");
  const before = readFileSync(out);
  run("--render", "--write");
  assert.deepEqual(readFileSync(operator), run("--render"));
  assert.deepEqual(readFileSync(development), run("--render", "--developer"));
  assert.match(readFileSync(development, "utf8"), /Flasher docs/);
  assert.doesNotMatch(readFileSync(operator, "utf8"), /Legacy|Flasher docs/);
  assert.match(run("--render", "--all").toString(), /developer:.*Flasher docs/);
  run("--study-only");
  assert.deepEqual(readFileSync(out), before);
  writeFileSync(join(study, "changelog/2026-12-12/invalid.toml"), "invalid");
  const saved = readFileSync(operator);
  assert.throws(() => run("--render", "--write"), /invalid\.toml/);
  assert.deepEqual(readFileSync(operator), saved);
});

test("real study CLI renders the complete history and operator index byte for byte", t => {
  const out = join(fixture(t), "out/index.json");
  const { render, entries, latestDate, repoVersions } = history();
  assert.deepEqual(execFileSync(process.execPath, [cli, "--render"]), render);
  assert.deepEqual(execFileSync(process.execPath, [cli, "--study-only", "--out", out]),
    Buffer.from(`Wrote ${entries.length} changelog entries (latest ${latestDate}) from ft-891-firmware-study -> ${out}\n`));
  assert.deepEqual(readFileSync(out), indexBytes(entries, latestDate, repoVersions, false));
});

test("mixed CLI preserves ties, explicit key order, escapes, patch bytes and final LF", t => {
  const root = fixture(t);
  const [[, study], [, patches]] = orderedSources(root);
  const out = join(root, "out/index.json");
  const date = "2026-12-12";
  const entries = ["ft-891-firmware-study", "ft-891-patches"].flatMap(source => [
    { source, date, mods: ["softkey-pages", "menu-favorites"], summary: "A → B, not quick-tune.", section: "Changed" },
    { source, date, section: "Changed", summary: "Everyone.", mods: ["*"] },
  ]);
  const expected = history(study, patches);
  assert.deepEqual(indexBytes(expected.entries, expected.latestDate, expected.repoVersions, true), indexBytes(entries, date, {}, true));
  assert.deepEqual(execFileSync(process.execPath, [cli, "--study-changelog", join(study, "changelog"),
    "--patches-changelog", join(patches, "changelog"), "--out", out]),
    Buffer.from(`Wrote 4 changelog entries (latest 2026-12-12) from ft-891-firmware-study, ft-891-patches -> ${out}\n`));
  assert.deepEqual(readFileSync(out), indexBytes(entries, date, {}, true));
});

test("custom catalog: preview hashes raw bytes, falls back to filenames and skips malformed files", t => {
  const root = fixture(t);
  const catalog = join(root, "catalog.js");
  const dir = join(root, "patches");
  writeFileSync(catalog, 'export const PATCH_CATALOG = [];\nexport const PATCH_BY_ID = {};');
  mkdirSync(dir);
  const raw = '{ "version":"1.0" }\r\n';
  writeFileSync(join(dir, "fallback.patch.json"), raw);
  writeFileSync(join(dir, "broken.patch.json"), "{");
  writeFileSync(join(dir, "corrupt.patch.json"), Buffer.from([0xff]));
  writeFileSync(join(dir, "not-a-patch.json"), "{}");
  const index = buildChangelogIndex([], catalog);
  assert.equal(index.latestDate, "");
  assert.deepEqual(index.bundledPatches, {
    fallback: { version: "1.0", sha256: createHash("sha256").update(raw).digest("hex") },
  });
});

test("publishedRevision verifies raw bytes, file names, automatic components and the immutable pin", t => {
  const root = fixture(t);
  const pin = join(root, "pin.toml");
  const dir = join(root, "patches");
  const revision = publishedRevision();
  assert.match(revision, /^[0-9a-f]{40}$/);
  writeFileSync(pin, 'revision = "main"\nrevision = "other"');
  assert.throws(() => publishedRevision(pin), /pin\.toml:/);
  for (const bad of ["main", revision.slice(0, 8), "A".repeat(40), revision + "\\n"]) {
    writeFileSync(pin, `revision = "${bad}"`);
    assert.throws(() => publishedRevision(pin), /immutable patches commit/);
  }
  const changed = () => assert.throws(() => publishedRevision(undefined, root), /web bundle changed/);
  changed();
  cpSync(join(web, "patches"), dir, { recursive: true });
  assert.throws(() => publishedRevision(undefined, root), /missing catalog\.js/);
  copyFileSync(join(web, "catalog.js"), join(root, "catalog.js"));
  assert.equal(publishedRevision(undefined, root), revision);
  // Manual drift in FLASH_891_PATCHES_REF or a remote patch sha256 fails closed offline.
  const catalogCopy = join(root, "catalog.js");
  const originalCatalog = readFileSync(catalogCopy, "utf8");
  writeFileSync(catalogCopy, originalCatalog.replace(
    /export const FLASH_891_PATCHES_REF = "[0-9a-f]{40}";/,
    `export const FLASH_891_PATCHES_REF = "${"0".repeat(40)}";`,
  ));
  assert.throws(() => publishedRevision(undefined, root), /upstream 891flash patch pins changed/);
  writeFileSync(catalogCopy, originalCatalog.replace(
    'sha256: "f1cf5a955cac90edb9f58af9e2b4a444d790d56a7fdbe58548760082f61782d2"',
    `sha256: "${"1".repeat(64)}"`,
  ));
  assert.throws(() => publishedRevision(undefined, root), /upstream 891flash patch pins changed/);
  writeFileSync(catalogCopy, originalCatalog);
  const component = join(dir, "panel-relay.patch.json");
  const other = join(dir, "other.patch.json");
  renameSync(component, other);
  changed();
  renameSync(other, component);
  writeFileSync(other, "{");
  changed();
  rmSync(other);
  appendFileSync(component, " ");
  changed();
  rmSync(component);
  changed();
});

test("publishedNotes requires a matching checkout and clean TOML inputs, not a parent HEAD", t => {
  const root = fixture(t);
  const archive = join(root, "CHANGELOG.md");
  const dir = join(root, "changelog");
  const fragment = join(dir, "2026-12-12/one.toml");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "--object-format=sha1");
  writeFileSync(archive, "## 2026-12-12\n- Legacy flasher.\n");
  mkdirSync(join(dir, "2026-12-12"), { recursive: true });
  writeFileSync(fragment, 'audience="operator"\nsection="Changed"\nsummary="All."\nmods=["*"]');
  git("add", "CHANGELOG.md", "changelog");
  git("commit", "-qm", "Fixture");
  const revision = git("rev-parse", "HEAD");
  assert.throws(() => publishedNotes(root, "0".repeat(40)), /expected patches checkout/);
  assert.throws(() => publishedNotes(dir, revision), /expected patches checkout/);
  const nested = join(root, "nested");
  mkdirSync(join(nested, "changelog"), { recursive: true });
  rmSync(archive);
  assert.equal(publishedNotes(root, revision), root);
  const index = buildChangelogIndex([["patches", root], ["fixture", nested]]);
  assert.deepEqual(index.repoVersions, { patches: { commit: revision, short: revision.slice(0, 8) } });
  const saved = join(root, "saved");
  renameSync(dir, saved);
  assert.throws(() => publishedNotes(root, revision), /expected changelog/);
  symlinkSync(saved, dir);
  assert.throws(() => publishedNotes(root, revision), /expected changelog/);
  rmSync(dir);
  renameSync(saved, dir);
  for (const input of [fragment, join(dir, "new.toml")]) {
    appendFileSync(input, "\n");
    assert.throws(() => publishedNotes(root, revision), /clean patches notes/);
    git("add", input);
    assert.throws(() => publishedNotes(root, revision), /clean patches notes/);
    git("restore", "--staged", "--worktree", "--", input);
  }
  const upstreamPin = join(root, "data/891flash.toml");
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(upstreamPin, 'revision = "a"\n');
  assert.throws(() => publishedNotes(root, revision), /clean patches notes/);
  rmSync(upstreamPin);
});

test("CLI emits only the verified revision or a diagnostic; failed requests never write an index", t => {
  const root = fixture(t);
  const out = join(root, "index.json");
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, "--out", out, ...args], { encoding: "utf8" });
  const result = run("--published-revision");
  assert.equal(result.status, 0);
  assert.equal(result.stdout, `${publishedRevision()}\n`);
  assert.equal(result.stderr, "");
  assert.ok(!existsSync(out));
  const invalid = join(root, "CHANGELOG.md");
  const day = join(root, "changelog/2026-12-12");
  mkdirSync(day, { recursive: true });
  writeFileSync(invalid, "# History");
  writeFileSync(join(day, "broken.toml"), "mods = [");
  for (const [args, reason] of [
    [["--render", "--study-changelog", invalid], /broken\.toml:/],
    [["--patches-changelog", invalid], /broken\.toml:/],
    [["--published-revision", "--catalog-js", join(root, "catalog.js")], /web bundle changed/],
    [["--published-patches", root], /expected patches checkout/],
    [["--patches-changelog", join(root, "missing.md")], /missing\.md/],
    [["--render", "--study-only"], /not allowed with/],
    [["--developer"], /use --render/],
    [["--render", "--all", "--write"], /at most one/],
    [["--published-revision", "--patches-changelog", "unused"], /not allowed with/],
    [["--out"], /argument/i],
  ] as const) {
    const failure = run(...args);
    assert.equal(failure.status, 2);
    assert.equal(failure.stdout, "");
    assert.match(failure.stderr, reason);
    assert.ok(!existsSync(out));
  }
});

test("distribution-notes.json stamps distributionRevision onto ft-891-patches operator notes and fails closed on published builds", t => {
  const root = fixture(t);
  const study = join(root, "study");
  const patches = join(root, "patches");
  mkdirSync(join(study, "changelog/2026-12-19"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  mkdirSync(join(patches, "changelog/2026-12-19"), { recursive: true });
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  copyFileSync(join(repo, "data/firmware-distributions/2.json"), join(study, "data/firmware-distributions/2.json"));
  writeFileSync(
    join(patches, "changelog/2026-12-19/mode-select.toml"),
    'audience = "operator"\nsection = "Changed"\nsummary = "Mode select improvement."\nmods = ["mode-select"]\n',
  );
  writeFileSync(
    join(study, "data/distribution-notes.json"),
    JSON.stringify({ schemaVersion: 1, patchNotes: { "2026-12-19/mode-select.toml": 2 } }, null, 2) + "\n",
  );
  const sources = [["ft-891-firmware-study", study], ["ft-891-patches", patches]] as const;
  const indexed = buildChangelogIndex(sources, join(web, "catalog.js"), { requirePublishedPatchNotes: true });
  assert.deepEqual(indexed.entries, [{
    source: "ft-891-patches",
    date: "2026-12-19",
    section: "Changed",
    summary: "Mode select improvement.",
    mods: ["mode-select"],
    distributionRevision: 2,
  }]);

  writeFileSync(
    join(patches, "changelog/2026-12-19/unmapped.toml"),
    'audience = "operator"\nsection = "Fixed"\nsummary = "Unmapped fix."\nmods = ["mode-select"]\n',
  );
  // Local preview without requirePublishedPatchNotes tolerates an unmapped draft note.
  const local = buildChangelogIndex(sources, join(web, "catalog.js"));
  assert.equal(local.entries.length, 2);
  assert.equal(local.entries.find(e => e.summary === "Unmapped fix.")?.distributionRevision, undefined);
  // Published builds fail closed on unmapped operator patch notes.
  assert.throws(
    () => buildChangelogIndex(sources, join(web, "catalog.js"), { requirePublishedPatchNotes: true }),
    /unmapped\.toml: missing distributionRevision mapping/,
  );

  // Unknown distribution revision in data/distribution-notes.json fails closed.
  writeFileSync(
    join(study, "data/distribution-notes.json"),
    JSON.stringify({ schemaVersion: 1, patchNotes: { "2026-12-19/mode-select.toml": 99 } }, null, 2) + "\n",
  );
  assert.throws(
    () => buildChangelogIndex(sources, join(web, "catalog.js")),
    /unknown firmware distribution revision 99/,
  );
});

test("critical severity and affectsDistributions propagate into changelog_index.json and validate against mapped revision", t => {
  const root = fixture(t);
  const study = join(root, "study");
  const patches = join(root, "patches");
  mkdirSync(join(study, "changelog/2026-12-19"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  mkdirSync(join(patches, "changelog/2026-12-19"), { recursive: true });
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  copyFileSync(join(repo, "data/firmware-distributions/2.json"), join(study, "data/firmware-distributions/2.json"));
  writeFileSync(
    join(patches, "changelog/2026-12-19/cessb-fix.toml"),
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\naffectsDistributions = [1]\nsummary = "Fixed critical TX freeze."\nmods = ["cessb"]\n',
  );
  writeFileSync(
    join(study, "data/distribution-notes.json"),
    JSON.stringify({ schemaVersion: 1, patchNotes: { "2026-12-19/cessb-fix.toml": 2 } }, null, 2) + "\n",
  );
  const sources = [["ft-891-firmware-study", study], ["ft-891-patches", patches]] as const;
  const indexed = buildChangelogIndex(sources, join(web, "catalog.js"), { requirePublishedPatchNotes: true });
  assert.deepEqual(indexed.entries, [{
    source: "ft-891-patches",
    date: "2026-12-19",
    section: "Fixed",
    severity: "critical",
    affectsDistributions: [1],
    summary: "Fixed critical TX freeze.",
    mods: ["cessb"],
    distributionRevision: 2,
  }]);

  // Mapping to revision 1 fails closed because affectsDistributions includes 1 (>= mapped).
  writeFileSync(
    join(study, "data/distribution-notes.json"),
    JSON.stringify({ schemaVersion: 1, patchNotes: { "2026-12-19/cessb-fix.toml": 1 } }, null, 2) + "\n",
  );
  assert.throws(
    () => buildChangelogIndex(sources, join(web, "catalog.js"), { requirePublishedPatchNotes: true }),
    /affectsDistributions must only list revisions earlier than distributionRevision 1/,
  );
});
