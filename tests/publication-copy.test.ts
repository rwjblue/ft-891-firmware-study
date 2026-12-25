import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  readPublicationNoteDelta, reconcileDistributionPatchNotes, renderPublicationCopy, type PublicationCopyInput,
  type PublicationNote, type PublicationNoteDelta,
} from "../tools/publication-copy.ts";

const day = "2026-12-16";
const datePath = (slug: string, date = day) => `changelog/${date}/${slug}.toml`;

function fixture(t: TestContext) {
  const repository = mkdtempSync(join(tmpdir(), "ft891-publication-copy-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=Fixture",
    "-c", "user.email=fixture@example.org", ...args], { cwd: repository, encoding: "utf8" }).trim();
  git("init", "--quiet", "--object-format=sha1", "--initial-branch=main");
  function note(slug: string, summary: string, { audience = "operator", mods = audience === "operator" ? ["menu-favorites"] : undefined,
    date = day, links }: { audience?: "operator" | "developer"; mods?: string[]; date?: string; links?: string[] } = {}) {
    const path = join(repository, datePath(slug, date));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [
      `audience = "${audience}"`, 'section = "Added"', `summary = ${JSON.stringify(summary)}`,
      ...(mods ? [`mods = ${JSON.stringify(mods)}`] : []), ...(links ? [`links = ${JSON.stringify(links)}`] : []), "",
    ].join("\n"));
  }
  function commit(message: string) {
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  }
  function move(from: string, to: string, date = day) {
    const target = join(repository, datePath(to, date));
    mkdirSync(dirname(target), { recursive: true });
    renameSync(join(repository, datePath(from)), target);
  }
  const del = (slug: string) => rmSync(join(repository, datePath(slug)));
  const delta = (selected: string, predecessor?: string) => readPublicationNoteDelta(repository, { predecessor, selected });
  return { repository, git, note, commit, move, del, delta };
}

function input(delta: PublicationNoteDelta, versions: PublicationCopyInput["versions"] = []): PublicationCopyInput {
  return {
    delta, versions, revision: 12, bundleSha256: "1".repeat(64), firmwareSha256: "2".repeat(64), snapshotSha256: "3".repeat(64),
    holdLabel: "hold:publication", eligibleAt: new Date("2026-12-19T20:00:00Z"),
  };
}

const favorites = (before: string, after: string) => ({ id: "menu-favorites", name: "Menu Favorites", before, after });

function describe(delta: PublicationNoteDelta) {
  return delta.notes.map(({ path, audience, change }) => [path, audience, change]);
}

test("adjacent and collapsed publication copy compare only their frozen endpoint trees", t => {
  const { note, move, del, commit, delta } = fixture(t);
  note("midday", "Open the **MODS** grid from the panel.");
  note("move-me", "The total remains unchanged.");
  note("format-me", "Hold A to change the selection.");
  note("move-and-edit", "Use Soft-key pages with the MODS grid to choose a shortcut before naming a favorite.");
  note("delete-me", "Obsolete behavior.");
  const p = commit("Previously published pin");

  note("operator-a", "Check the active page before assigning a key.", { mods: [] });
  note("developer-a", "Cover the shortcut in the simulator.", { audience: "developer" });
  note("transient", "This intermediate behavior does not last.");
  const a = commit("First new frozen pin");

  note("midday", "Open the **MODS** grid on either page.");
  note("backdated", "Record every mode separately.", { date: "2026-12-10", audience: "developer" });
  note("operator-b", "Add a new setting outside the current catalog.", { mods: ["upstream-only"] });
  move("move-me", "moved", "2026-12-17");
  note("duplicate", "The total remains unchanged.");
  note("move-and-edit", "Use Soft-key pages with the MODS grid to choose a shortcut before naming another favorite.");
  move("move-and-edit", "moved-and-edited");
  // A semantic move is unchanged even if Git cannot pair it by byte similarity.
  del("format-me");
  note("formatted", " Hold A to change the selection. ", { links: [] });
  del("delete-me");
  del("transient");
  const b = commit("Second new frozen pin");
  note("too-new", "Must not leak from newer HEAD.");
  commit("Beyond the frozen pin");
  note("dirty", "Must not leak from the working copy.");

  assert.deepEqual(describe(delta(a, p)), [
    [datePath("developer-a"), "developer", "added"],
    [datePath("operator-a"), "operator", "added"],
    [datePath("transient"), "operator", "added"],
  ]);
  const second = delta(b, a);
  assert.deepEqual(describe(second), [
    [datePath("midday"), "operator", "updated"],
    [datePath("moved-and-edited"), "operator", "updated"],
    [datePath("operator-b"), "operator", "added"],
    [datePath("backdated", "2026-12-10"), "developer", "added"],
  ]);
  const combined = delta(b, p);
  assert.deepEqual(combined.notes.map(note => note.path), [datePath("developer-a"), datePath("midday"),
    datePath("moved-and-edited"), datePath("operator-a"), datePath("operator-b"), datePath("backdated", "2026-12-10")]);
  assert.equal(combined.notes[1].change, "updated");
  assert.deepEqual(delta(b, b).notes, []);

  const firstCopy = renderPublicationCopy(input(delta(a, p), [favorites("1.7", "1.8")]));
  const secondCopy = renderPublicationCopy(input(second, [favorites("1.8", "1.9")]));
  const combinedCopy = renderPublicationCopy(input(combined, [favorites("1.7", "1.9")]));
  assert.match(firstCopy.pr.body, /\| Menu Favorites \| 1\.7 \| 1\.8 \|/);
  assert.match(secondCopy.pr.body, /\| Menu Favorites \| 1\.8 \| 1\.9 \|/);
  assert.doesNotMatch(secondCopy.pr.body, /Check the active page|Cover the shortcut/);
  assert.match(secondCopy.pr.body, /\*\*Updated note:\*\* Open the <strong>MODS<\/strong> grid on either page\./);
  assert.match(combinedCopy.pr.body, /\| Menu Favorites \| 1\.7 \| 1\.9 \|/);
  assert.doesNotMatch(combinedCopy.pr.body, /1\.8|intermediate behavior|Obsolete behavior|too-new|working copy/);
  assert.ok(secondCopy.pr.body.includes(`/compare/${a}...${b}`));
  assert.ok(combinedCopy.pr.body.includes(`/compare/${p}...${b}`));
});

