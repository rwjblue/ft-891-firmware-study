import { command, digest, manualAttestation, sha, sourceRoot, studyApi } from "./publication-verification.ts";
import type { GitHubRead } from "./publication-status.ts";
const ownerId = 12637;
const codexUserId = 199175422;
const codexAppId = 1144995;
const actionsAppId = 15368;

export type Query = (query: string, variables: object) => unknown;
export type AsyncMergeOptions = { sha: string; merge_action: "default"; merge_method?: "squash" };
export type Submit = (number: number, options: AsyncMergeOptions) => unknown;

const ghEnv = () => ({ ...process.env, GH_PROMPT_DISABLED: "1" });
export const queryGitHub: Query = (query, variables) => {
  const result = JSON.parse(command(sourceRoot, ghEnv(), "gh", ["api", "--hostname", "github.com", "graphql",
    "--input", "-"], digest({ query, variables })).output);
  if (result.errors || !result.data) throw new Error("GitHub GraphQL query did not return complete data");
  return result.data;
};
export const submitGitHub: Submit = (number, options) => {
  const { output } = command(sourceRoot, ghEnv(), "gh", ["api", "--hostname", "github.com", "--include",
    "--method", "PUT", "-H", "X-GitHub-Api-Version: 2026-03-10", "--input", "-", `${studyApi}/pulls/${number}/merge-async`],
  digest(options), true);
  const response = /^HTTP\/[^ ]+ (\d+) [^\r\n]*\r?\n[\s\S]*?\r?\n\r?\n([\s\S]+)$/.exec(output);
  if (!response) throw new Error("Unverified GitHub merge response");
  const status = Number(response[1]);
  const data = JSON.parse(response[2]);
  if ([200, 202].includes(status) || (status === 409 && data?.status === "pending")) return data;
  if ([400, 403, 422].includes(status)) return { status: "failed", details: { message: `HTTP ${status}: ${data?.message ?? "GitHub declined submission"}` } };
  throw new Error(`GitHub async merge returned HTTP ${status}`);
};

export function list<T>(value: unknown): T[] {
  if (!Array.isArray(value) || !value.length || !value.every(Array.isArray)) throw new Error("Incomplete GitHub list response");
  return value.flat() as T[];
}

function checkedConnection<T>(connection: { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } | undefined) {
  if (!Array.isArray(connection?.nodes) || connection.nodes.some(node => node == null) ||
      typeof connection.pageInfo?.hasNextPage !== "boolean") throw new Error("Incomplete GitHub connection");
  return connection;
}

export type MergeState = {
  id: string; number: number; state: string; isDraft: boolean; merged: boolean;
  headRefName: string; baseRefName: string; headRefOid: string;
  headRef: { target: { oid: string } } | null; baseRef: { target: { oid: string } } | null;
  mergeable: string; mergeStateStatus: string; potentialMergeCommit: { oid: string } | null;
  mergeCommit: { oid: string } | null; reviewDecision: string | null;
  isInMergeQueue: boolean; isMergeQueueEnabled: boolean;
  autoMergeRequest: object | null; agentMerge: { enrollment: { enabled: boolean } | null } | null;
};

export function readMergeState(query: Query, id: string) {
  const data = query(`query($id: ID!) { node(id: $id) { ... on PullRequest {
    id number state isDraft merged headRefName baseRefName headRefOid headRef { target { oid } } baseRef { target { oid } }
    mergeable mergeStateStatus potentialMergeCommit { oid } mergeCommit { oid } reviewDecision
    isInMergeQueue isMergeQueueEnabled autoMergeRequest { enabledAt } agentMerge { enrollment { enabled } }
  } } }`, { id }) as { node?: MergeState };
  if (data.node?.id !== id || typeof data.node.isInMergeQueue !== "boolean" || typeof data.node.isMergeQueueEnabled !== "boolean" ||
      ![null, "REVIEW_REQUIRED", "CHANGES_REQUESTED", "APPROVED"].includes(data.node.reviewDecision)) {
    throw new Error("Unverified GitHub pull request node or merge policy state");
  }
  return data.node;
}

function readConnection<T>(query: Query, id: string, name: string, args: string, fields: string) {
  const result: T[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const data: { node?: { id: string } & Record<string, Parameters<typeof checkedConnection<T>>[0]> } = query(
      `query($id: ID!, $cursor: String) { node(id: $id) { ... on PullRequest { id
        ${name}(first: 100, after: $cursor${args}) { nodes { ${fields} } pageInfo { hasNextPage endCursor } }
      } } }`, { id, cursor }) as typeof data;
    if (data.node?.id !== id) throw new Error(`Unverified ${name} pull request`);
    const page = checkedConnection(data.node[name]);
    result.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return result;
    cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw new Error(`Incomplete GitHub ${name} pagination`);
    seen.add(cursor);
  } while (cursor);
  return result;
}

