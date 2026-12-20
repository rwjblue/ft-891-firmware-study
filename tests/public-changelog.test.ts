import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  auditPublicChangelog,
  buildPublicChangelogDataset,
  parseCuratedEntry,
  renderAtomFeed,
} from "../tools/public-changelog.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");

test("parseCuratedEntry validates fields, links, covers, and items strictly", () => {
  const valid = parseCuratedEntry("dist-1.toml", `
date = "2026-12-20"
title = "Distribution 1: Initial Release"
surface = "firmware"
distributionRevision = 1
summary = "Initial curated release."
covers = ["ft-891-firmware-study:2026-12-20/example.toml"]
links = ["./mods.html", "https://github.com/rwjblue/ft-891-patches/pull/1"]

[[items]]
section = "Added"
text = "Added a new shortcut."
mods = ["eco-dim"]
technical = "eco-dim 0.1.0"
`, { tagIds: new Set(["eco-dim"]), hasDistribution: rev => rev === 1 });

  assert.equal(valid.id, "dist-1");
  assert.equal(valid.distributionRevision, 1);
  assert.equal(valid.maintenance, false);
  assert.equal(valid.historical, false);
  assert.equal(valid.items.length, 1);

  for (const [label, toml, pattern] of [
    ["unknown field", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nextra=1\n[[items]]\nsection="Added"\ntext="C"', /unknown fields/],
    ["bad date", 'date="2026-02-30"\ntitle="A"\nsurface="site"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /invalid calendar date/],
    ["bad surface", 'date="2026-12-20"\ntitle="A"\nsurface="blog"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /surface must be one of/],
    ["bad cover key", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\ncovers=["bad-key"]\n[[items]]\nsection="Added"\ntext="C"', /invalid covers key/],
    ["mailto link", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nlinks=["mailto:test@example.com"]\n[[items]]\nsection="Added"\ntext="C"', /HTTPS or relative site links/],
    ["unknown mod", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"\nmods=["no-such-mod"]', /unknown mod IDs/],
    ["unknown dist", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=99\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /unknown firmware distribution revision 99/],
    ["empty items", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nitems=[]', /non-empty array/],
  ] as const) {
    assert.throws(
      () => parseCuratedEntry("sample.toml", toml, { tagIds: new Set(["eco-dim"]), hasDistribution: rev => rev === 1 }),
      pattern,
      label,
    );
  }
});

test("auto-fallback covers uncurated fragments and Atom feeds split all vs firmware cleanly", t => {
  const root = temporaryRoot(t);
  const study = join(root, "study");
  const patches = join(root, "patches");
  mkdirSync(join(study, "changelog/2026-12-20"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  mkdirSync(join(study, "data/public-changelog"), { recursive: true });
  mkdirSync(join(study, "site/web"), { recursive: true });
  mkdirSync(join(patches, "changelog/2026-12-20"), { recursive: true });

  writeFileSync(join(study, "site/web/catalog.js"), `
export const PATCH_CATALOG = [{
  id: "quick-tune",
}];
export const PATCH_BY_ID = {};
`);
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  writeFileSync(join(study, "data/distribution-notes.json"), JSON.stringify({
    schemaVersion: 1,
    patchNotes: { "2026-12-20/qt.toml": 1 },
  }));
  writeFileSync(join(study, "changelog/2026-12-20/site-tweak.toml"),
    'audience = "operator"\nsection = "Added"\nmods = []\nsummary = "Added site polish & <demo>."\n');
  writeFileSync(join(patches, "changelog/2026-12-20/qt.toml"),
    'audience = "operator"\nsection = "Fixed"\nmods = ["quick-tune"]\nsummary = "Fixed Quick Tune countdown."\n');

  const audit = auditPublicChangelog([["ft-891-firmware-study", study], ["ft-891-patches", patches]], {
    studyRoot: study,
    requirePublishedPatchNotes: true,
  });
  assert.equal(audit.curatedCount, 0);
  assert.equal(audit.uncoveredCount, 2);

  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", study], ["ft-891-patches", patches]], {
    studyRoot: study,
    requirePublishedPatchNotes: true,
  });
  assert.equal(dataset.entries.length, 2);
  assert.ok(dataset.entries.every(e => e.uncurated));
  const distEntry = dataset.entries.find(e => e.id === "dist-1");
  assert.ok(distEntry);
  assert.equal(distEntry.surface, "firmware");
  assert.ok(distEntry.items[0]!.badges.some(b => b.kind === "transmits"));
  assert.ok(distEntry.items[0]!.badges.some(b => b.kind === "simulator"));

  const allFeed = renderAtomFeed(dataset, "all");
  const fwFeed = renderAtomFeed(dataset, "firmware");
  assert.match(allFeed, /<id>https:\/\/ft891\.n1rwj\.com\/changelog\.xml<\/id>/);
  assert.match(allFeed, /site polish &amp; &lt;demo&gt;/);
  assert.match(allFeed, /dist-1/);
  assert.match(allFeed, /updates-2026-12-20/);
  assert.match(fwFeed, /<id>https:\/\/ft891\.n1rwj\.com\/firmware\.xml<\/id>/);
  assert.match(fwFeed, /dist-1/);
  assert.doesNotMatch(fwFeed, /updates-2026-12-20/);
});

test("rejects duplicate covers and missing fragment references in study checkout", t => {
  const root = temporaryRoot(t);
  const study = join(root, "study");
  mkdirSync(join(study, "changelog/2026-12-20"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  mkdirSync(join(study, "data/public-changelog"), { recursive: true });
  mkdirSync(join(study, "site/web"), { recursive: true });
  writeFileSync(join(study, "site/web/catalog.js"), "export const PATCH_CATALOG = [];\nexport const PATCH_BY_ID = {};\n");
  writeFileSync(join(study, "changelog/2026-12-20/note.toml"),
    'audience = "operator"\nsection = "Added"\nmods = []\nsummary = "Note."\n');
  writeFileSync(join(study, "data/public-changelog/a.toml"),
    'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="A"\ncovers=["ft-891-firmware-study:2026-12-20/note.toml"]\n[[items]]\nsection="Added"\ntext="A"\n');
  writeFileSync(join(study, "data/public-changelog/b.toml"),
    'date="2026-12-20"\ntitle="B"\nsurface="site"\nsummary="B"\ncovers=["ft-891-firmware-study:2026-12-20/note.toml"]\n[[items]]\nsection="Added"\ntext="B"\n');

  assert.throws(
    () => auditPublicChangelog([["ft-891-firmware-study", study]], { studyRoot: study }),
    /already covered by a\.toml/,
  );
});

test("merges uncovered distribution notes into existing curated card without duplicate IDs", t => {
  const root = temporaryRoot(t);
  const study = join(root, "study");
  const patches = join(root, "patches");
  mkdirSync(join(study, "changelog/2026-12-20"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  mkdirSync(join(study, "data/public-changelog"), { recursive: true });
  mkdirSync(join(study, "site/web"), { recursive: true });
  mkdirSync(join(patches, "changelog/2026-12-20"), { recursive: true });

  writeFileSync(join(study, "site/web/catalog.js"), `
export const PATCH_CATALOG = [{
  id: "quick-tune",
}];
export const PATCH_BY_ID = {};
`);
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  writeFileSync(join(study, "data/distribution-notes.json"), JSON.stringify({
    schemaVersion: 1,
    patchNotes: { "2026-12-20/qt-a.toml": 1, "2026-12-20/qt-b.toml": 1 },
  }));
  writeFileSync(join(patches, "changelog/2026-12-20/qt-a.toml"),
    'audience = "operator"\nsection = "Added"\nmods = ["quick-tune"]\nsummary = "Curated note A."\n');
  writeFileSync(join(patches, "changelog/2026-12-20/qt-b.toml"),
    'audience = "operator"\nsection = "Fixed"\nmods = ["quick-tune"]\nsummary = "Uncovered note B."\n');
  writeFileSync(join(study, "data/public-changelog/dist-1.toml"), `
date = "2026-12-20"
title = "Distribution 1"
surface = "firmware"
distributionRevision = 1
summary = "Curated dist 1."
covers = ["ft-891-patches:2026-12-20/qt-a.toml"]

[[items]]
section = "Added"
text = "Curated item A."
mods = ["quick-tune"]
`);

  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", study], ["ft-891-patches", patches]], {
    studyRoot: study,
    requirePublishedPatchNotes: true,
  });
  assert.equal(dataset.entries.length, 1);
  assert.equal(dataset.entries[0]!.id, "dist-1");
  assert.equal(dataset.entries[0]!.items.length, 2);
  assert.equal(dataset.uncoveredCount, 1);
  assert.deepEqual(dataset.entries.map(e => e.id), [...new Set(dataset.entries.map(e => e.id))]);
});

test("repository curated public changelog covers all study operator fragments", () => {
  const audit = auditPublicChangelog([["ft-891-firmware-study", repo]], { studyRoot: repo });
  assert.ok(audit.curatedCount > 0);
  assert.equal(audit.uncoveredCount, 0, `Uncovered study notes: ${audit.uncovered.map(n => n.key).join(", ")}`);
});
