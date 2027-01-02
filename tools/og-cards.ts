// Build-time 1200x630 OpenGraph PNG card generator for FT-891 Open Firmware.
// Renders deterministic SVG -> PNG cards using @resvg/resvg-js and vendored
// SIL OFL fonts (zero system font dependence, zero network calls).

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import {
  PATCH_CATALOG,
  RECOMMENDED_PATCH_IDS,
  isPlumbingPatch,
} from "../site/web/catalog.js";
import { hasModAudioDemo } from "../site/web/mod_audio_demo.js";
import { patchEvidence } from "../site/web/patch_evidence.js";
import { loadModGuides } from "./build-mod-guides.ts";
import { loadMenuBusItems } from "./menu-bus-items.ts";
import type { PublicChangelogDataset, PublicChangelogEntry } from "./public-changelog.ts";

export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;
export const OG_RENDERER_VERSION = "og-v1";

const repoRoot = resolve(import.meta.dirname, "..");
export const OG_FONTS_DIR = join(repoRoot, "tools/og-fonts");
export const OG_FONT_FILES = [
  join(OG_FONTS_DIR, "SpaceGrotesk-Regular.ttf"),
  join(OG_FONTS_DIR, "SpaceGrotesk-Bold.ttf"),
  join(OG_FONTS_DIR, "JetBrainsMono-Regular.ttf"),
  join(OG_FONTS_DIR, "JetBrainsMono-Bold.ttf"),
] as const;

export interface OgManifestEntry {
  path: string;
  urlPath: string;
  sha256: string;
  hash8: string;
  width: number;
  height: number;
}

export type OgManifest = Record<string, OgManifestEntry>;

export interface StagedModRecord {
  id: string;
  name: string;
  shortName: string;
  category: string;
  summary: string;
  stock: string;
  solution: string;
  author: string;
  repo: string;
  version: string;
  boards: string[];
  inRecommended: boolean;
  internal: boolean;
  simulatable: boolean;
  supersededBy?: string;
  status: string;
  statusLabel: string;
  hasAudioDemo: boolean;
  ogImage: string;
  ogImageAlt: string;
  title: string;
  description: string;
  socialTitle: string;
  socialDescription: string;
}

interface CatalogMod {
  id: string;
  name: string;
  shortName: string;
  category: string;
  summary: string;
  stock: string;
  solution: string;
  author: string;
  repo: string;
  version: string;
  boards: readonly string[];
  inRecommended?: boolean;
  internal?: boolean;
  simulatable?: boolean;
  supersededBy?: string;
  status?: string;
  statusLabel?: string;
}

// ── XML / SVG helpers & deterministic text wrapping ──────────────────────────

export function escapeXml(value: string): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Character-width-aware width estimator calibrated for Space Grotesk and
// JetBrains Mono so wrapping and pill widths stay deterministic without a DOM.
export function estimateTextWidth(text: string, fontSize: number, mono = false, bold = false): number {
  if (!text) return 0;
  if (mono) return text.length * fontSize * 0.62;
  let width = 0;
  for (const ch of text) {
    if (ch === " ") width += 0.29;
    else if ("ilI1.,:;|!'’`·".includes(ch)) width += 0.34;
    else if ("fjrt()[]{}-–/\\".includes(ch)) width += 0.43;
    else if ("MW@%&#—…".includes(ch)) width += 0.94;
    else if (ch >= "A" && ch <= "Z") width += 0.72;
    else if (ch >= "0" && ch <= "9") width += 0.62;
    else width += 0.62;
  }
  return width * fontSize * (bold ? 1.07 : 1.0);
}

export function clampLine(text: string, maxWidth: number, fontSize: number, mono = false, bold = false): string {
  const clean = text.trim();
  if (estimateTextWidth(clean, fontSize, mono, bold) <= maxWidth) return clean;
  const ellipsis = "…";
  const ellipsisW = estimateTextWidth(ellipsis, fontSize, mono, bold);
  let out = "";
  for (const ch of clean) {
    if (estimateTextWidth(out + ch, fontSize, mono, bold) + ellipsisW > maxWidth) break;
    out += ch;
  }
  const lastSpace = out.lastIndexOf(" ");
  if (lastSpace > Math.floor(out.length * 0.55) && !/^\s/.test(clean.slice(out.length))) {
    out = out.slice(0, lastSpace);
  }
  return out.replace(/[\s,.;:–—-]+$/, "") + ellipsis;
}

export function wrapText(
  text: string,
  maxWidth: number,
  fontSize: number,
  maxLines: number,
  mono = false,
  bold = false,
): { lines: string[]; truncated: boolean } {
  const words = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { lines: [], truncated: false };

  const lines: string[] = [];
  let current = "";
  let idx = 0;

  while (idx < words.length) {
    const word = words[idx]!;
    const candidate = current ? `${current} ${word}` : word;
    if (estimateTextWidth(candidate, fontSize, mono, bold) <= maxWidth) {
      current = candidate;
      idx += 1;
      continue;
    }
    if (!current) {
      // Single long token wider than maxWidth.
      lines.push(clampLine(word, maxWidth, fontSize, mono, bold));
      idx += 1;
      if (lines.length === maxLines) {
        return { lines, truncated: idx < words.length };
      }
      continue;
    }
    if (lines.length + 1 >= maxLines) {
      const rest = [current, ...words.slice(idx)].join(" ");
      lines.push(clampLine(rest, maxWidth, fontSize, mono, bold));
      return { lines, truncated: true };
    }
    lines.push(current);
    current = "";
  }

  if (current) lines.push(current);
  return { lines, truncated: false };
}

function fitTitle(
  text: string,
  maxWidth: number,
  sizes: readonly number[] = [40, 34, 29],
  maxLines = 2,
): { fontSize: number; lines: string[] } {
  for (const fontSize of sizes) {
    const wrapped = wrapText(text, maxWidth, fontSize, maxLines, false, true);
    if (!wrapped.truncated) {
      return { fontSize, lines: wrapped.lines };
    }
  }
  const smallest = sizes.at(-1) ?? 29;
  return {
    fontSize: smallest,
    lines: wrapText(text, maxWidth, smallest, maxLines, false, true).lines,
  };
}

// ── Virtual DOM shim for reusing site/web/mod_previews.js directly ──────────

class VirtualSvgNode {
  readonly tag: string;
  readonly attrs = new Map<string, string>();
  readonly children: VirtualSvgNode[] = [];
  textContent = "";

