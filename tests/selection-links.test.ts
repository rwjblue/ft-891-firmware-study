import assert from "node:assert/strict";
import { test } from "node:test";

type DestinationStatus = "complete" | "stock" | "partial" | "unavailable";
type Destination = { status: DestinationStatus; href: string; query: string };
type SimulatorDestination = Destination & { omitted: string[] };
type SelectionLinksResult = {
  complete: string[];
  simulatable: string[];
  omitted: string[];
  hasCustom: boolean;
  partial: boolean;
  isRecommended: boolean;
  recipeQuery: string;
  simulatorQuery: string;
  flash: Destination;
  mods: Destination;
  manual: Destination;
  simulator: SimulatorDestination;
  nav: Record<"./flash.html" | "./features.html" | "./manual.html" | "./simulator.html", string>;
};

const { RECOMMENDED_PATCH_IDS, catalogSelectionQuery }: {
  RECOMMENDED_PATCH_IDS: string[];
  catalogSelectionQuery: (ids: Iterable<string>) => string;
} = await import(new URL("../site/web/catalog.js", import.meta.url).href);

const {
  selectionLinks,
  setRecipeHref,
  createNavRecipeUpdater,
}: {
  selectionLinks: (
    selectedIds?: Iterable<string>,
    options?: {
      blocked?: boolean;
      code?: string;
      hasCustom?: boolean;
      emptyMeansStock?: boolean;
      cleanRecommended?: boolean;
      target?: string;
    },
  ) => SelectionLinksResult;
  setRecipeHref: (link: MockLink | null, href: string) => void;
  createNavRecipeUpdater: (
    root: { querySelectorAll: (selector: string) => MockLink[] },
    pages: string[],
  ) => (hrefs: Record<string, string>) => void;
} = await import(new URL("../site/web/selection_links.js", import.meta.url).href);

const recommendedQuery = catalogSelectionQuery(RECOMMENDED_PATCH_IDS);

