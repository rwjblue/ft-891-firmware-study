import assert from "node:assert/strict";
import { cpSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { temporaryRoot } from "./website-fixtures.ts";

export function copyStudySite(t: TestContext) {
  const root = join(temporaryRoot(t), "site");
  cpSync(join(import.meta.dirname, "../site/.check"), root, {
    recursive: true,
    filter(path) {
      assert(!lstatSync(path).isSymbolicLink(), `refusing to mutate a symlink: ${path}`);
      return true;
    },
  });
  return root;
}

// One change at a time in a disposable copy. A missing search string is a broken fixture.
export function mutate(t: TestContext, root: string, [file, original, change]: Changes[number]) {
  const path = join(root, file);
  const before = readFileSync(path, "utf8");
  assert(before.includes(original), `missing fixture: ${original}`);
  t.after(() => writeFileSync(path, before));
  writeFileSync(path, before.replace(original, change));
}

const theme = '<script src="./site_theme.js"></script>';
const css = '<link rel="stylesheet" href="./tokens.css">';

type Changes = readonly [file: string, original: string, change: string, reason: RegExp][];

// Python's HTMLParser recovers these lexical errors without changing its tree.
// Generated pages must instead be clean tokens as well as structurally sound.
export const lexicalErrors: Changes = [
  ["index.html", "</head>", "</head junk>", /end-tag-with-attributes/],
  ["index.html", "</head>", "<?xml?></head>", /unexpected-question-mark/],
  ["flash.html", "&amp; Backup", "&amp Backup", /missing-semicolon-after-character-reference/],
  ["recovery.html", 'rel="icon" href=', 'rel="icon"href=', /missing-whitespace-between-attributes/],
  ["index.html", "</html>", "</html><script", /eof-in-tag/],
  ["index.html", "</html>", "</html><!--", /eof-in-comment/],
  ["index.html", "</html>", "</html/>", /end-tag-with-trailing-solidus/],
];

export const driftCases: Changes = [
  ["index.html", '<html lang="en">', '<html lang="en" LANG="en">', /invalid HTML.*duplicate-attribute/],
  ["index.html", "<!DOCTYPE html>", "<!DOCTYPE html><!DOCTYPE html>", /HTML5 doctype/],
  ["index.html", "</head>", "<div></head>", /invalid HTML/],
  ["index.html", theme, '<script src="./site_theme.js"/>', /self-closing script/],
  ["index.html", theme, '<script defer src="./site_theme.js"></script>', /blocking theme script/],
  ["recovery.html", `${theme}\n\n${css}`, `${css}\n\n${theme}`, /theme before CSS/],
  ["recovery.html", "<article>", "<article>changed", /guide article/],
  ["recovery.html", "</body>", "<script></script></body>", /guide script/],
  ["how-we-studied-it.html", "</head>", '<base href="./"></head>', /relative URL base/],
  ["index.html", 'id="hero-video"', 'id="missing"', /DOM IDs/],
  ["decoder.html", 'id="decode-clear"', 'id="decode-input"', /duplicate IDs/],
  ["decoder.html", 'for="decode-input"', 'for="missing"', /for references missing/],
  ["features.html", 'aria-controls="catalog-grid"', 'aria-controls="missing"', /aria-controls/],
  ["features.html", 'aria-labelledby="filter-0"', 'aria-labelledby="filter-0 missing"', /aria-labelledby/],
  ["flash.html", 'aria-describedby="skip-cat-help"', 'aria-describedby="missing"', /aria-describedby/],
  ["recovery.html", 'id="if-programming-fails"', 'id="lost"', /if-programming-fails/],
  ["index.html", "./recovery.html", "./lost.html", /bad local target/],
  ["flash.html", "./recovery.html#if-programming-fails", "./recovery.html#missing", /bad anchor/],
  ["simulator.html", 'poster="./demo-walkthrough-poster.jpg"', 'poster="./missing.jpg"', /bad local target/],
  ["index.html", "./flash.html#backup", "./flash.html#unknown", /bad anchor/],
  ["index.html", 'https://n1rwj.com"', '#ecosystem"', /N1RWJ nav badge/],
  ["index.html", "<strong>Robert Jackson</strong>", "<strong>Other</strong>", /Overview byline/],
  ["flash.html", "Built on <a", "Powered by <a", /Flash engine credit/],
  ["features.html", 'href="https://github.com/rwjblue/ft-891-firmware-study"', 'href="./"', /footer credit order/],
  ["features.html", 'property="og:image:alt"', 'property="missing"', /social alt text/],
  ["decoder.html", 'name="twitter:card"', 'name="missing"', /social metadata/],
  ["flash.html", '<meta name="ft891-site-build" content="', '<meta name="ft891-site-build" content="0', /stale site build metadata/],
  ["simulator.html", 'rel="canonical"', 'rel="alternate"', /canonical URL/],
  ["simulator.html", 'class="sim-page"', 'class="mods-page"', /body class/],
  ["features.html", 'aria-current="page"', 'aria-current="false"', /active route/],
  ["features.html", 'id="mod-detail-modal"', 'id="renamed"', /dialog must be a body child/],
  ["features.html", "./style.css?ui=", "./style.css?ui=0", /expected/],
  ["features.html", "./mods.js?v=", "./mods.js?v=0", /stale module entry/],
  ["index.html", 'href="./features.html?mod=voltmeter"', 'href="./mods.html?mod=voltmeter"', /link to redirect route/],
  ["mods.html", 'href="https://ft891.n1rwj.com/features.html"', 'href="https://ft891.n1rwj.com/mods.html"', /redirect canonical URL/],
  ["mods.html", 'content="0;url=./features.html"', 'content="0;url=./index.html"', /redirect meta refresh/],
  ["mods.html", "window.location.search + window.location.hash", "window.location.search", /redirect script preserves search and hash/],
  ["mods.html", '<a href="./features.html">Features', '<a href="./index.html">Features', /redirect noscript fallback link/],
  ["index.html", "./sha256.js?v=", "./sha256.js?v=0", /stale import map/],
  ["index.html", 'type="importmap"', 'type="module"', /script order/],
  ["index.html", "</head>", '<link rel="modulepreload" href="./home.js"></head>', /module preload/],
  ["flash.html", "./catalog.js?ref=", "./catalog.js?ref=old", /stale import map/],
  ["flash.html", "./vendor/891flash/patch.js?ref=", "./vendor/891flash/patch.js?ref=old", /stale import map/],
  ["flash.html", "./flash_ui.js?ref=", "./flash_ui.js?ref=old", /stale module entry/],
  ["flash.html", 'id="panel-verification" data-ref="', 'id="panel-verification" data-ref="old', /engine ref/],
  ["flash.html", "Flashing firmware carries risk;", "", /Flash risk notice/],
  ["flash.html", 'id="btn-run-flash" class="btn btn-primary btn-lg" disabled', 'id="btn-run-flash"', /disabled Flash action/],
  ["presets.html", 'id="backup-use" disabled', 'id="backup-use"', /disabled backup-use/],
  ["presets.html", 'id="backup-review" hidden', 'id="backup-review"', /hidden backup review/],
  ["presets.html", 'id="radio-apply" disabled', 'id="radio-apply"', /disabled radio-apply/],
  ["presets.html", 'id="radio-connected" hidden', 'id="radio-connected"', /hidden radio controls/],
  ["flash.html", 'id="chk-skip-cat"', 'id="chk-skip-cat" checked', /chk-skip-cat/],
  ["flash.html", 'id="chk-dry-run" autocomplete="off" checked', 'id="chk-dry-run" autocomplete="off"', /chk-dry-run/],
  ["flash.html", 'id="chk-confirm-erase" autocomplete="off" disabled', 'id="chk-confirm-erase"', /chk-confirm-erase/],
  ["firmware_distribution.js", '"revision":', '"stale":', /SHA-256 mismatch: firmware_distribution\.js/],
  ["changelog_index.json", '"repoVersions":', '"stale":', /repoVersions/],
  ["changelog_index.json", '"sources":', '"unexpected":false,"sources":', /unexpected fields/],
  ["catalog.js", "FLASH_891_PATCHES_REF", "stale", /SHA-256/],
];
