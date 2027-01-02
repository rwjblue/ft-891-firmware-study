/**
 * Curated catalog of open-source Yaesu FT-891 firmware mods and
 * Recommended Pack presets spanning fventuri/891flash and rwjblue/ft-891-patches.
 *
 * Clean-room MIT metadata. 891flash patches are fetched
 * from an immutable rwjblue/891flash commit in the user's browser;
 * rwjblue/ft-891-patches public-mode JSONs (zero stock expect bytes) are
 * bundled under ./patches/.
 */

import { patchEvidence } from "./patch_evidence.js";
import { RECOMMENDED_SETTINGS_PROFILE } from "./preset_profiles.js";
import { sha256Hex } from "./sha256.js";

// Upstream 891flash community patch pin — synced one-way from rwjblue/ft-891-patches/data/891flash.toml.
export const FLASH_891_PATCHES_REF = "9498fd82f1a048c7fdee9bcf0e831f3f64fe4779";
export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/rwjblue/891flash/${FLASH_891_PATCHES_REF}/patches`;
export const FLASH_891_PATCHES_TREE_BASE = `https://github.com/rwjblue/891flash/tree/${FLASH_891_PATCHES_REF}`;
// WebSerial flasher engine pin — owned by this repo and locked to data/891flash-web.toml.
export const FLASH_891_ENGINE_REF = "9498fd82f1a048c7fdee9bcf0e831f3f64fe4779";
export const FLASH_891_ENGINE_TREE_BASE = `https://github.com/rwjblue/891flash/tree/${FLASH_891_ENGINE_REF}`;
export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/853e8cea17dd258967bd16b86a698a5ff47fb51f";

export const STOCK_DSP_DAT_SIZE = 124260;
export const FT891_SCOPE_DAT_SIZE = 127988;
export const DSP_DAT_MAX_SIZE = 196608; // 192 KiB (3 x 64 KiB NOR flash sectors)

