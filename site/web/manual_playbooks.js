/**
 * Pure, DOM-free operating chapters (Chapters 3–8) for the FT-891 Holistic
 * Operating Manual, including build-aware workflows, operating-state LCD /
 * front-panel specs, Simulator deep links, and dedicated POTA Activator
 * playbooks by mode (CW, SSB, Digital).
 *
 * Clean-room MIT implementation.
 */

import { GRID_PROVIDERS, PATCH_BY_ID, canonicalOrderPatchIds, RECOMMENDED_PATCH_IDS } from "./catalog.js";
import { MENU_BUS_ITEMS, activeMenuBusItems } from "./menu_bus_data.js";

function has(set, id) {
  return set.has(id);
}

export function profilesSupportsPerProfileDimmers(version = PATCH_BY_ID.profiles?.version) {
  const match = String(version || "").trim().match(/^(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 1 || (major === 1 && minor >= 1);
}

function activeMods(set, ids) {
  return ids.filter((id) => set.has(id));
}

/**
 * Build Chapters 3 through 8 adapted to the active firmware mod set.
 * Each section uses declarative blocks (`intro`, `steps`, `callouts`, `table`,
 * `lcd`, `panel`, `simDemo`) so `manual.js` can render them cleanly without
 * innerHTML and index them for unified sidebar search.
 */
export function buildOperatingChapters(
  modIds = RECOMMENDED_PATCH_IDS,
  { menuBusItems = MENU_BUS_ITEMS, menuBusEnabled, profilesVersion = PATCH_BY_ID.profiles?.version } = {}
) {
  const rawList = Array.isArray(modIds) ? modIds : Array.from(modIds || []);
  const ordered = canonicalOrderPatchIds(rawList, { includeNonSimulatable: true });
  const set = new Set(ordered);
  const rawSet = new Set([...ordered, ...rawList]);
  const busActive =
    menuBusEnabled !== undefined
      ? Boolean(menuBusEnabled)
      : GRID_PROVIDERS.some((p) => p.id === "menu-bus") || rawSet.has("menu-bus");
  const activeCustomMenus = activeMenuBusItems([...rawSet], {
    items: menuBusItems,
    menuBusEnabled: busActive,
  });

  const hasVolt = has(set, "voltmeter");
  const hasBandKey = has(set, "band-key");
  const hasBandUpDown = has(set, "bandupdown");
  const hasBandUp = hasBandKey || hasBandUpDown;
  const hasKeyBus = has(set, "key-bus");
  const hasFav = has(set, "menu-favorites");
  const hasShiftMulti = has(set, "shift-multi");
  const hasDualTx = has(set, "dual-tx-meter");
  const hasBandFilters = has(set, "band-filters");
  const hasIfShift = has(set, "ifshift_preserve");
  const hasSoftPages = has(set, "softkey-pages");
  const hasModeKeys = has(set, "modekeys");
  const hasProfiles = has(set, "profiles");
  const profilesDimmersLocal = profilesSupportsPerProfileDimmers(profilesVersion);
  const profilesVersionLabel = String(profilesVersion || "").trim();
  const hasDataWide = has(set, "data-wide-default");
  const hasQuickTune = has(set, "quick-tune");
  const hasAtas = has(set, "atas-tune");
  const hasCatAtas = has(set, "cat-atas-tune");
  const hasModeSelect = has(set, "mode-select");
  const hasSwrHold = has(set, "swr-hold");
  const hasSMeterHold = has(set, "s-meter-hold");
  const hasSweep = has(set, "swr-sweep");
  const hasVoiceRepeat = has(set, "voice-memory-repeat");
  const hasDynPower = has(set, "dynamic-power");
  const hasUs60m = has(set, "us-60m-vfo");
  const hasSmartQDial = has(set, "smart-quick-dial");
  const hasFineQDial = has(set, "quickdial_fine");
  const hasVfoSteps = has(set, "vfo-dial-steps");
  const hasVfoAccel = has(set, "vfo-accel");
  const hasSmartCwBkin = has(set, "smart-cw-bkin");
  const hasMeterAvg = has(set, "meter-avg");
  const hasCatQueueSync = has(set, "cat-queue-sync");
  const hasClarXit = has(set, "clar-xit");
  const hasScopeAuto = has(set, "scope-auto-level");
  const hasSwrTone = has(set, "swr-tone");
  const hasWaitDefer = has(set, "waitdefer");
  const hasScopeFft = has(set, "scope");
  const hasWspr = has(set, "wspr-beacon");
  const hasSotamat = has(set, "sotamat");
  const hasModsGrid = hasQuickTune || hasDynPower || hasProfiles || hasSweep || hasWspr || hasSotamat;
  const hasModsModeTool = hasModeSelect && (hasModsGrid || has(set, "cw-decode") || has(set, "function-pages"));
  const openModeSelect = hasBandUpDown
    ? hasModsModeTool
      ? "Open MODS → MODE"
      : "Set mode via CAT (MD0<mode>;, e.g. MD01;/MD02; SSB, MD0C; DATA-U)"
    : "Hold [BAND]";

  const holdMenu = hasKeyBus ? "~2 s" : "~1 s";
  const page2Tools = [
    hasQuickTune ? "QTUNE" : null,
    hasDynPower ? "PWR" : null,
    hasModsGrid ? "MODS" : null,
  ].filter(Boolean);
  for (const fallback of ["MTR", "SCP", "SPL"]) {
    if (page2Tools.length >= 3) break;
    page2Tools.push(fallback);
  }
  const page2Formatted = `[A] ${page2Tools[0]}, [B] ${page2Tools[1]}, [C] ${page2Tools[2]}`;
  const bindableModsTools = [
    hasDynPower ? "PWR" : null,
    hasQuickTune ? "QTUNE" : null,
    hasSweep ? "SWEEP" : null,
  ].filter(Boolean);

  // ── Chapter 3: Basic Operation ─────────────────────────────────────────────
  const ch3 = {
    number: 3,
    id: "basic-operation",
    title: "Basic Operation: Tuning, Bands, Modes & Power",
    shortTitle: "Basic Operation",
    summary: "Daily tuning workflow, band & sideband changes, VFO/Split/Memories, and live RF power control.",
    sections: [
      {
        id: "basic-tuning",
        title: "Tuning & Step Sizes (Main Dial + MULTI)",
        modIds: activeMods(set, ["smart-quick-dial", "quickdial_fine", "vfo-dial-steps", "vfo-accel"]),
        intro: hasSmartQDial
          ? "Combine coarse left-hand grid jumps on MULTI with fine right-hand tuning on MAIN DIAL. Smart Quick Dial stays armed across Main VFO turns until you tap a soft key or press MULTI again."
          : "Turn MAIN DIAL for fine tuning and tap [FAST] to jump 10× faster. Press MULTI on VFO to arm coarse Quick Dial jumps.",
        steps: [
          {
            title: "Set your coarse Quick Dial step (Menu 14-01)",
            detail: hasSmartQDial
              ? `Hold [F] (${holdMenu}) → Menu 14-01 QUICK DIAL and pick AUTO (default: 500 Hz in CW/DATA/RTTY, 1 kHz in SSB) or 1, 5, 10, 50, 100, or 500 kHz. Push MULTI once on VFO to arm, then spin MULTI to hop channels and MAIN DIAL to zero in.`
              : hasFineQDial
                ? `Hold [F] (${holdMenu}) → Menu 14-01 QUICK DIAL to select 1, 5, 10 (default), 50, 100, or 500 kHz.`
                : `Hold [F] (${holdMenu}) → Menu 14-01 QUICK DIAL to select 50, 100, or 500 kHz.`,
            modIds: activeMods(set, ["smart-quick-dial", "quickdial_fine"]),
          },
          {
            title: "Configure Main VFO fine & FAST steps (Menus 14-02 / 14-03 / 14-05)",
            detail: hasVfoSteps
              ? "Pick 50Hz, 100Hz, or 10Hz/1kHz in Menu 14-02 (SSB), 14-03 (AM), or 14-05 (CW/RTTY/DATA). With 10Hz/1kHz, normal tuning stays fine (10 Hz) while [FAST] snaps cleanly to 1 kHz boundaries—and Clarifier on MULTI stays capped at <= 10 Hz."
              : "Choose your preferred fine step in Menu 14-02 (SSB/CW), 14-03 (AM), or 14-05 (dial resolution), and toggle [FAST] whenever you need 10× faster tuning across a band.",
            modIds: activeMods(set, ["vfo-dial-steps"]),
          },
          ...(hasVfoAccel
            ? [
                {
                  title: "Enable progressive Main VFO dial acceleration (Menu 19-15 / CAT EX1915)",
                  detail: `Hold [F] (${holdMenu}) → Menu 19-15 VFO ACCEL and choose ON (default OFF; [CLAR] resets to OFF). Brisk physical spins on the normal unlocked simplex plain-VFO SSB/CW receive screen accelerate smoothly through 2× and 4× (capped at +16 extra steps / 127 total), while slow turns, direction reversals, and pauses >= 80 ms drop straight back to stock 1×. [FAST], split/TXW, Clarifier, Memory/Scope/Menu, AM/FM/DATA, CAT ED/EU, mic UP/DN, and TX stay untouched.`,
                  modIds: ["vfo-accel"],
                },
              ]
            : []),
          {
            title: "Lock the dial while running",
            detail: "Tap [PWR / LOCK] once to lock the Main VFO dial so accidental bumps won't pull you off frequency during a ragchew or pileup.",
            modIds: [],
          },
        ],
        panel: hasSmartQDial
          ? {
              controls: [
                { id: "multi", action: "push-turn", label: "COARSE" },
                { id: "vfo", action: "turn", label: "FINE" },
              ],
              lcdZone: "banner",
              lcdLabel: "MULTI COARSE · VFO FINE",
            }
          : null,
        simDemo: hasSmartQDial || hasVfoSteps ? "tuning" : "",
      },
      {
        id: "basic-bands-modes",
        title: "Changing Bands, Modes & Sideband (USB / LSB)",
        modIds: activeMods(set, ["band-key", "bandupdown", "mode-select", "us-60m-vfo"]),
        intro: hasBandKey
          ? "Tap [BAND] for Band Select by default. Menu 19-05 BAND KEY lets you switch to one-press stepping without reflashing."
          : hasBandUpDown
          ? "Band hops take a single press with a silent-band chord window; switch modes via " +
            (hasModsModeTool ? "MODS → MODE (or a bound MODE hotkey) or CAT MD0<mode>; (e.g. MD02; for USB)." : "CAT MD0<mode>; (e.g. MD02; for USB; or add Mode & Sideband Select with a MODS tool for MODS → MODE).")
          : "Tap [BAND] to choose an amateur band with the Main Dial, or hold [BAND] (~1 s) to switch operating mode.",
        steps: [
          {
            title: hasBandKey ? "Choose PICKER or UP-DN" : "Step bands up and down",
            detail: hasBandKey
              ? "In PICKER (default), tap [BAND] and turn VFO or MULTI to choose a band" +
                (hasModeSelect
                  ? " (with Mode & Sideband Select installed, BAND SELECT scrolls 4× faster on the VFO dial — 16 counts/cell vs. stock 64 — and no longer auto-selects after 0.5 s; click MULTI or press [BAND] to confirm, or [F]/PTT to cancel)"
                  : "") +
                ". In UP-DN, tap [BAND] to step up or hold [FAST] and tap [BAND] to step down (blocked during TX). Set either mode in Menu 19-05 or send EX19050; for PICKER or EX19051; for UP-DN."
              : hasBandUpDown
                ? "Tap [BAND] to step up one band or hold [FAST] + tap [BAND] to step down on release (blocked while transmitting); [BAND]+[A/B] or [V/M] skips stepping for EQ quick-recall chords."
                : hasModeSelect
                  ? "Tap [BAND], turn MAIN DIAL (4× faster: 16 counts/cell vs. stock 64) or MULTI, and click MULTI or press [BAND] to confirm (no 0.5 s auto-select; [F] or PTT cancels)."
                  : "Tap [BAND], turn MAIN DIAL to pick your target band, and confirm.",
            modIds: activeMods(set, hasBandUpDown ? ["band-key", "bandupdown"] : ["band-key", "mode-select"]),
          },
          {
            title: "Pick operating mode and USB / LSB",
            detail: hasBandUpDown
              ? hasModsModeTool
                ? "Band Up/Down v3.0 suppresses long-press [BAND]; open MODE SELECT via [F] → MODS → MODE (or a bound MODE hotkey; no 0.5 s auto-select; press [F] or PTT to cancel). Turn MAIN DIAL (4× faster: 16 counts/cell vs. stock 64) or MULTI and click MULTI to choose. Picking SSB opens the LSB / AUTO / USB sub-choice—turn left for LSB or right for USB, then click MULTI to confirm. Your choice saves per band and VFO while keeping global Menu 11-07 on AUTO."
                : "Band Up/Down v3.0 suppresses long-press [BAND] to keep chord holds silent. Switch operating modes over CAT with MD0<mode>; (for example MD01; LSB, MD02; USB, MD03; CW-U, MD0C; DATA-U) or add Mode & Sideband Select with a MODS tool (e.g. Profiles or Quick Tune) to open MODE SELECT from [F] → MODS → MODE. To override default sideband on stock firmware, adjust Menu 11-07 SSB BFO."
              : hasModeSelect
              ? "Hold [BAND] (~1 s) for MODE SELECT (no 0.5 s auto-select; press [F] or PTT to cancel). Turn MAIN DIAL (4× faster: 16 counts/cell vs. stock 64) or MULTI and click MULTI or press [BAND] to confirm. Picking SSB opens the LSB / AUTO / USB sub-choice—turn left for LSB or right for USB, then click MULTI or press [BAND] to confirm. Your choice saves per band and VFO while keeping global Menu 11-07 on AUTO."
              : "Hold [BAND] (~1 s) for MODE SELECT and choose SSB, CW, RTTY, DATA, AM, or FM. To override default sideband on stock firmware, adjust Menu 11-07 SSB BFO.",
            modIds: activeMods(set, hasBandUpDown ? ["bandupdown", "mode-select"] : ["mode-select"]),
          },
          ...(hasUs60m
            ? [
                {
                  title: "US 60 m VFO operation (optional mod active)",
                  detail: "On unmodified US radios, tune simplex VFO directly to the 4 discrete 100 W channels (5330.5/5332.0, 5346.5/5348.0, 5371.5/5373.0, 5403.5/5405.0 kHz) or the 5351.5–5366.5 kHz sub-band (RF power clamped <= 9 W, shown via 60M / 9W badge). Verify ERP/bandwidth compliance on a dummy load before on-air use.",
                  modIds: ["us-60m-vfo"],
                },
              ]
            : []),
        ],
        panel: hasBandUp && !hasBandKey
          ? {
              controls: [
                { id: "fast", action: "hold", label: "FAST" },
                { id: "band", action: "tap", label: "BAND" },
              ],
              chord: ["fast", "band"],
              lcdZone: "banner",
              lcdLabel: hasModeSelect ? "BAND · LSB/AUTO/USB" : "BAND UP / DOWN",
            }
          : null,
        simDemo: hasBandUp ? "band-up" : "",
      },
      {
        id: "basic-vfo-memories",
        title: "VFO A/B, Split & Quick Memories",
        modIds: activeMods(set, ["band-filters"]),
        intro: "Use VFO-A/VFO-B for split DX or checking another band, and keep QMB as a 5-slot scratchpad without touching your permanent memory list.",
        steps: [
          {
            title: "Swap or equalize VFOs",
            detail: hasBandFilters
              ? "Tap [A/B] to swap VFO-A and VFO-B (Per-Band Filter & DSP Memory preserves filters, DNR, and Clarifier across the swap). Hold [A/B] (~1 s) to copy VFO-A into VFO-B."
              : "Tap [A/B] to swap VFO-A and VFO-B, or hold [A/B] (~1 s) to copy VFO-A into VFO-B.",
            modIds: activeMods(set, ["band-filters"]),
          },
          {
            title: "Work Split",
            detail: "Tap [F] → SPL (or bind SPL to a soft key) to transmit on VFO-B while listening on VFO-A. Hold SPL for Quick Split (copies A → B plus the offset in Menu 05-13, e.g. +5 kHz). Use TXW to listen on your transmit frequency.",
            modIds: [],
          },
          {
            title: "Park frequencies in QMB vs. Memories",
            detail: "Hold [QMB] (~1 s) to stash your active frequency in the 5-slot Quick Memory Bank; tap [QMB] to recall. For permanent channels, tap [A→M], spin MULTI to a slot, and hold [A→M] to save; recall with [V/M] and copy back to VFO with [M→A].",
            modIds: [],
          },
        ],
      },
      {
        id: "basic-power",
        title: "Setting Transmit Power Live",
        modIds: activeMods(set, ["dynamic-power", "shift-multi", "menu-favorites"]),
        intro: "The FT-891 stores six separate RF power limits (Menus 16-01 through 16-06 for HF/6 m × SSB/AM/CW-FM-DATA).",
        steps: [
          ...(hasShiftMulti
            ? [
                {
                  title: "Fastest: Hold [F] + turn MULTI on RX",
                  detail: "Adjusts your active band and mode's TX power immediately without leaving the operating screen (default Shift MULTI binding). Watch the live readout and release [F] when done.",
                  modIds: ["shift-multi"],
                },
              ]
            : []),
          ...(hasDynPower
            ? [
                {
                  title: "One-tap Dynamic TX Power (MODS → PWR)",
                  detail: hasSoftPages
                    ? "Tap [F] to the MODS page and choose PWR—or bind PWR directly to [A]/[B]/[C] (on Page 2, for instance). It automatically opens the exact Menu 16-01..16-06 slot matching your current band and mode."
                    : "Tap [F] to the MODS page and choose PWR. It automatically opens the exact Menu 16-01..16-06 slot matching your current band and mode.",
                  modIds: activeMods(set, ["dynamic-power", "softkey-pages"]),
                },
              ]
            : []),
          ...(hasFav
            ? [
                {
                  title: "Menu Favorites ([F] + [A] / [B] / [C])",
                  detail:
                    `Bind any 16-01..16-06 power slot${hasDynPower ? " or MODS → PWR" : ""} to a Menu Favorite (defaults are DNR, IPO, and WDH) for a live MULTI power overlay right from RX.`,
                  modIds: activeMods(set, ["menu-favorites", "dynamic-power"]),
                },
              ]
            : []),
          {
            title: "Direct Menu path (works on every build)",
            detail: `Hold [F] (${holdMenu}) and scroll to 16-01 (HF SSB), 16-02 (HF AM), 16-03 (HF CW/FM/RTTY/DATA), or 16-04..16-06 (50 MHz). Push MULTI, dial 5–100 W, push MULTI to save.`,
            modIds: [],
          },
        ],
        simDemo: hasShiftMulti ? "shift-multi" : "",
      },
    ],
  };

  // ── Chapter 4: Shaping the Receiver ────────────────────────────────────────
  const ch4 = {
    number: 4,
    id: "receiver",
    title: "Shaping the Receiver: Filters, DSP & Clarifier",
    shortTitle: "Shaping the Receiver",
    summary: "Cutting through QRM and QRN with passband WIDTH/SHIFT, NAR, DNR, NB, Notch, APF, AGC, and band-persistent filters.",
    sections: [
      {
        id: "rx-passband",
        title: "Passband Filters (WIDTH, SHIFT & NAR)",
        modIds: activeMods(set, ["data-wide-default", "band-filters", "ifshift_preserve"]),
        intro: "Start by narrowing the IF passband before reaching for heavy noise reduction—tightening WIDTH and nudging SHIFT preserves natural audio while slicing off adjacent stations.",
        table: {
          headers: ["Control", "Where", "When to Use It"],
          rows: [
            ["WDH (IF Width)", "F-LIST / Soft Key", hasDataWide ? "Narrows or widens the receive passband (CW down to 50 Hz, SSB 200–3000 Hz; DATA defaults to full 3000 Hz passband on this build)." : "Narrows or widens the receive passband (CW down to 50 Hz, SSB 200–3000 Hz, DATA 500–3000 Hz)."],
            ["SFT (IF Shift)", "F-LIST / Soft Key", "Slides the passband up or down (±1200 Hz) to push an interfering carrier or splatter off the filter edge."],
            ["NAR (Narrow)", "F-LIST / Soft Key", "One-tap toggle between your normal width and narrow preset—ideal for instant pileup relief in CW or SSB."],
            ["Low / High Cut", "Menus 06..11", "Shapes permanent per-mode audio roll-off edges and 6/18 dB/oct slopes (SSB: 11-01..04, CW: 07-01..04, DATA: 08-05..08)."],
          ],
        },
        callouts: hasBandFilters
          ? [
              {
                title: "Per-Band Filter & DSP Memory is active",
                body: "WIDTH, SHIFT, DNR, Notch, APF, and Clarifier are saved per band and restored cleanly across band hops and VFO A/B swaps—so leaving 40 m with narrow CW filters and checking 20 m SSB won't wipe your 40 m setup.",
                modIds: ["band-filters"],
              },
            ]
          : hasIfShift
            ? [
                {
                  title: "IF-SHIFT / WIDTH Preserve is active",
                  body: "SSB IF Shift and Width stay preserved per band across front-panel and CAT band changes.",
                  modIds: ["ifshift_preserve"],
                },
              ]
            : [],
      },
      {
        id: "rx-noise-dsp",
        title: "Noise Reduction, Front-End Gain & Interference Tools",
        modIds: [],
        intro: "Layer front-end gain control and DSP tools selectively—too much front-end gain on lower bands (40 m / 80 m) raises the noise floor faster than signals.",
        table: {
          headers: ["Tool", "How to Use", "Best Scenario"],
          rows: [
            ["IPO / ATT", "F-LIST → IPO or ATT", "Engage IPO (preamp bypass) on 40 m–160 m to cut atmospheric noise and overload; add ATT (-12 dB) near strong local transmitters. Keep preamp ON mostly on 15 m–6 m."],
            ["AF / RF Gain ring", "Outer AF/SQL ring (Menu 05-05 = RF)", "Back off RF Gain slightly on noisy bands until background hiss drops while signals stay clear."],
            ["DNR (Digital Noise Reduction)", "F-LIST / Soft Key + MULTI (1–15)", "Start gently at level 2–5 to calm white static/hiss without introducing watery DSP artifacts."],
            ["NB (Noise Blanker)", "F-LIST → NB + Menus 05-01..03", "Targets repetitive impulse spikes (ignition, electric fences, power-line arcs). Turn OFF when not needed to avoid adjacent-signal distortion."],
            ["DNF & NCH (Notch)", "F-LIST → DNF or NCH", "DNF automatically kills steady heterodyne whistles; manual NCH (width in Menu 12-04) lets you surgically null a carrier."],
            ["CNT (Contour) & APF", "F-LIST → CNT / APF + Menus 12-01..03", "Contour gently boosts or dips a slice of SSB audio; APF puts a sharp audio peak right on your CW pitch frequency."],
            ["AGC (Auto / Fast / Mid / Slow)", "F-LIST → AGC + Menus 01-01..03", "Use FAST or AUTO for CW and busy contests; MID or SLOW for relaxed SSB ragchewing."],
          ],
        },
      },
      {
        id: "rx-clarifier",
        title: "Clarifier: RIT & Instant Temporary XIT",
        modIds: activeMods(set, ["clar-xit"]),
        intro: hasClarXit
          ? "Tap [CLAR] for your normal Menu 05-18 Clarifier mode (typically RIT), or hold [CLAR] (~1 s) for instant temporary XIT without touching saved menus."
          : "Tap [CLAR] to engage the Clarifier mode saved in Menu 05-18 (RX, TX, or TRX) and turn MULTI to offset frequency.",
        steps: [
          {
            title: "Use RIT when a station answers off-frequency",
            detail: "Tap [CLAR], turn MULTI to tune the caller cleanly into your passband without moving your transmit frequency, and tap [CLAR] again when done. Hold MULTI while Clarifier is focused to zero the offset back to 0 Hz.",
            modIds: [],
          },
          ...(hasClarXit
            ? [
                {
                  title: "Engage temporary XIT on the fly (Hold [CLAR] ~1 s)",
                  detail: "From OFF, hold [CLAR] (~1 s) until the confirm beep to turn Clarifier ON directly in TX (XIT) mode. While ON, hold [CLAR] (~1 s) to flip RX ↔ TX keeping your offset intact. Saved Menu 05-18 stays untouched, and turning Clarifier OFF or changing bands clears the temporary override automatically.",
                  modIds: ["clar-xit"],
                },
              ]
            : []),
        ],
        lcd: hasClarXit
          ? {
              title: "Temporary XIT Active (05-18 Preserved)",
              isPatched: true,
              scene: {
                topLeft: "CW-U  VFO-A",
                topRight: "TEMP XIT",
                topRightAccent: "cyan",
                freq: "14.025.00",
                meterLabel: "S",
                meterFrac: 0.4,
                subLine: "CLAR TX +0150Hz · 05-18 untouched",
                subAccent: "cyan",
                softKeys: ["WDH", "SFT", "DNR"],
                clarTag: "CLA",
              },
            }
          : null,
        simDemo: hasClarXit ? "clar-xit" : "",
      },
    ],
  };

  // ── Chapter 5: Antennas, Tuning & Metering ─────────────────────────────────
  const ch5 = {
    number: 5,
    id: "antennas-metering",
    title: "Antennas, Tuning, Scope & Metering",
    shortTitle: "Antennas & Metering",
    summary:
      "Reading live TX/RX meters and supply voltage, band-scope auto scaling, Quick Tune, FC-50, and ATAS-120A" +
      (hasSweep ? " (plus bench-only SWR Sweep)." : "."),
    sections: [
      {
        id: "ant-meters",
        title: "Meters, Peak Holds & Supply Voltage",
        modIds: activeMods(set, ["voltmeter", "dual-tx-meter", "swr-hold", "s-meter-hold", "meter-avg"]),
        intro: "Keep an eye on output power, SWR, ALC, and battery voltage during every transmit cycle—especially on portable LiFePO4 packs.",
        steps: [
          {
            title: "Watch simultaneous TX meters",
            detail: hasDualTx
              ? "During transmit, the LCD automatically renders two live meter bars at once (such as PO + SWR or ALC + PO) and restores VFO-B cleanly as soon as you unkey. Select your primary meter pair via F-LIST → MTR."
              : "Choose your transmit meter (PO, ALC, COMP, SWR, ID, or VDD) via F-LIST → MTR.",
            modIds: activeMods(set, ["dual-tx-meter"]),
          },
          ...(hasVolt
            ? [
                {
                  title: "Monitor live DC supply voltage",
                  detail: "The top-right readout displays live DC input voltage on both receive and transmit (for example 13.8 V idle dipping to 13.3 V on key-down). A steep TX voltage drop warns early of a tired battery, loose Powerpole, or undersized lead.",
                  modIds: ["voltmeter"],
                },
              ]
            : []),
          ...(hasSwrHold || hasSMeterHold
            ? [
                {
                  title: "Peak holds for fast readings",
                  detail: [
                    hasSMeterHold &&
                      "S-Meter Hold is a TX-only reminder badge (separate from stock Menu 02-05 PEAK HOLD on the live RX/TX meter bar): during the first 5 seconds of transmit (configurable OFF / 3s–10s in Menu 19-09 TX SMETER HOLD), it displays the peak S-meter reading from your last 5 seconds of receive as a single plain non-inverted row (S0–S9 or +10–+60, no PK header) in the right badge column (R2, or R3 below NAR), clearing as soon as you unkey—key up to reply and glance at the frozen reading before giving a signal report.",
                    hasSwrHold &&
                      "SWR Hold displays the highest valid SWR from the transmission you just finished in plain non-inverted text preferring the right badge column (R2/R3) for 10 seconds after you unkey (configurable in Menu 19-08; cleared on next TX, retune, or mode/VFO change).",
                  ]
                    .filter(Boolean)
                    .join(" "),
                  modIds: activeMods(set, ["swr-hold", "s-meter-hold"]),
                },
              ]
            : []),
          ...(hasMeterAvg
            ? [
                {
                  title: "Read a 1-second rolling average marker (Menu 19-17 / CAT EX1917)",
                  detail: `Hold [F] (${holdMenu}) → Menu 19-17 METER AVG and choose RX (S-meter only) or RX+PO (S-meter plus primary TX PO; default OFF, [CLAR] resets to OFF). After 100 ms of settling, a subtle 2-column marker (white notch inside the live bar, faint tick beyond it) tracks the 1-second rolling average, automatically yields to stock 02-05 peak-hold, and resets on retune, mode/VFO/meter change, TX/RX transition, or popups.`,
                  modIds: ["meter-avg"],
                },
              ]
            : []),
        ],
        lcd: {
          title: hasDualTx ? "Simultaneous PO + SWR + Live Voltage" : "Transmit Metering",
          isPatched: hasDualTx || hasVolt,
          scene: {
            topLeft: "USB  TX",
            topRight: hasVolt ? "13.4V" : "PO",
            topRightAccent: hasVolt ? "cyan" : undefined,
            freq: "14.230.00",
            meterLabel: "PO",
            meterFrac: 0.72,
            secondMeterLabel: hasDualTx ? "SWR" : undefined,
            secondMeterFrac: hasDualTx ? 0.22 : undefined,
            secondMeterAccent: hasDualTx ? "amber" : undefined,
            subLine: hasDualTx ? undefined : "VFO-B  7.032.00",
            softKeys: ["WDH", "SFT", "DNR"],
          },
        },
      },
      {
        id: "ant-scope",
        title: "Using the Built-In LCD Band Scope",
        modIds: activeMods(set, ["scope-auto-level"]),
        intro: "Tap [F] → SCP (or assign SCP to a soft key) to survey band activity right on the front panel without a PC.",
        steps: [
          {
            title: "Configure span & sweep behavior",
            detail: "Tap [A] (SPAN) on the Scope screen to change sweep width, [B] (SWP) to trigger a sweep, and adjust automatic sweep interval in Menu 13-01.",
            modIds: [],
          },
          ...(hasScopeAuto
            ? [
                {
                  title: "Automatic noise-floor scaling (AUT)",
                  detail: "Tap [C] on the Scope screen to cycle LV1 → LV2 → LV3 → AUT (default ON, shown inverted). AUT measures each sweep's noise floor and stretches real signals across all 25 bar pixels while clamping quiet bands (10 m / 6 m) so static doesn't fill the screen.",
                  modIds: ["scope-auto-level"],
                },
              ]
            : []),
        ],
      },
      {
        id: "ant-tuning",
        title: hasSweep
          ? "Tuning an Antenna (Quick Tune, Audio Tone & Bench-Only SWR Sweep)"
          : "Tuning an Antenna (Quick Tune & Audio Tone)",
        modIds: activeMods(set, ["quick-tune", "swr-sweep", "swr-tone", "waitdefer", "atas-tune"]),
        intro: hasQuickTune
          ? "You no longer have to switch to CW, turn down Menu 16-03, key up, and restore your settings just to feed an external tuner."
          : "Use a low-power carrier (5–10 W in CW/AM/RTTY) when adjusting manual tuners or verifying resonance before running full power.",
        steps: [
          ...(hasQuickTune
            ? [
                {
                  title: "Quick Tune carrier (MODS → QTUNE)",
                  detail:
                    (hasSoftPages
                      ? "Tap [F] to the MODS page and select QTUNE (or press a bound QTUNE soft key). "
                      : "Tap [F] to the MODS page and select QTUNE. ") +
                    "Pressing the tool requests a CW carrier immediately. First check Menu 19-11 (5–10 W ceiling, default 5 W; 8–10 W helps some external ATUs sense RF reliably) and 19-12 (AUTO by default or fixed 2, 3, 5, 10, 15, 20, 25 or 30 s). Lower power limits still apply. AUTO stops on steady low indicated SWR or at 30 s and tolerates transient stock Hi-SWR while external ATUs hunt (hardware SWR/PLL fault alarms still abort). Choose fixed time to tune through a dip. Press MULTI again to cancel. STABLE does not confirm a match or a return to receive.",
                  modIds: activeMods(set, ["quick-tune", "softkey-pages"]),
                },
              ]
            : []),
          ...(hasSweep
            ? [
                {
                  title: "Bench-Only SWR Sweep (MODS → SWEEP — Shielded Load Only)",
                  detail:
                    "Bench only — NOT for on-air use. SWEEP transmits automatically on 41 frequencies (40–200 kHz, 1–5 kHz steps, 5 W ceiling), plotting 1.0–9.9:1 on auto-scaled 1–3, 1–5, or 1–11 graphs (clamping valid > 9.9 readings to 9.9 instead of aborting at >= 3.0:1) and showing centered [BACK] fault notices on genuine safety stops (DETECTOR CLIP, PLL UNLOCKED, CHECK SWR CAL, SWEEP ABORTED). Use a rated shielded load, never an antenna or analyzer. Update MAIN + PANEL together. Use simplex VFO with Split and Clarifier OFF on 160, 80, 40, 30, 20, 17, 15, 12, 10 or 6 m. The span narrows near band edges. Press MULTI to freeze and turn to inspect. RPT restarts after RX and clears the trace. Never leave it unattended. Simulator tested only.",
                  modIds: ["swr-sweep"],
                },
              ]
            : []),
          ...(hasSwrTone
            ? [
                {
                  title: "Eyes-free SWR Audio Tone (Menu 19-02 / CAT EX1902)",
                  detail:
                    "Enable or disable SWR Audio Tone in Menu 19-02 SWR TONE (CAT EX1902; default OFF, persisted). While running Quick Tune" +
                    (hasSweep ? " (or bench-only SWR Sweep into a shielded load)" : "") +
                    ", a falling local pitch (1040 Hz at 4.0:1+ down to 480 Hz at 1.0:1) lets you tune by ear while looking at your manual tuner knobs. Volume follows Menu 05-04 (0 mutes). Verify zero TX leakage on a 50 Ω dummy load before on-air use.",
                  modIds: ["swr-tone"],
                },
              ]
            : []),
          ...(hasWaitDefer
            ? [
                {
                  title: "FC-50 automatic tuner (WAIT Defer active)",
                  detail: "Set Menu 16-15 to EXT. With WAIT Defer installed, spinning the Main Dial keeps your frequency readable instead of being covered by the FC-50 WAIT overlay.",
                  modIds: ["waitdefer"],
                },
              ]
            : []),
          ...(hasAtas
            ? [
                {
                  title: "ATAS-120A mobile whip tuning (Menu 19-01 / CAT EX1901)",
                  detail: "Set Menu 16-15 to ATAS and pick your persisted SWR stop threshold (<=1.3, <=1.5 default, <=1.8, <=2.0, or MIN DIP) in Menu 19-01 ATAS TARGET (CAT EX1901) before starting a tune.",
                  modIds: ["atas-tune"],
                },
              ]
            : []),
        ],
        simDemo: hasQuickTune ? "quick-tune" : "",
      },
    ],
  };

  // ── Chapter 6: Operating Playbooks by Mode & POTA Activator ────────────────
  const ch6 = {
    number: 6,
    id: "playbooks",
    title: "Operating Playbooks by Mode & POTA Activator",
    shortTitle: "Mode & POTA Playbooks",
    summary: "End-to-end recipes for SSB, CW, Digital (FT8/JS8Call), and FM—plus dedicated POTA Activator playbooks by mode.",
    sections: [
      {
        id: "playbook-ssb",
        title: "SSB / Voice Playbook",
        modIds: activeMods(set, ["mode-select", "voice-memory-repeat", "dual-tx-meter"]),
        intro: "Clean, punchy SSB starts with proper sideband selection, sensible mic gain, and restrained speech processing.",
        steps: [
          {
            title: "Select SSB & sideband",
            detail: hasModeSelect
              ? `${openModeSelect} → SSB and pick AUTO (LSB below 10 MHz except 60 m, USB 10 MHz and up), or explicitly choose LSB/USB per band without altering Menu 11-07.`
              : `${openModeSelect} → SSB (stock AUTO uses LSB below 10 MHz and USB at 10 MHz and above; override globally in Menu 11-07 if needed).`,
            modIds: activeMods(set, ["mode-select"]),
          },
          {
            title: "Set Mic Gain, Processor & TX EQ",
            detail: "Switch MTR to ALC and speak normally into the mic; adjust Menu 16-07 (SSB Mic Gain) so voice peaks stay cleanly inside the ALC zone. Engage PRC (Speech Processor) gently for weak-signal DX, and shape voice EQ in Menus 15-01..18 if desired.",
            modIds: [],
          },
          {
            title: "Record & repeat voice CQ calls (CH1–CH5 / FH-2 1–5)",
            detail: hasVoiceRepeat
              ? "Enable Menu 05-11 (Voice Recording), tap [F] → MEM + CH1 to record a short CQ call, turn F-LIST PB ON for transmit playback, optionally adjust Menu 19-18 VMR DELAY (default 5s) and Menu 19-19 VMR REPEATS (default INF or 1–10), and either hold FH-2 keypad buttons 1–5 directly or assign CH1–CH5 to a plain [A]/[B]/[C] soft key (F-LIST, FH-2 MEM recording, direct frequency entry, and stock Menu 04-04 stay 100% stock). On idle USB/LSB simplex RX, hold ~1 s to repeat with a live top-right PLAY banner countdown; tap PTT or any front-panel/FH-2 key immediately when a station answers."
              : "Enable Menu 05-11, tap [F] → MEM + CH1 to record a voice message, enable F-LIST PB for transmit playback, and tap CH1 to play it back over the air.",
            modIds: activeMods(set, ["voice-memory-repeat"]),
          },
        ],
      },
      {
        id: "playbook-cw",
        title: "CW (Morse) Playbook",
        modIds: activeMods(set, ["softkey-pages", "modekeys", "clar-xit", "band-filters", "smart-cw-bkin"]),
        intro: hasSoftPages || hasModeKeys
          ? "Configure your keyer and break-in once, then let mode-specific soft keys keep CW speed, pitch, zero-in, and narrow filtering one tap away."
          : "Configure your keyer and break-in once, then let front-panel soft keys keep CW speed, pitch, zero-in, and narrow filtering one tap away.",
        steps: [
          {
            title: "Configure Keyer, Paddle Polarity & Break-In",
            detail: `Hold [F] (${holdMenu}) → Menu 04-01 (OFF for straight key, ELEKEY-A/B/Y or ACS for paddles), 04-02 (paddle polarity), 04-03 (dot/dash weight), and Menus 07-08 / 07-09 (SEMI vs FULL break-in and hang delay). Toggle KYR and BKI from F-LIST or your CW soft keys.`,
            modIds: [],
          },
          ...(hasSmartCwBkin
            ? [
                {
                  title: "Let semi-break-in hang follow paddle speed (Menu 07-09 / CAT EX0709)",
                  detail: `Menu 07-09 CW BK-IN DELAY defaults to AUTO 8d (displaying live ms like A8d 480ms at 20 WPM; [CLAR] resets to AUTO 8d). Scroll 07-09 through six dit-length AUTO presets (4d, 7d, 8d, 10d, 14d, 21d; clamped 120–1500 ms) or stock fixed 30msec–3000msec. Applies to live electronic-keyer paddle sending in simplex CW/CW-R with Menu 07-12 PC KEYING OFF while preserving CAT SD compatibility, 07-13 QSK delay isolation, and Operating Profiles persistence.`,
                  modIds: ["smart-cw-bkin"],
                },
              ]
            : []),
          {
            title: "Match Pitch & Narrow Filtering",
            detail: "Set your comfortable sidetone pitch with PTC (for example 600–700 Hz). Narrow WDH to 250–500 Hz and toggle APF (width in Menu 12-01) to lift weak signals out of adjacent QRM.",
            modIds: [],
          },
          {
            title: "Zero-Beat Hunting Stations",
            detail: "When answering a calling station (S&P), tap ZIN (CW Zero-In) while listening to snap your VFO frequency right onto their pitch—and watch the CW tuning LED (Menu 02-06) if enabled.",
            modIds: [],
          },
        ],
      },
      {
        id: "playbook-digital",
        title: "Digital Modes Playbook (FT8 / FT4 / JS8Call)",
        modIds: activeMods(set, ["data-wide-default", "dual-tx-meter", "shift-multi", "dynamic-power"]),
        intro: "Clean digital signals depend on DATA-U mode, full 3000 Hz receive passband, zero ALC overdrive, and conservative duty-cycle power.",
        steps: [
          {
            title: "Use DATA-U with 3000 Hz passband",
            detail: hasDataWide
              ? `${openModeSelect} → DATA. With DATA Mode 3000 Hz Default Width active, receive WIDTH starts at the full 3000 Hz waterfall window automatically instead of stock 500 Hz.`
              : `${openModeSelect} → DATA, then tap [F] → WDH and widen receive width from stock 500 Hz up to 3000 Hz so WSJT-X / JS8Call sees the full passband.`,
            modIds: activeMods(set, ["data-wide-default"]),
          },
          {
            title: "Verify Menu 08-xx & CAT setup",
            detail: "Set 08-01 = OTHERS, 08-03 = 1500 Hz, 08-04 = 1500 Hz, 08-09 = REAR, 08-10 = DAKY (or RTS/DTR matching your interface), 08-12 = USB, and Menu 05-06 = 38400 bps (match WSJT-X/flrig). Keep 08-05/08-07 cuts OFF for a flat waterfall.",
            modIds: [],
          },
          {
            title: "Dial clean ALC & thermal-safe power",
            detail: "Set Menu 16-03 (HF CW/FM/DATA Power) to 25–40 W for sustained FT8 duty cycles (fast via " +
              (hasShiftMulti ? "[F] + turn MULTI" : hasDynPower ? "MODS → PWR" : "Menu 16-03") +
              "), then adjust PC TX audio level / Menu 16-14 so ALC barely flickers while PO reaches your target watts.",
            modIds: activeMods(set, ["shift-multi", "dynamic-power"]),
          },
        ],
      },
      {
        id: "playbook-fm",
        title: "FM & Repeaters Playbook",
        modIds: [],
        intro: "The FT-891 covers 10 m and 6 m FM simplex and repeaters cleanly once FM quick functions are enabled.",
        steps: [
          {
            title: "Enable FM quick settings",
            detail: `Ensure Menu 05-10 (FM Quick Settings) is ENABLED so T/D, TNE, DCS, RPT, and REV appear in F-LIST when in FM mode.`,
            modIds: [],
          },
          {
            title: "Configure repeater shift & CTCSS/DCS",
            detail: "Verify offset in Menu 09-04 (28 MHz, typically 100 kHz) or 09-05 (50 MHz, typically 500 kHz or 1000 kHz). Tap [F] → RPT for +/- shift, T/D to enable tone/TSQ/DCS, TNE or DCS to pick the code, and REV to listen on the repeater input.",
            modIds: [],
          },
        ],
      },
      {
        id: "playbook-pota-cw",
        title: "POTA Activator Playbook — CW (Running vs. Hunting)",
        modIds: activeMods(set, ["softkey-pages", "modekeys", "clar-xit", "quick-tune", "swr-tone", "voltmeter", "band-filters", "band-key", "bandupdown", "shift-multi"]),
        intro: "Running a park pileup on CW uses a very different front-panel rhythm from hunting/S&P: when you are calling CQ POTA, hunters come to you—so CW keyer memories, speed, narrow filters, and RIT beat ZIN every time.",
        steps: [
          {
            title: "Pre-stage CW memories before you hit the trail",
            detail: "Set Menus 04-07..04-11 to TEXT (or MESSAGE to record with your paddles) and load CH1 = CQ POTA DE <CALL> K, CH2 = <CALL>, CH3 = 599 <STATE> <PARK> BK. Triggering CH1 saves your wrist through 40+ QSOs and keeps your spacing crisp while logging.",
            modIds: [],
          },
          {
            title: "Recommended CW POTA soft-key cockpit",
            detail: hasSoftPages
              ? `Put your high-frequency running controls on CW Page 1 (for example: [A] CH1 or KYR, [B] SPD, [C] WDH or APF) and keep utility tools on universal Page 2 (${page2Formatted}) via [F]+[CLAR]. Save ZIN for F-LIST or swap it in only when hunting P2Ps.`
              : hasModeKeys
                ? "Put your running controls on your CW bank ([A] CH1, [B] SPD, [C] WDH) so they appear automatically whenever you switch to CW, leaving ZIN in F-LIST for occasional P2P hunts."
                : "Put CH1, SPD, and WDH on [A]/[B]/[C] while running a park, and leave ZIN in F-LIST for occasional P2P hunting.",
            modIds: activeMods(set, ["softkey-pages", "modekeys", "quick-tune", "dynamic-power"]),
          },
          {
            title: "Taming a CW park pileup",
            detail: "Hold your transmit frequency steady (tap [PWR/LOCK] once spotted). Narrow WDH to 250–350 Hz and engage APF to separate overlapping callers. If a hunter calls slightly off your pitch, tap [CLAR] (RIT) and nudge MULTI instead of moving VFO—you stay right on your spotted frequency. Use " +
              (hasClarXit ? "Hold [CLAR] (~1 s) for quick temporary XIT only if you intentionally go split." : "Split only if a massive pileup demands it."),
            modIds: activeMods(set, ["clar-xit"]),
          },
          {
            title: "Quick band changes & P2P detours",
            detail: "Park your run frequency in [QMB] (hold 1 s) before chasing a spotted P2P. Hop bands with " +
              (hasBandKey ? "[BAND] (in UP-DN, [FAST]+[BAND] steps down)" : hasBandUp ? "[BAND] / [FAST]+[BAND]" : "[BAND]") +
              ", touch up your field antenna with " +
              (hasQuickTune ? "MODS → QTUNE (check 19-11 and 19-12 first" + (hasSwrTone ? " + optional Menu 19-02 SWR Audio Tone)" : ")") : "low-power CW") +
              ", tap ZIN to zero-beat the other activator fast, log the P2P, and jump back to your run band" +
              (hasBandFilters ? " with all CW filters restored intact." : "."),
            modIds: activeMods(set, ["band-key", "bandupdown", "quick-tune", "swr-tone", "band-filters"]),
          },
          {
            title: "Watch battery sag in real time",
            detail: hasVolt
              ? "Glance at top-right supply voltage during key-down; if a LiFePO4 pack nears 12.2 V under load, roll CW power back from 50 W to 15–25 W instantly with " +
                (hasShiftMulti ? "[F] + turn MULTI" : hasDynPower ? "MODS → PWR" : "Menu 16-03") +
                " to finish your activation cleanly."
              : "Monitor battery voltage via F-LIST → MTR (VDD) periodically and back down " +
                (hasShiftMulti ? "[F] + turn MULTI" : hasDynPower ? "MODS → PWR" : "Menu 16-03") +
                " if running on a small portable battery.",
            modIds: activeMods(set, ["voltmeter", "shift-multi", "dynamic-power"]),
          },
        ],
        lcd: {
          title: "POTA CW Running Cockpit",
          isPatched: hasSoftPages || hasVolt,
          scene: {
            topLeft: hasSoftPages ? "P1  CW-U  VFO-A" : "CW-U  VFO-A",
            topRight: hasVolt ? "13.3V" : "25W",
            topRightAccent: hasVolt ? "cyan" : undefined,
            freq: "14.062.00",
            meterLabel: "S",
            meterFrac: 0.42,
            subLine: "WDH 300Hz · APF ON · RIT +00Hz",
            softKeys: ["CH1", "SPD", "WDH"],
            clarTag: "CLA",
          },
        },
      },
      {
        id: "playbook-pota-ssb",
        title: "POTA Activator Playbook — SSB / Phone",
        modIds: activeMods(set, ["voice-memory-repeat", "quick-tune", "dual-tx-meter", "voltmeter", "softkey-pages", "dynamic-power", "shift-multi", "band-filters"]),
        intro: "Voice activations eat battery and vocal cords fast. Combine voice memory CQs, low-power antenna checks, and close SWR/battery monitoring for effortless park runs.",
        steps: [
          {
            title: "Antenna check & tune",
            detail: hasQuickTune
              ? "Check 19-11 and 19-12, then run MODS → QTUNE (defaults: 5 W ceiling and AUTO) while watching " +
                (hasDualTx ? "simultaneous PO + SWR bars" : "the SWR meter") +
                (hasSwrTone ? " (or listening to Menu 19-02 SWR Audio Tone while adjusting a manual tuner)" : "") +
                " before spotting yourself."
              : "Check SWR at low power before spotting yourself and bringing SSB power up.",
            modIds: activeMods(set, ["quick-tune", "dual-tx-meter", "swr-tone"]),
          },
          {
            title: "Save your voice with repeating CQ POTA",
            detail: hasVoiceRepeat
              ? "Record a crisp 4–5 s 'CQ Parks on the Air, CQ POTA, <CALL>, <PARK>' into CH1 (Menu 05-11 enabled), turn F-LIST PB ON for transmit playback, set your listening pause in Menu 19-18 VMR DELAY (for example 5s–10s) and repeat count in Menu 19-19 VMR REPEATS (INF default or 1–10), and assign CH1 to a plain [A]/[B]/[C] soft key. On idle USB/LSB simplex RX, hold that CH1 soft key (~1 s) to start repeating CQ with a live top-right PLAY banner countdown; listen between loops and squeeze PTT or tap any key immediately when a hunter calls."
              : "Record your CQ POTA call into CH1 (Menu 05-11 enabled), turn F-LIST PB ON, and tap CH1 between listening intervals.",
            modIds: activeMods(set, ["voice-memory-repeat"]),
          },
          {
            title: "Recommended SSB POTA soft-key cockpit",
            detail:
              (hasSoftPages
                ? `Keep [A] WDH, [B] DNR, [C] CH1 (or SFT) on SSB Page 1 so you can slice off adjacent splatter and fire CQ calls one-handed, with Page 2 holding ${page2Formatted} via [F]+[CLAR]. `
                : hasModeKeys
                  ? "Keep WDH, DNR, and CH1 on your SSB soft-key bank while running a park. "
                  : "Keep WDH, DNR, and CH1 on [A]/[B]/[C] while running SSB at a park. ") +
              (hasShiftMulti
                ? "Use [F] + turn MULTI to scale power (e.g. 50 W → 25 W) as your battery drains."
                : hasDynPower
                  ? "Use MODS → PWR to scale power (e.g. 50 W → 25 W) as your battery drains."
                  : `Use Menu 16-01 (HF SSB Power, via Hold [F] ${holdMenu}) to scale power as your battery drains.`),
            modIds: activeMods(set, ["softkey-pages", "modekeys", "quick-tune", "dynamic-power", "shift-multi"]),
          },
        ],
      },
      {
        id: "playbook-pota-digital",
        title: "POTA Activator Playbook — Digital (FT8 / JS8Call)",
        modIds: activeMods(set, ["profiles", "data-wide-default", "dual-tx-meter", "voltmeter", "shift-multi"]),
        intro: "Field digital activations reward repeatable zero-fiddle setup: one profile recall, full 3000 Hz passband, and cool 20–30 W transmit power.",
        steps: [
          {
            title: "One-step field recall",
            detail: hasProfiles
              ? "Save your verified home Digital configuration into a MODS → PROFL slot before heading out. At the picnic table, recall that slot (short MULTI press) to restore DATA-U, filters, power, and Menu 08-xx audio/PTT routing. Operating Profiles deliberately leaves CAT settings (Menus 05-06 through 05-08) untouched, so verify CAT baud separately if you changed it."
              : "Save a Digital preset JSON in Presets (presets.html) or verify Menus 08-01..12 before heading to the park.",
            modIds: activeMods(set, ["profiles"]),
          },
          {
            title: "Verify passband, ALC & heat",
            detail: (hasDataWide ? "DATA mode opens at 3000 Hz width automatically. " : "Widen WDH to 3000 Hz in DATA mode. ") +
              "Keep HF DATA power (Menu 16-03) around 20–30 W for portable batteries and continuous 15-second TX cycles, watching " +
              (hasDualTx ? "Dual TX Meters (ALC + PO)" : "ALC and PO meters") +
              (hasVolt ? " alongside top-right live voltage." : "."),
            modIds: activeMods(set, ["data-wide-default", "dual-tx-meter", "voltmeter"]),
          },
        ],
      },
    ],
  };

  // ── Chapter 7: Profiles, Shortcuts & Presets ───────────────────────────────
  const ch7 = {
    number: 7,
    id: "profiles-presets",
    title: "Profiles, Shortcuts & Presets",
    shortTitle: "Profiles & Presets",
    summary: "Saving station setups with on-radio Profiles, customizing front-panel keys, and sharing portable JSON presets.",
    sections: [
      {
        id: "profiles-on-radio",
        title: "On-Radio Operating Profiles (PROFL)",
        modIds: activeMods(set, ["profiles"]),
        intro: hasProfiles
          ? profilesDimmersLocal
            ? "Operating Profiles gives you 4 operating setups right on the MODS page—switch between Home SSB, POTA CW, Field FT8, or Day/Night illumination in two seconds while keeping calibration, CAT port settings, and LCD contrast station-global."
            : "Operating Profiles gives you 4 operating setups right on the MODS page—switch between Home SSB, POTA CW, Field FT8, and 6 m FM in two seconds while keeping calibration, CAT port settings, and display settings station-global."
          : "Install Operating Profiles (included in Recommended firmware) to save and recall 4 operating setups directly from the front panel.",
        steps: hasProfiles
          ? [
              {
                title: "Open PROFL",
                detail: hasSoftPages
                  ? "Tap [F] through F-LIST to the MODS page, turn MULTI to PROFL, and push and release MULTI—or bind PROFL directly to a plain soft key (A/B/C), Favorite ([F]+A/B/C), or Shift MULTI ([F]+push MULTI)."
                  : "Tap [F] through F-LIST to the MODS page, turn MULTI to PROFL, and push and release MULTI (or bind PROFL to [F]+A/B/C with Menu Favorites or [F]+push MULTI with Shift MULTI).",
                modIds: activeMods(set, ["profiles", "softkey-pages"]),
              },
              {
                title: "Recall or Save a slot (SSB / CW / FT8 / USR)",
                detail: profilesDimmersLocal
                  ? "Turn MULTI to highlight one of the 4 slots (names are labels only; slots start EMPTY). Short-press MULTI to load a saved slot, or hold MULTI (~1 s) until SAVED to overwrite that slot with your current mode, power, audio/TX EQ, mode menus, and display dimmers. Station-global settings stay protected (see table below)."
                  : "Turn MULTI to highlight one of the 4 slots (names are labels only; slots start EMPTY). Short-press MULTI to load a saved slot, or hold MULTI (~1 s) until SAVED to overwrite that slot with your current mode, power, audio/TX EQ, and mode menus. Station-global settings stay protected (see table below).",
                modIds: ["profiles"],
              },
            ]
          : [
              {
                title: "Alternative on Stock firmware",
                detail: "Without Operating Profiles, use Presets (presets.html) over USB CAT to save and reapply named Menu bundles from a laptop or tablet.",
                modIds: [],
              },
            ],
        table: hasProfiles
          ? {
              headers: ["Category", "Scope", "Settings & Why"],
              rows: [
                [
                  "Power & TX audio",
                  "Profile-local",
                  "Menus 16-01–16-22 and 15-01–15-18: RF power limits (including shared 16-03 HF PWR), mic/data gains, tuner select (16-15), VOX, and TX EQ / P-EQ—so SSB, CW, FT8, and QRP/POTA each recall their own levels and audio routing.",
                ],
                [
                  "Mode & RX DSP",
                  "Profile-local",
                  "Menus 01-xx, 03-xx, 04-xx, 06-xx–14-xx: AGC delays, DVS levels, keyer type/weight, CW break-in/QSK/PC keying, DATA mode/shift/in/PTT/BFO, SSB mic/BFO/PTT/TX BPF (11-09), RX DSP contour/notch/APF, scope, and dial steps.",
                ],
                [
                  "Display dimmers",
                  profilesDimmersLocal
                    ? "Profile-local (1.1.0+)"
                    : profilesVersionLabel
                      ? `Station-global (shipped ${profilesVersionLabel})`
                      : "Station-global (protected)",
                  profilesDimmersLocal
                    ? "Menus 02-02 KEY BACKLIT, 02-03 LCD DIMMER, and 02-04 TX/BUSY LED switch live per profile so Day / Bright-Sun POTA and Night / Shack profiles work cleanly (earlier profiles builds kept all 02-xx settings global)."
                    : `Menus 02-02 KEY BACKLIT, 02-03 LCD DIMMER, and 02-04 TX/BUSY LED stay untouched on recall in currently shipped profiles${profilesVersionLabel ? ` (${profilesVersionLabel})` : ""}; profiles 1.1.0+ moves these three illumination dimmers to profile-local for Day/Night setups once published.`,
                ],
                [
                  "Mode & toggles",
                  "Profile-local",
                  "Active RX mode (USB/LSB/CW/DATA-U, etc.), PROC/MEQ/MONI flags and monitor levels, VOX/KEYER on/off, CW speed and pitch, speech processor level, and MTR transmit meter.",
                ],
                [
                  "VFO & RX filters",
                  hasBandFilters
                    ? "Stock / band-filters"
                    : hasIfShift
                      ? "Stock / ifshift_preserve"
                      : "Not saved by profiles",
                  hasBandFilters
                    ? "Profiles leave VFO frequencies and band stacks alone; Per-Band Filter & DSP Memory preserves WIDTH, SHIFT, DNR, Notch, APF, and Clarifier across band hops and VFO A/B swaps without fighting profile recall."
                    : hasIfShift
                      ? "Profiles leave VFO frequencies and band stacks alone; IF-SHIFT / WIDTH Preserve keeps SSB WIDTH and SHIFT across band changes, while other live RX filter/DSP overrides remain outside profile slots."
                      : "Profiles leave VFO frequencies, band stacks, and live RX filter overrides alone; stock firmware keeps separate WIDTH/SHIFT per mode on the current band, but band changes and VFO A/B swaps reset live RX filter overrides unless Per-Band Filter & DSP Memory is installed.",
                ],
                [
                  "Calibration & mem",
                  "Station-global (protected)",
                  "Menu 05-17 REF FREQ ADJ oscillator calibration and memory group counts belong to the physical radio and memory map, never to an operating profile.",
                ],
                [
                  "CAT & emergency",
                  "Station-global (protected)",
                  "Menus 05-06 CAT RATE, 05-07 CAT TOT, 05-08 CAT RTS, and 16-23 EMG never change on recall so an active WSJT-X, flrig, or logger serial session cannot drop mid-operation.",
                ],
                [
                  "Contrast & UI",
                  "Station-global (protected)",
                  "Menu 02-01 LCD CONTRAST sets LCD glass viewing-angle bias (and must stay 1–15); 02-05 peak hold, 02-06 ZIN LED, and 02-07 pop-up menu stay consistent across profiles.",
                ],
                [
                  "Station & VFO state",
                  "Station-global (protected)",
                  "Menus 05-04 Beep level, 05-05 RF/SQL ring, 05-19 APO, 05-20 Fan control, CW contest serial flags, SPLIT state, and active VFO (A/B) stay untouched on recall.",
                ],
              ],
            }
          : null,
        callouts: hasProfiles
          ? [
              {
                title: "Profiles are not a full FRAM backup",
                body: profilesDimmersLocal
                  ? "Recalling a profile intentionally preserves hardware calibration, CAT serial settings, LCD contrast, VFO frequencies, and SPLIT. Keep a full FRAM backup before major firmware updates, and check power, mode, and audio routing before transmitting."
                  : "Recalling a profile intentionally preserves hardware calibration, CAT serial settings, display settings, VFO frequencies, and SPLIT. Keep a full FRAM backup before major firmware updates, and check power, mode, and audio routing before transmitting.",
                modIds: ["profiles"],
              },
            ]
          : [],
        simDemo: hasProfiles ? "profiles" : "",
      },
      {
        id: "profiles-customize",
        title: "Customizing Soft Keys, Favorites & Shift MULTI",
        modIds: activeMods(set, ["softkey-pages", "modekeys", "menu-favorites", "shift-multi"]),
        intro: "Every shortcut layer can be customized directly at the front panel—or planned offline with zero button-fiddling in Presets.",
        steps: [
          {
            title: "Rebind [A] / [B] / [C] soft keys",
            detail: hasSoftPages
              ? "In F-LIST, highlight any function and hold [A], [B], or [C] to assign it to the current page/mode bank (flip P1 ↔ P2 first with [F]+[CLAR]). In Menu browse, tap [A]/[B]/[C], check the bank prompt (~0.25 s), and tap again to bind a numbered Menu." +
                (hasModsGrid
                  ? ` On the MODS page, tap [CLAR] then hold [A]/[B]/[C] to bind the MODS grid${bindableModsTools.length ? ` (or hold directly on ${bindableModsTools.join("/")})` : ""}.`
                  : "")
              : hasModeKeys
                ? "Switch to your target operating mode (SSB, CW, DATA, FM), open F-LIST, highlight a function, and hold [A], [B], or [C]—it saves immediately for that mode."
                : "Tap [F] to open F-LIST, turn MULTI to a function, and hold [A], [B], or [C] until the beep.",
            modIds: activeMods(set, ["softkey-pages", "modekeys"]),
          },
          ...(hasFav
            ? [
                {
                  title: "Rebind [F] + [A] / [B] / [C] Menu Favorites",
                  detail: `Hold [F] (${holdMenu}) to open Menu, scroll to any item (01-01 through 16-23) in browse mode (not editing), and hold [A], [B], or [C] (~1 s, without [F]) until it beeps. In F-LIST${hasDynPower ? " or MODS → PWR" : ""}, highlight a supported action and press [F] + [A], [B], or [C].`,
                  modIds: ["menu-favorites"],
                },
              ]
            : []),
          ...(hasShiftMulti
            ? [
                {
                  title: "Rebind Shift MULTI ([F] + turn MULTI)",
                  detail: "Assign any Menu (01-01–16-23) or adjustable F-LIST parameter via front-panel rebinding or visually on presets.html.",
                  modIds: ["shift-multi"],
                },
              ]
            : []),
          {
            title: "Plan, back up & share layouts in Presets",
            detail: "Open Presets (presets.html) to visually design button banks and Menu settings offline, export portable JSON files, inspect shortcuts inside a FRAM backup, or connect over USB CAT to read and write your radio safely.",
            modIds: [],
          },
        ],
      },
    ],
  };

  // ── Chapter 8: Computer Control (CAT) & Panadapter ─────────────────────────
  const ch8 = {
    number: 8,
    id: "cat-panadapter",
    title: "Computer Control (CAT) & Panadapter",
    shortTitle: "CAT & Panadapter",
    summary: "USB serial setup, build identification over CAT, Open Firmware CAT extensions, and optional ±24 kHz DSP-FFT panadapter.",
    sections: [
      {
        id: "cat-setup",
        title: "USB Serial Port Setup",
        modIds: activeMods(set, ["cat-queue-sync"]),
        intro: "One USB cable carries CAT control, firmware identification, Presets sync, and optional CW/PTT keying.",
        steps: [
          {
            title: "Match CAT baud rate & handshaking",
            detail: `Hold [F] (${holdMenu}) → Menu 05-06 CAT RATE (stock default 4800 bps; 38400 bps is strongly recommended for WSJT-X, loggers, and panadapter), 05-07 CAT TOT (10 ms or 100 ms), and 05-08 CAT RTS (match your software; DISABLE is simplest when not using hardware flow control).`,
            modIds: [],
          },
          {
            title: "Choose the Enhanced port & keep PGM RIGHT",
            detail: "Select the Silicon Labs CP2105 Enhanced COM port for CAT commands. Always keep the rear PGM switch RIGHT for normal CAT sessions, and close other CAT apps (WSJT-X, flrig, loggers) before using Web Flasher, My Firmware, or Presets. If an app left Auto Information (AI1;) enabled, power-cycle the radio to return to AI0;.",
            modIds: [],
          },
          ...(hasCatQueueSync
            ? [
                {
                  title: "Back-to-back CAT commands stay synchronized automatically",
                  detail: "CAT RX Queue Interrupt-Race Fix is active on MAIN: each queued ;-terminated CAT command is copied out before advancing head/count atomically under brief SCI4 masking, eliminating spurious ?;?; desyncs from rapid rig-control bursts with no menu or setup required.",
                  modIds: ["cat-queue-sync"],
                },
              ]
            : []),
        ],
      },
      {
        id: "cat-extensions",
        title: "CAT Commands & Open Firmware Extensions",
        modIds: [
          ...new Set([
            ...activeMods(set, ["voltmeter", "menu-favorites", "smart-cw-bkin", "smart-quick-dial", "quickdial_fine", "vfo-dial-steps", "scope", "cat-atas-tune", "cat-dvs-upload", "wspr-beacon", "sotamat"]),
            ...activeCustomMenus.map((i) => i.modId),
          ]),
        ],
        intro: "All stock Yaesu FT-891 CAT commands work identically (with the active build adding clean, read-friendly extensions below).",
        table: {
          headers: ["Command", "What It Does", "Source"],
          rows: [
            ["VS;", "Returns extended firmware build identity (date, commit, Menu 18-01 code, active mods) for My Firmware (decoder.html).", ordered.length > 0 ? "Open Firmware" : "Stock returns ?;"],
            ...(hasVolt ? [["RM8;", "Returns live DC supply voltage in tenths of a volt (for example 138 = 13.8 V).", "Voltmeter"]] : []),
            ...(hasFav
              ? (() => {
                  const fkTargets = [
                    "Menu Favorites",
                    hasSoftPages || hasModeKeys ? "soft-key banks" : "plain soft keys",
                    ...(hasShiftMulti ? ["Shift MULTI"] : []),
                  ];
                  const fkList =
                    fkTargets.length === 2
                      ? `${fkTargets[0]} and ${fkTargets[1]}`
                      : `${fkTargets.slice(0, -1).join(", ")}, and ${fkTargets[fkTargets.length - 1]}`;
                  return [[
                    "FK…;",
                    `Configuration protocol provided by Menu Favorites and used by Presets (presets.html) to inspect and update ${fkList}.`,
                    "Menu Favorites",
                  ]];
                })()
              : []),
            ...(hasSmartCwBkin
              ? [["EX07090004;–EX07090021;", "Selects Smart CW Break-In AUTO dit presets (0004=4d, 0007=7d, 0008=8d default, 0010=10d, 0014=14d, 0021=21d) ahead of stock 0030–3000 ms; SDxxxx; switches to FIXED.", "Smart CW Break-In"]]
              : []),
            ...(hasSmartQDial
              ? [["EX14010;–EX14016;", "Selects Quick Dial step (0=1kHz, 1=5kHz, 2=10kHz, 3=50kHz, 4=100kHz, 5=500kHz, 6=AUTO default).", "Smart Quick Dial"]]
              : hasFineQDial
                ? [["EX14010;–EX14015;", "Selects Quick Dial step (0=1kHz, 1=5kHz, 2=10kHz default, 3=50kHz, 4=100kHz, 5=500kHz).", "Fine Quick Dial"]]
                : []),
            ...(hasVfoSteps
              ? [["EX1402 / EX1403 / EX1405", "Accepts extended VFO dial step indices (0–5 on 14-02/14-05; 0–3 on 14-03 preserving stock numbering).", "VFO Dial Steps"]]
              : []),
            ...(has(set, "cat-dvs-upload")
              ? [["DS01…;", "USB CAT voice memories CH1–CH5. MAIN + DSP 02-05 (CS4270) only. Never downgrade. On idle receive use dvs_upload.py to probe, then download a backup before upload erases the channel. Processed uses the TX audio chain; Raw bypasses it. Simulator tested only.", "DVS over USB CAT"]]
              : []),
            ...(hasCatAtas
              ? [["AC / ATAS CAT", "Triggers and monitors ATAS-120A tuning directly over CAT.", "CAT ATAS Tune"]]
              : []),
            ...(hasWspr
              ? [["BM; / BMC / BMB / DT1", "Controls and configures standalone WSPR-2 Beacon (arm/disarm, callsign + grid, custom 11-band mask, UTC time sync). Transmits RF automatically — simulator tested only.", "WSPR Beacon"]]
              : []),
            ...(hasSotamat
              ? [["SF; / SF1 / SF0 / SFS / SFT / SFC / SFM / SFP / SFX", "Controls and configures standalone SOTAmāt FT8 self-spotter (start/abort bursts, UTC sync/time, callsign, active & 4 favorite suffixes, custom Free Text override). Transmits RF automatically — simulator tested only.", "SOTAmāt FT8 Spotter"]]
              : []),
            ...(hasScopeFft
              ? [["ZS301; / ZS7; / ZS300;", "Arms DSP-FFT panadapter stream, polls 512-bin (±24 kHz) spectrum frames (~5–6 fps at 38400 bps), and disarms cleanly.", "Panadapter (DSP-FFT)"]]
              : []),
            ...(activeCustomMenus.length > 0
              ? [[
                  activeCustomMenus.length === 1
                    ? `${activeCustomMenus[0].cat};`
                    : `${activeCustomMenus[0].cat};–${activeCustomMenus[activeCustomMenus.length - 1].cat};`,
                  `Reads and writes Group 19 (MODS) Menu Bus settings for this build (${activeCustomMenus.map((i) => `${i.menu} ${i.title}`).join(", ")}). Menu Bus 1.1+ also supports EX1900; (24-hex accept-defaults bitmap) and EX1900R<NN>; (single-slot reset to accept defaults). Uninstalled or read-only writes return ?;.`,
                  "Menu Bus",
                ]]
              : []),
          ],
        },
      },
    ],
  };

  return [ch3, ch4, ch5, ch6, ch7, ch8];
}
