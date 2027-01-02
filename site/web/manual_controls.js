/**
 * Pure, DOM-free FT-891 Holistic Operating Manual control, grammar, menu, and
 * function models. Synthesizes stock Yaesu FT-891 operation with any active set
 * of Open Firmware catalog mods so every physical control, Shift chord, menu
 * item, and F-LIST function has one unified explanation.
 *
 * Clean-room MIT implementation.
 */

import {
  GRID_PROVIDERS,
  PATCH_BY_ID,
  RECOMMENDED_PATCH_IDS,
  canonicalOrderPatchIds,
} from "./catalog.js";
import {
  MENU_BUS_ITEMS,
  activeMenuBusItems,
  formatMenuBusCatSyntax,
  formatMenuBusDefault,
  formatMenuBusValue,
} from "./menu_bus_data.js";
import { menuRegistry } from "./preset_menu_registry.js";
import { actions } from "./preset_model.js";
import { actionInfo, actionSearchTags } from "./preset_search.js";

export const MENU_SECTIONS = Object.freeze([
  { id: "01", title: "01 · AGC", summary: "Automatic gain control hang delays." },
  { id: "02", title: "02 · Display", summary: "LCD contrast, lighting, peak hold, CW tuning LED, and pop-ups." },
  { id: "03", title: "03 · DVS Voice", summary: "Recorded voice memory playback levels (RX and TX)." },
  { id: "04", title: "04 · Keyer", summary: "CW keyer type, paddle polarity, weighting, beacon, contest serials, and CW memories." },
  { id: "05", title: "05 · General", summary: "Noise blanker, beep, RF/SQL knob, CAT serial, scan, clarifier mode, APO, and fan." },
  { id: "06", title: "06 · Mode AM", summary: "AM receive filter cuts, mic source, rear output, and PTT input." },
  { id: "07", title: "07 · Mode CW", summary: "CW receive filter cuts, sideband, break-in, rise time, pitch offset, and USB keying." },
  { id: "08", title: "08 · Mode DATA", summary: "Digital mode selection, PSK/OTHERS offsets, receive cuts, audio/PTT routing, and sideband." },
  { id: "09", title: "09 · Mode FM", summary: "FM audio routing, repeater shifts (28/50 MHz), and DCS polarity." },
  { id: "10", title: "10 · Mode RTTY", summary: "RTTY receive cuts, keying/polarity, shift, mark tone, and sideband." },
  { id: "11", title: "11 · Mode SSB", summary: "SSB receive cuts, mic/PTT routing, SSB BFO sideband, and TX filter." },
  { id: "12", title: "12 · Tuning / DSP", summary: "CW APF width, Contour gain/width, and manual Notch width." },
  { id: "13", title: "13 · Scope", summary: "Built-in LCD band scope sweep interval and span." },
  { id: "14", title: "14 · Dial & Steps", summary: "Quick Dial steps, mode VFO dial steps, dial resolution, and channel steps." },
  { id: "15", title: "15 · TX Audio EQ", summary: "Parametric microphone and speech processor equalizers." },
  { id: "16", title: "16 · TX Power & Audio", summary: "Per-band/mode RF power limits, mic/rear gains, tuner/ATAS, VOX, and emergency channel." },
  { id: "17", title: "17 · Reset", summary: "Menu, memory, and full factory resets." },
  { id: "18", title: "18 · Version", summary: "MAIN, DSP, and LCD (PANEL) firmware version readout." },
]);

export const CONTROL_ZONES = Object.freeze([
  {
    id: "under-lcd",
    title: "Under-LCD Control Row",
    summary: "The five buttons directly beneath the display handle function menus, soft keys, Shift layers, and Clarifier.",
  },
  {
    id: "knobs",
    title: "Rotary Knobs & Dials",
    summary: "Main VFO tuning, MULTI push-and-turn parameter editing, and audio / RF gain.",
  },
  {
    id: "top-edge",
    title: "Top-Edge Keys",
    summary: "Band/mode selection, fast tuning, VFO/memory management, Quick Memory Bank, and Power/Lock.",
  },
]);

function toModSet(modIds) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  return { ordered, set: new Set(ordered) };
}

function has(set, id) {
  return set.has(id);
}

function modsList(set, ids) {
  return ids.filter((id) => set.has(id));
}

function formatMenuValue(value) {
  if (!value) return "—";
  if (value.type === "enum") {
    return value.options.join(" / ");
  }
  if (value.type === "integer") {
    const unit = value.unit ? ` ${value.unit}` : "";
    if (value.allowed && value.allowed.length > 0) {
      if (value.allowed[0] === 0 && value.allowed.length > 2) {
        return `OFF, ${value.allowed[1]}–${value.max}${unit} (${value.step}${unit} steps)`;
      }
      return `${value.min}–${value.max}${unit}`;
    }
    const step = value.step && value.step !== 1 ? ` (step ${value.step}${unit})` : "";
    return `${value.min}–${value.max}${unit}${step}`;
  }
  return "—";
}

/**
 * Unified operating grammar explaining how [F], Shift chords, soft-key banks,
 * MULTI, and Main VFO fit together for the selected firmware build.
 */
