// SemVer major.minor-keyed hardware test status.
// Patch bumps (e.g. 1.0.0 -> 1.0.1) inherit status automatically; minor/major
// bumps (e.g. 1.0.0 -> 1.1.0) fail closed to "untested" until recorded.
// Local ft-891-patches entries are synced from patches/*/patch.toml via
// `mise run sync-web-patches`.

const UPSTREAM_TESTED = [
  {
    id: "voltmeter",
    version: "1.1",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (hides voltage readout while DVS PLAY/REC, TOT, or APO status box is active and restores automatically); physical radio verification pending.",
  },
  { id: "voltmeter", version: "1.0", status: "bench" },
  {
    id: "keyhook-chain",
    version: "1.2",
    status: "cpu",
    note: "Relocated 3-slot head (0x2F480, clear of modekeys 1.1 and bandupdown 3.0) verified offline via verify.sh and in dual-MCU RadioSim with bandupdown 3.0 + key-bus + mode-select; physical radio retest pending.",
  },
  {
    id: "keyhook-chain",
    version: "1.1",
    status: "cpu",
    note: "Relocated head (0x2F380, clear of modekeys 1.1) verified offline via verify.sh and in dual-MCU RadioSim with bandupdown 2.0 + key-bus; physical radio retest pending.",
  },
  {
    id: "bandupdown",
    version: "3.0",
    status: "cpu",
    note: "Silent-band rewrite verified in dual-MCU RadioSim on relocated keyhook-chain 1.2 (coexists with key-bus and mode-select); upstream verified on hardware with upstream keyhook-chain, physical retest with relocated keyhook-chain 1.2 pending.",
  },
  {
    id: "bandupdown",
    version: "2.0",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim on relocated keyhook-chain 1.1 (coexists with key-bus and eq); upstream tested on hardware with keyhook-chain 1.0, physical retest with keyhook-chain 1.1 pending.",
  },
  { id: "bandupdown", version: "1.1", status: "bench" },
  {
    id: "bandupdown",
    version: "1.0",
    status: "issue",
    note: "Quick stepping worked, but a two-second BAND hold stepped up on release instead of opening MODE SELECT (#73).",
  },
  { id: "modekeys", version: "1.1", status: "bench" },
  { id: "modekeys", version: "1.0", status: "bench" },
  { id: "ifshift_preserve", version: "3.1", status: "bench" },
  {
    id: "quickdial_fine",
    version: "1.4",
    status: "cpu",
    note: "Menu 14-01 options confirmed on radio; Quick Dial tuning step behavior pending.",
  },
  { id: "waitdefer", version: "1.3", status: "cpu" },
  { id: "scope", version: "1.2", status: "untested" },
  { id: "scope", version: "1.1", status: "untested" },
  {
    id: "eq",
    version: "2.0",
    status: "bench",
    note: "Verified on physical FT-891 (DSP V02-05) by Franco Venturi (K4VZ) with upstream keyhook-chain 1.1 (including power-cycle persistence and CAT <-> panel preset cross-recall); physical retest stacked with relocated keyhook-chain 1.2 and ft-891-patches DSP mods pending. Strictly DSP 02-05 (CS4270) only.",
  },
  {
    id: "eq",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (DSP V02-05) by Franco Venturi (K4VZ) with keyhook-chain 1.0; physical retest stacked with relocated keyhook-chain 1.1 and ft-891-patches DSP mods pending. Strictly DSP 02-05 (CS4270) only.",
  },
];

