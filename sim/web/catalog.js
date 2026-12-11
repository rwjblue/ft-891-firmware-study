/**
 * Curated catalog of open-source Yaesu FT-891 firmware patches and
 * Recommended Distribution presets spanning fventuri/891flash and rwjblue/ft-891-patches.
 *
 * Clean-room MIT metadata. Upstream fventuri/891flash patches are fetched
 * directly from GitHub Raw at a pinned release commit in the user's browser;
 * rwjblue/ft-891-patches public-mode JSONs (zero stock expect bytes) are
 * bundled under ./patches/.
 */

export const FLASH_891_COMMIT = "80c6c2838abe86ac4e0b9ad85d46b2265f705943";
export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/fventuri/891flash/${FLASH_891_COMMIT}/patches`;
export const FLASH_891_TREE_BASE = `https://github.com/fventuri/891flash/tree/${FLASH_891_COMMIT}`;
export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/main";

export const PATCH_CATALOG = Object.freeze([
  // ── fventuri/891flash (hardware-verified community mods) ──────────────────
  {
    id: "voltmeter",
    name: "Live Supply Voltage",
    shortName: "Voltmeter",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/voltmeter`,
    boards: ["MAIN", "PANEL"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 42 B · PANEL 254 B · 0 B RAM/FRAM",
    painPoint: "The FT-891 has no always-on battery voltage readout — POTA/SOTA operators have to dig through menus or carry an external meter.",
    solution: "Overlays live DC supply voltage (e.g. 13.8V) in the top-right corner of the operating screen and adds a new RM8; CAT command returning decivolts.",
    gesture: "Always visible top-right on RX & TX; query via CAT RM8; or drag the VDD slider.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_voltmeter.patch.json` },
  },
  {
    id: "bandupdown",
    name: "One-Press Band Up / Down",
    shortName: "Band Up/Down",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/bandupdown`,
    boards: ["MAIN"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 178 B · 1 B RAM · 0 B FRAM",
    painPoint: "Stock [BAND] opens a multi-step popup screen where you must spin MULTI and press again just to hop to the next band.",
    solution: "TS-480-style instant band stepping: tap [BAND] to step up, or hold [FAST] + [BAND] to step down, guarded by the stock TX-ready gate.",
    gesture: "Tap [BAND/MODE] to step 40 m → 30 m → 20 m; hold [FAST] + [BAND/MODE] to step down.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_bandupdown.patch.json` },
  },
  {
    id: "quickdial_fine",
    name: "Quick Dial Fine Steps",
    shortName: "Quick Dial Fine",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/quickdial`,
    boards: ["MAIN"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 324 B · 0 B RAM/FRAM",
    painPoint: "Menu 14-01 QUICK DIAL jumps in huge 50 / 100 / 500 kHz leaps — too coarse for sweeping CW or POTA SSB sub-bands.",
    solution: "Expands Menu 14-01 to 1 / 5 / 10 / 50 / 100 / 500 kHz steps (default 10 kHz) with full CAT EX1401 read/write parity.",
    gesture: "Check CAT EX1401; or open Menu 14-01 QUICK DIAL to select 1 / 5 / 10 kHz steps.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_quickdial_fine.patch.json` },
  },
  {
    id: "waitdefer",
    name: "FC-50 WAIT Defer",
    shortName: "WAIT Defer",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/waitdefer`,
    boards: ["MAIN"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 96 B · 2 B RAM · 0 B FRAM",
    painPoint: "With an FC-50 ATU attached, the WAIT banner covers the main VFO frequency digits continuously while you spin the dial.",
    solution: "Defers the WAIT overlay while the VFO dial is moving and restores it once tuning settles — inert without a tuner, HI-SWR & TX-inhibit untouched.",
    gesture: "Automatic while spinning the main VFO dial with an FC-50 tuner connected.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_waitdefer.patch.json` },
  },
  {
    id: "modekeys",
    name: "Per-Mode Soft Keys",
    shortName: "Per-Mode Soft Keys",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/modekeys`,
    boards: ["MAIN"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Front-Panel UX",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Alternative to softkey-pages",
    requires: [],
    conflicts: ["softkey-pages"],
    footprint: "MAIN 320 B · 5 B RAM · 13 B FRAM",
    painPoint: "The 3 soft keys [A]/[B]/[C] are global, so CW controls like SPD/ZIN crowd out SSB or DATA shortcuts.",
    solution: "Gives SSB, CW, DATA-RTTY, and FM-AM four independent [A]/[B]/[C] sets that switch automatically with mode and persist in FRAM.",
    gesture: "Switch modes (SSB ↔ CW ↔ DATA) and customize [A]/[B]/[C] per mode class.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_modekeys.patch.json` },
  },
  {
    id: "ifshift_preserve",
    name: "IF-SHIFT / WIDTH Preserve",
    shortName: "IF-SHIFT Preserve",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/ifshift`,
    boards: ["MAIN"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Superseded by band-filters in Recommended",
    requires: [],
    conflicts: ["band-filters"],
    footprint: "MAIN 86 B · 11 B RAM · 0 B FRAM",
    painPoint: "Changing bands resets IF SHIFT and IF WIDTH back to stock defaults.",
    solution: "Preserves SSB IF SHIFT and IF WIDTH across band changes and CAT BU/BD/BS.",
    gesture: "Adjust SFT/WDH, change bands, and return — settings stay intact.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_ifshift_preserve.patch.json` },
  },
  {
    id: "scope",
    name: "Live ±24 kHz DSP-FFT Panadapter",
    shortName: "DSP-FFT Scope",
    author: "Franco Venturi",
    repo: "fventuri/891flash",
    docUrl: `${FLASH_891_TREE_BASE}/patch-src/scope`,
    boards: ["MAIN", "DSP"],
    status: "bench",
    statusLabel: "Bench Verified",
    category: "RF & Panadapter",
    simulatable: false,
    inRecommended: true,
    recommendedNote: "Hardware-only DSP bonus — stacks cleanly with the entire Recommended stack!",
    requires: [],
    conflicts: [],
    footprint: "MAIN ~1.8 KB · DSP 3.7 KB (1024-pt FFT)",
    painPoint: "Stock FT-891 has no real-time waterfall or panadapter output over USB CAT.",
    solution: "Adds a 1024-pt FFT engine on the TI C674x DSP with 3 kHz comb-noise cancellation plus a new ZS CAT command streaming 512-bin ±24 kHz frames at ~5–6 fps.",
    gesture: "Real hardware only (C674x DSP): flash via 891flash and run examples/ft891_scope.py.",
    source: { type: "remote", url: `${FLASH_891_RAW_BASE}/ft891_scope.patch.json` },
  },

  // ── rwjblue/ft-891-patches (clean-room C/asm, CPU-simulated) ──────────────
  {
    id: "key-bus",
    name: "Shared Key Bus & [F]-Shift Layer",
    shortName: "Key Bus",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/key-bus/README.md`,
    boards: ["MAIN"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Front-Panel UX",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 828 B + 672 B slot tables · 1 B RAM · 0 B FRAM",
    painPoint: "Stock [F] jumps into Menu after just 1 s, gives no modifier layer, and front-panel patches collide on key-dispatch hooks.",
    solution: "Turns [F] into a clean shift modifier: quick tap (<250 ms) stays F-LIST, holding 250 ms–2.0 s displays live Shift previews, and 2.0 s opens Menu — with 6 erased plugin tables.",
    gesture: "Hold [F] for ~600 ms to reveal live Shift labels; release to peek-and-cancel cleanly.",
    source: { type: "local", url: "./patches/key-bus.patch.json" },
  },
  {
    id: "menu-favorites",
    name: "3 Programmable Menu & F-LIST Favorites",
    shortName: "Menu Favorites",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/menu-favorites/README.md`,
    boards: ["MAIN"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Front-Panel UX",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN 1,444 B (incl. 159 mnemonics) · 6 B RAM · 4 B FRAM",
    painPoint: "Frequently tweaked deep menus (04-01 Keyer Type, 16-01 HF SSB Power, 11-07 SSB BFO) require scrolling through 159 menu items every time.",
    solution: "Adds 3 on-radio rebindable slots on [F]+[A]/[B]/[C] jumping directly to any numbered Menu (01-01–18-03) or F-LIST action, with unique inverted 3-char Shift labels saved in FRAM.",
    gesture: "Hold [F] to preview KEY / PWR / BFO, then tap [A], [B], or [C] to jump straight there.",
    source: { type: "local", url: "./patches/menu-favorites.patch.json" },
  },
  {
    id: "idle-multi",
    name: "Two-Dial Idle & Shifted MULTI Knob",
    shortName: "Idle & Shifted MULTI",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/idle-multi/README.md`,
    boards: ["MAIN"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Front-Panel UX",
    simulatable: true,
    inRecommended: true,
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN 1,628 B · 6 B RAM · 3 B FRAM",
    painPoint: "Turning the prominent MULTI knob often does nothing on the idle screen, and changing RF power mid-QSO forces you out of RX into Menu 16-01.",
    solution: "Gives MULTI two on-radio programmable dials: idle fallback (default WDH) and always-on [F]+turn MULTI (default 16-01 HF SSB PWR) with live operating-screen toasts & FRAM save.",
    gesture: "Hold [F] (shows MLT:HF SSB PWR) and turn MULTI to dial RF power live on screen!",
    source: { type: "local", url: "./patches/idle-multi.patch.json" },
  },
  {
    id: "dual-tx-meter",
    name: "Simultaneous Dual TX Meters",
    shortName: "Dual TX Meters",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/dual-tx-meter/README.md`,
    boards: ["MAIN", "PANEL"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Display & Metering",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "MAIN 148 B · PANEL 200 B · 0 B RAM/FRAM",
    painPoint: "Stock FT-891 only shows one TX meter at a time — you can't watch Power Output and SWR (or ALC and Power) simultaneously.",
    solution: "Auto-pairs a live secondary TX meter bar on Page 4 while transmitting (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, ID+PO), restoring VFO-B/Clarifier on RX. Stacks cleanly with Voltmeter.",
    gesture: "Toggle PTT TX and watch SWR appear simultaneously beneath PO; slide FWD/REV meters.",
    source: { type: "local", url: "./patches/dual-tx-meter.patch.json" },
  },
  {
    id: "band-filters",
    name: "Per-Band Filter, DSP & Clarifier Preserve",
    shortName: "Band Filters (2 B)",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/band-filters/README.md`,
    boards: ["MAIN"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: ["ifshift_preserve"],
    footprint: "MAIN 2 B in-place (0x324A rts) · 0 B cave/RAM/FRAM",
    painPoint: "Every band change or [A/B] swap wipes your carefully tuned WIDTH, SHIFT, DNR, CONTOUR, NOTCH/DNF, CW APF, and Clarifier — even though stock FRAM already saved them!",
    solution: "A surgical 2-byte rts at filter_reset preserves every band's and VFO's full filter, DSP, and Clarifier setup across all 6 modes (SSB, CW, RTTY, DATA, AM, FM).",
    gesture: "Dial filters/DNR on 40 m, step to 30 m and back — every filter returns intact.",
    source: { type: "local", url: "./patches/band-filters.patch.json" },
  },
  {
    id: "softkey-pages",
    name: "Two-Page [A]/[B]/[C] Soft Keys",
    shortName: "2-Page Soft Keys",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/softkey-pages/README.md`,
    boards: ["MAIN"],
    status: "cpu",
    statusLabel: "CPU Simulated",
    category: "Front-Panel UX",
    simulatable: true,
    inRecommended: true,
    recommendedNote: "Swappable with Franco's Per-Mode Soft Keys",
    requires: ["key-bus"],
    conflicts: ["modekeys"],
    footprint: "MAIN 536 B · 10 B RAM · 8 B FRAM",
    painPoint: "Three front-panel soft keys aren't enough for everyday field operating (tuning, filters, DNR, monitor, split, narrow).",
    solution: "Doubles [A]/[B]/[C] from 3 to 6 customizable soft keys flipped with [F]+[CLAR] (showing inverted PG2/PG1 preview), while leaving plain [CLAR] 100% stock.",
    gesture: "Hold [F] (shows PG2 above [CLAR]) and tap [CLAR] to flip to WDH / DNR / MON.",
    source: { type: "local", url: "./patches/softkey-pages.patch.json" },
  },
]);

