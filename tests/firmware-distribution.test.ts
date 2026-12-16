import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  generateDistribution, readDistribution, recoverDistributionRecipe, serializeDistribution,
} from "../tools/firmware-distribution.ts";

type Inputs = Parameters<typeof generateDistribution>[1];
type Source = Inputs["catalog"][number]["source"];
const snapshot1 = new URL("../data/firmware-distributions/1.json", import.meta.url);

function fixture({ formatOnly = false, byte = "ab", target = "main" } = {}) {
  const files = new Map<string, Buffer>();
  function patch(id: string, requires: string[] = [], board = "main") {
    const fields = { id, version: "1.0", requires };
    const raw = formatOnly
      ? JSON.stringify({ targets: { [board.toUpperCase()]: {
        regions: [{ data: ` ${id === "a" ? byte.toUpperCase() : "AB"} `, offset: 16, note: "label" }],
        base_size: 32,
      } }, ...fields, version: "1.1", note: "Documentation", testing: { status: "cpu" } }, null, 2)
      : JSON.stringify({ ...fields, targets: { [board]: { base_size: 32, regions: [{ offset: "0x10", hex: id === "a" ? byte : "ab" }] } } });
    const url = `./patches/${id}.patch.json`;
    files.set(url, Buffer.from(raw));
    return { id, source: { type: "local" as const, url, sha256: createHash("sha256").update(raw).digest("hex") } };
  }
  const catalog: Inputs["catalog"][number][] = [
    { ...patch("key-bus"), bitIndex: 0, internal: true, requires: [], conflicts: [] },
    { ...patch("a", ["key-bus", "provider"], target), bitIndex: 5, requires: ["key-bus"], conflicts: [] },
    { ...patch("b", [], "panel"), bitIndex: 1, requires: [], conflicts: [] },
  ];
  const inputs = {
    catalog,
    presets: [{ id: "recommended", patchIds: ["key-bus", "a"] }],
    providers: [patch("provider")],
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
  edited.inputs.catalog[1] = Object.assign(edited.inputs.catalog[1], { summary: "New docs", simulatable: false });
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
