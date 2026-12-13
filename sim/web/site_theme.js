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
})();
