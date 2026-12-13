/**
 * Clean-room FT-891 160x48 LCD Stock-vs-Patched SVG previews and dynamic
 * operator cheat-sheet builder for all catalog mods.
 *
 * Uses pure vector SVG and monospace typography — zero Yaesu ROM bitmap glyphs
 * or proprietary graphics, and zero innerHTML.
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID, canonicalOrderPatchIds, catalogChoices } from "./catalog.js";
import { operatorEvidence } from "./patch_evidence.js";

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Declarative clean-room 160x48 LCD preview scenes for every mod in
 * PATCH_CATALOG. Each screen renders a realistic FT-891 bezel (`stock` vs
 * `patched`) with optional highlighted elements (`accent: "cyan" | "amber" | "emerald"`).
 */
export const MOD_PREVIEW_SPECS = Object.freeze({
  voltmeter: {
    caption:
      "CAT reports tenths of a volt: 138 means 13.8 V. Use a calibrated meter for a precise measurement.",
    stock: {
      topLeft: "USB  VFO-A",
      topRight: "",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.45,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "USB  VFO-A",
      topRight: "13.8V",
      topRightAccent: "cyan",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.45,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  bandupdown: {
    caption:
      "Tap [BAND] to step up one band or hold [FAST] + tap [BAND] to step down on release (both blocked during TX). Hold [BAND] alone for MODE SELECT.",
    stock: {
      topLeft: "BAND SELECT",
      topRight: "POPUP",
      banner: "7MHz  10MHz  14MHz",
      subLine: "Stock band popup (main dial/keys)",
      softKeys: ["", "", ""],
    },
    patched: {
      topLeft: "USB  VFO-A",
      topRight: "20m",
      topRightAccent: "cyan",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.4,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  quickdial_fine: {
    caption:
      "Menu 14-01 adds 1 / 5 / 10 kHz Quick-Dial steps (reset default 10 kHz) alongside stock 50 / 100 / 500 kHz. Use via stock Spectrum Scope → press MULTI → rotate (EX1401; index 0–5).",
    stock: {
      menuRows: [
        { num: "14-01", label: "QUICK DIAL", val: "50kHz", selected: true },
        { num: "14-01", label: "OPTIONS", val: "50/100/500" },
      ],
    },
    patched: {
      menuRows: [
        { num: "14-01", label: "QUICK DIAL", val: "10kHz", selected: true, accent: "cyan" },
        { num: "14-01", label: "OPTIONS", val: "1/5/10/50+" },
      ],
    },
  },
  waitdefer: {
    caption:
      "FC-50 display-only deferral: keeps VFO digits visible while turning the dial (WAIT can return once the dial settles; no WAIT does not mean the tuner is ready). Diagnostic opt-in pending hardware verification (#6).",
    stock: {
      topLeft: "CW-U  TUNER",
      topRight: "FC-50",
      banner: "WAIT",
      bannerAccent: "amber",
      subLine: "Frequency hidden while turning VFO",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "CW-U  TUNER",
      topRight: "FC-50",
      freq: "7.032.50",
      freqAccent: "cyan",
      meterLabel: "S",
      meterFrac: 0.35,
      subLine: "WAIT deferred while dial moves",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  modekeys: {
    caption:
      "Keeps separate [A]/[B]/[C] soft-key sets for SSB, CW, DATA/RTTY, and FM/AM. Sets initially copy your existing keys and persist independently (CW trio shown is an example assignment).",
    stock: {
      topLeft: "CW-U  VFO-A",
      topRight: "SHARED",
      freq: "7.032.00",
      meterLabel: "S",
      meterFrac: 0.35,
      subLine: "Same 3 keys in SSB, CW & DATA",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "CW-U  VFO-A",
      topRight: "CW SET",
      topRightAccent: "cyan",
      freq: "7.032.00",
      meterLabel: "S",
      meterFrac: 0.35,
      subLine: "Example CW set · SSB keeps its own",
      softKeys: ["SPD", "ZIN", "KYR"],
      softKeyAccent: "cyan",
    },
  },
  ifshift_preserve: {
    caption:
      "Retains SSB IF SHIFT and WIDTH per band when returning (e.g. 40m → 20m → 40m) across front-panel and CAT BU/BD/BS band changes.",
    stock: {
      topLeft: "USB 40→20→40",
      topRight: "RESET",
      freq: "7.185.00",
      meterLabel: "S",
      meterFrac: 0.4,
      subLine: "WDH 2400Hz · SFT 0Hz (reset)",
      subAccent: "amber",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "USB 40→20→40",
      topRight: "KEPT",
      topRightAccent: "cyan",
      freq: "7.185.00",
      meterLabel: "S",
      meterFrac: 0.4,
      subLine: "WDH 1800Hz · SFT +200Hz (kept)",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  scope: {
    patchedLabel: "Illustrative PC App Output (not radio LCD)",
    caption:
      "Untested MAIN + DSP fork relocation (#7; not simulated): PC host arms with ZS301;, polls 520-byte (512-bin) binary frames via ZS7; (up to ~5–6 fps at 38400 baud), and disarms with ZS300;. Radio LCD itself is unchanged.",
    stock: {
      topLeft: "USB  CAT",
      topRight: "STOCK",
      freq: "14.074.00",
      meterLabel: "S",
      meterFrac: 0.5,
      subLine: "No USB FFT stream to PC apps",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "PC HOST ±24kHz",
      topRight: "ZS7; POLL",
      topRightAccent: "cyan",
      spectrum: true,
      subLine: "PC panadapter (ZS301/ZS7/ZS300)",
      subAccent: "cyan",
      softKeys: ["", "", ""],
    },
  },
  "key-bus": {
    caption:
      "Extends Menu long-press from ~1 s to ~2 s and provides the [F]-Shift bus (hold [F] 0.25–2.0 s to peek; release to cancel). On-screen hints (KEY/PWR/BFO, PG2, MLT:) appear only when those companion mods are also installed.",
    stock: {
      menuRows: [
        { num: "01-01", label: "AGC FAST DLY", val: "300ms", selected: true },
        { num: "01-02", label: "AGC MID DLY", val: "700ms" },
      ],
    },
    patched: {
      topLeft: "USB  [F]-SHIFT",
      topRight: "2.0s→MENU",
      topRightAccent: "cyan",
      freq: "14.230.00",
      subLine: "MLT:HF SSB PWR (with Idle MULTI)",
      subAccent: "cyan",
      softKeys: ["KEY", "PWR", "BFO"],
      softKeyAccent: "cyan",
      clarTag: "PG2",
    },
  },
  "menu-favorites": {
    caption:
      "On RX, try [F]+[A] for 04-01 KEYER TYPE, [F]+[C] for global 11-07 SSB BFO or [F]+[B] for 16-01 HF SSB PWR. Release F. Turn MULTI to change and save; push to dismiss. Bind any of 16-01 through 16-06. For example, 16-03 HF PWR adjusts HF CW/FM/data and 16-05 50M AM PWR adjusts 50 MHz AM, even while listening on HF SSB. Other numbered items open highlighted.",
    stock: {
      menuRows: [
        { num: "16-01", label: "HF SSB PWR", val: "50W", selected: true },
        { num: "16-02", label: "HF AM PWR", val: "25W" },
      ],
    },
    patched: {
      topLeft: "LSB  VFO-A",
      topRight: "RX",
      freq: "7.000.00",
      banner: "HF SSB PWR",
      bannerAccent: "cyan",
      subLine: "50W",
      softKeys: ["SFT", "SCP", "NB"],
    },
  },
  "idle-multi": {
    caption:
      "In this example, [F] + turn adjusts 16-01 HF SSB PWR. It saves on the first click, even in other modes. Bind CW SPEED instead and look for MLT:SPD. Binding a function doesn’t turn it on.",
    stock: {
      topLeft: "USB  VFO-A",
      topRight: "IDLE",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.4,
      subLine: "MULTI idle with TNR focused",
      softKeys: ["TNR", "SFT", "DNR"],
    },
    patched: {
      topLeft: "USB  [F]+MULTI",
      topRight: "16-01",
      topRightAccent: "cyan",
      freq: "14.230.00",
      banner: "HF SSB PWR",
      bannerAccent: "cyan",
      subLine: "49",
      subAccent: "cyan",
      softKeys: ["TNR", "SFT", "DNR"],
    },
  },
  "softkey-pages": {
    caption:
      "[F]+[CLAR] switches pages. Here P1 A is HFP (16-03 HF PWR); P2 A is still WDH. In Menu browse, tap A and check P1 A? A=OK before tapping A again. Holding A assigns Shift A with Menu Favorites. Plain [CLAR] still controls RIT/XIT.",
    stock: {
      topLeft: "USB  VFO-A",
      topRight: "3 KEYS",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.45,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "USB  VFO-A",
      pageBadge: "P1",
      topRight: "6 KEYS",
      topRightAccent: "cyan",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.45,
      subLine: "VFO-B  7.032.00",
      softKeys: ["HFP", "SCP", "NB"],
      softKeyAccent: "cyan",
      clarTag: "CLA",
    },
  },
  "dual-tx-meter": {
    caption:
      "During TX, shows two live bars together (primary chosen via F-LIST → MTR: PO+SWR, SWR+PO, ALC+PO, COMP+ALC, ID+PO); RX restores the prior sub-line (VFO-B, Clarifier, or memory tag).",
    stock: {
      topLeft: "USB  TX",
      topRight: "",
      freq: "14.230.00",
      meterLabel: "PO",
      meterFrac: 0.65,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "USB  TX",
      topRight: "",
      freq: "14.230.00",
      meterLabel: "PO",
      meterFrac: 0.65,
      secondMeterLabel: "SWR",
      secondMeterFrac: 0.25,
      secondMeterAccent: "amber",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  "band-filters": {
    caption:
      "Retains per-band filters (where supported: WDH/SFT on SSB/CW/RTTY/DATA, DNR non-FM, APF on CW) and Clarifier across band/VFO/memory recall. SAFETY: Check XIT and actual TX frequency after recall or A/B swap before TX; restore stock MAIN before Service Alignment Mode.",
    stock: {
      topLeft: "CW-U 40→20→40",
      topRight: "RESET",
      freq: "7.032.00",
      meterLabel: "S",
      meterFrac: 0.35,
      subLine: "WDH 500 · DNR OFF · APF OFF",
      subAccent: "amber",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "CW-U 40→20→40",
      topRight: "KEPT",
      topRightAccent: "cyan",
      freq: "7.032.00",
      meterLabel: "S",
      meterFrac: 0.35,
      subLine: "WDH 400 · DNR 3 · APF ON",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  profiles: {
    caption:
      "[F]+[QMB] opens 4 user-recorded profile slots (P1:SSB, P2:CW, P3:FT8, P4:USR — empty until you save them). Hold MULTI ~1 s to save, tap MULTI to load, [F]/[QMB] or ~6 s to cancel. Check mode, power, audio/PTT routing, and VOX before TX.",
    stock: {
      menuRows: [
        { num: "08-09", label: "DATA IN SEL", val: "REAR", selected: true },
        { num: "08-10", label: "DATA PTT SEL", val: "RTS" },
      ],
    },
    patched: {
      topLeft: "DATA-U  PROFILES",
      topRight: "[F]+QMB",
      topRightAccent: "cyan",
      freq: "14.074.00",
      banner: "P3:FT8   LD/SV",
      bannerAccent: "cyan",
      subLine: "Hold MULTI ~1s: Save · Tap: Load",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  "data-wide-default": {
    caption:
      "Changes normal DATA-U/L default IF filter width (when WDH is off) from 500 Hz to 3000 Hz while keeping NAR at 300 Hz and preserving manual WDH.",
    stock: {
      topLeft: "DATA-U  DEFAULT",
      topRight: "500Hz",
      topRightAccent: "amber",
      freq: "14.074.00",
      meterLabel: "S",
      meterFrac: 0.5,
      subLine: "Default WDH: 500Hz",
      subAccent: "amber",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "DATA-U  DEFAULT",
      topRight: "3000Hz",
      topRightAccent: "cyan",
      freq: "14.074.00",
      meterLabel: "S",
      meterFrac: 0.5,
      subLine: "Default WDH: 3000Hz (NAR 300Hz)",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  "quick-tune": {
    caption:
      "DO NOT TRY ON RADIO — [F]+[A/B] (the single VFO-swap key) can transmit; hardware TX tests are blocked in docs/bench-playbook.md pending RF-spike verification for this exact build (#43). Simulator-only preview: simulated 5 W CW cap, 10 s timeout (PO shown only when Dual TX Meters is also installed).",
    stock: {
      topLeft: "USB  100W",
      topRight: "MANUAL",
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.4,
      subLine: "Manual mode→CW, drop PWR, key",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "TUNE 5W (SIM)",
      topRight: "10s MAX",
      topRightAccent: "amber",
      freq: "14.230.00",
      meterLabel: "SWR",
      meterFrac: 0.22,
      meterAccent: "cyan",
      subLine: "[F]+[A/B] · PO w/ Dual TX Meters",
      subAccent: "amber",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
  "atas-tune": {
    caption:
      "Simulator-verified scenario only (not yet bench-tested on hardware; requires 16-15 TUNER SELECT = ATAS): [F]+[V/M] cycles the saved SWR stop target (1.5/1.8/2.0/MIN/1.3:1) with <2.8:1 capture and pulsed 40 m soft-landing. Separate gated live-antenna bench test per docs/bench-playbook.md 2F.",
    stock: {
      topLeft: "ATAS-120A  40m",
      topRight: "SIM 3.1",
      topRightAccent: "amber",
      freq: "7.074.00",
      meterLabel: "SWR",
      meterFrac: 0.78,
      meterAccent: "amber",
      subLine: "Sim: inertia overshoots 40m null",
      softKeys: ["WDH", "SFT", "DNR"],
    },
    patched: {
      topLeft: "ATAS SOFT-LAND",
      topRight: "TGT 1.5",
      topRightAccent: "cyan",
      freq: "7.074.00",
      meterLabel: "SWR",
      meterFrac: 0.2,
      meterAccent: "cyan",
      subLine: "[F]+[V/M] target · sim scenario",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
});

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

function renderSingleLcdSvg(doc, scene, titleLabel, isPatched) {
  const svg = svgEl(doc, "svg", {
    class: "mod-preview-svg",
    viewBox: "0 0 320 112",
    role: "img",
    "aria-label": `${titleLabel} FT-891 LCD preview`,
  });

  // Outer bezel + inner dot-matrix glass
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

  // Menu-list layout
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

  // Top status row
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

  // Optional spectrum graph (DSP-FFT scope)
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
  } else if (scene.banner && !scene.freq) {
    const acc = scene.bannerAccent ? ACCENT_COLORS[scene.bannerAccent] : ACCENT_COLORS.cyan;
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 24,
        y: 35,
        width: 272,
        height: 24,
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
          y: 51,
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

  // Primary meter bar
  if (scene.meterLabel) {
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
    svg.appendChild(
      svgEl(doc, "rect", {
        x: 47,
        y: 59,
        width: Math.max(8, Math.round(252 * (scene.meterFrac || 0.3))),
        height: 5,
        rx: 1,
        fill: barColor,
      })
    );
  }

  // Secondary meter bar (dual-tx-meter / quick-tune) OR overlay banner OR sub-display line
  if (scene.secondMeterLabel) {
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

  // Bottom [A]/[B]/[C] soft-key pills
  if (Array.isArray(scene.softKeys) && scene.softKeys.some(Boolean)) {
    const acc = scene.softKeyAccent ? ACCENT_COLORS[scene.softKeyAccent] : null;
    const xs = [20, 108, 196];
    const nonEmptyCount = scene.softKeys.filter(Boolean).length;
    const singleWidth = scene.clarTag ? 250 : 280;
    scene.softKeys.forEach((label, i) => {
      if (!label) return;
      const w = nonEmptyCount === 1 ? singleWidth : 76;
      const x = nonEmptyCount === 1 ? 20 : xs[i];
      svg.appendChild(
        svgEl(doc, "rect", {
          x,
          y: 85,
          width: w,
          height: 13,
          rx: 2,
          fill: acc ? acc.fg : "#10324e",
          stroke: acc ? acc.fg : "#24557a",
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
            fill: acc ? acc.textOnFill : "#bae6fd",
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
    const ariaName = `${mod?.name || modId} — ${label} clean-room illustration`;
    const description = doc.createElement("p");
    description.textContent = isPatched ? mod.solution : mod.stock;
    fig.append(cap, renderSingleLcdSvg(doc, scene, ariaName, isPatched), description);
    return fig;
  };

  grid.append(
    makeSide("Stock (Dec 2022) · Illustration", spec.stock, false),
    makeSide(spec.patchedLabel || "With this mod · Illustration", spec.patched, true)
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
 * Structured operator manual / cheat-sheet rows keyed by mod ID (covers all 17
 * catalog mods) so both mods.html and the exported Bundle ZIP generate a
 * tailored cheat sheet for the exact mods installed on a radio.
 */
export const MOD_CHEAT_SHEET_ENTRIES = Object.freeze({
  voltmeter: [
    {
      group: "Display & Metering",
      key: "Top-right LCD · RM8;",
      desc: "Shows live DC supply voltage (e.g. 13.8V) on RX & TX; CAT RM8; returns decivolts (138 = 13.8 V).",
    },
  ],
  bandupdown: [
    {
      group: "Controls & Shortcuts",
      key: "[BAND] / [FAST] + [BAND]",
      desc: "Tap [BAND] to step up one band, or [FAST] + [BAND] to step down (both disabled during TX). Hold [BAND] alone about 1 s for MODE SELECT, release and turn the main dial.",
    },
  ],
  quickdial_fine: [
    {
      group: "Filters & Menus",
      key: "Menu 14-01 QUICK DIAL",
      desc: "Adds 1 / 5 / 10 kHz Quick-Dial steps alongside 50 / 100 / 500 kHz (default 10 kHz; EX1401; index 0–5). Use via Spectrum Scope → push MULTI → turn.",
    },
  ],
  waitdefer: [
    {
      group: "Display & Metering",
      key: "VFO dial (with FC-50)",
      desc: "Hides the FC-50 WAIT banner while turning VFO so the frequency stays readable (WAIT returns when you stop).",
    },
  ],
  modekeys: [
    {
      group: "Controls & Shortcuts",
      key: "[A] / [B] / [C] per mode",
      desc: "Keeps separate [A]/[B]/[C] soft-key sets for SSB, CW, DATA/RTTY, and FM/AM. Customize each mode via F-LIST as usual.",
    },
  ],
  ifshift_preserve: [
    {
      group: "Filters & Menus",
      key: "SSB Band Change",
      desc: "Remembers SSB IF SHIFT and WIDTH per band across front-panel and CAT (BU/BD/BS) band hops.",
    },
  ],
  scope: [
    {
      group: "CAT & PC",
      key: "CAT ZS301; / ZS7; / ZS300;",
      desc: "PC panadapter protocol (MAIN + DSP, untested): arm with ZS301;, poll 512-bin frames with ZS7;, disarm with ZS300;.",
    },
  ],
  "key-bus": [
    {
      group: "Controls & Shortcuts",
      key: "Tap [F]",
      desc: "Opens F-LIST (stock).",
    },
    {
      group: "Controls & Shortcuts",
      key: "Hold [F] (0.25–2 s)",
      desc: "Shows your [F]-Shift shortcuts on screen; release without another key to cancel.",
    },
    {
      group: "Controls & Shortcuts",
      key: "Hold [F] (~2 s)",
      desc: "Opens the numbered Menu (extended from ~1 s).",
    },
  ],
  "menu-favorites": [
    {
      group: "Controls & Shortcuts",
      key: "[F] + [A] / [B] / [C]",
      desc: "Defaults on RX: KEY (keyer type), PWR (HF SSB power), BFO (global SSB sideband). 16-01 through 16-06 show the named HF or 50 MHz setting in watts, not measured output. Release F and turn MULTI to save each change. Push MULTI or tap F to dismiss, or wait ~3 s. Other numbered favorites open highlighted. Rebind: hold [A]/[B]/[C] ~1 s on a Menu item, or [F]+[A]/[B]/[C] in F-LIST.",
    },
  ],
  "idle-multi": [
    {
      group: "Controls & Shortcuts",
      key: "Turn MULTI (idle RX)",
      desc: "Defaults to WIDTH. Stock focus wins, including WDH/DNR/MON on page 2. Hold MULTI ~1 s on an adjustable F-LIST or editable Menu item to rebind. Enable the function first, e.g. SPEED (SPD) for CW. Both dials defer to stock on TX.",
    },
    {
      group: "Controls & Shortcuts",
      key: "[F] + turn MULTI",
      desc: "Check MLT: before turning. The first click saves 16-01 HF SSB Power by default (SSB slot only; CW/DATA use 16-03). Look for the value below the name. Rebind: [F] + push MULTI on an editable Menu (01-01..16-23) or F-LIST item.",
    },
  ],
  "softkey-pages": [
    {
      group: "Controls & Shortcuts",
      key: "[F] + [CLAR]",
      desc: "P1/P2 in a free left RX slot shows the current page. Hold [F] to preview the destination (PG2/PG1). Tap [CLAR] while holding [F] to switch. Page 2 starts with WDH / DNR / MON. Plain [CLAR] stays RIT/XIT.",
    },
    {
      group: "Controls & Shortcuts",
      key: "Menu: tap [A], [B] or [C]",
      desc: "Browse to a numbered row. Tap a key, check the page and key (P1 A? A=OK), then tap again within 2.5 s. Look for SAVED. Hold a key in F-LIST to replace it. Tap on RX to recall. With Menu Favorites, turn MULTI for keyer type, global SSB BFO or power (16-01 through 16-06); long holds in Menu still assign Shift.",
    },
  ],
  "dual-tx-meter": [
    {
      group: "Display & Metering",
      key: "During TX (F-LIST → MTR)",
      desc: "Shows two live TX meters at once (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, ID+PO via F-LIST → MTR) and restores VFO-B on RX.",
    },
  ],
  "band-filters": [
    {
      group: "Filters & Menus",
      key: "Band / VFO / Memory Recall",
      desc: "Keeps per-band filters (WDH/SFT, DNR, CW APF) and Clarifier across band hops. Check XIT before TX after recall; restore stock MAIN before Service Alignment Mode.",
    },
  ],
  profiles: [
    {
      group: "Controls & Shortcuts",
      key: "[F] + [QMB]",
      desc: "4 user profile slots (P1:SSB, P2:CW, P3:FT8, P4:USR — empty until saved). Turn MULTI to pick, hold ~1 s to save, tap to load, [F]/[QMB] to cancel. Saves mode, power, audio/PTT, VOX/keyer, EQ & meter.",
    },
  ],
  "data-wide-default": [
    {
      group: "Filters & Menus",
      key: "DATA-U / DATA-L",
      desc: "Defaults DATA-U/L normal IF filter width to 3000 Hz instead of 500 Hz (NAR stays 300 Hz).",
    },
  ],
  "quick-tune": [
    {
      group: "Controls & Shortcuts",
      key: "[F] + [A/B] (VFO-swap key)",
      desc: "DO NOT TRY ON RADIO yet (TX blocked pending RF-spike check #43 in docs/bench-playbook.md). Simulator: 5 W CW tune carrier with live SWR (+ PO with Dual TX Meters) and 10 s timeout.",
    },
  ],
  "atas-tune": [
    {
      group: "Controls & Shortcuts",
      key: "[F] + [V/M]",
      desc: "Cycles saved ATAS-120A SWR target (1.5 / 1.8 / 2.0 / MIN / 1.3:1; requires 16-15=ATAS) with <2.8:1 capture & 40 m soft-landing. Not yet bench-tested on hardware.",
    },
  ],
});

export const CHEAT_SHEET_GROUPS = Object.freeze([
  "Controls & Shortcuts",
  "Display & Metering",
  "Filters & Menus",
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
 * Build grouped operator cheat-sheet rows for an exact set of mod IDs.
 */
export function buildOperatorCheatSheet(modIds, patchMetas = null) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  const buckets = new Map(CHEAT_SHEET_GROUPS.map((g) => [g, []]));
  const warnings = [];
  const observations = [];
  for (const id of ordered) {
    const mod = PATCH_BY_ID[id];
    const result = patchMetas ? operatorEvidence(id, patchMetas[id]?.sha256) : mod;
    // Keep independent restrictions (e.g. Quick Tune) even without a receipt.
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
  return { modIds: ordered, groups, warnings, observations };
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
    embeddedBuildVersion = null, // truthy object/string if embedded in MAIN, false if no marked MAIN in bundle, null if unknown
  } = {}
) {
  const customList = Array.isArray(customPatchNames) ? customPatchNames.filter(Boolean) : [];
  const lines = [
    "FT-891 Open Firmware — Operator Quick-Reference Guide",
    "=====================================================",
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

  if (sheet.observations.length) {
    lines.push("RADIO OBSERVATIONS (not full bench passes)");
    for (const mod of sheet.observations) {
      lines.push(...wrapHangingLines(`${mod.shortName}: ${mod.radioNote}`, "- ", "  "));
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

  // Build Check Footer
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
