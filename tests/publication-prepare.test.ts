import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { publicationCutoff, selectFrozenPatch } from "../tools/publication-prepare.ts";
import { verifyFrozenPublicationMerge } from "../tools/publication-verification.ts";
import { publicationWriterRef, withPublicationWriter } from "../tools/publication-writer.ts";
import { api, branch, commit, date, git, history, note, patch, publicationFixture as fixture, url, write } from "./publication-fixture.ts";

test("publication-prepare uses exclusive New York midnight across both DST transitions", () => {
  for (const [when, expected] of [
    ["2026-03-08T12:00:00Z", "2026-03-08T05:00:00.000Z"], ["2026-03-09T12:00:00Z", "2026-03-09T04:00:00.000Z"],
    ["2026-11-01T12:00:00Z", "2026-11-01T04:00:00.000Z"], ["2026-11-02T04:59:59Z", "2026-11-01T04:00:00.000Z"],
    ["2026-11-02T05:00:00Z", "2026-11-02T05:00:00.000Z"],
  ]) assert.equal(publicationCutoff(new Date(when)).cutoff, expected);
});

test("publication-prepare freezes the first-parent integration, not a side commit, its author date, or a cutoff-time commit", t => {
  const f = fixture(t);
  git(f.source, "switch", "-qc", "side");
  write(f.source, "side.txt", "side\n");
  const side = commit(f.source, "Old side commit", date(2));
  git(f.source, "switch", "-q", "main");
  const picked = f.first();
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false",
    "merge", "--no-ff", "--no-edit", side], { cwd: f.source, env: { ...process.env, GIT_COMMITTER_DATE: date(8, "05:00:00") } });
  const tip = git(f.source, "rev-parse", "main");
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(8))).cutoff), picked);
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(7))).cutoff), picked);
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(9))).cutoff), tip);
  write(f.source, "skew.txt", "Clock skew\n");
  const skew = commit(f.source, "Non-monotonic integration", date(7));
  assert.throws(() => selectFrozenPatch(f.source, skew, publicationCutoff(new Date(date(8))).cutoff), /times cross the cutoff/);
});

test("publication-prepare reports the advisory before unbundled no-ops and real validation failures", t => {
  const f = fixture(t);
  assert.equal(f.run({ dryRun: true }).outcome, "no-op");
  assert.match(f.logs.join("\n"), /Candidate prefix: none\n  First blocker: none; waiting suffix: none/);
  patch(f.source, "unbundled", "1.0.0", "bb");
  const blocked = commit(f.source, "Unbundled patch", date(6));
  f.logs.length = 0;
  assert.equal(f.run({ dryRun: true }).outcome, "no-op");
  assert.ok(f.logs.some(line => line.includes(`First blocker: ${blocked} [unbundled]`)));
  assert.match(f.logs.join("\n"), /review integration: unbundled/);
  assert.match(f.logs.join("\n"), /firmware inputs are unchanged; pins have not moved/);
  note(f.source, 4, "unknown", "Manually integrate it first.", "operator", "unbundled");
  const badNote = commit(f.source, "Unknown operator tag", date(7));
  f.logs.length = 0;
  assert.throws(() => f.run({ dryRun: true }), /Candidate validation failed/);
  assert.ok(f.logs.some(line => line.includes(`Waiting suffix: 2 integration(s), ${blocked} through ${badNote}`)));
  assert.match(f.logs.join("\n"), /Routine integration advisory[\s\S]*unknown mod IDs.*unbundled/);
  assert.deepEqual(f.writes, []);
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
});

