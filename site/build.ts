import { execFileSync } from "node:child_process";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { assets, checkDirectory, checkInputs, clean, compareAssets, copyFiles, fallbacks } from "./stage.ts";

const { values } = parseArgs({ options: {
  "study-only": { type: "boolean" },
  "published-patches": { type: "string" },
  force: { type: "boolean" },
} });
const offline = values["study-only"];
const force = values.force ? ["--force"] : [];
const web = "sim/web";
const stage = "site/.stage";
const output = `${stage}/output`;
const target = offline ? "site/.check" : "site/dist";

function run(command: string, ...args: string[]) {
  execFileSync(command, args, { stdio: "inherit" });
}

function fetchNotes(dir: string) {
  // Use the same bundle check and sparse checkout as Pages. Never switch a
  // developer's patches checkout or guess the current revision of main.
  const rev = execFileSync("python", ["-c",
    "from tools.build_changelog_index import published_revision; print(published_revision())",
  ], { encoding: "utf8" }).trim();
  run("git", "clone", "--depth=1", "--filter=blob:none", "--no-checkout", `--revision=${rev}`,
    "https://github.com/rwjblue/ft-891-patches.git", dir);
  run("git", "-C", dir, "sparse-checkout", "set", "--no-cone", "/CHANGELOG.md", "/changelog/");
  run("git", "-C", dir, "checkout", "--detach", rev);
}

function build(notes?: string) {
  const source = notes ? ["--published-patches", resolve(notes)] : [];
  run("mise/tasks/build-wasm", ...force);
  if (notes) run("mise/tasks/fetch-web-flasher", ...force);
  run("mise/tasks/build-changelog-index", ...(notes ? source : ["--study-only"]));
  run("mise/tasks/build-web-guides");

  const check = ["-m", "tests.site_contract", ...source, "--root"];
  const manifest = execFileSync("python", [...check, web, "--manifest"], { encoding: "utf8" });
  const paths = assets(manifest, Boolean(notes));
  copyFiles(web, `${stage}/public`, paths);
  run("npm", "--prefix", "site", "run", "build");
  checkInputs(output);
  copyFiles(web, output, fallbacks);
  run("python", ...check, output);
  compareAssets(web, output, paths);
  renameSync(output, target);
  console.log(`Verified ${target}`);
}

checkDirectory("site");
checkDirectory("site/node_modules/astro");
checkDirectory("sim");
checkInputs(web);
clean(stage);
clean(target);
const notes = values["published-patches"];
if (offline) {
  if (notes) throw new Error("Offline checks must not use a patches checkout");
  build();
} else if (notes) {
  build(notes);
} else {
  const dir = mkdtempSync(join(tmpdir(), "ft891-notes-"));
  try {
    fetchNotes(dir);
    build(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
