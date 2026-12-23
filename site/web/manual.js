/**
 * Holistic FT-891 Operating Manual web-book controller (/manual.html).
 *
 * Defaults to FT-891 Open Firmware (Recommended) and adapts seamlessly to Stock
 * V01-10 or any decoded Menu 18-01 build code / custom mod selection.
 * Zero innerHTML; clean-room MIT implementation.
 */

import {
  PATCH_BY_ID,
  RECOMMENDED_PATCH_IDS,
  catalogSelectionQuery,
  isRecommendedSelection,
  retiredBuildMods,
} from "./catalog.js";
import { encodeBuildCode } from "./build_id.js";
import { encodeBuildCodeV2 } from "./build_code_v2.js";
import { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } from "./firmware_distribution.js";
import { groupUpdates, noteText } from "./decoder_changes.js";
import { buildOperatorManualPdf, manualPdfFilename } from "./manual_pdf.js";
import {
  buildMasterPanelSpec,
  buildOperatorCheatSheet,
  renderFrontPanelSvg,
  renderSingleLcdSvg,
} from "./mod_previews.js";
import { createNavRecipeUpdater, selectionLinks } from "./selection_links.js";
import {
  compareRecipeChangelog,
  parseVersionInput,
  versionCode,
} from "./version_report.js";
import {
  buildManualBook,
  parseManualPageQuery,
} from "./manual_chapters.js";
import {
  listSavedBrowserPresets,
  parseCockpitPreset,
} from "./manual_cockpit.js";

const $ = (id) => document.getElementById(id);

