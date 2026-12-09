# Changelog

## [Unreleased]

### Added

- Verify the rebuilt stock PANEL splash by running its C code from a privately encoded and decoded baseline update. The callsign beneath the logo is tested in a separate CPU fixture; no output pair is delivered.
- `mise install` now includes Ghidra and its C6000 extension on macOS and Linux. Run `mise run test-ghidra` to verify C674x floating-point emulation without radio firmware. [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1)
- Reproduce the voltmeter MAIN/PANEL update files with the 891flash mise toolchain and this checkout's C display renderer. Verify both the complete update files and the linked PANEL display code in simulation.
- Run the original CW width C reconstruction on an H8 simulator and compare its selector and request decision with stock MAIN.
- Identify the December 2022 factory update and look up the manual's numbered menus and front-panel function labels in stock MAIN.
- Cross-check CW filter widths between two stock lookups and inspect the selector with optional H8 disassembly.

[Unreleased]: https://github.com/rwjblue/ft-891-firmware-study/commits/main/
