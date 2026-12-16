import { FRAM_SIZE } from "./fram_backup.js";
import { backupDraft, inspectBackup } from "./preset_backup.js";
import { example } from "./preset_data.js";
import { bindingFor, copyConfiguration, labelFor, PresetRadio } from "./preset_radio.js";
import { VersionError } from "./preset_json.js";
import {
  actions, assigned, describe, destinations, inPicker, keyOf, layoutConflict, offered, panelStep, readPreset, serializePreset, setBinding,
} from "./preset_model.js";

const $ = id => document.getElementById(id);
const name = $("preset-name");
const saved = $("preset-saved");
const fileInput = $("preset-file");
const filter = $("layout-filter");
const picker = $("layout-action");
const prefix = "ft891-button-preset-v1:";
let draft;
let selected;
let draftState;

function status(message, error = "") {
  $("preset-status").textContent = message;
  $("preset-error").textContent = error;
  $("layout-required").hidden = true;
  picker.removeAttribute("aria-invalid");
  name.removeAttribute("aria-invalid");
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function actionText(binding) {
  const { type, id, label } = describe(binding);
  if (type === "menu") return `Menu ${id} · ${label}`;
  if (type === "function") return `F-LIST · ${label} (${id})`;
  return `${type} · ${label}`;
}

const group = $("layout-group");
const deck = $("layout-keys");
const groups = Map.groupBy(destinations, key => key.group);
for (const title of groups.keys()) group.add(new Option(title, title));
const help = {
  favorites: "Hold F + tap a key with Menu Favorites. MOX, TX Watch and both manual ATAS directions need a release and can’t be Favorites.",
  plain: "One set of A/B/C keys across all modes. Stock choices are F-LIST functions.",
  pages: "With Soft-key pages, each page can have different Menu or F-LIST shortcuts. F + CLAR switches pages.",
  modes: "Separate F-LIST keys for SSB, CW, DATA (including RTTY) and FM (including AM). These replace page 1, not page 2.",
  multi: "With Idle MULTI, Normal turns only when the knob is idle. Shift means hold F and turn. Choose adjustable functions or editable menus. Turning can immediately change a setting.",
};
const bindingAt = ({ bank, slot }) => draft.configuration[bank]?.[slot];
const outsidePicker = key => bindingAt(key) && !inPicker(key, describe(bindingAt(key)), radio);
const browse = $("mods-browse");
let current, radio;
let busy = false;

function showMods() {
  const target = selected;
  const binding = bindingAt(target);
  const rows = radio?.choicesFor(target);
  const list = $("mods-actions");
  list.replaceChildren();
  $("layout-mods").hidden = !current?.[target.id] || radio?.disconnected;
  browse.textContent = `Browse MODS · ${target.label}`;
  browse.hidden = Boolean(rows);
  browse.disabled = busy || picker.disabled || browse.hidden || $("layout-mods").hidden;
  $("mods-status").textContent = !rows ? "" : rows.length
    ? `MODS for ${target.label} · Choosing a shortcut only edits the draft.`
    : `No MODS shortcuts offered over USB for ${target.label}. The panel may still have tools.`;
  for (const { value, action, assignable } of rows ?? []) {
    const reason = !action ? "Unknown to this editor" : !assignable ? "Not assignable here" : "";
    const button = element("button", [action ? actionText(action) : value, reason].filter(Boolean).join(" · "));
    button.value = value;
    button.disabled = Boolean(reason) || busy || picker.disabled;
    button.setAttribute("aria-pressed", String(Boolean(action && binding && keyOf(action) === keyOf(binding))));
    button.addEventListener("click", () => {
      if (button.disabled || !button.isConnected || target !== selected || radio?.choicesFor(target) !== rows) return;
      assign(keyOf(action));
      list.querySelector('[aria-pressed="true"]').focus();
    });
    list.append(button);
  }
}

function updatePicker() {
  filter.placeholder = ["plain", "modes"].includes(selected.bank) ? "WDH, speed, notch…" : "16-03, power, WDH…";
  const words = filter.value.trim().toLowerCase().split(/\s+/);
  const menu = document.createElement("optgroup");
  const functions = document.createElement("optgroup");
  menu.label = "Numbered Menu";
  functions.label = "F-LIST";
  let count = 0;
  for (const action of actions) {
    const eligible = offered(selected.bank, action);
    if (!eligible && !(selected.bank === "favorites" && action.excluded)) continue;
    const text = actionText(action);
    if (!words.every(word => text.toLowerCase().includes(word))) continue;
    const option = new Option(text + (!eligible ? " · unavailable" : ""), keyOf(action));
    option.disabled = !eligible;
    if (eligible) count++;
    (action.type === "menu" ? menu : functions).append(option);
  }
  const hint = new Option(count ? "Choose a shortcut…" : "No eligible matches", "");
  hint.disabled = true;
  picker.replaceChildren(hint);
  if (menu.childElementCount) picker.append(menu);
  if (functions.childElementCount) picker.append(functions);
  $("layout-count").textContent = `${count} ${count === 1 ? "match" : "matches"}`;
  syncSelection();
}

function syncSelection() {
  const binding = bindingAt(selected);
  for (const key of deck.children) key.setAttribute("aria-pressed", String(key.value === selected.slot));
  $("layout-label").textContent = `Assign ${selected.label}`;
  $("layout-omit").disabled = !binding;
  $("layout-readout").textContent = `${selected.label} → ${binding ? actionText(binding) : "Leave alone"}`;
  picker.value = binding ? keyOf(binding) : "";
  if (picker.selectedIndex < 0) picker.value = "";
  const conflict = layoutConflict([...assigned(draft.configuration), selected]);
  picker.disabled = filter.disabled = Boolean(conflict);
  const warning = $("layout-warning");
  warning.textContent = [
    conflict && `${conflict} Choose Leave alone for conflicting assignments first, or start a new preset.`,
    current && !current[selected.id] && `${selected.label} isn’t available over USB on this radio. You can still plan offline.`,
    outsidePicker(selected) && "Kept in your preset, but outside this picker. Preview checks whether the radio accepts it.",
  ].filter(Boolean).join(" ");
  warning.hidden = !warning.textContent;
  showMods();
}

function draftTitle() {
  $("draft-title").textContent = `${draftState} · ${draft.name || "Untitled"}`;
}

function render() {
  draftTitle();
  for (const option of group.options) {
    const keys = groups.get(option.value);
    const available = current ? ` · ${keys.filter(key => current[key.id]).length} on radio` : "";
    option.textContent = `${option.value} · ${keys.filter(bindingAt).length}/${keys.length} set${available}`;
  }
  const { bank } = selected;
  $("layout-gesture").textContent = bank === "favorites" ? "HOLD F + TAP" : selected.group;
  $("layout-help").textContent = help[bank];
  groups.get(selected.group).forEach((key, index) => {
    const button = deck.children[index];
    const binding = bindingAt(key);
    const label = binding ? actionText(binding) : "Leave alone";
    const title = bank === "multi" ? (key.slot === "SHIFT" ? "Shift" : "Normal")
      : bank === "favorites" ? key.label : key.slot.at(-1);
    button.setAttribute("aria-label", `${key.label} · ${label}`);
    button.replaceChildren(element("strong", title), element("span", label));
    if (binding) button.append(element("small", binding.type === "function" ? describe(binding).label.split(" · ")[0] : binding.id));
  });
  syncSelection();
  const steps = $("layout-steps");
  const list = $("layout-bindings");
  steps.replaceChildren();
  list.replaceChildren();
  const hybrid = draft.configuration.pages && draft.configuration.modes;
  $("panel-hybrid").hidden = !hybrid;
  for (const key of assigned(draft.configuration)) {
    const binding = bindingAt(key);
    const edit = element("button", "");
    const notes = [outsidePicker(key) && "outside picker", current && !current[key.id] && "not on radio"].filter(Boolean);
    edit.append(element("strong", key.label), element("span", [actionText(binding), ...notes].join(" · ")));
    edit.addEventListener("click", () => selectGroup(key, true));
    list.append(edit);
    if (hybrid && (key.bank === "pages" || key.bank === "modes")) continue;
    const step = element("p", panelStep(key, binding));
    step.prepend(element("strong", key.label));
    steps.append(step);
  }
  if (!list.childElementCount) list.textContent = steps.textContent = "No shortcuts selected.";
}

function selectGroup(key, focus = false) {
  selected = key;
  group.value = key.group;
  deck.replaceChildren();
  for (const target of groups.get(key.group)) {
    const button = document.createElement("button");
    button.value = target.slot;
    button.addEventListener("click", () => {
      selected = target;
      filter.value = "";
      updatePicker();
    });
    deck.append(button);
  }
  filter.value = "";
  updatePicker();
  render();
  if (focus) deck.querySelector('[aria-pressed="true"]').focus();
}
group.addEventListener("change", () => {
  const keys = groups.get(group.value);
  selectGroup(keys.find(bindingAt) || keys.find(key => current?.[key.id]) || keys[0]);
});

function load(preset, state, message, focus) {
  if (draftState === "Unsaved" && !confirm("Discard unsaved changes to this draft?")) return;
  const initial = !draft;
  draft = preset;
  draftChanged();
  draftState = state;
  name.value = preset.name;
  selectGroup(assigned(preset.configuration)[0] || destinations.find(key => key.id === "FAV,B"), !initial && !focus);
  status(message);
  focus?.focus();
}

function assign(key) {
  draft = setBinding(draft, selected, key, radio);
  draftChanged();
  draftState = "Unsaved";
  render();
  status(`${selected.label}: ${key ? actionText(bindingAt(selected)) : "left alone"}. Unsaved changes.`);
}
filter.addEventListener("input", updatePicker);
picker.addEventListener("change", () => {
  if (picker.value) assign(picker.value);
});
$("layout-omit").addEventListener("click", () => {
  assign("");
  picker.focus();
});
name.addEventListener("input", () => {
  draftChanged();
  draft = { ...draft, name: name.value };
  draftState = "Unsaved";
  draftTitle();
  status("Unsaved changes.");
});

function draftProblem() {
  if (!draft.name || !draft.name.isWellFormed() || [...draft.name].length > 80) {
    return { field: name, message: "Enter a name of 1–80 characters." };
  }
  if (!Object.keys(draft.configuration).length) {
    return { field: picker, message: "Choose at least one shortcut." };
  }
}

function output() {
  const problem = draftProblem();
  if (!problem) return serializePreset(draft);
  status("", problem.message);
  problem.field.setAttribute("aria-invalid", "true");
  $("layout-required").hidden = problem.field !== picker;
  problem.field.focus();
}

// One complete v1 file per key. Never rewrite a collection on import, or
// interpret another tool's local data as presets.
function listSaved() {
  saved.replaceChildren();
  try {
    const keys = Object.keys(localStorage).filter(key => key.startsWith(prefix)).sort();
    for (const key of keys) saved.add(new Option(key.slice(prefix.length), key));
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
  const key = prefix + draft.name;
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
    if (prefix + preset.name !== saved.value) throw new Error();
    load(preset, "Saved", "Opened from this browser.");
  } catch {
    status("", "Couldn’t read that saved preset. Your draft is unchanged.");
  }
});
$("preset-delete").addEventListener("click", () => {
  const key = saved.value;
  if (!key.startsWith(prefix)) return;
  const title = key.slice(prefix.length);
  if (!confirm(`Delete “${title}” from this browser? The current draft will stay open.`)) return;
  try {
    localStorage.removeItem(key);
  } catch {
    status("", "Couldn’t delete that preset. Browser storage is unavailable.");
    return;
  }
  if (draftState === "Saved" && draft.name === title) {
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
  link.download = "ft-891-preset.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status("Exported v1 JSON. Saved presets were not changed.");
});
// File reads may finish after cancellation, a newer import or an edit. Drop
// both pending reads and visible backup choices whenever the draft changes.
const backupFile = $("backup-file");
const backupStatus = $("backup-status");
const backupUse = $("backup-use");
const choices = $("backup-choices");
let importRevision = 0;
const backupRows = new Map();
function clearImport(message = "") {
  importRevision++;
  backupRows.clear();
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
    for (const row of rows) {
      const { key, binding, source } = row;
      const label = element("label", "");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.autocomplete = "off";
      box.value = key.id;
      backupRows.set(box, row);
      label.append(box, element("span", `${source} · ${key.label} → ${actionText(binding)}`));
      choices.append(label);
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
  try {
    if (file.size > 16384) throw new RangeError();
    const preset = readPreset(await file.arrayBuffer());
    if (revision !== importRevision) return;
    load(preset, "Unsaved", "Imported as a draft. Save locally to keep a copy here.");
  } catch (error) {
    if (revision !== importRevision) return;
    let reason = error.message;
    if (error instanceof VersionError) reason = "Expected protocolVersion 1.";
    else if (error instanceof RangeError) reason = "Maximum file size is 16,384 bytes.";
    else if (error instanceof TypeError || error instanceof SyntaxError) reason = "Use UTF-8 JSON with unique keys and no BOM.";
    status("", `Import failed. ${reason} Your draft is unchanged.`);
  }
});
$("preset-new").addEventListener("click", () => {
  load({ protocolVersion: 1, radio: "FT-891", name: "", configuration: {} }, "Draft", "New draft. Choose a shortcut and a name.");
});
function showExample() {
  load(example, "Example", "Example · Only F+B changes. Menu 16-03 opens HF CW power without changing the watts.");
}
$("preset-example").addEventListener("click", showExample);
const invalidatePreview = setupRadio();
showExample();
listSaved();

function setupRadio() {
  const connect = $("radio-connect");
  const disconnect = $("radio-disconnect");
  const baud = $("radio-baud");
  const copy = $("radio-copy");
  const preview = $("radio-preview");
  const apply = $("radio-apply");
  const message = $("radio-status");
  const error = $("radio-error");
  if (!navigator.serial || !navigator.locks) {
    message.textContent = "Connection requires Web Serial and Web Locks over HTTPS or localhost. You can still edit offline and use the front-panel steps.";
    return () => {};
  }

  let plan;
  const label = (id, value) => {
    const binding = bindingFor(id, value);
    return binding ? actionText(binding) : value;
  };
  function refresh() {
    $("backup-open").disabled = busy;
    connect.disabled = baud.disabled = Boolean(radio);
    disconnect.disabled = !radio || radio.disconnected;
    $("radio-connected").hidden = !current;
    $("radio-read").disabled = preview.disabled = busy;
    apply.disabled = busy || !plan?.changed.length;
    if (!current) return;
    const unknown = Object.entries(current).some(([id, value]) => !bindingFor(id, value));
    $("radio-warning").hidden = !unknown;
    copy.disabled = busy || unknown;
    $("radio-heading").textContent = plan ? `Preview · ${draft.name}` : "Last read from radio";
    const list = $("radio-keys");
    list.replaceChildren();
    for (const [id, value] of Object.entries(current)) {
      const row = document.createElement("li");
      const change = plan?.changed.includes(id);
      if (change) row.className = "radio-change";
      let state = "Current";
      if (plan) state = change ? "Change" : plan.desired[id] ? "Already matches" : "Leave alone";
      row.append(element("strong", `${labelFor(id)} · ${state}`));
      row.append(element("span", `Radio: ${label(id, value)}`));
      if (change) row.append(element("span", `Preset: ${label(id, plan.desired[id])}`));
      list.append(row);
    }
  }

  async function run(progress, action, browseTarget) {
    if (busy) return;
    if (!$("backup-cancel").hidden) clearImport("Backup preview cleared for USB activity.");
    busy = true;
    plan = null;
    message.textContent = progress;
    error.textContent = "";
    refresh();
    showMods();
    try {
      message.textContent = await action();
    } catch (problem) {
      error.textContent = problem.name === "NotFoundError" ? "Port selection cancelled." : problem.message;
      message.textContent = "Preview unavailable.";
    } finally {
      if (radio.disconnected) {
        const warning = await radio.close();
        if (warning) error.textContent += ` ${warning}`;
        message.textContent = "Disconnected.";
        radio = current = plan = null;
      }
      busy = false;
      refresh();
      render();
      // On narrow screens the diff and errors can be above the triggering button.
      if (document.activeElement === document.body || $("preset-radio").contains(document.activeElement)) {
        if (selected === browseTarget && radio?.choicesFor(selected)) $("mods-status").focus();
        else message.focus();
      }
    }
  }

  function stop(reason) {
    if (!radio) return;
    // An interrupted apply owns the result, including any unconfirmed write.
    if (busy) return radio.close();
    return run("Disconnecting…", async () => {
      await radio.close();
      if (reason) throw reason;
    });
  }

  connect.addEventListener("click", () => {
    radio = new PresetRadio(stop);
    run("Select the Enhanced USB CAT port…", async () => {
      current = await radio.connect(Number(baud.value));
      return "Connected · Layout read. Your draft is unchanged.";
    });
  });
  browse.addEventListener("click", () => {
    const target = selected;
    run(`Checking MODS for ${target.label}…`, async () => {
      await radio.browse(target);
      return "MODS checked. No writes sent. Preview before applying.";
    }, target);
  });
  disconnect.addEventListener("click", () => stop());
  window.addEventListener("pagehide", () => stop());
  $("radio-read").addEventListener("click", () => run("Reading layout…", async () => {
    current = await radio.read();
    return "Layout refreshed. Your draft is unchanged.";
  }));
  copy.addEventListener("click", () => {
    load({ protocolVersion: 1, radio: "FT-891", name: "My FT-891 layout", configuration: copyConfiguration(current) },
      "Unsaved", "Copied from the radio. Name your draft and save locally or export JSON.", name);
  });
  preview.addEventListener("click", () => run("Checking the entire draft and reading the layout…", async () => {
    const problem = draftProblem();
    if (problem) throw new Error(problem.message);
    const source = draft;
    const result = await radio.preview(source);
    current = result.current;
    if (source !== draft) return "Draft changed. Preview again.";
    plan = result;
    return plan.changed.length ? `Review changes to ${plan.changed.map(labelFor).join(", ")}. No writes sent.`
      : "All requested shortcuts already match. No writes needed.";
  }));
  apply.addEventListener("click", () => {
    const confirmed = plan;
    const changes = plan.changed.map(id => `${labelFor(id)}: ${plan.current[id]} → ${plan.desired[id]}`).join("\n");
    const warning = plan.changed.some(id => !bindingFor(id, plan.current[id]))
      ? "This editor can’t recreate the unfamiliar shortcut. " : "";
    if (!confirm(`${warning}Write these shortcuts to the radio?\n${changes}\nThere is no automatic rollback.`)) {
      message.textContent = "Cancelled. No writes sent.";
      return;
    }
    run("Checking for panel edits, then writing and verifying each change…", async () => {
      const result = await radio.apply(confirmed);
      current = result.current;
      return result.message;
    });
  });
  refresh();
  return (reason = "Draft changed. Preview again.") => {
    radio?.invalidate();
    if (!plan && !(current && !busy && error.textContent)) return;
    error.textContent = "";
    plan = null;
    message.textContent = reason;
    refresh();
  };
}
