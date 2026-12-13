import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moduleGraph, pages } from "./sync-web-modules.ts";

// Run after test-site: compare the actual input to Astro with fresh graphs
// computed from the output bytes. A missing comparison input must fail CI.
if (import.meta.main) {
  const scripts = Object.fromEntries(Object.entries(pages).map(([page, entry]) =>
    [page, moduleGraph("site/.check", entry)]
  ));
  assert.equal(JSON.stringify(scripts), readFileSync("site/.stage/scripts.json", "utf8"));
  console.log(`Matched ${Object.keys(scripts).length} staged module graphs byte for byte`);
}