export type PushEvent = { __typename: string; createdAt?: string; beforeCommit?: { oid: string }; afterCommit?: { oid: string } };
export function publicationHeadHistory(query: Query, id: string, head: string, createdAt: string) {
  const events = readConnection<PushEvent>(query, id, "timelineItems",
    ", itemTypes: [HEAD_REF_FORCE_PUSHED_EVENT, HEAD_REF_DELETED_EVENT, HEAD_REF_RESTORED_EVENT, CLOSED_EVENT, REOPENED_EVENT]",
    "__typename ... on HeadRefForcePushedEvent { createdAt beforeCommit { oid } afterCommit { oid } }");
  const heads = [head];
  let latest = Infinity;
  for (const event of events.reverse()) {
    const time = Date.parse(event.createdAt ?? "");
    const before = event.beforeCommit?.oid;
    if (event.__typename !== "HeadRefForcePushedEvent" || !Number.isFinite(time) || time < Date.parse(createdAt) || time > latest ||
        !sha(before) || event.afterCommit?.oid !== heads.at(-1) || heads.includes(before)) {
      throw new Error("Cannot prove continuous age after a PR closure, branch change or incomplete rewrite history");
    }
    heads.push(before);
    latest = time;
  }
  return heads;
}

type Actor = { login: string; id: number; type: string };
type Review = { id: number; user: Actor; author_association: string; state: string; commit_id: string; body: string; submitted_at?: string };
type IssueComment = { user: Actor; performed_via_github_app?: { id: number }; body: string };

// The owner's submitted, commit-bound review is the attestation, not PR copy or a label.
function hasManualAttestation(reviews: Review[], heads: readonly string[]) {
  return reviews.some(review => review.user?.login === "rwjblue" && review.user.id === ownerId && review.user.type === "User" &&
    review.author_association === "OWNER" && ["COMMENTED", "APPROVED"].includes(review.state) &&
    Number.isFinite(Date.parse(review.submitted_at ?? "")) && heads.includes(review.commit_id) && review.body?.trim() === manualAttestation);
}

