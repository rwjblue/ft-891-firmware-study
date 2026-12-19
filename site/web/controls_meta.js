/**
 * Pure control metadata, dynamic mod-aware legends, Stock vs. Patched inspector
 * copy, and keyboard shortcut mapping for the FT-891 browser simulator.
 * Zero DOM dependencies so it is directly unit-tested in Node (test_wasm.mjs).
 *
 * Clean-room MIT implementation.
 */

import { PATCH_BY_ID } from "./catalog.js";

export const KEY_IDS = Object.freeze({
  MULTI_PUSH: 0,
  F: 1,
  A: 2,
  B: 3,
  CLAR: 4,
  C: 5,
  QMB: 6,
  MA: 7,
  AM: 8,
  VM: 9,
  AB: 10,
  BAND: 11,
  FAST: 12,
  POWER: 13,
});

export const ONE_SHOT_F_TARGETS = Object.freeze(
  new Set([KEY_IDS.A, KEY_IDS.B, KEY_IDS.C, KEY_IDS.CLAR, KEY_IDS.VM, KEY_IDS.AM])
);

export const ONE_SHOT_FAST_TARGETS = Object.freeze(new Set([KEY_IDS.BAND]));

function hasPatch(selectedPatchIds, id) {
  if (!selectedPatchIds) return false;
  if (typeof selectedPatchIds.has === "function") return selectedPatchIds.has(id);
  return Array.isArray(selectedPatchIds) && selectedPatchIds.includes(id);
}

// Only preview subscribers draw labels. A chord (such as ATAS) can work
// without providing any preview of its own.
export function shiftPreview(ids) {
  const labels = [];
  if (hasPatch(ids, "menu-favorites")) labels.push("A/B/C favorites");
  if (hasPatch(ids, "softkey-pages")) labels.push("PG2 or PG1 above CLAR");
  if (hasPatch(ids, "shift-multi")) labels.push("the MLT setting");
  return labels.join(", ");
}

export function shiftHint(ids) {
  const bindings = [];
  if (hasPatch(ids, "menu-favorites")) bindings.push("A/B/C for favorites");
  if (hasPatch(ids, "softkey-pages")) bindings.push("CLAR for pages");
  if (hasPatch(ids, "atas-tune")) bindings.push("V/M for ATAS");
  if (hasPatch(ids, "swr-tone")) bindings.push("A→M for SWR Tone");
  if (hasPatch(ids, "shift-multi")) bindings.push("turn MULTI for the assigned setting");
  return bindings.length ? "Shift: " + bindings.join(" · ") + "." : "No Shift shortcuts in this selection.";
}

/**
 * Compute dynamic operator labels and Stock vs. Patched inspector copy
 * for any front-panel key or rotary knob given the currently active mod pack.
 */
