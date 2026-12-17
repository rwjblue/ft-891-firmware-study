import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";

const { menuRegistry }: typeof import("../site/web/preset_menu_registry.js") =
  await import(new URL("../site/.check/preset_menu_registry.js", import.meta.url).href);

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const schemaPath = (version: number) => `schemas/ft-891-preset-v${version}.json`;
const schemaURL = (version: number) => `https://ft891.n1rwj.com/${schemaPath(version)}`;
const [v1, v2] = [1, 2].map(version => JSON.parse(read(`site/.check/${schemaPath(version)}`)));
const ajv = new Ajv2020({ strict: true, ownProperties: true });
const validateV1: (data: unknown) => boolean = ajv.compile(v1);
const validateV2: (data: unknown) => boolean = ajv.compile(v2);
const shared = { radio: "FT-891", name: "Schema fixture" };
const v1Envelope = { ...shared, $schema: schemaURL(1), protocolVersion: 1 };
const v2Envelope = { ...shared, $schema: schemaURL(2), protocolVersion: 2 };
const menuAction = { type: "menu", id: "16-03" };
const widthAction = { type: "function", id: "WIDTH" };
const favorites = { B: menuAction };
const buttonOnly = { ...v2Envelope, configuration: { buttons: { favorites } } };

// Test the documented semantic gate after schema validation; this isn't a reader or a CAT decoder.
function validateMenuSettings(settings: Record<string, unknown> = {}): boolean {
  return Object.entries(settings).every(([id, value]) => {
    const row = menuRegistry[id];
    if (row?.status !== "read-candidate" || !row.value) return false;
    const spec = row.value;
    if (spec.type === "enum") return typeof value === "string" && spec.options.includes(value);
    return spec.type === "integer" && typeof value === "number" && Number.isInteger(value)
      && value >= spec.min && value <= spec.max && (value - spec.min) % spec.step === 0;
  });
}

function documentedPresets(doc: string) {
  return [...read(`docs/${doc}`).matchAll(/^~~~json\n([\s\S]*?)\n~~~$/gm)].map(([, json]) => JSON.parse(json));
}

// The website's build copies these same approved paths for both offline and Pages builds.
test("the built site serves exact schema bytes at both versioned IDs", () => {
  for (const version of [1, 2]) {
    const path = schemaPath(version);
    const staged = read(`site/.check/${path}`);
    assert.equal(staged, read(`site/web/${path}`), path);
    const schema = JSON.parse(staged);
    assert.equal(schema.$id, schemaURL(version));
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  }
});

test("documented presets use canonical URLs and distinguish structural from semantic rejection", () => {
  const legacy = documentedPresets("configuration-presets.md");
  assert.equal(legacy.length, 2);
  for (const example of legacy) {
    assert.equal(example.$schema, schemaURL(1));
    assert(validateV1(example), example.name);
  }

  const examples = documentedPresets("configuration-presets-v2.md");
  assert.deepEqual(examples.map(example => Object.keys(example.configuration).sort()), [
    ["buttons"], ["menuSettings"], ["buttons", "menuSettings"], ["menuSettings"], ["buttons", "menuSettings"],
  ]);
  const expectedChecks = [[true, true], [true, true], [true, true], [false, null], [true, false]];
  for (const [index, example] of examples.entries()) {
    assert.equal(example.$schema, schemaURL(2));
    const structural = validateV2(example);
    const semantic = structural ? validateMenuSettings(example.configuration.menuSettings) : null;
    assert.deepEqual([structural, semantic], expectedChecks[index], example.name);
  }
});

