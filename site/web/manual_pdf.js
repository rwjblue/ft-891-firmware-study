/**
 * Zero-dependency browser & Node vector PDF generator for the FT-891 Custom
 * Operator Manual (`OPERATOR_MANUAL.pdf`).
 *
 * Emits a valid PDF 1.4 document using standard Type 1 Helvetica / Courier
 * fonts and vector FT-891 front-panel control diagrams driven by the exact
 * same `MOD_GUIDES` and `FP_CONTROLS` definitions used on Mods and Web Flasher.
 *
 * Clean-room MIT implementation.
 */

import {
  PATCH_BY_ID,
  canonicalOrderPatchIds,
  groupCatalogByCategory,
} from "./catalog.js";
import {
  FP_CONTROLS,
  MOD_GUIDES,
  buildMasterPanelSpec,
  buildOperatorCheatSheet,
} from "./mod_previews.js";
import { patchEvidence } from "./patch_evidence.js";

const PAGE_W = 612; // US Letter width (8.5 in @ 72 pt/in)
const PAGE_H = 792; // US Letter height (11 in @ 72 pt/in)
const MARGIN = 44;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FOOTER_Y = 30;
const BOTTOM_LIMIT = 52;

// Palette (print-friendly, crisp on white paper and dark/light PDF viewers)
const C = Object.freeze({
  navy: [0.05, 0.1, 0.18],
  navyAlt: [0.09, 0.16, 0.27],
  slate: [0.12, 0.18, 0.28],
  text: [0.09, 0.13, 0.2],
  muted: [0.36, 0.43, 0.52],
  border: [0.8, 0.85, 0.9],
  borderDark: [0.22, 0.31, 0.43],
  panelBg: [0.96, 0.97, 0.99],
  white: [1, 1, 1],
  cyan: [0.01, 0.52, 0.72],
  cyanBright: [0.22, 0.74, 0.97],
  cyanTint: [0.92, 0.97, 1.0],
  amber: [0.76, 0.43, 0.02],
  amberBright: [0.96, 0.62, 0.04],
  amberTint: [1.0, 0.97, 0.91],
  emerald: [0.05, 0.56, 0.39],
  emeraldBright: [0.2, 0.83, 0.6],
  emeraldTint: [0.92, 0.99, 0.96],
  danger: [0.75, 0.16, 0.16],
  dangerTint: [1.0, 0.95, 0.95],
});

/**
 * Clean suggested download / print filename for the Custom Operator Manual.
 */
export function manualPdfFilename({ buildCode = "", buildDate = "", isStock = false } = {}) {
  const cleanCode = String(buildCode || "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "")
    .slice(0, 24);
  const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(buildDate || "").trim())
    ? String(buildDate).trim()
    : "";
  const parts = ["FT-891-Operator-Manual"];
  if (isStock && !cleanCode) parts.push("Stock");
  else if (cleanCode) parts.push(cleanCode);
  if (cleanDate) parts.push(cleanDate);
  return `${parts.join("-")}.pdf`;
}

/**
 * Transliterate Unicode punctuation into clean ASCII safe for standard PDF
 * Type 1 WinAnsiEncoding fonts without garbled glyphs.
 */
