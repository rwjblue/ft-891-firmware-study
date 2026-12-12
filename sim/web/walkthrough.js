/**
 * Synchronized walkthrough video player for the FT-891 Open Firmware showcase & simulator.
 * Drives pure-hardware video playback with synced HTML chapter pills and action captions
 * outside the radio bezel (zero burned-in text over the LCD, zero WebAssembly overhead).
 * Clean-room MIT implementation.
 */

export const WALKTHROUGH_DURATION_SEC = 25.04;
export const WALKTHROUGH_PLAYBACK_RATE = 0.65;

export const WALKTHROUGH_CHAPTERS = Object.freeze([
  {
    id: "shift-pg2",
    startSec: 0,
    endSec: 3.76,
    tabLabel: "1. Hold [F] + PG2",
    actionBadge: "Hold [F] → CLAR",
    caption:
      "Hold [F] to preview KEY / PWR / BFO / PG2 favorites and live RF power, then tap CLAR to flip [A]/[B]/[C] to Page 2 (WDH / DNR / MON).",
  },
  {
    id: "menu-favorite",
    startSec: 3.76,
    endSec: 13.29,
    tabLabel: "2. [F]+[B] Power",
    actionBadge: "Hold [F] + [B] → MULTI",
    caption:
      "Jump straight into MENU 16-01 HF SSB PWR in one chord, push MULTI, and dial TX power live without scrolling through 159 menu items.",
  },
  {
    id: "dual-tx",
    startSec: 13.29,
    endSec: 16.89,
    tabLabel: "3. PTT Dual TX",
    actionBadge: "Key PTT TX",
    caption:
      "Key PTT to see live PO + SWR meters simultaneously alongside 13.2V battery sag — unkeying restores VFO-B immediately.",
  },
  {
    id: "compare-stock",
    startSec: 16.89,
    endSec: WALKTHROUGH_DURATION_SEC,
    tabLabel: "4. Compare Stock",
    actionBadge: "Compare vs. Stock",
    caption:
      "Flip to Compare vs. Stock to run real factory firmware (left) side-by-side against Patched (right), with changed pixels glowing pink.",
  },
]);

/**
 * Resolve the active walkthrough chapter and intra-chapter progress [0..1] for a timestamp.
 */
export function findWalkthroughChapter(timeSec, chapters = WALKTHROUGH_CHAPTERS) {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return { index: 0, chapter: null, progress: 0 };
  }
  const t = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i];
    const isLast = i === chapters.length - 1;
    if (t < ch.endSec || isLast) {
      const span = Math.max(0.01, ch.endSec - ch.startSec);
      const progress = Math.max(0, Math.min(1, (t - ch.startSec) / span));
      return { index: i, chapter: ch, progress };
    }
  }
  const lastIdx = chapters.length - 1;
  return { index: lastIdx, chapter: chapters[lastIdx], progress: 1 };
}

/**
 * Mount a synchronized walkthrough player onto a <video> + chapter strip DOM set.
 */
