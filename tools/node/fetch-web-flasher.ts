// Retrieve the pinned 891flash web assets without executing any vendor code.
import { createHash } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseToml } from "./toml.ts";

const root = resolve(import.meta.dirname, "../..");
const defaultManifest = join(root, "data/891flash-web.toml");
const defaultDest = join(root, "sim/web/vendor/891flash");
const sourceDir = "cmd/891flash/web/src";
const commit = /^[0-9a-f]{40}$/;
const engineFiles = ["flash.js", "patch.js", "transport.js", "util.js"];

type Manifest = { repo: string; ref: string; files_sha256: Record<string, string> };
type Metadata = Manifest & { source: "local" | "remote"; unpinned: boolean };
type Options = {
  manifestPath?: string | undefined;
  destDir?: string | undefined;
  fromLocal?: string | undefined;
  allowUnpinned?: boolean | undefined;
  force?: boolean | undefined;
};

export function loadManifest(manifestPath = defaultManifest): Manifest {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(manifestPath));
  if (text.startsWith("\ufeff")) throw new Error(`invalid UTF-8 BOM in ${manifestPath}`);
  const { repo: rawRepo, ref: rawRef, files_sha256: files } = parseToml(text);
  const repo = typeof rawRepo === "string" ? rawRepo.trim() : "";
  const ref = typeof rawRef === "string" ? rawRef.trim() : "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split("/").some(part => part === "." || part === "..")) {
    throw new Error(`invalid repo in ${manifestPath}: ${repo}`);
  }
  if (!/^[\w.][\w./-]*$/.test(ref) || ref.includes("..") || ref.split("/").includes(".")) {
    throw new Error(`invalid ref in ${manifestPath}: ${ref}`);
  }
  if (!files || typeof files !== "object" || Array.isArray(files) || !Object.keys(files).length) {
    throw new Error(`missing [files_sha256] table in ${manifestPath}`);
  }
  const hashes = Object.fromEntries(Object.entries(files).map(([name, value]) => {
    if (!name || name === "." || name === ".." || /[/\\\0]/.test(name) || name.toLowerCase() === "meta.json") {
      throw new Error(`unsafe filename in ${manifestPath}: ${JSON.stringify(name)}`);
    }
    const digest = typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error(`invalid SHA-256 for ${name} in ${manifestPath}`);
    return [name, digest];
  }));

  // Custom manifests may name a branch or a different fixture set. The
  // checked-in manifest is also the published site's trust root, never a branch.
  if (resolve(manifestPath) === defaultManifest && (
    repo !== "rwjblue/891flash" || !commit.test(ref) ||
    Object.keys(hashes).length !== engineFiles.length || !engineFiles.every(name => Object.hasOwn(hashes, name))
  )) throw new Error(`invalid published 891flash pin in ${manifestPath}`);
  return { repo, ref, files_sha256: hashes };
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function metadataBytes(meta: Metadata) {
  // Python sorts keys by code point, even numeric filenames. A JSON property
  // list preserves that order; restrict lookups to own keys at both levels.
  const files_sha256 = { __proto__: null, ...meta.files_sha256 };
  const keys = [...Object.keys(meta), ...Object.keys(files_sha256)];
  keys.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const text = JSON.stringify({ __proto__: null, ...meta, files_sha256 }, keys, 2);
  return Buffer.from(text.replace(/[\x7f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) + "\n");
}

function checkDirectory(dir: string) {
  const stat = lstatSync(dir, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`Not a directory: ${dir}`);
}

function regularFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`Not a regular file: ${path}`);
  return stat;
}

function localFile(dir: string, name: string) {
  let nested = dir;
  for (const part of sourceDir.split("/")) {
    nested = join(nested, part);
    checkDirectory(nested);
  }
  for (const path of [join(nested, name), join(dir, name)]) {
    const stat = regularFile(path);
    if (!stat) continue;
    const data = readFileSync(path);
    if (data.length !== stat.size) throw new Error(`Size changed reading ${path}`);
    return { data, origin: path };
  }
  throw new Error(`could not find ${name} under ${nested} or ${dir}`);
}

