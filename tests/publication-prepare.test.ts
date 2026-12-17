import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { webBundleSha256 } from "../tools/build-changelog-index.ts";
import { preparePublication, publicationCutoff, selectFrozenPatch, type PublicationPrepareOptions } from "../tools/publication-prepare.ts";
import { verifyFrozenPublicationMerge } from "../tools/publication-verification.ts";

const root = join(import.meta.dirname, "..");
const study = "rwjblue/ft-891-firmware-study";
const patches = "rwjblue/ft-891-patches";
const api = `repos/${study}`;
const web = "site/web";
const history = "data/firmware-distributions";
const patchIds = ["atas-tune", "build-version", "panel-relay"];
const branch = (pin: string) => `publication/patches-${pin}`;
const url = (number: number) => `https://github.com/${study}/pull/${number}`;
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");
const date = (day: number, time = "12:00:00") => `2026-03-${String(day).padStart(2, "0")}T${time}Z`;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.name=Publication Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function write(cwd: string, path: string, text: string, mode = 0o644) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), text, { mode });
}

function commit(cwd: string, name: string, when: string, authorship = when) {
  git(cwd, "add", "-A");
  execFileSync("git", ["-c", "user.name=Publication Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "--date", authorship, "-m", name],
  { cwd, env: { ...process.env, GIT_COMMITTER_DATE: when } });
  return git(cwd, "rev-parse", "HEAD");
}

function patch(cwd: string, id: string, version: string, byte: string) {
  const slot = patchIds.indexOf(id);
  const doc = { id, name: id === "atas-tune" ? "ATAS Tune" : id, version,
    targets: { main: { regions: [{ offset: slot === -1 ? 254 : slot, hex: byte }] } } };
  const raw = JSON.stringify(doc, null, 2) + "\n";
  write(cwd, `patches/${id}/patch.toml`, `version = "${version}"\n`);
  write(cwd, `patches/${id}/patch.toml.json`, raw);
  return raw;
}

function note(cwd: string, day: number, slug: string, summary: string, audience = "operator", id = "atas-tune") {
  write(cwd, `changelog/${date(day).slice(0, 10)}/${slug}.toml`,
    `audience = "${audience}"\nsection = "Changed"\nsummary = "${summary}"\nmods = ["${id}"]\n`);
}

type Ref = { ref: string; sha: string; repo: { full_name: string; id: number } };
type Pull = { number: number; head: Ref; base: Ref; state: string; draft: boolean; created_at: string;
  html_url: string; labels: { name: string }[]; changed_files: number; body: string;
  stack?: { number: number; size: number; position: number } };

function fixture(t: { after: (fn: () => void) => void }) {
  const tmp = mkdtempSync(join(tmpdir(), "ft891-prepare-test-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const source = join(tmp, "patches");
  const target = join(tmp, "study");
  for (const repo of [source, target]) {
    mkdirSync(repo);
    git(repo, "init", "-q", "--template=", "--initial-branch=main");
  }
  const raw = new Map(patchIds.map(id => [id, patch(source, id, "1.0.0", "aa")]));
  note(source, 1, "published", "Already published.");
  const pin = commit(source, "Previously published", date(1));
  write(target, ".gitignore", "/node_modules\n/site/web/mod_guides_data.js\n/site/web/changelog_index.json\n");
  write(target, "package.json", '{"type":"module"}\n');
  symlinkSync(join(root, "node_modules"), join(target, "node_modules"), "dir");
  // Use real validation on a deliberately small curated bundle; only the compiler is stubbed.
  for (const path of ["tools/build-changelog-index.ts", "tools/build-mod-guides.ts", "tools/changelog.ts", "tools/firmware-distribution.ts",
    "tools/toml.ts", `${web}/distribution_recipe.js`, `${web}/build_code_v2.js`, "data/mods/atas-tune.toml"]) {
    mkdirSync(dirname(join(target, path)), { recursive: true });
    copyFileSync(join(root, path), join(target, path));
  }
  write(target, "tools/sync_web_patches.py", readFileSync(join(root, "tools/sync_web_patches.py"), "utf8").replace(
    /BUNDLED_PATCH_IDS: tuple\[str, \.\.\.\] = \([\s\S]*?\n\)/,
    `BUNDLED_PATCH_IDS: tuple[str, ...] = (${patchIds.map(id => JSON.stringify(id)).join(", ")})`));
  for (const [id, bytes] of raw) write(target, `${web}/patches/${id}.patch.json`, bytes);
  write(target, "data/patches-web.toml", `bundle_revision = "${pin}"\nrevision = "${pin}"\n` +
    `bundle_sha256 = "${webBundleSha256(join(target, web))}"\n`);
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
cp "$5.json" "$7"
`, 0o755);
  const secret = "offline-test-not-a-real-token";
  const key = join(tmp, "signing");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);

  const pulls: Pull[] = [];
  const writes: { endpoint: string; fields: unknown }[] = [];
  const logs: string[] = [];
  const stackNumbers: number[] = [];
  const ref = (name: string, sha: string) => ({ ref: name, sha, repo: { full_name: study, id: 1 } });
  let now = date(8);
  let beforeRead: (path: string) => void = () => {};
  let beforeWrite: (path: string) => void = () => {};
  let afterWrite: (path: string) => void = () => {};
  const changedPaths = (pull: Pull) => git(target, "diff", "--name-only", pull.base.sha, pull.head.sha).split("\n");
  const stack = () => ({ number: 40, open: true, base: { ref: "main" },
    pull_requests: stackNumbers.map(number => {
      const { state, draft, head } = pulls.find(pull => pull.number === number)!;
      return { number, state, draft, head: { ref: head.ref, sha: head.sha }, merged_at: null };
    }),
  });
  function addPull(headName: string, baseName: string, body = "") {
    const number = pulls.length + 1;
    const pr = { number, state: "open", draft: false, created_at: now, labels: [], changed_files: 0, html_url: url(number), body,
      base: ref(baseName, git(target, "rev-parse", `refs/heads/${baseName}`)),
      head: ref(headName, git(target, "rev-parse", `refs/heads/${headName}`)) };
    pr.changed_files = changedPaths(pr).length;
    pulls.push(pr);
    return pr;
  }
  const read: NonNullable<PublicationPrepareOptions["read"]> = (path, paginate) => {
    beforeRead(path);
    assert.equal(!!paginate, path.endsWith("per_page=100"), path);
    if (path.endsWith("/branches/main")) {
      return { name: "main", commit: { sha: git(path.startsWith(api) ? target : source, "rev-parse", "main") } };
    }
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
    if (signature) return { sha: signature[1], verification: { reason: "valid",
      verified: /^gpgsig /m.test(git(target, "cat-file", "-p", signature[1])) } };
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
  const restWrite: NonNullable<PublicationPrepareOptions["write"]> = (endpoint, fields) => {
    writes.push({ endpoint, fields });
    beforeWrite(endpoint);
    let result: Pull | ReturnType<typeof stack>;
    if (endpoint === `${api}/pulls`) {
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
    onRead: (hook: typeof beforeRead) => { beforeRead = hook; },
    onWrite: (hook: typeof beforeWrite) => { beforeWrite = hook; },
    afterWrite: (hook: typeof afterWrite) => { afterWrite = hook; },
    time: (value: string) => { now = value; } };
}

test("publication-prepare uses exclusive New York midnight across both DST transitions", () => {
  for (const [when, expected] of [
    ["2026-03-08T12:00:00Z", "2026-03-08T05:00:00.000Z"], ["2026-03-09T12:00:00Z", "2026-03-09T04:00:00.000Z"],
    ["2026-11-01T12:00:00Z", "2026-11-01T04:00:00.000Z"], ["2026-11-02T04:59:59Z", "2026-11-01T04:00:00.000Z"],
    ["2026-11-02T05:00:00Z", "2026-11-02T05:00:00.000Z"],
  ]) assert.equal(publicationCutoff(new Date(when)).cutoff, expected);
});

test("publication-prepare freezes the first-parent integration, not a side commit, its author date, or a cutoff-time commit", t => {
  const f = fixture(t);
  git(f.source, "switch", "-qc", "side");
  write(f.source, "side.txt", "side\n");
  const side = commit(f.source, "Old side commit", date(2));
  git(f.source, "switch", "-q", "main");
  const picked = f.first();
  execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false",
    "merge", "--no-ff", "--no-edit", side], { cwd: f.source, env: { ...process.env, GIT_COMMITTER_DATE: date(8, "05:00:00") } });
  const tip = git(f.source, "rev-parse", "main");
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(8))).cutoff), picked);
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(7))).cutoff), picked);
  assert.equal(selectFrozenPatch(f.source, tip, publicationCutoff(new Date(date(9))).cutoff), tip);
  write(f.source, "skew.txt", "Clock skew\n");
  const skew = commit(f.source, "Non-monotonic integration", date(7));
  assert.throws(() => selectFrozenPatch(f.source, skew, publicationCutoff(new Date(date(8))).cutoff), /times cross the cutoff/);
});

test("publication-prepare produces no writes for no-op, unbundled-only, or bad integration", t => {
  const f = fixture(t);
  assert.equal(f.run().outcome, "no-op");
  patch(f.source, "unbundled", "1.0.0", "bb");
  commit(f.source, "Unbundled patch", date(6));
  assert.equal(f.run().outcome, "no-op");
  assert.match(f.logs.join("\n"), /review integration: unbundled/);
  assert.match(f.logs.join("\n"), /firmware inputs are unchanged; pins have not moved/);
  note(f.source, 4, "unknown", "Manually integrate it first.", "operator", "unbundled");
  commit(f.source, "Unknown operator tag", date(7));
  assert.throws(() => f.run(), /Candidate validation failed/);
  assert.match(f.logs.join("\n"), /unknown mod IDs.*unbundled/);
  assert.deepEqual(f.writes, []);
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
});

test("publication-prepare dry run and signed root leave main untouched; retry does not duplicate", t => {
  const f = fixture(t);
  const selected = f.first();
  assert.equal(f.run({ dryRun: true, sign: () => assert.fail("dry run signed"), push: () => assert.fail("dry run pushed") }).outcome, "dry-run");
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
  assert.deepEqual(f.writes, []);
  assert.match(f.logs.join("\n"), /Would prepare distribution 2/);
  const result = f.run();
  assert.equal(result.outcome, "prepared");
  assert.equal(result.url, url(1));
  assert.equal(result.base, `main @ ${f.main}`);
  assert.equal(git(f.target, "rev-parse", "main"), f.main);
  assert.equal(f.pulls[0].head.ref, branch(selected));
  const head = f.pulls[0].head.sha;
  assert.match(git(f.target, "cat-file", "-p", head), /^gpgsig /m);
  assert.match(git(f.target, "show", `${head}:data/patches-web.toml`), new RegExp(`bundle_revision = "${selected}"\nrevision = "${selected}"`));
  assert.deepEqual(git(f.target, "diff", "--name-only", f.main, head, "--", history).split("\n"), [`${history}/2.json`]);
  assert.match(git(f.target, "show", `${head}:changelog/2026-03-08/firmware-distribution-2.toml`), /mods = \["atas-tune"\]\n.*\ndistributionRevision = 2/);
  assert.match(f.pulls[0].body, /1\.0\.0 \| 1\.1\.0/);
  assert.match(f.pulls[0].body, /First operator change/);
  assert.match(f.pulls[0].body, /First developer change/);
  assert.doesNotMatch(f.pulls[0].body, /Already published/);
  assert.equal(f.run().outcome, "no-op");
  assert.equal(f.writes.length, 1);
  assert.equal(git(f.target, "status", "--porcelain"), "");
});

test("publication-prepare creates and extends native order above a hold using only each frozen delta", t => {
  const f = fixture(t);
  const first = f.first();
  assert.equal(f.run().outcome, "prepared");
  f.pulls[0].labels.push({ name: "publication-hold" });
  const second = f.next();
  assert.equal(f.run().outcome, "prepared");
  assert.equal(f.pulls[1].base.ref, branch(first));
  assert.equal(f.pulls[1].head.ref, branch(second));
  assert.match(f.pulls[1].body, /Held below by #1/);
  assert.match(f.pulls[1].body, /1\.1\.0 \| 1\.2\.0/);
  assert.match(f.pulls[1].body, /Corrected operator change/);
  assert.doesNotMatch(f.pulls[1].body, /First operator change|First developer change/);
  assert.deepEqual(f.writes[2], { endpoint: `${api}/stacks`, fields: { pull_requests: [1, 2] } });
  assert.deepEqual(git(f.target, "diff", "--name-only", f.pulls[0].head.sha, f.pulls[1].head.sha, "--", history).split("\n"), [`${history}/3.json`]);
  f.time(date(10));
  patch(f.source, "atas-tune", "1.3.0", "dd");
  commit(f.source, "Third qualifying batch", date(9));
  assert.equal(f.run().outcome, "prepared");
  assert.deepEqual(f.writes[4], { endpoint: `${api}/stacks/40/add`, fields: { pull_requests: [3] } });
  assert.equal(f.run().outcome, "no-op");
  assert.equal(git(f.target, "rev-parse", `refs/heads/${branch(first)}`), f.pulls[0].head.sha);
});

test("publication-prepare refuses competing or manually changed ancestry without executing the PR tree", t => {
  const f = fixture(t);
  f.first();
  assert.equal(f.run().outcome, "prepared");
  f.next();
  const pr = f.pulls[0];
  git(f.target, "switch", "-q", pr.head.ref);
  write(f.target, "tools/build-mod-guides.ts", 'throw new Error("untrusted PR code ran");\n');
  pr.head.sha = commit(f.target, "Manual edits", date(8));
  pr.changed_files = git(f.target, "diff", "--name-only", "main", pr.head.sha).split("\n").length;
  git(f.target, "switch", "-q", "main");
  assert.throws(() => f.run(), /not verified the publication signature/);
  // Even a verified signature with the exact original receipt cannot authorize a different tree.
  const tree = git(f.target, "rev-parse", `${pr.head.sha}^{tree}`);
  const original = git(f.target, "rev-parse", `${pr.head.sha}^`);
  const forged = f.sign(f.target, tree, f.main, `${git(f.target, "show", "-s", "--format=%B", original)}\n`, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, forged);
  pr.head.sha = forged;
  assert.throws(() => f.run(), /differs from the generated frozen publication/);
  assert.doesNotMatch(f.logs.join("\n"), /untrusted PR code ran/);
  git(f.target, "branch", "manual-distribution", pr.head.sha);
  f.addPull("manual-distribution", "main");
  assert.throws(() => f.run(), /Competing publication roots/);
  assert.equal(f.writes.length, 1);
});

test("publication-prepare stops on ref drift and gives a safe recovery path for interrupted writes", t => {
  const race = fixture(t);
  race.first();
  race.onRead(path => {
    if (path === `${api}/pulls?state=open&per_page=100` && race.logs.some(line => line.startsWith("Preparing")) &&
        git(race.target, "rev-parse", "main") === race.main) {
      write(race.target, "README.md", "Concurrent study change\n");
      commit(race.target, "New study main", date(8));
    }
  });
  assert.throws(() => race.run(), /changed during preparation|changed while collecting status/);
  assert.deepEqual(race.writes, []);
  const interrupted = fixture(t);
  interrupted.first();
  interrupted.onWrite(() => { throw new Error("PR create connection lost"); });
  assert.throws(() => interrupted.run(), /connection lost[\s\S]*exact-head PR before retrying/);
  interrupted.time(date(9));
  assert.throws(() => interrupted.run(), /Unaccounted publication branch.*manual recovery/);
  assert.equal(interrupted.writes.length, 1);
});

test("publication-prepare does not duplicate an unlinked or already linked successor after an uncertain write", t => {
  for (const linkHappened of [false, true]) {
    const f = fixture(t);
    f.first();
    assert.equal(f.run().outcome, "prepared");
    f.next();
    const timeout = (endpoint: string) => { if (endpoint.endsWith("/stacks")) throw new Error("Stack link timed out"); };
    if (linkHappened) f.afterWrite(timeout);
    else f.onWrite(timeout);
    assert.throws(() => f.run(), /Stack link timed out[\s\S]*may not be linked/);
    if (linkHappened) assert.equal(f.run().outcome, "no-op");
    else assert.throws(() => f.run(), /require a verified native GitHub stack/);
    assert.equal(f.pulls.length, 2);
    assert.equal(f.writes.length, 3);
  }
});


test("publication-prepare does not create a ref after signing fails", t => {
  const f = fixture(t);
  f.first();
  assert.throws(() => f.run({ sign: () => { throw new Error("signing-required: fixture signer unavailable"); } }), /signing-required/);
  assert.equal(git(f.target, "branch", "--list", "publication/*"), "");
  assert.deepEqual(f.writes, []);
});

test("publication merge reconstructs the actual candidate on advanced main without executing a proposed tree", t => {
  const f = fixture(t);
  const upstream = f.first();
  assert.equal(f.run().outcome, "prepared");
  const pr = f.pulls[0];
  const head = pr.head.sha;
  const body = git(f.target, "show", "-s", "--format=%B", head) + "\n";
  function verify(base: string, proposed: string, mergeTree: string, heads = [proposed]) {
    const merge = git(f.target, "commit-tree", mergeTree, "-p", base, "-p", proposed, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, merge);
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head: proposed, createdAt: pr.created_at,
      base, candidate: merge, predecessor: f.pin, selected: upstream, revision: 2, upstream, heads }, {
      studyRemote: f.target, patchesRemote: f.source, read: f.read, log: line => f.logs.push(line),
    }));
  }
  write(f.target, "README.md", "An unrelated main advance.\n");
  const base = commit(f.target, "Update study readme", date(9));
  git(f.target, "merge", "--no-commit", "--no-ff", head);
  const expected = git(f.target, "write-tree");
  git(f.target, "merge", "--abort");
  assert.deepEqual(verify(base, head, expected), { tree: expected, reviewedHeads: [head] });
  assert.throws(() => verify(base, head, git(f.target, "rev-parse", `${head}^{tree}`)), /changes the frozen layer's diff/);

  // A signed lookalike adds executable study code. It must not be checked out or run.
  git(f.target, "checkout", "--quiet", "--detach", head);
  write(f.target, "tools/build-mod-guides.ts", 'throw new Error("untrusted merge fixture code ran");\n');
  git(f.target, "add", "tools/build-mod-guides.ts");
  const badTree = git(f.target, "write-tree");
  git(f.target, "reset", "--hard", "HEAD");
  git(f.target, "switch", "-q", "main");
  f.time(date(9));
  const forged = f.sign(f.target, badTree, f.main, body, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, forged);
  assert.throws(() => verify(base, forged, expected, [forged, head]), /changes the frozen layer's diff/);
  git(f.target, "update-ref", "refs/heads/main", f.main);
  assert.throws(() => verify(f.main, forged, badTree, [forged]), /present at PR creation/);
  f.time(date(8));
  const oldDatedForgery = f.sign(f.target, badTree, f.main, body, process.env);
  git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, oldDatedForgery);
  assert.throws(() => verify(f.main, oldDatedForgery, badTree), /does not reproduce the verified merge tree/);
  assert.doesNotMatch(f.logs.join("\n"), /untrusted merge fixture code ran/);
});

test("publication merge reuses reviewed heads only for a byte-identical mechanical rewrite", t => {
  const f = fixture(t);
  const upstream = f.first();
  assert.equal(f.run().outcome, "prepared");
  const pr = f.pulls[0];
  const old = pr.head.sha;
  const body = git(f.target, "show", "-s", "--format=%B", old) + "\n";
  const tree = git(f.target, "rev-parse", `${old}^{tree}`);
  const baseTree = git(f.target, "rev-parse", `${f.main}^{tree}`);
  const base = git(f.target, "commit-tree", baseTree, "-p", f.main, "-m", "Same-tree replacement base");
  git(f.target, "update-ref", "refs/heads/main", base);
  f.time(date(9));
  const sign = (text: string) => f.sign(f.target, tree, base, text, process.env);
  const verify = (head: string) => {
    const candidate = git(f.target, "commit-tree", tree, "-p", base, "-p", head, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, head);
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, candidate);
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head, createdAt: pr.created_at,
      base, candidate, predecessor: f.pin, selected: upstream, revision: 2, upstream, heads: [head, old] }, {
      studyRemote: f.target, patchesRemote: f.source, read: f.read, log: line => f.logs.push(line),
    }));
  };
  const next = sign(body);
  assert.deepEqual(verify(next), { tree, reviewedHeads: [next, old] });
  assert.throws(() => verify(sign(body.replace("Publication cutoff:", "Replacement\n\nPublication cutoff:"))), /head was replaced/);
});
