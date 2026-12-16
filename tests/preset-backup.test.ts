import assert from "node:assert/strict";
import { test } from "node:test";

const { inspectBackup, backupDraft } = await import(new URL("../site/.check/preset_backup.js", import.meta.url).href);
const { readPreset, serializePreset, setBinding } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);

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
  assert.deepEqual(readPreset(Buffer.from(serializePreset(edited))), edited);
  // Changing unrelated bytes (including C's neighbor) cannot affect even the preview.
  bytes.fill(77, 0x171, 0x5600);
  bytes[10]++;
  assert.deepEqual(await inspectBackup(bytes), { rows, notes });
});

test("typed overrides survive without a page bank; never uncover hidden functions under damaged or future records", async () => {
  const bytes = synthetic();
  for (let slot = 0; slot < 5; slot++) override(bytes, slot, "M", 0xa0 + slot);
  override(bytes, 5, "K", 10);
  assert.deepEqual(backupDraft((await inspectBackup(bytes)).rows).configuration.pages, {
    P1A: { type: "page", id: "MODS" }, P1B: tool("QTUNE"), P1C: tool("SWEEP"), P2A: tool("PROFL"), P2B: tool("PLOT"), P2C: menu("03-01"),
  });
  bytes.set([0x50, 0, 0, 1, 2, 3, 4, 5], 0x5807);
  bytes[0x5b83] ^= 1;
  bytes[0x5b85] = 0;
  override(bytes, 2, "M", 0xa5);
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
    const fav = code <= 158 || (code >= 192 && code <= 234 && ![18, 19, 41, 42].includes(code - 192));
    assert.equal(from(rows, "favorites").length, fav ? 3 : 0, `Favorite ${code}`);
    assert.equal(from(rows, "multi").length, code <= 154 || adjustable.includes(code - 192) ? 2 : 0, `MULTI ${code}`);
  }
  bytes.set([0x4d, 0, 1, 2, 0x46, 3, 4], 0x5800);
  assert.deepEqual((await inspectBackup(bytes)).rows, []);
});
