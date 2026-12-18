import { parseArgs } from "node:util";
import { ciGates, hasStackAutoMergeRequest, publicationHeadHistory, queryGitHub, readMergeState, reviewBlockers, submitGitHub,
  type AsyncMergeOptions, type MergeState, type Query, type Submit } from "./publication-merge-github.ts";
import { discoverPublicationStatus, publicationAgeMs, readPublicationGitHub, type GitHubRead, type PendingPublication } from "./publication-status.ts";
import { branchPin, collapsedBranch, digest, holdLabel, message, patches, publicationAppBot, publicationAppBotId,
  sha, study, studyApi, studyId, verifyFrozenPublicationMerge } from "./publication-verification.ts";
import { checkRetiredRefs, readPublicationRefs, retiredRefs } from "./publication-refs.ts";
import { withPublicationWriter, type PublicationWriteGuard } from "./publication-writer.ts";

interface Ref { ref: string; sha: string; repo: { full_name: string; id: number } }
interface Pull {
  number: number; node_id: string; state: string; merged: boolean; draft: boolean; created_at: string; html_url: string;
  base: Ref; head: Ref; labels: { name: string }[]; auto_merge: object | null;
  stack?: { number: number; position: number; size: number } | null;
  user?: { login: string; id: number; type: string };
  requested_reviewers?: unknown[]; requested_teams?: unknown[];
}
interface GitCommit { sha: string; tree: { sha: string }; parents: { sha: string }[] }
type Outcome = "no-op" | "hold" | "age" | "blocked" | "waiting" | "dry-run" | "pending" | "landed" | "failed" | "unknown";
type PreparationHandoff = "continue" | "refresh-main" | "defer";
interface Result { outcome: Outcome; preparation: PreparationHandoff; message: string; number?: number; head?: string; operation?: string }
type AsyncResult = { status?: string; details?: { uuid?: string; sha?: string; merge_action?: string;
  merge_method?: string; expected_head_sha?: string; bypass_rules?: boolean; message?: string } };

export interface PublicationMergeOptions {
  dryRun?: boolean;
  clock?: () => Date;
  log?: (line: string) => void;
  read?: GitHubRead;
  query?: Query;
  submit?: Submit;
  verify?: typeof verifyFrozenPublicationMerge;
  wait?: () => void;
  writer?: PublicationWriteGuard;
  // Internal opt-in; the CLI and manual collapse never select this policy.
  policy?: "routine";
  // Only the manual collapse command supplies this exact standalone replacement.
  replacement?: { number: number; head: string; base: string; upstream: string };
}

function sameRepo(ref: Ref) { return ref?.repo?.id === studyId && ref.repo.full_name === study; }
function readCommit(read: GitHubRead, oid: string) {
  const commit = read(`${studyApi}/git/commits/${oid}`) as GitCommit;
  if (commit?.sha !== oid || !sha(commit.tree?.sha) || !Array.isArray(commit.parents) || !commit.parents.every(parent => sha(parent.sha))) {
    throw new Error(`Unverified study Git commit ${oid}`);
  }
  return commit;
}

function readRoot(read: GitHubRead, layer: PendingPublication, stackNumber: number | null) {
  const pull = read(`${studyApi}/pulls/${layer.number}`) as Pull;
  if (pull?.number !== layer.number || !/^PR_[a-zA-Z0-9_-]+$/.test(pull.node_id) ||
      pull.html_url !== `https://github.com/${study}/pull/${layer.number}` || pull.state !== "open" || pull.merged !== false ||
      typeof pull.draft !== "boolean" || pull.created_at !== layer.createdAt || !sameRepo(pull.head) || !sameRepo(pull.base) ||
      branchPin(pull.head.ref) !== layer.patchRange!.to || pull.head.sha !== layer.headSha || pull.base.ref !== "main" ||
      pull.base.sha !== layer.baseSha || (pull.stack?.number ?? null) !== stackNumber || !Array.isArray(pull.labels) ||
      pull.labels.some(label => label?.name === holdLabel) !== layer.publicationHold) {
    throw new Error(`#${layer.number} is not the same canonical frozen publication root`);
  }
  return pull;
}

