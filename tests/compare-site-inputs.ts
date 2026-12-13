import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkSite } from "../tools/site-contract.ts";
import { referenceGuides, referenceScripts, scriptTags } from "./site-input-reference.ts";

// Test both sides of Astro against the same independent references. In
// particular, a generator bug can corrupt the staging file and HTML together.
export function compareSiteInputs(root: string, stage: string) {
  const scripts = referenceScripts(root);
  const articles = referenceGuides();
  assert(readFileSync(join(stage, "scripts.json")).equals(Buffer.from(JSON.stringify(scripts))), "staged module graphs");
  assert(readFileSync(join(stage, "guides.json")).equals(Buffer.from(JSON.stringify(articles))), "staged guide articles");
  for (const [slug, graph] of Object.entries(scripts)) {
    const page = `${slug}.html`;
    assert(readFileSync(join(root, page)).includes(scriptTags(graph)), page);
  }
  for (const { slug, article } of articles) {
    const page = `${slug}.html`;
    assert(readFileSync(join(root, page)).includes(`<article>${article}</article>`), page);
  }
  return { scripts, articles };
}

if (import.meta.main) {
  const { scripts, articles } = compareSiteInputs("site/.check", "site/.stage");
  console.log(`Matched ${Object.keys(scripts).length} staged module graphs byte for byte`);
  console.log(`Matched ${articles.length} staged and emitted guide articles byte for byte`);
  checkSite("site/.check");
  console.log("Verified the emitted site independently with Node");
}