export function reviewBlockers(read: GitHubRead, query: Query, state: MergeState, heads: readonly string[]) {
  const { number, id } = state;
  const reviews = list<Review>(read(`${studyApi}/pulls/${number}/reviews?per_page=100`, true));
  const comments = list<IssueComment>(read(`${studyApi}/issues/${number}/comments?per_page=100`, true));
  const threads = readConnection<{ isResolved: boolean }>(query, id, "reviewThreads", "", "isResolved");
  const latest = new Map<number, Review>();
  for (const review of reviews) {
    if (review.state === "PENDING") continue;
    if (!review.user?.id || !["APPROVED", "COMMENTED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state) ||
        !Number.isFinite(Date.parse(review.submitted_at ?? "")) || !sha(review.commit_id)) throw new Error("Unverified submitted review metadata");
    if (review.state !== "COMMENTED") latest.set(review.user.id, review);
  }
  const blockers = [];
  if (threads.some(thread => thread.isResolved !== true) || state.reviewDecision === "CHANGES_REQUESTED" ||
      [...latest.values()].some(review => review.state === "CHANGES_REQUESTED")) {
    blockers.push("Resolve all GitHub review threads and outstanding changes requested.");
  }
  if (state.reviewDecision === "REVIEW_REQUIRED") blockers.push("Obtain the approvals required by GitHub.");
  const summaries = comments.filter(comment => comment.user?.login === "chatgpt-codex-connector[bot]" &&
    comment.user.id === codexUserId && comment.user.type === "Bot" && comment.performed_via_github_app?.id === codexAppId &&
    comment.body?.includes("<!-- codex-pull-request-review-summary -->"));
  const clean = summaries.length === 1 && (() => {
    const lines = summaries[0].body.split(/\r?\n/);
    const receipts = lines.filter(line => line.startsWith("<!-- codex-review-state:"));
    const match = /^<!-- codex-review-state:v1 (\{.*\}) -->$/.exec(receipts[0] ?? "");
    if (lines[0] !== "<!-- codex-pull-request-review-summary -->" || receipts.length !== 1 || !match) return false;
    try {
      const code = JSON.parse(match[1]).code_review;
      return code?.status === "completed" && code.has_any_findings === false && code.has_unresolved_findings === false && heads.includes(code.commit_sha);
    } catch { return false; }
  })();
  if (!clean) blockers.push("Request a clean Codex code review for the verified head (`@codex review`); no matching trusted receipt.");
  if (!hasManualAttestation(reviews, heads)) {
    blockers.push(`Complete the manual and private checks in Publishing a mod, then submit the owner review as a Comment on the verified head: ${manualAttestation}`);
  }
  return blockers;
}

type RequiredCheck = { context: string; app: number | null };
type Rule = { type: string; parameters?: { merge_method?: string; required_status_checks?: { context: string; integration_id?: number }[] } };
type Branch = { name: string; commit: { sha: string }; protected: boolean;
  protection?: { required_status_checks?: { contexts: string[]; checks: { context: string; app_id: number }[] } } };
type Run = { name: string; head_sha: string; status: string; conclusion: string | null; app: { id: number } | null };
type Status = { context: string; state: string };
const routineChecks = ["Check (ubuntu-latest)", "Check (macos-latest)", "Compare static sites (ubuntu-latest)",
  "Sim Acceptance Scope (ubuntu-latest)", "Sim Acceptance (ubuntu-latest)"];
const conditionalJobs = /^Sim Acceptance (?:DSP (?:core|io|rx|tx)|Native & WASM) \(ubuntu-latest\)$/;

export function ciGates(read: GitHubRead, state: MergeState, base: string, candidate: string | null) {
  const branch = read(`${studyApi}/branches/main`) as Branch;
  const rules = list<Rule>(read(`${studyApi}/rules/branches/main?per_page=100`, true));
  if (branch.name !== "main" || branch.commit?.sha !== base || typeof branch.protected !== "boolean" ||
      !rules.every(rule => typeof rule.type === "string")) throw new Error("Current main or its protection rules could not be verified");
  const queue = rules.filter(rule => rule.type === "merge_queue");
  const blockers: string[] = [];
  let canWait = true;
  const policyVerified = state.isMergeQueueEnabled === (queue.length > 0) &&
    queue.every(rule => rule.parameters?.merge_method?.toLowerCase() === "squash");
  if (!policyVerified) {
    blockers.push("Cannot verify that the configured merge queue will squash the publication.");
    canWait = false;
  }
  const required: RequiredCheck[] = [];
  const legacy = branch.protection?.required_status_checks;
  if (legacy) {
    if (!Array.isArray(legacy.contexts) || !Array.isArray(legacy.checks)) throw new Error("Incomplete classic required-status rules");
    for (const context of legacy.contexts) {
      required.push({ context, app: legacy.checks.find(check => check.context === context)?.app_id ?? null });
    }
    for (const check of legacy.checks) required.push({ context: check.context, app: check.app_id });
  }
  for (const rule of rules.filter(rule => rule.type === "required_status_checks")) {
    if (!Array.isArray(rule.parameters?.required_status_checks)) throw new Error("Incomplete ruleset required-status rules");
    for (const check of rule.parameters.required_status_checks) required.push({ context: check.context, app: check.integration_id ?? null });
  }
  if (required.some(check => typeof check.context !== "string" || (check.app !== null && !Number.isSafeInteger(check.app)))) {
    throw new Error("Unverified required status check definitions");
  }
  function readCI(commit: string) {
    const pages = read(`${studyApi}/commits/${commit}/check-runs?filter=latest&per_page=100`, true) as { total_count: number; check_runs: Run[] }[];
    const statusPages = read(`${studyApi}/commits/${commit}/status?per_page=100`, true) as { sha: string; total_count: number; statuses: Status[] }[];
    if (![pages, statusPages].every(value => Array.isArray(value) && value.length) ||
        !pages.every(page => Array.isArray(page.check_runs)) ||
        !statusPages.every(page => page.sha === commit && Array.isArray(page.statuses))) throw new Error("Incomplete CI response");
    const runs = pages.flatMap(page => page.check_runs);
    const statuses = statusPages.flatMap(page => page.statuses);
    if (!pages.every(page => page.total_count === runs.length) || !statusPages.every(page => page.total_count === statuses.length) ||
        runs.some(run => run.head_sha !== commit || typeof run.name !== "string") || statuses.some(status => typeof status.context !== "string")) {
      throw new Error("Stale or incomplete CI results");
    }
    for (const run of runs.filter(run => run.status !== "completed" || !(run.conclusion === "success" ||
      (run.app?.id === actionsAppId && conditionalJobs.test(run.name) && run.conclusion === "skipped")))) {
      blockers.push(`CI ${run.name} at ${commit.slice(0, 12)}: ${run.conclusion ?? run.status}.`);
      if (run.conclusion !== null || !["queued", "in_progress", "requested", "waiting", "pending"].includes(run.status)) canWait = false;
    }
    for (const status of statuses.filter(status => status.state !== "success")) {
      blockers.push(`CI ${status.context}: ${status.state}.`);
      if (status.state !== "pending") canWait = false;
    }
    return { runs, statuses };
  }
  const head = readCI(state.headRefOid);
  const merge = candidate === null ? head : readCI(candidate);
  // GitHub prefers statuses on the test merge when present. Always require fresh
  // study CI on the actual PR head as well, never on an equivalent reviewed head.
  const applicable = merge.runs.length || merge.statuses.length ? merge : head;
  const passed = ({ context, app }: RequiredCheck, { runs, statuses }: typeof head) =>
    runs.some(run => run.name === context && (app == null || app === -1 || app === run.app?.id) &&
      run.status === "completed" && run.conclusion === "success") ||
    ((app === null || app === -1) && statuses.some(status => status.context === context && status.state === "success"));
  for (const name of routineChecks) if (!passed({ context: name, app: actionsAppId }, head)) blockers.push(`Missing green study CI: ${name}.`);
  for (const check of new Map(required.map(check => [digest(check), check])).values()) {
    if (!passed(check, applicable)) blockers.push(`Required CI is not green: ${check.context}${check.app && check.app > 0 ? ` (app ${check.app})` : ""}.`);
  }
  return { blockers: [...new Set(blockers)], queued: queue.length > 0, canWait, policyVerified };
}
