import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mergePublication, type PublicationMergeOptions } from "./publication-merge.ts";
import { createGitHubQuery, type Query, type Submit } from "./publication-merge-github.ts";
import { preparePublication, type PublicationPrepareOptions } from "./publication-prepare.ts";
import { createPublicationAppClient } from "./publication-prepare-app.ts";
import { createPublicationGitHubReader, type GitHubRead } from "./publication-status.ts";
import { message, patches, publicationAppBot, study, studyApi } from "./publication-verification.ts";
import { withPublicationWriter, type PublicationWriteGuard } from "./publication-writer.ts";

export type RoutineAction = "plan-merge" | "merge" | "plan-prepare" | "prepare";

const actions = new Set<RoutineAction>(["plan-merge", "merge", "plan-prepare", "prepare"]);
const patchesApi = `repos/${patches}`;
const appBotUser = `users/${encodeURIComponent(publicationAppBot)}`;
const asyncMergeResult = new RegExp(`^${studyApi}/pulls/[1-9]\\d*/merge-async/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$`);
const studyPullUrl = new RegExp(`^https://github\\.com/${study}/pull/[1-9]\\d*$`);

export function isRoutineAction(value: string | undefined): value is RoutineAction {
  return value !== undefined && actions.has(value as RoutineAction);
}

export function assertRoutineWorkflowEnv(action: RoutineAction, env: NodeJS.ProcessEnv) {
  const { GITHUB_ACTIONS, GITHUB_EVENT_NAME, GITHUB_REPOSITORY, GITHUB_REF, GH_TOKEN, FT891_PUBLICATION_APP_TOKEN } = env;
  if (GITHUB_ACTIONS !== "true" || GITHUB_REPOSITORY !== study || GITHUB_REF !== "refs/heads/main" ||
      (GITHUB_EVENT_NAME !== "schedule" && GITHUB_EVENT_NAME !== "workflow_dispatch")) {
    throw new Error("Hosted routine publication requires the canonical main schedule or manual dispatch workflow.");
  }
  if (!GH_TOKEN) throw new Error("Hosted routine publication requires a read-only GH_TOKEN.");
  const writes = action === "merge" || action === "prepare";
  if (!writes && FT891_PUBLICATION_APP_TOKEN) {
    throw new Error("Hosted routine planning steps must not receive an App write token.");
  }
  if (writes && (!FT891_PUBLICATION_APP_TOKEN || FT891_PUBLICATION_APP_TOKEN === GH_TOKEN)) {
    throw new Error("Hosted routine write steps require a distinct study-only App token.");
  }
  return { readToken: GH_TOKEN, appToken: writes ? FT891_PUBLICATION_APP_TOKEN! : undefined };
}

function allowedStudyOrPatches(endpoint: string) {
  return endpoint === studyApi || endpoint.startsWith(`${studyApi}/`) ||
    endpoint === patchesApi || endpoint.startsWith(`${patchesApi}/`);
}

export function createRoutineMergeClients({ readToken, appToken, makeReader = createPublicationGitHubReader,
  makeQuery = createGitHubQuery, makeApp = createPublicationAppClient }: {
    readToken: string; appToken?: string;
    makeReader?: typeof createPublicationGitHubReader;
    makeQuery?: typeof createGitHubQuery;
    makeApp?: typeof createPublicationAppClient;
  }) {
  const readOnly = makeReader(readToken);
  const query: Query = makeQuery(readToken);
  const app = appToken ? makeApp(appToken) : undefined;
  const read: GitHubRead = (endpoint, paginate = false) => {
    if (asyncMergeResult.test(endpoint)) {
      if (!app || paginate) throw new Error("Async merge status read requires the App write token without pagination");
      return app.read(endpoint, false);
    }
    if (!allowedStudyOrPatches(endpoint)) throw new Error(`Unexpected routine merge read endpoint: ${endpoint}`);
    return readOnly(endpoint, paginate);
  };
  const submit: Submit = (number, options) => {
    if (!app) throw new Error("Routine merge planning cannot submit merges");
    return app.submitMerge(number, options);
  };
  return { read, query, submit };
}

