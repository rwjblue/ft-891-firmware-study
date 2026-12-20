import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { submitAsyncMerge, type AsyncMergeOptions, type Submit } from "./publication-merge-github.ts";
import { branch, command, digest, isVerifiedPublicationAppCommit, publicationAppBot as bot, sha, sourceRoot, studyApi,
  type Cut, type PublicationWorkspace } from "./publication-verification.ts";
import type { GitHubRead } from "./publication-status.ts";
import type { PublicationWriteGuard } from "./publication-writer.ts";

const gitApi = `${studyApi}/git`;
const appWriteEndpoint = /^(?:git\/(?:blobs|trees|commits|refs)|pulls|stacks(?:\/[1-9]\d*\/add)?)$/;
const appEnv = (token: string) => ({ PATH: process.env.PATH, HOME: homedir(), GH_TOKEN: token, GH_PROMPT_DISABLED: "1" });

function appApi(method: "GET" | "POST", endpoint: string, fields?: object, paginate = false, explicitToken?: string) {
  const token = explicitToken ?? process.env.GH_TOKEN;
  if (!token) throw new Error("GitHub App publication requires a job-scoped installation token in GH_TOKEN");
  try {
    return JSON.parse(command(sourceRoot, appEnv(token), "gh",
      ["api", "--hostname", "github.com", "--method", method, "-H", "X-GitHub-Api-Version: 2026-03-10",
        ...(fields ? ["--input", "-"] : []), ...(paginate ? ["--paginate", "--slurp"] : []), endpoint],
      fields && digest(fields)).output) as unknown;
  } catch {
    // Do not surface gh diagnostics or raw responses from the credentialed path.
    throw new Error(`GitHub App ${method} ${endpoint} failed`);
  }
}

function checkedAppWrite(endpoint: string, fields: object, token?: string) {
  if (!endpoint.startsWith(`${studyApi}/`) || !appWriteEndpoint.test(endpoint.slice(studyApi.length + 1))) {
    throw new Error("Unexpected GitHub App publication write endpoint");
  }
  return appApi("POST", endpoint, fields, false, token);
}

export function createPublicationAppClient(token: string) {
  if (!token) throw new Error("GitHub App publication requires a non-empty installation token");
  const read: GitHubRead = (endpoint, paginate = false) => appApi("GET", endpoint, undefined, paginate, token);
  const write = (endpoint: string, fields: object) => checkedAppWrite(endpoint, fields, token);
  const submitMerge: Submit = (number: number, options: AsyncMergeOptions) => submitAsyncMerge(number, options, appEnv(token), true);
  return { read, write, submitMerge };
}

export const readPublicationAppGitHub: GitHubRead = (endpoint, paginate) => appApi("GET", endpoint, undefined, paginate);
export function writePublicationAppGitHub(endpoint: string, fields: object) {
  return checkedAppWrite(endpoint, fields);
}

type GitCommit = Parameters<typeof isVerifiedPublicationAppCommit>[0] & {
  sha?: string; tree?: { sha?: string }; parents?: { sha?: string }[]; message?: string;
};

