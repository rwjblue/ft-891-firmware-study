import assert from "node:assert/strict";
import { test } from "node:test";

const { readPreset, serializePreset, withMenuSetting } = await import(new URL("../site/.check/preset_file.js", import.meta.url).href);
const { destinations, setBinding } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);
const { VersionError } = await import(new URL("../site/.check/preset_json.js", import.meta.url).href);
const schema = (version: number) => `https://ft891.n1rwj.com/schemas/ft-891-preset-v${version}.json`;
const v1 = { protocolVersion: 1, radio: "FT-891", name: "Portable example 📻" };
const v2 = { ...v1, protocolVersion: 2, $schema: schema(2) };
const favorite = { type: "menu", id: "16-03" };
const buttons = { favorites: { B: favorite } };
const menuSettings = { "04-01": "ELEKEY-B", "07-07": "AUTO", "11-07": "USB", "16-03": 10 };
const parse = (value: unknown) => readPreset(Buffer.from(JSON.stringify(value)));
const roundTrip = (value: unknown) => readPreset(Buffer.from(serializePreset(value)));

test("preset_file round-trips menu-only, nested buttons-only and mixed v2 without filling sparse selections", () => {
  for (const configuration of [{ menuSettings }, { buttons }, { buttons, menuSettings }]) {
    const document = { ...v2, configuration };
    assert.deepEqual(parse(document), document);
    assert.deepEqual(roundTrip(parse(document)), document);
    assert.deepEqual(roundTrip({ ...document, $schema: undefined }), document);
  }
  const file = { ...v2, configuration: { buttons, menuSettings } };
  const key = destinations.find(({ id }: { id: string }) => id === "FAV,B");
  assert.deepEqual(roundTrip(setBinding(file, key, "")), { ...v2, configuration: { menuSettings } });
  const withoutPower = withMenuSetting(file, "16-03", undefined);
  assert.deepEqual(roundTrip(withoutPower), { ...v2, configuration: { buttons, menuSettings: { "04-01": "ELEKEY-B", "07-07": "AUTO", "11-07": "USB" } } });
  assert.deepEqual(roundTrip(withMenuSetting({ ...v2, configuration: { buttons, menuSettings: { "16-03": 10 } } }, "16-03", undefined)),
    { ...v2, configuration: { buttons } });
  assert.deepEqual(file.configuration, { buttons, menuSettings });
});

test("portable v2 import/export stores semantic menu values without their EX encoding", () => {
  const file = { ...v2, configuration: { menuSettings: {
    "04-03": "3.0", "04-04": 270, "05-13": -10, "06-03": 700, "07-10": "2 ms",
    "08-04": 0, "13-02": "37.5 kHz", "15-04": 700, "16-05": 40, "16-23": "DISABLE",
  } } };
  assert.deepEqual(roundTrip(parse(file)), file);
});

test("including a value preserves v1 buttons, but never migrates plain MULTI or loses it on v1 re-export", () => {
  const legacy = { ...v1, configuration: { ...buttons, multi: { NORMAL: favorite, SHIFT: favorite } } };
  assert.deepEqual(parse(legacy), legacy);
  assert.deepEqual(roundTrip(legacy), { ...legacy, $schema: schema(1) });
  assert.throws(() => withMenuSetting(legacy, "16-03", 10), /Plain MULTI/);
  assert.deepEqual(roundTrip(withMenuSetting({ ...v1, $schema: schema(1), configuration: buttons }, "16-03", 10)), {
    ...v2, configuration: { buttons, menuSettings: { "16-03": 10 } },
  });
});

test("strict v2 input gates version before selecting a local validator or interpreting configuration", () => {
  const file = { ...v2, configuration: { buttons } };
  const raw = JSON.stringify(file);
  for (const protocolVersion of [undefined, 0, 3, 2.1, "2", true, null]) {
    assert.throws(() => parse({ ...file, protocolVersion, $schema: false, configuration: null }), VersionError);
  }
  for (const literal of ["2.0", "2e0"]) {
    assert.deepEqual(readPreset(Buffer.from(raw.replace('"protocolVersion":2', `"protocolVersion":${literal}`))), file);
  }
  for (const $schema of [undefined, schema(1), schema(2) + "#", "https://example.com/schema", null]) {
    assert.throws(() => parse({ ...file, $schema }), /Invalid FT-891 v2 preset/);
  }
  assert.throws(() => parse({ ...v1, $schema: schema(2), configuration: buttons }), /Invalid FT-891 v1 preset/);
  const padded = Buffer.concat([Buffer.from(raw), Buffer.alloc(16384 - Buffer.byteLength(raw), 32)]);
  assert.deepEqual(readPreset(padded), file);
  assert.throws(() => readPreset(Buffer.concat([padded, Buffer.of(32)])), /oversized/);
  assert.throws(() => readPreset(Buffer.of(255)), TypeError);
  for (const invalid of ["\ufeff" + raw, raw + "{}", raw + "/* comment */", raw.replace('"name":', '"\\u006eame":"shadowed","name":'),
    raw.replace('"id":', '"\\u0069d":"16-03","id":'), raw.replace("📻", "\\ud800"), '{"protocolVersion":3,']) {
    assert.throws(() => readPreset(Buffer.from(invalid)), SyntaxError);
  }
});

