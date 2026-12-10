# Changelog

## [Unreleased]

### Added

- Add `tools/ghidra/C674xFlow.java` (wired into `ExportDecomp.java` for both `ghidra-project` and `decomp-export`, with `SyntheticC674xFlow` coverage in `mise run test-ghidra`) to recover C674x `B IRP`/`B NRP` interrupt returns, saved-`B3` and `A3`-link prolog-helper returns, single-target constant register trampolines, orphaned functions detached by register branches (including `dsp_main` at `0x11815000`), and provably constant `AMR = 0` / `B14` near-data pointer (`0x11835d28`) references.
- Map DSP `02-05` TMS320C6745/C6747 peripheral MMRs, core runtime/ABI spine (all 5/5 high-fan-in routines), all 5 active ISRs (`INT4`–`INT8`), MAIN ↔ DSP UART0 protocol and 128-entry opcode register bank (`0x1183200c`), RX IF filter bank (`CW → SSB → CW` mode-change cache invalidation at `0x11802f04`), and opcode-anchored DSP subsystem entry points in `docs/dsp.md` and `data/map/DSP-02-05/{registers,runtime,uart-link,filters,vectors}.tsv`.
- Add offline TI C674x boot-table parsing and L2 RAM decoding for DSP `02-05` (`ft891study/dsp_image.py`, `mise run study dsp`), record DSP's decoded 256 KiB L2 RAM fingerprint in `data/stock-2022-12.toml`, add `data/ghidra/DSP-02-05.toml`, `tools/ghidra/SetupC674x.java` (priming C64x+ compact fetch-packet context via `C6000PacketContext.prime` and auto-seeding loaded ISTP vectors even under `--no-map`), and initial `data/map/DSP-02-05.tsv` + `data/map/DSP-02-05/{boot,vectors}.tsv` (35 rows covering 8 boot-table sections, 5 unloaded L2 gaps, all 16 ISTP slots, 5 ISRs, and entry point `0x11816f00`), generalize `firmware_map.py`, `decompexport.py`, and `ExportDecomp.java` for 32-bit addresses, non-zero `image_base`, and writable L2 BSS `ram` symbols inside `free` spans, and add `SyntheticC674xDecomp.java` to `mise run test-ghidra`. [#34](https://github.com/rwjblue/ft-891-firmware-study/issues/34)
- Map MAIN 01-10's TX/RX sequencer (`tx_rx_sequencer_task`), FM CTCSS/DCS codec (`vector_tgi4a`), Port A PLL/dual-AD9834 DDS/RF bus (`rf_bus_write_16`, completing 47/47 high-fan-in functions), AF/RF/squelch hardware control, ATAS-120A task #10 (`atas_tuner_task`), SCI6 FC-50 tuner framing, and 191-bin spectrum scope sweep in `docs/main-rf-tx.md`, adding 98 functions and 32 RAM symbols across `tx-rx.tsv`, `rf-synth.tsv`, `tuner.tsv`, and `scope.tsv`. [#32](https://github.com/rwjblue/ft-891-firmware-study/issues/32)
- Catalog all 54 MAIN → DSP opcodes (50 three-byte commands + 4 one-byte polls across all 60 `dsp_queue_push` sites), trace MAIN's `CW → SSB → CW` vs. band-recall mode-switch path, and document the CW keyer, break-in, and sidetone subsystem in `docs/main-dsp-protocol.md`, adding 71 functions and 28 RAM symbols across `dsp-opcodes.tsv`, `filters.tsv`, and `cw-keyer.tsv`. [#30](https://github.com/rwjblue/ft-891-firmware-study/issues/30)
- Document MAIN 01-10's 90-byte VFO working-buffer layout (including all six 10-byte per-mode filter blocks), band-stack/memory/QMB/HOME flows, 8-state scan machine, and 32 KiB SPI FRAM address catalog in `docs/main-vfo-memory.md`, adding 70 functions and 35 RAM symbols across `vfo.tsv`, `memory.tsv`, `scan.tsv`, and `storage.tsv`. [#28](https://github.com/rwjblue/ft-891-firmware-study/issues/28)
- Document MAIN 01-10's 159-item numbered menu dispatchers, 6-phase front-panel key/encoder/44-function action engine, and RX/TX/VDD meter sampling pipeline in `docs/main-controls.md`, and name 53 functions and 32 RAM symbols across `menus.tsv`, `controls.tsv`, and `meters.tsv`. [#26](https://github.com/rwjblue/ft-891-firmware-study/issues/26)
- Document MAIN 01-10's boot sequence, 16-task main loop, interrupts, VFO working-buffer model, SCI5 PANEL link, SCI2 DSP command queue, and SPI FRAM storage in `docs/main-architecture.md`, and name 98 core functions, 2 tables, and 72 RAM entries across `runtime.tsv`, `utils.tsv`, `panel-link.tsv`, `dsp-link.tsv`, and `storage.tsv`. [#23](https://github.com/rwjblue/ft-891-firmware-study/issues/23)
- Add `mise run study cat` to validate and list stock MAIN 01-10's 121 CAT commands and handler addresses, document all commands and manual divergences in `docs/cat.md`, and name CAT tables, handlers, helpers, and radio state RAM in `data/map/MAIN-01-10/cat.tsv`. [#17](https://github.com/rwjblue/ft-891-firmware-study/issues/17)
- Add offline decompilation progress tracking (`mise run study progress`), aggregate milestone snapshots in `data/progress/`, and a living progress/confidence dashboard (`docs/status.md`) across MAIN, PANEL and DSP.
- Document PANEL 01-01 end to end (`docs/panel.md`) and name its startup, scheduler, input, serial-link, display, and shared RAM entries in topic tables under `data/map/PANEL-01-01/`. [#16](https://github.com/rwjblue/ft-891-firmware-study/issues/16)
- Split new firmware map entries into topic tables, and name the documented H8SX/1653 I/O registers and stock vector targets for MAIN and PANEL. [#19](https://github.com/rwjblue/ft-891-firmware-study/pull/19)
- Add navigation indexes (`noreturn.tsv`, `undefined.tsv`, `calls.tsv`, `data-refs.tsv`, `strings.tsv`, `priority.tsv`), used-flash byte accounting, resolved-reference shares, warning counts by kind, and leading map-note comments to the private Ghidra decompilation export. [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Recover the handlers of MAIN and PANEL inline jump tables during private Ghidra export. Keep the table bytes as data and follow verified handler targets instead of falling through the table.
- Export MAIN and PANEL decompilation to a private directory with one C file per function, a function index and a receipt that pins the study commit.
- Build 891flash MAIN and PANEL patches from TOML specs. Check placements, hooks and literal edits; decoded stock inputs are optional and any output containing stock bytes stays outside Git/jj.
- Build and verify two private PANEL 01-01 display updates: the stock splash and `N1RWJ` beneath the unchanged logo. The offline test executes both finished files; `panel-splash --out` saves the pair and its receipt together, never a partial update.
- `mise install` now includes Ghidra and its C6000 extension on macOS and Linux. Run `mise run test-ghidra` to verify C674x floating-point emulation without radio firmware. [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1)
- Decompile MAIN and PANEL with the pinned Ghidra H8SX extension. Use `mise run ghidra-project` to import a verified decoded image into a private project. [#4](https://github.com/rwjblue/ft-891-firmware-study/issues/4)
- Reproduce the voltmeter MAIN/PANEL update files with the 891flash mise toolchain and this checkout's C display renderer. Verify both the complete update files and the linked PANEL display code in simulation.
- Run the original CW width C reconstruction on an H8 simulator and compare its selector and request decision with stock MAIN.
- Identify the December 2022 factory update and look up the manual's numbered menus and front-panel function labels in stock MAIN.
- Cross-check CW filter widths between two stock lookups and inspect the selector with optional H8 disassembly.
- Browse the checked-in MAIN and PANEL address maps and summarize flash coverage by board with `mise run study map`. [#9](https://github.com/rwjblue/ft-891-firmware-study/pull/9)

### Changed

- Reorganize `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, and `docs/` around reader personas, with dedicated architecture, Ghidra/decomp, H8 toolchain, patch-spec, and `docs/studies/` pages.
- Apply the checked-in firmware map, typed H8SX I/O registers, inline jump-table recovery, and non-returning allowlist by default in `mise run ghidra-project` (pass `--no-map` for a bare project).

### Fixed

- Restrict non-returning functions in `ghidra-project` and `decomp-export` to addresses configured in the board's Ghidra settings, preventing Ghidra's non-returning discovery from truncating callers after calls to returning routines. [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Unrelated commits no longer block private PANEL splash verification. The history audit now checks only changes to fingerprinted splash inputs. [#7](https://github.com/rwjblue/ft-891-firmware-study/pull/7)

[Unreleased]: https://github.com/rwjblue/ft-891-firmware-study/commits/main/
