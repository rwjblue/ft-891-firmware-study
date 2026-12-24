// Run a publication task under the shared local writer lock (Linux/macOS, pure Node).

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const MAX_ACQUIRE_ATTEMPTS = 16;
const RECLAIM_WAIT_MS = 25;
const WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(4));
const HANDOFF_ENV = "FT891_PUBLICATION_LOCK_HANDOFF";

const PERL_LEGACY_FLOCK_SCRIPT = `
use strict;
use warnings;
use Fcntl qw(:flock);
my ($path, $expected_dev, $expected_ino) = @ARGV;
open(my $fh, "+<", $path) or exit 2;
my ($dev, $ino, $size) = (stat($fh))[0, 1, 7];
exit 3 if !defined($ino) || $dev != $expected_dev || $ino != $expected_ino || $size != 0;
flock($fh, LOCK_EX | LOCK_NB) or exit 1;
my ($ldev, $lino, $lsize) = (lstat($path))[0, 1, 7];
exit 3 if !defined($lino) || $ldev != $expected_dev || $lino != $expected_ino || $lsize != 0;
unlink($path) or exit 4;
exit 0;
`;

export interface LockPayload {
  pid: number;
  token: string;
  createdAt: string;
}

export interface AcquiredLock {
  lockPath: string;
  payload: LockPayload;
  dev: bigint;
  ino: bigint;
}

interface LockEntry {
  payload: LockPayload | null;
  dev: bigint;
  ino: bigint;
  size: bigint;
  isFile: boolean;
}

export function resolvePublicationLockPath(env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(stateHome, "ft891-publication", "writer.lock");
}

function errnoCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = lstatSync(filePath);
    return (stat.isFile() || stat.isSymbolicLink()) && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function parseLinuxProcState(statContent: string): string | undefined {
  const closeParen = statContent.lastIndexOf(")");
  if (closeParen < 0) return undefined;
  return statContent.slice(closeParen + 1).trimStart()[0];
}

export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "EPERM") return true;
    if (code === "ESRCH") return false;
    throw error;
  }
  if (process.platform === "linux") {
    try {
      const state = parseLinuxProcState(readFileSync(`/proc/${pid}/stat`, "utf8"));
      if (state === "Z" || state === "X" || state === "x") {
        return false;
      }
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return false;
      // If /proc is unavailable or unreadable, fail closed (treat PID as alive).
    }
  }
  return true;
}

function parseLockPayload(raw: string): LockPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.pid !== "number" ||
    !Number.isSafeInteger(obj.pid) ||
    obj.pid <= 0 ||
    typeof obj.token !== "string" ||
    obj.token.length === 0 ||
    typeof obj.createdAt !== "string" ||
    obj.createdAt.length === 0
  ) {
    return null;
  }
  return { pid: obj.pid, token: obj.token, createdAt: obj.createdAt };
}

