// Run before the stylesheet so a saved choice applies on first paint.
(() => {
  const key = "ft891-site-theme";
  const labKey = "ft891-lab-mode";
  const root = document.documentElement;
  const scriptBaseUrl = (() => {
    try {
      const src = document.currentScript?.src;
      if (src) return new URL("./", src);
    } catch {
      // Fallback to relative paths in non-browser test harnesses.
    }
    return null;
  })();

  function siteRootUrl(relPath) {
    const clean = String(relPath || "").replace(/^\.\//, "");
    if (scriptBaseUrl) {
      try {
        return new URL(clean, scriptBaseUrl).href;
      } catch {
        // Fall through to relative path.
      }
    }
    return `./${clean}`;
  }
  function apply(value) {
    root.style.colorScheme = value === "light" || value === "dark" ? value : "";
  }
  try {
    apply(localStorage.getItem(key));
  } catch {
    // With storage blocked, CSS follows the system until a choice is made.
  }

  let labActive = false;
  function applyLabAttr(active) {
    labActive = Boolean(active);
    if (labActive) {
      root.setAttribute?.("data-ft891-lab", "1");
      if (root.dataset) root.dataset.ft891Lab = "1";
    } else {
      root.removeAttribute?.("data-ft891-lab");
      if (root.dataset) delete root.dataset.ft891Lab;
    }
  }
  {
    let param = null;
    if (typeof location !== "undefined" && typeof location.search === "string" && typeof URLSearchParams === "function") {
      try {
        param = new URLSearchParams(location.search).get("lab");
      } catch {
        param = null;
      }
    }
    if (param === "1" || param === "true") {
      applyLabAttr(true);
      try {
        localStorage.setItem(labKey, "1");
      } catch {
        // Storage blocked: honor ?lab=1 for this page load only.
      }
    } else if (param === "0" || param === "false") {
      applyLabAttr(false);
      try {
        localStorage.removeItem(labKey);
      } catch {
        // Ignore blocked storage.
      }
    } else {
      let stored = false;
      try {
        stored = localStorage.getItem(labKey) === "1";
      } catch {
        stored = false;
      }
      applyLabAttr(stored);
    }
  }

  let labBannerEl = null;
  let updateBannerEl = null;
  function syncTopBannersOffset() {
    const labH = labBannerEl ? Number(labBannerEl.offsetHeight) || 0 : 0;
    const updH = updateBannerEl ? Number(updateBannerEl.offsetHeight) || 0 : 0;
    const total = labH + updH;
    if (total > 0) {
      root.style?.setProperty?.("--site-banner-offset", `${total}px`);
    } else {
      root.style?.removeProperty?.("--site-banner-offset");
    }
    if (updateBannerEl && updateBannerEl.style) {
      updateBannerEl.style.top = labH > 0 ? `${labH}px` : "";
    }
  }

  function syncNavHeight() {
    const nav = document.querySelector?.("nav.site-nav");
    if (!nav) return;
    const rawH = typeof nav.getBoundingClientRect === "function"
      ? nav.getBoundingClientRect().height
      : Number(nav.offsetHeight) || 0;
    const h = Math.ceil(rawH);
    if (h > 0) {
      root.style?.setProperty?.("--site-nav-h", `${h}px`);
    }
  }

  function setupLabBanner() {
    if (!labActive || labBannerEl) return;
    const banner = document.createElement("div");
    banner.id = "site-lab-banner";
    banner.className = "site-lab-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-label", "Lab mode active");

    const inner = document.createElement("div");
    inner.className = "site-update-banner-inner";

    const copy = document.createElement("div");
    copy.className = "site-update-banner-copy";

    const badge = document.createElement("span");
    badge.className = "site-lab-badge";
    badge.textContent = "Lab mode";

    const text = document.createElement("span");
    text.className = "site-update-text";
    text.setAttribute("role", "status");
    text.textContent = "Experimental features enabled across this site (simulator-tested, not yet radio-verified).";

    copy.append(badge, text);

    const actions = document.createElement("div");
    actions.className = "site-update-banner-actions";

    const disableBtn = document.createElement("button");
    disableBtn.type = "button";
    disableBtn.className = "site-update-dismiss site-lab-off";
    disableBtn.textContent = "Turn off";
    disableBtn.setAttribute("aria-label", "Turn off lab mode");
    let labResizeObserver = null;
    disableBtn.addEventListener("click", () => {
      applyLabAttr(false);
      try {
        localStorage.removeItem(labKey);
      } catch {
        // Ignore blocked storage.
      }
      if (typeof location !== "undefined" && typeof history !== "undefined" && typeof history.replaceState === "function" && typeof URLSearchParams === "function") {
        try {
          const params = new URLSearchParams(location.search || "");
          if (params.has("lab")) {
            params.delete("lab");
            const qs = params.toString();
            history.replaceState(null, "", `${location.pathname || ""}${qs ? `?${qs}` : ""}${location.hash || ""}`);
          }
        } catch {
          // Ignore invalid URL environments.
        }
      }
      if (labResizeObserver) {
        labResizeObserver.disconnect?.();
        labResizeObserver = null;
      }
      if (labBannerEl) {
        labBannerEl.remove?.();
        labBannerEl = null;
      }
      syncTopBannersOffset();
      if (typeof CustomEvent === "function" && typeof globalThis.dispatchEvent === "function") {
        globalThis.dispatchEvent(new CustomEvent("ft891:lab-mode-change", { detail: { enabled: false } }));
      }
    });

    actions.append(disableBtn);
    inner.append(copy, actions);
    banner.append(inner);

    const nav = document.querySelector?.("nav.site-nav");
    if (nav?.parentNode?.insertBefore) {
      nav.parentNode.insertBefore(banner, nav);
    } else if (document.body?.prepend) {
      document.body.prepend(banner);
    } else if (document.body?.append) {
      document.body.append(banner);
    } else {
      return;
    }

    labBannerEl = banner;
    syncTopBannersOffset();
    if (typeof ResizeObserver === "function") {
      labResizeObserver = new ResizeObserver(() => syncTopBannersOffset());
      labResizeObserver.observe(banner);
    }
    globalThis.addEventListener?.("resize", () => {
      if (labBannerEl) syncTopBannersOffset();
    });
  }

  const BUILD_COMMIT_RE = /^[0-9a-f]{40}$/i;
  const RADIO_LOCK_NAME = "ft891-flash-uncertain-write";
  const UPDATE_POLL_INTERVAL_MS = 3 * 60 * 1000;
  const UPDATE_MIN_CHECK_GAP_MS = 30 * 1000;
  let pendingChangelog = null;
  let handleChangelogIndex = (data) => {
    pendingChangelog = data;
  };
  globalThis.addEventListener?.("ft891:changelog-index", (event) => {
    handleChangelogIndex(event?.detail);
  });

  function setupSiteUpdateMonitor() {
    const buildMeta = document.querySelector?.('meta[name="ft891-site-build"]');
    const rawLoaded = buildMeta?.getAttribute?.("content") || buildMeta?.content || "";
    const loadedBuild = String(rawLoaded).trim().toLowerCase();
    if (!BUILD_COMMIT_RE.test(loadedBuild)) return;

    const distMeta = document.querySelector?.('meta[name="ft891-firmware-distribution"]');
    const rawLoadedDist = distMeta?.getAttribute?.("content") || distMeta?.content || "";
    const loadedDist = /^\d+$/.test(String(rawLoadedDist).trim()) ? Number(String(rawLoadedDist).trim()) : 0;

    let detectedBuild = "";
    let detectedDist = 0;
    let detectedDistHasPatchChanges = false;
    let dismissedBuild = "";
    let lastCheckAt = Date.now();
    let inFlight = false;
    let bannerEl = null;
    let badgeEl = null;
    let textEl = null;
    let changelogLinkEl = null;
    let resizeObserver = null;

    function isFlashPage() {
      if (document.body?.classList?.contains?.("flash-page")) return true;
      const pathname = typeof location !== "undefined" ? String(location.pathname || "") : "";
      return pathname.endsWith("/flash.html") || pathname === "/flash";
    }

    function isRadioPage() {
      if (isFlashPage()) return true;
      const pathname = typeof location !== "undefined" ? String(location.pathname || "") : "";
      return /\/(?:presets|decoder)(?:\.html)?$/.test(pathname);
    }

    function isFirmwareRollout() {
      return loadedDist > 0 && detectedDist > loadedDist && detectedDistHasPatchChanges;
    }

    function isMaintenanceRollout() {
      return loadedDist > 0 && detectedDist > loadedDist && !detectedDistHasPatchChanges;
    }

    function defaultUpdateCopy() {
      if (isFirmwareRollout()) {
        return isFlashPage()
          ? `Firmware Distribution ${detectedDist} rolled out. Reload before preparing or flashing firmware to get the latest updates.`
          : `Firmware Distribution ${detectedDist} rolled out. Reload this page to get the latest firmware and site updates.`;
      }
      if (isMaintenanceRollout()) {
        return `Distribution ${detectedDist} (maintenance update) rolled out. Reload this page for the latest tools and catalog metadata.`;
      }
      return isFlashPage()
        ? "A newer version of the site rolled out. Reload before preparing or flashing firmware to get the latest fixes."
        : "A newer version of the site rolled out. Reload this page for the latest tools and guides.";
    }

    function updateChangelogHref() {
      return (isFirmwareRollout() || isMaintenanceRollout())
        ? siteRootUrl(`changelog/dist-${detectedDist}/`)
        : siteRootUrl("changelog.html");
    }

    function syncBannerOffset() {
      updateBannerEl = bannerEl;
      syncTopBannersOffset();
    }

    async function isRadioBusy() {
      if (typeof CustomEvent === "function" && typeof globalThis.dispatchEvent === "function") {
        const guard = new CustomEvent("ft891:site-reload-guard", { cancelable: true });
        if (!globalThis.dispatchEvent(guard)) return true;
      }
      if (isRadioPage() && typeof navigator !== "undefined" && typeof navigator.locks?.query === "function") {
        try {
          const lockState = await navigator.locks.query();
          if (Array.isArray(lockState?.held) && lockState.held.some((lock) => lock?.name === RADIO_LOCK_NAME)) {
            return true;
          }
        } catch {
          // Ignore restricted lock query environments.
        }
      }
      return false;
    }

    function removeUpdateBanner() {
      if (resizeObserver) {
        resizeObserver.disconnect?.();
        resizeObserver = null;
      }
      if (bannerEl) {
        bannerEl.remove?.();
        bannerEl = null;
        badgeEl = null;
        textEl = null;
        changelogLinkEl = null;
      }
      syncBannerOffset();
    }

    function showUpdateBanner() {
      if (!bannerEl) {
        const banner = document.createElement("div");
        banner.id = "site-update-banner";
        banner.className = "site-update-banner";
        banner.setAttribute("role", "region");
        banner.setAttribute("aria-label", "Site update available");

        const inner = document.createElement("div");
        inner.className = "site-update-banner-inner";

        const copy = document.createElement("div");
        copy.className = "site-update-banner-copy";

        const badge = document.createElement("span");
        badge.className = "site-update-badge";
        badge.textContent = isFirmwareRollout() ? "Firmware update" : "Update available";

        const text = document.createElement("span");
        text.className = "site-update-text";
        text.setAttribute("role", "status");
        text.textContent = defaultUpdateCopy();

        copy.append(badge, text);

        const actions = document.createElement("div");
        actions.className = "site-update-banner-actions";

        const whatsNew = document.createElement("a");
        whatsNew.className = "site-update-link";
        whatsNew.href = updateChangelogHref();
        whatsNew.textContent = "What’s new";

        const reloadBtn = document.createElement("button");
        reloadBtn.type = "button";
        reloadBtn.className = "site-update-reload";
        reloadBtn.textContent = "Reload page";
        reloadBtn.addEventListener("click", async () => {
          if (await isRadioBusy()) {
            if (textEl) {
              textEl.textContent = "A radio operation is currently in progress. Finish it first, then reload this page.";
              syncBannerOffset();
            }
            return;
          }
          if (typeof location !== "undefined" && typeof location.reload === "function") {
            location.reload();
          }
        });

        const dismissBtn = document.createElement("button");
        dismissBtn.type = "button";
        dismissBtn.className = "site-update-dismiss";
        dismissBtn.textContent = "Dismiss";
        dismissBtn.setAttribute("aria-label", "Dismiss update notice");
        dismissBtn.addEventListener("click", () => {
          dismissedBuild = detectedBuild;
          removeUpdateBanner();
        });

        actions.append(whatsNew, reloadBtn, dismissBtn);
        inner.append(copy, actions);
        banner.append(inner);

        const nav = document.querySelector?.("nav.site-nav");
        if (nav?.parentNode?.insertBefore) {
          nav.parentNode.insertBefore(banner, nav);
        } else if (document.body?.prepend) {
          document.body.prepend(banner);
        } else if (document.body?.append) {
          document.body.append(banner);
        } else {
          return;
        }

        bannerEl = banner;
        badgeEl = badge;
        textEl = text;
        changelogLinkEl = whatsNew;
        syncBannerOffset();
        if (typeof ResizeObserver === "function") {
          resizeObserver = new ResizeObserver(() => syncBannerOffset());
          resizeObserver.observe(banner);
        }
      } else {
        if (badgeEl) badgeEl.textContent = isFirmwareRollout() ? "Firmware update" : "Update available";
        if (textEl) textEl.textContent = defaultUpdateCopy();
        if (changelogLinkEl) changelogLinkEl.href = updateChangelogHref();
        syncBannerOffset();
      }

      void isRadioBusy().then((busy) => {
        if (!busy || !textEl) return;
        textEl.textContent = "A newer version of FT-891 Open Firmware rolled out. Finish the active radio operation first, then reload.";
        syncBannerOffset();
      });
    }

    function evaluateChangelogIndex(data) {
      const raw = data?.repoVersions?.["ft-891-firmware-study"]?.commit;
      const liveCommit = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (!BUILD_COMMIT_RE.test(liveCommit)) return false;
      if (liveCommit === loadedBuild) {
        detectedBuild = "";
        detectedDist = 0;
        detectedDistHasPatchChanges = false;
        if (bannerEl) removeUpdateBanner();
        return false;
      }
      detectedBuild = liveCommit;
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      let maxDist = 0;
      let anyNewerDistHasPatches = false;
      for (const entry of entries) {
        const rev = Number(entry?.distributionRevision);
        if (!Number.isSafeInteger(rev) || rev <= 0) continue;
        if (rev > maxDist) maxDist = rev;
        if (loadedDist > 0 && rev > loadedDist && entry?.source !== "ft-891-firmware-study") {
          anyNewerDistHasPatches = true;
        }
      }
      detectedDist = maxDist;
      detectedDistHasPatchChanges = anyNewerDistHasPatches;
      if (liveCommit !== dismissedBuild) showUpdateBanner();
      return true;
    }

    handleChangelogIndex = evaluateChangelogIndex;
    if (pendingChangelog) {
      const initial = pendingChangelog;
      pendingChangelog = null;
      evaluateChangelogIndex(initial);
    }

    const canFetch = typeof fetch === "function"
      && typeof location !== "undefined"
      && (location.protocol === "http:" || location.protocol === "https:");
    if (!canFetch) return;

    async function checkForSiteUpdate({ force = false } = {}) {
      if (inFlight) return;
      const now = Date.now();
      if (!force && now - lastCheckAt < UPDATE_MIN_CHECK_GAP_MS) return;
      inFlight = true;
      lastCheckAt = now;
      try {
        const response = await fetch(siteRootUrl("changelog_index.json"), { cache: "no-cache", redirect: "error" });
        if (!response || !response.ok) return;
        evaluateChangelogIndex(await response.json());
      } catch {
        // Offline or transient network error; retry on the next check.
      } finally {
        inFlight = false;
      }
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void checkForSiteUpdate();
    });
    globalThis.addEventListener?.("focus", () => {
      void checkForSiteUpdate();
    });
    globalThis.addEventListener?.("online", () => {
      void checkForSiteUpdate();
    });
    globalThis.addEventListener?.("pageshow", (event) => {
      if (event?.persisted) void checkForSiteUpdate({ force: true });
    });
    globalThis.addEventListener?.("resize", () => {
      if (bannerEl) syncBannerOffset();
    });
    if (typeof setInterval === "function") {
      setInterval(() => {
        if (document.visibilityState !== "hidden") void checkForSiteUpdate();
      }, UPDATE_POLL_INTERVAL_MS);
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const themes = {
      system: {
        label: "System", next: "light",
        path: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18Z",
        fillPath: "M12 3a9 9 0 0 1 0 18Z",
      },
      light: {
        label: "Light", next: "dark",
        path: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0Z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5L19 19 M5 19l1.5-1.5 M17.5 6.5L19 5",
      },
      dark: {
        label: "Dark", next: "system",
        path: "M21 13a9 9 0 1 1-10-10 8 8 0 0 0 10 10Z",
      },
    };
    const button = document.createElement("button");
    button.type = "button";
    button.className = "site-theme";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const icon = document.createElementNS(svg.namespaceURI, "path");
    const fillIcon = document.createElementNS(svg.namespaceURI, "path");
    fillIcon.setAttribute("fill", "currentColor");
    fillIcon.setAttribute("stroke", "none");
    svg.append(icon, fillIcon);
    button.append(svg);

    let preference = root.style.colorScheme || "system";
    function render() {
      const { label, next, path, fillPath } = themes[preference];
      button.title = `Theme: ${label}. Switch to ${themes[next].label}.`;
      button.setAttribute("aria-label", button.title);
      icon.setAttribute("d", path);
      fillIcon.setAttribute("d", fillPath || "");
    }
    render();
    button.addEventListener("keydown", (event) => {
      // Keep native Space activation out of the simulator’s push-to-talk shortcut.
      if (event.key === " ") event.stopPropagation();
    });
    button.addEventListener("click", () => {
      preference = themes[preference].next;
      apply(preference);
      render();
      try {
        if (preference === "system") localStorage.removeItem(key);
        else localStorage.setItem(key, preference);
      } catch {
        // This page still honors the selection.
      }
    });
    document.querySelector(".nav-inner").append(button);
    syncNavHeight();
    const navEl = document.querySelector?.("nav.site-nav");
    if (navEl && typeof ResizeObserver === "function") {
      const navObserver = new ResizeObserver(() => syncNavHeight());
      navObserver.observe(navEl);
    }
    globalThis.addEventListener?.("resize", () => syncNavHeight());
    setupLabBanner();
    setupSiteUpdateMonitor();
  });

  function extractBuildCode(raw) {
    const trimmed = String(raw || "").trim();
    const match = trimmed.match(
      /^([0-9A-Za-z]{3}-[0-9A-Za-z]{6}(?:\+[0-9a-fA-F]+)?|V\d{2}-\d{2})(?:\s+\([^)]*\))?$/,
    );
    return match ? match[1] : "";
  }

  function readFeedbackContext() {
    const displayEl = document.getElementById?.("build-code-display");
    const decodeLcdEl = document.getElementById?.("decode-lcd-code");
    const decodeInputEl = document.getElementById?.("decode-input");
    const candidates = [
      displayEl?.dataset?.buildCode,
      displayEl?.textContent,
      decodeLcdEl?.textContent,
      decodeInputEl && ("value" in decodeInputEl ? decodeInputEl.value : decodeInputEl.textContent),
    ];
    let code = "";
    for (const candidate of candidates) {
      code = extractBuildCode(candidate);
      if (code) break;
    }
    const loc = typeof location !== "undefined" ? location : { pathname: "", search: "" };
    const page = `${loc.pathname || ""}${loc.search || ""}`;
    const featuresSummary = String(displayEl?.dataset?.featuresSummary || "").trim();
    const boardsFlashed = String(displayEl?.dataset?.boardsFlashed || "").trim();
    const diagnosticsSummary = String(displayEl?.dataset?.diagnosticsSummary || "").trim();
    return { code, page, featuresSummary, boardsFlashed, diagnosticsSummary };
  }

  function buildFeedbackMailto(topic) {
    const addr = ["ft891", ["n1rwj", "com"].join(".")].join("@");
    const { code, page, featuresSummary, boardsFlashed, diagnosticsSummary } = readFeedbackContext();
    let subject = "[FT-891] Feedback or suggestion";
    const lines = [];
    if (topic === "mod-idea") {
      subject = "[FT-891] Mod idea / wishlist suggestion";
      lines.push(
        "What slows you down on stock FT-891 firmware?",
        "",
        "",
        "Desired behavior:",
        "",
        "",
        "Modes / bands / external gear (optional):",
        "",
      );
    } else if (topic === "build-report") {
      subject = code ? `[FT-891] Radio build report (${code})` : "[FT-891] Radio build report";
      lines.push(
        "FT-891 Open Firmware — Build Report",
        "-----------------------------------",
        `Menu 18-01 MAIN code: ${code || "(fill in)"}`,
        ...(featuresSummary ? [`Configuration: ${featuresSummary}`] : []),
        `Boards flashed: ${boardsFlashed || "(MAIN / PANEL / DSP)"}`,
        ...(diagnosticsSummary ? [`Last MCU diagnostics: ${diagnosticsSummary}`] : []),
        "",
        "What worked / any observations:",
        "- ",
        "",
        "(If reporting a flashing issue, you can attach MCU_DIAGNOSTICS.json from your archive ZIP.)",
        "",
      );
    } else {
      lines.push(
        "What are you writing about? (mod idea, site/simulator feedback, or radio test note)",
        "",
        "",
      );
    }
    if (code && topic !== "build-report") lines.push(`Build code: ${code}`);
    if (page) lines.push(`Page: https://ft891.n1rwj.com${page}`);
    lines.push("Note: Please do not attach Yaesu firmware files or FRAM backups.");
    return `mailto:${addr}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join("\n"))}`;
  }

  function closeNavMenus(except) {
    const openMenus = document.querySelectorAll?.("details.nav-menu[open]");
    if (!openMenus) return;
    for (const menu of openMenus) {
      if (menu !== except) menu.removeAttribute("open");
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event?.key === "Escape") {
      closeNavMenus();
      return;
    }
    if (event?.key === " " && event?.target?.closest?.("[data-feedback-email], .nav-menu summary, .site-update-banner button, .site-lab-banner button")) {
      event.stopPropagation?.();
      return;
    }
    if (event?.key === "Enter" && event?.target?.closest?.(".nav-menu summary, .nav-dropdown a, .site-update-banner button, .site-lab-banner button")) {
      event.stopPropagation?.();
    }
  });

  document.addEventListener("click", (event) => {
    const activeMenu = event?.target?.closest?.("details.nav-menu") || null;
    closeNavMenus(activeMenu);
    const copyTrigger = event?.target?.closest?.("[data-copy-permalink]");
    if (copyTrigger) {
      const rel = copyTrigger.getAttribute("data-copy-permalink") || "";
      const url = (() => {
        if (rel && scriptBaseUrl) {
          try {
            return new URL(rel.replace(/^\.\//, ""), scriptBaseUrl).href;
          } catch {
            // Fall through.
          }
        }
        if (typeof location !== "undefined" && location.origin) {
          if (rel) {
            try {
              return new URL(rel.replace(/^\.\//, "/"), location.origin).href;
            } catch {
              // Fall through.
            }
          }
          if (location.pathname) return `${location.origin}${location.pathname}`;
        }
        return rel;
      })();
      const statusEl = document.getElementById?.("changelog-copy-status");
      const origLabel = copyTrigger.dataset?.copyOrigLabel || copyTrigger.textContent || "Copy link";
      if (copyTrigger.dataset && !copyTrigger.dataset.copyOrigLabel) {
        copyTrigger.dataset.copyOrigLabel = origLabel;
      }
      const finish = (copied) => {
        copyTrigger.textContent = copied ? "Copied" : "Linked";
        if (statusEl) {
          statusEl.textContent = copied ? "Link copied to clipboard." : url;
        }
        if (typeof setTimeout === "function") {
          setTimeout(() => {
            copyTrigger.textContent = origLabel;
          }, 1800);
        }
      };
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(url).then(() => finish(true), () => finish(false));
      } else {
        finish(false);
      }
      return;
    }
    const trigger = event?.target?.closest?.("[data-feedback-email]");
    if (!trigger) return;
    event.preventDefault?.();
    const url = buildFeedbackMailto(trigger.getAttribute("data-feedback-topic") || "general");
    if (typeof location !== "undefined") location.href = url;
  });
})();