test("one invalid menu row or button bank rejects the entire portable preset", () => {
  const file = { ...v2, configuration: { buttons, menuSettings } };
  for (const [id, value] of [["99-99", 1], ["01-01", 1], ["05-06", 1], ["05-07", 1], ["05-08", 1], ["05-17", 1],
    ["17-01", "ALL"], ["18-01", "1.10"], ["18-02", "1.10"], ["18-03", "1.01"], ["04-01", "elekey-b"], ["07-07", 2],
    ["04-04", 241], ["05-13", "-10"], ["06-03", 1], ["07-10", 1], ["08-04", 5], ["13-02", "00"],
    ["16-03", "10"], ["16-03", "10 W"], ["16-03", 4], ["16-03", 101], ["16-05", 41]]) {
    assert.throws(() => parse({ ...file, configuration: { buttons, menuSettings: { ...menuSettings, [String(id)]: value } } }),
      new RegExp(`Menu ${id}`));
  }
  for (const [id, value] of [["16-03", null], ["16-03", 10.5], ["16-03\n", 10], ["07-07", "AUTO\u2028"]]) {
    assert.throws(() => parse({ ...file, configuration: { buttons, menuSettings: { ...menuSettings, [String(id)]: value } } }), /Invalid FT-891 v2 preset/);
  }
  for (const id of ["MOX", "TXW", "ATASUP", "ATASDOWN"]) {
    assert.throws(() => parse({ ...file, configuration: { buttons: { favorites: { B: { type: "function", id } } }, menuSettings } }), /key release/);
  }
  for (const invalid of [{}, { buttons: {} }, { buttons, menuSettings: {} }, { ...buttons, menuSettings },
    { buttons: { multi: { NORMAL: favorite } }, menuSettings }, { buttons: { plain: { A: favorite }, pages: { P1B: favorite } } }]) {
    assert.throws(() => parse({ ...v2, configuration: invalid }), /Invalid FT-891 v2 preset/);
  }
  // Excluded stored rows remain legal where the shortcut v1 catalog allows them.
  assert.deepEqual(parse({ ...v2, configuration: { buttons: { favorites: { A: { type: "menu", id: "05-06" } } } } }).configuration.buttons,
    { favorites: { A: { type: "menu", id: "05-06" } } });
});

test("portable v2 presets round-trip mod-extended menu values while explicit stock modIds stays strict", () => {
  const extended = {
    ...v2,
    configuration: {
      menuSettings: {
        "02-03": 0,
        "14-01": "AUTO",
        "14-02": "10 Hz / 1 kHz",
        "14-03": "50 Hz",
        "14-05": "100 Hz",
      },
    },
  };
  assert.deepEqual(roundTrip(parse(extended)), extended);
  // Explicitly scoping readPreset to stock firmware (modIds: []) still rejects mod-extended values.
  assert.throws(() => readPreset(Buffer.from(JSON.stringify(extended)), [2], { modIds: [] }), /Invalid value for Menu/);
  assert.throws(() => parse({ ...v2, configuration: { menuSettings: { "02-01": 0 } } }), /Invalid value for Menu 02-01/);
});

test("portable v2 presets round-trip Group 19 MODS menu values without schema changes and stay strict on stock", () => {
  const group19 = {
    ...v2,
    configuration: {
      buttons: { favorites: { A: { type: "menu", id: "19-05" } } },
      menuSettings: {
        "19-02": "ON",
        "19-04": "60 SEC",
        "19-05": "UP-DN",
        "19-11": 8,
        "19-18": "10s",
        "19-19": "INF",
      },
    },
  };
  assert.deepEqual(roundTrip(parse(group19)), group19);
  assert.deepEqual(
    readPreset(Buffer.from(JSON.stringify(group19)), [2], {
      modIds: ["swr-tone", "eco-dim", "band-key", "quick-tune", "voice-memory-repeat"],
    }),
    group19,
  );
  assert.throws(() => readPreset(Buffer.from(JSON.stringify(group19)), [2], { modIds: [] }), /Invalid value for Menu 19-02/);
  assert.throws(() => parse({ ...v2, configuration: { menuSettings: { "19-11": 4 } } }), /Invalid value for Menu 19-11/);
  assert.throws(() => parse({ ...v2, configuration: { menuSettings: { "19-05": "BOGUS" } } }), /Invalid value for Menu 19-05/);
});