// Keep evidence for earlier versions when the bundled minor version changes.
const LOCAL_HISTORICAL = [
  { id: "function-pages", version: "1.2", status: "cpu" },
  {
    id: "spectral-dnr",
    version: "0.1",
    status: "bench",
    note: "Verified on physical FT-891 (DSP 02-05, Dist 30, 2027-01-02, reported by Jens / DJ2GMS): flashed cleanly and confirmed working extremely well on SSB reception. Full formal bench-card checks remain optional follow-up. Strictly DSP 02-05 (CS4270) only.",
  },
  { id: "mode-select", version: "1.1", status: "cpu" },
  { id: "menu-bus", version: "1.1", status: "bench" },
  { id: "voice-memory-repeat", version: "1.4", status: "cpu" },
  { id: "key-bus", version: "1.1", status: "cpu" },
  { id: "tx-bus", version: "0.9", status: "cpu" },
  { id: "display-bus", version: "0.6", status: "cpu" },
  {
    id: "atas-tune",
    version: "0.4",
    status: "issue",
    note: "Known physical ATAS-120A issue (Dist 23 build 0B0GHAKHKE, 2026-12-30, K8MRD review): aborted early around 2.8-3.0:1 SWR on 20 m and 40 m and triggered repeated 60 s ATAS recalibrations. Demoted from Recommended until fixed and re-verified on physical ATAS-120A hardware.",
  },
  { id: "swr-replay", version: "0.4", status: "cpu", note: "PANEL CPU and RadioSim only." },
  { id: "voice-memory-repeat", version: "1.3", status: "cpu" },
  { id: "quick-tune", version: "2.5", status: "cpu" },
  { id: "tx-bus", version: "0.8", status: "cpu" },
  {
    id: "cw-decode",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): live CW send decoding confirmed on hardware; known stack UX overlap with dual-tx-meter covering the page-4 sub-display during TX.",
  },
  {
    id: "menu-bus",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): Menu 19-xx group browsing, editing, and persistence exercised across 19-01..19-10.",
  },
  { id: "cw-hang", version: "0.1", status: "cpu" },
  { id: "dual-tx-meter", version: "1.1", status: "cpu" },
  { id: "voice-memory-repeat", version: "1.2", status: "cpu" },
  {
    id: "voice-memory-repeat",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 15 072NWC6KEF, 2026-12-23, Nallo_pro): DVS voice memory playback and repeat confirmed on real radio.",
  },
  {
    id: "s-meter-hold",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 15 072NWC6KEF, 2026-12-23, Nallo_pro): live peak-hold LCD rendering (PK / S9) confirmed on real radio with photo.",
  },
  { id: "badge-bus", version: "0.2", status: "cpu" },
  {
    id: "band-badge",
    version: "0.1",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (all 13 band labels, bandupdown taps/chords, stock BAND SELECT suppression, TX clear, VFO boundary tuning, stationary expiry, and multi-client Badge Bus coexistence).",
  },
  { id: "band-key", version: "0.3", status: "cpu" },
  {
    id: "cw-decode",
    version: "0.2",
    status: "cpu",
    note: "RadioSim with MAIN 01-10 and stock PANEL 01-01: straight-key and paddle timing, keying and sidetone with break-in off, virtual TX with break-in on, Menu/CAT persistence, and MODS/display coexistence. No physical radio testing.",
  },
  { id: "data-wide-default", version: "0.2", status: "cpu" },
  { id: "display-bus", version: "0.4", status: "cpu" },
  {
    id: "eco-dim",
    version: "0.3",
    status: "cpu",
    note: "Simulator-verified in host C, H8SX CPU sim, and dual-MCU RadioSim (auto-dim progression, FRAM persistence across power cycles, Menu 19-04 / CAT EX1904 configuration & wake, CAT/S-meter immunity, Stage 2 first-key swallow vs Stage 1 pass-through, encoder/PWR/PTT/CW wake matrix, HI-SWR/TOT/APO alarm wake, manual 00 in Menus 02-02..02-04 & CAT DA/EX with 02-01 guard, and full mixed-flash MAIN/PANEL matrix).",
  },
  { id: "lifecycle-bus", version: "0.1", status: "cpu" },
  {
    id: "menu-bus",
    version: "0.2",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim (empty-bus stock equivalence, non-contiguous slot scrolling/editing/CLAR reset/commit, rollback-safe FRAM 0x0156 clamping, CAT EX19XX read/write/error/stock-passthrough, and full Recommended stack coexistence including build-version 18-01).",
  },
  {
    id: "scope-auto-level",
    version: "0.2",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (noisy band + weak signals, quiet-band MIN_SPAN=64 clamp, single strong adjacent spike p98 clipping, out-of-band zeros, instant [C] A/B toggle preserving raw scope_bins_buf, inverted AUT softkey LCD rendering, FRAM persistence across power cycles, stock rollback invariance, startup 0x70 scope path, and stacking with UPSTREAM_RECOMMENDED + ft891_scope).",
  },
  { id: "swr-hold", version: "0.2", status: "cpu" },
  { id: "swr-meter", version: "0.1", status: "cpu", note: "CPU and RadioSim tests only. No stock entry point." },
  { id: "swr-sweep", version: "0.7", status: "cpu" },
  { id: "cw-decode", version: "0.1", status: "cpu" },
  { id: "dual-tx-meter", version: "1.0", status: "bench" },
  { id: "function-pages", version: "0.7", status: "cpu" },
  { id: "menu-favorites", version: "1.13", status: "cpu" },
  { id: "mode-select", version: "0.3", status: "cpu" },
  { id: "profiles", version: "0.3", status: "cpu" },
  { id: "s-meter-hold", version: "0.2", status: "cpu" },
  { id: "shift-multi", version: "0.7", status: "cpu" },
  { id: "softkey-pages", version: "2.3", status: "cpu" },
  { id: "swr-sweep", version: "0.5", status: "cpu" },
  { id: "true-ipo", version: "0.1", status: "cpu" },
  { id: "tx-bus", version: "0.6", status: "cpu" },
  { id: "voice-memory-repeat", version: "0.1", status: "cpu" },
  { id: "menu-bus", version: "0.1", status: "cpu" },
  { id: "menu-favorites", version: "1.12", status: "cpu" },
  { id: "shift-multi", version: "0.6", status: "cpu" },
  { id: "softkey-pages", version: "2.2", status: "cpu" },
  { id: "quick-tune", version: "2.3", status: "cpu" },
  { id: "swr-replay", version: "0.3", status: "cpu", note: "PANEL CPU and RadioSim only." },
  { id: "swr-sweep", version: "0.4", status: "cpu" },
  { id: "tx-bus", version: "0.4", status: "cpu" },
  { id: "dynamic-power", version: "0.1", status: "cpu" },
  { id: "menu-favorites", version: "1.10", status: "cpu" },
  { id: "shift-multi", version: "0.5", status: "cpu" },
  { id: "function-pages", version: "0.6", status: "cpu" },
  { id: "menu-favorites", version: "1.9", status: "cpu" },
  { id: "shift-multi", version: "0.4", status: "cpu" },
  { id: "softkey-pages", version: "2.0", status: "cpu" },
  { id: "function-pages", version: "0.5", status: "cpu" },
  { id: "idle-multi", version: "0.3", status: "cpu" },
  { id: "menu-favorites", version: "1.7", status: "cpu" },
  { id: "mode-select", version: "0.1", status: "cpu" },
  { id: "softkey-pages", version: "1.3", status: "cpu" },
  { id: "function-pages", version: "0.4", status: "cpu" },
  { id: "idle-multi", version: "0.2", status: "cpu" },
  { id: "menu-favorites", version: "1.2", status: "cpu" },
  { id: "quick-tune", version: "2.2", status: "cpu" },
  { id: "softkey-pages", version: "1.0", status: "bench" },
  { id: "swr-sweep", version: "0.3", status: "cpu" },
  { id: "tx-bus", version: "0.3", status: "cpu" },
  { id: "menu-favorites", version: "1.1", status: "cpu" },
  { id: "menu-favorites", version: "1.0", status: "bench" },
  { id: "quick-tune", version: "2.1", status: "cpu" },
  { id: "swr-sweep", version: "0.1", status: "cpu" },
  { id: "swr-sweep", version: "0.2", status: "cpu" },
  { id: "tx-bus", version: "0.2", status: "cpu" },
  { id: "quick-tune", version: "2.0", status: "cpu" },
  { id: "profiles", version: "0.2", status: "cpu" },
  {
    id: "quick-tune",
    version: "1.0",
    status: "bench",
    note: "Tested on physical FT-891 (2026-12-13); CW tune carrier stayed <= 5 W on an external wattmeter.",
  },
  { id: "key-bus", version: "1.0", status: "bench" },
  {
    id: "idle-multi",
    version: "0.1",
    status: "issue",
    note: "F + turn beeped and dismissed preview; plain MULTI had no visible WDH response (#70).",
  },
];

