import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import standalone from "ajv/dist/standalone/index.js";
import { presetActions } from "../tools/preset-actions.ts";
import { parseToml } from "../tools/toml.ts";

// Compile only the checked-in schemas. The reader gates the version before
// calling a validator; neither an import nor a save needs a network.
export function renderPresetData() {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const [v1, v2] = [1, 2].map(version => JSON.parse(read(`web/schemas/ft-891-preset-v${version}.json`)));
  const banks = v1.properties.configuration.properties;
  const slots = Object.fromEntries(Object.keys(banks).map(bank => [bank, banks[bank].propertyNames.enum]));
  const { stock, resources } = parseToml(read("../data/configuration/v1/actions.toml"));
  const registry = { stock, resources, ...presetActions(JSON.parse(read("../data/configuration/mods-actions.json"))) };
  const example = JSON.parse(read("../data/configuration/v1/cw-power.json"));
  const ajv = new Ajv2020({ strict: true, ownProperties: true, code: { source: true, esm: true } });
  // Ajv emits a CommonJS length helper even for ESM. Count Unicode code points
  // with the native iterator instead, and fail closed on new runtime imports.
  ajv.addSchema(v1).addSchema(v2);
  const source = standalone.default(ajv, { validateV1: v1.$id, validateV2: v2.$id })
    .replaceAll('require("ajv/dist/runtime/ucs2length").default', '(value => [...value].length)');
  if (source.includes("require(")) throw new Error("Unexpected Ajv runtime dependency");
  return `${source}\nexport const registry = ${JSON.stringify(registry)};\n` +
    `export const example = ${JSON.stringify(example)};\n` +
    `export const schemaUrls = ${JSON.stringify({ 1: v1.$id, 2: v2.$id })};\n` +
    `export const slots = ${JSON.stringify(slots)};\n`;
}
