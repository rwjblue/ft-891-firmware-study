/**
 * Clean-room FT-891 160x48 LCD Stock-vs-Patched SVG previews, interactive
 * FT-891 Front-Panel control diagrams, and unified per-mod operating guides
 * + operator manual builder for all catalog mods.
 *
 * Uses pure vector SVG and monospace typography — zero Yaesu ROM bitmap glyphs
 * or proprietary graphics, and zero innerHTML.
 * Clean-room MIT implementation.
 */

import { GRID_PROVIDERS, PATCH_BY_ID, canonicalOrderPatchIds, catalogChoices } from "./catalog.js";
import {
  MENU_BUS_ITEMS,
  activeMenuBusItems,
  formatMenuBusCatSyntax,
  formatMenuBusDefault,
  formatMenuBusValue,
} from "./menu_bus_data.js";
import { patchEvidence } from "./patch_evidence.js";

const SVG_NS = "http://www.w3.org/2000/svg";


// Generated from data/mods/<id>.toml by mise run build-mod-guides.
import { MOD_GUIDES, MOD_PREVIEW_SPECS } from "./mod_guides_data.js";
export { MOD_GUIDES, MOD_PREVIEW_SPECS };

const ACCENT_COLORS = Object.freeze({
  cyan: { fg: "#38bdf8", bg: "rgba(56, 189, 248, 0.2)", textOnFill: "#04131e" },
  amber: { fg: "#fbbf24", bg: "rgba(245, 158, 11, 0.22)", textOnFill: "#1a1003" },
  emerald: { fg: "#34d399", bg: "rgba(52, 211, 153, 0.22)", textOnFill: "#041a12" },
});

function svgEl(doc, tag, attrs = {}, text = "") {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (text) el.textContent = text;
  return el;
}

// ── Clean-Room FT-891 Front-Panel Vector Illustrator ─────────────────────────
// Physical layout verified against the FT-891 faceplate:
//   Top edge (L→R): QMB, M►V, V►M, V/M, A/B, BAND, FAST  |  PWR
//   Front face: AF/SQL + MULTI (left), LED + LCD + [F A B C CLAR] (center), MAIN DIAL (right)
export const FP_CONTROLS = Object.freeze({
  // Top edge strip (y = 22..38)
  qmb:      { kind: "top", x: 56,  y: 22, w: 30, h: 16, label: "QMB" },
  mv:       { kind: "top", x: 90,  y: 22, w: 28, h: 16, label: "M▶V" },
  vm_write: { kind: "top", x: 122, y: 22, w: 28, h: 16, label: "V▶M" },
  vm:       { kind: "top", x: 154, y: 22, w: 28, h: 16, label: "V/M" },
  ab:       { kind: "top", x: 186, y: 22, w: 28, h: 16, label: "A/B" },
  band:     { kind: "top", x: 218, y: 22, w: 34, h: 16, label: "BAND" },
  fast:     { kind: "top", x: 256, y: 22, w: 32, h: 16, label: "FAST" },
  pwr:      { kind: "top", x: 314, y: 20, w: 38, h: 18, label: "PWR" },
  // Bottom LCD row (y = 128..146)
  f:        { kind: "key", x: 88,  y: 128, w: 28, h: 18, label: "F" },
  a:        { kind: "key", x: 122, y: 128, w: 32, h: 18, label: "A" },
  b:        { kind: "key", x: 160, y: 128, w: 32, h: 18, label: "B" },
  c:        { kind: "key", x: 198, y: 128, w: 32, h: 18, label: "C" },
  clar:     { kind: "key", x: 236, y: 128, w: 36, h: 18, label: "CLAR" },
  // Knobs
  af:       { kind: "knob", cx: 38,  cy: 78,  r: 13, label: "AF/SQL" },
  multi:    { kind: "knob", cx: 38,  cy: 129, r: 15, label: "MULTI" },
  vfo:      { kind: "knob", cx: 324, cy: 108, r: 34, label: "MAIN" },
});

function controlCenter(ctrl) {
  if (ctrl.kind === "knob") return { x: ctrl.cx, y: ctrl.cy };
  return { x: ctrl.x + ctrl.w / 2, y: ctrl.y + ctrl.h / 2 };
}

/**
 * Draw a clean minimalist fingertip/pointer cue next to a highlighted control
 * so operators immediately see which buttons to press without visual clutter.
 */
function appendFingerCue(doc, svg, cx, cy, direction, color) {
  const g = svgEl(doc, "g", {
    class: "fp-finger",
    transform: `translate(${cx}, ${cy})`,
  });
  // Clean geometric tap-point + subtle pointer chevron
  const dy = direction === "down" ? -1 : 1;
  g.appendChild(svgEl(doc, "circle", {
    cx: 0,
    cy: 0,
    r: 3.2,
    fill: color,
  }));
  g.appendChild(svgEl(doc, "path", {
    d: `M -5.5 ${dy * 7.5} L 0 ${dy * 2.5} L 5.5 ${dy * 7.5}`,
    fill: "none",
    stroke: color,
    "stroke-width": 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }));
  svg.appendChild(g);
}

/**
 * Render a clean-room FT-891 Front Panel control diagram SVG.
 * Highlights specified controls (hold / tap / turn / push) and optional LCD zone.
 */
