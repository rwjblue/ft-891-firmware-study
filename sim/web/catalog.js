/**
 * Curated catalog of open-source Yaesu FT-891 firmware mods and
 * Recommended Pack presets spanning fventuri/891flash and rwjblue/ft-891-patches.
 *
 * Clean-room MIT metadata. 891flash patches are fetched
 * directly from GitHub Raw on the rwjblue/combined-fixes branch in the user's browser;
 * rwjblue/ft-891-patches public-mode JSONs (zero stock expect bytes) are
 * bundled under ./patches/.
 */

export const FLASH_891_REF = "rwjblue/combined-fixes";
export const FLASH_891_COMMIT = FLASH_891_REF;
export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/rwjblue/891flash/refs/heads/${FLASH_891_REF}/patches`;
export const FLASH_891_TREE_BASE = `https://github.com/rwjblue/891flash/tree/${FLASH_891_REF}`;
export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/main";

export const PATCH_CATALOG = Object.freeze([
  // ── fventuri/891flash (including simulator-only fork fixes) ───────────────────────
  {
    id: "voltmeter",
    bitIndex: 0,
    addedDate: "2026-09-12",
    name: "Live Supply Voltage",
    shortName: "Voltmeter",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/voltmeter`,
    boards: ["Main", "Panel"],
    status: "bench",
    statusLabel: "Radio Tested",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Adds RM8; CAT",
    painPoint: "The FT-891 has no always-on battery voltage display — portable and POTA operators have to dig through menus or wire up an external meter.",
    solution: "Shows live DC supply voltage (e.g. 13.8V) in the top-right corner of the screen on RX and TX, plus adds a new RM8; CAT command.",
    gesture: "Always visible top-right; try dragging the Battery Voltage slider or querying RM8;.",
    demoId: "volt-sag",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_voltmeter.patch.json` },
  },
  {
    id: "bandupdown",
    bitIndex: 1,
    addedDate: "2026-11-24",
    name: "One-Press Band Up / Down",
    shortName: "Band Up/Down",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/bandupdown`,
    boards: ["Main"],
    status: "bench",
    statusLabel: "Radio Tested",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · TX-safe band stepping",
    painPoint: "Pressing [BAND] opens a popup where you have to spin MULTI and confirm just to hop up or down a band.",
    solution: "TS-480-style instant band changes: tap [BAND] to step up, or hold [FAST] + [BAND] to step down — automatically blocked while transmitting.",
    gesture: "Tap [BAND/MODE] to step 40m → 30m → 20m; hold [FAST] + [BAND/MODE] to step down.",
    demoId: "band-up",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_bandupdown.patch.json` },
  },
  {
    id: "quickdial_fine",
    bitIndex: 2,
    addedDate: "2026-11-16",
    name: "Fine Quick-Dial Steps",
    shortName: "Fine Quick Dial",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/quickdial`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Sim Only",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · Full CAT EX1401 support",
    painPoint: "Stock Quick Dial jumps in huge 50 / 100 / 500 kHz leaps — far too coarse for sweeping CW or SSB sub-bands.",
    solution: "Adds 1 / 5 / 10 kHz steps alongside 50 / 100 / 500 kHz in Menu 14-01 (default 10 kHz) with full CAT support.",
    gesture: "Open Menu 14-01 QUICK DIAL or query EX1401; in the CAT console.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_quickdial_fine.patch.json` },
  },
  {
    id: "waitdefer",
    bitIndex: 3,
    addedDate: "2026-11-17",
    name: "FC-50 WAIT Defer",
    shortName: "WAIT Defer (opt-in)",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/waitdefer`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Sim Only",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Fork fix for upstream #6 · not bench-tested",
    requires: [],
    conflicts: [],
    footprint: "Main · Inert if no FC-50 attached",
    painPoint: "With an FC-50 antenna tuner connected, the WAIT banner covers the main frequency digits the entire time you spin the dial.",
    solution: "The upstream timer bug can permanently hide WAIT. This simulator uses the fork’s encoder fix; it is excluded from presets pending bench tests.",
    gesture: "Demo 8 compares tuner behavior. WAIT Defer is opt-in for diagnosis only.",
    demoId: "fc50-waitdefer",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_waitdefer.patch.json` },
  },
  {
    id: "modekeys",
    bitIndex: 4,
    addedDate: "2026-11-29",
    name: "Per-Mode Soft Keys",
    shortName: "Per-Mode Soft Keys",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/modekeys`,
    boards: ["Main"],
    status: "bench",
    statusLabel: "Radio Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Alternative to 2-Page Soft Keys",
    requires: [],
    conflicts: ["softkey-pages"],
    footprint: "Main · 4 mode sets saved across power-off",
    painPoint: "Stock [A]/[B]/[C] soft keys are shared across all modes, so CW controls like speed and zero-beat crowd out SSB or digital shortcuts.",
    solution: "Keeps separate [A]/[B]/[C] assignments for SSB, CW, DATA/RTTY, and FM/AM — switching automatically whenever you change mode.",
    gesture: "Change modes (SSB ↔ CW ↔ DATA) and assign [A]/[B]/[C] normally for each mode.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json` },
  },
  {
    id: "ifshift_preserve",
    bitIndex: 5,
    addedDate: "2026-11-27",
    name: "IF-SHIFT / WIDTH Preserve",
    shortName: "IF-SHIFT Preserve",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/ifshift`,
    boards: ["Main"],
    status: "bench",
    statusLabel: "Radio Tested",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Covered by Per-Band Filters in Recommended Pack",
    requires: [],
    conflicts: ["band-filters"],
    footprint: "Main · SSB filter persistence",
    painPoint: "Changing bands resets your SSB IF SHIFT and IF WIDTH back to factory defaults.",
    solution: "Keeps your SSB IF SHIFT and IF WIDTH intact across front-panel band changes and CAT band commands.",
    gesture: "Adjust SFT or WDH, hop to another band, and return — your filter stays put.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_ifshift_preserve.patch.json` },
  },
  {
    id: "scope",
    bitIndex: 6,
    addedDate: "2026-12-08",
    name: "Live ±24 kHz Panadapter (DSP-FFT)",
    shortName: "DSP-FFT Panadapter",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/scope`,
    boards: ["Main", "DSP"],
    status: "untested",
    statusLabel: "Not bench-tested",
    category: "Panadapter",
    simulatable: false,
    inRecommended: false,
    recommendedNote: "Fork relocation for upstream #7 · excluded from presets",
    requires: [],
    conflicts: [],
    footprint: "Main + DSP · 512-bin spectrum over USB (~5–6 fps)",
    painPoint: "Stock FT-891 has no live waterfall or spectrum output over its USB CAT cable.",
    solution: "Adds a live 1024-point FFT inside the radio’s DSP (with built-in 3 kHz comb-noise cleanup) and a polled USB CAT protocol (ZS301; arm, ZS7; fetch 520-byte frame, ZS300; disarm) for PC-side ±24 kHz panadapter apps.",
    gesture: "DSP is not simulated here. The relocation off live MAIN RAM still needs bench verification.",
    hardwareWarning: "Untested fork relocation (#7) — not bench- or simulator-verified.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_scope.patch.json` },
  },

  // ── rwjblue/ft-891-patches (clean-room C/asm, simulator-tested) ───────────
  {
    id: "key-bus",
    bitIndex: 7,
    addedDate: "2026-12-10",
    name: "[F]-Shift Layer & Shared Key Bus",
    shortName: "[F]-Shift Layer",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/key-bus/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · Base layer for front-panel shortcuts",
    painPoint: "Holding [F] opens the Menu after just 1 second, leaving no room for button combos or on-screen shortcut hints.",
    solution: "Turns [F] into a comfortable shift key: quick tap still opens F-LIST, holding 0.25–2.0 s previews your shortcuts on screen, and holding 2.0 s opens the Menu.",
    gesture: "Hold [F] briefly to peek at your Shift labels; let go to cancel without opening F-LIST.",
    demoId: "shift-preview",
    source: { type: "local", url: "./patches/key-bus.patch.json" },
  },
  {
    id: "menu-favorites",
    bitIndex: 8,
    addedDate: "2026-12-10",
    name: "3 Programmable Menu Favorites",
    shortName: "Menu Favorites",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/menu-favorites/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves 3 custom slots across power-off",
    painPoint: "Frequently changed deep settings (Keyer Type, TX Power, SSB BFO) force you to scroll through 159 menu items every time.",
    solution: "Adds 3 on-radio programmable shortcuts on [F]+[A]/[B]/[C] that jump straight to any Menu item or F-LIST action, with unique 3-letter inverted labels while [F] is held.",
    gesture: "Hold [F] to preview KEY / PWR / BFO, then tap [A], [B], or [C] to jump right there.",
    demoId: "shift-preview",
    source: { type: "local", url: "./patches/menu-favorites.patch.json" },
  },
  {
    id: "idle-multi",
    bitIndex: 9,
    addedDate: "2026-12-10",
    name: "Two-Dial MULTI Knob (Live Power)",
    shortName: "Live Power MULTI",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/idle-multi/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves both dials across power-off",
    painPoint: "The big MULTI knob often sits idle on the main screen, and dialing RF power up or down mid-QSO pulls you out into the Menu.",
    solution: "Gives MULTI two on-radio programmable jobs: an idle fallback (default IF Width) and an always-ready [F]+turn dial (default HF SSB Power) with a live on-screen readout.",
    gesture: "Hold [F] (shows MLT:HF SSB PWR) and turn MULTI to adjust TX power live on screen.",
    demoId: "multi-power",
    source: { type: "local", url: "./patches/idle-multi.patch.json" },
  },
  {
    id: "dual-tx-meter",
    bitIndex: 10,
    addedDate: "2026-12-10",
    name: "Simultaneous Dual TX Meters",
    shortName: "Dual TX Meters",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/dual-tx-meter/README.md`,
    boards: ["Main", "Panel"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Works alongside Voltmeter",
    painPoint: "Stock FT-891 only displays one transmit meter at a time — you can’t watch Power Output and SWR (or ALC and Power) together.",
    solution: "Automatically adds a second live bar meter while transmitting (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, ID+PO) and restores VFO-B or Clarifier the moment you unkey.",
    gesture: "Key PTT TX to watch SWR appear right beneath PO; drag the FWD/REV sliders to test.",
    demoId: "dual-tx",
    source: { type: "local", url: "./patches/dual-tx-meter.patch.json" },
  },
  {
    id: "band-filters",
    bitIndex: 11,
    addedDate: "2026-12-11",
    name: "Per-Band Filter & DSP Memory",
    shortName: "Per-Band Filters",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/band-filters/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: ["ifshift_preserve"],
    footprint: "Main · Tiny 2-byte fix · Works on all 6 modes",
    painPoint: "Changing bands or pressing [A/B] wipes your IF Width, Shift, DNR, Contour, Notch, CW APF, and Clarifier — even though the radio already saved them per band.",
    solution: "Stops the radio from resetting saved filters on band changes and VFO swaps, preserving your receive setup per band across SSB, CW, RTTY, DATA, AM, and FM.",
    gesture: "Set your filters or DNR on 40m, change bands, and come back — everything returns intact.",
    source: { type: "local", url: "./patches/band-filters.patch.json" },
  },
  {
    id: "softkey-pages",
    bitIndex: 12,
    addedDate: "2026-12-10",
    name: "Two-Page [A]/[B]/[C] Soft Keys",
    shortName: "2-Page Soft Keys",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/softkey-pages/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    recommendedNote: "Swappable with Per-Mode Soft Keys",
    requires: ["key-bus"],
    conflicts: ["modekeys"],
    footprint: "Main · Saves both pages across power-off",
    painPoint: "Three front-panel soft keys fill up fast when you want quick access to tuning, filters, DNR, monitor, split, and narrow.",
    solution: "Doubles [A]/[B]/[C] from 3 to 6 customizable keys flipped anytime with [F]+[CLAR] (showing PG2/PG1 preview), while leaving plain [CLAR] untouched.",
    gesture: "Hold [F] (shows PG2 above CLAR) and tap [CLAR] to flip to Page 2 (WDH / DNR / MON).",
    demoId: "softkey-flip",
    source: { type: "local", url: "./patches/softkey-pages.patch.json" },
  },
  {
    id: "profiles",
    bitIndex: 13,
    addedDate: "2026-12-11",
    name: "Operating Profiles (P1:SSB / P2:CW / P3:FT8 / P4:USR)",
    shortName: "Operating Profiles",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/profiles/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · 4 user-recordable slots saved across power-off",
    painPoint: "Switching between SSB voice, CW, and FT8/digital requires digging through a dozen menus for TX power, audio routing, PTT select, keyer, and EQ.",
    solution: "Adds 4 on-radio user-recordable profiles (P1:SSB, P2:CW, P3:FT8, P4:USR) that save and restore power, mode, audio/PTT routing, keyer, and EQ together while protecting calibration & CAT settings.",
    gesture: "Press [F]+[QMB] to open the profile bar, turn MULTI to pick P1–P4, long-hold MULTI (~1 s) to save, or short-tap MULTI to load.",
    demoId: "profiles",
    source: { type: "local", url: "./patches/profiles.patch.json" },
  },
  {
    id: "data-wide-default",
    bitIndex: 14,
    addedDate: "2026-12-11",
    name: "DATA Mode 3000 Hz Default Width",
    shortName: "DATA 3 kHz Default",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/data-wide-default/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · 4 single-byte defaults · 0 B cave/RAM/FRAM",
    painPoint: "Stock DATA-U and DATA-L default to a narrow 500 Hz IF filter, chopping off FT8/JS8/VARA waterfalls every time you switch into DATA mode or reset filters.",
    solution: "Changes the DATA-U / DATA-L normal default IF filter width from 500 Hz to 3000 Hz while keeping NAR narrow mode at stock 300 Hz and preserving full 50–3000 Hz manual WDH control.",
    gesture: "Switch to DATA-U (e.g. MD0C; in CAT) — Stock settles at 500 Hz while Patched opens straight to 3000 Hz.",
    source: { type: "local", url: "./patches/data-wide-default.patch.json" },
  },
  {
    id: "quick-tune",
    bitIndex: 15,
    addedDate: "2026-12-11",
    name: "One-Button 5 W CW Quick Tune",
    shortName: "5 W Quick Tune",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/quick-tune/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · 5 W CW carrier · 10 s auto-stop · 0 V DC coax",
    painPoint: "Tuning a manual or non-Yaesu auto-tuner requires switching mode to CW/AM, dropping power to 5 W, switching the meter to SWR, keying up, and undoing every step afterwards.",
    solution: "Press [F]+[A/B] (the single VFO-swap key) in the simulator to key a simulated 5 W CW tune carrier with live SWR (plus PO when Dual TX Meters is also enabled), a 10 s tune-request timeout, zero FRAM writes, and simulated 0 V DC coax bias.",
    gesture: "Simulator only (DO NOT TRY ON RADIO yet): hold [F] and tap [A/B]; tap a key or spin VFO to stop.",
    hardwareWarning: "DO NOT TRY ON RADIO yet — hardware TX tests are blocked in docs/bench-playbook.md pending RF-spike verification (#43).",
    demoId: "quick-tune",
    source: { type: "local", url: "./patches/quick-tune.patch.json" },
  },
  {
    id: "atas-tune",
    bitIndex: 16,
    addedDate: "2026-12-11",
    name: "Smart ATAS-120A Tuning (40 m Soft-Landing)",
    shortName: "Smart ATAS Tune",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/atas-tune/README.md`,
    boards: ["Main"],
    status: "cpu",
    statusLabel: "Simulator Tested",
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · < 2.8:1 capture · pulsed 40 m landing · 2 B FRAM",
    painPoint: "Stock ATAS-120A tuning runs full-speed past the sharp 40 m SWR valley (overshooting to 3:1) and blows past marginal ~2.2:1 ground planes into a 2-minute runaway cycle.",
    solution: "Widens coarse capture to < 2.8:1, brakes immediately, crawls in band-aware pulsed micro-steps (20 ms on 40 m / 40 ms on 30 m–6 m) with 1-tap reverse step-back, and lets you cycle a FRAM-saved SWR target on [F]+[V/M] (1.5 / 1.8 / 2.0 / MIN / 1.3:1) with stock overcurrent safety untouched (requires 16-15 TUNER SELECT = ATAS).",
    gesture: "Hold [F] and tap [V/M] to cycle the ATAS SWR target (1.5 / 1.8 / 2.0 / MIN / 1.3:1) with a live operating-screen banner.",
    demoId: "atas-tune",
    source: { type: "local", url: "./patches/atas-tune.patch.json" },
  },
]);

