import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { serializeDistribution } from "../tools/firmware-distribution.ts";
import { mergePublication, publicationAgeGate, type PublicationMergeOptions } from "../tools/publication-merge.ts";
import type { AsyncMergeOptions, MergeState, PushEvent } from "../tools/publication-merge-github.ts";

const repo = "rwjblue/ft-891-firmware-study";
const api = `repos/${repo}`;
const patches = "repos/rwjblue/ft-891-patches";
const sha = (n: number) => n.toString(16).padStart(2, "0").padEnd(40, "0");
const base = sha(1), head = sha(2), candidate = sha(3), landed = sha(4), tree = sha(5);
const before = sha(6), selected = sha(7), upperPin = sha(8), upperHead = sha(9), old = sha(10);
const created = "2026-12-08T03:45:00Z";
const eligible = "2026-12-15T03:45:00.000Z";
const uuid = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
const hash = (value: unknown) => createHash("sha256").update(serializeDistribution(value)).digest("hex");
const codex = (commit = head, { findings = false, unresolved = false, status = "completed" } = {}) => ({
  user: { id: 199175422, login: "chatgpt-codex-connector[bot]", type: "Bot" }, performed_via_github_app: { id: 1144995 },
  body: `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 ${JSON.stringify({ code_review: {
    commit_sha: commit, status, has_any_findings: findings, has_unresolved_findings: unresolved,
  }, security_review: { commit_sha: null, status: null } })} -->\n\nCodex Review Summary`,
});
const attestation = (commit = head, state = "COMMENTED") => ({ id: 11, author_association: "OWNER", state, commit_id: commit,
  submitted_at: "2026-12-10T00:00:00Z", user: { id: 12637, login: "rwjblue", type: "User" }, body: "Publication manual verification complete." });
const ref = (ref: string, sha: string) => ({ ref, sha, repo: { full_name: repo, id: 1489335830 } });
const makePull = (number: number, parent: ReturnType<typeof ref>, oid: string, pin: string, created_at = created) => ({
  number, node_id: `PR_fixture_${number}`, state: "open", draft: false, merged: false, auto_merge: null,
  created_at, html_url: `https://github.com/${repo}/pull/${number}`, head: ref(`publication/patches-${pin}`, oid), base: parent,
  changed_files: 1, stack: null as { number: number; position: number; size: number } | null,
  labels: [] as { name: string }[], body: "Publication manual verification complete. This PR claims to be green.",
});
const pendingReply = (opts: AsyncMergeOptions) => ({ status: "pending", details: {
  uuid, merge_action: opts.merge_action, merge_method: opts.merge_method ?? "default", expected_head_sha: opts.sha,
} });

