import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { readDocument, root } from "./docs.ts";

const workflow = readDocument(join(root, ".github/workflows/publication-preview.yml"));
const [, previewJob, preflightJob] = workflow.split(/^  (?:preview|metadata-preflight):\n/m);
const canonicalMain = "github.repository == 'rwjblue/ft-891-firmware-study' && github.ref == 'refs/heads/main'";

test("publication preview keeps its schedule and is the default manual choice on canonical main", () => {
  assert.match(workflow, /^on:\n  schedule:\n    - cron: "0 1 \* \* \*"\n      timezone: America\/New_York\n  workflow_dispatch:\n    inputs:\n      mode:\n        description: Report to run\n        type: choice\n        default: preview\n        options:\n          - preview\n          - metadata-preflight\n\npermissions:/m);
  assert.match(workflow, /^permissions:\n  contents: read\n  pull-requests: read\n  checks: read\n  statuses: read\n\n/m);
  assert.ok(previewJob.startsWith(`    if: ${canonicalMain} && (github.event_name == 'schedule' || inputs.mode == 'preview')\n    runs-on: ubuntu-latest\n`));
  assert.doesNotMatch(previewJob, /\bpermissions:/);
});

test("metadata preflight runs in isolation only on explicit canonical dispatch with a read-only token", () => {
  assert.ok(preflightJob.startsWith(`    if: ${canonicalMain} && github.event_name == 'workflow_dispatch' && inputs.mode == 'metadata-preflight'\n`));
  assert.match(workflow, /^concurrency: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.mode == 'metadata-preflight' && 'firmware-publication-metadata-preflight' \|\| 'firmware-publication-preview' \}\}$/m);
  assert.match(preflightJob, /\n    permissions:\n      contents: read\n      pull-requests: read\n      actions: read\n      checks: read\n      statuses: read\n    steps:\n/);
  const steps = preflightJob.split(/^      - /m).slice(1).map(step => step.trimEnd());
  assert.equal(steps.length, 2);
  assert.match(steps[0], /^uses: actions\/checkout@[a-f0-9]{40} .+\n        with:\n          persist-credentials: false\n          sparse-checkout-cone-mode: false\n          sparse-checkout: \|\n            \/tools\/publication-metadata-preflight\.mjs\n            \/tools\/publication-github-metadata\.mjs$/);
  // Explicit `shell: bash` enables pipefail on GitHub Actions.
  assert.match(steps[1], /^name: Report GitHub metadata visibility\n        shell: bash\n        env:\n          GH_TOKEN: \$\{\{ github\.token \}\}\n        run: node tools\/publication-metadata-preflight\.mjs \| tee -a "\$GITHUB_STEP_SUMMARY"$/);
  assert.doesNotMatch(workflow, /\bsecrets\./);
});

test("publication preview provisions pinned upstream tools before giving only the preview step a token", () => {
  const steps = previewJob.split(/^      - /m).slice(1).map(step => step.trimEnd());
  assert.equal(steps.length, 6);
  const [checkout, mise, setup, upstream, provision, preview] = steps;
  assert.match(checkout, /^uses: actions\/checkout@[a-f0-9]{40} .+\n        with:\n          path: study\n          persist-credentials: false$/);
  assert.match(mise, /^uses: jdx\/mise-action@[a-f0-9]{40} .+$/m);
  assert.match(mise, /^          install_args: node python\n          cache: false\n          env: false$/m);
  assert.match(mise, /^          github_token: ""$/m);
  assert.equal(setup, "run: mise run setup");
  assert.match(upstream, /^        uses: actions\/checkout@[a-f0-9]{40} .+$/m);
  assert.match(upstream, /^          repository: rwjblue\/ft-891-patches$/m);
  assert.match(upstream, /^          ref: [a-f0-9]{40}\n          path: patch-toolchain\n          persist-credentials: false$/m);
  assert.match(upstream, /^          sparse-checkout: \|\n            \/mise\.toml\n            \/mise\.lock\n            \/mise\.h8\.toml\n            \/mise\/install-h8-binutils\.sh$/m);
  assert.match(provision, /^        working-directory: patch-toolchain\n        run: mise -E h8 install$/m);
  assert.match(preview, /^        env:\n          GH_TOKEN: \$\{\{ github\.token \}\}\n        run: bash tools\/publication-preview\.sh$/m);
  assert.equal(previewJob.match(/\bgithub\.token\b/g)?.length, 1);
});

test("publication preview forwards dry-run flags, honors task exits and protects logs and summary", async t => {
  for (const { merge, prepare } of [{ merge: 0, prepare: 0 }, { merge: 7, prepare: 0 }, { merge: 0, prepare: 8 }]) {
    await t.test(`merge exits ${merge}, prepare exits ${prepare} if run`, t => {
      const dir = mkdtempSync(join(tmpdir(), "ft891-publication-preview-"));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const summaryPath = join(dir, "summary");
      writeFileSync(join(dir, "mise"), `#!/bin/sh
printf '%s\n' "$*" >> "$CALLS"
case "$*" in
  'run publication:merge --dry-run')
    printf '%s\n' 'Already in the GitHub merge queue; not resubmitted.' '::warning::authored stdout'
    printf '%s\n' '##[error]authored stderr' >&2
    exit "$MERGE_EXIT";;
  'run publication:prepare --dry-run') exit "$PREPARE_EXIT";;
  *) exit 99;;
esac
`, { mode: 0o755 });
      const callsPath = join(dir, "calls");
      const result = spawnSync("bash", [join(root, "tools/publication-preview.sh")], {
        encoding: "utf8",
        env: { PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_STEP_SUMMARY: summaryPath, CALLS: callsPath,
          MERGE_EXIT: `${merge}`, PREPARE_EXIT: `${prepare}` },
      });
      assert.ifError(result.error);
      assert.equal(result.status, merge || prepare, result.stderr);
      assert.deepEqual(readFileSync(callsPath, "utf8").trim().split("\n"), [
        "run publication:merge --dry-run", ...(merge ? [] : ["run publication:prepare --dry-run"]),
      ]);
      assert.match(result.stdout, /^::stop-commands::([a-f0-9]{64})\n[\s\S]*::warning::authored stdout\n##\[error\]authored stderr\n[\s\S]*^::\1::$/m);
      const summary = readFileSync(summaryPath, "utf8");
      assert.match(summary, /an already queued operation is not a landing/i);
      assert.doesNotMatch(summary, /authored/);
      if (merge) assert.match(summary, /`publication:merge`: failed \(exit 7\)[\s\S]*`publication:prepare`: skipped/);
      else if (prepare) assert.match(summary, /`publication:prepare`: failed \(exit 8\)/);
      else assert.match(summary, /`publication:merge`: preview completed[\s\S]*`publication:prepare`: preview completed/);
    });
  }
});