export function renderFrontPanelSvg(
  doc,
  spec = {},
  { ariaLabel = "FT-891 front panel control diagram", onSelectControl = null } = {}
) {
  const controls = Array.isArray(spec.controls) ? spec.controls : [];
  const byId = new Map(controls.map((c) => [c.id, c]));
  const svg = svgEl(doc, "svg", {
    class: "fp-svg",
    viewBox: "0 0 380 180",
    role: "img",
    "aria-label": ariaLabel,
  });

  // Top-edge bar (slight perspective strip above front face)
  svg.appendChild(svgEl(doc, "rect", {
    x: 46, y: 16, width: 314, height: 28, rx: 7,
    fill: "var(--panel-2)", stroke: "var(--border-hi)", "stroke-width": 1.2,
  }));
  svg.appendChild(svgEl(doc, "text", {
    x: 10, y: 34, fill: "var(--muted)",
    "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
  }, "TOP"));

  // Main front bezel
  svg.appendChild(svgEl(doc, "rect", {
    x: 8, y: 50, width: 364, height: 112, rx: 12,
    fill: "var(--panel-2)", stroke: "var(--border-hi)", "stroke-width": 1.5,
  }));

  // TX/BUSY vertical LED indicator left of LCD
  const ledActive = Boolean(spec.ledAccent);
  svg.appendChild(svgEl(doc, "rect", {
    x: 74, y: 70, width: 5.5, height: 38, rx: 2.75,
    fill: ledActive ? "#f59e0b" : "var(--bg)",
    stroke: ledActive ? "#fbbf24" : "var(--border-hi)",
    "stroke-width": ledActive ? 1.4 : 1,
  }));

  // LCD bezel & glass
  const isBlankLcd = spec.lcdZone === "blank";
  const isScreenLcd = spec.lcdZone === "screen";
  const hasLcdHighlight = Boolean(spec.lcdZone) && !isBlankLcd;
  svg.appendChild(svgEl(doc, "rect", {
    x: 86, y: 60, width: 186, height: 58, rx: 5,
    fill: isBlankLcd ? "#050b12" : "#071826",
    stroke: hasLcdHighlight ? "#38bdf8" : isBlankLcd ? "#1e293b" : "#223b54",
    "stroke-width": hasLcdHighlight ? 1.8 : 1.2,
  }));
  // Subtle frequency inside LCD (omitted for blank or message-only screen modes)
  if (!isBlankLcd && !isScreenLcd) {
    svg.appendChild(svgEl(doc, "text", {
      x: 179, y: 90, "text-anchor": "middle",
      fill: spec.lcdZone === "filter" ? "#38bdf8" : "rgba(186, 230, 253, 0.72)",
      "font-family": "JetBrains Mono, monospace", "font-size": 13.5, "font-weight": 700,
      "letter-spacing": "0.6",
    }, spec.lcdZone === "filter" && spec.lcdLabel === "7.032.50" ? "7.032.50" : "14.230.00"));
  }

  // Highlighted LCD zone callouts
  if (isScreenLcd) {
    if (spec.lcdLabel) {
      svg.appendChild(svgEl(doc, "text", {
        x: 179, y: 93, "text-anchor": "middle",
        fill: "#7dd3fc",
        "font-family": "JetBrains Mono, monospace", "font-size": 11.5, "font-weight": 700,
        "letter-spacing": "0.5",
      }, spec.lcdLabel));
    }
  } else if (spec.lcdZone === "top-right") {
    svg.appendChild(svgEl(doc, "rect", {
      x: 218, y: 64, width: 48, height: 14, rx: 3, fill: "#38bdf8",
    }));
    svg.appendChild(svgEl(doc, "text", {
      x: 242, y: 74, "text-anchor": "middle", fill: "#04131e",
      "font-family": "JetBrains Mono, monospace", "font-size": 8.2, "font-weight": 700,
    }, spec.lcdLabel || "13.8V"));
  } else if (spec.lcdZone === "meters") {
    svg.appendChild(svgEl(doc, "rect", {
      x: 94, y: 96, width: 170, height: 6, rx: 1.5, fill: "#38bdf8",
    }));
    svg.appendChild(svgEl(doc, "rect", {
      x: 94, y: 105, width: 112, height: 6, rx: 1.5, fill: "#fbbf24",
    }));
    if (spec.lcdLabel) {
      svg.appendChild(svgEl(doc, "text", {
        x: 266, y: 73, "text-anchor": "end", fill: "#fbbf24",
        "font-family": "JetBrains Mono, monospace", "font-size": 7.6, "font-weight": 700,
      }, spec.lcdLabel));
    }
  } else if (spec.lcdZone === "softkeys") {
    for (let i = 0; i < 3; i++) {
      svg.appendChild(svgEl(doc, "rect", {
        x: 94 + i * 58, y: 103, width: 50, height: 11, rx: 2,
        fill: "rgba(56, 189, 248, 0.25)", stroke: "#38bdf8", "stroke-width": 1,
      }));
    }
    if (spec.lcdLabel) {
      svg.appendChild(svgEl(doc, "text", {
        x: 179, y: 73, "text-anchor": "middle", fill: "#38bdf8",
        "font-family": "JetBrains Mono, monospace", "font-size": 7.8, "font-weight": 700,
      }, spec.lcdLabel));
    }
  } else if (spec.lcdZone === "banner" || spec.lcdZone === "filter" || spec.lcdZone === "usb") {
    svg.appendChild(svgEl(doc, "rect", {
      x: 94, y: 97, width: 170, height: 16, rx: 3,
      fill: "rgba(56, 189, 248, 0.22)", stroke: "#38bdf8", "stroke-width": 1,
    }));
    svg.appendChild(svgEl(doc, "text", {
      x: 179, y: 108, "text-anchor": "middle", fill: "#7dd3fc",
      "font-family": "JetBrains Mono, monospace", "font-size": 8, "font-weight": 700,
    }, spec.lcdLabel || ""));
  }

  // Draw all buttons and knobs
  for (const [id, ctrl] of Object.entries(FP_CONTROLS)) {
    const hi = byId.get(id);
    const isHold = hi?.action === "hold" || hi?.action === "push-hold";
    const color = isHold ? "#f59e0b" : "#38bdf8";
    const target = typeof onSelectControl === "function"
      ? svgEl(doc, "g", {
          class: "fp-ctrl-link",
          "data-fp-control": id,
          role: "button",
          tabindex: "0",
          "aria-label": `Jump to ${ctrl.label} reference`,
        })
      : svg;
    if (typeof onSelectControl === "function") {
      target.addEventListener("click", () => onSelectControl(id));
      target.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onSelectControl(id);
        }
      });
      svg.appendChild(target);
    }

    if (ctrl.kind === "knob") {
      target.appendChild(svgEl(doc, "circle", {
        cx: ctrl.cx, cy: ctrl.cy, r: ctrl.r,
        fill: hi ? (isHold ? "rgba(245, 158, 11, 0.2)" : "rgba(56, 189, 248, 0.2)") : "var(--bg)",
        stroke: hi ? color : "var(--muted)",
        "stroke-width": hi ? 2.2 : 1.3,
      }));
      target.appendChild(svgEl(doc, "circle", {
        cx: ctrl.cx, cy: ctrl.cy, r: Math.round(ctrl.r * 0.68),
        fill: "none",
        stroke: hi ? color : "var(--border-hi)",
        "stroke-width": hi ? 1.3 : 1,
      }));
      if (id === "vfo") {
        // Classic FT-891 finger dimple
        target.appendChild(svgEl(doc, "circle", {
          cx: ctrl.cx + 12, cy: ctrl.cy + 10, r: 5.5,
          fill: "var(--panel-2)", stroke: hi ? color : "var(--muted)", "stroke-width": 1.1,
        }));
      }
      // Rotation arrows when action includes turn
      if (hi && (hi.action === "turn" || hi.action === "push-turn")) {
        const rr = ctrl.r + 5;
        target.appendChild(svgEl(doc, "path", {
          d: `M ${ctrl.cx - rr * 0.72} ${ctrl.cy - rr * 0.72} A ${rr} ${rr} 0 0 1 ${ctrl.cx + rr * 0.72} ${ctrl.cy - rr * 0.72}`,
          fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linecap": "round",
        }));
        target.appendChild(svgEl(doc, "path", {
          d: `M ${ctrl.cx + rr * 0.48} ${ctrl.cy - rr * 0.86} L ${ctrl.cx + rr * 0.76} ${ctrl.cy - rr * 0.70} L ${ctrl.cx + rr * 0.56} ${ctrl.cy - rr * 0.45}`,
          fill: "none", stroke: color, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round",
        }));
      }
      target.appendChild(svgEl(doc, "text", {
        x: ctrl.cx,
        y: id === "af" ? ctrl.cy + ctrl.r + 9 : ctrl.cy + ctrl.r + 11,
        "text-anchor": "middle",
        fill: hi ? color : "var(--muted)",
        "font-family": "JetBrains Mono, monospace",
        "font-size": 7.5,
        "font-weight": hi ? 700 : 600,
      }, ctrl.label));
      continue;
    }

    // Rectangular button (top-edge or under-LCD soft key)
    target.appendChild(svgEl(doc, "rect", {
      x: ctrl.x, y: ctrl.y, width: ctrl.w, height: ctrl.h, rx: 3.5,
      fill: hi ? color : "var(--bg)",
      stroke: hi ? color : "var(--muted)",
      "stroke-width": hi ? 1.8 : 1.1,
    }));
    target.appendChild(svgEl(doc, "text", {
      x: ctrl.x + ctrl.w / 2,
      y: ctrl.y + ctrl.h / 2 + 3,
      "text-anchor": "middle",
      fill: hi ? "#04131e" : "var(--text)",
      "font-family": "JetBrains Mono, monospace",
      "font-size": ctrl.label.length > 3 ? 6.8 : 7.6,
      "font-weight": 700,
    }, ctrl.label));

    if (hi) {
      if (hi.alsoTap) target.appendChild(svgEl(doc, "rect", {
        x: ctrl.x, y: ctrl.y + ctrl.h - 3, width: ctrl.w, height: 3, fill: "#38bdf8",
      }));
      const cx = ctrl.x + ctrl.w / 2;
      if (ctrl.kind === "top") {
        appendFingerCue(doc, target, cx, ctrl.y - 3, "down", color);
      } else {
        appendFingerCue(doc, target, cx, ctrl.y + ctrl.h + 4, "up", color);
      }
    }
  }

  // Chord connector arc between held modifier and target key
  if (Array.isArray(spec.chord) && spec.chord.length === 2) {
    const a = FP_CONTROLS[spec.chord[0]];
    const b = FP_CONTROLS[spec.chord[1]];
    if (a && b) {
      const pa = controlCenter(a);
      const pb = controlCenter(b);
      const mx = (pa.x + pb.x) / 2;
      const my = Math.min(pa.y, pb.y) - 10;
      svg.appendChild(svgEl(doc, "path", {
        d: `M ${pa.x} ${pa.y} Q ${mx} ${my} ${pb.x} ${pb.y}`,
        fill: "none",
        stroke: "#fbbf24",
        "stroke-width": 1.4,
        "stroke-dasharray": "3 3",
        opacity: 0.78,
      }));
    }
  }

  // Compact bottom legend strip inside SVG
  const hasHold = controls.some((c) => c.action === "hold" || c.action === "push-hold");
  const hasTap = controls.some(c => c.action !== "hold" && c.action !== "push-hold");
  const hasPushTurn = controls.some(c => c.action === "push-turn");
  const mixedF = byId.get("f")?.alsoTap;
  if (hasHold || hasTap) {
    let lx = 12;
    if (hasHold) {
      svg.appendChild(svgEl(doc, "circle", { cx: lx + 4, cy: 172, r: 3.5, fill: "#f59e0b" }));
      svg.appendChild(svgEl(doc, "text", {
        x: lx + 11, y: 175, fill: "var(--muted)",
        "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
      }, mixedF ? "Hold F: Menu" : "Hold"));
      lx += mixedF ? 82 : 48;
    }
    if (hasTap) {
      svg.appendChild(svgEl(doc, "circle", { cx: lx + 4, cy: 172, r: 3.5, fill: "#38bdf8" }));
      svg.appendChild(svgEl(doc, "text", {
        x: lx + 11, y: 175, fill: "var(--muted)",
        "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
      }, hasPushTurn ? (mixedF ? "Tap F: MODS · Push / Turn MULTI" : "Tap / Push / Turn")
        : controls.some(c => c.action === "turn") ? "Tap / Turn" : "Tap"));
    }
  } else if (hasLcdHighlight) {
    svg.appendChild(svgEl(doc, "circle", { cx: 16, cy: 172, r: 3.5, fill: "#38bdf8" }));
    svg.appendChild(svgEl(doc, "text", {
      x: 23, y: 175, fill: "var(--muted)",
      "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
    }, "Automatic display / behavior"));
  }

  return svg;
}

