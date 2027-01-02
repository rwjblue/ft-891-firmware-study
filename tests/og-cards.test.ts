import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { PATCH_BY_ID, PATCH_CATALOG } from "../site/web/catalog.js";
import {
  OG_FONT_FILES,
  OG_HEIGHT,
  OG_WIDTH,
  buildChangelogEntryCardSvg,
  buildChangelogOverviewCardSvg,
  buildFeaturesOverviewCardSvg,
  buildManualOverviewCardSvg,
  buildModCardSvg,
  clampLine,
  generateOgCards,
  loadLcdRenderer,
  readPngDimensions,
  renderEmbeddedLcdSvg,
  renderSvgToPng,
  wrapText,
} from "../tools/og-cards.ts";
import { buildPublicChangelogDataset } from "../tools/public-changelog.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");

test("vendored SIL OFL fonts and license exist locally", () => {
  for (const file of OG_FONT_FILES) {
    assert.ok(statSync(file).isFile(), `missing font: ${file}`);
  }
  const license = readFileSync(join(repo, "tools/og-fonts/OFL.txt"), "utf8");
  assert.match(license, /Space Grotesk/);
  assert.match(license, /JetBrains Mono/);
  assert.match(license, /SIL OPEN FONT LICENSE Version 1\.1/);
});

test("text wrapping and clamping stay deterministic without mid-word truncation", () => {
  const short = wrapText("Live DC voltage", 400, 20, 2);
  assert.deepEqual(short, { lines: ["Live DC voltage"], truncated: false });

  const clamped = clampLine("RX Audio Equalizer (16-Band Graphic + 3-Band Parametric, DSP 02-05)", 260, 28, false, true);
  assert.ok(clamped.endsWith("…"));
  assert.ok(!clamped.endsWith("DS…"));

  const multi = wrapText(
    "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen",
    220,
    20,
    2,
  );
  assert.equal(multi.lines.length, 2);
  assert.equal(multi.truncated, true);
  assert.ok(multi.lines[1]!.endsWith("…"));
});

test("renderEmbeddedLcdSvg handles standard LCD scenes and inlines SWR sweep SVG", async () => {
  await loadLcdRenderer();
  const normal = renderEmbeddedLcdSvg(
    { topLeft: "USB VFO-A", topRight: "13.8V", topRightAccent: "cyan", freq: "14.230.00" },
    "Voltmeter",
    true,
    { x: 10, y: 20, width: 426, height: 149 },
    "test-normal",
  );
  assert.match(normal, /^<svg /);
  assert.ok(normal.includes("13.8V"));
  assert.ok(normal.includes('width="426"'));

  const sweep = renderEmbeddedLcdSvg(
    { swrSweep: true },
    "SWR Sweep",
    true,
    { x: 10, y: 20, width: 426, height: 149 },
    "test-swr",
  );
  assert.ok(sweep.includes('id="trace-test-swr"'));
  assert.ok(sweep.includes('href="#trace-test-swr"'));
  assert.ok(sweep.includes('font-family="JetBrains Mono"'));
  assert.ok(!sweep.includes('font-family="monospace"'));
});