test("selectionLinks table: stock, dependencies, Recommended, DSP-only, mixed, custom, codes, target, blocked", () => {
  const cases: Array<{
    name: string;
    ids: Iterable<string>;
    options?: Parameters<typeof selectionLinks>[1];
    expected: Partial<SelectionLinksResult>;
  }> = [
    {
      name: "empty selection means stock by default",
      ids: [],
      expected: {
        complete: [],
        simulatable: [],
        omitted: [],
        hasCustom: false,
        partial: false,
        isRecommended: false,
        recipeQuery: "preset=stock",
        simulatorQuery: "preset=stock",
        flash: { status: "stock", href: "./flash.html?preset=stock", query: "preset=stock" },
        mods: { status: "stock", href: "./features.html?preset=stock", query: "preset=stock" },
        simulator: { status: "stock", href: "./simulator.html?preset=stock", query: "preset=stock", omitted: [] },
        nav: {
          "./flash.html": "./flash.html?preset=stock",
          "./features.html": "./features.html?preset=stock",
          "./manual.html": "./manual.html?preset=stock",
          "./simulator.html": "./simulator.html?preset=stock",
        },
      },
    },
    {
      name: "empty selection is unavailable when emptyMeansStock is false",
      ids: [],
      options: { emptyMeansStock: false },
      expected: {
        complete: [],
        simulatable: [],
        omitted: [],
        partial: false,
        recipeQuery: "",
        simulatorQuery: "",
        flash: { status: "unavailable", href: "", query: "" },
        mods: { status: "unavailable", href: "", query: "" },
        simulator: { status: "unavailable", href: "", query: "", omitted: [] },
        nav: { "./flash.html": "", "./features.html": "", "./manual.html": "", "./simulator.html": "" },
      },
    },
    {
      name: "internal dependency stays ordered while query emits only selectable choice",
      ids: ["menu-favorites", "key-bus"],
      expected: {
        complete: ["key-bus", "menu-favorites"],
        simulatable: ["key-bus", "menu-favorites"],
        omitted: [],
        partial: false,
        isRecommended: false,
        recipeQuery: "mods=menu-favorites",
        simulatorQuery: "mods=menu-favorites",
        flash: { status: "complete", href: "./flash.html?mods=menu-favorites", query: "mods=menu-favorites" },
        mods: { status: "complete", href: "./features.html?mods=menu-favorites", query: "mods=menu-favorites" },
        simulator: { status: "complete", href: "./simulator.html?mods=menu-favorites", query: "mods=menu-favorites", omitted: [] },
        nav: {
          "./flash.html": "./flash.html?mods=menu-favorites",
          "./features.html": "./features.html?mods=menu-favorites",
          "./manual.html": "./manual.html?mods=menu-favorites",
          "./simulator.html": "./simulator.html?mods=menu-favorites",
        },
      },
    },
    {
      name: "Recommended with cleanRecommended: true uses bare Flash and Simulator links while keeping explicit Mods nav",
      ids: RECOMMENDED_PATCH_IDS,
      options: { cleanRecommended: true },
      expected: {
        isRecommended: true,
        omitted: [],
        partial: false,
        recipeQuery: recommendedQuery,
        simulatorQuery: recommendedQuery,
        flash: { status: "complete", href: "./flash.html", query: recommendedQuery },
        mods: { status: "complete", href: `./features.html?${recommendedQuery}`, query: recommendedQuery },
        simulator: { status: "complete", href: "./simulator.html", query: recommendedQuery, omitted: [] },
        nav: {
          "./flash.html": "./flash.html",
          "./features.html": `./features.html?${recommendedQuery}`,
          "./manual.html": "./manual.html",
          "./simulator.html": "./simulator.html",
        },
      },
    },
    {
      name: "Recommended with cleanRecommended: false keeps explicit action URLs while nav uses bare Flash/Simulator",
      ids: RECOMMENDED_PATCH_IDS,
      expected: {
        isRecommended: true,
        flash: { status: "complete", href: `./flash.html?${recommendedQuery}`, query: recommendedQuery },
        mods: { status: "complete", href: `./features.html?${recommendedQuery}`, query: recommendedQuery },
        simulator: { status: "complete", href: `./simulator.html?${recommendedQuery}`, query: recommendedQuery, omitted: [] },
        nav: {
          "./flash.html": "./flash.html",
          "./features.html": `./features.html?${recommendedQuery}`,
          "./manual.html": "./manual.html",
          "./simulator.html": "./simulator.html",
        },
      },
    },
    {
      name: "DSP-only selection disables simulator preview and carries complete recipe in nav (never stock)",
      ids: ["scope"],
      expected: {
        complete: ["scope"],
        simulatable: [],
        omitted: ["scope"],
        partial: true,
        isRecommended: false,
        recipeQuery: "mods=scope",
        simulatorQuery: "",
        flash: { status: "complete", href: "./flash.html?mods=scope", query: "mods=scope" },
        mods: { status: "complete", href: "./features.html?mods=scope", query: "mods=scope" },
        simulator: { status: "unavailable", href: "", query: "", omitted: ["scope"] },
        nav: {
          "./flash.html": "./flash.html?mods=scope",
          "./features.html": "./features.html?mods=scope",
          "./manual.html": "./manual.html?mods=scope",
          "./simulator.html": "./simulator.html?mods=scope",
        },
      },
    },
    {
      name: "mixed DSP + simulatable orders canonically, emits partial simulator preview and complete nav",
      ids: ["scope", "voltmeter"],
      expected: {
        complete: ["voltmeter", "scope"],
        simulatable: ["voltmeter"],
        omitted: ["scope"],
        partial: true,
        recipeQuery: "mods=voltmeter%2Cscope",
        simulatorQuery: "mods=voltmeter",
        flash: { status: "complete", href: "./flash.html?mods=voltmeter%2Cscope", query: "mods=voltmeter%2Cscope" },
        mods: { status: "complete", href: "./features.html?mods=voltmeter%2Cscope", query: "mods=voltmeter%2Cscope" },
        simulator: { status: "partial", href: "./simulator.html?mods=voltmeter", query: "mods=voltmeter", omitted: ["scope"] },
        nav: {
          "./flash.html": "./flash.html?mods=voltmeter%2Cscope",
          "./features.html": "./features.html?mods=voltmeter%2Cscope",
          "./manual.html": "./manual.html?mods=voltmeter%2Cscope",
          "./simulator.html": "./simulator.html?mods=voltmeter%2Cscope",
        },
      },
    },
    {
      name: "custom-only build code carries code on Flash/Mods/nav and disables simulator preview",
      ids: [],
      options: { code: "0CB-800000", hasCustom: true },
      expected: {
        complete: [],
        simulatable: [],
        omitted: [],
        hasCustom: true,
        partial: true,
        isRecommended: false,
        recipeQuery: "code=0CB-800000",
        simulatorQuery: "",
        flash: { status: "complete", href: "./flash.html?code=0CB-800000", query: "code=0CB-800000" },
        mods: { status: "complete", href: "./features.html?code=0CB-800000", query: "code=0CB-800000" },
        simulator: { status: "unavailable", href: "", query: "", omitted: [] },
        nav: {
          "./flash.html": "./flash.html?code=0CB-800000",
          "./features.html": "./features.html?code=0CB-800000",
          "./manual.html": "./manual.html?code=0CB-800000",
          "./simulator.html": "./simulator.html?code=0CB-800000",
        },
      },
    },
    {
      name: "custom-only without build code is unavailable everywhere (never falls back to stock)",
      ids: [],
      options: { hasCustom: true },
      expected: {
        complete: [],
        simulatable: [],
        omitted: [],
        hasCustom: true,
        partial: true,
        recipeQuery: "",
        simulatorQuery: "",
        flash: { status: "unavailable", href: "", query: "" },
        mods: { status: "unavailable", href: "", query: "" },
        simulator: { status: "unavailable", href: "", query: "", omitted: [] },
        nav: { "./flash.html": "", "./features.html": "", "./manual.html": "", "./simulator.html": "" },
      },
    },
    {
      name: "custom + simulatable with build code keeps code for recipe and emits partial simulator preview",
      ids: ["bandupdown", "voltmeter"],
      options: { code: "0CB-800003+F3CA", hasCustom: true, cleanRecommended: true },
      expected: {
        complete: ["voltmeter", "bandupdown"],
        simulatable: ["voltmeter", "bandupdown"],
        omitted: [],
        hasCustom: true,
        partial: true,
        isRecommended: false,
        recipeQuery: "code=0CB-800003%2BF3CA",
        simulatorQuery: "mods=voltmeter%2Cbandupdown",
        flash: { status: "complete", href: "./flash.html?code=0CB-800003%2BF3CA", query: "code=0CB-800003%2BF3CA" },
        mods: { status: "complete", href: "./features.html?code=0CB-800003%2BF3CA", query: "code=0CB-800003%2BF3CA" },
        simulator: {
          status: "partial",
          href: "./simulator.html?mods=voltmeter%2Cbandupdown",
          query: "mods=voltmeter%2Cbandupdown",
          omitted: [],
        },
        nav: {
          "./flash.html": "./flash.html?code=0CB-800003%2BF3CA",
          "./features.html": "./features.html?code=0CB-800003%2BF3CA",
          "./manual.html": "./manual.html?code=0CB-800003%2BF3CA",
          "./simulator.html": "./simulator.html?code=0CB-800003%2BF3CA",
        },
      },
    },
    {
      name: "custom + simulatable without build code marks Flash/Mods/Simulator as partial catalog-only",
      ids: ["voltmeter"],
      options: { hasCustom: true },
      expected: {
        complete: ["voltmeter"],
        simulatable: ["voltmeter"],
        omitted: [],
        hasCustom: true,
        partial: true,
        recipeQuery: "mods=voltmeter",
        simulatorQuery: "mods=voltmeter",
        flash: { status: "partial", href: "./flash.html?mods=voltmeter", query: "mods=voltmeter" },
        mods: { status: "partial", href: "./features.html?mods=voltmeter", query: "mods=voltmeter" },
        simulator: { status: "partial", href: "./simulator.html?mods=voltmeter", query: "mods=voltmeter", omitted: [] },
        nav: {
          "./flash.html": "./flash.html?mods=voltmeter",
          "./features.html": "./features.html?mods=voltmeter",
          "./manual.html": "./manual.html?mods=voltmeter",
          "./simulator.html": "./simulator.html?mods=voltmeter",
        },
      },
    },
    {
      name: "non-custom build code with all-simulatable mods converts Simulator nav and action to ?mods= even for Recommended",
      ids: RECOMMENDED_PATCH_IDS,
      options: { code: "00AGG0000Q+F3CA", cleanRecommended: true },
      expected: {
        isRecommended: true,
        partial: false,
        recipeQuery: "code=00AGG0000Q%2BF3CA",
        simulatorQuery: recommendedQuery,
        flash: { status: "complete", href: "./flash.html?code=00AGG0000Q%2BF3CA", query: "code=00AGG0000Q%2BF3CA" },
        mods: { status: "complete", href: "./features.html?code=00AGG0000Q%2BF3CA", query: "code=00AGG0000Q%2BF3CA" },
        simulator: { status: "complete", href: `./simulator.html?${recommendedQuery}`, query: recommendedQuery, omitted: [] },
        nav: {
          "./flash.html": "./flash.html?code=00AGG0000Q%2BF3CA",
          "./features.html": "./features.html?code=00AGG0000Q%2BF3CA",
          "./manual.html": "./manual.html?code=00AGG0000Q%2BF3CA",
          "./simulator.html": `./simulator.html?${recommendedQuery}`,
        },
      },
    },
    {
      name: "non-custom stock build code with emptyMeansStock: false disables simulator preview and keeps code on nav",
      ids: [],
      options: { code: "000GG0000B", emptyMeansStock: false },
      expected: {
        partial: false,
        recipeQuery: "code=000GG0000B",
        simulatorQuery: "",
        flash: { status: "complete", href: "./flash.html?code=000GG0000B", query: "code=000GG0000B" },
        mods: { status: "complete", href: "./features.html?code=000GG0000B", query: "code=000GG0000B" },
        simulator: { status: "unavailable", href: "", query: "", omitted: [] },
        nav: {
          "./flash.html": "./flash.html?code=000GG0000B",
          "./features.html": "./features.html?code=000GG0000B",
          "./manual.html": "./manual.html?code=000GG0000B",
          "./simulator.html": "./simulator.html?code=000GG0000B",
        },
      },
    },
    {
      name: "target applies only to Flash destination and overrides cleanRecommended on Flash",
      ids: RECOMMENDED_PATCH_IDS,
      options: { cleanRecommended: true, target: "panel" },
      expected: {
        flash: {
          status: "complete",
          href: `./flash.html?${recommendedQuery}&target=panel`,
          query: `${recommendedQuery}&target=panel`,
        },
        mods: { status: "complete", href: `./features.html?${recommendedQuery}`, query: recommendedQuery },
        simulator: { status: "complete", href: "./simulator.html", query: recommendedQuery, omitted: [] },
        nav: {
          "./flash.html": "./flash.html",
          "./features.html": `./features.html?${recommendedQuery}`,
          "./manual.html": "./manual.html",
          "./simulator.html": "./simulator.html",
        },
      },
    },
    {
      name: "blocked selection returns unavailable destinations without throwing on orphan plumbing",
      ids: ["key-bus", "scope"],
      options: { blocked: true, code: "0CB-000060", cleanRecommended: true },
      expected: {
        complete: ["scope", "key-bus"],
        simulatable: [],
        omitted: ["scope", "key-bus"],
        partial: true,
        isRecommended: false,
        recipeQuery: "",
        simulatorQuery: "",
        flash: { status: "unavailable", href: "", query: "" },
        mods: { status: "unavailable", href: "", query: "" },
        simulator: { status: "unavailable", href: "", query: "", omitted: ["scope", "key-bus"] },
        nav: { "./flash.html": "", "./features.html": "", "./manual.html": "", "./simulator.html": "" },
      },
    },
  ];

  for (const { name, ids, options, expected } of cases) {
    const actual = selectionLinks(ids, options);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual(actual[key as keyof SelectionLinksResult], value, `${name}: ${key}`);
    }
  }
});

