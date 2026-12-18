import assert from "node:assert/strict";
import test from "node:test";
import { parseReceipt, verifyFrozenPublicationMerge } from "../tools/publication-verification.ts";
import { publicationWriterRef, withPublicationWriter } from "../tools/publication-writer.ts";
import { api, branch, commit, date, git, note, patch, publicationFixture, routineBump, write } from "./publication-fixture.ts";

type Fixture = ReturnType<typeof publicationFixture>;
const routine = { selection: "routine" } as const;
const cannotWrite = () => assert.fail("unexpected write or signing attempt");
const prepare = (f: Fixture) => withPublicationWriter("prepare", false, writer => f.run({ ...routine, writer }),
  { remote: f.target, log() {} });

test("routine preparation freezes only the consecutive prefix, with both note audiences, above a verified predecessor", t => {
  const f = publicationFixture(t);
  const predecessor = f.first();
  assert.equal(f.run().outcome, "prepared");
  assert.equal(parseReceipt(git(f.target, "show", "-s", "--format=%B", f.pulls[0].head.sha), predecessor).routine, undefined);
  f.time(date(9));
  note(f.source, 8, "routine-operator", "Routine operator update in the selected range.");
  routineBump(f.source, "1.2.0", "cc", date(8, "13:00:00"));
  note(f.source, 8, "routine-developer", "Routine developer update in the selected range.", "developer");
  const selected = commit(f.source, "Add developer note\n\nStudy-Integration: none", date(8, "14:00:00"));
  patch(f.source, "new-mod", "1.0.0", "ab");
  note(f.source, 8, "mixed-notes", "Wait with the rest of this mixed integration.");
  const blocker = routineBump(f.source, "1.3.0", "dd", date(8, "15:00:00"));
  note(f.source, 8, "waiting-notes", "Later fix must not pass a blocker.", "developer");
  const cutoffTip = routineBump(f.source, "1.4.0", "ee", date(8, "16:00:00"));
  const upstream = routineBump(f.source, "1.5.0", "ff", date(9, "04:00:00"));
  assert.throws(() => f.run(routine), /requires the publication writer claim/);
  const preview = f.run({ ...routine, dryRun: true, branchBackend: "github-app", sign: cannotWrite, push: cannotWrite, write: cannotWrite });
  assert.equal(preview.outcome, "dry-run");
  assert.equal(preview.branch, branch(selected));
  const output = f.logs.join("\n");
  assert.ok(output.includes(`Candidate prefix: 2 through ${selected}`));
  assert.ok(output.includes(`First blocker: ${blocker}`));
  assert.ok(output.includes(`Waiting suffix: 2 integration(s), ${blocker} through ${cutoffTip}`));
  assert.equal(f.writes.length, 1);
  assert.equal(prepare(f).outcome, "prepared");
  const pr = f.pulls[1];
  assert.equal(pr.base.ref, branch(predecessor));
  assert.equal(pr.head.ref, branch(selected));
  assert.ok(pr.body.includes(`Routine selection ends at ${selected}; assessed cutoff tip: ${cutoffTip}.`));
  assert.ok(pr.body.includes(`Waiting: 2 integration(s) starting at ${blocker}`));
  assert.match(pr.body, /1\.1\.0 \| 1\.2\.0/);
  assert.match(pr.body, /Routine operator update in the selected range/);
  assert.match(pr.body, /Routine developer update in the selected range/);
  assert.doesNotMatch(pr.body, /Wait with the rest|Later fix|First operator change|First developer change/);
  const head = pr.head.sha;
  const cut = parseReceipt(git(f.target, "show", "-s", "--format=%B", head), selected, pr.head.ref);
  assert.deepEqual(cut, { day: "2026-03-09", cutoff: "2026-03-09T04:00:00.000Z", upstream, selected,
    routine: { version: 1, predecessor, cutoffTip, selected } });
  assert.match(git(f.target, "show", `${head}:data/patches-web.toml`), new RegExp(`bundle_revision = "${selected}"\nrevision = "${selected}"`));
  assert.match(git(f.target, "show", `${head}:changelog/2026-03-09/firmware-distribution-3.toml`), new RegExp(`${predecessor}\\.\\.\\.${selected}`));
  assert.equal(git(f.target, "rev-parse", "main"), f.main);
  assert.equal(git(f.target, "for-each-ref", publicationWriterRef), "");
  pr.body = "Mutable PR copy is not evidence of a frozen selection.";
  const writes = f.writes.length;
  assert.equal(prepare(f).outcome, "no-op");
  assert.match(f.logs.join("\n"), /no eligible routine prefix; pins have not moved/);
  assert.equal(f.writes.length, writes);
});