export function sanitizePdfText(input) {
  return String(input ?? "")
    .replace(/[ΩΩ]/g, " ohm")
    .replace(/\u2192/g, "->")
    .replace(/\u2190/g, "<-")
    .replace(/\u2191/g, "^")
    .replace(/\u2193/g, "v")
    .replace(/\u2197/g, "")
    .replace(/\u25b6|\u25ba/g, ">")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00b7/g, " - ")
    .replace(/\u00d7/g, "x")
    .replace(/\u00b1/g, "+/-")
    .replace(/\u2713|\u2714/g, "[OK]")
    .replace(/\u2264/g, "<=")
    .replace(/\u2265/g, ">=")
    .replace(/[^\x20-\x7e]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pdfEscape(str) {
  return sanitizePdfText(str)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function fmt(n) {
  return Number(n).toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
}

function approxCharWidth(ch, font) {
  if (font === "F3" || font === "F4") return 0.6;
  if ("ilI1.,:;|!' ".includes(ch)) return 0.28;
  if ("mwMW@#%&".includes(ch)) return 0.78;
  if (ch >= "A" && ch <= "Z") return 0.64;
  return 0.52;
}

function measureText(text, size, font = "F1") {
  const s = sanitizePdfText(text);
  let w = 0;
  for (let i = 0; i < s.length; i++) w += approxCharWidth(s[i], font);
  return w * size;
}

function wrapText(text, maxWidth, size, font = "F1") {
  const words = sanitizePdfText(text).split(" ").filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let cur = "";
  for (const word of words) {
    const candidate = cur ? cur + " " + word : word;
    if (measureText(candidate, size, font) <= maxWidth) {
      cur = candidate;
      continue;
    }
    if (cur) lines.push(cur);
    cur = "";
    // Explicit pack URLs can be wider than the entire printable page.
    // Break the token without adding hyphens or dropping URL characters.
    for (const ch of word) {
      if (cur && measureText(cur + ch, size, font) > maxWidth) {
        lines.push(cur);
        cur = "";
      }
      cur += ch;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function rgbFill([r, g, b]) {
  return `${fmt(r)} ${fmt(g)} ${fmt(b)} rg`;
}

function rgbStroke([r, g, b]) {
  return `${fmt(r)} ${fmt(g)} ${fmt(b)} RG`;
}

function circlePath(cx, cy, r) {
  const k = r * 0.55228475;
  return [
    `${fmt(cx + r)} ${fmt(cy)} m`,
    `${fmt(cx + r)} ${fmt(cy + k)} ${fmt(cx + k)} ${fmt(cy + r)} ${fmt(cx)} ${fmt(cy + r)} c`,
    `${fmt(cx - k)} ${fmt(cy + r)} ${fmt(cx - r)} ${fmt(cy + k)} ${fmt(cx - r)} ${fmt(cy)} c`,
    `${fmt(cx - r)} ${fmt(cy - k)} ${fmt(cx - k)} ${fmt(cy - r)} ${fmt(cx)} ${fmt(cy - r)} c`,
    `${fmt(cx + k)} ${fmt(cy - r)} ${fmt(cx + r)} ${fmt(cy - k)} ${fmt(cx + r)} ${fmt(cy)} c`,
  ].join("\n");
}

function roundedRectPath(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  const k = rr * 0.55228475;
  return [
    `${fmt(x + rr)} ${fmt(y)} m`,
    `${fmt(x + w - rr)} ${fmt(y)} l`,
    `${fmt(x + w - rr + k)} ${fmt(y)} ${fmt(x + w)} ${fmt(y + rr - k)} ${fmt(x + w)} ${fmt(y + rr)} c`,
    `${fmt(x + w)} ${fmt(y + h - rr)} l`,
    `${fmt(x + w)} ${fmt(y + h - rr + k)} ${fmt(x + w - rr + k)} ${fmt(y + h)} ${fmt(x + w - rr)} ${fmt(y + h)} c`,
    `${fmt(x + rr)} ${fmt(y + h)} l`,
    `${fmt(x + rr - k)} ${fmt(y + h)} ${fmt(x)} ${fmt(y + h - rr + k)} ${fmt(x)} ${fmt(y + h - rr)} c`,
    `${fmt(x)} ${fmt(y + rr)} l`,
    `${fmt(x)} ${fmt(y + rr - k)} ${fmt(x + rr - k)} ${fmt(y)} ${fmt(x + rr)} ${fmt(y)} c`,
  ].join("\n");
}

class PdfDoc {
  constructor() {
    this.pages = [];
    this.ops = [];
    this.y = PAGE_H - MARGIN;
    this.newPage();
  }

  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = PAGE_H - MARGIN;
  }

  ensureSpace(heightNeeded) {
    if (this.y - heightNeeded < BOTTOM_LIMIT) {
      this.newPage();
    }
  }

  push(...cmds) {
    this.ops.push(...cmds);
  }

  rect(x, yTop, w, h, { fill = null, stroke = null, lineWidth = 0.8, radius = 0 } = {}) {
    const y = yTop - h;
    const cmds = ["q"];
    if (lineWidth) cmds.push(`${fmt(lineWidth)} w`);
    if (fill) cmds.push(rgbFill(fill));
    if (stroke) cmds.push(rgbStroke(stroke));
    if (radius > 0) {
      cmds.push(roundedRectPath(x, y, w, h, radius));
    } else {
      cmds.push(`${fmt(x)} ${fmt(y)} ${fmt(w)} ${fmt(h)} re`);
    }
    cmds.push(fill && stroke ? "B" : fill ? "f" : "S", "Q");
    this.push(...cmds);
  }

  line(x1, y1, x2, y2, color = C.border, lineWidth = 0.7) {
    this.push(
      "q",
      `${fmt(lineWidth)} w`,
      rgbStroke(color),
      `${fmt(x1)} ${fmt(y1)} m ${fmt(x2)} ${fmt(y2)} l S`,
      "Q"
    );
  }

  circle(cx, cy, r, { fill = null, stroke = null, lineWidth = 0.8 } = {}) {
    const cmds = ["q"];
    if (lineWidth) cmds.push(`${fmt(lineWidth)} w`);
    if (fill) cmds.push(rgbFill(fill));
    if (stroke) cmds.push(rgbStroke(stroke));
    cmds.push(circlePath(cx, cy, r));
    cmds.push(fill && stroke ? "B" : fill ? "f" : "S", "Q");
    this.push(...cmds);
  }

  text(str, x, yBaseline, { size = 10, font = "F1", color = C.text, align = "left" } = {}) {
    const clean = sanitizePdfText(str);
    if (!clean) return;
    let tx = x;
    if (align === "center") tx = x - measureText(clean, size, font) / 2;
    else if (align === "right") tx = x - measureText(clean, size, font);
    this.push(
      "BT",
      rgbFill(color),
      `/${font} ${fmt(size)} Tf`,
      `${fmt(tx)} ${fmt(yBaseline)} Td`,
      `(${pdfEscape(clean)}) Tj`,
      "ET"
    );
  }

  /**
   * Render our clean-room FT-891 Front Panel control diagram directly as
   * crisp PDF vector paths inside `(x, yTop, w, h)` using `FP_CONTROLS`.
   */
  drawFrontPanel(spec, x, yTop, w) {
    const vbW = 380;
    const vbH = 180;
    const scale = w / vbW;
    const h = vbH * scale;
    const sx = (vx) => x + vx * scale;
    const sy = (vy) => yTop - vy * scale;

    // Dark radio faceplate backdrop
    this.rect(x, yTop, w, h, { fill: C.navy, stroke: C.borderDark, lineWidth: 0.9, radius: 7 });

    // Top-edge button strip
    this.rect(sx(48), sy(18), 248 * scale, 24 * scale, {
      fill: C.navyAlt,
      stroke: C.borderDark,
      lineWidth: 0.6,
      radius: 3,
    });

    // Front face bezel
    this.rect(sx(10), sy(46), 360 * scale, 120 * scale, {
      fill: [0.07, 0.13, 0.22],
      stroke: C.borderDark,
      lineWidth: 0.7,
      radius: 7,
    });

    // TX/BUSY LED
    this.rect(sx(70), sy(64), 4 * scale, 52 * scale, {
      fill: spec?.ledAccent ? C.amberBright : [0.22, 0.3, 0.42],
      radius: 1.5,
    });

    // LCD cavity
    const lcdHi = Boolean(spec?.lcdZone);
    this.rect(sx(82), sy(58), 192 * scale, 60 * scale, {
      fill: [0.03, 0.08, 0.14],
      stroke: lcdHi ? C.cyanBright : [0.18, 0.28, 0.4],
      lineWidth: lcdHi ? 1.1 : 0.7,
      radius: 4,
    });
    this.text("14.230.00", sx(178), sy(93), {
      size: Math.max(7, 15 * scale),
      font: "F4",
      color: [0.82, 0.93, 1.0],
      align: "center",
    });
    if (spec?.lcdLabel) {
      this.text(spec.lcdLabel, sx(178), sy(108), {
        size: Math.max(5.2, 7.6 * scale),
        font: "F4",
        color: C.emeraldBright,
        align: "center",
      });
    } else if (spec?.controls?.length) {
      this.text("USB  VFO-A", sx(90), sy(70), {
        size: Math.max(4.8, 7 * scale),
        font: "F3",
        color: [0.55, 0.72, 0.85],
      });
    } else {
      this.text("AUTOMATIC ON RADIO", sx(178), sy(108), {
        size: Math.max(5.2, 7.5 * scale),
        font: "F4",
        color: C.emeraldBright,
        align: "center",
      });
    }

    const activeMap = new Map((spec?.controls || []).map((c) => [c.id, c]));

    for (const [id, ctrl] of Object.entries(FP_CONTROLS)) {
      const hi = activeMap.get(id);
      const isHold = hi?.action === "hold";
      const accent = isHold ? C.amberBright : C.cyanBright;
      const fill = hi ? (isHold ? [0.42, 0.25, 0.04] : [0.06, 0.3, 0.44]) : [0.11, 0.18, 0.29];
      const stroke = hi ? accent : [0.27, 0.36, 0.48];
      const textCol = hi ? C.white : [0.64, 0.72, 0.82];

      if (ctrl.kind === "knob") {
        const cx = sx(ctrl.cx);
        const cy = sy(ctrl.cy);
        const r = ctrl.r * scale;
        this.circle(cx, cy, r, { fill, stroke, lineWidth: hi ? 1.3 : 0.7 });
        this.circle(cx, cy, r * 0.68, { stroke: hi ? accent : [0.2, 0.28, 0.39], lineWidth: 0.5 });
        this.text(ctrl.label, cx, cy - r - Math.max(5, 7 * scale), {
          size: Math.max(4.5, 6.8 * scale),
          font: hi ? "F4" : "F3",
          color: hi ? accent : [0.58, 0.67, 0.78],
          align: "center",
        });
      } else {
        this.rect(sx(ctrl.x), sy(ctrl.y), ctrl.w * scale, ctrl.h * scale, {
          fill,
          stroke,
          lineWidth: hi ? 1.2 : 0.6,
          radius: 2.2,
        });
        this.text(ctrl.label, sx(ctrl.x + ctrl.w / 2), sy(ctrl.y + ctrl.h * 0.68), {
          size: Math.max(4.6, (ctrl.kind === "top" ? 6.6 : 7.8) * scale),
          font: hi ? "F4" : "F3",
          color: textCol,
          align: "center",
        });
      }
    }

    return h;
  }

  addFooters(leftText) {
    const total = this.pages.length;
    for (let i = 0; i < total; i++) {
      this.ops = this.pages[i];
      this.line(MARGIN, FOOTER_Y + 12, PAGE_W - MARGIN, FOOTER_Y + 12, C.border, 0.6);
      this.text(leftText, MARGIN, FOOTER_Y, { size: 7.5, font: "F1", color: C.muted });
      this.text(`Page ${i + 1} of ${total}`, PAGE_W - MARGIN, FOOTER_Y, {
        size: 7.5,
        font: "F2",
        color: C.muted,
        align: "right",
      });
    }
  }

  toUint8Array({ title = "FT-891 Custom Operator Manual" } = {}) {
    // Objects:
    // 1: Catalog, 2: Pages, 3..6: Standard Type 1 fonts (Helvetica, Helvetica-Bold, Courier, Courier-Bold)
    // Then for each page: content stream obj, page obj; finally Info dict
    const objs = [];
    const addObj = (body) => {
      objs.push(body);
      return objs.length;
    };
    addObj(""); // 1: Catalog placeholder
    addObj(""); // 2: Pages placeholder
    const f1 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const f3 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>");
    const f4 = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>");

    const pageIds = [];
    for (const ops of this.pages) {
      const stream = ops.join("\n") + "\n";
      const byteLen = new TextEncoder().encode(stream).length;
      const contentId = addObj(`<< /Length ${byteLen} >>\nstream\n${stream}endstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
          `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R /F3 ${f3} 0 R /F4 ${f4} 0 R >> >> ` +
          `/Contents ${contentId} 0 R >>`
      );
      pageIds.push(pageId);
    }

    const infoId = addObj(
      `<< /Title (${pdfEscape(title)}) /Author (FT-891 Open Firmware) /Creator (ft891.n1rwj.com) >>`
    );

    objs[0] = "<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>";
    objs[1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] >>`;

    const chunks = [];
    const enc = new TextEncoder();
    let offset = 0;
    const pushStr = (s) => {
      const b = enc.encode(s);
      chunks.push(b);
      offset += b.length;
    };

    pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
    const offsets = [0];
    for (let i = 0; i < objs.length; i++) {
      offsets.push(offset);
      pushStr(`${i + 1} 0 obj\n${objs[i]}\nendobj\n`);
    }

    const xrefOffset = offset;
    pushStr(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`);
    for (let i = 1; i <= objs.length; i++) {
      pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
    }
    pushStr(
      `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
    );

    const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }
}

/**
 * Generate a complete, multi-page FT-891 Custom Operator Manual PDF (`Uint8Array`).
 * Works identically in browsers (for direct downloads & ZIP bundles) and in Node tests.
 */
export function buildOperatorManualPdf(
  modIds,
  {
    buildCode = "",
    buildDate = "",
    shareUrl = "",
    bundleKind = "selection", // "prepared" | "backup-only" | "selection"
    customPatchNames = [],
    customPatchesIncluded = false,
    unknownBits = [],
    embeddedBuildVersion = null,
    patchMetas = null,
    buildChanges = null,
    menuBusItems,
    menuBusEnabled,
  } = {}
) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  const sheet = buildOperatorCheatSheet(modIds, patchMetas, { menuBusItems, menuBusEnabled });
  const selectedMods = ordered.map((id) => PATCH_BY_ID[id]).filter(Boolean);
  const hasPatchMetas = Boolean(patchMetas && Object.keys(patchMetas).length > 0);
  const evidenceFor = (mod) =>
    hasPatchMetas ? patchEvidence(mod.id, patchMetas[mod.id]?.version) : mod;
  const customList = Array.isArray(customPatchNames) ? customPatchNames.filter(Boolean) : [];
  const unknownList = Array.isArray(unknownBits) ? unknownBits.filter((b) => b !== null && b !== undefined) : [];
  const hasCustom = Boolean(customPatchesIncluded || customList.length > 0);
  const hasUnknown = unknownList.length > 0;
  const isPartial = hasCustom || hasUnknown;
  const isPureStock = ordered.length === 0 && !isPartial;

  const boardSet = new Set();
  for (const mod of selectedMods) {
    for (const b of mod.boards || []) boardSet.add(String(b).toUpperCase());
  }
  const boardsText =
    boardSet.size > 0
      ? ["MAIN", "PANEL", "DSP"].filter((b) => boardSet.has(b)).join(" + ")
      : hasUnknown && hasCustom
        ? "Custom + unknown"
        : hasUnknown
          ? "Unrecognized bits"
          : hasCustom
            ? "Custom patches"
            : "Stock (no mods)";

  const doc = new PdfDoc();

  // ── Page 1: Cover Page ─────────────────────────────────────────────────────
  const bannerH = 128;
  doc.rect(MARGIN, doc.y, CONTENT_W, bannerH, { fill: C.navy, radius: 10 });
  doc.rect(MARGIN, doc.y, CONTENT_W, 6, { fill: C.cyanBright, radius: 3 });

  doc.text("FT-891 OPEN FIRMWARE", MARGIN + 22, doc.y - 28, {
    size: 8.5,
    font: "F4",
    color: C.cyanBright,
  });
  doc.text("ft891.n1rwj.com", PAGE_W - MARGIN - 22, doc.y - 28, {
    size: 8.5,
    font: "F3",
    color: [0.64, 0.78, 0.9],
    align: "right",
  });
  doc.text("FT-891 Custom Operator Manual", MARGIN + 22, doc.y - 62, {
    size: 24,
    font: "F2",
    color: C.white,
  });
  doc.text(
    "Front-panel controls, setup steps, and quick reference tailored to your firmware pack.",
    MARGIN + 22,
    doc.y - 84,
    { size: 10.5, font: "F1", color: [0.78, 0.85, 0.93] }
  );
  const partialBits = [];
  if (hasCustom) {
    partialBits.push(customList.length ? `${customList.length} custom patch(es)` : "custom patches");
  }
  if (hasUnknown) {
    partialBits.push(`unrecognized bit(s) [${unknownList.join(", ")}]`);
  }
  const subtitleNote =
    bundleKind === "backup-only"
      ? "Backup-only archive - reflects your web picker selection (no modified firmware included)."
      : isPureStock
        ? "Stock Yaesu FT-891 firmware - all front-panel controls and menus behave stock."
        : ordered.length === 0 && isPartial
          ? `Includes ${partialBits.join(" and ")} - behavior is not documented in this catalog reference.`
          : `${ordered.length} ${ordered.length === 1 ? "mod" : "mods"} included` +
            (isPartial ? ` + ${partialBits.join(" + ")} (partial reference)` : "") +
            " - keep with your station notes and radio backup.";
  doc.text(subtitleNote, MARGIN + 22, doc.y - 106, {
    size: 9,
    font: "F3",
    color: isPartial ? C.amberBright : C.emeraldBright,
  });

  doc.y -= bannerH + 18;

  // Build metadata 4-column spec bar
  const specH = 54;
  const colW = CONTENT_W / 4;
  doc.rect(MARGIN, doc.y, CONTENT_W, specH, {
    fill: C.panelBg,
    stroke: C.border,
    lineWidth: 0.9,
    radius: 7,
  });
  const codeDisplay = isPureStock ? "V01-10 (Stock)" : buildCode || "Selection only";
  const includedLabel =
    ordered.length > 0
      ? hasUnknown
        ? `${ordered.length} + partial`
        : hasCustom
          ? `${ordered.length} + custom`
          : `${ordered.length} catalog`
      : hasUnknown
        ? "Unrecognized"
        : hasCustom
          ? "Custom only"
          : "Stock (0)";
  const metaCols = [
    ["BUILD DATE", buildDate || "Unspecified"],
    ["MENU 18-01 CODE", codeDisplay],
    ["INCLUDED MODS", includedLabel],
    ["BOARDS TOUCHED", boardsText],
  ];
  for (let i = 0; i < metaCols.length; i++) {
    const cx = MARGIN + i * colW;
    if (i > 0) doc.line(cx, doc.y - 10, cx, doc.y - specH + 10, C.border, 0.6);
    doc.text(metaCols[i][0], cx + 12, doc.y - 18, { size: 7, font: "F4", color: C.muted });
    doc.text(metaCols[i][1], cx + 12, doc.y - 36, {
      size: 10.5,
      font: i === 1 ? "F4" : "F2",
      color: i === 1 ? C.cyan : C.text,
    });
  }
  doc.y -= specH + 18;

  // Safety & hardware warnings box on cover (if any)
  if (sheet.warnings.length > 0) {
    const warnLines = [];
    for (const w of sheet.warnings) {
      const wrapped = wrapText(`${w.modName}: ${w.text}`, CONTENT_W - 28, 8.8, "F1");
      warnLines.push(...wrapped);
    }
    const boxH = 26 + warnLines.length * 12.5 + 8;
    doc.rect(MARGIN, doc.y, CONTENT_W, boxH, {
      fill: C.amberTint,
      stroke: C.amberBright,
      lineWidth: 1,
      radius: 6,
    });
    doc.text("SAFETY & HARDWARE NOTICES", MARGIN + 14, doc.y - 17, {
      size: 8.5,
      font: "F4",
      color: C.amber,
    });
    let wy = doc.y - 32;
    for (const ln of warnLines) {
      doc.text(ln, MARGIN + 14, wy, { size: 8.8, font: "F1", color: C.text });
      wy -= 12.5;
    }
    doc.y -= boxH + 16;
  }

  // Notice when the code predates changes covered by the current manual.
  const laterChanges = Array.isArray(buildChanges?.later) ? buildChanges.later : [];
  const sameDayChanges = Array.isArray(buildChanges?.sameDay) ? buildChanges.sameDay : [];
  if (laterChanges.length > 0 || sameDayChanges.length > 0) {
    const noticeLines = [];
    const codeLabel = buildChanges?.buildCode || buildCode || "this build";
    const dateLabel = buildChanges?.buildDate || buildDate || "";
    const buildPoint = buildChanges?.revision ? `distribution ${buildChanges.revision}` : dateLabel;
    const intro =
      laterChanges.length > 0
        ? `This manual reflects current firmware. Build ${codeLabel}${buildPoint ? ` (${buildPoint})` : ""} predates ${laterChanges.length} later ${laterChanges.length === 1 ? "update" : "updates"} to these mods` +
          (sameDayChanges.length > 0 ? ` (+ ${sameDayChanges.length} on ${dateLabel}).` : ".")
        : `This manual reflects current firmware. ${sameDayChanges.length} ${sameDayChanges.length === 1 ? "update" : "updates"} to these mods landed on your build date (${dateLabel}); build code ${codeLabel} cannot confirm whether they were included.`;
    noticeLines.push(...wrapText(intro, CONTENT_W - 28, 8.6, "F2"));

    const shownItems = (laterChanges.length > 0 ? laterChanges : sameDayChanges).slice(0, 4);
    for (const item of shownItems) {
      const dateBit = item.date && item.date !== dateLabel ? ` (${item.date})` : "";
      noticeLines.push(
        ...wrapText(`- ${item.modTitle}${dateBit}: ${item.summary}`, CONTENT_W - 28, 8.3, "F1")
      );
    }
    const remaining = (laterChanges.length > 0 ? laterChanges.length : sameDayChanges.length) - shownItems.length;
    if (remaining > 0) {
      noticeLines.push(`...and ${remaining} more ${remaining === 1 ? "update" : "updates"}.`);
    }
    noticeLines.push(
      ...wrapText(
        `For exact build-time instructions, see OPERATOR_MANUAL.pdf in your backup ZIP or ft891.n1rwj.com/decoder.html?code=${codeLabel}.`,
        CONTENT_W - 28,
        8.2,
        "F3"
      )
    );

    const boxH = 26 + noticeLines.length * 11.8 + 8;
    doc.ensureSpace(boxH + 12);
    doc.rect(MARGIN, doc.y, CONTENT_W, boxH, {
      fill: C.amberTint,
      stroke: C.amberBright,
      lineWidth: 1,
      radius: 6,
    });
    doc.text("BUILD-DATE NOTICE (CURRENT MANUAL)", MARGIN + 14, doc.y - 17, {
      size: 8.5,
      font: "F4",
      color: C.amber,
    });
    let ny = doc.y - 31;
    for (const ln of noticeLines) {
      doc.text(ln, MARGIN + 14, ny, { size: 8.4, font: "F1", color: C.text });
      ny -= 11.8;
    }
    doc.y -= boxH + 16;
  }

  // Included Mods Table of Contents on Cover Page
  doc.text("INCLUDED MODS & CONTENTS", MARGIN, doc.y - 4, {
    size: 9,
    font: "F4",
    color: C.cyan,
  });
  doc.line(MARGIN, doc.y - 10, PAGE_W - MARGIN, doc.y - 10, C.border, 0.8);
  doc.y -= 22;

  if (selectedMods.length === 0) {
    const emptyParts = [];
    if (hasUnknown) {
      emptyParts.push(
        `This build code sets unrecognized catalog bit(s) [${unknownList.join(", ")}] from a newer catalog that are not documented in this reference.`
      );
    }
    if (customList.length > 0) {
      emptyParts.push(
        `Local custom patches (${customList.join(", ")}) are not documented in this catalog guide.`
      );
    } else if (hasCustom) {
      emptyParts.push(
        "Custom patches are flagged in this build code; custom patch files are not included in links and are not documented in this catalog guide."
      );
    }
    const msg =
      emptyParts.length > 0
        ? `${emptyParts.join(" ")} Controls, meters, or menus may differ from stock firmware.`
        : "No catalog modifications selected. All radio controls, meters, and menus operate identically to stock Yaesu V01-10 / V01-01 firmware.";
    for (const ln of wrapText(msg, CONTENT_W, 10, "F1")) {
      doc.text(ln, MARGIN, doc.y, { size: 10, font: "F1", color: isPartial ? C.amber : C.text });
      doc.y -= 14;
    }
    doc.y -= 10;
  } else {
    for (let i = 0; i < selectedMods.length; i++) {
      const mod = selectedMods[i];
      const guide = MOD_GUIDES[mod.id];
      const ev = evidenceFor(mod);
      const showStatusTag = ev.status !== "bench" && ev.status !== "reported";
      const sumLines = wrapText(mod.summary, CONTENT_W - 24, 8.6, "F1");
      const rowH = 14 + sumLines.length * 11 + 5;
      doc.ensureSpace(rowH + 12);

      // Numbered bullet dot
      doc.text(`${i + 1}.`, MARGIN, doc.y, { size: 9.5, font: "F4", color: C.cyan });
      doc.text(mod.name, MARGIN + 20, doc.y, { size: 10, font: "F2", color: C.text });
      const rightTag = [
        guide?.mode === "always-on" ? "Always on" : guide?.mode === "setup-and-use" ? "Customizable" : "Shortcut",
        showStatusTag ? ev.statusLabel : "",
      ]
        .filter(Boolean)
        .join(" - ");
      doc.text(rightTag, PAGE_W - MARGIN, doc.y, {
        size: 8,
        font: "F3",
        color: showStatusTag ? (ev.status === "untested" || ev.status === "issue" ? C.danger : C.amber) : C.muted,
        align: "right",
      });
      doc.y -= 12.5;
      for (const ln of sumLines) {
        doc.text(ln, MARGIN + 20, doc.y, { size: 8.6, font: "F1", color: C.muted });
        doc.y -= 11;
      }
      doc.y -= 5;
    }
    if (isPartial) {
      const notices = [];
      if (hasCustom) {
        notices.push(
          customList.length > 0
            ? `+ Custom patches included (${customList.join(", ")}) - not documented in this catalog reference.`
            : "+ Custom patch(es) flagged in this build code - not included in links and not documented in this catalog reference."
        );
      }
      if (hasUnknown) {
        notices.push(
          `+ Unrecognized catalog bit(s) [${unknownList.join(", ")}] from a newer catalog - this reference is partial.`
        );
      }
      for (const notice of notices) {
        const lines = wrapText(notice, CONTENT_W, 8.8, "F2");
        doc.ensureSpace(lines.length * 12 + 12);
        for (const ln of lines) {
          doc.text(ln, MARGIN, doc.y, { size: 8.8, font: "F2", color: C.amber });
          doc.y -= 12;
        }
        doc.y -= 4;
      }
    }
  }

  // Quick-Start Legend box near bottom of cover page
  const holdTime = ordered.includes("key-bus") ? "~2 s" : "~1 s";
  const legendItems = [
    `[F] Key Timing: Quick tap opens F-LIST. Hold [F] (${holdTime}) opens the numbered Menu.` +
      (ordered.includes("key-bus") ? " A short hold previews installed Shift bindings, if any." : ""),
    "Front-Panel Diagram Key: Amber = hold modifier key; Blue/Cyan = tap, push or turn; Green = active display/behavior.",
    embeddedBuildVersion === false
      ? "Version Check: This build has no patched MAIN build code. Verify board SHA-256 digests in manifest.json."
      : `Version Check: Hold [F] (${holdTime}) -> Menu 18-01 MAIN` +
        (buildCode && !isPureStock ? ` (expected: ${buildCode})` : "") +
        ", or send CAT VS; over Enhanced USB and decode at ft891.n1rwj.com/decoder.html.",
  ];
  const legendWrapped = legendItems.flatMap((item) => wrapText(`- ${item}`, CONTENT_W - 28, 8.3, "F1"));
  const legendH = 26 + legendWrapped.length * 11.5 + 8;
  doc.ensureSpace(legendH + 8);
  const legendTop = Math.min(doc.y - 6, BOTTOM_LIMIT + legendH + 8);
  doc.rect(MARGIN, legendTop, CONTENT_W, legendH, {
    fill: C.panelBg,
    stroke: C.border,
    lineWidth: 0.9,
    radius: 7,
  });
  doc.text("QUICK-START LEGEND & BUILD VERIFICATION", MARGIN + 14, legendTop - 16, {
    size: 8,
    font: "F4",
    color: C.slate,
  });
  let ly = legendTop - 30;
  for (const ln of legendWrapped) {
    doc.text(ln, MARGIN + 14, ly, { size: 8.3, font: "F1", color: C.text });
    ly -= 11.5;
  }

  // ── Page 2: Front-Panel Control Map & Quick-Reference Table ────────────────
  if (selectedMods.length > 0) {
    doc.newPage();

    doc.text("AT A GLANCE", MARGIN, doc.y - 2, { size: 8.5, font: "F4", color: C.cyan });
    doc.text("Front-Panel Control Map & Quick Reference", MARGIN, doc.y - 20, {
      size: 16,
      font: "F2",
      color: C.text,
    });
    doc.text(
      "Amber = hold, blue = tap, push or turn. Tap F for F-LIST pages even when F is also a hold modifier.",
      MARGIN,
      doc.y - 34,
      { size: 9, font: "F1", color: C.muted }
    );
    doc.y -= 48;

    const masterSpec = buildMasterPanelSpec(ordered);
    const mapW = 390;
    const mapX = MARGIN + (CONTENT_W - mapW) / 2;
    const mapH = doc.drawFrontPanel(masterSpec, mapX, doc.y, mapW);
    doc.y -= mapH + 22;

    doc.text("QUICK-REFERENCE SHORTCUTS", MARGIN, doc.y, {
      size: 9,
      font: "F4",
      color: C.cyan,
    });
    doc.line(MARGIN, doc.y - 6, PAGE_W - MARGIN, doc.y - 6, C.border, 0.8);
    doc.y -= 18;

    const keyColW = 165;
    const modColW = 115;
    const descColW = CONTENT_W - keyColW - modColW - 16;

    for (const mod of selectedMods) {
      const guide = MOD_GUIDES[mod.id];
      const primary = guide?.use?.[0];
      if (!primary) continue;
      const kLines = wrapText(primary.keys, keyColW - 10, 8.2, "F4");
      const dLines = wrapText(primary.text, descColW, 8.4, "F1");
      const rowH = Math.max(kLines.length, dLines.length) * 11 + 10;
      doc.ensureSpace(rowH + 6);

      doc.rect(MARGIN, doc.y + 4, CONTENT_W, rowH, {
        fill: C.panelBg,
        stroke: C.border,
        lineWidth: 0.5,
        radius: 4,
      });
      let ky = doc.y - 7;
      for (const kl of kLines) {
        doc.text(kl, MARGIN + 8, ky, { size: 8.2, font: "F4", color: C.amber });
        ky -= 11;
      }
      doc.text(mod.shortName, MARGIN + keyColW + 4, doc.y - 7, {
        size: 8.5,
        font: "F2",
        color: C.text,
      });
      let dy = doc.y - 7;
      for (const dl of dLines) {
        doc.text(dl, MARGIN + keyColW + modColW + 10, dy, {
          size: 8.4,
          font: "F1",
          color: C.text,
        });
        dy -= 11;
      }
      doc.y -= rowH + 5;
    }

    // ── Pages 3+: Per-Mod Operating Guides ───────────────────────────────────
    doc.newPage();
    doc.text("OPERATING GUIDES", MARGIN, doc.y - 2, { size: 8.5, font: "F4", color: C.cyan });
    doc.text("Per-Mod Controls & Setup Instructions", MARGIN, doc.y - 20, {
      size: 16,
      font: "F2",
      color: C.text,
    });
    doc.y -= 34;

    for (const group of groupCatalogByCategory(selectedMods)) {
      doc.ensureSpace(120);
      doc.text(group.category.toUpperCase(), MARGIN, doc.y, {
        size: 9.5,
        font: "F4",
        color: C.cyan,
      });
      doc.line(MARGIN, doc.y - 5, PAGE_W - MARGIN, doc.y - 5, C.cyan, 0.9);
      doc.y -= 18;

      for (const mod of group.items) {
        const guide = MOD_GUIDES[mod.id];
        if (!guide) continue;

        // Pre-measure card height so we never awkwardly orphan headers across pages
        const miniW = 166;
        const miniH = Math.round((180 / 380) * miniW);
        const rightW = CONTENT_W - miniW - 36;
        const measureSection = (heading, items) => {
          if (!items?.length) return 0;
          let h = 14;
          for (const it of items) {
            const lines = wrapText(`${it.keys}: ${it.text}`, rightW - 8, 8.4, "F1");
            h += lines.length * 11 + 4;
          }
          return h + 4;
        };
        const useH = measureSection("HOW TO USE", guide.use);
        const setupH = measureSection("HOW TO SET UP", guide.setup);
        const tipsH = (guide.tips || []).reduce(
          (acc, t) => acc + wrapText(`Tip: ${t}`, rightW - 8, 8, "F1").length * 10.5 + 3,
          guide.tips?.length ? 6 : 0
        );
        const bodyH = Math.max(miniH + 14, useH + setupH + tipsH);
        const cardH = 38 + bodyH + 12;

        doc.ensureSpace(cardH + 10);

        const cardTop = doc.y;
        doc.rect(MARGIN, cardTop, CONTENT_W, cardH, {
          fill: C.white,
          stroke: C.border,
          lineWidth: 0.85,
          radius: 7,
        });

        // Header bar inside card
        doc.rect(MARGIN, cardTop, CONTENT_W, 30, {
          fill: C.panelBg,
          stroke: C.border,
          lineWidth: 0.6,
          radius: 7,
        });
        doc.text(mod.name, MARGIN + 12, cardTop - 18, {
          size: 11,
          font: "F2",
          color: C.text,
        });
        const ev = evidenceFor(mod);
        const badgeBits = [guide.modeBadge];
        if (ev.status !== "bench" && ev.status !== "reported") {
          badgeBits.push(ev.statusLabel);
        }
        doc.text(badgeBits.join(" - "), PAGE_W - MARGIN - 12, cardTop - 18, {
          size: 7.8,
          font: "F4",
          color: ev.status === "untested" || ev.status === "issue" ? C.danger : ev.status === "cpu" || ev.status === "partial" ? C.amber : C.emerald,
          align: "right",
        });

        // Mini front-panel vector diagram on left
        const bodyTop = cardTop - 40;
        if (guide.panel) {
          doc.drawFrontPanel(guide.panel, MARGIN + 12, bodyTop, miniW);
        }

        // Structured Use / Setup / Tips on right
        const rx = MARGIN + miniW + 24;
        let ry = bodyTop - 6;

        const drawSection = (label, items, numbered = false) => {
          if (!items?.length) return;
          doc.text(label, rx, ry, { size: 7.8, font: "F4", color: C.cyan });
          ry -= 12;
          for (let idx = 0; idx < items.length; idx++) {
            const it = items[idx];
            const prefix = numbered ? `${idx + 1}. ` : "- ";
            const lines = wrapText(`${prefix}${it.keys}: ${it.text}`, rightW - 4, 8.4, "F1");
            for (let li = 0; li < lines.length; li++) {
              doc.text(lines[li], rx + (li === 0 ? 0 : 8), ry, {
                size: 8.4,
                font: "F1",
                color: C.text,
              });
              ry -= 11;
            }
            ry -= 3;
          }
          ry -= 4;
        };

        drawSection("HOW TO USE", guide.use, false);
        drawSection("HOW TO SET UP & CUSTOMIZE", guide.setup, true);

        if (guide.tips?.length) {
          for (const tip of guide.tips) {
            const lines = wrapText(`Note: ${tip}`, rightW - 4, 8, "F1");
            for (const ln of lines) {
              doc.text(ln, rx, ry, { size: 8, font: "F1", color: C.muted });
              ry -= 10.5;
            }
            ry -= 2;
          }
        }

        doc.y = cardTop - cardH - 12;
      }
    }

    // Group 19 (MODS) Menu Bus Reference when active for this build
    if (Array.isArray(sheet.menuBusItems) && sheet.menuBusItems.length > 0) {
      doc.ensureSpace(64);
      doc.text("GROUP 19 (MODS) MENUS & CAT EX19XX", MARGIN, doc.y, {
        size: 10.5,
        font: "F2",
        color: C.navy,
      });
      doc.y -= 6;
      doc.line(MARGIN, doc.y, PAGE_W - MARGIN, doc.y, C.cyan, 1.2);
      doc.y -= 13;

      for (const item of sheet.menuBusItems) {
        const header = `${item.menu} ${item.title} (${item.cat}) [${item.modName}]`;
        const valLines = wrapText(`Values: ${item.valueText} | CAT: ${item.catSyntax}`, CONTENT_W - 12, 8.2, "F3");
        const sumLines = wrapText(item.summary, CONTENT_W - 12, 8.4, "F1");
        const blockH = 14 + valLines.length * 10.5 + sumLines.length * 11 + 8;
        doc.ensureSpace(blockH);
        doc.text(header, MARGIN, doc.y, { size: 8.8, font: "F2", color: C.navy });
        doc.y -= 12;
        for (const ln of valLines) {
          doc.text(ln, MARGIN + 10, doc.y, { size: 8.2, font: "F3", color: C.muted });
          doc.y -= 10.5;
        }
        for (const ln of sumLines) {
          doc.text(ln, MARGIN + 10, doc.y, { size: 8.4, font: "F1", color: C.text });
          doc.y -= 11;
        }
        doc.y -= 6;
      }
    }

    // Share link note at end if provided
    if (shareUrl) {
      const urlLines = wrapText(`Pack Link: ${shareUrl}`, CONTENT_W, 7.8, "F3");
      doc.ensureSpace(urlLines.length * 11 + 14);
      for (const ln of urlLines) {
        doc.text(ln, MARGIN, doc.y, { size: 7.8, font: "F3", color: C.muted });
        doc.y -= 11;
      }
    }
  }

  const footerBits = ["FT-891 Custom Operator Manual"];
  if (buildCode && !isPureStock) footerBits.push(buildCode);
  if (buildDate) footerBits.push(buildDate);
  footerBits.push("ft891.n1rwj.com");
  doc.addFooters(footerBits.join(" - "));

  const docTitleParts = ["FT-891 Operator Manual"];
  if (!isPureStock) {
    docTitleParts.push(
      buildCode || (ordered.length ? `${ordered.length} mods` : hasUnknown ? "Partial Build" : "Custom Build")
    );
  } else {
    docTitleParts.push("Stock V01-10");
  }
  if (buildDate) docTitleParts.push(buildDate);

  return doc.toUint8Array({ title: docTitleParts.join(" - ") });
}