export const PATCH_BY_ID = Object.freeze(
  Object.fromEntries(PATCH_CATALOG.map((p) => [p.id, p]))
);

export const DISTRIBUTION_PRESETS = Object.freeze([
  {
    id: "recommended",
    presetCode: 1,
    name: "Simulator preset (2-page soft keys)",
    shortLabel: "Simulator: two pages",
    badge: "Simulator preset",
    description: "Switch between two sets of soft keys manually. Includes simulator-only tests and Quick Tune; do not try Quick Tune on a radio.",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ],
  },
  {
    id: "recommended-modekeys",
    presetCode: 2,
    name: "Simulator preset (per-mode soft keys)",
    shortLabel: "Simulator: per mode",
    badge: "Simulator preset",
    description: "Change soft keys automatically with the operating mode. Includes Quick Tune; do not try Quick Tune on a radio.",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "modekeys",
      "key-bus",
      "menu-favorites",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ],
  },
  {
    id: "franco-proven",
    presetCode: 3,
    name: "Individually radio-tested mods",
    shortLabel: "Radio-tested mods",
    badge: "Tested individually",
    description: "Each mod was tested on a radio. That does not verify the combination.",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "modekeys",
      "ifshift_preserve",
    ],
  },
  {
    id: "rwjblue-suite",
    presetCode: 4,
    name: "Bundled simulator mods",
    shortLabel: "Simulator: bundled mods",
    badge: "Bundled patches",
    description: "These patch files come with the site. Includes Quick Tune; do not try Quick Tune on a radio.",
    patchIds: [
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "profiles",
      "quick-tune",
      "atas-tune",
      "dual-tx-meter",
      "band-filters",
      "data-wide-default",
    ],
  },
]);

