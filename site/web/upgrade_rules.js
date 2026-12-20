// Declarative post-flash and standalone settings upgrade planner.
// Pure, DOM-free module shared by flash.html and presets.html.

const MODE_CLASSES = Object.freeze(["SSB", "CW", "DATA", "FM"]);
const SLOT_LETTERS = Object.freeze(["A", "B", "C"]);

const LEGACY_FAVORITES = Object.freeze({
  "FAV,A": "MENU:0401",
  "FAV,B": "MENU:1601",
  "FAV,C": "MENU:1107",
});

export const UPGRADE_HANDOFFS = Object.freeze({
  "per-mode-p1": Object.freeze({
    key: "per-mode-p1",
    banks: Object.freeze(["modes"]),
    title: "Configure Per-Mode Page 1 Soft Keys",
    bannerTitle: "Per-Mode Page 1 Upgrade",
    bannerBody:
      "Connect your FT-891 to preview Distribution 10’s per-mode Page 1 shortcuts (SSB, CW, DATA, FM) while keeping your existing Page 2, Hold [F] Favorites, and Shift MULTI untouched.",
    ctaLabel: "Configure Per-Mode Page 1 in Presets →",
  }),
  "favorites-d10": Object.freeze({
    key: "favorites-d10",
    banks: Object.freeze(["favorites"]),
    title: "Review Distribution 10 Hold [F] Favorites",
    bannerTitle: "Hold [F] Favorites Upgrade",
    bannerBody:
      "Connect your FT-891 to preview Distribution 10’s Hold [F] favorites (DNR / IPO / WDH) while keeping your existing soft keys and Shift MULTI untouched.",
    ctaLabel: "Review Hold [F] Defaults in Presets →",
  }),
});

/** @param {string} key */
export function upgradeHandoffHref(key) {
  if (!Object.hasOwn(UPGRADE_HANDOFFS, key)) throw new Error(`Unknown upgrade handoff: ${key}`);
  return `./presets.html?upgrade=${encodeURIComponent(key)}`;
}

/** @param {string | URLSearchParams} search */
export function parseUpgradeQuery(search) {
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search);
  const raw = (params.get("upgrade") || "").trim();
  return Object.hasOwn(UPGRADE_HANDOFFS, raw) ? UPGRADE_HANDOFFS[raw] : null;
}

/** @param {unknown} build @returns {Set<string> | null} */
function extractModSet(build) {
  if (build == null) return null;
  if (build === "stock" || (typeof build === "object" && "stock" in build && build.stock === true)) {
    return new Set();
  }
  if (build instanceof Set) return new Set(build);
  if (Array.isArray(build)) return new Set(build.filter(id => typeof id === "string" && id));
  if (typeof build === "object") {
    const modIds = "decoded" in build && build.decoded && Array.isArray(build.decoded.modIds)
      ? build.decoded.modIds
      : "modIds" in build && Array.isArray(build.modIds)
        ? build.modIds
        : null;
    if (modIds) return new Set(modIds.filter(id => typeof id === "string" && id));
  }
  return null;
}

/** @param {unknown} build @returns {{ version: number | null, revision: number | null }} */
function extractBuildMeta(build) {
  if (!build || typeof build !== "object") return { version: null, revision: null };
  const decoded = "decoded" in build && build.decoded ? build.decoded : build;
  const version = Number.isInteger(decoded?.version) ? decoded.version : null;
  const revision = version === 2 && Number.isInteger(decoded.revision) ? decoded.revision : null;
  return { version, revision };
}

/** Inspect optional 32 KiB pre-flash FRAM backup bytes for prior mod markers.
 * @param {Uint8Array | null | undefined} bytes
 */
export function inspectPreFlashFramLayout(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 0x8000) return null;
  return Object.freeze({
    hasHybrid: bytes[0x5ba0] === 0x48, // 'H'
    hasLegacyPages: bytes[0x5807] === 0x50, // 'P'
    hasModekeys: bytes[0x5600] === 0x4d, // 'M'
    hasFavorites: bytes[0x5800] === 0x46, // 'F'
    hasShiftMulti: bytes[0x5804] === 0x53 || bytes[0x5804] === 0x4d, // 'S' or legacy 'M'
    rawMenu1401: bytes[0x022a] & 0x07,
  });
}

