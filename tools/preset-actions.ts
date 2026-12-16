// Project only public action metadata from an immutable ft-891-patches archive.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseToml } from "./toml.ts";

interface Declaration {
  path: string;
  type: string;
  id: string;
  label: string;
  assignable: boolean;
}

export function presetActions({ revision, actions }: { revision: string; actions: Declaration[] }) {
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert(Array.isArray(actions) && actions.length, "No MODS declarations found");
  const seen = new Set<string>();
  const entries = actions.map(({ path, type, id, label, assignable }) => {
    assert.match(path, /^patches\/[a-z0-9-]+\/patch\.toml$/);
    assert(type === "page" || type === "tool", path);
    assert.match(id, /^[A-Z][A-Z0-9]{0,17}$/);
    assert.match(label, /^[ -~]+$/);
    assert(typeof assignable === "boolean", `Expected explicit assignable in ${path}`);
    const key = `${type}:${id}`;
    assert(!seen.has(key), `Duplicate action: ${key}`);
    seen.add(key);
    return { path, type, id, label, assignable };
  });
  return { revision, actions: entries };
}

if (import.meta.main) {
  const [, , root, revision] = process.argv;
  assert(root && revision, "Usage: node tools/preset-actions.ts ARCHIVE_DIR REVISION");
  const actions = globSync("patches/*/patch.toml", { cwd: root }).sort().flatMap(path => {
    const { actions = [] } = parseToml(readFileSync(join(root, path), "utf8"));
    assert(Array.isArray(actions), `Expected [[actions]] in ${path}`);
    return actions.map(action => ({ ...action, path }));
  });
  console.log(JSON.stringify(presetActions({ revision, actions }), null, 2));
}
