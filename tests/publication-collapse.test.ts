import assert from "node:assert/strict";
import test from "node:test";
import { collapsePublication } from "../tools/publication-collapse.ts";
import { mergePublication } from "../tools/publication-merge.ts";
import { branch as publicationBranch, manualAttestation, parseReceipt } from "../tools/publication-verification.ts";
import { publicationWriterRef, withPublicationWriter } from "../tools/publication-writer.ts";
import { api, commit, date, git, history, note, patch, publicationFixture, routineBump, write } from "./publication-fixture.ts";

type Fixture = ReturnType<typeof publicationFixture>;
const collapse = (f: Fixture, options: Parameters<typeof collapsePublication>[0] = {}) => f.compilerEnvironment(() => collapsePublication({
  studyRemote: f.target, patchesRemote: f.source, read: f.read, write: f.restWrite, query: f.query, sign: f.sign,
  clock: f.clock, log: line => f.logs.push(line), submit: () => assert.fail("unexpected merge submission"), ...options,
}));
function prepareTwo(f: Fixture) {
  const first = f.first();
  assert.equal(f.run().outcome, "prepared");
  const second = f.next();
  assert.equal(f.run().outcome, "prepared");
  return [first, second];
}

function assertOriginalRefs(f: Fixture, heads: string[]) {
  for (const [i, head] of heads.entries()) assert.equal(git(f.target, "rev-parse", `refs/heads/${f.pulls[i].head.ref}`), head);
}

test("publication:collapse regenerates three frozen layers on live main through the top pin, with one snapshot and combined copy", t => {
  const f = publicationFixture(t);
  prepareTwo(f);
  f.time(date(10));
  patch(f.source, "atas-tune", "1.3.0", "dd");
  note(f.source, 9, "third", "Third operator change.");
  const top = commit(f.source, "Third frozen change", date(9));
  assert.equal(f.run().outcome, "prepared");
  f.time(date(20));
  patch(f.source, "atas-tune", "2.0.0", "ee");
  note(f.source, 11, "later", "Not in the frozen stack.");
  const latest = commit(f.source, "Later eligible upstream change", date(12));
  write(f.target, "README.md", "Preserve this unrelated study advance.\n");
  const live = commit(f.target, "Advance live study main", date(11));
  f.pulls[0].base.sha = live;
  const originalHeads = f.pulls.map(pull => pull.head.sha);
  const writes = f.writes.length;
  const cannotWrite = () => assert.fail("preview attempted a write");
  assert.equal(collapse(f, { dryRun: true, autoMerge: true, wait: true, sleep: cannotWrite,
    sign: cannotWrite, push: cannotWrite, write: cannotWrite }).outcome, "dry-run");
  assert.equal(f.writes.length, writes);
  assertOriginalRefs(f, originalHeads);
  assert.equal(collapse(f).outcome, "open");
  assert.deepEqual(f.writes.slice(writes).map(({ endpoint }) => endpoint), [
    `${api}/pulls`, `${api}/issues/3/comments`, `${api}/pulls/3`, `${api}/issues/2/comments`, `${api}/pulls/2`, `${api}/issues/1/comments`, `${api}/pulls/1`,
  ]);
  assert.deepEqual(f.pulls.map(pr => [pr.state, pr.merged]), [["closed", false], ["closed", false], ["closed", false], ["open", false]]);
  assertOriginalRefs(f, originalHeads);
  const replacement = f.pulls[3];
  const { sha: head, ref } = replacement.head;
  assert.equal(ref, publicationBranch(top, true));
  assert.equal(replacement.base.sha, live);
  assert.equal(replacement.base.ref, "main");
  assert.equal(replacement.stack, undefined);
  assert.equal(git(f.target, "rev-parse", `${head}^`), live);
  assert.match(git(f.target, "cat-file", "-p", head), /^gpgsig /m);
  const receipt = parseReceipt(git(f.target, "show", "-s", "--format=%B", head), top, ref);
  assert.deepEqual(receipt.collapse?.layers.map(layer => layer.head), originalHeads);
  assert.notEqual(receipt.upstream, latest);
  assert.match(git(f.target, "show", `${head}:data/patches-web.toml`), new RegExp(`bundle_revision = "${top}"\nrevision = "${top}"`));
  assert.equal(git(f.target, "diff", "--name-only", live, head, "--", history), `${history}/2.json`);
  assert.equal(git(f.target, "diff", "--name-only", live, head, "--", "changelog/"), "changelog/2026-03-10/firmware-distribution-2.toml");
  assert.match(git(f.target, "show", `${head}:changelog/2026-03-10/firmware-distribution-2.toml`), /mods = \[\]\n/);
  assert.equal(JSON.parse(git(f.target, "show", `${head}:data/distribution-notes.json`)).patchNotes["2026-03-09/third.toml"], 2);
  assert.match(replacement.body, /1\.0\.0 \| 1\.3\.0/);
  assert.equal(replacement.body.match(/Corrected operator change/g)?.length, 1);
  assert.equal(replacement.body.match(/First developer change/g)?.length, 1);
  assert.match(replacement.body, /Third operator change/);
  assert.doesNotMatch(replacement.body, /First operator change|Not in the frozen stack/);
  assert.match(f.logs.join("\n"), /Earliest ordinary age-based merge: 2026-03-27/);
  assert.equal(git(f.target, "rev-parse", "main"), live);
  const writesAfter = f.writes.length;
  assert.equal(collapse(f, { sign: cannotWrite, push: cannotWrite, write: cannotWrite }).outcome, "open");
  assert.equal(f.writes.length, writesAfter);
  // With the replacement pending, preparation accounts for the retained refs.
  assert.equal(f.run({ dryRun: true }).outcome, "dry-run");
  git(f.target, "update-ref", `refs/heads/${f.pulls[0].head.ref}`, head);
  assert.throws(() => f.run({ dryRun: true }), /ref changed/);
});

