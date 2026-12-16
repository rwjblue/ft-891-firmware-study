import assert from "node:assert/strict";
import { test } from "node:test";

type Action = { type: string; id: string; label: string };
const { actions, keyOf }: { actions: Action[]; keyOf: (action: Action) => string } = await import(
  new URL("../site/.check/preset_model.js", import.meta.url).href
);
const { actionInfo, searchActions }: {
  actionInfo: (action: Pick<Action, "type" | "id">) => { category: string; description: string };
  searchActions: (actions: readonly Action[], query: string) => Action[];
} = await import(new URL("../site/.check/preset_search.js", import.meta.url).href);

const keys = (query: string) => searchActions(actions, query).map(keyOf);
const get = (key: string) => {
  const action = actions.find(action => keyOf(action) === key);
  assert(action, key);
  return action;
};

test("preset_search ranks operator terms, partial words and misspellings", () => {
  for (const query of ["cw pwr", "cw powr", "CW PoWr", "CW power"]) {
    assert.deepEqual(keys(query).slice(0, 2), ["menu:16-03", "menu:16-06"], query);
  }
  for (const [query, first] of [
    ["fil wid", "function:WIDTH"], ["bandwidth", "function:WIDTH"], ["wdh", "function:WIDTH"],
    ["widht", "function:WIDTH"], ["noise reduc", "function:DNR"], ["key spd", "function:SPEED"],
  ]) assert.equal(keys(query)[0], first, query);
});

test("preset_search recognizes menu numbers, bands and panel abbreviations", () => {
  for (const query of ["1603", "16-03", "16.03", "16 03"]) assert.deepEqual(keys(query), ["menu:16-03"], query);
  assert.deepEqual(keys("160").slice(0, 3), ["menu:16-01", "menu:16-02", "menu:16-03"]);
  assert(keys("ignition").includes("function:NOISEBLANKER"));
  const sixMeters = ["menu:09-05", "menu:16-04", "menu:16-05", "menu:16-06"];
  for (const query of ["6m", "6 m", "50mhz"]) assert.deepEqual(keys(query), sixMeters, query);
  assert.deepEqual(keys("6m cw pwr"), ["menu:16-06"]);
  for (const [query, first] of [
    ["bw", "function:WIDTH"], ["nb", "function:NOISEBLANKER"], ["tnr", "function:TUNER"],
    ["wpm", "function:SPEED"], ["bki", "function:BREAKIN"], ["T/D", "function:TONEDCS"],
    ["td", "function:TONEDCS"], ["rit", "menu:05-18"], ["noiseblanker", "function:NOISEBLANKER"],
  ]) assert.equal(keys(query)[0], first, query);
  for (const query of ["zzzzqq", "cw quasar", "1699", "7m"]) assert.deepEqual(keys(query), [], query);
});

test("preset_search preserves input order and object identity without adding ineligible choices", () => {
  const grid = get("page:MODS"), sweep = get("tool:SWEEP"), tune = get("tool:QTUNE");
  const eligible = Object.freeze([sweep, grid, tune]);
  for (const query of ["", " \t\n "]) {
    const all = searchActions(eligible, query);
    assert.deepEqual(all, eligible);
    all.forEach((action, i) => assert.strictEqual(action, eligible[i]));
  }
  assert.strictEqual(searchActions(eligible, "quick tune")[0], tune);
  assert.strictEqual(searchActions(eligible, "swr sweep")[0], sweep);
  assert.strictEqual(searchActions(eligible, "mods grid")[0], grid);
  assert.deepEqual(searchActions(eligible, "swr plot"), []);
  assert.deepEqual(searchActions([], "CW power"), []);
});

test("preset_search supplies specific metadata for every preset_model action", () => {
  const descriptions = new Set<string>();
  for (const action of actions) {
    const { category, description } = actionInfo(action);
    assert(category.trim(), keyOf(action));
    assert(description.trim(), keyOf(action));
    assert(!descriptions.has(description), `${keyOf(action)} repeats another description`);
    descriptions.add(description);
  }
  const { category, description } = actionInfo({ type: "menu", id: "16-03" });
  assert.equal(category, "Transmit");
  assert.match(description, /power.*CW.*HF/);
  assert.match(actionInfo(get("function:WIDTH")).description, /receive passband/);
  assert.match(actionInfo(get("page:MODS")).description, /without starting/);
  for (const key of ["tool:QTUNE", "tool:SWEEP", "function:MOX", "function:VOX", "function:PLAYBACKTX", "function:BREAKIN"]) {
    assert.match(actionInfo(get(key)).description, /\btransmit(?:ter)?\b/i, key);
  }
});
