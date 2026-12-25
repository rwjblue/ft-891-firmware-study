import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadCatalogModIds, loadChangelogTagIds, parseFragment, readFragments, render } from "../tools/changelog.ts";

const modIds = new Set(["softkey-pages", "menu-favorites"]);
const example = `audience = "operator"
section = "Changed"
summary = "The screen now shows which soft-key page is active."
mods = ["softkey-pages"]
`;

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "ft891-changelog-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = join(root, "CHANGELOG.md");
  const day = join(root, "changelog/2026-12-12");
  mkdirSync(day, { recursive: true });
  const path = join(day, "page.toml");
  writeFileSync(path, example + 'links = ["https://example.org/pull/1"]\n');
  return { root, archive, day, path };
}

test("views select by audience, not by mod list or generated Markdown", t => {
  const { root, archive, day } = fixture(t);
  writeFileSync(archive, "## 2026-12-12\n- Flasher duplicate.\n");
  writeFileSync(join(day, "developer.toml"), example.replace("operator", "developer").replace("The screen", "The test"));
  writeFileSync(join(day, "tools.toml"), 'audience="developer"\nsection="Fixed"\nsummary="Compiler fix."');
  writeFileSync(join(day, "all.toml"), 'audience="operator"\nsection="Added"\nsummary="All operators."\nmods=["*"]');
  writeFileSync(join(day, "kit.toml"), 'audience="operator"\nsection="Changed"\nsummary="Kit advice."\nmods=[]');
  const notes = readFragments(root, modIds);
  assert.equal(render(notes), `# Changelog

Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog).

## 2026-12-12

### Added

- All operators.

### Changed

- Kit advice.
- The screen now shows which soft-key page is active. <https://example.org/pull/1>
`);
  const development = render(notes, "developer");
  assert.match(development, /The test.*\n\n### Fixed\n\n- Compiler fix\./);
  assert.doesNotMatch(development, /The screen|All operators|Kit advice|duplicate/);
  const all = render(notes, "all");
  assert.equal(all.match(/^- /gm)?.length, 5);
  assert.match(all, /developer:.*Compiler fix/);
  assert.match(all, /operator:.*Kit advice/);
});

test("readFragments reports the offending file on syntax, shape and audience errors", t => {
  const { root, path } = fixture(t);
  const invalid: [string | Buffer, RegExp][] = [
    [Buffer.from([0xff]), /UTF-8/],
    [example + 'section = "Fixed"', /page\.toml/],
    [example + "links = [", /page\.toml/],
    [example + 'source = "other"', /unknown fields: .*source/],
    [example.replace("Changed", "Other"), /section must/],
    [example.replace(/^audience.*$/m, ""), /audience must/],
    [example.replace("operator", "private"), /audience must/],
    [example.replace("operator", "developer").replace("softkey-pages", "unknown"), /unknown mod IDs/],
    [example.replace(/^summary.*$/m, ""), /summary must/],
    [example.replace(/^summary.*$/m, "summary = 1"), /summary must/],
    [example.replace(/^summary.*$/m, "summary = 2026-12-12"), /Quote TOML dates/],
    [example.replace(/^summary.*$/m, 'summary = "  "'), /summary must/],
    [example.replace("screen", "screen\\n"), /summary must/],
    [example.replace("screen", "screen\\uD800"), /page\.toml/],
    [example.replace("screen", "screen\\x41"), /page\.toml/],
    ["\ufeff" + example, /page\.toml/],
    [example.replace("screen", "screen\u2028"), /summary must/],
    [example.replace(/^mods.*$/m, ""), /mods must/],
    ...["0", "-1", '"1"'].map<[string, RegExp]>(value =>
      [example + `distributionRevision = ${value}\n`, /distributionRevision must be a positive integer/]),
    [example + "distributionRevision = 1.5\n", /Unsupported TOML float/],
    [example + "distributionRevision = 9007199254740992\n", /Unsafe TOML integer/],
    [example.replace("operator", "developer") + "distributionRevision = 1\n", /only for operator notes/],
    [example.replace('["softkey-pages"]', "[]") + "distributionRevision = 1\n", /with affected mods/],
    [example + 'severity = "high"\n', /severity must be one of/],
    [example + "severity = 1\n", /severity must be one of/],
    [example.replace("operator", "developer") + 'severity = "critical"\n', /severity is only for operator notes/],
    [example.replace('["softkey-pages"]', "[]") + 'severity = "critical"\n', /severity is only for operator notes/],
    [example + "affectsDistributions = [1]\n", /only allowed when severity = "critical" or section = "Fixed"/],
    [example.replace("Changed", "Fixed").replace("operator", "developer") + "affectsDistributions = [1]\n", /affectsDistributions is only for operator notes/],
    [example.replace("Changed", "Fixed").replace('["softkey-pages"]', "[]") + "affectsDistributions = [1]\n", /affectsDistributions is only for operator notes/],
    [example.replace("Changed", "Fixed") + "affectsDistributions = []\n", /non-empty array of distinct positive integers/],
    [example.replace("Changed", "Fixed") + "affectsDistributions = [0]\n", /non-empty array of distinct positive integers/],
    [example.replace("Changed", "Fixed") + "affectsDistributions = [-1]\n", /non-empty array of distinct positive integers/],
    [example.replace("Changed", "Fixed") + 'affectsDistributions = ["1"]\n', /non-empty array of distinct positive integers/],
    [example.replace("Changed", "Fixed") + "affectsDistributions = [1, 1]\n", /non-empty array of distinct positive integers/],
    [example.replace("Changed", "Fixed") + "distributionRevision = 2\naffectsDistributions = [2]\n", /earlier than distributionRevision 2/],
    [example.replace("Changed", "Fixed") + "distributionRevision = 2\naffectsDistributions = [1, 3]\n", /earlier than distributionRevision 2/],
  ];
  for (const value of ['"*"', '[1]', '["*", "softkey-pages"]', '["softkey-pages", "softkey-pages"]']) {
    invalid.push([example.replace('["softkey-pages"]', value), /mods must/]);
  }
  for (const id of ["unknown", "patches/softkey-pages", "recommended", "panel-relay", "build-version"]) {
    invalid.push([example.replace("softkey-pages", id), /unknown mod IDs/]);
  }
  for (const links of ['"https://example.org/pr"', '[1]', '["bad"]', '["http://example.org/pr"]',
    '["https:///pr"]', '["https://example.org/"]', '["https://host/path<>"]', '["https://host/a b"]']) {
    invalid.push([example + `links = ${links}`, /links must/]);
  }
  for (const [input, expected] of invalid) {
    writeFileSync(path, input);
    assert.throws(() => readFragments(root, modIds), error => {
      assert.ok(error instanceof Error);
      assert.ok(error.message.startsWith(`${path}: `));
      assert.match(error.message, expected);
      return true;
    });
  }
});

test("readFragments enforces calendar dates, lowercase slugs and regular paths at every level", t => {
  const { root, day, path } = fixture(t);
  const dir = join(root, "changelog");
  for (const name of ["0000-01-01", "1900-02-29", "2026-02-29", "2026-04-31", "2026-13-01", "20261212", "2026-1-01"]) {
    const bad = join(dir, name);
    renameSync(day, bad);
    assert.throws(() => readFragments(root, modIds), new RegExp(name));
    renameSync(bad, day);
  }
  const leap = join(dir, "2000-02-29");
  mkdirSync(leap);
  writeFileSync(join(leap, "first.toml"), example);
  assert.deepEqual(readFragments(root, modIds).map(note => note.date), ["2026-12-12", "2000-02-29"]);
  for (const name of ["Not-valid.toml", "-bad.toml", "a--b.toml", "a_b.toml", "file.txt"]) {
    const bad = join(day, name);
    writeFileSync(bad, example);
    assert.throws(() => readFragments(root, modIds), /lowercase descriptive-slug/);
    rmSync(bad);
  }
  for (const target of [path, day, dir]) {
    const saved = join(root, "saved");
    renameSync(target, saved);
    symlinkSync(saved, target);
    assert.throws(() => readFragments(root, modIds), /expected/);
    rmSync(target);
    renameSync(saved, target);
  }
});

test("changelog tags include aliases, retired mods and shared providers without exposing them to guides", t => {
  const { root } = fixture(t);
  const catalog = join(root, "catalog.js");
  writeFileSync(catalog, 'export const PATCH_BY_ID = {};\nexport const PATCH_CATALOG = [];');
  assert.throws(() => loadCatalogModIds(catalog), /could not locate PATCH_CATALOG/);
  const source = `throw new Error("do not run");
export const PATCH_CATALOG = [{
    id: "mod_1",
    aliases: ["softkey-pages", "older-name"],
}];
export const PATCH_BY_ID = {};
export const RETIRED_BUILD_MODS = Object.freeze([
    Object.freeze({
      id: "retired-mod",
    }),
]);
export const GRID_PROVIDERS = [
  {
    id: "shared-provider",
  },
];
    id: "recommended",
`;
  writeFileSync(catalog, source);
  assert.deepEqual(loadCatalogModIds(catalog), new Set(["mod_1"]));
  const history = () => loadChangelogTagIds(catalog);
  assert.deepEqual(history(), new Set(["mod_1", "retired-mod", "shared-provider", "softkey-pages", "older-name"]));
  assert.deepEqual(readFragments(root, history())[0]?.mods, ["softkey-pages"]);
  for (const invalid of ["mod_1", "retired-mod", "shared-provider", "softkey-pages", "*"]) {
    writeFileSync(catalog, source.replace("older-name", invalid));
    assert.throws(history, /duplicate mod alias/);
  }
});

test("readFragments accepts critical severity and affectsDistributions and renders critical prefix", t => {
  const { root, path } = fixture(t);
  writeFileSync(
    path,
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\ndistributionRevision = 3\naffectsDistributions = [1, 2]\nsummary = "Fixed TX freeze."\nmods = ["softkey-pages"]\n',
  );
  const notes = readFragments(root, modIds, { hasDistribution: rev => rev >= 1 && rev <= 3 });
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.severity, "critical");
  assert.deepEqual(notes[0]!.affectsDistributions, [1, 2]);
  assert.match(render(notes), /### Fixed\n\n- \*\*Critical fix:\*\* Fixed TX freeze\./);

  // Unknown affected distribution fails closed against hasDistribution.
  assert.throws(
    () => readFragments(root, modIds, { hasDistribution: rev => rev === 3 }),
    /unknown affected firmware distribution revision 1/,
  );

  // section = "Fixed" may specify affectsDistributions without severity = "critical".
  writeFileSync(
    path,
    'audience = "operator"\nsection = "Fixed"\ndistributionRevision = 3\naffectsDistributions = [2]\nsummary = "Minor Dist 2 fix."\nmods = ["softkey-pages"]\n',
  );
  const scoped = readFragments(root, modIds, { hasDistribution: rev => rev >= 1 && rev <= 3 });
  assert.equal(scoped[0]!.severity, undefined);
  assert.deepEqual(scoped[0]!.affectsDistributions, [2]);

  // Direct parseFragment without hasDistribution (used by upstream-tree readers)
  // performs structural validation without requiring study distribution history.
  const upstreamParsed = parseFragment(
    "changelog/2026-12-25/cessb-fix.toml",
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\naffectsDistributions = [17, 18]\nsummary = "Fixed CESSB TX freeze."\nmods = ["cessb"]\n',
  );
  assert.equal(upstreamParsed.severity, "critical");
  assert.deepEqual(upstreamParsed.affectsDistributions, [17, 18]);
  assert.throws(
    () => parseFragment(
      "changelog/2026-12-25/cessb-fix.toml",
      'audience = "operator"\nsection = "Added"\naffectsDistributions = [17, 18]\nsummary = "Bad scope."\nmods = ["cessb"]\n',
    ),
    /only allowed when severity = "critical" or section = "Fixed"/,
  );
});
