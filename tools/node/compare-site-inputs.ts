import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkSite } from "./site-contract.ts";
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

  const articles = buildGuides();
  assert.equal(JSON.stringify(articles), readFileSync("site/.stage/guides.json", "utf8"));
  for (const { slug, article } of articles) {
    const page = `${slug}.html`;
    const html = readFileSync(join("site/.check", page), "utf8");
    assert.ok(html.includes(`<article>${article}</article>`), page);
  }
  console.log(`Matched ${articles.length} staged and emitted guide articles byte for byte`);
  checkSite("site/.check");
  console.log("Verified the emitted site independently with Node");
}
