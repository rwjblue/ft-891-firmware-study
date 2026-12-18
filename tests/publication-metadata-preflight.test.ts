import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { root } from "./docs.ts";
import { formatPublicationMetadata, probePublicationMetadata } from "../tools/publication-metadata-preflight.mjs";
import { mergeStateQuery, pullConnectionQuery, stackAutoMergeQuery } from "../tools/publication-github-metadata.mjs";

const repo = "/repos/rwjblue/ft-891-firmware-study";
const head = "440d278b77be6b9515c3cae9bff0e829b1db36cf";
const landingSha = "4cdc966651f3698018696134898d870031352014";
const ref = "rwjblue/refresh-changelogs";
const run = 50285746246, workflow = 446408129, attempt = 2, suite = 42, check = 57;
const nodeId = "PR_pilot";
const repoId = { id: 1489335830 };
const state = { status: "completed", conclusion: "failure" }; // The report does not judge CI outcomes.
const linux = { name: "Check (ubuntu-latest)", ...state };
const pr = "/pulls/645";
const reviews = `${pr}/reviews?per_page=100`;
const comments = "/issues/645/comments?per_page=100";
const membership = "/stacks?pull_request=645";
const workflows = `/actions/workflows/${workflow}/runs?event=pull_request&head_sha=${head}&per_page=100`;
const jobs = `/actions/runs/${run}/attempts/${attempt}/jobs?per_page=100`;
const checkRuns = `/commits/${head}/check-runs?filter=latest&per_page=100`;
const page = <T>(key: string, entry: T) => ({ total_count: 1, [key]: [entry] });
const connection = <T>(...nodes: T[]) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });

// The 2026-03-10 REST response omits merge_commit_sha entirely.
const pilotPull = { number: 645, node_id: nodeId, user: { id: 370475290, type: "Bot" }, merged: true, draft: false, state: "closed",
  created_at: "2026-12-18T12:00:00Z", head: { sha: head, ref, repo: repoId }, base: { sha: head, ref: "main", repo: repoId } };

function responses() {
  const rest = new Map<string, unknown>([
    [pr, pilotPull],
    [`/git/commits/${head}`, { sha: head, tree: { sha: head }, parents: [{ sha: head }],
      verification: { verified: true, reason: "valid", signature: "signature", payload: "payload" } }],
    ["/pulls?state=all&head=rwjblue%3Arwjblue%2Frefresh-changelogs&per_page=100", [{ number: 645 }, { number: 611 }]],
    [workflows, page("workflow_runs", { id: run, run_attempt: attempt, workflow_id: workflow, path: ".github/workflows/check.yml", event: "pull_request",
      ...state, head_sha: head, head_branch: ref, repository: repoId, head_repository: repoId, pull_requests: [], check_suite_id: suite,
      created_at: "2026-12-18T12:00:00Z" })],
    [jobs, page("jobs", { ...linux, head_sha: head, run_id: run, run_attempt: attempt,
      check_run_url: `https://api.github.com${repo}/check-runs/${check}`, steps: [] })],
    [`/check-suites/${suite}`, { id: suite, ...state, head_sha: head, head_branch: ref, app: { id: 15368 }, pull_requests: [] }],
    [checkRuns, page("check_runs", { id: check, ...linux, head_sha: head, app: { id: 15368 }, check_suite: { id: suite } })],
    [`/commits/${head}/status?per_page=100`, { sha: head, total_count: 0, statuses: [] }],
    ["/branches/main", { name: "main", commit: { sha: head }, protected: true }],
    ["/rules/branches/main?per_page=100", [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "Check" }] } }]],
    [reviews, []], [comments, []], [membership, []],
  ]);
  const mergeState = { id: nodeId, number: 645, state: "MERGED", isDraft: false, merged: true, headRefName: ref, baseRefName: "main",
    headRefOid: head, headRef: null, baseRef: { target: { oid: head } }, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN",
    potentialMergeCommit: null, mergeCommit: { oid: landingSha }, reviewDecision: null, isInMergeQueue: false, isMergeQueueEnabled: false,
    autoMergeRequest: null, agentMerge: { enrollment: null } };
  const graph = new Map<string, unknown>([
    [mergeStateQuery, mergeState],
    [stackAutoMergeQuery, { id: nodeId, autoMergeRequest: null }],
    [pullConnectionQuery("reviewThreads"), { id: nodeId, reviewThreads: connection() }],
    [pullConnectionQuery("timelineItems"), { id: nodeId, timelineItems: connection({ __typename: "HeadRefDeletedEvent" }) }],
  ]);
  const calls: string[] = [];
  const request: typeof fetch = async (url, init) => {
    const target = new URL(String(url));
    const path = target.pathname + target.search;
    calls.push(path);
    assert.equal(target.origin, "https://api.github.com");
    assert.equal(init?.redirect, "manual");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer fake-read-token");
    assert.equal(headers.get("x-github-api-version"), "2026-03-10");
    if (path === "/graphql") {
      assert.equal(init?.method, "POST");
      const { query, variables } = JSON.parse(String(init?.body));
      assert.match(query, /^query\(/);
      assert.deepEqual(variables, query.includes("pageInfo") ? { id: nodeId, cursor: null } : { id: nodeId });
      assert.ok(graph.has(query), "only the fixed GraphQL queries are allowed");
      const node = graph.get(query);
      return node instanceof Response ? node : Response.json({ data: { node } });
    }
    assert.equal(init?.method, "GET");
    assert.equal(init?.body, undefined);
    assert.ok(path.startsWith(`${repo}/`));
    assert.ok(rest.has(path.slice(repo.length)), "only the fixed fixture routes are allowed");
    const body = rest.get(path.slice(repo.length));
    return body instanceof Response ? body : Response.json(body);
  };
  return { rest, graph, mergeState, calls, request };
}

