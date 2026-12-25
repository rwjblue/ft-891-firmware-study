import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { webBundleSha256 } from "../tools/build-changelog-index.ts";
import { preparePublication, type PublicationPrepareOptions } from "../tools/publication-prepare.ts";
import { studyId } from "../tools/publication-verification.ts";
import type { Query } from "../tools/publication-merge-github.ts";

const root = join(import.meta.dirname, "..");
const study = "rwjblue/ft-891-firmware-study";
const patches = "rwjblue/ft-891-patches";
export const api = `repos/${study}`;
const web = "site/web";
export const history = "data/firmware-distributions";
const patchIds = ["atas-tune", "build-version", "panel-relay"];
export const branch = (pin: string) => `publication/patches-${pin}`;
export const url = (number: number) => `https://github.com/${study}/pull/${number}`;
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
export const date = (day: number, time = "12:00:00") => `2026-03-${String(day).padStart(2, "0")}T${time}Z`;

export function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Publication Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function write(cwd: string, path: string, text: string, mode = 0o644) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text, { mode });
}

export function commit(cwd: string, name: string, when: string, authorship = when) {
  git(cwd, "add", "-A");
  execFileSync("git", ["-c", "user.name=Publication Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--date", authorship, "-m", name],
  { cwd, env: { ...process.env, GIT_COMMITTER_DATE: when } });
  return git(cwd, "rev-parse", "HEAD");
}

export function patch(cwd: string, id: string, version: string, byte: string) {
  const slot = patchIds.indexOf(id);
  const doc = { id, name: id === "atas-tune" ? "ATAS Tune" : id, version,
    targets: { main: { regions: [{ offset: slot === -1 ? 254 : slot, hex: byte }] } } };
  const raw = JSON.stringify(doc, null, 2) + "\n";
  write(cwd, `patches/${id}/patch.toml`, `version = "${version}"\n`);
  write(cwd, `patches/${id}/patch.toml.json`, raw);
  return raw;
}

export function note(cwd: string, day: number, slug: string, summary: string, audience = "operator", id = "atas-tune") {
  write(cwd, `changelog/${date(day).slice(0, 10)}/${slug}.toml`,
    `audience = "${audience}"\nsection = "Changed"\nsummary = "${summary}"\nmods = ["${id}"]\n`);
}

export function routineBump(cwd: string, version: string, byte: string, when: string) {
  write(cwd, "patches/atas-tune/patch.toml", `version = "${version}"\n`);
  write(cwd, "patches/atas-tune/fixture-region.h", `#define FIXTURE_HEX 0x${byte}\n`);
  return commit(cwd, `Update ATAS Tune to ${version}\n\nStudy-Integration: none`, when);
}

type Ref = { ref: string; sha: string; repo: { full_name: string; id: number } };
type Pull = { number: number; node_id: string; head: Ref; base: Ref; state: string; draft: boolean; created_at: string;
  merged: boolean; auto_merge: object | null; queued?: boolean; mergeCommit?: string;
  html_url: string; labels: { name: string }[]; changed_files: number; body: string;
  stack?: { number: number; size: number; position: number } };