test("routine preparation does not split a first mixed integration or move pins for a notes-only prefix", t => {
  const f = publicationFixture(t);
  note(f.source, 4, "notes-only", "An eligible notes-only change.");
  const notesOnly = commit(f.source, "Eligible notes without firmware change\n\nStudy-Integration: none", date(4));
  assert.equal(prepare(f).outcome, "no-op");
  assert.match(f.logs.join("\n"), /frozen firmware inputs are unchanged; pins have not moved/);
  git(f.source, "reset", "--hard", f.pin);
  patch(f.source, "new-mod", "1.0.0", "bb");
  const mixed = routineBump(f.source, "1.2.0", "cc", date(5));
  const suffix = routineBump(f.source, "1.3.0", "dd", date(6));
  f.logs.length = 0;
  assert.equal(prepare(f).outcome, "no-op");
  const output = f.logs.join("\n");
  assert.ok(output.includes(`First blocker: ${mixed}`));
  assert.ok(output.includes(`Waiting suffix: 2 integration(s), ${mixed} through ${suffix}`));
  assert.doesNotMatch(output, /Candidate validation|firmware inputs are unchanged/);
  assert.deepEqual(f.writes, []);
  assert.equal(git(f.target, "for-each-ref", "refs/heads/publication"), "");
  assert.doesNotMatch(git(f.target, "show", "main:data/patches-web.toml"), new RegExp(notesOnly));
});

test("routine preparation rechecks live patches main before signing or writing a branch", t => {
  const f = publicationFixture(t);
  const selected = routineBump(f.source, "1.1.0", "bb", date(6));
  f.onRead(path => {
    if (path === `${api}/pulls?state=open&per_page=100` && f.logs.some(line => line.startsWith("Preparing")) &&
        git(f.source, "rev-parse", "main") === selected) routineBump(f.source, "1.2.0", "cc", date(8));
  });
  assert.throws(() => withPublicationWriter("prepare", false, writer => f.run({ ...routine, writer, sign: cannotWrite }),
    { remote: f.target, log() {} }), /changed during preparation|changed while collecting status/);
  assert.deepEqual(f.writes, []);
  assert.equal(git(f.target, "for-each-ref", "refs/heads/publication"), "");
});

test("routine receipts reject replayed predecessors, forged cutoffs and a signed but shorter prefix", t => {
  const f = publicationFixture(t);
  const selected = routineBump(f.source, "1.1.0", "bb", date(5));
  const cutoffTip = commitWithBlocker(f, 6);
  assert.equal(prepare(f).outcome, "prepared");
  const pr = f.pulls[0];
  const original = pr.head.sha;
  const tree = git(f.target, "rev-parse", `${original}^{tree}`);
  const body = git(f.target, "show", "-s", "--format=%B", original);
  const verify = (head: string, upstream = cutoffTip, predecessor = f.pin) => {
    const candidate = git(f.target, "commit-tree", tree, "-p", f.main, "-p", head, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, head);
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, candidate);
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head, createdAt: pr.created_at,
      base: f.main, candidate, predecessor, selected, revision: 2, upstream, heads: [head] }, {
      studyRemote: f.target, patchesRemote: f.source, read: f.read, log: line => f.logs.push(line),
    }));
  };
  const sign = (text: string) => f.sign(f.target, tree, f.main, `${text}\n`, process.env);
  assert.deepEqual(verify(original), { tree, reviewedHeads: [original] });
  assert.throws(() => verify(original, cutoffTip, selected), /Frozen cutoff and upstream pin cannot be verified/);
  assert.throws(() => verify(sign(body.replace(`"predecessor":"${f.pin}"`, `"predecessor":"${cutoffTip}"`))), /cannot be verified/);
  assert.throws(() => verify(sign(body.replaceAll(cutoffTip, selected))), /cannot be verified/);
  assert.throws(() => verify(sign(body.replace(/\nPublication routine: .+$/, ""))), /cannot be verified/);
  assert.throws(() => verify(sign(body.replace('"version":1', '"version":2'))), /Invalid signed routine receipt/);
  assert.throws(() => verify(sign(body.replace(`"selected":"${selected}"`, `"selected":"${cutoffTip}"`))), /Invalid signed routine receipt/);

  // A signed shorter candidate with the correct cutoff and observed main is still invalid.
  git(f.source, "reset", "--hard", selected);
  routineBump(f.source, "1.2.0", "cc", date(6));
  const longerTip = commitWithBlocker(f, 7);
  const short = sign(body.replaceAll(cutoffTip, longerTip));
  assert.throws(() => verify(short, longerTip), /cannot be verified/);
  pr.head.sha = short;
  assert.throws(() => f.run({ dryRun: true }), /invalid frozen pin or receipt/);
});

