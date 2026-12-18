import { homedir, tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { logRoutineIntegrations } from "./publication-integration.ts";
import { discoverPublicationStatus, readPublicationGitHub, type GitHubRead } from "./publication-status.ts";
import { checkCompetingPublications } from "./update-web-patches.ts";

import { branch, branchPin, branchPrefix, command, digest, holdLabel, main, manualAttestation, message, parseReceipt, patches, publicationCutoff,
  sha, sourceRoot, study, studyApi, withPublicationWorkspace, type CommandEnv, type Cut, type PublicationRef, type PublicationWorkspace } from "./publication-verification.ts";
import { checkRetiredRefs, retiredRefs } from "./publication-refs.ts";
import { readPublicationAppGitHub, stageAppPublicationBranch, writePublicationAppGitHub } from "./publication-prepare-app.ts";
import { withPublicationWriter, type PublicationWriteGuard } from "./publication-writer.ts";

export { publicationCutoff, selectFrozenPatch } from "./publication-verification.ts";

const openPulls = `${studyApi}/pulls?state=open&per_page=100`;
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

type Layer = { number: number; headSha: string; base: string; baseSha: string };
type Ref = { ref: string; sha: string; repo: { id: number; full_name: string } };
type Pull = { number: number; state: string; draft: boolean; html_url: string; created_at: string;
  base: Ref; head: Ref; stack?: { number: number; position: number; size: number } | null };
type Stack = { number: number; open: boolean; base: { ref: string; sha?: string | null };
  pull_requests: { number: number; state: string; draft: boolean; merged_at: string | null;
    head: Pick<Ref, "ref" | "sha"> }[] };
type Write = (endpoint: string, fields: object) => unknown;

export function signCommit(repository: string, tree: string, parent: string, body: string, env: CommandEnv) {
  try {
    return command(repository, { ...env, HOME: homedir(), TMPDIR: tmpdir(),
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      GNUPGHOME: process.env.GNUPGHOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    }, "git", ["-c", "core.hooksPath=/dev/null", "commit-tree", "-S", tree, "-p", parent], body).output;
  } catch (error) {
    throw new Error(`signing-required: ${message(error)}; no publication branch or PR write was attempted`);
  }
}

export function pushBranch(repository: string, remote: string, head: string, ref: string, env: CommandEnv) {
  // Empty expected value is create-only CAS, never permission to overwrite a ref.
  command(repository, { ...env, HOME: homedir(), XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_HOST: "github.com", GH_PROMPT_DISABLED: "1",
  }, "git", ["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=!gh auth git-credential",
    "push", "--no-follow-tags", `--force-with-lease=${ref}:`, "--", remote, `${head}:${ref}`]);
}

export function writePublicationGitHub(endpoint: string, fields: object, method: "POST" | "PATCH" = "POST") {
  return JSON.parse(command(sourceRoot, { ...process.env, GH_PROMPT_DISABLED: "1" }, "gh", ["api", "--hostname", "github.com",
    "--method", method, "-H", "X-GitHub-Api-Version: 2026-03-10", "--input", "-", endpoint], digest(fields)).output) as unknown;
}

export function verifyPreparedLayer(workspace: PublicationWorkspace, studyRemote: string, layer: {
  number: number; head: string; ref: string; parent: string; predecessor: string; selected: string; revision: number; createdAt: string;
}) {
  const { candidate, git, fetch, signature, stage, copy, commitText } = workspace;
  fetch(candidate, studyRemote, `refs/heads/${layer.ref}`, layer.head);
  signature(layer.head);
  if (git(candidate, "rev-list", "--parents", "-n1", layer.head, "--") !== `${layer.head} ${layer.parent}`) {
    throw new Error(`#${layer.number} does not have the one expected parent`);
  }
  const body = git(candidate, "show", "-s", "--format=%B", layer.head, "--");
  const cut = parseReceipt(body, layer.selected, layer.ref);
  if (Date.parse(cut.cutoff) > Date.parse(layer.createdAt) ||
      !workspace.selects(cut, { sha: layer.parent, pin: layer.predecessor, revision: layer.revision - 1 })) {
    throw new Error(`#${layer.number} has an invalid frozen pin or receipt`);
  }
  const verified = stage(layer.parent, layer.predecessor, cut);
  if (verified.batch.snapshot?.revision !== layer.revision || verified.tree !== git(candidate, "rev-parse", `${layer.head}^{tree}`) ||
      body !== commitText(copy(layer.predecessor, cut, verified.batch, new Date(layer.createdAt)), cut).trimEnd()) {
    throw new Error(`#${layer.number} differs from the generated frozen publication`);
  }
  return cut;
}

function pullMatches(pull: Pull, expected: Layer, headRef: string) {
  return pull?.number === expected.number && positive(pull.number) && pull.state === "open" && pull.draft === false &&
    pull.html_url === `https://github.com/${study}/pull/${pull.number}` && Number.isFinite(Date.parse(pull.created_at)) &&
    pull.base?.ref === expected.base && pull.base.sha === expected.baseSha &&
    pull.head?.ref === headRef && pull.head.sha === expected.headSha &&
    pull.base.repo?.full_name === study && pull.head.repo?.full_name === study &&
    positive(pull.base.repo.id) && pull.base.repo.id === pull.head.repo.id;
}

function readStack(value: unknown, mainSha: string): Stack {
  const stack = value as Stack;
  if (!positive(stack?.number) || stack.open !== true || stack.base?.ref !== "main" ||
      (stack.base.sha != null && stack.base.sha !== mainSha) || !Array.isArray(stack.pull_requests) ||
      !stack.pull_requests.length || !stack.pull_requests.every(member => positive(member?.number) &&
        typeof member.draft === "boolean" && sha(member.head?.sha) && typeof member.head.ref === "string" &&
        (member.state === "open" ? member.merged_at === null :
          member.state === "closed" && typeof member.merged_at === "string" && Number.isFinite(Date.parse(member.merged_at)))) ||
      new Set(stack.pull_requests.map(member => member.number)).size !== stack.pull_requests.length) {
    throw new Error("Malformed or unrelated native GitHub stack");
  }
  const { number, open, base, pull_requests } = stack;
  return { number, open, base: { ref: base.ref, sha: base.sha ?? null }, pull_requests: pull_requests.map(member => ({
    number: member.number, state: member.state, draft: member.draft, merged_at: member.merged_at,
    head: { ref: member.head.ref, sha: member.head.sha },
  })) };
}

export interface PublicationPrepareOptions {
  dryRun?: boolean;
  clock?: () => Date;
  log?: (line: string) => void;
  read?: GitHubRead;
  write?: Write;
  studyRemote?: string;
  patchesRemote?: string;
  sign?: typeof signCommit;
  push?: typeof pushBranch;
  writer?: PublicationWriteGuard;
  branchBackend?: "github-app";
  selection?: "routine";
}

export function preparePublication({ dryRun = false, clock = () => new Date(), log = console.log, branchBackend, selection,
  read = branchBackend === "github-app" && !dryRun ? readPublicationAppGitHub : readPublicationGitHub,
  write = branchBackend === "github-app" && !dryRun ? writePublicationAppGitHub : writePublicationGitHub,
  studyRemote = `https://github.com/${study}.git`, patchesRemote = `https://github.com/${patches}.git`,
  sign = signCommit, push = pushBranch, writer }: PublicationPrepareOptions = {}) {
  const appWrite = branchBackend === "github-app" && !dryRun;
  if (selection !== undefined && selection !== "routine") throw new Error("Unexpected publication selection mode");
  if (appWrite && !writer) throw new Error("GitHub App publication requires the publication writer claim");
  if (selection === "routine" && !dryRun && !writer) throw new Error("Routine publication requires the publication writer claim");
  const cutoff = publicationCutoff(clock());
  function observe(hidden?: Pull) {
    const reader: GitHubRead = (endpoint, paginate) => {
      const result = read(endpoint, paginate);
      if (endpoint !== openPulls || !hidden) return result;
      const pages = result as Pull[][];
      const hits = pages.flat().filter(pull => pull.number === hidden.number);
      if (hits.length !== 1 || hits[0].head?.sha !== hidden.head.sha || hits[0].base?.sha !== hidden.base.sha ||
          hits[0].base?.ref !== hidden.base.ref || hits[0].head?.ref !== hidden.head.ref) {
        throw new Error("New publication PR changed or is not yet visible");
      }
      return pages.map(page => page.filter(pull => pull.number !== hidden.number));
    };
    const status = discoverPublicationStatus(reader);
    if (!status.published || !status.outstanding || status.blockers.length) {
      throw new Error(status.blockers.map(blocker => `${blocker.pullRequest ? `#${blocker.pullRequest}: ` : ""}${blocker.message}`)
        .join("\n") || "Publication status is incomplete");
    }
    const stack = status.stackNumber === null ? null : readStack(read(`${studyApi}/stacks/${status.stackNumber}`), status.published.studySha);
    if (stack && (stack.number !== status.stackNumber || digest(stack.pull_requests.filter(member => member.state === "open")
      .map(member => [member.number, member.head.sha])) !== digest(status.pending.map(layer => [layer.number, layer.headSha])))) {
      throw new Error("Stack membership changed during discovery");
    }
    return { ...status, published: status.published, outstanding: status.outstanding, stack };
  }
  const initial = observe();
  let recovery = "";
  const mainSha = initial.published.studySha;
  const upstream = initial.outstanding.to;
  function prepare(workspace: PublicationWorkspace) {
    const { temp, candidate, source, env, git, firstParentIndex, descendant, signature, stage, copy, commitText } = workspace;
    const verified = new Map<number, string>();
    const verifiedRefs = new Map<string, string>();
    const retired: PublicationRef[] = [];
    const base = { branch: "main", sha: mainSha, pin: initial.published.patchSourcePin, revision: initial.published.revision };
    let lastCutoff = "";
    for (const layer of initial.pending) {
      const range = layer.patchRange;
      if (!range || range.from !== base.pin || layer.base !== base.branch || layer.baseSha !== base.sha ||
          layer.revision !== base.revision + 1 || range.to === range.from) {
        throw new Error(`#${layer.number} is not a related frozen automation layer`);
      }
      const pull = read(`${studyApi}/pulls/${layer.number}`) as Pull;
      const headRef = pull?.head?.ref;
      if (branchPin(headRef) !== range.to || !pullMatches(pull, layer, headRef)) throw new Error(`#${layer.number} is not an exact automation PR`);
      const cut = verifyPreparedLayer(workspace, studyRemote, { number: layer.number, head: layer.headSha, ref: headRef,
        parent: base.sha, predecessor: base.pin, selected: range.to, revision: layer.revision!, createdAt: pull.created_at });
      if (cut.cutoff <= lastCutoff || cut.cutoff > cutoff.cutoff) throw new Error(`#${layer.number} has an out-of-order frozen pin`);
      if (cut.collapse) retired.push(...retiredRefs(cut.collapse));
      verified.set(layer.number, layer.headSha);
      verifiedRefs.set(`refs/heads/${headRef}`, layer.headSha);
      Object.assign(base, { branch: headRef, sha: layer.headSha, pin: range.to, revision: layer.revision });
      lastCutoff = cut.cutoff;
      log(`Verified #${layer.number}: ${headRef}; age eligible ${layer.earliestAgeDate}${layer.publicationHold ? `; ${holdLabel}` : ""}`);
    }
    const remoteRefs = () => {
      const listed = git(candidate, "ls-remote", "--refs", "--", studyRemote, main, `refs/heads/${branchPrefix}*`);
      const refs = new Map<string, string>();
      for (const line of listed.split("\n")) {
        const [head, ref] = line.split("\t");
        if (!sha(head) || (ref !== main && (!ref?.startsWith("refs/heads/") || !branchPin(ref.slice("refs/heads/".length)))) || refs.has(ref)) {
          throw new Error("Unverified publication refs from study remote");
        }
        refs.set(ref, head);
      }
      return refs;
    };
    const validateRefs = (created?: { ref: string; head: string }) => {
      if (git(source, "ls-remote", "--refs", "--", patchesRemote, main) !== `${upstream}\t${main}`) {
        throw new Error("Patches main changed during preparation; rerun");
      }
      const refs = remoteRefs();
      if (refs.get(main) !== mainSha) throw new Error("Study main changed during preparation; rerun");
      for (const [ref, head] of verifiedRefs) if (refs.get(ref) !== head) throw new Error(`Publication ref ${ref} changed`);
      checkRetiredRefs(read, new Map([...refs].map(([ref, head]) => [ref.slice("refs/heads/".length), head])), retired);
      if (created && refs.get(created.ref) !== created.head) throw new Error("New publication ref changed or is not yet visible");
      for (const [ref, head] of refs) {
        if (ref === main || (ref === created?.ref && head === created.head) || verifiedRefs.get(ref) === head ||
            retired.some(entry => ref === `refs/heads/${entry.ref}` && head === entry.head)) continue;
        const pin = branchPin(ref.slice("refs/heads/".length))!;
        if (!firstParentIndex.has(pin) || !descendant(pin, initial.published.patchSourcePin)) {
          throw new Error(`Unaccounted publication branch ${ref} at ${head}; see manual recovery`);
        }
      }
    };
    validateRefs();
    const cutoffTip = workspace.select(cutoff.cutoff);
    log(`New York batch ${cutoff.day}; cutoff ${cutoff.cutoff} (exclusive); frozen patches main ${cutoffTip ?? "none"}`);
    const assessment = dryRun || selection === "routine" ? logRoutineIntegrations(workspace, base, cutoffTip, log, selection) : null;
    if (selection === "routine" && (!assessment || !firstParentIndex.has(base.pin) || assessment.waiting?.blocker.unreadable)) {
      throw new Error("Cannot verify the routine integration window or predecessor enrollment");
    }
    if (cutoffTip === null || descendant(cutoffTip, base.pin)) {
      log("No publication needed: no new frozen patch commit beyond the published or prepared pin.");
      return { outcome: "no-op" } as const;
    }
    const selected = selection === "routine" ? assessment?.selected : cutoffTip;
    if (!selected) {
      log("No publication needed: no eligible routine prefix; pins have not moved.");
      return { outcome: "no-op" } as const;
    }
    if (!descendant(base.pin, selected) || cutoff.cutoff <= lastCutoff) {
      throw new Error("Frozen cutoff and predecessor disagree; will not move an existing pin");
    }
    const frozen = { ...cutoff, selected, upstream };
    const cut: Cut = selection === "routine" ? { ...frozen, routine: { version: 1, predecessor: base.pin, cutoffTip, selected } } : frozen;
    const waiting = assessment?.waiting;
    const routineSummary = cut.routine ? `Routine selection ends at ${selected}; assessed cutoff tip: ${cutoffTip}. ` +
      (waiting ? `Waiting: ${waiting.count} integration(s) starting at ${waiting.from}; not assessed past the first blocker.` :
        "No integrations waiting within this cutoff.") : "";
    if (routineSummary) log(routineSummary);
    const { batch, tree } = stage(base.sha, base.pin, cut);
    if (!tree || !batch.snapshot) {
      log("No publication needed: frozen firmware inputs are unchanged; pins have not moved. Review integration messages above.");
      return { outcome: "no-op" } as const;
    }
    if (batch.snapshot.revision !== base.revision + 1) throw new Error("Candidate does not append the expected distribution revision");
    const name = branch(selected);
    const ref = `refs/heads/${name}`;
    const last = initial.pending.at(-1);
    const readHeadPulls = () => {
      const rows = read(`${studyApi}/pulls?state=all&head=rwjblue%3A${encodeURIComponent(name)}&per_page=100`, true) as unknown[][];
      if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray)) throw new Error("Unverified exact-head PR search");
      return rows.flat();
    };
    const assertFresh = (created?: { ref: string; head: string }, hidden?: Pull) => {
      if (digest(observe(hidden)) !== digest(initial)) throw new Error("Publication inputs or PRs changed during preparation; rerun");
      // The manual guard stays strict. Only exact heads proven by reconstruction may be exempt here.
      const exemptions = new Map(verified);
      if (hidden) exemptions.set(hidden.number, hidden.head.sha);
      checkCompetingPublications(temp, endpoint => read(endpoint, true) as object[][], exemptions);
      validateRefs(created);
    };
    const verifyMissing = () => {
      if (readHeadPulls().length) throw new Error(`A PR already exists for ${name}; see manual recovery`);
    };
    const plan = copy(base.pin, cut, batch, clock());
    const held = initial.pending.filter(layer => layer.publicationHold).map(layer => `#${layer.number}`);
    const prBody = (rendered: ReturnType<typeof copy>) => rendered.pr.body +
      (routineSummary ? `\n${routineSummary}\n` : "") + `\nFrozen at New York midnight (${cut.cutoff}, exclusive). ` +
      `Age above is an estimate; the actual gate is 168 hours after GitHub creates this PR.\n\n` +
      (last ? `Depends on #${last.number} in the native publication stack.${held.length ? ` Held below by ${held.join(", ")}.` : ""}\n\n` : "") +
      "Before landing: review unbundled changes, operator note association, guides, simulator, presets and action registry; " +
      "run the full build/browser pass and private local WASM checks in [Publishing a mod](https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md). " +
      "After completing the guide, the study owner submits a **Comment** review from **Files changed** on this head with exactly: " +
      `\`${manualAttestation}\` Do not include private data. ` +
      "Preparation is not review, CI approval, a deployment, or permission to use a radio.\n";
    const checkedBody = (rendered: ReturnType<typeof copy>) => {
      const body = prBody(rendered);
      if (Buffer.byteLength(body) > 65_536) throw new Error("Publication body exceeds GitHub's limit");
      return body;
    };
    checkedBody(plan);
    const baseDescription = `${base.branch} @ ${base.sha}`;
    log(`${dryRun ? "Would prepare" : "Preparing"} distribution ${batch.snapshot.revision}: ${name} → ${baseDescription}` +
      (last ? ` (${initial.stack ? `extend stack #${initial.stack.number}` : `start stack with #${last.number}`})` : " (standalone root)"));
    assertFresh();
    verifyMissing();
    if (dryRun) {
      log(`${plan.pr.title}\n\n${checkedBody(plan)}`);
      return { outcome: "dry-run", branch: name, base: baseDescription } as const;
    }

    const text = commitText(plan, cut);
    let appBranch: ReturnType<typeof stageAppPublicationBranch> | undefined;
    if (appWrite && writer) {
      recovery = "GitHub may have received unreferenced objects, but no publication branch or PR write was attempted.";
      appBranch = stageAppPublicationBranch(workspace, { tree, parent: base.sha, body: text, cut,
        revision: batch.snapshot.revision, outputs: batch.outputs, read, write, writer });
      recovery = "";
    }
    const head = appBranch?.head ?? sign(candidate, tree, base.sha, text, env);
    if (!appBranch && (!sha(head) || !/^gpgsig /m.test(git(candidate, "cat-file", "-p", head)))) {
      throw new Error("signing-required: no signed candidate commit; no publication branch or PR write was attempted");
    }
    if (!appBranch && cut.routine && (git(candidate, "rev-list", "--parents", "-n1", head) !== `${head} ${base.sha}` ||
        git(candidate, "rev-parse", `${head}^{tree}`) !== tree || git(candidate, "show", "-s", "--format=%B", head) !== text.trimEnd())) {
      throw new Error("Signed commit did not match the generated routine candidate; no publication branch or PR write was attempted");
    }
    assertFresh();
    verifyMissing();
    recovery = `Check ${ref} at ${head} and its exact-head PR before retrying; see manual recovery.`;
    if (appBranch) appBranch.create();
    else {
      writer?.requireRecovery();
      push(candidate, studyRemote, head, ref, env);
    }
    const created = { ref, head };
    signature(head);
    assertFresh(created);
    verifyMissing();
    const currentCopy = copy(base.pin, cut, batch, clock());
    const body = checkedBody(currentCopy);
    const pr = write(`${studyApi}/pulls`, { head: name, base: base.branch, title: currentCopy.pr.title, body, draft: false }) as Pull;
    const expected = { number: pr?.number, headSha: head, base: base.branch, baseSha: base.sha };
    if (!pullMatches(pr, expected, name) || pr.stack != null) throw new Error("Unexpected new pull request response");
    const getPull = () => {
      const live = read(`${studyApi}/pulls/${expected.number}`) as Pull;
      if (!pullMatches(live, expected, name) || live.created_at !== pr.created_at) throw new Error("New publication PR changed");
      return live;
    };
    const requireUnlinked = () => {
      const live = getPull();
      const membership = read(`${studyApi}/stacks?pull_request=${expected.number}`);
      if (live.stack != null || !Array.isArray(membership) || membership.length !== 0) throw new Error("Unexpected new PR stack membership");
      return live;
    };
    const unlinked = requireUnlinked();
    let linkedNumber: number | null = null;
    if (last) {
      recovery = `PR ${pr.html_url} may not be linked. Do not create another PR; see manual recovery.`;
      assertFresh(created, unlinked);
      requireUnlinked();
      const stack = initial.stack;
      const linked = readStack(write(stack ? `${studyApi}/stacks/${stack.number}/add` : `${studyApi}/stacks`,
        { pull_requests: stack ? [expected.number] : [last.number, expected.number] }), mainSha);
      const members = [...(stack?.pull_requests.map(member => member.number) ?? [last.number]), expected.number];
      if ((stack && stack.number !== linked.number) || digest(linked.pull_requests.map(member => member.number)) !== digest(members)) {
        throw new Error("Native stack write returned unexpected ordered membership");
      }
      const live = readStack(read(`${studyApi}/stacks/${linked.number}`), mainSha);
      if (digest(live) !== digest(linked)) throw new Error("Native stack readback did not match the write");
      linkedNumber = linked.number;
    }
    const final = observe();
    const live = getPull();
    if (final.published.studySha !== mainSha || digest(final.pending.map(layer => [layer.number, layer.baseSha, layer.headSha])) !==
        digest([...initial.pending, expected].map(layer => [layer.number, layer.baseSha, layer.headSha])) ||
        final.pending.at(-1)?.revision !== batch.snapshot.revision || final.pending.at(-1)?.patchRange?.to !== selected || final.stackNumber !== linkedNumber ||
        (last ? !final.stack || live.stack?.number !== final.stack.number : final.stack !== null || live.stack != null)) {
      throw new Error("Publication readback does not match the generated plan");
    }
    validateRefs(created);
    writer?.confirmSettled();
    log(`Prepared ${pr.html_url} at ${head} → ${baseDescription}. Human verification remains required.`);
    return { outcome: "prepared", url: pr.html_url, head, base: baseDescription } as const;
  }
  try {
    return withPublicationWorkspace({ studyRemote, patchesRemote, mainSha, upstream, read, log }, prepare);
  } catch (error) {
    throw new Error([message(error), recovery].filter(Boolean).join("\n"));
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) console.log("Usage: mise run publication:prepare [--dry-run]");
    else {
      const dryRun = values["dry-run"] ?? false;
      withPublicationWriter("prepare", dryRun, writer => preparePublication({ dryRun, writer }));
    }
  } catch (error) {
    console.error(`publication:prepare: ${message(error)}`);
    process.exitCode = 1;
  }
}