/**
 * Toggle a patch in a selection Set while enforcing dependencies (`requires`)
 * and mutually exclusive pairs (`conflicts`).
 * Returns { nextIds: Set<string>, notes: string[] }.
 */
export function togglePatchSelection(
  currentIds,
  toggleId,
  enable,
  { includeNonSimulatable = false } = {}
) {
  const next = new Set(currentIds);
  const notes = [];
  const item = PATCH_BY_ID[toggleId];
  if (!item || (!includeNonSimulatable && !item.simulatable)) {
    return { nextIds: next, notes };
  }

  if (enable) {
    next.add(toggleId);
    for (const req of item.requires) {
      if (!next.has(req)) {
        next.add(req);
        notes.push(`Also enabled required ${PATCH_BY_ID[req]?.shortName || req}`);
      }
    }
    for (const conf of item.conflicts) {
      if (next.has(conf)) {
        next.delete(conf);
        notes.push(`Swapped out ${PATCH_BY_ID[conf]?.shortName || conf}`);
      }
    }
  } else {
    next.delete(toggleId);
    for (const other of PATCH_CATALOG) {
      if (next.has(other.id) && other.requires.includes(toggleId)) {
        next.delete(other.id);
        notes.push(`Also disabled ${other.shortName} (requires ${item.shortName})`);
      }
    }
  }

  return { nextIds: next, notes };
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

// Mods and Flash must agree on a complete selection. The simulator has a
// separate fallback preset and may intentionally omit unsupported mods.
export function parseCatalogSelection(search) {
  const params = new URLSearchParams(search);
  const mods = params.getAll("mods");
  const presets = params.getAll("preset");
  if (!mods.length && !presets.length) return null;
  const invalid = mods.length + presets.length !== 1 ||
    (mods.length && mods[0].split(",").some((id) => !Object.hasOwn(PATCH_BY_ID, id.trim())));
  const resolved = !invalid && resolveSelectionFromQuery(search, { includeNonSimulatable: true });
  if (!resolved || !resolved.hasExplicitSelection) {
    return { patchIds: new Set(), error: "This link has an unknown or ambiguous selection. Choose mods or a preset to continue." };
  }
  return { ...resolved, note: mods.length ? resolved.changes : resolved.note };
}

export function catalogSelectionQuery(ids, embed = null) {
  const ordered = canonicalOrderPatchIds(ids, { includeNonSimulatable: true });
  const params = new URLSearchParams(ordered.length ? { mods: ordered.join(",") } : { preset: "stock" });
  if (embed !== null) params.set("embed", embed ? "1" : "0");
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
export function resolveSelectionFromQuery(
  search = "",
  { includeNonSimulatable = false } = {}
) {
  const params = new URLSearchParams(search || "");
  const viewParam = (params.get("view") || "").trim().toLowerCase();
  const themeParam = (params.get("theme") || "").trim().toLowerCase();
  const demoParam = (params.get("demo") || "").trim().toLowerCase();
  const view = VALID_VIEWS.has(viewParam) ? viewParam : null;
  const theme = VALID_THEMES.has(themeParam) ? themeParam : null;
  const demo = VALID_DEMOS.has(demoParam) ? demoParam : null;

  const modsParam = (params.get("mods") || "").trim();
  if (modsParam) {
    const requested = modsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    let nextIds = new Set();
    const notes = [];
    let matchedCount = 0;
    for (const rawId of requested) {
      const entry = PATCH_BY_ID[rawId];
      if (!Object.hasOwn(PATCH_BY_ID, rawId) || (!includeNonSimulatable && !entry.simulatable)) continue;
      matchedCount += 1;
      const res = togglePatchSelection(nextIds, rawId, true, {
        includeNonSimulatable,
      });
      nextIds = res.nextIds;
      notes.push(...res.notes);
    }
    if (matchedCount > 0) {
      const names = canonicalOrderPatchIds(nextIds, {
        includeNonSimulatable,
      }).map((id) => PATCH_BY_ID[id]?.shortName || id);
      const summary = `Selected ${names.join(" + ")} from link.`;
      return {
        patchIds: nextIds,
        view,
        theme,
        demo,
        changes: notes.join(" · "),
        note: notes.length > 0 ? `${summary} (${notes.join(" · ")})` : summary,
        hasExplicitSelection: true,
      };
    }
  }

  const presetParam = (params.get("preset") || "").trim().toLowerCase();
  if (presetParam === "stock" || presetParam === "none") {
    return {
      patchIds: new Set(),
      view,
      theme,
      demo,
      note: "Selected Stock Only from link.",
      hasExplicitSelection: true,
    };
  }
  if (presetParam) {
    const preset = DISTRIBUTION_PRESETS.find((p) => p.id.toLowerCase() === presetParam);
    if (preset) {
      return {
        patchIds: new Set(preset.patchIds),
        view,
        theme,
        demo,
        note: `Selected ${preset.name} from link.`,
        hasExplicitSelection: true,
      };
    }
  }

  return {
    patchIds: new Set(DISTRIBUTION_PRESETS[0].patchIds),
    view,
    theme,
    demo,
    note: "",
    hasExplicitSelection: false,
  };
}

export const MOD_CATEGORY_ORDER = Object.freeze([
  "Display & Metering",
  "Front-Panel Controls",
  "Tuning & Filters",
  "Panadapter",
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

const patchEntryCache = new Map();

/**
 * Fetch and cache a catalog patch JSON object along with its exact raw
 * response bytes (so provenance manifests hash the original file bytes).
 */
export async function fetchCatalogPatchEntry(patchId) {
  const entry = PATCH_BY_ID[patchId];
  if (!entry || !entry.source) {
    throw new Error(`Unknown catalog patch: ${patchId}`);
  }
  if (patchEntryCache.has(patchId)) {
    return patchEntryCache.get(patchId);
  }
  const resp = await fetch(entry.source.url, { cache: "no-cache" });
  if (!resp.ok) {
    throw new Error(
      `Failed to fetch ${entry.shortName} (${entry.source.type === "remote" ? "from GitHub" : "local"}): HTTP ${resp.status}`
    );
  }
  const rawBytes = new Uint8Array(await resp.arrayBuffer());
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
