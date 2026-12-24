/** Reproduce one pinned, published C feature. No arbitrary patches or device access. */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadStockProfile } from "./firmware-map.ts";
import { binutils, displayObjects, ROOT, runChecked, type DisplayObjectInfo } from "./h8cc.ts";
import { renameDirectory } from "./localfiles.ts";
import { readStockInventory, readZipMember } from "./stock-zip.ts";

export { ROOT };

export const PIN = "80c6c2838abe86ac4e0b9ad85d46b2265f705943";
export const PATCH = "patches/ft891_voltmeter.patch.json";
export const SOURCE_DIGESTS = join(ROOT, "data/voltmeter-source.sha256");

// Full decoded images (upstream), and independently reproduced SFL wrappers.
export const EXPECTED: Record<string, readonly [string, string]> = {
  MAIN: [
    "6a47ab4f3e428a2e0f745cb974fb25b6efe13be280efa9377b74fd00e5542fae",
    "0bcc75f6ac5ab75f72107e5332c3c4a28f39d7382302fcc2580449fe982a651c",
  ],
  PANEL: [
    "dbff9e00b344f798cd8950f54e3a8d809ae337df4a625a6f96fecdc59f93ef08",
    "83aea0f3c43df387469b975b55c098bb020b63985958685aadbc154b146d6a3f",
  ],
};

export function checked(path: string, expected: string): string {
  const got = createHash("sha256").update(readFileSync(path)).digest("hex");
  if (got !== expected) {
    throw new Error(`${basename(path)}: SHA-256 mismatch (got ${got})`);
  }
  return got;
}

export interface PinnedFileOptions {
  digestsPath?: string;
  readBlob?: (cmd: readonly string[]) => Buffer;
}

function parseDigests(digestsPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = readFileSync(digestsPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\S+)\s+(.+)$/.exec(trimmed);
    if (!match) throw new Error(`malformed digest line in ${digestsPath}`);
    map.set(match[2], match[1]);
  }
  return map;
}

export function pinnedFile(
  checkout: string,
  name: string,
  options: PinnedFileOptions = {},
): Buffer {
  const digestsPath = options.digestsPath ?? SOURCE_DIGESTS;
  const readBlob = options.readBlob ?? (cmd => runChecked(cmd));
  const hashes = parseDigests(digestsPath);
  const expected = hashes.get(name);
  if (!expected) {
    throw new Error(`${name}: missing from source digests`);
  }
  const data = readBlob([
    "git",
    "--no-replace-objects",
    "-C",
    checkout,
    "cat-file",
    "blob",
    `${PIN}:${name}`,
  ]);
  if (createHash("sha256").update(data).digest("hex") !== expected) {
    throw new Error(`${name}: source SHA-256 mismatch`);
  }
  return data;
}

