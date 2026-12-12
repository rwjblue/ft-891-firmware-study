# FT-891 Virtual Radio Simulator (`sim/`)

Clean-room MIT-licensed C99 H8SX/1653 simulator core and frontends for running user-supplied stock or patched FT-891 **MAIN `01-10`** and **PANEL `01-01`** firmware locally (never distributes Yaesu firmware).

## Architecture

- [`core/`](core/) — Zero-dependency freestanding C99 (`-std=c99 -Wall -Wextra -Werror -pedantic`) so the exact same engine builds natively for macOS/Linux TUI & scripted tests and compiles cleanly to WebAssembly (`wasm32`) for client-side browser demos.
  - [`core/h8sx.h`](core/h8sx.h), [`core/h8sx.c`](core/h8sx.c): H8SX/1653 CPU core (H8/300H base ISA + H8SX short immediates, generalized EAs, mem-to-mem ALU `6a/6b 15/35`, H8SX `01 c0..df` multiply/divide, `MOVA`, `LDM.L`/`STM.L`, `RTS/L`/`RTE/L`, `BRA/S`, `LDC`/`STC` `VBR`/`SBR`, multi-bit shifts, exact `DAA`/`DAS`, Mode 0 & Mode 2 interrupt dispatch).
  - [`core/fram.h`](core/fram.h), [`core/fram.c`](core/fram.c): 32 KiB SPI Mode 3 FRAM bit-banged on MAIN Port F (`PF0=/CS`, `PF1=MOSI`, `PF2=/WP`, `PF3=SCK`, `PF4=MISO`) with power-on marker seeding and buffer load/save.
  - [`core/dsp_mock.h`](core/dsp_mock.h), [`core/dsp_mock.c`](core/dsp_mock.c): Virtual DSP `02-05` responder on MAIN SCI2 implementing all 54 mapped opcodes (50 three-byte commands ACKed with `0x06`, 4 one-byte polls `0xf0`/`0xa1`/`0xa2`/`0xa5`), structured live DSP state, and command trace ring.
  - [`core/ft891_board.h`](core/ft891_board.h), [`core/ft891_board.c`](core/ft891_board.c): Dual-MCU virtual FT-891 board wiring MAIN + PANEL H8SX/1653 cores, 1 ms TPU0/TPU3 tick timers, H8SX Watchdog Timer telemetry & optional timeout fault detection (`0xffffa4`/`0xffffa6`), MAIN SCI5 ↔ PANEL SCI4 wire link, MAIN SCI2 ↔ DSP, MAIN SCI4 ↔ CAT UART, MAIN SCI6 ↔ virtual FC-50 external tuner (`IO_PORTI` bit 2, power-on `0xa1` announce, `0xe0`/`0xf0`–`0xf5` opcodes, `0xf1` bypass SWR check, `0xf2` relay SWR matching & 32-slot frequency memory recall), virtual ATAS-120A motorized whip antenna (0–500 mm leadscrew extension driven by RF DAC ch10 `0xff245f` gated on bias-T flag `0xff2054` bit 0, band-dependent sharp 40 m vs. broad 20 m SWR valleys, mechanical `coast_ms` inertia, and `IO_PORTA` `0xffff49` bit 7 overcurrent fault), instant virtual ADC channels (inverting `meter_update_rev_power` calibration scales for dynamic ATAS/FC-50 TX SWR feedback, plus PANEL `AN0` AF gain pot and synthetic HF RF signals on MAIN `AN3` during `scope_sweep_task`), DDS key-beep/CW sidetone frequency decoding (`ft891_board_sidetone_hz()`), front-panel keys/encoders (`VFO`/`MULTI`/`RF-SQL` `enc3`)/LEDs/PTT/CW key & paddle (`IO_PORT2` bits 3/2/6), and PANEL's 160×48 monochrome LCD framebuffer (`0xff24f6`–`0xff28b5`).
  - [`core/ft891_api.h`](core/ft891_api.h), [`core/ft891_api.c`](core/ft891_api.c): Flat C ABI handle wrapper compiled into `libft891sim.{dylib,so}` for Python `ctypes` and native frontends.
