import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { classifySimScope } from "./ci-sim-scope.ts";
import type { PublicationCandidate } from "./publication-candidate.ts";
import { readPublicationNoteDelta, renderPublicationCopy } from "./publication-copy.ts";
import { assessRoutineIntegrations, type RoutinePredecessor } from "./publication-integration.ts";
import { publicationAgeMs, type GitHubRead } from "./publication-status.ts";
import { syncSourceNodeModules } from "./update-web-patches.ts";

export const study = "rwjblue/ft-891-firmware-study";
export const patches = "rwjblue/ft-891-patches";
export const studyApi = `repos/${study}`;
export const main = "refs/heads/main";
export const branchPrefix = "publication/patches-";
export const holdLabel = "publication-hold";
export const manualAttestation = "Publication manual verification complete.";
export const sourceRoot = join(import.meta.dirname, "..");
const nyDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", dateStyle: "short" });
const sha40 = /^[0-9a-f]{40}$/;
export const sha = (value: unknown): value is string => typeof value === "string" && sha40.test(value);
export const message = (error: unknown) => error instanceof Error ? error.message : String(error);
export const studyId = 1489335830;
export const publicationAppBot = "ft-891-automation[bot]";
export const publicationAppBotId = 370475290;
type Identity = { name?: string; email?: string };
type CommitSignature = { verified?: boolean; reason?: string; signature?: string; payload?: string };

export function isVerifiedPublicationAppCommit(commit: {
  author?: Identity; committer?: Identity; verification?: CommitSignature;
}, botId: number) {
  const botEmail = `${botId}+${publicationAppBot}@users.noreply.github.com`;
  const isBot = (identity?: Identity) => identity?.name === publicationAppBot && identity.email === botEmail;
  const v = commit.verification;
  return v?.verified === true && v.reason === "valid" && typeof v.signature === "string" && !!v.signature &&
    typeof v.payload === "string" && !!v.payload && isBot(commit.author) &&
    (isBot(commit.committer) || (commit.committer?.name === "GitHub" && commit.committer.email === "noreply@github.com"));
}
export const branch = (pin: string, collapsed = false) => branchPrefix + pin + (collapsed ? "-collapsed" : "");
export const branchPin = (ref: string) => /^publication\/patches-([0-9a-f]{40})(?:-collapsed)?$/.exec(ref)?.[1];
export const collapsedBranch = (ref: string) => branchPin(ref) !== undefined && ref.endsWith("-collapsed");
export const digest = (value: unknown) => JSON.stringify(value);

export type PublicationRef = { number: number; ref: string; head: string };
export type CollapseReceipt = { stack: number; layers: PublicationRef[]; inherited: PublicationRef[] };
type RoutineReceipt = { version: 1; predecessor: string; cutoffTip: string; selected: string };
export type Cut = { day: string; cutoff: string; upstream: string; selected: string } &
  ({ collapse?: CollapseReceipt; routine?: never } | { collapse?: never; routine: RoutineReceipt });

export type CommandEnv = NodeJS.ProcessEnv;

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

export function command(cwd: string, env: CommandEnv, executable: string, args: string[], input?: string, allowOne = false) {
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
  return `Publication cutoff: ${cut.cutoff}\nObserved patches main: ${cut.upstream}` +
    (cut.collapse ? `\nPublication collapse: ${digest(cut.collapse)}` : cut.routine ? `\nPublication routine: ${digest(cut.routine)}` : "");
}

export function parseReceipt(body: string, selected: string, headRef = branch(selected)): Cut {
  const fields = /\n\nPublication cutoff: (\S+)\nObserved patches main: ([0-9a-f]{40})(?:\nPublication (collapse|routine): (.+))?$/.exec(body);
  if (!fields || !Number.isFinite(Date.parse(fields[1]))) throw new Error("Missing frozen publication commit receipt");
  const cut = publicationCutoff(new Date(fields[1]));
  if (cut.cutoff !== fields[1]) throw new Error("Frozen receipt does not use New York midnight");
  if (headRef !== branch(selected, fields[3] === "collapse")) throw new Error("Publication branch does not match its signed receipt");
  const frozen = { ...cut, upstream: fields[2], selected };
  if (fields[3] === "routine") return { ...frozen, routine: parseRoutineReceipt(fields[4], selected) };
  if (fields[3] === "collapse") return { ...frozen, collapse: parseCollapseReceipt(fields[4], selected) };
  return frozen;
}

