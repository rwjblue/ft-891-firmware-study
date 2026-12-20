/**
 * Progressive-enhancement filter, keyword/mod search, and anchor-copy controller
 * for the public Changelog page (changelog.html).
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID } from "./catalog.js";

const filtersEl = document.getElementById("changelog-filters");
const searchEl = document.getElementById("changelog-search");
const countEl = document.getElementById("changelog-count");
const emptyEl = document.getElementById("changelog-empty");
const resetEl = document.getElementById("changelog-reset");
const timelineEl = document.getElementById("changelog-timeline");
const archiveEl = document.querySelector(".changelog-archive");

const entries = Array.from(document.querySelectorAll(".changelog-entry"));
let activeFilter = "all";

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

function matchesFilter(el, filter) {
  const surface = el.dataset.surface || "";
  const sections = (el.dataset.sections || "").split(",");
  if (filter === "firmware") return surface === "firmware";
  if (filter === "tools") return surface !== "firmware";
  if (filter === "fixed") return sections.includes("fixed");
  return true;
}

function applyFilters() {
  const query = (searchEl?.value || "").trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];

  let visibleCurrent = 0;
  let visibleArchive = 0;

  for (const el of entries) {
    const inArchive = Boolean(archiveEl && archiveEl.contains(el));
    const okFilter = matchesFilter(el, activeFilter);
    const corpus = searchCorpus.get(el) || "";
    const okQuery = !terms.length || terms.every(term => corpus.includes(term));
    const visible = okFilter && okQuery;
    el.hidden = !visible;
    el.classList.toggle("hidden", !visible);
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
    if ((query || activeFilter !== "all") && visibleArchive > 0 && visibleCurrent === 0) {
      archiveEl.open = true;
    }
  }
  if (countEl) {
    if (activeFilter === "all" && !query) {
      countEl.textContent = `Showing ${visibleCurrent} recent updates` +
        (visibleArchive ? ` (+ ${visibleArchive} archived)` : "");
    } else {
      countEl.textContent = `Showing ${totalVisible} matching update${totalVisible === 1 ? "" : "s"}`;
    }
  }
}

function setFilter(next) {
  activeFilter = next;
  if (!filtersEl) return;
  for (const btn of filtersEl.querySelectorAll("button[data-filter]")) {
    const selected = btn.dataset.filter === next;
    btn.classList.toggle("active", selected);
    btn.setAttribute("aria-pressed", String(selected));
  }
  applyFilters();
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

for (const btn of document.querySelectorAll("button[data-anchor]")) {
  btn.addEventListener("click", async () => {
    const id = btn.dataset.anchor;
    if (!id) return;
    const url = `${location.origin}${location.pathname}#${id}`;
    try {
      await navigator.clipboard?.writeText?.(url);
      btn.textContent = "Copied";
    } catch {
      location.hash = `#${id}`;
      btn.textContent = "Linked";
    }
    setTimeout(() => {
      btn.textContent = "Copy link";
    }, 1800);
  });
}

function revealHashTarget() {
  const raw = location.hash.slice(1);
  if (!raw) return;
  const target = document.getElementById(raw);
  if (target && archiveEl && archiveEl.contains(target)) {
    archiveEl.open = true;
  }
}

window.addEventListener("hashchange", revealHashTarget);
revealHashTarget();
applyFilters();
