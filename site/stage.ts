import { createHash } from "node:crypto";
import {
  constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

// Delete one line when the corresponding Astro page lands. Copy *after* Astro
// with EXCL: a second producer (even a dynamic route) must fail, not win.
export const fallbacks = [
  "index.html",
  "recovery.html",
  "how-the-radio-works.html",
  "how-we-studied-it.html",
  "mods.html",
  "simulator.html",
  "decoder.html",
  "flash.html",
];

export function checkDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error(`Not a directory: ${path}`);
}

// Run before the legacy producers, not just before the copy: they write to
// known locations in sim/web and must not follow a link out of the tree.
export function checkInputs(path: string) {
  checkDirectory(path);
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) checkInputs(child);
    else if (!entry.isFile()) throw new Error(`Not a regular file: ${child}`);
  }
}

export function clean(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })) {
    checkDirectory(path);
    rmSync(path, { recursive: true });
  }
}

// The contract emits only verified, allowlisted assets, never the contents of
// a directory. It validates generated JSON separately; include those bytes too.
export function assets(manifest: string, full: boolean) {
  const paths = manifest.trimEnd().split("\n").map(line => {
    const match = /^[a-f0-9]{64}  ([\w-]+(?:\/[\w-]+)*\.[\w.-]+)$/.exec(line);
    if (!match || match[1].endsWith(".html")) throw new Error(`Invalid asset: ${line}`);
    return match[1];
  });
  paths.push("changelog_index.json");
  if (full) paths.push("vendor/891flash/meta.json");
  return paths;
}

export function copyFiles(source: string, destination: string, paths: string[]) {
  for (const path of paths) {
    const from = join(source, path);
    const to = join(destination, path);
    if (!lstatSync(from).isFile()) throw new Error(`Not a regular file: ${from}`);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to, constants.COPYFILE_EXCL);
  }
}

export function compareAssets(source: string, output: string, paths: string[]) {
  for (const path of paths) {
    const digest = (root: string) => createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
    if (digest(source) !== digest(output)) throw new Error(`Changed asset: ${path}`);
  }
}
