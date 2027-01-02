import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { presetActions } from "../tools/preset-actions.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const fixtures = "data/configuration/v1";
const vectors = JSON.parse(read(`${fixtures}/vectors.json`).toString());
const sample = read(`${fixtures}/${vectors.exchange.preset}`);
const { actions, describe, setBinding, destinations, offered, panelStep } = await import(
  new URL("../site/.check/preset_model.js", import.meta.url).href
);
const { MENU_BUS_ITEMS } = await import(new URL("../site/.check/menu_bus_data.js", import.meta.url).href);
const { readPreset, serializePreset } = await import(new URL("../site/.check/preset_file.js", import.meta.url).href);
const { VersionError } = await import(new URL("../site/.check/preset_json.js", import.meta.url).href);
const schemaV1 = "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json";
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const roundTrip = (preset: unknown) => readPreset(Buffer.from(serializePreset(preset)));

const destination = (id: string) => destinations.find((key: { id: string }) => key.id === id);
const setFavorite = (preset: unknown, slot: string, key: string) => setBinding(preset, destination(`FAV,${slot}`), key);

test("offline v1 conformance inputs are pinned to #552 (74e7f6ae43f3d5d3b197432273822bd266babcce)", () => {
  for (const [path, digest] of [
    [`${fixtures}/actions.toml`, "844a514e37bfb378994129d30906ce547b45240275450f26657b508cc50f5cbb"],
    [`${fixtures}/cw-power.json`, "0f4875962eb383af55464c9ce0ec7e206e508c9e154fe11b7d4671f8f25855b3"],
    [`${fixtures}/vectors.json`, "da588e435571a36e9171cb1dc84f6d92a9406f6046de8c016ab7ee717f8e8c0a"],
    ["site/.check/schemas/ft-891-preset-v1.json", "21eb6c9c09776c0b9175ba28b0c8d9d8302b9cdbc4461ee97abe0c2d53859e2f"],
  ]) assert.equal(hash("sha256", read(path)), digest, path);
});

test("the shipped reader and validator round-trip the shared files and stop at the envelope for future versions", () => {
  for (const [expected, raw] of vectors.presets) {
    const parse = () => readPreset(Buffer.from(raw), [1]);
    if (expected === "OK") {
      assert.deepEqual(parse(), JSON.parse(raw));
      assert.deepEqual(roundTrip(parse()), { $schema: schemaV1, ...JSON.parse(raw) });
    }
    else if (expected === "VERSION") assert.throws(parse, VersionError);
    else {
      assert.equal(expected, "FORMAT");
      assert.throws(parse, (error: unknown) => !(error instanceof VersionError), raw);
    }
  }
  for (const [bank, slot, type, id] of vectors.bindings) {
    const preset = { ...readPreset(sample), configuration: { [bank]: { [slot]: { type, id } } } };
    assert.deepEqual(roundTrip(preset), { $schema: schemaV1, ...preset });
  }
  const padded = Buffer.from(sample.toString().padEnd(16384));
  assert.deepEqual(readPreset(padded), readPreset(sample));
  for (const bad of [Buffer.concat([padded, Buffer.of(32)]), Buffer.concat([Buffer.from("\ufeff"), sample]), Buffer.of(255)]) {
    assert.throws(() => readPreset(bad));
  }
});

test("F+B is only a shortcut, and omitting it never wipes a different bank or schema hint", () => {
  const cw = readPreset(sample);
  const empty = setFavorite(cw, "B", "");
  assert.deepEqual(empty.configuration, {});
  assert.throws(() => serializePreset(empty));
  assert.deepEqual(roundTrip(setFavorite(empty, "B", "menu:16-03")), { $schema: schemaV1, ...JSON.parse(sample.toString()) });
  assert.deepEqual(cw, JSON.parse(sample.toString()));
  const extra = {
    $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json", ...cw, name: "📻".repeat(80),
    configuration: { ...vectors.blocked.configuration, multi: { SHIFT: { type: "menu", id: "16-01" } } },
  };
  const changed = setFavorite(readPreset(bytes(extra)), "C", "function:TONEDCS");
  assert.deepEqual(roundTrip(setFavorite(changed, "C", "")), extra);
  assert.throws(() => serializePreset({ ...extra, name: extra.name + "x" }));
  assert.match(panelStep(destination("FAV,B"), cw.configuration.favorites.B), /16-03 .*browse, not edit.*Hold B alone.*each click saves/);
  assert.match(panelStep(destination("FAV,C"), changed.configuration.favorites.C), /F-LIST.*T\/D.*hold F and tap C/);
  assert.match(panelStep(destination("FAV,A"), { type: "menu", id: "01-01" }), /highlights the row/);
});