test("publication:collapse needs fresh Codex, CI and exact-head owner attestation even when age is explicitly waived", t => {
  const f = publicationFixture(t);
  prepareTwo(f);
  f.time(date(10));
  const first = collapse(f, { autoMerge: true });
  assert.equal(first.outcome, "waiting");
  const replacement = f.pulls[2];
  const { number, head: { sha: head } } = replacement;
  const base = replacement.base.sha;
  const tree = git(f.target, "rev-parse", `${head}^{tree}`);
  const candidate = git(f.target, "commit-tree", tree, "-p", base, "-p", head, "-m", "Test merge");
  git(f.target, "update-ref", `refs/pull/${number}/merge`, candidate);
  f.candidates.set(number, candidate);
  const codex = (commit_sha: string) => ({ user: { login: "chatgpt-codex-connector[bot]", type: "Bot", id: 199175422 },
    performed_via_github_app: { id: 1144995 }, body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({
      code_review: { status: "completed", has_any_findings: false, has_unresolved_findings: false, commit_sha },
    })} -->` });
  const attestation = (commit_id: string) => ({ user: { login: "rwjblue", type: "User", id: 12637 }, author_association: "OWNER",
    commit_id, state: "COMMENTED", submitted_at: date(10), body: manualAttestation });
  const oldHead = f.pulls[1].head.sha;
  f.comments.set(number, [codex(oldHead)]);
  f.reviews.set(number, [attestation(oldHead)]);
  const stale = collapse(f, { autoMerge: true, sleep: () => assert.fail("no-wait attempted to sleep") });
  assert.equal(stale.outcome, "waiting");
  assert.match(stale.message, /clean Codex/);
  assert.match(stale.message, /Missing green study CI/);
  assert.match(stale.message, /owner review/);
  f.comments.set(number, [codex(head)]);
  f.ci.add(head);
  const writes = f.writes.length;
  const cannotSubmit = () => { throw new Error("unexpected submission"); };
  let elapsed = 0;
  const sleeps: number[] = [];
  const timing = { wait: true, monotonicNow: () => elapsed, sleep(ms: number) { elapsed += ms; sleeps.push(ms); } };
  const missing = collapse(f, { autoMerge: true, ...timing, submit: cannotSubmit, sleep(ms) {
    if (elapsed === 0) {
      assert.match(f.logs.join("\n"), new RegExp(`Waiting up to 20 minutes.*${replacement.html_url}`));
      assert.match(f.logs.join("\n"), new RegExp(`#${number}: .*owner review as a Comment on the verified head: ${manualAttestation}`));
    }
    timing.sleep(ms);
  } });
  assert.equal(missing.outcome, "timeout");
  assert.match(missing.message, /Timed out.*20 minutes\. No merge was submitted\..*rerun with --auto-merge/);
  assert.deepEqual(sleeps, Array(20).fill(60_000));
  assert.equal(f.writes.length, writes);
  assert.equal(replacement.state, "open");

  elapsed = 0;
  sleeps.length = 0;
  const failedCI = collapse(f, { autoMerge: true, ...timing, submit: cannotSubmit, read(endpoint, paginate) {
    if (elapsed > 0 && endpoint === `${api}/commits/${head}/check-runs?filter=latest&per_page=100`) {
      return [{ total_count: 1, check_runs: [{ name: "Check (macos-latest)", head_sha: head,
        status: "completed", conclusion: "failure", app: { id: 15368 } }] }];
    }
    return f.read(endpoint, paginate);
  } });
  assert.equal(failedCI.outcome, "blocked");
  assert.match(failedCI.message, /CI Check \(macos-latest\).*failure/);
  assert.deepEqual(sleeps, [60_000]);

  elapsed = 0;
  sleeps.length = 0;
  assert.throws(() => collapse(f, { autoMerge: true, ...timing, submit: cannotSubmit, sleep(ms) {
    timing.sleep(ms);
    replacement.labels.push({ name: "publication-hold" });
  } }), /is held/);
  assert.deepEqual(sleeps, [60_000]);
  replacement.labels.length = 0;
  assert.equal(f.writes.length, writes);

  f.reviews.set(number, [attestation(head)]);
  assert.equal(mergePublication({ read: f.read, query: f.query, clock: f.clock, log() {} }).outcome, "age");
  assert.equal(collapse(f, { autoMerge: true, dryRun: true, wait: true, sleep: () => assert.fail("preview attempted to sleep") }).outcome, "dry-run");
  elapsed = 0;
  sleeps.length = 0;
  f.ci.delete(head);
  const uncertainSubmissions: object[] = [];
  const uncertain = collapse(f, { autoMerge: true, ...timing, sleep(ms) {
    timing.sleep(ms);
    if (elapsed === 8 * 60_000) f.ci.add(head);
  }, submit(id, options) {
    uncertainSubmissions.push({ id, options });
    throw new Error("uncertain submission response");
  } });
  assert.equal(uncertain.outcome, "unknown");
  assert.deepEqual(sleeps, Array(8).fill(60_000));
  assert.deepEqual(uncertainSubmissions, [{ id: number, options: { sha: head, merge_action: "default", merge_method: "squash" } }]);
  assert.equal(f.writes.length, writes);

  // An explicit new invocation, after reconciling the simulated write on GitHub.
  const submissions: object[] = [];
  const landed = collapse(f, { autoMerge: true, submit(id, options) {
    submissions.push({ id, options });
    const squash = git(f.target, "commit-tree", tree, "-p", base, "-m", "Fixture squash");
    git(f.target, "update-ref", "refs/heads/main", squash, base);
    replacement.base.sha = squash;
    replacement.merged = true;
    replacement.state = "closed";
    replacement.mergeCommit = squash;
    return { status: "merged", details: { sha: squash } };
  } });
  assert.equal(landed.outcome, "landed");
  assert.deepEqual(submissions, [{ id: number, options: { sha: head, merge_action: "default", merge_method: "squash" } }]);
  assert.equal(f.writes.length, writes);
  assert.equal(collapse(f, { autoMerge: true }).outcome, "no-op");
});