test("protocolVersion and the schema hint must agree; only v1 accepts a missing hint", () => {
  const legacy = JSON.parse(read("data/configuration/v1/cw-power.json"));
  assert(!Object.hasOwn(legacy, "$schema"));
  assert(validateV1(legacy));
  assert(validateV1({ ...legacy, $schema: schemaURL(1) }));
  assert(!validateV1({ ...legacy, $schema: schemaURL(2) }));
  assert(!validateV2({ ...legacy, $schema: schemaURL(2) }));
  assert(!validateV1(buttonOnly));
  assert(validateV2(buttonOnly));
  const { $schema: hint, protocolVersion: version, ...withoutHintOrVersion } = buttonOnly;
  assert(!validateV2({ ...withoutHintOrVersion, protocolVersion: version }));
  assert(!validateV2({ ...withoutHintOrVersion, $schema: hint }));
  for (const protocolVersion of [null, 0, 1, 3, 2.1, "2", true]) {
    assert(!validateV2({ ...buttonOnly, protocolVersion }), `${protocolVersion}`);
  }
  for (const protocolVersion of [JSON.parse("2.0"), JSON.parse("2e0")]) {
    assert(validateV2({ ...buttonOnly, protocolVersion }));
  }
  for (const $schema of [schemaURL(1), schemaURL(2) + "#", "https://example.com/preset.json", null]) {
    assert(!validateV2({ ...buttonOnly, $schema }), `${$schema}`);
  }
  assert(!validateV1({ ...legacy, configuration: { ...legacy.configuration, menuSettings: { "16-03": 10 } } }));
});

test("v2 nests all five nonempty banks and scopes the v1 layout rules to buttons", () => {
  const v1Buttons = v1.properties.configuration;
  const banks = v1Buttons.properties;
  assert.deepEqual(v2.properties.configuration.properties.buttons, {
    ...v1Buttons,
    properties: { ...banks, multi: { ...banks.multi, propertyNames: { enum: ["SHIFT"] } } },
  });
  assert.deepEqual(v2.$defs.action, v1.$defs.action);
  assert.deepEqual(v2.$defs.bank, v1.$defs.bank);

  const multi = { SHIFT: menuAction };
  const modes = { CWA: widthAction };
  const plain = { A: widthAction };
  const pages = { P2C: menuAction };
  const menuSettings = { "16-03": 10 };
  for (const buttons of [{ favorites, plain, multi }, { favorites, modes, pages, multi }]) {
    for (const configuration of [{ buttons }, { buttons, menuSettings }]) {
      assert(validateV2({ ...v2Envelope, configuration }));
    }
  }
  for (const configuration of [
    {}, { menuSettings: {} }, { buttons: {} }, { buttons: {}, menuSettings },
    { favorites }, { favorites, menuSettings }, { buttons: { favorites }, plain },
    { buttons: { favorites, menuSettings } }, { buttons: { favorites: {} }, menuSettings },
    { buttons: { favorites }, menuSettings: {} },
    { buttons: { plain, modes }, menuSettings }, { buttons: { plain, pages }, menuSettings },
    { buttons: { modes, pages: { P1C: menuAction } }, menuSettings },
    { buttons: { pages: { P2D: menuAction } }, menuSettings },
  ]) assert(!validateV2({ ...v2Envelope, configuration }), JSON.stringify(configuration));
  assert(!validateV2({ ...buttonOnly, menuSettings }));
});

test("button-only migration wraps v1 banks and explicit downgrade unwraps v2 buttons", () => {
  const buttons = { favorites, modes: { CWA: widthAction }, pages: { P2A: menuAction }, multi: { SHIFT: menuAction } };
  const legacy = { ...v1Envelope, configuration: buttons };
  assert(validateV1(legacy));
  const upgraded = { ...legacy, $schema: schemaURL(2), protocolVersion: 2, configuration: { buttons: legacy.configuration } };
  assert(validateV2(upgraded));
  const downgraded = { ...upgraded, $schema: schemaURL(1), protocolVersion: 1, configuration: upgraded.configuration.buttons };
  assert(validateV1(downgraded));
  assert.deepEqual(downgraded, legacy);

  const menuSettings = { "16-03": 10 };
  const mixed = { ...upgraded, configuration: { ...upgraded.configuration, menuSettings } };
  assert(validateV2(mixed));
  assert(validateMenuSettings(mixed.configuration.menuSettings));
  assert(!validateV1({ ...v1Envelope, configuration: { ...mixed.configuration.buttons, menuSettings } }));
  const explicitButtonsOnlyCopy = { ...v1Envelope, configuration: mixed.configuration.buttons };
  assert(validateV1(explicitButtonsOnlyCopy));
  assert.deepEqual(explicitButtonsOnlyCopy, legacy);
  assert(!validateV1({ ...v1Envelope, configuration: { menuSettings } }));
});

