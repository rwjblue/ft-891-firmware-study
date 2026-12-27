// Declarative settings profiles shared by catalog.js, upgrade_rules.js,
// flash_ui.js, presets.js, and the browser simulator (app.js).
// Pure, DOM-free module with zero outgoing imports.

const PRESET_V2_SCHEMA = "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json";

/**
 * @typedef {{
 *   id: string,
 *   menu: string,
 *   modId: string,
 *   targetValue: string | number,
 *   kind: "migration" | "suggestion",
 *   defaultSelected: boolean,
 *   keepAcceptDefaults?: boolean,
 *   skipWhenPreviouslyInstalled?: boolean,
 *   requireNewlyAddedMod?: boolean,
 *   whenMigratingFromMod?: string,
 *   skipWhenMigratingFromMod?: string,
 *   onlyWhenCurrentIn?: readonly (string | number)[],
 *   untouchedValues?: readonly (string | number)[],
 *   standaloneAutoSelectValues?: readonly (string | number)[],
 *   framMagic?: { offset: number, value: number },
 *   title: string,
 *   detail: string,
 *   detailFromStock?: string,
 *   detailFromMod?: Readonly<Record<string, string>>,
 * }} SettingsProfileMenuRule
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   description: string,
 *   menuRules: readonly SettingsProfileMenuRule[],
 * }} SettingsProfile
 */

/** @type {SettingsProfile} */
export const RECOMMENDED_SETTINGS_PROFILE = Object.freeze({
  id: "recommended",
  name: "Recommended Open Firmware defaults",
  description:
    "Recommended Menu defaults and upgrade migrations for the FT-891 Open Firmware Recommended pack (Smart Quick Dial, Mode Select, VFO Dial Steps, and Group 19 MODS).",
  menuRules: Object.freeze([
    // ── Migrations (auto-checked by default when applicable) ────────────────
    Object.freeze({
      id: "smart-quick-dial-auto",
      menu: "14-01",
      modId: "smart-quick-dial",
      targetValue: "AUTO",
      kind: "migration",
      defaultSelected: true,
      skipWhenPreviouslyInstalled: true,
      standaloneAutoSelectValues: Object.freeze(["5 kHz", "10 kHz"]),
      title: "Enable Smart Quick Dial AUTO (Menu 14-01)",
      detail: "Sets mode-aware Quick Dial steps: 1 kHz in SSB and 500 Hz in CW, RTTY, and DATA.",
      detailFromStock:
        "Sets 1 kHz steps in SSB and 500 Hz in CW/RTTY/DATA. Stock Menu 14-01 raw values shift under Smart Quick Dial (for example stock 100 kHz reads as 5 kHz).",
      detailFromMod: Object.freeze({
        quickdial_fine:
          "Sets 1 kHz steps in SSB and 500 Hz in CW/RTTY/DATA instead of Fine Quick-Dial’s fixed step.",
      }),
    }),
    Object.freeze({
      id: "mode-select-bfo-auto",
      menu: "11-07",
      modId: "mode-select",
      targetValue: "AUTO",
      kind: "migration",
      defaultSelected: true,
      onlyWhenCurrentIn: Object.freeze(["USB", "LSB"]),
      title: "Set SSB BFO to AUTO (Menu 11-07)",
      detail:
        "Per-band and per-VFO USB/LSB sideband memory in Mode & Sideband Select requires Menu 11-07 on AUTO.",
    }),
    Object.freeze({
      id: "band-key-migrate-from-bandupdown",
      menu: "19-05",
      modId: "band-key",
      targetValue: "UP-DN",
      kind: "migration",
      defaultSelected: true,
      keepAcceptDefaults: true,
      whenMigratingFromMod: "bandupdown",
      untouchedValues: Object.freeze(["PICKER"]),
      framMagic: Object.freeze({ offset: 0x5b6a, value: 0xa8 }),
      title: "Keep one-press Band Up / Down (Menu 19-05 BAND KEY)",
      detail:
        "Migrates your previous One-Press Band Up / Down mod to Band Key Mode UP-DN: tap [BAND] for band up, [FAST]+[BAND] for band down, hold [BAND] for Mode Select.",
    }),

    // ── Opt-in suggestions (unchecked by default when untouched / accepting defaults) ──
    Object.freeze({
      id: "eco-dim-60s",
      menu: "19-04",
      modId: "eco-dim",
      targetValue: "60 SEC",
      kind: "suggestion",
      defaultSelected: false,
      keepAcceptDefaults: true,
      untouchedValues: Object.freeze(["OFF"]),
      framMagic: Object.freeze({ offset: 0x5b66, value: 0x45 }),
      title: "Try Eco Backlight Auto-Dim 60 SEC (Menu 19-04 ECO DIM)",
      detail:
        "Optional: dims the backlight after 60 s idle and turns it off after 2 min (~90 mA saved). Any button press or dial turn wakes the screen cleanly without firing the key.",
    }),
    Object.freeze({
      id: "band-key-up-dn",
      menu: "19-05",
      modId: "band-key",
      targetValue: "UP-DN",
      kind: "suggestion",
      defaultSelected: false,
      keepAcceptDefaults: true,
      skipWhenMigratingFromMod: "bandupdown",
      untouchedValues: Object.freeze(["PICKER"]),
      framMagic: Object.freeze({ offset: 0x5b6a, value: 0xa8 }),
      title: "Try one-press Band Up / Down (Menu 19-05 BAND KEY)",
      detail:
        "Optional: switches [BAND] from the stock picker to one-press band up and [FAST]+[BAND] band down (hold [BAND] still opens Mode Select).",
    }),
    Object.freeze({
      id: "swr-tone-on",
      menu: "19-02",
      modId: "swr-tone",
      targetValue: "ON",
      kind: "suggestion",
      defaultSelected: false,
      keepAcceptDefaults: true,
      untouchedValues: Object.freeze(["OFF"]),
      framMagic: Object.freeze({ offset: 0x5b64, value: 0x53 }),
      title: "Try SWR Audio Pitch Cue (Menu 19-02 SWR TONE)",
      detail:
        "Optional: plays a falling-pitch local audio cue proportional to SWR during Quick Tune and SWR Sweep so you can tune by ear.",
    }),
    Object.freeze({
      id: "vfo-dial-steps-ssb-fast",
      menu: "14-02",
      modId: "vfo-dial-steps",
      targetValue: "10 Hz / 1 kHz",
      kind: "suggestion",
      defaultSelected: false,
      requireNewlyAddedMod: true,
      onlyWhenCurrentIn: Object.freeze(["10 Hz"]),
      title: "Try 10 Hz / 1 kHz FAST step on SSB (Menu 14-02)",
      detail: "Optional: keeps 10 Hz normal tuning and snaps [FAST] to 1 kHz steps on SSB.",
    }),
    Object.freeze({
      id: "vfo-dial-steps-cw-fast",
      menu: "14-05",
      modId: "vfo-dial-steps",
      targetValue: "10 Hz / 1 kHz",
      kind: "suggestion",
      defaultSelected: false,
      requireNewlyAddedMod: true,
      onlyWhenCurrentIn: Object.freeze(["5 Hz"]),
      title: "Try 10 Hz / 1 kHz FAST step on CW/RTTY/DATA (Menu 14-05)",
      detail: "Optional: switches normal tuning to 10 Hz and snaps [FAST] to 1 kHz steps.",
    }),
  ]),
});