export function buildControlGrammar(modIds = RECOMMENDED_PATCH_IDS) {
  const { set } = toModSet(modIds);
  const hasKeyBus = has(set, "key-bus");
  const hasFav = has(set, "menu-favorites");
  const hasSoftPages = has(set, "softkey-pages");
  const hasModeKeys = has(set, "modekeys");
  const hasShiftMulti = has(set, "shift-multi");
  const hasProfiles = has(set, "profiles");
  const hasQuickTune = has(set, "quick-tune");
  const hasSweep = has(set, "swr-sweep");
  const hasDynamicPower = has(set, "dynamic-power");
  const hasWspr = has(set, "wspr-beacon");
  const hasSotamat = has(set, "sotamat");
  const hasRxEq = has(set, "rx-eq");
  const hasModsPage = hasProfiles || hasQuickTune || hasSweep || hasDynamicPower || hasWspr || hasSotamat || hasRxEq;
  const grammarModTools = [
    hasProfiles && "PROFL",
    hasQuickTune && "QTUNE",
    hasSweep && "SWEEP",
    hasDynamicPower && "PWR",
    hasWspr && "WSPR",
    hasSotamat && "SMAT",
    hasRxEq && "EQ",
  ].filter(Boolean);
  const hasBandKey = has(set, "band-key");
  const hasBandUpDown = has(set, "bandupdown");
  const hasBandUp = hasBandKey || hasBandUpDown;
  const hasModeSelect = has(set, "mode-select");
  const hasModsModeTool = hasModeSelect && (hasModsPage || has(set, "cw-decode") || has(set, "function-pages"));
  const hasSmartQDial = has(set, "smart-quick-dial");
  const hasFineQDial = has(set, "quickdial_fine");
  const hasClarXit = has(set, "clar-xit");
  const busActive = GRID_PROVIDERS.some((p) => p.id === "menu-bus") || set.has("menu-bus");
  const customItems = activeMenuBusItems([...set], { menuBusEnabled: busActive });
  const menuRangeText = customItems.length > 0
    ? `01-01 through 18-03, plus Group 19 MODS (${customItems[0].menu}–${customItems[customItems.length - 1].menu})`
    : "01-01 through 18-03";

  const fTiming = [
    {
      gesture: "Quick tap [F]",
      result: hasModsPage
        ? `Cycles forward through F-LIST quick-function pages and reaches the MODS tool page (${grammarModTools.join(", ")}). Inside F-LIST or MODS, hold [F] briefly (~0.5 s until the short cue click, then release before 1.0 s) to step backward to the previous enabled page; hold [F] (~1.0 s) to exit back to RX.`
        : "Opens and cycles through the F-LIST quick-function pages. Tap again or push MULTI to edit a highlighted function.",
      modIds: hasModsPage ? modsList(set, ["profiles", "quick-tune", "swr-sweep", "dynamic-power"]) : [],
    },
    ...(hasKeyBus
      ? [
          {
            gesture: "Short hold [F] (0.25–2 s)",
            result:
              "Activates the [F]-Shift layer and previews active Shift labels above the soft keys. Press a chord target while holding [F], or release [F] alone to cancel without opening Menu.",
            modIds: ["key-bus"],
          },
          {
            gesture: "Long hold [F] (~2 s)",
            result:
              `Opens the numbered Menu list (${menuRangeText}). Turn MULTI to scroll, push MULTI to edit, push MULTI to save, and tap [F] to exit.`,
            modIds: ["key-bus"],
          },
        ]
      : [
          {
            gesture: "Hold [F] (~1 s)",
            result:
              `Opens the numbered Menu list (${menuRangeText}). Turn MULTI to scroll, push MULTI to edit, push MULTI to save, and tap [F] to exit.`,
            modIds: [],
          },
        ]),
  ];

  const shiftChords = [];
  if (hasFav) {
    shiftChords.push({
      chord: "Hold [F] + tap [A] / [B] / [C]",
      action: "Menu Favorites",
      detail:
        "Triggers your 3 programmable favorites (defaults: [A] DNR, [B] IPO, [C] WDH). Rebind to any numbered Menu row, supported F-LIST function, or MODS → PWR (04-01, 11-07, 16-01–16-06, and PWR edit live with MULTI).",
      modIds: ["menu-favorites"],
    });
  }
  if (hasSoftPages) {
    shiftChords.push({
      chord: "Hold [F] + tap [CLAR]",
      action: "Flip Soft-Key Page (P1 ↔ P2)",
      detail:
        "Switches [A]/[B]/[C] between Mode-Specific Page 1 (separate sets for SSB, CW, DATA, FM/AM) and Universal Page 2 (shared across all modes). P1/P2 shows on the left of the LCD.",
      modIds: ["softkey-pages"],
    });
  }
  if (hasShiftMulti) {
    shiftChords.push({
      chord: "Hold [F] + turn MULTI",
      action: "Shift MULTI Live Adjust",
      detail:
        "Adjusts your assigned favorite setting directly from RX without leaving the main screen (defaults to active-band/mode TX Power, or any Menu 01-01–16-23 / adjustable F-LIST item).",
      modIds: ["shift-multi"],
    });
  }
  if (hasBandUp) {
    shiftChords.push({
      chord: "Hold [FAST] + tap [BAND]",
      action: hasBandKey ? "Band Down (UP-DN only)" : "One-Press Band Down",
      detail: hasBandKey
        ? "Set Menu 19-05 BAND KEY to UP-DN first. Tap [BAND] to step up or hold [FAST] and tap [BAND] repeatedly to step down (blocked during TX). PICKER is the default."
        : "Steps down one amateur band on release (blocked during TX). Plain tap [BAND] steps up; [BAND]+[A/B] or [V/M] skips stepping for EQ chords (holding [BAND] no longer opens MODE SELECT in v3.0 — use " +
          (hasModsModeTool ? "MODS → MODE or CAT MD0<mode>;, e.g. MD02; for USB)." : "CAT MD0<mode>;, e.g. MD02; for USB, or add Mode & Sideband Select with a MODS tool for MODS → MODE)."),
      modIds: modsList(set, ["band-key", "bandupdown"]),
    });
  }

  let softKeySummary =
    "Stock FT-891 shares a single set of three front-panel soft keys ([A], [B], [C]) across every operating mode. Hold any key inside F-LIST to assign a new function.";
  let softKeyMods = [];
  if (hasSoftPages) {
    softKeySummary =
      "Hybrid Soft Keys gives you 15 plain one-tap shortcuts: Page 1 (P1) automatically switches [A]/[B]/[C] whenever you change mode groups (SSB, CW, DATA/RTTY, FM/AM), while Page 2 (P2) is a universal bank shared across all modes (flip with [F]+[CLAR]). You can bind F-LIST functions, numbered Menus, or MODS tools.";
    softKeyMods = ["softkey-pages"];
  } else if (hasModeKeys) {
    softKeySummary =
      "Per-Mode Soft Keys keeps four independent [A]/[B]/[C] banks—one each for SSB, CW, DATA/RTTY, and FM/AM—switching automatically when you change modes.";
    softKeyMods = ["modekeys"];
  }

  const tuningSummary = hasSmartQDial
    ? "Press MULTI once on VFO to arm Smart Quick Dial for coarse grid jumps (AUTO steps 500 Hz in CW/DATA/RTTY and 1 kHz in SSB), then fine-tune with the Main VFO knob without cancelling Quick Dial."
    : hasFineQDial
      ? "Menu 14-01 QUICK DIAL includes fine 1, 5, and 10 kHz steps (default 10 kHz) alongside stock 50, 100, and 500 kHz."
      : "Turn Main VFO for fine tuning (toggle [FAST] for 10× step). Press MULTI on VFO for stock coarse Quick Dial jumps (50/100/500 kHz in Menu 14-01).";

  const clarSummary = hasClarXit
    ? "Tap [CLAR] for your saved Menu 05-18 mode (typically RIT) or to turn Clarifier off; hold [CLAR] (~1 s) from OFF for temporary XIT, or while ON to toggle RX ↔ TX without touching Menu 05-18."
    : "Tap [CLAR] to toggle Clarifier using your saved Menu 05-18 mode (RX, TX, or TRX). Turn MULTI while focused to shift offset; hold MULTI to zero.";

  return {
    fTiming,
    shiftChords,
    softKeySummary,
    softKeyMods,
    tuningSummary,
    tuningMods: modsList(set, ["smart-quick-dial", "quickdial_fine", "vfo-dial-steps"]),
    clarSummary,
    clarMods: modsList(set, ["clar-xit"]),
  };
}

/**
 * Synthesize one unified, build-aware reference entry for every physical
 * front-panel control on the FT-891 (16 controls across 3 zones).
 */
