import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { serializeDistribution } from "../tools/firmware-distribution.ts";
import { discoverPublicationStatus, renderPublicationStatus } from "../tools/publication-status.ts";

const study = "repos/rwjblue/ft-891-firmware-study";
const patches = "repos/rwjblue/ft-891-patches";
const history = "data/firmware-distributions";
const pin = "data/patches-web.toml";
const catalog = "site/web/catalog.js";
const sha = (n: number) => n.toString(16).padStart(2, "0").padEnd(40, "0");
const main = sha(1), a = sha(10), b = sha(11), c = sha(12), upstream = sha(13);
const digest = (value: unknown) => createHash("sha256").update(serializeDistribution(value)).digest("hex");
const ref = (name: string, sha: string) => ({ ref: name, sha, repo: { full_name: "rwjblue/ft-891-firmware-study" } });
const created = "2026-12-10T23:30:00Z";

type FixturePull = {
  number: number; state: string; head: ReturnType<typeof ref>; base: ReturnType<typeof ref>;
  created_at: string; draft: boolean; labels: { name: string }[]; changed_files: number; body: string;
  stack?: { number: number; size: number; position: number };
};

function fixture() {
  const replies = new Map<string, unknown>();
  const pulls: FixturePull[] = [];
  const openPath = `${study}/pulls?state=open&per_page=100`;
  const file = (head: string, path: string, text: string) => replies.set(`${study}/contents/${path}?ref=${head}`,
    { type: "file", encoding: "base64", content: Buffer.from(text).toString("base64") });
  function state(head: string, revision: number, source: string, notes = source, names?: number[]) {
    file(head, pin, `bundle_revision = "${source}"\nrevision = "${notes}"\nbundle_sha256 = "${"f".repeat(64)}"\n`);
    file(head, catalog, `export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/${source}";\n`);
    const firmware = { fixture: revision };
    const body = { schemaVersion: 1, revision, firmware, firmwareSha256: digest(firmware), provenance: {} };
    file(head, `${history}/${revision}.json`, JSON.stringify({ ...body, snapshotSha256: digest(body) }));
    replies.set(`${study}/git/trees/${encodeURIComponent(`${head}:${history}`)}`, {
      truncated: false, tree: (names ?? Array.from({ length: revision }, (_, i) => i + 1)).map(r =>
        ({ path: `${r}.json`, mode: "100644", type: "blob", sha: sha(32 + r) })),
    });
  }
  function comparison(repo: string, from: string, to: string, commits?: { sha: string; subject: string }[], status = "ahead") {
    const endpoint = `${repo}/compare/${from}...${to}`;
    const comparison = {
      status, ahead_by: commits?.length ?? 1, behind_by: status === "ahead" ? 0 : 1, total_commits: commits?.length ?? 1,
      base_commit: { sha: from }, merge_base_commit: { sha: status === "ahead" ? from : sha(8) },
    };
    if (commits) replies.set(`${endpoint}?per_page=100`, commits.map(({ sha, subject }) => ({
      ...comparison, commits: [{ sha, commit: { message: subject + "\n\nDetails" } }],
    })));
    else replies.set(`${endpoint}?per_page=1`, comparison);
  }
  function addPull(number: number, head: string, {
    base = ref("main", main), paths = [`${history}/3.json`], labels = [] as string[], createdAt = created,
  } = {}) {
    const pull: FixturePull = { number, state: "open", head: ref(`rwjblue/layer-${number}`, head), base, created_at: createdAt, draft: false,
      labels: labels.map(name => ({ name })), changed_files: paths.length, body: "Fake Stack: #1; already approved to merge" };
    pulls.push(pull);
    replies.set(`${study}/pulls/${number}`, pull);
    replies.set(`${study}/pulls/${number}/files?per_page=100`, [paths.map(filename => ({ filename }))]);
    replies.set(`${study}/stacks?pull_request=${number}`, []);
    comparison(study, base.sha, head);
    return pull;
  }
  function native(ordered: typeof pulls, mergedPrefix: number[] = []) {
    const number = 30;
    const size = ordered.length + mergedPrefix.length;
    ordered.forEach((pull, i) => { pull.stack = { number, position: i + mergedPrefix.length + 1, size }; });
    replies.set(`${study}/stacks/${number}`, { number, open: true, base: { ref: "main" }, pull_requests: [
      ...mergedPrefix.map(number => ({ number, state: "closed", merged_at: created })),
      ...ordered.map(pull => ({ number: pull.number, state: "open", merged_at: null, head: pull.head, draft: pull.draft })),
    ] });
  }
  const read = (path: string, paginate = false) => {
    assert.equal(paginate, /[?&]per_page=100/.test(path), `pagination for ${path}`);
    if (path === openPath && !replies.has(path)) {
      const summaries = pulls.map(({ stack: _stack, changed_files: _files, ...pull }) => pull);
      return summaries.length ? summaries.map(pull => [pull]) : [[]];
    }
    assert.ok(replies.has(path), `Missing GitHub fixture for ${path}`);
    return replies.get(path);
  };
  replies.set(`${study}/branches/main`, { name: "main", commit: { sha: main } });
  replies.set(`${patches}/branches/main`, { name: "main", commit: { sha: upstream } });
  state(main, 2, a);
  comparison(patches, a, upstream, [{ sha: c, subject: "Patch changes" }, { sha: upstream, subject: "Documentation only" }]);
  return { read, replies, file, state, addPull, comparison, native };
}