test("publication metadata preflight reads the pilot's fixed metadata without applying publication gates", async () => {
  const { calls, request, rest, graph } = responses();
  const rows = await probePublicationMetadata("fake-read-token", request);
  const statuses = Object.fromEntries(rows.map(({ name, status }) => [name, status]));
  assert.equal(calls.length, rest.size + graph.size);
  assert.equal(calls.filter(path => path === "/graphql").length, graph.size);
  for (const name of ["Pilot PR identity", "Signed head commit metadata", "PRs on the reused pilot ref (not a uniqueness check)",
    "Check pull_request workflow run", "Jobs from the exact run attempt", "GitHub Actions check suite", "Check runs on the exact head",
    "Linux job to head check-run and suite linkage", "Main branch", "Rules applying to main", "GraphQL merge state", "GraphQL timelineItems"]) {
    assert.equal(statuses[name], "readable", name);
  }
  for (const name of ["Combined statuses on the exact head", "Classic required-status metadata", "Submitted review metadata",
    "Issue comments / Codex receipt visibility", "Native stack membership lookup", "GraphQL agent merge enrollment",
    "GraphQL stack-aware auto-merge request", "GraphQL reviewThreads"]) {
    assert.equal(statuses[name], "absent", name);
  }
  assert.equal(rows.filter(({ status }) => status === "not-exercised").length, 2);
  const report = formatPublicationMetadata(rows);
  assert.match(report, /not eligible for firmware publication/);
  assert.ok(report.includes("| GraphQL merge state | readable |"));
});

test("publication metadata preflight skips GraphQL when REST pilot identity is malformed", async () => {
  const { calls, request, rest } = responses();
  rest.set(pr, { ...pilotPull, head: { ...pilotPull.head, repo: { id: repoId.id + 1 } } });
  const rows = await probePublicationMetadata("fake-read-token", request);
  assert.equal(rows.find(({ name }) => name === "Pilot PR identity")?.status, "incomplete");
  assert.ok(!calls.includes("/graphql"));
  const graphRows = rows.filter(({ name }) => name.startsWith("GraphQL "));
  assert.equal(graphRows.length, 5);
  assert.ok(graphRows.every(({ status }) => status === "not-exercised"));
});

test("publication metadata preflight distinguishes invalid GraphQL merge responses and a mismatched node", async () => {
  for (const [body, reason] of [
    [new Response("not JSON"), "invalid-response"],
    [Response.json({ errors: {} }), "invalid-envelope"],
    [Response.json({ data: null }), "invalid-envelope"],
    [Response.json({ data: { node: null } }), "node-mismatch"],
    [Response.json({ data: { node: { id: "PR_wrong" } } }), "node-mismatch"],
  ] as const) {
    const { request, graph } = responses();
    graph.set(mergeStateQuery, body);
    const rows = await probePublicationMetadata("fake-read-token", request);
    assert.deepEqual(rows.find(({ name }) => name === "GraphQL merge state"), { name: "GraphQL merge state", status: "incomplete", reason });
    assert.equal(rows.find(({ name }) => name === "GraphQL agent merge enrollment")?.status, "not-exercised");
    assert.equal(rows.find(({ name }) => name === "GraphQL timelineItems")?.status, "readable");
  }
});

test("publication metadata preflight reports only the first failed merge-state predicate", async () => {
  for (const [patch, reason] of [
    [{ isDraft: undefined, mergeCommit: null }, "isDraft missing"],
    [{ mergeCommit: null }, "mergeCommit null"],
    [{ baseRef: { target: { oid: [] } } }, "baseRef.target.oid type"],
    [{ mergeCommit: { oid: head } }, "mergeCommit.oid value"],
    [{ agentMerge: { enrollment: {} } }, "agentMerge.enrollment.enabled missing"],
  ] as const) {
    const { request, graph, mergeState } = responses();
    graph.set(mergeStateQuery, { ...mergeState, ...patch });
    const rows = await probePublicationMetadata("fake-read-token", request);
    assert.equal(rows.find(({ name }) => name === "Pilot PR identity")?.status, "readable");
    assert.deepEqual(rows.find(({ name }) => name === "GraphQL merge state"),
      { name: "GraphQL merge state", status: "incomplete", reason: `merge-state: ${reason}` });
    assert.equal(rows.find(({ name }) => name === "GraphQL agent merge enrollment")?.status, "not-exercised");
  }
});