/** True when all 12 MODEKEYS slots are present and SSB/CW/DATA/FM share identical A/B/C bindings.
 * @param {Record<string, string> | null | undefined} liveButtons
 */
export function modeBanksIdentical(liveButtons) {
  if (!liveButtons || typeof liveButtons !== "object") return false;
  for (const letter of SLOT_LETTERS) {
    const ssbKey = `MODEKEYS,SSB${letter}`;
    if (!Object.hasOwn(liveButtons, ssbKey)) return false;
    const expected = liveButtons[ssbKey];
    for (const mode of MODE_CLASSES.slice(1)) {
      const key = `MODEKEYS,${mode}${letter}`;
      if (!Object.hasOwn(liveButtons, key) || liveButtons[key] !== expected) return false;
    }
  }
  return true;
}

/** True when live Hold [F] favorites still match the pre-Distribution-10 defaults (04-01 / 16-01 / 11-07).
 * @param {Record<string, string> | null | undefined} liveButtons
 */
export function isLegacyFavoritesDefaults(liveButtons) {
  if (!liveButtons || typeof liveButtons !== "object") return false;
  return Object.entries(LEGACY_FAVORITES).every(([slot, value]) => liveButtons[slot] === value);
}

/** Determine the minimal live CAT queries needed to evaluate upgrade rules for an installed build.
 * @param {unknown} afterBuild
 */
export function requiredLiveReads(afterBuild) {
  const afterMods = extractModSet(afterBuild) ?? new Set();
  const menus = [];
  if (afterMods.has("smart-quick-dial")) menus.push("14-01");
  if (afterMods.has("mode-select")) menus.push("11-07");
  if (afterMods.has("vfo-dial-steps")) menus.push("14-02", "14-05");
  const needsButtons = afterMods.has("softkey-pages") || afterMods.has("menu-favorites");
  return Object.freeze({ menus: Object.freeze(menus), needsButtons });
}

const FK_DISCOVERY_SLOTS = Object.freeze([
  { resource: "FAV", bank: "favorites", bit: 0, id: "FAV,A" },
  { resource: "FAV", bank: "favorites", bit: 1, id: "FAV,B" },
  { resource: "FAV", bank: "favorites", bit: 2, id: "FAV,C" },
  { resource: "MODEKEYS", bank: "modes", bit: 0, id: "MODEKEYS,SSBA" },
  { resource: "MODEKEYS", bank: "modes", bit: 1, id: "MODEKEYS,SSBB" },
  { resource: "MODEKEYS", bank: "modes", bit: 2, id: "MODEKEYS,SSBC" },
  { resource: "MODEKEYS", bank: "modes", bit: 3, id: "MODEKEYS,CWA" },
  { resource: "MODEKEYS", bank: "modes", bit: 4, id: "MODEKEYS,CWB" },
  { resource: "MODEKEYS", bank: "modes", bit: 5, id: "MODEKEYS,CWC" },
  { resource: "MODEKEYS", bank: "modes", bit: 6, id: "MODEKEYS,DATAA" },
  { resource: "MODEKEYS", bank: "modes", bit: 7, id: "MODEKEYS,DATAB" },
  { resource: "MODEKEYS", bank: "modes", bit: 8, id: "MODEKEYS,DATAC" },
  { resource: "MODEKEYS", bank: "modes", bit: 9, id: "MODEKEYS,FMA" },
  { resource: "MODEKEYS", bank: "modes", bit: 10, id: "MODEKEYS,FMB" },
  { resource: "MODEKEYS", bank: "modes", bit: 11, id: "MODEKEYS,FMC" },
  { resource: "PAGES", bank: "pages", bit: 0, id: "PAGES,P1A" },
  { resource: "PAGES", bank: "pages", bit: 1, id: "PAGES,P1B" },
  { resource: "PAGES", bank: "pages", bit: 2, id: "PAGES,P1C" },
  { resource: "PAGES", bank: "pages", bit: 3, id: "PAGES,P2A" },
  { resource: "PAGES", bank: "pages", bit: 4, id: "PAGES,P2B" },
  { resource: "PAGES", bank: "pages", bit: 5, id: "PAGES,P2C" },
  { resource: "MULTI", bank: "multi", bit: 1, id: "MULTI,SHIFT" },
]);