/**
 * Build a combined Master Front-Panel highlight spec across all selected mods
 * for the top of the Custom Operator Manual.
 */
export function buildMasterPanelSpec(modIds) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  const controlMap = new Map();
  let lcdZone = "";
  let lcdLabel = "";
  for (const id of ordered) {
    const g = MOD_GUIDES[id];
    if (!g?.panel) continue;
    for (const c of g.panel.controls || []) {
      const existing = controlMap.get(c.id);
      if (c.id === "f" && existing && existing.action !== c.action) {
        controlMap.set(c.id, { ...(existing.action === "hold" ? existing : c), alsoTap: true });
      } else if (!existing || (c.action === "hold" && existing.action !== "hold") || (c.action === "push-turn" && existing.action === "turn")) {
        controlMap.set(c.id, c);
      }
    }
    if (!lcdZone && g.panel.lcdZone) {
      lcdZone = g.panel.lcdZone;
      lcdLabel = g.panel.lcdLabel || "";
    }
  }
  return {
    controls: Array.from(controlMap.values()),
    lcdZone: controlMap.size ? "" : lcdZone,
    lcdLabel: controlMap.size ? "" : lcdLabel,
  };
}

/**
 * Render the shared per-mod Operating Guide DOM block (front-panel control
 * diagram + How to use + How to set up / customize + Tips).
 * Used identically inside BOTH the Mod Detail modal AND the Custom Operator Manual.
 */