test("publication-prepare previews the unchanged frozen tip and both note audiences beyond the advisory prefix", t => {
  const f = fixture(t);
  const base = f.first();
  assert.equal(f.run().outcome, "prepared");
  assert.doesNotMatch(f.logs.join("\n"), /Routine integration advisory/);
  const declared = "\n\nStudy-Integration: none";
  note(f.source, 5, "routine", "Routine note after the prepared predecessor.");
  const eligible = commit(f.source, "Enrolled notes-only change" + declared, date(8, "13:00:00"));
  patch(f.source, "new-mod", "1.0.0", "aa");
  patch(f.source, "atas-tune", "1.2.0", "cc");
  const blocked = commit(f.source, "Mixed change in one integration" + declared, date(8, "16:00:00"));
  note(f.source, 5, "later", "Later developer note waits in the advisory.", "developer");
  const later = commit(f.source, "Later enrolled change" + declared, date(9, "03:55:00"));
  f.time(date(9));
  f.logs.length = 0;
  const result = f.run({ dryRun: true });
  assert.equal(result.outcome, "dry-run");
  assert.equal(result.branch, branch(later));
  const output = f.logs.join("\n");
  assert.ok(output.includes(`Verified predecessor: ${base}; cutoff tip: ${later}`));
  assert.ok(output.includes(`Candidate prefix: 1 through ${eligible}`));
  assert.ok(output.includes(`First blocker: ${blocked}`));
  assert.ok(output.includes(`Waiting suffix: 2 integration(s), ${blocked} through ${later}`));
  assert.match(output, /Would prepare distribution 3[\s\S]*Routine note after the prepared predecessor\.[\s\S]*Later developer note waits in the advisory\./);
  assert.equal(f.writes.length, 1);
  assert.equal(git(f.target, "rev-parse", "main"), f.main);
  assert.equal(git(f.target, "branch", "--list", branch(later)), "");
});

test("publication-prepare dry run and signed root leave main untouched; retry does not duplicate", t => {
  const f = fixture(t);
  const selected = f.first();
  for (const branchBackend of [undefined, "github-app"] as const) {
    assert.equal(f.run({ dryRun: true, branchBackend, sign: () => assert.fail("dry run signed"),
      push: () => assert.fail("dry run pushed"), write: () => assert.fail("dry run wrote to GitHub") }).outcome, "dry-run");
  }
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
  assert.deepEqual(f.writes, []);
  assert.match(f.logs.join("\n"), /Would prepare distribution 2/);
  const result = withPublicationWriter("prepare", false, writer => f.run({ writer }), { remote: f.target, log: () => {} });
  assert.equal(result.outcome, "prepared");
  assert.equal(git(f.target, "for-each-ref", publicationWriterRef), "");
  assert.equal(result.url, url(1));
  assert.equal(result.base, `main @ ${f.main}`);
  assert.equal(git(f.target, "rev-parse", "main"), f.main);
  assert.equal(f.pulls[0].head.ref, branch(selected));
  const head = f.pulls[0].head.sha;
  assert.match(git(f.target, "cat-file", "-p", head), /^gpgsig /m);
  assert.match(git(f.target, "show", `${head}:data/patches-web.toml`), new RegExp(`bundle_revision = "${selected}"\nrevision = "${selected}"`));
  assert.deepEqual(git(f.target, "diff", "--name-only", f.main, head, "--", history).split("\n"), [`${history}/2.json`]);
  assert.match(git(f.target, "show", `${head}:changelog/2026-03-08/firmware-distribution-2.toml`), /mods = \[\]\n/);
  assert.equal(JSON.parse(git(f.target, "show", `${head}:data/distribution-notes.json`)).patchNotes["2026-03-05/first.toml"], 2);
  assert.match(f.pulls[0].body, /1\.0\.0 \| 1\.1\.0/);
  assert.match(f.pulls[0].body, /First operator change/);
  assert.match(f.pulls[0].body, /First developer change/);
  assert.doesNotMatch(f.pulls[0].body, /Already published/);
  assert.equal(f.run().outcome, "no-op");
  assert.equal(f.writes.length, 1);
  assert.equal(git(f.target, "status", "--porcelain"), "");
});

