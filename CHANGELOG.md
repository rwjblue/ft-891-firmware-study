# Changelog

Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog).

## 2026-12-14

### Changed

- New builds with F-Shift shortcuts use Key Bus 1.1.0. It supports MULTI turns on custom pages but adds no MODS page by itself. The radio test covered 1.0, not 1.1. Try 1.1 in the simulator first. [ft-891-patches#112](https://github.com/rwjblue/ft-891-patches/pull/112)

## 2026-12-13

### Added

- Open or share your Operator Manual from the Version Decoder. The online manual flags later changes. For the controls that shipped with your build, use OPERATOR_MANUAL.pdf in your Web Flasher ZIP.

### Changed

- Web Flasher now shows a checklist when you move from MAIN to PANEL and a final checklist before you disconnect.
- The Mods page now starts with Recommended unless you open a saved selection. Review the list before building: it includes mods that haven’t been verified on a radio.

## 2026-12-12

### Added

- Not sure which board to update? Match Menu 18-01, 18-02 and 18-03 to the board names and firmware files. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/hardware.md> [#230](https://github.com/rwjblue/ft-891-firmware-study/pull/230)
- Compare stock and modified controls in each mod’s Details view. Open your selection in the simulator or Web Flasher without choosing the mods again.
- Use Check PANEL map only to inspect the erase ranges without writing. A partial reply is reported separately and does not verify the firmware. [#245](https://github.com/rwjblue/ft-891-firmware-study/issues/245)
- Enter the Menu 18-01 code in the Version Decoder to see updates for your mods. Same-day changes appear separately because the code can’t tell which you have. Copy the address bar to share the result without your manifest. <https://ft891.n1rwj.com/decoder.html?code=0CC-000QW3> [#254](https://github.com/rwjblue/ft-891-firmware-study/issues/254)

### Changed

- Web Flasher shows write and readback progress separately. MAIN verification requires a matching checksum and full readback. The experimental PANEL check uses a checksum only. Check each board’s result before moving on. [#210](https://github.com/rwjblue/ft-891-firmware-study/issues/210) [#212](https://github.com/rwjblue/ft-891-firmware-study/issues/212) [#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215)
- Save the ZIP when you download it. Web Flasher no longer keeps a browser copy of generated ZIPs. Saved stock firmware and radio backups are unaffected. [#207](https://github.com/rwjblue/ft-891-firmware-study/issues/207)
- Web Flasher starts in Dry Run and returns to it if the initial connection fails before writing. After a MAIN dry run, follow the power-cycle prompt before writing. If a write may have started, stop and check recovery. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md> [#238](https://github.com/rwjblue/ft-891-firmware-study/issues/238) [#209](https://github.com/rwjblue/ft-891-firmware-study/issues/209) [#189](https://github.com/rwjblue/ft-891-firmware-study/issues/189) [#235](https://github.com/rwjblue/ft-891-firmware-study/pull/235)
- Web Flasher adds a build code and an experimental PANEL relay to modified MAIN images. The relay is simulator-tested only. Before resuming a paired update, compare both image hashes, not just the code. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay-build.md> [#240](https://github.com/rwjblue/ft-891-firmware-study/issues/240) [#244](https://github.com/rwjblue/ft-891-firmware-study/issues/244) [ft-891-patches#83](https://github.com/rwjblue/ft-891-patches/issues/83)
- Recommended now includes Programmable MULTI. Hold F and check the preview before turning MULTI: the shifted knob defaults to HF SSB power. Saved selections are unchanged. [#287](https://github.com/rwjblue/ft-891-firmware-study/issues/287)
- New builds offer Per-Band Filters in place of IF-SHIFT / WIDTH Preserve. Older links keep the original mod until you replace it. [#274](https://github.com/rwjblue/ft-891-firmware-study/issues/274)
- Use Connect & Verify in normal mode before backing up. For a write, Web Flasher lets you skip the CAT check once if you’re already in programming mode. You still need to confirm the erase. [#208](https://github.com/rwjblue/ft-891-firmware-study/issues/208) [#239](https://github.com/rwjblue/ft-891-firmware-study/issues/239) [#183](https://github.com/rwjblue/ft-891-firmware-study/issues/183)

### Fixed

- Web Flasher now waits for two matching reads before exporting a backup. If you cancel or a read fails, your earlier backups stay in history. [#184](https://github.com/rwjblue/ft-891-firmware-study/issues/184)
- With Band Up/Down 1.1, hold BAND to open MODE SELECT. Releasing BAND no longer steps up a band as it did in 1.0. [891flash#1](https://github.com/rwjblue/891flash/pull/1)
- Reloading MAIN and PANEL in Web Flasher no longer discards verified DSP firmware.
- Web Flasher no longer reuses an outdated mod catalog. If a patch hash still fails before writing, reload and prepare the same selection again. If it fails again, stop and report the error.

## 2026-12-11

### Added

- Web Flasher reads the installed board versions over CAT and shows which boards to update, including any that need to return to stock when you remove a mod. Follow the PGM switch and power instructions for each board. [#188](https://github.com/rwjblue/ft-891-firmware-study/issues/188)
- Prepare MAIN, PANEL and DSP firmware in Web Flasher without connecting a radio. Download the ZIP with the firmware, patches and manifest. Keep it private, especially if it includes a radio backup.
- Save both matching FRAM backups from your radio before flashing. Reinstalling stock firmware won’t restore settings, memories or calibration. Compare the backups offline with mise run study fram-verify. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/bench-playbook.md>
- Load the December 2022 Yaesu ZIP in the simulator and choose Compare vs. Stock. Guided demos 7–10 cover Profiles, FC-50 WAIT, Quick Tune and ATAS tuning without connecting a radio. <https://ft891.n1rwj.com/simulator.html>

### Fixed

- Older preset links keep their original selections. If a link names an unknown preset or mod, select the mods manually.
- If an erase or write may have started, Web Flasher keeps the warning across reloads. Leave power and USB connected and check the recovery guide before doing anything else. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md>
- Web Flasher now blocks conflicting or misidentified custom patches and flags mods tested only in the simulator. Review the selection before preparing firmware.
- To use WAIT Defer with an FC-50, select it separately. It’s no longer included in presets.
