/**
 * Mod Explorer, Pack Builder, Shareable Detail Modal (?mod=<id>), and
 * Dynamic Personalized Operator Cheat Sheet for FT-891 Open Firmware (mods.html).
 *
 * Completely decoupled from the WebAssembly simulator runtime; zero innerHTML.
 * Clean-room MIT implementation.
 */

import {
  DISTRIBUTION_PRESETS,
  PATCH_BY_ID,
  PATCH_CATALOG,
  canonicalOrderPatchIds,
  groupCatalogByCategory,
  resolveSelectionFromQuery,
  togglePatchSelection,
} from "./catalog.js";
import {
  buildOperatorCheatSheet,
  getAllCatalogModIds,
  renderModLcdPreviewDom,
} from "./mod_previews.js";

/**
 * Parse mods.html URL parameters (`?mod=<id>`, `#mod-<id>`, `?mods=...`, `?preset=...`).
 */
export function parseModsPageQuery(search = "", hash = "") {
  const params = new URLSearchParams(String(search || ""));
  const rawMod = (params.get("mod") || "").trim();
  const hashClean = String(hash || "").trim();
  const hashMod = hashClean.startsWith("#mod-") ? hashClean.slice(5) : "";
  const modalModId = PATCH_BY_ID[rawMod]
    ? rawMod
    : PATCH_BY_ID[hashMod]
      ? hashMod
      : "";

  const resolved = resolveSelectionFromQuery(search, {
    includeNonSimulatable: true,
  });
  return {
    modalModId,
    selectedIds: new Set(resolved.patchIds),
    hasExplicitSelection: resolved.hasExplicitSelection,
    note: resolved.note || "",
  };
}

/**
 * Summarize which FT-891 boards a set of mod IDs modifies (ordered MAIN, PANEL, DSP).
 */
export function summarizeSelectedBoards(modIds, catalog = PATCH_CATALOG) {
  const byId = new Map((catalog || []).map((m) => [m.id, m]));
  const touched = new Set();
  for (const id of modIds || []) {
    const item = byId.get(id);
    if (!item || !Array.isArray(item.boards)) continue;
    for (const b of item.boards) {
      touched.add(String(b).toUpperCase());
    }
  }
  return ["MAIN", "PANEL", "DSP"].filter((b) => touched.has(b));
}

function buildFlashHref(modIds) {
  const ordered = canonicalOrderPatchIds(modIds, { includeNonSimulatable: true });
  return ordered.length > 0
    ? `./flash.html?mods=${encodeURIComponent(ordered.join(","))}`
    : "./flash.html?preset=stock";
}

function buildSimHref(modIds) {
  const simIds = canonicalOrderPatchIds(modIds, { includeNonSimulatable: false });
  return simIds.length > 0
    ? `./simulator.html?mods=${encodeURIComponent(simIds.join(","))}`
    : "./simulator.html?preset=stock";
}

function buildModShareUrl(baseHref, modId, selectedIds = null) {
  const url = new URL(baseHref);
  url.search = "";
  url.hash = "";
  if (modId) {
    url.searchParams.set("mod", modId);
  }
  if (selectedIds !== null) {
    const ordered = canonicalOrderPatchIds(Array.from(selectedIds), {
      includeNonSimulatable: true,
    });
    if (ordered.length > 0) {
      url.searchParams.set("mods", ordered.join(","));
    } else if (!modId) {
      url.searchParams.set("preset", "stock");
    }
  }
  return url.toString();
}

