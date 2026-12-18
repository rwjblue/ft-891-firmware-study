import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { recoverDistributionRecipe } from "../site/web/distribution_recipe.js";
import { buildChangelogIndex, catalogUpstreamPatchesSha256 } from "../tools/build-changelog-index.ts";
import {
  checkDistributionPublication, checkV2DistributionCapacity, generateDistribution, identifyDistributionPatch,
  readDistribution, renderFirmwareDistributionModule, serializeDistribution, verifyUpstreamFlashPinForRepo,
} from "../tools/firmware-distribution.ts";

type Inputs = Parameters<typeof generateDistribution>[1];
type Source = Inputs["catalog"][number]["source"];
const snapshot1 = new URL("../data/firmware-distributions/1.json", import.meta.url);

function fixture({ formatOnly = false, byte = "ab", target = "main", providers = ["provider", "other-provider"] } = {}) {
  const files = new Map<string, Buffer>();
  function patch(id: string, requires: string[] = [], board = "main") {
    const fields = { id, version: "1.0", requires };
    const raw = formatOnly
      ? JSON.stringify({ targets: { [board.toUpperCase()]: {
        regions: [{ data: ` ${id === "a" ? byte.toUpperCase() : "AB"} `, offset: 16, note: "label" }],
        base_size: 32,
      } }, ...fields, version: "1.1", aliases: [`old-${id}`], note: "Documentation", testing: { status: "cpu" } }, null, 2)
      : JSON.stringify({ ...fields, targets: { [board]: { base_size: 32, regions: [{ offset: "0x10", hex: id === "a" ? byte : "ab" }] } } });
    const version = formatOnly ? "1.1" : "1.0";
    const url = `./patches/${id}.patch.json`;
    files.set(url, Buffer.from(raw));
    return { id, version, source: { type: "local" as const, url, sha256: createHash("sha256").update(raw).digest("hex") } };
  }
  const catalog: Inputs["catalog"][number][] = [
    { ...patch("key-bus"), bitIndex: 0, internal: true, requires: [], conflicts: [] },
    { ...patch("a", ["key-bus", ...providers], target), bitIndex: 5, requires: ["key-bus"], conflicts: [] },
    { ...patch("b", [], "panel"), bitIndex: 1, requires: [], conflicts: [] },
  ];
  const inputs = {
    catalog,
    presets: [{ id: "recommended", patchIds: ["key-bus", "a"] }],
    providers: [patch("provider"), patch("other-provider")],
    automaticMain: [patch("build-version"), patch("panel-relay")],
    stock: {
      main: { size: 32, sha256: createHash("sha256").update("main").digest("hex"), version: "01" },
      panel: { size: 32, sha256: createHash("sha256").update("panel").digest("hex"), version: "01" },
      dsp: { size: 32, sha256: createHash("sha256").update("dsp").digest("hex"), version: "01" },
    },
    buildVersionSlots: { menu: { offset: 20, maxLen: 10, padByte: 32 } },
  } satisfies Inputs;
  const load = async ({ url }: Source) => {
    const file = files.get(url);
    assert.ok(file, url);
    return file;
  };
  return { inputs, load };
}

function generate(revision: number, { inputs, load } = fixture()) {
  return generateDistribution(revision, inputs, undefined, load);
}

test("firmware distribution generation is reproducible, not a hash of raw formatting or metadata", async () => {
  const first = await generate(1);
  assert.deepEqual(first.firmware.choices, ["a", "b"]); // order is independent of v1 bits
  assert.equal(serializeDistribution(await generate(1), 2), serializeDistribution(first, 2));
  const edited = fixture({ formatOnly: true });
  // Catalog presentation and simulator support aren't firmware inputs either.
  edited.inputs.catalog[1] = Object.assign(edited.inputs.catalog[1], { summary: "New docs", simulatable: false, aliases: ["old-a"] });
  const reformatted = await generate(1, edited);
  assert.notEqual(reformatted.provenance.a.sha256, first.provenance.a.sha256);
  assert.notEqual(reformatted.snapshotSha256, first.snapshotSha256);
  assert.equal(reformatted.firmwareSha256, first.firmwareSha256);
  const nextNumber = await generate(2);
  assert.equal(nextNumber.firmwareSha256, first.firmwareSha256);
  assert.notEqual(nextNumber.snapshotSha256, first.snapshotSha256);
  await assert.rejects(generate(0), /positive distribution revision/);
});