export function renderModOperatingGuideDom(
  modId,
  doc = document,
  { showPanel = true, compact = false } = {}
) {
  const guide = MOD_GUIDES[modId];
  const mod = PATCH_BY_ID[modId];
  const wrap = doc.createElement("div");
  wrap.className = compact ? "mod-guide mod-guide-compact" : "mod-guide";
  if (!guide) return wrap;

  const badgeRow = doc.createElement("div");
  badgeRow.className = "mod-guide-mode-row";
  const badge = doc.createElement("span");
  badge.className =
    guide.mode === "always-on"
      ? "mod-guide-pill is-auto"
      : guide.mode === "setup-and-use"
        ? "mod-guide-pill is-custom"
        : "mod-guide-pill";
  badge.textContent = guide.modeBadge;
  badgeRow.appendChild(badge);
  wrap.appendChild(badgeRow);

  const layout = doc.createElement("div");
  layout.className = showPanel ? "mod-guide-split" : "mod-guide-stack";

  if (showPanel && guide.panel) {
    const fig = doc.createElement("figure");
    fig.className = "fp-card";
    fig.appendChild(
      renderFrontPanelSvg(doc, guide.panel, {
        ariaLabel: `${mod?.name || modId} front-panel controls`,
      })
    );
    if (guide.panel.caption) {
      const cap = doc.createElement("figcaption");
      cap.className = "small muted fp-caption";
      cap.textContent = guide.panel.caption;
      fig.appendChild(cap);
    }
    layout.appendChild(fig);
  }

  const copyCol = doc.createElement("div");
  copyCol.className = "mod-guide-sections";

  const appendBlock = (heading, rows, ordered = false) => {
    if (!Array.isArray(rows) || rows.length === 0) return;
    const sec = doc.createElement("div");
    sec.className = "mod-guide-block";
    const h = doc.createElement("h4");
    h.className = "mod-guide-heading";
    h.textContent = heading;
    sec.appendChild(h);
    const list = doc.createElement(ordered ? "ol" : "ul");
    list.className = "mod-guide-list";
    for (const row of rows) {
      const li = doc.createElement("li");
      if (row.keys) {
        const kbd = doc.createElement("code");
        kbd.className = "mod-guide-keys";
        kbd.textContent = row.keys;
        li.append(kbd, document.createTextNode(" "));
      }
      const span = doc.createElement("span");
      span.textContent = row.text;
      li.appendChild(span);
      list.appendChild(li);
    }
    sec.appendChild(list);
    copyCol.appendChild(sec);
  };

  appendBlock("How to use", guide.use, false);
  appendBlock("How to set up & customize", guide.setup, true);

  if (Array.isArray(guide.tips) && guide.tips.length > 0) {
    const tipBox = doc.createElement("div");
    tipBox.className = "mod-guide-tips small muted";
    for (const tip of guide.tips) {
      const p = doc.createElement("p");
      p.textContent = tip;
      tipBox.appendChild(p);
    }
    copyCol.appendChild(tipBox);
  }

  layout.appendChild(copyCol);
  wrap.appendChild(layout);
  return wrap;
}

