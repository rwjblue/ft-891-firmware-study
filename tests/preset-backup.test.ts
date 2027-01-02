import assert from "node:assert/strict";
import { test } from "node:test";

const { inspectBackup, backupDraft } = await import(new URL("../site/.check/preset_backup.js", import.meta.url).href);
const { readPreset, serializePreset } = await import(new URL("../site/.check/preset_file.js", import.meta.url).href);
const { setBinding } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);

function synthetic() {
  const bytes = new Uint8Array(32768).fill(0xff);
  bytes.set([0xa5, 0x5a, 0xa5, 0x5a], 2);
  bytes[10] = 1;
  return bytes;
}
function override(bytes: Uint8Array, slot: number, tag: string, code: number) {
  bytes.set([tag.charCodeAt(0), slot, code, code ^ 255], 0x5b80 + 4 * slot);
}
type Row = { key: { bank: string; id: string }; binding: { type: string; id: string }; source: string };
const from = (rows: Row[], bank: string) => rows.filter(row => row.key.bank === bank);
const fn = (id: string) => ({ type: "function", id });
const menu = (id: string) => ({ type: "menu", id });
const tool = (id: string) => ({ type: "tool", id });

test("inspectBackup requires a full signed dump with nonblank alignment; empty records never seed defaults", async () => {
  for (const bad of [new Uint8Array(32769), synthetic().slice(1), synthetic().fill(0, 2, 4), synthetic().fill(0, 4, 6),
    synthetic().fill(0xff, 10, 312), synthetic().fill(0, 10, 312)]) await assert.rejects(inspectBackup(bad));
  const empty = await inspectBackup(synthetic());
  assert.deepEqual(empty.rows, []);
  assert.match(empty.notes.join(" "), /no saved record/);
  assert.throws(() => backupDraft(empty.rows));
  const zeros = await inspectBackup(synthetic().fill(0, 0x16e));
  assert.equal(zeros.rows.length, 3);
  assert.match(zeros.notes.join(" "), /indistinguishable/);
});

test("inspectBackup keeps shared stock bytes, saved pages and seeded classes separate through editor round-trip", async () => {
  const bytes = synthetic();
  bytes.set([0, 36, 42, 43], 0x16e);
  bytes.set([0x46, 0, 0x86, 0xe4, 0x4d, 0xca, 0x9a, 0x50, 1, 0, 1, 2, 3, 4, 5], 0x5800);
  bytes.set([0x4d, 254, 10, 1, 2, 30, 4, 5, 6, 7, 8, 9, 36, 42], 0x5600);
  bytes.fill(0, 0x5b80, 0x5b84);
  override(bytes, 4, "K", 0x9e);
  override(bytes, 5, "M", 0xa1);
  const original = bytes.slice();
  const { rows, notes } = await inspectBackup(bytes);
  assert.deepEqual(bytes, original);
  assert.match(notes.join(" "), /differs/);
  const plain = from(rows, "plain"), pages = from(rows, "pages"), modes = from(rows, "modes");
  for (const mixed of [[...plain, ...pages], [...plain, ...modes], [pages[5], ...modes]]) {
    assert.throws(() => backupDraft(mixed), /one A\/B\/C source/);
  }
  assert.deepEqual(backupDraft(plain).configuration.plain, { A: fn("TUNER"), B: fn("TONEDCS"), C: fn("ATASDOWN") });
  assert.deepEqual(backupDraft(modes).configuration.modes, {
    SSBA: fn("WIDTH"), SSBB: fn("VOX"), SSBC: fn("PROCESSOR"), CWA: fn("SPEED"), CWB: fn("SPLIT"), CWC: fn("IPO"),
    DATAA: fn("ATTENUATOR"), DATAB: fn("NARROW"), DATAC: fn("NOISEBLANKER"), FMA: fn("SHIFT"), FMB: fn("TONEDCS"), FMC: fn("ATASDOWN"),
  });
  const draft = backupDraft([...from(rows, "favorites"), ...pages, ...from(rows, "multi")]);
  assert.deepEqual(draft.configuration, {
    favorites: { A: menu("01-01"), B: menu("16-03"), C: fn("TONEDCS") },
    pages: { P1A: fn("TUNER"), P1B: fn("VOX"), P1C: fn("PROCESSOR"), P2A: fn("MONITOR"), P2B: menu("18-03"), P2C: tool("QTUNE") },
    multi: { NORMAL: fn("WIDTH"), SHIFT: menu("16-23") },
  });
  const edited = setBinding(draft, pages[0].key, "function:DNR");
  assert.deepEqual(readPreset(Buffer.from(serializePreset(edited))), {
    ...edited, $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json",
  });
  // Changing unrelated bytes (including C's neighbor) cannot affect even the preview.
  bytes.fill(77, 0x171, 0x5600);
  bytes[10]++;
  assert.deepEqual(await inspectBackup(bytes), { rows, notes });
});

