/**
 * Progressive-enhancement filter, keyword/mod search, URL-state sync, and
 * anchor-copy controller for the public Changelog page (changelog.html).
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID } from "./catalog.js";

const VALID_FILTERS = new Set(["all", "firmware", "tools", "fixed"]);

const filtersEl = document.getElementById("changelog-filters");
const searchEl = document.getElementById("changelog-search");
const countEl = document.getElementById("changelog-count");
const emptyEl = document.getElementById("changelog-empty");
const resetEl = document.getElementById("changelog-reset");
const timelineEl = document.getElementById("changelog-timeline");
const archiveEl = document.querySelector(".changelog-archive");
const archiveLabelEl = document.getElementById("changelog-archive-label");
const copyStatusEl = document.getElementById("changelog-copy-status");

const entries = Array.from(document.querySelectorAll(".changelog-entry"));
const totalArchived = Number(archiveLabelEl?.dataset.total || 0);
let activeFilter = "all";
let archiveAutoOpened = false;
let archiveUserOpened = false;

function expandedModKeywords(rawMods) {
  if (!rawMods) return "";
  const parts = [];
  for (const id of rawMods.split(",")) {
    const trimmed = id.trim();
    if (!trimmed) continue;
    parts.push(trimmed);
    const mod = PATCH_BY_ID[trimmed];
    if (mod) {
      if (mod.name) parts.push(mod.name);
      if (mod.shortName) parts.push(mod.shortName);
      if (mod.category) parts.push(mod.category);
      if (Array.isArray(mod.aliases)) parts.push(...mod.aliases);
    }
  }
  return parts.join(" ").toLowerCase();
}

const searchCorpus = new Map(
  entries.map(el => [
    el,
    `${el.dataset.search || ""} ${expandedModKeywords(el.dataset.mods || "")}`,
  ]),
);

const fixedSearchCorpus = new Map(
  entries.map(el => [
    el,
    `${el.dataset.fixedSearch || ""} ${expandedModKeywords(el.dataset.fixedMods || "")}`,
  ]),
);

function matchesFilter(el, filter) {
  const surface = el.dataset.surface || "";
  const sections = (el.dataset.sections || "").split(",");
  if (filter === "firmware") return surface === "firmware";
  if (filter === "tools") return surface !== "firmware";
  if (filter === "fixed") return sections.includes("fixed");
  return true;
}

function updateFixItemVisibility(entryEl, onlyFixes) {
  const items = Array.from(entryEl.querySelectorAll(".changelog-item"));
  let hiddenCount = 0;
  const expanded = entryEl.dataset.fixesExpanded === "1";

  for (const item of items) {
    const isFixed = item.dataset.section === "fixed";
    const shouldHide = onlyFixes && !expanded && !isFixed;
    item.hidden = shouldHide;
    item.classList.toggle("hidden", shouldHide);
    if (shouldHide) hiddenCount += 1;
  }

  let toggleBtn = entryEl.querySelector(".changelog-show-other");
  if (onlyFixes && (hiddenCount > 0 || expanded)) {
    const nonFixCount = items.filter(i => i.dataset.section !== "fixed").length;
    if (nonFixCount === 0) {
      toggleBtn?.remove();
      return;
    }
    if (!toggleBtn) {
      toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "btn btn-ghost btn-sm changelog-show-other";
      toggleBtn.addEventListener("click", () => {
        entryEl.dataset.fixesExpanded = entryEl.dataset.fixesExpanded === "1" ? "" : "1";
        updateFixItemVisibility(entryEl, activeFilter === "fixed");
      });
      const list = entryEl.querySelector(".changelog-items");
      list?.insertAdjacentElement("afterend", toggleBtn);
    }
    toggleBtn.textContent = expanded
      ? "Show fixes only"
      : `Show ${nonFixCount} other item${nonFixCount === 1 ? "" : "s"} in this release`;
    toggleBtn.setAttribute("aria-expanded", String(expanded));
  } else {
    delete entryEl.dataset.fixesExpanded;
    toggleBtn?.remove();
  }
}

function syncUrlState() {
  if (typeof history?.replaceState !== "function" || typeof location === "undefined") return;
  const params = new URLSearchParams(location.search);
  if (activeFilter !== "all") params.set("filter", activeFilter);
  else params.delete("filter");
  const query = (searchEl?.value || "").trim();
  if (query) params.set("q", query);
  else params.delete("q");
  const qs = params.toString();
  const nextUrl = `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`;
  const currentUrl = `${location.pathname}${location.search}${location.hash}`;
  if (nextUrl !== currentUrl) {
    history.replaceState(null, "", nextUrl);
  }
}

function applyFilters({ syncUrl = true } = {}) {
  const query = (searchEl?.value || "").trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];
  const isFiltered = activeFilter !== "all" || terms.length > 0;
  const onlyFixes = activeFilter === "fixed";

  let visibleCurrent = 0;
  let visibleArchive = 0;

  for (const el of entries) {
    const inArchive = Boolean(archiveEl && archiveEl.contains(el));
    const okFilter = matchesFilter(el, activeFilter);
    const corpus = (onlyFixes ? fixedSearchCorpus.get(el) : searchCorpus.get(el)) || "";
    const okQuery = !terms.length || terms.every(term => corpus.includes(term));
    const visible = okFilter && okQuery;
    el.hidden = !visible;
    el.classList.toggle("hidden", !visible);
    updateFixItemVisibility(el, visible && onlyFixes);
    if (visible) {
      if (inArchive) visibleArchive += 1;
      else visibleCurrent += 1;
    }
  }

  const totalVisible = visibleCurrent + visibleArchive;
  if (emptyEl) emptyEl.classList.toggle("hidden", totalVisible > 0);
  if (timelineEl) {
    timelineEl.hidden = visibleCurrent === 0;
    timelineEl.classList.toggle("hidden", visibleCurrent === 0);
  }
  if (archiveEl) {
    archiveEl.hidden = visibleArchive === 0;
    archiveEl.classList.toggle("hidden", visibleArchive === 0);
    const shouldAutoOpenArchive = isFiltered && visibleArchive > 0 && (visibleCurrent === 0 || terms.length > 0);
    if (shouldAutoOpenArchive) {
      if (!archiveEl.open) {
        archiveEl.open = true;
        archiveAutoOpened = true;
      }
    } else if (archiveAutoOpened && !archiveUserOpened) {
      archiveEl.open = false;
      archiveAutoOpened = false;
    }
  }
  if (archiveLabelEl) {
    if (isFiltered) {
      archiveLabelEl.textContent =
        `Earlier history (Dec 10–15 · ${visibleArchive} matching milestone${visibleArchive === 1 ? "" : "s"})`;
    } else {
      const count = totalArchived || visibleArchive;
      archiveLabelEl.textContent =
        `Earlier history (Dec 10–15, pre-v2 builds · ${count} milestone${count === 1 ? "" : "s"})`;
    }
  }
  if (countEl) {
    if (!isFiltered) {
      countEl.textContent = `Showing ${visibleCurrent} recent updates` +
        (visibleArchive ? ` (+ ${visibleArchive} archived)` : "");
    } else if (visibleArchive > 0 && visibleCurrent > 0) {
      countEl.textContent = `Showing ${visibleCurrent} recent + ${visibleArchive} archived match${totalVisible === 1 ? "" : "es"}`;
    } else if (visibleArchive > 0) {
      countEl.textContent = `Showing ${visibleArchive} archived match${visibleArchive === 1 ? "" : "es"}`;
    } else {
      countEl.textContent = `Showing ${visibleCurrent} matching update${visibleCurrent === 1 ? "" : "s"}`;
    }
  }
  if (syncUrl) syncUrlState();
}

function updateFilterButtons(next) {
  if (!filtersEl) return;
  for (const btn of filtersEl.querySelectorAll("button[data-filter]")) {
    const selected = btn.dataset.filter === next;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-pressed", String(selected));
  }
}

function setFilter(next, options = {}) {
  activeFilter = VALID_FILTERS.has(next) ? next : "all";
  updateFilterButtons(activeFilter);
  applyFilters(options);
}

if (archiveEl) {
  const summary = archiveEl.querySelector("summary");
  summary?.addEventListener("click", () => {
    // Track explicit manual toggles so clearing a search respects user choice.
    const willBeOpen = !archiveEl.open;
    archiveUserOpened = willBeOpen;
    if (!willBeOpen) archiveAutoOpened = false;
  });
}

if (filtersEl) {
  filtersEl.addEventListener("click", event => {
    const btn = event.target?.closest?.("button[data-filter]");
    if (!btn) return;
    setFilter(btn.dataset.filter || "all");
  });
}

if (searchEl) {
  searchEl.addEventListener("input", () => applyFilters());
}

if (resetEl) {
  resetEl.addEventListener("click", () => {
    if (searchEl) searchEl.value = "";
    setFilter("all");
  });
}

const copyTimers = new WeakMap();

for (const btn of document.querySelectorAll("button[data-anchor]")) {
  btn.addEventListener("click", async () => {
    const id = btn.dataset.anchor;
    if (!id) return;
    const url = new URL(`./changelog/${encodeURIComponent(id)}/`, location.href).href;
    const prevTimer = copyTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);

    let copied = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (copied) {
      btn.textContent = "Copied";
      if (copyStatusEl) copyStatusEl.textContent = "Link copied to clipboard.";
    } else {
      location.hash = `#${id}`;
      btn.textContent = "Linked";
      if (copyStatusEl) copyStatusEl.textContent = "Updated page URL with anchor link.";
    }
    const timer = setTimeout(() => {
      btn.textContent = "Copy link";
      copyTimers.delete(btn);
    }, 1800);
    copyTimers.set(btn, timer);
  });
}

function revealHashTarget() {
  const raw = location.hash.slice(1);
  if (!raw) return;
  const target = document.getElementById(raw);
  if (!target) return;

  let needsScroll = false;
  if (target.hidden) {
    if (searchEl) searchEl.value = "";
    setFilter("all");
    needsScroll = true;
  }
  if (archiveEl && archiveEl.contains(target) && !archiveEl.open) {
    archiveEl.open = true;
    archiveUserOpened = true;
    needsScroll = true;
  }
  if (needsScroll && typeof target.scrollIntoView === "function") {
    requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
  }
}

function hydrateFromUrl() {
  if (typeof location === "undefined") return;
  const params = new URLSearchParams(location.search);
  const initialFilter = params.get("filter") || "all";
  const initialQuery = params.get("q") || "";
  activeFilter = VALID_FILTERS.has(initialFilter) ? initialFilter : "all";
  if (searchEl && initialQuery) searchEl.value = initialQuery;
  updateFilterButtons(activeFilter);
}

window.addEventListener("hashchange", revealHashTarget);
hydrateFromUrl();
applyFilters({ syncUrl: false });
revealHashTarget();
