/**
 * Clean-room FT-891 160x48 LCD Stock-vs-Patched SVG previews, interactive
 * FT-891 Front-Panel control diagrams, and unified per-mod operating guides
 * + operator manual builder for all catalog mods.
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
    caption: "Live DC voltage stays in the upper right on RX and TX. CAT RM8; reports tenths of a volt (138 = 13.8 V).",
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
    caption: "Tap [BAND] to step up, hold [FAST] + tap [BAND] to step down (disabled during TX), or hold [BAND] alone for MODE SELECT.",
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
    caption: "Adds 1, 5, and 10 kHz steps (default 10 kHz) to Menu 14-01 alongside stock 50, 100, and 500 kHz. CAT EX1401; supports indices 0–5.",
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
    caption: "With an FC-50 attached, keeps the VFO frequency readable while you turn the dial. WAIT can return once you stop tuning.",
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
    caption: "Keeps separate [A]/[B]/[C] soft-key sets for SSB, CW, DATA/RTTY, and FM/AM. Each starts from your current keys and saves independently.",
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
    caption: "Preserves SSB IF SHIFT and WIDTH per band across front-panel and CAT band changes.",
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
    patchedLabel: "PC Panadapter Output (not radio LCD)",
    caption: "MAIN + DSP panadapter stream over USB CAT: PC app arms with ZS301;, polls 512-bin (±24 kHz) frames via ZS7; (~5–6 fps at 38400 baud), and disarms with ZS300;.",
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
    caption: "Tap [F] still opens F-LIST. Hold [F] (0.25–2 s) previews Shift labels from companion mods; release to cancel, or keep holding (~2 s) for Menu.",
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
    caption: "Defaults: [F]+[A] Keyer Type (04-01), [F]+[B] HF SSB Power (16-01), [F]+[C] SSB BFO (11-07). Power (16-01..16-06), Keyer Type, and BFO edit live on screen with MULTI.",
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
    caption: "Defaults: idle MULTI adjusts WIDTH; [F] + turn MULTI adjusts 16-01 HF SSB Power. Rebind either dial to CW SPEED, another power setting, or any editable Menu row.",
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
    caption: "[F]+[CLAR] flips between P1 and P2 (shown on the left). Bind F-LIST functions by holding [A]/[B]/[C], or bind Menu rows by double-tapping [A]/[B]/[C] in Menu browse.",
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
    caption: "During TX, pairs your chosen meter automatically: PO+SWR, SWR+PO, ALC+PO, COMP+ALC, or ID+PO. VFO-B or Clarifier returns on RX.",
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
    caption: "Preserves per-band filters (WDH, SFT, DNR, CW APF) and Clarifier across band hops, VFO swaps, and memory recalls.",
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
    caption: "[F]+[QMB] opens 4 user-recorded slots (P1:SSB, P2:CW, P3:FT8, P4:USR — all start empty). Turn MULTI to choose, hold MULTI ~1 s to save, tap MULTI to load.",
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
    caption: "Sets DATA-U and DATA-L default normal IF width to 3000 Hz instead of 500 Hz. NAR stays 300 Hz and manual WDH still covers 50–3000 Hz.",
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
    caption: "Do not try on radio — simulator only pending RF peak-power verification (#43). [F]+[A/B] sends a simulated 5 W CW carrier with live SWR and 10 s auto-stop.",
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
    caption: "Requires Menu 16-15 TUNER SELECT = ATAS. [F]+[V/M] cycles the saved SWR stop target (1.5 / 1.8 / 2.0 / MIN / 1.3:1) with pulsed fine-tuning near resonance.",
    stock: {
      topLeft: "ATAS-120A  40m",
      topRight: "SIM 3.1",
      topRightAccent: "amber",
      freq: "7.074.00",
      meterLabel: "SWR",
      meterFrac: 0.78,
      meterAccent: "amber",
      subLine: "Motor overshoots narrow 40m dip",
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
      subLine: "[F]+[V/M] target · pulsed landing",
      subAccent: "cyan",
      softKeys: ["WDH", "SFT", "DNR"],
    },
  },
});

/**
 * Unified operating guides for every catalog mod.
 * Single source of truth for BOTH the Mod Detail modal and the Custom Operator
 * Manual (#controls-guide) below the catalog.
 */