export const SETTINGS_PROFILES = Object.freeze({
  recommended: RECOMMENDED_SETTINGS_PROFILE,
});

/**
 * Resolve a profile argument into a SettingsProfile or null.
 * Passing `undefined` defaults to `RECOMMENDED_SETTINGS_PROFILE`; passing `null` disables profile rules.
 * @param {unknown} input
 * @returns {SettingsProfile | null}
 */
export function resolveSettingsProfile(input) {
  if (input === undefined) return RECOMMENDED_SETTINGS_PROFILE;
  if (input === null) return null;
  if (typeof input === "string") {
    return Object.hasOwn(SETTINGS_PROFILES, input) ? SETTINGS_PROFILES[input] : null;
  }
  if (typeof input === "object") {
    if ("menuRules" in input && Array.isArray(input.menuRules)) {
      return /** @type {SettingsProfile} */ (input);
    }
    if ("settingsProfile" in input) {
      return resolveSettingsProfile(input.settingsProfile);
    }
  }
  return null;
}

/**
 * Build a deduplicated `{ [menuId]: targetValue }` map from a settingsProfile,
 * optionally filtered to only rules whose `modId` is present in `modIds`.
 * @param {SettingsProfile | null | undefined} profile
 * @param {Iterable<string> | null} [modIds]
 * @returns {Record<string, string | number>}
 */
export function buildProfileMenuSettings(profile, modIds = null) {
  const resolved = resolveSettingsProfile(profile);
  if (!resolved) return {};
  const allowedMods = modIds == null ? null : new Set(modIds);
  /** @type {Record<string, string | number>} */
  const settings = {};
  for (const rule of resolved.menuRules) {
    if (allowedMods && !allowedMods.has(rule.modId)) continue;
    if (Object.hasOwn(settings, rule.menu)) continue;
    settings[rule.menu] = rule.targetValue;
  }
  return settings;
}

/**
 * Build a portable v2 preset object containing a settingsProfile's Menu defaults.
 * Returns `null` when no menu rules apply to `modIds`.
 * @param {SettingsProfile | null | undefined} profile
 * @param {{ name?: string, modIds?: Iterable<string> | null }} [options]
 */
export function buildProfileMenuPreset(profile, { name, modIds = null } = {}) {
  const resolved = resolveSettingsProfile(profile);
  if (!resolved) return null;
  const menuSettings = buildProfileMenuSettings(resolved, modIds);
  if (!Object.keys(menuSettings).length) return null;
  return {
    $schema: PRESET_V2_SCHEMA,
    protocolVersion: 2,
    radio: "FT-891",
    name: name || `${resolved.name} (Menus)`,
    configuration: { menuSettings },
  };
}