  constructor(tag: string) {
    this.tag = tag;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  set className(value: string) {
    this.setAttribute("class", value);
  }

  set src(value: string) {
    this.setAttribute("src", value);
  }

  set alt(value: string) {
    this.setAttribute("alt", value);
  }

  set width(value: number | string) {
    this.setAttribute("width", String(value));
  }

  set height(value: number | string) {
    this.setAttribute("height", String(value));
  }

  appendChild(child: VirtualSvgNode): VirtualSvgNode {
    this.children.push(child);
    return child;
  }

  serialize(): string {
    const attrParts: string[] = [];
    for (const [k, v] of this.attrs.entries()) {
      attrParts.push(`${k}="${escapeXml(v)}"`);
    }
    const open = attrParts.length ? `<${this.tag} ${attrParts.join(" ")}>` : `<${this.tag}>`;
    if (!this.children.length && !this.textContent) {
      return attrParts.length ? `<${this.tag} ${attrParts.join(" ")}/>` : `<${this.tag}/>`;
    }
    const inner = this.children.map(c => c.serialize()).join("") + escapeXml(this.textContent);
    return `${open}${inner}</${this.tag}>`;
  }
}

const virtualDoc = {
  createElement(tag: string) {
    return new VirtualSvgNode(tag);
  },
  createElementNS(_ns: string, tag: string) {
    return new VirtualSvgNode(tag);
  },
};

let cachedSwrSweepInner: string | null = null;
function loadSwrSweepInner(swrSvgPath = join(repoRoot, "site/web/swr-sweep.svg")): string {
  if (cachedSwrSweepInner === null) {
    const raw = readFileSync(swrSvgPath, "utf8");
    const match = raw.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
    if (!match) throw new Error(`Invalid SWR sweep SVG: ${swrSvgPath}`);
    cachedSwrSweepInner = match[1]!
      .replaceAll('font-family="monospace"', 'font-family="JetBrains Mono"')
      .replaceAll('font-weight="bold"', 'font-weight="700"');
  }
  return cachedSwrSweepInner;
}

type RenderSingleLcdFn = (
  doc: unknown,
  scene: Record<string, unknown>,
  titleLabel: string,
  isPatched: boolean,
) => VirtualSvgNode;

type ModPreviewSpec = {
  stock: Record<string, unknown>;
  patched: Record<string, unknown>;
  patchedLabel?: string;
};

let cachedPreviewSpecs: Record<string, ModPreviewSpec> | null = null;
function getPreviewSpecs(): Record<string, ModPreviewSpec> {
  if (cachedPreviewSpecs === null) {
    cachedPreviewSpecs = loadModGuides().previews as Record<string, ModPreviewSpec>;
  }
  return cachedPreviewSpecs;
}

let cachedRenderSingleLcd: RenderSingleLcdFn | null = null;
export async function loadLcdRenderer(): Promise<RenderSingleLcdFn> {
  if (cachedRenderSingleLcd === null) {
    const modUrl = new URL("../site/web/mod_previews.js", import.meta.url).href;
    const mod = await import(modUrl) as { renderSingleLcdSvg: RenderSingleLcdFn };
    cachedRenderSingleLcd = mod.renderSingleLcdSvg;
  }
  return cachedRenderSingleLcd;
}

function requireLcdRenderer(renderer?: RenderSingleLcdFn): RenderSingleLcdFn {
  const fn = renderer ?? cachedRenderSingleLcd;
  if (!fn) {
    throw new Error("LCD renderer not loaded; call await loadLcdRenderer() before rendering OG cards.");
  }
  return fn;
}

export function renderEmbeddedLcdSvg(
  scene: Record<string, unknown>,
  titleLabel: string,
  isPatched: boolean,
  box: { x: number; y: number; width: number; height: number },
  uid: string,
  lcdRenderer?: RenderSingleLcdFn,
): string {
  if (scene.swrSweep) {
    const inner = loadSwrSweepInner()
      .replaceAll('id="trace"', `id="trace-${uid}"`)
      .replaceAll('href="#trace"', `href="#trace-${uid}"`);
    return `<svg x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" viewBox="0 0 320 112">${inner}</svg>`;
  }
  const renderSingleLcdSvg = requireLcdRenderer(lcdRenderer);
  const node = renderSingleLcdSvg(virtualDoc, scene, titleLabel, isPatched);
  node.setAttribute("x", String(box.x));
  node.setAttribute("y", String(box.y));
  node.setAttribute("width", String(box.width));
  node.setAttribute("height", String(box.height));
  return node.serialize();
}

// ── Shared Chrome & Pill Primitives ──────────────────────────────────────────

interface PillSpec {
  label: string;
  fg: string;
  bg: string;
  stroke: string;
  mono?: boolean;
  dotColor?: string;
  playIcon?: boolean;
  bold?: boolean;
}

function measurePill(pill: PillSpec, fontSize = 13.5): number {
  const padX = 16;
  const iconW = pill.playIcon ? 17 : pill.dotColor ? 15 : 0;
  const isBold = pill.bold !== false;
  return Math.ceil(padX * 2 + iconW + estimateTextWidth(pill.label, fontSize, Boolean(pill.mono), isBold));
}

function renderPill(pill: PillSpec, x: number, y: number, height = 30, fontSize = 13.5): { svg: string; width: number } {
  const width = measurePill(pill, fontSize);
  const cy = y + height / 2;
  const parts: string[] = [
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${Math.round(height / 2)}" fill="${pill.bg}" stroke="${pill.stroke}" stroke-width="1.2"/>`,
  ];
  let tx = x + 16;
  if (pill.playIcon) {
    parts.push(
      `<polygon points="${tx},${cy - 5} ${tx},${cy + 5} ${tx + 9},${cy}" fill="${pill.fg}"/>`,
    );
    tx += 17;
  } else if (pill.dotColor) {
    parts.push(`<circle cx="${tx + 3.5}" cy="${cy}" r="3.5" fill="${pill.dotColor}"/>`);
    tx += 15;
  }
  const family = pill.mono ? "JetBrains Mono" : "Space Grotesk";
  const weight = pill.bold === false ? "400" : "700";
  parts.push(
    `<text x="${tx}" y="${cy + fontSize * 0.35}" fill="${pill.fg}" font-family="${family}" font-size="${fontSize}" font-weight="${weight}">${escapeXml(pill.label)}</text>`,
  );
  return { svg: parts.join(""), width };
}

function renderPillFlow(
  pills: readonly PillSpec[],
  startX: number,
  startY: number,
  maxWidth: number,
  maxRows = 2,
  height = 30,
  fontSize = 13.5,
  gapX = 10,
  gapY = 10,
): string {
  const out: string[] = [];
  let x = startX;
  let y = startY;
  let row = 0;
  for (const pill of pills) {
    const w = measurePill(pill, fontSize);
    if (x > startX && x + w > startX + maxWidth) {
      row += 1;
      if (row >= maxRows) break;
      x = startX;
      y += height + gapY;
    }
    const rendered = renderPill(pill, x, y, height, fontSize);
    out.push(rendered.svg);
    x += rendered.width + gapX;
  }
  return out.join("");
}

function renderCardChrome(options: {
  urlBadge: string;
  bottomLeftSvg: string;
  bodySvg: string;
}): string {
  const gridLines: string[] = [];
  for (let gx = 48; gx < OG_WIDTH; gx += 48) {
    gridLines.push(`<line x1="${gx}" y1="0" x2="${gx}" y2="${OG_HEIGHT}"/>`);
  }
  for (let gy = 48; gy < OG_HEIGHT; gy += 48) {
    gridLines.push(`<line x1="0" y1="${gy}" x2="${OG_WIDTH}" y2="${gy}"/>`);
  }

  const badgeLabel = clampLine(options.urlBadge, 420, 14, true);
  const badgeW = Math.ceil(estimateTextWidth(badgeLabel, 14, true) + 32);
  const badgeX = 1144 - badgeW;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${OG_WIDTH}" height="${OG_HEIGHT}" viewBox="0 0 ${OG_WIDTH} ${OG_HEIGHT}">`,
    "<defs>",
    '<linearGradient id="bg-grad" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#060d18"/>',
    '<stop offset="55%" stop-color="#091525"/>',
    '<stop offset="100%" stop-color="#0e1624"/>',
    "</linearGradient>",
    '<radialGradient id="glow-cyan" cx="0.16" cy="0.22" r="0.58">',
    '<stop offset="0%" stop-color="#0ea5e9" stop-opacity="0.18"/>',
    '<stop offset="100%" stop-color="#0ea5e9" stop-opacity="0"/>',
    "</radialGradient>",
    '<radialGradient id="glow-amber" cx="0.88" cy="0.86" r="0.52">',
    '<stop offset="0%" stop-color="#f59e0b" stop-opacity="0.14"/>',
    '<stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>',
    "</radialGradient>",
    '<linearGradient id="dot-grad" x1="0" y1="0" x2="1" y2="1">',
    '<stop offset="0%" stop-color="#fbbf24"/>',
    '<stop offset="100%" stop-color="#38bdf8"/>',
    "</linearGradient>",
    '<linearGradient id="bezel-bg" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#0d1b2d"/>',
    '<stop offset="100%" stop-color="#08121f"/>',
    "</linearGradient>",
    "</defs>",
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#bg-grad)"/>`,
    `<g stroke="#1a314c" stroke-opacity="0.32" stroke-width="1">${gridLines.join("")}</g>`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#glow-cyan)"/>`,
    `<rect width="${OG_WIDTH}" height="${OG_HEIGHT}" fill="url(#glow-amber)"/>`,
    `<rect x="16" y="16" width="${OG_WIDTH - 32}" height="${OG_HEIGHT - 32}" rx="18" fill="none" stroke="#1e3652" stroke-opacity="0.7" stroke-width="1.2"/>`,
    // Top bar
    '<circle cx="66" cy="58" r="8" fill="url(#dot-grad)"/>',
    '<text x="86" y="66" fill="#f8fafc" font-family="Space Grotesk" font-size="22" font-weight="700">FT-891 Open Firmware</text>',
    '<rect x="334" y="43" width="68" height="28" rx="14" fill="#0d2236" stroke="#234d70" stroke-width="1.2"/>',
    '<text x="368" y="62" text-anchor="middle" fill="#7dd3fc" font-family="JetBrains Mono" font-size="13.5" font-weight="700">N1RWJ</text>',
    `<rect x="${badgeX}" y="41" width="${badgeW}" height="32" rx="16" fill="#091829" stroke="#1f3f5d" stroke-width="1.2"/>`,
    `<text x="${badgeX + badgeW / 2}" y="62" text-anchor="middle" fill="#7dd3fc" font-family="JetBrains Mono" font-size="14" font-weight="400">${escapeXml(badgeLabel)}</text>`,
    // Main content
    options.bodySvg,
    // Bottom bar
    '<line x1="56" y1="548" x2="1144" y2="548" stroke="#172d46" stroke-width="1.2"/>',
    options.bottomLeftSvg,
    '<text x="1144" y="583" text-anchor="end" fill="#64748b" font-family="JetBrains Mono" font-size="13.5" font-weight="400">MIT Open Source · No Yaesu firmware hosted</text>',
    "</svg>",
  ].join("\n");
}