export function renderSingleLcdSvg(doc, scene, titleLabel, isPatched) {
  if (scene.swrSweep) {
    const plot = doc.createElement("img");
    plot.className = "mod-preview-svg";
    let src = "./swr-sweep.svg";
    try {
      const rootUrl = new URL("./", import.meta.url);
      const locHref = globalThis.location?.href;
      if (locHref && /^https?:$/i.test(rootUrl.protocol)) {
        const locUrl = new URL(locHref);
        if (locUrl.origin === rootUrl.origin && locUrl.pathname.startsWith(rootUrl.pathname)) {
          const rel = locUrl.pathname.slice(rootUrl.pathname.length);
          const slashes = (rel.match(/\//g) || []).length;
          if (slashes > 0) src = `${"../".repeat(slashes)}swr-sweep.svg`;
        }
      }
    } catch {
      // Keep root-relative default outside HTTP browser contexts.
    }
    plot.src = src;
    plot.alt = `${titleLabel} — example 200 kHz trace with a fixed minimum and independent cursor`;
    plot.width = 320;
    plot.height = 112;
    return plot;
  }

  const svg = svgEl(doc, "svg", {
    class: "mod-preview-svg",
    viewBox: "0 0 320 112",
    role: "img",
    "aria-label": `${titleLabel} FT-891 LCD preview`,
  });

  svg.appendChild(
    svgEl(doc, "rect", {
      x: 2,
      y: 2,
      width: 316,
      height: 108,
      rx: 10,
      fill: "#07131e",
      stroke: isPatched ? "#38bdf8" : "#223750",
      "stroke-width": isPatched ? 1.8 : 1.5,
    })
  );
  svg.appendChild(
    svgEl(doc, "rect", {
      x: 10,
      y: 10,
      width: 300,
      height: 92,
      rx: 5,
      fill: "#091e30",
      stroke: "#183b58",
      "stroke-width": 1,
    })
  );

  if (scene.grid) {
    const label = scene.topLeft + ": " + scene.grid.map(cell =>
      cell === scene.selectedCell ? cell + " (selected)" : cell).join(", ");
    svg.setAttribute("aria-label", titleLabel + " — " + label);
    const font = { "font-family": "JetBrains Mono, monospace", "font-weight": 700 };
    svg.appendChild(svgEl(doc, "text", { ...font, x: 20, y: 30, fill: "#bae6fd", "font-size": 13 }, scene.topLeft));
    const step = 288 / scene.grid.length;
    scene.grid.forEach((cell, i) => {
      const x = 16 + step * i;
      const selected = cell === scene.selectedCell;
      const ink = selected ? "#67e8f9" : "#5785a3";
      svg.appendChild(svgEl(doc, "rect", { x: x + 3, y: 42, width: step - 6, height: 28,
        rx: 3, stroke: ink, fill: selected ? ink : "#091e30" }));
      svg.appendChild(svgEl(doc, "text", { ...font, x: x + step / 2, y: 61, "text-anchor": "middle",
        "font-size": 14, fill: selected ? "#04131e" : "#bae6fd" }, cell));
    });
    scene.softKeys?.forEach((key, i) => {
      const x = 76 + i * 57;
      svg.appendChild(svgEl(doc, "rect", { x, y: 81, width: 50, height: 16, rx: 2, fill: "#10324e", stroke: "#24557a" }));
      svg.appendChild(svgEl(doc, "text", { ...font, x: x + 25, y: 93, "text-anchor": "middle", "font-size": 10, fill: "#93c5fd" }, key));
    });
    return svg;
  }

  if (Array.isArray(scene.menuRows)) {
    scene.menuRows.forEach((row, idx) => {
      const y = 18 + idx * 30;
      const accent = row.accent ? ACCENT_COLORS[row.accent] : null;
      if (row.selected) {
        svg.appendChild(
          svgEl(doc, "rect", {
            x: 16,
            y,
            width: 288,
            height: 22,
            rx: 3,
            fill: accent ? accent.fg : "#38bdf8",
          })
        );
      }
      const txtFill = row.selected ? "#04131e" : "#7dd3fc";
      svg.appendChild(
        svgEl(
          doc,
          "text",
          {
            x: 22,
            y: y + 15,
            fill: txtFill,
            "font-family": "JetBrains Mono, monospace",
            "font-size": 10.5,
            "font-weight": 700,
          },
          `${row.num} ${row.label}`
        )
      );
      svg.appendChild(
        svgEl(
          doc,
          "text",
          {
            x: 298,
            y: y + 15,
            "text-anchor": "end",
            fill: txtFill,
            "font-family": "JetBrains Mono, monospace",
            "font-size": 10.5,
            "font-weight": 700,
          },
          row.val
        )
      );
    });
    return svg;
  }

  if (scene.topLeft) {
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 18,
          y: 25,
          fill: "#93c5fd",
          "font-family": "JetBrains Mono, monospace",
          "font-size": 9.5,
          "font-weight": 700,
        },
        scene.topLeft
      )
    );
  }
  if (scene.topCenter) {
    const acc = scene.topCenterAccent ? ACCENT_COLORS[scene.topCenterAccent] : ACCENT_COLORS.cyan;
    svg.setAttribute("aria-label", `${titleLabel} FT-891 LCD preview: ${scene.topCenter}`);
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 122,
        y: 13,
        width: 76,
        height: 16,
        rx: 3,
        fill: acc.bg,
        stroke: acc.fg,
        "stroke-width": 1.1,
      })
    );
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 160,
          y: 24.5,
          "text-anchor": "middle",
          fill: acc.fg,
          "font-family": "JetBrains Mono, monospace",
          "font-size": 9.5,
          "font-weight": 700,
        },
        scene.topCenter
      )
    );
  }
  if (scene.topRight) {
    const acc = scene.topRightAccent ? ACCENT_COLORS[scene.topRightAccent] : null;
    if (acc) {
      svg.appendChild(
        svgEl(doc, "rect", {
          x: 226,
          y: 13,
          width: 78,
          height: 16,
          rx: 3,
          fill: acc.fg,
        })
      );
    }
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 300,
          y: 24.5,
          "text-anchor": "end",
          fill: acc ? acc.textOnFill : "#93c5fd",
          "font-family": "JetBrains Mono, monospace",
          "font-size": 9.5,
          "font-weight": 700,
        },
        scene.topRight
      )
    );
  }

  if (scene.spectrum) {
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 18,
        y: 32,
        width: 284,
        height: 36,
        rx: 2,
        fill: "#051420",
        stroke: "#1d4f73",
        "stroke-width": 1,
      })
    );
    const pts = [
      [20, 65], [35, 62], [52, 64], [70, 56], [82, 42], [94, 59], [112, 63],
      [135, 61], [156, 36], [164, 34], [174, 57], [198, 63], [220, 50],
      [234, 62], [260, 58], [282, 64], [300, 65],
    ];
    svg.appendChild(
      svgEl(doc, "polyline", {
        points: pts.map(([x, y]) => `${x},${y}`).join(" "),
        fill: "none",
        stroke: "#38bdf8",
        "stroke-width": 1.8,
        "stroke-linejoin": "round",
      })
    );
  } else if (scene.eqBars) {
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 18,
        y: 31,
        width: 284,
        height: 37,
        rx: 2,
        fill: "#051420",
        stroke: "#1d4f73",
        "stroke-width": 1,
      })
    );
    const midY = 49.5;
    svg.appendChild(
      svgEl(doc, "line", {
        x1: 22,
        y1: midY,
        x2: 298,
        y2: midY,
        stroke: "#1d4f73",
        "stroke-width": 1,
        "stroke-dasharray": "2 2",
      })
    );
    const levels = [
      -0.65, -0.45, -0.2, 0.1, 0.25, 0.15, -0.15, -0.25,
      0.1, 0.35, 0.6, 0.75, 0.65, 0.3, -0.2, -0.55,
    ];
    levels.forEach((lvl, i) => {
      const h = Math.max(2, Math.round(Math.abs(lvl) * 14));
      const y = lvl >= 0 ? midY - h : midY;
      svg.appendChild(
        svgEl(doc, "rect", {
          x: 27 + i * 17,
          y,
          width: 11,
          height: h,
          rx: 1,
          fill: i === 11 ? "#67e8f9" : "#38bdf8",
        })
      );
    });
  } else if (scene.banner && !scene.freq) {
    const acc = scene.bannerAccent ? ACCENT_COLORS[scene.bannerAccent] : ACCENT_COLORS.cyan;
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 24,
        y: 34,
        width: 272,
        height: 21,
        rx: 4,
        fill: acc.bg,
        stroke: acc.fg,
        "stroke-width": 1.2,
      })
    );
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 160,
          y: 48.5,
          "text-anchor": "middle",
          fill: acc.fg,
          "font-family": "JetBrains Mono, monospace",
          "font-size": 12,
          "font-weight": 700,
        },
        scene.banner
      )
    );
  } else if (scene.freq) {
    const acc = scene.freqAccent ? ACCENT_COLORS[scene.freqAccent] : null;
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 160,
          y: 51,
          "text-anchor": "middle",
          fill: acc ? acc.fg : "#e0f2fe",
          "font-family": "JetBrains Mono, monospace",
          "font-size": 21,
          "font-weight": 700,
          "letter-spacing": "1.2",
        },
        scene.freq
      )
    );
  }

  if (scene.sideBadge) {
    svg.setAttribute("aria-label", titleLabel + " FT-891 LCD preview: " + scene.sideBadge.join(" over "));
    const baseY = scene.sideBadge.length === 1 ? 42 : 36;
    scene.sideBadge.forEach((row, i) => {
      const y = baseY + i * 12;
      svg.appendChild(svgEl(doc, "text", {
        x: 288, y, "text-anchor": "middle", fill: "#7dd3fc",
        "font-family": "JetBrains Mono, monospace", "font-size": 9.8, "font-weight": 700,
      }, row));
    });
  }

  if (scene.meterLabel && !scene.spectrum && !scene.eqBars && !(scene.banner && scene.freq)) {
    const acc = scene.meterAccent ? ACCENT_COLORS[scene.meterAccent] : null;
    const barColor = acc ? acc.fg : "#7dd3fc";
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 18,
          y: 65,
          fill: barColor,
          "font-family": "JetBrains Mono, monospace",
          "font-size": 8.5,
          "font-weight": 700,
        },
        scene.meterLabel
      )
    );
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 46,
        y: 58,
        width: 254,
        height: 7,
        rx: 1.5,
        fill: "#061522",
        stroke: "#1c4969",
        "stroke-width": 1,
      })
    );
    const barWidth = Math.max(8, Math.round(252 * (scene.meterFrac || 0.3)));
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 47,
        y: 59,
        width: barWidth,
        height: 5,
        rx: 1,
        fill: barColor,
      })
    );
    if (typeof scene.meterPeakFrac === "number" && scene.meterPeakFrac > 0) {
      const peakW = 5;
      const peakX = 47 + Math.min(252 - peakW, Math.max(0, Math.round(252 * scene.meterPeakFrac) - peakW));
      svg.appendChild(
        svgEl(doc, "rect", {
          x: peakX,
          y: 59,
          width: peakW,
          height: 5,
          rx: 0.6,
          fill: barColor,
        })
      );
    }
    if (typeof scene.meterAvgFrac === "number" && scene.meterAvgFrac >= 0) {
      const avgW = 5;
      const avgX = 47 + Math.min(252 - avgW, Math.max(0, Math.round(252 * scene.meterAvgFrac) - avgW));
      const barEnd = 47 + barWidth;
      const overlapStart = Math.max(avgX, 47);
      const overlapEnd = Math.min(avgX + avgW, barEnd);
      if (overlapEnd > overlapStart) {
        svg.appendChild(
          svgEl(doc, "rect", {
            x: overlapStart,
            y: 60,
            width: overlapEnd - overlapStart,
            height: 3,
            fill: "#061522",
          })
        );
      }
      if (avgX + avgW > barEnd) {
        const tickStart = Math.max(avgX, barEnd);
        svg.appendChild(
          svgEl(doc, "rect", {
            x: tickStart,
            y: 60,
            width: avgX + avgW - tickStart,
            height: 3,
            fill: barColor,
          })
        );
      }
    }
  }

  if (scene.secondMeterLabel && !scene.spectrum && !scene.eqBars) {
    const acc = scene.secondMeterAccent ? ACCENT_COLORS[scene.secondMeterAccent] : ACCENT_COLORS.amber;
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 18,
          y: 77,
          fill: acc.fg,
          "font-family": "JetBrains Mono, monospace",
          "font-size": 8.5,
          "font-weight": 700,
        },
        scene.secondMeterLabel
      )
    );
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 46,
        y: 70,
        width: 254,
        height: 7,
        rx: 1.5,
        fill: "#061522",
        stroke: acc.fg,
        "stroke-width": 1,
      })
    );
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 47,
        y: 71,
        width: Math.max(8, Math.round(252 * (scene.secondMeterFrac || 0.25))),
        height: 5,
        rx: 1,
        fill: acc.fg,
      })
    );
  } else if (scene.banner && scene.freq) {
    const acc = scene.bannerAccent ? ACCENT_COLORS[scene.bannerAccent] : ACCENT_COLORS.cyan;
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 18,
        y: 56,
        width: 284,
        height: 16,
        rx: 2,
        fill: acc.fg,
      })
    );
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 160,
          y: 67.5,
          "text-anchor": "middle",
          fill: acc.textOnFill,
          "font-family": "JetBrains Mono, monospace",
          "font-size": 10,
          "font-weight": 700,
        },
        scene.banner
      )
    );
    if (scene.subLine) {
      svg.appendChild(
        svgEl(
          doc,
          "text",
          {
            x: 160,
            y: 82,
            "text-anchor": "middle",
            fill: "#93c5fd",
            "font-family": "JetBrains Mono, monospace",
            "font-size": 8.2,
          },
          scene.subLine
        )
      );
    }
  } else if (scene.subLine) {
    const acc = scene.subAccent ? ACCENT_COLORS[scene.subAccent] : null;
    svg.appendChild(
      svgEl(
        doc,
        "text",
        {
          x: 160,
          y: 79,
          "text-anchor": "middle",
          fill: acc ? acc.fg : "#93c5fd",
          "font-family": "JetBrains Mono, monospace",
          "font-size": 8.6,
          "font-weight": acc ? 700 : 400,
          style: "white-space: pre",
        },
        scene.subLine
      )
    );
  }

  if (scene.pageBadge) {
    svg.appendChild(svgEl(doc, "text", {
      x: 20,
      y: 79,
      fill: ACCENT_COLORS.cyan.fg,
      "font-family": "JetBrains Mono, monospace",
      "font-size": 9,
      "font-weight": 700,
    }, scene.pageBadge));
  }

  if (Array.isArray(scene.softKeys) && scene.softKeys.some(Boolean)) {
    const hasSelectedSoftKey = Number.isInteger(scene.selectedSoftKey);
    const defaultAcc = scene.softKeyAccent ? ACCENT_COLORS[scene.softKeyAccent] : null;
    const xs = [20, 108, 196];
    const nonEmptyCount = scene.softKeys.filter(Boolean).length;
    const singleWidth = scene.clarTag ? 250 : 280;
    scene.softKeys.forEach((label, i) => {
      if (!label) return;
      const keyAcc = hasSelectedSoftKey
        ? (i === scene.selectedSoftKey ? (defaultAcc || ACCENT_COLORS.cyan) : null)
        : defaultAcc;
      const w = nonEmptyCount === 1 ? singleWidth : 76;
      const x = nonEmptyCount === 1 ? 20 : xs[i];
      svg.appendChild(
        svgEl(doc, "rect", {
          x,
          y: 85,
          width: w,
          height: 13,
          rx: 2,
          fill: keyAcc ? keyAcc.fg : "#10324e",
          stroke: keyAcc ? keyAcc.fg : "#24557a",
          "stroke-width": 0.8,
        })
      );
      svg.appendChild(
        svgEl(
          doc,
          "text",
          {
            x: x + w / 2,
            y: 94.5,
            "text-anchor": "middle",
            fill: keyAcc ? keyAcc.textOnFill : "#bae6fd",
            "font-family": "JetBrains Mono, monospace",
            "font-size": 8.2,
            "font-weight": 700,
          },
          label
        )
      );
    });
    if (scene.clarTag) {
      svg.appendChild(
        svgEl(doc, "rect", {
          x: 278,
          y: 85,
          width: 28,
          height: 13,
          rx: 2,
          fill: "#38bdf8",
        })
      );
      svg.appendChild(
        svgEl(
          doc,
          "text",
          {
            x: 292,
            y: 94.5,
            "text-anchor": "middle",
            fill: "#04131e",
            "font-family": "JetBrains Mono, monospace",
            "font-size": 7.6,
            "font-weight": 700,
          },
          scene.clarTag
        )
      );
    }
  }

  return svg;
}

