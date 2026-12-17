import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { PublicationCandidate } from "./publication-candidate.ts";
import { readPublicationNoteDelta, renderPublicationCopy } from "./publication-copy.ts";
import { discoverPublicationStatus, readPublicationGitHub, type GitHubRead } from "./publication-status.ts";
import { checkCompetingPublications } from "./update-web-patches.ts";

const study = "rwjblue/ft-891-firmware-study";
const patches = "rwjblue/ft-891-patches";
const studyApi = `repos/${study}`;
const main = "refs/heads/main";
const branchPrefix = "publication/patches-";
const openPulls = `${studyApi}/pulls?state=open&per_page=100`;
const holdLabel = "publication-hold";
const age = 168 * 60 * 60 * 1000;
const sourceRoot = join(import.meta.dirname, "..");
const nyDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", dateStyle: "short" });
const sha40 = /^[0-9a-f]{40}$/;
const sha = (value: unknown): value is string => typeof value === "string" && sha40.test(value);
const positive = (value: number) => Number.isSafeInteger(value) && value > 0;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const branch = (pin: string) => branchPrefix + pin;
const digest = (value: unknown) => JSON.stringify(value);

type Cut = { day: string; cutoff: string; upstream: string; selected: string };
type Layer = { number: number; headSha: string; base: string; baseSha: string };
type Ref = { ref: string; sha: string; repo: { id: number; full_name: string } };
type Pull = { number: number; state: string; draft: boolean; html_url: string; created_at: string;
  base: Ref; head: Ref; stack?: { number: number; position: number; size: number } | null };
type Stack = { number: number; open: boolean; base: { ref: string; sha?: string | null };
  pull_requests: { number: number; state: string; draft: boolean; merged_at: string | null;
    head: Pick<Ref, "ref" | "sha"> }[] };
type Write = (endpoint: string, fields: object) => unknown;
type CommandEnv = NodeJS.ProcessEnv;

export function publicationCutoff(now: Date) {
  const day = nyDay.format(now);
  // NY midnight lies after UTC midnight even on a DST transition day. Find the
  // first instant of the local day, not the offset at the time of invocation.
  let low = Date.parse(`${day}T00:00:00Z`);
  let high = low + 8 * 60 * 60 * 1000;
  if (!Number.isFinite(low) || nyDay.format(new Date(high)) !== day) throw new Error("Cannot locate New York midnight");
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    if (nyDay.format(new Date(middle)) === day) high = middle;
    else low = middle;
  }
  return { day, cutoff: new Date(high).toISOString() };
}

function command(cwd: string, env: CommandEnv, executable: string, args: string[], input?: string, allowOne = false) {
  const result = spawnSync(executable, args, { cwd, env, input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    timeout: executable === "git" || executable === "gh" ? 60_000 : 15 * 60_000 });
  if (result.error) throw result.error;
  if (result.status !== 0 && !(allowOne && result.status === 1)) {
    throw new Error(`${executable} ${args[0]} failed (${result.signal ?? result.status}): ${result.stderr.trim()}`);
  }
  return { output: result.stdout.trim(), stderr: result.stderr.trim(), ok: result.status === 0 };
}

function history(source: string, upstream: string, env: CommandEnv) {
  const lines = command(source, env, "git", ["log", "--first-parent", "--format=%H %ct", upstream, "--"]).output.split("\n");
  return lines.map(line => {
    const [pin, seconds] = line.split(" ");
    const time = Number(seconds) * 1000;
    if (!sha(pin) || !/^\d+$/.test(seconds) || !Number.isSafeInteger(time)) throw new Error("Malformed first-parent patch history");
    return { pin, time };
  });
}

function selectAtCutoff(entries: ReturnType<typeof history>, cutoff: string) {
  const time = Date.parse(cutoff);
  const selected = entries.findIndex(entry => entry.time < time);
  if (selected < 0) return null;
  // A newer commit dated before the cutoff cannot bring in an older parent
  // dated on/after it. Such a history cannot establish an exclusive cutoff.
  if (entries.slice(selected + 1).some(entry => entry.time >= time)) {
    throw new Error("First-parent integration times cross the cutoff out of order");
  }
  return entries[selected].pin;
}

export function selectFrozenPatch(source: string, upstream: string, cutoff: string, env = process.env) {
  if (!sha(upstream) || !Number.isFinite(Date.parse(cutoff))) throw new Error("Expected a pinned upstream commit and cutoff");
  return selectAtCutoff(history(source, upstream, env), cutoff);
}