// local-evidence:start
const LOCAL_TESTED = [
  {
    id: "atas-tune",
    version: "0.5",
    status: "cpu",
    note: "Simulator tested for v0.5.0 (jitter immunity, stiction/deadband, 20 m & 40 m narrow dips, bit-6 recalibration preservation, and legacy 0xA7 FRAM migration); awaiting physical FT-891 + ATAS-120A 20 m / 40 m bench re-verification after Dist 23 v0.4.0 field failure (#373).",
  },
  { id: "badge-bus", version: "1.1", status: "cpu" },
  { id: "band-badge", version: "1.1", status: "cpu" },
  {
    id: "band-filters",
    version: "1.1",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): per-band filter/DSP retention confirmed in field use.",
  },
  {
    id: "band-key",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): Menu 19-05 = UP-DN band stepping confirmed on hardware.",
  },
  { id: "build-version", version: "1.0", status: "bench" },
  { id: "cat-atas-tune", version: "0.1", status: "cpu" },
  {
    id: "cat-dvs-upload",
    version: "0.1",
    status: "cpu",
    note: "Verified offline (H8SX + C674x assembly, static load/FP4/write-port hazard & NOR-write audit, IMA-ADPCM codec parity, ft891_scope + dsp-idle stacking under 128 KiB 2-sector NOR ceiling) and in Tri-MCU RadioSim acceptance (CH1-CH5 erase, Raw bit-exact upload/readback/playback, Processed PROC+EQ+Passband upload/readback/playback, zero SBL faults). Physical radio bench verification pending. Strictly DSP 02-05 (CS4270) only.",
  },
  {
    id: "cat-queue-sync",
    version: "0.1",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim (with mid-copy ISR injection), and dual-MCU RadioSim acceptance tests across 0..44 ms boot phases, multi-command raw bursts, 30-slot ring wraparound, AI1 concurrent pushes, and Recommended stack coexistence; physical bench check pending.",
  },
  {
    id: "cessb",
    version: "0.2",
    status: "cpu",
    note: "Verified offline (H8SX + C674x assembly, host C behavioral tests, H8SX simulator unit tests, static C674x load/FP4-latency/write-port/CFG/DVS/EMIFA audit, AH065_V0205.dat solo + dsp-idle + ft891_scope stacking), in dual-MCU RadioSim acceptance (Menu 19-13 UI toggle, CAT EX1913, FRAM persistence, 0x56 bit-14 gating on PROC OFF vs PROC ON, and live toggle invalidation), and on the native C99 TMS320C6746 system emulator across a 9-voice 96 kHz speech corpus (4 Kokoro TTS + 5 real human recordings, plus 3-tone odd-harmonic probe and bit-exact stock PROC parity with bit 14 set). Physical radio bench verification pending. Strictly DSP 02-05 (CS4270) only.",
  },
  {
    id: "clar-xit",
    version: "0.1",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (short/long [CLAR] from OFF and ON, saved RX/TX/TRX 05-18 preservation across power cycles and menu saves, RX/TX synth offset routing, TX mid-hold guard, instant stock behavior in menus/popups/scan, external OFF auto-clear, and stacking with softkey-pages, band-filters, and menu-favorites).",
  },
  {
    id: "ctcss-lpf-sync",
    version: "0.1",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim acceptance tests for cold boot in FM TSQL (<= 127.3 Hz and >= 131.8 Hz) and DCS, MULTI-knob scrolling across 127.3 <-> 131.8 Hz and DCS codes, non-FM / non-PD2 Port D preservation, and Recommended stack coexistence; physical bench check pending.",
  },
  { id: "cw-decode", version: "1.1", status: "cpu" },
  {
    id: "cw-wpm-badge",
    version: "0.1",
    status: "cpu",
    note: "Verified offline (host C model, H8SX CPU sim) and in Dual-MCU RadioSim acceptance (CW and CW-R display, hidden on USB/LSB/AM/FM/RTTY/DATA, immediate updates via CAT KS; and front-panel WPM/MULTI across single-digit 4..9 and two-digit 10..60 WPM, Menu 19-33 / CAT EX1933 toggle and FRAM persistence, [CLAR] reset, and stacking with voltmeter, NAR, FST, swr-hold, s-meter-hold, and P1/P2). Physical radio bench verification pending.",
  },
  {
    id: "data-wide-default",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): wide DATA default filter width confirmed on hardware.",
  },
  { id: "display-bus", version: "0.8", status: "cpu" },
  {
    id: "dsp-idle",
    version: "0.2",
    status: "cpu",
    note: "Verified offline (C674x assembly, static hazard audit, AH065_V0205.dat solo + ft891_scope stacking) and on the native C99 C674x system emulator (bit-exact TX audio checksum, MEGPD sleep, 250 Hz SPI1, DNR/DNF toggle resets, and [-0.9f, +0.9f] clamp). Physical radio bench verification pending. Strictly DSP 02-05 (CS4270) only.",
  },
  { id: "dual-tx-meter", version: "1.2", status: "cpu" },
  { id: "dynamic-power", version: "0.2", status: "cpu" },
  {
    id: "eco-dim",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): 19-04 = 15 SEC confirmed both Stage 1 (15 s dim, 0.96 A -> 0.90 A) and Stage 2 (30 s true 0% backlight off, 0.87 A, -90 mA total with IPO ON); LCD remained readable in full sunlight and shade.",
  },
  {
    id: "fm-smeter",
    version: "0.1",
    status: "cpu",
    note: "Verified offline (host C model, H8SX CPU sim) and in Dual-MCU RadioSim acceptance (STOCK vs DSP in FM and FM-N, LCD-to-CAT SM0;/RM1; parity, Service Alignment bypass, FRAM persistence across reboot, [CLAR] reset, CAT EX1932, unaffected FM squelch and TX PO, and composition with s-meter-hold and meter-avg). Physical radio bench verification pending.",
  },
  { id: "function-pages", version: "1.3", status: "cpu" },
  {
    id: "idle-sleep",
    version: "0.2",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim acceptance tests; partial physical field run (Dist 20 09KJQ1GK3M, 2026-12-26) confirmed snappy rapid VFO/MULTI tuning at 22.12 MHz with zero lag/glitches. Stock A/B RX current diff and soft [PWR]-off standby (~19 mA) checks pending.",
  },
  { id: "key-bus", version: "1.2", status: "cpu" },
  {
    id: "lifecycle-bus",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): live init/tick/cancel dispatch exercised by eco-dim, band-badge, cw-decode, and voice-memory-repeat.",
  },
  { id: "menu-bus", version: "1.2", status: "cpu" },
  { id: "menu-favorites", version: "1.15", status: "cpu" },
  {
    id: "meter-avg",
    version: "0.1",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim (constant/stepped/alternating 64+192->49 cols, genuine zero, 100 ms settling, 150 ms stale clear, missed-sample aging, zero extra frames when steady, notch/tick/endpoint/peak-collision/decay/peak-expiry pixels, rapid RX<->TX, split, ATAS bit 5 and ext-tuner bit 7 SWR override rejection, popups/scope/warnings, OFF stock parity, mixed MAIN/PANEL safety, and stacking with s-meter-hold, swr-hold, dual-tx-meter, eco-dim, and voltmeter). No physical radio testing.",
  },
  { id: "mode-select", version: "1.2", status: "cpu" },
  { id: "panel-relay", version: "0.1", status: "cpu" },
  { id: "profiles", version: "1.2", status: "cpu" },
  { id: "quick-tune", version: "2.6", status: "cpu" },
  {
    id: "rx-eq",
    version: "0.1",
    status: "cpu",
    note: "Verified offline (H8SX + C674x assembly, host C99 unit tests, H8SX CPU sim, static C674x load/FP4/write-port/CFG/EMIFA audit, solo + 6-way DSP stacking with ft891_scope + dsp-idle + cat-dvs-upload + cessb + spectral-dnr under 131,072 B), in Dual-MCU RadioSim acceptance (Menu 19-31 sub-screen open/edit/save/return, FRAM persistence across reboot, CAT EX1931, MODS -> EQ picker & hotkey bindings on A/B/C, F+A/B/C, and F+MULTI, DSP 0x26..0x2f sync), and on the native C674x emulator (bit-exact stock bypass when OFF, real boost/cut frequency response across target center frequencies, history flush and limiter stability). Physical radio bench verification pending. Strictly DSP 02-05 (CS4270) only.",
  },
  { id: "s-meter-hold", version: "1.1", status: "cpu" },
  {
    id: "scope-auto-level",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): AUT mode cleanly scaled live HF signals above the band noise floor on the built-in LCD band scope.",
  },
  {
    id: "scope-band-switch",
    version: "0.1",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim acceptance tests across 9.9 MHz RX BPF, 13.9 MHz 1st-LO VCO, and 33.0 MHz combined BPF+VCO boundaries (decoding live Port A latch-6 shift-register frames), state-4 VFO restoration, and Recommended stack coexistence; physical bench check pending.",
  },
  { id: "scratch-bus", version: "0.1", status: "cpu" },
  { id: "shift-multi", version: "0.8", status: "cpu" },
  {
    id: "smart-cw-bkin",
    version: "0.2",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim (default AUTO 8d, all 6 AUTO presets with live ms LCD display, monotonic scroll continuity AUTO 4d..AUTO 21d <-> 30msec..3000msec, [CLAR] reset and default indicator on AUTO 8d, EX0709 read/write, SD read safety and write-to-FIXED persistence, 07-13 QSK delay bit isolation, FRAM persistence, stock rollback safety, Operating Profiles save/recall, speed scaling 15/20/30/45/60 WPM with 120 ms floor and 1500 ms cap, non-paddle/overlap exclusions, and stacking). No physical radio testing.",
  },
  {
    id: "smart-quick-dial",
    version: "0.2",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (Menu 14-01, CAT EX1401, CW/SSB/RTTY/DATA grid snapping, Sticky Quick Dial, soft-key exit, Memory->MT focus clearing, and stacking); awaiting physical radio check.",
  },
  { id: "softkey-pages", version: "2.4", status: "cpu" },
  {
    id: "sotamat",
    version: "0.1",
    status: "cpu",
    note: "Prototype verified in host C99 (plus WSJT-X ft8code vectors & jt9 -8 WAV decode), isolated H8SX CPU sim, and dual-MCU RadioSim acceptance tests; physical dummy-load + SDR bench check pending.",
  },
  {
    id: "spectral-dnr",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (DSP 02-05, Dist 30, 2027-01-02, reported by Jens / DJ2GMS): flashed cleanly and confirmed working extremely well on SSB reception. Full formal bench-card checks remain optional follow-up. Strictly DSP 02-05 (CS4270) only.",
  },
  { id: "swr-hold", version: "1.1", status: "cpu" },
  {
    id: "swr-meter",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 20 09KJQ1GK3M, 2026-12-26): exercised live by swr-hold and swr-sweep.",
  },
  {
    id: "swr-replay",
    version: "0.5",
    status: "cpu",
    note: "PANEL CPU and RadioSim only.",
  },
  {
    id: "swr-sweep",
    version: "0.8",
    status: "cpu",
    note: "0.7.0 partial physical field run (Dist 20 09KJQ1GK3M, 2026-12-26) hit #345 (>= 3.0:1 edge-SWR abort on 40 m ATAS); 0.8.0 fixes #345 in simulation and requires hardware re-verification.",
  },
  {
    id: "swr-tone",
    version: "0.3",
    status: "cpu",
    note: "Simulator-verified in host C, H8SX CPU sim, and dual-MCU RadioSim (default-OFF FRAM persistence, Menu 19-02 / CAT EX1902 toggle, Quick Tune USB MONI=OFF falling-pitch curve 3.0->2.0->1.5->1.0:1, Menu 05-04 volume tracking & mute, SWR Sweep live chirps/gaps/pause/abort/frozen-review silence, every fault/qualification gate, stock key-beep & CW sidetone non-interference, and full-stack Recommended Pack compatibility). Physical dummy-load + second-receiver RF isolation bench check required before on-air use.",
  },
  {
    id: "true-ipo",
    version: "1.0",
    status: "bench",
    note: "Verified on physical FT-891 (Dist 16 07JGVFACYR, 2026-12-23, video-confirmed by Vilen: all 4 (ATT, IPO) states produced distinct S-meter steps on 20 m USB; Dist 20 09KJQ1GK3M, 2026-12-26: acoustic RL1001 check confirmed silent IPO toggle vs audible ATT relay click). Quantitative MDS/IMD RF bench measurements remain optional follow-up.",
  },
  { id: "tx-bus", version: "0.11", status: "cpu" },
  {
    id: "us-60m-vfo",
    version: "0.1",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (RF gate shadow, CAT PC/AI1, Badge Bus, stacking with tx-bus); requires dummy-load bench qualification before on-air use.",
  },
  {
    id: "vfo-accel",
    version: "0.1",
    status: "cpu",
    note: "Verified in host C, H8SX CPU sim, and dual-MCU RadioSim (slow/medium/fast physical dial replays in both directions, exact Hz, OFF parity, band/frequency limits, timer wrap, idle >=80 ms reset, reversal, context changes, CAT ED/EU interleaving, excluded states, FRAM persistence/corrupt fallback/CLAR reset/shortcuts, plus both Recommended and upstream quickdial_fine stacks). No physical radio testing.",
  },
  {
    id: "vfo-dial-steps",
    version: "0.1",
    status: "cpu",
    note: "Simulator-verified in dual-MCU RadioSim (menu scroll/labels/reset, normal & FAST grid-snapped VFO tuning, Clarifier cap, CAT EX1402/1403/1405, power-cycle persistence, factory reset, Operating Profiles save/recall, and stacking with quickdial_fine + UPSTREAM_RECOMMENDED).",
  },
  {
    id: "voice-memory-repeat",
    version: "1.5",
    status: "cpu",
    note: "1.0.0 verified on physical FT-891 (Dist 15 072NWC6KEF, 2026-12-23, Nallo_pro; Dist 20 09KJQ1GK3M, 2026-12-26). 1.2.0 adds Menu 19-18 VMR DELAY / CAT EX1918 (1s..5m) and Menu 19-19 VMR REPEATS / CAT EX1919 (INF default, or 1..10) persisted in one 4 B FRAM record, decouples from stock 04-04, keeps the 25 s per-play DSP watchdog and all safety triggers, and displays a live per-second countdown (RPT 1s..RPT59s, R 1:00..R 5:00) in the top-right PLAY banner (Display Bus slot 5). 1.3.0 changes the default Menu 19-18 VMR DELAY from 10s to 5s. 1.4.0 expands Menu 19-18 VMR DELAY to 19 presets adding 6s, 7s, and 9s via an in-place 4 B v2 FRAM record with v1 cold-boot migration, and shows a brief ~1.5 s PB OFF top-right banner on PB-off long-hold refusal while preserving zero-RF safety. 1.5.0 adds press-and-hold repeat on FH-2 remote keypad buttons 1..5 (with 32-key hold masking, cross-surface cancel, and direct-frequency-entry/MEM-record/CW pass-through); verified in host C, H8SX CPU sim, and dual-MCU RadioSim with real AN5 REM ADC ladder simulation (needs physical FH-2 bench verification).",
  },
  {
    id: "wspr-beacon",
    version: "0.1",
    status: "cpu",
    note: "Prototype verified in host C99 (plus WSJT-X wsprd WAV decode), isolated H8SX CPU sim, and dual-MCU RadioSim acceptance tests; physical dummy-load + SDR bench check pending.",
  },
];
// local-evidence:end

