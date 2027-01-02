# Changelog

Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog).

## 2027-01-01

### Added

- Distribution 29 updates bundled mods from ft-891-patches@d742627d and upgrades browser DSP patch application to `891flash-json-stack-v2` with audited `dat-l2` `trim_sections` support: enrolls optional Spectral DNR / NR2 (`spectral-dnr` `0.1.0`, bit 49, strictly `DSP 02-05` / `CS4270` only, out of Recommended) providing clean-room Ephraim-Malah MMSE-LSA + Gerkmann-Hendriks MMSE-SPP noise reduction in USB/LSB with a live Menu `19-16 DNR TYPE` (`EX1916`) `SPECTRAL`/`YAESU` A/B toggle and 6,144 B boot-time FFT twiddle reconstruction so all five DSP mods stack under the 128 KiB NOR ceiling (simulator tested only, physical radio bench check pending), and updates `s-meter-hold` to `1.1.1` renaming Menu `19-09` (`EX1909`) to `TX SMETER HOLD` to distinguish the TX reminder badge from stock RX Menu `02-05 PEAK HOLD`. [ft-891-patches#396](https://github.com/rwjblue/ft-891-patches/pull/396) [ft-891-patches#333](https://github.com/rwjblue/ft-891-patches/issues/333) [ft-891-patches#395](https://github.com/rwjblue/ft-891-patches/pull/395)

### Changed

- Shortcuts & Settings (Presets) and Web Flasher Quick Setup now separate plain-tap soft keys (Page 1 / Page 2 via F+CLAR) from Hold [F] Shift Favorites (F+A/B/C) with synchronized layer switcher pills, an amber Shift layer section, and per-slot radio gesture reminders. <https://ft891.n1rwj.com/presets.html> <https://ft891.n1rwj.com/flash.html>

### Fixed

- Web Flasher Step 4 Quick Setup and Shortcuts & Settings (Presets) now allow normal open-squelch HF receive (BUSY LED on) when reviewing or applying Menu settings over Enhanced USB CAT, give actionable instructions when TX Watch, transmit, or CAT Auto Information is active, and reassure operators that no settings were changed when a Step 4 Apply preflight check stops before writing. <https://ft891.n1rwj.com/flash.html> <https://ft891.n1rwj.com/presets.html> [#837](https://github.com/rwjblue/ft-891-firmware-study/pull/837)
- Distribution 28 updates bundled mods from ft-891-patches@18caa1ee: fixes AD9834 DDS2 FSK tone polarity in optional Standalone SOTAmāt FT8 Self-Spotter (`sotamat` `0.1.1`) and Standalone WSPR-2 Beacon & Band Hopper (`wspr-beacon` `0.1.1`) so FT8 (+6.25 Hz) and WSPR-2 (+1.4648 Hz) tones step upward in RF across the FT-891's high-side 1st TX mixer instead of transmitting inverted FSK, and saves/forces/restores RAM Menu `07-07` (`CW BFO`) to `USB` alongside `11-07` (`SSB BFO`) so the LCD consistently displays `CWU` (never `CWL`) during standalone carrier TX regardless of `07-07` setting; both mods remain optional under Customize (0 B DSP/PANEL flash) and simulator tested only pending dummy-load + SDR hardware verification. [ft-891-patches#394](https://github.com/rwjblue/ft-891-patches/pull/394) [ft-891-patches#393](https://github.com/rwjblue/ft-891-patches/issues/393) [ft-891-patches#392](https://github.com/rwjblue/ft-891-patches/issues/392)
- Distribution 30 updates bundled mods from ft-891-patches@cff7a303: updates optional Standalone SOTAmāt FT8 Self-Spotter (`sotamat` `0.1.3`) and Standalone WSPR-2 Beacon & Band Hopper (`wspr-beacon` `0.1.3`) with inverted `PH3`/`FSELECT` DDS2 ping-pong polarity and glitch-free base/`PH3` restore on exit, proper Clarifier (`RIT`/`XIT`/`TRX`) suppression and restore across both VFO-A and VFO-B without touching FC-50 tuner-in state, and verified attached/IN-circuit FC-50 detection (`16-15 = EXTERNAL`) before running `sotamat` FC-50 pre-spot tuning; both mods remain optional under Customize (0 B DSP/PANEL flash) and simulator tested only pending dummy-load + SDR hardware verification. [ft-891-patches#399](https://github.com/rwjblue/ft-891-patches/pull/399) [ft-891-patches#398](https://github.com/rwjblue/ft-891-patches/issues/398) [ft-891-patches#400](https://github.com/rwjblue/ft-891-patches/pull/400)

## 2026-12-31

### Changed

- Distribution 27 updates bundled mods from ft-891-patches@469183e3: enrolls two new optional MAIN-only RF-transmitting mods under Customize — Standalone WSPR-2 Beacon & Band Hopper (`wspr-beacon` 0.1.0, Menus 19-20..19-26, CAT BM/BMC/BMB/DT1) and Standalone SOTAmāt FT8 Self-Spotter (`sotamat` 0.1.0, Menus 19-27..19-30, CAT SF) — both 0 B DSP/PANEL flash and simulator tested only (dummy-load + SDR bench verification required before on-air use); updates Voice-Memory CQ Repeat to `1.5.0` adding press-and-hold repeat directly from Yaesu FH-2 remote keypad buttons `1`–`5` with cross-surface cancellation and stock FH-2 pass-through; and upgrades shared `key-bus` (`1.2.0`), `tx-bus` (`0.11.0`), and `display-bus` (`0.8.0`) buses alongside `menu-favorites` and `softkey-pages` MODS tool metadata. [ft-891-patches#371](https://github.com/rwjblue/ft-891-patches/pull/371) [ft-891-patches#386](https://github.com/rwjblue/ft-891-patches/pull/386) [ft-891-patches#390](https://github.com/rwjblue/ft-891-patches/pull/390)

## 2026-12-30

### Changed

- Distribution 24 updates bundled and upstream mods from ft-891-patches@5df0c719 and rwjblue/891flash@9498fd8: upgrades RX Audio Equalizer to 2.0 (16-band graphic + 3-band parametric RX EQ, FAST+V/M UI, 2x10 FRAM presets, ZE4/5/6 CAT; requires Band Up/Down 3.0 and swaps out Band Key Mode), upgrades Band Up/Down to 3.0 (silent-band rewrite) and Key-Hook Chain to 1.2 (relocated 3-slot head), raises Quick Tune (2.6.0 / TX Bus 0.9.0) Menu 19-12 AUTO ceiling to 30 s with new 25s/30s fixed options and transient stock Hi-SWR tolerance for external ATUs, and adds quiet-RX fast paths to smart-cw-bkin, softkey-pages, and swr-tone so idle-sleep enters CPU SLEEP cleanly on the full Recommended pack. [ft-891-patches#365](https://github.com/rwjblue/ft-891-patches/pull/365) [ft-891-patches#366](https://github.com/rwjblue/ft-891-patches/pull/366) [ft-891-patches#370](https://github.com/rwjblue/ft-891-patches/pull/370)
- Distribution 25 demotes Smart ATAS-120A Tuning (atas-tune 0.4.0) out of the default Recommended preset back to optional with a Known issue warning after K8MRD's 2026-12-30 physical ATAS-120A review (Dist 23 build 0B0GHAKHKE) showed early tuning aborts around 2.8–3.0:1 SWR on 20 m and 40 m and repeated 60 s ATAS recalibrations. Smart ATAS Tune remains selectable in Customize while reworked and awaiting physical hardware re-verification; CAT ATAS-120A Tune stays in Recommended. <https://www.youtube.com/watch?v=Ql-PccvRrgU>
- Distribution 26 updates bundled mods from ft-891-patches@5a5fd2b3: reworks optional Smart ATAS-120A Tuning to 0.5.0 (fixing 0.4.0's jitter false-reversal early aborts and forced 60 s recalibrations and reordering Menu 19-01 monotonically with automatic FRAM migration; remains optional and simulator tested pending physical 20 m / 40 m ATAS-120A bench re-verification), expands Voice-Memory CQ Repeat (1.4.0) Menu 19-18 VMR DELAY to 19 presets (adding 6s, 7s, and 9s) with a brief PB OFF top-right banner on PB-off refusal, pairs SWR Sweep (0.8.1 / swr-replay 0.5.0) plot markers with ▲LOW and inverted [▼CUR] readouts plus live header tuner status (ATAS, TNR OFF, TNR BYP/IN, TNR ?), preserves stock 1.0 s [F] Menu hold in Key Bus (1.1.2) when no [F]-Shift mod is installed, and adds quiet-RX main-loop fast paths to s-meter-hold, swr-hold, tx-bus, lifecycle-bus, and idle-sleep. [ft-891-patches#377](https://github.com/rwjblue/ft-891-patches/pull/377) [ft-891-patches#379](https://github.com/rwjblue/ft-891-patches/pull/379) [ft-891-patches#380](https://github.com/rwjblue/ft-891-patches/pull/380) [ft-891-patches#381](https://github.com/rwjblue/ft-891-patches/pull/381) [ft-891-patches#382](https://github.com/rwjblue/ft-891-patches/pull/382)
- Install & Backup Step 1 now surfaces Yaesu’s official FT-891 Files tab download link as a prominent callout and action button above the local firmware dropzone before stock files are loaded, then compacts to a quieter link bar once stock firmware is ready. <https://ft891.n1rwj.com/flash.html>

### Fixed

- Web Flasher now keeps verified board versions and board progress intact after pre-write serial open or sync failures (ending the DSP WRITE MODE CAT-verify retry loop), classifies zero-byte preflight errors on MAIN and DSP as safe no-write without arming a sticky uncertain-write lock, allows explicit manual Menu 18-02 <= V02-05 confirmation for radios already in DSP WRITE MODE while keeping detected V02-06+/V02-08 downgrades strictly hard-blocked, and clarifies DSP sync troubleshooting and recovery guidance. <https://ft891.n1rwj.com/flash.html> <https://ft891.n1rwj.com/recovery.html#do-not-downgrade-newer-factory-dsp-firmware> [#826](https://github.com/rwjblue/ft-891-firmware-study/issues/826) <https://www.youtube.com/watch?v=Ql-PccvRrgU>
- Web Flasher now preserves detected radio versions, downgrade blocks, and completed board progress across transient USB disconnects and same-bridge port re-selections between MAIN and PANEL (with an explicit 'Different radio / Reset session' button), adds a single pre-write close-and-retry on SerialPort.open() errors, and surfaces actionable macOS/Windows CP2105 port recovery guidance with a quick Re-select serial port action. <https://ft891.n1rwj.com/flash.html> [#819](https://github.com/rwjblue/ft-891-firmware-study/issues/819) <https://www.youtube.com/watch?v=Ql-PccvRrgU>
- Web Flasher now includes a dedicated, always-visible Step 4 (Verify & finish setup) section below Step 3 so clicking Verify & Setup in the top walkthrough rail always scrolls straight to the post-flash checklist and Enhanced USB CAT verification/Quick Setup controls — both before flashing, after reloading, and after all boards finish. Walkthrough rail numbers now align 1:1 with page section headings (1, 2, 3a/3b, 4). <https://ft891.n1rwj.com/flash.html> [#820](https://github.com/rwjblue/ft-891-firmware-study/issues/820) <https://www.youtube.com/watch?v=Ql-PccvRrgU>

## 2026-12-29

### Changed

- Updated the Web Flasher engine (`rwjblue/891flash@9498fd8`) so its V02-05 DSP downgrade guard recognizes and blocks both `ft891_eq` v1.0 and upcoming v2.0 DSP images on late-production radios with newer factory DSP (such as `V02-08`), even if `--image-version` is overridden. Published firmware packages remain on Distribution 23. <https://ft891.n1rwj.com/flash.html> [891flash#27](https://github.com/fventuri/891flash/pull/27)

### Fixed

- Install & Backup programming entry diagrams now match the radio's actual display and key holds: PANEL shows a blank unlit LCD with the orange TX/BUSY light, DSP shows centered DSP WRITE MODE without the 14.230.00 operating frequency, and both highlight PWR/LOCK as a hold alongside the modifier keys. <https://ft891.n1rwj.com/flash.html>

## 2026-12-27

### Added

- Presets, post-flash settings upgrades, and the browser simulator now support Menu Group 19 (MODS) items (19-01..19-96) and declarative Recommended settings profiles: Presets reads, diffs, validates, applies, and exports Group 19 values in portable v2 JSON (filtered to your connected radio's installed mods) with a Recommended Menu defaults template; post-flash upgrade checks respect Menu Bus 1.1.0+ EX1900 user-pinned vs. accept-defaults bits (falling back to pre-flash FRAM records and untouched defaults on older builds) and migrate bandupdown users to Menu 19-05 UP-DN; and the simulator's CAT Console includes an Apply Preset Defaults action. <https://ft891.n1rwj.com/presets.html> <https://ft891.n1rwj.com/flash.html> <https://ft891.n1rwj.com/simulator.html>
- The browser simulator now includes a live Preset Settings (19-xx) tab below the virtual faceplate: it renders active Menu Group 19 and preset settings controls for the loaded pack, sends real EX CAT commands directly to the Patched radio, automatically applies named preset recommended defaults (such as 14-01 QUICK DIAL AUTO and 11-07 SSB BFO AUTO) on fresh preset boot with a one-click Reset to firmware defaults button, and carries ?preset=<id> when jumping to the Web Flasher. <https://ft891.n1rwj.com/simulator.html> <https://ft891.n1rwj.com/flash.html>

### Changed

- Distribution 22 updates bundled mods from ft-891-patches@cd44d21f with field-verification promotions and UX improvements: promotes eco-dim (1.0.0, -90 mA measured), scope-auto-level (1.0.0), band-filters (1.1.0), data-wide-default (1.0.0), band-key (1.0.0), cw-decode (1.0.0), and shared buses (menu-bus, lifecycle-bus, swr-meter) to Radio tested; updates voice-memory-repeat (1.2.0) with standalone Menu 19-18 VMR DELAY and Menu 19-19 VMR REPEATS (INF default) plus live top-right PLAY banner countdown; moves band-badge (1.1.0) to a centered top-center toast on all RX band changes; updates badge-bus (1.1.0), swr-hold (1.1.0), and s-meter-hold (1.1.0) to prefer the right column with plain non-inverted text and a single-row S-meter readout; and fixes swr-sweep (0.8.0) + tx-bus (0.8.1) to plot 3.0–9.9:1 SWR points and display centered [BACK] fault notices. [ft-891-patches#350](https://github.com/rwjblue/ft-891-patches/pull/350) [ft-891-patches#351](https://github.com/rwjblue/ft-891-patches/pull/351) [ft-891-patches#352](https://github.com/rwjblue/ft-891-patches/pull/352) [ft-891-patches#353](https://github.com/rwjblue/ft-891-patches/pull/353) [ft-891-patches#354](https://github.com/rwjblue/ft-891-patches/pull/354) [ft-891-patches#356](https://github.com/rwjblue/ft-891-patches/pull/356)
- Distribution 23 updates bundled mods from ft-891-patches@0de87059 and expands the Recommended pack with 11 everyday mods (Eco Backlight Dimming, True IPO, SWR Hold, S-Meter Hold, Scope Band Switch Fix, CTCSS/DCS LPF Sync Fix, CAT RX Queue Sync Fix, FC-50 WAIT Defer, Smart ATAS-120A Tuning, CAT ATAS Tune, and Smart CW Break-In Delay; keeping SWR Sweep in Recommended and keeping CW Send Decoder, Rolling Average Meter, VFO Dial Acceleration, CPU Idle Sleep, US 60 m VFO, and all DSP mods opt-in): renames cw-hang to smart-cw-bkin (0.2.0) unified directly into stock Menu 07-09 CW BK-IN DELAY with six AUTO dit presets (4d–21d, default 8d) and drops Menu 19-16; updates menu-bus (1.1.0) with a 12-byte FRAM accept-defaults bitmap and live CAT EX1900 / EX1900R<NN>; changes voice-memory-repeat (1.3.0) Menu 19-18 VMR DELAY default from 10s to 5s; and adds automatic Page-4 horizontal split coexistence during CW TX between cw-decode (1.1.0) and dual-tx-meter (1.2.0). [ft-891-patches#358](https://github.com/rwjblue/ft-891-patches/pull/358) [ft-891-patches#359](https://github.com/rwjblue/ft-891-patches/pull/359) [ft-891-patches#360](https://github.com/rwjblue/ft-891-patches/pull/360) [ft-891-patches#361](https://github.com/rwjblue/ft-891-patches/pull/361) [ft-891-patches#363](https://github.com/rwjblue/ft-891-patches/pull/363)
- Install & Backup and Shortcuts & Settings (Presets) now share a unified post-flash Quick Setup flow: Install surfaces a pre-flash preset pill bar and read-only settings preview, promotes Step 4 (Verify & Setup) above completion downloads with Fresh Install vs. Upgrade messaging and Kept as-is protection via EX1900 (plus inline FK01 button bundle apply over the same open CAT session), and Presets adds ?preset= Quick Setup, All / 19-xx MODS / Included only filter chips, and Following default / Customized on radio pills with [CLAR] reset tips. <https://ft891.n1rwj.com/flash.html> <https://ft891.n1rwj.com/presets.html>

## 2026-12-26

### Added

- Distribution 21 enrolls four new optional simulator-tested mods from ft-891-patches@ee132517: CAT RX Queue Sync (cat-queue-sync 0.1.0, MAIN 01-10 CAT interrupt-race fix), CW Auto Hang Delay (cw-hang 0.1.0, Menu 19-16 CW HANG), Rolling Average Meter / Ghost Meter (meter-avg 0.1.0, MAIN + PANEL, Menu 19-17 METER AVG on Display Bus 0.4.0 slot 4), and Progressive Main VFO Dial Acceleration (vfo-accel 0.1.0, Menu 19-15 VFO ACCEL). Recommended remains unchanged (MAIN + PANEL only, zero DSP). [ft-891-patches#340](https://github.com/rwjblue/ft-891-patches/pull/340) [ft-891-patches#341](https://github.com/rwjblue/ft-891-patches/pull/341) [ft-891-patches#342](https://github.com/rwjblue/ft-891-patches/pull/342) [ft-891-patches#344](https://github.com/rwjblue/ft-891-patches/pull/344)

## 2026-12-25

### Added

- My Firmware and Changelog now highlight critical firmware fixes with a top-of-page upgrade advisory banner on affected builds and Critical fix badges across the timeline and Atom feeds. [#789](https://github.com/rwjblue/ft-891-firmware-study/issues/789)

### Changed

- Distribution 18 enrolls upstream 16-Band RX Audio Equalizer (eq 1.0, optional, DSP 02-05 only; conflicts with Panadapter), upgrades Band Up/Down to 2.0 on shared Key-Hook Chain 1.1 (auto-included, relocated clear of modekeys 1.1 while ft-891-patches tools remain on Key Bus), relocates CESSB 0.2.2, DSP Idle Sleep 0.2.2, and DVS over USB CAT 0.1.2 clear of eq in DSP L2 RAM, raises the Flash DSP .dat budget to 192 KiB (3 NOR sectors), and updates the WebSerial flasher engine to rwjblue/891flash@46e21b6. Recommended leaves DSP untouched. [ft-891-patches#325](https://github.com/rwjblue/ft-891-patches/pull/325) [ft-891-patches#326](https://github.com/rwjblue/ft-891-patches/pull/326) [891flash#26](https://github.com/fventuri/891flash/pull/26) [891flash#27](https://github.com/fventuri/891flash/pull/27)
- Distribution 20 promotes SWR Sweep (swr-sweep 0.7.0, MAIN + PANEL only) into both Recommended and Recommended (Per-Mode Soft Keys) presets so operators get the MODS -> SWEEP antenna SWR graphing tool by default without hunting under Customize. SWR Sweep remains an experimental, simulator-tested bench tool that transmits automatically across 41 frequencies per pass (use a rated shielded dummy load, never on air). [#791](https://github.com/rwjblue/ft-891-firmware-study/issues/791) [ft-891-patches#327](https://github.com/rwjblue/ft-891-patches/issues/327)

### Fixed

- **Critical fix:** Distribution 19 ships a critical DSP 02-05 hotfix for Controlled-Envelope SSB (cessb 0.2.3) fixing the Distribution 17/18 TX audio dropout and transmit freeze when PROC and Menu 19-13 are enabled on physical radios, plus the matching DSP pipeline fix for DVS over USB CAT (cat-dvs-upload 0.1.3). Both mods are optional (DSP 02-05 / CS4270 only, simulator tested; hardware re-verification pending) and Recommended remains unchanged. [ft-891-patches#328](https://github.com/rwjblue/ft-891-patches/issues/328) [ft-891-patches#329](https://github.com/rwjblue/ft-891-patches/pull/329)
- Replaced the cryptic Web Flasher v2 build-code overflow error with plain guidance clarifying that the radio is not out of flash or RAM memory, naming the closest preset and difference count against the 10-character Menu 18-01 build-code limit, and showing how many mods to adjust to fit. [#765](https://github.com/rwjblue/ft-891-firmware-study/issues/765) <https://ft891.n1rwj.com/flash.html>

## 2026-12-24

### Changed

- Distribution 17 adds Menu 19-14 secondary TX meter selection, per-profile display dimmers, universal hotkey binding across MODS/F-LIST/Menu 19-xx (including MODS -> MODE), Voltmeter DVS overlay hiding, and Radio-tested 1.0.0 badges for True IPO, S-Meter Hold, and Voice CQ Repeat. Customize adds optional Scope Band Switch and CTCSS/DCS LPF Sync fixes, enables 4-way DSP 02-05 stacking under 128 KiB, and upgrades SWR Sweep to relay-held RF-gate-blanked stepping. Recommended leaves DSP untouched. [ft-891-patches#285](https://github.com/rwjblue/ft-891-patches/pull/285) [ft-891-patches#286](https://github.com/rwjblue/ft-891-patches/pull/286) [ft-891-patches#288](https://github.com/rwjblue/ft-891-patches/pull/288) [ft-891-patches#289](https://github.com/rwjblue/ft-891-patches/pull/289) [ft-891-patches#297](https://github.com/rwjblue/ft-891-patches/pull/297) [ft-891-patches#301](https://github.com/rwjblue/ft-891-patches/pull/301) [ft-891-patches#302](https://github.com/rwjblue/ft-891-patches/pull/302) [ft-891-patches#304](https://github.com/rwjblue/ft-891-patches/pull/304) [ft-891-patches#305](https://github.com/rwjblue/ft-891-patches/pull/305) [ft-891-patches#306](https://github.com/rwjblue/ft-891-patches/pull/306) [ft-891-patches#307](https://github.com/rwjblue/ft-891-patches/pull/307) [ft-891-patches#308](https://github.com/rwjblue/ft-891-patches/pull/308)

## 2026-12-23

### Added

- Web Flasher now computes the composed DSP 02-05 `.dat` flash size budget live across catalog and custom `.patch.json` DSP mods, shows a calm byte readout when DSP mods are selected, and proactively blocks flashing and downloads with per-mod byte contributors if a combination would exceed the 131,072 B (128 KiB, 2-sector NOR) ceiling.

### Changed

- Distribution 16 adds Menu 19-xx MODS shortcut support across Recommended Menu Favorites, Hybrid Soft Keys, and Shift MULTI, and adds three optional simulator-tested mods under Customize: CW Send Decoder (Menu 19-10), Controlled-Envelope SSB (CESSB, Menu 19-13, strictly DSP 02-05 / CS4270 only), and True IPO (2-byte RFAMP1 bypass). Recommended still leaves DSP untouched. [ft-891-patches#266](https://github.com/rwjblue/ft-891-patches/pull/266) [ft-891-patches#268](https://github.com/rwjblue/ft-891-patches/pull/268) [ft-891-patches#270](https://github.com/rwjblue/ft-891-patches/pull/270) [ft-891-patches#273](https://github.com/rwjblue/ft-891-patches/pull/273) [ft-891-patches#278](https://github.com/rwjblue/ft-891-patches/pull/278) [ft-891-patches#279](https://github.com/rwjblue/ft-891-patches/pull/279) [ft-891-patches#280](https://github.com/rwjblue/ft-891-patches/pull/280)
- Expanded the web Operating Manual's Operating Profiles (`PROFL`) chapter with a version-aware breakdown of profile-local settings versus protected station-global settings (`05-17` oscillator calibration, `05-06`–`05-08` CAT port, `02-01` LCD contrast, and `02-02`–`02-04` dimmers on shipped `0.3.3` until `1.1.0` publishes). [ft-891-patches#294](https://github.com/rwjblue/ft-891-patches/issues/294)

## 2026-12-22

### Changed

- Added one-click removal of incompatible DSP mods right in Step 2 (Connect & Verify) and Step 3 on Install when a radio reports newer factory DSP firmware (such as V02-06 or V02-08) while DSP 02-05 mods are selected, keeping compatible MAIN and PANEL mods ready to flash (or switching directly to Recommended when only DSP mods were selected), blocked single-board downloads on selection-blocked companion boards, and forwarded the detected board version into the 891flash writer’s downgrade check. <https://ft891.n1rwj.com/flash.html>

## 2026-12-21

### Added

- Updated bundled web patches to Distribution 13, introducing native Menu Group 19 (MODS, 19-01–19-09 and CAT EX1901–EX1909) across nine mods, enrolling Band Key Mode (band-key 0.2.0, Menu 19-05 UP-DN / PICKER, superseding upstream bandupdown in Recommended) and optional DSP Idle Sleep & DNR/DNF Gating (dsp-idle 0.2.0, strictly DSP 02-05 / CS4270 only, kept outside Recommended), upgrading Runtime CPU Idle Sleep to 0.2.0 (22.12 MHz SCKCR clock reduction and unused MAIN timer/SCI6 stops), aligning Smart Quick Dial 0.2.0 on AUTO default, dropping redundant legacy chords ([F]+[V/M], [F]+[A→M], [F]+[FAST], and MODS → ECO) now covered by Group 19, and overhauling all mod guides, Operating Manual, Cheat Sheet, PDF, and Simulator controls for Menu Group 19. [ft-891-patches#234](https://github.com/rwjblue/ft-891-patches/pull/234) [ft-891-patches#235](https://github.com/rwjblue/ft-891-patches/pull/235) [ft-891-patches#240](https://github.com/rwjblue/ft-891-patches/pull/240) [ft-891-patches#244](https://github.com/rwjblue/ft-891-patches/pull/244) [ft-891-patches#247](https://github.com/rwjblue/ft-891-patches/pull/247) [ft-891-patches#249](https://github.com/rwjblue/ft-891-patches/pull/249) [ft-891-patches#250](https://github.com/rwjblue/ft-891-patches/pull/250) [ft-891-patches#251](https://github.com/rwjblue/ft-891-patches/pull/251) [ft-891-patches#253](https://github.com/rwjblue/ft-891-patches/pull/253)
- Run the real FT-891 TMS320C6746 DSP firmware automatically alongside MAIN and PANEL in a dedicated Web Worker in the live browser simulator whenever the Yaesu ZIP or a standalone DSP .dat is loaded, with double-buffered WebAssembly JIT hot-swapping, dirty-checked LCD rendering, live DSP engine/sleep/load telemetry, and automatic C99 or mock fallback. <https://ft891.n1rwj.com/simulator.html>

### Changed

- Distribution 14 ships Band Key Mode 0.3.0 in Recommended. Tapping [BAND] opens Band Select by default. Prefer one-press stepping? Switch Menu 19-05 BAND KEY from PICKER to UP-DN without reflashing. Upgrading keeps your saved choice. [ft-891-patches#256](https://github.com/rwjblue/ft-891-patches/pull/256)
- Distribution 15 adds Quick Tune settings (19-11 and 19-12) to Recommended. Customize also offers band-aware SWR Sweep for a shielded bench and USB CAT voice memory transfer for confirmed DSP 02-05 radios only. Recommended still leaves DSP untouched. See the build-specific manual for controls and limits. [ft-891-patches#262](https://github.com/rwjblue/ft-891-patches/pull/262) [ft-891-patches#265](https://github.com/rwjblue/ft-891-patches/pull/265) [ft-891-patches#263](https://github.com/rwjblue/ft-891-patches/pull/263) [ft-891-patches#261](https://github.com/rwjblue/ft-891-patches/pull/261)

## 2026-12-20

### Added

- Updated bundled web patches to Distribution 10: added Recommended Momentary Band Badge (band-badge 0.1.0, briefly showing the active meter band 160/80M–10M/6M/MW/GEN in a free side badge for ~2 seconds after changing bands on RX) with Badge Bus 0.2.0 (8 client slots); aligned fresh-boot button defaults in Hybrid Soft Keys 2.2.0, Menu Favorites 1.12.0, and the Presets page’s Recommended Open Firmware defaults template to the curated 19-slot layout (SSB WDH/SFT/DNF, CW SPD/ZIN/APF, DATA ATT/MTR/SFT, FM RPT/T/D/TNE, Page 2 SPL/SCP/MODS, Hold F DNR/IPO/WDH, F + turn MULTI PWR) while preserving existing saved layouts on upgrade. [ft-891-patches#219](https://github.com/rwjblue/ft-891-patches/pull/219) [ft-891-patches#221](https://github.com/rwjblue/ft-891-patches/pull/221)
- Updated bundled web patches to Distribution 12 and added a new Power & Battery section on the Mods page: enrolled optional, simulator-tested Runtime CPU Idle Sleep (idle-sleep 0.1.0, MAIN + PANEL, mixed-flash safe) and Eco Backlight Dimming (eco-dim 0.1.0, MAIN + PANEL, two-stage inactivity auto-dim and true 0% PWM off via F → MODS → ECO and [F]+[FAST] / assignable TOOL:ECO in Hybrid Soft Keys 2.2.0, defaulting OFF), plus upstream radio_mode_flags RX guard hardening. Both power mods remain opt-in outside Recommended pending hardware bench verification. [ft-891-patches#223](https://github.com/rwjblue/ft-891-patches/issues/223) [ft-891-patches#225](https://github.com/rwjblue/ft-891-patches/issues/225) [ft-891-patches#226](https://github.com/rwjblue/ft-891-patches/issues/226) [ft-891-patches#231](https://github.com/rwjblue/ft-891-patches/pull/231) [ft-891-patches#232](https://github.com/rwjblue/ft-891-patches/pull/232) [ft-891-patches#233](https://github.com/rwjblue/ft-891-patches/pull/233)
- Added a holistic, build-aware FT-891 Operating Manual at /manual.html defaulting to Recommended firmware (with Stock V01-10 and Menu 18-01 code switching, interactive front-panel tour, unified 16-control reference, Chapters 3–8 operating workflows including dedicated POTA Activator playbooks for CW/SSB/Digital, searchable 159-menu and 43-function appendices, preset-aware My Cockpit personalization and 1-page printable Go-Bag Cockpit Card, diff highlight toggle, and book print-to-PDF layout) while keeping the per-mod Field Cheat Sheet PDF intact.
- Added a post-flash Verify & Upgrade Settings step on /flash.html (with recipe-tailored guidance) and layered upgrade handoffs on /presets.html: reads installed VS; build codes over Enhanced USB CAT, supports mod-extended Menu 14-01 (Smart Quick Dial AUTO), 14-02/14-03/14-05 (VFO Dial Steps), and 02-02..02-04 (Eco Backlight Dimming) values in portable v2 presets and /manual.html My Cockpit (while still failing closed against stock radios over CAT), offers one-click verified EX updates (such as 14-01 → AUTO and 11-07 → AUTO), and preserves existing per-mode soft keys, Page 2, Hold [F] Favorites, and Shift MULTI while inviting legacy global Page 1 / Page 2 upgraders to preview per-mode Page 1 layouts in Presets. [#702](https://github.com/rwjblue/ft-891-firmware-study/issues/702)
- Added a public Changelog page (/changelog.html) with filterable firmware distribution milestones, site/manual/simulator updates, clickable mod links, safety badges, copyable release anchors, and Atom feeds (/changelog.xml and /firmware.xml), linked from Guides, the footer, My Firmware, Overview, Install, and the live update banner. <https://ft891.n1rwj.com/changelog.html> <https://ft891.n1rwj.com/changelog.xml> <https://ft891.n1rwj.com/firmware.xml>

### Fixed

- Updated bundled web patches to Distribution 11: fixed RX mode guards in Mode & Sideband Select 0.3.1, Momentary Band Badge 0.1.1, Menu Favorites 1.12.1, Operating Profiles 0.3.3, Dynamic TX Power 0.2.2, and SWR Audio Tone 0.1.1 so editing any numbered Menu setting never disables BAND SELECT, MODE SELECT, Band Badge, live RX Menu overlays, Profiles, Dynamic TX Power, or SWR Audio Tone until power cycle. [ft-891-patches#229](https://github.com/rwjblue/ft-891-patches/issues/229) [ft-891-patches#230](https://github.com/rwjblue/ft-891-patches/pull/230)

## 2026-12-19

### Added

- Updated bundled web patches to Distribution 9: added Recommended Band Scope Auto Level (scope-auto-level 0.1.0, adding inverted AUT automatic noise-floor scaling as a 4th [C] softkey mode on the LCD band scope) and SWR Audio Tone (swr-tone 0.1.0, opt-in falling-pitch local audio cue toggled with [F]+[A→M] on RX for Quick Tune and SWR Sweep, default OFF; dummy-load RF isolation check required before on-air use); updated Mode & Sideband Select to 0.3.0 so BAND, MODE, and SSB SIDEBAND lists stay open until MULTI or BAND with 4× faster VFO dial stepping; updated Display Bus to 0.3.0 and preserved callee-saved ER4–ER6 registers in TX Bus 0.4.3 and SWR Sweep 0.4.3; and aligned upstream 891flash patch pins with rwjblue/891flash@186b0311. [ft-891-patches#205](https://github.com/rwjblue/ft-891-patches/pull/205) [ft-891-patches#210](https://github.com/rwjblue/ft-891-patches/pull/210) [ft-891-patches#212](https://github.com/rwjblue/ft-891-patches/pull/212) [ft-891-patches#213](https://github.com/rwjblue/ft-891-patches/pull/213) [ft-891-patches#214](https://github.com/rwjblue/ft-891-patches/pull/214) [ft-891-patches#216](https://github.com/rwjblue/ft-891-patches/pull/216)

### Changed

- Improved My Firmware What’s New changelog for v2 build codes: per-mod patch notes now carry their first firmware distribution automatically, installed mod updates show exact version diffs, internal shared-bus bumps collapse under Shared framework updates instead of merging unrelated mod headings, new mods show summaries and Recommended badges, and up-to-date v2 builds show the up-to-date card.
- Retired IF-SHIFT / WIDTH Preserve from new builds, active presets, and simulator selections. Existing installations need no action, and My Firmware still decodes old build codes and manifests. Select Per-Band Filter & DSP Memory explicitly if you want per-band and per-VFO filter and DSP memory. [#588](https://github.com/rwjblue/ft-891-firmware-study/issues/588)
- Hardened downgrade protection across the site: Web Flasher now requires a live CAT version check before any DSP write outside Lab Mode (?lab=1), requires explicit Menu 18-01/18-03 confirmation before uninspected MAIN or PANEL writes, omits unneeded and downgrade-blocked boards from offline ZIP downloads, shows a calm reassuring notice on My Firmware, Button Presets, and Web Flasher when newer factory DSP firmware (such as V02-08) is left untouched by MAIN + PANEL builds, and escalates to a red downgrade block only when a selection targets a newer board. [#675](https://github.com/rwjblue/ft-891-firmware-study/issues/675)

## 2026-12-18

### Added

- Updated bundled web patches to Distribution 4: added optional CAT ATAS-120A tune (cat-atas-tune 0.1.0, allowing Hamlib and flrig Tune buttons via stock FT-891 CAT AC when Menu 16-15 = ATAS) and shipped the idle-ATAS busy-mask fix across Menu Favorites 1.9.1, TX Bus 0.4.1, SWR Hold 0.1.1, and SWR Sweep 0.4.1. [ft-891-patches#174](https://github.com/rwjblue/ft-891-patches/pull/174) [ft-891-patches#176](https://github.com/rwjblue/ft-891-patches/pull/176)
- Updated bundled web patches to Distribution 6: added Recommended Dynamic TX Power (dynamic-power 0.1.0, MODS -> PWR / TOOL:PWR resolving active TX band and mode 16-01..16-06) and optional SSB Voice-Memory CQ Repeat (voice-memory-repeat 0.1.0); fixed recalled adjustable F-LIST favorites (CW speed, width, NB, monitor, etc.) dropping MULTI focus after the first click in Menu Favorites 1.10.0; defaulted Shift MULTI 0.5.0 to Dynamic TX Power with Soft-key Pages 2.1.0 and Preset Editor TOOL:PWR support; and updated community modekeys to 1.1 and scope to 1.2. [#658](https://github.com/rwjblue/ft-891-firmware-study/issues/658) [ft-891-patches#185](https://github.com/rwjblue/ft-891-patches/pull/185) [ft-891-patches#184](https://github.com/rwjblue/ft-891-patches/pull/184) [ft-891-patches#177](https://github.com/rwjblue/ft-891-patches/pull/177) [ft-891-patches#180](https://github.com/rwjblue/ft-891-patches/pull/180) [ft-891-patches#181](https://github.com/rwjblue/ft-891-patches/pull/181)
- Updated bundled web patches to Distribution 7: added Recommended Smart Quick Dial (smart-quick-dial 0.1.0, superseding quickdial_fine with mode-aware AUTO and sticky Quick Dial), VFO Dial Steps (vfo-dial-steps 0.1.0, adding 50 Hz / 100 Hz / 10Hz/1kHz options in Menu 14-02/14-03/14-05), and Clarifier Long-Press XIT Toggle (clar-xit 0.1.0); promoted SSB Voice-Memory CQ Repeat (voice-memory-repeat 0.1.1) to Recommended; marked Per-Mode Soft Keys (modekeys) superseded by Hybrid Soft Keys (softkey-pages); added optional US 60 m VFO Operation (us-60m-vfo 0.1.0); updated Dynamic TX Power toasts with AUTO labels and consistent W suffix (dynamic-power 0.2.1, menu-favorites 1.11.1, shift-multi 0.6.2); fixed Shift MULTI DSP-bar/AGC handback and instant [F]-release dismissal; and folded cross-patch guard and save-order fixes. [ft-891-patches#191](https://github.com/rwjblue/ft-891-patches/pull/191) [ft-891-patches#192](https://github.com/rwjblue/ft-891-patches/pull/192) [ft-891-patches#193](https://github.com/rwjblue/ft-891-patches/pull/193) [ft-891-patches#194](https://github.com/rwjblue/ft-891-patches/pull/194) [ft-891-patches#196](https://github.com/rwjblue/ft-891-patches/pull/196) [ft-891-patches#198](https://github.com/rwjblue/ft-891-patches/pull/198) [ft-891-patches#199](https://github.com/rwjblue/ft-891-patches/pull/199) [ft-891-patches#200](https://github.com/rwjblue/ft-891-patches/pull/200)
- Added keyboard CW paddles ([ / ] and opt-in Vail/VBand Left/Right Ctrl mode) plus opt-in Web MIDI support for HaliKey MIDI, HaliKey Pro, Vail Adapter, and custom MIDI note mappings in the browser simulator's Bench & Developer Tools. <https://ft891.n1rwj.com/simulator.html>
- Show a sticky top-of-page update banner when a newer rollout of ft891.n1rwj.com deploys while a tab is open, with a one-click reload action that waits for active radio USB operations to finish. <https://ft891.n1rwj.com/flash.html>

### Changed

- Web Flasher now auto-resolves pinned internal shared providers required by uploaded custom .patch.json files without requiring unrelated catalog mods. Custom uploads still cannot impersonate providers or pull in unselected catalog mods. [#648](https://github.com/rwjblue/ft-891-firmware-study/issues/648)

### Fixed

- Web Flasher now reads board versions during Step 2 Connect & Verify, disables flashing for any CPU (MAIN, PANEL, or DSP) that has no mod, update, or revert to apply, hard-blocks detected firmware downgrades (such as factory DSP V02-06+ like V02-08 vs. bundled V02-05), explains why normal-mode CAT verification is recommended before skipping it, and requires explicit Menu 18-02 confirmation before any uninspected DSP write. [#675](https://github.com/rwjblue/ft-891-firmware-study/issues/675)

## 2026-12-17

### Added

- Added an FAQ guide covering saved menu settings, memory channels, MARS-modded radios, plain-English internal settings memory (FRAM) explanations, read-only backups vs. restore, and returning to stock; surfaced a collapsible pre-flash summary on Install; and tightened top-level navigation to Features, Install, Tools (My Firmware, Presets), Guides (FAQ, Recovery, How the radio works, How we studied it), and Live Simulator. <https://ft891.n1rwj.com/faq.html>

### Changed

- Improved Presets usability for FT-891 owners: search now accepts unpadded menu numbers (such as 05-6 or 16-1), Yaesu panel terms (pc keying, cat tot, ft8), and ranks TX power, mic gain, and SSB BFO cleanly; the Hybrid front-panel preview shows the active mode bank and F + turn MULTI binding; connected MODS discovery has a dedicated button and search hints; FRAM backup imports group shortcuts by owner with one-click Select all / Clear group controls; and Presets now includes Recommended defaults, Copy JSON, an Included only Menu filter, clearer USB/Auto Information guidance, and cross-links from Overview, Install, My Firmware, and the Simulator. <https://ft891.n1rwj.com/presets.html>

## 2026-12-16

### Added

- My Firmware can now read v2 build codes and show the original recipe from its published firmware distribution. Older v2 distributions can be viewed but not transferred automatically. Existing v1 codes still work, and Web Flasher still writes v1.
- Edit A/B/C and F + turn MULTI shortcuts. Press CLAR on the illustrated panel to switch pages. The display highlights the page you’re editing. Hover over the panel or grid to highlight the matching control. Search by menu number, abbreviation or meaning. Build presets offline or connect over USB with stock or modified firmware. Search Menu settings and choose which desired values to include in a portable v2 preset. With that preset open, connect over USB to review the radio’s stored values and confirm just the Menu changes you want. The editor reads back each change and leaves button assignments in v2 files alone. A read never selects or fills a setting. Reading and changing live shortcuts still requires a compatible modified build. Export either format as JSON with the date and preset name in the filename. Review just the changes before writing. Unrecognized shortcuts are locked. Choose shortcuts from a private 32 KiB FRAM backup, keeping in mind that saved assignments can lag panel edits. <https://ft891.n1rwj.com/presets.html>
- Enter a build code in the Version Decoder to see which mods the recipe adds or omits compared with today’s Recommended. The comparison excludes custom patches and internal dependencies. <https://ft891.n1rwj.com/decoder.html>
- Check distribution.revision in a downloaded patched firmware manifest to identify the published catalog used for your build. The build date and the code shown on the radio are unchanged.
- Choose SWR Hold or S-Meter Hold under Display & Metering, or install both. Each works with the stock PANEL. Neither is in Recommended. The simulator supplies a virtual detector calibration for SWR Hold. [ft-891-patches#149](https://github.com/rwjblue/ft-891-patches/pull/149) [ft-891-patches#150](https://github.com/rwjblue/ft-891-patches/pull/150)

### Changed

- New Web Flasher builds use a ten-character v2 code that identifies the published firmware distribution and selected mods. The same selection gets the same code on different days; the actual build date remains in the manifest and CAT VS reply. Older v1 codes still decode, and existing installations do not need to be updated just for the new code.
- Button Presets now defaults to the Hybrid Soft Keys 2.0 layout (per-mode Page 1 + universal Page 2), allows Menu items on all 12 per-mode slots, and imports Hybrid 2.0 records from private 32 KiB FRAM backups. Updated bundled web patches to Distribution 3 with Hybrid Soft Keys 2.0, Shift MULTI 0.4 (replacing Idle MULTI), Mode & Sideband Select 0.2, Menu Favorites 1.9, and Function Pages 0.6. <https://ft891.n1rwj.com/presets.html> [ft-891-patches#163](https://github.com/rwjblue/ft-891-patches/pull/163) [ft-891-patches#164](https://github.com/rwjblue/ft-891-patches/pull/164) [ft-891-patches#166](https://github.com/rwjblue/ft-891-patches/pull/166)
- Try Menu Favorites 1.7 in the simulator’s CAT console. Follow FK01C,00; through END to check which keys and dials your selection offers. The button guide shows how to assign MODS without starting a tool. Older codes still select the same mods, not the same files. Compare versions and patch hashes in your saved manifest. <https://ft891.n1rwj.com/simulator.html?mods=key-bus,menu-favorites> [ft-891-patches#152](https://github.com/rwjblue/ft-891-patches/pull/152) [ft-891-patches#160](https://github.com/rwjblue/ft-891-patches/pull/160)

### Fixed

- Web Flasher now shows the verified FT-891 and CAT rate instead of offering Connect & Verify again. Change Port checks the new port automatically. Cancelling keeps the previous verification. [#595](https://github.com/rwjblue/ft-891-firmware-study/pull/595)
- If the current build code can’t represent a selected feature, Web Flasher tells you which feature to turn off before preparing firmware. Custom patch files stay visible and removable, even when there’s a selection error. A code with unknown mods no longer offers a recipe for just the recognized mods.
- Share only the mods you choose. Key Bus is included automatically while at least one selected mod needs it. Older links that list a required Key Bus still work. Invalid links no longer open Stock, Recommended, or a partial selection; historical build codes still report their original mods even if they can’t be rebuilt.

## 2026-12-15

### Added

- Both Recommended builds now include Mode & Sideband Select. Search for USB/LSB on Features or open the operator’s manual and cheat sheet for the BAND → SSB steps. Existing build codes keep their original selection. [ft-891-patches#142](https://github.com/rwjblue/ft-891-patches/pull/142)

### Changed

- The firmware builder and simulator include Display Bus automatically with Menu Favorites or Quick Tune. It needs no separate selection and adds no build-code bit. [ft-891-patches#138](https://github.com/rwjblue/ft-891-patches/pull/138) [ft-891-patches#139](https://github.com/rwjblue/ft-891-patches/pull/139)
- Manual SWR Plot was briefly available and is now retired from new builds. My Firmware still recognizes old build codes. [#533](https://github.com/rwjblue/ft-891-firmware-study/pull/533)
- Unified the site, simulator and installer around one canonical Recommended firmware (including Operating Profiles and 5 W Quick Tune, with ATAS-120A tuning optional). Added searchable, task-based feature discovery with shareable links, a First 5 Minutes guide in the Operator’s Manual, and simplified customization.
- The browser simulator front panel now matches the physical FT-891 layout: top-edge keys centered over the display with PWR/LOCK above MAIN DIAL, AF/SQL and MULTI on the left, the TX/BUSY LED, display, and F/A/B/C/CLAR keys in the center, and the larger dimpled MAIN DIAL on the right. Compare vs. Stock shows both complete faceplates synced together (operating either radio drives both), non-panel helpers (Hold [F], Hold [FAST], Menu, Mode, and PTT TX) sit in a separate Simulator & Mic bar below, and the landing/onboarding walkthrough video has been re-recorded to match.
- SWR Sweep stays optional in Customize, Simulator and Install. The guide now covers starting after tuning either simplex VFO, including CW. Hold MULTI and release to repeat until stopped instead of stopping after three passes. Each pass transmits automatically on 41 frequencies. Simulator tested only, not for on-air or unattended use. [ft-891-patches#136](https://github.com/rwjblue/ft-891-patches/pull/136) [ft-891-patches#137](https://github.com/rwjblue/ft-891-patches/pull/137) [ft-891-patches#140](https://github.com/rwjblue/ft-891-patches/pull/140)
- Refined Overview visuals, consolidated Features into balanced groups with an Optional & Coming Soon filter, added sticky Install walkthrough steps, live flash ETA, Screen Wake Lock, an active-flash leave guard, completion chime, Complete Archive ZIP with logs and diagnostics, pre-populated build report emails, and automatic My Firmware lookup with an up-to-date status card.

### Fixed

- Aligned the simulator’s clickable LCD soft-key overlays and physical [F]/[A]/[B]/[C]/[CLAR] buttons directly with the FT-891’s 160×48 LCD soft-key boxes so clicking either the on-screen labels or the buttons below activates the matching key.

## 2026-12-14

### Added

- Find feedback, mod suggestions and the optional support link together under How can I help?
- The walkthrough on Overview and in the simulator now opens with SWR Sweep. Find the controls on Mods. Operating Profiles now opens from MODS → PROFL instead of F + QMB.

### Changed

- New builds with F-Shift shortcuts use Key Bus 1.1.0. It supports MULTI turns on custom pages but adds no MODS page by itself. The radio test covered 1.0, not 1.1. Try 1.1 in the simulator first. [ft-891-patches#112](https://github.com/rwjblue/ft-891-patches/pull/112)
- Profiles and Quick Tune now share MODS with SWR Sweep. Tap F to MODS, turn MULTI to choose, then press. PROFL opens the four slots. QTUNE starts a carrier immediately without confirmation. The simulator, manual and cheat sheet show the new controls. These versions are simulator tested, not radio tested. [ft-891-patches#118](https://github.com/rwjblue/ft-891-patches/pull/118) [ft-891-patches#120](https://github.com/rwjblue/ft-891-patches/pull/120)
- Web Flasher now keeps an open MAIN dry-run session so you can uncheck Dry Run and flash directly without power-cycling, and limits Dry Run to MAIN only. [#209](https://github.com/rwjblue/ft-891-firmware-study/issues/209) <https://github.com/rwjblue/891flash/commit/b5eda5fdc936c93536bcb19adc9f81133ad2a7c2>

## 2026-12-13

### Added

- Open or share your Operator Manual from the Version Decoder. The online manual flags later changes. For the controls that shipped with your build, use OPERATOR_MANUAL.pdf in your Web Flasher ZIP.

### Changed

- Follow the Web Flasher step bar from board selection through the MAIN-to-PANEL handoff. Check the completion list before disconnecting.
- The Mods page now starts with Recommended unless you open a saved selection. Review the list before building: it includes mods that haven’t been verified on a radio.
- Check the version next to each test badge. Radio evidence follows the major and minor version, not every future release. Quick Tune 1.0.0 replaced the earlier simulator-only warning after a wattmeter check. <https://github.com/rwjblue/ft-891-patches/blob/main/docs/bench-2026-12-13.md>

## 2026-12-12

### Added

- Not sure which board to update? Match Menu 18-01, 18-02 and 18-03 to the board names and firmware files. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/hardware.md> [#230](https://github.com/rwjblue/ft-891-firmware-study/pull/230)
- Follow a CW width change from the controls to the DSP in the radio and study guides, then try the receive-only test. <https://ft891.n1rwj.com/how-the-radio-works.html>
- Use the simulator to try KEYER TYPE, global SSB BFO and power favorites with MULTI. The cheat sheet identifies which power setting you are editing. [ft-891-patches#96](https://github.com/rwjblue/ft-891-patches/pull/96) [ft-891-patches#93](https://github.com/rwjblue/ft-891-patches/pull/93)
- On the Mods page, compare stock and modified controls, share an individual mod or build a custom set from Recommended. Open the same selection in the simulator or Web Flasher. [#248](https://github.com/rwjblue/ft-891-firmware-study/issues/248)
- Use Check PANEL map only to inspect the erase ranges without writing. A partial reply is reported separately and does not verify the firmware. [#245](https://github.com/rwjblue/ft-891-firmware-study/issues/245)
- Check the rear connectors, PGM positions and board-specific power sequence before a dry run. Web Flasher links directly to the recovery guide and distinguishes private backups from firmware downloads. [#188](https://github.com/rwjblue/ft-891-firmware-study/issues/188) <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md>
- Enter the Menu 18-01 code in the Version Decoder to see updates for your mods. Same-day changes appear separately because the code can’t tell which you have. Copy the address bar to share the result without your manifest. <https://ft891.n1rwj.com/decoder.html?code=0CC-000QW3> [#254](https://github.com/rwjblue/ft-891-firmware-study/issues/254)
- Choose System, Light or Dark in the header. The site remembers your choice without changing the simulator LCD. [#255](https://github.com/rwjblue/ft-891-firmware-study/issues/255)
- Signal labels and sliders now fit on phones. The site credits the authors in the navigation and footer. Before the standalone decoder, Web Flasher combined flashing and backup in one tab.

### Changed

- Web Flasher shows write and readback progress separately. MAIN verification requires a matching checksum and full readback. The experimental PANEL check uses a checksum only. Check each board’s result before moving on. [#210](https://github.com/rwjblue/ft-891-firmware-study/issues/210) [#212](https://github.com/rwjblue/ft-891-firmware-study/issues/212) [#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215)
- Save the ZIP when you download it. Web Flasher no longer keeps a browser copy of generated ZIPs. Saved stock firmware and radio backups are unaffected. [#207](https://github.com/rwjblue/ft-891-firmware-study/issues/207)
- Web Flasher starts in Dry Run and returns to it if the initial connection fails before writing. After a MAIN dry run, follow the power-cycle prompt before writing. If a write may have started, stop and check recovery. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md> [#238](https://github.com/rwjblue/ft-891-firmware-study/issues/238) [#209](https://github.com/rwjblue/ft-891-firmware-study/issues/209) [#189](https://github.com/rwjblue/ft-891-firmware-study/issues/189) [#235](https://github.com/rwjblue/ft-891-firmware-study/pull/235)
- Check the exact files behind the badges. The first MAIN trial only partially checked Shift, favorites, soft keys and filters. MULTI was inconclusive and BAND stepped on release. A paired build report is not proof for every patch version. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/bench-2026-12-12.md>
- Web Flasher adds a build code and an experimental PANEL relay to modified MAIN images. The relay is simulator-tested only. Before resuming a paired update, compare both image hashes, not just the code. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay-build.md> [#240](https://github.com/rwjblue/ft-891-firmware-study/issues/240) [#244](https://github.com/rwjblue/ft-891-firmware-study/issues/244) [ft-891-patches#83](https://github.com/rwjblue/ft-891-patches/issues/83)
- Web Flasher repeated the simulator-only warning at download for Quick Tune before 1.0.0. Those builds lacked a peak power measurement.
- Recommended now includes Programmable MULTI. Assign CW speed or another setting to either dial on receive. Hold F to check the preview: the shifted knob defaults to HF SSB power. Saved selections are unchanged. [#287](https://github.com/rwjblue/ft-891-firmware-study/issues/287)
- New builds offer Per-Band Filters in place of IF-SHIFT / WIDTH Preserve. Older links keep the original mod until you replace it. [#274](https://github.com/rwjblue/ft-891-firmware-study/issues/274)
- Use Connect & Verify in normal mode before backing up. For a write, Web Flasher lets you skip the CAT check once if you’re already in programming mode. You still need to confirm the erase. [#208](https://github.com/rwjblue/ft-891-firmware-study/issues/208) [#239](https://github.com/rwjblue/ft-891-firmware-study/issues/239) [#183](https://github.com/rwjblue/ft-891-firmware-study/issues/183)

### Fixed

- Web Flasher now waits for two matching reads before exporting a backup. If you cancel or a read fails, your earlier backups stay in history. [#184](https://github.com/rwjblue/ft-891-firmware-study/issues/184)
- With Band Up/Down 1.1, hold BAND to open MODE SELECT. Release no longer steps up a band as in 1.0. A radio trial confirmed the menu opened but did not identify the file, so the individually tested preset still excludes it. [891flash#1](https://github.com/rwjblue/891flash/pull/1)
- Reloading MAIN and PANEL in Web Flasher no longer discards verified DSP firmware.
- Web Flasher no longer reuses an outdated mod catalog. If a patch hash still fails before writing, reload and prepare the same selection again. If it fails again, stop and report the error.

## 2026-12-11

### Added

- Follow the staged bench playbook from a stock baseline through rollback and evidence checks. Keep receive tests, load tests and antenna trials separate. [#102](https://github.com/rwjblue/ft-891-firmware-study/issues/102) <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/bench-playbook.md>
- Web Flasher reads the installed board versions over CAT and shows which boards to update, including any that need to return to stock when you remove a mod. Follow the PGM switch and power instructions for each board. [#188](https://github.com/rwjblue/ft-891-firmware-study/issues/188)
- Prepare MAIN, PANEL and DSP firmware in Web Flasher without connecting a radio. Download the ZIP with the firmware, patches and manifest. Keep it private, especially if it includes a radio backup.
- Save both matching FRAM backups from your radio before flashing. The browser checks cached backups before reuse. Reinstalling stock firmware won’t restore settings, memories or calibration. Compare the backups offline with mise run study fram-verify. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/bench-playbook.md>
- The first Web Flasher grouped mods by category and separated backup, selection, downloads and writing. The original workbench also included the build code decoder.
- Keep a local copy of stock firmware in this browser to avoid selecting the ZIP every time you open the simulator.
- Load the December 2022 Yaesu ZIP and choose Compare vs. Stock. Try Profiles in demo 7, the virtual FC-50 with WAIT Defer in 8, Quick Tune in 9 or ATAS tuning in 10. These are simulator exercises, not radio tests. <https://ft891.n1rwj.com/simulator.html>
- Explore the front panel in the simulator, look up controls in the inspector and try guided missions. The walkthrough at 0.65× speed makes dial and LCD changes easier to follow on small screens. [#120](https://github.com/rwjblue/ft-891-firmware-study/pull/120) [#86](https://github.com/rwjblue/ft-891-firmware-study/pull/86)

### Fixed

- Older preset links keep their original selections. If a link names an unknown preset or mod, select the mods manually.
- If an erase or write may have started, Web Flasher keeps the warning across reloads. Leave power and USB connected and check the recovery guide before doing anything else. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md>
- Web Flasher now rejects out-of-flash S-records and conflicting or misidentified custom patches and flags mods tested only in the simulator. Review the selection before preparing firmware. [#103](https://github.com/rwjblue/ft-891-firmware-study/issues/103)
- To use WAIT Defer with an FC-50, select it separately. It’s no longer included in presets.