function renderDefaultBottomLeft(): string {
  return [
    '<text x="56" y="583" fill="#94a3b8" font-family="Space Grotesk" font-size="16" font-weight="400">Built by </text>',
    '<text x="122" y="583" fill="#f1f5f9" font-family="Space Grotesk" font-size="16" font-weight="700">Robert Jackson</text>',
    '<rect x="252" y="564" width="66" height="26" rx="13" fill="#0d2236" stroke="#234d70" stroke-width="1.2"/>',
    '<text x="285" y="582" text-anchor="middle" fill="#7dd3fc" font-family="JetBrains Mono" font-size="13" font-weight="700">N1RWJ</text>',
  ].join("");
}

function renderModBottomLeft(author: string): string {
  if (author.includes("(K4VZ)")) {
    return [
      '<text x="56" y="583" fill="#f1f5f9" font-family="Space Grotesk" font-size="16" font-weight="700">Franco Venturi</text>',
      '<rect x="180" y="564" width="62" height="26" rx="13" fill="#2b1e08" stroke="#855b14" stroke-width="1.2"/>',
      '<text x="211" y="582" text-anchor="middle" fill="#fbbf24" font-family="JetBrains Mono" font-size="13" font-weight="700">K4VZ</text>',
      '<text x="254" y="583" fill="#94a3b8" font-family="Space Grotesk" font-size="16" font-weight="400">· Hosted by N1RWJ</text>',
    ].join("");
  }
  return renderDefaultBottomLeft();
}

function statusPillForMod(mod: CatalogMod): PillSpec {
  const ev = patchEvidence(mod.id, mod.version);
  const status = ev.status || mod.status || "untested";
  if (status === "bench") {
    return {
      label: "Radio tested",
      fg: "#6ee7b7",
      bg: "#072820",
      stroke: "#16624d",
      dotColor: "#34d399",
    };
  }
  if (status === "cpu") {
    return {
      label: "Simulator tested",
      fg: "#7dd3fc",
      bg: "#082438",
      stroke: "#1c5478",
      dotColor: "#38bdf8",
    };
  }
  if (status === "issue") {
    return {
      label: "Known issue",
      fg: "#fda4af",
      bg: "#2f0f19",
      stroke: "#88223d",
      dotColor: "#fb7185",
    };
  }
  return {
    label: "Experimental",
    fg: "#fcd34d",
    bg: "#2a1d08",
    stroke: "#7d5513",
    dotColor: "#fbbf24",
  };
}

// ── Per-Mod Card SVG ─────────────────────────────────────────────────────────