export function getControlInfo(controlId, selectedPatchIds = new Set()) {
  const hasKeyBus = hasPatch(selectedPatchIds, "key-bus");
  const hasMenuFav = hasPatch(selectedPatchIds, "menu-favorites");
  const hasSoftPages = hasPatch(selectedPatchIds, "softkey-pages");
  const hasModeKeys = hasPatch(selectedPatchIds, "modekeys");
  const hasShiftMulti = hasPatch(selectedPatchIds, "shift-multi");
  const hasProfiles = hasPatch(selectedPatchIds, "profiles");
  const hasQuickTune = hasPatch(selectedPatchIds, "quick-tune");
  const hasSweep = hasPatch(selectedPatchIds, "swr-sweep");
  const hasDynamicPower = hasPatch(selectedPatchIds, "dynamic-power");
  const canBindMods = hasSoftPages && (hasProfiles || hasQuickTune || hasSweep || hasDynamicPower);
  const hasAtasTune = hasPatch(selectedPatchIds, "atas-tune");
  const hasBandUp = hasPatch(selectedPatchIds, "bandupdown");
  const hasPicker = hasPatch(selectedPatchIds, "mode-select");
  const pickerHelp = "Choose SSB for LSB / AUTO / USB. Turn either knob (VFO dial moves 4× faster), then click MULTI or press BAND to choose (F or PTT cancels). Lists stay open until you choose. AUTO starts selected. Saves per band and VFO and restores Menu 11-07 to AUTO.";
  const hasBandFilters = hasPatch(selectedPatchIds, "band-filters");
  const hasSmartQuickDial = hasPatch(selectedPatchIds, "smart-quick-dial");
  const hasQuickDial = hasPatch(selectedPatchIds, "quickdial_fine");
  const hasVfoSteps = hasPatch(selectedPatchIds, "vfo-dial-steps");
  const hasClarXit = hasPatch(selectedPatchIds, "clar-xit");
  const hasScopeAutoLevel = hasPatch(selectedPatchIds, "scope-auto-level");
  const hasSwrTone = hasPatch(selectedPatchIds, "swr-tone");
  const hasVoiceRepeat = hasPatch(selectedPatchIds, "voice-memory-repeat");
  const hasUs60m = hasPatch(selectedPatchIds, "us-60m-vfo");
  const hasWaitDefer = hasPatch(selectedPatchIds, "waitdefer");
  const hasDualTx = hasPatch(selectedPatchIds, "dual-tx-meter");
  const hasVolt = hasPatch(selectedPatchIds, "voltmeter");

  switch (controlId) {
    case "f":
      return {
        id: "f",
        keyId: KEY_IDS.F,
        label: "[F]",
        keycap: "F",
        sublabel: hasKeyBus ? "SHIFT" : "F-LIST",
        shiftSublabel: hasKeyBus ? "HELD" : "",
        stock: "Quick tap opens F-LIST · Hold 1s opens the numbered Menu.",
        patched: hasKeyBus
          ? "Tap to cycle F-LIST. Hold briefly for Shift or 2 s for Menu." +
            (hasSweep || hasProfiles || hasQuickTune ? " Tap through to MODS and select a tool with MULTI." : "")
          : "Same as Stock (enable [F]-Shift Layer to unlock Shift chords).",
        gesture: "Click to open F-LIST. Hold for Menu.",
        modEnhanced: hasKeyBus,
      };

    case "hold-f":
      return {
        id: "hold-f",
        keyId: KEY_IDS.F,
        label: "Hold [F]",
        keycap: "Hold F",
        sublabel: hasKeyBus ? "1-SHOT" : "SHIFT",
        shiftSublabel: "ACTIVE",
        stock: "Holds the [F] button down continuously (opens Menu after ~1s on Stock).",
        patched: hasKeyBus
          ? shiftHint(selectedPatchIds)
          : "Holds [F] down so you can test multi-key combos with a single pointer or touchscreen.",
        gesture: "Click once to hold [F]. Press Esc to release.",
        modEnhanced: hasKeyBus,
      };

    case "a":
    case "b":
    case "c": {
      const letter = controlId.toUpperCase();
      const keyId =
        controlId === "a" ? KEY_IDS.A : controlId === "b" ? KEY_IDS.B : KEY_IDS.C;
      const favLabel = controlId === "a" ? "KEY" : controlId === "b" ? "HSP" : "BFO";
      const favDesc =
        controlId === "a"
          ? "Keyer Type (04-01)"
          : controlId === "b"
            ? "HF SSB Power (16-01)"
            : "SSB BFO (11-07)";
      const parts = [];
      if (hasMenuFav) parts.push(`[F]+[${letter}] defaults to ${favLabel} (${favDesc}).`);
      if (hasMenuFav) {
        if (controlId === "b") parts.push("Rebind to any power setting (16-01 through 16-06). Check the name before turning.");
        if (controlId === "c") parts.push("SSB BFO is global, not per VFO.");
        parts.push("On RX, release F and check the value. Turn MULTI to adjust and save.");
      }
      if (hasSoftPages) parts.push(`Page 1 switches automatically by mode (SSB, CW, DATA, FM/AM); flip to universal Page 2 with [F]+[CLAR]. In Menu browse, tap [${letter}], check the bank, wait at least 0.25 s for the prompt, then tap [${letter}] again to save. Hold in F-LIST to replace.`);
      if (canBindMods) {
        const txTools = [hasQuickTune && "QTUNE", hasSweep && "SWEEP"].filter(Boolean);
        parts.push(`On MODS, tap [CLAR] then hold [${letter}] to bind the grid.`);
        if (hasDynamicPower) parts.push(`Hold [${letter}] on PWR to bind dynamic TX power (16-01..16-06).`);
        if (txTools.length) parts.push(`Hold [${letter}] on ${txTools.join(" or ")} to bind the tool instead. A fresh press on RX can transmit.`);
      }
      if (hasVoiceRepeat) parts.push("With CH1–CH5 bound on USB/LSB simplex (F-LIST PB on, Menu 04-04 set), long-hold (~1 s) to repeat voice CQ up to 5 times; tap stays one-shot.");
      if (controlId === "c" && hasScopeAutoLevel) parts.push("On Band Scope, tap [C] to cycle LV1 → LV2 → LV3 → AUT (inverted auto noise-floor tracking and contrast scaling; defaults ON).");
      if (hasModeKeys) parts.push("Per-Mode Soft Keys keeps separate sets for SSB, CW, DATA, and FM/AM.");
      return {
        id: controlId,
        keyId,
        label: `[${letter}]`,
        keycap: letter,
        sublabel: hasMenuFav ? `[F]=${favLabel}` : hasSoftPages ? "PG 1/2" : hasModeKeys ? "PER-MODE" : "",
        shiftSublabel: hasMenuFav ? favLabel : "",
        stock: `Triggers the ${letter === "A" ? "1st" : letter === "B" ? "2nd" : "3rd"} soft-key label shown directly above on the LCD.`,
        patched: parts.length > 0 ? parts.join(" ") : "Same as Stock soft key.",
        gesture: `Click [${letter}], click the LCD label directly above it, or press keyboard ${letter}.`,
        modEnhanced: parts.length > 0,
      };
    }

    case "clar": {
      const clarParts = [];
      if (hasClarXit) {
        clarParts.push("On RX, short-press on release toggles Clarifier in your saved Menu 05-18 mode; hold ~1 s from OFF for temporary TX (XIT) or while ON to flip RX ↔ TX without modifying 05-18.");
      } else if (hasSoftPages) {
        clarParts.push("On RX, tap to toggle Clarifier.");
      }
      if (hasSoftPages) {
        clarParts.push("P1/P2 on the left shows the current page. Hold [F] + tap [CLAR] to flip pages (previews PG2/PG1 above [CLAR])." +
          (canBindMods ? " On MODS, tap for BIND MODS: A B C. Tap again to cancel." : ""));
      }
      return {
        id: "clar",
        keyId: KEY_IDS.CLAR,
        label: "CLAR",
        keycap: "R",
        sublabel: hasClarXit ? "HOLD=XIT" : hasSoftPages ? "[F]=PAGE" : "RIT",
        shiftSublabel: hasSoftPages ? "PAGE" : "",
        stock: "Toggles Clarifier (RIT) shown in the 4th soft-key box above.",
        patched: clarParts.length > 0
          ? clarParts.join(" ")
          : "Same as Stock (enable Clarifier XIT Toggle or Hybrid Soft Keys).",
        gesture: "Click CLAR (or press R)." + (hasClarXit ? " Hold ~1 s for XIT toggle." : "") + (hasSoftPages ? " Use Hold [F] + CLAR to flip pages." : ""),
        modEnhanced: hasSoftPages || hasClarXit,
      };
    }

    case "band":
      return {
        id: "band",
        keyId: KEY_IDS.BAND,
        label: "BAND",
        keycap: "D",
        sublabel: hasBandUp ? "↑ / FAST+↓" : "BAND/MODE",
        shiftSublabel: "",
        fastSublabel: hasBandUp ? "BAND ↓" : "",
        stock: "Tap to select a band with the main dial · Hold ~1 s for MODE SELECT.",
        patched: (() => {
          const notes = [];
          if (hasBandUp) {
            notes.push("Tap for Band Up · [FAST]+[BAND] for Band Down (both blocked during TX) · Hold [BAND] alone for MODE SELECT.");
          }
          if (hasPicker) notes.push(pickerHelp);
          if (hasBandFilters) {
            notes.push("Per-Band Filters keeps IF Width, Shift, DNR, Notch, APF & Clarifier intact across band hops.");
          }
          return notes.length > 0 ? notes.join(" ") : "Same as Stock.";
        })(),
        gesture: (hasBandUp
          ? "Tap BAND (D) for Band Up · FAST + BAND (S+D) for Band Down · Hold BAND for MODE SELECT"
          : "Tap BAND to choose a band or hold it to choose a mode") +
          (hasPicker ? ", then turn the VFO dial or MULTI." : ", then turn the main dial."),
        modEnhanced: hasBandUp || hasBandFilters || hasPicker,
      };

    case "fast": {
      const fastParts = [];
      if (hasVfoSteps) fastParts.push("With VFO Dial Steps (Menu 14-02/14-03/14-05 set to 50Hz, 100Hz, or 10Hz/1kHz), tunes in 500 Hz or 1 kHz grid-snapped steps.");
      if (hasBandUp) fastParts.push("Also acts as shift modifier with [BAND] for one-press Band Down.");
      return {
        id: "fast",
        keyId: KEY_IDS.FAST,
        label: "FAST",
        keycap: "S",
        sublabel: hasBandUp ? "+BAND=↓" : hasVfoSteps ? "500/1k" : "STEP",
        shiftSublabel: "",
        stock: "Toggles Fast tuning steps on the main VFO dial.",
        patched: fastParts.length > 0
          ? "Toggles Fast tuning · " + fastParts.join(" ")
          : "Same as Stock Fast tuning toggle.",
        gesture: "Tap FAST to toggle fast tuning." + (hasBandUp ? " Hold keyboard S + D for Band Down." : ""),
        modEnhanced: hasBandUp || hasVfoSteps,
      };
    }

    case "hold-fast":
      return {
        id: "hold-fast",
        keyId: KEY_IDS.FAST,
        label: "Hold [FAST]",
        keycap: "Hold S",
        sublabel: hasBandUp ? "BAND ↓" : "HOLD",
        shiftSublabel: "",
        stock: "Holds [FAST] down for two-key combos.",
        patched: hasBandUp
          ? "One-shot helper for Band Down: click Hold [FAST], then tap BAND to step down one band (auto-releases)."
          : "Holds [FAST] down without needing Shift+Click.",
        gesture: hasBandUp ? "Click once, then tap BAND to step down a band." : "Click once to hold FAST. Press Esc to release.",
        modEnhanced: hasBandUp,
      };

    case "qmb":
      return {
        id: "qmb",
        keyId: KEY_IDS.QMB,
        label: "QMB",
        keycap: "Q",
        sublabel: "MEM",
        shiftSublabel: "",
        stock: "Recalls Quick Memory Bank (long hold stores current VFO).",
        patched: "Same as Stock QMB.",
        gesture: "Click QMB or press Q.",
        modEnhanced: false,
      };

    case "vm":
      return {
        id: "vm",
        keyId: KEY_IDS.VM,
        label: "V/M",
        keycap: "V",
        sublabel: hasAtasTune ? "[F]=ATAS" : "",
        shiftSublabel: hasAtasTune ? "ATAS" : "",
        stock: "Switches between VFO tuning mode and Memory channel recall.",
        patched: hasAtasTune
          ? "Plain tap still toggles VFO / Memory · [F]+[V/M] cycles the persisted ATAS-120A SWR stop target (1.5 / 1.8 / 2.0 / MIN DIP / 1.3:1) with a live banner."
          : "Same as Stock VFO / Memory toggle (enable Smart ATAS Tune for [F]+[V/M] SWR target presets).",
        gesture: hasAtasTune
          ? "Click V/M (or press V) to toggle VFO/Mem · Hold [F] + V/M to cycle ATAS SWR target."
          : "Click V/M or press keyboard V.",
        modEnhanced: hasAtasTune,
      };

    case "ab": {
      const abParts = [];
      if (hasBandFilters) {
        abParts.push("Tap swaps VFO-A and VFO-B while preserving per-band filters, DNR, and Clarifier.");
      }
      return {
        id: "ab",
        keyId: KEY_IDS.AB,
        label: "A/B",
        keycap: "X",
        sublabel: hasBandFilters ? "KEEP FLT" : "",
        shiftSublabel: "",
        stock: "Swaps VFO-A and VFO-B (resets active filters/DSP on Stock).",
        patched: abParts.length > 0 ? abParts.join(" ") : "Same as Stock VFO A/B swap.",
        gesture: "Click A/B or press keyboard X.",
        modEnhanced: abParts.length > 0,
      };
    }

    case "ma":
      return {
        id: "ma",
        keyId: KEY_IDS.MA,
        label: "M→A",
        keycap: "",
        sublabel: "",
        shiftSublabel: "",
        stock: "Copies the selected Memory channel into VFO-A.",
        patched: "Same as Stock Memory-to-VFO copy.",
        gesture: "Click M→A.",
        modEnhanced: false,
      };

    case "am":
      return {
        id: "am",
        keyId: KEY_IDS.AM,
        label: "A→M",
        keycap: "",
        sublabel: hasSwrTone ? "[F]=SWR TONE" : "",
        shiftSublabel: hasSwrTone ? "TONE" : "",
        stock: "Stores VFO-A into the selected Memory channel (hold to save).",
        patched: hasSwrTone
          ? "Plain tap/hold stays stock VFO-to-Memory store · Hold [F] + tap [A→M] on normal RX to toggle SWR Audio Tone ON/OFF (default OFF, persisted in FRAM; falling 480–1040 Hz cue during Quick Tune and SWR Sweep at Menu 05-04 beep level)."
          : "Same as Stock VFO-to-Memory store.",
        gesture: hasSwrTone
          ? "Click or hold A→M for Memory store · Hold [F] + tap A→M on RX to toggle SWR Audio Tone."
          : "Click or hold A→M.",
        modEnhanced: hasSwrTone,
      };

    case "power":
      return {
        id: "power",
        keyId: KEY_IDS.POWER,
        label: "PWR / LOCK",
        keycap: "",
        sublabel: "LOCK",
        shiftSublabel: "",
        stock: "Tap to toggle Main Dial Lock · Hold ~1 s to power off (use Power Cycle in the toolbar to reboot).",
        patched: "Same as Stock PWR/LOCK key.",
        gesture: "Click PWR/LOCK to lock or unlock the VFO dial · Hold ~1 s to power off.",
        modEnhanced: false,
      };

    case "menu":
      return {
        id: "menu",
        keyId: KEY_IDS.F,
        label: "Menu",
        keycap: "",
        sublabel: "HOLD [F]",
        shiftSublabel: "",
        stock: "Convenience shortcut: holds [F] for 2.1s to open the numbered Menu list.",
        patched: hasKeyBus
          ? "Holds [F] past the 2.0s threshold to enter the numbered Menu list cleanly."
          : "Holds [F] for 2.1s to enter the numbered Menu list.",
        gesture: "Click Menu once — then spin MULTI to scroll and push MULTI to edit.",
        modEnhanced: hasKeyBus,
      };

    case "mode":
      return {
        id: "mode",
        keyId: KEY_IDS.BAND,
        label: "Mode",
        keycap: "",
        sublabel: "HOLD BAND",
        shiftSublabel: "",
        stock: "Convenience shortcut: holds [BAND/MODE] for 1.2s to open the Mode picker (SSB/CW/RTTY/DATA/AM/FM).",
        patched: (hasPicker ? pickerHelp : "Holds [BAND/MODE] for 1.2s to open the Mode picker.") +
          (hasSoftPages ? " Hybrid Soft Keys switches Page 1 [A]/[B]/[C] labels for the new mode." : hasModeKeys ? " Per-Mode Soft Keys swaps your [A]/[B]/[C] labels for the new mode." : ""),
        gesture: hasPicker ? "Click Mode, then use the VFO dial or MULTI. Click MULTI or press BAND to choose (F or PTT cancels)." : "Click Mode, then turn the main dial to select a mode.",
        modEnhanced: hasPicker || hasModeKeys || hasSoftPages,
      };

    case "ptt":
      return {
        id: "ptt",
        keyId: null,
        label: "PTT TX",
        keycap: "Space",
        sublabel: hasDualTx ? "PO + SWR" : "TX",
        shiftSublabel: "",
        stock: "Keys transmitter (single TX meter bar on Stock).",
        patched: (() => {
          const notes = [];
          if (hasDualTx) {
            notes.push("Draws two live TX meters at once (PO + SWR, ALC + PO, etc.) and restores VFO-B on unkey.");
          }
          if (hasVolt) {
            notes.push("Top-right battery voltage stays visible under TX load.");
          }
          return notes.length > 0 ? notes.join(" ") : "Same as Stock TX keying.";
        })(),
        gesture: "Click PTT TX to toggle transmit, or hold Spacebar for push-to-talk.",
        modEnhanced: hasDualTx || hasVolt,
      };

    case "vfo":
      return {
        id: "vfo",
        keyId: null,
        label: "Main VFO Dial",
        keycap: "← / →",
        sublabel: hasSmartQuickDial ? "SMART Q-DIAL" : hasQuickDial ? "FINE Q-DIAL" : hasVfoSteps ? "DIAL STEPS" : "TUNE",
        shiftSublabel: "",
        stock: "Tunes operating frequency (Quick Dial uses coarse 50/100/500 kHz steps).",
        patched: (() => {
          const notes = [];
          if (hasPicker) notes.push("Turn to choose a mode, sideband or band in an open picker (4× faster than stock). Click MULTI or press BAND to choose (F or PTT cancels).");
          if (hasSmartQuickDial) notes.push("Smart Quick Dial adds mode-aware AUTO (500 Hz CW/DATA, 1 kHz SSB) plus 1/5/10 kHz steps in Menu 14-01 and keeps VFO-A Quick Dial sticky while you fine-tune with the Main VFO.");
          else if (hasQuickDial) notes.push("Fine Quick Dial adds 1 / 5 / 10 kHz steps in Menu 14-01.");
          if (hasVfoSteps) notes.push("VFO Dial Steps adds 50Hz, 100Hz, and 10Hz/1kHz options in Menu 14-02/14-03/14-05 (500 Hz / 1 kHz grid-snapped with [FAST]).");
          if (hasUs60m) notes.push("US 60 m VFO enables simplex CW/USB/DATA-U VFO TX on unmodified US units with a 9 W cap inside 5351.5–5366.5 kHz.");
          if (hasWaitDefer) notes.push("WAIT Defer uses the simulator-only encoder fix.");
          return notes.length > 0 ? notes.join(" ") : "Same as Stock VFO tuning.";
        })(),
        gesture: "Drag the dial, scroll mouse wheel, hold ◄ / ►, or press ← / → (Shift+arrows for fast).",
        modEnhanced: hasSmartQuickDial || hasQuickDial || hasVfoSteps || hasUs60m || hasWaitDefer || hasPicker,
      };

    case "multi":
    case "multi-push":
      return {
        id: "multi",
        keyId: KEY_IDS.MULTI_PUSH,
        label: "MULTI Knob",
        keycap: "↑ / ↓ · Enter",
        sublabel: hasShiftMulti ? "[F]+PWR" : "TURN / PUSH",
        shiftSublabel: hasShiftMulti ? "RF PWR" : "",
        stock: "Adjusts active F-LIST/Menu item · Does nothing when idle on the main screen · Push center to confirm.",
        patched: (() => {
          const notes = [];
          if (hasPicker) notes.push("In MODE or BAND SELECT turn to move, click to accept. " + pickerHelp);
          if (hasMenuFav) notes.push("With a power favorite open on RX, turn to save each change. Push to dismiss, or wait about 3 seconds.");
          if (hasShiftMulti) {
            notes.push("Hold [F] and turn MULTI on RX to adjust one programmable setting (defaults to Dynamic TX Power across 16-01..16-06; supports CW SPEED, WIDTH, or any editable Menu row). Plain MULTI stays stock. Check MLT: before turning; [F]+turn saves immediately. Look for the value below the Menu name.");
            const warning = PATCH_BY_ID["shift-multi"].hardwareWarning;
            if (warning) notes.push(warning);
          }
          if (hasSmartQuickDial) notes.push("Press MULTI once on VFO for sticky Smart Quick Dial (AUTO = 500 Hz CW/DATA, 1 kHz SSB; stays armed while fine-tuning with Main VFO).");
          if (hasDynamicPower) notes.push("MODS → PWR: opens live TX power editing for the active TX band and mode (16-01–16-06).");
          if (hasSweep) notes.push("MODS → SWEEP: press for one pass. Hold about a second and release to repeat until stopped. Press to pause, turn to inspect. Tap F to exit. On hardware this transmits.");
          if (hasProfiles) {
            notes.push("MODS → PROFL: push and release, turn to a slot, tap to load or hold ~1 s to save.");
          }
          if (hasQuickTune) notes.push("MODS → QTUNE: one push immediately requests a carrier (up to 5 W, 10 s). Watch SWR and the countdown. Push again to stop.");
          return notes.length > 0 ? notes.join(" ") : "Same as Stock MULTI rotary encoder.";
        })(),
        gesture: "Drag or scroll the knob, hold − / +, press ↑ / ↓, or click the center / press Enter to push.",
        modEnhanced: hasPicker || hasMenuFav || hasShiftMulti || hasSmartQuickDial || hasDynamicPower || hasSweep || hasProfiles || hasQuickTune,
      };

    case "cw-dot":
    case "cw-dash":
      return {
        id: controlId,
        keyId: null,
        label: controlId === "cw-dot" ? "CW Dot / Straight Key" : "CW Dash Paddle",
        keycap: controlId === "cw-dot" ? "[" : "]",
        sublabel: "IO_PORT2",
        shiftSublabel: "",
        stock: "Keys the internal CW keyer (enable CW mode + Break-In BI1; to transmit and hear 700 Hz sidetone).",
        patched: "Same real-firmware CW keyer input · Turn on Audio: On above for live sidetone, or connect a USB MIDI keyer (HaliKey MIDI/Pro, Vail) in Bench & Developer Tools.",
        gesture: "Press & hold (or use [ / ] keys), Shift+Click to latch, or enable Vail Ctrl paddles / Web MIDI in Bench Tools.",
        modEnhanced: false,
      };

    case "rfsql":
      return {
        id: "rfsql",
        keyId: null,
        label: "RF/SQL Control",
        keycap: "",
        sublabel: "ENC3",
        shiftSublabel: "",
        stock: "Adjusts RF Gain or Squelch depending on Menu 05-05 (RF/SQL VR).",
        patched: "Same as Stock RF/SQL secondary rotary encoder.",
        gesture: "Click − / + to step the RF/SQL encoder.",
        modEnhanced: false,
      };

    case "af":
      return {
        id: "af",
        keyId: null,
        label: "AF Gain Potentiometer",
        keycap: "",
        sublabel: "PANEL AN0",
        shiftSublabel: "",
        stock: "Sets front-panel AF audio gain voltage sampled by PANEL AN0.",
        patched: "Feeds PANEL AN0 and scales the browser WebAudio key-beep / CW sidetone volume when Audio is On.",
        gesture: "Drag slider (0–100%) to adjust AF level.",
        modEnhanced: false,
      };

    case "fc50":
      return {
        id: "fc50",
        keyId: null,
        label: "Virtual FC-50 External Tuner",
        keycap: "",
        sublabel: hasWaitDefer ? "WAIT DEFER" : "SCI6 ATU",
        shiftSublabel: "",
        stock: "Detected at power-on (Menu 16-15 EXT + AC001;). Matches antenna SWR (< 5:1) down to ~1.1:1 on TUNE, remembers tuned frequencies, and paints WAIT across the digits when spinning VFO.",
        patched: hasWaitDefer
          ? "The simulator-only fix defers WAIT during dial motion."
          : "Same as Stock FC-50 external tuner.",
        gesture: "Check Virtual FC-50 + Power Cycle (or click Demo 8) to watch Stock WAIT vs. Patched live; drag TX SWR slider and tune to test relay matching or HI-SWR abort.",
        modEnhanced: hasWaitDefer,
      };

    case "atas":
      return {
        id: "atas",
        keyId: null,
        label: "Virtual ATAS-120A Motorized Antenna",
        keycap: "",
        sublabel: hasAtasTune ? "SOFT LAND" : "40m–6m WHIP",
        shiftSublabel: "",
        stock: "Models the ATAS-120A leadscrew whip (0–500 mm) driven by MAIN RF DAC ch10 (UP/DOWN/STOP) with sharp 40 m vs. broad 20 m SWR valleys and mechanical coast-down inertia.",
        patched: hasAtasTune
          ? "Smart ATAS Tune widens capture to < 2.8:1, pulses 20 ms on 40 m with 1-tap reverse step-back (landing at 1.2:1–1.5:1 instead of stock 3.1:1 overshoot), and cycles SWR targets on [F]+[V/M]."
          : "Select Menu 16-15 ATAS (EX16152;), then open [F] -> TNR to watch live whip extension and dynamic TX SWR in Bench & Developer Tools.",
        gesture: hasAtasTune
          ? "Check Virtual ATAS-120A + click Demo 10 (or Hold [F] + V/M) to cycle SWR targets; send EX16152; + [F] -> TNR to tune."
          : "Check Virtual ATAS-120A, send EX16152;, and press [F] -> MULTI on TNR to run a live ATAS tune cycle.",
        modEnhanced: hasAtasTune,
      };

    case "audio":
      return {
        id: "audio",
        keyId: null,
        label: "Live Radio Audio (WebAudio)",
        keycap: "",
        sublabel: "BEEP + CW + DVS",
        shiftSublabel: "",
        stock: "Plays real-time 880 Hz key beeps, 700 Hz CW sidetone, DVS voice memories (CH1–CH5), and simulated HF RX audio.",
        patched: "Muted by default. Click Audio: Off to enable live key beeps, CW sidetone, and DVS voice playback scaled by AF Gain.",
        gesture: "Click to toggle WebAudio sound On/Off.",
        modEnhanced: false,
      };

    case "mic":
      return {
        id: "mic",
        keyId: null,
        label: "Microphone Input (DVS Record)",
        keycap: "",
        sublabel: "WEBAUDIO MIC",
        shiftSublabel: "",
        stock: "Captures local browser microphone audio into virtual DVS voice slots (CH1–CH5) when recording via F-LIST → MEM → CH → PTT.",
        patched: "Stays 100% local in your browser (never uploaded). CH1 and CH2 start pre-loaded; record into any slot up to 20 s.",
        gesture: "Click to arm/disarm microphone capture for DVS voice recording.",
        modEnhanced: false,
      };

    default:
      return {
        id: controlId,
        keyId: null,
        label: "FT-891 Controls",
        keycap: "",
        sublabel: "",
        shiftSublabel: "",
        stock: "Hover any button or rotary knob to inspect Stock vs. Patched behavior.",
        patched: shiftHint(selectedPatchIds),
        gesture: "F for F-LIST · ←/→ VFO · ↑/↓ MULTI · Enter Push · Space PTT.",
        modEnhanced: false,
      };
  }
}

