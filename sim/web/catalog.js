/**
 * Curated catalog of open-source Yaesu FT-891 firmware mods and
 * Recommended Pack presets spanning fventuri/891flash and rwjblue/ft-891-patches.
 *
 * Clean-room MIT metadata. 891flash patches are fetched
 * from an immutable rwjblue/891flash commit in the user's browser;
 * rwjblue/ft-891-patches public-mode JSONs (zero stock expect bytes) are
 * bundled under ./patches/.
 */

import { operatorEvidence } from "./patch_evidence.js";
import { sha256Hex } from "./sha256.js";

export const FLASH_891_REF = "76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a";
export const FLASH_891_COMMIT = FLASH_891_REF;
export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/rwjblue/891flash/${FLASH_891_REF}/patches`;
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
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Adds RM8; CAT",
    summary: "Shows DC supply voltage in the upper right on receive and transmit.",
    stock: "Supply voltage isn’t continuously visible on the operating screen.",
    solution: "The display shows the supply voltage, for example 13.8 V. The RM8; CAT command returns the same reading.",
    gesture: "In the simulator, move the Battery Voltage slider and watch the readout.",
    demoId: "volt-sag",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_voltmeter.patch.json`,
      sha256: "a00d6ea01db681387289392b431cc6f679bbafa2241b7311e92fbb76ce388929",
    },
  },
  {
    id: "bandupdown",
    bitIndex: 1,
    addedDate: "2026-11-24",
    name: "One-Press Band Up / Down",
    shortName: "Band Up/Down",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/bandupdown`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · One-press band stepping",
    summary: "Tap [BAND/MODE] to step up, or hold [FAST] and tap it to step down. Hold [BAND/MODE] alone for MODE SELECT.",
    stock: "Tap [BAND/MODE] and turn the main dial to choose a band. Hold the key to choose a mode.",
    solution: "Version 1.1 restores the stock long press. Both band shortcuts are disabled while transmitting.",
    gesture: "Hold [BAND/MODE] for about a second. Release without changing bands, then turn the main dial to select a mode.",
    demoId: "band-up",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_bandupdown.patch.json`,
      sha256: "6bb37a85a868e4bf6236e324de492b3e61719b1eb5426984f628e36ba7198aec",
    },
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
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · Full CAT EX1401 support",
    summary: "Adds 1, 5 and 10 kHz steps to Quick Dial.",
    stock: "Menu 14-01 offers 50, 100 and 500 kHz steps.",
    solution: "The three smaller steps join the original choices. The default is 10 kHz.",
    gesture: "Open Menu 14-01 QUICK DIAL or query EX1401; in the CAT console.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_quickdial_fine.patch.json`,
      sha256: "e29da754790473c44126552c91286f0bf3e726559fe42365145a6ba690ed565a",
    },
  },
  {
    id: "waitdefer",
    bitIndex: 3,
    addedDate: "2026-11-17",
    name: "Delayed FC-50 WAIT message",
    shortName: "WAIT Defer (opt-in)",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/waitdefer`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Fork fix for upstream #6 · not bench-tested",
    requires: [],
    conflicts: [],
    footprint: "Main · Inert if no FC-50 attached",
    summary: "Keeps the frequency visible while you tune with an FC-50 connected.",
    stock: "The FC-50 WAIT message can cover the frequency as you turn the dial.",
    solution: "Delays WAIT while the dial moves. A missing WAIT message does not mean the tuner is ready.",
    gesture: "Use the simulator’s FC-50 demo to compare the delay. This diagnostic mod isn’t in a preset.",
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
    addedDate: "2026-11-29",
    name: "Per-Mode Soft Keys",
    shortName: "Per-Mode Soft Keys",
    author: "Franco Venturi (K4VZ)",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/modekeys`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Alternative to 2-Page Soft Keys",
    requires: [],
    conflicts: ["softkey-pages"],
    footprint: "Main · 4 mode sets saved across power-off",
    summary: "Switches the three soft keys automatically when you change modes.",
    stock: "The same [A], [B] and [C] assignments apply to every mode.",
    solution: "SSB, CW, DATA/RTTY and FM/AM each get their own set of assignments.",
    gesture: "Change modes (SSB ↔ CW ↔ DATA) and assign [A]/[B]/[C] normally for each mode.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json`,
      sha256: "9022dd356db94a89a3f5262aec332da8c115b346105c98ff1df569bb739f426a",
    },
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
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    supersededBy: "band-filters",
    supersessionReason: "It also remembers DSP and Clarifier settings.",
    requires: [],
    conflicts: ["band-filters"],
    footprint: "Main · SSB filter persistence",
    summary: "Keeps SSB IF shift and width when you change bands.",
    stock: "Changing bands can reset SSB IF shift and width to their defaults.",
    solution: "Your settings survive band changes made from the panel or over CAT.",
    gesture: "Adjust SFT or WDH, hop to another band, and return — your filter stays put.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_ifshift_preserve.patch.json`,
      sha256: "5e6d9d05387e912052522401e7650a08fc1a7ab97d21f1b409bc7a21c2739038",
    },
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
    category: "Panadapter",
    simulatable: false,
    inRecommended: false,
    recommendedNote: "Fork relocation for upstream #7 · excluded from presets",
    requires: [],
    conflicts: [],
    footprint: "Main + DSP · 512-bin spectrum over USB (~5–6 fps)",
    summary: "Sends a ±24 kHz spectrum over USB to a PC app, not to the radio display.",
    stock: "The USB CAT connection does not provide a live spectrum.",
    solution: "A PC app polls a 1024-point FFT from the DSP over CAT. The example is an illustration, not a measurement.",
    gesture: "This mod affects MAIN and DSP. The simulator cannot run it.",
    hardwareWarning: "Untested fork relocation (#7) — not bench- or simulator-verified.",
    source: {
      type: "remote",
      url: `${FLASH_891_RAW_BASE}/ft891_scope.patch.json`,
      sha256: "d3cf30e08302a36b897b13a05209b2b19b15077a1ac0302317909ff47fcec816",
    },
  },

  // ── rwjblue/ft-891-patches (clean-room C/asm, simulator-tested) ───────────
  {
    id: "key-bus",
    bitIndex: 7,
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
    requires: [],
    conflicts: [],
    footprint: "Main · Base layer for front-panel shortcuts",
    summary: "Hold [F] to see and use shortcuts added by other mods.",
    stock: "Holding [F] for about a second opens the numbered menu.",
    solution: "A tap opens F-LIST. Holding for a quarter second shows shortcut labels; two seconds opens the menu.",
    gesture: "Release [F] during the preview to cancel.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/key-bus.patch.json",
      sha256: "fd7bb1a4a6a37c45da12d8768e08f1c485ecd70d87763c18ca46b0c248414d71",
    },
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
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves 3 custom slots across power-off",
    summary: "Assign three menu items or F-LIST actions to [F] plus [A], [B] or [C].",
    stock: "To change a setting, find it in the menu or function list.",
    solution: "On RX, edit KEYER TYPE (04-01), global SSB BFO (11-07), or any HF or 50 MHz power setting (16-01 through 16-06) directly. Power follows the named setting, not the current band or mode. Other numbered favorites open highlighted, not editing.",
    gesture: "Try [F]+[A], [B] or [C] with the defaults. Release [F], check the name and value, then turn MULTI. Each change saves. Push to dismiss or wait about 3 seconds.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/menu-favorites.patch.json",
      sha256: "bd16bef6ac0d34edc7811b52244eceb018cb5a0b49e2e72b3953a9365f523a98",
    },
  },
  {
    id: "idle-multi",
    bitIndex: 9,
    addedDate: "2026-12-10",
    name: "Programmable MULTI knob",
    shortName: "Idle MULTI",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/idle-multi/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · Saves both dials across power-off",
    summary: "On receive, assign CW speed, width, power or another setting to idle MULTI or [F] + turn.",
    stock: "When MULTI has no job, turning it does nothing. A focused adjustable key still takes priority over the idle dial.",
    solution: "Idle MULTI defaults to WIDTH (enable it separately). [F] + turn defaults to HF SSB power. Both defer to stock during transmit.",
    gesture: "For CW speed, activate SPEED, then tap [F] to return to the grid. With an adjustable function or editable Menu row highlighted, hold MULTI for 1 second to bind idle, or hold [F] and promptly push MULTI to bind shifted. Check MLT: before turning with [F].",
    demoId: "multi-power",
    source: {
      type: "local",
      url: "./patches/idle-multi.patch.json",
      sha256: "223b4bd434d7225c84cd39fc4f16ac1a6037e77f16b9b918a03b7f2dc2a4ebe1",
    },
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
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main + Panel · Works alongside Voltmeter",
    summary: "See output power and SWR at the same time while transmitting.",
    stock: "You can watch one transmit meter at a time.",
    solution: "A second bar appears during transmit. Pairings include PO and SWR, ALC and PO, COMP and ALC, or ID and PO. VFO-B or Clarifier returns on receive.",
    gesture: "In the simulator, select PO, press PTT and move the forward and reflected power sliders.",
    demoId: "dual-tx",
    source: {
      type: "local",
      url: "./patches/dual-tx-meter.patch.json",
      sha256: "c26f9c1bef8e71dfff993b7b6d104a7c0a1a85fc8db01cc75b0f4dcce976ded7",
    },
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
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: ["ifshift_preserve"],
    footprint: "Main · 2-byte change targeting all six modes",
    summary: "Recalls receive filters and DSP settings by band when you switch bands or VFOs.",
    stock: "A band change or VFO swap can reset filter and noise reduction settings.",
    solution: "Recalls the saved settings for the band, including width, shift and DNR.",
    gesture: "In the simulator, set DNR on 40 m, change bands and return to 40 m.",
    source: {
      type: "local",
      url: "./patches/band-filters.patch.json",
      sha256: "057fd662e90eb6326e093ca67d54d000216fa7c391e80791fb093dd540141da2",
    },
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
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    recommendedNote: "Swappable with Per-Mode Soft Keys",
    requires: ["key-bus"],
    conflicts: ["modekeys"],
    footprint: "Main · Saves both pages across power-off",
    summary: "Give each page its own [A], [B] and [C] Menu or F-LIST shortcuts. Switch with [F] + [CLAR].",
    stock: "The three soft keys below the display have one set of assignments.",
    solution: "P1/P2 shows the current page in a free RX slot. A tap recalls a numbered row. With Menu Favorites, adjust keyer type, global SSB BFO or any of the six power settings directly. Plain [CLAR] stays stock.",
    gesture: "Hold [F] to preview PG2 or PG1. In Menu browse, tap a key, check the page and tap it again to save. Hold a key in F-LIST to replace it.",
    demoId: "softkey-flip",
    source: {
      type: "local",
      url: "./patches/softkey-pages.patch.json",
      sha256: "9c0e1260a1ae398b61eec5c75829831c9c96ef7e04d62c257ccb18cca5eeacb5",
    },
  },
  {
    id: "profiles",
    bitIndex: 13,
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
    summary: "Save four setups of your own and recall them with [F] + [QMB].",
    stock: "Power, mode, audio routing, PTT, keyer and EQ settings are adjusted separately.",
    solution: "Recall them together. The four slots start empty; the SSB, CW, FT8 and USR labels aren’t presets.",
    gesture: "Press [F]+[QMB] to open the profile bar, turn MULTI to pick P1–P4, long-hold MULTI (~1 s) to save, or short-tap MULTI to load.",
    demoId: "profiles",
    source: {
      type: "local",
      url: "./patches/profiles.patch.json",
      sha256: "209abd84665ba8c71029cb2de1fefc58c69e191aeeac36eb431dc383605e787f",
    },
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
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · 4 single-byte defaults · 0 B cave/RAM/FRAM",
    summary: "Starts DATA-U and DATA-L at 3 kHz instead of 500 Hz.",
    stock: "Normal DATA width defaults to 500 Hz. Narrow mode defaults to 300 Hz.",
    solution: "Normal width defaults to 3000 Hz. Narrow mode stays at 300 Hz and manual width still spans 50–3000 Hz.",
    gesture: "Switch to DATA-U in the simulator and compare WDH on the two displays.",
    source: {
      type: "local",
      url: "./patches/data-wide-default.patch.json",
      sha256: "cc31a1bc1333764c45a2356549e58912b9266f42e7fec732473e905b5bef639d",
    },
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
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · 5 W CW carrier · 10 s auto-stop · 0 V DC coax",
    summary: "In the simulator, [F] + [A/B] starts a 5 W CW carrier and shows SWR.",
    stock: "There is no [F] + [A/B] shortcut for a low-power tuning carrier.",
    solution: "The simulated tune request times out after 10 seconds. The 5 W setting does not establish peak RF power on hardware.",
    gesture: "Simulator only: hold [F] and tap the single [A/B] VFO-swap key. Tap a key or turn the VFO to stop.",
    hardwareWarning: "Simulator only. Do not install firmware with Quick Tune on a radio. Peak RF power hasn’t been verified (#43).",
    demoId: "quick-tune",
    source: {
      type: "local",
      url: "./patches/quick-tune.patch.json",
      sha256: "f751de0d594212f2d48d57eb24db52f2bb9650a31dc404dc5d5ff025818f369b",
    },
  },
  {
    id: "atas-tune",
    bitIndex: 16,
    addedDate: "2026-12-11",
    name: "ATAS-120A tuning",
    shortName: "Smart ATAS Tune",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/atas-tune/README.md`,
    boards: ["Main"],
    category: "Front-Panel Controls",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · < 2.8:1 capture · pulsed 40 m landing · 2 B FRAM",
    summary: "Slows the ATAS-120A near a match and lets you choose the target SWR.",
    stock: "In the simulator, the antenna can run past a narrow SWR minimum on 40 m.",
    solution: "The motor slows to short pulses near a match and can step back. The radio saves your SWR target.",
    gesture: "Set Menu 16-15 TUNER SELECT to ATAS in the simulator. Hold [F] and tap [V/M] to cycle targets.",
    demoId: "atas-tune",
    source: {
      type: "local",
      url: "./patches/atas-tune.patch.json",
      sha256: "8e761983271f700e3b5455f5d60265830415984c66e5806da60ab964f7cb6721",
    },
  },
].map((mod) => ({ ...mod, ...operatorEvidence(mod.id, mod.source.sha256) })));

export const PATCH_BY_ID = Object.freeze(
  Object.fromEntries(PATCH_CATALOG.map((p) => [p.id, p]))
);

// Discovery is narrower than identity: codes, old links and receipts always
// resolve against the full catalog, including every original bit and pin.
export function isDiscoverable(mod) {
  return mod.supersededBy === undefined;
}

for (const mod of PATCH_CATALOG) {
  if (isDiscoverable(mod)) continue;
  const target = PATCH_BY_ID[mod.supersededBy];
  if (typeof mod.supersededBy !== "string" || !Object.hasOwn(PATCH_BY_ID, mod.supersededBy) || !isDiscoverable(target) ||
      !mod.supersessionReason?.trim()) {
    throw new Error(`Invalid supersession for ${mod.id}`);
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
    presetCode: 5,
    name: "Individually radio-tested mods",
    shortLabel: "Radio-tested mods",
    badge: "Tested individually",
    description: "Upstream tested these files individually. That does not verify the combination.",
    patchIds: [
      "voltmeter",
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

// Hide a historical pack as a unit. Never change its recipe to make it current.
export const ACTIVE_PRESETS = Object.freeze(DISTRIBUTION_PRESETS.filter(preset =>
  preset.patchIds.every(id => isDiscoverable(PATCH_BY_ID[id]))
));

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

export function catalogSelectionQuery(ids) {
  const ordered = canonicalOrderPatchIds(ids, { includeNonSimulatable: true });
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
    patchIds: new Set(ACTIVE_PRESETS[0].patchIds),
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

export class PatchIntegrityError extends Error {
  constructor(message) {
    super(`${message}. When no write is in progress, reload the page and prepare again. Don’t clear site data or backups.`);
  }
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
