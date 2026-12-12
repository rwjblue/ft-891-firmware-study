import { expect, test } from "bun:test";
import { guides, renderGuide } from "../tools/build_web_guides.mjs";

for (const slug of Object.keys(guides)) {
  test(`${slug} works without scripts and has a Pages build trigger`, async () => {
    const source = `docs/${slug}.md`;
    const html = renderGuide(slug, await Bun.file(source).text());
    expect(html).toContain("<h1 ");
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/href="(?:\.\.?\/)?[^":]+\.md(?:#|")/);
    expect(await Bun.file(".github/workflows/pages.yml").text()).toContain(source);
  });
}

test("recovery links reach the stop instructions and evidence", async () => {
  const html = renderGuide("recovery", await Bun.file("docs/recovery.md").text());
  expect(html).toContain('id="if-programming-fails"');
  expect(html).toContain('id="why-main-and-panel-differ"');
  expect(html).toContain("/blob/main/data/stock-2022-12.toml");
  expect(html).toContain("<pre>");
  expect(html).toContain("<table>");
  const flash = await Bun.file("sim/web/flash.html").text();
  expect(flash).toContain('./recovery.html#if-programming-fails');
  expect(await Bun.file("sim/web/build_id.js").text()).toContain(
    "https://ft891.n1rwj.com/recovery.html#if-programming-fails"
  );
});

test("the radio tour and study link to each other and the simulator locally", async () => {
  const tour = renderGuide("how-the-radio-works", await Bun.file("docs/how-the-radio-works.md").text());
  const study = renderGuide("how-we-studied-it", await Bun.file("docs/how-we-studied-it.md").text());
  expect(tour).toContain('id="three-processors-two-paths"');
  expect(tour).toContain('href="./simulator.html"');
  expect(tour.split("<article>")[1]).toContain('href="./how-we-studied-it.html"');
  expect(study.split("<article>")[1]).toContain('href="./how-the-radio-works.html"');
  expect(study).toContain("/blob/main/docs/dsp.md#executing-the-rx-mode-change");
});

test("guide markup is text, not executable HTML", () => {
  const html = renderGuide("recovery", "<script>alert(1)</script>\n\nHi <em>x</em>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&lt;em&gt;");
});
