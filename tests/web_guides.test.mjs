import { runInNewContext } from "node:vm";
import { expect, test } from "bun:test";
import { guides, renderGuide } from "../tools/build_web_guides.mjs";

test("all pages load the site preference before styles, independently of the LCD", async () => {
  for (const page of ["index", "mods", "simulator", "flash"]) {
    const html = await Bun.file(`sim/web/${page}.html`).text();
    const script = html.indexOf('<script src="./site_theme.js"></script>');
    expect(script).toBeGreaterThan(0);
    expect(script).toBeLessThan(html.indexOf('href="./style.css"'));
  }
});

test("the theme works before paint and without browser storage", async () => {
  const script = await Bun.file("sim/web/site_theme.js").text();
  const values = new Map();
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  function visit(localStorage) {
    const style = {};
    const picker = { add() {}, setAttribute() {}, addEventListener(_, fn) { this.change = fn; } };
    const document = {
      documentElement: { style },
      addEventListener(_, fn) { this.ready = fn; },
      createElement: () => picker,
      querySelector: () => ({ append() {} }),
    };
    runInNewContext(script, { document, localStorage, Option: class {} });
    const initial = style.colorScheme || "system";
    document.ready();
    expect(picker.value).toBe(initial);
    return { initial, choose(value) {
      picker.value = value;
      picker.change();
      expect(style.colorScheme || "system").toBe(value);
    } };
  }
  visit(storage).choose("dark");
  expect(visit(storage).initial).toBe("dark");
  visit(storage).choose("system");
  expect(values.size).toBe(0);
  visit(undefined).choose("light");
  expect(visit(undefined).initial).toBe("system");
});

for (const slug of Object.keys(guides)) {
  test(`${slug} works without scripts and has a Pages build trigger`, async () => {
    const source = `docs/${slug}.md`;
    const html = renderGuide(slug, await Bun.file(source).text());
    expect(html).toContain("<h1 ");
    expect(html.match(/<script[^>]*>/g)).toEqual(['<script src="./site_theme.js">']);
    expect(html.split("<article>")[1]).not.toContain("<script");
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
