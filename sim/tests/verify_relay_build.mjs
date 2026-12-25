// Private, offline Web Flasher A/B. No image outputs, downloads or device I/O.
// A local pinned 891flash patches/ directory adds the nine-mod comparison.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { decodeBuildCode, encodeFirmwareBuildCode, parseVsReply, spliceBuildVersionSlots } from "../../site/web/build_id.js";
import { GRID_PROVIDERS, PATCH_BY_ID, sharedProvidersFor } from "../../site/web/catalog.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "../../site/web/firmware_distribution.js";
import { computeFlashingPlan } from "../../site/web/flash_ui.js";
import { applyPatchJsonStack, prepareFlashingImages, sha256Hex } from "../../site/web/patcher.js";
import { extractYaesuFirmwareZip } from "../../site/web/sfl_zip.js";
import { bootAndVerifySlot, catQuery } from "./verify_stock_wasm.mjs";

const date = "2026-12-12";
const web = new URL("../../site/web/", import.meta.url);
const asset = name => fs.readFileSync(new URL(name, web));

async function compare(stock, ids, community, custom = false) {
  const distributionSnapshot = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
  // A local upload of the same MAIN-only patch has no catalog selection.
  const info = encodeFirmwareBuildCode({ date, modIds: custom ? [] : ids, custom, distributionSnapshot });
  const { modIds } = info;
  const docs = [];
  for (const id of custom ? ids : modIds) {
    const { source } = PATCH_BY_ID[id];
    const bytes = source.type === "local" ? asset(source.url) : fs.readFileSync(path.join(community, path.basename(source.url)));
    assert.equal(await sha256Hex(bytes), source.sha256, id);
    docs.push({ id, ...JSON.parse(bytes) });
  }
  const templateBytes = asset("patches/build-version.patch.json");
  const relayBytes = asset("patches/panel-relay.patch.json");
  const buildVersion = { ...info, templateBytes };
  const readProviderBytes = provider => provider.source.type === "local"
    ? asset(provider.source.url)
    : fs.readFileSync(path.join(community, path.basename(provider.source.url)));
  // The browser fetches internal providers by pinned URL. Keep this offline
  // comparison local and reject any unexpected request.
  const originalFetch = globalThis.fetch;
  let prepared;
  try {
    globalThis.fetch = async url => {
      const provider = GRID_PROVIDERS.find(({ source }) =>
        url === (source.type === "local" ? `${source.url}?sha256=${source.sha256}` : source.url)
      );
      assert.ok(provider, `Unexpected request: ${url}`);
      return new Response(readProviderBytes(provider));
    };
    prepared = await prepareFlashingImages(stock, docs, { buildVersion, distributionSnapshot, relayBytes });
  } finally {
    globalThis.fetch = originalFetch;
  }
  const { main, panel, dsp } = prepared.boards;
  const plan = computeFlashingPlan({ selectedIds: modIds, prepared });
  assert.deepEqual(plan.requiredBoards, panel.modified ? ["main", "panel"] : ["main"]);
  assert.equal(main.appliedPatches.filter(id => id === "panel-relay").length, 1);
  assert.equal(main.appliedPatches.filter(id => id === "build-version").length, 1);
  assert.equal(await sha256Hex(main.bytes), main.sha256);
  assert.equal(await sha256Hex(main.bytes.slice(0x26330, 0x26334)),
    "ba9be272abb9ce8208653909467a39b0ce3b8c21159eeb3bb74a4226093d7af1");
  assert.equal(await sha256Hex(main.bytes.slice(0x48000, 0x48102)),
    "13f34efba6dc084b6b441ca01e0666b63662700f66990f7f5ea3716f92c86af6");

  // Use the low-level applier to omit only the relay; there is no production
  // switch for this. Both sides embed the same current identity byte for byte.
  const providers = await sharedProvidersFor(docs, id => {
    const provider = GRID_PROVIDERS.find(p => p.id === id);
    assert.ok(provider, `Unknown shared provider: ${id}`);
    return JSON.parse(readProviderBytes(provider));
  });
  const before = await applyPatchJsonStack(stock.stockMain, stock.stockPanel,
    [...providers, ...docs, JSON.parse(templateBytes)]);
  spliceBuildVersionSlots(before.mainBytes, buildVersion);
  const expected = before.mainBytes.slice();
  for (const [start, end] of [[0x26330, 0x26334], [0x48000, 0x48102]]) {
    assert.ok(Buffer.from(expected.subarray(start, end)).equals(stock.stockMain.subarray(start, end)), "occupied relay region");
    expected.set(main.bytes.subarray(start, end), start);
  }
  assert.ok(Buffer.from(main.bytes).equals(expected), "unexpected MAIN delta");
  assert.ok(Buffer.from(panel.bytes).equals(before.panelBytes), "PANEL changed");
  assert.ok(Buffer.from(dsp.bytes).equals(stock.stockDsp), "DSP changed");
  const vs = parseVsReply(main.embeddedBuildVersion.vsReply, { lookupDistribution: lookupFirmwareDistribution });
  assert.equal(vs.decoded.version, 2);
  assert.equal(vs.decoded.revision, distributionSnapshot.revision);
  assert.equal(vs.code, info.code);
  assert.equal(vs.date, date);
  assert.equal(vs.custom, custom);
  assert.deepEqual(vs.modIds, modIds);
  console.log(`${date} ${info.code} MAIN ${await sha256Hex(before.mainBytes)} -> ${main.sha256} PANEL ${panel.sha256} DSP ${dsp.sha256}`);
  // Exercise the matched pair and the intermediate MAIN-first configuration.
  for (const [label, image, display] of [
    ["before", before.mainBytes, stock.stockPanel], ["after", main.bytes, stock.stockPanel],
    ...(panel.modified ? [["paired", main.bytes, panel.bytes]] : []),
  ]) {
    const { instance: { exports: w } } = await WebAssembly.instantiate(asset("ft891sim.wasm"));
    bootAndVerifySlot(w, new Uint8Array(w.memory.buffer), 0, `${info.code} ${label}`, image, display);
    assert.equal(catQuery(w, 0, "VS;", 1000), main.embeddedBuildVersion.vsReply);
  }
  return [before.mainBytes, main.bytes];
}

export async function verifyRelayBuild(zip, community) {
  const raw = new Uint8Array(fs.readFileSync(zip));
  assert.equal(await sha256Hex(raw), "24086acc014696e8641467b49657729b04eba60d59e05c4b37e23984a9bdaebc");
  const { mainBytes, panelBytes, dspBytes } = await extractYaesuFirmwareZip(raw);
  const stock = { stockMain: mainBytes, stockPanel: panelBytes, stockDsp: dspBytes };
  const restore = await prepareFlashingImages(stock);
  for (const b of Object.values(restore.boards)) assert.equal(b.sha256, b.baseSha256);
  const pairs = { single: await compare(stock, ["data-wide-default"]) };
  if (community) {
    pairs.pota = await compare(stock, decodeBuildCode("0CC-000QW3").modIds, community);
    pairs.custom = await compare(stock, ["data-wide-default"], community, true);
  }
  return pairs;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyRelayBuild(process.argv[2], process.argv[3]);
}
