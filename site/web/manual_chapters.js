/**
 * Pure, DOM-free query parser and build-aware chapter content model for the
 * FT-891 Holistic Operating Manual (/manual.html).
 *
 * Clean-room MIT implementation.
 */

import {
  PATCH_BY_ID,
  RECOMMENDED_PATCH_IDS,
  canonicalOrderPatchIds,
  isPlumbingPatch,
  isRecommendedSelection,
  parseCatalogSelection,
  retiredBuildMods,
} from "./catalog.js";
import { codeFromQuery, decodeVersionCode, versionCode } from "./version_report.js";
import {
  CONTROL_ZONES,
  buildControlGrammar,
  buildControlReference,
  buildFunctionReference,
  buildMenuReference,
} from "./manual_controls.js";
import { buildOperatingChapters } from "./manual_playbooks.js";

/**
 * Parse /manual.html query parameters:
 *   - default (no selection params): Recommended firmware
 *   - ?preset=recommended | ?preset=stock
 *   - ?code=<BUILD_CODE> (v1 or v2, optional +COMMIT)
 *   - ?mods=<id1,id2,...>
 *   - ?diff=1 (highlight Open Firmware differences from stock)
 */
export function parseManualPageQuery(search = "", hash = "", options) {
  const params = new URLSearchParams(String(search || ""));
  const codes = params.getAll("code");
  const modsParams = params.getAll("mods");
  const presetParams = params.getAll("preset");
  const rawDiff = (params.get("diff") || "").trim().toLowerCase();
  const highlightDiff = rawDiff === "1" || rawDiff === "true" || rawDiff === "yes";
  const anchor = String(hash || "").replace(/^#/, "").trim();

  if (codes.length > 0) {
    if (codes.length > 1 || modsParams.length > 0 || presetParams.length > 0) {
      return {
        selectedIds: new Set(RECOMMENDED_PATCH_IDS),
        mode: "recommended",
        decodedFromUrl: null,
        highlightDiff,
        anchor,
        queryError: "This link has an ambiguous firmware selection. Showing Recommended firmware instead.",
      };
    }
    const rawCode = codeFromQuery(params);
    try {
      const decoded = decodeVersionCode(rawCode, options);
      const ordered = canonicalOrderPatchIds(decoded.modIds, { includeNonSimulatable: true });
      const retired = retiredBuildMods(decoded.modIds);
      const hasPartial = Boolean(decoded.custom || decoded.unknownBits.length || retired.length);
      const mode = ordered.length === 0 && !hasPartial
        ? "stock"
        : isRecommendedSelection(ordered) && !hasPartial
          ? "recommended"
          : "custom";
      return {
        selectedIds: new Set(ordered),
        mode,
        decodedFromUrl: decoded,
        highlightDiff,
        anchor,
        queryError: "",
      };
    } catch (error) {
      return {
        selectedIds: new Set(RECOMMENDED_PATCH_IDS),
        mode: "recommended",
        decodedFromUrl: null,
        highlightDiff,
        anchor,
        queryError: error instanceof Error ? error.message : "Could not decode the build code in this link.",
      };
    }
  }

  if (modsParams.length > 0 || presetParams.length > 0) {
    const parsed = parseCatalogSelection(params, { includeNonSimulatable: true });
    if (parsed.error) {
      return {
        selectedIds: new Set(RECOMMENDED_PATCH_IDS),
        mode: "recommended",
        decodedFromUrl: null,
        highlightDiff,
        anchor,
        queryError: parsed.error,
      };
    }
    const ordered = canonicalOrderPatchIds(parsed.patchIds, { includeNonSimulatable: true });
    const mode = ordered.length === 0
      ? "stock"
      : isRecommendedSelection(ordered)
        ? "recommended"
        : "custom";
    return {
      selectedIds: new Set(ordered),
      mode,
      decodedFromUrl: null,
      highlightDiff,
      anchor,
      queryError: "",
    };
  }

  return {
    selectedIds: new Set(RECOMMENDED_PATCH_IDS),
    mode: "recommended",
    decodedFromUrl: null,
    highlightDiff,
    anchor,
    queryError: "",
  };
}

/**
 * Describe the active build identity for headers, print covers, and footers.
 */
export function describeManualBuild(modIds, { decodedFromUrl = null } = {}) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  const visibleMods = ordered
    .map((id) => PATCH_BY_ID[id])
    .filter((mod) => Boolean(mod) && !isPlumbingPatch(mod));
  const hasCustom = Boolean(decodedFromUrl?.custom);
  const unknownBits = Array.isArray(decodedFromUrl?.unknownBits) ? decodedFromUrl.unknownBits : [];
  const retiredEntries = decodedFromUrl ? retiredBuildMods(decodedFromUrl.modIds || []) : [];
  const retiredMods = retiredEntries.map((m) => m.id);
  const retiredModNames = retiredEntries.map((m) => m.shortName || m.id);
  const isPartial = hasCustom || unknownBits.length > 0 || retiredMods.length > 0;
  const isStock = ordered.length === 0 && !isPartial;
  const isRecommended = !isPartial && isRecommendedSelection(ordered);
  const buildCode = decodedFromUrl ? versionCode(decodedFromUrl) : "";
  const buildDate = decodedFromUrl?.date || "";

  const boards = ["Main", "Panel", "DSP"].filter((board) =>
    ordered.some((id) => (PATCH_BY_ID[id]?.boards || []).includes(board))
  );

  let label = "Custom Firmware Build";
  if (isStock) label = "Stock Yaesu FT-891 (V01-10)";
  else if (isRecommended) label = "FT-891 Open Firmware (Recommended)";
  else if (ordered.length === 0 && isPartial) label = "Custom / Partial Build";

  return {
    ordered,
    visibleMods,
    isStock,
    isRecommended,
    isPartial,
    hasCustom,
    unknownBits,
    retiredMods,
    retiredModNames,
    buildCode,
    buildDate,
    boards,
    label,
  };
}