export function createRoutinePrepareClients({ readToken, appToken, makeReader = createPublicationGitHubReader,
  makeApp = createPublicationAppClient }: {
    readToken: string; appToken?: string;
    makeReader?: typeof createPublicationGitHubReader;
    makeApp?: typeof createPublicationAppClient;
  }) {
  const readOnly = makeReader(readToken);
  const app = appToken ? makeApp(appToken) : undefined;
  const read: GitHubRead = (endpoint, paginate = false) => {
    if (endpoint === patchesApi || endpoint.startsWith(`${patchesApi}/`)) return readOnly(endpoint, paginate);
    if (endpoint === studyApi || endpoint.startsWith(`${studyApi}/`) || endpoint === appBotUser) {
      return app ? app.read(endpoint, paginate) : readOnly(endpoint, paginate);
    }
    throw new Error(`Unexpected routine preparation read endpoint: ${endpoint}`);
  };
  const write = (endpoint: string, fields: object) => {
    if (!app) throw new Error("Routine preparation planning cannot write to GitHub");
    return app.write(endpoint, fields);
  };
  const sign = () => { throw new Error("Hosted routine preparation requires the GitHub App backend"); };
  const push = () => { throw new Error("Hosted routine preparation requires the GitHub App backend"); };
  return { read, write, sign, push };
}

export interface RoutineStepResult {
  exitCode: number;
  outputs: Record<string, string>;
  summary: string;
}

const pullLabel = (number?: number) => Number.isSafeInteger(number) && number! > 0 ? `#${number}` : "pending root";

export function runRoutineStep(action: RoutineAction, {
  merge = mergePublication,
  prepare = preparePublication,
  withWriter = withPublicationWriter,
  mergeOptions = {},
  prepareOptions = {},
  appToken,
  log = console.log,
}: {
  merge?: typeof mergePublication;
  prepare?: typeof preparePublication;
  withWriter?: typeof withPublicationWriter;
  mergeOptions?: PublicationMergeOptions;
  prepareOptions?: PublicationPrepareOptions;
  appToken?: string;
  log?: (line: string) => void;
} = {}): RoutineStepResult {
  if (action === "plan-merge") {
    const result = merge({ ...mergeOptions, policy: "routine", dryRun: true, log });
    if (result.outcome === "dry-run") {
      return {
        exitCode: 0,
        outputs: { action: "merge", prepare: "skip" },
        summary: `- \`routine:merge\` plan: eligible routine root ${pullLabel(result.number)} is ready to submit.`,
      };
    }
    if (result.outcome === "no-op" || result.outcome === "hold" || result.outcome === "age") {
      const prepareNext = result.preparation === "continue" ? "continue" : "skip";
      const reason = result.outcome === "no-op" ? "no pending firmware publication" :
        result.outcome === "hold" ? `${pullLabel(result.number)} is held` : `${pullLabel(result.number)} has not reached the 168-hour cutoff`;
      return {
        exitCode: 0,
        outputs: { action: "none", prepare: prepareNext },
        summary: `- \`routine:merge\` plan: ${reason}.`,
      };
    }
    if (result.outcome === "pending") {
      return {
        exitCode: 0,
        outputs: { action: "none", prepare: "skip" },
        summary: `- \`routine:merge\` plan: ${pullLabel(result.number)} is already pending on GitHub; skipping submission and preparation.`,
      };
    }
    return {
      exitCode: 1,
      outputs: { action: "none", prepare: "skip" },
      summary: `- \`routine:merge\` plan: ${result.outcome} (see job log for details).`,
    };
  }

  if (action === "merge") {
    if (!appToken) throw new Error("Routine merge write requires an App token");
    const result = withWriter("merge", false, (writer: PublicationWriteGuard) =>
      merge({ ...mergeOptions, policy: "routine", dryRun: false, writer, log }), { token: appToken, log });
    if (result.outcome === "landed") {
      const prepareNext = result.preparation === "refresh-main" ? "continue" : "skip";
      return {
        exitCode: 0,
        outputs: { prepare: prepareNext },
        summary: `- \`routine:merge\`: verified landing of ${pullLabel(result.number)} on \`main\` (${prepareNext === "continue" ? "continuing to preparation" : "skipping preparation until successor settles"}).`,
      };
    }
    if (result.outcome === "no-op" || result.outcome === "hold" || result.outcome === "age") {
      const prepareNext = result.preparation === "continue" ? "continue" : "skip";
      return {
        exitCode: 0,
        outputs: { prepare: prepareNext },
        summary: `- \`routine:merge\`: no write needed at submission time (${result.outcome}).`,
      };
    }
    if (result.outcome === "pending") {
      return {
        exitCode: 0,
        outputs: { prepare: "skip" },
        summary: `- \`routine:merge\`: merge accepted or enqueued for ${pullLabel(result.number)}; landing not yet confirmed (inspect GitHub before retrying).`,
      };
    }
    return {
      exitCode: 1,
      outputs: { prepare: "skip" },
      summary: `- \`routine:merge\`: ${result.outcome} (see job log for details).`,
    };
  }

  if (action === "plan-prepare") {
    try {
      const result = prepare({ ...prepareOptions, branchBackend: "github-app", selection: "routine", dryRun: true, log });
      if (result.outcome === "dry-run") {
        return {
          exitCode: 0,
          outputs: { action: "prepare" },
          summary: "- `routine:prepare` plan: eligible routine firmware batch is ready to open.",
        };
      }
      return {
        exitCode: 0,
        outputs: { action: "none" },
        summary: "- `routine:prepare` plan: no eligible routine firmware batch to open.",
      };
    } catch (error) {
      log(`publication:routine: ${message(error)}`);
      return {
        exitCode: 1,
        outputs: { action: "none" },
        summary: "- `routine:prepare` plan: failed (see job log for details).",
      };
    }
  }

  if (!appToken) throw new Error("Routine preparation write requires an App token");
  try {
    const result = withWriter("prepare", false, (writer: PublicationWriteGuard) =>
      prepare({ ...prepareOptions, branchBackend: "github-app", selection: "routine", dryRun: false, writer, log }),
    { token: appToken, log });
    if (result.outcome === "prepared") {
      const target = studyPullUrl.test(result.url) ? result.url : "a new routine publication PR";
      return {
        exitCode: 0,
        outputs: {},
        summary: `- \`routine:prepare\`: opened ${target} (168-hour age gate, CI, and clean Codex review still required before merge).`,
      };
    }
    return {
      exitCode: 0,
      outputs: {},
      summary: "- `routine:prepare`: no eligible routine firmware batch remained at write time.",
    };
  } catch (error) {
    log(`publication:routine: ${message(error)}`);
    return {
      exitCode: 1,
      outputs: {},
      summary: "- `routine:prepare`: failed (see job log for details).",
    };
  }
}

