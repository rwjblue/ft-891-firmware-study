// Offline tests for tools/publication-lock.ts and mise/tasks/publication/* exclusion.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { isPidAlive, parseLinuxProcState } from "../tools/publication-lock.ts";

const ROOT = resolve(import.meta.dirname, "..");
const TASKS = ["prepare", "merge", "collapse"] as const;

interface LockFixture {
  root: string;
  stateHome: string;
  lockPath: string;
  env: Record<string, string>;
  checkouts: [string, string];
  command: (task: string) => [string, ...string[]];
  runTask: (task: string, checkoutIndex?: 0 | 1) => ReturnType<typeof spawnSync>;
}

function createLockFixture(t: TestContext): LockFixture {
  const root = mkdtempSync(join(tmpdir(), "ft891-pub-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  // Only node is on PATH (no python, no external lock binary).
  symlinkSync(process.execPath, join(binDir, "node"));

  const stateHome = join(root, "state");
  const lockPath = join(stateHome, "ft891-publication", "writer.lock");
  const env: Record<string, string> = {
    PATH: binDir,
    HOME: root,
    XDG_STATE_HOME: stateHome,
  };

  const checkouts: [string, string] = [join(root, "first"), join(root, "second")];
  for (const checkout of checkouts) {
    const modules = join(checkout, "node_modules", "typescript", "bin");
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(modules, "tsc"), "");
    symlinkSync(join(ROOT, "mise"), join(checkout, "mise"), "dir");

    const toolsDir = join(checkout, "tools");
    mkdirSync(toolsDir, { recursive: true });
    symlinkSync(join(ROOT, "tools", "publication-lock.ts"), join(toolsDir, "publication-lock.ts"));
    for (const task of TASKS) {
      writeFileSync(
        join(toolsDir, `publication-${task}.ts`),
        `const label = "tools/publication-${task}.ts";\n` +
          `console.log([label, ...process.argv.slice(2)].join(" "));\n` +
          `if (process.env.HOLD === "timer") {\n` +
          `  setInterval(() => {}, 1000);\n` +
          `} else if (process.env.HOLD) {\n` +
          `  process.stdin.resume();\n` +
          `  process.stdin.on("data", () => process.exit(0));\n` +
          `  process.stdin.on("end", () => process.exit(0));\n` +
          `}\n`,
        "utf8",
      );
    }
  }

  const command = (task: string): [string, ...string[]] => [
    "/bin/bash",
    join(ROOT, "mise", "tasks", "publication", task),
    "--dry-run",
  ];

  const runTask = (task: string, checkoutIndex: 0 | 1 = 1) => {
    const [cmd, ...args] = command(task);
    return spawnSync(cmd, args, {
      cwd: checkouts[checkoutIndex],
      env,
      encoding: "utf8",
      timeout: 5000,
    });
  };

  return { root, stateHome, lockPath, env, checkouts, command, runTask };
}

async function readFirstLine(stream: NodeJS.ReadableStream, timeoutMs = 5000): Promise<string> {
  return await new Promise<string>((resolveLine, rejectLine) => {
    let buf = "";
    const timer = setTimeout(() => {
      cleanup();
      rejectLine(new Error("timed out waiting for lock holder output"));
    }, timeoutMs);
    const onData = (chunk: Buffer | string) => {
      buf += chunk.toString();
      const idx = buf.indexOf("\n");
      if (idx >= 0) {
        cleanup();
        resolveLine(buf.slice(0, idx).trim());
      }
    };
    const onEnd = () => {
      cleanup();
      rejectLine(new Error(`stream ended before newline (received: ${JSON.stringify(buf)})`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
    };
    stream.on("data", onData);
    stream.on("end", onEnd);
  });
}

function waitForPidExit(pid: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolveDone, rejectDone) => {
    const poll = () => {
      if (!isPidAlive(pid)) {
        resolveDone();
        return;
      }
      if (Date.now() >= deadline) {
        rejectDone(new Error(`PID ${pid} did not exit within ${timeoutMs}ms`));
        return;
      }
      setTimeout(poll, 20);
    };
    poll();
  });
}

test("dry-run works with minimal PATH containing only node (no python or with-lock)", (t) => {
  const fx = createLockFixture(t);
  for (const task of TASKS) {
    const result = fx.runTask(task);
    assert.equal(result.status, 0, String(result.stderr));
    assert.equal(String(result.stdout).trim(), `tools/publication-${task}.ts --dry-run`);
    assert.equal(existsSync(fx.lockPath), false, `lockfile leaked after ${task}`);
  }
});

test("tasks exclude another local checkout until the active writer exits", async (t) => {
  const fx = createLockFixture(t);
  const [cmd, ...args] = fx.command("collapse");
  const holder = spawn(cmd, args, {
    cwd: fx.checkouts[0],
    env: { ...fx.env, HOLD: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let holderStderr = "";
  holder.stderr.on("data", (chunk) => {
    holderStderr += chunk.toString();
  });
  t.after(() => {
    if (holder.exitCode === null && holder.signalCode === null) {
      holder.kill("SIGKILL");
    }
  });

  const line = await readFirstLine(holder.stdout);
  assert.equal(line, "tools/publication-collapse.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), true);

  for (const task of TASKS) {
    const blocked = fx.runTask(task, 1);
    assert.notEqual(blocked.status, 0);
    assert.match(String(blocked.stderr), /Another local firmware publication task holds/);
    assert.equal(blocked.stdout, "");
  }

  holder.stdin.end("release\n");
  const exitCode = await new Promise<number | null>((resolveExit) => {
    holder.on("exit", (code) => resolveExit(code));
  });
  assert.equal(exitCode, 0, holderStderr);
  assert.equal(existsSync(fx.lockPath), false);

  const released = fx.runTask("prepare", 1);
  assert.equal(released.status, 0, String(released.stderr));
  assert.equal(String(released.stdout).trim(), "tools/publication-prepare.ts --dry-run");
});

test("SIGKILL on wrapper preserves exclusion while child lives, and reclaims lock after child dies", async (t) => {
  const fx = createLockFixture(t);
  const [cmd, ...args] = fx.command("merge");
  const holder = spawn(cmd, args, {
    cwd: fx.checkouts[0],
    env: { ...fx.env, HOLD: "timer" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let childPid: number | undefined;
  t.after(() => {
    if (holder.exitCode === null && holder.signalCode === null) {
      holder.kill("SIGKILL");
    }
    if (childPid !== undefined) {
      try {
        process.kill(childPid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  });

  const line = await readFirstLine(holder.stdout);
  assert.equal(line, "tools/publication-merge.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), true);

  const lockContent = JSON.parse(readFileSync(fx.lockPath, "utf8")) as {
    pid: number;
    token: string;
    createdAt: string;
  };
  childPid = lockContent.pid;
  // Lock ownership must have transferred to the actual publication child, not the wrapper.
  assert.notEqual(childPid, holder.pid);

  // Hard-kill ONLY the wrapper while keeping stdin open so the publication child stays alive.
  holder.kill("SIGKILL");
  await new Promise<void>((resolveExit) => {
    holder.on("exit", () => resolveExit());
  });

  // Another checkout must STILL be excluded while the surviving child holds the lock.
  const blocked = fx.runTask("prepare", 1);
  assert.notEqual(blocked.status, 0);
  assert.match(String(blocked.stderr), /Another local firmware publication task holds/);
  assert.equal(blocked.stdout, "");

  // Now hard-kill the surviving child so the lockfile becomes genuinely stale (dead PID on disk).
  process.kill(childPid, "SIGKILL");
  await waitForPidExit(childPid);
  assert.equal(existsSync(fx.lockPath), true, "expected stale lockfile to remain after child SIGKILL");

  const recovered = fx.runTask("prepare", 1);
  assert.equal(recovered.status, 0, String(recovered.stderr));
  assert.equal(String(recovered.stdout).trim(), "tools/publication-prepare.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), false, "lockfile should be cleaned up after reclaimed run");
});

test("legacy empty writer.lock migrates when idle and still blocks while flock-held", async (t) => {
  const fx = createLockFixture(t);
  mkdirSync(join(fx.stateHome, "ft891-publication"), { recursive: true });
  writeFileSync(fx.lockPath, "", "utf8");

  // 1. An idle 0-byte writer.lock left by the retired Python wrapper migrates seamlessly.
  const migrated = fx.runTask("prepare", 1);
  assert.equal(migrated.status, 0, String(migrated.stderr));
  assert.equal(String(migrated.stdout).trim(), "tools/publication-prepare.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), false);

  // 2. An actively flock-held 0-byte writer.lock from an older checkout still blocks new tasks.
  writeFileSync(fx.lockPath, "", "utf8");
  const perlPath = ["/usr/bin/perl", "/bin/perl"].find((p) => existsSync(p));
  assert.ok(perlPath, "expected perl to simulate legacy flock owner");
  const legacyHolder = spawn(
    perlPath,
    [
      "-MFcntl=:flock",
      "-e",
      '$|=1; open(my $fh, ">>", $ARGV[0]) or die $!; flock($fh, LOCK_EX | LOCK_NB) or die $!; print "locked\\n"; <STDIN>;',
      fx.lockPath,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  t.after(() => {
    if (legacyHolder.exitCode === null && legacyHolder.signalCode === null) {
      legacyHolder.kill("SIGKILL");
    }
  });

  const ready = await readFirstLine(legacyHolder.stdout);
  assert.equal(ready, "locked");

  const blocked = fx.runTask("merge", 1);
  assert.notEqual(blocked.status, 0);
  assert.match(String(blocked.stderr), /Another local firmware publication task holds/);
  assert.equal(blocked.stdout, "");
  assert.equal(existsSync(fx.lockPath), true, "active legacy flock lockfile must not be deleted");

  legacyHolder.stdin.end("done\n");
  await new Promise<void>((resolveExit) => {
    legacyHolder.on("exit", () => resolveExit());
  });

  const afterLegacyExit = fx.runTask("collapse", 1);
  assert.equal(afterLegacyExit.status, 0, String(afterLegacyExit.stderr));
  assert.equal(String(afterLegacyExit.stdout).trim(), "tools/publication-collapse.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), false);

  // 3. Opposite order: while the new TS lock is held, an older checkout opening writer.lock
  // in append mode (as mise/publication-lock.py did) fails closed with EACCES (non-root).
  if (typeof process.getuid === "function" && process.getuid() !== 0) {
    const [cmd, ...args] = fx.command("prepare");
    const tsHolder = spawn(cmd, args, {
      cwd: fx.checkouts[0],
      env: { ...fx.env, HOLD: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    t.after(() => {
      if (tsHolder.exitCode === null && tsHolder.signalCode === null) {
        tsHolder.kill("SIGKILL");
      }
    });
    assert.equal(await readFirstLine(tsHolder.stdout), "tools/publication-prepare.ts --dry-run");
    const legacySecond = spawnSync(
      perlPath,
      [
        "-MFcntl=:flock",
        "-e",
        'open(my $fh, ">>", $ARGV[0]) or exit 13; flock($fh, LOCK_EX | LOCK_NB) or exit 11; exit 0;',
        fx.lockPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(legacySecond.status, 13, `expected legacy open(">>") to fail closed, got status=${legacySecond.status}`);
    tsHolder.stdin.end("release\n");
    const exitCode = await new Promise<number | null>((resolveExit) => {
      tsHolder.on("exit", (code) => resolveExit(code));
    });
    assert.equal(exitCode, 0);
  }
});

test("corrupt or unrecognized non-empty lockfile fails loudly without deleting it", (t) => {
  const fx = createLockFixture(t);
  mkdirSync(join(fx.stateHome, "ft891-publication"), { recursive: true });
  writeFileSync(fx.lockPath, "not valid json at all\n", "utf8");

  const result = fx.runTask("prepare", 1);
  assert.notEqual(result.status, 0);
  assert.ok(
    String(result.stderr).includes(fx.lockPath),
    `expected stderr to name lockPath (${fx.lockPath}), got: ${result.stderr}`,
  );
  assert.equal(readFileSync(fx.lockPath, "utf8"), "not valid json at all\n");
});

test("parseLinuxProcState identifies zombie and dead states even with parentheses in comm", () => {
  assert.equal(parseLinuxProcState("1234 (node (v24)) Z 1 1234 1234 0 -1"), "Z");
  assert.equal(parseLinuxProcState("1234 (node) X 1 1234 1234 0 -1"), "X");
  assert.equal(parseLinuxProcState("1234 (node) S 1 1234 1234 0 -1"), "S");
  assert.equal(parseLinuxProcState("malformed"), undefined);
});

test("SIGTERM is forwarded to child and releases the lock cleanly", async (t) => {
  const fx = createLockFixture(t);
  const [cmd, ...args] = fx.command("prepare");
  const holder = spawn(cmd, args, {
    cwd: fx.checkouts[0],
    env: { ...fx.env, HOLD: "timer" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => {
    if (holder.exitCode === null && holder.signalCode === null) {
      holder.kill("SIGKILL");
    }
  });

  const line = await readFirstLine(holder.stdout);
  assert.equal(line, "tools/publication-prepare.ts --dry-run");
  assert.equal(existsSync(fx.lockPath), true);

  holder.kill("SIGTERM");
  const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      holder.on("exit", (c, s) => resolveExit({ code: c, signal: s }));
    },
  );
  assert.ok(
    signal === "SIGTERM" || (code !== null && code !== 0),
    `unexpected exit: code=${code} signal=${signal}`,
  );
  assert.equal(existsSync(fx.lockPath), false, "lockfile should be removed after SIGTERM");

  const next = fx.runTask("merge", 1);
  assert.equal(next.status, 0, String(next.stderr));
  assert.equal(String(next.stdout).trim(), "tools/publication-merge.ts --dry-run");
});
