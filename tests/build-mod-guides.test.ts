import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { loadModGuides, renderModGuidesModule } from "../tools/build-mod-guides.ts";
import { loadCatalogModIds } from "../tools/changelog.ts";
import { temporaryRoot } from "./website-fixtures.ts";

const repo = resolve(import.meta.dirname, "..");
const modsDir = join(repo, "data/mods");
const catalogJs = join(repo, "site/web/catalog.js");
const cli = join(repo, "tools/build-mod-guides.ts");

function copyModsFixture(t: test.TestContext): string {
  const dir = join(temporaryRoot(t), "mods");
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(modsDir)) {
    copyFileSync(join(modsDir, name), join(dir, name));
  }
  return dir;
}

test("data/mods/*.toml covers the radio catalog and matches emitted JS", () => {
  const catalogIds = [...loadCatalogModIds(catalogJs)];
  const compiled = loadModGuides(modsDir, catalogJs);
  assert.deepEqual(Object.keys(compiled.previews), catalogIds);
  assert.deepEqual(Object.keys(compiled.guides), catalogIds);

  const rendered = renderModGuidesModule(compiled);
  assert.equal(readFileSync(join(repo, "site/.check/mod_guides_data.js"), "utf8"), rendered);

  // Spot-check integer meterPercent -> meterFrac conversion and array chords
  assert.deepEqual(compiled.previews["swr-sweep"].patched, { swrSweep: true });
  const voltPatched = compiled.previews.voltmeter.patched as Record<string, unknown>;
  const dualPatched = compiled.previews["dual-tx-meter"].patched as Record<string, unknown>;
  const avgPatched = compiled.previews["meter-avg"].patched as Record<string, unknown>;
  const scopeAutoPatched = compiled.previews["scope-auto-level"].patched as Record<string, unknown>;
  const eqPatched = compiled.previews.eq.patched as Record<string, unknown>;
  const us60mPatched = compiled.previews["us-60m-vfo"].patched as Record<string, unknown>;
  const favPanel = compiled.guides["menu-favorites"].panel as Record<string, unknown>;
  const voltPanel = compiled.guides.voltmeter.panel as Record<string, unknown>;
  assert.equal(voltPatched.meterFrac, 0.45);
  assert.equal(dualPatched.secondMeterFrac, 0.25);
  assert.equal(avgPatched.meterAvgFrac, 0.48);
  assert.equal(avgPatched.meterPeakFrac, 0.88);
  assert.equal(avgPatched.topRight, "");
  assert.equal(avgPatched.subLine, "VFO-B  7.032.00");
  assert.equal(scopeAutoPatched.selectedSoftKey, 2);
  assert.equal(scopeAutoPatched.spectrum, true);
  assert.equal(eqPatched.eqBars, true);
  assert.deepEqual(us60mPatched.sideBadge, ["60M", "9W"]);
  assert.deepEqual(favPanel.chord, ["f", "b"]);
  assert.deepEqual(voltPanel.controls, []);
});