export function buildControlReference(modIds = RECOMMENDED_PATCH_IDS) {
  const { set } = toModSet(modIds);

  const hasKeyBus = has(set, "key-bus");
  const hasFav = has(set, "menu-favorites");
  const hasSoftPages = has(set, "softkey-pages");
  const hasModeKeys = has(set, "modekeys");
  const hasShiftMulti = has(set, "shift-multi");
  const hasProfiles = has(set, "profiles");
  const hasQuickTune = has(set, "quick-tune");
  const hasSweep = has(set, "swr-sweep");
  const hasDynamicPower = has(set, "dynamic-power");
  const hasWspr = has(set, "wspr-beacon");
  const hasSotamat = has(set, "sotamat");
  const hasRxEq = has(set, "rx-eq");
  const hasModsPage = hasProfiles || hasQuickTune || hasSweep || hasDynamicPower || hasWspr || hasSotamat || hasRxEq;
  const canBindMods = hasSoftPages && hasModsPage;
  const hasBandKey = has(set, "band-key");
  const hasBandUpDown = has(set, "bandupdown");
  const hasBandUp = hasBandKey || hasBandUpDown;
  const hasBandBadge = has(set, "band-badge");
  const hasModeSelect = has(set, "mode-select");
  const hasModsModeTool = hasModeSelect && (hasModsPage || has(set, "cw-decode") || has(set, "function-pages"));
  const hasBandFilters = has(set, "band-filters");
  const hasIfShift = has(set, "ifshift_preserve");
  const hasSmartQDial = has(set, "smart-quick-dial");
  const hasFineQDial = has(set, "quickdial_fine");
  const hasVfoSteps = has(set, "vfo-dial-steps");
  const hasVfoAccel = has(set, "vfo-accel");
  const hasClarXit = has(set, "clar-xit");
  const hasScopeAuto = has(set, "scope-auto-level");
  const hasVoiceRepeat = has(set, "voice-memory-repeat");
  const hasWaitDefer = has(set, "waitdefer");
  const hasUs60m = has(set, "us-60m-vfo");
  const busActive = GRID_PROVIDERS.some((p) => p.id === "menu-bus") || set.has("menu-bus");
  const customItems = activeMenuBusItems([...set], { menuBusEnabled: busActive });
  const menuRangeText = customItems.length > 0
    ? `01-01 through 18-03, plus Group 19 MODS (${customItems[0].menu}–${customItems[customItems.length - 1].menu})`
    : "01-01 through 18-03";

  const modTools = [
    hasProfiles && "PROFL",
    hasQuickTune && "QTUNE",
    hasSweep && "SWEEP",
    hasDynamicPower && "PWR",
    hasWspr && "WSPR",
    hasSotamat && "SMAT",
    hasRxEq && "EQ",
  ].filter(Boolean);

  const softKeyCard = (letter, id, favDefault, favDesc, extraNote) => {
    const gestures = [
      {
        trigger: `Tap [${letter}] (normal RX)`,
        effect: hasSoftPages
          ? `Runs the ${letter} shortcut shown directly above on the LCD. Page 1 (P1) swaps automatically by mode (SSB, CW, DATA/RTTY, FM/AM); Page 2 (P2) is universal across all modes.`
          : hasModeKeys
            ? `Runs the ${letter} shortcut shown above for your current operating mode (SSB, CW, DATA/RTTY, and FM/AM each keep their own bank).`
            : `Runs the ${letter} quick-function shortcut displayed directly above on the LCD.`,
        modIds: hasSoftPages ? ["softkey-pages"] : hasModeKeys ? ["modekeys"] : [],
      },
      {
        trigger: `Hold [${letter}] in F-LIST`,
        effect: hasSoftPages
          ? `Assigns the highlighted F-LIST function to [${letter}] on the active page and mode bank.`
          : hasModeKeys
            ? `Assigns the highlighted F-LIST function to [${letter}] for the current operating mode and saves immediately across power-off.`
            : `Replaces [${letter}] with the highlighted F-LIST function.`,
        modIds: hasSoftPages ? ["softkey-pages"] : hasModeKeys ? ["modekeys"] : [],
      },
    ];

    if (hasSoftPages) {
      gestures.push({
        trigger: `Tap [${letter}] twice in Menu browse`,
        effect:
          "Binds the highlighted numbered Menu item directly to this soft key on the active bank (tap once, verify the bank prompt after ~0.25 s, then tap again to save).",
        modIds: ["softkey-pages"],
      });
    }

    if (canBindMods) {
      const txTools = [hasQuickTune && "QTUNE", hasSweep && "SWEEP"].filter(Boolean);
      gestures.push({
        trigger: `On MODS page: tap [CLAR] → hold [${letter}]`,
        effect:
          `Binds the MODS grid to [${letter}]` +
          (hasDynamicPower ? "; hold directly on PWR for dynamic TX power" : "") +
          (txTools.length ? `; hold directly on ${txTools.join(" or ")} to bind that TX tool (caution: a plain press on RX can transmit)` : "") +
          ".",
        modIds: modsList(set, ["softkey-pages", "profiles", "quick-tune", "swr-sweep", "dynamic-power"]),
      });
    }

    if (hasFav) {
      gestures.push({
        trigger: `Hold [F] + tap [${letter}]`,
        effect: `Runs Menu Favorite ${letter} (default: ${favDefault} — ${favDesc}). Rebind to any Menu row, supported F-LIST function, or MODS → PWR; live-editable targets (04-01, 11-07, 16-01–16-06, PWR) adjust directly with MULTI.${extraNote ? ` ${extraNote}` : ""}`,
        modIds: ["menu-favorites"],
      });
    }

    if (letter === "C" && hasScopeAuto) {
      gestures.push({
        trigger: "Tap [C] on Band Scope",
        effect:
          "Cycles built-in LCD band scope level: LV1 → LV2 → LV3 → AUT (default ON, inverted badge). AUT tracks the noise floor and stretches signals cleanly across all 25 bar pixels.",
        modIds: ["scope-auto-level"],
      });
    }

    if (hasVoiceRepeat) {
      gestures.push({
        trigger: `Hold [${letter}] (~1 s) on bound CH1–CH5 (or FH-2 1–5) on USB/LSB simplex`,
        effect:
          "Starts repeating voice-memory CQ playback using Menu 19-18 VMR DELAY (1s–5m, default 5s) and Menu 19-19 VMR REPEATS (INF default, or 1–10) when F-LIST PB is ON and the radio is on idle USB/LSB simplex RX (works on plain [A]/[B]/[C] soft keys bound to CH1–CH5 and directly on FH-2 keypad buttons 1–5), showing RPT TX and live countdown in the top-right PLAY banner. F-LIST, FH-2 MEM recording, direct frequency entry, and Shift favorites stay stock; tap PTT or any front-panel/FH-2 key to stop immediately.",
        modIds: ["voice-memory-repeat"],
      });
    }

    const touching = modsList(set, [
      "softkey-pages",
      "modekeys",
      "menu-favorites",
      ...(canBindMods ? ["profiles", "quick-tune", "swr-sweep", "dynamic-power"] : []),
      ...(letter === "C" ? ["scope-auto-level"] : []),
      "voice-memory-repeat",
    ]);

    return {
      id,
      fpId: id,
      zone: "under-lcd",
      label: `[${letter}] Soft Key`,
      shortLabel: `[${letter}]`,
      role: hasFav ? `Soft Key · [F]+${letter} Favorite` : hasSoftPages ? "Hybrid Soft Key (P1/P2)" : hasModeKeys ? "Per-Mode Soft Key" : "Programmable Soft Key",
      summary: hasSoftPages
        ? `One-tap access to the ${letter === "A" ? "1st" : letter === "B" ? "2nd" : "3rd"} LCD slot on Mode Page 1 or Universal Page 2` +
          (hasFav ? `, plus Shift Favorite [${letter}] (${favDefault} by default).` : ".")
        : hasFav
          ? `Triggers the ${letter === "A" ? "1st" : letter === "B" ? "2nd" : "3rd"} LCD soft key, and opens Menu Favorite ${letter} (${favDefault}) when chorded with [F].`
          : `Triggers the ${letter === "A" ? "1st" : letter === "B" ? "2nd" : "3rd"} soft-key label shown directly above on the LCD.`,
      stockSummary: `Triggers the ${letter === "A" ? "1st" : letter === "B" ? "2nd" : "3rd"} global soft-key shortcut shown above on the LCD; hold in F-LIST to reassign.`,
      gestures,
      tips: hasFav
        ? ["To rebind a Menu Favorite in Menu browse (not editing), hold [A], [B], or [C] (~1 s) until it beeps; in F-LIST or MODS → PWR, press [F] + [A]/[B]/[C]; or edit visually in Presets."]
        : [],
      modEnhanced: touching.length > 0,
      touchingMods: touching,
      panelSpec: {
        controls: hasFav
          ? [
              { id: "f", action: "hold", label: "SHIFT" },
              { id, action: "tap", label: letter },
            ]
          : [{ id, action: "tap", label: letter }],
        chord: hasFav ? ["f", id] : undefined,
        lcdZone: "softkeys",
        lcdLabel: hasSoftPages ? "P1 / P2 SOFT KEYS" : hasFav ? `[F]+${letter} = ${favDefault}` : "SOFT KEYS",
      },
      simulatorDemo: hasFav ? "menu-favorites" : hasSoftPages ? "softkey-pages" : "",
    };
  };

  const controls = [
    // ── Under-LCD Control Row ──
    {
      id: "f",
      fpId: "f",
      zone: "under-lcd",
      label: "[F] Function / Shift",
      shortLabel: "[F]",
      role: hasKeyBus ? "F-LIST · Shift Modifier · Menu" : "F-LIST & Menu",
      summary: hasKeyBus
        ? "Your hub for quick functions, Shift chords, and the numbered Menu: tap for F-LIST" +
          (hasModsPage ? " & MODS" : "") +
          ", short-hold (0.25–2 s) for Shift chords, or hold ~2 s for the numbered Menu."
        : "Quick tap opens and cycles F-LIST quick-function pages; hold ~1 s opens the numbered Menu list.",
      stockSummary: "Tap opens F-LIST; hold ~1 s opens the numbered Menu list.",
      gestures: [
        {
          trigger: "Quick tap [F]",
          effect: hasModsPage
            ? `Cycles forward through F-LIST pages and includes the MODS page (${modTools.join(", ")}). Hold [F] briefly (~0.5 s cue click, release before 1.0 s) while on a stock F-LIST or MODS page to step backward to the previous enabled page; hold [F] (~1.0 s) to exit back to RX.`
            : "Opens and cycles through F-LIST quick-function pages.",
          modIds: hasModsPage ? modsList(set, ["profiles", "quick-tune", "swr-sweep", "dynamic-power"]) : [],
        },
        ...(hasKeyBus
          ? [
              {
                trigger: "Short hold [F] (0.25–2 s)",
                effect:
                  "Shows live Shift previews above the bottom row and arms Shift chords ([F]+[A/B/C], [F]+[CLAR], [F]+turn MULTI, etc.). Releasing [F] alone before 2 s cancels cleanly.",
                modIds: ["key-bus"],
              },
              {
                trigger: "Long hold [F] (~2 s)",
                effect: `Opens the numbered Menu list (${menuRangeText}).`,
                modIds: ["key-bus"],
              },
            ]
          : [
              {
                trigger: "Hold [F] (~1 s)",
                effect: `Opens the numbered Menu list (${menuRangeText}).`,
                modIds: [],
              },
            ]),
      ],
      tips: hasKeyBus
        ? ["If you ever just want Menu 18-01 MAIN or Group 19 MODS settings, keep holding [F] past the Shift preview until the numbered Menu appears (~2 s)."]
        : ["Hold [F] (~1 s) and scroll to 18-01 MAIN to inspect your firmware version."],
      modEnhanced: hasKeyBus || hasModsPage,
      touchingMods: modsList(set, ["key-bus", "menu-favorites", "softkey-pages", "shift-multi", "profiles", "quick-tune", "swr-sweep", "dynamic-power"]),
      panelSpec: {
        controls: [{ id: "f", action: hasKeyBus ? "hold" : "tap", alsoTap: hasKeyBus, label: "[F]" }],
        lcdZone: hasKeyBus ? "softkeys" : "banner",
        lcdLabel: hasKeyBus ? "SHIFT · 2s MENU" : "F-LIST / MENU",
      },
      simulatorDemo: hasKeyBus ? "shift-preview" : "",
    },
    softKeyCard("A", "a", "DNR", "Digital Noise Reduction", ""),
    softKeyCard("B", "b", "IPO", "IPO / Preamp", ""),
    softKeyCard("C", "c", "WDH", "Filter Width", ""),
    {
      id: "clar",
      fpId: "clar",
      zone: "under-lcd",
      label: "[CLAR] Clarifier",
      shortLabel: "CLAR",
      role: hasClarXit && hasSoftPages
        ? "RIT · Hold XIT · [F] Page Flip"
        : hasClarXit
          ? "RIT · Hold Temporary XIT"
          : hasSoftPages
            ? "Clarifier · [F] Page Flip"
            : "Clarifier (RIT/XIT)",
      summary:
        "Toggles the Clarifier (RIT/XIT) in normal RX" +
        (hasClarXit ? ", long-press (~1 s) engages temporary XIT or flips RX ↔ TX without modifying Menu 05-18" : "") +
        (hasSoftPages ? ", and [F]+[CLAR] flips between Page 1 and Page 2 soft keys." : "."),
      stockSummary: "Toggles Clarifier (RIT/XIT/TRX per Menu 05-18). Resets a Menu item to its default while editing.",
      gestures: [
        {
          trigger: "Tap [CLAR] (normal RX)",
          effect: hasClarXit
            ? "From OFF, turns Clarifier ON in your saved Menu 05-18 mode (preserving offset). From ON, turns Clarifier OFF and clears any temporary XIT override."
            : "Toggles Clarifier ON or OFF using your saved Menu 05-18 CLAR SELECT mode (RX, TX, or TRX).",
          modIds: hasClarXit ? ["clar-xit"] : [],
        },
        ...(hasClarXit
          ? [
              {
                trigger: "Hold [CLAR] (~1 s) on RX",
                effect:
                  "From OFF, turns Clarifier ON directly in temporary TX (XIT) mode with a confirmation beep. While ON, flips RX ↔ TX while keeping the offset intact—without altering saved Menu 05-18.",
                modIds: ["clar-xit"],
              },
            ]
          : []),
        ...(hasSoftPages
          ? [
              {
                trigger: "Hold [F] + tap [CLAR]",
                effect: "Flips soft keys [A]/[B]/[C] between Mode-Specific Page 1 (P1) and Universal Page 2 (P2).",
                modIds: ["softkey-pages"],
              },
            ]
          : []),
        ...(canBindMods
          ? [
              {
                trigger: "Tap [CLAR] on MODS page",
                effect: "Enters BIND MODS mode so you can hold [A], [B], or [C] to assign the MODS grid to a soft key. Tap again to cancel.",
                modIds: ["softkey-pages"],
              },
            ]
          : []),
        {
          trigger: "Tap [CLAR] while editing a Menu item",
          effect: "Resets the currently edited Menu setting back to its default value (stock behavior).",
          modIds: [],
        },
      ],
      tips: [
        "Hold MULTI while Clarifier is focused (or send CAT RC;) to zero the Clarifier offset back to 0 Hz.",
        ...(hasClarXit ? ["Temporary XIT automatically clears whenever you turn Clarifier off, change bands, swap VFOs, or recall a memory."] : []),
      ],
      modEnhanced: hasClarXit || hasSoftPages,
      touchingMods: modsList(set, ["clar-xit", "softkey-pages"]),
      panelSpec: {
        controls: hasSoftPages
          ? [
              { id: "f", action: "hold", label: "SHIFT" },
              { id: "clar", action: hasClarXit ? "hold" : "tap", label: "CLAR" },
            ]
          : [{ id: "clar", action: hasClarXit ? "hold" : "tap", label: "CLAR" }],
        chord: hasSoftPages ? ["f", "clar"] : undefined,
        lcdZone: "softkeys",
        lcdLabel: hasClarXit ? "RIT / HOLD XIT" : hasSoftPages ? "PG1 <-> PG2" : "CLARIFIER",
      },
      simulatorDemo: hasClarXit ? "clar-xit" : hasSoftPages ? "softkey-pages" : "",
    },

    // ── Rotary Knobs & Dials ──
    {
      id: "vfo",
      fpId: "vfo",
      zone: "knobs",
      label: "MAIN DIAL (VFO)",
      shortLabel: "MAIN",
      role: hasVfoSteps || hasSmartQDial ? "Fine & Grid-Snapped Tuning" : "Main VFO Tuning",
      summary:
        "Tunes the active VFO frequency" +
        (hasVfoSteps ? " with expanded step sizes in Menu 14-02/14-03/14-05 (including 50 Hz, 100 Hz, and 10 Hz / 1 kHz grid-snapped FAST)" : "") +
        (hasSmartQDial ? " and pairs seamlessly with sticky MULTI Quick Dial without disarming it." : "."),
      stockSummary: "Tunes the active VFO frequency (steps set in Menu 14-02 through 14-05; FAST multiplies by 10×).",
      gestures: [
        {
          trigger: "Turn MAIN DIAL",
          effect: hasVfoSteps
            ? "Fine-tunes the active frequency. With VFO Dial Steps, choosing 10Hz/1kHz in Menu 14-02 (SSB), 14-03 (AM), or 14-05 (CW/DATA/RTTY) keeps 10 Hz precision normally and jumps on clean 1 kHz grid boundaries when [FAST] is on."
            : "Tunes the operating frequency using the active mode's Menu 14-02..14-05 step size.",
          modIds: hasVfoSteps ? ["vfo-dial-steps"] : [],
        },
        ...(hasVfoAccel
          ? [
              {
                trigger: "Spin MAIN DIAL briskly (simplex SSB/CW RX, Menu 19-15 ON)",
                effect:
                  "Progressively accelerates physical main-dial turns to 2× or 4× with hysteresis (capped at +16 extra steps / 127 total), while slow turns, reversals, and pauses >= 80 ms snap straight back to your exact 1× fine step. Leaves [FAST], split/TXW, Clarifier, Memory/Scope/Menu, AM/FM/DATA, CAT ED/EU, mic UP/DN, and TX untouched.",
                modIds: ["vfo-accel"],
              },
            ]
          : []),
        ...(hasSmartQDial
          ? [
              {
                trigger: "Turn MAIN DIAL while Quick Dial is armed",
                effect:
                  "Fine-tunes without cancelling MULTI Quick Dial—so your left hand can make coarse grid jumps on MULTI while your right hand fine-tunes on MAIN.",
                modIds: ["smart-quick-dial"],
              },
            ]
          : []),
        ...(hasWaitDefer
          ? [
              {
                trigger: "Turn MAIN DIAL with FC-50 attached",
                effect:
                  "Defers the FC-50 WAIT overlay while the dial is moving so the frequency stays readable while you spin across the band.",
                modIds: ["waitdefer"],
              },
            ]
          : []),
        ...(hasModeSelect
          ? [
              {
                trigger: "Turn MAIN DIAL inside BAND SELECT or MODE SELECT",
                effect: "Scrolls 4× faster than stock (16 counts/cell vs. 64) with no 0.5 s auto-select—click MULTI or press [BAND] to confirm ([F] or PTT cancels). Inside MODE SELECT → SSB, turns left for LSB or right for USB (starting on AUTO).",
                modIds: ["mode-select"],
              },
            ]
          : []),
        ...(hasUs60m
          ? [
              {
                trigger: "Tune across US 60 m (5.33–5.405 MHz)",
                effect:
                  "On unmodified US radios, permits simplex VFO TX on the 4 discrete 100 W channels and the 5351.5–5366.5 kHz sub-band (clamped <= 9 W, shown via 60M / 9W badge).",
                modIds: ["us-60m-vfo"],
              },
            ]
          : []),
      ],
      tips: [
        "Tap [PWR/LOCK] to lock or unlock the Main Dial so accidental bumps won't pull you off frequency.",
        ...(hasVfoSteps ? ["Clarifier tuning on MULTI stays capped at <= 10 Hz even when Menu 14-02 or 14-05 is set to 50 Hz, 100 Hz, or 10Hz/1kHz."] : []),
        ...(hasVfoAccel ? ["VFO Dial Acceleration defaults to OFF in Menu 19-15 (CAT EX1915); press [CLAR] while editing 19-15 to reset to OFF."] : []),
      ],
      modEnhanced: hasVfoSteps || hasVfoAccel || hasSmartQDial || hasWaitDefer || hasModeSelect || hasUs60m,
      touchingMods: modsList(set, ["vfo-dial-steps", "vfo-accel", "smart-quick-dial", "waitdefer", "mode-select", "us-60m-vfo"]),
      panelSpec: {
        controls: [{ id: "vfo", action: "turn", label: "MAIN" }],
        lcdZone: hasVfoSteps ? "banner" : "",
        lcdLabel: hasVfoSteps ? "FINE / 1kHz FAST" : "",
      },
      simulatorDemo: "",
    },
    {
      id: "multi",
      fpId: "multi",
      zone: "knobs",
      label: "MULTI Knob",
      shortLabel: "MULTI",
      role: hasShiftMulti ? "Parameter Edit · Quick Dial · [F] Live Adjust" : "Parameter Edit & Quick Dial",
      summary:
        "Push and turn to adjust active DSP/F-LIST settings, scroll Menus, and step coarse Quick Dial frequencies" +
        (hasShiftMulti ? "—plus hold [F] + turn MULTI on RX to adjust TX power (or any assigned Menu/F-LIST control) live." : "."),
      stockSummary: "Adjusts the focused function/Clarifier/Menu value; push on VFO arms coarse Quick Dial or cycles VFO-A/VFO-B focus.",
      gestures: [
        {
          trigger: "Push MULTI on VFO",
          effect: hasSmartQDial
            ? "Arms Smart Quick Dial on VFO-A (AUTO = 500 Hz in CW/DATA/RTTY, 1 kHz in SSB; or 1/5/10/50/100/500 kHz in Menu 14-01). Stays armed while you fine-tune with MAIN DIAL until you tap a soft key or push MULTI again."
            : hasFineQDial
              ? "Arms Quick Dial using Menu 14-01 (expanded with 1, 5, and 10 kHz steps; default 10 kHz)."
              : "Arms Quick Dial using Menu 14-01 (50, 100, or 500 kHz steps).",
          modIds: hasSmartQDial ? ["smart-quick-dial"] : hasFineQDial ? ["quickdial_fine"] : [],
        },
        ...(hasShiftMulti
          ? [
              {
                trigger: "Hold [F] + turn MULTI (normal RX)",
                effect:
                  "Directly adjusts your assigned Shift MULTI parameter without leaving the operating screen (defaults to active-band/mode TX Power; rebindable to any Menu 01-01–16-23 or adjustable F-LIST item).",
                modIds: ["shift-multi"],
              },
            ]
          : []),
        {
          trigger: "Turn / Push MULTI in Menu or F-LIST",
          effect: "Scrolls items or adjusts the active value; push MULTI to enter edit mode or confirm and save.",
          modIds: [],
        },
        {
          trigger: "Hold MULTI on Clarifier",
          effect: "Clears the Clarifier offset back to 0 Hz (stock behavior).",
          modIds: [],
        },
      ],
      tips: [
        ...(hasShiftMulti ? ["Plain MULTI (without holding [F]) stays 100% stock so it never interferes with Clarifier, WIDTH/SHIFT, or Quick Dial."] : []),
        ...(hasSmartQDial ? ["In Memory, MT, HOME, QMB, or PMS mode, turning Main VFO still exits focus like stock."] : []),
      ],
      modEnhanced: hasShiftMulti || hasSmartQDial || hasFineQDial,
      touchingMods: modsList(set, ["shift-multi", "smart-quick-dial", "quickdial_fine", "mode-select"]),
      panelSpec: {
        controls: hasShiftMulti
          ? [
              { id: "f", action: "hold", label: "SHIFT" },
              { id: "multi", action: "push-turn", label: "MULTI" },
            ]
          : [{ id: "multi", action: "push-turn", label: "MULTI" }],
        chord: hasShiftMulti ? ["f", "multi"] : undefined,
        lcdZone: "banner",
        lcdLabel: hasShiftMulti ? "SHIFT MULTI / Q-DIAL" : "QUICK DIAL / EDIT",
      },
      simulatorDemo: hasShiftMulti ? "shift-multi" : "",
    },
    {
      id: "af",
      fpId: "af",
      zone: "knobs",
      label: "AF / SQL (RF) Concentric Knob",
      shortLabel: "AF/SQL",
      role: "Audio Volume & RF Gain / Squelch",
      summary: "Inner knob sets speaker/headphone AF volume; outer ring controls either RF Gain or Squelch depending on Menu 05-05.",
      stockSummary: "Inner knob adjusts audio volume; outer ring adjusts RF Gain or Squelch (Menu 05-05 RF/SQL VR).",
      gestures: [
        {
          trigger: "Turn inner AF knob",
          effect: "Adjusts receiver speaker and headphone audio volume (hardware analog control).",
          modIds: [],
        },
        {
          trigger: "Turn outer SQL / RF ring",
          effect: "Controls RF Gain (recommended for HF SSB/CW) or Squelch (common for FM), chosen via Menu 05-05.",
          modIds: [],
        },
      ],
      tips: ["On HF SSB/CW, keeping Menu 05-05 set to RF lets you back off RF Gain on noisy bands instead of muting weak signals with squelch."],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "af", action: "turn", label: "AF/SQL" }],
      },
      simulatorDemo: "",
    },

    // ── Top-Edge Keys ──
    {
      id: "band",
      fpId: "band",
      zone: "top-edge",
      label: "[BAND] Band / Mode",
      shortLabel: "BAND",
      role: hasBandKey ? "Band Picker or Stepping · Hold Mode" : hasBandUpDown ? "One-Press Band Up/Down (Silent Hold)" : "Band & Mode Picker",
      summary: hasBandKey
        ? "Tap for Band Select (PICKER, default) or choose UP-DN in Menu 19-05 for one-press stepping. Hold [BAND] for MODE SELECT."
        : hasBandUpDown
        ? "Tap to step up one band or hold [FAST] + tap [BAND] to step down (decided on release; [BAND]+[A/B] or [V/M] skips stepping for EQ chords). Holding [BAND] is suppressed in v3.0 — switch modes via " +
          (hasModsModeTool ? "MODS → MODE (or a bound MODE hotkey) or CAT MD0<mode>; (e.g. MD02; for USB)." : "CAT MD0<mode>; (e.g. MD02; for USB; or add Mode & Sideband Select with a MODS tool for MODS → MODE).")
        : "Tap to select a band with the main dial; hold ~1 s to open MODE SELECT" +
          (hasModeSelect ? " (including direct LSB / AUTO / USB choice)." : "."),
      stockSummary: "Tap opens the band-select popup (turn Main Dial to pick a band); hold ~1 s opens MODE SELECT.",
      gestures: [
        {
          trigger: "Tap [BAND]",
          effect: (hasBandUp
            ? (hasBandKey
                ? "PICKER (default) opens Band Select. Turn VFO or MULTI to choose a band" +
                  (hasModeSelect ? " (with Mode & Sideband Select installed, VFO scrolls 4× faster — 16 counts/cell vs. stock 64 — and BAND SELECT no longer auto-selects after 0.5 s; click MULTI or press [BAND] to confirm, or [F]/PTT to cancel)" : "") +
                  ". UP-DN steps up one band (blocked during TX)."
                : "Steps up one amateur band on release (blocked during TX).")
            : hasModeSelect
              ? "Opens BAND SELECT; VFO scrolls 4× faster (16 counts/cell vs. stock 64) and no longer auto-selects after 0.5 s—turn VFO or MULTI, then click MULTI or press [BAND] to confirm ([F] or PTT cancels)."
              : "Opens the band picker; turn the Main Dial or tap a band, then confirm.") +
            (hasBandBadge ? " Momentary Band Badge flashes the active meter band (for example 20M) in a centered top-center toast for ~2 s on RX." : "") +
            (hasBandFilters ? " Per-Band Filter & DSP Memory preserves your WIDTH, SHIFT, DNR, Notch, APF, and Clarifier for each band (configurable in Menu 19-06)." : hasIfShift ? " Preserves SSB IF Shift and Width per band." : ""),
          modIds: modsList(set, hasBandUpDown ? ["band-key", "bandupdown", "band-badge", "band-filters", "ifshift_preserve"] : ["band-key", "mode-select", "band-badge", "band-filters", "ifshift_preserve"]),
        },
        ...(hasBandUp
          ? [
              {
                trigger: "Hold [FAST] + tap [BAND]",
                effect:
                  (hasBandKey ? "In UP-DN only: " : "") + "Steps down one amateur band" + (hasBandUpDown ? " on release" : " immediately") + " (blocked during TX)." +
                  (hasBandBadge ? " Momentary Band Badge briefly shows the active meter band in a centered top-center toast on RX." : ""),
                modIds: modsList(set, ["band-key", "bandupdown", "band-badge"]),
              },
            ]
          : []),
        ...(hasBandUpDown
          ? [
              {
                trigger: "[BAND] + [A/B] or [V/M]",
                effect: "Suppresses band stepping while holding [BAND] so companion Key-Hook Chain chords (such as RX Audio EQ v2.0 preset quick-recall) act cleanly without changing bands.",
                modIds: ["bandupdown"],
              },
              {
                trigger: hasModsModeTool ? "[F] → MODS → MODE (or CAT MD0<mode>;)" : "CAT MD0<mode>; (or add Mode & Sideband Select + a MODS tool)",
                effect: hasModsModeTool
                  ? "Band Up/Down v3.0 suppresses long-press [BAND]. Open MODE SELECT from MODS → MODE (or a bound MODE hotkey; nothing times out; press [F] or PTT to cancel). Turn MAIN DIAL or MULTI and click MULTI to choose; picking SSB opens LSB / AUTO / USB saved per band and VFO with Menu 11-07 on AUTO."
                  : "Band Up/Down v3.0 suppresses long-press [BAND] to keep chord holds silent. Switch operating modes via CAT MD0<mode>; (for example MD01; LSB, MD02; USB, MD03; CW-U, MD0C; DATA-U) or add Mode & Sideband Select with a MODS tool (e.g. Profiles or Quick Tune) to open MODE SELECT from MODS → MODE.",
                modIds: modsList(set, ["bandupdown", "mode-select"]),
              },
            ]
          : [
              {
                trigger: "Hold [BAND] (~1 s)",
                effect: hasModeSelect
                  ? "Opens MODE SELECT (no 0.5 s auto-select; press [F] or PTT to cancel). Turn MAIN DIAL (4× faster: 16 counts/cell vs. stock 64) or MULTI, then click MULTI or press [BAND] to confirm. Choosing SSB opens LSB / AUTO / USB—click MULTI or press [BAND] to confirm; saves per band and VFO with Menu 11-07 on AUTO."
                  : "Opens MODE SELECT (SSB, CW, RTTY, DATA, AM, FM). Turn MAIN DIAL to pick a mode and confirm.",
                modIds: hasModeSelect ? ["mode-select"] : [],
              },
            ]),
      ],
      tips: [
        ...(hasBandKey ? ["Switch Menu 19-05 BAND KEY without reflashing: PICKER (CAT EX19050;) or UP-DN (EX19051;). Saved choices survive upgrades. Press [CLAR] while editing to restore PICKER, then click MULTI to save."] : []),
        ...(hasModeSelect ? ["With Mode & Sideband Select, you never need to edit global Menu 11-07 just to put 40 m on USB or 20 m on LSB."] : []),
        ...(hasBandFilters ? ["Per-Band Filter & DSP Memory stores filter settings independently per band (Menu 19-06: ALL / SFT+WDH / OFF) so hopping from 40 m to 20 m and back never resets your narrow filter or DNR."] : []),
      ],
      modEnhanced: hasBandUp || hasBandBadge || hasModeSelect || hasBandFilters || hasIfShift,
      touchingMods: modsList(set, ["band-key", "bandupdown", "band-badge", "mode-select", "band-filters", "ifshift_preserve"]),
      panelSpec: {
        controls: hasBandUp && !hasBandKey
          ? [
              { id: "fast", action: "hold", label: "FAST" },
              { id: "band", action: "tap", label: "BAND" },
            ]
          : [{ id: "band", action: "tap", label: "BAND" }],
        chord: hasBandUp && !hasBandKey ? ["fast", "band"] : undefined,
        lcdZone: hasModeSelect ? "banner" : "",
        lcdLabel: hasModeSelect ? "BAND / LSB-AUTO-USB" : "",
      },
      simulatorDemo: hasBandUp ? "band-up" : "",
    },
    {
      id: "fast",
      fpId: "fast",
      zone: "top-edge",
      label: "[FAST] Fast Step",
      shortLabel: "FAST",
      role: hasBandKey ? "Fast Tuning · Band Down in UP-DN" : hasBandUp ? "Fast Tuning · +BAND Down" : "Fast Tuning Toggle",
      summary:
        "Toggles fast tuning steps on the Main Dial" +
        (hasVfoSteps ? " (snapping to 500 Hz or 1 kHz grids when using the extended Menu 14-02/14-03/14-05 steps)" : "") +
        (hasBandKey ? ". In UP-DN (Menu 19-05), hold [FAST] and tap [BAND] to step down." : hasBandUp ? " and acts as the modifier for [FAST]+[BAND] one-press Band Down." : "."),
      stockSummary: "Toggles 10× fast tuning steps on the Main VFO dial.",
      gestures: [
        {
          trigger: "Tap [FAST]",
          effect: hasVfoSteps
            ? "Toggles fast tuning on the Main Dial. With 50Hz, 100Hz, or 10Hz/1kHz selected in Menu 14-02/14-03/14-05, FAST snaps cleanly to 500 Hz or 1 kHz boundaries."
            : "Toggles 10× fast tuning on the Main VFO dial.",
          modIds: hasVfoSteps ? ["vfo-dial-steps"] : [],
        },
        ...(hasBandUp
          ? [
              {
                trigger: "Hold [FAST] + tap [BAND]",
                effect: (hasBandKey ? "In UP-DN only: " : "") + "Steps down one amateur band without toggling your FAST indicator.",
                modIds: modsList(set, ["band-key", "bandupdown"]),
              },
            ]
          : []),
      ],
      tips: [],
      modEnhanced: hasBandUp || hasVfoSteps,
      touchingMods: modsList(set, ["band-key", "bandupdown", "vfo-dial-steps"]),
      panelSpec: {
        controls: hasBandUp
          ? [
              { id: "fast", action: "hold", label: "FAST" },
              { id: "band", action: "tap", label: "BAND" },
            ]
          : [{ id: "fast", action: "tap", label: "FAST" }],
        chord: hasBandUp ? ["fast", "band"] : undefined,
      },
      simulatorDemo: "",
    },
    {
      id: "ab",
      fpId: "ab",
      zone: "top-edge",
      label: "[A/B] VFO Swap",
      shortLabel: "A/B",
      role: hasBandFilters ? "VFO Swap (Keeps Filters)" : "VFO Swap / Equalize",
      summary: hasBandFilters
        ? "Swaps VFO-A and VFO-B (hold to copy A → B) while preserving your per-band filter, DNR, and Clarifier state."
        : "Swaps VFO-A and VFO-B; hold ~1 s to copy VFO-A frequency and mode into VFO-B.",
      stockSummary: "Tap swaps VFO-A and VFO-B; hold ~1 s copies VFO-A into VFO-B (A=B).",
      gestures: [
        {
          trigger: "Tap [A/B]",
          effect: hasBandFilters
            ? "Swaps VFO-A and VFO-B while preserving each band's filter WIDTH, SHIFT, DNR, Notch, APF, and Clarifier."
            : "Swaps VFO-A and VFO-B.",
          modIds: hasBandFilters ? ["band-filters"] : [],
        },
        {
          trigger: "Hold [A/B] (~1 s)",
          effect: "Copies VFO-A's frequency and mode into VFO-B (handy before enabling Split).",
          modIds: [],
        },
      ],
      tips: ["Use Quick Split (hold [SPL] in F-LIST or on a soft key) to equalize VFO-B and offset it by Menu 05-13 in one press."],
      modEnhanced: hasBandFilters,
      touchingMods: modsList(set, ["band-filters"]),
      panelSpec: {
        controls: [{ id: "ab", action: "tap", label: "A/B" }],
      },
      simulatorDemo: "",
    },
    {
      id: "vm",
      fpId: "vm",
      zone: "top-edge",
      label: "[V/M] VFO / Memory",
      shortLabel: "V/M",
      role: "VFO / Memory Toggle",
      summary: "Toggles between VFO tuning mode and Memory channel recall.",
      stockSummary: "Switches between VFO mode and Memory recall mode.",
      gestures: [
        {
          trigger: "Tap [V/M]",
          effect: "Switches between VFO mode and Memory channel mode (turn MULTI in Memory mode to browse channels).",
          modIds: [],
        },
      ],
      tips: [],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "vm", action: "tap", label: "V/M" }],
      },
      simulatorDemo: "",
    },
    {
      id: "vm_write",
      fpId: "vm_write",
      zone: "top-edge",
      label: "[A→M] Store to Memory",
      shortLabel: "A→M",
      role: "VFO to Memory Store",
      summary: "Copies VFO-A frequency, mode, and repeater settings into the selected Memory channel.",
      stockSummary: "Tap selects a target Memory slot (turn MULTI); hold stores VFO-A into that Memory channel.",
      gestures: [
        {
          trigger: "Tap / Hold [A→M]",
          effect: "Tap to preview/select a Memory channel with MULTI, then hold [A→M] until the double beep to save VFO-A.",
          modIds: [],
        },
      ],
      tips: [],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "vm_write", action: "tap", label: "A→M" }],
      },
      simulatorDemo: "",
    },
    {
      id: "mv",
      fpId: "mv",
      zone: "top-edge",
      label: "[M→A] Copy Memory to VFO",
      shortLabel: "M→A",
      role: "Memory to VFO Copy",
      summary: "Copies the active Memory channel into VFO-A so you can tune freely away from the stored channel.",
      stockSummary: "Copies the selected Memory channel into VFO-A.",
      gestures: [
        {
          trigger: "Tap [M→A]",
          effect: "Loads the selected Memory channel's frequency and mode into VFO-A without modifying the stored channel.",
          modIds: [],
        },
      ],
      tips: [],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "mv", action: "tap", label: "M→A" }],
      },
      simulatorDemo: "",
    },
    {
      id: "qmb",
      fpId: "qmb",
      zone: "top-edge",
      label: "[QMB] Quick Memory Bank",
      shortLabel: "QMB",
      role: "5-Slot Scratchpad Memory",
      summary: "Instant 5-channel FIFO scratchpad for parking a POTA spot or DX frequency without touching regular memories.",
      stockSummary: "Hold stores current VFO into QMB; tap recalls and cycles the 5 QMB scratchpad slots.",
      gestures: [
        {
          trigger: "Hold [QMB] (~1 s)",
          effect: "Captures your current frequency and mode into the Quick Memory Bank (up to 5 recent slots).",
          modIds: [],
        },
        {
          trigger: "Tap [QMB]",
          effect: "Recalls QMB and steps through saved scratchpad frequencies; tap [V/M] to return to VFO.",
          modIds: [],
        },
      ],
      tips: ["Great for parking a spotted frequency while you check another band or chase a quick P2P."],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "qmb", action: "tap", label: "QMB" }],
      },
      simulatorDemo: "",
    },
    {
      id: "pwr",
      fpId: "pwr",
      zone: "top-edge",
      label: "[PWR / LOCK] Power & Dial Lock",
      shortLabel: "PWR",
      role: "Power On/Off & Main Dial Lock",
      summary: "Tap while powered on to lock/unlock the Main Dial; hold ~1 s to power the transceiver on or off.",
      stockSummary: "Tap toggles Main Dial Lock; hold ~1 s powers the radio on or off.",
      gestures: [
        {
          trigger: "Tap [PWR / LOCK]",
          effect: "Toggles Main VFO Dial Lock (lock icon appears on LCD) so bumps don't shift your frequency.",
          modIds: [],
        },
        {
          trigger: "Hold [PWR / LOCK] (~1 s)",
          effect: "Turns the FT-891 on or cleanly shuts down (saving active VFO and settings to FRAM).",
          modIds: [],
        },
      ],
      tips: ["Always power off cleanly with [PWR] rather than pulling DC power so FRAM writes finish cleanly."],
      modEnhanced: false,
      touchingMods: [],
      panelSpec: {
        controls: [{ id: "pwr", action: "tap", label: "PWR" }],
      },
      simulatorDemo: "",
    },
  ];

  return controls;
}

