import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { preparePublication } from "../tools/publication-prepare.ts";
import { stageAppPublicationBranch, writePublicationAppGitHub } from "../tools/publication-prepare-app.ts";
import { branch, parseReceipt, studyApi } from "../tools/publication-verification.ts";

const api = `${studyApi}/git`;
const bot = "ft-891-automation[bot]";
const identity = { name: bot, email: `42+${bot}@users.noreply.github.com` };
const head = "a".repeat(40);
const selected = "b".repeat(40);
const cut = { day: "2026-12-17", cutoff: "2026-12-17T05:00:00.000Z", selected, upstream: selected };
const ref = `refs/heads/${branch(selected)}`;
const body = `Bundle the frozen upstream patch updates\n\nPublication cutoff: ${cut.cutoff}\nObserved patches main: ${selected}\n`;
const pin = "data/patches-web.toml";
const patch = "site/web/patches/atas-tune.patch.json";
const snapshot = "data/firmware-distributions/2.json";
const note = `changelog/${cut.day}/firmware-distribution-2.toml`;
const unchanged = "site/web/catalog.js";
const contents = new Map([[note, "generated note\n"], [snapshot, "{\"revision\": 2}\n"], [pin, "new pin\n\n"], [patch, "{\"patch\": true}\n"]]);
const blobSha = (bytes: Buffer) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