test("publication metadata preflight allowlists GraphQL merge error classes and fields", async () => {
  const hostile = "::error::private payload | fake-read-token\nunsafe summary";
  for (const [errors, result] of [
    [[{ message: hostile, type: hostile },
      { message: hostile, type: "FORBIDDEN", path: ["node", "agentMerge", "enrollment", "enabled"], extensions: { fieldName: hostile } }],
      "denied-or-hidden (graphql-error: FORBIDDEN, agentMerge.enrollment.enabled)"],
    [[{ message: hostile, extensions: { code: "undefinedField", fieldName: "isMergeQueueEnabled" } }],
      "incomplete (graphql-error: undefinedField, isMergeQueueEnabled)"],
    [[{ message: hostile, type: hostile, path: ["node", hostile, "enabled"], extensions: { fieldName: hostile } }],
      "incomplete (graphql-error: unknown, unknown)"],
    [[{ message: "Resource not accessible by integration" }], "denied-or-hidden (graphql-error: unknown, unknown)"],
  ] as const) {
    const { request, graph, mergeState } = responses();
    graph.set(mergeStateQuery, Response.json({ data: { node: mergeState }, errors }));
    const report = formatPublicationMetadata(await probePublicationMetadata("fake-read-token", request));
    assert.ok(report.includes(`| GraphQL merge state | ${result} |`));
    assert.ok(report.includes("| GraphQL agent merge enrollment | not-exercised |"));
    assert.doesNotMatch(report, /::error::|private payload|fake-read-token|unsafe summary|Resource not accessible/);
  }
});

test("publication metadata preflight separates access failures, incomplete metadata and unexercised dependencies", async () => {
  const { calls, request, rest, graph } = responses();
  const remoteText = "::error::private payload with fake-read-token";
  rest.set(workflows, new Response(remoteText, { status: 403 }));
  rest.set(membership, new Response(remoteText, { status: 404 }));
  rest.set(reviews, new Response(remoteText));
  rest.set(comments, Response.json([], { headers: { link: `<https://untrusted.invalid>; rel="next"` } }));
  rest.set("/branches/main", new Response(null, { status: 302, headers: { location: "https://untrusted.invalid" } }));
  graph.set(mergeStateQuery, Response.json({ data: { node: { id: nodeId } }, errors: [{ type: "FORBIDDEN", message: remoteText }] }));
  graph.set(stackAutoMergeQuery, { id: nodeId }); // Omission is not an explicit null.
  const report = formatPublicationMetadata(await probePublicationMetadata("fake-read-token", request));
  for (const [name, status] of [["Check pull_request workflow run", "denied-or-hidden"], ["Native stack membership lookup", "denied-or-hidden"],
    ["GraphQL merge state", "denied-or-hidden (graphql-error: FORBIDDEN, unknown)"], ["GraphQL stack-aware auto-merge request", "incomplete"],
    ["Submitted review metadata", "incomplete"], ["Issue comments / Codex receipt visibility", "incomplete"],
    ["Main branch", "request-failed"], ["Jobs from the exact run attempt", "not-exercised"], ["GraphQL reviewThreads", "absent"]]) {
    assert.ok(report.includes(`| ${name} | ${status} |`), report);
  }
  assert.ok(!calls.includes(`${repo}${jobs}`));
  assert.doesNotMatch(report, /::error::|private payload|fake-read-token|untrusted\.invalid/);
});

test("publication metadata preflight reports receipt visibility, not validity, and rejects mismatched linkage", async () => {
  const { request, rest } = responses();
  rest.set(comments, [{ user: { id: 199175422, login: "chatgpt-codex-connector[bot]", type: "Bot" },
    performed_via_github_app: { id: 1144995 }, body: "<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 not-json -->" }]);
  rest.set(checkRuns, page("check_runs", { id: check + 1, ...linux, head_sha: head, app: { id: 15368 }, check_suite: { id: suite } }));
  const report = formatPublicationMetadata(await probePublicationMetadata("fake-read-token", request));
  assert.ok(report.includes("| Issue comments / Codex receipt visibility | readable |"));
  assert.ok(report.includes("| Linux job to head check-run and suite linkage | incomplete |"));
  assert.doesNotMatch(report, /not-json/);
});

test("publication metadata preflight CLI does not run outside canonical manual dispatch", () => {
  const result = spawnSync(process.execPath, [join(root, "tools/publication-metadata-preflight.mjs")], {
    env: { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule", GITHUB_REPOSITORY: "rwjblue/ft-891-firmware-study",
      GITHUB_REF: "refs/heads/main", GH_TOKEN: "fake-read-token" }, encoding: "utf8", timeout: 2000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires the canonical main manual workflow/);
  assert.equal(result.stdout, "");
});