test("typed overrides survive without a page bank; never uncover hidden functions under damaged or future records", async () => {
  const bytes = synthetic();
  for (let slot = 0; slot < 5; slot++) override(bytes, slot, "M", 0xa0 + slot);
  override(bytes, 5, "M", 0xa6);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("ECO"));
  override(bytes, 5, "M", 0xa7);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("CWDEC"));
  override(bytes, 5, "M", 0xa8);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("MODE"));
  override(bytes, 5, "M", 0xa9);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("WSPR"));
  override(bytes, 5, "M", 0xaa);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("SMAT"));
  override(bytes, 5, "M", 0xab);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, tool("EQ"));
  override(bytes, 5, "M", 0xa5);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages, {
    P1A: { type: "page", id: "MODS" }, P1B: tool("QTUNE"), P1C: tool("SWEEP"), P2A: tool("PROFL"), P2B: tool("PLOT"), P2C: tool("PWR"),
  });
  override(bytes, 5, "K", 10);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages.P2C, menu("03-01"));
  bytes.set([0x50, 0, 0, 1, 2, 3, 4, 5], 0x5807);
  bytes[0x5b83] ^= 1;
  bytes[0x5b85] = 0;
  override(bytes, 2, "M", 0xac);
  override(bytes, 3, "K", 159);
  override(bytes, 4, "X", 0x86);
  bytes[0x5b97] ^= 1;
  const result = await inspectBackup(bytes);
  assert.deepEqual(result.rows, []);
  assert.equal(result.notes.filter((note: string) => note.includes("unknown override")).length, 6);
});

test("an invalid slot excludes its owner's unit, not independent records", async () => {
  const bytes = synthetic();
  bytes.set([10, 43, 0], 0x16e);
  bytes.set([0x4d, 0, 0, 1, 2, 43, 3, 4, 5, 6, 7, 8, 9, 10], 0x5600);
  bytes.set([0x50, 2, 0, 1, 2, 3, 4, 5], 0x5807);
  override(bytes, 0, "K", 0);
  for (const [selector, last] of [[2, 5], [1, 43]]) {
    bytes[0x5808] = selector;
    bytes[0x580e] = last;
    const { rows, notes } = await inspectBackup(bytes);
    assert.deepEqual(from(rows, "plain").map(row => row.key.id), ["KEYS,A", "KEYS,C"]);
    assert.deepEqual(from(rows, "pages").map(row => row.binding), [menu("01-01")]);
    assert.equal(from(rows, "modes").length, 9);
    assert.match(notes.join(" "), /Page snapshots omitted.*CW snapshot omitted/);
  }
  bytes[0x5600] = 0x50;
  assert.equal(from((await inspectBackup(bytes)).rows, "modes").length, 0);
});