export function buildModCardSvg(mod: CatalogMod): string {
  const spec = getPreviewSpecs()[mod.id];

  const leftX = 56;
  const leftW = 578;
  const eyebrowPills: PillSpec[] = [
    {
      label: mod.category.toUpperCase(),
      fg: "#7dd3fc",
      bg: "#0b2236",
      stroke: "#1f4b6e",
      mono: true,
    },
    statusPillForMod(mod),
  ];
  if (mod.supersededBy) {
    eyebrowPills.push({
      label: "Superseded",
      fg: "#fcd34d",
      bg: "#281c07",
      stroke: "#734e12",
    });
  }

  const eyebrowSvg = renderPillFlow(eyebrowPills, leftX, 110, leftW, 2, 28, 12.5, 8, 8);
  const eyebrowRows = eyebrowPills.reduce((acc, p) => acc + measurePill(p, 12.5) + 8, 0) > leftW ? 2 : 1;
  const titleStartY = eyebrowRows > 1 ? 210 : 186;

  const { fontSize: titleSize, lines: titleLines } = fitTitle(mod.name, leftW, [40, 35, 30], 2);
  const titleLineH = Math.round(titleSize * 1.18);
  const titleSvg = titleLines
    .map((line, i) =>
      `<text x="${leftX}" y="${titleStartY + i * titleLineH}" fill="#f8fafc" font-family="Space Grotesk" font-size="${titleSize}" font-weight="700">${escapeXml(line)}</text>`,
    )
    .join("");

  const summaryStartY = titleStartY + (titleLines.length - 1) * titleLineH + 40;
  const summarySize = 19.5;
  const summaryLineH = 28;
  const { lines: summaryLines } = wrapText(mod.summary, leftW, summarySize, 3, false);
  const summarySvg = summaryLines
    .map((line, i) =>
      `<text x="${leftX}" y="${summaryStartY + i * summaryLineH}" fill="#cbd5e1" font-family="Space Grotesk" font-size="${summarySize}" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");

  const hasDsp = mod.boards.some(b => b.toLowerCase() === "dsp");
  const hasAudio = hasModAudioDemo(mod.id);
  const isPlumbing = isPlumbingPatch(mod as never);
  const infoPills: PillSpec[] = [];
  if (hasAudio) {
    infoPills.push({
      label: "Interactive Audio Demo",
      fg: "#38bdf8",
      bg: "#0b304b",
      stroke: "#38bdf8",
      playIcon: true,
    });
  }
  if (isPlumbing) {
    infoPills.push({
      label: "Automatic Plumbing",
      fg: "#cbd5e1",
      bg: "#111f33",
      stroke: "#28415f",
    });
  } else if (mod.inRecommended) {
    infoPills.push({
      label: "Included in Recommended",
      fg: "#7dd3fc",
      bg: "#0b253b",
      stroke: "#21557a",
    });
  } else {
    infoPills.push({
      label: "Optional Mod",
      fg: "#cbd5e1",
      bg: "#111f33",
      stroke: "#28415f",
    });
  }
  if (mod.boards.length > 0) {
    infoPills.push({
      label: mod.boards.map(b => b.toUpperCase()).join(" + "),
      fg: "#e2e8f0",
      bg: "#0d1b2d",
      stroke: "#263f5d",
      mono: true,
    });
  }
  if (hasDsp) {
    infoPills.push({
      label: "DSP 02-05 Only",
      fg: "#fbbf24",
      bg: "#2b1d07",
      stroke: "#8f5f12",
    });
  }
  if (mod.simulatable) {
    infoPills.push({
      label: "Try in Live Simulator",
      fg: "#6ee7b7",
      bg: "#072820",
      stroke: "#16624d",
    });
  }

  const pillsStartY = Math.min(446, summaryStartY + Math.max(1, summaryLines.length) * summaryLineH + 18);
  const pillsSvg = renderPillFlow(infoPills, leftX, pillsStartY, leftW, 2, 30, 13, 8, 10);

  // Right bezel with stacked Stock vs Patched FT-891 LCDs
  const bezelX = 678;
  const bezelY = 104;
  const bezelW = 466;
  const bezelH = 422;
  const lcdW = 426;
  const lcdH = 149;
  const lcdX = bezelX + 20;
  const patchedLabel = clampLine(
    (spec?.patchedLabel || "PATCHED").toUpperCase(),
    300,
    11,
    true,
  );

  const stockLcdSvg = spec
    ? renderEmbeddedLcdSvg(spec.stock, `${mod.name} Stock`, false, { x: lcdX, y: 170, width: lcdW, height: lcdH }, `mod-${mod.id}-s`)
    : "";
  const patchedLcdSvg = spec
    ? renderEmbeddedLcdSvg(spec.patched, `${mod.name} Patched`, true, { x: lcdX, y: 348, width: lcdW, height: lcdH }, `mod-${mod.id}-p`)
    : "";

  const bezelSvg = [
    `<rect x="${bezelX}" y="${bezelY}" width="${bezelW}" height="${bezelH}" rx="16" fill="url(#bezel-bg)" stroke="#1f3b5c" stroke-width="1.4"/>`,
    `<text x="${bezelX + 20}" y="${bezelY + 25}" fill="#7dd3fc" font-family="JetBrains Mono" font-size="11.5" font-weight="700">FT-891 LCD · STOCK VS. PATCHED</text>`,
    `<text x="${bezelX + bezelW - 20}" y="${bezelY + 25}" text-anchor="end" fill="#94a3b8" font-family="JetBrains Mono" font-size="11.5" font-weight="700">v${escapeXml(mod.version)}</text>`,
    `<line x1="${bezelX + 1}" y1="${bezelY + 38}" x2="${bezelX + bezelW - 1}" y2="${bezelY + 38}" stroke="#162e49" stroke-width="1"/>`,
    `<text x="${lcdX + 2}" y="162" fill="#94a3b8" font-family="JetBrains Mono" font-size="11" font-weight="700">STOCK V01-10</text>`,
    stockLcdSvg,
    `<text x="${lcdX + 2}" y="340" fill="#38bdf8" font-family="JetBrains Mono" font-size="11" font-weight="700">${escapeXml(patchedLabel)}</text>`,
    patchedLcdSvg,
    `<text x="${lcdX + 2}" y="514" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">${escapeXml(mod.repo)}</text>`,
    `<text x="${bezelX + bezelW - 20}" y="514" text-anchor="end" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">100% Local · Zero Uploads</text>`,
  ].join("");

  return renderCardChrome({
    urlBadge: `ft891.n1rwj.com/features/${mod.id}`,
    bottomLeftSvg: renderModBottomLeft(mod.author),
    bodySvg: `${eyebrowSvg}${titleSvg}${summarySvg}${pillsSvg}${bezelSvg}`,
  });
}

// ── Per-Changelog Entry Card SVG ─────────────────────────────────────────────

const SURFACE_LABELS: Readonly<Record<string, string>> = {
  firmware: "FIRMWARE",
  site: "SITE",
  manual: "MANUAL",
  presets: "PRESETS",
  simulator: "SIMULATOR",
  install: "INSTALL",
};

function sectionBadgeColors(section: string, isCritical: boolean): { fg: string; bg: string; stroke: string } {
  if (isCritical) return { fg: "#fecdd3", bg: "#5b1220", stroke: "#f43f5e" };
  const lower = section.toLowerCase();
  if (lower === "added") return { fg: "#6ee7b7", bg: "#072820", stroke: "#16624d" };
  if (lower === "fixed") return { fg: "#fcd34d", bg: "#2b1d07", stroke: "#8f5f12" };
  return { fg: "#7dd3fc", bg: "#0b253b", stroke: "#21557a" };
}

