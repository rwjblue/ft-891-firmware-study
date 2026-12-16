import { actions, describe, editorKeys, inPicker, keyOf } from "./preset_model.js";
import { actionInfo, searchActions } from "./preset_search.js";
import { setupPanel } from "./preset_panel.js";

const $ = id => document.getElementById(id);
const letter = key => key.bank === "multi" ? "MULTI" : key.slot.at(-1);
const shifted = key => key.bank === "favorites" || key.slot === "SHIFT";
const titles = { favorites: "Hold F", plain: "Tap" };
const title = key => titles[key.bank] ?? key.group;
const letters = ["A", "B", "C"];

function node(tag, text) {
  const result = document.createElement(tag);
  result.textContent = text;
  return result;
}

function parts(binding) {
  const { label, type, id } = describe(binding);
  if (type === "menu") return [id, label];
  const [code, ...rest] = label.split(" · ");
  return [code, rest.join(" · ")];
}

export const actionText = binding => parts(binding).join(" · ");

// The drawing and the picker both point to real grid cells. Neither handles CAT.
export function setupGrid({ edit, browse }) {
  const deck = $("layout-keys");
  const dialog = $("shortcut-picker");
  const input = $("layout-filter");
  const category = $("picker-category");
  const results = $("picker-results");
  const cells = new Map();
  let selected, active, session, choices;
  // Hovering the panel must not change which page or mode the next key edits.
  function panelKey(control) {
    const keys = [...cells.keys()].filter(key => !cells.get(key).disabled && (control === "F" ? shifted(key) : letter(key) === control));
    if (control === "F") return keys.find(k => active && letter(k) === letter(active)) ?? keys[0];
    return keys.find(k => k.group === active?.group) ?? keys[0];
  }
  const panel = setupPanel($("preset-panel"), control => {
    const button = cells.get(panelKey(control));
    if (control === "F") button?.focus();
    else button?.click();
  }, control => preview(control ? panelKey(control) : active));

  function highlight(key) {
    active = key;
    preview(key);
  }

  function preview(key) {
    for (const [target, button] of cells) button.toggleAttribute("data-preview", target === key);
    const keys = [...cells.keys()];
    const editable = keys.filter(k => !cells.get(k).disabled);
    const available = [...new Set(editable.map(letter))];
    if (editable.some(shifted)) available.push("F");
    const labels = letters.map(c => {
      const cell = keys.find(k => k.group === key?.group && letter(k) === c);
      return cells.get(cell)?.dataset.code || "—";
    });
    panel({ key: key && letter(key), shift: key ? shifted(key) : false, labels,
      caption: key ? key.bank === "multi" ? key.label : title(key) : "Preset", available });
  }

  function list() {
    const matches = searchActions(choices.filter(a => !category.value || actionInfo(a).category === category.value), input.value);
    $("layout-count").textContent = matches.length === 1 ? "1 match" : `${matches.length} matches`;
    results.replaceChildren();
    results.scrollTop = 0;
    if (!matches.length) results.append(node("p", "No matches. Try another name or category."));
    for (const action of matches) {
      const button = node("button", "");
      button.value = keyOf(action);
      button.append(node("strong", actionText(action)), node("span", actionInfo(action).description));
      button.tabIndex = results.childElementCount ? -1 : 0;
      results.append(button);
    }
  }

  function populate(browsed = false) {
    choices = actions.filter(action => inPicker(selected, action, session));
    const groups = [...new Set(choices.map(action => actionInfo(action).category))].sort();
    category.replaceChildren(new Option("All categories", ""), ...groups.map(value => new Option(value, value)));
    if (session && !session.choicesFor(selected)) category.add(new Option("Browse MODS…", "browse"));
    const hasMods = groups.includes("MODS");
    $("mods-status").textContent = browsed && !hasMods ? "No MODS shortcuts offered for this button." : "";
    if (browsed && hasMods) category.value = "MODS";
    if (!browsed) input.value = "";
    list();
  }

  input.addEventListener("input", list);
  category.addEventListener("change", async () => {
    $("mods-status").textContent = "";
    if (category.value !== "browse") return list();
    const target = selected;
    $("mods-status").textContent = "Reading available MODS shortcuts…";
    category.disabled = true;
    results.replaceChildren();
    await browse(target);
    category.disabled = false;
    if (!dialog.open || target !== selected) return;
    populate(true);
    input.focus();
  });
  dialog.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const fromInput = event.target === input;
    if (!fromInput && !results.contains(event.target)) return;
    const first = results.querySelector("button");
    if (!first) return;
    if (fromInput && input.value.trim() && event.key === "Enter") {
      event.preventDefault();
      first.click();
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    if (event.key === "ArrowUp") (fromInput ? results.lastElementChild : event.target.previousElementSibling ?? input).focus();
    else (fromInput ? first : event.target.nextElementSibling)?.focus();
  });
  function choose(value) {
    const target = selected;
    dialog.close();
    edit(target, value);
    (cells.get(target) ?? $("layout-group")).focus();
  }
  results.addEventListener("click", event => {
    const option = event.target.closest("button");
    if (dialog.open && option) choose(option.value);
  });
  $("picker-close").addEventListener("click", () => dialog.close());
  $("layout-omit").addEventListener("click", () => choose(""));

  function cell(key, binding, previous, unknown) {
    const button = node("button", "");
    cells.set(key, button);
    button.value = key.id;
    const [code, label] = binding ? parts(binding) : unknown ? ["Locked", unknown] : ["+", "Leave alone"];
    button.dataset.code = binding ? code : "—";
    button.dataset.letter = letter(key);
    const text = binding ? actionText(binding) : label;
    const target = key.bank === "plain" ? "Button " + letter(key) : key.label;
    button.setAttribute("aria-label", `${target}: ${text}${previous ? `, changed from ${previous}` : ""}`);
    button.append(node("strong", code), node("span", label));
    if (previous) button.append(node("small", `Was: ${previous}`));
    button.classList.toggle("pending", Boolean(previous));
    button.disabled = Boolean(unknown);
    button.addEventListener("focus", () => highlight(key));
    button.addEventListener("pointerenter", () => highlight(key));
    button.addEventListener("click", () => {
      selected = key;
      highlight(key);
      $("layout-label").textContent = `Change ${target}`;
      $("layout-readout").textContent = `In preset: ${text}`;
      $("layout-omit").hidden = session ? !previous : !binding;
      $("layout-omit").textContent = session ? "Undo change" : "Leave alone";
      populate();
      dialog.showModal();
      input.focus();
    });
    return button;
  }

  return function render({ layout, current, radio, bindingAt, previous }) {
    session = current ? radio : null;
    if (!session) {
      dialog.close();
      results.replaceChildren();
    }
    deck.replaceChildren();
    cells.clear();
    const keys = editorKeys.filter(key => current ? key.id in current :
      ["favorites", "multi", layout].includes(key.bank) || (layout === "file" && (key.bank === "modes" || key.slot.startsWith("P2"))));
    const rows = Map.groupBy(keys, key => key.group);
    const order = [...rows.values()].sort(([a], [b]) => {
      const rank = key => key.bank === "multi" ? 2 : key.bank === "favorites" ? 1 : 0;
      return rank(a) - rank(b);
    });
    const pages = keys.some(key => key.bank === "pages");
    const favorites = keys.some(key => key.bank === "favorites");
    $("layout-help").textContent = "Select a shortcut to edit it. The panel previews your preset." +
      (pages ? " F + CLAR switches pages on the radio." : "") + (pages && favorites ? " Hold F shortcuts are shared." : "");
    if (order.some(([key]) => key.bank !== "multi")) {
      const head = node("div", "");
      head.className = "grid-head";
      head.append(node("span", ""), ...letters.map(c => node("strong", c)));
      deck.append(head);
    }
    for (const group of order) {
      const first = group[0];
      const row = node("div", "");
      const multi = first.bank === "multi";
      row.className = multi ? "dial-row" : "key-row";
      const heading = node("strong", multi ? first.label : title(first));
      if (pages && first.bank === "favorites") heading.append(node("small", "Both pages"));
      row.append(heading);
      const slots = multi ? group : letters.map(c => group.find(key => letter(key) === c));
      for (const key of slots) {
        row.append(key ? cell(key, bindingAt(key), previous(key), bindingAt(key) ? null : current?.[key.id]) : node("span", ""));
      }
      deck.append(row);
    }
    highlight(cells.has(active) ? active : cells.keys().next().value);
  };
}