/**
 * Return build-aware menu annotations for every Menu ID altered or surfaced by
 * the active mod set.
 */
export function buildMenuAnnotations(modIds = RECOMMENDED_PATCH_IDS) {
  const { set } = toModSet(modIds);
  const notes = new Map();
  const add = (id, modId, text) => {
    if (!set.has(modId)) return;
    if (!notes.has(id)) notes.set(id, []);
    notes.get(id).push({ modId, modName: PATCH_BY_ID[modId]?.shortName || modId, text });
  };

  for (const dimId of ["02-02", "02-03", "02-04"]) {
    add(dimId, "eco-dim", `Extends lower bound from 01 to 00 in Menu and CAT EX${dimId.replace("-", "")} / DA for manual true 0% PWM off with patched PANEL (safely renders level 1 on stock PANEL; 02-01 Contrast stays 01..15), alongside Menu 19-04 ECO DIM.`);
  }
  add("02-05", "s-meter-hold", "Controls the peak-hold tick on the live RX/TX meter bar; separate from Menu 19-09 TX SMETER HOLD (CAT EX1909), which displays a pre-TX peak S-meter reminder badge while transmitting.");
  add("02-05", "meter-avg", "Kept intact alongside Menu 19-17 METER AVG (CAT EX1917); the 1-second rolling average marker automatically yields whenever it touches stock peak-hold.");
  add("02-05", "fm-smeter", "Automatically tracks the DSP FM S-meter reading when Menu 19-32 FM SMETER (CAT EX1932) is set to DSP.");
  add("04-01", "menu-favorites", "Supports live MULTI overlay editing when assigned to a Menu Favorite ([F]+[A/B/C]).");
  add("05-04", "swr-tone", "Controls volume of the falling-pitch SWR Audio Tone (enabled via Menu 19-02; 0 mutes it even when MONI is off).");
  add("05-18", "clar-xit", "Preserved untouched by Clarifier long-press temporary XIT—your saved mode stays intact across power cycles.");
  add("07-09", "smart-cw-bkin", "Expanded with six speed-tracking AUTO dit-length presets (AUTO 4d, 7d, 8d [default], 10d, 14d, 21d; clamped 120–1500 ms with live ms display like A8d 480ms at current WPM) ahead of stock 30msec–3000msec fixed delays for live electronic-keyer paddles in simplex CW/CW-R (CAT EX07090004;–0021;; [CLAR] resets to AUTO 8d; CAT SDxxxx; switches to FIXED).");
  add("11-07", "mode-select", "Kept automatically at AUTO when you pick per-band/VFO LSB or USB inside MODE SELECT" + (has(set, "bandupdown") ? " (MODS → MODE)." : " (Hold [BAND] or MODS → MODE)."));
  add("11-07", "menu-favorites", "Supports live MULTI overlay editing when assigned to a Menu Favorite ([F]+[A/B/C]); note 11-07 is global rather than per-VFO.");
  add("14-01", "smart-quick-dial", "Expanded with mode-aware AUTO (default: 500 Hz CW/DATA/RTTY, 1 kHz SSB) plus 1, 5, and 10 kHz; CAT EX14010–EX14016.");
  add("14-01", "quickdial_fine", "Expanded with 1, 5, and 10 kHz steps (default 10 kHz) alongside stock 50/100/500 kHz; CAT EX14010–EX14015.");
  add("14-02", "vfo-dial-steps", "Expanded with 50Hz (500 Hz FAST), 100Hz (1 kHz FAST), and 10Hz/1kHz (grid-snapped FAST; Clarifier capped at <= 10 Hz); CAT EX14020–EX14025.");
  add("14-02", "vfo-accel", "Used as the 1× base step when Menu 19-15 VFO ACCEL (CAT EX1915) is ON; brisk physical SSB dial spins scale to 2×/4× while slow turns keep this exact fine step.");
  add("14-03", "vfo-dial-steps", "Expanded with 50Hz (500 Hz FAST) and 10Hz/1kHz (1 kHz FAST) alongside stock 10Hz/100Hz while preserving stock CAT EX1403 indices (0=10Hz, 1=100Hz, 2=50Hz, 3=10Hz/1kHz).");
  add("14-05", "vfo-dial-steps", "Expanded with 50Hz (500 Hz FAST), 100Hz (1 kHz FAST), and 10Hz/1kHz (grid-snapped FAST; Clarifier capped at <= 10 Hz); CAT EX14050–EX14055.");
  add("14-05", "vfo-accel", "Used as the 1× base step in CW when Menu 19-15 VFO ACCEL (CAT EX1915) is ON; brisk physical CW dial spins scale to 2×/4× while slow turns keep this exact fine step.");
  for (const pwrId of ["16-01", "16-02", "16-03", "16-04", "16-05", "16-06"]) {
    add(pwrId, "menu-favorites", "Supports live MULTI overlay editing when assigned to a Menu Favorite ([F]+[A/B/C]).");
    add(pwrId, "dynamic-power", "Automatically targeted by MODS → PWR (and Shift MULTI default) whenever the active band/mode matches.");
  }
  add("16-01", "us-60m-vfo", "Clamped to <= 9 W on the US 60 m contiguous sub-band without overwriting your saved value.");
  add("16-03", "us-60m-vfo", "Clamped to <= 9 W on the US 60 m contiguous sub-band without overwriting your saved value.");
  add("16-15", "atas-tune", "Used alongside Menu 19-01 ATAS TARGET (CAT EX1901) SWR stop thresholds when set to ATAS.");
  add("16-15", "cat-atas-tune", "When set to ATAS, lets CAT AC002;/AC012;/AC000;/AC; commands (Hamlib, flrig) start, stop, and poll an ATAS-120A tune cycle.");
  add("18-01", "voltmeter", "Patched MAIN builds show a read-only 10-character encoded build identity code (DDD-MMMMMM, e.g. 0CC-… or VS2…) here instead of V01-10 (also exposed via read-only CAT VS;); decode it in My Firmware.");

  // If any MAIN-touching mod is active (even without voltmeter), note 18-01 build code.
  if (!notes.has("18-01") && set.size > 0) {
    const anyMain = [...set].find((id) => (PATCH_BY_ID[id]?.boards || []).some((b) => b.toLowerCase() === "main"));
    if (anyMain) {
      notes.set("18-01", [{
        modId: anyMain,
        modName: "Build Code",
        text: "Patched MAIN builds display a read-only 10-character encoded build identity code (DDD-MMMMMM) here instead of V01-10 (also exposed via read-only CAT VS;); paste it into My Firmware (decoder.html) to identify installed features.",
      }]);
    }
  }

  return notes;
}

