import { createHash } from "node:crypto";
import {
  constants, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

export function checkDirectory(path: string) {
  if (!lstatSync(path).isDirectory()) throw new Error(`Not a directory: ${path}`);
}

// Producers write known locations in site/web. Never follow a link out of it.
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

// A stale source page or an unrelated file must never enter the public tree.
export function checkAssetPaths(paths: readonly string[]) {
  if (!paths.length) throw new Error("Empty asset list");
  for (const path of paths) {
    if (!/^[\w-]+(?:\/[\w-]+)*\.[\w.-]+$/.test(path) || path.endsWith(".html")) {
      throw new Error(`Invalid asset: ${path}`);
    }
  }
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
