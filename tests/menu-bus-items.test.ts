import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  MENU_BUS_ITEMS_JSON_PATH,
  loadMenuBusItems,
  projectMenuBusItems,
  renderMenuBusDataModule,
} from "../tools/menu-bus-items.ts";

const repo = join(import.meta.dirname, "..");
const REV = "a".repeat(40);

test("projectMenuBusItems validates bool, enum, int, callback, read_only, and CAT widths", () => {
  const doc = projectMenuBusItems({
    revision: REV,
    items: [
      {
        path: "patches/demo-ro/patch.toml",
        menu: "19-96",
        title: "DEMO RO",
        kind: "int",
        default: 42,
        min: 0,
        max: 255,
        step: 1,
        unit: "ms",
        read_only: true,
        summary: "Read-only 3-digit integer setting.",
      },
      {
        path: "patches/demo-bool/patch.toml",
        menu: "19-01",
        title: "DEMO BOOL",
        kind: "bool",
        default: 0,
        summary: "Boolean toggle.",
      },
      {
        path: "patches/demo-enum/patch.toml",
        menu: "19-04",
        title: "DEMO ENUM",
        kind: "enum",
        default: 1,
        vfo_refresh: true,
        summary: "Enum selector.",
        options: [
          { value: 0, label: "OFF", description: "Disabled." },
          { value: 1, label: "15 SEC", description: "Fifteen seconds." },
        ],
      },
      {
        path: "patches/demo-cb/patch.toml",
        menu: "19-12",
        title: "DEMO CB",
        kind: "callback",
        default: 10,
        min: 0,
        max: 50,
        step: 5,
        summary: "Custom callback with 2-digit CAT.",
      },
    ],
  });

  // Sorted ascending by slot
  assert.deepEqual(
    doc.items.map((i) => [i.menu, i.slot, i.cat, i.catWidth, i.modId]),
    [
      ["19-01", 0, "EX1901", 1, "demo-bool"],
      ["19-04", 3, "EX1904", 1, "demo-enum"],
      ["19-12", 11, "EX1912", 2, "demo-cb"],
      ["19-96", 95, "EX1996", 3, "demo-ro"],
    ]
  );
  // bool gets canonical OFF/ON options automatically
  assert.deepEqual(doc.items[0].options, [
    { value: 0, label: "OFF" },
    { value: 1, label: "ON" },
  ]);
  assert.equal(doc.items[1].vfoRefresh, true);
  assert.equal(doc.items[3].readOnly, true);
  assert.equal(doc.items[3].unit, "ms");
  // Binary-only descriptor symbol must never leak into projected JSON
  assert.equal("descriptor" in (doc.items[0] as unknown as Record<string, unknown>), false);
});

test("projectMenuBusItems allows empty items array and rejects malformed declarations", () => {
  const empty = projectMenuBusItems({ revision: REV, items: [] });
  assert.deepEqual(empty, { revision: REV, items: [] });

  assert.throws(() =>
    projectMenuBusItems({
      revision: REV,
      items: [
        { path: "patches/a/patch.toml", menu: "19-00", title: "BAD", kind: "bool", default: 0, summary: "x" },
      ],
    })
  );
  assert.throws(() =>
    projectMenuBusItems({
      revision: REV,
      items: [
        { path: "patches/a/patch.toml", menu: "19-97", title: "BAD", kind: "bool", default: 0, summary: "x" },
      ],
    })
  );
  assert.throws(() =>
    projectMenuBusItems({
      revision: REV,
      items: [
        { path: "patches/a/patch.toml", menu: "19-01", title: "ONE", kind: "bool", default: 0, summary: "x" },
        { path: "patches/b/patch.toml", menu: "19-01", title: "DUP", kind: "bool", default: 0, summary: "y" },
      ],
    }),
    /duplicate menu_items entry/
  );
  assert.throws(() =>
    projectMenuBusItems({
      revision: REV,
      items: [
        { path: "patches/a/patch.toml", menu: "19-01", title: "1234567890123456", kind: "bool", default: 0, summary: "x" },
      ],
    }),
    /1\.\.15 printable ASCII/
  );
  assert.throws(() =>
    projectMenuBusItems({
      revision: REV,
      items: [
        {
          path: "patches/a/patch.toml",
          menu: "19-01",
          title: "INT OPT",
          kind: "int",
          default: 1,
          min: 0,
          max: 5,
          summary: "x",
          options: [{ value: 0, label: "ZERO" }],
        },
      ],
    }),
    /int items cannot declare options/
  );
});

test("committed data/configuration/menu-bus-items.json validates and matches site/.check/menu_bus_data.js", () => {
  const doc = loadMenuBusItems(MENU_BUS_ITEMS_JSON_PATH);
  assert.match(doc.revision, /^[0-9a-f]{40}$/);
  assert(doc.items.length >= 4, "expected Wave 1+ Menu Bus items in committed projection");
  const rendered = renderMenuBusDataModule(doc);
  assert.equal(readFileSync(join(repo, "site/.check/menu_bus_data.js"), "utf8"), rendered);
});
