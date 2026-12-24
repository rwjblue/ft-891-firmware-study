import { spawnSync } from "node:child_process";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

function exists(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    return false;
  }
}

function configuredWorktree(): string | undefined {
  if (process.env.GIT_WORK_TREE) return process.env.GIT_WORK_TREE;
  if (!process.env.GIT_DIR) return;
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 0) return result.stdout.replace(/\n$/, "");
}

/** Resolve an existing physical directory outside any Git or jj checkout. */
export function privateParent(dir: string): string {
  const parent = realpathSync.native(dir);
  const outsideGitJj = "private files must be outside Git/jj";
  if (!statSync(parent).isDirectory()) throw new Error(outsideGitJj);

  // An explicit or configured worktree may have no .git marker. Compare directory identity
  // so alternate spellings (e.g. case-insensitive paths) cannot hide it.
  const worktree = configuredWorktree();
  const worktreeStat = worktree ? statSync(worktree, { bigint: true, throwIfNoEntry: false }) : undefined;
  for (let current = parent; ; current = dirname(current)) {
    if (exists(join(current, ".git")) || exists(join(current, ".jj"))) throw new Error(outsideGitJj);
    if (worktreeStat) {
      const stat = statSync(current, { bigint: true });
      if (stat.dev === worktreeStat.dev && stat.ino === worktreeStat.ino) throw new Error(outsideGitJj);
    }
    if (current === dirname(current)) break;
  }

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const probe = spawnSync("git", ["-C", parent, "rev-parse", "--git-dir"], {
    env: { ...env, LC_ALL: "C", GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" }, encoding: "utf8",
  });
  if (probe.error) throw probe.error;
  if (probe.status !== 128 || probe.stderr.replace(/\n+$/, "") !==
      "fatal: not a git repository (or any of the parent directories): .git") {
    throw new Error("could not confirm private directory is outside Git");
  }
  return parent;
}

/** Resolve an unused destination under an existing physical parent outside Git/jj. */
export function privateOutputPath(path: string): string {
  // Remove standalone '.', but preserve '..' after a symlink for the OS to resolve.
  path = `${path.startsWith("/") ? "/" : ""}${path.split("/").filter(part => part && part !== ".").join("/")}`;
  const name = basename(path);
  if (!name || name === ".." || exists(path)) {
    throw new Error("choose a new private output directory; refusing an existing path");
  }
  return join(privateParent(dirname(path)), name);
}
