import { pathToFileURL } from "node:url";
import { actionsAppId, checkWorkflowId, checkWorkflowPath, codexAppId, codexReceiptPrefix, codexSummaryMarker, codexUserId,
  linuxCheck, mergeStateQuery, pullConnectionQuery, stackAutoMergeQuery } from "./publication-github-metadata.mjs";

const study = "rwjblue/ft-891-firmware-study";
const studyId = 1489335830;
// Historical fixture for the manual probe only. It is not a publication candidate.
const pilot = { number: 645, head: "440d278b77be6b9515c3cae9bff0e829b1db36cf", ref: "rwjblue/refresh-changelogs",
  landingSha: "4cdc966651f3698018696134898d870031352014", run: 50285746246, bot: 370475290 };
const pullPath = `pulls/${pilot.number}`;
const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const text = value => typeof value === "string" && value.length > 0;
const id = value => Number.isSafeInteger(value) && value > 0;
const bool = value => typeof value === "boolean";
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const nullable = (value, check) => value === null || check(value);
const array = (value, check) => Array.isArray(value) && value.every(check);
const actor = value => id(value?.id) && text(value.login) && text(value.type);
const result = value => text(value?.status) && nullable(value.conclusion, text);
const count = (page, key) => Array.isArray(page?.[key]) && page.total_count === page[key].length;
const autoMerge = value => nullable(value, value => text(value?.enabledAt));

class ProbeFailure extends Error {
  constructor(status, reason = undefined) {
    super(status);
    this.reason = reason;
  }
}
function expect(condition, reason = undefined) {
  if (!condition) throw new ProbeFailure("incomplete", reason);
}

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