function receipt(cut: Cut) {
  return `Publication cutoff: ${cut.cutoff}\nObserved patches main: ${cut.upstream}`;
}

function parseReceipt(body: string, selected: string): Cut {
  const fields = /\n\nPublication cutoff: (\S+)\nObserved patches main: ([0-9a-f]{40})$/.exec(body);
  if (!fields || !Number.isFinite(Date.parse(fields[1]))) throw new Error("Missing frozen publication commit receipt");
  const cut = publicationCutoff(new Date(fields[1]));
  if (cut.cutoff !== fields[1]) throw new Error("Frozen receipt does not use New York midnight");
  return { ...cut, upstream: fields[2], selected };
}

function buildEnvironment(home: string): CommandEnv {
  const originalData = process.env.MISE_DATA_DIR ?? join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"), "mise");
  mkdirSync(home);
  const data = join(home, "mise-data");
  mkdirSync(data);
  symlinkSync(join(originalData, "installs"), join(data, "installs"), "dir");
  return {
    PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: "C.UTF-8", TZ: "UTC",
    XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), XDG_STATE_HOME: join(home, "state"),
    MISE_DATA_DIR: data, MISE_OFFLINE: "1", MISE_AUTO_INSTALL: "0", MISE_YES: "0",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1",
  };
}

function signCommit(repository: string, tree: string, parent: string, body: string, env: CommandEnv) {
  try {
    return command(repository, { ...env, HOME: homedir(), TMPDIR: tmpdir(),
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
      GNUPGHOME: process.env.GNUPGHOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
    }, "git", ["-c", "core.hooksPath=/dev/null", "commit-tree", "-S", tree, "-p", parent], body).output;
  } catch (error) {
    throw new Error(`signing-required: ${message(error)}; no remote write was attempted`);
  }
}

function pushBranch(repository: string, remote: string, head: string, ref: string, env: CommandEnv) {
  // Empty expected value is create-only CAS, never permission to overwrite a ref.
  command(repository, { ...env, HOME: homedir(), XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN,
    GH_HOST: "github.com", GH_PROMPT_DISABLED: "1",
  }, "git", ["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=!gh auth git-credential",
    "push", "--no-follow-tags", `--force-with-lease=${ref}:`, "--", remote, `${head}:${ref}`]);
}

function writePublicationGitHub(endpoint: string, fields: object) {
  return JSON.parse(command(sourceRoot, { ...process.env, GH_PROMPT_DISABLED: "1" }, "gh", ["api", "--hostname", "github.com",
    "--method", "POST", "-H", "X-GitHub-Api-Version: 2026-03-10", "--input", "-", endpoint], digest(fields)).output) as unknown;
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
}

