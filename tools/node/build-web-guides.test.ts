import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { guides, renderArticle, renderGuide } from "./build-web-guides.ts";

function read(path: string): string {
  return readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
}

test("all pages load the site preference before styles, independently of the LCD", () => {
  for (const page of ["index", "mods", "simulator", "flash", "decoder"]) {
    const html = read(`sim/web/${page}.html`);
    const script = html.indexOf('<script src="./site_theme.js"></script>');
    assert.ok(script > 0);
    assert.ok(html.split("</nav>")[0].includes('href="./decoder.html"'));
    assert.ok(script < html.search(/href="\.\/style\.css(?:\?ui=\d+)?"/));
  }
});

class ThemeElement {
  tag: string;
  children: ThemeElement[] = [];
  attributes: Record<string, string> = {};
  listeners: Record<string, (event?: unknown) => void> = {};
  type = "";
  className = "";
  title = "";

  constructor(tag: string) { this.tag = tag; }
  append(child: ThemeElement) { this.children.push(child); }
  setAttribute(name: string, value: string) { this.attributes[name] = value; }
  addEventListener(name: string, fn: (event?: unknown) => void) { this.listeners[name] = fn; }
}

function visit(localStorage?: Partial<Pick<Storage, "getItem" | "setItem" | "removeItem">>) {
  const nav = new ThemeElement("div");
  const style = { colorScheme: "" };
  const document = Object.assign(new ThemeElement("document"), {
    documentElement: { style },
    createElement: (tag: string) => new ThemeElement(tag),
    createElementNS: (_ns: string, tag: string) => new ThemeElement(tag),
    querySelector: (selector: string) => selector === ".nav-inner" ? nav : null,
  });
  runInNewContext(read("sim/web/site_theme.js"), { document, localStorage });
  const beforePaint = style.colorScheme;
  document.listeners.DOMContentLoaded();
  assert.equal(nav.children.length, 1);
  const [button] = nav.children;
  assert.equal(button.tag, "button");
  assert.equal(button.type, "button");
  assert.equal(button.className, "site-theme");
  const [svg] = button.children;
  assert.equal(svg.tag, "svg");
  assert.equal(svg.attributes["aria-hidden"], "true");
  function check(current: string, next: string) {
    assert.equal(style.colorScheme, current === "System" ? "" : current.toLowerCase());
    assert.equal(button.title, `Theme: ${current}. Switch to ${next}.`);
    assert.equal(button.attributes["aria-label"], button.title);
    const path = svg.children[0].attributes.d;
    assert.ok(path);
    return path;
  }
  return { button: button.listeners, beforePaint, check };
}

test("the theme cycles through saved choices, applies before paint and restores System", () => {
  const key = "ft891-site-theme";
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const page = visit(storage);
  assert.equal(page.beforePaint, "");
  const monitor = page.check("System", "Light");
  page.button.click();
  const sun = page.check("Light", "Dark");
  assert.equal(values.get(key), "light");
  const light = visit(storage);
  assert.equal(light.beforePaint, "light");
  assert.equal(light.check("Light", "Dark"), sun);
  light.button.click();
  const moon = light.check("Dark", "System");
  assert.equal(new Set([monitor, sun, moon]).size, 3);
  assert.equal(values.get(key), "dark");
  const dark = visit(storage);
  assert.equal(dark.beforePaint, "dark");
  assert.equal(dark.check("Dark", "System"), moon);
  dark.button.click();
  assert.equal(dark.check("System", "Light"), monitor);
  assert.equal(values.size, 0);
  assert.equal(visit(storage).beforePaint, "");
});