export function sourceTree(
  checkout: string,
  tmp: string,
  options: PinnedFileOptions = {},
): void {
  const digestsPath = options.digestsPath ?? SOURCE_DIGESTS;
  // Only export the ten audited compiler, verifier and packager inputs.
  for (const name of parseDigests(digestsPath).keys()) {
    const data = pinnedFile(checkout, name, options);
    const dest = join(tmp, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
  }
}

export interface ReleaseRegion {
  hex: string;
  [key: string]: unknown;
}

export interface RegionMeasurement {
  bytes: number;
  sha256: string;
}

export function bindReleaseRegion(
  regions: ReleaseRegion[],
  blob: Uint8Array,
): RegionMeasurement {
  const target = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  // Retain the published layout; only a byte-identical linked result is admissible.
  const matches = regions.filter(r => Buffer.from(r.hex, "hex").equals(target));
  if (matches.length !== 1) {
    throw new Error("linked region is not a unique byte-for-byte release match");
  }
  matches[0].hex = target.toString("hex");
  return {
    bytes: target.length,
    sha256: createHash("sha256").update(target).digest("hex"),
  };
}

export interface LinkedRegionsProof {
  gcc: string;
  assembler: string;
  linked_regions: Record<string, RegionMeasurement>;
  panel_renderer: DisplayObjectInfo;
}

export function linkedRegions(
  tree: string,
  bindir: string,
  docker: string | null | undefined,
): { builtPatch: string; proof: LinkedRegionsProof } {
  const src = join(tree, "patch-src", "voltmeter");
  const compiler: string[] = docker
    ? [
        "docker",
        "run",
        "--pull=never",
        "--rm",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp",
        "-i",
        docker,
        "h8300-linux-gnu-gcc",
      ]
    : ["h8300-linux-gnu-gcc"];
  const version = runChecked([...compiler, "-dumpfullversion"]).toString("utf8").trim();
  const { reference, study, info: evidence } = displayObjects(tree, src, bindir, docker);

  // Keep the pinned verifier's own link and region checks for both inputs.
  // It receives a compiled relocatable, never a prebuilt release region.
  const script = readFileSync(join(src, "verify.sh"), "utf8");
  const compileLine = script.split(/\r?\n/).find(line => line.startsWith("$GCC "));
  if (!compileLine) {
    throw new Error("unexpected upstream verifier");
  }
  if (script.split("2>/dev/null || true").length - 1 !== 2) {
    throw new Error("unexpected upstream verifier");
  }
  let strict = script.replace(compileLine, 'cp "$PANEL_OBJECT" "$TMP/panel_volt.o"');
  strict = strict.replaceAll("2>/dev/null || true", "");
  const verifier = join(src, "verify-strict.sh");
  writeFileSync(
    verifier,
    `${strict}\ncp "$TMP/main.bin" "$TMP/panel.bin" "$LINKED_DIR/"\n`,
    "utf8",
  );

  const linked = join(tree, "linked");
  mkdirSync(linked);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bindir}:${process.env.PATH ?? ""}`,
  };
  for (const [label, obj] of [
    ["upstream", reference],
    ["study", study],
  ] as const) {
    const dest = join(linked, label);
    mkdirSync(dest);
    runChecked(["bash", verifier], {
      cwd: src,
      env: { ...env, PANEL_OBJECT: obj, LINKED_DIR: dest },
    });
  }

  const assembler = runChecked([join(bindir, "h8300-elf-as"), "--version"]).toString("utf8");
  const layout = JSON.parse(readFileSync(join(tree, PATCH), "utf8")) as {
    targets: Record<string, { regions: ReleaseRegion[] }>;
  };
  const measurements: Record<string, RegionMeasurement> = {};
  for (const board of ["main", "panel"] as const) {
    const data = readFileSync(join(linked, "study", `${board}.bin`));
    const upstreamData = readFileSync(join(linked, "upstream", `${board}.bin`));
    if (!data.equals(upstreamData)) {
      throw new Error(`${board}: study and reference links differ`);
    }
    measurements[board] = bindReleaseRegion(layout.targets[board].regions, data);
  }
  const builtPatch = join(linked, "voltmeter.json");
  writeFileSync(builtPatch, JSON.stringify(layout), "utf8");
  return {
    builtPatch,
    proof: {
      gcc: version,
      assembler: assembler.split(/\r?\n/)[0] ?? "",
      linked_regions: measurements,
      panel_renderer: evidence,
    },
  };
}

export interface PrepareOptions {
  runGit?: (parentDir: string) => { status: number | null; stderr: string };
  sourceTreeFn?: (checkout: string, tmp: string) => void;
}

function lexists(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

function defaultGitProbe(parentDir: string): { status: number | null; stderr: string } {
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const proc = spawnSync("git", ["-C", parentDir, "rev-parse", "--git-dir"], {
    encoding: "utf8",
    env: { ...cleanEnv, LC_ALL: "C", GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" },
  });
  if (proc.error) throw proc.error;
  return { status: proc.status, stderr: proc.stderr ?? "" };
}

function assertPrivateNewOutput(outPath: string, runGit = defaultGitProbe): string {
  if (lexists(outPath)) {
    throw new Error("choose a new output directory; refusing an existing path");
  }
  const resolved = resolve(outPath);
  const rawParent = dirname(resolved);
  const parentStat = statSync(rawParent, { throwIfNoEntry: false });
  if (!parentStat || !parentStat.isDirectory()) {
    throw new Error(
      "choose a new output directory under an existing private directory",
    );
  }
  const physicalParent = realpathSync.native(rawParent);
  const finalOut = join(physicalParent, basename(resolved));
  if (lexists(finalOut)) {
    throw new Error("choose a new output directory; refusing an existing path");
  }
  for (let current = physicalParent; ; current = dirname(current)) {
    if (lexists(join(current, ".git")) || lexists(join(current, ".jj"))) {
      throw new Error("output must be outside any Git or jj checkout");
    }
    const next = dirname(current);
    if (next === current) break;
  }
  const probe = runGit(physicalParent);
  if (probe.status === 0) {
    throw new Error("output must be outside any Git checkout");
  }
  if (probe.status !== 128 || !probe.stderr.startsWith("fatal: not a git repository")) {
    throw new Error("could not verify that the output is outside Git");
  }
  return finalOut;
}

export async function prepare(
  checkout: string,
  zipPath: string,
  outPath: string,
  docker: string | null | undefined,
  options: PrepareOptions = {},
): Promise<string> {
  const out = assertPrivateNewOutput(outPath, options.runGit);
  const release = loadStockProfile(ROOT) as {
    archive: { sha256: string };
    component: Array<{ board: string; name: string; sha256: string }>;
  };
  let inventory;
  try {
    inventory = await readStockInventory(zipPath, release as unknown as Record<string, unknown>);
  } catch {
    throw new Error("expected the exact stock December 2022 ZIP and components");
  }
  if (!inventory.every(row => row.matches)) {
    throw new Error("expected the exact stock December 2022 ZIP and components");
  }

  const bindir = binutils();
  const parentDir = dirname(out);
  const tmp = mkdtempSync(join(parentDir, ".ft891-voltmeter-"));
  try {
    chmodSync(tmp, 0o700);
    const tree = join(tmp, "source");
    (options.sourceTreeFn ?? sourceTree)(checkout, tree);
    const { builtPatch, proof: build } = linkedRegions(tree, bindir, docker);

    const tool = join(tmp, "ft891patch");
    // Use the Go pin from the same 891flash contributor setup.
    const goRoot = runChecked(["mise", "where", "go@1.21.13"]).toString("utf8").trim();
    const goBin = join(goRoot, "bin", "go");
    runChecked([goBin, "build", "-o", tool, "./cmd/ft891patch"], {
      cwd: tree,
      env: {
        ...process.env,
        GOROOT: goRoot,
        CGO_ENABLED: "0",
        GOENV: "off",
        GOFLAGS: "",
        GOWORK: "off",
        GOPROXY: "off",
        GOTOOLCHAIN: "local",
      },
    });

    const stage = join(tmp, "result");
    mkdirSync(stage, { mode: 0o700 });
    const files: Record<string, { decoded_sha256: string; sfl_sha256: string }> = {};
    const report = {
      feature: "891flash voltmeter 1.0",
      source: PIN,
      compiler_check: build,
      stock_zip_sha256: release.archive.sha256,
      files,
    };

    for (const part of release.component) {
      const board = part.board;
      if (!(board in EXPECTED)) continue;
      const filename = part.name;
      const packed = join(tmp, filename);
      const memberBytes = await readZipMember(zipPath, filename);
      writeFileSync(packed, memberBytes);
      checked(packed, part.sha256);

      const result = join(stage, filename);
      runChecked([tool, "patch", "-patch", builtPatch, "-in", packed, "-out", result]);
      const decoded = join(tmp, `${board}.bin`);
      runChecked([tool, "decode", "-in", result, "-out", decoded]);
      const [rawSha, sflSha] = EXPECTED[board];
      files[filename] = {
        decoded_sha256: checked(decoded, rawSha),
        sfl_sha256: checked(result, sflSha),
      };
    }

    const fileKeys = Object.keys(files).sort();
    if (
      fileKeys.length !== 2 ||
      fileKeys[0] !== "AH065_M_V0110.SFL" ||
      fileKeys[1] !== "AH065_P_V0101.SFL"
    ) {
      throw new Error("expected precisely the MAIN/PANEL pair");
    }
    writeFileSync(join(stage, "verification.json"), `${JSON.stringify(report, null, 2)}\n`, {
      mode: 0o600,
    });
    // Reserve the destination atomically only after both results passed.
    renameDirectory(parentDir, relative(parentDir, stage), basename(out));
    return out;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let values: { "source-only"?: boolean; "gcc-image"?: string; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "source-only": { type: "boolean", default: false },
        "gcc-image": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (err) {
    process.stderr.write(`reproduce-voltmeter: ${(err as Error).message}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(
      "Usage: mise run reproduce-voltmeter <upstream> [stock_zip] [output] [--source-only] [--gcc-image <image>]\n",
    );
    return 0;
  }
  if (positionals.length < 1 || positionals.length > 3) {
    process.stderr.write(
      "reproduce-voltmeter: supply <upstream> plus <stock_zip> and <output>, or use --source-only\n",
    );
    return 2;
  }
  const [upstream, stockZip, output] = positionals;
  const sourceOnly = Boolean(values["source-only"]);
  if (sourceOnly && (stockZip !== undefined || output !== undefined)) {
    process.stderr.write(
      "reproduce-voltmeter: --source-only does not accept a stock ZIP or output directory\n",
    );
    return 2;
  }
  if (!sourceOnly && (stockZip === undefined || output === undefined)) {
    process.stderr.write(
      "reproduce-voltmeter: supply the stock ZIP and a new output directory, or use --source-only\n",
    );
    return 2;
  }

  process.umask(0o077);
  try {
    if (sourceOnly) {
      const scratch = mkdtempSync(join(tmpdir(), "ft891-voltmeter-src-"));
      try {
        chmodSync(scratch, 0o700);
        sourceTree(upstream, scratch);
        const { proof } = linkedRegions(scratch, binutils(), values["gcc-image"]);
        process.stdout.write(`${JSON.stringify(proof, null, 2)}\n`);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    } else {
      const out = await prepare(upstream, stockZip!, output!, values["gcc-image"]);
      process.stdout.write(`${out}\n`);
    }
    return 0;
  } catch (err) {
    process.stderr.write(`reproduce-voltmeter: ${(err as Error).message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main();
}