function initModsPage() {
  const $ = (id) => document.getElementById(id);
  const initial = parseModsPageQuery(
    globalThis.location?.search || "",
    globalThis.location?.hash || ""
  );

  const state = {
    selectedIds: initial.selectedIds,
    activeFilter: "all",
    cheatScope: "selected", // "selected" | "recommended" | "all"
    openModId: "",
    lastFocusEl: null,
    lastFocusTarget: null,
  };

  function showSelectionNote(text) {
    const el = $("mods-selection-note");
    if (!text) {
      el.textContent = "";
      el.classList.add("hidden");
      return;
    }
    el.textContent = text;
    el.classList.remove("hidden");
  }

  function syncUrl({ replace = true } = {}) {
    if (!globalThis.history?.replaceState || !globalThis.location) return;
    const url = new URL(globalThis.location.href);
    url.hash = "";
    url.searchParams.delete("preset");
    const ordered = canonicalOrderPatchIds(Array.from(state.selectedIds), {
      includeNonSimulatable: true,
    });
    if (ordered.length > 0) {
      url.searchParams.set("mods", ordered.join(","));
    } else {
      url.searchParams.set("preset", "stock");
      url.searchParams.delete("mods");
    }
    if (state.openModId) {
      url.searchParams.set("mod", state.openModId);
    } else {
      url.searchParams.delete("mod");
    }
    const nextHref = `${url.pathname}${url.search}`;
    if (replace) {
      globalThis.history.replaceState(null, "", nextHref);
    } else {
      globalThis.history.pushState(null, "", nextHref);
    }
  }

  function updateSelectionLinksAndDock() {
    const ordered = canonicalOrderPatchIds(Array.from(state.selectedIds), {
      includeNonSimulatable: true,
    });
    const simOrdered = canonicalOrderPatchIds(Array.from(state.selectedIds), {
      includeNonSimulatable: false,
    });
    const flashHref = buildFlashHref(ordered);
    const simHref =
      ordered.length === 0
        ? "./simulator.html?preset=stock"
        : simOrdered.length > 0
          ? `./simulator.html?mods=${encodeURIComponent(simOrdered.join(","))}`
          : "";
    const boards = summarizeSelectedBoards(ordered);

    $("header-flash-cta").href = flashHref;
    $("pack-dock-flash").href = flashHref;

    const simTargets = [$("header-sim-cta"), $("pack-dock-sim")];
    for (const el of simTargets) {
      if (ordered.length > 0 && simOrdered.length === 0) {
        el.removeAttribute("href");
        el.setAttribute("aria-disabled", "true");
        el.classList.add("is-disabled");
        el.textContent = "Not Simulated (DSP-only)";
      } else {
        el.href = simHref;
        el.removeAttribute("aria-disabled");
        el.classList.remove("is-disabled");
        el.textContent =
          simOrdered.length < ordered.length
            ? `Simulate ${simOrdered.length} of ${ordered.length} (DSP omitted) →`
            : "Simulate →";
      }
    }

    $("filter-selected").textContent = `In My Pack (${ordered.length})`;
    $("cheat-scope-selected").textContent = `My Selected Pack (${ordered.length})`;

    if (ordered.length === 0) {
      $("pack-dock-count").textContent = "Stock Only (0 mods)";
      $("pack-dock-boards").textContent = "Unmodified Yaesu firmware";
    } else {
      $("pack-dock-count").textContent =
        `${ordered.length} ${ordered.length === 1 ? "mod" : "mods"} in your pack`;
      $("pack-dock-boards").textContent =
        boards.length > 0 ? `Flashes: ${boards.join(" + ")}` : "MAIN";
    }
  }

  function toggleMod(modId, enable) {
    const res = togglePatchSelection(state.selectedIds, modId, enable, {
      includeNonSimulatable: true,
    });
    state.selectedIds = res.nextIds;
    showSelectionNote(res.notes.join(" · "));
    syncUrl({ replace: true });
    renderAll();
  }

  function buildModCard(p) {
    const inPack = state.selectedIds.has(p.id);
    const card = document.createElement("article");
    card.id = `mod-${p.id}`;
    card.className =
      "mod-card" + (p.inRecommended ? " in-rec" : "") + (inPack ? " is-in-pack" : "");

    const top = document.createElement("div");
    top.className = "mod-top";

    const badges = document.createElement("div");
    badges.className = "mod-badges";

    const stBadge = document.createElement("span");
    stBadge.className = `status-badge ${
      p.status === "bench" ? "badge-bench" : p.status === "cpu" ? "badge-cpu" : "badge-untested"
    }`;
    stBadge.textContent = p.statusLabel;
    badges.appendChild(stBadge);

    for (const b of p.boards) {
      const bb = document.createElement("span");
      bb.className = "status-badge badge-board";
      bb.textContent = b;
      badges.appendChild(bb);
    }

    if (p.inRecommended) {
      const rb = document.createElement("span");
      rb.className = "pill pill-cyan";
      rb.textContent = p.simulatable ? "★ Recommended" : "★ Radio Bonus";
      badges.appendChild(rb);
    }

    const packLabel = document.createElement("label");
    packLabel.className = "mod-pack-toggle" + (inPack ? " is-checked" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = inPack;
    cb.dataset.modId = p.id;
    cb.dataset.modControl = "pack-checkbox";
    cb.setAttribute("aria-label", `Include ${p.name} in my mod pack`);
    cb.addEventListener("change", (ev) => {
      toggleMod(p.id, Boolean(ev.target.checked));
    });
    const packText = document.createElement("span");
    packText.textContent = inPack ? "In Pack" : "Add";
    packLabel.append(cb, packText);

    top.append(badges, packLabel);

    const title = document.createElement("h3");
    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.className = "mod-title-btn";
    titleBtn.dataset.modId = p.id;
    titleBtn.dataset.modControl = "title-btn";
    titleBtn.textContent = p.name;
    titleBtn.addEventListener("click", () => openModModal(p.id, titleBtn));
    title.appendChild(titleBtn);

    const author = document.createElement("div");
    author.className = "mod-author";
    const isK4VZ = p.author.includes("(K4VZ)");
    const csTag = document.createElement("span");
    csTag.className = `callsign-tag ${isK4VZ ? "callsign-k4vz" : "callsign-n1rwj"}`;
    csTag.textContent = isK4VZ ? "K4VZ" : "N1RWJ";
    const authorName = p.author.replace(/\s*\([^)]+\)$/, "");
    const authorText = document.createElement("span");
    authorText.textContent =
      `${authorName} · ${p.repo}` + (p.recommendedNote ? ` · ${p.recommendedNote}` : "");
    author.append(csTag, authorText);

    const compare = document.createElement("div");
    compare.className = "mod-compare";
    const pain = document.createElement("div");
    pain.className = "mod-pain";
    const painStrong = document.createElement("strong");
    painStrong.textContent = "Stock: ";
    pain.append(painStrong, document.createTextNode(p.painPoint));
    const fix = document.createElement("div");
    fix.className = "mod-fix";
    const fixStrong = document.createElement("strong");
    fixStrong.textContent = "Patched: ";
    fix.append(fixStrong, document.createTextNode(p.solution));
    compare.append(pain, fix);

    const gesture = document.createElement("div");
    gesture.className = "mod-gesture";
    gesture.textContent = p.gesture;

    const footer = document.createElement("div");
    footer.className = "mod-footer";
    const fp = document.createElement("span");
    fp.className = "mono";
    fp.textContent = p.footprint;

    const actions = document.createElement("div");
    actions.className = "mod-footer-actions";
    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "mod-preview-btn";
    previewBtn.dataset.modId = p.id;
    previewBtn.dataset.modControl = "preview-btn";
    previewBtn.textContent = "LCD Preview & Details";
    previewBtn.addEventListener("click", () => openModModal(p.id, previewBtn));
    actions.appendChild(previewBtn);

    if (p.simulatable) {
      const simLink = document.createElement("a");
      simLink.className = "mod-sim-link";
      const demoQuery = p.demoId ? `&demo=${encodeURIComponent(p.demoId)}` : "";
      simLink.href = `./simulator.html?mods=${encodeURIComponent(p.id)}${demoQuery}`;
      simLink.textContent = "Try in Sim →";
      actions.appendChild(simLink);
    }
    const link = document.createElement("a");
    link.href = p.docUrl;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Source ↗";
    actions.appendChild(link);

    footer.append(fp, actions);

    if (p.hardwareWarning) {
      const warn = document.createElement("div");
      warn.className = "mod-hw-warn small";
      warn.textContent = p.hardwareWarning;
      card.append(top, title, author, warn, compare, gesture, footer);
    } else {
      card.append(top, title, author, compare, gesture, footer);
    }
    return card;
  }

  function describeFocusTarget(el) {
    if (!el || !el.dataset) return null;
    if (el.dataset.modId && el.dataset.modControl) {
      return { scope: "catalog", modId: el.dataset.modId, control: el.dataset.modControl };
    }
    if (el.dataset.cheatModId) {
      return {
        scope: "cheat",
        modId: el.dataset.cheatModId,
        key: el.dataset.cheatEntryKey || "",
      };
    }
    return null;
  }

  function resolveFocusTarget(desc) {
    if (!desc) return null;
    if (desc.scope === "catalog") {
      const host = $("catalog-grid");
      if (!host) return null;
      const controls = Array.from(host.querySelectorAll("[data-mod-id][data-mod-control]"));
      const exact = controls.find(
        (el) => el.dataset.modId === desc.modId && el.dataset.modControl === desc.control
      );
      if (exact) return exact;
      const sameMod = controls.find((el) => el.dataset.modId === desc.modId);
      if (sameMod) return sameMod;
      return controls[0] || document.querySelector("#catalog-filters .filter-pill.active");
    }
    if (desc.scope === "cheat") {
      const host = $("cheat-sheet-host");
      if (host) {
        const tags = Array.from(host.querySelectorAll("[data-cheat-mod-id]"));
        const exact = tags.find(
          (el) =>
            el.dataset.cheatModId === desc.modId &&
            (!desc.key || el.dataset.cheatEntryKey === desc.key)
        );
        if (exact) return exact;
        const sameMod = tags.find((el) => el.dataset.cheatModId === desc.modId);
        if (sameMod) return sameMod;
      }
      return (
        resolveFocusTarget({ scope: "catalog", modId: desc.modId, control: "preview-btn" }) ||
        $("cheat-scope-selected")
      );
    }
    return null;
  }

  function renderCatalog() {
    const host = $("catalog-grid");
    if (!host) return;
    const activeEl = document.activeElement;
    const savedCatalogFocus =
      !state.openModId && activeEl && host.contains(activeEl)
        ? describeFocusTarget(activeEl)
        : null;
    host.replaceChildren();

    const filter = state.activeFilter;
    const items = PATCH_CATALOG.filter((p) => {
      if (filter === "all") return true;
      if (filter === "selected") return state.selectedIds.has(p.id);
      if (filter === "recommended") return p.inRecommended;
      return p.category === filter;
    });

    if (items.length === 0) {
      host.className = "catalog-grid";
      const empty = document.createElement("div");
      empty.className = "panel small muted";
      empty.textContent =
        "No mods selected yet. Pick a Quick Pack above or check mods under All Mods.";
      host.appendChild(empty);
      if (savedCatalogFocus) {
        const fallback = document.querySelector("#catalog-filters .filter-pill.active");
        fallback?.focus?.({ preventScroll: true });
      }
      return;
    }

    const grouped = filter === "all" || filter === "recommended" || filter === "selected";
    if (grouped) {
      host.className = "catalog-groups";
      for (const group of groupCatalogByCategory(items)) {
        const section = document.createElement("section");
        section.className = "catalog-group";
        section.setAttribute("aria-label", group.category);

        const head = document.createElement("div");
        head.className = "catalog-group-head";

        const heading = document.createElement("h2");
        heading.className = "catalog-group-title";
        heading.textContent = group.category;

        const count = document.createElement("span");
        count.className = "catalog-group-count";
        const inPackCount = group.items.filter((m) => state.selectedIds.has(m.id)).length;
        count.textContent =
          inPackCount > 0
            ? `${inPackCount}/${group.items.length} in pack`
            : `${group.items.length} ${group.items.length === 1 ? "mod" : "mods"}`;

        const rule = document.createElement("span");
        rule.className = "catalog-group-rule";
        rule.setAttribute("aria-hidden", "true");

        head.append(heading, count, rule);

        const grid = document.createElement("div");
        grid.className = "catalog-grid";
        for (const p of group.items) {
          grid.appendChild(buildModCard(p));
        }

        section.append(head, grid);
        host.appendChild(section);
      }
    } else {
      host.className = "catalog-grid";
      for (const p of items) {
        host.appendChild(buildModCard(p));
      }
    }

    if (savedCatalogFocus) {
      const replacement = resolveFocusTarget(savedCatalogFocus);
      replacement?.focus?.({ preventScroll: true });
    }
  }

  function renderCheatSheet() {
    const host = $("cheat-sheet-host");
    host.replaceChildren();

    const scopeIds =
      state.cheatScope === "all"
        ? getAllCatalogModIds()
        : state.cheatScope === "recommended"
          ? DISTRIBUTION_PRESETS[0].patchIds
          : Array.from(state.selectedIds);

    for (const sc of ["selected", "recommended", "all"]) {
      const btn = $(`cheat-scope-${sc}`);
      const active = state.cheatScope === sc;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    const sheet = buildOperatorCheatSheet(scopeIds);
    const boards = summarizeSelectedBoards(sheet.modIds);
    const cheatCta = $("cheat-flash-cta");
    if (state.cheatScope === "all") {
      cheatCta.classList.add("hidden");
    } else {
      cheatCta.classList.remove("hidden");
      cheatCta.href = buildFlashHref(sheet.modIds);
      cheatCta.textContent =
        state.cheatScope === "recommended"
          ? `Flash Recommended Pack (${sheet.modIds.length}) →`
          : sheet.modIds.length > 0
            ? `Flash My Pack (${sheet.modIds.length}) →`
            : "Flash Stock Only →";
    }

    $("cheat-sheet-heading").textContent =
      state.cheatScope === "all"
        ? "All Catalog Mods — Reference Guide (Not One Installable Stack)"
        : state.cheatScope === "recommended"
          ? "Recommended Pack Operator Cheat Sheet (Simulator Preset)"
          : sheet.modIds.length > 0
            ? `Planned Mod Pack Cheat Sheet (${sheet.modIds.length} ${sheet.modIds.length === 1 ? "Mod" : "Mods"})`
            : "Planned Pack Cheat Sheet (Stock Firmware)";

    $("cheat-sheet-sub").textContent =
      state.cheatScope === "all"
        ? "Catalog reference covering all 17 mods — includes mutually exclusive pairs (Per-Mode Soft Keys vs 2-Page Soft Keys, SSB IF Shift vs Per-Band Filters) and experimental/untested items."
        : sheet.modIds.length > 0
          ? `Changes from stock for ${sheet.modIds.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}` +
            (boards.length > 0 ? ` · Expected boards: ${boards.join(" + ")}.` : ".")
          : "No mods selected — unmodified stock Yaesu FT-891 controls, menus, and CAT behavior.";

    if (sheet.groups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "panel small muted";
      empty.textContent =
        "Stock baseline: all front-panel controls, Menu items, and CAT commands behave per the standard Yaesu FT-891 manual. Choose a Quick Pack or check mods in the catalog to generate a custom guide.";
      host.appendChild(empty);
      return;
    }

    if (sheet.warnings.length > 0) {
      const warnBox = document.createElement("div");
      warnBox.className = "cheat-warnings";
      const warnTitle = document.createElement("strong");
      warnTitle.textContent = "Safety & Hardware Restrictions for This Selection";
      warnBox.appendChild(warnTitle);
      const ul = document.createElement("ul");
      for (const w of sheet.warnings) {
        const li = document.createElement("li");
        const b = document.createElement("strong");
        b.textContent = `${w.modName}: `;
        li.append(b, document.createTextNode(w.text));
        ul.appendChild(li);
      }
      warnBox.appendChild(ul);
      host.appendChild(warnBox);
    }

    for (const grp of sheet.groups) {
      const section = document.createElement("div");
      section.className = "cheat-group";
      const h3 = document.createElement("h3");
      h3.className = "cheat-group-title";
      h3.textContent = grp.group;
      section.appendChild(h3);

      const grid = document.createElement("div");
      grid.className = "cheat-grid";
      for (const entry of grp.entries) {
        const row = document.createElement("div");
        row.className = "cheat-row";
        const keyWrap = document.createElement("div");
        keyWrap.className = "cheat-key";
        const code = document.createElement("code");
        code.textContent = entry.key;
        keyWrap.appendChild(code);

        const descWrap = document.createElement("div");
        descWrap.className = "cheat-desc";
        descWrap.append(document.createTextNode(`${entry.desc} `));
        const modBtn = document.createElement("button");
        modBtn.type = "button";
        modBtn.className = "cheat-mod-tag";
        modBtn.dataset.cheatModId = entry.modId;
        modBtn.dataset.cheatEntryKey = entry.key;
        modBtn.textContent =
          entry.status === "untested" ? `${entry.modName} · Untested` : entry.modName;
        modBtn.addEventListener("click", () => openModModal(entry.modId, modBtn));
        descWrap.appendChild(modBtn);

        row.append(keyWrap, descWrap);
        grid.appendChild(row);
      }
      section.appendChild(grid);
      host.appendChild(section);
    }

    const footerBox = document.createElement("div");
    footerBox.className = "cheat-footer-box small muted";
    const holdTime = sheet.modIds.includes("key-bus") ? "~2 s" : "~1 s";
    const fStrong = document.createElement("strong");
    fStrong.textContent = "Check Your Installed Build: ";
    footerBox.append(
      fStrong,
      document.createTextNode(
        `Hold [F] (${holdTime}) for Menu 18-01 MAIN (shows build code if embedded; 18-02 DSP and 18-03 LCD show base versions), or send CAT VS; over Enhanced USB and paste into Web Flasher → Version Decoder. Installed code: __________.`
      )
    );
    host.appendChild(footerBox);
  }

  function renderModalContent(modId) {
    const p = PATCH_BY_ID[modId];
    if (!p) return;

    const badges = $("modal-mod-badges");
    badges.replaceChildren();
    const stBadge = document.createElement("span");
    stBadge.className = `status-badge ${
      p.status === "bench" ? "badge-bench" : p.status === "cpu" ? "badge-cpu" : "badge-untested"
    }`;
    stBadge.textContent = p.statusLabel;
    badges.appendChild(stBadge);
    for (const b of p.boards || []) {
      const bb = document.createElement("span");
      bb.className = "status-badge badge-board";
      bb.textContent = b;
      badges.appendChild(bb);
    }
    if (p.inRecommended) {
      const rb = document.createElement("span");
      rb.className = "pill pill-cyan";
      rb.textContent = p.simulatable ? "★ Recommended" : "★ Radio Bonus";
      badges.appendChild(rb);
    }

    $("modal-mod-title").textContent = p.name;
    const authorEl = $("modal-mod-author");
    authorEl.replaceChildren();
    const isK4VZ = p.author.includes("(K4VZ)");
    const csTag = document.createElement("span");
    csTag.className = `callsign-tag ${isK4VZ ? "callsign-k4vz" : "callsign-n1rwj"}`;
    csTag.textContent = isK4VZ ? "K4VZ" : "N1RWJ";
    authorEl.append(
      csTag,
      document.createTextNode(` ${p.author} · ${p.repo} · ${p.category}`)
    );

    const previewHost = $("modal-mod-preview");
    previewHost.replaceChildren();
    if (p.hardwareWarning) {
      const warn = document.createElement("div");
      warn.className = "mod-hw-warn small";
      warn.textContent = p.hardwareWarning;
      previewHost.appendChild(warn);
    }
    previewHost.appendChild(renderModLcdPreviewDom(p.id, document));

    const painEl = $("modal-mod-pain");
    painEl.replaceChildren();
    const painStrong = document.createElement("strong");
    painStrong.textContent = "Stock: ";
    painEl.append(painStrong, document.createTextNode(p.painPoint));

    const solEl = $("modal-mod-solution");
    solEl.replaceChildren();
    const solStrong = document.createElement("strong");
    solStrong.textContent = "Patched: ";
    solEl.append(solStrong, document.createTextNode(p.solution));

    $("modal-mod-gesture").textContent = p.gesture;

    const compatParts = [p.footprint];
    if (p.requires?.length) {
      compatParts.push(
        `Requires: ${p.requires.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
      );
    }
    if (p.conflicts?.length) {
      compatParts.push(
        `Conflicts with: ${p.conflicts.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", ")}`
      );
    }
    if (p.recommendedNote) compatParts.push(p.recommendedNote);
    $("modal-mod-compat").textContent = compatParts.join(" · ");

    const inPack = state.selectedIds.has(p.id);
    const toggleBtn = $("btn-modal-toggle-pack");
    toggleBtn.textContent = inPack ? "✓ In My Pack (Remove)" : "+ Add to My Pack";
    toggleBtn.className = inPack ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";

    const singleWithDeps = canonicalOrderPatchIds(
      Array.from(
        togglePatchSelection(new Set(), p.id, true, { includeNonSimulatable: true }).nextIds
      ),
      { includeNonSimulatable: true }
    );
    const simLink = $("link-modal-sim");
    if (p.simulatable) {
      const demoQ = p.demoId ? `&demo=${encodeURIComponent(p.demoId)}` : "";
      simLink.href = `./simulator.html?mods=${encodeURIComponent(singleWithDeps.join(","))}${demoQ}`;
      simLink.classList.remove("hidden");
    } else {
      simLink.classList.add("hidden");
    }
    $("link-modal-flash").href = `./flash.html?mods=${encodeURIComponent(singleWithDeps.join(","))}`;
    $("link-modal-source").href = p.docUrl || "#";
    $("modal-copy-status").textContent = "";
  }

  const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  let savedBackgroundState = [];

  function setBackgroundInert(isInert) {
    const modal = $("mod-detail-modal");
    if (isInert) {
      if (savedBackgroundState.length > 0) return;
      savedBackgroundState = [];
      for (const child of Array.from(document.body.children)) {
        if (child === modal) continue;
        savedBackgroundState.push({
          el: child,
          inert: Boolean(child.inert),
          ariaHidden: child.getAttribute("aria-hidden"),
        });
        child.inert = true;
        child.setAttribute("aria-hidden", "true");
      }
    } else {
      for (const entry of savedBackgroundState) {
        entry.el.inert = entry.inert;
        if (entry.ariaHidden === null) {
          entry.el.removeAttribute("aria-hidden");
        } else {
          entry.el.setAttribute("aria-hidden", entry.ariaHidden);
        }
      }
      savedBackgroundState = [];
    }
  }

  function getModalFocusables() {
    const dialog = $("mod-detail-modal")?.querySelector(".mod-modal-dialog");
    if (!dialog) return [];
    return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
      (el) => !el.classList.contains("hidden") && el.offsetParent !== null
    );
  }

  function openModModal(modId, triggerEl = null, { sync = true } = {}) {
    if (!PATCH_BY_ID[modId]) return;
    const wasOpen = Boolean(state.openModId);
    state.openModId = modId;
    if (!wasOpen) {
      const opener = triggerEl || document.activeElement;
      state.lastFocusEl = opener;
      state.lastFocusTarget = describeFocusTarget(opener);
    }
    renderModalContent(modId);
    $("mod-detail-modal").classList.remove("hidden");
    document.body.classList.add("modal-open");
    setBackgroundInert(true);
    if (sync) syncUrl({ replace: false });
    $("btn-modal-close").focus();
  }

  function closeModModal({ sync = true } = {}) {
    if (!state.openModId) return;
    const closedModId = state.openModId;
    state.openModId = "";
    $("mod-detail-modal").classList.add("hidden");
    document.body.classList.remove("modal-open");
    setBackgroundInert(false);
    if (sync) syncUrl({ replace: true });
    const restoreEl =
      state.lastFocusEl && state.lastFocusEl.isConnected && state.lastFocusEl !== document.body
        ? state.lastFocusEl
        : resolveFocusTarget(state.lastFocusTarget) ||
          resolveFocusTarget({ scope: "catalog", modId: closedModId, control: "preview-btn" }) ||
          document.querySelector("#catalog-filters .filter-pill.active");
    if (restoreEl && typeof restoreEl.focus === "function") {
      restoreEl.focus({ preventScroll: true });
    }
    state.lastFocusEl = null;
    state.lastFocusTarget = null;
  }

  function renderPresetBar() {
    const row = $("mods-preset-row");
    row.replaceChildren();
    for (const preset of DISTRIBUTION_PRESETS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-ghost btn-sm";
      btn.textContent = preset.shortLabel;
      btn.title = preset.description;
      btn.addEventListener("click", () => {
        state.selectedIds = new Set(preset.patchIds);
        showSelectionNote(`Loaded ${preset.name} (${preset.patchIds.length} mods).`);
        syncUrl({ replace: true });
        renderAll();
      });
      row.appendChild(btn);
    }
  }

  function renderAll() {
    updateSelectionLinksAndDock();
    renderCatalog();
    renderCheatSheet();
    if (state.openModId) {
      renderModalContent(state.openModId);
    }
  }

  // Wire controls
  $("btn-mods-clear").addEventListener("click", () => {
    state.selectedIds = new Set();
    showSelectionNote("Cleared pack — Stock Only selected.");
    syncUrl({ replace: true });
    renderAll();
  });

  const filters = [...document.querySelectorAll("#catalog-filters .filter-pill")];
  filters.forEach((pill, index) => {
    pill.addEventListener("click", () => {
      for (const other of filters) {
        other.classList.toggle("active", other === pill);
        other.setAttribute("aria-selected", String(other === pill));
        other.tabIndex = other === pill ? 0 : -1;
      }
      $("catalog-grid").setAttribute("aria-labelledby", pill.id);
      state.activeFilter = pill.dataset.filter || "all";
      renderCatalog();
    });
    pill.addEventListener("keydown", (ev) => {
      const next = {
        ArrowLeft: index - 1,
        ArrowRight: index + 1,
        Home: 0,
        End: filters.length - 1,
      }[ev.key];
      if (next === undefined) return;
      ev.preventDefault();
      const target = filters[(next + filters.length) % filters.length];
      target.focus();
      target.click();
    });
  });

  for (const sc of ["selected", "recommended", "all"]) {
    $(`cheat-scope-${sc}`).addEventListener("click", () => {
      state.cheatScope = sc;
      renderCheatSheet();
    });
  }

  $("btn-print-cheat").addEventListener("click", () => {
    globalThis.print?.();
  });

  $("btn-pack-copy").addEventListener("click", async () => {
    const shareUrl = buildModShareUrl(globalThis.location.href, "", state.selectedIds);
    try {
      await navigator.clipboard.writeText(shareUrl);
      showSelectionNote(`Copied pack link: ${shareUrl}`);
    } catch {
      showSelectionNote(shareUrl);
    }
  });

  $("btn-modal-close").addEventListener("click", () => closeModModal());
  $("mod-modal-backdrop").addEventListener("click", () => closeModModal());
  $("btn-modal-toggle-pack").addEventListener("click", () => {
    if (!state.openModId) return;
    toggleMod(state.openModId, !state.selectedIds.has(state.openModId));
  });
  $("btn-modal-copy-link").addEventListener("click", async () => {
    if (!state.openModId) return;
    const shareUrl = buildModShareUrl(globalThis.location.href, state.openModId);
    try {
      await navigator.clipboard.writeText(shareUrl);
      $("modal-copy-status").textContent = "Link copied!";
    } catch {
      $("modal-copy-status").textContent = shareUrl;
    }
  });

  document.addEventListener("keydown", (ev) => {
    if (!state.openModId) return;
    if (ev.key === "Escape") {
      closeModModal();
      return;
    }
    if (ev.key === "Tab") {
      const focusables = getModalFocusables();
      if (focusables.length === 0) {
        ev.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (ev.shiftKey) {
        if (active === first || !focusables.includes(active)) {
          ev.preventDefault();
          last.focus();
        }
      } else if (active === last || !focusables.includes(active)) {
        ev.preventDefault();
        first.focus();
      }
    }
  });

  globalThis.addEventListener?.("popstate", () => {
    const parsed = parseModsPageQuery(
      globalThis.location?.search || "",
      globalThis.location?.hash || ""
    );
    if (parsed.hasExplicitSelection) {
      state.selectedIds = parsed.selectedIds;
      renderAll();
    }
    if (parsed.modalModId && parsed.modalModId !== state.openModId) {
      openModModal(parsed.modalModId, null, { sync: false });
    } else if (!parsed.modalModId && state.openModId) {
      closeModModal({ sync: false });
    }
  });

  renderPresetBar();
  if (initial.note) showSelectionNote(initial.note);
  renderAll();
  if (initial.modalModId) {
    openModModal(initial.modalModId, null, { sync: false });
  }
}

if (typeof document !== "undefined") {
  initModsPage();
}