test("the theme button works with blocked storage or an invalid preference", () => {
  for (const storage of [undefined, { getItem: () => "invalid" }]) {
    const { button, beforePaint, check } = visit(storage);
    assert.equal(beforePaint, "");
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
  assert.equal(stopped, true);
  check("System", "Light"); // The native click, not keydown, advances the theme.
});

for (const slug of Object.keys(guides)) {
  test(`${slug} works without scripts and has a Pages build trigger`, () => {
    const source = `docs/${slug}.md`;
    const html = renderGuide(slug, read(source));
    assert.ok(html.includes("<h1 "));
    assert.ok(html.split("</nav>")[0].includes('href="./decoder.html"'));
    assert.deepEqual(html.match(/<script[^>]*>/g), ['<script src="./site_theme.js">']);
    assert.doesNotMatch(html.split("<article>")[1], /<script/);
    assert.doesNotMatch(html, /href="(?:\.\.?\/)?[^":]+\.md(?:#|")/);
    assert.ok(read(".github/workflows/pages.yml").includes(source));
  });
}

test("recovery links reach the stop instructions and evidence", () => {
  const html = renderGuide("recovery", read("docs/recovery.md"));
  assert.ok(html.includes('id="if-programming-fails"'));
  assert.ok(html.includes('id="why-main-and-panel-differ"'));
  assert.ok(html.includes("/blob/main/data/stock-2022-12.toml"));
  assert.ok(html.includes("<pre>"));
  assert.ok(html.includes("<table>"));
  assert.ok(read("sim/web/flash.html").includes("./recovery.html#if-programming-fails"));
  assert.ok(read("sim/web/build_id.js").includes("https://ft891.n1rwj.com/recovery.html#if-programming-fails"));
});

test("the radio tour and study link to each other and the simulator locally", () => {
  const tour = renderGuide("how-the-radio-works", read("docs/how-the-radio-works.md"));
  const study = renderGuide("how-we-studied-it", read("docs/how-we-studied-it.md"));
  assert.ok(tour.includes('id="three-processors-two-paths"'));
  assert.ok(tour.includes('href="./simulator.html"'));
  assert.ok(tour.split("<article>")[1].includes('href="./how-we-studied-it.html"'));
  assert.ok(study.split("<article>")[1].includes('href="./how-the-radio-works.html"'));
  assert.ok(study.includes("/blob/main/docs/dsp.md#executing-the-rx-mode-change"));
});

test("both shells use the escaped, rewritten article without a second Markdown pass", () => {
  const markdown = "# Read this\n\n[Radio](how-the-radio-works.md#three-processors-two-paths)\n\n<em>example</em>";
  const article = renderArticle(markdown);
  assert.ok(article.includes('id="read-this"'));
  assert.ok(article.includes('href="./how-the-radio-works.html#three-processors-two-paths"'));
  assert.ok(article.includes("&lt;em&gt;"));
  assert.ok(renderGuide("recovery", markdown).includes(`<article>${article}</article>`));
});

test("guide markup is text, not executable HTML", () => {
  const html = renderArticle('<script>alert(1)</script>\n\nHi <em>x</em> <img src=x onerror="bad()">');
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;em&gt;"));
  assert.ok(html.includes("&lt;img"));
  assert.doesNotMatch(html, /<(script|img|em)\b/);
  assert.throws(() => renderGuide('recovery"><script>', ""), /Unknown guide/);
});

test("guide links reject unsupported schemes and escape attribute values", () => {
  for (const href of ["javascript:alert(1)", "JavaScript&#58;x", "data:text/html,bad", "file:///etc", "mailto:x@y"]) {
    assert.throws(() => renderArticle(`[unsafe](${href})`), /Unsupported guide link/);
  }
  assert.throws(() => renderArticle("![image](javascript:alert(1))"), /Unsupported guide link/);
  assert.equal(renderArticle("[here](#section) [there](https://ft891.n1rwj.com/mods.html?a=1&b=2)"),
    '<p><a href="#section">here</a> <a href="./mods.html?a=1&amp;b=2">there</a></p>\n');
});

test("heading IDs include formatted text and count duplicates within one article", () => {
  const text = "# A `CPU` — [Test](#test)!\n## a CPU-test\n### **A** CPU test";
  const ids = ['id="a-cpu-test"', 'id="a-cpu-test-1"', 'id="a-cpu-test-2"'];
  assert.deepEqual(renderArticle(text).match(/id="[^"]*"/g), ids);
  assert.equal(renderArticle("# A CPU test"), '<h1 id="a-cpu-test">A CPU test</h1>\n');
});
