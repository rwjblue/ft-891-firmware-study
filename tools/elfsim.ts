/** Auto-build and resolve the clean-room MIT Rust H8SX ELF runner (`h8sx-elf-run`).
 *
 * Provides a drop-in `h8300-elf-run --h8300sx` replacement built from the pinned
 * `rwjblue/ft891-sim` workspace (`ft891-sim-cli`).
 */

import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { cargoBuildArtifact, REPO_ROOT, simBackend } from "./simbuild.ts";

export { REPO_ROOT };

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function which(name: string): string | undefined {
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Continue searching PATH.
    }
  }
  return undefined;
}

function safeRealpath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function resolveSimPath(raw: string): string {
  if (isFile(raw)) {
    return safeRealpath(raw);
  }
  if (!raw.includes("/") && !raw.includes("\\")) {
    const found = which(raw);
    if (found) return safeRealpath(found);
    return raw;
  }
  return safeRealpath(raw);
}

/** Build and return the Rust `h8sx-elf-run` binary from `rwjblue/ft891-sim`. */
export function buildElfSim(): string {
  simBackend();
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-cli", "--bin", "h8sx-elf-run"], {
    targetName: "h8sx-elf-run",
    kind: "bin",
    repoRoot: REPO_ROOT,
  });
}

/** Return `$H8_SIM` if set, otherwise the cached Rust `h8sx-elf-run` binary. */
export function defaultSim(): string {
  const envSim = process.env.H8_SIM;
  if (envSim) {
    return resolveSimPath(envSim);
  }
  return buildElfSim();
}

/** Resolve an explicit `--sim` override or fall back to `defaultSim()`. */
export function resolveSim(explicit?: string | null): string {
  if (explicit !== undefined && explicit !== null && explicit !== "") {
    return resolveSimPath(explicit);
  }
  return defaultSim();
}