export function buildChangelogEntryCardSvg(entry: PublicChangelogEntry): string {
  const leftX = 56;
  const leftW = 578;
  const surfaceLabel = entry.distributionRevision !== undefined
    ? (entry.maintenance
        ? `MAINTENANCE · DIST ${entry.distributionRevision}`
        : `FIRMWARE · DIST ${entry.distributionRevision}`)
    : (SURFACE_LABELS[entry.surface] ?? entry.surface.toUpperCase());

  const eyebrowPills: PillSpec[] = [
    {
      label: surfaceLabel,
      fg: entry.surface === "firmware" ? "#7dd3fc" : "#e2e8f0",
      bg: entry.surface === "firmware" ? "#0b253b" : "#111f33",
      stroke: entry.surface === "firmware" ? "#21557a" : "#2a4463",
      mono: true,
    },
    {
      label: entry.date,
      fg: "#cbd5e1",
      bg: "#0d1b2d",
      stroke: "#263f5d",
      mono: true,
    },
  ];
  if (entry.hasCriticalFix) {
    eyebrowPills.push({
      label: "CRITICAL FIX",
      fg: "#fecdd3",
      bg: "#5b1220",
      stroke: "#f43f5e",
      mono: true,
    });
  }

  const eyebrowSvg = renderPillFlow(eyebrowPills, leftX, 110, leftW, 2, 28, 12.5, 8, 8);
  const eyebrowRows = eyebrowPills.reduce((acc, p) => acc + measurePill(p, 12.5) + 8, 0) > leftW ? 2 : 1;
  const titleStartY = eyebrowRows > 1 ? 210 : 186;

  const { fontSize: titleSize, lines: titleLines } = fitTitle(entry.title, leftW, [38, 33, 29], 2);
  const titleLineH = Math.round(titleSize * 1.18);
  const titleSvg = titleLines
    .map((line, i) =>
      `<text x="${leftX}" y="${titleStartY + i * titleLineH}" fill="#f8fafc" font-family="Space Grotesk" font-size="${titleSize}" font-weight="700">${escapeXml(line)}</text>`,
    )
    .join("");

  const summaryStartY = titleStartY + (titleLines.length - 1) * titleLineH + 40;
  const summarySize = 19.5;
  const summaryLineH = 28;
  const { lines: summaryLines } = wrapText(entry.summary, leftW, summarySize, 3, false);
  const summarySvg = summaryLines
    .map((line, i) =>
      `<text x="${leftX}" y="${summaryStartY + i * summaryLineH}" fill="#cbd5e1" font-family="Space Grotesk" font-size="${summarySize}" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");

  // Up to 4 unique mod chips
  const uniqueMods: string[] = [];
  const seenModIds = new Set<string>();
  for (const item of entry.items) {
    for (const mod of item.mods) {
      if (seenModIds.has(mod.id)) continue;
      seenModIds.add(mod.id);
      uniqueMods.push(mod.label);
    }
  }
  const modPills: PillSpec[] = uniqueMods.slice(0, 4).map(label => ({
    label,
    fg: "#7dd3fc",
    bg: "#0b2236",
    stroke: "#1f4b6e",
    mono: true,
  }));
  if (uniqueMods.length > 4) {
    modPills.push({
      label: `+${uniqueMods.length - 4} more`,
      fg: "#94a3b8",
      bg: "#0d1b2d",
      stroke: "#243b57",
      mono: true,
    });
  } else if (modPills.length === 0) {
    const sections = [...new Set(entry.items.map(i => i.section))];
    for (const sec of sections.slice(0, 3)) {
      const colors = sectionBadgeColors(sec, false);
      modPills.push({ label: sec, ...colors });
    }
  }

  const pillsStartY = Math.min(446, summaryStartY + Math.max(1, summaryLines.length) * summaryLineH + 20);
  const pillsSvg = renderPillFlow(modPills, leftX, pillsStartY, leftW, 2, 30, 13, 8, 10);

  // Right bezel: WHAT'S IN THIS RELEASE (up to 4 highlight rows)
  const bezelX = 678;
  const bezelY = 104;
  const bezelW = 466;
  const bezelH = 422;
  const highlightItems = entry.items.slice(0, 4);
  const rowGap = 10;
  const rowH = 74;
  const rowsSvg = highlightItems
    .map((item, idx) => {
      const ry = 158 + idx * (rowH + rowGap);
      const isCrit = item.severity === "critical";
      const colors = sectionBadgeColors(item.section, isCrit);
      const badgeLabel = isCrit ? "CRITICAL" : item.section.toUpperCase();
      const badgeW = Math.ceil(estimateTextWidth(badgeLabel, 10.5, true) + 16);
      const textX = bezelX + 28 + badgeW + 10;
      const textW = bezelX + bezelW - 28 - textX;
      const { lines } = wrapText(item.text, textW, 13.5, 2, false);
      const textBaseY = lines.length === 1 ? ry + 41 : ry + 31;
      return [
        `<rect x="${bezelX + 18}" y="${ry}" width="${bezelW - 36}" height="${rowH}" rx="10" fill="#0b1a2c" stroke="${isCrit ? "#7f1d1d" : "#183350"}" stroke-width="1.1"/>`,
        `<rect x="${bezelX + 28}" y="${ry + 25}" width="${badgeW}" height="22" rx="6" fill="${colors.bg}" stroke="${colors.stroke}" stroke-width="1"/>`,
        `<text x="${bezelX + 28 + badgeW / 2}" y="${ry + 40}" text-anchor="middle" fill="${colors.fg}" font-family="JetBrains Mono" font-size="10.5" font-weight="700">${escapeXml(badgeLabel)}</text>`,
        ...lines.map((line, li) =>
          `<text x="${textX}" y="${textBaseY + li * 19}" fill="#e2e8f0" font-family="Space Grotesk" font-size="13.5" font-weight="400">${escapeXml(line)}</text>`,
        ),
      ].join("");
    })
    .join("");

  const remaining = entry.items.length - highlightItems.length;
  const bezelFooter = remaining > 0
    ? `+ ${remaining} more ${remaining === 1 ? "item" : "items"} in full release notes`
    : `${entry.items.length} ${entry.items.length === 1 ? "update" : "updates"} · ft891.n1rwj.com`;

  const bezelSvg = [
    `<rect x="${bezelX}" y="${bezelY}" width="${bezelW}" height="${bezelH}" rx="16" fill="url(#bezel-bg)" stroke="${entry.hasCriticalFix ? "#7f1d1d" : "#1f3b5c"}" stroke-width="1.4"/>`,
    `<text x="${bezelX + 20}" y="${bezelY + 25}" fill="#38bdf8" font-family="JetBrains Mono" font-size="11.5" font-weight="700">WHAT&#39;S IN THIS RELEASE</text>`,
    `<text x="${bezelX + bezelW - 20}" y="${bezelY + 25}" text-anchor="end" fill="#94a3b8" font-family="JetBrains Mono" font-size="11.5" font-weight="700">${entry.items.length} ${entry.items.length === 1 ? "ITEM" : "ITEMS"}</text>`,
    `<line x1="${bezelX + 1}" y1="${bezelY + 38}" x2="${bezelX + bezelW - 1}" y2="${bezelY + 38}" stroke="#162e49" stroke-width="1"/>`,
    rowsSvg,
    `<text x="${bezelX + 20}" y="514" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">${escapeXml(bezelFooter)}</text>`,
  ].join("");

  return renderCardChrome({
    urlBadge: `ft891.n1rwj.com/changelog/${entry.id}`,
    bottomLeftSvg: renderDefaultBottomLeft(),
    bodySvg: `${eyebrowSvg}${titleSvg}${summarySvg}${pillsSvg}${bezelSvg}`,
  });
}

// ── Dynamic Top-Level Cards ──────────────────────────────────────────────────

