// Test-only references for the Node and Python site checks. Neither parser
// imports the production generators or reads the staged JSON or emitted HTML.
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { init, parse } from "es-module-lexer";
import { hastToHtml, markdownToHast, type HastNode } from "satteri";

const repo = resolve(import.meta.dirname, "..");
const docs = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/";
const titles = {
  faq: "FAQ",
  recovery: "Recovery",
  "how-the-radio-works": "How the radio works",
  "how-we-studied-it": "How we studied it",
};
const routes = new Map(Object.keys(titles).map(slug => [docs + slug + ".md", `./${slug}.html`]));

export function referenceArticle(markdown: string) {
  const tree = markdownToHast(markdown, { features: { frontmatter: false } });
  const headings = new Map<string, number>();
  function visit(node: HastNode): string {
    if (node.type === "text") return node.value;
    assert(node.type === "root" || node.type === "element", `unexpected guide node: ${node.type}`);
    // Literal HTML is text, including blocks. Never serialize a raw source node.
    for (const [i, child] of node.children.entries()) {
      if (child.type !== "raw") continue;
      const text = { type: "text", value: child.value } as const;
      node.children[i] = node.type === "root"
        ? { type: "element", tagName: "p", properties: {}, children: [text] } : text;
    }
    const label = node.children.map(visit).join("");
    if (node.type === "root") return label;
    if (/^h[1-6]$/.test(node.tagName)) {
      const id = label.toLowerCase().replace(/[^a-z0-9 -]/g, "").split(/[ -]+/).filter(Boolean).join("-");
      const n = headings.get(id) ?? 0;
      node.properties.id = n === 0 ? id : `${id}-${n}`;
      headings.set(id, n + 1);
    }
    if (node.tagName === "a" || node.tagName === "img") {
      const href = node.tagName === "a" ? node.properties.href : node.properties.src;
      assert(typeof href === "string");
      const url = new URL(href, docs);
      assert(["https:", "http:"].includes(url.protocol), `Unsupported guide link: ${href}`);
      if (node.tagName === "a" && !href.startsWith("#")) {
        const local = routes.get(url.href.split("#")[0]);
        node.properties.href = local ? local + url.hash : url.href.replace(/^https:\/\/ft891\.n1rwj\.com\//, "./");
      }
    }
    return label;
  }
  visit(tree);
  // Match the published serialization: compact table rows, quote entities in
  // text (including code) and a final LF. Leave cell and code whitespace alone.
  return hastToHtml(tree).replace(/(<tr>|<\/t[dh]>)\n/g, "$1")
    .replace(/>[^<]*/g, text => text.replaceAll('"', "&quot;")) + "\n";
}

export function referenceGuides() {
  return Object.entries(titles).map(([slug, title]) => ({
    slug, title, article: referenceArticle(readFileSync(join(repo, `docs/${slug}.md`), "utf8")),
  }));
}

const common = ["catalog", "patch_evidence", "preset_profiles", "sha256"];
export const apps = [
  ["index", "home", ["walkthrough"]],
  ["features", "mods", ["build_code_v2", "build_id", "decoder_changes", "distribution_recipe", "firmware_distribution", "manual_pdf", "menu_bus_data", "mod_audio_demo", "mod_guides_data", "mod_previews", "selection_links", "supersession", "version_report"]],
  ["manual", "manual", ["build_code_v2", "build_id", "decoder_changes", "distribution_recipe", "firmware_distribution", "manual_chapters", "manual_cockpit", "manual_controls", "manual_pdf", "manual_playbooks", "menu_bus_data", "mod_guides_data", "mod_previews", "preset_data", "preset_file", "preset_json", "preset_menu_registry", "preset_menu_values", "preset_model", "preset_search", "selection_links", "version_report"]],
  ["simulator", "app", ["build_code_v2", "build_id", "c674x_wasm_jit", "controls_meta", "cw_input", "distribution_recipe", "dvs_audio", "fram_backup", "fw_cache", "kiwisdr_client", "manual_pdf", "menu_bus_data", "mod_guides_data", "mod_previews", "patcher", "preset_menu_values",
    "selection_links", "sfl_zip", "sim_helpers", "sim_runtime_helpers", "sim_worker", "supersession", "walkthrough"]],
  ["flash", "flash_ui", ["build_code_v2", "build_id", "distribution_recipe", "firmware_distribution", "fram_backup", "fram_restore", "fw_cache", "manual_pdf", "menu_bus_data", "mod_guides_data", "mod_previews", "patcher", "preset_cat", "preset_menu_values", "radio_lock",
    "selection_links", "settings_setup_ui", "sfl_zip", "supersession", "upgrade_rules", "vendor/891flash/patch", "vendor/891flash/util", "version_report"]],
  ["decoder", "decoder", ["build_code_v2", "build_id", "decoder_changes", "distribution_recipe", "firmware_distribution", "fram_backup", "manual_pdf", "menu_bus_data", "mod_guides_data", "mod_previews", "radio_lock",
    "selection_links", "supersession", "version_report"]],
  ["presets", "presets", ["build_code_v2", "build_id", "distribution_recipe", "firmware_distribution", "fram_backup", "manual_pdf", "menu_bus_data", "mod_guides_data", "mod_previews", "preset_backup", "preset_cat", "preset_data", "preset_file", "preset_radio", "preset_json", "preset_menu_registry", "preset_menu_values", "preset_model", "preset_grid", "preset_panel", "preset_search", "radio_lock", "selection_links", "settings_setup_ui", "upgrade_rules", "version_report"]],
  ["changelog", "changelog", []],
] as const;

await init();

const WORKER_LEAF_IMPORTS: Readonly<Record<string, string>> = {
  "`./c674x_wasm_jit.js${qJit}`": "./c674x_wasm_jit.js",
  "`./sim_runtime_helpers.js${qHelpers}`": "./sim_runtime_helpers.js",
  "`./dvs_audio.js${qDvs}`": "./dvs_audio.js",
};
const WORKER_LEAF_MODULES = new Set(Object.values(WORKER_LEAF_IMPORTS));

// Independently check reachability against the reviewed browser boundaries.
// Only read listed local files, and never run any of the candidate scripts.
function checkImports(root: string, entry: string, paths: string[]) {
  const found = new Set([entry]);
  const lazy: string[] = [];
  const workerDynamic: string[] = [];
  for (const file of found) {
    const code = readFileSync(join(root, file), "utf8");
    const edges = parse(code, file)[0].filter(edge => edge.type !== "import-meta");
    if (WORKER_LEAF_MODULES.has(file)) {
      assert.equal(edges.length, 0, `${file}: worker leaf module must have zero outgoing imports`);
    }
    for (const edge of edges) {
      if (edge.type === "dynamic" && edge.glob && file === "./flash_ui.js") {
        lazy.push(code.slice(edge.start, edge.end));
        continue;
      }
      if (edge.type === "dynamic" && file === "./sim_worker.js") {
        const expr = code.slice(edge.start, edge.end);
        const target = WORKER_LEAF_IMPORTS[expr];
        assert(target && paths.includes(target), `${file}: unexpected dynamic worker import ${expr}`);
        workerDynamic.push(expr);
        found.add(target);
        continue;
      }
      assert(edge.specifier && paths.includes(edge.specifier), `${file}: unexpected import ${edge.specifier}`);
      found.add(edge.specifier);
    }
  }
  assert.deepEqual([...found].sort(), paths.sort(), `${entry}: missing dependency`);
  assert.deepEqual(lazy.sort(), entry === "./flash_ui.js" ? [
    '`./vendor/891flash/flash.js?ref=${FLASH_891_ENGINE_REF}`',
    '`./vendor/891flash/transport.js?ref=${FLASH_891_ENGINE_REF}`',
  ] : [], `${entry}: unexpected lazy writer imports`);
  assert.deepEqual(workerDynamic.sort(), entry === "./app.js" ? Object.keys(WORKER_LEAF_IMPORTS).sort() : [],
    `${entry}: unexpected worker dynamic imports`);
}

type ScriptGraph = { src: string; imports: Record<string, string> };

export function referenceScripts(root: string): Record<string, ScriptGraph> {
  const pin = readFileSync(join(repo, "data/891flash-web.toml"), "utf8").match(/^ref = "([a-f0-9]{40})"$/m);
  assert(pin);
  const ref = `ref=${pin[1]}`;
  return Object.fromEntries(apps.map(([slug, entry, imports]) => {
    const main = `./${entry}.js`;
    const paths = [...common, ...imports].map(name => `./${name}.js`).sort();
    checkImports(root, main, [main, ...paths.filter(path => !path.startsWith("./vendor/"))]);
    function url(path: string) {
      if (path.startsWith("./vendor/")) return `${path}?${ref}`;
      const pinned = slug === "flash" && ["./build_id.js", "./catalog.js", main].includes(path);
      const key = hash("sha256", readFileSync(join(root, path))).slice(0, 16);
      return `${path}?${pinned ? `${ref}&` : ""}v=${key}`;
    }
    return [slug, { src: url(main), imports: Object.fromEntries(paths.map(path => [path, url(path)])) }];
  }));
}

export function scriptTags({ src, imports }: ScriptGraph) {
  return `<script type="importmap">${JSON.stringify({ imports })}</script>\n` +
    `<script type="module" src="${src.replaceAll("&", "&amp;")}"></script>`;
}

// Keep the Python HTML checker independent of staging and its working directory.
if (import.meta.main) {
  const pages = Object.fromEntries(referenceGuides().map(({ slug, article }) => [`${slug}.html`, article]));
  const scripts = Object.fromEntries(Object.entries(referenceScripts(process.argv[2]))
    .map(([slug, graph]) => [`${slug}.html`, scriptTags(graph)]));
  console.log(JSON.stringify({ pages, scripts }));
}
