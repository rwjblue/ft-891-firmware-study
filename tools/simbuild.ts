/** Shared backend selection and pinned Rust `ft891-sim` artifact builder. */

import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { parseToml } from "./toml.ts";

const PLATFORM_PACKAGES: Readonly<Record<string, string>> = {
  "darwin-arm64": "@rwjblue/ft891-sim-darwin-arm64",
  "darwin-x64": "@rwjblue/ft891-sim-darwin-x64",
  "linux-x64": "@rwjblue/ft891-sim-linux-x64-gnu",
  "linux-arm64": "@rwjblue/ft891-sim-linux-arm64-gnu",
};

function resolvePrebuiltPackageDir(): string | null {
  const pkgName = PLATFORM_PACKAGES[`${process.platform}-${process.arch}`];
  if (!pkgName) return null;
  try {
    const req = createRequire(import.meta.url);
    return dirname(req.resolve(`${pkgName}/package.json`));
  } catch {
    return null;
  }
}

export function resolvePrebuiltNapiAddon(): string | null {
  const dir = resolvePrebuiltPackageDir();
  if (!dir) return null;
  const addonPath = join(dir, "ft891sim.node");
  return isFile(addonPath) ? addonPath : null;
}

export function resolvePrebuiltBinary(name: string): string | null {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const binDir = (process.env.FT891_SIM_BIN_DIR ?? "").trim();
  if (binDir) {
    const candidate = join(resolve(expandHome(binDir)), `${name}${suffix}`);
    if (!isFile(candidate)) {
      throw new Error(`FT891_SIM_BIN_DIR override missing binary: ${candidate}`);
    }
    return candidate;
  }
  const dir = resolvePrebuiltPackageDir();
  if (!dir) return null;
  const binPath = join(dir, "bin", `${name}${suffix}`);
  return isFile(binPath) ? binPath : null;
}

export const REPO_ROOT = resolve(import.meta.dirname, "..");
export const SIM_PIN_PATH = join(REPO_ROOT, "data", "ft891-sim.toml");
export const VALID_SIM_BACKENDS = ["rust"] as const;
export const DEFAULT_SIM_BACKEND = "rust";

export type SimBackend = (typeof VALID_SIM_BACKENDS)[number];

export type CargoSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => { status: number | null; stdout: string; stderr: string; error?: Error };

export function simBackend(): SimBackend {
  const raw = (process.env.FT891_SIM_BACKEND ?? DEFAULT_SIM_BACKEND).trim().toLowerCase();
  if (raw !== "rust") {
    throw new Error(
      `unsupported FT891_SIM_BACKEND=${JSON.stringify(raw)} ` +
        "(only 'rust' is supported; the simulator lives in rwjblue/ft891-sim)",
    );
  }
  return raw;
}