function fixture() {
  const root = makePull(24, ref("main", base), head, selected);
  const follower = makePull(21, root.head, upperHead, upperPin, "2026-12-12T12:00:00Z");
  const pulls = [root];
  const state: MergeState = { id: root.node_id, number: root.number, state: "OPEN", isDraft: false, merged: false,
    headRefName: root.head.ref, baseRefName: "main", headRefOid: head, headRef: { target: { oid: head } }, baseRef: { target: { oid: base } },
    mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", potentialMergeCommit: { oid: candidate }, mergeCommit: null,
    reviewDecision: null, isInMergeQueue: false, isMergeQueueEnabled: false, autoMergeRequest: null, agentMerge: { enrollment: null },
  };
  const replies = new Map<string, unknown>();
  const writes: { number: number; options: AsyncMergeOptions }[] = [];
  const verifyCalls: string[][] = [];
  const trace: string[] = [];
  const threads: { isResolved: boolean }[] = [];
  const rewrites: PushEvent[] = [];
  const checks = ["Check (ubuntu-latest)", "Check (macos-latest)", "Compare static sites (ubuntu-latest)",
    "Sim Acceptance Scope (ubuntu-latest)", "Sim Acceptance (ubuntu-latest)"].map(name => ({ name, head_sha: head,
    app: { id: 15368 }, status: "completed", conclusion: "success" }));
  let now = eligible;
  let result: (opts: AsyncMergeOptions) => unknown = pendingReply;
  let onRead: (endpoint: string) => void = () => {};
  let onVerify: () => void = () => {};
  let equivalent = [head];
  function file(oid: string, path: string, text: string) {
    replies.set(`${api}/contents/${path}?ref=${oid}`, { type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") });
  }
  function distribution(oid: string, pin: string, revision: number, notes = pin) {
    const history = "data/firmware-distributions";
    file(oid, "data/patches-web.toml", `bundle_revision = "${pin}"\nrevision = "${notes}"\nbundle_sha256 = "${"f".repeat(64)}"\n`);
    file(oid, "site/web/catalog.js", `export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/${pin}";\n`);
    const firmware = { fixture: revision };
    const body = { schemaVersion: 1, revision, firmware, firmwareSha256: hash(firmware), provenance: {} };
    file(oid, `${history}/${revision}.json`, JSON.stringify({ ...body, snapshotSha256: hash(body) }));
    replies.set(`${api}/git/trees/${encodeURIComponent(`${oid}:${history}`)}`, { truncated: false, tree:
      Array.from({ length: revision }, (_, i) => ({ path: `${i + 1}.json`, type: "blob", mode: "100644", sha: sha(40 + i) })),
    });
  }
  function compare(repoApi: string, from: string, to: string) {
    for (const perPage of [1, 100]) {
      const response = { status: "ahead", base_commit: { sha: from }, merge_base_commit: { sha: from }, behind_by: 0,
        ahead_by: 1, total_commits: 1, commits: [{ sha: to, commit: { message: "Pinned batch" } }] };
      replies.set(`${repoApi}/compare/${from}...${to}?per_page=${perPage}`, perPage === 1 ? response : [response]);
    }
  }
  replies.set(api, { id: 1489335830, full_name: repo, default_branch: "main", allow_squash_merge: true });
  replies.set(`${api}/branches/main`, { name: "main", commit: { sha: base }, protected: true,
    protection: { required_status_checks: { contexts: [checks[0].name], checks: [{ context: checks[0].name, app_id: 15368 }] } } });
  replies.set(`${patches}/branches/main`, { name: "main", commit: { sha: selected } });
  replies.set(`${api}/rules/branches/main?per_page=100`, [[]]);
  replies.set(`${api}/git/commits/${head}`, { sha: head, parents: [{ sha: base }], tree: { sha: tree } });
  replies.set(`${api}/git/commits/${landed}`, { sha: landed, parents: [{ sha: base }], tree: { sha: tree } });
  const comments = `${api}/issues/24/comments?per_page=100`, reviews = `${api}/pulls/24/reviews?per_page=100`;
  const async = `${api}/pulls/24/merge-async/${uuid}`;
  replies.set(comments, [[codex()]]);
  replies.set(reviews, [[attestation()]]);
  replies.set(`${api}/stacks?pull_request=24`, []);
  for (const commit of [head, candidate]) {
    const runs = commit === head ? checks : [];
    replies.set(`${api}/commits/${commit}/check-runs?filter=latest&per_page=100`, [{ total_count: runs.length, check_runs: runs }]);
    replies.set(`${api}/commits/${commit}/status?per_page=100`, [{ sha: commit, total_count: 0, statuses: [] }]);
  }
  distribution(base, before, 1);
  distribution(head, selected, 2);
  compare(api, base, head);
  compare(patches, before, selected);
  const native = () => {
    pulls.push(follower);
    root.stack = { number: 30, position: 1, size: 2 };
    follower.stack = { number: 30, position: 2, size: 2 };
    distribution(upperHead, upperPin, 3);
    compare(api, head, upperHead);
    compare(patches, selected, upperPin);
    replies.set(`${patches}/branches/main`, { name: "main", commit: { sha: upperPin } });
  };
  const read: NonNullable<PublicationMergeOptions["read"]> = (endpoint, paginate = false) => {
    onRead(endpoint);
    assert.equal(paginate, endpoint.endsWith("per_page=100"), endpoint);
    const pr = /\/pulls\/(\d+)(?:\/(files)\?per_page=100)?$/.exec(endpoint);
    if (pr) {
      const pull = pulls.find(pull => pull.number === +pr[1])!;
      return pr[2] ? [[{ filename: `data/firmware-distributions/${pull === root ? 2 : 3}.json` }]] : structuredClone(pull);
    }
    if (endpoint === `${api}/pulls?state=open&per_page=100`) return pulls.filter(p => p.state === "open").map(p => [structuredClone(p)]).reverse().concat([[]]);
    if (endpoint === `${api}/git/matching-refs/heads/publication/patches-` && !replies.has(endpoint)) {
      return pulls.map(({ head }) => ({ ref: `refs/heads/${head.ref}`, object: { sha: head.sha, type: "commit" } }));
    }
    if (endpoint === `${api}/stacks/30`) return { number: 30, open: true, base: { ref: "main" }, pull_requests:
      pulls.map(p => ({ number: p.number, draft: p.draft, state: p.state, merged_at: p.merged ? eligible : null, head: p.head })),
    };
    assert.ok(replies.has(endpoint), `unexpected fixture read ${endpoint}`);
    return structuredClone(replies.get(endpoint));
  };
  function run(options: PublicationMergeOptions = {}) {
    return mergePublication({ read, clock: () => new Date(now), log: line => trace.push(line), wait() {},
      query(query, variables) {
        assert.equal((variables as { id: string }).id, root.node_id);
        const connection = (nodes: unknown[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
        const fields = query.includes("timelineItems") ? { timelineItems: connection(rewrites) } :
          query.includes("reviewThreads") ? { reviewThreads: connection(threads) } : state;
        return { node: structuredClone({ id: root.node_id, ...fields }) };
      },
      verify(input) {
        assert.equal(input.base, base);
        assert.equal(input.candidate, candidate);
        assert.equal(input.predecessor, before);
        assert.equal(input.selected, selected);
        verifyCalls.push(input.heads);
        onVerify();
        return { tree, reviewedHeads: equivalent };
      },
      submit(number, options) {
        writes.push({ number, options });
        return result(options);
      }, ...options,
    });
  }
  const land = () => {
    state.state = "MERGED";
    state.merged = true;
    state.mergeCommit = { oid: landed };
    state.baseRef = { target: { oid: landed } };
    root.state = "closed";
    root.merged = true;
    follower.base = ref("main", landed);
    return { status: "merged", details: { sha: landed } };
  };
  return { root, follower, pulls, state, read, replies, writes, checks, threads, trace, rewrites, verifyCalls, comments, reviews, async,
    run, native, land, distribution, compare, time: (time: string) => { now = time; }, reply: (fn: typeof result) => { result = fn; },
    onRead: (fn: typeof onRead) => { onRead = fn; }, onVerify: (fn: typeof onVerify) => { onVerify = fn; },
    equivalent: (heads: string[]) => { equivalent = heads; },
  };
}

test("publication:merge distinguishes no-op, hold and the exact seven-day age boundary", () => {
  const f = fixture();
  f.pulls.pop();
  assert.equal(f.run().preparation, "continue");
  f.pulls.push(f.root);
  f.time("2026-12-15T03:44:59.999Z");
  const age = f.run();
  assert.match(age.message, /Not old enough; earliest 2026-12-15T03:45:00.000Z/);
  assert.equal(age.preparation, "continue");
  f.root.labels.push({ name: "publication-hold" });
  const hold = f.run();
  assert.equal(hold.outcome, "hold");
  assert.equal(hold.preparation, "continue");
  assert.equal(f.verifyCalls.length, 0);
  f.root.labels.length = 0;
  f.time(eligible);
  assert.equal(f.run({ dryRun: true }).outcome, "dry-run");
  assert.deepEqual(f.writes, []);
  assert.equal(publicationAgeGate(f.follower.created_at, new Date(eligible), false).outcome, "age");
  assert.equal(publicationAgeGate(f.follower.created_at, new Date("2026-12-19T12:00:00Z"), false).outcome, "eligible");
});

test("publication:merge submits only the verified root and reports the observed retarget above it", () => {
  const f = fixture();
  f.native();
  f.follower.labels.push({ name: "publication-hold" });
  f.reply(f.land);
  const events: string[] = [];
  const result = f.run({ writer: { requireRecovery: () => events.push("write"), confirmSettled: () => events.push("landed") } });
  assert.match(result.message, /Verified squash .* on main\. Successor #21 targets main/);
  assert.equal(result.preparation, "refresh-main");
  assert.deepEqual(events, ["write", "landed"]);
  assert.deepEqual(f.writes, [{ number: 24, options: { sha: head, merge_method: "squash", merge_action: "default" } }]);
});

test("publication:merge blocks competing chains, uncoupled live pins, and a stale actual merge", () => {
  const bad = fixture();
  bad.native();
  bad.follower.base = ref("main", base);
  bad.compare(api, base, upperHead);
  assert.match(bad.run().message, /Competing publication roots|exactly the next distribution/);
  const pins = fixture();
  pins.distribution(base, before, 1, selected);
  assert.match(pins.run().message, /uncoupled patch source and notes pins/);
  const stale = fixture();
  stale.onVerify(() => { throw new Error("Frozen publication does not reproduce the verified merge tree on current main"); });
  assert.match(stale.run().message, /Overdue.*does not reproduce/);
  assert.deepEqual([...bad.writes, ...pins.writes, ...stale.writes], []);
});

test("publication:merge trusts only a clean Codex receipt and submitted exact-head owner attestation", () => {
  for (const comments of [[], [codex(old)], [codex(head, { findings: true })], [codex(head, { unresolved: true })],
    [codex(head, { status: "pending" })], [codex(), codex(old)], [{ ...codex(), performed_via_github_app: { id: 123 } }],
    [{ ...codex(), user: { ...codex().user, id: 12637 } }], [{ ...codex(), body: "👍" }]]) {
    const f = fixture();
    f.replies.set(f.comments, [comments]);
    assert.match(f.run().message, /Overdue.*clean Codex/);
    assert.deepEqual(f.writes, []);
  }
  for (const reviews of [[], [attestation(old)], [attestation(head, "DISMISSED")], [attestation(head, "PENDING")],
    [{ ...attestation(), user: { ...attestation().user, id: 12 } }], [{ ...attestation(), body: "LGTM" }]]) {
    const f = fixture();
    f.replies.set(f.reviews, [reviews]);
    assert.match(f.run().message, /manual and private checks/);
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  f.threads.push({ isResolved: false });
  assert.match(f.run().message, /Resolve all GitHub review threads/);
  f.threads[0].isResolved = true;
  f.replies.set(f.reviews, [[attestation(), { ...attestation(head, "CHANGES_REQUESTED"), id: 12 }]]);
  assert.match(f.run().message, /changes requested/);
});

test("publication:merge permits proven mechanical equivalence, but not missing rewrite history or stale CI", () => {
  const f = fixture();
  f.rewrites.push({ __typename: "HeadRefForcePushedEvent", createdAt: eligible, beforeCommit: { oid: old }, afterCommit: { oid: head } });
  f.equivalent([head, old]);
  f.replies.set(f.comments, [[codex(old)]]);
  f.replies.set(f.reviews, [[attestation(old)]]);
  assert.equal(f.run({ dryRun: true }).outcome, "dry-run");
  assert.deepEqual(f.verifyCalls, [[head, old]]);
  f.checks[0].head_sha = old;
  assert.match(f.run().message, /Stale or incomplete CI/);
  f.rewrites[0].beforeCommit = undefined;
  assert.match(f.run().message, /Cannot prove continuous age/);
  assert.deepEqual(f.writes, []);
});

test("publication:merge blocks pending, missing, wrong-app and merge-candidate CI", () => {
  const pending = fixture();
  pending.checks[0].status = "in_progress";
  const ci = pending.run();
  assert.match(ci.message, /CI Check \(ubuntu-latest\)/);
  assert.equal(ci.preparation, "continue");
  const missing = fixture();
  missing.replies.set(`${api}/rules/branches/main?per_page=100`, [[{ type: "required_status_checks", parameters: {
    required_status_checks: [{ context: "Fresh required check", integration_id: 15368 }],
  } }]]);
  assert.match(missing.run().message, /Required CI is not green: Fresh required check/);
  const spoof = fixture();
  spoof.checks[0].app.id = 23;
  assert.match(spoof.run().message, /Required CI is not green: Check \(ubuntu-latest\)/);
  const testMerge = fixture();
  testMerge.replies.set(`${api}/commits/${candidate}/check-runs?filter=latest&per_page=100`, [{ total_count: 1, check_runs: [
    { ...testMerge.checks[0], head_sha: candidate, conclusion: "failure" },
  ] }]);
  assert.match(testMerge.run().message, /CI Check \(ubuntu-latest\).*failure/);
  assert.deepEqual([...pending.writes, ...missing.writes, ...spoof.writes, ...testMerge.writes], []);
});

test("publication:merge rereads holds, candidate, reviews and topology before submission", () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => f.root.labels.push({ name: "publication-hold" }),
    (f: ReturnType<typeof fixture>) => { f.state.potentialMergeCommit = { oid: sha(77) }; },
    (f: ReturnType<typeof fixture>) => f.native(),
    (f: ReturnType<typeof fixture>) => f.replies.set(`${api}/branches/main`, { name: "main", commit: { sha: sha(78) }, protected: false }),
  ]) {
    const f = fixture();
    f.onVerify(() => mutate(f));
    assert.equal(f.run().outcome, "blocked");
    assert.deepEqual(f.writes, []);
  }
  const f = fixture();
  let reads = 0;
  f.onRead(endpoint => { if (endpoint === f.reviews && ++reads === 2) f.replies.set(f.reviews, [[]]); });
  assert.match(f.run().message, /manual and private checks/);
  assert.deepEqual(f.writes, []);
});

test("publication:merge honors a squash queue without asking GitHub to bypass rules", () => {
  const f = fixture();
  f.state.isMergeQueueEnabled = true;
  f.replies.set(`${api}/rules/branches/main?per_page=100`, [[{ type: "merge_queue", parameters: { merge_method: "SQUASH" } }]]);
  f.reply(() => ({ status: "enqueued", details: {} }));
  assert.equal(f.run().outcome, "pending");
  assert.deepEqual(f.writes, [{ number: 24, options: { sha: head, merge_action: "default" } }]);
  f.state.isInMergeQueue = true;
  assert.match(f.run().message, /Already in the GitHub merge queue/);
  assert.equal(f.writes.length, 1);
});

test("publication:merge keeps pending distinct from landing and never resubmits failures or ambiguity", () => {
  const f = fixture();
  f.replies.set(f.async, pendingReply({ sha: head, merge_action: "default", merge_method: "squash" }));
  const pending = f.run();
  assert.equal(pending.outcome, "pending");
  assert.equal(pending.preparation, "defer");
  assert.equal(pending.operation, uuid);
  assert.equal(f.writes.length, 1);
  const fail = fixture();
  fail.replies.set(fail.async, { status: "failed", details: { message: "required check changed" } });
  assert.match(fail.run().message, /did not land.*required check changed/);
  assert.equal(fail.writes.length, 1);
  const race = fixture();
  race.reply(() => { throw new Error("HTTP 409: existing async operation"); });
  assert.equal(race.run().outcome, "unknown");
  assert.equal(race.writes.length, 1);
  const lost = fixture();
  lost.reply(() => { lost.land(); throw new Error("connection dropped after acceptance"); });
  assert.equal(lost.run().outcome, "landed");
  assert.equal(lost.writes.length, 1);
  const mismatch = fixture();
  mismatch.reply(mismatch.land);
  mismatch.replies.set(`${api}/git/commits/${landed}`, { sha: landed, parents: [{ sha: base }], tree: { sha: sha(44) } });
  assert.match(mismatch.run().message, /not the verified squash tree/);
  assert.equal(mismatch.writes.length, 1);
});

test("publication:merge defers preparation on unknown merge state even for a held or young root", () => {
  const f = fixture();
  f.root.labels.push({ name: "publication-hold" });
  f.state.isInMergeQueue = true;
  let retained = false;
  const writer = { requireRecovery: () => { retained = true; }, confirmSettled: () => assert.fail("not settled") };
  assert.equal(f.run({ dryRun: true, writer }).preparation, "defer");
  assert.equal(retained, false);
  assert.equal(f.run({ writer }).outcome, "pending");
  assert.equal(retained, true);
  f.state.isInMergeQueue = false;
  f.time("2026-12-15T03:44:59.999Z");
  f.root.labels.length = 0;
  const unknown = f.run({ query: () => { throw new Error("merge state unreadable"); } });
  assert.equal(unknown.preparation, "defer");
  assert.match(unknown.message, /merge state unreadable/);
  assert.deepEqual(f.writes, []);
});

test("publication:merge distinguishes known review blockers from unverified policy and post-write ambiguity", () => {
  const review = fixture();
  review.replies.set(review.reviews, [[]]);
  const blocked = review.run();
  assert.match(blocked.message, /Overdue.*manual and private checks/);
  assert.equal(blocked.preparation, "continue");
  review.state.isMergeQueueEnabled = true;
  assert.equal(review.run().preparation, "defer");
  const race = fixture();
  race.reply(() => { throw new Error("lost submission response"); });
  const events: string[] = [];
  assert.equal(race.run({ writer: { requireRecovery: () => events.push("write"), confirmSettled: () => events.push("settled") } }).preparation, "defer");
  assert.deepEqual(events, ["write"]);
});