export function buildFeaturesOverviewCardSvg(options: {
  visibleModCount: number;
  recommendedCount: number;
  latestDistribution: number;
}): string {
  const leftX = 56;
  const leftW = 578;
  const optionalCount = Math.max(0, options.visibleModCount - options.recommendedCount);

  const eyebrowPills: PillSpec[] = [
    {
      label: options.latestDistribution > 0
        ? `FEATURE CATALOG · DIST ${options.latestDistribution}`
        : "FEATURE CATALOG",
      fg: "#7dd3fc",
      bg: "#0b2236",
      stroke: "#1f4b6e",
      mono: true,
    },
    {
      label: `${options.visibleModCount} Mods`,
      fg: "#6ee7b7",
      bg: "#072820",
      stroke: "#16624d",
      dotColor: "#34d399",
    },
  ];
  const eyebrowSvg = renderPillFlow(eyebrowPills, leftX, 110, leftW, 1, 28, 12.5, 8, 8);

  const titleSvg = [
    `<text x="${leftX}" y="192" fill="#f8fafc" font-family="Space Grotesk" font-size="44" font-weight="700">Features, Manual</text>`,
    `<text x="${leftX}" y="244" fill="#38bdf8" font-family="Space Grotesk" font-size="44" font-weight="700">&amp; Build Customizer</text>`,
  ].join("");

  const { lines: summaryLines } = wrapText(
    `Explore ${options.visibleModCount} clean-room FT-891 mods by operating task, compare stock vs. patched LCD previews, listen to live DSP demos, and tailor your build.`,
    leftW,
    19.5,
    3,
    false,
  );
  const summarySvg = summaryLines
    .map((line, i) =>
      `<text x="${leftX}" y="${292 + i * 28}" fill="#cbd5e1" font-family="Space Grotesk" font-size="19.5" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");

  const pillsSvg = renderPillFlow(
    [
      { label: `${options.recommendedCount} in Recommended`, fg: "#7dd3fc", bg: "#0b253b", stroke: "#21557a" },
      { label: `${optionalCount} Optional & DSP`, fg: "#fbbf24", bg: "#2b1d07", stroke: "#8f5f12" },
      { label: "Per-Mod LCD Previews", fg: "#e2e8f0", bg: "#111f33", stroke: "#28415f" },
      { label: "Live Audio Demos", fg: "#38bdf8", bg: "#0b304b", stroke: "#38bdf8", playIcon: true },
    ],
    leftX,
    404,
    leftW,
    2,
    30,
    13,
    8,
    10,
  );

  const bezelX = 678;
  const bezelY = 104;
  const bezelW = 466;
  const bezelH = 422;
  const lcdX = bezelX + 20;
  const specs = getPreviewSpecs();
  const topLcd = specs["dual-tx-meter"]
    ? renderEmbeddedLcdSvg(specs["dual-tx-meter"].patched, "Dual TX Meters", true, { x: lcdX, y: 170, width: 426, height: 149 }, "feat-top")
    : "";
  const bottomLcd = specs["voltmeter"]
    ? renderEmbeddedLcdSvg(specs["voltmeter"].patched, "Live Supply Voltage", true, { x: lcdX, y: 348, width: 426, height: 149 }, "feat-bot")
    : "";

  const bezelSvg = [
    `<rect x="${bezelX}" y="${bezelY}" width="${bezelW}" height="${bezelH}" rx="16" fill="url(#bezel-bg)" stroke="#1f3b5c" stroke-width="1.4"/>`,
    `<text x="${bezelX + 20}" y="${bezelY + 25}" fill="#7dd3fc" font-family="JetBrains Mono" font-size="11.5" font-weight="700">RECOMMENDED BUILD · ${options.recommendedCount} FEATURES</text>`,
    `<text x="${bezelX + bezelW - 20}" y="${bezelY + 25}" text-anchor="end" fill="#fbbf24" font-family="JetBrains Mono" font-size="11.5" font-weight="700">DIST ${options.latestDistribution}</text>`,
    `<line x1="${bezelX + 1}" y1="${bezelY + 38}" x2="${bezelX + bezelW - 1}" y2="${bezelY + 38}" stroke="#162e49" stroke-width="1"/>`,
    `<text x="${lcdX + 2}" y="162" fill="#38bdf8" font-family="JetBrains Mono" font-size="11" font-weight="700">DUAL TX METERS · PO + SWR</text>`,
    topLcd,
    `<text x="${lcdX + 2}" y="340" fill="#38bdf8" font-family="JetBrains Mono" font-size="11" font-weight="700">LIVE SUPPLY VOLTAGE · RM8; CAT</text>`,
    bottomLcd,
    `<text x="${lcdX + 2}" y="514" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">Clean-Room MIT · MAIN + PANEL + DSP</text>`,
  ].join("");

  return renderCardChrome({
    urlBadge: "ft891.n1rwj.com/features.html",
    bottomLeftSvg: renderDefaultBottomLeft(),
    bodySvg: `${eyebrowSvg}${titleSvg}${summarySvg}${pillsSvg}${bezelSvg}`,
  });
}

export function buildChangelogOverviewCardSvg(dataset: PublicChangelogDataset): string {
  const leftX = 56;
  const leftW = 578;
  const latest = dataset.latestDistribution;
  const latestEntry = dataset.entries.find(e => e.id === latest?.id) ?? dataset.entries[0];

  const eyebrowPills: PillSpec[] = [
    {
      label: "RELEASE HISTORY",
      fg: "#7dd3fc",
      bg: "#0b2236",
      stroke: "#1f4b6e",
      mono: true,
    },
  ];
  if (latest) {
    eyebrowPills.push({
      label: `Latest: Dist ${latest.revision} (${latest.date})`,
      fg: "#6ee7b7",
      bg: "#072820",
      stroke: "#16624d",
      dotColor: "#34d399",
    });
  }
  const eyebrowSvg = renderPillFlow(eyebrowPills, leftX, 110, leftW, 2, 28, 12.5, 8, 8);

  const titleSvg = [
    `<text x="${leftX}" y="192" fill="#f8fafc" font-family="Space Grotesk" font-size="44" font-weight="700">Changelog &amp;</text>`,
    `<text x="${leftX}" y="244" fill="#fbbf24" font-family="Space Grotesk" font-size="44" font-weight="700">Firmware Releases</text>`,
  ].join("");

  const headline = latestEntry
    ? `Latest — ${latestEntry.summary}`
    : "Published FT-891 Open Firmware distributions, web installer, Operating Manual, Presets, and browser simulator updates.";
  const { lines: summaryLines } = wrapText(headline, leftW, 19.5, 3, false);
  const summarySvg = summaryLines
    .map((line, i) =>
      `<text x="${leftX}" y="${292 + i * 28}" fill="#cbd5e1" font-family="Space Grotesk" font-size="19.5" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");

  const pillsSvg = renderPillFlow(
    [
      { label: `${dataset.entries.length} Release Entries`, fg: "#7dd3fc", bg: "#0b253b", stroke: "#21557a" },
      { label: "Atom Feeds (All & Firmware)", fg: "#e2e8f0", bg: "#111f33", stroke: "#28415f" },
      { label: "Filter by Mod or Fix", fg: "#6ee7b7", bg: "#072820", stroke: "#16624d" },
    ],
    leftX,
    404,
    leftW,
    2,
    30,
    13,
    8,
    10,
  );

  // Right bezel: 4 latest releases
  const bezelX = 678;
  const bezelY = 104;
  const bezelW = 466;
  const bezelH = 422;
  const recent = dataset.entries.filter(e => !e.historical).slice(0, 4);
  const rowsSvg = recent
    .map((entry, idx) => {
      const ry = 158 + idx * 84;
      const tag = entry.distributionRevision !== undefined
        ? `DIST ${entry.distributionRevision}`
        : (SURFACE_LABELS[entry.surface] ?? entry.surface.toUpperCase());
      const tagW = Math.ceil(estimateTextWidth(tag, 10.5, true) + 16);
      const titleLine = clampLine(entry.title, bezelW - 64, 14.5, false, true);
      return [
        `<rect x="${bezelX + 18}" y="${ry}" width="${bezelW - 36}" height="74" rx="10" fill="#0b1a2c" stroke="${idx === 0 ? "#21557a" : "#183350"}" stroke-width="1.1"/>`,
        `<rect x="${bezelX + 28}" y="${ry + 12}" width="${tagW}" height="20" rx="5" fill="${entry.surface === "firmware" ? "#0b253b" : "#15253a"}" stroke="${entry.surface === "firmware" ? "#21557a" : "#2d4969"}" stroke-width="1"/>`,
        `<text x="${bezelX + 28 + tagW / 2}" y="${ry + 25.5}" text-anchor="middle" fill="${entry.surface === "firmware" ? "#7dd3fc" : "#cbd5e1"}" font-family="JetBrains Mono" font-size="10.5" font-weight="700">${escapeXml(tag)}</text>`,
        `<text x="${bezelX + bezelW - 28}" y="${ry + 25.5}" text-anchor="end" fill="#94a3b8" font-family="JetBrains Mono" font-size="11" font-weight="400">${escapeXml(entry.date)}</text>`,
        `<text x="${bezelX + 28}" y="${ry + 55}" fill="#f1f5f9" font-family="Space Grotesk" font-size="14.5" font-weight="700">${escapeXml(titleLine)}</text>`,
      ].join("");
    })
    .join("");

  const bezelSvg = [
    `<rect x="${bezelX}" y="${bezelY}" width="${bezelW}" height="${bezelH}" rx="16" fill="url(#bezel-bg)" stroke="#1f3b5c" stroke-width="1.4"/>`,
    `<text x="${bezelX + 20}" y="${bezelY + 25}" fill="#fbbf24" font-family="JetBrains Mono" font-size="11.5" font-weight="700">RECENT RELEASES</text>`,
    `<text x="${bezelX + bezelW - 20}" y="${bezelY + 25}" text-anchor="end" fill="#94a3b8" font-family="JetBrains Mono" font-size="11.5" font-weight="700">changelog.xml</text>`,
    `<line x1="${bezelX + 1}" y1="${bezelY + 38}" x2="${bezelX + bezelW - 1}" y2="${bezelY + 38}" stroke="#162e49" stroke-width="1"/>`,
    rowsSvg,
    `<text x="${bezelX + 20}" y="514" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">Browse without a build code · Subscribe via Atom</text>`,
  ].join("");

  return renderCardChrome({
    urlBadge: "ft891.n1rwj.com/changelog.html",
    bottomLeftSvg: renderDefaultBottomLeft(),
    bodySvg: `${eyebrowSvg}${titleSvg}${summarySvg}${pillsSvg}${bezelSvg}`,
  });
}

