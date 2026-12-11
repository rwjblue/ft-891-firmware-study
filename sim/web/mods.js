/**
 * Mod catalog page controller for FT-891 Open Firmware (mods.html).
 * Renders the filterable mod catalog with direct links into simulator.html.
 * Clean-room MIT implementation.
 */

import { PATCH_CATALOG, groupCatalogByCategory } from "./catalog.js";

function buildModCard(p) {
  const card = document.createElement("article");
  card.className = "mod-card" + (p.inRecommended ? " in-rec" : "");

  const top = document.createElement("div");
  top.className = "mod-top";

  const badges = document.createElement("div");
  badges.className = "mod-badges";

  const stBadge = document.createElement("span");
  stBadge.className = `status-badge ${p.status === "bench" ? "badge-bench" : "badge-cpu"}`;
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

  top.appendChild(badges);

  const title = document.createElement("h3");
  title.textContent = p.name;

  const author = document.createElement("div");
  author.className = "mod-author";
  const isK4VZ = p.repo.startsWith("fventuri/");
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
  pain.innerHTML = `<strong>Stock:</strong> `;
  pain.appendChild(document.createTextNode(p.painPoint));
  const fix = document.createElement("div");
  fix.className = "mod-fix";
  fix.innerHTML = `<strong>Patched:</strong> `;
  fix.appendChild(document.createTextNode(p.solution));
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

  card.append(top, title, author, compare, gesture, footer);
  return card;
}

function renderCatalog(filter = "all") {
  const host = document.getElementById("catalog-grid");
  if (!host) return;
  host.innerHTML = "";

  const items = PATCH_CATALOG.filter((p) => {
    if (filter === "all") return true;
    if (filter === "recommended") return p.inRecommended;
    return p.category === filter;
  });

  const grouped = filter === "all" || filter === "recommended";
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
      count.textContent = `${group.items.length} ${group.items.length === 1 ? "mod" : "mods"}`;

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
    return;
  }

  host.className = "catalog-grid";
  for (const p of items) {
    host.appendChild(buildModCard(p));
  }
}

renderCatalog("all");
for (const pill of document.querySelectorAll(".filter-pill")) {
  pill.addEventListener("click", () => {
    for (const other of document.querySelectorAll(".filter-pill")) {
      other.classList.remove("active");
      other.setAttribute("aria-selected", "false");
    }
    pill.classList.add("active");
    pill.setAttribute("aria-selected", "true");
    renderCatalog(pill.dataset.filter);
  });
}
