import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { publishedRevision } from "../tools/build-changelog-index.ts";
import { buildGuides } from "../tools/build-web-guides.ts";
import { loadManifest } from "../tools/fetch-web-flasher.ts";
import { verifyCurrentFirmwareDistribution, writeFirmwareDistributionModule } from "../tools/firmware-distribution.ts";
import { generateOgCards } from "../tools/og-cards.ts";
import { buildPublicChangelogDataset, renderAtomFeed } from "../tools/public-changelog.ts";
import { assetPaths, assetRoot } from "../tools/site-contract.ts";
import { moduleGraph, pages } from "../tools/sync-web-modules.ts";
import { renderPresetData } from "./preset-data.ts";
import { checkAssetPaths, checkDirectory, checkInputs, clean, compareAssets, copyFiles } from "./stage.ts";

const { values } = parseArgs({ options: {
  "study-only": { type: "boolean" },
  "published-patches": { type: "string" },
  force: { type: "boolean" },
} });
process.env.ASTRO_TELEMETRY_DISABLED = "1";
const offline = values["study-only"];
const force = values.force ? ["--force"] : [];
const web = "site/web";
const stage = "site/.stage";
const output = `${stage}/output`;
const target = offline ? "site/.check" : "site/dist";

function run(command: string, ...args: string[]) {
  execFileSync(command, args, { stdio: "inherit" });
}

function localNotes() {
  // Use the same bundle check and sparse checkout as Pages. Never switch a
  // developer's patches checkout or guess the current revision of main.
  const rev = publishedRevision();
  // Like the writer, preview needs the network only on a cache miss.
  // The indexer still requires a clean checkout at the exact pin on every run.
  const cache = "site/.patch-notes";
  mkdirSync(cache, { recursive: true });
  checkDirectory(cache);
  const notes = join(cache, rev);
  if (!existsSync(notes) || !existsSync(join(notes, "data/891flash.toml"))) {
    rmSync(notes, { recursive: true, force: true });
    const dir = mkdtempSync(join(cache, "fetch-"));
    try {
      run("git", "clone", "--depth=1", "--filter=blob:none", "--no-checkout", `--revision=${rev}`,
        "https://github.com/rwjblue/ft-891-patches.git", dir);
      run("git", "-C", dir, "sparse-checkout", "set", "--no-cone", "/changelog/", "/data/891flash.toml");
      run("git", "-C", dir, "checkout", "--detach", rev);
      renameSync(dir, notes);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  checkDirectory(notes);
  return notes;
}

async function build(notes?: string) {
  const source = notes ? ["--published-patches", resolve(notes)] : [];
  run("mise/tasks/build-wasm", ...force);
  if (notes) run("mise/tasks/fetch-web-flasher", ...force);
  run("mise/tasks/build-changelog-index", ...(notes ? source : ["--study-only"]));

  writeFileSync(`${web}/preset_data.js`, renderPresetData());
  writeFirmwareDistributionModule();

  // Astro reads data, never the browser controllers or the tool modules.
  const scripts = Object.fromEntries(Object.entries(pages).map(([page, entry]) =>
    [page, moduleGraph(web, entry)]
  ));
  mkdirSync(stage);
  writeFileSync(`${stage}/scripts.json`, JSON.stringify(scripts));
  writeFileSync(`${stage}/guides.json`, JSON.stringify(buildGuides()));
  const publicSources: [string, string][] = [["ft-891-firmware-study", resolve(".")]];
  if (notes) publicSources.push(["ft-891-patches", resolve(notes)]);
  const publicChangelog = buildPublicChangelogDataset(publicSources, {
    requirePublishedPatchNotes: Boolean(notes),
  });
  writeFileSync(`${stage}/changelog.json`, JSON.stringify(publicChangelog));
  writeFileSync(`${stage}/feeds.json`, JSON.stringify({
    changelog: renderAtomFeed(publicChangelog, "all"),
    firmware: renderAtomFeed(publicChangelog, "firmware"),
  }));
  const changelog = JSON.parse(readFileSync(`${web}/changelog_index.json`, "utf8")) as {
    repoVersions?: Record<string, { commit?: string }>;
  };
  const studyCommit = changelog.repoVersions?.["ft-891-firmware-study"]?.commit ?? "";
  writeFileSync(`${stage}/site-build.json`, JSON.stringify({
    commit: studyCommit,
    distributionRevision: publicChangelog.latestDistribution?.revision ?? 0,
    distributionDate: publicChangelog.latestDistribution?.date ?? "",
    distributionId: publicChangelog.latestDistribution?.id ?? "",
    distributionMaintenance: publicChangelog.latestDistribution?.maintenance ?? false,
  }));
  const { manifest: ogManifest } = await generateOgCards({
    publicChangelog,
    stageDir: stage,
  });
  const ogPaths = Object.keys(ogManifest).sort();

  const paths = assetPaths(notes ? loadManifest() : undefined);
  checkAssetPaths([...paths, ...ogPaths]);
  const groups = Map.groupBy(paths, assetRoot);
  for (const [root, files] of groups) copyFiles(root, `${stage}/public`, files);
  copyFiles(stage, `${stage}/public`, ogPaths);
  run("npm", "--offline", "--workspace", "site", "run", "build");
  checkInputs(output);
  run(process.execPath, "tools/site-contract.ts", ...source, "--root", output);
  for (const [root, files] of groups) compareAssets(root, output, files);
  compareAssets(stage, output, ogPaths);
  renameSync(output, target);
  console.log(`Verified ${target}`);
}

checkDirectory("site");
if (!existsSync("node_modules/.bin/astro")) {
  throw new Error("Missing Node dependencies. Run mise run setup first.");
}
checkDirectory("node_modules/astro");
checkDirectory("sim");
checkInputs("sim/wasm");
checkInputs(web);
const notes = values["published-patches"];
if (notes !== undefined && !notes.trim()) throw new Error("Expected a patches checkout");
if (offline && notes) throw new Error("Offline checks must not use a patches checkout");
// Distribution validation imports the browser modules, which need the generated guides and menu-bus data.
run("mise/tasks/build-mod-guides");
run("mise/tasks/build-menu-bus-items");
await verifyCurrentFirmwareDistribution();
clean(stage);
clean(target);
if (offline) {
  await build();
} else {
  await build(notes ?? localNotes());
}