/**
 * Build the operating-state LCD scene for Chapter 1 so the display tour matches
 * the active firmware build.
 */
export function buildOperatingLcdScene(modIds) {
  const set = new Set(canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true }));
  const hasVolt = set.has("voltmeter");
  const hasSoftPages = set.has("softkey-pages");
  const hasDualTx = set.has("dual-tx-meter");
  const hasUs60m = set.has("us-60m-vfo");

  return {
    rxScene: {
      topLeft: hasSoftPages ? "P1  USB  VFO-A" : "USB  VFO-A",
      topRight: hasVolt ? "13.8V" : hasUs60m ? "60M 9W" : "",
      topRightAccent: hasVolt || hasUs60m ? "cyan" : undefined,
      freq: "14.230.00",
      meterLabel: "S",
      meterFrac: 0.45,
      subLine: "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
      clarTag: "CLA",
    },
    txScene: {
      topLeft: "USB  TX",
      topRight: hasVolt ? "13.4V" : "PO",
      topRightAccent: hasVolt ? "cyan" : undefined,
      freq: "14.230.00",
      meterLabel: "PO",
      meterFrac: 0.72,
      secondMeterLabel: hasDualTx ? "SWR" : undefined,
      secondMeterFrac: hasDualTx ? 0.24 : undefined,
      secondMeterAccent: hasDualTx ? "amber" : undefined,
      subLine: hasDualTx ? undefined : "VFO-B  7.032.00",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  };
}

/**
 * Build the complete structured chapter list for the active firmware build.
 * Anchors remain stable as additional operating chapters are added in Phase 2.
 */
