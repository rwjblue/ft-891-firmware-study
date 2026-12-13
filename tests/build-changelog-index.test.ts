import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  buildChangelogIndex, parseChangelogMarkdown, publishedArchive, publishedRevision,
} from "../tools/build-changelog-index.ts";
import { history, indexBytes } from "./changelog-reference.ts";
import { orderedSources } from "./website-fixtures.ts";

const repo = join(import.meta.dirname, "..");
const cli = join(import.meta.dirname, "../tools/build-changelog-index.ts");
const web = join(repo, "sim/web");

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-index-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("legacy inference respects whole IDs, paths, continuations, links, keywords and code points", () => {
  const first = "📻".repeat(60) + ".";
  const entries = parseChangelogMarkdown(`- flasher before history
## 2026-12-12
### Other Notes
- [Fix](docs.md) \`FT891_SOFTKEY-PAGES.patch.json\`;
  see \`patches/menu-favorites/readme\` and softkey-pages. Recovery.
  - Nested \`quick-tune\` ignored.
- no-quick-tune or menu-favorites_old, not a mod.
- \ufeffRequire a FRAM backup.\u001f
## 2026-12-11
- ${first} ${"x".repeat(200)} quick-tune
- ${"📻".repeat(241)} flasher`, new Set(["softkey-pages", "menu-favorites", "quick-tune"]), "patches");
  assert.equal(entries.length, 4);
  assert.deepEqual(entries[0], {
    date: "2026-12-12", section: "Other Notes", source: "patches", mods: ["menu-favorites", "softkey-pages"],
    summary: "Fix `FT891_SOFTKEY-PAGES.patch.json`; see `patches/menu-favorites/readme` and softkey-pages. Recovery.",
  });
  assert.deepEqual(entries[1].mods, ["*"]);
  assert.equal(entries[1].summary, "\ufeffRequire a FRAM backup.");
  assert.equal(entries[2].section, "Changed");
  assert.equal(entries[2].summary, first);
  assert.deepEqual(entries[2].mods, ["quick-tune"]);
  assert.equal(entries[3].summary, "📻".repeat(239) + "…");
});

test("index preserves section, source and filename order, explicit audiences and TOML key order", t => {
  const root = fixture(t);
  const sources = orderedSources(root);
  const index = buildChangelogIndex(sources);
  assert.deepEqual(index.sources, ["study", "patches"]);
  assert.deepEqual(index.repoVersions, {});
  assert.equal(index.latestDate, "2026-12-12");
  assert.deepEqual(index.entries.map(e => `${e.source}: ${e.summary}`), [
    "study: Legacy flasher.", "study: A → B, not quick-tune.", "study: Everyone.",
    "patches: Legacy flasher.", "patches: A → B, not quick-tune.", "patches: Everyone.",
    "study: Readback.", "patches: Readback.", "study: Recovery.", "patches: Recovery.",
  ]);
  assert.deepEqual(index.entries[1].mods, ["softkey-pages", "menu-favorites"]);
  assert.deepEqual(Object.keys(index.entries[1]), ["source", "date", "mods", "summary", "section"]);
  assert.equal(buildChangelogIndex(sources.toReversed()).entries[0].source, "patches");
});

test("CLI renders human links but writes only operator entries, byte for byte", t => {
  const root = fixture(t);
  const catalog = join(root, "catalog.js");
  const day = join(root, "changelog/2026-12-12");
  const study = join(root, "CHANGELOG.md");
  const out = join(root, "index.json");
  mkdirSync(day, { recursive: true });
  writeFileSync(catalog, 'export const PATCH_CATALOG = [];\nexport const PATCH_BY_ID = {};');
  writeFileSync(study, "## 2026-12-12\r\n- Flasher docs.\r\n");
  writeFileSync(join(day, "docs.toml"), 'section="Fixed"\nsummary="Flasher link."\nmods=[]');
  writeFileSync(join(day, "new.toml"), `section="Added"
summary='A → "B".'
mods=["*"]
links=["https://example.org/1"]`);
  const run = (...args: string[]) => execFileSync(process.execPath, [cli, "--study-changelog", study,
    "--catalog-js", catalog, "--out", out, ...args]);
  assert.deepEqual(run("--render"), Buffer.from(`# Changelog

## 2026-12-12

### Added

- A → "B". <https://example.org/1>

### Changed

- Flasher docs.

### Fixed

- Flasher link.
`));
  assert(!existsSync(out));
  assert.equal(run("--study-only").toString(),
    `Wrote 2 changelog entries (latest 2026-12-12) from ft-891-firmware-study -> ${out}\n`);
  assert.deepEqual(readFileSync(out), Buffer.from(String.raw`{
  "schemaVersion": 1,
  "latestDate": "2026-12-12",
  "sources": [
    "ft-891-firmware-study"
  ],
  "repoVersions": {},
  "bundledPatches": {},
  "entries": [
    {
      "source": "ft-891-firmware-study",
      "date": "2026-12-12",
      "section": "Added",
      "summary": "A → \"B\".",
      "mods": [
        "*"
      ]
    },
    {
      "date": "2026-12-12",
      "section": "Changed",
      "source": "ft-891-firmware-study",
      "mods": [
        "*"
      ],
      "summary": "Flasher docs."
    }
  ]
}
`));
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
  const sources = ["ft-891-firmware-study", "ft-891-patches"];
  const entries = [
    ...sources.flatMap(source => [
      { date, section: "Changed", source, mods: ["*"], summary: "Legacy flasher." },
      { source, date, mods: ["softkey-pages", "menu-favorites"], summary: "A → B, not quick-tune.", section: "Changed" },
      { source, date, section: "Changed", summary: "Everyone.", mods: ["*"] },
    ]),
    ...sources.map(source => ({ date, section: "Other", source, mods: ["*"], summary: "Readback." })),
    ...sources.map(source => ({ date: "2026-12-11", section: "Changed", source, mods: ["*"], summary: "Recovery." })),
  ];
  const expected = history(dirname(study), dirname(patches));
  assert.deepEqual(indexBytes(expected.entries, expected.latestDate, expected.repoVersions, true), indexBytes(entries, date, {}, true));
  assert.deepEqual(execFileSync(process.execPath, [cli, "--study-changelog", study, "--patches-changelog", patches, "--out", out]),
    Buffer.from(`Wrote 10 changelog entries (latest 2026-12-12) from ft-891-firmware-study, ft-891-patches -> ${out}\n`));
  assert.deepEqual(readFileSync(out), indexBytes(entries, date, {}, true));
});

