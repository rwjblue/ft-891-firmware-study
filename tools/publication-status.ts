import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { parseArgs } from "node:util";
import { computeUpstreamPatchesSha256, parseCatalogUpstreamPins } from "./build-changelog-index.ts";
import { latestDistributionRevision, parseDistributionSnapshot } from "./firmware-distribution.ts";
import { parseToml } from "./toml.ts";

const study = "repos/rwjblue/ft-891-firmware-study";
const patches = "repos/rwjblue/ft-891-patches";
const historyPath = "data/firmware-distributions";
const pinPath = "data/patches-web.toml";
const catalogPath = "site/web/catalog.js";
const holdLabel = "publication-hold";
export const publicationAgeMs = 7 * 24 * 60 * 60 * 1000;
const isSha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export type GitHubRead = (endpoint: string, paginate?: boolean) => unknown;
type Ref = { ref: string; sha: string; repo: { full_name: string } | null };
type Pull = {
  number: number; state: string; base: Ref; head: Ref; created_at: string; draft: boolean; labels: { name: string }[];
  changed_files?: number; stack?: { number: number; position: number; size: number } | null;
};
type Stack = {
  number: number; open: boolean; base: { ref: string; sha?: string | null };
  pull_requests: { number: number; state: string; merged_at: string | null; draft: boolean;
    head: Pick<Ref, "ref" | "sha"> }[];
};
type PatchRange = { from: string; to: string };
type Published = { studySha: string; revision: number; patchSourcePin: string; patchNotesPin: string };
export type PendingPublication = {
  number: number; base: string; baseSha: string; headSha: string; revision: number | null; patchRange: PatchRange | null;
  createdAt: string; earliestAgeDate: string; publicationHold: boolean; blockedByPending: number[]; blockedByHold: number[];
};
type Blocker = {
  code: "published" | "pulls" | "pull" | "layer" | "pin-only" | "chain" | "outstanding" | "changed";
  pullRequest: number | null; message: string;
};
export type PublicationStatus = {
  schemaVersion: 1; published: Published | null; stackNumber: number | null; pending: PendingPublication[];
  unrelatedPullRequests: number[];
  outstanding: (PatchRange & { commits: { sha: string; subject: string }[] }) | null;
  blockers: Blocker[];
};