export function stageAppPublicationBranch({ candidate, git, env }: Pick<PublicationWorkspace, "candidate" | "git" | "env">, {
  tree, parent, body, cut, revision, outputs, read, write, writer,
}: { tree: string; parent: string; body: string; cut: Cut; revision: number; outputs: string[];
  read: GitHubRead; write: typeof writePublicationAppGitHub; writer: PublicationWriteGuard }) {
  if (![tree, parent, cut.selected].every(sha) || !/^\d{4}-\d{2}-\d{2}$/.test(cut.day) || cut.collapse ||
      !Number.isSafeInteger(revision) || revision <= 0 || !body.endsWith("\n")) {
    throw new Error("Invalid GitHub App publication candidate");
  }
  const inStudy = (...args: string[]) => git(candidate, ...args);
  const baseTree = inStudy("rev-parse", `${parent}^{tree}`);
  const snapshot = `data/firmware-distributions/${revision}.json`;
  const note = `changelog/${cut.day}/firmware-distribution-${revision}.toml`;
  const generated = new Set(outputs);
  const metadata = new Set(["data/patches-web.toml", "data/distribution-notes.json", "site/web/catalog.js", "site/web/patch_evidence.js", "site/web/patcher.js"]);
  const delta = inStudy("diff-tree", "-r", "--raw", "-z", "--no-commit-id", "--no-abbrev", "--no-renames", baseTree, tree, "--").split("\0");
  const changes = [];
  // Validate the complete delta before reading any blob or contacting the write API.
  for (let i = 0; i < delta.length - 1; i += 2) {
    const path = delta[i + 1];
    const added = path === snapshot || path === note;
    const bundledPatch = /^site\/web\/patches\/[a-z0-9-]+\.patch\.json$/.test(path);
    const match = /^:(000000|100644) 100644 [0-9a-f]{40} ([0-9a-f]{40}) ([AM])$/.exec(delta[i]);
    if (!match || !generated.has(path) || (!added && !metadata.has(path) && !bundledPatch) ||
        match[1] !== (added ? "000000" : "100644") || match[3] !== (added ? "A" : "M")) {
      throw new Error("GitHub App publication tree contains a change outside the generated allowlist");
    }
    changes.push({ path, sha: match[2], mode: "100644", type: "blob" });
  }
  if (!changes.some(change => change.path === snapshot) || !changes.some(change => change.path === note)) {
    throw new Error("GitHub App publication tree lacks the expected new snapshot and note");
  }

  const user = read(`users/${encodeURIComponent(bot)}`) as { id?: number; login?: string; type?: string };
  if (user?.login !== bot || user.type !== "Bot" || typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) {
    throw new Error("Could not verify the GitHub App bot account");
  }
  const botId = user.id;
  function verifyCommit(commit: GitCommit, head: string) {
    if (commit?.sha !== head || commit.tree?.sha !== tree || !Array.isArray(commit.parents) ||
        commit.parents.length !== 1 || commit.parents[0]?.sha !== parent ||
        (commit.message !== body && commit.message !== body.slice(0, -1))) {
      throw new Error("GitHub App commit does not match the expected SHA, tree, parent and message");
    }
    if (!isVerifiedPublicationAppCommit(commit, botId)) {
      throw new Error("GitHub did not verify the expected App bot commit");
    }
  }
  const postObject = (object: "blobs" | "trees" | "commits", fields: object) => {
    writer.requireRecovery();
    const result = write(`${gitApi}/${object}`, fields);
    writer.confirmSettled(); // An acknowledged object write cannot move a branch.
    return result as { sha?: string };
  };
  for (const change of changes) {
    const bytes = execFileSync("git", ["cat-file", "blob", change.sha], { cwd: candidate, env, timeout: 60_000,
      maxBuffer: 32 * 1024 * 1024 });
    if (postObject("blobs", { content: bytes.toString("base64"), encoding: "base64" })?.sha !== change.sha) {
      throw new Error("GitHub App blob SHA does not match the staged blob");
    }
  }
  if (postObject("trees", { base_tree: baseTree, tree: changes })?.sha !== tree) {
    throw new Error("GitHub App tree SHA does not match the staged tree");
  }
  // GitHub signs a Git Database API commit made by an App when all custom identity and signature fields are omitted.
  const commit = postObject("commits", { message: body, tree, parents: [parent] }) as GitCommit;
  const head = commit?.sha;
  if (!sha(head)) throw new Error("GitHub App did not return a commit SHA");
  verifyCommit(commit, head);
  verifyCommit(read(`${gitApi}/commits/${head}`) as GitCommit, head);

  return {
    head,
    create() {
      const headRef = `heads/${branch(cut.selected)}`;
      const ref = `refs/${headRef}`;
      const verifyRef = (value: unknown) => {
        const data = value as { ref?: string; object?: { sha?: string; type?: string } };
        if (data?.ref !== ref || data.object?.sha !== head || data.object?.type !== "commit") {
          throw new Error("GitHub App publication ref does not match the exact signed commit");
        }
      };
      writer.requireRecovery();
      // Create Reference is an atomic create-only operation. Never update or fall back to push.
      verifyRef(write(`${gitApi}/refs`, { ref, sha: head }));
      verifyRef(read(`${gitApi}/ref/${headRef}`));
    },
  };
}
