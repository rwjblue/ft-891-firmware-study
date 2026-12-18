import { parseArgs } from "node:util";
import { mergePublication, publicationAgeGate, type PublicationMergeOptions } from "./publication-merge.ts";
import { hasStackAutoMergeRequest, list, publicationHeadHistory, queryGitHub, readMergeState } from "./publication-merge-github.ts";
import { pushBranch, signCommit, verifyPreparedLayer, writePublicationGitHub } from "./publication-prepare.ts";
import { checkPublicationRef, checkRetiredRefs, held, openPublicationPulls, publicationRef, pullUrl, readPublicationRefs, readStudyPull,
  retiredRefs, type StudyPull } from "./publication-refs.ts";
import { discoverPublicationStatus, readPublicationGitHub, type GitHubRead } from "./publication-status.ts";
import { branch, branchPin, branchPrefix, collapsedBranch, digest, main, manualAttestation, message, patches, sha, study, studyApi,
  studyId, verifyFrozenPublicationMerge, withPublicationWorkspace, type CollapseReceipt, type Cut, type PublicationRef } from "./publication-verification.ts";
import { withPublicationWriter } from "./publication-writer.ts";

const eligibilityWaitMinutes = 20;
const eligibilityPollMs = 60_000;
const sleep = (ms: number) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
const refPath = (ref: string) => `refs/heads/${ref}`;
const exactHeadSearch = (ref: string) => `${studyApi}/pulls?state=all&head=rwjblue%3A${encodeURIComponent(ref)}&per_page=100`;
const studyBranch = `${studyApi}/branches/main`;
const patchesBranch = `repos/${patches}/branches/main`;

type Options = Pick<PublicationMergeOptions, "clock" | "log" | "read" | "query" | "submit" | "writer"> & {
  dryRun?: boolean; autoMerge?: boolean; wait?: boolean;
  sleep?: (ms: number) => void;
  monotonicNow?: () => number;
  studyRemote?: string; patchesRemote?: string;
  write?: typeof writePublicationGitHub; sign?: typeof signCommit; push?: typeof pushBranch;
};