test("Favorites and MULTI decode distinct complete tagged sets, rejecting prohibited functions and out-of-range menus", async () => {
  const bytes = synthetic();
  const adjustable = [2, 3, 8, 9, 10, 11, 12, 14, 15, 17, 30, 32, 33, 36, 37, 38, 39];
  for (let code = 0; code < 256; code++) {
    bytes.set([0x46, 0x9e, 0xc0, code, 0x4d, code, 0x86], 0x5800);
    const { rows } = await inspectBackup(bytes);
    const fav = code <= 158 || (code >= 0xa0 && code <= 0xab) || (code >= 192 && code <= 234 && ![18, 19, 41, 42].includes(code - 192));
    assert.equal(from(rows, "favorites").length, fav ? 3 : 0, `Favorite ${code}`);
    assert.equal(from(rows, "multi").length, code <= 154 || (code >= 0xa0 && code <= 0xab) || adjustable.includes(code - 192) ? 2 : 0, `MULTI NORMAL ${code}`);
    // Shift MULTI 0.8+ allows any non-excluded F-LIST item, any stock menu 01-01..18-03, and MODS pages/tools on SHIFT.
    bytes.set([0x53, 0xca, code], 0x5804);
    const shiftRows = from((await inspectBackup(bytes)).rows, "multi");
    assert.equal(shiftRows.length, fav ? 2 : 0, `MULTI SHIFT ${code}`);
  }
  // Verify concrete Shift MULTI 0.8 non-rotary SHIFT bindings (TUNER, VOX, Menu 18-03) decode cleanly alongside NORMAL.
  for (const [code, expected] of [[0xc0, fn("TUNER")], [0xc1, fn("VOX")], [0x9e, menu("18-03")]] as const) {
    bytes.set([0x53, 0xca, code], 0x5804);
    const decoded = backupDraft((await inspectBackup(bytes)).rows).configuration.multi;
    assert.deepEqual(decoded, { NORMAL: fn("WIDTH"), SHIFT: expected });
  }
  // Shift MULTI 0.5 magic 'S' (0x53) preserves fixed 16-01 (0x84) and decodes TOOL:PWR (0xa5);
  // legacy magic 'M' (0x4d) upgrades uncustomized default 0x84 on SHIFT (bit 1, 0x5806) to TOOL:PWR.
  bytes.set([0x46, 0x0c, 0x84, 0xa5, 0x4d, 0x86, 0x84], 0x5800);
  let migrated = backupDraft((await inspectBackup(bytes)).rows).configuration;
  assert.deepEqual(migrated.favorites.C, tool("PWR"));
  assert.deepEqual(migrated.multi.SHIFT, tool("PWR"));
  bytes.set([0x53, 0x86, 0x84], 0x5804);
  migrated = backupDraft((await inspectBackup(bytes)).rows).configuration;
  assert.deepEqual(migrated.multi.SHIFT, menu("16-01"));
  bytes.set([0x53, 0x86, 0xa5], 0x5804);
  migrated = backupDraft((await inspectBackup(bytes)).rows).configuration;
  assert.deepEqual(migrated.multi.SHIFT, tool("PWR"));
  bytes.set([0x4d, 0, 1, 2, 0x46, 3, 4], 0x5800);
  assert.deepEqual((await inspectBackup(bytes)).rows, []);
});

test("inspectBackup decodes hybrid softkey-pages 2.0 (0x5ba0..0x5bef) as one A/B/C owner", async () => {
  const bytes = synthetic();
  // Header 'H', active_page=0, 15 stock IDs (SSB..FM + P2), 3 pad bytes.
  const bank = [0x48, 0, 9, 13, 8, 30, 31, 32, 10, 11, 12, 0, 1, 4, 10, 15, 3, 0xff, 0xff, 0xff];
  bytes.set(bank, 0x5ba0);
  // Override slot 3 (CWA -> MENU:16-03 = 0x86) and slot 14 (P2C -> TOOL:QTUNE = 0xa1).
  bytes.set([0x4b, 3, 0x86, 0x86 ^ 0xff], 0x5bb4 + 3 * 4);
  bytes.set([0x4d, 14, 0xa1, 0xa1 ^ 0xff], 0x5bb4 + 14 * 4);
  const { rows } = await inspectBackup(bytes);
  const hybridRows = rows.filter((r: { source: string }) => r.source.startsWith("Hybrid"));
  assert.equal(hybridRows.length, 15);
  const draft = backupDraft(hybridRows);
  assert.deepEqual(draft.configuration.modes.CWA, menu("16-03"));
  assert.deepEqual(draft.configuration.modes.SSBA, fn("SHIFT"));
  assert.deepEqual(draft.configuration.pages.P2C, tool("QTUNE"));
  assert.deepEqual(draft.configuration.pages.P2A, fn("WIDTH"));
  // Mixing hybrid rows with legacy 1.x or modekeys 1.0 rows is still rejected.
  bytes.set([0x50, 0, 0, 1, 2, 3, 4, 5], 0x5807);
  const both = await inspectBackup(bytes);
  const v1Row = both.rows.find((r: { source: string }) => r.source === "Page snapshot")!;
  const v2Row = both.rows.find((r: { source: string }) => r.source === "Hybrid soft keys")!;
  assert.throws(() => backupDraft([v1Row, v2Row]), /one A\/B\/C source/);
});