/**
 * Render a clean-room Stock vs. Patched 160x48 LCD comparison DOM block for any
 * catalog mod ID (zero innerHTML, pure SVG + DOM API).
 */
export function renderModLcdPreviewDom(modId, doc = document) {
  const spec = MOD_PREVIEW_SPECS[modId];
  const mod = PATCH_BY_ID[modId];
  const wrap = doc.createElement("div");
  wrap.className = "mod-preview-wrap";
  if (!spec) return wrap;

  const grid = doc.createElement("div");
  grid.className = "mod-preview-grid";

  const makeSide = (label, scene, isPatched) => {
    const fig = doc.createElement("figure");
    fig.className = "mod-preview-pane" + (isPatched ? " is-patched" : "");
    const cap = doc.createElement("figcaption");
    cap.className = "mod-preview-label";
    cap.textContent = label;
    const ariaName = `${mod?.name || modId} — ${label}`;
    const description = doc.createElement("p");
    description.textContent = isPatched ? mod.solution : mod.stock;
    fig.append(cap, renderSingleLcdSvg(doc, scene, ariaName, isPatched), description);
    return fig;
  };

  grid.append(
    makeSide("Stock (Dec 2022)", spec.stock, false),
    makeSide(spec.patchedLabel || "With this mod", spec.patched, true)
  );
  wrap.appendChild(grid);

  if (spec.caption) {
    const note = doc.createElement("div");
    note.className = "mod-preview-caption small muted";
    note.textContent = spec.caption;
    wrap.appendChild(note);
  }
  return wrap;
}