/**
 * Complete clean-room reference of all 159 numbered menus grouped by section,
 * annotated with any active Open Firmware build changes.
 */
export function buildMenuReference(
  modIds = RECOMMENDED_PATCH_IDS,
  { menuBusItems = MENU_BUS_ITEMS, menuBusEnabled } = {}
) {
  const annotations = buildMenuAnnotations(modIds);
  const bySection = new Map(MENU_SECTIONS.map((s) => [s.id, []]));

  for (const action of actions) {
    if (action.type !== "menu") continue;
    const entry = menuRegistry[action.id];
    const sectionId = action.id.slice(0, 2);
    const modNotes = annotations.get(action.id) || [];
    const valueText = entry?.value
      ? formatMenuValue(entry.value)
      : entry?.status === "protected"
        ? "Radio transport / calibration setting"
        : entry?.status === "destructive"
          ? "Reset action"
          : entry?.status === "unsupported"
            ? "Read-only version readout"
            : "—";

    bySection.get(sectionId)?.push({
      id: action.id,
      sectionId,
      label: entry?.label || action.label,
      category: entry?.category || "General",
      description: entry?.description || "",
      valueText,
      note: entry?.note || "",
      tags: entry?.tags || [],
      modNotes,
      modified: modNotes.length > 0,
      modIds: modNotes.map((n) => n.modId),
    });
  }

  const sections = MENU_SECTIONS.map((section) => ({
    ...section,
    items: bySection.get(section.id) || [],
  }));

  const rawList = Array.isArray(modIds) ? modIds : Array.from(modIds || []);
  const { ordered } = toModSet(rawList);
  const activeIds = new Set([...ordered, ...rawList]);
  const busActive =
    menuBusEnabled !== undefined
      ? Boolean(menuBusEnabled)
      : GRID_PROVIDERS.some((p) => p.id === "menu-bus") || activeIds.has("menu-bus");
  const customItems = activeMenuBusItems([...activeIds], {
    items: menuBusItems,
    menuBusEnabled: busActive,
  });

  if (customItems.length > 0) {
    sections.push({
      id: "19",
      title: "19 · MODS (Custom)",
      summary: "Open Firmware mod settings exposed via Menu Bus (CAT EX19XX).",
      isCustom: true,
      items: customItems.map((item) => {
        const mod = PATCH_BY_ID[item.modId];
        const modName = mod?.shortName || item.modId;
        const optionTags = Array.isArray(item.options)
          ? item.options.flatMap((o) => [o.label, o.description || ""])
          : [];
        return {
          id: item.menu,
          sectionId: "19",
          label: item.title,
          category: "MODS",
          description: item.summary,
          valueText: formatMenuBusValue(item),
          note: "",
          cat: item.cat,
          catSyntax: formatMenuBusCatSyntax(item),
          defaultVal: item.default,
          defaultLabel: formatMenuBusDefault(item),
          readOnly: Boolean(item.readOnly),
          vfoRefresh: Boolean(item.vfoRefresh),
          options: item.options || [],
          modId: item.modId,
          modName,
          isMenuBus: true,
          tags: [item.cat, "EX19", "MODS", "Menu Bus", item.modId, modName, ...optionTags].filter(Boolean),
          modNotes: [],
          modified: true,
          modIds: [item.modId],
        };
      }),
    });
  }

  return sections;
}