export function buildManualOverviewCardSvg(options: {
  menuRange: string;
  menuCount: number;
  visibleModCount: number;
  latestDistribution: number;
}): string {
  const leftX = 56;
  const leftW = 578;

  const eyebrowPills: PillSpec[] = [
    {
      label: options.latestDistribution > 0
        ? `OPERATING MANUAL · DIST ${options.latestDistribution}`
        : "OPERATING MANUAL",
      fg: "#7dd3fc",
      bg: "#0b2236",
      stroke: "#1f4b6e",
      mono: true,
    },
    {
      label: "9 Chapters",
      fg: "#6ee7b7",
      bg: "#072820",
      stroke: "#16624d",
      dotColor: "#34d399",
    },
  ];
  const eyebrowSvg = renderPillFlow(eyebrowPills, leftX, 110, leftW, 1, 28, 12.5, 8, 8);

  const titleSvg = [
    `<text x="${leftX}" y="192" fill="#f8fafc" font-family="Space Grotesk" font-size="44" font-weight="700">FT-891 Operating</text>`,
    `<text x="${leftX}" y="244" fill="#38bdf8" font-family="Space Grotesk" font-size="44" font-weight="700">Manual &amp; Menus</text>`,
  ].join("");

  const { lines: summaryLines } = wrapText(
    `Build-aware front-panel guide, unified operating workflows, and every numbered menu including Group 19 MODS (${options.menuRange}) — tailored to your Menu 18-01 code.`,
    leftW,
    19.5,
    3,
    false,
  );
  const summarySvg = summaryLines
    .map((line, i) =>
      `<text x="${leftX}" y="${292 + i * 28}" fill="#cbd5e1" font-family="Space Grotesk" font-size="19.5" font-weight="400">${escapeXml(line)}</text>`,
    )
    .join("");

  const pillsSvg = renderPillFlow(
    [
      { label: `Menus 01-01 to ${options.menuRange.split("–").at(-1) || "19-28"}`, fg: "#7dd3fc", bg: "#0b253b", stroke: "#21557a", mono: true },
      { label: "Stock vs. Patched Diff", fg: "#fbbf24", bg: "#2b1d07", stroke: "#8f5f12" },
      { label: "1-Page Go-Bag Card", fg: "#6ee7b7", bg: "#072820", stroke: "#16624d" },
      { label: "Print & PDF Export", fg: "#e2e8f0", bg: "#111f33", stroke: "#28415f" },
    ],
    leftX,
    404,
    leftW,
    2,
    30,
    13,
    8,
    10,
  );

  const bezelX = 678;
  const bezelY = 104;
  const bezelW = 466;
  const bezelH = 422;
  const lcdX = bezelX + 20;
  const menuLcd = renderEmbeddedLcdSvg(
    {
      menuRows: [
        { num: "19-04", label: "ECO DIM", val: "15 SEC", selected: false },
        { num: "19-05", label: "BAND KEY", val: "PICKER", selected: true, accent: "cyan" },
        { num: "19-16", label: "DNR TYPE", val: "SPECTRAL", selected: false },
      ],
    },
    "Group 19 MODS Menu",
    true,
    { x: lcdX, y: 170, width: 426, height: 149 },
    "man-menu",
  );

  const statRows = [
    ["GROUP 19 (MODS)", `${options.menuCount} settings (${options.menuRange})`],
    ["MOD GUIDES", `${options.visibleModCount} interactive front-panel guides`],
    ["BUILD EDITIONS", "Recommended · Stock V01-10 · 18-01 Code"],
  ];
  const statsSvg = statRows
    .map(([k, v], i) => {
      const sy = 342 + i * 50;
      return [
        `<rect x="${lcdX}" y="${sy}" width="426" height="42" rx="8" fill="#0b1a2c" stroke="#183350" stroke-width="1"/>`,
        `<text x="${lcdX + 14}" y="${sy + 25}" fill="#7dd3fc" font-family="JetBrains Mono" font-size="11" font-weight="700">${escapeXml(k)}</text>`,
        `<text x="${lcdX + 412}" y="${sy + 25}" text-anchor="end" fill="#e2e8f0" font-family="Space Grotesk" font-size="13.5" font-weight="400">${escapeXml(v)}</text>`,
      ].join("");
    })
    .join("");

  const bezelSvg = [
    `<rect x="${bezelX}" y="${bezelY}" width="${bezelW}" height="${bezelH}" rx="16" fill="url(#bezel-bg)" stroke="#1f3b5c" stroke-width="1.4"/>`,
    `<text x="${bezelX + 20}" y="${bezelY + 25}" fill="#7dd3fc" font-family="JetBrains Mono" font-size="11.5" font-weight="700">GROUP 19 (MODS) · NUMBERED MENUS</text>`,
    `<text x="${bezelX + bezelW - 20}" y="${bezelY + 25}" text-anchor="end" fill="#94a3b8" font-family="JetBrains Mono" font-size="11.5" font-weight="700">${escapeXml(options.menuRange)}</text>`,
    `<line x1="${bezelX + 1}" y1="${bezelY + 38}" x2="${bezelX + bezelW - 1}" y2="${bezelY + 38}" stroke="#162e49" stroke-width="1"/>`,
    `<text x="${lcdX + 2}" y="162" fill="#38bdf8" font-family="JetBrains Mono" font-size="11" font-weight="700">LIVE RADIO MENU PREVIEW</text>`,
    menuLcd,
    statsSvg,
    `<text x="${lcdX + 2}" y="514" fill="#64748b" font-family="JetBrains Mono" font-size="11.5" font-weight="400">Clean-Room Original Guide · Searchable Offline</text>`,
  ].join("");

  return renderCardChrome({
    urlBadge: "ft891.n1rwj.com/manual.html",
    bottomLeftSvg: renderDefaultBottomLeft(),
    bodySvg: `${eyebrowSvg}${titleSvg}${summarySvg}${pillsSvg}${bezelSvg}`,
  });
}

