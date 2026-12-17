import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { readDocument, root } from "./docs.ts";

const workflow = readDocument(join(root, ".github/workflows/changelog.yml"));
const [header, refresh, merge] = workflow.split(/^  (?:refresh|merge):\n/m);
const stepBlocks = (job: string) => job.split(/^      - /m).slice(1).map(step => step.trimEnd());

test("changelog automation uses repository-scoped App tokens only on canonical main", () => {
  assert.match(header, /^on:\n  schedule:\n    - cron: "23 5 \* \* \*"\n  workflow_dispatch:\n\npermissions:\n  contents: read\n\nconcurrency: refresh-changelogs$/m);
  for (const job of [refresh, merge]) {
    assert.match(job, /^    if: github\.repository == 'rwjblue\/ft-891-firmware-study' && github\.ref == 'refs\/heads\/main'(?: && |$)/m);
    assert.match(job, /^    environment: ft891-automation$/m);
  }
  assert.deepEqual(workflow.match(/\bsecrets\.\w+/g), ["secrets.FT891_APP_PRIVATE_KEY", "secrets.FT891_APP_PRIVATE_KEY"]);
  assert.match(refresh, /^    outputs:\n      pr: \$\{\{ steps\.update\.outputs\.pull-request-number \}\}\n      sha: \$\{\{ steps\.update\.outputs\.pull-request-head-sha \}\}$/m);
  assert.match(refresh, /^          persist-credentials: false$/m);
  const [mint, update] = stepBlocks(refresh).slice(-2);
  const [, freshMint] = stepBlocks(merge);
  for (const [step, prAccess] of [[mint, "write"], [freshMint, "read"]]) {
    assert.match(step, /^        uses: actions\/create-github-app-token@[a-f0-9]{40} # v\d+\.\d+\.\d+$/m);
    assert.match(step, /^        with:\n          client-id: \$\{\{ vars\.FT891_APP_CLIENT_ID \}\}\n          private-key: \$\{\{ secrets\.FT891_APP_PRIVATE_KEY \}\}\n          repositories: ft-891-firmware-study\n          permission-contents: write\n          permission-pull-requests: (read|write)$/m);
    assert.ok(step.endsWith(`permission-pull-requests: ${prAccess}`));
  }
  for (const step of [mint, update]) assert.match(step, /^        if: steps\.diff\.outputs\.changed == 'true'$/m);
  assert.match(update, /^          token: \$\{\{ steps\.app-token\.outputs\.token \}\}\n          base: main\n          branch: \$\{\{ env\.CHANGELOG_BRANCH \}\}\n          sign-commits: true\n          add-paths: \|\n            CHANGELOG\.md\n            CHANGELOG\.development\.md$/m);
});

test("changelog merge waits for real exact-head Check before minting its write token", () => {
  assert.match(merge, /^    permissions:\n      actions: read\n      checks: read\n    env:$/m);
  const steps = stepBlocks(merge);
  assert.equal(steps.length, 3);
  const [wait, mint, squash] = steps;
  assert.match(wait, /^          GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(wait, /actions\/workflows\/check\.yml\/runs" \\\n + -f event=pull_request -f branch="\$CHANGELOG_BRANCH" -f head_sha="\$SHA"/);
  assert.match(wait, /\.event == "pull_request" and \.head_sha == \$sha and\s+\.head_branch == \$branch and \.head_repository\.full_name == \$repo/);
  assert.match(wait, /gh run watch "\$run" --exit-status[^\n]*\n +exit 0[\s\S]*exit 1$/);
  assert.equal((merge.match(/^        uses:/gm) ?? []).length, 1);
  assert.match(mint, /^        id: app-token$/m);
  assert.match(squash, /^          GH_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}$/m);
  assert.doesNotMatch(merge, /continue-on-error:|always\(\)|--admin|--auto/);
});

test("changelog merge checks both repositories, exact refs and the complete generated-file diff", () => {
  const squash = stepBlocks(merge).at(-1)!;
  assert.match(squash, /\.state == "open" and \.draft == false and\s+\.base\.repo\.full_name == \$repo and \.base\.ref == "main" and\s+\.head\.repo\.full_name == \$repo and \.head\.ref == \$branch and \.head\.sha == \$sha/);
  assert.match(squash, /\.changed_files > 0 and \.changed_files == \(\$files \| length\) and\s+all\(\$files\[\]; \.status == "modified" and\s+\(\.filename == "CHANGELOG\.md" or \.filename == "CHANGELOG\.development\.md"\)\)/);
  assert.match(squash, /gh api --method PUT "\$pr\/merge" -f merge_method=squash -f sha="\$SHA" \| \\\n +jq -e '\.merged == true' >\/dev\/null$/);
});