const TESTED = [...UPSTREAM_TESTED, ...LOCAL_TESTED, ...LOCAL_HISTORICAL];

const LABELS = {
  bench: "Radio tested",
  cpu: "Simulator tested",
  issue: "Known issue",
  untested: "Untested",
};

export const EVIDENCE_FAQ_HREF = "./faq.html#what-do-the-test-status-badges-mean";

export const EVIDENCE_DEFINITIONS = Object.freeze({
  bench: Object.freeze({
    status: "bench",
    label: LABELS.bench,
    summary: "Verified on a physical FT-891 for this minor version. Ready to flash.",
  }),
  cpu: Object.freeze({
    status: "cpu",
    label: LABELS.cpu,
    summary: "Verified in the dual-MCU firmware simulator, not yet re-checked on a physical FT-891 for this version. Can be flashed to your radio — back up FRAM first and test carefully.",
  }),
  untested: Object.freeze({
    status: "untested",
    label: LABELS.untested,
    summary: "Bundled, but not yet verified on a physical radio or in automated simulator tests for this version. Can be flashed, but treat as experimental.",
  }),
  issue: Object.freeze({
    status: "issue",
    label: LABELS.issue,
    summary: "A hardware or functional problem has been reported for this version. Read the attached warning before flashing.",
  }),
});

export function evidenceDefinition(status) {
  return EVIDENCE_DEFINITIONS[status] || EVIDENCE_DEFINITIONS.untested;
}

const MAJOR_MINOR_RE = /^(\d+\.\d+)(?:\.\d+)?$/;

export function majorMinor(version) {
  if (typeof version !== "string") return null;
  const m = MAJOR_MINOR_RE.exec(version.trim());
  return m ? m[1] : null;
}

export function patchEvidence(id, version) {
  const mm = majorMinor(version);
  if (!mm) {
    return { status: "untested", statusLabel: LABELS.untested };
  }
  const result = TESTED.find((entry) => entry.id === id && entry.version === mm);
  if (!result) {
    return { status: "untested", statusLabel: LABELS.untested };
  }
  const status = result.status;
  const evidence = { status, statusLabel: LABELS[status] || LABELS.untested };
  if (result.note) {
    if (status === "issue") evidence.hardwareWarning = result.note;
    else evidence.radioNote = result.note;
  }
  return evidence;
}

export const operatorEvidence = patchEvidence;
