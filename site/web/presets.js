import {
  FRAM_SIZE, findNewerFactoryBoards, formatNewerFactoryWarning, rememberNewerRadioVersions,
} from "./fram_backup.js";
import { backupDraft, inspectBackup, sourceOwner } from "./preset_backup.js";
import { example } from "./preset_data.js";
import { menuSettings, readPreset, serializePreset, withMenuSetting } from "./preset_file.js";
import { bindingFor, copyConfiguration, labelFor, menuLabel, menuValueText, PresetRadio } from "./preset_radio.js";
import { PRESET_MAX_BYTES, VersionError } from "./preset_json.js";
import { assigned, buttonConfiguration, editorKeys, keyOf, panelStep, setBinding, withButtons } from "./preset_model.js";
import { actionText, setupGrid } from "./preset_grid.js";
import {
  menuBusItem,
  menuDisplayOptions,
  menuRegistry,
  storedMenuDefinition,
  validStoredMenuPresetValue,
} from "./preset_menu_registry.js";
import { isMenuBusAcceptingDefault, menuBusSlotIndex } from "./preset_menu_values.js";
import {
  RECOMMENDED_SETTINGS_PROFILE,
  SETTINGS_PROFILES,
  buildProfileMenuPreset,
  resolveSettingsProfile,
} from "./preset_profiles.js";
import { searchActions } from "./preset_search.js";
import {
  UPGRADE_HANDOFFS,
  assertMenuBaselineUnchanged,
  extraCustomizedMenuBusReads,
  parsePresetQuery,
  parseUpgradeQuery,
  planSettingsUpgrade,
  requiredLiveReads,
} from "./upgrade_rules.js";
import {
  applyFkBundle,
  describeQuickSetupHeading,
  renderSettingsSetupPlan,
} from "./settings_setup_ui.js";

const $ = id => document.getElementById(id);
const name = $("preset-name");
const saved = $("preset-saved");
const fileInput = $("preset-file");
const layout = $("layout-group");
const savedPrefixes = { 1: "ft891-button-preset-v1:", 2: "ft891-portable-preset-v2:" };
const savedKey = ({ protocolVersion, name }) => savedPrefixes[protocolVersion] + name;
const savedPrefix = key => Object.values(savedPrefixes).find(prefix => key.startsWith(prefix));
let draft, draftState, radio, current, plan;
let busy = false, connected = false, shownLayout = layout.value, lastDowngradeWarning = "";
let pendingUpgradeHandoff = parseUpgradeQuery(globalThis.location?.search || "");
let pendingPresetQuery = parsePresetQuery(globalThis.location?.search || "");
let quickSetupPresetId = pendingPresetQuery || "recommended";
let upgradeBannerDismissed = false;
let upgradeMenuChecks = null; // null | Record<string, string | number | null>
let upgradeMenuBusDefaultMask = null; // null | Uint8Array
let quickSetupSelectedMenus = new Set();
let quickSetupSelectedBundles = new Set();
let quickSetupSelectedOverrides = new Set();
let quickSetupMenuStatuses = {};
let quickSetupBundleStatuses = {};
let upgradeApplyNotice = "";
let activeMenuChip = "all"; // "all" | "mods" | "included"
const bindingAt = ({ bank, slot }) => buttonConfiguration(draft)[bank]?.[slot];
const original = key => current && bindingFor(key.id, current[key.id]);
function previous(key) {
  const before = original(key);
  return before && keyOf(before) !== keyOf(bindingAt(key)) ? actionText(before) : null;
}
const editable = preset => assigned(buttonConfiguration(preset)).filter(key => editorKeys.includes(key));
const changes = () => editable(draft).filter(previous);
const unknown = () => current && Object.entries(current).some(([id, value]) => !bindingFor(id, value));

