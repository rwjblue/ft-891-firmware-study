// Run before the stylesheet so a saved choice applies on first paint.
(() => {
  const key = "ft891-site-theme";
  const root = document.documentElement;
  function apply(value) {
    root.style.colorScheme = value === "light" || value === "dark" ? value : "";
  }
  try {
    apply(localStorage.getItem(key));
  } catch {
    // With storage blocked, CSS follows the system until a choice is made.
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
    if (event?.key === " " && event?.target?.closest?.("[data-feedback-email], .nav-menu summary")) {
      event.stopPropagation?.();
      return;
    }
    if (event?.key === "Enter" && event?.target?.closest?.(".nav-menu summary, .nav-dropdown a")) {
      event.stopPropagation?.();
    }
  });

  document.addEventListener("click", (event) => {
    const activeMenu = event?.target?.closest?.("details.nav-menu") || null;
    closeNavMenus(activeMenu);
    const trigger = event?.target?.closest?.("[data-feedback-email]");
    if (!trigger) return;
    event.preventDefault?.();
    const url = buildFeedbackMailto(trigger.getAttribute("data-feedback-topic") || "general");
    if (typeof location !== "undefined") location.href = url;
  });
})();