test("the picker resolves all stock IDs, rejects four Favorites and never offers MODS offline", () => {
  assert.equal(describe({ type: "menu", id: "16-14" }).label, "Data rear input gain");
  let eligible = 0;
  const cw = readPreset(sample);
  const excluded = new Set(["MOX", "TXW", "ATASUP", "ATASDOWN"]);
  const seen = new Set();
  for (const { type, id, label } of actions) {
    assert(label && !label.includes("undefined"), id);
    const key = `${type}:${id}`;
    assert(!seen.has(key));
    seen.add(key);
    const action = { type, id };
    if (excluded.has(id)) {
      assert.throws(() => readPreset(bytes({ ...cw, configuration: { favorites: { A: action } } })), /key release/);
      assert.doesNotThrow(() => readPreset(bytes({ ...cw, configuration: { plain: { A: action } } })));
    }
    if (excluded.has(id) || ["page", "tool"].includes(type)) {
      assert.throws(() => setFavorite(cw, "A", key), /Unavailable/);
    } else {
      const preset = roundTrip(setFavorite(cw, "A", key));
      assert.deepEqual(preset.configuration.favorites, { ...cw.configuration.favorites, A: action });
      eligible++;
    }
  }
  assert.equal(seen.size, 159 + MENU_BUS_ITEMS.length + 43 + 12);
  assert.equal(eligible, 159 + MENU_BUS_ITEMS.length + 39);
  assert.equal(describe({ type: "menu", id: "19-05" }).label, "BAND KEY");
  assert.equal(describe({ type: "menu", id: "19-31" }).label, "RX EQ");
  assert.match(describe({ type: "tool", id: "EQ" }).label, /parametric equalizer/i);
  assert.match(panelStep(destination("FAV,A"), { type: "menu", id: "19-05" }), /19-05 \(BAND KEY\).*live control/);
  for (const id of ["QTUNE", "SWEEP", "WSPR", "SMAT"]) assert.match(describe({ type: "tool", id }).label, /can transmit/);
  const plot = { ...cw, configuration: { pages: { P1B: { type: "tool", id: "PLOT" } } } };
  assert.deepEqual(roundTrip(plot), { $schema: schemaV1, ...plot });
});

test("the browser ships only the reviewed manifest projection, not the synthetic list", async () => {
  const snapshot = read("data/configuration/mods-actions.json");
  assert.equal(hash("sha256", snapshot), "f031016747f151164faa98f5f25b80aa1b145d921c1bab5a9b3eb064a4a52bd1");
  const { revision, actions } = JSON.parse(snapshot.toString());
  const { registry } = await import(new URL("../site/.check/preset_data.js", import.meta.url).href);
  assert.deepEqual(registry.actions, actions);
  assert.equal(registry.revision, revision);
  const pageAction = actions.find((a: { type: string }) => a.type === "page");
  const entry = { ...pageAction, label: "GRID", callback: "unused" };
  const result = presetActions({ revision, actions: [entry, { ...entry, type: "tool" }] });
  assert.deepEqual(result.actions[0], { ...pageAction, label: "GRID" });
  for (const change of [{}, { id: "lower" }, { id: "A".repeat(19) }, { type: "menu" },
    { id: "SECOND", assignable: undefined }, { id: "SECOND", assignable: "yes" }]) {
    assert.throws(() => presetActions({ revision, actions: [entry, { ...entry, ...change }] }));
  }
});

test("an invalid second bank, action or field rejects the entire document", () => {
  const cw = readPreset(sample);
  const plain = { A: { type: "function", id: "WIDTH" } };
  for (const extra of [
    { radio: "FT-991" }, { name: "" }, { $schema: "https://example.org" }, { value: 5 },
    ...[
      { plain, modes: { CWA: plain.A } }, { plain, pages: { P2A: plain.A } }, { multi: {} }, { pages: { P2D: plain.A } },
      { extra: plain }, { plain: { C: null } }, { plain: { B: { ...plain.A, value: 10 } } },
      ...["menu:00-01", "menu:16-24", "function:WDH", "function:CLAR", "tool:NEW", "page:QTUNE"].map(key => {
        const [type, id] = key.split(":");
        return { plain: { A: { type, id } } };
      }),
    ].map(other => ({ configuration: { ...cw.configuration, ...other } })),
  ]) assert.throws(() => readPreset(bytes({ ...cw, ...extra })), JSON.stringify(extra));
});

test("schema slot order is the v1 mask order, not alphabetic write order", () => {
  const expected = {
    FAV: "A B C", KEYS: "A B C", PAGES: "P1A P1B P1C P2A P2B P2C",
    MODEKEYS: "SSBA SSBB SSBC CWA CWB CWC DATAA DATAB DATAC FMA FMB FMC", MULTI: "NORMAL SHIFT",
  };
  assert.equal(destinations.length, 26);
  for (const [resource, slots] of Object.entries(expected)) {
    slots.split(" ").forEach((slot, bit) => assert.equal(destination(`${resource},${slot}`).bit, bit));
  }
});