// ── PNG Rendering & Content-Addressed Caching ────────────────────────────────

let cachedFontDigest: string | null = null;
function fontDigest(): string {
  if (cachedFontDigest === null) {
    const h = createHash("sha256");
    h.update(OG_RENDERER_VERSION);
    for (const file of OG_FONT_FILES) {
      h.update(readFileSync(file));
    }
    cachedFontDigest = h.digest("hex");
  }
  return cachedFontDigest;
}

export function renderSvgToPng(svg: string): Buffer {
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: OG_WIDTH },
    font: {
      fontFiles: [...OG_FONT_FILES],
      loadSystemFonts: false,
      defaultFontFamily: "Space Grotesk",
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

export function readPngDimensions(png: Buffer): { width: number; height: number } {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (png.length < 24 || !png.subarray(0, 8).equals(sig)) {
    throw new Error("Invalid PNG signature");
  }
  if (png.subarray(12, 16).toString("ascii") !== "IHDR") {
    throw new Error("Missing PNG IHDR chunk");
  }
  return {
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
  };
}

function writeCardWithCache(
  relPath: string,
  svg: string,
  outRoot: string,
  cacheDir: string,
): OgManifestEntry {
  const cacheKey = createHash("sha256")
    .update(fontDigest())
    .update("\0")
    .update(svg)
    .digest("hex");
  const cacheFile = join(cacheDir, `${cacheKey}.png`);
  const outFile = join(outRoot, relPath);
  mkdirSync(dirname(outFile), { recursive: true });

  let png: Buffer;
  if (existsSync(cacheFile)) {
    png = readFileSync(cacheFile);
    copyFileSync(cacheFile, outFile);
  } else {
    png = renderSvgToPng(svg);
    const { width, height } = readPngDimensions(png);
    if (width !== OG_WIDTH || height !== OG_HEIGHT) {
      throw new Error(`${relPath}: expected ${OG_WIDTH}x${OG_HEIGHT} PNG, got ${width}x${height}`);
    }
    mkdirSync(cacheDir, { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, png);
      renameSync(tmp, cacheFile);
    } finally {
      rmSync(tmp, { force: true });
    }
    writeFileSync(outFile, png);
  }

  const sha256 = createHash("sha256").update(png).digest("hex");
  const hash8 = sha256.slice(0, 8);
  return {
    path: `/${relPath}`,
    urlPath: `/${relPath}?v=${hash8}`,
    sha256,
    hash8,
    width: OG_WIDTH,
    height: OG_HEIGHT,
  };
}

export function buildStagedMods(manifest: OgManifest): StagedModRecord[] {
  return (PATCH_CATALOG as readonly CatalogMod[]).map(mod => {
    const ev = patchEvidence(mod.id, mod.version);
    const status = ev.status || mod.status || "untested";
    const statusLabel = ev.statusLabel || mod.statusLabel || "Untested";
    const ogKey = `og/mods/${mod.id}.png`;
    const entry = manifest[ogKey];
    if (!entry) throw new Error(`Missing OG manifest entry for ${ogKey}`);
    const hasAudioDemo = hasModAudioDemo(mod.id);
    const descParts = [mod.summary];
    if (hasAudioDemo) descParts.push("Includes an interactive live HF audio comparison demo.");
    else if (mod.simulatable) descParts.push("Try it live in the browser simulator before flashing.");
    const description = descParts.join(" ");
    return {
      id: mod.id,
      name: mod.name,
      shortName: mod.shortName,
      category: mod.category,
      summary: mod.summary,
      stock: mod.stock,
      solution: mod.solution,
      author: mod.author,
      repo: mod.repo,
      version: mod.version,
      boards: [...mod.boards],
      inRecommended: Boolean(mod.inRecommended),
      internal: Boolean(mod.internal),
      simulatable: Boolean(mod.simulatable),
      ...(mod.supersededBy ? { supersededBy: mod.supersededBy } : {}),
      status,
      statusLabel,
      hasAudioDemo,
      ogImage: entry.urlPath,
      ogImageAlt: `${mod.name} — FT-891 Open Firmware stock vs. patched LCD preview`,
      title: mod.name,
      description,
      socialTitle: `${mod.name} — FT-891 Open Firmware`,
      socialDescription: description,
    };
  });
}

export async function generateOgCards(options: {
  publicChangelog: PublicChangelogDataset;
  stageDir: string;
  cacheDir?: string;
}): Promise<{ manifest: OgManifest; mods: StagedModRecord[] }> {
  await loadLcdRenderer();
  const stageDir = resolve(options.stageDir);
  const cacheDir = resolve(options.cacheDir ?? join(repoRoot, "site/.og-cache"));
  const catalog = PATCH_CATALOG as readonly CatalogMod[];
  const visibleMods = catalog.filter(m => !isPlumbingPatch(m as never) && !m.supersededBy);
  const recommendedVisibleCount = (RECOMMENDED_PATCH_IDS as readonly string[])
    .filter(id => {
      const m = catalog.find(item => item.id === id);
      return Boolean(m && !isPlumbingPatch(m as never));
    })
    .length;
  const latestDist = options.publicChangelog.latestDistribution?.revision ?? 0;

  const menuItems = loadMenuBusItems().items;
  const firstMenu = menuItems[0]?.menu ?? "19-01";
  const lastMenu = menuItems.at(-1)?.menu ?? "19-01";
  const menuRange = firstMenu === lastMenu ? firstMenu : `${firstMenu}–${lastMenu}`;

  const manifest: OgManifest = {};

  // Dynamic top-level cards
  manifest["og/features.png"] = writeCardWithCache(
    "og/features.png",
    buildFeaturesOverviewCardSvg({
      visibleModCount: visibleMods.length,
      recommendedCount: recommendedVisibleCount,
      latestDistribution: latestDist,
    }),
    stageDir,
    cacheDir,
  );
  manifest["og/changelog.png"] = writeCardWithCache(
    "og/changelog.png",
    buildChangelogOverviewCardSvg(options.publicChangelog),
    stageDir,
    cacheDir,
  );
  manifest["og/manual.png"] = writeCardWithCache(
    "og/manual.png",
    buildManualOverviewCardSvg({
      menuRange,
      menuCount: menuItems.length,
      visibleModCount: visibleMods.length,
      latestDistribution: latestDist,
    }),
    stageDir,
    cacheDir,
  );

  // Per-mod cards (all mods in PATCH_CATALOG)
  for (const mod of catalog) {
    const relPath = `og/mods/${mod.id}.png`;
    manifest[relPath] = writeCardWithCache(relPath, buildModCardSvg(mod), stageDir, cacheDir);
  }

  // Per-changelog entry cards (all entries in changelog.json)
  for (const entry of options.publicChangelog.entries) {
    const relPath = `og/changelog/${entry.id}.png`;
    manifest[relPath] = writeCardWithCache(relPath, buildChangelogEntryCardSvg(entry), stageDir, cacheDir);
  }

  const mods = buildStagedMods(manifest);
  writeFileSync(join(stageDir, "og-manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(stageDir, "mods.json"), JSON.stringify(mods, null, 2));
  return { manifest, mods };
}