test("selectionLinks rejects unblocked invalid conflicts, retired mods, or orphan plumbing", () => {
  assert.throws(() => selectionLinks(["key-bus"]), /Cannot share invalid choice/);
  assert.throws(() => selectionLinks(["softkey-pages", "modekeys"]), /conflicts/);
  assert.throws(() => selectionLinks(["ifshift_preserve"]), /IF-SHIFT Preserve \(retired\)/);
  assert.throws(() => selectionLinks(["voltmeter", "ifshift_preserve"]), /IF-SHIFT Preserve \(retired\)/);
  assert.throws(() => selectionLinks(["voltmeter", "ifshift_preserve"], { code: "0CC-000011" }), /IF-SHIFT Preserve \(retired\)/);
  const blocked = selectionLinks(["voltmeter", "ifshift_preserve"], { blocked: true });
  assert.equal(blocked.flash.status, "unavailable");
  assert.equal(blocked.simulator.status, "unavailable");
});

type MockLink = {
  attrs: Map<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
};

function mockLink(initialHref: string): MockLink {
  const attrs = new Map<string, string>([["href", initialHref]]);
  return {
    attrs,
    getAttribute(name) {
      return attrs.get(name) ?? null;
    },
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
  };
}

test("setRecipeHref and createNavRecipeUpdater rewrite only scoped nav/footer pages", () => {
  const flash = mockLink("./flash.html");
  const sim = mockLink("./simulator.html");
  const mods = mockLink("./features.html");
  const manual = mockLink("./manual.html");
  const home = mockLink("./index.html");
  const decoder = mockLink("./decoder.html");
  const external = mockLink("https://example.org/flash.html");
  const root = { querySelectorAll: () => [flash, sim, mods, manual, home, decoder, external] };

  const updateNav = createNavRecipeUpdater(root, ["./flash.html", "./simulator.html", "./manual.html"]);
  updateNav(selectionLinks(["scope"]).nav);

  assert.equal(flash.getAttribute("href"), "./flash.html?mods=scope");
  assert.equal(flash.getAttribute("aria-disabled"), null);
  assert.equal(sim.getAttribute("href"), "./simulator.html?mods=scope");
  assert.equal(sim.getAttribute("aria-disabled"), null);
  assert.equal(manual.getAttribute("href"), "./manual.html?mods=scope");
  assert.equal(manual.getAttribute("aria-disabled"), null);
  assert.equal(mods.getAttribute("href"), "./features.html");
  assert.equal(home.getAttribute("href"), "./index.html");
  assert.equal(decoder.getAttribute("href"), "./decoder.html");
  assert.equal(external.getAttribute("href"), "https://example.org/flash.html");

  updateNav(selectionLinks([], { blocked: true }).nav);
  assert.equal(flash.getAttribute("href"), null);
  assert.equal(flash.getAttribute("aria-disabled"), "true");
  assert.equal(sim.getAttribute("href"), null);
  assert.equal(sim.getAttribute("aria-disabled"), "true");
  assert.equal(manual.getAttribute("href"), null);
  assert.equal(manual.getAttribute("aria-disabled"), "true");
  assert.equal(home.getAttribute("href"), "./index.html");

  setRecipeHref(null, "./flash.html");
  setRecipeHref(flash, "./flash.html");
  assert.equal(flash.getAttribute("href"), "./flash.html");
  assert.equal(flash.getAttribute("aria-disabled"), null);
});
