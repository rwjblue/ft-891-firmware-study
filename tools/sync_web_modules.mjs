// Build script data for Astro and rescan the emitted modules in the site check.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const pages = {
  index: "home", mods: "mods", simulator: "app", flash: "flash_ui", decoder: "decoder",
};
const engine = Bun.TOML.parse(readFileSync("data/891flash-web.toml", "utf8")).ref;
const scanner = new Bun.Transpiler({ loader: "js" });

// Browsers don't propagate a parent's query to relative imports. Map each
// dependency, including indirect imports, to its own content key. The entry
// script needs a real src URL: import maps don't apply to script elements.
export function moduleGraph(root, entry) {
  const imports = new Map();
  function visit(path) {
    if (imports.has(path)) return;
    if (!/^\.\/[\w-]+\.js$/.test(path)) throw new Error(`Expected a flat local module: ${path}`);
    const bytes = readFileSync(join(root, path));
    const key = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const pinned = entry === "flash_ui" && ["./flash_ui.js", "./catalog.js", "./build_id.js"].includes(path);
    imports.set(path, `${path}?${pinned ? `ref=${engine}&` : ""}v=${key}`);
    for (const dep of scanner.scanImports(bytes.toString("utf8"))) visit(dep.path);
  }
  const main = `./${entry}.js`;
  visit(main);
  const src = imports.get(main);
  imports.delete(main);
  // The writer is dynamically loaded by ref. Its two static imports must
  // resolve to that same ref even when the vendor directory isn't installed.
  if (entry === "flash_ui") {
    for (const file of ["patch", "util"]) {
      const path = `./vendor/891flash/${file}.js`;
      imports.set(path, `${path}?ref=${engine}`);
    }
  }
  return { src, imports: Object.fromEntries([...imports.keys()].sort().map(path => [path, imports.get(path)])) };
}

export function moduleScripts(root, entry) {
  const { src, imports } = moduleGraph(root, entry);
  const rows = Object.entries(imports).map(([path, url]) => `      "${path}": "${url}"`);
  return `  <script type="importmap">
    {"imports": {
${rows.join(",\n")}
    }}
  </script>
  <script type="module" src="${src.replaceAll("&", "&amp;")}"></script>`;
}