test("v1 MULTI NORMAL requires explicit discard to migrate and cannot leave an empty v2 preset", () => {
  const multi = { NORMAL: menuAction, SHIFT: menuAction };
  const legacy = { ...v1Envelope, configuration: { favorites, multi } };
  assert(validateV1(legacy));
  assert(!validateV2({ ...v2Envelope, configuration: { buttons: legacy.configuration } }));
  const { NORMAL, ...retained } = legacy.configuration.multi;
  assert(validateV2({ ...v2Envelope, configuration: { buttons: { favorites, multi: retained } } }));

  const retiredBank = { ...v1Envelope, configuration: { favorites, multi: { NORMAL } } };
  assert(validateV1(retiredBank));
  const { multi: discarded, ...remainingBanks } = retiredBank.configuration;
  assert.deepEqual(discarded, { NORMAL });
  assert(validateV2({ ...v2Envelope, configuration: { buttons: remainingBanks } }));

  const retiredOnly = { ...v1Envelope, configuration: { multi: discarded } };
  assert(validateV1(retiredOnly));
  assert(!validateV2({ ...v2Envelope, configuration: { buttons: {} } }));
  assert(!validateV2({ ...v2Envelope, configuration: {} }));
});

test("v2 menu schema checks exact row-key shape and nonempty single-line strings or integers", () => {
  const menu = (menuSettings: unknown) => validateV2({ ...v2Envelope, configuration: { menuSettings } });
  assert(menu({ "00-00": "ZZ", "99-99": -1 })); // Shape does not admit these rows semantically.
  for (const id of ["1603", "6-03", "016-03", " 16-03", "16-03 ", "１６-０３", "16-03\n", "16-03\r", "16-03\r\n", "16-03\u2028", "16-03\u2029"]) {
    assert(!menu({ [id]: 10 }), JSON.stringify(id));
  }
  for (const value of [null, true, 10.5, { watts: 10 }, [], "", "\nA", "A\rB", "A\n", "A\vB", "A\fB", "A\u0085B", "A\u2028B", "A\u2029B"]) {
    assert(!menu({ "16-03": value }), JSON.stringify(value));
  }
  for (const settings of [null, [], "16-03", {}]) assert(!menu(settings));
});

test("v2 registry validation covers all vetted value contracts and rejects every other row", () => {
  const good = { "16-03": 10 };
  function check(menuSettings: Record<string, unknown>, accepted: boolean) {
    const fixture = { ...buttonOnly, configuration: { ...buttonOnly.configuration, menuSettings } };
    assert(validateV2(fixture), `must pass shape: ${JSON.stringify(menuSettings)}`);
    assert.equal(validateMenuSettings(menuSettings), accepted, JSON.stringify(menuSettings));
  }
  check(good, true);
  assert(!Object.hasOwn(menuRegistry, "99-99"));
  check({ ...good, "99-99": 1 }, false);
  for (const row of Object.values(menuRegistry)) {
    assert(row);
    const { id } = row;
    if (row.status !== "read-candidate") {
      check({ ...good, [id]: 1 }, false);
      continue;
    }
    const value = row.value;
    if (value.type === "enum") {
      for (const token of value.options) check({ ...good, [id]: token }, true);
      check({ ...good, [id]: `${value.options.join("/")}?` }, false);
      check({ ...good, [id]: 0 }, false);
    } else {
      const { min, max, step } = value;
      check({ ...good, [id]: min }, true);
      check({ ...good, [id]: min + Math.floor((max - min) / step) * step }, true);
      for (const outside of [min - 1, max + 1, String(min)]) check({ ...good, [id]: outside }, false);
      if (step > 1 && min < max) check({ ...good, [id]: min + 1 }, false);
    }
  }
  check({ ...good, "07-07": "auto" }, false);
});
