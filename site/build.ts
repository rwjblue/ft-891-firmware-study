import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { assets, checkDirectory, checkInputs, clean, compareAssets, copyFiles } from "./stage.ts";

const { values } = parseArgs({ options: {
  "study-only": { type: "boolean" },
  "published-patches": { type: "string" },
  force: { type: "boolean" },
} });
process.env.ASTRO_TELEMETRY_DISABLED = "1";
const offline = values["study-only"];
const force = values.force ? ["--force"] : [];
const web = "sim/web";
const stage = "site/.stage";
const output = `${stage}/output`;
const target = offline ? "site/.check" : "site/dist";

function run(command: string, ...args: string[]) {
  execFileSync(command, args, { stdio: "inherit" });
}

function localNotes() {
  // Use the same bundle check and sparse checkout as Pages. Never switch a
  // developer's patches checkout or guess the current revision of main.
  const rev = execFileSync("python", ["-c",
    "from tools.build_changelog_index import published_revision; print(published_revision())",
  ], { encoding: "utf8" }).trim();
  // Like the writer, preview needs the network only on a cache miss.
  // The indexer still requires a clean checkout at the exact pin on every run.
  const cache = "site/.patch-notes";
  mkdirSync(cache, { recursive: true });
  checkDirectory(cache);
  const notes = join(cache, rev);
  if (!existsSync(notes)) {
    const dir = mkdtempSync(join(cache, "fetch-"));
    try {
      run("git", "clone", "--depth=1", "--filter=blob:none", "--no-checkout", `--revision=${rev}`,
        "https://github.com/rwjblue/ft-891-patches.git", dir);
      run("git", "-C", dir, "sparse-checkout", "set", "--no-cone", "/CHANGELOG.md", "/changelog/");
      run("git", "-C", dir, "checkout", "--detach", rev);
      renameSync(dir, notes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  checkDirectory(notes);
  return notes;
}

function build(notes?: string) {
  const source = notes ? ["--published-patches", resolve(notes)] : [];
  run("mise/tasks/build-wasm", ...force);
  if (notes) run("mise/tasks/fetch-web-flasher", ...force);
  run("mise/tasks/build-changelog-index", ...(notes ? source : ["--study-only"]));
  run("bun", "site/prepare.mjs");

  const check = ["-m", "tests.site_contract", ...source, "--root"];
  // Stage the contract's positive list. The source tree is no longer a site.
  const names = execFileSync("python", ["-c",
    "from tests.site_contract import asset_paths; import sys; print(*sorted(asset_paths(sys.argv[1] == 'full')), sep='\\n')",
    notes ? "full" : "offline",
  ], { encoding: "utf8" });
  const paths = assets(names);
  copyFiles(web, `${stage}/public`, paths);
  run("npm", "--offline", "--workspace", "site", "run", "build");
  checkInputs(output);
  run("python", ...check, output);
  compareAssets(web, output, paths);
  renameSync(output, target);
  console.log(`Verified ${target}`);
}

checkDirectory("site");
if (!existsSync("node_modules/.bin/astro")) {
  throw new Error("Missing Node dependencies. Run mise run setup first.");
}
checkDirectory("node_modules/astro");
checkDirectory("sim");
checkInputs(web);
clean(stage);
clean(target);
const notes = values["published-patches"];
if (notes !== undefined && !notes.trim()) throw new Error("Expected a patches checkout");
if (offline) {
  if (notes) throw new Error("Offline checks must not use a patches checkout");
  build();
} else {
  build(notes ?? localNotes());
}