test("publication:collapse preserves the stack when a verified routine top stops before the cutoff", t => {
  const f = publicationFixture(t);
  f.first();
  assert.equal(f.run().outcome, "prepared");
  f.time(date(9));
  routineBump(f.source, "1.2.0", "cc", date(8, "13:00:00"));
  write(f.source, "README.md", "Shared change needs integration review.\n");
  commit(f.source, "Block the rest of the routine window", date(8, "14:00:00"));
  const options = { remote: f.target, log() {} };
  assert.equal(withPublicationWriter("prepare", false, writer => f.run({ selection: "routine", writer }), options).outcome, "prepared");
  const writes = f.writes.length;
  const originals = structuredClone(f.pulls);
  const heads = originals.map(pull => pull.head.sha);
  for (const dryRun of [true, false]) {
    const noWrite = () => assert.fail("truncated collapse must not sign, push or write");
    assert.throws(() => withPublicationWriter("collapse", dryRun,
      writer => collapse(f, { dryRun, writer, sign: noWrite, push: noWrite, write: noWrite }), options),
    /Cannot collapse a truncated routine top.*Leave the stack intact/);
  }
  assert.equal(f.writes.length, writes);
  assert.deepEqual(f.pulls, originals);
  assertOriginalRefs(f, heads);
  assert.equal(git(f.target, "branch", "--list", "*-collapsed"), "");
  assert.equal(git(f.target, "for-each-ref", publicationWriterRef), "");
});