/**
 * Read-only FK v1 layout discovery and slot snapshot over an already-connected
 * PresetCat session without pulling in generated preset_data.js.
 * @param {{ run: (fn: () => Promise<any>) => Promise<any>, request: (cmd: string) => Promise<string> }} cat
 */
export async function readFkLayoutSnapshot(cat) {
  return cat.run(async () => {
    const masks = new Map();
    for (let index = 0; index <= 99; index++) {
      const cursor = String(index).padStart(2, "0");
      const frame = await cat.request(`FK01C,${cursor};`);
      if (frame === "?;") {
        if (index === 0) return { liveButtons: null, availableBanks: new Set() };
        throw new Error("CAT rejected FK discovery.");
      }
      if (!frame.startsWith("FK01") || !frame.endsWith(";")) throw new Error("Unexpected FK discovery reply.");
      const reply = frame.slice(4, -1);
      if (reply === `C,${cursor},END`) break;
      const row = /^C,(\d{2}),([A-Z][A-Z0-9]{0,7}),([0-9A-F]{3}),(\d{2})$/.exec(reply);
      if (!row || row[1] !== cursor || Number(row[4]) !== index + 1 || masks.has(row[2]) || row[3] === "000") {
        throw new Error("Malformed FK discovery reply.");
      }
      masks.set(row[2], parseInt(row[3], 16));
    }
    const available = FK_DISCOVERY_SLOTS.filter(({ resource, bit }) => (masks.get(resource) || 0) & (1 << bit));
    const availableBanks = new Set(available.map(slot => slot.bank));
    if (!available.length) return { liveButtons: null, availableBanks };
    const liveButtons = {};
    for (const { id } of available) {
      const frame = await cat.request(`FK01R,${id};`);
      const prefix = `FK01V,${id},`;
      if (!frame.startsWith(prefix) || !frame.endsWith(";")) throw new Error(`Unexpected FK read reply for ${id}.`);
      const value = frame.slice(prefix.length, -1);
      if (!/^(MENU:\d{4}|FUNC:\d{2}|(?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17})$/.test(value)) {
        throw new Error(`Malformed FK value for ${id}.`);
      }
      liveButtons[id] = value;
    }
    return { liveButtons, availableBanks };
  });
}

/**
 * Verify that fresh menu readings from `PresetCat.reviewMenus()` still match
 * the displayed baseline shown to the operator before writing.
 * @param {Record<string, string | number>} reviewedBaseline
 * @param {Record<string, string | number | null>} freshReadings
 */
export function assertMenuBaselineUnchanged(reviewedBaseline, freshReadings) {
  for (const [id, expected] of Object.entries(reviewedBaseline)) {
    const actual = freshReadings[id];
    if (actual !== expected) {
      throw new Error(
        `Menu ${id} changed on the radio since checking (reviewed ${expected}, now ${actual}). Re-check settings before applying.`,
      );
    }
  }
}

/**
 * Evaluate declarative settings upgrade recommendations from pre-flash context and live CAT state.
 * @param {{
 *   beforeBuild?: unknown,
 *   afterBuild?: unknown,
 *   preFlashFramBytes?: Uint8Array | null,
 *   liveMenus?: Record<string, string | number | null> | null,
 *   liveButtons?: Record<string, string> | null,
 *   availableBanks?: Iterable<string> | null,
 * }} [context]
 */