function expectMergeState(node) {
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
  field("number", node.number, "number", value => value === pilot.number);
  field("state", node.state, "string", value => value === "MERGED");
  field("merged", node.merged, "boolean", value => value === true);
  field("isDraft", node.isDraft, "boolean");
  field("headRefName", node.headRefName, "string", value => value === pilot.ref);
  field("headRefOid", node.headRefOid, "string", value => value === pilot.head);
  field("baseRefName", node.baseRefName, "string", value => value === "main");
  ref("headRef", node.headRef);
  ref("baseRef", node.baseRef);
  if (node.potentialMergeCommit !== null) commit("potentialMergeCommit", node.potentialMergeCommit);
  commit("mergeCommit", node.mergeCommit, value => value === pilot.landingSha);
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

/** @typedef {{name: string, status: string, reason?: string}} EvidenceRow */

/** Run only fixed evidence reads; return statuses and fixed reasons, never payloads or raw errors.
 * @param {string} token
 * @returns {Promise<EvidenceRow[]>}
 */
export async function probePublicationMetadata(token, request = fetch) {
  const rows = [];
  async function read(url, body, invalidResponse = undefined) {
    let response;
    try {
      response = await request(`https://api.github.com/${url}`, {
        method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(10_000),
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2026-03-10",
          ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body && JSON.stringify(body),
      });
    } catch { throw new ProbeFailure("request-failed"); }
    if (!response.ok) {
      const rateLimited = response.status === 429 || (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")));
      const denied = [401, 403, 404].includes(response.status);
      throw new ProbeFailure(!rateLimited && denied ? "denied-or-hidden" : "request-failed");
    }
    // One page only. Do not trust Link targets, returned URLs, or cursors.
    expect(!/\brel="next"/.test(response.headers.get("link") ?? ""), invalidResponse);
    try { return await response.json(); } catch { throw new ProbeFailure("incomplete", invalidResponse); }
  }
  const rest = path => read(`repos/${study}/${path}`);
  async function graph(query, variables) {
    const diagnose = query === mergeStateQuery;
    const response = await read("graphql", { query, variables }, diagnose ? "invalid-response" : undefined);
    const invalidEnvelope = diagnose ? "invalid-envelope" : undefined;
    expect(object(response) && (response.errors === undefined || Array.isArray(response.errors)), invalidEnvelope);
    if (response.errors?.length) {
      const denied = response.errors.find(error => deniedGraphErrors.includes(graphErrorClass(error)) ||
        error?.message === "Resource not accessible by integration");
      throw new ProbeFailure(denied ? "denied-or-hidden" : "incomplete",
        diagnose ? mergeStateErrorReason(denied ?? response.errors[0]) : undefined);
    }
    if (diagnose) expect(object(response.data), invalidEnvelope);
    expect(response.data?.node?.id === variables.id, diagnose ? "node-mismatch" : undefined);
    return response.data.node;
  }
  async function probe(name, check) {
    let status = "not-exercised";
    let reason;
    if (check) {
      try { status = await check() === false ? "absent" : "readable"; }
      catch (error) {
        const failure = error instanceof ProbeFailure ? error : undefined;
        status = failure?.message ?? "incomplete";
        reason = failure?.reason;
      }
    }
    rows.push(reason ? { name, status, reason } : { name, status });
  }

  let nodeId;
  await probe("Pilot PR identity", async () => {
    const data = await rest(pullPath);
    // REST 2026-03-10 omits merge_commit_sha; GraphQL verifies the landing SHA.
    expect(data?.number === pilot.number && text(data.node_id) && /^PR_[\w-]{1,96}$/.test(data.node_id) &&
      data.user?.id === pilot.bot && data.user.type === "Bot" &&
      data.head?.sha === pilot.head && data.head.ref === pilot.ref && data.head.repo?.id === studyId &&
      data.base?.ref === "main" && sha(data.base.sha) && data.base.repo?.id === studyId &&
      data.state === "closed" && data.merged === true && bool(data.draft) && text(data.created_at));
    nodeId = data.node_id;
  });
  await probe("Signed head commit metadata", async () => {
    const data = await rest(`git/commits/${pilot.head}`);
    expect(data?.sha === pilot.head && sha(data.tree?.sha) && array(data.parents, parent => sha(parent?.sha)) &&
      data.verification?.verified === true && data.verification.reason === "valid" &&
      text(data.verification.signature) && text(data.verification.payload));
  });
  await probe("PRs on the reused pilot ref (not a uniqueness check)", async () => {
    const pulls = await rest(`pulls?state=all&head=${encodeURIComponent(`rwjblue:${pilot.ref}`)}&per_page=100`);
    expect(array(pulls, pull => id(pull?.number)) && pulls.some(pull => pull.number === pilot.number));
  });
  let run;
  await probe("Check pull_request workflow run", async () => {
    const page = await rest(`actions/workflows/${checkWorkflowId}/runs?event=pull_request&head_sha=${pilot.head}&per_page=100`);
    expect(count(page, "workflow_runs"));
    const match = page.workflow_runs.find(entry => entry?.id === pilot.run);
    expect(result(match) && match.workflow_id === checkWorkflowId && match.path === checkWorkflowPath && match.event === "pull_request" &&
      match.head_sha === pilot.head && match.head_branch === pilot.ref && match.repository?.id === studyId && match.head_repository?.id === studyId &&
      id(match.run_attempt) && id(match.check_suite_id) && Array.isArray(match.pull_requests) && text(match.created_at));
    run = match;
  });
  let linuxJob;
  await probe("Jobs from the exact run attempt", run && (async () => {
    const page = await rest(`actions/runs/${pilot.run}/attempts/${run.run_attempt}/jobs?per_page=100`);
    expect(count(page, "jobs") && array(page.jobs, job => result(job) && text(job.name)));
    const job = page.jobs.find(entry => entry.name === linuxCheck);
    expect(job?.run_id === pilot.run && job.run_attempt === run.run_attempt && job.head_sha === pilot.head &&
      text(job.check_run_url) && array(job.steps, step => result(step) && text(step.name)));
    linuxJob = job;
  }));
  await probe("GitHub Actions check suite", run && (async () => {
    const suite = await rest(`check-suites/${run.check_suite_id}`);
    expect(result(suite) && suite.id === run.check_suite_id && suite.app?.id === actionsAppId &&
      suite.head_sha === pilot.head && suite.head_branch === pilot.ref && Array.isArray(suite.pull_requests));
  }));
  let checks;
  await probe("Check runs on the exact head", async () => {
    const page = await rest(`commits/${pilot.head}/check-runs?filter=latest&per_page=100`);
    expect(count(page, "check_runs") && array(page.check_runs, check => result(check) && id(check.id) &&
      text(check.name) && check.head_sha === pilot.head && nullable(check.app, app => id(app?.id)) && id(check.check_suite?.id)));
    expect(page.check_runs.length > 0);
    checks = page.check_runs;
  });
  await probe("Linux job to head check-run and suite linkage", linuxJob && checks && (() => {
    expect(checks.some(check => check.name === linuxJob.name && check.app?.id === actionsAppId && check.check_suite.id === run.check_suite_id &&
      linuxJob.check_run_url === `https://api.github.com/repos/${study}/check-runs/${check.id}`));
  }));
  await probe("Combined statuses on the exact head", async () => {
    const page = await rest(`commits/${pilot.head}/status?per_page=100`);
    expect(page?.sha === pilot.head && count(page, "statuses") && array(page.statuses, status => text(status?.context) && text(status.state)));
    return page.statuses.length > 0;
  });
  const requiredChecks = checks => array(checks, check => text(check?.context));
  let branch;
  await probe("Main branch", async () => {
    const main = await rest("branches/main");
    expect(main?.name === "main" && sha(main.commit?.sha) && bool(main.protected));
    branch = main;
  });
  await probe("Classic required-status metadata", branch && (() => {
    expect(branch.protection === undefined || object(branch.protection));
    const legacy = branch.protection?.required_status_checks;
    if (legacy == null) return false;
    expect(array(legacy.contexts, text) && requiredChecks(legacy.checks) &&
      legacy.checks.every(check => nullable(check.app_id, Number.isSafeInteger)));
  }));
  await probe("Rules applying to main", async () => {
    const rules = await rest("rules/branches/main?per_page=100");
    expect(array(rules, rule => text(rule?.type) && (rule.type !== "merge_queue" || text(rule.parameters?.merge_method)) &&
      (rule.type !== "required_status_checks" || (requiredChecks(rule.parameters?.required_status_checks) &&
        rule.parameters.required_status_checks.every(check => check.integration_id == null || Number.isSafeInteger(check.integration_id))))));
    return rules.length > 0;
  });
  await probe("Submitted review metadata", async () => {
    const reviews = await rest(`${pullPath}/reviews?per_page=100`);
    expect(array(reviews, review => text(review?.state) && (review.state === "PENDING" ||
      (actor(review.user) && text(review.submitted_at) && sha(review.commit_id) && typeof review.body === "string"))));
    return reviews.some(review => review.state !== "PENDING");
  });
  await probe("Issue comments / Codex receipt visibility", async () => {
    const comments = await rest(`issues/${pilot.number}/comments?per_page=100`);
    expect(array(comments, comment => typeof comment?.body === "string" && nullable(comment.user, actor) &&
      (comment.performed_via_github_app == null || id(comment.performed_via_github_app.id))));
    return comments.some(comment => comment.user?.id === codexUserId && comment.performed_via_github_app?.id === codexAppId &&
      comment.body.includes(codexSummaryMarker) && comment.body.split(/\r?\n/).some(line => line.startsWith(codexReceiptPrefix)));
  });
  await probe("Native stack membership lookup", async () => {
    const stacks = await rest(`stacks?pull_request=${pilot.number}`);
    expect(array(stacks, stack => id(stack?.number)));
    return stacks.length > 0;
  });
  let state;
  await probe("GraphQL merge state", nodeId && (async () => {
    const node = await graph(mergeStateQuery, { id: nodeId });
    expectMergeState(node);
    state = node;
  }));
  await probe("GraphQL agent merge enrollment", state && (() => state.agentMerge?.enrollment != null));
  await probe("GraphQL stack-aware auto-merge request", nodeId && (async () => {
    const node = await graph(stackAutoMergeQuery, { id: nodeId });
    expect(autoMerge(node.autoMergeRequest));
    return node.autoMergeRequest !== null;
  }));
  for (const [name, check] of [["reviewThreads", thread => bool(thread?.isResolved)],
    ["timelineItems", event => text(event?.__typename) && (event.__typename !== "HeadRefForcePushedEvent" ||
      (text(event.createdAt) && sha(event.beforeCommit?.oid) && sha(event.afterCommit?.oid)))]]) {
    await probe(`GraphQL ${name}`, nodeId && (async () => {
      const node = await graph(pullConnectionQuery(name), { id: nodeId, cursor: null });
      const page = node[name];
      expect(array(page?.nodes, check) && page.pageInfo?.hasNextPage === false && nullable(page.pageInfo.endCursor, text));
      return page.nodes.length > 0;
    }));
  }
  await probe("Populated native stack detail; open publication/test-merge and routine evidence");
  await probe("Merge queue / async merge operations and other writes");
  return rows;
}

export function formatPublicationMetadata(rows) {
  return ["## Publication metadata preflight — pilot #645", "",
    "Read-only visibility report. This merged changelog PR is not eligible for firmware publication.", "",
    "| Evidence | Result |", "| --- | --- |",
    ...rows.map(({ name, status, reason }) => `| ${name} | ${status}${reason ? ` (${reason})` : ""} |`), ""].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_REF, GH_TOKEN } = process.env;
  if (process.argv.length !== 2 || GITHUB_ACTIONS !== "true" || GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      GITHUB_REPOSITORY !== study || GITHUB_REF !== "refs/heads/main" || !GH_TOKEN) {
    console.error("Publication metadata preflight requires the canonical main manual workflow and its read token.");
    process.exitCode = 1;
  } else {
    try { console.log(formatPublicationMetadata(await probePublicationMetadata(GH_TOKEN))); }
    catch {
      console.error("Publication metadata preflight could not produce the report.");
      process.exitCode = 1;
    }
  }
}