export const PATCH_CATALOG = Object.freeze([
  // ── fventuri/891flash (including simulator-only fork fixes) ───────────────────────
  {
    id: "voltmeter",
    bitIndex: 0,
    version: "1.1",
    addedDate: "2026-09-12",
    name: "Live Supply Voltage",
    shortName: "Voltmeter",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/voltmeter`,
    boards: ["Main", "Panel"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Adds RM8; CAT",
    summary: "Shows live DC supply voltage in the upper right on receive and transmit.",
    stock: "Supply voltage isn’t shown on the operating screen.",
    solution: "Displays supply voltage (for example 13.8 V) in the upper right, hides automatically while DVS PLAY/REC, TOT, or APO status boxes are active, and adds the RM8; CAT query.",
    gesture: "Always on — no setup needed.",
    demoId: "volt-sag",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_voltmeter.patch.json`,
      sha256: "f1cf5a955cac90edb9f58af9e2b4a444d790d56a7fdbe58548760082f61782d2",
    },
  },
  {
    id: "bandupdown",
    bitIndex: 1,
    version: "3.0",
    addedDate: "2026-11-24",
    name: "One-Press Band Up / Down",
    shortName: "Band Up/Down",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/bandupdown`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    supersededBy: "band-key",
    supersessionReason: "Band Key Mode adds a runtime PICKER / UP-DN toggle in Menu 19-05 (CAT EX1905), keeps long-press [BAND] MODE SELECT, and runs on Key Bus so [FAST] and [BAND] cleanly respect Eco Dim wake and menus.",
    requires: [],
    conflicts: ["band-key"],
    footprint: "Main · One-press band stepping + silent-band chord window (via Key-Hook Chain 1.2)",
    summary: "Tap [BAND] to step up or [FAST]+[BAND] to step down, with silent-band hold for EQ quick-recall chords.",
    stock: "Tap [BAND] and turn the main dial to pick a band; hold [BAND] to pick a mode.",
    solution: "One-press band stepping on release in both directions (locked out during TX). Version 3.0 uses a silent-band hold on Key-Hook Chain 1.2 (included automatically) so [BAND]+[A/B] and [BAND]+[V/M] chords work cleanly with RX Audio EQ v2.0 without stepping bands; holding [BAND]/MODE no longer opens Mode Select (use [F] → MODS → MODE with Mode & Sideband Select, bind MODE to a soft key, or use CAT MD0<mode>; such as MD02; for USB).",
    gesture: "Tap [BAND] for band up or hold [FAST] + tap [BAND] for band down (decided on release; [BAND]+[A/B] or [V/M] skips stepping for EQ chords).",
    hardwareWarning: "Front-panel change: Band Up/Down 3.0 uses a silent-band hold for RX Audio EQ chords, so holding [BAND]/MODE no longer opens Mode Select (releasing [BAND] steps bands instead). Switch modes via [F] → MODS → MODE (with Mode & Sideband Select), bind MODE to a soft key, or use CAT MD0<mode>;.",
    demoId: "band-up",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_bandupdown.patch.json`,
      sha256: "123eae86c8700b36e6c9a61737ebb7198019793d878ff17698910e839343ac93",
    },
  },
  {
    id: "quickdial_fine",
    bitIndex: 2,
    version: "1.4",
    addedDate: "2026-11-16",
    name: "Fine Quick-Dial Steps",
    shortName: "Fine Quick Dial",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/quickdial`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    supersededBy: "smart-quick-dial",
    supersessionReason: "It adds mode-aware AUTO steps (500 Hz CW/DATA, 1 kHz SSB) and keeps Quick Dial sticky across Main VFO fine tuning.",
    requires: [],
    conflicts: ["smart-quick-dial"],
    footprint: "Main · Full CAT EX1401 support",
    summary: "Adds 1, 5, and 10 kHz steps to Menu 14-01 QUICK DIAL.",
    stock: "Menu 14-01 only offers 50, 100, and 500 kHz steps.",
    solution: "Adds 1, 5, and 10 kHz alongside the stock choices (defaults to 10 kHz).",
    gesture: "Set your step size in Menu 14-01 QUICK DIAL, then use Quick Dial from Spectrum Scope.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_quickdial_fine.patch.json`,
      sha256: "e29da754790473c44126552c91286f0bf3e726559fe42365145a6ba690ed565a",
    },
  },
  {
    id: "waitdefer",
    bitIndex: 3,
    version: "1.3",
    addedDate: "2026-11-17",
    name: "Delayed FC-50 WAIT message",
    shortName: "WAIT Defer",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/waitdefer`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · Inert if no FC-50 attached",
    summary: "Keeps the frequency visible while tuning with an FC-50 tuner attached.",
    stock: "The FC-50 WAIT banner hides the frequency as you spin the VFO dial.",
    solution: "Defers WAIT while the dial is moving so you can read the frequency as you tune.",
    gesture: "Automatic when an FC-50 is connected — no setup needed.",
    demoId: "fc50-waitdefer",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_waitdefer.patch.json`,
      sha256: "1835c905c03ccffafa8534213609c6b4baba6cf53feeae549c3e2e9adbce0777",
    },
  },
  {
    id: "modekeys",
    bitIndex: 4,
    version: "1.1",
    addedDate: "2026-11-29",
    name: "Per-Mode Soft Keys",
    shortName: "Per-Mode Soft Keys",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/modekeys`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: false,
    supersededBy: "softkey-pages",
    supersessionReason: "Hybrid Soft Keys includes per-mode Page 1 plus universal Page 2, Menu/MODS bindings, and non-destructive migration.",
    requires: [],
    conflicts: ["softkey-pages"],
    footprint: "Main · 4 mode sets saved across power-off",
    summary: "Switches the three soft keys automatically when you change modes.",
    stock: "The same [A], [B] and [C] assignments apply to every mode.",
    solution: "SSB, CW, DATA/RTTY and FM/AM each get their own set of assignments (v1.1 saves in-mode edits immediately across power-off). With Menu Favorites, CAT FK v1 can change functions without switching modes (simulator tested only).",
    gesture: "Change modes (SSB ↔ CW ↔ DATA) and assign [A]/[B]/[C] normally for each mode.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json`,
      sha256: "fa23f0e3a45d2681364d66c55d0798fa97335902ee4e25903c06a01f23970cb4",
    },
  },
  {
    id: "scope",
    bitIndex: 6,
    version: "1.2",
    dspDatOverhead: 3728,
    addedDate: "2026-12-08",
    name: "Live ±24 kHz Panadapter (DSP-FFT)",
    shortName: "DSP-FFT Panadapter",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/scope`,
    boards: ["Main", "DSP"],
    category: "Panadapter",
    simulatable: false,
    inRecommended: false,
    recommendedNote: "Fork relocation for upstream #7 · excluded from presets",
    requires: [],
    conflicts: ["eq"],
    footprint: "Main + DSP · 512-bin spectrum over USB (~5–6 fps)",
    summary: "Streams a ±24 kHz DSP spectrum over USB CAT to a PC panadapter app.",
    stock: "USB CAT does not stream live FFT spectrum data.",
    solution: "PC software polls a 512-bin (±24 kHz) FFT stream from DSP over CAT via ZS301;/ZS7;/ZS300;.",
    gesture: "PC software only (MAIN + DSP). Not supported in the browser simulator.",
    hardwareWarning: "Untested MAIN + DSP relocation — not yet verified on hardware.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_scope.patch.json`,
      sha256: "e7e349ca2c31bcf911fa98c873068c64407b298a3e7d7ac35f7329d4005289d3",
    },
  },
  {
    id: "eq",
    bitIndex: 42,
    version: "2.0",
    dspDatFormat: "dat",
    dspDatOverhead: 20660,
    addedDate: "2026-12-25",
    name: "RX Audio Equalizer (16-Band Graphic + 3-Band Parametric, DSP 02-05)",
    shortName: "RX Audio EQ (02-05)",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/eq`,
    boards: ["Main", "Panel", "DSP"],
    category: "Tuning & Filters",
    simulatable: false,
    inRecommended: false,
    supersededBy: "rx-eq",
    supersessionReason: "Native RX Parametric EQ (rx-eq) provides 3-band receive EQ via Menu 19-31 and [F] → MODS → EQ while keeping normal long-press [BAND]/MODE, zero PANEL changes, and full Band Scope stacking.",
    recommendedNote: "Optional (DSP 02-05 / CS4270 only — never flash on factory V02-06/V02-08 radios). Currently requires Band Up/Down 3.0 (swaps out Band Key Mode, so holding [BAND]/MODE no longer opens Mode Select — use [F] → MODS → MODE or bind MODE to a soft key) and conflicts with Panadapter. If you want 3-band RX EQ without giving up MODE hold or Band Scope, native RX Parametric EQ (rx-eq) is also available.",
    requires: ["bandupdown"],
    conflicts: ["scope"],
    footprint: "Main + Panel + DSP 02-05 · 16-band graphic + 3-band parametric RX EQ · ZE; CAT + 2×10 FRAM presets",
    summary: "16-band graphic + 3-band parametric RX EQ with on-radio UI, 2×10 presets, and ZE; CAT (DSP 02-05 only).",
    stock: "Receive audio shaping is limited to IF contour, shift, width, and notch rather than a multi-band graphic or parametric equalizer.",
    solution: "Adds two receive-only EQ engines in DSP 02-05 (bypassed by default; TX path untouched): a 16-band constant-Q graphic EQ ([FAST]+[A/B], 10 FRAM presets) and a 3-band RBJ parametric EQ with an in-kernel stability guard ([FAST]+[V/M], 10 unified FRAM presets), plus [BAND]+[A/B] and [BAND]+[V/M] quick-recall chords and ZE;/ZE4–6; CAT control. Currently requires Band Up/Down 3.0 (silent-band hold enables [BAND]+ chords; swaps out Band Key Mode) and Key-Hook Chain 1.2 (included automatically). As a side effect of Band Up/Down 3.0, holding [BAND]/MODE no longer opens Mode Select (releasing [BAND] steps bands instead) — switch modes via [F] → MODS → MODE, bind MODE to a soft key, or use CAT MD0<mode>; while RX Audio EQ is installed. Stacks with CESSB, DSP Idle Sleep, and DVS over USB CAT under the 192 KiB 3-sector DSP NOR limit; conflicts with DSP-FFT Panadapter. If you only need 3-band parametric RX EQ and want to keep normal long-press [BAND]/MODE and Panadapter stacking, see native RX Parametric EQ (rx-eq).",
    gesture: "Verify Menu 18-02 shows 02-05 first. Press [FAST]+[A/B] for 16-band graphic EQ (MULTI=band, AF=gain, [A]/[B]=SAV/RCL) or [FAST]+[V/M] for 3-band parametric EQ (AF=gain, DIAL=freq, MULTI=Q, push MULTI=band); [BAND]+[A/B] or [BAND]+[V/M] cycles presets, or control via ZE; CAT.",
    hardwareWarning: "DSP 02-05 (CS4270 codec) hardware only — incompatible with late-production V02-06 and rev-5 V02-08 radios (downgrading DSP locks the radio); verify Menu 18-02 shows 02-05 before flashing. Also requires Band Up/Down 3.0 (swaps out Band Key Mode; conflicts with DSP-FFT Panadapter): holding [BAND]/MODE no longer opens Mode Select (releasing [BAND] steps bands instead) — use [F] → MODS → MODE or bind MODE to a soft key to switch modes while RX Audio EQ is installed. Upstream tested eq 2.0 on hardware with upstream keyhook-chain 1.1 (retest stacked with relocated keyhook-chain 1.2 and ft-891-patches DSP mods pending).",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_eq.patch.json`,
      sha256: "ecdefac42c579481487960f6e8d0c7fc77971ee446b0b2d1e70923a34ad78954",
    },
  },

  // ── rwjblue/ft-891-patches (clean-room C/asm, simulator-tested) ───────────
  {
    id: "key-bus",
    bitIndex: 7,
    version: "1.2.0",
    addedDate: "2026-12-10",
    name: "[F]-Shift shortcuts",
    shortName: "[F]-Shift Layer",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/key-bus/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    internal: true,
    requires: [],
    conflicts: [],
    footprint: "Main · Base layer for front-panel shortcuts",
    summary: "Hold [F] to preview and trigger shortcuts added by companion mods.",
    stock: "Tap [F] opens F-LIST; hold [F] (~1 s) opens the numbered Menu.",
    solution: "Tap [F] still opens F-LIST. When any [F]-Shift mod is installed, hold [F] (0.25–2 s) previews Shift shortcuts and hold ~2 s opens Menu; when no Shift mod is installed, stock 1.0 s [F] Menu hold and < 1.0 s F-LIST release timing are preserved.",
    gesture: "Hold [F] to see your Shift shortcuts; release [F] without pressing another key to cancel.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/key-bus.patch.json",
      sha256: "f5e89dbe7dafe9e87a787c3a92dc2d6895c0baa1749825e9658d54a256c28685",
    },
  },
  {
    id: "menu-favorites",
    bitIndex: 8,
    version: "1.15.0",
    addedDate: "2026-12-10",
    name: "3 Programmable Menu Favorites",
    shortName: "Menu Favorites",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/menu-favorites/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves 3 custom slots across power-off",
    summary: "Bind any Menu (incl. 19-xx), MODS page/tool, or non-momentary F-LIST item to [F]+[A], [F]+[B], or [F]+[C].",
    stock: "Changing power, keyer type, or BFO means diving into the numbered menu.",
    solution: "Instant overlay editing for Keyer Type (04-01), SSB BFO (11-07), all six TX power settings (16-01 to 16-06, with 16-01 previewing HSP), Dynamic TX Power (TOOL:PWR), and any editable Menu 19-xx mod setting (with menu-bus 0.2+). Also binds any MODS page/tool (MODS, QTUNE, SWEEP, PROFL, PWR, CWDEC, MODE) and any non-momentary F-LIST function (excluding MOX, TXW, ATAS UP/DN), even without softkey-pages. On idle receive, CAT FK v1 can read and rebind favorites, plain keys, Hybrid Soft Keys (15 slots), community modekeys (1.0/1.1), or Shift MULTI — including MENU:19XX and MODS actions — without running them. Simulator tested only.",
    gesture: "Hold [F] + tap [A]/[B]/[C] to use; hold [A]/[B]/[C] in Menu browse (including 19-xx MODS) or [F]+[A]/[B]/[C] in F-LIST or MODS (tap [CLAR] first for PAGE:MODS) to rebind.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/menu-favorites.patch.json",
      sha256: "c27384ddee06b9394c207aac910747578b51829f4d763ff6a9debee64346ab05",
    },
  },
  {
    id: "shift-multi",
    bitIndex: 9,
    aliases: ["idle-multi"],
    version: "0.8.0",
    addedDate: "2026-12-10",
    name: "Shift MULTI ([F] + turn MULTI)",
    shortName: "Shift MULTI",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/shift-multi/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves Shift MULTI across power-off",
    summary: "Hold [F] + turn MULTI for rotary settings (power, WPM, 19-xx) or [F] + push MULTI for MODS/F-LIST/Menu.",
    stock: "Holding [F] while turning MULTI does nothing; plain MULTI adjusts whatever function is focused.",
    solution: "[F] + turn MULTI defaults to Dynamic TX Power (TOOL:PWR, showing AUTO:HF SSB through AUTO:50M OTHER with W suffix) and leaves plain MULTI completely stock. Releasing [F] immediately dismisses Shift MULTI’s own value box, DSP bar, or Meter/AGC popup. Bind any Menu row (01-01..18-03 or 19-xx mod settings), any non-momentary F-LIST function, or any MODS page/tool (MODS, QTUNE, SWEEP, PROFL, PWR, CWDEC, MODE) — rotary items step on [F] + turn MULTI and non-rotary items invoke cleanly on [F] + push MULTI. With Menu Favorites, CAT FK v1 can rebind Shift MULTI (including MENU:19XX and MODS actions) without running it (simulator tested only).",
    gesture: "Hold [F] + turn MULTI (rotary) or [F] + push MULTI (non-rotary) on RX. Rebind with [F] + push MULTI on any Menu row, non-momentary F-LIST function, or MODS item (tap [CLAR] first for PAGE:MODS).",
    demoId: "multi-power",
    source: {
      type: "local",
      url: "./patches/shift-multi.patch.json",
      sha256: "75d7ed68c08641d8515d5cd48650f72ebf4b8ba4a03b98778d221797bad2f614",
    },
  },
  {
    id: "dual-tx-meter",
    bitIndex: 10,
    version: "1.2.0",
    addedDate: "2026-12-10",
    name: "Simultaneous Dual TX Meters",
    shortName: "Dual TX Meters",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/dual-tx-meter/README.md`,
    boards: ["Main", "Panel"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Menu 19-14 / CAT EX1914 · Works alongside Voltmeter",
    summary: "Watch two live TX meters together (AUTO smart pairing or fixed PO/ALC/SWR/COMP/ID via Menu 19-14).",
    stock: "Only one transmit meter bar fits on screen at a time.",
    solution: "Adds a second live bar during TX. Menu 19-14 DUAL TX MTR (CAT EX1914) defaults to AUTO smart pairing (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, ID+PO) or locks the second bar to PO, ALC, SWR, COMP, or ID independently of F-LIST MTR (for example SWR + ALC). When stacked with CW Send Decoder (1.1.0+), CW transmit automatically splits Page 4 horizontally so a compact 34-column secondary meter shares the row with the last 10 sent CW characters while keeping Page 5 softkeys untouched. VFO-B or Clarifier returns automatically on RX.",
    gesture: "Always on during TX — choose your primary meter via F-LIST → MTR and secondary meter in Menu 19-14 DUAL TX MTR (CAT EX1914).",
    demoId: "dual-tx",
    source: {
      type: "local",
      url: "./patches/dual-tx-meter.patch.json",
      sha256: "da9d03fec8b72dee03a73ad5e21b2e1b9f48e4d245baabfc2fa1eb1cb3e5f4d2",
    },
  },
  {
    id: "band-filters",
    bitIndex: 11,
    version: "1.1.0",
    addedDate: "2026-12-11",
    name: "Per-Band Filter & DSP Memory",
    shortName: "Per-Band Filters",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/band-filters/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · 4 B RAM · 2 B FRAM · Menu 19-06 / CAT EX1906",
    summary: "Remembers receive filters, DNR, APF, and Clarifier per band and VFO with Menu 19-06 (OFF / SFT+WDH / ALL).",
    stock: "Switching bands or swapping VFOs resets filter width, shift, and DNR.",
    solution: "Preserves your filter, DSP, and Clarifier settings across band changes, VFO swaps, and memory recall. Switch live in Menu 19-06 BAND FILTERS (CAT EX1906): ALL (default), SFT+WDH (width & shift only), or OFF (stock reset, allowing Service Alignment Mode without reflashing).",
    gesture: "Active by default (ALL) — switch OFF / SFT+WDH / ALL anytime in Menu 19-06 BAND FILTERS (CAT EX1906).",
    source: {
      type: "local",
      url: "./patches/band-filters.patch.json",
      sha256: "f370b51b7c9c3e8aaaf6b8e3a85593ea4bbef7a8c696406a27db324456d56ac7",
    },
  },
  {
    id: "softkey-pages",
    bitIndex: 12,
    version: "2.4.0",
    addedDate: "2026-12-10",
    name: "Hybrid Per-Mode & Two-Page Soft Keys",
    shortName: "Hybrid Soft Keys",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/softkey-pages/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    recommendedNote: "Per-mode Page 1 + universal Page 2 (15 slots)",
    requires: ["key-bus"],
    conflicts: ["modekeys"],
    footprint: "Main · 15 plain soft keys saved across power-off (4 modes + P2)",
    summary: "Per-mode [A]/[B]/[C] soft keys on Page 1 (SSB, CW, DATA, FM/AM) plus a universal Page 2 via [F] + [CLAR].",
    stock: "Only three global soft keys ([A], [B], [C]) are shared across every operating mode.",
    solution: "Bind any F-LIST function, numbered Menu row (including Menu 19-xx mod items with menu-bus 0.2+), MODS grid, or MODS tool (QTUNE, SWEEP, PROFL, PWR, CWDEC, MODE) to any of the 15 slots. Migrates existing 1.x or modekeys layouts non-destructively. With Menu Favorites, CAT FK v1 configures all 15 slots via MODEKEYS + PAGES (including MENU:19XX and MODS tools), and editable 19-xx shortcuts open a live RX overlay. On RX a tool key can transmit.",
    gesture: "Change modes for per-mode Page 1, or hold [F] + tap [CLAR] to flip P1 ↔ P2. In Menu browse (including 19-xx MODS) tap [A]/[B]/[C], wait at least 0.25 s for the prompt, then tap the same key again.",
    demoId: "softkey-flip",
    source: {
      type: "local",
      url: "./patches/softkey-pages.patch.json",
      sha256: "69818471a5918e733526c6133570edbd56f8973ceb48cc9afda2332f314725d7",
    },
  },
  {
    id: "profiles",
    bitIndex: 13,
    version: "1.2.0",
    addedDate: "2026-12-11",
    name: "Operating Profiles",
    shortName: "Operating Profiles",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/profiles/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · 4 user-recordable slots saved across power-off",
    summary: "Save four radio setups (including display dimmers 02-02..02-04) and recall via MODS → PROFL or a hotkey.",
    stock: "Switching between SSB, CW, FT8, and Day/Night lighting means changing mode, power, audio routing, PTT, EQ, and dimmers one by one.",
    solution: "Stores and recalls mode, power, audio routing, PTT, EQ, and illumination dimmers (02-02 KEY BACKLIT, 02-03 LCD DIMMER, 02-04 TX/BUSY LED) across four user-recorded slots while keeping 02-01 LCD Contrast, oscillator calibration, and CAT port settings station-global. Launch from MODS → PROFL or bind PROFL directly to A/B/C, F+A/B/C, or F+MULTI.",
    gesture: "Tap F to MODS, select PROFL with MULTI (or press a bound PROFL hotkey), turn to a slot, and tap MULTI to load or hold ~1 s to save.",
    demoId: "profiles",
    source: {
      type: "local",
      url: "./patches/profiles.patch.json",
      sha256: "024457ee5fc64325bda5cd1e0740a1a15544a0890d1ca922cb08f365f19411df",
    },
  },
  {
    id: "data-wide-default",
    bitIndex: 14,
    version: "1.0.0",
    addedDate: "2026-12-11",
    name: "DATA Mode Default IF Width (Menu 19-07)",
    shortName: "DATA Default Width",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/data-wide-default/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · 4 B RAM · 2 B FRAM · Menu 19-07 / CAT EX1907",
    summary: "Opens DATA-U and DATA-L at 3000 Hz by default, configurable 500–3000 Hz in Menu 19-07 DATA WIDTH.",
    stock: "DATA-U/L starts at 500 Hz, clipping most of an FT8/JS8 waterfall until you manually widen it.",
    solution: "Defaults normal DATA width to 3000 Hz and lets you pick 500 / 800 / 1200 / 1400 / 1700 / 2000 / 2400 / 3000 Hz live in Menu 19-07 DATA WIDTH (CAT EX1907, with immediate VFO/DSP refresh) while keeping NAR at 300 Hz and full manual range (50–3000 Hz).",
    gesture: "Active automatically in DATA-U/L (3000 Hz default) — customize in Menu 19-07 DATA WIDTH (CAT EX1907).",
    source: {
      type: "local",
      url: "./patches/data-wide-default.patch.json",
      sha256: "cc283086bdebbbc2c12415ea0b7e317ae88fc57d2e64013b0e36bc62c3761d36",
    },
  },
  {
    id: "quick-tune",
    bitIndex: 15,
    version: "2.6.0",
    addedDate: "2026-12-11",
    name: "Quick Tune · adjustable CW carrier",
    shortName: "Quick Tune",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/quick-tune/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · 5–10 W ceiling · AUTO (30 s) or 2–30 s · simulator tested only",
    summary: "Press MULTI on QTUNE or a bound QTUNE key on receive to start a CW carrier immediately.",
    stock: "Tuning a manual tuner normally takes several mode and power changes.",
    solution: "Set a ceiling in Menu 19-11 (default 5 W; 8–10 W helps some external ATUs sense RF reliably). Lower power limits still apply. Menu 19-12 defaults to AUTO: stop on steady low indicated SWR or after 30 seconds, tolerating transient stock Hi-SWR while external ATUs hunt (hardware SWR/PLL fault alarms still abort). Choose a fixed 2–30 s time for manual tuning.",
    gesture: "Check the transmit frequency first. Tap F to MODS, turn to QTUNE and press MULTI once. An assigned QTUNE key also starts immediately. No confirmation. Press again to stop.",
    demoId: "quick-tune",
    source: {
      type: "local",
      url: "./patches/quick-tune.patch.json",
      sha256: "f136f78965aee293bba5d41cb6e035cd4dc79ec5c1bc45240d49db66b88b8a55",
    },
  },
  {
    id: "atas-tune",
    bitIndex: 16,
    version: "0.5.0",
    addedDate: "2026-12-11",
    name: "ATAS-120A tuning",
    shortName: "Smart ATAS Tune",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/atas-tune/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (v0.5.0 simulator-tested fix for v0.4.0's early-abort and 60 s recalibration issue — awaiting physical 20 m / 40 m ATAS-120A bench re-verification).",
    requires: [],
    conflicts: [],
    footprint: "Main · < 2.8:1 capture · jitter-smoothed adaptive pulses · Menu 19-01 / CAT EX1901",
    summary: "Slows the ATAS-120A near resonance and lets you pick the SWR target in Menu 19-01 ATAS TARGET (CAT EX1901).",
    stock: "The ATAS-120A motor can overshoot narrow SWR dips, especially on 40 m.",
    solution: "Slows to jitter-smoothed adaptive pulsed steps near a match, backs up with reversal hysteresis on overshoot, preserves tuned-valid calibration across non-convergent fine tunes, and saves your preferred target SWR (<=1.3, <=1.5 default, <=1.8, <=2.0, or MIN DIP) via Menu 19-01 ATAS TARGET / CAT EX1901 without needing Key Bus.",
    gesture: "Set Menu 16-15 TUNER SELECT to ATAS, and choose your stop target in Menu 19-01 ATAS TARGET (CAT EX1901).",
    demoId: "atas-tune",
    source: {
      type: "local",
      url: "./patches/atas-tune.patch.json",
      sha256: "77ba8add5f0dd4f71c37676fb1c4dba4d83ae54f61f377ec5779aed971d1d85e",
    },
  },
  {
    id: "cat-atas-tune",
    bitIndex: 22,
    version: "0.1.0",
    addedDate: "2026-12-17",
    name: "CAT ATAS-120A tune",
    shortName: "CAT ATAS Tune",
    author: "N9UEL & Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cat-atas-tune/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · 180 B cave · 0 B RAM/FRAM · stock FC-50 AC unchanged",
    summary: "Start or stop an ATAS-120A tune from Hamlib, flrig, or other CAT software using stock FT-891 AC commands.",
    stock: "With Menu 16-15 set to ATAS, stock firmware rejects every CAT AC write with ?;, so the Tune button in Hamlib and flrig does nothing.",
    solution: "Accepts stock FT-891 AC002;/AC012; to start a tune and AC000; to stop it on idle receive, and answers AC; with AC002; while tuning or AC000; when idle. Other tuner settings stay stock.",
    gesture: "Set Menu 16-15 TUNER SELECT to ATAS, then use Tune in Hamlib or flrig (or send AC002; / AC000; / AC; over CAT).",
    source: {
      type: "local",
      url: "./patches/cat-atas-tune.patch.json",
      sha256: "e86923183282a82c3939a6c2274515cf7765d23ec81570ce93612749e35ecb0e",
    },
  },
  {
    id: "mode-select",
    bitIndex: 19,
    version: "1.2.0",
    addedDate: "2026-12-15",
    name: "Mode & Sideband Select",
    shortName: "Mode & Sideband Select",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/mode-select/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · One scratch byte · Saves per-band & VFO sideband in stock band memory",
    summary: "Per-band LSB/USB in MODE SELECT (VFO, QMB, Memory, PMS); 4× faster VFO scroll with no 0.5 s auto-select.",
    stock: "BAND SELECT and MODE SELECT auto-accept after 0.5 s (64 VFO counts/cell); MODE SELECT offers only SSB, so picking a sideband requires Menu 11-07 (global across all bands).",
    solution: "Updates both BAND SELECT and MODE SELECT: neither auto-selects after 0.5 s (lists stay open until you click MULTI or press BAND; F or PTT cancels), and the VFO dial scrolls 4× faster (16 counts/cell vs. stock 64) alongside MULTI. Selecting SSB opens a second picker centered on AUTO: on VFO it saves LSB or USB per band and VFO while keeping Menu 11-07 on AUTO, and it also switches sideband live on QMB recall, Memory (001–099), Memory Tune (MT), and PMS/PMS-MT without modifying stored channel slots (5 MHz 501–513 and EMG channels fall back to stock). Also registers MODS → MODE (TOOL:MODE) when Function Pages 1.2+ is installed so Mode Select can be bound to A/B/C, F+A/B/C, or F+MULTI while still working standalone via hold [BAND].",
    gesture: "In BAND SELECT (tap BAND) or MODE SELECT (hold BAND or MODS → MODE), turn VFO (4× faster) or MULTI, then click MULTI or press BAND to confirm (no 0.5 s auto-select; F or PTT cancels). Choose SSB for LSB / AUTO / USB.",
    source: {
      type: "local",
      url: "./patches/mode-select.patch.json",
      sha256: "46e8d24843f8bb54b04b83243111919c7d1794059afb3e97d5bb14f013243082",
    },
  },
  {
    id: "swr-hold",
    bitIndex: 20,
    version: "1.1.0",
    addedDate: "2026-12-16",
    name: "SWR Hold",
    shortName: "SWR Hold",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/swr-hold/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 14 B RAM · 2 B FRAM · Menu 19-08 / CAT EX1908",
    summary: "After you unkey, see the highest valid SWR from the transmission you just finished (Menu 19-08: OFF / 3s–15s).",
    stock: "The SWR indication disappears when you return to receive. The last reading may not have been the highest.",
    solution: "Renders plain non-inverted text preferring the right side-badge column (R2/R3): SWR over 1.5 means the peak was 1.5 (with one free row you see just 1.5). Configure hold duration (OFF, 3s, 5s, 10s default, 15s) in Menu 19-08 SWR HOLD (CAT EX1908). No valid reading means no badge.",
    gesture: "Unkey and check the right badge column (or left fallback; customize hold time in Menu 19-08 SWR HOLD / CAT EX1908).",
    source: {
      type: "local",
      url: "./patches/swr-hold.patch.json",
      sha256: "b440e8ca2574029e4bb0af9b55520a020719da371fbf77609aa50b87803e2394",
    },
  },
  {
    id: "s-meter-hold",
    bitIndex: 21,
    version: "1.1.1",
    addedDate: "2026-12-16",
    name: "S-Meter Hold",
    shortName: "S-Meter Hold",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/s-meter-hold/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 68 B RAM · 2 B FRAM · Menu 19-09 / CAT EX1909",
    summary: "TX-only reminder badge: shows your last 5 s RX peak S-meter during TX (19-09; not stock 02-05 bar peak).",
    stock: "When you key up to reply, the transmit meter replaces the S-meter bar (stock Menu 02-05 PEAK HOLD holds peaks on the live RX/TX meter bar, not a pre-TX S-meter reminder).",
    solution: "Shown only during TX (unkeying clears it): displays the peak S-meter reading from your last 5 s of RX as a single plain non-inverted row (S0–S9 or +10–+60, no PK header row) preferring the right side-badge column (R2, or R3 below NAR and above FST) so it coexists cleanly with NAR and FST. Configure TX display duration (OFF, 3s, 5s default, 10s) in Menu 19-09 TX SMETER HOLD (CAT EX1909) — separate from stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar.",
    gesture: "Shown only while transmitting: look for the single-row frozen pre-TX peak in the right badge column (unkeying clears it). Menu 19-09 TX SMETER HOLD (CAT EX1909) sets TX badge duration — separate from stock Menu 02-05 meter bar PEAK HOLD.",
    source: {
      type: "local",
      url: "./patches/s-meter-hold.patch.json",
      sha256: "77920c775a5dd6b79caaadc65fc228e3e7bb6ea818fba7c3ae99bf4ff48458b2",
    },
  },
  {
    id: "swr-sweep",
    bitIndex: 18,
    version: "0.8.1",
    addedDate: "2026-12-15",
    name: "SWR Sweep",
    shortName: "SWR Sweep",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/swr-sweep/README.md`,
    boards: ["Main", "Panel"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    recommendedNote: "Experimental bench tool. Transmits automatically — simulator tested only; verify into a shielded dummy load, never on air.",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN + PANEL · 41 points · 1 relay cycle/pass · 1–5 kHz steps · no saved graphs",
    summary: "Auto-transmits on 41 frequencies (1 relay cycle/pass, RF-gate blanked). Shielded bench only, never on air.",
    stock: "The stock meter shows SWR at the current transmit frequency.",
    solution: "SWEEP holds the TX/RX relay closed across each in-band pass while blanking the RF carrier gate between steps (1 relay cycle instead of 41), plots 1.0–9.9:1 on auto-scaled 1–3, 1–5, or 1–11 graphs (clamping valid > 9.9 readings to 9.9 instead of aborting at >= 3.0:1 or stock >= 5.0:1 HI-SWR), pairs bottom-row ▲LOW and inverted [▼CUR] readouts with matching plot markers, reports live tuner status in the header (ATAS, TNR OFF, TNR BYP/TNR IN, or TNR ?), shows centered [BACK] fault notices (DETECTOR CLIP, PLL UNLOCKED, CHECK SWR CAL, SWEEP ABORTED) on genuine safety stops, and returns to the starting frequency. Update MAIN and PANEL together.",
    gesture: "F → MODS → SWEEP. Press MULTI for one pass. Hold about a second and release to repeat until stopped. Press to pause, turn to inspect. Tap F to exit. An assigned SWEEP key requests one pass only.",
    source: {
      type: "local",
      url: "./patches/swr-sweep.patch.json",
      sha256: "358e1976fd084c508d8cfe8c8d1908cdb9647c277641e2c44f1db18fe8578e8e",
    },
  },
  {
    id: "voice-memory-repeat",
    bitIndex: 23,
    version: "1.5.0",
    addedDate: "2026-12-18",
    name: "SSB Voice-Memory CQ Repeat",
    shortName: "Voice CQ Repeat",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/voice-memory-repeat/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · 26 B volatile RAM · 4 B FRAM · Menu 19-18 / 19-19 · Display Bus · FH-2 1–5",
    summary: "Long-hold CH1–CH5 soft keys or FH-2 1–5 on SSB simplex (PB on) to repeat voice CQ (Menu 19-18/19-19).",
    stock: "Tapping a CH1–CH5 soft key or FH-2 button 1–5 plays the recorded voice memory once with no repeat timer.",
    solution: "Short press stays one-shot; long hold (~1 s) on front-panel [A]/[B]/[C] (bound to CH1–CH5) or FH-2 remote keypad buttons 1–5 (no A/B/C binding required) repeats using Menu 19-18 VMR DELAY (19 presets: 1s–10s in 1 s steps plus 15s–5m, default 5s) and Menu 19-19 VMR REPEATS (INF default or 1–10), displaying RPT TX and live per-second countdown (RPT 1s–RPT59s, R 1:00–R 5:00) in the top-right PLAY banner (coexisting with Voltmeter, plus a brief PB OFF banner while held if F-LIST PB is off) and canceling cleanly across surfaces on any key, knob, PTT, mode, or frequency change. F-LIST, FH-2 MEM recording, direct frequency entry, and stock CW Menu 04-04 stay 100% stock.",
    gesture: "Turn F-LIST PB on, optionally adjust Menu 19-18 / 19-19, then long-hold (~1 s) FH-2 1–5 or CH1–CH5 bound to [A]/[B]/[C] to repeat; tap any control to stop.",
    source: {
      type: "local",
      url: "./patches/voice-memory-repeat.patch.json",
      sha256: "a898627d4f231923bdcfe3006ed373980fab4510f5184406957cbb9d7e830d1e",
    },
  },
  {
    id: "dynamic-power",
    bitIndex: 24,
    version: "0.2.2",
    addedDate: "2026-12-18",
    name: "Dynamic TX Power (MODS → PWR)",
    shortName: "Dynamic TX Power",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/dynamic-power/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · 0 B RAM/FRAM · zero stock hooks",
    summary: "One band- and mode-aware TX power shortcut (MODS → PWR) for the active TX VFO’s power setting (16-01–16-06).",
    stock: "TX power is split across six separate Menu rows (HF/50 MHz × SSB/AM/other), so a fixed shortcut edits the wrong setting when you change bands or modes.",
    solution: "Resolves the active transmit band and mode at runtime (including cross-band/cross-mode Split) and opens live RX MULTI editing with AUTO:HF SSB..AUTO:50M OTHER labels and W suffix via Menu Favorites (or stock Menu browse fallback). Assignable to P1/P2 keys, Shift favorites, and Shift MULTI.",
    gesture: "Tap [F] → MODS → PWR, or bind PWR to a plain key (hold A/B/C), Shift favorite ([F]+A/B/C), or Shift MULTI ([F]+push MULTI).",
    source: {
      type: "local",
      url: "./patches/dynamic-power.patch.json",
      sha256: "f05d800f6a3ee58684d367490c8a69869aff3b9c9a3e134bbff886a42be841aa",
    },
  },
  {
    id: "us-60m-vfo",
    bitIndex: 25,
    version: "0.1.1",
    addedDate: "2026-12-18",
    name: "US 60 m VFO Operation",
    shortName: "US 60 m VFO",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/us-60m-vfo/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (US only). Enables 60 m VFO TX + 9 W sub-band clamp. Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN · 0 B RAM/FRAM · US units only · Badge Bus status",
    summary: "Simplex VFO TX on unmodified US FT-891s across the 2026 60 m sub-band (9 W cap) and four 100 W channels.",
    stock: "Unmodified US units inhibit ordinary VFO transmit on 60 m and have no power cap on M-503/M-508.",
    solution: "Permits CW-U/CW-L, USB, and DATA-U on the 4 discrete channels and 5351.5–5366.5 kHz sub-band, clamps runtime and CAT-reported power to ≤ 9 W inside the sub-band (including M-503/M-508), and shows 60M / CH1–CH5 or 9W via Badge Bus. Non-US and MARS-unlocked radios stay stock.",
    gesture: "Tune plain simplex VFO into an eligible US 60 m channel or sub-band in CW-U/CW-L, USB, or DATA-U (dummy-load verify before on-air use).",
    hardwareWarning: "Enables 60 m VFO TX and 9 W sub-band clamping on unmodified US units — simulator tested only; verify power into a dummy load before on-air use.",
    source: {
      type: "local",
      url: "./patches/us-60m-vfo.patch.json",
      sha256: "bf34dd760ee0231fd5ec4b9ab8d23d69fad31d93474cd6f4c41adf2835701234",
    },
  },
  {
    id: "smart-quick-dial",
    bitIndex: 26,
    version: "0.2.0",
    addedDate: "2026-12-18",
    name: "Smart Quick Dial (Mode-Aware & Sticky)",
    shortName: "Smart Quick Dial",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/smart-quick-dial/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: ["quickdial_fine"],
    footprint: "MAIN · 0 B RAM/FRAM · Full CAT EX14010;–EX14016;",
    summary: "Mode-aware AUTO (500 Hz CW/DATA, 1 kHz SSB) + 1/5/10 kHz in Menu 14-01, sticky across Main VFO tuning.",
    stock: "Menu 14-01 only offers 50/100/500 kHz steps, and turning the Main VFO dial immediately cancels Quick Dial.",
    solution: "Adds AUTO alongside 1/5/10/50/100/500 kHz, aligns [CLAR] reset and the Menu 14-01 default indicator on AUTO (EX14016;), and keeps VFO-A Quick Dial armed while fine-tuning with the Main VFO knob (Memory → MT focus clearing stays stock).",
    gesture: "Press MULTI once on VFO for coarse grid jumps, fine-tune with Main VFO, and pick AUTO (default) or a fixed step in Menu 14-01.",
    source: {
      type: "local",
      url: "./patches/smart-quick-dial.patch.json",
      sha256: "2fe4aef81c942cea6cebbb6ee881706866afd8f0f6eef140c8f7ae01e4942d7a",
    },
  },
  {
    id: "vfo-dial-steps",
    bitIndex: 27,
    version: "0.1.0",
    addedDate: "2026-12-18",
    name: "VFO Dial Steps (50 Hz / 100 Hz / 10 Hz+1 kHz)",
    shortName: "VFO Dial Steps",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/vfo-dial-steps/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 0 B extra RAM/FRAM · stock-rollback safe",
    summary: "Adds 50 Hz, 100 Hz, and 10Hz/1kHz steps to Menu 14-02/14-03/14-05 (500 Hz / 1 kHz grid-snapped with FAST).",
    stock: "Main VFO tuning tops out at 100 Hz with [FAST] in SSB, AM, and CW/RTTY/DATA.",
    solution: "Adds 50Hz (500 Hz FAST), 100Hz (1 kHz FAST), and 10Hz/1kHz (10 Hz normal, 1 kHz FAST) with grid snapping, caps Clarifier at ≤ 10 Hz, keeps stock defaults and CAT EX1403 numbering, and saves cleanly inside the stock menu block.",
    gesture: "Choose 50Hz, 100Hz, or 10Hz/1kHz in Menu 14-02, 14-03, or 14-05, then tap [FAST] for 500 Hz or 1 kHz grid-snapped tuning.",
    source: {
      type: "local",
      url: "./patches/vfo-dial-steps.patch.json",
      sha256: "17aed071614f1dab11b98fd55eeeae2b44fb303f3d5b795b3e95511aba99c65a",
    },
  },
  {
    id: "clar-xit",
    bitIndex: 28,
    version: "0.1.0",
    addedDate: "2026-12-18",
    name: "Clarifier Long-Press XIT Toggle",
    shortName: "Clarifier XIT Toggle",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/clar-xit/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · 1 B RAM · 0 B FRAM · preserves Menu 05-18",
    summary: "Hold [CLAR] (~1 s) on RX for temporary XIT (TX) or RX ↔ TX toggle without modifying Menu 05-18.",
    stock: "Switching between RIT and XIT requires diving into Menu 05-18 CLAR SELECT, which permanently overwrites your default.",
    solution: "Short-press [CLAR] on release toggles Clarifier in your saved Menu 05-18 mode; long-press (~1 s) turns Clarifier ON in temporary TX (XIT) mode or flips RX ↔ TX keeping the offset intact. Auto-clears when turned OFF; power cycles never persist XIT.",
    gesture: "Tap [CLAR] for saved RIT/XIT mode; hold [CLAR] (~1 s) to enter temporary XIT or flip RX ↔ TX.",
    source: {
      type: "local",
      url: "./patches/clar-xit.patch.json",
      sha256: "6c547ea6d1bf8a3ce98e79b0b88cd7eaf75d4a0f7366086a65da135d0b65e6a1",
    },
  },
  {
    id: "scope-auto-level",
    bitIndex: 29,
    version: "1.0.0",
    addedDate: "2026-12-19",
    name: "Band Scope Auto Level",
    shortName: "Band Scope Auto Level",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/scope-auto-level/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 4 B RAM · 2 B FRAM · Menu 19-03 / CAT EX1903",
    summary: "Automatic noise-floor tracking and contrast scaling (AUT) via Scope [C] softkey or Menu 19-03 SCOPE AUTO LVL.",
    stock: "The LCD band scope only offers three fixed manual levels (LV1, LV2, LV3), leaving weak signals buried in grass on noisy bands.",
    solution: "Adds inverted AUT to the [C] softkey cycle (LV1 → LV2 → LV3 → AUT → LV1) and Menu 19-03 SCOPE AUTO LVL (CAT EX1903), non-destructively scaling outgoing scope frames across the full 25-pixel bar height while clamping quiet bands. Defaults ON, persists in FRAM, and keeps stock level flags within LV1–LV3 for clean rollback.",
    gesture: "Open the Band Scope and tap [C] to cycle LV1 → LV2 → LV3 → AUT, or toggle ON/OFF in Menu 19-03 (CAT EX1903).",
    source: {
      type: "local",
      url: "./patches/scope-auto-level.patch.json",
      sha256: "6859da01055e0e4d8e2f1267ea9c2a820fe6fe361ba00a059a9c29a01aadf4d6",
    },
  },
  {
    id: "swr-tone",
    bitIndex: 30,
    version: "0.3.0",
    addedDate: "2026-12-19",
    name: "SWR Audio Tone (Quick Tune & Sweep)",
    shortName: "SWR Audio Tone",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/swr-tone/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 8 B RAM · 2 B FRAM · Menu 19-02 / CAT EX1902 · default OFF",
    summary: "Opt-in falling-pitch local SWR audio cue (480–1040 Hz) during Quick Tune and Sweep via Menu 19-02.",
    stock: "Tuning a manual antenna tuner by SWR requires watching the LCD meter while adjusting controls.",
    solution: "Enable or disable in Menu 19-02 SWR TONE / CAT EX1902 (default OFF, saved in FRAM; no Key Bus or Display Bus dependency). Sounds 480 Hz at 1.0:1 up to 1040 Hz at 4.0:1+ at Menu 05-04 beep level even with MONI = OFF, and stops immediately on invalid readings, warnings, cancel, or preemption.",
    gesture: "Toggle ON/OFF in Menu 19-02 SWR TONE (CAT EX1902); runs automatically during Quick Tune and SWR Sweep.",
    hardwareWarning: "Simulator tested only (default OFF) — verify zero TX modulation leakage on a dummy load with a second receiver / SDR before enabling for on-air use.",
    source: {
      type: "local",
      url: "./patches/swr-tone.patch.json",
      sha256: "2a6013724e24b07d00176a26ee15a90b5d37f12deba3487129a71c900302d32b",
    },
  },
  {
    id: "band-badge",
    bitIndex: 31,
    version: "1.1.0",
    addedDate: "2026-12-20",
    name: "Momentary Band Badge",
    shortName: "Band Badge",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/band-badge/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 4 B volatile RAM · no FRAM · Display Bus · no PANEL changes",
    summary: "Shows the active meter band (160M, 80M–10M, 6M, MW, GEN) in a centered top-center toast for ~2 s on RX.",
    stock: "When changing bands, the meter band name is not briefly confirmed in the operating screen's top-center banner.",
    solution: "Displays the active band label in a centered 10-character top-center toast (matching Quick Tune's STABLE banner) for ~2 seconds after every RX band change — including stock BAND SELECT (PICKER), UP-DN, VFO boundary tuning, and CAT — without occupying any side-badge slot, then clears automatically.",
    gesture: "Automatic on every RX band change (picker, [BAND] / [FAST]+[BAND], VFO crossing, or CAT) — no setup needed.",
    source: {
      type: "local",
      url: "./patches/band-badge.patch.json",
      sha256: "3219b4fa4f3679e4bd46c70275270ef407ca44db6aa486ca8587e242e34cd5a0",
    },
  },
  {
    id: "idle-sleep",
    bitIndex: 32,
    version: "0.2.0",
    addedDate: "2026-12-20",
    name: "Runtime CPU Idle Sleep",
    shortName: "CPU Idle Sleep",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/idle-sleep/README.md`,
    boards: ["Main", "Panel"],
    category: "Power & Battery",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional power-saving mod (MAIN + PANEL, mixed-flash safe). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN + PANEL · 0 B RAM/FRAM · standalone · mixed-flash safe",
    summary: "CPU Sleep on MAIN/PANEL, 22.12 MHz post-boot clocks, and stopped unused MAIN timers/SCI6.",
    stock: "Both MAIN and PANEL H8SX MCUs busy-spin at ~44.24 MHz with unused timers and idle tuner UART clocked continuously.",
    solution: "Enters CPU Sleep mode (SBYCR.SSBY = 0) at the bottom of idle main-loop passes, reduces post-boot clocks via SCKCR = 0x0112 (Iphi = Pphi = 22.12 MHz, Bphi = 11.06 MHz; peripheral baud rates, 1 ms ticks, PWMs, and WDT unchanged), and stops MAIN's unused 8-bit timers (TMR0–7) plus idle SCI6 (cleanly re-enabled on FC-50 tuner init). Skips sleep during TX, scope sweeps, queued CAT commands, or pending UART/tick work, and restores PANEL SSBY = 1 on power-loss IRQ0.",
    gesture: "Always on — no controls or setup required. Simulator tested only; bench current verification pending.",
    source: {
      type: "local",
      url: "./patches/idle-sleep.patch.json",
      sha256: "8794fc54b264e0f0d72389d00467b23d9893f62e9db5ca43ad01a7ce732f05bd",
    },
  },
  {
    id: "eco-dim",
    bitIndex: 33,
    version: "1.0.0",
    addedDate: "2026-12-20",
    name: "Eco Backlight Dimming",
    shortName: "Eco Backlight Dim",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/eco-dim/README.md`,
    boards: ["Main", "Panel"],
    category: "Power & Battery",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN + PANEL · 9 B RAM · 4 B FRAM · Menu 19-04 / CAT EX1904 · default OFF",
    summary: "Two-stage backlight auto-dim and 0% PWM off via Menu 19-04 ECO DIM plus manual 00 in 02-02–02-04.",
    stock: "LCD and key backlights stay continuously lit on receive, and Menus 02-02–02-04 cannot be lowered to 00.",
    solution: "Steps LCD (02-03) and Key (02-02) to min(user, 1) after T idle and true 0% PWM off at 2×T (with PANEL companion; safely renders level 1 on stock PANEL) while keeping LCD glass active and TX/BUSY LED lit at full level during TX. Configure via Menu 19-04 ECO DIM / CAT EX1904 (OFF, 15 SEC, 30 SEC, 60 SEC, 3 MIN; defaults OFF) and allow manual 00 in Menus 02-02–02-04 and CAT DA/EX (02-01 Contrast stays 1..15). Stage 2 dark swallows the first front-panel action key to prevent blind misfires while passing PTT, CW, PWR/LOCK, and knobs through immediately.",
    gesture: "Set timeout in Menu 19-04 ECO DIM (CAT EX1904: OFF, 15 SEC, 30 SEC, 60 SEC, 3 MIN), or set 00 in Menus 02-02–02-04.",
    source: {
      type: "local",
      url: "./patches/eco-dim.patch.json",
      sha256: "0c6e7ad9040479716d5544954e08560db9ad00cee529c0ce2ccc25a8caba356e",
    },
  },
  {
    id: "band-key",
    bitIndex: 34,
    version: "1.0.0",
    addedDate: "2026-12-21",
    name: "Band Key Mode (Picker / Up-Down)",
    shortName: "Band Key Mode",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/band-key/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: ["bandupdown"],
    footprint: "MAIN · 4 B RAM · 2 B FRAM · Menu 19-05 / CAT EX1905",
    summary: "Tap [BAND] to open Band Select by default. Choose UP-DN in Menu 19-05 for one-press band changes.",
    stock: "Tapping [BAND] always opens the Band Select picker; switching to one-press band stepping requires flashing a fixed patch.",
    solution: "Switch between PICKER (default) and UP-DN in Menu 19-05 BAND KEY without reflashing. Send EX19050; for PICKER or EX19051; for UP-DN over CAT. Upgrading keeps your saved choice.",
    gesture: "Tap [BAND] for Band Select in PICKER. In UP-DN, tap [BAND] to step up or hold [FAST] and tap [BAND] to step down. Hold [BAND] for MODE SELECT in either mode.",
    demoId: "band-up",
    source: {
      type: "local",
      url: "./patches/band-key.patch.json",
      sha256: "dbc834604eeeb1ddc4bf76ddadbf906ff1967925c483260469064d6fda49e82b",
    },
  },
  {
    id: "dsp-idle",
    bitIndex: 35,
    version: "0.2.2",
    dspDatOverhead: 296,
    addedDate: "2026-12-21",
    name: "DSP Idle Sleep & DNR/DNF Gating (DSP 02-05)",
    shortName: "DSP Idle Sleep (02-05)",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/dsp-idle/README.md`,
    boards: ["DSP"],
    category: "Power & Battery",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (DSP 02-05 / CS4270 only — never flash on factory V02-06/V02-08 radios). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "DSP 02-05 only · 288 B L2 cave · 0 B L2 RAM · stacks with all 3 other DSP mods",
    summary: "DSP 02-05 (CS4270) receive power saver: MEGPD idle sleep, 250 Hz SPI1 polling, and DNR/DNF gating.",
    stock: "The TMS320C6746 DSP busy-spins 100%, polls the SPI1 S-meter ADC at ~48 kHz, and runs DNR/DNF routines even when disabled.",
    solution: "Throttles SPI1/INT7 S-meter polling to 250 Hz, gates DNR and DNF off when disabled (with click-free resets and [-0.9f, +0.9f] audio limiter), and enters megamodule IDLE sleep (PDCCMD.MEGPD = 1) between idle loop passes (~70.9% active-RX sleep in C674x emulator) while keeping UART0, active TX, and DVS/NOR awake. Strictly DSP 02-05 (CS4270) hardware only; stacks cleanly with DSP-FFT Panadapter, DVS over USB CAT, and CESSB all together under 128 KiB.",
    gesture: "Always on once flashed to a confirmed DSP 02-05 (CS4270) unit — watch live MEGPD sleep telemetry in the browser simulator’s Bench Tools.",
    hardwareWarning: "DSP 02-05 (CS4270 codec) hardware only — incompatible with late-production V02-06 and rev-5 V02-08 radios (downgrading DSP locks the radio). Verify Menu 18-02 shows 02-05 before flashing; physical bench verification pending.",
    source: {
      type: "local",
      url: "./patches/dsp-idle.patch.json",
      sha256: "d6c3da63b434d4551ab2786a152ddbac8243cf57c6d9ccc1d19c1962fee5e874",
    },
  },
  {
    id: "cat-dvs-upload",
    bitIndex: 36,
    version: "0.1.3",
    dspDatOverhead: 1096,
    addedDate: "2026-12-21",
    name: "USB CAT voice memory upload & backup",
    shortName: "DVS over USB CAT",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cat-dvs-upload/README.md`,
    boards: ["Main", "DSP"],
    category: "Tuning & Filters",
    simulatable: false,
    inRecommended: false,
    recommendedNote: "Optional PC tool · DSP 02-05 (CS4270) only · simulator tested only",
    requires: [],
    conflicts: [],
    footprint: "MAIN 01-10 + DSP 02-05 · 1,088 B DSP cave · stacks with all 3 other DSP mods",
    summary: "Back up voice memories CH1–CH5 or load a WAV clip from a computer over USB CAT.",
    stock: "Recording a voice memory requires the hand microphone.",
    solution: "Use the companion dvs_upload.py tool to read a channel or replace it with a clip. Processed uses your speech processor, TX EQ and passband settings. Raw bypasses that processing.",
    gesture: "Check Menu 18-02 first. On idle receive, probe and download the channel before uploading. Upload erases the selected channel by default. No browser file transfer.",
    hardwareWarning: "Only for confirmed DSP 02-05 (CS4270). Never downgrade a factory V02-06 or newer radio, including V02-08: it can lock the radio. Physical testing pending.",
    source: {
      type: "local",
      url: "./patches/cat-dvs-upload.patch.json",
      sha256: "0d14d1a71b0151204298c8afcdeeba66a3be79aff40c17e263eb38384a0ef249",
    },
  },
  {
    id: "cw-decode",
    bitIndex: 37,
    version: "1.1.0",
    addedDate: "2026-12-23",
    name: "CW Send Decoder",
    shortName: "CW Send Decoder",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cw-decode/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (CW/CW-R live sending only; default OFF). 1.0.0 radio tested; 1.1.0 simulator tested (shares Page 4 with Dual TX Meters on CW TX).",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · 28 B RAM · 2 B FRAM · Menu 19-10 / CAT EX1910 · default OFF",
    summary: "Shows live sent CW (15 chars RX, 10 chars beside Dual TX Meters on CW TX; Menu 19-10, default OFF).",
    stock: "The FT-891 has no built-in readout to verify your own paddle or straight-key CW sending during sidetone practice or on-air keying.",
    solution: "Decodes live CW sending from a straight key or electronic keyer in CW/CW-R (including sidetone-only practice with stock break-in OFF) across the 15-character sub-line and clears after 8 s of silence. When stacked with Dual TX Meters (1.2.0+), CW transmit automatically splits Page 4 horizontally (compact 34-column secondary meter on the left + last 10 CW characters on the right, Page 5 softkeys untouched) and expands back to 15 characters on RX. Set OFF, SEND, RECEIVE (unavailable), or BOTH (send only) in Menu 19-10 CW DECODE (CAT EX1910), toggle sending from MODS → CWDEC, or bind CWDEC directly to A/B/C, F+A/B/C, or F+MULTI. Never saves sent text; SEND does not disable transmission.",
    gesture: "Set Menu 19-10 CW DECODE to SEND (CAT EX19101;) or tap MODS → CWDEC in CW/CW-R; leave stock break-in OFF for sidetone-only practice.",
    source: {
      type: "local",
      url: "./patches/cw-decode.patch.json",
      sha256: "b45a24b607c7a6fafb0061c42aced730b896a5b5b19ab83b8a19d24d413355c2",
    },
  },
  {
    id: "cessb",
    bitIndex: 38,
    version: "0.2.3",
    dspDatOverhead: 1640,
    addedDate: "2026-12-23",
    name: "Controlled-Envelope SSB (CESSB, DSP 02-05)",
    shortName: "CESSB (DSP 02-05)",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cessb/README.md`,
    boards: ["Main", "DSP"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (DSP 02-05 / CS4270 only — never flash on factory V02-06/V02-08 radios). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN 01-10 + DSP 02-05 only · 1,632 B DSP cave · Menu 19-13 / CAT EX1913 · stacks with all 3 other DSP mods",
    summary: "CESSB SSB speech processor (DSP 02-05 / CS4270 only) with live Menu 19-13 A/B toggle vs. stock PROC.",
    stock: "Stock PROC compresses audio before the IIR EQ, TX passband, Hilbert, and 24 kHz IF filters, which regenerate ~2.4–3.1 dB of envelope overshoot peaks.",
    solution: "Replaces pre-filter compression in USB/LSB when PROC is ON and Menu 19-13 CESSB is ON (default) with Weaver-folded complex-envelope clipping, linear-phase FIR cleanup, W9GR overshoot control, and 1:8 polyphase interpolation feeding real gain reduction to COMP. Set 19-13 OFF (CAT EX19130;) for bit-exact stock PROC A/B testing without reflashing; PROC OFF and DATA/CW/AM/FM stay bit-exact stock. Mixed-flash safe; stacks simultaneously with dsp-idle, cat-dvs-upload, and Panadapter under the 128 KiB DSP NOR ceiling.",
    gesture: "Check Menu 18-02 shows 02-05 first. Enable PROC (30–80) in USB/LSB; toggle Menu 19-13 CESSB ON ↔ OFF (EX19131; / EX19130;) to A/B compare against stock PROC on a dummy load.",
    hardwareWarning: "DSP 02-05 (CS4270 codec) hardware only — incompatible with late-production V02-06 and rev-5 V02-08 radios (downgrading DSP locks the radio). Verify Menu 18-02 shows 02-05 before flashing; simulator tested only (dummy-load & physical RF bench verification pending).",
    source: {
      type: "local",
      url: "./patches/cessb.patch.json",
      sha256: "53097e4fc402add888e877f9b1e2f9800733c589e6e91d5e1df7446a69adaffd",
    },
  },
  {
    id: "true-ipo",
    bitIndex: 39,
    version: "1.0.0",
    addedDate: "2026-12-23",
    name: "True IPO (RFAMP1 Bypass Without 12 dB ATT)",
    shortName: "True IPO",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/true-ipo/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 2-byte in-place edit · 0 B cave/RAM/FRAM · 100% rollback-safe",
    summary: "Makes IPO-only silently bypass RFAMP1 (PD6=0, PD7=0) without engaging the 12 dB RL1001 attenuator relay.",
    stock: "On stock MAIN 01-10, turning IPO ON without ATT clicks in the 12 dB RL1001 attenuator while leaving RFAMP1 powered on (the exact same hardware state as ATT-only).",
    solution: "Changes the (ATT=OFF, IPO=ON) Port D output from (1, 1) to (0, 0) so all four (ATT, IPO) states are distinct and IPO-only provides true zero-attenuation RFAMP1 bypass. Because ATT-only still emits stock IPO’s exact (1, 1) state, putting IPO-only on VFO-A and ATT-only on VFO-B lets you tap [A/B] to A/B compare live without reflashing.",
    gesture: "Use stock F-LIST IPO and ATT (or CAT PA00;/PA01; and RA00;/RA01;). Set VFO-A to IPO-only and VFO-B to ATT-only to tap [A/B] and compare True IPO vs. stock IPO live.",
    source: {
      type: "local",
      url: "./patches/true-ipo.patch.json",
      sha256: "18209eb1003c2dde62d99f5465a0f7cefdaee91afd1ed305843edc54fbf5f152",
    },
  },
  {
    id: "scope-band-switch",
    bitIndex: 40,
    version: "0.1.0",
    addedDate: "2026-12-24",
    name: "Spectrum Scope RX BPF & VCO Band Switch Fix",
    shortName: "Scope Band Switch Fix",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/scope-band-switch/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 8 B cave · 0 B RAM/FRAM · 100% rollback-safe",
    summary: "Latches RX BPF & 1st-LO VCO shift-register bits when Band Scope sweeps cross 1.7, 9.9, 13.9, 20.9, or 33 MHz.",
    stock: "During built-in spectrum scope sweeps, stock MAIN 01-10 updates the PLL and DDS across band boundaries without latching the RF shift register, leaving the pre-sweep RX BPF and VCO bank active.",
    solution: "Calls stock rf_shift_reg_update at the tail of each scope frequency step (matching normal VFO tuning) so sweeps crossing 1.7, 9.9, 13.9, 20.9, or 33.0 MHz switch RX BPF and 1st-LO VCO banks cleanly with zero extra Port A traffic on in-band bins, and restores the operating VFO when the sweep completes.",
    gesture: "Automatic whenever you run the built-in Band Scope — no setup needed.",
    source: {
      type: "local",
      url: "./patches/scope-band-switch.patch.json",
      sha256: "05edd2c76291037a9715a9002ffc6a308f5a4fd91af8679d1666056e214c047a",
    },
  },
  {
    id: "ctcss-lpf-sync",
    bitIndex: 41,
    version: "0.1.0",
    addedDate: "2026-12-24",
    name: "CTCSS / DCS RX LPF Select (PD2) Sync Fix",
    shortName: "CTCSS / DCS LPF Sync",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/ctcss-lpf-sync/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 40 B cave · 0 B RAM/FRAM · 100% rollback-safe",
    summary: "Keeps CTCSS/DCS RX LPF select (PD2) synced on cold boot and MULTI scrolling across 127.3 ↔ 131.8 Hz or DCS.",
    stock: "On stock MAIN 01-10, booting into FM TSQL (67.0–127.3 Hz) or DCS, or scrolling MULTI across the 127.3 ↔ 131.8 Hz tone threshold, leaves the hardware RX LPF select pin (PD2) stale until you retune, change mode, or transmit.",
    solution: "Immediately mirrors the CTCSS/DCS low-pass filter select flag onto Port D bit 2 (PD2) whenever RX CTCSS or DCS mode is configured — covering cold boot, MULTI scrolling, F-LIST toggles, CAT updates, and TX-to-RX return without extra PLL/DDS traffic.",
    gesture: "Automatic in FM TSQL and DCS modes — no setup needed.",
    source: {
      type: "local",
      url: "./patches/ctcss-lpf-sync.patch.json",
      sha256: "76b9639c5ccf2177ffbfb83f2aa817e05953c420ba8bc0256eecdc8431b1d169",
    },
  },
  {
    id: "cat-queue-sync",
    bitIndex: 43,
    version: "0.1.0",
    addedDate: "2026-12-26",
    name: "CAT RX Queue Interrupt-Race Fix",
    shortName: "CAT RX Queue Sync",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cat-queue-sync/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 104 B cave · 0 B RAM/FRAM · 100% rollback-safe",
    summary: "Fixes MAIN 01-10's CAT RX dequeue interrupt race so back-to-back commands no longer collide and reply ?;?;.",
    stock: "When a computer sends back-to-back ;-terminated CAT commands, stock MAIN decrements the RX queue count before copying the 60-byte slot without masking SCI4 interrupts, letting an arriving command overwrite the slot mid-copy and trigger ?;?; desyncs.",
    solution: "Copies the queued command out of the ring buffer first while count >= 1, then briefly masks only SCI4 interrupts to advance head and decrement count atomically — leaving TPU timers, CW keying, PANEL, DSP, and upstream Panadapter hooks untouched.",
    gesture: "Automatic over USB CAT — no setup or new menu required.",
    source: {
      type: "local",
      url: "./patches/cat-queue-sync.patch.json",
      sha256: "11dbbe822bbe5e21a14976b57f994ac250b82788c986818f0382b5c94a7ba3fa",
    },
  },
  {
    id: "smart-cw-bkin",
    bitIndex: 44,
    aliases: ["cw-hang"],
    version: "0.2.0",
    addedDate: "2026-12-26",
    name: "Smart CW Break-In Delay",
    shortName: "Smart CW Break-In",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/smart-cw-bkin/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN · 3 B RAM · 0 B extra FRAM · Stock Menu 07-09 / CAT EX0709 · default AUTO 8d",
    summary: "Unifies 6 speed-tracking CW semi-break-in AUTO presets (4d–21d, default 8d) directly into stock Menu 07-09.",
    stock: "Stock Menu 07-09 CW BK-IN DELAY only offers fixed millisecond values (30–3000 ms), so switching between slow QRS and fast contest CW speeds means manually retuning 07-09 or living with relay chatter / sluggish turnaround.",
    solution: "Adds six dit-length AUTO presets (AUTO 4d, 7d, 8d default, 10d, 14d, 21d; clamped 120–1500 ms with live ms LCD display such as A8d 480ms at current WPM) ahead of stock 30msec–3000msec in Menu 07-09 (CAT EX07090004;–0021;). Applies to live electronic-keyer paddle episodes in simplex CW/CW-R with 07-12 PC KEYING OFF while preserving CAT SD compatibility, 07-13 QSK delay isolation, Operating Profiles persistence, and stock rollback safety.",
    gesture: "Active by default at AUTO 8d in Menu 07-09 CW BK-IN DELAY (CAT EX07090008;); scroll 07-09 for AUTO 4d–21d or fixed 30–3000 ms ([CLAR] resets to AUTO 8d).",
    source: {
      type: "local",
      url: "./patches/smart-cw-bkin.patch.json",
      sha256: "714b77d6eb40386f2ec5b38fd39fcef107d6c41f47f5fa3656a84cb38296b1d2",
    },
  },
  {
    id: "meter-avg",
    bitIndex: 45,
    version: "0.1.0",
    addedDate: "2026-12-26",
    name: "Rolling Average Meter (Ghost Meter)",
    shortName: "Rolling Average Meter",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/meter-avg/README.md`,
    boards: ["Main", "Panel"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional display enhancement (Menu 19-17 METER AVG, default OFF, MAIN + PANEL). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN + PANEL · 136 B RAM · 4 B FRAM · Menu 19-17 / CAT EX1917 · default OFF",
    summary: "Overlays a 1-second rolling average marker on S-meter and optional TX PO (Menu 19-17, default OFF).",
    stock: "The live S-meter and PO bar bounce rapidly with QSB, QRN, and SSB voice peaks, making it hard to judge average signal strength or speech power at a glance.",
    solution: "Averages live 10 ms meter updates across a 1-second window (with 100 ms post-reset settling and 150 ms stale clear) and draws a subtle 2-column marker (white notch inside the filled bar, faint tick outside) that automatically yields to stock peak-hold and resets on retune, mode/VFO/meter change, TX/RX transition, or popups. Choose OFF (default), RX, or RX+PO in Menu 19-17 METER AVG (CAT EX1917); mixed-flash safe.",
    gesture: "Set Menu 19-17 METER AVG to RX (EX19171;) or RX+PO (EX19172;) to show the 1-second average marker; [CLAR] resets to OFF.",
    source: {
      type: "local",
      url: "./patches/meter-avg.patch.json",
      sha256: "671740de37a2e8a81cb02f9742838fb91b6300a42e38401fa08236dc641a3c99",
    },
  },
  {
    id: "vfo-accel",
    bitIndex: 46,
    version: "0.1.0",
    addedDate: "2026-12-26",
    name: "Progressive Main VFO Dial Acceleration",
    shortName: "VFO Dial Acceleration",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/vfo-accel/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional tuning feel mod (Menu 19-15 VFO ACCEL, default OFF). Simulator tested only; curve thresholds await bench feel testing.",
    requires: [],
    conflicts: [],
    footprint: "MAIN · 24 B RAM · 4 B FRAM · Menu 19-15 / CAT EX1915 · default OFF",
    summary: "Speeds up fast main VFO spins (1×/2×/4×) in simplex SSB/CW RX; slow turns stay 1× (Menu 19-15, OFF).",
    stock: "The main VFO dial uses one fixed step size until you reach for [FAST] or switch to MULTI Quick Dial.",
    solution: "When Menu 19-15 VFO ACCEL (CAT EX1915) is ON, fast physical main-dial spins on the normal unlocked simplex plain-VFO RX screen in SSB or CW step at 2× or 4× (capped at +16 extra steps / 127 total), while slow turns, reversals, and pauses >= 80 ms drop immediately back to stock 1×. Leaves [FAST], split/TXW, lock, Clarifier, Memory/MT/HOME/QMB, Scope, Menu, AM/FM/DATA, CAT ED/EU, mic UP/DN, and TX untouched.",
    gesture: "Set Menu 19-15 VFO ACCEL to ON (CAT EX19151;) and spin the main VFO dial briskly to sweep faster or turn slowly for fine steps; [CLAR] resets to OFF.",
    source: {
      type: "local",
      url: "./patches/vfo-accel.patch.json",
      sha256: "bc039b388253c4d8a94aa857a096d056c28ca1607da746fb48f887c8053a707b",
    },
  },
  {
    id: "wspr-beacon",
    bitIndex: 47,
    version: "0.1.3",
    addedDate: "2026-12-31",
    name: "Standalone WSPR-2 Beacon & Band Hopper",
    shortName: "WSPR Beacon",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/wspr-beacon/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional RF-transmitting beacon (MAIN-only — works on every FT-891 hardware revision, 0 B DSP/PANEL). Simulator tested only; dummy-load + SDR bench check required before on-air use.",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN only (0 B DSP/PANEL) · Menus 19-20..19-26 · CAT BM/BMC/BMB/DT1 · 32 B FRAM",
    summary: "Standalone MAIN-only WSPR-2 beacon with 11-band hopping, on-radio setup, and optional pre-TX ATU tune.",
    stock: "Operating a WSPR beacon requires a computer or external controller plus audio/CAT cables and USB time sync.",
    solution: "Generates 4-FSK WSPR-2 directly on MAIN via the 28-bit AD9834 DDS2 and 1 ms TPU0 timing (0 B DSP/PANEL flash — safe on all DSP revisions). Sits on standard WSPR USB dial frequencies during RX wait so live signals stay audible, shifting internally to the RF carrier during TX and restoring your exact VFO/mode/BFO/Clarifier on exit. Includes guided front-panel Callsign/Grid/11-Band/UTC/[SET] editors, quiet-gap (:52–:58) FC-50 or inline ATU auto-tuning (Menu 19-26), sustained >= 3.0:1 SWR + TOT + ATAS guards, Menus 19-20..19-26, and CAT BM/BMC/BMB/DT1.",
    gesture: "Tap [F] → MODS → WSPR (or bind WSPR to a hotkey), complete first-time Callsign/Grid setup, tap [A] (:00) on an even UTC minute, optionally test [B] (TUN), and tap [C] (OFF) or any abort control to exit.",
    hardwareWarning: "Transmits automatic RF beacon cycles — simulator tested only. Complete dummy-load + SDR decode, power, and spectral verification before on-air use.",
    source: {
      type: "local",
      url: "./patches/wspr-beacon.patch.json",
      sha256: "d1441f6d870f46dc7c9ee5ca9f054be26d311e57bf31e30a24827d99756fbcaf",
    },
  },
  {
    id: "sotamat",
    bitIndex: 48,
    version: "0.1.3",
    addedDate: "2026-12-31",
    name: "Standalone SOTAmāt FT8 Self-Spotter",
    shortName: "SOTAmāt FT8 Spotter",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/sotamat/README.md`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional RF-transmitting self-spotter (MAIN-only — works on every FT-891 hardware revision, 0 B DSP/PANEL). Simulator tested only; dummy-load + SDR bench check required before on-air use.",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN only (0 B DSP/PANEL) · Menus 19-27..19-30 · CAT SF · 40 B FRAM",
    summary: "Standalone MAIN-only SOTAmāt FT8 self-spotter for off-grid SOTA/POTA — zero phone audio cables.",
    stock: "Off-grid SOTAmāt FT8 self-spotting requires coupling phone audio into the radio or carrying a separate digital interface.",
    solution: "Generates 8-FSK FT8 Free Text spots (STM/SM/S <CALL>/<1..4-char suffix>) directly on MAIN via the 28-bit AD9834 DDS2 and exact 160 ms TPU0 symbols (0 B DSP/PANEL flash — safe on all DSP revisions). Transmits 1–4 bursts on 15-second UTC slots across 80 m–6 m FT8 calling frequencies with optional FC-50 or inline ATU pre-spot tuning, sustained >= 3.0:1 SWR protection, guided Callsign/Suffix editors, 4 FRAM favorite suffixes, Menus 19-27..19-30, and CAT SF, then automatically restores your exact QSO frequency, mode, BFO, and Clarifier.",
    gesture: "From your QSO frequency, tap [F] → MODS → SMAT (or a bound SMAT hotkey), enter or pick your 4-character SOTAmāt code via [B] MSG / [A] FAV, and tap [A] (:15 / GO!) on a 15-second UTC boundary.",
    hardwareWarning: "Transmits automatic FT8 RF bursts — simulator tested only. Complete dummy-load + SDR (WSJT-X/jt9) decode and spectral verification before on-air use.",
    source: {
      type: "local",
      url: "./patches/sotamat.patch.json",
      sha256: "6017a58c994b1929418aaeac1c0a45c7ed1207a25b6046258886d73c42b7fc3e",
    },
  },
  {
    id: "spectral-dnr",
    bitIndex: 49,
    version: "1.0.0",
    dspDatOverhead: -824,
    addedDate: "2027-01-01",
    name: "Spectral Digital Noise Reduction / NR2 (DSP 02-05)",
    shortName: "Spectral DNR (DSP 02-05)",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/spectral-dnr/README.md`,
    boards: ["Main", "DSP"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (DSP 02-05 / CS4270 only — never flash on factory V02-06/V02-08 radios).",
    requires: [],
    conflicts: [],
    footprint: "MAIN 01-10 + DSP 02-05 only · Menu 19-16 DNR TYPE / CAT EX1916 · stacks with all 5 other DSP mods",
    summary: "Cleaner, natural-sounding SSB noise reduction without the watery warbling of stock DNR (DSP 02-05 only).",
    stock: "At medium and high levels on noisy HF SSB bands, stock FT-891 DNR adds a watery, metallic \"underwater\" warble to voices.",
    solution: "Replaces stock DNR in USB and LSB with smooth, natural-sounding spectral noise reduction controlled by your normal DNR 1–15 knob (with lower DSP CPU load than stock DNR). Use Menu 19-16 DNR TYPE (or CAT EX1916) to switch live between SPECTRAL (default) and YAESU stock DNR while listening — no reflashing needed. Turning DNR OFF or operating CW, AM, FM, RTTY, or DATA stays 100% stock, and it stacks alongside all five other DSP 02-05 mods.",
    gesture: "Verify Menu 18-02 shows 02-05 first. Use DNR 1–15 in USB/LSB as usual; toggle Menu 19-16 DNR TYPE between SPECTRAL and YAESU live while listening.",
    hardwareWarning: "DSP 02-05 (CS4270 codec) hardware only — incompatible with late-production V02-06 and rev-5 V02-08 radios (downgrading DSP locks the radio). Verify Menu 18-02 shows 02-05 before flashing.",
    source: {
      type: "local",
      url: "./patches/spectral-dnr.patch.json",
      sha256: "a5a27686b07552e152aefc5857a62187e1d2aeb683b2b7c79d6ef3cb60ac0bec",
    },
  },
  {
    id: "rx-eq",
    bitIndex: 50,
    version: "0.1.0",
    dspDatOverhead: -1040,
    addedDate: "2027-01-02",
    name: "RX Parametric Equalizer (3-Band, DSP 02-05)",
    shortName: "RX Parametric EQ (DSP 02-05)",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/rx-eq/README.md`,
    boards: ["Main", "DSP"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional (DSP 02-05 / CS4270 only — never flash on factory V02-06/V02-08 radios).",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN 01-10 + DSP 02-05 only (0 B PANEL) · Menu 19-31 RX EQ + MODS → EQ · stacks with all 5 other DSP mods",
    summary: "Native 3-band receive parametric EQ across all 10 RX modes via Menu 19-31 and MODS → EQ (DSP 02-05 only).",
    stock: "The FT-891 includes a 3-band parametric equalizer for transmit audio (Menu 15-xx) but offers no parametric receive equalizer for shaping speaker or headphone audio.",
    solution: "Adds a clean-room 3-band receive parametric equalizer in DSP 02-05 covering all 10 RX modes (USB, LSB, CW-U/L, RTTY-U/L, DATA-U/L, AM, FM; defaults to OFF for bit-exact stock audio; TX audio untouched). Includes built-in VOICE, CW, and DX presets plus two FRAM-saved user curves (USR1, USR2) edited live on a 4-row sub-screen inside Menu 19-31 RX EQ (CAT EX1931), plus a fast [F] → MODS → EQ preset picker bindable to A/B/C, F+A/B/C, or F+MULTI. Requires zero PANEL changes, keeps normal long-press [BAND]/MODE (Band Key Mode), and stacks simultaneously with Band Scope (scope), Spectral DNR, CESSB, DSP Idle, and USB DVS under the 128 KiB DSP budget.",
    gesture: "Verify Menu 18-02 shows 02-05 first. Use [F] → MODS → EQ (or a bound EQ shortcut) to switch presets, or push MULTI on Menu 19-31 RX EQ to edit USR1/USR2 bands live ([CLAR] resets a band to 0 dB, [F] saves).",
    hardwareWarning: "DSP 02-05 (CS4270 codec) hardware only — incompatible with late-production V02-06 and rev-5 V02-08 radios (downgrading DSP locks the radio). Verify Menu 18-02 shows 02-05 before flashing. Simulator tested only — physical radio bench verification pending.",
    source: {
      type: "local",
      url: "./patches/rx-eq.patch.json",
      sha256: "4204b75d436e8455781069fb0c74d5e9d1aac604cddbb008ec7b9af42a22fb2d",
    },
  },
  {
    id: "fm-smeter",
    bitIndex: 51,
    version: "0.1.0",
    addedDate: "2027-01-02",
    name: "FM DSP S-Meter Path",
    shortName: "FM DSP S-Meter",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/fm-smeter/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional MAIN-only metering fix (Menu 19-32 FM SMETER, default STOCK). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN only (0 B PANEL/DSP) · 4 B RAM · 2 B FRAM · Menu 19-32 / CAT EX1932 · default STOCK",
    summary: "Opt-in DSP S-meter path for FM and FM-N LCD readings so LCD matches CAT SM0; and SSB calibration.",
    stock: "On FM and FM-N, the front-panel LCD S-meter reads analog AN2 through the coarse 3-point 07-01..07-03 curve while CAT SM0; / RM1; and SSB use the 11-point 05-01..05-11 DSP calibration curve.",
    solution: "Adds opt-in Menu 19-32 FM SMETER (CAT EX1932, default STOCK). Choosing DSP routes FM and FM-N LCD S-meter readings through the stock 11-point DSP S-meter path so the front-panel bar agrees with CAT SM0; / RM1; and SSB, feeding stock Menu 02-05 peak hold, S-Meter Hold, and Rolling Average Meter automatically. Bypasses cleanly in STOCK and Service Alignment Mode with zero PANEL/DSP changes and zero squelch, scan, or TX side effects.",
    gesture: "Set Menu 19-32 FM SMETER to DSP (CAT EX19321;) for calibrated DSP FM S-meter readings; press [CLAR] + MULTI (or EX19320;) to return to STOCK.",
    source: {
      type: "local",
      url: "./patches/fm-smeter.patch.json",
      sha256: "f721c754789050913d51af95877e68bb72611d99247dc367f958b1ddd3f05d64",
    },
  },
  {
    id: "cw-wpm-badge",
    bitIndex: 52,
    version: "0.1.0",
    addedDate: "2027-01-02",
    name: "Live CW Keyer Speed (WPM) Badge",
    shortName: "CW WPM Badge",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/cw-wpm-badge/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional MAIN-only CW display badge (Menu 19-33 CW WPM BADGE, default ON). Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN only (0 B PANEL/DSP) · 4 B RAM · 2 B FRAM · Menu 19-33 / CAT EX1933 · default ON",
    summary: "Shows live CW keyer speed (WPM / 4–60) on the operating screen in CW and CW-R modes.",
    stock: "Checking your active CW keyer speed requires opening F-LIST (WPM) or polling CAT KS;.",
    solution: "Displays a crisp two-row plain non-inverted WPM / 4..60 badge in the right side-badge column whenever the radio is in CW or CW-R mode (hidden on SSB, AM, FM, RTTY, and DATA). Updates immediately on F-LIST WPM / MULTI turns and CAT KS; commands, stacks cleanly via Badge Bus with Voltmeter, NAR, FST, SWR Hold, S-Meter Hold, and P1/P2, and can be toggled in Menu 19-33 CW WPM BADGE (CAT EX1933, default ON).",
    gesture: "Operate in CW or CW-R to see live WPM / 4..60 in the right badge column; toggle Menu 19-33 CW WPM BADGE (CAT EX1933) ON or OFF.",
    source: {
      type: "local",
      url: "./patches/cw-wpm-badge.patch.json",
      sha256: "c2a318fa991f71d4a735f39c92e07f1306c0d345fdd5cdf48f3919b826a80ce8",
    },
  },
].map((mod) => ({ ...mod, ...patchEvidence(mod.id, mod.version) })));

export const PATCH_BY_ID = Object.freeze(
  Object.fromEntries(PATCH_CATALOG.map((p) => [p.id, p]))
);

// Decode old recipes and identify their affected boards without making these mods selectable.
export const RETIRED_BUILD_MODS = Object.freeze([
  Object.freeze({
    id: "ifshift_preserve",
    bitIndex: 5,
    addedDate: "2026-11-27",
    shortName: "IF-SHIFT Preserve (retired)",
    boards: Object.freeze(["Main"]),
    patchRequires: Object.freeze([]),
    replacedBy: "band-filters",
    retirementReason: "Select Per-Band Filters explicitly if you want per-band and per-VFO filter and DSP memory.",
  }),
  Object.freeze({
    id: "swr-plot",
    bitIndex: 17,
    addedDate: "2026-12-15",
    shortName: "Manual SWR Plot (retired)",
    boards: Object.freeze(["Main", "Panel"]),
    // Last bundled swr-plot.patch.json, before removal in e389e9ec.
    patchRequires: Object.freeze(["key-bus", "function-pages", "lifecycle-bus", "scratch-bus", "swr-meter", "swr-replay"]),
  }),
]);

// Resolve old names only at input and comparison boundaries. Patch loading,
// dependencies and distribution recipes always use their exact IDs.
const MOD_ALIASES = new Map(PATCH_CATALOG.flatMap(mod =>
  (mod.aliases ?? []).map(alias => [alias, mod.id])
));

export function canonicalModId(id) {
  return MOD_ALIASES.get(id) ?? id;
}

export function retiredBuildMods(ids) {
  const selected = new Set(ids);
  return RETIRED_BUILD_MODS.filter(mod => selected.has(mod.id));
}

export function retiredSelectionMessage(retired) {
  const names = retired.map(mod => mod.shortName).join(", ");
  const reasons = retired.map(mod => mod.retirementReason).filter(Boolean);
  return [`No longer available: ${names}.`, ...reasons].join(" ");
}

// Discovery is narrower than identity: codes, old links and receipts always
// resolve against the full catalog, including every original bit and pin.
export function isDiscoverable(mod) {
  return Boolean(mod) && mod.supersededBy === undefined;
}

for (const mod of PATCH_CATALOG) {
  if (isDiscoverable(mod)) continue;
  const target = PATCH_BY_ID[mod.supersededBy];
  if (typeof mod.supersededBy !== "string" || !Object.hasOwn(PATCH_BY_ID, mod.supersededBy) || !isDiscoverable(target) ||
      !mod.supersessionReason?.trim()) {
    throw new Error(`Invalid supersession for ${mod.id}`);
  }
}

for (const mod of RETIRED_BUILD_MODS) {
  if (mod.replacedBy === undefined) continue;
  const target = PATCH_BY_ID[mod.replacedBy];
  if (typeof mod.replacedBy !== "string" || !Object.hasOwn(PATCH_BY_ID, mod.replacedBy) || !isDiscoverable(target) ||
      !mod.retirementReason?.trim()) {
    throw new Error(`Invalid retirement replacement for ${mod.id}`);
  }
}

export function catalogChoices(selectedIds = new Set()) {
  return PATCH_CATALOG.filter(mod => isDiscoverable(mod) || selectedIds.has(mod.id));
}

// A code or manifest describes an exact set, not a sequence of user toggles.
// Don't let a transfer silently pick a winner between conflicting bits.
export function selectionConflict(ids) {
  const selected = new Set(ids);
  for (const mod of PATCH_CATALOG) {
    if (!selected.has(mod.id)) continue;
    const other = mod.conflicts.find(id => selected.has(id));
    if (other) return `${mod.shortName} conflicts with ${PATCH_BY_ID[other].shortName}.`;
  }
  return "";
}

export function visibleConflicts(mod, selectedIds) {
  return mod.conflicts.filter(id => isDiscoverable(PATCH_BY_ID[id]) || selectedIds.has(id));
}

const STOCK_DSP_0205_SECTIONS = Object.freeze([
  [0x11802000, 0x11802200],
  [0x11802200, 0x11817400],
  [0x1181d090, 0x1181eb58],
  [0x1181eb60, 0x1181ebe4],
  [0x1181ebe4, 0x1181ec44],
  [0x11817400, 0x1181aa0c],
  [0x1181aa10, 0x1181d090],
  [0x11833448, 0x11834d24],
]);

function parseTrimAddress(raw) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string") {
    const t = raw.trim();
    const n = /^0x[0-9a-fA-F]+$/.test(t) ? Number.parseInt(t.slice(2), 16) : /^\d+$/.test(t) ? Number.parseInt(t, 10) : NaN;
    if (Number.isSafeInteger(n) && n >= 0) return n;
  }
  return null;
}

function estimateDspTrimSavings(trims) {
  if (!Array.isArray(trims) || trims.length === 0) return 0;
  const parsed = [];
  for (const row of trims) {
    if (!row || typeof row !== "object") continue;
    const addr = parseTrimAddress(row.address);
    const size = row.size;
    if (addr === null || !Number.isInteger(size) || size <= 0 || (addr & 3) !== 0 || (size & 3) !== 0) {
      continue;
    }
    parsed.push({ start: addr, end: addr + size, size });
  }
  if (parsed.length === 0) return 0;
  let saved = 0;
  const bySec = new Map();
  for (const t of parsed) {
    const secIdx = STOCK_DSP_0205_SECTIONS.findIndex(([lo, hi]) => lo <= t.start && t.end <= hi);
    if (secIdx < 0) {
      // Unknown/synthetic stock layout: conservative lower bound (interior split adds 8 B header).
      saved += Math.max(0, t.size - 8);
      continue;
    }
    if (!bySec.has(secIdx)) bySec.set(secIdx, []);
    bySec.get(secIdx).push(t);
  }
  for (const [secIdx, spans] of bySec.entries()) {
    const [secLo, secHi] = STOCK_DSP_0205_SECTIONS[secIdx];
    spans.sort((a, b) => a.start - b.start);
    let remainingPieces = 0;
    let cursor = secLo;
    let trimmedBytes = 0;
    for (const s of spans) {
      if (s.start > cursor) remainingPieces += 1;
      trimmedBytes += s.size;
      cursor = s.end;
    }
    if (cursor < secHi) remainingPieces += 1;
    // Original section had 1 header (8 B); remainingPieces headers cost remainingPieces * 8 B.
    saved += trimmedBytes + (1 - remainingPieces) * 8;
  }
  return saved;
}

/**
 * Compute exact `.dat` boot-table byte overhead (or net negative savings when
 * `trim_sections` reclaims more than `sections` adds) for a parsed `.patch.json`
 * targeting DSP, matching `patcher.js` (`serializeDspBootTable`) and `891flash`
 * (`composeDSP` / `serializeDSP`). Returns `null` if the patch does not target DSP.
 */
export function dspPatchDatOverhead(doc) {
  if (!doc || typeof doc !== "object" || !doc.targets || typeof doc.targets !== "object") {
    return null;
  }
  const entry = Object.entries(doc.targets).find(([key]) => key.toLowerCase() === "dsp");
  if (!entry) return null;
  const target = entry[1];
  if (!target || typeof target !== "object") return 0;
  const fmt = target.format ?? "dat";
  if (fmt === "dat-l2") {
    let overhead = 0;
    for (const sec of Array.isArray(target.sections) ? target.sections : []) {
      if (!sec || typeof sec !== "object" || typeof sec.hex !== "string") continue;
      const clean = sec.hex.replace(/[\s_]+/g, "");
      if (!clean.length || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) continue;
      overhead += 8 + clean.length / 2;
    }
    overhead -= estimateDspTrimSavings(target.trim_sections);
    return overhead;
  }
  if (fmt === "dat") {
    if (Number.isInteger(target.result_size) && target.result_size > 0) {
      const baseSize = Number.isInteger(target.base_size) && target.base_size > 0
        ? target.base_size
        : STOCK_DSP_DAT_SIZE;
      return Math.max(0, target.result_size - baseSize);
    }
    return 0;
  }
  return 0;
}

/**
 * Compute the deterministic composed DSP `.dat` image size budget for a
 * selection of catalog mod IDs and optional uploaded custom `.patch.json` files
 * against the 196,608 B (192 KiB, 3-sector NOR) ceiling.
 */
export function computeDspDatBudget(selectedIds = [], customPatches = [], catalog = PATCH_CATALOG) {
  const selectedSet = new Set(selectedIds || []);
  const contributors = [];
  let hasScope = false;

  for (const mod of catalog || []) {
    if (!mod || !selectedSet.has(mod.id)) continue;
    const boards = Array.isArray(mod.boards) ? mod.boards.map((b) => String(b).toLowerCase()) : [];
    if (!boards.includes("dsp")) continue;
    if (mod.id === "scope") hasScope = true;
    const format = mod.dspDatFormat || (mod.id === "scope" ? "dat" : "dat-l2");
    const overheadBytes = Number.isInteger(mod.dspDatOverhead)
      ? mod.dspDatOverhead
      : mod.id === "scope"
        ? FT891_SCOPE_DAT_SIZE - STOCK_DSP_DAT_SIZE
        : 0;
    contributors.push({
      kind: "catalog",
      id: mod.id,
      name: mod.shortName || mod.name || mod.id,
      format,
      overheadBytes,
      boards,
    });
  }

  for (const entry of customPatches || []) {
    const doc = entry?.doc ?? entry;
    const overheadBytes = dspPatchDatOverhead(doc);
    if (overheadBytes === null) continue;
    const dspTarget = Object.entries(doc?.targets ?? {}).find(([key]) => key.toLowerCase() === "dsp")?.[1];
    const format = dspTarget?.format === "dat-l2" ? "dat-l2" : "dat";
    const boards = Object.entries(doc?.targets ?? {})
      .filter(([key, target]) => {
        const b = key.toLowerCase();
        return (b === "main" && target?.regions?.length !== 0) || b === "panel" || b === "dsp";
      })
      .map(([key]) => key.toLowerCase());
    contributors.push({
      kind: "custom",
      id: typeof doc?.id === "string" ? doc.id : "",
      name: entry?.name || doc?.name || doc?.id || "custom patch",
      format,
      overheadBytes,
      boards,
    });
  }

  const hasDspMods = contributors.length > 0;
  const hasDatL2 = contributors.some((item) => item.format === "dat-l2");
  // Match applyDspPatchStack() / applyLegacyRawDspPatchStack():
  // - Legacy format:"dat"-only stacks resize the shared raw buffer once to the declared result_size.
  // - Stacks containing any format:"dat-l2" patch lift each patch into L2 space and append sections additively.
  const overheadBytes = hasDatL2
    ? contributors.reduce((sum, item) => sum + item.overheadBytes, 0)
    : contributors.reduce((max, item) => Math.max(max, item.overheadBytes), 0);
  const baseBytes = hasScope ? FT891_SCOPE_DAT_SIZE : STOCK_DSP_DAT_SIZE;
  const usedBytes = STOCK_DSP_DAT_SIZE + overheadBytes;
  const maxBytes = DSP_DAT_MAX_SIZE;
  const remainingBytes = Math.max(0, maxBytes - usedBytes);
  const overflowBytes = Math.max(0, usedBytes - maxBytes);
  const exceeded = hasDspMods && usedBytes > maxBytes;

  return {
    hasDspMods,
    hasScope,
    stockBytes: STOCK_DSP_DAT_SIZE,
    baseBytes,
    overheadBytes,
    usedBytes,
    maxBytes,
    remainingBytes,
    overflowBytes,
    exceeded,
    contributors,
  };
}

// Keep DSP patches out of Recommended presets for now: late-production FT-891
// units ship with newer factory DSP firmware (e.g. V02-08 vs. Dec 2022 V02-05),
// so Recommended must stay MAIN + PANEL only (DSP mods remain opt-in).
export const RECOMMENDED_PATCH_IDS = Object.freeze([...expandInternalDependencies([
  "voltmeter",
  "waitdefer",
  "menu-favorites",
  "shift-multi",
  "dual-tx-meter",
  "band-filters",
  "softkey-pages",
  "profiles",
  "data-wide-default",
  "quick-tune",
  "cat-atas-tune",
  "mode-select",
  "swr-hold",
  "s-meter-hold",
  "swr-sweep",
  "voice-memory-repeat",
  "dynamic-power",
  "smart-quick-dial",
  "vfo-dial-steps",
  "clar-xit",
  "scope-auto-level",
  "swr-tone",
  "band-badge",
  "eco-dim",
  "band-key",
  "true-ipo",
  "scope-band-switch",
  "ctcss-lpf-sync",
  "cat-queue-sync",
  "smart-cw-bkin",
])]);

// Internal shared plumbing patches (like key-bus) keep their build-code bitIndex
// and automatic dependency resolution, but stay out of operator feature lists.
export function isPlumbingPatch(mod) {
  return Boolean(mod?.internal);
}

export function isRecommendedSelection(ids) {
  const ordered = canonicalOrderPatchIds(ids, { includeNonSimulatable: true });
  return ordered.length === RECOMMENDED_PATCH_IDS.length &&
    ordered.every((id, i) => id === RECOMMENDED_PATCH_IDS[i]);
}

export const DISTRIBUTION_PRESETS = Object.freeze([
  {
    id: "recommended",
    name: "FT-891 Open Firmware (Recommended)",
    shortLabel: "Recommended",
    badge: "Recommended",
    description: "The complete everyday upgrade: Menu Group 19 (MODS) settings, Eco Backlight Dimming, True IPO, Smart CW Break-In Delay (Menu 07-09), live voltage, momentary band badge, SWR & S-Meter Hold, dual TX meters, auto-level LCD band scope, opt-in SWR audio tone, automatic SWR Sweep (bench/dummy-load tool), runtime Band Key mode, per-band USB/LSB, dynamic TX power, per-mode + Page 2 soft keys, Smart Quick Dial, extended VFO dial steps, long-press XIT toggle, voice CQ repeat, per-band filters, profiles, configurable DATA width, adjustable Quick Tune, CAT ATAS-120A control, FC-50 WAIT Defer, and stock Scope/CTCSS/CAT reliability fixes.",
    patchIds: [...RECOMMENDED_PATCH_IDS],
    settingsProfile: RECOMMENDED_SETTINGS_PROFILE,
  },
  {
    id: "rwjblue-suite",
    name: "Bundled simulator mods",
    shortLabel: "Bundled mods",
    badge: "Bundled patches",
    description: "These patch files come bundled with the site.",
    patchIds: [...expandInternalDependencies([
      "menu-favorites",
      "softkey-pages",
      "shift-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ])],
  },
]);

// Historical presets retain their original membership for retirement errors
// without remaining rebuildable in the current distribution.
export const HISTORICAL_PRESETS = Object.freeze([
  Object.freeze({
    id: "franco-proven",
    name: "Individually radio-tested mods",
    shortLabel: "Radio-tested mods",
    badge: "Tested individually",
    description: "Upstream tested these files individually. That does not verify the combination.",
    patchIds: Object.freeze([
      "voltmeter",
      "modekeys",
      "ifshift_preserve",
    ]),
  }),
]);

// Hide a historical pack as a unit. Never change its recipe to make it current.
export const ACTIVE_PRESETS = Object.freeze(DISTRIBUTION_PRESETS.filter(preset =>
  preset.patchIds.every(id => isDiscoverable(PATCH_BY_ID[id]))
));

export const FEATURE_TASK_ORDER = Object.freeze([
  "Shortcuts & Profiles",
  "Display & Metering",
  "Tuning, Filters & Digital",
]);

/**
 * Operator-facing capabilities modeled around everyday tasks rather than
 * underlying patch names.
 */
export const FEATURE_CATALOG = Object.freeze([
  // ── Recommended firmware capabilities ─────────────────────────────────────
  {
    id: "mode-select",
    title: "Switch USB/LSB & Faster BAND/MODE Select",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "mode-select",
    gesture: "Tap [BAND] (BAND SELECT) · Hold [BAND] or MODS → MODE → SSB → LSB / AUTO / USB",
    summary: "Pick LSB or USB on VFO, QMB, Memory, and PMS without assigning a favorite (or bind MODS → MODE to any hotkey). Also changes both BAND SELECT and MODE SELECT so the VFO dial scrolls 4× faster (16 counts/cell vs. stock 64) and stops auto-selecting after 0.5 s — click MULTI or press BAND to confirm (F or PTT cancels).",
    howTo: "BAND SELECT (tap BAND) and MODE SELECT (hold BAND or MODS → MODE) no longer auto-select after 0.5 s and scroll 4× faster on the VFO dial (16 vs. stock 64 counts/cell) or MULTI: click MULTI or press BAND to confirm, or press F or PTT to cancel. In MODE SELECT, choose SSB for LSB / AUTO / USB — saves per band and VFO (with Menu 11-07 on AUTO) and also switches sideband live on QMB, Memory (001–099), Memory Tune (MT), and PMS without modifying stored channel slots. Already in SSB? Hold BAND, release and click MULTI twice for AUTO.",
    keywords: ["ssb", "usb", "lsb", "usb/lsb", "sideband", "switch", "bfo", "11-07", "mode", "dial", "band select", "multi", "auto", "timeout", "auto-select", "faster", "confirm", "16 counts"],
  },
  {
    id: "programmable-shortcuts",
    title: "Programmable Quick Shortcuts ([F] + [A/B/C])",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "menu-favorites",
    extraModIds: ["shift-multi"],
    gesture: "Hold [F] + [A]/[B]/[C] · defaults: DNR, IPO, WDH",
    summary: "Assign any Menu item (including 19-xx MODS), MODS page/tool (MODS, QTUNE, SWEEP, PROFL, PWR, CWDEC, MODE), or non-momentary F-LIST action. Fresh stock defaults are [F]+[A] DNR, [F]+[B] IPO, and [F]+[C] WDH (filter width); Menu 04-01, 11-07, 16-01–16-06, editable 19-xx MODS, and PWR edit live with MULTI when bound.",
    howTo: "Hold [F] + tap [A], [B], or [C] to trigger your shared shortcuts. Rebind by holding [A]/[B]/[C] in Menu browse (including 19-xx MODS), pressing [F]+[A/B/C] in F-LIST or MODS (tap [CLAR] first for PAGE:MODS), or connecting over USB in the browser Presets editor (presets.html; bind 19-xx shortcuts on the front panel or via CAT FK v1).",
    keywords: [
      "usb", "lsb", "sideband", "bfo", "11-07", "ssb", "voice", "flip", "toggle", "phone", "jacco",
      "power", "watts", "qrp", "tx power", "16-01", "16-03", "rf power", "pota",
      "cw", "keyer", "straight key", "iambic", "paddle", "bug", "04-01", "morse",
      "dnr", "ipo", "wdh", "width", "19-xx", "19-13", "19-05", "menu bus", "mods menu",
      "favorites", "rebind", "shortcuts", "f-shift", "menu", "customize", "key bindings", "f-list", "CAT", "FK", "presets",
    ],
  },
  {
    id: "two-page-softkeys",
    title: "Per-Mode + Page 2 Soft Keys (15 Slots)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "softkey-pages",
    gesture: "Per-mode [A]/[B]/[C] on P1 · universal P2 via [F]+[CLAR]",
    summary: "Keep 15 plain soft-key shortcuts: separate SSB, CW, DATA, and FM/AM sets on Page 1 plus a shared Page 2. Bind F-LIST functions, numbered Menu items (including 19-xx MODS), the MODS grid, or eligible tools. A tool key can transmit.",
    howTo: "Change modes to switch Page 1 automatically, or flip to Page 2 with [F]+[CLAR]. Hold a letter on any F-LIST function or MODS tool (PWR, QTUNE, SWEEP, PROFL, CWDEC, MODE). Tap CLAR first on MODS to assign the grid instead. In Menu browse (including 19-xx MODS), tap a letter, wait at least 0.25 s for the prompt, then tap it again.",
    keywords: ["soft keys", "softkeys", "a b c", "pages", "p1", "p2", "clar", "per-mode", "hybrid", "ssb", "cw", "data", "fm", "shortcuts", "buttons", "programmable", "menu", "19-xx", "f-list"],
  },
  {
    id: "idle-multi-knob",
    title: "Shift MULTI Knob ([F] + turn MULTI)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "shift-multi",
    gesture: "Hold [F] + turn MULTI on RX",
    summary: "Turn MULTI while holding [F] for rotary settings (TX power, CW speed, WIDTH, editable Menu 01-01..16-23 or 19-xx) or press [F] + push MULTI for non-rotary MODS tools, F-LIST toggles, or browse-only menus while leaving plain MULTI stock.",
    howTo: "Hold [F] and turn MULTI on RX (defaults to Dynamic TX Power across 16-01–16-06), or press [F] + push MULTI for non-rotary bindings. To rebind, press [F] + push MULTI on any Menu row (01-01..18-03 or 19-xx), non-momentary F-LIST function, or MODS item (tap [CLAR] first for PAGE:MODS).",
    keywords: ["multi", "knob", "shift multi", "width", "wdh", "cw speed", "wpm", "rf gain", "dnr", "dial", "idle", "power", "watts", "19-xx", "menu bus"],
  },
  {
    id: "dynamic-power",
    title: "Dynamic TX Power (Active TX Band & Mode)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "dynamic-power",
    gesture: "Tap [F] → MODS → PWR (or bind to any shortcut)",
    summary: "Adjust the active transmit VFO’s power register (16-01 through 16-06) automatically across HF/50 MHz and SSB/AM/CW/DATA/FM — including cross-band or cross-mode Split.",
    howTo: "Tap [F] to MODS and choose PWR to open live RX MULTI editing for the current TX band/mode (or hold [A]/[B]/[C] for P1/P2, [F]+[A/B/C] for Favorites, or [F]+push MULTI for Shift MULTI).",
    keywords: ["power", "tx power", "dynamic power", "watts", "pwr", "16-01", "16-03", "16-06", "hf", "6m", "50 mhz", "split", "qrp", "pota"],
  },
  {
    id: "clar-xit",
    title: "One-Button XIT Toggle (Hold [CLAR])",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "clar-xit",
    gesture: "Hold [CLAR] (~1 s) on RX",
    summary: "Jump straight into temporary TX Clarifier (XIT) from OFF or flip RX ↔ TX while ON without overwriting Menu 05-18 CLAR SELECT.",
    howTo: "Short-press [CLAR] to toggle Clarifier in your saved Menu 05-18 mode; hold [CLAR] (~1 s) from OFF for temporary XIT or while ON to toggle RX ↔ TX keeping the offset intact.",
    keywords: ["clar", "clarifier", "xit", "rit", "tx clarifier", "split", "05-18", "offset", "long press", "toggle"],
  },
  {
    id: "voice-memory-repeat",
    title: "SSB Voice-Memory CQ Repeat",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "voice-memory-repeat",
    gesture: "Long-hold CH1–CH5 on [A]/[B]/[C] or FH-2 1–5 (~1 s) · Menu 19-18 / 19-19",
    summary: "Repeat a recorded SSB voice CQ from front-panel [A]/[B]/[C] or FH-2 keypad buttons 1–5 using F-LIST PB, Menu 19-18 VMR DELAY (1s–10s in 1 s steps plus 15s–5m, default 5s), and Menu 19-19 VMR REPEATS (INF default or 1–10), with a live top-right PLAY banner countdown (and PB OFF reminder while held if PB is off) and clean cross-surface cancel on any control. 1.0.0 radio tested; 1.5.0 simulator tested; transmits.",
    howTo: "Turn F-LIST PB on, optionally adjust Menu 19-18 VMR DELAY (EX1918) and Menu 19-19 VMR REPEATS (EX1919), then long-hold (~1 s) FH-2 buttons 1–5 directly or CH1–CH5 assigned to [A]/[B]/[C] on USB/LSB simplex. Short press, F-LIST, FH-2 MEM recording, direct frequency entry, and stock CW Menu 04-04 stay stock.",
    keywords: ["voice", "cq", "repeat", "dvs", "ch1", "ch2", "ch3", "ch4", "ch5", "fh-2", "fh2", "keypad", "remote", "vmr", "19-18", "19-19", "ex1918", "ex1919", "inf", "delay", "play", "ssb", "parrot", "keyer"],
  },
  {
    id: "operating-profiles",
    title: "One-Stop Operating Profiles (SSB / CW / FT8 / POTA)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "profiles",
    gesture: "Tap [F] → MODS → PROFL (or bind PROFL to any hotkey)",
    summary: "Save up to four complete radio setups (mode, power, audio routing, PTT, EQ, and display dimmers 02-02..02-04) and recall an entire operating style in seconds.",
    howTo: "Tap [F] to the MODS page and choose PROFL (or press a bound PROFL shortcut), turn MULTI to a slot, and tap MULTI to load or hold ~1 s to save your current radio setup.",
    keywords: ["profiles", "presets", "ft8", "pota", "ssb", "cw", "switch", "save", "recall", "setup", "audio", "eq"],
  },
  {
    id: "dual-tx-meters",
    title: "Watch Power & SWR Together on TX",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "dual-tx-meter",
    gesture: "Always on during TX · Menu 19-14 DUAL TX MTR (CAT EX1914)",
    summary: "See both output power and SWR (or any fixed PO/ALC/SWR/COMP/ID secondary meter via Menu 19-14) simultaneously while transmitting — automatically splits Page 4 horizontally with CW Send Decoder during CW TX, and restores VFO-B on receive.",
    howTo: "Always active on TX. Pick your primary meter via F-LIST → MTR, and leave Menu 19-14 DUAL TX MTR on AUTO (smart pairing) or lock the second bar to PO, ALC, SWR, COMP, or ID (CAT EX1914).",
    keywords: ["meter", "swr", "po", "power", "alc", "comp", "tx", "transmit", "dual", "bars", "19-14", "ex1914"],
  },
  {
    id: "live-voltage",
    title: "Live DC Supply Voltage",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "voltmeter",
    gesture: "Always on · RX & TX",
    summary: "Monitor battery voltage right in the top-right corner during receive and transmit so you spot LiFePO4 sag immediately.",
    howTo: "Always visible on screen (e.g. 13.4 V) with no setup required; automatically hides while DVS PLAY/REC, TOT, or APO status boxes are active. Also adds the RM8; CAT voltage query.",
    keywords: ["voltage", "voltmeter", "battery", "lifepo4", "sag", "dc", "supply", "pota", "portable", "rm8"],
  },
  {
    id: "scope-auto-level",
    title: "Band Scope Auto Level (AUT)",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "scope-auto-level",
    gesture: "Band Scope → tap [C] or Menu 19-03 (CAT EX1903)",
    summary: "Automatically tracks each band scope sweep’s noise floor and stretches real signals across the full 25-pixel LCD bar height while clamping quiet bands.",
    howTo: "Defaults ON (inverted AUT on [C]) on a fresh flash. Open the built-in Band Scope and tap [C] to compare AUT against stock LV1, LV2, and LV3 instantly on a frozen trace, or toggle ON/OFF in Menu 19-03 SCOPE AUTO LVL (CAT EX1903).",
    keywords: ["scope", "band scope", "spectrum", "auto level", "aut", "noise floor", "contrast", "lv1", "lv2", "lv3", "bars", "lcd", "19-03", "ex1903"],
  },
  {
    id: "swr-tone",
    title: "SWR Audio Tone for Hands-Free Tuning",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "swr-tone",
    gesture: "Menu 19-02 SWR TONE / CAT EX1902 (default OFF)",
    summary: "Opt-in falling-pitch local audio cue (480 Hz at 1.0:1 up to 1040 Hz at 4.0:1+) during Quick Tune and SWR Sweep so you can tune by ear. Simulator tested only — dummy-load RF check required before on-air use.",
    howTo: "Enable or disable in Menu 19-02 SWR TONE (CAT EX1902; persists across power cycles; volume follows Menu 05-04 GENERAL BEEP LEVEL even with MONI OFF). Verify zero TX modulation leakage on a dummy load before on-air use.",
    keywords: ["swr", "tone", "audio", "pitch", "beep", "tune", "quick tune", "sweep", "hands-free", "blind", "tuner", "05-04", "19-02", "ex1902"],
  },
  {
    id: "band-badge",
    title: "Momentary Band Badge on Band Changes",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "band-badge",
    gesture: "Automatic ~2 s top-center toast on all RX band changes",
    summary: "Briefly shows the active meter band (160M, 80M–10M, 6M, MW, GEN) in a centered top-center toast for ~2 seconds after every band change on receive without using side-badge slots.",
    howTo: "Change bands via stock BAND SELECT (PICKER), [BAND] / [FAST]+[BAND], VFO boundary tuning, or CAT to see the meter band briefly in a centered top-center toast. Clears immediately on TX or Menu.",
    keywords: ["band", "badge", "toast", "meter band", "160m", "80m", "60m", "40m", "30m", "20m", "17m", "15m", "12m", "10m", "6m", "mw", "gen", "band-key", "bandupdown"],
  },
  {
    id: "swr-sweep",
    title: "Automatic SWR Sweep",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "swr-sweep",
    gesture: "Tap [F] → MODS → SWEEP",
    summary: "Experimental bench tool: automatically transmits on 41 frequencies across 40–200 kHz with 1 relay cycle per pass (RF-gate-blanked step sweep). Simulator tested only — use a rated shielded dummy load, never on air.",
    howTo: "Connect a rated shielded dummy load, tap [F] to MODS → SWEEP, and press MULTI for one pass (or hold about a second and release to repeat until stopped). Press MULTI to pause, turn to inspect, and tap [F] to exit.",
    keywords: ["swr", "sweep", "scan", "graph", "curve", "dip", "bench"],
  },
  {
    id: "per-band-filters",
    title: "Keep Filter & DSP Settings Across Band Changes",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "band-filters",
    gesture: "Automatic · Menu 19-06 (OFF / SFT+WDH / ALL)",
    summary: "Stop losing your narrow CW width, IF shift, DNR, APF, and Clarifier settings every time you hop bands or swap VFOs, with runtime mode selection in Menu 19-06.",
    howTo: "Active by default (ALL). Switch anytime in Menu 19-06 BAND FILTERS (CAT EX1906) between ALL, SFT+WDH (width & shift only), and OFF (stock reset, also safe for Service Alignment Mode without reflashing).",
    keywords: ["filter", "width", "shift", "dnr", "apf", "clarifier", "band", "memory", "preserve", "cw", "ssb", "19-06", "ex1906"],
  },
  {
    id: "data-wide-default",
    title: "Configurable DATA Default Width (3 kHz Default)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "data-wide-default",
    gesture: "Automatic in DATA-U/L · Menu 19-07 (500–3000 Hz)",
    summary: "DATA-U and DATA-L open at 3000 Hz by default instead of 500 Hz, and you can pick any default width from 500 to 3000 Hz live in Menu 19-07.",
    howTo: "Active automatically in DATA-U and DATA-L (3000 Hz default). Change the default anytime in Menu 19-07 DATA WIDTH (CAT EX1907) with live VFO/DSP refresh. NAR stays 300 Hz and full 50–3000 Hz manual adjustment remains unchanged.",
    keywords: ["data", "ft8", "ft4", "js8", "js8call", "varac", "winlink", "digital", "waterfall", "3000", "3 khz", "width", "19-07", "ex1907"],
  },
  {
    id: "quick-tune",
    title: "Quick Tune · Automatic or Fixed Carrier",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "quick-tune",
    gesture: "Tap [F] → MODS → QTUNE",
    summary: "Set the power ceiling (19-11, 5–10 W) and duration (19-12, AUTO up to 30 s or fixed 2–30 s). Tolerates transient stock Hi-SWR for external ATUs; stops on steady low SWR or timeout. Simulator tested only.",
    howTo: "Check the transmit frequency first. Tap [F] to MODS, turn MULTI to QTUNE and press once to start. Watch the countdown. Press again to stop. Mode and power settings stay unchanged.",
    keywords: ["tune", "tuner", "quick tune", "qtune", "carrier", "swr", "5w", "5 w", "19-11", "19-12", "ex1911", "ex1912", "cw", "manual tuner", "antenna"],
  },
  {
    id: "band-key",
    title: "Band Key Mode (One-Press Up/Down or Picker)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "band-key",
    gesture: "Tap [BAND] up · [FAST]+[BAND] down · Menu 19-05",
    summary: "Choose how [BAND] works in Menu 19-05 BAND KEY: open Band Select (PICKER, default) or step bands directly (UP-DN).",
    howTo: "Tap [BAND] to open the picker. For one-press stepping, set 19-05 to UP-DN (CAT EX19051;): tap [BAND] for up or hold [FAST] and tap [BAND] for down. Choose PICKER (EX19050;) to switch back without reflashing. Hold [BAND] for MODE SELECT in either mode.",
    keywords: ["band", "up", "down", "step", "switch band", "picker", "mode select", "fast", "19-05", "ex1905", "bandupdown"],
  },
  {
    id: "smart-quick-dial",
    title: "Smart Quick Dial (Mode-Aware & Sticky MULTI)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "smart-quick-dial",
    gesture: "Press MULTI on VFO · Menu 14-01 AUTO (default) / 1–500 kHz",
    summary: "Adds mode-aware AUTO (500 Hz CW/DATA, 1 kHz SSB; default) plus 1/5/10 kHz steps in Menu 14-01 and keeps Quick Dial sticky while fine-tuning with the Main VFO knob.",
    howTo: "Press MULTI once on the VFO screen for coarse grid jumps and use the Main VFO dial for fine tuning without cancelling Quick Dial. Pick AUTO (default) or 1/5/10/50/100/500 kHz in Menu 14-01.",
    keywords: ["quick dial", "smart quick dial", "sticky", "auto", "step", "500 hz", "1 khz", "5 khz", "10 khz", "14-01", "tuning", "channel"],
  },
  {
    id: "vfo-dial-steps",
    title: "Extended Main VFO Dial Steps (50 Hz / 100 Hz / 1 kHz FAST)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "vfo-dial-steps",
    gesture: "Menu 14-02 (SSB) / 14-03 (AM) / 14-05 (CW/DATA) + [FAST]",
    summary: "Adds 50Hz, 100Hz, and 10Hz/1kHz tuning options with grid-snapped 500 Hz / 1 kHz [FAST] steps while capping Clarifier at ≤ 10 Hz.",
    howTo: "Open Menu 14-02 (SSB), 14-03 (AM), or 14-05 (CW/RTTY/DATA) to pick 50Hz, 100Hz, or 10Hz/1kHz, then enable [FAST] for 500 Hz or 1 kHz grid-snapped tuning.",
    keywords: ["vfo", "dial", "step", "fast", "50 hz", "100 hz", "500 hz", "1 khz", "14-02", "14-03", "14-05", "grid", "tuning"],
  },

  {
    id: "fc50-wait-defer",
    title: "Keep Frequency Visible While Tuning (FC-50)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "waitdefer",
    gesture: "Automatic when an FC-50 tuner is connected (inert otherwise)",
    summary: "Defers the FC-50 WAIT banner while you spin the VFO so the frequency stays readable (completely inert if no FC-50 is attached).",
    howTo: "Automatic when a Yaesu FC-50 external tuner is connected — no setup needed.",
    keywords: ["fc-50", "fc50", "wait", "tuner", "frequency", "defer", "tuning"],
  },
  {
    id: "cat-atas-tune",
    title: "CAT ATAS-120A Tune (Hamlib / flrig)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "cat-atas-tune",
    gesture: "CAT AC002; / AC000; / AC; · requires 16-15 = ATAS",
    summary: "Lets Hamlib, flrig, and other CAT apps start, stop, and poll an ATAS-120A tune cycle using stock FT-891 AC commands (inert unless Menu 16-15 is set to ATAS).",
    howTo: "Set Menu 16-15 TUNER SELECT to ATAS, then use Tune in Hamlib or flrig (or send AC002; / AC000; / AC; over CAT).",
    keywords: ["atas", "atas-120", "atas-120a", "cat", "hamlib", "flrig", "ac002", "ac000", "tuner", "remote"],
  },
  {
    id: "swr-hold",
    title: "Check peak SWR after unkeying",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "swr-hold",
    gesture: "RX after unkey · Menu 19-08 (OFF / 3s–15s)",
    summary: "After you unkey, see the highest valid SWR from the transmission you just finished in plain text in the right badge column (default 10 s; configurable in Menu 19-08).",
    howTo: "Unkey and check the right badge column (or left fallback; leave live meter on PO or ALC). Customize hold duration (OFF, 3s, 5s, 10s, 15s) in Menu 19-08 SWR HOLD (CAT EX1908).",
    keywords: ["swr", "hold", "peak", "unkey", "receive", "reflected", "meter", "19-08", "ex1908"],
  },
  {
    id: "s-meter-hold",
    title: "Remember the caller’s signal strength while transmitting",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "s-meter-hold",
    gesture: "TX-only peak badge · Menu 19-09 (OFF / 3s–10s)",
    summary: "TX-only signal-report reminder: when you key up to reply, shows the peak S-meter reading from your last 5 s of listening as a single plain row (S0–S9 or +10–+60) in the right badge column (default 5 s; Menu 19-09). Separate from stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar.",
    howTo: "Appears only while transmitting (unkeying clears it): check the single-row frozen pre-TX peak reading in the right badge column (R2, or R3 below NAR). Menu 19-09 TX SMETER HOLD (CAT EX1909) sets TX badge duration (OFF, 3s, 5s, 10s) and does not affect stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar.",
    keywords: ["s-meter", "smeter", "hold", "peak", "rx", "tx", "transmit", "signal", "report", "s9", "19-09", "ex1909", "02-05", "peak hold", "badge"],
  },
  {
    id: "eco-dim",
    title: "Eco Backlight Dimming & True 0% Off",
    taskGroup: "Power & Battery",
    tier: "recommended",
    modId: "eco-dim",
    gesture: "Menu 19-04 ECO DIM (CAT EX1904) · manual 00 in 02-02–02-04",
    summary: "Two-stage inactivity auto-dim and true 0% PWM backlight off while keeping reflective LCD glass readable, plus manual 00 in Menus 02-02–02-04. Defaults OFF; radio tested (1.0.0, -90 mA measured).",
    howTo: "Set an inactivity timeout in Menu 19-04 ECO DIM / CAT EX1904 (OFF, 15 SEC, 30 SEC, 60 SEC, 3 MIN), or set manual 00 in Menus 02-02–02-04.",
    keywords: ["eco", "dim", "backlight", "brightness", "lcd", "dark", "wake", "battery", "power", "02-02", "02-03", "02-04", "19-04", "ex1904", "pwm", "pota", "portable", "night"],
  },
  {
    id: "true-ipo",
    title: "True IPO (RFAMP1 Bypass Without 12 dB ATT)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "true-ipo",
    gesture: "Stock F-LIST IPO / ATT · live VFO A/B compare",
    summary: "Makes IPO-only silently bypass RFAMP1 (PD6=0, PD7=0) without engaging the 12 dB RL1001 attenuator relay alongside RFAMP1. Radio tested (1.0.0); quantitative MDS/IMD RF bench check optional.",
    howTo: "Use normal F-LIST IPO and ATT controls. Because ATT-only still uses stock IPO’s exact (1, 1) hardware state, set VFO-A to IPO-only and VFO-B to ATT-only to tap [A/B] and compare live without reflashing.",
    keywords: ["ipo", "true ipo", "att", "attenuator", "preamp", "rfamp1", "rl1001", "relay", "noise floor", "mds", "imd", "front end", "receive"],
  },
  {
    id: "scope-band-switch",
    title: "Spectrum Scope RX BPF & VCO Band Switch Fix",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "scope-band-switch",
    gesture: "Automatic during built-in Band Scope sweeps",
    summary: "Latches updated RX BPF and 1st-LO VCO shift-register bits when built-in Band Scope sweeps cross 1.7, 9.9, 13.9, 20.9, or 33.0 MHz. Simulator tested only.",
    howTo: "Automatic whenever you run the built-in Band Scope — adds zero extra RF shift-register traffic on in-band bins and restores the operating VFO cleanly when the sweep ends.",
    keywords: ["scope", "band scope", "spectrum", "bpf", "vco", "band switch", "9.9", "13.9", "20.9", "33.0", "shift register", "fix"],
  },
  {
    id: "ctcss-lpf-sync",
    title: "CTCSS / DCS RX LPF Select (PD2) Sync Fix",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "ctcss-lpf-sync",
    gesture: "Automatic in FM TSQL and DCS modes",
    summary: "Keeps the hardware CTCSS/DCS RX LPF select pin (PD2) synchronized on cold boot and when scrolling MULTI across 127.3 ↔ 131.8 Hz or DCS codes. Simulator tested only.",
    howTo: "Automatic in FM TSQL and DCS — immediately mirrors the CTCSS/DCS LPF select state onto PD2 without waiting for a frequency change, mode switch, or transmit cycle.",
    keywords: ["ctcss", "dcs", "tsql", "fm", "repeater", "lpf", "pd2", "tone", "127.3", "131.8", "squelch", "sync", "fix"],
  },
  {
    id: "cat-queue-sync",
    title: "CAT RX Queue Interrupt-Race Fix",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "cat-queue-sync",
    gesture: "Automatic over USB CAT",
    summary: "Prevents back-to-back USB CAT commands from colliding inside stock MAIN's unmasked RX ring dequeue and returning ?;?; errors. Simulator tested only.",
    howTo: "Automatic over USB CAT (0 B RAM, 0 B FRAM, zero new menus) — works with loggers, rig-control software, and CAT scripts without altering Panadapter or timing behavior.",
    keywords: ["cat", "usb", "serial", "queue", "race", "interrupt", "sci4", "desync", "burst", "hamlib", "rigctl", "fix"],
  },
  {
    id: "smart-cw-bkin",
    title: "Smart CW Break-In Delay (Menu 07-09 AUTO)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "smart-cw-bkin",
    gesture: "Menu 07-09 CW BK-IN DELAY · CAT EX0709 (default AUTO 8d)",
    summary: "Unifies 6 speed-tracking AUTO dit-length presets (4d, 7d, 8d default, 10d, 14d, 21d; clamped 120–1500 ms with live ms display) directly into stock Menu 07-09 ahead of fixed 30–3000 ms delays. Simulator tested only.",
    howTo: "Active by default at AUTO 8d for live electronic-keyer paddles in simplex CW/CW-R (07-08 SEMI, Break-In ON, 07-12 PC KEYING OFF). Scroll Menu 07-09 to switch presets or fixed delays ([CLAR] resets to AUTO 8d).",
    keywords: ["cw", "hang", "break-in", "bkin", "semi", "delay", "wpm", "keyer", "paddle", "07-09", "ex0709", "auto", "dit"],
  },

  // ── Optional customizations ───────────────────────────────────────────────
  {
    id: "atas-tune",
    title: "Smart ATAS-120A Tuning",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "atas-tune",
    gesture: "Menu 19-01 ATAS TARGET (CAT EX1901) · requires 16-15 = ATAS",
    summary: "Optional (v0.5.0 simulator tested; awaiting physical 20 m / 40 m ATAS-120A bench re-verification): slows ATAS-120A motor steps near resonance with jitter smoothing and reversal hysteresis, preserves tuned calibration on fine-tune non-convergence, and saves your monotonic target SWR in Menu 19-01.",
    howTo: "Enable under Customize (remains optional until physical 20 m / 40 m ATAS-120A bench re-verification completes): set Menu 16-15 TUNER SELECT to ATAS and pick your stop target in Menu 19-01 ATAS TARGET (CAT EX1901: <=1.3, <=1.5 default, <=1.8, <=2.0, or MIN DIP).",
    keywords: ["atas", "atas-120", "atas-120a", "screwdriver", "mobile", "tuner", "antenna", "19-01", "ex1901"],
  },
  {
    id: "us-60m-vfo",
    title: "US 60 m VFO Operation & 9 W Sub-Band Cap",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "us-60m-vfo",
    gesture: "Plain simplex VFO on 60 m (US units only)",
    summary: "Optional for unmodified US FT-891s: enables simplex CW/USB/DATA-U VFO TX on the 2026 FCC 60 m sub-band (clamped to ≤ 9 W, including M-503/M-508) and four 100 W channels. Simulator tested only; transmits.",
    howTo: "Enable under Customize on an unmodified US FT-891, tune plain simplex VFO into an eligible 60 m channel or 5351.5–5366.5 kHz sub-band, and verify power into a dummy load before on-air use.",
    keywords: ["60m", "60 m", "5 mhz", "5351.5", "fcc", "vfo", "us", "9w", "15w eirp", "m-503", "m-508", "sub-band"],
  },
  {
    id: "idle-sleep",
    title: "Runtime CPU Idle Sleep (MAIN + PANEL)",
    taskGroup: "Power & Battery",
    tier: "optional",
    modId: "idle-sleep",
    gesture: "Always on · 0 B RAM/FRAM · mixed-flash safe",
    summary: "Optional battery-saver: puts MAIN and PANEL MCUs into CPU Sleep, halves post-boot system clocks (22.12 MHz), and stops unused MAIN timers/SCI6 without altering baud rates, audio, or timing. Simulator tested only.",
    howTo: "Click “Add to build” below or enable under Customize (Power & Battery). MAIN and PANEL halves are independent and safe to flash separately; bench current measurements are pending.",
    keywords: ["idle", "sleep", "cpu", "power", "battery", "current", "draw", "lifepo4", "pota", "portable", "standby", "sbycr", "sckcr", "eco"],
  },
  {
    id: "dsp-idle",
    title: "DSP Idle Sleep & DNR/DNF Gating (DSP 02-05 Only)",
    taskGroup: "Power & Battery",
    tier: "optional",
    modId: "dsp-idle",
    gesture: "Always on · DSP 02-05 (CS4270) hardware only",
    summary: "Optional DSP battery-saver for confirmed DSP 02-05 (CS4270) units only: throttles SPI1 to 250 Hz, gates DNR/DNF off when disabled, and puts the C6746 DSP into MEGPD idle sleep. Never flash on factory V02-06/V02-08 radios.",
    howTo: "Verify Menu 18-02 shows 02-05 first. Enable under Customize (Power & Battery); stacks simultaneously with DSP-FFT Panadapter, DVS over USB CAT, and CESSB under 128 KiB. Simulator tested only — physical bench verification pending.",
    keywords: ["dsp", "idle", "sleep", "megpd", "spi1", "dnr", "dnf", "power", "battery", "cs4270", "02-05", "pota", "portable"],
  },
  {
    id: "cat-dvs-upload",
    title: "Transfer DVS Voice Memories over USB CAT",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "cat-dvs-upload",
    gesture: "PC utility · MAIN + DSP 02-05 only",
    summary: "Back up CH1–CH5 and load WAV clips with the companion Python tool. Simulator tested only.",
    howTo: "Verify Menu 18-02 shows 02-05 (CS4270). Never downgrade a newer DSP. Download the channel first: upload erases it by default.",
    keywords: ["voice", "memory", "dvs", "wav", "upload", "backup", "cat", "ds01", "usb", "dsp"],
  },
  {
    id: "cw-decode",
    title: "CW Send Decoder (Live Keying Practice)",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "cw-decode",
    gesture: "Menu 19-10 CW DECODE / MODS → CWDEC (default OFF)",
    summary: "Optional for CW practice and keying checks: shows your live sent CW on the sub-frequency row (15 chars on RX, or 10 chars beside a compact Dual TX Meter on CW TX; paddles or straight key, including sidetone-only practice with break-in OFF). No receive decoding; 1.0.0 radio tested, 1.1.0 simulator tested.",
    howTo: "Enable under Customize, then set Menu 19-10 CW DECODE to SEND (EX19101;) or toggle MODS → CWDEC in CW/CW-R. Leave stock break-in OFF for sidetone-only practice.",
    keywords: ["cw", "morse", "decoder", "decode", "send", "sending", "keyer", "straight key", "paddle", "sidetone", "practice", "19-10", "ex1910", "cwdec"],
  },
  {
    id: "cessb",
    title: "Controlled-Envelope SSB (CESSB, DSP 02-05 Only)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "cessb",
    gesture: "PROC ON in USB/LSB · Menu 19-13 CESSB (EX1913)",
    summary: "Optional SSB speech processor for confirmed DSP 02-05 (CS4270) radios only: replaces stock pre-filter PROC with Weaver-folded CESSB and includes a live Menu 19-13 A/B toggle against stock PROC. Never flash on V02-06/V02-08; simulator tested only.",
    howTo: "Verify Menu 18-02 shows 02-05 first. Enable under Customize (stacks with dsp-idle, DVS over USB CAT, Panadapter, and Spectral DNR under 128 KiB). Turn PROC ON (30–80) in USB/LSB and toggle Menu 19-13 ON ↔ OFF (or bind 19-13 to a shortcut) to A/B test into a dummy load.",
    keywords: ["cessb", "ssb", "speech processor", "proc", "envelope", "talk power", "papr", "weaver", "w9gr", "dsp", "02-05", "cs4270", "19-13", "ex1913", "comp"],
  },
  {
    id: "spectral-dnr",
    title: "Spectral Digital Noise Reduction / NR2 (DSP 02-05 Only)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "spectral-dnr",
    gesture: "DNR 1–15 in USB/LSB · Menu 19-16 DNR TYPE (EX1916)",
    summary: "Eliminates the watery, metallic \"underwater\" warbling of stock FT-891 DNR on noisy SSB bands. Uses your normal DNR 1–15 knob with a live Menu 19-16 SPECTRAL ↔ YAESU A/B switch. Strictly for confirmed DSP 02-05 radios — never flash on V02-06/V02-08.",
    howTo: "Check Menu 18-02 reads 02-05 first, then enable under Customize. Turn DNR on (1–15) in USB or LSB as usual, and flip Menu 19-16 DNR TYPE (or bind it to a shortcut) to compare SPECTRAL against stock YAESU live while listening. CW, AM, FM, RTTY, and DATA stay untouched.",
    keywords: ["spectral", "dnr", "nr2", "noise reduction", "underwater", "watery", "ssb", "dsp", "02-05", "cs4270", "19-16", "ex1916"],
  },
  {
    id: "meter-avg",
    title: "Rolling Average Meter (Ghost Meter)",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "meter-avg",
    gesture: "Menu 19-17 METER AVG · CAT EX1917 (default OFF)",
    summary: "Optional MAIN + PANEL display mod: adds a subtle 1-second rolling average marker onto the live S-meter (and optional TX PO meter) without changing scale markings or overlapping peak-hold. Simulator tested only.",
    howTo: "Enable under Customize (requires both MAIN and PANEL for rendering; mixed-flash safe), then choose RX (EX19171;) or RX+PO (EX19172;) in Menu 19-17 METER AVG.",
    keywords: ["meter", "average", "ghost", "s-meter", "po", "qsb", "rolling", "bar", "peak", "19-17", "ex1917"],
  },
  {
    id: "vfo-accel",
    title: "Progressive Main VFO Dial Acceleration",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "vfo-accel",
    gesture: "Menu 19-15 VFO ACCEL · CAT EX1915 (default OFF)",
    summary: "Optional tuning feel mod: accelerates a brisk spin of the physical main VFO dial (1×/2×/4× with hysteresis) in simplex plain-VFO SSB/CW RX while keeping slow turns, reversals, [FAST], split, Clarifier, and CAT ED/EU strictly stock. Simulator tested only.",
    howTo: "Enable under Customize, then set Menu 19-15 VFO ACCEL to ON (CAT EX19151;) or bind Menu 19-15 to a shortcut. Turn slowly for exact fine steps or spin briskly to sweep across the band.",
    keywords: ["vfo", "dial", "accel", "acceleration", "progressive", "tuning", "speed", "spin", "19-15", "ex1915"],
  },
  {
    id: "rx-eq",
    title: "RX Parametric Equalizer (3-Band, DSP 02-05 Only)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "rx-eq",
    gesture: "Menu 19-31 RX EQ · [F] → MODS → EQ (CAT EX1931) · DSP 02-05 only",
    summary: "Native 3-band receive parametric EQ across all 10 RX modes with VOICE, CW, DX, and two FRAM-saved user curves (USR1, USR2). Keeps normal long-press [BAND]/MODE (Band Key Mode), requires zero PANEL changes, and stacks simultaneously with Band Scope (scope), Spectral DNR, CESSB, DSP Idle, and USB DVS. Strictly for confirmed DSP 02-05 radios — simulator tested only.",
    howTo: "Check Menu 18-02 reads 02-05 first, then enable under Customize. Open [F] → MODS → EQ (or bind EQ to A/B/C, F+A/B/C, or F+MULTI) for quick preset switching, or push MULTI on Menu 19-31 RX EQ to edit Low/Mid/High frequency, gain, and Q live while listening ([CLAR] flattens a band to 0 dB, [F] saves).",
    keywords: ["rx eq", "rx-eq", "parametric eq", "equalizer", "peq", "3-band", "19-31", "ex1931", "voice", "cw", "dx", "usr1", "usr2", "audio", "dsp", "02-05", "cs4270"],
  },
  {
    id: "fm-smeter",
    title: "FM DSP S-Meter Path (LCD Matches CAT SM0;)",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "fm-smeter",
    gesture: "Menu 19-32 FM SMETER · CAT EX1932 (default STOCK)",
    summary: "Optional MAIN-only metering fix: choosing DSP routes FM and FM-N front-panel LCD S-meter readings through the 11-point 05-01..05-11 DSP calibration curve so the LCD bar agrees with CAT SM0; / RM1; and SSB, feeding stock peak-hold, S-Meter Hold, and Rolling Average Meter automatically. Simulator tested only.",
    howTo: "Enable under Customize, then set Menu 19-32 FM SMETER to DSP (CAT EX19321;). Bypasses automatically in STOCK and Service Alignment Mode with zero FM squelch, scan, or TX side effects.",
    keywords: ["fm", "fm-n", "s-meter", "smeter", "dsp", "sm0", "rm1", "an2", "calibration", "meter", "19-32", "ex1932"],
  },
  {
    id: "cw-wpm-badge",
    title: "Live CW Keyer Speed (WPM) Badge",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "cw-wpm-badge",
    gesture: "CW / CW-R operating screen · Menu 19-33 CW WPM BADGE (CAT EX1933)",
    summary: "Optional MAIN-only CW display badge: shows your active CW keyer speed (WPM / 4–60) in plain non-inverted text in the right badge column whenever the radio is in CW or CW-R mode (hidden on non-CW modes). Updates live on WPM/MULTI turns and CAT KS; changes. Simulator tested only.",
    howTo: "Enable under Customize (default ON in Menu 19-33 CW WPM BADGE / CAT EX1933). Switch to CW or CW-R to see the two-row WPM readout beside the main frequency without opening F-LIST.",
    keywords: ["cw", "wpm", "speed", "keyer", "badge", "ks", "morse", "cw-r", "19-33", "ex1933"],
  },
  {
    id: "wspr-beacon",
    title: "Standalone WSPR-2 Beacon & Band Hopper",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "wspr-beacon",
    gesture: "Tap [F] → MODS → WSPR · Menus 19-20..19-26 · CAT BM/BMC/BMB/DT1",
    summary: "Optional MAIN-only standalone WSPR-2 beacon (works on every FT-891 hardware revision, 0 B DSP/PANEL) with automatic 11-band hopping, on-radio Callsign/Grid/Clock/[SET] editors, quiet-gap FC-50/ATU auto-tuning, and SWR/TOT guards. Transmits RF — simulator tested only.",
    howTo: "Enable under Customize, open MODS → WSPR (or a bound WSPR hotkey), finish first-time Callsign/Grid setup, tap [A] (:00) on an even UTC minute, and verify into a rated 50 Ω dummy load + SDR before on-air use.",
    keywords: ["wspr", "wspr-2", "beacon", "band hopping", "propagation", "qrp", "dds", "ad9834", "4-fsk", "19-20", "19-21", "19-22", "19-23", "19-24", "19-25", "19-26", "bm", "bmc", "bmb", "dt1"],
  },
  {
    id: "sotamat",
    title: "Standalone SOTAmāt FT8 Self-Spotter",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "sotamat",
    gesture: "Tap [F] → MODS → SMAT · Menus 19-27..19-30 · CAT SF",
    summary: "Optional MAIN-only standalone SOTAmāt FT8 self-spotter (works on every FT-891 hardware revision, 0 B DSP/PANEL) for off-grid SOTA and POTA activations without phone audio cables or a Digirig — sends 1–4 FT8 Free Text bursts on 15 s UTC slots and automatically restores your QSO VFO. Transmits RF — simulator tested only.",
    howTo: "Enable under Customize, sit on your QSO frequency, open MODS → SMAT (or a bound SMAT hotkey), dial or pick a favorite 4-char SOTAmāt suffix, tap [A] (:15 / GO!) on a 15-second UTC boundary, and verify into a dummy load + SDR before on-air use.",
    keywords: ["sotamat", "sota", "pota", "spot", "self-spot", "ft8", "free text", "off-grid", "summit", "dds", "ad9834", "8-fsk", "19-27", "19-28", "19-29", "19-30", "sf", "smat"],
  },
  {
    id: "dsp-panadapter",
    title: "Live ±24 kHz Panadapter over USB (Experimental)",
    taskGroup: "Display & Metering",
    tier: "lab",
    modId: "scope",
    gesture: "PC software over USB CAT (MAIN + DSP)",
    summary: "Experimental MAIN + DSP patch that streams a 512-bin ±24 kHz spectrum over USB CAT to a PC panadapter app.",
    howTo: "Experimental and not yet verified on hardware. Enable under Customize if you want to test it with PC panadapter software.",
    keywords: ["panadapter", "spectrum", "waterfall", "fft", "dsp", "scope", "pc", "usb", "cat", "experimental"],
  },
]);

export const FEATURE_BY_ID = Object.freeze(
  Object.fromEntries(FEATURE_CATALOG.map((f) => [f.id, f]))
);

export const FEATURE_ALIASES = Object.freeze({
  "quick-sideband": "programmable-shortcuts",
  "live-tx-power": "programmable-shortcuts",
  "quick-keyer-type": "programmable-shortcuts",
  "custom-menu-favorites": "programmable-shortcuts",
  "fine-quick-dial": "smart-quick-dial",
  "per-mode-softkeys": "two-page-softkeys",
  "band-up-down": "band-key",
  "cw-hang": "smart-cw-bkin",
  "rx-audio-eq": "rx-eq",
});

export function resolveFeatureId(raw) {
  const id = String(raw || "").trim();
  if (Object.hasOwn(FEATURE_BY_ID, id)) return id;
  if (Object.hasOwn(FEATURE_ALIASES, id)) return FEATURE_ALIASES[id];
  return "";
}

export function searchFeatures(query = "", { tier = "all", taskGroup = "all" } = {}) {
  const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  return FEATURE_CATALOG.filter((feat) => {
    if (tier !== "all" && feat.tier !== tier) return false;
    if (taskGroup === "extras") {
      if (feat.tier !== "optional" && feat.tier !== "lab") return false;
    } else if (taskGroup !== "all" && feat.taskGroup !== taskGroup) {
      return false;
    }
    if (!tokens.length) return true;
    const mod = PATCH_BY_ID[feat.modId];
    const haystack = [
      feat.title,
      feat.taskGroup,
      feat.summary,
      feat.howTo,
      feat.gesture,
      ...(feat.keywords || []),
      mod?.name || "",
      mod?.shortName || "",
      mod?.id || "",
      ...(mod?.aliases ?? []),
    ].join(" ").toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

function expandInternalDependencies(ids) {
  const visited = new Set();
  const expanded = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    for (const req of PATCH_BY_ID[id].requires) {
      if (isPlumbingPatch(PATCH_BY_ID[req])) visit(req);
    }
    expanded.add(id);
  }
  for (const id of ids) {
    if (!isPlumbingPatch(PATCH_BY_ID[id])) visit(id);
  }
  return expanded;
}

function toggleCatalogChoice(choices, item, enable, notes, patchById = PATCH_BY_ID) {
  if (enable) {
    const enabled = [item];
    const enabledIds = new Set([item.id]);
    choices.add(item.id);
    for (let i = 0; i < enabled.length; i++) {
      const current = enabled[i];
      for (const req of current.requires) {
        const reqItem = patchById[req];
        if (!reqItem || isPlumbingPatch(reqItem)) continue;
        if (!choices.has(req)) {
          choices.add(req);
          notes.push(`Also enabled required ${reqItem.shortName}`);
        }
        if (!enabledIds.has(req)) {
          enabledIds.add(req);
          enabled.push(reqItem);
        }
      }
    }
    const removed = [];
    for (const id of [...choices]) {
      if (enabledIds.has(id)) continue;
      const other = patchById[id];
      if (!other) continue;
      if (enabled.some((entry) => entry.conflicts.includes(id) || other.conflicts.includes(entry.id))) {
        choices.delete(id);
        removed.push(other);
        notes.push(`Swapped out ${other.shortName}`);
      }
    }
    // Cascade-disable any remaining choice whose required dependency was swapped out.
    for (let i = 0; i < removed.length; i++) {
      const gone = removed[i];
      for (const id of [...choices]) {
        if (enabledIds.has(id)) continue;
        const other = patchById[id];
        if (other?.requires.includes(gone.id)) {
          choices.delete(id);
          removed.push(other);
          notes.push(`Also disabled ${other.shortName} (requires ${gone.shortName})`);
        }
      }
    }
  } else {
    const removed = [item];
    choices.delete(item.id);
    for (let i = 0; i < removed.length; i++) {
      const gone = removed[i];
      for (const id of [...choices]) {
        const other = patchById[id];
        if (other?.requires.includes(gone.id)) {
          choices.delete(id);
          removed.push(other);
          notes.push(`Also disabled ${other.shortName} (requires ${gone.shortName})`);
        }
      }
    }
  }
}

/** Toggle an independent choice, then derive the installed patch stack. */
export function togglePatchSelection(
  currentIds,
  toggleId,
  enable,
  { includeNonSimulatable = false, patchById = PATCH_BY_ID } = {}
) {
  const item = patchById[toggleId];
  if (!Object.hasOwn(patchById, toggleId) || isPlumbingPatch(item) ||
      (!includeNonSimulatable && !item.simulatable)) {
    return { nextIds: new Set(currentIds), notes: [] };
  }
  const choices = new Set(
    patchById === PATCH_BY_ID
      ? catalogChoiceIds(currentIds)
      : [...currentIds].filter((id) => Object.hasOwn(patchById, id) && !isPlumbingPatch(patchById[id]))
  );
  const notes = [];
  toggleCatalogChoice(choices, item, enable, notes, patchById);
  if (patchById === PATCH_BY_ID) {
    return { nextIds: expandInternalDependencies(choices), notes };
  }
  const expanded = new Set();
  const visited = new Set();
  function visit(id) {
    if (visited.has(id)) return;
    visited.add(id);
    for (const req of patchById[id].requires) {
      if (patchById[req] && isPlumbingPatch(patchById[req])) visit(req);
    }
    expanded.add(id);
  }
  for (const id of choices) visit(id);
  return { nextIds: expanded, notes };
}

/**
 * Order selected patch IDs canonically so dependencies apply cleanly
 * and deterministic stacking order is preserved.
 */
export function canonicalOrderPatchIds(
  selectedIds,
  { includeNonSimulatable = false } = {}
) {
  const set = new Set(selectedIds);
  return PATCH_CATALOG.filter(
    (p) => (includeNonSimulatable || p.simulatable) && set.has(p.id)
  ).map((p) => p.id);
}

export function catalogChoiceIds(ids) {
  return canonicalOrderPatchIds(ids, { includeNonSimulatable: true })
    .filter(id => !isPlumbingPatch(PATCH_BY_ID[id]));
}

// Compare an exact historical stack to today's requirements without fixing it up.
export function selectionRebuildError(ids) {
  const selected = new Set(ids);
  const retired = retiredBuildMods(selected);
  if (retired.length) return retiredSelectionMessage(retired);
  for (const id of selected) {
    if (!Object.hasOwn(PATCH_BY_ID, id)) return `Unknown mod: ${id}.`;
  }
  const conflict = selectionConflict(selected);
  if (conflict) return conflict;
  const expanded = expandInternalDependencies(selected);
  for (const id of selected) {
    const mod = PATCH_BY_ID[id];
    if (!expanded.has(id)) return `${mod.shortName} is an internal dependency, not a standalone choice.`;
    const missing = mod.requires.find(req => !selected.has(req));
    if (missing) return `${mod.shortName} requires ${PATCH_BY_ID[missing].shortName}, which is absent from this recipe.`;
  }
  return "";
}

// An explicitly requested simulator preview may omit unsupported choices, not
// carry over their dependencies. The caller must label any omissions.
export function simulatorSelection(ids) {
  const supported = catalogChoiceIds(ids).filter(id => PATCH_BY_ID[id].simulatable);
  return expandInternalDependencies(supported);
}

function invalidSelection(message) {
  return { patchIds: new Set(), error: `${message} Choose mods or a preset to continue.` };
}

export function parseCatalogSelection(search) {
  const params = new URLSearchParams(search);
  const mods = params.getAll("mods");
  const presets = params.getAll("preset");
  if (!mods.length && !presets.length) return null;
  const ambiguous = "This link has an unknown or ambiguous selection.";
  if (mods.length + presets.length !== 1) return invalidSelection(ambiguous);
  if (presets.length) {
    const id = presets[0].trim().toLowerCase();
    if (id === "stock" || id === "none") {
      return { patchIds: new Set(), note: "Selected Stock Only from link.", hasExplicitSelection: true };
    }
    if (id === "recommended-modekeys") {
      const recommended = DISTRIBUTION_PRESETS.find(p => p.id === "recommended");
      return {
        patchIds: new Set(recommended.patchIds),
        note: `Recommended (Per-Mode Soft Keys) was retired; selected ${recommended.name} instead.`,
        hasExplicitSelection: true,
      };
    }
    const preset = DISTRIBUTION_PRESETS.find(p => p.id === id) || HISTORICAL_PRESETS.find(p => p.id === id);
    if (!preset) return invalidSelection(ambiguous);
    const error = selectionRebuildError(preset.patchIds);
    if (error) return invalidSelection(error);
    return { patchIds: new Set(preset.patchIds), note: `Selected ${preset.name} from link.`, hasExplicitSelection: true };
  }

  const requested = mods[0].split(",").map(id => canonicalModId(id.trim()));
  const retired = retiredBuildMods(requested);
  if (retired.length) return invalidSelection(retiredSelectionMessage(retired));
  if (requested.some(id => !Object.hasOwn(PATCH_BY_ID, id))) return invalidSelection(ambiguous);

  // Keep the existing last-choice-wins behavior for named links. Only after
  // all swaps can we tell whether an explicitly named provider is redundant.
  const choices = new Set();
  const notes = [];
  for (const id of requested) {
    const item = PATCH_BY_ID[id];
    if (!isPlumbingPatch(item)) toggleCatalogChoice(choices, item, true, notes);
  }
  const patchIds = expandInternalDependencies(choices);
  const orphan = requested.find(id => isPlumbingPatch(PATCH_BY_ID[id]) && !patchIds.has(id));
  if (orphan) return invalidSelection(`${PATCH_BY_ID[orphan].shortName} is an internal dependency and is not required by this selection.`);
  const error = selectionRebuildError(patchIds);
  if (error) return invalidSelection(error);
  return { patchIds, note: notes.join(" · "), hasExplicitSelection: true };
}

export function catalogSelectionQuery(ids) {
  const selected = new Set(Array.from(ids, canonicalModId));
  const retired = retiredBuildMods(selected);
  if (retired.length) throw new Error(retiredSelectionMessage(retired));
  const expanded = expandInternalDependencies(catalogChoiceIds(selected));
  const invalid = [...selected].find(id => !expanded.has(id));
  if (invalid !== undefined) throw new Error(`Cannot share invalid choice: ${invalid}.`);
  const error = selectionRebuildError(expanded);
  if (error) throw new Error(error);
  const ordered = catalogChoiceIds(expanded);
  const params = new URLSearchParams(ordered.length ? { mods: ordered.join(",") } : { preset: "stock" });
  return params.toString();
}

const VALID_VIEWS = new Set(["both", "stock", "patched"]);
const VALID_THEMES = new Set(["cyan", "amber", "ice", "classic"]);
const VALID_DEMOS = new Set([
  "shift-preview",
  "dual-tx",
  "band-up",
  "multi-power",
  "softkey-flip",
  "volt-sag",
  "profiles",
  "fc50-waitdefer",
  "quick-tune",
  "atas-tune",
]);

/**
 * Parse simulator URL query parameters (`?preset=...`, `?mods=...`, `?view=...`, `?theme=...`, `?demo=...`)
 * into an initial patch selection, display preferences, and optional auto-cued demo.
 */
export function resolveSelectionFromQuery(search = "") {
  const params = new URLSearchParams(search || "");
  const viewParam = (params.get("view") || "").trim().toLowerCase();
  const themeParam = (params.get("theme") || "").trim().toLowerCase();
  const demoParam = (params.get("demo") || "").trim().toLowerCase();
  const view = VALID_VIEWS.has(viewParam) ? viewParam : null;
  const theme = VALID_THEMES.has(themeParam) ? themeParam : null;
  const demo = VALID_DEMOS.has(demoParam) ? demoParam : null;

  const display = { view, theme, demo };
  if (params.has("code")) {
    return { ...display, ...invalidSelection("Build-code links are not supported in the simulator.") };
  }
  const resolved = parseCatalogSelection(params);
  if (!resolved) {
    return { ...display, patchIds: new Set(ACTIVE_PRESETS[0].patchIds), note: "", hasExplicitSelection: false };
  }
  if (resolved.error) return { ...display, ...resolved };
  const unsupported = [...resolved.patchIds].filter(id => !PATCH_BY_ID[id].simulatable);
  if (unsupported.length) {
    return { ...display, ...invalidSelection(`Not supported in the simulator: ${unsupported.map(id => PATCH_BY_ID[id].shortName).join(", ")}.`) };
  }
  const names = catalogChoiceIds(resolved.patchIds).map(id => PATCH_BY_ID[id].shortName);
  const note = params.has("mods")
    ? [`Selected ${names.join(" + ")} from link.`, resolved.note].filter(Boolean).join(" · ")
    : resolved.note;
  return { ...display, ...resolved, note };
}

export const MOD_CATEGORY_ORDER = Object.freeze([
  "Display & Metering",
  "Front-Panel Controls",
  "Tuning & Filters",
  "Power & Battery",
  "Panadapter",
]);

// Mods that pull in Function Pages (or Function Pages itself), making the
// [F] -> MODS grid available so Mode & Sideband Select can register TOOL:MODE.
export const MODS_PAGE_PROVIDERS = Object.freeze([
  "function-pages",
  "cw-decode",
  "dynamic-power",
  "profiles",
  "quick-tune",
  "rx-eq",
  "sotamat",
  "swr-sweep",
  "wspr-beacon",
]);

/**
 * Group catalog items by category in canonical display order, omitting empty
 * categories and appending any unrecognized future categories in order seen.
 */
export function groupCatalogByCategory(items, order = MOD_CATEGORY_ORDER) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const buckets = new Map();
  for (const cat of order) {
    buckets.set(cat, []);
  }
  for (const item of items) {
    const cat = item?.category || "Other";
    if (!buckets.has(cat)) {
      buckets.set(cat, []);
    }
    buckets.get(cat).push(item);
  }
  const groups = [];
  for (const [category, groupItems] of buckets.entries()) {
    if (groupItems.length > 0) {
      groups.push({ category, items: groupItems });
    }
  }
  return groups;
}

export class PatchIntegrityError extends Error {
  constructor(message) {
    super(`${message}. When no write is in progress, reload the page and prepare again. Don’t clear site data or backups.`);
  }
}

// Shared implementation details, not selectable mods or new build-code bits.
export const GRID_PROVIDERS = [
  {
    id: "badge-bus",
    version: "1.1.0",
    shortName: "Badge Bus",
    source: {
      type: "local",
      url: "./patches/badge-bus.patch.json",
      sha256: "712ca23cfbdb4066bdb9ade5a0de9bc92dea007410e1c715e320fe39f675d94b",
    },
  },
  {
    id: "display-bus",
    version: "0.8.0",
    shortName: "Display Bus",
    source: {
      type: "local",
      url: "./patches/display-bus.patch.json",
      sha256: "354e60dc0fbdc371eb8d082ca785ce004b13f2c89e201b5ed307db88c5e22884",
    },
  },
  {
    id: "swr-meter",
    version: "1.0.0",
    shortName: "SWR Meter",
    source: {
      type: "local",
      url: "./patches/swr-meter.patch.json",
      sha256: "de8a177450dac71ae717d3ecba74800a23d3e1c69c78ed00056b0c2fd17cd7d8",
    },
  },
  {
    id: "swr-replay",
    version: "0.5.0",
    shortName: "SWEEP renderer",
    source: {
      type: "local",
      url: "./patches/swr-replay.patch.json",
      sha256: "3ed576777d4d0b9199a0e1a29a52d0e40be8b5ffc01a69de96898bd4d2c2bfe3",
    },
  },
  {
    id: "tx-bus",
    version: "0.11.0",
    shortName: "TX Bus",
    source: {
      type: "local",
      url: "./patches/tx-bus.patch.json",
      sha256: "fd166faacdf0663b3026c5fd464ce431223bb274601af1403d273394cd6af6ef",
    },
  },
  {
    id: "scratch-bus",
    version: "0.1.0",
    shortName: "Scratch Bus",
    source: {
      type: "local",
      url: "./patches/scratch-bus.patch.json",
      sha256: "6bc8d8a07a33591944f8826decd3716839710305ec3e77f48d72b8c0cecd870e",
    },
  },
  {
    id: "lifecycle-bus",
    version: "1.0.0",
    shortName: "lifecycle-bus",
    source: {
      type: "local",
      url: "./patches/lifecycle-bus.patch.json",
      sha256: "d2b7d38baab891f070c7e42526c868a22ac2c06abbb98d05cbde5b4c32c8e5b9",
    },
  },
  {
    id: "function-pages",
    version: "1.3.0",
    shortName: "function-pages",
    source: {
      type: "local",
      url: "./patches/function-pages.patch.json",
      sha256: "b6d4031162c4a38e8dfaddf7f735375e826c9c4915f7cb096d7ff8608285e77d",
    },
  },
  {
    id: "menu-bus",
    version: "1.2.0",
    shortName: "Menu Bus",
    source: {
      type: "local",
      url: "./patches/menu-bus.patch.json",
      sha256: "6d6429c17cd029cb0a5ab341b1c0172eabb8de1a92f095ab5da45ff3f29cf1cb",
    },
  },
  {
    id: "keyhook-chain",
    version: "1.2",
    shortName: "Key-Hook Chain",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_keyhook_chain.patch.json`,
      sha256: "aece2ec01daedae8b20d761657291bcc3c4ce5df78c366c05ff23862ae445f10",
    },
  },
];

// Resolve only internal providers. A missing user-facing mod must still
// fail validation, not silently change the selection or its build code.
export async function sharedProvidersFor(patches, load = fetchCatalogPatchJson) {
  const providers = new Map();
  const visiting = new Set();
  async function visit(patch) {
    if (!Array.isArray(patch.requires)) return; // metadata validation reports malformed input
    for (const rawId of patch.requires) {
      if (typeof rawId !== "string") continue;
      const id = rawId.trim().replaceAll("_", "-");
      if (!GRID_PROVIDERS.some(p => p.id === id) || providers.has(id)) continue;
      if (visiting.has(id)) throw new Error("Cyclic provider dependency: " + id);
      visiting.add(id);
      const doc = await load(id);
      if (doc.id !== id) throw new PatchIntegrityError("Wrong shared provider: " + id);
      await visit(doc);
      providers.set(id, doc);
      visiting.delete(id);
    }
  }
  for (const patch of patches) await visit(patch);
  return [...providers.values()];
}

export async function loadSimulatorStack(ids, load = fetchCatalogPatchJson) {
  const mods = [];
  for (const id of ids) mods.push({ ...await load(id), id });
  return [...await sharedProvidersFor(mods, load), ...mods];
}

const patchEntryCache = new Map();

/**
 * Fetch and cache a catalog patch JSON object along with its exact raw
 * response bytes (so provenance manifests hash the original file bytes).
 */
export async function fetchCatalogPatchEntry(patchId) {
  const entry = PATCH_BY_ID[patchId] ?? GRID_PROVIDERS.find(p => p.id === patchId);
  if (!entry || !entry.source) {
    throw new Error(`Unknown catalog patch: ${patchId}`);
  }
  if (patchEntryCache.has(patchId)) {
    return patchEntryCache.get(patchId);
  }
  // The public URL stays canonical for provenance. Only bundled paths are
  // mutable; remote sources already include an immutable commit.
  const { type, url, sha256 } = entry.source;
  const request = type === "local" ? `${url}?sha256=${sha256}` : url;
  const resp = await fetch(request, { cache: "no-cache" });
  if (!resp.ok) {
    throw new Error(
      `Failed to fetch ${entry.shortName} (${type === "remote" ? "from GitHub" : "local"}): HTTP ${resp.status}`
    );
  }
  const rawBytes = new Uint8Array(await resp.arrayBuffer());
  if ((await sha256Hex(rawBytes)) !== sha256) {
    throw new PatchIntegrityError(`${entry.shortName}: patch SHA-256 mismatch`);
  }
  const doc = JSON.parse(new TextDecoder().decode(rawBytes));
  const cached = { doc, rawBytes };
  patchEntryCache.set(patchId, cached);
  return cached;
}

/**
 * Fetch and cache a catalog patch JSON object in the browser.
 */
export async function fetchCatalogPatchJson(patchId) {
  return (await fetchCatalogPatchEntry(patchId)).doc;
}