test("firmware identity changes with writes, targets, membership, order, presets and generation rules", async () => {
  const first = await generate(1);
  for (const [label, changed] of [
    ["patch write", fixture({ byte: "cd" })],
    ["patch target", fixture({ target: "panel" })],
    ["membership", mutate(i => { i.catalog.pop(); })],
    ["choice order", mutate(i => { i.catalog.reverse(); })],
    ["preset", mutate(i => { i.presets[0].patchIds.push("b"); })],
    ["catalog conflict", mutate(i => { i.catalog[1].conflicts.push("b"); })],
    ["internal dependency", mutate(i => {
      i.catalog[2].requires.push("key-bus");
    })],
    ["automatic component", mutate(i => { i.automaticMain.pop(); })],
    ["build code slot", mutate(i => { i.buildVersionSlots.menu.offset++; })],
  ] as const) {
    assert.notEqual((await generate(2, changed)).firmwareSha256, first.firmwareSha256, label);
  }
  function mutate(change: (inputs: ReturnType<typeof fixture>["inputs"]) => void) {
    const modified = fixture();
    change(modified.inputs);
    return modified;
  }
});

test("firmware distribution reuses only a matching raw pin for an offline remote identity", async () => {
  const { inputs, load } = fixture();
  const source: Source = inputs.catalog[1].source;
  source.type = "remote";
  const snapshot = await generateDistribution(1, inputs, undefined, load);
  const offline = async (pin: Source) => {
    assert.equal(pin.type, "local", "unchanged remote pin must not be downloaded");
    return load(pin);
  };
  assert.deepEqual(await generateDistribution(1, inputs, snapshot, offline), snapshot);
  source.sha256 = "0".repeat(64);
  await assert.rejects(generateDistribution(2, inputs, snapshot, load), /a: raw patch SHA-256 mismatch/);
});

test("frozen distribution 1 recovers historical recipes without today's catalog or patch files", async () => {
  const snapshot = readDistribution(snapshot1);
  const { firmware } = snapshot;
  assert.equal(serializeDistribution(snapshot, 2), readFileSync(snapshot1, "utf8"));
  assert.equal(snapshot.revision, 1);
  assert.equal(firmware.choices.length, 20);
  assert.ok(firmware.choices.includes("ifshift_preserve"), "superseded choices stay selectable");
  assert.ok(!firmware.choices.includes("swr-plot"), "retired choices are excluded");
  assert.ok(firmware.choices.indexOf("swr-sweep") > firmware.choices.indexOf("s-meter-hold"));
  assert.ok(!firmware.presets.recommended.includes("key-bus"));
  assert.ok(firmware.presets.recommended.includes("softkey-pages"));
  assert.ok(firmware.presets["recommended-modekeys"].includes("modekeys"));
  assert.deepEqual(recoverDistributionRecipe(firmware, firmware.presets.stock).patchIds, []);
  assert.deepEqual(recoverDistributionRecipe(firmware, ["modekeys"]).catalogIds, ["modekeys"]);
  assert.deepEqual(recoverDistributionRecipe(firmware, ["softkey-pages"]).catalogIds, ["key-bus", "softkey-pages"]);
  assert.throws(() => recoverDistributionRecipe(firmware, ["key-bus"]), /not an independent choice/i);
  assert.throws(() => recoverDistributionRecipe(firmware, ["modekeys", "softkey-pages"]), /conflicts/);
  const today = await generate(2);
  assert.throws(() => recoverDistributionRecipe(today.firmware, ["swr-sweep"]), /not an independent choice/i);
  assert.deepEqual(recoverDistributionRecipe(firmware, ["swr-sweep"]), {
    choiceIds: ["swr-sweep"],
    catalogIds: ["key-bus", "swr-sweep"],
    patchIds: ["lifecycle-bus", "function-pages", "scratch-bus", "swr-meter", "swr-replay", "tx-bus",
      "key-bus", "swr-sweep", "build-version", "panel-relay"],
    targets: ["main", "panel"],
  });
  assert.deepEqual(recoverDistributionRecipe(firmware, ["scope"]).targets, ["main", "dsp"]);
  assert.deepEqual(recoverDistributionRecipe(today.firmware, ["b"]).patchIds, ["b"], "no MAIN components on PANEL alone");
});

