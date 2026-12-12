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
    const picker = document.createElement("select");
    picker.className = "site-theme";
    picker.setAttribute("aria-label", "Site theme");
    picker.title = "Site theme";
    for (const label of ["System", "Light", "Dark"]) {
      picker.add(new Option(label, label.toLowerCase()));
    }
    picker.value = root.style.colorScheme || "system";
    picker.addEventListener("change", () => {
      apply(picker.value);
      try {
        if (picker.value === "system") localStorage.removeItem(key);
        else localStorage.setItem(key, picker.value);
      } catch {
        // This page still honors the selection.
      }
    });
    document.querySelector(".nav-inner").append(picker);
  });
})();
