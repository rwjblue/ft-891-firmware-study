import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "acorn";
import type { Expression } from "acorn";
import { simple } from "acorn-walk";
import { parseToml } from "./toml.ts";

export const pages = {
  index: "home", mods: "mods", simulator: "app", flash: "flash_ui", decoder: "decoder",
};

function engineRef(): string {
  const pin = new URL("../../data/891flash-web.toml", import.meta.url);
  const { ref } = parseToml(readFileSync(pin, "utf8"));
  if (typeof ref !== "string" || !/^[0-9a-f]{40}$/.test(ref)) throw new Error("Invalid 891flash ref");
  return ref;
}

// Parse, never run, candidate JS. Only Flash's two lazy, ref-keyed writer
// imports are intentionally outside the flat local graph.
function dependencies(source: string, path: string, flash: boolean): string[] {
  const paths: string[] = [];
  function add(specifier: Expression) {
    if (specifier.type === "Literal" && typeof specifier.value === "string") {
      paths.push(specifier.value);
    } else if (specifier.type === "TemplateLiteral" && !specifier.expressions.length) {
      const { cooked } = specifier.quasis[0].value;
      if (cooked == null) throw new Error(`${path}: invalid template literal`);
      paths.push(cooked);
    } else {
      const code = source.slice(specifier.start, specifier.end);
      if (flash && path === "./flash_ui.js" && [
        '`./vendor/891flash/transport.js?ref=${FLASH_891_REF}`',
        '`./vendor/891flash/flash.js?ref=${FLASH_891_REF}`',
      ].includes(code)) return;
      throw new Error(`${path}: expected a literal import`);
    }
  }
  simple(parse(source, { sourceType: "module", ecmaVersion: "latest" }), {
    ImportDeclaration(node) { add(node.source); },
    ExportAllDeclaration(node) { add(node.source); },
    ExportNamedDeclaration(node) { if (node.source) add(node.source); },
    ImportExpression(node) { add(node.source); },
  });
  return paths;
}

// Browsers don't propagate a parent's query to relative imports. Key each
// file from its own bytes, with a separate src for the entry script.
export function moduleGraph(root: string, entry: string) {
  const engine = entry === "flash_ui" ? engineRef() : undefined;
  const imports = new Map<string, string>();
  function visit(path: string) {
    if (imports.has(path)) return;
    if (!/^\.\/[\w-]+\.js$/.test(path)) throw new Error(`Expected a flat local module: ${path}`);
    const bytes = readFileSync(join(root, path));
    const key = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const pinned = engine && ["./flash_ui.js", "./catalog.js", "./build_id.js"].includes(path);
    imports.set(path, `${path}?${pinned ? `ref=${engine}&` : ""}v=${key}`);
    const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    for (const dep of dependencies(source, path, Boolean(engine))) visit(dep);
  }
  const main = `./${entry}.js`;
  visit(main);
  const src = imports.get(main)!;
  imports.delete(main);
  // The lazy writer's static imports must resolve to its ref even without
  // the vendor directory installed.
  if (engine) {
    for (const file of ["patch", "util"]) {
      const path = `./vendor/891flash/${file}.js`;
      imports.set(path, `${path}?ref=${engine}`);
    }
  }
  return { src, imports: Object.fromEntries([...imports.keys()].sort().map(path => [path, imports.get(path)!])) };
}

export function moduleScripts(root: string, entry: string): string {
  const { src, imports } = moduleGraph(root, entry);
  const rows = Object.entries(imports).map(([path, url]) => `      "${path}": "${url}"`);
  return `  <script type="importmap">
    {"imports": {
${rows.join(",\n")}
    }}
  </script>
  <script type="module" src="${src.replaceAll("&", "&amp;")}"></script>`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && args.join(" ") !== "--check") throw new Error("usage: sync-web-modules.ts [--check]");
  const root = "sim/web";
  for (const [page, entry] of Object.entries(pages)) {
    const file = join(root, `${page}.html`);
    const html = readFileSync(file, "utf8");
    const block = /  <script type="importmap">[^<]*<\/script>\s*<script type="module" src="[^"]+"><\/script>/;
    if (!block.test(html) || html.match(/<script type="(?:importmap|module)"/g)?.length !== 2) {
      throw new Error(`${file}: expected one import map immediately before the entry module`);
    }
    const updated = html.replace(block, moduleScripts(root, entry));
    if (html === updated) continue;
    if (args.length) {
      console.error(`${file}: stale module URLs. Run mise run sync-web-modules and commit the updated pages.`);
      process.exitCode = 1;
    } else {
      writeFileSync(file, updated);
      console.log(`Updated ${file}`);
    }
  }
}