- [`tui/ft891_tui.py`](tui/ft891_tui.py) + [`ft891study/radiosim.py`](../ft891study/radiosim.py) — Interactive terminal FT-891 simulator (`mise run sim-tui`) rendering PANEL's 160×48 monochrome LCD with Unicode half-blocks (160×24) or compact Braille (80×12), live RX/TX LEDs, DSP `02-05` + WDT/FC-50 telemetry, adjustable S-meter/VDD/AF/FWD/REV sliders, CW dot/dash & virtual FC-50 toggles, RF/SQL `enc3` steps, CAT command prompt, FRAM persistence, and latchable hold keys for chorded combos (`[F]+[A]`, `[F]+[CLAR]`, `[F]+MULTI`).
- [`script/examples/`](script/examples/) + [`ft891study/scriptsim.py`](../ft891study/scriptsim.py) — Declarative `.sim.toml` multi-tick test runner (`mise run sim-script`) so any patch repo can script boot, key taps/holds/chords, dial/MULTI/RF-SQL turns, AF pot, PTT TX, CW key/paddle, virtual FC-50 tuner, WDT timeout checks, meter changes, CAT queries, power-cycles, FRAM/LCD snapshots, and RAM/FRAM/DSP/WDT/FC-50/LED/LCD region assertions.
- [`web/`](web/) — Self-contained 4-page **FT-891 Open Firmware Showcase, Live WebAssembly Simulator & Web Flasher** (`index.html` + `home.js` overview & install guide, `mods.html` + `mods.js` filterable mod catalog & button cheat sheet, `simulator.html` + `app.js` dedicated dual-radio WebAssembly workbench, and `flash.html` + `flash_ui.js` hosted front-end to Franco Venturi's `891flash` WebSerial writer with read-only `SPR` FRAM backup and build-version decoder, sharing `style.css`, `patcher.js`, `sfl_zip.js`, `catalog.js`, `fw_cache.js`, `build_id.js`, `fram_backup.js`, and `patches/*.patch.json`; `ft891sim.wasm` is built automatically from `sim/core/*.c` + `sim/web/wasm_api.c` via pinned `zig` in `mise run build-wasm` / `sim/web/build_wasm.sh`, the `891flash` WebSerial engine is fetched & SHA-256-verified at build time via `mise run fetch-web-flasher` (`data/891flash-web.toml`), and `changelog_index.json` is generated from `CHANGELOG.md` via `mise run build-changelog-index` (see [`docs/build-version-spec.md`](../docs/build-version-spec.md)) rather than checked into Git, served locally with `mise run sim-web`, and built & deployed to GitHub Pages via [`.github/workflows/pages.yml`](../.github/workflows/pages.yml)). Highlights the 4-repo ecosystem, community mods, and the curated **Recommended Pack**, and runs **two independent dual-MCU FT-891 instances side-by-side (Stock vs. Patched)** 100% locally in the browser with `?preset=`/`?mods=` deep links, collapsible setup & button-cheat-sheet drawers, IndexedDB firmware caching, Yaesu `FT-891_Firmware_Update_2022_12.zip` direct drop (client-side ZIP inflation + MIT `.SFL` container decoding + SHA-256 verification), individual `.SFL`/`.bin` images, bundled clean-room public patches (`rwjblue/ft-891-patches`, zero stock `expect` bytes, refreshed via `mise run sync-web-patches`), pinned upstream `fventuri/891flash` patches, and custom local `.patch.json` uploads validated for `requires`/`conflicts`, RAM/FRAM/slot `allocations`, `expect` bytes, and flash collisions — with guided 1-click demo macros, synchronized controls, Shift+Click hold-latch chords, CW Dot/Dash paddles, RF/SQL encoder, AF gain pot, virtual FC-50 tuner toggle, LCD pixel-diff highlighting, DSP + WDT/FC-50 inspector, meter sliders, CAT terminal, and FRAM export/copy.
- [`tools/h8sx_elf_run.c`](tools/h8sx_elf_run.c) — Drop-in `h8300-elf-run --h8300sx`-compatible ELF runner built on `sim/core/h8sx.c`, allowing every existing H8SX differential harness in this repo to validate the MIT C99 CPU core directly against real stock firmware slices.
- [`tests/h8sx_test.c`](tests/h8sx_test.c), [`tests/board_test.c`](tests/board_test.c), [`tests/test_radiosim.py`](../tests/test_radiosim.py), [`tests/test_scriptsim.py`](../tests/test_scriptsim.py), [`tests/test_wasm_web.py`](../tests/test_wasm_web.py), [`web/test_wasm.mjs`](web/test_wasm.mjs) — Offline host & Node.js WASM unit tests (run automatically in `mise run check`, zero firmware required).

## Quick start (interactive TUI, scripted tests & WASM web demo)

With your own decoded local MAIN `01-10` and PANEL `01-01` `.bin` images (never stored inside this repo):

```sh
# Interactive stock radio TUI
mise run sim-tui -- \
  --main /path/to/AH065_M_V0110.bin \
  --panel /path/to/AH065_P_V0101.bin

# Interactive patched stack with persistent FRAM across runs
mise -E h8 run sim-tui -- \
  --main /path/to/AH065_M_V0110.bin \
  --panel /path/to/AH065_P_V0101.bin \
  --patch /path/to/key-bus \
  --patch /path/to/menu-favorites \
  --patch /path/to/ft891_voltmeter.patch.json \
  --fram /tmp/ft891-fram.bin

# Automated multi-tick scripted test runner (.sim.toml)
mise run sim-script -- \
  --main /path/to/AH065_M_V0110.bin \
  --panel /path/to/AH065_P_V0101.bin \
  --script sim/script/examples/stock_smoke.sim.toml

# Interactive Stock vs. Patched WebAssembly browser demo (http://127.0.0.1:8892/)
mise run sim-web
```

## Timing and hardware limits

Both MCUs map 40 KiB of RAM (0xff2000–0xffbfff) and count rejected ROM and unmapped byte writes in `invalid_writes`. The flat ELF harness remains permissive for synthetic linker layouts; `--strict` accepts writes only to board RAM and I/O, and `--stack-floor ADDR` checks ER7 after stack initialization.

The board budgets 16 × 691 instructions/ms per CPU (roughly two clocks per instruction at 22.1184 MHz, **not** cycle accurate). WDT time advances independently within each slice, accounting for reloads using [TCSR.CKS](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual#page=584) and TCNT. With 0x26 and TCNT zero, 256 × 32768 clocks take 379.26 ms: the simulator stops with `H8SX_FAULT_WDT` at tick 380 instead of executing WOVI recovery. A positive timeout overrides that deadline; zero restores hardware timing.

For low-power and foldback tests inject a forward ADC sample below 10 with `set_meters`. ATAS and FC-50 now use that sample even at zero. This is a test input, not a calibrated watts-to-ADC or ALC model. FRAM models MAIN's three-phase unlock/write/relock sequence: /WP must be high for writes, BP applies per byte and ending WRITE consumes WEL, not ending the combined WREN/unlock phase.

## Verification status

- **Offline CI (`mise run check`):** Host unit tests covering ALU/flags, all 10,000 BCD pairs of `DAA`, multiply/divide/shifts/bit-ops, H8SX extensions (`01 7d`, `01 78`, `6a/6b 15/35`, `6a 30/38`, `79 74`, `7a 74`, `78 90 6b`, `03 8x`, `01 c0..df`, `MOVA`, `RTS/L`, `RTE/L`, `BRA/S`), Mode 0/Mode 2 IRQ entry & return, SPI Mode 3 FRAM, virtual DSP `02-05` responder, and a synthetic dual-MCU integration boot test.
- **Cross-checked against stock MAIN `01-10` + PANEL `01-01` via `h8sx_elf_run`:** All 12 existing H8SX suites (**6,022 differential vectors** across `key_dispatch`, `multi_knob`, `fram_io`, `toast_menu`, `key_softkey`, `tx_meters`, `vfo_swap`, `menu_items`, `panel_frame20`, `vfo_band_copy`, plus the 4-patch synthetic and 6-patch real-stock `patch_sim` stacks) match bit-for-bit.
- **Full cold-boot verification against user-supplied stock & stacked patched images:** Boots stock and previously tested MAIN + PANEL images from reset through SPI FRAM factory initialization, live `160×48` LCD rendering, DSP `02-05` handshake & polling, `[F]`-Shift preview, one-press `[BAND]` stepping, VFO/MULTI controls, live PTT TX (`dsp_tx=1`, TX LED, simultaneous `PO`+`SWR` meters), and CAT (`ID;`/`FA;`/`MD0;`/`RM5;`/`RM6;`/`RM8;`) with zero byte collisions and zero CPU faults (simulator `cpu` evidence only; `ft-891-patches` mods remain bench-untested on physical hardware).