export function preparePublication({ dryRun = false, clock = () => new Date(), log = console.log,
  read = readPublicationGitHub, write = writePublicationGitHub, studyRemote = `https://github.com/${study}.git`,
  patchesRemote = `https://github.com/${patches}.git`, sign = signCommit, push = pushBranch }: PublicationPrepareOptions = {}) {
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
  const temp = mkdtempSync(join(tmpdir(), "ft891-publication-"));
  const candidate = join(temp, "study");
  const source = join(temp, "patches");
  let recovery = "";
  try {
    const env = buildEnvironment(join(temp, "home"));
    const git = (cwd: string, ...args: string[]) => command(cwd, env, "git", args).output;
    for (const path of [candidate, source]) {
      mkdirSync(path);
      git(path, "init", "--quiet", "--template=");
    }
    const fetch = (cwd: string, remote: string, ref: string, pinned: string) => {
      git(cwd, "fetch", "--quiet", "--no-tags", "--", remote, ref);
      if (git(cwd, "rev-parse", "FETCH_HEAD") !== pinned) throw new Error(`${ref} changed during fetch; rerun`);
    };
    const mainSha = initial.published.studySha;
    const upstream = initial.outstanding.to;
    fetch(candidate, studyRemote, main, mainSha);
    fetch(source, patchesRemote, main, upstream);
    symlinkSync(join(sourceRoot, "node_modules"), join(candidate, "node_modules"), "dir");
    const firstParents = history(source, upstream, env);
    const firstParentIndex = new Map(firstParents.map(({ pin }, i) => [pin, i]));
    const descendant = (before: string, after: string) =>
      command(source, env, "git", ["merge-base", "--is-ancestor", before, after], undefined, true).ok;
    const verified = new Map<number, string>();
    const stage = (base: string, predecessor: string, cut: Cut) => {
      // Never check out a PR head until its complete tree has been independently regenerated.
      for (const [path, pin] of [[candidate, base], [source, cut.selected]]) {
        git(path, "checkout", "--quiet", "--force", "--detach", pin);
        git(path, "clean", "-qfdx", "-e", "node_modules");
      }
      const result = spawnSync(process.execPath, [join(import.meta.dirname, "publication-candidate.ts")], {
        cwd: candidate, env, input: digest({ candidate, source, base, predecessor, ...cut }), encoding: "utf8",
        timeout: 15 * 60_000, maxBuffer: 32 * 1024 * 1024,
      });
      // Prefix compiler and authored text so it cannot become a workflow command.
      if (result.stderr?.trim()) log(result.stderr.trimEnd().split("\n").map(line =>
        `  | ${line.replace(/[\p{Cc}]/gu, " ")}`).join("\n"));
      if (result.error || result.status !== 0) throw new Error(`Candidate validation failed${result.error ? `: ${result.error.message}` : ""}`);
      const batch = JSON.parse(result.stdout) as PublicationCandidate;
      if (!batch.snapshot) return { batch, tree: null };
      git(candidate, "add", "--", ...batch.outputs);
      const remaining = git(candidate, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean);
      if (remaining.some(change => change[1] !== " ")) throw new Error("Unexpected unstaged candidate changes");
      return { batch, tree: git(candidate, "write-tree") };
    };
    const signature = (head: string) => {
      const data = read(`${studyApi}/git/commits/${head}`) as { sha: string; verification?: { verified: boolean; reason: string } };
      if (data?.sha !== head || data.verification?.verified !== true || data.verification.reason !== "valid") {
        throw new Error(`GitHub has not verified the publication signature at ${head}`);
      }
    };
    const copy = (predecessor: string, cut: Cut, batch: PublicationCandidate, createdAt: Date) => {
      const snapshot = batch.snapshot!;
      return renderPublicationCopy({ delta: readPublicationNoteDelta(source, { predecessor, selected: cut.selected }),
        versions: batch.versions, revision: snapshot.revision, bundleSha256: batch.bundleDigest,
        firmwareSha256: snapshot.firmwareSha256, snapshotSha256: snapshot.snapshotSha256,
        holdLabel, eligibleAt: new Date(createdAt.getTime() + age) });
    };
    const commitText = (rendered: ReturnType<typeof copy>, cut: Cut) =>
      `${rendered.commit.subject}\n\n${rendered.commit.body.trimEnd()}\n\n${receipt(cut)}\n`;
    const base = { branch: "main", sha: mainSha, pin: initial.published.patchSourcePin, revision: initial.published.revision };
    let lastCutoff = "";
    for (const layer of initial.pending) {
      const range = layer.patchRange;
      if (!range || range.from !== base.pin || layer.base !== base.branch || layer.baseSha !== base.sha ||
          layer.revision !== base.revision + 1 || range.to === range.from) {
        throw new Error(`#${layer.number} is not a related frozen automation layer`);
      }
      const headRef = branch(range.to);
      const pull = read(`${studyApi}/pulls/${layer.number}`) as Pull;
      if (!pullMatches(pull, layer, headRef)) throw new Error(`#${layer.number} is not an exact automation PR`);
      fetch(candidate, studyRemote, `refs/heads/${headRef}`, layer.headSha);
      signature(layer.headSha);
      const parentLine = git(candidate, "rev-list", "--parents", "-n1", layer.headSha, "--");
      if (parentLine !== `${layer.headSha} ${base.sha}`) throw new Error(`#${layer.number} does not have the one expected parent`);
      const body = git(candidate, "show", "-s", "--format=%B", layer.headSha, "--");
      const cut = parseReceipt(body, range.to);
      const observedIndex = firstParentIndex.get(cut.upstream);
      if (cut.cutoff <= lastCutoff || cut.cutoff > cutoff.cutoff || observedIndex === undefined ||
          selectAtCutoff(firstParents.slice(observedIndex), cut.cutoff) !== cut.selected ||
          selectAtCutoff(firstParents, cut.cutoff) !== cut.selected) {
        throw new Error(`#${layer.number} has an invalid or out-of-order frozen pin`);
      }
      const verifiedBatch = stage(base.sha, base.pin, cut);
      if (verifiedBatch.batch.snapshot?.revision !== layer.revision ||
          verifiedBatch.tree !== git(candidate, "rev-parse", `${layer.headSha}^{tree}`) ||
          body !== commitText(copy(base.pin, cut, verifiedBatch.batch, new Date(pull.created_at)), cut).trimEnd()) {
        throw new Error(`#${layer.number} differs from the generated frozen publication`);
      }
      verified.set(layer.number, layer.headSha);
      Object.assign(base, { branch: headRef, sha: layer.headSha, pin: range.to, revision: layer.revision });
      lastCutoff = cut.cutoff;
      log(`Verified #${layer.number}: ${headRef}; age eligible ${layer.earliestAgeDate}${layer.publicationHold ? `; ${holdLabel}` : ""}`);
    }
    const remoteRefs = () => {
      const listed = git(candidate, "ls-remote", "--refs", "--", studyRemote, main, `refs/heads/${branchPrefix}*`);
      const refs = new Map<string, string>();
      for (const line of listed.split("\n")) {
        const [head, ref] = line.split("\t");
        if (!sha(head) || (ref !== main && (!ref?.startsWith(`refs/heads/${branchPrefix}`) ||
            !sha(ref.slice(`refs/heads/${branchPrefix}`.length)))) || refs.has(ref)) {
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
      for (const layer of initial.pending) {
        if (refs.get(`refs/heads/${branch(layer.patchRange!.to)}`) !== layer.headSha) throw new Error(`Publication #${layer.number} ref changed`);
      }
      if (created && refs.get(created.ref) !== created.head) throw new Error("New publication ref changed or is not yet visible");
      for (const [ref, head] of refs) {
        if (ref === main || (ref === created?.ref && head === created.head) || initial.pending.some(layer =>
          ref === `refs/heads/${branch(layer.patchRange!.to)}` && head === layer.headSha)) continue;
        const pin = ref.slice(`refs/heads/${branchPrefix}`.length);
        if (!firstParentIndex.has(pin) || !descendant(pin, initial.published.patchSourcePin)) {
          throw new Error(`Unaccounted publication branch ${ref} at ${head}; see manual recovery`);
        }
      }
    };
    validateRefs();
    const selected = selectAtCutoff(firstParents, cutoff.cutoff);
    log(`New York batch ${cutoff.day}; cutoff ${cutoff.cutoff} (exclusive); frozen patches main ${selected ?? "none"}`);
    if (selected === null || descendant(selected, base.pin)) {
      log("No publication needed: no new frozen patch commit beyond the published or prepared pin.");
      return { outcome: "no-op" } as const;
    }
    if (!descendant(base.pin, selected) || cutoff.cutoff <= lastCutoff) {
      throw new Error("Frozen cutoff and predecessor disagree; will not move an existing pin");
    }
    const cut = { ...cutoff, selected, upstream };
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
    const prBody = (rendered: ReturnType<typeof copy>) => rendered.pr.body + `\nFrozen at New York midnight (${cut.cutoff}, exclusive). ` +
      `Age above is an estimate; the actual gate is 168 hours after GitHub creates this PR.\n\n` +
      (last ? `Depends on #${last.number} in the native publication stack.${held.length ? ` Held below by ${held.join(", ")}.` : ""}\n\n` : "") +
      "Before landing: review unbundled changes, operator note association, guides, simulator, presets and action registry; " +
      "run the full build/browser pass and private local WASM checks in [Publishing a mod](https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md). " +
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

    const head = sign(candidate, tree, base.sha, commitText(plan, cut), env);
    if (!sha(head) || !/^gpgsig /m.test(git(candidate, "cat-file", "-p", head))) {
      throw new Error("signing-required: no signed candidate commit; no remote write was attempted");
    }
    assertFresh();
    verifyMissing();
    recovery = `Check ${ref} at ${head} and its exact-head PR before retrying; see manual recovery.`;
    push(candidate, studyRemote, head, ref, env);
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
    log(`Prepared ${pr.html_url} at ${head} → ${baseDescription}. Human verification remains required.`);
    return { outcome: "prepared", url: pr.html_url, head, base: baseDescription } as const;
  } catch (error) {
    throw new Error([message(error), recovery].filter(Boolean).join("\n"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) console.log("Usage: mise run publication:prepare [--dry-run]");
    else preparePublication({ dryRun: values["dry-run"] });
  } catch (error) {
    console.error(`publication:prepare: ${message(error)}`);
    process.exitCode = 1;
  }
}