async function publicationFixture(t: TestContext) {
  const repository = mkdtempSync(join(tmpdir(), "firmware-publication-"));
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "user.name=Publication fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repository, encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--initial-branch=main");
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-m", message);
    return git("rev-parse", "HEAD");
  };
  const write = (name: string, contents: string) => {
    const path = join(repository, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const recordPath = (n: number) => `data/firmware-distributions/${n}.json`;
  const record = (snapshot: Awaited<ReturnType<typeof generate>>, n = snapshot.revision) => {
    write(recordPath(n), serializeDistribution(snapshot, 2));
  };
  const first = await generate(1);
  record(first);
  const base = commit("Publish distribution 1");
  const check = ({ inputs, load } = fixture(), target = base, prHead?: string) =>
    checkDistributionPublication({ repository, base: target, prHead }, inputs, load);
  return { recordPath, record, write, base, first, commit, git, check, repository };
}

test("publication check requires exactly one matching revision for a firmware batch", async t => {
  const { record, check, commit, first } = await publicationFixture(t);
  const changed = fixture({ byte: "cd", providers: ["other-provider", "provider"] });
  changed.inputs.automaticMain.reverse();
  const next = await generate(2, changed);
  assert.deepEqual(recoverDistributionRecipe(first.firmware, ["a"]).patchIds,
    ["provider", "other-provider", "key-bus", "a", "build-version", "panel-relay"]);
  assert.deepEqual(recoverDistributionRecipe(next.firmware, ["a"]).patchIds,
    ["other-provider", "provider", "key-bus", "a", "panel-relay", "build-version"]);

  await assert.rejects(check(changed), /record distribution 2 with --write/);
  record(next);
  const advanced = commit("Publish changed firmware inputs");
  assert.deepEqual(await check(changed), next);
  assert.deepEqual(await check(changed, advanced), next);
  const thirdInputs = fixture({ byte: "ef" });
  await assert.rejects(check(thirdInputs, advanced), /record distribution 3 with --write/);
  const third = await generate(3, thirdInputs);
  record(third);
  assert.deepEqual(await check(thirdInputs, advanced), third);
  await assert.rejects(check(thirdInputs), /Append at most one distribution/);
});

test("same-day firmware notes keep the first including revision and their v1 date", async t => {
  const { check, commit, first, record, repository, write } = await publicationFixture(t);
  const date = "2026-12-16";
  const sources = [["study", repository]] as const;
  const note = (slug: string, summary: string, revision?: number) => write(`changelog/${date}/${slug}.toml`,
    `audience = "operator"\nsection = "Changed"\nsummary = "${summary}"\nmods = ["*"]\n` +
      (revision === undefined ? "" : `distributionRevision = ${revision}\n`));
  note("first", "First publication.", 1);
  assert.deepEqual(buildChangelogIndex(sources).entries.map(e => e.distributionRevision), [1]);
  const firstModule = renderFirmwareDistributionModule(repository);
  assert.match(firstModule, new RegExp(`"revision":1,"snapshotSha256":"${first.snapshotSha256}"`));
  const prior = commit("Note the first publication");

  const changed = fixture({ byte: "cd" });
  const second = await generate(2, changed);
  record(second);
  note("second", "Second publication.", 2);
  note("legacy", "Date-only note.");
  assert.deepEqual(await check(changed, prior), second);
  const index = buildChangelogIndex(sources);
  assert.equal(index.schemaVersion, 1);
  assert.equal(index.latestDate, date);
  assert.deepEqual(index.entries.map(({ date, distributionRevision, summary }) => [date, distributionRevision, summary]), [
    [date, 1, "First publication."], [date, undefined, "Date-only note."], [date, 2, "Second publication."],
  ]);
  assert.ok(!Object.hasOwn(index.entries[1], "distributionRevision"));
  assert.match(renderFirmwareDistributionModule(repository),
    new RegExp(`"revision":2,"snapshotSha256":"${second.snapshotSha256}"`));
  note("unpublished", "Unpublished revision.", 3);
  assert.throws(() => buildChangelogIndex(sources), /unpublished\.toml: unknown firmware distribution revision 3/);
});

test("firmware-distribution --emit-module builds and refreshes the browser module from history alone", async t => {
  const { first, record, recordPath, repository, write } = await publicationFixture(t);
  const tool = "tools/firmware-distribution.ts";
  for (const path of [tool, "site/web/distribution_recipe.js", "site/web/build_code_v2.js"]) {
    write(path, readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
  }
  const out = join(repository, "site/web/firmware_distribution.js");
  const emit = () => spawnSync(process.execPath, [tool, "--emit-module"], { cwd: repository, encoding: "utf8" });
  const assertEmitted = (...snapshots: (typeof first)[]) => {
    const result = emit();
    assert.equal(result.status, 0, result.stderr);
    const script = `import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "./site/web/firmware_distribution.js";
      console.log(JSON.stringify({latest: FIRMWARE_DISTRIBUTION, history: [1, 2, 3].map(lookupFirmwareDistribution)}));`;
    const { latest, history } = JSON.parse(execFileSync(process.execPath,
      ["--input-type=module", "-e", script], { cwd: repository, encoding: "utf8" }));
    const { revision, snapshotSha256 } = snapshots.at(-1)!;
    assert.deepEqual(latest, { revision, snapshotSha256 });
    for (const { revision, snapshotSha256, firmware } of snapshots) {
      assert.equal(history[revision - 1].snapshotSha256, snapshotSha256);
      assert.deepEqual(recoverDistributionRecipe(history[revision - 1].firmware, ["a"]), recoverDistributionRecipe(firmware, ["a"]));
      assert.deepEqual(history[revision - 1].firmware.choices, firmware.choices);
      assert.equal(history[revision - 1].firmware.rules.embeddedBuildCode, firmware.rules.embeddedBuildCode);
    }
    assert.equal(history[revision], null);
  };
  assert.ok(!existsSync(out));
  assertEmitted(first);

  const second = await generate(2, fixture({ byte: "cd" }));
  record(second);
  assertEmitted(first, second);

  rmSync(out);
  write(recordPath(2), serializeDistribution({ ...second, snapshotSha256: "" }));
  const failed = emit();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /invalid distribution snapshot/);
  assert.ok(!existsSync(out));
});

test("distribution metadata and tagged notes reject missing or invalid snapshot history", async t => {
  const { first, recordPath, repository, write } = await publicationFixture(t);
  const sources = [["study", repository]] as const;
  write("changelog/2026-12-16/firmware.toml",
    'audience = "operator"\nsection = "Changed"\nsummary = "Firmware update."\nmods = ["*"]\ndistributionRevision = 1\n');
  const rejects = (diagnostic: RegExp) => {
    assert.throws(() => renderFirmwareDistributionModule(repository), diagnostic);
    assert.throws(() => buildChangelogIndex(sources), diagnostic);
  };
  rmSync(join(repository, recordPath(1)));
  rejects(/missing published firmware distribution history/);
  write(recordPath(1), serializeDistribution({ ...first, snapshotSha256: "" }));
  rejects(/invalid distribution snapshot/);
  write(recordPath(1), serializeDistribution({ ...first, revision: 0 }));
  rejects(/invalid distribution snapshot/);
  rmSync(join(repository, recordPath(1)));
  write(recordPath(2), "{}");
  rejects(/Expected distribution 1, found 2/);
});

test("publication check independently detects provider requirement and automatic component order", async t => {
  const { check, record } = await publicationFixture(t);
  const providerOrder = fixture({ providers: ["other-provider", "provider"] });
  const automaticOrder = fixture();
  automaticOrder.inputs.automaticMain.reverse();
  for (const changed of [providerOrder, automaticOrder]) {
    await assert.rejects(check(changed), /record distribution 2 with --write/);
  }
  record(await generate(2, providerOrder));
  assert.equal((await check(providerOrder)).revision, 2);
  await assert.rejects(check(automaticOrder), /does not match the current firmware inputs/);
});

test("publication check spends no revision on docs, Astro, simulator changes or patch reformatting", async t => {
  const { check, write, record, first, commit } = await publicationFixture(t);
  write("docs/operator-guide.md", "A new sentence.\n");
  write("package-lock.json", '{"packages":{"node_modules/astro":{"version":"2.0.0"}}}\n');
  write("site/web/app.js", "// simulator-only change\n");
  commit("Update docs, Astro and simulator");
  assert.deepEqual(await check(), first);
  const reformatted = fixture({ formatOnly: true });
  assert.deepEqual(await check(reformatted), first);
  record(await generate(2, reformatted));
  await assert.rejects(check(reformatted), /Unnecessary distribution 2/);
});

test("publication check rejects edits, deletion, gaps, duplicate numbers and stale records", async t => {
  const changed = fixture({ byte: "cd" });
  const record2 = await generate(2, changed);
  const cases = [
    ["reformat published history", (r: RepoFixture) => r.write(r.recordPath(1), serializeDistribution(r.first)), /immutable/],
    ["replace published history", (r: RepoFixture) => r.record(record2, 1), /immutable/],
    ["delete published history", (r: RepoFixture) => rmSync(join(r.repository, r.recordPath(1))), /immutable/],
    ["skip a revision", (r: RepoFixture) => r.record(record2, 3), /Expected distribution 2, found 3/],
    ["use a noncanonical filename", (r: RepoFixture) => r.write(r.recordPath(1).replace("1.json", "01.json"), "{}"), /Invalid distribution filename/],
    ["repeat the previous revision in a new file", (r: RepoFixture) => r.record(r.first, 2), /revision does not match filename/],
    ["use a stale snapshot", async (r: RepoFixture) => r.record(await generate(2, fixture({ byte: "ef" }))), /does not match the current firmware inputs/],
    ["use stale provenance", async (r: RepoFixture) => r.record(await generate(2, fixture({ byte: "cd", formatOnly: true }))), /does not match the current firmware inputs and provenance/],
  ] as const;
  for (const [name, change, diagnostic] of cases) await t.test(name, async subtest => {
    const repo = await publicationFixture(subtest);
    await change(repo);
    repo.commit(name);
    await assert.rejects(repo.check(changed), diagnostic);
  });
});

type RepoFixture = Awaited<ReturnType<typeof publicationFixture>>;

test("publication check rejects concurrent reuse even when the test merge keeps identical snapshot bytes", async t => {
  const { base, check, commit, git, record, write } = await publicationFixture(t);
  const changed = fixture({ byte: "cd" });
  const next = await generate(2, changed);
  record(next);
  const advanced = commit("Publish distribution 2 on main");
  git("checkout", "--detach", base);
  record(next);
  const concurrent = commit("Also propose distribution 2");
  git("checkout", "main");
  git("merge", "--no-commit", "--no-ff", concurrent);
  assert.deepEqual(await check(changed, advanced), next, "the combined tree alone hides the reuse");
  await assert.rejects(check(changed, advanced, concurrent), /revision already published/);
  git("merge", "--abort");

  git("checkout", "--detach", base);
  write("docs/operator-guide.md", "A new sentence.\n");
  const docs = commit("Propose docs from the old base");
  git("checkout", "main");
  git("merge", "--no-commit", "--no-ff", docs);
  assert.deepEqual(await check(changed, advanced, docs), next);
});

test("v2 warns at 75% and rejects wire overflow without limiting registry records", async t => {
  assert.equal(checkV2DistributionCapacity(1535), undefined);
  assert.match(checkV2DistributionCapacity(1536) ?? "", /75%.*2048/);
  assert.match(checkV2DistributionCapacity(2048) ?? "", /75%.*2048/);
  assert.throws(() => checkV2DistributionCapacity(2049), /exceeds the v2 wire capacity/);
  const { record, recordPath, repository } = await publicationFixture(t);
  const larger = await generate(2049);
  record(larger);
  assert.deepEqual(readDistribution(join(repository, recordPath(2049))), larger);
});

test("identifyDistributionPatch rejects doc.version mismatch against catalog version", () => {
  const raw = Buffer.from(JSON.stringify({
    version: "1.1",
    targets: { main: { base_size: 32, regions: [{ offset: "0x10", hex: "ab" }] } },
  }));
  const sha = createHash("sha256").update(raw).digest("hex");
  assert.throws(
    () => identifyDistributionPatch({ id: "modekeys", version: "1.0", source: { type: "remote", url: "https://example.invalid/ft891_modekeys.patch.json", sha256: sha } }, raw),
    /modekeys: patch version mismatch/,
  );
  const ok = identifyDistributionPatch({ id: "modekeys", version: "1.1", source: { type: "remote", url: "https://example.invalid/ft891_modekeys.patch.json", sha256: sha } }, raw);
  assert.equal(ok.provenance.version, "1.1");
});

test("verifyUpstreamFlashPinForRepo checks cross-repo data/891flash.toml agreement offline via injected fetcher", async t => {
  const { repository, write } = await publicationFixture(t);
  const bundleRev = "b".repeat(40);
  const flashRev = "c".repeat(40);
  const modekeysSha = "d".repeat(64);
  write("site/web/catalog.js", `
export const FLASH_891_PATCHES_REF = "${flashRev}";
export const FLASH_891_RAW_BASE = \`https://raw.githubusercontent.com/rwjblue/891flash/\${FLASH_891_PATCHES_REF}/patches\`;
export const PATCH_CATALOG = Object.freeze([
  {
    id: "modekeys",
    bitIndex: 4,
    version: "1.1",
    source: {
      type: "remote",
      url: \`\${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json\`,
      sha256: "${modekeysSha}",
    },
  },
]);
`);
  const upstreamDigest = catalogUpstreamPatchesSha256(join(repository, "site/web/catalog.js"))!;
  write("data/patches-web.toml",
    `bundle_revision = "${bundleRev}"\nrevision = "${bundleRev}"\nbundle_sha256 = "${"e".repeat(64)}"\nupstream_patches_sha256 = "${upstreamDigest}"\n`);

  const matchingToml = `
repo = "rwjblue/891flash"
revision = "${flashRev}"
recommended = ["modekeys"]
[patches.modekeys]
file = "ft891_modekeys.patch.json"
version = "1.1"
sha256 = "${modekeysSha}"
`;
  const fetched: string[] = [];
  await verifyUpstreamFlashPinForRepo(repository, {
    fetchPin: async rev => {
      fetched.push(rev);
      return matchingToml;
    },
  });
  assert.deepEqual(fetched, [bundleRev]);

  // Mismatched sha256 or version in upstream data/891flash.toml must fail closed.
  await assert.rejects(
    verifyUpstreamFlashPinForRepo(repository, {
      fetchPin: async () => matchingToml.replace('version = "1.1"', 'version = "1.0"'),
    }),
    /version \(1\.1\) differs/,
  );
  // Legacy [recommended_sha256] schema is rejected for non-frozen revisions.
  await assert.rejects(
    verifyUpstreamFlashPinForRepo(repository, {
      fetchPin: async () => `revision = "${flashRev}"\n[recommended_sha256]\nft891_modekeys = "${modekeysSha}"\n`,
    }),
    /legacy \[recommended_sha256\] schema is not supported/,
  );
});