test("publication-prepare creates and extends native order above a hold using only each frozen delta", t => {
  const f = fixture(t);
  const first = f.first();
  assert.equal(f.run().outcome, "prepared");
  f.pulls[0].labels.push({ name: "publication-hold" });
  const second = f.next();
  assert.equal(f.run().outcome, "prepared");
  assert.equal(f.pulls[1].base.ref, branch(first));
  assert.equal(f.pulls[1].head.ref, branch(second));
  assert.match(f.pulls[1].body, /Held below by #1/);
  assert.match(f.pulls[1].body, /1\.1\.0 \| 1\.2\.0/);
  assert.match(f.pulls[1].body, /Corrected operator change/);
  assert.doesNotMatch(f.pulls[1].body, /First operator change|First developer change/);
  assert.deepEqual(f.writes[2], { endpoint: `${api}/stacks`, fields: { pull_requests: [1, 2] } });
  assert.deepEqual(git(f.target, "diff", "--name-only", f.pulls[0].head.sha, f.pulls[1].head.sha, "--", history).split("\n"), [`${history}/3.json`]);
  f.time(date(10));
  patch(f.source, "atas-tune", "1.3.0", "dd");
  commit(f.source, "Third qualifying batch", date(9));
  assert.equal(f.run().outcome, "prepared");
  assert.deepEqual(f.writes[4], { endpoint: `${api}/stacks/40/add`, fields: { pull_requests: [3] } });
  assert.equal(f.run().outcome, "no-op");
  assert.equal(git(f.target, "rev-parse", `refs/heads/${branch(first)}`), f.pulls[0].head.sha);
});

test("publication-prepare refuses competing or manually changed ancestry without executing the PR tree", t => {
  const f = fixture(t);
  f.first();
  assert.equal(f.run().outcome, "prepared");
  f.next();
  const pr = f.pulls[0];
  git(f.target, "switch", "-q", pr.head.ref);
  write(f.target, "tools/build-mod-guides.ts", 'throw new Error("untrusted PR code ran");\n');
  pr.head.sha = commit(f.target, "Manual edits", date(8));
  pr.changed_files = git(f.target, "diff", "--name-only", "main", pr.head.sha).split("\n").length;
  git(f.target, "switch", "-q", "main");
  assert.throws(() => f.run(), /not verified the publication signature/);
  // Even a verified signature with the exact original receipt cannot authorize a different tree.
  const tree = git(f.target, "rev-parse", `${pr.head.sha}^{tree}`);
  const original = git(f.target, "rev-parse", `${pr.head.sha}^`);
  const forged = f.sign(f.target, tree, f.main, `${git(f.target, "show", "-s", "--format=%B", original)}\n`, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, forged);
  pr.head.sha = forged;
  assert.throws(() => f.run(), /differs from the generated frozen publication/);
  assert.doesNotMatch(f.logs.join("\n"), /untrusted PR code ran/);
  git(f.target, "branch", "manual-distribution", pr.head.sha);
  f.addPull("manual-distribution", "main");
  assert.throws(() => f.run(), /Competing publication roots/);
  assert.equal(f.writes.length, 1);
});

test("publication-prepare stops on ref drift and gives a safe recovery path for interrupted writes", t => {
  const race = fixture(t);
  race.first();
  race.onRead(path => {
    if (path === `${api}/pulls?state=open&per_page=100` && race.logs.some(line => line.startsWith("Preparing")) &&
        git(race.target, "rev-parse", "main") === race.main) {
      write(race.target, "README.md", "Concurrent study change\n");
      commit(race.target, "New study main", date(8));
    }
  });
  assert.throws(() => race.run(), /changed during preparation|changed while collecting status/);
  assert.deepEqual(race.writes, []);
  const interrupted = fixture(t);
  interrupted.first();
  interrupted.onWrite(() => { throw new Error("PR create connection lost"); });
  const options = { remote: interrupted.target, log: () => {} };
  assert.throws(() => withPublicationWriter("prepare", false, writer => interrupted.run({ writer }), options),
    /connection lost[\s\S]*exact-head PR before retrying/);
  assert.match(git(interrupted.target, "rev-parse", publicationWriterRef), /^[0-9a-f]{40}$/);
  assert.throws(() => withPublicationWriter("merge", false, () => assert.fail("uncertain prepare was bypassed"), options), /could not be acquired/);
  interrupted.time(date(9));
  assert.throws(() => interrupted.run(), /Unaccounted publication branch.*manual recovery/);
  assert.equal(interrupted.writes.length, 1);
});

test("publication-prepare does not duplicate an unlinked or already linked successor after an uncertain write", t => {
  for (const linkHappened of [false, true]) {
    const f = fixture(t);
    f.first();
    assert.equal(f.run().outcome, "prepared");
    f.next();
    const timeout = (endpoint: string) => { if (endpoint.endsWith("/stacks")) throw new Error("Stack link timed out"); };
    if (linkHappened) f.afterWrite(timeout);
    else f.onWrite(timeout);
    assert.throws(() => f.run(), /Stack link timed out[\s\S]*may not be linked/);
    if (linkHappened) assert.equal(f.run().outcome, "no-op");
    else assert.throws(() => f.run(), /require a verified native GitHub stack/);
    assert.equal(f.pulls.length, 2);
    assert.equal(f.writes.length, 3);
  }
});


test("publication-prepare does not create a ref after signing fails", t => {
  const f = fixture(t);
  f.first();
  assert.throws(() => f.run({ sign: () => { throw new Error("signing-required: fixture signer unavailable"); } }), /signing-required/);
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
  assert.deepEqual(f.writes, []);
});

test("publication merge reconstructs the actual candidate on advanced main without executing a proposed tree", t => {
  const f = fixture(t);
  const upstream = f.first();
  assert.equal(f.run().outcome, "prepared");
  const pr = f.pulls[0];
  const head = pr.head.sha;
  const body = git(f.target, "show", "-s", "--format=%B", head) + "\n";
  function verify(base: string, proposed: string, mergeTree: string, heads = [proposed]) {
    const merge = git(f.target, "commit-tree", mergeTree, "-p", base, "-p", proposed, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, merge);
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head: proposed, createdAt: pr.created_at,
      base, candidate: merge, predecessor: f.pin, selected: upstream, revision: 2, upstream, heads }, {
      studyRemote: f.target, patchesRemote: f.source, read: f.read, log: line => f.logs.push(line),
    }));
  }
  write(f.target, "README.md", "An unrelated main advance.\n");
  const base = commit(f.target, "Update study readme", date(9));
  git(f.target, "merge", "--no-commit", "--no-ff", head);
  const expected = git(f.target, "write-tree");
  git(f.target, "merge", "--abort");
  assert.deepEqual(verify(base, head, expected), { tree: expected, reviewedHeads: [head] });
  assert.throws(() => verify(base, head, git(f.target, "rev-parse", `${head}^{tree}`)), /changes the frozen layer's diff/);

  // A signed lookalike adds executable study code. It must not be checked out or run.
  git(f.target, "checkout", "--quiet", "--detach", head);
  write(f.target, "tools/build-mod-guides.ts", 'throw new Error("untrusted merge fixture code ran");\n');
  git(f.target, "add", "tools/build-mod-guides.ts");
  const badTree = git(f.target, "write-tree");
  git(f.target, "reset", "--hard", "HEAD");
  git(f.target, "switch", "-q", "main");
  f.time(date(9));
  const forged = f.sign(f.target, badTree, f.main, body, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, forged);
  assert.throws(() => verify(base, forged, expected, [forged, head]), /changes the frozen layer's diff/);
  git(f.target, "update-ref", "refs/heads/main", f.main);
  assert.throws(() => verify(f.main, forged, badTree, [forged]), /present at PR creation/);
  f.time(date(8));
  const oldDatedForgery = f.sign(f.target, badTree, f.main, body, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, oldDatedForgery);
  assert.throws(() => verify(f.main, oldDatedForgery, badTree), /does not reproduce the verified merge tree/);
  assert.doesNotMatch(f.logs.join("\n"), /untrusted merge fixture code ran/);
});