export function planSettingsUpgrade({
  beforeBuild = null,
  afterBuild = null,
  preFlashFramBytes = null,
  liveMenus = null,
  liveButtons = null,
  availableBanks = null,
} = {}) {
  const beforeMods = extractModSet(beforeBuild);
  const afterMods = extractModSet(afterBuild) ?? new Set();
  const { version: beforeVersion, revision: beforeRevision } = extractBuildMeta(beforeBuild);
  const fram = inspectPreFlashFramLayout(preFlashFramBytes);
  const menus = liveMenus && typeof liveMenus === "object" ? liveMenus : {};
  const banks = availableBanks ? new Set(availableBanks) : null;

  const hasHybridLayout = Boolean(
    banks
      ? banks.has("modes") && banks.has("pages")
      : liveButtons && Object.hasOwn(liveButtons, "MODEKEYS,SSBA") && Object.hasOwn(liveButtons, "PAGES,P2A"),
  );
  const hasModeSlots = Boolean(
    liveButtons && MODE_CLASSES.every(mode => SLOT_LETTERS.every(letter => Object.hasOwn(liveButtons, `MODEKEYS,${mode}${letter}`))),
  );
  const uniformModeBanks = hasModeSlots && modeBanksIdentical(liveButtons);

  const preserved = [];
  const menuUpdates = [];
  const presetHandoffs = [];

  // 1. Soft-key preservation & legacy global Page 1 / Page 2 onboarding
  if (hasHybridLayout) {
    const cameFromLegacyGlobal = Boolean(
      (fram?.hasLegacyPages && !fram.hasHybrid) ||
      (beforeMods?.has("softkey-pages") && (beforeVersion === 1 || (beforeRevision !== null && beforeRevision < 3))),
    );
    const cameFromModekeys = Boolean(
      (fram?.hasModekeys && !fram.hasHybrid) ||
      beforeMods?.has("modekeys"),
    );

    if (hasModeSlots && !uniformModeBanks) {
      preserved.push(Object.freeze({
        id: cameFromModekeys ? "modekeys-preserved" : "hybrid-softkeys-preserved",
        title: "Per-mode soft keys preserved",
        detail: cameFromModekeys
          ? "Your SSB, CW, DATA, and FM Page 1 banks were imported from Per-Mode Soft Keys, and Page 2 ([F]+[CLAR]) is ready."
          : "Your existing per-mode Page 1 and Page 2 soft-key assignments were kept intact.",
      }));
    } else if (uniformModeBanks || (!hasModeSlots && cameFromLegacyGlobal)) {
      preserved.push(Object.freeze({
        id: "global-softkeys-preserved",
        title: "Existing Page 1 and Page 2 soft keys preserved",
        detail: cameFromLegacyGlobal
          ? "Your previous global Page 1 buttons were copied across SSB, CW, DATA, and FM, and Page 2 was kept intact."
          : "All four mode banks currently share the same Page 1 shortcuts, and Page 2 was kept intact.",
      }));
      const handoff = UPGRADE_HANDOFFS["per-mode-p1"];
      presetHandoffs.push(Object.freeze({
        id: "softkey-pages-per-mode-onboarding",
        handoffKey: handoff.key,
        href: upgradeHandoffHref(handoff.key),
        title: "Try mode-specific Page 1 soft keys",
        detail: cameFromLegacyGlobal
          ? "You upgraded from global Page 1 / Page 2. Open Presets to configure separate SSB, CW, DATA, and FM Page 1 buttons while keeping your existing Page 2 and Favorites."
          : "All four modes currently share the same Page 1 buttons. Open Presets to try separate SSB, CW, DATA, and FM Page 1 shortcuts while keeping your Page 2 and Favorites.",
        ctaLabel: handoff.ctaLabel,
      }));
    }
  }

  // 2. Hold [F] Favorites preservation & legacy default onboarding
  if (liveButtons && Object.hasOwn(liveButtons, "FAV,A")) {
    if (isLegacyFavoritesDefaults(liveButtons)) {
      const handoff = UPGRADE_HANDOFFS["favorites-d10"];
      presetHandoffs.push(Object.freeze({
        id: "menu-favorites-d10-defaults",
        handoffKey: handoff.key,
        href: upgradeHandoffHref(handoff.key),
        title: "Review Distribution 10 Hold [F] favorites",
        detail:
          "Your Hold [F] favorites still use the earlier defaults (04-01 / 16-01 / 11-07). Open Presets to review Distribution 10’s DNR / IPO / WDH shortcuts while keeping your soft keys unchanged.",
        ctaLabel: handoff.ctaLabel,
      }));
    } else {
      preserved.push(Object.freeze({
        id: "favorites-preserved",
        title: "Hold [F] favorites preserved",
        detail: "Your saved [F]+A/B/C shortcuts were kept intact.",
      }));
    }
  }

  // 3. Shift MULTI preservation
  if (liveButtons && Object.hasOwn(liveButtons, "MULTI,SHIFT")) {
    preserved.push(Object.freeze({
      id: "shift-multi-preserved",
      title: "Shift MULTI shortcut preserved",
      detail: "Your [F] + turn MULTI assignment was kept intact.",
    }));
  }

  // 4. Smart Quick Dial -> Menu 14-01 AUTO
  if (afterMods.has("smart-quick-dial") && Object.hasOwn(menus, "14-01") && menus["14-01"] != null && menus["14-01"] !== "AUTO") {
    const hadSmartQuickDial = Boolean(beforeMods?.has("smart-quick-dial"));
    if (!hadSmartQuickDial) {
      const currentValue = menus["14-01"];
      const cameFromStock = beforeMods !== null && !beforeMods.has("quickdial_fine");
      const cameFromFine = Boolean(beforeMods?.has("quickdial_fine"));
      const untouchedLegacyDefault = currentValue === "5 kHz" || currentValue === "10 kHz";
      const defaultSelected = beforeMods !== null ? true : untouchedLegacyDefault;
      const detail = cameFromStock
        ? "Sets 1 kHz steps in SSB and 500 Hz in CW/RTTY/DATA. Stock Menu 14-01 raw values shift under Smart Quick Dial (for example stock 100 kHz reads as 5 kHz)."
        : cameFromFine
          ? "Sets 1 kHz steps in SSB and 500 Hz in CW/RTTY/DATA instead of Fine Quick-Dial’s fixed step."
          : "Sets mode-aware Quick Dial steps: 1 kHz in SSB and 500 Hz in CW, RTTY, and DATA.";
      menuUpdates.push(Object.freeze({
        id: "smart-quick-dial-auto",
        menu: "14-01",
        currentValue,
        targetValue: "AUTO",
        defaultSelected,
        title: "Enable Smart Quick Dial AUTO (Menu 14-01)",
        detail,
      }));
    }
  }

  // 5. Mode & Sideband Select -> Menu 11-07 AUTO
  if (afterMods.has("mode-select") && Object.hasOwn(menus, "11-07") && (menus["11-07"] === "USB" || menus["11-07"] === "LSB")) {
    menuUpdates.push(Object.freeze({
      id: "mode-select-bfo-auto",
      menu: "11-07",
      currentValue: menus["11-07"],
      targetValue: "AUTO",
      defaultSelected: true,
      title: "Set SSB BFO to AUTO (Menu 11-07)",
      detail: "Per-band and per-VFO USB/LSB sideband memory in Mode & Sideband Select requires Menu 11-07 on AUTO.",
    }));
  }

  // 6. VFO Dial Steps -> optional unchecked opt-in when newly added
  if (afterMods.has("vfo-dial-steps") && beforeMods !== null && !beforeMods.has("vfo-dial-steps")) {
    if (menus["14-02"] === "10 Hz") {
      menuUpdates.push(Object.freeze({
        id: "vfo-dial-steps-ssb-fast",
        menu: "14-02",
        currentValue: "10 Hz",
        targetValue: "10 Hz / 1 kHz",
        defaultSelected: false,
        title: "Try 10 Hz / 1 kHz FAST step on SSB (Menu 14-02)",
        detail: "Optional: keeps 10 Hz normal tuning and snaps [FAST] to 1 kHz steps on SSB.",
      }));
    }
    if (menus["14-05"] === "5 Hz") {
      menuUpdates.push(Object.freeze({
        id: "vfo-dial-steps-cw-fast",
        menu: "14-05",
        currentValue: "5 Hz",
        targetValue: "10 Hz / 1 kHz",
        defaultSelected: false,
        title: "Try 10 Hz / 1 kHz FAST step on CW/RTTY/DATA (Menu 14-05)",
        detail: "Optional: switches normal tuning to 10 Hz and snaps [FAST] to 1 kHz steps.",
      }));
    }
  }

  return Object.freeze({
    preserved: Object.freeze(preserved),
    menuUpdates: Object.freeze(menuUpdates),
    presetHandoffs: Object.freeze(presetHandoffs),
    hasActions: menuUpdates.length > 0 || presetHandoffs.length > 0,
  });
}
