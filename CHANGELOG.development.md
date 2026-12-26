# Development changelog

Generated from [dated notes](changelog/). [How to contribute](CONTRIBUTING.md#changelog).

## 2026-12-25

### Added

- Cache post-boot simulator board snapshots (`F891SNAP`, gzipped with 4-entry LRU eviction) in browser-local IndexedDB so repeat boots of the same firmware + mod stack restore in sub-second time and immediately warm and attach the C6746 WebAssembly JIT, with Shift+click on Start/Restart to force a full cold boot from reset and automatic cleanup on Forget.
- Add browser radio-state snapshot export/import (`.f891snap`), live KiwiSDR WebSocket `mod=iq` streaming with automatic VFO tracking (`site/web/kiwisdr_client.js`), and opt-in Dual-DSP Compare mode running Stock (`slot 0`) in a second independent Web Worker with its own `TMS320C6746` DSP + WASM JIT and live Stock/Patched audio A/B switching.

### Changed

- Extend `tools/check-dsp-routines.ts` to verify all 28 remaining live DSP 02-05 `.cinit` filter and biquad coefficient tables (APF tables 0..5, RX IF prototypes/AM/FM/post biquads, AF chain, FM demod, scope, and DNR biquads) in `ft891-sim`, promoting all 28 rows in `data/map/DSP-02-05/ram-cinit.tsv` to `cpu` evidence (`675 -> 703`, completing 100% `cpu` coverage of all live DSP symbols). <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/status.md>
- Extend `tools/check-dsp-routines.ts` to verify all remaining DSP 02-05 near-data runtime state (TX baseband, RX AGC, RX IF mode latch, IF manual notch Q parameters) and all 16 entries of `dsp_dnr_alpha_table`, promoting all 15 remaining `ram-bss.tsv` rows (100% `cpu`) and `dsp_dnr_alpha_table` to `cpu` evidence (`659 -> 675`). <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/status.md>

## 2026-12-24

### Added

- Model SPRUFE8B §4.2.14 4-phase MPYDP operand reads in `sim/core/c674x.c` (fixing stale-low-word corruption on 3-cycle `INTDP` -> `MPYDP` schedules) and verify DSP 02-05 `c6xabi_divd`, `c6xabi_math_log_d` (`exp(x)`), `c6xabi_log10_d` (`10^x`), and `c6xabi_log10f` in `tools/check-dsp-routines.ts`, bringing DSP 02-05 mapped code `cpu` evidence to 277/277 (100.0%). <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/status.md>
- Add the freestanding C99 C674x isolated-routine runner (`sim/tools/c674x_call.c`) and TypeScript stock verifier (`tools/check-dsp-routines.ts`), and verify DSP 02-05 `dsp_auto_init` (all 152 `.cinit` records / 12,266 B plus sentinel and empty-table returns) and `dsp_exit` (both `.cinit` defaults and seeded lock/dtors/cleanup/unlock call order into `c6xabi_abort` -> `c6xabi_halt`), raising DSP 02-05 mapped code `cpu` evidence from 271/277 to 273/277. [#755](https://github.com/rwjblue/ft-891-firmware-study/pull/755)
- Bump `data/ft891-sim.toml` to `rwjblue/ft891-sim` (`590293b04839`) for the unified 80m–6m HF band and built-in LCD Band Scope (`MAIN AN3`), stereo SDR I/Q complex upconverter + 64-bin FFT scope, and native `ft891-rig` station bridge CLI; add native stereo SDR I/Q `.wav` playback (4–192 kHz, RIFF `auxi` and filename center-frequency detection, live center-kHz and Swap I/Q controls) and live `rxIfRms`-driven S-meter sync to the browser simulator. [ft891-sim#17](https://github.com/rwjblue/ft891-sim/pull/17) [ft891-sim#18](https://github.com/rwjblue/ft891-sim/pull/18) [ft891-sim#19](https://github.com/rwjblue/ft891-sim/pull/19)
- Stream live 48 kHz WebAudio from the browser Tri-MCU TMS320C6746 DSP simulator (`ft891sim.wasm`) via an inline `AudioWorkletNode`, adding selectable virtual 24 kHz 3rd-IF HF band scenes (20m/40m CW + SSB + QRM, CW Pileup Lab, Two-Tone Bench), broadband QRN impulse testing for NB, live Mic -> McASP0 TX slot1 capture, local WAV/audio clip injection for RX/TX testing, and coherent TX IF monitor demodulation with live PAPR readout. [ft891-sim#15](https://github.com/rwjblue/ft891-sim/pull/15)

### Changed

- Extend `tools/check-dsp-routines.ts` to verify DSP 02-05 C6x ABI RTS tables (`c6xabi_pow10f_poly_coeffs`, `c6xabi_expf_poly_coeffs`, `c6xabi_log_d_poly_num`, `c6xabi_log_d_poly_den`, `c6xabi_atexit_head`, `c6xabi_rts_const_3438`), `dsp_dnr_scratch_buf`, and UART register/consumer links (`dsp_reg_tx_rx_state`, `dsp_reg_agc_delay`, `dsp_reg_tx_tone`), and promote 20 verified DSP UART, buffer, and RTS table entries in `data/map/DSP-02-05/` to `cpu` evidence. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/status.md>
- Complete the migration from the frozen in-tree C99 FT-891 simulator (`sim/core/`, `sim/c674x_run.c`, `sim/tools/`, `sim/wasm/wasm_*.c`) to the standalone pure-Rust `rwjblue/ft891-sim` workspace (pinned in `data/ft891-sim.toml` with Cranelift native C674x JIT), port the six stock-verification probes in `sim/tests/` to standalone Rust against `ft891-sim-core`, and remove the retired C99 simulator sources and `zig` tool pin. <https://github.com/rwjblue/ft891-sim> <https://github.com/rwjblue/ft-891-firmware-study/blob/main/sim/README.md>
- Remove the superseded Stage 1 Ghidra/Java DSP system emulator (`tests/ghidra/C674xSysEmu.java`), the `--backend ghidra` path in `tools/check_dsp_sys_emu.py`, and its headless selftest in `mise/tasks/test-ghidra`, keeping DSP system simulation strictly on the freestanding MIT C99 C674x core while preserving Ghidra for decompilation exports and packet-probe checks. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/sim/README.md>
- Retire the remaining Python modules (`ft891study/`, `sim/tui/ft891_tui.py`, `tools/check_dsp_sys_emu.py`, `tests/test_*.py`), `ruff.toml`, and `python`/`ruff` tool pins from `mise.toml` and GitHub Actions; bump `data/ft891-sim.toml` to `f9c32f888e23` and replace `mise run sim-tui` with `tools/sim-tui.ts` launching Rust `ft891-tui`. [ft891-sim#20](https://github.com/rwjblue/ft891-sim/pull/20) [ft-891-patches#324](https://github.com/rwjblue/ft-891-patches/pull/324) [#779](https://github.com/rwjblue/ft-891-firmware-study/pull/779)
- Further optimize the browser C674x WASM JIT (`site/web/c674x_wasm_jit.js`): hoist `FADCR`/`FMCR` `INEX` checks out of register-cached scalar `SPLOOP` inner loops, add a `1x` phased remainder/final-iteration tail inside unrolled (`unroll > 1`) scalar `SPLOOP`s, inline non-side-effecting slow writeback slots (`FADCR`/`FAUCR`/`FMCR`/`ILC`/`RILC`/`SSR`/`PIPE_ILC`/`PIPE_RILC` + GPRs) in `FN.commit_wb` (eliminating ~96% of `rt_commit_wb_slow` calls), and lift `SPINT`, `.D` scaled address arithmetic (`ADDAH`/`SUBAH`/`ADDAW`/`SUBAW`/`ADDAD`), `OR.S` immediate, and `MVD` (eliminating ~62% of `rt_exec_cold32` calls).

### Fixed

- Speed up Tri-MCU browser simulator boot and DSP execution ~5.8x (stock 6.2 s boot ~60 s -> ~10.5 s) by fixing `FN.commit_wb` in `site/web/c674x_wasm_jit.js` to check per-slot `has_slow` instead of `wb_slow_mask` (eliminating a 28M/s dual-side `FADCR`/`FMCR` `INEX` ping-pong storm), lifting compact/32-bit `LDNDW`/`STNDW`, adding native `f32` fast-path and unrolled `ii <= 4` scalar `SPLOOP` compilation, and bumping `data/ft891-sim.toml` to `b546b90cbfb4` (96-entry `wasm-slim` `SPLOOP` cache, compact fast-op pre-decoding, and `SPLOOP` AOT dispatch fixes). <https://github.com/rwjblue/ft891-sim>
- Speed up the browser virtual FT-891 simulator (`ft891sim.wasm`) by bumping `data/ft891-sim.toml` to `be9818405eb5` (H8SX fast-slice bus, C674x interpreter hot-loop inlining, and C99 `Board::reset`/snapshot/FRAM parity fixes) and fix the `O.STOP_BP` offset typo in `site/web/c674x_wasm_jit.js` so pure self-loop skips fire reliably in the browser DSP JIT. <https://github.com/rwjblue/ft891-sim>

## 2026-12-23

### Added

- Verify the first redirect from the prepared DSP 02-05 boot-table entry in the cpkt.10 model, stopping before either successor executes.
- Add and manual-verify all 81 MAIN 01-10 hardware-output entries under data/hardware/ (MCU Q1022 GPIO pins, Q1082 BU2152FS 24-bit RF shift register, and Q1022/Q1109/Q1076 DAC channels) against EH065H90D and Renesas REJ09B0413-0200, confirm Q1021 CD4052BPW RTS/DTR wiring, Q1041 MB85RS256APNF-G-JNERE1 FRAM, PI6 UPDATE to Q6007 ball A2, and 2017 Q6003 PZ28F064M29EWBA NOR flash, fix map misnomers at 0x02adc0 and 0x003e62, document verified stock hardware-control quirks in docs/main-rf-tx.md, and add named ATT/IPO semantics to sim/tests/mode_gpio.c. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/main-rf-tx.md#main-01-10-hardware-output-inventory-and-verified-stock-quirks> [#737](https://github.com/rwjblue/ft-891-firmware-study/issues/737) [#742](https://github.com/rwjblue/ft-891-firmware-study/issues/742)

### Fixed

- Corrected the DSP 02-05 map and documentation to describe two double-precision helpers as likely natural and base-10 exponentials, not logarithms, based on static analysis.
- Clarify the static DSP 02-05 exit defaults, distinguishing skipped cleanup calls and the terminal software loop from observed execution.

## 2026-12-22

### Added

- Document the CPU-verified stock MAIN 01-10 rf_frontend_gpio_update (0x0280dc) ATT/IPO Port D (PD6/PD7) truth table, missing (0,0) state, and PM2 blanking-pulse behavior in docs/main-rf-tx.md with paired RadioSim verification in sim/tests/verify_mode_selection.py. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/main-rf-tx.md#att-and-ipo-selection-on-port-d> [#737](https://github.com/rwjblue/ft-891-firmware-study/issues/737)

### Fixed

- Run stock DSP probes from a private, read-only snapshot of the verified image and discard the Ghidra Program without saving it.

## 2026-12-21

### Added

- Model EMIFA CS2 JEDEC CFI NOR sector erase and write-buffer programming with 2.5 MiB DVS backing when allow_dvs_flash is enabled, keeping SBL flash (< 0x60180000) hard-fault guarded.
- Added a dedicated DSP (TMS320C6746) recovery and risk matrix to docs/recovery.md covering MAIN's 0x0204ea SCI4 (8N2) to SCI2 (8N1) update bridge, PI6/DRST reset and 0x55 SCI error halts, the immutable mask-ROM vs. mutable external NOR SBL gap (0x60000000), the 6-mode DSP failure and recovery matrix, and mandatory safe DSP patching guardrails. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/recovery.md>
- Document the 115,200 8N2 MAIN SCI5 <-> PANEL SCI4 wire protocol (framing, boot handshake, key/encoder inputs, and all 11 screen/status commands), add /sdk.html showcasing the clean-room ft891-rs Rust workspace, and extract shared site/web/tokens.css design tokens. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/main-panel-protocol.md> <https://ft891.n1rwj.com/sdk.html> <https://github.com/rwjblue/ft891-rs>
- Add declarative Menu Bus (Group 19 MODS / CAT EX19XX) projection (tools/menu-bus-items.ts -> data/configuration/menu-bus-items.json -> site/web/menu_bus_data.js) covering 19-01..19-09 from ft-891-patches@aa7976b4 and wire build-filtered Group 19 rendering into the Operating Manual, search index, CAT extensions table, Web/text Cheat Sheet, and Operator Manual PDF (auto-activating once menu-bus ships in GRID_PROVIDERS). [#714](https://github.com/rwjblue/ft-891-firmware-study/issues/714) [ft-891-patches#242](https://github.com/rwjblue/ft-891-patches/issues/242)
- Added C674x DSP WAV-in/WAV-out audio harness (--wav-in, --wav-out, --wav-bits 16|24, --wav-out-stereo), timed UART0 DSP command injection (--cmd <ms>:<hex>), built-in 368.64 MHz C6746 CPU-budget profiler (per-INT5 vs. 122,880-cycle budget, per-4 ms AF-frame vs. 1,474,560-cycle budget, GP1[0..1] hardware load-pin duty cycles, and --fail-on-overrun), and fail-loudly DVS NOR flash safety guards across interpreter and AOT (EMIFA NOR writes, DVS writer entrypoints 0x1180ac34/0x1180ab28/0x1180aa78, and unexpected dsp_dvs_state 0x11833300..0x11833327 writes, with --allow-dvs-flash opt-out) plus offline C and Python unit tests. [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)
- Added always-on Tri-MCU RadioSim (MAIN + PANEL + real TMS320C6746 DSP whenever DSP firmware is loaded via --dsp / ft891_board_load_dsp_{bin,dat}), wiring MAIN SCI2 <-> DSP UART0, PI7 DRST reset, GP1[12] TX/RX, GP0[9] RX unmute/CW key, SPI1 S-meter, exact 368.64 MHz drift-free DSP clock synchronization, automatic Tier 3 native AOT (with --no-aot opt-out, AOT preservation across CPU reset, and 10-cycle DP writeback folding fix), WAV I/O & assert_dsp_rt CLI/API/TUI support, slim __wasm__ DSP footprint (1.52 MiB ft891_dsp_board), -Wl,--export-table WASM JIT bridge (sim/wasm/wasm_dsp_jit_bridge.c), and clean-room browser C674x-to-WebAssembly bytecode JIT (site/web/c674x_wasm_jit.js) with WebAssembly.validate() tail-call feature probe and C99 interpreter fallback. [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)

### Changed

- Advance the WebSerial engine pin (data/891flash-web.toml, FLASH_891_ENGINE_REF, and PANEL_ENGINE_SHA256) to rwjblue/891flash@aaefc8e3671e so vendored patch.js and flash.js support dat-l2 multi-DSP patch stacking, legacy dat lifting, and hardened validateDSP() L2/size guards. [891flash#24](https://github.com/fventuri/891flash/pull/24)

## 2026-12-20

### Added

- Added Stage 1 continuous C674x DSP system emulator (tests/ghidra/C674xSysEmu.java) with cached SLEIGH execute-packet interpretation onto primitive registers and L2 RAM, E1-E10 writebacks, 5-slot branch delay queue, SPLOOP buffer, CSR.GIE/TSR.GIE mirroring, IDLE+PDCCMD sleep accounting and deadlock/privilege guards, C64x+ INTC dispatch with B IRP restore, McASP0+EDMA3 3 kHz ping-pong audio, dynamic SPI1/ADC101S021 timing, UART0 FIFOs, Timer64P2, GPIO TX/RX toggle, EMIFA CS2 SBL write-guard, --patch-json overlay support, offline synthetic unit tests in mise run test-ghidra, and tools/check_dsp_sys_emu.py wired into sim-acceptance-dsp. [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)
- Added Tier 3 static AOT C674x-to-C99 accelerator (sim/core/c674x_aot.{h,c}) behind c674x_run_cycles() with static CFG/superblock/leaf-stub/SPLOOP codegen, SHA-256-keyed local shared-library caching with PID-scoped scratch compilation and atomic rename, exact halfword-granularity self-modifying-code fallback, seamless interpreter fallback for uncompiled PCs and special modes, freestanding __wasm__ no-op stub, --aot/--no-aot CLI flags in sim/c674x_run.c and tools/check_dsp_sys_emu.py, order-independent legacy dat/dat-l2 patch stacking with collision checks, and offline C/Python AOT unit tests (sim/tests/c674x_aot_test.c). [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)
- Added Stage 2 freestanding MIT C99 TMS320C674x CPU core (sim/core/c674x.{h,c}), FT-891 DSP peripheral board (sim/core/ft891_dsp_board.{h,c}), and zero-Java CLI runner (sim/c674x_run.c) with halfword-indexed pre-decoded execute-packet cache, E1 direct commit bypass, uint16_t writeback mask, division-free flattened SPLOOP kernel, O(1) NOP/IDLE skipping, native IEEE-754 SP/DP fast path, and batch c674x_run_cycles dispatch. Switched tools/check_dsp_sys_emu.py to --backend native by default (retaining --backend ghidra for differential verification) and added offline C and Python test suites (sim/tests/c674x_test.c, tests/test_dsp_sys_emu.py). [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)
- Modeled H8SX/1658R SCKCR clock-divider scaling (with Iphi >= Pphi/Bphi clamping for CPU slice budgets, WDT, TPU ticks, and sidetone) and MSTPCRA/B/C module-stop gating (TPU0-5, A/D, D/A, TMR0-7, SCI2/4/5/6) in RadioSim (sim/core/ft891_board.{h,c}) with offline unit tests. [ft-891-patches#236](https://github.com/rwjblue/ft-891-patches/issues/236)
- Upgraded site/web/patcher.js applyDspPatchStack for format='dat-l2' DSP patches (sections + L2-VA regions) with transparent L2 lifting of unmodified legacy format='dat' patches, cross-patch L2 hook/cave overlap detection, dsp_l2_ram/dsp_l2_cave allocation buckets, 128 KiB (0x20000) 2-sector ceiling enforcement, fresh 12-byte header re-serialization with round-trip validation, and mandatory CS4270 + 02-05 hardware_guard validation in tools/sync_web_patches.py. [ft-891-patches#228](https://github.com/rwjblue/ft-891-patches/issues/228)

### Fixed

- Documented stock MAIN 01-10 radio_mode_flags (0xff2023) sticky Menu dirty/edit bits and the 0x89 normal-RX guard mask across data/map/MAIN-01-10/cat.tsv, menu-items, multi-knob, and patch-workflow; fixed 320 px grid and narrow-viewport popover overflows on manual.html; switched the browser verification guide to node tools/preview-site.ts so concurrent ES module loads on presets.html are not dropped by Python http.server's listen(5) backlog. [ft-891-patches#229](https://github.com/rwjblue/ft-891-patches/issues/229) [ft-891-patches#230](https://github.com/rwjblue/ft-891-patches/pull/230)
- Advance the WebSerial engine pin (data/891flash-web.toml and FLASH_891_ENGINE_REF) to rwjblue/891flash@ca01f6331f1e so the vendored patch.js supports per-target requires overrides on dual-MCU patches like eco-dim, and validate optional per-target requires in site/web/patcher.js. [ft-891-patches#238](https://github.com/rwjblue/ft-891-patches/issues/238) [891flash#23](https://github.com/fventuri/891flash/pull/23)

## 2026-12-19

### Added

- Documented the late-production EDSP-UNIT rev 5 (DSP V02-06–V02-08+) hardware revision across hardware, DSP, recovery, sources, FAQ, and status docs, including verified TI TLV320AIC3204 (SLOS602E/SLAA557) zero-PLL clock/RC constraints and SPI Mode 1 vs. I2C bring-up, Macronix MX29GL640EBXEI-70G Bottom Boot sector and DVS EMIFA compatibility, and Stage 2 hardware unknowns. [#688](https://github.com/rwjblue/ft-891-firmware-study/issues/688)
- Add ft891_sim_observer_restore_checkpoint / RadioSim.restore_observed_checkpoint for consistent same-image mid-session checkpoint restores under native dual-MCU observation. [ft-891-patches#209](https://github.com/rwjblue/ft-891-patches/issues/209)

## 2026-12-18

### Added

- Sparse-checkout pinned rwjblue/891flash patches in CI sim-acceptance-native, pass them to verify_relay_build.mjs, add sim/tests/verify_recommended_wasm.mjs to boot and verify the current distribution's full recommended and recommended-modekeys prepareFlashingImages() images in ft891sim.wasm, and update sim_script_bundled_stack / bundled_stack_smoke.sim.toml to the full 15-patch Recommended local stack with multi-detent overlay checks.
- Add scoped, unit-verified FRAM user-data restore planner (site/web/fram_restore.js), offline study fram-diff CLI command, unit tests, and dual-MCU RadioSim SPW/SPR verification (sim/tests/verify_fram_restore.py). Protected header and factory alignment bytes (0x0000..0x014f) remain hard-excluded, and live Web Flasher UI stays gated pending hardware bench qualification. [#669](https://github.com/rwjblue/ft-891-firmware-study/issues/669)
- Add an opt-in, per-instance H8SX execution observer in `sim/core/h8sx.{c,h}` and `h8sx_elf_run` (`--observe WATCHES --events EVENTS`), emitting a versioned, bounded NDJSON stream of data accesses and control edges with exact instruction-start PC attribution (excluding instruction fetches, vectors, exception frames, and WASM builds), plus host C and synthetic ELF unit tests (`tests/test_elf_observer.py`).
- Schedule nightly routine firmware publication (cutoff-gated App-signed preparation and 168-hour guarded routine merges) in GitHub Actions with read-only planning and conditional least-privilege App tokens, retiring publication-preview.yml and the temporary pilot metadata preflight. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/.github/workflows/publication-routine.yml>
- Add opt-in native dual-MCU (MAIN and PANEL) and decoded SPI FRAM execution observation across `ft891_board_step_ms`, direct IRQ service steps, `sim/core/fram.{c,h}`, `sim/core/ft891_api.{c,h}`, and `ft891study/radiosim.py` (excluded from WASM builds), with cold-boot enforcement, snapshot host-pointer scrubbing, observed-restore rejection, distinct `SimObserverError` overflow reporting, a policy-free `ft891study/simobserver.py` execution/IRQ/FRAM tracker, and synthetic offline C and Python tests (`tests/test_radiosim_observer.py`).
- Add always-on virtual DVS 0x47 erase, record, and playback simulation with delayed async 0xC7 notifications to RadioSim's DSP mock (CH1 and CH2 pre-populated by default, CH3–CH5 empty, 20 s recording cap, stop cancellation, idle-SCI2 framing, C/WASM/Python/TUI/scriptsim bindings, and snapshot/restore support), plus browser WebAudio microphone recording, SSB-filtered voice playback, bundled Apache-2.0 Kokoro-82M CH1/CH2 voice clips, and pre-loaded CW CH1 keyer text. Models simulator behavior only, not physical NOR audio or on-radio hardware. [#649](https://github.com/rwjblue/ft-891-firmware-study/issues/649)
- Add a single site-wide lab mode toggle (?lab=1 / ?lab=0, persisted in localStorage with a visible amber banner and one-click Turn off control) and wire the lab-gated FRAM user-data restore drawer into Step 2 of flash.html behind data-lab-only for bench qualification. [#669](https://github.com/rwjblue/ft-891-firmware-study/issues/669)

### Changed

- Drop the user-only GraphQL agentMerge field from publication merge-state queries and retire the one-off Agent Merge diagnostic; merge-queue, auto-merge, and stack auto-merge guards remain in place. [#661](https://github.com/rwjblue/ft-891-firmware-study/issues/661)
- Decouple FLASH_891_ENGINE_REF (WebSerial engine, data/891flash-web.toml) from FLASH_891_PATCHES_REF (remote community patches), sync upstream 891flash patch pins one-way from ft-891-patches/data/891flash.toml, and guard against drift offline and across repos via upstream_patches_sha256. [#655](https://github.com/rwjblue/ft-891-firmware-study/issues/655)

### Fixed

- Block publication merge and collapse when a GitHub auto-merge request covers the PR through its stack, even when that PR has no direct request. [#646](https://github.com/rwjblue/ft-891-firmware-study/pull/646)

## 2026-12-17

### Added

- Generate firmware publication commit and PR copy from frozen patch pins, including net version transitions and new or corrected notes for both audiences.
- Use mise run publication:prepare to preview or open one signed firmware publication PR for the frozen New York daily patch batch, extending the verified native stack when needed.
- Add an opt-in internal GitHub App backend for signed, create-only frozen publication branches; the CLI and nightly preview are unchanged.
- Manually collapse verified frozen publication layers into one distribution for fresh review with publication:collapse. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md#collapse-a-frozen-publication-stack>
- Preview frozen firmware merge eligibility and batch preparation nightly or on demand in GitHub Actions without changing refs or pull requests. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md#monitor-the-nightly-publication-preview>
- Use mise run publication:status to inspect the published distribution, pending publication PRs and their holds, and upstream patch commits still to review without changing files or GitHub state.
- The frozen publication dry run reports the consecutive routine integration candidates and the first blocker before validating the unchanged frozen batch.
- Add an inactive internal merge policy for independently verified routine publication PRs from the trusted GitHub App, requiring clean exact-head review and Check pull-request CI without changing the manual workflow. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md#internal-routine-merge-policy-not-active>
- Let trusted internal callers prepare the consecutive routine patch prefix and verify its signed cutoff receipt without changing the CLI, preview workflow or merge gates.

### Changed

- The nightly changelog workflow signs generated PR commits with the automation GitHub App and uses short-lived, repository-scoped tokens instead of a personal token.

### Fixed

- Rotate MAIN SCI interrupt arbitration across SCI5, SCI2, SCI4, and SCI6 in RadioSim so sustained 184-byte MAIN-to-PANEL frames on SCI5 no longer starve CAT RX interrupts on SCI4 past stock's 10 ms default CAT TOT.

## 2026-12-16

### Added

- Use mise run update-web-patches to review or prepare a batch from merged patch sources. It verifies the web bundle and decoder notes, refreshes their pins together and records at most one firmware distribution without publishing it.
- Implement an offline v2 build-code codec and verify every legal distribution 1 selection with and without custom uploads. The Web Flasher and Version Decoder are unchanged.
- Define v2 build codes using an immutable firmware distribution, ranked preset differences and a check character. The Web Flasher still emits v1.
- Check two drained no-argv direct entries to DSP 02-05 dsp_args_main with the cpkt.8 model. The check follows the original delay packets, suppressed guarded load and final B4 write to the redirect, without executing its target.
- Check the stock DSP expf and pow10f tiny and reduced returns on 74 bounded inputs per helper under two seeds in the pinned processor model; upper-limit numerical returns are not covered.
- Record firmware distribution 1 with frozen choices, presets, dependencies, targets and patch identities. CI protects published history and requires one new revision per firmware-affecting batch, without spending revisions on formatting-only changes. The Web Flasher still emits v1.
- Sync former mod IDs from patch manifests so old links and changelog entries survive a rename without changing published build codes.
- Define semantic CAT EX codecs for all 151 portable FT-891 menu settings, including signed offsets, beacon timing and variant-specific power limits.
- Publish the FT-891 portable preset v2 file format for button assignments and typed menu settings. A stable schema checks structure; the shared menu registry defines which values are valid. The editor and FK protocol stay on v1. <https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json>
- Survey all 151 eligible stock menu CAT reads and check production preset encoding, read-back, and restore in fixture-gated RadioSim acceptance.
- Inventory all 159 FT-891 menu rows for presets and decode four stock MAIN 01-10 CAT reads into typed values without providing write commands.
- Verify and submit one eligible frozen firmware publication with publication:merge, or preview without changing GitHub. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/publishing-mods.md#merge-one-eligible-frozen-batch>
- Serialize publication writes across hosts with an exact Git ref lease, retaining the claim when completion is uncertain.
- Qualify stock CAT writes for SSB BFO (11-07) in RadioSim, including silent success, rejection, read-back, and restore across a simulated restart.

### Changed

- Remove the unused four-toggle build-code experiment, keep v1 bit assignments unchanged, and warn when two or fewer v1 catalog slots remain.
- Replay stock DSP CW ramp reports only in restricted TypeScript. Keep the exact decoded cosine curve check and the independent Python curve lookup for TX input.
- Use restricted TypeScript alone for the stock DSP audio DMA, INT5 input and TX/RX switching, and modulator reset and dispatch reports, keeping the shared Python helpers used by other checks.
- Use restricted TypeScript alone for the stock DSP UART0 INT6 and meter poll reports, while keeping the independent C write-mask check for UART commands.
- Replay stock DSP AGC, RX Contour control, RX reset, and demodulator setup reports only in restricted TypeScript. Keep live comparisons with the Python models on public fixtures.
- Replay stock DSP RX SSB reports only in restricted TypeScript. Keep decoded coefficient checks and compare the public TypeScript frames with the Python model offline.
- Replay stock DSP TX input and audio output reports only in restricted TypeScript. Check the exact TX curve bytes against the decoded image and keep live Python–TypeScript comparisons on public fixtures.
- Use restricted TypeScript alone to replay the DSP TX processor and equalizer reports, while retaining the decoded gain table checks and exact stock counts.
- Use restricted TypeScript alone to replay the stock DSP core result and UART command records. Keep the compiled C write-mask comparison and prefix the validated result mask to the unchanged command bytes.
- Run the full Node test suite with Node and Zig, without Python. Check study reports against public inputs and synthetic fixtures; keep Python-backed CLI behavior in the offline Python suite.
- Run study cat offline in Node, preserving the decoded MAIN size and SHA-256 gate, CAT table validation, and opcode filtering.
- Run study cw-width offline in Node, retaining the decoded MAIN fingerprint gate, width-table cross-check and optional terminal disassembly.
- Dispatch all nine mise run study commands, root help and errors in Node without a Python fallback; keep the direct Python CLI available.
- Run all study dsp actions offline in Node: boot-table summary, private L2 decode, .cinit audit and cross-board model checks.
- Run study fram-verify offline in Node without Python or npm setup, preserving the local capture checks, diagnostics and aggregate report.
- Run study inventory offline in Node, reporting archive and member fingerprints independently and checking selected ZIP members without extracting them.
- Run study menus and functions offline in Node with a shared decoded MAIN size and SHA-256 gate, preserving table validation and the optional per-page manual ID check.
- Run study progress help and snapshot updates in Node, validating all selected exports against the stock profile before writing public aggregate snapshots.

### Fixed

- The study’s cpkt.5 build retains the C6000 v1.3.0 backport for sampled-disabled signed INTSP on an ordinary direct return. A separate local change permits SUBSP issued in the landing packet only when pre-commit E1 facts prove it disabled. Linux and macOS Check jobs run the synthetic regressions. Roll back with the pre-backport cpkt.3 toolchain and matching installer. <https://github.com/geepot/ghidra-c6000/commit/7598072a59978f9bdb82bab737d87f5d14fce504>
- Correct the DSP 02-05 map at 0x11814420 to unsigned high-half multiply. The cpkt.7 probe checks 14 direct-entry pairs with at least one operand below 2^63 under two seeds, including 22 early and six direct-late returns and their ordered stack accesses.
- The changelog accepts shared patch IDs and shows each note once under the installed mods that depend on that patch, using frozen dependencies for v2 build codes. [ft-891-patches#162](https://github.com/rwjblue/ft-891-patches/pull/162)

## 2026-12-15

### Added

- Validate v1 button presets with the published JSON Schema and check proposed FK requests and replies offline. No firmware change. [#551](https://github.com/rwjblue/ft-891-firmware-study/issues/551)
- Verify the DSP 02-05 AM/FM AF manual notch caller and prepared 48-sample runs, including bypass, both banks' histories and the hold-to-blend transition.
- Check the stock DSP audio initializer’s ABI save and linked 40-byte clear through two resumed caller cycles, before the FFT call.
- Require restricted TypeScript checks alongside Python for DSP 02-05 CW ramps, TX processor and TX EQ reports; bind each check to the exact decoded .cinit table and reject synthetic fixtures as stock evidence.
- Use the restricted TypeScript checker instead of Python for stock DSP DVS erase reports. Add standalone TypeScript checks for TX processor, TX EQ, and CW ramps with synthetic tables.
- Check the stock DSP 02-05 IF manual notch bypass, linked filters and crossfade on prepared banks, without running coefficient generation or the RX interrupt handler.
- Require restricted TypeScript checks alongside Python for DSP meter polls, audio DMA, INT5 input and output, TX/RX switching, and modulator reset and dispatch reports.
- Check 28 direct calls to the stock DSP double-precision exponent scaler, including exact normal results and unchanged stack and errno guards.
- Check 60 direct calls to the stock DSP unsigned integer divider, including quotient boundaries and return guards for sampled nonzero divisors.
- Check the stock DSP 02-05 automatic notch adaptation reset, including both banks’ weight and history clears, scale words and preserved state. This does not exercise sample filtering.
- Check the stock DSP 02-05 automatic notch sample filter with disjoint buffers, including its weight updates, history, and gain-scaled residuals.
- Check how the stock DSP 02-05 automatic notch runner updates state, stages samples and selects output, with linked prefilter calls and prepared adaptive-filter returns.
- Check the stock DSP automatic notch command comparison and selective state resets without running adaptation or sample filtering.
- Check stock DSP RX Contour gain selection and coefficient stores with linked divisions and a supplied cosine return.
- Check the stock DSP 02-05 Digital Noise Reduction initializer, including partial buffer clears, untouched state, ordered store widths and return.
- Check DSP 02-05's DNR spectral helper against stock execution for sliding history, rounded dot products, and separate estimate and residual clamps.
- Check how stock DSP 02-05 caches the DNR command and caps its separate level index before the first biquad.
- Check the stock DSP RX IF dispatcher's mode-change decisions and switch targets without running the selected filter arms.
- Check stock DSP 02-05 scope gain command transitions and output arithmetic with supplied section samples and log results, without running INT5 or the scope filter sections.
- Check the DSP core result, UART commands and interrupts in both Python and restricted TypeScript. Use TypeScript alone for DVS recording, playback and TX hook reports.
- Use restricted TypeScript alone for stock DSP Timer2, DVS commands, and TX passband setup, AF resets and dispatch. Add a synthetic RX SSB check and report SHA-256 fingerprints of its four verified stock tables after RX checks pass.
- Trace QMB recall and dial writes in RadioSim. Stock MAIN rewrites the two QMB bytes on each tested dial step but defers saving the VFO frequency.
- Map the stock operating LCD, including all ten status badges and the regions reused by overlays and mods.
- Exercise the stock SWR calculation in RadioSim. Weak forward input, overflow in the simulated correction and zero reflection can all produce the same meter reading.

### Changed

- Validate the stock DSP CS4270 startup report in TypeScript without changing the probe arguments. Retire the duplicate Python model after stock validation, preserving the three synthetic records and all nine rejection cases.
- Validate the stock DSP ePWM1 compare, output and time-base reports in TypeScript without changing the probe arguments. Retire the duplicate Python model after stock validation, preserving all 37 rejection cases.
- Validate the stock DSP McASP0 reset, INT8 and stream startup reports in TypeScript without changing the probe arguments. Retire the duplicate Python models after stock validation, preserving all 22 rejection cases.
- Validate the stock DSP memory-helper report in TypeScript and retire the Python model after matching its synthetic schedule and failure controls.
- Validate the stock DSP rounding and truncation report in TypeScript and retire its duplicate Python report checker while keeping the shared rounding helper and its vector tests.
- Require restricted TypeScript validation of all 284 DSP RX AGC, Contour, reset and demodulator setup records alongside the existing Python checks, using one bounded read per report.
- Validate all 52 stock DSP RX SSB windows in eight bounded TypeScript frames, with independent coefficient fingerprints and the unchanged Python regression check.
- Use paged p-code temporary storage for the stock DSP SPI probe without changing its full INT7 sample schedule or checks.
- Validate both stock DSP startup reports in TypeScript and retire the duplicate Python models after preserving their synthetic records and rejection tests.
- Validate all 62 DSP TX FM subtone blocks in restricted TypeScript and retire the duplicate Python predictor while keeping the independent coefficient and image lookup checks.
- Validate the standalone stock DSP TX FM report in TypeScript and retire its Python model after preserving all eight synthetic records and 18 rejection cases. The table-backed pre-emphasis and CTCSS check stays separate.
- Validate all ten stock DSP TX SSB blocks in TypeScript and retire the duplicate Python predictor while keeping the independent comparison with decoded coefficients.

### Fixed

- Correct the stock DSP abort entry to NOP fallthrough and check it alongside four finite recurrences of the independently entered halt packet in the pinned processor model.
- Correct the stock DSP binary64 NaN predicate’s old zero-test attribution and check 80 direct calls for the result, delayed return, modeled status and ordered stack accesses.
- Correct the stock DSP double splitter’s old exponent-split attribution and check 50 direct calls for exact fractional results and guarded integral-part stores.

## 2026-12-14

### Added

- Correct the CW APF sample and sine labels. Trace how command changes refresh coefficients with the stock tangent and division routines.
- Check DSP audio input, switching and output in Node, including key transitions, muting, DMA slots, gain fades and DVS notifications.
- Write new DSP checkers in TypeScript. Test each report separately and use representative batches to check routing. Offline checks catch new per-report Python wiring.
- Trace CTCSS reset and FFT peak detection. The silent input case also clears eight bytes before the FFT buffer.
- CW zero-beat reports a signed tuning offset. Zero can also mean too many FFT bins exceeded the power threshold.
- Model EDMA, McASP, ePWM, UART and interrupt startup in TypeScript, including buffer selection, duty changes and heartbeat timing.
- The DSP FFT leaves bins in bit-reversed order. Check the separate reorder pass and the bounds of the 8 KiB buffer clear.
- Distinguish boot and mode-switch audio resets, check symmetric FIR steps and trace when the noise blanker scales delayed samples or replays older ones.
- Check how alignment and delayed returns affect DSP memory helpers. A 19-byte request copies 16 bytes in the float-block test.
- Check receive and transmit setup and dispatch in Node, including mode changes, dirty flags and oscillator resets.
- Generate and check synthetic DSP vectors with Node for gain, division, oscillators, AGC, audio filters, metering and codec setup. Biquad models share rounding and memory access order across block sizes.
- Register DSP reports by name and run bounded batches of TypeScript checkers. ISTP, RX FM phase, TX AM and TX CW carrier reports now use TypeScript instead of Python.
- Check how three runtime helpers split, round and truncate finite floats around signed zero and half ties.
- Correct the DSP cosine and tangent labels. Check range reduction, multi-turn folds and zero crossings against stock execution.
- Trace the Contour, High-Cut and Low-Cut filters. Bypassing the output can still update filter history.
- Direct stock DSP 02-05 tests show how AM/FM RX IF application alternates work buffers and carries per-section history across supplied sample blocks, with a raw copy when no sections are supplied.
- Stock DSP execution shows that RX IF sample application always runs two fixed filter passes, refreshes a changed shift, and runs the active cascade in between only when ready.
- The DSP study shows how two RX IF filter banks share sample buffers between three cosine mixes and carry history into the next block. [#479](https://github.com/rwjblue/ft-891-firmware-study/pull/479)
- Check RX IF width selection across modes, including when the two filter banks rebuild coefficients or switch between 24 and 12 sections.
- Follow AM transmit filtering and CW carrier phase across 32-sample blocks.
- Trace FM deviation and CTCSS mixing across transmit blocks, and follow SSB quadrature mixing through the nine filter sections.

### Changed

- The Version Decoder now reads only operator TOML notes. The nightly workflow merges the two generated Markdown logs after CI passes.
- Validate stock DSP noise blanker sample reports in TypeScript and retire the duplicate Python model after verifying parity.
- Validate the stock DSP TX NCO report in TypeScript and retire the duplicate Python report checker while keeping the existing probe outputs and shared Python oscillator helpers.
- Validate stock DSP RX frame handoff reports in TypeScript and retire the duplicate standalone Python checker while keeping its shared frame helpers.
- Validate the existing DSP TX compression report in TypeScript and retire the duplicate Python checker while keeping the probe arguments and shared division helpers.

## 2026-12-13

### Added

- Check the software divider used by the CW Audio Peak Filter. The first helper tests for NaN, not zero. [#349](https://github.com/rwjblue/ft-891-firmware-study/pull/349)
- Trace all 16 DSP interrupt vectors and check B0 and stack restoration with synthetic transfers and stack guards in Node.
- Check gain rounding and oscillator phase updates. The oscillators sample the updated phase and retain an exact full turn. [#341](https://github.com/rwjblue/ft-891-firmware-study/pull/341)
- Follow the RX frame handoff into AM envelope detection, FM phase recovery and SSB quadrature mixing. The CTCSS tap precedes FM audio filtering. [#357](https://github.com/rwjblue/ft-891-firmware-study/pull/357) [#355](https://github.com/rwjblue/ft-891-firmware-study/pull/355) [#367](https://github.com/rwjblue/ft-891-firmware-study/pull/367) [#353](https://github.com/rwjblue/ft-891-firmware-study/pull/353) [#360](https://github.com/rwjblue/ft-891-firmware-study/pull/360)
- Check AGC cache behavior, noise blanker resets and the CW Audio Peak Filter setup, including the software divider’s NaN check. [#331](https://github.com/rwjblue/ft-891-firmware-study/pull/331) [#345](https://github.com/rwjblue/ft-891-firmware-study/pull/345) [#349](https://github.com/rwjblue/ft-891-firmware-study/pull/349)
- Distinguish UART interrupt routing from global enable and correct the ePWM clock, period and compare-output descriptions. [#327](https://github.com/rwjblue/ft-891-firmware-study/pull/327) [#329](https://github.com/rwjblue/ft-891-firmware-study/pull/329) [#351](https://github.com/rwjblue/ft-891-firmware-study/pull/351) [#350](https://github.com/rwjblue/ft-891-firmware-study/pull/350)
- Trace processor bypass, compression delay and equalizer state across four-sample blocks. Disabling an EQ band preserves its history. [#344](https://github.com/rwjblue/ft-891-firmware-study/pull/344) [#339](https://github.com/rwjblue/ft-891-firmware-study/pull/339) [#336](https://github.com/rwjblue/ft-891-firmware-study/pull/336) [#348](https://github.com/rwjblue/ft-891-firmware-study/pull/348)
- Trace conversion of four-sample blocks into voice recordings, including when recording flushes, requests erasure or skips a block. [#334](https://github.com/rwjblue/ft-891-firmware-study/pull/334)
- Add feedback links and cookieless analytics to the production site without embedding a static contact address.
- Generate LCD previews and manual sections from individual mod specifications. Check the rendered guides against the source data.
- Use the root npm workspace for site builds, offline tests and previews. Node now checks documentation links, public files, linker maps and generated WebAssembly.
- Run independent DSP probes and native simulator acceptance lanes in parallel. Allow 15 minutes for stock acceptance and skip it for documentation-only changes.
- Build and preview the site with Node and retire the old page copies. Independent readers check the published assets, mod selections and version reports without Python.
- Run map, progress and H8SX register commands with Node, including checks against local reference tables.
- Check WebAssembly inputs and generated output with Node. Retire the duplicate Python guards after comparing the results.

## 2026-12-12

### Added

- Compare all eight Astro pages against the earlier static site. Use the same verified build for Pages and local previews.
- Track Menu Favorites 0.3, Programmable MULTI 0.2 and Two-Page Soft Keys 0.2–0.3 in the web bundle. The stock PANEL simulation distinguishes saved values, active pages and assignment prompts. [ft-891-patches#82](https://github.com/rwjblue/ft-891-patches/pull/82) <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/bench-2026-12-12.md> [ft-891-patches#78](https://github.com/rwjblue/ft-891-patches/pull/78) <https://github.com/rwjblue/ft-891-firmware-study/blob/2025914878547529bffbe3a0b2edd5bd11d5ea62/sim/web/patches/idle-multi.patch.json> [ft-891-patches#70](https://github.com/rwjblue/ft-891-patches/issues/70) [ft-891-patches#71](https://github.com/rwjblue/ft-891-patches/issues/71) [ft-891-patches#80](https://github.com/rwjblue/ft-891-patches/pull/80)
- Compare all four CW ramps and EQ gains with DSP initializers. A shape change retains the ramp position. A held TX level or low key input reloads the 480-sample mute independently of transmit and receive resets. [#214](https://github.com/rwjblue/ft-891-firmware-study/pull/214) [#224](https://github.com/rwjblue/ft-891-firmware-study/pull/224) [#227](https://github.com/rwjblue/ft-891-firmware-study/pull/227) [#233](https://github.com/rwjblue/ft-891-firmware-study/pull/233)
- Read dated study notes and matching pinned patch notes in the decoder. Verify the pin with Node and avoid counting bundled patch behavior twice.
- Identify the CS4270 codec, trace the two McASP audio slots through DMA and distinguish receive and transmit buffers from block selection. [#205](https://github.com/rwjblue/ft-891-firmware-study/pull/205) [#206](https://github.com/rwjblue/ft-891-firmware-study/pull/206) [#211](https://github.com/rwjblue/ft-891-firmware-study/pull/211) [#213](https://github.com/rwjblue/ft-891-firmware-study/pull/213) [#292](https://github.com/rwjblue/ft-891-firmware-study/pull/292) [#290](https://github.com/rwjblue/ft-891-firmware-study/pull/290)
- Reconstruct DSP startup data in memory and check all 152 initializers against the mapped RAM.
- Trace DSP command 0x52 from the MAIN request flag through all 100 queue positions. Check its argument on cold boot and after a simulated power cycle. [#182](https://github.com/rwjblue/ft-891-firmware-study/pull/182)
- Check IF, scope and notch resets and distinguish cached width and shift values from actual filter updates. [#319](https://github.com/rwjblue/ft-891-firmware-study/pull/319) [#302](https://github.com/rwjblue/ft-891-firmware-study/pull/302)
- Trace the 32-to-4 sample reduction, mode-dependent modulator setup and oscillator reset behavior. [#284](https://github.com/rwjblue/ft-891-firmware-study/pull/284) [#273](https://github.com/rwjblue/ft-891-firmware-study/pull/273) [#271](https://github.com/rwjblue/ft-891-firmware-study/pull/271)
- Follow menu 11-09 through MAIN and the DSP filter cascade. Shorter filters retain unused history, and two selectors use identical coefficients. [#237](https://github.com/rwjblue/ft-891-firmware-study/pull/237) [#242](https://github.com/rwjblue/ft-891-firmware-study/pull/242) [#256](https://github.com/rwjblue/ft-891-firmware-study/pull/256) [#261](https://github.com/rwjblue/ft-891-firmware-study/pull/261) [#269](https://github.com/rwjblue/ft-891-firmware-study/pull/269)
- Trace UART startup, both rings, interrupt handling and all 128 command slots. An ACK can accompany an ignored write; the simulator now distinguishes attempted and applied writes. [#179](https://github.com/rwjblue/ft-891-firmware-study/pull/179) [#181](https://github.com/rwjblue/ft-891-firmware-study/pull/181) [#185](https://github.com/rwjblue/ft-891-firmware-study/pull/185) [#192](https://github.com/rwjblue/ft-891-firmware-study/pull/192) [#198](https://github.com/rwjblue/ft-891-firmware-study/pull/198) [#202](https://github.com/rwjblue/ft-891-firmware-study/pull/202)
- Trace recording, playback and erase requests through the DSP and back to MAIN. Correct the role of the recording finalizer and distinguish channel erasure from the all-channel selector. [#305](https://github.com/rwjblue/ft-891-firmware-study/pull/305) [#301](https://github.com/rwjblue/ft-891-firmware-study/pull/301) [#316](https://github.com/rwjblue/ft-891-firmware-study/pull/316) [#309](https://github.com/rwjblue/ft-891-firmware-study/pull/309) [#307](https://github.com/rwjblue/ft-891-firmware-study/pull/307) [#304](https://github.com/rwjblue/ft-891-firmware-study/pull/304)
- AM and FM share a DSP mode code but use different MAIN outputs. Trace FM deviation from the transmit VFO and correct the audio DAC address width. [#296](https://github.com/rwjblue/ft-891-firmware-study/pull/296) [#286](https://github.com/rwjblue/ft-891-firmware-study/pull/286) [#294](https://github.com/rwjblue/ft-891-firmware-study/pull/294)
- Compare the updater checksum against independent MAIN readback. A failed checksum exchange alone cannot establish what was written. [#190](https://github.com/rwjblue/ft-891-firmware-study/issues/190) <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/main-sum.md>
- List and filter the public maps or report coverage with Node.
- Separate the read-only erase-map probe from normal PANEL verification. A partial reply does not establish relay identity or full readback support. [#245](https://github.com/rwjblue/ft-891-firmware-study/issues/245) [#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215) <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay.md#independent-map-diagnostic> <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay.md> <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/panel-relay.md#which-check-runs>
- Test quick split, transmit watch, noise reduction and memory recall after a simulated restart. Distinguish requested CAT mode, BFO selection and DSP codes at AUTO boundaries and with fixed settings.
- Check the pinned WebSerial writer, guide output, asset hashes, module URLs and import maps offline with Node. Update the writer checksums used by Pages. <https://github.com/rwjblue/891flash/commit/59158fdf1bbafe323f3150a094f584b6360e1ecc>
- Compare 210 CAT width requests and all 34 normal and narrow CW cases. Trace the CW–LSB–CW detour and all 90 ordered mode transitions. The DSP invalidates the incoming width cache without clearing the CW command.

### Changed

- Record the study revision and decoder build alongside MAIN and DSP progress. Track the UART, audio, TX, voice and notch findings and remove four false DSP references. [#236](https://github.com/rwjblue/ft-891-firmware-study/pull/236) [#199](https://github.com/rwjblue/ft-891-firmware-study/pull/199) [#194](https://github.com/rwjblue/ft-891-firmware-study/pull/194) [#187](https://github.com/rwjblue/ft-891-firmware-study/pull/187) [#300](https://github.com/rwjblue/ft-891-firmware-study/pull/300) [#281](https://github.com/rwjblue/ft-891-firmware-study/pull/281) [#320](https://github.com/rwjblue/ft-891-firmware-study/pull/320)

### Fixed

- Correct compact packet decoding for DSP 02-05. All 277 discovered functions now export without truncation markers.
- Correct the DSP part to TMS320C6746 and trace the SPI sample path, meter readiness and AGC compare outputs. [#203](https://github.com/rwjblue/ft-891-firmware-study/pull/203) [#204](https://github.com/rwjblue/ft-891-firmware-study/pull/204) [#326](https://github.com/rwjblue/ft-891-firmware-study/pull/326)

## 2026-12-11

### Added

- The browser reads FRAM twice over read-only CAT, checks repeatability and signatures, and validates cached captures.
- The browser encodes a dated mod selection using stable catalog bit positions. The download manifest records exact patch and board hashes. <https://github.com/rwjblue/ft-891-firmware-study/blob/main/docs/build-version-spec.md>
- Rebuild public patch files from source and validate allocations in the browser. The simulator catalog gained Profiles, wide DATA defaults, Quick Tune and ATAS Tune 0.2. [ft-891-patches#64](https://github.com/rwjblue/ft-891-patches/pull/64) <https://github.com/rwjblue/ft-891-patches/commit/55779280bc0df8db1654308ad6372b095325ec5b> <https://github.com/rwjblue/891flash/tree/rwjblue/combined-fixes>
- Recover the MAIN word selector and flag truncated Ghidra output. Refresh MAIN and PANEL progress after correcting fixture and calibration descriptions. [#80](https://github.com/rwjblue/ft-891-firmware-study/pull/80)
- The study builder understands shared pointer slots, allocations, dependencies and conflicts, and supports stackable patch output.
- Publish the overview, simulator and mod catalog at ft891.n1rwj.com with a controls guide, project credits, share card and counts drawn from the catalog. <https://ft891.n1rwj.com/index.html>
- Document the simulator tasks and run stock firmware acceptance in CI when private fixtures are available.
- Drive the virtual radio from the terminal, WebAssembly or scripted multi-tick tests. Snapshots restore both processors and their peripherals. [#85](https://github.com/rwjblue/ft-891-firmware-study/pull/85) [#84](https://github.com/rwjblue/ft-891-firmware-study/pull/84) [#86](https://github.com/rwjblue/ft-891-firmware-study/pull/86)
- Model ATAS motor inertia, FC-50 loads and relay delays, scope signals and receive fading. The browser can play key beeps and CW sidetone. Scripts can check tuning with virtual loads.
- Exercise combined patch images in the simulator. Check shared hook placement, allocation conflicts and coexistence before a hardware trial. [#79](https://github.com/rwjblue/ft-891-firmware-study/pull/79)
- Seed erased virtual FRAM with alignment, transmit readiness and receive meter calibration data so new simulated boards show carrier and meter activity.
- Run MAIN and PANEL together on the MIT H8SX core with a shared serial bus, FRAM, a DSP responder and watchdog telemetry. [#103](https://github.com/rwjblue/ft-891-firmware-study/issues/103) [#83](https://github.com/rwjblue/ft-891-firmware-study/pull/83) [#82](https://github.com/rwjblue/ft-891-firmware-study/pull/82)
- Pin the WebSerial writer, validate uploaded firmware and handle DSP files alongside MAIN and PANEL. Keep UI errors separate from transfer failures and include a manifest and offline instructions in exported ZIPs.
- Compile the simulator with Zig instead of checking in WebAssembly. Split the Pages build from deployment so only a completed build can go live.

### Fixed

- Correct H8SX decoding, signed division flags, RAM limits, watchdog timing and FRAM protection. Add 32-bit memory operations and optional checks for ELF writes and stack use.
- Pending timer and serial interrupts now resume after short critical sections instead of stalling PANEL at a slice boundary.

## 2026-12-10

### Added

- Recover C674x control flow in Ghidra for the DSP project and private export. [#37](https://github.com/rwjblue/ft-891-firmware-study/pull/37)
- Decode DSP boot tables and trace the audio pipeline across all 277 discovered functions. The map distinguishes real RAM references from constant-pairing artifacts. [#55](https://github.com/rwjblue/ft-891-firmware-study/pull/55) [#53](https://github.com/rwjblue/ft-891-firmware-study/pull/53) [#39](https://github.com/rwjblue/ft-891-firmware-study/pull/39) [#38](https://github.com/rwjblue/ft-891-firmware-study/pull/38) [#37](https://github.com/rwjblue/ft-891-firmware-study/pull/37) [#34](https://github.com/rwjblue/ft-891-firmware-study/issues/34)
- Compare reconstructed key dispatch, soft keys, MULTI, menu editing and toast behavior against native H8SX execution. [#76](https://github.com/rwjblue/ft-891-firmware-study/pull/76) [#73](https://github.com/rwjblue/ft-891-firmware-study/pull/73) [#72](https://github.com/rwjblue/ft-891-firmware-study/pull/72) [#70](https://github.com/rwjblue/ft-891-firmware-study/pull/70) [#69](https://github.com/rwjblue/ft-891-firmware-study/pull/69) [#68](https://github.com/rwjblue/ft-891-firmware-study/pull/68)
- Compare the MAIN operating frame and transmit meters with PANEL rendering in the H8SX simulator. [#77](https://github.com/rwjblue/ft-891-firmware-study/pull/77) [#74](https://github.com/rwjblue/ft-891-firmware-study/pull/74)
- Check reconstructed FRAM access, VFO swaps and band copies against stock execution. [#78](https://github.com/rwjblue/ft-891-firmware-study/pull/78) [#75](https://github.com/rwjblue/ft-891-firmware-study/pull/75) [#71](https://github.com/rwjblue/ft-891-firmware-study/pull/71)
- Mapped all 930 referenced MAIN RAM locations and catalogued the UI, DSP, RF, calibration and default-setting tables in ROM. [#50](https://github.com/rwjblue/ft-891-firmware-study/pull/50) [#51](https://github.com/rwjblue/ft-891-firmware-study/pull/51) [#57](https://github.com/rwjblue/ft-891-firmware-study/pull/57) [#58](https://github.com/rwjblue/ft-891-firmware-study/pull/58) [#59](https://github.com/rwjblue/ft-891-firmware-study/pull/59) [#63](https://github.com/rwjblue/ft-891-firmware-study/pull/63)
- Catalog all 54 MAIN-to-DSP commands across 60 queue call sites. Compare mode changes with band recall to explain when CW settings return. [#30](https://github.com/rwjblue/ft-891-firmware-study/issues/30)
- All 1,352 discovered MAIN functions now have names. The map covers key handling, tuning, RF control, metering, the tuner and DSP communication. [#48](https://github.com/rwjblue/ft-891-firmware-study/pull/48) [#47](https://github.com/rwjblue/ft-891-firmware-study/pull/47) [#46](https://github.com/rwjblue/ft-891-firmware-study/pull/46) [#44](https://github.com/rwjblue/ft-891-firmware-study/pull/44) [#43](https://github.com/rwjblue/ft-891-firmware-study/pull/43) [#42](https://github.com/rwjblue/ft-891-firmware-study/pull/42) [#41](https://github.com/rwjblue/ft-891-firmware-study/pull/41)
- Map transmit and receive sequencing, the FM tone codec and the RF control bus. Identify all 47 MAIN functions with the most incoming calls. [#32](https://github.com/rwjblue/ft-891-firmware-study/issues/32)
- Record the milestones for MAIN function names, all 930 RAM references and the ROM tables alongside DSP and PANEL coverage. Separate measured progress from unverified labels. [#66](https://github.com/rwjblue/ft-891-firmware-study/pull/66) [#60](https://github.com/rwjblue/ft-891-firmware-study/pull/60) [#56](https://github.com/rwjblue/ft-891-firmware-study/pull/56) [#52](https://github.com/rwjblue/ft-891-firmware-study/pull/52) [#49](https://github.com/rwjblue/ft-891-firmware-study/pull/49) [#40](https://github.com/rwjblue/ft-891-firmware-study/pull/40)
- Mapped 77 PANEL ROM tables for LCD layouts, fonts, bitmaps and control labels. [#64](https://github.com/rwjblue/ft-891-firmware-study/pull/64)
- Follow a map finding through patch development, offline verification and handoff to 891flash. [#45](https://github.com/rwjblue/ft-891-firmware-study/pull/45) [#54](https://github.com/rwjblue/ft-891-firmware-study/pull/54)
- Trace the 90-byte VFO buffer, six per-mode filter blocks, band and memory recall, the scan state machine and the 32 KiB FRAM layout. [#28](https://github.com/rwjblue/ft-891-firmware-study/issues/28)

### Changed

- Group changes by calendar date rather than a single Unreleased section. [#61](https://github.com/rwjblue/ft-891-firmware-study/pull/61)

### Fixed

- Promote 66 MAIN and two PANEL symbols after independent stock checks. Keep seven inherited names marked upstream where behavior differs. Correct the QMB field names and CAT buffer sizes. [#65](https://github.com/rwjblue/ft-891-firmware-study/pull/65) [#67](https://github.com/rwjblue/ft-891-firmware-study/pull/67) [#62](https://github.com/rwjblue/ft-891-firmware-study/pull/62)

## 2026-12-09

### Added

- Browse MAIN and PANEL maps by topic, including typed H8SX registers, interrupt vectors and flash coverage. [#19](https://github.com/rwjblue/ft-891-firmware-study/pull/19) [#9](https://github.com/rwjblue/ft-891-firmware-study/pull/9)
- Measure decompilation progress offline using per-function indexes and public aggregate snapshots. [#21](https://github.com/rwjblue/ft-891-firmware-study/pull/21) [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Export private MAIN and PANEL decompilations with inline jump tables resolved and non-returning functions restricted to configured addresses. [#12](https://github.com/rwjblue/ft-891-firmware-study/pull/12) [#11](https://github.com/rwjblue/ft-891-firmware-study/pull/11) [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1) [#4](https://github.com/rwjblue/ft-891-firmware-study/issues/4) [#14](https://github.com/rwjblue/ft-891-firmware-study/issues/14)
- Trace the MAIN scheduler, front-panel dispatch, VFO buffers and meter scaling. The CAT inventory covers 121 commands. [#26](https://github.com/rwjblue/ft-891-firmware-study/issues/26) [#23](https://github.com/rwjblue/ft-891-firmware-study/issues/23) [#17](https://github.com/rwjblue/ft-891-firmware-study/issues/17)
- Follow PANEL startup, keyboard scanning, display updates and serial traffic with MAIN. [#16](https://github.com/rwjblue/ft-891-firmware-study/issues/16)
- Build MAIN and PANEL patches from TOML, reproduce the voltmeter files and verify private PANEL display candidates against stock. The splash audit checks changes to fingerprinted files, not unrelated commits. [#10](https://github.com/rwjblue/ft-891-firmware-study/pull/10) [#2](https://github.com/rwjblue/ft-891-firmware-study/pull/2) [#1](https://github.com/rwjblue/ft-891-firmware-study/pull/1) [#7](https://github.com/rwjblue/ft-891-firmware-study/pull/7)
- Separate the architecture, firmware map and development guides so readers can follow a subsystem without setting up the whole study. [#21](https://github.com/rwjblue/ft-891-firmware-study/pull/21)

## 2026-12-08

### Added

- Compare the CW width selector and DSP request decision against stock MAIN with the H8 simulator.
- Identify the December 2022 stock images and cross-check the numbered menus and function labels against MAIN.
