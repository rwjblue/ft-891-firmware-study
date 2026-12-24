import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readDocument } from "./docs.ts";

const repo = join(import.meta.dirname, "..");
const workflowPath = join(repo, ".github/workflows/pages.yml");
assert(statSync(workflowPath).isFile(), workflowPath);
const workflow = readDocument(workflowPath);

test("Pages can be dispatched and rebuilds when its inputs change", () => {
  assert.match(workflow, /^  workflow_dispatch:$/m);
  const paths = workflow.match(/^  push:\n    branches:\n      - main\n    paths:\n((?:      - "[^"\n]+"\n)+)/m);
  assert(paths);
  assert.doesNotMatch(paths[1], /CHANGELOG/);
  for (const path of [
    "sim/core/**", "sim/wasm/**", "site/**", "changelog/**",
    "data/firmware-distributions/**", "data/distribution-notes.json", "data/public-changelog/**", "data/patches-web.toml", "data/891flash-web.toml", "data/ft891-sim.toml", "data/mods/**", "data/configuration/v1/**", "data/configuration/menu-bus-items.json", "tools/sync_web_patches.py",
    ".npmrc", "package.json", "package-lock.json", "tsconfig.json", "mise.toml", "mise.lock",
    "mise/require-node-tools.sh", "mise/prepare-rust-sim.sh", "mise/tasks/setup", "mise/tasks/build-site", "mise/tasks/build-wasm",
    "mise/tasks/build-mod-guides", "mise/tasks/build-menu-bus-items", "mise/tasks/build-changelog-index", "mise/tasks/fetch-web-flasher",
    "tools/toml.ts", "tools/upstream-flash-pin.ts", "tools/changelog.ts", "tools/build-changelog-index.ts", "tools/public-changelog.ts", "tools/build-mod-guides.ts", "tools/menu-bus-items.ts",
    "tools/fetch-web-flasher.ts", "tools/firmware-distribution.ts", "tools/build-web-guides.ts", "tools/sync-web-modules.ts",
    "tools/site-contract.ts", "tools/site-html.ts",
  ]) assert(paths[1].includes(`      - "${path}"\n`), path);
});

test("the Pages build calls the WASM, flasher and changelog tasks directly", () => {
  const build = readDocument(join(repo, "site/build.ts"));
  for (const call of [
    'run("mise/tasks/build-wasm", ...force)',
    'run("mise/tasks/fetch-web-flasher", ...force)',
    'run("mise/tasks/build-changelog-index",',
  ]) assert(build.includes(call), call);
});

test("Pages verifies the pin before sparse checkout, then builds and uploads only site/dist", () => {
  const setup = readFileSync(join(repo, "mise/tasks/setup"), "utf8");
  assert.match(setup, /^npm ci --ignore-scripts --no-audit --no-fund$/m);
  assert.match(setup, /^exec bash mise\/prepare-rust-sim\.sh --local --wasm$/m);

  // Match whole steps in the build job. A comment or another step mentioning
  // a pin, sparse path or artifact must not satisfy the corresponding check.
  const job = workflow.match(/^  build:\n([\s\S]*?)^  deploy:/m);
  assert(job);
  const steps = job[1].split(/^      - /m).slice(1).map(step => step.trim());
  function one(pattern: RegExp) {
    const matches = steps.filter(step => pattern.test(step));
    assert.equal(matches.length, 1, pattern.source);
    return matches[0];
  }
  const study = one(/^uses: actions\/checkout@/);
  assert(study.endsWith("\n        with:\n          persist-credentials: false"));
  const install = one(/^uses: jdx\/mise-action@/);
  assert.match(install, /^          install_args: node zig$/m);
  const provision = one(/^run: mise run setup$/);
  const pin = one(/^        id: patches$/m);
  assert(pin.endsWith(`        run: |
          revision=$(mise run build-changelog-index --published-revision)
          printf 'revision=%s\\n' "$revision" >> "$GITHUB_OUTPUT"`),
    "Pages must export the verified patches revision as a step output");
  const notes = one(/^          repository: rwjblue\/ft-891-patches$/m);
  assert.match(notes, /^        uses: actions\/checkout@/m);
  assert(notes.endsWith(`        with:
          repository: rwjblue/ft-891-patches
          ref: \${{ steps.patches.outputs.revision }}
          persist-credentials: false
          path: patch-notes
          sparse-checkout-cone-mode: false
          sparse-checkout: |
            /changelog/
            /data/891flash.toml`),
    "Pages must check out only the pinned patch notes in patch-notes without persisting credentials");
  const build = one(/^run: mise run build-site --force --published-patches patch-notes\n        env:\n          FT891_CF_WEB_ANALYTICS_TOKEN: "[0-9a-f]{32}"$/);
  const upload = one(/^uses: actions\/upload-pages-artifact@/);
  assert(upload.endsWith("\n        with:\n          path: site/dist"));
  const ordered = [study, install, provision, pin, notes, build, upload];
  assert.deepEqual(steps.filter(step => ordered.includes(step)), ordered);
  assert.equal(workflow.match(/mise run setup/g)?.length, 1);
  assert.equal(workflow.match(/actions\/upload-pages-artifact@/g)?.length, 1);
  assert.deepEqual(workflow.match(/^ +path: .*$/gm), [
    "          path: ${{ runner.temp }}/ft891-sim-target",
    "          path: patch-notes",
    "          path: site/dist",
  ]);
  assert.equal(workflow.match(/^ +persist-credentials: false$/gm)?.length, 2);
});
