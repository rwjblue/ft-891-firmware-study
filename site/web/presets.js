import { example, slots } from "./preset_data.js";
import { bindingFor, FavoritesRadio } from "./preset_favorites.js";
import { VersionError } from "./preset_json.js";
import { actions, describe, keyOf, panelStep, readPreset, serializePreset, setFavorite } from "./preset_model.js";

const $ = id => document.getElementById(id);
const name = $("preset-name");
const saved = $("preset-saved");
const fileInput = $("preset-file");
const filter = $("favorite-filter");
const picker = $("favorite-action");
const prefix = "ft891-button-preset-v1:";
let draft;
let selected;
let draftState;

function status(message, error = "") {
  $("preset-status").textContent = message;
  $("preset-error").textContent = error;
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

function destination(bank, slot) {
  if (bank === "multi") return slot === "SHIFT" ? "Hold F + turn MULTI" : "Turn MULTI";
  if (bank === "plain") return `Plain ${slot}`;
  const group = slot.slice(0, -1);
  const label = { P1: "Page 1", P2: "Page 2", FM: "FM/AM", DATA: "Data/RTTY" }[group] || group;
  return `${label} · ${slot.at(-1)}`;
}

function updatePicker() {
  const words = filter.value.trim().toLowerCase().split(/\s+/);
  const menu = document.createElement("optgroup");
  const functions = document.createElement("optgroup");
  menu.label = "Numbered Menu";
  functions.label = "F-LIST";
  let count = 0;
  for (const action of actions) {
    if (action.buildSpecific) continue;
    const text = actionText(action);
    if (!words.every(word => text.toLowerCase().includes(word))) continue;
    const option = new Option(text + (action.excluded ? " · unavailable" : ""), keyOf(action));
    option.disabled = Boolean(action.excluded);
    if (!option.disabled) count++;
    (action.type === "menu" ? menu : functions).append(option);
  }
  const hint = new Option(count ? "Choose a shortcut…" : "No eligible matches", "");
  hint.disabled = true;
  picker.replaceChildren(hint);
  if (menu.childElementCount) picker.append(menu);
  if (functions.childElementCount) picker.append(functions);
  $("favorite-count").textContent = `${count} available`;
  syncSelection();
}

function syncSelection() {
  const slot = selected;
  for (const key of $("favorite-keys").children) key.setAttribute("aria-pressed", String(key.value === slot));
  $("favorite-label").textContent = `Assign F+${slot}`;
  const current = draft.configuration.favorites?.[slot];
  $("favorite-omit").disabled = !current;
  $("favorite-readout").textContent = `F+${slot} → ${current ? actionText(current) : "Leave alone"}`;
  picker.value = current ? keyOf(current) : "";
  if (picker.selectedIndex < 0) picker.value = "";
}

function draftTitle() {
  $("draft-title").textContent = `${draftState} · ${draft.name || "Untitled"}`;
}

function render() {
  invalidatePreview();
  draftTitle();
  const { favorites = {}, ...others } = draft.configuration;
  const steps = $("favorite-steps");
  steps.replaceChildren();
  for (const key of $("favorite-keys").children) {
    const slot = key.value;
    const binding = favorites[slot];
    const label = binding ? actionText(binding) : "Leave alone";
    key.setAttribute("aria-label", `F+${slot} · ${label}`);
    key.replaceChildren(element("strong", `F+${slot}`), element("span", label));
    if (!binding) continue;
    const short = binding.type === "function" ? describe(binding).label.split(" · ")[0] : binding.id;
    key.append(element("small", short));
    const step = element("p", panelStep(slot, binding));
    step.prepend(element("strong", `F+${slot}`));
    steps.append(step);
  }
  if (!steps.childElementCount) steps.textContent = "All three Favorites are left alone.";
  const list = $("other-bindings");
  list.replaceChildren();
  for (const [bank, bindings] of Object.entries(others)) {
    for (const [slot, binding] of Object.entries(bindings)) {
      list.append(element("li", `${destination(bank, slot)} → ${actionText(binding)}`));
    }
  }
  $("preset-other").hidden = !list.childElementCount;
}

function load(preset, state, message, focus) {
  if (draftState === "Unsaved" && !confirm("Discard unsaved changes to this draft?")) return;
  const initial = !draft;
  draft = preset;
  draftState = state;
  name.value = preset.name;
  selected = slots.find(slot => preset.configuration.favorites?.[slot]) || "B";
  filter.value = "";
  updatePicker();
  render();
  status(message);
  if (!initial) (focus || $("favorite-keys").querySelector('[aria-pressed="true"]')).focus();
}

for (const slot of slots) {
  const button = document.createElement("button");
  button.value = slot;
  button.addEventListener("click", () => {
    selected = slot;
    filter.value = "";
    updatePicker();
  });
  $("favorite-keys").append(button);
}
for (const action of actions.filter(action => action.buildSpecific)) {
  $("preset-examples").append(element("li", actionText(action)));
}

function assign(key) {
  draft = setFavorite(draft, selected, key);
  draftState = "Unsaved";
  syncSelection();
  render();
  status(`F+${selected}: ${key ? actionText(draft.configuration.favorites[selected]) : "left alone"}. Unsaved changes.`);
}
filter.addEventListener("input", updatePicker);
picker.addEventListener("change", () => assign(picker.value));
$("favorite-omit").addEventListener("click", () => {
  assign("");
  picker.focus();
});
name.addEventListener("input", () => {
  invalidatePreview();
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
$("preset-import").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (!file) return;
  try {
    if (file.size > 16384) throw new RangeError();
    const preset = readPreset(await file.arrayBuffer());
    load(preset, "Unsaved", "Imported as a draft. Save locally to keep a copy here.");
  } catch (error) {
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

  let radio, current, plan;
  let busy = false;
  const label = value => bindingFor(value) ? actionText(bindingFor(value)) : value;
  function refresh() {
    connect.disabled = baud.disabled = Boolean(radio);
    disconnect.disabled = !radio || radio.disconnected;
    $("radio-connected").hidden = !current;
    $("radio-read").disabled = preview.disabled = busy;
    apply.disabled = busy || !plan?.changed.length;
    if (!current) return;
    const unknown = Object.values(current).some(value => !bindingFor(value));
    $("radio-warning").hidden = !unknown;
    copy.disabled = busy || unknown;
    $("radio-heading").textContent = plan ? `Preview · ${draft.name}` : "Last read from radio";
    const list = $("radio-keys");
    list.replaceChildren();
    for (const slot of slots) {
      const row = document.createElement("li");
      const change = plan?.changed.includes(slot);
      let state = current[slot] ? "Current" : "Unavailable";
      if (plan && current[slot]) state = change ? "Change" : plan.desired[slot] ? "Already matches" : "Leave alone";
      row.append(element("strong", `F+${slot} · ${state}`));
      if (current[slot]) row.append(element("span", `Radio: ${label(current[slot])}`));
      if (change) row.append(element("span", `Preset: ${label(plan.desired[slot])}`));
      list.append(row);
    }
  }

  async function run(progress, action) {
    if (busy) return;
    busy = true;
    plan = null;
    message.textContent = progress;
    error.textContent = "";
    refresh();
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
      // On narrow screens the diff and errors can be above the triggering button.
      if (document.activeElement === document.body || $("preset-radio").contains(document.activeElement)) message.focus();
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
    radio = new FavoritesRadio(stop);
    run("Select the Enhanced USB CAT port…", async () => {
      current = await radio.connect(Number(baud.value));
      return "Connected · Favorites read. Your draft is unchanged.";
    });
  });
  disconnect.addEventListener("click", () => stop());
  window.addEventListener("pagehide", () => stop());
  $("radio-read").addEventListener("click", () => run("Reading Favorites…", async () => {
    current = await radio.read();
    return "Favorites refreshed. Your draft is unchanged.";
  }));
  copy.addEventListener("click", () => {
    const favorites = Object.fromEntries(Object.entries(current).map(([slot, value]) => [slot, bindingFor(value)]));
    load({ protocolVersion: 1, radio: "FT-891", name: "My FT-891 Favorites", configuration: { favorites } },
      "Unsaved", "Copied from the radio. Name your draft and save locally or export JSON.", name);
  });
  preview.addEventListener("click", () => run("Checking the entire draft and reading Favorites…", async () => {
    const problem = draftProblem();
    if (problem) throw new Error(problem.message);
    const source = draft;
    const result = await radio.preview(source);
    current = result.current;
    if (source !== draft) return "Draft changed. Preview again.";
    plan = result;
    return plan.changed.length ? `Review changes to ${plan.changed.map(slot => `F+${slot}`).join(", ")}. No writes sent.`
      : "All requested Favorites already match. No writes needed.";
  }));
  apply.addEventListener("click", () => {
    const confirmed = plan;
    const changes = plan.changed.map(slot => `F+${slot}: ${plan.current[slot]} → ${plan.desired[slot]}`).join("\n");
    const warning = plan.changed.some(slot => !bindingFor(plan.current[slot]))
      ? "This editor can’t recreate the unfamiliar shortcut. " : "";
    if (!confirm(`Write these Favorites to the radio?\n${changes}\n${warning}There is no automatic rollback.`)) {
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
  return () => {
    if (!plan) return;
    plan = null;
    message.textContent = "Draft changed. Preview again.";
    refresh();
  };
}
