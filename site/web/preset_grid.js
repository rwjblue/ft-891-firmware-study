import { actions, describe, editorKeys, inPicker, keyOf } from "./preset_model.js";
import { actionInfo, searchActions } from "./preset_search.js";
import { setupPanel } from "./preset_panel.js";

const $ = id => document.getElementById(id);
const letter = key => key.bank === "multi" ? "MULTI" : key.slot.at(-1);
const shifted = key => key.bank === "favorites" || key.slot === "SHIFT";
const titles = { favorites: "Hold F", plain: "Tap" };
const title = key => titles[key.bank] ?? key.group;
const shortModes = { SSB: "SSB", CW: "CW", "DATA / RTTY": "DATA", "FM / AM": "FM" };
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
  const browseButton = $("picker-mods");
  const results = $("picker-results");
  const cells = new Map();
  let selected, active, session, choices, hybrid = false;
  // Shared Favorites and MULTI don't own a page. Remember the preview page
  // (and active mode bank or non-shifted row) independently of the radio.
  let pages = [], page, modeGroup, lastMain;
  const isPage1 = group => group === "Page 1" || (hybrid && group !== "Page 2");
  const pageLabel = group => group === "Page 2" ? "Page 2" : "Page 1";
  const otherPage = () => {
    if (hybrid && pages.includes("Page 2")) return page === "Page 2" ? (modeGroup ?? pages[0]) : "Page 2";
    return pages.find(group => group !== page);
  };
  const nextPageLabel = () => {
    const next = otherPage();
    return next ? pageLabel(next) : undefined;
  };

  function pageKey(group) {
    const row = [...cells.keys()].filter(key => key.group === group);
    return row.find(key => active && letter(key) === letter(active)) ?? row[0];
  }

  function panelKey(control) {
    const keys = [...cells.keys()].filter(key => !cells.get(key).disabled && (control === "F" ? shifted(key) : letter(key) === control));
    if (control === "F") return keys.find(k => active && letter(k) === letter(active)) ?? keys[0];
    if (pages.length >= 2 && letters.includes(control)) {
      // Never substitute a different page for a missing or locked button.
      const group = active?.bank === "favorites" ? active.group : page;
      return keys.find(k => k.group === group);
    }
    return keys.find(k => k.group === active?.group) ?? keys[0];
  }
  const panel = setupPanel($("preset-panel"), control => {
    if (control === "CLAR") return highlight(pageKey(otherPage()));
    if (control === "F" && active?.bank === "favorites") {
      const targetGroup = pages.length >= 2 ? page : lastMain;
      if (targetGroup) return highlight(pageKey(targetGroup));
    }
    const button = cells.get(panelKey(control));
    if (control === "F") button?.focus();
    else button?.click();
  }, control => preview(control ? panelKey(control) : active));

  function highlight(key) {
    active = key;
    if (key && key.bank !== "favorites" && key.bank !== "multi") lastMain = key.group;
    if (key?.bank === "pages" || (hybrid && key?.bank === "modes")) {
      page = key.group;
      if (hybrid && key.bank === "modes") modeGroup = key.group;
    }
    preview(key);
  }

  function preview(key) {
    for (const [target, button] of cells) button.toggleAttribute("data-preview", target === key);
    const keys = [...cells.keys()];
    const available = [...letters, "F", "MULTI"].filter(panelKey);
    const labels = letters.map(c => {
      const cell = keys.find(k => k.group === key?.group && letter(k) === c);
      return cells.get(cell)?.dataset.code || "—";
    });
    const multiKey = keys.find(k => k.bank === "multi");
    const dialLabel = multiKey ? cells.get(multiKey)?.dataset.code || "—" : undefined;
    const modeBadge = hybrid && key?.bank === "modes" ? shortModes[key.group] : undefined;
    panel({ key: key && letter(key), shift: key ? shifted(key) : false, labels, modeBadge, dialLabel,
      page: page ? pageLabel(page) : undefined, nextPage: nextPageLabel(),
      caption: key ? key.bank === "multi" ? key.label : title(key) : "Preset", available });
  }

  function list() {
    const matches = searchActions(choices.filter(a => !category.value || actionInfo(a).category === category.value), input.value);
    $("layout-count").textContent = matches.length === 1 ? "1 match" : `${matches.length} matches`;
    results.replaceChildren();
    results.scrollTop = 0;
    const query = input.value.trim();
    const hasMods = choices.some(action => action.buildSpecific);
    const matchesHiddenMods = Boolean(query && !hasMods && searchActions(actions.filter(a => a.buildSpecific), query).length);
    if (matchesHiddenMods) {
      $("mods-status").textContent = session && !session.choicesFor(selected)
        ? "Looking for MODS shortcuts? Choose Check radio for MODS… to list installed tools for this button."
        : !session
          ? "MODS shortcuts (such as Quick Tune or SWR Sweep) appear after connecting over USB to compatible firmware."
          : "";
    } else if (!browsedEmpty) {
      $("mods-status").textContent = "";
    }
    if (!matches.length) results.append(node("p", "No matches. Try another name or category."));
    for (const action of matches) {
      const button = node("button", "");
      button.value = keyOf(action);
      button.append(node("strong", actionText(action)), node("span", actionInfo(action).description));
      button.tabIndex = results.childElementCount ? -1 : 0;
      results.append(button);
    }
  }

  let browsedEmpty = false;
  function populate(browsed = false) {
    choices = actions.filter(action => inPicker(selected, action, session, hybrid));
    const groups = [...new Set(choices.map(action => actionInfo(action).category))].sort();
    category.replaceChildren(new Option("All categories", ""), ...groups.map(value => new Option(value, value)));
    const canBrowseMods = Boolean(session && !session.choicesFor(selected));
    if (canBrowseMods) category.add(new Option("Browse MODS…", "browse"));
    if (browseButton) {
      browseButton.hidden = !canBrowseMods;
      browseButton.disabled = false;
    }
    const hasMods = groups.includes("MODS");
    browsedEmpty = browsed && !hasMods;
    $("mods-status").textContent = browsedEmpty ? "No MODS shortcuts offered for this button." : "";
    if (browsed && hasMods) category.value = "MODS";
    if (!browsed) input.value = "";
    list();
  }

  async function runBrowse() {
    const target = selected;
    $("mods-status").textContent = "Reading available MODS shortcuts…";
    category.disabled = true;
    if (browseButton) browseButton.disabled = true;
    results.replaceChildren();
    await browse(target);
    category.disabled = false;
    if (!dialog.open || target !== selected) return;
    populate(true);
    input.focus();
  }

  input.addEventListener("input", list);
  category.addEventListener("change", async () => {
    $("mods-status").textContent = "";
    if (category.value !== "browse") return list();
    await runBrowse();
  });
  browseButton?.addEventListener("click", () => {
    if (browseButton.disabled) return;
    $("mods-status").textContent = "";
    runBrowse();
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
    hybrid = Boolean(current ? radio?.hybrid : layout === "hybrid" || layout === "file");
    if (!session) {
      dialog.close();
      results.replaceChildren();
    }
    deck.replaceChildren();
    cells.clear();
    const keys = editorKeys.filter(key => current ? key.id in current :
      ["favorites", "multi", layout].includes(key.bank) ||
      (layout === "hybrid" && (key.bank === "modes" || key.slot.startsWith("P2"))) ||
      (layout === "file" && ["modes", "pages"].includes(key.bank)));
    const rows = Map.groupBy(keys, key => key.group);
    const order = [...rows.values()].sort(([a], [b]) => {
      const rank = key => key.bank === "multi" ? 3 : key.bank === "favorites" ? 2 : key.bank === "pages" && key.slot.startsWith("P2") ? 1 : 0;
      return rank(a) - rank(b);
    });
    pages = order.filter(([key]) => key.bank === "pages" || (hybrid && key.bank === "modes")).map(([key]) => key.group);
    if (!pages.includes(page)) page = pages[0];
    if (!pages.includes(modeGroup) || modeGroup === "Page 2") modeGroup = pages.find(isPage1);
    const mainGroups = order.filter(([key]) => key.bank !== "favorites" && key.bank !== "multi").map(([key]) => key.group);
    if (!mainGroups.includes(lastMain)) lastMain = mainGroups[0];
    const favorites = keys.some(key => key.bank === "favorites");
    $("layout-help").textContent = "Select a shortcut to edit it. " + (otherPage()
      ? "CLAR switches preview pages. On the radio, use F + CLAR." + (favorites ? " Hold F shortcuts are shared." : "")
      : "The panel previews your preset.");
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
      if (otherPage() && first.bank === "favorites") heading.append(node("small", "Both pages"));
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