/**
 * Derive structured cheat-sheet entries directly from MOD_GUIDES so the web
 * manual, per-mod modal, and exported CHEAT_SHEET.txt stay in lockstep.
 */
export const MOD_CHEAT_SHEET_ENTRIES = Object.freeze(
  Object.fromEntries(
    Object.entries(MOD_GUIDES).map(([id, guide]) => {
      const group = guide.group === "Tuning & Filters" ? "Filters & Menus" : guide.group;
      const rows = (guide.use || []).map((u) => ({
        group,
        key: u.keys,
        desc: u.text,
      }));
      if (guide.setup?.length) {
        const setupSummary = guide.setup.map((s) => (s.keys ? `${s.keys}: ${s.text}` : s.text)).join(" ");
        rows.push({
          group,
          key: `Setup (${PATCH_BY_ID[id]?.shortName || id})`,
          desc: setupSummary,
        });
      }
      if (guide.tips?.length && (id === "band-filters" || id === "quick-tune" || id === "swr-sweep")) {
        rows[0] = { ...rows[0], desc: `${rows[0].desc} ${guide.tips.join(" ")}` };
      }
      return [id, Object.freeze(rows)];
    })
  )
);

export const CHEAT_SHEET_GROUPS = Object.freeze([
  "Controls & Shortcuts",
  "Display & Metering",
  "Filters & Menus",
  "Power & Battery",
  "CAT & PC",
]);

function wrapHangingLines(text, firstPrefix, contPrefix, maxCol = 78) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return [firstPrefix.trimEnd()];
  const out = [];
  let line = firstPrefix;
  for (const w of words) {
    const sep = line === firstPrefix || line === contPrefix ? "" : " ";
    if (line.length + sep.length + w.length > maxCol && line !== firstPrefix && line !== contPrefix) {
      out.push(line);
      line = contPrefix + w;
    } else {
      line += sep + w;
    }
  }
  if (line) out.push(line);
  return out;
}

/**
 * Build grouped operator manual / cheat-sheet rows for an exact set of mod IDs.
 */
export function buildOperatorCheatSheet(
  modIds,
  patchMetas = null,
  { menuBusItems = MENU_BUS_ITEMS, menuBusEnabled } = {}
) {
  const rawList = Array.isArray(modIds) ? modIds : Array.from(modIds || []);
  const ordered = canonicalOrderPatchIds(rawList, { includeNonSimulatable: true });
  const buckets = new Map(CHEAT_SHEET_GROUPS.map((g) => [g, []]));
  const warnings = [];
  const observations = [];
  const hasPatchMetas = Boolean(patchMetas && Object.keys(patchMetas).length > 0);
  for (const id of ordered) {
    const mod = PATCH_BY_ID[id];
    const result = hasPatchMetas ? patchEvidence(id, patchMetas[id]?.version) : mod;
    const warning = result.hardwareWarning || (mod.status !== "issue" && mod.hardwareWarning);
    if (warning) warnings.push({ modId: id, modName: mod.shortName, text: warning });
    if (result.radioNote) observations.push({ id, shortName: mod.shortName, radioNote: result.radioNote });
    const rows = MOD_CHEAT_SHEET_ENTRIES[id] || [];
    for (const row of rows) {
      const grp = buckets.has(row.group) ? row.group : "Controls & Shortcuts";
      buckets.get(grp).push({
        modId: id,
        modName: mod?.shortName || id,
        boards: mod?.boards || [],
        status: result.status,
        evidence: result.statusLabel,
        key: row.key,
        desc: mod.supersededBy ? `${row.desc} Superseded by ${PATCH_BY_ID[mod.supersededBy].shortName}.` : row.desc,
      });
    }
  }
  const groups = [];
  for (const [group, entries] of buckets.entries()) {
    if (entries.length > 0) {
      groups.push({ group, entries });
    }
  }
  const activeSet = new Set([...ordered, ...rawList]);
  const busActive =
    menuBusEnabled !== undefined
      ? Boolean(menuBusEnabled)
      : GRID_PROVIDERS.some((p) => p.id === "menu-bus") || activeSet.has("menu-bus");
  const activeMenus = activeMenuBusItems([...activeSet], {
    items: menuBusItems,
    menuBusEnabled: busActive,
  }).map((item) => ({
    ...item,
    modName: PATCH_BY_ID[item.modId]?.shortName || item.modId,
    defaultLabel: formatMenuBusDefault(item),
    valueText: formatMenuBusValue(item),
    catSyntax: formatMenuBusCatSyntax(item),
  }));
  return { modIds: ordered, groups, warnings, observations, menuBusItems: activeMenus };
}

