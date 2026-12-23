import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildGuides, renderArticle } from "../tools/build-web-guides.ts";
import { compareSiteInputs } from "./compare-site-inputs.ts";
import { copyStudySite, mutate } from "./site-contract-fixtures.ts";
import { referenceArticle, referenceScripts } from "./site-input-reference.ts";
import { moduleGraph, pages } from "../tools/sync-web-modules.ts";
import { temporaryRoot } from "./website-fixtures.ts";

// Exact output captured with the original Bun 1.4.5 renderer, not generated at test time.
test("both Markdown parsers match the original guide HTML byte for byte", () => {
  const markdown = `# Read \`this\`!

## Read this

[Radio](how-the-radio-works.md#three-processors-two-paths) [Features](https://ft891.n1rwj.com/features.html) [pin](../data/patches-web.toml) [here](#read-this)

| Mode | Value |
| --- | --- |
| **Local** | \`A & B\` |

\`\`\`sh
echo "$MAIN" < input
\`\`\`

<script>alert(1)</script>

Hi <em>x</em> <img src=x onerror="bad()">
`;
  const expected = `<h1 id="read-this">Read <code>this</code>!</h1>
<h2 id="read-this-1">Read this</h2>
<p><a href="./how-the-radio-works.html#three-processors-two-paths">Radio</a> <a href="./features.html">Features</a> <a href="https://github.com/rwjblue/ft-891-firmware-study/blob/main/data/patches-web.toml">pin</a> <a href="#read-this">here</a></p>
<table>
<thead>
<tr><th>Mode</th><th>Value</th></tr>
</thead>
<tbody>
<tr><td><strong>Local</strong></td><td><code>A &amp; B</code></td></tr>
</tbody>
</table>
<pre><code class="language-sh">echo &quot;$MAIN&quot; &lt; input
</code></pre>
<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>
<p>Hi &lt;em&gt;x&lt;/em&gt; &lt;img src=x onerror=&quot;bad()&quot;&gt;</p>
`;
  assert.equal(referenceArticle(markdown), expected);
  assert.equal(renderArticle(markdown), expected);
});

test("the independent guide reference rejects unsafe URLs and escapes query separators", () => {
  for (const href of ["javascript:alert(1)", "JavaScript&#58;x", "data:text/html,bad", "file:///etc", "mailto:x@y"]) {
    assert.throws(() => referenceArticle(`[link](${href})`), /Unsupported guide link/);
  }
  assert.throws(() => referenceArticle("![image](javascript:alert(1))"), /Unsupported guide link/);
  assert.equal(referenceArticle("[Features](https://ft891.n1rwj.com/features.html?a=1&b=2)"),
    '<p><a href="./features.html?a=1&amp;b=2">Features</a></p>\n');
});

test("the independent lexer rejects missing, unexpected and incorrectly lazy edges", async t => {
  const root = copyStudySite(t);
  referenceScripts(root);
  const writer = 'import(`./vendor/891flash/transport.js?ref=${FLASH_891_ENGINE_REF}`)';
  for (const fixture of [
    ["catalog.js", 'import { sha256Hex } from "./sha256.js";', "", /missing dependency/],
    ["home.js", '"./catalog.js";', '"./catalog.js"; export * from "./extra.js";', /unexpected import/],
    ["home.js", '"./catalog.js";', '"./catalog.js"; import(variable);', /unexpected import/],
    ["home.js", '"./catalog.js";', `"./catalog.js"; ${writer};`, /unexpected import/],
    ["flash_ui.js", writer, "null", /unexpected lazy writer/],
    ["flash_ui.js", writer, writer.replace("FLASH_891_ENGINE_REF", "other"), /unexpected lazy writer/],
    ["flash_ui.js", writer, 'import("./vendor/891flash/transport.js")', /unexpected import/],
  ] as const) {
    await t.test(`${fixture[0]}: ${fixture[2] || "removed import"}`, t => {
      mutate(t, root, [...fixture]);
      assert.throws(() => referenceScripts(root), fixture[3]);
    });
  }
});

test("the comparison catches drift even when staging and HTML agree with each other", async t => {
  const root = copyStudySite(t);
  const stage = temporaryRoot(t);
  const graphs = Object.fromEntries(Object.entries(pages).map(([page, entry]) => [page, moduleGraph(root, entry)]));
  writeFileSync(join(stage, "scripts.json"), JSON.stringify(graphs));
  writeFileSync(join(stage, "guides.json"), JSON.stringify(buildGuides()));
  compareSiteInputs(root, stage);
  for (const [file, page, before, after, reason] of [
    ["guides.json", "recovery.html", "<table>", "<table>extra", /staged guide articles/],
    ["guides.json", "how-we-studied-it.html", "&quot;", "&#34;", /staged guide articles/],
    ["guides.json", "how-we-studied-it.html", "dsp.md#executing-the-rx-mode-change", "dsp.md#lost", /staged guide articles/],
    ["scripts.json", "index.html", "./sha256.js?v=", "./sha256.js?v=0", /staged module graphs/],
    ["scripts.json", "flash.html", "./catalog.js?ref=", "./catalog.js?ref=old", /staged module graphs/],
  ] as const) {
    await t.test(`${page}: ${before}`, t => {
      mutate(t, root, [page, before, after, reason]);
      assert.throws(() => compareSiteInputs(root, stage), { message: page });
      mutate(t, stage, [file, before, after, reason]);
      assert.throws(() => compareSiteInputs(root, stage), reason);
    });
  }
  rmSync(join(stage, "guides.json"));
  assert.throws(() => compareSiteInputs(root, stage), /ENOENT.*guides.json/);
});