function stagedCandidate(t: TestContext) {
  const candidate = mkdtempSync(join(tmpdir(), "ft891-app-test-"));
  t.after(() => rmSync(candidate, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Synthetic test", GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Synthetic test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const runGit = (...args: string[]) => git(candidate, ...args);
  const put = (path: string, value: string) => {
    const fullPath = join(candidate, path);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, value);
    runGit("add", "--", path);
  };
  runGit("init", "--quiet", "--template=");
  put(pin, "old pin\n");
  put(patch, "old patch\n");
  put(unchanged, "unchanged\n");
  const baseTree = runGit("write-tree");
  const parent = runGit("commit-tree", "--no-gpg-sign", baseTree, "-m", "Synthetic base");
  for (const [path, value] of contents) put(path, value);
  const tree = runGit("write-tree");
  put(pin, "unstaged input must not be uploaded\n");
  return { baseTree, parent, tree, workspace: { candidate, env, git }, put, runGit };
}

function mockedGitHub({ parent, tree, workspace }: ReturnType<typeof stagedCandidate>, commitBody = body) {
  let retained = false;
  let created = false;
  let alter = (_endpoint: string, value: object): unknown => value;
  const writer = {
    requireRecovery() { retained = true; },
    confirmSettled() { retained = false; },
  };
  const writes: { endpoint: string; fields: object }[] = [];
  const reads: string[] = [];
  const commit = { sha: head, tree: { sha: tree }, parents: [{ sha: parent }], message: commitBody.slice(0, -1),
    author: identity, committer: { name: "GitHub", email: "noreply@github.com" },
    verification: { verified: true, reason: "valid", signature: "mock signature", payload: "mock signed payload" } };
  const match = { ref, object: { type: "commit", sha: head } };
  const read = (endpoint: string) => {
    reads.push(endpoint);
    if (endpoint === `users/${encodeURIComponent(bot)}`) return alter(endpoint, { login: bot, type: "Bot", id: 42 });
    if (endpoint === `${api}/commits/${head}`) return alter(endpoint, commit);
    if (endpoint === `${api}/ref/${ref.slice("refs/".length)}` && created) return alter(endpoint, match);
    return assert.fail(`Unexpected GitHub read: ${endpoint}`);
  };
  const write = (endpoint: string, fields: object) => {
    assert.equal(retained, true, "the writer must protect a remote POST before it starts");
    writes.push({ endpoint, fields });
    if (endpoint === `${api}/blobs`) return alter(endpoint, { sha: blobSha(Buffer.from((fields as { content: string }).content, "base64")) });
    if (endpoint === `${api}/trees`) return alter(endpoint, { sha: tree });
    if (endpoint === `${api}/commits`) return alter(endpoint, commit);
    if (endpoint === `${api}/refs`) {
      assert.equal(created, false, "must not retry creation");
      created = true;
      return alter(endpoint, match);
    }
    return assert.fail(`Unexpected GitHub write: ${endpoint}`);
  };
  return { reads, writes, retained: () => retained, alterResponse: (next: typeof alter) => { alter = next; },
    stage: (nextTree = tree, outputs = [...contents.keys(), unchanged]) => stageAppPublicationBranch(workspace,
      { parent, tree: nextTree, body: commitBody, cut: parseReceipt(commitBody.trimEnd(), selected), revision: 2, outputs, read, write, writer }) };
}

test("publication-prepare App backend uploads only the staged delta and creates a ref directly at the verified commit", t => {
  const candidate = stagedCandidate(t);
  const github = mockedGitHub(candidate);
  const staged = github.stage();
  assert.equal(staged.head, head);
  assert.equal(github.retained(), false);
  assert.deepEqual(github.reads, [`users/${encodeURIComponent(bot)}`, `${api}/commits/${head}`]);
  assert.deepEqual(github.writes, [
    ...[...contents.values()].map(value => ({ endpoint: `${api}/blobs`, fields: { content: Buffer.from(value).toString("base64"), encoding: "base64" } })),
    { endpoint: `${api}/trees`, fields: { base_tree: candidate.baseTree, tree: [...contents].map(([path, bytes]) =>
      ({ path, sha: blobSha(Buffer.from(bytes)), mode: "100644", type: "blob" })) } },
    { endpoint: `${api}/commits`, fields: { message: body, tree: candidate.tree, parents: [candidate.parent] } },
  ]);
  staged.create();
  assert.deepEqual(github.writes.at(-1), { endpoint: `${api}/refs`, fields: { ref, sha: head } });
  assert.equal(github.reads.at(-1), `${api}/ref/${ref.slice("refs/".length)}`);
  assert.equal(github.retained(), true, "keep the claim until the surrounding PR/stack workflow is settled");
});

test("publication-prepare App backend signs the exact routine receipt and creates only the selected ref", t => {
  const candidate = stagedCandidate(t);
  const cutoffTip = "c".repeat(40);
  const message = body.replace(`Observed patches main: ${selected}`, `Observed patches main: ${cutoffTip}`) +
    `Publication routine: ${JSON.stringify({ version: 1, predecessor: "d".repeat(40), cutoffTip, selected })}\n`;
  const github = mockedGitHub(candidate, message);
  github.stage().create();
  assert.deepEqual(github.writes.slice(-2), [
    { endpoint: `${api}/commits`, fields: { message, tree: candidate.tree, parents: [candidate.parent] } },
    { endpoint: `${api}/refs`, fields: { ref, sha: head } },
  ]);
});

test("publication-prepare App backend rejects arbitrary output paths and changes to file modes before any write", t => {
  const candidate = stagedCandidate(t);
  const github = mockedGitHub(candidate);
  for (const path of ["README.md", "data/firmware-distributions/1.json", "site/web/patches/enroll-me.patch.json"]) {
    candidate.put(path, "unexpected\n");
    assert.throws(() => github.stage(candidate.runGit("write-tree"), [...contents.keys(), path]), /outside the generated allowlist/);
    candidate.runGit("rm", "-f", "--", path);
  }
  candidate.runGit("update-index", "--chmod=+x", pin);
  assert.throws(() => github.stage(candidate.runGit("write-tree")), /outside the generated allowlist/);
  assert.deepEqual(github.reads, []);
  assert.deepEqual(github.writes, []);
});

test("publication-prepare App backend rejects bad object identities, commit fields and signatures before publication", t => {
  const candidate = stagedCandidate(t);
  for (const [suffix, diff, expected] of [
    ["blobs", { sha: head }, /blob SHA/], ["trees", { sha: head }, /tree SHA/],
    ["commits", { sha: "not-a-sha" }, /commit SHA/], ["commits", { tree: { sha: head } }, /expected SHA, tree, parent and message/],
    ["commits", { parents: [{ sha: candidate.parent }, { sha: head }] }, /expected SHA, tree, parent and message/],
    ["commits", { parents: [{ sha: head }] }, /expected SHA, tree, parent and message/],
    ["commits", { message: "different receipt" }, /expected SHA, tree, parent and message/],
    ["commits", { verification: { verified: false, reason: "unsigned" } }, /verify the expected App bot/],
    ["commits", { verification: { verified: true, reason: "unknown_key", signature: "mock", payload: "mock" } }, /verify the expected App bot/],
    ["commits", { verification: { verified: true, reason: "valid", signature: null, payload: null } }, /verify the expected App bot/],
    ["commits", { author: { ...identity, email: `77+${bot}@users.noreply.github.com` } }, /verify the expected App bot/],
    ["commits", { committer: { name: "Someone", email: "test@example.invalid" } }, /verify the expected App bot/],
    [`commits/${head}`, { sha: selected }, /expected SHA, tree, parent and message/],
  ] as const) {
    const github = mockedGitHub(candidate);
    github.alterResponse((endpoint, value) => endpoint === `${api}/${suffix}` ? { ...value, ...diff } : value);
    assert.throws(() => github.stage(), expected);
    assert.ok(!github.writes.some(({ endpoint }) => endpoint === `${api}/refs`));
    assert.equal(github.retained(), false, "a definitive object response did not move a ref");
  }
});

test("publication-prepare App backend retains the claim without retrying an ambiguous write or bad ref readback", t => {
  const candidate = stagedCandidate(t);
  for (const suffix of ["commits", "refs", `ref/${ref.slice("refs/".length)}`]) {
    const github = mockedGitHub(candidate);
    github.alterResponse((endpoint, value) => {
      if (endpoint !== `${api}/${suffix}`) return value;
      if (suffix.startsWith("ref/")) return { ref, object: { type: "commit", sha: selected } };
      throw new Error("response lost");
    });
    assert.throws(() => github.stage().create(), /response lost|ref does not match/);
    assert.equal(github.retained(), true);
    assert.equal(github.writes.filter(({ endpoint }) => endpoint === `${api}/commits`).length, 1);
    assert.equal(github.writes.filter(({ endpoint }) => endpoint === `${api}/refs`).length, suffix === "commits" ? 0 : 1);
  }
});

test("publication-prepare App write mode requires a writer and cannot update refs", () => {
  assert.throws(() => preparePublication({ branchBackend: "github-app", read: () => assert.fail("read before writer check") }),
    /requires the publication writer claim/);
  assert.throws(() => writePublicationAppGitHub(`${api}/refs/heads/main`, { sha: head }), /Unexpected GitHub App publication write endpoint/);
  assert.throws(() => writePublicationAppGitHub("repos/somewhere/else/git/refs", { ref, sha: head }), /Unexpected GitHub App publication write endpoint/);
});