// Age and evidence apply to this batch, never to the preceding layer. A caller
// evaluating a replacement must provide its own creation time and verified heads.
export function publicationAgeGate(createdAt: string, now: Date, held: boolean) {
  const time = Date.parse(createdAt);
  if (!Number.isFinite(time) || !Number.isFinite(now.getTime()) || time > now.getTime()) throw new Error("Unverified publication creation time");
  const eligible = time + publicationAgeMs;
  return { outcome: held ? "hold" : now.getTime() < eligible ? "age" : "eligible", eligibleAt: new Date(eligible).toISOString() } as const;
}

/** Read-only gates for an independently verified batch. No PR selection or write. */
function evaluatePublicationEligibility({ read, query, state, base, candidate, reviewedHeads, routine }: {
  read: GitHubRead; query: Query; state: MergeState; base: string; candidate: string | null; reviewedHeads: readonly string[];
  routine?: NonNullable<Parameters<typeof ciGates>[4]>;
}) {
  if (reviewedHeads[0] !== state.headRefOid || !reviewedHeads.every(sha) || (routine && reviewedHeads.length !== 1)) {
    throw new Error("Eligibility needs the verified head and its proven equivalents, or only the current routine head");
  }
  const ci = ciGates(read, state, base, candidate, routine);
  return { ...ci, blockers: [...reviewBlockers(read, query, state, reviewedHeads, routine ? "routine" : undefined), ...ci.blockers] };
}