/** Manual batch replacement. Callers must share the publication writer lock. */
export function collapsePublication({ dryRun = false, autoMerge = false, wait = false, sleep: pause = sleep,
  monotonicNow = () => performance.now(), clock = () => new Date(),
  log = console.log, read = readPublicationGitHub, query = queryGitHub, submit,
  studyRemote = `https://github.com/${study}.git`, patchesRemote = `https://github.com/${patches}.git`,
  write = writePublicationGitHub, sign = signCommit, push = pushBranch, writer,
}: Options = {}) {
  if (wait && !autoMerge) throw new Error("--wait requires --auto-merge");
  let recovery = "";
  const report = <T extends { message: string }>(result: T) => { log(result.message); return result; };
  const openPulls = () => list<StudyPull>(read(openPublicationPulls, true));
  function pullIdentity(pull: StudyPull) {
    const ref = ({ ref, sha, repo }: StudyPull["head"]) => [ref, sha, repo?.id ?? null, repo?.full_name ?? null];
    return [pull.number, pull.state, pull.draft, pull.created_at, ref(pull.base), ref(pull.head), pull.labels.map(label => label.name).sort()];
  }
  const sorted = (pulls: StudyPull[]) => pulls.map(pullIdentity).sort((a, b) => Number(a[0]) - Number(b[0]));
  const parent = (head: string) => {
    const commit = read(`${studyApi}/git/commits/${head}`) as { sha: string; parents: { sha: string }[] };
    if (commit?.sha !== head || commit.parents?.length !== 1 || !sha(commit.parents[0]?.sha)) {
      throw new Error(`Expected one parent for publication ${head}`);
    }
    return commit.parents[0].sha;
  };
  const discover = (exclude = new Map<number, string>()) => discoverPublicationStatus((endpoint, paginate) => {
    const value = read(endpoint, paginate);
    return endpoint === openPublicationPulls && exclude.size ? [list<StudyPull>(value).filter(pull => {
      if (!exclude.has(pull.number)) return true;
      if (exclude.get(pull.number) !== pull.head?.sha) throw new Error(`#${pull.number} changed during collapse discovery`);
      return false;
    })] : value;
  }, { rootParent: parent });
  const complete = (status: ReturnType<typeof discover>) => {
    if (!status.published || !status.outstanding || status.blockers.length) {
      throw new Error(status.blockers.map(blocker => blocker.message).join("\n") || "Incomplete publication status");
    }
    return { ...status, published: status.published, outstanding: status.outstanding };
  };
  const liveRef = (endpoint: string, head: string) => {
    const live = read(endpoint) as { name: string; commit: { sha: string } };
    if (live?.name !== "main" || live.commit?.sha !== head) throw new Error(`${endpoint} changed; inspect publication status`);
  };
  const idle = (pull: StudyPull, queued = false) => {
    const state = readMergeState(query, pull.node_id);
    if (state.number !== pull.number || state.state !== "OPEN" || state.merged !== false || state.isDraft !== false ||
        state.headRefName !== pull.head.ref || state.headRefOid !== pull.head.sha || state.headRef?.target.oid !== pull.head.sha ||
        state.baseRefName !== pull.base.ref || state.baseRef?.target.oid !== pull.base.sha || held(pull) || pull.draft || pull.merged ||
        pull.auto_merge !== null || state.autoMergeRequest !== null || state.agentMerge?.enrollment?.enabled === true ||
        (!queued && state.isInMergeQueue !== false)) throw new Error(`#${pull.number} changed, is held, or has a merge operation`);
    if (hasStackAutoMergeRequest(query, pull.node_id)) throw new Error(`A stack-wide GitHub auto-merge request covers #${pull.number}`);
  };

  try {
    const initialPulls = openPulls();
    const refsAtStart = readPublicationRefs(read);
    const raw = discover();
    // A verified native stack is a new plan, even if its root is an earlier collapse.
    // A standalone collapse amid a competing-root report can only be resumed from its signed receipt.
    const replacements = raw.blockers.length || raw.pending.length === 1 ? initialPulls.filter(pull =>
      pull.base.ref === "main" && collapsedBranch(pull.head.ref) && (raw.blockers.length || raw.pending[0]?.number === pull.number))
      .map(pull => readStudyPull(read, pull.number)).filter(pull => pull.stack == null) : [];
    if (replacements.length > 1) throw new Error("Multiple possible collapse replacements; coordinate recovery");
    const existing = replacements.at(0);
    const initial = existing ? null : complete(raw);
    const published = raw.published;
    if (!published) throw new Error("Cannot verify live study main");
    const studyHead = published.studySha;
    const patchMain = (read(patchesBranch) as { name: string; commit: { sha: string } });
    const upstream = initial?.outstanding.to ?? patchMain?.commit?.sha;
    if (patchMain?.name !== "main" || !sha(upstream) || patchMain.commit.sha !== upstream) throw new Error("Cannot verify live patches main");

    return withPublicationWorkspace({ studyRemote, patchesRemote, mainSha: studyHead, upstream, read, log }, workspace => {
      const { candidate, git, env, firstParentIndex, descendant, signature, fetch, stage, copy, commitText } = workspace;
      const historical = (ref: string) => {
        const pin = branchPin(ref)!;
        return firstParentIndex.has(pin) && descendant(pin, published.patchSourcePin);
      };
      const noOp = () => report({ outcome: "no-op", message: "Fewer than two open verified frozen layers; nothing to replace." } as const);
      if (!existing && initial!.pending.length < 2) {
        const allowed = new Map(initialPulls.filter(pull => initial!.pending.some(layer =>
          layer.number === pull.number && layer.headSha === pull.head.sha && branchPin(pull.head.ref) === layer.patchRange?.to))
          .map(pull => [pull.head.ref, pull.head.sha]));
        for (const [ref, head] of refsAtStart) if (allowed.get(ref) !== head && !historical(ref)) {
          throw new Error(`Unaccounted publication ref ${ref}; inspect any interrupted prepare or collapse`);
        }
        return noOp();
      }

      let cut: Cut;
      let receipt: CollapseReceipt;
      let replacement = existing;
      let selected: string;
      const stopped = new Set<number>();
      if (replacement) {
        selected = branchPin(replacement.head.ref)!;
        const branchRef = publicationRef(replacement);
        const signedParent = parent(branchRef.head);
        fetch(candidate, studyRemote, refPath(branchRef.ref), branchRef.head);
        if (git(candidate, "merge-base", signedParent, studyHead) !== signedParent) throw new Error("Replacement parent is not on canonical main");
        // Do not exclude any originals from discovery before authenticating the signed plan.
        signature(branchRef.head);
        const frozen = verifyPreparedLayer(workspace, studyRemote, {
          ...branchRef, parent: signedParent, predecessor: published.patchSourcePin, selected, revision: published.revision + 1,
          createdAt: replacement.created_at,
        });
        if (!frozen.collapse) throw new Error("Missing signed collapse plan");
        receipt = frozen.collapse;
        cut = frozen;
        const replacementOnly = complete(discover(new Map(receipt.layers.map(entry => [entry.number, entry.head]))));
        if (replacementOnly.published.studySha !== studyHead || replacementOnly.pending.length !== 1 || replacementOnly.stackNumber !== null ||
            replacementOnly.pending[0].number !== replacement.number || replacementOnly.pending[0].headSha !== branchRef.head ||
            replacementOnly.pending[0].revision !== published.revision + 1) throw new Error("Unexpected replacement publication or competing work");
        for (const entry of receipt.layers) {
          const pull = checkPublicationRef(read, refsAtStart, entry);
          if (pull.state === "closed" && pull.merged === false) stopped.add(entry.number);
        }
        if (stopped.size < receipt.layers.length && signedParent !== studyHead) {
          throw new Error("Study main advanced during replacement; do not close the remaining layers");
        }
      } else {
        const { pending, stackNumber } = initial!;
        if (stackNumber === null) throw new Error("Collapse requires one verified native stack");
        const layers: PublicationRef[] = [];
        const inherited: PublicationRef[] = [];
        let predecessorCut: Cut | undefined;
        for (const layer of pending) {
          const pull = readStudyPull(read, layer.number);
          const range = layer.patchRange!;
          if (pull.state !== "open" || pull.created_at !== layer.createdAt || pull.head.sha !== layer.headSha ||
              pull.base.ref !== layer.base || pull.base.sha !== layer.baseSha || branchPin(pull.head.ref) !== range.to ||
              range.from === range.to || pull.stack?.number !== stackNumber || pull.merged) throw new Error(`#${layer.number} is not the verified frozen layer`);
          idle(pull);
          const entry = publicationRef(pull);
          checkPublicationRef(read, refsAtStart, entry);
          const base = layers.at(-1)?.head ?? parent(entry.head);
          if (layers.length === 0 && git(candidate, "merge-base", base, studyHead) !== base) {
            throw new Error("Original root parent is not on canonical main");
          }
          if ((!layers.length && (range.from !== published.patchSourcePin || layer.revision !== published.revision + 1)) ||
              (layers.length && base !== layer.baseSha)) throw new Error("Live study main no longer has the expected distribution and pins");
          const frozen = verifyPreparedLayer(workspace, studyRemote, { ...entry, parent: base, predecessor: range.from,
            selected: range.to, revision: layer.revision!, createdAt: pull.created_at });
          if (predecessorCut && predecessorCut.cutoff >= frozen.cutoff) throw new Error("Frozen cutoffs are not strictly increasing");
          if (frozen.collapse) inherited.push(...retiredRefs(frozen.collapse));
          predecessorCut = frozen;
          layers.push(entry);
        }
        const top = predecessorCut!;
        selected = top.selected;
        if (top.routine && selected !== top.routine.cutoffTip) {
          throw new Error("Cannot collapse a truncated routine top: its selected pin is before the full frozen cutoff. " +
            "Leave the stack intact for normal layer-by-layer review and landing.");
        }
        receipt = { stack: stackNumber, layers, inherited };
        // Collapse attests the manual replacement, never routine eligibility across the combined range.
        cut = { day: top.day, cutoff: top.cutoff, upstream: top.upstream, selected, collapse: receipt };
      }
      const name = branch(selected, true);
      const originalNumbers = new Set(receipt.layers.map(entry => entry.number));
      const unrelated = initialPulls.filter(pull => !originalNumbers.has(pull.number) && pull.number !== existing?.number);
      const provenance = new Map(retiredRefs(receipt).map(entry => [entry.ref, entry.head]));
      if (provenance.size !== retiredRefs(receipt).length || provenance.has(name)) throw new Error("Duplicate collapse provenance ref");
      const sameAsInitial = new Map(initialPulls.map(pull => [pull.number, digest(pullIdentity(pull))]));
      const linked = (number: number) => `Superseded by the combined firmware publication #${number}. Review the combined diff there; no review evidence carries over.`;
      const hasLink = (number: number, replacementNumber: number) => list<{ body: string }>(
        read(`${studyApi}/issues/${number}/comments?per_page=100`, true)).some(comment => comment.body === linked(replacementNumber));

      function guard(pushedHead?: string) {
        const repo = read(studyApi) as { id: number; full_name: string; default_branch: string };
        if (repo?.id !== studyId || repo.full_name !== study || repo.default_branch !== "main") throw new Error("Unverified canonical study repository");
        const actualRefs = readPublicationRefs(read);
        const expectedRefs = new Map(refsAtStart);
        if (pushedHead) expectedRefs.set(name, pushedHead);
        if (actualRefs.size !== expectedRefs.size || [...actualRefs].some(([ref, head]) => expectedRefs.get(ref) !== head)) {
          throw new Error(`Publication refs changed; inspect ${name} and the exact open PRs`);
        }
        for (const [ref, head] of actualRefs) {
          if (provenance.get(ref) !== head && !(ref === name && head === pushedHead) && !historical(ref)) {
            throw new Error(`Unaccounted publication ref ${ref} at ${head}; inspect interrupted preparation or collapse`);
          }
        }
        const remote = git(candidate, "ls-remote", "--refs", "--", studyRemote, main, `refs/heads/${branchPrefix}*`).split("\n");
        const exact = [`${studyHead}\t${main}`, ...[...actualRefs].map(([ref, head]) => `${head}\t${refPath(ref)}`)];
        if (digest(remote.sort()) !== digest(exact.sort())) throw new Error("GitHub and Git study refs disagree");
        checkRetiredRefs(read, actualRefs, receipt.inherited);
        const seen = openPulls();
        const currentUnrelated = seen.filter(pull => !originalNumbers.has(pull.number) && pull.number !== replacement?.number);
        if (digest(sorted(currentUnrelated)) !== digest(sorted(unrelated)) || currentUnrelated.some(pull =>
            provenance.has(pull.base.ref) || provenance.has(pull.head.ref) || pull.base.ref === name || pull.head.ref === name)) {
          throw new Error("Open or dependent work changed; do not replace this stack");
        }
        const originals = receipt.layers.map((entry, i) => {
          const pull = checkPublicationRef(read, actualRefs, entry);
          const lower = receipt.layers[i - 1];
          if (pull.base.ref !== (lower?.ref ?? "main") || (lower && pull.base.sha !== lower.head) || pull.merged) {
            throw new Error(`Original PR #${entry.number} base or state changed`);
          }
          if (stopped.has(entry.number)) {
            if (pull.state !== "closed" || seen.some(item => item.number === entry.number) || !replacement || !hasLink(entry.number, replacement.number)) {
              throw new Error(`Cannot confirm closure and cross-link for original #${entry.number}`);
            }
          } else {
            if (stopped.size && receipt.layers.slice(i + 1).filter(item => stopped.has(item.number)).length !== stopped.size) {
              throw new Error("Original layers were not closed top-down");
            }
            if (pull.state !== "open" || (!lower && pull.base.sha !== studyHead) ||
                digest(pullIdentity(pull)) !== sameAsInitial.get(pull.number) || !seen.some(item => digest(pullIdentity(item)) === digest(pullIdentity(pull)))) {
              throw new Error(`Original PR #${entry.number} changed`);
            }
            idle(pull);
          }
          return pull;
        });
        const active = originals.filter(pull => !stopped.has(pull.number));
        if (active.length === 1 && active[0].stack == null && stopped.size && digest(read(`${studyApi}/stacks?pull_request=${active[0].number}`)) === "[]") {
          // GitHub can dissolve a one-member remainder after upper layers close.
        } else if (active.length) {
          const stack = read(`${studyApi}/stacks/${receipt.stack}`) as { number: number; open: boolean; base: { ref: string };
            pull_requests: { number: number; state: string; merged_at: string | null; head: { ref: string; sha: string }; draft: boolean }[] };
          if (stack?.number !== receipt.stack || stack.open !== true || stack.base?.ref !== "main" || !Array.isArray(stack.pull_requests) ||
              new Set(stack.pull_requests.map(member => member.number)).size !== stack.pull_requests.length ||
              digest(stack.pull_requests.filter(member => member.state === "open").map(member => member.number)) !== digest(active.map(pull => pull.number)) ||
              stack.pull_requests.some((member, i) => {
                const original = originals.find(pull => pull.number === member.number);
                if (!original) return member.state !== "closed" || !Number.isFinite(Date.parse(member.merged_at ?? "")) ||
                  stack.pull_requests.slice(0, i).some(item => originalNumbers.has(item.number));
                return member.state !== original.state || member.merged_at !== null || member.head?.ref !== original.head.ref ||
                  member.head?.sha !== original.head.sha || member.draft !== original.draft || (original.state === "open" &&
                  (original.stack?.number !== receipt.stack || original.stack.position !== i + 1 || original.stack.size !== stack.pull_requests.length));
              })) throw new Error("Original native stack membership changed");
        }
        const exactPulls = list<StudyPull>(read(exactHeadSearch(name), true));
        if (replacement) {
          const pull = checkPublicationRef(read, actualRefs, publicationRef(replacement));
          if (pull.state !== "open" || pull.created_at !== replacement.created_at || pull.base.ref !== "main" || pull.base.sha !== studyHead ||
              pull.stack != null || digest(read(`${studyApi}/stacks?pull_request=${pull.number}`)) !== "[]" ||
              exactPulls.length !== 1 || digest(pullIdentity(exactPulls[0])) !== digest(pullIdentity(pull)) ||
              !seen.some(item => digest(pullIdentity(item)) === digest(pullIdentity(pull)))) throw new Error("Replacement PR drifted or is not standalone");
          idle(pull, active.length === 0 && autoMerge && !!existing);
          if (publicationHeadHistory(query, pull.node_id, pull.head.sha, pull.created_at).length !== 1) {
            throw new Error("Collapse replacement was rewritten; use publication status and coordinate recovery");
          }
        } else if (exactPulls.length) throw new Error(`A PR already exists for ${name}; inspect recovery before writing`);
        liveRef(studyBranch, studyHead);
        liveRef(patchesBranch, upstream);
      }

      const links = receipt.layers.map(layer => `#${layer.number}`).join(", ");
      if (!replacement) {
        guard();
        const staged = stage(studyHead, published.patchSourcePin, cut);
        const tree = staged.tree;
        if (!tree || !staged.batch.snapshot) return report({ outcome: "no-op", message: "No net distribution change; originals and both pins remain unchanged." } as const);
        if (staged.batch.snapshot.revision !== published.revision + 1) throw new Error("Expected exactly the next immutable distribution");
        const generated = copy(published.patchSourcePin, cut, staged.batch, clock());
        const body = generated.pr.body + `\nReplaces ${links} with one distribution from study main through the top layer's frozen patch pin. ` +
          `Do not merge while the original PRs are open. Frozen at New York midnight (${cut.cutoff}, exclusive). ` +
          `Age above is an estimate; the gate starts at this PR's GitHub creation time, not the originals'.\n\n` +
          `Review and verify this combined diff anew using [Publishing a mod](https://github.com/${study}/blob/main/docs/publishing-mods.md). ` +
          `After completing the manual and private checks, the study owner must submit a commit-bound **Comment** review with exactly: ` +
          `\`${manualAttestation}\` No old attestation or review is reused. This is not permission to deploy or use a radio.\n`;
        if (Buffer.byteLength(body) > 65_536) throw new Error("Replacement PR copy exceeds GitHub's body limit");
        guard();
        if (dryRun) {
          log(`Would create ${name} → main @ ${studyHead} and, after verifying it, close ${links} top-down. Original refs stay.\n${generated.pr.title}\n\n${body}`);
          return report({ outcome: "dry-run", message: autoMerge ? "No age waiver can submit without fresh replacement evidence." : "No writes attempted." } as const);
        }
        const text = commitText(generated, cut);
        const head = sign(candidate, tree, studyHead, text, env);
        if (!sha(head) || !/^gpgsig /m.test(git(candidate, "cat-file", "-p", head))) {
          throw new Error("signing-required: no signed collapse commit; no publication branch or PR write was attempted");
        }
        if (git(candidate, "rev-list", "--parents", "-n1", head) !== `${head} ${studyHead}` ||
            git(candidate, "rev-parse", `${head}^{tree}`) !== tree || git(candidate, "show", "-s", "--format=%B", head) !== text.trimEnd()) {
          throw new Error("Signed commit did not match the generated collapse; no publication branch or PR write was attempted");
        }
        guard();
        recovery = `Inspect ${name} at ${head} and its exact-head PR before resuming. Do not retry an uncertain write blindly.`;
        writer?.requireRecovery();
        push(candidate, studyRemote, head, refPath(name), env);
        signature(head);
        guard(head);
        const created = write(`${studyApi}/pulls`, { head: name, base: "main", draft: false, title: generated.pr.title, body }) as StudyPull;
        if (!positive(created?.number) || originalNumbers.has(created.number)) throw new Error("Unverified replacement create response");
        replacement = readStudyPull(read, created.number);
        if (replacement.head.sha !== head || replacement.head.ref !== name || replacement.created_at !== created.created_at) {
          throw new Error("Replacement PR was not created at the signed candidate head");
        }
      }
      const replacementRef = publicationRef(replacement);
      recovery = `Inspect replacement ${pullUrl(replacement.number)} at ${replacementRef.head} and the original PRs ${links} before resuming.`;
      guard(replacementRef.head);
      if (dryRun && stopped.size !== receipt.layers.length) {
        return report({ outcome: "dry-run", message: `Would finish closing the verified originals below #${replacement.number}; no writes attempted.` } as const);
      }
      for (const entry of receipt.layers.slice().reverse()) {
        if (stopped.has(entry.number)) continue;
        if (!hasLink(entry.number, replacement.number)) {
          guard(replacementRef.head);
          writer?.requireRecovery();
          write(`${studyApi}/issues/${entry.number}/comments`, { body: linked(replacement.number) });
          if (!hasLink(entry.number, replacement.number)) throw new Error(`Cross-link on #${entry.number} not confirmed; no closure attempted`);
        }
        guard(replacementRef.head);
        writer?.requireRecovery();
        write(`${studyApi}/pulls/${entry.number}`, { state: "closed" }, "PATCH");
        stopped.add(entry.number);
        guard(replacementRef.head);
      }
      const final = complete(discover());
      if (final.published.studySha !== studyHead || final.pending.length !== 1 || final.pending[0].number !== replacement.number ||
          final.pending[0].headSha !== replacementRef.head || final.stackNumber !== null) throw new Error("Final standalone replacement not verified");
      writer?.confirmSettled();
      const url = pullUrl(replacement.number);
      const exact = { number: replacement.number, head: replacementRef.head };
      const opened = report({ outcome: "open", message: `${url} at ${replacementRef.head}; ${links} closed unmerged. ` +
        `Earliest ordinary age-based merge: ${publicationAgeGate(replacement.created_at, clock(), false).eligibleAt}.`,
        replacement: exact } as const);
      if (!autoMerge) return opened;

      const deadline = monotonicNow() + eligibilityWaitMinutes * 60_000;
      let announced = false;
      // A waiting result has not submitted anything. All write outcomes, including
      // uncertain responses and accepted operations still pending, return immediately.
      for (;;) {
        const merged = mergePublication({ replacement: { ...exact, base: studyHead, upstream }, dryRun, clock, log, read, query, submit, writer,
          verify: (input, options) => verifyFrozenPublicationMerge(input, { ...options, studyRemote, patchesRemote }),
          wait: () => pause(wait ? 10_000 : 1000) });
        if (merged.outcome !== "waiting" || !wait || dryRun) return merged;
        if (!announced) {
          log(`Waiting up to ${eligibilityWaitMinutes} minutes for eligibility on ${url}. Complete any verification requested above while waiting.`);
          announced = true;
        }
        const remaining = deadline - monotonicNow();
        if (remaining > 0) pause(Math.min(eligibilityPollMs, remaining));
        if (monotonicNow() < deadline) {
          guard(replacementRef.head);
          if (monotonicNow() < deadline) continue;
        }
        return report({ ...merged, outcome: "timeout", message: `Timed out waiting for eligibility on ${url} after ${eligibilityWaitMinutes} minutes. ` +
          `No merge was submitted. Resolve the pending checks or reviews above, then rerun with --auto-merge.` } as const);
      }
    });
  } catch (error) {
    throw new Error([message(error), recovery].filter(Boolean).join("\n"));
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, "auto-merge": { type: "boolean" },
      wait: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) console.log("Usage: mise run publication:collapse [--dry-run] [--auto-merge] [--wait]\n" +
      `  --wait  With --auto-merge, poll pending eligibility about once a minute for up to ${eligibilityWaitMinutes} minutes.`);
    else {
      const dryRun = values["dry-run"] ?? false;
      // Reject invalid arguments before claiming the remote ref.
      if (values.wait && !values["auto-merge"]) throw new Error("--wait requires --auto-merge");
      const result = withPublicationWriter("collapse", dryRun,
        writer => collapsePublication({ dryRun, autoMerge: values["auto-merge"], wait: values.wait, writer }));
      if (["blocked", "hold", "failed", "unknown", "timeout"].includes(result.outcome)) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`publication:collapse: ${message(error)}`);
    process.exitCode = 1;
  }
}
