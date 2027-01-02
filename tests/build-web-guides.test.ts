import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { guides, renderArticle } from "../tools/build-web-guides.ts";

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("all pages load the site preference before styles, independently of the LCD", () => {
  for (const page of ["index", "features", "manual", "simulator", "flash", "decoder", "presets"]) {
    const html = read(`site/.check/${page}.html`);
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
  runInNewContext(read("site/web/site_theme.js"), { document, localStorage });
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

test("nav menus close on Escape or outside click and keep Space out of simulator PTT", () => {
  const nav = new ThemeElement("div");
  const makeMenu = () => ({ open: true, removeAttribute(name: string) { if (name === "open") this.open = false; } });
  const tools = makeMenu();
  const guidesMenu = makeMenu();
  const document = Object.assign(new ThemeElement("document"), {
    documentElement: { style: { colorScheme: "" } },
    createElement: (tag: string) => new ThemeElement(tag),
    createElementNS: (_ns: string, tag: string) => new ThemeElement(tag),
    querySelector: (selector: string) => selector === ".nav-inner" ? nav : null,
    querySelectorAll: (selector: string) => selector === "details.nav-menu[open]"
      ? [tools, guidesMenu].filter(m => m.open) : [],
  });
  runInNewContext(read("site/web/site_theme.js"), { document });
  document.listeners.DOMContentLoaded();

  // Clicking inside Tools closes Guides while leaving Tools open.
  document.listeners.click({
    target: { closest: (selector: string) => selector === "details.nav-menu" ? tools : null },
  });
  assert.equal(tools.open, true);
  assert.equal(guidesMenu.open, false);

  // Escape closes any remaining open menu.
  document.listeners.keydown({ key: "Escape" });
  assert.equal(tools.open, false);

  // Space and Enter on a nav-menu summary (and Enter on dropdown links) stop propagation
  // so simulator keyboard shortcuts (PTT / MULTI_PUSH) don't hijack native nav activation.
  for (const [key, selector] of [
    [" ", ".nav-menu summary"],
    ["Enter", ".nav-menu summary"],
    ["Enter", ".nav-dropdown a"],
  ] as const) {
    let stopped = false;
    document.listeners.keydown({
      key,
      target: { closest: (s: string) => s.includes(selector) ? {} : null },
      stopPropagation() { stopped = true; },
    });
    assert.equal(stopped, true, `${key} on ${selector}`);
  }
});

test("feedback email buttons assemble pre-populated mailto URLs without static email addresses", () => {
  for (const page of ["index", "features", "manual", "simulator", "flash", "decoder", "presets", "faq", "recovery", "how-the-radio-works", "how-we-studied-it"]) {
    const html = read(`site/.check/${page}.html`);
    assert.ok(html.includes("data-feedback-email"), `${page}: feedback email trigger`);
    assert.doesNotMatch(html, /mailto:|ft891@n1rwj\.com/i, `${page}: no static mailto or address`);
  }
  const nav = new ThemeElement("div");
  const location = { pathname: "/flash.html", search: "?mods=voltmeter", href: "" };
  const byId: Record<string, { textContent?: string; value?: string; dataset?: Record<string, string> }> = {
    "build-code-display": { textContent: "0CC-000QC7 (v2)" },
  };
  const document = Object.assign(new ThemeElement("document"), {
    documentElement: { style: { colorScheme: "" } },
    createElement: (tag: string) => new ThemeElement(tag),
    createElementNS: (_ns: string, tag: string) => new ThemeElement(tag),
    querySelector: (selector: string) => selector === ".nav-inner" ? nav : null,
    getElementById: (id: string) => byId[id] ?? null,
  });
  runInNewContext(read("site/web/site_theme.js"), { document, location });
  document.listeners.DOMContentLoaded();

  for (const [topic, expectedSubject, expectedBody] of [
    ["build-report", "[FT-891] Radio build report (0CC-000QC7)", "Menu 18-01 MAIN code: 0CC-000QC7"],
    ["mod-idea", "[FT-891] Mod idea / wishlist suggestion", "What slows you down on stock FT-891 firmware?"],
    ["general", "[FT-891] Feedback or suggestion", "Page: https://ft891.n1rwj.com/flash.html?mods=voltmeter"],
  ] as const) {
    location.href = "";
    let prevented = false;
    const trigger = { getAttribute: (name: string) => name === "data-feedback-topic" ? topic : "" };
    document.listeners.click({
      target: { closest: (selector: string) => selector === "[data-feedback-email]" ? trigger : null },
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.ok(location.href.startsWith("mailto:ft891@n1rwj.com?"));
    const params = new URLSearchParams(location.href.split("?")[1]);
    assert.equal(params.get("subject"), expectedSubject);
    assert.ok(params.get("body")?.includes(expectedBody));
    assert.ok(params.get("body")?.includes("do not attach Yaesu firmware files or FRAM backups"));
  }

  for (const [display, expectedSubject] of [
    [{ textContent: "0CC-000QC7 (v2)", dataset: { buildCode: "0CC-000QC7+deadbeef" } }, "[FT-891] Radio build report (0CC-000QC7+deadbeef)"],
    [{ textContent: "V01-10 (Stock)", dataset: { buildCode: "V01-10" } }, "[FT-891] Radio build report (V01-10)"],
    [{ textContent: "Invalid selection", dataset: { buildCode: "" } }, "[FT-891] Radio build report"],
    [{ textContent: "Custom (overflow)", dataset: { buildCode: "" } }, "[FT-891] Radio build report"],
  ] as const) {
    byId["build-code-display"] = display;
    location.href = "";
    const trigger = { getAttribute: (name: string) => name === "data-feedback-topic" ? "build-report" : "" };
    document.listeners.click({
      target: { closest: (selector: string) => selector === "[data-feedback-email]" ? trigger : null },
      preventDefault() {},
    });
    const params = new URLSearchParams(location.href.split("?")[1]);
    assert.equal(params.get("subject"), expectedSubject);
  }
});

for (const slug of Object.keys(guides)) {
  test(`${slug} works without scripts and has a Pages build trigger`, () => {
    const source = `docs/${slug}.md`;
    const html = read(`site/.check/${slug}.html`);
    assert.ok(html.includes(`<article>${renderArticle(read(source))}</article>`));
    assert.ok(html.includes("<h1 "));
    assert.ok(html.split("</nav>")[0].includes('href="./decoder.html"'));
    assert.deepEqual(html.match(/<script[^>]*>/g), ['<script src="./site_theme.js">']);
    assert.doesNotMatch(html.split("<article>")[1], /<script/);
    assert.doesNotMatch(html, /href="(?:\.\.?\/)?[^":]+\.md(?:#|")/);
    assert.ok(read(".github/workflows/pages.yml").includes(source));
  });
}

test("faq guide covers settings, MARS, FRAM, and test status badges and is linked from Install, Overview, and Changelog", () => {
  const faq = read("site/.check/faq.html");
  assert.ok(faq.includes('id="will-flashing-wipe-my-menu-settings-or-memory-channels"'));
  assert.ok(faq.includes('id="does-it-work-on-a-mars-modded-ft-891"'));
  assert.ok(faq.includes('id="what-is-fram-and-can-the-sites-backup-tool-restore-it"'));
  assert.ok(faq.includes('id="what-do-the-test-status-badges-mean"'));
  assert.ok(faq.includes("Radio tested") && faq.includes("Simulator tested") && faq.includes("Untested") && faq.includes("Known issue"));
  assert.ok(faq.includes('href="./recovery.html#before-changing-firmware"'));
  assert.ok(read("site/.check/flash.html").includes('href="./faq.html"'));
  assert.ok(read("site/.check/index.html").includes('href="./faq.html#what-do-the-test-status-badges-mean"'));
  assert.ok(read("site/.check/changelog.html").includes('href="./faq.html#what-do-the-test-status-badges-mean"'));
  assert.ok(!read("site/.check/changelog.html").includes("Simulator-only"));
});

test("recovery links reach the stop instructions and evidence", () => {
  const html = read("site/.check/recovery.html");
  assert.ok(html.includes('id="if-programming-fails"'));
  assert.ok(html.includes('id="why-main-and-panel-differ"'));
  assert.ok(html.includes("/blob/main/data/stock-2022-12.toml"));
  assert.ok(html.includes("<pre>"));
  assert.ok(html.includes("<table>"));
  assert.ok(read("site/.check/flash.html").includes("./recovery.html#if-programming-fails"));
  assert.ok(read("site/web/build_id.js").includes("https://ft891.n1rwj.com/recovery.html#if-programming-fails"));
});

test("the radio tour and study link to each other and the simulator locally", () => {
  const tour = read("site/.check/how-the-radio-works.html");
  const study = read("site/.check/how-we-studied-it.html");
  assert.ok(tour.includes('id="three-processors-two-paths"'));
  assert.ok(tour.includes('href="./simulator.html"'));
  assert.ok(tour.split("<article>")[1].includes('href="./how-we-studied-it.html"'));
  assert.ok(study.split("<article>")[1].includes('href="./how-the-radio-works.html"'));
  assert.ok(study.includes("/blob/main/docs/dsp.md#executing-the-rx-mode-change"));
});

test("guide rendering escapes markup and rewrites links in a single pass", () => {
  const markdown = "# Read this\n\n[Radio](how-the-radio-works.md#three-processors-two-paths)\n\n<em>example</em>";
  const article = renderArticle(markdown);
  assert.ok(article.includes('id="read-this"'));
  assert.ok(article.includes('href="./how-the-radio-works.html#three-processors-two-paths"'));
  assert.ok(article.includes("&lt;em&gt;"));
});

test("guide markup is text, not executable HTML", () => {
  const html = renderArticle('<script>alert(1)</script>\n\nHi <em>x</em> <img src=x onerror="bad()">');
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&lt;em&gt;"));
  assert.ok(html.includes("&lt;img"));
  assert.doesNotMatch(html, /<(script|img|em)\b/);
});

test("guide links reject unsupported schemes and escape attribute values", () => {
  for (const href of ["javascript:alert(1)", "JavaScript&#58;x", "data:text/html,bad", "file:///etc", "mailto:x@y"]) {
    assert.throws(() => renderArticle(`[unsafe](${href})`), /Unsupported guide link/);
  }
  assert.throws(() => renderArticle("![image](javascript:alert(1))"), /Unsupported guide link/);
  assert.equal(renderArticle("[here](#section) [there](https://ft891.n1rwj.com/features.html?a=1&b=2)"),
    '<p><a href="#section">here</a> <a href="./features.html?a=1&amp;b=2">there</a></p>\n');
});

test("heading IDs include formatted text and count duplicates within one article", () => {
  const text = "# A `CPU` — [Test](#test)!\n## a CPU-test\n### **A** CPU test";
  const ids = ['id="a-cpu-test"', 'id="a-cpu-test-1"', 'id="a-cpu-test-2"'];
  assert.deepEqual(renderArticle(text).match(/id="[^"]*"/g), ids);
  assert.equal(renderArticle("# A CPU test"), '<h1 id="a-cpu-test">A CPU test</h1>\n');
});

test("rollout banner appears on newer site commit, guards active radio ops, and dismisses per build", async () => {
  const loadedCommit = "a".repeat(40);
  const nextCommit = "b".repeat(40);
  const thirdCommit = "c".repeat(40);

  class BannerNode {
    tag: string;
    id = "";
    className = "";
    type = "";
    title = "";
    textContent = "";
    offsetHeight = 46;
    children: BannerNode[] = [];
    parentNode: BannerNode | null = null;
    attributes: Record<string, string> = {};
    listeners: Record<string, ((event?: unknown) => unknown)[]> = {};

    constructor(tag: string) { this.tag = tag; }
    append(...nodes: BannerNode[]) {
      for (const node of nodes) {
        node.parentNode = this;
        this.children.push(node);
      }
    }
    insertBefore(node: BannerNode, before: BannerNode) {
      node.parentNode = this;
      const idx = this.children.indexOf(before);
      if (idx === -1) this.children.push(node);
      else this.children.splice(idx, 0, node);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    addEventListener(name: string, fn: (event?: unknown) => unknown) {
      (this.listeners[name] ??= []).push(fn);
    }
    find(predicate: (node: BannerNode) => boolean): BannerNode | null {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const hit = child.find(predicate);
        if (hit) return hit;
      }
      return null;
    }
  }

  const body = new BannerNode("body");
  const nav = new BannerNode("nav");
  nav.className = "site-nav";
  const navInner = new BannerNode("div");
  nav.append(navInner);
  body.append(nav);
  const meta = new BannerNode("meta");
  meta.setAttribute("content", loadedCommit);

  const cssVars = new Map<string, string>();
  const style = {
    colorScheme: "",
    setProperty: (k: string, v: string) => cssVars.set(k, v),
    removeProperty: (k: string) => cssVars.delete(k),
  };

  let visibilityState = "visible";
  let now = 1_000_000;
  let reloadCount = 0;
  let remoteCommit = loadedCommit;
  let fetchCount = 0;
  let radioGuardActive = false;
  let lockHeld = false;
  const intervalFns: (() => void)[] = [];
  const docListeners: Record<string, ((event?: unknown) => unknown)[]> = {};
  const globalListeners: Record<string, ((event?: unknown) => unknown)[]> = {};

  class FakeCustomEvent {
    type: string;
    detail: unknown;
    cancelable: boolean;
    defaultPrevented = false;
    constructor(type: string, init?: { detail?: unknown; cancelable?: boolean }) {
      this.type = type;
      this.detail = init?.detail;
      this.cancelable = Boolean(init?.cancelable);
    }
    preventDefault() {
      if (this.cancelable) this.defaultPrevented = true;
    }
  }

  const document = {
    documentElement: { style },
    body: Object.assign(body, { classList: { contains: (cls: string) => cls === "flash-page" } }),
    get visibilityState() { return visibilityState; },
    createElement: (tag: string) => new BannerNode(tag),
    createElementNS: (_ns: string, tag: string) => new BannerNode(tag),
    querySelector: (selector: string) => {
      if (selector === ".nav-inner") return navInner;
      if (selector === "nav.site-nav") return nav;
      if (selector === 'meta[name="ft891-site-build"]') return meta;
      return null;
    },
    addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
      (docListeners[name] ??= []).push(fn);
    },
  };

  const sandbox: Record<string, unknown> = {
    document,
    CustomEvent: FakeCustomEvent,
    Date: { now: () => now },
    location: {
      protocol: "https:",
      pathname: "/flash.html",
      search: "",
      reload: () => { reloadCount++; },
    },
    navigator: {
      locks: {
        query: async () => ({ held: lockHeld ? [{ name: "ft891-flash-uncertain-write" }] : [] }),
      },
    },
    fetch: async (url: string, init?: { cache?: string; redirect?: string }) => {
      assert.equal(url, "./changelog_index.json");
      assert.equal(init?.cache, "no-cache");
      assert.equal(init?.redirect, "error");
      fetchCount++;
      return {
        ok: true,
        json: async () => ({
          repoVersions: { "ft-891-firmware-study": { commit: remoteCommit, short: remoteCommit.slice(0, 8) } },
        }),
      };
    },
    setInterval: (fn: () => void) => {
      intervalFns.push(fn);
      return intervalFns.length;
    },
    addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
      (globalListeners[name] ??= []).push(fn);
    },
    dispatchEvent: (event: FakeCustomEvent) => {
      for (const fn of globalListeners[event.type] ?? []) fn(event);
      return !event.defaultPrevented;
    },
  };
  sandbox.globalThis = sandbox;

  // Register a flash_ui-style reload guard.
  (globalListeners["ft891:site-reload-guard"] ??= []).push((event) => {
    if (radioGuardActive) (event as FakeCustomEvent).preventDefault();
  });

  runInNewContext(read("site/web/site_theme.js"), sandbox);
  for (const fn of docListeners.DOMContentLoaded ?? []) fn();

  // Cold load makes zero unsolicited fetches and shows no banner.
  assert.equal(fetchCount, 0);
  assert.equal(body.children[0], nav);

  // Same commit from shared changelog event shows no banner.
  (sandbox.dispatchEvent as (e: FakeCustomEvent) => boolean)(new FakeCustomEvent("ft891:changelog-index", {
    detail: { repoVersions: { "ft-891-firmware-study": { commit: loadedCommit } } },
  }));
  assert.equal(body.children.length, 1);

  // Simulate rollout on server and periodic check firing after cooldown.
  remoteCommit = nextCommit;
  now += 60_000;
  assert.equal(intervalFns.length, 1);
  intervalFns[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCount, 1);
  assert.equal(body.children.length, 2);
  const banner = body.children[0];
  assert.equal(banner.id, "site-update-banner");
  assert.equal(cssVars.get("--site-banner-offset"), "46px");
  const status = banner.find(n => n.className === "site-update-text");
  assert.ok(status?.textContent.includes("Reload before preparing or flashing firmware"));

  // Space/Enter on banner buttons stop propagation (simulator PTT safety).
  for (const key of [" ", "Enter"]) {
    let stopped = false;
    for (const fn of docListeners.keydown ?? []) {
      fn({
        key,
        target: { closest: (s: string) => s.includes(".site-update-banner button") ? {} : null },
        stopPropagation() { stopped = true; },
      });
    }
    assert.equal(stopped, true, `${key} on banner button`);
  }

  // Active radio operation (via reload guard OR Web Lock) blocks reload cleanly.
  const reloadBtn = banner.find(n => n.className === "site-update-reload");
  assert.ok(reloadBtn);
  radioGuardActive = true;
  await reloadBtn.listeners.click[0]();
  assert.equal(reloadCount, 0);
  assert.ok(status?.textContent.includes("radio operation is currently in progress"));

  radioGuardActive = false;
  lockHeld = true;
  await reloadBtn.listeners.click[0]();
  assert.equal(reloadCount, 0);

  // Once idle, clicking Reload reloads the page.
  lockHeld = false;
  await reloadBtn.listeners.click[0]();
  assert.equal(reloadCount, 1);

  // Dismiss removes banner and clears sticky offset; same commit does not re-show.
  const dismissBtn = banner.find(n => n.className === "site-update-dismiss");
  assert.ok(dismissBtn);
  dismissBtn.listeners.click[0]();
  assert.equal(body.children.length, 1);
  assert.equal(cssVars.has("--site-banner-offset"), false);

  now += 60_000;
  for (const fn of docListeners.visibilitychange ?? []) fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCount, 2);
  assert.equal(body.children.length, 1);

  // A newer rollout re-shows the banner even after dismissing the earlier one.
  remoteCommit = thirdCommit;
  now += 60_000;
  for (const fn of globalListeners.pageshow ?? []) fn({ persisted: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fetchCount, 3);
  assert.equal(body.children.length, 2);
  assert.equal(body.children[0].id, "site-update-banner");
});

test("site-wide lab mode toggles via ?lab=1/?lab=0, persists in storage, stacks banners, and turns off cleanly", () => {
  const flashHtml = read("site/.check/flash.html");
  assert.ok(flashHtml.includes('id="fram-restore-drawer"'), "flash.html renders the lab-gated FRAM restore drawer");
  assert.ok(flashHtml.includes("data-lab-only"), "FRAM restore drawer is gated with data-lab-only");

  class LabNode {
    tag: string;
    id = "";
    className = "";
    type = "";
    title = "";
    textContent = "";
    offsetHeight = 40;
    style: Record<string, string> = {};
    children: LabNode[] = [];
    parentNode: LabNode | null = null;
    attributes: Record<string, string> = {};
    listeners: Record<string, ((event?: unknown) => unknown)[]> = {};

    constructor(tag: string) { this.tag = tag; }
    append(...nodes: LabNode[]) {
      for (const node of nodes) {
        node.parentNode = this;
        this.children.push(node);
      }
    }
    insertBefore(node: LabNode, before: LabNode | null) {
      node.parentNode = this;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx === -1) this.children.push(node);
      else this.children.splice(idx, 0, node);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    removeAttribute(name: string) { delete this.attributes[name]; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    addEventListener(name: string, fn: (event?: unknown) => unknown) {
      (this.listeners[name] ??= []).push(fn);
    }
    find(predicate: (node: LabNode) => boolean): LabNode | null {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const hit = child.find(predicate);
        if (hit) return hit;
      }
      return null;
    }
  }

  class FakeCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };

  function runPage({
    search = "",
    localStorage = storage as Partial<Storage> | undefined,
  } = {}) {
    const body = new LabNode("body");
    const nav = new LabNode("nav");
    nav.className = "site-nav";
    const navInner = new LabNode("div");
    nav.append(navInner);
    body.append(nav);

    const cssVars = new Map<string, string>();
    const rootAttrs: Record<string, string> = {};
    const documentElement = {
      style: {
        colorScheme: "",
        setProperty: (k: string, v: string) => cssVars.set(k, v),
        removeProperty: (k: string) => cssVars.delete(k),
      },
      setAttribute: (name: string, value: string) => { rootAttrs[name] = value; },
      removeAttribute: (name: string) => { delete rootAttrs[name]; },
      getAttribute: (name: string) => rootAttrs[name] ?? null,
    };

    const docListeners: Record<string, ((event?: unknown) => unknown)[]> = {};
    const globalEvents: FakeCustomEvent[] = [];
    const replacedUrls: string[] = [];

    const document = {
      documentElement,
      body,
      createElement: (tag: string) => new LabNode(tag),
      createElementNS: (_ns: string, tag: string) => new LabNode(tag),
      querySelector: (selector: string) => {
        if (selector === ".nav-inner") return navInner;
        if (selector === "nav.site-nav") return nav;
        return null;
      },
      getElementById: (id: string) => body.find(n => n.id === id),
      addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
        (docListeners[name] ??= []).push(fn);
      },
    };

    const sandbox: Record<string, unknown> = {
      document,
      localStorage,
      URLSearchParams,
      CustomEvent: FakeCustomEvent,
      location: { pathname: "/flash.html", search, hash: "#backup" },
      history: { replaceState: (_state: unknown, _title: string, url: string) => replacedUrls.push(url) },
      dispatchEvent: (event: FakeCustomEvent) => {
        globalEvents.push(event);
        return true;
      },
    };
    sandbox.globalThis = sandbox;

    runInNewContext(read("site/web/site_theme.js"), sandbox);
    const beforePaintLab = rootAttrs["data-ft891-lab"] ?? null;
    for (const fn of docListeners.DOMContentLoaded ?? []) fn();
    return { body, nav, rootAttrs, beforePaintLab, cssVars, docListeners, globalEvents, replacedUrls };
  }

  // Default: lab mode is off and injects zero banners.
  const def = runPage();
  assert.equal(def.beforePaintLab, null);
  assert.equal(def.body.children.length, 1);
  assert.equal(def.body.children[0], def.nav);

  // ?lab=1 enables lab mode before paint, persists in localStorage, and renders the amber banner.
  const on = runPage({ search: "?mods=voltmeter&lab=1" });
  assert.equal(on.beforePaintLab, "1");
  assert.equal(values.get("ft891-lab-mode"), "1");
  assert.equal(on.body.children.length, 2);
  assert.equal(on.body.children[0].id, "site-lab-banner");
  assert.equal(on.cssVars.get("--site-banner-offset"), "40px");

  // Space/Enter on the lab banner button stop propagation (simulator PTT safety).
  for (const key of [" ", "Enter"]) {
    let stopped = false;
    for (const fn of on.docListeners.keydown ?? []) {
      fn({
        key,
        target: { closest: (s: string) => s.includes(".site-lab-banner button") ? {} : null },
        stopPropagation() { stopped = true; },
      });
    }
    assert.equal(stopped, true, `${key} on lab banner button`);
  }

  // Persists across navigations without ?lab in the URL.
  const persisted = runPage({ search: "" });
  assert.equal(persisted.beforePaintLab, "1");
  assert.equal(persisted.body.children[0].id, "site-lab-banner");

  // Clicking "Turn off" clears storage, removes ?lab while preserving other query params + hash, and fires event.
  const offBtn = on.body.children[0].find(n => n.className.includes("site-lab-off"));
  assert.ok(offBtn);
  offBtn.listeners.click[0]();
  assert.equal(values.has("ft891-lab-mode"), false);
  assert.equal(on.rootAttrs["data-ft891-lab"], undefined);
  assert.equal(on.body.children.length, 1);
  assert.equal(on.cssVars.has("--site-banner-offset"), false);
  assert.deepEqual(on.replacedUrls, ["/flash.html?mods=voltmeter#backup"]);
  assert.equal(on.globalEvents.length, 1);
  assert.equal(on.globalEvents[0].type, "ft891:lab-mode-change");
  assert.equal((on.globalEvents[0].detail as { enabled?: boolean })?.enabled, false);

  // ?lab=0 turns off persisted lab mode before paint.
  values.set("ft891-lab-mode", "1");
  const forcedOff = runPage({ search: "?lab=0" });
  assert.equal(forcedOff.beforePaintLab, null);
  assert.equal(values.has("ft891-lab-mode"), false);
  assert.equal(forcedOff.body.children.length, 1);

  // Blocked storage still allows ?lab=1 on the current page without throwing.
  const blocked = runPage({ search: "?lab=1", localStorage: undefined });
  assert.equal(blocked.beforePaintLab, "1");
  assert.equal(blocked.body.children[0].id, "site-lab-banner");
  assert.equal(blocked.cssVars.get("--site-nav-h"), "40px");
});

test("site update banner distinguishes firmware, maintenance, and site-only rollouts and links to #dist-N", () => {
  const loadedCommit = "a".repeat(40);
  const nextCommit = "b".repeat(40);

  class RolloutNode {
    tag: string;
    id = "";
    className = "";
    type = "";
    href = "";
    textContent = "";
    offsetHeight = 44;
    style: Record<string, string> = {};
    children: RolloutNode[] = [];
    parentNode: RolloutNode | null = null;
    attributes: Record<string, string> = {};
    listeners: Record<string, ((event?: unknown) => unknown)[]> = {};
    constructor(tag: string) { this.tag = tag; }
    append(...nodes: RolloutNode[]) {
      for (const node of nodes) {
        node.parentNode = this;
        this.children.push(node);
      }
    }
    insertBefore(node: RolloutNode, before: RolloutNode | null) {
      node.parentNode = this;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx === -1) this.children.push(node);
      else this.children.splice(idx, 0, node);
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    setAttribute(name: string, value: string) { this.attributes[name] = value; }
    getAttribute(name: string) { return this.attributes[name] ?? null; }
    addEventListener(name: string, fn: (event?: unknown) => unknown) {
      (this.listeners[name] ??= []).push(fn);
    }
    find(predicate: (node: RolloutNode) => boolean): RolloutNode | null {
      if (predicate(this)) return this;
      for (const child of this.children) {
        const hit = child.find(predicate);
        if (hit) return hit;
      }
      return null;
    }
  }

  class FakeCustomEvent {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  function runRollout(entries: Array<{ distributionRevision?: number; source?: string }>, loadedDist = "12") {
    const body = new RolloutNode("body");
    const nav = new RolloutNode("nav");
    nav.className = "site-nav";
    const navInner = new RolloutNode("div");
    nav.append(navInner);
    body.append(nav);

    const buildMeta = { content: loadedCommit, getAttribute: () => loadedCommit };
    const distMeta = { content: loadedDist, getAttribute: () => loadedDist };
    const docListeners: Record<string, ((event?: unknown) => unknown)[]> = {};
    const globalListeners: Record<string, ((event?: unknown) => unknown)[]> = {};
    const document = {
      documentElement: { style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} } },
      body: Object.assign(body, { classList: { contains: (cls: string) => cls === "flash-page" } }),
      createElement: (tag: string) => new RolloutNode(tag),
      createElementNS: (_ns: string, tag: string) => new RolloutNode(tag),
      querySelector: (selector: string) => {
        if (selector === ".nav-inner") return navInner;
        if (selector === "nav.site-nav") return nav;
        if (selector === 'meta[name="ft891-site-build"]') return buildMeta;
        if (selector === 'meta[name="ft891-firmware-distribution"]') return distMeta;
        return null;
      },
      addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
        (docListeners[name] ??= []).push(fn);
      },
    };
    const sandbox: Record<string, unknown> = {
      document,
      CustomEvent: FakeCustomEvent,
      Date: { now: () => 1_000_000 },
      location: { protocol: "https:", pathname: "/flash.html", search: "", reload: () => {} },
      addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
        (globalListeners[name] ??= []).push(fn);
      },
      dispatchEvent: (event: FakeCustomEvent) => {
        for (const fn of globalListeners[event.type] ?? []) fn(event);
        return true;
      },
    };
    sandbox.globalThis = sandbox;
    runInNewContext(read("site/web/site_theme.js"), sandbox);
    for (const fn of docListeners.DOMContentLoaded ?? []) fn();
    (sandbox.dispatchEvent as (e: FakeCustomEvent) => boolean)(new FakeCustomEvent("ft891:changelog-index", {
      detail: {
        repoVersions: { "ft-891-firmware-study": { commit: nextCommit } },
        entries,
      },
    }));
    const banner = body.children[0];
    return {
      badge: banner.find(n => n.className === "site-update-badge")?.textContent ?? "",
      text: banner.find(n => n.className === "site-update-text")?.textContent ?? "",
      linkHref: banner.find(n => n.className === "site-update-link")?.href ?? "",
    };
  }

  // Site-only rollout (same distribution revision).
  const siteOnly = runRollout([{ distributionRevision: 12, source: "ft-891-patches" }]);
  assert.equal(siteOnly.badge, "Update available");
  assert.ok(siteOnly.text.includes("newer version of the site"));
  assert.equal(siteOnly.linkHref, "./changelog.html");

  // Maintenance-only distribution rollout (study-only note at Dist 13).
  const maint = runRollout([{ distributionRevision: 13, source: "ft-891-firmware-study" }]);
  assert.equal(maint.badge, "Update available");
  assert.ok(maint.text.includes("Distribution 13 (maintenance update)"));
  assert.equal(maint.linkHref, "./changelog/dist-13/");

  // Full firmware distribution rollout (patch changes at Dist 13).
  const fw = runRollout([
    { distributionRevision: 13, source: "ft-891-firmware-study" },
    { distributionRevision: 13, source: "ft-891-patches" },
  ]);
  assert.equal(fw.badge, "Firmware update");
  assert.ok(fw.text.includes("Firmware Distribution 13 rolled out"));
  assert.equal(fw.linkHref, "./changelog/dist-13/");

  // Multi-release jump where an intermediate release has firmware patches and the latest is maintenance-only.
  const multi = runRollout([
    { distributionRevision: 7, source: "ft-891-patches" },
    { distributionRevision: 8, source: "ft-891-firmware-study" },
  ], "6");
  assert.equal(multi.badge, "Firmware update");
  assert.ok(multi.text.includes("Firmware Distribution 8 rolled out"));
  assert.equal(multi.linkHref, "./changelog/dist-8/");
});