export function mergePublication({ dryRun = false, clock = () => new Date(), log = console.log,
  read = readPublicationGitHub, query = queryGitHub, submit = submitGitHub, verify = verifyFrozenPublicationMerge,
  policy, replacement, writer, wait = () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000); },
}: PublicationMergeOptions = {}): Result {
  let selected: PendingPublication | undefined;
  let overdue = false;
  let dispatched = false;
  let operation: string | undefined;
  const report = (outcome: Outcome, text: string, preparation: PreparationHandoff = "defer"): Result => {
    const detail = `${selected ? `#${selected.number}: ` : ""}${overdue && outcome === "blocked" ? "Overdue — " : ""}${text}`;
    log(detail.split("\n").map(line => `publication:merge: ${line.replace(/[\p{Cc}]/gu, " ")}`).join("\n"));
    return { outcome, preparation, message: detail, ...(selected && { number: selected.number, head: selected.headSha }), ...(operation && { operation }) };
  };
  const observe = () => {
    const status = discoverPublicationStatus(read, { rootParent(head) {
      const parents = readCommit(read, head).parents;
      if (parents.length !== 1) throw new Error("Frozen root must contain one commit with one parent");
      return parents[0].sha;
    } });
    if (!status.published || !status.outstanding || status.blockers.length) {
      throw new Error(status.blockers.map(block => `${block.pullRequest ? `#${block.pullRequest}: ` : ""}${block.message}`)
        .join("\n") || "Incomplete publication state");
    }
    return { published: status.published, pending: status.pending, stack: status.stackNumber, upstream: status.outstanding.to };
  };
  try {
    if (policy !== undefined && policy !== "routine") throw new Error("Unknown publication merge policy");
    const routine = policy === "routine";
    if (routine && replacement) throw new Error("Routine merge cannot use a collapse replacement or an age waiver");
    if (routine && !dryRun && !writer) throw new Error("Routine merge requires the publication writer claim");
    const initial = observe();
    selected = initial.pending[0];
    if (!selected) return replacement ? report("blocked", "The exact replacement is no longer pending; inspect GitHub.") :
      report("no-op", "No pending firmware publication.", "continue");
    const root = selected;
    const { published, stack, upstream } = initial;
    const base = published.studySha;
    const pull = readRoot(read, root, stack);
    const range = root.patchRange!;
    const revision = root.revision!;
    if (range.from !== published.patchSourcePin || range.from !== published.patchNotesPin ||
        range.from === range.to || revision !== published.revision + 1) {
      throw new Error("Frozen root no longer appends to the published history and coupled pins; coordinate the publication order.");
    }
    const age = publicationAgeGate(pull.created_at, clock(), root.publicationHold);
    const followers = initial.pending.length > 1 ? ` Successors ${initial.pending.slice(1).map(layer => `#${layer.number}`).join(", ")} wait for this root.` : "";
    const isCollapse = collapsedBranch(pull.head.ref);
    if (routine && isCollapse) throw new Error("Routine merge does not accept a collapsed batch");
    if (replacement && (!isCollapse || replacement.number !== root.number || replacement.head !== root.headSha || stack !== null || initial.pending.length !== 1)) {
      throw new Error("Age waiver requires the exact standalone collapse replacement");
    }
    if (replacement && (replacement.base !== base || replacement.upstream !== upstream)) {
      throw new Error("Study or patches main changed during collapse; inspect publication status before retrying");
    }
    overdue = age.outcome === "eligible" || (!!replacement && age.outcome !== "hold");
    const repo = () => {
      const data = read(studyApi) as { id: number; full_name: string; default_branch: string; allow_squash_merge: boolean };
      if (data?.id !== studyId || data.full_name !== study || data.default_branch !== "main" || data.allow_squash_merge !== true) {
        throw new Error("Canonical study main is not verified or does not allow squash merging");
      }
    };
    function live(observed: Pull) {
      const state = readMergeState(query, observed.node_id);
      if (state.number !== observed.number || state.state !== "OPEN" || state.isDraft !== pull.draft || observed.draft !== pull.draft ||
          state.merged !== false || state.headRefName !== observed.head.ref || state.headRefOid !== root.headSha ||
          state.headRef?.target.oid !== root.headSha || state.baseRefName !== "main" || state.baseRef?.target.oid !== base) {
        throw new Error("Frozen root, head ref or canonical main changed; rerun");
      }
      return state;
    }
    function requireIdle(s: MergeState, p: Pull) {
      const agentIdle = s.agentMerge === null || s.agentMerge?.enrollment === null || s.agentMerge?.enrollment?.enabled === false;
      if (s.isInMergeQueue === true || s.autoMergeRequest || p.auto_merge || s.agentMerge?.enrollment?.enabled === true) {
        if (!dryRun) writer?.requireRecovery();
      }
      if (s.isInMergeQueue !== false || s.autoMergeRequest !== null || p.auto_merge !== null || !agentIdle) {
        throw new Error("An existing or unverified merge operation must be reconciled on GitHub before submitting");
      }
      if (hasStackAutoMergeRequest(query, p.node_id)) {
        if (!dryRun) writer?.requireRecovery();
        throw new Error("A stack-wide GitHub auto-merge request covers this PR; reconcile it on GitHub before submitting");
      }
    }
    const state = live(pull);
    if (state.isInMergeQueue === true) {
      if (!dryRun) writer?.requireRecovery();
      return report("pending", "Already in the GitHub merge queue; not resubmitted. Verify the exact operation on GitHub.");
    }
    requireIdle(state, pull);
    if (age.outcome === "hold") return report("hold", `Held by ${holdLabel}; not submitted.${followers}`, "continue");
    if (age.outcome === "age" && !replacement) return report("age", `Not old enough; earliest ${age.eligibleAt}.${followers}`, "continue");
    if (pull.draft) return report("blocked", "Mark the frozen publication ready after completing the publishing review.");
    function requireRoutineRoot(p: Pull) {
      if (!routine) return;
      if (p.user?.id !== publicationAppBotId || p.user.login !== publicationAppBot || p.user.type !== "Bot") {
        throw new Error("Routine merge requires a PR opened by the trusted publication App bot");
      }
      if (!Array.isArray(p.requested_reviewers) || !Array.isArray(p.requested_teams) || p.requested_reviewers.length || p.requested_teams.length) {
        throw new Error("Routine merge requires no outstanding GitHub review requests");
      }
    }
    requireRoutineRoot(pull);
    repo();
    const membership = () => stack === null ? read(`${studyApi}/stacks?pull_request=${root.number}`) :
      read(`${studyApi}/stacks/${stack}`);
    const initialMembership = digest(membership());
    if (stack === null && initialMembership !== "[]") throw new Error("Standalone root acquired stack membership; rerun");
    const ready = (s: MergeState) => {
      if (!sha(s.potentialMergeCommit?.oid) || s.mergeable !== "MERGEABLE" ||
          !["CLEAN", "UNSTABLE", "HAS_HOOKS", "BLOCKED"].includes(s.mergeStateStatus)) {
        throw new Error(`GitHub merge candidate is not ready (${s.mergeStateStatus}); inspect mergeability, required rules and checks.`);
      }
      return s.potentialMergeCommit.oid;
    };
    const computing = replacement && state.mergeable === "UNKNOWN" && state.potentialMergeCommit === null;
    const candidate = computing ? null : ready(state);
    const heads = publicationHeadHistory(query, pull.node_id, root.headSha, pull.created_at);
    if (routine && heads.length !== 1) throw new Error("Routine merge refuses rewritten publication heads");
    if (replacement) {
      if (heads.length !== 1) throw new Error("Collapse replacement was rewritten; coordinate recovery");
      const pending = evaluatePublicationEligibility({ read, query, state, base, candidate, reviewedHeads: [root.headSha] });
      if (!pending.canWait) return report("blocked", pending.blockers.join("\n"));
      if (candidate === null || pending.blockers.length) return report("waiting", [
        ...(candidate === null ? ["GitHub is still computing the replacement merge candidate."] : []), ...pending.blockers,
      ].join("\n"));
    }
    if (candidate === null) throw new Error("Missing verified merge candidate");
    const verified = verify({ number: root.number, head: root.headSha, createdAt: pull.created_at, base, candidate,
      predecessor: range.from, selected: range.to, revision, upstream, heads, headRef: pull.head.ref, ...(routine && { policy }) }, { read, log });
    if (isCollapse !== !!verified.collapse) throw new Error("Collapse receipt and verified publication branch disagree");
    const routineCI = routine && verified.routineScope ? { createdAt: pull.created_at, scope: verified.routineScope } : undefined;
    if (routine && !routineCI) throw new Error("Missing independently verified routine receipt and CI scope");
    const verifyRefs = () => {
      const refs = readPublicationRefs(read);
      if (refs.get(pull.head.ref) !== root.headSha) throw new Error("Frozen root ref changed");
      const retired = verified.collapse ? retiredRefs(verified.collapse) : [];
      checkRetiredRefs(read, refs, retired);
      // An unfinished replacement (even if only its ref exists) blocks submitting an original layer.
      for (const [ref, head] of refs) {
        const pin = branchPin(ref)!;
        if (!collapsedBranch(ref) || ref === pull.head.ref || retired.some(entry => entry.ref === ref && entry.head === head) ||
            pin === published.patchSourcePin) continue;
        const ancestry = read(`repos/${patches}/compare/${pin}...${published.patchSourcePin}?per_page=1`) as {
          status: string; merge_base_commit: { sha: string }; behind_by: number;
        };
        if (ancestry.status !== "ahead" || ancestry.merge_base_commit?.sha !== pin || ancestry.behind_by !== 0) {
          throw new Error(`Unaccounted collapse ref ${ref}; inspect publication recovery before submitting`);
        }
      }
      return digest([...refs]);
    };
    const refsBefore = verifyRefs();
    const gates = (current: MergeState) => evaluatePublicationEligibility({ read, query, state: current,
      base, candidate, routine: routineCI, reviewedHeads: routine || isCollapse ? [root.headSha] : verified.reviewedHeads });
    const firstGates = gates(state);
    if (firstGates.blockers.length) {
      const latest = readRoot(read, root, stack);
      requireIdle(live(latest), latest);
      return report("blocked", firstGates.blockers.join("\n"), firstGates.policyVerified ? "continue" : "defer");
    }
    // Re-read topology and all mutable gates after expensive validation, then
    // corroborate live refs again before making the single, head-guarded write.
    if (digest(observe()) !== digest(initial)) throw new Error("Publication inputs or stack changed; rerun");
    repo();
    const freshPull = readRoot(read, root, stack);
    requireRoutineRoot(freshPull);
    const fresh = live(freshPull);
    requireIdle(fresh, freshPull);
    if (ready(fresh) !== candidate || digest(publicationHeadHistory(query, pull.node_id, root.headSha, pull.created_at)) !== digest(heads)) {
      throw new Error("Merge candidate or batch history changed; rerun");
    }
    const lastGates = gates(fresh);
    const finalPull = readRoot(read, root, stack);
    requireRoutineRoot(finalPull);
    const finalState = live(finalPull);
    requireIdle(finalState, finalPull);
    if (lastGates.blockers.length) return report("blocked", lastGates.blockers.join("\n"), lastGates.policyVerified ? "continue" : "defer");
    if (finalState.mergeStateStatus === "BLOCKED") {
      return report("blocked", "GitHub still blocks this PR after the publication gates passed; inspect the branch rules and merge box.");
    }
    const finalAge = publicationAgeGate(root.createdAt, clock(), root.publicationHold).outcome;
    if (ready(finalState) !== candidate || finalPull.head.ref !== pull.head.ref || finalAge === "hold" ||
        (!replacement && finalAge !== "eligible") || lastGates.queued !== firstGates.queued || lastGates.routineRun !== firstGates.routineRun ||
        (routine && publicationHeadHistory(query, pull.node_id, root.headSha, pull.created_at).length !== 1) ||
        finalState.isMergeQueueEnabled !== fresh.isMergeQueueEnabled || finalState.reviewDecision !== fresh.reviewDecision ||
        digest(finalPull.stack ?? null) !== digest(pull.stack ?? null) || digest(membership()) !== initialMembership || verifyRefs() !== refsBefore) {
      throw new Error("GitHub merge or review state changed; rerun");
    }
    const options: AsyncMergeOptions = { sha: root.headSha, merge_action: "default", ...(!lastGates.queued && { merge_method: "squash" }) };
    const plan = `${root.headSha} → main @ ${base}; distribution ${revision}${lastGates.queued ? " (required merge queue)" : " (squash)"}`;
    if (dryRun) return report("dry-run", `Would submit ${plan}.${followers}`, "continue");
    log(`Submitting only #${root.number}: ${plan}`);

    function readback(result?: AsyncResult) {
      const current = readMergeState(query, pull.node_id);
      if (current.number !== root.number || current.headRefOid !== root.headSha || current.baseRefName !== "main") {
        throw new Error("Post-submission PR identity changed");
      }
      if (!current.merged) return null;
      const landing = current.mergeCommit?.oid;
      const mainNow = current.baseRef?.target.oid;
      if (current.state !== "MERGED" || !sha(landing) || !sha(mainNow) ||
          (result?.status === "merged" && result.details?.sha !== landing)) throw new Error("GitHub has not confirmed the landing commit");
      const commit = readCommit(read, landing);
      if (commit.tree.sha !== verified.tree || commit.parents.length !== 1) throw new Error("Landed commit is not the verified squash tree");
      if (commit.parents[0].sha !== base && readCommit(read, commit.parents[0].sha).tree.sha !== readCommit(read, base).tree.sha) {
        throw new Error("Landed squash base differs from the verified target tree; inspect the concurrent main update");
      }
      if (mainNow !== landing) {
        const comparison = read(`${studyApi}/compare/${landing}...${mainNow}?per_page=1`) as {
          status: string; merge_base_commit: { sha: string }; behind_by: number;
        };
        if (comparison.status !== "ahead" || comparison.merge_base_commit?.sha !== landing || comparison.behind_by !== 0) {
          throw new Error("Landing commit is not verified on study main");
        }
      }
      writer?.confirmSettled();
      const next = initial.pending[1];
      if (!next) return report("landed", `Verified squash ${landing} on main; no successor was submitted.`, "refresh-main");
      try {
        const follower = read(`${studyApi}/pulls/${next.number}`) as Pull;
        if (follower?.number !== next.number || follower.state !== "open" || !sameRepo(follower.base) || !sameRepo(follower.head) ||
            !sha(follower.head.sha) || branchPin(follower.head.ref) !== next.patchRange!.to || follower.stack?.number !== stack) throw new Error("Unverified successor");
        return report("landed", `Verified squash ${landing} on main. Successor #${next.number} targets ${follower.base.ref} at ` +
          `${follower.head.sha}${follower.base.ref === "main" ? " (GitHub retargeted it; eligibility not checked)" : " (GitHub retarget pending; inspect status)"}.`,
          follower.base.ref === "main" ? "refresh-main" : "defer");
      } catch {
        return report("landed", `Verified squash ${landing} on main. Successor #${next.number} retarget is unverified; inspect status.`);
      }
    }

    let result: AsyncResult;
    try {
      writer?.requireRecovery();
      dispatched = true;
      result = submit(root.number, options) as AsyncResult;
    } catch {
      return readback() ?? report("unknown", "Merge response uncertain or an existing operation conflicts. Inspect GitHub before retrying; no further write attempted.");
    }
    const checkPending = (value: AsyncResult) => {
      const d = value.details;
      if (!d?.uuid || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(d.uuid) || d.expected_head_sha !== root.headSha ||
          d.merge_action !== options.merge_action || d.merge_method !== (options.merge_method ?? "default") ||
          (d.bypass_rules !== undefined && d.bypass_rules !== false) ||
          (operation && d.uuid !== operation)) throw new Error("Unverified asynchronous merge operation; inspect GitHub before retrying");
      operation = d.uuid;
    };
    for (let i = 0; i < 3 && result?.status === "pending"; i++) {
      checkPending(result);
      wait();
      result = read(`${studyApi}/pulls/${root.number}/merge-async/${operation}`) as AsyncResult;
    }
    const landed = readback(result);
    if (landed) return landed;
    if (result?.status === "pending") {
      checkPending(result);
      return report("pending", `GitHub accepted operation ${operation}; landing not verified. Inspect its result before retrying.`);
    }
    if (result?.status === "enqueued" && lastGates.queued) return report("pending", "GitHub enqueued the root; landing not verified.");
    if (result?.status === "failed") return report("failed", `GitHub did not land the root: ${message(result.details?.message ?? "inspect the operation")}`);
    return report("unknown", "GitHub did not confirm the authorized landing. Inspect the PR and merge operation; do not retry blindly.");
  } catch (error) {
    return report(dispatched ? "unknown" : "blocked", `${message(error)}${dispatched ? "; inspect GitHub before retrying" : ""}`);
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) console.log("Usage: mise run publication:merge [--dry-run]");
    else {
      const dryRun = values["dry-run"] ?? false;
      const result = withPublicationWriter("merge", dryRun, writer => mergePublication({ dryRun, writer }));
      if (["blocked", "failed", "unknown"].includes(result.outcome)) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`publication:merge: ${message(error)}`);
    process.exitCode = 1;
  }
}