async function remoteFile({ repo, ref }: Manifest, name: string) {
  const revision = commit.test(ref) ? ref : `refs/heads/${ref}`;
  const origin = `https://raw.githubusercontent.com/${repo}/${revision}/${sourceDir}/${encodeURIComponent(name)}`;
  const response = await fetch(origin, {
    headers: { "User-Agent": "ft-891-firmware-study/fetch-web-flasher", "Accept-Encoding": "identity" },
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} fetching ${origin}`);
  }
  const data = Buffer.from(await response.arrayBuffer());
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) !== data.length)) {
    throw new Error(`Size mismatch fetching ${origin}`);
  }
  return { data, origin };
}

function checkDestination(dir: string, names: Iterable<string>) {
  if (dir === defaultDest) {
    for (const path of ["sim", "sim/web", "sim/web/vendor"]) checkDirectory(join(root, path));
  }
  checkDirectory(dir);
  for (const name of names) regularFile(join(dir, name));
}

function cacheMatches(dir: string, expected: Metadata) {
  const path = join(dir, "meta.json");
  const bytes = metadataBytes(expected);
  if (regularFile(path)?.size !== bytes.length || !readFileSync(path).equals(bytes)) return false;
  return Object.entries(expected.files_sha256).every(([name, digest]) => {
    const path = join(dir, name);
    return regularFile(path) && sha256(readFileSync(path)) === digest;
  });
}

function publish(dir: string, staged: Map<string, Buffer>) {
  // The output tree may have changed while awaiting the network.
  checkDestination(dir, staged.keys());
  mkdirSync(dir, { recursive: true });
  const temp = mkdtempSync(join(dir, ".fetch-"));
  try {
    // Finish all writes before replacing any files; never write through an
    // existing link or remove unrelated files in a user-selected --dest-dir.
    for (const [name, data] of staged) writeFileSync(join(temp, name), data, { flag: "wx" });
    for (const name of staged.keys()) renameSync(join(temp, name), join(dir, name));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function fetchWebFlasher({
  manifestPath, destDir = defaultDest, fromLocal, allowUnpinned = false, force = false,
}: Options = {}): Promise<Metadata> {
  if (allowUnpinned && fromLocal === undefined) throw new Error("--allow-unpinned requires --from-local");
  const manifest = loadManifest(manifestPath);
  const local = fromLocal === undefined ? undefined : resolve(fromLocal);
  const meta: Metadata = {
    ...manifest, files_sha256: { ...manifest.files_sha256 },
    source: local === undefined ? "remote" : "local", unpinned: allowUnpinned,
  };
  destDir = resolve(destDir);
  checkDestination(destDir, [...Object.keys(manifest.files_sha256), "meta.json"]);
  if (!force && !allowUnpinned && cacheMatches(destDir, meta)) return meta;

  if (local !== undefined) checkDirectory(local);
  const staged = new Map<string, Buffer>();
  for (const [name, expected] of Object.entries(manifest.files_sha256)) {
    const { data, origin } = local === undefined ? await remoteFile(manifest, name) : localFile(local, name);
    const actual = sha256(data);
    if (!allowUnpinned && actual !== expected) {
      throw new Error(`SHA-256 mismatch for ${name} from ${origin}: expected ${expected}, got ${actual}`);
    }
    staged.set(name, data);
    if (allowUnpinned) meta.files_sha256[name] = actual;
  }
  staged.set("meta.json", metadataBytes(meta));
  publish(destDir, staged);
  return meta;
}

const usage = `usage: fetch-web-flasher.ts [-h] [--manifest MANIFEST] [--dest-dir DEST_DIR]
                            [--from-local FROM_LOCAL] [--allow-unpinned] [--force]

Fetch and SHA-256-verify 891flash WebSerial JS files into sim/web/vendor/891flash/.

  -h, --help               Show this help message and exit
  --manifest MANIFEST      Path to 891flash-web.toml manifest
  --dest-dir DEST_DIR      Destination directory for vendored runtime JS (gitignored)
  --from-local FROM_LOCAL  Copy from a local 891flash checkout or flat fixture directory
  --allow-unpinned         With --from-local, skip SHA-256 pin check for local prototyping
  --force                  Re-fetch/re-copy even if destination already matches manifest SHA-256s

This opt-in Node command uses GitHub Raw on a cache miss unless --from-local
is set. The default mise task still runs Python. After the Node tools setup
in CONTRIBUTING.md, compare both offline using a previously fetched cache
(or set src to a matching 891flash checkout). Neither writes to the source:

  src=sim/web/vendor/891flash
  out=$(mktemp -d)
  mise exec -- node tools/node/fetch-web-flasher.ts --from-local "$src" --dest-dir "$out/node"
  mise exec -- python tools/fetch_web_flasher.py --from-local "$src" --dest-dir "$out/python"
  diff -r "$out/python" "$out/node"`;

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    manifest: { type: "string" },
    "dest-dir": { type: "string" },
    "from-local": { type: "string" },
    "allow-unpinned": { type: "boolean" },
    force: { type: "boolean" },
  } });
  if (values.help) return console.log(usage);
  const destDir = values["dest-dir"] ?? defaultDest;
  const meta = await fetchWebFlasher({
    manifestPath: values.manifest, destDir, fromLocal: values["from-local"],
    allowUnpinned: values["allow-unpinned"], force: values.force,
  });
  console.log(`Ready: ${Object.keys(meta.files_sha256).length} 891flash web files in ${destDir} ` +
    `(${meta.repo}@${meta.ref}, source=${meta.source})`);
}

if (import.meta.main) {
  main().catch(error => {
    const argsError = typeof error.code === "string" && error.code.startsWith("ERR_PARSE_ARGS_");
    if (argsError) console.error(usage);
    console.error(`error: ${error.message}`);
    process.exitCode = argsError ? 2 : 1;
  });
}
