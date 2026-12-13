import { runInNewContext } from "node:vm";
import { expect, test } from "bun:test";
import { guides, renderArticle, renderGuide } from "../tools/build_web_guides.mjs";

test("all pages load the site preference before styles, independently of the LCD", async () => {
  for (const page of ["index", "mods", "simulator", "flash", "decoder"]) {
    const html = await Bun.file(`sim/web/${page}.html`).text();
    const script = html.indexOf('<script src="./site_theme.js"></script>');
    expect(script).toBeGreaterThan(0);
    expect(html.split("</nav>")[0]).toContain('href="./decoder.html"');
    expect(script).toBeLessThan(html.search(/href="\.\/style\.css(?:\?ui=\d+)?"/));
  }
});

const themeScript = await Bun.file("sim/web/site_theme.js").text();

function visit(localStorage) {
  function element(tag) {
    return {
      tag, children: [], attributes: {},
      append(child) { this.children.push(child); },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, fn) { this[name] = fn; },
    };
  }
  const nav = element("div");
  const style = { colorScheme: "" };
  const document = {
    documentElement: { style },
    addEventListener(name, fn) { this[name] = fn; },
    createElement: element,
    createElementNS: (_, tag) => element(tag),
    querySelector: selector => selector === ".nav-inner" ? nav : null,
  };
  runInNewContext(themeScript, { document, localStorage });
  const beforePaint = style.colorScheme;
  document.DOMContentLoaded();
  expect(nav.children).toHaveLength(1);
  const [button] = nav.children;
  expect(button).toMatchObject({ tag: "button", type: "button", className: "site-theme" });
  const [svg] = button.children;
  expect(svg.tag).toBe("svg");
  expect(svg.attributes["aria-hidden"]).toBe("true");
  return { button, beforePaint, check(current, next) {
    expect(style.colorScheme).toBe(current === "System" ? "" : current.toLowerCase());
    expect(button.title).toBe(`Theme: ${current}. Switch to ${next}.`);
    expect(button.attributes["aria-label"]).toBe(button.title);
    const path = svg.children[0].attributes.d;
    expect(path).toBeTruthy();
    return path;
  } };
}

test("the theme button cycles preferences, applies saved choices before paint and restores System", () => {
  const key = "ft891-site-theme";
  const values = new Map();
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const page = visit(storage);
  expect(page.beforePaint).toBe("");
  const monitor = page.check("System", "Light");
  page.button.click();
  const sun = page.check("Light", "Dark");
  expect(values.get(key)).toBe("light");
  const light = visit(storage);
  expect(light.beforePaint).toBe("light");
  expect(light.check("Light", "Dark")).toBe(sun);
  light.button.click();
  const moon = light.check("Dark", "System");
  expect(new Set([monitor, sun, moon]).size).toBe(3);
  expect(values.get(key)).toBe("dark");
  const dark = visit(storage);
  expect(dark.beforePaint).toBe("dark");
  expect(dark.check("Dark", "System")).toBe(moon);
  dark.button.click();
  expect(dark.check("System", "Light")).toBe(monitor);
  expect(values.size).toBe(0);
  expect(visit(storage).beforePaint).toBe("");
});

test("the theme button works on this page with blocked storage or an invalid preference", () => {
  for (const storage of [undefined, { getItem: () => "invalid" }]) {
    const { button, beforePaint, check } = visit(storage);
    expect(beforePaint).toBe("");
    check("System", "Light");
    button.click();
    check("Light", "Dark");
    button.click();
    check("Dark", "System");
    button.click();
    check("System", "Light");
  }
});

test("Space on the theme button stays out of the simulator's push-to-talk shortcut", () => {
  const { button, check } = visit();
  let stopped = false;
  button.keydown({ key: " ", stopPropagation() { stopped = true; } });
  expect(stopped).toBe(true);
  check("System", "Light"); // The native click, not keydown, advances the theme.
});

for (const slug of Object.keys(guides)) {
  test(`${slug} works without scripts and has a Pages build trigger`, async () => {
    const source = `docs/${slug}.md`;
    const html = renderGuide(slug, await Bun.file(source).text());
    expect(html).toContain("<h1 ");
    expect(html.split("</nav>")[0]).toContain('href="./decoder.html"');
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

test("both shells use the escaped, rewritten article without a second Markdown pass", () => {
  const markdown = "# Read this\n\n[Radio](how-the-radio-works.md#three-processors-two-paths)\n\n<em>example</em>";
  const article = renderArticle(markdown);
  expect(article).toContain('id="read-this"');
  expect(article).toContain('href="./how-the-radio-works.html#three-processors-two-paths"');
  expect(article).toContain("&lt;em&gt;");
  expect(renderGuide("recovery", markdown)).toContain(`<article>${article}</article>`);
});

test("guide markup is text, not executable HTML", () => {
  const html = renderGuide("recovery", "<script>alert(1)</script>\n\nHi <em>x</em>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("&lt;em&gt;");
});
