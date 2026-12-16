import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const fixtures = "data/configuration/v1";
const vectors = JSON.parse(read(`${fixtures}/vectors.json`).toString());
const sample = read(`${fixtures}/${vectors.exchange.preset}`);
const { actions, describe, readPreset, serializePreset, setFavorite, panelStep } = await import(
  new URL("../site/.check/preset_model.js", import.meta.url).href
);
const { VersionError } = await import(new URL("../site/.check/preset_json.js", import.meta.url).href);
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const roundTrip = (preset: unknown) => readPreset(Buffer.from(serializePreset(preset)));

test("offline v1 conformance inputs are pinned to #552 (74e7f6ae43f3d5d3b197432273822bd266babcce)", () => {
  for (const [path, digest] of [
    [`${fixtures}/actions.toml`, "844a514e37bfb378994129d30906ce547b45240275450f26657b508cc50f5cbb"],
    [`${fixtures}/cw-power.json`, "0f4875962eb383af55464c9ce0ec7e206e508c9e154fe11b7d4671f8f25855b3"],
    [`${fixtures}/vectors.json`, "da588e435571a36e9171cb1dc84f6d92a9406f6046de8c016ab7ee717f8e8c0a"],
    ["site/.check/preset_json.js", "87bbcfbd9da4f303690fe5fd5a469accdb2ffde508dc2f992a579fd2b30b1f17"],
    ["site/.check/schemas/ft-891-preset-v1.json", "21eb6c9c09776c0b9175ba28b0c8d9d8302b9cdbc4461ee97abe0c2d53859e2f"],
  ]) assert.equal(hash("sha256", read(path)), digest, path);
});

test("the shipped reader and validator round-trip the shared files and stop at the envelope for future versions", () => {
  for (const [expected, raw] of vectors.presets) {
    const parse = () => readPreset(Buffer.from(raw));
    if (expected === "OK") assert.deepEqual(roundTrip(parse()), JSON.parse(raw));
    else if (expected === "VERSION") assert.throws(parse, VersionError);
    else {
      assert.equal(expected, "FORMAT");
      assert.throws(parse, (error: unknown) => !(error instanceof VersionError), raw);
    }
  }
  for (const [bank, slot, type, id] of vectors.bindings) {
    const preset = { ...readPreset(sample), configuration: { [bank]: { [slot]: { type, id } } } };
    assert.deepEqual(roundTrip(preset), preset);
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
  assert.deepEqual(roundTrip(setFavorite(empty, "B", "menu:16-03")), JSON.parse(sample.toString()));
  assert.deepEqual(cw, JSON.parse(sample.toString()));
  const extra = {
    $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json", ...cw, name: "📻".repeat(80),
    configuration: { ...vectors.blocked.configuration, multi: { SHIFT: { type: "menu", id: "16-01" } } },
  };
  const changed = setFavorite(readPreset(bytes(extra)), "C", "function:TONEDCS");
  assert.deepEqual(roundTrip(setFavorite(changed, "C", "")), extra);
  assert.throws(() => serializePreset({ ...extra, name: extra.name + "x" }));
  assert.match(panelStep("B", cw.configuration.favorites.B), /16-03 .*browse, not edit.*Hold B alone.*each click saves/);
  assert.match(panelStep("C", changed.configuration.favorites.C), /F-LIST.*T\/D.*hold F and tap C/);
  assert.match(panelStep("A", { type: "menu", id: "01-01" }), /highlights the row/);
});

test("the picker resolves all stock IDs, rejects four Favorites and never offers synthetic actions", () => {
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
  assert.equal(seen.size, 159 + 43 + 4);
  assert.equal(eligible, 159 + 39);
  assert.match(describe({ type: "tool", id: "PROFL" }).label, /grid only/);
  assert.match(describe({ type: "tool", id: "QTUNE" }).label, /can transmit.*example only/);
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