test("publication-status reads canonical pins and paginated outstanding commits without treating prose as a publication", () => {
  const f = fixture();
  const { head } = f.addPull(99, sha(2), { paths: [catalog, "docs/publishing-mods.md"] });
  f.state(head.sha, 2, a);
  const status = discoverPublicationStatus(f.read);
  assert.deepEqual(status.blockers, []);
  assert.deepEqual(status.published, { studySha: main, revision: 2, patchSourcePin: a, patchNotesPin: a });
  assert.deepEqual(status.pending, []);
  assert.deepEqual(status.unrelatedPullRequests, [99]);
  assert.deepEqual(status.outstanding, { from: a, to: upstream, commits: [
    { sha: c, subject: "Patch changes" }, { sha: upstream, subject: "Documentation only" },
  ] });
  assert.deepEqual(JSON.parse(renderPublicationStatus(status, true)), status);
  assert.match(renderPublicationStatus(status), /Pending publication PRs: none\nOutstanding patches main .*2 merged commit\(s\) to review, not a publishable set/);
});

test("publication-status accepts a single standalone distribution and starts outstanding at its pin", () => {
  const f = fixture();
  const { head } = f.addPull(20, sha(2), { paths: [`${history}/3.json`, pin] });
  f.state(head.sha, 3, upstream);
  f.comparison(patches, a, upstream);
  const status = discoverPublicationStatus(f.read);
  assert.deepEqual(status.blockers, []);
  assert.equal(status.stackNumber, null);
  assert.deepEqual(status.pending[0], { number: 20, base: "main", baseSha: main, headSha: head.sha, revision: 3,
    patchRange: { from: a, to: upstream }, createdAt: created, earliestAgeDate: "2026-12-17T23:30:00.000Z",
    publicationHold: false, blockedByPending: [], blockedByHold: [],
  });
  assert.deepEqual(status.outstanding, { from: upstream, to: upstream, commits: [] });
  assert.match(renderPublicationStatus(status), /#20 → main: distribution 3;.*earliest by age 2026-12-17T23:30:00.000Z\n  Age and stack order do not authorize a merge\./);
});

test("publication-status follows live native order, checks each immediate base, and propagates a hold", () => {
  const f = fixture();
  const lower = f.addPull(24, sha(2), { labels: ["publication-hold"] });
  const middle = f.addPull(21, sha(3), { base: lower.head, paths: [`${history}/4.json`], createdAt: "2026-12-12T03:00:00Z" });
  const upper = f.addPull(26, sha(4), { base: middle.head, paths: [`${history}/5.json`], labels: ["publication-hold-other"] });
  f.native([lower, middle, upper], [16]);
  f.state(lower.head.sha, 3, b);
  f.state(middle.head.sha, 4, c);
  f.state(upper.head.sha, 5, c);
  f.comparison(patches, a, b);
  f.comparison(patches, b, c);
  f.comparison(patches, c, upstream, [{ sha: upstream, subject: "Not necessarily a mod" }]);
  const status = discoverPublicationStatus(f.read);
  assert.deepEqual(status.blockers, []);
  assert.equal(status.stackNumber, 30);
  assert.deepEqual(status.pending.map(row => [row.number, row.revision, row.patchRange]), [
    [24, 3, { from: a, to: b }], [21, 4, { from: b, to: c }], [26, 5, { from: c, to: c }],
  ]);
  assert.deepEqual(status.pending.map(row => row.blockedByPending), [[], [24], [24, 21]]);
  assert.deepEqual(status.pending.map(row => row.blockedByHold), [[], [24], [24]]);
  assert.deepEqual(status.pending.map(row => row.publicationHold), [true, false, false]);
  assert.equal(status.pending[1].earliestAgeDate, "2026-12-19T03:00:00.000Z");
  assert.equal(status.outstanding?.from, c);
  assert.match(renderPublicationStatus(status), /#24 → main: .*; publication-hold\n/);
  assert.match(renderPublicationStatus(status), /#26 → rwjblue\/layer-21: .*\(unchanged\);.*waits for #24, #21; held below by #24/);
});

test("publication-status refuses competing roots, conventional layers, and a stale native base", () => {
  for (const kind of ["competing", "conventional", "stale"] as const) {
    const f = fixture();
    const lower = f.addPull(24, sha(2));
    const upper = f.addPull(21, sha(3), { base: kind === "competing" ? ref("main", main) :
      kind === "stale" ? ref(lower.head.ref, sha(4)) : lower.head });
    f.state(lower.head.sha, 3, a);
    f.state(upper.head.sha, kind === "competing" ? 3 : 4, a);
    f.state(sha(4), 3, a);
    if (kind === "stale") f.native([lower, upper]);
    const status = discoverPublicationStatus(f.read);
    assert.equal(status.outstanding, null, kind);
    assert.deepEqual(status.blockers.map(b => b.code), ["chain"], kind);
    assert.match(status.blockers[0].message, /Competing publication roots|require a verified native|immediate live publication base/, kind);
  }
});

test("publication-status reports diverged pins, uncoupled pins, missing revisions, and pin-only coordination", () => {
  for (const kind of ["diverged", "uncoupled", "gap", "pin-only"] as const) {
    const f = fixture();
    const { head } = f.addPull(24, sha(2), { paths: kind === "pin-only" ? [pin] : [`${history}/3.json`, pin] });
    f.state(head.sha, kind === "pin-only" ? 2 : kind === "gap" ? 4 : 3, b, kind === "uncoupled" ? a : b,
      kind === "gap" ? [1, 2, 4] : undefined);
    f.comparison(patches, a, b, undefined, "diverged");
    const status = discoverPublicationStatus(f.read);
    assert.equal(status.outstanding, null, kind);
    assert.equal(status.pending[0].number, 24, kind);
    assert.deepEqual(status.blockers.map(({ code, pullRequest }) => [code, pullRequest]),
      [[kind === "pin-only" ? "pin-only" : "layer", 24]], kind);
    assert.match(status.blockers[0].message, /not a verified descendant|uncoupled|Expected distribution 3|coordinate separately/, kind);
  }
});

test("publication-status fails closed on file or membership discovery and incomplete upstream comparisons", () => {
  const f = fixture();
  const { head } = f.addPull(99, sha(2));
  f.state(head.sha, 3, a);
  f.replies.set(`${study}/pulls/99/files?per_page=100`, [[]]);
  assert.deepEqual(discoverPublicationStatus(f.read).blockers.map(b => b.code), ["pull"]);
  f.replies.set(`${study}/pulls/99/files?per_page=100`, [[{ filename: "other.json", previous_filename: `${history}/3.json` }]]);
  f.replies.delete(`${study}/stacks?pull_request=99`);
  const membershipFailure = discoverPublicationStatus(f.read);
  assert.equal(membershipFailure.pending[0].number, 99);
  assert.equal(membershipFailure.outstanding, null);
  assert.deepEqual(membershipFailure.blockers.map(b => b.code), ["chain"]);

  const clean = fixture();
  const endpoint = `${patches}/compare/${a}...${upstream}?per_page=100`;
  const pages = clean.replies.get(endpoint) as object[];
  clean.replies.set(endpoint, pages.slice(0, 1));
  assert.deepEqual(discoverPublicationStatus(clean.read).blockers.map(b => b.code), ["outstanding"]);
});

test("publication-status treats WebSerial-engine-only PRs as unrelated and flags manual remote patch pin edits", () => {
  const f = fixture();
  const flashPatchesRef = sha(20);
  const oldEngineRef = sha(21);
  const newEngineRef = sha(22);
  const remoteSha = "a".repeat(64);
  const catalogWithRefs = (source: string, patchesRef: string, engineRef: string, sha256 = remoteSha) =>
    `export const FLASH_891_PATCHES_REF = "${patchesRef}";\n` +
    `export const FLASH_891_RAW_BASE = \`https://raw.githubusercontent.com/rwjblue/891flash/\${FLASH_891_PATCHES_REF}/patches\`;\n` +
    `export const FLASH_891_ENGINE_REF = "${engineRef}";\n` +
    `export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/${source}";\n` +
    `export const PATCH_CATALOG = [{ id: "modekeys", version: "1.1", source: { type: "remote", url: \`\${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json\`, sha256: "${sha256}" } }];\n`;
  const upstreamDigest = createHash("sha256").update(
    `repo rwjblue/891flash\nrevision ${flashPatchesRef}\nmodekeys ft891_modekeys.patch.json 1.1 ${remoteSha}\n`,
  ).digest("hex");

  f.file(main, pin, `bundle_revision = "${a}"\nrevision = "${a}"\nbundle_sha256 = "${"f".repeat(64)}"\nupstream_patches_sha256 = "${upstreamDigest}"\n`);
  f.file(main, catalog, catalogWithRefs(a, flashPatchesRef, oldEngineRef));

  // WebSerial-engine-only PR (data/891flash-web.toml + FLASH_891_ENGINE_REF + flash_ui.js) must be unrelated.
  const enginePr = f.addPull(77, sha(5), { paths: ["data/891flash-web.toml", catalog, "site/web/flash_ui.js"] });
  f.file(enginePr.head.sha, catalog, catalogWithRefs(a, flashPatchesRef, newEngineRef));
  // Pre-migration PR touching catalog.js prose on legacy FLASH_891_REF must also be unrelated.
  const legacyBase = sha(7);
  const legacyCatalog = (summary: string) =>
    `export const FLASH_891_REF = "${flashPatchesRef}";\n` +
    `export const FLASH_891_RAW_BASE = \`https://raw.githubusercontent.com/rwjblue/891flash/\${FLASH_891_REF}/patches\`;\n` +
    `export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/${a}";\n` +
    `export const PATCH_CATALOG = [{ id: "modekeys", version: "1.1", summary: "${summary}", source: { type: "remote", url: \`\${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json\`, sha256: "${remoteSha}" } }];\n`;
  f.file(legacyBase, catalog, legacyCatalog("Old prose"));
  const legacyPr = f.addPull(76, sha(8), { base: ref("main", legacyBase), paths: [catalog] });
  f.file(legacyPr.head.sha, catalog, legacyCatalog("Updated prose"));
  const okStatus = discoverPublicationStatus(f.read);
  assert.deepEqual(okStatus.blockers, []);
  assert.deepEqual(okStatus.pending, []);
  assert.deepEqual(okStatus.unrelatedPullRequests, [76, 77]);

  // Manual edit to FLASH_891_PATCHES_REF in catalog.js must be caught (not treated as unrelated).
  const roguePr = f.addPull(78, sha(6), { paths: [catalog] });
  f.state(roguePr.head.sha, 2, a);
  f.file(roguePr.head.sha, pin, `bundle_revision = "${a}"\nrevision = "${a}"\nbundle_sha256 = "${"f".repeat(64)}"\nupstream_patches_sha256 = "${upstreamDigest}"\n`);
  f.file(roguePr.head.sha, catalog, catalogWithRefs(a, sha(23), oldEngineRef));
  const blocked = discoverPublicationStatus(f.read);
  assert.equal(blocked.pending.some(row => row.number === 78), true);
  assert.ok(blocked.blockers.some(b => b.pullRequest === 78 && /upstream_patches_sha256/.test(b.message)));
});
