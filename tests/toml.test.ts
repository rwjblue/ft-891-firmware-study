import assert from "node:assert/strict";
import { test } from "node:test";
import { parseToml } from "../tools/toml.ts";

test("parseToml reads study tables, lists, quoted dates and exact integer bases", () => {
  const text = `date = "2026-12-12"
mods = ["example", "other"]
summary = """first
second"""
[files_sha256]
"patch.js" = 'digest'
[[step]]
board.id = "PANEL"
values = [0xFF_FF, 0o23, 0b101, -9_007_199_254_740_991, 9007199254740991]
[[step]]
opts = { enabled = false }`;
  assert.deepEqual(parseToml(text.replaceAll("\n", "\r\n")), {
    date: "2026-12-12", mods: ["example", "other"], summary: "first\nsecond",
    files_sha256: { "patch.js": "digest" },
    step: [
      { board: { id: "PANEL" }, values: [65535, 19, 5, -9007199254740991, 9007199254740991] },
      { opts: { enabled: false } },
    ],
  });
});

test("parseToml preserves special keys as own data, not prototypes", () => {
  const result = parseToml('__proto__.marker = true\nconstructor = "value"');
  assert.equal(result.marker, undefined);
  assert.deepEqual(result, { ["__proto__"]: { marker: true }, constructor: "value" });
});

test("parseToml rejects duplicates, malformed dates and TOML 1.1 extensions", () => {
  for (const text of [
    'a = 1\n"a" = 2', 'a.b = 1\n[a]\nc = 2', '[a]\n[a]', 'a = 2025-02-29',
    'a = "\\x41"', 'a = "\\e"', 'a = { b = 1, }', 'a = {\nb = 1\n}', 'a = 01',
  ]) assert.throws(() => parseToml(text), text);
});

test("parseToml rejects lossy values even inside arrays and nested tables", () => {
  for (const value of ["9007199254740992", "-9007199254740993", "0x20000000000001"]) {
    assert.throws(() => parseToml(`step.values = [${value}]`), /Unsafe TOML integer/);
  }
  for (const value of ["1.0", "1e3", "inf", "nan"]) {
    assert.throws(() => parseToml(`step.value = ${value}`), /float/);
  }
  for (const value of ["2024-02-29", "12:34:56", "2024-02-29T12:34:56", "2024-02-29T12:34:56Z"]) {
    assert.throws(() => parseToml(`step.value = ${value}`), /Quote TOML dates/);
  }
});