function expandHome(raw: string): string {
  if (raw === "~") return homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(homedir(), raw.slice(2));
  return raw;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function loadSimPin(repoRoot: string = REPO_ROOT): { repo: string; rev: string } {
  const pinPath = join(repoRoot, "data", "ft891-sim.toml");
  const doc = parseToml(readFileSync(pinPath, "utf8"));
  const repo = String(doc.repo ?? "").trim();
  const rev = String(doc.rev ?? "").trim();
  if (!repo || !/^[0-9a-f]{40}$/.test(rev)) {
    throw new Error(`invalid ft891-sim pin in ${pinPath}: repo=${JSON.stringify(repo)}, rev=${JSON.stringify(rev)}`);
  }
  return { repo, rev };
}

function cacheRoot(): string {
  const xdg = (process.env.XDG_CACHE_HOME ?? "").trim();
  const base = xdg ? resolve(expandHome(xdg)) : join(homedir(), ".cache");
  return join(base, "ft891-sim");
}

export function resolveRustSimDir(repoRoot: string = REPO_ROOT): string {
  const raw = (process.env.FT891_SIM_DIR ?? "").trim();
  if (raw) {
    const simDir = resolve(expandHome(raw));
    if (!isFile(join(simDir, "Cargo.toml"))) {
      throw new Error(
        `FT891_SIM_BACKEND=rust requires an ft891-sim checkout at ${simDir} ` +
          "(set FT891_SIM_DIR=/path/to/ft891-sim)",
      );
    }
    return simDir;
  }

  const sibling = resolve(repoRoot, "..", "ft891-sim");
  if (isFile(join(sibling, "Cargo.toml"))) {
    return sibling;
  }

  const { rev } = loadSimPin(repoRoot);
  const cached = join(cacheRoot(), rev);
  if (isFile(join(cached, "Cargo.toml"))) {
    return cached;
  }

  throw new Error(
    `pinned ft891-sim checkout (${rev.slice(0, 12)}) not found at ${cached}; ` +
      "run `mise run setup` (or set FT891_SIM_DIR=/path/to/ft891-sim)",
  );
}

interface CargoArtifactMessage {
  reason?: string;
  target?: { name?: string; kind?: string[] };
  executable?: string | null;
  filenames?: string[];
}

export interface CargoBuildOptions {
  targetName: string;
  kind: string;
  suffix?: string;
  repoRoot?: string;
  spawn?: CargoSpawnFn;
}

export function cargoBuildArtifact(
  cargoArgs: readonly string[],
  options: CargoBuildOptions,
): string {
  const { targetName, kind, suffix, repoRoot = REPO_ROOT, spawn = spawnSync } = options;
  const simDir = resolveRustSimDir(repoRoot);
  const cargo = (process.env.CARGO ?? "").trim() || "cargo";
  const args = ["build", "--quiet", "--message-format=json"];
  const rawTargetDir = (process.env.CARGO_TARGET_DIR ?? "").trim();
  if (rawTargetDir) {
    args.push("--target-dir", resolve(expandHome(rawTargetDir)));
  }
  args.push(...cargoArgs);

  const proc = spawn(cargo, args, {
    cwd: simDir,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (proc.error) {
    if ((proc.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("FT891_SIM_BACKEND=rust requires 'cargo' on PATH (or CARGO)");
    }
    throw proc.error;
  }
  if (proc.status !== 0) {
    throw new Error(
      `failed to build Rust artifact ${JSON.stringify(targetName)} (${[cargo, ...args].join(" ")}):\n` +
        `stderr:\n${proc.stderr}`,
    );
  }

  let resolved: string | undefined;
  for (const line of proc.stdout.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    const msg = JSON.parse(line) as CargoArtifactMessage;
    if (msg.reason !== "compiler-artifact") continue;
    const target = msg.target;
    if (!target || target.name !== targetName || !Array.isArray(target.kind) || !target.kind.includes(kind)) {
      continue;
    }
    if (kind === "bin") {
      if (typeof msg.executable === "string" && msg.executable) {
        resolved = msg.executable;
      }
    } else if (Array.isArray(msg.filenames)) {
      for (const fname of msg.filenames) {
        if (typeof fname === "string" && (suffix === undefined || fname.endsWith(suffix))) {
          resolved = fname;
          break;
        }
      }
    }
  }

  if (!resolved || !existsSync(resolved) || !isFile(resolved)) {
    throw new Error(`cargo build succeeded but did not emit expected ${kind} artifact ${JSON.stringify(targetName)}`);
  }
  return resolved;
}

export function platformCdylibSuffix(): string {
  if (process.platform === "darwin") return ".dylib";
  if (process.platform === "win32") return ".dll";
  return ".so";
}

function stageNodeAddon(cdylibPath: string): string {
  const staged = join(dirname(cdylibPath), "ft891sim.node");
  const srcStat = statSync(cdylibPath);
  if (existsSync(staged)) {
    try {
      const dstStat = statSync(staged);
      if (dstStat.size === srcStat.size && dstStat.mtimeMs >= srcStat.mtimeMs) {
        return staged;
      }
    } catch {
      // Fall through to atomic restage.
    }
  }
  const tmp = `${staged}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    copyFileSync(cdylibPath, tmp);
    renameSync(tmp, staged);
  } finally {
    if (existsSync(tmp)) {
      try {
        unlinkSync(tmp);
      } catch {
        // Ignore cleanup races.
      }
    }
  }
  return staged;
}

/** Resolve the prebuilt `@rwjblue/ft891-sim` Node-API addon, or build from `FT891_SIM_DIR`. */
export function buildNapiAddon(options: { repoRoot?: string; spawn?: CargoSpawnFn } = {}): string {
  const explicit = (process.env.FT891_SIM_NAPI_PATH ?? "").trim();
  if (explicit) {
    const resolved = resolve(expandHome(explicit));
    if (!existsSync(resolved)) {
      throw new Error(`FT891_SIM_NAPI_PATH does not exist: ${resolved}`);
    }
    return resolved;
  }
  simBackend();
  if (!(process.env.FT891_SIM_DIR ?? "").trim() && !options.spawn) {
    const prebuilt = resolvePrebuiltNapiAddon();
    if (prebuilt) return prebuilt;
  }
  const cdylib = cargoBuildArtifact(["--release", "-p", "ft891-sim-napi"], {
    targetName: "ft891_sim_napi",
    kind: "cdylib",
    suffix: platformCdylibSuffix(),
    repoRoot: options.repoRoot,
    spawn: options.spawn,
  });
  return stageNodeAddon(cdylib);
}

/** Resolve the prebuilt `h8sx-elf-run` binary, or build from `FT891_SIM_DIR`. */
export function buildElfSim(options: { repoRoot?: string; spawn?: CargoSpawnFn } = {}): string {
  simBackend();
  if (!(process.env.FT891_SIM_DIR ?? "").trim() && !options.spawn) {
    const prebuilt = resolvePrebuiltBinary("h8sx-elf-run");
    if (prebuilt) return prebuilt;
  }
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-cli", "--bin", "h8sx-elf-run"], {
    targetName: "h8sx-elf-run",
    kind: "bin",
    repoRoot: options.repoRoot,
    spawn: options.spawn,
  });
}

/** Resolve the prebuilt `c674x-call` binary, or build from `FT891_SIM_DIR`. */
export function buildC674xCall(options: { repoRoot?: string; spawn?: CargoSpawnFn } = {}): string {
  simBackend();
  if (!(process.env.FT891_SIM_DIR ?? "").trim() && !options.spawn) {
    const prebuilt = resolvePrebuiltBinary("c674x-call");
    if (prebuilt) return prebuilt;
  }
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-cli", "--bin", "c674x-call"], {
    targetName: "c674x-call",
    kind: "bin",
    repoRoot: options.repoRoot,
    spawn: options.spawn,
  });
}

/** Resolve the prebuilt `c674x-run` binary, or build from `FT891_SIM_DIR`. */
export function buildC674xRun(options: { repoRoot?: string; spawn?: CargoSpawnFn } = {}): string {
  simBackend();
  if (!(process.env.FT891_SIM_DIR ?? "").trim() && !options.spawn) {
    const prebuilt = resolvePrebuiltBinary("c674x-run");
    if (prebuilt) return prebuilt;
  }
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-cli", "--bin", "c674x-run"], {
    targetName: "c674x-run",
    kind: "bin",
    repoRoot: options.repoRoot,
    spawn: options.spawn,
  });
}

/** Resolve the prebuilt `ft891-tui` binary, or build from `FT891_SIM_DIR`. */
export function buildSimTui(options: { repoRoot?: string; spawn?: CargoSpawnFn } = {}): string {
  simBackend();
  if (!(process.env.FT891_SIM_DIR ?? "").trim() && !options.spawn) {
    const prebuilt = resolvePrebuiltBinary("ft891-tui");
    if (prebuilt) return prebuilt;
  }
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-tui", "--bin", "ft891-tui"], {
    targetName: "ft891-tui",
    kind: "bin",
    repoRoot: options.repoRoot,
    spawn: options.spawn,
  });
}

function findOnPath(name: string): string | null {
  const raw = process.env.PATH ?? "";
  for (const dir of raw.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isFile(candidate)) return resolve(candidate);
  }
  return null;
}

function resolveSimPath(raw: string): string {
  const candidate = resolve(raw);
  if (isFile(candidate)) return candidate;
  if (!raw.includes("/") && !raw.includes("\\")) {
    const found = findOnPath(raw);
    if (found) return found;
  }
  return candidate;
}

/** Resolve an explicit `--sim` override, `$H8_SIM`, or built `h8sx-elf-run`. */
export function resolveElfSim(explicit?: string | null): string {
  if (explicit) return resolveSimPath(explicit);
  const envSim = (process.env.H8_SIM ?? "").trim();
  if (envSim) return resolveSimPath(envSim);
  return buildElfSim();
}

export function buildCoreRlib(repoRoot: string = REPO_ROOT): string {
  // Auto-provision the pinned ft891-sim source checkout on a fresh local clone
  // (where `mise run setup` only installs prebuilt npm artifacts) before compiling
  // the standalone `dsp_write_model.rs` probe against `ft891-sim-core`.
  if (!(process.env.FT891_SIM_DIR ?? "").trim()) {
    try {
      resolveRustSimDir(repoRoot);
    } catch {
      const prep = join(repoRoot, "mise", "prepare-rust-sim.sh");
      if (isFile(prep)) {
        const proc = spawnSync("bash", [prep, "--core-only"], {
          cwd: repoRoot,
          encoding: "utf8",
        });
        if (proc.error || proc.status !== 0) {
          throw new Error(
            `failed to prepare pinned ft891-sim core checkout (${prep} --core-only):\n` +
              `${proc.stderr || proc.error?.message || ""}`,
          );
        }
      }
    }
  }
  return cargoBuildArtifact(["--release", "-p", "ft891-sim-core", "--lib"], {
    targetName: "ft891_sim_core",
    kind: "lib",
    suffix: ".rlib",
    repoRoot,
  });
}

export function compileRustProbe(
  source: string,
  output: string,
  options: { crateType?: string; repoRoot?: string } = {},
): string {
  const { crateType = "bin", repoRoot = REPO_ROOT } = options;
  simBackend();
  const rlib = buildCoreRlib(repoRoot);
  const rustc = (process.env.RUSTC ?? "").trim() || "rustc";
  const args = [
    "--edition=2024",
    "-O",
    "--crate-type",
    crateType,
    "--extern",
    `ft891_sim_core=${rlib}`,
    source,
    "-o",
    output,
  ];
  const proc = spawnSync(rustc, args, { encoding: "utf8" });
  if (proc.error) {
    if ((proc.error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error("compiling Rust sim probes requires 'rustc' on PATH (or RUSTC)");
    }
    throw proc.error;
  }
  if (proc.status !== 0) {
    throw new Error(
      `failed to compile Rust probe ${source} (${[rustc, ...args].join(" ")}):\nstderr:\n${proc.stderr}`,
    );
  }
  return output;
}