export function mountWalkthroughPlayer({
  videoEl,
  tabsEl,
  actionEl,
  captionEl,
  progressEl,
  toggleBtnEl,
  chapters = WALKTHROUGH_CHAPTERS,
  playbackRate = WALKTHROUGH_PLAYBACK_RATE,
}) {
  if (!videoEl || !tabsEl) {
    return { pause() {}, play() {}, seekToChapter() {}, destroy() {} };
  }

  let rafId = null;
  let lastChapterIdx = -1;
  let userPaused = false;
  let destroyed = false;
  const targetRate =
    Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : WALKTHROUGH_PLAYBACK_RATE;

  function applyPlaybackRate() {
    videoEl.defaultPlaybackRate = targetRate;
    if (videoEl.playbackRate !== targetRate) {
      videoEl.playbackRate = targetRate;
    }
  }

  const prefersReducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  tabsEl.innerHTML = "";
  const tabButtons = chapters.map((ch, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preview-tab walkthrough-tab" + (idx === 0 ? " active" : "");
    btn.dataset.chapterId = ch.id;
    btn.dataset.chapterIdx = String(idx);
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", idx === 0 ? "true" : "false");

    const lbl = document.createElement("span");
    lbl.className = "wt-tab-label";
    lbl.textContent = ch.tabLabel;

    const bar = document.createElement("span");
    bar.className = "wt-tab-fill";
    bar.setAttribute("aria-hidden", "true");

    btn.append(lbl, bar);
    btn.addEventListener("click", () => seekToChapter(idx, { autoplay: true }));
    tabsEl.appendChild(btn);
    return btn;
  });

  function syncPlayStateUi() {
    if (!toggleBtnEl) return;
    const playing = !videoEl.paused && !videoEl.ended;
    toggleBtnEl.textContent = playing ? "Pause" : "Play";
    toggleBtnEl.setAttribute("aria-pressed", playing ? "false" : "true");
    toggleBtnEl.setAttribute(
      "aria-label",
      playing ? "Pause walkthrough video" : "Play walkthrough video"
    );
  }

  function renderAtTime(timeSec) {
    const { index, chapter, progress } = findWalkthroughChapter(timeSec, chapters);
    if (!chapter) return;

    if (index !== lastChapterIdx) {
      lastChapterIdx = index;
      if (actionEl) actionEl.textContent = chapter.actionBadge;
      if (captionEl) captionEl.textContent = chapter.caption;
      tabButtons.forEach((btn, idx) => {
        const active = idx === index;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
        if (!active) {
          btn.style.setProperty("--wt-progress", idx < index ? "100%" : "0%");
        }
      });
    }

    const activeBtn = tabButtons[index];
    if (activeBtn) {
      activeBtn.style.setProperty("--wt-progress", `${(progress * 100).toFixed(1)}%`);
    }
    if (progressEl) {
      const totalDur =
        Number.isFinite(videoEl.duration) && videoEl.duration > 0
          ? videoEl.duration
          : WALKTHROUGH_DURATION_SEC;
      const totalPct = Math.max(0, Math.min(100, (timeSec / totalDur) * 100));
      progressEl.style.width = `${totalPct.toFixed(1)}%`;
    }
  }

  function stopRaf() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function tick() {
    if (destroyed) return;
    renderAtTime(videoEl.currentTime || 0);
    if (!videoEl.paused && !videoEl.ended) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  }

  function startRaf() {
    if (destroyed || rafId !== null) return;
    rafId = requestAnimationFrame(tick);
  }

  function seekToChapter(idx, { autoplay = true } = {}) {
    const clamped = Math.max(0, Math.min(chapters.length - 1, idx));
    const ch = chapters[clamped];
    if (!ch) return;
    try {
      videoEl.currentTime = ch.startSec + 0.02;
    } catch {
      // Video metadata may not be loaded yet; rendering still updates immediately.
    }
    renderAtTime(ch.startSec);
    if (autoplay) {
      userPaused = false;
      const p = videoEl.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
  }

  function pause() {
    stopRaf();
    if (!videoEl.paused) {
      videoEl.pause();
    }
    syncPlayStateUi();
  }

  function play() {
    if (destroyed || userPaused || prefersReducedMotion) {
      syncPlayStateUi();
      return;
    }
    const p = videoEl.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }

  function togglePlay() {
    if (videoEl.paused || videoEl.ended) {
      userPaused = false;
      const p = videoEl.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } else {
      userPaused = true;
      videoEl.pause();
    }
  }

  const onPlay = () => {
    applyPlaybackRate();
    syncPlayStateUi();
    startRaf();
  };
  const onLoadedMetadata = () => {
    applyPlaybackRate();
  };
  const onPause = () => {
    stopRaf();
    syncPlayStateUi();
    renderAtTime(videoEl.currentTime || 0);
  };
  const onTimeUpdate = () => {
    renderAtTime(videoEl.currentTime || 0);
  };

  videoEl.addEventListener("loadedmetadata", onLoadedMetadata);
  videoEl.addEventListener("play", onPlay);
  videoEl.addEventListener("pause", onPause);
  videoEl.addEventListener("timeupdate", onTimeUpdate);
  videoEl.addEventListener("click", togglePlay);
  if (toggleBtnEl) {
    toggleBtnEl.addEventListener("click", togglePlay);
  }

  applyPlaybackRate();
  renderAtTime(0);
  if (prefersReducedMotion) {
    videoEl.removeAttribute("autoplay");
    videoEl.pause();
  } else {
    const p = videoEl.play();
    if (p && typeof p.catch === "function") p.catch(() => {});
  }
  syncPlayStateUi();

  return {
    pause,
    play,
    seekToChapter,
    destroy() {
      destroyed = true;
      stopRaf();
      videoEl.removeEventListener("loadedmetadata", onLoadedMetadata);
      videoEl.removeEventListener("play", onPlay);
      videoEl.removeEventListener("pause", onPause);
      videoEl.removeEventListener("timeupdate", onTimeUpdate);
      videoEl.removeEventListener("click", togglePlay);
      if (toggleBtnEl) {
        toggleBtnEl.removeEventListener("click", togglePlay);
      }
    },
  };
}
