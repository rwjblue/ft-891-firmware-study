import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export { privateOutputPath } from "./private-output.ts";

const HELPER_SOURCE_PATH = join(import.meta.dirname, "atomic-rename-dir.c");

function isSafeRelativePath(path: string, singleComponent: boolean): boolean {
  if (!path || path.startsWith("/") || path.includes("\0")) return false;
  const parts = path.split("/");
  if (singleComponent && parts.length !== 1) return false;
  return parts.every(part => part.length > 0 && part !== "." && part !== "..");
}

function isOwnedPrivateDir(dir: string): boolean {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st || !st.isDirectory()) return false;
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
  return (st.mode & 0o022) === 0;
}

function isOwnedExecutable(file: string): boolean {
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || !st.isFile()) return false;
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
  if ((st.mode & 0o022) !== 0) return false;
  try {
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveSafeCacheDir(): string | undefined {
  const base = process.env.XDG_CACHE_HOME || (process.env.HOME ? join(process.env.HOME, ".cache") : undefined);
  if (!base) return undefined;
  try {
    const appDir = join(base, "ft891-study");
    const binDir = join(appDir, "bin");
    mkdirSync(binDir, { mode: 0o700, recursive: true });
    if (!isOwnedPrivateDir(appDir) || !isOwnedPrivateDir(binDir)) return undefined;
    return binDir;
  } catch {
    return undefined;
  }
}

function compileHelper(sourcePath: string, outputPath: string): void {
  const cc = process.env.CC || "cc";
  const result = spawnSync(
    cc,
    ["-std=c11", "-Wall", "-Wextra", "-Werror", "-O2", sourcePath, "-o", outputPath],
    { encoding: "utf8" },
  );
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : (result.stderr || result.stdout).trim();
    throw new Error(`atomic directory rename helper failed to compile (${cc}): ${detail}`);
  }
  chmodSync(outputPath, 0o700);
}

function withHelperBinary<T>(fn: (binary: string) => T): T {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("atomic directory rename unavailable; no output delivered");
  }
  const source = readFileSync(HELPER_SOURCE_PATH);
  const cc = process.env.CC || "cc";
  const hash = createHash("sha256")
    .update(source)
    .update(`\0${process.platform}\0${process.arch}\0${cc}`)
    .digest("hex")
    .slice(0, 16);

  const cacheDir = resolveSafeCacheDir();
  if (cacheDir) {
    const cached = join(cacheDir, `atomic-rename-dir-${hash}`);
    if (!isOwnedExecutable(cached)) {
      const staged = join(cacheDir, `.atomic-rename-dir-${hash}.${process.pid}.${randomBytes(4).toString("hex")}`);
      try {
        compileHelper(HELPER_SOURCE_PATH, staged);
        renameSync(staged, cached);
      } finally {
        rmSync(staged, { force: true });
      }
    }
    if (!isOwnedExecutable(cached)) {
      throw new Error("atomic directory rename helper cache is invalid");
    }
    return fn(cached);
  }

  const scratch = mkdtempSync(join(tmpdir(), "ft891-rename-"));
  try {
    chmodSync(scratch, 0o700);
    const bin = join(scratch, "atomic-rename-dir");
    compileHelper(HELPER_SOURCE_PATH, bin);
    return fn(bin);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export interface RenameDirectoryOptions {
  exchange?: boolean;
}

/**
 * Atomically publish or swap a whole directory inside `parentDir` without
 * leaving a partial or clobbered output. Uses macOS `renameatx_np`
 * (`RENAME_EXCL` / `RENAME_SWAP`) or Linux `renameat2`
 * (`RENAME_NOREPLACE` / `RENAME_EXCHANGE`) and fails closed on symlinks or
 * unsupported platforms.
 */
export function renameDirectory(
  parentDir: string,
  sourceRel: string,
  targetName: string,
  options: RenameDirectoryOptions = {},
): void {
  const { exchange = false } = options;
  if (!parentDir || parentDir.includes("\0")) {
    throw new Error("invalid parent directory for atomic rename");
  }
  if (!isSafeRelativePath(sourceRel, false)) {
    throw new Error(`invalid source path for atomic rename: ${sourceRel}`);
  }
  if (!isSafeRelativePath(targetName, true)) {
    throw new Error(`invalid target name for atomic rename: ${targetName}`);
  }

  const mode = exchange ? "exchange" : "noreplace";
  const result = withHelperBinary(binary =>
    spawnSync(binary, [mode, parentDir, sourceRel, targetName], { encoding: "utf8" }),
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status === 0) {
    return;
  }
  const detail = result.stderr.trim();
  if (result.status === 3) {
    const err = new Error("refusing an existing output") as NodeJS.ErrnoException;
    err.code = "EEXIST";
    throw err;
  }
  const err = new Error(detail || `atomic directory rename failed (status ${result.status ?? result.signal})`) as NodeJS.ErrnoException;
  if (result.status === 4) {
    err.code = detail.includes("Not a directory") ? "ENOTDIR" : "ELOOP";
  }
  throw err;
}