export const PATCH_BY_ID = Object.freeze(
  Object.fromEntries(PATCH_CATALOG.map((p) => [p.id, p]))
);

export const DISTRIBUTION_PRESETS = Object.freeze([
  {
    id: "recommended",
    name: "Recommended Distribution (10 Mods)",
    shortLabel: "★ Recommended (2-Page)",
    badge: "Best All-Around",
    description:
      "The complete everyday FT-891 upgrade: Franco's hardware-proven Voltmeter, Band Up/Down, Quick Dial Fine, and WAIT Defer stacked cleanly with Key Bus, Menu Favorites, Two-Dial MULTI Power, Dual TX Meters, 2-Byte Band Filters, and 2-Page Soft Keys.",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "waitdefer",
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "dual-tx-meter",
      "band-filters",
    ],
  },
  {
    id: "recommended-modekeys",
    name: "Recommended Alt — Per-Mode Soft Keys (10 Mods)",
    shortLabel: "Recommended (Per-Mode)",
    badge: "Auto Mode Keys",
    description:
      "Same 10-mod combo, swapping manual 2-Page Soft Keys for Franco's hardware-verified Per-Mode Soft Keys (independent [A]/[B]/[C] sets for SSB, CW, DATA-RTTY, and FM-AM).",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "waitdefer",
      "modekeys",
      "key-bus",
      "menu-favorites",
      "idle-multi",
      "dual-tx-meter",
      "band-filters",
    ],
  },
  {
    id: "franco-proven",
    name: "Franco's Proven Hardware Pack (6 Mods)",
    shortLabel: "891flash Proven (6)",
    badge: "100% Bench Verified",
    description:
      "All 6 simulatable MAIN/PANEL patches from fventuri/891flash — every single mod already confirmed working on physical FT-891 radios.",
    patchIds: [
      "voltmeter",
      "bandupdown",
      "quickdial_fine",
      "waitdefer",
      "modekeys",
      "ifshift_preserve",
    ],
  },
  {
    id: "rwjblue-suite",
    name: "Robert's Clean-Room Lab Stack (6 Mods)",
    shortLabel: "ft-891-patches (6)",
    badge: "Bundled Offline",
    description:
      "All 6 original C/assembly mods from rwjblue/ft-891-patches — loads 100% locally with zero external network fetches.",
    patchIds: [
      "key-bus",
      "menu-favorites",
      "softkey-pages",
      "idle-multi",
      "dual-tx-meter",
      "band-filters",
    ],
  },
]);