/**
 * Complete clean-room table of all 43 stock F-LIST quick functions plus any
 * active MODS page tools for the selected build.
 */
export function buildFunctionReference(modIds = RECOMMENDED_PATCH_IDS) {
  const { set } = toModSet(modIds);
  const stockFunctions = [];

  for (const action of actions) {
    if (action.type !== "function") continue;
    const info = actionInfo(action);
    const [shortCode, ...rest] = action.label.split(" · ");
    const modNotes = [];
    if (action.id === "WIDTH" && set.has("data-wide-default")) {
      modNotes.push("DATA mode defaults to 3000 Hz instead of 500 Hz (configurable 500–3000 Hz in Menu 19-07 DATA WIDTH).");
    }
    if ((action.id === "WIDTH" || action.id === "SHIFT" || action.id === "DNR" || action.id === "NOTCH" || action.id === "APF") && set.has("band-filters")) {
      modNotes.push("Saved per band across band hops and VFO swaps (switch ALL / SFT+WDH / OFF in Menu 19-06 BAND FILTERS).");
    } else if ((action.id === "WIDTH" || action.id === "SHIFT") && set.has("ifshift_preserve")) {
      modNotes.push("SSB Shift and Width preserved per band.");
    }
    if (action.id === "DNR" && set.has("spectral-dnr")) {
      modNotes.push("Uses smooth, non-watery Spectral DNR in USB and LSB when Menu 19-16 DNR TYPE is SPECTRAL (default); switch 19-16 to YAESU (CAT EX19160;) for an instant live A/B comparison with stock DNR. CW, AM, FM, RTTY, and DATA stay stock.");
    }
    if (action.id === "METER" && set.has("dual-tx-meter")) {
      modNotes.push("Displays two simultaneous TX meter bars while transmitting.");
    }
    if (action.id === "SCOPE" && set.has("scope-auto-level")) {
      modNotes.push("Tap [C] on Scope (or toggle Menu 19-03 SCOPE AUTO LVL) for AUT noise-floor auto-scaling.");
    }
    if (/^MESSAGE[1-5]$/.test(action.id) && set.has("voice-memory-repeat")) {
      modNotes.push("Hold ~1 s on FH-2 keypad buttons 1–5 directly or on CH1–CH5 bound to a plain [A]/[B]/[C] soft key (with PB ON, USB/LSB simplex) to start repeating CQ playback using Menu 19-18 VMR DELAY and Menu 19-19 VMR REPEATS (F-LIST and FH-2 MEM/direct-entry stay stock).");
    }
    stockFunctions.push({
      id: action.id,
      shortCode: shortCode.trim(),
      name: rest.join(" · ").trim() || action.id,
      category: info.category,
      description: info.description,
      tags: actionSearchTags(action),
      modNotes,
      modified: modNotes.length > 0,
    });
  }

  const modsTools = [];
  if (set.has("profiles")) {
    const profilesVer = String(PATCH_BY_ID.profiles?.version || "").trim();
    const verMatch = profilesVer.match(/^(\d+)\.(\d+)/);
    const dimmersLocal = Boolean(verMatch && (Number(verMatch[1]) > 1 || (Number(verMatch[1]) === 1 && Number(verMatch[2]) >= 1)));
    modsTools.push({
      id: "PROFL",
      shortCode: "PROFL",
      name: "Operating Profiles (4 slots)",
      category: "MODS Page",
      description: dimmersLocal
        ? "Save and recall 4 operating setups (mode, power, audio/TX EQ, mode menus, and display dimmers) from the MODS page while keeping calibration, CAT port settings, and LCD contrast station-global."
        : "Save and recall 4 operating setups (mode, power, audio/TX EQ, and mode menus) from the MODS page while keeping calibration, CAT port settings, and display settings station-global.",
      modId: "profiles",
      transmits: false,
    });
  }
  if (set.has("quick-tune")) {
    modsTools.push({
      id: "QTUNE",
      shortCode: "QTUNE",
      name: "Quick Tune (CW carrier)",
      category: "MODS Page",
      description: "Requests a CW carrier immediately. Check 19-11 (5–10 W ceiling) and 19-12 (AUTO or fixed 2–30 s) first. AUTO stops on steady low indicated SWR or at 30 s and tolerates transient stock Hi-SWR for external ATUs.",
      modId: "quick-tune",
      transmits: true,
    });
  }
  if (set.has("swr-sweep")) {
    modsTools.push({
      id: "SWEEP",
      shortCode: "SWEEP",
      name: "SWR Sweep (Bench Only)",
      category: "MODS Page",
      description:
        "Bench-only automatic TX sweep across 41 frequencies (40–200 kHz, 5 W ceiling) plotting an on-LCD SWR curve. Simulator tested only — use a rated shielded load, never an antenna or analyzer; not for on-air use.",
      modId: "swr-sweep",
      transmits: true,
    });
  }
  if (set.has("dynamic-power")) {
    modsTools.push({
      id: "PWR",
      shortCode: "PWR",
      name: "Dynamic TX Power",
      category: "MODS Page",
      description: "Opens the exact Menu 16-01..16-06 power limit for your active band and mode—bindable directly to [A]/[B]/[C].",
      modId: "dynamic-power",
      transmits: false,
    });
  }
  if (set.has("wspr-beacon")) {
    modsTools.push({
      id: "WSPR",
      shortCode: "WSPR",
      name: "WSPR-2 Beacon & Band Hopper",
      category: "MODS Page",
      description: "MAIN-only standalone WSPR-2 beacon with 11-band hopping, on-radio Callsign/Grid/Clock/[SET] editors, quiet-gap FC-50/ATU auto-tuning, Menus 19-20..19-26, and CAT BM/BMC/BMB/DT1. Transmits RF automatically — simulator tested only.",
      modId: "wspr-beacon",
      transmits: true,
    });
  }
  if (set.has("sotamat")) {
    modsTools.push({
      id: "SMAT",
      shortCode: "SMAT",
      name: "SOTAmāt FT8 Self-Spotter",
      category: "MODS Page",
      description: "MAIN-only standalone SOTAmāt FT8 self-spotter for off-grid SOTA/POTA activations (1–4 bursts on 15 s UTC slots, 80 m–6 m, Menus 19-27..19-30, CAT SF) with automatic QSO VFO restoration. Transmits RF automatically — simulator tested only.",
      modId: "sotamat",
      transmits: true,
    });
  }
  if (set.has("rx-eq")) {
    modsTools.push({
      id: "EQ",
      shortCode: "EQ",
      name: "RX Parametric Equalizer (3-Band)",
      category: "MODS Page",
      description: "Fast 6-cell preset picker (OFF, VOICE, CW, DX, USR1, USR2) for the native 3-band DSP 02-05 receive parametric equalizer across all 10 RX modes (bindable to A/B/C, F+A/B/C, or F+MULTI; edit USR1/USR2 curves live in Menu 19-31 RX EQ / CAT EX1931). Receive-only; simulator tested only.",
      modId: "rx-eq",
      transmits: false,
    });
  }

  return { stockFunctions, modsTools };
}