/**
 * Format a clean, printable plain-text operator cheat sheet (`CHEAT_SHEET.txt`)
 * for inclusion inside the offline Bundle (.zip).
 */
export function formatCheatSheetText(
  modIds,
  {
    sheet = buildOperatorCheatSheet(modIds),
    buildCode = "",
    buildDate = "",
    shareUrl = "",
    bundleKind = "prepared", // "prepared" | "backup-only" | "selection"
    customPatchNames = [],
    embeddedBuildVersion = null,
  } = {}
) {
  const customList = Array.isArray(customPatchNames) ? customPatchNames.filter(Boolean) : [];
  const lines = [
    "FT-891 Open Firmware — Operator Quick-Reference Manual",
    "======================================================",
  ];
  if (bundleKind === "backup-only") {
    lines.push("Export Type: Radio backup only (NO firmware images built in this ZIP)");
    if (buildDate) lines.push(`Export Date: ${buildDate}`);
  } else {
    if (buildCode) lines.push(`Build Code : ${buildCode}`);
    if (buildDate) lines.push(`Build Date : ${buildDate}`);
  }
  if (shareUrl) lines.push(`Stack Link : ${shareUrl}`);
  lines.push("");

  if (bundleKind === "backup-only") {
    lines.push(
      ...wrapHangingLines(
        "This ZIP contains your radio's calibration/settings backup only — no modified firmware was prepared or included. Any mods listed below reflect only your current web picker selection, NOT what is installed on your radio.",
        "NOTE: ",
        "      "
      )
    );
    lines.push("");
  }

  if (sheet.modIds.length === 0 && customList.length === 0) {
    if (bundleKind === "backup-only") {
      lines.push("No catalog mods selected in the web picker at backup export time.");
    } else {
      lines.push("Included firmware images: unmodified stock Yaesu FT-891 firmware (0 catalog mods).");
      lines.push("All front-panel controls, menus, and CAT commands behave 100% stock for stock images.");
    }
    lines.push("");
    return lines.join("\n");
  }

  if (sheet.modIds.length === 0 && customList.length > 0) {
    lines.push(`Catalog Mods (0) + Local Custom Patches (${customList.length}):`);
    for (const name of customList) {
      lines.push(`  - ${name}`);
    }
    lines.push("");
    lines.push(
      ...wrapHangingLines(
        "This build contains local custom patch(es) whose controls and behavior are NOT documented in this catalog guide. Do NOT treat this image as stock recovery firmware.",
        "NOTE: ",
        "      "
      )
    );
    lines.push("");
  } else {
    const label = bundleKind === "backup-only" ? "Selected Catalog Mods (not built)" : "Catalog Mods";
    lines.push(
      ...wrapHangingLines(
        sheet.modIds.map((id) => PATCH_BY_ID[id]?.shortName || id).join(", "),
        `${label} (${sheet.modIds.length}): `,
        "  "
      )
    );
    if (customList.length > 0) {
      lines.push(
        ...wrapHangingLines(
          customList.join(", ") + " (custom behavior not documented below)",
          `Local Custom Patches (${customList.length}): `,
          "  "
        )
      );
    }
    lines.push("");
  }

  if (sheet.warnings.length > 0) {
    lines.push("SAFETY & HARDWARE RESTRICTIONS");
    lines.push("------------------------------");
    for (const w of sheet.warnings) {
      lines.push(...wrapHangingLines(`${w.modName}: ${w.text}`, "! ", "  "));
    }
    lines.push("");
  }

  for (const grp of sheet.groups) {
    lines.push(grp.group);
    lines.push("-".repeat(grp.group.length));
    for (const entry of grp.entries) {
      const tag = `[${entry.modName} · ${entry.evidence}]`;
      lines.push(`  ${entry.key}`);
      lines.push(...wrapHangingLines(`${entry.desc} ${tag}`, "    ", "    "));
    }
    lines.push("");
  }

  if (Array.isArray(sheet.menuBusItems) && sheet.menuBusItems.length > 0) {
    lines.push("GROUP 19 (MODS) MENUS & CAT EX19XX");
    lines.push("----------------------------------");
    for (const item of sheet.menuBusItems) {
      lines.push(`  ${item.menu} ${item.title} (${item.cat}) [${item.modName}]`);
      lines.push(...wrapHangingLines(`Values: ${item.valueText} | CAT: ${item.catSyntax}`, "    ", "    "));
      lines.push(...wrapHangingLines(item.summary, "    ", "    "));
    }
    lines.push("");
  }

  lines.push("Check Your Installed Build (Normal RX, Rear PGM RIGHT)");
  lines.push("------------------------------------------------------");
  const holdTime = sheet.modIds.includes("key-bus") ? "~2 s" : "~1 s";
  if (embeddedBuildVersion) {
    lines.push(
      ...wrapHangingLines(
        `Hold [F] (${holdTime}) for Menu 18-01 MAIN to check code ${buildCode || "(embedded)"} (18-02 DSP and 18-03 LCD show base versions), or send CAT VS; on the Enhanced USB port and decode it in Web Flasher -> Version Decoder.`,
        "  ",
        "  "
      )
    );
  } else if (embeddedBuildVersion === false) {
    lines.push(
      ...wrapHangingLines(
        "This bundle has no patched MAIN with a build code. Compare the board hashes in manifest.json with your installation records.",
        "  ",
        "  "
      )
    );
  } else {
    lines.push(
      ...wrapHangingLines(
        `Hold [F] (${holdTime}) for Menu 18-01 MAIN (new patched MAIN images show the build code) or send CAT VS; over Enhanced USB CAT.`,
        "  ",
        "  "
      )
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function getAllCatalogModIds(selectedIds) {
  return catalogChoices(selectedIds).map(mod => mod.id);
}