export function createPublicationGitHubReader(token: string): GitHubRead {
  if (!token) throw new Error("GitHub publication reader requires a non-empty token");
  const env = { PATH: process.env.PATH, HOME: homedir(), GH_TOKEN: token, GH_PROMPT_DISABLED: "1" };
  return (endpoint, paginate = false) => {
    const result = spawnSync("gh", ["api", "--hostname", "github.com", "--method", "GET",
      "-H", "X-GitHub-Api-Version: 2026-03-10", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint],
    { env, encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error(`GitHub GET ${endpoint} failed`);
    return JSON.parse(result.stdout) as unknown;
  };
}

export function readPublicationGitHub(endpoint: string, paginate = false) {
  const result = spawnSync("gh", ["api", "--hostname", "github.com", "--method", "GET",
    "-H", "X-GitHub-Api-Version: 2026-03-10", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint],
  { encoding: "utf8", timeout: 30_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${endpoint}: ${result.stderr.trim() || `gh exited ${result.status}`}`);
  return JSON.parse(result.stdout) as unknown;
}

function pullIdentity(pull: Pull) {
  const ref = (value: Ref) => [value.ref, value.sha, value.repo?.full_name ?? null];
  if (!Number.isSafeInteger(pull.number) || pull.number < 1 || pull.state !== "open" ||
      ![pull.base, pull.head].every(r => typeof r?.ref === "string" && r.ref && isSha(r.sha)) ||
      typeof pull.draft !== "boolean" || typeof pull.created_at !== "string" || !Number.isFinite(Date.parse(pull.created_at)) ||
      !Array.isArray(pull.labels) || !pull.labels.every(l => typeof l?.name === "string")) {
    throw new Error("Malformed open pull request metadata");
  }
  return JSON.stringify([pull.number, ref(pull.base), ref(pull.head), pull.created_at, pull.draft, pull.labels.map(l => l.name).sort()]);
}

function pages<T>(value: unknown): T[][] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(Array.isArray)) {
    throw new Error("Malformed paginated GitHub response");
  }
  return value as T[][];
}

function orderPublications(read: GitHubRead, main: string, pulls: Pull[], allowAdvancedMain: boolean) {
  const roots = pulls.filter(({ base }) => base.ref === "main");
  if (roots.length !== 1) {
    throw new Error(roots.length ? `Competing publication roots: ${roots.map(p => `#${p.number}`).join(", ")}` :
      "No publication root targeting main");
  }
  const root = roots[0];
  const sameRepo = (ref: Ref) => ref.repo?.full_name === study.slice("repos/".length);
  if (!sameRepo(root.head) || !sameRepo(root.base) || (!allowAdvancedMain && root.base.sha !== main)) {
    throw new Error("Publication root has a stale or unverified main base");
  }
  if (pulls.length === 1 && root.stack == null) {
    const membership = read(`${study}/stacks?pull_request=${root.number}`);
    if (!Array.isArray(membership) || membership.length !== 0) throw new Error("Unverified standalone publication membership");
    return { ordered: [root], stackNumber: null };
  }

  const stackNumber = root.stack?.number;
  if (!stackNumber || !Number.isSafeInteger(stackNumber) || stackNumber < 1) {
    throw new Error("Multiple layers require a verified native GitHub stack");
  }
  const stack = read(`${study}/stacks/${stackNumber}`) as Stack;
  if (stack.number !== stackNumber || stack.open !== true || stack.base?.ref !== "main" ||
      (stack.base.sha != null && stack.base.sha !== main && (!allowAdvancedMain || stack.base.sha !== root.base.sha)) ||
      !Array.isArray(stack.pull_requests) || new Set(stack.pull_requests.map(p => p.number)).size !== stack.pull_requests.length) {
    throw new Error("Unverified native publication stack metadata");
  }
  const ordered: Pull[] = [];
  for (const [index, member] of stack.pull_requests.entries()) {
    if (ordered.length === 0 && member.state === "closed" && typeof member.merged_at === "string" &&
        Number.isFinite(Date.parse(member.merged_at))) continue;
    const pull = pulls.find(p => p.number === member.number);
    if (!pull || member.state !== "open" || member.merged_at !== null || pull.stack?.number !== stackNumber ||
        pull.stack.position !== index + 1 || pull.stack.size !== stack.pull_requests.length ||
        !sameRepo(pull.head) || !sameRepo(pull.base) || member.head?.ref !== pull.head.ref ||
        member.head?.sha !== pull.head.sha || member.draft !== pull.draft) {
      throw new Error(`Native stack member #${member.number} is missing, unrelated, or does not match its open PR`);
    }
    const predecessor = ordered.at(-1);
    if (predecessor ? (pull.base.ref !== predecessor.head.ref || pull.base.sha !== predecessor.head.sha) : pull !== root) {
      throw new Error(`PR #${member.number} does not target the immediate live publication base`);
    }
    ordered.push(pull);
  }
  if (ordered.length !== pulls.length) throw new Error("Native stack does not account for every pending publication");
  return { ordered, stackNumber };
}

export function discoverPublicationStatus(read: GitHubRead = readPublicationGitHub,
  // Merge validates the root's one-parent diff and separately verifies its overlay on live main.
  { rootParent }: { rootParent?: (head: string) => string } = {}): PublicationStatus {
  const report: PublicationStatus = {
    schemaVersion: 1, published: null, stackNumber: null, pending: [], unrelatedPullRequests: [], outstanding: null, blockers: [],
  };
  const block = (code: Blocker["code"], error: unknown, pullRequest: number | null = null) => {
    report.blockers.push({ code, pullRequest, message: message(error) });
  };
  const branch = (repo: string) => {
    const data = read(`${repo}/branches/main`) as { name: string; commit: { sha: string } };
    if (data.name !== "main" || !isSha(data.commit?.sha)) throw new Error(`${repo}: unverified main branch`);
    return data.commit.sha;
  };
  const file = (ref: string, path: string) => {
    const data = read(`${study}/contents/${path}?ref=${ref}`) as { type: string; encoding: string; content: string };
    if (data.type !== "file" || data.encoding !== "base64" || typeof data.content !== "string") {
      throw new Error(`${path} at ${ref}: expected file content`);
    }
    return Buffer.from(data.content, "base64").toString("utf8");
  };
  const catalogPins = (ref: string, allowLegacyRef = false) => {
    const text = file(ref, catalogPath);
    const definitions = text.match(/^export const PATCHES_REPO_BASE\s*=.*$/gm);
    const sha = definitions?.[0].match(/^export const PATCHES_REPO_BASE = "https:\/\/github\.com\/rwjblue\/ft-891-patches\/blob\/([0-9a-f]{40})";$/)?.[1];
    if (definitions?.length !== 1 || !sha) throw new Error(`${catalogPath} at ${ref}: ambiguous patch source link`);
    const parsed = parseCatalogUpstreamPins(text, `${catalogPath} at ${ref}`, { allowLegacyRef });
    const upstreamPatchesSha256 = parsed.patchesRef && parsed.remotePatches.length
      ? computeUpstreamPatchesSha256("rwjblue/891flash", parsed.patchesRef, parsed.remotePatches)
      : null;
    return { patchesRepoPin: sha, patchesRef: parsed.patchesRef, legacyRef: parsed.legacyRef, upstreamPatchesSha256 };
  };
  const stateAt = (studySha: string) => {
    const {
      bundle_revision: patchSourcePin,
      revision: patchNotesPin,
      bundle_sha256: bundleDigest,
      upstream_patches_sha256: upstreamDigest,
    } = parseToml(file(studySha, pinPath));
    const cat = catalogPins(studySha, true);
    if (!isSha(patchSourcePin) || patchSourcePin !== patchNotesPin || patchSourcePin !== cat.patchesRepoPin ||
        typeof bundleDigest !== "string" || !/^[0-9a-f]{64}$/.test(bundleDigest)) {
      throw new Error(`${pinPath} at ${studySha}: invalid or uncoupled patch source and notes pins`);
    }
    if ((!cat.legacyRef && cat.upstreamPatchesSha256 !== null) || upstreamDigest !== undefined) {
      if (typeof upstreamDigest !== "string" || !/^[0-9a-f]{64}$/.test(upstreamDigest) ||
          upstreamDigest !== cat.upstreamPatchesSha256) {
        throw new Error(`${pinPath} at ${studySha}: invalid or uncoupled upstream_patches_sha256`);
      }
    }
    const data = read(`${study}/git/trees/${encodeURIComponent(`${studySha}:${historyPath}`)}`) as {
      truncated: boolean; tree: { path: string; mode: string; type: string; sha: string }[];
    };
    if (data.truncated !== false || !Array.isArray(data.tree) ||
        !data.tree.every(entry => entry.type === "blob" && entry.mode === "100644" && isSha(entry.sha))) {
      throw new Error(`${historyPath} at ${studySha}: unverified distribution history tree`);
    }
    const revision = latestDistributionRevision(data.tree.map(entry => entry.path));
    if (!revision) throw new Error("Missing published firmware distribution history");
    const path = `${historyPath}/${revision}.json`;
    const snapshot = parseDistributionSnapshot(file(studySha, path), `${path} at ${studySha}`);
    if (snapshot.revision !== revision) throw new Error(`${path} at ${studySha}: revision does not match filename`);
    return { published: { studySha, revision, patchSourcePin, patchNotesPin } satisfies Published,
      history: new Map(data.tree.map(entry => [entry.path, entry.sha])), firmwareSha256: snapshot.firmwareSha256 };
  };
  const states = new Map<string, ReturnType<typeof stateAt>>();
  const state = (sha: string) => {
    const result = states.get(sha) ?? stateAt(sha);
    states.set(sha, result);
    return result;
  };
  type Comparison = {
    status: string; base_commit: { sha: string }; merge_base_commit: { sha: string };
    ahead_by: number; behind_by: number; total_commits: number;
    commits: { sha: string; commit: { message: string } }[];
  };
  const compare = (repo: string, from: string, to: string, all = false) => {
    const endpoint = `${repo}/compare/${from}...${to}?per_page=${all ? 100 : 1}`;
    // gh --slurp wraps compare objects, but wraps arrays for list endpoints.
    const responses = (all ? read(endpoint, true) : [read(endpoint)]) as Comparison[];
    if (!Array.isArray(responses) || !responses.length || responses.some(value => value?.status !== "ahead" || value.base_commit?.sha !== from ||
      value.merge_base_commit?.sha !== from || value.behind_by !== 0 || !Number.isSafeInteger(value.ahead_by) || value.ahead_by < 1)) {
      throw new Error(`${repo}: ${to} is not a verified descendant of ${from}`);
    }
    if (!all) return [];
    const commits = responses.flatMap(value => value.commits);
    if (responses.some(value => value.total_commits !== commits.length || value.ahead_by !== commits.length) ||
        !commits.every(commit => isSha(commit?.sha) && typeof commit.commit?.message === "string") ||
        new Set(commits.map(commit => commit.sha)).size !== commits.length || commits.at(-1)?.sha !== to) {
      throw new Error(`${repo}: incomplete commit list for ${from}...${to}`);
    }
    return commits.map(({ sha, commit }) => ({ sha, subject: commit.message.split("\n", 1)[0] }));
  };
  const openPulls = () => {
    const pulls = pages<Pull>(read(`${study}/pulls?state=open&per_page=100`, true)).flat().sort((a, b) => a.number - b.number);
    pulls.forEach(pullIdentity);
    if (new Set(pulls.map(pull => pull.number)).size !== pulls.length) throw new Error("Duplicate open PR in GitHub response");
    return pulls;
  };

  try {
    report.published = state(branch(study)).published;
  } catch (error) { block("published", error); }
  let open: Pull[];
  try {
    open = openPulls();
  } catch (error) {
    block("pulls", error);
    return report;
  }
  const candidates: Pull[] = [];
  const rows = new Map<number, PendingPublication>();
  for (const summary of open) {
    const { number } = summary;
    let pull: Pull;
    try {
      pull = read(`${study}/pulls/${number}`) as Pull;
      const files = pages<{ filename: string; previous_filename?: string }>(
        read(`${study}/pulls/${number}/files?per_page=100`, true)).flat();
      if (pullIdentity(summary) !== pullIdentity(pull) || files.length >= 3000 || files.length !== pull.changed_files ||
          !files.every(f => typeof f.filename === "string" && (f.previous_filename === undefined || typeof f.previous_filename === "string"))) {
        throw new Error("PR metadata changed or its changed files could not be verified completely");
      }
      const changed = new Set(files.flatMap(f => [f.filename, f.previous_filename]));
      const touchesHistory = [...changed].some(path => path === historyPath || path?.startsWith(`${historyPath}/`));
      const touchesCatalogPins = changed.has(catalogPath) && (() => {
        const baseCat = catalogPins(pull.base.sha, true);
        const headCat = catalogPins(pull.head.sha, true);
        return headCat.patchesRepoPin !== baseCat.patchesRepoPin ||
          headCat.patchesRef !== baseCat.patchesRef ||
          headCat.upstreamPatchesSha256 !== baseCat.upstreamPatchesSha256;
      })();
      if (!touchesHistory && !changed.has(pinPath) && !touchesCatalogPins) {
        report.unrelatedPullRequests.push(number);
        continue;
      }
    } catch (error) {
      block("pull", error, number);
      continue;
    }
    candidates.push(pull);
    const row: PendingPublication = {
      number, base: pull.base.ref, baseSha: pull.base.sha, headSha: pull.head.sha, revision: null, patchRange: null,
      createdAt: pull.created_at, earliestAgeDate: new Date(Date.parse(pull.created_at) + publicationAgeMs).toISOString(),
      publicationHold: pull.labels.some(({ name }) => name === holdLabel), blockedByPending: [], blockedByHold: [],
    };
    rows.set(number, row);
    try {
      const immediateBase = rootParent && row.base === "main" ? rootParent(row.headSha) : row.baseSha;
      const base = state(immediateBase);
      const head = state(row.headSha);
      row.revision = head.published.revision === base.published.revision ? null : head.published.revision;
      const from = base.published.patchSourcePin;
      const to = head.published.patchSourcePin;
      row.patchRange = { from, to };
      compare(study, immediateBase, row.headSha);
      if ([...base.history].some(([path, sha]) => head.history.get(path) !== sha)) {
        throw new Error("Changes immutable distribution history relative to its immediate base");
      }
      if (row.revision === null) {
        block("pin-only", "No new distribution snapshot; coordinate separately (a pin-only change may not need a revision)", number);
        continue;
      }
      if (row.revision !== base.published.revision + 1 || head.firmwareSha256 === base.firmwareSha256) {
        throw new Error("Expected exactly the next distribution with changed frozen firmware inputs");
      }
      if (from !== to) compare(patches, from, to);
    } catch (error) { block("layer", error, number); }
  }
  report.pending = [...rows.values()];
  if (candidates.length && report.published) {
    try {
      const { ordered, stackNumber } = orderPublications(read, report.published.studySha, candidates, rootParent !== undefined);
      report.stackNumber = stackNumber;
      report.pending = ordered.map(({ number }, index) => {
        const row = rows.get(number)!;
        row.blockedByPending = ordered.slice(0, index).map(pull => pull.number);
        row.blockedByHold = row.blockedByPending.filter(number => rows.get(number)!.publicationHold);
        return row;
      });
    } catch (error) { block("chain", error); }
  }
  if (report.published && !report.blockers.length) {
    try {
      const from = report.pending.at(-1)?.patchRange?.to ?? report.published.patchSourcePin;
      const to = branch(patches);
      report.outstanding = { from, to, commits: from === to ? [] : compare(patches, from, to, true) };
    } catch (error) { block("outstanding", error); }
  }
  try {
    if ((report.published && branch(study) !== report.published.studySha) ||
        JSON.stringify(openPulls().map(pullIdentity)) !== JSON.stringify(open.map(pullIdentity))) {
      throw new Error("Study main or its open PRs changed while collecting status; rerun for a fresh view");
    }
  } catch (error) {
    report.outstanding = null;
    block("changed", error);
  }
  return report;
}

export function renderPublicationStatus(status: PublicationStatus, json = false) {
  if (json) return JSON.stringify(status, null, 2);
  const short = (sha: string) => sha.slice(0, 12);
  const range = ({ from, to }: PatchRange) => from === to ? `${short(to)} (unchanged)` : `${short(from)}..${short(to)}`;
  const { published, outstanding } = status;
  const lines = [published ? `Study main ${short(published.studySha)}: distribution ${published.revision}; ` +
    `patch source and notes ${short(published.patchSourcePin)}` : "Study main publication: unknown"];
  lines.push(`Pending publication PRs${status.stackNumber === null ? "" : ` (native stack #${status.stackNumber})`}:` +
    (status.pending.length ? "" : status.blockers.length ? " none verified" : " none"));
  for (const row of status.pending) {
    lines.push(`  #${row.number} → ${row.base}: ${row.revision === null ? "no verified new revision" : `distribution ${row.revision}`}; ` +
      `patches ${row.patchRange ? range(row.patchRange) : "unknown"}; earliest by age ${row.earliestAgeDate}` +
      (row.publicationHold ? `; ${holdLabel}` : "") +
      (row.blockedByPending.length ? `; waits for ${row.blockedByPending.map(n => `#${n}`).join(", ")}` : "") +
      (row.blockedByHold.length ? `; held below by ${row.blockedByHold.map(n => `#${n}`).join(", ")}` : ""));
  }
  if (status.pending.length) lines.push("  Age and stack order do not authorize a merge.");
  lines.push(outstanding ? `Outstanding patches main ${range(outstanding)}: ${outstanding.commits.length} merged ` +
    `commit(s) to review, not a publishable set` : "Outstanding patches main: unknown");
  const commits = outstanding?.commits ?? [];
  for (const { sha, subject } of commits.slice(0, 10)) lines.push(`  ${short(sha)} ${subject}`);
  if (commits.length > 10) lines.push(`  … ${commits.length - 10} more (see --json)`);
  for (const blocker of status.blockers) {
    lines.push(`Blocker${blocker.pullRequest === null ? "" : ` (#${blocker.pullRequest})`}: ${blocker.message}`);
  }
  return lines.join("\n");
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
    if (values.help) console.log("Usage: mise run publication:status [--json]");
    else {
      const status = discoverPublicationStatus();
      console.log(renderPublicationStatus(status, values.json));
      if (status.blockers.length) process.exitCode = 1;
    }
  } catch (error) {
    console.error(`publication:status: ${message(error)}`);
    process.exitCode = 1;
  }
}