test("site_theme.js resolves changelog_index.json from currentScript and handles delegated data-copy-permalink clicks", async () => {
  const docListeners: Record<string, ((event?: unknown) => unknown)[]> = {};
  const copied: string[] = [];
  const statusEl = { textContent: "" };
  const copyBtn = {
    textContent: "Copy link",
    dataset: {} as Record<string, string>,
    getAttribute: (name: string) => name === "data-copy-permalink" ? "./changelog/dist-30/" : null,
    closest: (sel: string) => sel === "[data-copy-permalink]" ? copyBtn : null,
  };
  const document = {
    currentScript: { src: "https://ft891.n1rwj.com/site_theme.js" },
    documentElement: { style: { colorScheme: "" } },
    getElementById: (id: string) => id === "changelog-copy-status" ? statusEl : null,
    querySelectorAll: () => [],
    addEventListener: (name: string, fn: (event?: unknown) => unknown) => {
      (docListeners[name] ??= []).push(fn);
    },
  };
  const sandbox: Record<string, unknown> = {
    document,
    URL,
    navigator: {
      clipboard: {
        writeText: async (text: string) => { copied.push(text); },
      },
    },
    location: { origin: "https://ft891.n1rwj.com", pathname: "/changelog/dist-30/", search: "" },
  };
  sandbox.globalThis = sandbox;
  runInNewContext(read("site/web/site_theme.js"), sandbox);
  for (const fn of docListeners.click ?? []) fn({ target: copyBtn });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(copied, ["https://ft891.n1rwj.com/changelog/dist-30/"]);
  assert.equal(copyBtn.textContent, "Copied");
  assert.equal(statusEl.textContent, "Link copied to clipboard.");
});