test("build-mod-guides rejects missing, orphaned, symlinked, or malformed mod TOML files", t => {
  const missingDir = copyModsFixture(t);
  rmSync(join(missingDir, "voltmeter.toml"));
  assert.throws(() => loadModGuides(missingDir, catalogJs), /missing mod guide TOML.*voltmeter/);

  const extraDir = copyModsFixture(t);
  writeFileSync(join(extraDir, "unknown-mod.toml"), "");
  assert.throws(() => loadModGuides(extraDir, catalogJs), /unknown catalog mod id 'unknown-mod'/);

  const linkDir = copyModsFixture(t);
  rmSync(join(linkDir, "voltmeter.toml"));
  symlinkSync(join(modsDir, "voltmeter.toml"), join(linkDir, "voltmeter.toml"));
  assert.throws(() => loadModGuides(linkDir, catalogJs), /expected regular <patch-id>\.toml files only/);

  const badControlDir = copyModsFixture(t);
  const favPath = join(badControlDir, "menu-favorites.toml");
  writeFileSync(favPath, readFileSync(favPath, "utf8").replace('id = "f"', 'id = "bogus_key"'));
  assert.throws(() => loadModGuides(badControlDir, catalogJs), /unknown control 'bogus_key'/);

  const badFloatDir = copyModsFixture(t);
  const voltPath = join(badFloatDir, "voltmeter.toml");
  writeFileSync(voltPath, readFileSync(voltPath, "utf8").replace("meterPercent = 45", "meterPercent = 0.45"));
  assert.throws(() => loadModGuides(badFloatDir, catalogJs), /Unsupported TOML float/);

  const badPctDir = copyModsFixture(t);
  const voltPctPath = join(badPctDir, "voltmeter.toml");
  writeFileSync(voltPctPath, readFileSync(voltPctPath, "utf8").replace("meterPercent = 45", "meterPercent = 120"));
  assert.throws(() => loadModGuides(badPctDir, catalogJs), /expected integer 0\.\.100/);

  const badKeyDir = copyModsFixture(t);
  const voltKeyPath = join(badKeyDir, "voltmeter.toml");
  writeFileSync(voltKeyPath, readFileSync(voltKeyPath, "utf8") + "\n[extra]\nfoo = 1\n");
  assert.throws(() => loadModGuides(badKeyDir, catalogJs), /unexpected key 'extra'/);

  const badSoftKeyDir = copyModsFixture(t);
  const scopeAutoPath = join(badSoftKeyDir, "scope-auto-level.toml");
  writeFileSync(scopeAutoPath, readFileSync(scopeAutoPath, "utf8").replace("selectedSoftKey = 2", "selectedSoftKey = 3"));
  assert.throws(() => loadModGuides(badSoftKeyDir, catalogJs), /selectedSoftKey: expected integer 0\.\.2/);

  const emptySoftKeyDir = copyModsFixture(t);
  const eqPath = join(emptySoftKeyDir, "eq.toml");
  writeFileSync(eqPath, readFileSync(eqPath, "utf8").replace('softKeys = ["SAV", "RCL", ""]', 'softKeys = ["SAV", "RCL", ""]\nselectedSoftKey = 2'));
  assert.throws(() => loadModGuides(emptySoftKeyDir, catalogJs), /requires non-empty softKeys\[2\]/);

  const overlapSpectrumDir = copyModsFixture(t);
  const scopePath = join(overlapSpectrumDir, "scope-auto-level.toml");
  writeFileSync(scopePath, readFileSync(scopePath, "utf8").replace("selectedSoftKey = 2", 'selectedSoftKey = 2\nmeterLabel = "S"'));
  assert.throws(() => loadModGuides(overlapSpectrumDir, catalogJs), /cannot combine spectrum or eqBars/);

  const overlapBannerDir = copyModsFixture(t);
  const shiftPath = join(overlapBannerDir, "shift-multi.toml");
  writeFileSync(shiftPath, readFileSync(shiftPath, "utf8").replace('banner = "AUTO:HF SSB"', 'banner = "AUTO:HF SSB"\nmeterLabel = "S"'));
  assert.throws(() => loadModGuides(overlapBannerDir, catalogJs), /cannot combine banner and freq with meter bars/);
});

test("build-mod-guides CLI supports --out and --check", t => {
  const out = join(temporaryRoot(t), "mod_guides_data.js");
  const writeRes = spawnSync(process.execPath, [cli, "--out", out], { cwd: repo, encoding: "utf8" });
  assert.equal(writeRes.status, 0, writeRes.stderr);

  const okRes = spawnSync(process.execPath, [cli, "--out", out, "--check"], { cwd: repo, encoding: "utf8" });
  assert.equal(okRes.status, 0, okRes.stderr);

  writeFileSync(out, "// stale\n");
  const staleRes = spawnSync(process.execPath, [cli, "--out", out, "--check"], { cwd: repo, encoding: "utf8" });
  assert.equal(staleRes.status, 2);
  assert.match(staleRes.stderr, /out of date/);
});
