import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");

// Like pathlib's *.md and rglob: include dotfiles, don't descend through directory links.
function* markdownFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const page = join(dir, entry.name);
    if (entry.name.endsWith(".md")) yield page;
    if (dir && entry.isDirectory()) yield* markdownFiles(page);
  }
}

export function* documents() {
  for (const dir of ["", "docs", "sim", "tests/h8"]) {
    if (statSync(join(root, dir), { throwIfNoEntry: false })?.isDirectory()) yield* markdownFiles(dir);
  }
}

export function readDocument(path: string) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}