test("panel choices are narrower than the files we preserve", () => {
  const empty = { ...readPreset(sample), configuration: {} };
  const adjustable = "PROCESSOR MONITOR NOISEBLANKER SHIFT WIDTH NOTCH METER AGC DNR CONTOUR SPEED APF PITCH TONEDCS CTCSS DCS REPEATERSHIFT".split(" ");
  for (const action of actions) {
    const { type, id } = action;
    const fn = type === "function";
    assert.equal(offered("plain", action), fn);
    assert.equal(offered("modes", action), fn);
    assert.equal(offered("pages", action), fn || type === "menu");
    assert.equal(offered("multi", action), fn ? adjustable.includes(id) : type === "menu" && !/^(17|18|19)-/.test(id), id);
    assert.equal(offered("multi", action, false, "SHIFT"), (fn || type === "menu") && !action.excluded, id);
  }
  for (const [target, type, id] of [["KEYS,A", "menu", "16-03"], ["MODEKEYS,CWC", "menu", "11-07"],
    ["MULTI,NORMAL", "function", "TUNER"], ["MULTI,NORMAL", "menu", "17-01"], ["MULTI,SHIFT", "function", "MOX"], ["PAGES,P1A", "tool", "QTUNE"]]) {
    const key = destination(target);
    const imported = { ...empty, configuration: { [key.bank]: { [key.slot]: { type, id } } } };
    assert.deepEqual(roundTrip(imported), { $schema: schemaV1, ...imported });
    assert.throws(() => setBinding(empty, key, `${type}:${id}`), /Unavailable/);
    const step = panelStep(key, { type, id });
    assert.match(step, /Outside/);
    assert.ok(!step.includes(`${id} · ${id}`), `doubled prefix: ${step}`);
    assert.deepEqual(setBinding(imported, key, ""), empty);
  }
  for (const [type, id] of [["function", "TUNER"], ["function", "VOX"], ["menu", "18-03"]]) {
    const key = destination("MULTI,SHIFT");
    const updated = setBinding(empty, key, `${type}:${id}`);
    assert.deepEqual(updated.configuration.multi, { SHIFT: { type, id } });
    assert.match(panelStep(key, { type, id }), /With Shift MULTI:.*Hold F and promptly push MULTI/);
  }
  assert.match(panelStep(destination("PAGES,P2A"), { type: "page", id: "MODS" }, true), /tap CLAR to target the grid.*hold A alone/);
  assert.match(panelStep(destination("MODEKEYS,CWB"), { type: "tool", id: "QTUNE" }, true), /CW.*highlight QTUNE.*hold B alone/);
  assert.match(panelStep(destination("MODEKEYS,SSBB"), { type: "tool", id: "PWR" }, true), /SSB.*highlight PWR.*hold B alone/);
  assert.match(panelStep(destination("PAGES,P2C"), { type: "tool", id: "ECO" }, true), /P2.*highlight ECO.*hold C alone/);
  assert.match(panelStep(destination("FAV,B"), { type: "tool", id: "PWR" }), /highlight PWR.*hold F and tap B/);
  assert.match(panelStep(destination("MULTI,SHIFT"), { type: "tool", id: "PWR" }), /highlight PWR.*hold F and promptly push MULTI/);
});

test("only P2 shares a preset with modes; conflicts never remove or translate another binding", () => {
  const cw = readPreset(sample);
  const multi = setBinding(setBinding(cw, destination("MULTI,NORMAL"), "function:WIDTH"), destination("MULTI,SHIFT"), "menu:16-01");
  const p2 = setBinding(multi, destination("PAGES,P2C"), "menu:18-03");
  const hybrid = setBinding(p2, destination("MODEKEYS,DATAA"), "function:ATASUP");
  assert.equal(roundTrip(hybrid).configuration.modes.DATAA.id, "ATASUP");
  for (const id of ["PAGES,P1B", "KEYS,B"]) assert.throws(() => setBinding(hybrid, destination(id), "function:WIDTH"));
  assert.deepEqual(setBinding(hybrid, destination("MODEKEYS,DATAA"), ""), p2);
  const plain = setBinding(multi, destination("KEYS,C"), "function:MOX");
  for (const id of ["PAGES,P2A", "MODEKEYS,FMC"]) assert.throws(() => setBinding(plain, destination(id), "function:WIDTH"));
  assert.deepEqual(setBinding(plain, destination("KEYS,C"), ""), multi);
  assert.match(panelStep(destination("PAGES,P2C"), p2.configuration.pages.P2C), /P2.*Tap C briefly.*tap C again/);
  assert.match(panelStep(destination("MULTI,SHIFT"), multi.configuration.multi.SHIFT), /Shift MULTI.*push MULTI/);
  // Hybrid softkey-pages 2.0 allows Menu shortcuts on all 12 MODEKEYS slots.
  assert.equal(offered("modes", { type: "menu", id: "16-03" }, true), true);
  assert.equal(offered("modes", { type: "menu", id: "16-03" }, false), false);
  const hybridMenu = setBinding(p2, destination("MODEKEYS,CWB"), "menu:16-03", undefined, true);
  assert.equal(roundTrip(hybridMenu).configuration.modes.CWB.id, "16-03");
  assert.match(panelStep(destination("MODEKEYS,CWB"), hybridMenu.configuration.modes.CWB, true), /Soft-key pages 2\.0.*CW.*Tap B briefly.*tap B again/);
});