test("archive rendering groups full Markdown while the index keeps operator continuations in source order", t => {
  const root = fixture(t);
  const [[, study], [, patches]] = orderedSources(root);
  appendFileSync(study, `  See [instructions](docs.md).
  - Nested quick-tune.
\tContinue here.
### Other Notes
- Reinstall.
### Other
- Erase.
`);
  const expected = history(dirname(study), dirname(patches));
  const render = Buffer.from(`# Changelog

## 2026-12-12

### Added

- Flasher docs.

### Changed

- Legacy flasher.
- A → B, not quick-tune. <https://host/pr>
- Everyone.

### Other

- Readback.
  See [instructions](docs.md).
  - Nested quick-tune.
\tContinue here.
- Erase.

### Other Notes

- Reinstall.

## 2026-12-11

### Changed

- Recovery.
`);
  assert.deepEqual(expected.render, render);
  const args = [cli, "--study-changelog", study];
  assert.deepEqual(execFileSync(process.execPath, [...args, "--render"]), render);
  const date = "2026-12-12";
  const source = "ft-891-firmware-study";
  assert.deepEqual(expected.entries.slice(6, 10), [
    { date, section: "Other", source, mods: ["*"], summary: "Readback. See instructions. Continue here." },
    { date, section: "Other Notes", source, mods: ["*"], summary: "Reinstall." },
    { date, section: "Other", source, mods: ["*"], summary: "Erase." },
    { date, section: "Other", source: "ft-891-patches", mods: ["*"], summary: "Readback." },
  ]);
  const out = join(root, "index.json");
  assert.deepEqual(execFileSync(process.execPath, [...args, "--patches-changelog", patches, "--out", out]),
    Buffer.from(`Wrote 12 changelog entries (latest ${date}) from ft-891-firmware-study, ft-891-patches -> ${out}\n`));
  assert.deepEqual(readFileSync(out), indexBytes(expected.entries, date, {}, true));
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
  assert.equal(publishedRevision(undefined, root), revision);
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

test("publishedArchive requires a matching checkout and two clean history inputs, not a parent HEAD", t => {
  const root = fixture(t);
  const archive = join(root, "CHANGELOG.md");
  const dir = join(root, "changelog");
  const fragment = join(dir, "2026-12-12/one.toml");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q", "--object-format=sha1");
  writeFileSync(archive, "## 2026-12-12\n- Legacy flasher.\n");
  mkdirSync(join(dir, "2026-12-12"), { recursive: true });
  writeFileSync(fragment, 'section="Changed"\nsummary="All."\nmods=["*"]');
  git("add", "CHANGELOG.md", "changelog");
  git("commit", "-qm", "Fixture");
  const revision = git("rev-parse", "HEAD");
  assert.throws(() => publishedArchive(root, "0".repeat(40)), /expected patches checkout/);
  assert.throws(() => publishedArchive(dir, revision), /expected patches checkout/);
  const nested = join(root, "nested");
  mkdirSync(nested);
  const other = join(nested, "CHANGELOG.md");
  writeFileSync(other, "not a note");
  assert.equal(publishedArchive(root, revision), archive);
  const index = buildChangelogIndex([["patches", archive], ["fixture", other]]);
  assert.deepEqual(index.repoVersions, { patches: { commit: revision, short: revision.slice(0, 8) } });
  for (const input of [archive, dir]) {
    const saved = join(root, "saved");
    renameSync(input, saved);
    assert.throws(() => publishedArchive(root, revision), /expected both/);
    symlinkSync(saved, input);
    assert.throws(() => publishedArchive(root, revision), /expected both/);
    rmSync(input);
    renameSync(saved, input);
  }
  for (const input of [archive, fragment, join(dir, "new.toml")]) {
    appendFileSync(input, "\n");
    assert.throws(() => publishedArchive(root, revision), /clean patches notes/);
    git("add", input);
    assert.throws(() => publishedArchive(root, revision), /clean patches notes/);
    git("restore", "--staged", "--worktree", "--", input);
  }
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