function readLockEntry(lockPath: string): LockEntry | null {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(lockPath, { bigint: true });
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  if (!stat.isFile()) {
    return { payload: null, dev: stat.dev, ino: stat.ino, size: stat.size, isFile: false };
  }
  let raw: string;
  try {
    raw = readFileSync(lockPath, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  return {
    payload: parseLockPayload(raw),
    dev: stat.dev,
    ino: stat.ino,
    size: stat.size,
    isFile: true,
  };
}

function tryAtomicLinkLock(targetPath: string, payload: LockPayload): AcquiredLock | null {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.writer.lock.tmp.${payload.pid}.${payload.token}`);
  const serialized = `${JSON.stringify(payload)}\n`;
  // Create lockfiles read-only (0o400) so the retired Python wrapper's open("a")
  // fails closed with EACCES if an older checkout starts while this lock is held.
  writeFileSync(tmpPath, serialized, { flag: "wx", mode: 0o400, encoding: "utf8" });
  try {
    const stat = lstatSync(tmpPath, { bigint: true });
    try {
      linkSync(tmpPath, targetPath);
      return { lockPath: targetPath, payload, dev: stat.dev, ino: stat.ino };
    } catch (error) {
      if (errnoCode(error) === "EEXIST") {
        return null;
      }
      throw error;
    }
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch (error) {
      if (errnoCode(error) !== "ENOENT") {
        // Best-effort temp cleanup.
      }
    }
  }
}

export function releasePublicationLock(lock: AcquiredLock): void {
  const current = readLockEntry(lock.lockPath);
  if (
    !current ||
    !current.isFile ||
    !current.payload ||
    current.dev !== lock.dev ||
    current.ino !== lock.ino ||
    current.payload.token !== lock.payload.token ||
    current.payload.pid !== lock.payload.pid
  ) {
    return;
  }
  try {
    unlinkSync(lock.lockPath);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

function releaseLockByToken(lockPath: string, token: string, allowedPids: readonly number[]): void {
  const current = readLockEntry(lockPath);
  if (
    !current ||
    !current.isFile ||
    !current.payload ||
    current.payload.token !== token ||
    !allowedPids.includes(current.payload.pid)
  ) {
    return;
  }
  try {
    unlinkSync(lockPath);
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") {
      throw error;
    }
  }
}

function withReclaimLock<T>(lockPath: string, fn: () => T): T | undefined {
  const reclaimPath = `${lockPath}.reclaim`;
  const reclaimPayload: LockPayload = {
    pid: process.pid,
    token: randomBytes(16).toString("hex"),
    createdAt: new Date().toISOString(),
  };

  let reclaimLock = tryAtomicLinkLock(reclaimPath, reclaimPayload);
  if (!reclaimLock) {
    // Another process is reclaiming or crashed mid-reclaim.
    const existingReclaim = readLockEntry(reclaimPath);
    if (existingReclaim?.isFile && existingReclaim.payload && !isPidAlive(existingReclaim.payload.pid)) {
      const recheck = readLockEntry(reclaimPath);
      if (
        recheck &&
        recheck.isFile &&
        recheck.dev === existingReclaim.dev &&
        recheck.ino === existingReclaim.ino &&
        recheck.payload?.token === existingReclaim.payload.token
      ) {
        try {
          unlinkSync(reclaimPath);
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") throw error;
        }
      }
      reclaimLock = tryAtomicLinkLock(reclaimPath, reclaimPayload);
    }
    if (!reclaimLock) {
      Atomics.wait(WAIT_BUFFER, 0, 0, RECLAIM_WAIT_MS);
      return undefined;
    }
  }

  try {
    return fn();
  } finally {
    releasePublicationLock(reclaimLock);
  }
}

function tryReclaimStaleLock(
  lockPath: string,
  observed: { payload: LockPayload; dev: bigint; ino: bigint },
): boolean {
  return (
    withReclaimLock(lockPath, () => {
      const current = readLockEntry(lockPath);
      if (
        current &&
        current.isFile &&
        current.dev === observed.dev &&
        current.ino === observed.ino &&
        current.payload?.token === observed.payload.token &&
        current.payload?.pid === observed.payload.pid &&
        !isPidAlive(observed.payload.pid)
      ) {
        try {
          unlinkSync(lockPath);
          return true;
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") throw error;
        }
      }
      return false;
    }) ?? false
  );
}

function tryMigrateLegacyEmptyLock(
  lockPath: string,
  observed: { dev: bigint; ino: bigint },
): "reclaimed" | "busy" | "retry" {
  // The retired Python flock wrapper permanently left an empty (0-byte) writer.lock
  // on disk after exiting. Probe flock(2) via a standard OS binary so an idle legacy
  // file migrates seamlessly while an actively flock-held legacy task still blocks.
  const outcome = withReclaimLock(lockPath, (): "reclaimed" | "busy" | "retry" => {
    const current = readLockEntry(lockPath);
    if (!current || !current.isFile || current.size !== 0n || current.dev !== observed.dev || current.ino !== observed.ino) {
      return "retry";
    }

    const perlPath = ["/usr/bin/perl", "/bin/perl"].find(isExecutableFile);
    if (perlPath) {
      const probe = spawnSync(
        perlPath,
        ["-e", PERL_LEGACY_FLOCK_SCRIPT, lockPath, String(observed.dev), String(observed.ino)],
        { encoding: "utf8" },
      );
      if (probe.error) {
        throw new Error(
          `Could not verify legacy empty publication lock at ${lockPath}: ${probe.error.message}`,
        );
      }
      if (probe.status === 0) return "reclaimed";
      if (probe.status === 1) return "busy";
      if (probe.status === 2 || probe.status === 3) return "retry";
      throw new Error(
        `Could not migrate legacy empty publication lock at ${lockPath} (probe exit ${probe.status}): ${probe.stderr.trim()}`,
      );
    }

    const flockPath = ["/usr/bin/flock", "/bin/flock"].find(isExecutableFile);
    if (flockPath) {
      const probe = spawnSync(flockPath, ["-n", lockPath, "/usr/bin/env", "true"], {
        encoding: "utf8",
      });
      if (probe.error) {
        throw new Error(
          `Could not verify legacy empty publication lock at ${lockPath}: ${probe.error.message}`,
        );
      }
      if (probe.status === 1) return "busy";
      if (probe.status === 0) {
        const recheck = readLockEntry(lockPath);
        if (
          recheck &&
          recheck.isFile &&
          recheck.size === 0n &&
          recheck.dev === observed.dev &&
          recheck.ino === observed.ino
        ) {
          try {
            unlinkSync(lockPath);
            return "reclaimed";
          } catch (error) {
            if (errnoCode(error) !== "ENOENT") throw error;
          }
        }
        return "retry";
      }
      throw new Error(
        `Could not verify legacy empty publication lock at ${lockPath} (flock exit ${probe.status}): ${probe.stderr.trim()}`,
      );
    }

    throw new Error(
      `Found empty legacy publication lock at ${lockPath}, but neither /usr/bin/perl nor /usr/bin/flock is available to verify it; remove it manually if no legacy publication task is running.`,
    );
  });

  return outcome ?? "retry";
}

export function acquirePublicationLock(lockPath: string = resolvePublicationLockPath()): AcquiredLock {
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const payload: LockPayload = {
      pid: process.pid,
      token: randomBytes(16).toString("hex"),
      createdAt: new Date().toISOString(),
    };
    const acquired = tryAtomicLinkLock(lockPath, payload);
    if (acquired) {
      return acquired;
    }

    const existing = readLockEntry(lockPath);
    if (!existing) {
      // Released concurrently between linkSync and read; retry immediately.
      continue;
    }
    if (existing.isFile && existing.size === 0n) {
      const migrated = tryMigrateLegacyEmptyLock(lockPath, {
        dev: existing.dev,
        ino: existing.ino,
      });
      if (migrated === "busy") {
        throw new Error(
          `Another local firmware publication task holds ${lockPath}; retry after it exits.`,
        );
      }
      continue;
    }
    if (!existing.isFile || !existing.payload) {
      throw new Error(
        `Corrupt or unrecognized publication lock at ${lockPath}; inspect and remove it manually if no publication task is running.`,
      );
    }
    if (isPidAlive(existing.payload.pid)) {
      throw new Error(
        `Another local firmware publication task holds ${lockPath}; retry after it exits.`,
      );
    }

    tryReclaimStaleLock(lockPath, {
      payload: existing.payload,
      dev: existing.dev,
      ino: existing.ino,
    });
  }

  throw new Error(
    `Another local firmware publication task holds ${lockPath}; retry after it exits.`,
  );
}

function claimLockOwnershipInChild(handoff: {
  lockPath: string;
  token: string;
  createdAt: string;
}): void {
  // Transfer lock PID ownership to the actual publication child before user code runs,
  // serialized through the reclaim lock so a concurrent reclaimer cannot race the rename.
  let claimed: AcquiredLock | null = null;
  for (let attempt = 0; attempt < MAX_ACQUIRE_ATTEMPTS; attempt++) {
    const result = withReclaimLock(handoff.lockPath, (): AcquiredLock | "lost" => {
      const current = readLockEntry(handoff.lockPath);
      if (!current || !current.isFile || !current.payload || current.payload.token !== handoff.token) {
        return "lost";
      }
      const nextPayload: LockPayload = {
        pid: process.pid,
        token: handoff.token,
        createdAt: handoff.createdAt,
      };
      const dir = dirname(handoff.lockPath);
      const tmpPath = join(dir, `.writer.lock.handoff.${process.pid}.${handoff.token}`);
      writeFileSync(tmpPath, `${JSON.stringify(nextPayload)}\n`, {
        flag: "wx",
        mode: 0o400,
        encoding: "utf8",
      });
      try {
        const stat = lstatSync(tmpPath, { bigint: true });
        renameSync(tmpPath, handoff.lockPath);
        return {
          lockPath: handoff.lockPath,
          payload: nextPayload,
          dev: stat.dev,
          ino: stat.ino,
        };
      } catch (error) {
        try {
          unlinkSync(tmpPath);
        } catch {
          // Best-effort temp cleanup.
        }
        throw error;
      }
    });

    if (result === "lost") {
      console.error(
        `Publication lock at ${handoff.lockPath} was lost before child startup; aborting.`,
      );
      process.exit(1);
    }
    if (result) {
      claimed = result;
      break;
    }
  }

  if (!claimed) {
    console.error(
      `Could not transfer publication lock ownership at ${handoff.lockPath}; aborting.`,
    );
    process.exit(1);
  }

  const owned = claimed;
  process.on("exit", () => {
    try {
      releasePublicationLock(owned);
    } catch {
      // Best-effort unlock on child exit.
    }
  });
}

function runLocked(childArgs: readonly string[]): void {
  if (childArgs.length === 0) {
    console.error("Usage: node tools/publication-lock.ts <script> [args...]");
    process.exit(2);
  }

  const lockPath = resolvePublicationLockPath();
  let lock: AcquiredLock;
  try {
    lock = acquirePublicationLock(lockPath);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  let childPid: number | undefined;
  let childExited = false;
  let released = false;
  const releaseOnce = () => {
    if (released) return;
    // Never unlink while a spawned child may still be running; ownership belongs to the child.
    if (childPid !== undefined && !childExited) return;
    released = true;
    try {
      const allowedPids = childPid !== undefined ? [process.pid, childPid] : [process.pid];
      releaseLockByToken(lock.lockPath, lock.payload.token, allowedPids);
    } catch {
      // Best-effort unlock on exit.
    }
  };

  process.on("exit", releaseOnce);

  const handoff = JSON.stringify({
    lockPath: lock.lockPath,
    token: lock.payload.token,
    createdAt: lock.payload.createdAt,
  });
  const preloadUrl = pathToFileURL(import.meta.filename).href;
  const child = spawn(process.execPath, ["--import", preloadUrl, ...childArgs], {
    stdio: "inherit",
    env: { ...process.env, [HANDOFF_ENV]: handoff },
  });
  childPid = child.pid;

  const forwardedSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const handlers = new Map<(typeof forwardedSignals)[number], () => void>();
  for (const sig of forwardedSignals) {
    const handler = () => {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(sig);
        } catch {
          // Child already exited.
        }
      }
    };
    handlers.set(sig, handler);
    process.on(sig, handler);
  }

  const cleanupHandlers = () => {
    for (const [sig, handler] of handlers) {
      process.off(sig, handler);
    }
  };

  child.on("error", (error) => {
    childExited = true;
    cleanupHandlers();
    releaseOnce();
    console.error(`publication-lock: failed to start child process: ${error.message}`);
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    childExited = true;
    cleanupHandlers();
    releaseOnce();
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
}

if (import.meta.main) {
  delete process.env[HANDOFF_ENV];
  runLocked(process.argv.slice(2));
} else if (process.env[HANDOFF_ENV]) {
  const raw = process.env[HANDOFF_ENV];
  delete process.env[HANDOFF_ENV];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error(`Invalid ${HANDOFF_ENV} payload; aborting.`);
    process.exit(1);
  }
  const obj = parsed as Record<string, unknown>;
  if (
    !obj ||
    typeof obj !== "object" ||
    typeof obj.lockPath !== "string" ||
    typeof obj.token !== "string" ||
    typeof obj.createdAt !== "string"
  ) {
    console.error(`Malformed ${HANDOFF_ENV} payload; aborting.`);
    process.exit(1);
  }
  claimLockOwnershipInChild({
    lockPath: obj.lockPath,
    token: obj.token,
    createdAt: obj.createdAt,
  });
}