test("publication:collapse accepts a full-cutoff routine top but signs only a manual collapse receipt", t => {
  const f = publicationFixture(t);
  f.first();
  assert.equal(f.run().outcome, "prepared");
  f.time(date(9));
  const top = routineBump(f.source, "1.2.0", "cc", date(8));
  const options = { remote: f.target, log() {} };
  assert.equal(withPublicationWriter("prepare", false, writer => f.run({ selection: "routine", writer }), options).outcome, "prepared");
  assert.equal(collapse(f).outcome, "open");
  const { sha: head, ref } = f.pulls[2].head;
  const cut = parseReceipt(git(f.target, "show", "-s", "--format=%B", head), top, ref);
  assert.deepEqual(cut.collapse?.layers.map(layer => layer.head), f.pulls.slice(0, 2).map(pull => pull.head.sha));
  assert.equal(cut.routine, undefined);
  assert.equal(collapse(f).outcome, "open");
});

test("publication:collapse has no destructive action for no stack or a net-zero distribution", t => {
  const f = publicationFixture(t);
  assert.equal(collapse(f, { autoMerge: true }).outcome, "no-op");
  f.first();
  assert.equal(f.run().outcome, "prepared");
  assert.equal(collapse(f, { autoMerge: true }).outcome, "no-op");
  f.time(date(9));
  patch(f.source, "atas-tune", "1.0.0", "aa");
  commit(f.source, "Restore the published patch", date(8));
  assert.equal(f.run().outcome, "prepared");
  const writes = f.writes.length;
  const heads = f.pulls.map(pr => pr.head.sha);
  assert.equal(collapse(f, { autoMerge: true }).outcome, "no-op");
  assert.equal(f.writes.length, writes);
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "open"]);
  assertOriginalRefs(f, heads);
});

test("publication:collapse rejects holds at any position, merge operations, hand edits and unknown refs", t => {
  const f = publicationFixture(t);
  prepareTwo(f);
  const writes = f.writes.length;
  const heads = f.pulls.map(pr => pr.head.sha);
  for (const pull of f.pulls) {
    pull.labels.push({ name: "publication-hold" });
    assert.throws(() => collapse(f, { autoMerge: true }), /is held/);
    pull.labels.length = 0;
  }
  const top = f.pulls[1];
  top.queued = true;
  assert.throws(() => collapse(f), /merge operation/);
  top.queued = false;
  top.auto_merge = {};
  assert.throws(() => collapse(f), /merge operation/);
  top.auto_merge = null;
  const orphan = `${top.head.ref}-collapsed`;
  git(f.target, "branch", orphan, top.head.sha);
  assert.throws(() => collapse(f), /Unaccounted publication ref/);
  git(f.target, "branch", "-D", orphan);
  git(f.target, "switch", "-q", top.head.ref);
  write(f.target, "README.md", "Manual changes.\n");
  top.head.sha = commit(f.target, "Manual edit", date(9));
  top.changed_files++;
  git(f.target, "switch", "-q", "main");
  assert.throws(() => collapse(f), /not verified the publication signature|expected parent/);
  assert.equal(f.writes.length, writes);
  assert.equal(git(f.target, "rev-parse", `refs/heads/${f.pulls[0].head.ref}`), heads[0]);
});

test("publication:collapse blocks a covering stack auto-merge request before writes and rechecks before closure", t => {
  const f = publicationFixture(t);
  prepareTwo(f);
  const [root, top] = f.pulls;
  const heads = f.pulls.map(pr => pr.head.sha);
  const writes = f.writes.length;
  let covering = true;
  const options: Parameters<typeof collapse>[1] = { query(query, variables) {
    const { id } = variables as { id: string };
    if (covering && id === root.node_id && query.includes("autoMergeRequest(includeStack: true)")) {
      return { node: { id, autoMergeRequest: { enabledAt: date(10) } } };
    }
    return f.query(query, variables);
  } };
  const blocked = new RegExp(`stack-wide GitHub auto-merge request covers #${root.number}`);
  assert.throws(() => collapse(f, options), blocked);
  assert.equal(f.writes.length, writes);
  assert.equal(git(f.target, "branch", "--list", "*-collapsed"), "");
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "open"]);
  assertOriginalRefs(f, heads);

  covering = false;
  f.afterWrite(endpoint => { if (endpoint === `${api}/issues/${top.number}/comments`) covering = true; });
  assert.throws(() => collapse(f, options), blocked);
  assert.deepEqual(f.writes.slice(writes).map(({ endpoint }) => endpoint), [`${api}/pulls`, `${api}/issues/${top.number}/comments`]);
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "open", "open"]);
  assertOriginalRefs(f, heads);

  covering = false;
  assert.equal(collapse(f, options).outcome, "open");
  assert.deepEqual(f.pulls.map(pr => pr.state), ["closed", "closed", "open"]);
  assertOriginalRefs(f, heads);
});

