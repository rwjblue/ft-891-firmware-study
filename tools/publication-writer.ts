import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { command, message, sha, study, type CommandEnv } from "./publication-verification.ts";

export const publicationWriterRef = "refs/heads/publication-writer-lock";
type Operation = "prepare" | "merge" | "collapse";
export interface PublicationWriteGuard {
  requireRecovery(): void;
  confirmSettled(): void;
}

export function withPublicationWriter<T>(operation: Operation, dryRun: boolean, use: (guard: PublicationWriteGuard) => T,
  { remote = `https://github.com/${study}.git`, log = console.error, token }: {
    remote?: string; log?: (line: string) => void; token?: string;
  } = {}): T {
  let needsRecovery = false;
  const guard = {
    requireRecovery() { needsRecovery = true; },
    confirmSettled() { needsRecovery = false; },
  };
  if (dryRun) return use(guard);
  if (token !== undefined && !token) throw new Error("GitHub App publication writer requires a non-empty token");

  const scratch = mkdtempSync(join(tmpdir(), "ft891-publication-lock-"));
  const gitEnv: CommandEnv = {
    PATH: process.env.PATH, HOME: homedir(), XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, LC_ALL: "C",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GH_HOST: "github.com", GH_PROMPT_DISABLED: "1",
    ...(token !== undefined
      ? { GH_TOKEN: token }
      : { GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN }),
    GIT_AUTHOR_NAME: "FT-891 publication lock", GIT_AUTHOR_EMAIL: "publication-lock@users.noreply.github.com",
    GIT_COMMITTER_NAME: "FT-891 publication lock", GIT_COMMITTER_EMAIL: "publication-lock@users.noreply.github.com",
  };
  const git = (args: string[], input?: string) => command(scratch, gitEnv, "git", args, input).output;
  const push = (expected: string, source: string, receipt: string) => {
    const output = git(["-c", "core.hooksPath=/dev/null", "-c", "credential.helper=!gh auth git-credential",
      "push", "--porcelain", "--no-follow-tags", `--force-with-lease=${publicationWriterRef}:${expected}`,
      "--", remote, `${source}:${publicationWriterRef}`]);
    if (!output.split("\n").includes(receipt)) throw new Error("Missing exact Git push acknowledgement");
  };
  try {
    git(["init", "--quiet", "--bare", "--template="]);
    const tree = git(["mktree"], "");
    const owner = git(["commit-tree", "--no-gpg-sign", tree], `Firmware publication writer: ${operation}\n\nClaim: ${randomUUID()}\n`);
    if (!sha(owner)) throw new Error("Could not construct unique publication writer claim");
    try {
      push("", owner, `*\t${owner}:${publicationWriterRef}\t[new branch]`);
    } catch (error) {
      const detail = token !== undefined ? "git push failed" : message(error);
      throw new Error(`Publication writer claim ${publicationWriterRef} at ${owner} could not be acquired: ${detail}. ` +
        "No batch operation ran. Check for an active writer or uncertain claim; see Publishing a mod.");
    }
    log(`Publication writer claimed ${publicationWriterRef} at ${owner} (${operation}).`);
    try {
      return use(guard);
    } finally {
      if (needsRecovery) {
        log(`Publication writer retained ${publicationWriterRef} at ${owner}. Reconcile the operation before releasing it; see Publishing a mod.`);
      } else {
        try {
          push(owner, "", `-\t:${publicationWriterRef}\t[deleted]`);
        } catch (error) {
          const detail = token !== undefined ? "git push failed" : message(error);
          throw new Error(`Could not confirm release of ${publicationWriterRef} at ${owner}: ${detail}. ` +
            "Inspect the exact claim and operation before retrying; see Publishing a mod.");
        }
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
