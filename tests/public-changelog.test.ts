import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { publishedRevision } from "../tools/build-changelog-index.ts";
import {
  auditPublicChangelog,
  buildPublicChangelogDataset,
  parseCuratedEntry,
  renderAtomFeed,
  type CatalogModule,
} from "../tools/public-changelog.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");

test("parseCuratedEntry validates fields, links, covers, distribution naming, and items strictly", () => {
  const valid = parseCuratedEntry("dist-1.toml", `
date = "2026-12-20"
title = "Distribution 1: Initial Release"
surface = "firmware"
distributionRevision = 1
summary = "Initial curated release."
covers = ["ft-891-firmware-study:2026-12-20/example.toml"]
links = ["./features.html", "https://github.com/rwjblue/ft-891-patches/pull/1"]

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

  for (const [label, filename, toml, pattern] of [
    ["unknown field", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nextra=1\n[[items]]\nsection="Added"\ntext="C"', /unknown fields/],
    ["bad date", "sample.toml", 'date="2026-02-30"\ntitle="A"\nsurface="site"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /invalid calendar date/],
    ["bad surface", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="blog"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /surface must be one of/],
    ["bad cover key", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\ncovers=["bad-key"]\n[[items]]\nsection="Added"\ntext="C"', /invalid covers key/],
    ["mailto link", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nlinks=["mailto:test@example.com"]\n[[items]]\nsection="Added"\ntext="C"', /HTTPS or relative site links/],
    ["unknown mod", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"\nmods=["no-such-mod"]', /unknown mod IDs/],
    ["unknown dist", "dist-99.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=99\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /unknown firmware distribution revision 99/],
    ["wrong dist filename", "2026-12-20-dist-1.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=1\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /must be named dist-1\.toml/],
    ["non-firmware dist surface", "dist-1.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\ndistributionRevision=1\nsummary="B"\n[[items]]\nsection="Added"\ntext="C"', /must set surface = "firmware"/],
    ["empty items", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\nitems=[]', /non-empty array/],
    ["bad item severity", "sample.toml", 'date="2026-12-20"\ntitle="A"\nsurface="site"\nsummary="B"\n[[items]]\nsection="Fixed"\nseverity="high"\ntext="C"', /severity must be one of/],
    ["affectsDistributions on Added without critical", "dist-2.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=2\nsummary="B"\n[[items]]\nsection="Added"\naffectsDistributions=[1]\ntext="C"', /only allowed when severity = "critical" or section = "Fixed"/],
    ["empty affectsDistributions", "dist-2.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=2\nsummary="B"\n[[items]]\nsection="Fixed"\nseverity="critical"\naffectsDistributions=[]\ntext="C"', /non-empty array of distinct positive integers/],
    ["duplicate affectsDistributions", "dist-2.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=2\nsummary="B"\n[[items]]\nsection="Fixed"\nseverity="critical"\naffectsDistributions=[1, 1]\ntext="C"', /non-empty array of distinct positive integers/],
    ["affectsDistributions >= distributionRevision", "dist-2.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=2\nsummary="B"\n[[items]]\nsection="Fixed"\nseverity="critical"\naffectsDistributions=[2]\ntext="C"', /earlier than distributionRevision 2/],
    ["unknown affected distribution", "dist-2.toml", 'date="2026-12-20"\ntitle="A"\nsurface="firmware"\ndistributionRevision=2\nsummary="B"\n[[items]]\nsection="Fixed"\nseverity="critical"\naffectsDistributions=[99]\ntext="C"', /unknown firmware distribution revision 99/],
  ] as const) {
    assert.throws(
      () => parseCuratedEntry(filename, toml, { tagIds: new Set(["eco-dim"]), hasDistribution: rev => rev === 1 || rev === 2 }),
      pattern,
      label,
    );
  }
});

test("auto-fallback covers uncurated fragments and Atom feeds emit distinct sub-day timestamps and hyperlinks", t => {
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
  writeFileSync(join(study, "data/distribution-notes.json"), JSON.stringify({
    schemaVersion: 1,
    patchNotes: { "2026-12-20/qt.toml": 1 },
  }));
  writeFileSync(join(study, "changelog/2026-12-20/site-tweak.toml"),
    'audience = "operator"\nsection = "Added"\nmods = []\nlinks = ["https://github.com/rwjblue/ft-891-firmware-study/pull/700"]\nsummary = "Added site polish & <demo>."\n');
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
  assert.ok(distEntry.items[0]!.badges.some(b => b.kind === "simulator" && b.label === "Simulator tested" && b.href === "./faq.html#what-do-the-test-status-badges-mean"));

  const allFeed = renderAtomFeed(dataset, "all");
  const fwFeed = renderAtomFeed(dataset, "firmware");
  assert.match(allFeed, /<id>https:\/\/ft891\.n1rwj\.com\/changelog\.xml<\/id>/);
  assert.match(allFeed, /site polish &amp; &lt;demo&gt;/);
  assert.match(allFeed, /dist-1/);
  assert.match(allFeed, /updates-2026-12-20/);
  assert.match(allFeed, /<updated>2026-12-20T12:01:00Z<\/updated>/);
  assert.match(allFeed, /<updated>2026-12-20T12:00:00Z<\/updated>/);
  assert.match(allFeed, /https:\/\/ft891\.n1rwj\.com\/features\/quick-tune\//);
  assert.match(allFeed, /<link href="https:\/\/ft891\.n1rwj\.com\/changelog\/dist-1\/" rel="alternate" type="text\/html"\/>/);
  assert.match(allFeed, /https:\/\/ft891\.n1rwj\.com\/flash\.html/);
  assert.match(allFeed, /https:\/\/github\.com\/rwjblue\/ft-891-firmware-study\/pull\/700/);
  assert.match(fwFeed, /<id>https:\/\/ft891\.n1rwj\.com\/firmware\.xml<\/id>/);
  assert.match(fwFeed, /dist-1/);
  assert.doesNotMatch(fwFeed, /updates-2026-12-20/);
  // Same entry carries the exact same timestamp across both feeds.
  assert.match(fwFeed, /<updated>2026-12-20T12:01:00Z<\/updated>/);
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

test("merges uncovered distribution notes into existing curated card, marks uncurated, and skips duplicate study rollup", t => {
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
  writeFileSync(join(study, "changelog/2026-12-20/dist-rollup.toml"),
    'audience = "operator"\nsection = "Changed"\nmods = ["*"]\ndistributionRevision = 1\nsummary = "Rollup summary."\n');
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
  assert.equal(dataset.entries[0]!.uncurated, true);
  assert.equal(dataset.entries[0]!.items.length, 2);
  assert.ok(!dataset.entries[0]!.items.some(i => i.text === "Rollup summary."));
  assert.equal(dataset.uncoveredCount, 2);
  assert.deepEqual(dataset.entries.map(e => e.id), [...new Set(dataset.entries.map(e => e.id))]);
});

test("enriches status severity precedence, retired/provider labels, and omits live badges on historical records", t => {
  const root = temporaryRoot(t);
  const study = join(root, "study");
  mkdirSync(join(study, "changelog/2026-12-20"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  copyFileSync(join(repo, "data/firmware-distributions/1.json"), join(study, "data/firmware-distributions/1.json"));
  mkdirSync(join(study, "data/public-changelog"), { recursive: true });
  mkdirSync(join(study, "site/web"), { recursive: true });

  writeFileSync(join(study, "site/web/catalog.js"), `
export const PATCH_CATALOG = [
  {
    id: "mod-issue",
  },
  {
    id: "mod-untested",
  },
  {
    id: "mod-cpu",
  },
];
export const PATCH_BY_ID = {};
export const GRID_PROVIDERS = [
  {
    id: "function-pages",
  },
];
export const RETIRED_BUILD_MODS = Object.freeze([
  Object.freeze({
    id: "old-mod",
  }),
  Object.freeze({
    id: "already-labeled",
  }),
]);
`);

  writeFileSync(join(study, "data/public-changelog/2026-12-20-current.toml"), `
date = "2026-12-20"
title = "Current Entry"
surface = "site"
summary = "Tests badge precedence and chip labels."

[[items]]
section = "Changed"
text = "Untested followed by cpu must stay Untested."
mods = ["mod-untested", "mod-cpu"]

[[items]]
section = "Fixed"
text = "Issue followed by cpu must show Known issue."
mods = ["mod-issue", "mod-cpu"]

[[items]]
section = "Fixed"
text = "Provider and retired labels avoid duplicates."
mods = ["function-pages", "old-mod", "already-labeled"]
`);

  writeFileSync(join(study, "data/public-changelog/2026-12-15-old.toml"), `
date = "2026-12-15"
title = "Historical Entry"
surface = "firmware"
historical = true
summary = "Historical pre-v2 note."

[[items]]
section = "Added"
text = "Early build note."
mods = ["mod-issue", "mod-untested"]
`);

  const catalog: CatalogModule = {
    PATCH_CATALOG: [
      { id: "mod-issue", name: "Mod Issue", shortName: "Mod Issue", status: "issue", inRecommended: true },
      { id: "mod-untested", name: "Mod Untested", shortName: "Mod Untested", status: "untested", inRecommended: false },
      { id: "mod-cpu", name: "Mod CPU", shortName: "Mod CPU", status: "cpu", inRecommended: true },
    ],
    PATCH_BY_ID: {
      "mod-issue": { id: "mod-issue", name: "Mod Issue", shortName: "Mod Issue", status: "issue", inRecommended: true },
      "mod-untested": { id: "mod-untested", name: "Mod Untested", shortName: "Mod Untested", status: "untested", inRecommended: false },
      "mod-cpu": { id: "mod-cpu", name: "Mod CPU", shortName: "Mod CPU", status: "cpu", inRecommended: true },
    },
    GRID_PROVIDERS: [
      { id: "function-pages", shortName: "function-pages" },
    ],
    RETIRED_BUILD_MODS: [
      { id: "old-mod", shortName: "Old Mod" },
      { id: "already-labeled", shortName: "Legacy Tool (retired)" },
    ],
  };

  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", study]], {
    studyRoot: study,
    catalog,
  });

  const current = dataset.entries.find(e => e.id === "2026-12-20-current")!;
  const untestedItem = current.items.find(i => i.text.includes("stay Untested"))!;
  assert.deepEqual(
    untestedItem.badges.map(({ kind, label, href }) => ({ kind, label, href })),
    [
      { kind: "simulator", label: "Untested", href: "./faq.html#what-do-the-test-status-badges-mean" },
      { kind: "optional", label: "Optional", href: "./faq.html#what-do-the-test-status-badges-mean" },
    ],
  );
  assert.ok(untestedItem.badges.every(b => typeof b.title === "string" && b.title.length > 0));

  const issueItem = current.items.find(i => i.text.includes("Known issue"))!;
  assert.deepEqual(
    issueItem.badges.map(({ kind, label, href }) => ({ kind, label, href })),
    [
      { kind: "issue", label: "Known issue", href: "./faq.html#what-do-the-test-status-badges-mean" },
    ],
  );

  const labelsItem = current.items.find(i => i.text.includes("avoid duplicates"))!;
  assert.deepEqual(labelsItem.mods.map(m => m.label), [
    "MODS Pages",
    "Old Mod (retired)",
    "Legacy Tool (retired)",
  ]);

  const historical = dataset.entries.find(e => e.id === "2026-12-15-old")!;
  assert.deepEqual(historical.items[0]!.badges, []);
});

test("repository curated public changelog covers all published operator fragments", () => {
  const sources: [string, string][] = [["ft-891-firmware-study", repo]];
  const cachedPatches = join(repo, "site/.patch-notes", publishedRevision());
  if (existsSync(cachedPatches)) {
    sources.push(["ft-891-patches", cachedPatches]);
  }
  const audit = auditPublicChangelog(sources, {
    studyRoot: repo,
    requirePublishedPatchNotes: sources.length > 1,
  });
  assert.ok(audit.curatedCount > 0);
  assert.equal(audit.uncoveredCount, 0, `Uncovered notes: ${audit.uncovered.map(n => n.key).join(", ")}`);
});

test("critical severity renders Critical fix badge, inherits from covered fragments, and tags Atom feeds", t => {
  const root = temporaryRoot(t);
  const study = join(root, "study");
  const patches = join(root, "patches");
  mkdirSync(join(study, "changelog/2026-12-25"), { recursive: true });
  mkdirSync(join(study, "data/firmware-distributions"), { recursive: true });
  mkdirSync(join(study, "data/public-changelog"), { recursive: true });
  mkdirSync(join(study, "site/web"), { recursive: true });
  mkdirSync(join(patches, "changelog/2026-12-25"), { recursive: true });

  for (const rev of [1, 2, 3]) {
    copyFileSync(join(repo, `data/firmware-distributions/${rev}.json`), join(study, `data/firmware-distributions/${rev}.json`));
  }
  writeFileSync(join(study, "site/web/catalog.js"), `
export const PATCH_CATALOG = [
  {
    id: "cessb",
  },
  {
    id: "quick-tune",
  },
];
export const PATCH_BY_ID = {};
`);
  writeFileSync(join(study, "data/distribution-notes.json"), JSON.stringify({
    schemaVersion: 1,
    patchNotes: {
      "2026-12-25/cessb-critical.toml": 3,
      "2026-12-25/qt-fallback.toml": 2,
    },
  }));
  writeFileSync(
    join(patches, "changelog/2026-12-25/cessb-critical.toml"),
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\naffectsDistributions = [1, 2]\nmods = ["cessb"]\nsummary = "Fixed critical CESSB TX freeze."\n',
  );
  writeFileSync(
    join(patches, "changelog/2026-12-25/qt-fallback.toml"),
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\naffectsDistributions = [1]\nmods = ["quick-tune"]\nsummary = "Fixed critical Quick Tune abort."\n',
  );
  // Curated dist-3 omits severity on the Fixed item to verify automatic inheritance from covered critical fragment.
  writeFileSync(join(study, "data/public-changelog/dist-3.toml"), `
date = "2026-12-25"
title = "Distribution 3: CESSB Hotfix"
surface = "firmware"
distributionRevision = 3
summary = "Fixes a critical CESSB TX freeze affecting Distributions 1 and 2."
covers = ["ft-891-patches:2026-12-25/cessb-critical.toml"]

[[items]]
section = "Fixed"
text = "Fixed CESSB TX freeze on PTT release."
mods = ["cessb"]

[[items]]
section = "Changed"
text = "Routine note that should not inherit critical severity."
mods = ["cessb"]
`);

  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", study], ["ft-891-patches", patches]], {
    studyRoot: study,
    requirePublishedPatchNotes: true,
  });

  const dist3 = dataset.entries.find(e => e.id === "dist-3")!;
  assert.equal(dist3.hasCriticalFix, true);
  const fixedItem = dist3.items.find(i => i.section === "Fixed")!;
  assert.equal(fixedItem.severity, "critical");
  assert.deepEqual(fixedItem.affectsDistributions, [1, 2]);
  assert.equal(fixedItem.badges[0]?.kind, "critical");
  assert.equal(fixedItem.badges[0]?.label, "Critical fix");
  assert.match(fixedItem.badges[0]?.title ?? "", /Distributions 1–2/);

  const changedItem = dist3.items.find(i => i.section === "Changed")!;
  assert.equal(changedItem.severity, undefined);
  assert.ok(!changedItem.badges.some(b => b.kind === "critical"));

  // Uncurated fallback entry also carries critical severity and affectsDistributions.
  const dist2 = dataset.entries.find(e => e.id === "dist-2")!;
  assert.equal(dist2.uncurated, true);
  assert.equal(dist2.hasCriticalFix, true);
  assert.equal(dist2.items[0]!.severity, "critical");
  assert.deepEqual(dist2.items[0]!.affectsDistributions, [1]);
  assert.equal(dist2.items[0]!.badges[0]?.kind, "critical");

  const fwFeed = renderAtomFeed(dataset, "firmware");
  const allFeed = renderAtomFeed(dataset, "all");
  for (const feed of [fwFeed, allFeed]) {
    assert.match(feed, /<title>\[Critical fix\] Distribution 3: CESSB Hotfix<\/title>/);
    assert.match(feed, /<category term="critical"\/>/);
    assert.match(feed, /\[Critical fix/);
  }
});