function status(message, error = "") {
  $("preset-status").textContent = message;
  $("preset-error").textContent = error;
  $("layout-required").hidden = true;
  $("layout-keys").removeAttribute("aria-invalid");
  name.removeAttribute("aria-invalid");
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function draftTitle() {
  $("draft-title").textContent = `${draftState} · ${draft.name || "Untitled"}`;
  const selected = Object.keys(menuSettings(draft)).length;
  $("preset-format").textContent = draft.protocolVersion === 2
    ? `Portable v2 JSON · ${selected} menu ${selected === 1 ? "setting" : "settings"} included`
    : "Button-only v1 JSON";
}

const grid = setupGrid({
  edit(key, value) {
    if (busy) return;
    const isHybrid = Boolean(current ? radio?.hybrid : layout.value === "hybrid");
    draft = setBinding(draft, key, value, radio, isHybrid);
    // Undo can restore a known value outside today's picker without reassigning it.
    if (!value && current) (draft.configuration[key.bank] ??= {})[key.slot] = original(key);
    draftChanged();
    draftState = "Unsaved";
    status("Unsaved changes.");
    render();
  },
  browse: key => run("Checking MODS…", async () => {
    await radio.browse(key);
    return "MODS checked. No writes sent.";
  }),
});

function layoutOf({ pages, modes, plain }) {
  if (pages && modes) return Object.keys(pages).some(slot => slot.startsWith("P1")) ? "file" : "hybrid";
  if (modes) {
    return Object.values(modes).some(binding => binding.type !== "function") ? "hybrid" : "modes";
  }
  if (pages) return Object.keys(pages).some(slot => slot.startsWith("P1")) ? "pages" : "hybrid";
  return plain ? "plain" : "hybrid";
}

function fitsLayout({ pages, modes, plain }, choice) {
  if (plain) return choice === "plain";
  if (pages && modes) return choice === "hybrid" && !Object.keys(pages).some(slot => slot.startsWith("P1"));
  if (modes) return choice === "hybrid" || (choice === "modes" && Object.values(modes).every(b => b.type === "function"));
  if (pages) return choice === "pages" || (choice === "hybrid" && !Object.keys(pages).some(slot => slot.startsWith("P1")));
  return true;
}

function render() {
  draftTitle();
  const buttons = buttonConfiguration(draft);
  const hasAbc = Boolean(buttons.pages || buttons.modes || buttons.plain);
  const target = layoutOf(buttons);
  const uncombined = target === "file";
  if (hasAbc && !uncombined && !fitsLayout(buttons, layout.value)) {
    layout.value = target;
  }
  const activeLayout = uncombined ? "file" : layout.value;
  shownLayout = activeLayout;
  const isHybrid = Boolean(current ? radio?.hybrid : activeLayout === "hybrid");
  $("layout-options").hidden = Boolean(current) || uncombined;
  grid({ layout: activeLayout, current, radio, bindingAt, previous });
  const steps = $("layout-steps");
  steps.replaceChildren();
  $("panel-hybrid").hidden = !uncombined;
  $("legacy-multi").hidden = !buttons.multi?.NORMAL;
  for (const key of editable(draft)) {
    const step = element("p", panelStep(key, bindingAt(key), isHybrid));
    step.prepend(element("strong", key.label));
    steps.append(step);
  }
  if (!steps.childElementCount) steps.textContent = "No panel steps to show.";
  refresh();
}

layout.addEventListener("change", () => {
  const buttons = buttonConfiguration(draft);
  const hasAbc = Boolean(buttons.pages || buttons.modes || buttons.plain);
  if (hasAbc && !fitsLayout(buttons, layout.value)) {
    if (!confirm("Remove the current A/B/C assignments from this preset? Favorites, MULTI and Menu settings will stay the same.")) {
      layout.value = shownLayout;
      return;
    }
    const remaining = { ...buttons };
    delete remaining.pages;
    delete remaining.modes;
    delete remaining.plain;
    draft = withButtons(draft, remaining);
    draftState = "Unsaved";
  }
  draftChanged();
  render();
});

// Preserve the full editable layout for export, but never fill missing entries
// with guesses. A partial preset overlays just its named shortcuts on a read.
function overlay(preset, snapshot) {
  const known = Object.entries(snapshot).filter(([id, value]) => bindingFor(id, value));
  const configuration = copyConfiguration(Object.fromEntries(known));
  for (const [bank, bindings] of Object.entries(preset.configuration)) {
    Object.assign(configuration[bank] ??= {}, bindings);
  }
  return { ...preset, configuration };
}
function incompatible(preset, snapshot) {
  const missing = editable(preset).filter(key => !bindingFor(key.id, snapshot[key.id]));
  return missing.length ? `Cannot compare ${missing.map(key => key.label).join(", ")}: unavailable or unrecognized. Disconnect to open offline. Your preset is unchanged.` : "";
}

function showDraft(preset, state, message, focus) {
  draft = preset;
  draftChanged();
  draftState = state;
  name.value = preset.name;
  layout.value = layoutOf(buttonConfiguration(preset));
  menuDesired.clear();
  for (const [id, value] of Object.entries(menuSettings(preset))) menuDesired.set(id, value);
  if (!menuDesired.size && activeMenuChip === "included") setMenuChip("all", { renderList: false });
  status(message);
  renderMenus();
  render();
  focus?.focus();
}
function load(preset, state, message, focus = $("layout-keys")) {
  if (busy) return;
  if (current && preset.protocolVersion === 2) {
    invalidatePreview();
    status("", "Disconnect from the live button editor to open this portable v2 preset. Your draft is unchanged.");
    $("preset-error").focus();
    return;
  }
  if (current) {
    const problem = incompatible(preset, current);
    if (problem) {
      invalidatePreview();
      status("", problem);
      $("preset-error").focus();
      return;
    }
  }
  if (draftState === "Unsaved" && !confirm("Discard unsaved changes to this preset?")) return;
  if (current) showDraft(overlay(preset, current), "Unsaved", "Compared with the last read. Omitted shortcuts keep their radio assignments.", focus);
  else showDraft(preset, state, message, preset.protocolVersion === 2 && !preset.configuration.buttons ? menuFilter : focus);
}

name.addEventListener("input", () => {
  draftChanged();
  draft = { ...draft, name: name.value };
  draftState = "Unsaved";
  draftTitle();
  refreshMenuReview();
  status("Unsaved changes.");
});

function draftProblem() {
  if (!draft.name || !draft.name.isWellFormed() || [...draft.name].length > 80) {
    return { field: name, message: "Enter a name of 1–80 characters." };
  }
  if (!Object.keys(draft.configuration).length) {
    return { field: $("layout-keys"), message: "Choose at least one shortcut or include a Menu setting." };
  }
  for (const [id, value] of Object.entries(menuSettings(draft))) {
    if (validStoredMenuPresetValue(id, value)) continue;
    if (!visibleMenuEditors.has(id)) {
      menuFilter.value = id;
      setMenuChip("all", { renderList: false });
      renderMenus();
    }
    return { field: visibleMenuEditors.get(id).input, message: `Choose a valid desired value for Menu ${id}, or uncheck its inclusion.` };
  }
}

function output() {
  const problem = draftProblem();
  if (!problem) {
    try {
      return serializePreset(draft);
    } catch (error) {
      status("", `Couldn’t create a valid preset. ${error.message}`);
      return;
    }
  }
  status("", problem.message);
  problem.field.setAttribute("aria-invalid", "true");
  $("layout-required").hidden = problem.field !== $("layout-keys");
  problem.field.focus();
}

// Store complete files separately by version; older v1 saves keep their keys.
function listSaved() {
  saved.replaceChildren();
  try {
    const keys = Object.keys(localStorage).filter(savedPrefix).sort();
    for (const key of keys) {
      const prefix = savedPrefix(key);
      const suffix = prefix === savedPrefixes[2] ? " · v2" : "";
      saved.add(new Option(key.slice(prefix.length) + suffix, key));
    }
  } catch {
    status("", "Browser storage is unavailable. You can still import and export JSON.");
  }
  $("preset-open").disabled = !saved.length;
  $("preset-delete").disabled = !saved.length;
  if (!saved.length) saved.add(new Option("No saved presets", ""));
}

$("preset-save").addEventListener("click", () => {
  const text = output();
  if (!text) return;
  const key = savedKey(draft);
  try {
    if (localStorage.getItem(key) !== null && !confirm(`Replace the saved preset “${draft.name}”?`)) return;
    localStorage.setItem(key, text);
  } catch {
    status("", "Couldn’t save in this browser. Storage may be full or blocked. Export JSON instead.");
    return;
  }
  draftState = "Saved";
  draftTitle();
  status("Saved in this browser.");
  listSaved();
  saved.value = key;
});
$("preset-open").addEventListener("click", () => {
  try {
    const text = localStorage.getItem(saved.value);
    if (!text || !text.isWellFormed()) throw new Error();
    const preset = readPreset(new TextEncoder().encode(text));
    if (savedKey(preset) !== saved.value) throw new Error();
    load(preset, "Saved", "Opened from this browser.");
  } catch {
    status("", "Couldn’t read that saved preset. Your draft is unchanged.");
  }
});
$("preset-delete").addEventListener("click", () => {
  const key = saved.value;
  const prefix = savedPrefix(key);
  if (!prefix) return;
  const title = key.slice(prefix.length);
  if (!confirm(`Delete “${title}” from this browser? The current draft will stay open.`)) return;
  try {
    localStorage.removeItem(key);
  } catch {
    status("", "Couldn’t delete that preset. Browser storage is unavailable.");
    return;
  }
  if (draftState === "Saved" && savedKey(draft) === key) {
    draftState = "Unsaved";
    draftTitle();
  }
  status(`Deleted “${title}” from this browser. Your draft is still open.`);
  listSaved();
});
$("preset-export").addEventListener("click", () => {
  const text = output();
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  const today = new Date();
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, "0")).join("-");
  const slug = draft.name.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)?.join("-");
  link.download = `${date}-${slug || "ft-891-preset"}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status(`Exported v${draft.protocolVersion} JSON. Saved presets were not changed.`);
});
$("preset-copy").addEventListener("click", async () => {
  const text = output();
  if (!text) return;
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(text);
    status(`Copied v${draft.protocolVersion} JSON to clipboard. Saved presets were not changed.`);
  } catch {
    status("", "Couldn’t copy to clipboard in this browser. Use Export JSON instead.");
  }
});
// File reads may finish after cancellation, a newer import or an edit. Drop
// both pending reads and visible backup choices whenever the draft changes.
const backupFile = $("backup-file");
const backupStatus = $("backup-status");
const backupUse = $("backup-use");
const choices = $("backup-choices");
let importRevision = 0;
const backupRows = new Map();
const backupGroupMeta = [
  { id: "hybrid", title: "Hybrid soft keys (Recommended)", abc: true },
  { id: "pages", title: "Two pages · 1.x (Page snapshots)", abc: true },
  { id: "modes", title: "By operating mode · 891flash (Mode snapshots)", abc: true },
  { id: "plain", title: "Standard · Shared stock keys", abc: true },
  { id: "favorites", title: "Menu Favorites (Hold F)", abc: false },
  { id: "multi", title: "F + turn MULTI", abc: false },
];
const backupGroupButtons = new Map();
function syncBackupGroupButtons() {
  for (const [owner, { boxes, button, title }] of backupGroupButtons) {
    const allChecked = boxes.every(box => box.checked);
    button.textContent = allChecked ? "Clear group" : "Select all";
    button.setAttribute("aria-label", allChecked ? `Clear ${title}` : `Select all ${title}`);
    button.dataset.owner = owner;
  }
}
function clearImport(message = "") {
  importRevision++;
  backupRows.clear();
  backupGroupButtons.clear();
  choices.replaceChildren();
  $("backup-notes").replaceChildren();
  $("backup-review").hidden = $("backup-cancel").hidden = backupUse.disabled = true;
  backupStatus.textContent = message;
}
function draftChanged() {
  clearImport($("backup-cancel").hidden ? "" : "Backup preview cleared.");
  invalidatePreview();
}
function reviewBackup() {
  syncBackupGroupButtons();
  backupUse.disabled = true;
  const rows = [];
  for (const [box, row] of backupRows) if (box.checked) rows.push(row);
  if (!rows.length) {
    backupStatus.textContent = backupRows.size ? "Check the shortcuts to keep." : "No supported shortcuts found.";
    return;
  }
  try {
    const preset = backupDraft(rows);
    backupStatus.textContent = `${rows.length} selected. Only checked shortcuts will go into the new draft.`;
    backupUse.disabled = false;
    return preset;
  } catch (error) {
    backupStatus.textContent = error.message;
  }
}
choices.addEventListener("change", reviewBackup);
backupUse.addEventListener("click", () => {
  const preset = reviewBackup();
  if (preset) load(preset, "Unsaved", "Copied selected shortcuts. Review the draft before saving or exporting.", name);
});
$("backup-open").addEventListener("click", () => {
  clearImport();
  backupFile.click();
});
function cancelBackup() {
  clearImport("Cancelled. Your draft is unchanged.");
  $("backup-open").focus();
}
$("backup-cancel").addEventListener("click", cancelBackup);
backupFile.addEventListener("cancel", cancelBackup);
window.addEventListener("pagehide", () => clearImport());
backupFile.addEventListener("change", async () => {
  const file = backupFile.files[0];
  backupFile.value = "";
  if (!file) return cancelBackup();
  clearImport("Reading locally…");
  const revision = importRevision;
  invalidatePreview("USB preview cleared. Preview the draft again before applying.");
  if (file.size !== FRAM_SIZE) return clearImport("Choose one raw 32 KiB backup (32,768 bytes). Your draft is unchanged.");
  $("backup-cancel").hidden = false;
  try {
    const buffer = await file.arrayBuffer();
    if (revision !== importRevision) return;
    const { rows, notes } = await inspectBackup(new Uint8Array(buffer));
    if (revision !== importRevision) return;
    for (const note of notes) $("backup-notes").append(element("li", note));
    const editableRows = rows.filter(row => editorKeys.includes(row.key));
    const grouped = Map.groupBy(editableRows, sourceOwner);
    for (const { id: owner, title, abc } of backupGroupMeta) {
      const groupRows = grouped.get(owner);
      if (!groupRows?.length) continue;
      const fieldset = element("fieldset", "");
      fieldset.className = "backup-group";
      fieldset.dataset.backupOwner = owner;
      const legend = element("legend", `${title} (${groupRows.length})`);
      const head = element("div", "");
      head.className = "preset-row spread backup-group-head";
      const badge = element("span", abc ? "A/B/C layout · choose one source" : "Independent");
      badge.className = "small muted";
      const toggle = element("button", "Select all");
      toggle.type = "button";
      toggle.className = "btn btn-ghost btn-sm";
      toggle.setAttribute("aria-label", `Select all ${title}`);
      head.append(badge, toggle);
      const list = element("div", "");
      list.className = "backup-group-list";
      const boxes = [];
      for (const row of groupRows) {
        const { key, binding, source } = row;
        const label = element("label", "");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.autocomplete = "off";
        box.value = key.id;
        backupRows.set(box, row);
        boxes.push(box);
        const tag = source.includes("override") ? ` (${source})` : "";
        label.append(box, element("span", `${key.label} → ${actionText(binding)}${tag}`));
        list.append(label);
      }
      backupGroupButtons.set(owner, { boxes, button: toggle, title, abc });
      toggle.addEventListener("click", () => {
        const select = !boxes.every(box => box.checked);
        if (select && abc) {
          for (const [otherOwner, other] of backupGroupButtons) {
            if (otherOwner !== owner && other.abc) {
              for (const box of other.boxes) box.checked = false;
            }
          }
        }
        for (const box of boxes) box.checked = select;
        reviewBackup();
      });
      fieldset.append(legend, head, list);
      choices.append(fieldset);
    }
    $("backup-review").hidden = false;
    reviewBackup();
  } catch {
    if (revision === importRevision) clearImport("Couldn’t read a valid full FT-891 backup. Your draft is unchanged.");
  }
});

$("preset-import").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (!file) return;
  clearImport();
  const revision = importRevision;
  invalidatePreview();
  try {
    if (file.size > PRESET_MAX_BYTES) throw new RangeError();
    const preset = readPreset(await file.arrayBuffer());
    if (revision !== importRevision) return;
    load(preset, "Unsaved", "Imported as a draft. Save locally to keep a copy here.");
  } catch (error) {
    if (revision !== importRevision) return;
    let reason = error.message;
    if (error instanceof VersionError) reason = "Expected protocolVersion 1 or 2.";
    else if (error instanceof RangeError) reason = "Maximum file size is 16,384 bytes.";
    else if (error instanceof TypeError || error instanceof SyntaxError) reason = "Use UTF-8 JSON with unique keys and no BOM.";
    status("", `Import failed. ${reason} Your draft is unchanged.`);
  }
});
$("preset-new").addEventListener("click", () => {
  load(blank(""), "Draft", "New draft. Choose a shortcut or include a Menu setting, then enter a name.");
});
const recommendedDefaults = Object.freeze({
  protocolVersion: 1,
  radio: "FT-891",
  name: "Recommended Open Firmware defaults",
  configuration: {
    modes: {
      SSBA: { type: "function", id: "WIDTH" },
      SSBB: { type: "function", id: "SHIFT" },
      SSBC: { type: "function", id: "DNF" },
      CWA: { type: "function", id: "SPEED" },
      CWB: { type: "function", id: "ZEROIN" },
      CWC: { type: "function", id: "APF" },
      DATAA: { type: "function", id: "ATTENUATOR" },
      DATAB: { type: "function", id: "METER" },
      DATAC: { type: "function", id: "SHIFT" },
      FMA: { type: "function", id: "REPEATERSHIFT" },
      FMB: { type: "function", id: "TONEDCS" },
      FMC: { type: "function", id: "CTCSS" },
    },
    pages: {
      P2A: { type: "function", id: "SPLIT" },
      P2B: { type: "function", id: "SCOPE" },
      P2C: { type: "page", id: "MODS" },
    },
    favorites: {
      A: { type: "function", id: "DNR" },
      B: { type: "function", id: "IPO" },
      C: { type: "function", id: "WIDTH" },
    },
    multi: {
      SHIFT: { type: "tool", id: "PWR" },
    },
  },
});
$("preset-recommended").addEventListener("click", () => {
  load(recommendedDefaults, "Example", "Recommended Open Firmware defaults · All 19 shortcuts (per-mode Page 1, universal Page 2, Hold F, and F + turn MULTI).");
});
$("preset-recommended-menus").addEventListener("click", () => {
  const modIds = connected ? (radio?.installedModIds ?? []) : null;
  const preset = buildProfileMenuPreset(RECOMMENDED_SETTINGS_PROFILE, {
    name: "Recommended Menu defaults",
    modIds,
  });
  if (!preset) {
    status("", "No Recommended Menu defaults apply to the connected radio’s installed mods.");
    return;
  }
  const count = Object.keys(preset.configuration.menuSettings).length;
  load(
    preset,
    "Example",
    `Recommended Menu defaults · ${count} portable Menu ${count === 1 ? "setting" : "settings"} (${modIds ? "filtered to this radio’s installed mods" : "all Recommended mods, including Group 19 MODS"}).`,
    menuFilter,
  );
});
function showExample() {
  load(example, "Example", "Example · Only F+B changes. Menu 16-03 opens HF CW power without changing the watts.");
}
$("preset-example").addEventListener("click", showExample);
const connect = $("radio-connect");
const disconnect = $("radio-disconnect");
const preview = $("radio-preview");
const apply = $("radio-apply");
const message = $("radio-status");
const error = $("radio-error");
const compare = $("compare-dialog");
const picker = $("shortcut-picker");
const supported = Boolean(navigator.serial && navigator.locks);
const blank = name => ({ protocolVersion: 1, radio: "FT-891", name, configuration: {} });
const menuFilter = $("menu-filter");
const menuChipAll = $("menu-chip-all");
const menuChipMods = $("menu-chip-mods");
const menuOnlyIncluded = $("menu-only-included");
const menuResults = $("menu-results");

function syncMenuChips() {
  for (const [chip, btn] of [["all", menuChipAll], ["mods", menuChipMods], ["included", menuOnlyIncluded]]) {
    const active = activeMenuChip === chip;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
}

function setMenuChip(chip, { renderList = true } = {}) {
  activeMenuChip = chip;
  syncMenuChips();
  if (renderList) renderMenus();
}
const menuStatus = $("menu-status");
const menuReviewButton = $("menu-preview");
const menuApply = $("menu-apply");
const menuReviewStatus = $("menu-review-status");
let menuReview;

function clearMenuReview(reason = "") {
  if (menuReview) menuReviewStatus.textContent = reason;
  menuReview = null;
  $("menu-review").hidden = true;
  $("menu-differences").replaceChildren();
}

function refreshMenuReview() {
  const count = Object.keys(menuSettings(draft)).length;
  const buttons = draft.protocolVersion === 2 && assigned(buttonConfiguration(draft)).length;
  const scope = $("menu-scope");
  scope.textContent = count ? `${count} ${count === 1 ? "setting" : "settings"} included for Menu review.` : "Include Menu settings to review them here.";
  if (buttons) scope.textContent += ` Menu only: ${buttons} button ${buttons === 1 ? "assignment" : "assignments"} in this preset will be left untouched.`;
  if (count && !radio?.canReviewMenu) {
    scope.textContent += connected ? " Disconnect and reconnect with this preset open to review Menu settings."
      : " Connect over USB with this preset open to review Menu settings.";
  }
  menuReviewButton.disabled = busy || !count || !radio?.canReviewMenu;
  menuApply.disabled = busy || !menuReview?.changed.length;
}

menuReviewButton.addEventListener("click", () => {
  if (menuReviewButton.disabled) return;
  run("Reading Menu settings…", async () => {
    for (const id of Object.keys(menuSettings(draft))) menuValues.delete(id);
    menuReview = await radio.reviewMenus(draft);
    const list = $("menu-differences");
    for (const id of menuReview.changed) {
      const row = element("li", "");
      row.append(element("strong", menuLabel(id)), element("span", `Radio: ${menuValueText(id, menuReview.current[id])}`),
        element("span", `Preset: ${menuValueText(id, menuReview.desired[id])}`));
      if (menuRegistry[id].note) {
        const note = element("p", menuRegistry[id].note);
        note.className = "small muted";
        row.append(note);
      }
      list.append(row);
    }
    const count = menuReview.changed.length;
    $("menu-review").hidden = !count;
    menuApply.textContent = `Write ${count} Menu ${count === 1 ? "setting" : "settings"}…`;
    const same = Object.keys(menuReview.desired).length - count;
    return count ? `Review the differences. ${same ? `${same} already ${same === 1 ? "matches" : "match"} and will be skipped. ` : ""}No writes sent.`
      : "All included Menu settings already match. No writes needed.";
  }, { statusNode: menuReviewStatus });
});

menuApply.addEventListener("click", () => {
  const reviewed = menuReview;
  if (!reviewed?.changed.length || menuApply.disabled) return;
  run("Checking, writing and verifying Menu settings…", () => radio.applyMenus(reviewed, () => draft, prompt => window.confirm(prompt)),
    { statusNode: menuReviewStatus });
});
const verifiedMenuRead = row => row.status === "read-candidate" && Boolean(row.read);
const menuActions = Object.values(menuRegistry).map(row => ({ ...row, type: "menu" }))
  .sort((a, b) => Number(verifiedMenuRead(b)) - Number(verifiedMenuRead(a)));
const menuValues = new Map(); // Stored radio reads never populate a desired value or select a row.
const menuDesired = new Map();
const visibleMenuReads = new Map();
const visibleMenuEditors = new Map();

function menuEditBlock() {
  if (current) return "Disconnect from the live button editor to include Menu settings in a portable preset.";
  if (buttonConfiguration(draft).multi?.NORMAL) {
    return "This v1 preset contains a plain MULTI shortcut. Save or export it to keep the shortcut, then start a new draft for v2.";
  }
  return "Only checked Menu settings go into the preset. Including a setting creates portable v2 JSON.";
}

function refreshMenuControls() {
  for (const [id, { button, value }] of visibleMenuReads) {
    button.disabled = !connected || busy;
    const read = menuValues.get(id);
    value.textContent = read === undefined ? (connected ? "Not read" : "Connect to read")
      : read === null ? "Unavailable" : `Last read: ${menuValueText(id, read)}`;
  }
  const blocked = Boolean(current || buttonConfiguration(draft).multi?.NORMAL);
  $("menu-inclusion-note").textContent = menuEditBlock();
  for (const [id, { input, include, hint, requirement }] of visibleMenuEditors) {
    const selected = Object.hasOwn(menuSettings(draft), id);
    const valid = validStoredMenuPresetValue(id, menuDesired.get(id));
    input.disabled = busy || blocked;
    include.checked = selected;
    include.disabled = input.disabled || (!selected && !valid);
    input.setAttribute("aria-invalid", String(!valid && (selected || input.validity.badInput || input.value !== "")));
    hint.textContent = `${requirement} ${selected ? valid ? "Included in preset." : "Included but invalid; correct it or uncheck to export."
      : "Not included: leave unchanged."}`;
  }
}

function changedMenuDraft() {
  draftChanged();
  draftState = "Unsaved";
  draftTitle();
  status("Unsaved changes.");
}

const extendedMenuHints = Object.freeze({
  "02-02": "0 requires Eco Backlight Dimming when writing to a radio.",
  "02-03": "0 requires Eco Backlight Dimming when writing to a radio.",
  "02-04": "0 requires Eco Backlight Dimming when writing to a radio.",
  "07-09": "AUTO 4d–AUTO 21d require Smart CW Break-In Delay when writing to a radio.",
  "14-01": "AUTO and 1–10 kHz require Smart Quick Dial when writing to a radio.",
  "14-02": "50 Hz, 100 Hz, and 10 Hz / 1 kHz require VFO Dial Steps when writing to a radio.",
  "14-03": "50 Hz and 10 Hz / 1 kHz require VFO Dial Steps when writing to a radio.",
  "14-05": "50 Hz, 100 Hz, and 10 Hz / 1 kHz require VFO Dial Steps when writing to a radio.",
});

function menuEditor(row) {
  const { id, label } = row;
  const value = storedMenuDefinition(id)?.value ?? row.value;
  const inputId = `menu-desired-${id}`;
  const hint = element("p", "");
  hint.id = `menu-inclusion-${id}`;
  hint.className = "small";
  const fields = element("div", "");
  fields.className = "preset-row";
  const numeric = value.type === "integer";
  const namedNumeric = numeric && Boolean(value.namedValues);
  const numberInput = numeric && !value.allowed && !namedNumeric;
  const unit = numeric && value.unit ? ` (${value.unit})` : "";
  const caption = element("label", `Desired value${unit}`);
  caption.htmlFor = inputId;
  const input = document.createElement(numberInput ? "input" : "select");
  input.id = inputId;
  input.autocomplete = "off";
  input.setAttribute("aria-label", `${caption.textContent} for Menu ${id}: ${label}`);
  input.setAttribute("aria-describedby", hint.id);
  const busItem = menuBusItem(id);
  const modHint = Object.hasOwn(extendedMenuHints, id)
    ? extendedMenuHints[id]
    : busItem
      ? `Requires ${busItem.modId} with Menu Bus when writing to a radio.`
      : "";
  let requirement;
  if (numberInput) {
    input.type = "number";
    input.className = "flash-text-input";
    input.min = value.min;
    input.max = value.max;
    input.step = value.step;
    requirement = `Range: ${value.min}–${value.max}${value.unit ? ` ${value.unit}` : ""}, step ${value.step}.${modHint ? ` ${modHint}` : ""}`;
  } else {
    input.className = "flash-select";
    input.add(new Option("Choose a value…", ""));
    if (namedNumeric) {
      for (const name of Object.keys(value.namedValues)) input.add(new Option(name, name));
      const nums = value.allowed ?? Array.from(
        { length: Math.floor((value.max - value.min) / value.step) + 1 },
        (_, i) => value.min + i * value.step,
      );
      for (const num of nums) {
        input.add(new Option(value.unit ? `${num} ${value.unit}` : String(num), String(num)));
      }
    } else {
      for (const option of numeric ? value.allowed : menuDisplayOptions(value)) input.add(new Option(String(option)));
    }
    requirement = modHint;
  }
  input.value = menuDesired.get(id) ?? "";
  const includeLabel = element("label", "");
  includeLabel.className = "menu-include";
  const include = document.createElement("input");
  include.type = "checkbox";
  include.autocomplete = "off";
  include.setAttribute("aria-label", `Include Menu ${id} in preset`);
  include.setAttribute("aria-describedby", hint.id);
  includeLabel.append(include, "Include in preset");
  fields.append(caption, input, includeLabel);
  input.addEventListener(numberInput ? "input" : "change", () => {
    if (input.disabled) return;
    const desired = input.value === "" ? null
      : numberInput ? input.valueAsNumber
        : namedNumeric && Object.hasOwn(value.namedValues, input.value) ? input.value
          : numeric ? Number(input.value) : input.value;
    menuDesired.set(id, desired);
    if (include.checked) draft = withMenuSetting(draft, id, desired);
    changedMenuDraft();
  });
  include.addEventListener("change", () => {
    if (include.disabled) return;
    draft = withMenuSetting(draft, id, include.checked ? menuDesired.get(id) : undefined);
    changedMenuDraft();
    if (activeMenuChip === "included" && !include.checked) renderMenus();
  });
  visibleMenuEditors.set(id, { input, include, hint, requirement });
  return [fields, hint];
}

function renderMenus() {
  const included = menuSettings(draft);
  const installedSet = connected ? new Set(radio?.installedModIds ?? []) : null;
  const scoped = installedSet
    ? menuActions.filter(row => !row.menuBus || installedSet.has(row.modId) || Object.hasOwn(included, row.id))
    : menuActions;
  const pool = activeMenuChip === "included"
    ? scoped.filter(row => Object.hasOwn(included, row.id))
    : activeMenuChip === "mods"
      ? scoped.filter(row => Boolean(row.menuBus))
      : scoped;
  const results = searchActions(pool, menuFilter.value);
  $("menu-count").textContent = `${results.length} ${results.length === 1 ? "match" : "matches"}`;
  menuResults.replaceChildren();
  visibleMenuReads.clear();
  visibleMenuEditors.clear();
  if (!results.length) {
    const empty = element(
      "li",
      activeMenuChip === "included"
        ? "No included Menu settings match this filter."
        : activeMenuChip === "mods"
          ? "No Group 19 MODS settings match this filter."
          : "No matching Menu settings.",
    );
    menuResults.append(empty);
  }
  for (const row of results) {
    const item = element("li", "");
    item.dataset.menuId = row.id;
    const head = element("div", "");
    head.className = "preset-row spread";
    const titleWrap = element("div", "");
    titleWrap.className = "preset-row menu-row-title-wrap";
    titleWrap.append(element("strong", `${row.id} · ${row.label}`));
    const acceptingDefault = connected && row.menuBus && upgradeMenuBusDefaultMask
      ? isMenuBusAcceptingDefault(upgradeMenuBusDefaultMask, row.id)
      : null;
    if (acceptingDefault === true) {
      const badge = element("span", "Following default");
      badge.className = "menu-bus-badge is-default";
      titleWrap.append(badge);
    } else if (acceptingDefault === false) {
      const badge = element("span", "Customized on radio");
      badge.className = "menu-bus-badge is-custom";
      badge.title = "Press [CLAR] on this row on the radio to follow defaults again";
      titleWrap.append(badge);
    }
    head.append(titleWrap);
    const detail = element("p", row.description);
    const value = element("p", "");
    value.className = "small";
    if (verifiedMenuRead(row)) {
      const button = element("button", "Read setting");
      button.type = "button";
      button.className = "btn btn-secondary";
      value.id = `menu-value-${row.id}`;
      button.setAttribute("aria-label", `Read Menu ${row.id}: ${row.label}`);
      button.setAttribute("aria-describedby", value.id);
      button.addEventListener("click", () => {
        if (!connected || busy) return;
        const hadButtonPlan = Boolean(plan);
        radio.invalidate();
        menuValues.delete(row.id);
        run(`Reading Menu ${row.id}…`, async () => {
          if (hadButtonPlan) message.textContent = "Button review cleared after Menu read. Review changes again before writing.";
          const read = await radio.cat.readMenu(row.id);
          menuValues.set(row.id, read);
          if (menuBusSlotIndex(row.id) >= 0 && upgradeMenuBusDefaultMask === null) {
            upgradeMenuBusDefaultMask = await radio.cat.readMenuBusDefaultMask();
            renderMenus();
          }
          return read === null ? `Menu ${row.id} unavailable. No writes sent.` : `Read Menu ${row.id}. No writes sent.`;
        }, { statusNode: menuStatus, focusTo: button });
      });
      head.append(button);
      visibleMenuReads.set(row.id, { button, value });
    } else {
      value.textContent = row.status === "protected" || row.status === "destructive"
        ? "Excluded from CAT reads" : "Not available for CAT reads";
    }
    item.append(head, detail, value);
    if (acceptingDefault === false) {
      const clarTip = element("p", "Tip: Press [CLAR] on this row on the radio to follow firmware defaults again.");
      clarTip.className = "small muted menu-bus-clar-tip";
      item.append(clarTip);
    }
    if (row.status === "read-candidate" && ["enum", "integer"].includes(row.value?.type)) item.append(...menuEditor(row));
    if (row.note) {
      const note = element("p", row.note);
      note.className = "small muted";
      item.append(note);
    }
    menuResults.append(item);
  }
  menuResults.scrollTop = 0;
  refreshMenuControls();
}
menuFilter.addEventListener("input", renderMenus);
menuChipAll.addEventListener("click", () => setMenuChip("all"));
menuChipMods.addEventListener("click", () => setMenuChip(activeMenuChip === "mods" ? "all" : "mods"));
menuOnlyIncluded.addEventListener("click", () => setMenuChip(activeMenuChip === "included" ? "all" : "included"));

function syncRadioDowngradeWarning() {
  const el = $("radio-downgrade-warning");
  if (!el) return;
  const newer = connected ? findNewerFactoryBoards(radio?.versions) : [];
  const text = newer.length ? formatNewerFactoryWarning(newer) : "";
  if (text === lastDowngradeWarning) return;
  lastDowngradeWarning = text;
  el.replaceChildren();
  if (!text) {
    el.hidden = true;
    return;
  }
  const link = element("a", "Why board downgrades are blocked ↗");
  link.href = "./recovery.html#do-not-downgrade-newer-factory-dsp-firmware";
  link.target = "_blank";
  link.rel = "noopener";
  el.append(text, " ", link);
  el.hidden = false;
}

function upgradePresetFor(handoff) {
  const configuration = {};
  for (const bank of handoff.banks) {
    if (recommendedDefaults.configuration[bank]) {
      configuration[bank] = recommendedDefaults.configuration[bank];
    }
  }
  return {
    protocolVersion: 1,
    radio: "FT-891",
    name: handoff.bannerTitle,
    configuration,
  };
}

function stageLayeredUpgrade(handoff, { preserveDraft = false } = {}) {
  if (!current || !handoff) return false;
  const partial = upgradePresetFor(handoff);
  const problem = incompatible(partial, current);
  if (problem) {
    upgradeApplyNotice = `${handoff.bannerTitle}: unavailable on this radio’s current button layout (${problem})`;
    return false;
  }
  if (preserveDraft) {
    const overlap = changes().some(key => handoff.banks.includes(key.bank));
    if (overlap && !confirm(`Replace your unsaved edits in ${handoff.bannerTitle} shortcuts with the upgrade preview?`)) {
      return false;
    }
    const base = overlay(draft.protocolVersion === 1 ? draft : blank(handoff.bannerTitle), current);
    const configuration = { ...base.configuration };
    for (const [bank, bindings] of Object.entries(partial.configuration)) {
      configuration[bank] = { ...(configuration[bank] || {}), ...bindings };
    }
    showDraft(
      { ...base, name: draft.name || handoff.bannerTitle, configuration },
      "Unsaved",
      `${handoff.bannerTitle} staged. Unaffected edits and other radio shortcuts were preserved.`,
    );
  } else {
    showDraft(
      overlay(partial, current),
      "Unsaved",
      `${handoff.bannerTitle} staged. Only the updated bank shows as pending — your other shortcuts stay untouched from the radio.`,
    );
  }
  upgradeApplyNotice = "";
  return true;
}

function resetQuickSetupSelections() {
  quickSetupSelectedMenus = new Set();
  quickSetupSelectedBundles = new Set();
  quickSetupSelectedOverrides = new Set();
  quickSetupMenuStatuses = {};
  quickSetupBundleStatuses = {};
}

function syncUpgradeBanner() {
  const el = $("upgrade-handoff-banner");
  if (!el) return;
  el.replaceChildren();

  if (upgradeApplyNotice) {
    const p = element("p", upgradeApplyNotice);
    const dismiss = element("button", "Dismiss");
    dismiss.type = "button";
    dismiss.className = "btn btn-ghost btn-sm";
    dismiss.addEventListener("click", () => {
      upgradeApplyNotice = "";
      syncUpgradeBanner();
    });
    const row = element("div", "");
    row.className = "preset-row spread";
    row.append(p, dismiss);
    el.append(row);
    el.hidden = false;
    return;
  }

  // Case 1: Deep-linked from flash.html (?upgrade=... or ?preset=...) before connecting
  if (pendingUpgradeHandoff && !connected) {
    const title = element("strong", pendingUpgradeHandoff.bannerTitle);
    const body = element("p", pendingUpgradeHandoff.bannerBody);
    body.className = "small";
    const row = element("div", "");
    row.className = "preset-row";
    const dismiss = element("button", "Dismiss");
    dismiss.type = "button";
    dismiss.className = "btn btn-ghost btn-sm";
    dismiss.addEventListener("click", () => {
      pendingUpgradeHandoff = null;
      syncUpgradeBanner();
    });
    row.append(dismiss);
    el.append(title, body, row);
    el.hidden = false;
    return;
  }

  if (pendingPresetQuery && !connected) {
    const profile = resolveSettingsProfile(quickSetupPresetId) || RECOMMENDED_SETTINGS_PROFILE;
    const title = element("strong", describeQuickSetupHeading("unknown", profile.name, "presets"));
    const body = element(
      "p",
      "Connect your FT-891 over Enhanced USB CAT to verify your build and run 1-click Quick Setup for Menu 19-xx and recommended defaults. Customized settings on your radio stay untouched.",
    );
    body.className = "small";
    const row = element("div", "");
    row.className = "preset-row";
    const dismiss = element("button", "Dismiss");
    dismiss.type = "button";
    dismiss.className = "btn btn-ghost btn-sm";
    dismiss.addEventListener("click", () => {
      pendingPresetQuery = null;
      syncUpgradeBanner();
    });
    row.append(dismiss);
    el.append(title, body, row);
    el.hidden = false;
    return;
  }

  // Case 2: Connected standalone discovery & shared Quick Setup panel
  if (!connected || upgradeBannerDismissed) {
    el.hidden = true;
    return;
  }

  const activeProfile = resolveSettingsProfile(quickSetupPresetId) || RECOMMENDED_SETTINGS_PROFILE;
  const availableBanks = new Set((radio?.available || []).map(key => key.bank));
  const livePlan = planSettingsUpgrade({
    beforeBuild: null,
    afterBuild: radio?.buildInfo || null,
    presetId: quickSetupPresetId,
    liveMenus: upgradeMenuChecks,
    liveButtons: current,
    availableBanks: current ? availableBanks : null,
    menuBusDefaultMask: upgradeMenuBusDefaultMask,
    settingsProfile: activeProfile,
  });
  const reads = requiredLiveReads(radio?.buildInfo || null, activeProfile);
  const canCheckMenus = reads.menus.length > 0 && upgradeMenuChecks === null;

  if (!livePlan.hasActions && !canCheckMenus && upgradeMenuChecks === null && !pendingPresetQuery) {
    el.hidden = true;
    return;
  }

  const head = element("div", "");
  head.className = "preset-row spread";
  const titleWrap = element("div", "");
  titleWrap.className = "preset-row";
  titleWrap.append(element("strong", describeQuickSetupHeading(livePlan.mode, activeProfile.name, "presets")));
  const profileKeys = Object.keys(SETTINGS_PROFILES);
  if (profileKeys.length > 0) {
    const pickerLabel = element("label", "Match settings to:");
    pickerLabel.className = "small muted preset-quick-setup-label";
    pickerLabel.htmlFor = "quick-setup-preset-select";
    const select = document.createElement("select");
    select.id = "quick-setup-preset-select";
    select.className = "flash-select preset-quick-setup-select";
    select.disabled = busy;
    for (const key of profileKeys) {
      const prof = SETTINGS_PROFILES[key];
      select.add(new Option(prof.name, key, false, key === quickSetupPresetId));
    }
    select.addEventListener("change", () => {
      quickSetupPresetId = select.value;
      upgradeMenuChecks = null;
      resetQuickSetupSelections();
      syncUpgradeBanner();
    });
    titleWrap.append(pickerLabel, select);
  }
  const dismiss = element("button", "Dismiss");
  dismiss.type = "button";
  dismiss.className = "btn btn-ghost btn-sm";
  dismiss.addEventListener("click", () => {
    upgradeBannerDismissed = true;
    syncUpgradeBanner();
  });
  head.append(titleWrap, dismiss);
  el.append(head);

  const checkMenusAction = () => {
    if (busy || !connected || !radio) return;
    run("Checking preset settings…", async () => {
      const mask = reads.needsMenuBusDefaultMask ? await radio.cat.readMenuBusDefaultMask() : null;
      const checked = {};
      for (const menuId of reads.menus) {
        checked[menuId] = await radio.cat.readMenu(menuId);
        menuValues.set(menuId, checked[menuId]);
      }
      const extraCustomized = extraCustomizedMenuBusReads(radio.buildInfo, mask, reads.menus);
      for (const menuId of extraCustomized) {
        checked[menuId] = await radio.cat.readMenu(menuId);
        menuValues.set(menuId, checked[menuId]);
      }
      upgradeMenuBusDefaultMask = mask;
      upgradeMenuChecks = checked;
      resetQuickSetupSelections();
      const nextPlan = planSettingsUpgrade({
        beforeBuild: null,
        afterBuild: radio.buildInfo,
        presetId: quickSetupPresetId,
        liveMenus: checked,
        liveButtons: current,
        availableBanks: current ? availableBanks : null,
        menuBusDefaultMask: mask,
        settingsProfile: activeProfile,
      });
      quickSetupSelectedMenus = new Set(nextPlan.recommended.map(item => item.menu));
      renderMenus();
      return nextPlan.recommended.length
        ? `Found ${nextPlan.recommended.length} recommended Menu ${nextPlan.recommended.length === 1 ? "setting" : "settings"} to apply (and ${nextPlan.optional.length + nextPlan.buttonBundles.length} optional).`
        : nextPlan.optional.length || nextPlan.buttonBundles.length
          ? "Recommended defaults are already set — pick any optional preferences below, or leave them as-is."
          : "All checked Menu defaults are already up to date. No writes sent.";
    });
  };

  if (upgradeMenuChecks !== null || livePlan.buttonBundles.length > 0 || livePlan.presetHandoffs.length > 0) {
    const planWrap = element("div", "");
    planWrap.className = "flash-upgrade-plan preset-quick-setup-plan";
    renderSettingsSetupPlan(planWrap, {
      plan: livePlan,
      selectedMenus: quickSetupSelectedMenus,
      selectedBundles: quickSetupSelectedBundles,
      selectedOverrides: quickSetupSelectedOverrides,
      menuStatuses: quickSetupMenuStatuses,
      bundleStatuses: quickSetupBundleStatuses,
      disabled: busy,
      context: "presets",
      presetId: quickSetupPresetId,
      canStageInEditor: Boolean(current),
      onToggleMenu(menuId, checked) {
        if (checked) quickSetupSelectedMenus.add(menuId);
        else quickSetupSelectedMenus.delete(menuId);
        syncUpgradeBanner();
      },
      onToggleBundle(bundleKey, checked) {
        if (checked) quickSetupSelectedBundles.add(bundleKey);
        else quickSetupSelectedBundles.delete(bundleKey);
        syncUpgradeBanner();
      },
      onToggleOverride(menuId, checked) {
        if (checked) quickSetupSelectedOverrides.add(menuId);
        else quickSetupSelectedOverrides.delete(menuId);
        syncUpgradeBanner();
      },
      onStageBundleInEditor(handoffKey) {
        const handoff = UPGRADE_HANDOFFS[handoffKey];
        if (!handoff || busy || !current) return;
        if (stageLayeredUpgrade(handoff, { preserveDraft: true })) render();
      },
    });
    el.append(planWrap);
  }

  const actionsRow = element("div", "");
  actionsRow.className = "preset-row preset-upgrade-actions";

  const pendingMenus = livePlan.menuUpdates.filter(u => quickSetupMenuStatuses[u.menu] !== "Verified");
  const pendingBundles = (livePlan.buttonBundles || []).filter(b => quickSetupBundleStatuses[b.id] !== "Verified");
  const pendingOverrides = (livePlan.keptAsIs || []).filter(
    k => k.kind === "menu" &&
      (k.canResetAcceptDefault || (k.overrideTarget !== undefined && k.overrideTarget !== k.currentValue)) &&
      quickSetupMenuStatuses[k.menu] !== "Verified"
  );
  const chosenMenus = pendingMenus.filter(u => quickSetupSelectedMenus.has(u.menu));
  const chosenBundles = pendingBundles.filter(b => quickSetupSelectedBundles.has(b.id));
  const chosenOverrides = pendingOverrides.filter(k => quickSetupSelectedOverrides.has(k.menu));
  const selectedCount = chosenMenus.length + chosenBundles.length + chosenOverrides.length;

  if (pendingMenus.length || pendingBundles.length || pendingOverrides.length) {
    const applyBtn = element(
      "button",
      selectedCount > 0
        ? `Apply ${selectedCount} Selected ${selectedCount === 1 ? "Setting" : "Settings"}`
        : "Apply Selected Settings",
    );
    applyBtn.type = "button";
    applyBtn.className = "btn btn-primary btn-sm";
    applyBtn.disabled = busy || selectedCount === 0;
    applyBtn.addEventListener("click", () => {
      if (busy || !connected || !radio || !selectedCount) return;
      const lines = [
        ...chosenMenus.map(m => `Menu ${m.menu}: ${m.currentValue} → ${m.targetValue}`),
        ...chosenOverrides.map(k => `Reset Menu ${k.menu}: ${k.formattedCurrent} → ${k.formattedOverrideTarget || k.formattedDefault}`),
        ...chosenBundles.map(b => `${b.title} (${b.changes.length} shortcut slots)`),
      ];
      if (!confirm(`Write these settings to the radio?\n${lines.join("\n")}\nThere is no automatic retry or rollback.`)) {
        return;
      }
      run(`Applying and verifying ${selectedCount} ${selectedCount === 1 ? "setting" : "settings"}…`, async () => {
        const checkConnected = () => {
          if (!connected || radio.disconnected) throw new Error("Disconnected.");
        };
        const menuWrites = [
          ...chosenMenus.map(item => ({
            menu: item.menu,
            currentValue: item.currentValue,
            targetValue: item.targetValue,
            keepAcceptDefaults: Boolean(item.keepAcceptDefaults),
          })),
          ...chosenOverrides
            .filter(item => item.overrideTarget !== undefined && item.overrideTarget !== item.currentValue)
            .map(item => ({
              menu: item.menu,
              currentValue: item.currentValue,
              targetValue: item.overrideTarget,
              keepAcceptDefaults: Boolean(item.canResetAcceptDefault),
            })),
        ];
        const maskResetsOnly = chosenOverrides.filter(
          item => item.canResetAcceptDefault && (item.overrideTarget === undefined || item.overrideTarget === item.currentValue)
        );

        const preflightItems = [
          ...menuWrites.map(item => ({ menu: item.menu, currentValue: item.currentValue, targetValue: item.targetValue })),
          ...maskResetsOnly.map(item => ({
            menu: item.menu,
            currentValue: item.currentValue,
            targetValue: item.overrideTarget ?? item.defaultValue ?? item.currentValue,
          })),
        ];

        if (preflightItems.length) {
          const preflightBaseline = Object.fromEntries(preflightItems.map(item => [item.menu, item.currentValue]));
          const preflightDesired = Object.fromEntries(preflightItems.map(item => [item.menu, item.targetValue]));
          const fresh = await radio.cat.reviewMenus(preflightDesired);
          for (const item of preflightItems) {
            if (fresh[item.menu] !== preflightBaseline[item.menu]) {
              if (upgradeMenuChecks) upgradeMenuChecks[item.menu] = fresh[item.menu];
              menuValues.set(item.menu, fresh[item.menu]);
            }
          }
          assertMenuBaselineUnchanged(preflightBaseline, fresh);
        }

        if (menuWrites.length) {
          const reviewedBaseline = Object.fromEntries(menuWrites.map(item => [item.menu, item.currentValue]));
          const desired = Object.fromEntries(menuWrites.map(item => [item.menu, item.targetValue]));
          const keepAcceptDefaults = upgradeMenuBusDefaultMask
            ? menuWrites.filter(item => item.keepAcceptDefaults).map(item => item.menu)
            : [];
          await radio.cat.applyMenus(
            reviewedBaseline,
            desired,
            checkConnected,
            (id, stateLabel) => { quickSetupMenuStatuses[id] = stateLabel; },
            keepAcceptDefaults.length ? { keepAcceptDefaults } : undefined,
          );
          for (const item of menuWrites) {
            if (upgradeMenuChecks) upgradeMenuChecks[item.menu] = item.targetValue;
            menuValues.set(item.menu, item.targetValue);
            quickSetupMenuStatuses[item.menu] = "Verified";
          }
        }

        for (const item of maskResetsOnly) {
          checkConnected();
          const expectedValue = item.overrideTarget ?? item.defaultValue ?? item.currentValue;
          quickSetupMenuStatuses[item.menu] = "Uncertain";
          upgradeMenuBusDefaultMask = await radio.cat.resetMenuBusAcceptDefault(item.menu);
          const readback = await radio.cat.readMenu(item.menu);
          if (readback !== expectedValue) {
            if (upgradeMenuChecks) upgradeMenuChecks[item.menu] = readback;
            menuValues.set(item.menu, readback);
            throw new Error(`Menu ${item.menu} read-back did not match expected default (${expectedValue}, got ${readback}).`);
          }
          if (upgradeMenuChecks) upgradeMenuChecks[item.menu] = readback;
          menuValues.set(item.menu, readback);
          quickSetupMenuStatuses[item.menu] = "Verified";
        }

        if (upgradeMenuBusDefaultMask && (menuWrites.some(w => menuBusSlotIndex(w.menu) >= 0) || maskResetsOnly.length)) {
          upgradeMenuBusDefaultMask = await radio.cat.readMenuBusDefaultMask();
        }

        for (const bundle of chosenBundles) {
          checkConnected();
          const previousCurrent = current;
          const result = await applyFkBundle(radio.cat, bundle, current, { checkConnected });
          current = result.current;
          quickSetupBundleStatuses[bundle.id] = "Verified";
          if (draft.protocolVersion === 1) {
            const bundleSlotIds = new Set(Object.keys(bundle.slots));
            const preservedEdits = blank(draft.name || "My FT-891 layout");
            let hasPreservedEdits = false;
            for (const key of editable(draft)) {
              if (bundleSlotIds.has(key.id)) continue;
              const binding = bindingAt(key);
              const priorBinding = previousCurrent && bindingFor(key.id, previousCurrent[key.id]);
              if (binding && (!priorBinding || keyOf(binding) !== keyOf(priorBinding))) {
                (preservedEdits.configuration[key.bank] ??= {})[key.slot] = binding;
                hasPreservedEdits = true;
              }
            }
            if (draft.configuration.multi?.NORMAL) {
              (preservedEdits.configuration.multi ??= {}).NORMAL = draft.configuration.multi.NORMAL;
              hasPreservedEdits = true;
            }
            draft = overlay(preservedEdits, current);
            draftState = hasPreservedEdits ? "Unsaved" : "Last read";
          }
        }

        renderMenus();
        return `Verified ${selectedCount} ${selectedCount === 1 ? "setting" : "settings"} over CAT.`;
      });
    });
    actionsRow.append(applyBtn);
  }

  if (canCheckMenus) {
    const btn = element("button", `Check preset settings (${reads.menus.join(", ")})`);
    btn.type = "button";
    btn.className = "btn btn-secondary btn-sm";
    btn.disabled = busy;
    btn.addEventListener("click", checkMenusAction);
    actionsRow.append(btn);
  } else if (upgradeMenuChecks !== null && reads.menus.length > 0) {
    const btn = element("button", "Re-check");
    btn.type = "button";
    btn.className = "btn btn-ghost btn-sm";
    btn.disabled = busy;
    btn.addEventListener("click", checkMenusAction);
    actionsRow.append(btn);
  }

  if (actionsRow.childElementCount) el.append(actionsRow);
  el.hidden = false;
}

function refresh() {
  const count = changes().length;
  $("connection").textContent = connected ? "USB connected" : "Offline";
  syncRadioDowngradeWarning();
  syncUpgradeBanner();
  $("connect-intro").textContent = current
    ? Object.keys(current).length + " shortcuts read · Stay in idle receive. Don’t use the radio panel."
    : connected ? "FT-891 connected. Menu settings and button assignments use separate USB sessions."
      : supported ? "Start with your radio’s shortcuts or design a preset offline below."
        : "USB requires Web Serial and Web Locks (Chrome, Edge, or Firefox 151+ on desktop). You can still edit presets offline.";
  $("connect-menu-cue").hidden = !(connected && !current);
  $("preset-new").hidden = Boolean(current);
  $("radio-setup").hidden = connected || !supported;
  $("radio-setup").disabled = busy;
  connect.disabled = $("radio-baud").disabled = !supported || connected || busy;
  $("usb-controls").hidden = !connected;
  $("radio-connected").hidden = $("radio-read").hidden = !current;
  disconnect.disabled = !radio || radio.disconnected;
  $("radio-read").disabled = busy || !current;
  $("preset-editor").inert = busy;
  $("backup-open").disabled = busy;
  $("radio-warning").hidden = !unknown();
  $("preset-save").disabled = $("preset-export").disabled = $("preset-copy").disabled = Boolean(unknown());
  $("diff-count").textContent = count ? `${count} pending ${count === 1 ? "change" : "changes"}` : "No changes from the last read.";
  $("radio-revert").hidden = !count;
  preview.disabled = busy || !count;
  preview.textContent = count ? `Review ${count} ${count === 1 ? "change" : "changes"}` : "Review changes";
  apply.disabled = busy || !plan?.changed.length;
  $("radio-review").hidden = apply.disabled;
  preview.hidden = !apply.disabled;
  if (!apply.disabled) {
    const list = $("radio-keys");
    list.replaceChildren();
    for (const id of plan.changed) {
      const label = value => actionText(bindingFor(id, value));
      const row = element("li", "");
      row.append(element("strong", labelFor(id)), element("span", "Radio: " + label(plan.current[id])), element("span", "Preset: " + label(plan.desired[id])));
      list.append(row);
    }
    apply.textContent = `Write ${count} ${count === 1 ? "shortcut" : "shortcuts"}…`;
  }
  refreshMenuControls();
  refreshMenuReview();
}

function invalidatePreview(reason = "Preset changed. Review again before writing.") {
  radio?.invalidate();
  if (plan) message.textContent = reason;
  plan = null;
  clearMenuReview("Review cleared. Read again to compare.");
  refresh();
}

async function run(progress, action, { statusNode = message, focusTo } = {}) {
  if (busy) return;
  clearImport();
  busy = true;
  plan = null;
  clearMenuReview("Review cleared. Read again to compare.");
  statusNode.textContent = progress;
  error.textContent = "";
  refresh();
  try {
    statusNode.textContent = await action();
  } catch (problem) {
    error.textContent = problem.name === "NotFoundError" ? "Port selection cancelled." : problem.message;
    statusNode.textContent = "";
  } finally {
    if (radio.disconnected) {
      const warning = await radio.close();
      if (warning) error.textContent += " " + warning;
      compare.close();
      picker.close();
      if (unknown()) error.textContent += " Unrecognized shortcuts weren’t copied. This is a partial preset.";
      radio = current = plan = null;
      const wasConnected = connected;
      if (wasConnected) menuStatus.textContent = "Disconnected. Menu values cleared.";
      connected = false;
      menuValues.clear();
      upgradeMenuChecks = null;
      upgradeMenuBusDefaultMask = null;
      resetQuickSetupSelections();
      upgradeBannerDismissed = false;
      clearMenuReview();
      menuReviewStatus.textContent = "";
      if (wasConnected) {
        message.textContent = "Disconnected.";
        renderMenus();
      }
    }
    busy = false;
    render();
    if (!picker.open && !compare.open) {
      const result = focusTo?.isConnected && !focusTo.disabled ? focusTo : statusNode;
      (plan?.changed.length ? $("radio-heading") : menuReview?.changed.length ? $("menu-review-heading") : error.textContent ? error : result).focus();
    }
  }
}

function stop(reason) {
  if (!radio) return;
  if (busy) {
    compare.close();
    return radio.close();
  }
  return run("Disconnecting…", async () => {
    await radio.close();
    if (reason) throw reason;
  });
}

function useRadio() {
  showDraft(overlay(blank("My FT-891 layout"), current), "Last read", "");
}
function compareDraft() {
  showDraft(overlay(draft, current), "Unsaved", "Compared with this radio. Only differences are marked.");
}
function setOptions(open) {
  $("usb-options").hidden = !open;
  const setup = $("radio-setup");
  setup.setAttribute("aria-expanded", String(open));
  setup.textContent = open ? "Hide USB options" : "Connect over USB…";
  setup.classList.toggle("btn-primary", !open);
  setup.classList.toggle("btn-secondary", open);
}
$("radio-setup").addEventListener("click", () => setOptions($("usb-options").hidden));
connect.addEventListener("click", () => {
  radio = new PresetRadio(stop);
  run("Select the Enhanced USB CAT port…", async () => {
    // V2 uses a separate Menu session. Never discover or apply FK in it.
    const snapshot = await radio.connect(Number($("radio-baud").value), draft.protocolVersion === 1 ? editorKeys : []);
    setOptions(false);
    connected = true;
    upgradeMenuChecks = null;
    upgradeMenuBusDefaultMask = null;
    resetQuickSetupSelections();
    upgradeBannerDismissed = false;
    if (radio.versions) rememberNewerRadioVersions(radio.versions);
    menuStatus.textContent = "";
    if (!snapshot) {
      renderMenus();
      return "Connected. No writes sent.";
    }
    if (pendingUpgradeHandoff) {
      const handoff = pendingUpgradeHandoff;
      pendingUpgradeHandoff = null;
      current = snapshot;
      if (stageLayeredUpgrade(handoff)) {
        return `${handoff.bannerTitle} ready to review. Only the updated bank will change — click Review changes below.`;
      }
      useRadio();
      return "Shortcuts read. Requested upgrade bank is not available on this radio.";
    }
    if (draftState !== "Draft") {
      const problem = incompatible(draft, snapshot);
      $("compare-info").textContent = `Open preset: ${draft.name || "Untitled"}. ${problem || "Compare to keep your edits and fill omitted shortcuts from the radio."}`;
      $("compare-keep").disabled = Boolean(problem);
      compare.showModal();
      // Keep the original draft independent until the operator chooses.
      const choice = await new Promise(resolve => compare.addEventListener("close", () => resolve(compare.returnValue), { once: true }));
      compare.returnValue = "";
      if (!choice || radio.disconnected) {
        await radio.close();
        return "";
      }
      current = snapshot;
      if (choice === "keep") compareDraft();
      else useRadio();
    } else {
      current = snapshot;
      useRadio();
    }
    return "Shortcuts read. No writes sent.";
  });
});
$("compare-start").addEventListener("click", () => {
  if (draftState !== "Unsaved" || confirm("Discard unsaved edits and start from the radio?")) compare.close("start");
});
$("compare-keep").addEventListener("click", () => compare.close("keep"));
$("compare-cancel").addEventListener("click", () => compare.close());
disconnect.addEventListener("click", () => stop());
window.addEventListener("pagehide", () => stop());
$("radio-revert").addEventListener("click", () => {
  if (confirm("Revert all pending shortcuts to the last read? No writes will be sent.")) useRadio();
});
$("radio-read").addEventListener("click", () => {
  if ((changes().length || draftState === "Unsaved") && !confirm("Replace your preset with a fresh read? Unsaved edits will be discarded.")) return;
  run("Reading shortcuts…", async () => {
    current = await radio.read();
    useRadio();
    return "Refreshed from radio. No writes sent.";
  });
});
preview.addEventListener("click", () => run("Checking your changes…", async () => {
  if (!current || draft.protocolVersion !== 1) return "Only v1 button presets can be compared over USB.";
  const source = draft;
  const intent = blank("Pending changes");
  for (const key of changes()) (intent.configuration[key.bank] ??= {})[key.slot] = bindingAt(key);
  const result = await radio.preview(intent, current);
  if (source !== draft) return "Preset changed. Review again.";
  // Refresh untouched cells, never include them in the write plan.
  if (draftState === "Saved" && Object.keys(current).some(id => current[id] !== result.current[id])) draftState = "Unsaved";
  current = result.current;
  draft = overlay({ ...source, configuration: intent.configuration }, current);
  // A legacy file can carry plain MULTI, but it never enters the write plan.
  if (source.configuration.multi?.NORMAL) (draft.configuration.multi ??= {}).NORMAL = source.configuration.multi.NORMAL;
  plan = result;
  return plan.changed.length ? "Review the differences. No writes sent." : "All shortcuts already match. No writes needed.";
}));
apply.addEventListener("click", () => {
  const confirmed = plan;
  if (!confirmed || draft.protocolVersion !== 1) return;
  const summary = confirmed.changed.map(id => `${labelFor(id)}: ${actionText(bindingFor(id, confirmed.current[id]))} → ${actionText(bindingFor(id, confirmed.desired[id]))}`).join("\n");
  if (!confirm(`Write only these shortcuts to the radio?\n${summary}\nThere is no automatic rollback.`)) {
    message.textContent = "Cancelled. No writes sent.";
    return;
  }
  run("Checking, writing and verifying each change…", async () => {
    const result = await radio.apply(confirmed);
    current = result.current;
    upgradeApplyNotice = "Shortcuts applied! Click “Save locally” below to keep this layout synced with your personalized My Cockpit & 1-Page Go-Bag Card in the Operating Manual.";
    return result.message;
  });
});

showDraft(blank(""), "Draft", "");
syncMenuChips();
listSaved();
if ((pendingUpgradeHandoff || pendingPresetQuery) && supported) setOptions(true);
syncUpgradeBanner();