test("routine merge independently verifies App provenance, the routine receipt and the exact test-merge delta", t => {
  const f = publicationFixture(t);
  const selected = routineBump(f.source, "1.1.0", "bb", date(5));
  assert.equal(prepare(f).outcome, "prepared");
  const pr = f.pulls[0];
  const original = pr.head.sha;
  const tree = git(f.target, "rev-parse", `${original}^{tree}`);
  const body = git(f.target, "show", "-s", "--format=%B", original);
  const app = { name: "ft-891-automation[bot]", email: "370475290+ft-891-automation[bot]@users.noreply.github.com" };
  const verify = ({ head = original, author = app, candidateTree = tree, base = f.main } = {}) => {
    const candidate = git(f.target, "commit-tree", candidateTree, "-p", base, "-p", head, "-m", "GitHub test merge");
    git(f.target, "update-ref", `refs/heads/${pr.head.ref}`, head);
    git(f.target, "update-ref", `refs/pull/${pr.number}/merge`, candidate);
    const read: typeof f.read = (endpoint, paginate) => {
      const response = f.read(endpoint, paginate);
      if (endpoint !== `${api}/git/commits/${head}`) return response;
      const signed = response as { verification: { verified: boolean; reason: string } };
      return { ...signed, author, committer: { name: "GitHub", email: "noreply@github.com" },
        verification: { ...signed.verification, signature: "fixture-signature", payload: "fixture-payload" } };
    };
    return f.compilerEnvironment(() => verifyFrozenPublicationMerge({ number: pr.number, head, createdAt: pr.created_at,
      base, candidate, predecessor: f.pin, selected, revision: 2, upstream: selected, heads: [head], policy: "routine" }, {
      studyRemote: f.target, patchesRemote: f.source, read, log: line => f.logs.push(line),
    }));
  };
  assert.deepEqual(verify(), { tree, reviewedHeads: [original], routineScope: {
    runDsp: true, runNative: true, dspTrigger: "data/firmware-distributions/2.json", nativeTrigger: "data/firmware-distributions/2.json",
  } });
  assert.throws(() => verify({ author: { ...app, email: "fixture@example.invalid" } }), /original, GitHub-verified publication App commit/);
  const sign = (text: string) => f.sign(f.target, tree, f.main, `${text}\n`, process.env);
  assert.throws(() => verify({ head: sign(body.replace(/\nPublication routine: .+$/, "")) }), /with a routine receipt/);
  assert.throws(() => verify({ head: sign(body.replace(`"predecessor":"${f.pin}"`, `"predecessor":"${selected}"`)) }), /upstream pin cannot be verified|Invalid signed routine receipt/);
  assert.throws(() => verify({ candidateTree: git(f.target, "rev-parse", `${f.main}^{tree}`) }), /candidate changes the frozen layer's diff/);
  git(f.target, "rm", "data/mods/atas-tune.toml");
  const base = commit(f.target, "Remove enrollment guide from current main", date(9));
  assert.throws(() => verify({ base }), /eligibility no longer holds on live study main/);
});

function commitWithBlocker(f: Fixture, day: number) {
  write(f.source, "README.md", "Not patch-local.\n");
  return commit(f.source, "Integration needs manual work", date(day));
}