export function buildManualBook(
  modIds = RECOMMENDED_PATCH_IDS,
  { decodedFromUrl = null, menuBusItems, menuBusEnabled, profilesVersion } = {}
) {
  const build = describeManualBuild(modIds, { decodedFromUrl });
  const set = new Set(build.ordered);
  const grammar = buildControlGrammar(build.ordered);
  const controls = buildControlReference(build.ordered);
  const menuSections = buildMenuReference(modIds, { menuBusItems, menuBusEnabled });
  const customMenuSection = menuSections.find((s) => s.id === "19");
  const customMenuCount = customMenuSection ? customMenuSection.items.length : 0;
  const lastMenuId = customMenuCount > 0 ? customMenuSection.items[customMenuCount - 1].id : "18-03";
  const functions = buildFunctionReference(build.ordered);
  const lcdScenes = buildOperatingLcdScene(build.ordered);

  const hasVolt = set.has("voltmeter");
  const hasDualTx = set.has("dual-tx-meter");
  const hasSoftPages = set.has("softkey-pages");
  const hasScopeAuto = set.has("scope-auto-level");
  const hasSwrHold = set.has("swr-hold");
  const hasSMeterHold = set.has("s-meter-hold");
  const hasFmSmeter = set.has("fm-smeter");
  const hasCwWpmBadge = set.has("cw-wpm-badge");
  const hasUs60m = set.has("us-60m-vfo");
  const hasBandBadge = set.has("band-badge");
  const hasVoiceRepeat = set.has("voice-memory-repeat");
  const hasKeyBus = set.has("key-bus");

  const displayZones = [
    {
      zone: "Top-left & side badges",
      stock: "Operating mode (USB, LSB, CW-U, DATA-U, FM, AM) and active VFO/Memory indicator.",
      detail: hasSoftPages
        ? "Shows the active soft-key page badge (P1 for mode-specific keys, P2 for universal keys) alongside operating mode and VFO/Memory status."
        : "Shows the active operating mode (USB, LSB, CW-U, DATA-U, FM, AM) and VFO/Memory indicator.",
      modIds: [hasSoftPages && "softkey-pages"].filter(Boolean),
    },
    {
      zone: "Top-right status",
      stock: "Blank during normal receive (or transient status tags).",
      detail:
        (hasVolt
          ? "Live DC supply voltage (for example 13.8 V on RX and 13.4 V under TX load) stays visible continuously so you can watch battery sag in the field."
          : "Remains clear during normal receive on stock firmware.") +
        (hasVoiceRepeat
          ? " During SSB voice CQ repeat, Voice CQ Repeat shows RPT TX and a live per-second RX countdown (RPT 1s–RPT59s, R 1:00–R 5:00) in the top-right PLAY banner (coexisting cleanly with Voltmeter)."
          : "") +
        (hasUs60m ? " On eligible US 60 m frequencies, Badge Bus also surfaces 60M / CH1–CH5 or 9W." : ""),
      modIds: [hasVolt && "voltmeter", hasVoiceRepeat && "voice-memory-repeat", hasUs60m && "us-60m-vfo"].filter(Boolean),
    },
    {
      zone: "Center frequency & meter bar",
      stock: "Primary VFO frequency and single bar graph (S-meter on RX; selected PO/SWR/ALC/COMP/ID/VDD meter on TX).",
      detail:
        "Primary frequency readout with the live S-meter on receive" +
        (hasBandBadge
          ? " (Momentary Band Badge briefly flashes the active meter band — for example 20M — in a centered top-center toast for ~2 s on every RX band change)"
          : "") +
        (hasFmSmeter
          ? " (with Menu 19-32 FM SMETER set to DSP, FM/FM-N LCD readings use the 11-point DSP calibration matching CAT SM0;)"
          : "") +
        ". On transmit, " +
        (hasDualTx
          ? "two live TX meters render simultaneously (for example PO + SWR or ALC + PO), restoring VFO-B cleanly when you unkey"
          : "displays the single TX meter selected in F-LIST → MTR") +
        (hasSMeterHold
          ? "; during TX only (first 5 s by default; configurable OFF / 3s–10s in Menu 19-09 TX SMETER HOLD, separate from stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar), S-Meter Hold shows the peak S-meter reading from your last 5 s of RX as a single plain row (S0–S9 or +10–+60) in the right badge column (cleared on unkey)"
          : "") +
        (hasSwrHold
          ? (hasSMeterHold
              ? ", and after unkeying, SWR Hold shows the highest valid TX SWR in plain text preferring the right badge column (default 10 s; configurable OFF / 3s–15s in Menu 19-08)."
              : "; after unkeying, SWR Hold shows the highest valid TX SWR in plain text preferring the right badge column (default 10 s; configurable OFF / 3s–15s in Menu 19-08).")
          : ".") +
        (hasCwWpmBadge
          ? " In CW and CW-R modes, CW WPM Badge shows your live keyer speed (WPM / 4–60) in plain non-inverted text in the right badge column (Menu 19-33, default ON)."
          : ""),
      modIds: [hasBandBadge && "band-badge", hasFmSmeter && "fm-smeter", hasDualTx && "dual-tx-meter", hasSMeterHold && "s-meter-hold", hasSwrHold && "swr-hold", hasCwWpmBadge && "cw-wpm-badge"].filter(Boolean),
    },
    {
      zone: "Bottom soft-key strip",
      stock: "Labels for [A], [B], [C] plus the [CLAR] indicator box.",
      detail:
        "Labels directly above [A], [B], [C] show what a single tap runs right now" +
        (hasKeyBus ? "; holding [F] briefly swaps the strip to live Shift previews (Menu Favorites and PG1/PG2) before you press a chord target." : ".") +
        (hasScopeAuto ? " On the Band Scope screen, [C] cycles LV1 → LV2 → LV3 → AUT (inverted when automatic scaling is active)." : ""),
      modIds: [hasKeyBus && "key-bus", hasScopeAuto && "scope-auto-level"].filter(Boolean),
    },
  ];

  const rearItems = [
    {
      port: "USB (Enhanced vs. Standard COM ports)",
      detail:
        "A single USB cable exposes two virtual serial ports via the Silicon Labs CP2105 bridge. Use the Enhanced port for CAT control, Presets, Version Decoder, and panadapter; use the Standard port for PTT/CW DTR/RTS keying when configured in Menus 07-12 / 08-10 / 11-08.",
    },
    {
      port: "Rear PGM Switch (Normal = RIGHT)",
      detail:
        "Keep the recessed rear PGM switch to the RIGHT for all normal operating, CAT, Presets, and FRAM backups. Move it LEFT only while flashing MAIN firmware with DC power cycled—never touch it while powered on.",
    },
    {
      port: "DATA / TUNER / KEY / ANT",
      detail:
        "6-pin mini-DIN RTTY/DATA carries fixed-level audio and PTT for digital interfaces; TUNER connects FC-50 or ATAS accessories (configure Menu 16-15); KEY accepts straight key or paddles (Menu 04-01); SO-239 ANT expects a 50 Ω load.",
    },
  ];

  const operatingChapters = buildOperatingChapters(modIds, { menuBusItems, menuBusEnabled, profilesVersion });

  const chapters = [
    {
      number: 1,
      id: "tour",
      kind: "tour",
      title: "Getting to Know Your FT-891",
      shortTitle: "Radio & Display Tour",
      summary: "Front-panel map, operating display anatomy, indicator LED, and rear connections.",
      sections: [
        { id: "tour-panel", title: "Front-Panel Map (Click Any Control)" },
        { id: "tour-display", title: "Reading the Operating Display" },
        { id: "tour-rear", title: "LED Indicator & Rear Connections" },
      ],
      displayZones,
      rearItems,
      lcdScenes,
    },
    {
      number: 2,
      id: "controls",
      kind: "controls",
      title: "How the Controls Work Together",
      shortTitle: "Controls & Front-Panel Reference",
      summary: "One unified mental model for [F], Shift chords, soft keys, MULTI, and every physical control.",
      sections: [
        { id: "controls-grammar", title: "Unified Control Grammar" },
        ...(grammar.shiftChords.length > 0 ? [{ id: "controls-chords", title: "Shift & Modifier Chords" }] : []),
        ...CONTROL_ZONES.map((z) => ({ id: `zone-${z.id}`, title: z.title })),
      ],
      grammar,
      zones: CONTROL_ZONES,
      controls,
    },
    ...operatingChapters.map((ch) => ({ ...ch, kind: "playbook" })),
    {
      number: 2 + operatingChapters.length + 1,
      id: "reference",
      kind: "reference",
      title: "Complete Menu, Function & Build Reference",
      shortTitle: "Reference Appendices",
      summary:
        customMenuCount > 0
          ? `All 159 stock menus plus ${customMenuCount} Group 19 MODS menu${customMenuCount === 1 ? "" : "s"} (CAT EX19XX), all 43 F-LIST functions + MODS tools, and active build records.`
          : "All 159 numbered menus with build-aware notes, all 43 F-LIST functions + MODS tools, and active build records.",
      sections: [
        {
          id: "reference-menus",
          title:
            customMenuCount > 0
              ? `Numbered Menu Reference (01-01 – ${lastMenuId})`
              : "Numbered Menu Reference (01-01 – 18-03)",
        },
        { id: "reference-functions", title: "F-LIST Functions & MODS Tools" },
        { id: "reference-build", title: "Active Build, Backup & Recovery" },
      ],
      menuSections,
      functions,
    },
  ];

  return {
    build,
    chapters,
    controls,
    grammar,
    menuSections,
    functions,
  };
}
