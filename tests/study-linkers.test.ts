import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { decodeUtf8, loadMaps } from "../tools/firmware-map.ts";

// Check the fixed placements used here, not a full GNU ld grammar.
const literal = "0[xX][0-9a-fA-F]+|[0-9]+";
// Match Python's Unicode whitespace and word characters, not JavaScript's \s and \w.
const space = String.raw`[\p{White_Space}\x1c-\x1f]`;
const trim = new RegExp(`^${space}+|${space}+$`, "gu");
const fixed = new RegExp(String.raw`^(?:(${literal})|ADDR\(${space}*(\.[\p{L}\p{N}_.]+)${space}*\))`
  + String.raw`(?:${space}*([+-])${space}*(${literal}))?$`, "u");
const assignment = new RegExp(String.raw`(?<![\p{L}\p{N}_])([A-Za-z_][\p{L}\p{N}_.]*)${space}*=(?!=)([^;]+);`, "gu");
const fixtureSections = new Set([".fixture", ".input"]);

function linkerAddresses(source: string) {
  const sections = new Map<string, bigint>();
  const addresses: [string, bigint][] = [];

  function fixedAddress(name: string, expression: string) {
    const match = fixed.exec(expression);
    if (!match) throw new Error(`unsupported linker address for ${name}: ${expression}`);
    const [, base, section, op, offset] = match;
    let address = section ? sections.get(section) : BigInt(base);
    if (address === undefined) throw new Error(`${name} refers to ${section}, which has no fixed address`);
    if (offset) address += op === "-" ? -BigInt(offset) : BigInt(offset);
    return { address, section };
  }

  source = source.replace(/\/\*.*?\*\//gs, "");
  // Resolve sections first, including fixture bases needed to recognize their aliases.
  for (const [, section, expression] of source.matchAll(/(?:^|\n)[ \t]*(\.[\p{L}\p{N}_.]+)[ \t]*([^:{\n]*):/gu)) {
    const value = expression.replace(trim, "");
    if (!value) continue;
    const { address } = fixedAddress(section, value);
    sections.set(section, address);
    if (!fixtureSections.has(section)) addresses.push([section, address]);
  }
  for (const [, symbol, expression] of source.matchAll(assignment)) {
    const value = expression.replace(trim, "");
    if (symbol === "_panel_splash_watchdog" && value === "_observe_watch") continue;
    const { address, section } = fixedAddress(symbol, value);
    if (!fixtureSections.has(section)) addresses.push([symbol, address]);
  }
  return addresses;
}

test("linker checks offsets and skips fixture aliases and the model watchdog callback", () => {
  assert.deepEqual(linkerAddresses(`
SECTIONS {
    .fixture 0x70000 : { *(.fixture) }
    .input 0x90000 : { *(.input) }
    .seed 0xff24f5 : { *(.seed) }
    _extra = 0xff2000 + 1;
    _framebuffer = ADDR(.seed) + 1;
    _previous = ADDR( .seed ) - 0X10;
    _word.é\x85= 010 - 1;
    _model_entry = ADDR(.fixture);
    _asset = ADDR(.input) + 184;
    _panel_splash_watchdog = _observe_watch;
    /* _example = 0; */
}
`), [
    [".seed", 0xff24f5n],
    ["_extra", 0xff2001n],
    ["_framebuffer", 0xff24f6n],
    ["_previous", 0xff24e5n],
    ["_word.é", 9n],
  ]);
});

test("linker rejects unsupported assignments and references without fixed addresses", () => {
  assert.throws(() => linkerAddresses("_extra = ORIGIN(flash);"), /unsupported linker address for _extra/);
  assert.throws(() => linkerAddresses("_other = _observe_watch;"), /unsupported linker address for _other/);
  assert.throws(() => linkerAddresses("_alias = ADDR(.input);"), /_alias refers to \.input, which has no fixed address/);
});

const root = resolve(import.meta.dirname, "..");
const tables = loadMaps(root);
const directories = {
  PANEL: ["c", "tests/h8/splash"],
  MAIN: ["tests/h8/key_dispatch", "tests/h8/multi_knob"],
};

function linkerScripts(directory: string) {
  // Like pathlib's *.x, include dotfiles but not nested scripts.
  const scripts = readdirSync(join(root, directory)).filter(name => name.endsWith(".x")).sort();
  assert.ok(scripts.length, `no linker scripts in ${directory}`);
  return scripts.map(name => join(directory, name));
}

for (const [board, paths] of Object.entries(directories)) {
  test(`${board} linker addresses have map rows`, async t => {
    const table = tables.find(table => table.board === board);
    assert.ok(table, `missing ${board} map`);
    const mapped = new Set(table.rows.map(row => row.address));
    for (const path of paths.flatMap(linkerScripts)) {
      await t.test(path, () => {
        const source = decodeUtf8(readFileSync(join(root, path))).replace(/\r\n?/g, "\n");
        const addresses = linkerAddresses(source);
        assert.ok(addresses.length, `no fixed firmware addresses in ${path}`);
        for (const [symbol, address] of addresses) {
          assert.ok(mapped.has(address), `${path}: ${symbol} at 0x${address.toString(16)} has no ${board} map row`);
        }
      });
    }
  });
}