test("small publication copy preserves inline content and links without activating refs or HTML", t => {
  const { note, commit, delta } = fixture(t);
  const link = "https://github.com/rwjblue/ft-891-patches/issues/147";
  note("operator", `Use **MODS**, \`FK_#1\` or [the guide](https://example.org/mods?a=1&b=2). Closes #147, @operator, </details> and ![image](https://example.org/image.png).`,
    { links: [link], mods: ["*"] });
  note("developer", "Check *both* MCU paths with `FK` and <https://example.org/tests>.", { audience: "developer" });
  const selected = commit("Initial batch");
  const copy = renderPublicationCopy(input(delta(selected), [favorites("1.7", "1.8"),
    { id: "mode-select", name: "Mode Select", after: "0.1.0" },
    { id: "retired", name: "Retired choice", before: "2.0" }]));
  assert.equal(copy.commit.subject, "Publish firmware distribution 12");
  assert.ok(copy.commit.body.includes(`Patch source: ${selected}`));
  assert.ok(copy.commit.body.split("\n").every(line => line.length <= 72));
  assert.equal(copy.pr.title, "Distribution 12: Menu Favorites, Mode Select, Retired choice");
  const { body } = copy.pr;
  assert.match(body, /\| Mode Select \| \*new\* \| 0\.1\.0 \|/);
  assert.match(body, /\| Retired choice \| 2\.0 \| \*removed\* \|/);
  assert.match(body, /<strong>MODS<\/strong>, <code>FK&#95;&#35;1<\/code>/);
  assert.ok(body.includes('<a href="https://example.org/mods?a=1&amp;b=2">the guide</a>'));
  assert.ok(body.includes(`<a href="${link}">ft-891-patches issue 147</a>`));
  assert.match(body, /C\u200bloses #\u200b147, @\u200boperator, &lt;\/details&gt;/);
  assert.doesNotMatch(body, /<img|Closes #147|@operator/);
  assert.equal(body.match(/<\/details>/g)?.length, 2);
  assert.ok(body.indexOf("Use <strong>MODS") < body.indexOf("<summary>1 developer note</summary>"));
  assert.match(body, /Check <em>both<\/em> MCU paths with <code>FK<\/code> and <a href="https:\/\/example.org\/tests">/);
  assert.ok(body.includes(`/commit/${selected}`));
  assert.ok(body.includes("**Publication hold label:** hold:publication · **Age eligible from:** 2026-12-19T20:00:00.000Z (age gate only; not a merge guarantee)."));
});

test("busy publication copy caps title highlights without dropping table rows or notes", () => {
  const notes: PublicationNote[] = Array.from({ length: 48 }, (_, i) => ({
    path: datePath(`note-${i}`), date: day, audience: i % 3 ? "developer" : "operator", section: i % 2 ? "Changed" : "Fixed",
    change: "added", summary: `Read evidence item ${i} with \`FK\`.`, links: [`https://example.org/evidence/${i}`],
  }));
  const versions = Array.from({ length: 16 }, (_, i) => ({ id: `mod-${i}`, name: `Example Mod ${i}`, before: "1.0", after: "1.1" }));
  versions.push({ id: "unchanged", name: "Unchanged", before: "1.1", after: "1.1" });
  const delta = { selected: "b".repeat(40), predecessor: "a".repeat(40), notes };
  const metadata = input(delta, versions);
  const copy = renderPublicationCopy(metadata);
  assert.deepEqual(renderPublicationCopy(metadata), copy);
  assert.equal(copy.pr.title, "Distribution 12: Example Mod 0, Example Mod 1, Example Mod 2 +13 more");
  const { body } = copy.pr;
  assert.match(body, /### Operator changes \(16\)/);
  assert.match(body, /<summary>32 developer notes<\/summary>/);
  assert.match(body, /\| Example Mod 15 \| 1\.0 \| 1\.1 \|/);
  assert.doesNotMatch(body, /Unchanged/);
  for (let i = 0; i < notes.length; i++) assert.ok(body.includes(`href="https://example.org/evidence/${i}"`));
  assert.throws(() => renderPublicationCopy(input({ ...delta, notes: [{ ...notes[0], summary: "é".repeat(34_000) }] })),
    /exceeds the 65536-byte copy limit/);
});

test("publication copy refuses invalid pins, unrelated commits and non-fragment Git entries", t => {
  const { repository, git, note, commit, delta } = fixture(t);
  const base = commit("Empty predecessor");
  note("legitimate", "New operator advice.");
  const selected = commit("Frozen target");
  assert.throws(() => delta("--all", base), /full lowercase Git commit SHAs/);
  assert.throws(() => delta(selected.slice(0, 8)), /full lowercase Git commit SHAs/);
  assert.throws(() => delta("1".repeat(40)), /git cat-file failed/);
  assert.throws(() => delta(git("rev-parse", `${selected}:${datePath("legitimate")}`)), /is not a commit/);
  assert.throws(() => delta(base, selected), /does not descend/);
  git("switch", "--quiet", "--create", "side", base);
  const side = commit("Unrelated sibling");
  assert.throws(() => delta(selected, side), /does not descend/);
  git("switch", "--quiet", "main");
  symlinkSync("legitimate.toml", join(repository, datePath("linked")));
  assert.throws(() => delta(commit("Symlink is not a note"), selected), /regular dated changelog fragment/);
});

test("reconcileDistributionPatchNotes carries revisions across renames, redates and link-only edits while pruning removed paths", t => {
  const { repository, note, move, del, commit } = fixture(t);
  note("steady", "Stays in place.");
  note("move-me", "Renamed without content change.");
  note("link-fix", "Link URL gets pinned.", { links: ["https://github.com/rwjblue/ft-891-patches/issues/1"] });
  note("edited", "Original summary.");
  note("removed", "Will be deleted.");
  note("dev-later", "Starts operator, becomes developer.");
  const before = commit("Distribution 4 pin");

  move("move-me", "redated", "2026-12-17");
  note("link-fix", "Link URL gets pinned.", { links: ["https://github.com/rwjblue/ft-891-patches/issues/2"] });
  note("edited", "Updated summary.");
  del("removed");
  note("dev-later", "Starts operator, becomes developer.", { audience: "developer" });
  note("brand-new", "New operator feature.", { date: "2026-12-17" });
  note("outside-decoder", "Operator note with empty mods.", { mods: [] });
  const after = commit("Distribution 5 pin");

  const existing = {
    [`${day}/steady.toml`]: 2,
    [`${day}/move-me.toml`]: 3,
    [`${day}/link-fix.toml`]: 4,
    [`${day}/edited.toml`]: 4,
    [`${day}/removed.toml`]: 1,
    [`${day}/dev-later.toml`]: 4,
  };
  const reconciled = reconcileDistributionPatchNotes(repository, { predecessor: before, selected: after }, existing, 5);
  assert.deepEqual(reconciled, {
    [`${day}/steady.toml`]: 2,
    "2026-12-17/redated.toml": 3,
    [`${day}/link-fix.toml`]: 4,
    [`${day}/edited.toml`]: 5,
    "2026-12-17/brand-new.toml": 5,
  });
});

test("publication note delta and reconciliation handle upstream critical fixes with affectsDistributions", t => {
  const { repository, commit, delta } = fixture(t);
  const before = commit("Base");
  const fixPath = join(repository, datePath("cessb-hotfix", "2026-12-25"));
  mkdirSync(dirname(fixPath), { recursive: true });
  writeFileSync(
    fixPath,
    'audience = "operator"\nsection = "Fixed"\nseverity = "critical"\naffectsDistributions = [17, 18]\nsummary = "Fixed CESSB TX freeze."\nmods = ["cessb"]\n',
  );
  const after = commit("Dist 19 critical fix");

  const notes = delta(after, before).notes;
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.severity, "critical");
  assert.deepEqual(notes[0]!.affectsDistributions, [17, 18]);

  const reconciled = reconcileDistributionPatchNotes(repository, { predecessor: before, selected: after }, {}, 19);
  assert.deepEqual(reconciled, { "2026-12-25/cessb-hotfix.toml": 19 });
});
