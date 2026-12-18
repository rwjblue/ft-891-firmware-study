// Shared with the hosted read-only probes; this module has no API client.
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

// Historical fixture for manual visibility probes only, not a publication candidate.
export const publicationPilot = { number: 645, nodeId: "PR_kwDOWMV2Fs8AAAABYAjFXA",
  head: "440d278b77be6b9515c3cae9bff0e829b1db36cf", ref: "rwjblue/refresh-changelogs",
  landingSha: "4cdc966651f3698018696134898d870031352014", run: 50285746246, bot: 370475290 };

export class ProbeFailure extends Error {
  constructor(status, reason = undefined) {
    super(status);
    this.reason = reason;
  }
}

export function expect(condition, reason = undefined) {
  if (!condition) throw new ProbeFailure("incomplete", reason);
}

const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const text = value => typeof value === "string" && value.length > 0;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const deniedGraphErrors = ["FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "INSUFFICIENT_SCOPES"];
const mergeStateErrorClasses = [...deniedGraphErrors, "undefinedField"];
const mergeStateErrorPaths = ["id", "number", "state", "merged", "isDraft", "headRefName", "headRefOid", "baseRefName",
  "headRef", "headRef.target", "headRef.target.oid", "baseRef", "baseRef.target", "baseRef.target.oid",
  "potentialMergeCommit", "potentialMergeCommit.oid", "mergeCommit", "mergeCommit.oid", "mergeable", "mergeStateStatus",
  "reviewDecision", "isInMergeQueue", "isMergeQueueEnabled", "autoMergeRequest", "autoMergeRequest.enabledAt",
  "agentMerge", "agentMerge.enrollment", "agentMerge.enrollment.enabled"].map(field => field.split("."));
const graphErrorClass = error => error?.type ?? error?.extensions?.code;

function mergeStateErrorReason(error) {
  const kind = mergeStateErrorClasses.find(kind => kind === graphErrorClass(error)) ?? "unknown";
  const path = error?.path;
  const field = Array.isArray(path) && path[0] === "node" && mergeStateErrorPaths.find(parts =>
    path.length === parts.length + 1 && parts.every((part, i) => part === path[i + 1]));
  const fieldName = field ? field.join(".") : mergeStateErrorPaths.find(parts =>
    parts.at(-1) === error?.extensions?.fieldName)?.at(-1) ?? "unknown";
  return `graphql-error: ${kind}, ${fieldName}`;
}

export function expectGraphNode(response, nodeId, diagnoseMergeState) {
  const invalidEnvelope = diagnoseMergeState ? "invalid-envelope" : undefined;
  expect(object(response) && (response.errors === undefined || Array.isArray(response.errors)), invalidEnvelope);
  if (response.errors?.length) {
    const denied = response.errors.find(error => deniedGraphErrors.includes(graphErrorClass(error)) ||
      error?.message === "Resource not accessible by integration");
    throw new ProbeFailure(denied ? "denied-or-hidden" : "incomplete",
      diagnoseMergeState ? mergeStateErrorReason(denied ?? response.errors[0]) : undefined);
  }
  if (diagnoseMergeState) expect(object(response.data), invalidEnvelope);
  expect(response.data?.node?.id === nodeId, diagnoseMergeState ? "node-mismatch" : undefined);
  return response.data.node;
}

export function expectPilotMergeState(node) {
  function field(name, value, type, valid) {
    const category = value === undefined ? "missing" : value === null ? "null" :
      (type === "object" ? !object(value) : typeof value !== type) ? "type" : valid && !valid(value) ? "value" : undefined;
    if (category) throw new ProbeFailure("incomplete", `merge-state: ${name} ${category}`);
  }
  function commit(name, value, valid = sha) {
    field(name, value, "object");
    field(`${name}.oid`, value.oid, "string", valid);
  }
  function ref(name, value) {
    if (value === null) return;
    field(name, value, "object");
    commit(`${name}.target`, value.target);
  }
  field("number", node.number, "number", value => value === publicationPilot.number);
  field("state", node.state, "string", value => value === "MERGED");
  field("merged", node.merged, "boolean", value => value === true);
  field("isDraft", node.isDraft, "boolean");
  field("headRefName", node.headRefName, "string", value => value === publicationPilot.ref);
  field("headRefOid", node.headRefOid, "string", value => value === publicationPilot.head);
  field("baseRefName", node.baseRefName, "string", value => value === "main");
  ref("headRef", node.headRef);
  ref("baseRef", node.baseRef);
  if (node.potentialMergeCommit !== null) commit("potentialMergeCommit", node.potentialMergeCommit);
  commit("mergeCommit", node.mergeCommit, value => value === publicationPilot.landingSha);
  field("mergeable", node.mergeable, "string", text);
  field("mergeStateStatus", node.mergeStateStatus, "string", text);
  if (node.reviewDecision !== null) field("reviewDecision", node.reviewDecision, "string", text);
  field("isInMergeQueue", node.isInMergeQueue, "boolean");
  field("isMergeQueueEnabled", node.isMergeQueueEnabled, "boolean");
  if (node.autoMergeRequest !== null) {
    field("autoMergeRequest", node.autoMergeRequest, "object");
    field("autoMergeRequest.enabledAt", node.autoMergeRequest.enabledAt, "string", text);
  }
  if (node.agentMerge !== null) {
    field("agentMerge", node.agentMerge, "object");
    if (node.agentMerge.enrollment !== null) {
      field("agentMerge.enrollment", node.agentMerge.enrollment, "object");
      field("agentMerge.enrollment.enabled", node.agentMerge.enrollment.enabled, "boolean");
    }
  }
}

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
