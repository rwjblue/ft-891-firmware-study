import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { readDocument, root } from "./docs.ts";
import { assertRoutineWorkflowEnv, createRoutineMergeClients, createRoutinePrepareClients, runRoutineStep } from "../tools/publication-routine.ts";
import { publicationAppBot, studyApi } from "../tools/publication-verification.ts";

const workflow = readDocument(join(root, ".github/workflows/publication-routine.yml"));
const changelog = readDocument(join(root, ".github/workflows/changelog.yml"));
const canonicalMain = "github.repository == 'rwjblue/ft-891-firmware-study' && github.ref == 'refs/heads/main'";

test("routine publication workflow schedules at NY 01:00 with read-only defaults and conditional least-privilege App tokens", () => {
  assert.match(workflow, /^on:\n  schedule:\n    - cron: "0 1 \* \* \*"\n      timezone: America\/New_York\n  workflow_dispatch:\n    inputs:\n      mode:\n        description: Execution mode\n        type: choice\n        default: dry-run\n        options:\n          - dry-run\n          - run\n\npermissions:\n  contents: read\n  pull-requests: read\n  actions: read\n  checks: read\n  statuses: read\n\nconcurrency:\n  group: firmware-publication-routine\n  cancel-in-progress: false\n/m);
  const [job, stepsBlock] = workflow.trimEnd().split("\n    steps:\n");
  assert.match(job, new RegExp(`  routine:\n    if: ${canonicalMain.replaceAll(".", "\\.")} && \\(github\\.event_name == 'schedule' \\|\\| github\\.event_name == 'workflow_dispatch'\\)\n    runs-on: ubuntu-latest\n    environment: ft891-automation\n    timeout-minutes: 45`));
  const steps = stepsBlock.split(/^      - /m).slice(1).map(step => step.trimEnd());
  assert.equal(steps.length, 12);
  const [checkout, mise, setup, upstream, provision, header, planMerge, mergeToken, runMerge, planPrepare, prepareToken, runPrepare] = steps;
  assert.match(checkout, /^uses: actions\/checkout@[a-f0-9]{40} .+\n        with:\n          ref: \$\{\{ github\.workflow_sha \}\}\n          path: study\n          persist-credentials: false$/);
  assert.match(mise, /^uses: jdx\/mise-action@[a-f0-9]{40} .+$/m);
  assert.match(mise, /^          install_args: node python\n          cache: false\n          env: false$/m);
  assert.match(mise, /^          github_token: ""$/m);
  assert.equal(setup, "run: mise run setup");
  assert.match(upstream, /^          repository: rwjblue\/ft-891-patches\n          # Provision tools from this reviewed commit, not from the candidate\.\n          ref: [a-f0-9]{40}\n          path: patch-toolchain\n          persist-credentials: false$/m);
  assert.match(provision, /^        working-directory: patch-toolchain\n        run: mise -E h8 install$/m);
  assert.match(header, /^        env:\n          ROUTINE_MODE: \$\{\{ github\.event_name == 'schedule' && 'scheduled' \|\| inputs\.mode \}\}$/m);
  assert.doesNotMatch(header, /echo .*\$\{\{/);
  const appAction = changelog.match(/^        uses: actions\/create-github-app-token@[a-f0-9]{40} [^\n]+$/m)?.[0];
  assert.ok(appAction);
  assert.equal(planMerge, `name: Plan routine merge
        id: plan-merge
        env:
          GH_TOKEN: \${{ github.token }}
        run: mise exec -- node tools/publication-routine.ts plan-merge`);
  assert.equal(mergeToken, `name: Mint a study-only App token for routine merge
        id: merge-token
        if: (github.event_name == 'schedule' || inputs.mode == 'run') && steps.plan-merge.outputs.action == 'merge'
${appAction}
        with:
          client-id: \${{ vars.FT891_APP_CLIENT_ID }}
          private-key: \${{ secrets.FT891_APP_PRIVATE_KEY }}
          repositories: ft-891-firmware-study
          permission-contents: write
          permission-pull-requests: read`);
  assert.equal(runMerge, `name: Execute routine merge
        id: run-merge
        if: (github.event_name == 'schedule' || inputs.mode == 'run') && steps.plan-merge.outputs.action == 'merge'
        env:
          GH_TOKEN: \${{ github.token }}
          FT891_PUBLICATION_APP_TOKEN: \${{ steps.merge-token.outputs.token }}
        run: mise exec -- python mise/publication-lock.py tools/publication-routine.ts merge`);
  assert.equal(planPrepare, `name: Plan routine preparation
        id: plan-prepare
        if: steps.plan-merge.outputs.prepare == 'continue' || steps.run-merge.outputs.prepare == 'continue'
        env:
          GH_TOKEN: \${{ github.token }}
        run: mise exec -- node tools/publication-routine.ts plan-prepare`);
  assert.equal(prepareToken, `name: Mint a study-only App token for routine preparation
        id: prepare-token
        if: (github.event_name == 'schedule' || inputs.mode == 'run') && steps.plan-prepare.outputs.action == 'prepare'
${appAction}
        with:
          client-id: \${{ vars.FT891_APP_CLIENT_ID }}
          private-key: \${{ secrets.FT891_APP_PRIVATE_KEY }}
          repositories: ft-891-firmware-study
          permission-contents: write
          permission-pull-requests: write`);
  assert.equal(runPrepare, `name: Execute routine preparation
        id: run-prepare
        if: (github.event_name == 'schedule' || inputs.mode == 'run') && steps.plan-prepare.outputs.action == 'prepare'
        env:
          GH_TOKEN: \${{ github.token }}
          FT891_PUBLICATION_APP_TOKEN: \${{ steps.prepare-token.outputs.token }}
        run: mise exec -- python mise/publication-lock.py tools/publication-routine.ts prepare`);
});

test("assertRoutineWorkflowEnv enforces canonical main dispatch and strict read/write token separation", () => {
  const base = {
    GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "schedule",
    GITHUB_REPOSITORY: "rwjblue/ft-891-firmware-study", GITHUB_REF: "refs/heads/main",
    GH_TOKEN: "read-only-token",
  };
  assert.deepEqual(assertRoutineWorkflowEnv("plan-merge", base), { readToken: "read-only-token", appToken: undefined });
  assert.deepEqual(assertRoutineWorkflowEnv("plan-prepare", { ...base, GITHUB_EVENT_NAME: "workflow_dispatch" }),
    { readToken: "read-only-token", appToken: undefined });
  assert.deepEqual(assertRoutineWorkflowEnv("merge", { ...base, FT891_PUBLICATION_APP_TOKEN: "app-write-token" }),
    { readToken: "read-only-token", appToken: "app-write-token" });
  assert.deepEqual(assertRoutineWorkflowEnv("prepare", { ...base, FT891_PUBLICATION_APP_TOKEN: "app-write-token" }),
    { readToken: "read-only-token", appToken: "app-write-token" });

  for (const patch of [
    { GITHUB_ACTIONS: "false" }, { GITHUB_REPOSITORY: "fork/ft-891-firmware-study" },
    { GITHUB_REF: "refs/heads/other" }, { GITHUB_EVENT_NAME: "pull_request" }, { GH_TOKEN: "" },
  ]) {
    assert.throws(() => assertRoutineWorkflowEnv("plan-merge", { ...base, ...patch }));
  }
  assert.throws(() => assertRoutineWorkflowEnv("plan-merge", { ...base, FT891_PUBLICATION_APP_TOKEN: "app-write-token" }),
    /must not receive an App write token/);
  assert.throws(() => assertRoutineWorkflowEnv("plan-prepare", { ...base, FT891_PUBLICATION_APP_TOKEN: "app-write-token" }),
    /must not receive an App write token/);
  assert.throws(() => assertRoutineWorkflowEnv("merge", base), /require a distinct study-only App token/);
  assert.throws(() => assertRoutineWorkflowEnv("prepare", { ...base, FT891_PUBLICATION_APP_TOKEN: "read-only-token" }),
    /require a distinct study-only App token/);
});

test("routine clients route study/patches reads, async merge polling and App writes to the right token", () => {
  const calls: string[] = [];
  const makeReader = (token: string) => (endpoint: string, paginate = false) => {
    calls.push(`read:${token}:${endpoint}:${paginate}`);
    return {};
  };
  const makeQuery = (token: string) => (query: string) => {
    calls.push(`query:${token}:${query}`);
    return {};
  };
  const makeApp = (token: string) => ({
    read: (endpoint: string, paginate = false) => { calls.push(`app-read:${token}:${endpoint}:${paginate}`); return {}; },
    write: (endpoint: string) => { calls.push(`app-write:${token}:${endpoint}`); return {}; },
    submitMerge: (number: number) => { calls.push(`app-merge:${token}:${number}`); return {}; },
  });

  const planMerge = createRoutineMergeClients({ readToken: "gh", makeReader, makeQuery, makeApp });
  planMerge.read(`${studyApi}/pulls/12`);
  planMerge.read("repos/rwjblue/ft-891-patches/branches/main");
  planMerge.query("q", {});
  assert.throws(() => planMerge.submit(12, { sha: "a".repeat(40), merge_action: "default", merge_method: "squash" }),
    /cannot submit merges/);
  assert.throws(() => planMerge.read(`${studyApi}/pulls/12/merge-async/630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42`),
    /requires the App write token/);
  assert.throws(() => planMerge.read("repos/other/repo/pulls"), /Unexpected routine merge read endpoint/);

  const writeMerge = createRoutineMergeClients({ readToken: "gh", appToken: "app", makeReader, makeQuery, makeApp });
  writeMerge.read(`${studyApi}/actions/workflows/446408129/runs`);
  writeMerge.read(`${studyApi}/pulls/12/merge-async/630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42`);
  writeMerge.submit(12, { sha: "a".repeat(40), merge_action: "default", merge_method: "squash" });
  assert.throws(() => writeMerge.read(`${studyApi}/pulls/12/merge-async/630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42`, true),
    /without pagination/);

  const writePrepare = createRoutinePrepareClients({ readToken: "gh", appToken: "app", makeReader, makeApp });
  writePrepare.read("repos/rwjblue/ft-891-patches/branches/main");
  writePrepare.read(`${studyApi}/git/commits/${"a".repeat(40)}`);
  writePrepare.read(`users/${encodeURIComponent(publicationAppBot)}`);
  writePrepare.write(`${studyApi}/pulls`, {});
  assert.throws(() => writePrepare.read("repos/other/repo/pulls"), /Unexpected routine preparation read endpoint/);
  assert.throws(() => writePrepare.sign(), /requires the GitHub App backend/);
  assert.throws(() => writePrepare.push(), /requires the GitHub App backend/);

  assert.deepEqual(calls, [
    `read:gh:${studyApi}/pulls/12:false`,
    "read:gh:repos/rwjblue/ft-891-patches/branches/main:false",
    "query:gh:q",
    `read:gh:${studyApi}/actions/workflows/446408129/runs:false`,
    `app-read:app:${studyApi}/pulls/12/merge-async/630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42:false`,
    "app-merge:app:12",
    "read:gh:repos/rwjblue/ft-891-patches/branches/main:false",
    `app-read:app:${studyApi}/git/commits/${"a".repeat(40)}:false`,
    `app-read:app:users/${encodeURIComponent(publicationAppBot)}:false`,
    `app-write:app:${studyApi}/pulls`,
  ]);
});

test("runRoutineStep produces bounded outputs and summaries across merge and prepare outcomes", () => {
  const hostile = "::error::untrusted\nbody";
  const fakeWriter: typeof import("../tools/publication-writer.ts").withPublicationWriter =
    (_op, dryRun, use, opts) => {
      assert.equal(dryRun, false);
      assert.equal(opts?.token, "app-token");
      return use({ requireRecovery() {}, confirmSettled() {} });
    };

  assert.deepEqual(runRoutineStep("plan-merge", {
    merge: () => ({ outcome: "dry-run", preparation: "continue", message: hostile, number: 77 }),
    log() {},
  }), {
    exitCode: 0,
    outputs: { action: "merge", prepare: "skip" },
    summary: "- `routine:merge` plan: eligible routine root #77 is ready to submit.",
  });

  for (const outcome of ["no-op", "hold", "age"] as const) {
    const res = runRoutineStep("plan-merge", {
      merge: () => ({ outcome, preparation: "continue", message: hostile, number: outcome === "no-op" ? undefined : 77 }),
      log() {},
    });
    assert.equal(res.exitCode, 0);
    assert.deepEqual(res.outputs, { action: "none", prepare: "continue" });
    assert.doesNotMatch(res.summary, /untrusted/);
  }

  const blockedPlan = runRoutineStep("plan-merge", {
    merge: () => ({ outcome: "blocked", preparation: "defer", message: hostile, number: 77 }),
    log() {},
  });
  assert.equal(blockedPlan.exitCode, 1);
  assert.deepEqual(blockedPlan.outputs, { action: "none", prepare: "skip" });
  assert.doesNotMatch(blockedPlan.summary, /untrusted/);

  const landed = runRoutineStep("merge", {
    appToken: "app-token",
    withWriter: fakeWriter,
    merge: () => ({ outcome: "landed", preparation: "refresh-main", message: hostile, number: 77 }),
    log() {},
  });
  assert.equal(landed.exitCode, 0);
  assert.deepEqual(landed.outputs, { prepare: "continue" });
  assert.match(landed.summary, /verified landing of #77/);
  assert.doesNotMatch(landed.summary, /untrusted/);

  const landedDefer = runRoutineStep("merge", {
    appToken: "app-token",
    withWriter: fakeWriter,
    merge: () => ({ outcome: "landed", preparation: "defer", message: hostile, number: 77 }),
    log() {},
  });
  assert.equal(landedDefer.exitCode, 0);
  assert.deepEqual(landedDefer.outputs, { prepare: "skip" });

  assert.deepEqual(runRoutineStep("plan-prepare", {
    prepare: () => ({ outcome: "dry-run", branch: "publication/patches-x", base: "main" }),
    log() {},
  }), {
    exitCode: 0,
    outputs: { action: "prepare" },
    summary: "- `routine:prepare` plan: eligible routine firmware batch is ready to open.",
  });

  const prepared = runRoutineStep("prepare", {
    appToken: "app-token",
    withWriter: fakeWriter,
    prepare: () => ({ outcome: "prepared", url: "https://github.com/rwjblue/ft-891-firmware-study/pull/88", head: "a".repeat(40), base: "main" }),
    log() {},
  });
  assert.equal(prepared.exitCode, 0);
  assert.deepEqual(prepared.outputs, {});
  assert.match(prepared.summary, /https:\/\/github\.com\/rwjblue\/ft-891-firmware-study\/pull\/88/);

  const badUrl = runRoutineStep("prepare", {
    appToken: "app-token",
    withWriter: fakeWriter,
    prepare: () => ({ outcome: "prepared", url: "https://evil.invalid/pull/1", head: "a".repeat(40), base: "main" }),
    log() {},
  });
  assert.doesNotMatch(badUrl.summary, /evil\.invalid/);
});

test("publication-routine CLI refuses to run outside canonical main Actions dispatch", () => {
  const result = spawnSync(process.execPath, [join(root, "tools/publication-routine.ts"), "plan-merge"], {
    env: { PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "pull_request",
      GITHUB_REPOSITORY: "rwjblue/ft-891-firmware-study", GITHUB_REF: "refs/heads/main", GH_TOKEN: "read-only" },
    encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /requires the canonical main schedule or manual dispatch workflow/);
});