export const MOD_GUIDES = Object.freeze({
  voltmeter: {
    mode: "always-on",
    modeBadge: "Always on · No setup",
    group: "Display & Metering",
    panel: {
      lcdZone: "top-right",
      lcdLabel: "13.8V",
      caption: "Always visible in the upper-right corner of the display — no buttons to press.",
      controls: [],
    },
    use: [
      { keys: "Top-right LCD", text: "Shows live DC supply voltage continuously on receive and transmit." },
      { keys: "CAT RM8;", text: "Returns supply voltage in tenths of a volt (for example, RM8138; = 13.8 V)." },
    ],
  },
  "dual-tx-meter": {
    mode: "always-on",
    modeBadge: "Always on during TX",
    group: "Display & Metering",
    panel: {
      lcdZone: "meters",
      lcdLabel: "PO + SWR",
      caption: "Second meter bar appears automatically whenever you transmit.",
      controls: [],
    },
    use: [
      { keys: "Transmit (PTT / Key)", text: "Displays two live TX bars together (PO + SWR by default) and restores VFO-B or Clarifier on RX." },
    ],
    setup: [
      { keys: "F-LIST → MTR", text: "Choose your primary TX meter as usual. The companion bar pairs automatically: PO→SWR, SWR/ALC/ID→PO, and COMP→ALC." },
    ],
  },
  bandupdown: {
    mode: "controls",
    modeBadge: "Ready to use · Fixed shortcuts",
    group: "Controls & Shortcuts",
    panel: {
      caption: "Top-edge controls: tap BAND to step up, hold FAST + tap BAND to step down, or hold BAND alone for MODE SELECT.",
      controls: [
        { id: "fast", action: "hold", label: "HOLD" },
        { id: "band", action: "tap", label: "TAP" },
      ],
      chord: ["fast", "band"],
    },
    use: [
      { keys: "Tap [BAND]", text: "Steps up one amateur band immediately (wrapping at the top)." },
      { keys: "Hold [FAST] + tap [BAND]", text: "Steps down one band immediately." },
      { keys: "Hold [BAND] (~1 s)", text: "Opens stock MODE SELECT — release and turn the Main Dial to pick a mode." },
    ],
    tips: [
      "Both one-press band shortcuts are locked out while transmitting.",
    ],
  },
  quickdial_fine: {
    mode: "setup-and-use",
    modeBadge: "Menu option · Default 10 kHz",
    group: "Tuning & Filters",
    panel: {
      lcdZone: "banner",
      lcdLabel: "14-01: 10kHz",
      caption: "Pick your step size in Menu 14-01, then push and turn MULTI from Spectrum Scope.",
      controls: [
        { id: "multi", action: "turn", label: "PUSH + TURN" },
      ],
    },
    setup: [
      { keys: "Menu 14-01 QUICK DIAL", text: "Hold [F] to open Menu, scroll to 14-01, push MULTI, choose 1, 5, 10 (default), 50, 100, or 500 kHz, push MULTI to save, and tap [F] to exit." },
    ],
    use: [
      { keys: "SCP → push + turn MULTI", text: "Open Spectrum Scope, push MULTI to enter Quick Dial, and turn MULTI to jump by your chosen step." },
      { keys: "CAT EX1401;", text: "Read or set the step size over CAT (indices 0–5 cover 1 kHz through 500 kHz)." },
    ],
  },
  waitdefer: {
    mode: "always-on",
    modeBadge: "Automatic with FC-50",
    group: "Display & Metering",
    panel: {
      lcdZone: "filter",
      lcdLabel: "7.032.50",
      caption: "Turn the Main Dial normally — your frequency stays readable instead of flashing WAIT.",
      controls: [
        { id: "vfo", action: "turn", label: "TUNE" },
      ],
    },
    use: [
      { keys: "Turn Main Dial", text: "Defers the FC-50 WAIT banner while the VFO is moving so you can see where you’re tuning." },
    ],
    tips: [
      "Once you stop tuning, WAIT can return if the FC-50 still needs a moment — hiding WAIT does not change tuner behavior.",
    ],
  },
  modekeys: {
    mode: "setup-and-use",
    modeBadge: "Customizable per mode",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "softkeys",
      lcdLabel: "SPD · ZIN · KYR",
      caption: "Each operating mode class keeps its own [A], [B], and [C] soft keys.",
      controls: [
        { id: "a", action: "tap", label: "A" },
        { id: "b", action: "tap", label: "B" },
        { id: "c", action: "tap", label: "C" },
      ],
    },
    use: [
      { keys: "Tap [A] / [B] / [C]", text: "Automatically switches soft-key sets when you move between SSB, CW, DATA/RTTY, and FM/AM." },
    ],
    setup: [
      { keys: "F-LIST → hold [A]/[B]/[C]", text: "Switch to the mode you want to customize, tap [F] to open F-LIST, highlight a function with MULTI, and hold [A], [B], or [C] (~1 s) to save it for that mode." },
    ],
  },
  ifshift_preserve: {
    mode: "always-on",
    modeBadge: "Always on · Legacy",
    group: "Tuning & Filters",
    panel: {
      lcdZone: "filter",
      lcdLabel: "SFT / WDH KEPT",
      caption: "Automatically preserves SSB IF Shift and Width across band changes.",
      controls: [
        { id: "band", action: "tap", label: "BAND" },
      ],
    },
    use: [
      { keys: "Switch bands in SSB", text: "Remembers your SSB IF SHIFT and WIDTH per band across panel and CAT band changes." },
    ],
  },
  scope: {
    mode: "pc-only",
    modeBadge: "PC software over USB CAT",
    group: "CAT & PC",
    panel: {
      lcdZone: "usb",
      lcdLabel: "USB ±24kHz",
      caption: "Streams FFT data over the Enhanced USB CAT port to a PC app; front panel is unchanged.",
      controls: [],
    },
    use: [
      { keys: "CAT ZS301; / ZS7; / ZS300;", text: "PC panadapter client arms with ZS301;, polls 512-bin (±24 kHz) binary frames via ZS7;, and disarms with ZS300; on close." },
    ],
  },
  "key-bus": {
    mode: "controls",
    modeBadge: "Base Shift layer",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "softkeys",
      lcdLabel: "SHIFT PREVIEW",
      caption: "Hold [F] briefly to peek at Shift shortcuts from your companion mods.",
      controls: [
        { id: "f", action: "hold", label: "HOLD" },
      ],
    },
    use: [
      { keys: "Quick tap [F]", text: "Opens F-LIST (unchanged from stock)." },
      { keys: "Hold [F] (0.25–2 s)", text: "Previews all installed Shift labels on screen. Release [F] alone to cancel." },
      { keys: "Hold [F] (~2 s)", text: "Opens the numbered Menu (extended from stock ~1 s to give room for Shift chords)." },
    ],
  },
  "menu-favorites": {
    mode: "setup-and-use",
    modeBadge: "Customizable · 3 defaults included",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "banner",
      lcdLabel: "KEY · PWR · BFO",
      caption: "Hold [F] + tap [A], [B], or [C], then turn MULTI to edit power, keyer type, or BFO live.",
      controls: [
        { id: "f", action: "hold", label: "1. HOLD" },
        { id: "a", action: "tap", label: "2. TAP" },
        { id: "b", action: "tap" },
        { id: "c", action: "tap" },
        { id: "multi", action: "turn", label: "3. TURN" },
      ],
      chord: ["f", "b"],
    },
    use: [
      { keys: "[F] + [A] / [B] / [C]", text: "Defaults: [A] Keyer Type (04-01), [B] HF SSB Power (16-01), [C] Global SSB BFO (11-07)." },
      { keys: "Release [F] → turn MULTI", text: "For Keyer Type (04-01), SSB BFO (11-07), or any TX power menu (16-01–16-06), turn MULTI right on the operating screen. Every click saves immediately." },
      { keys: "Push MULTI / tap [F] / wait 3 s", text: "Dismisses the live overlay. Any other menu item opens highlighted in the Menu list." },
    ],
    setup: [
      { keys: "Menu browse → hold [A]/[B]/[C] (~1 s)", text: "Hold [F] (~2 s) to open Menu, scroll to any item (in browse mode, not editing), and hold [A], [B], or [C] until it beeps." },
      { keys: "F-LIST → [F] + [A]/[B]/[C]", text: "Tap [F] to open F-LIST, highlight an action with MULTI, and press [F] + [A], [B], or [C] to bind it." },
    ],
    tips: [
      "Power shortcuts edit the specific menu you bound (for example, 16-01 HF SSB or 16-03 HF CW/FM/DATA), regardless of the current band or mode.",
      "To change a slot back, simply rebind it in Menu or F-LIST — all three slots persist across power-off.",
    ],
  },
  "idle-multi": {
    mode: "setup-and-use",
    modeBadge: "Customizable · 2 dials (idle & shifted)",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "banner",
      lcdLabel: "MLT:HF SSB PWR",
      caption: "Turn MULTI when idle (Dial 1), or hold [F] + turn MULTI (Dial 2). Push/hold MULTI in F-LIST or Menu to rebind.",
      controls: [
        { id: "f", action: "hold", label: "HOLD (DIAL 2)" },
        { id: "multi", action: "turn", label: "TURN / PUSH" },
      ],
      chord: ["f", "multi"],
    },
    use: [
      { keys: "Turn MULTI (idle RX)", text: "Dial 1 — adjusts WIDTH by default whenever no menu, popup, or adjustable soft key has focus." },
      { keys: "Hold [F] + turn MULTI", text: "Dial 2 — check the MLT: preview label (defaults to 16-01 HF SSB PWR), then turn MULTI while holding [F]. Each click saves immediately." },
    ],
    setup: [
      { keys: "From F-LIST (e.g. CW SPEED)", text: "Tap [F] to the grid (such as CW SETTING → SPEED). Short-push MULTI to activate it if needed, then tap [F] once to dismiss the value bar so the cursor is back on the grid cell." },
      { keys: "From Menu (e.g. 16-03 HF PWR)", text: "Hold [F] (~2 s) to open Menu and scroll to any editable row (01-01 through 16-23) in browse mode." },
      { keys: "Hold MULTI (~1 s)", text: "Saves the highlighted item to Dial 1 (plain idle turn) and returns to the operating screen with a beep." },
      { keys: "Hold [F] + push MULTI", text: "Saves the highlighted item to Dial 2 ([F] + turn). Verify the new MLT: label on RX before turning." },
    ],
    tips: [
      "Stock soft-key focus takes priority over Dial 1 — if an adjustable key like WDH, DNR, or MON is focused, MULTI adjusts that key instead. Dial 2 ([F] + turn) works regardless of soft-key focus.",
      "Both dials automatically defer to stock behavior while transmitting.",
    ],
  },
  "softkey-pages": {
    mode: "setup-and-use",
    modeBadge: "Customizable · 6 total soft keys",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "softkeys",
      lcdLabel: "P1 ↔ P2",
      caption: "Hold [F] + tap [CLAR] to flip pages; double-tap [A]/[B]/[C] in Menu browse to assign a menu row.",
      controls: [
        { id: "f", action: "hold", label: "1. HOLD" },
        { id: "clar", action: "tap", label: "2. FLIP" },
        { id: "a", action: "tap" },
        { id: "b", action: "tap" },
        { id: "c", action: "tap" },
      ],
      chord: ["f", "clar"],
    },
    use: [
      { keys: "Hold [F] + tap [CLAR]", text: "Flips between Page 1 (P1) and Page 2 (P2). P1/P2 shows the active page on the left; holding [F] previews PG2/PG1 above CLAR." },
      { keys: "Tap [A] / [B] / [C]", text: "Triggers the active page’s assigned F-LIST function or Menu shortcut. Page 2 starts with WDH / DNR / MON." },
      { keys: "Tap [CLAR] alone", text: "Keeps stock Clarifier (RIT/XIT) behavior." },
    ],
    setup: [
      { keys: "Menu browse → tap [A]/[B]/[C] twice", text: "Switch to the page (P1 or P2) you want to edit, open Menu, highlight a row, tap [A]/[B]/[C] once to see P1 A? A=OK, then tap the same key again within 2.5 s until SAVED appears." },
      { keys: "F-LIST → hold [A]/[B]/[C] (~1 s)", text: "Replaces that key on the active page with an F-LIST function (stock method)." },
    ],
    tips: [
      "With Menu Favorites installed, tapping a plain key bound to 04-01, 11-07, or 16-01–16-06 also opens the live MULTI overlay; long-holding [A]/[B]/[C] in Menu browse still binds Shift favorites.",
    ],
  },
  "band-filters": {
    mode: "always-on",
    modeBadge: "Always on · No setup",
    group: "Tuning & Filters",
    panel: {
      lcdZone: "filter",
      lcdLabel: "WDH · DNR · APF",
      caption: "Filters, DSP, and Clarifier stay remembered per band and VFO automatically.",
      controls: [
        { id: "band", action: "tap", label: "BAND" },
        { id: "ab", action: "tap", label: "A/B" },
      ],
    },
    use: [
      { keys: "Band / VFO switch", text: "Automatically recalls your per-band WDH, SFT, DNR, CW APF, and Clarifier settings instead of resetting them." },
    ],
    tips: [
      "Check XIT and your transmit frequency after recalling a band or swapping VFOs before transmitting.",
      "Restore stock MAIN firmware before ever entering Service Alignment Mode.",
    ],
  },
  profiles: {
    mode: "setup-and-use",
    modeBadge: "User-recorded · 4 slots",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "banner",
      lcdLabel: "P3:FT8  LD/SV",
      caption: "Hold [F] + tap [QMB] (top-left), turn MULTI to pick P1–P4, hold MULTI to save or tap MULTI to load.",
      controls: [
        { id: "f", action: "hold", label: "1. HOLD" },
        { id: "qmb", action: "tap", label: "2. OPEN" },
        { id: "multi", action: "turn", label: "3. PICK/PUSH" },
      ],
      chord: ["f", "qmb"],
    },
    setup: [
      { keys: "Configure radio first", text: "Dial in your mode, TX power, audio/PTT routing, VOX, keyer, EQ, and meter settings." },
      { keys: "[F] + [QMB] → turn MULTI → hold MULTI (~1 s)", text: "Open the profile bar, pick P1:SSB, P2:CW, P3:FT8, or P4:USR, and hold MULTI ~1 s until SAVED appears." },
    ],
    use: [
      { keys: "[F] + [QMB] → turn MULTI → tap MULTI", text: "Pick any saved slot (LD/SV) and short-tap MULTI to load all stored settings at once (LOADED)." },
      { keys: "Tap [F] / [QMB] / wait 6 s", text: "Cancels the profile picker without changing settings." },
    ],
    tips: [
      "All four slots start EMPTY — the SSB, CW, FT8, and USR labels are just naming hints until you record your own setups.",
    ],
  },
  "data-wide-default": {
    mode: "always-on",
    modeBadge: "Always on in DATA-U / DATA-L",
    group: "Tuning & Filters",
    panel: {
      lcdZone: "filter",
      lcdLabel: "DATA 3000Hz",
      caption: "DATA-U and DATA-L open at 3000 Hz automatically for a full digital waterfall.",
      controls: [],
    },
    use: [
      { keys: "Select DATA-U or DATA-L", text: "Opens at 3000 Hz by default instead of 500 Hz. NAR stays 300 Hz, and manual WDH still adjusts from 50 to 3000 Hz." },
    ],
  },
  "quick-tune": {
    mode: "controls",
    modeBadge: "Simulator only · Do not install on radio",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "meters",
      lcdLabel: "5W TUNE · SWR",
      caption: "Simulator only: hold [F] + tap [A/B] (top edge) to key a 5 W CW tuning carrier.",
      controls: [
        { id: "f", action: "hold", label: "1. HOLD" },
        { id: "ab", action: "tap", label: "2. TUNE" },
      ],
      chord: ["f", "ab"],
    },
    use: [
      { keys: "Hold [F] + tap [A/B]", text: "Starts a simulated 5 W CW carrier with live SWR (and PO if Dual TX Meters is enabled) and a 10 s auto-stop." },
      { keys: "Any key / turn VFO", text: "Stops the tune carrier immediately and restores your previous mode and power." },
    ],
    tips: [
      "Simulator only — do not install on a radio until peak RF power is verified on a bench (#43).",
    ],
  },
  "atas-tune": {
    mode: "setup-and-use",
    modeBadge: "Configurable SWR target · ATAS-120A",
    group: "Controls & Shortcuts",
    panel: {
      lcdZone: "banner",
      lcdLabel: "ATAS TGT 1.5",
      caption: "Hold [F] + tap [V/M] (top edge) to pick your saved SWR stop target.",
      controls: [
        { id: "f", action: "hold", label: "1. HOLD" },
        { id: "vm", action: "tap", label: "2. TARGET" },
      ],
      chord: ["f", "vm"],
    },
    setup: [
      { keys: "Menu 16-15 TUNER SELECT", text: "Set 16-15 to ATAS." },
      { keys: "Hold [F] + tap [V/M]", text: "Cycles and saves your target SWR: 1.5:1 (default) → 1.8:1 → 2.0:1 → MIN → 1.3:1." },
    ],
    use: [
      { keys: "Tune ATAS normally", text: "Automatically slows to pulsed fine-tune steps below 2.8:1 SWR and backs up if it passes the minimum on 40 m." },
    ],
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
export function renderFrontPanelSvg(doc, spec = {}, { ariaLabel = "FT-891 front panel control diagram" } = {}) {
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
  svg.appendChild(svgEl(doc, "rect", {
    x: 86, y: 60, width: 186, height: 58, rx: 5,
    fill: "#071826",
    stroke: spec.lcdZone ? "#38bdf8" : "#223b54",
    "stroke-width": spec.lcdZone ? 1.8 : 1.2,
  }));
  // Subtle frequency inside LCD
  svg.appendChild(svgEl(doc, "text", {
    x: 179, y: 90, "text-anchor": "middle",
    fill: spec.lcdZone === "filter" ? "#38bdf8" : "rgba(186, 230, 253, 0.72)",
    "font-family": "JetBrains Mono, monospace", "font-size": 13.5, "font-weight": 700,
    "letter-spacing": "0.6",
  }, spec.lcdZone === "filter" && spec.lcdLabel === "7.032.50" ? "7.032.50" : "14.230.00"));

  // Highlighted LCD zone callouts
  if (spec.lcdZone === "top-right") {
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

    if (ctrl.kind === "knob") {
      svg.appendChild(svgEl(doc, "circle", {
        cx: ctrl.cx, cy: ctrl.cy, r: ctrl.r,
        fill: hi ? (isHold ? "rgba(245, 158, 11, 0.2)" : "rgba(56, 189, 248, 0.2)") : "var(--bg)",
        stroke: hi ? color : "var(--muted)",
        "stroke-width": hi ? 2.2 : 1.3,
      }));
      svg.appendChild(svgEl(doc, "circle", {
        cx: ctrl.cx, cy: ctrl.cy, r: Math.round(ctrl.r * 0.68),
        fill: "none",
        stroke: hi ? color : "var(--border-hi)",
        "stroke-width": hi ? 1.3 : 1,
      }));
      if (id === "vfo") {
        // Classic FT-891 finger dimple
        svg.appendChild(svgEl(doc, "circle", {
          cx: ctrl.cx + 12, cy: ctrl.cy + 10, r: 5.5,
          fill: "var(--panel-2)", stroke: hi ? color : "var(--muted)", "stroke-width": 1.1,
        }));
      }
      // Rotation arrows when action includes turn
      if (hi && (hi.action === "turn" || hi.action === "push-turn")) {
        const rr = ctrl.r + 5;
        svg.appendChild(svgEl(doc, "path", {
          d: `M ${ctrl.cx - rr * 0.72} ${ctrl.cy - rr * 0.72} A ${rr} ${rr} 0 0 1 ${ctrl.cx + rr * 0.72} ${ctrl.cy - rr * 0.72}`,
          fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linecap": "round",
        }));
        svg.appendChild(svgEl(doc, "path", {
          d: `M ${ctrl.cx + rr * 0.48} ${ctrl.cy - rr * 0.86} L ${ctrl.cx + rr * 0.76} ${ctrl.cy - rr * 0.70} L ${ctrl.cx + rr * 0.56} ${ctrl.cy - rr * 0.45}`,
          fill: "none", stroke: color, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round",
        }));
      }
      svg.appendChild(svgEl(doc, "text", {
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
    svg.appendChild(svgEl(doc, "rect", {
      x: ctrl.x, y: ctrl.y, width: ctrl.w, height: ctrl.h, rx: 3.5,
      fill: hi ? color : "var(--bg)",
      stroke: hi ? color : "var(--muted)",
      "stroke-width": hi ? 1.8 : 1.1,
    }));
    svg.appendChild(svgEl(doc, "text", {
      x: ctrl.x + ctrl.w / 2,
      y: ctrl.y + ctrl.h / 2 + 3,
      "text-anchor": "middle",
      fill: hi ? "#04131e" : "var(--text)",
      "font-family": "JetBrains Mono, monospace",
      "font-size": ctrl.label.length > 3 ? 6.8 : 7.6,
      "font-weight": 700,
    }, ctrl.label));

    if (hi) {
      const cx = ctrl.x + ctrl.w / 2;
      if (ctrl.kind === "top") {
        appendFingerCue(doc, svg, cx, ctrl.y - 3, "down", color);
      } else {
        appendFingerCue(doc, svg, cx, ctrl.y + ctrl.h + 4, "up", color);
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
  const hasTap = controls.some((c) => c.action === "tap" || c.action === "turn");
  if (hasHold || hasTap) {
    let lx = 12;
    if (hasHold) {
      svg.appendChild(svgEl(doc, "circle", { cx: lx + 4, cy: 172, r: 3.5, fill: "#f59e0b" }));
      svg.appendChild(svgEl(doc, "text", {
        x: lx + 11, y: 175, fill: "var(--muted)",
        "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
      }, "Hold"));
      lx += 48;
    }
    if (hasTap) {
      svg.appendChild(svgEl(doc, "circle", { cx: lx + 4, cy: 172, r: 3.5, fill: "#38bdf8" }));
      svg.appendChild(svgEl(doc, "text", {
        x: lx + 11, y: 175, fill: "var(--muted)",
        "font-family": "Space Grotesk, sans-serif", "font-size": 8.2, "font-weight": 600,
      }, controls.some((c) => c.action === "turn") ? "Tap / Turn" : "Tap"));
    }
  } else if (spec.lcdZone) {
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
      if (!existing || c.action === "hold" || c.action === "turn") {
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

function renderSingleLcdSvg(doc, scene, titleLabel, isPatched) {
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
      if (guide.tips?.length && (id === "band-filters" || id === "quick-tune")) {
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
export function buildOperatorCheatSheet(modIds, patchMetas = null) {
  const ordered = canonicalOrderPatchIds(modIds || [], { includeNonSimulatable: true });
  const buckets = new Map(CHEAT_SHEET_GROUPS.map((g) => [g, []]));
  const warnings = [];
  const observations = [];
  for (const id of ordered) {
    const mod = PATCH_BY_ID[id];
    const result = patchMetas ? operatorEvidence(id, patchMetas[id]?.sha256) : mod;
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

  if (sheet.groups.some((grp) => grp.entries.some((entry) => entry.status === "reported"))) {
    lines.push(
      ...wrapHangingLines(
        'Mods marked "Radio report" were observed on one FT-891 (paired trial 0CC-000QC7; installed file digests unconfirmed).',
        "Note: ",
        "      "
      )
    );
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