test("per-mod, per-changelog, and top-level SVG cards include live metadata and render deterministic 1200x630 PNGs", async () => {
  await loadLcdRenderer();
  const dnr = PATCH_BY_ID["spectral-dnr" as keyof typeof PATCH_BY_ID] as Parameters<typeof buildModCardSvg>[0];
  const dnrSvg = buildModCardSvg(dnr);
  assert.ok(dnrSvg.includes("ft891.n1rwj.com/features/spectral-dnr"));
  assert.ok(dnrSvg.includes("Radio tested"));
  assert.ok(dnrSvg.includes("Interactive Audio Demo"));
  assert.ok(dnrSvg.includes("DSP 02-05 Only"));
  assert.ok(dnrSvg.includes("Robert Jackson"));

  const volt = PATCH_BY_ID["voltmeter" as keyof typeof PATCH_BY_ID] as Parameters<typeof buildModCardSvg>[0];
  const voltSvg = buildModCardSvg(volt);
  assert.ok(voltSvg.includes("Franco Venturi"));
  assert.ok(voltSvg.includes("Hosted by N1RWJ"));
  assert.ok(voltSvg.includes("Included in Recommended"));

  const bandUpDown = PATCH_BY_ID["bandupdown" as keyof typeof PATCH_BY_ID] as Parameters<typeof buildModCardSvg>[0];
  assert.ok(buildModCardSvg(bandUpDown).includes("Superseded"));

  const pngA = renderSvgToPng(dnrSvg);
  const pngB = renderSvgToPng(dnrSvg);
  assert.deepEqual(readPngDimensions(pngA), { width: OG_WIDTH, height: OG_HEIGHT });
  assert.ok(pngA.equals(pngB), "rendering must be bit-for-bit deterministic");

  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", repo]]);
  const dist30 = dataset.entries.find(e => e.id === "dist-30")!;
  const distSvg = buildChangelogEntryCardSvg(dist30);
  assert.ok(distSvg.includes("ft891.n1rwj.com/changelog/dist-30"));
  assert.ok(distSvg.includes("WHAT&#39;S IN THIS RELEASE"));
  assert.deepEqual(readPngDimensions(renderSvgToPng(distSvg)), { width: OG_WIDTH, height: OG_HEIGHT });

  const featuresSvg = buildFeaturesOverviewCardSvg({
    visibleModCount: 44,
    recommendedCount: 30,
    latestDistribution: 30,
  });
  assert.ok(featuresSvg.includes("ft891.n1rwj.com/features.html"));
  assert.ok(featuresSvg.includes("30 in Recommended"));

  const changelogSvg = buildChangelogOverviewCardSvg(dataset);
  assert.ok(changelogSvg.includes("ft891.n1rwj.com/changelog.html"));

  const manualSvg = buildManualOverviewCardSvg({
    menuRange: "19-01–19-30",
    menuCount: 30,
    visibleModCount: 44,
    latestDistribution: 30,
  });
  assert.ok(manualSvg.includes("ft891.n1rwj.com/manual.html"));
  assert.ok(manualSvg.includes("19-01–19-30"));
});

test("generateOgCards emits all dynamic PNGs, manifest, mods.json, and reuses local cache", async t => {
  const root = temporaryRoot(t);
  const stageDir = join(root, "stage");
  const cacheDir = join(root, "cache");
  const dataset = buildPublicChangelogDataset([["ft-891-firmware-study", repo]]);
  const trimmedDataset = { ...dataset, entries: dataset.entries.slice(0, 3) };

  const first = await generateOgCards({ publicChangelog: trimmedDataset, stageDir, cacheDir });
  const expectedCount = 3 + PATCH_CATALOG.length + trimmedDataset.entries.length;
  assert.equal(Object.keys(first.manifest).length, expectedCount);
  assert.equal(first.mods.length, PATCH_CATALOG.length);
  assert.ok(existsSync(join(stageDir, "og-manifest.json")));
  assert.ok(existsSync(join(stageDir, "mods.json")));
  assert.match(first.manifest["og/features.png"]!.urlPath, /^\/og\/features\.png\?v=[0-9a-f]{8}$/);
  assert.match(first.manifest["og/mods/spectral-dnr.png"]!.urlPath, /^\/og\/mods\/spectral-dnr\.png\?v=[0-9a-f]{8}$/);

  const stageDir2 = join(root, "stage2");
  const second = await generateOgCards({ publicChangelog: trimmedDataset, stageDir: stageDir2, cacheDir });
  assert.deepEqual(second.manifest, first.manifest);
  assert.ok(
    readFileSync(join(stageDir, "og/mods/spectral-dnr.png"))
      .equals(readFileSync(join(stageDir2, "og/mods/spectral-dnr.png"))),
  );
});
