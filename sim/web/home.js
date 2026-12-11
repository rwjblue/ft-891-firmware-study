/**
 * Landing page controller for FT-891 Open Firmware (index.html).
 * Drives the synchronized simulator walkthrough video with zero WebAssembly overhead.
 * Clean-room MIT implementation.
 */

import { mountWalkthroughPlayer } from "./walkthrough.js";

mountWalkthroughPlayer({
  videoEl: document.getElementById("hero-video"),
  tabsEl: document.getElementById("hero-preview-tabs"),
  actionEl: document.getElementById("hero-wt-action"),
  captionEl: document.getElementById("hero-lcd-caption"),
  progressEl: document.getElementById("hero-wt-progress"),
  toggleBtnEl: document.getElementById("btn-hero-play"),
});
