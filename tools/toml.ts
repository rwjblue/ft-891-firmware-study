import { parse } from "@ltd/j-toml";

// Study manifests use strings (including quoted dates), booleans and integers.
// Keep floats distinct from integers like 1, and never coerce a date to UTC.
function valueOfToml(value: unknown): unknown {
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new RangeError("Unsafe TOML integer");
    return number;
  }
  if (typeof value === "number") throw new TypeError("Unsupported TOML float");
  if (value instanceof Date) throw new TypeError("Quote TOML dates and times");
  if (Array.isArray(value)) return value.map(valueOfToml);
  if (value && typeof value === "object") return table(value);
  return value;
}

function table(input: object): Record<string, unknown> {
  // Define own data properties even for keys such as "__proto__".
  return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, valueOfToml(value)]));
}

export function parseToml(text: string): Record<string, unknown> {
  return table(parse[1.0](text, { joiner: "\n", bigint: true }));
}