function parseRoutineReceipt(raw: string, selected: string): RoutineReceipt {
  const parsed = JSON.parse(raw) as RoutineReceipt;
  if (parsed?.version !== 1 || !sha(parsed.predecessor) || !sha(parsed.cutoffTip) || !sha(parsed.selected) ||
      parsed.selected !== selected || parsed.predecessor === selected) throw new Error("Invalid signed routine receipt");
  const canonical: RoutineReceipt = { version: 1, predecessor: parsed.predecessor, cutoffTip: parsed.cutoffTip, selected };
  if (digest(canonical) !== raw) throw new Error("Noncanonical signed routine receipt");
  return canonical;
}

function parseCollapseReceipt(raw: string, selected: string): CollapseReceipt {
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0;
  const parsed = JSON.parse(raw) as CollapseReceipt;
  if (!positive(parsed?.stack) || !Array.isArray(parsed.layers) || parsed.layers.length < 2 || !Array.isArray(parsed.inherited)) {
    throw new Error("Invalid signed collapse receipt");
  }
  const pins = [...parsed.layers, ...parsed.inherited];
  const headRef = branch(selected, true);
  if (parsed.layers.at(-1)?.ref !== branch(selected) || !pins.every(entry => entry && positive(entry.number) &&
      sha(entry.head) && branchPin(entry.ref) && entry.ref !== headRef) ||
      new Set(pins.map(entry => entry.ref)).size !== pins.length || new Set(pins.map(entry => entry.number)).size !== pins.length) {
    throw new Error("Invalid signed collapse source refs");
  }
  const entries = (list: PublicationRef[]) => list.map(({ number, ref, head }) => ({ number, ref, head }));
  const canonical = { stack: parsed.stack, layers: entries(parsed.layers), inherited: entries(parsed.inherited) };
  if (digest(canonical) !== raw) throw new Error("Noncanonical signed collapse receipt");
  return canonical;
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

export function withPublicationWorkspace<T>(
  { studyRemote = `https://github.com/${study}.git`, patchesRemote = `https://github.com/${patches}.git`, mainSha, upstream, read, log }:
  { studyRemote?: string; patchesRemote?: string; mainSha: string; upstream: string; read: GitHubRead; log: (line: string) => void },
  use: (workspace: PublicationWorkspace) => T,
): T {
  const temp = mkdtempSync(join(tmpdir(), "ft891-publication-"));
  const candidate = join(temp, "study");
  const source = join(temp, "patches");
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
    fetch(candidate, studyRemote, main, mainSha);
    fetch(source, patchesRemote, main, upstream);
    symlinkSync(join(sourceRoot, "node_modules"), join(candidate, "node_modules"), "dir");
    const firstParents = history(source, upstream, env);
    const firstParentIndex = new Map(firstParents.map(({ pin }, i) => [pin, i]));
    const descendant = (before: string, after: string) =>
      command(source, env, "git", ["merge-base", "--is-ancestor", before, after], undefined, true).ok;
    const stage = (base: string, predecessor: string, cut: Cut) => {
      // Callers must prove this base is trusted before its tools can run.
      for (const [path, pin] of [[candidate, base], [source, cut.selected]]) {
        git(path, "checkout", "--quiet", "--force", "--detach", pin);
        git(path, "clean", "-qfdx", "-e", "node_modules");
      }
      syncSourceNodeModules(source, join(sourceRoot, "node_modules"));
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
      const data = read(`${studyApi}/git/commits/${head}`) as {
        sha: string; verification?: CommitSignature; author?: Identity; committer?: Identity;
      };
      if (data?.sha !== head || data.verification?.verified !== true || data.verification.reason !== "valid") {
        throw new Error(`GitHub has not verified the publication signature at ${head}`);
      }
      return data;
    };
    const copy = (predecessor: string, cut: Cut, batch: PublicationCandidate, createdAt: Date) => {
      const snapshot = batch.snapshot!;
      return renderPublicationCopy({ delta: readPublicationNoteDelta(source, { predecessor, selected: cut.selected }),
        versions: batch.versions, revision: snapshot.revision, bundleSha256: batch.bundleDigest,
        firmwareSha256: snapshot.firmwareSha256, snapshotSha256: snapshot.snapshotSha256,
        holdLabel, eligibleAt: new Date(createdAt.getTime() + publicationAgeMs) });
    };
    const commitText = (rendered: ReturnType<typeof copy>, cut: Cut) =>
      `${rendered.commit.subject}\n\n${rendered.commit.body.trimEnd()}\n\n${receipt(cut)}\n`;
    return use({ temp, candidate, source, env, git, fetch, firstParentIndex, descendant, stage, signature, copy, commitText,
      selects(cut, predecessor) {
        const index = firstParentIndex.get(cut.upstream);
        const cutoffTip = cut.routine?.cutoffTip ?? cut.selected;
        if (index === undefined || selectAtCutoff(firstParents.slice(index), cut.cutoff) !== cutoffTip ||
            selectAtCutoff(firstParents, cut.cutoff) !== cutoffTip) return false;
        if (!cut.routine) return true;
        if (cut.routine.predecessor !== predecessor.pin) return false;
        const assessment = assessRoutineIntegrations({ candidate, source, env, firstParentIndex }, predecessor, cutoffTip);
        return assessment?.selected === cut.selected && !assessment.waiting?.blocker.unreadable;
      },
      select(cutoff) { return selectAtCutoff(firstParents, cutoff); },
    });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

type Copy = ReturnType<typeof renderPublicationCopy>;
type Staged = { batch: PublicationCandidate; tree: string | null };
export interface PublicationWorkspace {
  temp: string;
  candidate: string;
  source: string;
  env: CommandEnv;
  git: (cwd: string, ...args: string[]) => string;
  fetch: (cwd: string, remote: string, ref: string, pinned: string) => void;
  firstParentIndex: Map<string, number>;
  descendant: (before: string, after: string) => boolean;
  stage: (base: string, predecessor: string, cut: Cut) => Staged;
  signature: (head: string) => { sha: string; verification?: CommitSignature; author?: Identity; committer?: Identity };
  copy: (predecessor: string, cut: Cut, batch: PublicationCandidate, createdAt: Date) => Copy;
  commitText: (rendered: Copy, cut: Cut) => string;
  selects: (cut: Cut, predecessor: RoutinePredecessor) => boolean;
  select: (cutoff: string) => string | null;
}

export type FrozenMergeInput = {
  number: number; head: string; createdAt: string; base: string; candidate: string;
  predecessor: string; selected: string; revision: number; upstream: string; heads: string[]; headRef?: string;
  policy?: "routine";
};

export function verifyFrozenPublicationMerge(input: FrozenMergeInput,
  options: { read: GitHubRead; log: (line: string) => void; studyRemote?: string; patchesRemote?: string }) {
  const studyRemote = options.studyRemote ?? `https://github.com/${study}.git`;
  return withPublicationWorkspace({ ...options, studyRemote, mainSha: input.base, upstream: input.upstream }, workspace => {
    const { candidate, git, fetch, signature } = workspace;
    const inStudy = (...args: string[]) => git(candidate, ...args);
    const tree = (ref: string) => inStudy("rev-parse", `${ref}^{tree}`);
    // Full object IDs and modes bind both sides of every changed path, not just patch text.
    const diff = (base: string, head: string) => inStudy("diff-tree", "-r", "--no-commit-id", "--raw",
      "--no-abbrev", "--no-renames", base, head, "--");
    const parents = (head: string) => inStudy("rev-list", "--parents", "-n1", head, "--").split(" ").slice(1);
    const body = (head: string) => inStudy("show", "-s", "--format=%B", head, "--");
    const headRef = input.headRef ?? branch(input.selected);
    fetch(candidate, studyRemote, `refs/heads/${headRef}`, input.head);
    fetch(candidate, studyRemote, `refs/pull/${input.number}/merge`, input.candidate);
    const [parent, ...extra] = parents(input.head);
    if (!sha(parent) || extra.length ||
        inStudy("merge-base", input.head, input.base) !== parent ||
        digest(parents(input.candidate)) !== digest([input.base, input.head])) {
      throw new Error("Expected a single frozen commit and a fresh GitHub merge candidate with live main and that head as parents");
    }
    const signed = signature(input.head);
    const text = body(input.head);
    const cut = parseReceipt(text, input.selected, headRef);
    const routine = input.policy === "routine";
    if (routine && (!cut.routine || input.heads.length !== 1 || !isVerifiedPublicationAppCommit(signed, publicationAppBotId))) {
      throw new Error("Routine merge requires the original, GitHub-verified publication App commit with a routine receipt");
    }
    const created = Date.parse(input.createdAt);
    // The signed parent binds the enrollment used at selection time. Rebuild
    // on live main below, just as with a legacy receipt.
    if (Date.parse(cut.cutoff) > created || !workspace.selects(cut, { sha: parent, pin: input.predecessor, revision: input.revision - 1 }) ||
        !workspace.firstParentIndex.has(input.predecessor) || !workspace.descendant(input.predecessor, cut.selected)) {
      throw new Error("Frozen cutoff and upstream pin cannot be verified");
    }
    if (routine && parent !== input.base &&
        !workspace.selects(cut, { sha: input.base, pin: input.predecessor, revision: input.revision - 1 })) {
      throw new Error("Frozen routine eligibility no longer holds on live study main");
    }
    const patch = diff(parent, input.head);
    if (input.heads[0] !== input.head || !patch || patch !== diff(input.base, input.candidate)) {
      throw new Error("The actual merge candidate changes the frozen layer's diff");
    }
    for (const previous of input.heads.slice(1)) {
      fetch(candidate, studyRemote, previous, previous);
      signature(previous);
      const [oldParent, ...oldExtra] = parents(previous);
      if (!sha(oldParent) || oldExtra.length || body(previous) !== text || tree(oldParent) !== tree(parent) ||
          diff(oldParent, previous) !== patch) {
        throw new Error("The PR head was replaced; cannot reuse the original batch's age or verification");
      }
    }
    const originalTime = Number(inStudy("show", "-s", "--format=%ct", input.heads.at(-1)!, "--")) * 1000;
    if (!Number.isFinite(originalTime) || originalTime > created) throw new Error("Cannot prove the frozen batch was present at PR creation");
    // Only live canonical main and its independently verified upstream pin are
    // checked out for execution. PR and historical rewrite objects are data only.
    const staged = workspace.stage(input.base, input.predecessor, cut);
    if (staged.batch.snapshot?.revision !== input.revision || staged.tree !== tree(input.candidate) ||
        text !== workspace.commitText(workspace.copy(input.predecessor, cut, staged.batch, new Date(created)), cut).trimEnd()) {
      throw new Error("Frozen publication does not reproduce the verified merge tree on current main");
    }
    const paths = routine ? inStudy("diff-tree", "-r", "--no-commit-id", "--name-only", "--no-renames", "-z", input.base,
      input.candidate, "--").split("\0").filter(Boolean) : [];
    return { tree: staged.tree!, reviewedHeads: !cut.collapse && tree(parent) === tree(input.base) ? input.heads : [input.head],
      ...(cut.collapse && { collapse: cut.collapse }), ...(routine && { routineScope: classifySimScope(paths) }) };
  });
}
