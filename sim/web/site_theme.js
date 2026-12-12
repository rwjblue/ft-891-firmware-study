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
        path: "M4 4h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z M12 17v4 M8 21h8",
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
    svg.append(icon);
    button.append(svg);

    let preference = root.style.colorScheme || "system";
    function render() {
      const { label, next, path } = themes[preference];
      button.title = `Theme: ${label}. Switch to ${themes[next].label}.`;
      button.setAttribute("aria-label", button.title);
      icon.setAttribute("d", path);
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