function writeOutputs(file: string | undefined, outputs: Record<string, string>) {
  if (!file) return;
  for (const [key, value] of Object.entries(outputs)) {
    if (!/^[a-z]+$/.test(key) || !/^[a-z]+$/.test(value)) throw new Error("Unexpected routine workflow output");
    appendFileSync(file, `${key}=${value}\n`, "utf8");
  }
}

if (import.meta.main) {
  const action = process.argv[2];
  if (process.argv.length !== 3 || !isRoutineAction(action)) {
    console.error("Usage: node tools/publication-routine.ts <plan-merge|merge|plan-prepare|prepare>");
    process.exitCode = 1;
  } else {
    let tokens: ReturnType<typeof assertRoutineWorkflowEnv> | undefined;
    try {
      tokens = assertRoutineWorkflowEnv(action, process.env);
    } catch (error) {
      console.error(message(error));
      process.exitCode = 1;
    }
    if (tokens) {
      const marker = randomBytes(32).toString("hex");
      console.log(`::stop-commands::${marker}`);
      let result: RoutineStepResult | undefined;
      try {
        if (action === "plan-merge" || action === "merge") {
          const clients = createRoutineMergeClients(tokens);
          result = runRoutineStep(action, { mergeOptions: clients, appToken: tokens.appToken });
        } else {
          const clients = createRoutinePrepareClients(tokens);
          result = runRoutineStep(action, { prepareOptions: clients, appToken: tokens.appToken });
        }
      } catch (error) {
        console.error(`publication:routine: ${message(error)}`);
        result = {
          exitCode: 1,
          outputs: action === "plan-merge" ? { action: "none", prepare: "skip" } :
            action === "merge" ? { prepare: "skip" } : action === "plan-prepare" ? { action: "none" } : {},
          summary: `- \`routine:${action}\`: failed (see job log for details).`,
        };
      } finally {
        console.log(`::${marker}::`);
      }
      if (result) {
        writeOutputs(process.env.GITHUB_OUTPUT, result.outputs);
        if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${result.summary}\n`, "utf8");
        if (result.exitCode !== 0) process.exitCode = result.exitCode;
      }
    }
  }
}