export function publicationFixture(t: { after: (fn: () => void) => void }) {
  const tmp = mkdtempSync(join(tmpdir(), "ft891-prepare-test-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const source = join(tmp, "patches");
  const target = join(tmp, "study");
  for (const repo of [source, target]) {
    mkdirSync(repo);
    git(repo, "init", "-q", "--template=", "--initial-branch=main");
  }
  const raw = new Map(patchIds.map(id => [id, patch(source, id, "1.0.0", "aa")]));
  write(source, "patches/atas-tune/fixture-region.h", "/* Default to the precomputed fixture region. */\n");
  note(source, 1, "published", "Already published.");
  const pin = commit(source, "Previously published", date(1));
  write(target, ".gitignore", "/node_modules\n/site/web/mod_guides_data.js\n/site/web/changelog_index.json\n");
  write(target, "package.json", '{"type":"module"}\n');
  symlinkSync(join(root, "node_modules"), join(target, "node_modules"), "dir");
  // Use real validation on a deliberately small curated bundle; only the compiler is stubbed.
  for (const path of ["tools/build-changelog-index.ts", "tools/build-mod-guides.ts", "tools/changelog.ts", "tools/firmware-distribution.ts",
    "tools/toml.ts", "tools/upstream-flash-pin.ts", `${web}/distribution_recipe.js`, `${web}/build_code_v2.js`, "data/mods/atas-tune.toml"]) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    copyFileSync(join(root, path), join(target, path));
  }
  write(target, "tools/sync-web-patches.ts", readFileSync(join(root, "tools/sync-web-patches.ts"), "utf8").replace(
    /export const BUNDLED_PATCH_IDS: readonly string\[\] = \[[\s\S]*?\n\];/,
    `export const BUNDLED_PATCH_IDS: readonly string[] = [${patchIds.map(id => JSON.stringify(id)).join(", ")}];`));
  for (const [id, bytes] of raw) write(target, `${web}/patches/${id}.patch.json`, bytes);
  write(target, "data/patches-web.toml", `bundle_revision = "${pin}"\nrevision = "${pin}"\n` +
    `bundle_sha256 = "${webBundleSha256(join(target, web))}"\n`);
  write(target, "data/distribution-notes.json", JSON.stringify({
    schemaVersion: 1,
    patchNotes: { "2026-03-01/published.toml": 1 },
  }, null, 2) + "\n");
  write(target, `${web}/catalog.js`, `export const PATCHES_REPO_BASE = "https://github.com/${patches}/blob/${pin}";
export const PATCH_CATALOG = [
  {
    id: "atas-tune",
    bitIndex: 0,
    version: "1.0.0",
    requires: [], conflicts: [], source: { type: "local",
      url: "./patches/atas-tune.patch.json",
      sha256: "${hash(raw.get("atas-tune")!)}",
    },
  },
];
export const PATCH_BY_ID = {};
export const DISTRIBUTION_PRESETS = [];
export const GRID_PROVIDERS = [];
`);
  write(target, `${web}/patcher.js`, `const BUILD_VERSION_SHA256 = "${hash(raw.get("build-version")!)}";
const PANEL_RELAY_SHA256 = "${hash(raw.get("panel-relay")!)}";
export const DSP_DAT_MAX_SIZE = 0x30000;
export const STOCK_FINGERPRINTS = {};
export const automaticMainPatchUrl = id => './patches/' + id + '.patch.json?sha256=' +
  (id === "build-version" ? BUILD_VERSION_SHA256 : PANEL_RELAY_SHA256);
`);
  write(target, `${web}/build_id.js`, "export const BUILD_VERSION_SLOTS = {};\n");
  write(target, `${web}/patch_evidence.js`, "// local-evidence:start\n// local-evidence:end\n");
  note(target, 1, "fixture", "Study fixture.", "developer");
  execFileSync(process.execPath, ["tools/firmware-distribution.ts", "--write"], { cwd: target });
  const main = commit(target, "Publish fixture distribution", date(1));
  write(tmp, "bin/mise", `#!/bin/sh
set -eu
[ "$1 $2 $3 $4 $6" = "-E h8 run build-patch --out" ]
[ -z "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}\${SSH_AUTH_SOCK:-}" ]
[ ! -f "$HOME/.config/gh/hosts.yml" ]
region=\${5%/*}/fixture-region.h
hex=
if [ -f "$region" ]; then hex=$(sed -n 's/^#define FIXTURE_HEX 0x//p' "$region"); fi
if [ -n "$hex" ]; then
  version=$(sed -n 's/^version = "//p' "$5" | tr -d '"')
  sed -e 's/"version": "[^"]*"/"version": "'"$version"'"/' -e 's/"hex": "[^"]*"/"hex": "'"$hex"'"/' "$5.json" > "$7"
else
  cp "$5.json" "$7"
fi
`, 0o755);
  const secret = "offline-test-not-a-real-token";
  const key = join(tmp, "signing");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);

  const pulls: Pull[] = [];
  const writes: { endpoint: string; fields: unknown }[] = [];
  const comments = new Map<number, object[]>();
  const reviews = new Map<number, object[]>();
  const candidates = new Map<number, string>();
  const ci = new Set<string>();
  const logs: string[] = [];
  const stackNumbers: number[] = [];
  const ref = (name: string, sha: string) => ({ ref: name, sha, repo: { full_name: study, id: studyId } });
  let now = date(8);
  let beforeRead: (path: string) => void = () => {};
  let beforeWrite: (path: string) => void = () => {};
  let afterWrite: (path: string) => void = () => {};
  const changedPaths = (pull: Pull) => git(target, "diff", "--name-only", `${pull.base.sha}...${pull.head.sha}`).split("\n");
  const stack = () => ({ number: 40, open: true, base: { ref: "main" },
    pull_requests: stackNumbers.map(number => {
      const { state, draft, head } = pulls.find(pull => pull.number === number)!;
      return { number, state, draft, head: { ref: head.ref, sha: head.sha }, merged_at: null };
    }),
  });
  function addPull(headName: string, baseName: string, body = "") {
    const number = pulls.length + 1;
    const pr = { number, node_id: `PR_fixture_${number}`, state: "open", merged: false, draft: false, auto_merge: null,
      created_at: now, labels: [], changed_files: 0, html_url: url(number), body,
      base: ref(baseName, git(target, "rev-parse", `refs/heads/${baseName}`)),
      head: ref(headName, git(target, "rev-parse", `refs/heads/${headName}`)) };
    pr.changed_files = changedPaths(pr).length;
    pulls.push(pr);
    return pr;
  }
  const read: NonNullable<PublicationPrepareOptions["read"]> = (path, paginate) => {
    beforeRead(path);
    assert.equal(!!paginate, path.endsWith("per_page=100"), path);
    if (path === api) return { id: studyId, full_name: study, default_branch: "main", allow_squash_merge: true };
    if (path.endsWith("/branches/main")) {
      return { name: "main", commit: { sha: git(path.startsWith(api) ? target : source, "rev-parse", "main") }, protected: false };
    }
    if (path === `${api}/git/matching-refs/heads/publication/patches-`) {
      return git(target, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/publication").split("\n").filter(Boolean).map(line => {
        const [ref, sha] = line.split(" ");
        return { ref, object: { type: "commit", sha } };
      });
    }
    const comment = /\/issues\/(\d+)\/comments\?/.exec(path);
    const review = /\/pulls\/(\d+)\/reviews\?/.exec(path);
    if (comment) return [comments.get(+comment[1]) ?? []];
    if (review) return [reviews.get(+review[1]) ?? []];
    if (path === `${api}/rules/branches/main?per_page=100`) return [[]];
    const checks = /\/commits\/([0-9a-f]{40})\/check-runs\?/.exec(path);
    const statuses = /\/commits\/([0-9a-f]{40})\/status\?/.exec(path);
    if (checks) {
      const check_runs = ci.has(checks[1]) ? ["Check (ubuntu-latest)", "Check (macos-latest)", "Compare static sites (ubuntu-latest)",
        "Sim Acceptance Scope (ubuntu-latest)", "Sim Acceptance (ubuntu-latest)"].map(name => ({
        name, head_sha: checks[1], status: "completed", conclusion: "success", app: { id: 15368 },
      })) : [];
      return [{ total_count: check_runs.length, check_runs }];
    }
    if (statuses) return [{ sha: statuses[1], total_count: 0, statuses: [] }];
    if (path === `${api}/pulls?state=open&per_page=100`) return [pulls.filter(pr => pr.state === "open")];
    if (path.startsWith(`${api}/pulls?state=all&head=`)) {
      const head = new URL(`https://example.invalid/${path}`).searchParams.get("head");
      return [pulls.filter(pr => `rwjblue:${pr.head.ref}` === head)];
    }
    const files = /\/pulls\/(\d+)\/files\?/.exec(path);
    const pull = /\/pulls\/(\d+)$/.exec(path);
    if (files) return [changedPaths(pulls[+files[1] - 1]).map(filename => ({ filename }))];
    if (pull) return pulls[+pull[1] - 1];
    if (path === `${api}/stacks/40`) return stack();
    if (path.startsWith(`${api}/stacks?pull_request=`)) return stackNumbers.includes(Number(path.split("=")[1])) ? [stack()] : [];
    const contents = /\/contents\/(.+)\?ref=([0-9a-f]{40})/.exec(path);
    if (contents) return { type: "file", encoding: "base64", content: Buffer.from(git(target, "show", `${contents[2]}:${contents[1]}`)).toString("base64") };
    const tree = /\/git\/trees\/(.+)$/.exec(path);
    if (tree) return { truncated: false, tree: git(target, "ls-tree", decodeURIComponent(tree[1])).split("\n").map(line => {
      const [mode, type, sha, path] = line.split(/\s+/);
      return { mode, type, sha, path };
    }) };
    const signature = /\/git\/commits\/([0-9a-f]{40})$/.exec(path);
    if (signature) {
      const sha = signature[1];
      return { sha, tree: { sha: git(target, "rev-parse", `${sha}^{tree}`) },
        parents: git(target, "rev-list", "--parents", "-n1", sha).split(" ").slice(1).map(sha => ({ sha })),
        verification: { reason: "valid", verified: /^gpgsig /m.test(git(target, "cat-file", "-p", sha)) } };
    }
    const compare = /\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})\?/.exec(path);
    if (compare) {
      const [, from, to] = compare;
      const cwd = path.startsWith(api) ? target : source;
      const merged = git(cwd, "merge-base", from, to);
      const list = git(cwd, "log", "--reverse", "--format=%H%x09%s", `${from}..${to}`);
      const commits = list.split("\n").filter(Boolean).map(line => {
        const [sha, message] = line.split("\t");
        return { sha, commit: { message } };
      });
      const data = { status: merged === from ? "ahead" : "diverged", base_commit: { sha: from }, merge_base_commit: { sha: merged },
        ahead_by: commits.length, behind_by: merged === from ? 0 : 1, total_commits: commits.length, commits };
      return paginate ? [data] : data;
    }
    assert.fail(`Unexpected GitHub read ${path}`);
  };
  const query: Query = (query, variables) => {
    const { id } = variables as { id: string };
    const pull = pulls.find(pull => pull.node_id === id)!;
    assert.ok(pull);
    const connection = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
    if (query.includes("timelineItems")) return { node: { id, timelineItems: connection } };
    if (query.includes("reviewThreads")) return { node: { id, reviewThreads: connection } };
    if (query.includes("autoMergeRequest(includeStack: true)")) return { node: { id, autoMergeRequest: null } };
    return { node: { id, number: pull.number, state: pull.merged ? "MERGED" : pull.state.toUpperCase(), isDraft: pull.draft, merged: pull.merged,
      headRefName: pull.head.ref, headRefOid: pull.head.sha, headRef: { target: { oid: pull.head.sha } },
      baseRefName: pull.base.ref, baseRef: { target: { oid: pull.base.sha } },
      mergeable: candidates.has(pull.number) ? "MERGEABLE" : "UNKNOWN", mergeStateStatus: candidates.has(pull.number) ? "CLEAN" : "UNKNOWN",
      potentialMergeCommit: candidates.has(pull.number) ? { oid: candidates.get(pull.number) } : null,
      mergeCommit: pull.mergeCommit ? { oid: pull.mergeCommit } : null, reviewDecision: null,
      isInMergeQueue: !!pull.queued, isMergeQueueEnabled: false, autoMergeRequest: pull.auto_merge } };
  };
  const restWrite = (endpoint: string, fields: object, method: "POST" | "PATCH" = "POST") => {
    writes.push({ endpoint, fields });
    beforeWrite(endpoint);
    let result: object;
    const issue = /\/issues\/(\d+)\/comments$/.exec(endpoint);
    if (issue) {
      assert.equal(method, "POST");
      const id = +issue[1];
      comments.set(id, [...(comments.get(id) ?? []), fields]);
      result = fields;
    } else if (method === "PATCH") {
      assert.deepEqual(fields, { state: "closed" });
      const number = Number(endpoint.split("/").at(-1));
      const pr = pulls[number - 1];
      assert.equal(pr.state, "open");
      pr.state = "closed";
      result = pr;
    } else if (endpoint === `${api}/pulls`) {
      const { head, base, body, draft } = fields as { head: string; base: string; body: string; draft: boolean };
      assert.equal(draft, false);
      assert.ok(!pulls.some(pr => pr.head.ref === head));
      result = addPull(head, base, body);
    } else {
      assert.equal(endpoint, stackNumbers.length ? `${api}/stacks/40/add` : `${api}/stacks`);
      stackNumbers.push(...(fields as { pull_requests: number[] }).pull_requests);
      for (const [i, number] of stackNumbers.entries()) pulls[number - 1].stack = { number: 40, size: stackNumbers.length, position: i + 1 };
      result = stack();
    }
    afterWrite(endpoint);
    return structuredClone(result);
  };
  const sign: NonNullable<PublicationPrepareOptions["sign"]> = (cwd, tree, parent, body, env) => execFileSync("git", [
    "-c", "user.name=Publication Fixture", "-c", "user.email=fixture@example.invalid", "-c", "gpg.format=ssh",
    "-c", `user.signingkey=${key}`, "commit-tree", "-S", tree, "-p", parent,
  ], { cwd, env: { ...env, GIT_COMMITTER_DATE: now, GIT_AUTHOR_DATE: now }, input: body, encoding: "utf8" }).trim();
  function compilerEnvironment<T>(run: () => T) {
    const originalPath = process.env.PATH;
    const originalToken = process.env.GH_TOKEN;
    process.env.PATH = `${tmp}/bin:${originalPath}`;
    process.env.GH_TOKEN = secret;
    try {
      return run();
    } finally {
      process.env.PATH = originalPath;
      if (originalToken === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = originalToken;
    }
  }
  const first = () => {
    patch(source, "atas-tune", "1.1.0", "bb");
    note(source, 5, "first", "First operator change.");
    note(source, 5, "tooling", "First developer change.", "developer");
    return commit(source, "First qualifying batch", date(6), date(12));
  };
  const next = () => {
    now = date(9);
    patch(source, "atas-tune", "1.2.0", "cc");
    note(source, 5, "first", "Corrected operator change.");
    return commit(source, "Second qualifying batch", date(8), date(1));
  };
  const run = (options: PublicationPrepareOptions = {}) => compilerEnvironment(() => preparePublication({
    studyRemote: target, patchesRemote: source, read, write: restWrite, log: line => logs.push(line), clock: () => new Date(now),
    sign, ...options,
  }));
  return { run, source, target, main, pin, first, next, sign, addPull, pulls, writes, logs, tmp, read, compilerEnvironment,
    query, restWrite, comments, reviews, ci, candidates, clock: () => new Date(now),
    onRead: (hook: typeof beforeRead) => { beforeRead = hook; },
    onWrite: (hook: typeof beforeWrite) => { beforeWrite = hook; },
    afterWrite: (hook: typeof afterWrite) => { afterWrite = hook; },
    time: (value: string) => { now = value; } };
}
