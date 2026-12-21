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
import { sha256Hex } from "./sha256.js";

// Upstream 891flash community patch pin — synced one-way from rwjblue/ft-891-patches/data/891flash.toml.
export const FLASH_891_PATCHES_REF = "186b031141207b6768b08b8f4761dbeb433ef883";
export const FLASH_891_RAW_BASE = `https://raw.githubusercontent.com/rwjblue/891flash/${FLASH_891_PATCHES_REF}/patches`;
export const FLASH_891_PATCHES_TREE_BASE = `https://github.com/rwjblue/891flash/tree/${FLASH_891_PATCHES_REF}`;
// WebSerial flasher engine pin — owned by this repo and locked to data/891flash-web.toml.
export const FLASH_891_ENGINE_REF = "aaefc8e3671e65d11e55bcbea4177de616ff52ae";
export const FLASH_891_ENGINE_TREE_BASE = `https://github.com/rwjblue/891flash/tree/${FLASH_891_ENGINE_REF}`;
export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/04fbe91e50c80f3a573cd4461d92ffb0508edb74";

export const PATCH_CATALOG = Object.freeze([
  // ── fventuri/891flash (including simulator-only fork fixes) ───────────────────────
  {
    id: "voltmeter",
    bitIndex: 0,
    version: "1.0",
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
    solution: "Displays supply voltage (for example 13.8 V) in the upper right, and adds the RM8; CAT query.",
    gesture: "Always on — no setup needed.",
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
    version: "1.1",
    addedDate: "2026-11-24",
    name: "One-Press Band Up / Down",
    shortName: "Band Up/Down",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/bandupdown`,
    boards: ["Main"],
    category: "Tuning & Filters",
    simulatable: true,
    inRecommended: true,
    requires: [],
    conflicts: [],
    footprint: "Main · One-press band stepping",
    summary: "Tap [BAND] to step up, [FAST]+[BAND] to step down, or hold [BAND] for MODE SELECT.",
    stock: "Tap [BAND] and turn the main dial to pick a band; hold [BAND] to pick a mode.",
    solution: "One-press band stepping in both directions, while keeping long-press MODE SELECT intact.",
    gesture: "Tap [BAND] for band up, hold [FAST] + tap [BAND] for band down, or hold [BAND] alone for MODE SELECT.",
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
    shortName: "WAIT Defer (opt-in)",
    author: "Franco Venturi (K4VZ)",
    repo: "rwjblue/891flash",
    docUrl: `${FLASH_891_PATCHES_TREE_BASE}/patch-src/waitdefer`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Fork fix for upstream #6 · not bench-tested",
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
    conflicts: [],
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

  // ── rwjblue/ft-891-patches (clean-room C/asm, simulator-tested) ───────────
  {
    id: "key-bus",
    bitIndex: 7,
    version: "1.1.1",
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
    solution: "Tap [F] still opens F-LIST. Hold [F] (0.25–2 s) previews Shift shortcuts; hold ~2 s opens Menu.",
    gesture: "Hold [F] to see your Shift shortcuts; release [F] without pressing another key to cancel.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/key-bus.patch.json",
      sha256: "773a18cb03ffb627964ba2360588d015aa01a873309fed8902859e2970e75522",
    },
  },
  {
    id: "menu-favorites",
    bitIndex: 8,
    version: "1.12.1",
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
    summary: "Choose a Menu item or supported F-LIST action for each of [F]+[A], [F]+[B] and [F]+[C].",
    stock: "Changing power, keyer type, or BFO means diving into the numbered menu.",
    solution: "Instant overlay editing for Keyer Type (04-01), SSB BFO (11-07), all six TX power settings (16-01 to 16-06, with 16-01 previewing HSP), and Dynamic TX Power (TOOL:PWR). Recalled adjustable F-LIST functions keep MULTI focused across repeated turns. On idle receive, CAT FK v1 can read and rebind favorites, plain keys, Hybrid Soft Keys (15 slots), community modekeys (1.0/1.1), or Shift MULTI without running them. Simulator tested only.",
    gesture: "Hold [F] + tap [A]/[B]/[C] to use; hold [A]/[B]/[C] in Menu browse or [F]+[A]/[B]/[C] in F-LIST or MODS → PWR to rebind.",
    demoId: "shift-preview",
    source: {
      type: "local",
      url: "./patches/menu-favorites.patch.json",
      sha256: "2296172f08609b8f587f3364d3ae5c6fa62cc123d9fd79b09a8b3bcda900fc26",
    },
  },
  {
    id: "shift-multi",
    bitIndex: 9,
    aliases: ["idle-multi"],
    version: "0.6.2",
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
    summary: "Hold [F] and turn MULTI on RX to adjust TX power, CW speed, WIDTH, or any editable Menu item.",
    stock: "Holding [F] while turning MULTI does nothing; plain MULTI adjusts whatever function is focused.",
    solution: "[F] + turn MULTI defaults to Dynamic TX Power (TOOL:PWR, showing AUTO:HF SSB through AUTO:50M OTHER with W suffix) and leaves plain MULTI completely stock. Releasing [F] immediately dismisses Shift MULTI’s own value box, DSP bar, or Meter/AGC popup. Choose MODS → PWR, an adjustable F-LIST function, or any editable Menu row. With Menu Favorites, CAT FK v1 can rebind Shift MULTI without turning it (simulator tested only).",
    gesture: "Hold [F] + turn MULTI on RX. Rebind with [F] + push MULTI on MODS → PWR, an adjustable F-LIST function, or an editable Menu row.",
    demoId: "multi-power",
    source: {
      type: "local",
      url: "./patches/shift-multi.patch.json",
      sha256: "1098d76a6b79db1cf88e68e46f0b83086e859cf82e0993733caa5182940ef770",
    },
  },
  {
    id: "dual-tx-meter",
    bitIndex: 10,
    version: "1.0.0",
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
    summary: "Watch output power and SWR (or ALC/COMP/ID) together while transmitting.",
    stock: "Only one transmit meter bar fits on screen at a time.",
    solution: "Adds a second live bar during TX (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, or ID+PO). VFO-B or Clarifier returns automatically on RX.",
    gesture: "Always on during TX — choose your primary meter via F-LIST → MTR.",
    demoId: "dual-tx",
    source: {
      type: "local",
      url: "./patches/dual-tx-meter.patch.json",
      sha256: "d8518a006d95b6b94e9bee8b6b85eed874348ebca08c428be74fc0d676f4609d",
    },
  },
  {
    id: "band-filters",
    bitIndex: 11,
    version: "1.0.0",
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
    footprint: "Main · 2-byte change targeting all six modes",
    summary: "Remembers receive filters, DNR, APF, and Clarifier per band and VFO.",
    stock: "Switching bands or swapping VFOs resets filter width, shift, and DNR.",
    solution: "Preserves your filter, DSP, and Clarifier settings across band changes, VFO swaps, and memory recall.",
    gesture: "Always on — adjust filters per band as usual. Restore stock MAIN before Service Alignment Mode.",
    source: {
      type: "local",
      url: "./patches/band-filters.patch.json",
      sha256: "22c5984110646c9d799b5e8760721b95e483cc6b20d219074a52843d572f1122",
    },
  },
  {
    id: "softkey-pages",
    bitIndex: 12,
    version: "2.2.0",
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
    solution: "Bind an F-LIST function, numbered Menu row, MODS grid, or eligible tool to any of the 15 slots. Migrates existing 1.x or modekeys layouts non-destructively. With Menu Favorites, CAT FK v1 configures all 15 slots via MODEKEYS + PAGES. On RX a tool key can transmit.",
    gesture: "Change modes for per-mode Page 1, or hold [F] + tap [CLAR] to flip P1 ↔ P2. In Menu browse tap [A]/[B]/[C], wait at least 0.25 s for the prompt, then tap the same key again.",
    demoId: "softkey-flip",
    source: {
      type: "local",
      url: "./patches/softkey-pages.patch.json",
      sha256: "acbc5e246df38edd679304428207ee13481579595004849a48f66568f1c9ba87",
    },
  },
  {
    id: "profiles",
    bitIndex: 13,
    version: "0.3.3",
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
    summary: "Save four radio setups and recall them from MODS → PROFL. See all four slots before choosing one.",
    stock: "Switching between SSB, CW, and FT8 means changing mode, power, audio routing, PTT, and EQ one by one.",
    solution: "Stores and recalls all of those settings together across four user-recorded slots (slots start empty until you save them).",
    gesture: "Tap F to MODS, select PROFL with MULTI and release. Turn to a slot, tap to load or hold ~1 s to save.",
    demoId: "profiles",
    source: {
      type: "local",
      url: "./patches/profiles.patch.json",
      sha256: "c08ac7a510394d643bbdea0d81ba60d76ee59eced7122c0bf91ea567b64a7d08",
    },
  },
  {
    id: "data-wide-default",
    bitIndex: 14,
    version: "0.1.0",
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
    footprint: "Main · 5 single-byte defaults · 0 B cave/RAM/FRAM",
    summary: "Opens DATA-U and DATA-L at 3000 Hz by default instead of 500 Hz.",
    stock: "DATA-U/L starts at 500 Hz, clipping most of an FT8/JS8 waterfall until you manually widen it.",
    solution: "Defaults normal DATA width to 3000 Hz while keeping NAR at 300 Hz and full manual range (50–3000 Hz).",
    gesture: "Always on in DATA-U and DATA-L — no setup needed.",
    source: {
      type: "local",
      url: "./patches/data-wide-default.patch.json",
      sha256: "52c63a4308f54e7ac01d64fa5e594c0a0d81b7c7ab7b81a7a22d7438b29ea19e",
    },
  },
  {
    id: "quick-tune",
    bitIndex: 15,
    version: "2.3.0",
    addedDate: "2026-12-11",
    name: "Quick Tune · 5 W CW carrier",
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
    footprint: "Main · up to 5 W requested · 10 s cutoff · simulator tested only",
    summary: "Press MULTI on QTUNE or a bound QTUNE key on receive to start a CW carrier immediately.",
    stock: "Tuning a manual tuner normally takes several mode and power changes.",
    solution: "Requests the lower of 5 W and your power setting for up to 10 seconds. A brief message explains why the request stopped when the screen is clear.",
    gesture: "Check the transmit frequency first. Tap F to MODS, turn to QTUNE and press MULTI once. An assigned QTUNE key also starts immediately. No confirmation. Press again to stop.",
    demoId: "quick-tune",
    source: {
      type: "local",
      url: "./patches/quick-tune.patch.json",
      sha256: "380e9c9fb17a27c6038a95ded0470bf9308382fc8bd23a395fdc654cabc923df",
    },
  },
  {
    id: "atas-tune",
    bitIndex: 16,
    version: "0.2.1",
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
    recommendedNote: "Optional ATAS-120A motorized antenna control",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "Main · < 2.8:1 capture · pulsed 40 m landing · 2 B FRAM",
    summary: "Slows the ATAS-120A near resonance and lets you pick the SWR target with [F] + [V/M].",
    stock: "The ATAS-120A motor can overshoot narrow SWR dips, especially on 40 m.",
    solution: "Slows to pulsed steps near a match, backs up on overshoot, and saves your preferred target SWR.",
    gesture: "Set Menu 16-15 TUNER SELECT to ATAS, then hold [F] + tap [V/M] to cycle targets.",
    demoId: "atas-tune",
    source: {
      type: "local",
      url: "./patches/atas-tune.patch.json",
      sha256: "12c142187486b31bb5ed25b46e4bd5b8524097c38dc7be1c9ee3f6b6115627b7",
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
    inRecommended: false,
    recommendedNote: "Optional. Starts ATAS TX over CAT. Simulator tested only.",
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
    version: "0.3.1",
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
    summary: "Choose LSB, AUTO or USB in MODE SELECT per band and VFO. Lists stay open until you click MULTI or press BAND.",
    stock: "MODE SELECT offers only SSB and auto-accepts after 0.5 s; picking a sideband requires Menu 11-07 (global across all bands).",
    solution: "Selecting SSB opens a second picker centered on AUTO. LSB or USB saves directly to the current band and VFO while keeping Menu 11-07 on AUTO. Lists stay open until you click MULTI or press BAND (F or PTT cancels), and the VFO dial steps 4× faster through BAND and MODE lists.",
    gesture: "Hold BAND, choose SSB, then turn left for LSB or right for USB. Click MULTI or press BAND to choose; press F or PTT to cancel.",
    source: {
      type: "local",
      url: "./patches/mode-select.patch.json",
      sha256: "6610d92940b704a28d6a7dc9cee417d8ad62b05eb1c880f210ce7abf50aa6d36",
    },
  },
  {
    id: "swr-hold",
    bitIndex: 20,
    version: "0.1.2",
    addedDate: "2026-12-16",
    name: "SWR Hold",
    shortName: "SWR Hold",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/swr-hold/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional. Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN · 10 bytes of private RAM · no saved settings",
    summary: "After you unkey, see the highest valid SWR from the transmission you just finished.",
    stock: "The SWR indication disappears when you return to receive. The last reading may not have been the highest.",
    solution: "SWR over 1.5 means the peak was 1.5. With one free row you see just 1.5. No valid reading means no badge.",
    gesture: "Unkey and check either side of the display. You can leave the live meter on PO or ALC.",
    source: {
      type: "local",
      url: "./patches/swr-hold.patch.json",
      sha256: "470378cb395fef897032b774fcc0c692810878b323ac5c73b428bea851a8c277",
    },
  },
  {
    id: "s-meter-hold",
    bitIndex: 21,
    version: "0.1.1",
    addedDate: "2026-12-16",
    name: "S-Meter Hold",
    shortName: "S-Meter Hold",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/s-meter-hold/README.md`,
    boards: ["Main"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional. Simulator tested only.",
    requires: [],
    conflicts: [],
    footprint: "MAIN · 64 bytes of private RAM · no saved settings",
    summary: "When you key up to reply, see the peak signal from your last five seconds of listening.",
    stock: "The transmit meter replaces the S-meter just as you start your reply.",
    solution: "PK over S7 means a peak of S7. S9 over +10 means 10 dB over S9. With one free row you see S7 or +10.",
    gesture: "Look for the frozen reading during the first five seconds of TX. Unkeying clears it.",
    source: {
      type: "local",
      url: "./patches/s-meter-hold.patch.json",
      sha256: "7e85b7e63419fcc771dff2675ceae6634143e7c45fde5a1f558bf29e4d55df98",
    },
  },
  {
    id: "swr-sweep",
    bitIndex: 18,
    version: "0.4.3",
    addedDate: "2026-12-15",
    name: "SWR Sweep",
    shortName: "SWR Sweep",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/swr-sweep/README.md`,
    boards: ["Main", "Panel"],
    category: "Display & Metering",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Experimental. Transmits automatically. Simulator tested only.",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN + PANEL · 41 points · 5 kHz steps · no saved graphs",
    summary: "Automatically transmits on 41 frequencies across 200 kHz. Bench evaluation only, not for on-air use.",
    stock: "The stock meter shows SWR at the current transmit frequency.",
    solution: "Watch the graph fill from left to right. SWEEP returns to the starting frequency and marks the lowest valid reading.",
    gesture: "F → MODS → SWEEP. Press MULTI for one pass. Hold about a second and release to repeat until stopped. Press to pause, turn to inspect. Tap F to exit. An assigned SWEEP key requests one pass only.",
    source: {
      type: "local",
      url: "./patches/swr-sweep.patch.json",
      sha256: "78a74fb0f37d876760455514ec8891e305a30e92a0327e2abb6a21b208b28b46",
    },
  },
  {
    id: "voice-memory-repeat",
    bitIndex: 23,
    version: "0.1.1",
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
    footprint: "MAIN · 22 bytes of volatile RAM · no saved settings",
    summary: "Long-hold a CH1–CH5 soft key on SSB simplex (PB on, Menu 04-04 set) to repeat voice CQ up to 5 times.",
    stock: "Tapping a CH1–CH5 soft key plays the recorded voice memory once with no repeat timer.",
    solution: "Short press stays one-shot; long hold (~1 s) repeats up to 5 times using Menu 04-04 interval with RP1–RP5 / countdown badge, canceling immediately on any key, knob, PTT, mode, or frequency change.",
    gesture: "Assign CH1–CH5 to [A]/[B]/[C], turn F-LIST PB on and set Menu 04-04, then long-hold (~1 s) to repeat or tap any control to stop.",
    source: {
      type: "local",
      url: "./patches/voice-memory-repeat.patch.json",
      sha256: "22ba572a971fff05b5b7099f5fe67c858f34f4cb841f05649a4648934e90ef97",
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
    version: "0.1.0",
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
      sha256: "2d1f613a7b9e51b21014c425183e71966b9404a65c374653cfe76b0590765ceb",
    },
  },
  {
    id: "smart-quick-dial",
    bitIndex: 26,
    version: "0.1.0",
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
    solution: "Adds AUTO alongside 1/5/10/50/100/500 kHz (default 10 kHz), aligns [CLAR] reset on 10 kHz, and keeps VFO-A Quick Dial armed while fine-tuning with the Main VFO knob (Memory → MT focus clearing stays stock).",
    gesture: "Press MULTI once on VFO for coarse grid jumps, fine-tune with Main VFO, and pick AUTO or a fixed step in Menu 14-01.",
    source: {
      type: "local",
      url: "./patches/smart-quick-dial.patch.json",
      sha256: "2af0ed6c647ef16532331a782d85c2ff1b5e8a1b8e70acbc1cf16021d56e65fc",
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
    version: "0.1.0",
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
    footprint: "MAIN · 4 B RAM · 2 B FRAM · standalone",
    summary: "Automatic noise-floor tracking and contrast scaling (AUT) as a 4th [C] softkey mode on the LCD band scope.",
    stock: "The LCD band scope only offers three fixed manual levels (LV1, LV2, LV3), leaving weak signals buried in grass on noisy bands.",
    solution: "Adds inverted AUT to the [C] softkey cycle (LV1 → LV2 → LV3 → AUT → LV1), non-destructively scaling outgoing scope frames across the full 25-pixel bar height while clamping quiet bands. Defaults ON, persists in FRAM, and keeps stock level flags within LV1–LV3 for clean rollback.",
    gesture: "Open the Band Scope and tap [C] to cycle LV1 → LV2 → LV3 → AUT (instant A/B comparison on a frozen trace).",
    source: {
      type: "local",
      url: "./patches/scope-auto-level.patch.json",
      sha256: "3b1ad3526f4be1d168b7af1b6b52b37baf603084f76680ef812a7d288e6b1273",
    },
  },
  {
    id: "swr-tone",
    bitIndex: 30,
    version: "0.1.1",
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
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN · 8 B RAM · 2 B FRAM · default OFF",
    summary: "Opt-in falling-pitch local SWR audio cue (480–1040 Hz) during Quick Tune and SWR Sweep for tuning by ear.",
    stock: "Tuning a manual antenna tuner by SWR requires watching the LCD meter while adjusting controls.",
    solution: "Hold [F] + tap [A→M] on RX to toggle ON/OFF (default OFF, saved in FRAM). Sounds 480 Hz at 1.0:1 up to 1040 Hz at 4.0:1+ at Menu 05-04 beep level even with MONI = OFF, and stops immediately on invalid readings, warnings, cancel, or preemption.",
    gesture: "Hold [F] + tap [A→M] on RX to toggle SWR Tone ON/OFF; runs automatically during Quick Tune and SWR Sweep.",
    hardwareWarning: "Simulator tested only (default OFF) — verify zero TX modulation leakage on a dummy load with a second receiver / SDR before enabling for on-air use.",
    source: {
      type: "local",
      url: "./patches/swr-tone.patch.json",
      sha256: "cda4c1e27c3a456123ebd216228a9c850083cbda115dbc217e994b5e1f7c4ced",
    },
  },
  {
    id: "band-badge",
    bitIndex: 31,
    version: "0.1.1",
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
    footprint: "MAIN · 4 B volatile RAM · no FRAM · no PANEL changes",
    summary: "Briefly shows the active meter band (160, 80M–10M, 6M, MW, GEN) in a side badge for ~2 s on RX.",
    stock: "When stepping bands directly with one-press Band Up/Down, the meter band is not labeled separately on the operating screen.",
    solution: "Displays the active band label in an unoccupied side-badge slot for ~2 seconds after a band change on RX, then clears automatically. Suppresses redundant badges when using stock BAND SELECT and yields to stock indicators, Voltmeter, P1/P2, and higher-priority badges.",
    gesture: "Automatic on band change (companion to [BAND] / [FAST]+[BAND]) — no setup needed.",
    source: {
      type: "local",
      url: "./patches/band-badge.patch.json",
      sha256: "9b0b9dfb5dba1572a20180e1cb1a3f2fb2df4608a05084b3c7b3f08b6445a58e",
    },
  },
  {
    id: "idle-sleep",
    bitIndex: 32,
    version: "0.1.0",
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
    summary: "Puts MAIN and PANEL MCUs into CPU Sleep mode between idle passes to reduce receive battery draw.",
    stock: "Both MAIN and PANEL H8SX MCUs busy-spin at ~44.24 MHz even when idle between 1 ms ticks and UART frames.",
    solution: "Enters CPU Sleep mode (SBYCR.SSBY = 0) at the bottom of idle main-loop passes while keeping all timers, UARTs, PWMs, ADCs, and audio clocks active. Skips sleep during TX, scope sweeps, queued CAT commands, pending ACKs, or pending UART/tick work, and restores PANEL SSBY = 1 on power-loss IRQ0 for clean Software Standby. MAIN and PANEL halves are independent and mixed-flash safe.",
    gesture: "Always on — no controls or setup required. Simulator tested only; bench current verification pending.",
    source: {
      type: "local",
      url: "./patches/idle-sleep.patch.json",
      sha256: "bb52c50a0d035d4b3e6f7127da4e7648abf4f1bcd0a9729bef60e9f8caf34da8",
    },
  },
  {
    id: "eco-dim",
    bitIndex: 33,
    version: "0.1.0",
    addedDate: "2026-12-20",
    name: "Eco Backlight Dimming",
    shortName: "Eco Backlight Dim",
    author: "Robert Jackson (N1RWJ)",
    repo: "rwjblue/ft-891-patches",
    docUrl: `${PATCHES_REPO_BASE}/patches/eco-dim/README.md`,
    boards: ["Main", "Panel"],
    category: "Power & Battery",
    simulatable: true,
    inRecommended: false,
    recommendedNote: "Optional power-saving mod (MAIN + PANEL, mixed-flash safe; defaults OFF). Simulator tested only.",
    requires: ["key-bus"],
    conflicts: [],
    footprint: "MAIN + PANEL · 10 B RAM · 4 B FRAM · default OFF · mixed-flash safe",
    summary: "Two-stage backlight auto-dim and true 0% PWM off (MODS → ECO) with [F]+[FAST] Dark/Wake and manual 00.",
    stock: "LCD and key backlights stay continuously lit on receive, and Menus 02-02–02-04 cannot be lowered to 00.",
    solution: "Steps LCD (02-03) and Key (02-02) to min(user, 1) after T idle and true 0% PWM off at 2×T (with PANEL companion; safely renders level 1 on stock PANEL) while keeping LCD glass active and TX/BUSY LED lit at full level during TX. Configure via F → MODS → ECO (OFF, 15s, 30s, 60s, 3m; defaults OFF), toggle Dark/Wake anytime via [F]+[FAST] or assignable TOOL:ECO, and allow manual 00 in Menus 02-02–02-04 and CAT DA/EX (02-01 Contrast stays 1..15). Stage 2 dark swallows the first front-panel action key to prevent blind misfires while passing PTT, CW, PWR/LOCK, and knobs through immediately.",
    gesture: "Tap [F] → MODS → ECO to pick timeout (OFF, 15s, 30s, 60s, 3m); hold [F] + tap [FAST] (or bind TOOL:ECO) for instant Dark/Wake.",
    source: {
      type: "local",
      url: "./patches/eco-dim.patch.json",
      sha256: "66efe9131e6179c6f78ad6a025d4f025bc861d67a3c54e365f8375d14781164f",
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

// Keep DSP patches out of Recommended presets for now: late-production FT-891
// units ship with newer factory DSP firmware (e.g. V02-08 vs. Dec 2022 V02-05),
// so Recommended must stay MAIN + PANEL only (DSP mods remain opt-in).
export const RECOMMENDED_PATCH_IDS = Object.freeze([...expandInternalDependencies([
  "voltmeter",
  "bandupdown",
  "menu-favorites",
  "shift-multi",
  "dual-tx-meter",
  "band-filters",
  "softkey-pages",
  "profiles",
  "data-wide-default",
  "quick-tune",
  "mode-select",
  "voice-memory-repeat",
  "dynamic-power",
  "smart-quick-dial",
  "vfo-dial-steps",
  "clar-xit",
  "scope-auto-level",
  "swr-tone",
  "band-badge",
])]);

export const RECOMMENDED_MODEKEYS_PATCH_IDS = Object.freeze([...expandInternalDependencies([
  "voltmeter",
  "bandupdown",
  "quickdial_fine",
  "modekeys",
  "menu-favorites",
  "shift-multi",
  "dual-tx-meter",
  "band-filters",
  "profiles",
  "data-wide-default",
  "quick-tune",
  "mode-select",
  "dynamic-power",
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
    description: "The complete everyday upgrade: live voltage, momentary band badge, dual TX meters, auto-level LCD band scope, opt-in SWR audio tone, per-band USB/LSB, dynamic TX power, per-mode + Page 2 soft keys, Smart Quick Dial, extended VFO dial steps, long-press XIT toggle, voice CQ repeat, per-band filters, profiles, 3 kHz DATA width, and 5 W Quick Tune.",
    patchIds: [...RECOMMENDED_PATCH_IDS],
  },
  {
    id: "recommended-modekeys",
    name: "Recommended (Per-Mode Soft Keys)",
    shortLabel: "Recommended · Per-Mode",
    badge: "Alternative",
    description: "Same recommended firmware, using community Per-Mode Soft Keys (functions only, no Page 2) instead of Hybrid Soft Keys.",
    patchIds: [...RECOMMENDED_MODEKEYS_PATCH_IDS],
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
    title: "Switch USB/LSB in MODE SELECT",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "mode-select",
    gesture: "Hold [BAND] → SSB → LSB / AUTO / USB",
    summary: "Pick LSB or USB per band and VFO without assigning a favorite. Lists stay open until you click MULTI or press BAND (F or PTT cancels), and the VFO dial steps 4× faster.",
    howTo: "Hold BAND and release. Choose SSB. From AUTO, turn one step left for LSB or right for USB, then click MULTI or press BAND (F or PTT cancels). Accepting saves the sideband for the current band and VFO and restores Menu 11-07 to AUTO so other bands stay standard. Already in SSB? Hold BAND, release and click MULTI twice for AUTO.",
    keywords: ["ssb", "usb", "lsb", "usb/lsb", "sideband", "switch", "bfo", "11-07", "mode", "dial", "band select", "multi", "auto"],
  },
  {
    id: "programmable-shortcuts",
    title: "Programmable Quick Shortcuts ([F] + [A/B/C])",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "menu-favorites",
    extraModIds: ["shift-multi"],
    gesture: "Hold [F] + [A]/[B]/[C] · defaults: DNR, IPO, WDH",
    summary: "Assign Menu items, MODS → PWR, or supported F-LIST actions. Fresh stock defaults are [F]+[A] DNR, [F]+[B] IPO, and [F]+[C] WDH (filter width); Menu 04-01, 11-07, 16-01–16-06, and PWR edit live with MULTI when bound.",
    howTo: "Hold [F] + tap [A], [B], or [C] to trigger your shared shortcuts. Rebind by holding [A]/[B]/[C] in Menu browse, pressing [F]+[A/B/C] in F-LIST or MODS → PWR, or connecting over USB in the browser Presets editor (presets.html).",
    keywords: [
      "usb", "lsb", "sideband", "bfo", "11-07", "ssb", "voice", "flip", "toggle", "phone", "jacco",
      "power", "watts", "qrp", "tx power", "16-01", "16-03", "rf power", "pota",
      "cw", "keyer", "straight key", "iambic", "paddle", "bug", "04-01", "morse",
      "dnr", "ipo", "wdh", "width",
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
    summary: "Keep 15 plain soft-key shortcuts: separate SSB, CW, DATA, and FM/AM sets on Page 1 plus a shared Page 2. Bind F-LIST functions, numbered Menu items, the MODS grid, or eligible tools. A tool key can transmit.",
    howTo: "Change modes to switch Page 1 automatically, or flip to Page 2 with [F]+[CLAR]. Hold a letter on an F-LIST function or on PWR, QTUNE, or SWEEP in MODS. Tap CLAR first on MODS to assign the grid instead. In Menu browse, tap a letter, wait at least 0.25 s for the prompt, then tap it again.",
    keywords: ["soft keys", "softkeys", "a b c", "pages", "p1", "p2", "clar", "per-mode", "hybrid", "ssb", "cw", "data", "fm", "shortcuts", "buttons", "programmable", "menu", "f-list"],
  },
  {
    id: "idle-multi-knob",
    title: "Shift MULTI Knob ([F] + turn MULTI)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "shift-multi",
    gesture: "Hold [F] + turn MULTI on RX",
    summary: "Turn MULTI while holding [F] to adjust TX power, CW speed, filter WIDTH, or any editable Menu row while leaving plain MULTI stock.",
    howTo: "Hold [F] and turn MULTI on the RX screen (defaults to Dynamic TX Power, resolving your active TX band and mode across 16-01–16-06). To rebind, press [F] + push MULTI on MODS → PWR, an adjustable F-LIST function, or any editable Menu row.",
    keywords: ["multi", "knob", "shift multi", "width", "wdh", "cw speed", "wpm", "rf gain", "dnr", "dial", "idle", "power", "watts"],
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
    gesture: "Long-hold CH1–CH5 on [A]/[B]/[C] (~1 s)",
    summary: "Repeat a recorded SSB voice CQ up to 5 times using F-LIST PB and Menu 04-04 interval, with RP1–RP5 / countdown readout and instant cancel on any control. Simulator tested only; transmits.",
    howTo: "Assign CH1–CH5 to [A], [B], or [C], turn F-LIST PB on, set Menu 04-04 BEACON INTERVAL, then long-hold (~1 s) on USB/LSB simplex. Short press stays one-shot.",
    keywords: ["voice", "cq", "repeat", "dvs", "ch1", "ch2", "ch3", "ch4", "ch5", "beacon", "04-04", "ssb", "parrot", "keyer"],
  },
  {
    id: "operating-profiles",
    title: "One-Stop Operating Profiles (SSB / CW / FT8 / POTA)",
    taskGroup: "Shortcuts & Profiles",
    tier: "recommended",
    modId: "profiles",
    gesture: "Tap [F] → MODS → PROFL",
    summary: "Save up to four complete radio setups (mode, power, audio routing, PTT, EQ) and recall an entire operating style in seconds.",
    howTo: "Tap [F] to the MODS page, choose PROFL, turn MULTI to a slot, and tap MULTI to load or hold ~1 s to save your current radio setup.",
    keywords: ["profiles", "presets", "ft8", "pota", "ssb", "cw", "switch", "save", "recall", "setup", "audio", "eq"],
  },
  {
    id: "dual-tx-meters",
    title: "Watch Power & SWR Together on TX",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "dual-tx-meter",
    gesture: "Always on during transmit",
    summary: "See both output power and SWR (or ALC/COMP/ID) simultaneously while transmitting — VFO-B returns automatically on receive.",
    howTo: "Always active on TX. Pick your primary meter via F-LIST → MTR (PO+SWR, SWR+PO, ALC+PO, COMP+ALC, or ID+PO).",
    keywords: ["meter", "swr", "po", "power", "alc", "comp", "tx", "transmit", "dual", "bars"],
  },
  {
    id: "live-voltage",
    title: "Live DC Supply Voltage",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "voltmeter",
    gesture: "Always on · RX & TX",
    summary: "Monitor battery voltage right in the top-right corner during receive and transmit so you spot LiFePO4 sag immediately.",
    howTo: "Always visible on screen (e.g. 13.4 V) with no setup required. Also adds the RM8; CAT voltage query.",
    keywords: ["voltage", "voltmeter", "battery", "lifepo4", "sag", "dc", "supply", "pota", "portable", "rm8"],
  },
  {
    id: "scope-auto-level",
    title: "Band Scope Auto Level (AUT)",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "scope-auto-level",
    gesture: "Band Scope → tap [C] (LV1 / LV2 / LV3 / AUT)",
    summary: "Automatically tracks each band scope sweep’s noise floor and stretches real signals across the full 25-pixel LCD bar height while clamping quiet bands.",
    howTo: "Defaults ON (inverted AUT on [C]) on a fresh flash. Open the built-in Band Scope and tap [C] to compare AUT against stock LV1, LV2, and LV3 instantly on a frozen trace.",
    keywords: ["scope", "band scope", "spectrum", "auto level", "aut", "noise floor", "contrast", "lv1", "lv2", "lv3", "bars", "lcd"],
  },
  {
    id: "swr-tone",
    title: "SWR Audio Tone for Hands-Free Tuning",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "swr-tone",
    gesture: "Hold [F] + tap [A→M] on RX (default OFF)",
    summary: "Opt-in falling-pitch local audio cue (480 Hz at 1.0:1 up to 1040 Hz at 4.0:1+) during Quick Tune and SWR Sweep so you can tune by ear. Simulator tested only — dummy-load RF check required before on-air use.",
    howTo: "Hold [F] + tap [A→M] on normal RX to toggle SWR Tone ON/OFF (persists across power cycles; volume follows Menu 05-04 GENERAL BEEP LEVEL even with MONI OFF). Verify zero TX modulation leakage on a dummy load before on-air use.",
    keywords: ["swr", "tone", "audio", "pitch", "beep", "tune", "quick tune", "sweep", "hands-free", "blind", "tuner", "05-04"],
  },
  {
    id: "band-badge",
    title: "Momentary Band Badge on Band Changes",
    taskGroup: "Display & Metering",
    tier: "recommended",
    modId: "band-badge",
    gesture: "Automatic for ~2 s after changing bands on RX",
    summary: "Briefly shows the active meter band (160, 80M–10M, 6M, MW, GEN) in an unoccupied side badge for ~2 seconds after changing bands on receive.",
    howTo: "Step bands with [BAND] or [FAST]+[BAND] (or tune across a band edge) to see the meter band briefly in a free side badge. Automatically suppressed when using stock BAND SELECT and clears immediately on TX or Menu.",
    keywords: ["band", "badge", "meter band", "160", "80m", "60m", "40m", "30m", "20m", "17m", "15m", "12m", "10m", "6m", "mw", "gen", "bandupdown"],
  },
  {
    id: "per-band-filters",
    title: "Keep Filter & DSP Settings Across Band Changes",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "band-filters",
    gesture: "Automatic across bands, VFOs & memories",
    summary: "Stop losing your narrow CW width, IF shift, DNR, APF, and Clarifier settings every time you hop bands or swap VFOs.",
    howTo: "Always on — adjust filters per band as usual and they stay put when you return.",
    keywords: ["filter", "width", "shift", "dnr", "apf", "clarifier", "band", "memory", "preserve", "cw", "ssb"],
  },
  {
    id: "data-wide-default",
    title: "Full 3 kHz FT8 / Digital Waterfall by Default",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "data-wide-default",
    gesture: "Automatic in DATA-U and DATA-L",
    summary: "DATA-U and DATA-L open at 3000 Hz instead of 500 Hz so your entire FT8, JS8Call, or VarAC waterfall is visible right away.",
    howTo: "Always active in DATA-U and DATA-L. NAR still switches to 300 Hz and full 50–3000 Hz manual adjustment remains unchanged.",
    keywords: ["data", "ft8", "ft4", "js8", "js8call", "varac", "winlink", "digital", "waterfall", "3000", "3 khz", "width"],
  },
  {
    id: "quick-tune",
    title: "5 W Quick Tune Carrier for Manual Tuners",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "quick-tune",
    gesture: "Tap [F] → MODS → QTUNE",
    summary: "Request a CW carrier for up to 10 seconds while watching SWR. Quick Tune requests at most 5 W. Output has not been verified on a radio with this version.",
    howTo: "Check the transmit frequency first. Tap [F] to MODS, turn MULTI to QTUNE and press once to start. Watch the countdown. Press again to stop. Mode and power settings stay unchanged.",
    keywords: ["tune", "tuner", "quick tune", "qtune", "carrier", "swr", "5w", "5 w", "cw", "manual tuner", "antenna"],
  },
  {
    id: "band-up-down",
    title: "One-Press Band Up / Down",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "bandupdown",
    gesture: "Tap [BAND] up · [FAST]+[BAND] down",
    summary: "Step bands with a single tap instead of spinning the main dial, while keeping long-press [BAND] for MODE SELECT.",
    howTo: "Tap [BAND] to move up one band, hold [FAST] + tap [BAND] to move down, or hold [BAND] alone for MODE SELECT.",
    keywords: ["band", "up", "down", "step", "switch band", "mode select", "fast"],
  },
  {
    id: "smart-quick-dial",
    title: "Smart Quick Dial (Mode-Aware & Sticky MULTI)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "recommended",
    modId: "smart-quick-dial",
    gesture: "Press MULTI on VFO · Menu 14-01 AUTO / 1–500 kHz",
    summary: "Adds mode-aware AUTO (500 Hz CW/DATA, 1 kHz SSB) plus 1/5/10 kHz steps in Menu 14-01 and keeps Quick Dial sticky while fine-tuning with the Main VFO knob.",
    howTo: "Press MULTI once on the VFO screen for coarse grid jumps and use the Main VFO dial for fine tuning without cancelling Quick Dial. Pick AUTO or 1/5/10/50/100/500 kHz in Menu 14-01.",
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

  // ── Optional customizations ───────────────────────────────────────────────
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
    id: "fc50-wait-defer",
    title: "Keep Frequency Visible While Tuning (FC-50)",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "waitdefer",
    gesture: "Automatic when an FC-50 tuner is connected",
    summary: "Optional for FC-50 owners: defers the WAIT banner while you spin the VFO so the frequency stays readable.",
    howTo: "Click “Add to build” below or enable under Customize if you use a Yaesu FC-50 external tuner (inert without an FC-50).",
    keywords: ["fc-50", "fc50", "wait", "tuner", "frequency", "defer", "tuning"],
  },
  {
    id: "atas-tune",
    title: "Smart ATAS-120A Tuning",
    taskGroup: "Tuning, Filters & Digital",
    tier: "optional",
    modId: "atas-tune",
    gesture: "Hold [F] + tap [V/M] to pick target SWR",
    summary: "Optional for ATAS-120A owners: slows motor steps near resonance, backs up on overshoot, and saves your target SWR.",
    howTo: "Click “Add to build” below or enable under Customize, set Menu 16-15 TUNER SELECT to ATAS, then hold [F] + tap [V/M] to cycle targets.",
    keywords: ["atas", "atas-120", "atas-120a", "screwdriver", "mobile", "tuner", "antenna"],
  },

  {
    id: "swr-hold",
    title: "Check peak SWR after unkeying",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "swr-hold",
    gesture: "First 10 seconds of RX",
    summary: "After you unkey, see the highest valid SWR from the transmission you just finished.",
    howTo: "Unkey and check either side of the display. You can leave the live meter on PO or ALC. SWR over 1.5 means the peak was 1.5. With one free row you see just 1.5. No valid reading means no badge.",
    keywords: ["swr", "hold", "peak", "unkey", "receive", "reflected", "meter"],
  },
  {
    id: "s-meter-hold",
    title: "Remember the caller’s signal strength",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "s-meter-hold",
    gesture: "First 5 seconds of TX",
    summary: "When you key up to reply, see the peak signal from your last five seconds of listening.",
    howTo: "Look for the frozen reading during the first five seconds of TX. Unkeying clears it. PK over S7 means a peak of S7. S9 over +10 means 10 dB over S9. With one free row you see S7 or +10.",
    keywords: ["s-meter", "smeter", "hold", "peak", "rx", "signal", "report", "s9"],
  },
  {
    id: "swr-sweep",
    title: "Automatic SWR Sweep",
    taskGroup: "Display & Metering",
    tier: "optional",
    modId: "swr-sweep",
    gesture: "Tap [F] → MODS → SWEEP",
    summary: "Automatically transmits on 41 frequencies and graphs SWR across 200 kHz. Simulator tested only. Not for on-air use.",
    howTo: "Press MULTI for one pass. Hold about a second and release to repeat until stopped. Press to pause, turn to inspect and tap F to exit.",
    keywords: ["swr", "sweep", "scan", "graph", "curve", "dip", "bench"],
  },
  {
    id: "idle-sleep",
    title: "Runtime CPU Idle Sleep (MAIN + PANEL)",
    taskGroup: "Power & Battery",
    tier: "optional",
    modId: "idle-sleep",
    gesture: "Always on · 0 B RAM/FRAM · mixed-flash safe",
    summary: "Optional battery-saver: puts both MAIN and PANEL MCUs into CPU Sleep mode while idle between 1 ms ticks and UART frames without altering clocks, audio, or timing. Simulator tested only.",
    howTo: "Click “Add to build” below or enable under Customize (Power & Battery). MAIN and PANEL halves are independent and safe to flash separately; bench current measurements are pending.",
    keywords: ["idle", "sleep", "cpu", "power", "battery", "current", "draw", "lifepo4", "pota", "portable", "standby", "sbycr", "eco"],
  },
  {
    id: "eco-dim",
    title: "Eco Backlight Dimming & True 0% Off",
    taskGroup: "Power & Battery",
    tier: "optional",
    modId: "eco-dim",
    gesture: "F → MODS → ECO · [F] + [FAST] Dark/Wake",
    summary: "Optional battery-saver: two-stage inactivity auto-dim and true 0% PWM backlight off while keeping reflective LCD glass readable, plus manual 00 in Menus 02-02–02-04. Defaults OFF; simulator tested only.",
    howTo: "Click “Add to build” below or enable under Customize (Power & Battery). Set timeout via F → MODS → ECO (OFF, 15s, 30s, 60s, 3m) or toggle instant Dark/Wake with [F] + [FAST] or a bound TOOL:ECO soft key.",
    keywords: ["eco", "dim", "backlight", "brightness", "lcd", "dark", "wake", "battery", "power", "02-02", "02-03", "02-04", "pwm", "pota", "portable", "night"],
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

function toggleCatalogChoice(choices, item, enable, notes) {
  if (enable) {
    choices.add(item.id);
    for (const req of item.requires) {
      if (!isPlumbingPatch(PATCH_BY_ID[req]) && !choices.has(req)) {
        choices.add(req);
        notes.push(`Also enabled required ${PATCH_BY_ID[req].shortName}`);
      }
    }
    for (const id of choices) {
      const other = PATCH_BY_ID[id];
      if (item.conflicts.includes(id) || other.conflicts.includes(item.id)) {
        choices.delete(id);
        notes.push(`Swapped out ${other.shortName}`);
      }
    }
  } else {
    choices.delete(item.id);
    for (const id of choices) {
      const other = PATCH_BY_ID[id];
      if (other.requires.includes(item.id)) {
        choices.delete(id);
        notes.push(`Also disabled ${other.shortName} (requires ${item.shortName})`);
      }
    }
  }
}

/** Toggle an independent choice, then derive the installed patch stack. */
export function togglePatchSelection(
  currentIds,
  toggleId,
  enable,
  { includeNonSimulatable = false } = {}
) {
  const item = PATCH_BY_ID[toggleId];
  if (!Object.hasOwn(PATCH_BY_ID, toggleId) || isPlumbingPatch(item) ||
      (!includeNonSimulatable && !item.simulatable)) {
    return { nextIds: new Set(currentIds), notes: [] };
  }
  const choices = new Set(catalogChoiceIds(currentIds));
  const notes = [];
  toggleCatalogChoice(choices, item, enable, notes);
  return { nextIds: expandInternalDependencies(choices), notes };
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
    version: "0.2.0",
    shortName: "Badge Bus",
    source: {
      type: "local",
      url: "./patches/badge-bus.patch.json",
      sha256: "fd98207441d47582f43af8ac97602fd1925bdef11703d0bf8b2451cadaea1158",
    },
  },
  {
    id: "display-bus",
    version: "0.3.0",
    shortName: "Display Bus",
    source: {
      type: "local",
      url: "./patches/display-bus.patch.json",
      sha256: "7708597528d0f6531d83c714401578d01941505f266ec0ed782529716bbb4de8",
    },
  },
  {
    id: "swr-meter",
    version: "0.1.0",
    shortName: "SWR Meter",
    source: {
      type: "local",
      url: "./patches/swr-meter.patch.json",
      sha256: "f0fd835abdb52d40375d4e3fd43cda99d3c95988533b3aefdfb1aaca55c9528e",
    },
  },
  {
    id: "swr-replay",
    version: "0.3.0",
    shortName: "SWEEP renderer",
    source: {
      type: "local",
      url: "./patches/swr-replay.patch.json",
      sha256: "4dfee38fa58527ba054f4e689a20b57f86c8a03f14ef9c4e24cf75c985ac1a33",
    },
  },
  {
    id: "tx-bus",
    version: "0.4.3",
    shortName: "TX Bus",
    source: {
      type: "local",
      url: "./patches/tx-bus.patch.json",
      sha256: "c407613043cb802d5cd2f8b4e0e154fc2216fd5b4fd257aadcd1114e2a0ba962",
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
    version: "0.1.0",
    shortName: "lifecycle-bus",
    source: {
      type: "local",
      url: "./patches/lifecycle-bus.patch.json",
      sha256: "91699acdb453e9b580e04400e79eb606b6414a4966bc70702bf43d05c5d4a4ac",
    },
  },
  {
    id: "function-pages",
    version: "0.7.1",
    shortName: "function-pages",
    source: {
      type: "local",
      url: "./patches/function-pages.patch.json",
      sha256: "7aea18e437c9c3705dc6a89a75acb69701768f2274148292f07f733273bf2618",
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
