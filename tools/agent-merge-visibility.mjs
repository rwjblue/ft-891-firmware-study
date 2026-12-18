import { pathToFileURL } from "node:url";
import { expectGraphNode, expectPilotMergeState, mergeStateQuery, ProbeFailure, publicationPilot } from "./publication-github-metadata.mjs";

/** Run one fixed GraphQL query and return only a bounded diagnostic label. */
export async function probeAgentMergeVisibility(token, request = fetch) {
  const id = publicationPilot.nodeId;
  let response;
  try {
    response = await request("https://api.github.com/graphql", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
        "Content-Type": "application/json" },
      body: JSON.stringify({ query: mergeStateQuery, variables: { id } }),
    });
  } catch { return "request-failed"; }
  if (!response.ok) {
    const rateLimited = response.status === 429 || (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
    return !rateLimited && [401, 403, 404].includes(response.status) ? "denied-or-hidden" : "request-failed";
  }
  let payload;
  try { payload = await response.json(); } catch { return "incomplete (invalid-response)"; }
  try {
    const node = expectGraphNode(payload, id, true);
    expectPilotMergeState(node);
    if (node.agentMerge === null) return "agent-merge-null";
    if (node.agentMerge.enrollment === null) return "enrollment-null";
    return node.agentMerge.enrollment.enabled ? "enrollment-enabled" : "enrollment-disabled";
  } catch (error) {
    return error instanceof ProbeFailure ? `${error.message} (${error.reason})` : "incomplete";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_REF, FT891_AGENT_MERGE_APP_TOKEN } = process.env;
  if (process.argv.length !== 2 || GITHUB_ACTIONS !== "true" || GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      GITHUB_REPOSITORY !== "rwjblue/ft-891-firmware-study" || GITHUB_REF !== "refs/heads/main" || !FT891_AGENT_MERGE_APP_TOKEN) {
    console.error("Agent Merge visibility requires the canonical main manual workflow and its App token.");
    process.exitCode = 1;
  } else {
    try {
      const result = await probeAgentMergeVisibility(FT891_AGENT_MERGE_APP_TOKEN);
      console.log(`## GitHub App Agent Merge visibility — pilot #645\n\nResult: ${result}`);
    } catch {
      console.error("Agent Merge visibility could not produce the report.");
      process.exitCode = 1;
    }
  }
}