test("publication:collapse leaves originals intact on uncertain create, resumes partial closures, and stops on drift", t => {
  const f = publicationFixture(t);
  const [, topPin] = prepareTwo(f);
  const heads = f.pulls.map(pr => pr.head.sha);
  f.time(date(10));
  f.afterWrite(endpoint => { if (endpoint === `${api}/pulls`) throw new Error("unknown create response"); });
  assert.throws(() => collapse(f), /unknown create response[\s\S]*exact-head PR/);
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "open", "open"]);
  const replacement = f.pulls[2];
  assert.equal(replacement.head.ref, publicationBranch(topPin, true));
  f.afterWrite(endpoint => { if (endpoint === `${api}/pulls/2`) throw new Error("unknown close response"); });
  const options = { remote: f.target, log: () => {} };
  assert.throws(() => withPublicationWriter("collapse", false, writer => collapse(f, { writer }), options),
    /unknown close response[\s\S]*Inspect replacement/);
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "closed", "open"]);
  const claim = git(f.target, "rev-parse", publicationWriterRef);
  assert.match(claim, /^[0-9a-f]{40}$/);
  assert.throws(() => withPublicationWriter("prepare", false, () => assert.fail("uncertain collapse was bypassed"), options), /could not be acquired/);
  // Simulate a maintainer clearing the abandoned claim after inspecting the confirmed closure.
  git(f.target, "update-ref", "-d", publicationWriterRef, claim);
  f.afterWrite(() => {});
  const writes = f.writes.length;
  // Stale retained original refs are never exempted merely by PR number.
  const original = f.pulls[1].head.ref;
  git(f.target, "update-ref", `refs/heads/${original}`, replacement.head.sha);
  assert.throws(() => collapse(f), /ref changed/);
  git(f.target, "update-ref", `refs/heads/${original}`, heads[1]);
  assert.equal(f.writes.length, writes);
  assert.equal(collapse(f, { dryRun: true }).outcome, "dry-run");
  f.afterWrite(endpoint => { if (endpoint === `${api}/issues/1/comments`) replacement.labels.push({ name: "publication-hold" }); });
  assert.throws(() => collapse(f), /is held/);
  assert.equal(f.pulls[0].state, "open");
  replacement.labels.length = 0;
  f.afterWrite(() => {});
  assert.equal(withPublicationWriter("collapse", false, writer => collapse(f, { writer }), options).outcome, "open");
  assert.equal(git(f.target, "for-each-ref", publicationWriterRef), "");
  assert.equal(f.pulls.length, 3);
  assert.deepEqual(f.writes.slice(writes).map(({ endpoint }) => endpoint), [`${api}/issues/1/comments`, `${api}/pulls/1`]);
  assertOriginalRefs(f, heads);
});

test("publication:collapse stops on signing failure and an unclaimed replacement ref", t => {
  const f = publicationFixture(t);
  const [, top] = prepareTwo(f);
  const writes = f.writes.length;
  assert.throws(() => collapse(f, { sign: () => { throw new Error("signing-required"); } }), /signing-required/);
  assert.equal(f.writes.length, writes);
  assert.equal(git(f.target, "branch", "--list", "*-collapsed"), "");
  f.onWrite(() => { throw new Error("create did not reach GitHub"); });
  assert.throws(() => collapse(f), /did not reach GitHub[\s\S]*exact-head PR/);
  assert.equal(f.pulls.length, 2);
  assert.equal(git(f.target, "branch", "--list", "*-collapsed").trim(), publicationBranch(top, true));
  assert.throws(() => collapse(f), /Unaccounted publication ref/);
  assert.equal(f.writes.length, writes + 1);
  assert.deepEqual(f.pulls.map(pr => pr.state), ["open", "open"]);
});
