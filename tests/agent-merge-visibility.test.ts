import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { readDocument, root } from "./docs.ts";
import { probeAgentMergeVisibility } from "../tools/agent-merge-visibility.mjs";
import { mergeStateQuery } from "../tools/publication-github-metadata.mjs";

const workflow = readDocument(join(root, ".github/workflows/agent-merge-visibility.yml"));
const changelog = readDocument(join(root, ".github/workflows/changelog.yml"));

test("Agent Merge diagnostic confines the study-only App token to one manual query step", () => {
  const [job, steps] = workflow.trimEnd().split("\n    steps:\n");
  assert.match(job, /^name: [^\n]+\n\non:\n  workflow_dispatch:\n\npermissions:\n  contents: read\n\njobs:\n  diagnose:\n    if: github\.repository == 'rwjblue\/ft-891-firmware-study' && github\.ref == 'refs\/heads\/main' && github\.event_name == 'workflow_dispatch'\n    runs-on: ubuntu-latest\n    environment: ft891-automation\n    timeout-minutes: 5$/);
  const blocks = steps.split(/^      - /m);
  assert.equal(blocks.length, 4);
  const [before, checkout, mint, query] = blocks;
  assert.equal(before, "");
  assert.match(checkout, /^uses: actions\/checkout@[a-f0-9]{40} [^\n]+\n        with:\n          ref: \$\{\{ github\.workflow_sha \}\}\n          persist-credentials: false\n          sparse-checkout-cone-mode: false\n          sparse-checkout: \|\n            \/tools\/agent-merge-visibility\.mjs\n            \/tools\/publication-github-metadata\.mjs\n$/);
  const appAction = changelog.match(/^        uses: actions\/create-github-app-token@[a-f0-9]{40} [^\n]+$/m)?.[0];
  assert.ok(appAction);
  // The exact mint inputs retain the action's default automatic revocation.
  assert.equal(mint, `name: Mint a study-only App token
        id: app-token
${appAction}
        with:
          client-id: \${{ vars.FT891_APP_CLIENT_ID }}
          private-key: \${{ secrets.FT891_APP_PRIVATE_KEY }}
          repositories: ft-891-firmware-study
          permission-contents: write
          permission-pull-requests: write
`);
  assert.equal(query, `name: Report Agent Merge visibility on pilot PR 645
        shell: bash
        env:
          FT891_AGENT_MERGE_APP_TOKEN: \${{ steps.app-token.outputs.token }}
        run: node tools/agent-merge-visibility.mjs | tee -a "$GITHUB_STEP_SUMMARY"`);
});

const id = "PR_kwDOWMV2Fs8AAAABYAjFXA";
const head = "440d278b77be6b9515c3cae9bff0e829b1db36cf";
const pilot = { id, number: 645, state: "MERGED", isDraft: false, merged: true,
  headRefName: "rwjblue/refresh-changelogs", baseRefName: "main", headRefOid: head, headRef: null, baseRef: null,
  mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", potentialMergeCommit: null,
  mergeCommit: { oid: "4cdc966651f3698018696134898d870031352014" }, reviewDecision: null,
  isInMergeQueue: false, isMergeQueueEnabled: false, autoMergeRequest: null, agentMerge: { enrollment: { enabled: true } } };
const payload = (patch = {}, errors?: unknown[]) => Response.json({ data: { node: { ...pilot, ...patch } }, errors });
const token = "synthetic-app-token";