/**
 * Toggle a patch in a selection Set while enforcing dependencies (`requires`)
 * and mutually exclusive pairs (`conflicts`).
 * Returns { nextIds: Set<string>, notes: string[] }.
 */
export function togglePatchSelection(currentIds, toggleId, enable) {
  const next = new Set(currentIds);
  const notes = [];
  const item = PATCH_BY_ID[toggleId];
  if (!item || !item.simulatable) {
    return { nextIds: next, notes };
  }

  if (enable) {
    next.add(toggleId);
    for (const req of item.requires) {
      if (!next.has(req)) {
        next.add(req);
        notes.push(`Auto-enabled required ${PATCH_BY_ID[req]?.shortName || req}`);
      }
    }
    for (const conf of item.conflicts) {
      if (next.has(conf)) {
        next.delete(conf);
        notes.push(`Swapped out conflicting ${PATCH_BY_ID[conf]?.shortName || conf}`);
      }
    }
  } else {
    next.delete(toggleId);
    // Remove any selected patches that depend on toggleId
    for (const other of PATCH_CATALOG) {
      if (next.has(other.id) && other.requires.includes(toggleId)) {
        next.delete(other.id);
        notes.push(`Disabled dependent ${other.shortName}`);
      }
    }
  }

  return { nextIds: next, notes };
}

/**
 * Order selected patch IDs canonically so dependencies (like key-bus) apply cleanly
 * and deterministic stacking order is preserved.
 */
export function canonicalOrderPatchIds(selectedIds) {
  const set = new Set(selectedIds);
  return PATCH_CATALOG.filter((p) => p.simulatable && set.has(p.id)).map((p) => p.id);
}

const patchJsonCache = new Map();

/**
 * Fetch and cache a catalog patch JSON object in the browser.
 */
export async function fetchCatalogPatchJson(patchId) {
  const entry = PATCH_BY_ID[patchId];
  if (!entry || !entry.source) {
    throw new Error(`Unknown simulatable patch: ${patchId}`);
  }
  if (patchJsonCache.has(patchId)) {
    return patchJsonCache.get(patchId);
  }
  const resp = await fetch(entry.source.url, { cache: "no-cache" });
  if (!resp.ok) {
    throw new Error(
      `Failed to fetch ${entry.shortName} (${entry.source.type === "remote" ? "from GitHub Raw" : "local"}): HTTP ${resp.status}`
    );
  }
  const parsed = await resp.json();
  patchJsonCache.set(patchId, parsed);
  return parsed;
}
