/**
 * Landing page controller for FT-891 Open Firmware (index.html).
 * Drives the synchronized simulator walkthrough video with zero WebAssembly overhead.
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID } from "./catalog.js";
import { evidenceDefinition } from "./patch_evidence.js";
import { mountWalkthroughPlayer } from "./walkthrough.js";

for (const badge of document.querySelectorAll("[data-evidence]")) {
  const mod = PATCH_BY_ID[badge.dataset.evidence];
  const needsBadge = mod.status !== "bench" && mod.status !== "reported";
  if (!needsBadge) {
    badge.hidden = true;
    badge.textContent = "";
    badge.removeAttribute("title");
    continue;
  }
  badge.hidden = false;
  badge.textContent = mod.statusLabel;
  badge.title = evidenceDefinition(mod.status).summary;
  badge.classList.add(mod.status === "cpu" || mod.status === "partial" ? "badge-cpu" : "badge-untested");
}

mountWalkthroughPlayer({
  videoEl: document.getElementById("hero-video"),
  tabsEl: document.getElementById("hero-preview-tabs"),
  actionEl: document.getElementById("hero-wt-action"),
  captionEl: document.getElementById("hero-lcd-caption"),
  progressEl: document.getElementById("hero-wt-progress"),
  toggleBtnEl: document.getElementById("btn-hero-play"),
});
