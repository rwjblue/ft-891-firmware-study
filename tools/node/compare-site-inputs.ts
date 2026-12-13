import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildGuides } from "./build-web-guides.ts";
import { moduleGraph, pages } from "./sync-web-modules.ts";

// Run after test-site: compare the actual input to Astro with fresh graphs
// computed from the output bytes. A missing comparison input must fail CI.
if (import.meta.main) {
  const scripts = Object.fromEntries(Object.entries(pages).map(([page, entry]) =>
    [page, moduleGraph("site/.check", entry)]
  ));
  assert.equal(JSON.stringify(scripts), readFileSync("site/.stage/scripts.json", "utf8"));
  console.log(`Matched ${Object.keys(scripts).length} staged module graphs byte for byte`);

  // Don't let the comparison overwrite the legacy producer's pages.
  const output = mkdtempSync(join(tmpdir(), "study-guides-"));
  try {
    const articles = buildGuides(output);
    assert.equal(JSON.stringify(articles), readFileSync("site/.stage/guides.json", "utf8"));
    for (const { slug } of articles) {
      const page = `${slug}.html`;
      assert.deepEqual(readFileSync(join(output, page)), readFileSync(join("sim/web", page)), page);
    }
    console.log(`Matched ${articles.length} staged articles and complete legacy pages byte for byte`);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}
