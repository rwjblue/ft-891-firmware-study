// Shared with the hosted read-only probe; this module has no API client.
export const actionsAppId = 15368;
export const checkWorkflowId = 446408129;
export const checkWorkflowPath = ".github/workflows/check.yml";
export const linuxCheck = "Check (ubuntu-latest)";
export const codexUserId = 199175422;
export const codexAppId = 1144995;
export const codexSummaryMarker = "<!-- codex-pull-request-review-summary -->";
export const codexReceiptPrefix = "<!-- codex-review-state:";

export const mergeStateQuery = `query($id: ID!) { node(id: $id) { ... on PullRequest {
    id number state isDraft merged headRefName baseRefName headRefOid headRef { target { oid } } baseRef { target { oid } }
    mergeable mergeStateStatus potentialMergeCommit { oid } mergeCommit { oid } reviewDecision
    isInMergeQueue isMergeQueueEnabled autoMergeRequest { enabledAt } agentMerge { enrollment { enabled } }
  } } }`;

export const stackAutoMergeQuery = `query($id: ID!) { node(id: $id) { ... on PullRequest {
    id autoMergeRequest(includeStack: true) { enabledAt }
  } } }`;

/** @param {"timelineItems" | "reviewThreads"} name */
export function pullConnectionQuery(name) {
  const [args, fields] = name === "timelineItems"
    ? [", itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT, HEAD_REF_DELETED_EVENT, HEAD_REF_RESTORED_EVENT, CLOSED_EVENT, REOPENED_EVENT]",
        "__typename ... on HeadRefForcePushedEvent { createdAt beforeCommit { oid } afterCommit { oid } }"]
    : ["", "isResolved"];
  return `query($id: ID!, $cursor: String) { node(id: $id) { ... on PullRequest { id
        ${name}(first: 100, after: $cursor${args}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }
      } } }`;
}
