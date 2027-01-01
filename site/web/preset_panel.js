const SVG_NS = "http://www.w3.org/2000/svg";
const WIDTH = 380;
const HEIGHT = 148;
const SOFT_KEYS = ["A", "B", "C"];
const KEY_STEP = 43;
const F_CENTER = 88;

function drawFace(doc) {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${WIDTH} ${HEIGHT}`);
  svg.setAttribute("width", WIDTH);
  svg.setAttribute("height", HEIGHT);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.classList.add("preset-panel-illustration");
  function shape(tag, attrs, text = "") {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    if (text) node.textContent = text;
    svg.append(node);
  }
  function rect(x, y, width, height, rx, fill, stroke = "none") {
    shape("rect", { x, y, width, height, rx, fill, stroke });
  }
  function circle(cx, cy, r, fill, stroke, extra = {}) {
    shape("circle", { cx, cy, r, fill, stroke, ...extra });
  }
  function legend(x, y, text, size = 7, fill = "#9eafbf") {
    shape("text", { x, y, fill, "font-size": size, "text-anchor": "middle", "font-weight": 700 }, text);
  }

  // Adapt the clean-room control layout in mod_previews.js without loading the guide/catalog.
  shape("path", { d: "M17 24 39 6H342L365 24Z", fill: "#314151", stroke: "#5a6d7f" });
  for (const [index, label] of ["QMB", "M▶V", "V▶M", "V/M", "A/B", "BAND", "FAST"].entries()) {
    const x = 46 + 35 * index;
    rect(x, 9, 29, 12, 3, "#202c38", "#607283");
    legend(x + 14.5, 17.5, label, 6.3);
  }
  rect(310, 9, 29, 12, 3, "#202c38", "#607283");
  legend(324.5, 17.5, "PWR", 6.3);

  rect(3, 22, 374, 123, 12, "#131d28", "#617589");
  rect(7, 26, 366, 114, 9, "#232e3b", "#344354");
  shape("path", { d: "M18 27H362", stroke: "#516375", "stroke-linecap": "round" });
  legend(92, 38, "FT-891", 8, "#d5e0eb");
  rect(66, 53, 4, 25, 2, "#111c27", "#64778b");

  rect(74, 42, 199, 63, 6, "#101821", "#4c6377");
  rect(78, 46, 191, 55, 3, "#112b3a", "#2b5e75");
  shape("path", { d: "M84 77H263", stroke: "#345a6e" });

  for (const [cx, cy, radius, name] of [[37, 61, 14, "AF/SQL"], [325, 83, 35, "MAIN DIAL"]]) {
    circle(cx, cy + 2, radius + 2, "#111922", "#15202b");
    circle(cx, cy, radius, "#0e1821", "#687c8d");
    circle(cx, cy, radius - 2, "none", "#758694", { "stroke-dasharray": "1 1.3" });
    circle(cx, cy, radius - 5, "#263341", "#566879");
    legend(cx, cy + radius + 11, name);
  }
  circle(336, 91, 7, "#151f2b", "#44596d");
  circle(335, 90, 4, "#101923", "none");

  return svg;
}

export function setupPanel(container, onSelect, onPreview) {
  const doc = container.ownerDocument;
  function element(tag, className, text = "") {
    const node = doc.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }
  function place(node, x, y, width, height) {
    // Match the SVG coordinates at every width without scaling the native buttons.
    node.style.left = `${x / WIDTH * 100}%`;
    node.style.top = `${y / HEIGHT * 100}%`;
    node.style.width = `${width / WIDTH * 100}%`;
    node.style.height = `${height / HEIGHT * 100}%`;
    panel.append(node);
    return node;
  }

  const panel = element("div", "preset-panel");
  panel.setAttribute("role", "group");
  panel.setAttribute("aria-label", "FT-891 front panel");
  panel.append(drawFace(doc));

  const lcd = place(element("div", "preset-panel-lcd"), 83, 48, 181, 27);
  const readout = element("span", "preset-panel-caption");
  const modifier = element("span", "preset-panel-shift", "F HELD");
  modifier.hidden = true;
  const pages = element("span", "preset-panel-pages");
  pages.append(element("span", "", "Page 1"), element("span", "", "Page 2"));
  lcd.append(pages, readout, modifier);

  const cells = SOFT_KEYS.map((_, index) => {
    const cell = element("span", "preset-panel-cell");
    cell.setAttribute("aria-hidden", "true"); // The corresponding button announces the label.
    return place(cell, F_CENTER + KEY_STEP * (index + 0.5), 81, KEY_STEP, 17);
  });
  const dialReadout = place(element("span", "preset-panel-dial"), 83, 81, 181, 17);
  dialReadout.setAttribute("aria-hidden", "true");
  dialReadout.hidden = true;

  const buttons = new Map();
  function control(name, x, y, width, height) {
    const isMulti = name === "MULTI";
    const button = element("button", `preset-panel-control${isMulti ? " preset-panel-multi" : ""}`);
    button.type = "button";
    button.value = name;
    button.setAttribute("aria-label", name === "F" ? "F — Preview Shift Favorites (Hold F + A/B/C)" : name);
    button.setAttribute("aria-disabled", "true");
    button.tabIndex = -1;
    button.append(element("span", "preset-panel-face", isMulti ? "" : name));
    if (isMulti) button.append(element("span", "preset-panel-multi-label", name));
    const preview = () => {
      if (name === "CLAR") return;
      if (button.getAttribute("aria-disabled") === "false") onPreview(name);
    };
    button.addEventListener("pointerenter", preview);
    button.addEventListener("focus", preview);
    button.addEventListener("pointerleave", () => onPreview());
    button.addEventListener("blur", () => onPreview());
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-disabled") === "false") onSelect(name);
    });
    buttons.set(name, place(button, x, y, width, height));
  }
  control("MULTI", 8, 88, 58, 53);
  ["F", ...SOFT_KEYS, "CLAR"].forEach((name, index) => control(name, F_CENTER + KEY_STEP * (index - 0.5), 105, KEY_STEP, 36));
  container.append(panel);

  return function updatePanel({ key, shift, labels, caption, modeBadge, dialLabel, available, page, nextPage }) {
    pages.hidden = !nextPage;
    for (const item of pages.children) item.setAttribute("aria-current", String(item.textContent === page));
    const showModeBadge = Boolean(nextPage && modeBadge && !shift);
    readout.hidden = Boolean(nextPage) && !showModeBadge;
    readout.classList.toggle("preset-panel-mode", showModeBadge);
    readout.textContent = showModeBadge ? modeBadge : caption;
    modifier.hidden = !shift;
    modifier.textContent = key === "MULTI" ? "F+MULTI" : "F HELD";
    const showDial = key === "MULTI";
    dialReadout.hidden = !showDial;
    dialReadout.textContent = showDial ? `MULTI: ${dialLabel || "—"}` : "";
    for (const [name, button] of buttons) {
      const enabled = name === "CLAR" ? Boolean(nextPage) : available.includes(name);
      // Keep focus on an activated control if its availability changes, but skip it on the next tab pass.
      button.setAttribute("aria-disabled", String(!enabled));
      button.tabIndex = enabled ? 0 : -1;
      if (name === "F") {
        button.toggleAttribute("data-held", shift);
        button.setAttribute("aria-pressed", String(shift));
        const fLabel = shift
          ? "F — Return to plain A/B/C soft keys"
          : "F — Preview Shift Favorites (Hold F + A/B/C)";
        button.setAttribute("aria-label", fLabel);
        button.title = enabled ? fLabel : "";
      } else if (name === "CLAR") {
        const clarLabel = nextPage ? `CLAR — Switch preview to ${nextPage}` : "CLAR";
        button.setAttribute("aria-label", clarLabel);
        button.title = nextPage ? `Switch preview to ${nextPage} (on radio: F + CLAR)` : "";
      } else if (name === "MULTI") button.setAttribute("aria-label", dialLabel && dialLabel !== "—" ? `MULTI — ${dialLabel}` : "MULTI");
      else button.setAttribute("aria-pressed", String(name === key));
    }
    SOFT_KEYS.forEach((name, index) => {
      const label = labels[index] ?? "";
      cells[index].hidden = showDial;
      cells[index].textContent = label;
      cells[index].toggleAttribute("data-selected", name === key);
      buttons.get(name).setAttribute("aria-label", label && label !== "—" ? `${name} — ${label}` : name);
    });
  };
}