async function probe(response: Response | Error) {
  const calls: Parameters<typeof fetch>[] = [];
  const result = await probeAgentMergeVisibility(token, async (...args: Parameters<typeof fetch>) => {
    calls.push(args);
    if (response instanceof Error) throw response;
    return response;
  });
  assert.equal(calls.length, 1);
  const [[url, init]] = calls;
  assert.equal(url, "https://api.github.com/graphql");
  assert.equal(init?.method, "POST");
  assert.equal(init?.redirect, "manual");
  assert.ok(init?.signal instanceof AbortSignal);
  assert.deepEqual(init.headers, { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2026-03-10", "Content-Type": "application/json" });
  assert.match(mergeStateQuery, /^query\(/);
  assert.deepEqual(JSON.parse(String(init.body)), { query: mergeStateQuery, variables: { id } });
  return result;
}

test("Agent Merge diagnostic distinguishes null fields, enabled and disabled from incomplete reads", async () => {
  for (const [patch, label] of [
    [{ agentMerge: null }, "agent-merge-null"],
    [{ agentMerge: { enrollment: null } }, "enrollment-null"],
    [{ agentMerge: { enrollment: { enabled: false } } }, "enrollment-disabled"],
    [{}, "enrollment-enabled"],
    [{ agentMerge: undefined }, "incomplete (merge-state: agentMerge missing)"],
    [{ agentMerge: {} }, "incomplete (merge-state: agentMerge.enrollment missing)"],
    [{ agentMerge: { enrollment: {} } }, "incomplete (merge-state: agentMerge.enrollment.enabled missing)"],
    [{ agentMerge: { enrollment: { enabled: "false" } } }, "incomplete (merge-state: agentMerge.enrollment.enabled type)"],
    [{ id: "PR_other" }, "incomplete (node-mismatch)"],
    [{ headRefOid: "wrong" }, "incomplete (merge-state: headRefOid value)"],
    [{ mergeCommit: { oid: head } }, "incomplete (merge-state: mergeCommit.oid value)"],
  ] as const) assert.equal(await probe(payload(patch)), label);
});

test("Agent Merge diagnostic rejects partial, hidden and failed responses without printing server data", async () => {
  const hostile = `::error::${token}\nprivate text`;
  for (const [response, label] of [
    [Response.json({ errors: [{ message: hostile, extensions: { code: "undefinedField", fieldName: "agentMerge" } }] }),
      "incomplete (graphql-error: undefinedField, agentMerge)"],
    [payload({}, [{ message: hostile, type: hostile, path: ["node", hostile] }]), "incomplete (graphql-error: unknown, unknown)"],
    [payload({}, [{ message: hostile, type: "FORBIDDEN", path: ["node", "agentMerge"] }]),
      "denied-or-hidden (graphql-error: FORBIDDEN, agentMerge)"],
    [new Response(hostile), "incomplete (invalid-response)"],
    [new Response(hostile, { status: 403 }), "denied-or-hidden"],
    [new Response(hostile, { status: 403, headers: { "Retry-After": "5" } }), "request-failed"],
    [new Response(null, { status: 302, headers: { location: "https://untrusted.invalid" } }), "request-failed"],
    [new Error(hostile), "request-failed"],
  ] as const) assert.equal(await probe(response), label);
});

test("Agent Merge diagnostic has no built-in token fallback or entry point outside canonical manual dispatch", () => {
  const canonical = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: "rwjblue/ft-891-firmware-study",
    GITHUB_REF: "refs/heads/main", FT891_AGENT_MERGE_APP_TOKEN: token, GH_TOKEN: "fake-built-in-token", GITHUB_TOKEN: "fake-built-in-token" };
  for (const patch of [{ FT891_AGENT_MERGE_APP_TOKEN: "" }, { GITHUB_REF: "refs/heads/other" },
    { GITHUB_REPOSITORY: "fork/ft-891-firmware-study" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_ACTIONS: "false" }]) {
    // No real fetch is available in these child processes, even if the guards regress.
    const result = spawnSync(process.execPath, ["--import", "data:text/javascript,delete%20globalThis.fetch",
      join(root, "tools/agent-merge-visibility.mjs")], {
      env: { ...canonical, ...patch }, encoding: "utf8", timeout: 2000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Agent Merge visibility requires the canonical main manual workflow and its App token.\n");
  }
});