function el(tag, className = "", text = "") {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function todayIsoLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function summarizeBuildChanges({ decoded, changelogIndex }) {
  if ((!decoded?.date && decoded?.version !== 2) || !Array.isArray(changelogIndex?.entries)) return null;
  const { installedMods, providerConsumers, updatesAfterDate, sameDayUpdates, updatesAfterRevision } =
    compareRecipeChangelog({ decoded, changelogIndex });
  const flatten = (entries) => {
    const { groups } = groupUpdates(installedMods, entries, providerConsumers);
    const items = [];
    for (const group of groups) {
      for (const entry of group.entries) {
        const { summary, source } = noteText(entry);
        items.push({ date: entry.date, modTitle: group.title, summary, source });
      }
    }
    return items;
  };
  const later = flatten(decoded.version === 2 ? updatesAfterRevision : updatesAfterDate);
  const sameDay = flatten(sameDayUpdates);
  if (later.length === 0 && sameDay.length === 0) return null;
  const code = versionCode(decoded);
  return {
    buildCode: code,
    buildDate: decoded.date,
    ...(decoded.version === 2 ? { revision: decoded.revision } : {}),
    later,
    sameDay,
    decoderHref: `./decoder.html?code=${encodeURIComponent(code)}`,
  };
}

function isValidChangelogIndex(data) {
  return (
    Array.isArray(data?.entries) &&
    data.entries.every(
      (entry) =>
        Array.isArray(entry?.mods) &&
        typeof entry.date === "string" &&
        typeof entry.summary === "string" &&
        typeof entry.source === "string"
    )
  );
}

function initManualPage() {
  const root = $("manual-page");
  if (!root) return;

  const initial = parseManualPageQuery(window.location.search, window.location.hash);
  const state = {
    selectedIds: new Set(initial.selectedIds),
    decodedFromUrl: initial.decodedFromUrl,
    highlightDiff: initial.highlightDiff,
    queryError: initial.queryError,
    changelogIndex: null,
    buildChanges: null,
    menuFilter: "all", // "all" | "modified" | sectionId ("01".."18")
    menuQuery: "",
    savedPrintMenuState: null,
    cockpit: null,
    savedPresets: [],
    book: null,
  };

  let rerenderMenuTable = null;

  const updateNavRecipes = createNavRecipeUpdater(document, [
    "./flash.html",
    "./features.html",
    "./simulator.html",
  ]);

  let currentControlCards = new Map();
  let currentMenuRows = new Map();

  function activeLinks() {
    const ordered = [...state.selectedIds];
    const hasCustom = Boolean(state.decodedFromUrl?.custom);
    const hasUnknown = Boolean(state.decodedFromUrl?.unknownBits?.length);
    const hasRetired = Boolean(state.decodedFromUrl && retiredBuildMods(state.decodedFromUrl.modIds || []).length);
    return selectionLinks(ordered, {
      blocked: hasUnknown || hasRetired,
      code: state.decodedFromUrl ? versionCode(state.decodedFromUrl) : "",
      hasCustom,
      emptyMeansStock: true,
      cleanRecommended: true,
    });
  }

  function syncUrl({ replace = true } = {}) {
    const ordered = [...state.selectedIds];
    const params = new URLSearchParams();
    if (state.decodedFromUrl) {
      params.set("code", versionCode(state.decodedFromUrl));
    } else if (ordered.length === 0) {
      params.set("preset", "stock");
    } else if (!isRecommendedSelection(ordered)) {
      const q = new URLSearchParams(catalogSelectionQuery(ordered));
      for (const [k, v] of q.entries()) params.set(k, v);
    }
    if (state.highlightDiff) params.set("diff", "1");
    const hash = window.location.hash || "";
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${hash}`;
    if (replace) window.history.replaceState(null, "", next);
    else window.history.pushState(null, "", next);
  }

  function refreshBuildChanges() {
    state.buildChanges = state.decodedFromUrl && state.changelogIndex
      ? summarizeBuildChanges({ decoded: state.decodedFromUrl, changelogIndex: state.changelogIndex })
      : null;
  }

  function modTagLabels(modIds) {
    return (modIds || [])
      .map((id) => PATCH_BY_ID[id]?.shortName || id)
      .filter(Boolean);
  }

  function appendDiffBadge(container, modIds) {
    if (!modIds?.length) return;
    const badge = el("span", "manual-diff-badge");
    const names = modTagLabels(modIds);
    badge.textContent = names.length <= 2
      ? `Open Firmware · ${names.join(" + ")}`
      : `Open Firmware · ${names[0]} +${names.length - 1}`;
    container.appendChild(badge);
  }

  function jumpToElement(target) {
    if (!target) return;
    if (target.id) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${target.id}`);
    }
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.classList.remove("is-flash-target");
    void target.offsetWidth;
    target.classList.add("is-flash-target");
    window.setTimeout(() => target.classList.remove("is-flash-target"), 1600);
    // Collapse mobile sidebar if open
    const sidebar = $("manual-sidebar");
    const toggle = $("manual-nav-toggle");
    if (sidebar.classList.contains("is-open")) {
      sidebar.classList.remove("is-open");
      toggle.setAttribute("aria-expanded", "false");
    }
  }

  function jumpToControl(fpId) {
    const card = currentControlCards.get(fpId);
    if (card) jumpToElement(card);
  }

  function expectedBuildCode(build) {
    if (build.isStock) return "";
    if (build.buildCode) return build.buildCode;
    if (!build.ordered.length) return "";
    try {
      const dist = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
      const selectable = build.visibleMods.map((m) => m.id);
      if (dist && selectable.length) return encodeBuildCodeV2(dist, selectable, false);
    } catch {
      // Fall back to legacy v1 encoding when outside current v2 distribution.
    }
    try {
      return encodeBuildCode({ date: todayIsoLocal(), modIds: build.ordered, custom: false }).code;
    } catch {
      return "";
    }
  }

  function renderBuildBar(book) {
    const { build } = book;
    $("manual-build-label").textContent = build.label;

    const codeDisplay = build.isStock
      ? "V01-10 (Stock)"
      : expectedBuildCode(build) || "Custom";

    const metaParts = [];
    if (build.isStock) {
      metaParts.push("Menu 18-01: V01-10", "All controls & menus stock");
    } else {
      metaParts.push(`Menu 18-01: ${codeDisplay}`);
      if (build.buildDate) metaParts.push(`Built ${build.buildDate}`);
      metaParts.push(`${build.visibleMods.length} ${build.visibleMods.length === 1 ? "feature" : "features"}`);
      if (build.boards.length) metaParts.push(`Boards: ${build.boards.join(" + ")}`);
      if (build.isPartial) metaParts.push("Partial reference (custom/unknown)");
    }
    if (state.cockpit) {
      metaParts.push(`Preset: ${state.cockpit.name}`);
    }
    $("manual-build-meta").textContent = metaParts.join(" · ");
    $("btn-manual-clear-preset").hidden = !state.cockpit;

    const select = $("manual-build-select");
    const customOpt = select.querySelector('option[value="custom"]');
    if (build.isRecommended && !state.decodedFromUrl) {
      select.value = "recommended";
      if (customOpt) customOpt.hidden = true;
    } else if (build.isStock && !state.decodedFromUrl) {
      select.value = "stock";
      if (customOpt) customOpt.hidden = true;
    } else {
      if (customOpt) {
        customOpt.hidden = false;
        customOpt.textContent = build.buildCode
          ? `Build ${build.buildCode}`
          : build.isRecommended
            ? "Decoded Recommended"
            : `Custom (${build.visibleMods.length} features)`;
      }
      select.value = "custom";
    }

    $("manual-diff-toggle").checked = state.highlightDiff;
    root.classList.toggle("is-diff-mode", state.highlightDiff);

    const links = activeLinks();
    updateNavRecipes(links.nav);

    const cheatPdfBtn = $("btn-manual-cheat-pdf");
    const cheatPdfDesc = $("manual-cheat-pdf-desc");
    const hasRetired = build.retiredMods.length > 0;
    cheatPdfBtn.disabled = hasRetired;
    cheatPdfBtn.title = hasRetired
      ? "Mod-Only Summary PDF is unavailable for build codes containing retired features; use Full Operating Manual (Print / PDF) instead."
      : "";
    cheatPdfDesc.textContent = hasRetired
      ? "Unavailable for builds containing retired features — use Full Operating Manual (Print / PDF) instead."
      : "Compact vector PDF listing just the Open Firmware mods in this build.";

    const quickRef = $("link-manual-quick-ref");
    if (links.mods.query) {
      const q = new URLSearchParams(links.mods.query);
      q.set("view", "manual");
      quickRef.href = `./features.html?${q}`;
    } else if (state.decodedFromUrl?.canonicalCode) {
      const q = new URLSearchParams({ code: state.decodedFromUrl.canonicalCode, view: "manual" });
      quickRef.href = `./features.html?${q}`;
    } else {
      quickRef.href = "./features.html?view=manual";
    }

    const qErr = $("manual-query-error");
    if (state.queryError) {
      qErr.textContent = state.queryError;
      qErr.hidden = false;
    } else {
      qErr.textContent = "";
      qErr.hidden = true;
    }
  }

  function renderPrintCover(book, sheet) {
    const cover = $("manual-print-cover");
    cover.replaceChildren();
    const { build, chapters } = book;
    const codeDisplay = build.isStock
      ? "V01-10 (Stock)"
      : expectedBuildCode(build) || "Custom";

    cover.append(
      el("div", "manual-cover-brand mono", "FT-891 OPEN FIRMWARE · ft891.n1rwj.com/manual.html"),
      el("h1", "manual-cover-title", "FT-891 Operating Manual"),
      el("p", "manual-cover-lead", build.label)
    );

    const dl = el("dl", "manual-cover-meta");
    for (const [k, v] of [
      ["Edition", build.isStock ? "Stock Yaesu" : build.isRecommended ? "Recommended" : "Custom"],
      ["Menu 18-01 Code", codeDisplay],
      ["Date", build.buildDate || todayIsoLocal()],
      ["Boards", build.boards.length ? build.boards.join(" + ") : "Stock"],
    ]) {
      const box = el("div");
      box.append(el("dt", "", k), el("dd", k.includes("Code") ? "mono" : "", v));
      dl.appendChild(box);
    }
    cover.appendChild(dl);

    if (sheet.warnings.length > 0) {
      const warn = el("div", "manual-cover-warn");
      warn.appendChild(el("strong", "", "Safety & Hardware Notices"));
      const ul = el("ul");
      for (const w of sheet.warnings) {
        const li = el("li");
        li.append(el("strong", "", `${w.modName}: `), document.createTextNode(w.text));
        ul.appendChild(li);
      }
      warn.appendChild(ul);
      cover.appendChild(warn);
    }

    cover.appendChild(el("h2", "manual-cover-toc-title", "Contents"));
    const ol = el("ol", "manual-cover-toc");
    for (const ch of chapters) {
      const li = el("li");
      li.append(el("strong", "", `Chapter ${ch.number}: ${ch.title}`), el("span", "", ` — ${ch.summary}`));
      ol.appendChild(li);
    }
    cover.appendChild(ol);
  }

  function renderNotices(book, sheet) {
    const host = $("manual-notices");
    host.replaceChildren();

    if (book.build.isPartial) {
      const partial = el("section", "manual-notice manual-notice-warn");
      partial.appendChild(el("strong", "manual-notice-title", "Partial Catalog Reference"));
      const reasons = [];
      if (book.build.hasCustom) reasons.push("local custom patches");
      if (book.build.unknownBits.length) reasons.push(`unrecognized catalog bit(s) [${book.build.unknownBits.join(", ")}]`);
      if (book.build.retiredModNames.length) reasons.push(`retired catalog feature(s) [${book.build.retiredModNames.join(", ")}]`);
      partial.appendChild(
        el(
          "p",
          "small",
          `This build code includes ${reasons.join(" and ")} that are not documented in this catalog. Controls or menus may differ from what is described below.`
        )
      );
      host.appendChild(partial);
    }

    if (state.buildChanges) {
      const bc = state.buildChanges;
      const box = el("section", "manual-notice manual-notice-warn");
      const buildPoint = bc.revision ? `distribution ${bc.revision}` : bc.buildDate;
      box.appendChild(
        el(
          "strong",
          "manual-notice-title",
          bc.later.length > 0
            ? `Current manual · ${bc.later.length} ${bc.later.length === 1 ? "update" : "updates"} to these features since ${buildPoint}`
            : `Current manual · ${bc.sameDay.length} ${bc.sameDay.length === 1 ? "update" : "updates"} on ${bc.buildDate}`
        )
      );
      const p = el("p", "small");
      p.append(
        document.createTextNode(
          `This manual reflects current firmware. Your build (${bc.buildCode}${buildPoint ? `, ${buildPoint}` : ""}) may differ — check OPERATOR_MANUAL.pdf in your backup ZIP or `
        )
      );
      const a = el("a", "", "review changes in My Firmware →");
      a.href = bc.decoderHref;
      p.append(a, document.createTextNode("."));
      box.appendChild(p);
      host.appendChild(box);
    }

    if (sheet.warnings.length > 0) {
      const warn = el("section", "manual-notice manual-notice-safety");
      warn.appendChild(el("strong", "manual-notice-title", "Safety & Hardware Notices"));
      const ul = el("ul", "manual-notice-list small");
      for (const w of sheet.warnings) {
        const li = el("li");
        li.append(el("strong", "", `${w.modName}: `), document.createTextNode(w.text));
        ul.appendChild(li);
      }
      warn.appendChild(ul);
      host.appendChild(warn);
    }
  }

  function renderCockpitSection() {
    const host = $("manual-cockpit");
    host.replaceChildren();
    const cockpit = state.cockpit;
    if (!cockpit) {
      host.hidden = true;
      return;
    }
    host.hidden = false;

    const head = el("div", "manual-cockpit-head");
    const titles = el("div");
    titles.append(
      el("span", "manual-chapter-kicker mono", `MY COCKPIT · PRESET V${cockpit.protocolVersion}`),
      el("h2", "manual-cockpit-title", cockpit.name),
      el(
        "p",
        "small muted",
        `${cockpit.buttonCount} custom button ${cockpit.buttonCount === 1 ? "binding" : "bindings"} · ${cockpit.menuCount} saved ${cockpit.menuCount === 1 ? "menu setting" : "menu settings"}. Highlighted throughout Chapter 2 and Chapter 9 below.`
      )
    );
    const actions = el("div", "manual-cockpit-actions");
    const editLink = el("a", "btn btn-ghost btn-sm", "Edit in Presets →");
    editLink.href = "./presets.html";
    const cardBtn = el("button", "btn btn-secondary btn-sm", "Print 1-Page Card");
    cardBtn.type = "button";
    cardBtn.addEventListener("click", printCockpitCard);
    const clearBtn = el("button", "btn btn-ghost btn-sm", "Clear");
    clearBtn.type = "button";
    clearBtn.addEventListener("click", () => {
      state.cockpit = null;
      renderAll();
    });
    actions.append(editLink, cardBtn, clearBtn);
    head.append(titles, actions);
    host.appendChild(head);

    const bankGrid = el("div", "manual-cockpit-grid");
    const addBankCard = (title, rows) => {
      if (!rows?.length) return;
      const card = el("div", "manual-info-card");
      card.appendChild(el("h3", "manual-cockpit-bank-title", title));
      const dl = el("dl", "manual-cockpit-kv");
      for (const r of rows) {
        const line = el("div", "manual-cockpit-kv-row");
        line.append(
          el("dt", "mono", r.keyLabel),
          el("dd", "small", `${r.action.short} — ${r.action.label}`)
        );
        dl.appendChild(line);
      }
      card.appendChild(dl);
      bankGrid.appendChild(card);
    };

    for (const mg of cockpit.modeGroups) {
      addBankCard(mg.title, mg.keys.map((k) => ({ keyLabel: `[${k.key}]`, action: k.action })));
    }
    if (cockpit.page1) {
      addBankCard("Page 1 Soft Keys", cockpit.page1.map((k) => ({ keyLabel: `[${k.key}]`, action: k.action })));
    }
    if (cockpit.page2) {
      addBankCard("Universal Page 2 ([F]+[CLAR])", cockpit.page2.map((k) => ({ keyLabel: `[${k.key}]`, action: k.action })));
    }
    if (cockpit.plain) {
      addBankCard("Global Soft Keys", cockpit.plain.map((k) => ({ keyLabel: `[${k.key}]`, action: k.action })));
    }
    if (cockpit.favorites) {
      addBankCard("Menu Favorites ([F] + Key)", cockpit.favorites.map((k) => ({ keyLabel: `[F]+[${k.key}]`, action: k.action })));
    }
    if (cockpit.multi) {
      addBankCard(
        "MULTI Knob Assignments",
        cockpit.multi.map((k) => ({
          keyLabel: k.key === "SHIFT" ? "[F] + MULTI" : "MULTI",
          action: k.action,
        }))
      );
    }
    if (bankGrid.childElementCount > 0) {
      host.appendChild(bankGrid);
    }

    if (cockpit.menus.length > 0) {
      host.appendChild(el("h3", "manual-subhead", "Preset Menu Settings"));
      const wrap = el("div", "manual-table-wrap");
      const table = el("table", "manual-table");
      const thead = el("thead");
      const hr = el("tr");
      hr.append(el("th", "", "Menu"), el("th", "", "Setting"), el("th", "", "Your Value"));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el("tbody");
      for (const m of cockpit.menus) {
        const tr = el("tr");
        tr.append(
          el("td", "mono manual-menu-id", m.id),
          el("td", "manual-menu-name", m.label),
          el("td", "mono manual-col-key", m.displayValue)
        );
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      host.appendChild(wrap);
    }
  }

  function renderCockpitPrintCard(book) {
    const host = $("manual-cockpit-card");
    host.replaceChildren();
    const { build, grammar } = book;
    const codeDisplay = build.isStock ? "V01-10 (Stock)" : expectedBuildCode(build) || "Custom";
    const cockpit = state.cockpit;

    const header = el("div", "cockpit-card-head");
    header.append(
      el("div", "cockpit-card-brand mono", "FT-891 GO-BAG COCKPIT CARD · ft891.n1rwj.com/manual.html"),
      el("h1", "cockpit-card-title", cockpit ? `${cockpit.name} — ${build.label}` : build.label),
      el("div", "cockpit-card-meta mono", `Menu 18-01: ${codeDisplay} · Hold [F] (${build.ordered.includes("key-bus") ? "~2 s" : "~1 s"}) for Menu · Date: ${build.buildDate || todayIsoLocal()}`)
    );
    host.appendChild(header);

    const topGrid = el("div", "cockpit-card-top");
    const fpBox = el("div", "cockpit-card-fp");
    fpBox.appendChild(
      renderFrontPanelSvg(document, buildMasterPanelSpec(build.ordered), {
        ariaLabel: "FT-891 Cockpit Card front-panel control map",
      })
    );
    topGrid.appendChild(fpBox);

    const chordBox = el("div", "cockpit-card-chords");
    chordBox.appendChild(el("h2", "", grammar.shiftChords.length ? "Active Shift & Modifier Chords" : "Core [F] Controls"));
    const ul = el("ul");
    if (grammar.shiftChords.length) {
      for (const c of grammar.shiftChords) {
        const li = el("li");
        li.append(el("strong", "mono", c.chord), document.createTextNode(` — ${c.action}`));
        ul.appendChild(li);
      }
    } else {
      for (const r of grammar.fTiming) {
        const li = el("li");
        li.append(el("strong", "mono", r.gesture), document.createTextNode(` — ${r.result}`));
        ul.appendChild(li);
      }
    }
    chordBox.appendChild(ul);
    topGrid.appendChild(chordBox);
    host.appendChild(topGrid);

    if (cockpit) {
      const cols = el("div", "cockpit-card-banks");
      const pushBank = (title, items) => {
        if (!items?.length) return;
        const box = el("div", "cockpit-card-bank");
        box.appendChild(el("h3", "", title));
        const list = el("ul");
        for (const it of items) {
          const li = el("li");
          li.append(el("strong", "mono", it.k), document.createTextNode(` ${it.v}`));
          list.appendChild(li);
        }
        box.appendChild(list);
        cols.appendChild(box);
      };
      for (const mg of cockpit.modeGroups) {
        pushBank(mg.title, mg.keys.map((k) => ({ k: `[${k.key}]`, v: `${k.action.short} (${k.action.label})` })));
      }
      if (cockpit.page1) pushBank("Page 1", cockpit.page1.map((k) => ({ k: `[${k.key}]`, v: k.action.full })));
      if (cockpit.page2) pushBank("Page 2 ([F]+[CLAR])", cockpit.page2.map((k) => ({ k: `[${k.key}]`, v: k.action.full })));
      if (cockpit.plain) pushBank("Global Soft Keys", cockpit.plain.map((k) => ({ k: `[${k.key}]`, v: k.action.full })));
      if (cockpit.favorites) pushBank("Menu Favorites", cockpit.favorites.map((k) => ({ k: `[F]+[${k.key}]`, v: k.action.full })));
      if (cockpit.multi) {
        pushBank("MULTI", cockpit.multi.map((k) => ({ k: k.key === "SHIFT" ? "[F]+MLT" : "MLT", v: k.action.full })));
      }
      if (cockpit.menus.length) {
        pushBank("Key Menu Values", cockpit.menus.slice(0, 12).map((m) => ({ k: m.id, v: `${m.label}: ${m.displayValue}` })));
      }
      host.appendChild(cols);
    } else {
      const defBox = el("div", "cockpit-card-banks");
      for (const [title, text] of [
        ["Soft Keys ([A]/[B]/[C])", grammar.softKeySummary],
        ["Tuning (MULTI + MAIN)", grammar.tuningSummary],
        ["Clarifier ([CLAR])", grammar.clarSummary],
      ]) {
        const box = el("div", "cockpit-card-bank");
        box.append(el("h3", "", title), el("p", "", text));
        defBox.appendChild(box);
      }
      host.appendChild(defBox);
    }

    host.appendChild(
      el(
        "div",
        "cockpit-card-foot mono",
        "PGM Switch: RIGHT for normal RX/CAT · Check Menu 18-01 MAIN or CAT VS; · Keep verified FRAM backup & stock ZIP"
      )
    );
  }

  function printCockpitCard() {
    root.classList.add("is-cockpit-print");
    const cleanup = () => {
      root.classList.remove("is-cockpit-print");
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    window.print();
    window.setTimeout(cleanup, 1500);
  }

  function refreshSavedPresetsUi() {
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      storage = null;
    }
    state.savedPresets = listSavedBrowserPresets(storage);
    const sel = $("manual-saved-presets");
    sel.replaceChildren();
    if (!state.savedPresets.length) {
      sel.appendChild(Object.assign(el("option", "", "No saved presets in this browser"), { value: "" }));
      $("btn-manual-load-saved").disabled = true;
      return;
    }
    for (const item of state.savedPresets) {
      const suffix = item.protocolVersion === 2 ? " · v2" : " · v1";
      sel.appendChild(Object.assign(el("option", "", item.name + suffix), { value: item.key }));
    }
    $("btn-manual-load-saved").disabled = false;
  }

  function renderToc(book) {
    const nav = $("manual-toc");
    nav.replaceChildren();
    const list = el("ol", "manual-toc-list");
    if (state.cockpit) {
      const cli = el("li", "manual-toc-chapter");
      const ca = el("a", "manual-toc-chapter-link");
      ca.href = "#manual-cockpit";
      ca.append(el("span", "manual-toc-num mono", "★"), el("span", "", `My Cockpit: ${state.cockpit.name}`));
      ca.addEventListener("click", (ev) => {
        ev.preventDefault();
        jumpToElement($("manual-cockpit"));
      });
      cli.appendChild(ca);
      list.appendChild(cli);
    }
    for (const ch of book.chapters) {
      const li = el("li", "manual-toc-chapter");
      const chLink = el("a", "manual-toc-chapter-link");
      chLink.href = `#${ch.id}`;
      chLink.append(
        el("span", "manual-toc-num mono", `${ch.number}.`),
        el("span", "", ch.shortTitle)
      );
      chLink.addEventListener("click", (ev) => {
        ev.preventDefault();
        jumpToElement(document.querySelector(`#${CSS.escape(ch.id)}`));
      });
      li.appendChild(chLink);

      if (ch.sections?.length) {
        const sub = el("ul", "manual-toc-sub");
        for (const sec of ch.sections) {
          const sli = el("li");
          const sa = el("a", "manual-toc-sub-link", sec.title);
          sa.href = `#${sec.id}`;
          sa.addEventListener("click", (ev) => {
            ev.preventDefault();
            jumpToElement(document.querySelector(`#${CSS.escape(sec.id)}`));
          });
          sli.appendChild(sa);
          sub.appendChild(sli);
        }
        li.appendChild(sub);
      }
      list.appendChild(li);
    }
    nav.appendChild(list);
  }

  function renderChapter1(ch, book) {
    const section = el("section", "manual-chapter");
    section.id = ch.id;
    section.setAttribute("aria-labelledby", `${ch.id}-heading`);

    const header = el("header", "manual-chapter-head");
    header.append(
      el("span", "manual-chapter-kicker mono", `CHAPTER ${ch.number}`),
      Object.assign(el("h2", "manual-chapter-title", ch.title), { id: `${ch.id}-heading` }),
      el("p", "manual-chapter-lead muted", ch.summary)
    );
    section.appendChild(header);

    // 1.1 Interactive Front-Panel Tour
    const panelSec = el("section", "manual-subsection");
    panelSec.id = "tour-panel";
    panelSec.append(
      el("h3", "", "Front-Panel Map"),
      el(
        "p",
        "small muted",
        book.build.isStock
          ? "Click any button or knob on the FT-891 faceplate below to jump straight to its operating reference."
          : "Highlighted controls have extended Open Firmware behavior (amber = hold modifier, blue = tap, push, or turn). Click any button or knob to jump straight to its full reference entry."
      )
    );
    const masterSpec = buildMasterPanelSpec(book.build.ordered);
    const fig = el("figure", "fp-card manual-faceplate-hero");
    fig.appendChild(
      renderFrontPanelSvg(document, masterSpec, {
        ariaLabel: "Interactive FT-891 front-panel map — click any control to jump to its reference",
        onSelectControl: jumpToControl,
      })
    );
    const figCap = el(
      "figcaption",
      "small muted",
      "Top edge: QMB, M→A, A→M, V/M, A/B, BAND, FAST, PWR/LOCK · Front face: AF/SQL, MULTI, TX/BUSY LED, 160×48 LCD, [F] [A] [B] [C] [CLAR], MAIN DIAL."
    );
    fig.appendChild(figCap);
    panelSec.appendChild(fig);
    section.appendChild(panelSec);

    // 1.2 Reading the Operating Display
    const dispSec = el("section", "manual-subsection");
    dispSec.id = "tour-display";
    dispSec.append(
      el("h3", "", "Reading the Operating Display"),
      el(
        "p",
        "small muted",
        "The 160×48 monochrome LCD keeps frequency, mode, metering, and your active soft-key row in view at all times."
      )
    );

    const lcdGrid = el("div", "manual-lcd-pair");
    const makeLcdFigure = (title, scene, isPatched) => {
      const f = el("figure", "manual-lcd-card");
      f.append(
        el("figcaption", "small mono manual-lcd-caption", title),
        renderSingleLcdSvg(document, scene, title, isPatched)
      );
      return f;
    };
    lcdGrid.append(
      makeLcdFigure("Normal Receive (RX)", ch.lcdScenes.rxScene, !book.build.isStock),
      makeLcdFigure("Transmit (TX)", ch.lcdScenes.txScene, !book.build.isStock)
    );
    dispSec.appendChild(lcdGrid);

    const zoneList = el("div", "manual-zone-grid");
    for (const z of ch.displayZones) {
      const card = el("div", z.modIds.length ? "manual-info-card has-mod-diff" : "manual-info-card");
      const head = el("div", "manual-info-card-head");
      head.appendChild(el("h4", "", z.zone));
      appendDiffBadge(head, z.modIds);
      card.append(head, el("p", "small", z.detail));
      zoneList.appendChild(card);
    }
    dispSec.appendChild(zoneList);
    section.appendChild(dispSec);

    // 1.3 LED & Rear Connections
    const rearSec = el("section", "manual-subsection");
    rearSec.id = "tour-rear";
    rearSec.append(
      el("h3", "", "LED Indicator & Rear Connections"),
      el(
        "p",
        "small",
        "The vertical LED immediately left of the LCD glows green when squelch opens / receiving a signal, glows solid red while transmitting, and flashes amber/red for warnings or active tuning."
      )
    );
    const rearList = el("dl", "manual-dl-cards");
    for (const item of ch.rearItems) {
      const row = el("div", "manual-dl-card");
      row.append(el("dt", "", item.port), el("dd", "small", item.detail));
      rearList.appendChild(row);
    }
    rearSec.appendChild(rearList);
    section.appendChild(rearSec);

    return section;
  }

  function renderChapter2(ch, book) {
    const section = el("section", "manual-chapter");
    section.id = ch.id;
    section.setAttribute("aria-labelledby", `${ch.id}-heading`);

    const header = el("header", "manual-chapter-head");
    header.append(
      el("span", "manual-chapter-kicker mono", `CHAPTER ${ch.number}`),
      Object.assign(el("h2", "manual-chapter-title", ch.title), { id: `${ch.id}-heading` }),
      el("p", "manual-chapter-lead muted", ch.summary)
    );
    section.appendChild(header);

    // 2.1 Unified Control Grammar
    const gramSec = el("section", "manual-subsection");
    gramSec.id = "controls-grammar";
    gramSec.append(
      el("h3", "", "Unified Control Grammar"),
      el(
        "p",
        "small muted",
        "Every front-panel interaction follows one consistent rhythm: [F] chooses the layer, [A]/[B]/[C] fire your shortcuts, MULTI adjusts the focused value, and MAIN DIAL tunes."
      )
    );

    const timingWrap = el("div", "manual-table-wrap");
    const timingTable = el("table", "manual-table");
    const tHead = el("thead");
    const hRow = el("tr");
    hRow.append(el("th", "", "[F] Gesture"), el("th", "", "What Happens on the Radio"));
    tHead.appendChild(hRow);
    timingTable.appendChild(tHead);
    const tBody = el("tbody");
    for (const row of ch.grammar.fTiming) {
      const tr = el("tr", row.modIds.length ? "has-mod-diff" : "");
      const td1 = el("td", "mono manual-col-key", row.gesture);
      const td2 = el("td");
      td2.appendChild(el("span", "", row.result));
      appendDiffBadge(td2, row.modIds);
      tr.append(td1, td2);
      tBody.appendChild(tr);
    }
    timingTable.appendChild(tBody);
    timingWrap.appendChild(timingTable);
    gramSec.appendChild(timingWrap);

    const pillars = el("div", "manual-zone-grid");
    for (const [title, body, mIds] of [
      ["Soft-Key Banks ([A] / [B] / [C])", ch.grammar.softKeySummary, ch.grammar.softKeyMods],
      ["Coarse & Fine Tuning (MULTI + MAIN)", ch.grammar.tuningSummary, ch.grammar.tuningMods],
      ["Clarifier (RIT / XIT)", ch.grammar.clarSummary, ch.grammar.clarMods],
    ]) {
      const card = el("div", mIds.length ? "manual-info-card has-mod-diff" : "manual-info-card");
      const head = el("div", "manual-info-card-head");
      head.appendChild(el("h4", "", title));
      appendDiffBadge(head, mIds);
      card.append(head, el("p", "small", body));
      pillars.appendChild(card);
    }
    gramSec.appendChild(pillars);
    section.appendChild(gramSec);

    // 2.2 Shift & Modifier Chords table (if any active)
    if (ch.grammar.shiftChords.length > 0) {
      const chordSec = el("section", "manual-subsection");
      chordSec.id = "controls-chords";
      chordSec.append(
        el("h3", "", "Shift & Modifier Chords"),
        el(
          "p",
          "small muted",
          "Hold the first key briefly, tap or turn the second control, then release. All active chords for this build in one table:"
        )
      );
      const wrap = el("div", "manual-table-wrap");
      const table = el("table", "manual-table");
      const thead = el("thead");
      const hr = el("tr");
      hr.append(el("th", "", "Chord"), el("th", "", "Function"), el("th", "", "Behavior"));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tbody = el("tbody");
      for (const c of ch.grammar.shiftChords) {
        const tr = el("tr", "has-mod-diff");
        tr.append(
          el("td", "mono manual-col-key", c.chord),
          el("td", "manual-col-name", c.action)
        );
        const td3 = el("td");
        td3.appendChild(el("span", "", c.detail));
        appendDiffBadge(td3, c.modIds);
        tr.appendChild(td3);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      chordSec.appendChild(wrap);
      section.appendChild(chordSec);
    }

    // 2.3 Control-by-Control Front-Panel Reference grouped by Zone
    const links = activeLinks();
    for (const zone of ch.zones) {
      const zSec = el("section", "manual-subsection");
      zSec.id = `zone-${zone.id}`;
      zSec.append(
        el("h3", "", zone.title),
        el("p", "small muted", zone.summary)
      );

      const zoneControls = ch.controls.filter((c) => c.zone === zone.id);
      for (const ctrl of zoneControls) {
        const card = el("article", ctrl.modEnhanced ? "manual-control-card has-mod-diff" : "manual-control-card");
        card.id = `control-${ctrl.id}`;
        currentControlCards.set(ctrl.fpId, card);

        const head = el("div", "manual-control-head");
        const titles = el("div");
        const h4Row = el("div", "manual-control-title-row");
        h4Row.append(
          el("h4", "manual-control-title", ctrl.label),
          el("span", "manual-control-role small muted", ctrl.role)
        );
        appendDiffBadge(h4Row, ctrl.touchingMods);
        titles.append(h4Row, el("p", "small", ctrl.summary));
        head.appendChild(titles);

        if (ctrl.simulatorDemo && links.simulator.href) {
          const simLink = el("a", "btn btn-ghost btn-sm manual-sim-link", "Try in Simulator →");
          simLink.href = links.simulator.href;
          head.appendChild(simLink);
        }
        card.appendChild(head);

        const body = el("div", "manual-control-body");
        const fig = el("figure", "fp-card manual-control-fp");
        fig.appendChild(
          renderFrontPanelSvg(document, ctrl.panelSpec, {
            ariaLabel: `${ctrl.label} location on the FT-891 front panel`,
          })
        );
        body.appendChild(fig);

        const detail = el("div", "manual-control-gestures");
        const ul = el("ul", "manual-gesture-list");
        for (const g of ctrl.gestures) {
          const li = el("li", g.modIds.length ? "has-mod-diff" : "");
          li.append(
            el("code", "mod-guide-keys", g.trigger),
            document.createTextNode(" — "),
            el("span", "", g.effect)
          );
          appendDiffBadge(li, g.modIds);
          ul.appendChild(li);
        }
        detail.appendChild(ul);

        if (ctrl.modEnhanced) {
          const stockNote = el("p", "manual-stock-note small muted");
          stockNote.append(el("strong", "", "Stock behavior: "), document.createTextNode(ctrl.stockSummary));
          detail.appendChild(stockNote);
        }
        const presetLines = state.cockpit?.controlOverrides?.[ctrl.id];
        if (presetLines?.length) {
          const pBox = el("div", "manual-preset-callout small");
          pBox.appendChild(el("strong", "", `Your preset (${state.cockpit.name}): `));
          pBox.appendChild(document.createTextNode(presetLines.join(" · ")));
          detail.appendChild(pBox);
        }
        for (const tip of ctrl.tips) {
          const tipP = el("p", "manual-tip small muted");
          tipP.append(el("strong", "", "Tip: "), document.createTextNode(tip));
          detail.appendChild(tipP);
        }

        body.appendChild(detail);
        card.appendChild(body);
        zSec.appendChild(card);
      }

      section.appendChild(zSec);
    }

    return section;
  }

  function renderOperatingChapter(ch) {
    const section = el("section", "manual-chapter");
    section.id = ch.id;
    section.setAttribute("aria-labelledby", `${ch.id}-heading`);

    const header = el("header", "manual-chapter-head");
    header.append(
      el("span", "manual-chapter-kicker mono", `CHAPTER ${ch.number}`),
      Object.assign(el("h2", "manual-chapter-title", ch.title), { id: `${ch.id}-heading` }),
      el("p", "manual-chapter-lead muted", ch.summary)
    );
    section.appendChild(header);

    const links = activeLinks();
    for (const sub of ch.sections) {
      const subSec = el("section", sub.modIds?.length ? "manual-subsection manual-playbook-card has-mod-diff" : "manual-subsection manual-playbook-card");
      subSec.id = sub.id;

      const subHead = el("div", "manual-playbook-head");
      const titleBlock = el("div");
      const titleRow = el("div", "manual-control-title-row");
      titleRow.appendChild(el("h3", "", sub.title));
      appendDiffBadge(titleRow, sub.modIds);
      titleBlock.appendChild(titleRow);
      if (sub.intro) titleBlock.appendChild(el("p", "small muted manual-playbook-intro", sub.intro));
      subHead.appendChild(titleBlock);

      if (sub.simDemo && links.simulator.href) {
        const simLink = el("a", "btn btn-ghost btn-sm manual-sim-link", "Try in Simulator →");
        simLink.href = links.simulator.href;
        subHead.appendChild(simLink);
      }
      subSec.appendChild(subHead);

      if (sub.panel || sub.lcd) {
        const mediaRow = el("div", "manual-playbook-media");
        if (sub.panel) {
          const fig = el("figure", "fp-card manual-playbook-fp");
          fig.appendChild(
            renderFrontPanelSvg(document, sub.panel, {
              ariaLabel: `${sub.title} front-panel controls`,
            })
          );
          mediaRow.appendChild(fig);
        }
        if (sub.lcd) {
          const fig = el("figure", "manual-lcd-card manual-playbook-lcd");
          fig.append(
            el("figcaption", "small mono manual-lcd-caption", sub.lcd.title),
            renderSingleLcdSvg(document, sub.lcd.scene, sub.lcd.title, Boolean(sub.lcd.isPatched))
          );
          mediaRow.appendChild(fig);
        }
        subSec.appendChild(mediaRow);
      }

      if (sub.steps?.length) {
        const ol = el("ol", "manual-step-list");
        for (const step of sub.steps) {
          const li = el("li", step.modIds?.length ? "manual-step-item has-mod-diff" : "manual-step-item");
          const head = el("div", "manual-step-title");
          head.appendChild(el("strong", "", step.title));
          appendDiffBadge(head, step.modIds);
          li.append(head, el("p", "small", step.detail));
          ol.appendChild(li);
        }
        subSec.appendChild(ol);
      }

      if (sub.table) {
        const wrap = el("div", "manual-table-wrap");
        const table = el("table", "manual-table");
        const thead = el("thead");
        const hr = el("tr");
        for (const h of sub.table.headers) hr.appendChild(el("th", "", h));
        thead.appendChild(hr);
        table.appendChild(thead);
        const tbody = el("tbody");
        for (const row of sub.table.rows) {
          const tr = el("tr");
          row.forEach((cell, idx) => {
            tr.appendChild(el("td", idx === 0 ? "mono manual-col-key" : "small", cell));
          });
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        subSec.appendChild(wrap);
      }

      if (sub.callouts?.length) {
        for (const c of sub.callouts) {
          const box = el("div", c.modIds?.length ? "manual-info-card has-mod-diff" : "manual-info-card");
          const head = el("div", "manual-info-card-head");
          head.appendChild(el("h4", "", c.title));
          appendDiffBadge(head, c.modIds);
          box.append(head, el("p", "small", c.body));
          subSec.appendChild(box);
        }
      }

      section.appendChild(subSec);
    }

    return section;
  }

  function renderChapter3(ch, book) {
    const section = el("section", "manual-chapter");
    section.id = ch.id;
    section.setAttribute("aria-labelledby", `${ch.id}-heading`);

    const header = el("header", "manual-chapter-head");
    header.append(
      el("span", "manual-chapter-kicker mono", `CHAPTER ${ch.number}`),
      Object.assign(el("h2", "manual-chapter-title", ch.title), { id: `${ch.id}-heading` }),
      el("p", "manual-chapter-lead muted", ch.summary)
    );
    section.appendChild(header);

    // 3.1 Numbered Menu Reference (all 159 stock menus + any Group 19 MODS menus)
    const menuSec = el("section", "manual-subsection");
    menuSec.id = "reference-menus";
    const totalMenus = ch.menuSections.reduce((sum, sec) => sum + sec.items.length, 0);
    const customSection = ch.menuSections.find((sec) => sec.id === "19");
    const customCount = customSection ? customSection.items.length : 0;
    const menuHeading = ch.sections?.[0]?.title || "Numbered Menu Reference (01-01 – 18-03)";
    menuSec.append(
      el("h3", "", menuHeading),
      el(
        "p",
        "small muted",
        `Hold [F] (${book.build.ordered.includes("key-bus") ? "~2 s" : "~1 s"}) to open the numbered Menu list. Turn MULTI to scroll, push MULTI to edit, tap [CLAR] to reset an item to its default, and tap [F] to exit.`
      )
    );

    const modifiedCount = ch.menuSections.reduce(
      (sum, sec) => sum + sec.items.filter((i) => i.modified).length,
      0
    );

    const filterBar = el("div", "manual-menu-controls");
    const pillRow = el("div", "manual-filter-pills");
    const makePill = (value, label) => {
      const btn = el("button", state.menuFilter === value ? "filter-pill active" : "filter-pill", label);
      btn.type = "button";
      btn.addEventListener("click", () => {
        state.menuFilter = value;
        renderMenuTable();
        for (const b of pillRow.querySelectorAll("button")) {
          b.classList.toggle("active", b.dataset.filter === state.menuFilter);
        }
        secSelect.value = /^\d{2}$/.test(state.menuFilter) ? state.menuFilter : "";
      });
      btn.dataset.filter = value;
      return btn;
    };
    pillRow.appendChild(makePill("all", `All ${totalMenus} Menus`));
    if (customCount > 0) {
      pillRow.appendChild(makePill("19", `Group 19 · MODS (${customCount})`));
    }
    if (modifiedCount > 0) {
      pillRow.appendChild(makePill("modified", `Changed by this build (${modifiedCount})`));
    }

    const secSelect = el("select", "flash-select manual-section-select");
    secSelect.setAttribute("aria-label", "Filter by menu section");
    secSelect.appendChild(
      Object.assign(
        el("option", "", customCount > 0 ? "Jump to section (01–19)…" : "Jump to section (01–18)…"),
        { value: "" }
      )
    );
    for (const ms of ch.menuSections) {
      secSelect.appendChild(Object.assign(el("option", "", `${ms.title} (${ms.items.length})`), { value: ms.id }));
    }
    if (/^\d{2}$/.test(state.menuFilter)) secSelect.value = state.menuFilter;
    secSelect.addEventListener("change", () => {
      state.menuFilter = secSelect.value || "all";
      for (const b of pillRow.querySelectorAll("button")) {
        b.classList.toggle("active", b.dataset.filter === state.menuFilter);
      }
      renderMenuTable();
    });

    const menuFilterInput = el("input", "manual-menu-filter-input");
    menuFilterInput.type = "search";
    menuFilterInput.placeholder = "Filter menus (e.g. 14-01, power, keyer, FT8)…";
    menuFilterInput.value = state.menuQuery;
    menuFilterInput.setAttribute("aria-label", "Filter numbered menus");
    menuFilterInput.addEventListener("input", () => {
      state.menuQuery = menuFilterInput.value;
      renderMenuTable();
    });

    filterBar.append(pillRow, secSelect, menuFilterInput);
    menuSec.appendChild(filterBar);

    const menuCount = el("p", "small muted manual-menu-count");
    const menuHost = el("div", "manual-menu-host");
    menuSec.append(menuCount, menuHost);

    const renderMenuTable = () => {
      menuHost.replaceChildren();
      currentMenuRows = new Map();
      const q = state.menuQuery.trim().toLowerCase();
      let shown = 0;

      for (const ms of ch.menuSections) {
        if (/^\d{2}$/.test(state.menuFilter) && ms.id !== state.menuFilter) continue;
        const rows = ms.items.filter((item) => {
          if (state.menuFilter === "modified" && !item.modified) return false;
          if (!q) return true;
          const hay = [
            item.id,
            item.label,
            item.category,
            item.description,
            item.valueText,
            item.note,
            item.cat || "",
            item.catSyntax || "",
            item.modId || "",
            item.modName || "",
            ...(item.options || []).map((o) => `${o.value} ${o.label} ${o.description || ""}`),
            ...item.tags,
            ...item.modNotes.map((n) => `${n.modName} ${n.text}`),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(q);
        });
        if (!rows.length) continue;
        shown += rows.length;

        const group = el("div", "manual-menu-group");
        const gh = el("div", "manual-menu-group-head");
        gh.append(el("h4", "", ms.title), el("span", "small muted", ms.summary));
        group.appendChild(gh);

        const wrap = el("div", "manual-table-wrap");
        const table = el("table", "manual-table manual-menu-table");
        const thead = el("thead");
        const hr = el("tr");
        hr.append(
          el("th", "", "Menu"),
          el("th", "", "Setting"),
          el("th", "", "Values / Range"),
          el("th", "", "What It Does")
        );
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el("tbody");
        for (const item of rows) {
          const tr = el("tr", item.modified ? "has-mod-diff" : "");
          tr.id = `menu-${item.id}`;
          currentMenuRows.set(item.id, tr);

          const idTd = el("td", "mono manual-menu-id");
          idTd.appendChild(el("div", "", item.id));
          if (item.cat) {
            idTd.appendChild(el("div", "small muted manual-menu-cat", item.cat));
          }

          const nameTd = el("td", "manual-menu-name");
          nameTd.appendChild(el("div", "", item.label));
          if (item.isMenuBus && item.modId) {
            const metaRow = el("div", "manual-menu-mod-meta");
            const link = el("a", "manual-menu-mod-link small", item.modName || item.modId);
            link.href = `./features.html?mod=${encodeURIComponent(item.modId)}`;
            metaRow.appendChild(link);
            if (item.readOnly) {
              metaRow.appendChild(el("span", "manual-menu-ro mono", "READ ONLY"));
            }
            nameTd.appendChild(metaRow);
          }

          tr.append(idTd, nameTd, el("td", "mono small manual-menu-range", item.valueText));
          const descTd = el("td", "small");
          descTd.appendChild(el("div", "", item.description));
          if (item.isMenuBus && Array.isArray(item.options) && item.options.length > 0) {
            const optList = el("ul", "manual-menu-options");
            for (const opt of item.options) {
              const li = el("li");
              li.append(el("code", "mono", `${opt.value}`), document.createTextNode(` = `), el("strong", "", opt.label));
              if (opt.value === item.defaultVal) {
                li.appendChild(el("span", "muted", " (default)"));
              }
              if (opt.description) {
                li.appendChild(document.createTextNode(` — ${opt.description}`));
              }
              optList.appendChild(li);
            }
            descTd.appendChild(optList);
          }
          if (item.isMenuBus && item.catSyntax) {
            const catDiv = el("div", "muted manual-menu-note");
            catDiv.append(document.createTextNode("CAT: "), el("code", "mono", item.catSyntax));
            descTd.appendChild(catDiv);
          }
          if (item.note) {
            descTd.appendChild(el("div", "muted manual-menu-note", item.note));
          }
          for (const mn of item.modNotes) {
            const noteDiv = el("div", "manual-menu-mod-note");
            noteDiv.append(el("strong", "", `${mn.modName}: `), document.createTextNode(mn.text));
            descTd.appendChild(noteDiv);
          }
          const presetVal = state.cockpit?.menuValueById?.get(item.id);
          if (presetVal !== undefined) {
            const pDiv = el("div", "manual-menu-preset-note");
            pDiv.append(el("strong", "", `Your preset (${state.cockpit.name}): `), el("code", "", presetVal));
            descTd.appendChild(pDiv);
          }
          tr.appendChild(descTd);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        group.appendChild(wrap);
        menuHost.appendChild(group);
      }

      menuCount.textContent = shown === 0
        ? "No menus match your current filter."
        : `Showing ${shown} of ${totalMenus} menus` + (modifiedCount > 0 ? ` (${modifiedCount} modified or surfaced by this build).` : ".");
    };

    rerenderMenuTable = renderMenuTable;
    renderMenuTable();
    section.appendChild(menuSec);

    // 3.2 F-LIST Functions & MODS Tools
    const funcSec = el("section", "manual-subsection");
    funcSec.id = "reference-functions";
    funcSec.append(
      el("h3", "", "F-LIST Quick Functions & MODS Tools"),
      el(
        "p",
        "small muted",
        "Tap [F] to browse F-LIST pages, highlight an item with MULTI, and hold [A], [B], or [C] (~1 s) to bind it to a front-panel soft key."
      )
    );

    if (ch.functions.modsTools.length > 0) {
      funcSec.appendChild(el("h4", "manual-subhead", "MODS Page Tools (Open Firmware)"));
      const mWrap = el("div", "manual-table-wrap");
      const mTable = el("table", "manual-table");
      const mHead = el("thead");
      const mHr = el("tr");
      mHr.append(el("th", "", "Tool"), el("th", "", "Name"), el("th", "", "Behavior"));
      mHead.appendChild(mHr);
      mTable.appendChild(mHead);
      const mBody = el("tbody");
      for (const tool of ch.functions.modsTools) {
        const tr = el("tr", "has-mod-diff");
        tr.append(
          el("td", "mono manual-col-key", tool.shortCode),
          el("td", "manual-col-name", tool.name)
        );
        const td3 = el("td", "small");
        td3.appendChild(el("span", "", tool.description));
        if (tool.transmits) {
          td3.appendChild(el("span", "manual-tx-badge", "Transmits"));
        }
        tr.appendChild(td3);
        mBody.appendChild(tr);
      }
      mTable.appendChild(mBody);
      mWrap.appendChild(mTable);
      funcSec.appendChild(mWrap);
    }

    funcSec.appendChild(el("h4", "manual-subhead", "Stock F-LIST Functions (43 items)"));
    const fWrap = el("div", "manual-table-wrap");
    const fTable = el("table", "manual-table");
    const fHead = el("thead");
    const fHr = el("tr");
    fHr.append(el("th", "", "LCD"), el("th", "", "Function"), el("th", "", "Category"), el("th", "", "Description"));
    fHead.appendChild(fHr);
    fTable.appendChild(fHead);
    const fBody = el("tbody");
    for (const fn of ch.functions.stockFunctions) {
      const tr = el("tr", fn.modified ? "has-mod-diff" : "");
      tr.append(
        el("td", "mono manual-col-short", fn.shortCode),
        el("td", "manual-col-name", fn.name),
        el("td", "small muted", fn.category)
      );
      const td4 = el("td", "small");
      td4.appendChild(el("div", "", fn.description));
      for (const mn of fn.modNotes) {
        td4.appendChild(el("div", "manual-menu-mod-note", mn));
      }
      tr.appendChild(td4);
      fBody.appendChild(tr);
    }
    fTable.appendChild(fBody);
    fWrap.appendChild(fTable);
    funcSec.appendChild(fWrap);
    section.appendChild(funcSec);

    // 3.3 Active Build Summary, Backup & Recovery
    const buildSec = el("section", "manual-subsection");
    buildSec.id = "reference-build";
    buildSec.appendChild(el("h3", "", "Active Build Summary, Backup & Recovery"));

    if (book.build.visibleMods.length > 0) {
      const modGrid = el("ul", "manual-build-mod-list");
      for (const mod of book.build.visibleMods) {
        const li = el("li");
        const a = el("a", "", mod.name);
        a.href = `./features.html?mod=${encodeURIComponent(mod.id)}`;
        li.append(a, el("span", "small muted", ` — ${mod.summary}`));
        modGrid.appendChild(li);
      }
      buildSec.appendChild(modGrid);
    } else {
      buildSec.appendChild(
        el(
          "p",
          "small muted",
          "No catalog modifications are active in this edition. All front-panel controls, menus, and displays behave like stock Yaesu V01-10 / V01-01 firmware."
        )
      );
    }

    const recoveryBox = el("div", "manual-info-card manual-recovery-card");
    recoveryBox.appendChild(el("h4", "", "Checking Your Build, Backups & Returning to Stock"));
    const holdTime = book.build.ordered.includes("key-bus") ? "~2 s" : "~1 s";
    const rp = el("p", "small");
    rp.append(
      document.createTextNode(
        `Verify what is installed at any time by holding [F] (${holdTime}) → Menu 18-01 MAIN, or paste a CAT VS; reply into `
      ),
      Object.assign(el("a", "", "My Firmware"), { href: "./decoder.html" }),
      document.createTextNode(". Keep your verified FRAM backup and stock Yaesu ZIP on hand; follow the "),
      Object.assign(el("a", "", "Safety & Recovery guide"), { href: "./recovery.html" }),
      document.createTextNode(" whenever updating or rolling back to stock.")
    );
    recoveryBox.appendChild(rp);

    const record = el(
      "p",
      "small mono manual-station-record",
      "Station Record · Installed Menu 18-01: ________________   Date: ____________   FRAM Backup Verified: [  ]"
    );
    recoveryBox.appendChild(record);
    buildSec.appendChild(recoveryBox);
    section.appendChild(buildSec);

    return section;
  }

  function renderSearchResults(query) {
    const host = $("manual-search-results");
    const q = query.trim().toLowerCase();
    if (!q || !state.book) {
      host.replaceChildren();
      host.hidden = true;
      return;
    }

    const hits = [];
    for (const ch of state.book.chapters) {
      for (const sec of ch.sections) {
        const stepHay = (sec.steps || []).map((s) => `${s.title} ${s.detail}`).join(" ");
        const tableHay = (sec.table?.rows || []).flat().join(" ");
        const calloutHay = (sec.callouts || []).map((c) => `${c.title} ${c.body}`).join(" ");
        const hay = `${ch.title} ${sec.title} ${sec.intro || ""} ${stepHay} ${tableHay} ${calloutHay}`.toLowerCase();
        if (hay.includes(q)) {
          hits.push({ kind: `Ch. ${ch.number}`, label: sec.title, sub: ch.shortTitle, targetId: sec.id });
        }
      }
    }
    for (const ctrl of state.book.controls) {
      const hay = `${ctrl.label} ${ctrl.role} ${ctrl.summary} ${ctrl.gestures.map((g) => `${g.trigger} ${g.effect}`).join(" ")}`.toLowerCase();
      if (hay.includes(q)) {
        hits.push({ kind: "Control", label: ctrl.label, sub: ctrl.role, targetId: `control-${ctrl.id}` });
      }
    }
    for (const fn of state.book.functions.stockFunctions) {
      const hay = `${fn.shortCode} ${fn.name} ${fn.description} ${fn.tags.join(" ")} ${fn.modNotes.join(" ")}`.toLowerCase();
      if (hay.includes(q)) {
        hits.push({ kind: "F-LIST", label: `${fn.shortCode} · ${fn.name}`, sub: fn.category, targetId: "reference-functions" });
      }
    }
    for (const ms of state.book.menuSections) {
      for (const item of ms.items) {
        const hay = `${item.id} ${item.label} ${item.description} ${item.cat || ""} ${item.modName || ""} ${(item.options || []).map((o) => `${o.label} ${o.description || ""}`).join(" ")} ${item.tags.join(" ")} ${item.modNotes.map((n) => n.text).join(" ")}`.toLowerCase();
        if (hay.includes(q)) {
          hits.push({
            kind: item.isMenuBus ? "MODS Menu" : "Menu",
            label: `${item.id} · ${item.label}`,
            sub: item.cat ? `${item.cat} · ${item.valueText}` : item.valueText,
            targetId: `menu-${item.id}`,
            menuId: item.id,
          });
        }
      }
    }

    host.replaceChildren();
    if (!hits.length) {
      host.appendChild(el("div", "manual-search-empty small muted", "No matching controls, sections, or menus."));
      host.hidden = false;
      return;
    }

    const list = el("ul", "manual-search-list");
    for (const hit of hits.slice(0, 12)) {
      const li = el("li");
      const btn = el("button", "manual-search-hit");
      btn.type = "button";
      btn.append(
        el("span", "manual-search-kind mono", hit.kind),
        el("span", "manual-search-label", hit.label),
        el("span", "manual-search-sub small muted", hit.sub)
      );
      btn.addEventListener("click", () => {
        if (hit.menuId && !currentMenuRows.has(hit.menuId)) {
          state.menuFilter = "all";
          state.menuQuery = "";
          renderAll();
        }
        const target = document.querySelector(`#${CSS.escape(hit.targetId)}`);
        if (target) jumpToElement(target);
      });
      li.appendChild(btn);
      list.appendChild(li);
    }
    if (hits.length > 12) {
      host.appendChild(list);
      host.appendChild(el("div", "manual-search-more small muted", `+ ${hits.length - 12} more matches (use Menu filter below to narrow)`));
    } else {
      host.appendChild(list);
    }
    host.hidden = false;
  }

  function renderAll() {
    refreshBuildChanges();
    const book = buildManualBook([...state.selectedIds], {
      decodedFromUrl: state.decodedFromUrl,
    });
    state.book = book;
    const sheet = buildOperatorCheatSheet(book.build.ordered);

    currentControlCards = new Map();
    currentMenuRows = new Map();

    renderBuildBar(book);
    renderPrintCover(book, sheet);
    renderCockpitPrintCard(book);
    renderNotices(book, sheet);
    renderCockpitSection();
    renderToc(book);

    const host = $("manual-content");
    host.replaceChildren();
    for (const ch of book.chapters) {
      if (ch.kind === "tour") host.appendChild(renderChapter1(ch, book));
      else if (ch.kind === "controls") host.appendChild(renderChapter2(ch, book));
      else if (ch.kind === "playbook") host.appendChild(renderOperatingChapter(ch));
      else if (ch.kind === "reference") host.appendChild(renderChapter3(ch, book));
    }

    const searchInput = $("manual-search");
    if (searchInput.value.trim()) {
      renderSearchResults(searchInput.value);
    }
  }

  // ── Event wiring ───────────────────────────────────────────────────────────
  $("manual-build-select").addEventListener("change", (ev) => {
    const val = ev.target.value;
    state.queryError = "";
    if (val === "recommended") {
      state.selectedIds = new Set(RECOMMENDED_PATCH_IDS);
      state.decodedFromUrl = null;
    } else if (val === "stock") {
      state.selectedIds = new Set();
      state.decodedFromUrl = null;
    }
    state.menuFilter = "all";
    syncUrl({ replace: true });
    renderAll();
  });

  $("manual-code-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const raw = $("manual-code-input").value.trim();
    const errEl = $("manual-code-error");
    errEl.hidden = true;
    errEl.textContent = "";
    try {
      const report = parseVersionInput(raw);
      if (report.decoded) {
        state.selectedIds = new Set(report.decoded.modIds);
        state.decodedFromUrl = report.decoded;
      } else if (report.selection) {
        state.selectedIds = new Set(report.selection);
        state.decodedFromUrl = null;
      } else if (report.versions?.main === "01-10") {
        state.selectedIds = new Set();
        state.decodedFromUrl = null;
      } else {
        throw new Error("Enter a Menu 18-01 build code (e.g. 0CC-000QW3), CAT VS; reply, or site link.");
      }
      state.queryError = "";
      state.menuFilter = "all";
      $("manual-code-details").open = false;
      syncUrl({ replace: true });
      renderAll();
    } catch (error) {
      errEl.textContent = error instanceof Error ? error.message : "Could not parse build code.";
      errEl.hidden = false;
    }
  });

  $("manual-diff-toggle").addEventListener("change", (ev) => {
    state.highlightDiff = Boolean(ev.target.checked);
    root.classList.toggle("is-diff-mode", state.highlightDiff);
    syncUrl({ replace: true });
  });

  function prepareFullMenusForPrint() {
    if (root.classList.contains("is-cockpit-print")) return;
    if (state.menuFilter === "all" && !state.menuQuery) return;
    if (!state.savedPrintMenuState) {
      state.savedPrintMenuState = { menuFilter: state.menuFilter, menuQuery: state.menuQuery };
    }
    state.menuFilter = "all";
    state.menuQuery = "";
    if (typeof rerenderMenuTable === "function") rerenderMenuTable();
  }

  function restoreMenusAfterPrint() {
    if (!state.savedPrintMenuState) return;
    const prev = state.savedPrintMenuState;
    state.savedPrintMenuState = null;
    state.menuFilter = prev.menuFilter;
    state.menuQuery = prev.menuQuery;
    if (typeof rerenderMenuTable === "function") rerenderMenuTable();
  }

  window.addEventListener("beforeprint", prepareFullMenusForPrint);
  window.addEventListener("afterprint", restoreMenusAfterPrint);

  const exportDetails = $("manual-export-details");
  const closeExportMenu = () => {
    exportDetails.open = false;
  };

  document.addEventListener("click", (ev) => {
    if (exportDetails.open && !exportDetails.contains(ev.target)) {
      closeExportMenu();
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && exportDetails.open) {
      closeExportMenu();
      exportDetails.querySelector("summary")?.focus();
    }
  });

  $("btn-manual-print").addEventListener("click", () => {
    closeExportMenu();
    root.classList.remove("is-cockpit-print");
    prepareFullMenusForPrint();
    window.print();
    window.setTimeout(restoreMenusAfterPrint, 1500);
  });

  $("btn-manual-cockpit-print").addEventListener("click", () => {
    closeExportMenu();
    printCockpitCard();
  });

  $("btn-manual-load-saved").addEventListener("click", () => {
    const key = $("manual-saved-presets").value;
    const errEl = $("manual-preset-error");
    errEl.hidden = true;
    errEl.textContent = "";
    const match = state.savedPresets.find((item) => item.key === key);
    if (!match) return;
    state.cockpit = match.cockpit;
    $("manual-preset-details").open = false;
    renderAll();
    jumpToElement($("manual-cockpit"));
  });

  $("manual-preset-file").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    const errEl = $("manual-preset-error");
    errEl.hidden = true;
    errEl.textContent = "";
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      state.cockpit = parseCockpitPreset(bytes);
      $("manual-preset-details").open = false;
      renderAll();
      jumpToElement($("manual-cockpit"));
    } catch (error) {
      errEl.textContent = error instanceof Error ? error.message : "Could not load preset JSON.";
      errEl.hidden = false;
    } finally {
      ev.target.value = "";
    }
  });

  $("btn-manual-clear-preset").addEventListener("click", () => {
    state.cockpit = null;
    $("manual-preset-details").open = false;
    renderAll();
  });

  refreshSavedPresetsUi();

  $("btn-manual-cheat-pdf").addEventListener("click", () => {
    if (!state.book || state.book.build.retiredMods.length > 0) return;
    closeExportMenu();
    const { build } = state.book;
    const code = expectedBuildCode(build);
    const pdfBytes = buildOperatorManualPdf(build.ordered, {
      buildCode: code,
      buildDate: build.buildDate || todayIsoLocal(),
      shareUrl: window.location.href,
      bundleKind: "selection",
      customPatchesIncluded: build.hasCustom,
      unknownBits: build.unknownBits,
      buildChanges: state.buildChanges,
    });
    const filename = manualPdfFilename({
      buildCode: code,
      buildDate: build.buildDate || todayIsoLocal(),
      isStock: build.isStock,
    });
    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  });

  $("manual-search").addEventListener("input", (ev) => {
    renderSearchResults(ev.target.value);
  });

  $("manual-nav-toggle").addEventListener("click", () => {
    const sidebar = $("manual-sidebar");
    const open = sidebar.classList.toggle("is-open");
    $("manual-nav-toggle").setAttribute("aria-expanded", open ? "true" : "false");
  });

  // Initial render
  renderAll();

  if (initial.anchor) {
    const target = document.querySelector(`#${CSS.escape(initial.anchor)}`);
    if (target) {
      window.requestAnimationFrame(() => jumpToElement(target));
    }
  }

  // Load changelog index asynchronously for build-drift notices on older codes
  if (typeof window.fetch === "function") {
    window
      .fetch("./changelog_index.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!isValidChangelogIndex(data)) return;
        state.changelogIndex = data;
        if (state.decodedFromUrl) {
          refreshBuildChanges();
          renderNotices(state.book, buildOperatorCheatSheet(state.book.build.ordered));
        }
      })
      .catch(() => {});
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initManualPage, { once: true });
  } else {
    initManualPage();
  }
}