test("publication merge reuses reviewed heads only for a byte-identical mechanical rewrite", t => {
  const f = fixture(t);
  const upstream = f.first();
  assert.equal(f.run().outcome, "prepared");
  const pr = f.pulls[0];
  const old = pr.head.sha;
  const body = git(f.target, "show", "-s", "--format=%B", old) + "\n";
  const tree = git(f.target, "rev-parse", `${old}^{tree}`);
  const baseTree = git(f.target, "rev-parse", `${f.main}^{tree}`);
  const base = git(f.target, "commit-tree", baseTree, "-p", f.main, "-m", "Same-tree replacement base");
  git(f.target, "update-ref", "refs/heads/main", base);
  f.time(date(9));
  const sign = (text: string) => f.sign(f.target, tree, base, text, process.env);
  const verify = (head: string) => {
    const candidate = git(f.target, "commit-tree", tree, "-p", base, "-p", head, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, head);
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, candidate);
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head, createdAt: pr.created_at,
      base, candidate, predecessor: f.pin, selected: upstream, revision: 2, upstream, heads: [head, old] }, {
      studyRemote: f.target, patchesRemote: f.source, read: f.read, log: line => f.logs.push(line),
    }));
  };
  const next = sign(body);
  assert.deepEqual(verify(next), { tree, reviewedHeads: [next, old] });
  assert.throws(() => verify(sign(body.replace("Publication cutoff:", "Replacement\n\nPublication cutoff:"))), /head was replaced/);
});