/**
 * Map a keyboard event to a simulator radio action.
 * Returns null if the event uses browser/OS modifiers or originates in a text input,
 * unless `ignoreContext` is true (used on keyup so already-held inputs always release
 * even if focus moved or a modifier key was pressed before keyup).
 */
export function mapKeyboardEvent(ev, { ignoreContext = false, ctrlPaddles = false } = {}) {
  if (!ev) return null;
  const target = ev.target;
  const code = ev.code || "";
  const key = ev.key || "";

  let isTextEditableTarget = false;
  let isAnyFormInputTarget = false;
  if (!ignoreContext && target) {
    const tag = String(target.tagName || "").toUpperCase();
    const inputType = tag === "INPUT" ? String(target.type || "").toLowerCase() : "";
    const isNonTextInput =
      tag === "INPUT" &&
      (inputType === "checkbox" || inputType === "radio" || inputType === "range" || inputType === "button");
    isAnyFormInputTarget =
      tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(target.isContentEditable);
    isTextEditableTarget = isAnyFormInputTarget && !isNonTextInput;
  }

  if (ctrlPaddles || ignoreContext) {
    if (!isTextEditableTarget) {
      if (code === "ControlLeft" && (ignoreContext || (!ev.metaKey && !ev.altKey))) {
        return { type: "cw-paddle", paddle: "dit", isCtrl: true };
      }
      if (code === "ControlRight" && (ignoreContext || (!ev.metaKey && !ev.altKey))) {
        return { type: "cw-paddle", paddle: "dah", isCtrl: true };
      }
    }
  }

  if (!ignoreContext && (ev.ctrlKey || ev.metaKey || ev.altKey)) {
    return null;
  }

  if (!isTextEditableTarget) {
    if (code === "BracketLeft" || (!code && key === "[")) {
      return { type: "cw-paddle", paddle: "dit", isCtrl: false };
    }
    if (code === "BracketRight" || (!code && key === "]")) {
      return { type: "cw-paddle", paddle: "dah", isCtrl: false };
    }
  }

  if (isAnyFormInputTarget) {
    return null;
  }

  if (code === "Escape" || key === "Escape") {
    return { type: "release-all" };
  }
  if (code === "Space" || key === " ") {
    return { type: "ptt" };
  }
  if (code === "ArrowLeft" || key === "ArrowLeft") {
    return { type: "vfo", delta: ev.shiftKey ? -12 : -4 };
  }
  if (code === "ArrowRight" || key === "ArrowRight") {
    return { type: "vfo", delta: ev.shiftKey ? 12 : 4 };
  }
  if (code === "ArrowUp" || key === "ArrowUp") {
    return { type: "multi", detent: 1 };
  }
  if (code === "ArrowDown" || key === "ArrowDown") {
    return { type: "multi", detent: -1 };
  }
  if (code === "Enter" || key === "Enter") {
    // Allow normal button activation when a UI button has focus
    if (!ignoreContext && target && String(target.tagName || "").toUpperCase() === "BUTTON") {
      return null;
    }
    return { type: "key", keyId: KEY_IDS.MULTI_PUSH, controlId: "multi" };
  }

  const keyMap = {
    KeyF: { keyId: KEY_IDS.F, controlId: "f" },
    KeyS: { keyId: KEY_IDS.FAST, controlId: "fast" },
    KeyA: { keyId: KEY_IDS.A, controlId: "a" },
    KeyB: { keyId: KEY_IDS.B, controlId: "b" },
    KeyC: { keyId: KEY_IDS.C, controlId: "c" },
    KeyR: { keyId: KEY_IDS.CLAR, controlId: "clar" },
    KeyQ: { keyId: KEY_IDS.QMB, controlId: "qmb" },
    KeyD: { keyId: KEY_IDS.BAND, controlId: "band" },
    KeyV: { keyId: KEY_IDS.VM, controlId: "vm" },
    KeyX: { keyId: KEY_IDS.AB, controlId: "ab" },
  };

  if (code && keyMap[code]) {
    return { type: "key", ...keyMap[code] };
  }

  return null;
}
